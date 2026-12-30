// The lowering pass: Lowerer state, construction and shared emit helpers, plus the fragment method contract.

import { ByteWriter } from "../wasm/encoder.js";
import {
  ArrayLitExpr,
  AssignStmt,
  AssignTarget,
  BinaryExpr,
  BlockExpr,
  BreakStmt,
  BytesLitExpr,
  CallExpr,
  CastExpr,
  ClosureExpr,
  ContinueStmt,
  DeferStmt,
  DestructureElem,
  DestructurePattern,
  Expr,
  FieldExpr,
  FnDecl,
  ForStmt,
  IfExpr,
  IndexExpr,
  IndexTarget,
  InterpFormatSpec,
  InterpStringExpr,
  LetStmt,
  LoopExpr,
  MapLitExpr,
  MatchArm,
  MatchExpr,
  ReturnStmt,
  SetLitExpr,
  RangeExpr,
  SliceExpr,
  Stmt,
  StructLitExpr,
  TryExpr,
  TupleExpr,
  WhileStmt,
} from "../ast.js";
import {
  BuiltinCallInfo,
  CheckResult,
  DynReboxInfo,
  DynUpcastInfo,
  DynVtableEntry,
  EnumCtorInfo,
  FnValueInfo,
  KeyHelperSet,
  MethodValueInfo,
  PatternInfo,
  VariantCtorValueInfo,
} from "../checker.js";
import type { Span } from "../span.js";
import type { GroupArrayMember } from "../grouparray.js";
import {
  DebugFrameInfo,
  DebugStepLocal,
  InterpPieceKind,
  IrArgConv,
  IrFunc,
  IrInstr,
  IrLocal,
  STRING_POOL_BASE,
} from "../ir.js";
import {
  ClosureDef,
  DynType,
  FieldLayout,
  FixArrayType,
  FnSignature,
  FnType,
  RhoType,
  STRING_TYPE_TAG,
  SliceType,
  StructDef,
  StructType,
  ValueStructMember,
  VariantLayout,
  WasmVal,
  isHeap,
  wasmOf,
} from "../types.js";
import {
  CaptureSlot,
  CellSlot,
  DeferFrame,
  DeferReg,
  IMMORTAL_RC,
  LabelFlags,
  LabeledJumpSite,
  LoopCtx,
  MatchValue,
  PendingClosure,
  ScopeEntry,
  isUnitType,
} from "./shared.js";

export class Lowerer {
  readonly check: CheckResult;
  /**
   * Whether the build emits `debug_assert` checks (EmitOptions.debug). With
   * debug off — the default — a debug_assert call lowers to NOTHING: its
   * condition was type-checked but is deliberately not evaluated, so a
   * debug_assert condition must be side-effect-free to stay meaningful in a
   * release build.
   */
  readonly debugEnabled: boolean;
  /**
   * The release build's overflow-check opt-in (`EmitOptions.overflow ===
   * "trap"`): the source-level i32/i64 `+`/`-`/`*` sites carry their
   * operator's span exactly as a debug build stamps them, but no other
   * debug instrument joins — `debug_assert` stays dropped, the shadow call
   * stack stays off, and the step hook stays out. Independent of
   * `debugEnabled`: a debug build stamps regardless of this flag.
   */
  readonly overflowTraps: boolean;
  /**
   * The instrumented build's step-hook mode (`EmitOptions.debug ===
   * "full"`, the debug section's phase): every statement boundary of every
   * lowered body emits one zero-argument `rho_debug.step` extern call and
   * records its site — the statement's span and the locals visible there —
   * for the emitter's shadow-block spills and the module's `rho_debug`
   * section. Implies `debugEnabled`. The hook rides the ORDINARY extern
   * call machinery, so every IR pass between here and the emitter treats
   * it like any other void extern call; a build without step sites (no
   * statements anywhere) records no sites, no extern and no debug info at
   * all, which keeps it byte-identical to the plain debug build.
   */
  readonly debugFull: boolean;
  /**
   * The coverage build's mode (`EmitOptions.coverage`): every statement
   * boundary of every lowered body emits one zero-argument call stamped
   * with the statement's slot — its ordinal in `coverageSites` — and the
   * emitter expands the stamp into the slot's counter increment (one i32
   * load-add-store in the module-global counter region; no import, no host
   * hook). Independent of `debugFull`: the two instruments may ride one
   * build, each emitting its own stamped boundary call, and the escape-guard
   * path (the statements after a labeled jump, which the step hook
   * deliberately skips) still counts — coverage must answer for every
   * statement that runs.
   */
  readonly covOn: boolean;
  /**
   * The source-map build's mode (`build.sourcemap`): every statement
   * boundary of every lowered body emits one zero-argument call stamped
   * `smStmt` with the statement's span start — the same synthetic
   * `rho_debug.step` call shape the step hook and the coverage stamp ride —
   * and the emitter answers the stamp by recording one mapping and emitting
   * nothing. No import joins (a source-map build declares no step extern),
   * no byte changes: the stamps are the map's collection pass, riding the
   * IR the ordinary machinery already keeps alive. Independent of
   * `debugFull` and `covOn`; the three may ride one build, each boundary
   * call carrying its own stamp (or stamps) only.
   */
  readonly smOn: boolean;
  /**
   * The static data's base address (the string-literal pool's first byte):
   * STRING_POOL_BASE (4096) in every build but the dynamic-core shape's,
   * which relocates the pool to `EmitOptions.poolBase` so a core instance's
   * own static data never collides with it in the shared linear memory.
   * Every literal address the IR bakes (`i32.const poolBase + offset`) reads
   * this field — the emitter's data segment and heap-start layout take the
   * same value, so the two sides of the compile cannot disagree.
   */
  readonly poolBase: number;
  /**
   * The coverage build's statement sites, in stamp order (site i answers
   * counter word i). Module level: `lowerModule` turns the list into
   * `IrModule.coverage`.
   */
  readonly coverageSites: { start: number; end: number }[] = [];
  /**
   * The division-by-constant strength reduction's switch (see the
   * constructor's parameter for the law). Read by the two lowering sites
   * that would otherwise rewrite `x / const` and `x % const`.
   */
  readonly strengthDivRem: boolean;
  /**
   * The field-path element-access binding's switch (see the constructor's
   * parameter for the law). Read by the loop binder's entry (fieldbind.ts).
   */
  readonly fieldPathBind: boolean;

