/**
 * Seeded boundary fuzzer for the web glue's argument validation — the
 * argument-path twin of tools/fuzz.mjs's
 * compiler fuzz, in the same style: one seeded PRNG (mulberry32), a fixed
 * seed range run in full, a wall-clock budget that stops the run early and
 * reports honestly when a machine is pathologically slow.
 *
 * Target: the ES-module glue `rho build --web` writes beside a module — the
 * boundary's enforcement layer, where every parameter is validated in
 * JavaScript before anything crosses. One compiled module carries an export
 * per boundary kind (i32, i64, f32, f64, byte, bool, string, Bytes,
 * Array[byte], and the typed scalar arrays Array[i32], Array[i64],
 * Array[f32], Array[f64], Array[bool], Array[char] — boundary2's kinds
 * riding by copy) plus a six-kind mixed signature, and the fuzzer hammers
 * EVERY export of that module with seeded malformed argument tuples:
 * garbage types, huge and out-of-range bigints, NaN and ±Infinity (and
 * their string spellings) aimed at the integer kinds, surrogate-laden
 * strings, view-like objects that only look like byte buffers, absurd
 * shadowed lengths, truncated argument lists, char positions probed with
 * surrogate code points and out-of-range scalars (2026 audit), and views
 * over detached ArrayBuffers. The typed scalar-array kinds (cov7) take the
 * same battery one shape deeper: wrong typed-array classes at every slot
 * width (a Uint8Array where an Int32Array is required, a BigInt64Array
 * where a Float64Array is), array-likes that only spell `.length`, plain
 * arrays carrying out-of-law elements (each named at its index), a plain
 * array whose shadowed length claims past the element-count bound, and
 * typed arrays over detached ArrayBuffers. The composite leg (rho_abi v1,
 * 2026 audit) extends the same module with the interop SOURCE shapes — a flat struct, a
 * nested struct, a three-variant enum, an `Option` over a struct and a
 * `Result` over a scalar/string — as exported parameters, and hammers the
 * glue's recursive validator with wrong-shaped shells, missing and extra
 * struct fields, unknown enum tags, wrong-kind payloads and non-null Option
 * garbage. The collection battery (rho_abi v1.2) extends the same module
 * with the tuple (the fixed-length JS array), Array[string], Array over an
 * exported struct, and the table-backed Map/Set over word keys, string keys
 * and heap values — wrong arities, wrong elements named at their index
 * (`xs[1]`, `t.0`) and table position (`#N.key`, `#N`), wrong table classes,
 * lying `size` properties, always through the same JS mirror that predicts
 * the exact `parameter 'p…path'` message (the ABI v2 source label). The
 * throws battery (item 82) extends the import module with a `throws` extern
 * and hammers the catch law: the Err arm's two facts (the constructor name
 * and the message text; a non-Error throw rides `typeof`/`String`), the Ok
 * arm, and the poisoned Ok arm's refusal naming the import and the Ok arm
 * over an in-code-audited garbage pool (the rich-result garbage with its
 * valid-i32 entries removed), on fresh instances — the raising call takes
 * the trap unwind. The value-mode battery (item 82) builds a PROJECT (the
 * `[web.results]` manifest table is project-shaped) and pins the law the
 * mode must not have changed: every argument still checked before anything
 * crosses, both arms answering as values, the leak law on both.
 *
 * Laws, per call:
 *   - Malformed input ALWAYS raises exactly a TypeError whose message names
 *     the export and the FIRST malformed parameter, spelled with the exact
 *     phrase the glue's validator uses. Never a wasm trap — a
 *     WebAssembly.RuntimeError escaping this harness is the failure this
 *     fuzzer exists to catch — and never any other error shape.
 *   - A rejected call never crossed the boundary: the module's live-object
 *     count is unchanged afterwards.
 *   - Valid input never raises: the call returns and leaves zero live
 *     objects (parameters and results balance across the boundary).
 *   - Never corruption: canonical calls before and after the fuzz return
 *     bit-identical results, and a string with unpaired surrogates crosses
 *     under the stated replacement law (U+FFFD), never as an error.
 *
 * The worker-isolation law of tools/fuzz.mjs (mutated programs may not
 * terminate, so they run in a fresh worker) does not apply here: this
 * harness drives one fixed module whose exports are total for every VALID
 * input — no division by a host-supplied integer, no unchecked indexing —
 * so no call can loop or trap. Only the glue's validation and small wasm
 * calls run, in-thread.
 *
 * Usage: node --test tools/boundary-fuzz.test.mjs
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";


const CLI = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));

// The fuzz module: one export per boundary kind plus a six-kind mix. Every
// function is total for VALID inputs of its signature — wrapping adds,
// saturating float-to-int casts, byte wrap, string and buffer echoes — so
// the only way a call can trap is a validation hole, which is the bug class
// this fuzzer hunts.
const MODULE_SOURCE = [
  "pub fn addI32(a: i32, b: i32) -> i32 {",
  "  a + b",
  "}",
  "",
  "pub fn addI64(a: i64, b: i64) -> i64 {",
  "  a + b",
  "}",
  "",
  "pub fn halfF64(d: f64) -> f64 {",
  "  d / 2.0",
  "}",
  "",
  "pub fn halfF32(f: f32) -> f32 {",
  "  f / 2.0",
  "}",
  "",
  "pub fn wrapByte(b: byte) -> byte {",
  "  b + 1",
  "}",
  "",
  "pub fn notBool(t: bool) -> bool {",
  "  !t",
  "}",
  "",
  "pub fn echoStr(s: string) -> string {",
  "  s",
  "}",
  "",
  "pub fn lenBytes(b: Bytes) -> i32 {",
  "  b.len()",
  "}",
  "",
  "pub fn copyBytes(a: Array[byte]) -> Array[byte] {",
  "  a",
  "}",
  "",
  // The typed scalar-array kinds (boundary2's 8..13), one export each.
  // Every body is total for VALID inputs: the i32 sum widens into i64 (2^31
  // elements of |x| < 2^31 stays inside i64), the i64 fold is xor (total for
  // every bit pattern), the float sums accumulate finite-or-infinity (a
  // valid f64 pool can sum to Infinity — still no trap), the bool count and
  // the char sum stay inside their integer widths.
  "pub fn sumI32(xs: Array[i32]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i) as i64;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn xorI64(xs: Array[i64]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t = t ^ xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn sumF32(xs: Array[f32]) -> f64 {",
  "  let mut t: f64 = 0.0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i) as f64;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn sumF64(xs: Array[f64]) -> f64 {",
  "  let mut t = 0.0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn countTrue(xs: Array[bool]) -> i32 {",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    if xs.get(i) { t += 1; }",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn sumChars(xs: Array[char]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += (xs.get(i) as i32) as i64;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "",
  "pub fn echoChar(c: char) -> char {",
  "  c",
  "}",
  "",
  "pub fn mixChar(c: char, n: i32) -> i32 {",
  "  c as i32 + n",
  "}",
  "",
  "pub fn mix(s: string, n: i32, b: Bytes, t: bool, d: f64, l: i64) -> i32 {",
  "  s.len() + n + b.len() + (if t { 1 } else { 0 }) + (d as i32) + (l as i32)",
  "}",
  "",
  // The composite leg (rho_abi v1): the interop SOURCE shapes (packages/
  // compiler/test/interop-values.test.ts) as exported PARAMETERS, so the
  // fuzzer hammers the glue's recursive validator, not only its leaf kinds.
  "pub struct Point {",
  "  x: f64,",
  "  y: f64,",
  "  label: string,",
  "}",
  "pub struct Line {",
  "  a: Point,",
  "  b: Point,",
  "}",
  "pub enum Shape {",
  "  Circle(f64),",
  "  Pigment(string, i32),",
  "  Bare,",
  "}",
  "pub fn reflect(p: Point) -> Point {",
  "  Point { x: p.y, y: p.x, label: p.label }",
  "}",
  "pub fn ends(l: Line) -> Line {",
  "  Line { a: l.b, b: l.a }",
  "}",
  "pub fn area(s: Shape) -> f64 {",
  "  match s {",
  "    Shape.Circle(r) => 3.0 * r * r,",
  "    _ => 0.0,",
  "  }",
  "}",
  "pub fn maybe(p: Option[Point]) -> i64 {",
  "  match p {",
  "    Some(q) => q.x as i64 + q.y as i64,",
  "    None => -1,",
  "  }",
  "}",
  "pub fn unwrap(r: Result[i32, string]) -> i32 {",
  "  match r {",
  "    Ok(v) => v,",
  "    Err(e) => 0 - e.len() as i32,",
  "  }",
  "}",
  "",
  // The collection kinds (rho_abi v1.2): the tuple as the fixed-length JS
  // array, the element-walking arrays, and the table-backed Map/Set over
  // word keys, string keys and heap values. Exported as parameters so the
  // fuzzer hammers their validators too (the composite battery below).
  "pub fn echoPair(t: (i32, string)) -> (i32, string) {",
  "  t",
  "}",
  "pub fn countNames(xs: Array[string]) -> i32 {",
  "  xs.len()",
  "}",
  "pub fn countPts(xs: Array[Point]) -> i32 {",
  "  xs.len()",
  "}",
  "pub fn tabSize(m: Map[string, i32]) -> i32 {",
  "  m.len()",
  "}",
  "pub fn wideMap(m: Map[i32, i64]) -> i32 {",
  "  m.len()",
  "}",
  "pub fn keyI64(m: Map[i64, i32]) -> i32 {",
  "  m.len()",
  "}",
  "pub fn tagSet(s: Set[string]) -> i32 {",
  "  s.len()",
  "}",
  "pub fn setInts(s: Set[i32]) -> i32 {",
  "  s.len()",
  "}",
  "",
].join("\n");

/** Every export of the fuzz module, with its rho_abi parameter kinds. */
// `params` carries each export's ABI v2 source parameter names — the labels
// the glue's TypeErrors spell.
const EXPORTS = [
  { name: "addI32", params: ["a", "b"], kinds: ["i32", "i32"] },
  { name: "addI64", params: ["a", "b"], kinds: ["i64", "i64"] },
  { name: "halfF64", params: ["d"], kinds: ["f64"] },
  { name: "halfF32", params: ["f"], kinds: ["f32"] },
  { name: "wrapByte", params: ["b"], kinds: ["byte"] },
  { name: "notBool", params: ["t"], kinds: ["bool"] },
  { name: "echoStr", params: ["s"], kinds: ["string"] },
  { name: "lenBytes", params: ["b"], kinds: ["Bytes"] },
  { name: "copyBytes", params: ["a"], kinds: ["Array[byte]"] },
  { name: "sumI32", params: ["xs"], kinds: ["Array[i32]"] },
  { name: "xorI64", params: ["xs"], kinds: ["Array[i64]"] },
  { name: "sumF32", params: ["xs"], kinds: ["Array[f32]"] },
  { name: "sumF64", params: ["xs"], kinds: ["Array[f64]"] },
  { name: "countTrue", params: ["xs"], kinds: ["Array[bool]"] },
  { name: "sumChars", params: ["xs"], kinds: ["Array[char]"] },
  { name: "echoChar", params: ["c"], kinds: ["char"] },
  { name: "mixChar", params: ["c", "n"], kinds: ["char", "i32"] },
  { name: "mix", params: ["s", "n", "b", "t", "d", "l"], kinds: ["string", "i32", "Bytes", "bool", "f64", "i64"] },
];

// The exact phrases the glue's validator spells (packages/cli/src/glue.ts,
// `expectedOf`): the fuzzer asserts the FULL message, so a wording change
// in the glue fails here loudly instead of drifting silently. web.test.mjs
// pins the same spellings by hand; this table drives thousands of calls.
const MAX_BYTES = 2147483647;
// The typed scalar-array element bounds (glue.ts's MAX_WORDS / MAX_WIDE):
// a word-slot kind allocates 4*len bytes, a wide kind 8*len — both inside
// the i32 allocation ceiling.
const MAX_WORDS = Math.floor(MAX_BYTES / 4);
const MAX_WIDE = Math.floor(MAX_BYTES / 8);
// The element phrases, named once so the array rows below spell the exact
// same text the glue builds by calling expectedOf per element kind.
const PHRASE_I32 = "an i32 (integer in [-2147483648, 2147483647])";
const PHRASE_I64 = "an i64 (bigint, or a safe integer number)";
const PHRASE_F = "a number (NaN and ±Infinity pass through exactly)";
const PHRASE_CHAR =
  "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)";
const PHRASE = {
  i32: PHRASE_I32,
  i64: PHRASE_I64,
  f32: PHRASE_F,
  f64: PHRASE_F,
  byte: "a byte (integer in [0, 255])",
  char: PHRASE_CHAR,
  bool: "a boolean",
  string: "a string",
  Bytes: "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)",
  "Array[byte]": "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)",
  "Array[i32]": `an Int32Array or a number[] whose elements are each ${PHRASE_I32}`,
  "Array[i64]": `a BigInt64Array or a bigint[] whose elements are each ${PHRASE_I64}`,
  "Array[f32]": `a Float32Array or a number[] whose elements are each ${PHRASE_F}`,
  "Array[f64]": `a Float64Array or a number[] whose elements are each ${PHRASE_F}`,
  "Array[bool]": "an array whose elements are each a boolean (boolean[])",
  "Array[char]": `a Uint32Array or a number[] whose elements are each ${PHRASE_CHAR}`,
};

// The typed scalar-array machinery the fuzzer mirrors (glue.ts's
// ARRAY_ELEM_INFO): the exact typed-array class a validated argument may
// ride (null for bool — JS has no boolean typed array, so Array[bool] takes
// only the plain array), the element scalar whose law a plain array's
// elements walk, and the element-count bound the glue checks FIRST.
const ARRAY_KINDS = {
  "Array[i32]": { ctor: Int32Array, scalar: "i32", bound: MAX_WORDS },
  "Array[i64]": { ctor: BigInt64Array, scalar: "i64", bound: MAX_WIDE },
  "Array[f32]": { ctor: Float32Array, scalar: "f32", bound: MAX_WORDS },
  "Array[f64]": { ctor: Float64Array, scalar: "f64", bound: MAX_WIDE },
  "Array[bool]": { ctor: null, scalar: "bool", bound: MAX_WORDS },
  "Array[char]": { ctor: Uint32Array, scalar: "char", bound: MAX_WORDS },
};

/** JS mirror of the glue's per-kind validation (the TypeError oracle). */
function malformedOf(kind, value) {
  switch (kind) {
    case "i32":
      return typeof value === "number" && Number.isSafeInteger(value) &&
        value >= -2147483648 && value <= 2147483647
        ? undefined
        : "type";
    case "byte":
      return typeof value === "number" && Number.isSafeInteger(value) &&
        value >= 0 && value <= 255
        ? undefined
        : "type";
    case "char":
      // The glue's char law: a Unicode scalar value — in [0, 0x10ffff] and
      // outside the surrogate range [0xd800, 0xdfff].
      return typeof value === "number" && Number.isSafeInteger(value) &&
        value >= 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
        ? undefined
        : "type";
    case "i64":
      // The glue's i64 law: a bigint in range, or a safe integer number
      // (|v| <= 2^53 - 1, inside the i64 range by construction).
      return (
        (typeof value === "bigint" &&
          value >= -9223372036854775808n && value <= 9223372036854775807n) ||
        (typeof value === "number" && Number.isSafeInteger(value))
      )
        ? undefined
        : "type";
    case "f32":
    case "f64":
      return typeof value === "number" ? undefined : "type";
    case "bool":
      return typeof value === "boolean" ? undefined : "type";
    case "string":
      return typeof value === "string" ? undefined : "type";
    default:
      if (ARRAY_KINDS[kind] !== undefined) return malformedArrayOf(kind, value);
      // Bytes, Array[byte]: the byte-view law (declaration polish) — the
      // unsigned 8-bit views and a DataView cross; the wrong element type
      // (Int8Array, BigUint64Array) and the bare ArrayBuffer stay refused.
      const isByteKindView = value instanceof Uint8Array || value instanceof Uint8ClampedArray || value instanceof DataView;
      if (!isByteKindView) return "type";
      if (value.length > MAX_BYTES) return "length";
      // A view over a detached ArrayBuffer: byteLength 0 and the buffer's
      // slice throws — the glue refuses it by name before allocating.
      if (value.byteLength === 0 && detachedOf(value)) return "detached";
      return undefined;
  }
}

/**
 * JS mirror of the glue's typed scalar-array parameter law, in the glue's
 * own check order: (1) the element-count bound — checked BEFORE the shape,
 * so a shadowed length fails with the count phrase even when the shape is
 * wrong too; (2) the exact typed-array class or a plain array; (3) a plain
 * array's element walk, each element under its scalar's law, the first bad
 * one named at its index (a typed array's elements carry their class's own
 * law — no walk); (4) the detached probe over a byteLength-0 typed array.
 * Returns the same string forms as `malformedOf` for the position-level
 * failures, or `{ at, phrase }` naming a plain array's first bad element.
 */
function malformedArrayOf(kind, value) {
  const info = ARRAY_KINDS[kind];
  // (1) The count bound: any length claim past the bound fails first (a
  // typed array cannot lie — `length` is a non-writable own property — but
  // a plain array's can be shadowed, and a sparse one claims for free).
  if (typeof value?.length === "number" && value.length > info.bound) return "length";
  // (2) The shape: the exact class, or a plain array (array-likes that only
  // spell `.length` fail here).
  const typed = info.ctor !== null && value instanceof info.ctor;
  const plain = Array.isArray(value);
  if (!typed && !plain) return "type";
  // (3) The plain array's element walk under the element scalar's law.
  if (plain) {
    for (let j = 0; j < value.length; j++) {
      if (malformedOf(info.scalar, value[j]) !== undefined) {
        return { at: j, phrase: PHRASE[info.scalar] };
      }
    }
  }
  // (4) The detached probe: byteLength 0 over a dead buffer (the glue's
  // phrase says "typed array", the byte kinds' says "Uint8Array").
  if (typed && value.byteLength === 0 && detachedOf(value)) return "detached";
  return undefined;
}

