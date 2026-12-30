/**
 * Loop-invariant hoisting of element-access operands.
 *
 * The emitter inlines every element access into an in-place load or store,
 * but the inlined shape still reads the receiver's length (+12) and data
 * pointer (+20) from the object header on every access. Engines do no LICM
 * over wasm memory accesses (any load may alias any store), so a tight loop
 * like a FIR inner tap or a luma row pays two dependent L1 loads per access
 * just to re-read words that cannot change. This pass hoists them: for every
 * `while` whose body provably executes no header-mutating instruction, it
 * loads each accessed receiver's length and data pointer once before the
 * loop into fresh i32 locals and annotates the access sites, which the
 * emitter then reads instead of the header.
 *
 * The proof is the same by-exhaustiveness strictness `bounds.ts` uses, and
 * it is about headers only, which makes aliasing irrelevant: the claim is
 * "no instruction inside the loop can write +12 or +20 of ANY object", so no
 * alias tracking is needed. Header words are written by exactly one thing —
 * the structural helpers (push/pop/insert and their kin); loads and stores
 * of elements, in bounds or (within the sandbox) out, write no header. The
 * scan therefore allows only
 *
 *   - element get/set/len calls on array/bytes receivers (`rho_array_*`,
 *     `rho_bytes_*`, all `_b`/`_unchecked` spellings) EXCEPT the unchecked
 *     sets: a checked set writes element data, never a header; a bounds.ts
 *     renamed set writes proven in-bounds data; but the user-facing
 *     `setUnchecked` builtin lowers to the same `*_unchecked` name with an
 *     UNPROVEN index, and a wild unchecked store can land on any header in
 *     memory — so any unchecked set rejects the loop. Unchecked gets stay:
 *     a load cannot clobber anything;
 *   - plain scalar computation and control flow (const/load/store, binops,
 *     casts, field and payload reads, nested if/while/blockScope, break and
 *     continue), plus `dup`/`drop`/`dupReg` RC traffic — a dropped alias can
 *     never kill the hoisted receiver while its own local still holds a
 *     reference, and a moved-out receiver (a store consuming it) leaves the
 *     object alive with the hoisted words still naming its header.
 *
 * The strict allow-list has two widening stages (`lab/results/widenings.json`
 * records the pins):
 *
 * **Stage B — the provably header-neutral shapes.** `allocStruct`,
 * `allocEnum`, `allocClosure`, `concatN`, `storeField` and `dropField`
 * all pass the scan. A fresh object has no aliases, so constructing
 * one (or concatenating a fresh string) cannot write +12/+20 of any
 * existing object; a `storeField` writes a field slot of a struct — a
 * struct has no header words, and the type system keeps field stores off
 * collections and strings, so an array/bytes/string header is untouched;
 * a `dropField` releases the field's reference — `rho_drop` writes the
 * +0 strong count and nothing else, and the released object stays pinned
 * by any surviving reference. Every other allocation-shape instruction
 * still rejects the whole loop.
 *
 * **Stage C — the per-receiver scan.** A call outside the header-neutral
 * set (a user function, a runtime mutator or consumer, `rho_str_concat`
 * and friends) rejects only the receivers it can actually reach.
 * The reach proof is alias-identity:
 * each argument's identity root is chased through write-once copies
 * (`loadLocal`, `declareLocal` init, `storeLocal` src) to a birth
 * instruction; two roots name the same object when they are the same
 * instruction, and a receiver is poisoned by a call when some argument
 * shares its root or either side's root is unknown and both locals are
 * heap-typed (an unknown root — a parameter, a multi-write local, a call
 * result that may return an existing object, a shared static string —
 * may alias anything of its type). This is sound without an alias
 * analysis because rho locals escape only through call arguments and
 * closure captures: a call whose arguments name no alias of the receiver
 * can touch its header only through a wild store, and the wild unchecked
 * sets and `callIndirect` still reject the whole loop. `drop` stays an
 * exact-local death: dropping an alias decrements one reference while the
 * receiver's own local still pins the object, so only a drop of the
 * receiver's own local refuses it.
 *
 * Per receiver the pass also demands:
 * the receiver local is never written or dropped inside the loop (the hoist
 * reads the local once at loop entry, so the object must stay pinned), and
 * every site on it is borrowed-receiver (`borrowRecv`, set by rc-insert) —
 * an owned site drops the receiver inside the loop, and a hoisted pointer
 * read past that drop is use-after-free.
 *
 * One receiver shape gets a one-hop resolution: a temp written inside the
 * loop ONLY by `dup`s of a single loop-invariant local names that local's
 * object for the whole loop — the compound index form (`a[i] += v`) lowers
 * its receiver to exactly such a per-iteration dup temp, and the scan's
 * every-dst-write rule refused it wholesale. The dup's source is pinned by
 * its own local, so its header words cannot change (the loop scan's
 * header-neutrality proof already covers every object) and cannot die (the
 * source is never dropped in the loop); the pass reads ITS hoisted pair at
 * the prologue and annotates the temp's sites with it. The temp's own
 * per-iteration drops are then harmless — including an owned site's
 * write-back drop (the compound form's set consumes the temp), which lands
 * on the temp while the source keeps the object alive — so the borrowed-site
 * demand relaxes to exactly the unresolved receivers, whose drop would kill
 * the object the hoisted words still name.
 *
 * Correctness of the values is what makes the transform observation-free:
 * the hoisted words equal what a per-access load would have read on every
 * iteration, so results are bit-identical and a failing bounds check reports
 * the same index, length and source offset the per-access form reports. The two extra loads
 * run even when the loop body never does (a read from a live object's
 * header is inert); the hoisted locals are non-temporaries, so the local
 * cleanup planner leaves them alone. Runs after rc-insert (it reads
 * `borrowRecv`) and before the balance verifier, which sees only the two
 * plain non-heap `loadField` reads per receiver and stays balanced.
 *
 * The hoisted length also absorbs the loop's own length reads: after the
 * prologue splice, every len-shaped call site in the condition or body
 * carrying this loop's (or an inner loop's) hoist annotation and a borrowed
 * receiver is replaced by a plain copy of the hoisted local into the call's
 * destination. The call it replaces already read that exact word — the
 * annotation law above is what made its per-iteration read cheap — so every
 * consumer sees the same value, and coalescing folds the copy into its
 * single reader: `while i < a.len()` ends up comparing against the hoisted
 * local with no call left inside the loop, the same shape the hand-hoisted
 * `let n = a.len(); while i < n` spelling emits. String length joins here
 * too (`rho_str_len`, the one collection len the emitter does not expand in
 * place — a per-iteration call becomes one `local.get`). Borrowed calls
 * only: an owned site drops its receiver, and deleting the call would
 * delete that drop. A length read can neither trap nor allocate, so trap
 * parity and the RC balance are untouched.
 */

