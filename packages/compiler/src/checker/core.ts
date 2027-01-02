// The checker's state core: the Checker fields, constructor and diagnostics helpers, the shared
// state interfaces and the fragment method contract (declaration merging).

import {
  ArrayLitExpr,
  AssignOp,
  AssignStmt,
  AssignTarget,
  AtPat,
  BinaryExpr,
  BinaryOp,
  BlockExpr,
  BreakStmt,
  AwaitExpr,
  CallExpr,
  CastExpr,
  ClosureExpr,
  ContinueStmt,
  DestructureElem,
  DestructurePattern,
  DynTypeExpr,
  EnumDecl,
  Expr,
  ExternDecl,
  FieldExpr,
  FloatLitExpr,
  FnDecl,
  ForStmt,
  IdentExpr,
  IdentPat,
  IfExpr,
  ImplDecl,
  IndexExpr,
  IntLitExpr,
  InterpFormatSpec,
  InterpStringExpr,
  LetStmt,
  LitPat,
  LoopExpr,
  MapLitExpr,
  MatchArm,
  MatchExpr,
  Module,
  OrPat,
  Param,
  PathExpr,
  Pattern,
  RangeExpr,
  RangePat,
  ReturnStmt,
  SetLitExpr,
  SliceExpr,
  SlicePat,
  Stmt,
  StructDecl,
  StructLitExpr,
  StructPat,
  TraitDecl,
  TraitMethodSig,
  ExtDecl,
  TryExpr,
  TupleExpr,
  TuplePat,
  TypeExpr,
  TypeParamBound,
  UnaryExpr,
  VariantPat,
  WhileStmt,
  ConstParamDecl, ExternTypeDecl } from "../ast.js";
import { Diagnostic, DiagnosticExtra, MAX_DIAGNOSTICS, Span, makeError, makeWarning } from "../span.js";
import { NESTING_DEPTH_MESSAGE } from "../parser.js";
import { deepCloneAst } from "./mono-helpers.js";
import {
  ArrayType,
  ConstArgValue,
  DynType,
  EnumDef,
  EnumType,
  FnSignature,
  FnType,
  HandleType,
  MapType,
  ParamDefault,
  PrimType,
  RhoType,
  SetType,
  StructDef,
  StructType,
  TypeContext,
  typeName,
  typesEqual,
  VariadicSig,
  wideningTarget,
} from "../types.js";
import { OverloadMember, OverloadSet } from "./overload-types.js";
import { DEFAULT_WASI_SETTING, type WasiSetting, type WasiTierName, wasiSettingAllows } from "../capabilities.js";
import {
  ConstScalarValue,
  GenericImplEntry,
  MethodTemplate,
  OperatorImplCandidate,
  OperatorRhsEntry,
  VariadicCallInfo, ExternClassInfo } from "./records.js";
import {
  AssignmentFlow,
  BuiltinCallInfo,
  ClosureCapture,
  ClosureInfo,
  ConstDef,
  DynMethodInfo,
  DynReboxInfo,
  DynUpcastInfo,
  DynVtableEntry,
  EnumCtorInfo,
  FnCallInfo,
  FnValueInfo,
  ForIteratorRecord,
  KeyHelperSet,
  LoopBreakRecord,
  MethodValueInfo,
  PatternInfo,
  RedundantCast,
  ShowCallSite,
  SliceCarrier,
  TryInfo,
  UnwrapOrMatch,
  ValueStructCarrier,
  VariantCtorValueInfo,
  WideningInfo,
} from "./records.js";

export interface LocalVar {
  type: RhoType;
  mutable: boolean;
  span: Span;
  /** Index of the scope map this binding lives in (0 = function parameters). */
  scopeIndex: number;
  /** Unique id, keying captures and once-only diagnostics per binding. */
  id: number;
  /**
   * The written name, kept past the scope's pop: the diagnostics that name
   * a root owner after its block ended still speak the binding's spelling
   * (the live-scope probe in `nameOfLocal` answers only while the declaring
   * scope is on the stack).
   */
  name?: string;
  /**
   * True after a closure captured this struct/enum variable by move — or a
   * slice view was taken of this `Array`/`Bytes` binding (the slice's move
   * law, `movedKind` names which). The object's ownership stays where it was
   * (a slice silences the binding without consuming it), but any later use
   * of the variable in the enclosing body is an error whose message names
   * the move.
   */
  moved: boolean;
  /**
   * What moved this binding: a closure capture ("closure", the recorded
   * 0.1 law — the ownership transferred into the env object) or a slice
   * creation ("slice" — the binding keeps its owned reference until scope
   * end; only further USES are refused). The messages differ because the
   * laws differ; the flag itself is shared machinery.
   */
  movedKind?: "closure" | "slice" | "await";
  /**
   * The closure whose body check consumed this binding (undefined for a move
   * made outside any closure body — a slice view, whose creation never sits
   * inside one). Attribution is what keeps the method-sugar receiver replay
   * idempotent: the replay re-runs the same closure's body check, and a
   * capture of a binding THIS closure moved hits the same-check path — no
   * second error, and the capture re-records into the replay's environment
   * so the site's record stays intact instead of being wiped empty.
   */
  movedBy?: Expr;
  /**
   * For a slice-typed binding: the scope index of the ORIGINAL owner — the
   * `Array`/`Bytes` binding the view was taken of (or 0 for a slice
   * parameter, whose caller guarantees life through the call). The outlives
   * law's one comparison reads this: a re-slice or slice copy bound at
   * scope depth `d` needs `d >= sliceOwnerScope`, or the view would
   * outlive the owner's scope and dangle after the owner's drop.
   */
  sliceOwnerScope?: number;
  /**
   * For a slice-typed binding: the ROOT OWNER bindings the view chain was
   * taken over — the `Array`/`Bytes`/struct bindings a direct or field-path
   * view roots at, inherited through re-slices and copies. The set holds
   * every possible root: a view bound from an `if` value unites its arms'
   * roots exactly as the expression itself does, so the slice-return law
   * judges a binding spelling by the same facts as the expression spelling.
   * The law reads this at `return`: the view a function returns must root
   * at one of the function's PARAMETERS (the caller's argument owns the
   * region); a view over a local refuses (E0222). Undefined when the root
   * owner is unknown (a call result whose callee had no recorded owner law
   * — recovery paths only).
   */
  sliceRootOwners?: LocalVar[];
  /**
   * The live field-path slice views over this struct binding's fields, keyed
   * by the field path (`"data"`, `"inner.data"`) with a live-view count each.
   * Present only after the first field-path slice over this binding. The
   * freeze it represents is SCOPED: every registration records its restore in
   * the creating scope's undo log (`frozenUndo`), so the path un-freezes
   * exactly when the view's scope ends — while a view is live the binding
   * cannot be reassigned, the viewed field chain cannot be rewritten or
   * consumed as a value, and a second view over the same path is refused
   * (one field path yields one root view). Reads through the path (`len()`,
   * an index read) observe the region without extending anything, mirroring
   * the binding view's read law.
   */
  sliceFrozenPaths?: Map<string, number>;
  /**
   * The spelled place this binding's boxed twin came from, when the twin is
   * an unboxed-element array's (`Array[S]` over a plain struct whose elements
   * ride the inline strided storage — the minted `def.unboxedArrayTag`): two
   * shapes hand out such a twin. The index read (`a[i]`, and its exact
   * `.get(i)` / `.getUnchecked(i)` spellings) boxes a FRESH twin per read —
   * a new heap object whose member words are copied out of the element's
   * slot, its heap-field handles dup'd; the `for` loop's element bind boxes
   * the same read once per iteration (the loop variable owns a fresh struct
   * each round). In both shapes the binding is a private copy the array's
   * element never aliases — and a field or place write through the binding,
   * or a mut-method call on it, mutates the twin alone. That is the silent
   * lost write the checker refuses (E0218, the unboxed-twin-write family);
   * the string names the twin's origin in the refusal's message and its
   * round-trip fix (`"a[0]"` for a read, the iterable `"a"` for a loop
   * bind). A whole-binding plain assignment clears it (the new value may be
   * anything, a place the write could reach included) or re-sets it (another
   * qualifying source is another twin). The twin-from-any-other-source
   * shapes never set it: a boxed-array read hands out the shared element
   * object the slot points at, a value-struct array read hands out the group
   * copy the value law keeps, `x.clone()` is the explicit copy, and a pop
   * hands out the retired element's OWN boxed value — its slot is beyond
   * the new length, unreachable, so the popped binding is the value's only
   * home and a write through it is the ordinary owned-object write.
   */
  unboxedTwinFrom?: string;
  /**
   * Which of the two twin-handing shapes set `unboxedTwinFrom`: `"indexRead"`
   * for the spelled index read (the round-trip fix quotes the read's own
   * place), `"forBind"` for the `for` loop's element bind (the fixes are the
   * loop's index bind and the in-loop indexed place, or an explicit clone).
   * Cleared and re-set together with `unboxedTwinFrom`.
   */
  unboxedTwinOrigin?: "indexRead" | "forBind";
  /**
   * For a `"forBind"` twin: the loop header's index bind name (`for i, v in
   * a`), when the header binds one. The refusal's in-place fix quotes the
   * indexed place with this name (`a[i].x = v`); without it the fix names
   * the re-spelled header (`for mut i, v in a`).
   */
  unboxedTwinLoopIndex?: string;
  /**
   * True once a closure captured this `let mut` variable MUTABLY: the variable
   * is boxed into a heap cell shared by the enclosing function and every
   * capturing closure (see `noteLocalUse`). Immutable bindings and parameters
   * are never boxed.
   */
  boxed: boolean;
  /**
   * Deferred initialization: declared by `let x: T;` without an initializer.
   * The first plain assignment initializes it; every read before that is a
   * compile error (see `assignedFlow`). Parameters and destructured bindings
   * are never deferred.
   */
  deferred: boolean;
  /**
   * True for the `self` binding of a `mut self` method body: the receiver is
   * the borrowed view the design reserves (mutable but never moveable — field
   * reads and writes work, every whole-binding mention is a read), so a
   * closure capture of it is refused (struct captures move) and an assignment
   * to the binding itself is refused (the caller owns the slot).
   */
  isMutSelfRecv?: boolean | undefined;
  /**
   * True for a function or closure parameter binding: the mutability hints
   * name the parameter spelling (`mut xs: T`) instead of a declaration line.
   */
  isParameter?: boolean | undefined;
  /** The `let` statement that declared this binding; undefined for parameters. */
  letStmt?: LetStmt | undefined;
  /**
   * Set once the mutable-capture refusal fired for this binding (a mutable
   * binding with no `let` statement has no cell to box, so its capture is
   * refused). The flag makes the refusal idempotent per binding — one report
   * for one root cause — the same once-only law `boxed` gives boxBinding.
   */
  captureRefused?: boolean | undefined;
}

export interface FnContext {
  sig: FnSignature;
  loopDepth: number;
  /**
   * The declaring module of the body being checked: the head of the
   * signature's mangled key (`nn` of `nn.Matrix__add`), `""` for the root
   * file's own bare names. The import visibility law reads it at the
   * method-call sugar — a module's own code resolves every name it
   * declares, the same clause the qualified head's refusal carries — and a
   * closure inherits its creating function's answer (`<closure>` names no
   * module).
   */
  modulePrefix: string;
  /**
   * The labeled loops enclosing the current point, outermost first, each with
   * its label name and node. A `break`/`continue` with a label resolves to the
   * nearest entry with that name; closures start a fresh (empty) stack, so a
   * label never reaches across a closure boundary.
   */
  labels: { name: string; node: WhileStmt | LoopExpr | ForStmt }[];
  /**
   * The loops enclosing the current point, innermost last — the stack a bare
   * `break`/`continue` resolves against, and the one that decides whether a
   * `break` with a value has a `loop` to hand it to. Closures start a fresh
   * (empty) stack.
   */
  loopStack: (WhileStmt | LoopExpr | ForStmt)[];
  /**
   * Present only while a slice-returning FUNCTION's body is being checked
   * (the slice-return law; closures never set it — a slice-typed
   * closure signature is refused before the body runs). `paramIndexById`
   * maps each parameter's binding id to its parameter index, and
   * `ownerParams` collects the indices of the parameters that are the ROOT
   * OWNERS of the returned views — every `return` of a slice value and the
   * body's tail resolve their view chains here, refuse non-parameter roots
   * (E0222, the parameter law), and register the owners the call sites
   * later read through `FnSignature.sliceReturnOwnerParams`.
   */
  sliceReturn?: { paramIndexById: Map<number, number>; ownerParams: Set<number> };
}

/**
 * A monomorphized generic function whose body still needs checking. Bodies are
 * queued instead of checked inline so that a call site deep inside another
 * body never re-enters `checkFnBody` (the checker keeps one fnCtx/scope stack).
 */
export interface PendingFnInstance {
  /** Mangled instance name, e.g. `id__i32` or `Pair[i32, string]__first`. */
  mangled: string;
  /** Deep clone of the declaration; fresh node identities for the type maps. */
  decl: FnDecl;
  /** Concrete bindings for the declaration's type parameters. */
  bindings: Map<string, RhoType>;
  /**
   * The declaration's const-parameter bindings when it takes const
   * parameters: parameter name -> the folded constant. Undefined when the
   * declaration has none.
   */
  constBindings?: Map<string, ConstArgValue>;
  /** Set when this instance is a method: the concrete receiver type for `Self`. */
  selfType: RhoType | undefined;
  /**
   * Trait bounds of the instance's parameters that are declared with a bare
   * type parameter type: parameter name -> type parameter name + bound traits.
   */
  paramBounds?: Map<string, { typeParam: string; traits: string[] }> | undefined;
  /**
   * The OWNER's merged bounds (an impl-materialized method's declaration
   * bounds joined with the impl block's own): the drain activates them as
   * the body's active bounds, so a projection on the owner's parameter
   * (`T.Store`) resolves in the body even where no bare parameter carries
   * it. Absent on a plain fn instance, whose declaration's own bounds are
   * the whole set.
   */
  ownerBounds?: TypeParamBound[];
  /** Instantiation chain depth of this instance (runaway guard). */
  depth: number;
  /**
   * Drain bookkeeping: `checking` marks the instance whose body is on the
   * checker's stack right now, `checked` marks one the drain already
   * finished. A nested drain (a slice-returning generic call inside a body
   * being checked) walks the queue past in-flight and finished entries
   * instead of re-entering them, so the drain is re-entrancy safe.
   */
  checking?: boolean;
  checked?: boolean;
}

/**
 * Capture bookkeeping for one closure body being checked. `baseDepth` is the
 * scope depth at which the closure's own scope starts: a reference to a
 * binding declared at a smaller scope index is a capture. While a closure body
 * is checked, one recorder per enclosing closure sits on `captureRecorders`;
 * a reference that resolves past several closure boundaries captures into
 * every closure it crosses (chained captures).
 */
export interface CaptureRecorder {
  baseDepth: number;
  /** Captures in first-reference order; defines the env layout order. */
  captures: ClosureCapture[];
  /** Binding ids already captured. */
  has: Set<number>;
}

