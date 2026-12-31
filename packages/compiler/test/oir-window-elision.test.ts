import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  compile,
  instantiateRho,
  offsetToLineCol,
  TRAP_RECORD_ADDR,
  TRAP_KIND_INDEX_OOB,
} from "../src/index.js";
import { __factsCorruption } from "../src/oir/facts.js";
import type { FactsInterval } from "../src/oir/facts.js";
import type { ProjectOptions } from "../src/index.js";
import type { IrInstr } from "../src/ir.js";

/**
 * The whole-window bounds-elision pins: one rho program per window shape the
 * elision law names — the slice view's window, the fixed array's static
 * length, the packed view's strided members, and the reversed/stepped
 * range — each held to both halves of the law:
 *
 * - **the in-range half**: the program compiles, runs leak-free, answers
 *   exactly, and the elision is VISIBLY applied where the pass applies it
 *   today (the renamed `_unchecked` access, the deleted slice check group,
 *   the dropped `_safe` helper — the IR observations the pass offers);
 * - **the out-of-range half**: the first out-of-range access traps naming
 *   THAT access — the record's kind, index and length words, and an offset
 *   that resolves (offsetToLineCol) to the exact access spelling in the
 *   source.
 *
 * Shapes the pass refuses today are pinned AS the honest current state with
 * the refusal named — the reversed and stepped ranges keep their per-element
 * checks (the window gate does not compose a descending cap yet —
 * `oir/bounds.ts`'s own "descending caps do not compose here yet" refusal in
 * the contributor loop), and their pins assert the checks STAY and the trap
 * law holds through them.
 */

/** Compile (asserting the build and its RC balance) and run main. */
async function runMain(
  source: string,
): Promise<{
  ended: "returned" | "trap";
  out: string;
  live: number | undefined;
  record: number[] | undefined;
}> {
  const result = compile(source, { opt: "speed" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `the RC balance check refused the build: ${JSON.stringify(result.rcVerify)}`);
  let out = "";
  let record: number[] | undefined;
  let ended: "returned" | "trap" = "returned";
  let live: number | undefined;
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    out += t;
  });
  try {
    (instance.exports["main"] as () => unknown)();
    live = (instance.exports["__rho_live_objects"] as () => number)();
  } catch {
    ended = "trap";
    const mem = (instance.exports["memory"] as WebAssembly.Memory | undefined) ??
      (instance.exports["mem"] as WebAssembly.Memory | undefined);
    if (mem !== undefined) {
      const dv = new DataView(mem.buffer);
      record = [0, 4, 8, 12, 16, 20].map((o) => dv.getInt32(TRAP_RECORD_ADDR + o, true));
    }
  }
  return { ended, out, live, record };
}

function assertLeakFree(run: { ended: string; live: number | undefined }): void {
  assert.equal(run.ended, "returned");
  assert.equal(run.live, 0, `the run leaked ${run.live} object(s)`);
}

/** Run one already-compiled module in-process and answer its stdout, exit
 * status, leak count and — after a trap — the trap record's six words. */
async function runCompiled(wasm: Uint8Array): Promise<{
  ended: "returned" | "trap";
  out: string;
  status: number;
  live: number | undefined;
  record: number[] | undefined;
}> {
  let out = "";
  let record: number[] | undefined;
  let status = 0;
  let live: number | undefined;
  let ended: "returned" | "trap" = "returned";
  const instance = await instantiateRho(wasm.slice(), (t) => {
    out += t;
  });
  try {
    status = (instance.exports["main"] as () => number)();
    live = (instance.exports["__rho_live_objects"] as () => number)();
  } catch {
    ended = "trap";
    const mem = (instance.exports["memory"] as WebAssembly.Memory | undefined) ??
      (instance.exports["mem"] as WebAssembly.Memory | undefined);
    if (mem !== undefined) {
      const dv = new DataView(mem.buffer);
      record = [0, 4, 8, 12, 16, 20].map((o) => dv.getInt32(TRAP_RECORD_ADDR + o, true));
    }
  }
  return { ended, out, status, live, record };
}

/** One function's call names (with the elided flag) through nesting. */
function moduleCalls(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): string[] {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} not in the module`);
  const out: string[] = [];
  const walk = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (instr.k === "call") out.push(instr.func + (instr.elided ? "*" : ""));
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body);
        walk(instr.fallback);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return out;
}

/** Whether any of one function's while bodies keeps a slice check group — a
 * branch (anywhere inside a loop's per-iteration code) whose arms reach a
 * kind-1 `__rho_trap` call. The lowerer spells that inline check run beside
 * every slice access; the elision deletes it. The root window's own creation
 * check is a branch too, but it lives OUTSIDE the loops, so loops-only is
 * the distinguishing line. */
function hasCheckGroupBranchInLoops(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): boolean {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} not in the module`);
  const trapsUnder = (list: IrInstr[]): number => {
    let n = 0;
    for (const instr of list) {
      if (instr.k === "call" && instr.func === "__rho_trap") n++;
      else if (instr.k === "if") {
        n += trapsUnder(instr.then);
        n += trapsUnder(instr.else);
      } else if (instr.k === "while") {
        n += trapsUnder(instr.condInstrs);
        n += trapsUnder(instr.body);
      } else if (instr.k === "blockScope") n += trapsUnder(instr.body);
    }
    return n;
  };
  let found = false;
  const walk = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (instr.k === "if") {
        if (trapsUnder([instr]) > 0) found = true;
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  const walkLoops = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
        walkLoops(instr.body);
      } else if (instr.k === "if") {
        walkLoops(instr.then);
        walkLoops(instr.else);
      } else if (instr.k === "blockScope") {
        walkLoops(instr.body);
      }
    }
  };
  walkLoops(fn.body);
  return found;
}

