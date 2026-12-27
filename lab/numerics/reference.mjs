/**
 * The abstraction-tax reference record — the A/B baseline every later
 * compiler cure is judged by, re-taken on both engines under the unified
 * harness and saved before those cures land.
 *
 * The three shapes (the measured taxes on generic/abstracted code in the
 * tree's compiler today):
 *
 *  1. THE FIELD-PATH TAX — an element access through a struct field path
 *     inside the loop (`y.data[i]`) against the same access through a
 *     local binding of the array. Read-write (y.data[i] += a * x[i]) and
 *     read-only (s += y.data[i]) variants.
 *  2. THE MONTMORPHIZED-TRAIT-CALL TAX — a per-element call through a
 *     monomorphized trait method with array arguments (`d.load(a, i)`,
 *     `d.store(a, i, v)`) against direct access, the arrays bound to
 *     locals on both sides.
 *  3. THE PARAMETER-BOUND TAX — a loop whose bound is a parameter keeps
 *     its per-element bounds checks (the elision law recognizes only a
 *     length-shaped bound) against the same loop bounded by `y.len()`.
 *
 * Every shape carries its JS TypedArray twin, so the record also places
 * each shape against the parity baseline. One timed run = one main()
 * call; the checksum is the wrapped-64-bit bit-pattern sum the whole
 * system spells; the arms' checksums must agree byte-identically. The
 * ratio form: the arms ride the same rounds in one process (V8) or the
 * same clocked-spawn protocol (wasmtime); only within-record ratios are
 * claims.
 */

import { performance } from "node:perf_hooks";
import { bitsSumF32, fr } from "./table-base.mjs";

const N = 65536;
const REPS_V8 = 200;
const REPS_WASMTIME = 400;

// The dtype trait the trait-call shape spells (an empty receiver struct,
// the methods take the arrays — the generic library shape the numeric
// stack's dtype layer spells).
const TRAIT_HELPER = `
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
}`;

const FIELD_STRUCT = `
struct Buf {
  data: Array[f32],
}

fn filled(n: i32, v: f32) -> Buf {
  Buf { data: Array.new(n, v) }
}`;

