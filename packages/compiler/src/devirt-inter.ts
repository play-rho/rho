/**
 * Interprocedural devirtualization: per-call-site specialization of a callee
 * whose dispatch-able values arrive with provable identities.
 *
 * The same-frame pass (`devirt.ts`, immediately before this one) rewrites a
 * `callIndirect` whose callee local provably holds a same-function
 * `allocClosure` object. It cannot see across a call boundary: when the
 * function that DISPATCHES receives the fn value as a parameter — or reads it
 * from a field of a struct parameter — the `call_indirect` stays and the
 * callee's loop runs dynamically dispatched (`lab/notes/std-iter-lazy.md`
 * measured std/iter's lazy driver at ~2x the hand-rolled loop on exactly this
 * shape: the terminal's fused loop reads its stage closures from the view
 * struct's fields, and the construction that gives them identities happened
 * in the caller, after the inliner had flattened it there).
 *
 * The shape this pass takes, and why it needs no return-value summaries: the
 * inliner has already flattened the construction chain into the caller by the
 * time the pass runs (pipeline position below), so a caller-side walk over
 * the SAME fact machinery the same-frame pass uses can prove, at a direct
 * `call G(args)` site, what each argument holds — the object of a specific
 * `allocClosure` site (a fn value), of an `allocDyn` site (a trait-object
 * box), or of an `allocStruct` site whose fields themselves carry facts (a
 * heap struct holding fn values and the scalar constants beside them). The
 * pass then CLONES G — a fresh IrFunc, body copied verbatim, name `$d<n>` —
 * seeds the clone's parameter facts with the site's facts, runs the rewriting
 * walk over the clone, and redirects the site to it. Every rewrite the seeded
 * walk lands is one the same-frame pass's own laws justify, applied to a
 * frame whose every caller is a proven site:
 *
 * - a `callIndirect` whose callee's fact is a closure object becomes a direct
 *   `call` of `table[fnSlot]`, the callee riding as argument 0 exactly as the
 *   indirect site passed it (the same ABI-identical rewrite `devirt.ts`
 *   makes, same bare-slot-load shape check, same loop-stability gate);
 * - a `callIndirect` through a trait-object box whose fact is an `allocDyn`
 *   becomes a direct `call` of `table[vtableSlot + bias]` — the box's +12 is
 *   the vtable base and the site's slot operand is that base plus the
 *   method's declaration index (a `binop add` over a `const`, or the bare
 *   read when the index is zero), so the table entry is static exactly when
 *   the box is;
 * - a non-heap `loadField` whose struct fact carries a SCALAR constant at
 *   that offset — the `hasKeep: false`, `limit: -1` words the view struct
 *   construction folded into its field temps — becomes a `const`, so the
 *   dormant-stage branches and take-bound checks downstream fold in the
 *   constant pass that runs after this one. The fold's RC safety reads the
 *   destination temp's own `heap` flag (a fn-value handle loads exactly like
 *   a scalar at the instruction level; the temp's flag is the discipline):
 *   only a non-heap temp folding to the load's own width rewrites. Heap
 *   field loads are never rewritten — their retain/release pairs are the
 *   ordinary discipline and only facts ride.
 *
 * Soundness rests on the two written-once laws the same-frame pass already
 * states, extended across the boundary: a closure object's funcref slot (+12)
 * and a dyn box's vtable slot (+12) are written exactly once at creation and
 * the surface language cannot name them, so "this argument holds the object
 * of THAT allocation site" implies "a dispatch through it lands on the table
 * entry the site names" — wherever the object travels, escaped or not. A
 * struct field's fact is written once at the construction and dies at any
 * `storeField` through any alias (the kill sweeps every local whose fact
 * names the same construction site, so a borrowed-view write cannot leave a
 * stale fact behind). What the analysis cannot trace, it refuses: a value
 * that reached a local through any untracked channel (a call result, an
 * array element, a redefinition, a branch merge whose arms disagree) has no
 * fact, the site stays a call to the original, and the original's indirect
 * form serves it — the refusal discipline is the same escape-shaped one the
 * other passes use, a proof arriving only through tracked channels. A
 * statically-dead arm (an `if` whose folded condition takes the other side)
 * is not rewritten — its dispatches stay for any dynamic path, and there is
 * none.
 *
 * Cloning never touches `module.table` (the original stays the table's
 * target, so indirect dispatch through any other object keeps working), never
 * touches the original (unprovable sites keep calling it; when every site
 * redirects and no table slot or export names it, the emitter's reachability
 * walk drops it), and never inlines: a clone is an ordinary IrFunc that
 * rc-insert, the balance verifier and the emitter treat like any other
 * function — the clone's direct calls are ordinary inlining fuel for the wasm
 * engine, the same fuel the same-frame pass's rewrites turned out to be. A
 * clone never carries the base's export flags (the original stays the
 * module's export; a specialization is a private frame).
 *
 * Budgets (the item's two bounds):
 * - the inliner's budget mechanism: total cloned volume is capped in the
 *   inliner's own instruction metric at the inliner's global budget value
 *   (halved at the size level, the inliner's own `budgetScale` law), and a
 *   clone is attempted only when the site carries at least one fact;
 * - the monomorphizer's instance law: one clone per distinct seed key per
 *   base function (the key serializes the seeded facts, so two sites with
 *   provably equal arguments share one instance), at most
 *   MAX_INSTANCES_PER_FUNCTION instances per base function, and a
 *   specialization chain (a clone's rewritten site cloning ITS callee) at
 *   most MAX_SPECIALIZATION_DEPTH deep — the finite-instance shape
 *   MAX_INSTANTIATION_DEPTH gives generic monomorphization.
 *
 * Instrumented builds refuse every clone whose body carries `debugStep`
 * stamps (the same misattribution law the inliner states): a clone runs
 * under a new function name and a stop armed on the original's site would
 * never hit it. Plain debug and release builds stamp nothing, so the gate
 * is silent there.
 *
 * Position: immediately after `devirtualizeCalls`, before constant folding —
 * after the inliner (the flattened construction chain is the analysis's
 * evidence) and after the same-frame pass (whose rewrites have already
 * taken every dispatch this pass would otherwise re-prove inside the
 * caller). Both optimizing levels run it — on dispatch-heavy code the pair
 * (this pass plus its second inline round) is net-shrink, the dead
 * originals and collapsed dispatch frames outweighing the clone copies, so
 * the size level rides it at the halved inline budgets exactly as the
 * first round does — and `none` builds never run it.
 *
 * Determinism: functions walk in module order (clones appended at the end
 * join the same order), sites report in body walk order, clone names serial,
 * instance keys dedup first-come, site ids register in walk order —
 * identical input produces byte-identical output. Both walks run on explicit
 * work stacks: match arm chains nest one block per arm and bodies in the
 * wild are thousands of blocks deep (the 5000-arm match pins exactly that).
 */

