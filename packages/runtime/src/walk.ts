/**
 * The composite boundary walk (rho_abi v1's struct / enum / Option / Result
 * kinds): the module's own shape records ride the glue as static descriptor
 * literals, and this module's one check/build/read trio is what every
 * composite parameter and result walks. The tables below (the leaf phrases,
 * the typed scalar-array rows, the element checks) are ABI constants — the
 * same for every module — so they live here once, next to the trio that
 * reads them, instead of being re-emitted into every generated glue.
 *
 * The phrases the trio raises are part of the boundary's contract: a wrong
 * object is refused with a message naming the parameter and the path it
 * failed at, before anything allocates.
 */

import type { RhoMemoryViews } from "./views.js";

/** The largest buffer the boundary will ask the module to allocate, in bytes. */
export const MAX_BYTES = 2147483647;

/**
 * The human phrase each leaf kind expects, for the TypeError text the walk
 * (and the glue's top-level checks) name. These strings are contract: the
 * suite pins them, and a host reading a refusal deserves the same words on
 * every host.
 */
export const LEAF_EXPECTED: Readonly<Record<string, string>> = {
  i32: "an i32 (integer in [-2147483648, 2147483647])",
  i64: "an i64 (bigint, or a safe integer number)",
  f32: "a number (NaN and ±Infinity pass through exactly)",
  f64: "a number (NaN and ±Infinity pass through exactly)",
  byte: "a byte (integer in [0, 255])",
  char: "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)",
  bool: "a boolean",
  string: "a string",
  bytes: "a Uint8Array",
  "array-byte": "a Uint8Array",
  "array-i32":
    `an Int32Array or a number[] whose elements are each an i32 (integer in [-2147483648, 2147483647])`,
  "array-i64": `a BigInt64Array or a bigint[] whose elements are each an i64 (bigint, or a safe integer number)`,
  "array-f32":
    `a Float32Array or a number[] whose elements are each a number (NaN and ±Infinity pass through exactly)`,
  "array-f64":
    `a Float64Array or a number[] whose elements are each a number (NaN and ±Infinity pass through exactly)`,
  "array-bool": "an array whose elements are each a boolean (boolean[])",
  "array-char":
    `a Uint32Array or a number[] whose elements are each a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)`,
};

/**
 * The typed scalar-array kinds' shared row: the exact typed-array class a
 * validated value may ride (`null` for bool — JS has no boolean typed array,
 * so `Array[bool]` takes only the plain `boolean[]`), the element scalar
 * whose law each plain-array element walks, the element-count bound keeping
 * stride*len inside the i32 allocation ceiling, and the allocator's kind
 * code (the section's own spelling of the kind, rho_abi v1's table).
 */
export interface ArrayRow {
  /** The exact typed-array class (null for bool: plain arrays only). */
  c: Int32ArrayConstructor | BigInt64ArrayConstructor | Float32ArrayConstructor | Float64ArrayConstructor | Uint32ArrayConstructor | null;
  /** The element scalar name, whose element check a plain array walks. */
  e: string;
  /** The element-count bound (stride * len stays inside MAX_BYTES). */
  b: number;
  /** The allocator's kind code for the kind. */
  code: number;
}

const MAX_WORDS = Math.floor(MAX_BYTES / 4);
const MAX_WIDE = Math.floor(MAX_BYTES / 8);

// The non-fatal decoder the reads share: invalid UTF-8 reads as U+FFFD (rho
// strings are always valid, but a hand-built section need not be), and a
// non-streaming decode is stateless, so one instance serves every call.
const DECODER = new TextDecoder();

/**
 * The rows, keyed by the section's own kind name. The element-count bounds:
 * a word-slot kind (i32, f32, bool, char) allocates 4*len bytes, a wide kind
 * (i64, f64) 8*len — both stay inside the i32 ceiling the allocator answers
 * to.
 */
