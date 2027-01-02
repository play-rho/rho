/**
 * `escape-promotion` pass: a conservative escape analysis over the pre-RC
 * IR that promotes non-escaping heap struct locals to plain frame slots —
 * the allocation and the whole-object drop disappear, the fields become
 * ordinary locals, and every field access rides the slot it names. This is
 * the narrowest sound shape of the allocation-and-RC lever's stack
 * allocation row: instead of a shadow stack pointer and a boxed layout in
 * linear memory, the object's storage is dissolved into the frame slots the
 * locals machinery already lays, so there is no header to initialize, no
 * `rho_alloc`/`rho_drop` cycle, no RC traffic on the container, and no
 * address for anything to observe. (Scalar tuples and inline enums were
 * already allocation-free group shapes before this pass; boxed enums
 * promote through the enum widening below.)
 *
 * The qualification law, per candidate local (a heap struct binding whose
 * value arrives from an `allocStruct`, or — the enum widening — a boxed
 * enum binding whose value arrives from an `allocEnum`), clause by clause.
 * A false refusal
 * only leaves the heap path in place; any false admission would hand a
 * dangling slot a read, so every clause refuses:
 *
 * 1. **Every write of the local is a constructor pairing.** The lowerer
 *    emits an allocation and its binding adjacent: `allocStruct` (the
 *    constructor's field temps are already evaluated into `fields[].src`)
 *    followed by either `declareLocal s, init=dst` (a declaration with
 *    init) or `storeLocal s <- dst` (an assignment, including the
 *    per-iteration store of a loop-carried `mut` binding). An `allocStruct`
 *    whose result lands anywhere else — a call argument, a `return`, a
 *    `storeField` source, an `allocClosure` capture — is an escape of THAT
 *    value, not a refusal of the local: the local simply stays heap when
 *    any of its own writes fails the pairing (adjacent in the same flat
 *    list, the write's source exactly the allocation's destination).
 * 2. **Every other mention of the local is a field access.** The lowerer
 *    reads a struct local into a write-once temp (`loadLocal t <- s`) and
 *    addresses every field through that temp (`loadField dst <- t+off`,
 *    `storeField t+off <- src`), so the promoted shape admits exactly two
 *    mention roles: a direct `loadField`/`storeField` base on the local
 *    itself, and a plain read temp whose every mention is one of those
 *    bases (the temp is the borrowed view; deleting its loadLocal and
 *    pointing the bases at the field slots is the rewrite). A read temp
 *    that reaches anywhere else — a call argument, a `storeLocal`/
 *    `declareLocal` source (a whole-struct copy or move), an allocation
 *    field source, a `concatN` piece, an `allocClosure` capture, a `return`
 *    — refuses: the value's reference would leave the frame, and the
 *    frame-slot shape has no reference to hand over. A `loadField` with the
 *    `borrowed` flag (a mut call's receiver step: the callee mutates the
 *    field in place through a non-owning view the owning read cannot
 *    express) and a plain `borrow` loadLocal (a mut method's receiver read)
 *    refuse the same way. Because the pass runs pre-RC-insert, the mention
 *    enumeration is exactly the lowerer's shape set; `dup`, `drop` and
 *    `dupReg` do not exist yet, and finding one refuses like any unknown
 *    role (cheap: the heap path stays).
 * 3. **No user `Drop` hook on the struct or on any direct field.** The
 *    hook fires through the disposal walk at the object's count-zero moment
 *    and reads the dying object's fields; per-field frame-slot drops cannot
 *    fire it. A direct field's own hook refuses too: the runtime walk
 *    disposes a struct's heap fields in declaration order while frame slots
 *    drop in reverse initialization order, and sibling hooks firing in the
 *    opposite order is observable user code. Plain field drops are pure, so
 *    their relative order is unobservable and needs no refusal. A field one
 *    level deeper (a heap struct field containing a hooked field) fires
 *    inside its own `rho_drop` walk either way and promotes.
 * 4. **No weak field.** A `weak[T]` field's release rides the object walk's
 *    `rho_weak_drop` branch (`dropField ... weak: true` post-insert); the
 *    frame-slot shape has no dropField to mark, so weak-holding structs
 *    stay heap.
 * 5. **No group-typed (value struct, fixed array, inline enum) or V128
 *    field.** A group field's words are embedded at flattened member
 *    offsets — the allocation's init entries cover members, not fields, and
 *    the field-slot shape has no group to reassemble. Heap-pointer and
 *    scalar fields (i32/i64/f32/f64, strings, arrays, maps, nested heap
 *    structs, boxed enums, tuples, fn values) promote unchanged.
 *
 * The rewrite is pure IR, and it obeys one overriding invariant — the
 * **positional mirror**: every value-carrying mention of the binding local
 * is replaced, at the exact same instruction position, by the matching
 * mention of the field slots. The constructor pairing becomes one
 * `declareLocal`/`storeLocal` per field (the field temps the allocation
 * consumed move into the slots); a bare deferred declaration of the binding
 * (`let mut p;`) becomes bare slot declarations in its place; every
 * `loadField`/`storeField` base is redirected to the slot at the same
 * offset, and the read temps' `loadLocal` instructions delete. The mirror
 * is what makes the store shape sound: rc-insert homes a slot at its first
 * `declareLocal`/`storeLocal` mention, so slots whose mentions sit exactly
 * where the binding's mentions sat are homed in exactly the frame the
 * binding was — the case that matters is the inliner's early-return
 * carrier, whose allocation sits INSIDE the synthesized `blockScope` while
 * the carrier's own declaration sits before it: slots declared at the
 * allocation would die with the block's frame, before the outer reads that
 * the binding served (this exact shape is pinned in escape.test.ts). With
 * the mirror, rc-insert sees ordinary reads, moves and stores at ordinary
 * positions; the balance verifier re-checks the module after it; the
 * emitter lowers plain slots. The abandoned binding local and the
 * allocation temp keep their `locals` entries but receive no value and no
 * mention — untracked, never dropped, never emitted to.
 *
 * `__rho_live_objects` is unaffected by construction: the promoted shape
 * allocates nothing, so the leak law ("everything that was counted dies")
 * holds with the object simply never counted. The allocation counters and
 * the alloc-log leak report see no site because there is no allocation.
 *
 * THE PROMOTION WIDENINGS. Five shapes the strict form refuses, each
 * re-riding the same clauses with its own mention roles:
 *
 * - **Boxed enums** (`allocEnum`): the candidate kind widens to a boxed
 *   enum binding — a TAG slot plus one payload slot per (offset,
 *   heapness, width) word, the key the loadPayload instructions
 *   themselves carry (the layout record, `spec/abi.md` chapter 4 —
 *   referenced, not restated, names the inline group's own). The
 *   partial-variant law seeds every heap payload slot a construction
 *   does not write with a null word at the homing position — the wider
 *   variants' guarded reads balance on every path, and `rho_drop`'s
 *   null-safety makes a dropped seed exact. `enumTag` mirrors to the tag
 *   slot (the construction writes the variant index, not the packed
 *   word); `loadPayload` mirrors to the word's own slot. The
 *   branch-select merge's enum arms (an `allocEnum` writing the
 *   bare-declared carrier) expand as slot stores, the carrier seeded at
 *   its bare declare. A whole-value MOVE of an enum stays refused
 *   (struct candidates only: a move would copy the inactive variants'
 *   unwritten slots); a consuming payload read — the dying-container
 *   move's enum shape — promotes through rc-insert's last-use
 *   discipline.
 * - **The field-read receiver**: the mut-method receiver read — a plain
 *   `borrow` loadLocal of the binding feeding one borrowed `loadField`
 *   whose value feeds one `borrowRecv` call — mirrors to a read of the
 *   field slot; rc-insert's ordinary local discipline carries the call's
 *   borrow. The callee mutates the very object the slot names.
 * - **The whole-value re-bind** (`let q = p` / `q = p`, an inlined call's
 *   parameter binding spelled the same way): a plain struct is a mutable
 *   reference type (spec/reference/types.md — `let y = p; y.f = v` mutates
 *   p's object), so the re-bind is a reference SHARE, not a move. Two
 *   frame-slot homes cannot share — the slot shape has one home per
 *   candidate and no handle to hand the second name — so the dissolution
 *   rides the share law's field-write fact: when neither endpoint ever
 *   writes a field, copy and share answer every read identically and the
 *   move dissolves exactly as before (the by-value call argument's
 *   field-wise transfer included); the moment either endpoint writes a
 *   field anywhere in the function, that write's visibility through the
 *   other name is the law itself, the move refuses, and the heap handle —
 *   rc-insert's own dup-or-last-use-move copy — carries the share. (The
 *   widening this fact replaces dissolved both endpoints unconditionally —
 *   a value copy at the re-bind — so a write through one name stopped
 *   being visible through the other: the literal-vs-call divergence the
 *   differential wave caught. The cure is the fact, not a wider ban on
 *   unboxing.)
 * - **The branch-select merge** (`let p = if … { A } else { B }`): the
 *   lowerer writes one bare-declared carrier per arm (each arm's
 *   allocation targets the carrier) and binds the candidate from it after
 *   the if. The mirror homes the slots at the carrier's own bare declare
 *   (the binding's frame begins there — the positional mirror's law),
 *   the arms' allocations expand into slot stores, and the post-if
 *   binding deletes. The match-select chain (arms nested, the final arm
 *   `unreachable`) is the same shape.
 * - **The dying-container move**: a field read whose value feeds an
 *   owning consume — a call argument, a `concatN` piece, a `return`, a
 *   `storeField` source, another constructor's field source — mirrors to
 *   a slot read; rc-insert's last-use move or dup carries the transfer,
 *   so a surviving container honestly copies and a dying one moves, both
 *   balanced. The whole container as a consume still refuses: a
 *   reference to the dissolved object cannot exist.
 * - **The carrier hand-off chain**: a loop head's legalized spelling hands
 *   a value to its carrier through write-once store rows
 *   (`storeLocal t <- binding; storeLocal carrier <- t`), and clause 2
 *   reads a whole-value copy where the hand-unrolled body had the pairing
 *   alone. The move law reads through the chain — when the head's source
 *   qualifies and the chain's one binding lands in a qualifying struct
 *   target, the chain registers as a move (per-slot copies at the binding,
 *   the head store deleted, the temp untracked). Struct targets only;
 *   everything else refuses into the heap path unchanged. This chain is
 *   not the re-bind above: the carrier is the loop's block-argument view
 *   of ONE user binding (its entry value), the source dies at the head —
 *   only the carrier's home lives on — so no two live names ever alias
 *   across it, and the churn shape's promotion rides it unchanged.
 *
 * Position: after the loop rewrites (unroll/unswitch clone whole bodies and
 * every clone is re-qualified here on its own merits) and the inliner (whose
 * early-return carriers qualify through the positional mirror; a returned
 * struct whose constructor never pairs refuses by clause 1 and stays heap),
 * immediately before rc-insert, whose shapes the rewrite is defined against.
 * The walks stay linear in the function's size — the mention passes index
 * candidates by local index instead of scanning the body per candidate, the
 * shape an inlined many-construction caller (thousands of candidates in one
 * body) would otherwise make quadratic.
 *
 * The DECLARED-LOCALS ceiling (`INLINE_LOCALS_CEILING`, the same product law
 * the inliner's splice gate enforces on its own growth) caps the promotion's
 * frame expansion: each promoted candidate appends its field slots and, for
 * an enum allocation, the tag/seed temps beside them, and a caller whose
 * inlined frames carry thousands of construction sites can be pushed past
 * the engines' function-local limit by exactly this growth — tens of
 * thousands of locals, a module no real engine accepts. The admission below
 * refuses candidates in
 * qualification order once the projected count reaches the ceiling; a
 * refused candidate stays heap, the byte-identical shape every other
 * refusal here leaves, so a program over the ceiling compiles and computes
 * exactly, only without the promoted representation on the refused homes.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";
import { writerOf } from "./irwalk.js";
import { INLINE_LOCALS_CEILING, declaredLocalSlots } from "./inline.js";
import { EnumType, FieldLayout, StructType, VariantSlotLayout, groupTypeMembers, wasmOf, WasmVal } from "./types.js";

/** The sub-lists of one control instruction, in execution order. */
function subListsOf(instr: IrInstr): IrInstr[][] {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "switch") return [...instr.cases.map((c) => c.body), instr.fallback];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

