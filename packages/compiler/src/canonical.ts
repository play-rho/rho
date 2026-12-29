// The canonical-flat boundary: under
// `EmitOptions.canonical === "flat"` every root-module export whose
// signature carries a flat-eligible composite gets a THUNK door — an
// ordinary IR function injected after lowering and before the pass chain
// (escape promotion, rc-insert, the balance verifier all see it like any
// user function), carrying the export flag the body gave up. The wire form
// the thunk serves:
//
//   - a flat scalar struct (a heap struct whose fields are all boundary
//     scalars) crosses as one wasm value per field, in declaration order;
//   - the scalar slots of a boxed enum (an enum that stayed boxed — its
//     widest variant exceeds the inline two-word budget — and whose every
//     payload slot is a boundary scalar) cross as the tag word plus one
//     value per slot, the slots POSITIONALLY UNIFORM (every variant's
//     slot j carries the same type, so one offset table serves every
//     variant);
//   - at most 16 slots per flat shape; a wider shape keeps the pointer
//     form;
//   - everything else in the signature crosses exactly as the heap form
//     carries it.
//
// The thunk validates the crossing IN WASM before the body runs — the
// wasm twin of the JS path's reading laws (spec/abi.md chapter 5): a
// variant tag outside the declared set, a narrow scalar outside its range
// (byte/u8 0..255, i8 -128..127, u16 0..65535, i16 -32768..32767, bool
// 0/1, char a Unicode scalar value), and — for every rich parameter the
// flat export carries (a string, Bytes, a scalar array) — the SPAN CHECK:
// the pointer and the length it names must lie inside linear memory
// before the first byte moves (`rho_raw_mem_size` names the memory's end
// through the emitter's raw inline — the intrinsic module's own primitive — and
// the two-sided unsigned compare is exact at every extreme: a span past
// the end and a start past `end - len` both refuse, and neither wraps a
// corrupt length into a pass). Every refusal is the kind-13 "invalid
// boundary span" record (`TRAP_KIND_BOUNDARY_SPAN`), a deterministic
// trap: the offending value word (or the span's start) in `index`, the
// bound the check refused against (or the refused byte length) in
// `length`, the boundary declaration's source offset in `offset` when the
// synthesis knows one and 0 where it does not — the same 0-law the kind-2
// record keeps for shared runtime helpers.
//
// The body keeps its rho name and its heap signature (internal callers
// keep calling it by name); the thunk takes the export flag,
// the `exportName` and a `exportOf` back-reference naming the body — the
// export surface points the wasm entry at the thunk and reads the
// boundary SHAPES off the body, so the section keeps describing the
// heap-form records (the `canonical-flat` policy row is
// what says the wire is the flat expansion of those shapes).
//
// `canonical = "off"` (the default) synthesizes nothing and moves no
// byte: the heap form is what ships.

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
  ArrayType,
  EnumDef,
  EnumType,
  PrimType,
  RhoType,
  StructDef,
  StructType,
  TYPE_TAG_LOW_MASK,
  inlineEnumMembers,
  isGroupType,
  layoutStructFields,
  valueStructMembers,
  wasmOf,
} from "./types.js";

/** The flat form's slot budget: at most 16 wasm values per flat shape. */
export const FLAT_SLOT_BUDGET = 16;

/** The rich wire kinds whose pointer the thunk span-checks. */
type RichKind = { kind: "string" } | { kind: "buffer"; width: number };

interface FlatSlot {
  /** The slot's value type: a boundary scalar, never a group or a heap type. */
  type: PrimType;
  wasm: IrWasmType;
}

type ShapePlan =
  | { kind: "flat"; slots: FlatSlot[] }
  | { kind: "keep"; rich?: RichKind };

/**
 * The narrow boundary scalars whose wire values the thunk range-checks
 * (the high bound, and the low bound's twin for the signed forms). The
 * full-width scalars (i32, u32, i64, u64, f32, f64) carry no check: every
 * bit pattern is a value of the type, the same law the JS path applies.
 */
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

