// The gc build's shape table builder and the module weak-slot/drop-hook scans.

import { ARRAY_BYTE_TYPE_TAG, ARRAY_HALF_TYPE_TAG, ARRAY_HEAP_TYPE_TAG, ARRAY_TYPE_TAG, ARRAY_WIDE_TYPE_TAG, BYTES_TYPE_TAG, MAP_KHEAP_TYPE_TAG, MAP_KVHEAP_TYPE_TAG, MAP_TYPE_TAG, MAP_VHEAP_TYPE_TAG, SET_HEAP_TYPE_TAG, SET_TYPE_TAG, STRING_TYPE_TAG } from "../../types.js";
import { GC_KIND_BUILTIN, GC_KIND_ENUM, GC_KIND_PLAIN } from "./layout.js";
import { IrModule } from "../../ir.js";

export function moduleHasWeakSlots(module: IrModule): boolean {
  const fieldWeak = (f: { weak?: boolean }): boolean => f.weak === true;
  for (const s of module.structs) {
    if (s.fields.some(fieldWeak)) return true;
  }
  for (const c of module.cells ?? []) {
    if (c.fields.some(fieldWeak)) return true;
  }
  for (const e of module.enums) {
    for (const v of e.variants) {
      if (v.slots.some(fieldWeak)) return true;
    }
  }
  for (const c of module.closures ?? []) {
    if (c.captures.some(fieldWeak)) return true;
  }
  return false;
}

/**
 * Whether any struct in the module carries an `impl Drop` hook (`StructDef
 * .dropFunc`). Hook modules switch two laws of the disposal walk (the dying
 * marker on the death paths, and the hook call in the struct branches); a
 * module without hooks emits the walk byte-identical to the pre-hook shape.
 * Only user structs can carry one — value structs, enums, closures and the
 * compiler's cells never do (E0227 refuses the impls).
 */
export function moduleHasDropHooks(module: IrModule): boolean {
  return module.structs.some((s) => s.dropFunc !== undefined);
}

// ---------------------------------------------------------------------------
// The gc build's shape table (see the registry section above the alloc-log
// helpers for the record layout). The builder answers the table's WORDS and
// the word positions of the Drop-hook entries, so emitWasm can size the
// reservation before the reachability walk runs and patch the hook words
// (funcref-table slots) once the kept functions are numbered.
// ---------------------------------------------------------------------------

/** The builtin tags' aligned logical sizes (the trailer base offsets). */
export const GC_BUILTIN_SIZE_ALIGNED: Record<number, number> = {
  [STRING_TYPE_TAG]: 0, // dynamic: align8(20 + masked capacity), read off the object
  [ARRAY_TYPE_TAG]: 24,
  [ARRAY_HEAP_TYPE_TAG]: 24,
  [BYTES_TYPE_TAG]: 24,
  [MAP_TYPE_TAG]: 40, // align8(HT_OBJ_SIZE = 36)
  [MAP_KHEAP_TYPE_TAG]: 40,
  [MAP_VHEAP_TYPE_TAG]: 40,
  [MAP_KVHEAP_TYPE_TAG]: 40,
  [SET_TYPE_TAG]: 40,
  [SET_HEAP_TYPE_TAG]: 40,
  [ARRAY_BYTE_TYPE_TAG]: 24,
  [ARRAY_HALF_TYPE_TAG]: 24,
  [ARRAY_WIDE_TYPE_TAG]: 24,
};

export interface GcShapeTable {
  /** The table's u32 words, little-endian order, hooks still 0. */
  words: number[];
  /** Record-start word index and type id of every record carrying a hook. */
  hookPatches: { wordIndex: number; typeId: number }[];
}

/** The strong (heap && !weak) fields of a struct-like def, as offsets. */
export function gcStrongFields(def: { fields: { heap: boolean; weak?: boolean; offset: number }[] }): number[] {
  return def.fields.filter((f) => f.heap && f.weak !== true).map((f) => f.offset);
}

/** The strong (heap && !weak) payload slots of one enum variant, as offsets. */
export function gcStrongSlots(variant: { slots: { heap: boolean; weak?: boolean; offset: number }[] }): number[] {
  return variant.slots.filter((s) => s.heap && s.weak !== true).map((s) => s.offset);
}