  /**
   * The IR name of the function currently lowering (the sig's mangled name
   * for a top-level fn, the synthesized `$N` name for a closure). The
   * coverage instrumentation reads it to leave the runtime layer's own
   * bodies out of the statement map.
   */
  currentFnName = "";
  /**
   * The frame shadow blocks of the instrumented build, in creation order
   * (a frame is minted lazily at its function's first step site). Module
   * level: `lowerModule` turns the list into `IrModule.debugInfo`.
   */
  /** Module-private: `lowerModule` reads the collected frames. */
  readonly stepFrames: DebugFrameInfo[] = [];
  /** The shadow frame of the function currently being lowered. */
  curStepFrame: DebugFrameInfo | undefined;
  /**
   * The root module's source text and display path, when the caller handed
   * them over: the Result-main Err diagnostic bakes `file:line:col` of the
   * producing site into its static suffix, spelled the way the compile
   * diagnostics spell it. main lives in the root file only, so the root's
   * own text answers every site the epilogue can see. The path is the
   * module's DISPLAY IDENTITY (`modulePath ?? path`, threaded by
   * `compileChecked`) — the bytes carry the artifact identity the driver
   * chose, never the checkout layout the compile ran in.
   */
  readonly sourceText: string | undefined;
  readonly displayPath: string | undefined;
  /**
   * The static string pool's bytes, grown through a ByteWriter (a doubling
   * Uint8Array): one host-heap byte per pool byte, and a literal's bytes copy
   * in one `set` — the number[] it replaced cost ~8 bytes of host heap per
   * pool byte and pushed per element. lower.ts compacts it to an exact-size
   * Uint8Array when the IR module is built (the writer's doubling buffer may
   * run ~2x the pool).
   */
  readonly poolBytes: ByteWriter = new ByteWriter(256);
  readonly poolEntries = new Map<string, { offset: number; len: number; idxOff?: number }>();
  /**
   * Aggregate-constant mentions awaiting their static addresses. A mention
   * of a heap-shaped constant (an array, heap struct or boxed enum declared
   * `const`) emits an `i32.const` placeholder; after every body lowers,
   * `buildConstPool` lays the objects out below the heap start, assigns the
   * absolute addresses and patches the placeholders in place. The pending
   * list is the deterministic build order: first mention first, so the
   * segment's layout follows the program's own reading order.
   */
  readonly pendingConstMentions: { instr: IrInstr; name: string }[] = [];
  /**
   * The assigned static addresses of the mentioned heap-shaped constants,
   * keyed by the constant's merged name. Filled by `buildConstPool`; the
   * build runs at the end of `lowerModule`, after every body (hoisted
   * closure bodies included), so every pending mention finds its entry.
   */
  readonly constPoolAddrs = new Map<string, number>();

  // Per-function state
  locals: IrLocal[] = [];
  emitList: IrInstr[] = [];
  scopes: Map<string, ScopeEntry>[] = [new Map()];
  tempCount = 0;
  /**
   * The open reusable-scalar-temp pool (see `beginScalarTempPool`), or
   * undefined when temps mint the ordinary one-local-per-temp way. Never
   * nested: a region opens and closes its own pool and no lowering path
   * inside it opens another.
   */
  tempPool: { freeByClass: Map<WasmVal | "none", IrLocal[]>; taken: IrLocal[] } | undefined;
  /** Innermost first: the loops whose bodies are being lowered. */
  loopStack: LoopCtx[] = [];
  /**
   * The open blocks' defer frames, innermost last: one frame per block whose
   * statement list is being lowered (`lowerStmtList` pushes and pops). A
   * `defer` statement registers into the innermost frame; the exits — the
   * block's natural end, `break`, `continue`, `return` and `?` — replay the
   * registrations innermost frame first, each frame last-registered first.
   * Cleared with the per-function state (a closure body carries its own).
   */
  deferFrames: DeferFrame[] = [];
  /**
   * The operand substitutions while a defer action replays at an exit:
   * operand expression -> the frame local holding the value the `defer`
   * captured. `evalExpr` answers a substituted operand by loading the local,
   * so the replayed statement reads exactly the captured values and nothing
   * re-evaluates. Undefined everywhere else.
   */
  deferReplay: Map<Expr, IrLocal> | undefined;
  /** Signature of the function currently being lowered. */
  currentSig: FnSignature | undefined;
  /**
   * Set while the program's `main` — returning `Result[T, E]` over a scalar
   * status — is being lowered: the `[okType, errType]` pair and the function's
   * IR name. Every path out of such a main funnels through the Result-main
   * epilogue (see `emitResultMainReturn`): an `Ok(v)` returns the scalar v the
   * same way a `v`-typed main would, and an `Err(e)` prints one diagnostic
   * line to stderr (the payload when E is printable, the matched variant's
   * name when E is an enum) with the source site that produced the Err, then
   * fills the trap record with kind `TRAP_KIND_RESULT_ERR` and fails the run.
   * Cleared with the rest of the per-function state.
   */
  resultMain: { okType: RhoType; errType: RhoType; fnType: RhoType } | undefined;
  /**
   * The `$env` parameter while a hoisted closure body is being lowered; reads
   * of capture names load their slots from this object.
   */
  currentEnvLocal: IrLocal | undefined;
  /**
   * Devirtualization facts for the function being lowered: plain-local index
   * -> hoisted callee name. A fact is set only when the local was initialized
   * straight from a closure / method-value / fn-ref allocation made in this
   * frame, so the object's funcref slot (and capture layout) is statically
   * known. Every use that could change or lose that value kills the fact:
   * reassignment, any expression use other than being a call's callee
   * (arguments, stores, returns, captures — the value may escape), and any
   * reassignment carried by a loop the local is used in. Cleared with the
   * per-function state.
   */
  readonly devirtFacts = new Map<number, string>();
  /**
   * Labeled loops whose bodies are currently being lowered, by label name:
   * the flag locals their inner labeled jumps set and the body-end machinery
   * consumes. Entries exist exactly while the target loop's body lowers, so
   * every flag reference in between resolves; entries are per function
   * (cleared with the rest of the per-function state).
   */
  readonly labelFlags = new Map<string, LabelFlags>();
  /**
   * Local index -> hoisted closure body name for values allocated by an
   * `allocClosure` emitted in this frame (closure sites, method values,
   * fn-reference thunks). Lets a `let` adopt the provenance of its init temp;
   * indices are never reused within a function, so entries cannot alias.
   */
  readonly closureProvenance = new Map<number, string>();