import { IrFunc, IrInstr, IrLocal, IrModule } from "./ir.js";
import { WasmVal } from "./types.js";
import { carriesStepSites, instrCount } from "./inline.js";

/** Byte offset of the funcref/vtable slot inside a closure or dyn object (see ir.ts's allocClosure/allocDyn). */
const CLOSURE_FN_SLOT_OFFSET = 12;

/**
 * Total instructions (the inliner's `instrCount` metric) this pass may add
 * across a module — the same number the inliner's global budget carries, so
 * "bounded by the same budget the inliner uses" is literal.
 */
export const SPECIALIZE_GLOBAL_INSTR_BUDGET = 25_000;

/**
 * Maximum clones of one base function. The monomorphizer's instance law in
 * miniature: the instance set stays finite and small, and a module that
 * calls a fn-taking function with more distinct provable arguments than this
 * keeps the indirect form on the rest.
 */
export const MAX_INSTANCES_PER_FUNCTION = 4;

/**
 * Maximum specialization depth: a clone whose own rewritten call sites
 * clone THEIR callees is one level deeper. std/iter's lazy chain needs two
 * (the terminal, then the composed stage closure); the cap leaves room for
 * a third layer and still bounds clone-of-clone cascades.
 */
const MAX_SPECIALIZATION_DEPTH = 4;

/** Worklist rounds over the whole module (clones of clones converge within two). */
const MAX_ROUNDS = 8;

// ---------------------------------------------------------------- the facts --

/**
 * One local's proven identity. `site` names the allocation instruction the
 * fact came from (a registry id, stable across the whole pass run — the
 * canonical instance keys serialize it), so two closure sites sharing a
 * funcref slot stay distinct facts.
 */
type DevirtFact =
  | {
      /** A closure object: dispatch lands on `table[fnSlot]`; captures carry their own facts. */
      kind: "cl";
      fnSlot: number;
      site: number;
      /** Capture offset -> the object the capture holds (only tracked ones). */
      caps: ReadonlyMap<number, DevirtFact>;
    }
  | {
      /** A trait-object box: dispatch lands on `table[vtable + methodIndex]`. */
      kind: "dyn";
      vtable: number;
      site: number;
    }
  | {
      /** A heap struct object whose fields carry facts (objects or scalar constants). */
      kind: "struct";
      site: number;
      fields: ReadonlyMap<number, DevirtFact>;
      /**
       * The fact was read out of a closure object's capture map (or out of
       * another shared struct's fields): the object is heap state every
       * invocation of every capturing frame may write, and the kill law is
       * frame-local, so the construction-time scalar words it carries answer
       * nothing downstream. Identities ride (nested closure and dyn facts,
       * the site tag itself); the mark rides the fact's own struct
       * projections. See the loadField case in walkList.
       */
      shared?: true;
    }
  | {
      /** A known non-heap scalar (the constant words beside a struct's fn fields). */
      kind: "num";
      wasm: WasmVal;
      value: number | bigint;
    };

/**
 * Whether the function writes through its borrowed parameter — a
 * `storeField`/`dropField` naming it (the mut-self method's field writes),
 * or a copy of the parameter reaching anywhere in the body (delegation;
 * the write may live one call down, so a copied receiver counts as
 * write-capable). The closure-thunk shape never qualifies: its env reads
 * its captures through field loads, which break the copy chain, and the
 * captures are written once at creation.
 */
function writesThroughParam(fn: IrFunc, paramIndex: number): boolean {
  const param = fn.params[paramIndex]?.index;
  if (param === undefined) return true;
  const stack: IrInstr[][] = [fn.body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "storeField" || instr.k === "dropField") {
        if (instr.local === param) return true;
      } else if (instr.k === "loadLocal" && instr.src === param) {
        return true;
      }
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return false;
}

/** Canonical serialization: instance keys and loop-stability equality both read it. */
function factKey(f: DevirtFact): string {
  switch (f.kind) {
    case "cl": {
      // A capture-free closure fact keys on its funcref slot alone: the
      // shared per-(function, signature) thunk means two sites pass
      // dispatch-identical objects, and the instance law wants them to share
      // one specialization. A capture-bearing fact keeps its site — the
      // same closure expression evaluated twice can hold different
      // capture objects, and the capture facts are the clone's evidence.
      if (f.caps.size === 0) return `cl#${f.fnSlot}`;
      const caps = [...f.caps]
        .map(([off, cf]) => `${off}=${factKey(cf)}`)
        .sort()
        .join(",");
      return `cl#${f.fnSlot}@${f.site}{${caps}}`;
    }
    case "dyn":
      return `dyn#${f.vtable}@${f.site}`;
    case "struct": {
      // The shared mark is part of the evidence: a capture-crossed copy of a
      // construction and the construction itself answer different questions
      // (the mark refuses the scalar words), so they never share a clone.
      if (f.fields.size === 0) return `st${f.shared === true ? "!" : ""}@${f.site}`;
      const fields = [...f.fields]
        .map(([off, cf]) => `${off}=${factKey(cf)}`)
        .sort()
        .join(",");
      return `st${f.shared === true ? "!" : ""}@${f.site}{${fields}}`;
    }
    case "num":
      return `num:${f.wasm}:${f.value}`;
  }
}

/** A key no real fact serializes to (every fact key starts with a kind tag). */
const UNKNOWN_KEY = "?";

/**
 * The locals one instruction reads as operands (the same mapping the
 * same-frame pass's read counter spells). The walker consumes each operand
 * read exactly once, so a fact whose reader is gone can be dropped: a dead
 * local's entry is pure map weight, and on deeply nested match chains the
 * accumulated guard constants would otherwise ride every later branch copy
 * (a quadratic: the map at depth k held ~4k entries and every `if` merge
 * copied, compared and serialized all of them). Soundness: a fact is
 * consulted only through a read of its local —
 * an argument's `provable`, a dispatch's callee, a load's base, a copy's
 * source — and the consume runs after that read, so the kill is invisible
 * to every decision the walk makes.
 */
