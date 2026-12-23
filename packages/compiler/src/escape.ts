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
 * already allocation-free group shapes before this pass; boxed enums are
 * not promoted — see the refusal list.)
 *
 * The qualification law, per candidate local (a heap struct binding whose
 * value arrives from an `allocStruct`), clause by clause. A false refusal
 * only leaves today's heap path in place; any false admission would hand a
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
 * Position: after the loop rewrites (unroll/unswitch clone whole bodies and
 * every clone is re-qualified here on its own merits) and the inliner (whose
 * early-return carriers qualify through the positional mirror; a returned
 * struct whose constructor never pairs refuses by clause 1 and stays heap),
 * immediately before rc-insert, whose shapes the rewrite is defined against.
 * The walks stay linear in the function's size — the mention passes index
 * candidates by local index instead of scanning the body per candidate, the
 * shape an inlined many-construction caller (thousands of candidates in one
 * body) would otherwise make quadratic. Boxed `allocEnum` values are a
 * future widening: a tag slot plus per-variant payload slots re-rides the
 * same law, but `match` dispatch reads a packed type word the frame-slot
 * shape must reproduce, so this landing leaves every `allocEnum` untouched.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";
import { FieldLayout, StructType, groupTypeMembers, wasmOf, WasmVal } from "./types.js";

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

/** One constructor pairing: the allocation and the binding it feeds. */
interface Pair {
  /** The binding's local slot. */
  home: number;
  /** The binding instruction (declareLocal or storeLocal), by identity. */
  write: IrInstr;
  kind: PairKind;
  alloc: Extract<IrInstr, { k: "allocStruct" }>;
}

/**
 * Whether a mention of `home` in `instr` rides an allowed role. The
 * enumeration mirrors the lowerer's pre-RC shape set exactly; a missing
 * kind here refuses a promotable local (cheap), a wrong one would dissolve
 * a reference somebody still reads (fatal). The pairing write and its
 * allocation are admitted by identity before this runs.
 */
function mentionIsFieldAccess(instr: IrInstr, home: number): boolean {
  switch (instr.k) {
    case "loadField":
      return instr.local === home && instr.borrowed !== true;
    case "storeField":
      // The base borrows; the stored value is a consumption.
      return instr.local === home && instr.src !== home;
    default:
      return false;
  }
}

/** Byte offset -> frame slot index for one promoted local's fields. */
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

/**
 * Whether a mention of a read temp in `instr` rides a base role — a
 * position that only reads or overwrites THROUGH the reference without
 * consuming it. The candidates are struct-typed, so an enum-tag or payload
 * base cannot occur and refuses (the enumeration stays exact); a borrowed
 * field read (the mut receiver step) refuses with the local's own law.
 */
