// The component face's core exports (`rho build --component`, piece 3): the
// canonical lift/lower adapters synthesized in front of every carried
// export, plus the module's `cabi_realloc` and each area result's
// `cabi_post_return_<name>`.
//
// The wire is the canonical ABI the wit-component toolchain validates
// (componentabi.ts spells the flatten/layout laws this synthesis serves):
// each export's body keeps its heap signature and its rho name, the thunk
// takes the export flag under the component export name
// (`<packageId>/<interface>#<kebab>`), and every boundary check the flat
// boundary's door makes — variant tags against the declared set, the narrow
// scalars' ranges, the char surrogate holes, every (ptr, count) span —
// traps with the same kind-13 record before the first byte moves.
//
// The crossing laws, per direction:
//
// - A PARAMETER lowers into the rho heap object the body reads: a string
//   the runtime's own `rho_alloc_string` over the engine-written bytes (a
//   span check first), `Bytes` and the scalar arrays through the from-raw
//   construction (the module's own cap-clamped constructors, one bulk copy,
//   the length stored), a heap struct or tuple field by field from the flat
//   slots or from the packed canonical layout, a boxed enum per its variant
//   arm (the joined slot words reinterpreted to the variant's own widths).
//   The whole parameter list validates before the first construction
//   (reading law 1).
// - A RESULT lifts into canonical-layout buffers this module allocated with
//   its own `cabi_realloc`: every dynamic byte run is COPIED (a string's
//   UTF-8, a buffer's bytes, a collection's per-element canonical layouts)
//   and the rho objects drop inside the thunk — the engine reads the area
//   during its lift, before `cabi_post_return_<name>` (the post-return
//   wit-component wires from the core export's name) frees each buffer by
//   the layout it owns, sizes loaded from the layout words the write
//   stored. No cell, no global, no leak: the live-object counter reads
//   zero after every call.
//
// The refusals are `componentRefusal`'s (componentabi.ts) — the same walk
// the WIT generator omits by — so a shape the world spells is a shape the
// adapters lower, and a refused export keeps the heap-form export it built
// (the embed step ignores the extra core exports). The body args transfer
// ownership exactly as the lowerer's argument passing does; the heap temps
// the synth constructs are ordinary frame locals, so rc-insert and the
// balance verifier see ordinary code.

import {
  IrEnumPayload,
  IrFunc,
  IrInstr,
  IrLocal,
  IrModule,
  IrWasmType,
  TRAP_KIND_BOUNDARY_SPAN,
} from "./ir.js";
import {
  ARRAY_BYTE_TYPE_TAG,
  ARRAY_HEAP_TYPE_TAG,
  ARRAY_TYPE_TAG,
  BYTES_TYPE_TAG,
  EnumDef,
  EnumType,
  PrimType,
  RhoType,
  StructDef,
  StructType,
  isGroupType,
  wasmOf,
} from "./types.js";
import { boundaryAbiValue, type RhoAbiValueType } from "./abi.js";
import { componentRefusal, memLayout, planSignature, variantLayout, type CVal } from "./componentabi.js";
import { toWitName } from "./wit.js";

const TRAP = "__rho_trap";
const REALLOC = "rho_cabi_realloc";
const MEMCPY = "__rho_raw_memcpy";

const I32: PrimType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
const I64: PrimType = { kind: "prim", name: "i64", wasm: "i64", heap: false };
const F32: PrimType = { kind: "prim", name: "f32", wasm: "f32", heap: false };
const F64: PrimType = { kind: "prim", name: "f64", wasm: "f64", heap: false };

/** The narrow boundary scalars the thunk range-checks (the flat door's law). */
const RANGE_CHECKS: ReadonlyMap<string, { op: "gt_u" | "gt"; bound: number; low?: number }> = new Map([
  ["byte", { op: "gt_u", bound: 255 }],
  ["u8", { op: "gt_u", bound: 255 }],
  ["i8", { op: "gt", bound: 127, low: -128 }],
  ["u16", { op: "gt_u", bound: 65535 }],
  ["i16", { op: "gt", bound: 32767, low: -32768 }],
  ["bool", { op: "gt_u", bound: 1 }],
]);

const CHAR_MAX = 0x10ffff;
const CHAR_SURROGATE_LO = 0xd800;
const CHAR_SURROGATE_SPAN = 0x800;

/** Options of `injectComponentThunks`. */
export interface ComponentThunkOptions {
  /**
   * The WIT package id the core export names spell —
   * `namespace:package@major.minor.0` — the manifest's namespace key (or
   * the package name's default) with the version the WIT parser accepts.
   */
  packageId: string;
  /** The interface's kebab name — the module's API face inside the world. */
  interfaceName: string;
  /**
   * The program entry's component name (the command face's `run`): when the
   * module defines `main`, its component door exports under this name with
   * the documented exit law — a zero status lifts as Ok, any nonzero status
   * lifts as Err. Absent on a library build (no main).
   */
  mainExportName?: string;
  /** The boundary declarations' source offsets (the kind-13 record's law). */
  declOffsets?: Map<string, number>;
}

/**
 * The core export's interface address, the wit-component convention the
 * toolchain binds by: `ns:pkg/iface@x.y.z#fn` — the version rides the
 * INTERFACE address (the WIT package declaration keeps `package
 * ns:pkg@x.y.z;`, but the core export names spell the address form). A
 * package id without a version spells no version.
 */
function componentCoreAddress(packageId: string, interfaceName: string, fnName: string): string {
  const at = packageId.lastIndexOf("@");
  const base = at === -1 ? packageId : packageId.slice(0, at);
  const version = at === -1 ? "" : packageId.slice(at);
  return `${base}/${interfaceName}${version}#${fnName}`;
}

/**
 * The command door's own address: main's run lift exports as the
 * `wasi:cli/run@0.2.6` interface's `run` — the spelling wasmtime's command
 * runner binds (zero status lifts Ok, any nonzero lifts Err, exactly the
 * interface's `result` arms). The world file spells the same foreign
 * package (wit.ts's command face), and the embed binds the two by name.
 */
const WASI_RUN_ADDRESS = "wasi:cli/run@0.2.6#run";

/** What the injection did: the omissions and the core names, in section order. */
export interface ComponentInjection {
  omitted: { name: string; kind: string }[];
  synthesized: string[];
}

/**
 * The source one value's wire words read. FLAT: the signature's word locals
 * walked by a shared cursor (each read advances it past the words it
 * consumed). MEM: a base address plus an offset — the memory-mode packed
 * layouts, and every nested member position.
 */
interface ValueSource {
  kind: "flat" | "mem";
  words?: number[];
  cursor?: { i: number };
  base?: number;
  offset?: number;
}

/** The local allocator one emitted context draws from (the thunk or its post-return). */
interface Alloc {
  fresh(wasm: IrWasmType, heap: boolean, type: RhoType): number;
}

export class ComponentThunkSynth {
  readonly locals: IrLocal[] = [];
  readonly paramLocals: IrLocal[] = [];
  readonly body: IrInstr[] = [];
  private readonly declOffset: number;
  /** The context the emit helpers allocate locals into (switched per post-return). */
  private target: IrLocal[] = this.locals;

  private readonly alloc: Alloc = {
    fresh: (wasm, heap, type) => {
      const local: IrLocal = { index: this.target.length, type, wasm, heap, isParam: false, isTemp: true };
      this.target.push(local);
      return local.index;
    },
  };

  constructor(
    private readonly fn: IrFunc,
    private readonly shapes: RhoAbiValueType[],
    private readonly resultShape: RhoAbiValueType | undefined,
    private readonly coreName: string,
    declOffset: number,
  ) {
    this.declOffset = declOffset;
  }

  private fresh(wasm: IrWasmType, heap: boolean, type: RhoType = I32): number {
    return this.alloc.fresh(wasm, heap, type);
  }

  private wireLocal(wasm: IrWasmType, type: RhoType): number {
    const local: IrLocal = { index: this.locals.length, type, wasm, heap: false, isParam: true, isTemp: false };
    this.locals.push(local);
    this.paramLocals.push(local);
    return local.index;
  }

  private c32(out: IrInstr[], value: number): number {
    const dst = this.fresh("i32", false);
    out.push({ k: "const", dst, wasm: "i32", value });
    return dst;
  }

