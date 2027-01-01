/**
 * Type representations for the rho type checker.
 * Nominal typing: struct and enum types are identified by their declaration object.
 */

import { Span } from "./span.js";
import { groupArrayLayoutOfEnum, unboxedStructLayout } from "./grouparray.js";

/** Wasm value representations used for rho types. */
export type WasmVal = "i32" | "i64" | "f32" | "f64" | "v128";

export type PrimName =
  | "i32"
  | "i64"
  | "f32"
  | "f64"
  | "bool"
  | "byte"
  | "u32"
  | "u16"
  | "u64"
  | "i8"
  | "i16"
  | "char"
  | "f16"
  | "bf16"
  | "string"
  | "unit"
  | "v128"
  | "f32x4"
  | "i32x4"
  | "f64x2"
  | "i64x2"
  | "i16x8"
  | "i8x16";

export interface FieldLayout {
  name: string;
  type: RhoType;
  offset: number;
  align: number;
  size: number;
  heap: boolean;
  weak?: boolean;
}

export interface UnboxedArrayShape {
  /** The array object's runtime tag (the disposal walk's branch key). */
  tag: number;
  /** Byte stride between elements. */
  stride: number;
  /** The helper-name suffix the family bodies parse. */
  suffix: string;
  /** Each handle word's byte offset inside ONE element (the RC walk's member list). */
  handleElementOffsets: number[];
  /** Each member's byte offset in the boxed struct object. */
  boxedOffsets: number[];
  /** Each member's boxed byte width. */
  boxedWidths: number[];
  /** The boxed twin's type tag (get/pop allocate it). */
  structTypeId: number;
  /** The boxed twin's aligned byte size (the allocation request). */
  structSize: number;
  /**
   * The spliced guarded-group members (the `Member.val: Json` shape): for
   * each, the element offsets of the nested TAG word and the guarded handle
   * word, plus the mask. The disposal walk's per-shape branch releases the
   * handle word under `(mask >> tag) & 1`.
   */
  nestedGuards: { tagOffset: number; offset: number; mask: number; wide: boolean }[];
}

/**
 * One guarded-group-array shape: an `Array[E]` whose element E is an inline
 * enum with heap-handle payload slots (see `inlineEnumGuardSlots`). The
 * disposal walk's per-shape branch reads the element's tag word and releases
 * each guarded handle word whose variant bit the mask names — the
 * unboxed-struct arrays' element law under the tag guard.
 */
export interface GuardedGroupArrayShape {
  /** The array object's runtime tag (the disposal walk's branch key). */
  tag: number;
  /** Byte stride between elements. */
  stride: number;
  /** The helper-name suffix the family bodies parse. */
  suffix: string;
  /** The element's tag word's byte offset (the guard reads it per element). */
  tagOffset: number;
  /** One row per guarded handle word: its element offset, the variant mask, and whether the slot is 8 bytes (the pointer rides the low word). */
  guardMembers: { offset: number; mask: number; wide: boolean }[];
}

export interface StructDef {
  kind: "struct";
  name: string;
  nameSpan: Span;
  fields: FieldLayout[];
  size: number;
  typeId: number;
  /**
   * True for a `#[export]`-annotated `pub` struct of the root module: the
   * type is part of the compiled module's host surface — JavaScript can
   * construct it (the emitter records its shape in the `rho_abi_types`
   * section and roots the type's `impl Drop` hook, which a host-side
   * `rho_abi_free` dispatches through even when no reachable code allocates
   * the struct). Annotated types of imported modules stay unmarked: a
   * program build never re-exports another module's surface.
   */
  exported?: boolean;
  /**
   * True for a compiler-provided type (`Range`): the def materializes on
   * first naming even when only dead code names it, and it is never a user
   * `#[export]` annotation — a value struct cannot cross the host boundary
   * (E0220). The emitter roots its ABI row and boundary helpers only while
   * reachable code still mentions the type.
   */
  provided?: boolean;
  /**
   * True when the exported struct's face is the HANDLE face
   * (`#[export(handle)]`, or the explicit mode's default for a struct with
   * `pub` inherent methods): the type's instances cross as live handles — a
   * pointer the host class holds across calls and releases once through the
   * handle surface's release door — and the type's `pub` inherent methods
   * join the boundary as the class's methods (the `rho_abi` section's method
   * table spells them). The value face (`#[export(value)]`, or the plain
   * annotated struct without methods) keeps the by-value crossing only.
   */
  exportHandle?: boolean;
  /**
   * For a monomorphized instantiation of a user-generic struct: the bare
   * declared name (`Pair` for `Pair[i32, string]`). Undefined on concrete
   * structs. `name` itself carries the canonical mangled key with arguments.
   */
  genericBase?: string;
  /** Concrete type arguments of the instantiation, parallel to the params. */
  typeArgs?: RhoType[];
  /**
   * The constant arguments of the instantiation at the declaration's `const`
   * parameter positions, parallel to the params (`undefined` at every plain
   * type position, the folded constant at each const position). Present only
   * when the declaration takes const parameters; the const positions of
   * `typeArgs` carry the declared scalar type beside them. Two instantiations
   * that differ only in a constant argument are two DEFS — the mangled key
   * spells the value (`Mat[3, 4]` vs `Mat[4, 3]`) — so type identity, and
   * therefore every law downstream, distinguishes them.
   */
  constArgs?: (ConstArgValue | undefined)[];
  /**
   * True for tuple types: anonymous fixed-size product types written
   * `(T1, T2, ...)`. A tuple IS a struct in every pass that follows — same
   * heap layout, same RC treatment, same drop dispatch — with positional
   * fields named `"0"`, `"1"`, ... and no user-writable name. `name` holds
   * the canonical spelling (`"(i32, string)"`), which is also the key the
   * type is interned under.
   */
  isTuple?: boolean;
  /**
   * True for a `value struct` — the inline, unboxed user struct. The def
   * carries the FIELD LAYOUT of the group (names, per-member byte offsets,
   * types), but no value of this type is ever a heap object: `isHeap` is
   * false, so the RC pass, the disposal walk and the leak counter see
   * nothing. A value rides one wasm local per scalar member, laid out by
   * `valueStructMembers` in field-declaration order — the order the
   * parameter ABI flattens too (`flattenWasmParams`), and the order every
   * copy goes in. A value struct may still be a FIELD of a heap object: the
   * containing object embeds the members inline at the field's offset, laid
   * out by the same alignment rules (`sizeOfType`/`alignOfType` answer the
   * group's packed size and alignment there).
   */
  value?: boolean;
  /**
   * The mangled name of the struct's `Drop` hook (`Node__drop`), present only
   * when a concrete `impl Drop for Node { fn drop(mut self) { ... } }` was
   * checked. The emit stage reads it two ways: the disposal walk inside
   * `rho_drop` calls the hook with the dying block's pointer the moment the
   * strong count reaches zero — BEFORE the heap fields are disposed and the
   * block returns to its free list, so the body can still read its own
   * fields — and the dead-code walk roots the hook at every reachable
   * `allocStruct` of the struct (the hook is dispatched by the runtime, so
   * no IR call edge can vouch for it). Value structs, enums and the
   * compiler's cells never carry one (E0233 refuses the impls).
   */
  dropFunc?: string;
  /**
   * The runtime type tag of the `Array[T]` objects whose elements store this
   * struct's fields INLINE (the unboxed-element lever, `grouparray.ts`'s
   * unboxedStructLayout law): minted once per qualifying concrete struct at
   * the first `Array[S]` mention, `undefined` on every struct the boxed
   * pointer-array law keeps. The tag names the disposal walk's unboxed
   * branch — the walk releases each element's heap-field handles and
   * recycles the buffer at `cap * stride` — so it must be distinct from the
   * plain array tags and from every other registered type.
   */
  unboxedArrayTag?: number;
  /**
   * Present only on a fixed-array type `[T; N]`. A fixed array IS an inline
   * group of N same-typed members: the def is an anonymous VALUE struct  
   * (see `value`) whose positional fields "0".."N-1" all carry the element
   * type — so every group mechanism (`valueStructMembers`' flat member list,
   * the byte offsets when the array is a field of a containing object,
   * `flattenWasmParams`'s parameter ABI, the groupInit/groupGet/groupSet IR
   * shapes, the emitter's slot expansion) applies unchanged, and two
   * occurrences of `[T; N]` share one interned def (nominal identity). The
   * element type and length ride here so the checker's index law and the
   * lowerer's element reads never re-parse the name. No value of this type
   * is ever a heap object; the marker never coexists with a user
   * declaration (the printed name `[T; N]` is not spellable as an
   * identifier, so no surface form can reach the def's field names or
   * impls).
   */
  fixArray?: { elem: RhoType; n: number };
  /**
   * Present only on a slice type `Slice[T]`. A slice IS an inline group of
   * exactly three i32 members — (owner, start, len), the borrowing view over
   * an `Array[T]`/`Bytes` region — so the def is an anonymous VALUE struct
   * (see `value`) with three fixed fields, and every group mechanism
   * (`valueStructMembers`' flat member list, `flattenWasmParams`'s parameter
   * ABI, the groupInit/groupGet/groupSet IR shapes, the emitter's slot
   * expansion, plain member copies for assignment and argument passing)
   * applies unchanged. Two occurrences of `Slice[T]` share one interned def
   * (nominal identity). The element type rides here so the checker's
   * element law and the lowerer's element reads never re-parse the name. No
   * value of this type is ever a heap object, and no surface form can reach
   * the def's field names: field access, struct literals and impls naming a
   * slice are refused in the checker (the view's surface is creation,
   * `len()`, element access, re-slicing and `for v in s` — nothing else).
   */
  slice?: { elem: RhoType };
  /**
   * The packed-struct VIEW marker (`View[Vertex]` — `Vertex.view(bytes,
   * byteOffset)`'s answer): a borrowing two-word group over a `Bytes`
   * region. `elem` is the `#[repr(packed)]` struct the view reads and
   * writes; the view VALUE is two i32 words — the region's data pointer
   * and the view's byte offset — so every group mechanism answers for it
   * (one local per word, the parameter ABI flattening, plain member copies
   * on assignment), and a field access on the view compiles to a memory
   * read/write at `data + offset + fieldOffset` through the elem's PACKED
   * offsets. Like a slice, the view is never a heap object, never
   * allocates, and carries no RC.
   */
  view?: { elem: RhoType };
  /**
   * The future marker: an async fn's call value — the state-machine frame
   * the async lowering allocates (`Future$<fnName>` internally). `result`
   * is the fn's declared return type, the value `await` delivers. The
   * frame's fields are the machine's own representation, never surface:
   * the checker refuses field access on a future (the async surface is
   * `await f` and `cancelled(f)`), and the DISPLAY spelling every
   * user-facing surface prints is `Future[result]` — the designed async
   * type name, never the internal `Future$<name>` mangled form. No source
   * spelling exists for the type: a future is obtained only from an async
   * fn's call.
   */
  future?: { result: RhoType };
  /**
   * True for `#[repr(packed)]` — the packed memory layout: fields in
   * declaration order at their byte widths, no padding, little-endian (the
   * wasm law), alignment 1. Implies `value`: the value rides the same flat
   * scalar wasm locals as every group (the locals law never packs — one
   * local per scalar member), and only the MEMORY placement differs —
   * `valueStructMembers` lays this def's members out byte-packed (a `u16`
   * member at a 2-byte span, offsets cumulative with no alignment), so every
   * memory read of the group (a heap field's span, a fixed array's stride,
   * an array element, a view) speaks the packed offsets. The eligibility law
   * is the value struct's tightened: every field is a scalar, a fixed array
   * over packed-legal elements, or another packed struct — never a heap
   * type. A fixed array over a packed element is itself packed (its
   * anonymous def carries the flag too), so `[Vertex; 3]` stores three
   * 12-byte elements, not three word-slotted groups.
   */
  packed?: boolean;
  /**
   * Lazy name -> field-index memo over `fields`, built on first lookup by
   * `structFieldIndex`. Struct literals address fields by index and never
   * consult it, so the common small struct stays
   * allocation-free until something actually looks a field up by name. The
   * field list never changes after layout, so the memo never goes stale.
   */
  byName?: Map<string, number>;
  /**
   * Lazy byte-offset -> field memo over `fields`, built on first lookup by
   * `fieldAtOffset`. The RC passes ask which field a `storeField` targets
   * from the instruction's offset alone; the memo turns that per-store linear
   * scan into an O(1) lookup on wide structs. First-occurrence semantics
   * match `fields.find(f => f.offset === offset)`. The field list never
   * changes after layout, so the memo never goes stale.
   */
  byOffset?: Map<number, FieldLayout>;
}

/** Storage of one payload slot inside an enum variant. */
export interface VariantSlotLayout {
  /** Payload type stored in this slot. */
  type: RhoType;
  /** Byte offset from the object start (payload slots begin at +12: the variant rides the tag word). */
  offset: number;
  align: number;
  size: number;
  /** Whether the slot holds a reference-counted heap value. */
  heap: boolean;
  /** Whether the slot holds a weak reference (implies heap). */
  weak: boolean;
}

/** Storage of one payload slot inside an enum variant. */
export interface VariantSlotLayout {
  /** Payload type stored in this slot. */
  type: RhoType;
  /** Byte offset from the object start (payload slots begin at +12: the variant rides the tag word). */
  offset: number;
  align: number;
  size: number;
  /** Whether the slot holds a reference-counted heap value. */
  heap: boolean;
  /** Whether the slot holds a weak reference (implies heap). */
  weak: boolean;
}

export interface VariantLayout {
  name: string;
  /** Payload types in declaration order; empty for payload-less variants. */
  payloads: RhoType[];
  /** Per-slot storage layout, parallel to `payloads`. */
  slots: VariantSlotLayout[];
}

export interface EnumDef {
  kind: "enum";
  name: string;
  nameSpan: Span;
  variants: VariantLayout[];
  size: number;
  typeId: number;
  /**
   * True for a `#[export]`-annotated `pub` enum of the root module — the
   * same host-surface law the struct flag carries: the emitter records the
   * enum's shape in the `rho_abi_types` section so JavaScript can construct
   * its variants. Annotated types of imported modules stay unmarked.
   */
  exported?: boolean;
  /**
   * The INLINE layout law: set when every variant payload is a non-heap type
   * (scalars, value structs and tuples, and — recursively — other inline
   * enums) and the widest variant's flattened payload fits two wasm words.
   * An inline enum's value is a GROUP of scalar locals — one tag word at
   * member 0, then the payload words of the widest layout (`inlineEnumMembers`)
   * — copied by value, never allocated, never counted by RC. Locals,
   * parameters, returns (the multi-value ABI flattens the group), heap-struct
   * fields (embedded words) and the group placements (tuples, fixed arrays,
   * value structs) carry it; dynamic collections and closure captures refuse
   * it (the boxed alternative stays available through a plain struct). An
   * enum with any heap payload — or a variant too wide for the two-word
   * budget — keeps this flag unset and stays on the boxed layout: a pointer
   * value, RC-managed, its payload slots at +12 (non-heap group payloads
   * embed member-wise in those slots).
   */
  inline?: boolean;
  /**
   * The nullable-pointer niche law (`lab/notes/option-niche-design.md`): set
   * ONLY on a compiler-provided `Option[heapT]` instantiation whose payload
   * type's own value domain excludes 0 — see `enumNicheQualifies`. The word
   * that carried the wrapper pointer carries the PAYLOAD pointer instead:
   * 0 is None, the bare pointee is Some. Every position keeps its word
   * width and `isHeap` stays true (the value is a counted pointer-or-null
   * word — every slot-walk law keeps walking it, and the RC helpers are
   * already null-safe end to end), so nothing outside the three IR-op emit
   * cases (`allocEnum`/`enumTag`/`loadPayload`), the static-pool Some fold,
   * the weak-upgrade twin and the boundary declension reads this flag. A
   * niche def never allocates: its drop-walk arm and `rho_weak_drop` size
   * entry are dead density the emitter skips. Computed at the instantiation's
   * own definition site (`getOrCreateOption`), the one place the Option
   * framing is minted — a user generic enum never stamps, and the payload
   * def is laid out before the Option instantiates, so the recursion reads
   * only already-complete defs. The guarded-enum lever never sees this flag
   * on a qualifying shape: `Option`/`Result` instances (niche or boxed) stay
   * outside the guarded inline families through the machinery knob, so the
   * niche repr and the guarded inline layout never share a def.
   */
  niche?: boolean;
  /**
   * The runtime type tag of the `Array[E]` objects whose element E is a
   * GUARDED inline enum — an inline layout whose payload slots include heap
   * handles (`inlineEnumGuardSlots` answers non-empty): every element's
   * handle words release under the variant-tag guard when the array dies
   * (the disposal walk's per-shape branch, the unboxed-struct arrays' law at
   * the element stride). Minted once per qualifying concrete enum at the
   * first `Array[E]` mention (the checker's choke point, exactly the
   * struct law's minting), `undefined` on every enum the law keeps on the
   * plain group or boxed families. The tag must be distinct from the plain
   * array tags and from every other registered type — the walk dispatches
   * on it.
   */
  guardedArrayTag?: number;
  /**
   * For an on-demand instantiation of a generic enum: the bare declared name.
   * `"Option"` / `"Result"` for the built-ins; a user generic enum puts its
   * declared name here (`Tree` for `Tree[i32]`). Undefined on concrete enums.
   */
  genericBase?: string;
  /** Concrete type arguments of the instantiation, parallel to the params. */
  typeArgs?: RhoType[];
  /** The constant arguments of the instantiation — see StructDef.constArgs. */
  constArgs?: (ConstArgValue | undefined)[];
  /**
   * Lazy variant-name -> variant-index memo over `variants`, built on first
   * lookup by `enumVariantIndex`. Variant patterns and constructors resolve
   * by name; the memo turns the per-resolution linear scan into an O(1)
   * lookup, so a match or constructor set over every variant is linear
   * instead of quadratic. The variant list never changes after layout, so
   * the memo never goes stale.
   */
  variantByName?: Map<string, number>;
}

/**
 * One folded constant argument at a `const` parameter position: the
 * declared scalar type (an integer width, `bool` or `char` — the families
 * whose values have bit-exact identities a type system can pin) and the
 * compile-time value (`number` for the widths that fit one exactly, `bigint`
 * for the 64-bit families, `boolean` for `bool`). The mangled key spells it
 * through `constArgText`.
 */
export interface ConstArgValue {
  type: PrimType;
  value: number | bigint | boolean;
}

/** The spelling a constant argument prints with in keys and diagnostics. */
export function constArgText(v: ConstArgValue): string {
  if (typeof v.value === "boolean") return v.value ? "true" : "false";
  return String(v.value);
}

/**
 * The value an unpinned const parameter recovery-binds to when a refusal has
 * already named the real problem and the instantiation must still form: one
 * lawful carry value of the parameter's own family (1, `true`, `'a'`), never
 * 0 — a fixed-array length folds against this binding inside the recovered
 * instantiation, and 0 would fold one into the zero-length refusal (E0213)
 * the recovery must not earn. The honest diagnostic is the one that sent the
 * walk here.
 */
export function constRecoveryValue(type: PrimType): number | bigint | boolean {
  if (type.name === "bool") return true;
  if (type.name === "char") return 97;
  return 1;
}

