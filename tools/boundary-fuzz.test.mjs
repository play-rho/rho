/**
 * Seeded boundary fuzzer for the web glue's argument validation (todo.md
 * §8 "Boundary fuzzing") — the argument-path twin of .probe/fuzz.mjs's
 * compiler fuzz, in the same style: one seeded PRNG (mulberry32), a fixed
 * seed range run in full, a wall-clock budget that stops the run early and
 * reports honestly when a machine is pathologically slow.
 *
 * Target: the ES-module glue `rho build --web` writes beside a module — the
 * boundary's enforcement layer, where every parameter is validated in
 * JavaScript before anything crosses. One compiled module carries an export
 * per boundary kind (i32, i64, f32, f64, byte, bool, string, Bytes,
 * Array[byte]) plus a six-kind mixed signature, and the fuzzer hammers
 * EVERY export of that module with seeded malformed argument tuples:
 * garbage types, huge and out-of-range bigints, NaN and ±Infinity (and
 * their string spellings) aimed at the integer kinds, surrogate-laden
 * strings, view-like objects that only look like byte buffers, absurd
 * shadowed lengths, truncated argument lists, char positions probed with
 * surrogate code points and out-of-range scalars (2026 audit), and views
 * over detached ArrayBuffers.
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
 * The worker-isolation law of .probe/fuzz.mjs (mutated programs may not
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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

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
].join("\n");

/** Every export of the fuzz module, with its rho_abi parameter kinds. */
const EXPORTS = [
  { name: "addI32", kinds: ["i32", "i32"] },
  { name: "addI64", kinds: ["i64", "i64"] },
  { name: "halfF64", kinds: ["f64"] },
  { name: "halfF32", kinds: ["f32"] },
  { name: "wrapByte", kinds: ["byte"] },
  { name: "notBool", kinds: ["bool"] },
  { name: "echoStr", kinds: ["string"] },
  { name: "lenBytes", kinds: ["Bytes"] },
  { name: "copyBytes", kinds: ["Array[byte]"] },
  { name: "echoChar", kinds: ["char"] },
  { name: "mixChar", kinds: ["char", "i32"] },
  { name: "mix", kinds: ["string", "i32", "Bytes", "bool", "f64", "i64"] },
];

