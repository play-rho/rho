import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_RECORD_ADDR } from "../src/index.js";
import { oirFacts, __factsCorruption } from "../src/oir/facts.js";
import type { FactsInterval } from "../src/oir/facts.js";
import type { IrFunc, IrInstr } from "../src/ir.js";

/**
 * The optimizer ADR's migration step 3 (spec/internals/optimization-ir.md,
 * decision 4): bounds and range elision over the structured-SSA form,
 * registered as the `oir-bounds` descriptor behind the internal
 * the pipeline's one bounds step. These tests pin the pass's proofs through
 * the real pipeline — the counting window's renames, the one-time loop
 * prelude (the per-element tax leaves) with the EXACT first-trapping-site law
 * (the trap record's own words under both engines), the slice check-group
 * deletion, the fixed arrays' static lengths — and the mutation tests:
 * a wrong range fact and a wrong alias assumption planted through the
 * facts layer's test-only corruption seam must be OBSERVABLE at the gates
 * this pass feeds, never green-with-wrong-answer.
 */

/** One call name's count across a function's structured walk: the exact
 * name or its borrowed twin (rc-insert appends `_b` to the elided sites it
 * borrows, so the final IR carries `rho_array_get_unchecked_b`). */
function countCalls(fn: IrFunc, name: string): number {
  let n = 0;
  const walk = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (instr.k === "call" && (instr.func === name || instr.func === `${name}_b`)) n++;
      if (instr.k === "if") {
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
  return n;
}

function countAll(module: { funcs: IrFunc[] }, name: string): number {
  let n = 0;
  for (const f of module.funcs) n += countCalls(f, name);
  return n;
}

/** The call names spelled inside any `while` body of the function — the
 * per-iteration shape the hot loop executes (the prelude's own guard sits
 * OUTSIDE these bodies; the loop header's spelling counts as in-loop). */
function loopBodyCalls(fn: IrFunc): string[] {
  const names: string[] = [];
  const walk = (list: IrInstr[], inLoop: boolean): void => {
    for (const instr of list) {
      const here = inLoop || instr.k === "while";
      if (here && instr.k === "call") names.push(instr.func);
      if (instr.k === "if") {
        walk(instr.then, here);
        walk(instr.else, here);
      } else if (instr.k === "while") {
        walk(instr.condInstrs, here);
        walk(instr.body, here);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body, here);
        walk(instr.fallback, here);
      } else if (instr.k === "blockScope") {
        walk(instr.body, here);
      }
    }
  };
  walk(fn.body, false);
  return names;
}

/** Run one compiled module in-process and answer its stdout, exit status,
 * leak count and — after a trap — the trap record's six words. */
async function runModule(wasm: Uint8Array): Promise<{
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

const COUNTING = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    sum += a.get(i);
    i += 1;
  }
  print(sum);
  0
}`;

/** The parameter-bound tax: the loop's bound is a parameter, not a
 * length — the prelude proves the window once and the per-element
 * checks rename. */
const PARAM_BOUND = `fn sumTo(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    a.set(i, i * 2);
    i += 1;
  }
  print(sumTo(a, 64));
  print(sumTo(a, 10));
  0
}`;

/** The equivalent range the loop tree states: the induction's seed is a
 * positive constant (`for i in s..n`). The prelude's chain names
 * `max(s, len)` as the first out-of-range index; the accesses rename
 * under it. The `len` parameter of the builder places the breach cases:
 * seed 2 over len 1 traps at the seed itself; over len 4 at the length. */
const LEN_WALK = `fn lenWalk(a: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 3);
  print(lenWalk(a));
  0
}`;

const SEED_FILL = (len: number, n: number): string => `fn fill(mut y: Array[i32], n: i32) -> i32 {
  for i in 2..n {
    y[i] = i * 2;
  }
  y.get(0)
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${len}, 0);
  println("before");
  print(fill(a, ${n}));
  println("after");
  0
}`;

/** The seeded while spelling: the same equivalent range the tree states,
 * written by hand. */
const SEED_WHILE = (len: number, n: number): string => `fn sumFrom(y: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 2;
  while i < n {
    s += y.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${len}, 1);
  println("before");
  print(sumFrom(a, ${n}));
  println("after");
  0
}`;

/** The seeded inclusive range: `2..=n` runs iteration `n`, where the
 * inclusive bound's own compare (`le`) decides. */
const SEED_INCLUSIVE = (len: number, n: number): string => `fn fill(mut y: Array[i32], n: i32) -> i32 {
  for i in 2..=n {
    y[i] = i * 2;
  }
  y.get(0)
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${len}, 0);
  println("before");
  print(fill(a, ${n}));
  println("after");
  0
}`;

/** Two receivers over a seeded range: the checked spelling's first trap
 * orders the receivers' `max(seed, len)` values — a decision tree the
 * prelude does not spell, so the whole loop keeps its checks. */
const SEED_TWO_RECV = `fn kernel(mut y: Array[f32], x: Array[f32], a: f32, n: i32) {
  let mut i = 2;
  while i < n {
    y[i] = y[i] + a * x[i];
    i += 1;
  }
}

fn main() -> i32 {
  let mut y: Array[f32] = Array.new(8, 1.0);
  let x: Array[f32] = Array.new(8, 2.0);
  kernel(y, x, 0.5, 8);
  print(y.get(2));
  0
}`;

/** The bound written inside the body: the condition's operand re-executes
 * per iteration, so no pre-entry snapshot proves it — checks stay. */
const BODY_BOUND = `fn shrinkBound(mut a: Array[i32], mut n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i);
    n -= 1;
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 1);
  print(shrinkBound(a, 4));
  0
}`;

/** A non-monotone induction: the latch's step depends on a body
 * condition (two different hand-offs), so no single range states the
 * walk — checks stay. */
const COND_STEP = `fn wobble(mut a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i);
    if s > 1000 { i += 2; } else { i += 1; }
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 1);
  print(wobble(a, 4));
  0
}`;

/** A negative seed: the checked spelling's first access traps on the
 * negative index itself, a record the length-vs-bound chain cannot
 * name — checks stay. */
const NEG_SEED = `fn walk(mut a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = -2;
  while i < n {
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 1);
  print(walk(a, 4));
  0
}`;

/** An alias handed to a shrinking callee inside a parameter-bounded
 * loop: the prelude's length read must still hold at every access, and
 * the callee's summary refuses — checks stay, the loop traps past the
 * shrunk length exactly where the checked spelling traps. */
const ALIAS_SEED = `fn shrink(mut b: Array[i32]) {
  b.pop();
}

fn walk(a: Array[i32], alias: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    shrink(alias);
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 7);
  print(walk(a, a, 8));
  0
}`;

/** The prelude's exact-trap witness: the second call over-runs the array
 * (n = 9 over len = 4) — the checked spelling runs iterations 0..3
 * (their prints are the observable) and traps at the first out-of-range
 * access; the prelude spelling must trap at entry with the SAME record. */
const PARAM_TRAP = `fn sumTo(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 0);
  println("before");
  print(sumTo(a, 3));
  println("mid");
  let r = sumTo(a, 9);
  print(r);
  println("after");
  0
}`;

/** Two receivers: the kernel shape (`y.set(i, y.get(i) + a * x.get(i))`).
 * Both lengths fail the bound: the checked spelling's first trap is at
 * the body-first access of the smaller length — equal lengths break the
 * tie to the body-first access — and the prelude's decision chain must
 * spell exactly that record. */
const KERNEL_TRAP = `fn kernel(mut y: Array[f32], x: Array[f32], a: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y.set(i, y.get(i) + a * x.get(i));
    i += 1;
  }
}

fn main() -> i32 {
  let mut y: Array[f32] = Array.new(8, 1.0);
  let x: Array[f32] = Array.new(8, 2.0);
  kernel(y, x, 0.5, 8);
  print(y.get(0));
  print(y.get(7));
  kernel(y, x, 0.5, 20);
  println("unreachable");
  0
}`;

/** The keep-check shape: a site the step has redefined the carrier before
 * reads `i + 1` — the composed high end reaches the length, so the check
 * stays (the pre-step gate's substrate spelling): the loop's last
 * iteration reads `a[n]` and the checked spelling must still trap there,
 * record for record. */
const POST_STEP = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  let n = a.len();
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    i += 1;
    sum += a.get(i);
  }
  print(sum);
  0
}`;

/** The strided walk: the index composes the loop's induction by 2, so the
 * composed high end reaches past the receiver's length (`2*n - 2 >= n`
 * from two elements on) — the whole-window gate refuses it and the check
 * stays, exactly the stride class the contiguity fact's own corruption
 * seam pins at the facts layer (oir-facts.test.ts). */
const STRIDED = `fn sumStrided(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i * 2);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    a.set(i, i);
    i += 1;
  }
  print(sumStrided(a, 16));
  print(sumStrided(a, 32));
  print(sumStrided(a, 33));
  0
}`;

/** The slice view's check group: the elision deletes the inline check run
 * (the compare chain plus the trap branch) the lowerer spells per access. */
const SLICE_WALK = `fn sliceSum(s: Slice[i32]) -> i32 {
  let mut sum = 0;
  let mut i = 0;
  let n = s.len();
  while i < n {
    sum += s[i];
    i += 1;
  }
  sum
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(12, 0);
  let mut i = 0;
  while i < 12 {
    a.set(i, i + 1);
    i += 1;
  }
  let view = a[2..8];
  print(sliceSum(view));
  print(view[2]);
  0
}`;