export const ARRAY_INFO: Record<string, ArrayRow> = {
  "array-i32": { c: Int32Array, e: "i32", b: MAX_WORDS, code: 8 },
  "array-i64": { c: BigInt64Array, e: "i64", b: MAX_WIDE, code: 9 },
  "array-f32": { c: Float32Array, e: "f32", b: MAX_WORDS, code: 10 },
  "array-f64": { c: Float64Array, e: "f64", b: MAX_WIDE, code: 11 },
  "array-bool": { c: null, e: "bool", b: MAX_WORDS, code: 12 },
  "array-char": { c: Uint32Array, e: "char", b: MAX_WORDS, code: 13 },
};

/** The element law each plain-array element walks, per element scalar. */
export const ELEM_CHECK: Record<string, (x: unknown) => boolean> = {
  i32: (x) => typeof x === "number" && Number.isSafeInteger(x) && x >= -2147483648 && x <= 2147483647,
  i64: (x) =>
    (typeof x === "bigint" && x >= -9223372036854775808n && x <= 9223372036854775807n) ||
    (typeof x === "number" && Number.isSafeInteger(x)),
  f32: (x) => typeof x === "number",
  f64: (x) => typeof x === "number",
  bool: (x) => typeof x === "boolean",
  char: (x) =>
    typeof x === "number" && Number.isSafeInteger(x) && x >= 0 && x <= 0x10ffff && !(x >= 0xd800 && x <= 0xdfff),
};

/**
 * The TypeError phrase a descriptor validates with: a composite carries its
 * own phrase (`x`, spelled from the section's shape records), a leaf falls
 * to the ABI table.
 */
export function descPhrase(d: { k: string; x?: string }): string {
  return d.x !== undefined ? d.x : LEAF_EXPECTED[d.k] ?? "a value this module's boundary table maps";
}

/** The walk's environment: the instance-bound machinery the trio uses. */
export interface CompositeEnv {
  /** The view cache over the instance's linear memory. */
  views: () => RhoMemoryViews;
  /** The module's `rho_abi_alloc` (the buffer kinds' allocator). */
  alloc: (len: number, kind: number) => number;
  /** The module's `rho_abi_alloc_obj` (the composite shell allocator). */
  allocObj: (size: number, tag: number) => number;
  /** The module's `rho_abi_free`. */
  free: (ptr: number) => void;
  /** The boundary's UTF-8 encoder. */
  enc: TextEncoder;
  /**
   * The module's typed Err carrier (the glue's own class): a Result
   * parameter hands an Err arm back as one, and a Result's Err tag throws
   * one. The walk only ever `instanceof`-checks it.
   */
  error: abstract new (...args: never[]) => Error;
  /** The boundary's TypeError thrower (`fn: parameter 'param' must be ...`). */
  fail: (fn: string, param: string, expected: string) => never;
}

/**
 * The one check/build/read trio every composite parameter and result walks,
 * bound to one instance's machinery. `check` validates recursively BEFORE
 * any allocation; `build` assembles a checked value into module memory (the
 * module owns the object tree from the call on); `readSlot`/`readObj` read a
 * result tree back out. Nothing is freed inside the reads — a result tree is
 * read whole, then the ROOT is released once and the module's disposal walk
 * frees the nested objects with it.
 */
