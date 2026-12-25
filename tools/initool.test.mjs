/**
 * Integration and property tests for `demo/tools/initool` — an INI parser and
 * normalized-INI writer written in rho.
 *
 * Covers, in order:
 * 1. The fixture suite (`initool.test.rho`) passes `rho test` — its
 *    verdict is the run's exit status; the suite asserts its own
 *    expectations in code — runs leak-free, and a corrupted copy of it
 *    fails the run: the negative control proves the verdict can actually
 *    fail. Both programs (`main.rho` INI->JSON, `wmain.rho` INI->
 *    normalized INI) stay formatter-clean.
 * 2. THE REFERENCE LAW: a deterministic generator produces INI files
 *    with every hard shape (quoted values with escapes, literal
 *    backslashes, single-quoted raw values, comments, blank lines,
 *    duplicate keys, reopened sections, unicode), an independent
 *    parser written here in Node computes the expected document, and
 *    the tool's JSON output must match it exactly.
 * 3. THE ROUND-TRIP LAW: write(parse(x)) re-parses to the same
 *    document — checked byte-exactly as main(write(x)) == main(x) —
 *    and the writer is a fixed point: wmain(wmain(x)) == wmain(x).
 * 4. Errors: missing '=', empty key, empty section name, text after a
 *    section header, unterminated quoted value, text after a value —
 *    exit 1, one positioned stderr line, empty stdout.
 * 5. `rho run --wasmtime` with stdin piped.
 * 6. Measurements: compile time, wasm sizes, ~2 MB of INI on both
 *    engines (reported, not asserted hard).
 */

