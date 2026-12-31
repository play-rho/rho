/**
 * The inline group array layout: the shared law behind the group-array
 * runtime family and the lowering that names it.
 *
 * An `Array[T]` whose element `T` is an inline group — a value struct (or a
 * fixed array, the anonymous value struct) or an inline enum — stores
 * elements INLINE in the array's own data buffer, one packed group per
 * element, no header and no RC word per element. A SIMD vector element
 * (the raw `V128` or one of the six lane-typed family primitives) rides
 * the same family as a one-member group: the whole element is one 16-byte
 * slot at stride 16. The ELEMENT layout is the
 * packed member law `layoutFromWidths` spells: each flat member of
 * `groupTypeMembers(T)` at its width-aligned offset from the element's
 * start, the stride the aligned total rounded to the strictest member
 * alignment (never below one word), so element addresses stay naturally
 * aligned for every member load/store. One law for both group kinds — the
 * enum's tag word is member 0 and its payload words follow in the same
 * flat list — and the width list fully determines it, which is why the
 * runtime helpers can rebuild it from the helper name alone.
 *
 * The buffer carries no reference-count words — it is the array's own
 * object's second allocation, nothing per element — so the group arrays
 * share the scalar arrays' type tag and the disposal walk frees their
 * buffer understated at `cap * 4`, which the free-list law permits because
 * the stride is never below 4.
 *
 * The runtime family is keyed by name suffixes (`rho_array_pushgjfi` and
 * friends): `g` marks the group family, the letters that follow are the
 * members' flattened wasm widths in member order (i32 `i`, i64 `j`, f32 `f`,
 * f64 `d`). The suffix IS the layout: parsing it answers the member widths
 * the helper's signature flattens to, and the body closes over the offsets
 * and stride through the layout the caller derived from the same element
 * type. Both halves (the name law and the layout) live here so the lowering
 * and the emitter cannot disagree. A group value's LOCAL slots ride the same
 * flat width list (the emitter assigns one wasm slot per member in member
 * order), so every call operand and every multi-value result speaks the
 * widths the suffix spells — an inline enum's per-slot word layout never
 * reaches the buffer: only the member order and widths cross, and the
 * member words are variant-independent by construction.
 */

import { TYPE_TAG_OFFSET, alignTo, groupTypeMembers, inlineEnumGuardSlots, inlineEnumMembers, isVecValue, wasmOf, type EnumDef, type RhoType, type SimdLanes, type WasmVal } from "./types.js";

/**
 * The guarded member indexes of one inline enum (memoized): the payload
 * slots `inlineEnumGuardSlots` names, as FLAT member indexes. The layout
 * law reads the set to mark the member's word guarded (the O/Q suffix
 * letters); the memo follows the module's WeakMap law — defs are per-compile
 * objects, the memo dies with its def.
 */
const guardedMemberSets = new WeakMap<EnumDef, Set<number>>();

function guardedMemberSet(def: EnumDef): Set<number> {
  let set = guardedMemberSets.get(def);
  if (set === undefined) {
    set = new Set(inlineEnumGuardSlots(def).map((g) => g.member));
    guardedMemberSets.set(def, set);
  }
  return set;
}

/** One flattened member of a group element: its width and byte offset. */
export interface GroupArrayMember {
  wasm: WasmVal;
  offset: number;
  /**
   * The member's MEMORY byte width: the slot width (4/8) for the word-slotted
   * `g` family, the packed byte width (1/2/4/8) for the packed `p` family —
   * a packed `u16` member rides a 4-byte wasm local but a 2-byte span. The
   * suffix letter and the load/store form both read it.
   */
  bytes: number;
  /**
   * True for a SIGNED narrow member (i8/i16): the memory loads sign-extend
   * (the B/H letters, the LOAD8_S/LOAD16_S forms and the assembly's
   * shift-back) so the i32 lane carries the member's two's-complement
   * value — the same narrow law the member's own locals speak. Absent for
   * byte/u16/bool and the full-width scalars.
   */
  signed?: boolean;
  /**
   * True for a TAG-GUARDED handle word: the member holds a heap pointer for
   * the variants whose mask bit the element tag names and raw scalar bits
   * for the others (a guarded inline enum's payload slot — see
   * `inlineEnumGuardSlots`). The pointer rides the member's LOW word. The
   * suffix letter is the UPPERCASE width pair (`O` a 4-byte slot, `Q` an
   * 8-byte slot), and every copy/drop of the word guards on the element's
   * tag: the get body dups, the set body releases the overwritten word, the
   * fill body dups per element — each under `(mask >> tag) & 1`, the mask
   * the call site passes where the plain family carries its no-op heap flag.
   */
  guarded?: boolean;
}

/** The inline layout of one group element type. */
export interface GroupArrayLayout {
  /** The helper-name suffix: `g` (word-slotted) or `p` (packed) + one width letter per member. */
  suffix: string;
  /** The flattened members, in `groupTypeMembers` order. */
  members: GroupArrayMember[];
  /**
   * Byte stride between elements: the aligned size (never below one word)
   * for the `g` family, the raw packed byte size for the `p` family.
   */
  stride: number;
  /** True for the packed family: byte offsets, no padding, stride = packed size. */
  packed: boolean;
}

/** The width letter one member width contributes to the suffix (unguarded members). */
function widthLetter(wasm: WasmVal): string {
  switch (wasm) {
    case "i64":
      return "j";
    case "f32":
      return "f";
    case "f64":
      return "d";
    case "v128":
      return "v";
    default:
      return "i";
  }
}

/** The width letter one member width contributes to the suffix, guards included. */
function widthLetterOf(m: { wasm: WasmVal; guarded?: boolean }): string {
  if (m.guarded === true) {
    // The guarded letters are the uppercase width pair: `O` a 4-byte slot,
    // `Q` an 8-byte slot (a heap pointer always rides an i32 lane — the
    // slot's own width is the widest variant's word, so an 8-byte slot's
    // pointer occupies its low word).
    return m.wasm === "i32" ? "O" : "Q";
  }
  return widthLetter(m.wasm);
}

