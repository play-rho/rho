// PERF9 A/B driver: the fired shapes at beneficiary scale, compiled+run
// against two compiler dists in one interleaved process.
// Usage: node lab/scratch/perf9/probe-ab-driver.mjs <beforeDist> <afterDist>
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { execSync } from "node:child_process";

const [beforeDir, afterDir, outPath] = process.argv.slice(2);
const before = await import(`${beforeDir}/src/index.js`);
const after = await import(`${afterDir}/src/index.js`);

const N = 76800; // the y4m luma frame size (320x240)
const REPS = 120;

const drivers = {
  // The row-copy shape (std/image PNG inflate idiom) at frame scale.
  copyLarge: {
    src: `fn main() -> i32 {
  let a = Bytes.new();
  let mut k = 0;
  while k < ${N} {
    a.push(k as byte);
    k += 1;
  }
  let b = Bytes.new();
  let mut m = 0;
  while m < ${N} {
    b.push(0);
    m += 1;
  }
  let mut acc = 0;
  let mut r = 0;
  while r < ${REPS} {
    let mut i = 0;
    while i < ${N} {
      b[i] = a[i];
      i += 1;
    }
    acc += b[7] as i32;
    r += 1;
  }
  return acc;
}
`,
    firedName: "__rho_bytes_copy",
  },
  // The non-constant fill at frame scale.
  fillLarge: {
    src: `fn main() -> i32 {
  let b = Bytes.new();
  let mut m = 0;
  while m < ${N} {
    b.push(0);
    m += 1;
  }
  let v: i32 = 137;
  let mut acc = 0;
  let mut r = 0;
  while r < ${REPS} {
    let mut i = 0;
    while i < ${N} {
      b[i] = v;
      i += 1;
    }
    acc += b[7] as i32;
    r += 1;
  }
  return acc;
}
`,
    firedName: "__rho_bytes_fill",
  },
  // Small-copy parity: 16-byte copies, many reps (the per-call fixed cost
  // regime — the lever must not regress it).
  copySmall: {
    src: `fn main() -> i32 {
  let a = Bytes.new();
  let mut k = 0;
  while k < 64 {
    a.push(k as byte);
    k += 1;
  }
  let b = Bytes.new();
  let mut m = 0;
  while m < 64 {
    b.push(0);
    m += 1;
  }
  let mut acc = 0;
  let mut r = 0;
  while r < 20000 {
    let mut i = 0;
    while i < 64 {
      b[i] = a[i];
      i += 1;
    }
    acc += b[7] as i32;
    r += 1;
  }
  return acc;
}
`,
    firedName: "__rho_bytes_copy",
  },
  // Mutating-source copies: one source byte changes every round, so no
  // engine-level redundancy elimination can skip the traffic — the honest
  // regime for a real copy workload.
  copyLargeMut: {
    src: `fn main() -> i32 {
  let a = Bytes.new();
  let mut k = 0;
  while k < ${N} {
    a.push(k as byte);
    k += 1;
  }
  let b = Bytes.new();
  let mut m = 0;
  while m < ${N} {
    b.push(0);
    m += 1;
  }
  let mut acc = 0;
  let mut r = 0;
  while r < ${REPS} {
    a[(r * 7) % ${N}] = r as byte;
    let mut i = 0;
    while i < ${N} {
      b[i] = a[i];
      i += 1;
    }
    acc += b[7] as i32;
    r += 1;
  }
  return acc;
}
`,
    firedName: "__rho_bytes_copy",
  },
  copySmallMut: {
    src: `fn main() -> i32 {
  let a = Bytes.new();
  let mut k = 0;
  while k < 64 {
    a.push(k as byte);
    k += 1;
  }
  let b = Bytes.new();
  let mut m = 0;
  while m < 64 {
    b.push(0);
    m += 1;
  }
  let mut acc = 0;
  let mut r = 0;
  while r < 20000 {
    a[(r * 7) % 64] = r as byte;
    let mut i = 0;
    while i < 64 {
      b[i] = a[i];
      i += 1;
    }
    acc += b[7] as i32;
    r += 1;
  }
  return acc;
}
`,
    firedName: "__rho_bytes_copy",
  },
};

const load = (() => {
  try {
    return execSync("uptime").toString().trim().replace(/.*load averages?: /, "");
  } catch {
    return "unknown";
  }
})();