const ZERO_SPAN = { start: 0, end: 0 };

const I32: PrimType = { kind: "prim", name: "i32", wasm: "i32", heap: false };

/** The boundary scalars, as the wire carries them: one wasm value, no heap. */
function isBoundaryScalar(t: RhoType): t is PrimType {
  if (t.kind !== "prim" || t.heap) return false;
  const w = wasmOf(t);
  return w === "i32" || w === "i64" || w === "f32" || w === "f64";
}

/** The rich kinds the span check covers, by the parameter's rho type. */
function richKindOf(t: RhoType): RichKind | undefined {
  if (t.kind === "prim" && t.name === "string") return { kind: "string" };
  if (t.kind === "bytes") return { kind: "buffer", width: 1 };
  if (t.kind === "array") {
    const elem = (t as ArrayType).elem;
    if (elem.kind !== "prim" || elem.heap) return undefined;
    const w = wasmOf(elem);
    if (w === "i64" || w === "f64") return { kind: "buffer", width: 8 };
    if (w === "i32") return { kind: "buffer", width: 4 };
    return undefined;
  }
  return undefined;
}

/**
 * The flat plan of one boundary shape. A heap struct every field of which
 * is a boundary scalar flattens to its fields in declaration order; a
 * boxed enum whose every variant slot is a boundary scalar and whose
 * slots are positionally uniform flattens to the tag plus the slot list;
 * an INLINE GROUP — a value struct, or an inline enum — flattens to its own
 * member words (the group's whole representation IS the flat expansion: a
 * value struct's members in declaration order, an inline enum's tag word
 * plus payload words, variant-independent by construction); all within the
 * 16-slot budget. Everything else keeps the wire form it already has — a
 * rich pointer carrying its span check, anything else untouched. A group
 * past the budget or with a non-scalar member keeps here too, but the
 * checker's boundary set refuses such a signature outright (a group has no
 * pointer form to keep — `boundaryAbiValue` answers undefined for it), so
 * no export carrying one ever reaches this walk.
 */
function planShape(t: RhoType): ShapePlan {
  if (t.kind === "struct") {
    const def = t.def;
    // An inline group element (a value struct, or the anonymous fixed
    // array): the flat member list is the wire. The slice view keeps (a
    // borrowing view never crosses), and a member past the boundary
    // scalars keeps for the checker to refuse. The #[export] class-handle
    // keep does not apply here — a never-heap type has no instance handle
    // to pass by pointer, so its annotation rides the same flat wire.
    if (def.value === true) {
      if (def.slice !== undefined) return keepWithSpan(t);
      const slots: FlatSlot[] = [];
      for (const m of valueStructMembers(def)) {
        if (!isBoundaryScalar(m.type)) return keepWithSpan(t);
        slots.push({ type: m.type, wasm: m.wasm as IrWasmType });
      }
      if (slots.length === 0 || slots.length > FLAT_SLOT_BUDGET) return keepWithSpan(t);
      return { kind: "flat", slots };
    }
    // An #[export]-annotated type's instances pass by pointer as class
    // handles (the dynamic shape's class law) — the flat wire never
    // applies to a type the host side may hold as an instance.
    if (def.exported === true) return keepWithSpan(t);
    const slots: FlatSlot[] = [];
    for (const f of def.fields) {
      if (!isBoundaryScalar(f.type)) return keepWithSpan(t);
      slots.push({ type: f.type, wasm: wasmOf(f.type) as IrWasmType });
    }
    if (slots.length === 0 || slots.length > FLAT_SLOT_BUDGET) return keepWithSpan(t);
    return { kind: "flat", slots };
  }
  if (t.kind === "enum") {
    const def: EnumDef = t.def;
    // The INLINE enum: the tag word plus the payload words — the same flat
    // member list `inlineEnumMembers` spells, whose slot starts are
    // variant-independent by construction (the uniformity law the boxed
    // walk checks by hand holds here for free). The slots below exclude
    // the tag: the synth's enum path adds it back as the wire's first
    // word. The #[export] class-handle keep does not apply — a never-heap
    // enum has no instance handle.
    if (def.inline === true) {
      const members = inlineEnumMembers(def);
      if (members.length > FLAT_SLOT_BUDGET) return keepWithSpan(t);
      const slots: FlatSlot[] = [];
      for (let j = 1; j < members.length; j++) {
        const m = members[j]!;
        if (!isBoundaryScalar(m.type)) return keepWithSpan(t);
        slots.push({ type: m.type, wasm: m.wasm as IrWasmType });
      }
      return { kind: "flat", slots };
    }
    if (def.exported === true) return keepWithSpan(t);
    const widest = def.variants.reduce((a, v) => Math.max(a, v.slots.length), 0);
    if (widest + 1 > FLAT_SLOT_BUDGET) return keepWithSpan(t);
    const slots: FlatSlot[] = [];
    for (let j = 0; j < widest; j++) {
      let slotType: PrimType | undefined;
      for (const v of def.variants) {
        const s = v.slots[j];
        if (s === undefined) continue; // a narrower variant constrains nothing here
        if (s.heap || s.weak) return keepWithSpan(t);
        if (!isBoundaryScalar(s.type)) return keepWithSpan(t);
        if (slotType === undefined) slotType = s.type;
        else if (slotType !== s.type) return keepWithSpan(t);
      }
      if (slotType === undefined) return keepWithSpan(t);
      slots.push({ type: slotType, wasm: wasmOf(slotType) as IrWasmType });
    }
    return { kind: "flat", slots };
  }
  return keepWithSpan(t);
}

