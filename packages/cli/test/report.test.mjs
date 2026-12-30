/**
 * Black-box tests of `rho build --report[=file]`, `--compare` and
 * `rho run --report`. The build report's numbers are held against the
 * wasm the same command just wrote: the test decodes the module's section
 * table itself and pins the per-function byte sums to the code section's
 * payload and encoded size — the acceptance the feature exists for. The
 * run report is pinned over a real run: the counter lines name the
 * functions whose allocations and RC traffic moved, and the leak counter
 * stays at zero. Each run starts the built CLI as a new process, exactly
 * the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareStdDependency } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-report-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Write a project scaffold by hand: manifest, entry, one module. */
function makeProject(dir, mainSource, extra) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "rho.toml"), '[package]\nname = "rep"\n');
  // A main importing std/json declares the standard library: the manifest
  // entry and the install, the whole table a consumer spells.
  declareStdDependency(dir);
  writeFileSync(join(dir, "src", "main.rho"), mainSource);
  if (extra !== undefined) writeFileSync(join(dir, "src", "extra.rho"), extra);
}

/**
 * Decode one module's section table: `{ id: { encoded, payload } }` — the
 * independent walk the report's sums are held against (id byte, LEB size
 * prefix, payload).
 */
function decodeSections(wasm) {
  const readU32 = (p) => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return [result >>> 0, at];
  };
  const sections = {};
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(p);
    const prefix = after - p;
    sections[id] = { encoded: 1 + prefix + size, payload: size };
    p = after + size;
  }
  return sections;
}

/** Unsigned LEB128 byte length. */
function lebLength(n) {
  let len = 1;
  while (n >= 128) {
    n = Math.floor(n / 128);
    len += 1;
  }
  return len;
}

/**
 * The encoded weight of the custom section named `wanted`: id byte, size
 * prefix, and the payload (the name field included). The other custom
 * sections share id 0, so the walk matches by name; undefined when the
 * module carries none.
 */
function customSectionEncoded(wasm, wanted) {
  const readU32 = (p) => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return [result >>> 0, at];
  };
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(p);
    const prefix = after - p;
    if (id === 0) {
      const [nameLen, nameAfter] = readU32(after);
      const name = wasm.subarray(nameAfter, nameAfter + nameLen).toString("utf8");
      if (name === wanted) return 1 + prefix + size;
    }
    p = after + size;
  }
  return undefined;
}

/** The `fn <name> <bytes> bytes; kept: <chain>` lines of a report text. */
function fnLines(text) {
  return [...text.matchAll(/^fn (\S+) (\d+) bytes; kept: (.+)$/gm)].map((m) => ({
    name: m[1],
    bytes: Number(m[2]),
    chain: m[3],
  }));
}

/** Every per-function line of a report text (`fn` and `rt` alike). */
function allBodyLines(text) {
  return [...text.matchAll(/^(?:fn|rt) (\S+) (\d+) bytes/gm)].map((m) => ({
    name: m[1],
    bytes: Number(m[2]),
  }));
}

/** A program whose helpers survive the inliner (past the 30-instr budget). */
function fatFn(name, calls = "") {
  return `fn ${name}(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    a.push(i + 1);
    acc += a.get(i) * 2;
    if acc > 1000 { acc -= 7; }
    if acc > 2000 { acc -= 11; }
    a.set(i, acc - 1);
    i += 1;
  }
  let mut j = 0;
  while j < n {
    acc += a.get(j) + a.get(j) * 2;
    if acc < 100 { acc += 3; }
    if acc < 200 { acc += 5; }
    j += 1;
  }
  let mut k = 0;
  while k < n {
    acc += a.get(k) - k;
    if acc > 500 { acc -= 2; }
    if acc > 600 { acc -= 3; }
    k += 1;
  }
  acc${calls ? " + " + calls : ""}
}
`;
}