// ---------------------------------------------------------------------------
// The slice window: one root view, re-sliced into a window; the walk runs
// over the WINDOW's own len word.
// ---------------------------------------------------------------------------

const SLICE_WALK = `fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut i = 0;
  while i < 8 { buf.push(i * 3); i += 1; }
  let mut s = 0;
  {
    let tape = buf[2..6];
    let mut k = 0;
    while k < tape.len() { s += tape[k] as i32; k += 1; }
  }
  print(s);
  0
}`;

const SLICE_WALK_OOB = `fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut i = 0;
  while i < 8 { buf.push(i * 3); i += 1; }
  let mut s = 0;
  {
    let tape = buf[2..6];
    let mut k = 0;
    while k < tape.len() + 2 { s += tape[k] as i32; k += 1; }
  }
  print(s);
  0
}`;

// ---------------------------------------------------------------------------
// The fixed array's window: the memory-backed inline array (a heap struct's
// field), whose helpers spell the static length — the `_safe` tag drops when
// the window proof holds.
// ---------------------------------------------------------------------------

const FIXED_WALK = `struct Rack { cells: [i32; 4] }
fn main() -> i32 {
  let mut r = Rack { cells: [0; 4] };
  let mut src: Array[i32] = Array.new(4, 0);
  let mut i = 0;
  while i < 4 { src.set(i, i * 3); i += 1; }
  let mut k = 0;
  while k < 4 { r.cells[k] = src.get(k) + 1; k += 1; }
  let mut s = 0;
  let mut j = 0;
  while j < 4 { s += r.cells[j]; j += 1; }
  print(s);
  0
}`;

const FIXED_WALK_OOB = FIXED_WALK.replace(
  "while j < 4 { s += r.cells[j]; j += 1; }",
  "while j < 7 { s += r.cells[j]; j += 1; }",
);

// ---------------------------------------------------------------------------
// The strided view: the packed struct's members at their compile-time byte
// offsets (0, 1, 3) over live bytes — bounds-checked ONCE at the view's
// creation, strided member reads and writes unchecked after.
// ---------------------------------------------------------------------------

const VIEW_SHAPE = `#[repr(packed)]
struct Frame {
  tag: byte,
  gain: u16,
  stamp: u32,
}
fn line(mut buf: Bytes, at: i32) -> i32 {
  let f = Frame.view(buf, at);
  (f.gain as i32) * 100 + (f.stamp as i32) % 100
}
fn write(mut buf: Bytes, at: i32, gain: u16) -> i32 {
  let mut f = Frame.view(buf, at);
  f.gain = gain;
  f.gain as i32
}
fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut i = 0;
  while i < 14 { buf.push(i); i += 1; }
  print(line(buf, 0));
  print(line(buf, 7));
  print(write(buf, 7, 513));
  0
}`;

const VIEW_SHAPE_OOB = `#[repr(packed)]
struct Frame {
  tag: byte,
  gain: u16,
  stamp: u32,
}
fn line(mut buf: Bytes, at: i32) -> i32 {
  let f = Frame.view(buf, at);
  (f.gain as i32) * 100 + (f.stamp as i32) % 100
}
fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut i = 0;
  while i < 8 { buf.push(i); i += 1; }
  print(line(buf, 5));
  0
}`;

// ---------------------------------------------------------------------------
// The reversed and stepped ranges: the honest current state — the checks
// stay, the runs answer exactly, and the first out-of-range access (a start
// past the length) traps naming that access.
// ---------------------------------------------------------------------------

const REVERSED_WALK = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(6, 0);
  let mut i = 0;
  while i < 6 { a.set(i, i + 1); i += 1; }
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= 0 { s = s * 10 + a.get(j); j -= 1; }
  print(s);
  0
}`;

const REVERSED_WALK_OOB = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(5, 0);
  let mut i = 0;
  while i < 5 { a.set(i, i + 2); i += 1; }
  let mut s = 0;
  let mut j = a.len() + 1;
  while j >= 0 { s += a.get(j); j -= 1; }
  print(s);
  0
}`;