export class Checker {
  readonly diagnostics: Diagnostic[] = [];
  readonly ctx = new TypeContext();
  readonly functions = new Map<string, FnSignature>();
  readonly fnOrder: string[] = [];
  readonly fnDecls = new Map<string, FnDecl>();
  readonly typeOf = new Map<Expr, RhoType>();
  readonly localTypes = new Map<LetStmt, RhoType>();
  readonly forVarTypes = new Map<ForStmt, RhoType>();
  readonly enumCtors = new Map<Expr, EnumCtorInfo>();
  readonly patternInfo = new Map<Pattern, PatternInfo>();
  readonly methodCalls = new Map<CallExpr, string>();
  /**
   * The extern handle declarations: the resolved `extern "ns"
   * class` surfaces, keyed by class name — the call sites and the property
   * reads/writes resolve their members through it. The bare `extern "ns"
   * type` form registers no row (no members to resolve).
   */
  readonly externClasses = new Map<string, ExternClassInfo>();
  /** An extern class member call resolved to its synthesized fn name. */
  readonly handleCalls = new Map<CallExpr, string>();
  /** An extern class getter read (`el.text`) resolved to its fn name. */
  readonly handlePropReads = new Map<FieldExpr, string>();
  /** A dynamic leaf-conversion cast (`d as? T`) resolved to its door's fn name. */
  readonly dynamicAsCasts = new Map<CastExpr, string>();
  /** An extern class setter write (`el.text = v`) resolved to its fn name. */
  readonly handlePropWrites = new Map<AssignStmt, string>();
  /**
   * The mut call sites: every entry of `methodCalls` whose resolved signature
   * carries `mut self` AND whose receiver passed the place law. The lowerer
   * reads this to emit the borrowed-receiver form (no retain of the receiver,
   * `borrowRecv: true` on the call); a site whose receiver was refused is
   * absent, so a refused mut call lowers as nothing at all (checking failed).
   */
  readonly mutMethodCalls = new Set<CallExpr>();
  readonly builtinCalls = new Map<CallExpr, BuiltinCallInfo>();
  /**
   * The layout-constant calls (`sizeOf(T)`, `alignOf(T)`, `offsetOf(T, "f")`)
   * resolved to their compile-time i32 answers, keyed by the call node. The
   * constant machinery (the const initializer fold, the const-argument fold)
   * and the lowering all read this one map — the value is computed once, at
   * the call's check, and every reader sees the same number.
   */
  readonly constCalls = new Map<Expr, number>();
  /**
   * The packed-struct view creations (`Vertex.view(bytes, off)`) resolved to
   * their `View[S]` type, keyed by the call node. The lowering reads the
   * elem's packed layout (the field offsets, the packed byte size) through
   * it — the bounds check, the data-pointer word and the offset word all
   * derive from the one recorded answer.
   */
  readonly viewCreations = new Map<CallExpr, RhoType>();
  /**
   * The trap-entry raise sites: every call whose resolved callee is
   * entry-shaped (a `TrapKind` first parameter, three `i32` operand words,
   * a unit answer — the std trap unit's `raise` is the sanctioned entry).
   * The lowerer lowers such a call as the trap itself — the record fill
   * inline at the call, the call site as the record's site word — never as
   * a call to the entry function, whose body exists for the checking alone.
   */
  readonly trapRaises = new Set<CallExpr>();
  /**
   * Indexed reads `a[i]` resolved to their builtin element-read shape (the
   * same info a `a.get(i)` call would carry). Keyed by the IndexExpr node.
   */
  readonly indexSites = new Map<IndexExpr, BuiltinCallInfo>();
  /**
   * Slice creation sites `xs[start..end]`, mapped to the scope index of the
   * ORIGINAL owner binding (the `Array`/`Bytes` binding the view borrows, or
   * — for a re-slice/copy chain — the root the source slice itself borrows).
   * The outlives law's second half reads this where a slice value is bound:
   * an assignment to an outer deferred binding compares the target's scope
   * against the value's owner scope, and refuses E0222 when the view would
   * outlive the owner's scope.
   */
  readonly sliceOwnerScopes = new Map<SliceExpr, number>();
  /**
   * The ROOT OWNER bindings of each slice view expression — the
   * `Array`/`Bytes` binding a direct view was taken of, the struct binding a
   * field-path view roots at, inherited through every re-slice. A re-slice
   * of a view with several possible roots (an `if` value's united arms)
   * carries the whole set. The slice-return law reads this at `return`: a
   * returned view must root at one of the returning function's parameters
   * (E0222 names a local root).
   */
  readonly sliceRootOwners = new Map<SliceExpr, LocalVar[]>();
  /**
   * The owner facts of a slice-valued CALL result: the most restrictive of
   * the owner arguments' scopes (the caller-scope law: the returned view's
   * owner lives as long as that argument's scope back at the call site),
   * plus the ROOT OWNER bindings the view chain roots at — each owner
   * argument's own root, so a return site handing a call result onward
   * (`return row(xs, w, i)`) resolves the same parameter law one frame up.
   * Set by the call paths when the callee's return type is a slice; read by
   * the same resolver the slice expressions answer.
   */
  readonly sliceCallInfos = new Map<CallExpr, { scope: number; roots: LocalVar[] }>();
  /**
   * The pending scope-end un-move of a slice view's ROOT binding, keyed by
   * the binding's id: the scope index whose pop restores the binding (the
   * scope where the last view over it dies — moved shallower when a later
   * binding of the chain lands in an outer frame), plus the undo closure
   * sitting in that scope's `frozenUndo` frame. A direct view registers its
   * root at its creating scope (`checkSliceExpr`), a slice-valued call
   * registers its frozen owner argument the same way, and the assignment
   * site moves the hold shallower when the view chain binds into an outer
   * binding (`holdSliceMoveUntil`). When the scope pops, the closure clears
   * the move and drops the entry, so the root is usable again exactly when
   * no view over it remains.
   */
  readonly sliceMoveHolds = new Map<number, { scope: number; undo: () => void }>();
  /**
   * Depth of the observing-read guard: while positive, a use of a binding
   * that was moved into a slice view may pass `noteLocalUse` as a READ —
   * the view's root stays owned by its binding until scope end, so reading
   * the header (`len()`) or one element (`s[i]`, `s.get(i)`) observes the
   * region without extending the view or touching the reference. The guard
   * wraps exactly the read shapes (`checkMethodCallExpr` for the read
   * methods, `checkIndexExpr` for the index read) and never crosses a
   * closure body: with a capture recorder active the refused-law path still
   * fires, because the closure object may outlive the view's scope.
   */
  sliceOwnerReadDepth = 0;
  /**
   * Depth of the frozen-navigation guard: while positive, an expression that
   * names a field path under a live field-path slice view completes without
   * the whole-value-consumption refusal — the guard wraps exactly the
   * navigation walks (method receiver, index object, slice source, field
   * base, assignment place base) whose parent context has already decided
   * whether the use is an observing read or a refusal. See the field-path
   * slice laws at `checkSliceExpr`.
   */
  frozenNavDepth = 0;
  /**
   * Per-scope undo logs for the field-path freeze: each `pushScope` pushes a
   * fresh list, and every view registration made while checking that scope
   * records its restore closure here, so `popScope` ends the freeze exactly
   * where the view's own scope ends — the loop body's per-iteration view
   * (`for row in 0..h { let v = img.data[row..row + w]; }`) un-freezes the
   * path before the next iteration, which is what makes per-iteration views
   * legal while the binding's own move law stays permanent.
   */
  frozenUndo: Array<Array<() => void>> = [];
  /**
   * `break label` / `continue label` resolved to the labeled loop statement
   * they target, so the lowerer can place its flags and consumption checks
   * without re-resolving names.
   */
  readonly labelTargets = new Map<BreakStmt | ContinueStmt, WhileStmt | LoopExpr | ForStmt>();
  /**
   * A `loop` expression's break-value join record, keyed by the node (see
   * LoopBreakRecord). The lowerer reads `valued`/`joinType` to decide whether
   * the loop-result local exists and what type it rides.
   */
  readonly loopValueTypes = new Map<LoopExpr, LoopBreakRecord>();
  /**
   * A zip form's two element types, keyed by the ForStmt: the first is the
   * first sequence's element type (also recorded in `forVarTypes`), the
   * second the second sequence's.
   */
  readonly forZipTypes = new Map<ForStmt, [RhoType, RhoType]>();
  /**
   * The iterator-loop lowering record, keyed by the ForStmt (see
   * ForIteratorRecord): a plain `for` whose iterable's type implements the
   * iterator trait carries one row — the impl's mangled `next`, the yielded
   * `Item` type and the `Option[Item]` answer shape. The lowerer reads it to
   * dispatch the seventh for shape (`lowerForOverIterator`); the zip form
   * never takes an iterator (its sides refuse with the zip voice), so the
   * plain form records the only rows.
   */
  readonly forIterators = new Map<ForStmt, ForIteratorRecord>();
  /** Declared i32 index binding of a `for i, v in items` header. */
  readonly forIndexNames = new Map<ForStmt, string>();
  readonly tryInfos = new Map<TryExpr, TryInfo>();
  readonly genericCalls = new Map<CallExpr, string>();
  readonly closureSites = new Map<ClosureExpr, ClosureInfo>();
  // A fn value is keyed by the expression node that names it: a bare
  // non-generic function name (an IdentExpr) or a generic function named
  // with its type arguments (`id[i32]` — the bracketed postfix the checker
  // resolves as a typed fn reference, or the parser's TypedFnRefExpr when
  // the list cannot be an index).
  readonly fnValues = new Map<Expr, FnValueInfo>();
  readonly fnCalls = new Map<CallExpr, FnCallInfo>();
  readonly methodValues = new Map<FieldExpr, MethodValueInfo>();
  readonly variantCtorValues = new Map<PathExpr, VariantCtorValueInfo>();
  /**
   * The expression-position associated-const reads (`T.TAG` as a value, the
   * tag-dispatch law): the PathExpr nodes that resolved to a bound trait's
   * associated const, carrying the const's folded compile-time value and its
   * declared scalar type. The lowerer answers the node with the constant
   * instruction the value spells (no load, no projection remains), and the
   * match dispatch reads it to select the one arm a literal-scrutinee match
   * keeps.
   */
  readonly assocConstReads = new Map<PathExpr, { value: number | bigint; typeName: string }>();
  /**
   * The project's `From` conversion impls, keyed `typeName(F)\u0000typeName(E)`
   * and answered with the mangled `from` method the `?` operator calls when
   * its operand's error type differs from the enclosing function's, and the
   * `as` sites call when the pair is not the scalar cast table's.
   */
  readonly fromImpls = new Map<string, string>();
  /**
   * The project's `TryFrom` conversion impls, keyed
   * `typeName(T)\u0000typeName(S)` and answered with the mangled `tryFrom`
   * method the `as?` sites call, whose answer is the impl's own
   * `Result[T, E]`.
   */
  readonly tryFromImpls = new Map<string, string>();
  /**
   * The `as`/`as?` sites that resolved to a project conversion: the mangled
   * conversion function the lowerer calls with the operand as its one
   * argument (a `from` method for `as`, a `tryFrom` method answering the
   * impl's `Result[T, E]` for `as?`).
   */
  readonly castCalls = new Map<CastExpr, string>();
  /**
   * The `t[i]` reads that resolved to an `Index` impl's `get` method: the
   * synthesized method call (cloned receiver, the index as its argument) the
   * lowerer lowers exactly as the written spelling would lower — mut place
   * law, argument checks and capability checks all ran through it.
   */
  readonly userIndexCalls = new Map<IndexExpr, CallExpr>();
  /**
   * The bracket range spellings that resolved to an `Index` impl's `get`
   * overload — the Slice-position law's overload reading: `g[a..b]` (the
   * two-bound spelling on a type whose bracket answers a range value) and
   * the multi-axis list `g[a..b, c..d]`. Each entry is the synthesized
   * method call the lowerer lowers exactly as the written `get` call — the
   * single spelling's argument is the RangeExpr the bounds spell, the
   * list's is the `Array[Range]` value the components spell (the same
   * argument shape the method spelling's literal reaches the overload
   * through). Keyed by the SliceExpr / IndexExpr node the source wrote.
   */
  readonly userSliceIndexCalls = new Map<SliceExpr, CallExpr>();
  /**
   * The range walk's own functions (`Range__next`, the synthesized iterator
   * pull the record's range law provides): every lowering site that pulls
   * one emits the walk-entry invariant check first (both endpoints set, the
   * step not 0 and not i32's minimum — the invariant trap at the user's
   * spelling), keyed here so the check rides the fn identity, not a call
   * site.
   */
  readonly rangeWalkFns = new Set<string>();
  /**
   * The `t[i] = v` / `t[i] op= v` writes that resolved to an `Index` impl's
   * `set` method: the synthesized method call whose argument list is
   * `[index, value]` for the plain form and `[index, read op value]` for the
   * compound one (the read is the impl's own synthesized `get` call, so the
   * whole statement lowers as one call expression).
   */
  readonly userIndexAssignCalls = new Map<AssignStmt, CallExpr>();
  /**
   * The `impl Index` overload sets — the FURTHER `get`/`set` members an impl
   * declares beside the trait's required single-index pair, keyed by the
   * receiver type's `typeName` and the method name. Each member is a real
   * method registered in `functions` under its overload-mangled key (the
   * primary keeps `T__get`); a bracket list and the written method call
   * resolve over primary-plus-extras by the ordinary overload rules, and a
   * member answering `Result` or `Option` never registers (the impl-side
   * refusal names the trait, the overload and the trap law).
   */
  readonly indexOverloads = new Map<string, Map<string, FnSignature[]>>();
  /**
   * The project's `FromJson` conversion impls — user-written ones only,
   * keyed by the target type's `typeName` and answered with the mangled
   * `fromJson` method the `T.fromJson(v)` dispatch and the synthesized
   * parents call. A synthesized default never enters this map: it is found
   * through `ensureFromJsonDefault`, so a user impl declared anywhere wins
   * by registration order, the same law `From` and the Show printer follow.
   */
  readonly fromJsonImpls = new Map<string, string>();
  readonly boxedLocals = new Map<LetStmt, StructDef>();
  /**
   * Upcast sites: expressions whose value flows into a `dyn Trait` position
   * (explicitly via `expr as dyn Trait`, implicitly via assignment, argument
   * passing, returns, field/payload writes and branch tails). The lowerer
   * evaluates the expression into its concrete temp, then boxes it: one heap
   * object carrying the vtable base and the value as a strong reference.
   */
  readonly dynUpcasts = new Map<Expr, DynUpcastInfo>();
  /** Method calls whose receiver is a `dyn Trait` value: vtable dispatch. */
  readonly dynMethodCalls = new Map<CallExpr, DynMethodInfo>();
  readonly operatorCalls = new Map<Expr, string>();
  /** Builtin collection equality sites (see CheckResult.collectionEqs). */
  readonly collectionEqs = new Map<BinaryExpr, RhoType>();
  /** Builtin Bytes ordering sites (see CheckResult.collectionCmps). */
  readonly collectionCmps = new Map<BinaryExpr, RhoType>();
  /**
   * Print/interpolation sites that render a non-scalar value through the
   * Show trait: the printed expression (a `println(x)` argument, an `eprint`
   * argument, or one `${...}` piece) -> how its text is produced. A `fn` site
   * calls the mangled `show` method directly (a user impl, or the
   * compiler-provided default printer a site materializes); a `dyn` site
   * dispatches through the trait object's vtable (`dyn Show` is
   * object-safe). The lowerer turns the site into a call and hands the
   * resulting string to the exact path a printed string already takes.
   */
  readonly showCalls = new Map<Expr, ShowCallSite>();
  /**
   * The types whose Show impl is a compiler-provided default printer (see
   * `ensureShowDefault`), keyed by the type's `typeName` spelling. Editors
   * read it to offer `show` in dot-completion on types that have the
   * printer but no source impl; a type never printed anywhere is absent —
   * reachability is the truth the set mirrors.
   */
  readonly showDefaults = new Set<string>();
  /**
   * The types whose `Eq` impl is a compiler-provided structural walk (see
   * `ensureEqDefault`), keyed by the type's `typeName` spelling. The key
   * law reads it: the user-`impl Eq` wall (E0219) must not fire for a
   * synthesized walk — the table's field-walk hash and the synthesized
   * equality agree by construction, and the set is how the two synthesis
   * machines tell each other's impls from a user's.
   */
  readonly eqDefaults = new Set<string>();
  /**
   * The types whose `Cmp` impl is a compiler-provided structural walk (see
   * `ensureCmpDefault`), keyed by the type's `typeName` spelling — the
   * reachability truth editors read, as `showDefaults` is for printers.
   */
  readonly cmpDefaults = new Set<string>();
  /**
   * The types whose `Clone` impl is a compiler-provided deep copy (see
   * `ensureCloneDefault`), keyed by the type's `typeName` spelling — the
   * reachability truth editors read, as `eqDefaults`/`cmpDefaults` are for
   * the compare walks: a type never cloned anywhere is absent, and a user
   * `impl Clone` keeps its type out of the set.
   */
  readonly cloneDefaults = new Set<string>();
  /** The composite key walks (see `Checker.ensureKeyHelpers`), by boxed type name. */
  readonly keyHelpersMap = new Map<string, KeyHelperSet>();
  /** Fresh-local counter for the synthesized walk bodies (see `keyFresh`). */
  keyFreshCounter = 0;
  /**
   * The `show` function a `Result` main's Err diagnostic renders its payload
   * through, when the error type carries a Show impl (a user impl, or the
   * compiler-provided default `ensureShowDefault` materialized for exactly
   * this need). The lowerer's Result-main epilogue calls it so the failure
   * line renders the payload the way `print` renders the same value; unset
   * for scalar/string error types (they render without Show) and for enum
   * shapes no printer can serve (an unprintable member), which keep the
   * matched variant's name.
   */
  mainErrShow: string | undefined = undefined;
  /** Compound assignments lowered to an operator-trait call (see CheckResult). */
  readonly compoundAssignCalls = new Map<AssignStmt, string>();
  /**
   * String `+=` assignments: the compound spelling of a string concatenation
   * (`s += "x"`, `p.name += "x"`, `a[i] += "x"`), keyed by the checked
   * statement. The real-time proof reads this set to refuse the allocation
   * exactly as it refuses a binary `+` over strings.
   */
  readonly stringConcatAssigns = new Set<AssignStmt>();
  /**
   * Overload-set call sites: the CallExpr resolved to the mangled function
   * name of the winning member (the first member's mangled name is the set's
   * plain name, so only calls that picked a later member differ from the
   * written callee name).
   */
  readonly overloadCalls = new Map<CallExpr, string>();
  /**
   * Variadic call sites: the CallExpr against a variadic callee, with the
   * resolved target function (a concrete variadic fn's name, or the generic
   * instance's mangled name), the gathered element type, the fixed-prefix
   * count, and the argument index of a trailing spread. The lowerer reads it
   * FIRST at every call site: a variadic call lowers its fixed arguments
   * like a plain call's, then builds the rest parameter's `Array[elem]` from
   * the gathered tail (or passes the spread's borrowing view straight
   * through when the callee's refinement applies).
   */
  readonly variadicCalls = new Map<CallExpr, VariadicCallInfo>();
  /**
   * Default-argument fills, keyed by the CallExpr that omitted trailing
   * arguments: the cloned default EXPRESSIONS of the callee's trailing
   * parameters, in parameter order, one fresh clone per call site. The
   * checker checked each clone as the call's own arguments (expectation =
   * the parameter's resolved type), and the lowerer lowers them right after
   * the written arguments — the default evaluates AT the call site, in
   * argument order, with the same copy/move law a written argument carries.
   * No hidden thunk exists: a defaulted string literal allocates a fresh
   * object per omitting call, exactly like the written literal it stands
   * for. Overload members, trait requirements, externs and closures refuse
   * defaults, so only the plain / generic / method call shapes consult this.
   */
  readonly defaultArgs = new Map<CallExpr, Expr[]>();
  /**
   * Implicit lossless-widening sites (see CheckResult.widenings): the
   * expression node whose materialized value must convert from its raw type
   * to the wider slot or operand type the checker verified. The node's own
   * recorded type is ALREADY the target (the checker flips it when it
   * records), so every lowering path that reads `typeOf` sees the wider
   * width; the map itself only tells the lowerer to emit the one conversion
   * after the raw value evaluates.
   */
  readonly widenings = new Map<Expr, WideningInfo>();
  /** Scalar casts the widening law made redundant (see CheckResult). */
  readonly redundantCasts: RedundantCast[] = [];
  /** The builtin-Option/Result matches in the unwrapOr shape (see CheckResult). */
  readonly unwrapOrMatches: UnwrapOrMatch[] = [];
  /**
   * Top-level constants (`const NAME: T = LITERAL;`), keyed by the merged
   * name — the root file's plain name, an imported module's `module.NAME`.
   * A constant never reaches the wasm ABI: every use site inlines the
   * initializer expression, so the table only serves name resolution, the
   * type each site answers, and the LSP's hover/completions.
   */
  readonly consts = new Map<string, ConstDef>();
  /**
   * Use sites the checker resolved to a constant (keyed by the IdentExpr
   * node): the lowerer rewrites each site into a copy of the initializer's
   * literal, exactly as if the literal had been written there.
   */
  readonly constUses = new Map<IdentExpr, ConstDef>();

