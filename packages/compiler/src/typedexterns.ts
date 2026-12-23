/**
 * Typed extern imports: the marshaling layer that lets a host implement a
 * rho `extern` declaration in natural JavaScript values and never touch the
 * module's linear memory. The raw law (see wasm/abiwrappers.ts) hands a rich
 * parameter across as ONE i32 — the heap object's pointer, length in the
 * header at +12, payload inline at +20 (a string) or behind the data pointer
 * at +20 (the buffer kinds) — and expects a rich result back as a pointer
 * the host allocated first through the module's exported
 * `rho_abi_alloc(len, kind)`, 0 reporting allocation failure. Those
 * addresses are the ABI's business, not a host application's: this module
 * wraps each declared extern the caller's table covers so the callback
 * receives a decoded `string`, a copied `Uint8Array`, a copied typed array
 * (`Array[i32]` arrives as a fresh `Int32Array` the host owns — the COPY
 * half of the view-or-copy law; the generated glue hands out the views), a
 * decoded composite (a struct a plain object field by field, an enum the
 * variant name or the `{ tag, f0, ... }` object, an `Option` its inner or
 * `null`), or the plain scalars (`bool` as a JS boolean, everything else the
 * engine's own number / bigint), and may answer with those same natural
 * shapes.
 *
 * The signatures come from the module's own `rho_abi` section import table —
 * one entry per reachable extern declaration — so the wrapper always marshals
 * exactly what the module declared, and an entry of the caller's table that
 * no declaration names is ignored (the same surplus-key law a raw `imports`
 * object lives by). A required extern the table does not cover is left
 * unbound, so instantiation fails with the engine's missing-import error and
 * the usual named cure, never a silently wrong call. An OPTIONAL extern the
 * table does not cover is simply left unbound — that is what optional means:
 * the row's `optional.bindings` entry names the pair and the host (or
 * `instantiateRho`, which wires this automatically) leaves the slot null.
 * Scalars ride unwrapped except the `bool` cells, converted between the JS
 * boolean and the wasm i32 exactly like the generated glue converts them;
 * `char` keeps its code-point number and `byte` its 0..255 number on both
 * sides.
 *
 * A rich RESULT accepts the natural JS value (`string`, `Uint8Array`) or
 * `null`/`undefined`, which crosses as 0 — the boundary's allocation-failure
 * report the call site traps on with the kind-6 record. Anything else throws
 * a `TypeError` naming `module.field`, validation on the JavaScript side of
 * the boundary. A rich PARAMETER arrives as a fresh copy (a `Uint8Array`, a
 * typed array, a decoded object tree — values the host may retain), not a
 * view: the convenience layer pays the copy so no host can hold a detached
 * buffer past a memory growth; a borrow-view host that minds the copy's cost
 * implements the raw law directly instead (the `imports` option stays the
 * escape hatch).
 *
 * The alloc/free ownership law is unchanged — see wasm/abiwrappers.ts. The
 * wrapper allocates through the module's own `rho_abi_alloc` (a module whose
 * externs carry rich values exports it) and the module releases the result
 * like anything else; a parameter stays module-owned and untouched.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { readRhoAbi, type RhoAbiValueType } from "./abi.js";

/**
 * The largest request `rho_abi_alloc` can carry: its `len` parameter is a
 * wasm i32, so anything past 2^31-1 cannot be spelled. The generated glue
 * validates against the same bound (MAX_BYTES in the CLI's glue generator).
 */
/** The shared byte-view phrase (the runtime walk's BYTE_VIEW_EXPECTED — this file stays inside the compiler, so the words carry, not the import). */
const BYTE_VIEW_PHRASE = "a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)";
/** The live-view phrase (the runtime walk's BYTE_VIEW_LIVE twin). */
const BYTE_VIEW_LIVE_PHRASE = "a live byte view (one over a detached ArrayBuffer is refused)";

/**
 * The byte-view law (declaration polish): the unsigned 8-bit views and a
 * DataView cross as a Bytes/Array[byte] shape at every crossing — this
 * layer's parameters, results and composite fields included. Returns the
 * view's bytes as one Uint8Array, or undefined for a refused shape (the
 * bare ArrayBuffer, a wrong element type). A view over a DETACHED buffer
 * answers `{ detached: true }`: the probe reads `buffer.byteLength` (never
 * throws) and the buffer's own slice answers the rest — the runtime walk's
 * probe twin.
 */
