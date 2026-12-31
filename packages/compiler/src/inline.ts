/**
 * User-function inlining: an IR pass between tail-recursion elimination and
 * bounds-check elision. The ENV_KINDS set below names the fn/dyn parameter
 * kinds the borrowed-env site law reads.
 *
 * Pipeline position, and why it holds:
 * - AFTER `eliminateTailRecursion`: a tail-recursive function's body is by
 *   then a wrapper `while` whose back-edges are `continue` instructions. A
 *   `continue` binds to the nearest enclosing loop at emission, so inlining
 *   code that contains one into a caller loop would redirect the back-edge
 *   into the CALLER's loop. The pass therefore refuses callees whose body
 *   carries `brk`/`continue` outside any of the callee's own `while`s (the
 *   exact shape tailrec creates), which keeps rewritten loops intact; the
 *   ordinary rho `break`/`continue` inside a callee's own loops stay inside
 *   them after mapping and remain correct. Running after tailrec also means a
 *   self-recursive callee is never re-inlined through its rewritten shape:
 *   tail-recursive functions are excluded by the call-graph cycle rule below
 *   anyway (their self-calls are `continue`s, so most have no
 *   call edges).
 * - BEFORE the bounds elision (`oir-bounds`): inlined loop bodies present the
 *   canonical counting-loop shape to the range analysis exactly like
 *   hand-written code, so element accesses inside inlined callees elide their
 *   checks too.
 * - BEFORE `insertRc`: the merged body receives its RC operations exactly
 *   like hand-written code, and `verifyRcBalance` then checks every merged
 *   function for free. The mapping preserves the pre-RC shapes rc-insert and
 *   the elision analysis match on: every instruction kind is copied 1:1 with
 *   fresh local indices, nothing is reordered, and an argument transfer
 *   becomes the `storeLocal` move rc-insert already understands (consume
 *   source, own destination) — the same law the `call` instruction it
 *   replaces follows.
 *
 * What is inlined: direct `call` instructions whose target is a known IrFunc
 * of the same merged module (generics are monomorphized, imported units are
 * flattened, closure bodies and devirtualization thunks are ordinary IrFuncs,
 * so their call sites qualify the same way). `callIndirect` sites are never
 * touched — dynamic dispatch stays dynamic. Callees that are runtime helpers
 * (not in `module.funcs`) are invisible to the pass.
 *
 * Eligibility per callee, all required:
 * 1. Not self-recursive and not on a call-graph cycle: strongly connected
 *    components are computed once per pass; only singleton SCCs without a
 *    self-edge qualify, so a function is never inlined into its own SCC
 *    chain.
 * 2. Body size (instructions counted recursively through nested block
 *    bodies, excluding `declareLocal`) <= INLINE_BODY_BUDGET, taken at
 *    PASS ENTRY: the fixpoint's own cascade grows an admitted callee past
 *    the gate mid-run (its wrapper sites splice in), and re-measuring the
 *    grown body would refuse the callee's own splice into its callers — the
 *    admission the budget made at entry would never land. The grown body
 *    stays bounded by the site-time gates (the caller's doubling cap, the
 *    global instruction budget, the declared-locals ceiling).
 * 3. No `brk`/`continue` outside the callee's own `while`s (the
 *    tail-recursion interaction above).
 * 4. A non-unit callee produces its result through `return` instructions and
 *    ends its top level with `return` or the lowerer's unreachable
 *    stack-shape filler; a site whose destination local disagrees with the
 *    callee's result arity (never produced by the lowerer) is skipped.
 *
 * Early returns and drop timing: EVERY site becomes a `blockScope` region (a
 * void Wasm block). That does two jobs. First, rc-insert homes the mapped
 * body's locals in the region's frame, so the callee's frame-end drops fire
 * at region end — the exact moment the standalone callee's frame would have
 * ended. Splicing without the region would slide those drops to the caller's
 * function exit, extending object lifetimes past the source program's scope
 * exits — observable through `weak_upgrade` (a witness whose target died
 * inside the callee must upgrade to None after the call site, not after the
 * caller returns). Second, when the callee has early returns, EVERY return
 * becomes `storeLocal <carrier> <- src` + `leaveBlock`, so control lands
 * after the block — the call site — instead of returning from the caller.
 * The carrier is the call's own destination local; the inliner declares it
 * BEFORE the block so rc-insert homes it in the caller's frame (a block-exit
 * drop would release the return value before the continuation reads it).
 * On shapes whose static fall-through is dead (match arm-skip chains end in
 * explicit returns, so the branch-merge rules discard whatever the returning
 * branches stored), a heap carrier is additionally zero-initialized before
 * the block: the RC state machine then sees a defined slot on the dead path
 * (dropping null is a documented no-op), while every dynamic path overwrites
 * it before leaving the region.
 *
 * Budgets (see the constants below): a hard fixpoint cap, a per-caller growth
 * cap, and a global instruction budget per module bounding total inlined
 * volume so compile time stays linear-ish. The per-caller cap lets a caller
 * at most double from its size at pass entry — plus the mechanical
 * replacement of its own call sites (each eligible site's mapped body size,
 * precomputed per iteration): a hot callee called from 200 sites of one
 * caller must inline completely (its sites replace calls with bodies, not
 * grow the caller's own code), while a cascade — inlined bodies pulling in
 * further inlined bodies — stays bounded by the doubling headroom. Sites are
 * rewritten in module order and in body order, budgets included, so identical
 * input produces byte-identical output.
 *
 * The LOCALS ceiling is the product-law budget the instruction budgets cannot
 * express: every splice moves the callee's whole frame into the caller — one
 * fresh caller local per callee local — and the engine ceiling counts LOCAL
 * SLOTS, not instructions. A small callee spliced at many sites (the shape
 * the specialization pass gathers when it redirects many proven sites to one
 * shared instance, and the plain hot-callee shape beside it) was admitted
 * site by site under the instruction budgets while its frame slots silently
 * accumulated, and a program in the wild compiled to a `main` with 69,496
 * declared locals — past V8's 50,000-local function ceiling, the module
 * refused whole (`Compiling function "main" failed: local count too large`).
 * The gate below refuses a splice whose caller would cross
 * `INLINE_LOCALS_CEILING` declared slots and keeps the call — the same
 * graceful degradation every other over-budget site takes. The ceiling sits
 * under the engine limit by the named post-inline headroom, so the bounded
 * local additions of the later passes (unroll, vectorize, strength-reduction
 * — their own instruction-budgeted rewrites) and the group-typed locals'
 * member flattening can never bridge the gap. What the splice gates do not
 * cover is the frame the LOWERER hands them from the source's own spelling
 * — but that frame is no longer uncovered: the lowering refuses a function
 * whose own spelling demands more than this same ceiling with the named
 * E0400 diagnostic (`FrameBudgetAbort`, checked in lowerFunction at the
 * IrFunc assembly; the checker's E0220 width law names the single
 * fixed-array face first), so a frame this pass hands on is always at or
 * under the ceiling and the headroom law holds end to end.
 *
 * Dead callees: the pass never removes functions. A callee whose every caller
 * was inlined loses its last reference and the emitter's existing
 * reachability walk (roots: `main` and the exports) drops it from the module;
 * a call site inside an already-dead function may still spend budget units on
 * code that never reaches the output, which costs less than mirroring the
 * emitter's reachability walk every iteration would.
 */

import { IrFunc, IrInstr, IrLocal, IrModule } from "./ir.js";
import { groupTypeMembers, WasmVal } from "./types.js";
import { writerOf } from "./irwalk.js";
import { consumesLocal, mentionsLocal, oirFacts } from "./oir/facts.js";
import type { OirFacts } from "./oir/facts.js";

/**
 * Maximum PASS-ENTRY body size of an inlinable callee (instructions, counted
 * recursively through `if`/`while`/`blockScope` bodies, excluding
 * `declareLocal`; measured once at pass entry — the fixpoint's cascade may
 * grow an admitted callee past it mid-run, and the grown splice rides the
 * site-time gates). 40 sits between the library wrapper-chain callees the
 * census measures (the ndarray/kernels small wrappers and shape checks —
 * `array.cellsOf` at 31, `numeric.shapesEqual`/`vector.mapInto` at 35,
 * `numeric.sameShapeInline` at 36, `numeric.addNew`/`ops.unaryIntoShape` at
 * 37) and the scaling shapes' worker functions the compile-time gate rides
 * (the `many-functions` worker measures 60 at entry, the `big-match`
 * classifier thousands): the census wrapper chain splices, the scaling
 * workers stay calls, and hot many-site callees inline completely under the
 * caller allowance below (lab/results/wrapperchain-budget-curve.json holds
 * the compile-time vs runtime curve behind the raise).
 */
export const INLINE_BODY_BUDGET = 40;

/** Hard cap on fixpoint iterations (call chains deeper than this stay calls). */
const MAX_ITERATIONS = 6;

/**
 * A caller's own code may grow to this multiple of its pass-entry size;
 * the mechanical replacement of its own eligible call sites (mapped body
 * sizes, precomputed per iteration) is admitted on top, so a hot callee
 * called from many sites of one caller inlines completely.
 */
const MAX_CALLER_GROWTH = 2;

/**
 * Total mapped instructions this pass may add to one module. Bounds the work
 * per compile independent of the per-caller caps (a hot callee called from
 * many sites inlines while this holds).
 */
const GLOBAL_INSTR_BUDGET = 25_000;

/**
 * The engines' function-local ceiling: V8 instantiates a function with
 * exactly 50,000 declared locals and refuses 50,001 with `local count too
 * large`, so this gate keeps every emitted function inside the one ceiling
 * every engine accepts.
 */
const ENGINE_MAX_FUNCTION_LOCALS = 50_000;

/**
 * The declared-local slots the passes after the inliner may still add to one
 * function. Their additions are bounded rewrites (unroll, vectorize,
 * strength-reduction, the bulk rewrites — their own instruction budgets cap
 * the fresh locals each lands at a few hundred, a few thousand worst case),
 * so this headroom under the engine ceiling is what they can never spend
 * past.
 */
const POST_INLINE_LOCALS_HEADROOM = 5_000;

/**
 * The declared-locals ceiling a spliced caller may reach: the engine limit
 * minus the post-inline headroom. Below it, wide-but-legal frames the
 * source legitimately spells (a `[f64; 4096]` program's main declares
 * ~33,000 slots through its array temps) still splice; at it, the splice is
 * refused and the call kept — the graceful degradation every other
 * over-budget site takes.
 */
export const INLINE_LOCALS_CEILING =
  ENGINE_MAX_FUNCTION_LOCALS - POST_INLINE_LOCALS_HEADROOM;

/** One local's declared slot count as the emitter's locals section counts it:
 * zero for a `none` local, one per scalar member for a group (a value struct
 * or an inline enum flattens into consecutive slots), one otherwise. */
function localSlotWidth(local: IrLocal): number {
  if (local.wasm === "none") return 0;
  const members = groupTypeMembers(local.type);
  return members !== undefined ? members.length : 1;
}

/**
 * The frame a splice moves: every callee local becomes a declared caller
 * local (the mapped param copies included — they lose their param flag), so
 * the splice cost counts the callee's whole locals list.
 */
function spliceLocalSlots(callee: IrFunc): number {
  let slots = 0;
  for (const local of callee.locals) slots += localSlotWidth(local);
  return slots;
}

/**
 * The declared locals of one function's emitted locals section: the
 * non-param locals only — a parameter rides the signature (a group-typed
 * parameter flattens there, not in the locals section). The count the
 * ceiling gates on and the emitter's `localTypes` build mirrors.
 */
export function declaredLocalSlots(fn: IrFunc): number {
  let slots = 0;
  for (const local of fn.locals) {
    if (local.isParam) continue;
    slots += localSlotWidth(local);
  }
  return slots;
}