/** The member width one suffix letter names. */
function letterWidth(letter: string): WasmVal {
  switch (letter) {
    case "j":
    case "Q":
      return "i64";
    case "f":
      return "f32";
    case "d":
      return "f64";
    case "v":
      return "v128";
    default:
      return "i32";
  }
}

/** Whether one suffix letter names a GUARDED handle word (the uppercase pair). */
function letterGuarded(letter: string): boolean {
  return letter === "O" || letter === "Q";
}

/**
 * Whether this element type rides an inline group array: a value struct or
 * fixed array — the `def.value` groups that are not the slice view (a
 * representational value struct that borrows its owner) — an inline
 * enum (its tag word plus payload words, the same flat member law), or a
 * SIMD vector value (the raw `V128` or one of the six lane-typed family
 * primitives — a one-member group whose single slot is the 16-byte vector;
 * the layout law and the helper bodies are the group family's own). Slices
 * keep their collection-element refusal (a view cannot ride a slot it
 * would outlive); heap-typed elements ride the pointer-array families as
 * before.
 */
function isGroupArrayElem(elem: RhoType): boolean {
  if (isVecValue(elem)) return true;
  if (elem.kind === "enum") return elem.def.inline === true; // guarded slots ride as O/Q words
  return (
    elem.kind === "struct" &&
    elem.def.value === true &&
    elem.def.slice === undefined
  );
}

/** The inline layout of a group element, or undefined for any other type. */
export function groupArrayLayout(elem: RhoType): GroupArrayLayout | undefined {
  if (!isGroupArrayElem(elem)) return undefined;
  // A vector element is a one-member group: the whole element IS the
  // 16-byte slot, at stride 16 (the layout the widths law derives below).
  if (isVecValue(elem)) return layoutFromWidths([wasmOf(elem) as WasmVal]);
  const group = groupTypeMembers(elem);
  if (group === undefined || group.length === 0) return undefined;
  // A PACKED element rides the packed family: byte offsets (the member walk
  // laid them out with no padding), the stride the raw packed size, and the
  // `p` suffix whose letters spell each member's packed BYTE width — the
  // layout the emitter re-derives from the name alone.
  if (elem.kind === "struct" && elem.def.packed === true) {
    return packedLayoutFromMembers(group.map((m) => memberWithSign(m)));
  }
  if (elem.kind === "enum") return groupArrayLayoutOfEnum(elem.def);
  return layoutFromWidths(group.map((m) => m.wasm));
}

/**
 * The inline layout of an inline ENUM def, or `undefined` for anything else
 * (a boxed enum included). The tag word rides member 0; every payload slot
 * `inlineEnumGuardSlots` names rides its member word as a TAG-GUARDED handle
 * (the uppercase O/Q letters, the suffix's own guard facts) so the helper
 * parser, the emitter and the lowering's masks all re-derive the same guard
 * facts from the name or the shape alone.
 */
export function groupArrayLayoutOfEnum(def: EnumDef): GroupArrayLayout | undefined {
  if (def.inline !== true) return undefined;
  const group = inlineEnumMembers(def);
  if (group.length === 0) return undefined;
  const guards = guardedMemberSet(def);
  return layoutFromMembers(group.map((m, i) => (guards.has(i) ? { wasm: m.wasm, guarded: true as const } : { wasm: m.wasm })));
}

/**
 * One group member plus its narrow sign, derived from the member's rho
 * type: an i8/i16 member's memory reads sign-extend (the B/H letters), a
 * byte/u16 member's zero-extend — the narrow law the member's own locals
 * already speak, carried beside the byte width.
 */
function memberWithSign(m: { wasm: WasmVal; offset?: number; size?: number; bytes?: number; type?: { kind: string; name?: string } }): { wasm: WasmVal; size: number; signed?: boolean } {
  const name = m.type?.name;
  return {
    wasm: m.wasm,
    size: m.bytes ?? m.size ?? 4,
    ...(name === "i8" || name === "i16" ? { signed: true } : {}),
  };
}

/**
 * The layout one flat width list speaks — the single source both the
 * lowering (from the element type) and the emitter (from the parsed helper
 * name) read, so the two can never disagree. Every scalar member occupies
 * its width's slot at the alignment the width dictates (i64/f64 8, a
 * v128 member 16, all other widths 4 — a byte, bool or char member rides a
 * full word slot in a group, the same law `valueStructMembers` lays out),
 * and the stride is the packed size rounded up to the strictest member
 * alignment, never below one word (the disposal walk's cap*4 understatement
 * relies on that floor).
 */
export function layoutFromWidths(widths: WasmVal[]): GroupArrayLayout {
  return layoutFromMembers(widths.map((wasm) => ({ wasm })));
}

/**
 * The layout one flat member list speaks — `layoutFromWidths`' general form,
 * carrying each member's GUARDED flag beside its width: a guarded member
 * rides its word with the uppercase O/Q letter (the width pair) and the
 * member row carries `guarded: true`, the flag the runtime bodies, the
 * disposal walk and the lowering's masks read. Offsets, stride and the
 * alignment floor are exactly the width law's — a guard is a property of the
 * WORD, never of the slot geometry.
 */
export function layoutFromMembers(membersIn: readonly { wasm: WasmVal; guarded?: boolean }[]): GroupArrayLayout {
  const members: GroupArrayMember[] = [];
  let cursor = 0;
  for (const m of membersIn) {
    const wasm = m.wasm;
    const slot = wasm === "v128" ? 16 : wasm === "i64" || wasm === "f64" ? 8 : 4;
    const offset = alignTo(cursor, slot);
    members.push({ wasm, offset, bytes: slot, ...(m.guarded === true ? { guarded: true } : {}) });
    cursor = offset + slot;
  }
  const align = members.some((m) => m.wasm === "v128") ? 16 : members.some((m) => m.wasm === "i64" || m.wasm === "f64") ? 8 : 4;
  const stride = Math.max(4, alignTo(cursor, align));
  return {
    suffix: "g" + members.map((m) => widthLetterOf(m)).join(""),
    members,
    stride,
    packed: false,
  };
}

