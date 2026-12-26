/**
 * Integration and property tests for `examples/projects/rholex` — a tokenizer
 * for the rho language, written in rho.
 *
 * Covers, in order:
 * 1. `examples/projects/rholex/src/rholex.test.rho` — the fixture suite — passes
 *    `rho test` (its verdict is the run's exit status; the suite asserts
 *    its own expectations in code), runs leak-free, and a corrupted copy
 *    of it fails the run: the negative control proves the verdict can
 *    actually fail.
 * 2. Formatter-clean sources (same law as the other source-bearing suites).
 * 3. THE CORPUS LAW: every `.rho` file in the repo (the examples tree with
 *    its projects, the demo tree with the desktop demo's own programs and
 *    probes, and showcase/ — fixtures included) tokenizes with zero
 *    diagnostics. For every token
 *    stream, in order:
 *      - each line is valid JSON with the exact four-key schema;
 *      - spans are monotonic: (line, col) never goes back, and within a
 *        line a token never starts before the previous lexeme ends;
 *      - SOURCE AGREEMENT: the lexeme is exactly the original file's
 *        UTF-8 bytes at the token's (line, col) — an independent
 *        decoder (Node's) cross-checks the lexer's slices;
 *      - FIXED POINT: a whitespace-normalized reconstruction of the
 *        source (every lexeme placed back at its span, every other byte
 *        a space, line structure kept) re-lexes to the identical stream.
 * 4. Blank-line handling: `readLine` cannot tell a blank line from end
 *    of input, so the reader disambiguates by look-ahead; a source with
 *    blank lines must produce the line numbers the file really has.
 * 5. Malformed inputs never trap: unterminated literals, bad suffixes
 *    and stray bytes yield exit status 1 with positioned stderr
 *    diagnostics while the token stream still runs to Eof.
 * 6. The same programs run under `rho run --wasmtime` with stdin piped.
 * 7. Measurements: compile time, wasm size, and a ~2 MB synthetic
 *    source tokenized in-process and under wasmtime (reported, not
 *    asserted hard).
 */

import { describe, it } from "node:test";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { performance } from "node:perf_hooks";
import {
  compileProject,
  formatResult,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";

ensureStdInstall(["std"]);

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const projectDir = join(rootDir, "examples", "projects", "rholex");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
const mainPath = join(projectDir, "src", "main.rho");


/** Run the compiled tool binary over stdin bytes; returns what it printed.
 * The host hands the write callback decoded text, so stdout is a string. */
async function runLexer(wasm, stdinBytes) {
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
  return {
    value,
    live,
    stdout: stdout.text,
    stderrText: stderr.text,
  };
}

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

/** Every .rho source in the repo, fixtures included. */
function corpusFiles() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue; // scratch and cache dirs stay out
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        walk(p);
      } else if (name.endsWith(".rho")) {
        files.push(p);
      }
    }
  };
  walk(join(rootDir, "examples"));
  walk(join(rootDir, "demo"));
  walk(join(rootDir, "showcase"));
  return files.sort();
}

/** Split a buffer into lines the way readLine hands them out. */
function lineStarts(buf) {
  const starts = [0];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a) starts.push(i + 1);
  }
  return starts;
}

// ------------------------------------------------------------- programs --