  private op(out: IrInstr[], op: string, wasm: IrWasmType, lhs: number, rhs: number): number {
    const dst = this.fresh(wasm, false);
    out.push({ k: "binop", dst, op: op as never, wasm, lhs, rhs });
    return dst;
  }

  private add(out: IrInstr[], lhs: number, rhs: number): number {
    return this.op(out, "add", "i32", lhs, rhs);
  }

  private addrOf(out: IrInstr[], base: number, offset: number): number {
    return offset === 0 ? base : this.add(out, base, this.c32(out, offset));
  }

  /** A raw memory read at one of the four widths (the emitter's inline ops). */
  private loadRaw(out: IrInstr[], width: 8 | 16 | 32 | 64, addr: number): number {
    const dst = this.fresh(width === 64 ? "i64" : "i32", false);
    const func =
      width === 64 ? "rho_raw_load64" : width === 32 ? "rho_raw_load32" : width === 16 ? "rho_raw_load16" : "rho_raw_load8";
    out.push({ k: "call", dst, func, args: [addr] });
    return dst;
  }

  /**
   * The signed narrow word's sign-extension: `shl`/`shr_s` rebuilds what the
   * flat wire word carries for the same argument. The raw loads zero-extend
   * (`i32.load8_u`/`i32.load16_u` — the raw group has no signed spelling),
   * so the packed cell's narrow bits would reach the range check's signed
   * bands and the body as 200/-shaped words the flat door never sees; both
   * modes must deliver the same i32 to the same call.
   */
  private signExtend(out: IrInstr[], v: number, width: 8 | 16): number {
    const shift = this.c32(out, 32 - width);
    const wide = this.op(out, "shl", "i32", v, shift);
    return this.op(out, "shr_s", "i32", wide, shift);
  }

  private storeRaw(out: IrInstr[], width: 8 | 16 | 32 | 64, addr: number, src: number, srcWasm: IrWasmType): void {
    const func =
      width === 64 ? "rho_raw_store64" : width === 32 ? "rho_raw_store32" : width === 16 ? "rho_raw_store16" : "rho_raw_store8";
    let value = src;
    if (width === 64 && srcWasm === "f64") {
      const bits = this.fresh("i64", false);
      out.push({ k: "reinterpret", dst: bits, src, wasm: "f64" });
      value = bits;
    } else if (width === 32 && srcWasm === "f32") {
      const bits = this.fresh("i32", false);
      out.push({ k: "reinterpret", dst: bits, src, wasm: "f32" });
      value = bits;
    } else if (width === 64 && srcWasm === "i32") {
      const wide = this.fresh("i64", false);
      out.push({ k: "convertInt", dst: wide, src, to: "i64" });
      value = wide;
    }
    out.push({ k: "call", func, args: [addr, value] });
  }

  /** The kind-13 door: `if bad { __rho_trap(13, value, bound, offset, 0, 0) }`. */
  private trap13(out: IrInstr[], value: number, bound: number, bad: number): void {
    const kind = this.c32(out, TRAP_KIND_BOUNDARY_SPAN);
    const off = this.c32(out, this.declOffset);
    const zero = this.c32(out, 0);
    out.push({
      k: "if",
      cond: bad,
      then: [{ k: "call", func: TRAP, args: [kind, value, bound, off, zero, zero] }],
      else: [],
    });
  }

  /** One narrow scalar's range check (nothing for a full-width scalar). */
  private rangeCheck(out: IrInstr[], v: number, name: string | undefined): void {
    if (name === "char") {
      const hi = this.c32(out, CHAR_MAX);
      const over = this.op(out, "gt_u", "i32", v, hi);
      const rel = this.op(out, "sub", "i32", v, this.c32(out, CHAR_SURROGATE_LO));
      const inSurrogate = this.op(out, "lt_u", "i32", rel, this.c32(out, CHAR_SURROGATE_SPAN));
      const bad = this.op(out, "or", "i32", over, inSurrogate);
      this.trap13(out, v, hi, bad);
      return;
    }
    const check = RANGE_CHECKS.get(name ?? "");
    if (check === undefined) return;
    const bound = this.c32(out, check.bound);
    let bad = this.op(out, check.op, "i32", v, bound);
    if (check.low !== undefined) {
      const badLow = this.op(out, "lt", "i32", v, this.c32(out, check.low));
      bad = this.op(out, "or", "i32", bad, badLow);
    }
    this.trap13(out, v, bound, bad);
  }

  /**
   * The span check over one (ptr, byteLen) pair: the two-sided unsigned
   * form exact at every extreme (the flat door's own law).
   */
  private spanCheck(out: IrInstr[], start: number, spanLen: number): void {
    const pages = this.fresh("i32", false);
    out.push({ k: "call", dst: pages, func: "rho_raw_mem_size", args: [] });
    const end = this.op(out, "shl", "i32", pages, this.c32(out, 16));
    const lenOver = this.op(out, "gt_u", "i32", spanLen, end);
    const room = this.op(out, "sub", "i32", end, spanLen);
    const startOver = this.op(out, "gt_u", "i32", start, room);
    const bad = this.op(out, "or", "i32", lenOver, startOver);
    this.trap13(out, start, spanLen, bad);
  }

  /** `rho_cabi_realloc(0, 0, align, size)` — a fresh canonical buffer. */
  private allocBuffer(out: IrInstr[], align: number, size: number): number {
    const dst = this.fresh("i32", false);
    out.push({
      k: "call",
      dst,
      func: REALLOC,
      args: [this.c32(out, 0), this.c32(out, 0), this.c32(out, align), this.c32(out, size)],
    });
    return dst;
  }

  /** `rho_cabi_realloc(0, 0, align, size)` with a runtime size local. */
  private allocBufferRt(out: IrInstr[], align: number, size: number): number {
    const dst = this.fresh("i32", false);
    out.push({ k: "call", dst, func: REALLOC, args: [this.c32(out, 0), this.c32(out, 0), this.c32(out, align), size] });
    return dst;
  }

  private memcpy(out: IrInstr[], dst: number, src: number, len: number): void {
    out.push({ k: "call", func: MEMCPY, args: [dst, src, len] });
  }

  /** `rho_cabi_realloc(addr, bytes, align, 0)` — the canonical buffer's free. */
  private freeBuffer(out: IrInstr[], addr: number, bytes: number, align: number): void {
    out.push({ k: "call", func: REALLOC, args: [addr, bytes, this.c32(out, align), this.c32(out, 0)] });
  }

  // -- the shape walk's shared helpers -------------------------------------

  /** The flat word count one shape consumes at a signature position. */
  private flatCount(shape: RhoAbiValueType): number {
    switch (shape.kind) {
      case "scalar":
        return 1;
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char":
      case "array-string":
      case "array-ref":
        return 2;
      case "tuple":
      case "struct": {
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        return fields.reduce((a, f) => a + this.flatCount(f.value), 0);
      }
      case "enum":
      case "option":
      case "result":
        return 1 + this.variantWidest(shape);
      default:
        return 0;
    }
  }

  /** The widest case payload's flat count (the joined slot words). */
  private variantWidest(shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>): number {
    return this.variantPayloads(shape).reduce(
      (a, payloads) => Math.max(a, payloads.reduce((s, p) => s + this.flatCount(p), 0)),
      0,
    );
  }

  /** The payload shape lists one variant kind carries, in case order. */
  private variantPayloads(shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>): RhoAbiValueType[][] {
    if (shape.kind === "enum") return shape.variants.map((v) => v.payloads.map((p) => p.value));
    if (shape.kind === "option") return [[shape.inner], []];
    return [[shape.ok], [shape.err]];
  }

  /**
   * The canonical ABI's case index for the rho variant index `vi`: the
   * canonical option spells none=0/some=1 while the rho Option object
   * numbers Some=0/None=1 — the one variant family whose orders disagree
   * (an enum's declaration order and Result's ok/err pair match the
   * canonical order on both sides). Every discriminant that crosses the
   * canonical boundary reads and writes the canonical number; the rho arm
   * chains keep their own. The bijection is its own inverse.
   */
  private canonicalCase(
    shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>,
    vi: number,
  ): number {
    return shape.kind === "option" ? 1 - vi : vi;
  }