// The exact phrases the glue's validator spells (packages/cli/src/glue.ts,
// `expectedOf`): the fuzzer asserts the FULL message, so a wording change
// in the glue fails here loudly instead of drifting silently. web.test.mjs
// pins the same spellings by hand; this table drives thousands of calls.
const MAX_BYTES = 2147483647;
const PHRASE = {
  i32: "an i32 (integer in [-2147483648, 2147483647])",
  i64: "an i64 (bigint in [-9223372036854775808, 9223372036854775807])",
  f32: "a number (NaN and ±Infinity pass through exactly)",
  f64: "a number (NaN and ±Infinity pass through exactly)",
  byte: "a byte (integer in [0, 255])",
  char: "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)",
  bool: "a boolean",
  string: "a string",
  Bytes: "a Uint8Array",
  "Array[byte]": "a Uint8Array",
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
      return typeof value === "bigint" &&
        value >= -9223372036854775808n && value <= 9223372036854775807n
        ? undefined
        : "type";
    case "f32":
    case "f64":
      return typeof value === "number" ? undefined : "type";
    case "bool":
      return typeof value === "boolean" ? undefined : "type";
    case "string":
      return typeof value === "string" ? undefined : "type";
    default: // Bytes, Array[byte]
      if (!(value instanceof Uint8Array)) return "type";
      if (value.length > MAX_BYTES) return "length";
      // A view over a detached ArrayBuffer: byteLength 0 and the buffer's
      // slice throws — the glue refuses it by name before allocating.
      if (value.byteLength === 0 && detachedOf(value)) return "detached";
      return undefined;
  }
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
const GARBAGE = {
  i32: [...JUNK, "42", "NaN", "Infinity", "-Infinity", 1.5, NaN, Infinity, -Infinity,
    2 ** 31, -(2 ** 31) - 1, 2 ** 53, 42n, 2n ** 31n, -(2n ** 63n)],
  i64: [...JUNK, "42", "1e999", 0, 1, 42, -2147483648, 1.5, NaN, Infinity, -Infinity,
    2n ** 63n, -(2n ** 63n) - 1n, 2n ** 64n, 2n ** 100n, -(2n ** 100n)],
  f32: [...JUNK, "1.5", "NaN", "Infinity", "-Infinity", 1n, 2n ** 64n],
  f64: [...JUNK, "1.5", "NaN", "Infinity", "-Infinity", 1n, 2n ** 64n],
  byte: [...JUNK, "128", "255", -1, 256, 1.5, 255.5, NaN, Infinity, -Infinity,
    0n, 2n ** 8n, 2 ** 31],
  char: [...JUNK, "65", -1, 0xd800, 0xdfff, 0x10ffff + 1, -0x10ffff - 1, 1.5, 65.5,
    NaN, Infinity, -Infinity, 0n, 65n, 2n ** 21n, 2 ** 31, 2 ** 53 + 1],
  bool: [undefined, null, 0, 1, -1, "true", "false", "", NaN, Infinity, {}, [], 1n, Symbol("fuzz")],
  string: [...JUNK, 42, -0, NaN, Infinity, 1n, 2n ** 64n],
  Bytes: [...JUNK, "bytes", 42, NaN, Infinity, 1n, new DataView(new ArrayBuffer(8)),
    new ArrayBuffer(8), new Int8Array(4), new Uint8ClampedArray(4), new BigUint64Array(2),
    { length: 4, 0: 1 }],
  "Array[byte]": [...JUNK, "bytes", 42, NaN, Infinity, 1n, new DataView(new ArrayBuffer(8)),
    new ArrayBuffer(8), new Int8Array(4), new Uint8ClampedArray(4), new BigUint64Array(2),
    { length: 4, 0: 1 }],
};