export function makeCompositeWalk(env: CompositeEnv): {
  check: (fn: string, param: string, d: never, v: unknown, path: string) => void;
  build: (d: never, v: unknown) => number;
  setSlot: (obj: number, off: number, d: never, v: unknown) => void;
  readSlot: (d: never, base: number, off: number) => unknown;
  readObj: (d: never, ptr: number) => unknown;
} {
  const { views, alloc, allocObj, free, enc, error, fail } = env;
  const V = views;

  const isObj = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);

  // Recursive validation, before ANY allocation: a wrong object fails with
  // a TypeError naming the parameter and the path it failed at.
  const checkV = (fn: string, param: string, d: any, v: unknown, path: string): void => {
    const k = d.k;
    if (k === "struct") {
      if (!isObj(v)) fail(fn, param + path, d.x);
      for (const f of d.f) {
        if (!(f[0] in (v as object))) fail(fn, param + path + "." + f[0], descPhrase(f[2]));
      }
      if (Object.keys(v as object).length !== d.f.length) {
        const known = new Set<string>(d.f.map((f: any) => f[0]));
        for (const key of Object.keys(v as object)) {
          if (!known.has(key)) fail(fn, param + path + "." + key, "an unused-property-free " + d.n + " object");
        }
      }
      for (const f of d.f) checkV(fn, param, f[2], (v as Record<string, unknown>)[f[0]], path + "." + f[0]);
      return;
    }
    if (k === "enum") {
      if (typeof v === "string") {
        const x = d.v.find((w: any) => w[0] === v);
        if (x === undefined || x[1].length !== 0) fail(fn, param + path, d.x);
        return;
      }
      if (!isObj(v) || typeof (v as any).tag !== "string") fail(fn, param + path, d.x);
      const x = d.v.find((w: any) => w[0] === (v as any).tag);
      if (x === undefined || x[1].length === 0) fail(fn, param + path, d.x);
      if (Object.keys(v as object).length !== x[1].length + 1) {
        fail(fn, param + path, d.x + " (variant " + (v as any).tag + ")");
      }
      for (let i = 0; i < x[1].length; i++) {
        const key = "f" + i;
        if (!(key in (v as object))) fail(fn, param + path + "." + (v as any).tag + "." + key, descPhrase(x[1][i][1]));
        checkV(fn, param, x[1][i][1], (v as Record<string, unknown>)[key], path + "." + (v as any).tag + "." + key);
      }
      return;
    }
    if (k === "option") {
      if (v === null) return;
      checkV(fn, param, d.in, v, path);
      return;
    }
    if (k === "result") {
      if (v instanceof error) {
        checkV(fn, param, d.err, (v as unknown as { payload: unknown }).payload, path + " (Err)");
        return;
      }
      checkV(fn, param, d.ok, v, path + " (Ok)");
      return;
    }
    if (k === "array-i32" || k === "array-i64" || k === "array-f32" || k === "array-f64" || k === "array-bool" || k === "array-char") {
      const a = ARRAY_INFO[k]!;
      const plain = Array.isArray(v);
      if (!(plain || (a.c !== null && v instanceof a.c))) fail(fn, param + path, descPhrase(d));
      else if (plain) {
        if ((v as unknown[]).length > a.b) fail(fn, param + path, descPhrase(d));
        for (let j = 0; j < (v as unknown[]).length; j++) {
          const x = (v as unknown[])[j];
          if (!ELEM_CHECK[a.e]!(x)) fail(fn, param + path + "[" + j + "]", LEAF_EXPECTED[a.e]!);
        }
      }
      return;
    }
    if (k === "i32") {
      if (!(typeof v === "number" && Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647)) {
        fail(fn, param + path, descPhrase(d));
      }
      return;
    }
    if (k === "i64") {
      if (
        !(
          (typeof v === "bigint" && v >= -9223372036854775808n && v <= 9223372036854775807n) ||
          (typeof v === "number" && Number.isSafeInteger(v))
        )
      ) {
        fail(fn, param + path, descPhrase(d));
      }
      return;
    }
    if (k === "f32" || k === "f64") {
      if (typeof v !== "number") fail(fn, param + path, descPhrase(d));
      return;
    }
    if (k === "byte") {
      if (!(typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 255)) fail(fn, param + path, descPhrase(d));
      return;
    }
    if (k === "char") {
      if (!(typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 0x10ffff && !(v >= 0xd800 && v <= 0xdfff))) {
        fail(fn, param + path, descPhrase(d));
      }
      return;
    }
    if (k === "bool") {
      if (typeof v !== "boolean") fail(fn, param + path, descPhrase(d));
      return;
    }
    if (k === "string") {
      if (typeof v !== "string" || enc.encode(v).length > MAX_BYTES) fail(fn, param + path, descPhrase(d));
      return;
    }
    if (!(v instanceof Uint8Array) || v.length > MAX_BYTES) fail(fn, param + path, descPhrase(d));
  };

  // Build one checked value into module memory (the module owns the object
  // tree from the call on): the shell via alloc_obj, heap-typed slots
  // allocated first (ALLOC for the buffer kinds, buildV recursively), then
  // the pointer stored at the slot the descriptor names.
  const setSlot = (obj: number, off: number, d: any, v: any): void => {
    const k = d.k;
    if (k === "i32") {
      V().view.setInt32(obj + off, v, true);
      return;
    }
    if (k === "i64") {
      V().view.setBigInt64(obj + off, typeof v === "bigint" ? v : BigInt(v), true);
      return;
    }
    if (k === "f32") {
      V().view.setFloat32(obj + off, v, true);
      return;
    }
    if (k === "f64") {
      V().view.setFloat64(obj + off, v, true);
      return;
    }
    if (k === "byte") {
      V().view.setUint8(obj + off, v);
      return;
    }
    if (k === "bool") {
      V().view.setUint32(obj + off, v ? 1 : 0, true);
      return;
    }
    if (k === "char") {
      V().view.setUint32(obj + off, v, true);
      return;
    }
    if (k === "string") {
      const e = enc.encode(v);
      const p = alloc(e.length, 1);
      V().bytes.set(e, p + 20);
      V().view.setUint32(obj + off, p, true);
      return;
    }
    if (k === "bytes" || k === "array-byte") {
      const p = alloc(v.length, k === "bytes" ? 2 : 3);
      {
        const w = V();
        w.bytes.set(v, w.view.getUint32(p + 20, true));
      }
      V().view.setUint32(obj + off, p, true);
      return;
    }
    if (k === "array-i32" || k === "array-i64" || k === "array-f32" || k === "array-f64" || k === "array-bool" || k === "array-char") {
      const p = alloc(v.length, ARRAY_INFO[k]!.code);
      {
        const w = V();
        const dptr = w.view.getUint32(p + 20, true);
        if (ARRAY_INFO[k]!.c === null) {
          for (let j = 0; j < v.length; j++) w.view.setUint32(dptr + 4 * j, v[j] ? 1 : 0, true);
        } else {
          const ctor = ARRAY_INFO[k]!.c!;
          new (ctor as any)(
            w.bytes.buffer,
            dptr,
            v.length,
          ).set(ARRAY_INFO[k]!.e === "i64" && Array.isArray(v) ? v.map((x: any) => (typeof x === "bigint" ? x : BigInt(x))) : v);
        }
      }
      V().view.setUint32(obj + off, p, true);
      return;
    }
    V().view.setUint32(obj + off, buildV(d, v), true);
  };

  const buildV = (d: any, v: any): number => {
    const obj = allocObj(d.s, d.t);
    if (d.k === "struct") {
      for (const f of d.f) setSlot(obj, f[1], f[2], v[f[0]]);
    } else if (d.k === "enum") {
      const i = typeof v === "string" ? d.v.findIndex((w: any) => w[0] === v) : d.v.findIndex((w: any) => w[0] === v.tag);
      V().view.setUint32(obj + 8, d.t | (i << 16), true);
      const slots = d.v[i][1];
      for (let j = 0; j < slots.length; j++) {
        setSlot(obj, slots[j][0], slots[j][1], typeof v === "string" ? undefined : v["f" + j]);
      }
    } else if (d.k === "option") {
      if (v === null) {
        V().view.setUint32(obj + 8, d.t | (1 << 16), true);
      } else {
        setSlot(obj, d.o, d.in, v);
      }
    } else {
      if (v instanceof error) {
        V().view.setUint32(obj + 8, d.t | (1 << 16), true);
        setSlot(obj, d.ero, d.err, (v as unknown as { payload: unknown }).payload);
      } else {
        setSlot(obj, d.oko, d.ok, v);
      }
    }
    return obj;
  };

  // Read one slot (an absolute address of the value cell) back out: scalars
  // ride inline, heap kinds follow the pointer at the cell (a string's bytes
  // inline at +20, a buffer's behind the data pointer), a composite follows
  // it into readObj.
  const readSlot = (d: any, base: number, off: number): unknown => {
    const k = d.k;
    if (k === "i32") return V().view.getInt32(base + off, true);
    if (k === "i64") return V().view.getBigInt64(base + off, true);
    if (k === "f32") return V().view.getFloat32(base + off, true);
    if (k === "f64") return V().view.getFloat64(base + off, true);
    if (k === "byte") return V().view.getUint8(base + off);
    if (k === "bool") return V().view.getUint32(base + off, true) !== 0;
    if (k === "char") return V().view.getUint32(base + off, true);
    if (k === "string") {
      const p = V().view.getUint32(base + off, true);
      const w = V();
      const len = w.view.getUint32(p + 12, true);
      return DECODER.decode(w.bytes.subarray(p + 20, p + 20 + len));
    }
    if (k === "bytes" || k === "array-byte") {
      const p = V().view.getUint32(base + off, true);
      const w = V();
      const len = w.view.getUint32(p + 12, true);
      const data = w.view.getUint32(p + 20, true);
      return w.bytes.slice(data, data + len);
    }
    if (k === "array-i32" || k === "array-i64" || k === "array-f32" || k === "array-f64" || k === "array-bool" || k === "array-char") {
      const p = V().view.getUint32(base + off, true);
      const w = V();
      const len = w.view.getUint32(p + 12, true);
      const data = w.view.getUint32(p + 20, true);
      const row = ARRAY_INFO[k]!;
      if (row.c === null) {
        const out = new Array(len);
        for (let j = 0; j < len; j++) out[j] = w.view.getUint32(data + 4 * j, true) !== 0;
        return out;
      }
      return new (row.c as any)(w.bytes.buffer, data, len).slice();
    }
    return readObj(d, V().view.getUint32(base + off, true));
  };

  const readObj = (d: any, ptr: number): unknown => {
    if (d.k === "struct") {
      const out: Record<string, unknown> = {};
      for (const f of d.f) out[f[0]] = readSlot(f[2], ptr, f[1]);
      return out;
    }
    if (d.k === "enum") {
      const i = V().view.getUint32(ptr + 8, true) >>> 16;
      const x = d.v[i];
      if (x === undefined) throw new Error("rho enum " + d.n + ": variant tag " + i + " is outside the declared set");
      if (x[1].length === 0) return x[0];
      const out: Record<string, unknown> = { tag: x[0] };
      for (let j = 0; j < x[1].length; j++) out["f" + j] = readSlot(x[1][j][1], ptr, x[1][j][0]);
      return out;
    }
    if (d.k === "option") {
      return (V().view.getUint32(ptr + 8, true) >>> 16) === 0 ? readSlot(d.in, ptr, d.o) : null;
    }
    // A nested Result never crosses (the boundary rejects the shape); only a
    // hand-built section could carry one, and it is refused, not misread.
    throw new Error("rho Result crosses only as an export's result or parameter");
  };

  return {
    check: (fn, param, d, v, path) => checkV(fn, param, d, v, path),
    build: (d, v) => buildV(d, v),
    setSlot: (obj, off, d, v) => setSlot(obj, off, d, v),
    readSlot: (d, base, off) => readSlot(d, base, off),
    readObj: (d, ptr) => readObj(d, ptr),
  };
}