/** The glue's own detachment probe: slicing a detached buffer throws. */
function detachedOf(a) {
  try {
    a.buffer.slice(0, 0);
    return false;
  } catch {
    return true;
  }
}

// Garbage pools: every entry MUST be malformed for its kind (audited
// against malformedOf — a valid value in a garbage pool would make the
// fuzzer demand a TypeError the glue correctly refuses to raise). The
// shared junk is shape garbage; the per-kind entries are boundary values
// that sit just outside each law.
const JUNK = [undefined, null, {}, [], () => 1, Symbol("fuzz")];
// The typed scalar-array pools cannot take JUNK's `[]`: the empty plain
// array is a VALID Array[T] for every one of these kinds, so a pool holding
// it would demand a TypeError the glue rightly refuses to raise.
const ARRAY_JUNK = JUNK.filter((v) => !Array.isArray(v));
const GARBAGE = {
  i32: [...JUNK, "42", "NaN", "Infinity", "-Infinity", 1.5, NaN, Infinity, -Infinity,
    2 ** 31, -(2 ** 31) - 1, 2 ** 53, 42n, 2n ** 31n, -(2n ** 63n)],
  i64: [...JUNK, "42", "1e999", 1.5, 2.5, NaN, Infinity, -Infinity,
    2 ** 53, 1e20, -(2 ** 53) - 2, 2n ** 63n, -(2n ** 63n) - 1n, 2n ** 64n, 2n ** 100n, -(2n ** 100n)],
  f32: [...JUNK, "1.5", "NaN", "Infinity", "-Infinity", 1n, 2n ** 64n],
  f64: [...JUNK, "1.5", "NaN", "Infinity", "-Infinity", 1n, 2n ** 64n],
  byte: [...JUNK, "128", "255", -1, 256, 1.5, 255.5, NaN, Infinity, -Infinity,
    0n, 2n ** 8n, 2 ** 31],
  char: [...JUNK, "65", -1, 0xd800, 0xdfff, 0x10ffff + 1, -0x10ffff - 1, 1.5, 65.5,
    NaN, Infinity, -Infinity, 0n, 65n, 2n ** 21n, 2 ** 31, 2 ** 53 + 1],
  bool: [undefined, null, 0, 1, -1, "true", "false", "", NaN, Infinity, {}, [], 1n, Symbol("fuzz")],
  string: [...JUNK, 42, -0, NaN, Infinity, 1n, 2n ** 64n],
  Bytes: [...JUNK, "bytes", 42, NaN, Infinity, 1n,
    new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2),
    { length: 4, 0: 1 }],
  "Array[byte]": [...JUNK, "bytes", 42, NaN, Infinity, 1n,
    new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2),
    { length: 4, 0: 1 }],
  // The typed scalar-array kinds: wrong-shaped shells, the wrong class at
  // every other slot width, array-likes that only spell `.length`, and plain
  // arrays whose elements break the element scalar's law (the first bad one
  // is named at its index) — plus one shadowed-length plain array and one
  // detached typed array per kind, the length and detachment refusals.
  "Array[i32]": [...ARRAY_JUNK, "rows", 42, NaN, true, 1n,
    new Uint8Array(4), new BigInt64Array(2), new Float64Array(2), new Uint32Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 2, 0: 1, 1: 2 },
    [1.5], [2 ** 31], [NaN], [1, undefined], [1n], [""],
    shadowedPlain(MAX_WORDS), makeDetachedOf(Int32Array)],
  "Array[i64]": [...ARRAY_JUNK, "rows", 42, NaN, true, 1,
    new Uint8Array(4), new Int32Array(2), new Float32Array(2), new BigUint64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 0n },
    [2 ** 53], [2n ** 63n], [-(2n ** 63n) - 1n], [0n, 1.5], ["x"], [7, 2.5],
    shadowedPlain(MAX_WIDE), makeDetachedOf(BigInt64Array)],
  "Array[f32]": [...ARRAY_JUNK, "rows", 42, true, 1n,
    new Int32Array(2), new Float64Array(2), new BigInt64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 1.5 },
    ["1.5"], [1n], [{}], [1, undefined],
    shadowedPlain(MAX_WORDS), makeDetachedOf(Float32Array)],
  "Array[f64]": [...ARRAY_JUNK, "rows", 42, true, 1n,
    new Int32Array(2), new Float32Array(2), new BigInt64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 1.5 },
    ["x"], [1n], [undefined],
    shadowedPlain(MAX_WIDE), makeDetachedOf(Float64Array)],
  "Array[bool]": [...ARRAY_JUNK, "rows", 42, 1, 0, NaN, 1n,
    new Int32Array(2), new Uint8Array(2), new DataView(new ArrayBuffer(8)),
    new ArrayBuffer(8), { length: 1, 0: true },
    [1], [0], ["true"], [null], [true, undefined],
    shadowedPlain(MAX_WORDS)],
  "Array[char]": [...ARRAY_JUNK, "rows", 42, true, 1n,
    new Int32Array(2), new Uint8Array(2), new Float64Array(2), new BigInt64Array(2),
    new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), { length: 1, 0: 65 },
    [0xd800], [0xdfff], [-1], [0x10ffff + 1], [65.5], ["A"], [1n], [65, undefined],
    shadowedPlain(MAX_WORDS), makeDetachedOf(Uint32Array)],
};

// Valid pools: values the boundary MUST accept, at its edges. NaN, ±Infinity
// and the string spellings of both are VALID for the float kinds — the
// stated NaN/Infinity rule — and malformed for every other kind.
const VALID = {
  i32: [0, -0, 1, -1, 7, 2147483647, -2147483648],
  i64: [0n, -1n, 1n, 42n, (1n << 63n) - 1n, -(1n << 63n),
    0, 5, -5, 2 ** 53 - 1, -(2 ** 53) + 1],
  f32: [0, -0.0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324],
  f64: [0, -0.0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324],
  byte: [0, 1, 127, 200, 255],
  char: [0, 1, 65, 0x10ffff, 0xd7ff, 0xe000, 0x1f389],
  bool: [true, false],
  string: ["", "rho", "héllo → 🎉", "\uD800", "\uDC00\uD800", "NaN", "Infinity", "x".repeat(64)],
  Bytes: [new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint8Array([255, 0, 128])],
  "Array[byte]": [new Uint8Array([9, 8, 7, 0]), new Uint8Array(1)],
  "Array[i32]": [new Int32Array([1, -2, 3]), new Int32Array(0), [4, 5, -2147483648, 2147483647]],
  "Array[i64]": [new BigInt64Array([1n, -2n]), new BigInt64Array(0), [7n, -(1n << 63n)],
    [7, 15], [7n, 8, -(2 ** 53) + 1]],
  "Array[f32]": [new Float32Array([1.5, -2.25]), new Float32Array(0), [0.5, NaN, Infinity]],
  "Array[f64]": [new Float64Array([1.5, -2.25]), new Float64Array(0), [0.5, NaN, -Infinity, 5e-324]],
  "Array[bool]": [[true, false], [], [true]],
  "Array[char]": [new Uint32Array([65, 0x1f389]), new Uint32Array(0), [0, 0x10ffff, 0xe000]],
};

// A Uint8Array whose (shadowed) length claims one byte past the glue's
// allocation bound: type-valid, length-malformed — the "absurd length"
// shape, refused up front before the module allocates anything.
const SHADOWED = new Uint8Array(0);
Object.defineProperty(SHADOWED, "length", { value: MAX_BYTES + 1 });

/** A Uint8Array over a detached ArrayBuffer (its buffer transferred away). */
function makeDetached() {
  const view = new Uint8Array(8);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  return view;
}

/** A typed scalar array over a detached ArrayBuffer (the detachment probe). */
function makeDetachedOf(ctor) {
  const view = new ctor(4);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  return view;
}

/**
 * A plain array whose shadowed length claims one element past the kind's
 * bound: shape-hostile (a sparse array holding one element) and refused by
 * the count law before any element walk.
 */
function shadowedPlain(bound) {
  const a = [1];
  a.length = bound + 1;
  return a;
}

// ---------- seeded PRNG (the tools/fuzz.mjs style) ----------
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t) ^ (t >>> 14)) >>> 0;
    return t / 4294967296;
  };
}

