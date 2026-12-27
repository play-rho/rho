/**
 * The operation table's shared base: the dtype names, the checksum
 * spellings, the JS bit-sum readers and the ROWS registry. The three
 * table parts (vectors, media, dense) import this module — no cycles.
 */

import { performance } from "node:perf_hooks";

export const F64 = "f64";
export const F32 = "f32";
export const I32 = "i32";

export const ROWS = [];

export function defRow(r) {
  r.id = `${r.module}.${r.op}-${r.dtype}`;
  ROWS.push(r);
  return r;
}

// --------------------------------------------------------------- checksum
// The drivers' checksum accumulations (the sum lines run once, after the
// rep loop, over the LAST pass's output). f32 patterns ride their i32
// reading sign-extended to i64 — every fill and every answer in these
// rows is positive, so the extension is the identity; the JS arms match
// exactly because a positive f32's high bit is zero.
export const ckF32 = (v) => `ck = ck + (${v}.toBits() as i64);`;
export const ckF64 = (v) => `ck = ck + ${v}.toBits();`;
export const ckI32 = (v) => `ck = ck + (${v} as i64);`;
export const ckByte = (v) => `ck = ck + (${v} as i64);`;
export const ckI64 = (v) => `ck = ck + ${v};`;

export function ckOf(ty) {
  return ty === F64 ? ckF64 : ty === F32 ? ckF32 : ckI32;
}

/** An array checksum loop into `ck` (unindented lines; the driver
 * builders add the body indentation). */
export function sumArray(arr, n, ckLine) {
  return [
    "let mut cki = 0;",
    `while cki < ${n} {`,
    `  ${ckLine(`${arr}[cki]`)}`,
    "  cki += 1;",
    "}",
  ];
}

export function sum3Array(a, b, c, n, ckLine) {
  return [
    "let mut cki = 0;",
    `while cki < ${n} {`,
    `  ${ckLine(`${a}[cki]`)}`,
    `  ${ckLine(`${b}[cki]`)}`,
    `  ${ckLine(`${c}[cki]`)}`,
    "  cki += 1;",
    "}",
  ];
}

// The match spellings (the trailing comma inside the braces is the form
// the repo's drivers use for the statement shape).
export const matchUnit = (call) => [`match ${call} {`, "  Ok(_) => {},", "  Err(_) => return 1,", "};"];
/** The pass statement for a call: Result answers match; a plain unit or
 * array answer is a plain statement. */
export const passStmt = (call, kind) => (kind === "result" ? matchUnit(call) : [`${call};`]);
export const assignStmt = (call, kind) =>
  kind === "result" ? [`z = match ${call} { Ok(m) => m, Err(_) => return 1 };`] : [`z = ${call};`];

// --------------------------------------------------------- JS checksums --
const JSDV = new DataView(new ArrayBuffer(8));
const TWO_32 = 4294967296n;
const MASK64 = 0xffffffffffffffffn;

export function bitsSumF64(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) {
    JSDV.setFloat64(0, a[i], true);
    ck = (ck + BigInt(JSDV.getUint32(4, true)) * TWO_32 + BigInt(JSDV.getUint32(0, true))) & MASK64;
  }
  return BigInt.asIntN(64, ck).toString();
}

export function bitsSumF32(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) {
    JSDV.setFloat32(0, a[i], true);
    // Sign-extend the 32-bit pattern into the sum, like the drivers'
    // `(toBits() as i64)` casts — a negative f32's pattern rides its
    // signed reading (the closure rows negate; the extension is the
    // identity for every positive pattern).
    ck = (ck + BigInt(JSDV.getUint32(0, true) | 0)) & MASK64;
  }
  return BigInt.asIntN(64, ck).toString();
}

export function sumI32(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) ck = (ck + BigInt(a[i])) & MASK64;
  return BigInt.asIntN(64, ck).toString();
}

export function sumBytes(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) ck = (ck + BigInt(a[i])) & MASK64;
  return BigInt.asIntN(64, ck).toString();
}

export function sumBigInt(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) ck = (ck + a[i]) & MASK64;
  return BigInt.asIntN(64, ck).toString();
}

export const fr = Math.fround;

export function ctorOf(ty) {
  return ty === F64 ? Float64Array : ty === F32 ? Float32Array : ty === I32 ? Int32Array : BigInt64Array;
}

export function jsSumOf(ty) {
  return ty === F64 ? bitsSumF64 : ty === F32 ? bitsSumF32 : ty === I32 ? sumI32 : sumBigInt;
}

export { performance };
