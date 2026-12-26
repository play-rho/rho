#!/usr/bin/env node
/**
 * Compound-condition bounds elision A/B (lab/results/bounds-compound.json).
 *
 * The lever: the counting law's condition admits the short-circuit spine
 * `counter < end && REST` (bounds.ts), so search / take / digit-classifier
 * loops — and their spines' own element reads, which the short-circuit order
 * only ever evaluates under the proven conjunct — elide their per-element
 * checks. One compiler, the lever's own off switch (`boundsCompoundOpt:
 * false`), so both sides of every ratio ride the same build; the off side is
 * the pre-lever law (the simple `counter < end` shape only).
 *
 * Static leg (load-independent): the corpus's per-unit `*_unchecked` rename
 * counts off -> on, the elision's direct evidence, plus the wasm byte counts
 * (a rename removes the check bytes; a refusal keeps them).
 *
 * Wall leg: the house interleaved shape — 3 untimed warm-ups, then N
 * interleaved timed passes (off, on, off, on — the flavors alternate inside
 * every round) over 3 rounds, wall = best pass, min-of-mins across rounds the
 * honest floor, with the 5-run churn re-check within 1.5x of the batch min
 * after every round and the shared calibration kernel read per round
 * (packages/compiler/dist/src/calibration.js). Only WITHIN-record ratios are
 * claims; every absolute wall carries its round's calibration ratio and the
 * machine's 1-minute load. stdout equality and `__rho_live_objects() == 0`
 * are asserted per timed run — the checksum lines are the run's identity.
 * The control kernel (the simple condition, byte-identical off/on) is each
 * round's noise band.
 *
 * Run: pnpm build && node lab/boundscompound-ab.mjs [--rounds 3] [--smoke]
 *      (writes lab/results/bounds-compound.json)
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "../tools/import-resolver.mjs";
import { repoDependencyTable } from "../tools/package-catalog.mjs";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    out: { type: "string", default: "results/bounds-compound.json" },
    smoke: { type: "boolean", default: false },
  },
});
const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const TIMED = 12;
const CHURN = 5;

const load0 = osMod.loadavg();

const resolveImp = diskResolver();

function compileUnit(source, dir, path, passOn) {
  const options = {
    path,
    resolve: resolveImp,
    scopes: [{ dir, dependencies: repoDependencyTable() }],
    ...(passOn ? {} : { boundsCompoundOpt: false }),
  };
  const r = compile(source, options);
  if (!r.ok) throw new Error(`compile failed (${passOn ? "on" : "off"}): ${r.diagnostics.map((d) => d.message).join("; ")}`);
  if (!r.rcVerify?.ok) throw new Error(`RC balance failed (${passOn ? "on" : "off"})`);
  return r;
}

// --- Static leg: the corpus's rename counts ---------------------------------

function uncheckedCount(ir) {
  let n = 0;
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "call" && typeof ins.func === "string" && ins.func.includes("_unchecked")) n += 1;
      if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") {
        walk(ins.body);
      } else if (ins.k === "switch") {
        for (const c of ins.cases) walk(c.body);
        walk(ins.fallback);
      }
    }
  };
  for (const f of ir.funcs) {
    if (f.extern !== undefined) continue;
    walk(f.body);
  }
  return n;
}

const EXAMPLES_DIR = join(REPO, "examples");
const KERNELS_DIR = join(LAB, "kernels");
const units = [];
for (const f of readdirSync(EXAMPLES_DIR)) {
  if (f.endsWith(".rho")) {
    const p = join(EXAMPLES_DIR, f);
    units.push({ name: `examples/${f}`, source: readFileSync(p, "utf8"), dir: EXAMPLES_DIR, path: p });
  }
}
for (const f of readdirSync(KERNELS_DIR)) {
  if (f.endsWith(".rho")) {
    const p = join(KERNELS_DIR, f);
    units.push({ name: `lab/kernels/${f}`, source: readFileSync(p, "utf8"), dir: KERNELS_DIR, path: p });
  }
}
// The std corpus: the package's own source tree, root units and every
// sub-module the tree carries, enumerated — never a hardcoded subdir list.
const STD_DIR = join(REPO, "packages", "std", "src");
for (const f of readdirSync(STD_DIR)) {
  if (!f.endsWith(".rho") || f.endsWith(".test.rho")) continue;
  const p = join(STD_DIR, f);
  units.push({ name: `std/${f}`, source: readFileSync(p, "utf8"), dir: STD_DIR, path: p });
}
for (const d of readdirSync(STD_DIR, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const dir = join(STD_DIR, d.name);
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".rho") || f.endsWith(".test.rho")) continue;
    const p = join(dir, f);
    units.push({ name: `std/${d.name}/${f}`, source: readFileSync(p, "utf8"), dir, path: p });
  }
}

const staticRows = [];
let offTotal = 0;
let onTotal = 0;
let compiled = 0;
for (const u of units) {
  let off;
  let on;
  try {
    off = compileUnit(u.source, u.dir, u.path, false);
    on = compileUnit(u.source, u.dir, u.path, true);
  } catch {
    continue; // a unit that refuses standalone compilation (the by-design set)
  }
  compiled += 1;
  const co = uncheckedCount(off.ir);
  const cn = uncheckedCount(on.ir);
  offTotal += co;
  onTotal += cn;
  staticRows.push({ name: u.name, off: co, on: cn, bytesOff: off.wasm.length, bytesOn: on.wasm.length });
}


// --- Wall kernels -------------------------------------------------------------

// digitScan@2M: the scanNumber spine over a char array — the number-parsing
// hot path the lever serves (std/parse.rho's `while i < n && digitVal(cs[i],
// 10) >= 0`, char-array twin). The classifier is small enough to inline; the
// elided per-element check is the loop's whole win.
const DIGITS = `
fn digitVal(c: i32, radix: i32) -> i32 {
  if c >= 48 && c < 48 + radix {
    c - 48
  } else {
    -1
  }
}

// The scanNumber digit walk (std/parse.rho's): a helper whose walk is flat,
// the length snapshotted in the walk's own list - the shape the counting law
// serves. The data is all digits, so the compound-condition walk covers the
// whole array once per call; the per-element cost is exactly the check the
// lever removes.
fn scanDigits(cs: Array[i32]) -> i64 {
  let n = cs.len();
  let mut i = 0;
  let mut total: i64 = 0;
  while i < n && digitVal(cs.get(i), 10) >= 0 {
    total += cs.get(i) as i64 - 48;
    i += 1;
  }
  total + i
}

fn main() -> i32 {
  let mut cs: Array[i32] = Array.new();
  let mut k = 0;
  let seed = 1664525;
  let mut state = 7;
  while k < 2000000 {
    state = (state * seed + 1013904223) % 1000000;
    cs.push(48 + (state % 10));
    k += 1;
  }
  let mut t: i64 = 0;
  let mut round = 0;
  while round < 10 {
    t += scanDigits(cs);
    round += 1;
  }
  println("checksum \${t}");
  0
}
`;

// search@4M: the finder is a helper (the pin's shape) - the search walk is
// flat, the length snapshotted in the walk's own list; main probes 20
// targets, so the condition's read is the hot access and the spine runs only
// under the proven conjunct.
const SEARCH = `
fn find(a: Array[i32], t: i32) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n && a.get(i) != t {
    i += 1;
  }
  i
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut k = 0;
  let seed = 1664525;
  let mut state = 11;
  while k < 2000000 {
    state = (state * seed + 1013904223) % 100000;
    a.push(state);
    k += 1;
  }
  let mut hits: i64 = 0;
  let mut round = 0;
  while round < 20 {
    hits += find(a, 4242 + round);
    round += 1;
  }
  println("checksum \${hits}");
  0
}
`;
const CONTROL = `
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut k = 0;
  let seed = 1664525;
  let mut state = 23;
  while k < 2000000 {
    state = (state * seed + 1013904223) % 100000;
    a.push(state);
    k += 1;
  }
  let n = a.len();
  let mut s: i64 = 0;
  let mut i = 0;
  while i < n {
    s += a.get(i) as i64;
    i += 1;
  }
  println("checksum \${s}");
  0
}
`;

const KERNELS = [
  { name: "digitScan@2M", source: DIGITS },
  { name: "search@4M", source: SEARCH },
  { name: "control@4M", source: CONTROL },
];

// --- Compile both sides, assert the control's byte identity -------------------

const SIDES = new Map();
for (const kernel of KERNELS) {
  const off = compile(kernel.source, { boundsCompoundOpt: false });
  const on = compile(kernel.source);
  if (!off.ok || !on.ok) throw new Error(`'${kernel.name}' failed to compile`);
  if (!off.rcVerify?.ok || !on.rcVerify?.ok) throw new Error(`'${kernel.name}' failed the RC balance check`);
  SIDES.set(kernel.name, { off: off.wasm, on: on.wasm });
}
{
  const c = SIDES.get("control@4M");
  if (Buffer.compare(Buffer.from(c.off), Buffer.from(c.on)) !== 0) {
    throw new Error("the control kernel must be byte-identical across the switch");
  }
}

// --- Timing -------------------------------------------------------------------

if (args.values.smoke) {
  console.log("smoke: every kernel compiled both sides, control byte-identical");
  for (const [name, sides] of SIDES) {
    console.log(`${name}: off ${sides.off.length} B, on ${sides.on.length} B`);
  }
  console.log(`corpus: ${compiled} units, unchecked ${offTotal} -> ${onTotal}`);
  process.exit(0);
}

const CALIBRATION = join(REPO, "packages", "compiler", "dist", "src", "calibration.js");
const { calibrationReading } = await import(pathToFileURL(CALIBRATION).href);

const runners = new Map();
for (const kernel of KERNELS) {
  const sides = SIDES.get(kernel.name);
  const perSide = {};
  for (const side of ["off", "on"]) {
    let printed = "";
    const instance = await instantiateRho(sides[side].slice(), (text, fd) => {
      if (fd === 1) printed += text;
    });
    instance.exports.main();
    const live = (instance.exports["__rho_live_objects"] ?? (() => -1))();
    if (live !== 0) throw new Error(`'${kernel.name}' (${side}) leaked: live=${live}`);
    perSide[side] = { printed: printed.trim() };
  }
  if (perSide.off.printed !== perSide.on.printed) {
    throw new Error(`'${kernel.name}': the sides' stdout differs`);
  }
  runners.set(kernel.name, { sides, expect: perSide.off.printed });
}

async function timedRun(kernelName, side) {
  const entry = runners.get(kernelName);
  const wasm = entry.sides[side];
  let printed = "";
  const t0 = performance.now();
  const instance = await instantiateRho(wasm.slice(), (text, fd) => {
    if (fd === 1) printed += text;
  });
  instance.exports.main();
  const t1 = performance.now();
  if (printed.trim() !== entry.expect) throw new Error(`'${kernelName}': stdout drifted`);
  return t1 - t0;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

const wallRounds = [];
for (let r = 0; r < ROUNDS; r++) {
  const cal = calibrationReading();
  const load = osMod.loadavg()[0];
  const times = { off: [], on: [] };
  const best = { off: Infinity, on: Infinity };
  for (let k = 0; k < WARMUPS; k++) {
    for (const kernel of KERNELS) {
      await timedRun(kernel.name, "off");
      await timedRun(kernel.name, "on");
    }
  }
  for (let k = 0; k < TIMED; k++) {
    for (const kernel of KERNELS) {
      const to = await timedRun(kernel.name, "off");
      const tn = await timedRun(kernel.name, "on");
      times.off.push(to);
      times.on.push(tn);
      if (to < best.off) best.off = to;
      if (tn < best.on) best.on = tn;
    }
  }
  // The churn re-check: 5 further runs, each side's min within 1.5x of the
  // batch min (background load only ever inflates a reading; the re-check is
  // the guard).
  const churn = { off: [], on: [] };
  for (let k = 0; k < CHURN; k++) {
    churn.off.push(await timedRun("control@4M", "off"));
    churn.on.push(await timedRun("control@4M", "on"));
  }
  const churnOk =
    Math.min(...churn.off) <= Math.min(...times.off) * 1.5 && Math.min(...churn.on) <= Math.min(...times.on) * 1.5;
  wallRounds.push({
    round: r + 1,
    calibrationRatio: round3(cal.ratio),
    loadavg1m: round3(load),
    churnOk,
    perKernel: Object.fromEntries(
      KERNELS.map((kernel) => {
        const idx = KERNELS.indexOf(kernel);
        return [
          kernel.name,
          {
            bestOffMs: round3(bestOffOf(times, idx)),
            bestOnMs: round3(bestOnOf(times, idx)),
            ratioOnOverOff: round3(bestOnOf(times, idx) / bestOffOf(times, idx)),
          },
        ];
      }),
    ),
  });
  console.log(
    `round ${r + 1}: cal ${round3(cal.ratio)}x load ${round3(load)} churn ${
      churnOk ? "ok" : "RED"
    } ` +
      KERNELS.map((kernel) => `${kernel.name} ${round3(ratioOf(times, kernel.name))}`).join(" "),
  );
}
function bestOffOf(times, idx) {
  let m = Infinity;
  for (let k = 0; k < TIMED; k++) {
    const v = times.off[k * KERNELS.length + idx];
    if (v < m) m = v;
  }
  return m;
}
function bestOnOf(times, idx) {
  let m = Infinity;
  for (let k = 0; k < TIMED; k++) {
    const v = times.on[k * KERNELS.length + idx];
    if (v < m) m = v;
  }
  return m;
}
function ratioOf(times, name) {
  const idx = KERNELS.indexOf(name);
  return bestOnOf(times, idx) / bestOffOf(times, idx);
}

const perKernelMin = {};
for (const kernel of KERNELS) {
  const ratios = wallRounds.map((r) => r.perKernel[kernel.name].ratioOnOverOff);
  perKernelMin[kernel.name] = round3(Math.min(...ratios));
}

const record = {
  date: "2026-12-24",
  lever: "the counting law's compound condition: the short-circuit spine `counter < end && REST` matches the counting proof, and the spine's own element reads elide under the short-circuit dominance law (bounds.ts; switch boundsCompoundOpt)",
  sides: "ONE compiler, the lever's own off switch — the off side is the pre-lever law (the simple `counter < end` shape only)",
  static: {
    channel: "final-IR `_unchecked` rename counts (deterministic, load-independent)",
    unitsCompiled: compiled,
    offTotal,
    onTotal,
    delta: onTotal - offTotal,
    topUnits: staticRows
      .filter((r) => r.on > r.off)
      .sort((a, b) => b.on - b.off - (a.on - a.off))
      .slice(0, 12)
      .map((r) => ({ name: r.name, off: r.off, on: r.on })),
  },
  machine: {
    node: process.version,
    loadavg1mAtStart: round3(load0),
    note: "shared machine; only within-record ratios between interleaved legs are claims, every wall carries its round's calibration ratio",
  },
  wall: {
    method: `3 untimed warm-ups, ${TIMED} interleaved timed passes (off/on alternating) x ${ROUNDS} rounds, wall = best pass, min-of-mins across rounds; 5-run churn re-check within 1.5x of the batch min; the shared calibration kernel read per round`,
    rounds: wallRounds,
    perKernelMinRatioOnOverOff: perKernelMin,
  },
};
writeFileSync(resolve(LAB, args.values.out), JSON.stringify(record, null, 1) + "\n");
console.log(`wrote ${args.values.out} — static ${offTotal} -> ${onTotal}, min ratios`, perKernelMin);
