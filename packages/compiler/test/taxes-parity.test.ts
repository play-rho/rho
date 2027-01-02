import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
 *  - the RATIO pins: each cured shape of the reference run times at parity
 *    with its direct spelling (bar 1.5x, calibrated min-of-rounds with
 *    rotation; the pre-cure readings are 5.7x / 3.0x / 37x / 1.5x on this
 *    machine class, so the bar bites a refused cure and never an honest
 *    run). The four shapes are the reference record's: the field-path
 *    access read-write and read-only, the monomorphized trait call, and
 *    the parameter-bound loop. Each pin names the record it judges
 *    against — the field-path shapes judge taxes-cure1.json's cured rows,
 *    the trait shape taxes-cure2.json's, the parameter-bound row the
 *    records carry unchanged (its cure, the bounds pass's prelude, has no
 *    switch); the pre-cure family lives in taxes-baseline.json. The A/B
 *    deltas live in the records: lab/results/taxes-baseline.json,
 *    taxes-cure1.json, taxes-cure2.json, taken by lab/taxes-ab.mjs (a
 *    2026-12-30 re-take on the shipped tree re-read every cured row at
 *    parity — 0.97x-1.06x per shape per engine — and the records held;
 *    the 2026-12-31 dated re-takes beside them,
 *    lab/results/taxes-cure1-2026-12-31.json and
 *    taxes-cure2-2026-12-31.json, re-read the same on the
 *    structured-SSA tree under wasmtime 52.0.1 — 0.98x-1.03x per shape
 *    per engine, checksums byte-identical to the predecessor takes).
 *  - the WASMTIME RATIO pins: the same four shapes timed on the reference
 *    runtime when a `wasmtime` answers on PATH — the clocked-spawn
 *    protocol the records took (the module's own WASI monotonic clock
 *    brackets its rep loop, so the process spawn never enters a reading),
 *    the same bar, the same skip laws plus the engines' own (no wasmtime
 *    on PATH skips the leg with the reason named). Skipped cleanly, never
 *    flaked, on every machine the suite rides.
 *  - the SWITCH pins (no walls): the cures' internal A/B switches
 *    (`fieldPathBindOpt`, `traitLeafInlineOpt`) are load-bearing — the off
 *    value compiles the pre-cure shape (the leaf call stays, the field
 *    path re-walks per access) — so the records' baseline state is one
 *    this compiler can still produce.
 *
 * The IR-review rows (the acceptance's other half) live with their cures:
 * the field-path access's one-load local spelling is field-path-bind.test.ts's
 * instruction-sequence equality, the monomorphized leaf's no-call/no-retain/
 * no-release review is leaf-borrow-inline.test.ts's IR-review describe (the
 * generic leaf and the numeric stack's own trait spelling both), and the
 * parameter-bounded loop's one-time prelude — the guard outside the loop,
 * no checked access per element — is oir-bounds.test.ts's parameter-bound
 * pin.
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

// The read-only field-path shapes: the accumulation resets per pass so
// the checksum stays one pass's sum (reps-independent), matching the
// reference record's fieldPathReadOnly reading.
const FIELD_PATH_RO = `
${FIELD_HELP}
fn main() -> i32 {
  let n = ${N};
  let y = filled(n, 1.25);
  let mut s: f32 = 0.0;
  let mut r = 0;
  while r < ${REPS} {
    s = 0.0;
    let mut i = 0;
    while i < n {
      s = s + y.data[i];
      i += 1;
    }
    r += 1;
  }
  let ck: i64 = s.toBits() as i64;
  println("ck=\${ck}");
  0
}
`;

const FIELD_LOCAL_RO = `
${FIELD_HELP}
fn main() -> i32 {
  let n = ${N};
  let y = filled(n, 1.25);
  let mut yv = y.data;
  let mut s: f32 = 0.0;
  let mut r = 0;
  while r < ${REPS} {
    s = 0.0;
    let mut i = 0;
    while i < n {
      s = s + yv[i];
      i += 1;
    }
    r += 1;
  }
  let ck: i64 = s.toBits() as i64;
  println("ck=\${ck}");
  0
}
`;

// The parameter-bound shapes: the bound rides a parameter (the elision
// law's non-length shape — the cure's one-time min-length prelude proves
// it) against the same loop bounded by y.len() (the length shape the
// elision law reads directly).
const PARAM_HELP = `
fn axpyParam(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}

fn axpyLen(mut y: Array[f32], x: Array[f32], alpha: f32) {
  let n = y.len();
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}
`;

const PARAM_PARAM = `
${PARAM_HELP}
fn main() -> i32 {
  let n = ${N};
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let mut r = 0;
  while r < ${REPS} {
    axpyParam(y, x, alpha, n);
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

const PARAM_LEN = `
${PARAM_HELP}
fn main() -> i32 {
  let n = ${N};
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let mut r = 0;
  while r < ${REPS} {
    axpyLen(y, x, alpha);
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

async function timedArm(source: string, name: string, opts?: Parameters<typeof compile>[1]): Promise<TimedArm> {
  const result = compile(source, opts);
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
 * list every round (the numerics harness's round law). The arm shape is
 * the run count only — the V8 arms (TimedArm) and the wasmtime arms (the
 * clocked spawns) ride the same walker. Returns undefined when the churn
 * gate skipped the pin. */
async function interleavedMinOfRounds(
  t: TestContext,
  arms: { run(): number }[],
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

/** One calibrated ratio pin, the house wall-pin law end to end: the
 * checksum law first (one integer or no timing at all), the leak check on
 * both arms, interleaved min-of-rounds with rotation under the churn gate,
 * one re-measure on a breach, and the assert landing only on a clock
 * re-validated quiet. A uniformly slowed machine skips the pin with the
 * gate's named reason; a real regression reds exactly as on a quiet
 * machine. */
async function pinShapeRatio(
  t: TestContext,
  taxArm: TimedArm,
  directArm: TimedArm,
  law: { bar: number; preCure: string; failure: string; record: string },
): Promise<void> {
  assert.equal(taxArm.line(), directArm.line(), `${law.failure}: the tax arm must answer the direct arm's checksum`);
  assert.equal(taxArm.liveObjects(), 0, `${law.failure}: the tax arm runs leak-free`);
  assert.equal(directArm.liveObjects(), 0, `${law.failure}: the direct arm runs leak-free`);
  const probe = () => {
    taxArm.run();
    directArm.run();
  };
  const first = await interleavedMinOfRounds(t, [taxArm, directArm], probe);
  if (first === undefined) return; // the churn gate skipped
  let ratio = first.mins[0]! / first.mins[1]!;
  if (ratio > law.bar) {
    // A breach re-measures once (the pre-cure family reads far above the
    // bar, so noise never reaches it); the assert lands only on a clock
    // re-validated quiet.
    const again = await interleavedMinOfRounds(t, [taxArm, directArm], probe);
    if (again === undefined) return;
    if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings, ...again.readings)) return;
    ratio = Math.min(first.mins[0]!, again.mins[0]!) / Math.min(first.mins[1]!, again.mins[1]!);
  } else if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings)) {
    return;
  }
  assert.ok(
    ratio <= law.bar,
    `${law.failure} reads ${ratio.toFixed(2)}x its direct spelling (bar ${law.bar}; the pre-cure family reads ${law.preCure} — lab/results/taxes-baseline.json; the cured reading this pin judges against lives in ${law.record})`,
  );
}

describe("taxes: the cured shapes ride parity with their direct spellings", () => {
  it(
    "the field-path shape times with the local-binding spelling (the binding cure)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const fieldpath = await timedArm(FIELD_PATH_RW, "fieldpath");
      const local = await timedArm(FIELD_LOCAL_RW, "local");
      await pinShapeRatio(t, fieldpath, local, {
        bar: PARITY_BAR,
        preCure: "5.7x",
        failure: "the field-path shape — the loop-preheader binder has stopped binding this shape",
        record: "lab/results/taxes-cure1.json (the field-path shapes are cure 1's rows)",
      });
    },
  );

  it(
    "the read-only field-path shape times with the local-binding spelling (the binding cure)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const fieldpath = await timedArm(FIELD_PATH_RO, "fieldpath");
      const local = await timedArm(FIELD_LOCAL_RO, "local");
      await pinShapeRatio(t, fieldpath, local, {
        bar: PARITY_BAR,
        preCure: "3.0x",
        failure: "the read-only field-path shape — the loop-preheader binder has stopped binding this shape",
        record: "lab/results/taxes-cure1.json (the field-path shapes are cure 1's rows)",
      });
    },
  );

  it(
    "the parameter-bound shape times with the len-bounded spelling (the min-bound prelude)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const param = await timedArm(PARAM_PARAM, "param");
      const len = await timedArm(PARAM_LEN, "len");
      await pinShapeRatio(t, param, len, {
        bar: PARITY_BAR,
        preCure: "1.5x",
        failure: "the parameter-bound shape — the one-time min-length prelude has stopped proving this loop",
        record: "lab/results/taxes-cure1.json's param-bound row (the prelude carries no switch; taxes-cure2.json holds the same row)",
      });
    },
  );

  it(
    "the monomorphized trait-call shape times with the direct spelling (the flat-leaf inline)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const trait = await timedArm(TRAIT_CALL, "trait");
      const direct = await timedArm(TRAIT_DIRECT, "direct");
      await pinShapeRatio(t, trait, direct, {
        bar: PARITY_BAR,
        preCure: "37x",
        failure: "the trait-call shape — the flat-leaf inline has stopped folding this shape",
        record: "lab/results/taxes-cure2.json (the mono-trait-call shape is cure 2's row)",
      });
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
    // The bound spelling's access calls ride the borrowed-receiver ABI —
    // borrowRecv plus the `_b` body by name — and so does the local-binding
    // spelling's: every access call in either cured build is a borrowed
    // one, and the scalar loops' sites carry the hoisted pointer word in
    // both (the SIMD window loops refuse the hoist wholesale on both —
    // their lane traffic is not a header-neutral kind). The off switch
    // puts the per-access owned walk back: the bound path's sites lose the
    // borrowed receivers and the annotations, and only the plain local's
    // own renamed site stays borrowed.
    const split = (ir: NonNullable<ReturnType<typeof compile>["ir"]>): { borrowed: number; owned: number; hoisted: number } => {
      const main = ir.funcs.find((f) => f.name === "main") ?? ir.funcs[0]!;
      const acc = { borrowed: 0, owned: 0, hoisted: 0 };
      const stack: IrInstr[][] = [main.body];
      while (stack.length > 0) {
        for (const instr of stack.pop()!) {
          if (instr.k === "call" && /rho_(array|bytes|simd)_(get|set|load|store)/.test(instr.func)) {
            if (instr.borrowRecv === true) {
              acc.borrowed += 1;
              assert.ok(instr.func.endsWith("_b"), `a borrowed access rides the no-drop body by name, got ${instr.func}`);
              if (instr.hoistedPtr !== undefined && !instr.func.includes("simd")) acc.hoisted += 1;
            } else {
              acc.owned += 1;
            }
          }
          if (instr.k === "if") stack.push(instr.then, instr.else);
          else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
          else if (instr.k === "switch") for (const c of instr.cases) stack.push(c.body);
          else if (instr.k === "blockScope") stack.push(instr.body);
        }
      }
      return acc;
    };
    const onSplit = split(on.ir!);
    const localSplit = split(local.ir!);
    const offSplit = split(off.ir!);
    assert.equal(onSplit.owned, 0, "every bound-path access rides the borrowed ABI");
    assert.equal(localSplit.owned, 0, "the local-binding spelling rides the same borrowed ABI");
    assert.ok(onSplit.hoisted >= 3, `the bound spelling's scalar sites hoist (got ${onSplit.hoisted})`);
    assert.ok(localSplit.hoisted >= 3, `the local spelling's scalar sites hoist (got ${localSplit.hoisted})`);
    assert.ok(onSplit.borrowed > offSplit.borrowed, "the off switch lowers the accesses through owned temps");
    assert.ok(offSplit.owned >= 2, `the off build's owned walks are back (got ${offSplit.owned})`);
  });
});

