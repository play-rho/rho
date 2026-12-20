import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, run } from "../packages/compiler/dist/src/index.js";

/**
 * The coverage build's law (`EmitOptions.coverage`, todo 45's half of
 * `rho test --coverage`), through the real pipeline:
 *
 * - the coverage build is the ONLY build that grows: a plain build and a
 *   plain-debug build stay byte-identical with the flag spelled false or
 *   absent, and a coverage build whose program carries no statement
 *   boundaries emits no region and no section — byte-identical to the
 *   plain release shape, the same invariant the step hook pins;
 * - the instrument is a module-global counter array: one i32 word per
 *   statement slot in linear memory, and at the top of every statement's
 *   range one balanced load-add-store keyed by the slot — no import, no
 *   host callback, no shadow blocks (the per-statement cost is the
 *   increment itself, the standard instrumentation cost);
 * - the statement map rides the `rho_debug` custom section's `cov` payload
 *   (slot i's source span) beside `EmitReport.coverage` for in-process
 *   hosts, so counters map back to lines per file;
 * - the counts are execution counts, not booleans: a loop body's statement
 *   counts once per iteration while the loop's own site counts its one
 *   arrival;
 * - every statement that runs is counted: the statements a labeled jump's
 *   escape guard lowers (the path the step hook deliberately skips) carry
 *   their slots too — a site whose statement the run skipped holds 0, and
 *   the same statement under a run that reaches it holds its count;
 * - a covered run computes exactly what the plain build computes — same
 *   result, same stdout.
 *
 * Expectations live in the code, never in comments; every compared value
 * is the compiler's own output or the run's own result.
 */

/** The hand-counted program: four statement sites, counts [1, 1, 3, 1] —
 * the `i += 1` in the while body runs three times, every other statement
 * once (the while's own site counts its single arrival, not its
 * iterations). */
const LOOP_SRC = `fn main() -> i32 {
  let mut i = 0;
  while i < 3 {
    i += 1;
  }
  let done = i;
  0
}`;

/** The escape-guard program, break firing on the FIRST pass: `break outer`
 * from inside `'inner` carries an escaping flag, so the statement AFTER the
 * `if` (`extra += 10;`) lowers in the guard — the path the step hook skips
 * and coverage must still stamp. It never runs here (the break exits both
 * loops before it), so its counter holds 0 while its site still sits in
 * the map: nine statement sites, eight covered. */
const GUARD_SRC = `fn main() -> i32 {
  let mut ran = 0;
  let mut extra = 0;
  outer: loop {
    inner: loop {
      ran += 1;
      if ran == 1 {
        break outer;
      }
      extra += 10;
    }
  }
  let done = ran + extra;
  0
}`;

/** The same program with the break firing on the SECOND pass: the
 * guard-lowered statement runs once (pass one falls through it) and its
 * counter holds 1, while `ran += 1` and the `if` hold 2. */
const GUARD2_SRC = GUARD_SRC.replace("ran == 1", "ran == 2");

/** A program with no statement boundary at all: the body is one tail
 * expression. */
const BARE_SRC = `fn main() -> i32 {
  0
}`;

/** Scan a module's custom sections for one name; the payload as text. */
function customSection(bytes, wanted) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readU32 = () => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8;
  while (i < bytes.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const len = readU32();
      let name = "";
      for (let k = 0; k < len; k++) name += String.fromCharCode(dv.getUint8(i++));
      if (name === wanted) {
        // The payload is the section body minus the name's own encoding
        // (its length prefix and its bytes).
        return new TextDecoder().decode(
          new Uint8Array(bytes.buffer, bytes.byteOffset + i, end - i),
        );
      }
    }
    i = end;
  }
  return undefined;
}

/** The decoded `rho_debug` section, or undefined when absent. */
function debugSection(bytes) {
  const raw = customSection(bytes, "rho_debug");
  return raw === undefined ? undefined : JSON.parse(raw);
}

/** Compile with an `onReport` sink and return { wasm, report }. */
function compileReported(source, build) {
  const sink = {};
  const compiled = compile(source, { path: "cov.rho", build: { ...build, onReport: (r) => (sink.report = r) } });
  assert.equal(compiled.ok, true, `compiles: ${compiled.ok ? "" : JSON.stringify(compiled.diagnostics)}`);
  return { wasm: compiled.wasm, report: sink.report };
}

/** Run a coverage build and read the counter words the report's map
 * describes, over the instance's exported memory. */
async function runCounters(source, build) {
  let map;
  const ran = await run(source, {
    path: "cov.rho",
    build: { ...build, coverage: true, onReport: (r) => (map = r.coverage) },
  });
  assert.equal(ran.ok, true, `the run completes: ${ran.error ?? ""}`);
  const memory = ran.instance.exports["memory"];
  const view = new DataView(memory.buffer);
  const counts = [];
  for (let i = 0; i < map.stmts.length; i++) {
    counts.push(view.getInt32(map.base + 4 * i, true));
  }
  return { ran, map, counts };
}