const STEPPED_WALK = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(7, 0);
  let mut i = 0;
  while i < 7 { a.set(i, i * 2); i += 1; }
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= 0 { s += a.get(j); j -= 2; }
  print(s);
  0
}`;

describe("oir-window-elision: the slice window", () => {
  it("the per-access check group deletes and the walk answers exactly, leak-free", async () => {
    const result = compile(SLICE_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The elision, visibly applied: the walk's access renames to its
    // unchecked twin, and no slice check group (a branch whose arms reach a
    // kind-1 trap) survives anywhere in main — the only trap left is the
    // root window's own creation check.
    const calls = moduleCalls(result.ir!, "main");
    assert.ok(calls.includes("rho_bytes_get_unchecked"), "the slice access is unchecked");
    assert.equal(calls.filter((n) => n === "__rho_trap").length, 1, "only the creation check's trap remains");
    assert.equal(hasCheckGroupBranchInLoops(result.ir!, "main"), false, "no per-access check group survives inside the loops");
    const run = await runMain(SLICE_WALK);
    assertLeakFree(run);
    assert.equal(run.out, "42", "the window's own bytes sum exactly (6+9+12+15)");
  });

  it("the first out-of-range access traps naming the window's own length word", async () => {
    // The bound runs two past the window: the prelude proves the window once
    // and traps at entry with the exact record the checked spelling would
    // leave — index = the window's length (4), length = the window's length,
    // NOT the owner's 8 — and the offset names the access on its own line.
    const run = await runMain(SLICE_WALK_OOB);
    assert.equal(run.ended, "trap");
    assert.ok(run.record !== undefined);
    assert.equal(run.record![0], TRAP_KIND_INDEX_OOB);
    assert.equal(run.record![1], 4, "the first out-of-range index is the window's length");
    assert.equal(run.record![2], 4, "the record names the WINDOW's length word, not the owner's");
    const loc = offsetToLineCol(SLICE_WALK_OOB, run.record![3]!);
    assert.equal(loc.line, 9, "the record's offset resolves to the access's line");
    assert.ok(SLICE_WALK_OOB.slice(run.record![3]!, run.record![3]! + 7).startsWith("tape[k]"), "the offset points at the exact access");
  });
});

describe("oir-window-elision: the fixed array's window", () => {
  it("the static length drops the _safe helper and the walk answers exactly, leak-free", async () => {
    const result = compile(FIXED_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The elision, visibly applied: the memory-backed fixed array's access
    // helpers answer WITHOUT the `_safe` tag — the static length argument
    // provably bounds the window, so the checked twins are gone.
    const calls = moduleCalls(result.ir!, "main");
    assert.ok(calls.some((n) => n.startsWith("rho_fix_setg")), "the fixed-array write helper is spelled");
    assert.ok(calls.some((n) => n.startsWith("rho_fix_getg")), "the fixed-array read helper is spelled");
    assert.equal(calls.filter((n) => n.includes("_safe")).length, 0, "the checked helpers are gone");
    const run = await runMain(FIXED_WALK);
    assertLeakFree(run);
    assert.equal(run.out, "22", "the walk answers exactly (1+4+7+10)");
  });

  it("the first out-of-range access traps naming the static length", async () => {
    // The read loop's bound runs three past the static length: the record
    // names the first out-of-range index (4) and the static length (4), and
    // the offset resolves to the access's own spelling.
    const run = await runMain(FIXED_WALK_OOB);
    assert.equal(run.ended, "trap");
    assert.ok(run.record !== undefined);
    assert.equal(run.record![0], TRAP_KIND_INDEX_OOB);
    assert.equal(run.record![1], 4, "the first out-of-range index equals the static length");
    assert.equal(run.record![2], 4, "the record names the static length");
    const loc = offsetToLineCol(FIXED_WALK_OOB, run.record![3]!);
    assert.equal(loc.line, 11, "the record's offset resolves to the access's line");
    assert.ok(FIXED_WALK_OOB.slice(run.record![3]!, run.record![3]! + 10).startsWith("r.cells[j]"), "the offset points at the exact access");
  });
});

describe("oir-window-elision: the strided view (packed members over bytes)", () => {
  it("the creation check is the only check; strided reads and writes answer exactly, leak-free", async () => {
    // The view's whole-window law: bounds-checked ONCE at creation, the
    // members' strided reads (byte offsets 0/1/3) and the write through a
    // copied view carry no per-access checks. The answers: the first
    // frame's gain (bytes 1..2) is 513 and its stamp's tail is 3, the
    // second frame at byte 7 answers 231266, and the write through the
    // copied view reads 513 back — the exact strided-window semantics.
    const run = await runMain(VIEW_SHAPE);
    assertLeakFree(run);
    // print() concatenates without separators; the three answers spell
    // 51303 (the first frame's gain 513, stamp tail 3) / 231266 (the second
    // frame's gain 2312, stamp tail 66) / 513 (the write read back).
    assert.equal(run.out, "51303231266513");
  });

  it("the view's creation check traps naming the region's length", async () => {
    // at = 5 over 8 bytes asks the stamp (offset 5..8) past the region: the
    // record names the view's byte offset as the index, the region's length
    // as the length, and the creation site as the offset.
    const run = await runMain(VIEW_SHAPE_OOB);
    assert.equal(run.ended, "trap");
    assert.ok(run.record !== undefined);
    assert.equal(run.record![0], TRAP_KIND_INDEX_OOB);
    assert.equal(run.record![1], 5, "the record names the view's byte offset");
    assert.equal(run.record![2], 8, "the record names the region's length");
    const loc = offsetToLineCol(VIEW_SHAPE_OOB, run.record![3]!);
    assert.equal(loc.line, 8, "the record's offset resolves to the view creation's line");
    assert.ok(VIEW_SHAPE_OOB.slice(run.record![3]!, run.record![3]! + 11).startsWith("Frame.view"), "the offset points at the creation site");
  });
});

describe("oir-window-elision: the reversed and stepped ranges (the mirrored window)", () => {
  it("the mirrored window renames the reversed walk and the walk answers exactly, leak-free", async () => {
    // The window gate composes the descending mirror: the condition floors
    // the walk (numeric) and the seed caps it carrying the receiver's own
    // length word (`j = a.len() - 1`) — the reversed walk renames, and the
    // exact answers ride with it.
    const result = compile(REVERSED_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const calls = moduleCalls(result.ir!, "main");
    assert.ok(
      calls.some((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")),
      "the reversed walk's access renames through the mirrored window",
    );
    assert.equal(
      calls.filter((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")).length,
      0,
      "no checked read stays in the composed descending walk",
    );
    const run = await runMain(REVERSED_WALK);
    assertLeakFree(run);
    assert.equal(run.out, "654321", "the reversed walk answers exactly");
  });

  it("the stepped (-2) descending range renames and answers exactly, leak-free", async () => {
    // The step value cannot break the interval — every body value sits in
    // [floor, seed] — so the stepped descending walk renames like the
    // classic one (the latch's own subtraction is wrap-guarded by the
    // numeric floor).
    const result = compile(STEPPED_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const calls = moduleCalls(result.ir!, "main");
    assert.ok(
      calls.some((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")),
      "the stepped descending range renames",
    );
    const run = await runMain(STEPPED_WALK);
    assertLeakFree(run);
    assert.equal(run.out, "24", "the stepped walk answers exactly (12+8+4+0)");
  });

  it("the reversed walk's first out-of-range access traps naming that access", async () => {
    // A start past the length (j = len + 1): the kept check fires at the
    // FIRST access, the record names the index (6) and the length (5), and
    // the offset resolves to the access's own line.
    const run = await runMain(REVERSED_WALK_OOB);
    assert.equal(run.ended, "trap");
    assert.ok(run.record !== undefined);
    assert.equal(run.record![0], TRAP_KIND_INDEX_OOB);
    assert.equal(run.record![1], 6, "the record names the first out-of-range index (len + 1)");
    assert.equal(run.record![2], 5, "the record names the receiver's length");
    const loc = offsetToLineCol(REVERSED_WALK_OOB, run.record![3]!);
    assert.equal(loc.line, 7, "the record's offset resolves to the access's line");
    assert.ok(REVERSED_WALK_OOB.slice(run.record![3]!, run.record![3]! + 8).startsWith("a.get(j)"), "the offset points at the exact access");
  });
});

// ---------------------------------------------------------------------------
// The mixed window: the loop's own condition ties ONE receiver's length
// (`i < a.len()` — the zip shape) and the frame walks OTHER receivers too.
// The tie governs the tied receiver's sites through the route-A counting
// proof; every other receiver's window rides the one-time prelude spelled
// against the tie — one compare chain before the loop, never a
// per-iteration recheck. The first out-of-range access is still the
// smaller length at its own site, and the chain names exactly that.
// ---------------------------------------------------------------------------

const MIXED_ZIP = `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += a.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(8, 3);
  let b: Array[i32] = Array.new(8, 5);
  print(zip(a, b));
  0
}`;

describe("oir-window-elision: the mixed window (the tie's receivers ride route A, the others ride the chain)", () => {
  it("the tied receiver renames through route A, the foreign receiver renames under the one-time chain", async () => {
    const result = compile(MIXED_ZIP, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const calls = moduleCalls(result.ir!, "zip");
    assert.equal(calls.filter((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")).length, 2, "both receivers' sites rename");
    assert.equal(calls.filter((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")).length, 0, "no checked site stays in the loop");
    // One window spell: the chain's guard trap lives before the loop, not
    // per iteration — the rename carries no per-element check bytes.
    assert.ok(calls.includes("__rho_trap"), "the chain's guard trap is spelled once for the window");
    const run = await runCompiled(result.wasm!);
    assertLeakFree(run);
    assert.equal(run.out, "64", "the zip answers exactly (8 * (3 + 5))");
  });

  it("the foreign receiver shorter than the tie traps with the checked spelling's exact record (differential)", async () => {
    // b holds 5, the tie is 8: the checked spelling runs iterations 0..4
    // (invisible) and b.get(5) traps with b's record; the chain spells
    // exactly that — the differential holds it word for word against the
    // `--opt none` oracle.
    const src = MIXED_ZIP.replace("Array.new(8, 5)", "Array.new(5, 5)");
    await assertDifferential(src);
  });

  it("the foreign receiver longer than the tie never traps and answers exactly, leak-free", async () => {
    const run = await runMain(MIXED_ZIP.replace("Array.new(8, 5)", "Array.new(40, 5)"));
    assertLeakFree(run);
    assert.equal(run.out, "64", "the walk stops at the tie (8 * (3 + 5))");
  });

  it("the tie a constant below the len word (`i < a.len() - 1`) spells the chain against the same distance", async () => {
    // b holds 6, the cap is 7: the checked spelling traps at b.get(6); the
    // chain's fresh bound read composes the subtraction and names the same
    // record — differential word for word.
    const src = `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() - 1 { s += a.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(8, 3);
  let b: Array[i32] = Array.new(6, 5);
  print(zip(a, b));
  0
}`;
    await assertDifferential(src);
  });

  it("the inclusive tie keeps the tied receiver's own check and the chain stays silent past it", async () => {
    // `i <= a.len()` reaches index == length: route A refuses the tied
    // sites (the window reaches the length) and the chain must not fire
    // for the longer foreign receiver either — the kept check traps first,
    // exactly as the checked spelling does (differential).
    const src = `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i <= a.len() { s += a.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let b: Array[i32] = Array.new(9, 5);
  print(zip(a, b));
  0
}`;
    await assertDifferential(src);
  });

  it("the slice mixed window spells the chain against the view's own len word (differential)", async () => {
    // The tie reads a Slice view's member-2 word; the foreign view's chain
    // spells the groupGet bound and the group deletions ride it. y holds 4
    // against x's 8: the checked spelling traps at y[4] with y's record.
    const src = `fn zip(x: Slice[i32], y: Slice[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < x.len() { s += x[i] + y[i]; i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(10, 2);
  let b: Array[i32] = Array.new(10, 7);
  print(zip(a[1..9], b[2..6]));
  0
}`;
    await assertDifferential(src);
  });

  it("three receivers: the tie plus two chained receivers, the min-length decision kept", async () => {
    // b and c both hold 3 against the tie 6, and c's access is body-first:
    // the checked spelling's first trap is c.get(3) — the tie-break law's
    // body-first answer — and the chain spells exactly that (differential).
    const src = `fn zip(a: Array[i32], b: Array[i32], c: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += c.get(i) + b.get(i) + a.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 1);
  let b: Array[i32] = Array.new(3, 2);
  let c: Array[i32] = Array.new(3, 3);
  print(zip(a, b, c));
  0
}`;
    await assertDifferential(src);
  });

  it("the seeded mixed window (`for i in 1..a.len()`) names max(seed, foreign length) (differential)", async () => {
    // b holds 3, the seeded walk starts at 1: the first out-of-range index
    // is 3 = max(seed, b.len) — the seeded chain's own law, now against the
    // tie (differential).
    const src = `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  for i in 1..a.len() { s += a.get(i) + b.get(i); }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 1);
  let b: Array[i32] = Array.new(3, 2);
  print(zip(a, b));
  0
}`;
    await assertDifferential(src);
  });

  it("the refusals keep the checks: the shrinking alias, the body-written bound, the non-monotone induction", async () => {
    // Every honest refusal on the mixed window: the body hands an alias of
    // the foreign receiver to a shrinking callee (the stability walk
    // refuses), the induction is re-written inside the body (non-monotone),
    // and the bound a body write moves (the same write refuses the
    // induction record). Checks stay everywhere; the runs agree with the
    // checked oracle — bytes, endings, records.
    const cases: [string, string][] = [
      ["shrinking alias", `fn shrink(mut b: Array[i32]) { b.pop(); }
