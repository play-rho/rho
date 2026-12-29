/**
 * The unified consumer section — ONE definition, replacing the divergent
 * consumer shapes the older records carried (the adoption-candidate rows
 * timed a bare hand walk against a bare core call; the nn migration's
 * record timed whole public calls against whole pre-migration calls;
 * they shared a name and carried different definitions — the new section
 * spells one).
 *
 * THE DEFINITION. A consumer entry times the WHOLE PUBLIC CALL a
 * consumer library spells today (its own shape guards, its own result
 * construction, the substrate call it delegates to — everything the
 * consumer's caller pays) against the WHOLE PRE-MIGRATION HAND ARM it
 * replaced, spelled verbatim from the pre-migration unit sources (the
 * #[cfg(simd)] walk and its #[cfg(not(simd))] twin), around the same
 * public-call shape. Both sides run under BOTH builds — the hand arm is
 * what the substrate's accelerated cores replaced, and its own
 * SIMD-off twin must keep agreeing — and the JS TypedArray twin of the
 * whole call's work rides the same V8 rounds (the parity reading). The
 * floor is the parity bar: the whole public call at or under 1.10x of
 * the JS loop that does the whole call's work, per engine, and at or
 * under 1.10x of the hand arm it replaced (the migration must not have
 * cost the consumer anything).
 *
 * The section lives inside the census record (one schema, one consumer
 * definition); the older records' divergent shapes (`lab/results/kernelcons*`,
 * `lab/results/nnmig.json`) are retired — see `lab/numerics/README.md`'s
 * supersession.
 */

import { performance } from "node:perf_hooks";
import { F32, bitsSumF32, fr } from "./table-base.mjs";

/** The consumer entry table: the configs the census's consumer section
 * takes today (the rows whose pre-migration hands exist in the tree's
 * history — the nn migration's own spellings, the tree's richest
 * consumer record). Each entry: the migrated public call, the pre-
 * migration hand pair (helper text + per-pass call), the shapes, and the
 * JS twin of the whole call's work. */