/**
 * The declared slot count over a table the emitter would spell, the same
 * accounting `declaredLocalSlots` runs over an adopted function: non-param
 * rows only, zero for a `none` row, one per scalar member for a group. The
 * OIR adoptions (the legalized-body splices in constprop and bounds) gate
 * on this over the table they are about to install — the whole-table
 * replacement's size scales with the body's SSA values, so a huge body can
 * push the emitted function past the engine's locals ceiling where the
 * bounded additions the headroom reserves never would.
 */
export function declaredSlotsOfRows(rows: readonly IrLocal[]): number {
  let slots = 0;
  for (const local of rows) {
    if (local.isParam) continue;
    slots += localSlotWidth(local);
  }
  return slots;
}

export interface InlineResult {
  /** Call sites rewritten, summed over all iterations. */
  sites: number;
  /** Iterations executed, including the final one that changed nothing. */
  iterations: number;
}

/** Push one instruction's nested lists onto a walker stack without
 * building the intermediate array a `kids` helper would spell — the
 * metric walks below meet match-lowered bodies (one nested `if` per arm)
 * millions of times per compile, and a fresh array per control instruction
 * was pure young-gen garbage (the law irwalk.walkInstrs records). The
 * push order is the list order, so the stack's LIFO pop order — and every
 * walk's visit order — is unchanged. */
function pushSubLists(stack: IrInstr[][], instr: IrInstr): void {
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

/** Flattened instruction count excluding `declareLocal` (the size metric).
 * Shared with the specialization pass (`devirt-inter.ts`), whose global clone
 * budget counts in the same metric. */
export function instrCount(list: IrInstr[]): number {
  let n = 0;
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k !== "declareLocal") n++;
      pushSubLists(stack, instr);
    }
  }
  return n;
}

/** Whether the body carries any `debugStep`-stamped call — the instrumented
 * build's step-hook sites. A stamped call inlined into a caller would
 * execute under the CALLER's name and emit the caller's frame id, so the
 * stop would misattribute the statement and a breakpoint armed on the
 * callee's site (the pair the `rho_debug` section spells) would never hit.
 * The instrumented build therefore keeps every stamped callee a call: the
 * sites stay in the frame the section spells. Shared with the specialization
 * pass (`devirt-inter.ts`), whose clones copy bodies under NEW function
 * names and would misattribute the same way. */
export function carriesStepSites(list: IrInstr[]): boolean {
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call" && instr.debugStep !== undefined) return true;
      pushSubLists(stack, instr);
    }
  }
  return false;
}

interface CalleeShape {
  /** Total `return` instructions anywhere in the body. */
  returns: number;
  /** Every return is the top-level list's final instruction. */
  trailingOnly: boolean;
  /** `brk`/`continue` outside the callee's own `while`s (the tailrec interaction). */
  strayControl: boolean;
  /** A `return` inside one of the callee's own `while`s beside a
   * NON-loop, non-trailing return elsewhere in the body — the relay shape
   * the OIR seal's loop-leave hand-off does not model yet. The evidence
   * pair: examples/toml-config.rho's `TomlValue__findEntry` (a `return
   * Some(...)` in a `for` beside a mid-body `return` in an arm's `if` and
   * the trailing relay) refused the balance verifier with E9000 on its
   * carrier the moment the raised body budget admitted it — and MASTER's
   * own dist refuses identically at the same admission, so this is the
   * splice machinery's latent edge, not this tree's — while the shapes
   * without that second return splice and run (the tailrec-produced loop's
   * single mid-loop return, inline.test.ts's pin, 50,000 deep; the
   * find-loop-trailing-return shape, inline-enums.test.ts's boxed-layout
   * pin). The verdict is the conjunction of two flags collected
   * independently over the whole walk — never a mid-walk fold, which would
   * key the refusal on the LIFO frame order rather than on the shape.
   * Such callees keep their calls until the seal's hand-off is
   * re-derived. */
  loopReturnBesideMidBodyReturn: boolean;
}

/** One scan for everything eligibility needs to know about a callee body. */
function analyzeCalleeShape(list: IrInstr[]): CalleeShape {
  let returns = 0;
  let trailingOnly = true;
  let strayControl = false;
  let loopReturn = false;
  let midBodyReturn = false;
  const stack: { instrs: IrInstr[]; top: boolean; loops: number }[] = [
    { instrs: list, top: true, loops: 0 },
  ];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    for (let i = 0; i < frame.instrs.length; i++) {
      const instr = frame.instrs[i]!;
      if (instr.k === "return") {
        returns++;
        const trailing = frame.top && i === frame.instrs.length - 1;
        if (!trailing) trailingOnly = false;
        // The two conjuncts collect independently and combine at the return:
        // folding one into the other mid-walk would make the verdict depend
        // on which of the two returns the LIFO frame order happens to scan
        // first.
        if (frame.loops > 0) loopReturn = true;
        else if (!trailing) midBodyReturn = true;
      } else if ((instr.k === "brk" || instr.k === "continue") && frame.loops === 0) {
        strayControl = true;
      }
      const loops = instr.k === "while" ? frame.loops + 1 : frame.loops;
      // The sub-lists push frame objects (they carry top/loops), but the
      // intermediate `kids` array — and the switch's per-case map — goes:
      // the frames push in `kids`' list order, so the pop order holds.
      switch (instr.k) {
        case "if":
          stack.push({ instrs: instr.then, top: false, loops }, { instrs: instr.else, top: false, loops });
          break;
        case "while":
          stack.push({ instrs: instr.condInstrs, top: false, loops }, { instrs: instr.body, top: false, loops });
          break;
        case "switch":
          for (const c of instr.cases) stack.push({ instrs: c.body, top: false, loops });
          stack.push({ instrs: instr.fallback, top: false, loops });
          break;
        case "blockScope":
          stack.push({ instrs: instr.body, top: false, loops });
          break;
        default:
          break;
      }
    }
  }
  return { returns, trailingOnly, strayControl, loopReturnBesideMidBodyReturn: loopReturn && midBodyReturn };
}

/**
 * Iterative Tarjan over the call graph: the set of function names lying on a
 * cycle (non-singleton SCC members plus self-loop singletons). Adjacency
 * lists arrive in module order, so the result is deterministic.
 */
function cyclicNames(names: string[], edges: Map<string, string[]>): Set<string> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cyclic = new Set<string>();
  let counter = 0;

  for (const root of names) {
    if (index.has(root)) continue;
    // Frame stack: one entry per open node, with its next-edge cursor.
    const work: { node: string; edge: number }[] = [{ node: root, edge: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const successors = edges.get(frame.node) ?? [];
      if (frame.edge < successors.length) {
        const next = successors[frame.edge]!;
        frame.edge++;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter);
          counter++;
          stack.push(next);
          onStack.add(next);
          work.push({ node: next, edge: 0 });
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(next)!));
        }
        continue;
      }
      // Node finished: fold its low-link into the parent, close its SCC.
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) {
        low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const scc: string[] = [];
        for (;;) {
          const member = stack.pop()!;
          onStack.delete(member);
          scc.push(member);
          if (member === frame.node) break;
        }
        if (scc.length > 1) {
          for (const member of scc) cyclic.add(member);
        } else if ((edges.get(frame.node) ?? []).includes(frame.node)) {
          cyclic.add(frame.node);
        }
      }
    }
  }
  return cyclic;
}

/**
 * The parameter kinds the borrowed-env convention carries: a hoisted closure
 * body's `$env` (the fn type itself) and a dyn thunk's box (the dyn type).
 */
const ENV_KINDS: ReadonlySet<string> = new Set(["fn", "dyn"]);

/** One call site's checks, independent of the caller's budgets. */
function siteEligible(call: Extract<IrInstr, { k: "call" }>, callee: IrFunc, traitLeafAdmitted: boolean): boolean {
  // A borrowed receiver is a call site whose first operand the caller passes
  // as a READ (`borrowRecv`): the devirtualized env pair, the lowering's
  // `mut self` method calls and the read-only-call rewrite alike. A callee
  // whose first parameter carries the same borrowed ABI (`borrowedRecv`)
  // inlines — the binding maps it to a borrowed `loadLocal` read (see
  // paramBindings), the shape rc-insert already balances alive-at-exit, no
  // reference moves on either side. Two callee shapes are admitted:
  //  - the borrowed-env pair the devirtualization rewrites emit (a fn-value
  //    call's `$env`, a mut trait-object dispatch's dyn box); and
  //  - a monomorphized trait leaf WITH ARRAY ARGUMENTS (`d.load(x, i)` —
  //    the protocol methods): its array parameters ride the read-only ABI
  //    the call site already names, so the call folds into the caller's
  //    loop as direct accesses. Inherent methods and non-array trait methods
  //    keep their calls: the call-site machinery (the receiver-window law,
  //    escape promotion, the iterator pulls' shape) reads those sites.
  // A borrowRecv site whose callee parameter is not borrowed is a shape the
  // lowerer never produces and stays refused like any other borrowed site.
  if (call.borrowRecv === true) {
    const recv = callee.params[0];
    if (recv?.borrowedRecv !== true) return false;
    const envPair = ENV_KINDS.has(recv.type.kind);
    const traitLeaf =
      traitLeafAdmitted &&
      callee.traitMethod === true &&
      callee.params.some((p, i) => i > 0 && p.type.kind === "array");
    if (!envPair && !traitLeaf) return false;
  }
  if (call.argConv !== undefined && call.argConv.some((c) => c !== undefined)) return false;
  if (call.resultConv !== undefined) return false;
  // A value-struct `mut self` site carries the writeback channel (`dst2` —
  // the mapped body's return rewrite has no extra results to hand back), and
  // a callee whose own signature carries the channel would inline past it.
  if (call.dst2 !== undefined) return false;
  if (callee.extraResult !== undefined) return false;
  const movable = callee.params.filter((p) => p.wasm !== "none");
  if (call.args.length !== movable.length) return false;
  // The lowerer evaluates arguments into distinct temps; two arguments naming
  // the same local would consume it twice across the binding stores.
  for (let i = 0; i < call.args.length; i++) {
    for (let j = i + 1; j < call.args.length; j++) {
      if (call.args[i] === call.args[j]) return false;
    }
  }
  // Unit result <=> no destination local.
  if ((callee.wasmRet === "none") !== (call.dst === undefined)) return false;
  return true;
}

/**
 * Deep-copy one call site's callee body with fresh caller-local indices,
 * rewriting its `return`s per the site's mode:
 * - plain: the single top-level trailing `return src` becomes
 *   `storeLocal <carrier> <- src` (a bare unit return is dropped);
 * - early: every `return src` becomes `storeLocal <carrier> <- src` +
 *   `leaveBlock`, so control lands after the enclosing `blockScope` — the
 *   call site — instead of returning from the caller.
 * Fresh IrLocals are appended to `locals` (the caller's array); a discarded
 * attempt truncates them away again.
 */
class BodyMapper {
  private readonly map = new Map<number, number>();
  private readonly carrier: number | undefined;
  private readonly early: boolean;
  private readonly calleeLocals: IrLocal[];

  private readonly paramSubst: Map<number, number>;

  /** The callee slot's mapped caller slot, once the locals were appended. */
  mappedSlotOf(calleeSlot: number): number | undefined {
    return this.map.get(calleeSlot);
  }

  constructor(
    callee: IrFunc,
    locals: IrLocal[],
    carrier: number | undefined,
    early: boolean,
    paramSubst?: Map<number, number>,
  ) {
    this.carrier = carrier;
    this.early = early;
    this.calleeLocals = callee.locals;
    this.paramSubst = paramSubst ?? new Map();
    for (const local of callee.locals) {
      const subst = this.paramSubst.get(local.index);
      if (subst !== undefined) {
        // A flat-substituted parameter names the caller's own slot: no fresh
        // frame slot exists for it.
        this.map.set(local.index, subst);
        continue;
      }
      const fresh: IrLocal = {
        index: locals.length,
        ...(local.name !== undefined ? { name: local.name } : {}),
        type: local.type,
        wasm: local.wasm,
        heap: local.heap,
        isParam: false,
        isTemp: local.isTemp,
      };
      locals.push(fresh);
      this.map.set(local.index, fresh.index);
    }
  }