/**
 * The PACKED layout one flat member list (with its per-member packed byte
 * sizes) speaks — the lowering's side, derived from the element type. The
 * offsets are the packed walk's own (cumulative byte widths, no alignment),
 * the stride is the raw packed size, and the suffix is `p` + one letter per
 * member spelling the BYTE width and signedness: `b`/`B` 1 (byte/i8), `h`/
 * `H` 2 (u16/i16), `i`/`f` 4 (the wasm scalar the letter carries), `j`/`d`
 * 8. The emitter's side, `packedLayoutFromLetters`, re-derives the same
 * offsets from the name alone — one law, two readers, no drift.
 */
function packedLayoutFromMembers(members: { wasm: WasmVal; size: number; signed?: boolean }[]): GroupArrayLayout {
  const laid: GroupArrayMember[] = [];
  let cursor = 0;
  for (const m of members) {
    laid.push({ wasm: m.wasm, offset: cursor, bytes: m.size, ...(m.signed ? { signed: true } : {}) });
    cursor += m.size;
  }
  return {
    suffix: "p" + laid.map((m) => packedLetter(m.bytes, m.wasm, m.signed === true)).join(""),
    members: laid,
    stride: cursor,
    packed: true,
  };
}

/**
 * The letter one packed member's BYTE width, wasm scalar and signedness
 * contributes to a `p` suffix: `b`/`B` 1, `h`/`H` 2, `i` 4 (integer), `f` 4
 * (f32), `j` 8 (i64), `d` 8 (f64). The narrow widths ride the i32 wasm lane
 * exactly like the word slots do — the letter carries the MEMORY width (and
 * the narrow sign), the signature the wasm lane.
 */
function packedLetter(bytes: number, wasm: WasmVal, signed = false): string {
  if (bytes === 1) return signed ? "B" : "b";
  if (bytes === 2) return signed ? "H" : "h";
  if (bytes === 8) return wasm === "i64" ? "j" : "d";
  return wasm === "f32" ? "f" : "i";
}

/**
 * The packed layout one parsed `p` suffix speaks — the emitter's side.
 * Letters `b`/`B`/`h`/`H`/`i`/`f`/`j`/`d` answer the member's wasm lane,
 * MEMORY byte width and narrow signedness; the offsets lay out cumulatively
 * with no alignment and the stride is the raw total — byte for byte what
 * `packedLayoutFromMembers` derived from the type.
 */
function packedLayoutFromLetters(letters: string): GroupArrayLayout | undefined {
  const members: GroupArrayMember[] = [];
  let cursor = 0;
  for (const letter of letters) {
    const m = packedLetterMember(letter);
    if (m === undefined) return undefined;
    members.push(m.wasm === "i32" && m.signed
      ? { wasm: m.wasm, offset: cursor, bytes: m.bytes, signed: true }
      : { wasm: m.wasm, offset: cursor, bytes: m.bytes });
    cursor += m.bytes;
  }
  return { suffix: "p" + letters, members, stride: cursor, packed: true };
}

/** One letter's member: the wasm lane, the packed byte width, the narrow sign. */
function packedLetterMember(letter: string): { wasm: WasmVal; bytes: number; signed?: boolean } | undefined {
  switch (letter) {
    case "b":
      return { wasm: "i32", bytes: 1 };
    case "B":
      return { wasm: "i32", bytes: 1, signed: true };
    case "h":
      return { wasm: "i32", bytes: 2 };
    case "H":
      return { wasm: "i32", bytes: 2, signed: true };
    case "i":
      return { wasm: "i32", bytes: 4 };
    case "f":
      return { wasm: "f32", bytes: 4 };
    case "j":
      return { wasm: "i64", bytes: 8 };
    case "d":
      return { wasm: "f64", bytes: 8 };
    default:
      return undefined;
  }
}

/**
 * Parse a group-family helper suffix (`g` + width letters) back to widths.
 * The unboxed-struct family shares the construction bodies (new/new_cap/
 * fill — the object law is the value-struct law at the stride), so its
 * letters ride the same parse: `o` (a handle word) and `h` (a half-float
 * storage span) are i32 lanes. The `s`-family bodies parse their own
 * letters through parseUnboxedArrayHelper — the op name's `s` marker keeps
 * the two families' names disjoint.
 */
function parseGroupArraySuffix(suffix: string): WasmVal[] | undefined {
  if (!suffix.startsWith("g") || suffix.length < 2) return undefined;
  const widths: WasmVal[] = [];
  for (const letter of suffix.slice(1)) {
    // The uppercase O/Q pair names a TAG-GUARDED handle word (4/8-byte
    // slot, pointer in the low word) — the guarded g-family's letters.
    if (!"ijfdvohOQ".includes(letter)) return undefined;
    widths.push(letterWidth(letter));
  }
  return widths;
}

/**
 * The group-element window law: an array or slice over an inline group
 * element whose flat member list is exactly TWO of the lane family's
 * element scalar admits the family's window load/store methods — the
 * complex rows' carriers (`Complex128`, two f64 members, rides the wide
 * windows whole: one interleaved element per 16-byte window at stride
 * 16; `Complex64`, two f32 members, rides the narrow windows as a pair:
 * two interleaved elements per window at stride 8; the integer twins
 * admit their own two-member structs the same way). The element's packed
 * bytes ARE the window's lane words in member order, so a window load
 * answers the element whole and a window store writes it whole — no
 * field walk. The answer names the group layout suffix the window
 * helpers carry (the name law: `rho_simd_load_<lanes>_<suffix>`, the
 * emitter re-deriving the stride from the same layout this returns) and
 * the window's ELEMENT width for the carrier's bounds law (1 at stride
 * 16, 2 at stride 8). Undefined for every other element type — the
 * scalar element families keep their own window law, the half-storage
 * and byte-view carriers theirs.
 */
export function groupWindowLaw(lanes: SimdLanes, elem: RhoType): { suffix: string; width: number } | undefined {
  const wantWasm =
    lanes === "f64x2" ? "f64" : lanes === "i64x2" ? "i64" : lanes === "f32x4" ? "f32" : lanes === "i32x4" ? "i32" : undefined;
  if (wantWasm === undefined) return undefined;
  const layout = groupArrayLayout(elem);
  if (layout === undefined || layout.packed) return undefined;
  if (layout.members.length !== 2) return undefined;
  if (layout.members.some((m) => m.wasm !== wantWasm)) return undefined;
  return { suffix: layout.suffix, width: layout.stride === 16 ? 1 : 2 };
}