describe("rholex programs", () => {
  const wasmCache = new Map();

  it("compiles the tool once for the suite", async () => {
    const wasm = await compileTool();
    wasmCache.set("tool", wasm);
    assert.ok(wasm.length > 0);
  });

  it("rho test runs the fixture suite green — the verdict is the run's exit status", () => {
    const run = spawnSync(process.execPath, [cliPath, "test", join("examples", "projects", "rholex")], {
      cwd: rootDir,
      encoding: "utf8",
    });
    assert.equal(
      run.status,
      0,
      `rho test examples/projects/rholex must pass:\n${run.stdout}\n${run.stderr}`,
    );
    assert.equal(
      run.stdout,
      ["✔ rholex fixtures — kinds, spans, literals, recovery, JSON shape", "1 passed, 0 failed", ""].join("\n"),
    );
    assert.equal(run.stderr, "", "a green run keeps stderr silent");
  });

  it("the negative control: a corrupted expectation fails the run by exit status", () => {
    // Copy the suite beside itself (its imports resolve against its own
    // directory), corrupt one expected span, run the copy directly, and
    // require a nonzero exit whose output names the broken check. The
    // copy is discarded afterwards. It parks under src/.scratch/ — a dot
    // directory every project walker skips — because node --test runs
    // these files in parallel and the examples-tree walkers (the
    // showcase-project legs, `prettier --check examples`) must never see
    // the half-existence of a scratch copy. The copy's directory-less
    // imports gain the one-level climb.
    const scratchDir = join(projectDir, "src", ".scratch");
    const testPath = join(projectDir, "src", "rholex.test.rho");
    const copyPath = join(scratchDir, "rholex-corrupted.test.rho");
    const source = readFileSync(testPath, "utf8");
    const corrupted = source
      .replace("Mut@1:5[mut]", "Mut@1:6[mut]")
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
      assert.match(run.stdout, /✘ rholex fixtures .* — main\(\) returned 1/);
      // The suite's report embeds the whole rendered text of both sides;
      // the runner indents every payload line with two spaces, so the
      // continuation lines carry that indent. std/test renders the sides
      // unquoted (the one-equality law's Show spellings).
      assert.match(run.stderr, /A keywords and spans: want Let@1:1\[let\]\n {2}Mut@1:6\[mut\]/);
    } finally {
      rmSync(scratchDir, { recursive: true, force: true });
    }
  });

  it("the fixture suite compiles and runs leak-free", async () => {
    const source = readFileSync(join(projectDir, "src", "rholex.test.rho"), "utf8");
    const project = compileProject(source, {
      path: join(projectDir, "src", "rholex.test.rho"),
      resolve: diskResolver(), scopes: stdScopes(),
    });
    assert.equal(project.result.ok, true);
    const run = await runLexer(project.result.wasm, Buffer.alloc(0));
    assert.equal(run.value, 0, "the suite's own exit status");
    assert.equal(run.live, 0, "__rho_live_objects() must be 0 after main()");
  });

  it("the project's .rho sources are formatter-clean", () => {
    // formatResult, not format: a plain `format(x) === x` holds also when
    // the printer REFUSED the file (unplaced comments), which is the
    // drift this leg exists to catch.
    for (const file of [
      join("src", "main.rho"),
      join("src", "rholex.rho"),
      join("src", "rholex.test.rho"),
      join("src", "srcin.rho"),
    ]) {
      const source = readFileSync(join(projectDir, file), "utf8");
      const result = formatResult(source);
      assert.equal(
        result.unplacedComments,
        0,
        `${file}: ${result.unplacedComments} comment(s) the formatter cannot place`,
      );
      assert.equal(result.text, source, `${file} is not formatter-clean`);
    }
  });

  it("runs under rho run --wasmtime with stdin piped", () => {
    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (wasmtime.error || wasmtime.status !== 0) {
      return; // skipped: no wasmtime on PATH
    }
    const sample = readFileSync(join(rootDir, "examples", "fibonacci.rho"));
    const run = spawnSync(
      "node",
      [cliPath, "run", join("examples", "projects", "rholex"), "--wasmtime"],
      { input: sample, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    assert.equal(run.status, 0, `wasmtime run failed: ${run.stderr}`);
    const first = (run.stdout ?? "").split("\n")[0];
    assert.match(first, /^\{"col":\d+,"kind":"[^"]+","lexeme":"/);
  });
});

// ----------------------------------------------------------- the corpus --

describe("rholex corpus law", () => {
  const files = corpusFiles();

  it(`tokenizes ${files.length} repo sources cleanly, with agreement and a fixed point`, async () => {
    const wasm = await compileTool();
    let totalTokens = 0;
    for (const file of files) {
      const src = readFileSync(file);
      const rel = file.slice(rootDir.length);
      const run = await runLexer(wasm, src);
      assert.equal(
        run.stderrText,
        "",
        `${rel}: unexpected stderr diagnostics`,
      );
      assert.equal(run.value, 0, `${rel}: exit status must be 0`);
      assert.equal(run.live, 0, `${rel}: leaked heap objects`);

      const outLines = run.stdout.split("\n");
      assert.equal(
        outLines[outLines.length - 1],
        "",
        `${rel}: output ends with a newline`,
      );
      outLines.pop();
      assert.ok(outLines.length >= 1, `${rel}: at least the Eof token`);
      totalTokens += outLines.length;

      const tokens = outLines.map((l, i) => {
        const o = JSON.parse(l); // throws, and the assert frame names the file
        assert.deepEqual(
          Object.keys(o).sort(),
          ["col", "kind", "lexeme", "line"],
          `${rel} token ${i}: schema`,
        );
        assert.equal(typeof o.col, "number", `${rel} token ${i}: col`);
        assert.equal(typeof o.line, "number", `${rel} token ${i}: line`);
        assert.equal(typeof o.kind, "string", `${rel} token ${i}: kind`);
        assert.equal(typeof o.lexeme, "string", `${rel} token ${i}: lexeme`);
        return o;
      });

      // Monotonic spans: never backwards, never overlapping.
      let prev = null;
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        assert.ok(t.line >= 1 && t.col >= 1, `${rel} token ${i}: 1-based`);
        if (prev !== null) {
          const forward =
            t.line > prev.line || (t.line === prev.line && t.col > prev.col);
          assert.ok(forward, `${rel} token ${i}: spans must move forward`);
          if (t.line === prev.line) {
            const prevLen = Buffer.byteLength(prev.lexeme, "utf8");
            assert.ok(
              t.col >= prev.col + prevLen,
              `${rel} token ${i}: overlaps the previous lexeme`,
            );
          }
        }
        prev = t;
      }
      const eof = tokens[tokens.length - 1];
      assert.equal(eof.kind, "Eof", `${rel}: the stream ends with Eof`);

      // Source agreement: each lexeme is the file's own bytes at its span.
      const starts = lineStarts(src);
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.kind === "Eof") continue;
        assert.ok(
          t.line - 1 < starts.length,
          `${rel} token ${i}: line in range`,
        );
        const at = starts[t.line - 1] + t.col - 1;
        const len = Buffer.byteLength(t.lexeme, "utf8");
        const slice = src.subarray(at, at + len).toString("utf8");
        assert.equal(
          slice,
          t.lexeme,
          `${rel} token ${i} (${t.kind} at ${t.line}:${t.col}): lexeme must be the file's own bytes`,
        );
      }

      // Fixed point: whitespace-normalized reconstruction re-lexes to
      // the identical stream. Every lexeme goes back at its span; every
      // byte not covered by a lexeme becomes a space, except the file's
      // newlines survive so line numbers stay put.
      const rebuild = Buffer.alloc(src.length, 0x20);
      for (let i = 0; i < src.length; i++) {
        if (src[i] === 0x0a) rebuild[i] = 0x0a;
      }
      for (const t of tokens) {
        if (t.kind === "Eof") continue;
        const at = starts[t.line - 1] + t.col - 1;
        const bytes = Buffer.from(t.lexeme, "utf8");
        bytes.copy(rebuild, at);
        for (let k = 0; k < bytes.length; k++) {
          // Newlines inside multi-line lexemes were already placed.
          if (rebuild[at + k] !== 0x0a || bytes[k] === 0x0a) {
            rebuild[at + k] = bytes[k];
          }
        }
      }
      const run2 = await runLexer(wasm, rebuild);
      assert.equal(run2.value, 0, `${rel}: re-lex exit status`);
      const lines2 = run2.stdout.split("\n");
      if (lines2[lines2.length - 1] === "") lines2.pop();
      assert.equal(
        lines2.length,
        tokens.length,
        `${rel}: re-lex token count`,
      );
      for (let i = 0; i < tokens.length; i++) {
        const a = tokens[i];
        const b = JSON.parse(lines2[i]);
        assert.deepEqual(
          [b.kind, b.lexeme, b.line, b.col],
          [a.kind, a.lexeme, a.line, a.col],
          `${rel} token ${i}: re-lex must be a fixed point`,
        );
      }
    }
    assert.ok(totalTokens > 20000, `expected a large corpus, got ${totalTokens}`);
  });
});