  // Module-level closure state (funcref table + hoisted bodies)
  /** Funcref table: slot i holds the function named here. */
  readonly table: string[] = [];
  /** Closure expression sites awaiting hoisting, in site order. */
  readonly pendingClosures: PendingClosure[] = [];
  /** Hoisted closure bodies and fn-reference thunks, in creation order. */
  readonly hoistedFuncs: IrFunc[] = [];
  closureCounter = 0;
  /** Top-level function name -> funcref slot/name of its (shared) thunk. */
  readonly fnRefSlots = new Map<string, { slot: number; name: string }>();
  /** The consumed-env twins the runtime's composite-key callbacks dispatch through (see fnRefSlotConsumed). */
  readonly fnRefSlotsConsumed = new Map<string, { slot: number; name: string }>();
  /** Mangled method name -> funcref slot/name of its (shared) method-value body. */
  readonly methodValueSlots = new Map<string, { slot: number; name: string }>();
  /**
   * "(enum def, variant, payload type)" -> funcref slot/name of the shared
   * variant-constructor thunk behind every `E.V` fn value of that shape.
   */
  readonly variantCtorSlots = new Map<string, { slot: number; name: string }>();
  /**
   * Invoke-spelling key -> funcref slot/name of the shared boundary thunk
   * behind every closures-out crossing of that signature (`bndry$<slot>`):
   * the uniform `(env, argsPtr) -> i32` trampoline `rho_invoke` dispatches
   * through, one per distinct invoke spelling, whatever closure lands in
   * the environment.
   */
  readonly boundaryThunkSlots = new Map<string, { slot: number; name: string }>();
  /** The boundary thunks' names, in creation order (IrModule.boundaryThunks). */
  readonly boundaryThunkNames: string[] = [];
  /**
   * "(trait, concrete type)" -> vtable base slot and entry count. One vtable
   * per pair actually upcast in the program; every box of the pair stores the
   * same base and dispatches with base + method index.
   */
  readonly dynVtables = new Map<string, { slot: number; count: number }>();
  /**
   * Guard around the recursive evaluation of an upcast node: while the
   * concrete value is being lowered, the node's own upcast record must not
   * intercept again.
   */
  dynUpcastDepth = 0;
  /**
   * Guard around the recursive evaluation of a widened node (see the
   * evalExpr hook): while the raw value is being lowered, the node's own
   * widening record must not intercept again.
   */
  widenDepth = 0;

  constructor(
    check: CheckResult,
    debugEnabled = false,
    source?: { text?: string; path?: string },
    /**
     * The instrumented build's step-hook mode (`EmitOptions.debug ===
     * "full"`). Implies `debugEnabled`.
     */
    debugFull = false,
    /**
     * The coverage build's mode (`EmitOptions.coverage`). Independent of
     * `debugFull`.
     */
    coverage = false,
    /**
     * The static data's base address (`EmitOptions.poolBase`): the default
     * STRING_POOL_BASE, or the dynamic shape's relocated pool base.
     */
    poolBase: number = STRING_POOL_BASE,
    /**
     * The release build's overflow-check opt-in (`EmitOptions.overflow ===
     * "trap"`): stamps the source-level i32/i64 `+`/`-`/`*` sites like a
     * debug build does, with no other debug instrument joining.
     */
    overflowTraps = false,
    /**
     * The division-by-constant strength reduction's internal switch (default
     * on): the multiply-high + shift rewrite of `x / const` and `x % const`
     * (lower/binary.ts). The off value exists for the lab A/B harness, so
     * both sides of the i64-division record ride one compiler — the item's
     * law: the reduction is kept only where it wins against the native
     * division.
     */
    strengthDivRem = true,
    /**
     * The field-path element-access binding's internal switch (default on):
     * the loop-preheader binder (lower/fieldbind.ts) that lowers
     * `y.data[i]` through the borrowed binding the local-binding spelling
     * makes. The off value exists for the field-path tax's A/B harness
     * (lab/taxes-ab.mjs), so both sides of the record ride one compiler.
     */
    fieldPathBind = true,
    /**
     * The source-map build's mode (`build.sourcemap`): stamps every
     * statement boundary with the `smStmt` marker the emitter maps and
     * emits nothing for.
     */
    sourcemapStamps = false,
    /**
     * The unwind build's panic mode (`EmitOptions.panic === "unwind"`,
     * unwind): the lowering allocates a pad-flag local per `defer`
     * registration, emits its store, and records the registration so
     * `lowerFunction` can build the trap landing pad's guarded replays.
     * False (the default) in every abort build — no pad, no flags.
     */
    unwindMode = false,
    /**
     * The temporaries' labels' lab switch (`lowerModule`'s `tempLabels`):
     * forces the `$t<count>.<label>` minting in a release build, so both
     * sides of the memory A/B ride one compiler (the same shape
     * `strengthDivRem` serves for the i64-division record). Every real
     * build passes nothing: a debug build labels through `debugEnabled`
     * alone, a release build labels never.
     */
    forceTempLabels = false,
  ) {
    this.check = check;
    this.debugEnabled = debugEnabled || debugFull;
    this.overflowTraps = overflowTraps;
    this.strengthDivRem = strengthDivRem;
    this.fieldPathBind = fieldPathBind;
    this.debugFull = debugFull;
    this.covOn = coverage;
    this.smOn = sourcemapStamps;
    this.poolBase = poolBase;
    this.sourceText = source?.text;
    this.displayPath = source?.path;
    this.unwindMode = unwindMode;
    this.forceTempLabels = forceTempLabels;
  }

  /**
   * The unwind build's pad registrations for the function being lowered, in
   * registration order: each entry pairs the registration's pad-flag local
   * with its captured action. `lowerFunction` replays them (reverse order)
   * into `fn.padDefers` after the body completes.
   */
  padRegs: { flag: number; reg: DeferReg }[] = [];

  /** The panic mode this lowering runs under (`EmitOptions.panic`). */
  unwindMode = false;

  /** The temporaries' labels' lab switch (`tempLabels`), see the constructor. */
  forceTempLabels = false;

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  typeOf(expr: Expr): RhoType {
    const t = this.check.typeOf.get(expr);
    // The refined rest parameter IS the view: inside a refined variadic
    // function's body, the rest ident reads as `Slice[elem]` — the
    // parameter's own signature type — so every read path (indexing, the
    // len method, the for walk) routes through the view's shapes without a
    // per-site override. The checker proved the body only ever reads it.
    if (
      t !== undefined &&
      t.kind === "array" &&
      expr.kind === "IdentExpr" &&
      this.currentSig?.variadic?.refined === true
    ) {
      const local = this.lookupLocal(expr.name);
      if (local !== undefined && local.index === this.currentSig.variadic.paramIndex) {
        return this.check.ctx.sliceType(this.currentSig.variadic.elem);
      }
    }
    return t ?? { kind: "error" };
  }

  /**
   * The span stamp for a source-level arithmetic binop. With the debug
   * checks on (`EmitOptions.debug` — the flag that also keeps `debug_assert`),
   * every `+`, `-` and `*` on i32/i64 carries its operator's source site: the
   * marker the emitter keys its overflow checks on (trap kind 9) and the
   * constant-folding pass refuses to fold across, so a debug build keeps the
   * run-time check on every arithmetic the source wrote. The release
   * opt-in (`EmitOptions.overflow = "trap"`) stamps exactly the same sites
   * with no other debug instrument joining. A plain release build stamps
   * nothing — the IR, and the wasm, stay byte-identical to the unchecked
   * shape. Arithmetic the lowering introduced itself (loop cursor steps,
   * strength-reduced addressing, the div-by-constant reduction) never
   * stamps: it is not a source operator, and parts of it wrap by design.
   */
  debugArithSpan(type: RhoType, span: Span): { span: Span } | Record<string, never> {
    if (
      !(this.debugEnabled || this.overflowTraps) ||
      type.kind !== "prim" ||
      (type.name !== "i32" && type.name !== "i64")
    ) {
      return {};
    }
    return { span };
  }

  pushScope(): void {
    this.scopes.push(new Map());
  }

  popScope(): void {
    this.scopes.pop();
  }