// Valid pools: values the boundary MUST accept, at its edges. NaN, ±Infinity
// and the string spellings of both are VALID for the float kinds — the
// stated NaN/Infinity rule — and malformed for every other kind.
const VALID = {
  i32: [0, -0, 1, -1, 7, 2147483647, -2147483648],
  i64: [0n, -1n, 1n, 42n, (1n << 63n) - 1n, -(1n << 63n)],
  f32: [0, -0.0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324],
  f64: [0, -0.0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324],
  byte: [0, 1, 127, 200, 255],
  char: [0, 1, 65, 0x10ffff, 0xd7ff, 0xe000, 0x1f389],
  bool: [true, false],
  string: ["", "rho", "héllo → 🎉", "\uD800", "\uDC00\uD800", "NaN", "Infinity", "x".repeat(64)],
  Bytes: [new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint8Array([255, 0, 128])],
  "Array[byte]": [new Uint8Array([9, 8, 7, 0]), new Uint8Array(1)],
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

// ---------- seeded PRNG (the .probe/fuzz.mjs style) ----------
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
const buildDir = mkdtempSync(join(tmpdir(), "rho-boundary-fuzz-"));
let m;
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
  m = await glue.load(readFileSync(join(buildDir, "fuzzmod.wasm")));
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
  "pub fn drive(s: string, b: Bytes, t: bool, n: i32) -> i32 {",
  "  let f = fetch(b);",
  "  let mut total = shout(s) + f.len() + rows().len() + n + (if flip(t) { 1 } else { 0 });",
  "  total",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

// The build for the import fuzz: same one-build-at-top-level shape as the
// export fuzz above.
// The per-call override the host fns answer with (null/undefined = honest).
const importOverride = { fetch: null, rows: null, flip: undefined };
let importGlue = null;
let importBytes = null;

const importDir = mkdtempSync(join(tmpdir(), "rho-import-fuzz-"));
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
  im = await glue.load(readFileSync(join(importDir, "impmod.wasm")), {
    imports: {
      env: {
        shout: (s) => new TextEncoder().encode(s).length,
        fetch: () => (importOverride.fetch !== null ? importOverride.fetch : new Uint8Array(0)),
        rows: () => (importOverride.rows !== null ? importOverride.rows : new Uint8Array(0)),
        flip: (t) => (importOverride.flip !== undefined ? importOverride.flip : t),
        note: () => {},
      },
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


// Garbage for a rich result: never null/undefined (the failure law), never a
// valid shape — every entry must raise the wrapper's TypeError.
const RESULT_GARBAGE = [42, -0, NaN, Infinity, "str", {}, [], () => 1, Symbol("fuzz"), 7n, true, false,
  new DataView(new ArrayBuffer(8)), new ArrayBuffer(8), new Int8Array(4), new BigUint64Array(2)];
// null/undefined absent: the allocation-failure report, never garbage
const BOOL_GARBAGE = [0, 1, -1, "true", NaN, {}, []];
const VALID_RESULT_POOLS = {
  string: ["", "rho", "héllo → 🎉"],
  Uint8Array: [new Uint8Array(0), new Uint8Array([1, 2, 3]), new Uint8Array([255, 0, 128])],
};

/** A fresh instance over the same bytes, sharing the override host fns. */
async function freshImport() {
  return importGlue.load(importBytes(), {
    imports: {
      env: {
        shout: (s) => new TextEncoder().encode(s).length,
        fetch: () => (importOverride.fetch !== null ? importOverride.fetch : new Uint8Array(0)),
        rows: () => (importOverride.rows !== null ? importOverride.rows : new Uint8Array(0)),
        flip: (t) => (importOverride.flip !== undefined ? importOverride.flip : t),
        note: () => {},
      },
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
        importOverride.fetch = r.pick(RESULT_GARBAGE);
      } else if (poisoned === 1) {
        importOverride.rows = r.pick(RESULT_GARBAGE);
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

describe("boundary fuzz: the glue's argument validation under seeded garbage", () => {
  /** The canonical results, pinned before and re-pinned after the fuzz. */
  function assertCanonical(where) {
    assert.equal(m.addI32(2, 3), 5, `${where}: addI32`);
    assert.equal(m.addI64(2n, 3n), 5n, `${where}: addI64`);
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
    assert.equal(
      m.mix("ab", 3, new Uint8Array([1, 2]), true, 2.5, 7n),
      17,
      `${where}: mix over all six kinds`,
    );
    assert.equal(m.liveObjects(), 0, `${where}: canonical calls leave nothing live`);
  }

  /**
   * The TypeError law for one call: `first` names the first malformed
   * position (undefined for a fully valid call), `why` is "type" or
   * "length". After every call — rejected or clean — the module must hold
   * zero live objects.
   */
  let calls = 0;
  let rejected = 0;
  function callLaw(exp, args, first, why) {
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
      // The length bound is the allocation the kind asks the module for:
      // bytes for a string or Bytes value, element slots for Array[byte]
      // Array[byte] is byte-packed (one byte per element), so its length
      // bound is the same i32 byte ceiling the byte kinds answer to — the
      // same per-kind split the glue spells, mirrored here so a wording
      // drift fails loudly.
      const kind = exp.kinds[first];
      const phrase =
        why === "detached"
          ? "a live Uint8Array (one over a detached ArrayBuffer is refused)"
          : why === "length"
            ? kind === "Array[byte]"
              ? `${PHRASE[kind]} of at most ${MAX_BYTES} elements`
              : `${PHRASE[kind]} of at most ${MAX_BYTES} bytes`
            : PHRASE[kind];
      const want = `${exp.name}: parameter 'arg${first}' must be ${phrase}`;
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
      callLaw(exp, args, at, "type");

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
        callLaw(exp, validArgs.slice(0, keep), keep, "type");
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