class R {
  constructor(seed) {
    this.next = mulberry32(seed);
  }
  f() {
    return this.next();
  }
  int(lo, hi) {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  chance(p) {
    return this.next() < p;
  }
}

// ---------- the fuzz run ----------
const SEEDS = 600; // the full seed range: 1..600, every seed run
const BUDGET_MS = 60000; // stop early (and say so) only on a pathological machine

// Build the fuzz module and load it through its generated glue, exactly the
// way a consumer does. One build for the whole file, at the top level (a
// describe callback may not await).
const buildDir = mkdtempSync(join(SCRATCH_ROOT, "rho-boundary-fuzz-"));
let m;
// The glue's module namespace: the source of the module-named error class
// (FuzzmodRhoError) the Result parameters are hostile-tested with (exported
// only when a Result crosses).
let glueNs;
try {
  const rhoFile = join(buildDir, "fuzzmod.rho");
  writeFileSync(rhoFile, MODULE_SOURCE);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", rhoFile, "-o", join(buildDir, "fuzzmod.wasm"), "--web"],
    { encoding: "utf8" },
  );
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(buildDir, "fuzzmod.js")));
  m = await glue.loadFuzzmod(readFileSync(join(buildDir, "fuzzmod.wasm")));
  glueNs = glue;
} finally {
  rmSync(buildDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// The import side of the boundary (the extern wrappers): a rich parameter
// arrives DECODED for the host, a rich result is allocated through the
// module's own rho_abi_alloc by the wrapper, and a wrong-shaped host return
// raises TypeError naming the import — never a module trap, and the module
// stays clean. Null is deliberately absent from every garbage pool: null is
// the boundary's ALLOCATION-FAILURE report (the call traps with the kind-6
// record by law), so the fuzzer must never feed it — the null law is pinned
// by a dedicated test in packages/cli/test/web.test.mjs.
// ---------------------------------------------------------------------------

const IMPORT_MODULE_SOURCE = [
  'extern "env" fn shout(s: string) -> i32;',
  'extern "env" fn fetch(b: Bytes) -> Bytes;',
  'extern "env" fn rows() -> Array[byte];',
  'extern "env" fn flip(t: bool) -> bool;',
  'extern "env" fn note(n: i32);',
  // The `throws` extern (item 82): the boundary's catch law. The wrapper
  // catches the host's exception and answers the auto `Result[i32, JsError]`
  // — the Ok arm the declared return, the Err arm `JsError { name, message }`
  // built from the thrown value. `probeParse` is the export the battery
  // drives: it observes both arms as a string the harness pins.
  'extern "dom" throws fn parse(s: string) -> i32;',
  // The extern-handle doors (item 80): one materializing door (twin — the
  // binding answers with its own object), one identity door (adopt — the
  // handle crosses back, the same host object answers), one plain door.
  'extern "dom" class Panel {',
  '  new(label: string);',
  '  fn adopt(self, other: Panel);',
  '  fn twin(self) -> Panel;',
  '  fn label(self) -> string;',
  '}',
  "pub fn drive(s: string, b: Bytes, t: bool, n: i32) -> i32 {",
  "  let f = fetch(b);",
  "  let mut total = shout(s) + f.len() + rows().len() + n + (if flip(t) { 1 } else { 0 });",
  "  total",
  "}",
  "pub fn probePanel(s: string) -> i32 {",
  "  let p = Panel.new(s);",
  "  let t = p.twin();",
  "  p.adopt(t);",
  "  p.label().len()",
  "}",
  // The shared-object shape: twin answers the binding's SHARED object, so
  // two module handles name one host row — the drop of both discharges the
  // row's count, and a second drive must behave identically (no stale-id
  // aliasing: the row emptied, the next materialization re-issues).
  "pub fn probeShared(s: string) -> i32 {",
  "  let p = Panel.new(s);",
  "  let a = p.twin();",
  "  let b = p.twin();",
  "  p.adopt(a);",
  "  p.adopt(b);",
  "  a.label().len() + b.label().len()",
  "}",
  "pub fn probeParse(s: string) -> string {",
  "  let r = parse(s);",
  "  match r {",
  '    Ok(v) => "ok",',
  '    Err(e) => e.name + "|" + e.message,',
  "  }",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

// The build for the import fuzz: same one-build-at-top-level shape as the
// export fuzz above.
// The per-call override the host fns answer with (null/undefined = honest).
// `parseThrow` (a thrown value) and `parseOk` (the Ok arm's raw answer) are
// the throws extern's two poisons — the catch law and the Ok-arm result law.
const importOverride = { fetch: null, rows: null, flip: undefined, parseThrow: null, parseOk: null };
// The extern-handle door's per-call override (null = honest): the value the
// twin door's binding answers instead of a fresh host object.
const panelOverride = { twin: null, shared: false };
// The objects the adopt door received, reset per canonical pin — the
// identity law reads this record (the SAME object twin answered, not a copy).
const panelAdopted = [];

/** The extern doors' honest binding: fresh objects materialize, identity records. */
const panelShared = { label: "shared", seen: 0 };

function panelHostFns() {
  return {
    "Panel.new": (label) => ({ label }),
    "Panel.adopt": (self, other) => {
      self.other = other;
      panelAdopted.push(other);
    },
    "Panel.twin": (self) =>
      panelOverride.twin !== null ? panelOverride.twin : panelOverride.shared === true ? panelShared : { label: `${self.label}-twin` },
    "Panel.label": (self) => self.label,
  };
}

/** The throws extern's honest host answer (the declared i32 arm). */
function hostParse(s) {
  if (importOverride.parseThrow !== null) throw importOverride.parseThrow;
  if (importOverride.parseOk !== null) return importOverride.parseOk;
  return s.length;
}
let importGlue = null;
let importBytes = null;

const importDir = mkdtempSync(join(SCRATCH_ROOT, "rho-import-fuzz-"));
let im;
try {
  const rhoFile = join(importDir, "impmod.rho");
  writeFileSync(rhoFile, IMPORT_MODULE_SOURCE);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", rhoFile, "-o", join(importDir, "impmod.wasm"), "--web"],
    { encoding: "utf8" },
  );
  assert.equal(build.status, 0, `import fuzz build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(importDir, "impmod.js")));
  // The host functions mirror honest behavior (shout answers rho's s.len()
  // — the UTF-8 byte length; flip mirrors its argument) unless the fuzz's
  // per-call override says otherwise: a poisoned value for the result-law
  // seeds, or a fixed result for the round-trip pins.
  im = await glue.loadImpmod(readFileSync(join(importDir, "impmod.wasm")), {
    imports: {
      env: {
        shout: (s) => new TextEncoder().encode(s).length,
        fetch: () => (importOverride.fetch !== null ? importOverride.fetch : new Uint8Array(0)),
        rows: () => (importOverride.rows !== null ? importOverride.rows : new Uint8Array(0)),
        flip: (t) => (importOverride.flip !== undefined ? importOverride.flip : t),
        note: () => {},
      },
      dom: {
        parse: hostParse,
      },
      rho_extern_dom: panelHostFns(),
    },
  });
  // A poisoned host return raises TypeError OUT of the module's own call —
  // the same unwind a trap takes — so the objects that call already
  // allocated stay stranded on that instance forever. The poison law is
  // therefore driven on FRESH instances (one per seed, discarded after),
  // and this `im` stays pristine for the canonical and round-trip pins.
  importGlue = glue;
  const wasmBytes = readFileSync(join(importDir, "impmod.wasm"));
  importBytes = () => wasmBytes;
} finally {
  rmSync(importDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// The [web.results] value mode (item 82): a per-export Result mode spelled in
// the manifest's table, so this battery builds a PROJECT (rho.toml +
// src/main.rho) — the manifest is project-shaped. The named export answers
// `{ ok: true, value } | { ok: false, error }` on the Err tag instead of
// throwing the RhoError; the boundary's own TypeError (a caller mistake)
// stays on the throw channel. The battery pins both arms, the leak law on
// both, and the argument law the mode must not have changed: nothing crosses
// before every argument is checked, whatever way the Err answers.
// ---------------------------------------------------------------------------

const RESULTS_TOML = [
  "[package]",
  'name = "results"',
  'version = "0.1.0"',
  "",
  "[web.results]",
  'checkedDiv = "value"',
  "",
].join("\n");

const RESULTS_MODULE_SOURCE = [
  "pub enum MathErr { Overflow, Negative(string) }",
  "pub fn checkedDiv(a: i32, b: i32) -> Result[i32, MathErr] {",
  "  if b == 0 {",
  '    Err(MathErr.Negative("division by zero"))',
  "  } else if a == -1 && b == -1 {",
  "    Err(MathErr.Overflow)",
  "  } else {",
  "    Ok(a / b)",
  "  }",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

const resultsDir = mkdtempSync(join(SCRATCH_ROOT, "rho-results-fuzz-"));
let resApp = null;
let resGlue = null;
try {
  writeFileSync(join(resultsDir, "rho.toml"), RESULTS_TOML);
  mkdirSync(join(resultsDir, "src"), { recursive: true });
  writeFileSync(join(resultsDir, "src", "main.rho"), RESULTS_MODULE_SOURCE);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", "-o", "out.wasm", "--web"],
    { encoding: "utf8", cwd: resultsDir },
  );
  assert.equal(build.status, 0, `results fuzz build failed: ${build.stderr}`);
  resGlue = await import(pathToFileURL(join(resultsDir, "out.js")));
  resApp = await resGlue.loadOut(readFileSync(join(resultsDir, "out.wasm")));
} finally {
  rmSync(resultsDir, { recursive: true, force: true });
}


// Garbage for a rich result: never null/undefined (the failure law), never a
// valid shape — every entry must raise the wrapper's TypeError.
const RESULT_GARBAGE = [42, -0, NaN, Infinity, "str", {}, [], () => 1, Symbol("fuzz"), 7n, true, false,
  new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2)];
// The byte-kind positions' audited pool (declaration polish's view law): a
// DataView IS a valid Bytes/Array[byte] result now — the audit removes
// exactly the accepted view from what the poison loop may feed those
// positions, and the assert holds the removal honest.
const BYTE_KIND_RESULT_GARBAGE = RESULT_GARBAGE.filter((v) => !(v instanceof DataView));
assert.deepEqual(
  RESULT_GARBAGE.filter((v) => !BYTE_KIND_RESULT_GARBAGE.includes(v)).map((v) => v.constructor.name),
  ["DataView"],
  "the byte-kind result audit removes exactly the accepted view",
);
// null/undefined absent: the allocation-failure report, never garbage
const BOOL_GARBAGE = [0, 1, -1, "true", NaN, {}, []];

// The throws extern's Ok-arm garbage: the rich-result garbage audited against
// the DECLARED return's own law (parse returns i32, so 42 and -0 are VALID
// answers the boundary must accept — the audit removes exactly those two, and
// every remaining entry must raise the wrapper's TypeError naming the Ok arm).
const OK_GARBAGE = RESULT_GARBAGE.filter(
  (v) => !(typeof v === "number" && Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647),
);
assert.deepEqual(
  RESULT_GARBAGE.filter((v) => !OK_GARBAGE.includes(v)),
  [42, -0],
  "the Ok-arm audit removes exactly the pool's valid-i32 entries",
);
const VALID_RESULT_POOLS = {
  string: ["", "rho", "héllo → 🎉"],
  Uint8Array: [new Uint8Array(0), new Uint8Array([1, 2, 3]), new Uint8Array([255, 0, 128])],
};

/** A fresh instance over the same bytes, sharing the override host fns. */
async function freshImport() {
  return importGlue.loadImpmod(importBytes(), {
    imports: {
      env: {
        shout: (s) => new TextEncoder().encode(s).length,
        fetch: () => (importOverride.fetch !== null ? importOverride.fetch : new Uint8Array(0)),
        rows: () => (importOverride.rows !== null ? importOverride.rows : new Uint8Array(0)),
        flip: (t) => (importOverride.flip !== undefined ? importOverride.flip : t),
        note: () => {},
      },
      dom: {
        parse: hostParse,
      },
      rho_extern_dom: panelHostFns(),
    },
  });
}

describe("boundary fuzz: the extern wrappers' host-return validation under seeded garbage", () => {
  /** The canonical result, re-pinned before and after the fuzz. */
  function assertImportCanonical(where) {
    importOverride.fetch = null;
    importOverride.rows = null;
    importOverride.flip = undefined;
    // shout("ab")=2 + fetch.len()=0 + rows.len()=0 + n=0 + flip(true) 1 = 3.
    assert.equal(im.drive("ab", new Uint8Array([9]), true, 0), 3, `${where}: drive`);
    assert.equal(im.liveObjects(), 0, `${where}: canonical import calls leave nothing live`);
  }

  it(`seeds 1..200: a wrong-shaped host return raises TypeError naming the import`, async () => {
    assertImportCanonical("before");
    let calls = 0;
    const t0 = Date.now();
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      // (1) One poisoned result position per seed, on a FRESH instance: the
      // raising call strands what it allocated (the trap unwind law), so
      // the instance is discarded after the law is pinned.
      const poisoned = r.int(0, 2);
      if (poisoned === 0) {
        importOverride.fetch = r.pick(BYTE_KIND_RESULT_GARBAGE);
      } else if (poisoned === 1) {
        importOverride.rows = r.pick(BYTE_KIND_RESULT_GARBAGE);
      } else {
        importOverride.flip = r.pick(BOOL_GARBAGE);
      }
      calls++;
      const fresh = await freshImport();
      let threw = false;
      let outcome;
      try {
        fresh.drive("s", new Uint8Array([1]), true, r.int(-1000, 1000));
      } catch (e) {
        threw = true;
        outcome = e;
      }
      const name = poisoned === 0 ? "env.fetch" : poisoned === 1 ? "env.rows" : "env.flip";
      assert.ok(threw, `seed ${seed}: a poisoned ${name} must raise`);
      assert.ok(outcome instanceof TypeError, `seed ${seed}: expected TypeError, got ${outcome?.constructor?.name}: ${outcome?.message}`);
      assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `seed ${seed}: a wasm trap escaped the wrapper`);
      assert.ok(outcome.message.startsWith(`${name}: the result must be`), `seed ${seed}: message names the import: ${outcome.message}`);
      importOverride.fetch = null;
      importOverride.rows = null;
      importOverride.flip = undefined;
      // (2) The wrapper decoded the string parameter before the host ran:
      // the recovery call (on the pristine instance) reads the exact text.
      calls++;
      const decodeProbe = "héllo";
      const n = r.int(0, 9);
      assert.equal(im.drive(decodeProbe, new Uint8Array(0), true, n), 6 + 0 + 0 + n + 1, `seed ${seed}: recovery call`);
      assert.equal(im.liveObjects(), 0, `seed ${seed}: recovery leaves nothing live`);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertImportCanonical("after");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`IMPORT FUZZ OK — 200 seeds, ${calls} extern-wrapper calls, ${seconds}s`);
  });

  it("valid rich results of every shape round-trip through the wrapper", () => {
    assertImportCanonical("valid before");
    for (const fetch of VALID_RESULT_POOLS.Uint8Array) {
      for (const rows of VALID_RESULT_POOLS.Uint8Array) {
        importOverride.fetch = fetch;
        importOverride.rows = rows;
        importOverride.flip = undefined; // flip mirrors its argument
        const want =
          new TextEncoder().encode("ab").length + fetch.length + rows.length + 3 + 1;
        assert.equal(im.drive("ab", new Uint8Array(0), true, 3), want, `fetch=${fetch.length} rows=${rows.length}`);
        assert.equal(im.liveObjects(), 0);
      }
    }
    // flip mirroring: a false argument adds 0, and the module still reads
    // the fetched bytes the wrapper allocated.
    importOverride.fetch = new Uint8Array([1, 2]);
    importOverride.rows = new Uint8Array([7]);
    assert.equal(im.drive("ab", new Uint8Array(0), false, 5), 2 + 2 + 1 + 5 + 0);
    assert.equal(im.liveObjects(), 0);
    importOverride.fetch = null;
    importOverride.rows = null;
  });
});

// ---------------------------------------------------------------------------
// The extern-handle doors (item 80): the materialization law under seeded
// garbage. The binding's answer to a materializing door (twin) is the
// host's OWN object — anything reference-shaped is a legal answer (the
// object's face is the host's; the SAME object answers identity when the
// module hands the handle back through adopt) — and anything else must
// raise TypeError naming the door, BEFORE anything materializes (no table
// row, no module record). Null stays absent: the allocation-failure
// report, never garbage. The security review rides this battery: a
// hostile binding's answer cannot forge a module-side record, and the
// leak law holds on the pristine instance across the whole run.
// ---------------------------------------------------------------------------

// The twin door's garbage: every entry that is not reference-shaped must
// raise. (Objects, arrays and functions are the VALID pool — the object
// table's law — pinned by the round-trip leg below.)
const EXTERN_HANDLE_GARBAGE = [42, -0, NaN, Infinity, "str", "", 7n, true, false, Symbol("fuzz")];
const EXTERN_HANDLE_VALID = [{ label: "v" }, [1, 2], () => 1];

describe("boundary fuzz: the extern-handle doors' materialization under seeded garbage", () => {
  /** The canonical drive, pinned before and re-pinned after the fuzz. */
  function assertPanelCanonical(where) {
    panelOverride.twin = null;
    panelAdopted.length = 0;
    assert.equal(im.probePanel("box"), 3, `${where}: the drive answers the label's length`);
    assert.equal(panelAdopted.length, 1, `${where}: the adopt door ran once`);
    assert.equal(panelAdopted[0].label, "box-twin", `${where}: the adopted object is twin's own answer`);
    assert.equal(im.liveObjects(), 0, `${where}: the drive leaves nothing live (both handles died at scope end)`);
  }

  it("pins the identity law and the valid pool before the fuzz", () => {
    assertPanelCanonical("before");
    // The shared-object law: one host object materialized TWICE (two module
    // handles, one table row behind them), both handles dropped at the
    // drive's scope end — and a second identical drive behaves identically:
    // the emptied row cannot alias, the next materialization re-issues, and
    // the binding still receives the same shared object it answered.
    panelOverride.shared = true;
    panelAdopted.length = 0;
    assert.equal(im.probeShared("s"), 12, `the shared drive answers the pair's lengths`);
    assert.deepEqual(panelAdopted, [panelShared, panelShared], `both adopts received the shared object`);
    assert.equal(im.liveObjects(), 0, `the shared drive leaves nothing live`);
    panelAdopted.length = 0;
    assert.equal(im.probeShared("s"), 12, `the second shared drive answers identically (no stale-id alias)`);
    assert.deepEqual(panelAdopted, [panelShared, panelShared], `the second drive's adopts receive the shared object`);
    assert.equal(im.liveObjects(), 0, `the second shared drive leaves nothing live`);
    panelOverride.shared = false;
    // The valid pool: every reference-shaped answer materializes and the
    // drive answers honestly (the label door reads the ORIGINAL object,
    // not the twin — "box".length = 3).
    for (const v of EXTERN_HANDLE_VALID) {
      panelOverride.twin = v;
      assert.equal(im.probePanel("box"), 3, `a ${Object.prototype.toString.call(v)} answer materializes`);
      assert.equal(im.liveObjects(), 0, "the round trip stays balanced");
    }
    panelOverride.twin = null;
  });

  it(`seeds 1..200: a non-reference-shaped twin answer raises TypeError naming the door`, async () => {
    assertPanelCanonical("before fuzz");
    const t0 = Date.now();
    let calls = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      const poison = r.pick(EXTERN_HANDLE_GARBAGE);
      panelOverride.twin = poison;
      // The raising call strands what it allocated (the unwind law), so
      // the poison drives on a FRESH instance, discarded after.
      const fresh = await freshImport();
      let threw = false;
      let outcome;
      try {
        calls++;
        fresh.probePanel("x");
      } catch (e) {
        threw = true;
        outcome = e;
      }
      assert.ok(threw, `seed ${seed}: a ${String(poison)} twin answer must raise`);
      assert.ok(outcome instanceof TypeError, `seed ${seed}: expected TypeError, got ${outcome?.constructor?.name}: ${outcome?.message}`);
      assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `seed ${seed}: a wasm trap escaped the wrapper`);
      assert.ok(
        outcome.message.startsWith("rho_extern_dom.Panel.twin: the result must be"),
        `seed ${seed}: message names the door: ${outcome.message}`,
      );
      assert.ok(
        outcome.message.includes("a Panel host object (an opaque dom handle)"),
        `seed ${seed}: message names the handle law: ${outcome.message}`,
      );
      panelOverride.twin = null;
      // The pristine instance's recovery call reads the honest door and
      // stays leak-free.
      calls++;
      assert.equal(im.probePanel("box"), 3, `seed ${seed}: recovery call`);
      assert.equal(im.liveObjects(), 0, `seed ${seed}: recovery leaves nothing live`);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertPanelCanonical("after fuzz");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`EXTERN-HANDLE FUZZ OK — 200 seeds, ${calls} door calls, ${seconds}s`);
  });
});

// ---------------------------------------------------------------------------
// The builtin dynamic's doors (item 132): the materialization law under
// seeded garbage. The dynamic result's binding accepts ANY JavaScript
// value — primitives included (a dynamic is "held opaque", not "held
// reference-shaped", the one law that separates it from the extern
// handles) — and every door crossing hands the value back as itself,
// never a copy, never a trap. The leak law holds across the whole run:
// every dynamic shell is a module object the drop walk releases.
// ---------------------------------------------------------------------------