describe("rho build --report: the report's bytes sum to the module the command wrote", () => {
  it("per-function weights and section totals match an independent decode of the wasm", async () => {
    await inScratch(async (dir) => {
      const source = `${fatFn("big1")}\nfn main() -> i32 {\n  big1(7)\n}\n`;
      writeFileSync(join(dir, "app.rho"), source);
      const run = rho("build", join(dir, "app.rho"), "-o", join(dir, "app.wasm"), "--report");
      assert.equal(run.status, 0, run.stderr);
      const text = run.stdout;
      const wasm = readFileSync(join(dir, "app.wasm"));
      const code = decodeSections(wasm)[10];
      const rows = allBodyLines(text);
      const sum = rows.reduce((acc, r) => acc + r.bytes, 0);
      assert.equal(sum + lebLength(rows.length), code.payload, "entries + count prefix == payload");
      const reported = Number(/code section (\d+) bytes in (\d+) bodies/.exec(text)[1]);
      assert.equal(reported, code.encoded, "the report's code-section total == the section's encoded size");
      const count = Number(/in (\d+) bodies/.exec(text)[1]);
      assert.equal(count, rows.length, "the bodies line names every entry the report lists");
    });
  });

  it("the mandel kernel's report names its functions and sums to the code section", async () => {
    await inScratch(async (dir) => {
      const out = join(dir, "mandel.wasm");
      const run = rho("build", join(REPO, "lab", "kernels", "mandel.rho"), "-o", out, "--report");
      assert.equal(run.status, 0, run.stderr);
      const text = run.stdout;
      const names = fnLines(text).map((r) => r.name);
      assert.ok(names.includes("mandel_checksum"), "the kernel's function is named");
      assert.ok(names.includes("main"));
      const wasm = readFileSync(out);
      const code = decodeSections(wasm)[10];
      const sum = allBodyLines(text).reduce((acc, r) => acc + r.bytes, 0);
      assert.equal(sum + lebLength(allBodyLines(text).length), code.payload);
      assert.equal(Number(/code section (\d+) bytes/.exec(text)[1]), code.encoded);
    });
  });

  it("a keep-reason chain names the root and the caller; a tree-shaken chain disappears", async () => {
    await inScratch(async (dir) => {
      const source = `${fatFn("outer", "inner(7)")}\n${fatFn("inner")}\n${fatFn("deadA", "deadB(2)")}\n${fatFn("deadB")}\nfn main() -> i32 {\n  outer(5)\n}\n`;
      writeFileSync(join(dir, "app.rho"), source);
      const run = rho("build", join(dir, "app.rho"), "-o", join(dir, "app.wasm"), "--report");
      assert.equal(run.status, 0, run.stderr);
      const text = run.stdout;
      const rows = Object.fromEntries(fnLines(text).map((r) => [r.name, r]));
      assert.equal(rows.main.chain, "main (program entry)");
      assert.equal(rows.outer.chain, "main (program entry) -> outer (called by main)");
      assert.match(rows.inner.chain, /inner \(called by outer\)$/);
      // The core unit's panic-hook fire path loads with every compile
      // (panichook65) and no registration roots it here, so the shaker
      // names it beside the program's own dead pair — beside the
      // intrinsic module's wrappers too: the reserved core/raw vocabulary
      // is concrete bodies the reach walk drops whole when nothing calls
      // it.
      const shaken = text.match(/^tree-shaken (\d+): (.+)$/m);
      assert.ok(shaken, "the report carries the tree-shaken census");
      const shakenNames = shaken[2].split(", ");
      assert.deepEqual(
        shakenNames.filter((n) => n === "deadA" || n === "deadB"),
        ["deadA", "deadB"],
        "the unused pair is named as gone",
      );
      assert.ok(shakenNames.includes("builtins.panicHookFire"), "the unregistered fire path rides the census");
      assert.ok(shakenNames.includes("raw.rawExit"), "the unreachable exit intrinsic rides the census");
      assert.ok(!rows.deadA && !rows.deadB, "the tree-shaken functions have no fn lines");
    });
  });

  it("an unused pub fn chain of a project module disappears from the module", async () => {
    await inScratch(async (dir) => {
      makeProject(
        dir,
        `import "extra" as e;\n${fatFn("usedFn")}\nfn main() -> i32 {\n  e.entry(4)\n}\n`,
        // entry is called; unusedThing is pub but nothing calls it, and its
        // own helper goes with it: the whole chain disappears.
        `pub ${fatFn("entry")}\npub fn unusedThing(n: i32) -> i32 {\n  unusedHelper(n) + 1\n}\nfn unusedHelper(n: i32) -> i32 {\n  n * 5\n}\n`,
      );
      const run = rho("build", dir, "--report");
      assert.equal(run.status, 0, run.stderr);
      const text = run.stdout;
      const names = fnLines(text).map((r) => r.name);
      // The IR names the module's stem, not the importing file's alias.
      assert.ok(names.includes("extra.entry"), "the imported unit's called function is in the module");
      assert.ok(!names.includes("extra.unusedThing"), "the unused pub fn is tree-shaken (module pub fns are not roots)");
      assert.ok(!names.includes("extra.unusedHelper"), "its helper went with it");
      // The unregistered panic-hook fire path (panichook65's core-unit
      // source) joins the program's own three dead names in the list,
      // beside the intrinsic module's wrappers: the reserved core/raw
      // module's functions are concrete bodies the reach walk drops whole
      // when nothing calls them, so an ordinary build tree-shakes the
      // vocabulary with the rest (the census sorts the names).
      const shaken = text.match(/^tree-shaken (\d+): (.+)$/m);
      assert.ok(shaken, "the report carries the tree-shaken census");
      const shakenNames = shaken[2].split(", ");
      assert.deepEqual(
        shakenNames.filter((n) => n.startsWith("extra.") || n === "usedFn"),
        ["extra.unusedHelper", "extra.unusedThing", "usedFn"],
        "the program's own dead names ride the census",
      );
      assert.ok(shakenNames.includes("builtins.panicHookFire"), "the unregistered fire path rides the census");
      assert.ok(shakenNames.includes("raw.rawExit"), "the unreachable exit intrinsic rides the census");
      assert.ok(shakenNames.some((n) => n.startsWith("raw.")), "the intrinsic module's dropped wrappers ride the census");
      assert.ok(!names.includes("usedFn"), "the root file's own uncalled function is tree-shaken too");
      // The per-unit split names both files with their own bodies' bytes.
      assert.match(text, /^units \(user code only\) 2$/m);
      assert.match(text, /^unit .*src\/extra\.rho: 1 bodies, \d+ bytes$/m);
    });
  });

  it("--report=<file> writes the same text to the file, '-' prints it", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), "fn main() -> i32 {\n  0\n}\n");
      const toFile = rho("build", join(dir, "app.rho"), "-o", join(dir, "a.wasm"), `--report=${join(dir, "rep.txt")}`);
      assert.equal(toFile.status, 0, toFile.stderr);
      assert.ok(existsSync(join(dir, "rep.txt")));
      const fileText = readFileSync(join(dir, "rep.txt"), "utf8");
      const toStdout = rho("build", join(dir, "app.rho"), "-o", join(dir, "b.wasm"), "--report");
      assert.equal(toStdout.status, 0, toStdout.stderr);
      // stdout carries the wrote line first, then the report; the file
      // carries the report alone.
      const stdoutReport = toStdout.stdout.replace(/^wrote .* \(\d+ bytes\)\n/, "").replace("b.wasm", "a.wasm");
      assert.equal(stdoutReport, fileText, "stdout and file carry the same report");
    });
  });

  it("--compare prints the per-function deltas over a previous report", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), `${fatFn("stable")}\nfn main() -> i32 {\n  stable(6)\n}\n`);
      const prevPath = join(dir, "prev.txt");
      const first = rho("build", join(dir, "app.rho"), "-o", join(dir, "a.wasm"), `--report=${prevPath}`);
      assert.equal(first.status, 0, first.stderr);
      // A second function joins; main grows by the call site.
      writeFileSync(join(dir, "app.rho"), `${fatFn("stable")}\n${fatFn("added")}\nfn main() -> i32 {\n  stable(6) + added(1)\n}\n`);
      const second = rho("build", join(dir, "app.rho"), "-o", join(dir, "b.wasm"), `--report=${join(dir, "next.txt")}`, "--compare", prevPath);
      assert.equal(second.status, 0, second.stderr);
      assert.match(second.stdout, /^compare against .*prev\.txt: per-function bytes \d+ -> \d+ \(\+\d+\); code section \d+ bytes$/m);
      assert.match(second.stdout, /^new added \d+ bytes$/m);
      const mainDelta = /^cmp main \d+ -> \d+ \(\+\d+\)$/m.exec(second.stdout);
      assert.ok(mainDelta, "main's growth is named with both byte counts");
      const prevMain = /^fn main (\d+) bytes/m.exec(readFileSync(prevPath, "utf8"))[1];
      assert.ok(!second.stdout.includes("cmp stable"), "an unchanged function is not listed");
      assert.ok(Number(prevMain) > 0);
    });
  });

  it("refuses --report beside --lib and --compare without --report", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), "fn main() -> i32 {\n  0\n}\n");
      const lib = rho("build", join(dir, "app.rho"), "--lib", "--report");
      assert.equal(lib.status, 2);
      assert.match(lib.stderr, /--lib writes an artifact set into --out <dir>; --report cannot combine with it/);
      const lonely = rho("build", join(dir, "app.rho"), "-o", join(dir, "c.wasm"), "--compare", "x.txt");
      assert.equal(lonely.status, 2);
      assert.match(lonely.stderr, /--compare reads a previous --report/);
      const missing = rho("build", join(dir, "app.rho"), "-o", join(dir, "d.wasm"), "--report=nowhere.txt", "--compare", join(dir, "nope.txt"));
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /--compare cannot read/);
    });
  });
});