  /** Registered trait declarations. */
  traits = new Map<string, TraitDecl>();
  /**
   * The resolved direct supertrait names of each trait that declares any
   * (`trait Shape: Show`), with the written name's span for the pointed
   * diagnostics. Filled by `resolveSupertraits` after every trait registers,
   * so the supertrait may be declared later in the file.
   */
  readonly traitSupertraits = new Map<string, { name: string; span: Span }[]>();
  /**
   * The supertrait laws whose answer waits for every impl to register: a
   * concrete impl of `Shape` requires an impl of each transitive supertrait
   * for the same type (queued with the resolved target), and a generic
   * template `impl[T] Shape for Box[T]` requires the matching template of
   * each supertrait (queued with the base name). `checkPendingSupertraitImpls`
   * drains the queue after all collection — the impl order in the file never
   * turns a later `impl Show for Circle` into a false refusal.
   */
  readonly pendingSupertraitChecks: { traitName: string; target?: RhoType; base?: string; span: Span }[] = [];
  /**
   * The dyn-to-dyn upcast sites (`d as dyn Super` where `d: dyn Sub` and
   * Super is a transitive supertrait of Sub), keyed by the cast expression:
   * the compare-and-re-box chain the lowerer emits, one target per concrete
   * type the source trait knows as an impl receiver.
   */
  readonly dynReboxes = new Map<Expr, DynReboxInfo>();
  /** Method lookup: typeName -> methodName -> FnSignature (with mangled name). */
  methods = new Map<string, Map<string, FnSignature>>();
  /**
   * Trait impl registry: trait name -> concrete type name -> the impl's span.
   * A type parameter bound `T: Shape` is satisfied at an instantiation exactly
   * when the concrete argument appears here (or the argument's generic base has
   * a generic trait impl of the trait).
   */
  traitImpls = new Map<string, Map<string, Span>>();
  /**
   * Generic trait impl templates: base type name -> trait name -> the impl
   * blocks (`impl Shape for Box[T]`). The array holds one entry per Rhs
   * binding for the ten binary operator traits (coherence keys an impl by
   * trait, type head and right-hand type, so `impl[T] Mul[f64] for A[T]` and
   * `impl[T] Mul for A[T]` are two entries of one trait) and exactly one
   * entry for every other trait. The impl is materialized per instantiation
   * like a generic inherent impl method.
   */
  genericTraitImpls = new Map<string, Map<string, ImplDecl[]>>();
  /**
   * The binary operator traits' right-hand bindings, the operator
   * resolution's registry: trait name -> implementing type name -> one entry
   * per impl, in registration order. A concrete impl's entry carries the
   * resolved `Rhs` type and the mangled key its method registered under (the
   * explicit bindings suffix the key, so two impls of one trait for one type
   * never collide); a generic template's entry carries the written binding
   * and the impl block, and the operator site resolves the binding per
   * instance. `a op b` reads the table to answer the pair (left, right): an
   * exact `Rhs` match beats the un-named `Self` binding.
   */
  operatorRhsEntries = new Map<string, Map<string, OperatorRhsEntry[]>>();
  /**
   * Extension blocks over a GENERIC type's parameter form, keyed by the
   * target's base name (`ext[T] List[T]` under `List`). The ext's parameters
   * are all free positions (the header law refuses a parameterized
   * instance), so every instantiation of the base matches and the methods
   * materialize per instance like a generic inherent impl's.
   */
  extImpls = new Map<string, ExtDecl[]>();
  /**
   * Methods with type parameters of their own on a CONCRETE type's surface
   * (an inherent `impl Circle { fn map[V](...) }` or the same shape in an
   * ext block over a concrete target), keyed by the type's name then the
   * method name. The concrete methods table stays the eager surface; these
   * materialize per call site under the receiver- and call-derived
   * bindings, exactly a generic impl's own-parameter methods do.
   */
  concreteGenericMethods = new Map<string, Map<string, FnDecl>>();
  /**
   * Trait impl methods with type parameters of their own on a CONCRETE
   * type's surface (`impl Builder for Widget { fn make[T](self, seed: T) ->
   * T }`), keyed by the target type's name then the method name, each entry
   * carrying the trait the method serves. The requirement's own parameters
   * are the signature variables the impl method serves — the eager methods
   * table stays for concrete signatures — so these materialize per call
   * site under the receiver- and call-derived bindings (the instance key
   * carries the own bindings' spellings), exactly the inherent own-
   * parameter methods do. The materialized signature carries the trait's
   * name, so a call through a bound reads the static-dispatch law
   * unchanged.
   */
  traitGenericMethods = new Map<string, Map<string, { decl: FnDecl; traitName: string }>>();
  /**
   * The receiverless members a concrete trait impl registers (`impl Numeric
   * for i32 { fn zero() -> i32 }`), keyed by the target type's name then the
   * member name, each entry carrying the trait and the member's mangled key.
   * The table is deliberately NOT the methods table: instance dispatch and
   * method values never see a receiverless member (there is no receiver to
   * dispatch on), and the call through a bounded type parameter resolves
   * here — the mangled member is a plain zero-parameter function, so the
   * monomorphized call lowers as a direct call with no receiver argument.
   * The name-keyed isolation also keeps method values and dyn vtables from
   * reaching a member that has neither.
   */
  receiverlessMembers = new Map<string, Map<string, { decl: FnDecl; traitName: string; mangled: string }>>();
  /**
   * The ext methods already added to a type, keyed by the target's base
   * name then the method name: the uniqueness law's registry (an ext
   * method that names a method the type's own impls declare refuses, and a
   * second ext block adding the same name refuses as the equally-specific
   * ambiguity it is).
   */
  extMethodOwners = new Map<string, Map<string, { declSpan: Span; module: string }>>();
  /**
   * The module each user trait was declared in (`moduleOfName` of its merged
   * name). The impl-ownership law's orphan rule reads it: a trait impl is
   * written in the trait's module or the type's. The compiler-provided
   * traits (the operator set, Show, Drop, Clone, the conversion pair) never
   * enter this table, so their impls sit outside the orphan rule.
   */
  userTraitModules = new Map<string, string>();
  /**
   * Associated TYPE bindings of concrete trait impls, resolved once at the
   * impl's collection: trait name -> target type name -> member name -> the
   * bound type. A projection (`T.Item`, `Self.Item`) reads the table for the
   * head's concrete type; a generic impl template's bindings materialize per
   * instantiation and cache here under the instance's own key.
   */
  assocTypeBindings = new Map<string, Map<string, Map<string, RhoType>>>();
  /**
   * Associated CONST bindings of concrete trait impls: trait name -> target
   * type name -> member name -> the binding's declared type, its initializer
   * and (once first read) the folded compile-time scalar value. The value
   * folds lazily at the first projection so a constant-expression
   * initializer sees the full top-level constant registry (impls collect
   * before `collectConsts` runs).
   */
  assocConstBindings = new Map<
    string,
    Map<string, Map<string, { type: RhoType; init: Expr; value?: ConstScalarValue }>>
  >();
  /**
   * The trait whose requirement signatures are being resolved: per-impl
   * completeness and per-instance materialization set it so a bare
   * associated name (`Item`) and the `Self.Item` spelling inside the trait's
   * own signatures resolve through this trait's members and the impl's
   * bindings. Undefined everywhere else.
   */
  assocTraitContext: string | undefined = undefined;
  /**
   * The trait bounds of the generic declaration whose signatures or body are
   * being resolved: a projection `T.Item` reads the traits bounding `T` from
   * here. Set wherever `typeBindings` takes an instantiation's bindings
   * (instance bodies, struct/enum field fills, method materializations);
   * undefined outside them.
   */
  activeBounds: TypeParamBound[] | undefined = undefined;
  /**
   * The associated-member uses recorded so far (the editor queries' answer
   * table; see `AssocUse`), keyed for the per-instantiation dedupe.
   */
  assocUses: import("./records.js").AssocUse[] = [];
  assocUseSeen = new Set<string>();
  /** Current `Self` type when resolving inside an `impl` block. */
  currentSelfType: RhoType | undefined;

  // ------------------------------------------------------------------
  // Function overloads (intra-module free functions; see collectFnSignatures)
  // ------------------------------------------------------------------

  /**
   * Overload sets, keyed by the set's registered name (`f`, or `mod.f` for a
   * set declared inside an imported file). The FIRST declared member keeps the
   * plain name in `functions`/`fnDecls`; every later member is registered
   * under a `$`-mangled name derived from its parameter types, so lowering
   * sees one distinct callee per member. A set never mixes with a generic fn
   * or an extern: both shapes are rejected at collection with their own
   * diagnostic.
   */
  overloadSets = new Map<string, OverloadSet>();

  /**
   * The export surface's privacy table: every user-declared struct/enum of
   * the merged module (root and imported files, concrete and generic
   * templates alike), keyed by the declaration's merged name, recording
   * whether it was declared `pub`. The export-closure walk reads it — a type
   * an exported signature reaches must be pub so the host ABI can name and
   * shape it (E0304) — and monomorphized instances resolve through
   * `genericBase` back to the template's entry.
   */
  readonly typeDecls = new Map<string, { isPub: boolean; kind: "struct" | "enum" | "extern type" }>();

  /**
   * The compiled module's export mode: `"explicit"` when at least one root
   * item carries `#[export]` (only annotated items cross), `"default"`
   * otherwise (the root file's `pub fn`s, the pre-existing law). Collected
   * before the signatures register.
   */
  exportMode: "explicit" | "default" = "default";

  /**
   * The enum defs a BOUNDARY signature names, collected at registration
   * (export fns, externs, link doors, and `#[export]`-annotated types'
   * field shapes): the def names, both the registered spelling and the
   * bare suffix. An enum named here keeps the BOXED layout — the boundary
   * wire spells heap composites (spec/abi.md's composite law, "A struct,
   * enum, Option or Result crosses as ONE i32"), so the guarded inline
   * lever's qualification excludes it — the finalize sweep's forceBoxed
   * predicate reads this set. Without the carve-out every boundary-facing
   * user enum went inline and the boundary refused its own signature
   * (E0222), stranding the component face's variant rendering, the extern
   * composite parameters and the abi-conformance surface.
   */
  readonly boundaryEnumNames = new Set<string>();