function readLocals(instr: IrInstr): number[] {
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "groupGet":
    case "groupSet":
    case "simdSplat":
    case "simdExtractLane":
      return [instr.src];
    case "simdReplaceLane":
      return [instr.src, instr.value];
    case "binop":
      return [instr.lhs, instr.rhs];
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "drop":
    case "dropField":
      return [instr.local];
    case "call":
      return instr.args;
    case "callIndirect":
      return [instr.callee, instr.slot, ...instr.args];
    case "if":
    case "switch":
      return [instr.cond];
    case "while":
      return [instr.cond];
    case "return":
      return instr.src !== undefined ? [instr.src] : [];
    case "declareLocal":
      return instr.init !== undefined ? [instr.init] : [];
    case "concatN":
      return [...instr.pieces];
    case "allocStruct":
      return instr.fields.map((f) => f.src);
    case "allocEnum":
    case "enumInit":
      return instr.payloads.map((p) => p.src);
    case "allocClosure":
      return instr.captures.map((c) => c.src);
    case "allocDyn":
      return [instr.payload];
    case "groupInit":
      return instr.fields.map((f) => f.src);
    case "storeField":
      return [instr.local, instr.src];
    default:
      return [];
  }
}

/** Total operand reads of every local in one body (explicit stack, not recursion). */
function countReads(body: IrInstr[]): Map<number, number> {
  const reads = new Map<number, number>();
  const stack: IrInstr[][] = [body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      for (const local of readLocals(instr)) {
        reads.set(local, (reads.get(local) ?? 0) + 1);
      }
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return reads;
}

// ------------------------------------------------------- the reusing helpers --

/** The dst this instruction writes (a fresh value into a local), if any. */
function writtenLocal(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadStaticString":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "enumInit":
    case "loadLocal":
    case "groupInit":
    case "groupGet":
    case "groupSet":
    case "dup":
    case "storeLocal":
    case "binop":
    case "unop":
    case "simdSplat":
    case "simdExtractLane":
    case "simdReplaceLane":
    case "convertInt":
    case "convert":
    case "reinterpret":
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
    case "callIndirect":
      return instr.dst;
    default:
      return undefined;
  }
}

/**
 * One recorded assignment inside a loop cycle: a snapshot fact (an
 * allocation, a field projection), a copy of another local, or an unknown
 * redefinition. The stability fixpoint resolves copies through their
 * sources; snapshot facts contribute their own key.
 */
interface AssignSource {
  fact?: DevirtFact;
  /** A field/capture projection: the base local the read answered through. */
  from?: number;
  copyOf?: number;
  unknown?: true;
}

/** One direct-call site reported by a collect walk, with its argument facts. */
interface CallSiteReport {
  instr: Extract<IrInstr, { k: "call" }>;
  /** Per-argument fact (or undefined); the facts' keys gate on loop stability. */
  argFacts: (DevirtFact | undefined)[];
}

/** Copy a fact through a copy/move: dst takes src's identity, src keeps its own. */
function transferFact(facts: Map<number, DevirtFact>, src: number, dst: number): void {
  const fact = facts.get(src);
  if (fact !== undefined) facts.set(dst, fact);
  else facts.delete(dst);
}

/**
 * The one-function walk: the same-frame pass's structure (explicit work
 * stack, per-branch fact copies with disagreement kills, per-loop recording
 * pass and stability fixpoint, gated walks over loop bodies) with the fact
 * domain widened from a table-slot number to `DevirtFact` and two modes:
 * - collect: mutates nothing; reports every direct `call` site with the
 *   argument facts live at it (each gated on loop stability exactly like a
 *   rewrite would be);
 * - rewrite: collects `callIndirect` rewrites and `loadField` constant folds
 *   and applies them on `run()`.
 */
class Walker {
  /** Loop-stability gate: local -> the only fact it may hold inside the active loop. */
  private stable: Map<number, DevirtFact> | null = null;
  /** Active assignment records; non-null exactly while recording. */
  private recs: Map<number, AssignSource[]>[] | null = null;
  private rewrites: { list: IrInstr[]; index: number; build: () => IrInstr }[] = [];
  /** The work stack: every walkList call schedules its driver here. */
  private readonly work: (() => void)[] = [];
  /**
   * Remaining operand reads per local over the walked body's whole text.
   * A fact whose count reached zero is dropped (`consume`): a dead local's
   * entry is pure map weight riding every later branch copy. Loop phases
   * re-walk the same text, so a `while` journals the map's mutations
   * (`countsLogLocal`/`countsLogPrev`) and undoes them between the record
   * walk, the gated walk and the post-loop code — each phase starts from
   * the entry counts, and no phase sees another's decrements. The undo
   * costs the phase's own decrements; a whole-map snapshot per `while`
   * would put a function-sized cost on every loop (the snapshot and both
   * restores), three times over on the nested phases.
   */
  private remaining: Map<number, number>;
  /**
   * The mutation journal, open only while a `while`'s window is live
   * (`countsWindows` > 0, from the case through its last-scheduled
   * restore): `consume` records each count it touches and the restores
   * pop back to the window's mark. Two SMI arrays rather than entry
   * objects — a boxed record per operand read would spend the cure's own
   * win as allocation.
   */
  private countsLogLocal: number[] = [];
  private countsLogPrev: number[] = [];
  /** Live snapshot windows (a `while` case opens one; its last restore closes it). */
  private countsWindows = 0;
  /** Rewrites + folds collected (the clone commit gate reads this). */
  rewriteCount = 0;
  /** Whether a callee writes through its borrowed parameter, per name. */
  private readonly writesCache = new Map<string, boolean>();

  constructor(
    private readonly locals: IrLocal[],
    private readonly table: string[],
    body: IrInstr[],
    private readonly rewriteMode: boolean,
    private readonly siteId: (instr: IrInstr) => number,
    private readonly onCall: ((report: CallSiteReport) => void) | undefined,
    private readonly funcOf: (name: string) => IrFunc | undefined = () => undefined,
  ) {
    this.remaining = countReads(body);
  }

  /**
   * Consume one operand read per listed local: decrement its remaining
   * count and, at zero, drop its fact — after the instruction's own use of
   * that fact, never before (a fact is consulted only through a read, so a
   * read-exhausted entry can hold no future decision).
   */
  private consume(facts: Map<number, DevirtFact>, reads: number[]): void {
    for (const local of reads) {
      const left = this.remaining.get(local);
      if (left === undefined) continue;
      if (this.countsWindows > 0) {
        this.countsLogLocal.push(local);
        this.countsLogPrev.push(left);
      }
      if (left <= 1) {
        this.remaining.delete(local);
        facts.delete(local);
      } else {
        this.remaining.set(local, left - 1);
      }
    }
  }