/** The three shapes' arms: name -> rho driver pieces or a JS run. */
export const SHAPES = [
  {
    name: "field-path-readwrite",
    tax: "field-path",
    question: "an element access through a struct field path in the loop against the same access through a local binding",
    arms: {
      "fieldpath": {
        helper: FIELD_STRUCT,
        init: [
          `let n = ${N};`,
          "let x: Array[f32] = Array.new(n, 0.5);",
          "let mut y = filled(n, 1.25);",
          "let alpha: f32 = 1.25;",
        ],
        pass: [
          "let mut i2 = 0;",
          `while i2 < n {`,
          "  y.data[i2] = y.data[i2] + alpha * x[i2];",
          "  i2 += 1;",
          "}",
        ],
        sum: (reps) => [
          "let mut cki = 0;",
          `while cki < n {`,
          "  ck = ck + (y.data[cki].toBits() as i64);",
          "  cki += 1;",
          "}",
        ],
      },
      "local": {
        helper: FIELD_STRUCT,
        init: [
          `let n = ${N};`,
          "let x: Array[f32] = Array.new(n, 0.5);",
          "let mut y = filled(n, 1.25);",
          "let alpha: f32 = 1.25;",
        ],
        pass: [
          "let mut yv = y.data;",
          "let mut i2 = 0;",
          `while i2 < n {`,
          "  yv[i2] = yv[i2] + alpha * x[i2];",
          "  i2 += 1;",
          "}",
        ],
        sum: (reps) => [
          "let mut yv = y.data;",
          "let mut cki = 0;",
          `while cki < n {`,
          "  ck = ck + (yv[cki].toBits() as i64);",
          "  cki += 1;",
          "}",
        ],
      },
      js: (reps) => {
        const n = N;
        const t0 = performance.now();
        const x = new Float32Array(n).fill(0.5);
        const y = new Float32Array(n).fill(1.25);
        const alpha = 1.25;
        for (let pass = 0; pass < reps; pass++) {
          for (let i = 0; i < n; i++) {
            y[i] = fr(y[i] + fr(alpha * x[i]));
          }
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(y), ms };
      },
    },
  },
  {
    name: "field-path-readonly",
    tax: "field-path",
    question: "a read-only access through a field path against a local binding (the accumulation reassigns per pass so the checksum stays reps-independent)",
    arms: {
      "fieldpath": {
        helper: FIELD_STRUCT,
        init: [
          `let n = ${N};`,
          "let y = filled(n, 1.25);",
          "let mut s: f32 = 0.0;",
        ],
        pass: [
          "s = 0.0;",
          "let mut i2 = 0;",
          `while i2 < n {`,
          "  s = s + y.data[i2];",
          "  i2 += 1;",
          "}",
        ],
        sum: () => ["ck = ck + (s.toBits() as i64);"],
      },
      "local": {
        helper: FIELD_STRUCT,
        init: [
          `let n = ${N};`,
          "let y = filled(n, 1.25);",
          "let mut s: f32 = 0.0;",
        ],
        pass: [
          "let yv = y.data;",
          "s = 0.0;",
          "let mut i2 = 0;",
          `while i2 < n {`,
          "  s = s + yv[i2];",
          "  i2 += 1;",
          "}",
        ],
        sum: () => ["ck = ck + (s.toBits() as i64);"],
      },
      js: (reps) => {
        const n = N;
        const t0 = performance.now();
        const y = new Float32Array(n).fill(1.25);
        let s = 0;
        for (let pass = 0; pass < reps; pass++) {
          s = 0;
          for (let i = 0; i < n; i++) {
            s = fr(s + y[i]);
          }
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(Float32Array.of(s)), ms };
      },
    },
  },
  {
    name: "mono-trait-call",
    tax: "mono-trait-call",
    question: "a per-element call through a monomorphized trait method with array arguments against direct access, the arrays bound to locals on both sides",
    arms: {
      "trait": {
        helper: TRAIT_HELPER,
        init: [
          `let n = ${N};`,
          "let x: Array[f32] = Array.new(n, 0.5);",
          "let mut y: Array[f32] = Array.new(n, 1.25);",
          "let alpha: f32 = 1.25;",
          "let d = F32D { pad: 0 };",
        ],
        pass: [`axpyD(y, x, alpha, n, d);`],
        sum: () => [
          "let mut cki = 0;",
          `while cki < n {`,
          "  ck = ck + (y[cki].toBits() as i64);",
          "  cki += 1;",
          "}",
        ],
      },
      "direct": {
        init: [
          `let n = ${N};`,
          "let x: Array[f32] = Array.new(n, 0.5);",
          "let mut y: Array[f32] = Array.new(n, 1.25);",
          "let alpha: f32 = 1.25;",
        ],
        pass: [
          "let mut i2 = 0;",
          `while i2 < n {`,
          "  y[i2] = y[i2] + alpha * x[i2];",
          "  i2 += 1;",
          "}",
        ],
        sum: () => [
          "let mut cki = 0;",
          `while cki < n {`,
          "  ck = ck + (y[cki].toBits() as i64);",
          "  cki += 1;",
          "}",
        ],
      },
      js: (reps) => {
        const n = N;
        const t0 = performance.now();
        const x = new Float32Array(n).fill(0.5);
        const y = new Float32Array(n).fill(1.25);
        const alpha = 1.25;
        for (let pass = 0; pass < reps; pass++) {
          for (let i = 0; i < n; i++) {
            y[i] = fr(y[i] + fr(alpha * x[i]));
          }
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(y), ms };
      },
    },
  },
  {
    name: "param-bound",
    tax: "param-bound",
    question: "a loop whose bound is a parameter (the bounds checks stay) against the same loop bounded by y.len() (the elision law's length shape)",
    arms: {
      "param": {
        helper: `
fn axpyParam(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}`,
        init: [
          `let n = ${N};`,
          "let x: Array[f32] = Array.new(n, 0.5);",
          "let mut y: Array[f32] = Array.new(n, 1.25);",
          "let alpha: f32 = 1.25;",
        ],
        pass: [`axpyParam(y, x, alpha, n);`],
        sum: () => [
          "let mut cki = 0;",
          `while cki < n {`,
          "  ck = ck + (y[cki].toBits() as i64);",
          "  cki += 1;",
          "}",
        ],
      },
      "len": {
        helper: `
fn axpyLen(mut y: Array[f32], x: Array[f32], alpha: f32) {
  let n = y.len();
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}`,
        init: [
          `let n = ${N};`,
          "let x: Array[f32] = Array.new(n, 0.5);",
          "let mut y: Array[f32] = Array.new(n, 1.25);",
          "let alpha: f32 = 1.25;",
        ],
        pass: [`axpyLen(y, x, alpha);`],
        sum: () => [
          "let mut cki = 0;",
          `while cki < n {`,
          "  ck = ck + (y[cki].toBits() as i64);",
          "  cki += 1;",
          "}",
        ],
      },
      js: (reps) => {
        const n = N;
        const t0 = performance.now();
        const x = new Float32Array(n).fill(0.5);
        const y = new Float32Array(n).fill(1.25);
        const alpha = 1.25;
        for (let pass = 0; pass < reps; pass++) {
          for (let i = 0; i < n; i++) {
            y[i] = fr(y[i] + fr(alpha * x[i]));
          }
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(y), ms };
      },
    },
  },
];