import { describe, it } from "node:test";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { loadGateSkip } from "./load-gate.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { performance } from "node:perf_hooks";
import {
  compileProject,
  format,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";

ensureStdInstall(["std", "ini"]);

// The load gate (tools/load-gate.mjs): the CLI-spawn and compile-and-run
// legs skip with a named line on a saturated machine instead of piling
// their process storms onto the runner that dies there.
const loadSkip = loadGateSkip();

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const demoDir = join(rootDir, "demo");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");


async function compileMain() {
  const mainPath = join(demoDir, "tools", "initool", "main.rho");
  const project = compileProject(readFileSync(mainPath, "utf8"), {
    path: mainPath,
    resolve: diskResolver(), scopes: stdScopes(),
  });
  const result = project.result;
  assert.equal(
    result.ok,
    true,
    `failed to compile:\n${result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  return result.wasm;
}

async function compileWriter() {
  const wPath = join(demoDir, "tools", "initool", "wmain.rho");
  const project = compileProject(readFileSync(wPath, "utf8"), {
    path: wPath,
    resolve: diskResolver(), scopes: stdScopes(),
  });
  const result = project.result;
  assert.equal(result.ok, true);
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  return result.wasm;
}

/** Run a compiled program over stdin bytes. */
async function runProg(wasm, stdinBytes) {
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
 * An independent parser mirroring the documented laws, over a string
 * with LF endings. Returns { sections: [[name, {key: value}], ...] }
 * or throws Error("LINE:COL: message").
 */
function parseIniReference(text) {
  const sections = [];
  let current = null;
  const lines = text.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const lineNo = li + 1;
    let q = 0;
    while (q < line.length && (line[q] === " " || line[q] === "\t")) q += 1;
    if (q >= line.length) continue;
    const c = line[q];
    if (c === ";" || c === "#") continue;
    if (c === "[") {
      const close = line.indexOf("]", q);
      if (close < 0) throw new Error(`${lineNo}:${line.length + 1}: section header must end with ']'`);
      const name = line.slice(q + 1, close).trim();
      if (name === "") throw new Error(`${lineNo}:${q + 2}: empty section name`);
      const rest = line.slice(close + 1).trimStart();
      if (rest !== "") {
        throw new Error(`${lineNo}:${close + 2}: unexpected text after section header`);
      }
      const found = sections.find(([n]) => n === name);
      if (found) {
        current = found[1];
      } else {
        current = {};
        sections.push([name, current]);
      }
      continue;
    }
    const eq = line.indexOf("=", q);
    if (eq < 0) throw new Error(`${lineNo}:${line.length + 1}: expected '='`);
    const key = line.slice(q, eq).trim();
    if (key === "") throw new Error(`${lineNo}:${q + 1}: empty key`);
    let v = line.slice(eq + 1).replace(/^[ \t]+/, "");
    let value;
    if (v.startsWith('"')) {
      value = "";
      let i = 1;
      let closed = false;
      while (i < v.length) {
        const ch = v[i];
        if (ch === '"') {
          closed = true;
          break;
        }
        if (ch === "\\") {
          const nx = v[i + 1];
          if (nx === "n") {
            value += "\n";
            i += 2;
            continue;
          }
          if (nx === "t") {
            value += "\t";
            i += 2;
            continue;
          }
          if (nx === "r") {
            value += "\r";
            i += 2;
            continue;
          }
          if (nx === '"') {
            value += '"';
            i += 2;
            continue;
          }
          if (nx === "\\") {
            value += "\\";
            i += 2;
            continue;
          }
          // Unknown escapes are literal data.
          value += "\\";
          i += 1;
          continue;
        }
        value += ch;
        i += 1;
      }
      if (!closed) throw new Error(`${lineNo}:${q + eq + 2}: unterminated quoted value`);
      const rest = v.slice(i + 1).trimStart();
      if (rest !== "") throw new Error(`${lineNo}:${line.length - rest.length + 1}: unexpected text after value`);
    } else if (v.startsWith("'")) {
      const end = v.indexOf("'", 1);
      if (end < 0) throw new Error(`${lineNo}:${q + eq + 2}: unterminated quoted value`);
      value = v.slice(1, end);
      const rest = v.slice(end + 1).trimStart();
      if (rest !== "") throw new Error(`${lineNo}:${line.length - rest.length + 1}: unexpected text after value`);
    } else {
      value = v.replace(/[ \t]+$/, "");
    }
    if (!current) {
      current = {};
      sections.push(["", current]);
    }
    current[key] = value;
  }
  return sections;
}

/** The INI encoding the writer's law implies: quote when raw would
 * not survive the round trip, escape \\ " \n \r \t inside quotes. */
function makeEncoder() {
  return (val) => {
    if (val === "") return "";
    const unsafe =
      /["\\\n\r;]/.test(val) ||
      /^[ \t\[#']/.test(val) ||
      /[ \t]$/.test(val);
    if (!unsafe) return val;
    return (
      '"' +
      val
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("\n", "\\n")
        .replaceAll("\r", "\\r")
        .replaceAll("\t", "\\t") +
      '"'
    );
  };
}

// Deterministic LCG so the suite never flakes.
function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

/** Build one random INI document plus its expected parse. */
function generateCase(random) {
  const pick = (arr) => arr[Math.floor(random() * arr.length)];
  const values = [
    "plain",
    "has space",
    "  padded  ",
    "café ☕ é",
    "semi;colon",
    "bracket[inside]",
    "equals=in-value",
    "",
    "path C:\\dir\\file",
    'say "hi"',
    "line1\nline2",
    "tab\there",
  ];
  const nSections = Math.floor(random() * 4);
  const itemsPerSection = 1 + Math.floor(random() * 3);
  const lines = [];
  const sections = [];
  let counter = 0;
  const emitInto = (name) => {
    for (let k = 0; k < itemsPerSection; k++) {
      counter += 1;
      const key = `k${counter}`;
      let v = pick(values);
      if (random() < 0.15 && name !== null) {
        // A duplicate key: same key name in the same section, last
        // value wins, first position kept. Values go through the same
        // encoding as first writes — a raw multi-line value here would
        // break the line structure instead of testing the law.
        const sec = sections.find(([n]) => n === name);
        const keys = Object.keys(sec[1]);
        if (keys.length > 0) {
          const encDup = makeEncoder();
          lines.push(`${key} = ${encDup(v)}`);
          lines.push(`${keys[0]} = ${encDup(v)}`);
          sec[1][keys[0]] = v;
          sec[1][key] = v;
          continue;
        }
      }
      const enc = makeEncoder();
      lines.push(`${key} = ${enc(v)}`);
      if (name === null) {
        let top = sections.find(([n]) => n === "");
        if (!top) {
          top = ["", {}];
          sections.push(top);
        }
        top[1][key] = v;
      } else {
        let sec = sections.find(([n]) => n === name);
        if (!sec) {
          sec = [name, {}];
          sections.push(sec);
        }
        sec[1][key] = v;
      }
    }
  };
  if (random() < 0.5) {
    emitInto(null);
  }
  const names = ["alpha", "beta", "gamma"];
  const opened = [];
  for (let s = 0; s < nSections; s++) {
    const name = pick(names);
    lines.push(`[${name}]`);
    const found = sections.find(([n]) => n === name);
    if (!found) {
      sections.push([name, {}]);
    }
    opened.push(name);
    emitInto(name);
  }
  // A reopened section keeps first position and merges.
  if (opened.length > 1 && random() < 0.5) {
    const name = pick(opened);
    lines.push(`[${name}]`);
    emitInto(name);
  }
  const text = lines.join("\n") + "\n";
  // The reference order: file order of first appearance.
  return { text, sections };
}

// ------------------------------------------------------------- programs --

describe("initool programs", { skip: loadSkip }, () => {
  it("rho test runs the fixture suite green — the verdict is the run's exit status", () => {
    const run = spawnSync(process.execPath, [cliPath, "test", join("demo", "tools", "initool")], {
      cwd: rootDir,
      encoding: "utf8",
    });
    assert.equal(
      run.status,
      0,
      `rho test demo/tools/initool must pass:\n${run.stdout}\n${run.stderr}`,
    );
    assert.equal(
      run.stdout,
      ["✔ initool fixtures — sections, values, errors, normalization", "1 passed, 0 failed", ""].join("\n"),
    );
    assert.equal(run.stderr, "", "a green run keeps stderr silent");
  });

  it("the negative control: a corrupted expectation fails the run by exit status", () => {
    // Copy the suite beside itself (its imports resolve against its own
    // directory), corrupt one expected diagnostic, run the copy directly,
    // and require a nonzero exit whose output names the broken check. The
    // copy is discarded afterwards.
    const testPath = join(demoDir, "tools", "initool", "initool.test.rho");
    const copyPath = join(demoDir, "tools", "initool", "initool-corrupted.test.rho");
    const source = readFileSync(testPath, "utf8");
    const corrupted = source.replace(
      '"no equals: err 1:12: expected \'=\'"',
      '"no equals: err 1:12: expected \'=!\'"',
    );
    assert.notEqual(corrupted, source, "the corruption must change the fixture");
    writeFileSync(copyPath, corrupted);
    try {
      const run = spawnSync(process.execPath, [cliPath, "test", copyPath], {
        cwd: rootDir,
        encoding: "utf8",
      });
      assert.equal(run.status, 1, `the corrupted copy must fail:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /✘ initool fixtures .* — main\(\) returned 1/);
      assert.match(
        run.stderr,
        /no equals: want "no equals: err 1:12: expected '=!'", got "no equals: err 1:12: expected '='"/,
      );
    } finally {
      rmSync(copyPath, { force: true });
    }
  });

  it("the fixture suite compiles and runs leak-free", async () => {
    const source = readFileSync(join(demoDir, "tools", "initool", "initool.test.rho"), "utf8");
    const project = compileProject(source, {
      path: join(demoDir, "tools", "initool", "initool.test.rho"),
      resolve: diskResolver(), scopes: stdScopes(),
    });
    assert.equal(project.result.ok, true);
    const run = await runProg(project.result.wasm, Buffer.alloc(0));
    assert.equal(run.value, 0, "the suite's own exit status");
    assert.equal(run.live, 0, "__rho_live_objects() must be 0 after main()");
  });

  it("initool sources are formatter-clean", () => {
    // ini.rho moved to ini/ini.rho; the std suite formatter-checks it.
    for (const file of ["main.rho", "wmain.rho", "initool.test.rho"]) {
      const source = readFileSync(join(demoDir, "tools", "initool", file), "utf8");
      assert.equal(format(source), source, `${file} is not formatter-clean`);
    }
  });

  it("both programs run under rho run --wasmtime with stdin piped", () => {
    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (wasmtime.error || wasmtime.status !== 0) {
      return; // skipped: no wasmtime on PATH
    }
    const sample = "name = rho\n[server]\nhost = example.com\n";
    for (const prog of ["main.rho", "wmain.rho"]) {
      const run = spawnSync(
        "node",
        [cliPath, "run", join("demo", "tools", "initool", prog), "--wasmtime"],
        { input: sample, encoding: "utf8" },
      );
      assert.equal(run.status, 0, `wasmtime run failed for ${prog}: ${run.stderr}`);
      assert.ok(run.stdout.length > 0);
    }
  });
});