/** The pointer form, carrying the rich kinds' span check when one applies. */
function keepWithSpan(t: RhoType): ShapePlan {
  const rich = richKindOf(t);
  return rich !== undefined ? { kind: "keep", rich } : { kind: "keep" };
}

/**
 * Synthesize the canonical-flat thunk doors over `ir`, mutating it: each
 * flat export's body loses the export flag (internal callers keep calling
 * it by name, on the heap signature), and the thunk takes
 * the export flag, the `exportName` and an `exportOf` back-reference
 * naming the body. `declOffsets` names each synthesized thunk's boundary
 * site for the kind-13 record's offset word (absent reads 0). Returns the
 * number of thunks synthesized — 0 when the mode is off or no export
 * carries a flat shape, which leaves every byte of the module exactly as
 * the heap form built it.
 */
export function injectCanonicalThunks(
  ir: IrModule,
  mode: "off" | "flat" | undefined,
  declOffsets?: Map<string, number>,
): number {
  if (mode !== "flat") return 0;
  // The mint's registry: every tag the disposal walk reads — the structs
  // and enums, the cells, the handles, the closure layouts, the unboxed-array
  // shapes — plus the builtins' reserved band, which user tags mint above
  // (types.ts's `nextTypeId = 16` law). The mint verifies against this set
  // at mint time, so a wire carrier's tag can never re-issue a tag any
  // already-registered layout holds: the mint-and-verify makes the
  // duplicate unrepresentable at the source, and the walk's first-arm
  // dedupe stays as defense-in-depth.
  const taken = new Set<number>();
  for (const s of ir.structs) taken.add(s.typeId);
  for (const e of ir.enums) taken.add(e.typeId);
  for (const c of ir.cells ?? []) taken.add(c.typeId);
  for (const h of ir.handles ?? []) taken.add(h.typeId);
  for (const c of ir.closures ?? []) taken.add(c.typeId);
  for (const shape of ir.unboxedArrays ?? []) taken.add(shape.tag);
  let nextTypeId = 16;
  const mintTypeId = (): number => {
    while (taken.has(nextTypeId)) nextTypeId += 1;
    const typeId = nextTypeId;
    taken.add(typeId);
    if (typeId > TYPE_TAG_LOW_MASK) {
      throw new Error(`type id budget exhausted (${typeId} > ${TYPE_TAG_LOW_MASK}): the packed enum tag law caps a program at 65536 registered types`);
    }
    return typeId;
  };
  const exports = ir.funcs.filter((fn) => fn.exported === true);
  let count = 0;
  for (const fn of exports) {
    const paramPlans = fn.params.map((p) => planShape(p.type));
    const resultPlan: ShapePlan = fn.wasmRet === "none" ? { kind: "keep" } : planShape(fn.retType);
    const flat = paramPlans.some((p) => p.kind === "flat") || resultPlan.kind === "flat";
    if (!flat) continue;
    const synth = new ThunkSynth(ir, fn, paramPlans, resultPlan, mintTypeId, declOffsets?.get(fn.name) ?? 0);
    const thunk = synth.synthesize();
    fn.exported = false;
    delete fn.exportName;
    ir.funcs.push(thunk);
    count += 1;
  }
  return count;
}