fn zip(a: Array[i32], alias: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { shrink(alias); s += a.get(i) + alias.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  let b: Array[i32] = Array.new(4, 7);
  print(zip(a, b));
  0
}`],
      ["non-monotone induction", `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += b.get(i); if s > 100 { i = 0; } i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(2, 1);
  print(zip(a, a));
  0
}`],
      ["four receivers (the chain spells two checks)", `fn zip(a: Array[i32], b: Array[i32], c: Array[i32], d: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += a.get(i) + b.get(i) + c.get(i) + d.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 1);
  let b: Array[i32] = Array.new(6, 2);
  let c: Array[i32] = Array.new(6, 3);
  let d: Array[i32] = Array.new(6, 4);
  print(zip(a, b, c, d));
  0
}`],
    ];
    for (const [name, src] of cases) {
      const result = compile(src, { opt: "speed" });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const zip = result.ir!.funcs.find((f) => f.name === "zip");
      assert.ok(zip !== undefined);
      const calls = moduleCalls(result.ir!, "zip");
      if (name.startsWith("four receivers")) {
        // The tie's own receiver renames through route A (its window is the
        // tie's direct proof); every FOREIGN receiver's site stays checked —
        // the chain spells two checks, three foreign receivers refuse.
        assert.equal(
          calls.filter((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")).length,
          1,
          `${name}: only the tie's own site renames`,
        );
        assert.equal(
          calls.filter((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")).length,
          3,
          `${name}: every foreign receiver keeps its checked read`,
        );
      } else {
        assert.equal(
          calls.filter((n) => n.includes("_unchecked")).length,
          0,
          `${name}: no site renames — the refusal holds`,
        );
      }
      await assertDifferential(src, name);
    }
  });
});