/**
 * Every list in the function's body, parents before their sub-lists. The
 * explicit frame stack keeps the walk off the JS call stack (the same law
 * rc-insert and the borrow-sandwich pass walk under).
 */
function allLists(fn: IrFunc): IrInstr[][] {
  const lists: IrInstr[][] = [fn.body];
  const frames: IrInstr[][] = [fn.body];
  while (frames.length > 0) {
    const list = frames.pop()!;
    for (const instr of list) {
      for (const sub of subListsOf(instr)) {
        lists.push(sub);
        frames.push(sub);
      }
    }
  }
  return lists;
}

/** How a pairing's binding instruction receives the allocation. */
type PairKind = "declare" | "store";

/** The constructor instructions a pairing can ride. */
type AllocInstr = Extract<IrInstr, { k: "allocStruct" }> | Extract<IrInstr, { k: "allocEnum" }>;

/** One constructor pairing: the allocation and the binding it feeds. */
interface Pair {
  /** The binding's local slot. */
  home: number;
  /** The binding instruction (declareLocal or storeLocal), by identity. */
  write: IrInstr;
  kind: PairKind;
  alloc: AllocInstr;
}

/**
 * Whether a mention of `home` in `instr` rides an allowed role. The
 * enumeration mirrors the lowerer's pre-RC shape set exactly; a missing
 * kind here refuses a promotable local (cheap), a wrong one would dissolve
 * a reference somebody still reads (fatal). The pairing write and its
 * allocation are admitted by identity before this runs. An enum candidate
 * adds the dispatch's two bases: the tag read and the payload read.
 */
function mentionIsFieldAccess(instr: IrInstr, home: number, kind: CandidateKind): boolean {
  switch (instr.k) {
    case "loadField":
      return instr.local === home && instr.borrowed !== true;
    case "storeField":
      // The base borrows; the stored value is a consumption.
      return instr.local === home && instr.src !== home;
    case "enumTag":
    case "loadPayload":
      return kind === "enum" && instr.local === home;
    default:
      return false;
  }
}

type CandidateKind = "struct" | "enum";

/** Byte offset -> frame slot index for one promoted local's fields. An enum
 * candidate keys -1 to its tag slot and each payload POSITION to its elected
 * slot (the offsets of a boxed enum's payload words are layout facts, not
 * slot identities — two variants can lay different words at one offset). */
type FieldSlots = Map<number, number>;

/**
 * The static field facts of one candidate, checked without touching the
 * function: the struct's field list when every clause (3, 4, 5 and the
 * layout agreement) passes, undefined on any refusal. The frame slots are
 * appended only for the candidates that survive the mention walk too — a
 * refused candidate must leave the function exactly as it found it, orphan
 * locals included.
 */
function checkFields(fn: IrFunc, home: number, pairs: Pair[]): FieldLayout[] | undefined {
  const local = fn.locals[home];
  if (local === undefined || local.heap !== true || local.isParam) return undefined;
  if (local.type.kind !== "struct") return undefined;
  const def = (local.type as StructType).def;
  // A value struct never reaches allocStruct (the group shapes carry it);
  // the guard keeps the clause explicit.
  if (def.value === true) return undefined;
  // Clause 3: the object's own user hook.
  if (def.dropFunc !== undefined) return undefined;
  const seen = new Set<number>();
  const layouts: FieldLayout[] = [];
  for (const field of def.fields) {
    // Clause 4 and 5, plus clause 3's field-hook case.
    if (field.weak === true) return undefined;
    if (field.type.kind === "struct" && field.type.def.dropFunc !== undefined) return undefined;
    if (groupTypeMembers(field.type) !== undefined) return undefined;
    const fieldWasm = wasmOf(field.type);
    if (fieldWasm === "none" || fieldWasm === "v128") return undefined;
    if (seen.has(field.offset)) return undefined;
    seen.add(field.offset);
    layouts.push(field);
  }
  // The allocation's init entries must cover exactly these fields at these
  // offsets with these widths — the lowerer's constructor lowering. A shape
  // that disagrees (a flattened group entry, a partial init) stays heap.
  for (const pair of pairs) {
    if (pair.alloc.k !== "allocStruct") return undefined;
    if (pair.alloc.typeId !== def.typeId) return undefined;
    if (pair.alloc.fields.length !== def.fields.length) return undefined;
    for (let i = 0; i < pair.alloc.fields.length; i++) {
      const init = pair.alloc.fields[i]!;
      const field = def.fields[i]!;
      if (init.offset !== field.offset) return undefined;
      if (init.wasm !== wasmOf(field.type)) return undefined;
    }
  }
  return layouts;
}

/** The payload slot key: one slot per (offset, heapness, width) word —
 * two variants' words share a frame slot only when they are the same word
 * in every dimension a frame slot fixes (its RC treatment and its wasm
 * type). `i32` and `f64` payloads at one offset are two slots: the frame
 * slot's declared type is single, and an f64 read of an i32-homed word
 * would load past it. */
function enumKey(offset: number, heap: boolean, w: WasmVal): number {
  const width = w === "i64" ? 1 : w === "f32" ? 2 : w === "f64" ? 3 : 0;
  return offset * 64 + (heap ? 32 : 0) + width * 8;
}

/**
 * The boxed-enum candidate's static facts: the payload slots keyed by the
 * (offset, heapness, width) word the loadPayload instructions themselves
 * carry. Two slots sharing the key with different WORDS refuse.
 * Weak, group and v128 payloads refuse exactly as a struct
 * field would.
 *
 * THE PARTIAL-VARIANT LAW: the boxed layout packs every variant's payloads
 * from +12, so a variant with fewer payloads (`Option.None`) leaves words
 * the wider variants write — and those words are real frame slots. The
 * mirror seeds every heap payload slot a construction does not write with
 * a null word at the homing position (see the expansion below): the
 * unwritten variant is a real value of the candidate, its guarded payload
 * reads sit behind a dead tag check, and rc-insert balances the slot —
 * not the tag. The seed is null and `rho_drop` is null-safe (a no-op), so
 * a dropped seed is exact. A scalar payload slot needs no seed (the RC
 * ledger does not track it).
 */