  /** The construction-site tag of a heap fact (a num fact carries none). */
  private static siteOf(fact: DevirtFact): number | undefined {
    return fact.kind === "num" ? undefined : fact.site;
  }

  /**
   * The mutating-call kill: every local whose fact names the same
   * construction site as the argument's object loses its fact. A callee
   * writing through its borrowed receiver (`mut self`) changes what the
   * object holds — the construction-time field words the fact carries are
   * not the words the object answers — and a fact naming another
   * local's copied view of the same object dies with it (the copies ride
   * one site tag). A num fact names a scalar that crossed by value; no
   * write through the callee reaches it. Under an active recording the
   * kill is recorded as an unknown-source assignment, so the stability
   * fixpoint sees the write exactly the way it sees a storeField.
   */
  private killObjectFact(facts: Map<number, DevirtFact>, arg: number): void {
    const fact = facts.get(arg);
    if (fact === undefined) return;
    const site = Walker.siteOf(fact);
    if (site === undefined) return;
    for (const [local, f] of facts) {
      if (Walker.siteOf(f) === site) {
        facts.delete(local);
        this.recordAssign(local, { unknown: true });
      }
    }
  }

  private recordAssign(local: number, source: AssignSource): void {
    if (this.recs === null) return;
    for (const rec of this.recs) {
      let list = rec.get(local);
      if (list === undefined) rec.set(local, (list = []));
      list.push(source);
    }
  }

  /** Drain the work stack; call after scheduling the entry body. */
  run(): void {
    while (this.work.length > 0) this.work.pop()!();
    if (this.rewriteMode) {
      this.rewriteCount += this.rewrites.length;
      for (const rw of this.rewrites) {
        rw.list[rw.index] = rw.build();
      }
      this.rewrites = [];
    }
  }

