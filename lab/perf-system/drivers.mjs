/**
 * The rho driver generator: one module per (family, build) covering all
 * of the family's configs, each a clocked block (fill outside the
 * window, the reps loop inside it, one `cfg` line per config printing
 * the in-module monotonic reading and the checksum triple).
 *
 * The SAME module bytes serve both engines — V8 in-process through the
 * compiler's instantiateRho with the WASI clock import bound, and plain
 * `wasmtime run` which serves clock_time_get natively — so the counting
 * basis never changes under an engine and the checksum lines compare
 * byte for byte across builds AND engines (the `ms=` field is the only
 * engine- and load-dependent part, stripped before the law compares).
 */

import { CLOCK_PREAMBLE, seedsFor, repsFor } from "./registry.mjs";

/** The fill helpers a driver may reference by name. */
const FILL_HELPER_TEXT = {
  fillLcgF64: [
    `fn fillLcgF64(mut a: Array[f64], n: i32, seed: i32) {`,
    `  let mut state = seed;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    state = state * 1664525 + 1013904223;`,
    `    a[i] = ((state >> 8 & 65535) as f64) / 32768.0 - 1.0;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillLcgShiftF64: [
    `fn fillLcgShiftF64(mut a: Array[f64], n: i32, seed: i32, shift: f64, div: f64) {`,
    `  let mut state = seed;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    state = state * 1664525 + 1013904223;`,
    `    a[i] = ((state >> 8 & 65535) as f64) / div - 1.0 + shift;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillLcgF32: [
    `fn fillLcgF32(mut a: Array[f32], n: i32, seed: i32) {`,
    `  let mut state = seed;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    state = state * 1664525 + 1013904223;`,
    `    a[i] = ((state >> 8 & 65535) as f32) / 32768.0 - 1.0;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillLcgShiftF32: [
    `fn fillLcgShiftF32(mut a: Array[f32], n: i32, seed: i32, shift: f32, div: f32) {`,
    `  let mut state = seed;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    state = state * 1664525 + 1013904223;`,
    `    a[i] = ((state >> 8 & 65535) as f32) / div - 1.0 + shift;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillLcgI32: [
    `fn fillLcgI32(mut a: Array[i32], n: i32, seed: i32) {`,
    `  let mut state = seed;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    state = state * 1664525 + 1013904223;`,
    `    a[i] = (state >> 8 & 65535) - 32768;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillConstI32: [
    `fn fillConstI32(mut a: Array[i32], n: i32, v: i32) {`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    a[i] = v;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillLcgByte: [
    `fn fillLcgByte(mut a: Array[byte], n: i32, seed: i32) {`,
    `  let mut state = seed;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    state = state * 1664525 + 1013904223;`,
    `    a[i] = ((state >> 16 & 255) as byte);`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillConstF64: [
    `fn fillConstF64(mut a: Array[f64], n: i32, v: f64) {`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    a[i] = v;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
  fillConstF32: [
    `fn fillConstF32(mut a: Array[f32], n: i32, v: f32) {`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    a[i] = v;`,
    `    i += 1;`,
    `  }`,
    `}`,
    ``,
  ],
};

/** The whole family driver for one build. `build` is undefined (the
 * default, SIMD-enabled build) or `{ features: [] }` (the SIMD-off
 * scalar twin every on/off pair reads against). Answers the source
 * text and the config manifest the runner walks. */
export function familyDriverSource(family, build, { opFilter = null, sizeFilter = null } = {}) {
  const imports = new Set([`import "core/raw";`, `import "std/io";`]);
  const helperNames = new Set();
  const customKeys = new Set();
  const customLinesList = [];
  const configs = [];
  const blocks = [];

  for (const op of family.rows) {
    if (opFilter && !opFilter.includes(op.id)) continue;
    for (const size of op.sizes) {
      if (sizeFilter && !sizeFilter.includes(size)) continue;
      const reps = typeof op.reps === "function" ? op.reps(size) : repsFor(size);
      const seeds = seedsFor(family.id, op.id, size);
      const spec = op.rho(size, seeds);
      const cfgId = `${family.id}.${op.id}@n${size}`;
      configs.push({ cfgId, opId: op.id, familyId: family.id, n: size, reps });
      for (const imp of spec.imports ?? []) imports.add(imp);
      for (const h of spec.helpers ?? []) helperNames.add(h);
      // spec.customLines is a chunk list (each chunk an array of lines)
      // OR one flat chunk (an array of line strings) — normalize to
      // chunks, dedupe whole chunks, emit each chunk's lines verbatim
      // (per-line duplicates are legal rho).
      let chunks = spec.customLines ?? [];
      if (chunks.length > 0 && chunks.every((e) => typeof e === "string")) chunks = [chunks];
      for (const clRaw of chunks) {
        const cl = Array.isArray(clRaw) ? clRaw : [clRaw];
        const key = cl.join("\n");
        if (!customKeys.has(key)) {
          customKeys.add(key);
          customLinesList.push(cl);
        }
      }
      const b = [];
      b.push(`  // cfg ${cfgId}`);
      b.push(`  {`);
      for (const l of spec.prelude ?? []) b.push(l);
      b.push(`    let n = ${size};`);
      b.push(...spec.pre);
      b.push(`    let mut acc: ${spec.accTy} = ${spec.accZero};`);
      b.push(`    let mut cnt: i32 = 0;`);
      b.push(`    let t0 = wasiMonotonicNsInto(ts);`);
      b.push(`    let mut r = 0;`);
      b.push(`    while r < ${reps} {`);
      for (const l of spec.body) b.push(l);
      b.push(`      r += 1;`);
      b.push(`    }`);
      b.push(`    let t1 = wasiMonotonicNsInto(ts);`);
      b.push(`    let ms = (t1 - t0) as f64 / 1000000.0;`);
      b.push(`    println("cfg ${cfgId} ms=${"${ms}"} ck=${"${acc}"} cnt=${"${cnt}"} cell=${"${" + spec.cell + "}"}");`);
      b.push(`  }`);
      blocks.push(b);
    }
  }

  if (configs.length === 0) return null;

  const lines = [];
  lines.push(`// Generated by lab/perf-system/drivers.mjs — the ${family.id} census driver.`);
  lines.push(`// Build: ${build ? "features=[] (the SIMD-off scalar twin)" : "default (the SIMD-enabled build)"}.`);
  lines.push(`// One cfg block per config: fill outside the window, the reps loop`);
  lines.push(`// inside it, one cfg line with the in-module monotonic reading and`);
  lines.push(`// the checksum triple. Do not edit; the generator owns this file.`);
  lines.push(``);
  for (const imp of imports) lines.push(imp);
  lines.push(``);
  lines.push(...CLOCK_PREAMBLE);
  for (const cl of customLinesList) lines.push(...cl);
  for (const h of helperNames) {
    const text = FILL_HELPER_TEXT[h];
    if (!text) throw new Error(`unknown fill helper: ${h}`);
    lines.push(...text);
  }
  lines.push(`fn main() -> i32 {`);
  lines.push(`  let mut ts: Bytes = io.buffer(16);`);
  for (const b of blocks) lines.push(...b);
  lines.push(`  0`);
  lines.push(`}`);
  lines.push(``);
  return { source: lines.join("\n"), configs };
}

/** Parse a driver run's stdout into per-config readings: the ms value
 * and the law tail (everything but the ms field, byte-compared across
 * arms, builds and engines). */
export function parseDriverStdout(text) {
  const readings = new Map();
  for (const line of text.split("\n")) {
    const m = /^cfg (\S+) ms=([0-9.eE+-]+) ck=(\S+) cnt=(-?\d+) cell=(\S+)$/.exec(line.trim());
    if (!m) continue;
    readings.set(m[1], { ms: Number(m[2]), tail: `ck=${m[3]} cnt=${m[4]} cell=${m[5]}`, ck: m[3], cnt: Number(m[4]), cell: m[5] });
  }
  return readings;
}