function checkEnum(
  fn: IrFunc,
  home: number,
  pairs: Pair[],
): { def: EnumType["def"]; slotKeys: Map<number, VariantSlotLayout> } | undefined {
  const local = fn.locals[home];
  if (local === undefined || local.heap !== true || local.isParam) return undefined;
  if (local.type.kind !== "enum") return undefined;
  const def = (local.type as EnumType).def;
  // An inline enum never reaches allocEnum (the group assembly carries it);
  // the guard keeps the clause explicit. (Enums carry no user Drop hook —
  // clause 3 is struct law.)
  if (def.inline === true) return undefined;
  const slotKeys = new Map<number, VariantSlotLayout>();
  for (const variant of def.variants) {
    // The unit variants' phantom slot: the ABI spells every variant's
    // payload area from offset 12, so a payload-less variant still names a
    // `unit` slot there — a placeholder carrying no word. It takes no
    // frame slot, no key and no seed; the real (word-carrying) slots are
    // what the union layout keys.
    const real = variant.slots.filter((slot) => wasmOf(slot.type) !== "none");
    for (const slot of real) {
      if (slot.weak === true) return undefined;
      if (groupTypeMembers(slot.type) !== undefined) return undefined;
      const w = wasmOf(slot.type);
      if (w === "v128") return undefined;
      if (w === "none") continue; // unreachable past the filter; keeps the key's type a word
      const key = enumKey(slot.offset, slot.heap, w);
      const seen = slotKeys.get(key);
      if (seen !== undefined && wasmOf(seen.type) !== w) return undefined;
      if (seen === undefined) slotKeys.set(key, slot);
    }
  }
  // The layout agreement: each pairing's allocEnum names this enum, and its
  // payloads cover its variant's slots at the def's offsets with the def's
  // words — the lowerer's constructor lowering.
  for (const pair of pairs) {
    if (pair.alloc.k !== "allocEnum") return undefined;
    if (pair.alloc.typeId !== def.typeId) return undefined;
    const variant = def.variants[pair.alloc.variantTag];
    if (variant === undefined) return undefined;
    const real = variant.slots.filter((slot) => wasmOf(slot.type) !== "none");
    if (pair.alloc.payloads.length !== real.length) return undefined;
    for (let i = 0; i < pair.alloc.payloads.length; i++) {
      const payload = pair.alloc.payloads[i]!;
      const slot = real[i]!;
      if (payload.slot !== i) return undefined;
      if (payload.offset !== slot.offset) return undefined;
      if (payload.wasm !== wasmOf(slot.type)) return undefined;
    }
  }
  return { def, slotKeys };
}

/**
 * Append one frame slot per field to `fn.locals` and answer the offset ->
 * slot map. Appending keeps every existing index stable — locals are
 * referenced by index everywhere.
 */
function buildSlots(fn: IrFunc, layouts: FieldLayout[]): FieldSlots {
  const slots: FieldSlots = new Map();
  for (const layout of layouts) {
    const index = fn.locals.length;
    fn.locals.push({
      index,
      name: `$esc.${layout.name}`,
      type: layout.type,
      wasm: wasmOf(layout.type) as WasmVal,
      heap: layout.heap,
      isParam: false,
      isTemp: false,
    });
    slots.set(layout.offset, index);
  }
  return slots;
}

/** The enum's slots appended the same way: the tag word at key -1, one slot
 * per (offset, heapness) key. */
function buildEnumSlots(fn: IrFunc, enumSlots: NonNullable<ReturnType<typeof checkEnum>>): FieldSlots {
  const slots: FieldSlots = new Map();
  const tagIndex = fn.locals.length;
  fn.locals.push({
    index: tagIndex,
    name: "$esc.tag",
    type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
    wasm: "i32",
    heap: false,
    isParam: false,
    isTemp: false,
  });
  slots.set(-1, tagIndex);
  for (const [key, layout] of enumSlots.slotKeys) {
    const index = fn.locals.length;
    fn.locals.push({
      index,
      name: `$esc.p${layout.offset}${layout.heap ? "h" : ""}`,
      type: layout.type,
      wasm: wasmOf(layout.type) as WasmVal,
      heap: layout.heap,
      isParam: false,
      isTemp: false,
    });
    slots.set(key, index);
  }
  return slots;
}

/**
 * Whether a mention of a read temp in `instr` rides a base role — a
 * position that only reads or overwrites THROUGH the reference without
 * consuming it. A struct candidate's temps see field bases only (an
 * enum-tag or payload base cannot occur and refuses — the enumeration stays
 * exact); an enum candidate's temps see the dispatch's two bases, and a
 * borrowed field read refuses with the local's own law in both kinds.
 */
function isBaseRole(instr: IrInstr, base: number, kind: CandidateKind): boolean {
  switch (instr.k) {
    case "loadField":
      return instr.local === base && instr.dst !== base && instr.borrowed !== true;
    case "storeField":
      return instr.local === base && instr.src !== base;
    case "enumTag":
      return kind === "enum" && instr.local === base;
    case "loadPayload":
      return kind === "enum" && instr.local === base && instr.dst !== base;
    default:
      return false;
  }
}

/**
 * Every local index the instruction mentions in any role (read, write,
 * consume, borrow), per explicit kind. The mention walks call it once per
 * instruction and look the indices up in candidate maps, which keeps the
 * whole pass linear in the function's size instead of
 * candidates-times-size (an inlined many-construction caller can carry
 * thousands of candidates in one body).
 */
function mentionedLocals(instr: IrInstr): number[] {
  switch (instr.k) {
    case "loadPacked":
      return [instr.dst, instr.addr];
    case "storePacked":
      return [instr.addr, instr.src];
    case "const":
    case "loadStaticString":
    case "constAddr":
      return [instr.dst];
    case "closureKeepAlive":
      return [instr.src];
    case "convertInt":
    case "convert":
    case "reinterpret":
    case "unop":
      return [instr.dst, instr.src];
    case "concatN":
      return [instr.dst, ...instr.pieces];
    case "loadLocal":
    case "storeLocal":
    case "dup":
      return [instr.dst, instr.src];
    case "declareLocal":
      return instr.init !== undefined ? [instr.local, instr.init] : [instr.local];
    case "binop":
      return [instr.dst, instr.lhs, instr.rhs];
    case "simdSplat":
    case "simdExtractLane":
      return [instr.dst, instr.src];
    case "simdReplaceLane":
      return [instr.dst, instr.src, instr.value];
    case "simdBitSelect":
      return [instr.dst, instr.a, instr.b, instr.mask];
    case "simdShuffle":
      return [instr.dst, instr.a, instr.b];
    case "enumTag":
      return [instr.dst, instr.local];
    case "loadField":
    case "loadPayload":
      return [instr.dst, instr.local];
    case "storeField":
      return [instr.local, instr.src];
    case "dupReg":
      return [instr.reg];
    case "dupGuarded":
      return instr.src !== undefined ? [instr.reg, instr.src] : [instr.reg];
    case "drop":
    case "dropGuarded":
    case "dropField":
    case "dropFieldGuarded":
      return [instr.local];
    case "call":
      return instr.dst !== undefined ? [instr.dst, ...instr.args] : [...instr.args];
    case "callIndirect":
      return instr.dst !== undefined ? [instr.dst, instr.callee, ...instr.args] : [instr.callee, ...instr.args];
    case "allocEnum":
      return [instr.dst, ...instr.payloads.map((p) => p.src)];
    case "enumInit":
      return [instr.dst, ...instr.payloads.map((p) => p.src)];
    case "allocStruct":
      return [instr.dst, ...instr.fields.map((f) => f.src)];
    case "allocClosure":
      return [instr.dst, ...instr.captures.map((c) => c.src)];
    case "allocDyn":
      return [instr.dst, instr.payload];
    case "groupInit":
      return [instr.dst, ...instr.fields.map((f) => f.src)];
    case "groupGet":
    case "groupSet":
      return [instr.dst, instr.src];
    case "if":
    case "while":
    case "switch":
      return [instr.cond];
    case "return":
      return instr.src !== undefined ? [instr.src] : [];
    case "brk":
    case "continue":
    case "unreachable":
    case "blockScope":
    case "leaveBlock":
      return [];
  }
}

/** One candidate ready for the rewrite. */
interface Promoted {
  home: number;
  /** struct or enum — the clause sets and the mirrors branch on it. */
  kind: CandidateKind;
  /** The struct's field layouts, from the (unmutated) static check. */
  layouts: FieldLayout[];
  /** The enum's union layout, from its own static check. */
  enumLayout: ReturnType<typeof checkEnum> | undefined;
  /** The field slots, built only once the candidate survives every walk. */
  slots: FieldSlots | undefined;
  /** The pairing writes, by identity — the rewrite deletes exactly these. */
  writes: Set<IrInstr>;
  /** The pairing allocations, by identity — the rewrite expands exactly these. */
  allocs: Set<AllocInstr>;
  /** The binding kind each pairing used (all pairs of a home agree). */
  kinds: Map<AllocInstr, PairKind>;
  /**
   * The binding's bare deferred declarations (`let mut p;`), by identity —
   * the rewrite replaces each with bare slot declarations at the same
   * position, so the slots are homed in exactly the frame the binding was
   * (the positional mirror).
   */
  bareDeclares: Set<IrInstr>;
  /**
   * The phantom null-seed writes (`const home <- 0`): the early-return
   * carrier's dead-path initialization the inliner spells before its
   * spliced region — a null box word the promoted shape has no slot for.
   * The rewrite deletes them (every dynamic path overwrites the carrier
   * before any read, or the original spelling would read the null box and
   * trap; the tag/payload slots' definedness rides the pairings' own
   * null-seed law, never this write).
   */
  nullSeeds: Set<IrInstr>;
  /**
   * The plain read temps (`loadLocal t <- home`) whose every mention is a
   * base role — the rewrite deletes their loadLocal and points the bases
   * at the field slots. The mut receiver's borrow temps and the dispatch's
   * copy-chain temps ride the same set (all of them delete).
   */
  readTemps: Set<number>;
  /**
   * The branch-select merge: the bare-declared
   * carrier the arms' allocations write, and the one post-if binding the
   * mirror deletes. Undefined on pairing-driven candidates.
   */
  merge: { carrier: number; carrierBare: Extract<IrInstr, { k: "declareLocal" }>; binding: IrInstr } | undefined;
}