  /**
   * The parameter binding stores: each movable parameter receives its
   * argument by the ownership transfer the call performed (heap argument
   * consumed, parameter slot owned). Unit-typed parameters occupy no
   * argument slot and get no store. A `borrowedRecv` parameter — the
   * borrowed-env convention the devirtualized dispatch sites carry — binds
   * as a BORROWED read instead: the site passed the callee object as a read,
   * the caller's local keeps its reference, and the mapped local records
   * borrowed for rc-insert (alive at exit, frame-end drop skipped) exactly
   * as the standalone callee's `$env` parameter was.
   *
   * The facts-vouched borrowed binding (`ctx` carrying the face) extends the
   * same read shape to an ORDINARY heap parameter the callee summaries prove
   * read-only: `paramWrites` answers "never" (nothing is written through the
   * parameter beyond the cell accesses every consumer excuses) and
   * `paramBorrowable` answers "never" (the parameter's reference never moves
   * — every mention rides a borrow position, a dup bump or the ABI's own
   * release). The binding then costs no retain/release pair: the caller's
   * argument local keeps its own reference (no dup at the move), the mapped
   * slot is a borrowed view alive for the region (no frame-end drop), and
   * the region's body reads it exactly as the standalone callee read its
   * parameter. Both summaries are the substrate's cached walks behind the
   * one query interface; the stale-face guard is the caller's: a function
   * this iteration already rewrote keeps owned bindings, because its cached
   * summaries could name the pre-splice shape.
   */
  paramBindings(
    call: Extract<IrInstr, { k: "call" }>,
    callee: IrFunc,
    borrowPlan?: BorrowPlan,
  ): IrInstr[] {
    const bindings: IrInstr[] = [];
    let argIndex = 0;
    for (let position = 0; position < callee.params.length; position++) {
      const param = callee.params[position]!;
      if (param.wasm === "none") continue;
      const arg = call.args[argIndex]!;
      const src = borrowPlan?.sources.get(position) ?? arg;
      if (this.paramSubst.has(param.index)) {
        // The parameter was substituted by a caller slot (the flat leaf
        // path): no binding store exists.
        argIndex++;
        continue;
      }
      // A borrowedRecv parameter binds as a read unconditionally — the
      // call site's own ABI says the argument enters borrowed (no dup at
      // the site, no frame-end release in the mapped frame), a law older
      // than and independent of the borrowed-binding plan. The plan's
      // positions (the facts-vouched plain-heap arguments) ride beside it.
      if (param.borrowedRecv === true || borrowPlan?.positions.has(position) === true) {
        bindings.push({
          k: "loadLocal",
          dst: this.map.get(param.index)!,
          src,
          wasm: param.wasm as WasmVal,
          borrow: true,
        });
      } else {
        bindings.push({
          k: "storeLocal",
          dst: this.map.get(param.index)!,
          src,
          wasm: param.wasm as WasmVal,
        });
      }
      argIndex++;
    }
    return bindings;
  }

  /**
   * Local-index fields per instruction kind that remap wholesale: spread the
   * instruction, shift each listed field through the map. Kinds with array,
   * optional, or nested operands get explicit cases in `mapList`.
   */
  private static readonly FIELD_MAP: Readonly<Record<string, readonly string[]>> = {
    const: ["dst"],
    loadStaticString: ["dst"],
    constAddr: ["dst"],
    loadLocal: ["dst", "src"],
    dup: ["dst", "src"],
    storeLocal: ["dst", "src"],
    binop: ["dst", "lhs", "rhs"],
    unop: ["dst", "src"],
    simdSplat: ["dst", "src"],
    simdExtractLane: ["dst", "src"],
    simdReplaceLane: ["dst", "src", "value"],
    // The blend's three operands and the permute's two: the shuffle's
    // sixteen lane immediates are constants, not locals — the spread keeps
    // them untouched while dst/a/b remap.
    simdBitSelect: ["dst", "a", "b", "mask"],
    simdShuffle: ["dst", "a", "b"],
    convert: ["dst", "src"],
    reinterpret: ["dst", "src"],
    convertInt: ["dst", "src"],
    enumTag: ["dst", "local"],
    loadField: ["dst", "local"],
    loadPayload: ["dst", "local"],
    storeField: ["local", "src"],
    dupReg: ["reg"],
    drop: ["local"],
    dropField: ["local"],
    // The value-struct group shapes. `member` / `dstMember` are SLOT
    // indexes, not IR locals — the spread keeps them untouched.
    groupGet: ["dst", "src"],
    groupSet: ["dst", "src"],
    // The packed-member accesses through a dynamic address local (a view's
    // or an unboxed element's flagged word): the address and the value slot
    // remap, the offset/width immediates ride untouched.
    loadPacked: ["dst", "addr"],
    storePacked: ["addr", "src"],
    closureKeepAlive: ["src"],
  };

  mapList(list: IrInstr[]): IrInstr[] {
    const out: IrInstr[] = [];
    for (const instr of list) {
      const fields = BodyMapper.FIELD_MAP[instr.k];
      if (fields !== undefined) {
        const copy = { ...instr } as Record<string, unknown>;
        for (const f of fields) {
          copy[f] = this.map.get(copy[f] as number)!;
        }
        out.push(copy as unknown as IrInstr);
        continue;
      }
      switch (instr.k) {
        case "return": {
          // The rewritten exit: move the result into the carrier (the call's
          // destination local), then leave the region when the callee has
          // early returns. A plain site's single trailing bare unit return
          // just disappears.
          if (instr.src !== undefined && this.carrier !== undefined) {
            out.push({
              k: "storeLocal",
              dst: this.carrier,
              src: this.map.get(instr.src)!,
              wasm: this.calleeLocals[instr.src]!.wasm as WasmVal,
            });
          }
          if (this.early) out.push({ k: "leaveBlock" });
          break;
        }
        case "if":
          out.push({
            k: "if",
            cond: this.map.get(instr.cond)!,
            then: this.mapList(instr.then),
            else: this.mapList(instr.else),
          });
          break;
        case "while":
          out.push({
            k: "while",
            condInstrs: this.mapList(instr.condInstrs),
            cond: this.map.get(instr.cond)!,
            body: this.mapList(instr.body),
          });
          break;
        case "switch":
          out.push({
            k: "switch",
            cond: this.map.get(instr.cond)!,
            base: instr.base,
            cases: instr.cases.map((c) => ({ body: this.mapList(c.body) })),
            fallback: this.mapList(instr.fallback),
          });
          break;
        case "blockScope":
          out.push({ k: "blockScope", body: this.mapList(instr.body) });
          break;
        case "concatN":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            pieces: instr.pieces.map((p) => this.map.get(p)!),
          });
          break;
        case "allocStruct":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            fields: instr.fields.map((f) => ({ ...f, src: this.map.get(f.src)! })),
          });
          break;
        case "groupInit":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            fields: instr.fields.map((f) => ({ ...f, src: this.map.get(f.src)! })),
          });
          break;
        case "allocEnum":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            payloads: instr.payloads.map((p) => ({ ...p, src: this.map.get(p.src)! })),
          });
          break;
        case "enumInit":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            payloads: instr.payloads.map((p) => ({ ...p, src: this.map.get(p.src)! })),
          });
          break;
        case "allocClosure":
          // The funcref-table slot is module-global: mapped bodies keep it,
          // and emitWasm's table compaction renumbers every surviving slot
          // when it emits the table.
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            captures: instr.captures.map((c) => ({ ...c, src: this.map.get(c.src)! })),
          });
          break;
        case "allocDyn":
          out.push({ ...instr, dst: this.map.get(instr.dst)!, payload: this.map.get(instr.payload)! });
          break;
        case "declareLocal":
          out.push({
            k: "declareLocal",
            local: this.map.get(instr.local)!,
            ...(instr.init !== undefined ? { init: this.map.get(instr.init)! } : {}),
          });
          break;
        case "call":
          out.push({
            ...instr,
            ...(instr.dst !== undefined ? { dst: this.map.get(instr.dst)! } : {}),
            // The value-struct writeback channel (`dst2` — the extra results
            // a `mut self` group-receiver site collects) is a callee local
            // like any other: left unmapped it names the caller's slot of
            // the same index, and the writeback lands there.
            ...(instr.dst2 !== undefined ? { dst2: this.map.get(instr.dst2)! } : {}),
            args: instr.args.map((a) => this.map.get(a)!),
          });
          break;
        case "callIndirect":
          // `callee` and `slot` are locals (env object; funcref slot read
          // from env+12); the static signature types stay unchanged.
          out.push({
            ...instr,
            ...(instr.dst !== undefined ? { dst: this.map.get(instr.dst)! } : {}),
            callee: this.map.get(instr.callee)!,
            slot: this.map.get(instr.slot)!,
            args: instr.args.map((a) => this.map.get(a)!),
          });
          break;
        case "brk":
        case "continue":
        case "unreachable":
        case "leaveBlock":
          out.push(instr);
          break;
      }
    }
    return out;
  }
}

/** The runtime receiver helpers whose borrowed twin rc-insert's
 * borrowed-receiver selection rewrites from a borrowed source slot: the
 * array/bytes get/set/len family (the element accesses a leaf's array
 * parameters flow into). */
function flatBorrowReceiver(func: string): boolean {
  return /^rho_(array|bytes)_(get|set|len)/.test(func);
}

/** Every mention of `slot` anywhere in the caller's body. */
function mentionsInBody(fn: IrFunc, slot: number): number {
  let n = 0;
  const stack: IrInstr[][] = [fn.body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (mentionsLocal(instr, slot)) n++;
      pushSubLists(stack, instr);
    }
  }
  return n;
}

/**
 * One pending caller-side borrowed-producer rewrite: the argument temp's
 * producer instruction, found at `out` index `outIdx` during the flat site's
 * build, is to be re-pointed at a borrowed read (`borrow: true`). The rewrite
 * is PENDING — applied by the site's caller only after the splice is
 * accepted — because it mutates the caller's transformed output in place: an
 * eager rewrite would leak the borrowed flag past a refused site. The
 * budget/cap refusal rolls the appended locals back and keeps the call, so
 * the leaked flag would leave the temp's producer borrowed while its
 * surviving consumer — the kept call — consumes it as an owned move; rc-insert
 * gives a borrowed temp no dup, the callee's frame-end parameter drop releases
 * an object nobody transferred, and the refcount underflow frees the caller's
 * object under its own binding — the heap corruption the tensors golden suite
 * caught as an out-of-bounds trap at the next big allocation. The same
 * discipline the BorrowPlan deletions follow: nothing lands in the caller's
 * output until the splice does.
 */
interface PendingBorrowRewrite {
  /** The producer instruction to rewrite (identity-checked in `out`). */
  pred: IrInstr;
  /** The producer's index in the site's output list at build time. */
  out: number;
}

/** Apply one pending rewrite: replace the producer in `out` with its
 * borrowed-read copy. The identity guard answers quietly when the producer
 * was already replaced (a copy sits at the index), which leaves the owned
 * path's dup/release traffic in place — a skipped rewrite costs traffic,
 * never a missing release. */
function applyPendingBorrowRewrite(out: IrInstr[], rew: PendingBorrowRewrite): void {
  if (rew.out < out.length && out[rew.out] === rew.pred) {
    out[rew.out] = { ...(rew.pred as Extract<IrInstr, { k: "loadLocal" }>), borrow: true };
  }
}