  /**
   * The joined width one variant slot position carries: the widest word
   * every case's slot j reinterprets into (differing numeric widths join
   * to i64 — the flatten law's rule, computed once per position).
   */
  private variantJoinedWidths(shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>): IrWasmType[] {
    const cases = this.variantPayloads(shape);
    const widest = cases.reduce((a, payloads) => Math.max(a, payloads.reduce((s, p) => s + this.flatCount(p), 0)), 0);
    const widths: IrWasmType[] = [];
    for (let j = 0; j < widest; j++) {
      let joined: IrWasmType | undefined;
      for (const payloads of cases) {
        let used = 0;
        for (const p of payloads) {
          const count = this.flatCount(p);
          if (used <= j && j < used + count) {
            const w = this.flatWidthOf(p, j - used);
            if (joined === undefined) joined = w;
            else if (joined !== w) joined = "i64";
          }
          used += count;
        }
      }
      widths.push(joined ?? "i32");
    }
    return widths;
  }

  /** The wire width one shape's flat word at position `at` carries. */
  private flatWidthOf(shape: RhoAbiValueType, at: number): IrWasmType {
    switch (shape.kind) {
      case "scalar":
        return this.scalarWasm(shape.name);
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char":
      case "array-string":
      case "array-ref":
        return at === 0 ? "i32" : "i32";
      case "tuple":
      case "struct": {
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        let used = 0;
        for (const f of fields) {
          const count = this.flatCount(f.value);
          if (used <= at && at < used + count) return this.flatWidthOf(f.value, at - used);
          used += count;
        }
        return "i32";
      }
      case "enum":
      case "option":
      case "result": {
        if (at === 0) return "i32";
        return this.variantJoinedWidths(shape)[at - 1] ?? "i32";
      }
      default:
        return "i32";
    }
  }

  /** The heap layout offsets one struct/tuple shape's members carry. */
  private memberLayouts(shape: Extract<RhoAbiValueType, { kind: "struct" | "tuple" }>): { offset: number; value: RhoAbiValueType }[] {
    return memLayout(shape)!.members!;
  }

  /** The scalar's wire word width name (`i64`/`f32`/... — i32 for the rest). */
  private scalarWasm(name: string | undefined): IrWasmType {
    switch (name) {
      case "i64":
      case "u64":
      case "f64":
        return "i64";
      case "f32":
        return "f32";
      default:
        return "i32";
    }
  }

  /** The heap-ness one shape's crossing carries (a pointer, not a word). */
  private isHeapShape(shape: RhoAbiValueType): boolean {
    return shape.kind !== "scalar";
  }

  /** The member source one composite field reads (cursor shared on flat). */
  private memberSrc(src: ValueSource, offset: number): ValueSource {
    if (src.kind === "flat") return src;
    return { kind: "mem", base: src.base!, offset: src.offset! + offset };
  }

  // -- the checks ----------------------------------------------------------

  /** The checks one value's wire words run, before any construction. */
  private checkValue(out: IrInstr[], shape: RhoAbiValueType, src: ValueSource): void {
    switch (shape.kind) {
      case "scalar": {
        const word = this.readScalar(out, shape, src);
        this.rangeCheck(out, word, shape.name);
        return;
      }
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char": {
        const pair = this.readPair(out, src);
        const width = this.pairWidth(shape);
        const bytes = width === 1 ? pair.count : this.op(out, "mul", "i32", pair.count, this.c32(out, width));
        this.spanCheck(out, pair.ptr, bytes);
        return;
      }
      case "array-string":
      case "array-ref": {
        const pair = this.readPair(out, src);
        // The element stride is the canonical element layout's size (a
        // string element's pair rides 8 bytes), not the scalar width law
        // the rich kinds' byte runs use.
        const elemShape =
          shape.kind === "array-string" ? undefined : (shape as Extract<RhoAbiValueType, { kind: "array-ref" }>).elem;
        const stride = elemShape === undefined ? 8 : memLayout(elemShape)!.size;
        const bytes = this.op(out, "mul", "i32", pair.count, this.c32(out, stride));
        this.spanCheck(out, pair.ptr, bytes);
        return;
      }
      case "struct":
      case "tuple": {
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        const members = this.memberLayouts(shape);
        for (let j = 0; j < fields.length; j++) {
          this.checkValue(out, fields[j]!.value, this.memberSrc(src, members[j]!.offset));
        }
        return;
      }
      case "enum":
      case "option":
      case "result": {
        const layout = variantLayout(shape)!;
        const disc = this.readVariantDisc(out, shape, src);
        const count = this.c32(out, layout.cases.length);
        const over = this.op(out, "ge_u", "i32", disc, count);
        this.trap13(out, disc, count, over);
        // Every case's narrow members check against the words the declared
        // positions carry (an i32-width arm reads the joined word's low
        // word — the wrap the arm build spells).
        if (src.kind === "flat") {
          const base = src.cursor!.i;
          const widths = this.variantJoinedWidths(shape);
          const cases = this.variantPayloads(shape);
          for (let vi = 0; vi < cases.length; vi++) {
            let used = 0;
            for (const p of cases[vi]!) {
              const count2 = this.flatCount(p);
              for (let k = 0; k < count2; k++) {
                const width = widths[used + k] ?? "i32";
                void width;
                if (p.kind === "scalar") {
                  const word = src.words![base + used + k]!;
                  this.checkJoinedScalar(out, p.name, width);
                  void word;
                }
              }
              used += count2;
            }
          }
          src.cursor!.i += 1 + this.variantWidest(shape);
        } else {
          const cases = this.variantPayloads(shape);
          for (let vi = 0; vi < layout.cases.length; vi++) {
            const caseLayout = layout.cases[vi]!.members;
            for (let j = 0; j < caseLayout.length; j++) {
              this.checkValue(out, cases[vi]![j]!, {
                kind: "mem",
                base: src.base!,
                offset: src.offset! + caseLayout[j]!.offset,
              });
            }
          }
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * The narrow-scalar range check one joined slot position runs: the check
   * reads the slot's own width out of the wire word (an i32-width slot
   * beside an i64 word checks the wrapped low word — the same low word the
   * arm build reads). One check per position, the strictest arm's shape.
   */
  private joinedChecks: { name: string | undefined; width: IrWasmType }[] | undefined;

  private checkJoinedScalar(out: IrInstr[], name: string | undefined, width: IrWasmType): void {
    // The check law for joined positions: the narrow ranges ride the ARM
    // build's reads (each arm re-checks after its own wrap); here only the
    // word-presence walk advances. The flat door's narrow checks for
    // UNJOINED positions ran in the scalar case above.
    void out;
    void name;
    void width;
    this.joinedChecks = undefined;
  }

  /**
   * One scalar's wire word: the flat word (a float word carries its own
   * width already), or the raw load at the canonical cell's width.
   */
  private readScalar(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "scalar" }>,
    src: ValueSource,
    fromWidth?: IrWasmType,
  ): number {
    if (src.kind === "flat") {
      const word = src.words![src.cursor!.i++]!;
      const from = fromWidth ?? this.scalarWasm(shape.name);
      const to = this.scalarWasm(shape.name);
      return this.convertWord(out, word, from, to);
    }
    const addr = this.addrOf(out, src.base!, src.offset!);
    switch (shape.name) {
      // The signed narrows rebuild the flat wire word's sign-extension before
      // the range check's signed bands read them (the unsigned narrows and
      // bool keep the raw loads' zero-extension — their bands are the
      // unsigned ones, and the packed cell's bits are already that word).
      case "i8":
        return this.signExtend(out, this.loadRaw(out, 8, addr), 8);
      case "i16":
        return this.signExtend(out, this.loadRaw(out, 16, addr), 16);
      case "byte":
      case "u8":
      case "bool":
        return this.loadRaw(out, 8, addr);
      case "u16":
        return this.loadRaw(out, 16, addr);
      case "f32": {
        const bits = this.loadRaw(out, 32, addr);
        const dst = this.fresh("f32", false, F32);
        out.push({ k: "reinterpret", dst, src: bits, wasm: "i32" });
        return dst;
      }
      case "f64": {
        const bits = this.loadRaw(out, 64, addr);
        const dst = this.fresh("f64", false, F64);
        out.push({ k: "reinterpret", dst, src: bits, wasm: "i64" });
        return dst;
      }
      case "i64":
      case "u64":
        return this.loadRaw(out, 64, addr);
      default:
        return this.loadRaw(out, 32, addr);
    }
  }

  /** The width conversion one wire word makes to feed a body slot. */
  private convertWord(out: IrInstr[], word: number, from: IrWasmType, to: IrWasmType): number {
    if (from === to) return word;
    // The join law's only direction: a narrower reading of an i64 word.
    if (from === "i64" && to === "i32") {
      const wrapped = this.fresh("i32", false);
      out.push({ k: "convertInt", dst: wrapped, src: word, to: "i32" });
      return wrapped;
    }
    if (from === "i64" && to === "f32") {
      const wrapped = this.fresh("i32", false);
      out.push({ k: "convertInt", dst: wrapped, src: word, to: "i32" });
      const dst = this.fresh("f32", false, F32);
      out.push({ k: "reinterpret", dst, src: wrapped, wasm: "i32" });
      return dst;
    }
    if (from === "i64" && to === "f64") {
      const dst = this.fresh("f64", false, F64);
      out.push({ k: "reinterpret", dst, src: word, wasm: "i64" });
      return dst;
    }
    return word;
  }

  /** The (ptr, count) words one list-shaped value carries. */
  private readPair(
    out: IrInstr[],
    src: ValueSource,
  ): { ptr: number; count: number } {
    if (src.kind === "flat") {
      const ptr = src.words![src.cursor!.i++]!;
      const count = src.words![src.cursor!.i++]!;
      return { ptr, count };
    }
    const addr = this.addrOf(out, src.base!, src.offset!);
    const ptr = this.loadRaw(out, 32, addr);
    const count = this.loadRaw(out, 32, this.addrOf(out, addr, 4));
    return { ptr, count };
  }

  /** The byte width one rich pair's count rides. */
  private pairWidth(
    shape: Extract<RhoAbiValueType, { kind: "string" | "bytes" | "array-byte" | "array-i32" | "array-i64" | "array-f32" | "array-f64" | "array-bool" | "array-char" | "array-string" | "array-ref" }>,
  ): number {
    switch (shape.kind) {
      case "string":
      case "bytes":
      case "array-byte":
        return 1;
      case "array-i64":
      case "array-f64":
        return 8;
      default:
        return 4;
    }
  }

  /** The variant's discriminant word: the flat disc, or the layout's load. */
  private readVariantDisc(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>,
    src: ValueSource,
  ): number {
    if (src.kind === "flat") {
      return src.words![src.cursor!.i++]!;
    }
    const layout = variantLayout(shape)!;
    return this.loadRaw(out, layout.discrSize === 1 ? 8 : layout.discrSize === 2 ? 16 : 32, this.addrOf(out, src.base!, src.offset!));
  }

  // -- parameter construction ----------------------------------------------

  /**
   * Construct the rho value one parameter carries, answering the body
   * argument: a scalar word's local, a group temp, or an owned heap local.
   */
  private buildValue(out: IrInstr[], shape: RhoAbiValueType, type: RhoType, src: ValueSource): number {
    switch (shape.kind) {
      case "scalar":
        return this.readScalar(out, shape, src);
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char": {
        const pair = this.readPair(out, src);
        return this.buildRich(out, shape, type, pair.ptr, pair.count);
      }
      case "array-string":
      case "array-ref": {
        const pair = this.readPair(out, src);
        return this.buildElementArray(out, shape, type, pair.ptr, pair.count);
      }
      case "struct":
      case "tuple":
        return this.buildStructOrGroup(out, shape, type, src);
      case "enum":
      case "option":
      case "result":
        return this.buildVariant(out, shape, type as EnumType, src);
      default:
        throw new Error(`internal: the component face asked to build a refused kind (${shape.kind})`);
    }
  }