/**
 * Whether a primitive names a family a `const` parameter may declare: the
 * integer widths (every value identity is the bit pattern) plus `bool` and
 * `char`. Floats refuse (a float's bit pattern is not its value — the same
 * reading the Map key-type law holds), and so do strings (heap references
 * have no compile-time identity).
 */
export function isConstScalarName(name: PrimName): boolean {
  switch (name) {
    case "i32":
    case "i64":
    case "byte":
    case "u32":
    case "u16":
    case "u64":
    case "i8":
    case "i16":
    case "bool":
    case "char":
      return true;
    default:
      return false;
  }
}

export type RhoType =
  | PrimType
  | StructType
  | EnumType
  | HandleType
  | WeakType
  | ArrayType
  | BytesType
  | MapType
  | SetType
  | FnType
  | DynType
  | ErrorRhoType;

/**
 * An opaque host-object handle: the value of an `extern "ns" type Name;`
 * or `extern "ns" class Name { ... }` declaration (the opaque-handle
 * law). A value is one reference-counted heap object —
 * strong/weak RC at +0/+4, the runtime type tag at +8, the namespace
 * index at +12, the host's object-table id at +16 (size 20) — holding an
 * id into the host's object table, so a host GC sees the JS object for
 * exactly as long as some rho binding does. The type is nominal (interned
 * per declaration), its values cross the host boundary as the object
 * pointer everywhere (the wire is the id word the host reads at +16), and
 * it is a capability: no `clone`, equality by the (namespace, id) pair
 * — one word compare on the id, since a declaration is one namespace —
 * and members only through the class's declared surface.
 */
export interface HandleType {
  kind: "handle";
  def: HandleDef;
}

/**
 * The runtime def behind a handle declaration: the type tag the drop walk
 * dispatches on (its branch releases the host table's id through the
 * module's `rho.js_release` import) and the identity the nominal compares
 * use. `nsIndex` is assigned at module assembly (the section's namespace
 * table rank), never at declaration time — the declaration order of
 * namespaces across the whole module decides it.
 */
export interface HandleDef {
  kind: "handle";
  typeId: number;
  /** The `extern "..."` namespace, exactly as written between the quotes. */
  ns: string;
  /**
   * The namespace's rank in the module's table (the sorted set of the
   * module's handle namespaces) — assigned at module assembly, written
   * into the object's namespace word and the section's edges. The
   * declaration-time value is a placeholder.
   */
  nsIndex: number;
  /** The declared type name. */
  name: string;
  /** The object's byte size: header 16 + namespace 4 + id 4 = 20. */
  size: number;
  /**
   * True for the BUILTIN `dynamic` handle: a JavaScript value
   * held opaque, no declaration written and no declared member surface —
   * the type is the language's (the checker resolves the name and marks
   * the def used at the first mention), its doors are the synthesized
   * `dynamic.get/set/call/...` imports the host's dynamic bridge serves,
   * and the section records it as the `dynamic` VALUE kind (the
   * extern-handle record names a declaration that does not exist here).
   */
  dynamic?: true;
}

/**
 * A trait object type, written `dyn Trait`. A value is a pointer-sized heap
 * box: header + type tag, a funcref-table slot at +12 naming the first entry
 * of the (concrete type, trait) vtable, and the concrete value as a strong
 * reference at +16. The box is RC-managed like every other heap object;
 * dropping it releases the payload through the ordinary closure-capture drop
 * law (see `TypeContext.dynLayout`). Identity is by trait name; instances are
 * interned by `TypeContext.internDyn`.
 */
export interface DynType {
  kind: "dyn";
  /** The declaring trait's (possibly module-qualified) name. */
  traitName: string;
}

/**
 * A first-class function type, written `(T1, T2) -> R` or `() -> R`.
 * Structural: two function types are equal when their parameter lists and
 * return types are equal element-wise. Values of this type are heap objects
 * (closure environments; see `ClosureDef`), so the type participates in RC.
 * Instances are interned by `TypeContext.internFn`.
 */
export interface FnType {
  kind: "fn";
  params: RhoType[];
  ret: RhoType;
}

/**
 * Layout of a closure object's capture area (one def per distinct capture
 * type list). Closure objects reuse the heap header: strong/weak RC at +0/+4,
 * a runtime type tag at +8 (the `ClosureDef.typeId`), the table slot of the
 * hoisted body at +12, then captures packed from +16 exactly like struct
 * fields (i64/f64 8-aligned). `rho_drop` dispatches on the type tag and
 * releases every heap capture, so this def mirrors a `StructDef` for the
 * drop machinery.
 */
export interface ClosureDef {
  kind: "closure";
  typeId: number;
  /** Capture slots in declaration order; offsets start at +16. */
  captures: FieldLayout[];
  size: number;
}

interface WeakType {
  kind: "weak";
  inner: RhoType;
}

export interface ArrayType {
  kind: "array";
  elem: RhoType;
}

export interface BytesType {
  kind: "bytes";
}

export interface MapType {
  kind: "map";
  key: RhoType;
  val: RhoType;
}

export interface SetType {
  kind: "set";
  elem: RhoType;
}

export interface PrimType {
  kind: "prim";
  name: PrimName;
  wasm: WasmVal | "none";
  heap: boolean;
}

export interface StructType {
  kind: "struct";
  def: StructDef;
}

export interface EnumType {
  kind: "enum";
  def: EnumDef;
}

/** Poison type used for error recovery; suppresses cascading diagnostics. */
interface ErrorRhoType {
  kind: "error";
}

/** Wasm-level representation of a rho type ("none" = no runtime value). */
export function wasmOf(type: RhoType): WasmVal | "none" {
  switch (type.kind) {
    case "prim":
      return type.wasm;
    case "struct":
      // A value struct has no single wasm representation: its value is one
      // local per scalar member (see isValueStruct). The empty group answers
      // "none" — it occupies zero locals, like unit — and a non-empty one
      // answers the "i32" placeholder so every value-flow path treats it as
      // a real value. Nothing may emit code from this answer for a group:
      // the emitter derives each member's width from the member list.
      if (type.def.value === true) {
        return type.def.fields.length === 0 ? "none" : "i32";
      }
      return "i32"; // heap pointers
    case "enum":
    case "handle":
    case "weak":
    case "array":
    case "bytes":
    case "map":
    case "set":
    case "fn":
    case "dyn":
      return "i32"; // heap pointers
    case "error":
      return "i32";
  }
}

/**
 * Whether this is the 128-bit SIMD vector primitive `V128` — the raw
 * mnemonic surface's assembler value. It is a pure value type like f64 —
 * never heap-allocated, never reference-counted — and the checker refuses
 * every construct that would place one in memory or at the JS boundary (see
 * the V128 refusal list in the checker and the spec's Type System section).
 * The surface spelling is `V128` (PascalCase like `Bytes`); this internal
 * name is the wasm width.
 */
export function isV128(type: RhoType): boolean {
  return type.kind === "prim" && type.name === "v128";
}

/**
 * The lane family of a SIMD vector VALUE: the six lane-typed primitives
 * (`F32x4`, `I32x4`, `F64x2`, `I64x2`, `I16x8`, `I8x16`), the typed surface
 * whose type carries the family. Undefined for everything else — `V128`
 * itself included (the raw value carries no lane type by design).
 */
export function simdFamilyOf(type: RhoType): SimdLanes | undefined {
  return type.kind === "prim" && isSimdLanesName(type.name) ? type.name : undefined;
}

/**
 * Whether this is a SIMD vector value of either surface: the raw `V128` or
 * one of the six lane-typed family primitives. Both are pure value types
 * like f64 — never heap-allocated, never reference-counted — and the
 * placement law (the E0220 family) refuses both at every carrier that
 * boxes one or points at one (a dyn box, a Map/Set slot, a weak inner, a
 * packed span, the host boundary). Field layout admits the 16-byte slot:
 * struct fields, tuples, fixed arrays, group-array elements at stride 16,
 * enum payload slots and closure captures embed one whole.
 */
export function isVecValue(type: RhoType): boolean {
  return isV128(type) || simdFamilyOf(type) !== undefined;
}

/**
 * Whether this is a `value struct` type — the inline, unboxed user struct.
 * A value of such a type is a GROUP of scalar wasm locals (one per member,
 * in field-declaration order, per `valueStructMembers`), never a heap
 * pointer, never reference-counted. `wasmOf` answers "i32" for one purely
 * so every generic value-flow path (temps, bindings, call arguments)
 * treats it as a real value; every place that touches the actual wasm
 * representation — the emitter's local allocation, signatures and call
 * operands, the parameter ABI — must go through this predicate and the
 * member list instead of trusting the placeholder.
 */
export function isValueStruct(type: RhoType): type is StructType {
  return type.kind === "struct" && type.def.value === true;
}

/**
 * Whether this is an enum on the INLINE layout (`EnumDef.inline`): its value
 * is a group of scalar wasm locals — one tag word plus the payload words —
 * never a heap pointer, never reference-counted. `wasmOf` answers "i32" for
 * one purely so the generic value-flow paths treat it as a real value; every
 * place that touches the actual representation — the emitter's local slots,
 * the parameter ABI, the group instruction addressing — must go through
 * `inlineEnumMembers` instead of trusting the placeholder. An enum without
 * the flag keeps the boxed layout (a single i32 pointer, RC-managed).
 */
export function isInlineEnum(type: RhoType): type is EnumType {
  return type.kind === "enum" && type.def.inline === true;
}

/**
 * Whether one enum's variant payloads reach the enum's own def through the
 * enum-payload closure (a self-referential variant, or a cycle through other
 * enums and group payloads — `Json.Cell(Json)`, `E1 { A(E2) }` beside
 * `E2 { B(E1) }`, a value struct naming the enum as a field). A cyclic
 * family has no finite flat member list — the group layout `Json = tag +
 * Json` never bottoms out — so the INLINE lever refuses it: the whole
 * family keeps the boxed layout, whose slot sizes measure payload pointers
 * and terminate. The walk reads only the defs' final payload types, so the
 * answer is order-independent (the layout sweep's stamp cannot depend on
 * which family member laid out first). Acyclic payload enums stay eligible:
 * a boxed payload enum rides the guarded handle word exactly like any other
 * heap payload.
 */
export function enumPayloadClosureReachesSelf(def: EnumDef): boolean {
  const seen = new Set<EnumDef>();
  const reaches = (type: RhoType, path: Set<EnumDef>): boolean => {
    switch (type.kind) {
      case "enum":
        if (type.def === def || path.has(type.def)) return true;
        if (seen.has(type.def)) return false;
        seen.add(type.def);
        path.add(type.def);
        try {
          for (const variant of type.def.variants) {
            for (const payload of variant.payloads ?? []) {
              if (reaches(payload, path)) return true;
            }
          }
        } finally {
          path.delete(type.def);
        }
        return false;
      case "struct":
        // A group payload (a value struct or fixed array) embeds its
        // members member-wise, so the walk continues through them; a heap
        // struct's fields ride pointers and cannot close a group-layout
        // cycle.
        if (type.def.value !== true) return false;
        for (const field of type.def.fields) {
          if (reaches(field.type, path)) return true;
        }
        return false;
      default:
        return false;
    }
  };
  const path = new Set<EnumDef>([def]);
  for (const variant of def.variants) {
    for (const payload of variant.payloads ?? []) {
      if (reaches(payload, path)) return true;
    }
  }
  return false;
}

/**
 * Whether this is an enum on the nullable-pointer NICHE layout
 * (`EnumDef.niche`): its boxed i32 word IS the payload pointer, 0 spelling
 * None — the value is still a heap pointer-or-null under RC (`isHeap` stays
 * true), so every slot-walk and RC law treats it exactly like the boxed
 * pointer it replaced. Only the compiler-provided `Option[heapT]`
 * instantiations whose payload domain excludes 0 stamp it (see
 * `enumNicheQualifies`); the emit consults are `allocEnum`/`enumTag`/
 * `loadPayload`, the static-pool Some fold, the weak-upgrade twin and the
 * boundary declension.
 */
export function isNicheEnum(type: RhoType): type is EnumType {
  return type.kind === "enum" && type.def.niche === true;
}

/**
 * Whether a local of this type occupies MORE THAN ONE wasm slot (a group):
 * a value struct, or an inline enum. The one predicate the emitter's slot
 * assignment and every multi-slot copy consult; `groupTypeMembers` answers
 * the scalar member list both representations share.
 */
export function isGroupType(type: RhoType): boolean {
  return isValueStruct(type) || isInlineEnum(type);
}

/**
 * The flat scalar member list of a GROUP-typed value — a value struct's
 * members, or an inline enum's tag word followed by its payload words. One
 * list, one order, defining the consecutive wasm locals, the ABI flattening
 * and the heap-object embedding for both group kinds. `undefined` for every
 * non-group type (single-slot scalars and heap pointers included).
 */
export function groupTypeMembers(type: RhoType): ValueStructMember[] | undefined {
  if (isValueStruct(type)) return valueStructMembers(type.def);
  if (isInlineEnum(type)) return inlineEnumMembers(type.def);
  return undefined;
}

/**
 * The scalar member list of an inline enum, in representation order: member 0
 * is the VARIANT TAG word (the plain variant index — not the boxed layout's
 * packed `typeId | (variant << 16)` word; the group never carries a type id,
 * because it never lives on the heap), then the payload words follow, laid
 * out slot by slot with the same alignment rule a heap object uses (i64/f64
 * members 8-aligned, everything else 4-byte). A payload slot's member span is
 * its FLATTENED width: a value-struct (or tuple) payload contributes its own
 * member list, an inline-enum payload its tag plus payload words, recursively
 * — `Result[Point, Point]` over `Point { x: i32, y: i32 }` answers four
 * members after the tag. Slot STARTS are variant-independent: slot s begins
 * at the member after the widest per-slot span of slots 0..s-1, so a match
 * arm's payload read addresses the same members whichever variant matched
 * (`inlineEnumSlotSpan` answers the range). The per-def memo follows
 * `valueStructMembers`' law: installed before computing (cyclic payload
 * walks — refused at the type level — re-enter to []), never stale after.
 * The memo is a WeakMap because defs are per-compile objects: a strong
 * module-level map would retain every compile's type graphs for the whole
 * process lifetime (LSP sessions, playground workers), so the memo must
 * die with its def.
 */
const inlineEnumMembersCache = new WeakMap<EnumDef, ValueStructMember[]>();

/** The rho type of an inline enum's tag word member (member 0): a plain non-heap i32. */
const TAG_MEMBER_TYPE: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };

export function inlineEnumMembers(def: EnumDef): ValueStructMember[] {
  const cached = inlineEnumMembersCache.get(def);
  if (cached !== undefined) return cached;
  // A body-collection-order guard, shared with valueStructMembers: the first
  // ask can arrive while this enum's own variant bodies are still being
  // collected (a struct declared earlier lays out its fields first, and an
  // alignOfType over an inline-enum field re-enters here with the variant
  // list not yet gathered). Caching that empty walk would poison every later
  // reader — the members answer [] forever. An empty variant list has no
  // members to speak of; answer the walk's (empty) result UNCACHED so the
  // post-collection walk installs the real list.
  if (def.variants.length === 0) return [];
  inlineEnumMembersCache.set(def, []); // in-progress: a cyclic walk re-enters to []
  const out: ValueStructMember[] = [
    { type: TAG_MEMBER_TYPE, wasm: "i32", offset: 0, align: 4, size: 4, index: 0 },
  ];
  // Per-slot flattened member spans: a slot only ever exists on variants
  // that declare it, its WORD COUNT is the widest across those variants,
  // and each WORD's declared type is the widest member any variant puts at
  // that position — an Ok(i64)/Err(pair-of-i32) enum declares its first
  // payload word i64 (the 8-byte member wins), so the i64 variant stores
  // bit-exact and the narrower variant's word reinterprets at the copy
  // sites (the emitter's width cast). Word positions are slot-relative
  // indices; the slot's byte offsets lay the words out cumulatively with
  // the alignment rule (i64/f64 8-aligned), never overlapping.
  const slotSpans: { type: RhoType; members: ValueStructMember[] }[][] = def.variants.map((v) =>
    v.slots.map((slot) => ({ type: slot.type, members: flatPayloadMembers(slot.type) })),
  );
  let cursor = 4; // the tag word ends at byte 4
  const slotCount = Math.max(0, ...def.variants.map((v) => v.slots.length));
  for (let s = 0; s < slotCount; s++) {
    let wordCount = 0;
    // The slot GUARDS: some variant puts a heap payload at this slot — the
    // word the guard masks rides one canonical integer spelling (the guard
    // law's own: the pointer sits in the wide word's low half and every
    // guarded load wraps), so a scalar f64 winning the width union may not
    // spell the slot's first word f64 while the dup/drop expansions read
    // it i64. The f64 variant's stores and loads ride the emitter's width
    // casts (bit-exact both ways), exactly like every narrower union word.
    let guarded = false;
    for (const spans of slotSpans) {
      const span = spans[s];
      if (span === undefined) continue;
      wordCount = Math.max(wordCount, span.members.length);
      if (isHeap(span.type)) guarded = true;
    }
    if (wordCount === 0) continue;
    const words: ValueStructMember[] = [];
    for (let k = 0; k < wordCount; k++) {
      let best: ValueStructMember | undefined;
      for (const spans of slotSpans) {
        const m = spans[s]?.members[k];
        if (m === undefined) continue;
        if (best === undefined || m.size > best.size) best = m;
      }
      // The guarded slot's first word is the guarded one (the
      // single-guarded-slot law): its spelling is the i64 the guard ops and
      // every memory walker read — the guard law's canonical spelling (the
      // pointer sits in the wide word's low half and every guarded load
      // wraps) — never the f64 a same-width scalar union winner spelled, and
      // never the f32 a narrower one. The f32 winner's own face: the
      // group-array guard letters carry no f32 word (a guarded member rides
      // O, the 4-byte i32 slot, or Q, the 8-byte i64 slot), so an f32
      // spelling handed the helpers a Q (i64) signature over f32 member rows
      // and locals — the module refused at the engine (`call expected type
      // i64, found local.get of type f32`). The member's rho type stays the
      // payload's own: the constructor stores and the payload reads/writes
      // ride the emitter's width casts (reinterpret + extend over, wrap +
      // reinterpret back — bit-exact both ways, the same route every
      // narrower union word rides), and the word's geometry widens to the
      // i64 class (8 bytes, 8-aligned) so the slot's offsets, the
      // value-struct embeds, the ABI flattening and the group-array strides
      // all spell the same 8-byte word the guard law walks (`g.wide` reads
      // the widened word true). The f64 winner's cure keeps its spread form
      // — the member already carried the 8-byte geometry, only the spelling
      // moved.
      if (guarded && k === 0 && (best!.wasm === "f64" || best!.wasm === "f32")) {
        best = { type: best!.type, wasm: "i64", offset: best!.offset, align: 8, size: 8, index: best!.index };
      }
      words.push(best!);
    }
    const align = Math.max(4, ...words.map((m) => m.align));
    const start = alignTo(cursor, align);
    let wordOffset = 0;
    for (const m of words) {
      wordOffset = alignTo(wordOffset, m.align);
      out.push({ type: m.type, wasm: m.wasm, offset: start + wordOffset, align: m.align, size: m.size, index: out.length });
      wordOffset += m.size;
    }
    cursor = start + wordOffset;
  }
  inlineEnumMembersCache.set(def, out);
  return out;
}