const DYNAMIC_MODULE_SOURCE = [
  'extern "host" fn load() -> dynamic;',
  'extern "host" fn bounce(v: dynamic) -> i32;',
  'extern "host" fn takeText(s: string) -> i32;',
  "pub fn readName() -> i32 {",
  '  let name = load().get("name");',
  "  return bounce(name);",
  "}",
  "pub fn holdThrough(v: dynamic) -> i32 {",
  "  return bounce(v);",
  "}",
  "pub fn walkAll() -> i32 {",
  "  let mut seen = 0;",
  "  for v in load() {",
  "    bounce(v);",
  "    seen += 1;",
  "  }",
  "  return seen;",
  "}",
  "pub fn showLoad() -> i32 {",
  "  return takeText(load().json());",
  "}",
  "pub fn asI32() -> i32 {",
  "  let d = load();",
  '  let r = d.get("v") as? i32;',
  "  match r {",
  '    Result.Ok(v) => { d.set("seen", v); return 1; }',
  '    Result.Err(e) => { d.set("seen", e.message); return 2; }',
  "  }",
  "}",
  "pub fn asText() -> i32 {",
  "  let d = load();",
  '  let r = d.get("v") as? string;',
  "  match r {",
  '    Result.Ok(v) => { d.set("seen", v); return 1; }',
  '    Result.Err(e) => { d.set("seen", e.message); return 2; }',
  "  }",
  "}",
  "pub fn pushMix(v: dynamic) -> i32 {",
  '  v.set("nums", [11, 22, 33, 44]);',
  "  let mut b: Bytes = Bytes.new();",
  "  b.push(5);",
  "  b.push(6);",
  '  v.set("buf", b);',
  '  v.set("word", "mix");',
  '  let s: Set[string] = { "sv", "sw" };',
  '  v.set("members", s);',
  "  return 0;",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

// The dynamic battery's garbage: every value here must ride the doors
// opaquely — held, bounced, released — with no trap and no conversion
// (the leaf-conversion door is a later slice). The primitives among them
// pin the law that separates a dynamic from an extern handle: ANY value
// materializes.
const DYNAMIC_GARBAGE = [42, -0, NaN, Infinity, 7n, true, false, Symbol("fuzz"), { a: 1 }, [1], () => 1, null, undefined];
const DYNAMIC_VALID_STRINGS = ["ada", "", "a longer value"];

let dynamicGlue = null;
let dynamicBytes = null;
const dynamicDir = mkdtempSync(join(SCRATCH_ROOT, "rho-dynamic-fuzz-"));
let dm;
const dynamicObserved = [];
const dynamicText = [];
/** The per-call override: the host answers load() with this value (undefined = the honest host object). */
const dynamicOverride = { value: undefined };
const HOST_VALUE = { name: "ada", n: 42, b: true };

/** The host side every dynamic instance of this battery rides. */
function dynamicHostImports() {
  return {
    imports: {
      host: {
        load: () => (dynamicOverride.value !== undefined ? dynamicOverride.value : HOST_VALUE),
        bounce: (v) => {
          dynamicObserved.push(v);
          return 0;
        },
        takeText: (s) => {
          dynamicText.push(s);
          return 0;
        },
      },
    },
  };
}

try {
  const rhoFile = join(dynamicDir, "dynmod.rho");
  writeFileSync(rhoFile, DYNAMIC_MODULE_SOURCE);
  const build = spawnSync(process.execPath, [CLI, "build", rhoFile, "-o", join(dynamicDir, "dynmod.wasm"), "--web"], {
    encoding: "utf8",
  });
  assert.equal(build.status, 0, `dynamic fuzz build failed: ${build.stderr}`);
  dynamicGlue = await import(pathToFileURL(join(dynamicDir, "dynmod.js")));
  const wasmBytes = readFileSync(join(dynamicDir, "dynmod.wasm"));
  dynamicBytes = () => wasmBytes;
  dm = await dynamicGlue.loadDynmod(wasmBytes, dynamicHostImports());
} finally {
  rmSync(dynamicDir, { recursive: true, force: true });
}

/** A fresh instance over the same bytes: the raising drives' home (the fresh-instance law). */
async function freshDynamic() {
  return dynamicGlue.loadDynmod(dynamicBytes(), dynamicHostImports());
}

describe("boundary fuzz: the dynamic doors' materialization under seeded garbage", () => {
  /** The canonical drive, re-pinned around the fuzz. */
  function assertDynamicCanonical(where) {
    dynamicOverride.value = undefined;
    dynamicObserved.length = 0;
    assert.equal(dm.readName(), 0, `${where}: the nested read drives the doors`);
    assert.equal(dynamicObserved.length, 1, `${where}: one observation crossed`);
    assert.equal(dynamicObserved[0], "ada", `${where}: the nested read answers the host's own value`);
    assert.equal(dm.liveObjects(), 0, `${where}: the drives leave nothing live`);
  }

  it("pins the any-value materialization law before the fuzz", () => {
    assertDynamicCanonical("before");
    // The law that separates a dynamic from an extern handle: PRIMITIVES
    // materialize. Each valid string round-trips through the doors.
    for (const v of DYNAMIC_VALID_STRINGS) {
      dynamicOverride.value = v;
      dynamicObserved.length = 0;
      assert.equal(dm.holdThrough(v), 0, `a string value (${JSON.stringify(v)}) materializes`);
      assert.equal(dynamicObserved.length, 1);
      assert.ok(Object.is(dynamicObserved[0], v), `a string value (${JSON.stringify(v)}) crosses as itself`);
      assert.equal(dm.liveObjects(), 0, "the round trip stays balanced");
    }
    // An object and a function wrap too — held, bounced, released.
    const obj = { not: "a string" };
    const fn = () => 1;
    dynamicObserved.length = 0;
    assert.equal(dm.holdThrough(obj), 0, "an object value wraps");
    assert.equal(dynamicObserved[0], obj, "the object crosses as itself");
    assert.equal(dm.holdThrough(fn), 0, "a function value wraps");
    assert.equal(dynamicObserved[1], fn, "the function crosses as itself");
    assert.equal(dm.holdThrough(7), 0, "a number value wraps");
    assert.ok(Object.is(dynamicObserved[2], 7), "the number crosses as itself");
    assert.equal(dm.liveObjects(), 0, "the wrapped non-strings release cleanly");
  });

  it("seeds 1..200: any host value under the doors rides opaque — no trap, identity intact", () => {
    assertDynamicCanonical("before fuzz");
    const t0 = Date.now();
    let calls = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      const poison = r.pick(DYNAMIC_GARBAGE);
      // The host answers load() with an object carrying the poison under
      // "name" — the get door must fetch it and the bounce must hand the
      // value back as itself: no trap, no copy, no conversion.
      dynamicOverride.value = { name: poison };
      dynamicObserved.length = 0;
      let outcome;
      try {
        calls++;
        outcome = dm.readName();
      } catch (e) {
        assert.fail(`seed ${seed}: the ${String(poison)} value must ride the doors opaquely, not raise: ${e}`);
      }
      assert.equal(outcome, 0, `seed ${seed}: the drive completes`);
      assert.equal(dynamicObserved.length, 1, `seed ${seed}: the leaf bounced back once`);
      assert.ok(Object.is(dynamicObserved[0], poison), `seed ${seed}: a ${String(poison)} value crosses as itself`);
      assert.equal(dm.liveObjects(), 0, `seed ${seed}: the shells release cleanly`);
      dynamicOverride.value = undefined;
      dynamicObserved.length = 0;
      calls++;
      assert.equal(dm.readName(), 0, `seed ${seed}: recovery call`);
      assert.equal(dynamicObserved[0], "ada", `seed ${seed}: recovery reads the honest host`);
      assert.equal(dm.liveObjects(), 0, `seed ${seed}: recovery leaves nothing live`);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertDynamicCanonical("after fuzz");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`DYNAMIC FUZZ OK — 200 seeds, ${calls} door calls, ${seconds}s`);
  });

  it("the streaming walk and the JSON form under seeded garbage: opaque elements, named refusals", async () => {
    assertDynamicCanonical("before walk");
    // The walk over a host array: every yielded element rides the doors
    // opaquely — held, bounced, released — the materialization law, per
    // step. The iterator, the step wrappers and the element shells all
    // release through the drop walk.
    dynamicObserved.length = 0;
    dynamicOverride.value = [42, "ada", { n: 1 }, [2], null];
    assert.equal(dm.walkAll(), 5, "the walk yields the array's five elements");
    assert.equal(dynamicObserved.length, 5, "each element bounced once");
    assert.ok(Object.is(dynamicObserved[0], 42), "the number element crosses as itself");
    assert.ok(Object.is(dynamicObserved[1], "ada"), "the string element crosses as itself");
    assert.equal(dynamicObserved[2], dynamicOverride.value[2], "the object element crosses as itself");
    assert.equal(dynamicObserved[3], dynamicOverride.value[3], "the array element crosses as itself");
    assert.equal(dynamicObserved[4], null, "the null element crosses as itself");
    assert.equal(dm.liveObjects(), 0, "the walk's shells release cleanly");
    // A string walks its own iterator; the elements cross as themselves.
    dynamicObserved.length = 0;
    dynamicOverride.value = "ab";
    assert.equal(dm.walkAll(), 2, "a string's iterator walks two steps");
    assert.deepEqual(dynamicObserved, ["a", "b"], "the string's elements cross as themselves");
    assert.equal(dm.liveObjects(), 0, "the string walk's shells release cleanly");
    // The refusals raise on a fresh instance (the raising call takes the
    // trap unwind): a value with no iterator, a broken step.
    dynamicOverride.value = { name: "no iterator here" };
    const noIter = await freshDynamic();
    assert.throws(() => noIter.walkAll(), TypeError, "a non-iterable value refuses the walk by name");
    dynamicOverride.value = { [Symbol.iterator]: () => ({ next: () => 42 }) };
    const broken = await freshDynamic();
    assert.throws(() => broken.walkAll(), TypeError, "a broken step refuses by name");
    // The JSON form: stringify's own face over the honest host, the
    // bounded typeof form where stringify declines, the host's own
    // TypeError where it refuses (the cycle).
    dynamicOverride.value = undefined;
    dynamicText.length = 0;
    assert.equal(dm.showLoad(), 0, "the json drive completes");
    assert.equal(dynamicText[0], JSON.stringify(HOST_VALUE), "the JSON form is stringify's own face");
    dynamicOverride.value = () => 1;
    dynamicText.length = 0;
    assert.equal(dm.showLoad(), 0, "a declined value still spells a string");
    assert.equal(dynamicText[0], "(function)", "a function spells the bounded typeof form");
    dynamicOverride.value = Symbol("x");
    dynamicText.length = 0;
    assert.equal(dm.showLoad(), 0, "a symbol still spells a string");
    assert.equal(dynamicText[0], "(symbol)", "a symbol spells the bounded typeof form");
    dynamicOverride.value = (() => {
      const c = {};
      c.self = c;
      return c;
    })();
    const cyclic = await freshDynamic();
    assert.throws(() => cyclic.showLoad(), TypeError, "a cyclic value refuses the JSON form");
    dynamicOverride.value = undefined;
    assert.equal(dm.liveObjects(), 0, "the drives leave nothing live");
    assertDynamicCanonical("after walk");
  });

  it("seeds 1..200: the doors' rich rho values cross as keepable copies — stored values survive interleaved free-and-reuse", () => {
    assertDynamicCanonical("before push");
    const t0 = Date.now();
    let calls = 0;
    const stored = {};
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      // The set doors hand the host KEEPABLE values (the deep-copy law):
      // every push stores fresh copies, then the interleaved poison drive
      // frees and re-tenants module blocks around them. A stored borrow
      // would read freed bytes as data — the corruption the copy law
      // refuses, checked here per seed.
      for (const k of Object.keys(stored)) delete stored[k];
      calls++;
      assert.equal(dm.pushMix(stored), 0, `seed ${seed}: the push drives the set doors`);
      dynamicOverride.value = { name: r.pick(DYNAMIC_GARBAGE) };
      dynamicObserved.length = 0;
      calls++;
      assert.equal(dm.readName(), 0, `seed ${seed}: the interleaved drive runs`);
      assert.ok(Object.is(dynamicObserved[0], dynamicOverride.value.name), `seed ${seed}: the poison rides opaque`);
      // The stored copies read exactly what the module sent, and each is
      // the JS iterable its kind crosses as.
      assert.ok(stored.nums instanceof Int32Array, `seed ${seed}: the array crosses as the typed array`);
      assert.deepEqual([...stored.nums], [11, 22, 33, 44], `seed ${seed}: the array reads intact after the interleaved drive`);
      assert.ok(stored.buf instanceof Uint8Array, `seed ${seed}: Bytes crosses as a Uint8Array`);
      assert.deepEqual([...stored.buf], [5, 6], `seed ${seed}: the buffer reads intact after the interleaved drive`);
      assert.equal(stored.word, "mix", `seed ${seed}: the string crosses as itself`);
      assert.ok(stored.members instanceof Set, `seed ${seed}: the set crosses as the JS Set`);
      assert.equal(stored.members.size, 2, `seed ${seed}: the set's members ride intact`);
      dynamicOverride.value = undefined;
      dynamicObserved.length = 0;
      calls++;
      assert.equal(dm.readName(), 0, `seed ${seed}: recovery call`);
      assert.equal(dynamicObserved[0], "ada", `seed ${seed}: recovery reads the honest host`);
      assert.equal(dm.liveObjects(), 0, `seed ${seed}: the stores and drives release cleanly`);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertDynamicCanonical("after push");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`DYNAMIC PUSH FUZZ OK — 200 seeds, ${calls} door calls, ${seconds}s`);
  });

  it("seeds 1..200: the leaf conversion under seeded garbage — the check-first Err arm holds, order and shape varied", async () => {
    assertDynamicCanonical("before cast");
    const t0 = Date.now();
    let calls = 0;
    // The leaf law each door checks, mirroring the boundary walk's own
    // element checks exactly.
    const isI32 = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647;
    const isText = (v) => typeof v === "string";
    const probeArm = (leaf, v) => (leaf === "i32" ? isI32(v) : isText(v)) ? 1 : 2;
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      // Order varied per seed: which door runs first, then the other. The
      // Err arm builds through the same walk the Ok arm builds through —
      // the throws rows' catch law — so both arms' trees allocate and drop
      // under the battery's poison cycling, balanced per call.
      const doors = r.pick([["asI32", "asText"], ["asText", "asI32"]]);
      const poison = r.pick(DYNAMIC_GARBAGE);
      for (const doorName of doors) {
        const leaf = doorName === "asI32" ? "i32" : "string";
        dynamicOverride.value = { v: poison };
        dynamicObserved.length = 0;
        calls++;
        let arm;
        try {
          arm = dm[doorName]();
        } catch (e) {
          assert.fail(`seed ${seed}: the ${doorName} door must convert or refuse, not raise: ${e}`);
        }
        assert.equal(arm, probeArm(leaf, poison), `seed ${seed}: the ${doorName} door answers the leaf law's arm for ${String(poison)}`);
        const seen = dynamicOverride.value.seen;
        if (arm === 1) {
          if (leaf === "string") {
            assert.equal(seen, poison, `seed ${seed}: the Ok arm hands the host string back as itself`);
          } else {
            // The i32 leaf crosses as its word: -0 normalizes to 0 the
            // same law every i32 crossing keeps (a scalar carries no
            // signed zero), so the answer compares by value.
            if (poison === 0) {
              // The i32 leaf crosses as its word: -0 normalizes to +0, the
              // same law every i32 crossing keeps (a scalar carries no
              // signed zero).
              assert.ok(seen === 0 && Object.is(seen, 0), `seed ${seed}: the -0 leaf crosses as its +0 word (seen ${String(seen)})`);
            } else {
            assert.equal(seen, poison, `seed ${seed}: the Ok arm hands the number's word back (seen ${String(seen)} typeof ${typeof seen}, poison ${String(poison)} typeof ${typeof poison})`);
            }
          }
        } else {
          assert.equal(typeof seen, "string", `seed ${seed}: the Err arm carries the message text`);
          assert.match(seen, /must be/, `seed ${seed}: the Err arm carries the boundary's own phrase`);
        }
        assert.equal(dm.liveObjects(), 0, `seed ${seed}: the conversion tree releases cleanly`);
      }
      dynamicOverride.value = undefined;
      dynamicObserved.length = 0;
      calls++;
      assert.equal(dm.readName(), 0, `seed ${seed}: recovery call`);
      assert.equal(dynamicObserved[0], "ada", `seed ${seed}: recovery reads the honest host`);
      assert.equal(dm.liveObjects(), 0, `seed ${seed}: recovery leaves nothing live`);
      // Fresh instances carry the raising-law legs: a fresh instance per
      // handful of seeds answers the same arms.
      if (seed % 20 === 0) {
        const fresh = await freshDynamic();
        dynamicOverride.value = { v: poison };
        calls++;
        assert.equal(fresh.asI32(), probeArm("i32", poison), `seed ${seed}: the fresh instance answers the same arm`);
        assert.equal(fresh.liveObjects(), 0, `seed ${seed}: the fresh instance stays balanced`);
      }
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertDynamicCanonical("after cast");
    const castSeconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`DYNAMIC CAST FUZZ OK — 200 seeds, ${calls} door calls, ${castSeconds}s`);
  });
});

// ---------------------------------------------------------------------------
// The `throws` extern (item 82): the boundary's catch law under seeded
// garbage. The wrapper catches the host's exception and answers the auto
// `Result[i32, JsError]` — the module never sees the throw, only the Err
// arm's two facts (the constructor name and the message text; a non-Error
// throw rides `typeof`/`String`). The Ok arm is the host's plain answer,
// validated through the result descriptor BEFORE anything is built — a
// wrong-shaped return raises the same TypeError naming the import the
// unmarked wrappers raise, and the raising call takes the trap unwind (the
// fresh-instance law). The security review rides this battery: the host's
// exception never escapes as a trap, and only the two string facts cross.
// ---------------------------------------------------------------------------

describe("boundary fuzz: the throws extern's catch law under seeded garbage", () => {
  /** The canonical answers, pinned before and re-pinned after the fuzz. */
  function assertThrowsCanonical(where) {
    importOverride.parseThrow = null;
    importOverride.parseOk = null;
    assert.equal(im.probeParse("hi"), "ok", `${where}: the Ok arm carries the host's answer`);
    assert.equal(im.probeParse(""), "ok", `${where}: the empty string's 0-length answer is an Ok`);
    importOverride.parseThrow = new TypeError("bad input: boom");
    assert.equal(im.probeParse("boom"), "TypeError|bad input: boom", `${where}: the catch names the constructor`);
    importOverride.parseThrow = 42;
    assert.equal(im.probeParse("boom"), "number|42", `${where}: a non-Error throw rides typeof/String`);
    importOverride.parseThrow = {};
    assert.equal(im.probeParse("boom"), "object|[object Object]", `${where}: an object throw's two facts only`);
    importOverride.parseThrow = null;
    assert.equal(im.liveObjects(), 0, `${where}: caught and Ok calls leave nothing live`);
  }

  it("pins the catch law, the facts law and the Ok arm before the fuzz", () => {
    assertThrowsCanonical("before");
    // The caught exception crosses as the Err arm's two strings — the
    // thrown object itself (its stack, its own properties) never crosses.
    // A caller mistake on the probe's own parameter keeps the argument law.
    let outcome;
    try {
      im.probeParse(42);
    } catch (e) {
      outcome = e;
    }
    assert.ok(outcome instanceof TypeError, "a caller mistake stays a TypeError");
    assert.equal(outcome.message, `probeParse: parameter 's' must be a string`);
    assert.equal(im.liveObjects(), 0);
    assertThrowsCanonical("after pins");
  });

  it("seeds 1..200: a poisoned Ok arm raises on a fresh instance; the catch law holds on the pristine one", async () => {
    assertThrowsCanonical("fuzz start");
    let calls = 0;
    const t0 = Date.now();
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      // (1) The poisoned Ok arm: the wrapper's checkV runs before any
      // build, the raise takes the module call's unwind, and what the call
      // already allocated stays stranded — the fresh-instance law.
      importOverride.parseOk = r.pick(OK_GARBAGE);
      calls++;
      const fresh = await freshImport();
      let outcome;
      let threw = false;
      try {
        fresh.probeParse("s");
      } catch (e) {
        threw = true;
        outcome = e;
      }
      assert.ok(threw, `seed ${seed}: a poisoned Ok arm must raise`);
      assert.ok(outcome instanceof TypeError, `seed ${seed}: expected TypeError, got ${outcome?.constructor?.name}: ${outcome?.message}`);
      assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `seed ${seed}: a wasm trap escaped the wrapper`);
      assert.equal(
        outcome.message,
        `dom.parse: parameter 'result (Ok)' must be ${PHRASE_I32}`,
        `seed ${seed}: the refusal names the import and the Ok arm`,
      );
      importOverride.parseOk = null;
      // (2) The catch row on the pristine instance: a seeded throw shape
      // lands as exactly the two facts, nothing live.
      importOverride.parseThrow = seed % 3 === 0 ? 42 : seed % 3 === 1 ? new TypeError("bad input: boom") : {};
      const want = seed % 3 === 0 ? "number|42" : seed % 3 === 1 ? "TypeError|bad input: boom" : "object|[object Object]";
      calls++;
      assert.equal(im.probeParse("boom"), want, `seed ${seed}: the catch law's facts`);
      assert.equal(im.liveObjects(), 0, `seed ${seed}: the caught Err's tree released cleanly`);
      importOverride.parseThrow = null;
      // (3) The Ok row: the honest answer crosses wrapped.
      calls++;
      assert.equal(im.probeParse("hi"), "ok", `seed ${seed}: the Ok arm`);
      assert.equal(im.liveObjects(), 0, `seed ${seed}: the Ok arm leaves nothing live`);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertThrowsCanonical("after");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`THROWS FUZZ OK — 200 seeds, ${calls} throws-extern calls, ${seconds}s`);
  });
});

// ---------------------------------------------------------------------------
// The [web.results] value mode's battery: both arms answer as values, the
// caller mistake stays a TypeError, and nothing crosses before every
// argument is checked — the mode changes how the Err ANSWERS, never what
// crosses or when. The export's body is total for every VALID input the
// battery feeds: the seeded b pool never carries 0 (the Negative arm rides
// explicit pins) or -1 (with a = i32.MIN the division itself would trap —
// the wasm i32.div_s overflow the module's own law does not cover).
// ---------------------------------------------------------------------------

const RESULTS_VALID_A = [0, 5, -2, 7, 2147483647, -2147483648];
const RESULTS_VALID_B = [2, -2, 3, 7];

/** The module's arm, mirrored: which arm answers and with what payload. */
function checkedDivExpect(a, b) {
  if (b === 0) return { ok: false, payload: { tag: "Negative", f0: "division by zero" } };
  if (a === -1 && b === -1) return { ok: false, payload: "Overflow" };
  // An i32 division has no signed zero: trunc(0 / -2) is -0, the wasm
  // quotient is 0 — the `+ 0` normalizes the float artifact away.
  return { ok: true, value: Math.trunc(a / b) + 0 };
}