const results = {};
let out = "";
for (const [name, { src }] of Object.entries(drivers)) {
  const compiled = { before: before.compile(src), after: after.compile(src) };
  if (!compiled.before.ok || !compiled.after.ok) throw new Error(`${name} compile failed`);
  const firedOf = (mod) => {
    const calls = [];
    const walk = (instrs) => {
      for (const x of instrs) {
        if (x.k === "call") calls.push(x.func);
        if (x.k === "if") walk(x.then), walk(x.else);
        if (x.k === "while") walk(x.condInstrs), walk(x.body);
        if (x.k === "blockScope") walk(x.body);
      }
    };
    for (const fn of mod.funcs) walk(fn.body);
    return calls;
  };
  const firedBefore = firedOf(compiled.before.ir).filter((c) => c.startsWith("__rho_bytes_"));
  const firedAfter = firedOf(compiled.after.ir).filter((c) => c.startsWith("__rho_bytes_"));
  if (firedBefore.length !== 0 || firedAfter.length === 0) {
    throw new Error(`${name}: fire expectation violated before=[${firedBefore}] after=[${firedAfter}]`);
  }
  const inst = {};
  for (const [tag, mod] of [["before", before], ["after", after]]) {
    inst[tag] = await mod.instantiateRho(compiled[tag].wasm.slice(), (t) => { out += t; });
  }
  const rBefore = inst.before.exports.main();
  const liveBefore = inst.before.exports.__rho_live_objects();
  const rAfter = inst.after.exports.main();
  const liveAfter = inst.after.exports.__rho_live_objects();
  if (rBefore !== rAfter || liveBefore !== 0 || liveAfter !== 0) {
    throw new Error(`${name}: result mismatch ${rBefore} vs ${rAfter}, live ${liveBefore}/${liveAfter}`);
  }
  // Interleaved timing: ROUNDS rounds alternating sides, per-side MEDIAN
  // (contended machine: medians shrug off load spikes; best-of hides them).
  const ROUNDS = Number(process.env.AB_ROUNDS ?? 15);
  const samples = { before: [], after: [] };
  for (let round = 0; round < ROUNDS; round++) {
    for (const tag of round % 2 === 0 ? ["before", "after"] : ["after", "before"]) {
      const t0 = performance.now();
      inst[tag].exports.main();
      const dt = performance.now() - t0;
      samples[tag].push(dt);
    }
  }
  const median = (xs) => {
    const ys = [...xs].sort((a, b) => a - b);
    return ys[Math.floor(ys.length / 2)];
  };
  const med = { before: median(samples.before), after: median(samples.after) };
  results[name] = {
    beforeMs: +med.before.toFixed(3),
    afterMs: +med.after.toFixed(3),
    deltaPct: +(((med.after - med.before) / med.before) * 100).toFixed(1),
    beforeAllMs: samples.before.map((x) => +x.toFixed(3)),
    afterAllMs: samples.after.map((x) => +x.toFixed(3)),
    result: rBefore,
    wasmBefore: compiled.before.wasm.length,
    wasmAfter: compiled.after.wasm.length,
    firedAfter: firedAfter.join(","),
  };
  console.log(`${name}: before=${med.before.toFixed(2)}ms after=${med.after.toFixed(2)}ms (${results[name].deltaPct}%) result=${rBefore} wasm ${compiled.before.wasm.length}->${compiled.after.wasm.length} fired=[${firedAfter}]`);
}
const perSide = (tag) => ({
  date: new Date().toISOString(),
  load,
  node: process.version,
  dist: tag === "before" ? beforeDir : afterDir,
  note: "interleaved same-process A/B, per-side median of " + ROUNDS_NOTE + " rounds; contended machine — quiet re-take owed",
  drivers: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, {
    ms: v[tag + "Ms"], allMs: v[tag + "AllMs"], wasmBytes: v[tag === "before" ? "wasmBefore" : "wasmAfter"], result: v.result,
  }])),
});
const ROUNDS_NOTE = process.env.AB_ROUNDS ?? "15";
const text = JSON.stringify({ combined: results }, null, 2) + "\n";
if (outPath) writeFileSync(outPath, text);
writeFileSync(outPath.replace("-after", "-before"), JSON.stringify(perSide("before"), null, 2) + "\n");
writeFileSync(outPath, JSON.stringify(perSide("after"), null, 2) + "\n");
console.log("load:", load, "node:", process.version);
