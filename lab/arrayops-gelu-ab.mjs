#!/usr/bin/env node
/**
 * Interleaved A/B for the fused gelu activation row
 * (lab/results/arrayops-gelu-ab.json).
 *
 * The arrayops lane's ndarray cure added `numeric.gelu` (and `silu`) —
 * one fused walk, one read and one write per cell. Before it, the
 * activation had to be spelled as a composition over the surface: two
 * scalar muls, an `exp`-class callback map and an add — five walks and
 * four temporaries per forward. The claims this record holds, in order:
 *
 * 1. the checksum law — both arms print the same wrapping i64
 *    bit-pattern sum of the result's f32 cells: the fused row answers
 *    the composed chain's exact bits (the composed arm spells the row's
 *    own multiply order, `(0.5*a)*(1+erf(a*norm))`, so the only
 *    difference is the walk count);
 * 2. the leak law — `__rho_live_objects() == 0` after main() returns;
 * 3. the wall — the fused row reads at or under the composed spelling's
 *    min-of-rounds (the within-record ratio is the claim; the absolute
 *    walls are provisional under the sampled load).
 *
 * Both arms compile under THIS tree's compiler (the fused name only
 * exists here, so the comparison is the two spellings' own cost — the
 * same compiler both sides). Per round the harness re-instantiates the
 * arm's module and calls main() once (5 gelu forwards over [512,1024]
 * f32 activations); the wall includes the module's instantiate, the
 * same overhead both arms ride.
 *
 * Usage: node lab/arrayops-gelu-ab.mjs [--rounds N] [--out <path>]
 */

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import os from "node:os";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    out: { type: "string", default: join(REPO, "lab/results/arrayops-gelu-ab.json") },
  },
});

const ROUNDS = Number(args.values.rounds);
const load0 = os.loadavg();

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);
const { diskResolver } = await import(pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href);
const { repoDependencyTable } = await import(pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href);
const SCOPES = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();
const instantiateRho = compiler.instantiateRho;

const N = 512;
const C = 1024;
const REPS = 5;

const PAYLOAD = `fn payload(k: i32) -> f32 {
  let x = (k % 97) as f32;
  return (x * 0.031 - 1.5) * ((k % 13) as f32 * 0.5 + 0.25);
}`;

function armSource(geluPass) {
  return `import "ndarray/array";
import "ndarray/numeric";
import "std/math";

${PAYLOAD}

fn erfCell(v: f32) -> f32 {
  return math.erf(v as f64) as f32;
}

fn main() -> i32 {
  let mut cells: Array[f32] = Array.new(${N * C}, 0.0);
  let mut k = 0;
  while k < ${N * C} {
    cells[k] = payload(k);
    k += 1;
  }
  let acts = match array.fromElements[f32](cells, [${N}, ${C}]) {
    Ok(v) => v,
    Err(_) => return 1,
  };
  let mut ck: i64 = 0;
  let mut rep = 0;
  while rep < ${REPS} {
${geluPass}
    let cs = match array.toArray(g) { Ok(v) => v, Err(_) => return 7 };
    let mut rx: i64 = 0;
    let mut i = 0;
    while i < cs.len() {
      rx = rx ^ (cs[i].toBits() as i64);
      i += 1;
    }
    ck = ck + rx;
    rep += 1;
  }
  print("ck \${ck}\\n");
  return 0;
}
`;
}

// The composed spelling: five walks, four temporaries per forward, the
// row's own multiply order spelled through the surface's pieces.
const COMPOSED = armSource(`    let t = match numeric.mulScalar(acts, 0.70710678118654752440) { Ok(v) => v, Err(_) => return 2 };
    let e = match numeric.map(t, erfCell) { Ok(v) => v, Err(_) => return 3 };
    let s = match numeric.addScalar(e, 1.0) { Ok(v) => v, Err(_) => return 4 };
    let h = match numeric.mulScalar(acts, 0.5) { Ok(v) => v, Err(_) => return 5 };
    let g = match numeric.mul(h, s) { Ok(v) => v, Err(_) => return 6 };`);

// The fused spelling: one walk, one read and one write per cell.
const FUSED = armSource(`    let g = match numeric.gelu(acts) { Ok(v) => v, Err(_) => return 2 };`);