  /**
   * True once any `extern` declaration of the merged module carries the
   * `optional` mark. The `externBound` builtin's check reads it: a probe of
   * boundness in a module that declares no optional extern is a refusal —
   * the answer would be a constant false and the program would carry a
   * runtime lookup for a group it never declared.
   */
  optionalExternsDeclared = false;

  // ------------------------------------------------------------------
  // Generic declarations (monomorphized on use; see instantiateUserType)
  // ------------------------------------------------------------------

  /** User-generic struct/enum/fn templates, keyed by their bare declared name. */
  genericStructs = new Map<string, StructDecl>();
  genericEnums = new Map<string, EnumDecl>();
  genericFns = new Map<string, FnDecl>();
  /**
   * Inherent impls of generic types, keyed by the type's bare name. The
   * impl-ownership law lets an inherent impl fix some of the type's
   * parameters (`impl List[T]` beside `impl List[i32]`), so each entry
   * carries the argument pattern its header spells: an argument either
   * leaves one of the type's parameters free (`freeParam[i]` = that
   * parameter's index) or fixes a concrete type (`fixed[i]`). A call
   * resolves to the most specific matching entry; two equally specific ones
   * refuse at the collection (identical patterns) or at the call (the
   * incomparable shapes), naming both.
   */
  genericImpls = new Map<string, GenericImplEntry[]>();
  /**
   * The resolved most-specific-first match lists of `genericImpls`, keyed by
   * the base name and the canonical argument spellings (`typeName` per type
   * position, `constArgText` per const position — the same canonical key the
   * instantiation interned the instance under, so equal keys imply the
   * `typesEqual` answers too). The impl tables freeze after collection,
   * before any body check, so one filter+sort per distinct (base, arguments)
   * serves every call site and instance materialization that reads it;
   * entries die with the checker like every other cache here.
   */
  genericImplMatchCache = new Map<string, GenericImplEntry[]>();
  /**
   * The resolved generic-method templates of `findMethodTemplate`, keyed by
   * the instance's canonical name (the interned instantiation key) and the
   * method name; `null` records a template-less answer. The template is a
   * pure function of the frozen impl/ext tables and the interned instance,
   * so one resolution per (instance, method) serves every call site; an
   * answer that emitted a diagnostic (the equally-specific ambiguity) is
   * never stored, so every call site still re-runs and re-reports it.
   * Entries die with the checker.
   */
  methodTemplateCache = new Map<string, MethodTemplate | null>();
  /**
   * The mangled-key ownership bookkeeping behind `claimFnKey`. The method
   * mangle `${type}__${method}` concatenates two identifiers, and rho's
   * naming laws are lints (W0002), never refusals — an identifier may spell
   * `__`, so two legal (type, method) pairs can spell one key (`A.f__g` and
   * `A__f.g` both spell `A__f__g`), and a generic method's own-parameter
   * tail joins the same way (`A.f[i32]` and a plain `A.f__i32` both spell
   * `A__f__i32`). The maps give every DISTINCT method identity its own key:
   * the natural spelling when no other identity holds it, a `$N`-suffixed
   * mint when a foreign identity got there first (`$` cannot appear in an
   * identifier or a type spelling, so a mint can never collide with a
   * natural key or an overload suffix — those suffix type spellings, never
   * a bare integer). Same-name members of ONE type keep the shared key the
   * adoption carves ride (the iterator `next` carve, the Index overload
   * join, the synthesized Show/Clone adoption): their identity is the same
   * (type, name) pair, so `claimFnKey` answers the held natural key and the
   * existing one-name guard reads exactly as before. Entries die with the
   * checker.
   */
  fnKeyOwners = new Map<string, string>();
  /** Each method identity's held key: the claim is stable for the compile. */
  fnKeyClaims = new Map<string, string>();
  /**
   * The key a method identity registers under: the natural `${owner}__${name}`
   * spelling when no foreign identity holds it, a `$N` mint when one does.
   * The identity is the caller's method tuple spelled with `\u0000`
   * separators (never confusable with a key spelling); the answer is stable
   * per identity for the whole compile, so a re-materialization claims the
   * same key its first registration took and the cache probes stay exact.
   */
  claimFnKey(identity: string, natural: string): string {
    const held = this.fnKeyClaims.get(identity);
    if (held !== undefined) return held;
    const owner = this.fnKeyOwners.get(natural);
    if (owner === undefined) {
      this.fnKeyOwners.set(natural, identity);
      this.fnKeyClaims.set(identity, natural);
      return natural;
    }
    let n = 2;
    let minted = `${natural}$${n}`;
    while (this.fnKeyOwners.has(minted)) {
      n += 1;
      minted = `${natural}$${n}`;
    }
    this.fnKeyOwners.set(minted, identity);
    this.fnKeyClaims.set(identity, minted);
    return minted;
  }
  /**
   * Type-parameter bindings of the generic body currently being resolved
   * (`T` -> concrete type). Undefined outside generic instantiation contexts.
   */
  typeBindings: Map<string, RhoType> | undefined = undefined;
  /**
   * Const-parameter bindings of the generic body currently being resolved
   * (`N` -> the folded constant): the same save/restore dance
   * `typeBindings` runs, fed by the call site's explicit const arguments
   * and by an instance's recorded const arguments at method
   * materialization. Undefined outside generic instantiation contexts.
   */
  constBindings: Map<string, ConstArgValue> | undefined = undefined;
  /** Monomorphized function bodies waiting to be checked after top-level ones. */
  pendingInstances: PendingFnInstance[] = [];
  /**
   * Nesting count of `processPendingInstances` calls. A body checked during
   * the drain can trigger a nested drain (a generic slice-returning callee
   * whose owner set the call-site law reads before its own body is reached);
   * only the outermost drain clears the queue, so a nested drain never drops
   * entries the suspended outer drain has not visited yet.
   */
  pendingDrainDepth = 0;
  /** Nested generic-instantiation depth (types and instance bodies alike). */
  instanceDepth = 0;
  /**
   * Trait bounds that apply to the parameters of the instance body currently
   * being checked: parameter name -> the type parameter it declares plus the
   * traits bounding it. Params whose declared type is a bare type parameter of
   * a bounded generic (`s: T` under `T: Shape`) are what a method call on the
   * parameter must be provided by. Undefined outside instance bodies.
   */
  instanceParamBounds: Map<string, { typeParam: string; traits: string[] }> | undefined = undefined;
  /**
   * The same bounds keyed by local binding id, filled when an instance body
   * declares its parameters; method-call checking reads it by receiver binding.
   */
  bareParamBoundsById = new Map<number, { typeParam: string; traits: string[] }>();

  /**
   * The overload sets as plain signature lists: set name -> every member's
   * signature, in declaration order. `checkModule` copies this into
   * `CheckResult.overloads` for the editor queries.
   */
  overloadSignatures(): Map<string, readonly FnSignature[]> {
    const out = new Map<string, readonly FnSignature[]>();
    for (const [name, set] of this.overloadSets) {
      out.set(name, set.members.map((member) => member.sig));
    }
    return out;
  }

  /** Names a type parameter may not take: primitives and built-in generics. */
  static readonly RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set([
    "i32", "i64", "f32", "f64", "bool", "byte", "u32", "u64", "u16", "i8", "i16", "char", "string", "unit",
    "Bytes", "Array", "Map", "Set", "Weak", "Option", "Result", "Self", "Range",
  ]);

  /** The limit after which recursive generic instantiation is reported as runaway. */
  static readonly MAX_INSTANTIATION_DEPTH = 64;
  /**
   * Runaway guard companion: a recursion that doubles (or worse) its type
   * arguments grows the mangled name exponentially, so a name beyond this
   * length is reported as runaway long before the depth limit is reached.
   */
  static readonly MAX_MANGLED_NAME_LENGTH = 4096;

  /** Unqualified variant name -> list of enums containing it. */
  variantIndex = new Map<string, { def: EnumDef; variantIndex: number }[]>();

  /**
   * The module whose function body is currently being checked ("" = root).
   * Derived from the (possibly module-mangled) function name, so it is also
   * correct inside monomorphized instances and impl methods.
   */
  currentModule = "";

  fnCtx: FnContext | undefined;
  scope: Map<string, LocalVar>[] = [new Map()];
  /** Source of binding ids handed out by `declareLocal`. */
  nextBindingId = 1;
  /** Capture recorders of the closure bodies currently being checked, innermost last. */
  captureRecorders: CaptureRecorder[] = [];
  /**
   * The closure expression whose body is currently being checked (undefined
   * outside closure bodies). Capture moves attribute to it (`LocalVar.movedBy`)
   * so a replay of the same body — the method sugar's second receiver check —
   * recognizes its own moves and stays silent and record-preserving.
   */
  closureBodyChecking: ClosureExpr | undefined;
  /**
   * Scope index of the outermost per-iteration scope of each enclosing loop
   * body. A binding declared at a smaller scope index outlives the loop's
   * iterations, so moving it into a closure inside the loop is rejected (a
   * second iteration would find the variable already moved out).
   */
  loopScopes: number[] = [];
  /**
   * Binding ids definitely assigned on the current control-flow path — the
   * definite-assignment state for deferred bindings (`let x: T;`). Branches
   * snapshot and join it (see checkBlock / checkIfExpr / checkMatchExpr /
   * checkWhileStmt / checkForStmt); a loop body's assignments never survive
   * past the loop, and a diverging branch contributes vacuous truth to a
   * join. Function and closure bodies start from a fresh set.
   */
  assignedFlow = new Set<number>();
  /**
   * The flow states worth answering for later: every deferred binding's
   * declaration, initializing-assignment target and read records its state
   * here as it is decided, so editor queries (`CheckResult.flow`) can state
   * the exact assigned-state at a position without re-running the flow or
   * seeing the interior set.
   */
  readonly flow = new AssignmentFlow();
  /** Set once a diagnostic was dropped because the list hit MAX_DIAGNOSTICS; read by checkModule to append the truncation note. */
  truncated = false;
  /**
   * The build's SIMD feature gate (the `features` list's law, default on):
   * when false, every SIMD builtin call — the V128 arithmetic methods, the
   * splats and the window loads/stores — is rejected with E0318 at its call
   * site, so a profile that turns the surface off cannot be defeated by
   * program code. A pure check-time gate: no emit-time rewrite exists to
   * strip v128 ops.
   */
  readonly simdDisabled: boolean;

  /**
   * The build's enabled feature set (the `[build].features` list spelled
   * exactly; absent = the default surface). The
   * E0318 capability gate reads it: a stated `#[requires(...)]` contract
   * whose tier the set lacks refuses at every use. Only the wasm tiers are
   * features — the host groups are imports the host binds, never build
   * gates.
   */
  readonly features: readonly string[] | undefined;

  /**
   * The build's `[host] wasi` setting (EmitOptions.host.wasi, the manifest's
   * `[host]` table; absent = `full`). The E0320 host-surface gate reads it:
   * a need whose WASI seam tier the setting withholds — a `print` under
   * `none`, an fs-tier extern declaration under `streams`, a
   * status-returning `main`'s `proc_exit` under `none` — refuses at its
   * site, naming the setting, so the emitted module's import section never
   * carries a preview1 function the build's host surface does not offer.
   */
  readonly hostWasi: WasiSetting;

  /**
   * Whether the build is a LIBRARY build (`EmitOptions.library`): a library
   * has no `_start` wrapper, so a status-returning `main` in its source is
   * inert — no `proc_exit` import rides on it, and the host-surface gate
   * must not refuse one. Program builds (the default) carry the wrapper.
   */
  readonly libraryBuild: boolean;

  /**
   * The build's `[abi] canonical = "flat"` policy: the boundary's flat wire
   * is the module's composite wire, and the INLINE GROUPS — a value struct,
   * or an inline enum — whose whole representation is the flat expansion
   * cross the export and extern boundaries on it. The default ("off") keeps
   * the pointer wire the only wire, and a group-carrying signature refuses
   * with the wording naming the flat option.
   */
  readonly canonicalFlat: boolean;

  /**
   * The build's constant overrides (`EmitOptions.define` — the CLI's
   * `--set`, the manifest's `[build.define]`, a bundler plugin's `define`),
   * keyed by the constant's merged name, valued by the raw override text.
   * The const collection consults it: a key naming a declared constant
   * replaces that constant's initializer with the parsed literal (a
   * mismatch is E0211, naming both), and a key naming nothing declared is
   * the W0005 warning after the collection. Absent: every constant keeps
   * its source initializer.
   */
  readonly define: Readonly<Record<string, string>> | undefined;

  /**
   * The comptime family's queue, filled while the constants collect and
   * drained after every function body has checked (`runComptimeEvals`, the
   * comptime fragment): one entry per `const NAME: T = comptime f(args);`.
   * The def carries the `comptime` mark; the queue carries the pieces the
   * evaluation reads at drain time — the def's merged name (the consts
   * registry key), the wrapped call (its check recorded the argument and
   * callee types), and the declared constant type the result adapts to.
   */
  readonly comptimeQueue: { name: string; call: CallExpr; type: RhoType }[] = [];

  /**
   * The build's comptime budgets (`EmitOptions.comptime` — the manifest's
   * `[build.comptime]`): the step and call-depth ceilings one compile-time
   * evaluation may spend. Absent: the defaults the comptime fragment states.
   */
  readonly comptimeBudgets: { maxSteps?: number; maxDepth?: number } | undefined;

  /**
   * The `#[cfg]`-dropped names the project driver (or the single-file path)
   * removed before checking, keyed by the merged name a use would spell
   * (`fast`, `simd.f32x4Splat` through a dropped import, `Type.method` for a
   * dropped method) -> the variant spelling that names the drop
   * (`cfg(simd)`, `cfg(not(threads))`, `#![requires(threads)]` for a
   * module-level contract the build refused). A use of one of these names is
   * the ordinary undefined-name error with the variant named — the definition
   * exists in the source, this build just does not select it.
   */
  readonly cfgDropped: ReadonlyMap<string, string> | undefined;

  /**
   * The mint alias classes the project driver attested: a minted module
   * internal name (`bytesio$2`) -> the first registration of the stem
   * (`bytesio`), recorded only when the two entries' bytes are equal — one
   * module resolved through two install roots, its functions registered
   * twice under the two mint names. The method-call sugar's fallback
   * searches the merged table by name suffix, so it consults the classes to
   * collapse alias-equal candidates into one; without them a build whose
   * graph reaches one package twice would refuse a call the qualified
   * spelling resolves unambiguously. Undefined outside a project compile:
   * the search runs as before.
   */
  readonly mintAliases: ReadonlyMap<string, string> | undefined;

  /**
   * The forgotten-import hint table (see `unitImportHints` in project.ts): a
   * qualified reference's first segment -> the import spelling that binds it.
   * `notAnEnumName` consults it when a `Name.member` path resolves to
   * nothing, so a forgotten `import "std/text";` produces the pointed
   * "unknown name 'text' — std/text exists but is not imported" instead of
   * the blind "unknown enum 'text'". Undefined when the host enumerated no
   * units: a typo keeps the plain wording, and never earns a false hint.
   */
  readonly moduleHints: ReadonlyMap<string, string> | undefined;

  /**
   * The composite-source ranges (start, end offsets) of the files the
   * loader loaded from the compiler's reserved intrinsic module — core.raw,
   * the module the reserved `core/raw` import binds (and core.builtins'
   * eager import of the same module). The raw vocabulary's law
   * (RAW_PRIMITIVES) consults this: a bare snake_case primitive resolves
   * only at a site inside one of these ranges — keyed on the load's own
   * intrinsic mark, never on a path, a route or a file name; everywhere
   * else the name is refused (E0225), naming the user-surface twin or the
   * `core/raw` import. Undefined or empty: the compile carries no
   * intrinsic module (a single user file that imports nothing), and no
   * primitive resolves. The ranges ride composite coordinates, the same
   * space call spans live in.
   */
  readonly rawRanges: readonly { start: number; end: number }[] | undefined;