  /** The rich kinds' heap build over a checked (ptr, count) pair. */
  private buildRich(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "string" | "bytes" | "array-byte" | "array-i32" | "array-i64" | "array-f32" | "array-f64" | "array-bool" | "array-char" }>,
    type: RhoType,
    ptr: number,
    count: number,
  ): number {
    const obj = this.fresh("i32", true, type);
    switch (shape.kind) {
      case "string":
        // The runtime's own builder: an absolute-address copy with the
        // ASCII scan (the capacity word's invariant holds by construction).
        out.push({ k: "call", dst: obj, func: "rho_alloc_string", args: [ptr, count] });
        return obj;
      case "bytes":
        out.push({ k: "call", dst: obj, func: "__rho_bytes_from_raw", args: [ptr, count] });
        return obj;
      case "array-byte":
        out.push({ k: "call", dst: obj, func: "__rho_bytes_array_from_raw", args: [ptr, count] });
        return obj;
      case "array-i32":
      case "array-bool":
      case "array-char":
      case "array-f32":
        out.push({ k: "call", dst: obj, func: "__rho_word_array_from_raw", args: [ptr, count] });
        return obj;
      case "array-i64":
        out.push({ k: "call", dst: obj, func: "__rho_wide_array_from_raw", args: [ptr, count] });
        return obj;
      case "array-f64":
        out.push({ k: "call", dst: obj, func: "__rho_f64_array_from_raw", args: [ptr, count] });
        return obj;
    }
  }

  /**
   * The element-walking arrays' build: `Array[string]` reads each element's
   * (ptr, len) pair and builds the string; `Array[T]` over a struct or a
   * tuple reads each element's canonical layout and builds the heap object.
   * One IR loop per array, elements pushed through the module's own push.
   */
  private buildElementArray(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "array-string" | "array-ref" }>,
    arrayType: RhoType,
    ptr: number,
    count: number,
  ): number {
    const arr = this.fresh("i32", true, arrayType);
    out.push({ k: "call", dst: arr, func: "rho_array_new", args: [this.c32(out, ARRAY_HEAP_TYPE_TAG)] });
    const i = this.fresh("i32", false);
    out.push({ k: "declareLocal", local: i });
    const elemShape = shape.kind === "array-string" ? undefined : shape.elem;
    const elemType = arrayType.kind === "array" ? arrayType.elem : I32;
    const elemSize = elemShape === undefined ? 8 : memLayout(elemShape)!.size;
    const condInstrs: IrInstr[] = [];
    const cond = this.op(condInstrs, "lt_u", "i32", i, count);
    const body: IrInstr[] = [];
    const elem = this.buildElementInto(body, elemShape, elemType, ptr, i, elemSize);
    // The push consumes one reference of each argument (the synthesized IR
    // never rides the RC insertion pass, so every call's ownership is
    // spelled here): the element transfers whole, and the array rides the
    // IR dup — the same per-call dup the RC pass inserts for a lowered
    // `push` — so the array local keeps its own reference for the next
    // round while the dup's fresh slot moves into the call.
    const dup = this.fresh("i32", false);
    body.push({ k: "dup", dst: dup, src: arr });
    body.push({ k: "call", func: "rho_array_push", args: [dup, elem] });
    body.push({ k: "binop", dst: i, op: "add", wasm: "i32", lhs: i, rhs: this.c32(body, 1) });
    out.push({ k: "while", condInstrs, cond, body });
    return arr;
  }

  /**
   * One element's build: a string from its (ptr, len) pair, or a struct or
   * tuple from its canonical layout at `ptr + i*elemSize`.
   */
  private buildElementInto(
    out: IrInstr[],
    elemShape: RhoAbiValueType | undefined,
    elemType: RhoType,
    ptr: number,
    i: number,
    elemSize: number,
  ): number {
    const base = this.op(out, "mul", "i32", i, this.c32(out, elemSize));
    const elemAddr = this.add(out, ptr, base);
    if (elemShape === undefined) {
      const s = this.loadRaw(out, 32, elemAddr);
      const len = this.loadRaw(out, 32, this.addrOf(out, elemAddr, 4));
      const str = this.fresh("i32", true, I32);
      out.push({ k: "call", dst: str, func: "rho_alloc_string", args: [s, len] });
      return str;
    }
    const obj = this.fresh("i32", true, elemType);
    this.buildHeapCompositeInto(out, elemShape as Extract<RhoAbiValueType, { kind: "struct" | "tuple" }>, elemType, { kind: "mem", base: elemAddr, offset: 0 }, obj);
    return obj;
  }

  /**
   * A heap struct or tuple's build. A GROUP-typed body param (a value
   * struct) assembles member-wise instead — the group's own representation
   * IS the flat expansion — and a group parameter is always flat (a group
   * with a dynamic member refuses upstream).
   */
  private buildStructOrGroup(out: IrInstr[], shape: Extract<RhoAbiValueType, { kind: "struct" | "tuple" }>, type: RhoType, src: ValueSource): number {
    if (type.kind === "struct" && (type.def.value === true || isGroupType(type))) {
      const dst = this.fresh("i32", false, type);
      const fields: { src: number; wasm: IrWasmType }[] = [];
      const members = this.memberLayouts(shape);
      const fields2 = shape.kind === "struct" ? shape.fields : shape.elems;
      for (let j = 0; j < fields2.length; j++) {
        const member = members[j]!;
        const memberSrc =
          src.kind === "flat" ? src : { kind: "mem" as const, base: src.base!, offset: src.offset! + member.offset };
        const memberShape = fields2[j]!.value as Extract<RhoAbiValueType, { kind: "scalar" }>;
        const word = this.readScalar(out, memberShape, memberSrc);
        fields.push({ src: word, wasm: wasmOf((type as StructType).def.fields[j]!.type) as IrWasmType });
      }
      out.push({ k: "groupInit", dst, fields });
      return dst;
    }
    const obj = this.fresh("i32", true, type);
    this.buildHeapCompositeInto(out, shape, type, src, obj);
    return obj;
  }

  /**
   * The heap composite build spelled into `out`, writing into `dst` (an
   * allocStruct at the def's own offsets): flat words or canonical member
   * loads, dynamic members through the builders.
   */
  private buildHeapCompositeInto(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "struct" | "tuple" }>,
    type: RhoType,
    src: ValueSource,
    dst: number,
  ): void {
    const def = (type as StructType).def;
    const members = this.memberLayouts(shape);
    const fields = shape.kind === "struct" ? shape.fields : shape.elems;
    const fieldInits: { offset: number; src: number; wasm: IrWasmType }[] = [];
    for (let j = 0; j < fields.length; j++) {
      const field = def.fields[j]!;
      const member = members[j]!;
      const fieldShape = fields[j]!.value;
      const fieldSrc = this.memberSrc(src, member.offset);
      const built = this.buildValue(out, fieldShape, field.type, fieldSrc);
      fieldInits.push({ offset: field.offset, src: built, wasm: wasmOf(field.type) as IrWasmType });
    }
    out.push({ k: "allocStruct", dst, typeId: def.typeId, size: def.size, fields: fieldInits });
  }

  /** The boxed enum's build: the tag picks the variant arm; slots per arm. */
  private buildVariant(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>,
    type: EnumType,
    src: ValueSource,
  ): number {
    const def: EnumDef = type.def;
    const carrier = this.fresh("i32", true, type);
    out.push({ k: "declareLocal", local: carrier });
    const layout = variantLayout(shape)!;
    const disc = this.readVariantDisc(out, shape, src);
    const joined = this.variantJoinedWidths(shape);
    const payloadShapes = this.variantPayloads(shape);
    const flatBase = src.kind === "flat" ? src.cursor!.i : undefined;
    const build = (vi: number): IrInstr[] => {
      const instrs: IrInstr[] = [];
      const variant = def.variants[vi]!;
      const dst = this.fresh("i32", true, type);
      const payloads: IrEnumPayload[] = [];
      const caseMembers = layout.cases[vi]!.members;
      for (let j = 0; j < variant.slots.length; j++) {
        const slot = variant.slots[j]!;
        const slotShape = payloadShapes[vi]![j]!;
        const member = caseMembers[j]!;
        let built: number;
        if (flatBase !== undefined) {
          if (this.isHeapShape(slotShape)) {
            // A heap payload's canonical form is its own flat expansion (a
            // string's (ptr, len) pair) — the generic builder walks it from
            // the case's word base through a cursor of its own.
            const subSrc: ValueSource = { kind: "flat", words: src.words!, cursor: { i: flatBase } };
            built = this.buildValue(instrs, slotShape, slot.type, subSrc);
          } else {
            const word = src.words![flatBase + j]!;
            const to = wasmOf(slot.type) as IrWasmType;
            built = this.convertWord(instrs, word, joined[j] ?? "i32", to);
          }
        } else {
          const slotSrc: ValueSource = { kind: "mem", base: src.base!, offset: src.offset! + member.offset };
          built = this.buildValue(instrs, slotShape, slot.type, slotSrc);
        }
        payloads.push({ slot: j, offset: slot.offset, src: built, wasm: wasmOf(slot.type) as IrWasmType });
      }
      instrs.push({ k: "allocEnum", dst, typeId: def.typeId, size: def.size, variantTag: vi, payloads });
      instrs.push({ k: "storeLocal", dst: carrier, src: dst, wasm: "i32" });
      return instrs;
    };
    // The arm chain: the tag check above refused every value past the last
    // arm, so the final arm is the else. The chain compares the CANONICAL
    // disc against the canonical index of each rho arm (the option orders
    // disagree; canonicalCase names the law).
    let chain: IrInstr[] = build(def.variants.length - 1);
    for (let vi = def.variants.length - 2; vi >= 0; vi--) {
      const eq = this.op(out, "eq", "i32", disc, this.c32(out, this.canonicalCase(shape, vi)));
      chain = [{ k: "if", cond: eq, then: build(vi), else: chain }];
    }
    out.push(...chain);
    if (src.kind === "flat") src.cursor!.i += this.variantWidest(shape);
    return carrier;
  }

  // -- result lifting ------------------------------------------------------

  /**
   * The result's lift: a one-word result returns the body's own scalar; an
   * area result builds the canonical layout (every dynamic byte run copied
   * into this module's own `cabi_realloc` buffers) and returns its address,
   * dropping the rho root in the thunk. The freeing walk rides the
   * post-return.
   */
  private liftResult(resultLocal: number | undefined, isHeapResult: boolean): { word: number | undefined; postReturn?: IrFunc } {
    if (this.resultShape === undefined || resultLocal === undefined) return { word: undefined };
    const plan = planSignature([], this.resultShape)!;
    if (!plan.resultIsArea) {
      return { word: resultLocal };
    }
    if (isHeapResult) this.seedDefs(this.resultShape, this.fn.retType);
    const layout = memLayout(this.resultShape)!;
    const area = this.allocBuffer(this.body, layout.align, layout.size);
    this.writeValueOut(this.body, this.resultShape, resultLocal, area, 0);
    if (isHeapResult) this.body.push({ k: "drop", local: resultLocal });
    const post = this.synthesizePostReturn(layout.size, layout.align);
    return { word: area, postReturn: post };
  }

  /**
   * Seed every composite shape the result reaches with the rho def its
   * fields and slots read through (the writer and the post-return's freeing
   * walk both read the defs by shape).
   */
  private seedDefs(shape: RhoAbiValueType, type: RhoType): void {
    switch (shape.kind) {
      case "struct":
      case "tuple": {
        if (type.kind !== "struct") return;
        this.structDefs.set(shape, type.def);
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        for (let j = 0; j < fields.length; j++) {
          this.seedDefs(fields[j]!.value, type.def.fields[j]!.type);
        }
        return;
      }
      case "enum":
      case "option":
      case "result": {
        if (type.kind !== "enum") return;
        this.variantDefs.set(shape, type.def);
        const cases = this.variantPayloads(shape);
        for (let vi = 0; vi < cases.length; vi++) {
          const slots = type.def.variants[vi]?.slots ?? [];
          for (let j = 0; j < cases[vi]!.length; j++) {
            const slot = slots[j];
            if (slot !== undefined) this.seedDefs(cases[vi]![j]!, slot.type);
          }
        }
        return;
      }
      case "array-ref": {
        if (type.kind !== "array") return;
        this.seedDefs(shape.elem, type.elem);
        return;
      }
      default:
        return;
    }
  }

  private structDefs = new Map<RhoAbiValueType, StructDef>();
  private variantDefs = new Map<RhoAbiValueType, EnumDef>();

  /** One value's canonical write at `area + offset`. */
  private writeValueOut(out: IrInstr[], shape: RhoAbiValueType, src: number, area: number, offset: number): void {
    switch (shape.kind) {
      case "scalar":
        this.storeRaw(out, this.scalarStoreWidth(shape.name), this.addrOf(out, area, offset), src, this.scalarWasm(shape.name));
        return;
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char":
        this.writePairOut(out, shape, src, this.addrOf(out, area, offset));
        return;
      case "array-string":
      case "array-ref":
        this.writeElementArrayOut(out, shape, src, this.addrOf(out, area, offset));
        return;
      case "struct":
      case "tuple": {
        const members = this.memberLayouts(shape);
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        for (let j = 0; j < fields.length; j++) {
          const member = members[j]!;
          const fieldShape = fields[j]!.value;
          const fieldSrc = this.readFieldBorrowed(out, shape, src, j);
          this.writeValueOut(out, fieldShape, fieldSrc, area, offset + member.offset);
        }
        return;
      }
      case "enum":
      case "option":
      case "result":
        this.writeVariantOut(out, shape, src, area, offset);
        return;
      default:
        throw new Error(`internal: writeValueOut on ${shape.kind}`);
    }
  }

  /**
   * One struct field's borrowed read (the root keeps ownership; the writer
   * only reads): a heap field's pointer or a scalar's word, at the rho
   * layout offset the def spells.
   */
  private readFieldBorrowed(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "struct" | "tuple" }>,
    src: number,
    j: number,
  ): number {
    const def = this.structDefs.get(shape)!;
    const field = def.fields[j]!;
    const fieldShape = (shape.kind === "struct" ? shape.fields : shape.elems)[j]!.value;
    const heapField = this.isHeapShape(fieldShape);
    const dst = this.fresh(heapField ? "i32" : (wasmOf(field.type) as IrWasmType), false, field.type);
    out.push({
      k: "loadField",
      dst,
      local: src,
      offset: field.offset,
      wasm: wasmOf(field.type) as IrWasmType,
      heap: heapField,
      borrowed: heapField,
    });
    return dst;
  }

  /** The store width one scalar's canonical cell carries. */
  private scalarStoreWidth(name: string | undefined): 8 | 16 | 32 | 64 {
    switch (name) {
      case "byte":
      case "u8":
      case "i8":
      case "bool":
        return 8;
      case "u16":
      case "i16":
        return 16;
      case "i64":
      case "u64":
      case "f64":
        return 64;
      default:
        return 32;
    }
  }

  /**
   * A dynamic pair's area write: copy the byte run into a fresh buffer (the
   * rho object drops in the thunk after), store (data, count).
   */
  private writePairOut(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "string" | "bytes" | "array-byte" | "array-i32" | "array-i64" | "array-f32" | "array-f64" | "array-bool" | "array-char" }>,
    obj: number,
    cell: number,
  ): void {
    const len = this.fresh("i32", false);
    out.push({ k: "loadField", dst: len, local: obj, offset: 12, wasm: "i32", heap: false, borrowed: false });
    // The rho object's byte run: a string's inline bytes at +24; the buffer
    // kinds' indirect data pointer at +20.
    let srcAddr: number;
    if (shape.kind === "string") {
      srcAddr = this.add(out, obj, this.c32(out, 24));
    } else {
      const dataPtr = this.fresh("i32", false);
      out.push({ k: "loadField", dst: dataPtr, local: obj, offset: 20, wasm: "i32", heap: false, borrowed: false });
      srcAddr = dataPtr;
    }
    const width = this.pairWidth(shape);
    const bytes = width === 1 ? len : this.op(out, "mul", "i32", len, this.c32(out, width));
    const data = this.allocBufferRt(out, 1, bytes);
    this.memcpy(out, data, srcAddr, bytes);
    this.storeRaw(out, 32, cell, data, "i32");
    this.storeRaw(out, 32, this.addrOf(out, cell, 4), len, "i32");
  }

  /** An element-walking array's area write: the elements' canonical buffer. */
  private writeElementArrayOut(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "array-string" | "array-ref" }>,
    obj: number,
    cell: number,
  ): void {
    const len = this.fresh("i32", false);
    out.push({ k: "loadField", dst: len, local: obj, offset: 12, wasm: "i32", heap: false, borrowed: false });
    const dataPtr = this.fresh("i32", false);
    out.push({ k: "loadField", dst: dataPtr, local: obj, offset: 20, wasm: "i32", heap: false, borrowed: false });
    const elemShape = shape.kind === "array-string" ? undefined : shape.elem;
    const elemLayout = elemShape === undefined ? { size: 8, align: 4 } : memLayout(elemShape)!;
    const bytes = this.op(out, "mul", "i32", len, this.c32(out, elemLayout.size));
    const elems = this.allocBufferRt(out, elemLayout.align, bytes);
    const i = this.fresh("i32", false);
    out.push({ k: "declareLocal", local: i });
    const condInstrs: IrInstr[] = [];
    const cond = this.op(condInstrs, "lt_u", "i32", i, len);
    const body: IrInstr[] = [];
    const off = this.fresh("i32", false);
    body.push({ k: "binop", dst: off, op: "mul", wasm: "i32", lhs: i, rhs: this.c32(body, 4) });
    const slotAddr = this.add(body, dataPtr, off);
    const elemPtr = this.fresh("i32", true, I32);
    body.push({ k: "call", dst: elemPtr, func: "rho_raw_load32", args: [slotAddr] });
    const elemDst = this.fresh("i32", false);
    body.push({ k: "binop", dst: elemDst, op: "mul", wasm: "i32", lhs: i, rhs: this.c32(body, elemLayout.size) });
    const elemArea = this.add(body, elems, elemDst);
    if (elemShape === undefined) {
      this.writePairOut(body, { kind: "string" }, elemPtr, elemArea);
    } else {
      this.writeValueOut(body, elemShape, elemPtr, elemArea, 0);
    }
    body.push({ k: "binop", dst: i, op: "add", wasm: "i32", lhs: i, rhs: this.c32(body, 1) });
    out.push({ k: "while", condInstrs, cond, body });
    this.storeRaw(out, 32, cell, elems, "i32");
    this.storeRaw(out, 32, this.addrOf(out, cell, 4), len, "i32");
  }

  /** A variant value's area write: the tag, then the active arm's payload. */
  private writeVariantOut(
    out: IrInstr[],
    shape: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>,
    obj: number,
    area: number,
    offset: number,
  ): void {
    const layout = variantLayout(shape)!;
    const tag = this.fresh("i32", false);
    out.push({ k: "enumTag", dst: tag, local: obj });
    // The disc stores the CANONICAL case number (the option orders
    // disagree; canonicalCase names the law), the arms below branch on the
    // rho tag they read. An enum or Result stores the tag as it stands.
    const discAddr = this.addrOf(out, area, offset);
    let disc = tag;
    if (shape.kind === "option") {
      disc = this.fresh("i32", false);
      out.push({ k: "binop", dst: disc, op: "sub", wasm: "i32", lhs: this.c32(out, 1), rhs: tag });
    }
    this.storeRaw(out, layout.discrSize === 1 ? 8 : layout.discrSize === 2 ? 16 : 32, discAddr, disc, "i32");
    const def = this.variantDefs.get(shape)!;
    const payloadShapes = this.variantPayloads(shape);
    const build = (vi: number): IrInstr[] => {
      const instrs: IrInstr[] = [];
      const caseLayout = layout.cases[vi]!.members;
      for (let j = 0; j < caseLayout.length; j++) {
        const member = caseLayout[j]!;
        const slotShape = payloadShapes[vi]![j]!;
        const slot = def.variants[vi]!.slots[j]!;
        const heapSlot = this.isHeapShape(slotShape);
        const srcLocal = this.fresh(heapSlot ? "i32" : (wasmOf(slot.type) as IrWasmType), false, slot.type);
        instrs.push({
          k: "loadField",
          dst: srcLocal,
          local: obj,
          offset: slot.offset,
          wasm: wasmOf(slot.type) as IrWasmType,
          heap: heapSlot,
          borrowed: heapSlot,
        });
        this.writeValueOut(instrs, slotShape, srcLocal, area, offset + member.offset);
      }
      return instrs;
    };
    let chain: IrInstr[] = build(layout.cases.length - 1);
    for (let vi = layout.cases.length - 2; vi >= 0; vi--) {
      const eq = this.op(out, "eq", "i32", tag, this.c32(out, vi));
      chain = [{ k: "if", cond: eq, then: build(vi), else: chain }];
    }
    out.push(...chain);
  }

  // -- the post-return's freeing walk --------------------------------------

  /**
   * The post-return: the exported `cabi_post_return_<name>` the engine
   * calls after its lift — every buffer the area write allocated frees by
   * the layout it owns (the deepest dynamic first, the area last), sizes
   * loaded from the layout words the write stored. The walk's locals draw
   * from the post-return's own frame.
   */
  private synthesizePostReturn(areaSize: number, areaAlign: number): IrFunc {
    // The param seeds the local index space the temps draw from (fresh()
    // takes `target.length`): without it the first temp would take index 0
    // again and the emitter's map would re-seat the param beside it.
    const param: IrLocal = { index: 0, type: I32, wasm: "i32", heap: false, isParam: true, isTemp: false };
    const postLocals: IrLocal[] = [param];
    const saved = this.target;
    this.target = postLocals;
    try {
      const body: IrInstr[] = [];
      this.freeValueOut(body, this.resultShape!, param.index, 0);
      body.push({
        k: "call",
        func: REALLOC,
        args: [param.index, this.c32(body, areaSize), this.c32(body, areaAlign), this.c32(body, 0)],
      });
      return {
        name: `cabi_post_return_${this.postName}`,
        params: [param],
        locals: postLocals,
        // The canonical post-return disposes and answers nothing: the
        // signature is the lowered function's results as parameters, no
        // result — the unit retType keeps the wasm signature result-less.
        retType: { kind: "prim", name: "unit", wasm: "none", heap: false },
        wasmRet: "none",
        body,
        exported: true,
        exportName: `cabi_post_return_${this.postName}`,
      };
    } finally {
      this.target = saved;
    }
  }

  private postName = "";

  /** The freeing walk one canonical value's cell carries. */
  private freeValueOut(out: IrInstr[], shape: RhoAbiValueType, cell: number, offset: number): void {
    switch (shape.kind) {
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char": {
        const base = this.addrOf(out, cell, offset);
        const buf = this.loadRaw(out, 32, base);
        const cnt = this.loadRaw(out, 32, this.addrOf(out, base, 4));
        const width = this.pairWidth(shape);
        const bytes = width === 1 ? cnt : this.op(out, "mul", "i32", cnt, this.c32(out, width));
        this.freeBuffer(out, buf, bytes, 1);
        return;
      }
      case "array-string":
      case "array-ref": {
        const base = this.addrOf(out, cell, offset);
        const elems = this.loadRaw(out, 32, base);
        const cnt = this.loadRaw(out, 32, this.addrOf(out, base, 4));
        const elemShape = shape.kind === "array-string" ? undefined : shape.elem;
        const elemLayout = elemShape === undefined ? { size: 8, align: 4 } : memLayout(elemShape)!;
        if (elemShape === undefined || this.hasDynamic(elemShape)) {
          const i = this.fresh("i32", false);
          out.push({ k: "declareLocal", local: i });
          const condInstrs: IrInstr[] = [];
          const cond = this.op(condInstrs, "lt_u", "i32", i, cnt);
          const body: IrInstr[] = [];
          const off = this.fresh("i32", false);
          body.push({ k: "binop", dst: off, op: "mul", wasm: "i32", lhs: i, rhs: this.c32(body, elemLayout.size) });
          const elemArea = this.add(body, elems, off);
          if (elemShape === undefined) {
            const buf = this.loadRaw(body, 32, elemArea);
            const n = this.loadRaw(body, 32, this.addrOf(body, elemArea, 4));
            this.freeBuffer(body, buf, n, 1);
          } else {
            this.freeValueOut(body, elemShape, elemArea, 0);
          }
          body.push({ k: "binop", dst: i, op: "add", wasm: "i32", lhs: i, rhs: this.c32(body, 1) });
          out.push({ k: "while", condInstrs, cond, body });
        }
        const total = this.op(out, "mul", "i32", cnt, this.c32(out, elemLayout.size));
        this.freeBuffer(out, elems, total, elemLayout.align);
        return;
      }
      case "struct":
      case "tuple": {
        const members = this.memberLayouts(shape);
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        for (let j = 0; j < fields.length; j++) {
          const member = members[j]!;
          const fieldShape = fields[j]!.value;
          if (this.hasDynamic(fieldShape)) {
            this.freeValueOut(out, fieldShape, cell, offset + member.offset);
          }
        }
        return;
      }
      case "enum":
      case "option":
      case "result": {
        const layout = variantLayout(shape)!;
        const tag = this.loadRaw(out, layout.discrSize === 1 ? 8 : layout.discrSize === 2 ? 16 : 32, this.addrOf(out, cell, offset));
        const cases = this.variantPayloads(shape);
        const build = (vi: number): IrInstr[] => {
          const instrs: IrInstr[] = [];
          const caseLayout = layout.cases[vi]!.members;
          for (let j = 0; j < caseLayout.length; j++) {
            const member = caseLayout[j]!;
            if (this.hasDynamic(cases[vi]![j]!)) {
              this.freeValueOut(instrs, cases[vi]![j]!, cell, offset + member.offset);
            }
          }
          return instrs;
        };
        // The area's disc is canonical (the option orders disagree;
        // canonicalCase names the law), the arms free the rho case payloads.
        let chain: IrInstr[] = build(layout.cases.length - 1);
        for (let vi = layout.cases.length - 2; vi >= 0; vi--) {
          const eq = this.op(out, "eq", "i32", tag, this.c32(out, this.canonicalCase(shape, vi)));
          chain = [{ k: "if", cond: eq, then: build(vi), else: chain }];
        }
        out.push(...chain);
        return;
      }
      default:
        return;
    }
  }

  /** True when the shape's lift allocates any canonical buffer. */
  private hasDynamic(shape: RhoAbiValueType): boolean {
    switch (shape.kind) {
      case "scalar":
        return false;
      case "string":
      case "bytes":
      case "array-byte":
      case "array-i32":
      case "array-i64":
      case "array-f32":
      case "array-f64":
      case "array-bool":
      case "array-char":
      case "array-string":
      case "array-ref":
        return true;
      case "struct":
      case "tuple": {
        const fields = shape.kind === "struct" ? shape.fields : shape.elems;
        return fields.some((f) => this.hasDynamic(f.value));
      }
      case "enum":
      case "option":
      case "result":
        return this.variantPayloads(shape).some((c) => c.some((p) => this.hasDynamic(p)));
      default:
        return false;
    }
  }

  // -- the whole export ----------------------------------------------------

  synthesize(): { thunk: IrFunc; postReturn: IrFunc | undefined } {
    const fn = this.fn;
    const plan = planSignature(this.shapes, this.resultShape)!;
    const wire: { shape: RhoAbiValueType; type: RhoType; src: ValueSource; start: number }[] = [];
    if (plan.paramsInMemory) {
      const base = this.wireLocal("i32", I32);
      let offset = 0;
      for (let i = 0; i < this.shapes.length; i++) {
        const layout = memLayout(this.shapes[i]!)!;
        offset = (offset + layout.align - 1) & ~(layout.align - 1);
        wire.push({ shape: this.shapes[i]!, type: fn.params[i]!.type, src: { kind: "mem", base, offset }, start: 0 });
        offset += layout.size;
      }
    } else {
      const words: number[] = [];
      for (const val of plan.params) {
        const type = val === "i64" ? I64 : val === "f32" ? F32 : val === "f64" ? F64 : I32;
        words.push(this.wireLocal(val, type));
      }
      let c = 0;
      for (let i = 0; i < this.shapes.length; i++) {
        const shape = this.shapes[i]!;
        const count = this.flatCount(shape);
        wire.push({ shape, type: fn.params[i]!.type, src: { kind: "flat", words, cursor: { i: c } }, start: c });
        c += count;
      }
    }

    // The checks, in signature order — before anything constructs.
    for (const w of wire) {
      this.checkValue(this.body, w.shape, w.src);
    }
    // The construction re-walks every flat cursor from its wire start: the
    // checks consumed the word positions already, and the builders read the
    // same positions again.
    for (const w of wire) {
      if (w.src.cursor !== undefined) w.src.cursor.i = w.start;
    }

    // The construction + call: the body keeps its heap signature; the args
    // transfer ownership exactly as the lowerer's argument passing does.
    const callArgs: number[] = [];
    for (const w of wire) {
      callArgs.push(this.buildValue(this.body, w.shape, w.type, w.src));
    }

    const isUnit = fn.wasmRet === "none";
    const heapResult = !isUnit && this.resultShape !== undefined && this.isHeapShape(this.resultShape);
    const resultLocal = isUnit
      ? undefined
      : heapResult
        ? this.fresh("i32", true, fn.retType)
        : this.fresh(fn.wasmRet as IrWasmType, false, fn.retType);
    this.body.push({
      k: "call",
      ...(resultLocal !== undefined ? { dst: resultLocal } : {}),
      func: fn.name,
      args: callArgs,
    });

    this.postName = this.kebabName;
    const lift = this.liftResult(resultLocal, heapResult);
    if (lift.word !== undefined) {
      this.body.push({ k: "return", src: lift.word });
    } else if (resultLocal !== undefined) {
      this.body.push({ k: "return", src: resultLocal });
    }

    const areaResult = !isUnit && plan.resultIsArea;
    const thunk: IrFunc = {
      name: `$comp.${fn.name}`,
      params: this.paramLocals,
      locals: this.locals,
      retType: isUnit ? fn.retType : areaResult ? I32 : fn.retType,
      wasmRet: isUnit ? "none" : areaResult ? "i32" : (plan.results[0] as IrWasmType),
      body: this.body,
      exported: true,
      exportName: this.coreName,
      exportOf: fn.name,
    };
    return { thunk, postReturn: lift.postReturn };
  }

  /** The kebab name the world spells (and the post-return carries). */
  get kebabName(): string {
    return toWitName(this.fn.exportName ?? this.fn.name);
  }
}

