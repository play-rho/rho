/**
 * Integration and property tests for `examples/projects/csvjson` — the
 * RFC 4180-ish CSV-to-JSON converter written in rho.
 *
 * Covers, in order:
 * 1. `examples/projects/csvjson/src/csvjson.test.rho` — the fixture suite — passes
 *    `rho test` (its verdict is the run's exit status; the suite asserts
 *    its own expectations in code), runs leak-free, and is formatter-
 *    clean. A corrupted copy of the suite must fail the run: the negative
 *    control proves the verdict can actually fail.
 * 2. THE REFERENCE LAW: a deterministic generator produces CSVs with
 *    every hard shape (quoted fields, embedded commas/newlines/quotes,
 *    empty fields, trailing commas, blank-line records, unicode,
 *    CRLF input), an INDEPENDENT RFC 4180 parser written here in Node
 *    computes the expected rows, and the tool's JSON output must match
 *    it exactly — rows, fields, characters.
 * 3. Round-trip: rebuilding CSV text from the tool's output (with
 *    quoting applied where needed) and running the tool again must
 *    produce the same rows.
 * 4. Errors: ragged rows, unterminated quotes, text after a closing
 *    quote, a quote in an unquoted field — exit 1, one positioned
 *    stderr line, EMPTY stdout (the document is complete or absent).
 * 5. Blank lines and the trailing-newline law, including what
 *    `readLine` can and cannot distinguish.
 * 6. `rho run --wasmtime` with stdin piped.
 * 7. KNOWN COMPILER GAP (skipped repro): the runtime UTF-8 decoder
 *    rejects the encoding mark U+FEFF and every scalar U+F000..U+FFFF
 *    — a leading EF BB BF on stdin arrives as three U+FFFD characters
 *    instead of one U+FEFF. The wasm decoder's three-byte branch
 *    (packages/compiler/src/wasm/emit.ts, emitUtf8DecodeStep) accepts
 *    `(lead < 0xED) || (cont1 < 0xA0)` where the surrogate exclusion
 *    must apply only to lead byte 0xED, so EF with continuation >= A0
 *    is wrongly rejected. When that is fixed, unskip this test.
 * 8. Measurements: compile time, wasm size, ~2 MB of CSV on both
 *    engines (reported, not asserted hard).
 */