// -------------------------------------------------- blank-line contract --

describe("rholex blank-line handling", () => {
  it("sources with blank lines get the file's own line numbers", async () => {
    const wasm = await compileTool();
    const src = Buffer.from("fn a() {\n}\n\nfn b() {\n}\n");
    const run = await runLexer(wasm, src);
    assert.equal(run.value, 0, run.stderrText);
    const tokens = run.stdout
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l));
    const idents = tokens.filter((t) => t.kind === "Ident");
    assert.deepEqual(
      idents.map((t) => [t.lexeme, t.line]),
      [
        ["a", 1],
        ["b", 4],
      ],
      "blank lines must not shift later line numbers",
    );
  });

  it("runs of blank lines and trailing blank lines stay well-formed", async () => {
    const wasm = await compileTool();
    const src = Buffer.from("fn a() {\n}\n\n\n\nfn b() {\n}\n\n\n");
    const run = await runLexer(wasm, src);
    assert.equal(run.value, 0, run.stderrText);
    const tokens = run.stdout
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l));
    const idents = tokens.filter((t) => t.kind === "Ident");
    assert.deepEqual(
      idents.map((t) => [t.lexeme, t.line]),
      [
        ["a", 1],
        ["b", 6],
      ],
    );
    assert.equal(tokens[tokens.length - 1].kind, "Eof");
  });
});