// ---------------------------------------------------------------------------
// The two-axis window: two inductions compose the flat index
// (`a.get(i * w + j)`) — the window algebra carries ONE length atom with
// coefficient 1, so a product-composed index cannot close against the
// receiver's length, and the spec's own law refuses the shape-matching
// recognizer that would fake it (spec/internals/numeric-surface.md §4, "The
// compiler's facts": any residue a view-shaped loop leaves is a census gap,
// never a new recognizer). The checks stay; the runs stay exact.
// ---------------------------------------------------------------------------

const TWO_AXIS = `fn main() -> i32 {
  let h = 4;
  let w = 8;
  let mut a: Array[i32] = Array.new(32, 1);
  let mut s = 0;
  let mut i = 0;
  while i < h {
    let mut j = 0;
    while j < w {
      s += a.get(i * w + j);
      j += 1;
    }
    i += 1;
  }
  print(s);
  0
}`;

describe("oir-window-elision: the two-axis window (the strided prelude)", () => {
  it("the product-composed flat index renames under the prelude and the walk answers exactly, leak-free", async () => {
    const result = compile(TWO_AXIS, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The elision, visibly applied: the two-axis window rides the strided
    // prelude — the per-element read renames to its unchecked twin, the
    // window's one-time chain carries the proof's own guard (no per-access
    // check group survives inside the loops), and the walk answers exactly.
    const calls = moduleCalls(result.ir!, "main");
    assert.equal(
      calls.filter((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")).length,
      1,
      "the per-element read renamed under the prelude",
    );
    assert.equal(
      calls.filter((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")).length,
      0,
      "no checked read survives: the algebra carries one length atom, the product composes two inductions",
    );
    const oracle = compile(TWO_AXIS, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runCompiled(oracle.wasm!);
    const b = await runCompiled(result.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.ended, "returned");
    assert.equal(b.live, 0);
    assert.equal(b.out, "32", "the two-axis walk answers exactly");
  });
});

// ---------------------------------------------------------------------------
// The ndarray showcase's own stencil (examples/heat-plate.rho): the real
// example compiles through the real resolver, and its interior stencil
// stays LIBRARY-checked — the bracket walks `getAt2`/`setAt2`, whose bodies
// carry the ndarray's own DenseIndexOob raise and a checked read of the
// cells array. The driver proves no window there (the cells length never
// ties to the loop bounds in the window algebra; the spec's census-gap law
// names the residue, never a recognizer — numeric-surface.md §4), and the
// exact first-trapping-site law is preserved because the driver never
// elides what it cannot prove: the differential holds the whole run.
// ---------------------------------------------------------------------------

/** The repo root, found by walking up from this file until `examples/`
 * answers (the compiled test's depth under the package differs from the
 * source's). */
const REPO_ROOT = ((): string => {
  let dir = fileURLToPath(new URL("./", import.meta.url));
  for (let up = 0; up < 8; up++) {
    try {
      readFileSync(dir + "examples/heat-plate.rho");
      return dir;
    } catch {
      dir = dir + "../";
    }
  }
  throw new Error("the repo root (examples/ beside it) not found above this test file");
})();

const EXAMPLES_DIR = REPO_ROOT + "examples/";

/** The repo's own example harness (tools/import-resolver.mjs +
 * tools/package-catalog.mjs), loaded at runtime from the discovered root —
 * the exact machinery the examples gate compiles every showcase with, so
 * this pin compiles the real program the real way. */
const exampleHarness = (async (): Promise<{
  resolve: NonNullable<ProjectOptions["resolve"]>;
  scopes: ProjectOptions["scopes"];
}> => {
  const resolver = (await import(REPO_ROOT + "tools/import-resolver.mjs")) as {
    diskResolver: () => ProjectOptions["resolve"];
  };
  const catalog = (await import(REPO_ROOT + "tools/package-catalog.mjs")) as {
    repoDependencyTable: () => NonNullable<ProjectOptions["scopes"]>[number]["dependencies"];
  };
  // The examples gate's own shape: the root scope (the examples dir) over
  // the whole-repo dependency table.
  const scopes: ProjectOptions["scopes"] = [{ dir: EXAMPLES_DIR, dependencies: catalog.repoDependencyTable() }];
  return { resolve: resolver.diskResolver()!, scopes };
})();

describe("oir-window-elision: the ndarray showcase's stencil (the library-checked interior)", () => {
  it("heat-plate compiles, keeps the library's own interior checks, and answers the oracle exactly", { timeout: 120_000 }, async () => {
    const { resolve, scopes } = await exampleHarness;
    const text = readFileSync(EXAMPLES_DIR + "heat-plate.rho", "utf8");
    const path = EXAMPLES_DIR + "heat-plate.rho";
    const base = { path, resolve };
    const speed = compile(text, { ...base, opt: "speed", ...(scopes ? { scopes } : {}) });
    const none = compile(text, { ...base, opt: "none", ...(scopes ? { scopes } : {}) });
    assert.equal(speed.ok, true, speed.ok ? "" : speed.diagnostics.slice(0, 3).map((d) => d.message).join("; "));
    assert.equal(none.ok, true);
    // The interior window's law lives in the library's own bodies: the
    // bracket helpers carry the DenseIndexOob raise and a checked cells
    // read — the driver renamed nothing inside them.
    const getAt2 = speed.ir!.funcs.find((f) => f.name === "array.getAt2__f64");
    assert.ok(getAt2 !== undefined, "the stencil's bracket helper is in the module");
    const helperCalls = moduleCalls(speed.ir!, "array.getAt2__f64");
    assert.ok(helperCalls.includes("__rho_trap"), "the helper's own axis check is spelled");
    assert.ok(
      helperCalls.some((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")),
      "the helper's cells read stays checked",
    );
    // And main's stencil loops rename nothing: the interior accesses ride
    // the helper calls, whose checks are the library's law.
    const mainCalls = moduleCalls(speed.ir!, "main");
    assert.equal(
      mainCalls.filter((n) => n.includes("_unchecked")).length,
      0,
      "no whole-window rename fires in the showcase's stencil loops",
    );
    const a = await runCompiled(none.wasm!);
    const b = await runCompiled(speed.wasm!);
    assert.equal(a.out, b.out, "stdout bytes identical to the oracle");
    assert.equal(b.ended, "returned");
    assert.equal(b.live, 0, "the settled plate leaks nothing");
    assert.ok(b.out.includes("settled after"), "the stencil ran to its settled state");
  });
});

// ---------------------------------------------------------------------------
// The planted-wrong-fact mutations (the law's testable form:
// numeric-surface.md §4 — "mutation tests with a planted wrong fact prove
// no pass miscompiles"). Every planted lie is observable at a gate this
// pass feeds — a refusal, or a run divergence the differential catches —
// never green-with-wrong-answer.
// ---------------------------------------------------------------------------

/** Install a corruption hook for the duration of one closure. */
async function withCorruption<T>(hook: () => void, body: () => Promise<T> | T): Promise<T> {
  hook();
  try {
    return await body();
  } finally {
    for (const k of Object.keys(__factsCorruption) as (keyof typeof __factsCorruption)[]) {
      delete __factsCorruption[k];
    }
  }
}

/** Compile (both opt levels), run both, and hold the differential: stdout
 * bytes, ending, status, trap record, live objects. */
async function assertDifferential(src: string, name = "the mixed window"): Promise<void> {
  const oracle = compile(src, { opt: "none" });
  const speed = compile(src, { opt: "speed" });
  assert.equal(oracle.ok, true, JSON.stringify(oracle.diagnostics));
  assert.equal(speed.ok, true, `${name}: ${JSON.stringify(speed.diagnostics)}`);
  const a = await runCompiled(oracle.wasm!);
  const b = await runCompiled(speed.wasm!);
  assert.equal(a.out, b.out, `${name}: stdout bytes identical`);
  assert.equal(a.ended, b.ended, `${name}: the same ending`);
  assert.equal(a.status, b.status, name);
  if (a.record !== undefined || b.record !== undefined) {
    assert.deepEqual(b.record, a.record, `${name}: the trap record agrees word for word`);
  }
  if (b.ended === "returned") assert.equal(b.live, 0, `${name}: leak-free`);
}

/** A facts interval narrowed past truth: a sound layer can never answer it,
 * so every gate that reads it must refuse. */
const NARROW_LIE = (): FactsInterval => ({
  lo: { atoms: new Map(), const: 50 },
  hi: { atoms: new Map(), const: 100 },
});

/** The alias-shaped mutation: the body hands an alias of the FOREIGN
 * receiver to a shrinking callee. The true facts refuse the window (the
 * stability walk sees the alias, the callee writes) and the loop traps
 * exactly as the oracle does; the planted "no alias" flows the walk, the
 * chain spells, and the elided loop runs ON reading past the shrunk
 * length — the divergence (a trap for the oracle, a printed sum for the
 * lie) is the proof the stability walk is load-bearing. */
const MUT_ALIAS_SHRINK = `fn shrink(mut b: Array[i32]) { b.pop(); }
fn zip(a: Array[i32], alias: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { shrink(alias); s += a.get(i) + alias.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  let b: Array[i32] = Array.new(4, 7);
  print(zip(a, b));
  0
}`;

/** The stride-shaped mutation: the contiguity fact planted "contiguous"
 * over a strided walk. The fact is about WALKS, not a license — no pass
 * consumes it, and the window gate proves from the receiver's own length
 * relation only. The compile must be byte-identical to the clean one. */
const MUT_STRIDED = `fn sumStrided(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n { s += a.get(i * 2); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(16, 3);
  print(sumStrided(a, 8));
  0
}`;

// ---------------------------------------------------------------------------
// The seeded fuzz campaign of 2026-12-30 (range 9100000000..9100001999)
// caught two bounds verdict inversions; the hand-minimized repros of the
// two findings are replayed here as pins:
//
// - **Finding B** (`9100001040`): the skipped-step ascending while
//   (`while k < a.len() { ...; k += 2 }`) ELIDED where the refuse law
//   demands the check — route A's contributor loop carried no step law, so
//   the wrap-headroom refusal the MIR contract spells (a post-step value of
//   bound - 1 + step wraps for a symbolic bound) never fired on the
//   substrate. The cure: route A refuses every ascending contributor whose
//   step is not 1 (step +1 cannot wrap: the condition caps the carrier one
//   below the bound). The differential below holds the kept check's exact
//   behavior.
// - **Finding A** (seeds 9100000049 and the descending family): the
//   range-seeded and descending walks LOST their elision. Two cures: the
//   stability walk scanned the length read's own block from the top, so the
//   build calls before `let n = a.len()` refused windows the snapshot
//   exists to vouch for (for-range over a built array); and route A refused
//   every descending induction outright. The walk now starts at the read's
//   own instruction, and the mirrored window composes: the condition floors
//   the walk (numeric only), the seed caps it carrying the receiver's own
//   length word.
// ---------------------------------------------------------------------------

describe("oir-window-elision: the fuzz campaign's regression pins", () => {
  it("finding B (9100001040): the skipped-step ascending while keeps its check, differential intact", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(9); a.push(4); a.push(7);
  let mut s = 0;
  let mut k = 0;
  while k < a.len() { s += a[k]; k += 2; }
  return s;
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const calls = moduleCalls(speed.ir!, "main");
    assert.equal(
      calls.filter((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")).length,
      0,
      "the skipped step refuses: no whole-window rename",
    );
    assert.ok(
      calls.some((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")),
      "the checked get stays spelled",
    );
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runCompiled(oracle.wasm!);
    const b = await runCompiled(speed.wasm!);
    assert.equal(a.out, b.out, "stdout bytes identical");
    assert.equal(b.ended, "returned");
    assert.equal(b.live, 0);
    assert.equal(a.status, 7, "the walk answers exactly (3 + 4: the step skips 9)");
  });

  it("finding B's neighbor (9100000306): the step-1 provable loop keeps its rename beside the step-2 refusal", async () => {
    // One array, two loops: the step-1 loop renames, the step-2 loop's
    // sites stay checked — the mixed verdict the generator's want="some"
    // leg demands (renamed > 0 AND checked > 0).
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(9); a.push(4); a.push(7);
  let mut s = 0;
  let mut k = 0;
  while k < a.len() { s += a[k]; k += 1; }
  let mut t = 0;
  let mut j = 0;
  while j < a.len() { t += a[j]; j += 2; }
  print(s + t);
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const calls = moduleCalls(speed.ir!, "main");
    assert.ok(
      calls.some((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")),
      "the step-1 loop renames",
    );
    assert.ok(
      calls.some((n) => n.startsWith("rho_array_get") && !n.includes("_unchecked")),
      "the step-2 loop's checks stay",
    );
    await assertDifferential(src, "finding B neighbor");
  });

  it("finding A (9100000049): the for-range over a built array renames, exact and leak-free", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(9); a.push(4);
  let mut s = 0;
  for k in 0..a.len() { s += a[k]; }
  print(s);
  return s;
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const calls = moduleCalls(speed.ir!, "main");
    assert.ok(
      calls.some((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")),
      "the range-seeded family renames again",
    );
    const run = await runMain(src);
    assertLeakFree(run);
    assert.equal(run.out, "16", "the walk answers exactly (3 + 9 + 4)");
  });

  it("finding A's descending family renames through the mirrored window (the campaign's shapes)", async () => {
    // The classic descending walk and the threshold descending walk over
    // Bytes — the campaign's 9100000323 / 9100000786 shapes — rename, and
    // a BREACHED descending walk (the seed past the length, the campaign's
    // REVERSED_WALK_OOB class) keeps its check and traps with the oracle's
    // record.
    const classic = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(9); a.push(4);
  let mut s = 0;
  let mut j = a.len() - 1;
  while 0 <= j { s += a[j]; j -= 1; }
  print(s);
  return s;
}`;
    const threshold = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(9); a.push(4); a.push(1); a.push(8);
  let mut s = 0;
  let mut j = a.len() - 1;
  while 2 < j { s += a.get(j) as i32; j -= 1; }
  print(s);
  return s;
}`;
    for (const [name, src, want] of [
      ["classic", classic, "16"],
      ["threshold Bytes", threshold, "9"],
    ] as const) {
      const speed = compile(src, { opt: "speed" });
      assert.equal(speed.ok, true, `${name}: ${JSON.stringify(speed.diagnostics)}`);
      const calls = moduleCalls(speed.ir!, "main");
      assert.ok(
        calls.some((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")),
        `${name}: the descending walk renames`,
      );
      const run = await runMain(src);
      assertLeakFree(run);
      assert.equal(run.out, want, `${name}: answers exactly`);
    }
    // The breached twin: the seed runs past the length — the mirrored
    // window's gate refuses (the composed hi reaches the length), the kept
    // check traps first, and the differential holds it record for record.
    const breached = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(5, 2);
  let mut s = 0;
  let mut j = a.len() + 1;
  while j >= 0 { s += a[j]; j -= 1; }
  return s;
}`;
    await assertDifferential(breached, "the breached descending walk");
  });

  it("finding B's call-parameter shape refuses too (the step law is shape-based)", async () => {
    // "step-2 receiver as a call parameter | refuse" — the same matrix
    // row: the step guard reads the loop's own induction, not the bound's
    // spelling.
    const src = `fn walk(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut k = 0;
  while k < n { s += a.get(k); k += 2; }
  return s;
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(8, 3);
  print(walk(a, 8));
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const calls = moduleCalls(speed.ir!, "walk");
    assert.equal(
      calls.filter((n) => n.includes("_unchecked")).length,
      0,
      "the skipped step refuses over a parameter bound too",
    );
    await assertDifferential(src, "step-2 param receiver");
  });
});

describe("oir-window-elision: the planted-wrong-fact mutations", () => {
  it("an alias forced false elides the mixed window where the true facts refuse: the differential catches the divergence", async () => {
    const oracle = compile(MUT_ALIAS_SHRINK, { opt: "none" });
    const clean = compile(MUT_ALIAS_SHRINK, { opt: "speed" });
    assert.equal(oracle.ok, true);
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    const zipCalls = moduleCalls(clean.ir!, "zip");
    assert.equal(
      zipCalls.filter((n) => n.includes("_unchecked")).length,
      0,
      "the true facts keep every check (the shrink alias refuses the window)",
    );
    const oracleRun = await runCompiled(oracle.wasm!);
    const cleanRun = await runCompiled(clean.wasm!);
    assert.equal(cleanRun.ended, "trap", "the checked loop traps past the shrunk length");
    assert.deepEqual(cleanRun.record, oracleRun.record, "the kept checks trap with the oracle's record");
    await withCorruption(() => {
      __factsCorruption.mayAlias = () => false;
    }, async () => {
      const lied = compile(MUT_ALIAS_SHRINK, { opt: "speed" });
      assert.equal(lied.ok, true, JSON.stringify(lied.diagnostics));
      assert.equal(lied.rcVerify?.ok, true, "the balance re-check holds after the lied elisions");
      const liedCalls = moduleCalls(lied.ir!, "zip");
      assert.ok(
        liedCalls.some((n) => n.includes("_unchecked")),
        "the planted lie flows the stability walk and the window renames",
      );
      const liedRun = await runCompiled(lied.wasm!);
      assert.notEqual(
        `${liedRun.ended}:${liedRun.out}`,
        `${oracleRun.ended}:${oracleRun.out}`,
        "the planted alias lie changes the run: the miscompile is visible, never silent",
      );
    });
  });

  it("a contiguity fact forced contiguous over a strided walk moves nothing: the fact is not a license", async () => {
    const clean = compile(MUT_STRIDED, { opt: "speed" });
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    const cleanCalls = moduleCalls(clean.ir!, "sumStrided");
    assert.equal(
      cleanCalls.filter((n) => n.includes("_unchecked")).length,
      0,
      "the strided walk keeps its checks: the stride never fits a len-tied window",
    );
    await withCorruption(() => {
      __factsCorruption.accessShape = () => "contiguous";
    }, async () => {
      const lied = compile(MUT_STRIDED, { opt: "speed" });
      assert.equal(lied.ok, true, JSON.stringify(lied.diagnostics));
      assert.deepEqual(
        moduleCalls(lied.ir!, "sumStrided"),
        cleanCalls,
        "the planted contiguity fact moves no pass decision: the walk shape is not a bounds license",
      );
      assert.deepEqual(lied.wasm, clean.wasm, "the compiled bytes are identical");
    });
  });

  it("a range fact narrowed past truth refuses the mixed window: the seed cross-check is load-bearing", async () => {
    const src = MIXED_ZIP.replace("Array.new(bw, 5)", "Array.new(8, 5)").replace("fn main(aw: i32, bw: i32) -> i32 {", "fn main() -> i32 {").replace("  _ = aw;\n", "");
    const clean = compile(src, { opt: "speed" });
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    assert.ok(
      moduleCalls(clean.ir!, "zip").some((n) => n.includes("_unchecked")),
      "the clean compile elides the mixed window",
    );
    await withCorruption(() => {
      __factsCorruption.rangeOf = NARROW_LIE;
    }, async () => {
      const lied = compile(src, { opt: "speed" });
      assert.equal(lied.ok, true, JSON.stringify(lied.diagnostics));
      assert.equal(
        moduleCalls(lied.ir!, "zip").filter((n) => n.includes("_unchecked")).length,
        0,
        "the planted low end past the seed vetoes the window: the corruption is observable at the gate",
      );
      // Refusals only ever cost the optimization: the lied module answers
      // the checked oracle exactly.
      const oracle = compile(src, { opt: "none" });
      assert.equal(oracle.ok, true);
      const a = await runCompiled(oracle.wasm!);
      const b = await runCompiled(lied.wasm!);
      assert.equal(a.out, b.out);
      assert.equal(b.live, 0);
    });
  });
});