  declareInScope(name: string, entry: ScopeEntry): void {
    this.scopes[this.scopes.length - 1]!.set(name, entry);
  }

  lookupEntry(name: string): ScopeEntry | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i]!.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  lookupLocal(name: string): IrLocal | undefined {
    const entry = this.lookupEntry(name);
    return entry !== undefined && !("capture" in entry) && !("cell" in entry) ? entry : undefined;
  }

  isAggregateType(type: RhoType): boolean {
    return type.kind === "struct" || type.kind === "enum";
  }

  makeLocal(type: RhoType, name: string | undefined, isParam: boolean, isTemp: boolean): IrLocal {
    const wasm = wasmOf(type);
    const local: IrLocal =
      name !== undefined
        ? {
            index: this.locals.length,
            name,
            type,
            wasm,
            heap: isHeap(type),
            isParam,
            isTemp,
          }
        : {
            index: this.locals.length,
            type,
            wasm,
            heap: isHeap(type),
            isParam,
            isTemp,
          };
    this.locals.push(local);
    return local;
  }

  newTemp(type: RhoType, label: string): IrLocal {
    this.tempCount++;
    // The reusable-scalar-temp pool (see `beginScalarTempPool`): inside a
    // gated lowering region a SCALAR PRIMITIVE temp draws from the pool's
    // free list of its wasm class instead of minting one local per temp.
    // Only primitives pool: a group-typed temp is one local per scalar
    // member (its members' widths come from the member list, so an
    // aggregate can never alias a single-class slot), and heap temps never
    // pool (an RC slot's declare/drop law is per-local). A pooled slot is
    // handed out once per allocation and returns to the free list only at
    // the region's release mark, so two live temps can never alias one
    // slot.
    const pool = this.tempPool;
    const wasm = wasmOf(type);
    // The heap half of the pool's own law: a prim whose row is an RC slot
    // (`string`, heap=true in the prim table) never pools — the wasm class
    // alone cannot name the difference (`string` rides the i32 lane), and a
    // pooled heap row is re-minted per arm by the wide-chain lowering, so
    // one local carries every arm's fresh string pointer: a multi-def heap
    // row the substrate must reconcile at every join, and the RC slot's
    // declare/drop law breaks with it.
    if (pool !== undefined && type.kind === "prim" && wasm !== "none" && !type.heap) {
      const slot = pool.freeByClass.get(wasm)?.pop();
      if (slot !== undefined) {
        pool.taken.push(slot);
        return slot;
      }
      const fresh = this.makeLocal(type, undefined, false, true);
      pool.taken.push(fresh);
      return fresh;
    }
    // The `$t<count>.<label>` debug label is minted only on a debug build
    // (EmitOptions.debug) or when the lab A/B harness forces it
    // (`tempLabels`): nothing in the release pipeline reads a temporary's
    // name — the name section carries function names, the `rho_debug` step
    // map records scope-bound user locals only, and the unwind diagnostics
    // fall back to `local<slot>` — so a release build never pays the string
    // (large machine-generated bodies mint one per temporary) and a debug
    // build keeps the readable labels.
    return this.makeLocal(
      type,
      this.debugEnabled || this.forceTempLabels ? `$t${this.tempCount}.${label}` : undefined,
      false,
      true,
    );
  }

  /**
   * Open a reusable-scalar-temp pool. Inside the region every scalar
   * PRIMITIVE temp `newTemp` mints draws from the pool instead of growing
   * the function's local list, and `scalarPoolRelease` returns the temps
   * minted since the given mark to the free list.
   *
   * Why: a lowered region whose temp count scales with its width (a wide
   * match's arm chain) otherwise makes the FUNCTION's local count scale
   * with the width — and the wasm engine's Liftoff baseline compiler
   * retains a cache-state snapshot per control merge, each snapshot sized
   * to the function's whole local list, so its compilation zone grows as
   * (merge points x locals). At thousands of arms that is gigabytes of
   * native memory at instantiate. With the pool the local count stays at
   * the region's per-step maximum, so the same engine law turns linear in
   * the width.
   *
   * Soundness: the pool's caller guarantees the minted temps' reads all sit
   * INSIDE the released span (an arm's dispatch block) — sequential,
   * mutually exclusive regions — so a reused slot is never two live values
   * at once. Only primitives pool: a group-typed temp is one local per
   * scalar member (its members' widths come from the member list, so an
   * aggregate can never alias a single-class slot), and heap temps never
   * pool (an RC slot's declare/drop law is per-local). Allocation is LIFO
   * over the free list, so the same source lowers to the same slot
   * assignment every run (the determinism law). The balance verifier
   * re-checks the whole module after the lowering ran, like any
   * lowering-time shape.
   */
  beginScalarTempPool(): void {
    this.tempPool = { freeByClass: new Map(), taken: [] };
  }

  /** Close the pool region: every temp mints the ordinary way again. */
  endScalarTempPool(): void {
    this.tempPool = undefined;
  }

  /** The taken-slot watermark to release later (`-1` when no pool is open). */
  scalarPoolMark(): number {
    return this.tempPool !== undefined ? this.tempPool.taken.length : -1;
  }

  /**
   * Return the temps minted since `mark` to the pool's free list. The mark
   * must sit inside the region whose reads are complete: everything after
   * it is provably dead at the release point (the caller's law).
   */
  scalarPoolRelease(mark: number): void {
    const pool = this.tempPool;
    if (pool === undefined || mark < 0) return;
    while (pool.taken.length > mark) {
      const slot = pool.taken.pop()!;
      let free = pool.freeByClass.get(slot.wasm);
      if (free === undefined) {
        free = [];
        pool.freeByClass.set(slot.wasm, free);
      }
      free.push(slot);
    }
  }

  emit(instr: IrInstr): void {
    this.emitList.push(instr);
  }

  /** Evaluate `expr` into a fresh temp and return it (undefined for unit). */
  evalToTemp(expr: Expr, label: string, completedReturns = false): IrLocal | undefined {
    const type = this.typeOf(expr);
    if (isUnitType(type)) {
      this.evalExpr(expr, undefined);
      return undefined;
    }
    const temp = this.newTemp(type, label);
    this.evalExpr(expr, temp, completedReturns);
    return temp;
  }

  addString(value: string): { offset: number; len: number; idxOff?: number } {
    const existing = this.poolEntries.get(value);
    if (existing !== undefined) return existing;
    const encoded = new TextEncoder().encode(value);
    // Every literal becomes a complete string OBJECT in the static pool whose
    // strong-rc header carries the immortal sentinel: dup and drop are no-ops
    // on it and in-place concat refuses it, so the literal never heap-freys
    // and every mention shares one copy. Layout mirrors the heap object:
    // strong_rc, weak_rc, type tag, len, capacity, the side-index slot, then
    // the UTF-8 bytes, padded so the next object starts 4-byte aligned.
    const offset = this.poolBytes.length;
    this.poolBytes
      .rawU32(IMMORTAL_RC)
      .rawU32(0) // weak_rc
      .rawU32(STRING_TYPE_TAG)
      .rawU32(encoded.length)
      .rawU32(encoded.length) // capacity
      .rawU32(0); // side-index slot: 0 = not built; patched below for non-ASCII
    this.poolBytes.raw(encoded);
    // A literal that holds a non-ASCII scalar carries its side index in the
    // pool too: the scalar-count word, then the byte offset of each scalar
    // (strictly increasing), appended after the object and patched into the
    // slot at emit time (the datasection pass, once poolBase is known).
    // Nothing builds at run time for a literal. An all-ASCII literal leaves
    // the slot 0 — its character index IS the byte index.
    let idxOff: number | undefined;
    if (encoded.some((b) => b >= 0x80)) {
      while (this.poolBytes.length % 4 !== 0) this.poolBytes.byte(0);
      // The writer's length IS the pool-relative offset: the side index
      // lands right here, after the padded object (the old number[] formula
      // spelled the same point as `offset + immortal.length`).
      idxOff = this.poolBytes.length;
      const offsets: number[] = [];
      let i = 0;
      while (i < encoded.length) {
        offsets.push(i);
        const b = encoded[i]!;
        i += b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
      }
      this.poolBytes.rawU32(offsets.length);
      for (const off of offsets) this.poolBytes.rawU32(off);
    }
    while (this.poolBytes.length % 4 !== 0) this.poolBytes.byte(0);
    const entry: { offset: number; len: number; idxOff?: number } = { offset, len: encoded.length };
    if (idxOff !== undefined) entry.idxOff = idxOff;
    this.poolEntries.set(value, entry);
    return entry;
  }

  /**
   * Intern a non-literal string in the static pool: the debug build's
   * shadow-call-stack names (lowerModule interning every lowered function's
   * name). The pool is shared with the source literals — same-string names
   * dedupe against them — and the immortality law is the same one, which is
   * exactly what a trace entry wants: the name bytes stay readable any time
   * after a trap.
   */
  addPoolString(value: string): { offset: number; len: number } {
    return this.addString(value);
  }

  /** Read a local's current value into a fresh temp. */
  readLocal(local: IrLocal, label: string): IrLocal | undefined {
    if (local.wasm === "none") return undefined;
    const temp = this.newTemp(local.type, `read${label}`);
    this.emit({ k: "loadLocal", dst: temp.index, src: local.index, wasm: local.wasm });
    return temp;
  }

  /**
   * A BORROWED read of a heap local: the word is copied out with no RC
   * effect — no dup, no transfer, the source keeps its reference. The
   * destination records "borrowed" in rc-insert, so no drop is expected of
   * it. The fn-value call's env read under the borrowed-env convention: the
   * closure object is handed to the call as a reference the site neither
   * dups nor releases.
   */
  borrowedRead(local: IrLocal, label: string): IrLocal | undefined {
    if (local.wasm === "none") return undefined;
    const temp = this.newTemp(local.type, `read${label}`);
    this.emit({ k: "loadLocal", dst: temp.index, src: local.index, wasm: local.wasm, borrow: true });
    return temp;
  }

  /** Emit into a separate instruction list. */
  intoList<T>(list: IrInstr[], fn: () => T): T {
    const outer = this.emitList;
    this.emitList = list;
    try {
      return fn();
    } finally {
      this.emitList = outer;
    }
  }
}