/**
 * One thunk's synthesis: the wire params, the checks, the body call, and
 * the flat result read. The IR it spells is the lowerer's own pre-RC
 * shape set — allocations, field stores, plain calls, one explicit drop
 * for the result object it reads out — so rc-insert, the balance verifier
 * and every pass between see ordinary code.
 */
class ThunkSynth {
  readonly paramLocals: IrLocal[] = [];
  readonly locals: IrLocal[] = [];
  readonly body: IrInstr[] = [];
  /** The minted return-group types, deduped by key. */
  private readonly groupTypes = new Map<string, StructType>();

  constructor(
    private readonly ir: IrModule,
    private readonly fn: IrFunc,
    private readonly paramPlans: ShapePlan[],
    private readonly resultPlan: ShapePlan,
    private readonly mintTypeId: () => number,
    private readonly declOffset: number,
  ) {}

  /** A fresh scalar temp local. */
  private tempScalar(wasm: IrWasmType, type: RhoType = I32): number {
    const local: IrLocal = { index: this.locals.length, type, wasm, heap: false, isParam: false, isTemp: true };
    this.locals.push(local);
    return local.index;
  }

  /** A fresh heap temp local (a constructed composite awaiting its call). */
  private tempHeap(type: RhoType): number {
    const local: IrLocal = { index: this.locals.length, type, wasm: "i32", heap: true, isParam: false, isTemp: true };
    this.locals.push(local);
    return local.index;
  }

  /**
   * A fresh group temp local (an inline group awaiting its call): the
   * emitter assigns one wasm slot per member, exactly the lowerer's own
   * group locals — the call's argument expansion and the multi-value
   * result collection speak the member widths from the type, never the
   * placeholder.
   */
  private tempGroup(type: RhoType): number {
    const local: IrLocal = { index: this.locals.length, type, wasm: "i32", heap: false, isParam: false, isTemp: true };
    this.locals.push(local);
    return local.index;
  }

  private constI32(value: number): number {
    const dst = this.tempScalar("i32");
    this.body.push({ k: "const", dst, wasm: "i32", value });
    return dst;
  }

  private binop(op: string, wasm: IrWasmType, lhs: number, rhs: number): number {
    const dst = this.tempScalar(wasm);
    this.body.push({ k: "binop", dst, op: op as never, wasm, lhs, rhs });
    return dst;
  }

  /**
   * The kind-13 door: `if bad { __rho_trap(13, value, bound, offset, 0,
   * 0) }`. `value` carries the offending word (the out-of-range scalar,
   * the tag outside the declared set, or the span's start) and `bound`
   * the refused bound (the range top, the declared variant count, or the
   * refused byte length) — the spec chapter 3 kind-13 row's two operands.
   * `offset` names the boundary declaration when the synthesis knows one.
   */
  private trap13(value: number, bound: number, bad: number): void {
    const kind = this.constI32(TRAP_KIND_BOUNDARY_SPAN);
    const off = this.constI32(this.declOffset);
    const zero = this.constI32(0);
    this.body.push({
      k: "if",
      cond: bad,
      then: [{ k: "call", func: "__rho_trap", args: [kind, value, bound, off, zero, zero] }],
      else: [],
    });
  }

