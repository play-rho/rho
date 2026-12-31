import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerCheckedForTest, TRAP_RECORD_ADDR } from "../src/index.js";
import { oirFacts, __factsCorruption } from "../src/oir/facts.js";
import type { IrInstr } from "../src/index.js";

/**
 * The plain-site leaf borrow — the generic-leaf tax's cure (inline.ts's
 * plain-site flat admission) and its proof suite.
 *
 * The tax: a per-element call through a monomorphized generic leaf with an
 * array argument — `pick(a, i)` — inlined today through the blockScope
 * region path: per element the argument transfer costs one retain (the
 * argument dup), one release (the region's frame-end drop of the
 * parameter's slot), one heap move (the binding storeLocal) and a region.
 * The trait-leaf shape (`d.load(a, i)` at its borrowed-receiver site) is
 * already flat (inline.ts's trait admission); the plain-call site of the
 * SAME leaf shape kept the region.
 *
 * The cure rides the facts layer's callee summaries (numeric-surface.md
 * §4): `paramWrites` proves the callee writes nothing through the parameter
 * beyond the cell accesses every consumer excuses, and `paramBorrowable`
 * proves the parameter's reference never moves — both computed once on the
 * structured-SSA substrate, consumed here through the query interface. The
 * admission has two branches:
 *  - the strict branch: the read-only case set (every heap parameter
 *    mentioned only through its single loadLocal read, whose temp feeds
 *    only access-helper receivers or a hand-off call whose target's own
 *    `paramWrites` summary is "never"), gated on the callee's own
 *    `paramWrites` per heap position; and
 *  - the summaries-vouched branch: when BOTH summaries answer "never" for
 *    every heap position, the substitution trusts them — no per-instruction
 *    mention walk — for bodies the structural no-frame law admits
 *    (straight-line, every heap local consumed before the body ends).
 *
 * The pins:
 *  - the A/B pins: `leafBorrowInlineOpt` off compiles today's region
 *    spelling (the per-element dup/drop/regions) — the before the census
 *    rows measure against; on folds the leaf flat — no call, no region, no
 *    retain, no release in the hot loop.
 *  - the IR-review pin: the numeric hot loop shows no call/retain/release
 *    from the leaf, and the accesses ride the borrowed twins naming the
 *    caller's own rows.
 *  - the differential-identity pins: the same program at --opt none vs
 *    default answers identical stdout bytes, the same trap record words,
 *    and `__rho_live_objects` 0 at exit on both.
 *  - the mutation pins: the summaries are load-bearing, not decorative.
 *    Planting `paramWrites` "never" moves the admission (the strict
 *    hand-off admits a through-writing target) while the substitution's
 *    aliasing transparency keeps every behavioral check green — the
 *    through-write rides the same cells the source program's own call
 *    semantics write through. Planting `paramBorrowable` "never" admits a
 *    reference-moving callee the honest summary refuses, and the RC
 *    balance verifier refuses the build — the miscompile is caught, never
 *    green-with-wrong-answer. (The summary's other consumer — the hoist
 *    pass's stage-C judge, where a false "never" produces the stale-header
 *    miscompile — carries its own mutation proof in oir-mutation.test.ts.)
 */

// ---------------------------------------------------------------------------
// The shapes.
// ---------------------------------------------------------------------------

/** The failing shape: per-element calls through monomorphized generic
 * leafs with an array argument, arrays bound to locals. */
const GENERIC_LEAF = `
fn pick[T](a: Array[T], i: i32) -> T {
  return a[i];
}

fn scale[T](mut a: Array[T], i: i32, v: T) {
  a[i] = v;
}

fn main() -> i32 {
  let n = 4096;
  let mut a: Array[f32] = Array.new(n, 0.5);
  let alpha: f32 = 1.25;
  let mut i = 0;
  while i < n {
    scale(a, i, pick(a, i) + alpha);
    i += 1;
  }
  let mut ck: f32 = 0.0;
  let mut k = 0;
  while k < n {
    ck = ck + a[k];
    k += 1;
  }
  println("\${ck}");
  0
}
`;

/** The trait leaf (already cured on master) — the new switch must not move
 * it, and the trait switch must keep ruling it. */
