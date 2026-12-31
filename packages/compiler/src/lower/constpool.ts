// The aggregate-constant pool: the static objects every heap-shaped `const`
// names (an `Array`, a heap struct or tuple, a boxed enum — the shapes a
// mention would otherwise rebuild per call), laid out below the heap start
// as one data segment. The shape law is the string-literal pool's: every
// object carries the immortal strong-rc word (IMMORTAL_RC), so the runtime's
// address-range check treats dup/drop as no-ops, the allocator never hands
// the bytes out, and `__rho_live_objects` never counts them.
//
// The builder runs at the end of `lowerModule` — the string pool is final by
// then and the mention list (`pendingConstMentions`) carries the
// first-mention order. It emits one record per object with the ids of the
// other objects its slots point at; the EMITTER prunes the pool to what the
// kept functions reach (an unused constant costs no segment bytes), and the
// addresses the builder bakes never move — pruned objects leave zero gaps,
// never shifted ones.

import {
  BYTES_TYPE_TAG,
  PrimType,
  RhoType,
  alignTo,
  groupTypeMembers,
  inlineEnumSlotSpan,
  isHeap,
  sizeOfType,
  wasmOf,
} from "../types.js";
import { groupArrayLayout } from "../grouparray.js";
import { IMMORTAL_RC, arrayElemTag, i32LeBytes, isByteType, unboxedArrayElem } from "./shared.js";
import type { Lowerer } from "./core.js";
import type { ConstDef, ConstValue } from "../checker/records.js";

const ARRAY_OBJ_WORDS = 24; // header + len + cap + data pointer

/** One f32/f64/i64 little-endian writer over a scratch view (browser-safe). */
const scratch = new DataView(new ArrayBuffer(8));
function f64LeBytes(v: number): number[] {
  scratch.setFloat64(0, v, true);
  return [scratch.getUint8(0), scratch.getUint8(1), scratch.getUint8(2), scratch.getUint8(3), scratch.getUint8(4), scratch.getUint8(5), scratch.getUint8(6), scratch.getUint8(7)];
}
function f32LeBytes(v: number): number[] {
  scratch.setFloat32(0, v, true);
  return [scratch.getUint8(0), scratch.getUint8(1), scratch.getUint8(2), scratch.getUint8(3)];
}
function i64LeBytes(v: bigint): number[] {
  scratch.setBigInt64(0, BigInt.asIntN(64, v), true);
  return [scratch.getUint8(0), scratch.getUint8(1), scratch.getUint8(2), scratch.getUint8(3), scratch.getUint8(4), scratch.getUint8(5), scratch.getUint8(6), scratch.getUint8(7)];
}

/** One pool object: its payload, its reservation, and the ids it points at. */
interface ConstPoolObject {
  /** The root constant's merged name (roots only; nested objects unnamed). */
  name?: string;
  /** Pool-relative byte offset — never moves, so baked pointers stay true. */
  offset: number;
  /** The ids of the other objects this one's slots point at. */
  deps: number[];
  /** The serialized payload. */
  bytes: number[];
}

interface ConstPoolBuild {
  /** The pool's absolute base: 8-aligned above the string pool's end. */
  base: number;
  /** The objects, in deterministic build order (first mention, depth-first). */
  objects: ConstPoolObject[];
}

/**
 * Build the pool objects for every mentioned heap-shaped constant. Only the
 * constants the program MENTIONS take records — the scalar-literal family
 * keeps its source-inlining path, and value-shaped groups (value structs,
 * fixed arrays, inline enums) assemble from leaf constants at the site, so
 * neither rides the pool. Returns undefined (no pool at all) when nothing
 * was mentioned.
 */
export function buildConstPool(lowerer: Lowerer): ConstPoolBuild | undefined {
  if (lowerer.pendingConstMentions.length === 0) return undefined;
  // Intern the constants' string leaves BEFORE the builder sizes the pool:
  // the builder's base sits at the string pool's end, and a leaf first
  // interned during emission would append below that end — the string
  // object and the first constant object claiming the same addresses, two
  // data segments overlapping one region (the reads answered the constant's
  // own header words). The walk runs in the emission order, so the offsets
  // the cache answers during emission are the ones this pre-pass chose.
  for (const pending of lowerer.pendingConstMentions) {
    const def = lowerer.check.consts.get(pending.name);
    if (def === undefined || def.value === undefined) continue; // error recovery
    internStringLeaves(lowerer, def.value);
  }
  const builder = new ConstPoolBuilder(lowerer);
  for (const pending of lowerer.pendingConstMentions) {
    if (builder.rootByName.has(pending.name)) continue; // first mention wins
    const def = lowerer.check.consts.get(pending.name);
    if (def === undefined || def.value === undefined) continue; // error recovery
    builder.emitRoot(pending.name, def);
  }
  return builder.finish();
}