/** The fixed array's static length: the `rho_fix_*_safe` helper's length
 * is a constant argument, and the proven window drops `_safe`. */
const FIXED_WALK = `fn main() -> i32 {
  let a: [i32; 6] = [10, 20, 30, 40, 50, 60];
  let mut sum = 0;
  let mut i = 0;
  while i < 6 {
    sum += a[i];
    i += 1;
  }
  print(sum);
  0
}`;

/** The wrong-alias witness: the loop body hands an alias of the receiver
 * to a callee that SHRINKS the array while the bound is the length
 * snapshot taken before the loop. The true summaries refuse the window
 * (the callee may write the length through its parameter), the checks
 * stay, and the loop traps when the read passes the shrunk length; a
 * planted "no alias" flows through the stability walk, the checks rename,
 * and the compiled module runs on reading past the shrunk length — the
 * fact is load-bearing and the miscompile visible. */
const ALIAS_GROW = `fn shrink(mut b: Array[i32]) {
  b.pop();
}

fn walk(a: Array[i32], alias: Array[i32]) -> i32 {
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    shrink(alias);
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 7);
  let r = walk(a, a);
  print(r);
  0
}`;

/** A facts interval narrowed past truth: the low end claims the value is
 * at least 50 when the gate's exact proof opens at 0. A sound facts layer
 * can never answer this, so the seed cross-check must refuse every
 * rename — the planted fact is observable at the gate. */
const NARROW_LIE = (): FactsInterval => ({
  lo: { atoms: new Map(), const: 50 },
  hi: { atoms: new Map(), const: 100 },
});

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