// ------------------------------------------------------ malformed input --

describe("rholex malformed input", () => {
  const cases = [
    ["unterminated string", Buffer.from('let s = "abc'), /unterminated string literal/],
    ["unterminated block comment", Buffer.from("/* never"), /unterminated block comment/],
    ["hex with no digits", Buffer.from("let x = 0x_;"), /expected hexadecimal digits/],
    ["0x then a word lexes as zero with a suffix", Buffer.from("let x = 0x;"), /unknown numeric literal suffix 'x'/],
    ["bad binary digit", Buffer.from("let x = 0b12;"), /invalid digit '2' in binary literal/],
    ["exponent with no digits", Buffer.from("let x = 1e;"), /expected exponent digits/],
    ["unknown suffix", Buffer.from("let x = 12q;"), /unknown numeric literal suffix 'q'/],
    ["unknown escape", Buffer.from('let s = "\\q";'), /unknown escape sequence/],
    ["bad hex escape", Buffer.from('let s = "\\xZZ";'), /invalid hex escape sequence/],
    ["stray byte", Buffer.from("let x = 1 ` 2;"), /unexpected character '`'|'\\u\{60\}'/],
    ["empty char literal", Buffer.from("let c = '';"), /empty character literal/],
    ["multi char literal", Buffer.from("let c = 'ab';"), /may only contain a single character/],
    [
      "all of them at once, still no trap",
      Buffer.from('let s = "abc\nlet x = 0x;\n`'),
      /unterminated string literal/,
    ],
  ];

  for (const [name, input, stderrRe] of cases) {
    it(`${name}: exit 1, positioned stderr, stream runs to Eof`, async () => {
      const wasm = await compileTool();
      const run = await runLexer(wasm, input);
      assert.equal(run.value, 1, `${name}: exit status must be 1`);
      assert.match(run.stderrText, stderrRe, `${name}: stderr message`);
      assert.match(run.stderrText, /rholex: \d+:\d+:/, `${name}: positioned`);
      const tokens = run.stdout
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l));
      assert.equal(
        tokens[tokens.length - 1].kind,
        "Eof",
        `${name}: stream must reach Eof`,
      );
    });
  }

  it("diagnostics are capped with a note, and a 400,000-byte hostile input does not trap", async () => {
    const wasm = await compileTool();
    // 400k stray bytes, each an unexpected-character diagnostic ('`' —
    // '@' is the at-binding now and '#' the attribute marker, both
    // valid tokens).
    const big = Buffer.alloc(400_000, 0x60); // '`'
    const run = await runLexer(wasm, big);
    assert.equal(run.value, 1);
    const notes = run.stderrText.split("\n").filter((l) => l !== "");
    const capped = notes.filter((l) => l.startsWith("rholex: ")).length;
    assert.ok(capped <= 21, `at most diagLimit() notes plus the cap note: ${capped}`);
    assert.match(run.stderrText, /too many diagnostics; stopped reporting/);
    const tokens = run.stdout
      .split("\n")
      .filter((l) => l !== "");
    assert.equal(tokens.length, 400_001, "one Error token per byte, plus Eof");
    assert.equal(JSON.parse(tokens[tokens.length - 1]).kind, "Eof");
  });
});