// ---------------------------------------------------------------------------
// The wrapper-chain and known-closure pin (the abstraction-free acceptance
// line): a
// wrapper -> core chain folds away and a monomorphic callback — a named fn
// or a non-capturing closure — is spelled into the executed loop directly:
// no indirect call anywhere the loop runs. The fold has two shapes (the
// inliner folds the whole chain into the caller, or the devirtualizer
// specializes the walk per callback) — the reachable-code law below holds
// for both, and the unspecialized walk body's residual indirect call is
// dead code nothing reachable executes.
// ---------------------------------------------------------------------------

const CHAIN_HELP = `
fn mapInto(mut out: Array[f32], src: Array[f32], f: (f32) -> f32) {
  let n = src.len();
  let mut i = 0;
  while i < n {
    out[i] = f(src[i]);
    i += 1;
  }
}

fn zipInto(mut out: Array[f32], a: Array[f32], b: Array[f32], f: (f32, f32) -> f32) {
  let n = a.len();
  let mut i = 0;
  while i < n {
    out[i] = f(a[i], b[i]);
    i += 1;
  }
}
`;

const CHAIN_NAMED = `
${CHAIN_HELP}
fn double(x: f32) -> f32 {
  return x * 2.0;
}

fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 1.5);
  let mut out: Array[f32] = Array.new(n, 0.0);
  mapInto(out, a, double);
  let mut ck: f32 = 0.0;
  let mut i = 0;
  while i < n {
    ck = ck + out[i];
    i += 1;
  }
  print(ck);
  0
}
`;

