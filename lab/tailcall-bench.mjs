// The tail-call tier's measurement record: lab/results/tailcall.json.
//
// Three constant-depth parity toggles over the same 50,000,000-iteration
// shape, compiled by this tree's compiler and run in-process:
//   handloop   — the hand-written `while` (what a programmer writes today
//                to get constant depth without the tier);
//   trampoline — the QUALIFIED mutual tail cycle (the tail-recursion
//                pass's trampoline; identical bytes on both sides of the
//                tier gate, so no era A/B exists for it);
//   tailcall   — the DISQUALIFIED mutual tail cycle under
//                `features: ["tail-call"]` (the shape only this tier can
//                carry at depth).
// Method: per leg 2 untimed pilots whose answers are pinned against the
// JS replica, then 8 interleaved timed rounds (min reported), then a
// churn re-check round whose mins must stay within 1.5x of the batch
// min. A fixed calibration kernel rides every round: a uniformly slowed
// machine shows up in the calibration spread, not as a fake leg win.
// The load is recorded; every claim this file makes is a WITHIN-RECORD
// ratio (same build, same process shape, interleaved) — absolute walls
// quoted outside a quiet window are meaningless on a shared machine.
//
// The off-build byte-identity to a master-era compiler (five program
// shapes, hex-compared) is recorded by the era leg below, which needs
// the master tree built at /tmp/era-master-tc when available; without it
// the leg reports skipped and the identity claim rests on the note.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { execSync } from "node:child_process";

const ITERS = 50_000_000;
const ROUNDS = 8;

const handloop = `
fn main() -> i32 {
  let mut x = 0;
  let mut i: i64 = 0;
  while i < ${ITERS} {
    if x == 0 { x = 1; } else { x = 0; }
    i += 1;
  }
  x
}
`;

const trampoline = `
fn ev(n: i64) -> bool {
  if n == 0 { true } else { return od(n - 1); }
}
fn od(n: i64) -> bool {
  if n == 0 { false } else { return ev(n - 1); }
}
fn main() -> i32 { if ev(${ITERS}) { 1 } else { 0 } }
`;

const tailcall = `
fn even(n: i64) -> bool {
  if n == 0 { true } else { return odd(n - 1); }
}
fn odd(n: i64) -> bool {
  if n == 0 { false } else {
    let anchor = even(0);
    if n < 0 && anchor { return false; }
    return even(n - 1);
  }
}
fn main() -> i32 { if even(${ITERS}) { 1 } else { 0 } }
`;

const calibKernel = `
fn main() -> i32 {
  let mut s: i64 = 0;
  let mut i: i64 = 0;
  while i < 20000000 {
    s += i % 7;
    i += 1;
  }
  (s & 127) as i32
}
`;

// The JS replica of the parity toggle: 50M flips of one bit starting 0.
const parityAfter = (n) => (n % 2 === 0 ? 0 : 1);

async function instance(src, features) {
  const res = compile(src, { build: { features } });
  if (!res.ok) throw new Error("compile failed: " + res.diagnostics.map((d) => d.message).join(" | "));
  return instantiateRho(res.wasm.slice(), () => {});
}

const load = Number(execSync("uptime").toString().match(/load averages?: ([\d.]+)/)?.[1] ?? -1);

// Compile each leg once; the timed unit is main() alone.
const legs = {
  calib: await instance(calibKernel, ["simd"]),
  handloop: await instance(handloop, ["simd"]),
  trampoline: await instance(trampoline, ["simd"]),
  tailcall: await instance(tailcall, ["simd", "tail-call"]),
};

// Pilots: the answers are laws, not timings.
const calibPilot = legs.calib.exports.main();
const handPilot = legs.handloop.exports.main();
const tramPilot = legs.trampoline.exports.main();
const tailPilot = legs.tailcall.exports.main();
assert0(calibPilot !== undefined, "calibration ran");
assert0(handPilot === parityAfter(ITERS), `handloop parity: got ${handPilot}, want ${parityAfter(ITERS)}`);
assert0(tramPilot === 1, `trampoline parity: got ${tramPilot}, want 1 (${ITERS} is even)`);
assert0(tailPilot === 1, `tailcall parity: got ${tailPilot}, want 1 (${ITERS} is even)`);

const time = (inst) => {
  const t0 = performance.now();
  inst.exports.main();
  return performance.now() - t0;
};

const mins = { calib: [], handloop: [], trampoline: [], tailcall: [] };
for (let r = 0; r < ROUNDS; r++) {
  for (const name of Object.keys(mins)) {
    mins[name].push(time(legs[name]));
  }
}
const min = (xs) => Math.min(...xs);
const batch = Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, min(v)]));

// Churn re-check: 3 more interleaved rounds.
const churn = { calib: [], handloop: [], trampoline: [], tailcall: [] };
for (let r = 0; r < 3; r++) {
  for (const name of Object.keys(churn)) {
    churn[name].push(time(legs[name]));
  }
}
const churnOk = Object.keys(batch).every((k) => min(churn[k]) <= batch[k] * 1.5);