/**
 * The flat leaf inline — a callee whose parameters can name the caller's own
 * slots directly, with no frame and no blockScope:
 *
 *   let f(x: Array[T], i: i32) -> T { x[i] }   at the site  f(a, k)
 *
 * becomes the caller's own `loadLocal tmp <- a; ... rho_array_get(tmp, k)`
 * with no binding store, no fresh parameter slot and no region. The
 * eligibility is the read-only parameter leaf:
 *  - no control flow and no early returns (a straight-line body);
 *  - no non-parameter heap-typed local (so no frame-end drops need a scope
 *    region: every param names a caller slot and every other local is a
 *    scalar);
 *  - no parameter slot is written (reassigned or declared into) and no heap
 *    parameter is mentioned outside a `loadLocal` whose temp feeds only the
 *    receiver (arg 0) of an array/bytes access helper;
 *  - every heap argument is a write-once temp loaded from a heap local by a
 *    single `loadLocal` with exactly two mentions (its producer and this
 *    call): the producer is rewritten to a borrowed read (`borrow: true`)
 *    and the parameter maps to that temp — rc-insert then rewrites the
 *    helper calls to their borrowed twins on the borrowed temp with no
 *    retain/release traffic at all;
 *  - a scalar result's destination is a scalar caller slot.
 *
 * Anything else answers undefined and the ordinary blockScope inline runs;
 * conservatism only keeps the frame. The borrowed-producer rewrites ride the
 * answer as PENDING (see PendingBorrowRewrite) — the site's caller applies
 * them only after the splice is accepted.
 */
function buildFlatSiteBody(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  site: { list: IrInstr[]; at: number; out: IrInstr[] },
  traitLeafAdmitted: boolean,
): { body: IrInstr[]; rews: PendingBorrowRewrite[] } | undefined {
  // Only the monomorphized trait leaf takes the flat substitution: its
  // parameters were admitted to the borrowed ABI at the site, and the
  // protocol methods (d.load(x, i) / d.store(...)) are the shape the call
  // folding targets. Ordinary function and inherent-method sites keep the
  // blockScope region (their frame drops, early returns and call-site pins
  // ride it). The A/B switch's off value refuses the leaf here too, so an
  // owned trait-method site falls back to the region path it took before
  // the leaf's admission.
  if (callee.traitMethod !== true || !traitLeafAdmitted) return undefined;
  if (callee.wasmRet !== "none" && callee.wasmRet !== "f32" && callee.wasmRet !== "f64" && callee.wasmRet !== "i32" && callee.wasmRet !== "i64") {
    return undefined;
  }
  const paramByIndex = new Map<number, IrLocal>();
  for (const p of callee.params) paramByIndex.set(p.index, p);
  // The heap parameters: only loadLocal reads, feeding only a borrow-receiver
  // helper's receiver slot. The load's destination is the ONE kind of
  // non-parameter heap-typed local the flat path admits: it is a read alias
  // of the borrowed parameter, never an owned allocation (rc-insert's
  // receiver selection deletes the load and names the borrowed source
  // directly, so the slot never joins a frame's drop set).
  const paramLoadOf = new Map<number, Extract<IrInstr, { k: "loadLocal" }>>();
  for (const instr of callee.body) {
    if (instr.k === "loadLocal" && instr.src !== instr.dst && paramByIndex.get(instr.src)?.heap === true) {
      if (paramLoadOf.has(instr.dst)) return undefined;
      paramLoadOf.set(instr.dst, instr);
    }
  }
  for (const local of callee.locals) {
    if (paramByIndex.has(local.index)) continue;
    if (local.heap === true && !paramLoadOf.has(local.index)) return undefined; // a fresh heap local would need frame drops
  }
  for (const instr of callee.body) {
    switch (instr.k) {
      case "if":
      case "while":
      case "switch":
      case "blockScope":
      case "brk":
      case "continue":
      case "leaveBlock":
      case "unreachable":
        return undefined; // not straight-line: the blockScope region carries the exits
      case "drop":
        if (paramByIndex.has(instr.local)) return undefined;
        break;
      default:
        break;
    }
    const w = writerOf(instr);
    if (w !== undefined && paramByIndex.has(w)) return undefined; // a written parameter cannot alias a caller slot
    if (w !== undefined && paramLoadOf.has(w) && paramLoadOf.get(w) !== instr) return undefined; // a second write of a load alias
  }
  for (const instr of callee.body) {
    // Every heap-parameter mention must be that parameter's single-load read.
    for (const p of callee.params) {
      if (p.heap !== true) continue;
      if (!mentionsLocal(instr, p.index)) continue;
      if (instr.k !== "loadLocal" || instr.src !== p.index || instr.dst === p.index) return undefined;
    }
    // Every mention of a load alias must be the receiver (arg 0) of an
    // array/bytes access helper call — and nothing else.
    for (const t of paramLoadOf.keys()) {
      if (instr === paramLoadOf.get(t)) continue;
      if (!mentionsLocal(instr, t)) continue;
      if (instr.k !== "call" || instr.args.length < 1 || instr.args[0] !== t) return undefined;
      if (instr.args.indexOf(t) !== 0) return undefined;
      if (!flatBorrowReceiver(instr.func)) return undefined;
      if (instr.args.slice(1).some((a) => paramLoadOf.has(a))) return undefined;
    }
  }
  // A scalar return's source is never a heap value (all heap locals are
  // params, and a param return would be a heap return).
  for (const instr of callee.body) {
    if (instr.k === "return" && instr.src !== undefined) {
      if (callee.locals[instr.src]?.heap === true) return undefined;
    }
  }
  // The parameter substitution map and the heap-argument producer rewrites.
  const subst = new Map<number, number>();
  const produced: { pred: IrInstr; out: number }[] = [];
  let argIndex = 0;
  for (const param of callee.params) {
    if (param.wasm === "none") continue;
    const arg = call.args[argIndex]!;
    argIndex++;
    subst.set(param.index, arg);
    if (param.heap !== true) continue;
    if (caller.locals[arg]?.heap !== true) return undefined;
    if (mentionsInBody(caller, arg) !== 2) return undefined;
    let prodIdx = -1;
    for (let k = site.at - 1; k >= 0; k--) {
      if (writerOf(site.list[k]!) === arg) {
        prodIdx = k;
        break;
      }
    }
    if (prodIdx < 0) return undefined;
    const prod = site.list[prodIdx]!;
    if (prod.k !== "loadLocal" || prod.dst !== arg || prod.src === arg) return undefined;
    if (caller.locals[prod.src]?.heap !== true) return undefined;
    if (prod.borrow === true) continue; // already a borrowed read: nothing to rewrite
    const outIdx = site.out.lastIndexOf(prod);
    if (outIdx < 0) return undefined;
    produced.push({ pred: prod, out: outIdx });
  }
  if (call.dst !== undefined && caller.locals[call.dst]?.heap === true) return undefined;
  // The heap argument producers' borrowed-read rewrites stay PENDING (see
  // PendingBorrowRewrite): the substituted parameter's uses read a borrowed
  // slot and rc-insert's receiver selection moves the borrow onto the helper
  // calls — once the site's caller applies the rewrites after acceptance.
  const mapper = new BodyMapper(callee, caller.locals, call.dst, false, subst);
  const body = mapper.mapList(callee.body);
  // The scalar result carrier is the call's own destination local (already a
  // caller slot); no declareLocal is emitted for it — a declaration would
  // make the slot multi-write and hide its single producer from the scalar
  // copy chase, and scalar slots carry no frame-end drop to home.
  return { body, rews: produced };
}

/**
 * One position's borrowed-binding plan: the binding reads `src` (the
 * argument itself, or — the temp fold — the argument temp's own source when
 * the temp's only consumer is this call), and `deleteProducer` names the
 * temp's producer instruction to remove from the site's output once the
 * splice lands (the fold that keeps the read-alias chain from costing its
 * dup/release pair).
 */
interface BorrowPlan {
  positions: Set<number>;
  /** Per position: the source the borrowed binding reads. */
  sources: Map<number, number>;
  /** The argument-temp producers the fold deletes (identity-searched in
   * the site's output list, applied only after the splice lands). */
  deletions: IrInstr[];
}

/**
 * Which heap parameters of one spliced callee bind as BORROWED reads at
 * this site, or undefined when the admission is stood down. Per position
 * the admission needs all three legs:
 *
 * 1. **The structural mention law** (`borrowScanAllows`): every mention of
 *    the parameter slot in the callee's body rides a role the borrowed
 *    binding can honor — reads (plain or borrowed loads, field/payload/tag
 *    reads), writes through the base, dup bumps, borrowed call operands.
 *    Any consuming, writing-of-the-slot, dropping, capturing, returning or
 *    moving role refuses. This is the binding's own proof — the reference
 *    never moves out of the mapped region under a shape the RC discipline
 *    cannot honor — and its fail-safe in one: a wrong summary elsewhere
 *    cannot green-light the binding, because the law is walked on the
 *    callee's body here, not trusted from a cache.
 * 2. **The dup-shaped transfer** (`argumentTransferIsDup`): the argument's
 *    own producer must be a read of a source that keeps living after it —
 *    the shape rc-insert answers with a dup. A sole-ownership move (the
 *    argument's producer consumed its source's last reference) delays the
 *    object's death from the region end (where the standalone callee's
 *    frame-end release fires) to the caller's frame end — observable
 *    through `weak_upgrade`, the same witness law the region's frame-end
 *    drops serve. The borrowed binding is admitted only where the
 *    reference count and the death timing are both unchanged.
 * 3. **The fresh face**: the callee must not be a function this pass
 *    iteration already rewrote (its cached scans are stale until the next
 *    iteration).
 *
 * When the argument is a write-once temp whose only consumer is this call
 * (the lowerer's argument-evaluation spelling), the plan folds the temp
 * away: the binding reads the temp's own source directly and the producer
 * joins the deletions — one read-alias load where the owned path spelled a
 * load, a dup and a release. The deletion is PENDING until the caller of
 * the splice applies it after the site lands; a refused site keeps its
 * call, its temp and its producer untouched.
 */
function borrowedBindingPlan(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  site: { list: IrInstr[]; at: number; out: IrInstr[] },
  ctx: RewriteCtx,
): BorrowPlan | undefined {
  if (!ctx.borrowBindings) return undefined;
  // The stale-face guard gates the FACTS-driven positions only (a function
  // this iteration already rewrote keeps owned facts bindings — its cached
  // summaries could name the pre-splice shape). The borrowedRecv ABI
  // binding is NOT a facts decision and never rides the plan: the call
  // site's own ABI says the argument enters as a read, so paramBindings
  // emits the borrowed load for it unconditionally. (The plan once keyed
  // the ABI binding too — and the mutated guard then stripped it, splicing
  // a borrowRecv site's argument as an OWNED storeLocal whose region
  // frame-end release killed the object the caller still holds: the
  // use-after-free the differential sweep caught on tests/examples/
  // logsum.test.rho@size as a runtime memory-access trap.)
  if (ctx.mutated.has(callee.name)) return undefined;
  const plan: BorrowPlan = { positions: new Set(), sources: new Map(), deletions: [] };
  let argIndex = 0;
  for (let position = 0; position < callee.params.length; position++) {
    const param = callee.params[position]!;
    if (param.wasm === "none") continue;
    const arg = call.args[argIndex]!;
    argIndex++;
    // The borrowedRecv parameters bind through the ABI law in paramBindings
    // (unconditionally, master's shape — no fold, no read-alias rename).
    if (param.borrowedRecv === true) continue;
    if (param.heap !== true) continue;
    if (caller.locals[arg]?.heap !== true) continue;
    if (!borrowScanAllows(callee, param.index, ctx)) continue;
    if (!argumentTransferIsDup(caller, arg, site)) continue;
    plan.positions.add(position);
    plan.sources.set(position, arg);
    // The temp fold: the argument temp's producer, when the temp's only
    // other mention is this call (the write-once argument spelling), is a
    // pure rename away — the binding can read the producer's own source.
    if (mentionsInBody(caller, arg) === 2) {
      let producer: IrInstr | undefined;
      for (let k = site.at - 1; k >= 0; k--) {
        if (writerOf(site.list[k]!) === arg) {
          producer = site.list[k]!;
          break;
        }
      }
      if (producer !== undefined && producer.k === "loadLocal" && producer.src !== arg) {
        plan.sources.set(position, producer.src);
        plan.deletions.push(producer);
      }
    }
  }
  return plan.positions.size > 0 ? plan : undefined;
}