/** The flattened scalar members one enum payload type occupies: a scalar is one word; a group flattens recursively. */
function flatPayloadMembers(type: RhoType): ValueStructMember[] {
  const members = groupTypeMembers(type);
  if (members !== undefined) return members;
  const wasm = wasmOf(type);
  if (wasm === "none") return [];
  return [{ type, wasm, offset: 0, align: alignOfType(type), size: sizeOfType(type), index: 0 }];
}

/**
 * The flat member range `[start, start + count)` that one payload SLOT of an
 * inline enum occupies inside `inlineEnumMembers`' list — the indexes a
 * payload read or write addresses. A scalar payload is one member; a group
 * payload spans its own member count; slot starts are variant-independent
 * (the widest per-slot spans define them).
 */
export function inlineEnumSlotSpan(def: EnumDef, slot: number): { start: number; count: number } {
  let start = 1; // member 0 is the tag
  for (let s = 0; s < slot; s++) {
    let widest = 0;
    for (const variant of def.variants) {
      const span = variant.slots[s];
      if (span === undefined) continue;
      widest = Math.max(widest, flatPayloadMembers(span.type).length);
    }
    start += widest;
  }
  const variantSlot = def.variants.find((v) => v.slots[slot] !== undefined)?.slots[slot];
  const count = variantSlot === undefined ? 0 : flatPayloadMembers(variantSlot.type).length;
  return { start, count };
}

// ---------------------------------------------------------------------------
// The GUARD law: inline enums whose payloads include heap types.
// ---------------------------------------------------------------------------

/** One guarded slot of an inline enum: the mask, the member word, its home. */
export interface InlineEnumGuardSlot {
  /** The payload slot index (the variants' slot order). */
  slot: number;
  /** The flat member index the slot's FIRST word occupies (groupTypeMembers order). */
  member: number;
  /** One bit set per variant index whose payload at this slot is a heap handle. */
  mask: number;
  /** The slot's first word's byte offset in the inline layout. */
  offset: number;
  /** True when the slot's widest word is 8 bytes (the pointer rides the low word). */
  wide: boolean;
}

const inlineEnumGuardCache = new WeakMap<EnumDef, InlineEnumGuardSlot[]>();

/**
 * The guarded slots of an inline enum, in slot order — empty for every enum
 * whose layout carries no heap payloads (the plain inline enums: nothing to
 * guard). The per-def memo follows `inlineEnumMembers`' law: an empty
 * variant list answers [] UNCACHED (the in-progress walk re-entering during
 * body collection must not poison the memo), the computed list installs
 * once.
 */
export function inlineEnumGuardSlots(def: EnumDef): InlineEnumGuardSlot[] {
  const cached = inlineEnumGuardCache.get(def);
  if (cached !== undefined) return cached;
  if (def.variants.length === 0) return [];
  const members = inlineEnumMembers(def);
  // The in-progress window (`inlineEnumMembers`' own cyclic-walk guard): the
  // members list reads [] while a cyclic payload walk re-enters — the same
  // uncached-empty answer keeps this memo unpoisoned.
  if (members.length === 0) return [];
  const out: InlineEnumGuardSlot[] = [];
  const slotCount = Math.max(0, ...def.variants.map((v) => v.slots.length));
  for (let s = 0; s < slotCount; s++) {
    let mask = 0;
    let any = false;
    let widest = 0;
    for (let vi = 0; vi < def.variants.length; vi++) {
      const slot = def.variants[vi]!.slots[s];
      if (slot === undefined) continue;
      const span = flatPayloadMembers(slot.type);
      if (span.length > widest) widest = span.length;
      if (isHeap(slot.type)) {
        mask |= 1 << vi;
        any = true;
      }
    }
    if (!any) continue;
    const span = inlineEnumSlotSpan(def, s);
    const first = members[span.start];
    out.push({
      slot: s,
      member: span.start,
      mask,
      offset: first?.offset ?? 4 * span.start,
      // The slot's own valtype: the layout law aligns the slot to its
      // widest member's width, so an i64/f64 first member makes the whole
      // slot an i64 word (the pointer rides its low word — every guarded
      // load wraps). The member-COUNT test is wrong: a single i64 payload
      // member is one word and still an i64 slot.
      wide: first?.wasm === "i64" || first?.wasm === "f64",
    });
    void widest;
  }
  inlineEnumGuardCache.set(def, out);
  return out;
}

/**
 * Whether this type is an inline enum whose layout carries heap handles: the
 * type every guarded RC law consults. Plain inline enums (no heap payloads)
 * answer false — their zero-heap law is unchanged.
 */
export function isGuardedInlineEnum(type: RhoType): boolean {
  return type.kind === "enum" && type.def.inline === true && inlineEnumGuardSlots(type.def).length > 0;
}

/**
 * Whether this type's group words reach a GUARDED inline enum: the type is
 * one, or a value struct / fixed array whose members reach one (heap types
 * are pointers — their words never embed a group). The nested-guard
 * refusal's one predicate: an inline-enum payload slot, a value-struct
 * field, or a fixed-array element that answers true boxes (or refuses) —
 * a guarded group's words may only ride plain bindings, `Array[E]`
 * elements, and heap-struct fields, where the one-level tag guard exists.
 */
export function groupReachesGuardedEnum(type: RhoType, seen: Set<RhoType>): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  if (type.kind === "enum") return type.def.inline === true && inlineEnumGuardSlots(type.def).length > 0;
  if (type.kind !== "struct" || type.def.value !== true) return false;
  const members = groupTypeMembers(type);
  if (members === undefined) return false;
  const elem = type.def.fixArray?.elem;
  if (elem !== undefined) return groupReachesGuardedEnum(elem, seen);
  return type.def.fields.some((f) => groupReachesGuardedEnum(f.type, seen));
}

/**
 * Whether this payload type's FLAT MEMBER FORM is cyclic — the member walk
 * re-enters a group already on the path (directly or through other value
 * structs, tuples, fixed arrays or inline enums), or reaches the enum being
 * laid out (`selfTypeId`), so the flattened member list has no finite
 * spelling: each level's width needs the next level's. The enum keeps the
 * boxed layout — the one repr a recursive payload has (the boxed pointer
 * breaks the cycle exactly the way a heap payload's handle word does).
 *
 * The self-type identity answers BEFORE any isHeap read: `isHeap` on an
 * enum payload reads that def's CURRENT inline stamp, and the def being
 * laid out carries its previous phase's stamp (undefined on the first
 * layout — the payload then reads as a heap pointer and the handle path
 * would capture it; true after the declaration pass stamps inline — the
 * walk would then descend and refuse). The stamp-dependent answer flips
 * the def between layouts — the declaration pass stamps guarded-inline
 * with a self-handle slot, the final sweep re-qualifies and deletes the
 * flag, and every consumer keyed on the final state (the drop walks, the
 * RC families) registers against a def whose runtime values were built
 * under the other spelling. The identity check answers the same at every
 * layout of the same def.
 *
 * Heap payloads never descend (they ride pointer handles, one word each —
 * their own def's stamp is final by the time the container lays out); the
 * walk answers over value structs, tuples, fixed arrays and inline enums'
 * variant payloads — the same graph the flatten would follow — and never
 * reads the member caches, whose in-progress windows would otherwise
 * answer the degraded width the qualification must not trust (the poisoned
 * first walk is exactly what let a self-payload enum stamp inline).
 */
function flatFormIsCyclic(payload: RhoType, selfTypeId: number, onPath: Set<object>): boolean {
  if (payload.kind === "enum") {
    // The layout's own def: the flat form of a self payload is unbounded
    // whatever the def's current stamp says.
    if (payload.def.typeId === selfTypeId) return true;
    if (onPath.has(payload.def)) return true;
    if (isHeap(payload)) return false; // a boxed enum: one pointer word
    onPath.add(payload.def);
    const cyclic = payload.def.variants.some((v) =>
      (v.payloads ?? []).some((p) => flatFormIsCyclic(p, selfTypeId, onPath)),
    );
    onPath.delete(payload.def);
    return cyclic;
  }
  if (payload.kind === "struct" && payload.def.value === true) {
    if (onPath.has(payload.def)) return true;
    onPath.add(payload.def);
    const elem = payload.def.fixArray?.elem;
    const cyclic =
      elem !== undefined
        ? flatFormIsCyclic(elem, selfTypeId, onPath)
        : payload.def.fields.some((f) => flatFormIsCyclic(f.type, selfTypeId, onPath));
    onPath.delete(payload.def);
    return cyclic;
  }
  return false;
}

/**
 * Whether this type is a VALUE STRUCT whose layout reaches a guarded inline
 * enum — the frame-row face of the guarded law: the struct's own words carry
 * embedded handle words (a guarded field, or a nested value-struct field that
 * reaches one — the embedding law bounds the walk at the cycle refusal), so
 * the row's lifecycle is the guarded words' law, not the plain zero-heap
 * no-op. Plain value structs answer false and cost nothing.
 */
export function isGuardedSpanRowType(type: RhoType): boolean {
  return type.kind === "struct" && type.def.value === true && groupReachesGuardedEnum(type, new Set());
}

export interface GuardedRowSite {
  /** The row-member index of the embedded enum's tag word (the span's start). */
  tagIdx: number;
  /** The row-member index of the handle word (the tag plus the guard's member). */
  wordIdx: number;
  /** The variant mask the tag test shifts (`(mask >> tag) & 1`). */
  mask: number;
}

/**
 * The guarded handle-word sites of a value struct's row, in row-member index
 * space: one row per embedded guarded word, depth-first over the fields (a
 * guarded enum field sites its guards at the field's span start; a nested
 * value-struct field recurses at its own span offset). Fixed arrays never
 * appear — a fixed array whose element reaches a guarded enum is refused at
 * the spelling (E0219) — so the walk names only plain field spans. The
 * member-space twin of drop.ts's memory-offset `guardedGroupSpillSites`: the
 * frame row lives in wasm locals (one per member word), the heap object in
 * linear memory.
 */
const guardedRowSitesCache = new WeakMap<StructDef, GuardedRowSite[]>();

export function guardedRowGuardSites(type: RhoType): GuardedRowSite[] {
  if (type.kind !== "struct" || type.def.value !== true) return [];
  const cached = guardedRowSitesCache.get(type.def);
  if (cached !== undefined) return cached;
  const members = groupTypeMembers(type);
  if (members === undefined) return [];
  // Each FIELD's recursion sees its own visited set: a shared set would let
  // the first field's walk poison a SIBLING field of the same type (two
  // `Hold` members would site only the first). Termination is the
  // eligibility law's cycle refusal, not the set — a value struct cannot
  // embed itself.
  const walk = (t: RhoType, base: number): GuardedRowSite[] => {
    if (t.kind === "enum") {
      if (t.def.inline !== true) return [];
      return inlineEnumGuardSlots(t.def).map((g) => ({ tagIdx: base, wordIdx: base + g.member, mask: g.mask }));
    }
    if (t.kind !== "struct" || t.def.value !== true) return [];
    const out: GuardedRowSite[] = [];
    for (const field of t.def.fields) {
      if (!groupReachesGuardedEnum(field.type, new Set())) continue;
      const span = valueStructFieldSpan(t.def, field.name);
      if (span === undefined) continue;
      out.push(...walk(field.type, base + span.start));
    }
    return out;
  };
  const out = walk(type, 0);
  guardedRowSitesCache.set(type.def, out);
  return out;
}

/**
 * The guarded sites of the ONE field span whose start is `start`, in the
 * row's absolute member-index space — the member-overwrite pre-release's
 * walk (the release names the span's first fill; only that span's embedded
 * words release, the row's other members stay untouched).
 */
export function guardedRowFieldSites(type: RhoType, start: number): GuardedRowSite[] {
  if (type.kind !== "struct" || type.def.value !== true) return [];
  const members = groupTypeMembers(type);
  if (members === undefined) return [];
  for (const field of type.def.fields) {
    if (!groupReachesGuardedEnum(field.type, new Set())) continue;
    const span = valueStructFieldSpan(type.def, field.name);
    if (span === undefined || span.start !== start) continue;
    // Per-field fresh walk (the sibling-poisoning note on
    // `guardedRowGuardSites` applies here too).
    const walk = (t: RhoType, base: number): GuardedRowSite[] => {
      if (t.kind === "enum") {
        if (t.def.inline !== true) return [];
        return inlineEnumGuardSlots(t.def).map((g) => ({ tagIdx: base, wordIdx: base + g.member, mask: g.mask }));
      }
      if (t.kind !== "struct" || t.def.value !== true) return [];
      const out: GuardedRowSite[] = [];
      for (const f of t.def.fields) {
        if (!groupReachesGuardedEnum(f.type, new Set())) continue;
        const fs = valueStructFieldSpan(t.def, f.name);
        if (fs === undefined) continue;
        out.push(...walk(f.type, base + fs.start));
      }
      return out;
    };
    return walk(field.type, start);
  }
  return [];
}

/**
 * Whether an enum definition QUALIFIES for the inline layout: every variant
 * payload is a non-heap type (scalars; value structs and tuples; inline
 * enums; a SIMD vector value — the 16-byte slot the field layout carries),
 * the widest variant's flattened payload fits TWO wasm words beside the tag,
 * and every slot position any variant fills with a vector word is filled
 * with a vector word by EVERY variant that reaches it (the slot words are
 * variant-independent; the copy law's width cast is bit-preserving among
 * the 4/8-byte scalars only, so a v128 position cannot share with a scalar
 * one — a mixed spelling boxes instead). A payload whose flat member form
 * is cyclic refuses FIRST, before the stamp-dependent heap read — no finite
 * flat spelling exists, and the flatten's in-progress window would
 * otherwise answer a truncated width the layout then splits on (the ctor
 * writing the payload's full member count over a member span the read side
 * sized from the truncated answer). Payload-less enums qualify trivially.
 * This is the pure type question — `layoutEnumVariants` stamps the answer
 * onto the def's `inline` flag, and the checker consults it over the same
 * resolved payload lists to decide whether the enum-payload refusal applies
 * at all.
 */
/**
 * Whether the SPELLING is one of the machinery's Option/Result instances:
 * those stay boxed when the layout would guard (a heap-handle payload
 * slot) — their downstream laws (the map/set value cells, the weak
 * entries, the dyn boxes, the boundary wires, the async resolver's rows)
 * predate the guarded inline lever and speak no tag guard. The lever's
 * stage one admits user-declared enums only. A payload-less or
 * scalar-payload Option keeps the plain inline layout byte for byte.
 */
export function forceBoxedIfGuarded(name: string): boolean {
  return name === "Option" || name === "Result" || name.startsWith("Option[") || name.startsWith("Result[");
}

function enumQualifiesInline(variants: { payloads?: RhoType[] }[], selfTypeId: number): boolean {
  // The slot positions' width classes, keyed `slot:member`: a position whose
  // first fill is a v128 member refuses a later scalar fill (and vice
  // versa) — the enum keeps the boxed layout, whose slots are per-variant.
  const positionClass = new Map<string, "v128" | "scalar">();
  // A GUARDED enum's runtime guard is one i32 mask bit per variant index
  // (`(mask >> tag) & 1` at every guarded copy and death), so an enum whose
  // guarded layouts would spill the 32-bit mask keeps the boxed layout. An
  // enum with no heap payloads at all never guards and takes no cap.
  let heapPayloads = 0;
  let heapSlot = -1;
  for (const variant of variants) {
    let words = 0;
    const payloads = variant.payloads ?? [];
    for (let s = 0; s < payloads.length; s++) {
      const payload = payloads[s]!;
      // The cyclic-flat-form refusal runs FIRST, before any stamp-dependent
      // read: a payload whose flat member form is cyclic has no finite flat
      // spelling, and the heap-handle branch below answers on the def's
      // CURRENT inline stamp — on the declaration pass a self payload's own
      // stamp is still unset, so the branch would capture it as a handle
      // (the transient guarded-inline stamp the final sweep's re-qualified
      // answer must then contradict, leaving every def keyed on the other
      // spelling). The identity/onPath answer inside `flatFormIsCyclic` is
      // the same at every layout of the same def, so the declaration pass
      // and the sweep refuse alike and the boxed layout — the one repr a
      // recursive payload has — holds from the first stamp on.
      if (flatFormIsCyclic(payload, selfTypeId, new Set())) return false;
      // A HEAP payload rides the inline layout as one GUARDED handle word:
      // the slot holds a real pointer for the variants that declare it and
      // raw scalar bits for the others, so every copy and every death of
      // the group guards the word on the variant tag (the RC law the
      // rc-insert pass and the runtime families carry for guarded layouts).
      // The pointer payload still contributes ONE word to the slot-span
      // budget and takes the scalar width class (an i32 handle never shares
      // a position with a v128 lane), so a pointer payload beside a 2-word
      // value-struct payload in one slot still refuses on the two-word cap.
      if (isHeap(payload)) {
        words += 1;
        heapPayloads += 1;
        if (words > 2) return false;
        // The single-guarded-slot law: every heap payload rides the FIRST
        // payload slot, the one word the runtime guard masks — and the one
        // position whose guard the nested splices can derive (the nested
        // group's tag word precedes the handle by construction) — and ONE
        // variant may declare it: a SECOND heap-declaring variant boxes the
        // enum. The slot-identity reading (a second variant declaring the
        // same first slot qualifies — the json-tree shape) is the
        // qualpins line's unproven activation: on that reading the whole
        // corpus's json/toml tree shapes stamp guarded and the post-insert
        // machinery refuses them at the balance verifier (the batch gate's
        // 20-row sweep red, json-walk/toml-config/data-formats/codec), on
        // the lane's own tree as well as the merged one. Master keeps the
        // swept law — the one both sides of the merge recorded green over
        // the full corpus — until the activation lands complete.
        if (heapSlot >= 0) return false;
        if (s !== 0) return false;
        heapSlot = s;
        // The handle word takes the scalar width class at its position: a
        // pointer payload can never share a slot position with a v128 lane.
        const key = `${s}:0`;
        const prev = positionClass.get(key);
        if (prev === undefined) positionClass.set(key, "scalar");
        else if (prev !== "scalar") return false;
        continue;
      }
      // The nested-guard refusal: a group payload whose words reach a
      // GUARDED inline enum boxes the outer enum — the guard is one level
      // deep (the slot word's own tag gates the handle), and a nested
      // guarded group's words would want a second tag the layout does not
      // carry. `Option[Json]` boxes; the tree's own `Array[Json]` stays
      // inline.
      if (groupReachesGuardedEnum(payload, new Set())) return false;
      const members = flatPayloadMembers(payload);
      words += members.length;
      if (words > 2) return false;
      for (let k = 0; k < members.length; k++) {
        const cls = members[k]!.wasm === "v128" ? "v128" : "scalar";
        const key = `${s}:${k}`;
        const prev = positionClass.get(key);
        if (prev === undefined) positionClass.set(key, cls);
        else if (prev !== cls) return false;
      }
    }
  }
  if (heapPayloads > 0 && variants.length > 32) return false;
  return true;
}

/**
 * A fixed-array type `[T; N]` — the narrowed view `isFixArray` guards to.
 * It names exactly the structs whose def carries the `fixArray` marker, so
 * the predicate's FALSE branch keeps plain structs (and every other kind)
 * in the union: downstream code after a refused fixed-array branch still
 * sees `kind === "struct"` as reachable. `FixArrayType` is a subtype of
 * `StructType`, not a re-declaration — every group path works on it
 * unchanged.
 */
export interface FixArrayType extends StructType {
  def: StructDef & { fixArray: { elem: RhoType; n: number } };
}

