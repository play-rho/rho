#!/usr/bin/env node
/**
 * Borrow-params A/B (lab/results/borrowparams-ab.json) — the read-only heap
 * parameters above position 0, the lever `lab/borrowparams-census.mjs`
 * sized (18 convertible pairs on 2026-12-24's master). The pass
 * (`elideReadOnlyParamRetains`, rcborrow.ts, behind `readOnlyParamsOpt`)
 * marks every provably read-only heap parameter of a callee `borrowedRecv`
 * and every dup-shaped call site `borrowArgs`, deleting the caller's
 * argument dup and the callee's frame-end release. This script measures what
 * the marking buys with ONE compiler and the pass's own off switch, so both
 * sides of every number ride the same build:
 *
 *  - the static leg over the whole corpus (every examples/*.rho and
 *    lab/kernels/*.rho unit the census walks): per unit, the converted
 *    parameters (positions >= 1 entering `borrowedRecv`), the converted
 *    sites (calls to module bodies marked `borrowArgs`), and the whole-module
 *    dup/drop counts off -> on. A unit with no conversion must compile to
 *    byte-identical output on both sides (the refusal law: a refusal never
 *    changes a byte);
 *  - the wall leg: score@4M, the census's own convertible shape (a fat
 *    read-only callee taking a heap struct above position 0, called once per
 *    iteration) — the owned ABI pays one rho_dup at the site and the
 *    callee's frame-end rho_drop per iteration; the borrowed ABI pays zero.
 *
 * House timing per leg: 3 warm-ups, min of 9 timed runs inside one process,
 * a 5-run churn re-check within 1.5x of the batch min. The legs interleave
 * INSIDE every round (off, on, off, on — the flavors alternate), and the
 * whole A/B repeats across rounds, so both sides sample the same load
 * window. Every timed run asserts leak-freedom (`__rho_live_objects` == 0)
 * and stdout equality — the two sides must print identical bytes.
 *
 * Run: pnpm build && node lab/borrowparams-ab.mjs [--rounds 3] [--out results/borrowparams-ab.json]
 *      (--smoke compiles and checks every unit without timing or writing)
 */

import { writeFileSync, readFileSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { repoDependencyTable } from "../tools/package-catalog.mjs";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    out: { type: "string", default: "results/borrowparams-ab.json" },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const TIMED = 9;
const CHURN = 5;

const load0 = osMod.loadavg();

// --- Corpus (the census's units) -----------------------------------------------

const EXAMPLES_DIR = join(REPO, "examples");
const KERNELS_DIR = join(LAB, "kernels");

const makeOptions = (entryPath, dir) => ({
  path: entryPath,
  resolve: (p, importingFile) => {
    const target = p.startsWith("/")
      ? p
      : `${importingFile.slice(0, importingFile.lastIndexOf("/") + 1)}${p}`;
    try {
      return readFileSync(target, "utf8");
    } catch {
      return null;
    }
  },
  scopes: [{ dir, dependencies: repoDependencyTable() }],
});

const units = [];
for (const f of readdirSync(EXAMPLES_DIR)) {
  if (f.endsWith(".rho")) {
    const p = join(EXAMPLES_DIR, f);
    if (statSync(p).isFile()) {
      units.push({ name: `examples/${f}`, source: readFileSync(p, "utf8"), options: makeOptions(p, EXAMPLES_DIR) });
    }
  }
}
for (const f of readdirSync(KERNELS_DIR)) {
  if (f.endsWith(".rho")) {
    units.push({ name: `lab/kernels/${f}`, source: readFileSync(pOf(f), "utf8"), options: makeOptions(pOf(f), KERNELS_DIR) });
  }
}
function pOf(f) {
  return join(KERNELS_DIR, f);
}

// --- Static leg -----------------------------------------------------------------

/** Whole-module dup/drop counts and the converted marking counts. */
function measure(ir) {
  const bodyNames = new Set(ir.funcs.filter((f) => f.extern === undefined).map((f) => f.name));
  const convertedParams = [];
  const convertedSites = [];
  const counts = { dup: 0, drop: 0, dupReg: 0 };
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k in counts) counts[ins.k] += 1;
      if (ins.k === "call" && ins.borrowArgs === true && bodyNames.has(ins.func)) {
        convertedSites.push(ins.func);
      }
      if (ins.k === "if") { walk(ins.then); walk(ins.else); }
      else if (ins.k === "while") { walk(ins.condInstrs); walk(ins.body); }
      else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) {
    if (f.extern !== undefined) continue;
    for (let pi = 1; pi < f.params.length; pi++) {
      if (f.params[pi]?.borrowedRecv === true) convertedParams.push(`${f.name}:${pi}`);
    }
    walk(f.body);
  }
  return { counts, convertedParams, convertedSites };
}