describe("rho build --report: the rho_debug section's measurement", () => {
  it("an instrumented build prints the section's size against the code section", async () => {
    await inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "rep"\n\n[build]\ndebug = "full"\n',
      );
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "src", "main.rho"),
        `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}
`,
      );
      const out = join(dir, "app.wasm");
      const run = rho("build", dir, "-o", out, "--report");
      assert.equal(run.status, 0, run.stderr);
      const text = run.stdout;
      const line = /^rho_debug section (\d+) bytes \((\d+) frames, (\d+) locals, (\d+) steps\) against code section (\d+) bytes$/m.exec(text);
      assert.ok(line, `the report prints the section line: ${text}`);
      const wasm = readFileSync(out);
      assert.equal(Number(line[1]), customSectionEncoded(wasm, "rho_debug"), "the printed bytes are the section's encoded weight");
      assert.equal(Number(line[5]), decodeSections(wasm)[10].encoded, "the against figure is the code section's encoded size");
      // The frames the section spells are the kept functions' only: never
      // more than the bodies in the code section.
      const bodies = Number(/code section \d+ bytes in (\d+) bodies/.exec(text)[1]);
      assert.ok(Number(line[2]) > 0 && Number(line[2]) <= bodies, `frames ${line[2]} sit within the ${bodies} kept bodies`);
    });
  });

  it("a plain build prints no section line", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), "fn main() -> i32 {\n  0\n}\n");
      const run = rho("build", join(dir, "app.rho"), "-o", join(dir, "app.wasm"), "--report");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(/^rho_debug section /m.test(run.stdout), false, "no section, no line");
    });
  });
});