/**
 * Whether a boundary signature position MEETS an unboxed-element array at
 * some edge: the top-level `Array[S]` itself, or one riding inside a carrier
 * the boundary walks — an `Option`/`Result` payload slot, a heap struct's
 * field, a tuple element, another array's heap-struct element, or a table's
 * value edge. The boundary conversion layer (the crossing's boxing and
 * unboxing, `lower/returns.ts`) runs exactly where this answers true, and
 * the checker's signature law refuses the one edge the layer cannot serve
 * (a table's value edge — `boundaryTableValueReachesUnboxed` below) from
 * the same walk, so the admitted set and the served set cannot drift.
 *
 * The qualification test is the def's own minted tag (`unboxedArrayTag`):
 * the checker mints it only beside a qualifying layout answer, so the tag's
 * presence IS the unboxed-struct lever's verdict. `active` holds the
 * composite defs on the current path — the same cycle guard the checker's
 * boundary walks carry — so a recursive type terminates (the walk answers
 * false past a re-entry; the type refuses at the boundary outright).
 */
export function boundaryReachesUnboxedArray(type: RhoType, active = new Set<object>()): boolean {
  switch (type.kind) {
    case "array":
      // The element kinds the boundary carries past a heap struct are the
      // prims and string (no nested reach); a heap-struct element recurses
      // into its fields (Array[Wrapper] over a Wrapper with an array field).
      return isUnboxedArrayElem(type.elem) || boundaryReachesUnboxedArray(type.elem, active);
    case "enum":
      // An inline enum never crosses (the checker refuses it outright); a
      // boxed Option/Result walks its payload slots.
      if (type.def.inline === true || active.has(type.def)) return false;
      active.add(type.def);
      for (const variant of type.def.variants) {
        for (const slot of variant.slots) {
          if (boundaryReachesUnboxedArray(slot.type, active)) return true;
        }
      }
      return false;
    case "struct":
      // A value struct never crosses (the checker refuses it outright); a
      // heap struct or tuple walks its fields.
      if (type.def.value === true || active.has(type.def)) return false;
      active.add(type.def);
      for (const field of type.def.fields) {
        if (boundaryReachesUnboxedArray(field.type, active)) return true;
      }
      return false;
    case "map":
      // The key law admits scalars, string and Bytes only (no reach); the
      // value edge walks like a member position. (Such a signature refuses
      // at the checker — the table rebuild has no spelling — so the
      // lowering never actually serves this arm; it answers for the
      // defense-in-depth completeness of the one walk.)
      return boundaryReachesUnboxedArray(type.val, active);
    default:
      // Sets take the key law's elements (no composite ever), every other
      // kind is a leaf with no edge to walk.
      return false;
  }
}

/**
 * Whether a table (a `Map` value edge, defensively a `Set` element) on the
 * signature path reaches an unboxed-element array through any carrier: the
 * one edge the boundary conversion layer cannot serve, because the module
 * would have to rebuild the table entry by entry and the entry protocol
 * (the key modes, the wide-slot layouts) has no spelling at the crossing.
 * The walk looks for a table THROUGH the carriers (an array's
 * heap-struct element, an enum's payload slots, a struct's fields) and —
 * at the table itself — asks the reach predicate on the value edge, whose
 * answer is the table's verdict. The checker's signature law refuses
 * exactly here — the same move the `array-packed` kind's out-only law makes
 * for the shape its direction cannot serve — so a signature the boundary
 * ADMITS crosses exactly as the rows spell, and a broken shape never
 * compiles to silent corruption.
 */
export function boundaryTableValueReachesUnboxed(type: RhoType, active = new Set<object>()): boolean {
  switch (type.kind) {
    case "map":
      return boundaryReachesUnboxedArray(type.val, active);
    case "set":
      return boundaryReachesUnboxedArray(type.elem, active);
    case "array":
      // The boundary arrays carry prims, string and heap structs — the walk
      // continues through the element's fields (Array[Wrapper] whose Wrapper
      // carries a table).
      return boundaryTableValueReachesUnboxed(type.elem, active);
    case "enum":
      if (type.def.inline === true || active.has(type.def)) return false;
      active.add(type.def);
      for (const variant of type.def.variants) {
        for (const slot of variant.slots) {
          if (boundaryTableValueReachesUnboxed(slot.type, active)) return true;
        }
      }
      return false;
    case "struct":
      if (type.def.value === true || active.has(type.def)) return false;
      active.add(type.def);
      for (const field of type.def.fields) {
        if (boundaryTableValueReachesUnboxed(field.type, active)) return true;
      }
      return false;
    default:
      return false;
  }
}

/** The unboxed-struct lever's verdict for one array element type. */
function isUnboxedArrayElem(elem: RhoType): boolean {
  return elem.kind === "struct" && elem.def.unboxedArrayTag !== undefined;
}

/**
 * The addressed-slot member list one fix-family helper speaks: the whole
 * element's group layout when the element is a group (members carry their
 * byte widths — packed-aware), the single scalar slot otherwise (the slot's
 * byte width is the element stride the receiver names — for the word-slot
 * arrays that is the 4/8-byte slot, for a packed-element array the packed
 * stride). This is the list `fixArrayHelperName` spells letters over.
 */
export function fixSlotMembers(elem: RhoType, stride: number): GroupArrayMember[] {
  const layout = groupArrayLayout(elem);
  if (layout !== undefined) return layout.members;
  const wasm = wasmOf(elem);
  if (wasm === "none") return [];
  const signed = elem.kind === "prim" && (elem.name === "i8" || elem.name === "i16");
  return [{ wasm: wasm as WasmVal, offset: 0, bytes: stride as 1 | 2 | 4 | 8, ...(signed ? { signed: true } : {}) }];
}

/**
 * Whether EVERY address a fix-family access can compute —
 * `base + off + idx * stride + m.offset` over any index — stays
 * natural-aligned for each addressed member: the base is an 8-aligned
 * object, but `off` and `stride` are the site's static facts, so the proof
 * is static arithmetic. A failing member names the `_safe` twin.
 */