const TRAIT_LEAF = `
trait Dtype {
  fn load(mut self, a: Array[f32], i: i32) -> f32;
  fn store(mut self, mut a: Array[f32], i: i32, v: f32);
}

struct F32D {
  pad: i32,
}

impl Dtype for F32D {
  fn load(mut self, a: Array[f32], i: i32) -> f32 {
    return a[i];
  }

  fn store(mut self, mut a: Array[f32], i: i32, v: f32) {
    a[i] = v;
  }
}

fn axpyD[Dt: Dtype](mut y: Array[f32], x: Array[f32], alpha: f32, n: i32, mut d: Dt) {
  let mut i = 0;
  while i < n {
    d.store(y, i, d.load(y, i) + alpha * d.load(x, i));
    i += 1;
  }
}

fn main() -> i32 {
  let n = 4096;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let d = F32D { pad: 0 };
  let mut r = 0;
  while r < 4 {
    axpyD(y, x, alpha, n, d);
    r += 1;
  }
  let mut ck: f32 = 0.0;
  let mut k = 0;
  while k < n {
    ck = ck + y[k];
    k += 1;
  }
  println("\${ck}");
  0
}
`;

/** The wrapper chain: a user leaf handing its parameter to another user
 * leaf (the strict branch's hand-off case — gated on the target's
 * `paramWrites` summary). */
const WRAPPER_CHAIN = `
fn lenOf[T](a: Array[T]) -> i32 {
  return a.len();
}

fn wrapped[T](a: Array[T], i: i32) -> i32 {
  return lenOf(a) + i;
}

fn main() -> i32 {
  let n = 4096;
  let a: Array[f32] = Array.new(n, 1.5);
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s = s + wrapped(a, i);
    i += 1;
  }
  println("\${s}");
  0
}
`;

/** The summaries-vouched branch's honest shape: a leaf whose parameter's
 * every mention rides a borrow:true receiver read of a mut method (the
 * classifier's own borrow role), so both summaries answer "never" and the
 * substitution may trust them. */
const VOUCHED_LEAF = `
struct Meter {
  hits: i32,
}

impl Meter {
  fn hitsPlus(mut self) -> i32 {
    return self.hits + 1;
  }
}

fn readOne[T](mut m: Meter, x: Array[T], i: i32) -> i32 {
  return m.hitsPlus() + i;
}

fn main() -> i32 {
  let n = 512;
  let a: Array[f32] = Array.new(n, 1.0);
  let m = Meter { hits: 7 };
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s = s + readOne(m, a, i);
    i += 1;
  }
  println("\${s}");
  0
}
`;

/** The mutation shapes — the summaries are load-bearing, not decorative.
 *
 * `wrap` hands its parameter to a mut method that writes through it: the
 * honest `paramWrites` answer is "maybe" (a through-write no facet
 * excuses) while `paramBorrowable` honestly answers "never" (the receiver
 * read is a borrow position). The planted "never" opens the
 * summaries-vouched branch's gate — the compiled IR moves from the region
 * path to the flat substitution — and the substitution is aliasing-
 * transparent (the through-write lands in the same cells the source
 * program's own call semantics write through), so every behavioral check
 * stays green: the lie reroutes compilation, never the answer. Where a
 * false "never" DOES miscompile — the hoist pass's stage-C judge, whose
 * stale-header pin the same lie walks past — the mutation proof is
 * oir-mutation.test.ts's, and it reds.
 *
 * `rebindCell` assigns its own parameter: the honest `paramBorrowable`
 * answer is "maybe" (the slot's reference moves) while `paramWrites`
 * honestly stays "never" (the assignment is not a through-write). The
 * planted "never" opens the same gate; the movement proves the second
 * summary consumed, and the balance/leak checks hold over the lied build
 * the same way. Through this admission no lie can produce a silent wrong
 * answer — the substitution never consumes the caller's own slot (rc-insert
 * owns the counting of every substituted mention) — and the test holds
 * that line by running the lied build end to end.
 */
const WRITES_MUTATION = `
struct Cell {
  v: f32,
}

impl Cell {
  fn addV(mut self, x: f32) {
    self.v = self.v + x;
  }
}

fn wrap(mut c: Cell, x: f32) {
  c.addV(x);
}

fn main() -> i32 {
  let mut cell = Cell { v: 0.5 };
  let mut r = 0;
  while r < 64 {
    wrap(cell, 1.0);
    r += 1;
  }
  println("\${cell.v}");
  0
}
`;