/**
 * The dup-shaped transfer test: the argument temp's producer must be a
 * `loadLocal` whose source is mentioned again AFTER that load somewhere in
 * the caller's body — the shape rc-insert answers with a dup (the source
 * keeps its reference; the temp's own frame-end release cancels the dup's
 * bump at the caller's frame end, so the borrowed binding leaves both the
 * reference count and the death moment unchanged). A producer whose source
 * names this load as its last use is a sole-ownership move: the temp would
 * be the object's only holder, and the borrowed binding would delay its
 * death to the caller's frame end — refused.
 */
function argumentTransferIsDup(
  caller: IrFunc,
  arg: number,
  site: { list: IrInstr[]; at: number },
): boolean {
  let producer: Extract<IrInstr, { k: "loadLocal" }> | undefined;
  for (let k = site.at - 1; k >= 0; k--) {
    const instr = site.list[k]!;
    if (writerOf(instr) === arg) {
      if (instr.k !== "loadLocal" || instr.src === arg) return false;
      producer = instr;
      break;
    }
  }
  if (producer === undefined) return false;
  const src = producer.src;
  // A mention of the source strictly after the producer, in TEXT order:
  // the source keeps its reference past the transfer — the dup shape. The
  // walk is the drive-loop form (a cursor frame per open list, the parent
  // resuming after the child) — the only order-exact shape, because a
  // LIFO list-of-lists walk visits sibling sublists back-to-front and
  // would both miss later mentions and count earlier ones.
  const frames: { list: IrInstr[]; i: number }[] = [{ list: caller.body, i: 0 }];
  let passedProducer = false;
  drive: while (frames.length > 0) {
    const fr = frames[frames.length - 1]!;
    if (fr.i >= fr.list.length) {
      frames.pop();
      continue;
    }
    const instr = fr.list[fr.i]!;
    fr.i++;
    if (instr === producer) {
      passedProducer = true;
      continue;
    }
    if (passedProducer && mentionsLocal(instr, src)) return true;
    switch (instr.k) {
      case "if":
        // The frames' top is processed next: push reversed, so `then`
        // walks before `else` and the parent resumes after both.
        frames.push({ list: instr.else, i: 0 }, { list: instr.then, i: 0 });
        continue drive;
      case "while":
        frames.push({ list: instr.body, i: 0 }, { list: instr.condInstrs, i: 0 });
        continue drive;
      case "switch": {
        // Cases in order, then the fallback: push reversed.
        frames.push({ list: instr.fallback, i: 0 });
        for (let c = instr.cases.length - 1; c >= 0; c--) {
          frames.push({ list: instr.cases[c]!.body, i: 0 });
        }
        continue drive;
      }
      case "blockScope":
        frames.push({ list: instr.body, i: 0 });
        continue drive;
      default:
        break;
    }
  }
  return false;
}

/**
 * Build the instruction list that replaces one call site. Every site is a
 * `blockScope` region: rc-insert homes the mapped body's locals in the
 * region's frame, so the callee's frame-end drops fire at REGION end — the
 * exact moment the standalone callee's frame would have ended. Without the
 * region those drops slide to the caller's function exit, which extends
 * object lifetimes past the source program's scope exits — observable
 * through `weak_upgrade` (a witness whose target died inside the callee must
 * upgrade to None after the call site, not after the caller returns).
 *
 * `early` selects the return rewriting: sites of callees with early returns
 * turn every `return src` into `storeLocal <carrier> <- src` + `leaveBlock`,
 * and their heap carrier gets a phantom zero reference before the block
 * (lowered control flow makes the region's static fall-through dead on some
 * paths; the null drop is a documented no-op and every dynamic path
 * overwrites the carrier first). Plain sites carry a single trailing store.
 *
 * The region path computes the borrowed binding's plan itself (the flat
 * paths own their sites wholly and never mix), returning the plan's pending
 * producer deletions beside the body: the caller applies them only after
 * the splice lands, so a refused site keeps its call, its temps and its
 * producers untouched. The flat paths' borrowed-producer rewrites ride the
 * same discipline (the `rews` field, see PendingBorrowRewrite).
 */
function buildSiteBody(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  early: boolean,
  site?: { list: IrInstr[]; at: number; out: IrInstr[] },
  traitLeafAdmitted?: boolean,
  ctx?: RewriteCtx,
): { body: IrInstr[]; deletions: IrInstr[]; rews: PendingBorrowRewrite[] } {
  if (site !== undefined) {
    const flat = buildFlatSiteBody(caller, call, callee, site, traitLeafAdmitted !== false);
    if (flat !== undefined) return { body: flat.body, deletions: [], rews: flat.rews };
    // The plain-site leaf borrow: a non-borrowRecv site of a monomorphized
    // generic (or plain) leaf whose heap arguments the facts' callee
    // summaries let borrow read-only. The trait leaf's own admission above
    // keeps its borrowed-receiver law; this dispatcher never mixes them.
    if (ctx !== undefined && ctx.leafBorrow === true && call.borrowRecv !== true) {
      const plain = buildPlainLeafBody(caller, call, callee, site, ctx);
      if (plain !== undefined) return { body: plain.body, deletions: [], rews: plain.rews };
    }
  }
  const carrier = call.dst;
  const mapper = new BodyMapper(callee, caller.locals, carrier, early);
  const plan =
    site !== undefined && ctx !== undefined ? borrowedBindingPlan(caller, call, callee, site, ctx) : undefined;
  const bindings = mapper.paramBindings(call, callee, plan);
  // The read-alias rename scopes to the PLAN's mapped slots: a
  // borrowedRecv parameter's borrowed binding rides the ABI law (master's
  // shape — the mapped body reads the slot and rc-insert never drops it),
  // so its reads stay reads of the slot.
  const planSlots = new Set<number>();
  if (plan !== undefined) {
    for (const p of plan.positions) {
      const mapped = mapper.mappedSlotOf(callee.params[p]!.index);
      if (mapped !== undefined) planSlots.add(mapped);
    }
  }
  const body = remapBorrowedReadTemps(mapper.mapList(callee.body), bindings, planSlots);

  const pre: IrInstr[] = [];
  if (carrier !== undefined) {
    // Declared outside the block so rc-insert homes the carrier in the
    // caller's frame: a block-exit drop would release the return value
    // before the caller's continuation reads it.
    pre.push({ k: "declareLocal", local: carrier });
    if (early) {
      const carrierWasm = caller.locals[carrier]!.wasm;
      if (caller.locals[carrier]!.heap === true && carrierWasm !== "none") {
        pre.push({ k: "const", dst: carrier, wasm: carrierWasm as WasmVal, value: 0 });
      }
    }
  }
  return {
    body: [...pre, { k: "blockScope", body: [...bindings, ...body] }],
    deletions: plan?.deletions ?? [],
    rews: [],
  };
}


// ---------------------------------------------------------------------------
// The plain-site leaf borrow — the generic-leaf tax's cure.
//
// A per-element call through a monomorphized generic (or plain) leaf with a
// heap argument — `pick(a, i)` — took the blockScope region path: per
// element the argument transfer cost one retain (the argument dup), one
// release (the region's frame-end drop of the parameter's slot), one heap
// move (the binding storeLocal) and the region itself. The cure splices the
// leaf flat — its parameters substituting the caller's own slots, no frame,
// no region — with every heap argument BORROWED read-only, the same
// substitution the trait leaf's admission already rides at its
// borrowed-receiver sites.
//
// The proof rides the facts layer's callee summaries (numeric-surface.md
// §4, "The compiler's facts") — never a per-pass name list: `paramWrites`
// proves the callee writes nothing through the parameter beyond the cell
// accesses every consumer excuses, and `paramBorrowable` proves the
// parameter's reference never moves. Both are computed once on the
// structured-SSA substrate behind the one query interface; this admission
// consumes them per heap position. Two branches:
//
//  - **The strict branch** — the read-only case set, exact because the
//    rewrite's collapse depends on it: every heap parameter mentioned only
//    through its single loadLocal read; every mention of that read temp the
//    receiver (arg 0) of an array/bytes access helper, or arg 0 of a
//    hand-off call whose target's own `paramWrites` summary is "never"
//    (the through-write closure the facts layer computes over the call
//    graph). Gated on the callee's own `paramWrites` per heap position.
//  - **The summaries-vouched branch** — when BOTH summaries answer "never"
//    for every heap position, the substitution trusts them: no
//    per-instruction mention walk (the summary IS that walk's cached
//    answer — re-walking here would make the summary decorative). The
//    structural no-frame law still applies (straight-line body, every heap
//    non-parameter local consumed before the body ends — the shared
//    `consumesLocal` role law, because a surviving heap local needs a
//    frame-end release and the flat path has no frame to home it in).
//
// The face is rebuilt once per fixpoint iteration (the manager's
// invalidation law: this pass mutates caller bodies, so a fact cached
// across iterations could name moved instructions), and a function this
// iteration already rewrote keeps its calls — its cached facts are stale
// until the next iteration's fresh face.
// ---------------------------------------------------------------------------

/** The structural scan both plain-site branches share: the callee body must
 * be flat-spliceable — straight-line, no drop of a parameter. The strict
 * mode adds the read-only case set's own laws (every non-parameter local a
 * scalar or a parameter-read temp — the one heap local kind the no-frame
 * law admits there, because rc-insert's receiver selection deletes it and
 * it never joins a frame's drop set — and no parameter slot written); the
 * vouched mode skips them, because both summaries vouch for exactly those
 * questions and re-walking would make the summaries decorative. Answers the
 * parameter-read temps (dst -> the producing loadLocal), or undefined when
 * the body refuses. */
function scanFlatLeafShape(
  callee: IrFunc,
  vouched: boolean,
): { paramLoadOf: Map<number, Extract<IrInstr, { k: "loadLocal" }>> } | undefined {
  const paramByIndex = new Map<number, IrLocal>();
  for (const p of callee.params) paramByIndex.set(p.index, p);
  const paramLoadOf = new Map<number, Extract<IrInstr, { k: "loadLocal" }>>();
  for (const instr of callee.body) {
    if (instr.k === "loadLocal" && instr.src !== instr.dst && paramByIndex.get(instr.src)?.heap === true) {
      if (paramLoadOf.has(instr.dst)) return undefined;
      paramLoadOf.set(instr.dst, instr);
    }
  }
  if (!vouched) {
    for (const local of callee.locals) {
      if (paramByIndex.has(local.index)) continue;
      if (local.heap === true && !paramLoadOf.has(local.index)) return undefined; // a surviving heap local needs a frame
    }
  }
  for (const instr of callee.body) {
    switch (instr.k) {
      case "if":
      case "while":
      case "switch":
      case "blockScope":
      case "brk":
      case "continue":
      case "leaveBlock":
      case "unreachable":
        return undefined; // not straight-line: the blockScope region carries the exits
      case "drop":
        if (paramByIndex.has(instr.local)) return undefined;
        break;
      default:
        break;
    }
    if (!vouched) {
      const w = writerOf(instr);
      if (w !== undefined && paramByIndex.has(w)) return undefined; // a written parameter cannot alias a caller slot
      if (w !== undefined && paramLoadOf.has(w) && paramLoadOf.get(w) !== instr) return undefined; // a second write of a read alias
    }
  }
  return { paramLoadOf };
}

/** A return law both plain-site branches keep: a scalar (or unit) result
 * only. A heap result's release needs the region's carrier frame. */
function plainLeafReturnIsScalar(callee: IrFunc): boolean {
  for (const instr of callee.body) {
    if (instr.k === "return" && instr.src !== undefined) {
      if (callee.locals[instr.src]?.heap === true) return false;
    }
  }
  return true;
}

/**
 * The strict branch: the read-only case set, gated on the callee's own
 * `paramWrites` per heap position. Answers the spliced instruction list with
 * its pending producer rewrites, or undefined when any check refuses (the
 * caller falls through to the summaries-vouched branch, then the region
 * path).
 */