/** Depth-first interning of one constant value's string leaves, in emit order. */
function internStringLeaves(lowerer: Lowerer, value: ConstValue): void {
  if (value.k === "string") {
    lowerer.addString(value.value);
    return;
  }
  if (value.k === "array") {
    for (const elem of value.elems) internStringLeaves(lowerer, elem);
  } else if (value.k === "struct") {
    for (const field of value.fields) {
      if (field !== undefined) internStringLeaves(lowerer, field);
    }
  } else if (value.k === "enum") {
    for (const payload of value.payloads) internStringLeaves(lowerer, payload);
  }
}

/**
 * The stand-in parent for root objects: a root has no parent, but the emit
 * walk collects the top-level object's id through this dummy's deps — the
 * root's own record is the LAST one pushed, and emitRoot names it there.
 */
const DUMMY_ROOT: { deps: number[] } = { deps: [] };

class ConstPoolBuilder {
  /** The objects in build order; the array index IS the object id. */
  readonly objects: ConstPoolObject[] = [];
  readonly rootByName = new Map<string, number>();
  readonly base: number;
  private cursor = 0;
  /** The object id the in-flight `emitRoot` will name (see the naming law there). */
  private rootMark = 0;

  constructor(private readonly lowerer: Lowerer) {
    // The pool sits immediately above the static string pool — the RELOCATED
    // pool's base (`EmitOptions.poolBase`), not the default constant, so a
    // dynamic-library build's constant objects land above its moved pool.
    this.base = alignTo(lowerer.poolBase + lowerer.poolBytes.length, 8);
  }

  finish(): ConstPoolBuild {
    return { base: this.base, objects: this.objects };
  }

  /**
   * Reserve `size` bytes at `align` for a new object; answers the object's
   * absolute address and pool-relative offset.
   */
  private place(align: number, size: number): { addr: number; offset: number } {
    const offset = alignTo(this.cursor, align);
    this.cursor = offset + size;
    return { addr: this.base + offset, offset };
  }

  /** The static address of one nested heap value (recursion point). */
  private addrOfValue(parent: ConstPoolObject, value: ConstValue): number {
    if (value.k === "string") {
      // Heap-typed leaves live in the string pool — the same static string
      // objects the written literals use, addressed directly (the string
      // pool never prunes, so the address is stable).
      return this.lowerer.poolBase + this.lowerer.addString(value.value).offset;
    }
    if (value.k === "array") return this.emitArray(parent, value);
    if (value.k === "bytes") return this.emitBytes(parent, value);
    if (value.k === "struct") return this.emitStruct(parent, value);
    if (value.k === "enum") return this.emitEnum(parent, value);
    // Scalars are never addressed; a root of scalar type takes the group
    // path at the mention and never reaches here.
    throw new Error("internal: scalar constant value has no static address");
  }

  /** The pool object for one mentioned constant, by its declared type. */
  emitRoot(name: string, def: ConstDef): void {
    if (def.value!.k === "string") {
      // A folded string alias: the pooled string object itself is the
      // constant's storage — no pool object. Record the root so later
      // mentions dedupe.
      this.rootByName.set(name, -1);
      return;
    }
    this.rootMark = this.objects.length;
    this.addrOfValue(DUMMY_ROOT as unknown as ConstPoolObject, def.value!);
    // The root object is the FIRST object addrOfValue pushed — every emitter
    // places `self` before recursing into its fields/elements, so the last
    // object can be a nested child while the root sits at the pre-call mark.
    const id = this.rootMark;
    this.objects[id]!.name = name;
    this.rootByName.set(name, id);
  }

  // ------------------------------------------------------------- objects --

