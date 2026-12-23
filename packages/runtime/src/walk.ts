/**
 * The composite boundary walk (rho_abi v1's struct / enum / Option / Result
 * kinds, plus the tuple and the element-walking collection kinds — a tuple,
 * `Array[string]`, `Array[T]` over an exported composite, `Map[K, V]`,
 * `Set[T]`): the module's own shape records ride the glue as static
 * descriptor literals, and this module's one check/build/read trio is what
 * every composite parameter and result walks. The tables below (the leaf
 * phrases, the typed scalar-array rows, the element checks) are ABI
 * constants — the same for every module — so they live here once, next to
 * the trio that reads them, instead of being re-emitted into every generated
 * glue.
 *
 * The phrases the trio raises are part of the boundary's contract: a wrong
 * object is refused with a message naming the parameter and the path it
 * failed at, before anything allocates. The collection kinds name the
 * ELEMENT: an array element by its index (`names[3]`), a table entry by its
 * position (`entries#2`, its key and value paths both carrying the number) —
 * the validation law's element voice.
 *
 * THE READING LAWS the reads live by (the boundary's JS-path rules, stated
 * over the section's own records):
 *
 * - *Nothing crosses before every argument is checked.* `check` validates a
 *   parameter tree completely — shape, fields, elements, bounds — before
 *   `build` allocates its first byte; a wrong call never reaches the module.
 * - *Tag checks.* A composite read validates the variant tag it follows:
 *   an enum's tag must name a declared variant, an Option's high half must
 *   be exactly 0 (Some) or 1 (None) — any other word refuses naming the tag,
 *   never silently reads as Some or None.
 * - *Span checks.* Every pointer a read follows and every length it trusts
 *   must lie inside linear memory, checked before the first byte moves: a
 *   length that would run past the memory's end refuses naming the numbers,
 *   never truncates silently and never throws the engine's bare RangeError.
 * - *The view is refreshed once per allocation.* `rho_abi_alloc` and
 *   `rho_abi_alloc_obj` may grow linear memory (every grow detaches the old
 *   buffer), so the walk re-reads the buffer pair exactly there — once per
 *   allocation — and every write between two allocations reuses the pair it
 *   holds; a read refreshes once on entry, never per slot.
 *
 * THE COPY LAW the collections live by: a deep copy on the way out (every
 * element converted element by element into fresh JS values, the root
 * released once), a fully validated build on the way in (every element
 * checked before anything crosses, then built element by element through the
 * module's own allocators and table doors), and no view in either direction
 * — a string array, a struct array and a table have no typed-array class to
 * alias them, so `[web.views]` never applies to these kinds.
 */

import type { RhoMemoryViews } from "./views.js";

/** The largest buffer the boundary will ask the module to allocate, in bytes. */
export const MAX_BYTES = 2147483647;

/**
 * The heap-element array's allocator kind — `rho_abi_alloc`'s code 14, the
 * 24-byte array object under the heap-array tag (word-pointer slots, cap in
 * elements, the disposal walk releasing the element objects the slots point
 * at). An ALLOCATOR code, deliberately not a section VALUE kind: the wire
 * spells `array-string`/`array-ref` by their own codes, and this is the
 * object shape both build through.
 */
const ALLOC_KIND_ARRAY_HEAP = 14;

/** The hash-table object's cells (spec/abi.md chapter 3's table layout). */
const HT_OBJ_SIZE = 40;
const HT_CAP = 16;
const HT_DATA = 20;
const HT_SLOT_SIZE_FIELD = 28;
const HT_CTRLS = 36;
/** One slot: ctrl word at +0, the 8-byte key at +4, the value word at +12. */
const HT_SLOT_KEY = 4;
const HT_SLOT_VAL = 12;

/**
 * The human phrase a byte-kind value (Bytes, Array[byte]) expects — the
 * byte views over the right element type: the two unsigned 8-bit classes
 * and DataView (byte granularity). The declaration polish law: every
 * ArrayBufferView over the right element type crosses; an Int8Array is the
 * WRONG element type (signed) and stays refused.
 */
export const BYTE_VIEW_EXPECTED = "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)";

/** The live-view refusal a detached byte view meets, named like every other: the engine's bare TypeError from the view's own accessors never speaks. */
export const BYTE_VIEW_LIVE = "a live byte view (one over a detached ArrayBuffer is refused)";

/**
 * True when the buffer is detached: the boundary's own probe — `slice`
 * throws exactly on a detached buffer — never the view's accessors, which
 * throw the engine's bare TypeError on a detached DataView before the
 * boundary can name anything.
 */
export function byteViewBufferIsDetached(v: Uint8Array | Uint8ClampedArray | DataView): boolean {
  if (v.buffer.byteLength !== 0) return false;
  try {
    v.buffer.slice(0, 0);
    return false;
  } catch {
    return true;
  }
}

/** True for a byte view over the right element type (see BYTE_VIEW_EXPECTED). */
export function isByteView(v: unknown): v is Uint8Array | Uint8ClampedArray | DataView {
  return v instanceof Uint8Array || v instanceof Uint8ClampedArray || v instanceof DataView;
}