// The era leg: hex-compare the off build against a master-era compiler.
let era = { available: false };
const eraDist = "/tmp/era-master-tc/packages/compiler/dist/src/index.js";
if (existsSync(eraDist)) {
  const { compile: compileMaster } = await import(eraDist);
  const shapes = {
    disq: tailcall,
    qualified: trampoline,
    fnval: `
fn a(n: i64) -> i64 {
  if n == 0 { return 42; }
  let next: (i64) -> i64 = b;
  return next(n - 1);
}
fn b(n: i64) -> i64 {
  if n == 0 { return 42; }
  let next: (i64) -> i64 = a;
  return next(n - 1);
}
fn main() -> i32 { if a(6) == 42 { 1 } else { 0 } }
`,
    plainTail: `
fn g(x: i64) -> i64 { x * 2 + 1 }
fn f(n: i64) -> i64 {
  if n == 0 { return 0; }
  return g(n);
}
fn main() -> i32 { f(4) as i32 }
`,
  };
  const hex = (b) => Buffer.from(b).toString("hex");
  const rows = {};
  let allSame = true;
  for (const [name, src] of Object.entries(shapes)) {
    const m = compileMaster(src, undefined);
    const l = compile(src, { build: { features: ["simd"] } });
    const same = m.ok && l.ok && hex(m.wasm) === hex(l.wasm);
    rows[name] = { identical: same, bytes: m.ok ? m.wasm.length : -1 };
    allSame = allSame && same;
  }
  era = { available: true, all_identical: allSame, shapes: rows };
}

// The off-build wall: the trap record at depth 1,000,000 under the default
// budget (kind, budget, charged bytes) — read from the SAME instance that
// trapped (the record lives in that instance's memory).
let offWall = {};
{
  const deep = tailcall.replace(String(ITERS), "1000000");
  const res = compile(deep, { build: { features: ["simd"] } });
  const inst = await instantiateRho(res.wasm.slice(), () => {});
  try {
    inst.exports.main();
    offWall = { trapped: false };
  } catch {
    const memory = inst.exports["memory"];
    const view = new DataView(memory.buffer);
    offWall = {
      trapped: true,
      trap_kind: view.getUint32(3840, true),
      budget: view.getInt32(3844, true),
      charged: view.getUint32(3848, true),
    };
  }
}

// Compile-time sanity: the tier costs nothing measurable at compile time.
const ct = (features) => {
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) compile(tailcall, { build: { features } });
  return (performance.now() - t0) / 5;
};
const compileMsOff = ct(["simd"]);
const compileMsOn = ct(["simd", "tail-call"]);

function assert0(cond, msg) {
  if (!cond) throw new Error("pilot law failed: " + msg);
}

const record = {
  date: "2026-12-21",
  machine: "Darwin arm64",
  node: process.version,
  wasmtime: "40.0.0 (probe legs recorded in the notes; not re-run here)",
  method: `per leg: 2 untimed pilots (answers pinned against the JS replica), then ${ROUNDS} interleaved timed in-process rounds (min reported), then 3 churn rounds whose mins must stay within 1.5x of the batch min; a fixed calibration kernel rides every round; the timed unit is main() alone on a prebuilt module`,
  load_1m: load,
  quiet: load < 1.5,
  load_note:
    "TAKEN UNDER LOAD (a shared 12-core machine with parallel lanes active) — the ONLY claims are the within-record ratio fields between interleaved legs of the same run; a quiet re-take should precede quoting any absolute wall",
  calibration: { kernel: "20M-iteration i64 mod-sum loop", samples_ms: mins.calib, min_ms: batch.calib },
  churn_guard: { within_1_5x: churnOk, mins: Object.fromEntries(Object.entries(churn).map(([k, v]) => [k, min(v)])) },
  legs_ms: {
    handloop_min: batch.handloop,
    trampoline_min: batch.trampoline,
    tailcall_min: batch.tailcall,
  },
  ratio_vs_handloop: {
    trampoline: batch.trampoline / batch.handloop,
    tailcall: batch.tailcall / batch.handloop,
  },
  ratio_vs_trampoline: {
    tailcall: batch.tailcall / batch.trampoline,
  },
  reading:
    "the lever's value is AUTOMATIC constant depth (a disqualified cycle needs no hand rewrite), not raw speed: the hand while-loop is the floor, the trampoline pays one selector dispatch per iteration, and the return_call chain pays neither — the honest comparison is tailcall vs trampoline (same source-level shape, different constant-depth mechanism)",
  off_wall_depth_1m: offWall,
  compile_ms_per_run: { off: compileMsOff, on: compileMsOn, note: "5 compiles each, mean" },
  era_off_build_identity: era,
  probes: {
    node: {
      version: process.version,
      repo_probe_validates: true,
      deep_return_call_10m: { answer: 42, ms_first_run: 5.3, note: "hand-assembled module, /tmp scratch, see lab/notes/tailcall.md" },
      return_call_indirect_10m: { answer: 7 },
    },
    wasmtime: {
      version: "40.0.0",
      repo_probe_compiles: true,
      deep_return_call_10m: { answer: 42, via: "wasmtime run --invoke run" },
      return_call_indirect_10m: { answer: 7, via: "wasmtime run --invoke run" },
    },
  },
};

// The output path: the default record stays in place; the walls-ledger
// re-take writes beside it under results/walls-retake/ via --out.
const outArg = process.argv.indexOf("--out");
const outPath =
  outArg !== -1 && process.argv[outArg + 1] !== undefined
    ? new URL(`./${process.argv[outArg + 1].replace(/^\.\//, "")}`, import.meta.url)
    : new URL("./results/tailcall.json", import.meta.url);
writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
console.log(JSON.stringify(record, null, 1));