  /**
   * Schedule one instruction list for walking with the facts live at its
   * entry, mutating `facts` into the facts live at its exit (complete when
   * the scheduled driver has run).
   */
  walkList(instrs: IrInstr[], facts: Map<number, DevirtFact>): void {
    // Most recent def per local WITHIN this list, for the slot/bias operand
    // checks. The lowerer emits a site's slot load (and a dyn dispatch's
    // bias pair) immediately before its callIndirect and the inliner and the
    // cloner copy bodies verbatim, so the defs are always same-list; a miss
    // only costs the rewrite, never soundness.
    const defs = new Map<number, number>();
    let i = 0;
    const step = (): void => {
      while (i < instrs.length) {
        const index = i++;
        const instr = instrs[index]!;
        switch (instr.k) {
          case "allocClosure": {
            const caps = new Map<number, DevirtFact>();
            for (const capture of instr.captures) {
              const cf = facts.get(capture.src);
              if (cf !== undefined) caps.set(capture.offset, cf);
            }
            const fact: DevirtFact = {
              kind: "cl",
              fnSlot: instr.fnSlot,
              site: this.siteId(instr),
              caps,
            };
            facts.set(instr.dst, fact);
            this.recordAssign(instr.dst, { fact });
            defs.set(instr.dst, index);
            break;
          }
          case "allocDyn": {
            const fact: DevirtFact = {
              kind: "dyn",
              vtable: instr.vtableSlot,
              site: this.siteId(instr),
            };
            facts.set(instr.dst, fact);
            this.recordAssign(instr.dst, { fact });
            defs.set(instr.dst, index);
            break;
          }
          case "allocStruct": {
            const fields = new Map<number, DevirtFact>();
            for (const field of instr.fields) {
              const sf = facts.get(field.src);
              if (sf !== undefined) fields.set(field.offset, sf);
            }
            const fact: DevirtFact = { kind: "struct", site: this.siteId(instr), fields };
            facts.set(instr.dst, fact);
            this.recordAssign(instr.dst, { fact });
            defs.set(instr.dst, index);
            break;
          }
          case "const": {
            const fact: DevirtFact = { kind: "num", wasm: instr.wasm, value: instr.value };
            facts.set(instr.dst, fact);
            this.recordAssign(instr.dst, { fact });
            defs.set(instr.dst, index);
            break;
          }
          case "loadField": {
            // A struct fact answers the field's construction value; a
            // closure fact answers its CAPTURES (written once at creation,
            // read back through the env at their layout offsets — the shape
            // every hoisted body reads its captures by).
            //
            // The loop gate — the same discipline the dispatch rewrite
            // applies to the callee through `provable`: the walk's linear
            // fact for the base is the ENTRY iteration's object, and the
            // back-edge can rebind the base to another construction, so a
            // projection's snapshot fact names iteration one's word. The
            // two walks answer it differently:
            //
            // - The recording walk keeps its linear map CLEAN (the
            //   snapshot value must not ride a downstream construction's
            //   field facts — an alloc the cycle re-runs is one
            //   construction site whose snapshot fields would then name
            //   iteration one's word) and records the dependency: the
            //   projection's temp is stable-with-its-snapshot exactly when
            //   its base holds one fact across the cycle, a rule the
            //   fixpoint applies through `from`.
            // - The gated walk re-derives the field's fact through the
            //   stability map: a base the cycle never touches holds one
            //   object in every iteration, entry fact included, so its
            //   construction-time field word is the word every iteration
            //   reads, and the fold and the fact flow fire on it; a base
            //   the cycle rebinds answers nothing.
            const base = facts.get(instr.local);
            // The capture-boundary content discipline. A closure object's
            // capture map is written once at creation — WHICH object each
            // capture names — but the objects the captures name are heap
            // state every invocation of every capturing frame may write: the
            // mutable-capture cell is boxed by the language exactly so those
            // writes are visible, and the kill law below is frame-local, so
            // another frame's store through the same cell is invisible here.
            // A struct fact read out of a capture map (or out of another
            // shared struct's fields) is therefore marked shared: its
            // construction-time scalar words answer no fact downstream (the
            // fold, the condition fold and every num use lose their fuel),
            // while the identities ride — nested closure and dyn facts, the
            // site tag the kills key on. A scalar read straight out of the
            // capture map stays a fact: that slot holds a private by-value
            // copy written once at creation and never re-written, so the
            // construction word IS the word every invocation reads.
            const sharedBase = base?.kind === "struct" && base.shared === true;
            let raw =
              base?.kind === "struct"
                ? base.fields.get(instr.offset)
                : base?.kind === "cl"
                  ? base.caps.get(instr.offset)
                  : undefined;
            if (raw !== undefined && raw.kind === "struct" && (base?.kind === "cl" || sharedBase)) {
              raw = { ...raw, shared: true };
            } else if (raw !== undefined && raw.kind === "num" && sharedBase) {
              raw = undefined;
            }
            const provableBase = this.recs === null ? this.provable(facts, instr.local) : undefined;
            const ff = provableBase !== undefined ? raw : undefined;
            if (ff !== undefined) {
              facts.set(instr.dst, ff);
              this.recordAssign(instr.dst, { fact: ff, from: instr.local });
            } else if (this.recs !== null && raw !== undefined) {
              this.recordAssign(instr.dst, { fact: raw, from: instr.local });
            } else {
              facts.delete(instr.dst);
              this.recordAssign(instr.dst, { unknown: true });
            }
            defs.set(instr.dst, index);
            // The scalar-field fold (rewrite mode only): a non-heap temp
            // reading a struct's constant word becomes the constant itself.
            // The temp's own heap flag is the RC discipline — a fn-value
            // handle loads exactly like a scalar at the instruction level,
            // so the flag, not the field read's shape, gates the rewrite.
            if (
              this.rewriteMode &&
              this.recs === null &&
              ff !== undefined &&
              ff.kind === "num" &&
              ff.wasm === instr.wasm &&
              instr.heap === false &&
              this.locals[instr.dst]?.heap === false
            ) {
              const dst = instr.dst;
              const wasm = ff.wasm;
              const value = ff.value;
              this.rewrites.push({
                list: instrs,
                index,
                build: (): IrInstr => ({ k: "const", dst, wasm, value }),
              });
            }
            break;
          }
          case "loadLocal":
          case "storeLocal":
          case "dup": {
            transferFact(facts, instr.src, instr.dst);
            this.recordAssign(instr.dst, { copyOf: instr.src });
            defs.set(instr.dst, index);
            break;
          }
          case "declareLocal": {
            if (instr.init !== undefined) {
              transferFact(facts, instr.init, instr.local);
              this.recordAssign(instr.local, { copyOf: instr.init });
            } else {
              facts.delete(instr.local);
              this.recordAssign(instr.local, { unknown: true });
            }
            defs.set(instr.local, index);
            break;
          }
          case "drop":
            facts.delete(instr.local);
            break;
          case "storeField": {
            // The write replaces the field's value through whatever alias
            // names the object: kill the written local's fact, the consumed
            // source's fact, and every local whose struct fact names the
            // same construction site (a borrowed-view base aliases the
            // owner through its copied fact).
            const base = facts.get(instr.local);
            if (base?.kind === "struct") {
              const site = base.site;
              for (const [local, fact] of facts) {
                if (fact.kind === "struct" && fact.site === site) facts.delete(local);
              }
            }
            facts.delete(instr.local);
            facts.delete(instr.src);
            break;
          }
          case "call": {
            if (instr.dst !== undefined) {
              facts.delete(instr.dst);
              this.recordAssign(instr.dst, { unknown: true });
              defs.set(instr.dst, index);
            }
            // Collect mode reports on the gated walks only: the recording
            // walk's linear facts bypass the stability gate, so a site
            // reported there could seed a clone with a value the back-edge
            // disproves. Same gate class as the rewrite collection.
            if (!this.rewriteMode && this.recs === null && this.onCall !== undefined) {
              this.onCall({ instr, argFacts: instr.args.map((a) => this.provable(facts, a)) });
            }
            // The mutating-call kill, after every consumer of the pre-call
            // facts: the callee's borrowed parameter (`mut self` — the
            // param carries `borrowedRecv`) may write through the object
            // the argument names, so the construction the fact recorded is
            // not the object's state. A callee the table lookup
            // misses answers through the call site's own mark (the same
            // borrowed-receiver shape, set by the lowerer's mut-call
            // lowering and by rc-insert's borrowed-variant rewrite — the
            // latter only reads, so killing its fact is a missed
            // opportunity, never a lie). The closure-thunk shape shares
            // the flag for its `$env` (the borrowed-env convention — the
            // callee object rides as argument 0), and a thunk never
            // writes: `writesThroughParam` separates the two before the
            // kill fires.
            const called = this.funcOf(instr.func);
            if (called !== undefined) {
              for (let ai = 0; ai < instr.args.length; ai++) {
                if (called.params[ai]?.borrowedRecv !== true) continue;
                let writes = this.writesCache.get(called.name);
                if (writes === undefined) {
                  writes = writesThroughParam(called, ai);
                  this.writesCache.set(called.name, writes);
                }
                if (writes) this.killObjectFact(facts, instr.args[ai]!);
              }
            } else if (instr.borrowRecv === true && instr.args.length > 0) {
              this.killObjectFact(facts, instr.args[0]!);
            }
            break;
          }
          case "callIndirect": {
            if (instr.dst !== undefined) {
              facts.delete(instr.dst);
              this.recordAssign(instr.dst, { unknown: true });
              defs.set(instr.dst, index);
            }
            // The gated walks only: the recording walk's linear facts
            // bypass the stability fixpoint, so a dispatch collected there
            // could fire on a value the back-edge disproves (the same gate
            // class as the call reporting below).
            if (this.rewriteMode && this.recs === null) {
              this.noteDispatch(instrs, index, instr, facts, defs);
            }
            // The dispatched-to body may write through a mutable
            // parameter: the arguments' objects lose their facts (the
            // same kill a direct call applies). The callee object itself
            // keeps its fact — the fn slot is written once at creation,
            // so the dispatch's own dependency cannot be stale, and the
            // capture map rides identity facts only (the loadField
            // discipline above strips the shared content the dispatched
            // body may have just re-written) — and killing it here would
            // silence every later dispatch on the same value.
            for (const arg of instr.args) {
              this.killObjectFact(facts, arg);
            }
            break;
          }
          case "if": {
            // A known-constant condition takes one arm only (the fold's
            // facts are exact: the untaken arm never executes); otherwise
            // each branch walks a copy and a local survives the merge only
            // when both branches leave it holding the same value.
            const cond = facts.get(instr.cond);
            this.consume(facts, [instr.cond]);
            if (cond?.kind === "num" && cond.wasm === "i32") {
              const taken = cond.value !== 0 ? instr.then : instr.else;
              this.work.push(step);
              this.work.push(() => this.walkList(taken, facts));
              return;
            }
            const thenFacts = new Map(facts);
            const elseFacts = new Map(facts);
            const thenBody = instr.then;
            const elseBody = instr.else;
            // LIFO: then, else, merge, resume this list.
            this.work.push(step);
            this.work.push(() => {
              for (const [local, fact] of thenFacts) {
                const other = elseFacts.get(local);
                if (other === undefined || factKey(other) !== factKey(fact)) facts.delete(local);
              }
              for (const local of elseFacts.keys()) {
                if (!thenFacts.has(local)) facts.delete(local);
              }
            });
            this.work.push(() => this.walkList(elseBody, elseFacts));
            this.work.push(() => this.walkList(thenBody, thenFacts));
            return;
          }
          case "while": {
            // The cycle is analyzed first: one recording walk over cond+body
            // collects every assignment the back-edge can perform. The
            // stability fixpoint then decides which locals hold one value
            // across iterations; the gated walk (rewrite mode collects its
            // rewrites, collect mode reports its call sites) gates on the
            // OUTERMOST loop's map (nested assignment sets are subsets of
            // the ancestor's, so outermost stability implies inner).
            const entry = new Map(facts);
            const rec: Map<number, AssignSource[]> = new Map();
            const savedRecs = this.recs;
            const savedStable = this.stable;
            const condInstrs = instr.condInstrs;
            const loopBody = instr.body;
            let stable: Map<number, DevirtFact> | undefined;
            // The read counts restore: every loop phase re-walks the same
            // text, so each starts from the entry counts and no phase sees
            // another's decrements. The journal makes the snapshot a length
            // mark and the restore an undo of the phase's own decrements —
            // a whole-map copy here would cost O(function size) on every
            // `while`, the enclosing phases re-paying it per nested loop.
            this.consume(facts, [instr.cond]);
            const countsMark = this.countsLogLocal.length;
            this.countsWindows++;
            const restoreCounts = (): void => {
              while (this.countsLogLocal.length > countsMark) {
                this.remaining.set(this.countsLogLocal.pop()!, this.countsLogPrev.pop()!);
              }
            };
            // LIFO: record walk, count restore, stability fixpoint, gated
            // walk (always — both modes need it), count restore, post-loop
            // facts, resume this list.
            this.work.push(step);
            this.work.push(() => {
              // Post-loop facts: the cycle's stable locals keep their entry
              // fact (zero iterations included); anything the cycle rewrites
              // to other or unknown values leaves with no fact.
              for (const [local, fact] of entry) {
                if (!rec.has(local)) continue; // untouched: fact persists
                const kept = stable!.get(local);
                if (kept === undefined || factKey(kept) !== factKey(fact)) facts.delete(local);
              }
            });
            // The last-scheduled restore also closes the journal window:
            // pushed before the other restore, it pops after it, so every
            // decrement the walk makes between the case and here — the
            // record phase's and the gated phase's alike — undoes exactly
            // here, after both phases have seen their entry counts.
            this.work.push(() => {
              restoreCounts();
              this.countsWindows--;
            });
            if (savedRecs === null) {
              this.work.push(() => {
                this.stable = savedStable ?? stable!;
                // The gate restore is pushed BEFORE the walk drivers so it
                // pops AFTER them (LIFO) — pushed last it would run first and
                // flip this.stable back while the walks are still pending.
                this.work.push(() => {
                  this.stable = savedStable;
                });
                this.walkList(condInstrs, new Map(entry));
                this.walkList(loopBody, new Map(entry));
              });
            }
            this.work.push(() => {
              stable = this.stabilityMap(rec, entry);
              this.recs = savedRecs;
            });
            this.work.push(restoreCounts);
            this.recs = savedRecs === null ? [rec] : [rec, ...savedRecs];
            this.work.push(() => {
              this.walkList(condInstrs, new Map(entry));
              this.walkList(loopBody, new Map(entry));
            });
            return;
          }
          case "switch": {
            // The match dispatch's arms: each walks a copy of the facts, and
            // a local survives the merge only when every arm leaves it
            // holding the same value (the `if`'s two-branch rule over N+1).
            this.consume(facts, [instr.cond]);
            const armFacts = instr.cases.map(() => new Map(facts));
            armFacts.push(new Map(facts));
            const arms = [...instr.cases.map((c) => c.body), instr.fallback];
            this.work.push(step);
            this.work.push(() => {
              const first = armFacts[0]!;
              for (const [local, fact] of first) {
                const key = factKey(fact);
                const agrees = armFacts.every((m) => {
                  const other = m.get(local);
                  return other !== undefined && factKey(other) === key;
                });
                if (!agrees) facts.delete(local);
              }
              for (const local of armFacts[armFacts.length - 1]!.keys()) {
                if (armFacts.some((m) => !m.has(local))) facts.delete(local);
              }
            });
            for (let ai = arms.length - 1; ai >= 0; ai--) {
              const body = arms[ai]!;
              const own = armFacts[ai]!;
              this.work.push(() => this.walkList(body, own));
            }
            return;
          }
          case "blockScope":
            this.work.push(step);
            this.work.push(() => this.walkList(instr.body, facts));
            return;
          default: {
            const dst = writtenLocal(instr);
            if (dst !== undefined) {
              facts.delete(dst);
              this.recordAssign(dst, { unknown: true });
              defs.set(dst, index);
            }
            break;
          }
        }
        // The instruction's operand reads are consumed after its own use of
        // the facts (the control kinds above return early and consume their
        // conditionals in their cases).
        this.consume(facts, readLocals(instr));
      }
    };
    this.work.push(step);
  }