describe("boundary fuzz: the [web.results] value mode's argument law", () => {
  /** A short rendering of an argument tuple for failure messages. */
  function argSummary(args) {
    return args
      .map((a) => {
        if (typeof a === "bigint") return `${a}n`;
        if (typeof a === "number") return String(a);
        if (a === null) return "null";
        if (a === undefined) return "undefined";
        if (typeof a === "string") return JSON.stringify(a);
        if (typeof a === "function") return "fn";
        if (typeof a === "symbol") return "symbol";
        if (Array.isArray(a)) return "[]";
        if (a instanceof ArrayBuffer) return "ArrayBuffer";
        if (ArrayBuffer.isView(a)) return a.constructor.name;
        return typeof a;
      })
      .join(", ");
  }

  /** One caller mistake: exactly the argument law's TypeError, nothing live. */
  function resultsCallLaw(args, firstBad) {
    const at = `checkedDiv(${argSummary(args)})`;
    let outcome;
    let threw = false;
    try {
      resApp.checkedDiv(...args);
    } catch (e) {
      threw = true;
      outcome = e;
    }
    assert.ok(threw, `${at}: the caller mistake must raise`);
    assert.ok(outcome instanceof TypeError, `${at}: expected TypeError, got ${outcome?.constructor?.name}: ${outcome?.message}`);
    assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `${at}: a wasm trap escaped the boundary`);
    assert.equal(
      outcome.message,
      `checkedDiv: parameter '${firstBad === 0 ? "a" : "b"}' must be ${PHRASE_I32}`,
      `${at}: the mode must not have changed the argument law`,
    );
    assert.equal(resApp.liveObjects(), 0, `${at}: a rejected call must leave nothing live`);
  }

  /** Both arms and the leak law, pinned before and re-pinned after the fuzz. */
  function assertResultsCanonical(where) {
    assert.deepEqual(resApp.checkedDiv(84, 2), { ok: true, value: 42 }, `${where}: the Ok arm answers the value`);
    const miss = resApp.checkedDiv(1, 0);
    assert.equal(miss.ok, false, `${where}: the business failure answers, not throws`);
    assert.ok(miss.error instanceof resGlue.OutRhoError, `${where}: the Err arm rides the RhoError carrier`);
    assert.equal(miss.error.name, "RhoError", `${where}: the carrier's name`);
    assert.deepEqual(miss.error.payload, { tag: "Negative", f0: "division by zero" }, `${where}: the converted Err value`);
    const over = resApp.checkedDiv(-1, -1);
    assert.equal(over.ok, false, `${where}: the Overflow arm answers too`);
    assert.equal(over.error.payload, "Overflow", `${where}: a payload-less variant carries its name`);
    assert.equal(resApp.liveObjects(), 0, `${where}: both arms released the result object`);
  }

  it("pins both arms and the caller-mistake law before the fuzz", () => {
    assertResultsCanonical("before");
    resultsCallLaw(["one", 2], 0);
    resultsCallLaw([1.5, 2], 0);
    resultsCallLaw([2 ** 31, 2], 0);
    resultsCallLaw([7, NaN], 1);
    resultsCallLaw([7, 42n], 1);
    resultsCallLaw([7, null], 1);
    // The truncated call: the missing tail position is named.
    resultsCallLaw([7], 1);
    assertResultsCanonical("after pins");
  });

  it("seeds 1..200: the arms answer as values and hostile arguments still raise TypeError", () => {
    assertResultsCanonical("fuzz start");
    let calls = 0;
    const t0 = Date.now();
    for (let seed = 1; seed <= 200; seed++) {
      const r = new R(seed);
      // (1) The valid row: either arm, the mirror's expectation, nothing live.
      const a = r.pick(RESULTS_VALID_A);
      const b = r.pick(RESULTS_VALID_B);
      const want = checkedDivExpect(a, b);
      calls++;
      const out = resApp.checkedDiv(a, b);
      if (want.ok) {
        assert.deepEqual(out, { ok: true, value: want.value }, `seed ${seed}: the Ok arm's value`);
      } else {
        assert.equal(out.ok, false, `seed ${seed}: the Err arm answers`);
        assert.ok(out.error instanceof resGlue.OutRhoError, `seed ${seed}: the carrier`);
        assert.deepEqual(out.error.payload, want.payload, `seed ${seed}: the Err payload`);
      }
      assert.equal(resApp.liveObjects(), 0, `seed ${seed}: the answered arm released cleanly`);
      // (2) The hostile row: one garbage position (valid elsewhere, or both
      // garbage — the FIRST malformed position is named), the exact TypeError.
      calls++;
      const ga = r.pick(GARBAGE.i32);
      const gb = r.pick(GARBAGE.i32);
      const both = r.chance(0.3);
      const args = both ? [ga, gb] : r.chance(0.5) ? [ga, b] : [a, gb];
      const firstBad = [malformedOf("i32", args[0]), malformedOf("i32", args[1])].findIndex((m) => m !== undefined);
      assert.ok(firstBad === 0 || firstBad === 1, `seed ${seed}: the mirror predicted a valid call — pool drift`);
      resultsCallLaw(args, firstBad);
      // (3) The truncated call, occasionally: the missing tail position.
      if (r.chance(0.3)) {
        calls++;
        resultsCallLaw([a], 1);
      }
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertResultsCanonical("after");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`RESULTS FUZZ OK — 200 seeds, ${calls} value-mode calls, ${seconds}s`);
  });
});