import { describe, it } from "node:test";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { performance } from "node:perf_hooks";
import {
  compileProject,
  format,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const projectDir = join(rootDir, "examples", "projects", "csvjson");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
ensureStdInstall(["std", "csv"]);
const mainPath = join(projectDir, "src", "main.rho");


async function compileTool() {
  const project = compileProject(readFileSync(mainPath, "utf8"), {
    path: mainPath,
    resolve: diskResolver(), scopes: stdScopes(),
  });
  const result = project.result;
  assert.equal(
    result.ok,
    true,
    `tool failed to compile:\n${result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  return result.wasm;
}

/** Run the tool over stdin bytes; stdout is decoded text (or null bits). */
async function runTool(wasm, stdinBytes) {
  const stdout = { text: "" };
  const stderr = { text: "" };
  let fed = false;
  const instance = await instantiateRho(
    wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
      if (fd === 2) stderr.text += chunk;
    },
    () => {
      if (!fed) {
        fed = true;
        return stdinBytes;
      }
      return null;
    },
  );
  const value = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { value, live, stdout: stdout.text, stderr: stderr.text };
}

// --------------------------------------------------- reference parser --

/**
 * An independent RFC 4180 parser over a UTF-8 string, written the way
 * Node tools write them. The CSV text uses LF endings (the tool's
 * contract: readLine normalizes CRLF). Returns { header, rows } or
 * throws { message, line, col }.
 */
export function parseCsvReference(text) {
  const lines = [];
  let row = [];
  let field = "";
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let inQuotes = false;
  let quoteLine = 0;
  let quoteCol = 0;
  let fieldStarted = false;
  const n = text.length;
  const records = [];
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        if (c === "\n") line += 1;
        field += c;
        i += 1;
      }
    } else if (c === '"' && field === "" && !fieldStarted) {
      inQuotes = true;
      quoteLine = line;
      quoteCol = i - lineStart + 1;
      fieldStarted = true;
      i += 1;
    } else if (c === ",") {
      row.push(field);
      field = "";
      fieldStarted = false;
      i += 1;
    } else if (c === "\n") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      fieldStarted = false;
      i += 1;
      line += 1;
      lineStart = i;
    } else {
      field += c;
      fieldStarted = true;
      i += 1;
    }
  }
  if (inQuotes) {
    const err = new Error(`unterminated quoted field at ${quoteLine}:${quoteCol}`);
    throw err;
  }
  if (field !== "" || row.length > 0 || fieldStarted) {
    row.push(field);
    records.push(row);
  }
  if (records.length === 0) return { header: [], rows: [] };
  return { header: records[0], rows: records.slice(1) };
}

// Deterministic LCG so the suite never flakes.
function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

/** Build one random CSV document plus its expected parse. */
function generateCase(random) {
  const pick = (arr) => arr[Math.floor(random() * arr.length)];
  const atoms = [
    "plain",
    "has,comma",
    'has"quote',
    "has space",
    "",
    "  padded  ",
    "café ☕ é",
    "semi;colon",
    "tab\tchar",
  ];
  const hard = pick([true, true, false]);
  const nCols = 1 + Math.floor(random() * 4);
  const nRows = Math.floor(random() * 6);
  const cell = () => {
    let v = pick(atoms);
    if (hard && random() < 0.3) {
      v = v + "\nsecond line";
    }
    if (hard && random() < 0.2) {
      v = v + ' "" doubled "" ';
    }
    return v;
  };
  const header = Array.from({ length: nCols }, (_, k) => `h${k}`);
  const rows = Array.from({ length: nRows }, () =>
    Array.from({ length: nCols }, cell),
  );
  const needsQuote = (v) => /[",\n]/.test(v);
  const enc = (v) => (needsQuote(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return {
    text: [header, ...rows].map((r) => r.map(enc).join(",")).join("\n") + "\n",
    header,
    rows,
  };
}

// ------------------------------------------------------------- programs --

describe("csvjson programs", () => {
  it("rho test runs the fixture suite green — the verdict is the run's exit status", () => {
    const run = spawnSync(process.execPath, [cliPath, "test", join("examples", "projects", "csvjson")], {
      cwd: rootDir,
      encoding: "utf8",
    });
    assert.equal(
      run.status,
      0,
      `rho test examples/projects/csvjson must pass:\n${run.stdout}\n${run.stderr}`,
    );
    assert.equal(
      run.stdout,
      ["✔ csvjson fixtures — records, quoted fields, errors, JSON shape", "1 passed, 0 failed", ""].join("\n"),
    );
    assert.equal(run.stderr, "", "a green run keeps stderr silent");
  });

  it("the negative control: a corrupted expectation fails the run by exit status", () => {
    // The verdict must be able to fail: copy the suite beside itself (its
    // imports resolve against its own directory), corrupt one expected
    // string, run the copy directly, and require a nonzero exit whose
    // output names the broken check. The copy is discarded afterwards. It
    // parks under src/.scratch/ — a dot directory every project walker
    // skips — because node --test runs these files in parallel and the
    // examples-tree walkers (the showcase-project legs, `prettier --check
    // examples`) must never see the half-existence of a scratch copy.
    // The copy's directory-less imports gain the one-level climb.
    const scratchDir = join(projectDir, "src", ".scratch");
    const testPath = join(projectDir, "src", "csvjson.test.rho");
    const copyPath = join(scratchDir, "csvjson-corrupted.test.rho");
    const source = readFileSync(testPath, "utf8");
    const corrupted = source
      .replace(
        '"ragged: err 2:1: row 2 has 1 fields, header has 2"',
        '"ragged: err 2:1: row 2 has 9 fields, header has 2"',
      )
      .replaceAll('import "srcin";', 'import "../srcin";');
    assert.notEqual(corrupted, source, "the corruption must change the fixture");
    mkdirSync(scratchDir, { recursive: true });
    writeFileSync(copyPath, corrupted);
    try {
      const run = spawnSync(process.execPath, [cliPath, "test", copyPath], {
        cwd: rootDir,
        encoding: "utf8",
      });
      assert.equal(run.status, 1, `the corrupted copy must fail:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /✘ csvjson fixtures .* — main\(\) returned 1/);
      assert.match(
        run.stderr,
        // std/test's failure line renders strings unquoted (the one-equality
        // law's Show spellings: "want ab, got cd").
        /ragged: want ragged: err 2:1: row 2 has 9 fields, header has 2, got ragged: err 2:1: row 2 has 1 fields, header has 2/,
      );
    } finally {
      rmSync(scratchDir, { recursive: true, force: true });
    }
  });

  it("the fixture suite compiles and runs leak-free", async () => {
    const source = readFileSync(join(projectDir, "src", "csvjson.test.rho"), "utf8");
    const project = compileProject(source, {
      path: join(projectDir, "src", "csvjson.test.rho"),
      resolve: diskResolver(), scopes: stdScopes(),
    });
    assert.equal(project.result.ok, true);
    const run = await runTool(project.result.wasm, Buffer.alloc(0));
    assert.equal(run.value, 0, "the suite's own exit status");
    assert.equal(run.live, 0, "__rho_live_objects() must be 0 after main()");
  });

  it("csvjson sources are formatter-clean", () => {
    // csv.rho moved to csv/csv.rho; the std suite formatter-checks it.
    for (const file of ["main.rho", "csvjson.test.rho", "srcin.rho"]) {
      const source = readFileSync(join(projectDir, "src", file), "utf8");
      assert.equal(format(source), source, `${file} is not formatter-clean`);
    }
  });

  it("runs under rho run --wasmtime with stdin piped", () => {
    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (wasmtime.error || wasmtime.status !== 0) {
      return; // skipped: no wasmtime on PATH
    }
    const run = spawnSync(
      "node",
      [cliPath, "run", join("examples", "projects", "csvjson"), "--wasmtime"],
      { input: "id,name\n1,ada\n2,grace\n", encoding: "utf8" },
    );
    assert.equal(run.status, 0, `wasmtime run failed: ${run.stderr}`);
    assert.equal(
      run.stdout,
      '{"header":["id","name"],"rows":[["1","ada"],["2","grace"]]}\n',
    );
  });
});

// ---------------------------------------------------------- the law --

describe("csvjson reference law", () => {
  it(`matches an independent parser on generated inputs`, async () => {
    const wasm = await compileTool();
    const random = makeRandom(20261211);
    let checked = 0;
    for (let k = 0; k < 120; k++) {
      const { text: raw } = generateCase(random);
      // readLine's Option protocol distinguishes blank lines from end of
      // input, so the tool reads trailing blank lines like any other and
      // csv's one-empty-field law covers them on both sides.
      const expected = parseCsvReference(raw);
      const run = await runTool(wasm, Buffer.from(raw, "utf8"));
      assert.equal(run.stderr, "", `case ${k}: unexpected stderr`);
      assert.equal(run.value, 0, `case ${k}: exit status`);
      assert.equal(run.live, 0, `case ${k}: leaked`);
      const got = JSON.parse(run.stdout);
      assert.deepEqual(
        got,
        expected,
        `case ${k}: document mismatch on:\n${raw}`,
      );
      checked += 1;
    }
    assert.ok(checked >= 120);
  });

  it("handles CRLF input, BOM input, and blank-line records per its laws", async () => {
    const wasm = await compileTool();
    // CRLF: readLine strips each \r, so records parse like LF.
    let run = await runTool(wasm, Buffer.from("a,b\r\n1,2\r\n", "utf8"));
    assert.equal(run.value, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), {
      header: ["a", "b"],
      rows: [["1", "2"]],
    });
    // A run of U+FFFD replacements — bomSkip's "other spelling" of a
    // leading mark, and what the pre-fix decoder produced from EF BB BF —
    // is skipped like the real BOM.
    const mangled = Buffer.concat([
      Buffer.from([0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd]),
      Buffer.from("a,b\n1,2\n", "utf8"),
    ]);
    run = await runTool(wasm, mangled);
    assert.equal(run.value, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), {
      header: ["a", "b"],
      rows: [["1", "2"]],
    });
    // A blank line between records is a one-empty-field record.
    run = await runTool(wasm, Buffer.from("a\n\n1\n", "utf8"));
    assert.equal(run.value, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), {
      header: ["a"],
      rows: [[""], ["1"]],
    });
    // A file without a trailing newline parses as if it had one.
    run = await runTool(wasm, Buffer.from("a,b\n1,2", "utf8"));
    assert.equal(run.value, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), {
      header: ["a", "b"],
      rows: [["1", "2"]],
    });
    // A trailing comma is an empty final field.
    run = await runTool(wasm, Buffer.from("a,b\n1,\n", "utf8"));
    assert.deepEqual(JSON.parse(run.stdout), {
      header: ["a", "b"],
      rows: [["1", ""]],
    });
    // Empty input: an empty document.
    run = await runTool(wasm, Buffer.alloc(0));
    assert.equal(run.value, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), { header: [], rows: [] });
  });

  it("round-trips: rebuilding CSV from the output re-parses to the same rows", async () => {
    const wasm = await compileTool();
    const random = makeRandom(424242);
    for (let k = 0; k < 30; k++) {
      const { text } = generateCase(random);
      const first = await runTool(wasm, Buffer.from(text, "utf8"));
      const doc = JSON.parse(first.stdout);
      const enc = (v) =>
        /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
      const text2 =
        [doc.header, ...doc.rows].map((r) => r.map(enc).join(",")).join("\n") +
        "\n";
      const second = await runTool(wasm, Buffer.from(text2, "utf8"));
      assert.deepEqual(
        JSON.parse(second.stdout),
        doc,
        `case ${k}: round-trip changed the document`,
      );
    }
  });
});

// -------------------------------------------------------------- errors --

describe("csvjson malformed input", () => {
  const cases = [
    ["ragged short row", "a,b\n1\n", /row 2 has 1 fields, header has 2/, /2:1:/],
    ["ragged long row", "a,b\n1,2,3\n", /row 2 has 3 fields, header has 2/, /2:1:/],
    ["unterminated quote", "a,b\n\"open,9\n", /unterminated quoted field/, /2:1:/],
    ["text after closing quote", "a,b\n\"x\"y\n", /unexpected text after closing quote/, /2:4:/],
    ["quote in unquoted field", "a,b\nx\"y\n", /unexpected '"' in unquoted field/, /2:2:/],
    [
      "malformed data never traps",
      'a,"broken\nx"y\n1,2\n',
      // The quote opens on line 1, its content newline is data, so the
      // stray byte sits on line 2, column 3.
      /unexpected text after closing quote/,
      /2:3:/,
    ],
  ];

  for (const [name, input, msgRe, posRe] of cases) {
    it(`${name}: exit 1, positioned stderr, EMPTY stdout`, async () => {
      const wasm = await compileTool();
      const run = await runTool(wasm, Buffer.from(input, "utf8"));
      assert.equal(run.value, 1, `${name}: exit status must be 1`);
      assert.match(run.stderr, /csvjson: \d+:\d+:/, `${name}: positioned`);
      assert.match(run.stderr, msgRe, `${name}: message`);
      assert.match(run.stderr, posRe, `${name}: position`);
      assert.equal(run.stdout, "", `${name}: stdout must stay empty`);
    });
  }
});

// ------------------------------------------------- the real CLI transcript --

describe("csvjson through the real CLI", () => {
  it("a malformed run's terminal transcript: one stderr diagnostic, the echoed status on stdout", () => {
    // The README's error transcript, pinned: the tool writes nothing to
    // fd 1 on the error path (the malformed-input law above), so what
    // the terminal shows besides the stderr line is `rho run`'s own echo
    // of the quiet main's return value — exactly `1\n`.
    const run = spawnSync(
      process.execPath,
      [cliPath, "run", join("examples", "projects", "csvjson")],
      { input: 'a,b\n"x\n', encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "1\n", "stdout is the CLI's status echo only");
    assert.match(run.stderr, /csvjson: 2:1: unterminated quoted field\n/);
  });
});

// ---------------------------------------------------- BOM + UTF-8 decoding --

describe("the UTF-8 decoder decodes a BOM and high three-byte scalars as one char each", () => {
  it("a BOM-led CSV header parses once the decoder and csv/csv's bomSkip agree", async () => {
    // Formerly a describe.skip for a real compiler gap: the runtime
    // decoder's three-byte branch spelled its surrogate exclusion
    // `(lead < 0xED) | (cont1 < 0xA0)`, wrongly rejecting the whole
    // U+F000..U+FFFF range (BOM included) as three U+FFFD characters.
    // The decoder now tests the ED lead by equality (`b != 0xED`,
    // pinned in packages/compiler/test/e2e.test.ts and
    // strings.test.ts), the BOM arrives as the one scalar U+FEFF, and
    // csv/csv's leading-BOM law (bytesio.bomSkip) drops it — so a
    // BOM-led document parses to the clean header below.
    const encoder = new TextEncoder();
    const project = compileProject(
      readFileSync(join(projectDir, "src", "main.rho"), "utf8"),
      { path: mainPath, resolve: diskResolver(), scopes: stdScopes() },
    );
    let fed = false;
    let out = "";
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) out += chunk;
      },
      () => {
        if (!fed) {
          fed = true;
          return encoder.encode("\uFEFFa,b\n1,2\n");
        }
        return null;
      },
    );
    assert.equal(instance.exports.main(), 0);
    assert.deepEqual(JSON.parse(out), {
      header: ["a", "b"],
      rows: [["1", "2"]],
    });
  });
});

// ---------------------------------------------------------- measurements --

describe("csvjson measurements (reported, not asserted hard)", () => {
  it("compile time, wasm size, and a ~2 MB document on both engines", async () => {
    const report = [];
    const t0 = performance.now();
    const wasm = await compileTool();
    report.push(`compile examples/projects/csvjson: ${(performance.now() - t0).toFixed(1)} ms`);
    report.push(`wasm size: ${wasm.length.toLocaleString("en-US")} bytes`);

    // ~2 MB of realistic CSV: quoted fields with commas and doubled
    // quotes, some embedded newlines, an 8-column header.
    const random = makeRandom(97531);
    const cols = ["id", "name", "email", "city", "note", "tag1", "tag2", "ok"];
    const words = ["ada", "grace", "linus", "café", "north field, west", 'say "hi"', "multi\nline", ""];
    const enc = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
    const parts = [cols.join(",") + "\n"];
    let size = cols.join(",").length + 1;
    let rows = 0;
    while (size < 2_000_000) {
      const cells = cols.map((c, i) =>
        i === 0 ? String(rows) : words[Math.floor(random() * words.length)],
      );
      const line = cells.map(enc).join(",") + "\n";
      parts.push(line);
      size += line.length;
      rows += 1;
    }
    const big = Buffer.from(parts.join(""), "utf8");
    report.push(
      `synthetic document: ${(big.length / 1024 / 1024).toFixed(2)} MB, ${rows + 1} records`,
    );

    let fed = false;
    let outBytes = 0;
    const instance = await instantiateRho(
      wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) outBytes += chunk.length;
      },
      () => {
        if (!fed) {
          fed = true;
          return big;
        }
        return null;
      },
    );
    const t1 = performance.now();
    const value = instance.exports.main();
    const msNode = performance.now() - t1;
    assert.equal(value, 0, "synthetic document parses clean");
    assert.equal(instance.exports.__rho_live_objects(), 0, "no leak");
    report.push(
      `convert (node engine): ${msNode.toFixed(0)} ms wall in main() = ${(big.length / 1024 / 1024 / (msNode / 1000)).toFixed(1)} MB/s, ${(outBytes / 1024 / 1024).toFixed(1)} MB of JSON out`,
    );

    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (!wasmtime.error && wasmtime.status === 0) {
      const walls = [];
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const proc = spawnSync(
          "node",
          [cliPath, "run", join("examples", "projects", "csvjson"), "--wasmtime"],
          { input: big, encoding: "utf8", maxBuffer: 1 << 28 },
        );
        walls.push(performance.now() - t);
        assert.equal(proc.status, 0, `wasmtime run failed: ${proc.stderr}`);
      }
      const best = Math.min(...walls);
      report.push(
        `convert (wasmtime incl. node CLI + startup): min ${best.toFixed(0)} ms of 3 = ${(big.length / 1024 / 1024 / (best / 1000)).toFixed(1)} MB/s`,
      );
    } else {
      report.push("wasmtime: skipped, not on PATH");
    }

    console.log("---- csvjson measurements ----");
    for (const line of report) {
      console.log(line);
    }
  });
});