describe("oir-bounds: the window proofs through the real pipeline", () => {
  it("the counting loop's checks rename to the unchecked twins under the oir engine", async () => {
    const clean = compile(COUNTING, { opt: "size" });
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    const oir = compile(COUNTING, { opt: "size" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const main = oir.ir!.funcs.find((f) => f.name === "main")!;
    assert.equal(countCalls(main, "rho_array_get_unchecked"), 1, "the get renamed");
    assert.equal(countCalls(main, "rho_array_get"), 0, "no checked site stays in the loop");
    // Both engines answer identically.
    const a = await runModule(clean.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(a.status, b.status);
    assert.equal(b.live, 0);
  });

  it("the parameter-bounded loop gains the one-time prelude and renames (the per-element tax leaves)", async () => {
    const oir = compile(PARAM_BOUND, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const module = oir.ir!;
    assert.ok(countAll(module, "__rho_trap") >= 1, "the prelude's guard trap is spelled");
    assert.ok(countAll(module, "rho_array_get_unchecked") >= 1, "the bounded accesses renamed");
    // The IR review's third row (the abstraction-taxes acceptance): the
    // prelude is ONE-TIME and the per-element checks are gone. The guard
    // trap sits outside the consumer loop's body — spelled once, never per
    // element — and the loop's own calls are only the renamed (unchecked)
    // twin and runtime helpers: no checked rho_array_get rides any
    // iteration.
    const sumTo = module.funcs.find((f) => f.name.startsWith("sumTo"));
    assert.ok(sumTo !== undefined, "the parameter-bounded walker expected in the module");
    const inLoop = loopBodyCalls(sumTo);
    assert.ok(
      inLoop.every((n) => /^(rho_|__rho_)/.test(n)),
      `the loop spells only runtime accesses, not ${JSON.stringify(inLoop)}`,
    );
    assert.equal(
      inLoop.filter((n) => n === "rho_array_get" || n === "rho_array_get_b").length,
      0,
      "no checked element read remains inside the loop",
    );
    assert.ok(
      inLoop.some((n) => n.startsWith("rho_array_get_unchecked")),
      "the loop's reads are the renamed unchecked twin",
    );
    assert.equal(
      countCalls(sumTo, "__rho_trap"),
      1,
      "the walker spells exactly one guard trap — the prelude's — never one per element",
    );
    // The in-range runs agree with the checked oracle: one pipeline
    // builds both sides, so the oracle is the `opt: "none"` twin
    // — no pass runs there and every access keeps its checked helper.
    const oracle = compile(PARAM_BOUND, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(a.status, b.status);
    assert.equal(b.live, 0);
  });

  it("the prelude's A/B lever off keeps the per-element checks and answers the cured build exactly", async () => {
    // The lever's off spelling (ProjectOptions.boundsPreludeOpt) is the
    // param-bound tax record's checked side: the same compiler, the chain
    // refused, every prelude-riding proof refused — the loop's reads stay
    // the checked helpers and nothing splices. The length-tie proofs that
    // do not ride the chain are untouched (the length-bounded control
    // still renames), and the in-range stdout is byte-identical.
    const off = compile(PARAM_BOUND, { opt: "speed", boundsPreludeOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const walker = off.ir!.funcs.find((f) => f.name.startsWith("sumTo"))!;
    assert.equal(
      countCalls(walker, "rho_array_get_unchecked"),
      0,
      "the lever off: no access renamed under the refused prelude",
    );
    assert.ok(countCalls(walker, "rho_array_get") >= 1, "the checked read stays in the loop");
    assert.equal(countCalls(walker, "__rho_trap"), 0, "no prelude trap is spelled");
    // The length-bounded control keeps its own route-A elision: the lever
    // gates only the prelude route, never the window proof a length tie
    // makes.
    const control = compile(LEN_WALK, { opt: "speed", boundsPreludeOpt: false });
    assert.equal(control.ok, true, JSON.stringify(control.diagnostics));
    const controlFn = control.ir!.funcs.find((f) => f.name.startsWith("lenWalk"))!;
    assert.ok(
      countCalls(controlFn, "rho_array_get_unchecked") >= 1,
      "the length-tied control loop still renames with the lever off",
    );
    const cured = compile(PARAM_BOUND, { opt: "speed" });
    assert.equal(cured.ok, true);
    const a = await runModule(off.wasm!);
    const b = await runModule(cured.wasm!);
    assert.equal(a.out, b.out, "the checked and cured sides print the same bytes");
    assert.equal(a.status, b.status);
    assert.equal(b.live, 0);
  });

  it("the prelude's trap preserves the exact first-trapping-site law: same stdout, same record words", async () => {
    const oracle = compile(PARAM_TRAP, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(PARAM_TRAP, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.equal(a.out, b.out, "the pre-trap stdout agrees bit for bit");
    assert.deepEqual(b.record, a.record, "the trap record's words agree (kind, index, length, offset, msg)");
    assert.equal(a.record![0], 1, "the kind word is the dense-index trap");
    assert.equal(a.record![1], a.record![2], "the first out-of-range index equals the length (bare counter from 0)");
  });

  it("the two-receiver prelude reproduces the checked spelling's first trap (the min-length decision)", async () => {
    const oracle = compile(KERNEL_TRAP, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(KERNEL_TRAP, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.equal(a.out, b.out);
    assert.deepEqual(b.record, a.record);
  });

  it("a site the step redefined the carrier before keeps its check (the pre-step law's substrate spelling)", async () => {
    const oir = compile(POST_STEP, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const oracle = compile(POST_STEP, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(a.ended, b.ended);
    assert.ok(countCalls(oir.ir!.funcs.find((f) => f.name === "main")!, "rho_array_get_unchecked") === 0, "the post-step site keeps its check");
    assert.deepEqual(b.record, a.record, "the kept check's trap agrees record for record");
  });

  it("a strided walk keeps its checks: the composed stride reaches past the length, so the window gate refuses", async () => {
    const oir = compile(STRIDED, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    assert.equal(
      countAll(oir.ir!, "rho_array_get_unchecked"),
      0,
      "the strided access keeps its checked read everywhere: no whole-window rename past a stride the length cannot bound",
    );
    assert.ok(
      countAll(oir.ir!, "rho_array_get") >= 1,
      "the checked get stays spelled (the walk still bounds-checks every access)",
    );
    // No prelude in the walk itself: the bound is a parameter AND the
    // index strides, so route B's qualifying body refuses — the walk
    // spells no trap of its own, its check stays the runtime call's.
    const sumStrided = oir.ir!.funcs.find((f) => f.name === "sumStrided")!;
    assert.equal(countCalls(sumStrided, "__rho_trap"), 0, "no prelude trap is spelled in the strided walk");
    // In range the walk answers the checked oracle's sums; out of range it
    // traps where the oracle traps, with the same record.
    const oracle = compile(STRIDED, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out, "the kept checks answer the oracle's sums");
    assert.equal(a.ended, b.ended);
    assert.deepEqual(b.record, a.record, "the trap record agrees word for word");
  });

  it("the slice view's inline check group deletes and the walk answers identically", async () => {
    const oracle = compile(SLICE_WALK, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(SLICE_WALK, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });

  it("the fixed array's static length drops the _safe helper and answers identically", async () => {
    const oir = compile(FIXED_WALK, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const module = oir.ir!;
    const all = JSON.stringify(
      ((): string[] => {
        const names: string[] = [];
        const walk = (list: IrInstr[]): void => {
          for (const instr of list) {
            if (instr.k === "call") names.push(instr.func);
            if (instr.k === "if") {
              walk(instr.then);
              walk(instr.else);
            } else if (instr.k === "while") {
              walk(instr.condInstrs);
              walk(instr.body);
            } else if (instr.k === "switch") {
              for (const c of instr.cases) walk(c.body);
              walk(instr.fallback);
            } else if (instr.k === "blockScope") walk(instr.body);
          }
        };
        for (const f of module.funcs) walk(f.body);
        return names;
      })(),
    );
    assert.ok(!all.includes("_safe"), "the checked fixed-array helper is gone");
    const oracle = compile(FIXED_WALK, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });

  it("a loop that can break out keeps its checks (no prelude over an early exit)", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(8, 0);
  let mut sum = 0;
  let mut i = 0;
  while i < 100 {
    if i == 3 { break; }
    sum += a.get(i);
    i += 1;
  }
  print(sum);
  0
}`;
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const main = oir.ir!.funcs.find((f) => f.name === "main")!;
    // The bound is a constant and the break refuses the prelude; the get's
    // index is the bare counter but the loop's proof needs the guard —
    // either way the site stays checked and the run is exact.
    const oracle = compile(src, { opt: "none" });
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });
});

describe("oir-bounds: the equivalent-range prelude (the loop tree's stated seed)", () => {
  it("a nonzero constant seed gains the prelude and renames, both spellings (the equivalent-range law)", async () => {
    // The for-range sugar and the hand-written while — the same stated
    // range `2..n`: the seeded chain spells once before the loop and the
    // bare-counter accesses rename. The checked twin at `opt: "none"` is
    // the IR the cure removes: the same access spelled checked there.
    for (const [name, src, fnName, helper] of [
      ["for-range", SEED_FILL(16, 16), "fill", "rho_array_set_unchecked"],
      ["while", SEED_WHILE(16, 16), "sumFrom", "rho_array_get_unchecked"],
    ] as const) {
      const none = compile(src, { opt: "none" });
      assert.equal(none.ok, true, JSON.stringify(none.diagnostics));
      const noneFn = none.ir!.funcs.find((f) => f.name === fnName)!;
      assert.equal(countCalls(noneFn, helper.replace("_unchecked", "")), 1, `${name}: the checked helper at opt none (checks present)`);
      assert.equal(countCalls(noneFn, helper), 0, `${name}: nothing elided at opt none`);

      const speed = compile(src, { opt: "speed" });
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const fn = speed.ir!.funcs.find((f) => f.name === fnName)!;
      assert.equal(countCalls(fn, helper), 1, `${name}: the access renamed (checks elided)`);
      assert.equal(countCalls(fn, helper.replace("_unchecked", "")), 0, `${name}: no checked site stays`);
      assert.ok(countCalls(fn, "__rho_trap") >= 1, `${name}: the seeded prelude's guard trap is spelled`);
      // The in-range run answers the checked oracle byte for byte.
      const a = await runModule(none.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.ended, "returned", name);
      assert.equal(b.ended, "returned", name);
      assert.equal(a.out, b.out, `${name}: stdout bytes identical`);
      assert.equal(a.status, b.status, name);
      assert.equal(b.live, 0, `${name}: leak-free`);
    }
  });

  it("the seeded prelude's trap names the seed when the walk starts past the length", async () => {
    // len 1, seed 2, bound 9: the checked spelling's first access (i = 2)
    // is already out of range and the record's index word is the seed.
    const oracle = compile(SEED_FILL(1, 9), { opt: "none" });
    const speed = compile(SEED_FILL(1, 9), { opt: "speed" });
    assert.equal(oracle.ok, true);
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(speed.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.equal(a.out, b.out, "the pre-trap stdout agrees bit for bit");
    assert.deepEqual(b.record, a.record, "the trap record's words agree");
    assert.equal(b.record![1], 2, "the index word is the seed itself");
    assert.equal(b.record![2], 1, "the length word is the receiver's length");
    assert.equal(b.record![0], 1, "the kind word is the dense-index trap");
  });

  it("the seeded prelude's trap names the length when the walk reaches it (both spellings, inclusive too)", async () => {
    // len 4, seed 2, bound 9: iterations 2..3 run in range (invisible —
    // the qualifying body), the first out-of-range access is i = 4.
    for (const [name, src] of [
      ["for-range", SEED_FILL(4, 9)],
      ["while", SEED_WHILE(4, 9)],
      ["inclusive", SEED_INCLUSIVE(4, 9)],
    ] as const) {
      const oracle = compile(src, { opt: "none" });
      const speed = compile(src, { opt: "speed" });
      assert.equal(oracle.ok, true);
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const a = await runModule(oracle.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.ended, "trap", name);
      assert.equal(b.ended, "trap", name);
      assert.equal(a.out, b.out, `${name}: pre-trap stdout agrees`);
      assert.deepEqual(b.record, a.record, `${name}: record agrees word for word`);
      assert.equal(b.record![1], 4, `${name}: the index word is the length`);
      assert.equal(b.record![2], 4, `${name}: the length word is the receiver's length`);
    }
  });

  it("an empty seeded range never traps: the chain's both arms stay silent (differential identity)", async () => {
    // bound == seed, bound < seed, bound == len, len < seed with bound
    // below the seed: the checked spelling runs nothing (or nothing out
    // of range) and neither chain arm may fire.
    const cases: [string, string][] = [
      ["bound == seed", SEED_FILL(4, 2)],
      ["bound < seed", SEED_FILL(4, 1)],
      ["bound == len", SEED_FILL(4, 4)],
      ["len < seed, bound == seed", SEED_FILL(1, 2)],
      ["len < seed, bound <= seed (while)", SEED_WHILE(1, 2)],
      ["inclusive empty", SEED_INCLUSIVE(4, 1)],
    ];
    for (const [name, src] of cases) {
      const oracle = compile(src, { opt: "none" });
      const speed = compile(src, { opt: "speed" });
      assert.equal(oracle.ok, true);
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const a = await runModule(oracle.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.ended, "returned", `${name}: the oracle returns`);
      assert.equal(b.ended, "returned", `${name}: no trap through the seeded chain`);
      assert.equal(a.out, b.out, `${name}: stdout bytes identical`);
      assert.equal(a.status, b.status, name);
      assert.equal(b.live, 0, `${name}: leak-free`);
    }
  });

  it("the seeded prelude refuses where the chain cannot spell: checks stay, runs stay exact", async () => {
    // Two receivers over a seeded range (the maxima's ordering is a
    // decision tree the chain does not spell), the bound written inside
    // the body, a non-monotone induction, a negative seed, and an
    // alias handed to a shrinking callee — every one keeps its checked
    // helper and answers the checked oracle's run (bytes, traps, live
    // objects), the trap cases record for record.
    const cases: [string, string, string][] = [
      ["two receivers", SEED_TWO_RECV, "kernel"],
      ["body-written bound", BODY_BOUND, "shrinkBound"],
      ["non-monotone induction", COND_STEP, "wobble"],
      ["negative seed", NEG_SEED, "walk"],
      ["aliased shrink", ALIAS_SEED, "walk"],
    ];
    for (const [name, src, fnName] of cases) {
      const speed = compile(src, { opt: "speed" });
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const fn = speed.ir!.funcs.find((f) => f.name === fnName)!;
      const unchecked = countCalls(fn, "rho_array_get_unchecked") + countCalls(fn, "rho_array_set_unchecked");
      assert.equal(unchecked, 0, `${name}: no access renamed — the prelude refused`);
      const checked = countCalls(fn, "rho_array_get") + countCalls(fn, "rho_array_set");
      assert.ok(checked >= 1, `${name}: the checked helper stays spelled`);
      const oracle = compile(src, { opt: "none" });
      assert.equal(oracle.ok, true);
      const a = await runModule(oracle.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.out, b.out, `${name}: stdout bytes identical`);
      assert.equal(a.ended, b.ended, `${name}: the same ending`);
      assert.equal(a.status, b.status, name);
      if (b.record !== undefined) assert.deepEqual(b.record, a.record, `${name}: the kept check's trap agrees record for record`);
      if (b.ended === "returned") assert.equal(b.live, 0, `${name}: leak-free`);
    }
  });

  it("the mutation guard: a planted wrong seed fact fires the prelude where the true facts refuse, and the differential catches it", async () => {
    // The lie claims every value is the constant interval [0, 0] — among
    // it, the induction's seed, which is really 2. The seeded chain then
    // believes the bare-counter spelling and names `len` as the first
    // out-of-range index where the checked spelling names the seed — the
    // trap records diverge, so the planted fact is observable at the
    // differential gate, never silently green.
    const src = SEED_FILL(1, 9);
    const clean = compile(src, { opt: "speed" });
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    const cleanRun = await runModule(clean.wasm!);
    assert.equal(cleanRun.ended, "trap");
    assert.equal(cleanRun.record![1], 2, "the true chain names the seed");
    await withCorruption(() => {
      __factsCorruption.rangeOf = () => ({
        lo: { atoms: new Map(), const: 0 },
        hi: { atoms: new Map(), const: 0 },
      });
    }, async () => {
      const lied = compile(src, { opt: "speed" });
      assert.equal(lied.ok, true, JSON.stringify(lied.diagnostics));
      assert.equal(lied.rcVerify?.ok, true, "the balance re-check holds after the lied elisions");
      const liedRun = await runModule(lied.wasm!);
      assert.notDeepEqual(
        liedRun.record,
        cleanRun.record,
        "the planted seed lie changes the trap record: the differential is never silently green",
      );
      assert.equal(liedRun.ended, "trap", "the lied compile still traps (the guard itself is live)");
    });
  });
});

describe("oir-bounds: the planted-wrong-fact mutation tests", () => {
  it("a range fact narrowed past truth refuses every rename: the seed cross-check is load-bearing", async () => {
    const clean = compile(PARAM_BOUND, { opt: "speed" });
    assert.equal(clean.ok, true);
    const cleanUnchecked = countAll(clean.ir!, "rho_array_get_unchecked") + countAll(clean.ir!, "rho_array_set_unchecked");
    assert.ok(cleanUnchecked >= 1, "the clean compile elides");
    await withCorruption(() => {
      __factsCorruption.rangeOf = NARROW_LIE;
    }, async () => {
      const lied = compile(PARAM_BOUND, { opt: "speed" });
      assert.equal(lied.ok, true);
      const liedUnchecked = countAll(lied.ir!, "rho_array_get_unchecked") + countAll(lied.ir!, "rho_array_set_unchecked");
      assert.equal(liedUnchecked, 0, "the planted low end past the seed vetoes every rename: the corruption is observable at the gate");
      // The lied compile still runs correctly (refusals only ever cost the
      // optimization, never the semantics).
      const cleanRun = await runModule(clean.wasm!);
      const liedRun = await runModule(lied.wasm!);
      assert.equal(liedRun.out, cleanRun.out);
    });
  });

  it("an alias assumption forced false elides where the true facts refuse: the divergence is visible", async () => {
    // The true facts: `shrink` may write through its parameter and the
    // alias may name the receiver — the stability walk refuses the window
    // and the checks stay, so the loop traps exactly where the legacy
    // oracle traps, record for record.
    const oracle = compile(ALIAS_GROW, { opt: "speed" });
    assert.equal(oracle.ok, true, JSON.stringify(oracle.diagnostics));
    const clean = compile(ALIAS_GROW, { opt: "speed" });
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    const facts = oirFacts(clean.ir!);
    const shrink = clean.ir!.funcs.find((f) => f.name === "shrink")!;
    assert.equal(facts.paramWrites(shrink, 0), "maybe", "the summary answers conservatively across the module");
    const walkFn = clean.ir!.funcs.find((f) => f.name === "walk")!;
    assert.equal(countCalls(walkFn, "rho_array_get_unchecked"), 0, "the true facts keep every check");
    const oracleRun = await runModule(oracle.wasm!);
    const cleanRun = await runModule(clean.wasm!);
    assert.equal(cleanRun.ended, "trap", "the checked loop traps past the shrunk length");
    assert.equal(cleanRun.out, oracleRun.out, "the true facts keep the exact behavior");
    assert.deepEqual(cleanRun.record, oracleRun.record, "the kept checks trap with the same record");
    await withCorruption(() => {
      __factsCorruption.mayAlias = () => false;
    }, async () => {
      const lied = compile(ALIAS_GROW, { opt: "speed" });
      assert.equal(lied.ok, true);
      const liedRun = await runModule(lied.wasm!);
      // The lie flows through the stability walk: the window proves over
      // the stale snapshot, the checks rename, and the elided loop runs
      // on reading past the shrunk length — the sums differ, so a wrong
      // alias fact is never silently green.
      const liedFn = lied.ir!.funcs.find((f) => f.name === "walk")!;
      assert.equal(countCalls(liedFn, "rho_array_get_unchecked"), 1, "the lie elides the access");
      assert.equal(liedRun.ended, "returned", "the elided loop never traps");
      assert.notEqual(
        `${liedRun.ended}:${liedRun.out}`,
        `${oracleRun.ended}:${oracleRun.out}`,
        "the planted alias lie changes the run: the fact is load-bearing and the miscompile is visible, never silent",
      );
    });
  });

  it("a summary forced never for a growing callee keeps the module honest through the other guards", async () => {
    const clean = compile(ALIAS_GROW, { opt: "speed" });
    assert.equal(clean.ok, true);
    await withCorruption(() => {
      __factsCorruption.paramWrites = () => "never";
    }, async () => {
      const lied = compile(ALIAS_GROW, { opt: "speed" });
      // Whatever the lie admits, the compile stays green and the balance
      // verifier's own gate held the module honest — the RC discipline is
      // re-checked downstream of every rename.
      assert.equal(lied.ok, true);
      assert.equal(lied.rcVerify?.ok, true, "the balance re-check holds after the lied elisions");
    });
  });
});

/* ------------------------------------------------------------------ */
/* The compound-index class: the whole-window prelude's `base + counter` */
/* windows (the gemm's row walks, `a[aBase + p]` with aBase = i * k).    */
/* ------------------------------------------------------------------ */

/** The gemm-shaped core: two nested compound windows. The inner j loop's
 * three accesses ride two compound bases (oBase = i * n, bBase = p * n);
 * the outer a read rides aBase = i * k but shares its frame with the
 * nested loop, so its prelude refuses (the nested accesses are another
 * window's) and its check stays. */
const COMPOUND_CORE = `fn core(mut out: Array[f64], a: Array[f64], b: Array[f64], m: i32, k: i32, n: i32) -> unit {
  let mut i = 0;
  while i < m {
    let aBase = i * k;
    let oBase = i * n;
    let mut p = 0;
    while p < k {
      let v = a[aBase + p];
      let bBase = p * n;
      let mut j = 0;
      while j < n {
        out[oBase + j] = out[oBase + j] + v * b[bBase + j];
        j += 1;
      }
      p += 1;
    }
    i += 1;
  }
}

fn fill(mut arr: Array[f64], n: i32, v: f64) -> unit {
  let mut i = 0;
  while i < n { arr[i] = v; i += 1; }
}

fn main() -> i32 {
  let m = 3; let k = 4; let n = 5;
  let a: Array[f64] = Array.new(m * k, 0.0);
  fill(a, m * k, 1.5);
  let b: Array[f64] = Array.new(k * n, 0.0);
  fill(b, k * n, 0.5);
  let mut out: Array[f64] = Array.new(m * n, 0.0);
  core(out, a, b, m, k, n);
  let mut s = 0.0;
  let mut i = 0;
  while i < m * n { s += out[i]; i += 1; }
  println("\${s}");
  0
}`;

/** The compound walk's inner loop elides under the compound prelude and
 * answers the unchecked oracle bit for bit in range. */
it("the compound-index walk (a[base + i], a symbolic stride) gains the prelude and renames", async () => {
  const oir = compile(COMPOUND_CORE, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const core = oir.ir!.funcs.find((f) => f.name === "core")!;
  // The inner j loop's three accesses renamed; the outer a read keeps its
  // check (its loop's frame carries the nested loop's own windows). The
  // counts read the unchecked FAMILY (the borrowed suffix rides the
  // params): the row walk's elision also opens the vectorizer's SIMD
  // windows beside the scalar twins, so the callee set is the family's,
  // never one exact name.
  const calls = (pred: (f: string) => boolean): number => {
    let n = 0;
    const walk = (body: IrInstr[]): void => {
      for (const instr of body) {
        if (instr.k === "call" && pred(instr.func)) n += 1;
        else if (instr.k === "if") walk(instr.then), walk(instr.else ?? []);
        else if (instr.k === "while") walk(instr.condInstrs ?? []), walk(instr.body);
        else if (instr.k === "switch") for (const c of instr.cases) walk(c.body), walk(instr.fallback);
        else if (instr.k === "blockScope") walk(instr.body);
      }
    };
    walk(core.body);
    return n;
  };
  assert.ok(calls((f) => f.startsWith("rho_array_get8f_unchecked")) >= 1, "the compound b read renamed");
  assert.ok(calls((f) => f.startsWith("rho_array_set8f_unchecked")) >= 1, "the compound out store renamed");
  assert.equal(calls((f) => f.startsWith("rho_array_get8f") && !f.includes("unchecked")), 1, "the outer a read keeps its check (its loop's frame carries the nested loop's own windows)");
  assert.ok(countCalls(core, "__rho_trap") >= 1, "the compound prelude's chain is spelled");
  const oracle = compile(COMPOUND_CORE, { opt: "none" });
  assert.equal(oracle.ok, true);
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.out, b.out, "the compound walk answers the oracle's product");
  assert.equal(a.status, b.status);
  assert.equal(b.live, 0);
});

/** The compound prelude's trap parity: the b receiver's window crosses the
 * length mid-walk (b one cell short of k * n) — the record names the
 * length word (the cross shape). */
const COMPOUND_CROSS = COMPOUND_CORE.replace(
  "let b: Array[f64] = Array.new(k * n, 0.0);",
  "let b: Array[f64] = Array.new(k * n - 2, 0.0);",
).replace("fill(b, k * n, 0.5);", "fill(b, k * n - 2, 0.5);");

it("the compound prelude reproduces the checked spelling's cross trap (record for record)", async () => {
  const oracle = compile(COMPOUND_CROSS, { opt: "none" });
  assert.equal(oracle.ok, true);
  const oir = compile(COMPOUND_CROSS, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.ended, "trap");
  assert.equal(b.ended, "trap");
  assert.equal(a.out, b.out);
  assert.deepEqual(b.record, a.record, "the cross trap's record agrees word for word");
  assert.equal(a.record![0], 1);
  assert.equal(a.record![1], a.record![2], "the cross's index word is the length itself");
});

/** The zero-fail shape: a zero-length receiver's first access is out of
 * range with the base as the record's index word. */
const COMPOUND_ZERO = COMPOUND_CORE.replace(
  "let b: Array[f64] = Array.new(k * n, 0.0);",
  "let b: Array[f64] = Array.new(0, 0.0);",
).replace("fill(b, k * n, 0.5);", ";");

it("the compound prelude names the base when the first access is out of range (the zero-fail shape)", async () => {
  const oracle = compile(COMPOUND_ZERO, { opt: "none" });
  assert.equal(oracle.ok, true);
  const oir = compile(COMPOUND_ZERO, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.ended, "trap");
  assert.equal(b.ended, "trap");
  assert.deepEqual(b.record, a.record);
  assert.equal(a.record![0], 1);
  assert.equal(a.record![1], 0, "the first access's index word is the base (0 at the first row)");
  assert.equal(a.record![2], 0, "the length word is the empty receiver's");
});

/** The empty range: k = 0 (and k negative) — the loop body never runs, the
 * chain's run gate stays silent, and the answer is the exact empty product. */
const COMPOUND_EMPTY = COMPOUND_CORE.replace("let k = 4;", "let k = 0;").replace(
  "fill(a, m * k, 1.5);",
  ";",
).replace(
  "fill(b, k * n, 0.5);",
  ";",
).replace("Array.new(m * k, 0.0)", "Array.new(1, 0.0)").replace("Array.new(k * n, 0.0)", "Array.new(1, 0.0)");

it("the compound prelude never traps on an empty range (the run gate)", async () => {
  const oir = compile(COMPOUND_EMPTY, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const oracle = compile(COMPOUND_EMPTY, { opt: "none" });
  assert.equal(oracle.ok, true);
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.ended, "returned");
  assert.equal(b.ended, "returned");
  assert.equal(a.out, b.out, "the empty product is the zero sum under both spellings");
  assert.equal(b.live, 0);
});

/** The varying base: the base is re-derived inside the loop's own body —
 * the window's invariance law refuses the prelude, the checks stay, and
 * the run still answers the oracle. */
const COMPOUND_VARYING = `fn walk(mut out: Array[i32], n: i32) -> unit {
  let mut base = 0;
  let mut i = 0;
  while i < n {
    out[base + i] = i;
    base = base + 1;
    i += 1;
  }
}

fn main() -> i32 {
  let n = 4;
  let mut out: Array[i32] = Array.new(n * 2, 0);
  walk(out, n);
  let mut s = 0;
  let mut i = 0;
  while i < n * 2 { s += out[i]; i += 1; }
  println("\${s}");
  0
}`;

it("a base the loop re-derives keeps its checks (the compound window's invariance law)", async () => {
  const oir = compile(COMPOUND_VARYING, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const walk = oir.ir!.funcs.find((f) => f.name === "walk")!;
  assert.equal(countCalls(walk, "rho_array_set_unchecked"), 0, "the varying base refuses the rename");
  const oracle = compile(COMPOUND_VARYING, { opt: "none" });
  assert.equal(oracle.ok, true);
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.out, b.out);
  assert.equal(b.live, 0);
});

/** A constant base rides today's constant-offset refusal (the bare route's
 * own law): the checks stay and the run is exact. */
const COMPOUND_CONST_BASE = `fn walk(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < n {
    s += a[2 + i];
    i += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  let mut i = 0;
  while i < 16 { a[i] = i; i += 1; }
  print(walk(a, 8));
  0
}`;

it("a constant base keeps today's constant-offset refusal (the checks stay, the run is exact)", async () => {
  const oir = compile(COMPOUND_CONST_BASE, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const walk = oir.ir!.funcs.find((f) => f.name === "walk")!;
  assert.equal(countCalls(walk, "rho_array_get_unchecked"), 0, "the constant base does not rename");
  const oracle = compile(COMPOUND_CONST_BASE, { opt: "none" });
  assert.equal(oracle.ok, true);
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.out, b.out);
  assert.equal(b.live, 0);
});

/* ------------------------------------------------------------------ */
/* The strided-grid class: the route-B windows `base*scale + (c +      */
/* counter)*stride` (numeric stride >= 1, the receiver's accesses at   */
/* consecutive grid positions 0..C) — the gemm row walks' load         */
/* ladders, the packed i16 x2 windows, the enclosing-loop-induction    */
/* bases. The exact first-trapping-site law: the spelled chain's trap  */
/* record equals the checked spelling's, word for word, in every       */
/* regime the wrapping arithmetic can spell.                           */
/* ------------------------------------------------------------------ */

/** The harness-shaped walk core: the four-column register block over
 * constant strides (the A/B harness's own spelling,
 * lab/perffollow-boundstax-ab.mjs). */
const STRIDED_CORE = (dtype: "i8" | "i16"): string => dtype === "i8" ? `fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI8(aRow + p);
        let bv0 = b.loadI8(j + p);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI8(j + 1 + p);
        c2 = c2 + av * b.loadI8(j + 2 + p);
        c3 = c3 + av * b.loadI8(j + 3 + p);
        p += 1;
      }
      out.storeI8(oRow + j, c0 as i8);
      out.storeI8(oRow + j + 1, c1 as i8);
      out.storeI8(oRow + j + 2, c2 as i8);
      out.storeI8(oRow + j + 3, c3 as i8);
      j += 4;
    }
    while j < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(j + p);
        p += 1;
      }
      out.storeI8(oRow + j, acc as i8);
      j += 1;
    }
    i += 1;
  }
}` : `fn walkChecked(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let bCol = j * 2;
      let mut c0 = 0;
      let mut c1 = 0;
      let mut c2 = 0;
      let mut c3 = 0;
      let mut p = 0;
      while p < k {
        let av = a.loadI16((aRow + p) * 2);
        let bv0 = b.loadI16(bCol + p * 2);
        c0 = c0 + av * bv0;
        c1 = c1 + av * b.loadI16(bCol + 2 + p * 2);
        c2 = c2 + av * b.loadI16(bCol + 4 + p * 2);
        c3 = c3 + av * b.loadI16(bCol + 6 + p * 2);
        p += 1;
      }
      out.storeI16(oRow * 2 + j * 2, c0 as i16);
      out.storeI16(oRow * 2 + j * 2 + 2, c1 as i16);
      out.storeI16(oRow * 2 + j * 2 + 4, c2 as i16);
      out.storeI16(oRow * 2 + j * 2 + 6, c3 as i16);
      j += 4;
    }
    i += 1;
  }
}`;

/** The walk's driver over the true extents: the strides walk a[0..m*k],
 * b[0..n+k-1], out[0..m*n] (the i16 arm doubles them). A `bLen`/`aLen`
 * short of the true extent places the breach. */
const stridedDriver = (dtype: "i8" | "i16", m: number, n: number, k: number, bLen?: number, aLen?: number): string => {
  const cells = dtype === "i16" ? " * 2" : "";
  const a = aLen ?? m * k;
  const b = bLen ?? n + k - 1;
  const o = m * n;
  return `${STRIDED_CORE(dtype)}
fn main() -> i32 {
  let a: Array[byte] = Array.new(${a}${cells}, 3);
  let b: Array[byte] = Array.new(${b}${cells}, 5);
  let out: Array[byte] = Array.new(${o}${cells}, 0);
  let ow = out[0..${o}${cells}];
  let aw = a[0..${a}${cells}];
  let bw = b[0..${b}${cells}];
  walkChecked(ow, aw, bw, ${m}, ${n}, ${k});
  let mut ck: i64 = 0;
  let mut t = 0;
  while t < ${o}${cells} { ck = ck + ow[t] as i64; t += 1; }
  println("\${ck}");
  0
}`;
};

/** The per-element ladder's check branch within a few instructions
 * ahead of the access call it guards (the positional check the
 * gemm-wrapper-chain pin spells). */
function checkedAccessCount(fn: IrFunc, what: "load" | "store"): number {
  let n = 0;
  const hasTrap = (body: IrInstr[]): boolean =>
    body.some(
      (s) =>
        (s.k === "call" && s.func === "__rho_trap") ||
        (s.k === "if" ? hasTrap(s.then) || hasTrap(s.else ?? []) : false),
    );
  const walk = (body: IrInstr[]): void => {
    for (let i = 0; i < body.length; i++) {
      const instr = body[i]!;
      if (instr.k === "call" && instr.func.startsWith(what === "load" ? "rho_bytes_load" : "rho_bytes_store")) {
        for (let back = i - 1; back >= 0 && i - back <= 12; back--) {
          const prev = body[back]!;
          if (prev.k === "if" && hasTrap([prev])) { n += 1; break; }
        }
      }
      if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else ?? []);
      } else if (instr.k === "while") {
        walk(instr.condInstrs ?? []);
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
  return n;
}

for (const dtype of ["i8", "i16"] as const) {
  it(`${dtype}: the strided-grid walk's load ladders elide and the run answers the oracle`, async () => {
    const oir = compile(stridedDriver(dtype, 4, 8, 4), { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    assert.ok(oir.rcVerify?.ok, "RC balance must verify");
    const fn = oir.ir!.funcs.find((f) => f.name === "walkChecked")!;
    const expectedKept = dtype === "i8" ? 5 : 4;
    assert.equal(checkedAccessCount(fn, "load"), 0, `the ${dtype} load ladders elided`);
    assert.equal(checkedAccessCount(fn, "store"), expectedKept, `the ${dtype} store ladders keep (the nested-frame law)`);
    const oracle = compile(stridedDriver(dtype, 4, 8, 4), { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "returned");
    assert.equal(b.ended, "returned");
    assert.equal(a.out, b.out, "the cured walk answers the oracle's checksum");
    assert.equal(b.live, 0);
  });

  it(`${dtype}: the crossing trap's record agrees word for word (b one cell short)`, async () => {
    const src = stridedDriver(dtype, 4, 8, 4, 8 + 4 - 2);
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.deepEqual(b.record, a.record, "the cross trap's record agrees word for word");
    assert.equal(a.record![0], 1);
  });

  it(`${dtype}: the empty receiver's record agrees (the all-fail base)`, async () => {
    const src = stridedDriver(dtype, 4, 8, 4, 0);
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.deepEqual(b.record, a.record);
    assert.equal(a.record![1], 0, "the first access's index word is the base");
    assert.equal(a.record![2], 0, "the length word is the empty receiver's");
  });

  it(`${dtype}: the a-receiver's crossing record agrees (the walk's other grid)`, async () => {
    const src = stridedDriver(dtype, 4, 8, 4, undefined, 4 * 4 - 1);
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.deepEqual(b.record, a.record);
  });
}

it("the i16 width-2 window's off-grid landing names the overshoot word (record for record)", async () => {
  // b one cell short of the true extent: the i16 walk's 2-byte windows
  // fail when the byte index exceeds len - 2, and the first crossing
  // lands mid-grid — the record's index word is the overshoot position
  // the checked spelling itself computes, not the length.
  const src = stridedDriver("i16", 4, 8, 4, 8 + 4 - 2);
  const oracle = compile(src, { opt: "none" });
  assert.equal(oracle.ok, true);
  const oir = compile(src, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.ended, "trap");
  assert.equal(b.ended, "trap");
  assert.deepEqual(b.record, a.record);
});

it("a parameter-borne stride keeps the per-element check (the named decline)", async () => {
  // The stride rides an if-join of the lda parameter and the window is
  // the bare counter scaled (no base term) — the bare route's own law
  // refuses a scaled counter, and the composed regions' join chase has
  // nothing to price into. The decline is lawful and the checks stay;
  // the composed cure's shapes (a base term beside the stride) are the
  // composed-stride pins below.
  const src = `fn walk(a: Slice[byte], k: i32, lda: i32) -> i32 {
  let stride = if lda == 0 { 1 } else { lda };
  let mut s = 0;
  let mut p = 0;
  while p < k {
    s += a.loadI8(p * stride);
    p += 1;
  }
  s
}

fn main() -> i32 {
  let mut arr: Array[byte] = Array.new(16, 3);
  let w = arr[0..16];
  print(walk(w, 8, 2));
  0
}`;
  const oir = compile(src, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const fn = oir.ir!.funcs.find((f) => f.name === "walk")!;
  assert.equal(checkedAccessCount(fn, "load"), 1, "the parameter-stride access keeps its check");
  const oracle = compile(src, { opt: "none" });
  assert.equal(oracle.ok, true);
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.out, b.out);
  assert.equal(b.live, 0);
});

it("an off-grid offset keeps the check (the co-fail law)", async () => {
  // The offsets 1 and 3 ride a stride-2 walk: the positions co-fail at
  // the first crossing and the chain does not price them — refuse whole.
  const src = `fn walk(b: Slice[byte], n: i32, k: i32) -> i32 {
  let mut s = 0;
  let mut j = 0;
  while j < n {
    let mut p = 0;
    while p < k {
      s += b.loadI8(j + 1 + p * 2);
      s += b.loadI8(j + 3 + p * 2);
      p += 1;
    }
    j += 1;
  }
  s
}

fn main() -> i32 {
  let mut arr: Array[byte] = Array.new(64, 3);
  let w = arr[0..64];
  print(walk(w, 4, 4));
  0
}`;
  const oir = compile(src, { opt: "speed" });
  assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
  const fn = oir.ir!.funcs.find((f) => f.name === "walk")!;
  assert.equal(checkedAccessCount(fn, "load"), 2, "the off-grid accesses keep their checks");
  const oracle = compile(src, { opt: "none" });
  assert.equal(oracle.ok, true);
  const a = await runModule(oracle.wasm!);
  const b = await runModule(oir.wasm!);
  assert.equal(a.out, b.out);
  assert.equal(b.live, 0);
});

/* The composed-stride class: the parameter value regions (the facts
 * layer's callee-guard-summary facet) close the named parameter-stride
 * decline where the caller's literals compose — the if-join spellings
 * resolve through the regions' dead-branch law, and the grid chain
 * prices the composed stride exactly (the same record-for-record traps
 * the constant-stride class pins). A stride the call graph cannot
 * range keeps the check (the decline stays lawful). The gemm walk's
 * quad block keeps its ladders for the OTHER named laws (the b-quad's
 * offsets 1..3 ride stride 64 — the off-grid co-fail; the store loop
 * steps 4 — the counting shape) — the composed regions close the tail
 * walks' load ladders, and these pins hold the exact shapes.        */
describe("oir-bounds: the composed-stride class (the parameter value regions' cure)", () => {
  /** The kernel's own stride spelling: the if-join folds the transpose
   * flag into the stride, the literal extents compose the region. One
   * strided load over the p loop, one bare store in the j loop. */
  const COMPOSED_WALK = `fn walk(mut out: Slice[byte], b: Slice[byte], n: i32, k: i32, ldb: i32, trans: i32) {
  let mut j = 0;
  while j < n {
    let bCol = j;
    let stride = if trans == 1 { 1 } else { ldb };
    let mut acc = 0;
    let mut p = 0;
    while p < k {
      acc = acc + b.loadI8(bCol + p * stride);
      p += 1;
    }
    out.storeI8(j, acc as i8);
    j += 1;
  }
}`;

  /** The walk's driver over the true extents (the column walk touches
   * (k-1)*ldb + n cells); a short `bLen` places the breach. The literal
   * extents ride the region composition. */
  const composedDriver = (n: number, k: number, ldb: number, bLen?: number, outLen?: number): string => {
    const bl = bLen ?? (k - 1) * ldb + n;
    const ol = outLen ?? n;
    return `${COMPOSED_WALK}
fn main() -> i32 {
  let b: Array[byte] = Array.new(${bl}, 5);
  let mut out: Array[byte] = Array.new(${ol}, 0);
  let bw = b[0..${bl}];
  let ow = out[0..${ol}];
  walk(ow, bw, ${n}, ${k}, ${ldb}, 0);
  let mut ck: i64 = 0;
  let mut t = 0;
  while t < ${ol} { ck = ck + ow[t] as i64; t += 1; }
  println("\${ck}");
  0
}`;
  };

  it("the composed if-join stride elides the load ladder (the region cure)", async () => {
    const oir = compile(composedDriver(8, 8, 8), { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    assert.ok(oir.rcVerify?.ok, "RC balance must verify");
    const fn = oir.ir!.funcs.find((f) => f.name === "walk")!;
    assert.equal(checkedAccessCount(fn, "load"), 0, "the composed stride's load ladder elided");
    assert.equal(checkedAccessCount(fn, "store"), 1, "the store keeps its check (the nested prelude's trap is the frame's own effect — the composition law)");
    const oracle = compile(composedDriver(8, 8, 8), { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "returned");
    assert.equal(b.ended, "returned");
    assert.equal(a.out, b.out, "the cured walk answers the oracle's checksum");
    assert.equal(b.live, 0);
  });

  it("the composed stride's crossing trap names the exact record (b one cell short)", async () => {
    // b.len() = the true extent - 1: the first failing load is the last
    // column's last cell (j=7, p=7 at index 63 for ldb=8) — the grid
    // chain's q = ceil((len - bCol)/stride) names the same word — the
    // checked spelling's own record, word for word.
    const src = composedDriver(8, 8, 8, (8 - 1) * 8 + 8 - 1);
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.deepEqual(b.record, a.record, "the composed stride's cross record agrees word for word");
    assert.equal(a.record![1], 63, "the first failing load's index word is bCol + q*stride");
  });

  it("the composed stride's all-fail base names the empty receiver's record", async () => {
    const src = composedDriver(8, 8, 8, 0);
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.deepEqual(b.record, a.record);
    assert.equal(a.record![2], 0, "the length word is the empty receiver's");
  });

  it("the composed two-receiver walk elides both load ladders (the tail shape)", async () => {
    // The gemm tail's shape: two strided loads (the a row's scale rides
    // the composed lda, the b column rides the composed ldb), two checks,
    // one chain. The i loop's nesting and the materialized bCol mul are
    // the kernel's own spellings.
    const src = `fn walk(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32, lda: i32, ldb: i32, ta: i32, tb: i32) {
  let mut i = 0;
  while i < m {
    let aRow = i * lda;
    let aStride = if ta == 1 { lda } else { 1 };
    let bStride = if tb == 1 { 1 } else { ldb };
    let mut j = 0;
    while j < n {
      let bCol = j;
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p * aStride) * b.loadI8(bCol + p * bStride);
        p += 1;
      }
      out.storeI8(j, acc as i8);
      j += 1;
    }
    i += 1;
  }
}
fn main() -> i32 {
  let aa: Array[byte] = Array.new(64, 3);
  let bb: Array[byte] = Array.new(64, 5);
  let mut o: Array[byte] = Array.new(8, 0);
  let aw = aa[0..64];
  let bw = bb[0..64];
  let ow = o[0..8];
  walk(ow, aw, bw, 8, 8, 8, 8, 8, 0, 0);
  let mut ck: i64 = 0;
  let mut t = 0;
  while t < 8 { ck = ck + ow[t] as i64; t += 1; }
  println("\${ck}");
  0
}`;
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    assert.ok(oir.rcVerify?.ok, "RC balance must verify");
    const fn = oir.ir!.funcs.find((f) => f.name === "walk")!;
    assert.equal(checkedAccessCount(fn, "load"), 0, "both composed load ladders elided (the two-check chain)");
    assert.equal(checkedAccessCount(fn, "store"), 1, "the store keeps (the nested-frame law)");
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "returned");
    assert.equal(b.ended, "returned");
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
    // The crossing record: a one cell short (a.len() = 63) — the a-side
    // chain's word, decided by the smaller length.
    const breach = src.replace("Array.new(64, 3)", "Array.new(63, 3)").replace("aa[0..64]", "aa[0..63]");
    const oOracle = compile(breach, { opt: "none" });
    const oCured = compile(breach, { opt: "speed" });
    assert.equal(oOracle.ok, true);
    assert.equal(oCured.ok, true);
    const ra = await runModule(oOracle.wasm!);
    const rb = await runModule(oCured.wasm!);
    assert.equal(ra.ended, "trap");
    assert.equal(rb.ended, "trap");
    assert.deepEqual(rb.record, ra.record, "the two-receiver chain's cross record agrees");
  });

  it("a stride the call graph cannot range keeps the per-element check (the composed decline)", async () => {
    // One site passes the stride as a length read (a call result): the
    // region poisons, the join chase finds no exact number, and the
    // window refuses — the decline the named law keeps, now with the
    // composition's own reason named beside the shape.
    const src = `fn walk(mut out: Slice[byte], b: Slice[byte], other: Slice[byte], n: i32, k: i32) {
  let ldb = other.len();
  let stride = if ldb == 0 { 1 } else { ldb };
  let mut j = 0;
  while j < n {
    let bCol = j;
    let mut acc = 0;
    let mut p = 0;
    while p < k {
      acc = acc + b.loadI8(bCol + p * stride);
      p += 1;
    }
    out.storeI8(j, acc as i8);
    j += 1;
  }
}
fn main() -> i32 {
  let b: Array[byte] = Array.new(64, 5);
  let other: Array[byte] = Array.new(7, 9);
  let mut out: Array[byte] = Array.new(8, 0);
  let bw = b[0..64];
  let ow = out[0..8];
  walk(ow, bw, other[0..7], 8, 8);
  print(ow[0]);
  0
}`;
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const fn = oir.ir!.funcs.find((f) => f.name === "walk")!;
    assert.equal(checkedAccessCount(fn, "load"), 1, "the unrangeable stride keeps its check");
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });

  it("the hull's poison law: one site's unrangeable argument costs the whole region (the second caller's shape)", async () => {
    // Two callers: one composes literals, one passes a length read. The
    // region is the sites' hull, and one unrangeable site costs it whole —
    // the walk keeps its check even though the first caller alone would
    // have proven the stride.
    const src = `fn walk(mut out: Slice[byte], b: Slice[byte], n: i32, k: i32, ldb: i32, trans: i32) {
  let mut j = 0;
  while j < n {
    let bCol = j;
    let stride = if trans == 1 { 1 } else { ldb };
    let mut acc = 0;
    let mut p = 0;
    while p < k {
      acc = acc + b.loadI8(bCol + p * stride);
      p += 1;
    }
    out.storeI8(j, acc as i8);
    j += 1;
  }
}
fn main() -> i32 {
  let b: Array[byte] = Array.new(64, 5);
  let other: Array[byte] = Array.new(8, 2);
  let mut out: Array[byte] = Array.new(8, 0);
  let bw = b[0..64];
  let ow = out[0..8];
  walk(ow, bw, 8, 8, 8, 0);
  walk(ow, bw, 8, 8, other.len(), 0);
  print(ow[0]);
  0
}`;
    const oir = compile(src, { opt: "speed" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const fn = oir.ir!.funcs.find((f) => f.name === "walk")!;
    assert.equal(checkedAccessCount(fn, "load"), 1, "the poisoned region keeps the check");
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });

  it("the planted-wrong-region lie miscompiles the composed walk (the mutation gate's red form)", async () => {
    // The composed walk's true region is [8, 8] (the caller's literal);
    // the lie plants [1, 1] — the chain prices the grid with stride 1
    // while the runtime strides 8, and on a breaching input the elided
    // spelling's trap record diverges from the checked spelling's (the
    // planted fact is observable at the gate, never
    // green-with-wrong-answer).
    const src = `fn walk(mut out: Slice[byte], b: Slice[byte], n: i32, k: i32, ldb: i32, trans: i32) {
  let mut j = 0;
  while j < n {
    let bCol = j;
    let stride = if trans == 1 { 1 } else { ldb };
    let mut acc = 0;
    let mut p = 0;
    while p < k {
      acc = acc + b.loadI8(bCol + p * stride);
      p += 1;
    }
    out.storeI8(j, acc as i8);
    j += 1;
  }
}
fn main() -> i32 {
  let b: Array[byte] = Array.new(63, 5);
  let mut out: Array[byte] = Array.new(8, 0);
  let bw = b[0..63];
  let ow = out[0..8];
  walk(ow, bw, 8, 8, 8, 0);
  print(ow[0]);
  0
}`;
    const oracle = compile(src, { opt: "none" });
    assert.equal(oracle.ok, true);
    const clean = compile(src, { opt: "speed" });
    assert.equal(clean.ok, true);
    const cleanFn = clean.ir!.funcs.find((f) => f.name === "walk")!;
    assert.equal(checkedAccessCount(cleanFn, "load"), 0, "the true facts elide");
    const a = await runModule(oracle.wasm!);
    const c = await runModule(clean.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(c.ended, "trap");
    assert.deepEqual(c.record, a.record, "the true facts keep the record word for word");
    __factsCorruption.paramValueRegion = () => ({ lo: { atoms: new Map(), const: 1 }, hi: { atoms: new Map(), const: 1 } });
    try {
      const lied = compile(src, { opt: "speed" });
      assert.equal(lied.ok, true);
      const b = await runModule(lied.wasm!);
      assert.notDeepEqual(b.record, a.record, "the planted region miscompiles: the gate reds at the differential");
    } finally {
      delete __factsCorruption.paramValueRegion;
    }
  });
});

describe("oir-bounds: the invariant-seed prelude (the seed-slot chain and the +1 twins)", () => {
  /** The parameter-seeded walk: the induction seeds from one loop-invariant
   * parameter row (`let mut i = lo; while i < n`). The len/bound/seed
   * parameters place the three regimes the chain spells: the negative
   * seed's own first-access trap, the seed past the length, the in-range
   * walk crossing the length. */
  const SEED_PARAM_GET = (len: number, lo: number, n: number): string => `fn sumFrom(a: Array[i32], lo: i32, n: i32) -> i32 {
  let mut s = 0;
  let mut i = lo;
  while i < n {
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let a: Array[i32] = Array.new(${len}, 3);
  print(sumFrom(a, ${lo}, ${n}));
  0
}`;

  const SEED_PARAM_INCLUSIVE = (len: number, lo: number, n: number): string => `fn sumFrom(a: Array[i32], lo: i32, n: i32) -> i32 {
  let mut s = 0;
  let mut i = lo;
  while i <= n {
    s += a.get(i);
    i += 1;
  }
  s
}

fn main() -> i32 {
  let a: Array[i32] = Array.new(${len}, 3);
  print(sumFrom(a, ${lo}, ${n}));
  0
}`;

  it("a parameter-seeded walk gains the seed-slot chain and renames (the checks leave)", async () => {
    const speed = compile(SEED_PARAM_GET(8, 2, 8), { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const fn = speed.ir!.funcs.find((f) => f.name === "sumFrom")!;
    assert.equal(countCalls(fn, "rho_array_get_unchecked"), 1, "the access renamed under the seed chain");
    assert.equal(countCalls(fn, "rho_array_get"), 0, "no checked site stays");
    assert.equal(countCalls(fn, "rho_array_len"), 1, "the chain reads the length once");
    assert.equal(countCalls(fn, "__rho_trap"), 3, "the three regimes' arms are spelled once, outside the loop");
    // The in-range run answers the checked oracle byte for byte.
    const oracle = compile(SEED_PARAM_GET(8, 2, 8), { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(speed.wasm!);
    assert.equal(a.ended, "returned");
    assert.equal(b.ended, "returned");
    assert.equal(a.out, b.out, "stdout bytes identical");
    assert.equal(b.live, 0, "leak-free");
  });

  it("the seed chain's trap regimes agree with the checked spelling record for record", async () => {
    const cases: [string, number, number, number, number][] = [
      // [name, len, lo, bound, expectedIndexWord]
      ["negative seed traps on the seed", 4, -3, 9, -3],
      ["seed past the length traps on the seed", 4, 6, 9, 6],
      ["in-range seed crosses the length", 4, 2, 9, 4],
      ["seed equal to the length", 4, 4, 9, 4],
    ];
    for (const [name, len, lo, n, idx] of cases) {
      const oracle = compile(SEED_PARAM_GET(len, lo, n), { opt: "none" });
      const speed = compile(SEED_PARAM_GET(len, lo, n), { opt: "speed" });
      assert.equal(oracle.ok, true);
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const a = await runModule(oracle.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.ended, "trap", name);
      assert.equal(b.ended, "trap", name);
      assert.equal(a.out, b.out, `${name}: pre-trap stdout agrees bit for bit`);
      assert.deepEqual(b.record, a.record, `${name}: the record's words agree`);
      assert.equal(b.record![0], 1, `${name}: the kind word is the dense-index trap`);
      assert.equal(b.record![1], idx, `${name}: the index word is ${idx}`);
      assert.equal(b.record![2], len, `${name}: the length word is the receiver's`);
    }
  });

  it("empty seeded ranges never trap through the seed chain (both directions)", async () => {
    const cases: [string, number, number, number][] = [
      ["bound == seed", 4, 5, 5],
      ["bound < seed", 4, 5, 3],
      ["negative seed, bound below it", 4, -2, -5],
    ];
    for (const [name, len, lo, n] of cases) {
      const oracle = compile(SEED_PARAM_GET(len, lo, n), { opt: "none" });
      const speed = compile(SEED_PARAM_GET(len, lo, n), { opt: "speed" });
      assert.equal(oracle.ok, true);
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const a = await runModule(oracle.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.ended, "returned", `${name}: the oracle returns`);
      assert.equal(b.ended, "returned", `${name}: no trap through the seed chain`);
      assert.equal(a.out, b.out, `${name}: stdout bytes identical`);
      assert.equal(b.live, 0, `${name}: leak-free`);
    }
  });

  it("the inclusive spelling rides the same chain (the compare's own shape)", async () => {
    for (const [name, len, lo, n] of [
      ["in-range inclusive", 4, 2, 9],
      ["inclusive empty", 4, 6, 5],
    ] as const) {
      const oracle = compile(SEED_PARAM_INCLUSIVE(len, lo, n), { opt: "none" });
      const speed = compile(SEED_PARAM_INCLUSIVE(len, lo, n), { opt: "speed" });
      assert.equal(oracle.ok, true);
      assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
      const a = await runModule(oracle.wasm!);
      const b = await runModule(speed.wasm!);
      assert.equal(a.ended, b.ended, name);
      assert.equal(a.out, b.out, `${name}: stdout bytes identical`);
      if (b.record !== undefined) assert.deepEqual(b.record, a.record, `${name}: the record agrees`);
      if (b.ended === "returned") assert.equal(b.live, 0, `${name}: leak-free`);
    }
  });

  /** The twin-counter walk: `dst[k] = src[i]`, both counters stepping +1
   * from the same seed — the chain prices both windows, the first trap
   * ordering by the lengths (equal indexes at equal iterations). */
  const SEED_TWINS = (lenDst: number, lenSrc: number, lo: number, mid: number): string => `fn copyWindow(mut dst: Array[i32], src: Array[i32], lo: i32, mid: i32) -> i32 {
  let mut i = lo;
  let mut k = lo;
  while i < mid {
    dst[k] = src[i];
    i += 1;
    k += 1;
  }
  dst.get(0)
}

fn main() -> i32 {
  let d: Array[i32] = Array.new(${lenDst}, 0);
  let s: Array[i32] = Array.new(${lenSrc}, 7);
  println("before");
  print(copyWindow(d, s, ${lo}, ${mid}));
  println("after");
  0
}`;

  it("twin counters share one chain: both windows rename, the first trap orders by the lengths", async () => {
    const speed = compile(SEED_TWINS(8, 8, 2, 6), { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const fn = speed.ir!.funcs.find((f) => f.name === "copyWindow")!;
    assert.equal(countCalls(fn, "rho_array_set_unchecked"), 1, "the store renamed under the shared-seed chain");
    assert.equal(countCalls(fn, "rho_array_get_unchecked"), 1, "the load renamed");
    assert.equal(countCalls(fn, "rho_array_set"), 0, "no checked site stays");
    assert.equal(countCalls(fn, "rho_array_len"), 2, "the chain reads both lengths once");
    assert.equal(countCalls(fn, "__rho_trap"), 6, "the shared-seed decision's arms");
    // The trap parity: the shorter receiver traps first, at its own length.
    for (const [name, ld, ls, lo, mid, idx, len] of [
      ["dst shorter traps first", 4, 8, 2, 9, 4, 4],
      ["src shorter traps first", 8, 4, 2, 9, 4, 4],
      ["equal lens tie to the body-first receiver", 4, 4, 2, 9, 4, 4],
      ["negative seed traps on the seed at the body-first access", 8, 8, -2, 5, -2, 8],
    ] as const) {
      const oracle = compile(SEED_TWINS(ld, ls, lo, mid), { opt: "none" });
      const cured = compile(SEED_TWINS(ld, ls, lo, mid), { opt: "speed" });
      assert.equal(oracle.ok, true);
      assert.equal(cured.ok, true, JSON.stringify(cured.diagnostics));
      const a = await runModule(oracle.wasm!);
      const b = await runModule(cured.wasm!);
      assert.equal(a.ended, "trap", name);
      assert.equal(b.ended, "trap", name);
      assert.equal(a.out, b.out, `${name}: pre-trap stdout agrees`);
      assert.deepEqual(b.record, a.record, `${name}: the record agrees word for word`);
      assert.equal(b.record![1], idx, `${name}: the index word is ${idx}`);
      assert.equal(b.record![2], len, `${name}: the length word is the trapping receiver's`);
    }
    // The in-range run answers the checked oracle byte for byte, leak-free.
    const oracle = compile(SEED_TWINS(8, 8, 2, 6), { opt: "none" });
    const a = await runModule(oracle.wasm!);
    const b = await runModule(speed.wasm!);
    assert.equal(a.ended, "returned");
    assert.equal(b.ended, "returned");
    assert.equal(a.out, b.out, "stdout bytes identical");
    assert.equal(b.live, 0, "leak-free");
  });

  /** The diverged counters: `dst[k] = src[j]` with j seeded mid and k
   * seeded lo — the indexes are NOT equal per iteration, so the
   * shared-seed chain would name the wrong records. The prelude refuses
   * whole and the checks stay. */
  const SEED_DIVERGED = `fn copyTail(mut dst: Array[i32], src: Array[i32], lo: i32, mid: i32, hi: i32) -> i32 {
  let mut j = mid;
  let mut k = lo;
  while j < hi {
    dst[k] = src[j];
    j += 1;
    k += 1;
  }
  dst.get(0)
}

fn main() -> i32 {
  let d: Array[i32] = Array.new(8, 0);
  let s: Array[i32] = Array.new(8, 7);
  print(copyTail(d, s, 0, 2, 6));
  0
}`;

  it("diverged counter seeds keep the checks (the shared-seed law's refusal)", async () => {
    const speed = compile(SEED_DIVERGED, { opt: "speed" });
    assert.equal(speed.ok, true, JSON.stringify(speed.diagnostics));
    const fn = speed.ir!.funcs.find((f) => f.name === "copyTail")!;
    const unchecked = countCalls(fn, "rho_array_get_unchecked") + countCalls(fn, "rho_array_set_unchecked");
    assert.equal(unchecked, 0, "no access renamed — the counters' seeds differ");
    assert.equal(countCalls(fn, "rho_array_len"), 0, "no prelude spelled");
    const checked = countCalls(fn, "rho_array_get") + countCalls(fn, "rho_array_set");
    assert.ok(checked >= 1, "the checked helpers stay");
    const oracle = compile(SEED_DIVERGED, { opt: "none" });
    assert.equal(oracle.ok, true);
    const a = await runModule(oracle.wasm!);
    const b = await runModule(speed.wasm!);
    assert.equal(a.ended, "returned");
    assert.equal(b.ended, "returned");
    assert.equal(a.out, b.out, "stdout bytes identical");
    assert.equal(b.live, 0, "leak-free");
  });

  it("the seed lever off keeps the checks and answers the cured build exactly", async () => {
    // The lever's off spelling (ProjectOptions.boundsSeedOpt): the seed
    // chain refuses, the twin counters are not computed — the loop's reads
    // stay the checked helpers and nothing splices. The constant-seed
    // control (the equivalent range) still renames with the lever off —
    // the lever gates only the invariant-seed extension, never the
    // constant chains. In-range stdout byte-identical.
    const off = compile(SEED_PARAM_GET(8, 2, 8), { opt: "speed", boundsSeedOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const offFn = off.ir!.funcs.find((f) => f.name === "sumFrom")!;
    assert.equal(countCalls(offFn, "rho_array_get_unchecked"), 0, "the lever off: no access renamed under the seed chain");
    assert.equal(countCalls(offFn, "rho_array_len"), 0, "the lever off: no prelude spelled");
    assert.ok(countCalls(offFn, "rho_array_get") >= 1, "the checked read stays in the loop");
    // The control's seed is a true body constant (`let mut i = 0`) — a
    // caller-passed 0 rides a parameter row and is the invariant-seed
    // shape, which the lever off refuses.
    const control = compile(SEED_WHILE(8, 8), { opt: "speed", boundsSeedOpt: false });
    assert.equal(control.ok, true, JSON.stringify(control.diagnostics));
    const controlFn = control.ir!.funcs.find((f) => f.name === "sumFrom")!;
    assert.ok(
      countCalls(controlFn, "rho_array_get_unchecked") >= 1,
      "the seed-0 control still renames with the lever off",
    );
    const cured = compile(SEED_PARAM_GET(8, 2, 8), { opt: "speed" });
    assert.equal(cured.ok, true);
    const a = await runModule(off.wasm!);
    const b = await runModule(cured.wasm!);
    assert.equal(a.out, b.out, "the checked and cured sides print the same bytes");
    assert.equal(a.status, b.status);
    assert.equal(b.live, 0);
  });
});