  /** One narrow scalar's range check (nothing for a full-width scalar). */
  private rangeCheck(v: number, type: PrimType): void {
    const name = type.name;
    if (name === "char") {
      // Outside 0..0x10FFFF, or inside the surrogate span: the two checks
      // the JS path's scalar validation makes, spelled over unsigned words.
      const hi = this.constI32(CHAR_MAX);
      const over = this.binop("gt_u", "i32", v, hi);
      const lo = this.constI32(CHAR_SURROGATE_LO);
      const rel = this.binop("sub", "i32", v, lo);
      const span = this.constI32(CHAR_SURROGATE_SPAN);
      const inSurrogate = this.binop("lt_u", "i32", rel, span);
      const bad = this.binop("or", "i32", over, inSurrogate);
      this.trap13(v, hi, bad);
      return;
    }
    const check = RANGE_CHECKS.get(name);
    if (check === undefined) return;
    const bound = this.constI32(check.bound);
    let bad = this.binop(check.op, "i32", v, bound);
    if (check.low !== undefined) {
      const low = this.constI32(check.low);
      const badLow = this.binop("lt", "i32", v, low);
      const both = this.binop("or", "i32", bad, badLow);
      bad = both;
    }
    this.trap13(v, bound, bad);
  }

  /**
   * The span check over one host-handed pointer: with `spanLen` a local
   * carrying the span's byte length, the refusal fires when the length
   * alone passes the memory's end, or when the start lands past
   * `end - len` — the two-sided unsigned form that is exact at every
   * extreme (neither a huge length wrapping `start + len` below the end
   * nor a start past the end slips through).
   */
  private spanCheck(start: number, spanLen: number): void {
    const pages = this.tempScalar("i32");
    this.body.push({ k: "call", dst: pages, func: "rho_raw_mem_size", args: [] });
    const end = this.binop("shl", "i32", pages, this.constI32(16));
    const lenOver = this.binop("gt_u", "i32", spanLen, end);
    const room = this.binop("sub", "i32", end, spanLen);
    const startOver = this.binop("gt_u", "i32", start, room);
    const bad = this.binop("or", "i32", lenOver, startOver);
    this.trap13(start, spanLen, bad);
  }

  /** The rich parameter's span law: the object header, then the payload span. */
  private richSpanCheck(ptr: number, rich: RichKind): void {
    // The pointer rides a BORROWED copy for the checks: a heap local never
    // feeds plain arithmetic (the ownership law), so the address reads go
    // through the untracked view the borrowed load spells.
    const addr = this.tempScalar("i32");
    this.body.push({ k: "loadLocal", dst: addr, src: ptr, wasm: "i32", borrow: true });
    // The header: 24 bytes for every kind (a string's header carries the
    // side-index slot at +20, so its payload begins at +24 and the length
    // counts it — the header check is the 24 bytes; the payload span below
    // adds the length).
    const headerLen = this.constI32(24);
    this.spanCheck(addr, headerLen);
    const len = this.load32(this.addTo(addr, 12));
    if (rich.kind === "string") {
      // The bytes at ptr+24: the span is the length itself, the start
      // ptr+24 — checked as one span before the first byte of a read.
      const start = this.addTo(addr, 24);
      this.spanCheck(start, len);
      return;
    }
    const data = this.load32(this.addTo(addr, 20));
    if (rich.width === 1) {
      this.spanCheck(data, len);
      return;
    }
    const width = this.constI32(rich.width);
    const bytes = this.binop("mul", "i32", len, width);
    this.spanCheck(data, bytes);
  }

  /** `start + constant`, as an IR temp. */
  private addTo(base: number, delta: number): number {
    const d = this.constI32(delta);
    return this.binop("add", "i32", base, d);
  }