const CHAIN_CLOSURE = `
${CHAIN_HELP}
fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 1.5);
  let b: Array[f32] = Array.new(n, 2.5);
  let mut out: Array[f32] = Array.new(n, 0.0);
  zipInto(out, a, b, fn(x: f32, y: f32) -> f32 { x + y });
  let mut ck: f32 = 0.0;
  let mut i = 0;
  while i < n {
    ck = ck + out[i];
    i += 1;
  }
  print(ck);
  0
}
`;

/** The call graph's reachable set from `main`, then the indirect-call count
 * over every reachable function — the executed code's law. The unspecialized
 * walk body's residual indirect call is dead code (nothing reachable calls
 * it once the devirtualizer specialized or the inliner folded the chain). */
function reachableIndirectCalls(ir: { funcs: { name: string; body: IrInstr[] }[] }): number {
  const byName = new Map(ir.funcs.map((f) => [f.name, f]));
  const seen = new Set<string>(["main"]);
  const queue = ["main"];
  let indirect = 0;
  while (queue.length > 0) {
    const fn = byName.get(queue.pop()!);
    if (fn === undefined) continue;
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "callIndirect") indirect += 1;
        if (instr.k === "call" && !seen.has(instr.func)) {
          seen.add(instr.func);
          queue.push(instr.func);
        }
        if (instr.k === "if") stack.push(instr.then, instr.else ?? []);
        else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
        else if (instr.k === "switch") for (const c of instr.cases) stack.push(c.body), stack.push(instr.fallback);
        else if (instr.k === "blockScope") stack.push(instr.body);
      }
    }
  }
  return indirect;
}