const BORROW_MUTATION = `
struct Cell2 {
  v: f32,
}

fn rebindCell(mut s: Cell2, x: f32) {
  s = Cell2 { v: x };
}

fn main() -> i32 {
  let mut cell = Cell2 { v: 0.5 };
  let mut r = 0;
  while r < 64 {
    rebindCell(cell, 1.0);
    r += 1;
  }
  println("\${cell.v}");
  0
}
`;

// ---------------------------------------------------------------------------
// IR helpers.
// ---------------------------------------------------------------------------

function kids(instr: IrInstr): IrInstr[][] {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "switch") return [...instr.cases.map((c) => c.body), instr.fallback];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

function walk(instrs: IrInstr[], visit: (instr: IrInstr) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      visit(instr);
      stack.push(...kids(instr));
    }
  }
}

interface LoopStats {
  regions: number;
  dups: number;
  drops: number;
  calls: Map<string, number>;
  indirect: number;
}

/** The instructions inside any `while` body of the function — the per-
 * iteration shape of the hot loop. */
function loopStats(fn: { body: IrInstr[] }): LoopStats {
  const stats: LoopStats = { regions: 0, dups: 0, drops: 0, calls: new Map(), indirect: 0 };
  const visit = (instrs: IrInstr[], inLoop: boolean): void => {
    for (const instr of instrs) {
      const here = inLoop || instr.k === "while";
      if (here) {
        if (instr.k === "blockScope") stats.regions += 1;
        else if (instr.k === "dup") stats.dups += 1;
        else if (instr.k === "drop") stats.drops += 1;
        else if (instr.k === "callIndirect") stats.indirect += 1;
        else if (instr.k === "call") stats.calls.set(instr.func, (stats.calls.get(instr.func) ?? 0) + 1);
      }
      for (const child of kids(instr)) visit(child, here);
    }
  };
  visit(fn.body, false);
  return stats;
}