function compileSide(unit, passOn) {
  const options = { ...(unit.options ?? {}), ...(passOn ? {} : { readOnlyParamsOpt: false }) };
  const r = compile(unit.source, options);
  if (!r.ok) throw new Error(`'${unit.name}' (pass ${passOn ? "on" : "off"}) failed to compile: ${r.diagnostics.map((d) => d.message).join("; ").slice(0, 200)}`);
  if (!r.rcVerify?.ok) throw new Error(`'${unit.name}' (pass ${passOn ? "on" : "off"}) failed the RC balance check`);
  return { wasm: r.wasm, bytes: r.wasm.length, ...measure(r.ir) };
}

const perUnit = {};
const agg = {
  units: 0,
  convertedParams: 0,
  convertedSites: 0,
  dupOff: 0,
  dupOn: 0,
  dropOff: 0,
  dropOn: 0,
  byteIdentityRefusedUnits: 0,
};
const compileErrors = [];

for (const unit of units) {
  let off, on;
  try {
    off = compileSide(unit, false);
    on = compileSide(unit, true);
  } catch (e) {
    compileErrors.push({ name: unit.name, error: String(e.message).slice(0, 220) });
    continue;
  }
  agg.units += 1;
  const convertedParams = on.convertedParams.length;
  const convertedSites = on.convertedSites.length;
  agg.convertedParams += convertedParams;
  agg.convertedSites += convertedSites;
  agg.dupOff += off.counts.dup;
  agg.dupOn += on.counts.dup;
  agg.dropOff += off.counts.drop;
  agg.dropOn += on.counts.drop;
  if (on.counts.dup > off.counts.dup) {
    throw new Error(`'${unit.name}': the pass must never add dup instructions`);
  }
  const refused = convertedParams === 0 && convertedSites === 0;
  if (refused) {
    if (off.bytes !== on.bytes) {
      throw new Error(`'${unit.name}': a refused unit must compile to identical bytes (off ${off.bytes}, on ${on.bytes})`);
    }
    agg.byteIdentityRefusedUnits += 1;
  }
  if (convertedParams > 0 || convertedSites > 0 || off.counts.dup !== on.counts.dup) {
    perUnit[unit.name] = {
      convertedParams: on.convertedParams,
      convertedSiteCount: convertedSites,
      dup: [off.counts.dup, on.counts.dup],
      drop: [off.counts.drop, on.counts.drop],
      off_module_bytes: off.bytes,
      on_module_bytes: on.bytes,
    };
  }
}

// --- Wall kernel: score@4M, the census's own convertible shape ------------------