describe("taxes: the wrapper chains and known closures show direct inlined operations", () => {
  it("a known fn's map walk folds to direct operations — no indirect call in the executed chain", async () => {
    const result = compile(CHAIN_NAMED);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true);
    assert.equal(
      reachableIndirectCalls(result.ir!),
      0,
      "every function reachable from main spells the callback's operations directly",
    );
    // The run answers the doubled sum (the callback ran per element).
    const out = { text: "" };
    const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
      out.text += chunk;
    });
    assert.equal((instance.exports["main"] as () => number)(), 0);
    assert.equal(out.text.trim(), "48.0", "16 cells at 1.5 doubled sum to 48");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a non-capturing closure's zip walk folds to direct operations — no indirect call in the executed chain", async () => {
    const result = compile(CHAIN_CLOSURE);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true);
    assert.equal(
      reachableIndirectCalls(result.ir!),
      0,
      "every function reachable from main spells the closure's operations directly",
    );
    const out = { text: "" };
    const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
      out.text += chunk;
    });
    assert.equal((instance.exports["main"] as () => number)(), 0);
    assert.equal(out.text.trim(), "64.0", "16 pairs of 1.5 + 2.5 sum to 64");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

// ---------------------------------------------------------------------------
// The wasmtime ratio pins: the same four cured shapes against their direct
// spellings on the reference runtime, the parity law held on the second
// engine exactly as the first pins hold it on V8. The protocol is the one
// the records took (lab/numerics/reference.mjs + harness.mjs): each arm is
// a CLOCKED module — its main brackets the rep loop with the WASI
// preview1 monotonic clock and prints `ms=<f64> ck=<i64>` — so the
// measurement is the module's own reading and the process spawn never
// enters it. The rep count is the record's wasmtime count (400): double
// the V8 count, the same checksums. Every run of every arm of a shape
// must answer the one checksum or the pin reds before any timing lands;
// the skip laws are the house wall-pin law (uniform slowdown, saturation,
// churn, one re-measure on a breach, assert only on a re-validated quiet
// clock) plus the engines' own: no wasmtime on PATH skips the leg with
// the reason named. The leak check stays in-process-only — wasmtime
// cannot observe `__rho_live_objects`, the same boundary the parity
// harness's leak law spells.
// ---------------------------------------------------------------------------

/** The reference runtime's rep count for the clocked arms (the records'
 * wasmtime leg took 400; the V8 pins ride 100). */
const WT_REPS = 400;

/** The WASI monotonic-clock seam the clocked arms read (verbatim the
 * numerics harness's spelling: the nanoseconds word is hi*2^32 + lo). */
const WT_CLOCK_HELP = `
extern "wasi_snapshot_preview1" fn clock_time_get(clock_id: i32, precision: i64, time_ptr: i32) -> i32;
import "core/raw";

fn wasiMonotonicNsInto(mut ts: Bytes) -> i64 {
  let err = clock_time_get(1, 1, raw.bytesPtr(ts));
  if err != 0 {
    return 0;
  }
  (raw.load32(raw.bytesPtr(ts) + 4) as i64) * 1024 * 1024 * 4096 + raw.load32(raw.bytesPtr(ts)) as i64
}
`;