/**
 * Whether this is a fixed-array type `[T; N]` — the anonymous value struct
 * the `TypeContext.fixArrayType` interner builds (see `StructDef.fixArray`).
 * Every group path (`isValueStruct`, the member list, the ABI flattening,
 * the emitter's slot expansion) already answers for it through the `value`
 * flag; this predicate is for the places that need the ELEMENT or the
 * LENGTH — the checker's compile-time index law, the literal element count,
 * `for..in`'s element type, and `toArray`'s element copy.
 */
export function isFixArray(type: RhoType): type is FixArrayType {
  return type.kind === "struct" && type.def.fixArray !== undefined;
}

/**
 * The longest fixed array whose runtime-indexed element access dispatches
 * through the index `switch` (one `br_table` over the group's member reads,
 * the out-of-range index taking the trap fallback). A group of wasm locals
 * has no address, so a runtime index over one must either dispatch member by
 * member — compact while the member count is small — or ride a memory-backed
 * receiver (a heap struct's inline field). Past this length a group-valued
 * receiver refuses with E0221 naming the workarounds; a memory-backed
 * receiver of any length addresses by arithmetic through the `rho_fix_getg`/
 * `rho_fix_setg` family, whose per-element cost does not grow with N.
 */
export const FIX_INDEX_SWITCH_MAX = 16;

/**
 * The most total members (elements, nested fixed arrays flattened
 * depth-first) one fixed array may hold. The honest ceiling is the
 * function frame the array lands in, measured in the engines' declared
 * wasm locals: an `[i32; N]` literal spelling lowers its array into three
 * group locals (the binding, the literal's init temp, the move temp — a
 * `[0i32; 30000]` main measured 90002 declared slots, three per element
 * plus two), and the engines cap one function at 50000 declared locals —
 * V8 instantiates 50000 and refuses 50001 with `local count too large`
 * (the empirical cliff for the plain spelling sits at N=16666, exactly
 * 3N+2 = 50000; every added copy or second array moves it lower). The
 * substrate's own frame budget is lower still — the lowerer refuses a
 * function past `INLINE_LOCALS_CEILING` (45000) slots so the bounded
 * additions of the later passes can never bridge to the engine cliff — so
 * the per-array ceiling keeps ONE declaration's plain spelling well inside
 * that budget: 3 x 8192 + 2 = 24578 slots, barely half of it, leaving the
 * rest of the frame for everything else the function spells. 8192 also
 * stays above the widths the wild legitimately spells (`[f64; 4096]`
 * programs) and below the first width whose plain spelling would crowd
 * the budget. Past it the checker refuses with E0220 (the value-type
 * placements family — the same inline-group law as `[v; 0]` and the
 * heap-element refusal); a frame over the budget through SEVERAL lawful
 * arrays refuses at the lowerer with E0400 (the function frame budget).
 * Bulk data belongs on the heap: `Array.new(N, v)` or `Bytes`.
 */
export const FIXED_ARRAY_MAX_ELEMENTS = 8192;

/**
 * The total member count a `[T; N]` type will lay out — N times the
 * element's own member width, nested fixed arrays flattening depth-first
 * (`[[i32; 2]; 3]` is six i32 members). The checker's fixed-array width
 * law (`FIXED_ARRAY_MAX_ELEMENTS`) judges a spelling by this total, so a
 * nested spelling cannot sneak a wide array past the per-array ceiling
 * through a small outer count. `unit`-shaped elements contribute their
 * laid-out width (a zero-width element lays out nothing, exactly as the
 * field layout spells it); the callers run the element law first, so the
 * recursion only ever walks lawful element types.
 */
export function fixArrayTotalMembers(elem: RhoType, n: number): number {
  const inner = isFixArray(elem) ? fixArrayTotalMembers(elem.def.fixArray.elem, elem.def.fixArray.n) : 1;
  return n * inner;
}

/**
 * A slice type `Slice[T]` — the narrowed view `isSlice` guards to. It names
 * exactly the structs whose def carries the `slice` marker, so the
 * predicate's FALSE branch keeps plain structs (and every other kind) in
 * the union. `SliceType` is a subtype of `StructType`, not a re-declaration
 * — every group path works on it unchanged (`isValueStruct` answers true
 * through the `value` flag, so the member list, the ABI flattening and the
 * emitter's slot expansion already cover slices).
 */
export interface SliceType extends StructType {
  def: StructDef & { slice: { elem: RhoType } };
}

/**
 * Whether this is a slice type `Slice[T]` — the anonymous three-i32 value
 * struct the `TypeContext.sliceType` interner builds (see `StructDef.slice`).
 * Every group path answers for it through the `value` flag; this predicate
 * is for the places that need the ELEMENT type (the checker's source law,
 * element access, `for..in`'s element type, the access helpers' slot width)
 * or the view's own laws (no fields, no construction, no closure captures,
 * the move-and-outlives rules).
 */
export function isSlice(type: RhoType): type is SliceType {
  return type.kind === "struct" && type.def.slice !== undefined;
}

/**
 * Whether this is a packed-struct view `View[S]` — the anonymous two-i32
 * value group `TypeContext.packedViewType` interns (see `StructDef.view`).
 * The group paths answer through the `value` flag; this predicate is for
 * the view's own laws: field reads and writes at the elem's packed offsets,
 * the creation bounds check, the source binding's move-and-silence rules,
 * and the surface refusals (no literals, no `==`, no formatting — the view
 * is a borrowing window, its fields are the surface).
 */
export function isPackedView(type: RhoType): boolean {
  return type.kind === "struct" && type.def.view !== undefined;
}

/**
 * The lane family of a SIMD operation: four f32 lanes, four i32 lanes, two
 * f64 lanes, two i64 lanes, eight i16 lanes or sixteen i8 lanes. A `V128`
 * carries no lane-type information of its own (exactly like wasm), so the
 * raw mnemonic surface names every operation's family explicitly —
 * `a.f32x4Add(b)` versus `a.i32x4Add(b)`. The six family names are ALSO the
 * internal names of the six lane-typed primitives (`F32x4`, `I32x4`, ...),
 * the typed surface that carries the family in the type: `simdFamilyOf`
 * answers a family value's lanes, and `a.add(b)` on an `F32x4` needs no
 * prefix because the receiver's type already said it.
 */
export type SimdLanes = "f32x4" | "i32x4" | "f64x2" | "i64x2" | "i16x8" | "i8x16";

/** Whether this prim name is one of the six lane families' internal names. */
function isSimdLanesName(name: string): name is SimdLanes {
  return name === "f32x4" || name === "i32x4" || name === "f64x2" || name === "i64x2" || name === "i16x8" || name === "i8x16";
}

/**
 * The surface (source) spelling of a lane family: the internal name is the
 * lowercase lanes string ("f32x4"), the source spelling capitalizes it
 * ("F32x4") — PascalCase like `Bytes`, per the vector primitives' own law.
 */
function simdSurfaceName(lanes: SimdLanes): string {
  return lanes.charAt(0).toUpperCase() + lanes.slice(1);
}

/** The lane count of a SIMD family: the extract/replace immediate's bound. */
export function simdLaneCount(lanes: SimdLanes): number {
  switch (lanes) {
    case "f64x2":
    case "i64x2":
      return 2;
    case "i16x8":
      return 8;
    case "i8x16":
      return 16;
    default:
      return 4;
  }
}

/** Whether values of this type live on the heap and participate in reference counting. */
export function isHeap(type: RhoType): boolean {
  switch (type.kind) {
    case "prim":
      return type.heap;
    case "struct":
      return type.def.value !== true; // a value struct is inline, never a heap object
    case "enum":
      // An enum on the inline layout (see EnumDef.inline) is a group of
      // scalar locals — a pure value, like a value struct. Every other enum
      // stays a heap pointer under RC.
      return type.def.inline !== true;
    case "handle":
    case "weak":
    case "array":
    case "bytes":
    case "map":
    case "set":
    case "fn":
    case "dyn":
      return true;
    case "error":
      return false;
  }
}

export function isWeak(type: RhoType): boolean {
  return type.kind === "weak";
}

export function isNumeric(type: RhoType): boolean {
  return (
    type.kind === "prim" &&
    (type.name === "i32" ||
      type.name === "i64" ||
      type.name === "f32" ||
      type.name === "f64" ||
      type.name === "byte" ||
      type.name === "u32" ||
      type.name === "u16" ||
      type.name === "u64" ||
      type.name === "i8" ||
      type.name === "i16")
  );
}

export function isIntLike(type: RhoType): boolean {
  return (
    type.kind === "prim" &&
    (type.name === "i32" ||
      type.name === "i64" ||
      type.name === "byte" ||
      type.name === "u32" ||
      type.name === "u16" ||
      type.name === "u64" ||
      type.name === "i8" ||
      type.name === "i16")
  );
}

export function isFloatLike(type: RhoType): boolean {
  return type.kind === "prim" && (type.name === "f32" || type.name === "f64");
}

/**
 * The implicit widening lattice, one edge per lossless crossing. Two chains
 * over the integer widths — signed `i8 -> i16 -> i32 -> i64` and unsigned
 * `byte -> u16 -> u32 -> u64` — plus the lossless crossings between them:
 * `byte -> i16` (an unsigned 8-bit value fits a signed 16-bit slot),
 * `u16 -> i32`, and `u32 -> i64` — the same unsigned-N -> signed-2N law,
 * with `byte -> i32/i64` and `u16 -> i32/i64` reachable both ways. `f32 ->
 * f64` is the float chain. A crossing that could reinterpret bits has NO
 * edge: signed and unsigned of the SAME width (`i32` with `u32`) meet only
 * under `as`, and a narrower unsigned value (`i32`) flowing into a wider
 * unsigned slot (`u64`) stays explicit too — the sign would have to be
 * reinterpreted. `char` never joins the lattice. Every edge listed here
 * answers the wider primitive, so callers widen through it; every other
 * pair answers undefined.
 */
export function wideningTarget(from: RhoType, to: RhoType): PrimType | undefined {
  if (from.kind !== "prim" || to.kind !== "prim") return undefined;
  switch (from.name) {
    case "i8":
      if (to.name === "i16" || to.name === "i32" || to.name === "i64") return to;
      return undefined;
    case "i16":
      if (to.name === "i32" || to.name === "i64") return to;
      return undefined;
    case "i32":
      if (to.name === "i64") return to;
      return undefined;
    case "byte":
      if (
        to.name === "i16" ||
        to.name === "i32" ||
        to.name === "i64" ||
        to.name === "u16" ||
        to.name === "u32" ||
        to.name === "u64"
      ) {
        return to;
      }
      return undefined;
    case "u16":
      if (to.name === "i32" || to.name === "u32" || to.name === "i64" || to.name === "u64") return to;
      return undefined;
    case "u32":
      if (to.name === "i64" || to.name === "u64") return to;
      return undefined;
    case "f32":
      if (to.name === "f64") return to;
      return undefined;
    default:
      return undefined;
  }
}

/** Whether a value of this type can be embedded in a string with `${...}` (every primitive but unit, the SIMD vectors and the 16-bit float storage types). */
export function isFormattable(type: RhoType): boolean {
  if (type.kind === "prim" && (isVecValue(type) || type.name === "f16" || type.name === "bf16")) {
    return false; // print/interp refused loudly
  }
  return type.kind === "prim" && type.name !== "unit";
}

/**
 * Whether the prim is one of the 16-bit float STORAGE types (f16/bf16),
 * storage and the conversion surface only — no arithmetic, no
 * literals, no ordering, no formatting. Every numeric gate reads this (via
 * isNumeric/isFloatLike answering false) so the operator voices refuse
 * naming the conversion cure.
 */
export function isHalfFloat(type: RhoType): boolean {
  return type.kind === "prim" && (type.name === "f16" || type.name === "bf16");
}

export function isError(type: RhoType | undefined): boolean {
  return type !== undefined && type.kind === "error";
}

/**
 * Nominal type equality. Struct/enum types are identical when they share the same def.
 */
export function typesEqual(a: RhoType, b: RhoType): boolean {
  // Pointer fast path: every kind's comparison below is nominal or
  // structural on the object's own fields, so a pointer-equal pair answers
  // true in all of them (an identical error poison included, which the
  // poison law answers true anyway). This is `unify`'s innermost frame —
  // two interned scalars are the single most common comparison.
  if (a === b) return true;
  if (a.kind === "error" || b.kind === "error") return true; // poison unifies with anything
  if (a.kind !== b.kind) return false;
  if (a.kind === "prim" && b.kind === "prim") return a.name === b.name;
  if (a.kind === "struct" && b.kind === "struct") return a.def === b.def;
  if (a.kind === "enum" && b.kind === "enum") return a.def === b.def;
  if (a.kind === "handle" && b.kind === "handle") return a.def === b.def;
  if (a.kind === "weak" && b.kind === "weak") return typesEqual(a.inner, b.inner);
  if (a.kind === "array" && b.kind === "array") return typesEqual(a.elem, b.elem);
  if (a.kind === "bytes" && b.kind === "bytes") return true;
  if (a.kind === "map" && b.kind === "map") return typesEqual(a.key, b.key) && typesEqual(a.val, b.val);
  if (a.kind === "set" && b.kind === "set") return typesEqual(a.elem, b.elem);
  if (a.kind === "fn" && b.kind === "fn") {
    return (
      a.params.length === b.params.length &&
      a.params.every((p, i) => typesEqual(p, b.params[i]!)) &&
      typesEqual(a.ret, b.ret)
    );
  }
  if (a.kind === "dyn" && b.kind === "dyn") return a.traitName === b.traitName;
  return false;
}

/**
 * The display spelling of an internal (mangled) name. `.` is the one
 * separator, in source and in the mangled names alike (the driver joins a
 * module-qualified item's segments with it: `vector.Item`, `json.Json`) —
 * so the display spelling IS the internal one. The hook stays because every
 * user-facing surface prints names through it, and because a double colon
 * is a lexical error (E0010) no diagnostic may ever surface one.
 */
export function displayTypeName(name: string): string {
  return name;
}

export function typeName(type: RhoType): string {
  switch (type.kind) {
    case "prim":
      // The SIMD primitives' surface spellings are PascalCase, like `Bytes`
      // (diagnostics and mangled names print this).
      return type.name === "v128" ? "V128" : isSimdLanesName(type.name) ? simdSurfaceName(type.name) : type.name;
    case "struct":
      // A future prints the designed async name, never the internal
      // `Future$<fnName>` mangled form (see the def marker's law).
      if (type.def.future !== undefined) return `Future[${typeName(type.def.future.result)}]`;
      return displayTypeName(type.def.name);
    case "enum":
      return displayTypeName(type.def.name);
    case "handle":
      return displayTypeName(type.def.name);
    case "weak":
      return `Weak[${typeName(type.inner)}]`;
    case "array":
      return `Array[${typeName(type.elem)}]`;
    case "bytes":
      return "Bytes";
    case "map":
      return `Map[${typeName(type.key)}, ${typeName(type.val)}]`;
    case "set":
      return `Set[${typeName(type.elem)}]`;
    case "fn":
      return `(${type.params.map(typeName).join(", ")}) -> ${typeName(type.ret)}`;
    case "dyn":
      return `dyn ${displayTypeName(type.traitName)}`;
    case "error":
      return "<error>";
  }
}

/** Slot following the header for the runtime type tag (u32). */
export const TYPE_TAG_OFFSET = 8;
/**
 * Enum variants ride the type-tag word's spare high half: for an enum the +8
 * word is `typeId | (variant << ENUM_VARIANT_SHIFT)`, so the variant word
 * disappears and payload slots start at TYPE_TAG_OFFSET + 4 (every other kind
 * stores its plain type id there). Both halves stay below 2^16 — type ids are
 * minted from 16 with the ENUM_VARIANT budget guard in TypeContext, and a
 * variant count past 65536 is absurd — so add and or agree on the packing.
 */
export const ENUM_VARIANT_SHIFT = 16;
/** The type-tag word's low half: the plain type tag (mask off the variant). */
export const TYPE_TAG_LOW_MASK = 0xffff;
/** Reserved runtime type tags for built-in heap objects. */
export const STRING_TYPE_TAG = 0;
export const ARRAY_TYPE_TAG = 1;
export const ARRAY_HEAP_TYPE_TAG = 2;
export const BYTES_TYPE_TAG = 3;
export const MAP_TYPE_TAG = 4;
export const MAP_KHEAP_TYPE_TAG = 5;
export const MAP_VHEAP_TYPE_TAG = 6;
export const MAP_KVHEAP_TYPE_TAG = 7;
export const SET_TYPE_TAG = 8;
export const SET_HEAP_TYPE_TAG = 9;
/**
 * Byte-packed scalar arrays (`Array[byte]`): the element buffer holds cap
 * BYTES, one byte per element, so the disposal walk recycles it at cap * 1 —
 * the shared scalar-array tag would state cap * 4, a class above the block's
 * true capacity, which the free-list law forbids.
 */
export const ARRAY_BYTE_TYPE_TAG = 10;
/** The half-packed scalar array (Array[f16]/Array[bf16]): two bytes per element, the drop recycles cap * 2. */
export const ARRAY_HALF_TYPE_TAG = 11;
/**
 * Wide-slot scalar arrays (`Array[i64]`/`Array[u64]`/`Array[f64]`): 8 bytes
 * per element, so the disposal walk recycles the element buffer at cap * 8 —
 * the shared scalar-array tag would state cap * 4, one class below the block's
 * bump reservation. Sound (never above the true capacity) but leak-shaped
 * under churn: the exact-class free lists never split, so a block listed one
 * class below its reservation can never serve its own class again and every
 * create-then-drop of a grown wide array strands its buffer (measured: a 20k
 * create+fill+drop loop grew 818 pages the i32 twin held flat). User type ids
 * start at 16, so the builtin band holds 12.
 */
export const ARRAY_WIDE_TYPE_TAG = 12;

export function alignTo(offset: number, align: number): number {
  return Math.ceil(offset / align) * align;
}

/** Field alignment for a rho type when stored inside a heap object. */
export function alignOfType(type: RhoType): number {
  // A group-typed field (a value struct, or an inline enum) embeds the
  // group's members inline: its alignment is the strictest member alignment
  // (a v128 member answers 16 — the placement law the widened field layout
  // speaks).
  // A PACKED group embeds with alignment 1 — the packed law's own answer,
  // the field sits byte-packed and the containing cursor advances by the
  // packed size with no rounding.
  if (type.kind === "struct" && type.def.packed === true) return 1;
  // The 16-bit float storage types align at their own width (2).
  if (type.kind === "prim" && (type.name === "f16" || type.name === "bf16")) return 2;
  const members = groupTypeMembers(type);
  if (members !== undefined) {
    return Math.max(4, ...members.map((m) => m.align));
  }
  const wasm = wasmOf(type);
  if (wasm === "v128") return 16; // the 16-byte SIMD slot
  if (wasm === "i64" || wasm === "f64") return 8;
  return 4;
}

/** Size in bytes of a rho type when stored inside a heap object. */
export function sizeOfType(type: RhoType): number {
  // The 16-bit float storage types occupy their own 2 bytes (the storage
  // law — a storage type's storage is its width), unlike the integer
  // narrow widths whose standalone placements keep the word slot.
  if (type.kind === "prim" && (type.name === "f16" || type.name === "bf16")) return 2;
  // A group-typed field occupies exactly its members' packed span; the
  // containing layout re-aligns the cursor before the next field, so no
  // tail padding is charged to the field itself.
  const members = groupTypeMembers(type);
  if (members !== undefined) {
    const last = members[members.length - 1];
    return last === undefined ? 0 : last.offset + last.size;
  }
  const wasm = wasmOf(type);
  switch (wasm) {
    case "i64":
    case "f64":
      return 8;
    case "v128":
      return 16; // the 16-byte SIMD slot
    case "none":
      return 0;
    default:
      return 4;
  }
}

