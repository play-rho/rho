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
 * The wrapper-chain parity pin — the census's wrapper-chain gap held live,
 * beside the taxes-parity file's shapes (the same house wall-pin law, the
 * same bar, the same skip-and-re-measure discipline).
 *
 * The chain the census names (the numerics census's `wrapper-chain` gap):
 * a library call's own overhead — the wrapper's shape checks, the moved
 * arguments' dup/release chain, a core call the inliner declined — is the
 * measured cost of the row. The lane's cures answer it: the borrowed
 * region binding (inline.ts, `borrowBindings`) deletes the moved
 * arguments' per-call dup/release, and the body budget measures the
 * pass-entry callee (40 at entry, eligibility frozen against the
 * mid-fixpoint cascade) so the wrapper-to-core chain splices into the
 * caller's loop instead of ending at a declined core call.
 *
 * The shape: a per-element core call sized into the band the old constant
 * refused (38 instructions at entry — inside 40, past 30), behind a
 * wrapper whose shape checks and moved array arguments ride every call.
 * Spelled whole (no lab imports, the test-suite convention): the cured
 * build folds the chain into main's loop and the pin reads 1.00x its
 * direct spelling; the refused build — the pre-re-measure gate — keeps
 * the per-element call and read 3.9x on this machine class
 * (lab/results/wrapperchain-budget-curve.json holds the census rows'
 * own before/after readings; lab/results/wrapperchain-cure.json holds
 * the lane's A/B against the pre-lane tree).
 *
 * The pins:
 *  - the RATIO pin (V8): the chained shape times within 1.5x of its
 *    direct spelling — checksum law first, interleaved min-of-rounds
 *    with rotation under the churn gate, one re-measure on a breach, the
 *    assert landing only on a clock re-validated quiet;
 *  - the WASMTIME RATIO pin: the same shape on the reference runtime
 *    through the clocked-spawn protocol (no wasmtime on PATH skips the
 *    leg with the reason named);
 *  - the FOLD pin (no walls): main holds zero calls to the chain's core —
 *    the mechanism the ratio rides, asserted directly so a silently
 *    refused chain reds here even on a machine whose walls skip.
 */

const N = 4096;
const REPS = 400;

const CHAIN_HELP = `
fn scaleCore(a: Array[f32], i: i32, k: f32) -> f32 {
  let x = a[i];
  let y = x * k;
  let z = y + x / 2;
  let w = z - y / 4;
  let p = w + y / 8;
  let q = p - z / 16;
  let r = q * 2 - w;
  return r + q - p;
}

fn scaleInto(mut out: Array[f32], a: Array[f32], k: f32) -> bool {
  if out.len() != a.len() {
    return false;
  }
  let n = a.len();
  let mut i = 0;
  while i < n {
    out[i] = scaleCore(a, i, k);
    i += 1;
  }
  true
}
`;

const CHAIN_TAX = `
${CHAIN_HELP}
fn main() -> i32 {
  let n = ${N};
  let a: Array[f32] = Array.new(n, 1.25);
  let mut out: Array[f32] = Array.new(n, 0.0);
  let k: f32 = 2.5;
  let mut r = 0;
  let mut ok = true;
  while r < ${REPS} {
    if !scaleInto(out, a, k) { ok = false; }
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (out[i].toBits() as i64);
    i += 1;
  }
  println("ck=\${ck} ok=\${ok}");
  0
}
`;

const CHAIN_DIRECT = `
fn main() -> i32 {
  let n = ${N};
  let a: Array[f32] = Array.new(n, 1.25);
  let mut out: Array[f32] = Array.new(n, 0.0);
  let k: f32 = 2.5;
  let mut r = 0;
  while r < ${REPS} {
    let mut i = 0;
    while i < n {
      let x = a[i];
      let y = x * k;
      let z = y + x / 2;
      let w = z - y / 4;
      let p = w + y / 8;
      let q = p - z / 16;
      let r2 = q * 2 - w;
      out[i] = r2 + q - p;
      i += 1;
    }
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (out[i].toBits() as i64);
    i += 1;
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

const PARITY_BAR = 1.5;

// ---------------------------------------------------------------------------
// The ratio pins.
// ---------------------------------------------------------------------------

/** One calibrated ratio pin, the house wall-pin law end to end (the
 * taxes-parity file's shape). */
async function pinShapeRatio(t: TestContext, taxArm: TimedArm, directArm: TimedArm, law: { bar: number; preCure: string; failure: string; record: string }): Promise<void> {
  assert.equal(taxArm.line().split(" ")[0], directArm.line(), `${law.failure}: the chained arm must answer the direct arm's checksum`);
  assert.equal(taxArm.liveObjects(), 0, `${law.failure}: the chained arm runs leak-free`);
  assert.equal(directArm.liveObjects(), 0, `${law.failure}: the direct arm runs leak-free`);
  const probe = () => {
    taxArm.run();
    directArm.run();
  };
  const first = await interleavedMinOfRounds(t, [taxArm, directArm], probe);
  if (first === undefined) return; // the churn gate skipped
  let ratio = first.mins[0]! / first.mins[1]!;
  if (ratio > law.bar) {
    const again = await interleavedMinOfRounds(t, [taxArm, directArm], probe);
    if (again === undefined) return;
    if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings, ...again.readings)) return;
    ratio = Math.min(first.mins[0]!, again.mins[0]!) / Math.min(first.mins[1]!, again.mins[1]!);
  } else if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings)) {
    return;
  }
  assert.ok(
    ratio <= law.bar,
    `${law.failure} reads ${ratio.toFixed(2)}x its direct spelling (bar ${law.bar}; the refused-gate family reads ${law.preCure} on this machine class — ${law.record})`,
  );
}