  /**
   * The fact a local provably holds at this point of the walk: the linear
   * fact outside loops, the stability-map fact inside one (the back-edge can
   * re-enter with a different value; only the fixpoint's agreement counts).
   */
  private provable(facts: Map<number, DevirtFact>, local: number): DevirtFact | undefined {
    const fact = facts.get(local);
    if (fact === undefined) return undefined;
    if (this.stable === null) return fact;
    const stableFact = this.stable.get(local);
    return stableFact !== undefined && factKey(stableFact) === factKey(fact) ? fact : undefined;
  }

  /**
   * One `callIndirect`'s dispatch target, when the seeded facts make it
   * static: a closure fact dispatches on the bare +12 slot read (the
   * same-frame pass's shape check); a dyn fact dispatches on the vtable base
   * plus the method index (the site's `binop add` over a `const`, or the
   * bare read when the index is zero). The rewrite keeps the site's env
   * convention: the callee object rides as argument 0 exactly as the
   * indirect site passed it, `borrowRecv` and all.
   */
  private noteDispatch(
    list: IrInstr[],
    index: number,
    instr: Extract<IrInstr, { k: "callIndirect" }>,
    facts: Map<number, DevirtFact>,
    defs: Map<number, number>,
  ): void {
    const fact = this.provable(facts, instr.callee);
    if (fact === undefined || fact.kind === "num" || fact.kind === "struct") return;
    const defIndex = defs.get(instr.slot);
    const def = defIndex !== undefined ? list[defIndex] : undefined;
    const bareSlotLoad =
      def !== undefined &&
      def.k === "loadField" &&
      def.local === instr.callee &&
      def.offset === CLOSURE_FN_SLOT_OFFSET &&
      def.heap === false;
    let targetSlot: number | undefined;
    if (fact.kind === "cl") {
      if (!bareSlotLoad) return;
      targetSlot = fact.fnSlot;
    } else if (bareSlotLoad) {
      targetSlot = fact.vtable;
    } else if (def !== undefined && def.k === "binop" && def.op === "add" && def.wasm === "i32") {
      const lhsDef = this.defOf(defs, list, def.lhs);
      const rhsDef = this.defOf(defs, list, def.rhs);
      if (
        lhsDef !== undefined &&
        lhsDef.k === "loadField" &&
        lhsDef.local === instr.callee &&
        lhsDef.offset === CLOSURE_FN_SLOT_OFFSET &&
        lhsDef.heap === false &&
        rhsDef !== undefined &&
        rhsDef.k === "const" &&
        rhsDef.wasm === "i32" &&
        typeof rhsDef.value === "number"
      ) {
        targetSlot = fact.vtable + rhsDef.value;
      }
    }
    if (targetSlot === undefined || targetSlot < 0 || targetSlot >= this.table.length) return;
    const name = this.table[targetSlot]!;
    const old = instr;
    this.rewrites.push({
      list,
      index,
      build: (): IrInstr => ({
        k: "call",
        func: name,
        args: [old.callee, ...old.args],
        ...(old.borrowRecv === true ? { borrowRecv: true as const } : {}),
        ...(old.dst !== undefined ? { dst: old.dst } : {}),
      }),
    });
  }

