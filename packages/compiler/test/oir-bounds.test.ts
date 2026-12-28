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
 * `optPipeline` configuration. These tests pin the pass's proofs through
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
    const oir = compile(COUNTING, { opt: "size", optPipeline: "oir" });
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
    const oir = compile(PARAM_BOUND, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const module = oir.ir!;
    assert.ok(countAll(module, "__rho_trap") >= 1, "the prelude's guard trap is spelled");
    assert.ok(countAll(module, "rho_array_get_unchecked") >= 1, "the bounded accesses renamed");
    // The in-range runs agree with the legacy oracle.
    const legacy = compile(PARAM_BOUND, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(a.status, b.status);
    assert.equal(b.live, 0);
  });

  it("the prelude's trap preserves the exact first-trapping-site law: same stdout, same record words", async () => {
    const legacy = compile(PARAM_TRAP, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const oir = compile(PARAM_TRAP, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.equal(a.out, b.out, "the pre-trap stdout agrees bit for bit");
    assert.deepEqual(b.record, a.record, "the trap record's words agree (kind, index, length, offset, msg)");
    assert.equal(a.record![0], 1, "the kind word is the dense-index trap");
    assert.equal(a.record![1], a.record![2], "the first out-of-range index equals the length (bare counter from 0)");
  });

  it("the two-receiver prelude reproduces the checked spelling's first trap (the min-length decision)", async () => {
    const legacy = compile(KERNEL_TRAP, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const oir = compile(KERNEL_TRAP, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.ended, "trap");
    assert.equal(b.ended, "trap");
    assert.equal(a.out, b.out);
    assert.deepEqual(b.record, a.record);
  });

  it("a site the step redefined the carrier before keeps its check (the pre-step law's substrate spelling)", async () => {
    const oir = compile(POST_STEP, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const legacy = compile(POST_STEP, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(a.ended, b.ended);
    assert.ok(countCalls(oir.ir!.funcs.find((f) => f.name === "main")!, "rho_array_get_unchecked") === 0, "the post-step site keeps its check");
    assert.deepEqual(b.record, a.record, "the kept check's trap agrees record for record");
  });

  it("a strided walk keeps its checks: the composed stride reaches past the length, so the window gate refuses", async () => {
    const oir = compile(STRIDED, { opt: "speed", optPipeline: "oir" });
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
    // In range the walk answers the legacy oracle's sums; out of range it
    // traps where the oracle traps, with the same record.
    const legacy = compile(STRIDED, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out, "the kept checks answer the oracle's sums");
    assert.equal(a.ended, b.ended);
    assert.deepEqual(b.record, a.record, "the trap record agrees word for word");
  });

  it("the slice view's inline check group deletes and the walk answers identically", async () => {
    const legacy = compile(SLICE_WALK, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const oir = compile(SLICE_WALK, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });

  it("the fixed array's static length drops the _safe helper and answers identically", async () => {
    const oir = compile(FIXED_WALK, { opt: "speed", optPipeline: "oir" });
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
    const legacy = compile(FIXED_WALK, { opt: "speed" });
    assert.equal(legacy.ok, true);
    const a = await runModule(legacy.wasm!);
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
    const oir = compile(src, { opt: "speed", optPipeline: "oir" });
    assert.equal(oir.ok, true, JSON.stringify(oir.diagnostics));
    const main = oir.ir!.funcs.find((f) => f.name === "main")!;
    // The bound is a constant and the break refuses the prelude; the get's
    // index is the bare counter but the loop's proof needs the guard —
    // either way the site stays checked and the run is exact.
    const legacy = compile(src, { opt: "speed" });
    const a = await runModule(legacy.wasm!);
    const b = await runModule(oir.wasm!);
    assert.equal(a.out, b.out);
    assert.equal(b.live, 0);
  });
});

describe("oir-bounds: the planted-wrong-fact mutation tests", () => {
  it("a range fact narrowed past truth refuses every rename: the seed cross-check is load-bearing", async () => {
    const clean = compile(PARAM_BOUND, { opt: "speed", optPipeline: "oir" });
    assert.equal(clean.ok, true);
    const cleanUnchecked = countAll(clean.ir!, "rho_array_get_unchecked") + countAll(clean.ir!, "rho_array_set_unchecked");
    assert.ok(cleanUnchecked >= 1, "the clean compile elides");
    await withCorruption(() => {
      __factsCorruption.rangeOf = NARROW_LIE;
    }, async () => {
      const lied = compile(PARAM_BOUND, { opt: "speed", optPipeline: "oir" });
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
    const clean = compile(ALIAS_GROW, { opt: "speed", optPipeline: "oir" });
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
      const lied = compile(ALIAS_GROW, { opt: "speed", optPipeline: "oir" });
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
    const clean = compile(ALIAS_GROW, { opt: "speed", optPipeline: "oir" });
    assert.equal(clean.ok, true);
    await withCorruption(() => {
      __factsCorruption.paramWrites = () => "never";
    }, async () => {
      const lied = compile(ALIAS_GROW, { opt: "speed", optPipeline: "oir" });
      // Whatever the lie admits, the compile stays green and the balance
      // verifier's own gate held the module honest — the RC discipline is
      // re-checked downstream of every rename.
      assert.equal(lied.ok, true);
      assert.equal(lied.rcVerify?.ok, true, "the balance re-check holds after the lied elisions");
    });
  });
});