export function fixAccessAligned(off: number, stride: number, members: { offset: number; bytes: number }[]): boolean {
  return members.every((m) => (off + m.offset) % m.bytes === 0 && stride % m.bytes === 0);
}

/**
 * The helper kind a group-array runtime name carries, with the parsed suffix:
 * the emitter builds the module's group family from the call names the
 * inclusion walk collected, and this one parse decides which body and
 * signature each name takes.
 */
type GroupArrayHelperKind =
  | "new"
  | "new_cap"
  | "fill"
  | "push"
  | "pop"
  | "get"
  | "set";

export function parseGroupArrayHelper(
  name: string,
): { kind: GroupArrayHelperKind; widths: WasmVal[]; unchecked: boolean; borrowed: boolean; layout?: GroupArrayLayout } | undefined {
  const rest = name.startsWith("rho_array_") ? name.slice("rho_array_".length) : undefined;
  if (rest === undefined) return undefined;
  let body = rest;
  // The get/set borrowed twins (`_b`): the same body minus the receiver
  // release — the scalar `_b` twins' law. A read or write through a slice
  // view passes the view's owner word, which is a kept reference (the view
  // owns no count), so the owned body's release would free the array under
  // the live view. `new`/`push`/`pop` keep their ownership stories. The `_b`
  // marker strips first: the combined spelling is `..._unchecked_b`.
  const borrowed = body.endsWith("_b");
  if (borrowed) body = body.slice(0, -"_b".length);
  const unchecked = body.endsWith("_unchecked");
  if (unchecked) body = body.slice(0, -"_unchecked".length);
  const matched: { kind: GroupArrayHelperKind; spelling: string } | undefined =
    body.startsWith("new_cap") ? { kind: "new_cap", spelling: "new_cap" }
    : body.startsWith("fill_val") ? { kind: "fill", spelling: "fill_val" }
    : body.startsWith("new") ? { kind: "new", spelling: "new" }
    : body.startsWith("push") ? { kind: "push", spelling: "push" }
    : body.startsWith("pop") ? { kind: "pop", spelling: "pop" }
    : body.startsWith("get") ? { kind: "get", spelling: "get" }
    : body.startsWith("set") ? { kind: "set", spelling: "set" }
    : undefined;
  if (matched === undefined) return undefined;
  const head = matched.kind;
  const suffix = body.slice(matched.spelling.length);
  if (suffix === "") return undefined; // the scalar families carry no letter suffix
  const widths = parseGroupArraySuffix(suffix);
  if (widths !== undefined) {
    // A GUARDED suffix (any uppercase letter) answers the whole LAYOUT
    // through the members law so the body builder reads the guarded flags —
    // the packed family's one-parse-one-layout law under the guard. The
    // plain suffixes keep the width-list form (their bodies derive nothing
    // per member beyond the widths).
    if ([...suffix.slice(1)].some(letterGuarded)) {
      const layout = layoutFromMembers(
        [...suffix.slice(1)].map((letter) => ({ wasm: letterWidth(letter), guarded: letterGuarded(letter) })),
      );
      return { kind: head, widths, unchecked, borrowed: borrowed && (head === "get" || head === "set"), layout };
    }
    return { kind: head, widths, unchecked, borrowed: borrowed && (head === "get" || head === "set") };
  }
  // The packed family: `p` + byte-width letters. The parse answers the
  // whole packed LAYOUT (offsets and stride derived from the letters) so
  // the body builder never re-derives it — the same law
  // `packedLayoutFromMembers` spoke when the lowering named the helper.
  if (suffix.startsWith("p") && suffix.length >= 2) {
    const layout = packedLayoutFromLetters(suffix.slice(1));
    if (layout !== undefined) {
      return {
        kind: head,
        widths: layout.members.map((m) => m.wasm),
        unchecked,
        borrowed: borrowed && (head === "get" || head === "set"),
        layout,
      };
    }
  }
  return undefined;
}

/**
 * The fixed-array access family (`rho_fix_getg<suffix>` / `rho_fix_setg<suffix>`):
 * the runtime-indexed element read and write over a MEMORY-BACKED fixed array —
 * the array's elements live at `obj + off + idx * stride` inside an existing
 * object (a heap struct's inline field, or the loop snapshot's own buffer),
 * so the helper takes the object pointer, the elements' byte offset, the
 * index, the static length and the element stride, checks the index against
 * the length (one unsigned compare and the OOB trap — the length is static,
 * the check is exactly that), and moves the addressed slot's members at the
 * layout the suffix spells. The stride rides as its own parameter because
 * the suffix spells the ADDRESSED slot's widths — the whole element for the
 * plain read/write, one member inside it after a member step (`.x`) — and
 * the element stride is the receiver's own fact. The member offsets
 * re-derive from the same `layoutFromWidths` law the group family shares, so
 * the lowering and the emitter cannot disagree. The receiver rides the
 * owned-call law: the caller passes a reference it owns and the body
 * releases it with `rho_drop` — the disposal walk frees the buffer (every
 * member is a scalar) exactly once; the `_b` twin (the loop snapshot's
 * reads) skips the release, its caller keeping the reference.
 */
type FixArrayHelperKind = "get" | "set";

/**
 * The owned call's name. The borrowed twin (`_b`) is the same body minus the
 * receiver release — the loop-snapshot reads' shape, whose caller keeps the
 * buffer alive across the whole loop and passes the reference as a borrowed
 * receiver (`borrowRecv`), exactly the scalar `_b` twins' law.
 */
export function fixArrayHelperName(kind: FixArrayHelperKind, members: { wasm: WasmVal; offset?: number; bytes: number }[], safe: boolean): string {
  return `rho_fix_${kind}${fixFamilyLetters(members)}${safe ? "_safe" : ""}`;
}

/**
 * The family letters one addressed-slot member list speaks: `g` + wasm
 * width letters when every member's byte width IS its wasm slot width (the
 * word-slotted law — every name a program names), `p` + packed
 * byte-width letters otherwise (a packed span rode the addressed slot — a
 * 2-byte `u16`, a byte-stepped word). The `_safe` marker rides beside the
 * family: the site proves the addressed addresses aligned statically and
 * names the direct form only when the proof holds; the safe twin assembles
 * bytes and never assumes.
 */