  private emitArray(parent: ConstPoolObject, value: Extract<ConstValue, { k: "array" }>): number {
    const elemType = arrayElemType(value);
    const n = value.elems.length;
    const group = groupArrayLayout(elemType);
    // The struct-array lever: a qualifying heap struct's elements lay out
    // INLINE at the unboxed layout's stride, member-wise — the exact shape
    // the s family's get parses (the minted tag rides arrayElemTag above).
    // The member leaves come from the unboxed member walk (fields in
    // declaration order, nested inline groups spliced, a heap field ONE
    // handle word); writeLeaf handles the handle word like any reference
    // slot (the pooled pointee's immortal address), so the frozen array
    // reads, disposes and traces exactly like a runtime-built one.
    const unboxed = unboxedArrayElem(elemType);
    const elemAlign = unboxed !== undefined
      ? unboxed.layout.members.some((m) => m.wasm === "v128") ? 16 : unboxed.layout.members.some((m) => m.wasm === "i64" || m.wasm === "f64") ? 8 : 4
      : group !== undefined ? groupAlign(group.members.map((m) => m.wasm)) : slotAlign(elemType);
    const stride = unboxed !== undefined ? unboxed.layout.stride : group !== undefined ? group.stride : slotSize(elemType);
    const dataRel = alignTo(ARRAY_OBJ_WORDS, elemAlign);
    const tag =
      arrayElemTag(elemType, isHeap(elemType));
    const { addr, offset } = this.place(Math.max(8, elemAlign), dataRel + stride * n);
    const self: ConstPoolObject = { offset, deps: [], bytes: [] };
    parent.deps.push(this.objects.push(self) - 1);
    this.writeWord(self, addr, IMMORTAL_RC | 0);
    this.writeWord(self, addr + 4, 0); // weak_rc
    this.writeWord(self, addr + 8, tag);
    this.writeWord(self, addr + 12, n); // len
    this.writeWord(self, addr + 16, n); // cap
    this.writeWord(self, addr + 20, addr + dataRel); // data
    for (let i = 0; i < n; i++) {
      const elemAt = addr + dataRel + i * stride;
      const elem = value.elems[i]!;
      if (unboxed !== undefined) {
        const leaves = unboxedMemberLeaves(elem, elemType, []);
        for (let m = 0; m < unboxed.layout.members.length; m++) {
          const leaf = leaves[m];
          if (leaf === undefined) continue;
          this.writeLeaf(self, elemAt + unboxed.layout.members[m]!.offset, leaf.leaf, leaf.type);
        }
      } else if (group !== undefined) {
        const leaves = flatMembers(elem, elemType, []);
        for (let m = 0; m < group.members.length; m++) {
          const leaf = leaves[m];
          if (leaf === undefined) continue;
          this.writeLeaf(self, elemAt + group.members[m]!.offset, leaf.leaf, leaf.type);
        }
      } else {
        this.writeLeaf(self, elemAt, elem, elemType);
      }
    }
    return addr;
  }

  /**
   * The static Bytes object: the exact shape `rho_bytes_new` allocates
   * (header, tag BYTES_TYPE_TAG, len, cap, data pointer) with the buffer's
   * bytes inline behind the data pointer, the way a pooled array lays its
   * elements out. Cap rides the exact length (the buffer is full — a static
   * object never grows), and the immortal rc makes every dup/drop through a
   * mention a no-op like any pooled object's.
   */
  private emitBytes(parent: ConstPoolObject, value: Extract<ConstValue, { k: "bytes" }>): number {
    const n = value.bytes.length;
    const { addr, offset } = this.place(8, ARRAY_OBJ_WORDS + n);
    const self: ConstPoolObject = { offset, deps: [], bytes: [] };
    parent.deps.push(this.objects.push(self) - 1);
    this.writeWord(self, addr, IMMORTAL_RC | 0);
    this.writeWord(self, addr + 4, 0); // weak_rc
    this.writeWord(self, addr + 8, BYTES_TYPE_TAG);
    this.writeWord(self, addr + 12, n); // len
    this.writeWord(self, addr + 16, n); // cap
    this.writeWord(self, addr + 20, addr + ARRAY_OBJ_WORDS); // data
    for (let i = 0; i < n; i++) {
      this.writeN(self, addr + ARRAY_OBJ_WORDS + i, [value.bytes[i]!]);
    }
    return addr;
  }

  private emitStruct(parent: ConstPoolObject, value: Extract<ConstValue, { k: "struct" }>): number {
    const def = value.type.def;
    const { addr, offset } = this.place(8, def.size);
    const self: ConstPoolObject = { offset, deps: [], bytes: [] };
    parent.deps.push(this.objects.push(self) - 1);
    this.writeWord(self, addr, IMMORTAL_RC | 0);
    this.writeWord(self, addr + 4, 0); // weak_rc
    this.writeWord(self, addr + 8, def.typeId);
    for (let i = 0; i < def.fields.length; i++) {
      const field = def.fields[i]!;
      const written = value.fields[i];
      if (written === undefined) continue; // zero-width member
      this.writeValueAt(self, addr + field.offset, written, field.type);
    }
    return addr;
  }