function boundaryViewBytes(v: unknown): { bytes: Uint8Array; detached: boolean } | undefined {
  if (!(v instanceof Uint8Array || v instanceof Uint8ClampedArray || v instanceof DataView)) {
    return undefined;
  }
  let detached = false;
  if (v.buffer.byteLength === 0) {
    try {
      v.buffer.slice(0, 0);
    } catch {
      detached = true;
    }
  }
  const bytes =
    v instanceof DataView
      ? detached
        ? new Uint8Array(0)
        : new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
      : detached
        ? new Uint8Array(0)
        : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return { bytes, detached };
}

const MAX_ALLOC = 2147483647;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

/** The `rho_abi` kind codes the allocator's `kind` parameter takes here. */
const KIND_STRING = 1;
const KIND_BYTES = 2;
const KIND_ARRAY_BYTE = 3;

/** One result wrapper refused the value: the TypeError naming the import. */
function resultTypeError(key: string, want: string): TypeError {
  return new TypeError(`${key}: the result must be ${want} (or null to report allocation failure)`);
}

/**
 * Typed extern imports for a compiled rho module.
 *
 * `typed` is keyed like the raw `imports` option — by the import's namespace,
 * then its field — but the field lookup follows the CLI's `--extern` mapping
 * law: the exact wasm field name first (an extern declared in an imported
 * file carries the `file.name` qualification there), then the plain name
 * after the field's last `.`, so a host names `env.scale` whether the
 * declaration lived in the root file or an imported one. Only entries the
 * module's `rho_abi` section declares are wrapped; the rest of the table is
 * ignored, and a declared extern nothing covers stays unbound for the
 * engine's missing-import error to name.
 *
 * Returns the import object holding the wrappers (merge it UNDER a raw
 * `imports` object — the raw form wins a (namespace, field) collision — and
 * beside the WASI shims), the `attach` hook that hands the wrappers their
 * instance (call it once the instance exists, before any module code can
 * run), and `optionalBindings` — the covered OPTIONAL externs' table slots
 * and wrappers, which the host writes into the module's exported
 * `rho_optional` table after instantiation (`instantiateRho` does this
 * automatically; a hand-rolled host reads the rows and sets them).
 */