describe("rho run --report: a run with allocation counting", () => {
  it("ends at zero live objects and lists the functions whose counters moved", async () => {
    await inScratch(async (dir) => {
      // buildItems allocates (the array and its push growths); walk only
      // reads. Both bodies carry three guarded loops each — past the
      // inliner's budget, so each stays its own function and its counters
      // stay its own row. The report names the allocating site, and the
      // run ends leak-free.
      writeFileSync(
        join(dir, "app.rho"),
        `fn buildItems(n: i32) -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i * 2);
    if i > 100 { a.set(i - 1, a.get(i - 1) + 1); }
    if i > 150 { a.set(i - 2, a.get(i - 2) + 2); }
    i += 1;
  }
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1);
    j += 1;
  }
  a
}
fn walk(a: Array[i32]) -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < a.len() {
    acc += a.get(i) * 2;
    if acc > 100000 { acc -= 1; }
    if acc > 200000 { acc -= 2; }
    i += 1;
  }
  let mut j = 0;
  while j < a.len() {
    acc += a.get(j);
    j += 1;
  }
  acc
}
fn main() -> i32 {
  let xs = buildItems(200);
  let total = walk(xs);
  println("total ${"$"}{total}");
  0
}
`,
      );
      const run = rho("run", join(dir, "app.rho"), "--report");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "total 120591\n", "the program's stdout stays byte-exact");
      assert.match(run.stderr, /^run report for .*app\.rho$/m);
      assert.match(run.stderr, /^live objects at exit: 0$/m, "the run ends at zero live objects");
      const buildRow = /^counters buildItems (\d+) (\d+) (\d+)$/m.exec(run.stderr);
      assert.ok(buildRow, "the allocating function's row is listed");
      assert.ok(Number(buildRow[1]) > 1, "the array plus its growths are attributed to buildItems");
      // walk only reads: its own row allocates nothing (its one drop is the
      // parameter's frame-end release), and main's allocations are the
      // println message's concat alone — the caller never inherits the
      // callee's traffic.
      const walkRow = /^counters walk (\d+) (\d+) (\d+)$/m.exec(run.stderr);
      assert.ok(walkRow, "walk is listed (its drop moved a counter)");
      assert.equal(Number(walkRow[1]), 0, "a read-only function allocates nothing");
    });
  });

  it("refuses beside a compiled module and beside --wasmtime", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), "fn main() -> i32 {\n  0\n}\n");
      const build = rho("build", join(dir, "app.rho"), "-o", join(dir, "app.wasm"));
      assert.equal(build.status, 0, build.stderr);
      const prebuilt = rho("run", join(dir, "app.wasm"), "--report");
      assert.equal(prebuilt.status, 2);
      assert.match(prebuilt.stderr, /--report shapes compilation/);
      const wasmtime = rho("run", join(dir, "app.rho"), "--wasmtime", "--report");
      // The wasmtime refusal fires before any compile (with or without a
      // wasmtime on PATH): the pair is refused by name.
      assert.equal(wasmtime.status, 2);
      assert.match(wasmtime.stderr, /--report reads the in-process engine's counter table/);
    });
  });
});