function fixFamilyLetters(members: { wasm: WasmVal; bytes: number }[]): string {
  // The word-slotted law: a member whose byte width IS its natural slot
  // width (4, 8 for the wide scalars, 16 for a vector member). A v128
  // member never rides the packed family — the packed walk has no 16-byte
  // packed width — so its natural slot is the only spelling.
  const allSlot = members.every((m) => m.bytes === (m.wasm === "v128" ? 16 : m.wasm === "i64" || m.wasm === "f64" ? 8 : 4));
  if (allSlot) return "g" + members.map((m) => widthLetter(m.wasm)).join("");
  return "p" + members.map((m) => packedLetter(m.bytes, m.wasm)).join("");
}

export function parseFixArrayHelper(
  name: string,
): { kind: FixArrayHelperKind; widths: WasmVal[]; borrowed: boolean; safe: boolean; layout: GroupArrayLayout } | undefined {
  const rest0 = name.startsWith("rho_fix_") ? name.slice("rho_fix_".length) : undefined;
  if (rest0 === undefined) return undefined;
  const borrowed = rest0.endsWith("_b");
  let rest = borrowed ? rest0.slice(0, -"_b".length) : rest0;
  const safe = rest.endsWith("_safe");
  if (safe) rest = rest.slice(0, -"_safe".length);
  const kind: FixArrayHelperKind | undefined =
    rest.startsWith("get") ? "get" : rest.startsWith("set") ? "set" : undefined;
  if (kind === undefined) return undefined;
  const family = rest.slice(3);
  // The family suffix IS the layout: `g` + width letters re-derives the
  // word-slotted law, `p` + byte-width letters the packed one — the same
  // laws `fixArrayHelperName` spoke when the lowering named the helper.
  const widths = parseGroupArraySuffix(family);
  if (widths !== undefined) {
    return { kind, widths, borrowed, safe, layout: layoutFromWidths(widths) };
  }
  const packed = family.startsWith("p") && family.length >= 2 ? packedLayoutFromLetters(family.slice(1)) : undefined;
  if (packed === undefined) return undefined;
  return { kind, widths: packed.members.map((m) => m.wasm), borrowed, safe, layout: packed };
}

// ---------------------------------------------------------------------------
// The unboxed heap-struct array layout (the struct-array lever's law).
//
// An `Array[T]` whose T is a HEAP struct whose every field has a
// fixed-size flat form stores elements INLINE in the array's own data
// buffer, one strided member group per element, no header and no RC word
// per element — the value-struct group law above, extended to the struct
// types rho boxes. A field qualifies as:
//
// - a non-heap scalar (i32/i64/f32/f64/bool/byte/char/u16/i8/i16/u32/u64
//   and the SIMD vector values) — one member at the scalar's slot;
// - a fully-inline group (a value struct, a fixed array, an inline enum) —
//   flattens to its own members, spliced at the field's offset;
// - a heap-typed value (string, Array, Map, Set, Bytes, another heap
//   struct, a boxed enum, dyn, fn, a host handle) — ONE handle word, whose
//   RC the element-level field law manages exactly like struct-field RC:
//   a boxed read dups the handle, an overwrite releases the old word.
//
// Everything else refuses (the boxed pointer-array law keeps the element):
// a struct carrying an `impl Drop` hook (the hook runs per OBJECT; an
// inline element has none to call), a `weak[T]` field (the weak-retire law
// rides boxed words). The ELEMENT layout is `layoutFromWidths`' law — word
// slots at their natural alignment, the stride the aligned total never
// below one word. The BOXED layout is a pure function of the same member
// sequence: every boxed field occupies its lane's width at its natural
// alignment from +12 (the integer narrow widths keep the word slot —
// sizeOfType answers 4 for byte/i8/i16/bool/char/u16/u32 — and the two
// half-float storage types keep their 2-byte span), so the helper suffix
// below fully determines BOTH layouts and the bodies need nothing else.
//
// The runtime family is keyed by name suffixes like the group family's —
// `rho_array_pushs<sig>` and friends, the `s` marker separating them from
// the member-flat group bodies. The suffix letters spell each member's
// element slot and boxed width together (`i`/`j`/`f`/`d`/`v` the word-slot
// lanes, `o` a HANDLE word (an i32 slot the RC law reads), `h` a half-float
// storage span — element slot 4, boxed 2); the suffix IS the layout, the
// same single-source law both sides parse.
// ---------------------------------------------------------------------------

/** One flat member of an unboxed-struct element: its two homes' facts. */
export interface UnboxedMember {
  /** The member's wasm lane ("i32" for a handle or half word, the scalar's own otherwise). */
  wasm: WasmVal;
  /** The member's byte offset inside ONE element (the word-slot layout). */
  offset: number;
  /** The element slot's byte width (4, or 8 for the wide scalars, 16 for a vector). */
  slotBytes: number;
  /** True when the word is a heap handle (the element-level RC law reads it). */
  handle: boolean;
  /**
   * True when the word is a TAG-GUARDED handle (a spliced inline enum's
   * guarded payload slot — the uppercase O/Q letter): the word carries a
   * heap pointer for the element tag's masked variants and raw scalar bits
   * for the others. `handle` stays false — the plain handle law (always a
   * pointer) does not serve a guarded word; the guard laws do.
   */
  guarded?: boolean;
  /** The member's byte offset in the BOXED struct object (fields from +12). */
  boxedOffset: number;
  /** The boxed field's byte width (the boxing store's width). */
  boxedBytes: number;
}

/**
 * One guarded word of a spliced inline enum inside an unboxed element: the
 * word's member index, its tag word's member index (the splice order puts
 * the tag immediately before the slot — the qualification's first-slot
 * law), and the variant mask. The layout walk knows the mask from the enum
 * def; the NAME parse records the positions only (the mask rides the
 * call-site parameter the lowering passes — the body never reads it from
 * the name).
 */