/** Build the shape table's words for `module` (see the layout above). */
export function buildGcShapeTable(module: IrModule): GcShapeTable {
  const words: number[] = [];
  const hookPatches: { wordIndex: number; typeId: number }[] = [];

  // Directory first: one word per tag up to the module's highest.
  let maxTag = ARRAY_WIDE_TYPE_TAG; // the builtin band 0..12 always records
  for (const s of module.structs) maxTag = Math.max(maxTag, s.typeId);
  for (const s of module.cells ?? []) maxTag = Math.max(maxTag, s.typeId);
  for (const e of module.enums) maxTag = Math.max(maxTag, e.typeId);
  for (const c of module.closures ?? []) maxTag = Math.max(maxTag, c.typeId);
  for (const h of module.handles ?? []) maxTag = Math.max(maxTag, h.typeId);
  for (const shape of module.unboxedArrays ?? []) maxTag = Math.max(maxTag, shape.tag);
  const dirWords = maxTag + 1;
  for (let i = 0; i < dirWords; i++) words.push(0);

  const recordStarts: number[] = []; // tag -> record start (word index)
  const emitRecord = (
    tag: number,
    sizeAligned: number,
    kind: number,
    hook: boolean,
    body: number[],
  ): void => {
    recordStarts[tag] = words.length;
    words.push(sizeAligned, 0, kind);
    if (hook) hookPatches.push({ wordIndex: words.length - 2, typeId: tag });
    words.push(...body);
  };

  // Builtins: size only (their child walks are inline in __rho_gc_walk).
  for (const tag of Object.keys(GC_BUILTIN_SIZE_ALIGNED)) {
    emitRecord(Number(tag), GC_BUILTIN_SIZE_ALIGNED[Number(tag)]!, GC_KIND_BUILTIN, false, [0]);
  }
  // The unboxed-struct array tags (the struct-array lever): the same
  // 24-byte object shape, their child walks inline in __rho_gc_walk keyed
  // by the minted tags.
  for (const shape of module.unboxedArrays ?? []) {
    emitRecord(shape.tag, 24, GC_KIND_BUILTIN, false, [0]);
  }
  // Structs (user and tuple), cells, closures: plain field lists. Only
  // structs can carry hooks; the record spells the slot word for either.
  for (const s of module.structs) {
    const strong = gcStrongFields(s);
    emitRecord(s.typeId, (s.size + 7) & -8, GC_KIND_PLAIN, s.dropFunc !== undefined, [strong.length, ...strong]);
  }
  for (const c of module.cells ?? []) {
    const strong = gcStrongFields(c);
    emitRecord(c.typeId, (c.size + 7) & -8, GC_KIND_PLAIN, false, [strong.length, ...strong]);
  }
  for (const c of module.closures ?? []) {
    const strong = gcStrongFields({ fields: c.captures });
    emitRecord(c.typeId, (c.size + 7) & -8, GC_KIND_PLAIN, false, [strong.length, ...strong]);
  }
  // The handle defs: plain records with NO strong slots — a
  // handle object holds no module references to trace (its id word points
  // into the host's table, not this heap). The drop walk's per-tag branch
  // does the release; the shape record only answers the walk's size read
  // and the free-list class.
  for (const h of module.handles ?? []) {
    emitRecord(h.typeId, (h.size + 7) & -8, GC_KIND_PLAIN, false, [0]);
  }
  // Enums: per-variant blocks, selected by the tag word's high half.
  for (const e of module.enums) {
    const variants = e.variants.map((v) => gcStrongSlots(v));
    // words: [sizeA, hook, kind=1, v, p0..p(v-1), blocks...]
    const start = words.length;
    recordStarts[e.typeId] = start;
    words.push((e.size + 7) & -8, 0, GC_KIND_ENUM, variants.length);
    const tableIndex = words.length;
    for (let i = 0; i < variants.length; i++) words.push(0); // pointer patch below
    for (let i = 0; i < variants.length; i++) {
      words[start + tableIndex - start + i] = words.length - start; // word offset from record start
      words.push(variants[i]!.length, ...variants[i]!);
    }
  }

  // Point the directory at the records (byte addresses; the base rides the
  // body emitters as an immediate, so the words here are table-relative
  // until emitWasm adds gcShapesBase).
  for (const [tag, start] of recordStarts.entries()) {
    words[tag] = start * 4;
  }
  return { words, hookPatches };
}