describe("boundary fuzz: the glue's argument validation under seeded garbage", () => {
  /** The canonical results, pinned before and re-pinned after the fuzz. */
  function assertCanonical(where) {
    assert.equal(m.addI32(2, 3), 5, `${where}: addI32`);
    assert.equal(m.addI64(2n, 3n), 5n, `${where}: addI64`);
    assert.equal(m.addI64(2, 3), 5n, `${where}: addI64 with safe integers`);
    assert.equal(m.halfF64(5), 2.5, `${where}: halfF64`);
    assert.equal(m.halfF32(1), 0.5, `${where}: halfF32`);
    assert.equal(m.wrapByte(254), 255, `${where}: wrapByte wraps at the top`);
    assert.equal(m.wrapByte(255), 0, `${where}: wrapByte wraps 255 to 0`);
    assert.equal(m.notBool(true), false, `${where}: notBool`);
    assert.equal(m.echoStr("rho"), "rho", `${where}: echoStr round-trips`);
    assert.equal(m.echoChar(65), 65, `${where}: echoChar round-trips the code point`);
    assert.equal(m.echoChar(0x10ffff), 0x10ffff, `${where}: echoChar passes the top scalar`);
    assert.equal(m.echoChar(0x1f389), 0x1f389, `${where}: echoChar passes an astral scalar`);
    assert.equal(m.mixChar(0x41, 1), 66, `${where}: mixChar over char and i32`);
    assert.equal(m.echoStr(""), "", `${where}: echoStr of the empty string`);
    assert.equal(m.lenBytes(new Uint8Array([1, 2, 3])), 3, `${where}: lenBytes`);
    const out = m.copyBytes(new Uint8Array([9, 8]));
    assert.ok(out instanceof Uint8Array, `${where}: copyBytes returns a fresh Uint8Array`);
    assert.deepEqual([...out], [9, 8], `${where}: copyBytes copies the payload`);
    assert.equal(m.sumI32(new Int32Array([1, -2, 3])), 2n, `${where}: sumI32 typed`);
    assert.equal(m.sumI32([10, 20, 30]), 60n, `${where}: sumI32 plain`);
    assert.equal(m.xorI64(new BigInt64Array([5n, 3n])), 6n, `${where}: xorI64 typed`);
    assert.equal(m.xorI64([0n]), 0n, `${where}: xorI64 plain`);
    assert.equal(m.sumF32(new Float32Array([1, 2])), 3, `${where}: sumF32 widens into f64`);
    assert.equal(m.sumF64([1.5, 2.25]), 3.75, `${where}: sumF64 plain`);
    assert.equal(m.countTrue([true, false, true]), 2, `${where}: countTrue`);
    assert.equal(m.sumChars(new Uint32Array([65, 66])), 131n, `${where}: sumChars typed`);
    assert.equal(m.sumChars([0x1f389]), 0x1f389n, `${where}: sumChars plain astral`);
    assert.equal(
      m.mix("ab", 3, new Uint8Array([1, 2]), true, 2.5, 7n),
      17,
      `${where}: mix over all six kinds`,
    );
    assert.equal(m.liveObjects(), 0, `${where}: canonical calls leave nothing live`);
  }

  /**
   * The TypeError law for one call: `first` names the first malformed
   * position (undefined for a fully valid call), `fail` is the fuzzer's
   * mirror prediction for it — a string ("type" / "length" / "detached")
   * for the position-level failures, or `{ at, phrase }` naming a typed
   * scalar-array's first bad plain-array element. After every call —
   * rejected or clean — the module must hold zero live objects.
   */
  let calls = 0;
  let rejected = 0;
  function callLaw(exp, args, first, fail) {
    calls++;
    if (first !== undefined) rejected++;
    let outcome;
    let threw = false;
    try {
      outcome = m[exp.name](...args);
    } catch (e) {
      threw = true;
      outcome = e;
    }
    if (first === undefined) {
      assert.equal(threw, false, `${exp.name}(${summary(args)}): valid input must not raise`);
    } else {
      assert.ok(
        fail !== undefined,
        `${exp.name}(${summary(args)}): the fuzzer's mirror predicted a valid value — ` +
          `a garbage-pool entry is malformed no more, or the mirror drifted from the glue`,
      );
      // The length bound is the allocation the kind asks the module for:
      // bytes for a string or Bytes value, element slots for Array[byte]
      // Array[byte] is byte-packed (one byte per element), so its length
      // bound is the same i32 byte ceiling the byte kinds answer to, and a
      // typed scalar array's is its element bound (4 or 8 bytes a slot) —
      // the same per-kind split the glue spells, mirrored here so a wording
      // drift fails loudly.
      const kind = exp.kinds[first];
      let path = "";
      let phrase;
      if (typeof fail === "object") {
        // A plain array's bad element: named at its index.
        path = `[${fail.at}]`;
        phrase = fail.phrase;
      } else if (fail === "detached") {
        phrase = ARRAY_KINDS[kind] !== undefined
          ? "a live typed array (one over a detached ArrayBuffer is refused)"
          : "a live byte view (one over a detached ArrayBuffer is refused)";
      } else if (fail === "length") {
        phrase = kind === "Array[byte]"
          ? `${PHRASE[kind]} of at most ${MAX_BYTES} elements`
          : ARRAY_KINDS[kind] !== undefined
            ? `${PHRASE[kind]} of at most ${ARRAY_KINDS[kind].bound} elements`
            : `${PHRASE[kind]} of at most ${MAX_BYTES} bytes`;
      } else {
        phrase = PHRASE[kind];
      }
      const want = `${exp.name}: parameter '${exp.params[first]}${path}' must be ${phrase}`;
      assert.ok(threw, `${exp.name}(${summary(args)}): malformed input must raise TypeError`);
      assert.ok(
        outcome instanceof TypeError,
        `${exp.name}(${summary(args)}): expected TypeError, got ` +
          `${outcome?.constructor?.name}: ${outcome?.message}`,
      );
      assert.ok(
        !(outcome instanceof WebAssembly.RuntimeError),
        `${exp.name}(${summary(args)}): a wasm trap escaped the boundary`,
      );
      assert.equal(outcome.message, want, `${exp.name}(${summary(args)}): message`);
    }
    assert.equal(
      m.liveObjects(),
      0,
      `${exp.name}(${summary(args)}): the call must leave nothing live`,
    );
  }

  /** A short, stable rendering of an argument tuple for failure messages. */
  function summary(args) {
    return args
      .map((a) => {
        if (a instanceof Uint8Array) return `Uint8Array(${a.length})`;
        if (typeof a === "string") return JSON.stringify(a.length > 12 ? `${a.slice(0, 9)}…` : a);
        if (typeof a === "bigint") return `${a}n`;
        if (typeof a === "number") return String(a);
        if (a === null) return "null";
        if (a === undefined) return "undefined";
        if (typeof a === "function") return "fn";
        if (typeof a === "symbol") return "symbol";
        if (Array.isArray(a)) return "[]";
        if (a instanceof ArrayBuffer) return "ArrayBuffer";
        if (ArrayBuffer.isView(a)) return a.constructor.name;
        return typeof a;
      })
      .join(", ");
  }

  /** One seed's workload, in a rotated export order so seeds lead differently. */
  function fuzzSeed(r) {
    const order = [...EXPORTS];
    const cut = r.int(0, order.length - 1);
    const rotated = [...order.slice(cut), ...order.slice(0, cut)];
    for (const exp of rotated) {
      const validArgs = exp.kinds.map((k) => r.pick(VALID[k]));

      // (1) The valid call: no raise, nothing live.
      callLaw(exp, validArgs, undefined);

      // (2) One poisoned position, valid elsewhere: the message names it.
      const at = r.int(0, exp.kinds.length - 1);
      const args = validArgs.slice();
      args[at] = r.pick(GARBAGE[exp.kinds[at]]);
      callLaw(exp, args, at, malformedOf(exp.kinds[at], args[at]));

      // (3) The all-garbage tuple: the fuzzer predicts the FIRST malformed
      // position, which is the one the glue must name.
      if (r.chance(0.5)) {
        const all = exp.kinds.map((k) => r.pick(GARBAGE[k]));
        const first = exp.kinds.findIndex((k, i) => malformedOf(k, all[i]) !== undefined);
        callLaw(exp, all, first, malformedOf(exp.kinds[first], all[first]));
      }

      // (4) The truncated call: missing tail arguments are malformed at the
      // first missing position.
      if (r.chance(0.3) && exp.kinds.length > 1) {
        const keep = r.int(1, exp.kinds.length - 1);
        callLaw(exp, validArgs.slice(0, keep), keep, malformedOf(exp.kinds[keep], undefined));
      }
    }

    // (5) The shadowed-length buffer against a buffer-carrying export: the
    // length law refuses it before the module allocates a byte.
    if (r.chance(0.5)) {
      const exp = r.pick(EXPORTS.filter((e) => e.kinds.includes("Bytes") || e.kinds.includes("Array[byte]")));
      const pos = exp.kinds.findIndex((k) => k === "Bytes" || k === "Array[byte]");
      const args = exp.kinds.map((k, i) => (i === pos ? SHADOWED : r.pick(VALID[k])));
      callLaw(exp, args, pos, "length");
    }

    // (5b) A Uint8Array over a detached ArrayBuffer: byteLength 0 but not
    // the empty buffer the boundary must accept — refused by name.
    if (r.chance(0.5)) {
      const exp = r.pick(EXPORTS.filter((e) => e.kinds.includes("Bytes") || e.kinds.includes("Array[byte]")));
      const pos = exp.kinds.findIndex((k) => k === "Bytes" || k === "Array[byte]");
      const args = exp.kinds.map((k, i) => (i === pos ? makeDetached() : r.pick(VALID[k])));
      callLaw(exp, args, pos, "detached");
    }
  }

  it("pins the canonical results and the surrogate replacement law before the fuzz", () => {
    assertCanonical("before");
    // The one stated rule for unpaired surrogates: replaced with U+FFFD,
    // never an error, never a byte-level corruption. A lone surrogate and
    // a swapped pair both cross; the ASCII-MLE string round-trips exactly.
    assert.equal(m.echoStr("\uD800"), "\uFFFD", "a lone surrogate crosses as U+FFFD");
    assert.equal(m.echoStr("\uDC00\uD800"), "\uFFFD\uFFFD", "a swapped pair crosses as two U+FFFDs");
    assert.equal(m.echoStr("héllo → 🎉"), "héllo → 🎉", "well-formed text round-trips byte for byte");
  });

  it("pins the typed scalar-array hostile laws with full messages", () => {
    assertCanonical("typed-array pins start");
    const raise = (fn, value, message) => {
      let outcome;
      let threw = false;
      try {
        m[fn](value);
      } catch (e) {
        threw = true;
        outcome = e;
      }
      assert.ok(threw, `${fn}(${summary([value])}): must raise`);
      assert.equal(outcome.constructor.name, "TypeError", `${fn}(${summary([value])}): error class`);
      assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `${fn}: no trap`);
      assert.equal(outcome.message, message, `${fn}(${summary([value])}): message`);
      assert.equal(m.liveObjects(), 0, `${fn}(${summary([value])}): hostile call changed nothing`);
    };
    // A wrong class at the slot width is refused by name, per kind.
    raise("sumI32", new Uint8Array(4), `sumI32: parameter 'xs' must be ${PHRASE["Array[i32]"]}`);
    raise("xorI64", new Int32Array(2), `xorI64: parameter 'xs' must be ${PHRASE["Array[i64]"]}`);
    raise("sumF32", new Float64Array(2), `sumF32: parameter 'xs' must be ${PHRASE["Array[f32]"]}`);
    raise("sumF64", new BigInt64Array(2), `sumF64: parameter 'xs' must be ${PHRASE["Array[f64]"]}`);
    raise("countTrue", new Int32Array(2), `countTrue: parameter 'xs' must be ${PHRASE["Array[bool]"]}`);
    raise("sumChars", new Float64Array(2), `sumChars: parameter 'xs' must be ${PHRASE["Array[char]"]}`);
    // An array-like that only spells `.length` is a wrong shape.
    raise("sumI32", { length: 2, 0: 1, 1: 2 }, `sumI32: parameter 'xs' must be ${PHRASE["Array[i32]"]}`);
    // A plain array's out-of-law element is named at its index.
    raise("sumI32", [1, 1.5], `sumI32: parameter 'xs[1]' must be ${PHRASE_I32}`);
    // The element law is the i64 parameter law: a fractional number is
    // refused at its index, a safe integer crosses.
    raise("xorI64", [1.5], `xorI64: parameter 'xs[0]' must be ${PHRASE_I64}`);
    raise("xorI64", [2 ** 53], `xorI64: parameter 'xs[0]' must be ${PHRASE_I64}`);
    assert.equal(m.xorI64([7, 3]), 4n, "a plain number[] element crosses");
    raise("countTrue", [true, 0], "countTrue: parameter 'xs[1]' must be a boolean");
    raise("sumChars", [0xd800], `sumChars: parameter 'xs[0]' must be ${PHRASE_CHAR}`);
    // A shadowed plain-array length past the element bound: refused up
    // front, before any element walk, with the count phrase.
    raise(
      "sumI32",
      shadowedPlain(MAX_WORDS),
      `sumI32: parameter 'xs' must be ${PHRASE["Array[i32]"]} of at most ${MAX_WORDS} elements`,
    );
    raise(
      "sumF64",
      shadowedPlain(MAX_WIDE),
      `sumF64: parameter 'xs' must be ${PHRASE["Array[f64]"]} of at most ${MAX_WIDE} elements`,
    );
    // A typed array over a detached ArrayBuffer: byteLength 0 but not the
    // empty array the boundary must accept — refused as "a live typed
    // array" (the typed scalar arrays' own phrase, not the byte kinds').
    raise(
      "sumI32",
      makeDetachedOf(Int32Array),
      "sumI32: parameter 'xs' must be a live typed array (one over a detached ArrayBuffer is refused)",
    );
    // The empty array of every shape stays legal: byteLength 0 and alive.
    assert.equal(m.sumI32(new Int32Array(0)), 0n, "an empty Int32Array is legal");
    assert.equal(m.sumF64(new Float64Array(0)), 0, "an empty Float64Array is legal");
    assert.equal(m.countTrue([]), 0, "an empty plain bool array is legal");
    assertCanonical("after typed-array pins");
  });

  it(`seeds 1..${SEEDS}: malformed input always raises TypeError naming the parameter`, () => {
    assertCanonical("fuzz start");
    let seeds = 0;
    const t0 = Date.now();
    for (let seed = 1; seed <= SEEDS; seed++) {
      fuzzSeed(new R(seed));
      seeds = seed;
      if ((seed & 0x7f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    // The laws held over every call of every seed. Re-pin the canonical
    // results: the fuzz must not have corrupted the module.
    assertCanonical("after");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `FUZZ OK — seeds 1..${seeds}, ${calls} boundary calls (${rejected} malformed, rejected by TypeError), ` +
        `${seconds}s${seeds < SEEDS ? `, budget stopped the run after seed ${seeds}` : ""}`,
    );
  });
});

// ---------------------------------------------------------------------------
// The composite boundary (rho_abi v1 + v1.2): the fuzz module's struct /
// nested struct / enum / Option / Result exports plus the v1.2 collection
// kinds (tuple, Array[string], Array[struct], Map, Set), hammered with
// hostile shapes. The oracle is a JS mirror of the glue's recursive
// validator (checkV in packages/cli/src/glue.ts), walking hand-copied
// descriptor literals — the
// phrases must equal the glue's descExpected output exactly, so a wording
// drift fails the full-message pins below before the seeds can pass against
// a drifted mirror. The same laws as the flat fuzz, one level deeper: every
// hostile call raises exactly a TypeError naming the parameter and the
// field/variant path, never a wasm trap, and leaves the live-object count
// untouched (validation runs before ANY allocation); every valid call
// returns the pinned result and leaves nothing live.
// ---------------------------------------------------------------------------

const RhoErrorCls = glueNs.FuzzmodRhoError;
assert.equal(typeof RhoErrorCls, "function", "a Result export makes the glue export the module-named error class");

// The exact phrases the glue's descriptors spell (glue.ts descExpected),
// hand-copied: the pins below assert FULL messages against them.
const POINT_X = "a Point object with exactly the fields x, y, label";
const LINE_X = "a Line object with exactly the fields a, b";
const SHAPE_X = `a Shape value — a variant name string ("Bare"), or a tagged object { tag: "name", f0, ... } (Circle, Pigment)`;
const F64_X = "a number (NaN and ±Infinity pass through exactly)";
const I32_X = "an i32 (integer in [-2147483648, 2147483647])";
const STRING_X = "a string";

// JS mirrors of the module's shape records, in the mirror's own compact
// layout: struct fields as [name, value], enum variants as [name, payloads]
// with each payload its descriptor directly. The glue's records carry real
// offsets and tags in addition — validation never reads those (only buildV
// does, which the hostile calls must never reach), so the mirror omits them.
const POINT_DESC = {
  k: "struct", n: "Point", x: POINT_X,
  f: [["x", { k: "f64" }], ["y", { k: "f64" }], ["label", { k: "string" }]],
};
const LINE_DESC = {
  k: "struct", n: "Line", x: LINE_X,
  f: [["a", POINT_DESC], ["b", POINT_DESC]],
};
const SHAPE_DESC = {
  k: "enum", n: "Shape", x: SHAPE_X,
  v: [["Circle", [{ k: "f64" }]], ["Pigment", [{ k: "string" }, { k: "i32" }]], ["Bare", []]],
};
const OPT_POINT_DESC = { k: "option", x: `${POINT_X} or null`, in: POINT_DESC };
const RES_I32_STR_DESC = { k: "result", ok: { k: "i32" }, err: { k: "string" } };

// The collection kinds (rho_abi v1.2), hand-copied in the same layout: the
// tuple's elements as [offset, descriptor] pairs (validation reads only the
// descriptors), the element-walking arrays as `e`, the tables as key/value
// (`kt`/`vt`) or element descriptors.
const TUP_PAIR_DESC = {
  k: "tuple", n: "(i32, string)", x: `a (i32, string) tuple as a fixed-length array [element 0 = "0", element 1 = "1"]`,
  e: [[0, { k: "i32" }], [4, { k: "string" }]],
};
const ARRAY_STRING_DESC = { k: "array-string", x: "a string[] (an array of strings)" };
const ARRAY_POINT_DESC = { k: "array-ref", x: `an array whose elements are each ${POINT_X}`, e: POINT_DESC };
const MAP_STR_I32_DESC = {
  k: "map", x: `a Map whose keys are each ${STRING_X} and whose values are each ${I32_X}`,
  kt: { k: "string" }, vt: { k: "i32" },
};
const MAP_I32_I64_DESC = {
  k: "map", x: `a Map whose keys are each ${I32_X} and whose values are each ${PHRASE_I64}`,
  kt: { k: "i32" }, vt: { k: "i64" },
};
const MAP_I64_I32_DESC = {
  k: "map", x: `a Map whose keys are each ${PHRASE_I64} and whose values are each ${I32_X}`,
  kt: { k: "i64" }, vt: { k: "i32" },
};
const SET_STR_DESC = { k: "set", x: `a Set whose elements are each ${STRING_X}`, e: { k: "string" } };
const SET_I32_DESC = { k: "set", x: `a Set whose elements are each ${I32_X}`, e: { k: "i32" } };

const COMPOSITE_EXPORTS = [
  { name: "reflect", param: "p", desc: POINT_DESC },
  { name: "ends", param: "l", desc: LINE_DESC },
  { name: "area", param: "s", desc: SHAPE_DESC },
  { name: "maybe", param: "p", desc: OPT_POINT_DESC },
  { name: "unwrap", param: "r", desc: RES_I32_STR_DESC },
  { name: "echoPair", param: "t", desc: TUP_PAIR_DESC },
  { name: "countNames", param: "xs", desc: ARRAY_STRING_DESC },
  { name: "countPts", param: "xs", desc: ARRAY_POINT_DESC },
  { name: "tabSize", param: "m", desc: MAP_STR_I32_DESC },
  { name: "wideMap", param: "m", desc: MAP_I32_I64_DESC },
  { name: "keyI64", param: "m", desc: MAP_I64_I32_DESC },
  { name: "tagSet", param: "s", desc: SET_STR_DESC },
  { name: "setInts", param: "s", desc: SET_I32_DESC },
];

/** The phrase a descriptor validates its leaves with (mirrors the glue's X). */
function xOf(d) {
  return d.x !== undefined ? d.x : PHRASE[d.k];
}

/**
 * The TypeError oracle for one composite value: a JS mirror of the glue's
 * checkV, returning the failing `[path, phrase]` (the message reads
 * `${fn}: parameter '<source label>${path}' must be ${phrase}`) or undefined for a
 * value the boundary must accept. The branch order IS the law — the glue
 * names the first failure in exactly this order.
 */
function compositeFail(d, v, path = "") {
  if (d.k === "struct") {
    if (!(typeof v === "object" && v !== null && !Array.isArray(v))) return [path, d.x];
    for (const f of d.f) {
      if (!(f[0] in v)) return [`${path}.${f[0]}`, xOf(f[1])];
    }
    if (Object.keys(v).length !== d.f.length) {
      const known = new Set(d.f.map((f) => f[0]));
      for (const key of Object.keys(v)) {
        if (!known.has(key)) return [`${path}.${key}`, `an unused-property-free ${d.n} object`];
      }
    }
    for (const f of d.f) {
      const hit = compositeFail(f[1], v[f[0]], `${path}.${f[0]}`);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (d.k === "enum") {
    if (typeof v === "string") {
      const x = d.v.find((w) => w[0] === v);
      if (x === undefined || x[1].length !== 0) return [path, d.x];
      return undefined;
    }
    if (!(typeof v === "object" && v !== null && !Array.isArray(v)) || typeof v.tag !== "string") {
      return [path, d.x];
    }
    const x = d.v.find((w) => w[0] === v.tag);
    if (x === undefined || x[1].length === 0) return [path, d.x];
    if (Object.keys(v).length !== x[1].length + 1) return [path, `${d.x} (variant ${v.tag})`];
    for (let i = 0; i < x[1].length; i++) {
      const key = `f${i}`;
      if (!(key in v)) return [`${path}.${v.tag}.${key}`, xOf(x[1][i])];
      const hit = compositeFail(x[1][i], v[key], `${path}.${v.tag}.${key}`);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (d.k === "option") {
    if (v === null) return undefined; // None is a legal Option value
    return compositeFail(d.in, v, path);
  }
  if (d.k === "result") {
    if (v instanceof RhoErrorCls) return compositeFail(d.err, v.payload, `${path} (Err)`);
    return compositeFail(d.ok, v, `${path} (Ok)`);
  }
  // The collection kinds: the tuple is the exact-length JS array (a wrong
  // length refuses at the tuple itself), the element arrays are plain arrays
  // walked at `[j]`, the tables are the exact Map/Set class walked entry by
  // entry, the key named before the value at each `#N` (the glue's order).
  if (d.k === "tuple") {
    if (!Array.isArray(v) || v.length !== d.e.length) return [path, d.x];
    for (let j = 0; j < d.e.length; j++) {
      const hit = compositeFail(d.e[j][1], v[j], `${path}.${j}`);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (d.k === "array-string" || d.k === "array-ref") {
    if (!Array.isArray(v) || v.length > MAX_WORDS) return [path, d.x];
    for (let j = 0; j < v.length; j++) {
      if (d.k === "array-string") {
        if (typeof v[j] !== "string" || ENC.encode(v[j]).length > MAX_BYTES) {
          return [`${path}[${j}]`, STRING_X];
        }
      } else {
        const hit = compositeFail(d.e, v[j], `${path}[${j}]`);
        if (hit !== undefined) return hit;
      }
    }
    return undefined;
  }
  if (d.k === "map" || d.k === "set") {
    const right = d.k === "map" ? v instanceof Map : v instanceof Set;
    if (!right || v.size > MAX_WORDS) return [path, d.x];
    let n = 0;
    if (d.k === "map") {
      for (const [mk, mv] of v) {
        const keyHit = compositeFail(d.kt, mk, `${path}#${n}.key`);
        if (keyHit !== undefined) return keyHit;
        const valHit = compositeFail(d.vt, mv, `${path}#${n}`);
        if (valHit !== undefined) return valHit;
        n += 1;
      }
    } else {
      for (const el of v) {
        const hit = compositeFail(d.e, el, `${path}#${n}`);
        if (hit !== undefined) return hit;
        n += 1;
      }
    }
    return undefined;
  }
  return malformedOf(d.k, v) !== undefined ? [path, xOf(d)] : undefined;
}

// Valid pools at the composite edges (x + y stays integral: `maybe` casts
// the sum to i64, and BigInt of a fraction would throw host-side).
const C_POINTS = [
  { x: 1.5, y: 2.5, label: "origin" },
  { x: 0, y: -0.0, label: "" },
  { x: -3, y: 4, label: "héllo → 🎉" },
];
const C_SHAPES = [
  "Bare",
  { tag: "Circle", f0: 2 },
  { tag: "Pigment", f0: "red", f1: 7 },
];
const C_I32S = [0, 5, -2, 2147483647, -2147483648];
const C_ERRS = ["boom", "", "héllo"];

// The collection pools (valid at their edges: empty and populated shapes;
// table entry counts stay small — the pools feed seeded calls, not scale).
const ENC = new TextEncoder();
const C_TUPLES = [[7, "seven"], [0, ""], [-2147483648, "héllo → 🎉"]];
const C_STRING_ARRAYS = [[], ["a", "b"], ["héllo → 🎉", ""]];
const C_POINT_ARRAYS = [[], C_POINTS.slice(0, 1), C_POINTS.slice(0, 2)];
const C_STRING_MAPS = [new Map(), new Map([["a", 1], ["b", -2]])];
const C_WIDE_MAPS = [new Map([[0, 0n]]), new Map([[7, 5n], [-2, -(1n << 63n)]])];
const C_I64_KEY_MAPS = [new Map([[0n, 1]]), new Map([[7n, 2], [-(1n << 63n), -3]])];
const C_STRING_SETS = [new Set(), new Set(["a", "héllo"])];
const C_I32_SETS = [new Set([5]), new Set([0, -2147483648])];

// Garbage pools, every entry audited malformed for its kind (null is
// deliberate in the shell pool — a struct or enum param must refuse it —
// and deliberate OUT of the Option pool: null IS the None arm there, and
// out of the Result pool only as an Ok-arm failure, which the pool entry
// still is).
const SHELL_GARBAGE = [undefined, null, 0, 42, NaN, true, "", "Point", [], [1, 2], () => 1, Symbol("fuzz")];
const STRUCT_GARBAGE = [
  { x: 1, y: 2 }, // missing field
  { x: 1, y: 2, label: "l", junk: 1 }, // extra field
  { x: 1, y: 2, label: 5 }, // wrong leaf kind
  { x: "s", y: 2, label: "l" }, // wrong f64 leaf
  [],
  null,
];
const ENUM_GARBAGE = [
  "Triangle", // unknown variant name
  "Circle", // payload variant spelled as a bare string
  "Pigment",
  { tag: "Triangle", f0: 1 }, // unknown tag object
  { tag: "Bare" }, // payload-less variant as an object
  { tag: "Circle" }, // missing payload
  { tag: "Circle", f0: 1, f1: 2 }, // extra payload
  { tag: "Circle", f0: "x" }, // wrong payload kind
  { tag: 7, f0: 1 }, // non-string tag
  null,
  0,
];
const OPTION_GARBAGE = [0, 42, -1, "x", {}, [], true,
  { x: 1, y: 2 }, // inner struct missing a field
  { x: "s", y: 2, label: "l" }]; // inner leaf wrong
const RESULT_GARBAGE_COMPOSITE = [null, {}, "x", true, 1.5, NaN, 2 ** 31, -(2 ** 31) - 1,
  new RhoErrorCls(42), new RhoErrorCls(null), new RhoErrorCls({})];

/** A hostile Point: a wrong shell, or a shaped mutation of a valid one. */
function hostilePoint(r) {
  // A Shape value where the struct is expected is its own hostile shape
  // (a tagged object has no x/y/label the validator can find).
  if (r.chance(0.15)) return r.pick(C_SHAPES);
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  return hostilePointShaped(r);
}

/** A struct-shaped Point that is still wrong: missing, extra or bad leaf. */
function hostilePointShaped(r) {
  const p = r.pick(C_POINTS);
  const kind = r.int(0, 2);
  if (kind === 0) {
    const q = { ...p };
    delete q[r.pick(["x", "y", "label"])];
    return q;
  }
  if (kind === 1) {
    const q = { ...p };
    q[r.pick(["junk", "extra", "z"])] = 1;
    return q;
  }
  const q = { ...p };
  if (r.chance(0.5)) q[r.pick(["x", "y"])] = r.pick(GARBAGE.f64);
  else q.label = r.pick(GARBAGE.string);
  return q;
}

function hostileLine(r) {
  if (r.chance(0.25)) return r.pick(SHELL_GARBAGE);
  const kind = r.int(0, 2);
  if (kind === 0) return { a: hostilePointShaped(r), b: r.pick(C_POINTS) };
  if (kind === 1) return { a: r.pick(C_POINTS), b: hostilePointShaped(r) };
  const l = { a: r.pick(C_POINTS), b: r.pick(C_POINTS) };
  if (r.chance(0.5)) {
    delete l[r.pick(["a", "b"])];
    return l;
  }
  l[r.pick(["junk", "c"])] = 1;
  return l;
}

function hostileOpt(r) {
  // null stays out: it is the None arm, a VALID Option[Point] value —
  // its acceptance is pinned, never fuzzed as garbage.
  if (r.chance(0.4)) return r.pick(OPTION_GARBAGE);
  return hostilePointShaped(r);
}

function hostileResult(r) {
  if (r.chance(0.4)) return r.pick(RESULT_GARBAGE_COMPOSITE);
  // An Ok payload from the leaf garbage (the Ok arm validates like any i32).
  return r.pick(GARBAGE.i32);
}

// Hostile collections: wrong shells, wrong lengths/sizes, wrong elements.
// The shell pool drops `[]`: the empty array is a VALID Array[T] / tuple
// arity only by length — as a shell it is legal for the array kinds, so a
// pool holding it would demand a TypeError the glue rightly refuses.
const COLLECTION_SHELL_GARBAGE = SHELL_GARBAGE.filter((v) => !Array.isArray(v));
function hostileTuple(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  const kind = r.int(0, 2);
  if (kind === 0) {
    // A wrong arity (short and long both refuse at the tuple itself).
    return r.chance(0.5) ? r.pick(C_TUPLES).slice(0, 1) : [...r.pick(C_TUPLES), 1];
  }
  if (kind === 1) {
    // A wrong element kind, position 0 or 1.
    return r.chance(0.5) ? [r.pick(GARBAGE.i32), r.pick(C_TUPLES)[1]] : [r.pick(C_TUPLES)[0], r.pick(GARBAGE.string)];
  }
  // A right-shaped tuple with both elements wrong: the FIRST one is named.
  return [r.pick(GARBAGE.i32), r.pick(GARBAGE.string)];
}

function hostileStringArray(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.5)) {
    // A bad element at a seeded index (a non-string, or a nested array).
    const good = r.pick(C_STRING_ARRAYS);
    const bad = r.pick([7, 1.5, {}, ["nested"], null]);
    return [...good, bad];
  }
  // Shadowed length past the element bound: refused up front.
  return shadowedPlain(MAX_WORDS);
}

function hostilePointArray(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  const good = r.pick(C_POINT_ARRAYS);
  const kind = r.int(0, 1);
  if (kind === 0) return [...good, r.pick([7, "x", null, { x: 1, y: 2 }])];
  return [...good, hostilePointShaped(r)];
}

/** A Map or Set whose own `size` lies past the element bound. */
function shadowedTable(t) {
  Object.defineProperty(t, "size", { value: MAX_WORDS + 1 });
  return t;
}

function hostileStringMap(r) {
  if (r.chance(0.2)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.15)) return shadowedTable(new Map([["a", 1]]));
  const kind = r.int(0, 2);
  if (kind === 0) {
    // A wrong KEY at a seeded position: named at `#N.key` before the value.
    return new Map([[r.pick([7, 1.5, true, {}, null, [1]]), 1], ["b", 2]]);
  }
  if (kind === 1) {
    // A wrong VALUE: named at `#N` after its key passed.
    return new Map([["a", r.pick([1.5, NaN, "x", {}, 2 ** 31, undefined])]]);
  }
  // A Map whose value is a hostile Point (the walk recurses into it).
  return new Map([["a", hostilePointShaped(r)]]);
}

function hostileWideMap(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.4)) {
    // A wrong key (the i32 law) named at `#N.key`.
    return new Map([[r.pick(["x", 1.5, {}, NaN]), 1n]]);
  }
  // A wrong value (the i64 law) named at `#N`.
  return new Map([[r.pick(C_I32S), r.pick([1.5, 2 ** 53, "x", NaN, 2n ** 63n, undefined])]]);
}

function hostileI64KeyMap(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.4)) {
    // A wrong key (the i64 law) named at `#N.key`.
    return new Map([[r.pick(["x", 1.5, {}, NaN, 2 ** 53]), 1]]);
  }
  // A wrong value (the i32 law) named at `#N`.
  return new Map([[r.pick([0n, 7n]), r.pick([1.5, 2 ** 31, "x", NaN, undefined])]]);
}

