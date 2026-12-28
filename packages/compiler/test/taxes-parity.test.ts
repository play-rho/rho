import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho, type IrInstr } from "../src/index.js";
import {
  churnReading,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";

/**
 * The abstraction taxes' parity pin — the reference shapes, timed
 * live against their direct spellings under the house wall-pin law.
 *
 * The two cures this suite owns:
 *  - the field-path element-access binding (lower/fieldbind.ts): a loop
 *    whose body indexes through a struct field path of a place binds the
 *    path once into a loop-preheader local, so `y.data[i]` lowers to the
 *    code `yv[i]` makes;
 *  - the monomorphized trait leaf's flat inline (inline.ts): a trait impl
 *    method leaf with array arguments inlines at its borrowed-receiver
 *    site, its parameters substituting the caller's own slots — no frame,
 *    no region, no RC traffic.
 *
 * The pins:
 *  - the RATIO pins: each cured shape times at parity with its direct
 *    spelling (bar 1.5x, calibrated min-of-rounds with rotation; the
 *    pre-cure readings are 5.7x / 37x on this machine class, so the bar
 *    bites a refused cure and never an honest run). The A/B deltas and the
 *    wasmtime leg live in the records: lab/results/taxes-baseline.json,
 *    taxes-cure1.json, taxes-cure2.json, taken by lab/taxes-ab.mjs.
 *  - the SWITCH pins (no walls): the cures' internal A/B switches
 *    (`fieldPathBindOpt`, `traitLeafInlineOpt`) are load-bearing — the off
 *    value compiles the pre-cure shape (the leaf call stays, the field
 *    path re-walks per access) — so the records' baseline state is one
 *    this compiler can still produce.
 *
 * The checksum law runs across every arm of a shape before any timing: the
 * arms answer one integer or the test reds — a divergence is a bug, never
 * a rounding story.
 */

// ---------------------------------------------------------------------------
// The reference shapes (the A/B record's arms, spelled as whole programs).
// ---------------------------------------------------------------------------

const N = 65536;
const REPS = 100;

const FIELD_HELP = `
struct Buf {
  data: Array[f32],
}

fn filled(n: i32, v: f32) -> Buf {
  Buf { data: Array.new(n, v) }
}
`;

const FIELD_PATH_RW = `
${FIELD_HELP}
fn main() -> i32 {
  let n = ${N};
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.25);
  let alpha: f32 = 1.25;
  let mut r = 0;
  while r < ${REPS} {
    let mut i = 0;
    while i < n {
      y.data[i] = y.data[i] + alpha * x[i];
      i += 1;
    }
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y.data[k].toBits() as i64);
    k += 1;
  }
  println("ck=\${ck}");
  0
}
`;

const FIELD_LOCAL_RW = `
${FIELD_HELP}
fn main() -> i32 {
  let n = ${N};
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y = filled(n, 1.25);
  let alpha: f32 = 1.25;
  let mut yv = y.data;
  let mut r = 0;
  while r < ${REPS} {
    let mut i = 0;
    while i < n {
      yv[i] = yv[i] + alpha * x[i];
      i += 1;
    }
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (yv[k].toBits() as i64);
    k += 1;
  }
  println("ck=\${ck}");
  0
}
`;

const TRAIT_HELP = `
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
`;

const TRAIT_CALL = `
${TRAIT_HELP}
fn main() -> i32 {
  let n = ${N};
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let d = F32D { pad: 0 };
  let mut r = 0;
  while r < ${REPS} {
    axpyD(y, x, alpha, n, d);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y[k].toBits() as i64);
    k += 1;
  }
  println("ck=\${ck}");
  0
}
`;

const TRAIT_DIRECT = `
fn main() -> i32 {
  let n = ${N};
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let mut r = 0;
  while r < ${REPS} {
    let mut i = 0;
    while i < n {
      y[i] = y[i] + alpha * x[i];
      i += 1;
    }
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y[k].toBits() as i64);
    k += 1;
  }
  println("ck=\${ck}");
  0
}
`;

// ---------------------------------------------------------------------------
// The timed arms.
// ---------------------------------------------------------------------------

interface TimedArm {
  run(): number;
  line(): string;
  liveObjects(): number;
}

async function timedArm(source: string, name: string): Promise<TimedArm> {
  const result = compile(source);
  if (!result.ok) {
    throw new Error(`${name} failed to compile: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
  }
  assert.ok(result.rcVerify?.ok, `${name}: RC balance must verify`);
  const out = { text: "" };
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out.text += chunk;
  });
  return {
    run: () => {
      const t0 = performance.now();
      const rc = Number((instance.exports["main"] as () => unknown)());
      const ms = performance.now() - t0;
      assert.equal(rc, 0, `${name}: main returned ${rc}`);
      return ms;
    },
    line: () => out.text.trim().split("\n").pop() ?? "",
    liveObjects: () => Number((instance.exports["__rho_live_objects"] as () => unknown)()),
  };
}

/** Interleaved min-of-rounds over the arms, the rotation walking the whole
 * list every round (the numerics harness's round law). Returns undefined
 * when the churn gate skipped the pin. */
async function interleavedMinOfRounds(
  t: TestContext,
  arms: TimedArm[],
  probe: () => void,
): Promise<{ mins: number[]; readings: number[][] } | undefined> {
  for (const arm of arms) {
    arm.run();
    arm.run();
  }
  const gate = churnReading(probe);
  if (skipWallPin(t, gate)) return undefined;
  const mins = arms.map(() => Infinity);
  const readings = arms.map(() => [] as number[]);
  let counted = 0;
  let attempts = 0;
  while (counted < 3 && attempts < 12) {
    attempts += 1;
    const rot = attempts % arms.length;
    const rotated = [...arms.keys()].slice(rot).concat([...arms.keys()].slice(0, rot));
    for (const n of rotated) {
      const ms = arms[n]!.run();
      mins[n] = Math.min(mins[n]!, ms);
      readings[n]!.push(ms);
    }
    counted += 1;
  }
  return { mins, readings };
}

// ---------------------------------------------------------------------------
// The ratio pins.
// ---------------------------------------------------------------------------

const PARITY_BAR = 1.5;

describe("taxes: the cured shapes ride parity with their direct spellings", () => {
  it(
    "the field-path shape times with the local-binding spelling (the binding cure)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const fieldpath = await timedArm(FIELD_PATH_RW, "fieldpath");
      const local = await timedArm(FIELD_LOCAL_RW, "local");
      // The checksum law first: one integer or no timing at all.
      assert.equal(fieldpath.line(), local.line(), "the field-path arm must answer the local arm's checksum");
      assert.equal(fieldpath.liveObjects(), 0, "the field-path arm runs leak-free");
      assert.equal(local.liveObjects(), 0, "the local arm runs leak-free");
      const probe = () => {
        fieldpath.run();
        local.run();
      };
      const first = await interleavedMinOfRounds(t, [fieldpath, local], probe);
      if (first === undefined) return; // the churn gate skipped
      const fpMin = first.mins[0]!;
      const localMin = first.mins[1]!;
      let ratio = fpMin / localMin;
      if (ratio > PARITY_BAR) {
        // A breach re-measures once (the pre-cure family reads 5.7x here,
        // so noise never reaches the bar); the assert lands only on a
        // clock re-validated quiet.
        const again = await interleavedMinOfRounds(t, [fieldpath, local], probe);
        if (again === undefined) return;
        if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings, ...again.readings)) return;
        ratio = Math.min(fpMin, again.mins[0]!) / Math.min(localMin, again.mins[1]!);
      } else if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings)) {
        return;
      }
      assert.ok(
        ratio <= PARITY_BAR,
        `the field-path shape reads ${ratio.toFixed(2)}x its local-binding spelling (bar ${PARITY_BAR}; the pre-cure family reads 5.7x — lab/results/taxes-baseline.json) — the loop-preheader binder has stopped binding this shape`,
      );
    },
  );

  it(
    "the monomorphized trait-call shape times with the direct spelling (the flat-leaf inline)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const trait = await timedArm(TRAIT_CALL, "trait");
      const direct = await timedArm(TRAIT_DIRECT, "direct");
      assert.equal(trait.line(), direct.line(), "the trait arm must answer the direct arm's checksum");
      assert.equal(trait.liveObjects(), 0, "the trait arm runs leak-free");
      assert.equal(direct.liveObjects(), 0, "the direct arm runs leak-free");
      const probe = () => {
        trait.run();
        direct.run();
      };
      const first = await interleavedMinOfRounds(t, [trait, direct], probe);
      if (first === undefined) return;
      const traitMin = first.mins[0]!;
      const directMin = first.mins[1]!;
      let ratio = traitMin / directMin;
      if (ratio > PARITY_BAR) {
        const again = await interleavedMinOfRounds(t, [trait, direct], probe);
        if (again === undefined) return;
        if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings, ...again.readings)) return;
        ratio = Math.min(traitMin, again.mins[0]!) / Math.min(directMin, again.mins[1]!);
      } else if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings)) {
        return;
      }
      assert.ok(
        ratio <= PARITY_BAR,
        `the trait-call shape reads ${ratio.toFixed(2)}x its direct spelling (bar ${PARITY_BAR}; the pre-cure family reads 37x — lab/results/taxes-baseline.json) — the flat-leaf inline has stopped folding this shape`,
      );
    },
  );
});

// ---------------------------------------------------------------------------
// The switch pins (no walls): the A/B records' baseline state is one this
// compiler still produces.
// ---------------------------------------------------------------------------

/** Every `call` instruction in the compiled IR naming `func`. */
function callsIn(ir: { funcs: { body: IrInstr[] }[] }, func: string): number {
  let n = 0;
  const stack: IrInstr[][] = ir.funcs.map((f) => f.body);
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call" && instr.func === func) n += 1;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "switch") for (const c of instr.cases) stack.push(c.body), stack.push(instr.fallback);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return n;
}

/** Main's element-access calls that ride the borrowed ABI (`borrowRecv`):
 * the bound field spelling and the local-binding spelling both ride it; the
 * off-switch spelling lowers the receiver through an owned per-access temp
 * instead. */
function borrowedAccessCalls(ir: { funcs: { name: string; body: IrInstr[] }[] }): number {
  let n = 0;
  const main = ir.funcs.find((f) => f.name === "main") ?? ir.funcs[0]!;
  const stack: IrInstr[][] = [main.body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call" && instr.borrowRecv === true && /rho_(array|bytes)_(get|set)/.test(instr.func)) n += 1;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "switch") for (const c of instr.cases) stack.push(c.body);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return n;
}

describe("taxes: the A/B switches are load-bearing", () => {
  it("traitLeafInlineOpt off keeps the leaf calls the flat path folds", () => {
    const on = compile(TRAIT_CALL);
    const off = compile(TRAIT_CALL, { traitLeafInlineOpt: false });
    assert.equal(on.ok && off.ok, true);
    assert.equal(callsIn(on.ir!, "F32D__load"), 0, "the cured spelling folds every load leaf");
    assert.equal(callsIn(on.ir!, "F32D__store"), 0, "the cured spelling folds every store leaf");
    assert.ok(callsIn(off.ir!, "F32D__load") > 0, "the off switch keeps the load leaf a call");
    assert.ok(callsIn(off.ir!, "F32D__store") > 0, "the off switch keeps the store leaf a call");
  });

  it("fieldPathBindOpt off lowers the accesses through owned temps", () => {
    const on = compile(FIELD_PATH_RW);
    const off = compile(FIELD_PATH_RW, { fieldPathBindOpt: false });
    const local = compile(FIELD_LOCAL_RW);
    assert.equal(on.ok && off.ok && local.ok, true);
    // The bound spelling's access calls ride the borrowed binding (the
    // same ABI the local-binding spelling's calls ride); the off switch
    // puts the per-access owned walk back, and the borrowed receivers go.
    const onBorrowed = borrowedAccessCalls(on.ir!);
    const localBorrowed = borrowedAccessCalls(local.ir!);
    const offBorrowed = borrowedAccessCalls(off.ir!);
    assert.equal(onBorrowed, localBorrowed, "the bound field spelling rides the ABI the local spelling rides");
    assert.ok(offBorrowed < onBorrowed, "the off switch lowers the accesses through owned temps");
  });
});