function compileArm(src, tag) {
  const compiled = compiler.compileProject(src, {
    path: `/arrayops-gelu-ab/${tag}.rho`,
    scopes: SCOPES,
    resolve: RESOLVE,
  });
  if (!compiled.result.ok) {
    console.error(`${tag}: compile failed`);
    for (const d of compiled.result.diagnostics.slice(0, 6)) {
      console.error(`  ${d.code}: ${d.message}`);
    }
    process.exit(1);
  }
  return compiled.result.wasm;
}

const composedWasm = compileArm(COMPOSED, "composed");
const fusedWasm = compileArm(FUSED, "fused");

async function runArm(wasm) {
  let out = "";
  const inst = await instantiateRho(wasm, (text, fd) => {
    if (fd === 1) out += text;
    return text.length;
  });
  const exit = inst.exports.main();
  const live = inst.exports.__rho_live_objects();
  return { out, exit, live };
}

// -- the checksum + leak gate: one run per arm before any wall is read --

const gateComposed = await runArm(composedWasm);
const gateFused = await runArm(fusedWasm);
if (gateComposed.exit !== 0 || gateFused.exit !== 0) {
  console.error(`gate: exits ${gateComposed.exit}/${gateFused.exit}`);
  process.exit(1);
}
const ckOf = (text) => {
  const m = /ck (-?\d+)/.exec(text);
  return m === undefined ? undefined : m[1];
};
const composedCk = ckOf(gateComposed.out);
const fusedCk = ckOf(gateFused.out);
const composedLive = gateComposed.live;
const fusedLive = gateFused.live;
if (composedCk === undefined || fusedCk === undefined) {
  console.error("gate: no checksum lines");
  process.exit(1);
}
if (composedCk !== fusedCk) {
  console.error(`CHECKSUM MISMATCH: composed ${composedCk}, fused ${fusedCk}`);
  process.exit(1);
}
if (composedLive !== 0 || fusedLive !== 0) {
  console.error(`LEAK: live objects composed ${composedLive}, fused ${fusedLive}`);
  process.exit(1);
}
console.log(`checksum law holds (${composedCk}); leak law holds (0 live objects both arms)`);

// -- the interleaved rounds ---------------------------------------------------

const composedTimes = [];
const fusedTimes = [];
for (let round = 0; round < ROUNDS; round++) {
  {
    const t0 = performance.now();
    const r = await runArm(composedWasm);
    const t1 = performance.now();
    if (ckOf(r.out) !== composedCk) {
      console.error("composed checksum drifted mid-record");
      process.exit(1);
    }
    composedTimes.push(t1 - t0);
  }
  {
    const t0 = performance.now();
    const r = await runArm(fusedWasm);
    const t1 = performance.now();
    if (ckOf(r.out) !== fusedCk) {
      console.error("fused checksum drifted mid-record");
      process.exit(1);
    }
    fusedTimes.push(t1 - t0);
  }
}

const minOf = (xs) => Math.min(...xs);
const record = {
  name: "arrayops-gelu-ab",
  date: new Date().toISOString(),
  note:
    "ndarray numeric.gelu (the fused activation row) vs the hand-composed mulScalar+map(erf)+addScalar+mulScalar+mul spelling; f32 [512,1024] activations, 5 forwards per round; the composed arm spells the row's own multiply order so the checksum law can hold — the only difference is the walk count; both arms compiled by this tree's compiler, interleaved rounds in one process, min-of-rounds; each round re-instantiates the module and calls main once, so the wall carries the instantiate overhead both arms ride equally; the checksum and leak laws hold before the walls are read (see gate) — the within-record ratio is the claim, the absolute walls provisional under the sampled load",
  shape: { rows: N, cols: C, reps: REPS, rounds: ROUNDS },
  gate: { checksum: composedCk, liveObjects: { composed: composedLive, fused: fusedLive } },
  loadAvg: { atStart: load0, atEnd: os.loadavg() },
  composed: {
    roundsMs: composedTimes.map((x) => Math.round(x * 100) / 100),
    minMs: Math.round(minOf(composedTimes) * 100) / 100,
  },
  fused: {
    roundsMs: fusedTimes.map((x) => Math.round(x * 100) / 100),
    minMs: Math.round(minOf(fusedTimes) * 100) / 100,
  },
  ratioFusedOverComposed: Math.round((minOf(fusedTimes) / minOf(composedTimes)) * 1000) / 1000,
};

writeFileSync(args.values.out, `${JSON.stringify(record, null, 2)}\n`);
console.log(
  `composed min ${record.composed.minMs} ms, fused min ${record.fused.minMs} ms, ratio ${record.ratioFusedOverComposed}x`,
);
console.log(`record: ${args.values.out}`);
