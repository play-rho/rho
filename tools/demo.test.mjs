/**
 * Integration tests for the JSON demo under `demo/`.
 *
 * The engine lives in std/json since the std promotion; the demo
 * programs are its CLI shells.
 *
 * Covers, in order:
 * 1. `demo/tools/json/main.rho` and `demo/tools/json/json.test.rho`
 *    compile as multi-file projects (over std/json) and leave no
 *    heap objects behind. The fixture suite (`json.test.rho`) asserts
 *    its own expectations in code — its verdict is its run's exit
 *    status — and `rho test demo/tools/json` judges it; the showcase
 *    drivers (`demo/std/`, the JSON entry) print their unit's headline
 *    laws, the exit status judges (0), and the printed lines are pinned
 *    in code below (comments carry prose, never machine expectations).
 * 2. Every `.rho` source under `demo/` (std/json included) is
 *    formatter-clean.
 * 3. The same programs run under `rho run --wasmtime` (the CLI on PATH).
 * 4. A seeded number fuzz: 235 generated and hand-picked numeric inputs
 *    are parsed by the std library and re-serialized; each printed form is
 *    checked bit-for-bit against what Node's own JSON.parse/Number give,
 *    and reparsed by JSON.parse to confirm the printed form is valid
 *    round-tripping JSON.
 * 5. Measurements: compile time, wasm size, and a ~55 KB parse microbench
 *    (node and wasmtime), printed for the report.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import {
  compileProject,
  formatResult,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { ensureStdInstall } from "./std-install.mjs";

const demoDir = fileURLToPath(new URL("../demo/", import.meta.url));
const rootDir = fileURLToPath(new URL("../", import.meta.url));
// The canonical std tree: the drivers compile as members of the std
// package, whose root resolves the units' own sibling imports
// (`import "bigint";` from inside json/ — the package-root location the
// candidate law searches).
const stdDir = join(rootDir, "packages", "std", "src");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");

// The json module's files: the unit list's directory shape, entry first.
const jsonFiles = () => {
  const flat = join(stdDir, "json.rho");
  if (existsSync(flat)) return [flat];
  const walk = (dir, prefix = []) => {
    const found = [];
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) found.push(...walk(p, [...prefix, entry.name]));
      else if (entry.name.endsWith(".rho")) found.push(p);
    }
    return found;
  };
  return walk(join(stdDir, "json"));
};

/**
 * The showcase roots: the JSON demo's entry and the std-exercise drivers
 * (`demo/std/<unit>/main.rho`) — self-contained roots that put the std
 * units with no other demo presence — base64, checked, deque, inflate,
 * parse, time, wav — on the runnable showcase, each printing its unit's
 * headline laws. `stdout` is the exact output a clean run writes, pinned
 * here in code (`null` for the fixture suite, whose verdict is its exit
 * status and whose stdout is the test runner's own report). Same law for
 * every root: compile as a multi-file project, run in wasm, answer exit
 * status 0, end with zero live heap objects.
 */
const SHOWCASE_ROOTS = [
  {
    file: join("tools", "json", "main.rho"),
    stdout: [
      `canonical: {"name":"rho JSON demo","nums":[0,0.5,-0,1e999,100000000000000000000],"ok":true,"tags":["json","wasm"]}`,
      "roundtrip: ok",
      "depth 600: ok",
      "error demo at byte 4: expected ':' after object key",
    ],
  },
  { file: join("tools", "json", "json.test.rho"), stdout: null },
  {
    file: join("std", "base64", "main.rho"),
    stdout: [
      "enc f/fo/foo/foob/foobar = Zg== / Zm8= / Zm9v / Zm9vYg== / Zm9vYmFy",
      "dec Zm9vYmFy -> foobar",
      "dec Zg= -> refused (invalid base64 length) at 3",
    ],
  },
  {
    file: join("std", "checked", "main.rho"),
    stdout: [
      "add 2147483646+1 = Some(2147483647), 2147483647+1 = None",
      "sub -2147483648-1 = None, mul 65536*65536 = None",
      "add64 9223372036854775807+1 = None",
      "wrappingAdd 2147483647+1 = -2147483648, saturatingAdd 2147483647+1 = 2147483647",
    ],
  },
  {
    file: join("std", "deque", "main.rho"),
    stdout: [
      "fifo 1..5 = 1 2 3 4 5",
      "peek front=1 back=5, len=5",
      "lifo 1..5 = 5 4 3 2 1",
      "pop empty = None, front empty = None",
    ],
  },
  {
    file: join("std", "inflate", "main.rho"),
    stdout: [
      "doc 360 bytes -> zlib 56, gzip 68",
      "zlib round trip true, gzip round trip true, raw round trip true",
    ],
  },
  {
    file: join("std", "parse", "main.rho"),
    stdout: [
      "parseI32 2147483647 = ok 2147483647, 2147483648 = refused",
      "parseI64In ff/16 = ok 255, parseI64 -9223372036854775808 = ok -9223372036854775808",
      "parseF64 2.5e3 = ok 2500.0, 1e999 = inf, abc = refused",
    ],
  },
  {
    file: join("std", "time", "main.rho"),
    stdout: [
      "epoch = (1970,1,1 0:0:0), 2026-12-18 -> day 20805, back (2026,12,18 0:0:0)",
      "leap 1900=false 2000=true 2100=false, Feb 2024 = 29 days",
      "2 days = 172800.0, rfc3339(0) = 1970-01-01T00:00:00Z",
      "addChecked max+1s = None, subChecked min-1s = None",
    ],
  },
  {
    file: join("std", "wav", "main.rho"),
    stdout: [
      "32-bit mono, 8 frames -> 76 bytes (44-byte header + 32 data)",
      "read ch=1 rate=8000 bits=32 frames=8, first=-3500 last=3500",
      "write-read-write stable = true",
      "8-bit mono, 3 samples -> 48 bytes (odd data size pads to even)",
    ],
  },
];