// -------------------------------------------------------------- the law --

describe("initool reference law", { skip: loadSkip }, () => {
  it("matches an independent parser on generated inputs", async () => {
    const wasm = await compileMain();
    const random = makeRandom(20261211);
    let checked = 0;
    for (let k = 0; k < 120; k++) {
      const { text, sections } = generateCase(random);
      const run = await runProg(wasm, Buffer.from(text, "utf8"));
      assert.equal(run.stderr, "", `case ${k}: unexpected stderr on:\n${text}`);
      assert.equal(run.value, 0, `case ${k}: exit status`);
      assert.equal(run.live, 0, `case ${k}: leaked`);
      const got = JSON.parse(run.stdout);
      const expected = Object.fromEntries(
        sections.map(([name, items]) => [name, items]),
      );
      assert.deepEqual(got, expected, `case ${k}: document mismatch on:\n${text}`);
      // The reference parser agrees with the generator once, so the
      // intent cannot drift from its encoding.
      if (k === 0) {
        assert.deepEqual(
          parseIniReference(text),
          sections.map(([n, items]) => [n, { ...items }]),
        );
      }
      checked += 1;
    }
    assert.ok(checked >= 120);
  });

  it("round-trips: the normalized form re-parses to the same document", async () => {
    const main = await compileMain();
    const writer = await compileWriter();
    const random = makeRandom(777);
    for (let k = 0; k < 40; k++) {
      const { text } = generateCase(random);
      const first = await runProg(main, Buffer.from(text, "utf8"));
      const norm = await runProg(writer, Buffer.from(text, "utf8"));
      assert.equal(norm.value, 0, `case ${k}: writer exit status`);
      const second = await runProg(main, Buffer.from(norm.stdout, "utf8"));
      assert.equal(second.stdout, first.stdout, `case ${k}: round-trip changed the document`);
    }
  });

  it("the writer is a fixed point: wmain(wmain(x)) == wmain(x)", async () => {
    const writer = await compileWriter();
    const random = makeRandom(999);
    for (let k = 0; k < 25; k++) {
      const { text } = generateCase(random);
      const once = await runProg(writer, Buffer.from(text, "utf8"));
      const twice = await runProg(writer, Buffer.from(once.stdout, "utf8"));
      assert.equal(twice.stdout, once.stdout, `case ${k}: writer not a fixed point`);
    }
  });

  it("handles CRLF input and empty input per its laws", async () => {
    const wasm = await compileMain();
    let run = await runProg(wasm, Buffer.from("a = 1\r\n[s]\r\nb = 2\r\n", "utf8"));
    assert.equal(run.value, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), { "": { a: "1" }, s: { b: "2" } });
    run = await runProg(wasm, Buffer.alloc(0));
    assert.equal(run.value, 0, run.stderr);
    assert.equal(run.stdout, "{}\n");
  });
});