/** One clocked driver: the shape's helper and arms wrapped in a main that
 * times its own rep loop with the WASI clock and prints the `ms= ck=`
 * line the spawn parses. */
function clockedDriver(helper: string, init: string[], pass: string[], sum: string[]): string {
  const lines = [];
  lines.push(WT_CLOCK_HELP, "");
  if (helper.trim().length > 0) lines.push(helper, "");
  lines.push("fn main() -> i32 {");
  for (const l of init) lines.push(`  ${l}`);
  lines.push(`  let mut ts = Bytes.new(16);`);
  lines.push(`  let t0 = wasiMonotonicNsInto(ts);`);
  lines.push(`  let mut r = 0;`);
  lines.push(`  while r < ${WT_REPS} {`);
  for (const l of pass) lines.push(`    ${l}`);
  lines.push(`    r += 1;`);
  lines.push(`  }`);
  lines.push(`  let t1 = wasiMonotonicNsInto(ts);`);
  lines.push(`  let ms = (t1 - t0) as f64 / 1000000.0;`);
  lines.push(`  let mut ck: i64 = 0;`);
  for (const l of sum) lines.push(`  ${l}`);
  lines.push('  println("ms=${ms} ck=${ck}");');
  lines.push(`  0`);
  lines.push(`}`);
  return lines.join("\n");
}