// ---------------------------------------------------------- measurements --

describe("rholex measurements (reported, not asserted hard)", () => {
  it("compile time, wasm size, and a ~2 MB source on both engines", async () => {
    const report = [];

    const t0 = performance.now();
    const wasm = await compileTool();
    report.push(`compile examples/projects/rholex: ${(performance.now() - t0).toFixed(1)} ms`);
    report.push(`wasm size: ${wasm.length.toLocaleString("en-US")} bytes`);

    // A synthetic ~2 MB source with every token shape, blank lines
    // included. It need not compile; it only has to lex.
    const parts = [];
    const unit = `// section k\nfn f${"x".repeat(4)}(n: i32) -> i32 {\n  let mut acc = 0xFF_byte + 0b1010_1100 + 1_234_567i64;\n  let s = "field:${"\\t"}${'{'}n{'}'}\\n";\n  let c = '\\n';\n  let f = 1.25e-8f64;\n  if acc > n && acc != 0 || !(acc < 12) {\n    acc <<= 2;\n    acc += n as i32 % 7;\n  } else {\n    acc >>= 1;\n  }\n  // trailing comment\n  acc\n}\n\n`;
    let size = 0;
    let k = 0;
    while (size < 2_000_000) {
      parts.push(unit.replaceAll("k", String(k % 10)));
      size += unit.length;
      k += 1;
    }
    const big = Buffer.from(parts.join(""));
    report.push(`synthetic source: ${(big.length / 1024 / 1024).toFixed(2)} MB`);

    let fed = false;
    const instance = await instantiateRho(
      wasm.slice(),
      () => {},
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
    assert.equal(value, 0, "synthetic source lexes clean");
    const outTokens = instance.exports.__rho_live_objects();
    assert.equal(outTokens, 0, "no leak");
    report.push(
      `tokenize (node engine): ${msNode.toFixed(0)} ms wall in main() = ${(big.length / 1024 / 1024 / (msNode / 1000)).toFixed(1)} MB/s`,
    );

    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (!wasmtime.error && wasmtime.status === 0) {
      const walls = [];
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const proc = spawnSync(
          "node",
          [cliPath, "run", join("examples", "projects", "rholex"), "--wasmtime"],
          { input: big, encoding: "utf8", maxBuffer: 1 << 28 },
        );
        walls.push(performance.now() - t);
        assert.equal(proc.status, 0, `wasmtime run failed: ${proc.stderr}`);
      }
      const best = Math.min(...walls);
      report.push(
        `tokenize (wasmtime incl. node CLI + startup): min ${best.toFixed(0)} ms of 3 = ${(big.length / 1024 / 1024 / (best / 1000)).toFixed(1)} MB/s`,
      );
    } else {
      report.push("wasmtime: skipped, not on PATH");
    }

    console.log("---- rholex measurements ----");
    for (const line of report) {
      console.log(line);
    }
  });
});