function strictPlainLeafBody(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  site: { list: IrInstr[]; at: number; out: IrInstr[] },
  ctx: RewriteCtx,
  facts: OirFacts,
  scan: { paramLoadOf: Map<number, Extract<IrInstr, { k: "loadLocal" }>> },
): { body: IrInstr[]; rews: PendingBorrowRewrite[] } | undefined {
  // The whole-callee through-write gate, per heap position.
  for (let pos = 0; pos < callee.params.length; pos++) {
    if (callee.params[pos]!.heap !== true) continue;
    if (facts.paramWrites(callee, pos) !== "never") return undefined;
  }
  for (const instr of callee.body) {
    // Every heap-parameter mention must be that parameter's single-load read.
    for (const p of callee.params) {
      if (p.heap !== true) continue;
      if (!mentionsLocal(instr, p.index)) continue;
      if (instr.k !== "loadLocal" || instr.src !== p.index || instr.dst === p.index) return undefined;
    }
    // Every mention of a read temp must be the receiver (arg 0) of an
    // array/bytes access helper, or arg 0 of a hand-off call whose target's
    // own `paramWrites` summary is "never" — the through-write closure the
    // facts layer proves over the call graph, consumed here per target.
    for (const [t, producer] of scan.paramLoadOf) {
      if (instr === producer) continue;
      if (!mentionsLocal(instr, t)) continue;
      if (instr.k !== "call" || instr.args.length < 1 || instr.args[0] !== t) return undefined;
      if (instr.args.indexOf(t) !== 0) return undefined;
      if (!flatBorrowReceiver(instr.func)) {
        const target = ctx.funcsByName.get(instr.func);
        if (target === undefined || target.extern !== undefined) return undefined;
        if (target.extraResult !== undefined) return undefined;
        const tp = target.params[0];
        if (tp === undefined || tp.heap !== true) return undefined;
        if (facts.paramWrites(target, 0) !== "never") return undefined;
      }
      if (instr.args.slice(1).some((a) => scan.paramLoadOf.has(a))) return undefined;
    }
  }
  if (!plainLeafReturnIsScalar(callee)) return undefined;
  return substituteFlatParams(caller, call, callee, site, true);
}

/**
 * The summaries-vouched branch: both summaries answer "never" for every
 * heap position, so the substitution trusts them with no per-instruction
 * mention walk. The structural no-frame law (scanFlatLeafShape, the
 * consumed-before-end law for surviving heap locals, the scalar return)
 * still applies — those are the frame's questions, not the summaries'.
 */
function vouchedPlainLeafBody(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  site: { list: IrInstr[]; at: number; out: IrInstr[] },
  facts: OirFacts,
  scan: { paramLoadOf: Map<number, Extract<IrInstr, { k: "loadLocal" }>> },
): { body: IrInstr[]; rews: PendingBorrowRewrite[] } | undefined {
  const paramByIndex = new Set<number>(callee.params.map((p) => p.index));
  for (let pos = 0; pos < callee.params.length; pos++) {
    if (callee.params[pos]!.heap !== true) continue;
    if (facts.paramWrites(callee, pos) !== "never") return undefined;
    if (facts.paramBorrowable(callee, pos) !== "never") return undefined;
  }
  // Every heap non-parameter local is consumed before the body ends (the
  // shared role law): a surviving one needs a frame-end release and the
  // flat path has no frame. Parameter-read temps are exempt — rc-insert's
  // borrowed slots balance alive-at-exit by design.
  const consumed = new Set<number>();
  for (const instr of callee.body) {
    for (const local of callee.locals) {
      if (paramByIndex.has(local.index) || local.heap !== true) continue;
      if (scan.paramLoadOf.has(local.index)) continue; // a read temp: rc-insert's borrowed slots balance alive-at-exit
      if (consumesLocal(instr, local.index)) consumed.add(local.index);
    }
  }
  for (const local of callee.locals) {
    if (paramByIndex.has(local.index) || local.heap !== true) continue;
    if (scan.paramLoadOf.has(local.index)) continue; // a read temp: exempt as above
    if (!consumed.has(local.index)) return undefined;
  }
  if (!plainLeafReturnIsScalar(callee)) return undefined;
  // The producer rewrite is best-effort here: an argument that passes the
  // write-once temp law rides the borrowed producer (zero traffic); an
  // argument that is the caller's own binding substitutes directly (the
  // mapped body's borrow-role mentions read it without a count).
  return substituteFlatParams(caller, call, callee, site, false);
}

/**
 * The flat substitution both plain-site branches land in: every movable
 * parameter names its argument directly, and (strict mode, or best-effort
 * in vouched mode) every heap argument's write-once temp producer is
 * rewritten to a borrowed read so rc-insert's receiver selection collapses
 * the leaf's accesses onto the caller's own rows with no retain/release.
 * Appends the mapped locals to `caller.locals`; the budget-mismatch path in
 * transformList truncates them away, and a refusal here must leave no
 * locals behind (the append happens inside BodyMapper, so every refusal
 * return below happens BEFORE the mapper runs). The borrowed-producer
 * rewrites ride the answer as PENDING (see PendingBorrowRewrite) — the
 * eager in-place rewrite they replaced leaked the borrowed flag past a
 * refused site, whose kept call then consumed a borrowed alias as an owned
 * move (the refcount underflow the tensors golden suite caught).
 */
function substituteFlatParams(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  site: { list: IrInstr[]; at: number; out: IrInstr[] },
  strict: boolean,
): { body: IrInstr[]; rews: PendingBorrowRewrite[] } | undefined {
  const subst = new Map<number, number>();
  const produced: { pred: IrInstr; out: number }[] = [];
  let argIndex = 0;
  for (const param of callee.params) {
    if (param.wasm === "none") continue;
    const arg = call.args[argIndex]!;
    argIndex++;
    subst.set(param.index, arg);
    if (param.heap !== true) continue;
    if (caller.locals[arg]?.heap !== true) return undefined;
    if (mentionsInBody(caller, arg) !== 2) {
      if (strict) return undefined;
      continue; // vouched mode: the caller's own binding substitutes directly
    }
    let prodIdx = -1;
    for (let k = site.at - 1; k >= 0; k--) {
      if (writerOf(site.list[k]!) === arg) {
        prodIdx = k;
        break;
      }
    }
    if (prodIdx < 0) {
      if (strict) return undefined;
      continue;
    }
    const prod = site.list[prodIdx]!;
    if (prod.k !== "loadLocal" || prod.dst !== arg || prod.src === arg) {
      if (strict) return undefined;
      continue;
    }
    if (caller.locals[prod.src]?.heap !== true) {
      if (strict) return undefined;
      continue;
    }
    if (prod.borrow === true) continue; // already a borrowed read: nothing to rewrite
    const outIdx = site.out.lastIndexOf(prod);
    if (outIdx < 0) {
      if (strict) return undefined;
      continue;
    }
    produced.push({ pred: prod, out: outIdx });
  }
  if (call.dst !== undefined && caller.locals[call.dst]?.heap === true) return undefined;
  // The heap argument producers' borrowed-read rewrites stay PENDING (see
  // PendingBorrowRewrite): the substituted parameter's uses then read a
  // borrowed slot, and rc-insert's receiver selection moves the borrow onto
  // the access calls — once the site's caller applies the rewrites after
  // acceptance.
  const mapper = new BodyMapper(callee, caller.locals, call.dst, false, subst);
  return { body: mapper.mapList(callee.body), rews: produced };
}

/**
 * One mention's role under the borrowed REGION binding's own law. The
 * borrowed binding differs from the borrow passes' conversion (whose exact
 * role set `paramMentionsAreBorrow` spells): the mapped region keeps the
 * callee's own pre-RC body shape, whose reads of a heap parameter are plain
 * `loadLocal` temps — rc-insert gives each temp its own dup/consume cycle
 * and never touches the slot for them, so a plain read is a sound role
 * HERE where the borrowed-ABI conversion (which rewrites the mentions
 * themselves) cannot admit it. The full role set: reads (plain or borrowed
 * loads, field/payload/tag reads), writes through the base (storeField —
 * the standalone callee's own write-through, which the mapped body
 * reproduces exactly as the owned binding did), dup bumps (an owned copy
 * leaves; the slot keeps its reference), and borrowed call operands. Any
 * consuming, writing-of-the-slot, dropping, capturing, returning or moving
 * role refuses — a plain call argument, a `storeLocal` in either
 * direction, a `return`, an `allocClosure` capture, a call result.
 */
function regionBorrowMention(instr: IrInstr, paramSlot: number): boolean {
  switch (instr.k) {
    case "loadLocal":
      return instr.src === paramSlot && instr.dst !== paramSlot;
    case "dup":
      return instr.src === paramSlot && instr.dst !== paramSlot;
    case "loadField":
    case "loadPayload":
    case "enumTag":
      return instr.local === paramSlot && instr.dst !== paramSlot;
    case "storeField":
      return instr.local === paramSlot && instr.src !== paramSlot;
    case "dropField":
      return instr.local === paramSlot;
    case "call":
      if (instr.dst === paramSlot) return false;
      if (instr.borrowRecv === true) {
        return instr.args[0] === paramSlot && !instr.args.slice(1).includes(paramSlot);
      }
      if (instr.borrowArgs === true) return instr.args.includes(paramSlot);
      return false;
    case "callIndirect":
      if (instr.borrowRecv === true) {
        return instr.callee === paramSlot && !instr.args.includes(paramSlot);
      }
      return false;
    default:
      return false;
  }
}

/**
 * The borrowed binding's read-alias rename: the mapped body's plain read
 * temps of a borrowed parameter slot re-point at the plan's own source (the
 * caller's local the binding reads). The binding is a proven read alias
 * (`regionBorrowMention` admits exactly the read roles, and
 * `argumentTransferIsDup` proved the source keeps living), so a plain read
 * of the slot and a plain read of the source name the same object — and the
 * renamed shape is the one the escape promotion's read-temp law already
 * dissolves (the binding slot ends up unmentioned: no role to judge, no
 * frame slot to home, its load deleted as an empty read temp downstream).
 * Without the rename, the spliced body's second-level temps name the
 * binding slot and the promotion refuses the home — the wrapper-chain's own
 * per-call allocs would ride back in through the clone-shaped callees.
 */
function remapBorrowedReadTemps(
  body: IrInstr[],
  bindings: IrInstr[],
  planSlots: Set<number>,
): IrInstr[] {
  if (planSlots.size === 0) return body;
  // The mapped parameter slot -> the plan's source, read off the bindings
  // the mapper just emitted (each plan-admitted borrowed binding's dst IS
  // the mapped slot; its src is the plan's — possibly temp-folded —
  // source). The ABI's borrowedRecv bindings carry no plan source and
  // stay out of the map: their reads keep reading the slot.
  const slotToSource = new Map<number, number>();
  for (const b of bindings) {
    if (b.k === "loadLocal" && b.borrow === true && planSlots.has(b.dst)) slotToSource.set(b.dst, b.src);
  }
  if (slotToSource.size === 0) return body;
  const stack: IrInstr[][] = [body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "loadLocal" && instr.borrow !== true && slotToSource.has(instr.src)) {
        instr.src = slotToSource.get(instr.src)!;
      }
      pushSubLists(stack, instr);
    }
  }
  return body;
}

/**
 * The borrowed region binding's structural cross-check, per callee and
 * parameter: every mention of the parameter slot in the callee's body rides
 * a role the borrowed binding can honor (`regionBorrowMention`). The scan
 * is the binding's own proof and its fail-safe in one: a consuming,
 * moving, dropping or capturing shape refuses here — the owned binding
 * stays and a wrong summary trusted elsewhere can never green-light a
 * shape the RC discipline cannot honor. Cached per callee per iteration
 * (the scan is bounded by the callee's own body budget; the cache keeps
 * the per-site repeats free).
 */