/**
 * One scalar slot of a value struct's inline representation: the member's
 * rho type, its wasm width, and its byte offset from the start of the group
 * (0 for the first field — these offsets are relative to the group, unlike
 * FieldLayout's offsets inside a heap object, which start after the header).
 */
export interface ValueStructMember {
  type: RhoType;
  wasm: WasmVal;
  offset: number;
  align: number;
  size: number;
  /** Flat member index within the group's scalar slot sequence. */
  index: number;
}

/**
 * The scalar member list of a value struct, in field-declaration order,
 * laid out with the same alignment rules a heap object uses for fields
 * (i64/f64 members 8-aligned, everything else 4-byte). Nested value-struct
 * fields FLATTEN into this list: `value struct Line { a: Point, b: Point }`
 * over `Point { x: i32, y: i32 }` yields four i32 members — a.x, a.y, b.x,
 * b.y. A fixed-array field flattens by the same rule (it is an anonymous
 * value struct of N same-typed fields): `[[i32; 2]; 3]` contributes six
 * i32 members, element 0's two first. This list defines three things, all
 * in the same order:
 * 1. the consecutive wasm locals one value occupies (the group);
 * 2. the byte offsets of the members when the group is embedded in a heap
 *    object (relative to the field's own start);
 * 3. the parameter ABI (see `flattenWasmParams`).
 */
/**
 * Per-def memo of the flattened member list. A def's field layout is fixed
 * once it is laid out (collection or one instantiation per mangled key), so
 * the memo never goes stale. The map entry is installed BEFORE computing —
 * as an in-progress marker — so a cyclic membership walk re-enters to `[]`
 * and terminates: the checker refuses self-containment (E0220), but error
 * recovery still lays out the refused declaration, and a mutually recursive
 * pair is complete by the time a third definition's layout walks it. The
 * map is weak for the same law the def obeys: a def's layout is fixed once
 * laid out, and nothing needs the memo to outlive the def — a strong
 * module-level map would pin every compile's structs (and the type graphs
 * their members reference) in the process forever.
 */
const valueMembersCache = new WeakMap<StructDef, ValueStructMember[]>();

/**
 * The BYTE WIDTH one scalar occupies under the packed law: the narrow
 * widths the word-slotted group layout widens (a `u16` rides a 4-byte wasm
 * local but a 2-byte packed span; a `bool` or `byte` one byte). Every
 * packed member load/store in memory is little-endian over exactly this
 * many bytes (the wasm law — linear memory is little-endian by decree, so
 * the widening stores and the narrow loads see the same bytes). V128 has no
 * packed width: the checker refuses it in every packed field position
 * before layout runs.
 */
export function packedScalarByteWidth(type: RhoType): number | undefined {
  if (type.kind !== "prim") return undefined;
  switch (type.name) {
    case "bool":
    case "byte":
    case "i8":
      return 1;
    case "u16":
    case "i16":
    case "f16":
    case "bf16":
      return 2;
    case "i32":
    case "u32":
    case "f32":
    case "char":
      return 4;
    case "i64":
    case "u64":
    case "f64":
      return 8;
    default:
      return undefined; // string (heap), unit, v128 — outside the packed law
  }
}

/**
 * The packed member walk of one def's fields: every scalar at its byte
 * width, offsets cumulative with NO alignment (cursor += width), nested
 * packed groups splicing where the field sits, a fixed-array field
 * flattening element by element at the ELEMENT's packed stride (an
 * `[i32; 3]` field contributes three 4-byte members back to back, a
 * `[Vertex; 2]` field two 12-byte packed spans). This is
 * `valueStructMembers`' law for a `packed` def — the flat member LIST (the
 * wasm locals, the parameter ABI) is identical to the word-slotted walk's;
 * only the offsets and per-member sizes differ. The per-member `align`
 * carries the byte width (the width a memory placement must respect to keep
 * a direct load legal); the containing layout reads `sizeOfType`/
 * `alignOfType`, which answer the packed size and alignment 1 for a packed
 * group.
 */
function packedMembers(def: StructDef): ValueStructMember[] {
  const out: ValueStructMember[] = [];
  let cursor = 0;
  const pushScalar = (type: RhoType, width: number): void => {
    out.push({ type, wasm: wasmOf(type) as WasmVal, offset: cursor, align: width, size: width, index: out.length });
    cursor += width;
  };
  const walkType = (type: RhoType): void => {
    // A nested group flattens where the field sits. A packed struct (or a
    // fixed array whose def carries the packed flag) splices its own packed
    // members; a fixed array of packed-legal scalars flattens at the
    // element's byte width — the anonymous def may still lay out word-slotted
    // for its own standalone placements, but INSIDE a packed walk every
    // element contributes its packed span.
    if (type.kind === "struct" && type.def.fixArray !== undefined) {
      const { elem, n } = type.def.fixArray;
      const elemMembers = packedMembersOfType(elem);
      if (elemMembers === undefined) return; // refused shape: error recovery only
      for (let i = 0; i < n; i++) {
        for (const m of elemMembers) {
          out.push({ type: m.type, wasm: m.wasm, offset: cursor + m.offset, align: m.align, size: m.size, index: out.length });
        }
        cursor += elemMembers.reduce((s, m) => Math.max(s, m.offset + m.size), 0);
      }
      return;
    }
    if (type.kind === "struct" && type.def.packed === true) {
      for (const m of valueStructMembers(type.def)) {
        out.push({ type: m.type, wasm: m.wasm, offset: cursor + m.offset, align: m.align, size: m.size, index: out.length });
      }
      cursor += sizeOfType(type);
      return;
    }
    const width = packedScalarByteWidth(type);
    if (width === undefined) return; // refused shape: error recovery only
    pushScalar(type, width);
  };
  for (const field of def.fields) walkType(field.type);
  return out;
}

/** The packed member list of one ELEMENT type, or undefined outside the law. */
function packedMembersOfType(type: RhoType): ValueStructMember[] | undefined {
  if (type.kind === "struct" && type.def.fixArray !== undefined) {
    const { elem, n } = type.def.fixArray;
    const elemMembers = packedMembersOfType(elem);
    if (elemMembers === undefined) return undefined;
    if (elemMembers.length === 0) return [];
    const span = elemMembers.reduce((s, m) => Math.max(s, m.offset + m.size), 0);
    const out: ValueStructMember[] = [];
    for (let i = 0; i < n; i++) {
      for (const m of elemMembers) {
        out.push({ type: m.type, wasm: m.wasm, offset: i * span + m.offset, align: m.align, size: m.size, index: out.length });
      }
    }
    return out;
  }
  const width = packedScalarByteWidth(type);
  if (width !== undefined) {
    return [{ type, wasm: wasmOf(type) as WasmVal, offset: 0, align: width, size: width, index: 0 }];
  }
  if (type.kind === "struct" && type.def.packed === true) return valueStructMembers(type.def);
  return undefined;
}

/**
 * The BYTE SIZE one type occupies inside a packed layout: the scalar's byte
 * width, a fixed array's packed element stride times its length, a packed
 * struct's packed size. Answers `sizeOfType` for anything else (the
 * word-slot law) — the packed placement law never reaches a shape the
 * checker refused.
 */
export function packedFieldSize(type: RhoType): number {
  const width = packedScalarByteWidth(type);
  if (width !== undefined) return width;
  if (type.kind === "struct" && type.def.fixArray !== undefined) {
    const { elem, n } = type.def.fixArray;
    const elemMembers = packedMembersOfType(elem);
    if (elemMembers !== undefined && elemMembers.length > 0) {
      const span = elemMembers.reduce((s, m) => Math.max(s, m.offset + m.size), 0);
      return span * n;
    }
  }
  return sizeOfType(type);
}

/**
 * Whether `type` can sit in a packed struct's field — the declaration-time
 * law `checkPackedStructFieldType` enforces: a scalar with a packed byte
 * width, a fixed array whose element is packed-legal (recursively), or a
 * packed struct. Everything else (a non-packed value struct, an inline
 * enum, V128, unit) is refused at the field.
 */
export function packedFieldTypeLegal(type: RhoType): boolean {
  if (packedScalarByteWidth(type) !== undefined) return true;
  if (type.kind === "struct") {
    if (type.def.fixArray !== undefined) return packedFieldTypeLegal(type.def.fixArray.elem);
    if (type.def.packed === true) return true;
  }
  return false;
}

export function valueStructMembers(def: StructDef): ValueStructMember[] {
  const cached = valueMembersCache.get(def);
  if (cached !== undefined) return cached;
  // The body-collection-order guard, inlineEnumMembers' twin: the first ask
  // can arrive while this struct's own field bodies are still being collected
  // (a struct declared earlier lays out its fields first, and an alignOfType
  // or sizeOfType over a field of THIS struct's type re-enters here with the
  // field list not yet gathered). Caching that empty walk would poison every
  // later reader — the members answer [] forever and the group places crash.
  // An empty field list has no members; answer the walk's (empty) result
  // UNCACHED so the post-collection walk installs the real list.
  if (def.fields.length === 0) return [];
  valueMembersCache.set(def, []); // in-progress: cycle re-entry reads []
  const out: ValueStructMember[] = [];
  let cursor = 0;
  if (def.packed === true) {
    // The packed law: no alignment, byte widths, little-endian spans. The
    // memo keeps one list per def, exactly like the word-slotted walk.
    const packed = packedMembers(def);
    valueMembersCache.set(def, packed);
    return packed;
  }
  const walk = (fields: FieldLayout[]): void => {
    for (const field of fields) {
      // A group-typed field (a value struct or fixed array, or an inline
      // enum) flattens: its own member list splices in where the field sits.
      const nested = groupTypeMembers(field.type);
      if (nested !== undefined) {
        for (const m of nested) {
          const offset = alignTo(cursor, m.align);
          out.push({ type: m.type, wasm: m.wasm, offset, align: m.align, size: m.size, index: out.length });
          cursor = offset + m.size;
        }
        continue;
      }
      const wasm = wasmOf(field.type);
      if (wasm === "none") continue; // an empty nested group contributes nothing
      const align = alignOfType(field.type);
      const size = sizeOfType(field.type);
      const offset = alignTo(cursor, align);
      out.push({ type: field.type, wasm, offset, align, size, index: out.length });
      cursor = offset + size;
    }
  };
  walk(def.fields);
  valueMembersCache.set(def, out);
  return out;
}

/**
 * The flat member range `[start, start + count)` that one FIELD of a value
 * struct occupies inside the group's scalar member list — the indexes the
 * groupGet/groupSet instructions use. A scalar field is one member; a
 * nested value-struct field flattens to its own member count; an empty
 * group contributes zero members.
 */
export function valueStructFieldSpan(def: StructDef, fieldName: string): { start: number; count: number } | undefined {
  let cursor = 0;
  for (const field of def.fields) {
    // A group-typed field spans its flattened member count (a nested value
    // struct or fixed array, or an inline enum's tag plus payload words).
    const nested = groupTypeMembers(field.type);
    const count = nested !== undefined ? nested.length : wasmOf(field.type) === "none" ? 0 : 1;
    if (field.name === fieldName) return { start: cursor, count };
    cursor += count;
  }
  return undefined;
}

/**
 * The wasm parameter types a rho function signature lowers to: one entry
 * per scalar, with value-struct parameters FLATTENED into their member
 * list (`valueStructMembers`) in field-declaration order, depth-first —
 * nested groups contribute their own members where the field sits. This is
 * the parameter ABI, and the order is STABLE: it is the order the emitter
 * assigns consecutive wasm locals to a group value's members, the order a
 * call site pushes the group's operands, and the order a callee reads them.
 * Example: `fn dist(p: Point, home: Origin)` over `Point { x: i32, y: i32 }`
 * and `Origin { at: Point, tag: i64 }` lowers to the wasm parameter list
 * `(p.x: i32, p.y: i32, home.at.x: i32, home.at.y: i32, home.tag: i64)` —
 * five flat scalars, read left to right in that exact order. A fixed-array
 * parameter `[T; N]` flattens by the same law — its anonymous value struct
 * contributes its N element members where the parameter sits, depth-first
 * in element order (`p: [[i32; 2]; 2]` contributes four i32s, `p[0][0]`
 * first); as a field, the same N words are inline at the field's offsets
 * (`layoutStructFields`). Function returns flatten by the same law through
 * `flattenWasmResults` — the multi-value return ABI below.
 */
export function flattenWasmParams(types: RhoType[]): WasmVal[] {
  const out: WasmVal[] = [];
  const walk = (type: RhoType): void => {
    // A group (a value struct or fixed array, or an inline enum) flattens to
    // its member widths: tag first for an enum, field order for a struct.
    // The members' DECLARED spellings ride the list — the same law
    // `flattenWasmResults` keeps. The guarded wide slot's word spells i64
    // (the guard ops' read width, `inlineEnumMembers`' cure) while its
    // member's type stays the f64 the payload read/write reinterprets, so
    // re-deriving the width from the member's TYPE hands the signature f64
    // where every body op reads i64 — an invalid module. The member lists
    // are flat scalar leaves, so the declared spelling IS the answer.
    const members = groupTypeMembers(type);
    if (members !== undefined) {
      if (members.length === 0) return; // an empty group passes nothing
      for (const m of members) out.push(m.wasm);
      return;
    }
    const wasm = wasmOf(type);
    if (wasm === "none") return;
    out.push(wasm);
  };
  for (const t of types) walk(t);
  return out;
}

/**
 * The wasm RESULT types a rho function signature lowers to — the return half
 * of the multi-value ABI, the exact mirror of `flattenWasmParams`: a
 * value-struct (or fixed-array) result FLATTENS into its member list
 * (`valueStructMembers` order, depth-first), so the callee's `return` pushes
 * one wasm value per scalar member in this order and the caller collects the
 * call's answers into the destination group's consecutive locals in the same
 * order — both ends read this one list, so they can never disagree. Every
 * other type answers one wasm value (or none for unit and the empty group):
 * a heap struct's result list stays `[i32]`. A tuple's result list stays
 * `[i32]` too — a tuple is a heap struct in every lowering pass (same
 * allocation, same RC, same drop dispatch, only the anonymous name differs),
 * so a tuple return costs exactly what the same-shaped struct return costs
 * and never flattens; the multi-value return ABI is the value-struct groups'
 * alone.
 */
export function flattenWasmResults(type: RhoType): WasmVal[] {
  // A group (a value struct or fixed array, or an inline enum) flattens to
  // its member widths — one wasm value per scalar, tag first for an enum.
  const members = groupTypeMembers(type);
  if (members !== undefined) {
    return members.map((m) => m.wasm);
  }
  const wasm = wasmOf(type);
  return wasm === "none" ? [] : [wasm];
}

/**
 * Lay out struct fields. Fields start after the 8-byte RC header + 4-byte type tag.
 *
 * The `packed` form lays out the PACKED law instead: the cursor starts at 0
 * (a packed struct is never a heap object — no header, no tag), every field
 * sits at the raw cursor (alignment 1, no padding — the packed def's own
 * field offsets answer `offsetOf` from 0), and the size is the raw byte
 * total (no 8-byte rounding). Field sizes are the packed spans
 * (`sizeOfType` answers the packed size for a packed group), so a nested
 * packed struct or a fixed array over packed elements contributes exactly
 * its packed bytes.
 */
export function layoutStructFields(
  fields: { name: string; type: RhoType; nameSpan: Span }[],
  typeId: number,
  options?: { packed?: boolean },
): StructDef {
  const layouts: FieldLayout[] = [];
  const packed = options?.packed === true;
  let cursor = packed ? 0 : TYPE_TAG_OFFSET + 4;
  for (const field of fields) {
    const align = packed ? 1 : alignOfType(field.type);
    // A packed scalar occupies its byte width (a `u16` two bytes), not the
    // word slot its wasm local rides; a packed group or fixed-array field
    // occupies its packed span (`packedFieldSize`).
    const size = packed ? packedFieldSize(field.type) : sizeOfType(field.type);
    const offset = packed ? cursor : alignTo(cursor, align);
    layouts.push({
      name: field.name,
      type: field.type,
      offset,
      align,
      size,
      heap: isHeap(field.type),
      weak: isWeak(field.type),
    });
    cursor = offset + size;
  }
  const size = packed ? cursor : alignTo(cursor, 8);
  return {
    kind: "struct",
    name: "",
    nameSpan: { start: 0, end: 0 },
    fields: layouts,
    size,
    typeId,
    ...(packed ? { packed: true, value: true } : {}),
  };
}

/**
 * Index of the first field named `name` in `def.fields`, or -1 when absent —
 * the same first-occurrence semantics as scanning the array with `find`, kept
 * even on the duplicate-field error path where a declaration carries two
 * fields of one name. Backed by the def's lazy `byName` memo: O(F) once, O(1)
 * afterwards, so a literal with F fields costs O(F) overall instead of O(F^2).
 */
export function structFieldIndex(def: StructDef, name: string): number {
  let byName = def.byName;
  if (byName === undefined) {
    byName = new Map<string, number>();
    for (let i = 0; i < def.fields.length; i++) {
      const fieldName = def.fields[i]!.name;
      if (!byName.has(fieldName)) byName.set(fieldName, i);
    }
    def.byName = byName;
  }
  const index = byName.get(name);
  return index === undefined ? -1 : index;
}

/**
 * The first field named `name` in `def.fields`, or undefined when absent —
 * the memoized form of `def.fields.find(f => f.name === name)` that every
 * by-name field lookup outside struct literals routes through. Backed by
 * `structFieldIndex`'s lazy `byName` memo, so a read/write over a wide struct
 * is O(1) per access instead of a linear scan per field expression.
 */
export function fieldAt(def: StructDef, name: string): FieldLayout | undefined {
  const index = structFieldIndex(def, name);
  return index === -1 ? undefined : def.fields[index];
}

/**
 * The first field at byte offset `offset` in `def.fields`, or undefined when
 * absent — the memoized form of `def.fields.find(f => f.offset === offset)`
 * behind the RC passes' per-store field question. Backed by the def's lazy
 * `byOffset` memo: O(F) once, O(1) afterwards, so a store into a wide struct
 * costs O(1) instead of a linear scan.
 */
export function fieldAtOffset(def: StructDef, offset: number): FieldLayout | undefined {
  let byOffset = def.byOffset;
  if (byOffset === undefined) {
    byOffset = new Map<number, FieldLayout>();
    for (const field of def.fields) {
      if (!byOffset.has(field.offset)) byOffset.set(field.offset, field);
    }
    def.byOffset = byOffset;
  }
  return byOffset.get(offset);
}

/**
 * Index of the first variant named `name` in `def.variants`, or -1 when
 * absent — the same first-occurrence semantics as scanning with `findIndex`,
 * backed by the def's lazy `variantByName` memo: O(V) once, O(1) afterwards,
 * so a full-variant match or constructor set is linear instead of quadratic.
 */