  private emitEnum(parent: ConstPoolObject, value: Extract<ConstValue, { k: "enum" }>): number {
    const def = value.type.def;
    // A NICHE Some folds to the PAYLOAD object only — the wrapper's 16 B
    // never enter the pool, and the mention's constAddr answers the
    // pointee's own address (the same immortal-object law: the pointee
    // carries the rc/tag header, dup/drop through the mention are no-ops,
    // and the pruning walk roots it by the same mention). A niche None never
    // reaches the builder — the mention site answers 0 before any pool
    // record exists — so a nullary value here is error recovery; refuse it
    // loudly rather than lay a wrapper object the repr deletes.
    if (def.niche === true) {
      const nicheVariant = def.variants[value.variantIndex]!;
      if (nicheVariant.slots.length === 0 || value.payloads[0] === undefined) {
        throw new Error("internal: niche-Option None constant reached the pool builder");
      }
      return this.addrOfValue(parent, value.payloads[0]!);
    }
    const variant = def.variants[value.variantIndex]!;
    const { addr, offset } = this.place(8, def.size);
    const self: ConstPoolObject = { offset, deps: [], bytes: [] };
    parent.deps.push(this.objects.push(self) - 1);
    this.writeWord(self, addr, IMMORTAL_RC | 0);
    this.writeWord(self, addr + 4, 0); // weak_rc
    this.writeWord(self, addr + 8, def.typeId);
    this.writeWord(self, addr + 12, value.variantIndex); // the variant rides the tag word
    for (let i = 0; i < variant.slots.length; i++) {
      const slot = variant.slots[i]!;
      const written = value.payloads[i];
      if (written === undefined) continue;
      this.writeValueAt(self, addr + slot.offset, written, slot.type);
    }
    return addr;
  }

  // -------------------------------------------------------------- writes --

  /** One value into the object at `at`, groups embedded member-wise. */
  private writeValueAt(self: ConstPoolObject, at: number, value: ConstValue, type: RhoType): void {
    const members = groupTypeMembers(type);
    if (members !== undefined) {
      const leaves = flatMembers(value, type, []);
      for (let m = 0; m < members.length; m++) {
        const leaf = leaves[m];
        if (leaf === undefined) continue;
        this.writeLeaf(self, at + members[m]!.offset, leaf.leaf, leaf.type);
      }
      return;
    }
    this.writeLeaf(self, at, value, type);
  }

  private writeLeaf(self: ConstPoolObject, at: number, value: ConstValue, type: RhoType): void {
    if (isHeap(type)) {
      // A reference slot: the pointed-to object's static address (a string
      // leaf's pool object, or a nested constant object emitted first) and
      // the pruning dependency.
      this.writeWord(self, at, this.addrOfValue(self, value));
      return;
    }
    switch (value.k) {
      case "int":
        if (typeof value.value === "bigint") {
          this.writeN(self, at, i64LeBytes(value.value));
        } else {
          this.writeWord(self, at, value.value | 0);
        }
        return;
      case "char":
        this.writeWord(self, at, value.value);
        return;
      case "bool":
        this.writeWord(self, at, value.value ? 1 : 0);
        return;
      case "float":
        if (wasmOf(type) === "f32") this.writeN(self, at, f32LeBytes(value.value));
        else this.writeN(self, at, f64LeBytes(value.value));
        return;
      case "string":
        // A string behind a non-heap slot cannot occur (the eligibility law
        // keeps heap fields out of groups); treat it as the pointer it is.
        this.writeWord(self, at, this.lowerer.poolBase + this.lowerer.addString(value.value).offset);
        return;
      case "array":
      case "struct":
      case "enum":
        // Group leaves are scalars by the eligibility law; a group-shaped
        // leaf here means the type chain disagrees — write nothing and keep
        // the module valid (the checker refused the shape already).
        return;
    }
  }

  /** Write one i32 LE word at the ABSOLUTE address `at`, into `self`'s bytes. */
  private writeWord(self: ConstPoolObject, at: number, v: number): void {
    this.writeN(self, at, i32LeBytes(v | 0));
  }

  private writeN(self: ConstPoolObject, at: number, bs: number[]): void {
    const rel = at - this.base - self.offset;
    for (let i = 0; i < bs.length; i++) {
      self.bytes[rel + i] = bs[i]!;
    }
  }
}

/**
 * The flattened member leaves of one unboxed-element value, ALIGNED 1:1 with
 * `unboxedStructLayout(type)`'s member list — the same field walk the layout
 * runs (fields in declaration order; a nested inline group splices its own
 * members; a heap-typed field ONE handle leaf, the pointer the element's
 * slot keeps; a zero-width field nothing). The layout law itself reads the
 * defs directly, so this walk exists only to hand the writer the LEAVES in
 * the layout's order.
 */