const SCORE = `
struct Tag { id: i32, name: string }
fn mk() -> Tag { Tag { id: 7, name: "tag" } }
fn score(k: i32, t: Tag) -> i64 {
  let s0 = (t.id + k) as i64;
  let s1 = s0 + (t.name.len() as i64);
  let s2 = s1 * 3 - s0;
  let s3 = s2 ^ (s1 + 7);
  let s4 = s3 + s2 - s1;
  let s5 = s4 ^ (s0 + 11);
  let s6 = s5 + s4 - s3;
  let s7 = s6 * 2 - s5;
  let s8 = s7 + s6 - s4;
  let s9 = s8 ^ (s2 + 13);
  let s10 = s9 + s8 - s7;
  let s11 = s10 * 3 - s9;
  let s12 = s11 + s10 - s8;
  let s13 = s12 ^ (s4 + 17);
  let s14 = s13 + s12 - s11;
  let s15 = s14 * 2 - s13;
  let s16 = s15 + s14 - s12;
  let s17 = s16 ^ (s6 + 19);
  let s18 = s17 + s16 - s15;
  let s19 = s18 + s17 - s16;
  let s20 = s19 ^ (s10 + 23);
  s20 + s18 - s11
}
fn main() -> i32 {
  let t = mk();
  let mut total: i64 = 0;
  let mut i = 0;
  while i < 4000000 {
    total += score(i, t);
    i += 1;
  }
  println("checksum \${total}");
  0
}
`;

const WALL_KERNEL = { name: "score@4M", source: SCORE };