function isBaseRole(instr: IrInstr, base: number): boolean {
  switch (instr.k) {
    case "loadField":
      return instr.local === base && instr.dst !== base && instr.borrowed !== true;
    case "storeField":
      return instr.local === base && instr.src !== base;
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
    case "drop":
    case "dropField":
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
  /** The struct's field layouts, from the (unmutated) static check. */
  layouts: FieldLayout[];
  /** The field slots, built only once the candidate survives every walk. */
  slots: FieldSlots | undefined;
  /** The pairing writes, by identity — the rewrite deletes exactly these. */
  writes: Set<IrInstr>;
  /** The pairing allocations, by identity — the rewrite expands exactly these. */
  allocs: Set<Extract<IrInstr, { k: "allocStruct" }>>;
  /** The binding kind each pairing used (all pairs of a home agree). */
  kinds: Map<Extract<IrInstr, { k: "allocStruct" }>, PairKind>;
  /**
   * The binding's bare deferred declarations (`let mut p;`), by identity —
   * the rewrite replaces each with bare slot declarations at the same
   * position, so the slots are homed in exactly the frame the binding was
   * (the positional mirror).
   */
  bareDeclares: Set<IrInstr>;
  /**
   * The plain read temps (`loadLocal t <- home`) whose every mention is a
   * base role — the rewrite deletes their loadLocal and points the bases
   * at the field slots.
   */
  readTemps: Set<number>;
}

function promoteFunc(fn: IrFunc): void {
  if (fn.extern !== undefined) return; // no body to walk
  // 1. Collect the constructor pairings: `allocStruct` immediately followed
  //    by the binding of its result, in one flat list.
  const pairsByHome = new Map<number, Pair[]>();
  for (const list of allLists(fn)) {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr.k !== "allocStruct") continue;
      const next = list[i + 1];
      if (next === undefined) continue;
      let home: number | undefined;
      let kind: PairKind | undefined;
      if (next.k === "declareLocal" && next.init === instr.dst) {
        home = next.local;
        kind = "declare";
      } else if (next.k === "storeLocal" && next.src === instr.dst) {
        home = next.dst;
        kind = "store";
      }
      if (home === undefined || kind === undefined) continue;
      const pairs = pairsByHome.get(home) ?? [];
      pairs.push({ home, write: next, kind, alloc: instr });
      pairsByHome.set(home, pairs);
    }
  }
  if (pairsByHome.size === 0) return;
  // 2. Qualify each candidate's static facts (its own writes are all
  //    pairings by construction of step 1's collection — a non-pairing
  //    write never enters `pairsByHome`, so the local never becomes a
  //    candidate at all).
  const promoted: Promoted[] = [];
  for (const [home, pairs] of pairsByHome) {
    const layouts = checkFields(fn, home, pairs);
    if (layouts === undefined) continue;
    const kinds = new Map<Extract<IrInstr, { k: "allocStruct" }>, PairKind>();
    for (const pair of pairs) kinds.set(pair.alloc, pair.kind);
    promoted.push({
      home,
      layouts,
      slots: undefined,
      writes: new Set(pairs.map((p) => p.write)),
      allocs: new Set(pairs.map((p) => p.alloc)),
      kinds,
      bareDeclares: new Set(),
      readTemps: new Set(),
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
  //    itself (by identity), a bare deferred declaration, a direct
  //    field-access base, or a plain read temp — and a read temp qualifies
  //    only when its OWN every mention is a base role, so this walk collects
  //    the temp sets and the next one judges them.
  const ok = new Set(promoted.map((p) => p.home));
  const promotedByHome = new Map(promoted.map((p) => [p.home, p]));
  const readsByHome = new Map<number, Set<number>>();
  const tempWriteCount = new Map<number, number>();
  for (const list of allLists(fn)) {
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
        if (instr.k === "allocStruct" && p.allocs.has(instr)) continue;
        if (p.writes.has(instr)) continue;
        // A deferred declaration (`let mut p;` — a bare declareLocal with
        // no init) moves no value, but it HOMES the binding in rc-insert's
        // frame walk, so the rewrite mirrors it position-for-position with
        // bare slot declarations (collected here, replaced in step 4).
        if (instr.k === "declareLocal" && instr.local === home && instr.init === undefined) {
          p.bareDeclares.add(instr);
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
        if (mentionIsFieldAccess(instr, home)) continue;
        ok.delete(home);
      }
    }
  }
  // 3b. Each read temp must mention ONLY base roles (and its own single
  //     write) — one more indexed walk. A temp may be claimed by several
  //     candidates (the same expression slot read into different arms), and
  //     a bad mention refuses every one of them.
  const tempClaimants = new Map<number, Set<number>>();
  for (const [home, temps] of readsByHome) {
    for (const temp of temps) {
      const claimants = tempClaimants.get(temp) ?? new Set<number>();
      claimants.add(home);
      tempClaimants.set(temp, claimants);
    }
  }
  for (const list of allLists(fn)) {
    for (const instr of list) {
      for (const local of mentionedLocals(instr)) {
        if (instr.k === "loadLocal" && instr.borrow !== true && instr.dst === local) {
          continue; // the temp's single write; its count was checked below
        }
        const claimants = tempClaimants.get(local);
        if (claimants === undefined) continue;
        if ((tempWriteCount.get(local) ?? 0) !== 1) {
          // A multi-write carrier: every candidate that claimed it refuses.
          for (const home of claimants) ok.delete(home);
          continue;
        }
        if (isBaseRole(instr, local)) continue;
        for (const home of claimants) ok.delete(home);
      }
    }
  }
  for (const p of promoted) {
    if (ok.has(p.home)) p.readTemps = readsByHome.get(p.home) ?? new Set();
  }
  const live = promoted.filter((p) => ok.has(p.home));
  if (live.length === 0) return;
  // The survivors earn their frame slots now — refused candidates leave the
  // function byte-identical to what the lowerer produced.
  for (const p of live) {
    p.slots = buildSlots(fn, p.layouts);
  }
  // 4. Rewrite. First the constructor pairings: one forward walk per list,
  //    each paired allocation spliced into its per-field initializations
  //    (the binding instruction goes with it — the two are adjacent). The
  //    field sources were all evaluated before the allocation, so replacing
  //    the adjacent pair preserves evaluation order exactly.
  const allocToPromoted = new Map<Extract<IrInstr, { k: "allocStruct" }>, Promoted>();
  for (const p of live) {
    for (const alloc of p.allocs) allocToPromoted.set(alloc, p);
  }
  for (const list of allLists(fn)) {
    for (let i = 0; i < list.length; ) {
      const instr = list[i]!;
      if (instr.k !== "allocStruct") {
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
      const inits: IrInstr[] = instr.fields.map((field) => {
        const slot = slots.get(field.offset);
        if (slot === undefined) {
          throw new Error(`escape-promotion: no slot for field offset ${field.offset} of local ${p.home} in ${fn.name}`);
        }
        return kind === "declare"
          ? { k: "declareLocal", local: slot, init: field.src }
          : { k: "storeLocal", dst: slot, src: field.src, wasm: field.wasm };
      });
      list.splice(i, 2, ...inits);
      i += inits.length;
    }
  }
  // Then every field access: the base reads and writes move to the field
  // slots at the same offsets, keyed by the base they rode — the promoted
  // local itself or one of its proven read temps. The read temps'
  // `loadLocal` instructions delete (their bases now read the slots).
  const slotOf = new Map<number, FieldSlots>();
  for (const p of live) {
    const slots = p.slots!;
    slotOf.set(p.home, slots);
    for (const temp of p.readTemps) {
      slotOf.set(temp, slots);
    }
  }
  const liveTempHomes = new Map<number, number>();
  for (const p of live) {
    for (const temp of p.readTemps) liveTempHomes.set(temp, p.home);
  }
  const rewriteMentions = (list: IrInstr[]): void => {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr.k === "declareLocal" && instr.init === undefined && slotOf.has(instr.local)) {
        // The binding's bare deferred declaration: mirror it with bare slot
        // declarations at the same position, so rc-insert homes the slots in
        // exactly the frame the binding was (the positional mirror).
        const slots = slotOf.get(instr.local)!;
        const bare: IrInstr[] = [];
        for (const slot of slots.values()) bare.push({ k: "declareLocal", local: slot });
        list.splice(i, 1, ...bare);
        i += bare.length - 1;
        continue;
      } else if (instr.k === "loadField" && slotOf.has(instr.local)) {
        const slot = slotOf.get(instr.local)!.get(instr.offset);
        if (slot === undefined) {
          throw new Error(`escape-promotion: no slot for read offset ${instr.offset} of local ${instr.local} in ${fn.name}`);
        }
        list[i] = { k: "loadLocal", dst: instr.dst, src: slot, wasm: instr.wasm };
      } else if (instr.k === "storeField" && slotOf.has(instr.local)) {
        const slot = slotOf.get(instr.local)!.get(instr.offset);
        if (slot === undefined) {
          throw new Error(`escape-promotion: no slot for write offset ${instr.offset} of local ${instr.local} in ${fn.name}`);
        }
        list[i] = { k: "storeLocal", dst: slot, src: instr.src, wasm: instr.wasm };
      } else if (instr.k === "loadLocal" && instr.borrow !== true && liveTempHomes.get(instr.dst) === instr.src) {
        // The read temp's own loadLocal: every mention was a base role and
        // the bases above already moved to the slots, so the temp's copy
        // deletes.
        list.splice(i, 1);
        i -= 1;
        continue;
      }
      for (const sub of subListsOf(instr)) rewriteMentions(sub);
    }
  };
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