function hostileStringSet(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  if (r.chance(0.15)) return shadowedTable(new Set(["a"]));
  // A wrong element at a seeded position: named at `#N`.
  return new Set([...r.pick(C_STRING_SETS), r.pick([7, 1.5, {}, ["keep"], null])]);
}

function hostileI32Set(r) {
  if (r.chance(0.3)) return r.pick(COLLECTION_SHELL_GARBAGE);
  return new Set([...r.pick(C_I32_SETS), r.pick([1.5, NaN, "x", {}, undefined])]);
}

/** The seeded valid argument for one composite export. */
function validArgOf(exp, r) {
  switch (exp.name) {
    case "reflect": return r.pick(C_POINTS);
    case "ends": return { a: r.pick(C_POINTS), b: r.pick(C_POINTS) };
    case "area": return r.pick(C_SHAPES);
    case "maybe": return r.chance(0.5) ? null : r.pick(C_POINTS);
    case "unwrap": return r.chance(0.5) ? r.pick(C_I32S) : new RhoErrorCls(r.pick(C_ERRS));
    case "echoPair": return r.pick(C_TUPLES);
    case "countNames": return r.pick(C_STRING_ARRAYS);
    case "countPts": return r.pick(C_POINT_ARRAYS);
    case "tabSize": return r.pick(C_STRING_MAPS);
    case "wideMap": return r.pick(C_WIDE_MAPS);
    case "keyI64": return r.pick(C_I64_KEY_MAPS);
    case "tagSet": return r.pick(C_STRING_SETS);
    case "setInts": return r.pick(C_I32_SETS);
    default: throw new Error(`no valid pool for ${exp.name}`);
  }
}

function hostileArgOf(exp, r) {
  switch (exp.name) {
    case "reflect": return hostilePoint(r);
    case "ends": return hostileLine(r);
    // Enum garbage, or a struct object where the enum is expected (no tag).
    case "area": return r.chance(0.5) ? r.pick(ENUM_GARBAGE) : hostilePointShaped(r);
    case "maybe": return hostileOpt(r);
    case "unwrap": return hostileResult(r);
    case "echoPair": return hostileTuple(r);
    case "countNames": return hostileStringArray(r);
    case "countPts": return hostilePointArray(r);
    case "tabSize": return hostileStringMap(r);
    case "wideMap": return hostileWideMap(r);
    case "keyI64": return hostileI64KeyMap(r);
    case "tagSet": return hostileStringSet(r);
    case "setInts": return hostileI32Set(r);
    default: throw new Error(`no hostile pool for ${exp.name}`);
  }
}

/** The pinned valid-call result for one composite export and argument. */
function expectedValidOf(exp, arg) {
  switch (exp.name) {
    case "reflect": return { x: arg.y, y: arg.x, label: arg.label };
    case "ends": return { a: arg.b, b: arg.a };
    case "area":
      return arg === "Bare" ? 0 : arg.tag === "Circle" ? 3 * arg.f0 * arg.f0 : 0;
    case "maybe":
      // The module casts each field to i64 BEFORE the add (`q.x as i64 +
      // q.y as i64`), so the fractional parts truncate away per field.
      return arg === null ? -1n : BigInt(Math.trunc(arg.x)) + BigInt(Math.trunc(arg.y));
    case "unwrap":
      return arg instanceof RhoErrorCls
        ? 0 - new TextEncoder().encode(arg.payload).length
        : arg;
    // The collections answer their element counts (the bodies are total).
    case "echoPair":
      return [arg[0], arg[1]];
    case "countNames":
    case "countPts":
      return arg.length;
    case "tabSize":
    case "wideMap":
    case "keyI64":
    case "tagSet":
    case "setInts":
      // A shadowed `size` cannot reach the module: hostile tables were
      // refused before anything crossed.
      return arg.size;
    default: throw new Error(`no expected result for ${exp.name}`);
  }
}

/** A short rendering of a composite argument for failure messages. */
function cSummary(v) {
  if (v instanceof RhoErrorCls) return `RhoError(${cSummary(v.payload)})`;
  if (Array.isArray(v)) return `[]`;
  if (v instanceof Map) return `Map(${v.size})`;
  if (v instanceof Set) return `Set(${v.size})`;
  if (typeof v === "object" && v !== null) {
    return v.tag !== undefined ? `{ tag: ${JSON.stringify(v.tag)} }` : `{ ${Object.keys(v).join(", ")} }`;
  }
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "symbol") return "symbol";
  if (typeof v === "function") return "fn";
  return JSON.stringify(v) ?? String(v);
}