export interface NestedGuardSpan {
  /** The guarded word's flat member index (the members list order). */
  handleMember: number;
  /** The element tag word's flat member index. */
  tagMember: number;
  /** One bit per variant whose payload at this slot is a heap handle (-1 until a caller with the def fills it). */
  mask: number;
}

/** The unboxed element layout of one qualifying heap struct. */
export interface UnboxedStructLayout {
  /** The helper-name suffix: `g` + one letter per member (`o` marks a handle). */
  suffix: string;
  /** Byte stride between elements: the aligned member total, never below one word. */
  stride: number;
  /** The flat members in field order. */
  members: UnboxedMember[];
  /** The member indexes whose words are heap handles (the RC law's member list). */
  handleMembers: number[];
  /** The spliced enum's guarded words (present only when a field embeds a guarded inline enum). */
  nestedGuards?: NestedGuardSpan[];
}

/** The element slot width one wasm lane speaks (the layoutFromWidths law). */
function unboxedSlotBytes(wasm: WasmVal): number {
  if (wasm === "v128") return 16;
  return wasm === "i64" || wasm === "f64" ? 8 : 4;
}

/**
 * The boxed-field law one member lane speaks: the width and alignment the
 * field occupies inside the boxed struct object (fields from +12, natural
 * alignment; the integer narrow widths keep the word slot — sizeOfType
 * answers 4 for byte/i8/i16/bool/char/u16/u32 — and the half-float storage
 * types keep their 2-byte span at alignment 2).
 */
function boxedFieldLaw(wasm: WasmVal): { bytes: number; align: number } {
  if (wasm === "v128") return { bytes: 16, align: 16 };
  if (wasm === "i64" || wasm === "f64") return { bytes: 8, align: 8 };
  return { bytes: 4, align: 4 };
}

/**
 * The unboxed element layout of `elem`, or undefined for every type the
 * boxed pointer-array law keeps. Pure per def — the checker mints the
 * element tag beside this answer and memoizes both on the def, so every
 * later caller reads the same answer.
 */
export function unboxedStructLayout(elem: RhoType): UnboxedStructLayout | undefined {
  // A TUPLE keeps the group law: its def carries `isTuple`, not `value` —
  // the value-struct guard above misses it, and an unboxed tuple would
  // re-lay every tuple array out at the element stride (the fill, the get
  // family and the group reads all miscompile — the comb3 corruption).
  if (elem.kind !== "struct" || elem.def.value === true || elem.def.isTuple === true) return undefined;
  const def = elem.def;
  if (def.slice !== undefined || def.view !== undefined) return undefined;
  if (def.dropFunc !== undefined) return undefined;
  const members: UnboxedMember[] = [];
  const nestedGuards: NestedGuardSpan[] = [];
  let elementCursor = 0;
  let boxedCursor = TYPE_TAG_OFFSET + 4;
  const pushMember = (wasm: WasmVal, boxedOverride?: { bytes: number; align: number }, handle = false): void => {
    const slot = unboxedSlotBytes(wasm);
    const offset = alignTo(elementCursor, slot);
    elementCursor = offset + slot;
    const law = boxedOverride ?? boxedFieldLaw(wasm);
    const boxedOffset = alignTo(boxedCursor, law.align);
    boxedCursor = boxedOffset + law.bytes;
    members.push({ wasm, offset, slotBytes: slot, handle, boxedOffset, boxedBytes: law.bytes });
  };
  for (const f of def.fields) {
    if (f.weak === true) return undefined;
    const nested = groupTypeMembers(f.type);
    if (nested !== undefined) {
      // A nested inline group flattens: its own member list splices in, each
      // member's boxed home at the field's offset plus the member's own. A
      // nested inline enum's GUARDED payload slots mark their spliced words
      // guarded (the O/Q letters) and ride the nestedGuards spans — the tag
      // word is the enum's FIRST member, so it splices at the field's start.
      const spliceStart = members.length;
      const guards = f.type.kind === "enum" ? inlineEnumGuardSlots(f.type.def) : [];
      for (const m of nested) {
        const slot = unboxedSlotBytes(m.wasm);
        const offset = alignTo(elementCursor, slot);
        elementCursor = offset + slot;
        members.push({
          wasm: m.wasm,
          offset,
          slotBytes: slot,
          handle: false,
          boxedOffset: f.offset + m.offset,
          boxedBytes: m.size,
        });
      }
      for (const g of guards) {
        const idx = spliceStart + g.member;
        const m = members[idx];
        if (m === undefined) return undefined;
        m.guarded = true;
        nestedGuards.push({ handleMember: idx, tagMember: spliceStart, mask: g.mask });
      }
      continue;
    }
    const wasm = wasmOf(f.type);
    if (wasm === "none") continue; // a zero-width field contributes nothing
    if (f.heap) {
      pushMember("i32", undefined, true); // the handle word (letter `o`): boxed 4 at the field's own offset law
      continue;
    }
    // A half-float storage field keeps its 2-byte boxed span (the storage
    // law); its element slot is the plain word (the raw bits ride it).
    if (f.type.kind === "prim" && (f.type.name === "f16" || f.type.name === "bf16")) {
      pushMember(wasm, { bytes: 2, align: 2 });
      continue;
    }
    pushMember(wasm);
  }
  if (members.length === 0) return undefined;
  const align = members.some((m) => m.wasm === "v128") ? 16 : members.some((m) => m.wasm === "i64" || m.wasm === "f64") ? 8 : 4;
  const stride = Math.max(4, alignTo(elementCursor, align));
  const handleMembers: number[] = [];
  const letters = members.map((m, i) => {
    if (m.handle) {
      handleMembers.push(i);
      return "o";
    }
    if (m.guarded === true) return widthLetterOf(m); // the O/Q pair
    if (m.boxedBytes === 2) return "h"; // the half-float storage span
    return widthLetter(m.wasm);
  });
  // The twin-home guard: the runtime family derives every member's boxed
  // home from the suffix letters alone (the boxed-field law from +12 —
  // parseUnboxedArrayHelper's walk), while this walk derives them from the
  // checker's field embedding (f.offset + m.offset). They agree exactly
  // when no field needed a wider alignment than its first member's letter
  // carries — a wide-payload inline enum's field rides an 8-aligned base
  // the letters cannot spell, so its twin words would land at different
  // addresses than the reads expect (the multi-value probe's silent
  // no-arm match). Any divergence refuses the unboxing: the array keeps
  // the boxed pointer law, which is correct for every shape — the
  // unboxed lever only claims the shapes the name can state.
  let derivedCursor = TYPE_TAG_OFFSET + 4;
  for (let k = 0; k < members.length; k++) {
    const m = members[k]!;
    const letter = letters[k]!;
    const law = letter === "h" ? { bytes: 2, align: 2 } : boxedFieldLaw(m.wasm);
    const derivedOffset = alignTo(derivedCursor, law.align);
    if (derivedOffset !== m.boxedOffset || law.bytes !== m.boxedBytes) return undefined;
    derivedCursor = derivedOffset + law.bytes;
  }
  return {
    suffix: "g" + letters.join(""),
    stride,
    members,
    handleMembers,
    ...(nestedGuards.length > 0 ? { nestedGuards } : {}),
  };
}