// The method contract: every member implemented in a successor fragment is
// declared on the class through interface merging (type-level only), so any
// fragment may call any other fragment's methods through `this`.
export interface Lowerer {
  lowerFunction(decl: FnDecl, sig: FnSignature): IrFunc;
  claimClosureSlot(expr: ClosureExpr, fnType: FnType, layout: ClosureDef, captures: { name: string; type: RhoType }[]): { slot: number; name: string };
  fnRefSlot(info: FnValueInfo): { slot: number; name: string };
  fnRefSlotConsumed(info: FnValueInfo): { slot: number; name: string };
  methodValueSlot(info: MethodValueInfo): { slot: number; name: string };
  variantCtorSlot(info: VariantCtorValueInfo): { slot: number; name: string };
  buildVariantCtorThunk(name: string, info: VariantCtorValueInfo): IrFunc;
  buildFnRefThunk(name: string, info: FnValueInfo): IrFunc;
  buildMethodValueThunk(name: string, info: MethodValueInfo): IrFunc;
  emitAllocDyn(info: DynUpcastInfo, dst: IrLocal, payload: IrLocal, site?: number): void;
  claimDynVtable(traitName: string, srcType: RhoType, entries: DynVtableEntry[], dynType: DynType): { slot: number; count: number };
  buildDynThunk(name: string, dynType: DynType, payloadType: RhoType, entry: DynVtableEntry): IrFunc;
  emitDynRebox(info: DynReboxInfo, dst: IrLocal, src: IrLocal): void;
  lowerClosureBody(pending: PendingClosure): IrFunc;
  emitCaptureRead(dst: IrLocal, slot: CaptureSlot): void;
  emitCellRead(dst: IrLocal, slot: CellSlot): void;
  emitBoxedCaptureRead(dst: IrLocal, slot: CaptureSlot): void;
  emitFnRefAlloc(info: FnValueInfo, dst: IrLocal | undefined, site?: number): void;
  emitFnRefAllocConsumed(info: FnValueInfo, dst: IrLocal | undefined): void;
  buildConsumedFnRefThunk(name: string, info: FnValueInfo): IrFunc;
  boundaryThunkSlot(fnType: FnType): { slot: number; name: string };
  emitVariantCtorAlloc(info: VariantCtorValueInfo, dst: IrLocal | undefined, site?: number): void;
  emitCallIndirect(callee: IrLocal, args: number[], paramTypes: RhoType[], retType: RhoType, dst: IrLocal | undefined, slotBias?: any, span?: Span, borrowEnv?: boolean): void;
  borrowedRead(local: IrLocal, label: string): IrLocal | undefined;
  evalBorrowedFnCallee(expr: Expr): IrLocal | undefined;
  devirtTarget(name: string): { local: IrLocal; hoisted: string } | undefined;
  lowerFnBody(block: BlockExpr): void;
  lowerStmtBlock(block: BlockExpr): void;
  lowerStmtList(stmts: Stmt[], tail: Expr | undefined, lowerTail: (t: Expr, after: () => void) => void): void;
  emitDeferFrameNatural(frame: DeferFrame): void;
  emitStepSite(stmt: Stmt): void;
  stepSlotFor(frame: DebugFrameInfo, info: Omit<DebugStepLocal, "slot">): DebugStepLocal;
  emitCovSite(stmt: Stmt): void;
  emitSmSite(stmt: Stmt): void;
  escapeFlagsOf(stmt: Stmt, ownerLoop: WhileStmt | LoopExpr | ForStmt | undefined): IrLocal[];
  scanLabeledJumps(stmts: Stmt[], tail: Expr | undefined, ownerLoop: WhileStmt | LoopExpr | ForStmt | undefined): { sites: LabeledJumpSite[]; loopsSeen: Set<WhileStmt | LoopExpr | ForStmt> };
  scanBlockInto(block: BlockExpr, visitStmt: (s: Stmt) => void, visitExpr: (e: Expr) => void): void;
  registerLabelFlags(stmt: WhileStmt | LoopExpr | ForStmt, sites: LabeledJumpSite[]): void;
  unregisterLabelFlags(stmt: WhileStmt | LoopExpr | ForStmt): void;
  labeledJumpTargetOf(stmt: BreakStmt | ContinueStmt): { ctx: LoopCtx | undefined; targetCtx: LoopCtx | undefined; target: WhileStmt | LoopExpr | ForStmt | undefined };
  labelFlagOf(label: string, isContinue: boolean): IrLocal | undefined;
  labeledJumpCrosses(stmt: BreakStmt | ContinueStmt, ctx: LoopCtx | undefined, target: WhileStmt | LoopExpr | ForStmt | undefined): boolean;
  emitFlagSet(flag: IrLocal): void;
  emitFlagClear(flag: IrLocal): void;
  emitIfFlagSet(flag: IrLocal, body: () => void): void;
  emitEscapeGuard(flags: IrLocal[], rest: () => void): void;
  emitLoopJumpExits(stmt: WhileStmt | LoopExpr | ForStmt, ctx: LoopCtx, sites: LabeledJumpSite[]): void;
  lowerStmt(stmt: Stmt): void;
  lowerDefer(stmt: DeferStmt): void;
  emitDefersUpTo(stopIndex: number): void;
  emitDefersAll(): void;
  emitDeferAction(reg: DeferReg): void;
  lowerBreak(stmt: BreakStmt): void;
  lowerContinue(stmt: ContinueStmt): void;
  lowerLet(stmt: LetStmt): void;
  lowerDestructuringLet(pat: DestructurePattern, tupleType: RhoType, init: Expr): void;
  emitDestructureReads(elems: DestructureElem[], holder: IrLocal, def: StructDef): void;
  lowerBoxedLet(stmt: LetStmt, valueType: RhoType, cellDef: StructDef): void;
  resolveTarget(target: AssignTarget): | { kind: "local"; local: IrLocal } | { kind: "cell"; slot: CellSlot } | { kind: "capturedCell"; slot: CaptureSlot } | { kind: "field"; objTemp: IrLocal; field: FieldLayout } | { kind: "groupMember"; local: IrLocal; start: number; count: number } | { kind: "fixSwitchWrite"; local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef } | { kind: "fixMemWrite"; base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType } | { kind: "viewField"; viewTemp: IrLocal; elem: RhoType; start: number; count: number } | { kind: "elemBoxed"; recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span } | undefined;
  resolveBorrowedIndexedFieldObject(object: Expr): IrLocal | undefined;
  resolveFixArrayIndexTarget(target: IndexTarget): | { kind: "field"; objTemp: IrLocal; field: FieldLayout } | { kind: "groupMember"; local: IrLocal; start: number; count: number } | { kind: "fixSwitchWrite"; local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef } | { kind: "fixMemWrite"; base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType } | { kind: "viewField"; viewTemp: IrLocal; elem: RhoType; start: number; count: number } | { kind: "elemBoxed"; recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span } | undefined;
  resolveGroupBindingPlace(expr: Expr): { local: IrLocal; start: number } | undefined;
  resolveGroupMemoryPlace(expr: Expr): { base: IrLocal; byteOffset: number } | undefined;
  resolveFixArrayRuntimeWrite(target: AssignTarget): | { kind: "fixSwitchWrite"; local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef } | { kind: "fixMemWrite"; base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType } | { kind: "viewField"; viewTemp: IrLocal; elem: RhoType; start: number; count: number } | undefined;
  emitFixTrapFallback(idx: IrLocal, n: number, spanStart: number): IrInstr[];
  lowerFixSwitchWrite(stmt: AssignStmt, r: { local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef }): void;
  lowerFixMemWrite(stmt: AssignStmt, r: { base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType }): void;
  lowerViewFieldWrite(stmt: AssignStmt, r: { viewTemp: IrLocal; elem: RhoType; start: number; count: number }): void;
  groupMemberByteOffset(def: StructDef, fieldName: string): number;
  lowerAssign(stmt: AssignStmt): void;
  lowerCellAssign(stmt: AssignStmt, slot: CellSlot): void;
  lowerCapturedCellAssign(stmt: AssignStmt, slot: CaptureSlot): void;
  emitCellStore(holderIndex: number, valueType: RhoType, cellDef: StructDef, stmt: AssignStmt, label: string): void;
  lowerWhile(stmt: WhileStmt): void;
  lowerLoopExpr(expr: LoopExpr, dst: IrLocal | undefined): void;
  lowerWhileLet(stmt: WhileStmt): void;
  f32ArgConv(t: RhoType | undefined): IrArgConv | undefined;
  f32ResultConv(t: RhoType | undefined): IrArgConv | undefined;
  killFactsAssignedIn(block: BlockExpr): void;
  lowerForOverSlice(stmt: ForStmt, varType: RhoType): void;
  lowerFor(stmt: ForStmt): void;
  lowerForOverString(stmt: ForStmt): void;
  lowerForOverTable(stmt: ForStmt, keyType: RhoType, valType: RhoType | undefined): void;
  emitTableBody(stmt: ForStmt, ctx: LoopCtx, jumpSites: LabeledJumpSite[], ordinal: IrLocal | undefined): void;
  tableEntryFunc(position: "key" | "val", t: RhoType): string;
  emitTableWalkCall(func: string, seqTemp: IrLocal, seqType: RhoType, cursor: IrLocal, heapFlag: number | undefined, dst: IrLocal, resultConv: IrArgConv | undefined): void;
  tableHeapFlag(position: "key" | "val", t: RhoType): number | undefined;
  flatPairNames(pat: DestructurePattern): [string | undefined, string | undefined] | undefined;
  lowerFixArrayFor(stmt: ForStmt, srcType: StructType): void;
  declareDestructuredLoopVars(pat: DestructurePattern, pair: IrLocal): void;
  lowerForZip(stmt: ForStmt): void;
  zipSideOf(expr: Expr, elemType: RhoType, bindName: string): { enter(): void; emitHasNext(dst: IrLocal, ordinal: IrLocal): void; perIteration(): void; bind(ordinal: IrLocal): void; step(): void; } | undefined;
  emitForStep(ctx: LoopCtx): void;
  emitIntStepBy(local: IrLocal, n: number): void;
  lowerReturn(stmt: ReturnStmt): void;
  evalBoundaryBoxedArray(value: Expr, elem: RhoType, label: string): IrLocal | undefined;
  boxUnboxedArrayLocal(src: IrLocal, elem: RhoType, label: string): IrLocal;
  evalBoundaryAnswer(value: Expr, type: RhoType, label: string): IrLocal | undefined;
  liftBoundaryAnswerLocal(src: IrLocal, type: RhoType, label: string): IrLocal;
  unboxBoundaryParamLocal(src: IrLocal, type: RhoType, label: string): IrLocal;
  emitResultMainReturn(value: Expr, site: Span, after: () => void): void;
  emitResultMainErr(res: IrLocal, errVariant: VariantLayout, errType: RhoType, site: Span): void;
  emitResultMainErrPayload(payload: IrLocal, errType: RhoType, site: Span): void;
  emitResultMainErrDiagnose(payload: IrLocal | undefined, errType: RhoType, site: Span): void;
  emitPrintText(text: IrLocal): void;
  emitPrintStatic(text: string, newline: number): void;
  siteSuffix(site: Span): string;
  emitEnumVariantName(value: IrLocal | undefined, type: RhoType): IrLocal | undefined;
  localAsText(local: IrLocal, type: RhoType, label: string): IrLocal | undefined;
  evalExpr(expr: Expr, dst: IrLocal | undefined, completedReturns?: any): void;
  lowerClosureCreation(expr: ClosureExpr, dst: IrLocal | undefined): void;
  lowerMethodValue(expr: FieldExpr, info: MethodValueInfo, dst: IrLocal | undefined): void;
  emitAllocEnum(info: EnumCtorInfo, dst: IrLocal, payloadTemps: (IrLocal | undefined)[], site?: number): void;
  convertShiftCount(count: IrLocal, leftType: RhoType): IrLocal;
  lowerBinary(expr: BinaryExpr, dst: IrLocal | undefined): void;
  emitTupleCompare(lhs: IrLocal, rhs: IrLocal, def: StructDef, dst: IrLocal): void;
  emitGroupCompare(lhs: IrLocal, rhs: IrLocal, all: ValueStructMember[], dst: IrLocal): void;
  emitElemEqCompare(l: IrLocal, r: IrLocal, t: RhoType, dst: IrLocal): void;
  emitArrayEq(lhs: IrLocal, rhs: IrLocal, elem: RhoType, dst: IrLocal): void;
  emitArrayEqWalk(lhs: IrLocal, rhs: IrLocal, elem: RhoType, lenA: IrLocal, dst: IrLocal): void;
  emitFixArrayEq(lhs: IrLocal, rhs: IrLocal, type: RhoType, dst: IrLocal): void;
  emitSliceEq(lhs: IrLocal, rhs: IrLocal, elem: RhoType, span: Span, dst: IrLocal): void;
  emitSliceEqWalk(lhs: IrLocal, rhs: IrLocal, elem: RhoType, span: Span, lenA: IrLocal, dst: IrLocal): void;
  emitSliceElemRead(slice: IrLocal, idx: IrLocal, elem: RhoType, span: Span, hint: string): IrLocal | undefined;
  emitMethodElemRead(arr: IrLocal, idx: IrLocal, elem: RhoType | undefined, hint: string): IrLocal | undefined;
  emitMethodElemWrite(arr: IrLocal, idx: IrLocal, value: IrLocal | undefined, elem: RhoType | undefined, hint: string): void;
  emitSearchLoop(a: IrLocal, v: IrLocal, elem: RhoType | undefined, result: IrLocal, hint: string, answerBool: boolean): void;
  lowerTry(expr: TryExpr, dst: IrLocal | undefined): void;
  // The async lowering (lower/async.ts): the async extern's call shape and
  // resolve export, the async fn's entry/step/delivery machinery, and the
  // guarded walk's completion exit the sync `?` shares.
  lowerCallMaybeAsync(expr: CallExpr, dst: IrLocal | undefined): boolean;
  lowerAsyncExternCallSite(expr: CallExpr, dst: IrLocal | undefined): void;
  lowerAsyncFunction(decl: FnDecl, sig: FnSignature): IrFunc;
  buildResolveExport(sig: FnSignature): IrFunc;
  buildAsyncWatchExport(sig: FnSignature, ordinal: number): IrFunc;
  asyncPlan: import("../checker/async.js").AsyncFramePlan | undefined;
  awComplete(value: IrLocal | undefined): void;
  walkAsyncReturn(stmt: import("../ast.js").ReturnStmt): void;
  lowerCast(expr: CastExpr, dst: IrLocal | undefined): void;
  emitConstI32(value: number, label: string): IrLocal;
  emitVtableSlotConst(slot: number, label: string): IrLocal;
  emitConstI64(value: bigint, label: string): IrLocal;
  emitNegativeCountGuard(count: IrLocal, span: Span): void;
  constDivisorValue(e: Expr, lhsType: RhoType): bigint | undefined;
  emitDivRemByConst(lhs: IrLocal, d: bigint, rem: boolean, type: RhoType, dst?: IrLocal): IrLocal;
  evalAsText(expr: Expr, label: string): IrLocal | undefined;
  specIsNoop(spec: InterpFormatSpec): boolean;
  plainSpecFlags(spec: InterpFormatSpec): number;
  lowerSpecPiece(expr: Expr, spec: InterpFormatSpec): IrLocal | undefined;
  i32Temp(value: number, label: string): IrLocal;
  lowerBytesLit(expr: BytesLitExpr, dst: IrLocal | undefined): void;
  lowerInterpString(expr: InterpStringExpr, dst: IrLocal | undefined): void;
  interpScalarKind(expr: Expr): InterpPieceKind | undefined;
  scalarAppendTarget(value: Expr): { func: string; expr: Expr } | undefined;
  lowerBuiltinCall(expr: CallExpr, info: BuiltinCallInfo, dst: IrLocal | undefined): void;
  lowerSliceExpr(expr: SliceExpr, dst: IrLocal | undefined): void;
  lowerRangeExpr(expr: RangeExpr, dst: IrLocal | undefined): void;
  emitRangeWalkInvariantCheck(recv: IrLocal, span: Span): void;
  lowerIndexExpr(expr: IndexExpr, dst: IrLocal | undefined): void;
  emitFixArrayMemoryRead(expr: IndexExpr, objType: FixArrayType, dst: IrLocal | undefined): void;
  emitFixArraySwitchRead(expr: IndexExpr, objType: FixArrayType, dst: IrLocal | undefined): void;
  emitSliceAccessParts(slice: IrLocal, idx: IrLocal, span: Span, checked: boolean): { owner: IrLocal; addr: IrLocal };
  getStepIndexOf(call: CallExpr): number | undefined;
  emitBorrowedElementRead(base: number, indexExpr: Expr, elem: RhoType, span: Span): IrLocal | undefined;
  emitSliceWindowParts(slice: IrLocal, idx: IrLocal, span: Span, width: number, checked: boolean): { owner: IrLocal; addr: IrLocal };
  lowerSliceIndexAssign(stmt: AssignStmt, target: IndexTarget, objType: SliceType): void;
  lowerIndexAssign(stmt: AssignStmt, target: IndexTarget): void;
  lowerBytesIndexAssign(stmt: AssignStmt, target: IndexTarget): void;
  sliceReturnBorrowedArgs(sig: FnSignature, skipRecv: boolean): number[] | undefined;
  // The field-path element-access binder (lower/fieldbind.ts): the loop
  // preheader's `&place.field` bindings and the access sites' lookups. The
  // maps key by the chain's identity (root local + hop names), so every
  // spelling of one path shares one binding.
  fieldPathBindScopes: Map<string, { local: IrLocal; root: IrLocal }>[];
  bindLoopFieldPaths(extraExprs: Expr[], block: BlockExpr): void;
  unbindLoopFieldPaths(): void;
  boundFieldReceiverPath(recv: Expr): { local: IrLocal; root: IrLocal } | undefined;
  rootNameOf(recv: Expr): string;
  fieldPathChainKey(recv: Expr): string | undefined;
  lowerCall(expr: CallExpr, dst: IrLocal | undefined): void;
  lowerStructLit(expr: StructLitExpr, dst: IrLocal | undefined): void;
  evalBorrowedReceiver(expr: Expr): number | undefined;
  placeWindowMayFree(recv: Expr, windows: Expr[]): boolean;
  chainStepsMayCall(recv: Expr): boolean;
  evalOwnedReceiver(expr: Expr, type: RhoType): number | undefined;
  fillOwnedPlace(expr: Expr, type: RhoType, label: string): IrLocal | undefined;
  chainHasHeapIndexStep(expr: Expr): boolean;
  evalBorrowedIndexedPlace(expr: Expr): IrLocal | undefined;
  lowerValueStructLit(expr: StructLitExpr, type: StructType, dst: IrLocal): void;
  pushGroupMembers(temp: IrLocal, type: RhoType, members: { src: number; wasm: WasmVal }[], label: string): void;
  emitZeroOf(wasm: WasmVal, label: string): IrLocal;
  emitDeadZero(dst: IrLocal | undefined, label: string): void;
  lowerTupleExpr(expr: TupleExpr, dst: IrLocal | undefined): void;
  emitLiteralCall(dst: IrLocal | undefined, func: string, args: number[], argConv?: (IrArgConv | undefined)[]): void;
  compositeKeyHelpers(t: RhoType | undefined): KeyHelperSet | undefined;
  compositeKeyTableFlag(t: RhoType | undefined): number;
  stageCompositeKey(keyType: RhoType | undefined, keyTemp: IrLocal | undefined, label: string): { key: IrLocal; kh: KeyHelperSet } | undefined;
  stageCompositeHashEq(key: IrLocal, kh: KeyHelperSet, label: string): { h: IrLocal; eq: IrLocal };
  stageCompositeClone(key: IrLocal, kh: KeyHelperSet, label: string): IrLocal;
  unboxCompositeKey(box: IrLocal, keyType: RhoType, kh: KeyHelperSet, dst: IrLocal, label: string): void;
  stageLitCompositeKey(kh: KeyHelperSet, keyType: RhoType | undefined, keyTemp: IrLocal, label: string): { clone: IrLocal; h: IrLocal; eq: IrLocal } | undefined;
  litKeyMode(t: RhoType | undefined): number;
  litKeyArgs(keyType: RhoType | undefined, keyLocal: IrLocal): { args: number[]; conv: (IrArgConv | undefined)[] };
  lowerArrayLit(expr: ArrayLitExpr, dst: IrLocal | undefined): void;
  lowerMapLit(expr: MapLitExpr, dst: IrLocal | undefined): void;
  lowerSetLit(expr: SetLitExpr, dst: IrLocal | undefined): void;
  lowerValueBlock(block: BlockExpr, dst: IrLocal | undefined): void;
  lowerIf(expr: IfExpr, dst: IrLocal | undefined, dstPreDeclared: boolean): void;
  lowerBranchBlock(block: BlockExpr, dst: IrLocal | undefined): void;
  lowerBranchValue(branch: BlockExpr | IfExpr, dst: IrLocal | undefined): void;
  lowerMatch(expr: MatchExpr, dst: IrLocal | undefined, completedReturns?: any): void;
  lowerMatchDispatch(scrutinee: Expr, arms: MatchArm[], dst: IrLocal | undefined, completedReturns?: any): void;
  emitInstrs(instrs: IrInstr[]): void;
  emitPatternTests(info: PatternInfo, value: MatchValue, onMatch: () => void, onFail: () => void, bindingTargets?: Map<string, IrLocal>): void;
  emitPatternBind(name: string, type: RhoType, value: MatchValue, bindingTargets: Map<string, IrLocal> | undefined): void;
  emitSlicePattern(info: Extract<PatternInfo, { kind: "slice" }>, value: MatchValue, onMatch: () => void, onFail: () => void, bindingTargets?: Map<string, IrLocal>): void;
  emitRestBinding(info: Extract<PatternInfo, { kind: "slice" }>, scrut: IrLocal, lenT: IrLocal, scrutType: RhoType, bindingTargets?: Map<string, IrLocal>): void;
  emitOrPattern(info: Extract<PatternInfo, { kind: "or" }>, value: MatchValue, onMatch: () => void, onFail: () => void, outerTargets: Map<string, IrLocal> | undefined): void;
  collectOrBindings(info: PatternInfo, out: Extract<PatternInfo, { kind: "bind" }>[]): void;
  readMatchValue(value: MatchValue, label: string): IrLocal | undefined;
  emitPatternLiteral(info: Extract<PatternInfo, { kind: "lit" }>): IrLocal | undefined;
  emitArmBody(arm: MatchArm, dst: IrLocal | undefined): void;
  lowerBuiltinArrays(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span) => void,
    isHeapFlag: (t: RhoType | undefined) => number,
  ): void;
  lowerBuiltinBytes(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span) => void,
    isHeapFlag: (t: RhoType | undefined) => number,
  ): void;
  lowerBuiltinMaps(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span) => void,
    keyMode: (t: RhoType | undefined) => number,
    isHeapFlag: (t: RhoType | undefined) => number,
    compositeKeyFlag: (t: RhoType | undefined) => number,
    stagedCompositeKey: (keyType: RhoType | undefined, keyTemp: IrLocal | undefined, label: string) => { key: IrLocal; kh: KeyHelperSet } | undefined,
    stagedKeyHashEq: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => { h: IrLocal; eq: IrLocal },
    stagedKeyClone: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => IrLocal,
    emitKeyArgs: (keyType: RhoType | undefined, keyLocal: IrLocal) => { args: number[]; conv: (IrArgConv | undefined)[] },
  ): void;
  lowerBuiltinSets(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span) => void,
    keyMode: (t: RhoType | undefined) => number,
    isHeapFlag: (t: RhoType | undefined) => number,
    compositeKeyFlag: (t: RhoType | undefined) => number,
    stagedCompositeKey: (keyType: RhoType | undefined, keyTemp: IrLocal | undefined, label: string) => { key: IrLocal; kh: KeyHelperSet } | undefined,
    stagedKeyHashEq: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => { h: IrLocal; eq: IrLocal },
    stagedKeyClone: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => IrLocal,
    emitKeyArgs: (keyType: RhoType | undefined, keyLocal: IrLocal) => { args: number[]; conv: (IrArgConv | undefined)[] },
  ): void;
}

export type LowererCtor = new (...args: any[]) => Lowerer;