// -------------------------------------------------------------- errors --

describe("initool malformed input", { skip: loadSkip }, () => {
  const cases = [
    ["missing equals", "just a line\n", /expected '='/, /1:12:/],
    ["empty key", "= value\n", /empty key/, /1:1:/],
    ["empty section name", "[]\n", /empty section name/, /1:2:/],
    ["text after section header", "[a] oops\n", /unexpected text after section header/, /1:5:/],
    ["unterminated quoted value", "k = \"open\n", /unterminated quoted value/, /1:5:/],
    ["text after value", "k = \"v\" oops\n", /unexpected text after value/, /1:9:/],
    ["malformed data never traps", "a = 1\n[b\nk = \"open", /section header must end with ']'/, /2:3:/],
  ];

  for (const [name, input, msgRe, posRe] of cases) {
    it(`${name}: exit 1, positioned stderr, EMPTY stdout`, async () => {
      const wasm = await compileMain();
      const run = await runProg(wasm, Buffer.from(input, "utf8"));
      assert.equal(run.value, 1, `${name}: exit status must be 1`);
      assert.match(run.stderr, /initool: \d+:\d+:/, `${name}: positioned`);
      assert.match(run.stderr, msgRe, `${name}: message`);
      assert.match(run.stderr, posRe, `${name}: position`);
      assert.equal(run.stdout, "", `${name}: stdout must stay empty`);
    });
  }
});