// The four shapes' arms, spelled exactly as the records took them
// (lab/numerics/reference.mjs): the same struct and trait helpers the V8
// pins spell, the same init/pass/sum lines, one rep-loop wrapper.
const WT_FIELD_STRUCT = FIELD_HELP;
const WT_FIELD_RW = {
  tax: {
    init: [`let n = ${N};`, `let x: Array[f32] = Array.new(n, 0.5);`, `let mut y = filled(n, 1.25);`, `let alpha: f32 = 1.25;`],
    pass: [`let mut i2 = 0;`, `while i2 < n {`, `  y.data[i2] = y.data[i2] + alpha * x[i2];`, `  i2 += 1;`, `}`],
    sum: [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (y.data[cki].toBits() as i64);`, `  cki += 1;`, `}`],
  },
  direct: {
    init: [`let n = ${N};`, `let x: Array[f32] = Array.new(n, 0.5);`, `let mut y = filled(n, 1.25);`, `let alpha: f32 = 1.25;`],
    pass: [`let mut yv = y.data;`, `let mut i2 = 0;`, `while i2 < n {`, `  yv[i2] = yv[i2] + alpha * x[i2];`, `  i2 += 1;`, `}`],
    sum: [`let mut yv = y.data;`, `let mut cki = 0;`, `while cki < n {`, `  ck = ck + (yv[cki].toBits() as i64);`, `  cki += 1;`, `}`],
  },
};

const WT_FIELD_RO = {
  tax: {
    init: [`let n = ${N};`, `let y = filled(n, 1.25);`, `let mut s: f32 = 0.0;`],
    pass: [`s = 0.0;`, `let mut i2 = 0;`, `while i2 < n {`, `  s = s + y.data[i2];`, `  i2 += 1;`, `}`],
    sum: [`ck = ck + (s.toBits() as i64);`],
  },
  direct: {
    init: [`let n = ${N};`, `let y = filled(n, 1.25);`, `let mut s: f32 = 0.0;`],
    pass: [`let yv = y.data;`, `s = 0.0;`, `let mut i2 = 0;`, `while i2 < n {`, `  s = s + yv[i2];`, `  i2 += 1;`, `}`],
    sum: [`ck = ck + (s.toBits() as i64);`],
  },
};

const WT_TRAIT = {
  tax: {
    init: [
      `let n = ${N};`,
      `let x: Array[f32] = Array.new(n, 0.5);`,
      `let mut y: Array[f32] = Array.new(n, 1.25);`,
      `let alpha: f32 = 1.25;`,
      `let d = F32D { pad: 0 };`,
    ],
    pass: [`axpyD(y, x, alpha, n, d);`],
    sum: [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (y[cki].toBits() as i64);`, `  cki += 1;`, `}`],
  },
  direct: {
    init: [
      `let n = ${N};`,
      `let x: Array[f32] = Array.new(n, 0.5);`,
      `let mut y: Array[f32] = Array.new(n, 1.25);`,
      `let alpha: f32 = 1.25;`,
    ],
    pass: [`let mut i2 = 0;`, `while i2 < n {`, `  y[i2] = y[i2] + alpha * x[i2];`, `  i2 += 1;`, `}`],
    sum: [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (y[cki].toBits() as i64);`, `  cki += 1;`, `}`],
  },
};

const WT_PARAM = {
  tax: {
    helper: `fn axpyParam(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}`,
    init: [`let n = ${N};`, `let x: Array[f32] = Array.new(n, 0.5);`, `let mut y: Array[f32] = Array.new(n, 1.25);`, `let alpha: f32 = 1.25;`],
    pass: [`axpyParam(y, x, alpha, n);`],
    sum: [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (y[cki].toBits() as i64);`, `  cki += 1;`, `}`],
  },
  direct: {
    helper: `fn axpyLen(mut y: Array[f32], x: Array[f32], alpha: f32) {
  let n = y.len();
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}`,
    init: [`let n = ${N};`, `let x: Array[f32] = Array.new(n, 0.5);`, `let mut y: Array[f32] = Array.new(n, 1.25);`, `let alpha: f32 = 1.25;`],
    pass: [`axpyLen(y, x, alpha);`],
    sum: [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (y[cki].toBits() as i64);`, `  cki += 1;`, `}`],
  },
};

/** The wasmtime on PATH, detected once per process ("wasmtime <ver>"),
 * or the named skip reason. The engine-parity harness's own detection
 * law: a missing binary skips the engine leg, it never fails the suite. */
function wasmtimeSkipReason(): string | false {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 15_000 });
  if (probe.error || probe.status !== 0) return "no wasmtime on PATH — the reference-runtime ratio leg needs it (the records' wasmtime leg took the same shape)";
  return false;
}

/** One clocked spawn: run the module once under wasmtime, parse its own
 * `ms=<f64> ck=<i64>` line, answer the module's milliseconds. The spawn
 * wall stays out of the reading by construction (the module clocked
 * itself). */
function runClocked(path: string): { ms: number; ck: string } {
  const proc = spawnSync("wasmtime", ["run", path], { encoding: "utf8", timeout: 120_000 });
  if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
  if (proc.status !== 0) {
    throw new Error(`wasmtime exited with ${proc.status}: ${(proc.stderr ?? "").trim().slice(0, 400)}`);
  }
  const firstLine = (proc.stdout ?? "").trim().split("\n")[0] ?? "";
  const m = /^ms=([0-9.eE+-]+) ck=(-?\d+)$/.exec(firstLine);
  if (m === null) {
    throw new Error(`the clocked line was not 'ms=<f64> ck=<i64>': ${JSON.stringify(firstLine)}`);
  }
  return { ms: Number(m[1]!), ck: m[2]! };
}

/** One clocked arm: the shape's helper pieces and its timed body. */
interface WasmtimeArmSource {
  helper?: string;
  init: string[];
  pass: string[];
  sum: string[];
}

/** One wasmtime ratio pin: the parity law on the reference runtime. The
 * checksum law runs first (every run of every arm answers one integer —
 * asserted inside each spawn), the two arms ride the same interleaved
 * rounds under the churn gate, a breach re-measures once, and the assert
 * lands only on a clock re-validated quiet. */
async function pinWasmtimeRatio(
  t: TestContext,
  shape: { tax: WasmtimeArmSource; direct: WasmtimeArmSource },
  helper: string,
  law: { failure: string; record: string },
): Promise<void> {
  const skip = wasmtimeSkipReason();
  if (skip !== false) {
    t.skip(skip);
    return;
  }
  if (skipOnLoadedMachine(t)) return;
  if (skipOnSaturatedMachine(t)) return;
  const compileArm = (arm: WasmtimeArmSource) => {
    const armHelper = [helper, arm.helper ?? ""].filter((s) => s.trim().length > 0).join("\n");
    const result = compile(clockedDriver(armHelper, arm.init, arm.pass, arm.sum));
    assert.equal(result.ok, true, `${law.failure}: ${JSON.stringify(result.diagnostics)}`);
    assert.ok(result.rcVerify?.ok, `${law.failure}: RC balance must verify`);
    return result.wasm!;
  };
  const dir = mkdtempSync(join(tmpdir(), "rho-taxes-wt-"));
  try {
    const paths = { tax: join(dir, "tax.wasm"), direct: join(dir, "direct.wasm") };
    writeFileSync(paths.tax, compileArm(shape.tax));
    writeFileSync(paths.direct, compileArm(shape.direct));
    const checksum = { value: null as string | null };
    const armAt = (path: string) => ({
      run: () => {
        const out = runClocked(path);
        const line = `ck=${out.ck}`;
        if (checksum.value === null) checksum.value = line;
        assert.equal(line, checksum.value, `${law.failure}: the clocked arms disagree across runs — ${line} vs ${checksum.value}`);
        return out.ms;
      },
    });
    const tax = armAt(paths.tax);
    const direct = armAt(paths.direct);
    const probe = () => {
      tax.run();
      direct.run();
    };
    const first = await interleavedMinOfRounds(t, [tax, direct], probe);
    if (first === undefined) return; // the churn gate skipped
    let ratio = first.mins[0]! / first.mins[1]!;
    if (ratio > 1.5) {
      // A breach re-measures once (the records' pre-cure family reads far
      // above the bar, so noise never reaches it); the assert lands only
      // on a clock re-validated quiet.
      const again = await interleavedMinOfRounds(t, [tax, direct], probe);
      if (again === undefined) return;
      if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings, ...again.readings)) return;
      ratio = Math.min(first.mins[0]!, again.mins[0]!) / Math.min(first.mins[1]!, again.mins[1]!);
    } else if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings)) {
      return;
    }
    assert.ok(
      ratio <= 1.5,
      `${law.failure} reads ${ratio.toFixed(2)}x its direct spelling on wasmtime (bar 1.5; the pre-cure family lives in lab/results/taxes-baseline.json's wasmtime leg; the cured reading this pin judges against lives in ${law.record})`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("taxes: the cured shapes ride parity with their direct spellings on wasmtime", () => {
  it(
    "the field-path shape times with the local-binding spelling on the reference runtime",
    async (t) => {
      await pinWasmtimeRatio(t, WT_FIELD_RW, WT_FIELD_STRUCT, {
        failure: "the wasmtime field-path shape — the loop-preheader binder has stopped binding this shape",
        record: "lab/results/taxes-cure1.json's wasmtime leg (the field-path shapes are cure 1's rows)",
      });
    },
  );

  it(
    "the read-only field-path shape times with the local-binding spelling on the reference runtime",
    async (t) => {
      await pinWasmtimeRatio(t, WT_FIELD_RO, WT_FIELD_STRUCT, {
        failure: "the wasmtime read-only field-path shape — the loop-preheader binder has stopped binding this shape",
        record: "lab/results/taxes-cure1.json's wasmtime leg (the field-path shapes are cure 1's rows)",
      });
    },
  );

  it(
    "the parameter-bound shape times with the len-bounded spelling on the reference runtime",
    async (t) => {
      await pinWasmtimeRatio(t, WT_PARAM, "", {
        failure: "the wasmtime parameter-bound shape — the one-time min-length prelude has stopped proving this loop",
        record: "lab/results/taxes-cure1.json's wasmtime leg, param-bound row (taxes-cure2.json holds the same row)",
      });
    },
  );

  it(
    "the monomorphized trait-call shape times with the direct spelling on the reference runtime",
    async (t) => {
      await pinWasmtimeRatio(t, WT_TRAIT, TRAIT_HELP, {
        failure: "the wasmtime trait-call shape — the flat-leaf inline has stopped folding this shape",
        record: "lab/results/taxes-cure2.json's wasmtime leg (the mono-trait-call shape is cure 2's row)",
      });
    },
  );
});
// ---------------------------------------------------------------------------
// The invariant-seed prelude's ratio pins (the seed-slot chain and the +1
// twin counters — oir/bounds.ts route B's seed extension). The pin reads
// the CURED build (the lever's default on state) against the CHECKED
// build (ProjectOptions.boundsSeedOpt: false) in one interleaved window:
// the cure must keep winning its shapes' measured bands (floor under the
// record's readings, never an absolute wall), so a cure that stops
// firing reds exactly as on a quiet machine. The shapes are the A/B
// record's (lab/seedprelude-ab.mjs; lab/results/seedprelude-*.json): the
// twin-counter copy window (the merge tails' `dst[k] = src[i]`) and the
// census sort row's own plain twin (the copy-back pass the record's row
// rides). The single-receiver reduction walk joins no pin: the
// vectorizer's own min-bound conjunct carries it in both states (the
// record's walk face reads 1.00x — the honest row that states the
// bounds delta is invisible where the vectorizer already widened).
// ---------------------------------------------------------------------------