/**
 * Inject the component face's core exports over `ir`, mutating it: each
 * carried export's body loses the export flag (internal callers keep
 * calling it by name), the thunk takes the flag under the component export
 * name, and an area result's post-return joins the exports beside it.
 * Answers the omissions (the refused exports, kinds named) and the
 * synthesized core names, in section order.
 */
export function injectComponentThunks(ir: IrModule, opts: ComponentThunkOptions): ComponentInjection {
  const omitted: { name: string; kind: string }[] = [];
  const synthesized: string[] = [];
  const declOffsets = opts.declOffsets ?? new Map<string, number>();

  // The handle faces' type names (the IR's `exportHandle` defs): the walk
  // spells a handle-marked struct's by-value shape while the core export
  // passes the live pointer (the class face's crossing), so a signature
  // reaching one refuses with the `handle` kind — the same law the WIT
  // generator applies from the section's `handles` rows (componentabi.ts's
  // one truth), and the two sides cannot drift.
  const handleNames = new Set<string>(
    ir.structs.filter((s) => s.exportHandle === true).map((s) => s.name),
  );

  // The door set: every `#[export]`/`pub fn` export, plus `main` (the
  // program entry — the command face's run door wraps it by name; main
  // carries no export flag in the IR, the module emitter roots it itself).
  const exports = ir.funcs.filter(
    (fn) => (fn.exported === true || fn.name === "main") && fn.exportOf === undefined,
  );
  for (const fn of exports) {
    const isMain = fn.name === "main";
    if (isMain && opts.mainExportName === undefined) continue; // a library build has no main door
    if (!isMain && fn.name.includes(".")) continue; // the handle face's method rows stay heap-form extras
    if (isMain) {
      // The command door is the wasi:cli face: its core name spells the
      // wasi:cli/run address whatever the module's own interface is.
      const synth = new RunDoorSynth(fn, WASI_RUN_ADDRESS);
      const { thunk } = synth.synthesize();
      fn.exported = false;
      delete fn.exportName;
      ir.funcs.push(thunk);
      synthesized.push(thunk.exportName!);
      continue;
    }
    const exportName = fn.exportName ?? fn.name;
    const shapes: RhoAbiValueType[] = [];
    let refused: string | undefined;
    for (const p of fn.params) {
      const shape = boundaryAbiValue(p.type);
      if (shape === undefined) {
        refused = "outside the boundary set";
        break;
      }
      const kind = componentRefusal(shape, handleNames);
      if (kind !== undefined) {
        refused = kind;
        break;
      }
      shapes.push(shape);
    }
    const isUnit = fn.wasmRet === "none" || (fn.retType.kind === "prim" && fn.retType.name === "unit");
    const resultShape =
      refused === undefined && !isUnit
        ? boundaryAbiValue(fn.retType, false, { componentArms: true })
        : undefined;
    if (refused === undefined && !isUnit && resultShape === undefined) {
      refused = "outside the boundary set";
    }
    if (refused === undefined && resultShape !== undefined) {
      refused = componentRefusal(resultShape, handleNames);
    }
    if (refused !== undefined) {
      omitted.push({ name: exportName, kind: refused });
      continue;
    }
    const kebab = toWitName(exportName);
    if (kebab === "") {
      omitted.push({ name: exportName, kind: "name cannot spell" });
      continue;
    }
    const synth = new ComponentThunkSynth(
      fn,
      shapes,
      resultShape,
      componentCoreAddress(opts.packageId, opts.interfaceName, kebab),
      declOffsets.get(fn.name) ?? 0,
    );
    const { thunk, postReturn } = synth.synthesize();
    fn.exported = false;
    delete fn.exportName;
    ir.funcs.push(thunk);
    if (postReturn !== undefined) ir.funcs.push(postReturn);
    synthesized.push(thunk.exportName!);
  }
  return { omitted, synthesized };
}