  /**
   * The open-expectation carrier: the frame of the call currently checking
   * its arguments, recording the diagnostics list position and the error
   * count at the call's entry. A light closure argument reads the frame to
   * learn whether the call carrying it is in an error state (an error was
   * emitted inside the frame before the closure's site): its parameter sites
   * then register as open expectations keyed to that primary error instead
   * of firing the closure wall (E0229) — the user fixes the real problem and the
   * closure infers on the retry, so the wall there would be noise on top of
   * the real diagnostic. One diagnostic per root cause, the established law.
   * A call with no error in its frame keeps the pointed wall exactly as
   * before: that is the honest no-witness law, untouched.
   */
  callFrame: { diagBase: number; errBase: number; wallBase: number } | undefined = undefined;

  /**
   * The open expectations themselves: the light-closure sites whose parameter
   * types could not be derived because the call carrying them was already
   * refused, each keyed to the index of the primary diagnostic that covers
   * the root cause. The sites answer to that diagnostic — the E0229 wall
   * stays suppressed for the whole life of the report, because fixing the
   * primary is what re-opens the closure's derivation on the retry. The
   * register-anyway-then-let-sites-answer shape (the `collectConsts`
   * precedent): the closure still checks (its error type poisons the refused
   * call the same way), only the redundant wall is withheld.
   */
  openExpectations: { closureSpan: Span; rootCause: number }[] = [];

  /**
   * The dropped pattern bindings of the construct being checked, when the
   * construct failed earlier and its patterns therefore resolved to nothing:
   * a match whose scrutinee errored (arms checked loosely), an arm pattern
   * that resolved to a wildcard despite binding names, an `if let` whose
   * scrutinee errored, and a destructuring `let` whose bindings were never
   * declared because the initializer failed (or was not a tuple). The set
   * holds the names those patterns bind and the reason the bindings died.
   * `checkIdentExpr` consults it for the READ side and the assignment-target
   * walk (`placeMutabilityError`) for the WRITE side: an undefined variable
   * one of those patterns WOULD have bound is derivative of the earlier
   * error — its message names the cause and the diagnostic is marked
   * `downstream` — while any other undefined variable keeps the plain
   * message. Saved and restored around each body, like a scope frame; a
   * block is a frame too, so a failed destructuring `let` speaks only for
   * the rest of its own block (the scope its bindings would have lived in).
   */
  loosePatternBindings: { names: Set<string>; reason: string; binding: string; span?: Span } | undefined =
    undefined;

  /** Errors emitted so far — the frame's delta is the "already refused" test. */
  errorCount = 0;

  /**
   * How many of those errors are the honest closure wall itself. A wall is a
   * closure's own answer on a healthy call, never a refusal of the call
   * carrying it — without this split, the first closure's wall in
   * `both(fn(x) => x, fn(y) => y)` would cover its sibling and the pinned
   * "each closure's wall fires once" law would lose a wall. Only a non-wall
   * error (the callee resolution's refusal) covers.
   */
  closureWallCount = 0;

  /** Which emitted diagnostics are closure walls, for the root-cause keying. */
  closureWallDiagnostics = new Set<number>();

  constructor(opts?: {
    simdDisabled?: boolean;
    moduleHints?: ReadonlyMap<string, string>;
    rawRanges?: readonly { start: number; end: number }[];
    features?: readonly string[];
    cfgDropped?: ReadonlyMap<string, string>;
    mintAliases?: ReadonlyMap<string, string>;
    define?: Readonly<Record<string, string>>;
    hostWasi?: WasiSetting;
    libraryBuild?: boolean;
    /** The comptime budgets (`EmitOptions.comptime`); absent: the defaults. */
    comptime?: { maxSteps?: number; maxDepth?: number };
    /** The library build's `[lib.instantiate]` keys (see the seeding). */
    libInstantiate?: readonly string[];
    /** The link dependencies' generic items, by surface module internal name. */
    linkDepGenericItems?: ReadonlyMap<string, readonly string[]>;
    /** The project's modules in dependency order (each after its imports; root last). */
    implCollectionOrder?: readonly string[];
    /** The build's `[abi] canonical = "flat"` policy: the flat boundary wire carries the inline groups. */
    canonicalFlat?: boolean;
  }) {
    this.simdDisabled = opts?.simdDisabled === true;
    this.moduleHints = opts?.moduleHints;
    this.rawRanges = opts?.rawRanges;
    this.features = opts?.features;
    this.cfgDropped = opts?.cfgDropped;
    this.mintAliases = opts?.mintAliases;
    this.define = opts?.define;
    this.comptimeBudgets = opts?.comptime;
    this.hostWasi = opts?.hostWasi ?? DEFAULT_WASI_SETTING;
    this.libraryBuild = opts?.libraryBuild === true;
    this.libInstantiateKeys = opts?.libInstantiate;
    this.linkDepGenericItems = opts?.linkDepGenericItems;
    this.implCollectionOrder = opts?.implCollectionOrder;
    this.canonicalFlat = opts?.canonicalFlat === true;
  }

  /** The link dependencies' generic items, by surface module internal name. */
  linkDepGenericItems: ReadonlyMap<string, readonly string[]> | undefined;

  /** The project's modules in dependency order (each after its imports; root last). */
  implCollectionOrder: readonly string[] | undefined;

  /** The library build's `[lib.instantiate]` keys, when the build named any. */
  libInstantiateKeys: readonly string[] | undefined;

  /**
   * Whether a call site sits inside the compiler's reserved intrinsic
   * module — core.raw, the module the reserved `core/raw` import binds —
   * the only place the bare implementation vocabulary resolves
   * (RAW_PRIMITIVES). The ranges are few (one per carried file) and
   * queried once per builtin call, so a linear walk over them is cheap;
   * the ranges key on the load's intrinsic mark, never on a path, a route
   * or a file name.
   */
  isIntrinsicSite(span: Span): boolean {
    const ranges = this.rawRanges;
    if (ranges === undefined) return false;
    for (const r of ranges) {
      if (span.start >= r.start && span.start < r.end) return true;
    }
    return false;
  }

  error(
    message: string,
    span: Span,
    code = "E0208",
    extra?: DiagnosticExtra,
  ): Diagnostic | undefined {
    // Counted before the limit guard: a refusal the list had to drop still
    // refused the call, and the open-expectation frames read this counter.
    this.errorCount++;
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) {
      this.truncated = true;
      return undefined;
    }
    const diag = makeError(message, span, code);
    if (extra?.suggestion !== undefined) diag.suggestion = extra.suggestion;
    if (extra?.help !== undefined) diag.help = extra.help;
    if (extra?.data !== undefined) diag.data = extra.data;
    if (extra?.notes !== undefined) diag.notes = extra.notes;
    this.diagnostics.push(diag);
    return diag;
  }

  /**
   * The stack seam's spelled refusal (checker/statements.ts's checkFnBody
   * catch): the parser guard's own message and E0100 code, reported at
   * most once per compile — the parse may already have refused a deep
   * chain with this exact diagnostic, and the catch must never turn one
   * refusal into two.
   */
  reportNestingDepthOverflow(span: Span): void {
    if (this.diagnostics.some((d) => d.message === NESTING_DEPTH_MESSAGE)) return;
    this.error(NESTING_DEPTH_MESSAGE, span, "E0100");
  }

  /**
   * Attach one secondary label to a diagnostic this checker raised (the
   * annotation a mismatch came from, the pattern whose dropped bindings a
   * use reads through). A diagnostic the cap dropped has nothing to label —
   * the note dies with it, exactly like the message did.
   */
  noteOn(diag: Diagnostic | undefined, span: Span, message: string): void {
    if (diag === undefined) return;
    (diag.notes ??= []).push({ start: span.start, end: span.end, message });
  }

  warning(
    message: string,
    span: Span,
    code = "W0001",
    extra?: DiagnosticExtra,
  ): void {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) {
      this.truncated = true;
      return;
    }
    const diag = makeWarning(message, span, code);
    if (extra?.suggestion !== undefined) diag.suggestion = extra.suggestion;
    if (extra?.help !== undefined) diag.help = extra.help;
    if (extra?.data !== undefined) diag.data = extra.data;
    if (extra?.notes !== undefined) diag.notes = extra.notes;
    this.diagnostics.push(diag);
  }

  /**
   * The simd-off build gate, shared by every SIMD surface entry (the V128
   * arithmetic methods, the splats, and the window loads/stores over
   * Array/Bytes): when the build disabled the surface, the call is rejected
   * here with the pointed E0318 diagnostic and the receiver's arguments are
   * still checked so the report keeps flowing. `note` names the site's own
   * shape where the bare method name alone under-describes it — the bitcast
   * bridges pass the direction (which family, which way), so the refusal
   * names the op and the family together. Returns true when the gate fired;
   * the caller then stops resolving the method.
   */
  simdGateFired(methodName: string, expr: CallExpr, note?: string): boolean {
    if (!this.simdDisabled) return false;
    const shape = note !== undefined ? ` (the ${note}; the 'simd' feature is off)` : " (the 'simd' feature is off)";
    this.error(
      `SIMD method '${methodName}' is disabled by this build${shape} — a build whose [build] 'features' list omits 'simd' rejects every SIMD builtin call; drop the call, or add 'simd' to the build's features`,
      expr.span,
      "E0318",
      {
        help: "the [build].features list lives in rho.toml ([build] features = [\"simd\"]), a profile's features key, or the host's EmitOptions",
      },
    );
    for (const a of expr.args) this.checkExpr(a, undefined);
    return true;
  }

  /**
   * The simd-off gate for the raw surface's own type spelling: the `V128`
   * name in a type position (a local, a parameter, a return, a fn type,
   * a type argument). Every VALUE the type could take is a gated builtin
   * call, so on an off build an accepted annotation is dead weight at best —
   * and a reachable v128 local slips a v128 slot into the emitted module,
   * whose `rho_abi` section then records the `simd` tier the build asked to
   * omit. The gate refuses the spelling with the same E0318 voice the calls
   * use, so a `features = []` build cannot produce a module that needs the
   * tier through a type annotation alone. Returns true when the gate fired;
   * the caller stops resolving the annotation.
   */
  v128TypeGateFired(span: Span): boolean {
    if (!this.simdDisabled) return false;
    this.error(
      `the SIMD vector type 'V128' is disabled by this build (the 'simd' feature is off) — a build whose [build] 'features' list omits 'simd' rejects every use of the raw SIMD surface, its type spelling included; drop the annotation, or add 'simd' to the build's features`,
      span,
      "E0318",
      {
        help: "the [build].features list lives in rho.toml ([build] features = [\"simd\"]), a profile's features key, or the host's EmitOptions",
      },
    );
    return true;
  }

  /** Name spans the naming lint already reported (one warning per declaration). */
  namingWarned = new Set<string>();

  /**
   * Site spans the qualified-builtin-constructor lint (W0008) already
   * reported (one warning per site, keyed like the naming lint above): a
   * generic body checks once per monomorphized instance, and each replay
   * would re-report the same written text.
   */
  qualifiedCtorWarned = new Set<string>();

  /**
   * Span-start-plus-width keys the float literal fit law already reported:
   * one error per site per width, so the checker's replays (the method-sugar
   * receiver replay, the overload adaptation's re-type) stay single-report
   * while a genuine second width still speaks.
   */
  floatFitRefused = new Set<string>();

  /**
   * Then-branch spans the discarded-if-value lint already reported (one
   * warning per site, the same law the naming lint above states). The site
   * keying is what keeps the method-sugar receiver replay silent: the replay
   * re-checks a closure body, and an unkeyed warning there would fire twice.
   */
  ifDiscardWarned = new Set<number>();

  /**
   * Arm spans the unreachable-arm lint already reported (one warning per
   * site — same law, same replay-silence reason as `ifDiscardWarned`).
   */
  unreachableArmWarned = new Set<number>();

  /**
   * The number of arguments a call must write: everything before the first
   * defaulted parameter. A call may pass between this and `params.length`;
   * the omitted trailing arguments fill from the defaults at the call site.
   */
  static requiredArgCount(params: Param[]): number {
    let count = 0;
    while (count < params.length && params[count]!.defaultValue === undefined) count += 1;
    return count;
  }

  /**
   * The trailing-default fills for the arguments a call omits: a fresh
   * clone of each parameter's default from `from` on. undefined when any
   * of those parameters carries no default — the trailing-defaults law
   * guarantees one for a well-formed declaration, and the parser's error
   * recovery keeps a broken shape (a defaulted parameter followed by a
   * bare one — the law's own refusal, diagnosed at the declaration) whose
   * fill would read a nonexistent default and crash the checker.
   */
  static trailingDefaultFills(params: Param[], from: number): Expr[] | undefined {
    const fills: Expr[] = [];
    for (let i = from; i < params.length; i++) {
      const d = params[i]!.defaultValue;
      if (d === undefined) return undefined;
      fills.push(deepCloneAst(d));
    }
    return fills;
  }

  /**
   * The exact unification of two primitive widths: the wider of the pair
   * when one widens losslessly to the other, undefined when no edge joins
   * them (the bare pair would not even compile — the written casts are the
   * operator's only route to one representation).
   */
  static exactWideningUnify(a: PrimType, b: PrimType): PrimType | undefined {
    if (typesEqual(a, b)) return a;
    if (wideningTarget(a, b) !== undefined) return b;
    if (wideningTarget(b, a) !== undefined) return a;
    return undefined;
  }

  /**
   * True when a bare unsuffixed numeric literal sits here — directly, or as
   * a negated literal. Such a literal has no width of its own: it adapts to
   * whatever width the surrounding operator's other side sets, so a
   * sibling's slot width may be the flagged cast's doing alone.
   */
  static isAdaptingNumericLiteral(expr: Expr): boolean {
    if (expr.kind === "IntLitExpr" || expr.kind === "FloatLitExpr") {
      return expr.suffix === undefined;
    }
    if (expr.kind === "UnaryExpr" && expr.op === "-") {
      const inner = expr.operand;
      if (inner.kind === "IntLitExpr" || inner.kind === "FloatLitExpr") {
        return inner.suffix === undefined;
      }
    }
    return false;
  }

  /** Fresh binding name for a decode step's intermediates. */
  decodeNameSeq = 0;

}

/** The fragment method contract: every member a checker fragment implements, so any fragment
 * reaches any other through `this` (merges with the class; emits nothing at runtime). */