/** The byte view's bytes as one Uint8Array: the typed views pass through (zero copy), a DataView wraps its buffer region. */
export function bytesOfView(v: Uint8Array | Uint8ClampedArray | DataView): Uint8Array<ArrayBufferLike> {
  if (v instanceof Uint8Array) return v;
  if (v instanceof DataView) {
    // The callers probe detachment FIRST (byteViewBufferIsDetached — the
    // check path, the codec and byteViewBytes below all do), so the view's
    // accessors are safe to read here; a zero-length view wraps legally.
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  }
  // A Uint8ClampedArray: the same 8-bit unsigned bytes under the clamped
  // write law — set() takes it as a typed-array source, and every read
  // sees the identical bytes.
  return v as unknown as Uint8Array<ArrayBufferLike>;
}

/**
 * The generated glue's DataView normalization for a Bytes/Array[byte]
 * parameter: the detached-buffer refusal named here (the boundary's own
 * probe, never the view's accessors — they throw the engine's bare
 * TypeError on a detached buffer before any refusal can be spelled), the
 * live view wrapped as its bytes.
 */
export function byteViewBytes(
  v: DataView,
  fail: (fn: string, param: string, expected: string) => never,
  fn: string,
  param: string,
): Uint8Array<ArrayBufferLike> {
  if (byteViewBufferIsDetached(v)) fail(fn, param, BYTE_VIEW_LIVE);
  return bytesOfView(v);
}

/** The byte view's length, read the detached-safe way (a DataView's own accessors throw on a detached buffer; its buffer's byteLength never does). */
export function byteViewLength(v: Uint8Array | Uint8ClampedArray | DataView): number {
  if (v instanceof DataView) {
    return v.buffer.byteLength === 0 ? 0 : v.byteLength;
  }
  return v.length;
}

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
  bytes: BYTE_VIEW_EXPECTED,
  "array-byte": BYTE_VIEW_EXPECTED,
  // A parameter position never carries one (the checker refuses the
  // out-only kind there); the row serves the hand-built-section refusal.
  "array-packed": "a Uint8Array (a packed-element array crosses out only — a parameter takes Bytes or the scalar arrays)",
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

/**
 * The span law's refusal, shared by every reader that follows a pointer or
 * trusts a length out of linear memory: the refusal names the shape it was
 * reading, the span, and the memory's size — never a silent truncated read,
 * never the engine's bare RangeError. `what` carries the reader's own
 * context (the glue names the export; the codec names the import).
 */
export function spanRefused(what: string, start: number, len: number, size: number): never {
  throw new Error(
    `rho boundary read refused: ${what} names the span [${start}, ${start + len}) past the linear memory's ${size} bytes`,
  );
}

/**
 * One span check, before the first byte of the span moves: `start` and
 * every byte of `[start, start + len)` must lie inside the `size`-byte
 * linear memory the read follows. A pointer-shaped span (a length of 0)
 * still checks the start address. `what` names the read for the refusal.
 */
export function checkSpan(size: number, start: number, len: number, what: string): void {
  if (start < 0 || len < 0 || start + len > size) spanRefused(what, start, len, size);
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
  /**
   * The module's `rho_abi_table_new(tag, wide)` — required when a descriptor
   * carries a map or a set (the glue wires the pair exactly then); a build
   * without a table kind never meets one.
   */
  tableNew?: (tag: number, wide: number) => number;
  /**
   * The module's `rho_abi_table_insert(obj, keyLo, keyHi, valueLo, valueHi,
   * keyMode)` — the insert half of the same pair.
   */
  tableInsert?: (obj: number, keyLo: number, keyHi: number, valueLo: number, valueHi: number, keyMode: number) => void;
  /**
   * The handle face's accept half (the handle wave): validate `v` as a LIVE
   * instance of the named struct's handle class — the exact class (a plain
   * object or another type's instance refuses, naming the type), never a
   * disposed one (the refusal names the type and the use-after-dispose law)
   * — and answer the pointer the class holds. Required when a descriptor
   * carries the handle kind (the glue wires the registry exactly then);
   * the walk never meets a handle without it.
   */
  handleAccept?: (name: string, v: unknown, fn: string, param: string) => number;
  /**
   * The handle face's wrap half: wrap a returned pointer as a LIVE instance
   * of the named struct's handle class (the instance joins the module's
   * live-handle table; the finalizer is the fallback release). Required
   * under the same condition as `handleAccept`.
   */
  handleWrap?: (name: string, ptr: number) => unknown;
}