  private defOf(defs: Map<number, number>, list: IrInstr[], local: number): IrInstr | undefined {
    const index = defs.get(local);
    return index !== undefined ? list[index] : undefined;
  }

  /**
   * The loop-stability map of one recorded cycle: local -> the single fact
   * every iteration sees. The value set of each local starts at its entry
   * fact and grows through the recorded assignment sources (allocations and
   * projections contribute their snapshot fact, copies contribute their
   * source's set, unknown redefinitions contribute UNKNOWN) until the
   * fixpoint; a local is stable exactly when its set holds one concrete
   * fact. Entry locals the cycle never touches are trivially stable.
   */
  private stabilityMap(
    rec: Map<number, AssignSource[]>,
    entry: Map<number, DevirtFact>,
  ): Map<number, DevirtFact> {
    const possible = new Map<number, Set<string>>();
    const reps = new Map<string, DevirtFact>();
    const note = (fact: DevirtFact): string => {
      const key = factKey(fact);
      if (!reps.has(key)) reps.set(key, fact);
      return key;
    };
    for (const [local, fact] of entry) {
      possible.set(local, new Set([note(fact)]));
    }
    for (const local of rec.keys()) {
      if (!possible.has(local)) possible.set(local, new Set());
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const [local, sources] of rec) {
        const set = possible.get(local)!;
        for (const source of sources) {
          if (source.fact !== undefined && source.from !== undefined) {
            // A field/capture projection: its snapshot fact is the value
            // every iteration sees exactly when the base holds ONE
            // concrete fact across the cycle — the base's whole value set
            // is that single key, no UNKNOWN in it (a base the cycle
            // rebinds to two constructions varies, and the projection
            // varies with it). The check reads the base's set as the
            // fixpoint has it so far; the loop re-runs until nothing
            // moves, so a base that grows unstable in a later round
            // demotes the projection the same round.
            const baseSet = possible.get(source.from);
            const only = baseSet !== undefined && baseSet.size === 1 ? [...baseSet][0] : undefined;
            if (only !== undefined && only !== UNKNOWN_KEY) {
              const key = note(source.fact);
              if (!set.has(key)) {
                set.add(key);
                changed = true;
              }
            } else if (!set.has(UNKNOWN_KEY)) {
              set.add(UNKNOWN_KEY);
              changed = true;
            }
          } else if (source.fact !== undefined) {
            const key = note(source.fact);
            if (!set.has(key)) {
              set.add(key);
              changed = true;
            }
          } else if (source.copyOf !== undefined) {
            const upstream = possible.get(source.copyOf);
            if (upstream !== undefined) {
              for (const key of upstream) {
                if (!set.has(key)) {
                  set.add(key);
                  changed = true;
                }
              }
            }
          } else if (!set.has(UNKNOWN_KEY)) {
            set.add(UNKNOWN_KEY);
            changed = true;
          }
        }
      }
    }
    const stable = new Map<number, DevirtFact>();
    for (const [local, set] of possible) {
      if (set.size !== 1) continue;
      const only = [...set][0]!;
      if (only === UNKNOWN_KEY) continue;
      const fact = reps.get(only);
      if (fact !== undefined) stable.set(local, fact);
    }
    for (const [local, fact] of entry) {
      if (!rec.has(local)) stable.set(local, fact);
    }
    return stable;
  }
}

// ------------------------------------------------------------- the cloning --

/** Deep-copy one function for specialization: same local indices, fresh objects. */
function cloneIrFunc(base: IrFunc, name: string): IrFunc {
  const locals = base.locals.map((local) => ({ ...local }));
  const params = base.params.map((param) => locals[param.index]!);
  // A specialization is a private frame: the base's export identity stays
  // with the original.
  const clone: IrFunc = { ...base, name, params, locals, body: cloneBody(base.body) };
  delete clone.exported;
  delete clone.exportName;
  return clone;
}

function cloneBody(list: IrInstr[]): IrInstr[] {
  return list.map((instr) => cloneInstr(instr));
}