describe("wrapperchain: the chained shape rides parity with its direct spelling", () => {
  it(
    "the wrapper-to-core chain times with the direct spelling (the entry-frozen budget and the borrowed bindings)",
    async (t) => {
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const chain = await timedArm(CHAIN_TAX, "chain");
      const direct = await timedArm(CHAIN_DIRECT, "direct");
      await pinShapeRatio(t, chain, direct, {
        bar: PARITY_BAR,
        preCure: "3.9x",
        failure: "the wrapper-chain shape — the chain stopped folding: the body budget or the entry freeze regressed, or the borrowed bindings stopped deleting the moved-argument chain",
        record: "lab/results/wrapperchain-budget-curve.json's per-row readings; the lane's A/B lives in lab/results/wrapperchain-cure.json",
      });
    },
  );
});

// ---------------------------------------------------------------------------
// The fold pin (no walls): the mechanism the ratio rides.
// ---------------------------------------------------------------------------

/** Every `call` instruction in the compiled IR naming `func`. */
function callsIn(ir: { funcs: { name: string; body: IrInstr[] }[] }, fnName: string, func: string): number {
  let n = 0;
  const fn = ir.funcs.find((f) => f.name === fnName);
  if (fn === undefined) return n;
  const stack: IrInstr[][] = [fn.body];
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

describe("wrapperchain: the chain folds into the caller's loop", () => {
  it("main holds zero calls to the chain's core (the entry-frozen budget splices the whole chain)", () => {
    const result = compile(CHAIN_TAX);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.rcVerify?.ok, true);
    // The core measures 38 at entry — inside the gate — so the entry-frozen
    // eligibility admits it even though its wrapper's splice grew it past
    // the constant mid-fixpoint. The refused-gate shape (the re-measure)
    // kept exactly this call; the pre-re-measure records name it.
    assert.equal(callsIn(result.ir!, "main", "scaleCore"), 0, "the core call the entry budget admitted landed with the wrapper");
    assert.equal(callsIn(result.ir!, "main", "scaleInto"), 0, "the wrapper's own site folded into main's loop");
  });
});