function borrowScanAllows(callee: IrFunc, paramSlot: number, ctx: Pick<RewriteCtx, "borrowScan">): boolean {
  let perParam = ctx.borrowScan.get(callee.name);
  if (perParam === undefined) {
    perParam = new Map();
    ctx.borrowScan.set(callee.name, perParam);
  }
  const cached = perParam.get(paramSlot);
  if (cached !== undefined) return cached;
  let allowed = true;
  const stack: IrInstr[][] = [callee.body];
  walk: while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (mentionsLocal(instr, paramSlot) && !regionBorrowMention(instr, paramSlot)) {
        allowed = false;
        break walk;
      }
      pushSubLists(stack, instr);
    }
  }
  perParam.set(paramSlot, allowed);
  return allowed;
}

/**
 * The plain-site admission's dispatcher: strict first (the exact case set),
 * then the summaries-vouched branch, then undefined (the region path).
 * Refuses a function this pass iteration already rewrote — its cached facts
 * are stale until the next iteration's fresh face. The answer carries the
 * branch's pending producer rewrites beside the body.
 */
function buildPlainLeafBody(
  caller: IrFunc,
  call: Extract<IrInstr, { k: "call" }>,
  callee: IrFunc,
  site: { list: IrInstr[]; at: number; out: IrInstr[] },
  ctx: RewriteCtx,
): { body: IrInstr[]; rews: PendingBorrowRewrite[] } | undefined {
  const facts = ctx.facts;
  if (facts === undefined) return undefined;
  if (ctx.mutated.has(callee.name)) return undefined;
  // The cure's subject is the heap-argument leaf (the generic-leaf tax's
  // shape): a scalar-only leaf gains nothing — its region carries no RC
  // traffic to save — and the region path stays its pinned spelling.
  if (!callee.params.some((p) => p.heap === true)) return undefined;
  const scan = scanFlatLeafShape(callee, false);
  if (scan !== undefined) {
    const strict = strictPlainLeafBody(caller, call, callee, site, ctx, facts, scan);
    if (strict !== undefined) return strict;
  }
  const vouchedScan = scanFlatLeafShape(callee, true);
  if (vouchedScan === undefined) return undefined;
  return vouchedPlainLeafBody(caller, call, callee, site, facts, vouchedScan);
}

/** One fixpoint iteration's rewrite context. */
interface RewriteCtx {
  /** Callee by name for the sites this iteration may rewrite. */
  eligible: Map<string, IrFunc>;
  /** Whether each eligible callee's site wraps in a `blockScope`. */
  earlyBy: Map<string, boolean>;
  /** Per-caller maximum size (in the `instrCount` metric). */
  caps: Map<string, number>;
  /** Per-caller running size, updated as sites land. */
  currentSizes: Map<string, number>;
  /** Per-callee splice cost in declared local slots (one per iteration). */
  spliceSlots: Map<string, number>;
  /** Per-caller running declared-local slot count, updated as sites land. */
  declaredSlots: Map<string, number>;
  /** Global remaining mapped-instruction budget. */
  budget: { remaining: number };
  /** Sites applied during this iteration. */
  sites: { count: number };
  /**
   * The functions whose body carries `debugStep` stamps (the instrumented
   * build's step-hook sites), computed ONCE at pass entry: inlining never
   * adds stamps — a stamped callee is refused, so no stamped body is ever
   * copied — and no pass between the lowering and here introduces one, so
   * the set is exact for the whole fixpoint.
   */
  stepStamped: Set<string>;
  /**
   * The functions whose PASS-ENTRY body measures within INLINE_BODY_BUDGET,
   * computed ONCE at pass entry. The per-iteration eligibility loop reads
   * this set instead of re-measuring the current body: the fixpoint's own
   * cascade grows an admitted callee past the gate mid-run (its wrapper
   * sites splice in during iteration 1), and a re-measure would then refuse
   * the callee's own splice into ITS callers — the core call the budget
   * admitted at entry would keep its call forever. The grown body stays
   * bounded by the gates that re-measure at every site (the caller's
   * doubling cap, the global instruction budget, the declared-locals
   * ceiling), and entry sizes are pure functions of the input module, so
   * the byte-identical-output law holds.
   */
  entryWithinBudget: Set<string>;
  /** The trait-leaf admission's switch (inlineFunctions's parameter). */
  traitLeaf: boolean;
  /** The plain-site leaf borrow's switch (inlineFunctions's parameter). */
  leafBorrow: boolean;
  /** The facts-vouched borrowed region binding's switch (inlineFunctions's
   * parameter). */
  borrowBindings: boolean;
  /**
   * The facts face over this iteration's module, rebuilt at every
   * inlineOnePass (the manager's invalidation law: this pass mutates caller
   * bodies, so a fact cached across iterations could name moved
   * instructions). Undefined when the plain-site leaf admission is stood
   * down (the borrowed region binding walks its own structural law and
   * consumes no cached face).
   */
  facts: OirFacts | undefined;
  /** The module's functions by name, refreshed per iteration (the
   * hand-off targets' resolution). */
  funcsByName: Map<string, IrFunc>;
  /** The functions this iteration already rewrote: their cached facts are
   * stale (a splice can grow a parameter's alias set), so the plain-site
   * admission refuses them until the next iteration's fresh face. */
  mutated: Set<string>;
  /** The borrowed binding's structural mention-scan cache, per callee name
   * and parameter slot (the fail-safe walk's per-iteration memo). */
  borrowScan: Map<string, Map<number, boolean>>;
}

/**
 * One instruction list whose transformed instructions are being produced.
 * `transformList` drives a stack of these instead of recursing: lowered match
 * arms nest one `if` per arm, so the tree's depth grows with the arm count
 * and the recursive form overflowed the compiler stack on matches past ~5000
 * arms (the same failure `RcInserter.walk` and the emitter's `emitList` were
 * rewritten for; see rc.ts's WalkFrame). A child frame carries the `job` its
 * parent resumes with once the child's list is exhausted.
 */
interface TransformFrame {
  /** The instruction list this frame is walking. */
  instrs: IrInstr[];
  /** Index of the next instruction to process. */
  i: number;
  /** Transformed instructions produced so far. */
  out: IrInstr[];
  /** The frame that spawned this one; undefined for the root frame. */
  parent: TransformFrame | undefined;
  /** How the parent consumes this frame's result. */
  onDone: TransformJob | undefined;
}

/** What a parent frame does when a spawned child list finishes. */
type TransformJob =
  | { kind: "ifThen"; instr: Extract<IrInstr, { k: "if" }> }
  | {
      kind: "ifElse";
      instr: Extract<IrInstr, { k: "if" }>;
      /** The transformed then branch, kept from the finished then-child. */
      thenBranch: IrInstr[];
    }
  | { kind: "whileCond"; instr: Extract<IrInstr, { k: "while" }> }
  | {
      kind: "whileBody";
      instr: Extract<IrInstr, { k: "while" }>;
      /** The transformed condition instructions, kept from the finished child. */
      condInstrs: IrInstr[];
    }
  | { kind: "scopeBody" }
  | {
      kind: "switchArm";
      instr: Extract<IrInstr, { k: "switch" }>;
      /** The arm walked next: the cases in order, then the fallback. */
      arm: number;
      /** Finished arms' transformed bodies, in arm order. */
      done: IrInstr[][];
    };

function transformList(list: IrInstr[], caller: IrFunc, ctx: RewriteCtx): IrInstr[] {
  // Explicit-stack traversal: each `if`/`while`/`blockScope` spawns child
  // frames that run to completion before the parent resumes after them, so
  // the JS stack depth stays independent of the instruction tree's depth.
  // Children of one instruction are spawned in the recursive form's order
  // (then before else, condition before body) and each assembled instruction
  // lands in the parent's `out` at the `if`/`while`'s position, so site
  // order, budget accounting, and output bytes match the recursive form.
  const stack: TransformFrame[] = [
    { instrs: list, i: 0, out: [], parent: undefined, onDone: undefined },
  ];
  let result: IrInstr[] | undefined;

  drive: while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;

    // Frame exhausted: fold its result into the parent, or return it.
    if (fr.i >= fr.instrs.length) {
      const out = fr.out;
      stack.pop();
      if (fr.parent === undefined) {
        result = out;
        break;
      }
      const parent = fr.parent!;
      const job = fr.onDone!;
      switch (job.kind) {
        case "ifThen":
          // Then list done: run the else list next; the assembly waits for it.
          stack.push({
            instrs: job.instr.else,
            i: 0,
            out: [],
            parent,
            onDone: { kind: "ifElse", instr: job.instr, thenBranch: out },
          });
          continue drive;
        case "ifElse":
          parent.out.push({ k: "if", cond: job.instr.cond, then: job.thenBranch, else: out });
          break;
        case "whileCond":
          stack.push({
            instrs: job.instr.body,
            i: 0,
            out: [],
            parent,
            onDone: { kind: "whileBody", instr: job.instr, condInstrs: out },
          });
          continue drive;
        case "whileBody":
          parent.out.push({
            k: "while",
            condInstrs: job.condInstrs,
            cond: job.instr.cond,
            body: out,
          });
          break;
        case "scopeBody":
          parent.out.push({ k: "blockScope", body: out });
          break;
        case "switchArm": {
          // One arm done: walk the next, or assemble the node when all ran.
          const arms = [...job.instr.cases.map((c) => c.body), job.instr.fallback];
          const done = [...job.done, out];
          if (job.arm + 1 < arms.length) {
            stack.push({
              instrs: arms[job.arm + 1]!,
              i: 0,
              out: [],
              parent,
              onDone: { kind: "switchArm", instr: job.instr, arm: job.arm + 1, done },
            });
            continue drive;
          }
          parent.out.push({
            k: "switch",
            cond: job.instr.cond,
            base: job.instr.base,
            cases: job.instr.cases.map((c, m) => ({ body: done[m]! })),
            fallback: done[done.length - 1]!,
          });
          break;
        }
      }
      continue;
    }

    const instrs = fr.instrs;
    const i = fr.i;
    fr.i++;
    const instr = instrs[i]!;
    const out = fr.out;

    if (instr.k === "call") {
      const callee = ctx.eligible.get(instr.func);
      if (callee !== undefined && siteEligible(instr, callee, ctx.traitLeaf)) {
        // The locals ceiling first: the splice's frame cost is known from the
        // callee alone, so the refused site never appends the mapped copy's
        // locals at all. The instruction-budget path below keeps its own
        // append-then-truncate shape.
        const spliceCost = ctx.spliceSlots.get(instr.func) ?? 0;
        const slotsNow = ctx.declaredSlots.get(caller.name) ?? declaredLocalSlots(caller);
        if (slotsNow + spliceCost > INLINE_LOCALS_CEILING) {
          out.push(instr);
          continue;
        }
        const early = ctx.earlyBy.get(instr.func)!;
        const localsMark = caller.locals.length;
        const built = buildSiteBody(caller, instr, callee, early, { list: instrs, at: i, out }, ctx.traitLeaf, ctx);
        const site = built.body;
        const size = instrCount(site);
        const cap = ctx.caps.get(caller.name) ?? Infinity;
        if (ctx.budget.remaining >= size && (ctx.currentSizes.get(caller.name) ?? 0) + size <= cap) {
          ctx.budget.remaining -= size;
          ctx.currentSizes.set(caller.name, (ctx.currentSizes.get(caller.name) ?? 0) + size);
          ctx.declaredSlots.set(caller.name, slotsNow + spliceCost);
          ctx.sites.count++;
          // The borrowed bindings land only now: a refused site kept its
          // call, its temps and its producers untouched — the flat paths'
          // borrowed-producer rewrites (the flat substitution's caller-side
          // half) and the region plan's temp-fold deletions alike. Applying
          // them here, past the acceptance test, is what keeps a site the
          // site-time gates refuse from leaving a half-applied plan behind:
          // a leaked borrowed flag on a producer whose surviving consumer is
          // the kept call reads as an owned move, and the callee's frame-end
          // parameter drop releases an object nobody transferred.
          for (const rew of built.rews) {
            applyPendingBorrowRewrite(out, rew);
          }
          for (const producer of built.deletions) {
            const at = out.lastIndexOf(producer);
            if (at >= 0) out.splice(at, 1);
          }
          out.push(...site);
          continue;
        }
        // Over budget: keep the call and discard the mapped copy's locals.
        caller.locals.length = localsMark;
      }
      out.push(instr);
      continue;
    }
    if (instr.k === "if") {
      stack.push({
        instrs: instr.then,
        i: 0,
        out: [],
        parent: fr,
        onDone: { kind: "ifThen", instr },
      });
      continue drive;
    }
    if (instr.k === "switch") {
      stack.push({
        instrs: instr.cases[0]!.body,
        i: 0,
        out: [],
        parent: fr,
        onDone: { kind: "switchArm", instr, arm: 0, done: [] },
      });
      continue drive;
    }
    if (instr.k === "while") {
      stack.push({
        instrs: instr.condInstrs,
        i: 0,
        out: [],
        parent: fr,
        onDone: { kind: "whileCond", instr },
      });
      continue drive;
    }
    if (instr.k === "blockScope") {
      stack.push({
        instrs: instr.body,
        i: 0,
        out: [],
        parent: fr,
        onDone: { kind: "scopeBody" },
      });
      continue drive;
    }
    out.push(instr);
  }

  return result!;
}