export function enumVariantIndex(def: EnumDef, name: string): number {
  let byName = def.variantByName;
  if (byName === undefined) {
    byName = new Map<string, number>();
    for (let i = 0; i < def.variants.length; i++) {
      const variantName = def.variants[i]!.name;
      if (!byName.has(variantName)) byName.set(variantName, i);
    }
    def.variantByName = byName;
  }
  const index = byName.get(name);
  return index === undefined ? -1 : index;
}

/**
 * The niche qualification (`EnumDef.niche`, the nullable-pointer design
 * note's law): ALL of — the compiler-provided Option framing (`genericBase`
 * === "Option"; a user generic enum never stamps), exactly two variants
 * where the carrying one (`Some`) holds exactly one slot and the nullary
 * one (`None`) holds zero, the slot's type is heap (a non-heap payload
 * already rides the inline layout — no wrapper exists to delete), and the
 * slot type's own value domain excludes 0. Every heap type's values are
 * non-null pointers, so the ONE exception is a niche-Option type itself,
 * whose None IS 0 — a nested `Option[Option[heapT]]` refuses the niche
 * (the inner's 0 would collide with the outer None: `Some(None)` and
 * `None` must stay distinguishable, which needs the outer wrapper).
 * `Result` never satisfies the nullary rule (both variants carry
 * payloads), so it stays boxed by structure alone.
 *
 * A WEAK payload refuses too, and the reason is the disposal walk's own
 * law: every walk arm dispatches strong-vs-weak per SLOT TYPE (`slot.weak`,
 * the `__rho_drop_child` / `rho_weak_drop` pick), and the boxed form's
 * second hop is what carried the payload's weak flag to the walk — the
 * wrapper's own slot layout stamps `weak: isWeak(payload)`. The niche erases
 * that hop: the word holding the weak pointer would sit in a slot whose type
 * is the Option (heap, not weak), and the walk would release a weak
 * reference as a strong child — an over-drop of the pointee's strong count.
 * Growing the walk arms repr-aware is the design's refusal condition, so
 * `Option[weak[T]]` keeps the boxed wrapper exactly as it is today.
 *
 * Read against the LAID-OUT def: the payload's own def is laid out before
 * the Option instantiates, so the recursion reads only already-complete
 * defs — the same well-foundedness the inline stamp beside it rides.
 */
function enumNicheQualifies(def: EnumDef): boolean {
  if (def.genericBase !== "Option") return false;
  if (def.variants.length !== 2) return false;
  const some = def.variants.find((v) => v.name === "Some");
  const none = def.variants.find((v) => v.name === "None");
  if (some === undefined || none === undefined) return false;
  if (some.slots.length !== 1 || none.slots.length !== 0) return false;
  const slotType = some.slots[0]!.type;
  if (!isHeap(slotType)) return false;
  if (isWeak(slotType)) return false;
  if (isNicheEnum(slotType)) return false;
  return true;
}

/**
 * Lay out enum variants. Layout: header (8) + type tag word (4) — which packs
 * the variant into its high half, `typeId | (variant << ENUM_VARIANT_SHIFT)`
 * — then the payload slots packed one after another from +12 (each aligned by
 * its wasm type, the same rule `layoutStructFields` uses). The enum size
 * accommodates the largest variant payload area.
 */
export function layoutEnumVariants(
  variants: { name: string; payloads?: RhoType[]; nameSpan: Span }[],
  typeId: number,
  /** The MACHINERY spellings' knob: `Option[T]`/`Result[T, E]` stay boxed when the layout would guard (see the forceBoxed sites). */
  forceBoxedIfGuarded = false,
  /** The def being (re-)laid out: the self-referential payload type's own
   * def, when the caller knows it — the recursion check in the inline
   * qualification needs the identity, since a re-layout's payload types name
   * the registered def the sweep mutates. Absent at the first registration
   * (a body-collection stub cannot resolve its own name yet). */
  selfDef?: EnumDef,
): EnumDef {
  const layouts: VariantLayout[] = [];
  const payloadBase = TYPE_TAG_OFFSET + 4; // payloads from +12: the variant rides the +8 word
  let maxPayloadEnd = payloadBase + 4;
  for (const variant of variants) {
    const types = variant.payloads ?? [];
    const slots: VariantSlotLayout[] = [];
    let cursor = payloadBase;
    for (const payload of types) {
      const align = alignOfType(payload);
      const size = sizeOfType(payload);
      const offset = alignTo(cursor, align);
      slots.push({
        type: payload,
        offset,
        align,
        size,
        heap: isHeap(payload),
        weak: isWeak(payload),
      });
      cursor = offset + size;
    }
    if (cursor > maxPayloadEnd) maxPayloadEnd = cursor;
    const layout: VariantLayout = {
      name: variant.name,
      payloads: types,
      slots,
    };
    layouts.push(layout);
  }
  const size = alignTo(maxPayloadEnd, 8);
  return {
    kind: "enum",
    name: "",
    nameSpan: { start: 0, end: 0 },
    variants: layouts,
    size,
    typeId,
    // The inline stamp rides the layout: the payload types are complete by
    // the time a def is laid out (a payload's own def laid out first), so the
    // qualification's recursive walk is well-founded here. A ZERO-variant
    // layout never stamps: that shape is the declaration pre-registration's
    // stub (re-laid-out from the source before any body is checked) and the
    // error recovery for a variant-less enum — both must behave boxed, or a
    // self-referential variant (`Row(Array[Self])`) resolved mid-collection
    // would read the stub's vacuous qualification.
    // The MACHINERY spellings (Option/Result instances) stay BOXED when the
    // layout would guard — a heap-handle payload slot: their downstream
    // laws (the map/set value cells, the weak entries, the dyn boxes, the
    // boundary wires, the async resolver's rows) predate the guarded
    // inline lever and speak no tag guard. The lever's stage one admits
    // user-declared enums only; a payload-less or scalar-payload Option
    // keeps the plain inline layout byte for byte. The knob rides every
    // layout call (the declaration pre-registration's stub re-layouts
    // included), so no re-stamp can resurrect the guarded shape.
    inline:
      variants.length === 0
        ? false
        : enumQualifiesInline(variants, typeId) &&
          !(forceBoxedIfGuarded && layouts.some((l) => l.slots.some((slot) => slot.heap))),
  };
}

/**
 * Lay out a closure object's capture area. The object is header (8) + type tag
 * (4) + function table slot (4), with captures packed from +16 under the same
 * alignment rule `layoutStructFields` applies to struct fields (i64/f64
 * 8-aligned, everything else 4).
 */
export function layoutClosureCaptures(captureTypes: RhoType[], typeId: number): ClosureDef {
  const layouts: FieldLayout[] = [];
  let cursor = TYPE_TAG_OFFSET + 8; // fn table slot lives at +12; captures start at +16
  captureTypes.forEach((type, index) => {
    const align = alignOfType(type);
    const size = sizeOfType(type);
    const offset = alignTo(cursor, align);
    layouts.push({
      name: `cap${index}`,
      type,
      offset,
      align,
      size,
      heap: isHeap(type),
      weak: isWeak(type),
    });
    cursor = offset + size;
  });
  return {
    kind: "closure",
    typeId,
    captures: layouts,
    size: alignTo(cursor, 8),
  };
}

/**
 * Type context: interns primitive types and registers user-declared structs and enums.
 */
/**
 * One chain node of `tupleType`'s identity memo: `leaf` is the interned
 * tuple type for the element prefix ending here, `kids` extends the chain by
 * the next element's identity.
 */
interface TupleMemoNode {
  leaf?: StructType;
  kids: Map<RhoType, TupleMemoNode>;
}

/**
 * Whether a type object is a canonical interned instance — one shared object
 * per distinct type (the prim table, the `named` registrations, the interned
 * fn/dyn tables, the Bytes singleton). Only these ride the identity memos:
 * the per-mention composites (array/map/set/weak, the fresh error poisons)
 * have no stable identity, and keying on it would retain an entry per
 * mention instead of one per distinct type.
 */
function isInternedTypeObject(t: RhoType): boolean {
  switch (t.kind) {
    case "prim":
    case "struct":
    case "enum":
    case "handle":
    case "fn":
    case "dyn":
    case "bytes":
      return true;
    default:
      return false;
  }
}

export class TypeContext {
  // Mutable (not readonly) so `revive` can install a transferred clone's
  // tables after a worker boundary.
  private prims = new Map<PrimName, PrimType>();
  private named = new Map<string, RhoType>();
  private fns = new Map<string, FnType>();
  private dyns = new Map<string, DynType>();
  private closureLayouts = new Map<string, ClosureDef>();
  /** Heap cell layouts for mutably captured variables, keyed by value type. */
  private cellLayouts = new Map<string, StructDef>();
  /** The unboxed-array tags minted per qualifying struct (see unboxedArrayTagFor). */
  private unboxedArrayTags = new Map<number, StructDef>();
  /** The guarded-group-array tags minted per qualifying enum (see guardedGroupArrayTagFor). */
  private guardedArrayTags = new Map<number, EnumDef>();
  /**
   * Identity-keyed memos in front of the spelling-keyed Option/Result/tuple
   * interns below (`getOrCreateOption`/`getOrCreateResult`/`tupleType`): the
   * dominant arguments are interned singletons, so the calls answer on
   * pointer compares and skip the key-string build entirely. Entries are
   * written only with what the string path answered, so a memo hit and a
   * string hit return the same object by construction; fresh per-mention
   * composites are never memoized (see `isInternedTypeObject`).
   */
  private optionMemos = new Map<RhoType, EnumType>();
  private trapKindType: EnumType | undefined = undefined;
  private resultMemos = new Map<RhoType, Map<RhoType, EnumType>>();
  private tupleMemos: TupleMemoNode = { kids: new Map<RhoType, TupleMemoNode>() };
  /** The extern handle declarations, in registration order. */
  private handles: HandleType[] = [];
  /**
   * The builtin `dynamic` handle, minted on first mention: the
   * def's type tag joins the tag sequence only when a program uses the
   * type, so a module that never writes `dynamic` keeps the tag order
   * and the whole section unchanged.
   */
  private dynamicHandleType: HandleType | undefined;
  /** Set at the first resolved mention: the def joins `handles` from here. */
  private dynamicRegistered = false;
  private nextTypeId = 16;

  constructor() {
    const primDefs: [PrimName, WasmVal | "none", boolean][] = [
      ["i32", "i32", false],
      ["i64", "i64", false],
      ["f32", "f32", false],
      ["f64", "f64", false],
      ["bool", "i32", false],
      ["byte", "i32", false],
      ["u32", "i32", false],
      ["u16", "i32", false],
      ["u64", "i64", false],
      ["i8", "i32", false],
      ["i16", "i32", false],
      // The 16-bit float STORAGE types: IEEE binary16 and
      // bfloat16. No arithmetic, no literals, no ordering — storage and the
      // conversion surface only (`toF32` exact, `fromF32` round-to-nearest
      // even, `toBits`/`fromBits` the bit pattern). The value rides the
      // i32 lane (one wasm local per scalar, the locals law never packs);
      // only the MEMORY placements pack (packed-struct fields at 2 bytes,
      // Array elements at 2-byte slots — the half-packed family).
      ["f16", "i32", false],
      ["bf16", "i32", false],
      ["char", "i32", false],
      ["string", "i32", true],
      ["unit", "none", false],
      ["v128", "v128", false],
      // The six lane-typed vector primitives (F32x4, I32x4, F64x2, I64x2,
      // I16x8, I8x16) — the typed SIMD surface. Each is the same prim-v128
      // value as `V128` (one wasm v128 local, pure, never on the heap) with
      // the lane family in the TYPE, so mixing families is the ordinary type
      // error and the operators/methods read the family off the receiver.
      ["f32x4", "v128", false],
      ["i32x4", "v128", false],
      ["f64x2", "v128", false],
      ["i64x2", "v128", false],
      ["i16x8", "v128", false],
      ["i8x16", "v128", false],
    ];
    for (const [name, wasm, heap] of primDefs) {
      const t: PrimType = { kind: "prim", name, wasm, heap };
      this.prims.set(name, t);
      // The SIMD primitives register under their PascalCase surface
      // spellings only: the lowercase internal names are not types the
      // language accepts, so a stray `v128`/`f32x4` in source is a loud
      // unknown-type error, not an alias.
      this.named.set(isSimdLanesName(name) ? simdSurfaceName(name) : name === "v128" ? "V128" : name, t);
    }
    this.named.set("Bytes", { kind: "bytes" });
  }

  prim(name: PrimName): PrimType {
    const t = this.prims.get(name);
    if (!t) throw new Error(`unknown primitive type: ${name}`);
    return t;
  }

  /** Surface spellings of all primitive types (for declaration-time name validation). */
  primNames(): Set<string> {
    return new Set(
      [...this.prims.keys()].map((name) => (isSimdLanesName(name) ? simdSurfaceName(name) : name === "v128" ? "V128" : name)),
    );
  }

  get i32(): PrimType {
    return this.prim("i32");
  }
  get i64(): PrimType {
    return this.prim("i64");
  }
  get f32(): PrimType {
    return this.prim("f32");
  }
  get f64(): PrimType {
    return this.prim("f64");
  }
  get bool(): PrimType {
    return this.prim("bool");
  }
  get byte(): PrimType {
    return this.prim("byte");
  }
  /** The 32-bit unsigned primitive: an i32 local read as a bit pattern. */
  get u32(): PrimType {
    return this.prim("u32");
  }
  /** The 16-bit unsigned primitive: an i32 local, masked to 0..65535. */
  get u16(): PrimType {
    return this.prim("u16");
  }
  /** The 64-bit unsigned primitive: an i64 local read as a bit pattern. */
  get u64(): PrimType {
    return this.prim("u64");
  }
  /** The 8-bit signed primitive: an i32 local, sign-extended after every op. */
  get i8(): PrimType {
    return this.prim("i8");
  }
  /** The 16-bit signed primitive: an i32 local, sign-extended after every op. */
  get i16(): PrimType {
    return this.prim("i16");
  }
  get char(): PrimType {
    return this.prim("char");
  }
  get string(): PrimType {
    return this.prim("string");
  }
  get unit(): PrimType {
    return this.prim("unit");
  }
  get bytes(): BytesType {
    return { kind: "bytes" };
  }
  /** The 128-bit SIMD vector primitive (`V128` at the surface). */
  get v128(): PrimType {
    return this.prim("v128");
  }
  /** One lane-typed vector primitive by its family (`F32x4`, `I32x4`, ...). */
  simd(lanes: SimdLanes): PrimType {
    return this.prim(lanes);
  }
  get f32x4(): PrimType {
    return this.prim("f32x4");
  }
  get i32x4(): PrimType {
    return this.prim("i32x4");
  }
  get f64x2(): PrimType {
    return this.prim("f64x2");
  }
  get i64x2(): PrimType {
    return this.prim("i64x2");
  }
  get i16x8(): PrimType {
    return this.prim("i16x8");
  }
  get i8x16(): PrimType {
    return this.prim("i8x16");
  }

  /**
   * The compiler-provided `Range` value struct (the design record's range
   * law): four `i32` words — start, end, step, flags — `sizeOf(Range) ==
   * 16`, no allocation, riding every value placement a value struct rides.
   * Materialized on first naming (the TrapInfo law — the used-type law the
   * dynamic handle keeps: a program that never names `Range` carries no
   * def, no tag, no section growth), and the NAME is taken from the start
   * (`builtinTypeNameTaken` — a user `struct Range` refuses as the
   * duplicate it is). The fields carry the walk's whole state: bit 0 of
   * `flags` says the start is set, bit 1 the end, bit 2 the end inclusive
   * (the `..=` spelling); the walk's own cursor state rides bits 3
   * (started) and 4 (exhausted). The accessor is the identity the range
   * surfaces read — the def pointer, so a surface never confuses it with a
   * user struct of the same spelling.
   */
  getOrCreateRange(): StructType {
    const existing = this.named.get("Range");
    if (existing !== undefined && existing.kind === "struct") return existing;
    const zeroSpan: Span = { start: 0, end: 0 };
    const t = this.defineStruct("Range", zeroSpan, [
      { name: "start", type: this.prim("i32"), nameSpan: zeroSpan },
      { name: "end", type: this.prim("i32"), nameSpan: zeroSpan },
      { name: "step", type: this.prim("i32"), nameSpan: zeroSpan },
      { name: "flags", type: this.prim("i32"), nameSpan: zeroSpan },
    ]);
    t.def.value = true;
    t.def.exported = true;
    t.def.provided = true;
    return t;
  }

  /**
   * The compiler-provided type names taken before any user declaration: a
   * user `struct Range` refuses as the duplicate it is (the range law's
   * compiler-provided surface). The def itself materializes on first
   * naming (the used-type law), but the NAME is the builtin surface's from
   * the start. TrapInfo and TrapKind are deliberately not here — their own
   * laws let a program's declaration shadow the provided shape.
   */
  builtinTypeNameTaken(name: string): boolean {
    return name === "Range";
  }

  getOrCreateOption(inner: RhoType): EnumType {
    // Identity fast path in front of the spelling key below: the inner type
    // is usually an interned singleton (every prim is), so the dominant
    // calls answer on one pointer compare and never build the key string.
    // Fresh per-mention composites (array/map/set/weak) are not memoized —
    // keying on their identity would retain an entry per mention — and take
    // the string-keyed path unchanged, as does every miss.
    if (isInternedTypeObject(inner)) {
      const memoed = this.optionMemos.get(inner);
      if (memoed !== undefined) return memoed;
    }
    const key = `Option[${typeName(inner)}]`;
    const existing = this.named.get(key);
    if (existing !== undefined && existing.kind === "enum") {
      if (isInternedTypeObject(inner)) this.optionMemos.set(inner, existing);
      return existing;
    }
    const zeroSpan: Span = { start: 0, end: 0 };
    const t = this.defineEnum(key, zeroSpan, [
      { name: "Some", payloads: [inner], nameSpan: zeroSpan },
      { name: "None", nameSpan: zeroSpan },
    ]);
    t.def.genericBase = "Option";
    t.def.typeArgs = [inner];
    // The niche stamp rides the layout's completion: the payload's own def
    // is laid out before this instantiation (a nested Option went through
    // this same site first), so the qualification's recursion reads only
    // already-complete defs. Stamped HERE — the one site the Option framing
    // is minted — a user generic enum never stamps, whatever its shape.
    t.def.niche = enumNicheQualifies(t.def);
    if (isInternedTypeObject(inner)) this.optionMemos.set(inner, t);
    return t;
  }

  /**
   * The panic hook's `TrapInfo`, the one fact a registered hook reads: the
   * trap record's kind word, the record's message (empty when the kind
   * carries none), the entry source path (empty when the compile got none),
   * the failing site's byte offset, and — debug builds — one entry per
   * shadow-stack frame, innermost first (release answers the empty array).
   * A compiler-provided heap struct materialized on first naming (the
   * Option/Result law): the ordinary layout, tag, disposal walk and Show
   * machinery a user struct gets. A hook function's parameter is the only
   * place a program names it; `setPanicHook`'s own check resolves through
   * the same constructor.
   */
  getOrCreateTrapInfo(): StructType {
    const existing = this.named.get("TrapInfo");
    if (existing !== undefined && existing.kind === "struct") {
      return existing;
    }
    const zeroSpan: Span = { start: 0, end: 0 };
    return this.defineStruct("TrapInfo", zeroSpan, [
      { name: "kind", type: this.prim("i32"), nameSpan: zeroSpan },
      { name: "msg", type: this.prim("string"), nameSpan: zeroSpan },
      { name: "file", type: this.prim("string"), nameSpan: zeroSpan },
      { name: "offset", type: this.prim("i32"), nameSpan: zeroSpan },
      { name: "frames", type: { kind: "array", elem: this.prim("string") }, nameSpan: zeroSpan },
    ]);
  }