const SEED_COPYWIN = `
fn copyWindow(mut dst: Array[f32], src: Array[f32], lo: i32, n: i32) -> unit {
  let mut i = lo;
  let mut k = lo;
  while i < n {
    dst[k] = src[i] + 1.0;
    i += 1;
    k += 1;
  }
}

fn main() -> i32 {
  let n = 65536;
  let src: Array[f32] = Array.new(n, 0.5);
  let mut dst: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 200 {
    copyWindow(dst, src, 0, n);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (dst[cki].toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}
`;

const SEED_SORT_TWIN = `
fn mergeSortInto(mut a: Array[f64], mut tmp: Array[f64], lo: i32, hi: i32) -> unit {
  if hi - lo <= 1 {
    return;
  }
  let mid = (lo + hi) / 2;
  mergeSortInto(a, tmp, lo, mid);
  mergeSortInto(a, tmp, mid, hi);
  let mut i = lo;
  let mut j = mid;
  let mut k = lo;
  while i < mid && j < hi {
    if a[i] <= a[j] {
      tmp[k] = a[i];
      i += 1;
    } else {
      tmp[k] = a[j];
      j += 1;
    }
    k += 1;
  }
  while i < mid {
    tmp[k] = a[i];
    i += 1;
    k += 1;
  }
  while j < hi {
    tmp[k] = a[j];
    j += 1;
    k += 1;
  }
  k = lo;
  while k < hi {
    a[k] = tmp[k];
    k += 1;
  }
}

fn main() -> i32 {
  let n = 4096;
  let dataA: Array[f64] = Array.new(n, 1.25);
  let tmp: Array[f64] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 40 {
    mergeSortInto(dataA, tmp, 0, n);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut ckk = 0;
  while ckk < n {
    ck = ck + dataA[ckk].toBits();
    ckk += 1;
  }
  println("ck=\${ck}");
  0
}
`;

