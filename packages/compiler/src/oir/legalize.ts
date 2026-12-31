/**
 * The optimization IR's materialization: SSA blocks back to the
 * structured MIR the existing emitter spells (spec/internals/
 * optimization-ir.md, decision 2). `legalizeOir` is the construction's
 * inverse plus the rewrites the passes made: block parameters become
 * fresh slots appended to the local table with one store per incoming
 * edge, values become their defining instructions or slot references,
 * and the structured nesting re-materializes from the skeleton the
 * construction preserved — a `while` spells its condition region's
 * instructions and body chain, an `if` spells its two arms, a `switch`
 * its arms and fallback, a `blockScope` its body, and every jump outside
 * the structured constructs' own entry edges spells its hand-off stores
 * right where the terminator stood.
 *
 * The materializer runs on an explicit frame stack like the construction
 * — the deep match chains make a recursive walk overflow — and the
 * nested constructs' arrays are spawned as child jobs whose results the
 * parent attaches when it resumes (a child always completes before the
 * parent's next block, so the assembly order is the recursive order).
 *
 * The legalized body is ordinary MIR to everything downstream — rc-insert
 * and `verifyRcBalance` re-check it like any pass's output, and an OIR
 * pass that runs in the pre-insert window emits only shapes rc-insert
 * already sees (the same law the loop rewrites carry today).
 */

import type { IrInstr, IrLocal, IrFunc } from "../ir.js";
import { groupTypeMembers, type WasmVal } from "../types.js";
import { OirBail } from "./form.js";
import { verifyFunctionBalance } from "../rc.js";
import type { OirBlock, OirEdge, OirEnter, OirFunc, OirInstr, OirValue } from "./form.js";
import { loopTreeOf } from "./looptree.js";

export interface LegalizedOirBody {
  body: IrInstr[];
  /** The original local table extended with the block arguments' slots. */
  locals: IrLocal[];
}

/** The repair's diagnostic step counter (gated by RHO_REPAIR_STEPS). */
let repairSteps = 0;

/**
 * The repair pass's debug knobs (`RHO_REPAIR_*`), read through a guarded
 * `globalThis` property: the compiler rides the site's browser bundle,
 * where no `process` global exists, and the legalizer runs in every
 * compile — a bare `process.env` read here threw on every page compile and
 * killed the browser face whole (run 52662106927's site leg red, 43 page
 * tests, every one "The compiler could not be loaded: process is not
 * defined"). The same realm law the incremental layer's env reads live by;
 * a Node host's environment answers unchanged.
 */