/**
 * Take the reference record: every shape, every arm, both engines. The
 * checksums ride reps-dependent accumulations (the shapes' laws), so
 * every arm of a shape runs the SAME rep count per engine leg and the
 * byte-identical law holds per leg; the cross-engine law compares the
 * same module bytes' lines, not different rep counts.
 */
export async function takeReference({ rounds = 3, skipWasmtime = false, wasmtimeArgv = ["wasmtime", "run"] } = {}) {
  const { takeV8, takeWasmtime, compileDriver, plainDriverSource, clockedDriverSource, instantiateRustV8, OFF_BUILD } =
    await import("./harness.mjs");
  const out = { shapes: {} };
  for (const shape of SHAPES) {
    const config = { name: shape.name, reps: REPS_V8 };
    const arms = {};
    for (const [name, arm] of Object.entries(shape.arms)) {
      if (name === "js") {
        // The shapes' js fields carry the (reps) => {ck, ms} shape the
        // harness's arm convention expects.
        arms[name] = { js: arm };
      } else {
        const source = plainDriverSource({
          imports: [],
          helper: arm.helper,
          init: arm.init,
          passBody: arm.pass,
          sumLines: arm.sum(REPS_V8),
        });
        // The reference shapes carry no cfg arms: the default build is
        // the reading; the features=[] build rides as the build-delta
        // check on the first shape only (the shapes have no simd).
        arms[name] = { rho: { source, build: undefined } };
      }
    }
    const v8 = await takeV8(config, arms, { rounds, warmups: 3 });
    const entry = { question: shape.question, tax: shape.tax, reps: REPS_V8, v8 };
    if (!skipWasmtime) {
      const prepared = {};
      for (const [name, arm] of Object.entries(shape.arms)) {
        if (name === "js") continue;
        prepared[name] = {
          wasm: compileDriver(
            clockedDriverSource({
              imports: [],
              helper: arm.helper,
              init: arm.init,
              passBody: arm.pass,
              sumLines: arm.sum(REPS_WASMTIME),
            }).replace(/\$\{reps\}/g, String(REPS_WASMTIME)),
            `${shape.name}-wt-${name}`,
          ),
        };
      }
      const wt = await takeWasmtime({ name: shape.name }, prepared, { rounds: 2, argv: wasmtimeArgv });
      entry.wasmtime = { ...wt, reps: REPS_WASMTIME };
    }
    out.shapes[shape.name] = entry;
  }
  return out;
}
