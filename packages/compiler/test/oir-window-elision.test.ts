import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  offsetToLineCol,
  TRAP_RECORD_ADDR,
  TRAP_KIND_INDEX_OOB,
} from "../src/index.js";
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

describe("oir-window-elision: the reversed and stepped ranges (the honest current state)", () => {
  it("the checks stay (the descending cap is not composed yet) and the walk answers exactly, leak-free", async () => {
    // The honest current state: the window gate does not compose a
    // DESCENDING induction's cap yet (`oir/bounds.ts`'s contributor loop
    // refuses `!rec.ascending` — "descending caps do not compose here
    // yet"), so the reversed walk keeps its per-element checks. The pin
    // holds that refusal in place and the exact answers with it; when the
    // descending cap composes, this half flips to the rename.
    const result = compile(REVERSED_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const calls = moduleCalls(result.ir!, "main");
    assert.ok(
      calls.includes("rho_array_get_b"),
      "the reversed walk's access keeps its checked twin",
    );
    assert.equal(
      calls.filter((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")).length,
      0,
      "no whole-window rename fires over a descending induction today",
    );
    const run = await runMain(REVERSED_WALK);
    assertLeakFree(run);
    assert.equal(run.out, "654321", "the reversed walk answers exactly");
  });

  it("the stepped (-2) range keeps its checks and answers exactly, leak-free", async () => {
    const result = compile(STEPPED_WALK, { opt: "speed" });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const calls = moduleCalls(result.ir!, "main");
    assert.equal(
      calls.filter((n) => n.startsWith("rho_array_get") && n.includes("_unchecked")).length,
      0,
      "the stepped descending range keeps its checks today",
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