function promoteFunc(fn: IrFunc): void {
  if (fn.extern !== undefined) return; // no body to walk
  const lists = allLists(fn);
  // The function-wide write counts the merge law and the move law read.
  const writeCounts = new Map<number, number>();
  const writers = new Map<number, IrInstr[]>();
  for (const list of lists) {
    for (const instr of list) {
      const dst = writerOf(instr);
      if (dst === undefined) continue;
      // A bare declareLocal homes a slot; it writes no value, so the merge
      // law's writer set (the arms' allocations and nothing else) and the
      // copy-chain law's write-once rule skip it.
      if (instr.k === "declareLocal" && instr.init === undefined) continue;
      writeCounts.set(dst, (writeCounts.get(dst) ?? 0) + 1);
      const ws = writers.get(dst) ?? [];
      ws.push(instr);
      writers.set(dst, ws);
    }
  }
  // 1. Collect the constructor pairings: an `allocStruct`/`allocEnum`
  //    immediately followed by the binding of its result, in one flat list.
  const pairsByHome = new Map<number, Pair[]>();
  // The allocations that did NOT pair adjacently, keyed by their destination
  // — the branch-select merge's arm constructors.
  const unpairedByDst = new Map<number, AllocInstr[]>();
  for (const list of lists) {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr.k !== "allocStruct" && instr.k !== "allocEnum") continue;
      const next = list[i + 1];
      let home: number | undefined;
      let kind: PairKind | undefined;
      let write: IrInstr | undefined;
      if (next !== undefined) {
        if (next.k === "declareLocal" && next.init === instr.dst) {
          home = next.local;
          kind = "declare";
          write = next;
        } else if (next.k === "storeLocal" && next.src === instr.dst) {
          home = next.dst;
          kind = "store";
          write = next;
        }
      }
      if (home === undefined || kind === undefined || write === undefined) {
        const arms = unpairedByDst.get(instr.dst) ?? [];
        arms.push(instr);
        unpairedByDst.set(instr.dst, arms);
        continue;
      }
      const pairs = pairsByHome.get(home) ?? [];
      pairs.push({ home, write, kind, alloc: instr });
      pairsByHome.set(home, pairs);
    }
  }
  // The merge recognition: a carrier written ONLY by unpaired allocations
  // (one per arm of an if/match chain), bare-declared before them, and bound
  // to its candidate by exactly one post-if declare/store. Every arm writes
  // it; nothing else does.
  interface MergeShape {
    carrier: number;
    carrierBare: Extract<IrInstr, { k: "declareLocal" }>;
    binding: IrInstr;
    bindingKind: PairKind;
    allocs: AllocInstr[];
    typeId: number;
  }
  const mergesByHome = new Map<number, MergeShape>();
  // The carrier loop's lookups, indexed once (one walk over the lists): the
  // first bare declare per local, and per consumed local the count and the
  // last-seen binding. The per-carrier scans this replaces walked the whole
  // function body twice per carrier — a C-carrier merge-heavy body paid
  // C x B twice (the survey's probe lives at
  // lab/memsurvey/widen-judge.mjs).
  const bareDeclareOf = new Map<number, IrInstr>();
  const bindingsOf = new Map<number, { count: number; binding?: IrInstr; kind?: PairKind }>();
  for (const list of lists) {
    for (const instr of list) {
      if (instr.k === "declareLocal") {
        if (instr.init === undefined) {
          if (!bareDeclareOf.has(instr.local)) bareDeclareOf.set(instr.local, instr);
        } else {
          const entry = bindingsOf.get(instr.init) ?? { count: 0 };
          entry.count += 1;
          entry.binding = instr;
          entry.kind = "declare";
          bindingsOf.set(instr.init, entry);
        }
      } else if (instr.k === "storeLocal") {
        const entry = bindingsOf.get(instr.src) ?? { count: 0 };
        entry.count += 1;
        entry.binding = instr;
        entry.kind = "store";
        bindingsOf.set(instr.src, entry);
      }
    }
  }
  for (const [carrier, arms] of unpairedByDst) {
    if ((writeCounts.get(carrier) ?? 0) !== arms.length) continue; // something else writes it too
    // The homing position: the carrier's bare declare (a bare declareLocal
    // writes no value, so it never enters the writer set — the index holds
    // the first one in list order).
    const bare = bareDeclareOf.get(carrier);
    if (bare === undefined) continue; // the homing position must exist
    const typeId = arms[0]!.typeId;
    if (!arms.every((a) => a.typeId === typeId)) continue;
    // Exactly one binding of the carrier, to a home with no other pairing.
    const entry = bindingsOf.get(carrier);
    const binding = entry?.binding;
    const bindingKind = entry?.kind;
    if (entry === undefined || entry.count !== 1 || binding === undefined || bindingKind === undefined) continue;
    const home = bindingKind === "declare" ? (binding as Extract<IrInstr, { k: "declareLocal" }>).local : (binding as Extract<IrInstr, { k: "storeLocal" }>).dst;
    if (pairsByHome.has(home)) continue; // a mixed pairing+merge candidate refuses
    if (mergesByHome.has(home)) continue;
    mergesByHome.set(home, { carrier, carrierBare: bare as Extract<IrInstr, { k: "declareLocal" }>, binding, bindingKind, allocs: arms, typeId });
  }
  if (pairsByHome.size === 0 && mergesByHome.size === 0) return;
  // 2. Qualify each candidate's static facts (its own writes are all
  //    pairings or merge arms by construction of step 1 — a stray write
  //    never enters either map, so the local never becomes a candidate).
  const promoted: Promoted[] = [];
  const kindOf = (home: number): CandidateKind | undefined => {
    const t = fn.locals[home]?.type;
    if (t === undefined) return undefined;
    if (t.kind === "struct") return "struct";
    if (t.kind === "enum") return "enum";
    return undefined;
  };
  for (const [home, pairs] of pairsByHome) {
    const kind = kindOf(home);
    if (kind === undefined) continue;
    let layouts: FieldLayout[] | undefined;
    let enumLayout: ReturnType<typeof checkEnum> | undefined;
    if (kind === "struct") layouts = checkFields(fn, home, pairs);
    else enumLayout = checkEnum(fn, home, pairs);
    if (layouts === undefined && enumLayout === undefined) continue;
    const kinds = new Map<AllocInstr, PairKind>();
    for (const pair of pairs) kinds.set(pair.alloc, pair.kind);
    promoted.push({
      home,
      kind,
      layouts: layouts ?? [],
      enumLayout,
      slots: undefined,
      writes: new Set(pairs.map((p) => p.write)),
      allocs: new Set(pairs.map((p) => p.alloc)),
      kinds,
      bareDeclares: new Set(),
      nullSeeds: new Set(),
      readTemps: new Set(),
      merge: undefined,
    });
  }
  for (const [home, merge] of mergesByHome) {
    const kind = kindOf(home);
    if (kind === undefined) continue;
    // The merge candidate's static facts: the union/field layout against the
    // arms' allocations (virtual pairs: the arms write the carrier; the
    // binding — whose mirror deletes — rides as the merge's own write).
    const pairs: Pair[] = merge.allocs.map((alloc) => ({ home, write: merge.binding, kind: merge.bindingKind, alloc }));
    let layouts: FieldLayout[] | undefined;
    let enumLayout: ReturnType<typeof checkEnum> | undefined;
    if (kind === "struct") layouts = checkFields(fn, home, pairs);
    else enumLayout = checkEnum(fn, home, pairs);
    if (layouts === undefined && enumLayout === undefined) continue;
    const kinds = new Map<AllocInstr, PairKind>();
    for (const pair of pairs) kinds.set(pair.alloc, pair.kind);
    promoted.push({
      home,
      kind,
      layouts: layouts ?? [],
      enumLayout,
      slots: undefined,
      writes: new Set([merge.binding]),
      allocs: new Set(merge.allocs),
      kinds,
      bareDeclares: new Set(),
      nullSeeds: new Set(),
      readTemps: new Set(),
      merge,
    });
  }
  if (promoted.length === 0) return;
  // 3. The mention walk — ONE pass over the function's instructions with the
  //    candidates indexed by local index (an inlined many-construction
  //    caller can carry thousands of candidates in one body; per-candidate
  //    list walks would be candidates-times-size). A candidate that survived
  //    qualification may still carry a stray role (a whole-struct read
  //    feeding `let q = p`, a receiver borrow), which the pairing collection
  //    never saw. Every mention must be the pairing write or allocation
  //    itself (by identity), a bare deferred declaration, a merge binding,
  //    a direct field-access base, a plain read temp, or the mut receiver's
  //    borrow read — and a read temp qualifies only when its OWN every
  //    mention is a base role, so this walk collects the temp sets and the
  //    next one judges them.
  const ok = new Set(promoted.map((p) => p.home));
  const promotedByHome = new Map(promoted.map((p) => [p.home, p]));
  const readsByHome = new Map<number, Set<number>>();
  const borrowsByHome = new Map<number, Set<number>>();
  const tempWriteCount = new Map<number, number>();
  // The moves (the whole-value re-bind under the share law's field-write
  // fact, and the carrier hand-off chains): a read temp whose one mention
  // is the binding of another local — collected here, judged in 3b.
  const moves: { temp: number; home: number; binding: IrInstr; target: number }[] = [];
  const moveTempsSeen = new Set<number>();
  // The carrier hand-off chains. The OIR window's legalize writes a loop
  // head's block-argument rows back through write-once store chains
  // (`storeLocal t <- binding; storeLocal carrier <- t`), so a loop-carried
  // carrier's entry value reaches it through a temp the lowerer never
  // emitted — and clause 2, which reads the binding's mentions, sees a
  // whole-value copy where the hand-unrolled body had the pairing alone.
  // The move law reads through the chain: when the head store's source is
  // a qualified struct candidate, the temp is write-once with exactly one
  // further mention, and that mention binds a target whose own shape
  // qualifies (the same clauses the temp move in 3b applies — heap struct,
  // not a param, the same struct def, never a merge carrier), the chain
  // registers as a move. The mirror expands the binding into per-slot
  // copies from the source's slots and deletes the head store; the temp
  // ends untracked. Struct candidates only, like every move: an enum's
  // whole-value copy would carry the inactive variants' unwritten slots.
  // A chain the target side cannot qualify leaves nothing registered and
  // the mention walk refuses exactly as it did before this walk existed.
  // The phantom null seeds, collected before the chain walk reads them:
  // the early-return carrier's dead-path initialization (`const home <- 0`
  // after its bare declare) is a KNOWN write of the promoted enum carrier,
  // not a surviving read.
  for (const p of promoted) {
    if (p.kind !== "enum") continue;
    for (const list of lists) {
      for (const instr of list) {
        if (instr.k === "const" && instr.dst === p.home && instr.value === 0) p.nullSeeds.add(instr);
      }
    }
  }
  // The re-bind share law's fact (the field-write census): the whole-value
  // re-bind between user locals (`let q = p` / `q = p`, an inlined call's
  // parameter binding included — the inliner spells both the same way) is
  // a reference SHARE, and two slot homes cannot share. The dissolution is
  // still exact when NEITHER endpoint ever takes a field write — copy and
  // share are then indistinguishable through every read, and the escapes
  // refuse on their own — so the move may dissolve exactly then; the moment
  // either endpoint writes a field anywhere in the function, the write's
  // visibility through the other name is the reference law itself and the
  // endpoints refuse into the heap path (the handle is what shares). The
  // census: every storeField's base local names the object written through,
  // and every loadLocal (plain or borrow) names what its source named — the
  // worklist walks that chain backwards, so a write through any temp of a
  // local dirties the local. Position-free by design: a write BEFORE the
  // re-bind is the source building its own value (harmless), but refusing
  // it costs only the heap path, never correctness, and the position-aware
  // version would buy nothing the corpus's writes-after-shares don't
  // already spend.
  const writeThroughNames = new Set<number>();
  const loadSrcsByDst = new Map<number, Set<number>>();
  for (const list of lists) {
    for (const instr of list) {
      if (instr.k === "storeField") {
        writeThroughNames.add(instr.local);
      } else if (instr.k === "loadLocal") {
        const srcs = loadSrcsByDst.get(instr.dst);
        if (srcs === undefined) loadSrcsByDst.set(instr.dst, new Set([instr.src]));
        else srcs.add(instr.src);
      }
    }
  }
  const dirtyNames = new Set<number>();
  {
    const worklist = [...writeThroughNames];
    while (worklist.length > 0) {
      const node = worklist.pop()!;
      if (dirtyNames.has(node)) continue;
      dirtyNames.add(node);
      const srcs = loadSrcsByDst.get(node);
      if (srcs !== undefined) for (const s of srcs) worklist.push(s);
    }
  }
  // Every plain read temp per local (the lowerer's field-access bases), so
  // an endpoint's dirtiness reads without depending on the mention walk's
  // candidate-only sets — a move-driven target has no judged temps yet.
  const plainTempsBySrc = new Map<number, Set<number>>();
  for (const list of lists) {
    for (const instr of list) {
      if (instr.k === "loadLocal" && instr.borrow !== true) {
        const temps = plainTempsBySrc.get(instr.src);
        if (temps === undefined) plainTempsBySrc.set(instr.src, new Set([instr.dst]));
        else temps.add(instr.dst);
      }
    }
  }
  const moveEndpointDirty = (home: number): boolean => {
    if (dirtyNames.has(home)) return true;
    const temps = plainTempsBySrc.get(home);
    if (temps !== undefined) {
      for (const t of temps) {
        if (dirtyNames.has(t)) return true;
      }
    }
    return false;
  };
  const chainHeadStores = new Set<IrInstr>();
  const chainMoveTemps = new Set<number>();
  // The head stores whose source is a promoted candidate, per source: the
  // early-return carrier's survival check reads it (the carrier's other
  // arm's store is a KNOWN mention — a consuming move on an exclusive
  // path — not a surviving read).
  const headStoresBySource = new Map<number, IrInstr[]>();
  for (const list of lists) {
    for (const instr of list) {
      if (instr.k !== "storeLocal") continue;
      const all = headStoresBySource.get(instr.src);
      if (all === undefined) headStoresBySource.set(instr.src, [instr]);
      else all.push(instr);
    }
  }
  if (promoted.length > 0) {
    // One indexed walk over the mentions: per local, how often it is
    // mentioned at all, and the one binding that reads it as a plain
    // whole-value source (a storeLocal/declareLocal source is rc-insert's
    // move spelling; anything else leaves the map empty).
    const mentionCount = new Map<number, number>();
    const mentionInstrs = new Map<number, IrInstr[]>();
    const bindingAsSource = new Map<number, { instr: IrInstr; target: number }>();
    for (const list of lists) {
      for (const instr of list) {
        // A bare declareLocal homes a slot and mentions no value, so it is
        // not a mention here (the hand-off temps arrive bare-declared).
        if (instr.k === "declareLocal" && instr.init === undefined) continue;
        for (const local of mentionedLocals(instr)) {
          mentionCount.set(local, (mentionCount.get(local) ?? 0) + 1);
          {
            const all = mentionInstrs.get(local);
            if (all === undefined) mentionInstrs.set(local, [instr]);
            else all.push(instr);
          }
          if (instr.k === "storeLocal" && instr.src === local) {
            bindingAsSource.set(local, { instr, target: instr.dst });
          } else if (instr.k === "declareLocal" && instr.init === local) {
            bindingAsSource.set(local, { instr, target: instr.local });
          }
        }
      }
    }
    for (const list of lists) {
      for (const head of list) {
        if (head.k !== "storeLocal") continue;
        const source = promotedByHome.get(head.src);
        if (source === undefined || source.kind !== "struct" || source.merge !== undefined) continue;
        const temp = head.dst;
        if (temp === head.src) continue;
        if ((writeCounts.get(temp) ?? 0) !== 1) continue; // write-once hand-off only
        if ((mentionCount.get(temp) ?? 0) !== 2) continue; // the head + one binding
        // The source dies at the head: every mention of the source is its
        // own homing declare or the head store itself. A surviving source
        // (the two-argument call that reads the receiver again after the
        // hand-off) keeps a later slot read that a consumed binding would
        // strand — and when the budget's live gate refuses the move, the
        // head store keeps rc-insert's consuming move spelling while the
        // judge's walk already excused it, so the verifier reads the later
        // slot load as use-after-move (E9000). The homing declare rides
        // before the head on every path, so both live paths are sound:
        // deleted, nothing reads the source again; kept, the consuming
        // store pairs with a dead source exactly as the temp move's own
        // refusal always has.
        {
          const srcMentions = mentionInstrs.get(head.src);
          let survives = false;
          if (srcMentions !== undefined) {
            for (const m of srcMentions) {
              if (m === head) continue;
              if (m.k === "declareLocal" && m.local === head.src) continue;
              survives = true;
              break;
            }
          }
          if (survives) continue;
        }
        const chained = bindingAsSource.get(temp);
        if (chained === undefined || chained.instr === head) continue;
        const target = chained.target;
        if (target === head.src) continue;
        const tl = fn.locals[target];
        const sl = fn.locals[head.src];
        if (
          tl === undefined || tl.heap !== true || tl.isParam || tl.type.kind !== "struct" ||
          sl === undefined || sl.type.kind !== "struct" ||
          (sl.type as StructType).def.typeId !== (tl.type as StructType).def.typeId
        ) {
          continue;
        }
        const existing = promotedByHome.get(target);
        if (existing !== undefined) {
          // A carrier that already qualified on its own pairings (the
          // loop-carried churn: the per-iteration store pairs inside the
          // body): the binding joins its writes, so the mention walk reads
          // it as the move it is and the mirror expands it into the
          // per-slot copies.
          if (existing.kind !== "struct" || existing.merge !== undefined) continue;
          existing.writes.add(chained.instr);
        } else {
          const movePromoted: Promoted = {
            home: target,
            kind: "struct",
            layouts: source.layouts,
            enumLayout: undefined,
            slots: undefined,
            writes: new Set([chained.instr]),
            allocs: new Set(),
            kinds: new Map(),
            bareDeclares: new Set(),
            nullSeeds: new Set(),
            readTemps: new Set(),
            merge: undefined,
          };
          promoted.push(movePromoted);
          promotedByHome.set(target, movePromoted);
          ok.add(target);
        }
        moves.push({ temp, home: head.src, binding: chained.instr, target });
        chainHeadStores.add(head);
        chainMoveTemps.add(temp);
      }
    }
  }
  const judgeMentions = (): void => {
    tempWriteCount.clear();
    for (const list of lists) {
      for (const instr of list) {
        // Every plain loadLocal destination, with its write count. A read temp
        // is only the lowerer's write-once field-access base when exactly one
        // such write exists: an if-expression's result slot is written once
        // per arm (`loadLocal 6 <- armValue` down the nested match arms), and
        // reading a candidate into a MULTI-WRITE carrier is a whole-value move
        // the slot shape cannot express — every candidate claiming such a slot
        // refuses.
        if (instr.k === "loadLocal" && instr.borrow !== true) {
          tempWriteCount.set(instr.dst, (tempWriteCount.get(instr.dst) ?? 0) + 1);
        }
        for (const local of mentionedLocals(instr)) {
          const p = promotedByHome.get(local);
          if (p === undefined) continue;
          const home = local;
          if (p.allocs.has(instr as AllocInstr)) continue;
          if (p.writes.has(instr)) continue;
          // A deferred declaration (`let mut p;` — a bare declareLocal with
          // no init) moves no value, but it HOMES the binding in rc-insert's
          // frame walk, so the rewrite mirrors it position-for-position with
          // bare slot declarations (collected here, replaced in step 4).
          if (instr.k === "declareLocal" && instr.local === home && instr.init === undefined) {
            p.bareDeclares.add(instr);
            continue;
          }
          // The phantom null seed (enum candidates): the early-return
          // carrier's dead-path initialization the inliner spells before
          // its spliced region — `const home <- 0`, a null box word the
          // promoted shape has no slot for. Every dynamic path overwrites
          // the carrier before any read (a read of the null box would trap
          // the original spelling), so the rewrite deletes the write; the
          // tag/payload slots' definedness rides the pairings' own
          // null-seed law, never this instruction.
          if (p.kind === "enum" && instr.k === "const" && instr.dst === home && instr.value === 0) {
            p.nullSeeds.add(instr);
            continue;
          }
          // The mut receiver's borrow read (the field-read receiver):
          // a plain borrow loadLocal whose destination must prove itself the
          // one borrowed field-read base of one mut call below.
          if (instr.k === "loadLocal" && instr.src === home && instr.borrow === true) {
            const temps = borrowsByHome.get(home) ?? new Set<number>();
            temps.add(instr.dst);
            borrowsByHome.set(home, temps);
            continue;
          }
          // The lowerer's read temp: a plain (non-borrow) loadLocal whose
          // destination must prove itself a write-once base-only temp below.
          if (instr.k === "loadLocal" && instr.src === home && instr.borrow !== true) {
            const temps = readsByHome.get(home) ?? new Set<number>();
            temps.add(instr.dst);
            readsByHome.set(home, temps);
            continue;
          }
          // The carrier hand-off's head store (`storeLocal t <- home`): the
          // chain registered as a move before this walk, so the mention is
          // the move's source side — the mirror deletes the store and the
          // binding's expansion copies the slots. An unregistered store
          // reaches the field-access judgment below and refuses as before.
          if (chainHeadStores.has(instr)) continue;
          if (mentionIsFieldAccess(instr, home, p.kind)) continue;
          ok.delete(home);
        }
      }
    }
  };
  judgeMentions();
  // 3b. Each read temp must mention ONLY base roles (and its own single
  //     write) — one more indexed walk. A temp may be claimed by several
  //     candidates (the same expression slot read into different arms), and
  //     a bad mention refuses every one of them. An enum candidate's
  //     dispatch plumbing may copy its scrutinee temp through write-once
  //     temps before the bases — each copy target joins the claimants with
  //     the same home (the copy deletes in the mirror). A temp whose single
  //     mention binds ANOTHER local is the whole-value move: the target
  //     joins as a move-driven candidate when its own shape qualifies.
  const judgeTemps = (): number => {
    let registered = 0;
    const tempClaimants = new Map<number, Set<number>>();
    for (const [home, temps] of readsByHome) {
      for (const temp of temps) {
        const claimants = tempClaimants.get(temp) ?? new Set<number>();
        claimants.add(home);
        tempClaimants.set(temp, claimants);
      }
    }
    for (const list of lists) {
      for (const instr of list) {
        for (const local of mentionedLocals(instr)) {
          if (instr.k === "loadLocal" && instr.borrow !== true && instr.dst === local) {
            continue; // the temp's single write; its count was checked below
          }
          const claimants = tempClaimants.get(local);
          if (claimants === undefined) continue;
          const writeCount = tempWriteCount.get(local) ?? 0;
          const claimantKinds = [...claimants].map((h) => promotedByHome.get(h)!.kind);
          // The enum dispatch's copy chain: the scrutinee temp copied once
          // into another write-once temp that carries the bases. (Checked
          // before the move: a chained enum temp is not a whole-value move —
          // the target is the dispatch's own view of the same value.)
          if (
            writeCount === 1 &&
            instr.k === "declareLocal" &&
            claimantKinds.length > 0 && claimantKinds.every((k) => k === "enum")
          ) {
            const chainTarget = instr.local;
            if ((writeCounts.get(chainTarget) ?? 0) === 1 && !tempClaimants.has(chainTarget)) {
              tempClaimants.set(chainTarget, new Set(claimants));
              // The chain target's write rides its declareLocal, which the
              // plain loadLocal counter never sees — seed it so the vetting
              // below reads one write.
              tempWriteCount.set(chainTarget, 1);
              for (const home of claimants) {
                const temps = readsByHome.get(home) ?? new Set<number>();
                temps.add(chainTarget);
                readsByHome.set(home, temps);
              }
              continue;
            }
          }
          // The whole-value re-bind (`let q = p` / `q = p`; the inlined
          // call's parameter binding spelled the same way): a write-once
          // read temp whose only other mention binds another local. A plain
          // struct is a mutable reference type, so this is a SHARE, not a
          // move — the slot shape has one home per candidate and no handle
          // for the second name, so the dissolution rides the field-write
          // census: when neither endpoint ever writes a field, copy and
          // share are indistinguishable through every read and the move
          // dissolves exactly as before; when either endpoint writes a
          // field anywhere, that write's visibility through the other name
          // is the law itself, the move refuses, and the heap handle —
          // rc-insert's dup-or-last-use-move copy — carries the share (the
          // literal-vs-call divergence the differential wave caught was
          // exactly this shape with the write present). An enum's re-bind
          // refuses either way (the inactive variants' unwritten slots are
          // not the share's question): the claimant kinds gate below keeps
          // it that way.
          if (
            writeCount === 1 &&
            claimantKinds.length > 0 && claimantKinds.every((k) => k === "struct") &&
            ((instr.k === "declareLocal" && instr.init === local) || (instr.k === "storeLocal" && instr.src === local))
          ) {
            if (!moveTempsSeen.has(local)) {
              moveTempsSeen.add(local);
              const target = instr.k === "declareLocal" ? instr.local : instr.dst;
              const source = [...claimants][0]!;
              const sourcePromoted = promotedByHome.get(source)!;
              if (moveEndpointDirty(source) || (!promotedByHome.has(target) && moveEndpointDirty(target))) {
                // The share must stay a share: either endpoint writes a
                // field somewhere, so independent slot homes would hide a
                // write through one name from the other. Refuse the
                // claimants — the source keeps its heap handle.
                for (const home of claimants) { ok.delete(home); }
              } else {
                moves.push({ temp: local, home: source, binding: instr, target });
                // The target must not have stray writes of its own: either it
                // already qualified (its writes are pairings) or it becomes a
                // move-only candidate judged on its own mentions below.
                if (!promotedByHome.has(target)) {
                  const t = fn.locals[target];
                  const s = fn.locals[source];
                  if (
                    t !== undefined && t.heap === true && !t.isParam && t.type.kind === "struct" &&
                    s !== undefined && s.type.kind === "struct" &&
                    (s.type as StructType).def.typeId === (t.type as StructType).def.typeId
                  ) {
                    const movePromoted: Promoted = {
                      home: target,
                      kind: "struct",
                      layouts: sourcePromoted.layouts,
                      enumLayout: undefined,
                      slots: undefined,
                      writes: new Set([instr]),
                      allocs: new Set(),
                      kinds: new Map(),
                      bareDeclares: new Set(),
                      nullSeeds: new Set(),
                      readTemps: new Set(),
                      merge: undefined,
                    };
                    promoted.push(movePromoted);
                    promotedByHome.set(target, movePromoted);
                    ok.add(target);
                    registered += 1;
                  } else {
                    // The target cannot dissolve: the source's value would
                    // have to become a real reference again. Refuse.
                    for (const home of claimants) { ok.delete(home); }
                  }
                }
              }
            }
            continue;
          }
          if ((tempWriteCount.get(local) ?? 0) !== 1) {
            // A multi-write carrier: every candidate that claimed it refuses.
            for (const home of claimants) { ok.delete(home); }
            continue;
          }
          if (isBaseRole(instr, local, promotedByHome.get([...claimants][0]!)!.kind)) continue;
          for (const home of claimants) { ok.delete(home); }
        }
      }
    }
    return registered;
  };
  // The fixpoint: each newly registered move candidate's own mentions need
  // judging (its read temps, its bare declares). Bounded — every local
  // registers at most once.
  for (;;) {
    const before = promoted.length;
    judgeTemps();
    if (promoted.length === before) break;
    judgeMentions();
  }
  // The borrow temps (the field-read receiver): each must see
  // exactly one borrowed field read whose value feeds exactly one
  // borrowRecv call's receiver — the mut method's shape; anything else
  // refuses the claimant.
  const borrowBaseOf = new Map<number, number>();
  const borrowClaims = new Map<number, Set<number>>();
  for (const [home, temps] of borrowsByHome) {
    for (const temp of temps) {
      const claims = borrowClaims.get(temp) ?? new Set<number>();
      claims.add(home);
      borrowClaims.set(temp, claims);
    }
  }
  for (const list of lists) {
    for (const instr of list) {
      for (const local of mentionedLocals(instr)) {
        const claims = borrowClaims.get(local);
        if (claims === undefined) continue;
        if (instr.k === "loadLocal" && instr.borrow === true && instr.dst === local) continue;
        if (instr.k === "loadField" && instr.local === local && instr.borrowed === true) {
          if (!borrowBaseOf.has(local)) borrowBaseOf.set(local, instr.dst);
          continue;
        }
        for (const home of claims) { ok.delete(home); }
      }
    }
  }
  // The borrowed field read's value: exactly one mut call's receiver. The
  // value temp's claimants are the homes whose borrow temp produced it.
  const borrowValueClaims = new Map<number, Set<number>>();
  for (const [temp, dst] of borrowBaseOf) {
    const claims = borrowValueClaims.get(dst) ?? new Set<number>();
    for (const home of borrowClaims.get(temp) ?? []) claims.add(home);
    borrowValueClaims.set(dst, claims);
  }
  for (const list of lists) {
    for (const instr of list) {
      for (const local of mentionedLocals(instr)) {
        const claims = borrowValueClaims.get(local);
        if (claims === undefined) continue;
        if (instr.k === "loadField" && instr.dst === local) continue; // the read itself
        const good = instr.k === "call" && instr.args[0] === local && instr.borrowRecv === true;
        if (good) continue;
        for (const home of claims) { ok.delete(home); }
      }
    }
  }
  for (const p of promoted) {
    if (ok.has(p.home)) {
      p.readTemps = readsByHome.get(p.home) ?? new Set();
      const borrows = borrowsByHome.get(p.home);
      if (borrows !== undefined) for (const b of borrows) p.readTemps.add(b);
    }
  }
  // The move endpoints rise and fall together, and the vetting above runs
  // after the fixpoint that joined them, so the refusals cascade here: a
  // refused home cannot feed a live target's slots (the binding would read
  // slots that do not exist — `c.peek()` inlines onto an arg temp that
  // move-promoted while a real `c.bump()` mut call refused c), and a
  // refused target leaves its move-driven candidate with no writes of its
  // own. Each new refusal can kill another move's home, so this runs to a
  // fixpoint before the survivors earn their slots.
  for (;;) {
    let changed = false;
    for (const move of moves) {
      if (ok.has(move.home) && !ok.has(move.target)) {
        ok.delete(move.home);
        changed = true;
      }
      if (!ok.has(move.home) && ok.has(move.target)) {
        ok.delete(move.target);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const qualified = promoted.filter((p) => ok.has(p.home));
  // The declared-locals ceiling, enforced at the survivors' commit point:
  // every promoted candidate's expansion is known here (its field slots,
  // and for an enum each allocation's tag temp plus at most one seed temp
  // per slot key), so the admission walks the qualified candidates in
  // qualification order and refuses the ones whose expansion would push
  // the function's declared-local count past the ceiling. A refused
  // candidate stays heap — the byte-identical shape every other refusal
  // above leaves — and the walk keeps admitting smaller later candidates,
  // so the ceiling costs the narrowest promotions last, never a compile
  // failure. The counts are the emitter's own metric (the inliner's
  // `declaredLocalSlots`): non-param locals, one slot per group member.
  const slotsNow = declaredLocalSlots(fn);
  let slotsRoom = INLINE_LOCALS_CEILING - slotsNow;
  const liveHomes = new Set<number>();
  if (slotsRoom > 0) {
    for (const p of qualified) {
      const cost =
        p.kind === "struct"
          ? p.layouts.length
          : (1 + p.enumLayout!.slotKeys.size) * (p.allocs.size + 1);
      if (cost > slotsRoom) continue;
      slotsRoom -= cost;
      liveHomes.add(p.home);
    }
  }
  // The budget refusals join the move cascade above: a move whose home or
  // target the ceiling refused loses its surviving partner too (the move's
  // rewrite reads the source's slots to fill the target's — one side live
  // and the other heap would read slots that do not exist). The same
  // fixpoint, over the budgeted set; the survivors rebuild in
  // qualification order.
  for (;;) {
    let changed = false;
    for (const move of moves) {
      if (liveHomes.has(move.home) !== liveHomes.has(move.target)) {
        if (liveHomes.delete(move.home)) changed = true;
        if (liveHomes.delete(move.target)) changed = true;
      }
    }
    if (!changed) break;
  }
  const live = qualified.filter((p) => liveHomes.has(p.home));
  if (live.length === 0) return;
  // The survivors earn their frame slots now — refused candidates leave the
  // function byte-identical to what the lowerer produced.
  for (const p of live) {
    p.slots = p.kind === "struct" ? buildSlots(fn, p.layouts) : buildEnumSlots(fn, p.enumLayout!);
  }
  // 4. Rewrite. The live enum candidates' phantom null seeds delete first
  //    (the dead-path initializations the slot shape has no word for —
  //    every dynamic path overwrites the carrier before any read).
  for (const p of live) {
    if (p.nullSeeds.size === 0) continue;
    for (const list of lists) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (p.nullSeeds.has(list[i]!)) list.splice(i, 1);
      }
    }
  }
  // 4b. Then the constructor pairings: one forward walk per list,
  //    each paired allocation spliced into its per-field initializations
  //    (the binding instruction goes with it — the two are adjacent; a
  //    merge arm carries no adjacent binding and expands alone). The field
  //    sources were all evaluated before the allocation, so replacing the
  //    adjacent pair preserves evaluation order exactly.
  const allocToPromoted = new Map<AllocInstr, Promoted>();
  for (const p of live) {
    for (const alloc of p.allocs) allocToPromoted.set(alloc, p);
  }
  const newSlotLocal = (name: string, wasm: WasmVal): number => {
    const index = fn.locals.length;
    fn.locals.push({
      index,
      name,
      type: { kind: "prim", name: wasm === "i64" ? "i64" : wasm === "f64" ? "f64" : wasm === "f32" ? "f32" : "i32", wasm, heap: false },
      wasm,
      heap: false,
      isParam: false,
      isTemp: true,
    });
    return index;
  };
  for (const list of lists) {
    for (let i = 0; i < list.length; ) {
      const instr = list[i]!;
      if (instr.k !== "allocStruct" && instr.k !== "allocEnum") {
        i += 1;
        continue;
      }
      const p = allocToPromoted.get(instr);
      if (p === undefined) {
        i += 1;
        continue;
      }
      const kind = p.kinds.get(instr)!;
      const slots = p.slots!;
      const next = list[i + 1];
      const paired = next !== undefined && p.writes.has(next);
      let inits: IrInstr[] = [];
      if (instr.k === "allocStruct") {
        for (const field of instr.fields) {
          const slot = slots.get(field.offset);
          if (slot === undefined) {
            throw new Error(`escape-promotion: no slot for field offset ${field.offset} of local ${p.home} in ${fn.name}`);
          }
          inits.push(
            kind === "declare"
              ? { k: "declareLocal", local: slot, init: field.src }
              : { k: "storeLocal", dst: slot, src: field.src, wasm: field.wasm },
          );
        }
      } else {
        const tagSlot = slots.get(-1)!;
        const tagTmp = newSlotLocal("$esc.tagv", "i32");
        inits.push({ k: "const", dst: tagTmp, wasm: "i32", value: instr.variantTag });
        inits.push(kind === "declare" ? { k: "declareLocal", local: tagSlot, init: tagTmp } : { k: "storeLocal", dst: tagSlot, src: tagTmp, wasm: "i32" });
        const def = p.enumLayout!.def;
        const variant = def.variants[instr.variantTag]!;
        // The null seeds (the partial-variant law): every heap payload slot
        // this construction does not write takes a null init at the homing
        // position, so the wider variants' guarded reads balance on every
        // path. A merge arm skips them — the carrier's bare declare already
        // seeded the whole slot set before both arms ran.
        if (paired) {
          const written = new Set(
            instr.payloads.map((payload, pi) => enumKey(payload.offset, variant.slots[pi]!.heap, payload.wasm)),
          );
          for (const [key, slotLayout] of p.enumLayout!.slotKeys) {
            if (slotLayout.heap !== true || written.has(key)) continue;
            const seedSlot = slots.get(key);
            if (seedSlot === undefined) continue;
            const zero = newSlotLocal("$esc.seed", "i32");
            inits.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
            inits.push({ k: "declareLocal", local: seedSlot, init: zero });
          }
        }
        for (let pi = 0; pi < instr.payloads.length; pi++) {
          const payload = instr.payloads[pi]!;
          const slotLayout = variant.slots[pi]!;
          const key = enumKey(payload.offset, slotLayout.heap, payload.wasm);
          const slot = slots.get(key);
          if (slot === undefined) {
            throw new Error(`escape-promotion: no slot for payload key ${key} of local ${p.home} in ${fn.name}`);
          }
          inits.push(
            kind === "declare"
              ? { k: "declareLocal", local: slot, init: payload.src }
              : { k: "storeLocal", dst: slot, src: payload.src, wasm: payload.wasm },
          );
        }
      }
      if (paired) {
        list.splice(i, 2, ...inits);
        i += inits.length;
      } else {
        // A merge arm: the allocation stands alone (the binding is the
        // merge's own, deleted by the mention walk).
        list.splice(i, 1, ...inits);
        i += inits.length;
      }
    }
  }
  // Then every field access: the base reads and writes move to the field
  // slots at the same offsets, keyed by the base they rode — the promoted
  // local itself or one of its proven read temps. The read temps'
  // `loadLocal` instructions delete (their bases read the slots). The
  // moves' bindings expand into per-slot copies at the same positions.
  const slotOf = new Map<number, FieldSlots>();
  for (const p of live) {
    const slots = p.slots!;
    slotOf.set(p.home, slots);
    for (const temp of p.readTemps) {
      slotOf.set(temp, slots);
    }
  }
  const liveTempHomes = new Map<number, number>();
  const liveMoveTemps = new Map<number, { home: number; target: number }>();
  // The chain-head temps whose head store deletes: gated on the budgeted
  // live set (both endpoints — the budget fixpoint keeps them in lockstep),
  // not merely on ok — a move the ceiling refused keeps its heap-path
  // spelling byte-identical, head store and binding both.
  const liveChainTemps = new Set<number>();
  for (const move of moves) {
    if (ok.has(move.home) && liveHomes.has(move.home) && liveHomes.has(move.target)) {
      liveMoveTemps.set(move.temp, { home: move.home, target: move.target });
      if (chainMoveTemps.has(move.temp)) liveChainTemps.add(move.temp);
    }
  }
  for (const p of live) {
    for (const temp of p.readTemps) liveTempHomes.set(temp, p.home);
  }
  const rewriteMentions = (list: IrInstr[]): void => {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr.k === "declareLocal" && instr.init === undefined && liveChainTemps.has(instr.local)) {
        // The hand-off temp's own bare declare: the chain's head store and
        // binding both rewrite away, so the homing declare deletes with
        // them (the temp is untracked — its locals entry keeps, valueless).
        list.splice(i, 1);
        i -= 1;
        continue;
      }
      if (instr.k === "declareLocal" && instr.init === undefined && slotOf.has(instr.local)) {
        // The binding's bare deferred declaration: mirror it with bare slot
        // declarations at the same position, so rc-insert homes the slots in
        // exactly the frame the binding was (the positional mirror). An
        // enum candidate's heap payload slots take the null seed here: a
        // variant written later leaves the others unwritten, and the
        // guarded reads of those words must balance on every path
        // (rho_drop's null-safety makes a dropped seed exact).
        const home = instr.local;
        const p = promotedByHome.get(home);
        const slots = slotOf.get(home)!;
        const bare: IrInstr[] = [];
        const seeded = new Set<number>();
        if (p !== undefined && p.kind === "enum") {
          for (const [key, slotLayout] of p.enumLayout!.slotKeys) {
            if (slotLayout.heap !== true) continue;
            const slot = slots.get(key);
            if (slot === undefined) continue;
            const zero = newSlotLocal("$esc.seed", "i32");
            bare.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
            bare.push({ k: "declareLocal", local: slot, init: zero });
            seeded.add(slot);
          }
        }
        for (const slot of slots.values()) {
          if (seeded.has(slot)) continue;
          bare.push({ k: "declareLocal", local: slot });
        }
        list.splice(i, 1, ...bare);
        i += bare.length - 1;
        continue;
      }
      if (instr.k === "declareLocal" && instr.init === undefined && mergesLive.has(instr.local)) {
        // The merge carrier's bare declare: the homing position — bare slot
        // declarations at the same position (the positional mirror: the
        // binding's frame begins here, the arms write inside it). An enum
        // carrier seeds its heap payload slots null first: an arm writing
        // the narrow variant leaves the wider arms' words unwritten, and
        // the post-merge guarded reads must balance on both paths.
        const p = promotedByHome.get(mergesLive.get(instr.local)!)!;
        const slots = p.slots!;
        const bare: IrInstr[] = [];
        const seeded = new Set<number>();
        if (p.kind === "enum") {
          for (const [key, slotLayout] of p.enumLayout!.slotKeys) {
            if (slotLayout.heap !== true) continue;
            const slot = slots.get(key);
            if (slot === undefined) continue;
            const zero = newSlotLocal("$esc.seed", "i32");
            bare.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
            bare.push({ k: "declareLocal", local: slot, init: zero });
            seeded.add(slot);
          }
        }
        for (const slot of slots.values()) {
          if (seeded.has(slot)) continue;
          bare.push({ k: "declareLocal", local: slot });
        }
        list.splice(i, 1, ...bare);
        i += bare.length - 1;
        continue;
      }
      if (instr.k === "declareLocal" && instr.init !== undefined && mergesLive.has(instr.init)) {
        // The merge's own binding: the slots were homed at the carrier's
        // bare declare and written by the arms' expanded stores, so the
        // binding deletes (its value, the carrier, does not exist).
        list.splice(i, 1);
        i -= 1;
        continue;
      }
      if (instr.k === "storeLocal" && mergesLive.has(instr.src)) {
        // The merge's store spelling of the same binding.
        list.splice(i, 1);
        i -= 1;
        continue;
      }
      if (instr.k === "declareLocal" && instr.init !== undefined && liveMoveTemps.has(instr.init)) {
        // The whole-value move's declare binding: per-slot plain loads from
        // the source's slots. The spelling is deliberate — `declareLocal
        // init` and `storeLocal` are MOVES in rc-insert's ledger (they
        // consume the source unconditionally), so a binding whose source
        // survives it (`a == b` then `a != c`: the first =='s arg copy
        // would consume a's slot) breaks the balance. A plain `loadLocal`
        // is rc-insert's copy discipline itself: its own case dups a
        // surviving slot, moves a last-use one, and homes the destination
        // exactly where this binding homes the target.
        const move = liveMoveTemps.get(instr.init)!;
        const from = slotOf.get(move.home)!;
        const to = slotOf.get(move.target)!;
        if (to === undefined) throw new Error(`escape-promotion: move target ${move.target} has no slots in ${fn.name}`);
        const copies: IrInstr[] = [];
        for (const [key, fromSlot] of from) {
          const toSlot = to.get(key);
          if (toSlot === undefined) continue;
          copies.push({ k: "loadLocal", dst: toSlot, src: fromSlot, wasm: fn.locals[fromSlot]!.wasm as WasmVal });
        }
        list.splice(i, 1, ...copies);
        i += copies.length - 1;
        continue;
      }
      if (instr.k === "storeLocal" && liveChainTemps.has(instr.dst)) {
        // The carrier hand-off's head store: the temp's value reached the
        // target's slots through the binding's expansion (the move case
        // below reads the source's slots), so the chain deletes and the
        // temp ends untracked — the same fate as a dispatch copy temp.
        list.splice(i, 1);
        i -= 1;
        continue;
      }
      if (instr.k === "storeLocal" && liveMoveTemps.has(instr.src)) {
        // The store spelling of the same binding: per-slot plain loads, for
        // the same move-vs-copy reason.
        const move = liveMoveTemps.get(instr.src)!;
        const from = slotOf.get(move.home)!;
        const to = slotOf.get(move.target)!;
        if (to === undefined) throw new Error(`escape-promotion: move target ${move.target} has no slots in ${fn.name}`);
        const copies: IrInstr[] = [];
        for (const [key, fromSlot] of from) {
          const toSlot = to.get(key);
          if (toSlot === undefined) continue;
          copies.push({ k: "loadLocal", dst: toSlot, src: fromSlot, wasm: fn.locals[fromSlot]!.wasm as WasmVal });
        }
        list.splice(i, 1, ...copies);
        i += copies.length - 1;
        continue;
      }
      if (instr.k === "loadField" && slotOf.has(instr.local)) {
        const slot = slotOf.get(instr.local)!.get(instr.offset);
        if (slot === undefined) {
          throw new Error(`escape-promotion: no slot for read offset ${instr.offset} of local ${instr.local} in ${fn.name}`);
        }
        list[i] = instr.borrowed === true
          ? { k: "loadLocal", dst: instr.dst, src: slot, wasm: instr.wasm, borrow: true }
          : { k: "loadLocal", dst: instr.dst, src: slot, wasm: instr.wasm };
      } else if (instr.k === "storeField" && slotOf.has(instr.local)) {
        const slot = slotOf.get(instr.local)!.get(instr.offset);
        if (slot === undefined) {
          throw new Error(`escape-promotion: no slot for write offset ${instr.offset} of local ${instr.local} in ${fn.name}`);
        }
        list[i] = { k: "storeLocal", dst: slot, src: instr.src, wasm: instr.wasm };
      } else if (instr.k === "enumTag" && slotOf.has(instr.local)) {
        const tagSlot = slotOf.get(instr.local)!.get(-1);
        if (tagSlot === undefined) throw new Error(`escape-promotion: no tag slot for local ${instr.local} in ${fn.name}`);
        list[i] = { k: "loadLocal", dst: instr.dst, src: tagSlot, wasm: "i32" };
      } else if (instr.k === "loadPayload" && slotOf.has(instr.local)) {
        const key = enumKey(instr.offset, instr.heap === true, instr.wasm);
        const slot = slotOf.get(instr.local)!.get(key);
        if (slot === undefined) {
          throw new Error(`escape-promotion: no slot for payload key ${key} of local ${instr.local} in ${fn.name}`);
        }
        list[i] = { k: "loadLocal", dst: instr.dst, src: slot, wasm: instr.wasm };
      } else if (instr.k === "declareLocal" && instr.init !== undefined && liveTempHomes.has(instr.local)) {
        // The dispatch copy chain's temp writer: the temp's every mention
        // was a base role and the bases above already read the slots, so
        // the copy deletes (the same deletion a plain read temp's loadLocal
        // takes one branch over).
        list.splice(i, 1);
        i -= 1;
        continue;
      } else if (instr.k === "loadLocal" && liveTempHomes.get(instr.dst) === instr.src) {
        // The read temp's own loadLocal: every mention was a base role and
        // the bases above already moved to the slots, so the temp's copy
        // deletes. A borrow read deletes the same way (the mut receiver's
        // view rides the slot read the borrowed base became).
        list.splice(i, 1);
        i -= 1;
        continue;
      }
      for (const sub of subListsOf(instr)) rewriteMentions(sub);
    }
  };
  const mergesLive = new Map<number, number>();
  for (const p of live) {
    if (p.merge !== undefined) mergesLive.set(p.merge.carrier, p.home);
  }
  rewriteMentions(fn.body);
  // 5. The self-check: a promoted local has NO mention left anywhere — the
  //    positional mirror replaced every one of them — and no read temp
  //    survives its deleted loadLocal. A survivor would read a slot nobody
  //    writes — a compiler bug, and a loud one beats a dangling reference.
  const watched = new Map<number, { p: Promoted; temp: boolean }>();
  for (const p of live) {
    watched.set(p.home, { p, temp: false });
    for (const temp of p.readTemps) watched.set(temp, { p, temp: true });
  }
  // A live hand-off chain's temp must end untracked too: its head store
  // deleted and its binding expanded into the slot copies, no mention of
  // it survives anywhere.
  for (const move of moves) {
    if (liveChainTemps.has(move.temp)) {
      watched.set(move.temp, { p: promotedByHome.get(move.home)!, temp: true });
    }
  }
  for (const list of allLists(fn)) {
    for (const instr of list) {
      for (const local of mentionedLocals(instr)) {
        const hit = watched.get(local);
        if (hit !== undefined) {
          throw new Error(
            `escape-promotion: surviving mention of ${hit.temp ? "read temp" : "local"} ${local} of candidate ${hit.p.home} in ${fn.name} (${instr.k})`,
          );
        }
      }
    }
  }
}

/**
 * Promote every qualified non-escaping struct local in the module to frame
 * slots. Mutates function bodies and local lists in place.
 */
export function promoteNonEscapingStructs(module: IrModule): void {
  for (const fn of module.funcs) {
    promoteFunc(fn);
  }
}