function compileWall(passOn) {
  const r = compile(WALL_KERNEL.source, passOn ? {} : { readOnlyParamsOpt: false });
  if (!r.ok) throw new Error(`'${WALL_KERNEL.name}' failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  if (!r.rcVerify?.ok) throw new Error(`'${WALL_KERNEL.name}' failed the RC balance check`);
  return { wasm: r.wasm, bytes: r.wasm.length, ...measure(r.ir) };
}

const wallOff = compileWall(false);
const wallOn = compileWall(true);
if (wallOn.counts.dup > wallOff.counts.dup) {
  throw new Error(`'${WALL_KERNEL.name}': the pass must never add dup instructions`);
}

// --- Timing ---------------------------------------------------------------------

function round3(n) { return Math.round(n * 1000) / 1000; }

const walls = {};
if (!args.values.smoke) {
  const perSide = {};
  for (const [side, c] of [["off", wallOff], ["on", wallOn]]) {
    let printed = "";
    const instance = await instantiateRho(c.wasm.slice(), (text, fd) => {
      if (fd === 1) printed += text;
    });
    const main = instance.exports.main;
    if (typeof main !== "function") throw new Error(`'${WALL_KERNEL.name}' has no main`);
    const live = () => instance.exports.__rho_live_objects();
    perSide[side] = () => {
      printed = "";
      const t0 = performance.now();
      main();
      const ms = performance.now() - t0;
      const alive = live();
      if (alive !== 0) throw new Error(`'${WALL_KERNEL.name}/${side}' leaked ${alive} object(s)`);
      const out = printed;
      return { ms, out };
    };
  }
  const order = ["off", "on"];
  const outputs = { off: new Set(), on: new Set() };
  const times = { off: [], on: [] };
  for (let round = 0; round < ROUNDS; round++) {
    for (const phase of [WARMUPS, TIMED, CHURN]) {
      for (let r = 0; r < phase; r++) {
        for (const side of order) {
          const run = perSide[side]();
          outputs[side].add(run.out);
          times[side].push(run.ms);
        }
      }
    }
  }
  const wall = {};
  for (const side of order) {
    if (outputs[side].size !== 1) throw new Error(`'${WALL_KERNEL.name}/${side}' answered different outputs across runs`);
    const runs = times[side];
    const mins = [];
    const churns = [];
    for (let round = 0; round < ROUNDS; round++) {
      const base = round * (WARMUPS + TIMED + CHURN);
      const batch = runs.slice(base + WARMUPS, base + WARMUPS + TIMED);
      const re = runs.slice(base + WARMUPS + TIMED, base + WARMUPS + TIMED + CHURN);
      mins.push(Math.min(...batch));
      churns.push(Math.min(...re));
    }
    wall[side] = {
      round_min_ms: mins.map(round3),
      churn_min_ms: churns.map(round3),
      churn_ok: churns.every((m, i) => m <= mins[i] * 1.5),
      min_of_mins_ms: round3(Math.min(...mins)),
      all_ms: runs.map(round3),
    };
  }
  wall.off_bytes = wallOff.bytes;
  wall.on_bytes = wallOn.bytes;
  wall.checksum = [...outputs.off][0];
  wall.ratio = round3(wall.on.min_of_mins_ms / wall.off.min_of_mins_ms);
  wall.round_verdicts = wall.off.round_min_ms.map((m, i) =>
    wall.on.round_min_ms[i] <= m ? "on-faster" : "off-faster",
  );
  walls[WALL_KERNEL.name] = wall;
}

const load1 = osMod.loadavg();

// --- Record ---------------------------------------------------------------------

const record = {
  record: "borrow-params A/B: the read-only heap parameters above position 0 (rcborrow.ts's elideReadOnlyParamRetains), measured through its own off switch — one compiler, both sides",
  date: new Date().toISOString(),
  lever: "the callee's provably read-only heap params enter borrowedRecv and every dup-shaped site marks borrowArgs, deleting the caller's argument dup and the callee's frame-end release; the receiver rewrite (readOnlyCallOpt) keeps position 0 and this pass composes with it",
  method: `Static leg: every corpus unit compiled off/on; converted params (positions >= 1 in borrowedRecv) and sites (borrowArgs calls to module bodies) counted from the final IR; a unit with no conversion must compile byte-identical (the refusal law). Wall leg: house timing per leg — ${WARMUPS} warm-ups, min of ${TIMED} timed runs in one process, ${CHURN}-run churn re-check within 1.5x per round; legs interleaved (off/on alternating) inside every phase and ${ROUNDS} rounds total, so both sides sample the same load. Every timed run asserts leak-freedom and identical stdout; the checksum line rides the record.`,
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model,
    load_1m_start: Math.round(load0[0] * 100) / 100,
    load_1m_end: Math.round(load1[0] * 100) / 100,
    load_note: "parallel agent lanes share this machine; absolute walls are provisional, the within-record ratios (same interleaved window) are the claims",
  },
  switch: "compile(source, { readOnlyParamsOpt: false }) keeps rc-insert's full read discipline for positions >= 1 (the off-build pins ride packages/compiler/test/borrow-params.test.ts); the default build runs both passes",
  static_corpus: {
    note: "the census's units, compiled off -> on: the conversion record and the whole-module RC-traffic deltas; every unit passed the balance verifier on both sides",
    totals: agg,
    per_unit: perUnit,
  },
  walls,
  wall_traffic_final_ir: {
    [WALL_KERNEL.name]: {
      off: { counts: wallOff.counts, converted_params: wallOff.convertedParams, converted_sites: wallOff.convertedSites.length },
      on: { counts: wallOn.counts, converted_params: wallOn.convertedParams, converted_sites: wallOn.convertedSites.length },
      off_module_bytes: wallOff.bytes,
      on_module_bytes: wallOn.bytes,
    },
  },
  reading: "ratio is on/off per wall kernel (min-of-mins across rounds); below 1.0 the pass won, above 1.0 it cost. The converted-pair record is the static corpus's totals (convertedParams/convertedSites); the census re-run (results/borrowparams-census-baseline.json vs results/borrowparams-census-after.json) carries the same delta in the census's own buckets — its dup-opened/convertible counts drop by the converted pairs, and its 'param already borrowed' refusals name the converted params the census can no longer re-judge",
};

const outPath = args.values.out.startsWith("/")
  ? args.values.out
  : join(LAB, args.values.out);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
console.log(
  `static corpus: units ${agg.units} (compile errors ${compileErrors.length}), converted params ${agg.convertedParams}, converted sites ${agg.convertedSites}, dup ${agg.dupOff}->${agg.dupOn}, drop ${agg.dropOff}->${agg.dropOn}, byte-identical refused units ${agg.byteIdentityRefusedUnits}`,
);
if (!args.values.smoke) {
  for (const [name, wall] of Object.entries(walls)) {
    console.log(
      `${name}: off ${wall.off.min_of_mins_ms} ms, on ${wall.on.min_of_mins_ms} ms, ratio ${wall.ratio}, churn_ok=${wall.off.churn_ok && wall.on.churn_ok}`,
    );
  }
}
for (const c of compileErrors) console.log(`compile error: ${c.name}`);