/** The seed-cure pin: the cured build must keep its measured win over the
 * checked one — the inverse direction of the parity pins (here the
 * checked arm is the slow side and a cure that stopped firing drops the
 * ratio to 1.0). One re-measure on a breach; the assert lands only on a
 * clock re-validated quiet. */
async function pinSeedCureFloor(
  t: TestContext,
  curedArm: TimedArm,
  checkedArm: TimedArm,
  law: { floor: number; measured: string; failure: string; record: string },
): Promise<void> {
  assert.equal(curedArm.line(), checkedArm.line(), `${law.failure}: the arms must answer one checksum`);
  assert.equal(curedArm.liveObjects(), 0, `${law.failure}: the cured arm runs leak-free`);
  assert.equal(checkedArm.liveObjects(), 0, `${law.failure}: the checked arm runs leak-free`);
  const probe = () => {
    curedArm.run();
    checkedArm.run();
  };
  const first = await interleavedMinOfRounds(t, [curedArm, checkedArm], probe);
  if (first === undefined) return; // the churn gate skipped
  // The ratio reads the CHECKED arm over the CURED one — the cure's win
  // (the win's decay toward 1.0 is the failure this pin exists to see).
  let ratio = first.mins[1]! / first.mins[0]!;
  if (ratio < law.floor) {
    const again = await interleavedMinOfRounds(t, [curedArm, checkedArm], probe);
    if (again === undefined) return;
    if (revalidateWallPin(t, probe, Math.min(...first.readings[0]!), ...first.readings, ...again.readings)) return;
    ratio = Math.min(first.mins[1]!, again.mins[1]!) / Math.min(first.mins[0]!, again.mins[0]!);
  } else if (revalidateWallPin(t, probe, Math.min(...first.readings[0]!), ...first.readings)) {
    return;
  }
  assert.ok(
    ratio >= law.floor,
    `${law.failure}: the cured build reads only ${ratio.toFixed(2)}x its checked state (floor ${law.floor}; the record's reading ${law.measured}) — the seed-slot chain or the twin counters stopped firing this shape; the A/B record lives in ${law.record}`,
  );
}

describe("taxes: the invariant-seed prelude keeps its measured wins", () => {
  it(
    "the twin-counter copy window times under its checked state (the shared-seed chain)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const cured = await timedArm(SEED_COPYWIN, "seed-copywin-cured");
      const checked = await timedArm(SEED_COPYWIN, "seed-copywin-checked", { boundsSeedOpt: false });
      await pinSeedCureFloor(t, cured, checked, {
        floor: 1.8,
        measured: "2.42x",
        failure: "the twin-counter copy window",
        record: "lab/results/seedprelude-<date>.json (lab/seedprelude-ab.mjs is the record's runner)",
      });
    },
  );

  it(
    "the sort twin's copy-back pass times under its checked state (the census sort row's window)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const cured = await timedArm(SEED_SORT_TWIN, "seed-sort-cured");
      const checked = await timedArm(SEED_SORT_TWIN, "seed-sort-checked", { boundsSeedOpt: false });
      await pinSeedCureFloor(t, cured, checked, {
        floor: 1.1,
        measured: "1.21x",
        failure: "the sort twin's copy-back window",
        record: "lab/results/seedprelude-<date>.json (lab/seedprelude-ab.mjs is the record's runner)",
      });
    },
  );
});