/**
 * The mechanical-replacement allowance for one caller: the mapped size of
 * every eligible call site in its body (nested lists included). Computed per
 * iteration over that iteration's eligibility, and added on top of the
 * doubling cap so hot many-site callees inline completely.
 */
function callSiteAllowance(fn: IrFunc, eligible: Map<string, IrFunc>, traitLeafAdmitted: boolean): number {
  let allowance = 0;
  const stack: IrInstr[][] = [fn.body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call") {
        const callee = eligible.get(instr.func);
        if (callee !== undefined && siteEligible(instr, callee, traitLeafAdmitted)) {
          const movable = callee.params.filter((p) => p.wasm !== "none").length;
          allowance += instrCount(callee.body) + movable + 1;
        }
      } else {
        pushSubLists(stack, instr);
      }
    }
  }
  return allowance;
}

/** One fixpoint iteration: rewrite what the budgets admit, in module order. */
function inlineOnePass(module: IrModule, startSizes: Map<string, number>, ctx: RewriteCtx): number {
  const funcs = new Map<string, IrFunc>();
  for (const fn of module.funcs) funcs.set(fn.name, fn);

  // The plain-site leaf borrow's per-iteration face (the invalidation law:
  // the caller bodies below are about to mutate, so nothing survives from
  // the previous iteration) and the mutation tracker that keeps the
  // admission off the functions this iteration has already rewritten.
  ctx.funcsByName = funcs;
  ctx.mutated = new Set();
  ctx.borrowScan = new Map();
  ctx.facts = ctx.leafBorrow || ctx.borrowBindings ? oirFacts(module) : undefined;

  // Call graph over every function, edges in module order (deterministic SCC).
  // Dead callers are NOT skipped: the emitter's reachability walk drops dead
  // functions anyway, and a few wasted budget units on dead call sites cost
  // less than a second reachability walk per iteration would.
  const edges = new Map<string, string[]>();
  const edgeSet = new Set<string>();
  const names: string[] = [];
  for (const fn of module.funcs) {
    names.push(fn.name);
    const succ: string[] = [];
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "call") {
          const key = `${fn.name}->${instr.func}`;
          if (funcs.has(instr.func) && !edgeSet.has(key)) {
            edgeSet.add(key);
            succ.push(instr.func);
          }
        } else {
          pushSubLists(stack, instr);
        }
      }
    }
    edges.set(fn.name, succ);
  }
  const cyclic = cyclicNames(names, edges);

  // Callee eligibility, decided once per iteration.
  const eligible = new Map<string, IrFunc>();
  const earlyBy = new Map<string, boolean>();
  for (const fn of module.funcs) {
    // An extern has no body to splice in: treating its empty body as
    // inlinable would DELETE the call site, so the host function would never
    // run and the import would vanish from the module.
    if (fn.extern !== undefined) continue;
    // A `noInline` callee keeps its calls: the flag marks a function whose
    // one splice-shaped caller cannot prove the merged slots balanced (the
    // Result-main Err epilogue's Show printer, called on the trap path —
    // see IrFunc.noInline).
    if (fn.noInline === true) continue;
    // An unwind build's pad facts live beside the body: the
    // callee's landing pad replays ITS registrations behind ITS pad-flag
    // locals, and a splice remaps the body's stores to fresh caller slots
    // while the pad (never spliced) would still read the callee's — the
    // guard and the registration would disagree. The pad-carrying callee
    // keeps its calls: its own try_table wrapper is exactly what makes its
    // defers and frame slots run on the trap path, and an abort build
    // (padDefers undefined everywhere) never trips the guard.
    if (fn.padDefers !== undefined && fn.padDefers.length > 0) continue;
    // The body budget measures the PASS-ENTRY body (ctx.entryWithinBudget),
    // never the current one: the fixpoint's own cascade grows a callee past
    // the gate mid-run — a callee admitted at entry has its wrapper sites
    // splice in during the first iteration, so a mid-run re-measure would
    // refuse the very splice the entry budget admitted, and the callee's
    // own call sites would keep their calls forever. The grown body stays
    // bounded by the gates that re-measure at every site: the caller's
    // doubling cap, the global instruction budget and the declared-locals
    // ceiling all pay the splice's real cost.
    if (cyclic.has(fn.name) || !ctx.entryWithinBudget.has(fn.name)) continue;
    // The instrumented build's step sites stay in their own frames (the
    // misattribution law on carriesStepSites); an unstamped body — every
    // plain debug and release build — is unaffected, and the walk is the
    // pass-entry set lookup, never a per-iteration body scan.
    if (ctx.stepStamped.has(fn.name)) continue;
    const shape = analyzeCalleeShape(fn.body);
    if (shape.strayControl) continue;
    // The loop-return-beside-mid-body-return relay shape keeps its call:
    // the OIR seal's loop-leave hand-off mis-models it (the balance
    // verifier refuses the spliced carrier with E9000 —
    // examples/toml-config.rho's TomlValue__findEntry; master's own dist
    // refuses identically at the same admission, so this is the splice
    // machinery's latent edge, not this tree's). The refusal is the whole
    // class, not one measured layout: any callee carrying both an in-loop
    // return and a non-loop, non-trailing return stays a call until the
    // hand-off is re-derived. The shapes without that second return splice
    // and run (the tailrec-produced loop's single mid-loop return,
    // inline.test.ts's pin; the loop-return-plus-trailing shape,
    // inline-enums.test.ts's boxed-layout pin); the `?`-desugared returns
    // sit outside loops and carry no in-loop return — the census wrapper
    // chain's own shape stays admitted.
    if (shape.loopReturnBesideMidBodyReturn) continue;
    if (fn.wasmRet !== "none") {
      // A value-returning callee must produce its result through a return
      // instruction; the lowerer ends every such body's top level with
      // `return` or the unreachable stack-shape filler.
      if (shape.returns === 0) continue;
      const lastTop = fn.body[fn.body.length - 1];
      if (lastTop === undefined || (lastTop.k !== "return" && lastTop.k !== "unreachable")) continue;
      if (lastTop.k === "return" && lastTop.src === undefined) continue;
    }
    eligible.set(fn.name, fn);
    earlyBy.set(fn.name, !(shape.returns === 0 || (shape.returns === 1 && shape.trailingOnly)));
  }
  ctx.eligible = eligible;
  ctx.earlyBy = earlyBy;
  // The splice costs: one frame measurement per eligible callee per
  // iteration, beside the shape scan above.
  ctx.spliceSlots = new Map();
  for (const [name, fn] of eligible) ctx.spliceSlots.set(name, spliceLocalSlots(fn));

  // Per-caller caps for this iteration: the caller's own code may double from
  // its pass-entry size; its own eligible call sites' mechanical replacement
  // is admitted on top (see callSiteAllowance).
  for (const fn of module.funcs) {
    const start = startSizes.get(fn.name) ?? 0;
    ctx.caps.set(fn.name, MAX_CALLER_GROWTH * start + callSiteAllowance(fn, eligible, ctx.traitLeaf));
  }

  // Rewrite callers in module order.
  for (const fn of module.funcs) {
    if (ctx.budget.remaining <= 0) break;
    const beforeCount = ctx.sites.count;
    const after = transformList(fn.body, fn, ctx);
    if (ctx.sites.count > beforeCount) {
      fn.body = after;
      ctx.mutated.add(fn.name);
    }
  }
  return ctx.sites.count;
}

/**
 * Run user-function inlining over every function of the module, to a fixpoint
 * or until a budget closes. Mutates function bodies and caller local lists in
 * place, like the other IR passes. `budgetScale` (default 1) scales the
 * global instruction budget down — the per-caller growth caps stay at the
 * unscaled constant — so the size
 * level passes 0.5 ("the inline budgets down"): the same pass, the same
 * deterministic order, fewer sites admitted. `traitLeaf` (default true)
 * admits the monomorphized trait leaf at its borrowed-receiver sites and
 * its flat no-frame substitution; false refuses both, so every trait-method
 * site keeps its call — the pre-cure shape the trait-call tax's A/B
 * records take their baseline from. `leafBorrow` (default true) admits the
 * plain-site leaf borrow — a monomorphized generic (or plain) leaf whose
 * heap arguments the facts' callee summaries let borrow read-only splices
 * flat with no frame, no region and no per-element retain/release; false
 * refuses it, so every plain-call leaf site keeps the region path's
 * argument transfer — the pre-cure shape the generic-leaf tax's A/B
 * records take their baseline from. `borrowBindings` (default true)
 * admits the borrowed region binding — a spliced callee's heap parameter
 * whose body passes the structural mention law (`borrowScanAllows`) and
 * whose argument transfer is the dup shape (`argumentTransferIsDup`) binds
 * as a borrowed read: no argument dup, no region frame-end release, the
 * reference count and the death moment both unchanged. False refuses it,
 * so every region binding keeps the owned move — the pre-cure shape this
 * admission's A/B records take their baseline from.
 */
export function inlineFunctions(
  module: IrModule,
  budgetScale = 1,
  traitLeaf = true,
  leafBorrow = true,
  borrowBindings = true,
): InlineResult {
  const capGrowth = Math.floor(MAX_CALLER_GROWTH * budgetScale);
  const globalBudget = Math.floor(GLOBAL_INSTR_BUDGET * budgetScale);
  const startSizes = new Map<string, number>();
  const caps = new Map<string, number>();
  const currentSizes = new Map<string, number>();
  const entryWithinBudget = new Set<string>();
  for (const fn of module.funcs) {
    const size = instrCount(fn.body);
    startSizes.set(fn.name, size);
    caps.set(fn.name, capGrowth * size);
    currentSizes.set(fn.name, size);
    if (size <= INLINE_BODY_BUDGET) entryWithinBudget.add(fn.name);
  }
  const ctx: RewriteCtx = {
    eligible: new Map(),
    earlyBy: new Map(),
    caps,
    currentSizes,
    spliceSlots: new Map(),
    declaredSlots: new Map(),
    budget: { remaining: globalBudget },
    sites: { count: 0 },
    stepStamped: new Set(module.funcs.filter((fn) => carriesStepSites(fn.body)).map((fn) => fn.name)),
    entryWithinBudget,
    traitLeaf,
    leafBorrow,
    borrowBindings,
    facts: undefined,
    funcsByName: new Map(),
    mutated: new Set(),
    borrowScan: new Map(),
  };
  // The declared-slot counts the ceiling gates: computed once at pass entry
  // and advanced by every accepted splice (no function joins the module mid
  // fixpoint, so the map stays complete).
  for (const fn of module.funcs) ctx.declaredSlots.set(fn.name, declaredLocalSlots(fn));
  let iterations = 0;
  while (iterations < MAX_ITERATIONS) {
    const before = ctx.sites.count;
    inlineOnePass(module, startSizes, ctx);
    iterations++;
    const applied = ctx.sites.count - before;
    if (applied === 0 || ctx.budget.remaining <= 0) break;
  }
  return { sites: ctx.sites.count, iterations };
}
