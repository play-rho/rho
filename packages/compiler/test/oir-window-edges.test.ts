import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_RECORD_ADDR } from "../src/index.js";
import type { IrFunc, IrInstr } from "../src/ir.js";

/**
 * The whole-window bounds-elision law's edge pins — the shapes the main
 * window pins (oir-window-elision.test.ts, oir-bounds.test.ts) leave open,
 * each held to both halves of the law: the in-range half (the elision
 * visibly applied or honestly refused, the answers exact, leak-free) and
 * the out-of-range half (the first out-of-range access traps with the
 * CHECKED spelling's exact record, held word for word against the `opt:
 * "none"` oracle — the differential). The edges:
 *
 * - the mixed window's sizes and receivers: empty (size-0) and size-1
 *   arrays, a Bytes foreign receiver (the chain's len read is the same
 *   in-place collection-length shape arrays ride), a WRITE site on the
 *   foreign receiver, a tie with no sites of its own (the bound-only tie),
 *   two foreign receivers whose lengths differ (the min-length decision's
 *   both orderings), the inclusive tie against an empty foreign, and the
 *   empty tie itself;
 * - the one-time prelude's bound edges: an i32::MAX parameter bound (the
 *   chain traps at entry with the record the checked spelling leaves),
 *   a negative bound (an empty range, the chain silent), an empty
 *   receiver, the seed == length boundary, and a seed near the i32 top;
 * - the mirrored descending window's edges: a foreign receiver beside the
 *   descending walk (the chain refuses — the spell cannot name the
 *   descending first trap), an alias shrunk mid-loop, the seed folded to
 *   the i32 floor (the latch's own wrap-guard refusal — the kept check
 *   then traps at the wrapped-to negative index), a size-1 walk, a seed
 *   tying ANOTHER receiver's length, an empty walk, and a stride index on
 *   the descending carrier;
 * - the two-axis window's breach: the honest refusal's kept check catches
 *   the flat index past the length with the oracle's record.
 */

/** Run one compiled module in-process and answer its stdout, exit status,
 * leak count and — after a trap — the trap record's six words. */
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

/** The access calls of one function, split checked / unchecked (the
 * `rho_array_*` / `rho_bytes_*` get/set families only — len reads, trap
 * arms and print plumbing excluded). */
function accessSplit(ir: NonNullable<ReturnType<typeof compile>["ir"]>, fnName: string): {
  checked: string[];
  unchecked: string[];
} {
  const calls = moduleCalls(ir, fnName).filter((n) => /rho_(array|bytes)_(get|set)/.test(n));
  return {
    checked: calls.filter((n) => !n.includes("_unchecked")),
    unchecked: calls.filter((n) => n.includes("_unchecked")),
  };
}

/** Compile both opt levels, run both, and hold the differential: stdout
 * bytes, ending, status, trap record, live objects. */