describe("boundary fuzz: the composite boundary's validation under seeded garbage", () => {
  /** The composite canonical results, pinned before and after the fuzz. */
  function assertCompositeCanonical(where) {
    assert.deepEqual(
      m.reflect({ x: 1, y: 2, label: "héllo" }),
      { x: 2, y: 1, label: "héllo" },
      `${where}: reflect`,
    );
    assert.deepEqual(
      m.ends({ a: { x: 0, y: 0, label: "o" }, b: { x: 3, y: 4, label: "p" } }),
      { a: { x: 3, y: 4, label: "p" }, b: { x: 0, y: 0, label: "o" } },
      `${where}: ends`,
    );
    assert.equal(m.area({ tag: "Circle", f0: 2 }), 12, `${where}: area Circle`);
    assert.equal(m.area({ tag: "Pigment", f0: "red", f1: 7 }), 0, `${where}: area Pigment`);
    assert.equal(m.area("Bare"), 0, `${where}: area Bare`);
    assert.equal(m.maybe(null), -1n, `${where}: maybe None`);
    assert.equal(m.maybe({ x: 1, y: 2, label: "" }), 3n, `${where}: maybe Some`);
    assert.equal(m.unwrap(7), 7, `${where}: unwrap Ok`);
    assert.equal(m.unwrap(new RhoErrorCls("boom")), -4, `${where}: unwrap Err`);
    // The collections: the tuple round-trips, the arrays and tables answer
    // their element counts.
    assert.deepEqual(m.echoPair([7, "seven"]), [7, "seven"], `${where}: echoPair`);
    assert.equal(m.countNames(["a", "b"]), 2, `${where}: countNames`);
    assert.equal(m.countPts([{ x: 1, y: 2, label: "l" }]), 1, `${where}: countPts`);
    assert.equal(m.tabSize(new Map([["a", 1], ["b", -2]])), 2, `${where}: tabSize`);
    assert.equal(m.wideMap(new Map([[7, 5n]])), 1, `${where}: wideMap`);
    assert.equal(m.keyI64(new Map([[7n, 2]])), 1, `${where}: keyI64`);
    assert.equal(m.tagSet(new Set(["a", "b"])), 2, `${where}: tagSet`);
    assert.equal(m.setInts(new Set([5])), 1, `${where}: setInts`);
    assert.equal(m.liveObjects(), 0, `${where}: composite calls leave nothing live`);
  }

  /** One hostile call: exactly the predicted TypeError, nothing live. */
  let hostileCalls = 0;
  function callHostile(exp, value, where) {
    hostileCalls++;
    const predicted = compositeFail(exp.desc, value, "");
    assert.ok(
      predicted !== undefined,
      `${where}: ${exp.name}(${cSummary(value)}): the mutation must be malformed, ` +
        `or the oracle mis-predicts and the fuzzer would demand a TypeError the glue rightly refuses to raise`,
    );
    let outcome;
    let threw = false;
    try {
      m[exp.name](value);
    } catch (e) {
      threw = true;
      outcome = e;
    }
    assert.ok(threw, `${where}: ${exp.name}(${cSummary(value)}): hostile input must raise TypeError`);
    assert.ok(
      outcome instanceof TypeError,
      `${where}: ${exp.name}(${cSummary(value)}): expected TypeError, got ` +
        `${outcome?.constructor?.name}: ${outcome?.message}`,
    );
    assert.ok(
      !(outcome instanceof WebAssembly.RuntimeError),
      `${where}: ${exp.name}(${cSummary(value)}): a wasm trap escaped the boundary`,
    );
    assert.equal(
      outcome.message,
      `${exp.name}: parameter '${exp.param}${predicted[0]}' must be ${predicted[1]}`,
      `${where}: ${exp.name}(${cSummary(value)}): message`,
    );
    assert.equal(
      m.liveObjects(),
      0,
      `${where}: ${exp.name}(${cSummary(value)}): a hostile call must leave the live objects unchanged`,
    );
  }

  /** One valid call: the pinned result, nothing live. */
  function callValid(exp, value, where) {
    const out = m[exp.name](value);
    assert.deepEqual(
      out,
      expectedValidOf(exp, value),
      `${where}: ${exp.name}(${cSummary(value)}): valid input must return the pinned result`,
    );
    assert.equal(m.liveObjects(), 0, `${where}: ${exp.name} valid call leaves nothing live`);
  }

  it("pins the composite hostile-input laws with full messages", () => {
    assertCompositeCanonical("before");
    const raise = (fn, value, message) => {
      let outcome;
      let threw = false;
      try {
        m[fn](value);
      } catch (e) {
        threw = true;
        outcome = e;
      }
      assert.ok(threw, `${fn}(${cSummary(value)}): must raise`);
      assert.equal(outcome.constructor.name, "TypeError", `${fn}(${cSummary(value)}): error class`);
      assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `${fn}: no trap`);
      assert.equal(outcome.message, message, `${fn}(${cSummary(value)}): message`);
      assert.equal(m.liveObjects(), 0, `${fn}(${cSummary(value)}): hostile call changed nothing`);
    };
    // Wrong-shaped shells against a struct: null, a number, an array, a fn.
    raise("reflect", null, `reflect: parameter 'p' must be ${POINT_X}`);
    raise("reflect", 0, `reflect: parameter 'p' must be ${POINT_X}`);
    raise("reflect", [], `reflect: parameter 'p' must be ${POINT_X}`);
    raise("reflect", () => 1, `reflect: parameter 'p' must be ${POINT_X}`);
    // Struct with a missing field: the leaf phrase names the field's path.
    raise("reflect", { x: 1, y: 2 }, `reflect: parameter 'p.label' must be ${STRING_X}`);
    // Struct with an extra field: the unknown key is named by its path.
    raise(
      "reflect",
      { x: 1, y: 2, label: "l", junk: 1 },
      `reflect: parameter 'p.junk' must be an unused-property-free Point object`,
    );
    // Wrong leaf kind inside the struct.
    raise("reflect", { x: 1, y: 2, label: 5 }, `reflect: parameter 'p.label' must be ${STRING_X}`);
    // Nested struct field, named by its full path.
    raise(
      "ends",
      { a: { x: 0, y: 0, label: "o" }, b: { x: 1, y: 1 } },
      `ends: parameter 'l.b.label' must be ${STRING_X}`,
    );
    // Null nested field: the inner struct phrase names the path.
    raise(
      "ends",
      { a: null, b: { x: 1, y: 1, label: "" } },
      `ends: parameter 'l.a' must be ${POINT_X}`,
    );
    // Unknown enum tag, both spellings.
    raise("area", "Triangle", `area: parameter 's' must be ${SHAPE_X}`);
    raise("area", { tag: "Triangle", f0: 1 }, `area: parameter 's' must be ${SHAPE_X}`);
    // A payload variant spelled as a bare string.
    raise("area", "Circle", `area: parameter 's' must be ${SHAPE_X}`);
    // A payload-less variant spelled as a tagged object.
    raise("area", { tag: "Bare" }, `area: parameter 's' must be ${SHAPE_X}`);
    // Wrong payload arity: the variant is named in the suffix.
    raise("area", { tag: "Circle" }, `area: parameter 's' must be ${SHAPE_X} (variant Circle)`);
    raise(
      "area",
      { tag: "Circle", f0: 1, f1: 2 },
      `area: parameter 's' must be ${SHAPE_X} (variant Circle)`,
    );
    // Wrong payload kind: the variant's slot path is named.
    raise(
      "area",
      { tag: "Circle", f0: "x" },
      `area: parameter 's.Circle.f0' must be ${F64_X}`,
    );
    raise(
      "area",
      { tag: "Pigment", f0: 5, f1: 7 },
      `area: parameter 's.Pigment.f0' must be ${STRING_X}`,
    );
    // A non-string tag.
    raise("area", { tag: 7, f0: 1 }, `area: parameter 's' must be ${SHAPE_X}`);
    // Option[Point]: null IS the None arm — a legal value, no raise.
    assert.equal(m.maybe(null), -1n, "Option param null reads None");
    // Option param as 0: the inner struct is named.
    raise("maybe", 0, `maybe: parameter 'p' must be ${POINT_X}`);
    // Option inner leaf, named through the Option (no extra path segment).
    raise("maybe", { x: "s", y: 2, label: "l" }, `maybe: parameter 'p.x' must be ${F64_X}`);
    // Option inner missing field.
    raise("maybe", { x: 1, y: 2 }, `maybe: parameter 'p.label' must be ${STRING_X}`);
    // Result: null is refused (it rides the Ok arm, an i32 is required).
    raise("unwrap", null, `unwrap: parameter 'r (Ok)' must be ${I32_X}`);
    // Result: the Ok arm validates like any i32.
    raise("unwrap", "x", `unwrap: parameter 'r (Ok)' must be ${I32_X}`);
    raise("unwrap", 1.5, `unwrap: parameter 'r (Ok)' must be ${I32_X}`);
    raise("unwrap", 2 ** 31, `unwrap: parameter 'r (Ok)' must be ${I32_X}`);
    // RhoError payload of the wrong kind: the Err arm is named by its path.
    raise("unwrap", new RhoErrorCls(42), `unwrap: parameter 'r (Err)' must be ${STRING_X}`);
    raise("unwrap", new RhoErrorCls(null), `unwrap: parameter 'r (Err)' must be ${STRING_X}`);
    // The tuple: a wrong arity refuses at the tuple itself, a wrong element
    // kind at its position (`t.0`, `t.1` — positional, like the language's).
    const TUP_X = TUP_PAIR_DESC.x;
    raise("echoPair", [1], `echoPair: parameter 't' must be ${TUP_X}`);
    raise("echoPair", [1, "x", 2], `echoPair: parameter 't' must be ${TUP_X}`);
    raise("echoPair", "pair", `echoPair: parameter 't' must be ${TUP_X}`);
    raise("echoPair", [1, 2], `echoPair: parameter 't.1' must be ${STRING_X}`);
    raise("echoPair", [1.5, "x"], `echoPair: parameter 't.0' must be ${I32_X}`);
    // Array[string]: a wrong element names its index.
    raise("countNames", ["ok", 7], `countNames: parameter 'xs[1]' must be ${STRING_X}`);
    raise("countNames", { length: 2 }, `countNames: parameter 'xs' must be ${ARRAY_STRING_DESC.x}`);
    // Array[Point]: a wrong element names its index and the inner field.
    raise("countPts", [7], `countPts: parameter 'xs[0]' must be ${POINT_X}`);
    raise(
      "countPts",
      [{ x: 1, y: 2, label: "l" }, { x: 1, y: 2 }],
      `countPts: parameter 'xs[1].label' must be ${STRING_X}`,
    );
    // Map[string, i32]: the key is named before the value at each `#N`.
    raise("tabSize", new Map([[7, 1]]), `tabSize: parameter 'm#0.key' must be ${STRING_X}`);
    raise("tabSize", new Map([["a", 1.5]]), `tabSize: parameter 'm#0' must be ${I32_X}`);
    raise("tabSize", {}, `tabSize: parameter 'm' must be ${MAP_STR_I32_DESC.x}`);
    // Map[i32, i64]: the same laws over the wide-slot table.
    raise("wideMap", new Map([["x", 1n]]), `wideMap: parameter 'm#0.key' must be ${I32_X}`);
    raise("wideMap", new Map([[7, "s"]]), `wideMap: parameter 'm#0' must be ${PHRASE_I64}`);
    // Map[i64, i32]: the wide-key table, the same entry paths (a safe
    // integer number IS a legal i64 key — the pin uses a fractional one).
    raise("keyI64", new Map([[1.5, 1]]), `keyI64: parameter 'm#0.key' must be ${PHRASE_I64}`);
    raise("keyI64", new Map([[7n, "s"]]), `keyI64: parameter 'm#0' must be ${I32_X}`);
    // Set[string] / Set[i32]: the element is named at its `#N`.
    raise("tagSet", new Set([7]), `tagSet: parameter 's#0' must be ${STRING_X}`);
    raise("tagSet", ["a"], `tagSet: parameter 's' must be ${SET_STR_DESC.x}`);
    raise("setInts", new Set([1.5]), `setInts: parameter 's#0' must be ${I32_X}`);
    // The module never trapped: every canonical call still answers.
    assertCompositeCanonical("after hostile pins");
  });

  it(`seeds 1..300: hostile composite input always raises TypeError naming the parameter and the path`, () => {
    assertCompositeCanonical("fuzz start");
    let seeds = 0;
    const t0 = Date.now();
    for (let seed = 1; seed <= 300; seed++) {
      const r = new R(seed);
      const order = [...COMPOSITE_EXPORTS];
      const cut = r.int(0, order.length - 1);
      const rotated = [...order.slice(cut), ...order.slice(0, cut)];
      for (const exp of rotated) {
        callValid(exp, validArgOf(exp, r), `seed ${seed}`);
        callHostile(exp, hostileArgOf(exp, r), `seed ${seed}`);
        if (r.chance(0.5)) callHostile(exp, hostileArgOf(exp, r), `seed ${seed}`);
      }
      seeds = seed;
      if ((seed & 0x7f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    assertCompositeCanonical("after");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `COMPOSITE FUZZ OK — seeds 1..${seeds}, ${seeds * COMPOSITE_EXPORTS.length} valid calls, ` +
        `${hostileCalls} hostile calls rejected by TypeError, ` +
        `${seconds}s${seeds < 300 ? `, budget stopped the run after seed ${seeds}` : ""}`,
    );
  });
});

// ---------------------------------------------------------------------------
// The fn-value callables (rho_abi v1.4's fn kind): the recorded-host shape —
// `run` hands the host one callable per fn-kind import parameter, and the
// fuzzer hammers each callable's OWN invocation boundary. The laws are the
// export battery's, one turn over: an invocation argument is validated in
// JavaScript before anything crosses (a refusal is a TypeError naming
// `the callback` and the argument position, never a wasm trap, and the
// live count is unchanged — the callable validates everything first, then
// stores); a valid invocation crosses and balances (the invoke's packed
// rich arguments are transient inputs the callable releases after the
// call); and the callable's answer decodes under the same span law every
// read rides. The registration table holds one row per crossing, so a
// fresh instance sits at three live objects (the three registered
// closures) — the baseline the battery pins, moved only by a release.
// ---------------------------------------------------------------------------

const FN_MODULE_SOURCE = [
  'extern "env" fn fireStr(cb: (i32) -> string, n: i32);',
  'extern "env" fn fireSum(cb: (string, i32) -> i32, tag: string);',
  'extern "env" fn fireBytes(cb: (Bytes) -> i32, n: i32);',
  "pub fn run(n: i32) -> i32 {",
  '  fireStr(fn(code: i32) -> string { "handled" }, n);',
  '  fireSum(fn(s: string, x: i32) -> i32 { x + s.len() }, "t");',
  "  fireBytes(fn(b: Bytes) -> i32 { b.len() }, n);",
  "  n",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

// The callable battery's shape table, mirrored against __mkFn's emitted
// validation: kinds in declaration order, the canonical arguments, and the
// answer each callable must give for them.
const FN_CALLABLES = [
  { key: "str", kinds: ["i32"], valid: [7], answer: "handled" },
  { key: "sum", kinds: ["string", "i32"], valid: ["ab", 3], answer: 5 },
  { key: "bytes", kinds: ["Bytes"], valid: [new Uint8Array([1, 2, 3])], answer: 3 },
];

/** A short, stable rendering of an argument tuple for failure messages. */
function fnSummary(args) {
  return args
    .map((a) => {
      if (a instanceof Uint8Array) return `Uint8Array(${a.length})`;
      if (typeof a === "string") return JSON.stringify(a.length > 12 ? `${a.slice(0, 9)}…` : a);
      if (typeof a === "bigint") return `${a}n`;
      if (typeof a === "number") return String(a);
      if (a === null) return "null";
      if (a === undefined) return "undefined";
      if (typeof a === "function") return "fn";
      if (typeof a === "symbol") return "symbol";
      return typeof a;
    })
    .join(", ");
}

const fnDir = mkdtempSync(join(SCRATCH_ROOT, "rho-fn-fuzz-"));
let fnGlue = null;
let fnWasmBytes = null;
try {
  const rhoFile = join(fnDir, "fnmod.rho");
  writeFileSync(rhoFile, FN_MODULE_SOURCE);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", rhoFile, "-o", join(fnDir, "fnmod.wasm"), "--web"],
    { encoding: "utf8" },
  );
  assert.equal(build.status, 0, `fn fuzz build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(fnDir, "fnmod.js")));
  fnGlue = glue;
  fnWasmBytes = readFileSync(join(fnDir, "fnmod.wasm"));
} finally {
  rmSync(fnDir, { recursive: true, force: true });
}

/** A fresh instance recording its own callable set: three rows, three live closures. */
async function freshFnInstance() {
  const stored = [];
  const app = await fnGlue.loadFnmod(fnWasmBytes, {
    imports: {
      env: {
        fireStr: (cb, _n) => stored.push(cb),
        fireSum: (cb, _tag) => stored.push(cb),
        fireBytes: (cb, _n) => stored.push(cb),
      },
    },
  });
  assert.equal(app.run(0), 0, "the registering call answers its own argument");
  assert.equal(stored.length, 3, "each crossing handed over one callable");
  assert.equal(app.liveObjects(), 3, "the registration table holds the three closures");
  return { app, stored };
}

describe("boundary fuzz: the fn-value callables' invoke validation under seeded garbage", () => {
  /** The canonical answers, pinned before and re-pinned after the fuzz. */
  function assertFnCanonical(where, app, stored) {
    const [str, sum, bytes] = stored;
    assert.equal(str(7), "handled", `${where}: the string-result callable answers`);
    assert.equal(sum("ab", 3), 5, `${where}: the rich-argument callable sums`);
    assert.equal(bytes(new Uint8Array([9, 8, 7])), 3, `${where}: the Bytes callable counts`);
    assert.equal(app.liveObjects(), 3, `${where}: invocations move nothing (the table holds its rows)`);
  }

  it("pins the canonical invocations and the release law before the fuzz", async () => {
    const { app, stored } = await freshFnInstance();
    assertFnCanonical("before", app, stored);
    // The callable's own release law rides beside the battery: one release
    // drops one row (the count answers the table's remaining entries), an
    // unknown env is a no-op, and the last release reclaims the closure.
    assert.equal(stored[0].release(), 2, "one release drops one row");
    assert.equal(stored[0].release(), 2, "an unknown env is a no-op");
    assert.equal(stored[1].release(), 1, "the second row drops");
    assert.equal(stored[2].release(), 0, "the last row drops");
    assert.equal(app.liveObjects(), 0, "the released closures and their captures are reclaimed");
  });

  it(`seeds 1..250: a malformed invocation always raises TypeError naming the callback`, async () => {
    let calls = 0;
    let rejected = 0;
    const t0 = Date.now();
    let seeds = 0;
    for (let seed = 1; seed <= 250; seed++) {
      const r = new R(seed);
      const { app, stored } = await freshFnInstance();
      const order = [...FN_CALLABLES];
      const cut = r.int(0, order.length - 1);
      const rotated = [...order.slice(cut), ...order.slice(0, cut)];
      seeds = seed;
      for (const cb of rotated) {
        const [str, sum, bytes] = stored;
        const target = cb.key === "str" ? str : cb.key === "sum" ? sum : bytes;
        const kindAt = (i) => cb.kinds[i];

        // (1) The valid call: no raise, the live count holds.
        calls++;
        assert.equal(target(...cb.valid), cb.answer, `seed ${seed}: ${cb.key} valid call`);

        // (2) One poisoned position: the message names the callback and the
        // argument position, with the same phrase vocabulary the exports
        // spell (the mirror's malformedOf predicts "type" / "length" /
        // "detached" exactly as the export battery does).
        const at = r.int(0, cb.kinds.length - 1);
        const poisoned = cb.valid.slice();
        poisoned[at] = r.pick(GARBAGE[kindAt(at)]);
        calls++;
        rejected++;
        const want = `the callback: parameter 'argument ${at}' must be ${PHRASE[kindAt(at)]}`;
        let outcome;
        let threw = false;
        try {
          target(...poisoned);
        } catch (e) {
          threw = true;
          outcome = e;
        }
        assert.ok(threw, `seed ${seed}: ${cb.key}(${fnSummary(poisoned)}): malformed input must raise`);
        assert.ok(outcome instanceof TypeError, `seed ${seed}: expected TypeError, got ${outcome?.constructor?.name}: ${outcome?.message}`);
        assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `seed ${seed}: a wasm trap escaped the callable`);
        assert.equal(outcome.message, want, `seed ${seed}: ${cb.key} message`);

        // (3) The truncated call: the first missing position is named.
        if (r.chance(0.4) && cb.kinds.length > 1) {
          calls++;
          rejected++;
          const keep = r.int(1, cb.kinds.length - 1);
          const short = cb.valid.slice(0, keep);
          const wantShort = `the callback: parameter 'argument ${keep}' must be ${PHRASE[kindAt(keep)]}`;
          let shortOutcome;
          try {
            target(...short);
            assert.fail(`seed ${seed}: a truncated invocation must raise`);
          } catch (e) {
            shortOutcome = e;
          }
          assert.ok(shortOutcome instanceof TypeError, `seed ${seed}: truncated raises TypeError`);
          assert.equal(shortOutcome.message, wantShort, `seed ${seed}: truncated message`);
        }

        // Every outcome leaves the module at its baseline: the two-pass law
        // (a refusal allocates nothing) and the balance law (a valid call's
        // rich arguments release after the invoke) both answer "unchanged".
        assert.equal(app.liveObjects(), 3, `seed ${seed}: the callable moves nothing`);
      }
      // (4) Corruption probe: after the seed's garbage, the canonical calls
      // still answer exactly.
      assertFnCanonical(`seed ${seed} after`, app, stored);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `FN FUZZ OK — seeds 1..${seeds}, ${calls} callable invocations ` +
        `(${rejected} rejected by TypeError), ${seconds}s${seeds < 250 ? `, budget stopped the run after seed ${seeds}` : ""}`,
    );
  });
});


// --- The handle face (item 81) -------------------------------------------
//
// The handle module: one `#[export(handle)]` struct whose `pub` methods
// carry the boundary's arg kinds the face's methods cross (an i32, an i64,
// a string, a Bytes). The battery hammers every method with the same
// seeded garbage the export battery uses — a malformed argument raises
// TypeError naming the method and the position, a disposed self refuses by
// name, and every outcome (valid or refused) leaves the module's live
// count exactly where the handle's own bookkeeping put it.

const HANDLE_MODULE_SOURCE = [
  "#[export(handle)]",
  "pub struct Hud {",
  "  base: i32,",
  "  tag: string,",
  "}",
  "",
  "impl Hud {",
  "  pub fn scale(self, k: i32) -> i32 {",
  "    self.base * k",
  "  }",
  "",
  "  pub fn mix(self, n: i64, s: string) -> string {",
  '    s',
  "  }",
  "",
  "  pub fn count(self, b: Bytes) -> i32 {",
  "    b.len() as i32",
  "  }",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

const handleDir = mkdtempSync(join(SCRATCH_ROOT, "rho-handle-fuzz-"));
let handleGlue = null;
let handleWasmBytes = null;
try {
  const rhoFile = join(handleDir, "handlemod.rho");
  writeFileSync(rhoFile, HANDLE_MODULE_SOURCE);
  const build = spawnSync(
    process.execPath,
    [CLI, "build", rhoFile, "-o", join(handleDir, "handlemod.wasm"), "--web"],
    { encoding: "utf8" },
  );
  assert.equal(build.status, 0, `handle fuzz build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(handleDir, "handlemod.js")));
  handleGlue = glue;
  handleWasmBytes = readFileSync(join(handleDir, "handlemod.wasm"));
} finally {
  rmSync(handleDir, { recursive: true, force: true });
}

/** The handle face's method table: the JS member, the arg kinds past self, the valid tuple. */
const HANDLE_METHODS = [
  { member: "scale", kinds: ["i32"], valid: [3] },
  { member: "mix", kinds: ["i64", "string"], valid: [7n, "picked"] },
  { member: "count", kinds: ["Bytes"], valid: [new Uint8Array([1, 2, 3, 4])] },
];

describe("boundary fuzz: the handle face's methods under seeded garbage", () => {
  /** A fresh instance plus one live handle; the live baseline is the instance's own object. */
  async function freshHandleInstance() {
    const app = await handleGlue.loadHandlemod(handleWasmBytes, {});
    return app;
  }

  it(`seeds 1..250: a malformed method call raises TypeError naming the method; a disposed self refuses by name; the handle balances`, async () => {
    let calls = 0;
    let rejected = 0;
    const t0 = Date.now();
    let seeds = 0;
    for (let seed = 1; seed <= 250; seed++) {
      const r = new R(seed);
      const app = await freshHandleInstance();
      seeds = seed;
      const d = app.Hud.new({ base: 5, tag: "t" });
      const baseline = app.liveObjects();
      assert.equal(baseline, 2, `seed ${seed}: the object and its string field live`);

      for (const m of HANDLE_METHODS) {
        const target = (...args) => d[m.member](...args);
        const kindAt = (i) => m.kinds[i];

        // (1) The valid call: no raise, the live count holds.
        calls++;
        target(...m.valid);

        // (2) One poisoned position: the message names the method and the
        // parameter, with the export vocabulary's own phrase.
        const at = r.int(0, m.kinds.length - 1);
        const poisoned = m.valid.slice();
        poisoned[at] = r.pick(GARBAGE[kindAt(at)]);
        calls++;
        rejected++;
        const want = `Hud.${m.member}: parameter '${m.member === "scale" ? "k" : m.member === "mix" ? (at === 0 ? "n" : "s") : "b"}' must be ${PHRASE[kindAt(at)]}`;
        let outcome;
        let threw = false;
        try {
          target(...poisoned);
        } catch (e) {
          threw = true;
          outcome = e;
        }
        assert.ok(threw, `seed ${seed}: Hud.${m.member} malformed input must raise`);
        assert.ok(outcome instanceof TypeError, `seed ${seed}: expected TypeError, got ${outcome?.constructor?.name}: ${outcome?.message}`);
        assert.ok(!(outcome instanceof WebAssembly.RuntimeError), `seed ${seed}: a wasm trap escaped the method`);
        assert.equal(outcome.message, want, `seed ${seed}: Hud.${m.member} message`);

        // (3) The handle's own state refusals: after dispose, every member
        // refuses by name, and the count stays released.
        if (r.chance(0.3)) {
          const victim = app.Hud.new({ base: 1, tag: "d" });
          victim.dispose();
          calls++;
          rejected++;
          let disposedOutcome;
          try {
            victim[m.member](...m.valid);
            assert.fail(`seed ${seed}: a disposed handle's method must raise`);
          } catch (e) {
            disposedOutcome = e;
          }
          assert.ok(disposedOutcome instanceof TypeError, `seed ${seed}: disposed raises TypeError`);
          assert.match(disposedOutcome.message, /use after dispose/, `seed ${seed}: the disposed refusal names the law`);
          assert.match(disposedOutcome.message, new RegExp(`Hud\\.${m.member}`), `seed ${seed}: the disposed refusal names the member`);
          assert.equal(app.liveObjects(), baseline, `seed ${seed}: the disposed instance stays released`);
        }
      }

      // (4) Corruption probe: after the seed's garbage, the canonical calls
      // still answer exactly, and dispose reclaims the object whole.
      assert.equal(d.scale(3), 15, `seed ${seed} after: scale answers`);
      assert.equal(d.mix(1n, "again"), "again", `seed ${seed} after: mix answers`);
      assert.equal(d.count(new Uint8Array([9])), 1, `seed ${seed} after: count answers`);
      d.dispose();
      assert.equal(app.liveObjects(), 0, `seed ${seed}: dispose reclaims the handle`);
      if ((seed & 0x3f) === 0 && Date.now() - t0 > BUDGET_MS) break;
    }
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `HANDLE FUZZ OK — seeds 1..${seeds}, ${calls} method invocations ` +
        `(${rejected} rejected by TypeError), ${seconds}s${seeds < 250 ? `, budget stopped the run after seed ${seeds}` : ""}`,
    );
  });
});