function unboxedMemberLeaves(value: ConstValue, type: RhoType, out: FlatLeaf[]): FlatLeaf[] {
  if (value.k !== "struct") {
    out.push({ leaf: value, type });
    return out;
  }
  const def = value.type.def;
  for (let i = 0; i < def.fields.length; i++) {
    const field = def.fields[i]!;
    const written = value.fields[i];
    if (written === undefined) continue; // zero-width member: no leaves
    const nested = groupTypeMembers(field.type);
    if (field.heap) {
      out.push({ leaf: written, type: field.type });
      continue;
    }
    if (nested !== undefined) {
      unboxedMemberLeaves(written, field.type, out);
      continue;
    }
    out.push({ leaf: written, type: field.type });
  }
  return out;
}

/** The element type one folded array value stores: the fixArray def's elem, or the array's elem. */
function arrayElemType(value: Extract<ConstValue, { k: "array" }>): RhoType {
  // A fixed-array constant folds under its anonymous struct type; the elems
  // carry the element's own adapted type either way.
  const first = value.elems[0];
  if (first !== undefined) return first.type;
  return value.type.elem;
}

/** One member slot's written leaf, or a hole the folded variant leaves undefined. */
type FlatLeaf = { leaf: ConstValue; type: RhoType } | undefined;

const I32_TYPE: PrimType = { kind: "prim", name: "i32", wasm: "i32", heap: false };

/**
 * The flattened member leaves of one group value, ALIGNED 1:1 with
 * `groupTypeMembers(type)` — the same walk `valueStructMembers` and
 * `inlineEnumMembers` run (fields in declaration order, nested groups
 * spliced in place, an inline enum's tag word at member 0 followed by the
 * widest payload layout's member spans, holes where this variant declares
 * no payload). The writer places each leaf at its member's own offset, so
 * a hole simply keeps the zero padding no variant reads under its tag.
 */
function flatMembers(value: ConstValue, type: RhoType, out: FlatLeaf[]): FlatLeaf[] {
  const members = groupTypeMembers(type);
  if (members === undefined) {
    out.push({ leaf: value, type });
    return out;
  }
  if (value.k === "struct") {
    const def = value.type.def;
    for (let i = 0; i < def.fields.length; i++) {
      const field = def.fields[i]!;
      const written = value.fields[i];
      if (written === undefined) continue; // zero-width member: no members
      appendMemberLeaves(written, field.type, out);
    }
    return out;
  }
  if (value.k === "array") {
    // A fixed-array constant: positional elements, each a member run.
    for (const elem of value.elems) {
      appendMemberLeaves(elem, elem.type, out);
    }
    return out;
  }
  if (value.k === "enum") {
    // An inline enum: the tag word, then the def-wide slot spans in order —
    // a slot this variant declares writes its leaf run, an absent slot keeps
    // its holes (the padding no read under this tag touches).
    const def = value.type.def;
    out.push({ leaf: { k: "int", type: I32_TYPE, value: value.variantIndex }, type: members[0]!.type });
    const slotCount = def.variants.reduce((m, v) => Math.max(m, v.slots.length), 0);
    for (let s = 0; s < slotCount; s++) {
      const span = inlineEnumSlotSpan(def, s);
      while (out.length < 1 + span.start) out.push(undefined);
      const payload = s < value.payloads.length ? value.payloads[s] : undefined;
      if (payload === undefined) {
        for (let k = 0; k < span.count; k++) out.push(undefined);
      } else {
        appendMemberLeaves(payload, payload.type, out);
        while (out.length < 1 + span.start + span.count) out.push(undefined);
      }
    }
    return out;
  }
  // A scalar leaf at a group position cannot occur (the eligibility law
  // keeps groups group-free of scalars at member granularity).
  return out;
}

/** Append one field/element's member leaves: a group recurses, a scalar is one entry. */
function appendMemberLeaves(value: ConstValue, type: RhoType, out: FlatLeaf[]): void {
  if (groupTypeMembers(type) !== undefined) flatMembers(value, type, out);
  else out.push({ leaf: value, type });
}

function groupAlign(widths: string[]): number {
  return widths.some((w) => w === "i64" || w === "f64") ? 8 : 4;
}

function slotAlign(type: RhoType): number {
  const wasm = wasmOf(type);
  return wasm === "i64" || wasm === "f64" ? 8 : 4;
}

function slotSize(type: RhoType): number {
  if (isByteType(type)) return 1;
  return sizeOfType(type);
}