/**
 * The one check/build/read trio every composite parameter and result walks,
 * bound to one instance's machinery. `check` validates recursively BEFORE
 * any allocation; `build` assembles a checked value into module memory (the
 * module owns the object tree from the call on); `setSlot`/`readObj` read a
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
  const { views, alloc, allocObj, free, enc, error, fail, tableNew, tableInsert, handleAccept, handleWrap } = env;
  const V = views;

  // The view the walk holds between allocations: every allocation event
  // (alloc / allocObj may grow memory) refreshes it once, and the writes
  // that fill the fresh object reuse the pair; a read refreshes once on
  // entry. Between two allocations nothing in the instance can grow the
  // memory, so the held pair is current by construction.
  let cur: RhoMemoryViews;
  const refresh = (): RhoMemoryViews => {
    cur = V();
    return cur;
  };
  // The allocation events, wrapped so the refresh happens exactly once per
  // allocation — after the call that may have grown the memory, before the
  // first write into it.
  const allocate = (len: number, kind: number): number => {
    const p = alloc(len, kind);
    refresh();
    return p;
  };
  const allocateObj = (size: number, tag: number): number => {
    const p = allocObj(size, tag);
    refresh();
    return p;
  };

  const isObj = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);

  // Recursive validation, before ANY allocation: a wrong object fails with
  // a TypeError naming the parameter and the path it failed at. The walks
  // are per-field: no key array, no set — presence and excess are judged
  // field by field against the descriptor the section recorded.
  const checkV = (fn: string, param: string, d: any, v: unknown, path: string): void => {
    const k = d.k;
    if (k === "handle") {
      // The handle face (item 81): the instance and the type, checked
      // before anything moves — the exact class, never a disposed one. The
      // refusal names the type (the registry's law), the walk adds nothing.
      if (handleAccept === undefined) fail(fn, param + path, descPhrase(d));
      handleAccept!(d.n, v, fn, param + path);
      return;
    }
    if (k === "struct") {
      if (!isObj(v)) fail(fn, param + path, d.x);
      const obj = v as Record<string, unknown>;
      for (const f of d.f) {
        if (!(f[0] in obj)) fail(fn, param + path + "." + f[0], descPhrase(f[2]));
      }
      let own = 0;
      for (const key in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        own += 1;
        let known = false;
        for (let i = 0; i < d.f.length; i++) {
          if (d.f[i]![0] === key) {
            known = true;
            break;
          }
        }
        if (!known) fail(fn, param + path + "." + key, "an unused-property-free " + d.n + " object");
      }
      // Every excess key failed above; a shortfall failed in the presence
      // walk. The counts agree here by construction.
      for (const f of d.f) checkV(fn, param, f[2], obj[f[0]], path + "." + f[0]);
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
      let own = 0;
      for (const key in v as object) {
        if (Object.prototype.hasOwnProperty.call(v, key)) own += 1;
      }
      if (own !== x[1].length + 1) {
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
    // The element-walking collections: a tuple is the fixed-length JS array,
    // the string/composite arrays are plain arrays walked element by element
    // (each element named at its index), a table a JS Map/Set walked entry by
    // entry (each entry named at its position). Nothing here allocates: the
    // whole tree validates before `build` touches a byte.
    if (k === "tuple") {
      if (!Array.isArray(v) || (v as unknown[]).length !== d.e.length) fail(fn, param + path, descPhrase(d));
      for (let j = 0; j < d.e.length; j++) checkV(fn, param, d.e[j]![1], (v as unknown[])[j], path + "." + j);
      return;
    }
    if (k === "array-string" || k === "array-ref") {
      if (!Array.isArray(v)) fail(fn, param + path, descPhrase(d));
      else {
        if ((v as unknown[]).length > MAX_WORDS) fail(fn, param + path, descPhrase(d));
        for (let j = 0; j < (v as unknown[]).length; j++) {
          const x = (v as unknown[])[j];
          if (k === "array-string") {
            if (typeof x !== "string" || enc.encode(x).length > MAX_BYTES) {
              fail(fn, param + path + "[" + j + "]", LEAF_EXPECTED["string"]!);
            }
          } else {
            checkV(fn, param, d.e, x, path + "[" + j + "]");
          }
        }
      }
      return;
    }
    if (k === "map" || k === "set") {
      const table = v instanceof Map;
      const set = v instanceof Set;
      if (k === "map" ? !table : !set) fail(fn, param + path, descPhrase(d));
      else if ((v as Map<unknown, unknown>).size > MAX_WORDS) fail(fn, param + path, descPhrase(d));
      else if (k === "map") {
        let n = 0;
        for (const [mk, mv] of v as Map<unknown, unknown>) {
          checkV(fn, param, d.kt, mk, path + "#" + n + ".key");
          checkV(fn, param, d.vt, mv, path + "#" + n);
          n += 1;
        }
      } else {
        let n = 0;
        for (const el of v as Set<unknown>) {
          checkV(fn, param, d.e, el, path + "#" + n);
          n += 1;
        }
      }
      return;
    }
    if (k === "array-packed") {
      // The direction law, at the walk's own gate: the packed-element array
      // crosses OUT only (the boundary has no door that builds the
      // module's packed-element array shape), so a build-side value fails
      // with the named cure — only a hand-built section naming the kind in
      // a parameter position can reach this branch.
      fail(fn, param + path, LEAF_EXPECTED["array-packed"]!);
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
    // The byte kinds (bytes, array-byte): every ArrayBufferView over the
    // right element type — the unsigned 8-bit views and DataView. A
    // DETACHED DataView is refused by name here (its own accessors would
    // throw the engine's bare TypeError); the length either kind carries
    // (`length` on the typed views, `byteLength` on a live DataView) is
    // the byte count the ceiling judges.
    if (!isByteView(v)) {
      fail(fn, param + path, descPhrase(d));
      return;
    }
    if (byteViewBufferIsDetached(v)) {
      fail(fn, param + path, BYTE_VIEW_LIVE);
      return;
    }
    if (byteViewLength(v) > MAX_BYTES) fail(fn, param + path, descPhrase(d));
  };

  // Build one checked value into module memory (the module owns the object
  // tree from the call on): the shell via alloc_obj, heap-typed slots
  // allocated first (ALLOC for the buffer kinds, buildV recursively), then
  // the pointer stored at the slot the descriptor names. Every write reads
  // the view the last allocation refreshed — never the accessor again.
  const setSlot = (obj: number, off: number, d: any, v: any): void => {
    const k = d.k;
    if (k === "i32") {
      cur.view.setInt32(obj + off, v, true);
      return;
    }
    if (k === "i64") {
      cur.view.setBigInt64(obj + off, typeof v === "bigint" ? v : BigInt(v), true);
      return;
    }
    if (k === "f32") {
      cur.view.setFloat32(obj + off, v, true);
      return;
    }
    if (k === "f64") {
      cur.view.setFloat64(obj + off, v, true);
      return;
    }
    if (k === "byte") {
      cur.view.setUint8(obj + off, v);
      return;
    }
    if (k === "bool") {
      cur.view.setUint32(obj + off, v ? 1 : 0, true);
      return;
    }
    if (k === "char") {
      cur.view.setUint32(obj + off, v, true);
      return;
    }
    if (k === "string") {
      const e = enc.encode(v);
      const p = allocate(e.length, 1);
      cur.bytes.set(e, p + 24);
      cur.view.setUint32(obj + off, p, true);
      return;
    }
    if (k === "bytes" || k === "array-byte") {
      // The byte views (Uint8Array, Uint8ClampedArray, DataView — check
      // accepted them) build through their normalized bytes: the typed
      // views set() directly, a DataView reads through its wrapped region.
      const bytes = bytesOfView(v);
      const p = allocate(bytes.length, k === "bytes" ? 2 : 3);
      cur.bytes.set(bytes, cur.view.getUint32(p + 20, true));
      cur.view.setUint32(obj + off, p, true);
      return;
    }
    if (k === "array-i32" || k === "array-i64" || k === "array-f32" || k === "array-f64" || k === "array-bool" || k === "array-char") {
      const p = allocate(v.length, ARRAY_INFO[k]!.code);
      const dptr = cur.view.getUint32(p + 20, true);
      if (ARRAY_INFO[k]!.c === null) {
        for (let j = 0; j < v.length; j++) cur.view.setUint32(dptr + 4 * j, v[j] ? 1 : 0, true);
      } else {
        const ctor = ARRAY_INFO[k]!.c!;
        new (ctor as any)(
          cur.bytes.buffer,
          dptr,
          v.length,
        ).set(ARRAY_INFO[k]!.e === "i64" && Array.isArray(v) ? v.map((x: any) => (typeof x === "bigint" ? x : BigInt(x))) : v);
      }
      cur.view.setUint32(obj + off, p, true);
      return;
    }
    cur.view.setUint32(obj + off, buildV(d, v), true);
  };

  // The boundary string read, shared by every path that follows a string
  // pointer: the header and the payload span-checked, then the non-fatal
  // decode. `where` names the read for the span refusals.
  const readStringAt = (p: number, where = "rho string at " + p): string => {
    const size = cur.size;
    checkSpan(size, p, 24, where);
    const len = cur.view.getUint32(p + 12, true);
    checkSpan(size, p + 24, len, where);
    return DECODER.decode(cur.bytes.subarray(p + 24, p + 24 + len));
  };

  // The boundary buffer read (Bytes and Array[byte] share the byte-packed
  // layout), shared by the slot reads and the table key reads.
  const readBytesAt = (p: number, where = "the rho buffer at " + p): Uint8Array => {
    const size = cur.size;
    checkSpan(size, p, 24, where);
    const len = cur.view.getUint32(p + 12, true);
    const data = cur.view.getUint32(p + 20, true);
    checkSpan(size, data, len, where);
    return cur.bytes.slice(data, data + len);
  };

  // Allocate one boundary string object (the allocator's kind-1 shape) and
  // return its pointer — the key/value objects a table insert hands over.
  const allocString = (text: string): number => {
    const e = enc.encode(text);
    const p = allocate(e.length, 1);
    cur.bytes.set(e, p + 24);
    return p;
  };

  // Allocate one boundary Bytes object and fill it.
  const allocBytes = (buf: Uint8Array, kind: number): number => {
    const p = allocate(buf.length, kind);
    cur.bytes.set(buf, cur.view.getUint32(p + 20, true));
    return p;
  };
  // The byte views (Uint8Array, Uint8ClampedArray, DataView — check
  // accepted them) allocate through their normalized bytes, like setSlot's
  // branch does.
  const allocByteView = (v: Uint8Array | Uint8ClampedArray | DataView, kind: number): number =>
    allocBytes(bytesOfView(v), kind);

  // A scratch pair for the float bit patterns the wide/word value slots carry.
  const f32Bits = new Float32Array(1);
  const f32Words = new Uint32Array(f32Bits.buffer);
  const f64Bits = new Float64Array(1);
  const f64Words = new Uint32Array(f64Bits.buffer);

  /**
   * Pack one table KEY into the (lo, hi, mode) triple the insert door takes:
   * the scalar kinds ride the raw halves (mode 0), a string key its allocated
   * object's pointer (mode 1), a Bytes key its buffer object's pointer
   * (mode 2). The insert takes OWNERSHIP of the allocated objects (the
   * borrowed twins store the pointer as handed), the same law the module's
   * own insert call sites live by.
   */
  const keyHalves = (dd: any, x: any): { lo: number; hi: number; mode: number } => {
    const k = dd.k;
    if (k === "string") return { lo: allocString(x), hi: 0, mode: 1 };
    if (k === "bytes") return { lo: allocByteView(x, 2), hi: 0, mode: 2 };
    if (k === "i64" || k === "u64") {
      const word = typeof x === "bigint" ? x : BigInt(x);
      const unsigned = BigInt.asUintN(64, word);
      return { lo: Number(unsigned & 0xffffffffn), hi: Number(unsigned >> 32n), mode: 0 };
    }
    if (k === "bool") return { lo: x ? 1 : 0, hi: 0, mode: 0 };
    return { lo: x, hi: 0, mode: 0 };
  };

  /**
   * Pack one table VALUE into the (lo, hi) pair the insert door takes: the
   * word scalars ride the low half (an f32 as its bit pattern), the wide
   * scalars both halves (an f64 as its bits), every heap kind builds its
   * object first and rides the pointer. The table takes ownership of the
   * built objects; a JS value appearing under two keys is built twice —
   * the deep-copy law.
   */
  const valueHalves = (dd: any, x: any): { lo: number; hi: number } => {
    const k = dd.k;
    if (k === "string") return { lo: allocString(x), hi: 0 };
    if (k === "bytes" || k === "array-byte") return { lo: allocByteView(x, k === "bytes" ? 2 : 3), hi: 0 };
    if (k === "i64" || k === "u64") {
      const unsigned = BigInt.asUintN(64, typeof x === "bigint" ? x : BigInt(x));
      return { lo: Number(unsigned & 0xffffffffn), hi: Number(unsigned >> 32n) };
    }
    if (k === "f64") {
      f64Bits[0] = x;
      return { lo: f64Words[0]!, hi: f64Words[1]! };
    }
    if (k === "f32") {
      f32Bits[0] = x;
      return { lo: f32Words[0]!, hi: 0 };
    }
    if (k === "bool") return { lo: x ? 1 : 0, hi: 0 };
    if (k === "i32" || k === "byte" || k === "u32" || k === "u16" || k === "i8" || k === "i16") {
      return { lo: x, hi: 0 };
    }
    if (ARRAY_INFO[k] !== undefined) {
      const row = ARRAY_INFO[k]!;
      const arr = allocate(x.length, row.code);
      const dptr = cur.view.getUint32(arr + 20, true);
      if (row.c === null) {
        for (let j = 0; j < x.length; j++) cur.view.setUint32(dptr + 4 * j, x[j] ? 1 : 0, true);
      } else {
        new (row.c as any)(cur.bytes.buffer, dptr, x.length).set(x);
      }
      return { lo: arr, hi: 0 };
    }
    return { lo: buildV(dd, x), hi: 0 };
  };

  /**
   * Build one table parameter through the doors: `rho_abi_table_new(tag,
   * wide)` for the shell (the module's own fresh table, the wide bit picking
   * the wide-value slot stride), then one `rho_abi_table_insert` per entry —
   * the module's own hash, probe, growth and modification counter, never
   * re-made in JavaScript. Insertion order is the JS table's; the table's
   * own slot order after the inserts is the module's hash law, and rho's
   * later iteration answers that order (documented, not the JS order).
   */
  const buildTable = (d: any, v: Map<unknown, unknown>): number => {
    if (tableNew === undefined || tableInsert === undefined) {
      throw new Error(
        "rho boundary: the module carries no rho_abi_table_new/rho_abi_table_insert exports — a Map/Set parameter needs them",
      );
    }
    const keyDesc = d.k === "map" ? d.kt : d.e;
    const valDesc = d.k === "map" ? d.vt : undefined;
    const wide = valDesc !== undefined && (valDesc.k === "i64" || valDesc.k === "u64" || valDesc.k === "f64") ? 1 : 0;
    const obj = tableNew(d.t, wide);
    if (d.k === "map") {
      for (const [mk, mv] of v as unknown as Map<unknown, unknown>) {
        const key = keyHalves(keyDesc, mk);
        const val = valueHalves(valDesc!, mv);
        tableInsert(obj, key.lo, key.hi, val.lo, val.hi, key.mode);
      }
    } else {
      for (const el of v as unknown as Set<unknown>) {
        const key = keyHalves(keyDesc, el);
        tableInsert(obj, key.lo, key.hi, 0, 0, key.mode);
      }
    }
    return obj;
  };

  const buildV = (d: any, v: any): number => {
    if (d.k === "handle") {
      // The handle face: nothing allocates — the instance's own pointer
      // crosses (validated once at check time; the accept answers it).
      if (handleAccept === undefined) throw new Error("rho boundary: a handle crossing met a glue with no handle registry");
      return handleAccept(d.n, v, "", "");
    }
    // The heap-element arrays (Array[string], Array[struct]): the allocator's
    // kind-14 object (the heap-array tag, word-pointer slots), then one
    // element object per slot — a string's own allocation, a composite's
    // recursive build. Every allocation refreshes the view pair; the writes
    // between two allocations reuse the pair the last one refreshed.
    if (d.k === "array-string") {
      const arr = allocate(v.length, ALLOC_KIND_ARRAY_HEAP);
      const dptr = cur.view.getUint32(arr + 20, true);
      for (let j = 0; j < v.length; j++) {
        cur.view.setUint32(dptr + 4 * j, allocString(v[j]), true);
      }
      return arr;
    }
    if (d.k === "array-ref") {
      const arr = allocate(v.length, ALLOC_KIND_ARRAY_HEAP);
      const dptr = cur.view.getUint32(arr + 20, true);
      for (let j = 0; j < v.length; j++) {
        cur.view.setUint32(dptr + 4 * j, buildV(d.e, v[j]), true);
      }
      return arr;
    }
    if (d.k === "array-packed") {
      // Unreachable through a checked call (checkV refuses the kind — it
      // crosses out only); the throw keeps a hand-built descriptor from
      // silently building the wrong shape.
      throw new TypeError("array-packed crosses out only: no boundary door builds a packed-element array");
    }
    if (d.k === "map" || d.k === "set") return buildTable(d, v);
    const obj = allocateObj(d.s, d.t);
    if (d.k === "tuple") {
      // Positional: element j's descriptor builds v[j] at its recorded offset.
      for (let j = 0; j < d.e.length; j++) setSlot(obj, d.e[j]![0], d.e[j]![1], v[j]);
    } else if (d.k === "struct") {
      for (const f of d.f) setSlot(obj, f[1], f[2], v[f[0]]);
    } else if (d.k === "enum") {
      const i = typeof v === "string" ? d.v.findIndex((w: any) => w[0] === v) : d.v.findIndex((w: any) => w[0] === v.tag);
      cur.view.setUint32(obj + 8, d.t | (i << 16), true);
      const slots = d.v[i][1];
      for (let j = 0; j < slots.length; j++) {
        setSlot(obj, slots[j][0], slots[j][1], typeof v === "string" ? undefined : v["f" + j]);
      }
    } else if (d.k === "option") {
      if (v === null) {
        cur.view.setUint32(obj + 8, d.t | (1 << 16), true);
      } else {
        setSlot(obj, d.o, d.in, v);
      }
    } else {
      if (v instanceof error) {
        cur.view.setUint32(obj + 8, d.t | (1 << 16), true);
        setSlot(obj, d.ero, d.err, (v as unknown as { payload: unknown }).payload);
      } else {
        setSlot(obj, d.oko, d.ok, v);
      }
    }
    return obj;
  };

  // Read one slot (an absolute address of the value cell) back out: scalars
  // ride inline, heap kinds follow the pointer at the cell — through the
  // span law (the pointer and the length it names are checked against the
  // memory's size before the first byte moves) — a composite follows it
  // into readObj.
  const readSlotInto = (d: any, base: number, off: number): unknown => {
    const k = d.k;
    if (k === "i32") return cur.view.getInt32(base + off, true);
    if (k === "i64") return cur.view.getBigInt64(base + off, true);
    if (k === "f32") return cur.view.getFloat32(base + off, true);
    if (k === "f64") return cur.view.getFloat64(base + off, true);
    if (k === "byte") return cur.view.getUint8(base + off);
    if (k === "bool") return cur.view.getUint32(base + off, true) !== 0;
    if (k === "char") return cur.view.getUint32(base + off, true);
    if (k === "string") return readStringAt(cur.view.getUint32(base + off, true));
    if (k === "bytes" || k === "array-byte") return readBytesAt(cur.view.getUint32(base + off, true), "rho Bytes at " + cur.view.getUint32(base + off, true));
    if (k === "array-i32" || k === "array-i64" || k === "array-f32" || k === "array-f64" || k === "array-bool" || k === "array-char") {
      const size = cur.size;
      const p = cur.view.getUint32(base + off, true);
      checkSpan(size, p, 24, "rho array at " + p);
      const len = cur.view.getUint32(p + 12, true);
      const data = cur.view.getUint32(p + 20, true);
      const row = ARRAY_INFO[k]!;
      const width = row.c === null ? 4 : row.e === "i64" || row.e === "f64" ? 8 : 4;
      checkSpan(size, data, len * width, "the rho array at " + p);
      if (row.c === null) {
        const out = new Array(len);
        for (let j = 0; j < len; j++) out[j] = cur.view.getUint32(data + 4 * j, true) !== 0;
        return out;
      }
      return new (row.c as any)(cur.bytes.buffer, data, len).slice();
    }
    return readObjInto(d, cur.view.getUint32(base + off, true));
  };

  const readObjInto = (d: any, ptr: number): unknown => {
    if (d.k === "handle") {
      // The handle face: the returned pointer wraps LIVE — the instance
      // owns the reference from here (the held-longer class), so no release
      // runs and the finalizer is the fallback.
      if (handleWrap === undefined) throw new Error("rho boundary: a handle crossing met a glue with no handle registry");
      return handleWrap(d.n, ptr);
    }
    if (d.k === "struct") {
      checkSpan(cur.size, ptr, d.s, "the rho " + d.n + " object at " + ptr);
      const out: Record<string, unknown> = {};
      for (const f of d.f) out[f[0]] = readSlotInto(f[2], ptr, f[1]);
      return out;
    }
    if (d.k === "enum") {
      checkSpan(cur.size, ptr, d.s, "the rho " + d.n + " object at " + ptr);
      const i = cur.view.getUint32(ptr + 8, true) >>> 16;
      const x = d.v[i];
      if (x === undefined) throw new Error("rho enum " + d.n + ": variant tag " + i + " is outside the declared set");
      if (x[1].length === 0) return x[0];
      const out: Record<string, unknown> = { tag: x[0] };
      for (let j = 0; j < x[1].length; j++) out["f" + j] = readSlotInto(x[1][j][1], ptr, x[1][j][0]);
      return out;
    }
    if (d.k === "option") {
      checkSpan(cur.size, ptr, d.s, "the rho Option object at " + ptr);
      // The tag law: the high half carries exactly Some (0) or None (1);
      // any other word refuses naming it — never silently reads as either.
      const tag = cur.view.getUint32(ptr + 8, true) >>> 16;
      if (tag === 0) return readSlotInto(d.in, ptr, d.o);
      if (tag === 1) return null;
      throw new Error("rho Option: variant tag " + tag + " is outside the declared set (0 Some, 1 None)");
    }
    if (d.k === "tuple") {
      // Positional: the fixed-length JS array, element j from its recorded offset.
      checkSpan(cur.size, ptr, d.s, "the rho " + d.n + " object at " + ptr);
      const out = new Array(d.e.length);
      for (let j = 0; j < d.e.length; j++) out[j] = readSlotInto(d.e[j]![1], ptr, d.e[j]![0]);
      return out;
    }
    if (d.k === "array-packed") {
      // The packed-element group array: len elements at the descriptor's
      // packed byte stride behind the data pointer — the raw region IS the
      // field-by-field encoding (little-endian, no padding), so the read
      // is one contiguous copy out.
      checkSpan(cur.size, ptr, 24, "the rho array at " + ptr);
      const len = cur.view.getUint32(ptr + 12, true);
      const data = cur.view.getUint32(ptr + 20, true);
      checkSpan(cur.size, data, len * d.s, "the rho array's elements at " + ptr);
      return cur.bytes.slice(data, data + len * d.s);
    }
    if (d.k === "array-string" || d.k === "array-ref") {
      // The heap-element array: word-pointer slots behind the data pointer,
      // each element read through its own kind (a string decoded, a
      // composite read recursively) — the deep copy out, element by element.
      checkSpan(cur.size, ptr, 24, "the rho array at " + ptr);
      const len = cur.view.getUint32(ptr + 12, true);
      const data = cur.view.getUint32(ptr + 20, true);
      checkSpan(cur.size, data, len * 4, "the rho array's slots at " + ptr);
      const out = new Array(len);
      for (let j = 0; j < len; j++) {
        const ep = cur.view.getUint32(data + 4 * j, true);
        out[j] = d.k === "array-string" ? readStringAt(ep) : readObjInto(d.e, ep);
      }
      return out;
    }
    if (d.k === "map" || d.k === "set") {
      // The table walk: len live entries in slot order — hash-table order,
      // deliberately unspecified, the same order rho's own iteration
      // answers. The control byte classifies each slot (occupied bytes carry
      // the top bit; 0x00 empty, 0x01 tombstone), the key rides its slot's
      // 8-byte key field, a map's value its value word (the slot-byte size
      // at +28 says word or wide).
      checkSpan(cur.size, ptr, HT_OBJ_SIZE, "the rho table at " + ptr);
      const len = cur.view.getUint32(ptr + 12, true);
      const cap = cur.view.getUint32(ptr + HT_CAP, true);
      const slots = cur.view.getUint32(ptr + HT_DATA, true);
      const slotSize = cur.view.getUint32(ptr + HT_SLOT_SIZE_FIELD, true);
      const ctrls = cur.view.getUint32(ptr + HT_CTRLS, true);
      checkSpan(cur.size, slots, cap * slotSize, "the rho table's slots at " + ptr);
      checkSpan(cur.size, ctrls, cap, "the rho table's control bytes at " + ptr);
      const keyDesc = d.k === "map" ? d.kt : d.e;
      const out = d.k === "map" ? new Map() : new Set();
      let seen = 0;
      for (let i = 0; i < cap && seen < len; i++) {
        const ctrl = cur.bytes[ctrls + i]!;
        if ((ctrl & 0x80) === 0) continue;
        seen += 1;
        const slot = slots + i * slotSize;
        const k = readKeyFromSlot(keyDesc, slot);
        if (d.k === "map") {
          (out as Map<unknown, unknown>).set(k, readValueFromSlot(d.vt, slot));
        } else {
          (out as Set<unknown>).add(k);
        }
      }
      return out;
    }
    // A nested Result never crosses (the boundary rejects the shape); only a
    // hand-built section could carry one, and it is refused, not misread.
    // A RESULT at a signature's top level is read by the glue, which owns
    // the same tag law against the export's name.
    throw new Error("rho Result crosses only as an export's result or parameter");
  };

  // One table KEY, from its slot's 8-byte key field (low half at +4, high at
  // +8; a pointer rides the low half): the scalar kinds read their own
  // widths, a string key decodes through its pointer, a Bytes key slices its
  // indirect buffer — content, never identity.
  const readKeyFromSlot = (dd: any, slot: number): unknown => {
    const k = dd.k;
    if (k === "string") return readStringAt(cur.view.getUint32(slot + HT_SLOT_KEY, true));
    if (k === "bytes") return readBytesAt(cur.view.getUint32(slot + HT_SLOT_KEY, true));
    if (k === "i64") return cur.view.getBigInt64(slot + HT_SLOT_KEY, true);
    if (k === "u64") return BigInt.asUintN(64, cur.view.getBigInt64(slot + HT_SLOT_KEY, true));
    if (k === "u32" || k === "byte" || k === "char") return cur.view.getUint32(slot + HT_SLOT_KEY, true);
    if (k === "u16") return cur.view.getUint16(slot + HT_SLOT_KEY, true);
    if (k === "i16") return cur.view.getInt16(slot + HT_SLOT_KEY, true);
    if (k === "i8") return cur.view.getInt8(slot + HT_SLOT_KEY);
    if (k === "bool") return cur.view.getUint32(slot + HT_SLOT_KEY, true) !== 0;
    return cur.view.getInt32(slot + HT_SLOT_KEY, true);
  };

  // One table VALUE, from its slot's value word at +12 (a wide value rides
  // 8 bytes there; the slot-byte size said which): the scalar kinds read
  // their own widths, every heap kind follows the pointer into its own read.
  const readValueFromSlot = (dd: any, slot: number): unknown => {
    const k = dd.k;
    if (k === "i64") return cur.view.getBigInt64(slot + HT_SLOT_VAL, true);
    if (k === "u64") return BigInt.asUintN(64, cur.view.getBigInt64(slot + HT_SLOT_VAL, true));
    if (k === "f64") return cur.view.getFloat64(slot + HT_SLOT_VAL, true);
    if (k === "f32") return cur.view.getFloat32(slot + HT_SLOT_VAL, true);
    if (k === "u32" || k === "byte" || k === "char") return cur.view.getUint32(slot + HT_SLOT_VAL, true);
    if (k === "u16") return cur.view.getUint16(slot + HT_SLOT_VAL, true);
    if (k === "i16") return cur.view.getInt16(slot + HT_SLOT_VAL, true);
    if (k === "i8") return cur.view.getInt8(slot + HT_SLOT_VAL);
    if (k === "bool") return cur.view.getUint32(slot + HT_SLOT_VAL, true) !== 0;
    if (k === "i32") return cur.view.getInt32(slot + HT_SLOT_VAL, true);
    if (k === "string") return readStringAt(cur.view.getUint32(slot + HT_SLOT_VAL, true));
    if (k === "bytes" || k === "array-byte") return readBytesAt(cur.view.getUint32(slot + HT_SLOT_VAL, true));
    if (ARRAY_INFO[k] !== undefined) {
      // A typed scalar-array value: the exact class over the data region,
      // copied out fresh (the deep-copy law).
      const p = cur.view.getUint32(slot + HT_SLOT_VAL, true);
      const row = ARRAY_INFO[k]!;
      const size = cur.size;
      checkSpan(size, p, 24, "the rho array at " + p);
      const len = cur.view.getUint32(p + 12, true);
      const data = cur.view.getUint32(p + 20, true);
      const width = row.c === null ? 4 : row.e === "i64" || row.e === "f64" ? 8 : 4;
      checkSpan(size, data, len * width, "the rho array at " + p);
      if (row.c === null) {
        const out = new Array(len);
        for (let j = 0; j < len; j++) out[j] = cur.view.getUint32(data + 4 * j, true) !== 0;
        return out;
      }
      return new (row.c as any)(cur.bytes.buffer, data, len).slice();
    }
    return readObjInto(dd, cur.view.getUint32(slot + HT_SLOT_VAL, true));
  };

  // The public reads: one refresh per read call — never per slot — then the
  // cached pair serves the whole tree.
  const readSlot = (d: any, base: number, off: number): unknown => {
    refresh();
    return readSlotInto(d, base, off);
  };
  const readObj = (d: any, ptr: number): unknown => {
    refresh();
    return readObjInto(d, ptr);
  };

  return {
    check: (fn, param, d, v, path) => checkV(fn, param, d, v, path),
    build: (d, v) => buildV(d, v),
    setSlot: (obj, off, d, v) => {
      // A setter writes into memory the instance may have grown since the
      // walk last looked (the host drives setters between calls), so the
      // write path refreshes once at its entry too.
      refresh();
      setSlot(obj, off, d, v);
    },
    readSlot: (d, base, off) => readSlot(d, base, off),
    readObj: (d, ptr) => readObj(d, ptr),
  };
}