function repairEnvValue(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

/** Legalize a converted (and possibly rewritten) body back to the
 * structured MIR. Block arguments become fresh slots; each incoming
 * edge stores its hand-off value into the argument's slot before the
 * edge's terminator; the structured nesting re-materializes from the
 * skeleton the construction preserved.
 *
 * One materialization refinement keeps the loop rewrites' world
 * unchanged: a back edge's or a structured join's hand-off whose value
 * is a single-use scalar computation defined in the handing block is
 * materialized DIRECTLY into the carried slot — the defining
 * instruction's destination is patched to the argument's row and the
 * edge store disappears. The naive spelling (`binop` to a fresh temp,
 * then `storeLocal` into the carrier at the edge) is semantically
 * identical but is a shape the downstream loop passes never held: the
 * bounds elision, the LCG rewrite, the counting-loop unroll, the
 * pre-sizing rewrite and the strength reduction all read the canonical
 * update spelling (`i = i + 1` written straight into the slot the loop
 * condition reads), and on the naive spelling they all refuse — a
 * converted loop loses every downstream loop optimization without this
 * (the fir kernel's 30x measured exactly that).
 *
 * The refinement is therefore scoped to exactly the rows those passes
 * read: the rows the loop's own CONDITION names (the inductions). A
 * carrier the condition never reads — an accumulator like fir's
 * `acc = acc + product` — gains nothing from the direct store (no
 * matcher reads it) and pays for it: the self-referencing update
 * (`binop add dst:acc lhs:acc`) is a store-to-load chain the emitter's
 * write-once fold cannot see through, so the unrolled copies pay a
 * local.get/local.set pair per element where the naive spelling's
 * fresh-temp-then-store folds onto the operand stack (the fir MAC loop
 * measured x2.5 on the direct spelling). The accumulator keeps the
 * naive spelling; the condition rows keep the canonical one. */
export function legalizeOir(func: Pick<IrFunc, "name" | "locals" | "params">, oir: OirFunc): LegalizedOirBody {
  const locals = func.locals.slice();
  const localOf = new Map<number, IrLocal>();
  for (const l of [...func.params, ...func.locals]) localOf.set(l.index, l);
  // The loop tree ahead of the homing walk: the header block ids decide
  // which carrier rows the RC pass's overwrite law may kill (the
  // `carrierOf` annotation below).
  const tree = loopTreeOf(oir);
  const headerBlocks = new Set<number>();
  for (const l of tree.loops) headerBlocks.add(l.header.id);
  // The carrier rows this materialization invents: a row carried from
  // another carrier row (nested loops' plumbing chains) is plumbing, not a
  // binding's own carrier — the RC pass's overwrite law kills only
  // user-binding carriers (see the `carrierOf` annotation below).
  const argSlots = new Set<number>();
  for (const v of oir.values) {
    if (v.kind !== "param") continue;
    argSlots.add(v.slot);
  }
  for (const v of oir.values) {
    if (v.kind !== "param") continue;
    // A LOOP-HEADER carrier of a USER binding — its carried slot is a
    // pre-existing row (never another carrier row) and its block is a loop
    // header — is annotated `carrierOf`: the RC pass's overwrite law reads
    // it to kill the carried value at the binding's own overwrite store
    // instead of at the carrier's frame-end drop — the release-point law
    // the spec states ("the release point is the value's LAST USE") and
    // the drop-hook timing the 20k-chain pin holds. Everything else stays
    // unannotated: an if-join's carrier row feeds the join's continuation
    // (and the enclosing loop's latch rotation) — the code after the join
    // still reads it, so a kill at the overwrite store would release a
    // live value (the inflate.emitSymbols divergence the first, wider
    // spelling hit); a carrier of a carrier that is not itself a header
    // carrier is the same plumbing under another name.
    const carrierOf =
      v.heap && headerBlocks.has(v.block.id) && !argSlots.has(v.carriedSlot!) ? v.carriedSlot : undefined;
    // A pass that invents block-argument-adjacent slots densifies the
    // table first — the row exists, the push would duplicate it. The
    // guard is inert for construction-only forms (a fresh argument slot
    // is never in the table there). The densified row carries the
    // annotation in place (the copy replaces the row; the table is this
    // materialization's own slice, never the caller's).
    if (localOf.has(v.slot)) {
      if (carrierOf !== undefined) {
        const at = locals.findIndex((l) => l.index === v.slot);
        if (at >= 0) locals[at] = { ...locals[at]!, carrierOf };
      }
      continue;
    }
    const from = localOf.get(v.carriedSlot!);
    if (from === undefined) throw new OirBail("arg-no-local-row", `block argument slot ${v.carriedSlot} has no local table row`);
    // The fresh row copies the carried slot's type/heap facts, not its
    // ABI facts: a block argument is a compiler temporary the edges
    // store into, never a parameter (the `isParam` classifications the
    // downstream passes read would misfire on a copied row). It is NOT
    // a "temp" in the pipeline's vocabulary either — that word means
    // write-once, and an `isTemp` row here would let the cloning passes
    // (the unroller's per-copy temp renaming among them) treat the
    // carried storage as per-copy scratch and break the carry chain.
    // The one ABI fact the row KEEPS is a borrowed-receiver mark: the
    // carrier of a borrowed view is itself borrowed — rc-insert
    // initializes the row to its borrowed state, the edge stores are
    // non-owning rebinds, and the frame end releases nothing.
    locals.push({
      ...from,
      index: v.slot,
      name: `oir$arg${v.id}`,
      isParam: false,
      isTemp: false,
      ...(carrierOf !== undefined ? { carrierOf } : {}),
    });
  }
  // Heap block-argument rows need their HOMING record before any edge
  // store. The edge stores are often the slot's first write, and when
  // the first write sits inside an if arm (or any nested frame) rc-insert
  // homes the slot in THAT frame and its frame-end drop releases the
  // carried value while the join still reads it — the contract the
  // inliner already obeys by declaring every region carrier before its
  // region. A function-entry uninitialized declare homes every heap
  // argument in the function frame: zero runtime code, and the value
  // then lives exactly as long as its last use says.
  //
  // The one refinement the converted loops demand: a carrier whose JOIN
  // sits inside a loop's BODY chain is an iteration-local value — its
  // every write happens inside the body, and the value dies with the
  // iteration (the next iteration's arms store a fresh one before any
  // read). Homed in the function frame, rc-insert's loop discipline
  // never sees the second iteration's overwrite (the single body walk
  // walks the join's stores with the loop-entry state, where the row is
  // still uninit) and the per-iteration value leaks: the row is dropped
  // once at the function end, never per iteration. Homing the row at the
  // loop's BODY HEAD puts the declare inside the body's frame, so the
  // frame-end drop releases each iteration's value and the re-home
  // (a zero write) precedes the arms' fresh stores. A carrier whose join
  // is a loop HEADER follows the same containment rule: a top-level
  // loop's header sits in no enclosing body frame, so the carrier keeps
  // the function-entry home (the pre-loop binding the legacy spelling
  // had); a NESTED loop's header sits in the enclosing loop's body frame
  // (the frame sets include nested loop headers — looptree's body-frame
  // walk), so its carrier is homed at the enclosing loop's body head: the
  // source declared the loop variable inside the enclosing iteration's
  // scope, and without the enclosing per-iteration drop the next
  // enclosing iteration's enter store overwrites the carried value
  // unreleased — one leaked string per outer iteration in toDecimalString,
  // the divergence the differential gate caught. Condition-region joins
  // keep the outer home: the cond re-runs per iteration, and a zeroing
  // re-home there would break the carry.
  const bodyHomes = new Map<number, IrInstr[]>();
  const entryHomes: IrInstr[] = [];
  for (const v of oir.values) {
    if (v.kind !== "param") continue;
    // A carrier of a GROUP row (an inline enum or struct — several wasm
    // locals under one row) homes exactly like a heap one: the lowerer's
    // own spelling declares every group row before its first store, and
    // the declared row is what makes the re-conversion's one-edge write
    // + one-edge absence join as a block argument (def vs declared-undef)
    // instead of leaving the join's env — a later live read of the row
    // would otherwise refuse the function (the twice-converted body's
    // `read-undefined` bail the bail census caught: a match's result
    // carrier read in the next arm chain's return). A scalar row needs
    // no declare — a read with no incoming definition on a plain scalar
    // is the zero-init read, the flag protocol's own law.
    const from = localOf.get(v.carriedSlot!);
    if (from === undefined) continue; // the row walk names the refusal
    if (!v.heap && groupTypeMembers(from.type) === undefined) continue;
    const join = v.block;
    // Innermost body frame containing the join (ascending set size — the
    // nesting proxy): the loop whose single iteration the join runs in.
    // A loop header's carrier follows the same rule: a TOP-LEVEL loop's
    // header is in no enclosing body frame, so its carrier keeps the
    // function-entry home (the pre-loop binding the legacy spelling had);
    // a NESTED loop's header is in the enclosing loop's body frame (the
    // frame sets carry nested loop headers), so its carrier is homed in
    // the enclosing iterated frame — the source declared the loop's
    // variable inside that iteration's scope, and the enclosing frame's
    // per-iteration drop releases each iteration's carried value.
    let home: OirBlock | undefined;
    for (const [loop, ids] of tree.bodyFrameSets) {
      if (ids.has(join.id)) {
        home = loop.bodyHead;
        break;
      }
    }
    if (home !== undefined) {
      const list = bodyHomes.get(home.id) ?? [];
      list.push({ k: "declareLocal", local: v.slot });
      bodyHomes.set(home.id, list);
    } else {
      entryHomes.push({ k: "declareLocal", local: v.slot });
    }
  }
  homePrefix = bodyHomes;
  /** The edge-store collision temps' allocator: one fresh scalar row per
   * clobbered source row, appended in position == index order (the table
   * invariant every emit-side heuristic reads). The temps are true
   * write-once plumbing — the cloning passes may rename them per copy. */
  const edgeTemps = (wasm: WasmVal): number => {
    const index = locals.length;
    locals.push({
      index,
      type: { kind: "prim", name: wasm, wasm, heap: false },
      wasm,
      heap: false,
      isParam: false,
      isTemp: true,
    });
    return index;
  };
  const body = matChain(oir, oir.entryChain, edgeTemps);
  homePrefix = undefined;
  // The hand-off move discipline (the second-read law): a heap `storeLocal`
  // IS a move (the RC discipline), so two hand-off stores of one value on
  // co-executing paths are a double move the balance verifier refuses. The
  // repair walks the materialized body with the verifier's own state model
  // and cures exactly what that model refuses: each co-executing move of
  // the colliding row reads a fresh copy spelled immediately before
  // itself, and the row itself stays intact for the read that tripped —
  // copies at the moves, never a hoisted copy whose row a loop re-owns
  // (the value must be the one the move saw). RC insertion manages every
  // copy's lifetime, so the repair must run before it.
  repairMoves(func, body, locals);
  return { body: [...entryHomes, ...body], locals };
}


/**
 * The second-read law, whole: walk the materialized body with the balance
 * verifier's OWN state model — the same slot states, the same branch and
 * loop merges (rc.ts's RcVerifier.walk is the reference implementation) —
 * and cure exactly what that model refuses: a read of a consumed row. The
 * cure is per move site: each co-executing move that consumed the row
 * reads a fresh heap temp dup'd immediately before itself (the copy holds
 * the value the move saw — a copy is never hoisted across a region that
 * re-owns the row), and the row itself stays untouched for the colliding
 * read. RC insertion (which runs after this) owns every copy's lifetime,
 * exactly as it owns the lowerer's own second-read copies. Clean bodies
 * take no copy at all: the repair only fires where the module would
 * otherwise refuse to compile.
 */
/** The repair walk's own size gate: the quadratic shape's hard decline,
 * applied to the MATERIALIZED body the walk reads. The value is the
 * repair's own measured law (the walk's per-join state unions are
 * O(arms^2) on a deep match chain — the gate's comment at the call site
 * carries the measurement and lab/results/soakmem-seal-markers.json the
 * before/after), deliberately independent of the substrate conversion's
 * per-function budget (oir/cap.ts): the conversion's cost is measured
 * near-linear through its range and its gate sits at that range's edge,
 * while THIS walk's carried-state merges are the one genuinely quadratic
 * shape in the layer — the decline here is the cure the record spelled,
 * not a share of the conversion's budget. */
const REPAIR_INSTR_CAP = 131072;

/** The body's instruction count, counted iteratively (a deep match chain
 * makes a recursive walk overflow), capped early at the repair's own gate. */
function countBodyInstrsOf(body: IrInstr[]): number {
  let n = 0;
  const stack: IrInstr[][] = [body];
  while (stack.length > 0 && n <= REPAIR_INSTR_CAP) {
    const list = stack.pop()!;
    for (const instr of list) {
      n++;
      if (n > REPAIR_INSTR_CAP) return n;
      switch (instr.k) {
        case "if":
          stack.push(instr.then, instr.else);
          break;
        case "while":
          stack.push(instr.condInstrs, instr.body);
          break;
        case "switch":
          for (const c of instr.cases) stack.push(c.body);
          stack.push(instr.fallback);
          break;
        case "blockScope":
          stack.push(instr.body);
          break;
        default:
          break;
      }
    }
  }
  return n;
}

function repairMoves(
  fnRef: Pick<IrFunc, "name" | "params" | "locals">,
  outBody: IrInstr[],
  outLocals: IrLocal[],
): void {
  // The spelling applies to a CLONE and commits only when the REAL balance
  // verifier holds it: the walk mirrors the verifier's state model, and
  // where the mirror and the verifier disagree the clone is discarded and
  // the function keeps its (honestly refused) spelling — the repair can
  // shrink the refused set, never grow it.
  const fnName = fnRef.name;
  if (repairEnvValue("RHO_REPAIR_OFF") !== undefined) return;
  const skip = repairEnvValue("RHO_REPAIR_SKIP");
  if (skip !== undefined && skip.split(",").includes(fnName)) return;
  // The walk's own size gate (REPAIR_INSTR_CAP above — the quadratic
  // shape's hard decline, the materialized body the walk reads). The
  // walk's per-join state merges carry every slot the
  // materialization has touched so far, and a deep match chain whose every
  // arm mints one heap receiver temp (the lowering's own spelling) grows
  // that carried state by one row per arm: the join unions are O(arms)
  // each, O(arms^2) across the chain (one merge per arm, the state map at
  // arm k carrying k entries), so an uncapped walk over a big chain's
  // materialized body is quadratic in the carried state. A balance-clean
  // body loses nothing to the decline (the walk found nothing to cure); a
  // body with a real second read refuses at the balance verifier after
  // rc-insert — the same loud, named refusal this repair existed to
  // preempt, and the exact behavior every pre-repair tree spelled for big
  // bodies.
  if (countBodyInstrsOf(outBody) > REPAIR_INSTR_CAP) return;
  const heap = new Set<number>(outLocals.filter((l) => l.heap).map((l) => l.index));
  if (heap.size === 0) return;
  const heapOf = (slot: number): boolean => heap.has(slot);
  let body = outBody;
  let locals = outLocals;

  type SlotState = "uninit" | "owned" | "consumed" | "maybe" | "borrowed";
  const mergeSlotState = (a: SlotState | undefined, b: SlotState | undefined): SlotState => {
    const absent = (s: SlotState | undefined): boolean => s === undefined || s === "uninit";
    if (a === undefined && b === undefined) return "consumed"; // unreachable
    if (absent(a) && b === "consumed") return "consumed";
    if (a === "consumed" && absent(b)) return "consumed";
    if (absent(a) && b === "borrowed") return "borrowed";
    if (a === "borrowed" && absent(b)) return "borrowed";
    if (absent(a) && absent(b)) return "uninit";
    if (a === undefined || b === undefined) return "maybe"; // present on one path only
    return a === b ? a : "maybe";
  };
  const mergeStates = (a: Map<number, SlotState>, b: Map<number, SlotState>): Map<number, SlotState> => {
    const merged = new Map<number, SlotState>();
    for (const [k, v] of a) merged.set(k, mergeSlotState(v, b.get(k)));
    for (const [k, v] of b) if (!merged.has(k)) merged.set(k, mergeSlotState(undefined, v));
    return merged;
  };

  // Frame contexts (the walk's own coordinates — kept for diagnostics).
  interface Ctx {
    list: IrInstr[];
    parent: Ctx | undefined;
    index: number;
  }
  /** One move site that flipped a row from a live state to consumed: the
   * chain a collision reads. `epoch` names the value region the move
   * consumed from (a re-own of the row starts the next region), so the
   * application can pick the region the colliding read actually sees — a
   * loop's entry-region moves and body-region moves may both reach one
   * consumed join, and only the last region's value is the read's. */
  interface Site {
    list: IrInstr[];
    index: number;
    src: number;
    epoch: number;
  }
  type Chains = Map<number, Site[]>;
  const cloneChains = (c: Chains): Chains => {
    const out: Chains = new Map();
    for (const [k, v] of c) out.set(k, [...v]);
    return out;
  };
  /** The union of two chains' site lists for one slot, with duplicates
   * dropped. The sides routinely share every ancestor site — both descend
   * from the same entry chains — and a plain concatenation DOUBLES that
   * shared prefix at every enclosing join: 2^depth site references on a
   * match chain deep enough (the 256+-arm string-match compile OOM this
   * union cured; the shared sites enter both sides through the entry
   * snapshots, so the duplicates carry no information). The application
   * dedupes anyway (`fixedSites` is a Set of sites), so the dedupe changes
   * nothing but the shape's size law. */
  const unionSites = (sa: Site[] | undefined, sb: Site[] | undefined): Site[] => {
    if (sa === undefined && sb === undefined) return [];
    if (sb === undefined) return [...sa!];
    if (sa === undefined) return [...sb!];
    return [...new Set([...sa, ...sb])];
  };
  /** The chains answer for a merged state: only slots whose join is solidly
   * `consumed` keep a chain (the union of both sides' sites); anything else
   * (owned, maybe, borrowed) makes the next read lawful and drops it. */
  const mergeChains = (a: Chains, b: Chains, merged: Map<number, SlotState>): Chains => {
    const out: Chains = new Map();
    for (const [slot, state] of merged) {
      if (state !== "consumed") continue;
      const sa = a.get(slot);
      const sb = b.get(slot);
      if (sa === undefined && sb === undefined) continue;
      out.set(slot, unionSites(sa, sb));
    }
    return out;
  };

  /** The colliding reads: a read of a consumed row, with the chain of move
   * sites whose copies must precede it. Sites dedupe at application.
   * `readAt` names the read's own position (diagnostics: the trace and the
   * verify throw print it, so a surviving consumed read names where). */
  const collisions: { slot: number; sites: Site[]; name: () => string; readAt: { list: IrInstr[]; index: number } }[] = [];
  let verify = false;
  /** The pre-walk's mode: the state model alone, no chains, no sites, no
   * collision records — the common function pays only the verifier's own
   * clone shape. The tracked walk runs only where the pre-walk found a
   * collision. */
  let track = false;
  let found = false;

  const slotName = (slot: number): string => locals.find((l) => l.index === slot)?.name ?? `local${slot}`;
  const wasmOf = (slot: number): WasmVal => {
    const w = locals.find((l) => l.index === slot)?.wasm;
    return w !== undefined && w !== "none" ? w : "i32";
  };
  const heapTemp = (src: number): number => {
    const from = locals.find((l) => l.index === src);
    if (from === undefined) {
      throw new OirBail("arg-no-local-row", `second-read dup source slot ${src} has no local table row`);
    }
    const t = locals.length;
    locals.push({ index: t, type: from.type, wasm: from.wasm, heap: true, isParam: false, isTemp: true });
    heap.add(t);
    return t;
  };

  interface FrameResult {
    terminated: boolean;
    sawBrk: boolean;
    hardEnd: boolean;
  }

  // The walk's maps ride boxes so a fold rebinds by reference (O(1)) —
  // the clear-and-copy shape the balance verifier cured its own quadratic
  // with; the big-body compiles cannot afford a per-branch map copy here.
  //
  // The walk is ITERATIVE — an explicit frame stack, never recursion. The
  // deep-match bodies the soak pins ride nest thousands of constructs deep
  // (a match's arm spelling carries the next match), and a recursive walk
  // of that shape overflowed the engine's call stack on the scale-tier
  // pin long before the fold the pin guards. Every frame carries its own
  // merge stage: the child walk's completion resumes the parent at the
  // stage recorded where the child was dispatched, and each stage replays
  // exactly the merge the recursion spelled (the saved entry snapshots,
  // the terminated-arm folds, the loop-carried and scope-leave merges).
  interface WalkFrame {
    list: IrInstr[];
    i: number;
    ctx: Ctx;
    leaveState: Map<number, SlotState> | undefined;
    leaveChains: Chains | undefined;
    /** The child-walk continuation: "instrs" runs the plain instruction
     * stream; every other name resumes the frame at the merge whose child
     * just completed (`childRes`). */
    stage: "instrs" | "ifThen" | "ifElse" | "whileCond" | "whileBody" | "scopeBody" | "switchArm";
    ins: IrInstr | undefined;
    entryState: Map<number, SlotState> | undefined;
    entryChains: Chains | undefined;
    thenRes: FrameResult | undefined;
    thenState: Map<number, SlotState> | undefined;
    thenChains: Chains | undefined;
    elseRes: FrameResult | undefined;
    elseState: Map<number, SlotState> | undefined;
    elseChains: Chains | undefined;
    scopeLeave: Map<number, SlotState> | undefined;
    scopeLeaveChains: Chains | undefined;
    arms: IrInstr[][] | undefined;
    armIdx: number;
    live: { s: Map<number, SlotState>; c: Chains }[] | undefined;
    allHard: boolean;
    childRes: FrameResult | undefined;
    result: FrameResult;
    done: boolean;
  }
  const walk = (
    list: IrInstr[],
    st: { m: Map<number, SlotState> },
    ch: { m: Chains },
    epochs: Map<number, number>,
    ctx: Ctx,
    leaveState: Map<number, SlotState> | undefined,
    leaveChains: Chains | undefined,
  ): FrameResult => {
    const writeSlot = (row: number): void => {
      if (!heapOf(row)) return;
      st.m.set(row, "owned");
      ch.m.delete(row);
      // A re-own starts the row's next value region.
      epochs.set(row, (epochs.get(row) ?? 0) + 1);
    };
    /** A read that consumes: record the collision when the row is consumed
     * (verify mode throws — a surviving read is a repair bug) and keep the
     * chain as it stands (this read took no value — the chain still names
     * the moves that did); a live read consumes and opens a fresh chain. */
    const readOwned = (slot: number, atList: IrInstr[], at: number): void => {
      if (!heapOf(slot)) return;
      const s = st.m.get(slot) ?? "uninit";
      if (s === "consumed") {
        if (!track) {
          found = true;
          st.m.set(slot, "consumed");
          return;
        }
        const sites = ch.m.get(slot) ?? [];
        if (verify) {
          if (repairEnvValue("RHO_REPAIR_DEBUG") !== undefined) {
            console.error(`legalize[${fnName}]: row ${slotName(slot)} still read after its move; body:`);
            dumpBody(body, "body", console.error, (s2) => slotName(s2));
          }
          throw new Error(
            `legalize[${fnName}]: the move repair left row '${slotName(slot)}' read after its move (${sites.length} chained move(s)) — the hand-off discipline broke`,
          );
        }
        collisions.push({ slot, sites, name: () => slotName(slot), readAt: { list: atList, index: at } });
        st.m.set(slot, "consumed");
        return;
      }
      if (track) {
        ch.m.set(slot, [{ list: atList, index: at, src: slot, epoch: epochs.get(slot) ?? 0 }]);
      }
      st.m.set(slot, "consumed");
    };
    /** A read that borrows (a dup, borrowed call args): the verifier
     * requires a live st.m but consumes nothing and opens no chain. */
    const borrowRead = (slot: number, atList: IrInstr[], at: number): void => {
      if (!heapOf(slot)) return;
      const s = st.m.get(slot) ?? "uninit";
      if (s === "consumed") {
        if (!track) {
          found = true;
          return;
        }
        const sites = ch.m.get(slot) ?? [];
        if (verify) {
          throw new Error(
            `legalize[${fnName}]: the move repair left row '${slotName(slot)}' read after its move (${sites.length} chained move(s)) at ${atList === body ? "root" : "child"}[${at}] — the hand-off discipline broke`,
          );
        }
        collisions.push({ slot, sites, name: () => slotName(slot), readAt: { list: atList, index: at } });
      }
    };
    const stack: WalkFrame[] = [
      {
        list,
        i: 0,
        ctx,
        leaveState,
        leaveChains,
        stage: "instrs",
        ins: undefined,
        entryState: undefined,
        entryChains: undefined,
        thenRes: undefined,
        thenState: undefined,
        thenChains: undefined,
        elseRes: undefined,
        elseState: undefined,
        elseChains: undefined,
        scopeLeave: undefined,
        scopeLeaveChains: undefined,
        arms: undefined,
        armIdx: 0,
        live: undefined,
        allHard: true,
        childRes: undefined,
        result: { terminated: false, sawBrk: false, hardEnd: false },
        done: false,
      },
    ];
    let rootResult: FrameResult | undefined;
    outer: while (stack.length > 0) {
      const f = stack[stack.length - 1]!;
      if (f.stage === "instrs") {
        instrs: while (f.i < f.list.length) {
          const ins = f.list[f.i]!;
          if (repairEnvValue("RHO_REPAIR_STEPS") !== undefined) {
            repairSteps++;
            if (repairSteps > Number(repairEnvValue("RHO_REPAIR_STEPS"))) {
              throw new Error(`repair step cap hit at ${f.ctx.list === body ? "root" : "child"}[${f.i}] ${ins.k}`);
            }
          }
          switch (ins.k) {
            case "storeLocal": {
              readOwned(ins.src, f.list, f.i);
              if (heapOf(ins.dst)) writeSlot(ins.dst);
              break;
            }
            case "declareLocal": {
              if (ins.init !== undefined) {
                readOwned(ins.init, f.list, f.i);
              }
              if (heapOf(ins.local)) {
                st.m.set(ins.local, ins.init !== undefined ? "owned" : "uninit");
                ch.m.delete(ins.local);
              }
              break;
            }
            case "drop": {
              st.m.set(ins.local, "consumed");
              ch.m.delete(ins.local);
              break;
            }
            case "dup": {
              // A retain, not a move: the verifier requires the source live but
              // consumes nothing (the copy is the point).
              borrowRead(ins.src, f.list, f.i);
              writeSlot(ins.dst);
              break;
            }
            case "return": {
              if (ins.src !== undefined) {
                readOwned(ins.src, f.list, f.i);
              }
              f.result = { terminated: true, sawBrk: false, hardEnd: true };
              f.done = true;
              break instrs;
            }
            case "brk":
              f.result = { terminated: true, sawBrk: true, hardEnd: false };
              f.done = true;
              break instrs;
            case "continue":
              f.result = { terminated: true, sawBrk: false, hardEnd: false };
              f.done = true;
              break instrs;
            case "unreachable":
              f.result = { terminated: true, sawBrk: false, hardEnd: true };
              f.done = true;
              break instrs;
            case "leaveBlock": {
              if (f.leaveState !== undefined && f.leaveChains !== undefined) {
                if (f.leaveState.size === 0) {
                  for (const [k, v] of st.m) f.leaveState.set(k, v);
                  for (const [k, v] of ch.m) f.leaveChains.set(k, [...v]);
                } else {
                  for (const [k, v] of st.m) f.leaveState.set(k, mergeSlotState(f.leaveState.get(k), v));
                  for (const [k, v] of ch.m) {
                    f.leaveChains.set(k, unionSites(f.leaveChains.get(k), v));
                  }
                }
              }
              f.result = { terminated: true, sawBrk: false, hardEnd: false };
              f.done = true;
              break instrs;
            }
            case "if": {
              f.ins = ins;
              f.entryState = new Map(st.m);
              f.entryChains = cloneChains(ch.m);
              f.stage = "ifThen";
              stack.push({
                list: ins.then,
                i: 0,
                ctx: { list: ins.then, parent: f.ctx, index: f.i },
                leaveState: undefined,
                leaveChains: undefined,
                stage: "instrs",
                ins: undefined,
                entryState: undefined,
                entryChains: undefined,
                thenRes: undefined,
                thenState: undefined,
                thenChains: undefined,
                elseRes: undefined,
                elseState: undefined,
                elseChains: undefined,
                scopeLeave: undefined,
                scopeLeaveChains: undefined,
                arms: undefined,
                armIdx: 0,
                live: undefined,
                allHard: true,
                childRes: undefined,
                result: { terminated: false, sawBrk: false, hardEnd: false },
                done: false,
              });
              continue outer;
            }
            case "while": {
              f.ins = ins;
              f.stage = "whileCond";
              stack.push({
                list: ins.condInstrs,
                i: 0,
                ctx: { list: ins.condInstrs, parent: f.ctx, index: f.i },
                leaveState: undefined,
                leaveChains: undefined,
                stage: "instrs",
                ins: undefined,
                entryState: undefined,
                entryChains: undefined,
                thenRes: undefined,
                thenState: undefined,
                thenChains: undefined,
                elseRes: undefined,
                elseState: undefined,
                elseChains: undefined,
                scopeLeave: undefined,
                scopeLeaveChains: undefined,
                arms: undefined,
                armIdx: 0,
                live: undefined,
                allHard: true,
                childRes: undefined,
                result: { terminated: false, sawBrk: false, hardEnd: false },
                done: false,
              });
              continue outer;
            }
            case "blockScope": {
              f.ins = ins;
              f.scopeLeave = new Map<number, SlotState>();
              f.scopeLeaveChains = new Map();
              f.stage = "scopeBody";
              stack.push({
                list: ins.body,
                i: 0,
                ctx: { list: ins.body, parent: f.ctx, index: f.i },
                leaveState: f.scopeLeave,
                leaveChains: f.scopeLeaveChains,
                stage: "instrs",
                ins: undefined,
                entryState: undefined,
                entryChains: undefined,
                thenRes: undefined,
                thenState: undefined,
                thenChains: undefined,
                elseRes: undefined,
                elseState: undefined,
                elseChains: undefined,
                scopeLeave: undefined,
                scopeLeaveChains: undefined,
                arms: undefined,
                armIdx: 0,
                live: undefined,
                allHard: true,
                childRes: undefined,
                result: { terminated: false, sawBrk: false, hardEnd: false },
                done: false,
              });
              continue outer;
            }
            case "switch": {
              f.ins = ins;
              f.entryState = new Map(st.m);
              f.entryChains = cloneChains(ch.m);
              f.arms = [...ins.cases.map((c) => c.body), ins.fallback];
              f.armIdx = 0;
              f.live = [];
              f.allHard = true;
              f.stage = "switchArm";
              // Each arm walks its OWN copy of the fork snapshot: an arm's
              // walk mutates the maps in place, and the next arm must never
              // inherit the previous arm's consumption (a match whose every
              // arm moves one carrier would otherwise read the sibling
              // arm's consumed state and forge a collision the executed
              // body never reaches).
              st.m = new Map(f.entryState!);
              ch.m = cloneChains(f.entryChains!);
              stack.push({
                list: f.arms[0]!,
                i: 0,
                ctx: { list: f.arms[0]!, parent: f.ctx, index: f.i },
                leaveState: undefined,
                leaveChains: undefined,
                stage: "instrs",
                ins: undefined,
                entryState: undefined,
                entryChains: undefined,
                thenRes: undefined,
                thenState: undefined,
                thenChains: undefined,
                elseRes: undefined,
                elseState: undefined,
                elseChains: undefined,
                scopeLeave: undefined,
                scopeLeaveChains: undefined,
                arms: undefined,
                armIdx: 0,
                live: undefined,
                allHard: true,
                childRes: undefined,
                result: { terminated: false, sawBrk: false, hardEnd: false },
                done: false,
              });
              continue outer;
            }
            default: {
              // The leaves: the consume sites the verifier refuses on, each with
              // its per-occurrence copy writer; the writes re-own their rows.
              switch (ins.k) {
                case "concatN":
                  for (let p = 0; p < ins.pieces.length; p++) {
                    const at = p;
                    readOwned(ins.pieces[at]!, f.list, f.i);
                  }
                  writeSlot(ins.dst);
                  break;
                case "allocStruct":
                  for (let fl = 0; fl < ins.fields.length; fl++) {
                    const at = fl;
                    readOwned(ins.fields[at]!.src, f.list, f.i);
                  }
                  writeSlot(ins.dst);
                  break;
                case "allocEnum":
                case "enumInit":
                  for (let fl = 0; fl < ins.payloads.length; fl++) {
                    const at = fl;
                    readOwned(ins.payloads[at]!.src, f.list, f.i);
                  }
                  writeSlot(ins.dst);
                  break;
                case "allocClosure":
                  for (let fl = 0; fl < ins.captures.length; fl++) {
                    const at = fl;
                    readOwned(ins.captures[at]!.src, f.list, f.i);
                  }
                  writeSlot(ins.dst);
                  break;
                case "allocDyn":
                  readOwned(ins.payload, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "binop":
                  readOwned(ins.lhs, f.list, f.i);
                  readOwned(ins.rhs, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "unop":
                case "convert":
                case "reinterpret":
                  readOwned(ins.src, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "convertInt":
                case "loadPacked":
                case "simdSplat":
                case "simdExtractLane":
                  writeSlot(ins.dst);
                  break;
                case "loadLocal":
                  // The lowerer's scratch-copy spelling: a heap destination is
                  // re-owned by the load. A HEAP source is rewritten by the
                  // insert pass into the dup — a live read of the row — so a
                  // consumed row read through it collides exactly like a dup.
                  // A borrowed read names a non-owning view — no ownership.
                  if (ins.borrow === true) {
                    if (heapOf(ins.src)) st.m.set(ins.dst, "borrowed");
                  } else {
                    borrowRead(ins.src, f.list, f.i);
                    writeSlot(ins.dst);
                  }
                  break;
                case "simdReplaceLane":
                  readOwned(ins.value, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "simdBitSelect":
                  readOwned(ins.a, f.list, f.i);
                  readOwned(ins.b, f.list, f.i);
                  readOwned(ins.mask, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "simdShuffle":
                  readOwned(ins.a, f.list, f.i);
                  readOwned(ins.b, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "storeField":
                  readOwned(ins.src, f.list, f.i);
                  break;
                case "loadField":
                case "loadPayload":
                  if (ins.borrowed === true) st.m.set(ins.dst, "borrowed");
                  else writeSlot(ins.dst);
                  break;
                case "groupInit":
                  for (let fl = 0; fl < ins.fields.length; fl++) {
                    const at = fl;
                    readOwned(ins.fields[at]!.src, f.list, f.i);
                  }
                  writeSlot(ins.dst);
                  break;
                case "groupGet":
                case "groupSet":
                  readOwned(ins.src, f.list, f.i);
                  writeSlot(ins.dst);
                  break;
                case "call": {
                  if (ins.func === "rho_raw_bytes_ptr" || ins.func === "rho_raw_bytes_ptr_b") {
                    for (let a = 0; a < ins.args.length; a++) {
                      const at = a;
                      borrowRead(ins.args[at]!, f.list, f.i);
                    }
                  } else if (ins.borrowArgs === true) {
                    for (let a = 0; a < ins.args.length; a++) {
                      const at = a;
                      borrowRead(ins.args[at]!, f.list, f.i);
                    }
                  } else {
                    if (ins.borrowRecv === true && ins.args.length > 0) {
                      borrowRead(ins.args[0]!, f.list, f.i);
                    }
                    for (let a = ins.borrowRecv === true ? 1 : 0; a < ins.args.length; a++) {
                      const at = a;
                      readOwned(ins.args[at]!, f.list, f.i);
                    }
                  }
                  if (ins.dst !== undefined) {
                    if (ins.borrowResult === true && heapOf(ins.dst)) st.m.set(ins.dst, "borrowed");
                    else writeSlot(ins.dst);
                  }
                  break;
                }
                case "callIndirect": {
                  if (ins.borrowRecv === true) {
                    borrowRead(ins.callee, f.list, f.i);
                  } else {
                    readOwned(ins.callee, f.list, f.i);
                  }
                  for (let a = 0; a < ins.args.length; a++) {
                    const at = a;
                    readOwned(ins.args[at]!, f.list, f.i);
                  }
                  if (ins.dst !== undefined) writeSlot(ins.dst);
                  break;
                }
                case "closureKeepAlive":
                  borrowRead(ins.src, f.list, f.i);
                  break;
                default:
                  break;
              }
              break;
            }
          }
          f.i++;
        }
        if (!f.done) {
          // The list fell through: control continues after it.
          f.result = { terminated: false, sawBrk: false, hardEnd: false };
          f.done = true;
        }
      } else {
        // A child frame completed; replay the merge the recursion spelled.
        const res = f.childRes!;
        switch (f.stage) {
          case "ifThen": {
            const ins = f.ins as Extract<IrInstr, { k: "if" }>;
            f.thenRes = res;
            f.thenState = new Map(st.m);
            f.thenChains = cloneChains(ch.m);
            st.m = f.entryState!;
            ch.m = f.entryChains!;
            if (ins.else.length > 0) {
              f.stage = "ifElse";
              stack.push({
                list: ins.else,
                i: 0,
                ctx: { list: ins.else, parent: f.ctx, index: f.i },
                leaveState: undefined,
                leaveChains: undefined,
                stage: "instrs",
                ins: undefined,
                entryState: undefined,
                entryChains: undefined,
                thenRes: undefined,
                thenState: undefined,
                thenChains: undefined,
                elseRes: undefined,
                elseState: undefined,
                elseChains: undefined,
                scopeLeave: undefined,
                scopeLeaveChains: undefined,
                arms: undefined,
                armIdx: 0,
                live: undefined,
                allHard: true,
                childRes: undefined,
                result: { terminated: false, sawBrk: false, hardEnd: false },
                done: false,
              });
              continue outer;
            }
            f.elseRes = { terminated: false, sawBrk: false, hardEnd: false };
            f.elseState = new Map(f.entryState!);
            f.elseChains = cloneChains(f.entryChains!);
            // fall through to the merge below
            const thenRes = f.thenRes!;
            if (thenRes.terminated && f.elseRes.terminated) {
              st.m = f.entryState!;
              ch.m = f.entryChains!;
              f.result = { terminated: true, sawBrk: false, hardEnd: thenRes.hardEnd && f.elseRes.hardEnd };
              f.done = true;
            } else {
              let mergedState: Map<number, SlotState>;
              let mergedChains: Chains;
              if (thenRes.terminated) {
                mergedState = f.elseState!;
                mergedChains = f.elseChains!;
              } else if (f.elseRes.terminated) {
                mergedState = f.thenState!;
                mergedChains = f.thenChains!;
              } else {
                mergedState = mergeStates(f.thenState!, f.elseState!);
                mergedChains = mergeChains(f.thenChains!, f.elseChains!, mergedState);
              }
              st.m = mergedState;
              ch.m = mergedChains;
              f.stage = "instrs";
              f.i++;
            }
            break;
          }
          case "ifElse": {
            f.elseRes = res;
            f.elseState = new Map(st.m);
            f.elseChains = cloneChains(ch.m);
            const thenRes = f.thenRes!;
            const elseRes = f.elseRes!;
            if (thenRes.terminated && elseRes.terminated) {
              st.m = f.entryState!;
              ch.m = f.entryChains!;
              f.result = { terminated: true, sawBrk: false, hardEnd: thenRes.hardEnd && elseRes.hardEnd };
              f.done = true;
            } else {
              let mergedState: Map<number, SlotState>;
              let mergedChains: Chains;
              if (thenRes.terminated) {
                mergedState = f.elseState!;
                mergedChains = f.elseChains!;
              } else if (elseRes.terminated) {
                mergedState = f.thenState!;
                mergedChains = f.thenChains!;
              } else {
                mergedState = mergeStates(f.thenState!, f.elseState!);
                mergedChains = mergeChains(f.thenChains!, f.elseChains!, mergedState);
              }
              st.m = mergedState;
              ch.m = mergedChains;
              f.stage = "instrs";
              f.i++;
            }
            break;
          }
          case "whileCond": {
            // The cond child's own result is ignored — the recursion never
            // read it (a while's condition region cannot leave the loop).
            // The entry snapshot rides the state the cond walk left, and
            // the body child walks from that same state.
            f.entryState = new Map(st.m);
            f.entryChains = cloneChains(ch.m);
            f.stage = "whileBody";
            const w = f.ins as Extract<IrInstr, { k: "while" }>;
            stack.push({
              list: w.body,
              i: 0,
              ctx: { list: w.body, parent: f.ctx, index: f.i },
              leaveState: undefined,
              leaveChains: undefined,
              stage: "instrs",
              ins: undefined,
              entryState: undefined,
              entryChains: undefined,
              thenRes: undefined,
              thenState: undefined,
              thenChains: undefined,
              elseRes: undefined,
              elseState: undefined,
              elseChains: undefined,
              scopeLeave: undefined,
              scopeLeaveChains: undefined,
              arms: undefined,
              armIdx: 0,
              live: undefined,
              allHard: true,
              childRes: undefined,
              result: { terminated: false, sawBrk: false, hardEnd: false },
              done: false,
            });
            continue outer;
          }
          case "whileBody": {
            const bodyRes = res;
            if (!bodyRes.terminated || bodyRes.sawBrk) {
              // The loop-carried merge: the join of the zero-iteration path
              // (the entry) and the fall-through (the body's exit) — the same
              // fold the balance verifier and the insert pass both compute,
              // break paths included.
              const mergedState = mergeStates(f.entryState!, st.m);
              const mergedChains = mergeChains(f.entryChains!, ch.m, mergedState);
              st.m = mergedState;
              ch.m = mergedChains;
              f.stage = "instrs";
              f.i++;
            } else {
              st.m = f.entryState!;
              ch.m = f.entryChains!;
              f.result = { terminated: true, sawBrk: false, hardEnd: bodyRes.hardEnd };
              f.done = true;
            }
            break;
          }
          case "scopeBody": {
            const bodyRes = res;
            const scopeLeave = f.scopeLeave!;
            const scopeLeaveChains = f.scopeLeaveChains!;
            if (scopeLeave.size > 0) {
              if (bodyRes.terminated) {
                st.m = scopeLeave;
                ch.m = scopeLeaveChains;
              } else {
                for (const [k, v] of scopeLeave) st.m.set(k, mergeSlotState(v, st.m.get(k)));
                const mergedChains = mergeChains(scopeLeaveChains, ch.m, st.m);
                ch.m.clear();
                for (const [k, v] of mergedChains) ch.m.set(k, [...v]);
              }
              f.stage = "instrs";
              f.i++;
            } else if (bodyRes.terminated) {
              // No leave-block path and the body terminated: control never
              // lands after the block.
              f.result = { terminated: true, sawBrk: false, hardEnd: bodyRes.hardEnd };
              f.done = true;
            } else {
              f.stage = "instrs";
              f.i++;
            }
            break;
          }
          case "switchArm": {
            if (!res.terminated) {
              f.live!.push({ s: new Map(st.m), c: cloneChains(ch.m) });
              f.allHard = false;
            } else if (!res.hardEnd) {
              f.allHard = false;
            }
            f.armIdx++;
            const arms = f.arms!;
            if (f.armIdx < arms.length) {
              st.m = new Map(f.entryState!);
              ch.m = cloneChains(f.entryChains!);
              stack.push({
                list: arms[f.armIdx]!,
                i: 0,
                ctx: { list: arms[f.armIdx]!, parent: f.ctx, index: f.i },
                leaveState: undefined,
                leaveChains: undefined,
                stage: "instrs",
                ins: undefined,
                entryState: undefined,
                entryChains: undefined,
                thenRes: undefined,
                thenState: undefined,
                thenChains: undefined,
                elseRes: undefined,
                elseState: undefined,
                elseChains: undefined,
                scopeLeave: undefined,
                scopeLeaveChains: undefined,
                arms: undefined,
                armIdx: 0,
                live: undefined,
                allHard: true,
                childRes: undefined,
                result: { terminated: false, sawBrk: false, hardEnd: false },
                done: false,
              });
              continue outer;
            }
            if (f.live!.length === 0) {
              st.m = f.entryState!;
              ch.m = f.entryChains!;
              f.result = { terminated: true, sawBrk: false, hardEnd: f.allHard };
              f.done = true;
            } else {
              let acc = f.live![0]!;
              for (let m = 1; m < f.live!.length; m++) {
                const mergedState = mergeStates(acc.s, f.live![m]!.s);
                const mergedChains = mergeChains(acc.c, f.live![m]!.c, mergedState);
                acc = { s: mergedState, c: mergedChains };
              }
              st.m = acc.s;
              ch.m = acc.c;
              f.stage = "instrs";
              f.i++;
            }
            break;
          }
          default:
            break;
        }
      }
      if (f.done) {
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent === undefined) {
          rootResult = f.result;
        } else {
          parent.childRes = f.result;
        }
      }
    }
    return rootResult ?? { terminated: false, sawBrk: false, hardEnd: false };
  };
  // Pass 0 — the state model alone: a function with no consumed read pays
  // the walk and nothing else. Pass 1 re-walks with the chain tracking
  // (maps, sites, collision records) only where pass 0 found a collision.
  const trace = repairEnvValue("RHO_REPAIR_TRACE") !== undefined;
  walk(body, { m: new Map() }, { m: new Map() }, new Map(), { list: body, parent: undefined, index: -1 }, undefined, undefined);
  if (found) {
    track = true;
    walk(body, { m: new Map() }, { m: new Map() }, new Map(), { list: body, parent: undefined, index: -1 }, undefined, undefined);
    if (trace) {
      for (const col of collisions) {
        const siteText = col.sites
          .map((s) => {
            const ins = s.list[s.index]!;
            return `${ins.k}@${s.list === body ? "root" : "child"}[${s.index}]`;
          })
          .join(", ");
        const read = `${col.readAt.list === body ? "root" : "child"}[${col.readAt.index}] ${col.readAt.list[col.readAt.index]?.k}`;
        console.error(`repair[${fnName}]: row ${col.name()} chain=${col.sites.length} [${siteText}] read at ${read}`);
      }
    }
  }

  // The application: every chained move site reads a fresh copy spelled
  // immediately before itself (the copy holds the value the move saw), and
  // the colliding reads keep their own source: the row survives the chain
  // un-moved for them. RC insertion owns every copy's lifetime (it runs
  // after this). Insertions splice per list, highest index first, so the
  // recorded positions never shift under each other; a site two collisions
  // share is copied once.
  if (collisions.length > 0) {
    // A collision with no chain is a read of a row that was DROPPED, not
    // moved (a drop consumes without a chain) — a use-after-drop the
    // repair cannot cure by re-spelling moves, and one the balance
    // verifier reports as the honest refusal. Leave the function alone.
    if (collisions.some((col) => col.sites.length === 0)) return;
    // The re-establish law: the colliding read must find the row owned,
    // holding the value the chained moves took. Every chained move keeps
    // its own spelling and is bracketed by copies of the row's value —
    // an initialized declare moves a fresh copy into the row before the
    // move (the move transfers that copy — the same object — out again)
    // and a second copy moves into the row after it (the row is owned
    // again for the colliding read and any later chain). The row's VALUE
    // never changes; the copies are of the value the move saw, and RC
    // insertion, running after this, owns every lifetime the brackets
    // spell (the overwritten original's defensive drop, the copies'
    // frame-end drops). Sites dedupe across collisions: a site two reads
    // share is bracketed once. The initialized-declare spelling (not a
    // store) is load-bearing: a store into a live row trips the insert
    // pass's overwrite law — the defensive drop PLUS the null re-home —
    // and the row reads uninit at the move; the initialized declare
    // moves the copy in and leaves the row owned.
    const fixedSites = new Set<Site>();
    for (const col of collisions) {
      for (const site of col.sites) fixedSites.add(site);
    }
    const splices = new Map<IrInstr[], { index: number; instrs: IrInstr[] }[]>();
    for (const site of fixedSites) {
      const post = heapTemp(site.src);
      const bucket = splices.get(site.list) ?? [];
      bucket.push({
        index: site.index,
        instrs: [{ k: "dup", dst: post, src: site.src }],
      });
      bucket.push({
        index: site.index + 1,
        instrs: [{ k: "declareLocal", local: site.src, init: post }],
      });
      splices.set(site.list, bucket);
    }
    for (const [sList, bucket] of splices) {
      bucket.sort((a, b) => b.index - a.index);
      for (const entry of bucket) sList.splice(entry.index, 0, ...entry.instrs);
    }
    // Pass 2 — the model over the repaired body; a surviving consumed read
    // throws (the repair's own bug, never a silent refusal).
    verify = true;
    walk(body, { m: new Map() }, { m: new Map() }, new Map(), { list: body, parent: undefined, index: -1 }, undefined, undefined);
    // The REAL verdict gates the commit. The pre-insert body trips the
    // insert pass's own contract diagnostics (a heap `loadLocal` "should
    // be a dup" — the rewrite hasn't run); those name the rewrite
    // schedule, not the balance law, so they don't veto. Every balance
    // refusal does.
    const verdict = verifyFunctionBalance({ ...fnRef, body, locals } as IrFunc);
    if (!verdict.ok && !verdict.diagnostics.every((d) => d.message.includes("survived rc-insert"))) return;
    outBody.length = 0;
    outBody.push(...body);
    outLocals.length = 0;
    outLocals.push(...locals);
  }
}


/** The per-block homing prefixes the current materialization spells before
 * a block's own instructions (the loop-body-head homes — see
 * legalizeOir). Undefined outside a legalize call. */
let homePrefix: Map<number, IrInstr[]> | undefined;

/** The raw instruction kinds whose destination the direct store may
 * patch: the scalar producers the emitter spells with one destination
 * field. Calls are refused (their results are usually heap values and
 * the store-with-call adjacency is RC-adjacent too), copies add
 * nothing, and everything else has no destination at all. */
function patchableDst(raw: IrInstr): boolean {
  switch (raw.k) {
    case "const":
    case "binop":
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
      return true;
    default:
      return false;
  }
}

/** The direct store's decision, taken BEFORE the handing block's
 * instructions materialize (the patch works by giving the defining
 * instruction the carried row as its destination, and the instruction
 * has already spelled itself by the time the edge store would run).
 * Fired only for a back edge or a structured join: a while-enter edge's
 * def can sit far from the edge and a brk edge's carrier routing is its
 * own contract (the spills stay spelled).
 *
 * The conditions, each one of them load-bearing:
 * - the hand-off value is a scalar (`heap` carriers keep the store —
 *   rc-insert reads the store as the carrier's write);
 * - it is defined by a live patchable instruction IN THE HANDING BLOCK
 *   (a def from an outer block would have to move, and moving an
 *   instruction across anything is not a legalizer's business);
 * - no live instruction between the def and the edge WRITES the carried
 *   row (a second write would reorder a store past a store) and none
 *   READS it either. The read refusal is the GVN's doing made visible:
 *   the commoning can move the hand-off's def IDENTITY to an earlier
 *   instruction (the shift loop's `j - 1` hand-off commons against the
 *   `a.get(j - 1)` index computation defined several instructions
 *   earlier), and the patch follows the def — writing the carried row at
 *   the def's position would reorder the carrier's write past the
 *   instructions between it and the edge whose operands still name the
 *   carried row for the OLD value (`a.set(j, ...)` reads j's row). A read
 *   of the row by the def's own value is fine — the def's new readers
 *   want exactly the patched row — so only foreign operands refuse.
 * The patch then retargets the value's slot: every later reader of the
 * value — the header's condition, the join's continuation, the other
 * operands reading it — already looks at that row, and the materializer
 * spells the def's destination from it. */
/** The slots the loop's own condition region reads — the rows the
 * downstream loop matchers read as the induction. Computed off the
 * pre-loop hand-off's enter structure (the same skeleton the while
 * emission walks); undefined when the edge's successor is not a loop
 * header (only the enter edge's pred names the loop). */
function condReadsOf(edge: OirEdge): Set<number> | undefined {
  const pt = edge.succ.edgesIn.find((e) => e.flow === "enter")?.pred.term;
  if (pt === null || pt === undefined || pt.k !== "jump" || pt.enter?.kind !== "while") {
    return undefined;
  }
  const chain = pt.enter.condChain ?? [pt.enter.header];
  const reads = new Set<number>();
  for (const b of chain) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (const o of s.operands) reads.add(o.slot);
    }
  }
  return reads;
}

function tryDirectStore(edge: OirEdge, p: OirValue, arg: OirValue, spillRows: Set<number> | undefined): boolean {
  if (edge.flow !== "latch" && edge.flow !== "fall") return false;
  if (p.heap || arg.heap) return false;
  // The condition-scoped law: only a row the loop's own condition names
  // (the induction the matchers read) takes the direct store. The
  // condition region's reads come off the pre-loop hand-off's enter
  // structure — the same skeleton the while emission walks.
  const condReads = condReadsOf(edge);
  if (condReads === undefined || !condReads.has(p.slot)) return false;
  if (arg.kind !== "instr" || arg.instr === undefined || arg.instr.dead) return false;
  const def = arg.instr;
  if (def.block !== edge.pred) return false;
  if (!patchableDst(def.raw)) return false;
  if (!handOffSpanClean(edge, p, arg, def)) return false;
  // The instrumented build's step sites: the patch retargets the def's own
  // row to the carrier's, leaving the old row written nowhere — and a site
  // whose snapshot names that row spills it at the park (the panel reading
  // the stale zero instead of the induction's value). A named row keeps
  // the plain edge-store spelling: the def stays on its own row above the
  // park, the carrier takes the value at the edge. Release bodies carry no
  // sites, so the set is absent and the guard never fires.
  if (spillRows !== undefined && spillRows.has(arg.slot)) return false;
  arg.slot = p.slot;
  return true;
}

/** The hand-off span law the early store and the direct store share: no
 * live instruction between the def and the edge may write the carried row
 * (a second write would reorder a store past a store) or READ it either —
 * a foreign operand naming the row reads the OLD value, and both spellings
 * make the new value visible earlier. The def's own value reading the row
 * is fine — its new readers want exactly the new value. The edge's own
 * hand-offs: another argument or a carrier spill naming the carried row
 * refuses the same way. */
function handOffSpanClean(edge: OirEdge, p: OirValue, arg: OirValue, def: OirInstr): boolean {
  const from = def.block.instrs.indexOf(def);
  for (let j = from + 1; j < def.block.instrs.length; j++) {
    const s = def.block.instrs[j]!;
    if (s.dead) continue;
    if (s.dst !== null && s.dst.slot === p.slot) return false;
    if (s.dst2 !== undefined && s.dst2.slot === p.slot) return false;
    for (const o of s.operands) {
      if (o.slot === p.slot) return false;
    }
  }
  for (let i = 0; i < edge.succ.params.length; i++) {
    const other = edge.args[i]!;
    if (other !== arg && other.slot === p.slot) return false;
  }
  for (const s of edge.spill ?? []) {
    if (s.src !== arg && s.src.slot === p.slot) return false;
  }
  return true;
}

/** The early hand-off store: a non-condition carrier's hand-off whose
 * value is a live scalar def IN THE HANDING BLOCK spells its edge store
 * right after the def, in the block's own instruction stream, instead of
 * at the edge. The same no-intervening-write/read law the direct store
 * runs makes the move exact, and the spelling is the lowerer's own
 * statement-order shape: the accumulator's write sits with its
 * computation (`acc = acc + product` stores where the add is) and the
 * loop's counter step stays the body's LAST instruction — the position
 * the counting proof, the LCG rewrite, the counting-loop unroll and the
 * pre-sizing rewrite all read. At the edge the store landed AFTER the
 * step on every loop with an accumulator (the edge stores spell in
 * argument order) and every one of those laws refused the loop.
 * Heap carriers keep the edge store (rc-insert reads the carrier's
 * write there, and the frame the store lands in is the store's homing
 * frame — the def's block IS the edge's pred, so the frame is the same;
 * the heap refusal keeps that contract explicit). */
function tryEarlyStore(edge: OirEdge, p: OirValue, arg: OirValue): { def: OirInstr; store: IrInstr } | undefined {
  if (edge.flow !== "latch" && edge.flow !== "fall") return undefined;
  if (p.heap || arg.heap) return undefined;
  if (arg.kind !== "instr" || arg.instr === undefined || arg.instr.dead) return undefined;
  const def = arg.instr;
  if (def.block !== edge.pred) return undefined;
  if (!handOffSpanClean(edge, p, arg, def)) return undefined;
  return { def, store: { k: "storeLocal", dst: p.slot, src: arg.slot, wasm: p.type } };
}

/** The slot stores one edge's hand-offs before its terminator: the
 * successor's block arguments, plus a brk edge's carrier spills (the
 * loop-exit values the brk path hands through the header's argument
 * rows — see the construction's exit routing in form.ts). A hand-off
 * the direct store took spells nothing (its value already lives in the
 * carried row), and an UNDEF hand-off — the declared-uninitialized
 * slot's value, present in the env from its homing declare — stores
 * nothing either: the store would read a row no path wrote, and the
 * reads of the carrier row sit only where the checker's definite
 * assignment guarantees the carried value was stored.
 *
 * The zero-init reads are the one undef whose hand-offs DO spell: their
 * meaning is "read the row itself" (the wasm local's zero-init law — a
 * scalar row holds the writing paths' stores and the zero on the paths
 * that never wrote), so the hand-off spells the row copy and the join's
 * continuation reads exactly that. Skipping the copy loses the row's
 * content behind the join — the twice-converted bodies meet this shape
 * where the first legalize's declared-uninit skips left a row stored on
 * one incoming path only: the second conversion's non-uniform-join
 * recovery reads it zero-init and hands the read across the next join,
 * and an unmarked skip turned the hand-off into a zero the first
 * round-trip never spelled. */
function emitEdgeStores(edge: OirEdge, out: IrInstr[], skipEarly: Set<OirValue> | undefined, temps: ((wasm: WasmVal) => number) | undefined): void {
  /** The hand-offs this edge spells, in spelling order: the argument
   * stores first (argument order), then the brk carriers' spills. */
  const spelled: { dst: number; src: number; wasm: WasmVal; heap: boolean }[] = [];
  for (let i = 0; i < edge.succ.params.length; i++) {
    const p = edge.succ.params[i]!;
    const arg = edge.args[i]!;
    if (arg === p || arg.slot === p.slot) continue; // the identity hand-off stores nothing
    if (arg.kind === "undef" && arg.zeroInit !== true) continue; // the declared-uninit slot stores nothing
    if (skipEarly?.has(arg)) continue; // the early store spelled it in the block's stream
    spelled.push({ dst: p.slot, src: arg.slot, wasm: p.type, heap: p.heap || arg.heap });
  }
  for (const s of edge.spill ?? []) {
    if (s.src.kind === "undef" && s.src.zeroInit !== true) continue;
    spelled.push({ dst: s.dst.slot, src: s.src.slot, wasm: s.dst.type, heap: s.dst.heap || s.src.heap });
  }
  /** A hand-off whose SOURCE row another hand-off on this same edge
   * writes must read the row before that store clobbers it — the store
   * spells against rows, so `n ← n - 1` followed by `acc ← n` (the tail
   * call's rebind, the second hand-off's value BEING the loop's own n)
   * would read the updated row and hand the new value where the source
   * program passed the old one. The direct and early stores refuse this
   * shape at their span law (a foreign hand-off naming the carried row),
   * so the hazard is the plain spelling's own order: the source row
   * loads into a fresh scalar temp before ANY store on this edge spells,
   * and the hand-off stores from the temp. Heap carriers keep the
   * row-read spelling whole (their move law spells against rows, and a
   * heap value never dissolves into a param-kind hand-off — its plumbing
   * materializes, so its edge argument rides a temp row already). */
  const dstRows = new Set<number>(spelled.map((s) => s.dst));
  const tempOf = new Map<number, number>();
  if (temps !== undefined) {
    for (const s of spelled) {
      if (s.heap) continue;
      if (!dstRows.has(s.src) || tempOf.has(s.src)) continue;
      tempOf.set(s.src, temps(s.wasm));
    }
    for (const [row, temp] of tempOf) {
      out.push({ k: "loadLocal", dst: temp, src: row, wasm: spelled.find((s) => s.src === row)!.wasm });
    }
  }
  for (const s of spelled) {
    out.push({ k: "storeLocal", dst: s.dst, src: tempOf.get(s.src) ?? s.src, wasm: s.wasm });
  }
}


/** Materialize one SSA instruction back to MIR: the original spelling
 * with the operand slots patched to the values' slots. Every modeled
 * kind — the pure set the rewrites read AND every opaque leaf — spells
 * here; the leaf's operands patch exactly the raw fields the
 * construction read them from. */
function matInstr(s: OirInstr): IrInstr | null {
  if (s.dead) return null;
  const raw = s.raw;
  const op = (i: number): number => s.operands[i]!.slot;
  switch (raw.k) {
    case "binop":
      return { ...raw, dst: s.dst!.slot, lhs: op(0), rhs: op(1) };
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
    case "loadLocal":
      return { ...raw, dst: s.dst === null ? raw.dst : s.dst.slot, src: op(0) };
    case "dup":
      return { ...raw, dst: s.dst!.slot, src: op(0) };
    case "storeLocal":
      return { ...raw, dst: s.dst!.slot, src: op(0) };
    case "declareLocal":
      // The uninitialized spelling carries no init operand (the slot's
      // homing record); the initialized one is the move.
      return s.operands.length > 0
        ? { ...raw, local: s.dst!.slot, init: op(0) }
        : { ...raw, local: s.dst!.slot };
    case "drop":
    case "dropGuarded":
    case "dropFieldGuarded":
      return { ...raw, local: op(0) };
    case "const":
    case "constAddr":
    case "loadStaticString":
      return { ...raw, dst: s.dst!.slot };
    case "call": {
      const patched = { ...raw, args: s.operands.map((o) => o.slot) };
      if (s.dst !== null) patched.dst = s.dst.slot;
      if (s.dst2 !== undefined && raw.dst2 !== undefined) patched.dst2 = s.dst2.slot;
      // The step-hook site's slot-to-row snapshot rides the emitted call:
      // the emitter spills the live rows, not the metadata's lowering-era
      // slots (see the conversion's stamp in form.ts).
      if (s.debugStepRows !== undefined) patched.debugStepRows = s.debugStepRows;
      return patched;
    }
    case "callIndirect": {
      const patched = { ...raw, callee: op(0), slot: op(1), args: s.operands.slice(2).map((o) => o.slot) };
      if (s.dst !== null) patched.dst = s.dst.slot;
      return patched;
    }
    case "concatN":
      return { ...raw, dst: s.dst!.slot, pieces: s.operands.map((o) => o.slot) };
    case "allocStruct":
      return { ...raw, dst: s.dst!.slot, fields: raw.fields.map((f, i) => ({ ...f, src: op(i) })) };
    case "allocEnum":
      return { ...raw, dst: s.dst!.slot, payloads: raw.payloads.map((p, i) => ({ ...p, src: op(i) })) };
    case "enumInit":
      return { ...raw, dst: s.dst!.slot, payloads: raw.payloads.map((p, i) => ({ ...p, src: op(i) })) };
    case "allocClosure":
      return { ...raw, dst: s.dst!.slot, captures: raw.captures.map((c, i) => ({ ...c, src: op(i) })) };
    case "allocDyn":
      return { ...raw, dst: s.dst!.slot, payload: op(0) };
    case "groupInit":
      return { ...raw, dst: s.dst!.slot, fields: raw.fields.map((f, i) => ({ ...f, src: op(i) })) };
    case "groupGet":
      return { ...raw, dst: s.dst!.slot, src: op(0) };
    case "groupSet":
      return { ...raw, dst: s.dst!.slot, src: op(0) };
    case "simdSplat":
    case "simdExtractLane":
      return { ...raw, dst: s.dst!.slot, src: op(0) };
    case "simdReplaceLane":
      return { ...raw, dst: s.dst!.slot, src: op(0), value: op(1) };
    case "simdBitSelect":
      return { ...raw, dst: s.dst!.slot, a: op(0), b: op(1), mask: op(2) };
    case "simdShuffle":
      return { ...raw, dst: s.dst!.slot, a: op(0), b: op(1) };
    case "enumTag":
      return { ...raw, dst: s.dst!.slot, local: op(0) };
    case "loadField":
    case "loadPayload":
      return { ...raw, dst: s.dst!.slot, local: op(0) };
    case "storeField":
      return { ...raw, local: op(0), src: op(1) };
    case "loadPacked":
      return { ...raw, dst: s.dst!.slot, addr: op(0) };
    case "storePacked":
      return { ...raw, addr: op(0), src: op(1) };
    case "dropField":
    case "dropFieldGuarded":
      return { ...raw, local: op(0) };
    case "closureKeepAlive":
      return { ...raw, src: op(0) };
    case "dupGuarded":
      // The whole-group form is verbatim (its `reg` names a guarded group
      // row the conversion materializes — the dupReg row-identity law);
      // the member form patches its source group (the tag word the guard
      // reads rides the def-use edge, exactly the `groupGet` beside it).
      return raw.src !== undefined ? { ...raw, src: op(0) } : { ...raw };
    case "dropGuarded":
      return { ...raw, local: op(0) };
    case "dupReg":
      return { ...raw };
    case "dupGuarded":
      // The whole-group bump spells verbatim; the member form patches the
      // source row exactly as the construction read it.
      return raw.src !== undefined ? { ...raw, src: op(0) } : { ...raw };
    default:
      throw new OirBail(`legalize-unmodeled:${raw.k}`, `legalize: unsupported instruction kind '${raw.k}'`);
  }
}

/* The materializer's frames. One job = one block chain into one output
 * array, walked block by block on an explicit stack; a term that spells
 * a nested construct spawns the construct's arrays as child jobs and
 * parks the node, assembling it when the children completed (the stack
 * guarantees every child finished before the parent resumes). */
interface MatJob {
  blocks: OirBlock[];
  idx: number;
  out: IrInstr[];
  /** The chain's LAST block spells its instructions but not its
   * terminator — the condition region's own end (the `while` branch
   * itself is the `while` node, never a nested spelling). */
  skipLastTerm: boolean;
  pending: { node: IrInstr; slot: (arr: IrInstr[]) => void } | null;
}

function matChain(oir: OirFunc, chain: OirBlock[], temps?: (wasm: WasmVal) => number): IrInstr[] {
  const out: IrInstr[] = [];
  const stack: MatJob[] = [{ blocks: chain, idx: 0, out, skipLastTerm: false, pending: null }];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    // A parked node assembles first: its children's chains completed and
    // their arrays are full — the node lands in this job's own output
    // before the next block's instructions.
    if (fr.pending !== null) {
      const p = fr.pending;
      fr.pending = null;
      p.slot(fr.out);
      continue;
    }
    if (fr.idx >= fr.blocks.length) {
      stack.pop();
      continue;
    }
    const b = fr.blocks[fr.idx++]!;
    const isLast = fr.idx === fr.blocks.length;
    matBlockInto(oir, b, fr, isLast && fr.skipLastTerm, stack, temps);
  }
  return out;
}

type MatTemps = (wasm: WasmVal) => number;

/** One block: the direct stores decided first (the patch retargets the
 * defining instruction's own destination), the instructions spelled,
 * then the terminator — terminal spellings land in the job's output,
 * nested constructs spawn their child jobs and park the node. */
function matBlockInto(
  oir: OirFunc,
  b: OirBlock,
  fr: MatJob,
  skipTerm: boolean,
  stack: MatJob[],
  temps?: (wasm: WasmVal) => number,
): void {
  const out = fr.out;
  const t0 = b.term;
  /** This block's early hand-off stores: the defs whose edge store spells
   * right after them in the block's own stream, and the args emitEdgeStores
   * must skip. */
  const early: { after: OirInstr; store: IrInstr }[] = [];
  const earlyArgs = new Set<OirValue>();
  if (t0 !== null && t0.k === "jump" && (t0.edge.flow === "latch" || t0.edge.flow === "fall")) {
    for (let i = 0; i < t0.edge.succ.params.length; i++) {
      const p = t0.edge.succ.params[i]!;
      const arg = t0.edge.args[i]!;
      if (arg === p) continue;
      if (tryDirectStore(t0.edge, p, arg, oir.stepSpillRows)) continue;
      const earlyHit = tryEarlyStore(t0.edge, p, arg);
      if (earlyHit !== undefined) {
        early.push({ after: earlyHit.def, store: earlyHit.store });
        earlyArgs.add(arg);
      }
    }
  }
  // This block's homing prefix (the loop-body-head carriers): the declare
  // spells before the block's own instructions, inside the body's frame.
  const prefix = homePrefix?.get(b.id);
  if (prefix !== undefined) out.push(...prefix);
  for (const s of b.instrs) {
    const m = matInstr(s);
    if (m !== null) out.push(m);
    for (const e of early) {
      if (e.after === s) out.push(e.store);
    }
  }
  if (t0 === null || skipTerm) return;
  switch (t0.k) {
    case "jump": {
      // The structured constructs' entry edges store their hand-offs
      // inside the construct's emission (the while's carrier rows'
      // initial values spell right before the node — once, not per
      // iteration); every other edge stores right here.
      if (t0.enter === undefined) emitEdgeStores(t0.edge, out, earlyArgs, temps);
      if (t0.enter?.kind === "while") {
        emitEdgeStores(t0.edge, out, undefined, temps);
        const condOut: IrInstr[] = [];
        const bodyOut: IrInstr[] = [];
        const node = emitWhileNode(t0.enter, condOut, bodyOut);
        fr.pending = { node, slot: (arr) => arr.push(node) };
        stack.push({ blocks: t0.enter.bodyChain, idx: 0, out: bodyOut, skipLastTerm: false, pending: null });
        stack.push({
          blocks: t0.enter.condChain ?? [t0.enter.header],
          idx: 0,
          out: condOut,
          skipLastTerm: true,
          pending: null,
        });
      } else if (t0.enter?.kind === "scope") {
        const bodyOut: IrInstr[] = [];
        const node: IrInstr = { k: "blockScope", body: bodyOut };
        fr.pending = { node, slot: (arr) => arr.push(node) };
        stack.push({ blocks: t0.enter.bodyChain, idx: 0, out: bodyOut, skipLastTerm: false, pending: null });
      } else if (t0.edge.flow === "brk") {
        out.push({ k: "brk" });
      } else if (t0.edge.flow === "continue") {
        out.push({ k: "continue" });
      } else if (t0.edge.flow === "leave") {
        out.push({ k: "leaveBlock" });
      }
      // "fall" and "latch" spell nothing: the structured flow continues
      // (or loops back) by construction.
      return;
    }
    case "branch": {
      if (t0.shape === "while") {
        // The loop's own branch: only the condition region's LAST block
        // carries it, and that block's term is skipped (the `while` node
        // is the spelling). Any other sighting is a broken skeleton.
        throw new OirBail("legalize-while-branch", "legalize: a loop condition branch outside its while emission");
      }
      if (t0.shape === "switch") {
        const caseOuts = t0.caseChains.map(() => [] as IrInstr[]);
        const fbOut: IrInstr[] = [];
        const node: IrInstr = {
          k: "switch",
          cond: t0.cond.slot,
          base: t0.base,
          cases: caseOuts.map((body) => ({ body })),
          fallback: fbOut,
        };
        fr.pending = { node, slot: (arr) => arr.push(node) };
        stack.push({ blocks: t0.fallbackChain, idx: 0, out: fbOut, skipLastTerm: false, pending: null });
        for (let ci = t0.caseChains.length - 1; ci >= 0; ci--) {
          stack.push({ blocks: t0.caseChains[ci]!, idx: 0, out: caseOuts[ci]!, skipLastTerm: false, pending: null });
        }
        return;
      }
      const thenOut: IrInstr[] = [];
      const elseOut: IrInstr[] = [];
      const node: IrInstr = {
        k: "if",
        cond: t0.cond.slot,
        then: thenOut,
        else: elseOut,
      };
      fr.pending = { node, slot: (arr) => arr.push(node) };
      stack.push({ blocks: t0.elseChain, idx: 0, out: elseOut, skipLastTerm: false, pending: null });
      stack.push({ blocks: t0.thenChain, idx: 0, out: thenOut, skipLastTerm: false, pending: null });
      return;
    }
    case "return": {
      out.push(t0.val !== null ? { k: "return", src: t0.val.slot } : { k: "return" });
      return;
    }
    case "unreachable": {
      out.push({ k: "unreachable" });
      return;
    }
  }
}

/** The `while` node's skeleton: the condition region materializes into
 * `condOut` (its last block's term — the loop's own branch — skipped),
 * the body chain into `bodyOut`; the node lands in the parent's list
 * after the enter edge's stores. */
function emitWhileNode(enter: Extract<OirEnter, { kind: "while" }>, condOut: IrInstr[], bodyOut: IrInstr[]): IrInstr {
  const branch = enter.branch ?? enter.header;
  const term = branch.term;
  if (term === null || term.k !== "branch" || term.shape !== "while") {
    throw new OirBail("legalize-loop-header", "legalize: a loop header without its condition branch");
  }
  return {
    k: "while",
    condInstrs: condOut,
    cond: term.cond.slot,
    body: bodyOut,
  };
}

/** The repair's debug dumper: one line per instruction with its list path
 * (gated by RHO_REPAIR_DEBUG; diagnostics only). */
function dumpBody(list: IrInstr[], path: string, out: (line: string) => void, nameOf: (slot: number) => string): void {
  for (let i = 0; i < list.length; i++) {
    const ins = list[i]!;
    const here = `${path}[${i}]`;
    const brief = (x: IrInstr): string => {
      const src = (x as { src?: number }).src;
      const dst = (x as { dst?: number }).dst;
      const init = (x as { init?: number }).init;
      const local = (x as { local?: number }).local;
      const args = (x as { args?: number[] }).args;
      const pieces = (x as { pieces?: number[] }).pieces;
      const fields = (x as { fields?: { src: number }[] }).fields;
      const name = (slot: number | undefined): string =>
        slot === undefined ? "" : `(${nameOf(slot)})`;
      return (
        `${x.k}${src !== undefined ? ` src=${src}${name(src)}` : ""}${dst !== undefined ? ` dst=${dst}${name(dst)}` : ""}` +
        `${init !== undefined ? ` init=${init}${name(init)}` : ""}${local !== undefined ? ` local=${local}${name(local)}` : ""}` +
        `${args !== undefined ? ` args=[${args.join(",")}]` : ""}${pieces !== undefined ? ` pieces=[${pieces.join(",")}]` : ""}` +
        `${fields !== undefined ? ` fields=[${fields.map((f) => f.src).join(",")}]` : ""}`
      );
    };
    out(`  ${here}: ${brief(ins)}`);
    if (ins.k === "if") {
      dumpBody(ins.then, `${here}.then`, out, nameOf);
      dumpBody(ins.else, `${here}.else`, out, nameOf);
    } else if (ins.k === "while") {
      dumpBody(ins.condInstrs, `${here}.cond`, out, nameOf);
      dumpBody(ins.body, `${here}.body`, out, nameOf);
    } else if (ins.k === "blockScope") {
      dumpBody(ins.body, `${here}.scope`, out, nameOf);
    } else if (ins.k === "switch") {
      ins.cases.forEach((c, ci) => dumpBody(c.body, `${here}.case${ci}`, out, nameOf));
      dumpBody(ins.fallback, `${here}.fb`, out, nameOf);
    }
  }
}