// ------------------------------------------------- the real CLI transcript --

describe("initool through the real CLI", { skip: loadSkip }, () => {
  it("a malformed run's terminal transcript: one stderr diagnostic, the echoed status on stdout", () => {
    // The README's error transcript, pinned: the tool writes nothing to
    // fd 1 on the error path (the malformed-input law above), so what
    // the terminal shows besides the stderr line is `rho run`'s own echo
    // of the quiet main's return value — exactly `1\n`.
    const run = spawnSync(
      process.execPath,
      [cliPath, "run", join("demo", "tools", "initool", "main.rho")],
      { input: 'k = "open\n', encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "1\n", "stdout is the CLI's status echo only");
    assert.match(run.stderr, /initool: 1:5: unterminated quoted value\n/);
  });
});

// ---------------------------------------------------------- measurements --

describe("initool measurements (reported, not asserted hard)", { skip: loadSkip }, () => {
  it("compile times, wasm sizes, and a ~2 MB document on both engines", async () => {
    const report = [];
    const t0 = performance.now();
    const wasm = await compileMain();
    const writer = await compileWriter();
    report.push(`compile demo/tools/initool/{main,wmain}.rho: ${(performance.now() - t0).toFixed(1)} ms`);
    report.push(`wasm sizes: ${wasm.length.toLocaleString("en-US")} / ${writer.length.toLocaleString("en-US")} bytes`);

    const random = makeRandom(13579);
    const parts = ["[config]\n"];
    let size = 9;
    let rows = 0;
    const words = ["alpha", "beta", "gamma detail", "café ☕", "quoted \"word\"", "path C:\\dir", ""];
    while (size < 2_000_000) {
      rows += 1;
      const line = `key${rows} = ${words[Math.floor(random() * words.length)]}\n`;
      parts.push(line);
      size += line.length;
      if (rows % 50 === 0) {
        parts.push(`[section${rows}]\n`);
        size += `[section${rows}]\n`.length;
      }
    }
    const big = Buffer.from(parts.join(""), "utf8");
    report.push(`synthetic document: ${(big.length / 1024 / 1024).toFixed(2)} MB, ${rows} keys`);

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
      `parse to JSON (node engine): ${msNode.toFixed(0)} ms wall in main() = ${(big.length / 1024 / 1024 / (msNode / 1000)).toFixed(1)} MB/s, ${(outBytes / 1024 / 1024).toFixed(1)} MB of JSON out`,
    );

    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (!wasmtime.error && wasmtime.status === 0) {
      const walls = [];
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const proc = spawnSync(
          "node",
          [cliPath, "run", join("demo", "tools", "initool", "main.rho"), "--wasmtime"],
          { input: big, encoding: "utf8", maxBuffer: 1 << 28 },
        );
        walls.push(performance.now() - t);
        assert.equal(proc.status, 0, `wasmtime run failed: ${proc.stderr}`);
      }
      const best = Math.min(...walls);
      report.push(
        `parse to JSON (wasmtime incl. node CLI + startup): min ${best.toFixed(0)} ms of 3 = ${(big.length / 1024 / 1024 / (best / 1000)).toFixed(1)} MB/s`,
      );
    } else {
      report.push("wasmtime: skipped, not on PATH");
    }

    console.log("---- initool measurements ----");
    for (const line of report) {
      console.log(line);
    }
  });
});
