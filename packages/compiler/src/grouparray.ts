/**
 * The inline group array layout: the shared law behind the group-array
 * runtime family and the lowering that names it.
 *
 * An `Array[T]` whose element `T` is an inline group — a value struct (or a
 * fixed array, the anonymous value struct) or an inline enum — stores
 * elements INLINE in the array's own data buffer, one packed group per
 * element, no header and no RC word per element. The ELEMENT layout is the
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

import { alignTo, groupTypeMembers, type RhoType, type WasmVal } from "./types.js";

/** One flattened member of a group element: its width and byte offset. */
export interface GroupArrayMember {
  wasm: WasmVal;
  offset: number;
}

/** The inline layout of one group element type. */
export interface GroupArrayLayout {
  /** The helper-name suffix, `g` followed by one width letter per member. */
  suffix: string;
  /** The flattened members, in `groupTypeMembers` order. */
  members: GroupArrayMember[];
  /** Byte stride between elements: aligned size, never below one word. */
  stride: number;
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
    default:
      return "i32";
  }
}

/**
 * Whether this element type rides an inline group array: a value struct or
 * fixed array — the `def.value` groups that are not the slice view (a
 * representational value struct that borrows its owner) — or an inline
 * enum (its tag word plus payload words, the same flat member law). Slices
 * keep their collection-element refusal (a view cannot ride a slot it
 * would outlive); heap-typed elements ride the pointer-array families as
 * before.
 */
export function isGroupArrayElem(elem: RhoType): boolean {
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
  const group = groupTypeMembers(elem);
  if (group === undefined || group.length === 0) return undefined;
  return layoutFromWidths(group.map((m) => m.wasm));
}

/**
 * The layout one flat width list speaks — the single source both the
 * lowering (from the element type) and the emitter (from the parsed helper
 * name) read, so the two can never disagree. Every scalar member occupies
 * its width's slot at the alignment the width dictates (i64/f64 8, all
 * other widths 4 — a byte, bool or char member rides a full word slot in a
 * group, the same law `valueStructMembers` lays out), and the stride is the
 * packed size rounded up to the strictest member alignment, never below one
 * word (the disposal walk's cap*4 understatement relies on that floor).
 */
export function layoutFromWidths(widths: WasmVal[]): GroupArrayLayout {
  const members: GroupArrayMember[] = [];
  let cursor = 0;
  for (const wasm of widths) {
    const slot = wasm === "i64" || wasm === "f64" ? 8 : 4;
    const offset = alignTo(cursor, slot);
    members.push({ wasm, offset });
    cursor = offset + slot;
  }
  const stride = Math.max(4, alignTo(cursor, cursor > 0 && (members.some((m) => m.wasm === "i64" || m.wasm === "f64")) ? 8 : 4));
  return {
    suffix: "g" + members.map((m) => widthLetter(m.wasm)).join(""),
    members,
    stride,
  };
}

/** Parse a group-family helper suffix (`g` + width letters) back to widths. */
export function parseGroupArraySuffix(suffix: string): WasmVal[] | undefined {
  if (!suffix.startsWith("g") || suffix.length < 2) return undefined;
  const widths: WasmVal[] = [];
  for (const letter of suffix.slice(1)) {
    if (!"ijfd".includes(letter)) return undefined;
    widths.push(letterWidth(letter));
  }
  return widths;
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
): { kind: GroupArrayHelperKind; widths: WasmVal[]; unchecked: boolean } | undefined {
  const rest = name.startsWith("rho_array_") ? name.slice("rho_array_".length) : undefined;
  if (rest === undefined) return undefined;
  let body = rest;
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
  if (widths === undefined) return undefined;
  return { kind: head, widths, unchecked };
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
export function fixArrayHelperName(kind: FixArrayHelperKind, widths: WasmVal[]): string {
  return `rho_fix_${kind}g` + widths.map(widthLetter).join("");
}

export function parseFixArrayHelper(
  name: string,
): { kind: FixArrayHelperKind; widths: WasmVal[]; borrowed: boolean } | undefined {
  const rest0 = name.startsWith("rho_fix_") ? name.slice("rho_fix_".length) : undefined;
  if (rest0 === undefined) return undefined;
  const borrowed = rest0.endsWith("_b");
  const rest = borrowed ? rest0.slice(0, -"_b".length) : rest0;
  const kind: FixArrayHelperKind | undefined =
    rest.startsWith("getg") ? "get" : rest.startsWith("setg") ? "set" : undefined;
  if (kind === undefined) return undefined;
  const widths = parseGroupArraySuffix(rest.slice(3));
  if (widths === undefined) return undefined;
  return { kind, widths, borrowed };
}