  /** Load one i32 word through the raw inline (the header reads). */
  private load32(addr: number): number {
    const dst = this.tempScalar("i32");
    this.body.push({ k: "call", dst, func: "rho_raw_load32", args: [addr] });
    return dst;
  }

  /**
   * The minted return-group type for a flat result: an anonymous value
   * struct with one field per wire slot (the tag first for an enum), laid
   * out by the ordinary field layout — the group machinery's own member
   * law. Deduped per export, so two exports of one shape share nothing
   * and one export's group def is pushed exactly once. The tag comes from
   * the injection's mint-and-verify, so it never re-issues a tag any
   * already-registered layout holds.
   */
  private groupType(members: PrimType[], key: string): StructType {
    const existing = this.groupTypes.get(key);
    if (existing !== undefined) return existing;
    const typeId = this.mintTypeId();
    const def: StructDef = layoutStructFields(
      members.map((t, i) => ({ name: String(i), type: t, nameSpan: ZERO_SPAN })),
      typeId,
    );
    def.name = key;
    def.nameSpan = ZERO_SPAN;
    def.value = true;
    this.ir.structs.push(def);
    const type: StructType = { kind: "struct", def };
    this.groupTypes.set(key, type);
    return type;
  }

  /** Mint the return group's slot member list, enum results leading with the tag. */
  private resultMembers(flatSlots: FlatSlot[], isEnum: boolean): PrimType[] {
    const members: PrimType[] = isEnum ? [I32] : [];
    for (const s of flatSlots) members.push(s.type);
    return members;
  }

