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

import { alignTo, groupTypeMembers, isVecValue, wasmOf, type RhoType, type WasmVal } from "./types.js";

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

/** The width letter one member width contributes to the suffix. */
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

/** The member width one suffix letter names. */
function letterWidth(letter: string): WasmVal {
  switch (letter) {
    case "j":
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
export function isGroupArrayElem(elem: RhoType): boolean {
  if (isVecValue(elem)) return true;
  if (elem.kind === "enum") return elem.def.inline === true;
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
  return layoutFromWidths(group.map((m) => m.wasm));
}

/**
 * The MEMORY byte width one member occupies in a group layout: the slot
 * width for the word-slotted family (4, or 8 for the wide scalars), the
 * packed byte width for the packed family (the member's own `size` — a
 * `u16` two bytes, a `bool` one). Word slots and packed spans share this
 * one fact so the load/store emitters never re-derive it.
 */
function memberBytes(wasm: WasmVal, packedSize: number | undefined): number {
  if (packedSize !== undefined) return packedSize;
  if (wasm === "v128") return 16;
  return wasm === "i64" || wasm === "f64" ? 8 : 4;
}

/**
 * One group member plus its narrow sign, derived from the member's rho
 * type: an i8/i16 member's memory reads sign-extend (the B/H letters), a
 * byte/u16 member's zero-extend — the narrow law the member's own locals
 * already speak, carried beside the byte width.
 */
export function memberWithSign(m: { wasm: WasmVal; offset?: number; size?: number; bytes?: number; type?: { kind: string; name?: string } }): { wasm: WasmVal; size: number; signed?: boolean } {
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
  const members: GroupArrayMember[] = [];
  let cursor = 0;
  for (const wasm of widths) {
    const slot = wasm === "v128" ? 16 : wasm === "i64" || wasm === "f64" ? 8 : 4;
    const offset = alignTo(cursor, slot);
    members.push({ wasm, offset, bytes: slot });
    cursor = offset + slot;
  }
  const align = members.some((m) => m.wasm === "v128") ? 16 : members.some((m) => m.wasm === "i64" || m.wasm === "f64") ? 8 : 4;
  const stride = Math.max(4, alignTo(cursor, align));
  return {
    suffix: "g" + members.map((m) => widthLetter(m.wasm)).join(""),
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
export function packedLayoutFromMembers(members: { wasm: WasmVal; size: number; signed?: boolean }[]): GroupArrayLayout {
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
export function packedLayoutFromLetters(letters: string): GroupArrayLayout | undefined {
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

/** Parse a group-family helper suffix (`g` + width letters) back to widths. */
export function parseGroupArraySuffix(suffix: string): WasmVal[] | undefined {
  if (!suffix.startsWith("g") || suffix.length < 2) return undefined;
  const widths: WasmVal[] = [];
  for (const letter of suffix.slice(1)) {
    if (!"ijfdv".includes(letter)) return undefined;
    widths.push(letterWidth(letter));
  }
  return widths;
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
export type GroupArrayHelperKind =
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
  // The get family's borrowed twin (`_b`): the same body minus the receiver
  // release — the scalar `_b` twins' law. Only `get` carries it (a read;
  // push/pop/set keep their ownership stories). The `_b` marker strips
  // first: the combined spelling is `..._unchecked_b`.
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
  if (widths !== undefined) return { kind: head, widths, unchecked, borrowed: borrowed && head === "get" };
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
        borrowed: borrowed && head === "get",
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
export type FixArrayHelperKind = "get" | "set";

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