// ---------------------------------------------------------------------------
// The wasmtime ratio pin: the same shape on the reference runtime through
// the clocked-spawn protocol (the taxes-parity file's form): the module
// brackets its rep loop with the WASI monotonic clock and prints
// `ms=<f64> ck=<i64>`, so the process spawn never enters the reading. No
// wasmtime on PATH skips the leg with the reason named.
// ---------------------------------------------------------------------------

const WT_REPS = 400;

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

function wasmtimeSkipReason(): string | false {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 15_000 });
  if (probe.error || probe.status !== 0) return "no wasmtime on PATH — the reference-runtime ratio leg needs it";
  return false;
}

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

describe("wrapperchain: the chained shape rides parity on wasmtime", () => {
  it(
    "the wrapper-to-core chain times with the direct spelling on the reference runtime",
    async (t) => {
      const skip = wasmtimeSkipReason();
      if (skip !== false) {
        t.skip(skip);
        return;
      }
      if (skipOnLoadedMachine(t)) return;
      if (skipOnSaturatedMachine(t)) return;
      const compileArm = (tax: boolean) => {
        const src = tax
          ? clockedDriver(
              CHAIN_HELP,
              [`let n = ${N};`, `let a: Array[f32] = Array.new(n, 1.25);`, `let mut out: Array[f32] = Array.new(n, 0.0);`, `let k: f32 = 2.5;`, `let mut ok = true;`],
              [`if !scaleInto(out, a, k) { ok = false; }`],
              [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (out[cki].toBits() as i64);`, `  cki += 1;`, `}`],
            )
          : clockedDriver(
              "",
              [`let n = ${N};`, `let a: Array[f32] = Array.new(n, 1.25);`, `let mut out: Array[f32] = Array.new(n, 0.0);`, `let k: f32 = 2.5;`],
              [`let mut i2 = 0;`, `while i2 < n {`, `  let x = a[i2];`, `  let y = x * k;`, `  let z = y + x / 2;`, `  let w = z - y / 4;`, `  let p = w + y / 8;`, `  let q = p - z / 16;`, `  let r2 = q * 2 - w;`, `  out[i2] = r2 + q - p;`, `  i2 += 1;`, `}`],
              [`let mut cki = 0;`, `while cki < n {`, `  ck = ck + (out[cki].toBits() as i64);`, `  cki += 1;`, `}`],
            );
        const result = compile(src);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        assert.ok(result.rcVerify?.ok, "RC balance must verify");
        return result.wasm!;
      };
      const dir = mkdtempSync(join(tmpdir(), "rho-wrapperchain-wt-"));
      try {
        const paths = { tax: join(dir, "tax.wasm"), direct: join(dir, "direct.wasm") };
        writeFileSync(paths.tax, compileArm(true));
        writeFileSync(paths.direct, compileArm(false));
        const checksum = { value: null as string | null };
        const armAt = (path: string) => ({
          run: () => {
            const out = runClocked(path);
            const line = `ck=${out.ck}`;
            if (checksum.value === null) checksum.value = line;
            assert.equal(line, checksum.value, `the clocked arms disagree across runs — ${line} vs ${checksum.value}`);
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
        if (first === undefined) return;
        let ratio = first.mins[0]! / first.mins[1]!;
        if (ratio > 1.5) {
          const again = await interleavedMinOfRounds(t, [tax, direct], probe);
          if (again === undefined) return;
          if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings, ...again.readings)) return;
          ratio = Math.min(first.mins[0]!, again.mins[0]!) / Math.min(first.mins[1]!, again.mins[1]!);
        } else if (revalidateWallPin(t, probe, Math.min(...first.readings[1]!), ...first.readings)) {
          return;
        }
        assert.ok(
          ratio <= 1.5,
          `the wrapper-chain shape reads ${ratio.toFixed(2)}x its direct spelling on wasmtime (bar 1.5; the refused-gate family lives in lab/results/wrapperchain-budget-curve.json's wasmtime leg)`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