/**
 * The `s`-family helper kind an unboxed-array runtime name carries: the
 * suffix after the `s` marker spells the member layout — the letters'
 * element slots AND boxed widths together (the boxed walk re-derives from
 * +12 through the boxed-field law), so the name the lowering emitted fully
 * determines the signature and the body. The `_unchecked` marker rides the
 * get/set families (the bounds check is the only difference); there are no
 * `_b` twins — every unboxed get/set site borrows its receiver by law.
 */
type UnboxedArrayHelperKind = "push" | "pop" | "get" | "set";

interface ParsedUnboxedArrayHelper {
  kind: UnboxedArrayHelperKind;
  unchecked: boolean;
  layout: UnboxedStructLayout;
  /** The boxed struct's aligned byte size (the boxing allocation's request). */
  boxedSize: number;
}

/** One suffix letter's member lane; `o` marks the handle word, O/Q the guarded pair. */
function unboxedLetterWidth(letter: string): WasmVal | undefined {
  switch (letter) {
    case "i":
    case "o":
    case "h":
    case "O":
      return "i32";
    case "j":
    case "Q":
      return "i64";
    case "f":
      return "f32";
    case "d":
      return "f64";
    case "v":
      return "v128";
    default:
      return undefined;
  }
}

/** Whether one unboxed-family letter names a TAG-GUARDED handle word. */
function unboxedLetterGuarded(letter: string): boolean {
  return letter === "O" || letter === "Q";
}

export function parseUnboxedArrayHelper(name: string): ParsedUnboxedArrayHelper | undefined {
  const rest = name.startsWith("rho_array_") ? name.slice("rho_array_".length) : undefined;
  if (rest === undefined) return undefined;
  let body = rest;
  const unchecked = body.endsWith("_unchecked");
  if (unchecked) body = body.slice(0, -"_unchecked".length);
  // The GUARDED family's mask segment (`_m<num>`): the variant mask the
  // name law spells — -1 stays the placeholder for a name without one.
  let nameMask = -1;
  const mMatch = /_m(\d+)$/.exec(body);
  if (mMatch !== null) {
    nameMask = Number.parseInt(mMatch[1]!, 10);
    body = body.slice(0, -mMatch[0].length);
  }
  const matched: { kind: UnboxedArrayHelperKind; spelling: string } | undefined =
    body.startsWith("pushs") ? { kind: "push", spelling: "pushs" }
    : body.startsWith("pops") ? { kind: "pop", spelling: "pops" }
    : body.startsWith("gets") ? { kind: "get", spelling: "gets" }
    : body.startsWith("sets") ? { kind: "set", spelling: "sets" }
    : undefined;
  if (matched === undefined) return undefined;
  const sig = body.slice(matched.spelling.length);
  if (sig.length < 2 || !sig.startsWith("g")) return undefined;
  const letters = sig.slice(1);
  const members: UnboxedMember[] = [];
  const handleMembers: number[] = [];
  const nestedGuards: NestedGuardSpan[] = [];
  let elementCursor = 0;
  let boxedCursor = TYPE_TAG_OFFSET + 4;
  for (const letter of letters) {
    const wasm = unboxedLetterWidth(letter);
    if (wasm === undefined) return undefined;
    const slot = unboxedSlotBytes(wasm);
    const offset = alignTo(elementCursor, slot);
    elementCursor = offset + slot;
    const law = letter === "h" ? { bytes: 2, align: 2 } : boxedFieldLaw(wasm);
    const boxedOffset = alignTo(boxedCursor, law.align);
    boxedCursor = boxedOffset + law.bytes;
    if (letter === "o") handleMembers.push(members.length);
    const guarded = unboxedLetterGuarded(letter);
    if (guarded) {
      // The tag word splices immediately before the slot (the first-slot
      // qualification law), so its member index is this word's minus one.
      // The mask rides the name's `_m<num>` segment (the name law spells
      // it; -1 refuses the body — a guarded suffix without the segment
      // names nothing runnable).
      if (members.length === 0) return undefined;
      nestedGuards.push({ handleMember: members.length, tagMember: members.length - 1, mask: nameMask });
    }
    members.push({
      wasm,
      offset,
      slotBytes: slot,
      handle: letter === "o",
      ...(guarded ? { guarded: true } : {}),
      boxedOffset,
      boxedBytes: law.bytes,
    });
  }
  if (members.length === 0) return undefined;
  // A guarded suffix without its mask segment names nothing runnable — the
  // parse refuses (the name law spells the mask; a missing one is a
  // lowering bug, loud here, never a silent body).
  if (nestedGuards.length > 0 && nameMask < 0) return undefined;
  const align = members.some((m) => m.wasm === "v128") ? 16 : members.some((m) => m.wasm === "i64" || m.wasm === "f64") ? 8 : 4;
  const stride = Math.max(4, alignTo(elementCursor, align));
  return {
    kind: matched.kind,
    unchecked,
    layout: { suffix: sig, stride, members, handleMembers, ...(nestedGuards.length > 0 ? { nestedGuards } : {}) },
    boxedSize: alignTo(boxedCursor, 8),
  };
}