export const CONSUMERS = [
  {
    name: "consumer-nn-matmul-64",
    unit: "@rho-libs/nn",
    path: "Matrix.matmul",
    replaced: "the pre-migration nn/product.rho matmulImpl pair (the #[cfg(simd)] column walk and its scalar twin)",
    shape: { m: 64, k: 64, n: 64 },
    repsV8: 12,
    repsWasmtime: 240,
    // The migrated spelling: the real public call, the Matrix pair built
    // outside the rep loop (the caller's own construction cost rides the
    // fill, identically on both sides).
    migrated: {
      imports: ['import "nn/nn";'],
      helper: `
fn builtM(rows: i32, cols: i32, v: f32) -> nn.Matrix {
  let mut data: Array[f32] = Array.new(rows * cols, v);
  nn.Matrix { rows: rows, cols: cols, data: data }
}`,
      init: [
        "let m = ${m};",
        "let kk = ${k};",
        "let n2 = ${n};",
        "let a = builtM(m, kk, 1.25);",
        "let b = builtM(kk, n2, 0.5);",
        "let mut zdata: Array[f32] = Array.new(1, 0.0);",
      ],
      pass: [
        "let z = match a.matmul(b) { Ok(mm) => mm, Err(_) => return 1 };",
        "zdata = z.data;",
      ],
      sum: (rows) => [
        "let mut cki = 0;",
        `let cells = ${rows};`,
        "while cki < cells {",
        "  ck = ck + (zdata[cki].toBits() as i64);",
        "  cki += 1;",
        "}",
      ],
    },
    // The pre-migration hand arm, spelled verbatim (renamed handMatmul;
    // the same stand-ins the nn migration's own record spelled).
    hand: {
      imports: ['import "nn/nn";', 'import "std/simd";'],
      helper: `
fn builtM(rows: i32, cols: i32, v: f32) -> nn.Matrix {
  let mut data: Array[f32] = Array.new(rows * cols, v);
  nn.Matrix { rows: rows, cols: cols, data: data }
}

#[cfg(simd)]
fn handMatmul(a: nn.Matrix, b: nn.Matrix) -> Result[nn.Matrix, i32] {
  if a.cols != b.rows {
    return Err(1);
  }
  let m = a.rows;
  let kk = a.cols;
  let n = b.cols;
  let mut data: Array[f32] = Array.new(m * n, 0.0);
  let mut i = 0;
  while i < m {
    let aBase = i * kk;
    let oBase = i * n;
    let mut j = 0;
    while j + 4 <= n {
      let mut acc = F32x4.splat(0.0);
      let mut k = 0;
      while k < kk {
        acc = acc + F32x4.splat(a.data[aBase + k]) * b.data.loadF32x4Unchecked(k * n + j);
        k += 1;
      }
      data.storeF32x4Unchecked(oBase + j, acc);
      j += 4;
    }
    while j < n {
      let mut k = 0;
      while k < kk {
        data[oBase + j] += a.data[aBase + k] * b.data[k * n + j];
        k += 1;
      }
      j += 1;
    }
    i += 1;
  }
  Ok(nn.Matrix { rows: m, cols: n, data: data })
}

#[cfg(not(simd))]
fn handMatmul(a: nn.Matrix, b: nn.Matrix) -> Result[nn.Matrix, i32] {
  if a.cols != b.rows {
    return Err(1);
  }
  let m = a.rows;
  let kk = a.cols;
  let n = b.cols;
  let mut data: Array[f32] = Array.new(m * n, 0.0);
  let mut i = 0;
  while i < m {
    let aBase = i * kk;
    let oBase = i * n;
    let mut j = 0;
    while j < n {
      let mut k = 0;
      while k < kk {
        data[oBase + j] += a.data[aBase + k] * b.data[k * n + j];
        k += 1;
      }
      j += 1;
    }
    i += 1;
  }
  Ok(nn.Matrix { rows: m, cols: n, data: data })
}`,
      init: [
        "let m = ${m};",
        "let kk = ${k};",
        "let n2 = ${n};",
        "let a = builtM(m, kk, 1.25);",
        "let b = builtM(kk, n2, 0.5);",
        "let mut zdata: Array[f32] = Array.new(1, 0.0);",
      ],
      pass: [
        "let z = match handMatmul(a, b) { Ok(mm) => mm, Err(_) => return 1 };",
        "zdata = z.data;",
      ],
      sum: (rows) => [
        "let mut cki = 0;",
        `let cells = ${rows};`,
        "while cki < cells {",
        "  ck = ck + (zdata[cki].toBits() as i64);",
        "  cki += 1;",
        "}",
      ],
    },
    jsRun: (cfg) => {
      const m = cfg.m;
      const k = cfg.k;
      const n = cfg.n;
      return (reps) => {
        const t0 = performance.now();
        const a = new Float32Array(m * k).fill(1.25);
        const b = new Float32Array(k * n).fill(0.5);
        let z = new Float32Array(m * n);
        for (let r = 0; r < reps; r++) {
          const out = new Float32Array(m * n);
          for (let i = 0; i < m; i++) {
            const aBase = i * k;
            const oBase = i * n;
            for (let p = 0; p < k; p++) {
              const v = a[aBase + p];
              const bBase = p * n;
              for (let j = 0; j < n; j++) {
                out[oBase + j] = fr(out[oBase + j] + fr(v * b[bBase + j]));
              }
            }
          }
          z = out;
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(z), ms };
      };
    },
  },
];

/**
 * The consumer arms for one config, one engine spelling: { name ->
 * { source, build } } shapes the census's runners take. `clocked`
 * selects the wasmtime spelling (the same bodies; the caller wraps them
 * through the clocked driver builder).
 */
export function consumerArms(entry, cfg) {
  const arms = {};
  for (const side of ["migrated", "hand"]) {
    const spec = entry[side];
    arms[side] = { spec, cfg };
  }
  return arms;
}

export { bitsSumF32 };
