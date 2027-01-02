#!/usr/bin/env node
/**
 * The smallArray floor's premium decomposition: where the whole-call cost
 * goes at n=8, measured in the census harness's own shape (one process per
 * arm set, calibrated interleaved min-of-rounds, the same fill + checksum
 * law on every arm).
 *
 * The arms per row spell the layers of the whole call separately, all in
 * one driver so the codegen differences are exactly the layer's own:
 *
 *   plain     the in-driver plain twin (the smallArray baseline)
 *   lib       the whole public call, the tree's current spelling
 *   checks    the wrapper's shape checks + the Result answer, no walk
 *   core      the core's walk alone, through the same-shaped call
 *   straight  the tiny straight-line spelling, no loop scaffolding
 *   sel       the cure shape: checks + `if n == 8 { straight } else { walk }`
 *
 *   node lab/smallarray-decompose.mjs [--n 8] [--rounds 3] [--only add]
 *
 * Everything runs under the memory-bounded runner (the repo's law):
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *     --timeout 600 -- node lab/smallarray-decompose.mjs
 */

import { parseArgs } from "node:util";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import os from "node:os";
import { plainDriverSource, takeV8 } from "./numerics/harness.mjs";

const args = parseArgs({
  options: {
    n: { type: "string", default: "8" },
    rounds: { type: "string", default: "3" },
    only: { type: "string", default: "" },
    out: { type: "string", default: "" },
  },
});
const N = Number(args.values.n);
const ROUNDS = Number(args.values.rounds);
const ONLY = args.values.only;

/** The f64 elementwise set (kernels/vector.addInto / copyInto). Every
 * helper takes its arguments moved exactly like the library's own wrapper
 * and core, so the drop chain rides every arm the same way. */