export interface Checker {
  enabledFeatureSet(): readonly string[];
  statedRequiresOf(name: string, sig?: FnSignature): string[];
  requireCapabilities(
    resolvedName: string,
    written: string,
    span: Span,
    sig?: FnSignature,
    useWord?: string,
  ): void;
  requireStatedTiers(required: readonly string[], written: string, span: Span, useWord?: string): void;
  wasiAllows(tier: WasiTierName): boolean;
  refuseWasiNeed(tier: WasiTierName, fn: string, subject: string, span: Span, dropClause?: string): void;
  cfgClause(name: string): string;
  lintName(
    name: string,
    nameSpan: Span,
    kind: "function" | "local" | "type" | "member",
  ): void;
  lintQualifiedCtor(base: "Option" | "Result", variant: string, span: Span): void;
  lintStructReferenceCycles(module: Module): void;
  checkRealTimeFunctions(module: Module): void;
  warnWorkerExports(module: Module): void;
  pushScope(): void;
  popScope(): void;
  declareLocal(
    name: string,
    type: RhoType,
    mutable: boolean,
    span: Span,
    letStmt?: LetStmt,
    deferred?: boolean,
    isParameter?: boolean,
  ): void;
  lookupLocal(name: string): LocalVar | undefined;
  suggestIdentifiers(name: string): string | undefined;
  didYouMean(name: string, candidates: Iterable<string>): string;
  suggestClause(name: string): string;
  suggestMethodName(recvType: RhoType, tName: string, methodName: string): string;
  noVariantMessage(
    enumName: string,
    variantName: string,
    variants: readonly { name: string }[],
  ): string;
  builtinMethodSurfaceKey(recvType: RhoType): string | undefined;
  builtinArityRefusal(recvType: RhoType, tName: string, methodName: string, found: number): string | undefined;
  isAggregateType(type: RhoType): boolean;
  noteLocalUse(binding: LocalVar, name: string, span: Span): void;
  recordInto(active: CaptureRecorder[], binding: LocalVar, capture: ClosureCapture): void;
  captureOf(binding: LocalVar, name: string): ClosureCapture;
  capturedByActiveChain(binding: LocalVar): boolean;
  boxBinding(binding: LocalVar): void;
  refuseUnboxableMutableCapture(binding: LocalVar, name: string, span: Span): boolean;
  checkTypeItemContracts(module: Module): void;
  collectTypeNames(module: Module): void;
  isGenericDecl(typeParams?: string[]): boolean;
  typeNameTaken(name: string): boolean;
  notGenericOrUnknown(name: string, place: string): string;
  typeNameCandidates(): string[];
  notAnEnumName(name: string, variant?: string): string;
  isModuleHead(head: string): boolean;
  namesUnder(head: string, pool: Iterable<string>): string[];
  enumUnderCarryingVariant(head: string, variant: string): string | undefined;
  moduleNotAnEnumRow(name: string, variant?: string): string | undefined;
  checkGenericDecl(name: string, nameSpan: Span, typeParams: string[]): boolean;
  validateTypeExprInScope(te: TypeExpr, params: string[], where: string, bounds?: TypeParamBound[], constParams?: readonly string[]): void;
  requireParamsUsed(
    name: string,
    nameSpan: Span,
    params: string[],
    memberTypes: TypeExpr[],
    what: string,
  ): void;
  validateTypeParamBounds(bounds: TypeParamBound[] | undefined, declName: string, params?: string[]): void;
  hasTraitImpl(trait: string, type: RhoType): boolean;
  /** The record's shape-matched iterator trait, or undefined (see statements.ts). */
  iteratorTraitOf(): { name: string; decl: TraitDecl } | undefined;
  isSupertraitOf(superName: string, traitName: string): boolean;
  resolveSupertraits(module: Module): void;
  supertraitClosure(traitName: string): string[];
  isSupertraitOf(superName: string, traitName: string): boolean;
  checkPendingSupertraitImpls(): void;
  /** The impl block's rank in the driver's dependencies-first module list (see impls.ts). */
  implCollectionRank(decl: ImplDecl): number;
  synthesizeInheritedDefaults(decl: ImplDecl, traitDecl: TraitDecl, mangle: (name: string) => string): void;
  checkBoundsSatisfied(
    bounds: TypeParamBound[] | undefined,
    bindings: Map<string, RhoType>,
    span: Span,
    declName: string,
  ): void;
  /** The pure candidate-gate predicate: whether the arguments carry the bounds (no diagnostics). */
  boundsCarriedByArgs(bounds: TypeParamBound[], args: RhoType[], params: readonly string[]): boolean;
  builtinBoundHolds(trait: string, concrete: RhoType): boolean;
  /** The E0237 voice: reports the missing bound and the block, answers whether it did. */
  boundDroppedImplVoice(base: string, args: RhoType[], methodName: string, span: Span): boolean;
  validateTraitAssocMembers(trait: TraitDecl): void;
  assocMemberOf(trait: TraitDecl, member: string): "type" | "const" | undefined;
  collectImplAssocBindings(
    decl: ImplDecl,
    traitName: string,
    traitDecl: TraitDecl,
    templateParams: string[] | undefined,
  ): void;
  refuseAssocOnInherentImpl(decl: ImplDecl): void;
  withAssocTraitContext<T>(traitName: string, fn: () => T): T;
  resolveSelfAssocProjection(member: string, span: Span): RhoType | undefined;
  tryResolveAssocProjection(te: { name: string; span: Span }): RhoType | undefined;
  materializeAssocType(
    traitName: string,
    member: string,
    concrete: RhoType,
    span: Span,
  ): RhoType | undefined;
  assocConstValue(head: string, member: string, span: Span, requireLength?: boolean): number | undefined;
  tryReadBoundConstPath(expr: PathExpr): RhoType | undefined;
  validateProjectionInScope(name: string, head: string, bound: TypeParamBound | undefined, span: Span): void;
  assocConstConstArg(head: string, member: string, span: Span): { type: PrimType; value: number | bigint } | undefined;
  validateAssocConstraints(
    bounds: TypeParamBound[] | undefined,
    params: string[],
    declName: string,
  ): void;
  checkAssocConstraintsSatisfied(
    bounds: TypeParamBound[] | undefined,
    bindings: Map<string, RhoType>,
    span: Span,
    declName: string,
  ): void;
  bareParamBounds(
    params: { name: string; type: TypeExpr }[],
    typeParams: string[],
    bounds: TypeParamBound[] | undefined,
  ): Map<string, { typeParam: string; traits: string[] }> | undefined;
  resolveTypeExpr(typeExpr: TypeExpr): RhoType;
  notATypeNameRow(name: string): string;
  notAStructNameRow(name: string): string;
  resolveDynType(typeExpr: DynTypeExpr): RhoType;
  checkHashable(t: RhoType, what: "Map keys" | "Set elements", span: Span): boolean;
  keyRefusal(t: RhoType, visiting: Set<string>, span: Span): string | undefined;
  refuseHeapValue(t: RhoType, span: Span, what: string): boolean;
  refuseValueStructPlacement(t: RhoType, span: Span, carrier: ValueStructCarrier): boolean;
  refuseGroupArrayElem(t: RhoType, span: Span, what: string): boolean;
  refuseInlineEnumPlacement(t: RhoType, span: Span, carrier: ValueStructCarrier): boolean;
  refuseSlicePlacement(t: RhoType, span: Span, carrier: SliceCarrier): boolean;
  refuseSliceReturnType(t: RhoType, span: Span, traitName?: string): void;
  sliceViewInfo(expr: Expr): { scope: number; roots: LocalVar[] } | undefined;
  /**
   * The slice-value escape law, at one slice-typed composite value crossing
   * out of the block that owns its root (an if/else join, an `if let` join, a
   * match join, a bare block expression's value): the value's view chain must
   * root at bindings of the receiving scope or shallower — the block's own
   * bindings die when the expression ends, and the view holds no reference of
   * its own, so a deeper-rooted value borrows a region already dropped. The
   * law refuses (E0222, the message naming the owning block, the escape and
   * the borrow law) and answers `error` so the enclosing join stays silent.
   * A legal value passes through unchanged.
   */
  refuseSliceValueEscape(expr: Expr, type: RhoType, span: Span, construct: string): RhoType;
  enforceSliceReturnLaw(value: Expr, span: Span): void;
  recordSliceCallResult(expr: CallExpr, sig: FnSignature, allArgs: Expr[], displayName?: string): void;
  ownerRootBinding(expr: Expr): LocalVar | undefined;
  nameOfLocal(local: LocalVar): string;
  checkValueStructFieldType(field: { name: string; type: TypeExpr }, ft: RhoType, ownerName: string): boolean;
  checkPackedStructFieldType(field: { name: string; type: TypeExpr }, ft: RhoType, ownerName: string): boolean;
  /**
   * The packed-struct view creation (`Vertex.view(bytes, byteOffset)`): the
   * compile-time answer when the callee names a packed struct's `view`
   * static, undefined otherwise (the ordinary voices report). The source
   * Bytes binding takes the slice's move-and-silence law; the offset
   * unifies to i32; the answer is the two-word `View[S]` group. The
   * creation's bounds check is the lowering's (a runtime compare against
   * the bytes length — the offset may be computed).
   */
  tryCheckPackedViewCreation(expr: CallExpr, head: string, member: string): RhoType | undefined;
  /** The view creations resolved to their `View[S]` type, keyed by the call node (the lowering reads the elem's packed layout through it). */
  readonly viewCreations: Map<CallExpr, RhoType>;
  valueStructReaches(type: RhoType, name: string, seen: Set<string>): boolean;
  collectTypeBodies(module: Module): void;
  indexEnumVariants(def: EnumDef): void;
  hasUserVariantNamed(name: string): boolean;
  variantVisibleInModule(def: EnumDef): boolean;
  instantiateUserType(decl: StructDecl | EnumDecl, args: RhoType[], span: Span, constArgs?: (ConstArgValue | undefined)[]): RhoType;
  fillStructInstantiation(decl: StructDecl, target: StructType, bindings: Map<string, RhoType>): void;
  fillEnumInstantiation(decl: EnumDecl, target: EnumType, bindings: Map<string, RhoType>): void;
  instantiateGenericMethod(instance: StructType | EnumType, methodName: string, span: Span): FnSignature | undefined;
  instantiateExtMethod(instance: StructType | EnumType, methodName: string, span: Span): FnSignature | undefined;
  instantiateBuiltinExtMethod(instance: RhoType, methodName: string, span: Span): FnSignature | undefined;
  builtinExtInstanceOf(instance: RhoType): { base: string; args: RhoType[] } | undefined;
  matchingGenericImpls(base: string, args: RhoType[], constArgs?: (ConstArgValue | undefined)[]): GenericImplEntry[];
  declaringEntries(entries: GenericImplEntry[], methodName: string, span: Span, base: string): GenericImplEntry[];
  genericParamsOf(base: string): string[];
  materializedMethod(mangled: string, key: string, methodName: string, nameSpan: Span): FnSignature | undefined;
  /** The mangled key a method identity registers under (the collision-free
   * mint of `claimFnKey`; the class comment carries the law). */
  claimFnKey(identity: string, natural: string): string;
  ownerBoundsOf(template: MethodTemplate): { param: string; traits: { name: string; nameSpan: Span }[] }[];
  implHeaderSpelling(base: string, free: boolean[], fixed: (RhoType | undefined)[], params: string[]): string;
  implHeaderSpellingArgs(entry: GenericImplEntry, params: string[]): string;
  validateOwnTypeParams(method: FnDecl, ownerParams: string[], ownerLabel: string, ownerConstParams?: readonly string[]): void;
  /** A generic method found with its own type parameters still open: the
   * call site infers them from its arguments, then materializes. */
  findMethodTemplate(
    instance: RhoType,
    methodName: string,
    span: Span,
  ): MethodTemplate | undefined;
  instantiateGenericTraitMethod(
    instance: StructType | EnumType,
    methodName: string,
    span: Span,
    wantTrait?: string,
    wantRhs?: RhoType,
  ): FnSignature | undefined;
  /** The further `get`/`set` overload members of an Index trait impl
   * template, materialized per instance under their overload-mangled keys
   * (the required member the trait path materializes stays the primary). */
  instantiateIndexOverloadMembers(
    instance: StructType | EnumType,
    methodName: string,
    wantTrait?: string,
  ): FnSignature[];
  instantiateGenericFn(decl: FnDecl, bindings: Map<string, RhoType>, depth: number, constBindings?: Map<string, ConstArgValue>): FnSignature;
  processPendingInstances(): void;
  /** The const-generic machinery (checker/const-args.ts): the declared
   * scalar family of a `const` parameter, the constant-expression fold, and
   * the positional resolution of a written argument list against a
   * declaration's parameter list. */
  constParamDeclOf(decl: { typeParams?: string[]; constParams?: ConstParamDecl[] }, paramName: string): ConstParamDecl | undefined;
  constParamScalarType(declType: TypeExpr, span: Span, declName: string): PrimType | undefined;
  foldConstArgExpr(expr: Expr, paramType: PrimType, span: Span, what: string): ConstArgValue | undefined;
  constArgSpellable(name: string, span: Span, what: string): ConstArgValue | undefined;
  resolveTypeArgSlots(
    decl: { name: string; nameSpan: Span; typeParams?: string[]; constParams?: ConstParamDecl[] },
    written: readonly TypeExpr[],
    span: Span,
    what: string,
  ): { args: RhoType[]; constArgs: (ConstArgValue | undefined)[] } | undefined;
  constParamNameSet(decl: { typeParams?: string[]; constParams?: ConstParamDecl[] }): Set<string>;
  prependConstParamLets(clone: FnDecl, constBindings: Map<string, ConstArgValue> | undefined, constParams?: ConstParamDecl[]): void;
  validateConstParams(decl: StructDecl | EnumDecl): void;
  validateConstArgExpr(expr: Expr, params: string[], where: string): void;
  checkGenericFnCall(expr: CallExpr, decl: FnDecl, _expected: RhoType | undefined): RhoType;
  checkGenericFnCallInner(expr: CallExpr, decl: FnDecl, _expected: RhoType | undefined): RhoType;
  variadicParamOf(params: readonly Param[]): Param | undefined;
  introduceVariadicTypeParam(decl: FnDecl): void;
  variadicMarkerOf(declParams: readonly Param[], sigParams: { type: RhoType }[]): VariadicSig | undefined;
  refuseVariadicCarrier(params: readonly Param[], what: string, span: Span, code?: string): void;
  refineVariadicRests(): void;
  restNeverStored(decl: FnDecl): boolean;
  checkVariadicCall(
    expr: { args: Expr[]; typeArgs?: TypeExpr[] | undefined; span: Span },
    calleeName: string,
    decl: FnDecl,
    sig: { name: string; params: { type: RhoType }[]; returnType: RhoType } | undefined,
  ): RhoType;
  inferFromArg(
    te: TypeExpr,
    actual: RhoType | undefined,
    bindings: Map<string, RhoType | undefined>,
    span: Span,
    what: string,
    pinned?: ReadonlySet<string>,
    expr?: Expr,
    binders?: Map<string, { expr: Expr; type: RhoType }>,
  ): void;
  partialFnExpected(
    te: TypeExpr,
    bindings: Map<string, RhoType | undefined>,
  ): RhoType | undefined;
  resolveTypeExprPartial(
    te: TypeExpr,
    bindings: Map<string, RhoType | undefined>,
    constBindings?: Map<string, ConstArgValue>,
  ): RhoType | undefined;
  collectParamSignatures(params: Param[]): FnSignature["params"];
  collectExternSignature(decl: ExternDecl, ordinal: number): void;
  // The extern class member doors, declared for the mixin composition.
  collectExternTypeSignature(decl: ExternTypeDecl, nextOrdinal: (mangled: string) => number): void;
  // The builtin dynamic surface, declared for the mixin composition.
  checkDynamicMethodCall(expr: CallExpr, callee: FieldExpr, recvType: HandleType, expected: RhoType | undefined): RhoType;
  mintDynamicLoopDoors(span: Span): void;
  // The leaf conversion's cast arm (`d as? T`), declared for the mixin composition.
  dynamicAsLeaf(targetType: RhoType): RhoType | undefined;
  checkDynamicAsDoor(expr: CastExpr, recvType: HandleType, targetType: RhoType): RhoType;
  collectFnSignatures(module: Module): void;
  collectConsts(module: Module): void;
  runComptimeEvals(): void;
  constInitShape(init: Expr): boolean;
  checkParamDefaults(module: Module): void;
  checkDeclParamDefaults(decl: FnDecl): void;
  constDefaultShape(expr: Expr, what: string): boolean;
  foldConstDefault(
    expr: Expr,
    paramType: RhoType,
    exportName: string,
    what: string,
  ): ParamDefault | undefined;
  defaultScalarName(paramType: RhoType): string;
  literalScalarValue(expr: Expr): number | bigint | boolean;
  refuseParamDefaults(params: Param[], why: string): void;
  isGenericImplTarget(item: ImplDecl): boolean;
  collectGenericImplDecl(decl: ImplDecl): void;
  collectImplDecl(decl: ImplDecl): void;
  collectExtDecls(module: Module): void;
  materializeGenericMethodCall(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: RhoType,
    template: MethodTemplate,
    expected: RhoType | undefined,
  ): RhoType;
  materializeReceiverlessMemberCall(
    expr: CallExpr,
    head: string,
    concrete: RhoType,
    traitName: string,
    method: FnDecl,
    req: TraitMethodSig,
    ownerParams: string[],
    ownerBindings: Map<string, RhoType>,
    ownerMergedBounds: TypeParamBound[],
    originLabel: string,
  ): RhoType;
  collectDropImpl(decl: ImplDecl): void;
  collectFromImpl(decl: ImplDecl): void;
  lookupFromImpl(errType: RhoType, fnErrType: RhoType): string | undefined;
  conversionImplTargetLaw(traitName: string, targetType: RhoType, srcType: RhoType): string | undefined;
  collectTryFromImpl(decl: ImplDecl): void;
  lookupTryFromImpl(srcType: RhoType, targetType: RhoType): string | undefined;
  isFromJsonConversionImpl(decl: ImplDecl): boolean;
  collectFromJsonImpl(decl: ImplDecl): void;
  primByName(name: string): RhoType;
  checkIntLiteral(lit: IntLitExpr, expected: RhoType | undefined): RhoType;
  checkFloatLiteral(lit: FloatLitExpr, expected: RhoType | undefined): RhoType;
  refuseFloatLiteralFit(lit: FloatLitExpr, width: "f32" | "f64"): void;
  unify(found: RhoType, expected: RhoType, span: Span, context: string): RhoType;
  unify(found: RhoType, expected: RhoType, span: Span, context: string, expr: Expr | undefined): RhoType;
  unify(
    found: RhoType,
    expected: RhoType,
    span: Span,
    context: string,
    expr?: Expr,
    cause?: { span: Span; message: string },
  ): RhoType;
  recordWidening(expr: Expr, found: RhoType, to: PrimType): void;
  noteRedundantWideningCast(expr: Expr, slot: RhoType): void;
  castWouldBeFlagged(expr: Expr | undefined, slot: RhoType): boolean;
  castInnerPrim(expr: Expr | undefined): PrimType | undefined;
  exprWidthIsOwn(expr: Expr): boolean;
  noteBinaryOperandCasts(
    op: BinaryOp,
    leftExpr: Expr | undefined,
    rightExpr: Expr | undefined,
    slot: RhoType,
    rightType: RhoType,
  ): void;
  checkExpr(expr: Expr, expected: RhoType | undefined): RhoType;
  maybeRecordDynUpcast(expr: Expr, type: RhoType, expected: RhoType | undefined): RhoType;
  dynUpcastable(type: RhoType): boolean;
  materializeDynVtable(traitName: string, concreteType: RhoType, span: Span): DynVtableEntry[] | undefined;
  materializeDynImplMethod(
    concreteType: RhoType,
    traitName: string,
    req: TraitMethodSig,
    span: Span,
  ): FnSignature | undefined;
  checkExprInner(expr: Expr, expected: RhoType | undefined): RhoType;
  checkIdentExpr(expr: IdentExpr, expected: RhoType | undefined): RhoType;
  isStaticSugarHead(head: string): boolean;
  enumCtorProbe(enumName: string, variantName: string): boolean;
  splitCtorHeadChain(expr: PathExpr): boolean;
  desugarPathToFieldChain(expr: PathExpr): void;
  tooManySegmentsError(segments: string[], span: Span): void;
  checkPathExpr(expr: PathExpr, expected: RhoType | undefined): RhoType;
  desugarStaticHead(expr: PathExpr): void;
  checkTryExpr(expr: TryExpr): RhoType;
  checkAwait(expr: AwaitExpr, expected: RhoType | undefined): RhoType;
  /** The `Future$<name>` struct per async fn, minted at registration. */
  futureStructs: Map<string, import("../types.js").StructType>;
  /** The lowerer's frame plans per async fn. */
  asyncFrames: Map<string, import("./async.js").AsyncFramePlan>;
  /** The await sites the statement walk pre-approved (the position law). */
  legalAwaits: Set<AwaitExpr>;
  /** The calls an await's operand spells under a `?` (the sugar's typing). */
  readonly awaitSugarCalls: Set<CallExpr>;
  /** Per-await resolution for the lowerer. */
  awaitInfos: Map<AwaitExpr, import("./async.js").AwaitInfo>;
  checkAsyncExternCall(expr: CallExpr, name: string, sig: FnSignature): RhoType;
  checkAsyncFnCall(expr: CallExpr, name: string, sig: FnSignature): RhoType;
  finishAsyncBody(decl: FnDecl, sig: FnSignature): void;
  noteAwaitStatementShape(expr: Expr): void;
  noteAsyncLetBinding(stmt: LetStmt, binding: LocalVar): void;
  isFutureType(t: RhoType | undefined): boolean;
  futureDeliveredType(frameType: RhoType): RhoType;
  checkCastExpr(expr: CastExpr): RhoType;
  checkTryCastExpr(expr: CastExpr, fromType: RhoType, targetType: RhoType): RhoType;
  checkDynCastExpr(expr: CastExpr, targetType: DynType, fromType: RhoType): RhoType;
  resolveEnumCtor(
    enumName: string,
    variantName: string,
    span: Span,
    expected?: RhoType,
  ): EnumCtorInfo | undefined;
  checkInterpStringExpr(expr: InterpStringExpr): RhoType;
  checkInterpFormatSpec(spec: InterpFormatSpec, type: RhoType): void;
  showableTypeName(type: RhoType): string | undefined;
  resolveShow(type: RhoType, span: Span): ShowCallSite | undefined;
  canShow(type: RhoType, visiting: Set<string>): boolean;
  ensureShowDefault(type: RhoType, span: Span): FnSignature | undefined;
  fixArrayShowCall(recvType: RhoType, expr: CallExpr, callee: FieldExpr): RhoType;
  ensureMainErrShow(): void;
  showSelfParam(type: RhoType): Param;
  typeExprFor(type: RhoType): TypeExpr;
  ensureQuoteFnName(): string;
  showRenderPiece(expr: Expr, type: RhoType): Expr;
  buildShowDecl(type: RhoType): FnDecl | undefined;
  buildArrayShowDecl(type: ArrayType): FnDecl;
  buildMapShowDecl(type: MapType): FnDecl;
  buildSetShowDecl(type: SetType): FnDecl;
  buildBytesShowDecl(type: RhoType): FnDecl;
  showSeparatorLoop(
    self: Expr,
    index: string,
    value: string,
    piece: () => Expr,
  ): Stmt;
  showSeparatorGuard(): Stmt;
  buildStructShowDecl(type: StructType): FnDecl;
  buildEnumShowDecl(type: EnumType): FnDecl;
  keyHelpersFor(t: RhoType): KeyHelperSet | undefined;
  keyBoxType(t: RhoType): StructType | EnumType | undefined;
  ensureKeyHelpers(t: RhoType): void;
  registerKeyHelper(name: string, params: Param[], returnType: TypeExpr, decl: FnDecl): void;
  keySelfParam(box: RhoType, name?: string): Param;
  keyTypeExprFor(type: RhoType): TypeExpr;
  keyFresh(base: string): string;
  keyHashAcc(): Stmt;
  keyHashFold(piece: Expr): Stmt;
  keyHashMember(member: Expr, t: RhoType): Stmt[];
  keyField(owner: Expr, field: string): Expr;
  keyHashBytesLoop(source: Expr, isCall: boolean): Stmt[];
  buildKeyHashStructDecl(box: StructType, name: string): FnDecl;
  buildKeyHashEnumDecl(box: EnumType, name: string): FnDecl;
  keyEqMember(aMember: Expr, bMember: Expr, t: RhoType): Expr[];
  buildKeyEqStructDecl(box: StructType, name: string): FnDecl;
  buildKeyEqEnumDecl(box: EnumType, name: string): FnDecl;
  keyCloneMember(owner: Expr, t: RhoType): Expr;
  buildKeyCloneStructDecl(box: StructType, name: string): FnDecl;
  buildKeyCloneEnumDecl(box: EnumType, name: string): FnDecl;
  keyCall(callee: string | Expr, args: Expr[]): Expr;
  structLitFor(def: StructDef, value: (f: { name: string; type: RhoType }) => Expr): Expr;
  canEq(type: RhoType, visiting: Set<string>): boolean;
  canCmp(type: RhoType, visiting: Set<string>): boolean;
  firstEqRefusal(
    type: StructType | EnumType,
  ): { member: string; memberType: RhoType; variant: boolean } | undefined;
  firstCmpRefusal(
    type: StructType | EnumType,
  ): { member: string; memberType: RhoType; variant: boolean } | undefined;
  ensureEqDefault(type: RhoType, span: Span): FnSignature | undefined;
  ensureCmpDefault(type: RhoType, span: Span): FnSignature | undefined;
  ensurePrimOperatorImpl(recvType: RhoType, methodName: string, span: Span): FnSignature | undefined;
  primOperatorMethodNote(recvType: RhoType, methodName: string): string | undefined;
  canClone(type: RhoType, visiting: Set<string>): boolean;
  firstCloneRefusal(
    type: StructType | EnumType,
  ): { member: string; memberType: RhoType; variant: boolean } | undefined;
  cloneMemberLaw(t: RhoType): string;
  cloneReceiverNote(recvType: RhoType): string | undefined;
  cloneRefusalMessage(recvType: RhoType, tName: string): string;
  resolveCloneCall(recvType: RhoType, tName: string, span: Span, args: Expr[]): FnSignature | undefined;
  refuseDynClone(recvType: DynType, tName: string, span: Span, args: Expr[]): boolean;
  refuseFixArrayClone(tName: string, elemName: string, span: Span, args: Expr[]): boolean;
  ensureCloneDefault(type: RhoType, span: Span): FnSignature | undefined;
  clonePiece(expr: Expr, type: RhoType): Expr;
  buildCloneDecl(type: RhoType, mangled: string): FnDecl | undefined;
  cloneDeclShell(name: string, type: RhoType, stmts: Stmt[], tail: Expr): FnDecl;
  cloneCollectionBody(type: RhoType): { stmts: Stmt[]; tail: Expr };
  cloneStructLit(def: StructDef, piece: (f: { name: string; type: RhoType }) => Expr): Expr;
  cloneEnumTail(type: EnumType, self: Expr): Expr;
  eqWalkParam(type: RhoType, name: string): Param;
  eqWalkDecl(name: string, type: RhoType, ret: "bool" | "i32", tail: Expr): FnDecl;
  eqBin(a: Expr, b: Expr): Expr;
  ltBin(a: Expr, b: Expr): Expr;
  andBin(a: Expr, b: Expr): Expr;
  cmpStep(a: Expr, b: Expr, rest: Expr): Expr;
  cmpChain(members: [Expr, Expr][]): Expr;
  eqChain(pairs: [Expr, Expr][]): Expr;
  buildEqDecl(type: StructType | EnumType, mangled: string): FnDecl;
  buildCmpDecl(type: StructType | EnumType, mangled: string): FnDecl;
  enumEqTail(type: EnumType, self: Expr, other: Expr): Expr;
  enumCmpTail(type: EnumType, self: Expr, other: Expr): Expr;
  eqTypeExprFor(type: RhoType): TypeExpr;
  toJsonTraitInfo(): { name: string; jsonType: RhoType } | undefined;
  fromJsonTraitInfo(): { name: string; jsonType: RhoType; jerrType: RhoType } | undefined;
  jsonShapeEnum(type: RhoType): EnumType | undefined;
  jerrShape(type: RhoType): StructType | undefined;
  canJson(type: RhoType, visiting: Set<string>): boolean;
  canFromJson(type: RhoType, visiting: Set<string>): boolean;
  jsonBlocker(type: RhoType, visiting: Set<string>): string | undefined;
  ensureToJsonDefault(type: RhoType, span: Span): FnSignature | undefined;
  ensureFromJsonDefault(type: RhoType, span: Span): FnSignature | undefined;
  buildToJsonDecl(type: RhoType, jsonType: RhoType): FnDecl;
  jsonMemberName(jsonType: RhoType): string;
  toJsonPiece(expr: Expr, type: RhoType, jsonName: string): Expr;
  buildArrayToJsonBody(type: ArrayType, jsonName: string): BlockExpr;
  buildEnumToJsonBody(type: EnumType, jsonName: string, memberName: string): BlockExpr;
  buildFromJsonDecl(type: RhoType, prop: { name: string; jsonType: RhoType; jerrType: RhoType }): FnDecl;
  resultOk(value: Expr): Expr;
  resultErr(value: Expr): Expr;
  optionSome(value: Expr): Expr;
  bailArm(pathParts: (Expr | string)[], textParts: (Expr | string)[], errName: string): Expr;
  pathFail(pathParts: (Expr | string)[], textParts: (Expr | string)[]): Expr;
  wrapInner(pathParts: (Expr | string)[], innerIdent: string, errName: string): Expr;
  litPath(text: string): (Expr | string)[];
  elemPath(pathParts: (Expr | string)[], indexIdent: string): (Expr | string)[];
  decodeExpr(expr: Expr, type: RhoType, jsonName: string, errName: string, pathParts: (Expr | string)[]): Expr;
  memberPath(pathParts: (Expr | string)[], field: string): (Expr | string)[];
  decodeTupleExpr(
    expr: Expr,
    type: StructType,
    jsonName: string,
    errName: string,
    pathParts: (Expr | string)[],
  ): Expr;
  decodeUserEnumExpr(
    expr: Expr,
    type: EnumType,
    jsonName: string,
    errName: string,
    pathParts: (Expr | string)[],
  ): Expr;
  fromJsonBody(
    type: RhoType,
    jsonName: string,
    errName: string,
    src: string,
  ): BlockExpr;
  checkArithOperands(
    op: BinaryOp,
    leftType: RhoType,
    rightType: RhoType,
    span: Span,
    leftExpr?: Expr,
    rightExpr?: Expr,
    compound?: boolean,
  ): RhoType;
  checkCompoundAssign(stmt: AssignStmt, op: AssignOp, placeType: RhoType, valueType: RhoType, span: Span): void;
  resolveOperatorImpl(recv: RhoType, binaryOp: BinaryOp, span: Span): FnSignature | undefined;
  /** The binary operator trait's impls for the receiver, one candidate per
   * `Rhs` binding resolved at the receiver's type (never materializing). */
  operatorImplCandidates(recv: RhoType, traitName: string): OperatorImplCandidate[];
  /** The no-impl-for-pair refusal, naming the candidate bindings. */
  operatorPairRefusal(
    op: BinaryOp,
    traitName: string,
    tName: string,
    rightType: RhoType,
    candidates: OperatorImplCandidate[],
  ): string;
  /** The expected type a compound assignment's value checks against. */
  compoundValueExpected(placeType: RhoType, op: AssignOp): RhoType | undefined;
  checkOperatorBinary(
    expr: BinaryExpr,
    leftType: RhoType,
    op: BinaryOp,
    _expected: RhoType | undefined,
  ): RhoType;
  checkUnaryExpr(expr: UnaryExpr, expected: RhoType | undefined): RhoType;
  checkBinaryExpr(expr: BinaryExpr, expected: RhoType | undefined): RhoType;
  checkCallExpr(expr: CallExpr, expected: RhoType | undefined): RhoType;
  checkCallExprResolved(expr: CallExpr, expected: RhoType | undefined): RhoType;
  tryCheckReceiverlessMemberCall(expr: CallExpr, path: PathExpr, _expected: RhoType | undefined): RhoType | undefined;
  tryCheckProjectionMemberCall(expr: CallExpr, path: PathExpr, expected: RhoType | undefined): RhoType | undefined;
  boundMemberProvider(head: string, member: string): { traitName: string; req: TraitMethodSig } | undefined;
  memberProviderInTraits(ordered: string[], member: string): { traitName: string; req: TraitMethodSig } | undefined;
  receiverlessMemberProviderInTraits(concrete: RhoType, member: string): { traitName: string; req: TraitMethodSig } | undefined;
  resolveRegisteredReceiverlessCall(
    expr: CallExpr,
    path: PathExpr,
    head: string,
    provider: { traitName: string; req: TraitMethodSig },
    mangled: string,
  ): RhoType;
  checkReceiverlessMemberThroughParam(
    expr: CallExpr,
    path: PathExpr,
    head: string,
    member: string,
    concrete: RhoType,
  ): RhoType | undefined;
  receiverlessMemberProviderAnywhere(member: string): string | undefined;
  materializeTemplateReceiverlessMember(
    expr: CallExpr,
    head: string,
    concrete: RhoType,
    provider: { traitName: string; req: TraitMethodSig },
    member: string,
  ): RhoType | undefined;
  tryCheckFromJsonAssocCall(expr: CallExpr, path: PathExpr, _expected: RhoType | undefined): RhoType | undefined;
  plainCallArityMessage(name: string, sig: FnSignature, found: number): string;
  checkOverloadCall(expr: CallExpr, set: OverloadSet): RhoType;
  checkDeferredOverloadClosure(arg: Expr, param: RhoType): void;
  checkResolvedOverloadCall(expr: CallExpr, set: OverloadSet, member: OverloadMember): RhoType;
  overloadArgAccepts(arg: Expr, recorded: RhoType, param: RhoType): boolean;
  overloadArgRank(arg: Expr, recorded: RhoType, param: RhoType): number | undefined;
  overloadArgShapeAccepts(arg: Expr, recorded: RhoType, param: RhoType): boolean;
  intLiteralFits(value: bigint, name: string): boolean;
  adaptOverloadArg(arg: Expr, param: RhoType): void;
  checkFnValueCall(expr: CallExpr, fnType: FnType): RhoType;
  checkBuiltinOptionSome(expr: CallExpr, expected: RhoType | undefined): RhoType;
  checkBuiltinResultCtor(
    expr: CallExpr,
    variant: "Ok" | "Err",
    expected: RhoType | undefined,
  ): RhoType;
  literalIndexValue(expr: Expr): number | undefined;
  fixArrayRuntimeIndexPath(object: Expr, fa: { elem: RhoType; n: number }): "switch" | "memory" | undefined;
  checkIndexExpr(expr: IndexExpr): RhoType;
  maybeTypeArgsHint(expr: IndexExpr): void;
  resolveIndexMethod(
    recvType: StructType | EnumType | PrimType,
    methodName: "get" | "set",
    span: Span,
  ): FnSignature | undefined;
  checkUserIndexCall(
    expr: IndexExpr,
    sig: FnSignature,
    recvType: StructType | EnumType | PrimType,
  ): RhoType;
  checkUserIndexAssign(
    stmt: AssignStmt,
    setSig: FnSignature,
    recvType: StructType | EnumType | PrimType,
  ): void;
  checkSliceExpr(expr: SliceExpr): RhoType;
  fieldPathSpelling(expr: Expr): string;
  fieldPathInfo(expr: Expr): { root: LocalVar; rootName: string; steps: string[]; key: string; finalType: RhoType } | undefined;
  frozenBlocks(expr: Expr): string | undefined;
  frozenBlocksForTarget(object: Expr, field: string): string | undefined;
  freezeFieldPath(root: LocalVar, key: string): void;
  holdSliceMoveUntil(root: LocalVar, scopeIndex: number): void;
  checkFieldPathSliceExpr(
    expr: SliceExpr,
    path: { root: LocalVar; rootName: string; steps: string[]; key: string; finalType: RhoType },
    regionType: RhoType,
  ): RhoType;
  isObservingReadCall(recvType: RhoType, methodName: string): boolean;
  isObservingReadMethod(family: "array" | "bytes" | "slice", methodName: string): boolean;
  isSimdMethodOfType(recvType: RhoType, methodName: string): boolean;
  checkSimdFamilyMethodCall(
    expr: CallExpr,
    methodName: string,
    recvType: RhoType,
    lanes: import("../types.js").SimdLanes,
    shape: { op: string; kind: "bin" | "un" | "shift" | "extract" | "replace" | "select" | "shuffle"; ext?: "s" | "u" },
  ): RhoType;
  checkMethodCallExpr(
    expr: CallExpr,
    callee: FieldExpr,
    expected: RhoType | undefined,
  ): RhoType;
  methodArityMessage(
    tName: string,
    methodName: string,
    sig: FnSignature,
    expectedArgCount: number,
    found: number,
  ): string;
  tryImportedUnitMethodSugar(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: RhoType,
    tName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined;
  genericFirstParamMayAccept(decl: FnDecl, recvType: RhoType, arity: number): boolean;
  replaySafeReceiver(recv: Expr): boolean;
  mutReceiverPlaceError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined;
  mutValueReceiverPlaceError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined;
  mutatorReceiverError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined;
  unboxedTwinReceiverRefusal(recv: Expr, methodName: string, site: number): { message: string } | undefined;
  mutableBindingHint(name: string, local: LocalVar): string;
  checkDynMethodCall(expr: CallExpr, callee: FieldExpr, recvType: DynType): RhoType;
  checkEnumMethodCall(
    expr: CallExpr,
    methodName: string,
    base: "Option" | "Result",
    recvEnum: EnumType,
    payloadType: RhoType,
    errType: RhoType | undefined,
  ): RhoType | undefined;
  /** Whether the type is THE compiler-provided `Range` (the def identity). */
  isRangeType(type: RhoType): boolean;
  /** Whether the name is the compiler-provided surface's (the duplicate law's Range row). */
  builtinTypeNameTaken(name: string): boolean;
  /** The range value's check: the i32 endpoints, the open form's refusal (the record's range law). */
  checkRangeExpr(expr: RangeExpr): RhoType;
  /** The `Range` receiver's builtin method surface (len/step/rev, the Option precedent). */
  checkRangeMethodCall(expr: CallExpr, methodName: string, recvType: StructType): RhoType | undefined;
  /** The compiler-provided iterator record for a `Range` iterable, when no user impl answered. */
  compilerRangeIterator(span: Span): { nextMangled: string; itemType: RhoType; optionType: RhoType } | undefined;
  /** The synthesized Range method surface (step/rev/next), materialized on first naming. */
  ensureRangeMethods(span: Span): void;
  refuseMutableFillValue(t: RhoType, span: Span): boolean;
  checkArrayElemLaws(elem: RhoType, span: Span): RhoType;
  checkArrayNewFilled(
    expr: CallExpr,
    countArg: Expr,
    fillArg: Expr,
    elemExpected: RhoType | undefined,
  ): { elem: RhoType; tabulate: boolean } | undefined;
  tryCheckConstructorSugar(
    expr: CallExpr,
    typeName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined;
  tryCheckBuiltinStatic(
    expr: CallExpr,
    head: string,
    member: string,
    expected: RhoType | undefined,
  ): RhoType | undefined;
  tryCheckBuiltinFn(
    expr: CallExpr,
    name: string,
    expected: RhoType | undefined,
    shadowKey?: string,
  ): RhoType | undefined;
  /** The layout-constant calls (`sizeOf`/`alignOf`/`offsetOf`): the compile-time answer when the call names one, undefined otherwise. */
  tryCheckLayoutConstCall(expr: CallExpr, name: string): RhoType | undefined;
  /** The layout constants' one evaluator: the call's shape and subject resolve, the answer is the compile-time number, a refused shape reports its own E0220 and answers undefined. Shared by the expression path and the constant-argument fold. */
  layoutConstAnswer(expr: CallExpr): number | undefined;
  typeArgsSpan(expr: CallExpr): Span;
  refuseTypedCallOnNonGeneric(expr: CallExpr, name: string): RhoType | undefined;
  /** Whether the signature is a trap entry's shape (the std trap entry's law: a TrapKind, three operand words, unit). */
  isTrapEntryShape(sig: FnSignature): boolean;
  checkTypedVariantCtor(expr: CallExpr, enumName: string, variantName: string): RhoType;
  checkEnumCtorCall(
    expr: CallExpr,
    candidates: { def: EnumDef; variantIndex: number }[],
    expected: RhoType | undefined,
  ): RhoType;
  checkEnumCtorCallWithInfo(expr: CallExpr, info: EnumCtorInfo): RhoType;
  checkFieldExpr(expr: FieldExpr): RhoType;
  // The extern class doors, declared for the mixin composition.
  externClassOfType(type: RhoType): ExternClassInfo | undefined;
  checkHandleCompanionCall(expr: CallExpr, callee: FieldExpr, cls: ExternClassInfo, expected: RhoType | undefined): RhoType;
  checkHandleMethodCall(expr: CallExpr, callee: FieldExpr, cls: ExternClassInfo, recvType: RhoType, expected: RhoType | undefined): RhoType;
  checkHandleGetter(expr: FieldExpr, recvType: RhoType): RhoType;
  checkHandleSetter(stmt: AssignStmt, recvType: RhoType): RhoType;
  makeMethodValue(expr: FieldExpr, recvType: RhoType, sig: FnSignature): RhoType;
  consumeMethodValueReceiver(object: Expr, recvType: RhoType): void;
  checkTupleExpr(expr: TupleExpr, expected: RhoType | undefined): RhoType;
  checkArrayLitExpr(expr: ArrayLitExpr, expected: RhoType | undefined): RhoType;
  checkMapLitExpr(expr: MapLitExpr, expected: RhoType | undefined): RhoType;
  checkSetLitExpr(expr: SetLitExpr, expected: RhoType | undefined): RhoType;
  checkStructLitExpr(expr: StructLitExpr, expected: RhoType | undefined): RhoType;
  checkClosureExpr(expr: ClosureExpr, expected?: RhoType): RhoType;
  checkLightClosure(expr: ClosureExpr, expected: RhoType | undefined): RhoType;
  inferLightClosureParams(expr: ClosureExpr): FnSignature["params"] | undefined;
  refusingCallCovers(closureSpan: Span): boolean;
  lightClosureFnExpected(arg: Expr, paramTypes: RhoType[]): RhoType | undefined;
  checkClosureBody(
    expr: ClosureExpr,
    params: FnSignature["params"],
    retExpected: RhoType | undefined,
  ): RhoType;
  stmtDiverges(stmt: Stmt): boolean;
  checkBlock(block: BlockExpr, expected: RhoType | undefined, context?: string): RhoType;
  checkIfExpr(expr: IfExpr, expected: RhoType | undefined): RhoType;
  joinAssignedFlow(thenFlow: Set<number>, thenDiv: boolean, elseDiv: boolean): void;
  checkIfLetExpr(expr: IfExpr, expected: RhoType | undefined): RhoType;
  bareOptionNoneValue(expr: Expr): PathExpr | IdentExpr | undefined;
  isBuiltinOptionType(t: RhoType): t is EnumType;
  retypeBareNone(noneNode: PathExpr | IdentExpr, valueNode: Expr, fixed: EnumType): void;
  checkMatchExpr(expr: MatchExpr, expected: RhoType | undefined): RhoType;
  exhaustiveMessage(base: string, infos: PatternInfo[]): string;
  checkArmLoosely(arm: MatchArm, expected: RhoType | undefined, reason: string): void;
  rawPatternNames(pattern: Pattern, into: Set<string>): void;
  rawDestructureNames(pat: DestructurePattern, into: Set<string>): void;
  declarePatternBindings(info: PatternInfo, span: Span, mutable?: boolean): void;
  resolvePattern(pattern: Pattern, expected: RhoType, nested: boolean): PatternInfo;
  resolveOrPattern(pattern: OrPat, expected: RhoType, nested: boolean): PatternInfo;
  resolveAtPattern(pattern: AtPat, expected: RhoType, nested: boolean): PatternInfo;
  resolveSlicePattern(pattern: SlicePat, expected: RhoType): PatternInfo;
  resolveStructPattern(pattern: StructPat, expected: RhoType, nested: boolean): PatternInfo;
  resolveTuplePattern(pattern: TuplePat, expected: RhoType): PatternInfo;
  resolveRangePattern(pattern: RangePat, expected: RhoType): PatternInfo;
  resolveLitPattern(pattern: LitPat, expected: RhoType): PatternInfo;
  resolveIdentPattern(pattern: IdentPat, expected: RhoType, nested: boolean): PatternInfo;
  resolveVariantPattern(pattern: VariantPat, expected: RhoType): PatternInfo;
  checkStmt(stmt: Stmt): RhoType;
  checkLetStmt(stmt: LetStmt): RhoType;
  lookupLocalInCurrentScope(name: string): LocalVar | undefined;
  checkDestructuringLet(stmt: LetStmt, pat: DestructurePattern): RhoType;
  declareDestructureElems(elems: DestructureElem[], def: StructDef, mutable?: boolean): void;
  immutableAssignHint(name: string, local: LocalVar, what?: string): string;
  chainTypeOf(expr: Expr): RhoType | undefined;
  isIndexedPlaceElem(t: RhoType): boolean;
  undefinedBindingAnswer(name: string): { message: string; downstream: boolean };
  placeMutabilityError(
    target: AssignTarget,
    isPlainAssign?: boolean,
  ): { message: string; downstream: boolean; code?: string } | undefined;
  temporaryFieldTargetMessage(head: Expr): string;
  spellExprHead(expr: Expr): string;
  checkAssignStmt(stmt: AssignStmt): RhoType;
  checkLoopExpr(expr: LoopExpr, expected: RhoType | undefined): RhoType;
  checkWhileStmt(stmt: WhileStmt): RhoType;
  checkWhileLetStmt(stmt: WhileStmt): RhoType;
  pushLoopLabel(stmt: WhileStmt | LoopExpr | ForStmt): void;
  popLoopLabel(stmt: WhileStmt | LoopExpr | ForStmt): void;
  resolveLoopLabel(
    name: string,
  ): { name: string; node: WhileStmt | LoopExpr | ForStmt } | undefined;
  collectionElemType(expr: Expr, zipSide: 0 | 1 | 2): RhoType;
  checkForStmt(stmt: ForStmt): RhoType;
  declareForBindings(stmt: ForStmt, varType: RhoType): void;
  checkReturnStmt(stmt: ReturnStmt): RhoType;
  checkBreakStmt(stmt: BreakStmt): RhoType;
  recordBreakContribution(target: WhileStmt | LoopExpr | ForStmt, stmt: BreakStmt, hasValue: boolean): void;
  checkContinueStmt(stmt: ContinueStmt): RhoType;
  blockProvenDivergingExact(block: BlockExpr): boolean;
  exprProvenDivergingExact(expr: Expr): boolean;
  checkFnBody(decl: FnDecl, sig: FnSignature): void;
}

export type CheckerCtor = new (...args: any[]) => Checker;