export function typedExternImports(
  wasm: Uint8Array,
  typed: WebAssembly.Imports,
): {
  imports: WebAssembly.Imports;
  attach: (instance: WebAssembly.Instance) => void;
  covered: string[];
  /** One covered OPTIONAL extern per row: the table slot and its wrapper. */
  optionalBindings: { module: string; name: string; slot: number; wrapper: (...args: unknown[]) => unknown }[];
} {
  const abi = readRhoAbi(wasm);
  const declared = abi?.imports ?? [];
  let instance: WebAssembly.Instance | undefined;

  /** The module's exported memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new TypeError("the module exports no memory — a rich extern value cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The module's `rho_abi_alloc`, or the TypeError a rich result needs named. */
  const alloc = (len: number, kind: number): number => {
    const fn = instance?.exports["rho_abi_alloc"];
    if (typeof fn !== "function") {
      throw new TypeError(
        "the module exports no rho_abi_alloc — a rich extern result cannot be allocated",
      );
    }
    return (fn as (len: number, kind: number) => number)(len, kind);
  };

  /**
   * The host object table (item 80): one entry per crossing-in, the count
   * mirroring the module-side references exactly — one keep per
   * materialization (a handle RESULT the host answers), one release per
   * module-side drop (the `rho.js_release` import this layer provides when
   * any declared signature carries the kind). The id space is this
   * wrapper's own (a monotonic counter): a stale id can never alias a
   * fresh row.
   */
  const handleTable = new Map<number, { obj: unknown; count: number }>();
  let nextHandleId = 1;
  const ALLOC_OBJ_KIND = 20; // the handle object's size (header 16 + ns 4 + id 4)

  /**
   * Materialize the module-side handle for one JS object: the table keeps
   * one reference per crossing, the object carries the namespace rank at
   * +12 and the id at +16 (the record's own numbers), the pointer returns.
   */
  const makeHandle = (value: Extract<RhoAbiValueType, { kind: "extern-handle" }>, obj: unknown, key: string): number => {
    const fn = instance?.exports["rho_abi_alloc_obj"];
    if (typeof fn !== "function") {
      throw new TypeError(`${key}: the module exports no rho_abi_alloc_obj — a handle result cannot materialize`);
    }
    if (obj === null || obj === undefined || (typeof obj !== "object" && typeof obj !== "function")) {
      throw resultTypeError(key, `a ${value.name} host object (an opaque ${value.ns} handle)`);
    }
    let id = 0;
    for (const [k, row] of handleTable) {
      if (row.obj === obj) {
        id = k;
        break;
      }
    }
    if (id === 0) {
      id = nextHandleId++;
      handleTable.set(id, { obj, count: 0 });
    }
    handleTable.get(id)!.count += 1;
    const ptr = (fn as (size: number, tag: number) => number)(ALLOC_OBJ_KIND, value.tag);
    const { view } = views();
    view.setUint32(ptr + 12, value.nsIndex, true);
    view.setInt32(ptr + 16, id, true);
    return ptr;
  };

  /** Resolve one handle pointer to its host object (the table's row). */
  const readHandle = (value: Extract<RhoAbiValueType, { kind: "extern-handle" }>, ptr: number): unknown => {
    const { view } = views();
    const id = view.getInt32(ptr + 16, true);
    const row = handleTable.get(id);
    if (row === undefined) {
      throw new TypeError(`the module handed back an unknown ${value.name} handle (id ${id}) — the host table has no such entry`);
    }
    return row.obj;
  };

  /** The typed scalar-array kinds' exact JS class, or null for bool. */
  const ARRAY_CLASSES: Record<string, any> = {
    "array-i32": Int32Array,
    "array-i64": BigInt64Array,
    "array-f32": Float32Array,
    "array-f64": Float64Array,
    "array-bool": null,
    "array-char": Uint32Array,
  };

  /**
   * Decode one borrowed parameter into the natural JS value — recursively
   * for the composite kinds, every leaf a fresh COPY (the convenience law:
   * the host may retain the whole tree; nothing aliases module memory).
   * `ptr` is the parameter's heap object pointer; scalars arrive inline from
   * the wasm call and never reach this walk.
   */
  const decodeParam = (value: RhoAbiValueType, ptr: number): unknown => {
    const { view, bytes } = views();
    if (value.kind === "extern-handle") {
      // The id word resolves through the table — the object the host
      // passed in answers identity (the same object out).
      return readHandle(value, ptr);
    }
    if (value.kind === "string") {
      const len = view.getUint32(ptr + 12, true);
      return decoder.decode(bytes.subarray(ptr + 24, ptr + 24 + len));
    }
    if (value.kind === "bytes" || value.kind === "array-byte") {
      // A COPY, per the module header: the host may retain what it receives.
      const len = view.getUint32(ptr + 12, true);
      const data = view.getUint32(ptr + 20, true);
      return bytes.slice(data, data + len);
    }
    if (value.kind === "array-packed") {
      // The packed-element array: len elements at the element's packed byte
      // stride (the descriptor's `size`), the region one contiguous
      // field-by-field encoding — one copy out, the host owns it.
      const len = view.getUint32(ptr + 12, true);
      const data = view.getUint32(ptr + 20, true);
      return bytes.slice(data, data + len * value.size);
    }
    if (value.kind.startsWith("array-")) {
      const len = view.getUint32(ptr + 12, true);
      const data = view.getUint32(ptr + 20, true);
      const ctor = ARRAY_CLASSES[value.kind];
      if (ctor === null) {
        // Array[bool]: word slots of 0/1, no JS typed array — a plain copy.
        const out = new Array<boolean>(len);
        for (let j = 0; j < len; j++) out[j] = view.getUint32(data + 4 * j, true) !== 0;
        return out;
      }
      // A fresh typed array the host owns: the COPY half of the
      // view-or-copy law the generated glue's views live beside.
      return new ctor(bytes.buffer, data, len).slice();
    }
    if (value.kind === "struct") {
      const out: Record<string, unknown> = {};
      for (const field of value.fields) {
        out[field.name] = decodeSlot(field.value, ptr, field.offset);
      }
      return out;
    }
    if (value.kind === "enum") {
      const variantIndex = view.getUint32(ptr + 8, true) >>> 16;
      const variant = value.variants[variantIndex];
      if (variant === undefined) {
        throw new TypeError(`rho enum ${value.name}: variant tag ${variantIndex} is outside the declared set`);
      }
      if (variant.payloads.length === 0) return variant.name;
      const out: Record<string, unknown> = { tag: variant.name };
      variant.payloads.forEach((payload, j) => {
        out[`f${j}`] = decodeSlot(payload.value, ptr, payload.offset);
      });
      return out;
    }
    if (value.kind === "option") {
      const none = (view.getUint32(ptr + 8, true) >>> 16) !== 0;
      return none ? null : decodeSlot(value.inner, ptr, value.offset);
    }
    // A nested Result never crosses (the boundary refuses the shape); only a
    // hand-built section could carry one, and it is refused, not misread.
    throw new TypeError("rho Result crosses only as an export's result or parameter");
  };

  /** Read one slot (an absolute value cell) of a borrowed composite. */
  const decodeSlot = (value: RhoAbiValueType, base: number, off: number): unknown => {
    const { view } = views();
    if (value.kind === "scalar") {
      switch (value.name) {
        case "i32":
          return view.getInt32(base + off, true);
        case "i64":
          return view.getBigInt64(base + off, true);
        case "f32":
          return view.getFloat32(base + off, true);
        case "f64":
          return view.getFloat64(base + off, true);
        case "byte":
          return view.getUint8(base + off);
        case "bool":
          return view.getUint32(base + off, true) !== 0;
        default:
          return view.getUint32(base + off, true); // char: the code point
      }
    }
    // Every other kind rides the cell's pointer into the object walk.
    return decodeParam(value, view.getUint32(base + off, true));
  };

  /** Marshal one rich result into the pointer the module receives. */
  const result = (value: RhoAbiValueType, key: string, ret: unknown): number => {
    if (ret === null || ret === undefined) return 0;
    if (value.kind === "extern-handle") {
      return makeHandle(value, ret, key);
    }
    if (value.kind === "string") {
      if (typeof ret !== "string") throw resultTypeError(key, "a string");
      const encoded = encoder.encode(ret);
      if (encoded.length > MAX_ALLOC) throw resultTypeError(key, `a string of at most ${MAX_ALLOC} bytes`);
      const ptr = alloc(encoded.length, KIND_STRING);
      const { bytes } = views();
      bytes.set(encoded, ptr + 24);
      return ptr;
    }
    const seen = boundaryViewBytes(ret);
    if (seen === undefined) throw resultTypeError(key, BYTE_VIEW_PHRASE);
    if (seen.detached) throw resultTypeError(key, BYTE_VIEW_LIVE_PHRASE);
    if (seen.bytes.length > MAX_ALLOC) {
      throw resultTypeError(key, `${BYTE_VIEW_PHRASE} of at most ${MAX_ALLOC} bytes`);
    }
    const kind = value.kind === "bytes" ? KIND_BYTES : KIND_ARRAY_BYTE;
    const ptr = alloc(seen.bytes.length, kind);
    const { view, bytes } = views();
    bytes.set(seen.bytes, view.getUint32(ptr + 20, true));
    return ptr;
  };

  /** The module's `rho_abi_alloc_obj` (the composite shells a throws result builds), or the TypeError one needs named. */
  const allocObj = (size: number, tag: number): number => {
    const fn = instance?.exports["rho_abi_alloc_obj"];
    if (typeof fn !== "function") {
      throw new TypeError("the module exports no rho_abi_alloc_obj — a throws extern's Result cannot be built");
    }
    return (fn as (size: number, tag: number) => number)(size, tag);
  };

  /** Allocate one boundary string object and fill it (the allocator's kind-1 shape). */
  const storeStringObj = (text: string): number => {
    const encoded = encoder.encode(text);
    const ptr = alloc(encoded.length, KIND_STRING);
    views().bytes.set(encoded, ptr + 24);
    return ptr;
  };

  /** One word of a composite being built, read fresh per write (a growth detaches the old buffer). */
  const setU32 = (addr: number, v: number): void => views().view.setUint32(addr, v, true);

  /**
   * Build one slot of a `throws` extern's auto Result: the Ok arm is the
   * extern result set's flat kinds (a scalar inline; a string or a buffer
   * object allocated first, the pointer written into the cell).
   */
  const storeResultSlot = (obj: number, off: number, value: RhoAbiValueType, ret: unknown, key: string): void => {
    if (value.kind === "scalar") {
      const { view } = views();
      switch (value.name) {
        case "i32":
          view.setInt32(obj + off, ret as number, true);
          return;
        case "i64":
          view.setBigInt64(obj + off, typeof ret === "bigint" ? ret : BigInt(ret as number), true);
          return;
        case "f32":
          view.setFloat32(obj + off, ret as number, true);
          return;
        case "f64":
          view.setFloat64(obj + off, ret as number, true);
          return;
        case "byte":
          view.setUint8(obj + off, ret as number);
          return;
        case "bool":
          view.setUint32(obj + off, ret ? 1 : 0, true);
          return;
        default:
          view.setUint32(obj + off, ret as number, true); // char: the code point
          return;
      }
    }
    if (value.kind === "string") {
      if (typeof ret !== "string") throw resultTypeError(key, "a string");
      setU32(obj + off, storeStringObj(ret));
      return;
    }
    // bytes / array-byte: the buffer object, the payload behind its data pointer.
    const seen = boundaryViewBytes(ret);
    if (seen === undefined) throw resultTypeError(key, BYTE_VIEW_PHRASE);
    if (seen.detached) throw resultTypeError(key, BYTE_VIEW_LIVE_PHRASE);
    const kind = value.kind === "bytes" ? KIND_BYTES : KIND_ARRAY_BYTE;
    const ptr = alloc(seen.bytes.length, kind);
    const v = views();
    v.bytes.set(seen.bytes, v.view.getUint32(ptr + 20, true));
    setU32(obj + off, ptr);
  };

  /**
   * Build a `throws` extern's auto `Result[T, JsError]` from the host's
   * answer: a plain value builds the Ok arm; a THROWN error builds the Err
   * arm — `JsError { name, message }` carrying the exception's constructor
   * name and message text, the two facts the rho side matches on without
   * parsing anything. `null`/`undefined` keeps the pre-existing law: 0, the
   * allocation-failure report the call site traps on. The Err arm is the
   * section's own JsError shape (the record's err edge spells the struct
   * shell's size, tag and field offsets), so a hand-built section saying
   * anything else is refused, not misread.
   */
  const resultResult = (value: Extract<RhoAbiValueType, { kind: "result" }>, key: string, ret: unknown): number => {
    if (ret === null || ret === undefined) return 0;
    if (value.err.kind !== "struct" || value.err.fields.length !== 2) {
      throw new TypeError(`${key}: the throws wrap's Err arm must spell the JsError struct (name, message)`);
    }
    const jsErr = value.err as Extract<RhoAbiValueType, { kind: "struct" }>;
    const nameField = jsErr.fields[0]!;
    const messageField = jsErr.fields[1]!;
    // Every write re-reads the memory views: each allocation below (the
    // shells, the strings) may grow the memory and detach the old buffer,
    // the same refresh-per-allocation law the boundary walk lives by.
    const setU32 = (addr: number, v: number): void => views().view.setUint32(addr, v, true);
    const buildErrArm = (name: string, message: string): number => {
      const obj = allocObj(value.size, value.tag);
      setU32(obj + 8, value.tag | (1 << 16));
      const jsShell = allocObj(jsErr.size, jsErr.tag);
      setU32(obj + value.errOffset, jsShell);
      setU32(jsShell + nameField.offset, storeStringObj(name));
      setU32(jsShell + messageField.offset, storeStringObj(message));
      return obj;
    };
    // The Err arm's payload: an Error carries its constructor name and
    // message text; anything else a host throws spells "Error" and the
    // thrown thing's string, the same words a generated glue answers.
    if (ret instanceof Error) return buildErrArm(ret.name, ret.message);
    // The Ok arm: the host's plain answer, one of the extern result set's
    // flat kinds (a scalar, a string, a buffer).
    if (
      typeof ret === "string" ||
      typeof ret === "number" ||
      typeof ret === "boolean" ||
      typeof ret === "bigint" ||
      (ret instanceof Uint8Array || ret instanceof Uint8ClampedArray || ret instanceof DataView)
    ) {
      const obj = allocObj(value.size, value.tag);
      setU32(obj + 8, value.tag);
      storeResultSlot(obj, value.okOffset, value.ok, ret, key);
      return obj;
    }
    return buildErrArm("Error", String(ret));

  };

  /**
   * The invoke-area machinery the fn-kind parameters live by (the closures
   * -out crossing): one callable per crossing, built over the module's own
   * `rho_invoke` / `rho_js_release` / `rho_abi_alloc` exports and the fn
   * record's packed layout. The callable writes every argument at its
   * recorded offset (rich arguments stored through the module's allocator
   * — a fresh owned object per call, the module releases it), enters
   * `rho_invoke` with the registration pair the import handed over, and
   * decodes the answer at the recorded result offset (freeing the
   * module-owned object it read — the copy half of the convenience law).
   * It carries `release()` (drops the registration; answers the table's
   * remaining entries) and rides a FinalizationRegistry as the fallback.
   */
  const fnRegistry = new FinalizationRegistry((env: number) => {
    try {
      const rel = instance?.exports["rho_js_release"];
      if (typeof rel === "function") (rel as (env: number) => number)(env);
    } catch {}
  });
  const scalarInvokeWrite = (
    dv: DataView,
    at: number,
    scalar: string | undefined,
    v: unknown,
    key: string,
  ): void => {
    const int = (lo: number, hi: number, expected: string): number => {
      if (typeof v !== "number" || !Number.isInteger(v) || (v as number) < lo || (v as number) > hi) {
        throw new TypeError(`${key}: the argument must be ${expected}`);
      }
      return v as number;
    };
    switch (scalar) {
      case "i32":
        dv.setInt32(at, int(-2147483648, 2147483647, "an i32"), true);
        return;
      case "i64":
      case "u64": {
        if (typeof v !== "bigint" && typeof v !== "number") throw new TypeError(`${key}: the argument must be an i64/u64 (bigint, or a safe integer number)`);
        const big = BigInt(v as bigint | number);
        if (scalar === "u64") dv.setBigUint64(at, BigInt.asUintN(64, big), true);
        else dv.setBigInt64(at, big, true);
        return;
      }
      case "f32":
        if (typeof v !== "number") throw new TypeError(`${key}: the argument must be a number`);
        dv.setFloat32(at, v, true);
        return;
      case "f64":
        if (typeof v !== "number") throw new TypeError(`${key}: the argument must be a number`);
        dv.setFloat64(at, v, true);
        return;
      case "bool":
        if (typeof v !== "boolean") throw new TypeError(`${key}: the argument must be a boolean`);
        dv.setInt32(at, v ? 1 : 0, true);
        return;
      case "byte":
        dv.setInt32(at, int(0, 255, "a byte (integer in [0, 255])"), true);
        return;
      case "u32":
        dv.setUint32(at, int(0, 4294967295, "a u32 (integer in [0, 4294967295])"), true);
        return;
      case "u16":
        dv.setUint32(at, int(0, 65535, "a u16 (integer in [0, 65535])"), true);
        return;
      case "i8":
        dv.setInt32(at, int(-128, 127, "an i8 (integer in [-128, 127])"), true);
        return;
      case "i16":
        dv.setInt32(at, int(-32768, 32767, "an i16 (integer in [-32768, 32767])"), true);
        return;
      case "char":
        dv.setUint32(at, int(0, 1114111, "a char (a Unicode scalar value)"), true);
        return;
      default:
        throw new TypeError(`${key}: the argument's scalar '${scalar}' is outside the invoke set`);
    }
  };
  const makeInvokeCallable = (
    slot: number,
    env: number,
    value: Extract<RhoAbiValueType, { kind: "fn" }>,
    key: string,
  ): ((...args: unknown[]) => unknown) & { release(): number } => {
    const invoke = instance?.exports["rho_invoke"];
    if (typeof invoke !== "function") {
      throw new TypeError(`${key}: the module exports no rho_invoke — an fn parameter cannot cross`);
    }
    const free = instance?.exports["rho_abi_free"];
    const alloc = (len: number, kind: number): number => {
      const fn = instance?.exports["rho_abi_alloc"];
      if (typeof fn !== "function") throw new TypeError(`${key}: the module exports no rho_abi_alloc — a rich argument cannot be stored`);
      return (fn as (len: number, kind: number) => number)(len, kind);
    };
    const call = (...args: unknown[]): unknown => {
      const { view } = views();
      value.slots.forEach((slotRow, i) => {
        const at = value.area + slotRow.offset;
        const v = args[i];
        if (slotRow.value.kind === "string") {
          if (typeof v !== "string") throw new TypeError(`${key}: argument ${i} must be a string`);
          const encoded = encoder.encode(v);
          const ptr = alloc(encoded.length, KIND_STRING);
          const { bytes } = views();
          bytes.set(encoded, ptr + 24);
          view.setUint32(at, ptr, true);
          return;
        }
        if (slotRow.value.kind === "bytes" || slotRow.value.kind === "array-byte") {
          const seen = boundaryViewBytes(v);
          if (seen === undefined) {
            throw new TypeError(`${key}: argument ${i} must be ${BYTE_VIEW_PHRASE}`);
          }
          if (seen.detached) {
            throw new TypeError(`${key}: argument ${i} must be ${BYTE_VIEW_LIVE_PHRASE}`);
          }
          const ptr = alloc(seen.bytes.length, slotRow.value.kind === "bytes" ? KIND_BYTES : KIND_ARRAY_BYTE);
          const { view: fresh } = views();
          fresh.setUint32(ptr + 12, seen.bytes.length, true);
          const data = fresh.getUint32(ptr + 20, true);
          new Uint8Array(fresh.buffer).set(seen.bytes, data);
          view.setUint32(at, ptr, true);
          return;
        }
        if (slotRow.value.kind !== "scalar") {
          throw new TypeError(`${key}: argument ${i} carries kind ${slotRow.value.kind}, outside the invoke set`);
        }
        scalarInvokeWrite(view, at, slotRow.value.name, v, `${key}: argument ${i}`);
      });
      (invoke as (slot: number, env: number) => number)(slot, env);
      if (value.result === undefined) return undefined;
      const at = value.area + (value.resultOffset ?? 0);
      const result = value.result;
      if (result.kind === "string") {
        const ptr = view.getUint32(at, true);
        const len = view.getUint32(ptr + 12, true);
        const text = decoder.decode(new Uint8Array(view.buffer, ptr + 24, len));
        if (typeof free === "function") (free as (ptr: number) => void)(ptr);
        return text;
      }
      if (result.kind === "bytes" || result.kind === "array-byte") {
        const ptr = view.getUint32(at, true);
        const len = view.getUint32(ptr + 12, true);
        const data = view.getUint32(ptr + 20, true);
        const copy = new Uint8Array(view.buffer, data, len).slice();
        if (typeof free === "function") (free as (ptr: number) => void)(ptr);
        return copy;
      }
      if (result.kind === "scalar") {
        switch (result.name) {
          case "i64":
            return view.getBigInt64(at, true);
          case "u64":
            return view.getBigUint64(at, true);
          case "f32":
            return view.getFloat32(at, true);
          case "f64":
            return view.getFloat64(at, true);
          case "bool":
            return view.getInt32(at, true) !== 0;
          case "u32":
          case "u16":
          case "byte":
          case "char":
            return view.getUint32(at, true);
          default:
            return view.getInt32(at, true);
        }
      }
      throw new TypeError(`${key}: the result carries kind ${result.kind}, outside the invoke set`);
    };
    const cb = call as ((...args: unknown[]) => unknown) & { release(): number };
    cb.release = (): number => {
      fnRegistry.unregister(cb);
      const rel = instance?.exports["rho_js_release"];
      if (typeof rel !== "function") throw new TypeError(`${key}: the module exports no rho_js_release — the callable cannot be released`);
      return (rel as (env: number) => number)(env);
    };
    fnRegistry.register(cb, env, cb);
    return cb;

  };

  const imports: WebAssembly.Imports = {};
  const covered: string[] = [];
  /** One covered OPTIONAL extern: the table slot and its wrapper. */
  const optionalBindings: { module: string; name: string; slot: number; wrapper: (...args: unknown[]) => unknown }[] = [];
  for (const imp of declared) {
    const group = typed[imp.module] as Record<string, unknown> | undefined;
    if (group === undefined) continue;
    const provided =
      typeof group[imp.name] === "function"
        ? group[imp.name]
        : imp.name.includes(".")
          ? typeof group[imp.name.slice(imp.name.lastIndexOf(".") + 1)] === "function"
            ? group[imp.name.slice(imp.name.lastIndexOf(".") + 1)]
            : undefined
          : undefined;
    if (typeof provided !== "function") continue;
    const key = `${imp.module}.${imp.name}`;
    const fn = provided as (...args: unknown[]) => unknown;
    // The RAW argument indexes: an fn-typed parameter rides TWO i32 words
    // (the boundary thunk's table slot, then the closure object pointer),
    // every other parameter one.
    const rawIndexOf: number[] = [];
    let rawCount = 0;
    for (const p of imp.params) {
      rawIndexOf.push(rawCount);
      rawCount += p.kind === "fn" ? 2 : 1;
    }
    const wrapper = (...raw: unknown[]): unknown => {
      if (instance === undefined) {
        throw new Error(`extern ${key} ran before its instance was attached`);
      }
      const args = imp.params.map((p, i) => {
        const at = rawIndexOf[i] ?? i;
        if (p.kind === "fn") return makeInvokeCallable(raw[at] as number, raw[at + 1] as number, p, key);
        if (p.kind !== "scalar") return decodeParam(p, raw[at] as number);
        if (p.name === "bool") return (raw[at] as number) !== 0;
        return raw[at];
      });
      const res = imp.result;
      if (res === undefined) {
        fn(...args);
        return undefined;
      }
      // A `throws` row's auto Result: the catch law the generated glue
      // lives by — a thrown error builds the Err arm (JsError name and
      // message), a plain answer the Ok arm, null the allocation-failure 0.
      if (res.kind === "result") {
        let value: unknown;
        try {
          value = fn(...args);
        } catch (e) {
          return resultResult(res, key, e);
        }
        return resultResult(res, key, value);
      }
      const ret = fn(...args);
      if (res.kind === "scalar") {
        if (res.name === "bool") {
          if (typeof ret !== "boolean") {
            throw new TypeError(`${key}: the result must be a boolean`);
          }
          return ret ? 1 : 0;
        }
        return ret;
      }
      return result(res, key, ret);
    };
    if (imp.optional !== undefined) {
      // An optional extern contributes NO wasm import: the wrapper joins the
      // module's exported `rho_optional` table at the row's slot (the host —
      // or `instantiateRho`, which wires this automatically — writes it after
      // instantiation). The table not being covered leaves the slot null,
      // which is exactly what optional means.
      optionalBindings.push({ module: imp.module, name: imp.name, slot: imp.optional.slot, wrapper });
    } else {
      imports[imp.module] ??= {};
      (imports[imp.module] as Record<string, (...args: unknown[]) => unknown>)[imp.name] = wrapper;
    }
    covered.push(key);
  }
  // The release import joins the returned object when any declared
  // signature carries a handle: the module's drop walk answers it with the
  // dying handle's id, the entry's count decrements, at zero the row
  // drops (the host's strong reference goes with it). The answer is the
  // table's live entries; an unknown id answers the count unchanged (the
  // release is idempotent, exactly like the closure door's).
  const carriesHandles = declared.some(
    (imp) => imp.params.some((p) => p.kind === "extern-handle") || imp.result?.kind === "extern-handle",
  );
  if (carriesHandles) {
    imports.rho = imports.rho ?? {};
    (imports.rho as Record<string, (...args: unknown[]) => unknown>).js_release = (raw: unknown) => {
      const id = raw as number;
      const row = handleTable.get(id);
      if (row === undefined) return handleTable.size;
      row.count -= 1;
      if (row.count <= 0) handleTable.delete(id);
      return handleTable.size;
    };
  }
  if (covered.length === 0) {
    return { imports: carriesHandles ? imports : {}, attach: () => {}, covered, optionalBindings: [] };
  }
  return {
    imports,
    attach(next: WebAssembly.Instance): void {
      instance = next;
    },
    covered,
    optionalBindings,
  };
}