import { IrFunc, IrInstr, IrLocal, IrModule } from "../ir.js";
import { userFnNamesOf, type AnalysisCache } from "../analyses.js";
import { walkInstrs, writerOf } from "../irwalk.js";

/** Element-access helpers whose call can never write an object header. */
const HEADER_NEUTRAL: ReadonlySet<string> = new Set(
  [
    "rho_array_get",
    "rho_array_get8",
    "rho_array_get8f",
    "rho_array_get1",
    "rho_array_set",
    "rho_array_set8",
    "rho_array_set8f",
    "rho_array_set1",
    "rho_bytes_get",
    "rho_bytes_set",
    "rho_array_len",
    "rho_bytes_len",
    // SIMD window loads/stores (std/simd): the same no-header-write law as
    // the scalar accesses, so their length/pointer operands hoist too — the
    // array families' element windows, every family's Bytes reinterpret and
    // the extended loads.
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    // The group-element windows (the complex rows' carriers): the suffix
    // IS the two-scalar group layout (grouparray.ts's window law).
    ...["f64x2_gdd", "i64x2_gjj", "f32x4_gff", "i32x4_gii"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
      `rho_simd_bytes_load_${l}`,
      `rho_simd_bytes_store_${l}`,
    ]),
    ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}`),
    // The typed scalar loads/stores over byte storage: the same
    // no-header-write law (the +12/+20 reads are the whole receiver use), so
    // their length/pointer operands hoist like the windows'.
    ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
      `rho_bytes_load_${f}`,
      `rho_bytes_store_${f}`,
    ]),
    // String length: the same count-at-+12 read as the collection lens, and
    // a string's header is immutable (concat allocates fresh), so the call
    // is header-neutral too. No `_unchecked` spelling exists; the phantom
    // names the flatMap generates never match a real call site.
    "rho_str_len",
  ].flatMap((base) => [base, `${base}_b`, `${base}_unchecked`, `${base}_unchecked_b`]),
);

/**
 * The length-read call sites the collapse below may rewrite into a copy of
 * the hoisted word. Exactly the len-shaped helpers — element accesses keep
 * their call sites (the emitter expands them in place around the hoisted
 * operands). Matches the HEADER_NEUTRAL entries' len members, including the
 * string flavor.
 */
const LEN_CALLS: ReadonlySet<string> = new Set([
  "rho_array_len",
  "rho_array_len_b",
  "rho_bytes_len",
  "rho_bytes_len_b",
  "rho_str_len",
  "rho_str_len_b",
]);

type RhoType = IrLocal["type"];

const I32_TYPE: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };

/**
 * The stage-B kinds: provably header-neutral instructions outside the
 * strict scan's allow-list. A fresh object has no aliases (hoist.ts's own
 * allocation argument), a struct field store touches a struct's own field
 * words, and a drop writes only the +0 strong count of the released
 * reference — never the +12/+20 words the hoist reads.
 */
const HEADER_NEUTRAL_KINDS: ReadonlySet<IrInstr["k"]> = new Set([
  "allocStruct",
  "allocEnum",
  "allocClosure",
  "concatN",
  "storeField",
  "dropField",
]);

/**
 * Runtime constructors whose result is always a FRESH object — the alias
 * chase's known roots (two distinct birth instructions name two distinct
 * objects). A call whose heap result may return an EXISTING object (a user
 * function returning its parameter) is an unknown root, and so is a shared
 * static string: two loads of one literal name one immortal object, so the
 * instruction identity would under-approximate the aliasing.
 */
const FRESH_ALLOCATORS = /^(rho_array_new|rho_array_new_cap|rho_array_new_cap8|rho_array_new_cap8f|rho_array_new_cap1|rho_array_fill_val|rho_array_fill_val_h|rho_bytes_new|rho_bytes_new_cap|rho_str_concat|rho_str_concat_h|rho_map_new|rho_set_new|rho_bytes_from|rho_str_from)/;

/**
 * Whether two heap-typed locals could name the same object: only values of
 * compatible types can. The law is canonical-key equality — `aliasKey` below
 * spells it (an Array[i32] can never alias a string or an Array[f32];
 * structs and enums compare by their interned typeId; dyn by trait name; fn
 * structurally; the error kind is the one wildcard, conservatively aliasing
 * everything).
 */
export const WILDCARD_ALIAS_KEY = "*";

/** Memoization for `aliasKey` (types are shared objects; the loop judge's
 * per-receiver reads hit the memo after each distinct type's first spell). */
const ALIAS_KEYS = new WeakMap<RhoType, string>();

/**
 * The canonical alias key of a type: two types may alias iff their keys are
 * equal, with the wildcard key (`*`) aliasing everything (the error kind and
 * anything newer — the conservative direction). Recursion is safe: a type
 * tree is inductive, no type contains itself. Exported for the form hoist's
 * judge, which carries the same law over the form's rows (hoist.ts).
 */
export function aliasKey(type: RhoType): string {
  const hit = ALIAS_KEYS.get(type);
  if (hit !== undefined) return hit;
  let key: string;
  switch (type.kind) {
    case "prim":
      key = `p:${type.name}`;
      break;
    case "bytes":
      key = "bytes"; // Bytes is a singleton type: two Bytes locals may alias
      break;
    case "array":
      key = `[${aliasKey(type.elem)}]`;
      break;
    case "set":
      key = `s{${aliasKey(type.elem)}}`;
      break;
    case "map":
      key = `m{${aliasKey(type.key)}->${aliasKey(type.val)}}`;
      break;
    case "struct":
    case "enum":
      key = `t${type.def.typeId}`;
      break;
    case "weak":
      key = `w${aliasKey(type.inner)}`;
      break;
    case "dyn":
      key = `d${type.traitName}`;
      break;
    case "fn":
      key = `f(${type.params.map(aliasKey).join(",")})->${aliasKey(type.ret)}`;
      break;
    default:
      key = WILDCARD_ALIAS_KEY; // error and anything newer: conservative
      break;
  }
  ALIAS_KEYS.set(type, key);
  return key;
}

/** One loop's scan result: the access sites and every local they pin. */
interface LoopScan {
  /** Element-access calls, with the receiver local they read. */
  sites: { instr: Extract<IrInstr, { k: "call" }>; recv: number }[];
  /** Locals stored or declared inside the loop (receiver candidates die). */
  written: Set<number>;
  /** The `written` locals a `dup` did NOT write (variant writes, resolved never). */
  otherWritten: Set<number>;
  /** Dup writes seen in the loop: the destination -> the set of its sources. */
  dupSrcs: Map<number, Set<number>>;
  /** Locals an rc `drop` releases inside the loop. */
  dropped: Set<number>;
  /**
   * Calls the per-receiver scan judges (stage C): everything outside
   * HEADER_NEUTRAL — user calls, runtime mutators and consumers. A call here
   * poisons only the receivers one of its arguments can reach.
   */
  judged: Extract<IrInstr, { k: "call" }>[];
  /** False when any instruction outside the allow-list appeared. */
  clean: boolean;
}

/**
 * Depth-first scan of one loop's condition and body. Control flow recurses;
 * every non-recursed instruction kind must be on the allow-list (now: the
 * header-neutral reads and the stage-B kinds) or the loop is rejected as a
 * whole — there is no per-site fall-back for a rejected instruction, because
 * a rejected instruction could be the one that mutates a header. Calls
 * outside the header-neutral set are not rejected here any more: they land
 * in `judged` and `hoistLoop` decides, receiver by receiver, whether the
 * call can reach it (stage C).
 */
function scanLoop(instrs: IrInstr[], scan: LoopScan, userFns: Set<string>): void {
  const stack = [...instrs];
  while (stack.length > 0 && scan.clean) {
    const instr = stack.pop()!;
    // Every instruction that defines a destination writes that local inside
    // the loop. `storeLocal`/`declareLocal` name the statement-level writes,
    // but the compound index form's receiver temp (`a[i] += v` lowers the
    // receiver to a `dup` into a fresh temp inside the loop) and every other
    // expression temp also come alive here — a receiver written by ANY
    // instruction of the loop is loop-variant and must not have its header
    // words read before the loop. Dup writes are recorded apart (destination
    // -> sources) so `hoistLoop` can resolve the one shape the header
    // comment's one-hop resolution covers; every other write kind stays a
    // hard variant.
    if ("dst" in instr && typeof instr.dst === "number") {
      scan.written.add(instr.dst);
      if (instr.k !== "dup") scan.otherWritten.add(instr.dst);
    }
    switch (instr.k) {
      case "call":
        // An unchecked set carries an unproven index (the user-facing
        // `setUnchecked` builtin lowers to the same name a bounds.ts rename
        // produces), and a wild store can clobber any header in memory — the
        // one element-access shape neither the header-neutrality argument
        // nor the per-receiver scan can cover, so it rejects the whole loop.
        // A bounds.ts-renamed set (`elided`) is different: its index
        // is PROVEN in bounds, so the store lands on element data exactly
        // like a checked set, and the loop qualifies. Everything else in
        // HEADER_NEUTRAL only reads or writes element data; every other
        // call goes to the per-receiver judge.
        if (
          HEADER_NEUTRAL.has(instr.func) &&
          !userFns.has(instr.func) &&
          !(
            instr.func.includes("_unchecked") &&
            instr.func.includes("set") &&
            instr.elided !== true
          ) &&
          instr.args.length > 0
        ) {
          scan.sites.push({ instr, recv: instr.args[0]! });
        } else {
          scan.judged.push(instr);
        }
        break;
      case "callIndirect":
        // An indirect call can do anything to any object: loop-level refusal.
        scan.clean = false;
        break;
      case "storeLocal":
        scan.written.add(instr.dst);
        break;
      case "declareLocal":
        // Declared locals have no `dst` field; their declaration is a real
        // (never-resolvable) write of the local.
        scan.written.add(instr.local);
        scan.otherWritten.add(instr.local);
        break;
      case "drop":
        scan.dropped.add(instr.local);
        break;
      case "if":
        stack.push(...instr.then, ...instr.else);
        break;
      case "switch":
        for (const c of instr.cases) stack.push(...c.body);
        stack.push(...instr.fallback);
        break;
      case "while":
        stack.push(...instr.condInstrs, ...instr.body);
        break;
      case "blockScope":
        stack.push(...instr.body);
        break;
      // Everything else must be header-neutral by construction: scalar
      // arithmetic and casts touch only wasm locals; `dup`/`dupReg` bump a
      // refcount; reads (field, payload, tag, static string) consume nothing;
      // return/brk/continue/unreachable/leaveBlock only move control; the
      // stage-B kinds (allocStruct/allocEnum/allocClosure/concatN/storeField/
      // dropField) cannot write any object's +12/+20 words.
      case "dup": {
        let srcs = scan.dupSrcs.get(instr.dst);
        if (srcs === undefined) scan.dupSrcs.set(instr.dst, (srcs = new Set()));
        srcs.add(instr.src);
        break;
      }
      case "const":
      case "loadStaticString":
      case "loadLocal":
      case "binop":
      case "unop":
      case "convert":
      case "convertInt":
      case "reinterpret":
      case "enumTag":
      case "loadField":
      case "loadPayload":
      case "dupReg":
      case "return":
      case "brk":
      case "continue":
      case "unreachable":
      case "leaveBlock":
        break;
      default:
        if (HEADER_NEUTRAL_KINDS.has(instr.k)) break;
        // allocDyn, group* (not named by the widening — refused), enumInit,
        // simd*, and anything newer: rejected wholesale.
        scan.clean = false;
        break;
    }
  }
}

/** Shape-derived needs: does the site read the length word? the data pointer? */
function readsLen(func: string): boolean {
  // A checked access compares against the length; a `len` site returns it.
  // Unchecked get/set sites never touch it.
  return !func.includes("_unchecked") || func.includes("_len");
}

function readsPtr(func: string): boolean {
  // `len` sites (and their `_b` twins) read only the count at +12.
  return !func.includes("_len");
}


/**
 * The pass's per-function treatment, exported for the OIR pass's bail
 * fallback (oir/hoist.ts): a function whose conversion bails takes this
 * body unchanged — exactly one hoist path touches any one function, the
 * same law the constprop step's fallback spells.
 */
export function hoistInvariantAccessInFunc(fn: IrFunc, userFns: Set<string>): void {
  {
    // The write counts and producers the stage-C alias chase follows (the
    // same write-once walk the unroll and unswitch passes run per function).
    const counts: number[] = [];
    const producers = new Map<number, IrInstr>();
    walkInstrs(fn.body, (instr) => {
      const dst = writerOf(instr);
      if (dst === undefined) return;
      counts[dst] = (counts[dst] ?? 0) + 1;
      if (!producers.has(dst)) producers.set(dst, instr);
    });
    /**
     * The walk is post-order on loops: an outer `while` is processed after
     * its children, so a site nested in an inner qualifying loop is claimed
     * by the innermost enclosing loop and the outer scan skips it. Claiming
     * from the innermost side is pure economy (either loop's pair would be
     * correct — the words are invariant across both), but the outer pair
     * would sit dead for the sites the inner loop owns. The splice of an
     * outer prologue happens after its children were scanned, and children
     * hold their own instruction arrays, so the insertion never disturbs a
     * pending frame; the parent list's walk index is already past `pos`.
     */
    type Frame =
      | { instrs: IrInstr[]; i: number }
      | { process: Extract<IrInstr, { k: "while" }>; list: IrInstr[]; pos: number };
    const stack: Frame[] = [{ instrs: fn.body, i: 0 }];
    while (stack.length > 0) {
      const fr = stack[stack.length - 1]!;
      if ("process" in fr) {
        stack.pop();
        hoistLoop(fn, fr.process, fr.list, fr.pos, userFns, counts, producers);
        continue;
      }
      if (fr.i >= fr.instrs.length) {
        stack.pop();
        continue;
      }
      const pos = fr.i;
      fr.i++;
      const instr = fr.instrs[pos]!;
      if (instr.k === "while") {
        stack.push({ process: instr, list: fr.instrs, pos });
        stack.push({ instrs: instr.condInstrs, i: 0 }, { instrs: instr.body, i: 0 });
      } else if (instr.k === "if") {
        stack.push({ instrs: instr.then, i: 0 }, { instrs: instr.else, i: 0 });
      } else if (instr.k === "switch") {
        // The match dispatch's arms, in arm order (LIFO pops case 0 first).
        stack.push({ instrs: instr.fallback, i: 0 });
        for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push({ instrs: instr.cases[ci]!.body, i: 0 });
      } else if (instr.k === "blockScope") {
        stack.push({ instrs: instr.body, i: 0 });
      }
    }
  }
}

/**
 * The one loop-invariant local a receiver temp names, when the loop gives it
 * only `dup` writes of a single invariant source: every dup of that source
 * copies the same reference, so the temp names the source's object at every
 * point of the loop, the source's header words are invariant (the loop scan's
 * header-neutrality proof covers every object), and the source — never
 * written and never dropped inside the loop — keeps the object pinned from
 * before the prologue's read to the loop's last site. Anything else (a
 * non-dup write, two dup sources, a source the loop writes or drops, a
 * non-heap or slot-less source) refuses the resolution and the receiver dies
 * under the plain law.
 */
function resolveDupSource(recv: number, scan: LoopScan, fn: IrFunc): number | undefined {
  if (scan.otherWritten.has(recv)) return undefined;
  const srcs = scan.dupSrcs.get(recv);
  if (srcs === undefined || srcs.size !== 1) return undefined;
  const src = [...srcs][0]!;
  if (src === recv) return undefined;
  if (scan.written.has(src) || scan.dropped.has(src)) return undefined;
  const local = fn.locals[src];
  if (local === undefined || !local.heap || local.wasm === "none") return undefined;
  return src;
}

/**
 * The identity root of a local (stage C's alias chase): the birth
 * instruction the local's value came from, chased through write-once
 * copies. A known root is a fresh-object birth (`allocStruct` and friends,
 * the fresh-allocator runtime calls) — two distinct known roots name two
 * distinct objects, so neither can alias the other. Everything else (a
 * parameter, a multi-write local, a call result that may return an existing
 * object, a shared static string, a chase that leaves the copy shapes) is
 * an unknown root: it may alias anything of its type.
 */
interface Root {
  /** The local the chase stopped on. */
  node: number;
  /** True when `node`'s single write is a fresh-object birth. */
  known: boolean;
}

/**
 * Hoist one loop's invariant access operands, splicing the prologue loads
 * before the loop in its parent list. Sites an inner loop already claimed
 * (they carry hoisted operands) are skipped here.
 */
function hoistLoop(
  fn: IrFunc,
  loop: Extract<IrInstr, { k: "while" }>,
  list: IrInstr[],
  pos: number,
  userFns: Set<string>,
  counts: number[],
  producers: Map<number, IrInstr>,
): void {
  const scan: LoopScan = {
    sites: [],
    written: new Set(),
    otherWritten: new Set(),
    dupSrcs: new Map(),
    dropped: new Set(),
    judged: [],
    clean: true,
  };
  scanLoop(loop.condInstrs, scan, userFns);
  scanLoop(loop.body, scan, userFns);
  if (!scan.clean) return;

  // The stage-C alias chase, memoized per local (the loop's judged calls ask
  // the same roots repeatedly). Bounded by the local count.
  const rootCache = new Map<number, Root>();
  const rootOf = (local: number): Root => {
    const hit = rootCache.get(local);
    if (hit !== undefined) return hit;
    let node = local;
    let known = false;
    for (let d = 0; d <= fn.locals.length; d++) {
      if (counts[node] !== 1) break; // param, multi-write: unknown
      const ins = producers.get(node);
      if (ins === undefined) break; // no producer (uninit declare): unknown
      if (ins.k === "loadLocal" || ins.k === "dup") {
        // `dup` copies the reference exactly like `loadLocal` — the
        // rc-insert shape every borrowed call site rides.
        node = ins.src;
        continue;
      }
      if (ins.k === "declareLocal" && ins.init !== undefined) {
        node = ins.init;
        continue;
      }
      if (ins.k === "storeLocal") {
        node = ins.src;
        continue;
      }
      if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure" || ins.k === "allocDyn" || ins.k === "concatN") {
        known = true;
      } else if (ins.k === "call" && FRESH_ALLOCATORS.test(ins.func)) {
        known = true;
      }
      break;
    }
    const root = { node, known };
    rootCache.set(local, root);
    return root;
  };

  // The stage-C judge's inverted index, one walk over the judged calls: every
  // heap argument contributes its root NODE — two locals chasing to one birth
  // name one object, so a receiver whose root is in the set dies outright
  // (the chase is type-preserving at every step — loadLocal/dup/declare/
  // store copies — so same root implies identical, aliasing types) — and,
  // when the root is UNKNOWN (a parameter, a multi-write local, a call
  // result that may hand back an existing object, a shared static string),
  // its alias KEY: an unknown root may alias anything of its type, so the
  // argument poisons every type-aliasing receiver. A wildcard-kind argument
  // (the error type) with an unknown root poisons every receiver. The
  // per-receiver judge is then three set reads; the sites-times-judged rescan
  // this replaces measured 8-10x per 10x input in the survey's probe
  // (lab/memsurvey/widen-judge.mjs).
  const argRootNodes = new Set<number>();
  const unknownAliasKeys = new Set<string>();
  let unknownWildcard = false;
  for (const call of scan.judged) {
    for (const arg of call.args) {
      const argLocal = fn.locals[arg];
      if (argLocal === undefined || argLocal.heap !== true) continue; // scalars cannot alias
      const argRoot = rootOf(arg);
      argRootNodes.add(argRoot.node);
      if (argRoot.known) continue;
      const key = aliasKey(argLocal.type);
      if (key === WILDCARD_ALIAS_KEY) unknownWildcard = true;
      else unknownAliasKeys.add(key);
    }
  }

  // Group the sites per receiver and keep the locals that qualify: never
  // written or dropped inside the loop (a dup-temp receiver resolves one hop
  // to its single invariant dup source, whose words the prologue reads
  // instead), a heap object with a wasm slot, no receiver drop inside the
  // loop on the object the hoisted words name, and not already claimed by an
  // enclosing-of-it inner loop's hoist. The borrowed-site demand stays for
  // unresolved receivers — their own drop would kill the object while the
  // hoisted words still name it — and relaxes for a resolved one, whose
  // per-site drop (the compound form's owned write-back) lands on the temp
  // while the source local keeps the object alive.
  const byRecv = new Map<number, Extract<IrInstr, { k: "call" }>[]>();
  for (const { instr: site, recv } of scan.sites) {
    if (site.hoistedLen !== undefined || site.hoistedPtr !== undefined) continue;
    let pinned = recv;
    if (scan.written.has(recv)) {
      const src = resolveDupSource(recv, scan, fn);
      if (src === undefined) continue;
      pinned = src;
    }
    if (scan.dropped.has(pinned)) continue;
    const local = fn.locals[pinned];
    if (local === undefined || !local.heap || local.wasm === "none") continue;
    if (site.borrowRecv !== true && pinned === recv) continue;
    // The stage-C per-receiver judge, answered from the inverted index: a
    // judged call poisons this receiver when one of its arguments can name
    // the same object — the receiver's root among the judged roots (same
    // birth = same object), or an unknown-root argument of an aliasing kind
    // (a parameter, a multi-write local, a call result that may hand back an
    // existing object, a shared static string — it may alias anything of its
    // type), or a wildcard-kind unknown-root argument (poisons everything).
    let poisoned = false;
    const pinnedRoot = rootOf(pinned);
    const pinnedKey = aliasKey(fn.locals[pinned]!.type);
    if (
      argRootNodes.has(pinnedRoot.node) ||
      unknownWildcard ||
      (unknownAliasKeys.size > 0 &&
        (unknownAliasKeys.has(pinnedKey) || pinnedKey === WILDCARD_ALIAS_KEY))
    ) {
      poisoned = true;
    }
    if (poisoned) continue;
    let sites = byRecv.get(pinned);
    if (sites === undefined) byRecv.set(pinned, (sites = []));
    sites.push(site);
  }

  const prologue: IrInstr[] = [];
  for (const [pinned, sites] of byRecv) {
    const needsLen = sites.some((s) => readsLen(s.func));
    const needsPtr = sites.some((s) => readsPtr(s.func));
    const hoisted: { len?: number; ptr?: number } = {};
    const newTemp = (offset: number): number => {
      const temp: IrLocal = {
        index: fn.locals.length,
        type: I32_TYPE,
        wasm: "i32",
        heap: false,
        isParam: false,
        // Not a temporary to the cleanup planner: a hoisted word is read by
        // every access on the receiver in the loop, and the fold rule
        // (written once, read once, next instruction) must never merge it.
        isTemp: false,
      };
      fn.locals.push(temp);
      prologue.push({ k: "loadField", dst: temp.index, local: pinned, offset, wasm: "i32", heap: false });
      return temp.index;
    };
    // Length first: the bounds-check hot path compares against it.
    if (needsLen) hoisted.len = newTemp(12);
    if (needsPtr) hoisted.ptr = newTemp(20);
    for (const s of sites) {
      if (hoisted.len !== undefined) s.hoistedLen = hoisted.len;
      if (hoisted.ptr !== undefined) s.hoistedPtr = hoisted.ptr;
    }
  }
  if (prologue.length > 0) list.splice(pos, 0, ...prologue);
  collapseLenReads(loop.condInstrs);
  collapseLenReads(loop.body);
}

/**
 * Replace the loop interior's annotated len-shaped calls with plain copies
 * of the hoisted length local into each call's destination (see the module
 * comment). The annotation is the whole gate: it names the hoisted local a
 * qualifying loop proved equal to the receiver's length for every iteration,
 * and `borrowRecv` guarantees the call carried no receiver drop to lose. A
 * length read can neither trap nor allocate, so the copy is
 * observation-free. Descends into nested control flow for the sites this
 * loop's scan annotated; a nested loop's own hoistLoop ran first (post-order)
 * and either collapsed its interior already or refused it — a refused inner
 * loop's unannotated sites stay calls, exactly like its element accesses.
 * Driven by an explicit stack like the other walks (bounds.ts's WalkFrame,
 * rc.ts's WalkFrame): a lowered match nests one `if` per arm, and the
 * recursive form threw RangeError past ~6500 arms. Replacement order does
 * not matter — each site is rewritten in place, never moved.
 */
function collapseLenReads(root: IrInstr[]): void {
  const stack: IrInstr[][] = [root];
  while (stack.length > 0) {
    const instrs = stack.pop()!;
    for (let pos = 0; pos < instrs.length; pos++) {
      const instr = instrs[pos]!;
      if (
        instr.k === "call" &&
        LEN_CALLS.has(instr.func) &&
        instr.borrowRecv === true &&
        instr.hoistedLen !== undefined &&
        instr.dst !== undefined
      ) {
        instrs[pos] = { k: "loadLocal", dst: instr.dst, src: instr.hoistedLen, wasm: "i32" };
      } else if (instr.k === "if") {
        stack.push(instr.then, instr.else);
      } else if (instr.k === "switch") {
        stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      } else if (instr.k === "while") {
        stack.push(instr.condInstrs, instr.body);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
}