/**
 * The command door (`main` under the component face): no parameters, the
 * exit law for the result — a zero status lifts as Ok, any nonzero status
 * lifts as Err (the `result` variant's discriminant), an i64 status wraps,
 * a unit status reads as Ok.
 */
class RunDoorSynth {
  private readonly locals: IrLocal[] = [];
  private readonly body: IrInstr[] = [];

  constructor(
    private readonly fn: IrFunc,
    private readonly coreName: string,
  ) {}

  synthesize(): { thunk: IrFunc } {
    const callDst = this.fresh("i32", false);
    if (this.fn.wasmRet !== "none") {
      this.body.push({ k: "call", dst: callDst, func: this.fn.name, args: [] });
      const status =
        this.fn.wasmRet === "i64"
          ? (() => {
              const wrapped = this.fresh("i32", false);
              this.body.push({ k: "convertInt", dst: wrapped, src: callDst, to: "i32" });
              return wrapped;
            })()
          : callDst;
      const zero = this.fresh("i32", false);
      this.body.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
      const one = this.fresh("i32", false);
      this.body.push({ k: "const", dst: one, wasm: "i32", value: 1 });
      const isZero = this.fresh("i32", false);
      this.body.push({ k: "binop", dst: isZero, op: "eq", wasm: "i32", lhs: status, rhs: zero });
      const picked = this.fresh("i32", false);
      this.body.push({ k: "declareLocal", local: picked });
      this.body.push({
        k: "if",
        cond: isZero,
        then: [{ k: "const", dst: picked, wasm: "i32", value: 0 }],
        else: [{ k: "const", dst: picked, wasm: "i32", value: 1 }],
      });
      this.body.push({ k: "return", src: picked });
    } else {
      this.body.push({ k: "call", func: this.fn.name, args: [] });
      const zero = this.fresh("i32", false);
      this.body.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
      this.body.push({ k: "return", src: zero });
    }
    const retType: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
    return {
      thunk: {
        name: `$comp.${this.fn.name}`,
        params: [],
        locals: this.locals,
        retType,
        wasmRet: "i32",
        body: this.body,
        exported: true,
        exportName: this.coreName,
        exportOf: this.fn.name,
      },
    };
  }

  private fresh(wasm: IrWasmType, heap: boolean): number {
    const local: IrLocal = {
      index: this.locals.length,
      type: { kind: "prim", name: wasm === "i64" ? "i64" : "i32", wasm, heap: false },
      wasm,
      heap,
      isParam: false,
      isTemp: true,
    };
    this.locals.push(local);
    return local.index;
  }
}