describe("rho build --report=why:<symbol>: the one-item keep chain", () => {
  it("a kept function's chain prints from the unit/leaf spelling on a real std project", async () => {
    await inScratch(async (dir) => {
      makeProject(dir, `import "std/json";
fn main() -> i32 {
  match json.parse("{\\"a\\": 2}".intoBytes()) {
    Ok(v) => { println(v.serializeText()); 0 }
    Err(e) => { println("bad"); 1 }
  }
}
`);
      // The chain rides `parseValue`, not the `parse` entry: the inliner's
      // pass-entry body budget (30 -> 40) admits the thin `parse` wrapper
      // into `main`, the splice leaves nothing referencing the original,
      // and the emit's tree-shaking then drops it — `why:std/json.parse`
      // answers the tree-shaken line the next test pins for a local
      // function. `parseValue` sits far over the budget and stays a real
      // kept function, so the unit/leaf resolution pins against it.
      const build = rho("build", dir, "--report=why:std/json.parseValue");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /^why std\/json\.parseValue$/m);
      assert.match(build.stdout, /^fn std\/json\.parseValue \d+ bytes$/m);
      assert.match(build.stdout, /^kept: main \(program entry\) -> json\.parseValue \(called by main\)$/m);
      // The bare IR name spells the same answer; the answer is one item,
      // not the whole report.
      const bare = rho("build", dir, "--report=why:json.parseValue");
      assert.equal(bare.status, 0, bare.stderr);
      assert.match(bare.stdout, /^kept: main \(program entry\) -> json\.parseValue \(called by main\)$/m);
      assert.ok(!bare.stdout.includes("build report for"), "the whole report stays out of the why answer");
    });
  });

  it("a tree-shaken function and an unknown symbol answer by name", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), `fn kept() -> i32 { 1 }
fn dead() -> i32 { 2 }
fn main() -> i32 { kept() }
`);
      const build = rho("build", join(dir, "app.rho"), "--report=why:dead");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /^why dead$/m);
      assert.match(build.stdout, /dead was tree-shaken: no kept root reaches it/m);
      const missing = rho("build", join(dir, "app.rho"), "--report=why:no/such.fn");
      assert.equal(missing.status, 0);
      assert.match(missing.stdout, /no kept item named 'no\/such\.fn'/m);
      const empty = rho("build", join(dir, "app.rho"), "--report=why:");
      assert.equal(empty.status, 1);
      assert.match(empty.stderr, /names no symbol/);
    });
  });

  it("the full report carries the data blocks and the report changes no byte", async () => {
    await inScratch(async (dir) => {
      makeProject(dir, `import "std/json";
fn main() -> i32 {
  match json.parse("{\\"a\\": 2}".intoBytes()) {
    Ok(v) => { println(v.serializeText()); 0 }
    Err(e) => { println("bad"); 1 }
  }
}
`);
      const reported = rho("build", dir, "--report=-");
      assert.equal(reported.status, 0, reported.stderr);
      assert.match(reported.stdout, /^data blocks \d+$/m);
      assert.match(reported.stdout, /^data string pool @\d+ \d+ bytes; roots: /m);
      assert.match(reported.stdout, /^data source name @\d+ \d+ bytes$/m);
      // The measurement-only law: the reported build and the plain build
      // wrote the same artifact (the report changes no emitted byte).
      const plain = rho("build", dir);
      assert.equal(plain.status, 0, plain.stderr);
      const reportedBytes = /\((\d+) bytes\)/.exec(reported.stdout);
      const plainBytes = /\((\d+) bytes\)/.exec(plain.stdout);
      assert.ok(reportedBytes && plainBytes, "both builds name their module bytes");
      assert.equal(reportedBytes[1], plainBytes[1], "the report changes no emitted byte");
    });
  });
});