  /**
   * The library trap entry's closed kind set, materialized on first need
   * (the TrapKind law, the TrapInfo law's twin): a compiler-provided inline
   * enum whose four variants name the ABI's library kinds — `InvariantFailed`
   * (14), `UnsupportedShape` (15), `BufferChanged` (16), `DenseIndexOob`
   * (17). A program names it in exactly one place: the first parameter of a
   * trap entry (the std trap unit's `raise` is the sanctioned one), whose
   * remaining parameters are three `i32` operand words and whose answer is
   * unit. Every call to an entry-shaped function lowers as the trap itself —
   * the call site is the record's site — so the kind value never crosses a
   * frame: the enum exists for the type checking (a kind outside the closed
   * set is a type error, the zero-cost spelling of "a small closed set"),
   * and a computed kind is an ordinary inline-enum value flowing into the
   * call like any scalar argument.
   */
  getOrCreateTrapKind(): EnumType {
    // The compiler's own def rides a field, not the named table: a program
    // declaring its own `enum TrapKind` overwrites the table's entry (its
    // ordinary enum wins every user spelling), and the entry law must keep
    // reading THE closed set — the identity the entry-shape predicate
    // matches — never the shadow.
    if (this.trapKindType !== undefined) {
      return this.trapKindType;
    }
    const zeroSpan: Span = { start: 0, end: 0 };
    this.trapKindType = this.defineEnum("TrapKind", zeroSpan, [
      { name: "InvariantFailed", nameSpan: zeroSpan },
      { name: "UnsupportedShape", nameSpan: zeroSpan },
      { name: "BufferChanged", nameSpan: zeroSpan },
      { name: "DenseIndexOob", nameSpan: zeroSpan },
    ]);
    return this.trapKindType;
  }

  /**
   * The `JsError` the `throws` extern groups answer: the caught host
   * exception's constructor name (`"TypeError"`, `"RangeError"`, a DOM
   * exception's name) and its message text — the two facts a rho `match`
   * can tell apart without parsing anything else. A compiler-provided heap
   * struct materialized on first need (the TrapInfo law): the ordinary
   * layout, tag, disposal walk and Show machinery a user struct gets. Only
   * a throws-marked extern's `Result` Err arm and the dynamic surface's
   * leaf-conversion door name it — the two arms the boundary's catch law
   * builds itself.
   */
  getOrCreateJsError(): StructType {
    const existing = this.named.get("JsError");
    if (existing !== undefined && existing.kind === "struct") {
      return existing;
    }
    const zeroSpan: Span = { start: 0, end: 0 };
    return this.defineStruct("JsError", zeroSpan, [
      { name: "name", type: this.prim("string"), nameSpan: zeroSpan },
      { name: "message", type: this.prim("string"), nameSpan: zeroSpan },
    ]);
  }

  getOrCreateResult(okType: RhoType, errType: RhoType): EnumType {
    // Identity fast path (see getOrCreateOption): the `?` operator's dominant
    // shapes — both arms prims or interned nominals — answer on two pointer
    // compares; every other shape falls through to the spelling key unchanged.
    if (isInternedTypeObject(okType) && isInternedTypeObject(errType)) {
      let okMemo = this.resultMemos.get(okType);
      if (okMemo === undefined) {
        okMemo = new Map<RhoType, EnumType>();
        this.resultMemos.set(okType, okMemo);
      }
      const memoed = okMemo.get(errType);
      if (memoed !== undefined) return memoed;
    }
    const key = `Result[${typeName(okType)}, ${typeName(errType)}]`;
    const existing = this.named.get(key);
    if (existing !== undefined && existing.kind === "enum") {
      if (isInternedTypeObject(okType) && isInternedTypeObject(errType)) {
        this.resultMemos.get(okType)!.set(errType, existing);
      }
      return existing;
    }
    const zeroSpan: Span = { start: 0, end: 0 };
    const t = this.defineEnum(key, zeroSpan, [
      { name: "Ok", payloads: [okType], nameSpan: zeroSpan },
      { name: "Err", payloads: [errType], nameSpan: zeroSpan },
    ]);
    t.def.genericBase = "Result";
    t.def.typeArgs = [okType, errType];
    if (isInternedTypeObject(okType) && isInternedTypeObject(errType)) {
      this.resultMemos.get(okType)!.set(errType, t);
    }
    return t;
  }

  /** Look up a type by name (primitives included); undefined if not registered. */
  lookup(name: string): RhoType | undefined {
    return this.named.get(name);
  }

  /**
   * The registered type names (primitives, user structs and enums, built-in
   * instantiations) — the candidate pool behind an "unknown type" did-you-mean.
   * Error-path only; the map can be large, so nothing calls this on the hot path.
   */
  typeNames(): string[] {
    return [...this.named.keys()];
  }

  /** The registered struct type names — the pool behind an unknown-struct suggestion. */
  structNames(): string[] {
    const names: string[] = [];
    for (const [name, t] of this.named) {
      if (t.kind === "struct") names.push(name);
    }
    return names;
  }

  /** The registered enum type names — the pool behind an unknown-enum suggestion. */
  enumNames(): string[] {
    const names: string[] = [];
    for (const [name, t] of this.named) {
      if (t.kind === "enum") names.push(name);
    }
    return names;
  }

  /**
   * Mint the next runtime type id. Ids ride the type-tag word's low half
   * (enums pack their variant into the high half — see ENUM_VARIANT_SHIFT),
   * so the supply is capped at 65536 registered layouts; exceeding it is a
   * compiler crash, not a silent tag-word corruption.
   */
  private mintTypeId(): number {
    const typeId = this.nextTypeId++;
    if (typeId > TYPE_TAG_LOW_MASK) {
      throw new Error(`type id budget exhausted (${typeId} > ${TYPE_TAG_LOW_MASK}): the packed enum tag law caps a program at 65536 registered types`);
    }
    return typeId;
  }

  /**
   * Register a struct type with the given field types. The returned def is filled
   * in with name/layout so it can be referenced before field types are final.
   */
  defineStruct(name: string, nameSpan: Span, fieldTypes: { name: string; type: RhoType; nameSpan: Span }[]): StructType {
    const typeId = this.mintTypeId();
    const def = layoutStructFields(fieldTypes, typeId);
    def.name = name;
    def.nameSpan = nameSpan;
    const t: StructType = { kind: "struct", def };
    this.named.set(name, t);
    return t;
  }

  defineEnum(name: string, nameSpan: Span, variantTypes: { name: string; payloads?: RhoType[]; nameSpan: Span }[]): EnumType {
    const typeId = this.mintTypeId();
    // A GENERIC instance's key spells the type arguments ("Tree[i32]") —
    // the same boxed-until-stage-two law the Option/Result spellings keep.
    const def = layoutEnumVariants(variantTypes, typeId, forceBoxedIfGuarded(name) || name.includes("["));
    def.name = name;
    def.nameSpan = nameSpan;
    const t: EnumType = { kind: "enum", def };
    this.named.set(name, t);
    return t;
  }

  /**
   * Register one `extern "ns" type/class Name` handle declaration: the
   * nominal type interning under its name (every mention resolves here),
   * its runtime def minting a type tag the drop walk dispatches on. The
   * def keeps the namespace and the declared name; the module assembly
   * ranks namespaces (the section's table) and the emitter lays the
   * object out. Registered once per declaration — the caller refuses
   * duplicates before this runs.
   */
  defineHandle(ns: string, name: string, nameSpan: Span): HandleType {
    const typeId = this.mintTypeId();
    const def: HandleDef = { kind: "handle", typeId, ns, nsIndex: 0, name, size: 20 };
    const t: HandleType = { kind: "handle", def };
    this.named.set(name, t);
    void nameSpan;
    this.handles.push(t);
    return t;
  }

  /** The module's handle defs, in declaration order (the emitter's tables). */
  handleDefs(): HandleDef[] {
    return this.handles.map((t) => t.def);
  }

  /**
   * The builtin `dynamic` handle type: one def, minted at the
   * first call, ns `js` (the namespace the dynamic bridge's doors live in).
   * The caller marks the type USED through `markDynamicUsed` — only used
   * defs join the module's handle list, so the drop walk, the release
   * import and the namespace table carry the surface exactly when a
   * program writes the type.
   */
  dynamicHandle(): HandleType {
    if (this.dynamicHandleType === undefined) {
      const typeId = this.mintTypeId();
      const def: HandleDef = { kind: "handle", typeId, ns: "js", nsIndex: 0, name: "dynamic", size: 20, dynamic: true };
      this.dynamicHandleType = { kind: "handle", def };
    }
    return this.dynamicHandleType;
  }

  /**
   * The first resolved mention of `dynamic` in a program: the def joins the
   * module's handle list (the drop walk's per-tag branch, the
   * `rho.js_release` import provision, the namespace table). One call per
   * module — every later mention resolves to the same interned type.
   */
  markDynamicUsed(): HandleType {
    const t = this.dynamicHandle();
    if (!this.dynamicRegistered) {
      this.dynamicRegistered = true;
      this.handles.push(t);
    }
    return t;
  }

  /**
   * Intern a function type. Function types are structural, so the canonical
   * instance is keyed by the printed type; `typesEqual` still compares
   * structurally, which keeps the two notions independent.
   */
  internFn(params: RhoType[], ret: RhoType): FnType {
    const key = `${typeName(ret)}<-${params.map(typeName).join("|")}`;
    const existing = this.fns.get(key);
    if (existing !== undefined) return existing;
    const t: FnType = { kind: "fn", params, ret };
    this.fns.set(key, t);
    return t;
  }

  /**
   * Intern a trait object type by trait name, so every mention of `dyn Shape`
   * in a module resolves to the same object and `typesEqual`'s name compare
   * agrees with pointer identity.
   */
  internDyn(traitName: string): DynType {
    const key = `dyn ${traitName}`;
    const existing = this.dyns.get(key);
    if (existing !== undefined) return existing;
    const t: DynType = { kind: "dyn", traitName };
    this.dyns.set(key, t);
    return t;
  }

  /**
   * Intern a tuple type for the given element types. Tuples are anonymous
   * structs: the canonical instance is keyed by its printed spelling
   * (`"(i32, string)"`), its fields are positional (`"0"`, `"1"`, ...) laid
   * out exactly like struct fields, and every pass after the checker treats
   * it through the ordinary struct machinery (allocation, field access, RC,
   * drop dispatch). Two occurrences of the same element-type list share one
   * def, so `typesEqual` stays nominal (same def) and still agrees with the
   * structural spelling.
   */
  tupleType(elems: RhoType[]): StructType {
    // Identity fast path in front of the spelling key below (see
    // getOrCreateOption): a chain of pointer compares per element. A chain
    // through a fresh composite element is not memoized (it would retain a
    // node per mention); that call — and every miss — takes the string path
    // unchanged.
    let node: TupleMemoNode | undefined = this.tupleMemos;
    for (const e of elems) {
      if (node === undefined || !isInternedTypeObject(e)) {
        node = undefined;
        break;
      }
      let next = node.kids.get(e);
      if (next === undefined) {
        next = { kids: new Map<RhoType, TupleMemoNode>() };
        node.kids.set(e, next);
      }
      node = next;
    }
    if (node !== undefined && node.leaf !== undefined) {
      return node.leaf;
    }
    const key = `(${elems.map(typeName).join(", ")})`;
    const existing = this.named.get(key);
    if (existing !== undefined && existing.kind === "struct" && existing.def.isTuple) {
      if (node !== undefined) node.leaf = existing;
      return existing;
    }
    const typeId = this.mintTypeId();
    const zeroSpan: Span = { start: 0, end: 0 };
    const def = layoutStructFields(
      elems.map((type, index) => ({ name: String(index), type, nameSpan: zeroSpan })),
      typeId,
    );
    def.name = key;
    def.nameSpan = zeroSpan;
    def.isTuple = true;
    const t: StructType = { kind: "struct", def };
    this.named.set(key, t);
    if (node !== undefined) node.leaf = t;
    return t;
  }

  /**
   * Intern a fixed-array type `[T; N]`. The def is an anonymous VALUE struct
   * with N positional fields ("0".."N-1"), each of type `elem`, laid out by
   * the ordinary `layoutStructFields` — so a `[T; N]` field of a containing
   * object embeds its members inline member-wise (each element at the packed
   * offset the shared alignment rule computes), nested arrays flatten
   * depth-first (`[[i32; 2]; 3]` is six i32 members), and the parameter ABI
   * flattens to N wasm parameters in element order, exactly like a value
   * struct's fields. The canonical instance is keyed by the printed
   * spelling (`"[i32; 3]"`), so two occurrences of the same `[T; N]` share
   * one def and `typesEqual` stays nominal (same def) while agreeing with
   * the structural spelling. The caller (the checker's type resolution) has
   * already run the element law — non-heap `T`, `N >= 1`; the interner never
   * sees a refused shape. The def takes a runtime type id like every def
   * (harmless: nothing of this type is ever allocated or tagged).
   */
  fixArrayType(elem: RhoType, n: number): StructType {
    const key = `[${typeName(elem)}; ${n}]`;
    const existing = this.named.get(key);
    if (existing !== undefined && existing.kind === "struct" && existing.def.fixArray !== undefined) {
      return existing;
    }
    const typeId = this.mintTypeId();
    const zeroSpan: Span = { start: 0, end: 0 };
    // A fixed array over a PACKED element is itself packed: its anonymous
    // def lays the elements out at the element's packed stride (12-byte
    // `[Vertex; 3]`, not three word-slotted groups), so every placement the
    // array travels to — a heap field's span, an inline array element, the
    // member walk — speaks the packed law. A fixed array over scalars or
    // non-packed value structs keeps the word-slot law.
    const elemPacked = elem.kind === "struct" && elem.def.packed === true;
    const def = layoutStructFields(
      Array.from({ length: n }, (_, index) => ({ name: String(index), type: elem, nameSpan: zeroSpan })),
      typeId,
      { packed: elemPacked },
    );
    def.name = key;
    def.nameSpan = zeroSpan;
    def.value = true;
    def.fixArray = { elem, n };
    const t: StructType = { kind: "struct", def };
    this.named.set(key, t);
    return t;
  }

  /**
   * Intern a slice type `Slice[T]` — the borrowing three-i32 view (owner,
   * start, len) over an `Array[T]` region (`Bytes` slices at `Slice[byte]`).
   * The def is an anonymous VALUE struct with three fixed i32 fields, laid
   * out by the ordinary `layoutStructFields` (members at offsets 0/4/8), so
   * a slice value is three consecutive wasm locals everywhere: a binding, a
   * parameter (the ABI flattens to three i32s per `flattenWasmParams`), a
   * call operand, a plain member copy on assignment. The canonical instance
   * is keyed by the printed spelling (`"Slice[i32]"`), so two occurrences of
   * the same `Slice[T]` share one def and `typesEqual` stays nominal (same
   * def) while agreeing with the structural spelling. The caller (the
   * checker's type resolution) has already run the element law; the interner
   * never sees a refused shape. The def takes a runtime type id like every
   * def (harmless: nothing of this type is ever allocated or tagged — a
   * slice is never a heap object).
   */
  sliceType(elem: RhoType): SliceType {
    const key = `Slice[${typeName(elem)}]`;
    const existing = this.named.get(key);
    if (existing !== undefined && isSlice(existing)) {
      return existing;
    }
    const typeId = this.mintTypeId();
    const zeroSpan: Span = { start: 0, end: 0 };
    const def = layoutStructFields(
      [
        { name: "owner", type: this.i32, nameSpan: zeroSpan },
        { name: "start", type: this.i32, nameSpan: zeroSpan },
        { name: "len", type: this.i32, nameSpan: zeroSpan },
      ],
      typeId,
    );
    def.name = key;
    def.nameSpan = zeroSpan;
    def.value = true;
    def.slice = { elem };
    const t: SliceType = { kind: "struct", def: def as StructDef & { slice: { elem: RhoType } } };
    this.named.set(key, t);
    return t;
  }

  /**
   * The packed-struct VIEW type `View[S]` over a `#[repr(packed)]` struct S
   * — `S.view(bytes, byteOffset)`'s answer, interned by its printed
   * spelling exactly like `Slice[T]`. The def is a two-i32 value group
   * (`owner` — the region's data pointer — and `off`, the view's byte
   * offset), so binding, assignment, argument passing and returns ride the
   * ordinary group machinery; the elem rides the marker for the field laws
   * (reads and writes at the elem's PACKED offsets, the surface refusal for
   * everything else). The elem's own def is untouched — the view borrows
   * its layout, never its value form.
   */
  packedViewType(structType: StructType): StructType {
    const key = `View[${typeName(structType)}]`;
    const existing = this.named.get(key);
    if (existing !== undefined && existing.kind === "struct" && existing.def.view !== undefined) {
      return existing;
    }
    const typeId = this.mintTypeId();
    const zeroSpan: Span = { start: 0, end: 0 };
    const def = layoutStructFields(
      [
        { name: "owner", type: this.i32, nameSpan: zeroSpan },
        { name: "off", type: this.i32, nameSpan: zeroSpan },
      ],
      typeId,
    );
    def.name = key;
    def.nameSpan = zeroSpan;
    def.value = true;
    def.view = { elem: structType };
    const t: StructType = { kind: "struct", def };
    this.named.set(key, t);
    return t;
  }

  /**
   * The heap layout of a `dyn Trait` box holding `payloadType`. The box reuses
   * the closure object shape: header + type tag at +8, the vtable base (a
   * funcref-table slot) at +12 where a closure keeps its hoisted body's slot,
   * and the payload as the single "capture" from +16. Interning the layout per
   * payload type is what lets `rho_drop` release the payload with the existing
   * capture-disposal dispatch — a dying box drops exactly like a closure with
   * one heap capture.
   */
  dynLayout(payloadType: RhoType): ClosureDef {
    return this.closureLayout([payloadType]);
  }

  /**
   * Intern a closure capture layout for the given capture type list. The
   * interning key is the captures' layout content (alignment, size, heap-ness,
   * weakness per capture), not their nominal names: two closure shapes whose
   * captures lay out identically — generic instantiations included — share one
   * registered type id, so the registry and the drop dispatch carry one row
   * for them. A closure object's behavior lives in the funcref-table slot the
   * instance stores at +12, never in the layout, so the sharing is invisible
   * to dispatch: only the allocation's tag and the disposal branch merge.
   */
  closureLayout(captureTypes: RhoType[]): ClosureDef {
    const key = captureTypes.map((t) => this.layoutKeyOf(t)).join("|");
    const existing = this.closureLayouts.get(key);
    if (existing !== undefined) return existing;
    const typeId = this.mintTypeId();
    const def = layoutClosureCaptures(captureTypes, typeId);
    this.closureLayouts.set(key, def);
    return def;
  }

  /**
   * The layout-relevant content of one field type: the alignment, the size,
   * the heap-ness and the weakness — the four facts `layoutStructFields`
   * reads and the drop dispatch's branch reads back. Two types that agree
   * here lay out identically, dispose identically and take one registry
   * row; instantiations over same-layout types share the interning key
   * regardless of their nominal names.
   */
  private layoutKeyOf(type: RhoType): string {
    return `${alignOfType(type)}/${sizeOfType(type)}/${isHeap(type) ? 1 : 0}/${isWeak(type) ? 1 : 0}`;
  }