async function assertDifferential(src: string, name: string): Promise<void> {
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

/** Compile at speed and answer the named function's access split + guard
 * traps (the elision's visible shape). */
function accessShape(src: string, fnName: string): { checked: string[]; unchecked: string[]; traps: number } {
  const result = compile(src, { opt: "speed" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const calls = moduleCalls(result.ir!, fnName);
  const split = accessSplit(result.ir!, fnName);
  return { ...split, traps: calls.filter((n) => n === "__rho_trap").length };
}

// ---------------------------------------------------------------------------
// The mixed window's size and receiver edges.
// ---------------------------------------------------------------------------

const ZIP = (aLen: number, bLen: number): string => `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += a.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(${aLen}, 3);
  let b: Array[i32] = Array.new(${bLen}, 5);
  print(zip(a, b));
  0
}`;

describe("oir-window-edges: the mixed window's size and receiver edges", () => {
  it("empty arrays: the chain stays silent, the walk renames, nothing traps", async () => {
    // Both receivers hold zero: the prelude compares 0 < 0 and never fires,
    // the loop runs zero iterations, and the foreign sites still rename —
    // the differential holds the whole shape against the checked oracle.
    const shape = accessShape(ZIP(0, 0), "zip");
    assert.equal(shape.unchecked.length, 2, "both receivers' sites rename");
    assert.equal(shape.checked.length, 0, "no checked site stays");
    await assertDifferential(ZIP(0, 0), "empty mixed window");
  });

  it("size-1 arrays: one iteration, the chain compares 1 < 1 and stays silent", async () => {
    const shape = accessShape(ZIP(1, 1), "zip");
    assert.equal(shape.unchecked.length, 2, "both receivers' sites rename");
    const result = compile(ZIP(1, 1), { opt: "speed" });
    assert.equal(result.ok, true);
    const run = await runCompiled(result.wasm!);
    assert.equal(run.out, "8", "the single iteration answers 3 + 5");
    await assertDifferential(ZIP(1, 1), "size-1 mixed window");
  });

  it("a Bytes foreign receiver renames under the chain and answers exactly", async () => {
    // The chain's len read is the same in-place collection-length shape the
    // arrays ride — the Bytes root's length word, spelled once before the
    // loop. In range the walk answers the checked oracle's sum.
    const src = `fn zip(a: Array[i32], b: Bytes) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += a.get(i) + (b[i] as i32); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let mut b = Bytes.new();
  let mut i = 0;
  while i < 6 { b.push(i * 2); i += 1; }
  print(zip(a, b));
  0
}`;
    const shape = accessShape(src, "zip");
    assert.equal(shape.unchecked.length, 2, "the array and the Bytes site both rename");
    assert.equal(shape.checked.length, 0, "no checked site stays");
    assert.ok(shape.traps >= 1, "the chain's guard trap is spelled once");
    await assertDifferential(src, "Bytes foreign in range");
  });

  it("a Bytes foreign receiver shorter than the tie traps with the checked spelling's record", async () => {
    // b holds 3 against the tie 8: the chain names b's length word, and the
    // trap record's length is 3 — the Bytes receiver's own — not the tie's.
    const src = `fn zip(a: Array[i32], b: Bytes) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += a.get(i) + (b[i] as i32); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(8, 3);
  let mut b = Bytes.new();
  let mut i = 0;
  while i < 3 { b.push(i); i += 1; }
  print(zip(a, b));
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![0], 1, "the kind word is the dense-index trap");
    assert.equal(run.record![1], 3, "the first out-of-range index is the Bytes length");
    assert.equal(run.record![2], 3, "the record names the Bytes receiver's length word");
    await assertDifferential(src, "Bytes foreign breach");
  });

  it("a write site on a shorter foreign receiver renames under the chain and the record names the set", async () => {
    // The chain governs writes exactly like reads: b.set renames, and with
    // b holding 3 against the tie 5 the checked spelling's first trap is
    // b.set(3) — the differential holds the record word for word.
    const src = `fn fill(mut b: Array[i32], a: Array[i32]) -> i32 {
  let mut i = 0;
  while i < a.len() { b.set(i, a.get(i) * 2); i += 1; }
  i
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(5, 3);
  let b: Array[i32] = Array.new(3, 0);
  print(fill(b, a));
  0
}`;
    const shape = accessShape(src, "fill");
    assert.ok(shape.unchecked.some((n) => n.startsWith("rho_array_set")), "the write renamed");
    assert.ok(shape.unchecked.some((n) => n.startsWith("rho_array_get")), "the read renamed");
    assert.equal(shape.checked.length, 0, "no checked site stays in the loop");
    await assertDifferential(src, "foreign write site");
  });

  it("the bound-only tie: the tied receiver has no sites and the foreign rides the chain", async () => {
    // a names the condition but never appears in the body: its route-A
    // proof governs the bound, and b's window rides the one-time chain
    // spelled against that tie — one compare, b.len < tie, the checked
    // spelling's first trap (b.get(4), b holding 4) exactly.
    const src = `fn walk(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 3);
  let b: Array[i32] = Array.new(4, 5);
  print(walk(a, b));
  0
}`;
    const shape = accessShape(src, "walk");
    assert.equal(shape.unchecked.length, 1, "the foreign site renames");
    assert.equal(shape.checked.length, 0, "no checked site stays");
    const run = await runCompiled(compile(src, { opt: "speed" }).wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![1], 4, "the record's index is the foreign length");
    assert.equal(run.record![2], 4, "the record's length is the foreign length");
    await assertDifferential(src, "bound-only tie");
  });

  it("two foreign receivers of different lengths: the longer body-first still names the shorter's record", async () => {
    // b holds 5 (access body-first), c holds 2: the checked spelling traps
    // at c.get(2), and the chain's min-length decision names exactly that —
    // the smaller length at its own site, whichever order the body spells.
    const src = `fn zip(a: Array[i32], b: Array[i32], c: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += b.get(i) + c.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 1);
  let b: Array[i32] = Array.new(5, 2);
  let c: Array[i32] = Array.new(2, 3);
  print(zip(a, b, c));
  0
}`;
    const shape = accessShape(src, "zip");
    assert.equal(shape.unchecked.length, 2, "both foreign sites rename");
    assert.equal(shape.checked.length, 0, "no checked site stays");
    await assertDifferential(src, "two foreigns, longer first");
  });

  it("two foreign receivers, the shorter body-first: the decision names it too", async () => {
    // The mirror ordering of the pin above: c's access is body-first and c
    // holds 2 — the checked spelling traps at c.get(2) and the chain spells
    // c's record (the other arm of the min-length decision tree).
    const src = `fn zip(a: Array[i32], b: Array[i32], c: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { s += c.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(6, 1);
  let b: Array[i32] = Array.new(5, 2);
  let c: Array[i32] = Array.new(2, 3);
  print(zip(a, b, c));
  0
}`;
    await assertDifferential(src, "two foreigns, shorter first");
  });

  it("an inclusive tie against an empty foreign: the chain's le compare fires at the first index", async () => {
    // `i <= a.len()` with b holding zero: the checked spelling traps at
    // b.get(0) on the first iteration; the inclusive chain's `le` compare
    // (0 <= tie) fires exactly there — record index and length both 0.
    const src = `fn zip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i <= a.len() { s += b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let b: Array[i32] = Array.new(0, 5);
  print(zip(a, b));
  0
}`;
    await assertDifferential(src, "inclusive tie, empty foreign");
  });

  it("an empty tie beside a longer foreign: the chain stays silent and nothing runs", async () => {
    // a holds zero: the loop never runs, and the chain's compare (5 < 0)
    // stays false — the differential holds the no-trap run.
    const src = ZIP(0, 5).replace(
      "s += a.get(i) + b.get(i)",
      "s += b.get(i)",
    );
    const shape = accessShape(src, "zip");
    assert.equal(shape.unchecked.length, 1, "the foreign site renames");
    await assertDifferential(src, "empty tie");
  });

  it("the refusals keep the checks: a foreign receiver that grows or shrinks mid-loop", async () => {
    // The stability walk's edges on the foreign side: b.push moves b's
    // length inside the body (the chain would read a stale word) and
    // b.pop() shrinks it before the access — both refuse the window, both
    // keep their checked sites, and both runs agree with the checked
    // oracle record for record.
    const grow = `fn zip(mut b: Array[i32], a: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { b.push(1); s += a.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let b: Array[i32] = Array.new(4, 5);
  print(zip(b, a));
  0
}`;
    const shapeGrow = accessShape(grow, "zip");
    assert.equal(shapeGrow.unchecked.length, 0, "the growing foreign refuses: nothing renames");
    await assertDifferential(grow, "foreign grows mid-loop");
    const shrink = `fn zip(mut b: Array[i32], a: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { b.pop(); s += a.get(i) + b.get(i); i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let b: Array[i32] = Array.new(4, 5);
  print(zip(b, a));
  0
}`;
    const shapeShrink = accessShape(shrink, "zip");
    assert.equal(shapeShrink.unchecked.length, 0, "the popping foreign refuses: nothing renames");
    await assertDifferential(shrink, "foreign pops mid-loop");
  });

  it("a conditional access on the foreign keeps its check (the qualifying body's law)", async () => {
    // The chain's exact first-trap law needs every foreign access to run
    // every iteration: an access under an `if` refuses the chain, the site
    // keeps its per-element check, and the trap lands where the checked
    // spelling lands (b.get(2), b holding 2).
    const src = `fn zip(a: Array[i32], b: Array[i32], c: bool) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < a.len() { if c { s += b.get(i); } i += 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let b: Array[i32] = Array.new(2, 5);
  print(zip(a, b, true));
  0
}`;
    const shape = accessShape(src, "zip");
    assert.equal(shape.unchecked.length, 0, "nothing renames past the conditional access");
    await assertDifferential(src, "conditional access refusal");
  });
});

// ---------------------------------------------------------------------------
// The one-time prelude's bound edges: MAX, negative, empty, and the seeded
// boundaries.
// ---------------------------------------------------------------------------

const SUM_TO = `fn sumTo(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n { s += a.get(i); i += 1; }
  s
}`;

describe("oir-window-edges: the one-time prelude's bound edges", () => {
  it("an i32::MAX parameter bound traps at entry with the checked spelling's record", async () => {
    // The chain compares len(4) < 2147483647, traps up front, and the
    // record's index word is the length itself — exactly the record the
    // checked spelling leaves at its first out-of-range access (i = 4).
    const src = `${SUM_TO}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  print(sumTo(a, 2147483647));
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const shape = accessShape(src, "sumTo");
    assert.equal(shape.unchecked.length, 1, "the access renamed under the prelude");
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![0], 1, "the kind word is the dense-index trap");
    assert.equal(run.record![1], 4, "the index word is the length");
    assert.equal(run.record![2], 4, "the length word is the receiver's length");
    await assertDifferential(src, "i32::MAX bound");
  });

  it("a negative parameter bound is an empty range: the chain stays silent, nothing runs", async () => {
    // n = -3: the signed compare (len < -3) never fires, the loop never
    // runs, and the differential holds the no-trap run against the oracle.
    const src = `${SUM_TO}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  print(sumTo(a, 0 - 3));
  0
}`;
    const shape = accessShape(src, "sumTo");
    assert.equal(shape.unchecked.length, 1, "the access renamed");
    const run = await runCompiled(compile(src, { opt: "speed" }).wasm!);
    assert.equal(run.ended, "returned");
    assert.equal(run.out, "0", "the empty range prints nothing");
    await assertDifferential(src, "negative bound");
  });

  it("an empty receiver traps at entry with index 0 = length 0", async () => {
    // len 0 against the bound 10: the chain fires immediately and the
    // record names the empty length — the checked spelling's own first
    // record (a.get(0) over zero elements), held word for word.
    const src = `${SUM_TO}
fn main() -> i32 {
  let a: Array[i32] = Array.new(0, 7);
  print(sumTo(a, 10));
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![1], 0, "the index word is 0 (the empty length)");
    assert.equal(run.record![2], 0, "the length word is 0");
    await assertDifferential(src, "empty receiver");
  });

  it("the seeded chain at the seed == length boundary names the boundary itself", async () => {
    // len 4, seed 4, bound 10: max(seed, len) is 4 both ways — the record's
    // index word is that boundary, the length word the receiver's 4, and
    // the differential holds both words against the checked spelling.
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 2);
  let mut s = 0;
  for i in 4..10 { s += a.get(i); }
  print(s);
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![1], 4, "the index word is max(seed, len)");
    assert.equal(run.record![2], 4, "the length word is the receiver's length");
    await assertDifferential(src, "seed == length");
  });

  it("a seed near the i32 top names the seed as the index and the short length word", async () => {
    // seed 2147483646, bound 2147483647, len 1: the seed-vs-length compare
    // takes the seed arm and the record rides (seed, len) — the checked
    // spelling's first access at i = 2147483646 with the length 1.
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(1, 7);
  let mut s = 0;
  for i in 2147483646..2147483647 { s += a.get(i); }
  print(s);
  0
}`;
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![1], 2147483646, "the index word is the seed");
    assert.equal(run.record![2], 1, "the length word is the receiver's length");
    await assertDifferential(src, "seed near i32::MAX");
  });

  it("a seeded range with a slot bound walks its window and answers exactly", async () => {
    // `for i in 1..n` with n a parameter: the seeded chain compares the
    // length against the bound slot; in range the window answers the
    // oracle's sums, and the bound below the seed is an empty range.
    const src = `fn walk(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  for i in 1..n { s += a.get(i); }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(5, 2);
  print(walk(a, 4));
  print(walk(a, 1));
  0
}`;
    const shape = accessShape(src, "walk");
    assert.equal(shape.unchecked.length, 1, "the seeded site renamed");
    await assertDifferential(src, "seeded slot bound");
  });
});

// ---------------------------------------------------------------------------
// The mirrored descending window's edges.
// ---------------------------------------------------------------------------

describe("oir-window-edges: the mirrored descending window's edges", () => {
  it("a foreign receiver beside the descending walk keeps its check (the chain refuses)", async () => {
    // The descending mirror composes for the WALKED receiver only — the
    // chain cannot name the descending first trap, so b's site keeps its
    // per-element check while a's site renames through the mirrored
    // window. In range the walk answers the oracle's sum.
    const src = `fn revZip(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= 0 { s += a.get(j) + b.get(j); j -= 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 3);
  let b: Array[i32] = Array.new(4, 5);
  print(revZip(a, b));
  0
}`;
    const shape = accessShape(src, "revZip");
    assert.equal(shape.unchecked.length, 1, "the walked receiver's site renames");
    assert.equal(shape.checked.length, 1, "the foreign receiver keeps its checked read");
    await assertDifferential(src, "descending + foreign");
  });

  it("an alias shrunk mid-loop refuses the mirrored window: checks stay, record agrees", async () => {
    // The descending stability walk: handing the foreign receiver to a
    // shrinking callee moves its length under the walk — the mirrored
    // proof refuses everything, the kept checks trap past the shrunk
    // length exactly where the checked spelling traps.
    const src = `fn shrink(mut b: Array[i32]) { b.pop(); }
fn revZip(a: Array[i32], alias: Array[i32]) -> i32 {
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= 0 { shrink(alias); s += a.get(j) + alias.get(j); j -= 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  let b: Array[i32] = Array.new(4, 7);
  print(revZip(a, b));
  0
}`;
    const shape = accessShape(src, "revZip");
    assert.equal(shape.unchecked.length, 0, "nothing renames past the shrinking alias");
    await assertDifferential(src, "descending alias shrink");
  });

  it("a floor folded to the i32 bottom refuses the walk (the latch's wrap-guard) and the kept check traps at the wrapped index", async () => {
    // The condition `j >= i32::MIN` floors the walk at the wrap boundary:
    // the latch's own subtraction could wrap for a step past +1, so the
    // window refuses, the check stays, and the run descends past zero —
    // the kept check traps at j = -2 with the checked spelling's record.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(3); a.push(9); a.push(4);
  let f = 0 - 2147483647 - 1;
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= f { s += a.get(j); j -= 2; }
  print(s);
  0
}`;
    const shape = accessShape(src, "main");
    assert.equal(shape.unchecked.length, 0, "the wrap-floor walk refuses: nothing renames");
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![1], 0 - 2, "the kept check traps at the wrapped-to negative index");
    await assertDifferential(src, "wrap floor");
  });

  it("a size-1 descending walk renames and answers exactly", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(9);
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= 0 { s = s * 10 + a.get(j); j -= 1; }
  print(s);
  0
}`;
    const shape = accessShape(src, "main");
    assert.equal(shape.unchecked.length, 1, "the single-element descending walk renames");
    const run = await runCompiled(compile(src, { opt: "speed" }).wasm!);
    assert.equal(run.out, "9", "the one iteration answers 9");
    await assertDifferential(src, "size-1 descending");
  });

  it("an empty descending walk renames and runs vacuously", async () => {
    // len 0 seeds j = -1: the condition fails at once, the renamed code
    // never touches memory, and the differential holds the empty run.
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new(0, 5);
  let mut s = 0;
  let mut j = a.len() - 1;
  while j >= 0 { s += a.get(j); j -= 1; }
  print(s);
  0
}`;
    const shape = accessShape(src, "main");
    assert.equal(shape.unchecked.length, 1, "the vacuous walk renames");
    await assertDifferential(src, "empty descending");
  });

  it("a seed tying ANOTHER receiver's length refuses the walk: checks stay, record agrees", async () => {
    // The mirrored gate's tie law: the seed must carry the WALKED
    // receiver's own length word. j seeded from b's length over a's cells
    // is the honest mismatch — the proof refuses, the kept check traps at
    // a.get(8) (b seeded 8, a holding 4) with the oracle's record.
    const src = `fn rev(a: Array[i32], b: Array[i32]) -> i32 {
  let mut s = 0;
  let mut j = b.len() - 1;
  while j >= 0 { s += a.get(j); j -= 1; }
  s
}
fn main() -> i32 {
  let a: Array[i32] = Array.new(4, 7);
  let b: Array[i32] = Array.new(9, 2);
  print(rev(a, b));
  0
}`;
    const shape = accessShape(src, "rev");
    assert.equal(shape.unchecked.length, 0, "the foreign seed refuses: nothing renames");
    const speed = compile(src, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const run = await runCompiled(speed.wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![1], 8, "the kept check traps at the foreign seed's first index");
    assert.equal(run.record![2], 4, "the record names the walked receiver's length");
    await assertDifferential(src, "wrong seed");
  });

  it("a stride index on the descending carrier keeps its check (the honest refusal)", async () => {
    // `j * 2` descends through the even cells only, but the composed
    // window's top would need the seed's length atom at coefficient 1 —
    // the stride's coefficient 2 refuses. The kept check catches the
    // breach (j reaches 0, index 0 fine — the pin walks the breach tail:
    // j * 2 passes the length before j passes zero), record for record.
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(12, 0);
  let mut i = 0;
  while i < 12 { a.set(i, i); i += 1; }
  let mut s = 0;
  let mut j = a.len() - 2;
  while j >= 0 { s += a.get(j * 2); j -= 1; }
  print(s);
  0
}`;
    const shape = accessShape(src, "main");
    assert.ok(
      shape.checked.some((n) => n.startsWith("rho_array_get")),
      "the strided descending read keeps its checked helper",
    );
    await assertDifferential(src, "descending stride");
  });
});