function cloneInstr(instr: IrInstr): IrInstr {
  switch (instr.k) {
    case "if":
      return { k: "if", cond: instr.cond, then: cloneBody(instr.then), else: cloneBody(instr.else) };
    case "while":
      return {
        k: "while",
        condInstrs: cloneBody(instr.condInstrs),
        cond: instr.cond,
        body: cloneBody(instr.body),
      };
    case "switch":
      return {
        k: "switch",
        cond: instr.cond,
        base: instr.base,
        cases: instr.cases.map((c) => ({ body: cloneBody(c.body) })),
        fallback: cloneBody(instr.fallback),
      };
    case "blockScope":
      return { k: "blockScope", body: cloneBody(instr.body) };
    case "concatN":
      return { ...instr, pieces: [...instr.pieces] };
    case "allocStruct":
      return { ...instr, fields: instr.fields.map((f) => ({ ...f })) };
    case "allocEnum":
      return { ...instr, payloads: instr.payloads.map((p) => ({ ...p })) };
    case "enumInit":
      return { ...instr, payloads: instr.payloads.map((p) => ({ ...p })) };
    case "allocClosure":
      return { ...instr, captures: instr.captures.map((c) => ({ ...c })) };
    default:
      // Every other kind carries scalars and local indices only — a shallow
      // copy is a complete copy.
      return { ...instr };
  }
}

// ------------------------------------------------------------------ the pass --

/** Whether the body carries any `callIndirect` (the specialization prefilter). */
function bodyHasDispatch(list: IrInstr[]): boolean {
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "callIndirect") return true;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return false;
}

/** A walk's own copy of an instance's seed (the stored map stays pristine). */
function freshSeed(seed: Map<number, DevirtFact> | undefined): Map<number, DevirtFact> {
  return seed === undefined ? new Map() : new Map(seed);
}

/**
 * The pass entry: find direct-call sites whose arguments' identities the
 * caller-side facts prove, specialize each target per proven argument set,
 * and rewrite the dispatches inside the clones. Mutates the module in place
 * (call sites redirect, clone functions append); `module.table` is untouched.
 */
export function devirtualizeAcrossCalls(module: IrModule, budgetScale = 1): void {
  const table = module.table ?? [];
  const siteIds = new Map<IrInstr, number>();
  let nextSiteId = 0;
  const siteId = (instr: IrInstr): number => {
    let id = siteIds.get(instr);
    if (id === undefined) {
      id = nextSiteId++;
      siteIds.set(instr, id);
    }
    return id;
  };

  let budgetRemaining = Math.floor(SPECIALIZE_GLOBAL_INSTR_BUDGET * budgetScale);
  let cloneSerial = 0;
  const instanceNames = new Set<string>();
  const instanceCount = new Map<string, number>();
  const instanceDepth = new Map<string, number>();
  /** base function name -> seed key -> the instance serving it. */
  const instances = new Map<string, Map<string, string>>();
  /** instance name -> the seed facts its parameters carry (its walks start here). */
  const instanceSeeds = new Map<string, Map<number, DevirtFact>>();
  const byName = new Map<string, IrFunc>();
  for (const fn of module.funcs) byName.set(fn.name, fn);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let landed = 0;
    // module.funcs grows while this loop runs (clones append); walking them
    // in the same round converges clone-of-clone chains sooner. Order stays
    // deterministic: module order, clones in creation order.
    for (let fi = 0; fi < module.funcs.length; fi++) {
      const caller = module.funcs[fi]!;
      if (caller.extern !== undefined) continue;
      const sites: CallSiteReport[] = [];
      const walker = new Walker(
        caller.locals,
        table,
        caller.body,
        false,
        siteId,
        (report) => sites.push(report),
        (name) => byName.get(name),
      );
      // The walk mutates its facts map in place; the stored seed stays
      // pristine (a fresh copy per walk — round N+1's collect must see the
      // same parameter facts round N's rewrite walked in).
      walker.walkList(caller.body, freshSeed(instanceSeeds.get(caller.name)));
      walker.run();

      for (const site of sites) {
        const base = byName.get(site.instr.func);
        if (base === undefined || base.extern !== undefined) continue;
        if (instanceNames.has(base.name)) continue; // already an instance
        if (!bodyHasDispatch(base.body)) continue; // nothing to devirtualize
        if (carriesStepSites(base.body)) continue; // instrumented frames stay named
        const movable = base.params.filter((p) => p.wasm !== "none");
        if (site.instr.args.length !== movable.length) continue;
        const seed = new Map<number, DevirtFact>();
        const seedKeys: string[] = [];
        let anyFact = false;
        for (let ai = 0; ai < movable.length; ai++) {
          const fact = site.argFacts[ai];
          if (fact !== undefined) {
            seed.set(movable[ai]!.index, fact);
            seedKeys.push(factKey(fact));
            anyFact = true;
          } else {
            seedKeys.push("-");
          }
        }
        if (!anyFact) continue;

        const key = seedKeys.join("|");
        const existing = instances.get(base.name)?.get(key);
        if (existing !== undefined) {
          site.instr.func = existing;
          landed++;
          continue;
        }
        if ((instanceCount.get(base.name) ?? 0) >= MAX_INSTANCES_PER_FUNCTION) continue;
        const depth =
          (instanceNames.has(caller.name) ? instanceDepth.get(caller.name) ?? 0 : 0) + 1;
        if (depth > MAX_SPECIALIZATION_DEPTH) continue;
        const size = instrCount(base.body);
        if (size > budgetRemaining) continue;

        const cloneName = `${base.name}$d${cloneSerial++}`;
        const clone = cloneIrFunc(base, cloneName);
        const rw = new Walker(clone.locals, table, clone.body, true, siteId, undefined, (name) =>
          byName.get(name),
        );
        rw.walkList(clone.body, freshSeed(seed));
        rw.run();
        if (rw.rewriteCount === 0) continue; // nothing proven: keep the original

        budgetRemaining -= size;
        if (!instances.has(base.name)) instances.set(base.name, new Map());
        instances.get(base.name)!.set(key, cloneName);
        instanceCount.set(base.name, (instanceCount.get(base.name) ?? 0) + 1);
        instanceDepth.set(cloneName, depth);
        instanceNames.add(cloneName);
        instanceSeeds.set(cloneName, seed);
        byName.set(cloneName, clone);
        module.funcs.push(clone);
        site.instr.func = cloneName;
        landed++;
      }
    }
    if (landed === 0) break;
  }
}