describe("the coverage build", () => {
  it("is the only build that grows: plain and plain-debug stay byte-identical", () => {
    const plain = compileReported(LOOP_SRC, {}).wasm;
    const off = compileReported(LOOP_SRC, { coverage: false }).wasm;
    const debugPlain = compileReported(LOOP_SRC, { debug: true }).wasm;
    const debugOff = compileReported(LOOP_SRC, { debug: true, coverage: false }).wasm;
    const full = compileReported(LOOP_SRC, { debug: "full" }).wasm;
    const fullOff = compileReported(LOOP_SRC, { debug: "full", coverage: false }).wasm;
    assert.deepEqual(off, plain, "coverage: false is the plain shape");
    assert.deepEqual(debugOff, debugPlain, "the plain debug build ignores the flag");
    assert.deepEqual(fullOff, full, "the instrumented build ignores the flag spelled off");
    const on = compileReported(LOOP_SRC, { coverage: true }).wasm;
    assert.notDeepEqual(on, plain, "the coverage build differs from the plain shape");
    assert.ok(on.length > plain.length, "the coverage build grows (the counter region and the bumps)");
    const fullOn = compileReported(LOOP_SRC, { debug: "full", coverage: true }).wasm;
    assert.notDeepEqual(fullOn, full, "coverage grows even the instrumented build");
    // The report carries the map exactly when the build instrumented for it.
    assert.equal(compileReported(LOOP_SRC, {}).report.coverage, undefined);
    assert.equal(compileReported(LOOP_SRC, { debug: true }).report.coverage, undefined);
    assert.equal(compileReported(LOOP_SRC, { debug: "full" }).report.coverage, undefined);
    assert.ok(compileReported(LOOP_SRC, { coverage: true }).report.coverage !== undefined);
  });

  it("a program with no statement boundaries stays byte-identical under the flag", () => {
    const plain = compileReported(BARE_SRC, {}).wasm;
    const on = compileReported(BARE_SRC, { coverage: true }).wasm;
    assert.deepEqual(on, plain, "no sites, no region, no section — the plain shape");
    assert.equal(debugSection(on), undefined, "no rho_debug section on a boundary-free coverage build");
  });

  it("imports no step hook: the counters need no host callback", () => {
    const { wasm } = compileReported(LOOP_SRC, { coverage: true });
    const mod = new WebAssembly.Module(wasm.slice());
    const imports = WebAssembly.Module.imports(mod);
    // proc_exit is the _start wrapper's; the step extern is the one that
    // must never appear — a coverage build declares no rho_debug import.
    assert.deepEqual(
      imports.filter((imp) => imp.module === "rho_debug"),
      [],
      `no rho_debug imports: ${JSON.stringify(imports)}`,
    );
  });

  it("spells the statement map in the rho_debug section's cov payload", () => {
    const { wasm, report } = compileReported(LOOP_SRC, { coverage: true });
    const section = debugSection(wasm);
    assert.ok(section !== undefined, "the section is present");
    assert.deepEqual(section.frames, [], "a coverage-only build records no step frames");
    assert.ok(section.cov !== undefined, "the cov payload rides the section");
    assert.equal(section.cov.base, report.coverage.base, "the same base the report carries");
    // Four slots in stamp order; each span slices back to its statement.
    assert.equal(section.cov.stmts.length, report.coverage.stmts.length);
    const spans = section.cov.stmts.map(([start, end]) => LOOP_SRC.slice(start, end));
    assert.deepEqual(spans, [
      "let mut i = 0;",
      "while i < 3 {\n    i += 1;\n  }",
      "i += 1;",
      "let done = i;",
    ]);
  });

  it("counts executions per statement slot, and only what ran", async () => {
    const { ran, map, counts } = await runCounters(LOOP_SRC);
    assert.equal(ran.value, 0, "same main() result as ever");
    assert.deepEqual(counts, [1, 1, 3, 1], "the body statement counts per iteration, the rest once");
    assert.equal(map.stmts.length, counts.length, "one word per statement slot");
    // The site order is stamp order: site 2 is the body's `i += 1`.
    assert.equal(LOOP_SRC.slice(map.stmts[2].start, map.stmts[2].end), "i += 1;");
  });

  it("stamps the escape-guard path: the skipped statement keeps its site at 0", async () => {
    const { map, counts } = await runCounters(GUARD_SRC);
    // Nine sites — the guard-lowered `extra += 10;` among them, its counter
    // 0 because the break fired before it ever could. A map without the
    // guard path would report eight sites and dress the file up as fully
    // covered.
    assert.equal(map.stmts.length, 9);
    const guardSpan = map.stmts.findIndex((s) => GUARD_SRC.slice(s.start, s.end) === "extra += 10;");
    assert.ok(guardSpan >= 0, "the guard-lowered statement carries a site");
    assert.equal(counts[guardSpan], 0, "it never ran — the break fired first");
    assert.equal(counts.filter((c) => c > 0).length, 8, "the other eight statements ran");
    // The whole function still computes what the plain build computes.
    const plain = await run(GUARD_SRC, { path: "cov.rho" });
    assert.equal(plain.value, 0, "main's tail return, same as ever");
  });

  it("a run that reaches the guard-lowered statement counts it", async () => {
    const { ran, counts } = await runCounters(GUARD2_SRC);
    // Same program, break on the second pass: the guard-lowered statement
    // runs once and its counter says so.
    assert.equal(ran.value, 0, "main's tail return, same as ever");
    assert.deepEqual(counts, [1, 1, 1, 1, 2, 2, 1, 1, 1]);
  });

  it("a covered run computes exactly what the plain build computes", async () => {
    const plain = await run(LOOP_SRC, { path: "cov.rho" });
    const covered = await run(LOOP_SRC, { path: "cov.rho", build: { coverage: true } });
    assert.equal(plain.ok, covered.ok);
    assert.equal(plain.value, covered.value);
    assert.equal(plain.stdout, covered.stdout);
    assert.equal(plain.stderr, covered.stderr);
  });
});