const F64_SET = {
  name: "vector.addInto-f64",
  imports: ['import "kernels/vector";'],
  init: [
    "let n = ${n};",
    "let a: Array[f64] = Array.new(n, 1.25);",
    "let b: Array[f64] = Array.new(n, 0.5);",
    "let mut z: Array[f64] = Array.new(n, 0.0);",
  ],
  helper: `
fn probeChecks(mut z: Array[f64], a: Array[f64], b: Array[f64]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  Ok(())
}

fn probeCore(mut z: Array[f64], a: Array[f64], b: Array[f64]) -> unit {
  let n = a.len();
  let mut i = 0;
  while i + 2 <= n {
    z.storeF64x2Unchecked(i, a.loadF64x2Unchecked(i) + b.loadF64x2Unchecked(i));
    i += 2;
  }
  while i < n {
    z[i] = a[i] + b[i];
    i += 1;
  }
}

fn probeStraight(mut z: Array[f64], a: Array[f64], b: Array[f64]) -> unit {
  z[0] = a[0] + b[0];
  z[1] = a[1] + b[1];
  z[2] = a[2] + b[2];
  z[3] = a[3] + b[3];
  z[4] = a[4] + b[4];
  z[5] = a[5] + b[5];
  z[6] = a[6] + b[6];
  z[7] = a[7] + b[7];
}

fn probeInto(mut z: Array[f64], a: Array[f64], b: Array[f64]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  z.storeF64x2Unchecked(0, a.loadF64x2Unchecked(0) + b.loadF64x2Unchecked(0));
  z.storeF64x2Unchecked(2, a.loadF64x2Unchecked(2) + b.loadF64x2Unchecked(2));
  z.storeF64x2Unchecked(4, a.loadF64x2Unchecked(4) + b.loadF64x2Unchecked(4));
  z.storeF64x2Unchecked(6, a.loadF64x2Unchecked(6) + b.loadF64x2Unchecked(6));
  Ok(())
}

fn probeSel(mut z: Array[f64], a: Array[f64], b: Array[f64]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  if n == 8 {
    probeStraight(z, a, b);
  } else {
    probeCore(z, a, b);
  }
  Ok(())
}
`,
  arms: {
    plain: ["let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}"],
    lib: ["match vector.addInto(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    // checks = the wrapper's shape checks + the same inline walk, so the
    // arm's output matches and the delta over `plain` prices the checks
    // layer (the Result answer + the two length guards + the drop chain).
    checks: [
      "match probeChecks(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};",
      "let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}",
    ],
    core: ["probeCore(z, a, b);"],
    straight: ["probeStraight(z, a, b);"],
    sel: ["match probeSel(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    // inlineFloor = the whole call's semantics with every layer spelled in
    // the rep loop: checks, the straight-line windows, nothing else — no
    // call, no move, no Result. The absolute floor the pipeline could
    // answer for this call shape.
    inlineFloor: [
      "let n2 = a.len();",
      "if b.len() != n2 {",
      "  return 1;",
      "};",
      "if z.len() < n2 {",
      "  return 1;",
      "};",
      "z.storeF64x2Unchecked(0, a.loadF64x2Unchecked(0) + b.loadF64x2Unchecked(0));",
      "z.storeF64x2Unchecked(2, a.loadF64x2Unchecked(2) + b.loadF64x2Unchecked(2));",
      "z.storeF64x2Unchecked(4, a.loadF64x2Unchecked(4) + b.loadF64x2Unchecked(4));",
      "z.storeF64x2Unchecked(6, a.loadF64x2Unchecked(6) + b.loadF64x2Unchecked(6));",
    ],
    // inlineResult = inlineFloor plus the boxed Ok answer and its match —
    // the Result construction the *Into spelling owes, still with no call
    // and no move.
    single: ["match probeInto(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    inlineResult: [
      "let n2 = a.len();",
      "if b.len() != n2 {",
      "  return 1;",
      "};",
      "if z.len() < n2 {",
      "  return 1;",
      "};",
      "z.storeF64x2Unchecked(0, a.loadF64x2Unchecked(0) + b.loadF64x2Unchecked(0));",
      "z.storeF64x2Unchecked(2, a.loadF64x2Unchecked(2) + b.loadF64x2Unchecked(2));",
      "z.storeF64x2Unchecked(4, a.loadF64x2Unchecked(4) + b.loadF64x2Unchecked(4));",
      "z.storeF64x2Unchecked(6, a.loadF64x2Unchecked(6) + b.loadF64x2Unchecked(6));",
      "let res = Ok(());",
      "match res {",
      "  Ok(_) => {},",
      "  Err(_) => return 1,",
      "};",
    ],
  },
  sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits();", "  cki += 1;", "}"],
};

/** The bytes set (kernels/bytes.copyInto, the worst row). */
const BYTE_SET = {
  name: "bytes.copyInto-byte",
  imports: ['import "kernels/bytes";', 'import "kernels/vector";'],
  init: [
    "let n = ${n};",
    "let mut src = Bytes.new(n);",
    "let mut si = 0;",
    "while si < n {",
    "  src.push(0);",
    "  si += 1;",
    "}",
    "si = 0;",
    "while si < n {",
    "  src[si] = (si * 7 + 3) & 255;",
    "  si += 1;",
    "}",
    "let mut dst = Bytes.new(n);",
    "let mut di = 0;",
    "while di < n {",
    "  dst.push(0);",
    "  di += 1;",
    "}",
    "let srcWin = src[0..n];",
  ],
  helper: `
fn probeChecksB(mut dst: Bytes, src: Slice[byte]) -> Result[unit, vector.KerErr] {
  let n = src.len();
  if dst.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, dst.len()));
  }
  Ok(())
}

fn probeCoreB(mut dst: Bytes, src: Slice[byte], n: i32) -> unit {
  let mut i = 0;
  while i + 16 <= n {
    dst.storeI8x16Unchecked(i, src.loadI8x16Unchecked(i));
    i += 16;
  }
  while i < n {
    dst[i] = src[i];
    i += 1;
  }
}

fn probeStraightB(mut dst: Bytes, src: Slice[byte]) -> unit {
  dst[0] = src[0];
  dst[1] = src[1];
  dst[2] = src[2];
  dst[3] = src[3];
  dst[4] = src[4];
  dst[5] = src[5];
  dst[6] = src[6];
  dst[7] = src[7];
}

fn probeSelB(mut dst: Bytes, src: Slice[byte]) -> Result[unit, vector.KerErr] {
  let n = src.len();
  if dst.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, dst.len()));
  }
  if n == 8 {
    probeStraightB(dst, src);
  } else {
    probeCoreB(dst, src, n);
  }
  Ok(())
}
`,
  arms: {
    plain: ["let mut i = 0;", "while i < n {", "  dst[i] = src[i];", "  i += 1;", "}"],
    lib: ["match bytes.copyInto(dst, srcWin) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    checks: [
      "match probeChecksB(dst, srcWin) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};",
      "let mut i = 0;", "while i < n {", "  dst[i] = src[i];", "  i += 1;", "}",
    ],
    core: ["probeCoreB(dst, srcWin, n);"],
    straight: ["probeStraightB(dst, srcWin);"],
    sel: ["match probeSelB(dst, srcWin) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
  },
  sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + (dst[cki] as i64);", "  cki += 1;", "}"],
};

/** The reduction set (kernels/reduce.sum-f64): the generic blocked walk's
 * layers, plus the tiny straight-line schedule the same block order
 * answers for one block of eight (a0 takes the even cells, a1 the odd,
 * block = a0 + a1 — the exact per-cell order the generic loop runs at
 * lanes = 2). The local helpers price the call boundary and the
 * machinery separately: sumLocal is the generic body behind a same-shaped
 * call, sumTinyCall the straight-line schedule behind a same-shaped call
 * (what a tiny-size branch inside the library answers), sumChecks the
 * shape check + boxed Result alone over the plain inline walk. */
const SUM_SET = {
  name: "reduce.sum-f64",
  imports: ['import "kernels/reduce";', 'import "kernels/vector";'],
  init: [
    "let n = ${n};",
    "let a: Array[f64] = Array.new(n, 1.25);",
    "let asl = a[0..n];",
    "let mut s: f64 = 0.0;",
  ],
  helper: `
fn sumLocal(w: Slice[f64], count: i32) -> Result[f64, vector.KerErr] {
  if count % 1 != 0 {
    return Err(vector.KerErr.ShapeMismatch(0, 1, count));
  }
  let mut total: f64 = 0.0;
  let mut bs = 0;
  while bs < count {
    let mut be = bs + 8192;
    if be > count {
      be = count;
    }
    let mut a0: f64 = 0.0;
    let mut a1: f64 = 0.0;
    let mut i = bs;
    while i + 2 <= be {
      a0 = a0 + w[i];
      a1 = a1 + w[i + 1];
      i += 2;
    }
    let r = be - i;
    let mut k = 0;
    while k < r {
      let t = w[i + k];
      if k == 0 {
        a0 = a0 + t;
      } else {
        a1 = a1 + t;
      }
      k += 1;
    }
    total = total + (a0 + a1);
    bs = be;
  }
  return Ok(total);
}

fn sumTinyCall(w: Slice[f64], count: i32) -> Result[f64, vector.KerErr] {
  if count == 8 {
    let a0 = w[0] + w[2] + w[4] + w[6];
    let a1 = w[1] + w[3] + w[5] + w[7];
    return Ok(a0 + a1);
  }
  let mut total: f64 = 0.0;
  let mut i = 0;
  while i < count {
    total = total + w[i];
    i += 1;
  }
  return Ok(total);
}

fn sumChecks(w: Slice[f64], count: i32) -> Result[f64, vector.KerErr] {
  if count % 1 != 0 {
    return Err(vector.KerErr.ShapeMismatch(0, 1, count));
  }
  let mut total: f64 = 0.0;
  let mut i = 0;
  while i < count {
    total = total + w[i];
    i += 1;
  }
  return Ok(total);
}
`,
  arms: {
    plain: [
      "let mut total: f64 = 0.0;",
      "let mut bs = 0;",
      "while bs < n {",
      "  let mut be = bs + 8192;",
      "  if be > n {",
      "    be = n;",
      "  }",
      "  let mut a0: f64 = 0.0;",
      "  let mut a1: f64 = 0.0;",
      "  let mut i = bs;",
      "  while i + 2 <= be {",
      "    a0 = a0 + asl[i];",
      "    a1 = a1 + asl[i + 1];",
      "    i += 2;",
      "  }",
      "  let r = be - i;",
      "  let mut k = 0;",
      "  while k < r {",
      "    let w = asl[i + k];",
      "    if k == 0 {",
      "      a0 = a0 + w;",
      "    } else {",
      "      a1 = a1 + w;",
      "    }",
      "    k += 1;",
      "  }",
      "  total = total + (a0 + a1);",
      "  bs = be;",
      "}",
      "s = total;",
    ],
    lib: ["s = match reduce.sum[f64](asl) {", "  Ok(v) => v,", "  Err(_) => return 1,", "};"],
    straight: [
      "if n == 8 {",
      "  let a0 = asl[0] + asl[2] + asl[4] + asl[6];",
      "  let a1 = asl[1] + asl[3] + asl[5] + asl[7];",
      "  s = a0 + a1;",
      "} else {",
      "  return 1;",
      "}",
    ],
    local: ["s = match sumLocal(asl, n) {", "  Ok(v) => v,", "  Err(_) => return 1,", "};"],
    tinyCall: ["s = match sumTinyCall(asl, n) {", "  Ok(v) => v,", "  Err(_) => return 1,", "};"],
    checks: ["s = match sumChecks(asl, n) {", "  Ok(v) => v,", "  Err(_) => return 1,", "};"],
  },
  sum: ["ck = ck + s.toBits();"],
};

/** The vectorf32 set (kernels/vectorf32.addInto — the worst remaining
 * whole-call miss, 5.12x/3 at the committed face): the f64 set's layer
 * arms at f32, spelled against the shipped wrapper's own law. The pure
 * call-boundary probes ride their own set below (CALLF32_SET — the
 * harness's checksum law groups one take's arms, and the boundary arms
 * do not write z, so they take their own checksum group).
 *
 *   plain        the in-driver plain twin (the smallArray baseline)
 *   lib          the whole public call, the tree's current spelling
 *   checks       the wrapper's shape checks + the same inline walk, one
 *                same-shaped call — the checks layer over plain
 *   core         the core's walk alone, through a same-shaped unit call
 *   straight     the tiny straight-line spelling inline, no call
 *   sel          the cure shape: checks + `if n == 8 { straight } else { walk }`
 *   single       the whole call as ONE real call (checks + the tiny windows inside)
 *   inlineFloor  checks + the tiny windows fully inline — no call, no
 *                move, no Result: the pipeline's absolute floor
 *   inlineResult inlineFloor plus the boxed Ok answer and its match
 */
const VECTORF32_SET = {
  name: "vectorf32.addInto-f32",
  imports: ['import "kernels/vectorf32";', 'import "kernels/vector";'],
  init: [
    "let n = ${n};",
    "let a: Array[f32] = Array.new(n, 1.25);",
    "let b: Array[f32] = Array.new(n, 0.5);",
    "let mut z: Array[f32] = Array.new(n, 0.0);",
  ],
  helper: `
fn probeChecksF(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  Ok(())
}

fn probeCoreF(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> unit {
  let n = a.len();
  let mut i = 0;
  while i + 4 <= n {
    z.storeF32x4Unchecked(i, a.loadF32x4Unchecked(i) + b.loadF32x4Unchecked(i));
    i += 4;
  }
  while i < n {
    z[i] = a[i] + b[i];
    i += 1;
  }
}

fn probeStraightF(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> unit {
  z.storeF32x4Unchecked(0, a.loadF32x4Unchecked(0) + b.loadF32x4Unchecked(0));
  z.storeF32x4Unchecked(4, a.loadF32x4Unchecked(4) + b.loadF32x4Unchecked(4));
}

fn probeIntoF(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  probeStraightF(z, a, b);
  Ok(())
}

fn probeSelF(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  if n == 8 {
    probeStraightF(z, a, b);
  } else {
    probeCoreF(z, a, b);
  }
  Ok(())
}
`,
  arms: {
    plain: ["let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}"],
    lib: ["match vectorf32.addInto(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    checks: [
      "match probeChecksF(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};",
      "let mut i = 0;", "while i < n {", "  z[i] = a[i] + b[i];", "  i += 1;", "}",
    ],
    core: ["probeCoreF(z, a, b);"],
    straight: ["probeStraightF(z, a, b);"],
    sel: ["match probeSelF(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    single: ["match probeIntoF(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};"],
    inlineFloor: [
      "let n2 = a.len();",
      "if b.len() != n2 {",
      "  return 1;",
      "};",
      "if z.len() < n2 {",
      "  return 1;",
      "};",
      "z.storeF32x4Unchecked(0, a.loadF32x4Unchecked(0) + b.loadF32x4Unchecked(0));",
      "z.storeF32x4Unchecked(4, a.loadF32x4Unchecked(4) + b.loadF32x4Unchecked(4));",
    ],
    inlineResult: [
      "let n2 = a.len();",
      "if b.len() != n2 {",
      "  return 1;",
      "};",
      "if z.len() < n2 {",
      "  return 1;",
      "};",
      "z.storeF32x4Unchecked(0, a.loadF32x4Unchecked(0) + b.loadF32x4Unchecked(0));",
      "z.storeF32x4Unchecked(4, a.loadF32x4Unchecked(4) + b.loadF32x4Unchecked(4));",
      "let res = Ok(());",
      "match res {",
      "  Ok(_) => {},",
      "  Err(_) => return 1,",
      "};",
    ],
  },
  sum: ["let mut cki = 0;", "while cki < n {", "  ck = ck + z[cki].toBits();", "  cki += 1;", "}"],
};

/** The pure call-boundary set: the same three moved Array handles through
 * the same-shaped call, the same boxed answer type, NO checks and NO walk
 * — the ABI floor proper (the dup/release move chain + the wasm call +
 * the boxed Result return). callUnit answers unit, so callOnly − callUnit
 * names the boxed Result's boundary share. The arms write nothing, so
 * they ride their own checksum group in their own take. */
const CALLF32_SET = {
  name: "vectorf32.callBoundary-f32",
  imports: ['import "kernels/vectorf32";', 'import "kernels/vector";'],
  init: [
    "let n = ${n};",
    "let a: Array[f32] = Array.new(n, 1.25);",
    "let b: Array[f32] = Array.new(n, 0.5);",
    "let mut z: Array[f32] = Array.new(n, 0.0);",
    "let mut sink: i64 = 0;",
  ],
  helper: `
fn probeCallOnly(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> Result[unit, vector.KerErr] {
  Ok(())
}

fn probeCallUnit(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> unit {
}

fn probeCallUnitStore(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> unit {
  z[0] = a[0] + b[0];
}
`,
  arms: {
    callOnly: [
      "match probeCallOnly(z, a, b) {", "  Ok(_) => {},", "  Err(_) => return 1,", "};",
    ],
    callUnit: ["probeCallUnit(z, a, b);"],
    unitStore: ["probeCallUnitStore(z, a, b);"],
    discard: ["probeCallOnly(z, a, b);"],
    bind: ["let rv = probeCallOnly(z, a, b);"],
  },
  sum: ["ck = ck + sink;"],
};

const SETS = [F64_SET, BYTE_SET, SUM_SET, VECTORF32_SET, CALLF32_SET].filter((s) => ONLY === "" || s.name.includes(ONLY));

const CONFIG = { name: `decompose-n${N}`, n: N, reps: 20000 };

function driver(set, passBody) {
  return plainDriverSource({
    imports: set.imports,
    helper: set.helper,
    init: set.init,
    passBody,
    sumLines: set.sum,
  });
}

const recordOut = args.values.out;
const recordSets = {};
for (const set of SETS) {
  const arms = {};
  for (const [name, body] of Object.entries(set.arms)) {
    arms[name] = { rho: { source: driver(set, body) } };
  }
  const reps = set.name === "gemm" ? 8 : 20000;
  const res = await takeV8({ ...CONFIG, reps }, arms, { rounds: ROUNDS });
  const ns = (v) => ((v / reps) * 1e6).toFixed(1).padStart(7);
  const base = res.minMs.plain ?? res.minMs[Object.keys(res.minMs)[0]];
  console.log(`\n== ${set.name} n=${N} reps=${reps} ck=${res.checksum}`);
  for (const [name, ms] of Object.entries(res.minMs)) {
    console.log(`  ${name.padEnd(9)} ${ns(ms)}ns/call  ${(ms / base).toFixed(2)}x plain  cal=[${res.calibrationRatios.map((c) => c.ratio).join(", ")}]`);
  }
  if (recordOut !== "") {
    recordSets[set.name] = {
      reps,
      n: N,
      checksum: res.checksum,
      nsPerCall: Object.fromEntries(
        Object.entries(res.minMs).map(([name, ms]) => [name, Number(((ms / reps) * 1e6).toFixed(2))]),
      ),
      rounds: res.rounds,
      calibrationRatios: res.calibrationRatios.map((c) => c.ratio),
    };
  }
}
if (recordOut !== "") {
  const record = {
    schema: "rho-numerics-ab/1",
    record: "smallarray-decomp",
    date: new Date().toISOString().slice(0, 10),
    takenAt: new Date().toISOString(),
    machine: {
      node: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      cpus: os.cpus().length,
      cpu: os.cpus()[0]?.model ?? "unknown",
    },
    loadAverageAtStart: os.loadavg().map((v) => v.toFixed(2)).join(" "),
    loadAverageAtEnd: os.loadavg().map((v) => v.toFixed(2)).join(" "),
    method:
      "lab/smallarray-decompose.mjs's layer ladder over the worst remaining whole-call miss (kernels/vectorf32.addInto-f32) and the pure call boundary: same-process calibrated interleaved min-of-rounds, the checksum law grouping each set's arms (the boundary set rides its own group — its arms write nothing), one timed run = one main() = the fixed fill + reps passes + one checksum line",
    sets: recordSets,
  };
  writeFileSync(resolve(recordOut), `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written to ${resolve(recordOut)}`);
}