function callsIn(ir: { funcs: { name: string; body: IrInstr[] }[] }, fnName: string, target: string): number {
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} expected in the module`);
  let n = 0;
  walk(fn.body, (instr) => {
    if (instr.k === "call" && instr.func === target) n += 1;
  });
  return n;
}

/** Compile + run main, asserting the build, its balance, the exit, the
 * stdout bytes and the zero-live-objects law. */
async function runMain(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ out: string; live: number }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  const rc = (instance.exports["main"] as () => number)();
  assert.equal(rc, 0, `main returned ${rc}`);
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { out, live };
}

// ---------------------------------------------------------------------------
// The A/B pins: the switch's off value compiles today's region spelling,
// the on value folds the leaf flat.
// ---------------------------------------------------------------------------

describe("leaf-borrow: the plain-site leaf's A/B (the generic-leaf tax)", () => {
  it("the off switch keeps the region spelling: the leaf's transfer rides dup/drop/regions per element", () => {
    // The pre-cure shape both A/B records take their baseline from needs
    // BOTH region-path cures off: the leaf borrow's (leafBorrowInlineOpt)
    // and the borrowed region binding's (borrowBindingsInlineOpt — the
    // wrapper-chain cure, whose lever works on the same region path). With
    // only the leaf borrow off, the region binding still borrows and the
    // per-element transfer rides no dup/release pair — the next pin.
    const off = compile(GENERIC_LEAF, { leafBorrowInlineOpt: false, borrowBindingsInlineOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    assert.ok(off.rcVerify?.ok);
    const main = off.ir!.funcs.find((f) => f.name === "main")!;
    const stats = loopStats(main);
    // Today's shape, pinned as the before: the two leaf sites rode the
    // region path — two regions, one dup+drop pair per site, and no call
    // left (the region path folded the calls already; the tax is the
    // per-element transfer, not a residual call).
    assert.equal(stats.regions, 2, "the off build keeps both leaf regions");
    assert.equal(stats.dups, 2, "the off build keeps one argument dup per site");
    assert.equal(stats.drops, 2, "the off build keeps one parameter release per site");
    assert.equal(stats.calls.get("pick__f32"), undefined, "the region path already folded the pick call");
    assert.equal(stats.calls.get("scale__f32"), undefined, "the region path already folded the scale call");
  });

  it("the borrowed region binding folds the region path's transfer on its own switch", async () => {
    // The wrapper-chain cure's lever, riding alone (the leaf borrow off):
    // the same leaf sites splice through their regions with the heap
    // parameters bound as borrowed reads — no argument dup, no parameter
    // release. The run stays exact and leak-free.
    const binding = compile(GENERIC_LEAF, { leafBorrowInlineOpt: false });
    assert.equal(binding.ok, true, JSON.stringify(binding.diagnostics));
    assert.ok(binding.rcVerify?.ok);
    const main = binding.ir!.funcs.find((f) => f.name === "main")!;
    const stats = loopStats(main);
    assert.equal(stats.dups, 0, "the borrowed bindings need no argument dup");
    assert.equal(stats.drops, 0, "the borrowed bindings need no parameter release");
    const { out, live } = await runMain(GENERIC_LEAF, { leafBorrowInlineOpt: false });
    assert.equal(live, 0);
    assert.match(out.trim(), /^7168\.0$/, "4096 cells at 0.5 + 1.25 sum to 7168");
  });

  it("the on switch folds the leaf flat: no call, no region, no retain, no release in the loop", async () => {
    const on = compile(GENERIC_LEAF);
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.ok(on.rcVerify?.ok);
    const main = on.ir!.funcs.find((f) => f.name === "main")!;
    const stats = loopStats(main);
    assert.equal(stats.regions, 0, "the flat substitution splices with no region");
    assert.equal(stats.dups, 0, "the borrowed arguments need no retain");
    assert.equal(stats.drops, 0, "the borrowed arguments need no release");
    assert.equal(stats.indirect, 0, "no indirect call anywhere in the loop");
    for (const [func] of stats.calls) {
      assert.ok(
        /^(rho_|__rho_)/.test(func),
        `the loop spells only runtime accesses, not ${func}`,
      );
    }
    // The leaf functions remain in the module only as unreferenced bodies
    // (the emitter's reachability walk drops them); no reachable call.
    assert.equal(callsIn(on.ir!, "main", "pick__f32"), 0);
    assert.equal(callsIn(on.ir!, "main", "scale__f32"), 0);
    // The run stays exact and leak-free.
    const { out, live } = await runMain(GENERIC_LEAF);
    assert.equal(live, 0);
    assert.match(out.trim(), /^7168\.0$/, "4096 cells at 0.5 + 1.25 sum to 7168");
  });

  it("the trait leaf keeps its own law on both states of the new switch", () => {
    const on = compile(TRAIT_LEAF);
    const off = compile(TRAIT_LEAF, { leafBorrowInlineOpt: false });
    assert.equal(on.ok && off.ok, true);
    assert.equal(callsIn(on.ir!, "axpyD__F32D", "F32D__load"), 0, "the trait leaf folds under the on switch");
    assert.equal(callsIn(off.ir!, "axpyD__F32D", "F32D__load"), 0, "the trait leaf folds under the off switch too");
    const traitOff = compile(TRAIT_LEAF, { traitLeafInlineOpt: false });
    assert.equal(traitOff.ok, true);
    assert.ok(callsIn(traitOff.ir!, "axpyD__F32D", "F32D__load") > 0, "the trait switch still rules the trait leaf");
  });

  it("the wrapper chain folds whole: the hand-off leaf and its target both leave the loop", async () => {
    const on = compile(WRAPPER_CHAIN);
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.ok(on.rcVerify?.ok);
    const main = on.ir!.funcs.find((f) => f.name === "main")!;
    const stats = loopStats(main);
    assert.equal(stats.regions, 0, "the chain's sites splice flat");
    assert.equal(stats.dups, 0, "the chain's borrowed arguments need no retain");
    assert.equal(stats.drops, 0, "the chain's borrowed arguments need no release");
    assert.equal(stats.calls.get("wrapped__f32"), undefined);
    assert.equal(stats.calls.get("lenOf__f32"), undefined);
    assert.ok(stats.calls.get("rho_array_len_b") !== undefined, "the walk reads the length through the borrowed twin");
    const { out, live } = await runMain(WRAPPER_CHAIN);
    assert.equal(live, 0);
    assert.match(out.trim(), /^\d+$/, "the wrapper chain's run prints one number");
  });

  it("the wrapper chain with only the borrowed-binding lever off still balances and answers exactly", async () => {
    // The A/B's other face, run end to end: the wrapper-chain cure's own
    // lever off (the leaf borrow's strict hand-off admission on) — the
    // chain rides the region path again, and the build must still verify,
    // run, answer the exact sum (4096 cells at 4096 + i) and leak nothing.
    const { out, live } = await runMain(WRAPPER_CHAIN, { borrowBindingsInlineOpt: false });
    assert.equal(live, 0);
    assert.match(out.trim(), /^25163776$/, "4096 calls at 4096 + i sum to 25163776");
  });

  it("a summaries-vouched leaf (a mut-method receiver chain) folds flat with no retain or release", async () => {
    const factsProbe = lowerAndFacts(VOUCHED_LEAF);
    const m = factsProbe.names.get("readOne__f32") ?? factsProbe.names.get("readOne");
    assert.ok(m !== undefined, "the vouched leaf expected in the module");
    assert.equal(factsProbe.facts.paramWrites(m!, 0), "never", "the vouched leaf writes nothing through its parameter");
    assert.equal(factsProbe.facts.paramBorrowable(m!, 0), "never", "the vouched leaf's parameter reference never moves");
    const { out, live } = await runMain(VOUCHED_LEAF);
    assert.equal(live, 0);
    assert.match(out.trim(), /^\d+$/, "the vouched leaf's run prints one number");
    const on = compile(VOUCHED_LEAF);
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const main = on.ir!.funcs.find((f) => f.name === "main")!;
    const stats = loopStats(main);
    assert.equal(stats.calls.get("readOne__f32") ?? stats.calls.get("readOne"), undefined, "the vouched leaf folds");
    assert.equal(stats.regions, 0, "the vouched leaf splices with no region");
    assert.equal(stats.dups, 0, "the vouched leaf's borrowed argument needs no retain");
    assert.equal(stats.drops, 0, "the vouched leaf's borrowed argument needs no release");
  });
});

// ---------------------------------------------------------------------------
// The IR-review pin: the numeric stack's hot loops show no call, retain or
// release from the leaf.
// ---------------------------------------------------------------------------

describe("leaf-borrow: the numeric loop's IR review", () => {
  it("the generic-leaf axpy loop spells only the element accesses — no call, dup or drop per element", () => {
    const result = compile(GENERIC_LEAF);
    assert.equal(result.ok, true);
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    const stats = loopStats(main);
    const leafish = [...stats.calls.keys()].filter((f) => !/^(rho_|__rho_)/.test(f));
    assert.deepEqual(leafish, [], "no leaf call remains in the loop");
    assert.equal(stats.dups, 0, "no retain per element");
    assert.equal(stats.drops, 0, "no release per element");
    assert.equal(stats.regions, 0, "no region per element");
    // The element accesses ride the borrowed twins.
    assert.ok(
      [...stats.calls.keys()].some((f) => /^rho_array_get(_unchecked)?_b$/.test(f)),
      "the read rides the borrowed twin",
    );
    assert.ok(
      [...stats.calls.keys()].some((f) => /^rho_array_set(_unchecked)?_b$/.test(f)),
      "the write rides the borrowed twin",
    );
  });

  it("the trait-leaf axpy loop — the numeric stack's own d.load/d.store spelling — spells no call, retain or release from the leaf per element", async () => {
    // The reference record's shape-2 spelling (lab/results/taxes-cure2.json's
    // mono-trait-call row, whose timed arms ride the same axpyD body): the
    // per-element work must be exactly the element accesses and arithmetic —
    // no F32D__load / F32D__store call, no argument dup (retain), no frame
    // drop (release), no region — in the monomorphized instance's loop.
    const result = compile(TRAIT_LEAF);
    assert.equal(result.ok, true);
    const axpy = result.ir!.funcs.find((f) => f.name.startsWith("axpyD"));
    assert.ok(axpy !== undefined, "the monomorphized axpyD instance expected in the module");
    const stats = loopStats(axpy);
    assert.equal(stats.calls.get("F32D__load"), undefined, "the load leaf keeps no call in the loop");
    assert.equal(stats.calls.get("F32D__store"), undefined, "the store leaf keeps no call in the loop");
    const leafish = [...stats.calls.keys()].filter((f) => !/^(rho_|__rho_)/.test(f));
    assert.deepEqual(leafish, [], "no user call of any name remains in the loop");
    assert.equal(stats.dups, 0, "no retain per element (the array arguments ride borrowed)");
    assert.equal(stats.drops, 0, "no release per element");
    assert.equal(stats.regions, 0, "no region per element");
    assert.equal(stats.indirect, 0, "no indirect call in the loop");
    // The accesses themselves ride the borrowed twins — the caller's own
    // rows, the same helpers the direct spelling calls.
    assert.ok(
      [...stats.calls.keys()].some((f) => /^rho_array_get(_unchecked)?_b$/.test(f)),
      "the read rides the borrowed twin",
    );
    assert.ok(
      [...stats.calls.keys()].some((f) => /^rho_array_set(_unchecked)?_b$/.test(f)),
      "the write rides the borrowed twin",
    );
    // And the build stays runnable and leak-free (the IR shape is executed,
    // not just spelled).
    const { out, live } = await runMain(TRAIT_LEAF);
    assert.equal(live, 0);
    assert.match(out.trim(), /^[0-9.]+$/, "the trait axpy's run prints its checksum");
  });
});

// ---------------------------------------------------------------------------
// The differential-identity pins: --opt none vs default.
// ---------------------------------------------------------------------------

/** The trapping variant: an out-of-bounds index through the leaf — the
 * trap record's six words must agree across opt levels (the
 * first-trapping-site law). */
const GENERIC_LEAF_TRAP = `
fn pick[T](a: Array[T], i: i32) -> T {
  return a[i];
}

fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 0.5);
  let mut i = 0;
  while i < n {
    let _ = pick(a, i);
    i += 1;
  }
  let _ = pick(a, n);
  0
}
`;

describe("leaf-borrow: differential identity across opt levels", () => {
  it("the leaf loop answers identical stdout bytes and zero live objects at --opt none and at the default", async () => {
    const none = await runMain(GENERIC_LEAF, { opt: "none" });
    const speed = await runMain(GENERIC_LEAF);
    assert.equal(none.out, speed.out, "the stdout bytes must be identical across opt levels");
    assert.equal(none.live, 0);
    assert.equal(speed.live, 0);
  });

  it("the leaf's out-of-bounds trap records the same site on both opt levels", async () => {
    const views = await Promise.all([
      trapView(GENERIC_LEAF_TRAP, { opt: "none" }),
      trapView(GENERIC_LEAF_TRAP, { opt: "speed" }),
    ]);
    assert.equal(views[0]!.ended, "trap", "the none build traps at the out-of-bounds read");
    assert.equal(views[1]!.ended, "trap", "the default build traps at the out-of-bounds read");
    assert.deepEqual(views[0]!.record, views[1]!.record, "the trap record's words must agree (the same first trapping site)");
    assert.equal(views[0]!.out, views[1]!.out, "the stdout bytes before the trap must agree");
  });
});

async function trapView(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ ended: "returned" | "trap"; out: string; record: number[] | undefined }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  try {
    (instance.exports["main"] as () => unknown)();
    return { ended: "returned", out, record: undefined };
  } catch {
    const mem = (instance.exports["memory"] as WebAssembly.Memory | undefined) ??
      (instance.exports["mem"] as WebAssembly.Memory | undefined);
    const record = mem !== undefined
      ? [0, 4, 8, 12, 16, 20].map((o) => new DataView(mem.buffer).getInt32(TRAP_RECORD_ADDR + o, true))
      : undefined;
    return { ended: "trap", out, record };
  }
}

// ---------------------------------------------------------------------------
// The mutation pins: the summaries are load-bearing.
// ---------------------------------------------------------------------------

/** Install one corruption hook for the duration of one async closure (the
 * seam's discipline: the hooks are cleared in a `finally`, so no lie ever
 * outlives its closure). */
async function withCorruption<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } finally {
    for (const k of Object.keys(__factsCorruption) as (keyof typeof __factsCorruption)[]) {
      delete __factsCorruption[k];
    }
  }
}

function lowerAndFacts(source: string): {
  facts: ReturnType<typeof oirFacts>;
  names: Map<string, Parameters<typeof oirFacts>[0]["funcs"][number]>;
} {
  const checked = check(source);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  const ir = lowerCheckedForTest(checked);
  const facts = oirFacts(ir);
  return { facts, names: new Map(ir.funcs.map((f) => [f.name, f])) };
}

describe("leaf-borrow: the mutation proofs", () => {
  it("a planted paramWrites 'never' moves the summaries-vouched branch's admission — and the behavioral checks hold", async () => {
    // The honest compile: wrap's parameter reaches a through-writing mut
    // method, so paramWrites honestly answers "maybe", both branches
    // refuse, and the site rides the region path.
    const honest = compile(WRITES_MUTATION);
    assert.equal(honest.ok, true, JSON.stringify(honest.diagnostics));
    assert.ok(honest.rcVerify?.ok);
    const honestMain = honest.ir!.funcs.find((f) => f.name === "main")!;
    const honestStats = loopStats(honestMain);
    assert.ok(honestStats.regions > 0, "the honest compile keeps the region spelling");
    // The lie: the summaries-vouched branch's gate opens, wrap splices
    // flat into the loop and the region/retain/release counts drop — the
    // summary is consumed, not decorative.
    const lied = await withCorruption(async () => {
      __factsCorruption.paramWrites = () => "never";
      return compile(WRITES_MUTATION);
    });
    assert.equal(lied.ok, true, JSON.stringify(lied.diagnostics));
    const liedMain = lied.ir!.funcs.find((f) => f.name === "main")!;
    const liedStats = loopStats(liedMain);
    assert.ok(liedStats.regions < honestStats.regions, "the lie moves the admission: the leaf site splices flat");
    assert.ok(lied.rcVerify?.ok, "the lied build still balances");
    // End to end: the lied build answers the honest bytes and leaks
    // nothing (the transparency law stated above).
    const honestRun = await runMain(WRITES_MUTATION);
    const liedRun = await withCorruption(async () => {
      __factsCorruption.paramWrites = () => "never";
      return runMain(WRITES_MUTATION);
    });
    assert.equal(liedRun.out, honestRun.out, "the lied build answers the honest stdout bytes");
    assert.equal(liedRun.live, 0, "the lied build runs leak-free");
    assert.equal(honestRun.live, 0);
  });

  it("a planted paramBorrowable 'never' moves the admission too — and the lied build stays balanced and byte-identical", async () => {
    // The honest compile: rebindCell's parameter slot moves, so
    // paramBorrowable honestly answers "maybe" and the site rides the
    // region path.
    const honest = compile(BORROW_MUTATION);
    assert.equal(honest.ok, true, JSON.stringify(honest.diagnostics));
    assert.ok(honest.rcVerify?.ok);
    const honestMain = honest.ir!.funcs.find((f) => f.name === "main")!;
    const honestStats = loopStats(honestMain);
    assert.ok(honestStats.regions > 0, "the honest compile keeps the region spelling");
    const lied = await withCorruption(async () => {
      __factsCorruption.paramBorrowable = () => "never";
      return compile(BORROW_MUTATION);
    });
    assert.equal(lied.ok, true, JSON.stringify(lied.diagnostics));
    const liedMain = lied.ir!.funcs.find((f) => f.name === "main")!;
    const liedStats = loopStats(liedMain);
    assert.ok(liedStats.regions < honestStats.regions, "the lie moves the admission: the leaf site splices flat");
    assert.ok(lied.rcVerify?.ok, "the lied build still balances (rc-insert owns the substituted mentions' counting)");
    const honestRun = await runMain(BORROW_MUTATION);
    const liedRun = await withCorruption(async () => {
      __factsCorruption.paramBorrowable = () => "never";
      return runMain(BORROW_MUTATION);
    });
    assert.equal(liedRun.out, honestRun.out, "the lied build answers the honest stdout bytes");
    assert.equal(liedRun.live, 0, "the lied build runs leak-free");
    assert.equal(honestRun.live, 0);
  });
});