async function runProject(entryPath) {
  const project = compileProject(readFileSync(entryPath, "utf8"), {
    path: entryPath,
    resolve: diskResolver(),
      scopes: stdScopes(),
  });
  const result = project.result;
  assert.equal(
    result.ok,
    true,
    `compile failed:\n${result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const value = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { value, live, stdout: stdout.text, wasmBytes: result.wasm.length };
}

function runCli(args) {
  ensureStdInstall();
  return spawnSync("node", [cliPath, ...args], { encoding: "utf8" });
}

// ------------------------------------------------------------- programs --

describe("demo programs", () => {
  for (const { file, stdout } of SHOWCASE_ROOTS) {
    it(`${file}: compiles, runs clean, answers 0, leaks nothing`, async () => {
      const { value, live, stdout: printed, wasmBytes } = await runProject(
        join(demoDir, file),
      );
      // The verdict is the exit status: every root answers 0 — the showcase
      // drivers by construction, the fixture suite through test.exitCode.
      assert.equal(value, 0, "main() return value (the exit status)");
      if (stdout !== null) {
        assert.equal(
          printed,
          stdout.join("\n") + "\n",
          "stdout lines (pinned in code)",
        );
      }
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
      assert.ok(wasmBytes > 0);
    });
  }

  it("every demo .rho source and std/json is formatter-clean", () => {
    // formatResult, not format: a plain `format(x) === x` holds also when
    // the printer REFUSED the file (unplaced comments make it return the
    // input untouched), which is exactly the drift this leg must catch —
    // a source `rho fmt --check` warns about. Every .rho file under
    // demo/ (tools, std drivers, interop, the desktop demo) is checked,
    // so the tree-wide claim `rho fmt --check demo` makes stays pinned.
    const files = jsonFiles();
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith(".rho")) files.push(p);
      }
    };
    walk(demoDir);
    assert.ok(files.length > 40, `expected the whole demo tree, got ${files.length} files`);
    // node --test runs the tools suites in parallel, and the initool,
    // csvjson and rholex negative controls park their *-corrupted.test.rho
    // scratch copy beside the original for the length of one `rho test` run
    // before deleting it, so this walk can name a copy the delete has
    // already claimed. Scratch names are never committed tree content — a
    // vanished file carrying one is skipped; a vanished file by any other
    // name is a real drift and rethrows. (demoDir ends with a separator —
    // it comes from a URL — so the prefix test uses the separator it
    // already carries; demoDir + sep was a double slash that never
    // matched, and every vanished scratch copy rethrew instead of
    // skipping.)
    const demoPrefix = demoDir.endsWith(sep) ? demoDir : demoDir + sep;
    for (const file of files) {
      let source;
      try {
        source = readFileSync(file, "utf8");
      } catch (error) {
        if (
          error?.code === "ENOENT" &&
          file.startsWith(demoPrefix) &&
          basename(file).endsWith("-corrupted.test.rho")
        ) {
          continue;
        }
        throw error;
      }
      const result = formatResult(source);
      assert.equal(
        result.unplacedComments,
        0,
        `${file}: ${result.unplacedComments} comment(s) the formatter cannot place`,
      );
      assert.equal(
        result.text,
        source,
        `${file} is not formatter-clean (rho fmt would rewrite it)`,
      );
    }
  });

  it("both programs run under rho run --wasmtime", () => {
    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (wasmtime.error || wasmtime.status !== 0) {
      return; // skipped: no wasmtime on PATH
    }
    for (const file of ["main.rho", "json.test.rho"]) {
      const run = runCli(["run", join("demo", "tools", "json", file), "--wasmtime"]);
      assert.equal(run.status, 0, `wasmtime run failed for ${file}`);
    }
  });
});

// ----------------------------------------------------------------- fuzz --

/** Deterministic LCG so the suite never flakes. */
function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

const WIDTH = 28; // padding width for one fuzz case, spaces to the right

function pushCaseLines(cases) {
  const lines = [];
  lines.push("fn c28(mut b: Bytes, p1: char, p2: char, p3: char, p4: char, p5: char, p6: char, p7: char, p8: char, p9: char, p10: char, p11: char, p12: char, p13: char, p14: char, p15: char, p16: char, p17: char, p18: char, p19: char, p20: char, p21: char, p22: char, p23: char, p24: char, p25: char, p26: char, p27: char, p28: char) {");
  for (let i = 1; i <= 28; i++) {
    lines.push(`  b.push(p${i} as i32);`);
  }
  lines.push("}");
  lines.push("");
  lines.push("fn printAscii(b: Bytes) {");
  lines.push("  let mut i = 0;");
  lines.push("  while i < b.len() {");
  lines.push("    let c = b.get(i);");
  lines.push("    if c >= 0x20 && c < 0x7F {");
  lines.push('      print("${c as byte as char}");');
  lines.push("    } else {");
  lines.push('      print("?");');
  lines.push("    }");
  lines.push("    i += 1;");
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("fn main() -> i32 {");
  for (const digits of cases) {
    lines.push("  let f = Bytes.new();");
    const chars = [...digits.padEnd(WIDTH, " ")];
    const args = chars
      .map((ch) => (ch === " " ? "' '" : `'${ch}'`))
      .join(", ");
    lines.push(`  c28(f, ${args});`);
    lines.push("  let r = json.parse(f);");
    lines.push("  match r {");
    lines.push("    Result.Ok(v) => {");
    lines.push("      let text = json.serialize(v);");
    lines.push("      printAscii(text);");
    lines.push('      println("");');
    lines.push("    },");
    lines.push("    Result.Err(_) => {");
    lines.push('      println("!");');
    lines.push("    },");
    lines.push("  }");
  }
  lines.push("  0");
  lines.push("}");
  return lines.join("\n");
}

function fuzzCases() {
  const random = makeRandom(20261211);
  const cases = [];
  const digitChar = (r) => "0123456789"[Math.floor(r * 10)];

  // Fast-path region: 1..16 mantissa digits, exponent -22..22.
  for (let i = 0; i < 60; i++) {
    const len = 1 + Math.floor(random() * 16);
    let d = digitChar(0.1 + random() * 0.9); // 1..9: JSON forbids leading zeros
    for (let k = 1; k < len; k++) {
      d += digitChar(random());
    }
    const e = Math.floor(random() * 45) - 22;
    if (random() < 0.5) {
      cases.push(`${d}.${d}e${e}`);
    } else {
      cases.push(`${d}e${e}`);
    }
  }
  // Slow-path region: wide exponents.
  for (let i = 0; i < 60; i++) {
    const len = 1 + Math.floor(random() * 16);
    let d = digitChar(0.1 + random() * 0.9); // 1..9: JSON forbids leading zeros
    for (let k = 1; k < len; k++) {
      d += digitChar(random());
    }
    const e = Math.floor(random() * 620) - 320;
    cases.push(`${d}e${e}`);
  }
  // Subnormal cluster.
  for (let i = 0; i < 40; i++) {
    const len = 1 + Math.floor(random() * 8);
    let d = "";
    for (let k = 0; k < len; k++) {
      d += digitChar(random());
    }
    const e = -(320 + Math.floor(random() * 5));
    cases.push(`0.${d}e${e}`);
  }
  // Power-of-two boundary integers.
  for (const bits of [52, 53, 62, 63, 64]) {
    const base = 2n ** BigInt(bits);
    for (const off of [-2n, -1n, 0n, 1n, 2n]) {
      cases.push((base + off).toString());
    }
  }
  // Random pure integers, in and out of i64 range.
  for (let i = 0; i < 30; i++) {
    const len = 1 + Math.floor(random() * 25);
    let d = digitChar(random() * 0.9 + 0.05); // 1..9 leading
    for (let k = 1; k < len; k++) {
      d += digitChar(random());
    }
    cases.push(random() < 0.5 ? "-" + d : d);
  }
  // Doubles from Node's own shortest repr (includes e-notation inputs).
  for (let i = 0; i < 20; i++) {
    const v = (random() * 2 - 1) * 10 ** (random() * 600 - 300);
    cases.push(String(v));
  }
  // Hand-picked specials.
  cases.push(
    "0",
    "-0",
    "0.0",
    "-0.0",
    "1e999",
    "-1e999",
    "1e-999",
    "9007199254740993",
    "9223372036854775807",
    "-9223372036854775808",
    String(1.7976931348623157e308),
    String(2.2250738585072014e-308),
    String(Number.MIN_VALUE),
    "0.0000001",
  );
  // The push width is fixed; keep only cases that fit.
  return cases.filter((c) => c.length <= WIDTH - 2);
}

describe("json number fuzz vs Node", () => {
  const cases = fuzzCases();

  it(`parses and re-serializes ${cases.length} cases bit-exactly`, async () => {
    // The generated driver is the root program and imports std/json;
    // the library's `pub` stays inert there (public-surface notation), the
    // way every consumer of the unit compiles it.
    const driver = 'import "json";\n\n' + pushCaseLines(cases) + "\n";
    const project = compileProject(driver, {
      path: join(stdDir, "fuzz_driver.rho"),
      resolve: diskResolver(),
      scopes: stdScopes(),
    });
    assert.equal(
      project.result.ok,
      true,
      `fuzz program failed to compile:\n${project.result.diagnostics
        .map((d) => d.message)
        .join("\n")}`,
    );
    const stdout = { text: "" };
    const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    });
    assert.equal(instance.exports.main(), 0);
    assert.equal(instance.exports.__rho_live_objects(), 0, "fuzz leaked");

    const lines = stdout.text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    assert.equal(lines.length, cases.length, "one output line per case");

    let checked = 0;
    for (let i = 0; i < cases.length; i++) {
      const digits = cases[i];
      const rhoText = lines[i];
      assert.ok(!rhoText.startsWith("!"), `case ${digits} failed to parse`);
      if (/^-?\d+$/.test(digits) && digits !== "-0") {
        // Integer law: fits i64 -> exact decimal out.
        const v = BigInt(digits);
        if (
          v >= -(2n ** 63n) &&
          v <= 2n ** 63n - 1n
        ) {
          assert.equal(BigInt(rhoText), v, `integer case ${digits}`);
          checked += 1;
          continue;
        }
      }
      // Float law: the printed decimal denotes the identical double.
      const expected = JSON.parse(digits);
      const actual = Number(rhoText);
      assert.ok(
        Object.is(actual, expected),
        `float case ${digits}: rho printed ${rhoText} (=${actual}), Node gives ${expected}`,
      );
      // The printed form must itself be valid JSON that parses back.
      assert.ok(
        Object.is(JSON.parse(rhoText), expected),
        `reparse of ${rhoText} diverged from ${expected}`,
      );
      checked += 1;
    }
    assert.ok(checked >= cases.length);
  });
});

// ---------------------------------------------------------- measurements --

describe("json demo measurements (reported, not asserted hard)", () => {
  it("compile time, wasm size, and the ~55 KB parse microbench", async () => {
    const report = [];

    // The unit's full public surface, compiled as a program importing it:
    // the touch-all driver keeps every public function reachable, so the
    // size is the whole-API number with nothing tree-shaken away.
    const apiDriver = `import "json";

fn docOf(s: string) -> Bytes {
  let mut b = Bytes.new();
  for c in s {
    b.push(c as i32);
  }
  b
}

fn main() -> i32 {
  let doc = docOf("[1, -2.5e3, null, false, {\\"k\\": \\"v\\", \\"n\\": 9223372036854775807}]");
  let mut n = 0;
  match json.parse(doc) {
    Result.Ok(v) => {
      n += json.depth(v);
      n += json.arrLen(v);
      n += json.memberCount(v);
      if json.isNull(v) { n += 1; }
      match json.at(v, 0) {
        Option.Some(x) => { n += json.depth(x); }
        Option.None => {}
      }
      match json.memberAt(v, 1) {
        Option.Some(m) => { n += m.key.len(); n += json.depth(m.val); }
        Option.None => {}
      }
      match json.findMember(v, docOf("n")) {
        Option.Some(x) => { n += json.depth(x); }
        Option.None => {}
      }
      match json.asBool(v) {
        Option.Some(b) => { if b { n += 1; } }
        Option.None => {}
      }
      match json.asInt(v) {
        Option.Some(i) => { n += i as i32; }
        Option.None => {}
      }
      match json.asFloat(v) {
        Option.Some(f) => { if f != 0.0 { n += 1; } }
        Option.None => {}
      }
      match json.asStr(v) {
        Option.Some(s) => { n += s.len(); }
        Option.None => {}
      }
      if json.equal(v, v) { n += 1; }
      n += json.serialize(v).len();
    }
    Result.Err(e) => {
      n += json.errMsg(e).len();
      n += json.errPos(e);
    }
  }
  n += json.bytesCompare(doc, doc);
  if json.bytesEqual(doc, doc) { n += 1; }
  n
}
`;
    const t0 = performance.now();
    const api = compileProject(apiDriver, {
      path: join(stdDir, "api_driver.rho"),
      resolve: diskResolver(),
      scopes: stdScopes(),
    });
    const compileMs = performance.now() - t0;
    assert.equal(
      api.result.ok,
      true,
      `api driver failed to compile:\n${api.result.diagnostics
        .map((d) => d.message)
        .join("\n")}`,
    );
    report.push(
      `compile std/json (touch-all driver): ${compileMs.toFixed(1)} ms`,
    );
    report.push(
      `wasm size (full public API): ${api.result.wasm.length.toLocaleString("en-US")} bytes`,
    );

    const tB0 = performance.now();
    const bench = compileProject(
      readFileSync(join(demoDir, "tools", "json", "bench-json.rho"), "utf8"),
      {
        path: join(demoDir, "tools", "json", "bench-json.rho"),
        resolve: diskResolver(),
      scopes: stdScopes(),
      },
    );
    const benchCompileMs = performance.now() - tB0;
    assert.equal(bench.result.ok, true);
    report.push(
      `compile demo/tools/json/bench-json.rho (+json.rho): ${benchCompileMs.toFixed(1)} ms`,
    );
    report.push(
      `wasm size (bench): ${bench.result.wasm.length.toLocaleString("en-US")} bytes`,
    );

    const sink = (chunk, fd) => {
      if (fd === 2) process.stderr.write(chunk);
    };
    const runOnce = async () => {
      const instance = await instantiateRho(bench.result.wasm.slice(), sink);
      const t = performance.now();
      const value = instance.exports.main();
      return { ms: performance.now() - t, value, live: instance.exports.__rho_live_objects() };
    };
    await runOnce(); // warmup
    const runs = [];
    for (let i = 0; i < 5; i++) {
      runs.push(await runOnce());
    }
    const best = runs.reduce((a, b) => (b.ms < a.ms ? b : a));
    assert.equal(best.value, 55301, "bench checksum (document size)");
    assert.equal(best.live, 0, "bench leaked");

    // Build-only baseline: same document, no parsing.
    const buildProj = compileProject(
      readFileSync(join(demoDir, "tools", "json", "bench-build.rho"), "utf8"),
      {
        path: join(demoDir, "tools", "json", "bench-build.rho"),
        resolve: diskResolver(),
      scopes: stdScopes(),
      },
    );
    assert.equal(buildProj.result.ok, true);
    const buildInstance = await instantiateRho(
      buildProj.result.wasm.slice(),
      sink,
    );
    const tBuild = performance.now();
    buildInstance.exports.main();
    const buildMs = performance.now() - tBuild;

    const perRound = (best.ms - buildMs) / 10;
    report.push(
      `bench (node): build 55,301-byte doc + 10x (parse + depth) = ${best.ms.toFixed(
        1,
      )} ms total; build alone ${buildMs.toFixed(2)} ms; ~${perRound.toFixed(
        2,
      )} ms per round (~${((55301 / 1024 / perRound) * 1000).toFixed(
        0,
      )} KB/s parsed)`,
    );

    const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (!wasmtime.error && wasmtime.status === 0) {
      const walls = [];
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const proc = runCli([
          "run",
          join("demo", "tools", "json", "bench-json.rho"),
          "--wasmtime",
        ]);
        walls.push(performance.now() - t);
        // The exit status is main()'s return truncated to the low byte: the
        // document size 55301 & 255 is 5, so status 5 IS the success value
        // (the wasmtime path cannot print a quiet program's return value).
        assert.equal(proc.status, 5, "wasmtime bench exit status = size & 255");
      }
      report.push(
        `bench (wasmtime incl. startup): min ${Math.min(...walls).toFixed(0)} ms of 3`,
      );
    } else {
      report.push("bench (wasmtime): skipped, no wasmtime on PATH");
    }

    console.log("---- json demo measurements ----");
    for (const line of report) {
      console.log(line);
    }
  });
});