  synthesize(): IrFunc {
    const fn = this.fn;
    const exportName = fn.exportName ?? fn.name;
    // The wire params: the flat shapes expand to slots, everything else
    // mirrors the body's own parameter (a heap param transfers ownership
    // through the call exactly as the lowerer's argument passing does).
    interface WireParam {
      local: number;
      plan: ShapePlan;
      /** The flat shapes' wire slot locals (the first carries the enum's tag). */
      slots: number[];
      /** The body parameter's index in the original signature. */
      index: number;
    }
    const wire: WireParam[] = [];
    for (let i = 0; i < fn.params.length; i++) {
      const bodyParam = fn.params[i]!;
      const plan = this.paramPlans[i]!;
      if (plan.kind === "keep") {
        const local: IrLocal = {
          index: this.locals.length,
          type: bodyParam.type,
          wasm: bodyParam.wasm,
          heap: bodyParam.heap,
          isParam: true,
          isTemp: false,
        };
        this.locals.push(local);
        this.paramLocals.push(local);
        wire.push({ local: local.index, plan, slots: [local.index], index: i });
        continue;
      }
      const slots: number[] = [];
      const bodyType = bodyParam.type;
      if (bodyType.kind === "enum") {
        // The tag word leads: one i32 the checks range over, before the
        // payload slots (slot j of the wire = payload slot j-1).
        const tag: IrLocal = {
          index: this.locals.length,
          type: I32,
          wasm: "i32",
          heap: false,
          isParam: true,
          isTemp: false,
        };
        this.locals.push(tag);
        this.paramLocals.push(tag);
        slots.push(tag.index);
      }
      for (const s of plan.slots) {
        const local: IrLocal = {
          index: this.locals.length,
          type: s.type,
          wasm: s.wasm,
          heap: false,
          isParam: true,
          isTemp: false,
        };
        this.locals.push(local);
        this.paramLocals.push(local);
        slots.push(local.index);
      }
      wire.push({ local: slots[0]!, plan, slots, index: i });
    }

    // The checks, in signature order — before anything constructs or calls.
    for (const w of wire) {
      if (w.plan.kind === "keep") {
        if (w.plan.rich !== undefined) this.richSpanCheck(w.local, w.plan.rich);
        continue;
      }
      const slots = w.slots;
      const plan = w.plan;
      const type = fn.params[w.index]!.type;
      if (type.kind === "enum") {
        // The tag: outside the declared set refuses with the count as the
        // refused bound. The slots then take their own range checks — a
        // wire slot's type is declared, and garbage in a slot the chosen
        // variant ignores is still garbage that crossed the boundary.
        const tag = slots[0]!;
        const count = this.constI32(type.def.variants.length);
        const over = this.binop("ge_u", "i32", tag, count);
        this.trap13(tag, count, over);
        for (let j = 1; j < slots.length; j++) this.rangeCheck(slots[j]!, plan.kind === "flat" ? plan.slots[j - 1]!.type : I32);
      } else {
        for (let j = 0; j < slots.length; j++) this.rangeCheck(slots[j]!, plan.kind === "flat" ? plan.slots[j]!.type : I32);
      }
    }

    // The construction + call: flat params build their composites (an
    // inline group assembles member-wise into its own group temp — no heap
    // object, the group's own representation is the flat expansion), keep
    // params pass through, and the body runs on its own heap signature.
    const callArgs: number[] = [];
    for (const w of wire) {
      const bodyParam = fn.params[w.index]!;
      const plan = w.plan;
      if (plan.kind === "keep") {
        callArgs.push(w.local);
        continue;
      }
      const slots = w.slots;
      if (isGroupType(bodyParam.type)) {
        // The wire slots ARE the body's member words: one groupInit copies
        // them into the group temp member by member (the tag leads for an
        // inline enum — member 0 — and the payload words follow in the
        // member order the flat plan spelled). The slot locals' declared
        // types are the member types themselves (both sides read the same
        // member layout), so no width cast rides the copy.
        const members =
          bodyParam.type.kind === "enum"
            ? inlineEnumMembers((bodyParam.type as EnumType).def)
            : valueStructMembers((bodyParam.type as StructType).def);
        const dst = this.tempGroup(bodyParam.type);
        this.body.push({
          k: "groupInit",
          dst,
          fields: members.map((m, j) => ({ src: slots[j]!, wasm: m.wasm as IrWasmType })),
        });
        callArgs.push(dst);
        continue;
      }
      if (bodyParam.type.kind === "struct") {
        const def = bodyParam.type.def;
        const dst = this.tempHeap(bodyParam.type);
        this.body.push({
          k: "allocStruct",
          dst,
          typeId: def.typeId,
          size: def.size,
          fields: def.fields.map((f, j) => ({ offset: f.offset, src: slots[j]!, wasm: wasmOf(f.type) as IrWasmType })),
        });
        callArgs.push(dst);
      } else {
        // The boxed enum: the tag picks the variant; each arm allocates
        // its own layout from the wire slots (positionally uniform, so
        // slot j feeds slot j). The tag check above refused every value
        // past the last arm, so the final arm is the else.
        const def: EnumDef = (bodyParam.type as EnumType).def;
        const carrier = this.tempHeap(bodyParam.type);
        this.body.push({ k: "declareLocal", local: carrier });
        const build = (vi: number): IrInstr[] => {
          const variant = def.variants[vi]!;
          const dst = this.tempHeap(bodyParam.type);
          const payloads: IrEnumPayload[] = variant.slots.map((s, j) => ({
            slot: j,
            offset: s.offset,
            src: slots[j + 1]!,
            wasm: wasmOf(s.type) as IrWasmType,
          }));
          return [
            { k: "allocEnum", dst, typeId: def.typeId, size: def.size, variantTag: vi, payloads },
            { k: "storeLocal", dst: carrier, src: dst, wasm: "i32" },
          ];
        };
        let chain: IrInstr[] = build(def.variants.length - 1);
        for (let vi = def.variants.length - 2; vi >= 0; vi--) {
          const tag = slots[0]!;
          const j = this.constI32(vi);
          const eq = this.binop("eq", "i32", tag, j);
          chain = [{ k: "if", cond: eq, then: build(vi), else: chain }];
        }
        this.body.push(...chain);
        callArgs.push(carrier);
      }
    }

    // The call: its result lands in one temp — a heap temp for a heap
    // value (the RC pass homes it in the thunk's frame; the return hands
    // the ownership to the host), a scalar temp otherwise, a group temp
    // for an inline group (the multi-value answer collects member-wise) —
    // and the flat result's pointer is what the read below walks.
    const resultLocal =
      fn.wasmRet === "none"
        ? undefined
        : this.resultPlan.kind === "flat"
          ? isGroupType(fn.retType)
            ? this.tempGroup(fn.retType)
            : this.tempHeap(fn.retType)
          : fn.retType.kind === "prim" && !fn.retType.heap
            ? this.tempScalar(fn.wasmRet as IrWasmType, fn.retType)
            : this.tempHeap(fn.retType);
    this.body.push({
      k: "call",
      ...(resultLocal !== undefined ? { dst: resultLocal } : {}),
      func: fn.name,
      args: callArgs,
    });

    // The result: the keep forms return the call's own value; an inline
    // group result returns the collected group itself (the body's member
    // words ARE the flat expansion — nothing to read out or release); the
    // other flat forms read the object out slot by slot, release it, and
    // return the minted group.
    let retType = fn.retType;
    let wasmRet: IrFunc["wasmRet"] = fn.wasmRet;
    if (this.resultPlan.kind === "flat" && resultLocal !== undefined && !isGroupType(fn.retType)) {
      const isEnum = fn.retType.kind === "enum";
      const members = this.resultMembers(this.resultPlan.slots, isEnum);
      const key = `${exportName}::ret`;
      const groupType = this.groupType(members, key);
      const memberLocals = members.map((t) => this.tempScalar(wasmOf(t) as IrWasmType, t));
      if (isEnum) {
        const def: EnumDef = (fn.retType as EnumType).def;
        const tag = this.tempScalar("i32");
        this.body.push({ k: "enumTag", dst: tag, local: resultLocal });
        const count = this.constI32(def.variants.length);
        const over = this.binop("ge_u", "i32", tag, count);
        this.trap13(tag, count, over);
        this.body.push({ k: "storeLocal", dst: memberLocals[0]!, src: tag, wasm: "i32" });
        // The slots: positionally uniform, one offset table serves every
        // variant — read at the first variant that carries each slot.
        for (let j = 0; j < this.resultPlan.slots.length; j++) {
          let offset = 12;
          for (const v of def.variants) {
            const s = v.slots[j];
            if (s !== undefined) {
              offset = s.offset;
              break;
            }
          }
          const dst = memberLocals[j + 1]!;
          this.body.push({
            k: "loadField",
            dst,
            local: resultLocal,
            offset,
            wasm: wasmOf(members[j + 1]!) as IrWasmType,
            heap: false,
          });
        }
      } else {
        const def = (fn.retType as StructType).def;
        for (let j = 0; j < this.resultPlan.slots.length; j++) {
          const field = def.fields[j]!;
          this.body.push({
            k: "loadField",
            dst: memberLocals[j]!,
            local: resultLocal,
            offset: field.offset,
            wasm: wasmOf(field.type) as IrWasmType,
            heap: false,
          });
        }
      }
      this.body.push({ k: "drop", local: resultLocal });
      const group = {
        index: this.locals.length,
        type: groupType,
        wasm: "i32",
        heap: false,
        isParam: false,
        isTemp: true,
      } as IrLocal;
      this.locals.push(group);
      this.body.push({
        k: "groupInit",
        dst: group.index,
        fields: memberLocals.map((src, j) => ({ src, wasm: wasmOf(members[j]!) as IrWasmType })),
      });
      this.body.push({ k: "return", src: group.index });
      retType = groupType;
      wasmRet = "i32";
    } else if (fn.wasmRet !== "none") {
      this.body.push({ k: "return", src: resultLocal! });
    }

    return {
      name: `$canon.${exportName}`,
      params: this.paramLocals,
      locals: this.locals,
      retType,
      wasmRet,
      body: this.body,
      exported: true,
      exportName,
      exportOf: fn.name,
    };
  }
}