// ---------------------------------------------------------------------------
// The two-axis window's breach: the honest refusal's kept check catches the
// flat index past the length.
// ---------------------------------------------------------------------------

describe("oir-window-edges: the two-axis window's breach", () => {
  it("the product-composed flat index past the length traps with the oracle's record", async () => {
    // h * w walks past the array's 20 cells: the two-axis window rides the
    // strided-grid prelude — the per-element read renames to its unchecked
    // twin and the window's one-time chain traps at entry, so the first
    // breach (i = 2, j = 4 -> 20) never loads: the record is the checked
    // spelling's own (index 20, length 20), the protection preserved, the
    // per-element tax gone.
    const src = `fn main() -> i32 {
  let h = 4;
  let w = 8;
  let mut a: Array[i32] = Array.new(20, 1);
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
    const shape = accessShape(src, "main");
    assert.equal(shape.unchecked.length, 1, "the access renamed under the prelude");
    const run = await runCompiled(compile(src, { opt: "speed" }).wasm!);
    assert.equal(run.ended, "trap");
    assert.equal(run.record![0], 1, "the kind word is the dense-index trap");
    assert.equal(run.record![1], 20, "the index word is the first breached index");
    assert.equal(run.record![2], 20, "the length word is the receiver's length");
    await assertDifferential(src, "two-axis breach");
  });
});
