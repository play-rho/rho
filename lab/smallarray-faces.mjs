#!/usr/bin/env node
/**
 * The cured faces probe: the whole public call of every cured row against
 * its plain twin, one process, quiet-machine min-of-rounds — the face the
 * rework decisions need, without waiting for a full census take.
 *
 *   node lab/smallarray-faces.mjs
 */

import { plainDriverSource, takeV8 } from "./numerics/harness.mjs";

const N = 8;

const SETS = [
  {
    name: "vector.add-f64",
    imports: ['import "kernels/vector";'],
    init: [
      "let n = ${n};",
      "let a: Array[f64] = Array.new(n, 1.25);",
      "let b: Array[f64] = Array.new(n, 0.5);",
      "let mut z: Array[f64] = Array.new(n, 0.0);",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}"],
      lib: ["match vector.addInto(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits();", "  cki += 1;", "}"],
  },
  {
    name: "vector.axpy-f64",
    imports: ['import "kernels/vector";'],
    init: [
      "let n = ${n};",
      "let a: Array[f64] = Array.new(n, 1.25);",
      "let b: Array[f64] = Array.new(n, 0.5);",
      "let mut z: Array[f64] = Array.new(n, 0.0);",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  z[i] = 1.25 * a[i] + b[i];", "  i += 1;", "}"],
      lib: ["match vector.axpyInto(z, 1.25, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits();", "  cki += 1;", "}"],
  },
  {
    name: "vector.copy-f64",
    imports: ['import "kernels/vector";'],
    init: [
      "let n = ${n};",
      "let a: Array[f64] = Array.new(n, 1.25);",
      "let mut z: Array[f64] = Array.new(n, 0.0);",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  z[i] = a[i];", "  i += 1;", "}"],
      lib: ["match vector.copyInto(z, a) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits();", "  cki += 1;", "}"],
  },
  {
    name: "vectorf32.add-f32",
    imports: ['import "kernels/vectorf32";'],
    init: [
      "let n = ${n};",
      "let a: Array[f32] = Array.new(n, 1.25);",
      "let b: Array[f32] = Array.new(n, 0.5);",
      "let mut z: Array[f32] = Array.new(n, 0.0);",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}"],
      lib: ["match vectorf32.addInto(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits() as i64;", "  cki += 1;", "}"],
  },
  {
    name: "vectorf32.axpy-f32",
    imports: ['import "kernels/vectorf32";'],
    init: [
      "let n = ${n};",
      "let a: Array[f32] = Array.new(n, 1.25);",
      "let b: Array[f32] = Array.new(n, 0.5);",
      "let mut z: Array[f32] = Array.new(n, 0.0);",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  z[i] = 1.25 * a[i] + b[i];", "  i += 1;", "}"],
      lib: ["match vectorf32.axpyInto(z, 1.25, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits() as i64;", "  cki += 1;", "}"],
  },
  {
    name: "intvector.add-i32",
    imports: ['import "kernels/intvector";'],
    init: [
      "let n = ${n};",
      "let a: Array[i32] = Array.new(n, 3);",
      "let b: Array[i32] = Array.new(n, 5);",
      "let mut z: Array[i32] = Array.new(n, 0);",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}"],
      lib: ["match intvector.addInto(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + (z[cki] as i64);", "  cki += 1;", "}"],
  },
  {
    name: "bytes.add-byte",
    imports: ['import "kernels/bytes";'],
    init: [
      "let n = ${n};",
      "let mut cur = Bytes.new(n);",
      "let mut ci = 0;",
      "while ci < n {",
      "  cur.push(0);",
      "  ci += 1;",
      "}",
      "let mut prev = Bytes.new(n);",
      "let mut pj = 0;",
      "while pj < n {",
      "  prev.push(0);",
      "  pj += 1;",
      "}",
      "pj = 0;",
      "while pj < n {",
      "  prev[pj] = (pj * 13 + 5) & 255;",
      "  pj += 1;",
      "}",
    ],
    arms: {
      plain: ["let mut i = 0;", "while i < n {", "  cur[i] = cur[i] + prev[i];", "  i += 1;", "}"],
      lib: ["match bytes.addInto(cur, prev) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + (cur[cki] as i64);", "  cki += 1;", "}"],
  },
  {
    name: "convert.bf16ToF32",
    imports: ['import "kernels/convert";'],
    init: [
      "let n = ${n};",
      "let sb: Array[bf16] = Array.new(n, bf16.fromF32(1.25));",
      "let sbl = sb[0..n];",
      "let mut w: Array[f32] = Array.new(n, 0.0);",
    ],
    arms: {
      plain: [
        "let mut out: Array[f32] = Array.new(n, 0.0);",
        "let mut i = 0;",
        "while i < n {",
        "  out[i] = sbl[i].toF32();",
        "  i += 1;",
        "}",
        "w = out;",
      ],
      lib: ["w = match convert.bf16ToF32(sbl) {", "  Ok(v) => v,", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + w[cki].toBits() as i64;", "  cki += 1;", "}"],
  },
  {
    name: "reduce.sum-f64",
    imports: ['import "kernels/reduce";'],
    init: [
      "let n = ${n};",
      "let a: Array[f64] = Array.new(n, 1.25);",
      "let asl = a[0..n];",
      "let mut s: f64 = 0.0;",
    ],
    arms: {
      plain: [
        "let mut total: f64 = 0.0;",
        "let mut a0: f64 = 0.0;",
        "let mut a1: f64 = 0.0;",
        "let mut i = 0;",
        "while i + 2 <= n {",
        "  a0 = a0 + asl[i];",
        "  a1 = a1 + asl[i + 1];",
        "  i += 2;",
        "}",
        "let r2 = n - i;",
        "if r2 > 0 {",
        "  a0 = a0 + asl[i];",
        "}",
        "s = a0 + a1;",
      ],
      lib: ["s = match reduce.sum[f64](asl) {", "  Ok(v) => v,", "  Err(_) => return 1,", "};"],
    },
    sum: ["ck = ck + s.toBits();"],
  },
  {
    name: "gemm.matmulIntoF32",
    imports: ['import "kernels/gemm";'],
    init: [
      "let m = 8;",
      "let k = 8;",
      "let n = 8;",
      "let a: Array[f32] = Array.new(m * k, 1.25);",
      "let b: Array[f32] = Array.new(k * n, 0.5);",
      "let mut z: Array[f32] = Array.new(m * n, 0.0);",
    ],
    arms: {
      plain: [
        "let mut zi2 = 0;",
        "while zi2 < m * n {",
        "  z[zi2] = 0.0;",
        "  zi2 += 1;",
        "}",
        "let mut oi = 0;",
        "while oi < m {",
        "  let aBase = oi * k;",
        "  let oBase = oi * n;",
        "  let mut p = 0;",
        "  while p < k {",
        "    let v = a[aBase + p];",
        "    let bBase = p * n;",
        "    let mut oj = 0;",
        "    while oj < n {",
        "      z[oBase + oj] = z[oBase + oj] + v * b[bBase + oj];",
        "      oj += 1;",
        "    }",
        "    p += 1;",
        "  }",
        "  oi += 1;",
        "}",
      ],
      lib: ["match gemm.matmulIntoF32(z, a, b, m, k, n) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    },
    sum: ["let mut cki = 0;", "while cki < m * n {", "  ck = ck + z[cki].toBits() as i64;", "  cki += 1;", "}"],
  },
];

const CONFIG = { name: `faces-n${N}`, n: N, reps: 20000 };

function driver(set, passBody) {
  return plainDriverSource({
    imports: set.imports,
    helper: set.helper,
    init: set.init,
    passBody,
    sumLines: set.sum,
  });
}

for (const set of SETS) {
  const arms = {};
  for (const [name, body] of Object.entries(set.arms)) {
    arms[name] = { rho: { source: driver(set, body) } };
  }
  const reps = set.name.startsWith("gemm") ? 200 : 20000;
  const res = await takeV8({ ...CONFIG, reps }, arms, { rounds: 3 });
  const ns = (v) => ((v / reps) * 1e6).toFixed(1).padStart(7);
  const base = res.minMs.plain;
  console.log(
    `${set.name.padEnd(24)} plain=${ns(base)}ns  lib=${ns(res.minMs.lib)}ns  ratio=${(res.minMs.lib / base).toFixed(2)}x  cal=[${res.calibrationRatios.map((c) => c.ratio).join(", ")}]`,
  );
}