  /**
   * The heap cell type a mutably captured `let mut` variable lives in: a
   * one-field struct (`value: T`) allocated at the declaration. The enclosing
   * function and every capturing closure hold strong references to the cell;
   * `rho_drop` releases the boxed value through the ordinary struct drop
   * dispatch. Cells are invisible to the type system (a boxed variable still
   * has type `T` everywhere) and are not registered as user-writable names.
   * The interning key is the layout content, not the value type's name: two
   * cells over same-layout types (generic instantiations included) share one
   * registered type id, so the registry and the drop dispatch carry one row
   * where the nominal spellings would have carried two.
   */
  cellDef(valueType: RhoType): StructDef {
    const key = `cell|${this.layoutKeyOf(valueType)}`;
    const existing = this.cellLayouts.get(key);
    if (existing !== undefined) return existing;
    const typeId = this.mintTypeId();
    const zeroSpan: Span = { start: 0, end: 0 };
    const def = layoutStructFields([{ name: "value", type: valueType, nameSpan: zeroSpan }], typeId);
    def.name = `Cell[${typeName(valueType)}]`;
    this.cellLayouts.set(key, def);
    return def;
  }

  /**
   * The unboxed-element array tag for one qualifying heap struct, minted
   * once and memoized on the def (see StructDef.unboxedArrayTag). The
   * qualification walk is `unboxedStructLayout`'s (grouparray.ts): the
   * caller passes the layout it derived, so the mint and the layout answer
   * ride together and a refused struct never mints.
   */
  unboxedArrayTagFor(def: StructDef): number {
    if (def.unboxedArrayTag !== undefined) return def.unboxedArrayTag;
    const tag = this.mintTypeId();
    def.unboxedArrayTag = tag;
    this.unboxedArrayTags.set(tag, def);
    return tag;
  }

  /**
   * The guarded-group-array tag for one qualifying inline enum (an element
   * whose layout carries heap handles), minted once and memoized on the def
   * (see EnumDef.guardedArrayTag). The qualification is
   * `inlineEnumGuardSlots`' non-empty answer; the caller checks it, so a
   * plain inline enum never mints.
   */
  guardedGroupArrayTagFor(def: EnumDef): number {
    if (def.guardedArrayTag !== undefined) return def.guardedArrayTag;
    const tag = this.mintTypeId();
    def.guardedArrayTag = tag;
    this.guardedArrayTags.set(tag, def);
    return tag;
  }

  /**
   * Every guarded-group-array shape this module minted (the disposal walk's
   * per-shape branches): one row per tagged enum, in tag order for
   * deterministic emission.
   */
  guardedGroupArrayShapes(): GuardedGroupArrayShape[] {
    const rows: GuardedGroupArrayShape[] = [];
    const tags = [...this.guardedArrayTags.keys()].sort((a, b) => a - b);
    for (const tag of tags) {
      const def = this.guardedArrayTags.get(tag)!;
      const layout = groupArrayLayoutOfEnum(def);
      if (layout === undefined) continue;
      const guards = inlineEnumGuardSlots(def);
      if (guards.length === 0) continue;
      rows.push({
        tag,
        stride: layout.stride,
        suffix: layout.suffix,
        tagOffset: layout.members[0]?.offset ?? 0,
        guardMembers: guards.map((g) => ({ offset: g.offset, mask: g.mask, wide: g.wide })),
      });
    }
    return rows;
  }

  /**
   * Every unboxed-array shape this module minted (for the disposal walk's
   * per-shape branches and the gc build's shape table): one row per tagged
   * struct, in tag order for deterministic emission.
   */
  unboxedArrayShapes(): UnboxedArrayShape[] {
    const rows: UnboxedArrayShape[] = [];
    const tags = [...this.unboxedArrayTags.keys()].sort((a, b) => a - b);
    for (const tag of tags) {
      const def = this.unboxedArrayTags.get(tag)!;
      const layout = unboxedStructLayout({ kind: "struct", def });
      if (layout === undefined) continue;
      rows.push({
        tag,
        stride: layout.stride,
        suffix: layout.suffix,
        handleElementOffsets: layout.handleMembers.map((i) => layout.members[i]!.offset),
        boxedOffsets: layout.members.map((m) => m.boxedOffset),
        boxedWidths: layout.members.map((m) => m.boxedBytes),
        structTypeId: def.typeId,
        structSize: def.size,
        nestedGuards: (layout.nestedGuards ?? []).map((g) => ({
          tagOffset: layout.members[g.tagMember]!.offset,
          offset: layout.members[g.handleMember]!.offset,
          mask: g.mask,
          wide: layout.members[g.handleMember]!.wasm === "i64",
        })),
      });
    }
    return rows;
  }

  /** All user-declared struct defs (for lowering and code emission). */
  structDefs(): StructDef[] {
    const out: StructDef[] = [];
    for (const t of this.named.values()) {
      if (t.kind === "struct") out.push(t.def);
    }
    return out;
  }

  enumDefs(): EnumDef[] {
    const out: EnumDef[] = [];
    for (const t of this.named.values()) {
      if (t.kind === "enum") out.push(t.def);
    }
    return out;
  }

  /** Every closure capture layout registered for this module (for emission). */
  closureDefs(): ClosureDef[] {
    return Array.from(this.closureLayouts.values());
  }

  /** Every heap cell layout registered for this module (drop dispatch). */
  cellDefs(): StructDef[] {
    return Array.from(this.cellLayouts.values());
  }

  /**
   * Rebuild a context from a structured clone (a worker transfer): the
   * clone carries the interned maps as own properties but not the class
   * prototype, and every method the query surfaces call lives on that
   * prototype. The clone's own type objects are kept as-is — the check
   * tables reference them by identity, so re-seeding the primitives from
   * the constructor would break identity comparisons. A context revived
   * this way is read-only in practice: interning into a revived context
   * would append past the transferred tables, which no consumer does.
   */
  static revive(plain: {
    prims: Map<PrimName, PrimType>;
    named: Map<string, RhoType>;
    fns: Map<string, FnType>;
    dyns: Map<string, DynType>;
    closureLayouts: Map<string, ClosureDef>;
    cellLayouts: Map<string, StructDef>;
    nextTypeId: number;
    optionMemos?: Map<RhoType, EnumType>;
    resultMemos?: Map<RhoType, Map<RhoType, EnumType>>;
    tupleMemos?: TupleMemoNode;
  }): TypeContext {
    const ctx = Object.create(TypeContext.prototype) as TypeContext;
    ctx.prims = plain.prims;
    ctx.named = plain.named;
    ctx.fns = plain.fns;
    ctx.dyns = plain.dyns;
    ctx.closureLayouts = plain.closureLayouts;
    ctx.cellLayouts = plain.cellLayouts;
    ctx.nextTypeId = plain.nextTypeId;
    // The identity memos ride the transfer when the source is a clone of a
    // real instance (their keys and answers are the clone's own type
    // objects, consistent with the cloned tables); a plain object without
    // them starts fresh.
    ctx.optionMemos = plain.optionMemos ?? new Map<RhoType, EnumType>();
    ctx.resultMemos = plain.resultMemos ?? new Map<RhoType, Map<RhoType, EnumType>>();
    ctx.tupleMemos = plain.tupleMemos ?? { kids: new Map<RhoType, TupleMemoNode>() };
    return ctx;
  }
}

/**
 * The folded VALUE of an exported function's default parameter: what the
 * `rho_abi` section spells so the generated glue can fill an omitted JS
 * argument with the same constant the rho source's call sites evaluate.
 * Scalars and strings only — a const item's initializer is itself a scalar
 * or string literal (E0210's law), so every constant a default can name
 * folds to one of these rows; an enum-constructor default is a legal
 * non-export default but has no boundary spelling (E0300 refuses it on an
 * export).
 */
export type ParamDefault =
  | { kind: "scalar"; name: string; value: number | bigint | boolean }
  | { kind: "string"; value: string };

/**
 * One parameter row of a resolved function signature. `defaultText` spells a
 * trailing parameter's `= expr` default the way the formatter would (the
 * checker writes it from the declaration's expression), so the editor
 * surfaces — signature help, hover — name the defaulted parameter and show
 * its value; `defaultValue` carries the folded VALUE the `rho_abi` section
 * spells for an EXPORTED function's default (see `ParamDefault`). Both are
 * absent on an ordinary required parameter, and a default never participates
 * in overload matching: resolution reads only these rows' types.
 */
export interface FnParamSig {
  name: string;
  type: RhoType;
  nameSpan: Span;
  /**
   * True for an ordinary (`non-self`) parameter declared `mut name: T`: the
   * body may write through the binding — the one-mutability-law's parameter
   * form (a parameter is a binding like any other). The mut-self spelling
   * keeps its own law.
   */
  mutBinding?: boolean;
  defaultText?: string;
  defaultValue?: ParamDefault;
}

/**
 * A signature's variadic shape: the trailing rest parameter (`rest: T...`),
 * the element type every gathered argument carries, and — once the callee's
 * whole body is known — whether the zero-alloc refinement applies. The
 * signature's parameter row at `paramIndex` carries the CALLEE's view:
 * `Array[elem]` (owned, storable) in the ordinary form, `Slice[elem]` under
 * the refinement (a borrowing view over the caller's storage). The marker is
 * what every surface that spells the signature reads — resolution, the LSP's
 * labels, the boundary — so none of them re-derives the shape from the
 * parameter's type.
 */
export interface VariadicSig {
  /** The rest parameter's index; always `params.length - 1`. */
  paramIndex: number;
  /** The element type every gathered argument carries (homogeneous). */
  elem: RhoType;
  /**
   * True when the callee's body never stores the rest parameter (it only
   * reads its length, its elements, and walks it): the lowering passes a
   * `Slice[elem]` view over the caller's storage and the callee's reads ride
   * the view — a spread-only call site builds nothing at all (the allocation
   * law's refined form). An export never refines: the host packs a real
   * array and the callee owns it.
   */
  refined?: boolean;
}

export interface FnSignature {
  name: string;
  nameSpan: Span;
  params: FnParamSig[];
  returnType: RhoType;
  declSpan: Span;
  /**
   * The declaration's attached `///` doc run (`doc-text.ts`'s convention),
   * as one `\n`-joined string; absent when the declaration carries none. An
   * export's doc rides the IR and the `rho_abi` section's docs record — the
   * generated `.d.ts` renders it as JSDoc — so the host's hover reads the
   * same words `rho doc` printed.
   */
  doc?: string;
  /**
   * Present when the signature is a variadic function's: the trailing rest
   * parameter and its element type (see `VariadicSig`). The parameter row at
   * `paramIndex` holds the callee's own view of the parameter — `Array[elem]`
   * ordinarily, `Slice[elem]` when `refined` is set.
   */
  variadic?: VariadicSig;
  /**
   * True when the declaration carries the `pub` mark (a module fn's own
   * boundary fact): the name sits in its module's import surface, so the
   * method-call sugar may resolve a `recv.name(...)` site to it. The
   * method-sugar eligibility reads it per name — a unit fn whose
   * declaration is not pub is not on the module's surface, and no sugar
   * resolves to it (the boundary refusal names the qualified spelling,
   * E0205). Set by the top-level signature collection; impl methods and
   * instances carry whatever their declarations spell, but no sugar reads
   * them (their names are method names, never module-qualified).
   */
  pub?: boolean;
  /**
   * True for a root-module function that is one of the compiled module's
   * exports: under the default mode (no `#[export]` anywhere) every top-level
   * `pub fn`; in explicit mode (at least one `#[export]` on a root item) only
   * the `#[export]`-annotated ones. The function is exported from the
   * compiled module and roots the dead-code walk (see emitWasm). Set only by
   * the top-level signature collection — impl methods and monomorphized
   * instances are never exports.
   */
  isExport?: boolean;
  /**
   * The JS-facing export name `#[export("jsName")]` spells, for an export
   * whose wasm export name differs from its rho name. Absent keeps the rho
   * name — the default-mode `pub fn` law and the bare `#[export]` form. The
   * emitter records this name in the export section and the `rho_abi`
   * section, so the generated declarations and the glue read it back
   * verbatim; the rho-side function name (call sites, the IR) never changes.
   */
  /**
   * The link door key (the library build's cross-module surface): present on
   * a `[lib.instantiate]` instantiation compiled into the module without a
   * call site — the canonical key the manifest listed (`map__i32`, the
   * checker's own mangled spelling). The instance roots the dead-code walk
   * and owns a `$name` door in the section's link record (the value the
   * consumer's compiler resolves the dependency's generic item through); it
   * never joins the host's export surface. Set only by the instantiate-list
   * seeding.
   */
  doorKey?: string;
  exportName?: string;
  /**
   * True for a `#[export(worker)]` export (or `#[export("jsName", worker)]`):
   * the generated glue answers the export's call with a `Promise` — the call
   * runs on a worker instance of the same module (its own memory, its own
   * heap), the result crossing by value. Refused at the module level when
   * any REQUIRED extern is declared (E0314): a worker instance binds no host
   * function, and a JS function cannot cross postMessage.
   */
  workerExport?: boolean;
  /**
   * When the function is a method that comes from a `trait` impl block, the
   * declaring trait's name; undefined for inherent methods and plain
   * functions. The checker uses this to require a matching bound when a trait
   * method is called on a type parameter.
   */
  traitName?: string;
  /**
   * The impl's target type for an impl method (the `Self` the body's
   * `Self` spellings answer): recorded at the registration so a
   * receiverless default whose FIRST PARAMETER is not `Self`-typed (the
   * protocol's `saturatingFromF64(x: f64)` shape) still reads the impl's
   * own type, never the first parameter's. Undefined for inherent methods
   * and plain functions (the inherent receiver law already answers the
   * first parameter).
   */
  implSelfType?: RhoType;
  /**
   * True for a `fn m(mut self)` method: the receiver parameter is a BORROWED
   * view of the caller's object, not an owned copy. The call site keeps the
   * receiver's reference (no retain at the call), the callee never drops the
   * receiver at frame end (the RC pass initializes params[0] to its borrowed
   * slot state instead of `"owned"`), and the body's `self` is a mutable,
   * never-moveable binding (every mention is a read; `return self` dups).
   * Refused on the carriers the mut-self design reserves: trait requirements
   * and impls, operator-trait impls, enums, and value structs (E0210).
   */
  mutSelf?: boolean;
  /**
   * True for a handle-exported type's `pub` inherent method (the handle face
   * of `#[export]`): the receiver crosses the boundary as the live handle's
   * pointer, so the calling convention is the borrowed receiver's — the call
   * site keeps the receiver's reference (no retain at the call, the same
   * spelling a `mut self` call takes) and the callee never drops the
   * receiver at frame end (the RC pass initializes params[0] to its borrowed
   * slot state). The module's live-handle side holds the strong reference for
   * as long as the host class holds the handle; the method borrows it for the
   * turn. Set with `isExport` and the dotted `exportName` by the impl
   * registration.
   */
  boundarySelf?: boolean;
  /**
   * True for a method declared inside an impl block (inherent, trait, Drop,
   * From, FromJson, and their generic-instantiation twins). The body pass
   * checks impl-method bodies BEFORE free-function bodies so a free body's
   * method calls read the exact `sliceReturnOwnerParams` owner set instead
   * of the owner-capable over-approximation, which freezes the receiver even
   * when the returned view roots at a different parameter. The residual
   * fallback (an impl body calling a not-yet-checked free function, or an
   * instance calling an instance materialized later in the drain) keeps the
   * same over-approximation — sound, it only refuses more.
   */
  isImplMethod?: boolean;
  /**
   * Declared `async` (an `async fn`): the function is a state machine. Its
   * call answers the fn's FUTURE — a compiler-provided heap frame object
   * (the `Future$<name>` struct: the state word, the parent delivery
   * closure cell, the buffered result, one field per local that crosses an
   * await) — and the body's `await`s suspend by returning from the step,
   * resuming from the delivery closures the awaited sites register. The
   * lowerer reads this mark to lower the entry and the step.
   */
  async?: boolean;
  /**
   * Present for an `extern` declaration: the wasm import the compiled module
   * binds (module and field name as declared), plus the extern's declaration
   * ordinal — the extern's index among the module's externs, which makes the
   * IR call key unique even when two declarations name the same import pair
   * with different signatures. The function has no body: the host provides
   * one at instantiation, and call sites compile to the wasm import.
   */
  extern?: {
    module: string;
    name: string;
    /** The wasm import's field name (the plain declared name) when the
     * qualification pass prefixed the rho name — preview1's namespace binds
     * by the fixed vocabulary, never the qualified spelling. */
    wasmName?: string;
    ordinal: number;
    optional?: boolean;
    /**
     * The exit intrinsic's mark: the declaration is the compiler-owned
     * intrinsic module's process-exit handoff, the one extern whose import
     * the unwind build's exit landing re-finds. Keyed on the intrinsic
     * mark the merge sets, never on the module/field pair a source
     * spelling derives — a renamed wrapper module cannot move or lose the
     * landing, and the ABI field stays pinned beside it.
     */
    exitHandoff?: boolean;
    /**
     * Declared `throws` (`extern "ns" throws fn ...;`): the boundary catches
     * the group's host exceptions into the extern's own Result — the
     * return type IS already the wrapped `Result[T, JsError]` (the checker
     * wrapped it at collection), and this mark is what the section's import
     * row records so a generated glue knows to catch. Absent for the
     * default law: the host exception propagates uncaptured.
     */
    throws?: boolean;
    /**
     * Declared `async` (`extern "ns" async fn fetch(url: string) -> string;`):
     * the group is the asynchronous kind. The wasm import carries the
     * declared parameters plus one trailing i32 ticket and answers nothing;
     * the call site registers the completion closure under the ticket and
     * the boundary's glue resolves it through the module's
     * `rho_async_resolve$<n>` export when the host's Promise settles. The
     * section's import row records the mark with the resolve ordinal (chapter
     * 8) so a generated glue types the host function as returning a Promise
     * of the declared Ok type.
     */
    async?: boolean;
  };
  /**
   * The wasm tiers the declaration's own `#[requires(...)]` contract states
   * (capabilities.ts carries the vocabulary). Set ONLY where the signature
   * has no AST node riding `fnDecls` — the externs; every body-carrying
   * function's contract is read off its `FnDecl.attributes` at the use site
   * and in the lowering. The checker's E0318 enforces the contract at the
   * uses, and the emitter records the kept functions' contracts into the
   * `rho_abi` section's feature list.
   */
  requires?: string[];
  /**
   * Present once a slice-returning function's body has been checked: the
   * indices of the parameters that are the ROOT OWNERS of the returned
   * views (the slice-return law — a view may be returned only over
   * a parameter, so the set is non-empty for every legal body). A call site
   * reads this to compute the result view's owner scope from the
   * corresponding arguments' scopes and to freeze the owner bindings
   * against mutation while the view lives. Absent while the body is still
   * unchecked (the body pass checks impl-method bodies before free-function
   * bodies, so a method call from a free body reads the exact set; the
   * residual fallback is an impl body calling a not-yet-checked free
   * function, or an instance calling one drained later); such sites fall
   * back to every owner-capable parameter (heap- or slice-typed), the sound
   * over-approximation.
   */
  sliceReturnOwnerParams?: Set<number>;
}
