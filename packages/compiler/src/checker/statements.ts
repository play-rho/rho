// The type checker, statement checking: lets, assignments, loops, returns and function bodies.

import {
  ArrayLitExpr,
  AssignStmt,
  AssignTarget,
  BlockExpr,
  BoolLitExpr,
  BreakStmt,
  CallExpr,
  CharLitExpr,
  ContinueStmt,
  DeferStmt,
  DestructureElem,
  DestructurePattern,
  Expr,
  FieldExpr,
  FieldTarget,
  FloatLitExpr,
  FnDecl,
  ForIterable,
  ForStmt,
  IdentExpr,
  IfExpr,
  IndexExpr,
  IndexTarget,
  IntLitExpr,
  LetStmt,
  LoopExpr,
  MapLitExpr,
  MatchExpr,
  PathExpr,
  RECOVERY_NAME,
  ReturnStmt,
  SetLitExpr,
  Stmt,
  StringLitExpr,
  StructLitExpr,
  TraitDecl,
  TupleExpr,
  WhileStmt,
} from "../ast.js";
import { Span } from "../span.js";
import {
  FIX_INDEX_SWITCH_MAX,
  FnSignature,
  fieldAt,
  RhoType,
  FieldLayout,
  StructDef,
  isFixArray,
  isHeap,
  isInlineEnum,
  isIntLike,
  isPackedView,
  isSlice,
  isValueStruct,
  typeName,
  typesEqual,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { isMatchableScrutinee, patternIsIrrefutable } from "./coverage.js";
import { blockDiverges, containsReturn, exprDiverges } from "./diverges.js";
import { NESTING_DEPTH_MESSAGE } from "../parser.js";
import { bindingMovedMessage, modulePrefixOf } from "./overload-types.js";
import { ForIteratorRecord, LoopBreakRecord, moduleOfName } from "./records.js";

/**
 * The object kinds whose index-write surface is the compiler's own: each
 * takes ONE expression per bracket, so a component list on any of them
 * refuses with the one-index law named (the overload surface is an
 * `impl Index` type's own). Fixed arrays join through their own kind check.
 */
const BUILTIN_WRITE_KINDS: ReadonlySet<string> = new Set(["array", "bytes", "slice"]);

export function WithStatements<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The definite-assignment restore journals, one per loop whose body is
   * currently checking (outermost first). A loop's law is that its body's
   * assignments never survive past it: instead of snapshotting the whole
   * set at entry (an O(assigned-name-count) copy per loop), the entry set is
   * kept as-is and the body's real additions are journaled here — the exit
   * retracts exactly those (O(body changes), never O(set size)). Nested
   * control flow inside the body replaces `assignedFlow` with merged sets,
   * so an entry only records an id when the addition lands while the entry
   * set is live AND the id was not already in it (an id the entry state
   * already had must survive the restore).
   */
  readonly assignedFlowJournals: { entry: Set<number>; ids: number[] }[] = [];

  /**
   * The spans the unboxed-twin refusal (E0218) already raised — write
   * targets and mut-method call sites alike, keyed by span start like the
   * float-fit law's set: the checker's replays (the method-sugar receiver
   * replay re-running a closure body) stay single-report while a genuine
   * second site still speaks.
   */
  readonly twinWriteRefused = new Set<number>();

  /**
   * Open a restore journal over the current `assignedFlow` (the loop's entry
   * state). Paired with `popAssignedFlowJournal` at the loop's exit.
   */
  pushAssignedFlowJournal(): void {
    this.assignedFlowJournals.push({ entry: this.assignedFlow, ids: [] });
  }

  /**
   * Close the innermost restore journal: retract the body's journaled
   * additions from the entry set (the journal holds only ids the entry state
   * lacked) and make the entry state the live flow again.
   */
  popAssignedFlowJournal(): void {
    const frame = this.assignedFlowJournals.pop()!;
    const entry = frame.entry;
    for (let i = frame.ids.length - 1; i >= 0; i--) entry.delete(frame.ids[i]!);
    this.assignedFlow = entry;
  }

  // ------------------------------------------------------------------
  // Statement checking
  // ------------------------------------------------------------------

  checkStmt(stmt: Stmt): RhoType {
    switch (stmt.kind) {
      case "LetStmt":
        return this.checkLetStmt(stmt);
      case "AssignStmt":
        return this.checkAssignStmt(stmt);
      case "WhileStmt":
        return this.checkWhileStmt(stmt);
      case "ForStmt":
        return this.checkForStmt(stmt);
      case "ReturnStmt":
        return this.checkReturnStmt(stmt);
      case "BreakStmt":
        return this.checkBreakStmt(stmt);
      case "ContinueStmt":
        return this.checkContinueStmt(stmt);
      case "DeferStmt":
        return this.checkDeferStmt(stmt);
      case "ExprStmt": {
        // The await position law: an expression statement's whole expression
        // (optionally under '?') may be an await of an async fn or async
        // extern call. The pre-approval is the checker's record of the
        // position; checkAwait refuses an await anywhere else.
        this.noteAwaitStatementShape(stmt.expr);
        const type = this.checkExpr(stmt.expr, undefined);
        return type;
      }
    }
  }

  /**
   * `defer <statement>;` — the deferred action for the enclosing block. The
   * inner statement checks right here, in the scope the `defer` sits in: its
   * operands resolve against the names visible at the defer, and the values
   * they answer at that point are the values every exit replay sees (the
   * Go law — the arguments evaluate at the `defer`). The checker admits two
   * statement forms — a call and an assignment; a `let`, a loop or a control
   * transfer has no action the block's exits could replay. Two capture laws
   * round the form off: a unit-typed operand has nothing the frame can hold
   * (the call would re-run at every exit), and a call whose trailing
   * arguments come from parameter defaults would evaluate those defaults at
   * the exits, not at the defer — both refuse, naming the fix.
   */
  checkDeferStmt(stmt: DeferStmt): RhoType {
    // The defer law holds per wasm frame; an async fn's suspension ends the
    // step's frame and the resumption runs in a new one, so a registration
    // made before an await would neither fire on time nor carry its captured
    // operands across. Refused until the state machine carries its own defer
    // replay through the frame.
    if (this.fnCtx?.sig?.async === true) {
      this.error(
        "'defer' has no form inside an async fn — a suspension ends the step's frame, so the registration would neither fire at the completion nor keep its captured operands; run the effect before the await or inside the completion's continuation",
        stmt.span,
        "E0316",
      );
      return this.ctx.unit;
    }
    const inner = stmt.stmt;
    let call: CallExpr | undefined;
    if (inner.kind === "ExprStmt") {
      if (inner.expr.kind !== "CallExpr") {
        this.error(
          "a defer carries a call or an assignment — its action runs at every exit of the enclosing block; a bare expression has nothing to replay",
          inner.expr.span,
          "E0208",
          {
            help: "write the effect as a call ('defer log.close();') or an assignment ('defer count = saved;')",
          },
        );
        return this.ctx.unit;
      }
      call = inner.expr;
    }
    this.checkStmt(inner);

    if (call !== undefined) {
      const fills = this.defaultArgs.get(call) ?? [];
      if (fills.length > 0) {
        this.error(
          "a deferred call carries every argument explicitly — trailing parameters answered by defaults would evaluate those defaults at the exits, not at the defer",
          call.span,
          "E0208",
          {
            help: "write the defaults out at the defer ('defer f(a, b);') or hoist the call into a closure value first",
          },
        );
      }
    }

    // The capture law: every operand the exits would replay must be a value
    // the frame can hold. A unit-typed operand has no storage — replaying the
    // statement would re-run the operand's computation at every exit instead
    // of the captured answer.
    const operands: Expr[] = [];
    if (call !== undefined) {
      if (call.callee.kind === "FieldExpr") operands.push((call.callee as FieldExpr).object);
      operands.push(...call.args);
    } else {
      const assign = inner as AssignStmt;
      if (assign.target.kind === "FieldTarget") operands.push(assign.target.object);
      if (assign.target.kind === "IndexTarget") {
        operands.push(assign.target.object);
        operands.push(...assign.target.indices);
      }
      operands.push(assign.value);
    }
    for (const operand of operands) {
      const t = this.typeOf.get(operand);
      if (t === undefined) continue;
      if (t.kind === "prim" && t.name === "unit") {
        this.error(
          "a defer's operands are captured at the defer and replayed at every exit — a unit-typed operand has nothing to capture, so the call would run twice",
          operand.span,
          "E0208",
          {
            help: "hoist the unit computation into a binding before the defer ('let u = g(); defer f(u);') — the call then runs once, at the let",
          },
        );
      }
    }
    return this.ctx.unit;
  }

  checkLetStmt(stmt: LetStmt): RhoType {
    if (stmt.pattern !== undefined) {
      return this.checkLetElseStmt(stmt);
    }
    if (stmt.destructure !== undefined) {
      return this.checkDestructuringLet(stmt, stmt.destructure);
    }
    const annotated = stmt.type !== undefined ? this.resolveTypeExpr(stmt.type) : undefined;

    // Deferred initialization (`let x: T;`): the binding starts unassigned.
    // The parser guarantees an annotation (it reports one when missing), and
    // the `init` field's unit placeholder never reaches this path.
    if (stmt.deferred === true) {
      const bindingType = annotated ?? { kind: "error" as const };
      this.localTypes.set(stmt, bindingType);
      this.declareLocal(stmt.name, bindingType, stmt.isMut, stmt.nameSpan, stmt, true);
      return this.ctx.unit;
    }

    // The await position law: the initializer's whole expression (optionally
    // under '?') may be an await in an async fn's body. The pre-approval
    // lands before the initializer checks, so checkAwait sees the recorded
    // position when it walks the await node.
    this.noteAwaitStatementShape(stmt.init);
    const initType = this.checkExpr(stmt.init, annotated);
    const bindingType = annotated ?? initType;
    if (annotated !== undefined) {
      // The written annotation is where the expectation comes from; a
      // mismatch notes it, so the report shows both places in one look.
      this.unify(
        initType,
        annotated,
        stmt.init.span,
        `initializing '${stmt.name}'`,
        stmt.init,
        stmt.type !== undefined
          ? { span: stmt.type.span, message: `expected '${typeName(annotated)}' because of this annotation` }
          : undefined,
      );
    }
    this.localTypes.set(stmt, bindingType);
    this.declareLocal(stmt.name, bindingType, stmt.isMut, stmt.nameSpan, stmt);
    // The async census: the binding's id maps to its node, so the body-end
    // plan knows which slots the save must skip (moved by a capture or an
    // await) and which futures this body bound.
    this.noteAsyncLetBinding(stmt, this.scope[this.scope.length - 1]!.get(stmt.name)!);
    // The unboxed-twin mark: an initializer that is an index read over an
    // array whose elements store inline handed the binding a fresh boxed
    // twin (the `s` get's own allocation), so every field/place write through
    // the binding — and every mut-method call on it — is the lost write E0218
    // refuses. The read's spelling rides the mark — the refusal's message and
    // its round-trip fix name it.
    const declaredLet = this.lookupLocalInCurrentScope(stmt.name);
    if (declaredLet !== undefined) {
      const twinFrom = this.unboxedTwinReadSpell(stmt.init);
      if (twinFrom !== undefined) this.markUnboxedTwin(declaredLet, twinFrom, "indexRead");
    }
    // A slice binding inherits the view's owner scope, so every later
    // re-slice or copy through it compares against the ROOT owner's scope
    // (the outlives law holds through the whole view chain, not just one
    // hop). A fresh `let` never refuses here: the declaring scope contains
    // the statement, and any value-channel crossing inside the initializer
    // (an if/else value, a match value, a bare block, a loop break handing
    // a deeper-rooted view outward) already refused at the expression
    // itself — `refuseSliceValueEscape` and the break-value law — so the
    // recorded owner scope is never deeper than this binding's own.
    if (isSlice(bindingType)) {
      const declared = this.lookupLocalInCurrentScope(stmt.name);
      const info = this.sliceViewInfo(stmt.init);
      if (declared !== undefined && info !== undefined) {
        declared.sliceOwnerScope = info.scope;
        // The whole root set, unions included: an `if` value's arms may
        // root at different owners, and the slice-return law must see the
        // same facts the expression spelling shows it (a view rooted at
        // any of this function's parameters is returnable whichever arm
        // produced it).
        if (info.roots.length > 0) declared.sliceRootOwners = [...info.roots];
      }
    }
    return this.ctx.unit;
  }

  /** The current scope's own binding for `name`, ignoring outer scopes. */
  lookupLocalInCurrentScope(name: string): LocalVar | undefined {
    return this.scope[this.scope.length - 1]!.get(name);
  }

  /**
   * `let PATTERN = EXPR else { BLOCK };` — the early-exit binding. The
   * pattern must be REFUTABLE (the same law `if let` and `while let` keep:
   * an irrefutable one makes the else dead, and the plain `let` is the honest
   * spelling), the expression evaluates once, and on a match the pattern's
   * bindings enter the ENCLOSING block — declared into the current scope,
   * with the statement's own mutability (`let mut Some(x) = ...` declares a
   * writable `x`, the destructuring-let law) and available to every
   * following statement exactly like an ordinary `let`'s. On a miss the else
   * block runs with the bindings absent from scope — it is checked BEFORE
   * the declaration, so a use of a binding name inside it is the ordinary
   * undefined-variable report — and it must always leave: a `return`, a
   * `break`/`continue`, an `unreachable` trap, or another provably
   * never-returning shape. Normal completion of the block is refused: the
   * statement after a let-else runs only on the match path, so a fall-out
   * else would silently bind nothing.
   *
   * The lowerer replays the dispatch through the ordinary match machinery
   * (the same `patternInfo` entries a match arm's tests read), so the sugar
   * adds no new move, drop or RC shape.
   */
  checkLetElseStmt(stmt: LetStmt): RhoType {
    const pattern = stmt.pattern!;
    // No annotation, no deferred form: the parser refuses both spellings,
    // and the initializer is the scrutinee the pattern matches against.
    const scrutineeType = this.checkExpr(stmt.init, undefined);
    let sawPatternError = false;
    if (scrutineeType.kind === "error") {
      // The scrutinee already failed; resolve the pattern loosely so the
      // rest of the block still checks.
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
      sawPatternError = true;
    } else if (!isMatchableScrutinee(scrutineeType)) {
      this.error(
        `'let ... else' scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        stmt.init.span,
        "E0216",
      );
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
      sawPatternError = true;
    } else {
      const before = this.diagnostics.length;
      const resolved = this.resolvePattern(pattern, scrutineeType, false);
      this.patternInfo.set(pattern, resolved);
      // A pattern error already reported leaves the irrefutability check
      // unrun — one refusal per pattern, the same law the match arms keep.
      if (this.diagnostics.length > before) {
        sawPatternError = true;
      } else if (patternIsIrrefutable(resolved, scrutineeType)) {
        this.error(
          `'let ... else' pattern is irrefutable: it matches every value of '${typeName(scrutineeType)}', so the 'else' block can never run; bind with 'let' instead`,
          pattern.span,
          "E0216",
        );
        sawPatternError = true;
      }
    }

    // The else block: checked in the enclosing scope (the pattern's bindings
    // do not exist here — that is the form's point), with the pre-statement
    // flow: whatever it assigns dies with it, because it always leaves. No
    // expected type: the block's value is never observed (it must leave), so
    // a value tail is nobody's error — the divergence law below is the one
    // word on the block's completion.
    const flowBefore = new Set(this.assignedFlow);
    const savedLoose = this.loosePatternBindings;
    this.checkBlock(stmt.elseBlock!, undefined, "'let ... else' block");
    this.loosePatternBindings = savedLoose;
    if (!this.blockAlwaysLeaves(stmt.elseBlock!)) {
      this.error(
        "the 'else' block of a 'let ... else' must always leave: end it with a 'return', a 'break' or 'continue', or an 'unreachable' trap — falling out of the block would run on with no bindings bound",
        stmt.elseBlock!.span,
        "E0216",
      );
    }
    this.assignedFlow = flowBefore;

    // The bindings enter the enclosing block: declared into the CURRENT
    // scope, with the statement's mutability, exactly an ordinary `let`'s
    // seat. A pattern the checker failed to resolve declares nothing; the
    // written names get the dropped-bindings context for the rest of the
    // enclosing block, so every use of one is attributed to the earlier
    // error (the same honesty rules the destructuring let keeps).
    const resolved = this.patternInfo.get(pattern)!;
    const rawNames = new Set<string>();
    this.rawPatternNames(pattern, rawNames);
    if (sawPatternError && resolved.kind === "wildcard" && rawNames.size > 0) {
      const reason =
        scrutineeType.kind === "error"
          ? "the 'let ... else' scrutinee failed to check"
          : "this pattern failed to resolve";
      this.loosePatternBindings = {
        names: rawNames,
        reason,
        binding: "the pattern",
        span: pattern.span,
      };
      return this.ctx.unit;
    }
    if (!sawPatternError) {
      this.declarePatternBindings(resolved, pattern.span, stmt.isMut);
    } else if (!(resolved.kind === "wildcard")) {
      // A reported pattern (irrefutable or mis-shaped) still declares what
      // resolved, so the block's uses read as bindings rather than bare
      // undefined walls — the same recovery the if-let's branches keep.
      this.declarePatternBindings(resolved, pattern.span, stmt.isMut);
    }
    return this.ctx.unit;
  }

  /**
   * Whether a `let ... else` block provably leaves on every path: a control
   * transfer statement, an expression statement or tail that statically
   * diverges (a branch pair that both diverge, a break-less `loop`, a match
   * whose every arm diverges), or an `unreachable` trap call — the builtin
   * the checker records with its never-returning kind while it checked the
   * block. A call to a user function that always returns is NOT the proof:
   * the analysis is local, so the block's writer spells the exit.
   */
  blockAlwaysLeaves(block: BlockExpr): boolean {
    for (const s of block.stmts) {
      if (
        s.kind === "ReturnStmt" ||
        s.kind === "BreakStmt" ||
        s.kind === "ContinueStmt"
      ) {
        return true;
      }
      if (s.kind === "ExprStmt" && this.exprAlwaysLeaves(s.expr)) return true;
    }
    return block.tail !== undefined && this.exprAlwaysLeaves(block.tail);
  }

  exprAlwaysLeaves(expr: Expr): boolean {
    if (exprDiverges(expr)) return true;
    return expr.kind === "CallExpr" && this.builtinCalls.get(expr)?.kind === "unreachable";
  }

  /**
   * `let (a, b) = t;`: the initializer must be a tuple with exactly as many
   * elements as the pattern binds. The bindings' mutability is the STATEMENT's
   * (`let mut (a, b)` declares writable names — the tuple itself stays an
   * immutable value; the binding is the mutability, exactly `let mut x`'s
   * law). The `let` statement's recorded local type is the tuple itself,
   * which is what the lowerer reads to load each element out of the
   * initializer value.
   *
   * When the tuple never materializes (the initializer failed to check, the
   * annotation failed to resolve, or the value is not a tuple), NO binding is
   * declared and later uses would read as bare `undefined variable` walls.
   * The written pattern names exactly the bindings that were lost, so the
   * dropped-bindings context is installed for the rest of the enclosing
   * block: an undefined use of one of those names — read or assignment
   * target — is attributed to the earlier error, the same honesty rules the
   * match and `if let` shapes follow. A matched tuple with an arity mismatch
   * still declares its bindings, so there is nothing to attribute.
   */
  checkDestructuringLet(stmt: LetStmt, pat: DestructurePattern): RhoType {
    const annotated = stmt.type !== undefined ? this.resolveTypeExpr(stmt.type) : undefined;
    const initType = this.checkExpr(stmt.init, annotated);
    let tupleT = annotated ?? initType;
    if (annotated !== undefined) {
      this.unify(initType, annotated, stmt.init.span, `initializing destructuring pattern`);
    }
    if (!(tupleT.kind === "struct" && tupleT.def.isTuple)) {
      if (tupleT.kind !== "error") {
        this.error(
          `destructuring requires a tuple value, found '${typeName(tupleT)}'`,
          stmt.init.span,
          "E0216",
        );
      }
      tupleT = { kind: "error" };
    }
    const def = tupleT.kind === "struct" && tupleT.def.isTuple ? tupleT.def : undefined;
    if (def !== undefined && pat.elems.length !== def.fields.length) {
      this.error(
        `pattern binds ${pat.elems.length} name(s), but '${typeName(tupleT)}' has ${def.fields.length} field(s)`,
        pat.span,
        "E0216",
      );
    }
    this.localTypes.set(stmt, tupleT);
    if (def !== undefined) {
      this.declareDestructureElems(pat.elems, def, stmt.isMut);
    } else {
      // Attribution: the written pattern binds names nothing declared. The
      // reason names the error that ate the tuple — the earliest failure,
      // so the causal sentence points at the true root.
      const droppedNames = new Set<string>();
      this.rawDestructureNames(pat, droppedNames);
      if (droppedNames.size > 0) {
        const reason =
          initType.kind === "error"
            ? "the destructuring 'let' initializer failed to check"
            : annotated !== undefined && annotated.kind === "error"
              ? "the destructuring 'let' annotation failed to resolve"
              : "the destructuring 'let' value is not a tuple";
        this.loosePatternBindings = { names: droppedNames, reason, binding: "the pattern", span: pat.span };
      }
    }
    return this.ctx.unit;
  }

  /**
   * Declare the (possibly nested) bindings of a destructuring pattern against
   * the tuple def it matches, with the statement's own mutability (`let mut
   * (a, b)` declares writable names; the `for` loop's `mutVars` rides the
   * same parameter). A mutable destructured binding carries no letStmt link,
   * so it is never boxed: a closure capture of one is refused at the capture
   * (see noteLocalUse) instead of silently losing writes.
   */
  declareDestructureElems(elems: DestructureElem[], def: StructDef, mutable = false): void {
    elems.forEach((elem, i) => {
      const slotType =
        i < def.fields.length ? def.fields[i]!.type : { kind: "error" as const };
      if (elem.kind === "name") {
        if (elem.wildcard) return;
        this.declareLocal(elem.name, slotType, mutable, elem.nameSpan);
        return;
      }
      if (slotType.kind === "struct" && slotType.def.isTuple) {
        const sub = slotType.def;
        if (elem.pattern.elems.length !== sub.fields.length) {
          this.error(
            `pattern binds ${elem.pattern.elems.length} name(s), but '${typeName(slotType)}' has ${sub.fields.length} field(s)`,
            elem.span,
            "E0216",
          );
        }
        this.declareDestructureElems(elem.pattern.elems, sub, mutable);
        return;
      }
      if (slotType.kind !== "error") {
        this.error(
          `cannot destructure '${typeName(slotType)}'; only tuples nest in a destructuring pattern`,
          elem.span,
          "E0216",
        );
      }
    });
  }

  /**
   * The diagnostic for a write to an immutable binding, with the mechanical
   * next step. A `let` binding is made assignable by changing its own
   * declaration; a parameter or a `for` variable is immutable by law, so the
   * fix is a fresh `let mut` binding.
   */
  immutableAssignHint(name: string, local: LocalVar, what = ""): string {
    const base = `cannot assign to ${what}immutable variable '${name}'`;
    if (local.letStmt !== undefined) {
      return `${base}; change its declaration to 'let mut ${name}'`;
    }
    return `${base}; parameters and 'for' variables are immutable — introduce a 'let mut' binding`;
  }

  /**
   * The type of a place chain's expression, for the mutability law's walk:
   * the typeOf table when the statement already checked the subexpression,
   * else the static answer — a binding's declared type at the root, the
   * field's declared type at a field step, the element type at a constant
   * fixed-array index step (a heap `Array` index step answers the element
   * type at any index — the runtime bounds check is the get site's own law,
   * not the walk's). The mutability check runs BEFORE the statement checks
   * any subexpression, so the table alone answers "undefined" for exactly
   * the chains this walk exists to descend.
   */
  chainTypeOf(expr: Expr): RhoType | undefined {
    const recorded = this.typeOf.get(expr);
    if (recorded !== undefined) return recorded;
    if (expr.kind === "IdentExpr") {
      return this.lookupLocal(expr.name)?.type;
    }
    if (expr.kind === "FieldExpr") {
      const objType = this.chainTypeOf(expr.object);
      if (objType?.kind === "struct") {
        // A packed-struct view: the elem's fields are the place chain's
        // types (a write `v.f = e` lands in the borrowed region).
        if (objType.def.view !== undefined && objType.def.view.elem.kind === "struct") {
          return fieldAt(objType.def.view.elem.def, expr.field)?.type;
        }
        return fieldAt(objType.def, expr.field)?.type;
      }
      return undefined;
    }
    if (expr.kind === "IndexExpr") {
      const objType = this.chainTypeOf(expr.object);
      if (objType !== undefined && isFixArray(objType) && expr.indices.length === 1) {
        const first = expr.indices[0]!;
        const lit = first.kind === "IntLitExpr" ? Number(first.value) : undefined;
        if (lit !== undefined && lit >= 0 && lit < objType.def.fixArray!.n) {
          return objType.def.fixArray!.elem;
        }
      }
      if (objType !== undefined && objType.kind === "array") {
        return objType.elem;
      }
    }
    return undefined;
  }

  /**
   * Whether an `Array`'s element read through an index step names a PLACE the
   * field-assignment law can write through: the slot holds a pointer to a
   * shared heap object — a plain struct (tuples included; their own
   * immutability law answers the write) or another `Array`, which the next
   * index step descends into. A value struct cannot sit in an `Array` slot
   * (the E0220 element law refuses it), and scalar, string and enum element
   * reads come back by value — temporaries with no place to write through.
   */
  isIndexedPlaceElem(t: RhoType): boolean {
    if (t.kind === "array") return true;
    return t.kind === "struct" && t.def.value !== true;
  }

  // ------------------------------------------------------------------
  // The unboxed-element twin write law (E0218)
  // ------------------------------------------------------------------

  /**
   * The spelled array read `init` is, when it hands out an unboxed-element
   * array's fresh boxed twin: the index sugar (`a[i]`) and its exact method
   * spellings (`a.get(i)`, `a.getUnchecked(i)` — the docs' law: each lowers
   * to the builtin the other carries) over a receiver whose array type
   * carries the minted unboxed-element tag (`def.unboxedArrayTag`, set at the
   * one choke point every spelled `Array[S]` resolves through). Undefined for
   * every other initializer: a boxed-array read hands out the shared element
   * object the slot points at (a write through it is real), a value-struct
   * array read hands out the group copy the value law keeps (the copy is the
   * honest value semantic), a pop hands out the retired element's OWN boxed
   * value — its slot is beyond the new length, unreachable, so the binding
   * is the value's only home and a write through it is the ordinary
   * owned-object write — and any other source is no twin.
   */
  unboxedTwinReadSpell(init: Expr): string | undefined {
    let recv: Expr;
    let index: Expr | undefined;
    if (init.kind === "IndexExpr") {
      if (init.indices.length !== 1) return undefined;
      recv = init.object;
      index = init.indices[0]!;
    } else if (
      init.kind === "CallExpr" &&
      init.callee.kind === "FieldExpr" &&
      init.args.length === 1 &&
      (init.callee.field === "get" || init.callee.field === "getUnchecked")
    ) {
      recv = init.callee.object;
      index = init.args[0]!;
    } else {
      return undefined;
    }
    const t = this.chainTypeOf(recv);
    if (t === undefined || t.kind !== "array" || t.elem.kind !== "struct") return undefined;
    if (t.elem.def.unboxedArrayTag === undefined) return undefined;
    // The read's spelling, index form canonical (`a.get(0)` reads as `a[0]`):
    // the refusal's message and its round-trip fix quote it.
    return `${this.spellPlaceForMessage(recv)}[${this.spellIndexForMessage(index)}]`;
  }

  /**
   * A place-shaped spelling of an expression for the twin-write messages:
   * identifier and field chains with the index steps' own spellings (a
   * literal index spelled as written, a named binding as its name, any other
   * index arithmetic as `i` — the message names the array the read ran over,
   * not the arithmetic). Every other head falls back to the chain-head voice.
   */
  spellPlaceForMessage(e: Expr): string {
    if (e.kind === "IdentExpr") return e.name;
    if (e.kind === "FieldExpr") return `${this.spellPlaceForMessage(e.object)}.${e.field}`;
    if (e.kind === "IndexExpr") {
      const idx = e.indices.map((c) => this.spellIndexForMessage(c)).join(", ");
      return `${this.spellPlaceForMessage(e.object)}[${idx}]`;
    }
    if (e.kind === "CallExpr") return `${this.spellPlaceForMessage(e.callee)}()`;
    return this.spellExprHead(e);
  }

  /** An index position's spelling: the literal's digits, a binding's name, else `i`. */
  spellIndexForMessage(e: Expr): string {
    if (e.kind === "IntLitExpr") return String(Number(e.value));
    if (e.kind === "IdentExpr") return e.name;
    return "i";
  }

  /**
   * Set the twin mark a qualifying source just handed `local`: the origin
   * place's spelling (`"a[0]"` for a read, the iterable `"a"` for a loop
   * bind) plus which shape set it. The loop-index field resets — only a
   * `"forBind"` mark carries one, set right after by the bind's own marker.
   */
  markUnboxedTwin(local: LocalVar, from: string, origin: "indexRead" | "forBind"): void {
    local.unboxedTwinFrom = from;
    local.unboxedTwinOrigin = origin;
    delete local.unboxedTwinLoopIndex;
  }

  /** Clear the twin mark: a whole-binding assignment of any other value. */
  clearUnboxedTwin(local: LocalVar): void {
    delete local.unboxedTwinFrom;
    delete local.unboxedTwinOrigin;
    delete local.unboxedTwinLoopIndex;
  }

  /**
   * The `for` loop's element-bind mark: over an unboxed-element ARRAY the
   * loop's per-iteration read is the same boxing read `a[i]` is (the same
   * `s` get, the bind owning a fresh struct each round), so the bind is a
   * twin like the spelled read's. Only the Array iterable marks — a slice
   * view's element read boxes too, but the view's element is no place, and
   * the in-place fix the refusal names has no spelling there, so the slice
   * bind stays silent (zero false positives first). A non-array element
   * type, a range header, any unjudgeable iterable: no mark.
   */
  markUnboxedTwinForBind(
    local: LocalVar,
    elemType: RhoType,
    iterable: ForIterable,
    indexName: string | undefined,
  ): void {
    if (iterable.kind !== "expr") return;
    const t = this.chainTypeOf(iterable.expr);
    if (t === undefined || t.kind !== "array" || t.elem.kind !== "struct") return;
    if (t.elem.def.unboxedArrayTag === undefined) return;
    if (elemType.kind !== "struct" || elemType.def.unboxedArrayTag === undefined) return;
    this.markUnboxedTwin(local, this.spellPlaceForMessage(iterable.expr), "forBind");
    if (indexName !== undefined) local.unboxedTwinLoopIndex = indexName;
  }

  /**
   * The chain of field/index steps from a write target or a method-call
   * receiver down to its root binding, or undefined when the head is no
   * binding (a call result, a literal — never the twin's own words).
   */
  twinChainRoot(chain: Expr): { root: IdentExpr; steps: Expr[] } | undefined {
    const steps: Expr[] = [];
    let cursor: Expr = chain;
    while (cursor.kind === "FieldExpr" || cursor.kind === "IndexExpr") {
      steps.push(cursor);
      cursor = cursor.object;
    }
    if (cursor.kind !== "IdentExpr") return undefined;
    return { root: cursor as IdentExpr, steps };
  }

  /**
   * Whether the chain `steps` (outermost first, from `twinChainRoot`) stays
   * inside the twin's OWN words, walked inward from the local's type:
   *
   * - every step must stay inside the twin's OWN words — a scalar or
   *   half-width field, a value-struct field's members, an inline enum's
   *   slot words, a fixed-array field's members — for the write or the
   *   mut-method call to be lost (the element's copy of those words never
   *   changes);
   * - a descent THROUGH a heap-typed field shares the pointee instead: the
   *   twin's handle word is a dup'd reference to the same object the
   *   element's slot names, so a deeper write (`x.h.g = v`, `x.arr[i] = v`)
   *   or a mut call on the pointee (`x.h.grow()`) is real and visible
   *   through the array — the refusal never fires there;
   * - an unjudgeable chain (a shape the walk cannot type) stays silent
   *   too. Zero false positives is the law: fire only where the mutation
   *   provably lands in the twin alone.
   */
  twinChainIsOwnWords(local: LocalVar, steps: Expr[]): boolean {
    let addressed: RhoType = local.type;
    for (let k = steps.length - 1; k >= 0; k--) {
      const step = steps[k]!;
      if (step.kind === "FieldExpr") {
        if (addressed.kind !== "struct") return false;
        const field = fieldAt(addressed.def, step.field);
        if (field === undefined) return false;
        // Every chain step is an intermediate descent: a heap-typed one
        // reaches shared storage (the write's own field may be the twin's
        // word, but only when NO step before it is heap — a whole-field
        // write replaces the twin's copy, a handle word included).
        if (isHeap(field.type)) return false;
        addressed = field.type;
        continue;
      }
      // An index step: a fixed-array field's members are the twin's own
      // inline words; a heap `Array` step descends into the shared element
      // object; anything else is unjudgeable — stay silent.
      if (isFixArray(addressed)) {
        addressed = addressed.def.fixArray!.elem;
        continue;
      }
      return false;
    }
    return true;
  }

  /**
   * The in-place fix's indexed assignment for a `"forBind"` twin: with the
   * loop's index bind the place spells itself (`'a[i].x = v'`); without it
   * the fix also names the re-spelled header (`for mut i, v in a`) the
   * index bind rides.
   */
  twinForBindFix(local: LocalVar, tail: string, bindName: string): string {
    const from = local.unboxedTwinFrom!;
    const idx = local.unboxedTwinLoopIndex ?? "i";
    const assign = `${from}[${idx}]${tail} = v`;
    return local.unboxedTwinLoopIndex !== undefined
      ? `'${assign}'`
      : `'${assign}' — take the loop's index bind ('for mut i, ${bindName} in ${from}')`;
  }

  /**
   * The lost-write refusal for a field or place write through a twin local
   * (a binding whose value is an unboxed-element array's fresh boxed twin —
   * an index read's or a `for` bind's; see `unboxedTwinFrom`), or undefined
   * when the write is honest. The chain from the local to the written place
   * decides (`twinChainIsOwnWords`); the message names the twin's origin —
   * the index read with its round-trip place and explicit-copy escapes, the
   * loop bind with the in-loop indexed place and the clone escape.
   */
  unboxedTwinWriteRefusal(
    local: LocalVar,
    target: FieldTarget | IndexTarget,
  ): { message: string; downstream: false; code: string } | undefined {
    if (local.unboxedTwinFrom === undefined) return undefined;
    const chain = this.twinChainRoot(target.object);
    if (chain === undefined) return undefined;
    if (!this.twinChainIsOwnWords(local, chain.steps)) return undefined;
    const key = target.span.start;
    if (this.twinWriteRefused.has(key)) return undefined;
    this.twinWriteRefused.add(key);
    const name = chain.root.name;
    const from = local.unboxedTwinFrom;
    const tail = this.spellTargetTail(target);
    if (local.unboxedTwinOrigin === "forBind") {
      return {
        message:
          `cannot assign to '${name}${tail}': '${name}' is the loop bind over '${from}' — iterating an array whose element type stores inline boxes a fresh twin of each element (the same read '${from}[i]' is), so this write mutates the twin and the array's element never sees it — write the element in place (${this.twinForBindFix(local, tail, name)}), or mutate a clone ('let mut c = ${name}.clone();') when a scratch value is what you meant`,
        downstream: false,
        code: "E0218",
      };
    }
    return {
      message:
        `cannot assign to '${name}${tail}': '${name}' holds the boxed twin the index read '${from}' handed out — an array whose element type stores inline boxes a fresh element per read, so this write mutates the twin and the array's element never sees it — write the element in place ('${from}${tail} = v'), or bind an explicit copy ('let mut ${name} = ${from}.clone();') when a scratch value is what you meant`,
      downstream: false,
      code: "E0218",
    };
  }

  /**
   * The lost-write refusal for a MUT-METHOD call whose receiver resolves to
   * a twin local (or to a chain of the twin's own inline words — the same
   * walk the write law runs): the borrowed receiver is the twin's object and
   * a value receiver's write-back routes through the twin's own words, so
   * the callee's mutations die with the twin and the element never sees
   * them. The call site's mut-receiver place law (`mutReceiverPlaceError`)
   * has already passed — the receiver IS a mutable place; this law refuses
   * the place the mutation provably cannot outlive. The replay dedup rides
   * the write law's own set (the call's span start keys it, the same site
   * the replay re-runs).
   */
  unboxedTwinReceiverRefusal(recv: Expr, methodName: string, site: number): { message: string } | undefined {
    const chain = this.twinChainRoot(recv);
    if (chain === undefined) return undefined;
    const local = this.lookupLocal(chain.root.name);
    if (local === undefined) return undefined;
    if (local.unboxedTwinFrom === undefined) return undefined;
    if (local.moved) return undefined; // E0230 fired at the receiver read
    if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0215 fired at the read
    if (!this.twinChainIsOwnWords(local, chain.steps)) return undefined;
    if (this.twinWriteRefused.has(site)) return undefined;
    this.twinWriteRefused.add(site);
    const name = chain.root.name;
    const from = local.unboxedTwinFrom;
    if (local.unboxedTwinOrigin === "forBind") {
      const fix = this.twinForBindFix(local, ".x", name);
      return {
        message:
          `cannot call mut method '${methodName}()' on '${name}': '${name}' is the loop bind over '${from}' — iterating an array whose element type stores inline boxes a fresh twin of each element (the same read '${from}[i]' is), so the call's writes mutate the twin and the array's element never sees it — write the element in place (${fix}), or mutate a clone ('let mut c = ${name}.clone(); c.${methodName}();') when a scratch value is what you meant`,
      };
    }
    return {
      message:
        `cannot call mut method '${methodName}()' on '${name}': '${name}' holds the boxed twin the index read '${from}' handed out — an array whose element type stores inline boxes a fresh element per read, so the call's writes mutate the twin and the array's element never sees it — write the element in place ('${from}.x = v'), or mutate an explicit copy and store it back ('let mut c = ${from}.clone(); c.${methodName}(); ${from} = c;')`,
    };
  }

  /** The spelled chain under the write's root: `.g.a` for `p.g.a = v`, `.cells[i]` for an index target. */
  spellTargetTail(target: FieldTarget | IndexTarget): string {
    const rest = (e: Expr): string => {
      if (e.kind === "FieldExpr") {
        return `${e.object.kind === "IdentExpr" ? "" : rest(e.object)}.${e.field}`;
      }
      if (e.kind === "IndexExpr") {
        const idx = e.indices.map((c) => this.spellIndexForMessage(c)).join(", ");
        return `${e.object.kind === "IdentExpr" ? "" : rest(e.object)}[${idx}]`;
      }
      return "";
    };
    if (target.kind === "FieldTarget") return `${rest(target.object)}.${target.field}`;
    return `${rest(target.object)}[${target.indices.map((c) => this.spellIndexForMessage(c)).join(", ")}]`;
  }

  /**
   * The `undefined variable` answer for a name no binding holds, with the
   * attribution question already answered: when the enclosing construct's
   * dropped pattern bindings would have bound the name, the message carries
   * the causal sentence and the diagnostic is downstream of the earlier
   * error — a write through a name no pattern ever declared is derivative of
   * the same cause as the read `checkIdentExpr` attributes. Any other name
   * keeps the plain message.
   */
  undefinedBindingAnswer(name: string): { message: string; downstream: boolean } {
    const loose = this.loosePatternBindings;
    if (loose !== undefined && loose.names.has(name)) {
      return {
        message: `undefined variable '${name}'; ${loose.reason}, so ${loose.binding} did not bind '${name}' — fix that error first`,
        downstream: true,
      };
    }
    // The read side's did-you-mean law answers the write side too: the same
    // typo through an assignment target earns the same clause.
    return { message: `undefined variable '${name}'${this.suggestClause(name)}`, downstream: false };
  }

  /**
   * The refusal message for an assignment target, or undefined when the
   * write is allowed. An `undefined variable` answer carries its
   * `downstream` attribution alongside (see `undefinedBindingAnswer`); the
   * caller marks the diagnostic. An immutable-`let` root carries the
   * DECLARATION's span in `span` — the message's fix lives there — and the
   * caller raises at it instead of the assignment's own target span.
   */
  placeMutabilityError(
    target: AssignTarget,
    isPlainAssign = true,
  ): { message: string; downstream: boolean; code?: string; span?: Span } | undefined {
    if (target.kind === "VarTarget") {
      const local = this.lookupLocal(target.name);
      if (local === undefined) {
        // A constant names its compile-time value at every read; the name is
        // no place, so an assignment through it refuses with the const law's
        // own voice (a local shadow would have answered above).
        if (this.consts.has(target.name)) {
          return {
            message: `cannot assign to '${target.name}': '${target.name}' is a constant — constants are not addressable for writing; bind the value to a 'let mut' first`,
            downstream: false,
          };
        }
        return this.undefinedBindingAnswer(target.name);
      }
      // The initializing assignment of a deferred binding is allowed even on
      // a non-`mut` binding — exactly once: after this assignment the
      // ordinary immutable-variable law resumes (a second plain assignment
      // reaches the immutable error below). A compound assignment reads
      // first, so it is not an initialization and never lands here.
      if (
        isPlainAssign &&
        local.deferred &&
        !this.assignedFlow.has(local.id)
      ) {
        return undefined;
      }
      if (local.moved) {
        return { message: bindingMovedMessage(local, `cannot assign to '${target.name}'`), downstream: false };
      }
      // (A mut method's `self` binding is refused one step earlier, in
      // checkAssignStmt, so the borrowed view's never-moveable refusal
      // carries its own E0210 code.)
      if (this.capturedByActiveChain(local)) {
        // A write from inside a closure body is allowed only for `let mut`
        // variables, which box into a shared cell: both sides see the write.
        // The write is also the capture point, so record it into the env.
        // A mutable binding with no `let` statement (a destructured element,
        // a `mut` parameter) has no cell to box — refused, not lost.
        if (local.mutable) {
          if (this.refuseUnboxableMutableCapture(local, target.name, target.span)) return undefined;
          this.boxBinding(local);
          this.recordInto(
            this.captureRecorders.filter((r) => r.baseDepth > local.scopeIndex),
            local,
            this.captureOf(local, target.name),
          );
          return undefined;
        }
        return {
          message: `cannot assign to captured variable '${target.name}'; captures are immutable`,
          downstream: false,
        };
      }
      if (local.boxed) return undefined;
      if (!local.mutable) {
        // The immutable-`let` refusal's span is the DECLARATION — the
        // message's fix ("change its declaration to 'let mut x'") lives
        // there, so the diagnostic points where the edit goes.
        return {
          message: this.immutableAssignHint(target.name, local),
          downstream: false,
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      return undefined;
    }
    // Index assignment is the element write — the same write through the
    // binding a builtin mutator is (it lowers to `set`, but the law reads
    // the source: `a[0] = v` writes what `a` references). The root binding
    // must be `let mut` under the one mutability law: a `let` root refuses
    // with the E0217 voice, a non-binding root refuses as the lost-write
    // temporary, and a binding whose read already refused (`moved`, unassigned
    // deferred) stays silent here so the site keeps its one diagnostic.
    // Unlike the whole-binding and field laws there is no cell write to box:
    // the write lands in the shared object the binding references, so a
    // mutable captured binding needs no boxing.
    if (target.kind === "IndexTarget") {
      let object: Expr = target.object;
      while (object.kind === "FieldExpr" || object.kind === "IndexExpr") {
        object =
          object.kind === "FieldExpr"
            ? (object as FieldExpr).object
            : (object as IndexExpr).object;
      }
      if (object.kind !== "IdentExpr") {
        return {
          message: `receiver of an index write must be a mutable place: the indexed value is a fresh value whose only reference dies at the end of the statement, so the write would be silently lost — bind it first ('let mut a = <value>; a[i] = v;')`,
          downstream: false,
          code: "E0217",
        };
      }
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) {
        // A constant root: the object read answers (the static value), but
        // the WRITE through it has no place to land — the law refuses here,
        // not at the read.
        if (this.consts.has(name)) {
          return {
            message: `receiver of an index write must be a mutable place: '${name}' is a constant — constants are not addressable for writing — bind it first ('let mut a = ${name}; a[i] = v;')`,
            downstream: false,
            code: "E0217",
          };
        }
        return undefined; // the object read fires undefined-variable
      }
      if (local.moved) return undefined; // E0230 fires at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0215 fires at the read
      if (this.capturedByActiveChain(local) && !local.mutable) {
        return {
          message: `cannot write through captured variable '${name}' by index; captures are immutable`,
          downstream: false,
          code: "E0217",
        };
      }
      if (!local.mutable) {
        return {
          message: `receiver of an index write must be a mutable place: '${name}' is immutable, and an index write ('${name}[i] = v') writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
          downstream: false,
          code: "E0217",
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      // The unboxed-twin law, index-target shape: `x.cells[k] = v` (and the
      // bare `x[k] = v` over a user `Index` impl) writes the twin's own
      // words when every step between the root and the indexed place is
      // inline — refused like the field write it is.
      const twinIndex = this.unboxedTwinWriteRefusal(local, target);
      if (twinIndex !== undefined) return twinIndex;
      return undefined;
    }

    // Field assignment: walk down to the root variable whose mutability
    // decides whether the write is allowed at all; a root that is not a plain
    // variable is a temporary and can never be assigned through. An index
    // step is NOT a temporary when the element names a place: a fixed-array
    // step writes the array binding's own inline members (the E0221 literal
    // law proved the index a constant place), and a heap `Array` step whose
    // element is place-addressable (a plain struct or another Array) writes
    // through the shared element object the slot points at — the indexed
    // place, lowered as a borrowed element read. Every other index step (a
    // slice view's element, a scalar/string element read, a Map lookup) comes
    // back by value and stays a rejected temporary.
    let object: Expr = target.object;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        const objType = this.chainTypeOf((object as IndexExpr).object);
        if (objType !== undefined && (isFixArray(objType) || (objType.kind === "array" && this.isIndexedPlaceElem(objType.elem)))) {
          object = (object as IndexExpr).object;
          continue;
        }
      }
      break;
    }
    if (object.kind === "IdentExpr") {
      const local = this.lookupLocal((object as IdentExpr).name);
      if (local === undefined) {
        // A constant root of a field write: the read answers its value, the
        // write refuses — a constant is not addressable for writing.
        const constName = (object as IdentExpr).name;
        if (this.consts.has(constName)) {
          return {
            message: `cannot assign to a field of '${constName}': '${constName}' is a constant — constants are not addressable for writing — bind it first ('let mut p = ${constName}; ...')`,
            downstream: false,
            code: "E0217",
          };
        }
        return this.undefinedBindingAnswer((object as IdentExpr).name);
      }
      // A field write through a deferred binding READS the binding to reach
      // the field: before the initializing assignment it is the use error,
      // not the mutability one.
      if (local.deferred && !this.assignedFlow.has(local.id)) {
        return {
          message: `cannot use '${(object as IdentExpr).name}': it is not assigned yet — a 'let ${(object as IdentExpr).name}: ...' binding starts unassigned and reads only after its first assignment`,
          downstream: false,
        };
      }
      if (local.moved) {
        return {
          message: bindingMovedMessage(local, `cannot assign to a field of '${(object as IdentExpr).name}'`),
          downstream: false,
        };
      }
      if (this.capturedByActiveChain(local)) {
        if (local.mutable) {
          if (this.refuseUnboxableMutableCapture(local, (object as IdentExpr).name, target.span)) {
            return undefined;
          }
          this.boxBinding(local);
          this.recordInto(
            this.captureRecorders.filter((r) => r.baseDepth > local.scopeIndex),
            local,
            this.captureOf(local, (object as IdentExpr).name),
          );
          return undefined;
        }
        return {
          message: `cannot assign to a field through captured variable '${(object as IdentExpr).name}'; captures are immutable`,
          downstream: false,
        };
      }
      if (local.boxed) return undefined;
      if (!local.mutable) {
        return {
          message: this.immutableAssignHint((object as IdentExpr).name, local, "field of "),
          downstream: false,
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      // The unboxed-twin law (E0218): the root holds a fresh boxed twin an
      // unboxed-element array's index read handed out, and the chain to the
      // written place stayed inside the twin's own words — the write mutates
      // the twin alone and the element never sees it.
      const twinRefusal = this.unboxedTwinWriteRefusal(local, target);
      if (twinRefusal !== undefined) return twinRefusal;
      return undefined;
    }
    return { message: this.temporaryFieldTargetMessage(object), downstream: false };
  }

  /**
   * The walk stopped at a head that is no variable: whatever the chain reads,
   * it comes back by value, and a write through it would land in a temporary
   * that dies at the statement's end. The voice names WHAT the head is — a
   * call result, a literal, or an element read that is not a place (a slice
   * view's element, a scalar/string/enum element, a Map lookup) — so the fix
   * is mechanical. E0208, the assignment law's own family.
   */
  temporaryFieldTargetMessage(head: Expr): string {
    // The chain's true head: every field and index step peels off, so the
    // voice describes what the whole chain hangs from.
    let root = head;
    while (root.kind === "FieldExpr" || root.kind === "IndexExpr") {
      root = root.kind === "FieldExpr" ? (root as FieldExpr).object : (root as IndexExpr).object;
    }
    if (root.kind === "CallExpr") {
      const callee = (root as CallExpr).callee;
      const args = (root as CallExpr).args.length;
      const spelled =
        callee.kind === "IdentExpr"
          ? `${callee.name}(${args === 0 ? "" : "..."})`
          : `${this.spellExprHead(callee)}(${args === 0 ? "" : "..."})`;
      return `cannot assign to a field of a temporary value: '${spelled}' is a call result — the value dies at the end of this statement, so the write would be lost; bind the result to a 'let mut' binding first`;
    }
    if (
      root.kind === "IntLitExpr" ||
      root.kind === "FloatLitExpr" ||
      root.kind === "BoolLitExpr" ||
      root.kind === "CharLitExpr" ||
      root.kind === "StringLitExpr" ||
      root.kind === "StructLitExpr" ||
      root.kind === "ArrayLitExpr" ||
      root.kind === "MapLitExpr" ||
      root.kind === "SetLitExpr" ||
      root.kind === "TupleExpr"
    ) {
      return "cannot assign to a field of a temporary value: a literal names no binding — the write would land in a temporary that dies at the end of this statement; bind the value to a 'let mut' first";
    }
    if (head.kind === "IndexExpr") {
      const baseType = this.chainTypeOf((head as IndexExpr).object);
      if (baseType !== undefined && isSlice(baseType)) {
        return "cannot assign to a field of a temporary value: a slice view's element read comes back by value — the view borrows its owner and hands out no place to write through; bind the element to a 'let mut' first ('let mut e = s[i]; e.f = v;')";
      }
      return "cannot assign to a field of a temporary value: the element read comes back by value, not as a place — an index step writes through only over a 'let mut' Array binding whose elements are structs or Arrays (or a field chain over one); bind the element to a 'let mut' first";
    }
    return "cannot assign to a field of a temporary value";
  }

  /** A short spelling of a chain head for diagnostics that name one. */
  spellExprHead(expr: Expr): string {
    if (expr.kind === "IdentExpr") return expr.name;
    if (expr.kind === "FieldExpr") return `${this.spellExprHead(expr.object)}.${expr.field}`;
    if (expr.kind === "IndexExpr") return `${this.spellExprHead(expr.object)}[...]`;
    if (expr.kind === "CallExpr") {
      const args = expr.args.length;
      return `${this.spellExprHead(expr.callee)}(${args === 0 ? "" : "..."})`;
    }
    if (expr.kind === "PathExpr") {
      const segs = expr.segments.join(".");
      return segs.length > 0 ? segs : "the path";
    }
    return "the expression";
  }

  checkAssignStmt(stmt: AssignStmt): RhoType {
    // The await position law: the whole right side (optionally under '?')
    // may be an await in an async fn's body — a plain binding target only
    // (a field or index target has no async write shape in the first cut).
    if (stmt.target.kind === "VarTarget") {
      this.noteAwaitStatementShape(stmt.value);
    } else {
      this.noteAwaitStatementShape({ kind: "ErrorExpr", span: stmt.value.span });
    }
    // A compound assignment READS the current value: on an unassigned
    // deferred binding that is a use before the first assignment — checked
    // before the mutability law, whose immutable message would point at the
    // wrong rule.
    if (stmt.target.kind === "VarTarget") {
      const local = this.lookupLocal(stmt.target.name);
      if (
        local !== undefined &&
        stmt.op !== "=" &&
        local.deferred &&
        !this.assignedFlow.has(local.id)
      ) {
        // The compound form reads the binding; the unassigned read records
        // false like any other (hover states the error here too).
        this.flow.record(stmt.target.span.start, false);
        this.error(
          `cannot ${stmt.op} '${stmt.target.name}': it is not assigned yet — a compound assignment reads the binding, and a 'let ${stmt.target.name}: ...' binding reads only after its first plain assignment`,
          stmt.target.span,
          "E0215",
        );
        const shiftDead = stmt.op === "<<=" || stmt.op === ">>=";
        this.checkExpr(stmt.value, shiftDead ? undefined : local.type);
        return this.ctx.unit;
      }
    }

    // A mut method's `self` is a mutable but NEVER moveable binding: the
    // borrowed slot is the caller's, so a whole-binding write (which would
    // overwrite the caller's reference cell) is refused with its own family
    // code. Field writes (`self.n = ...`) are the supported mutation surface;
    // `self` is never deferred and never moved (its capture is refused), so
    // this pre-check is the whole law. The carriers the design DOES rebind
    // fall through: a value struct's or inline enum's self (the group
    // members are the method's own copies; the final members ride the
    // signature's extra results back out), and a heap enum's self when the
    // assigned value CONSTRUCTS a variant — the replace releases the old
    // payloads and writes the new variant through the same heap slot. Any
    // other whole-self shape (a general value, a call result) refuses with
    // the construct-a-variant fix.
    if (stmt.target.kind === "VarTarget") {
      const recv = this.lookupLocal(stmt.target.name);
      if (recv !== undefined && recv.isMutSelfRecv === true) {
        const group = isValueStruct(recv.type) || isInlineEnum(recv.type);
        if (!group && recv.type.kind === "enum") {
          // The boxed enum's whole-variant replace: the value checks FIRST
          // (an enum constructor call registers itself as it checks), then
          // the law admits exactly the constructor spellings — the replace
          // writes the variant through the borrowed pointer in place.
          const valueType = this.checkExpr(stmt.value, recv.type);
          this.unify(valueType, recv.type, stmt.value.span, "assigning to 'self'", stmt.value);
          // The constructor spellings: the payload-carrying call
          // (`Machine.Run([...])`) and the payload-free variant path
          // (`Machine.Idle`) — both register themselves as they check.
          const ctorForm =
            (stmt.value.kind === "CallExpr" || stmt.value.kind === "PathExpr") &&
            this.enumCtors.has(stmt.value);
          if (!ctorForm) {
            this.error(
              `cannot assign a computed value to 'self' inside a mut method: the whole-variant replace writes through the borrowed pointer in place, so the new variant must be constructed here — write 'self = ${typeName(recv.type)}.V(...)' with the variant spelled (bind a computed payload to a local first, then construct)`,
              stmt.target.span,
              "E0217",
            );
          }
          return this.ctx.unit;
        }
        if (!group) {
          this.error(
            `cannot assign to 'self' inside a mut method: 'self' is the borrowed view of the caller's object and is never moveable — assign to a field instead ('self.n = ...')`,
            stmt.target.span,
            "E0217",
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
      }
    }

    const err = this.placeMutabilityError(stmt.target, stmt.op === "=");
    if (err !== undefined) {
      const diag = this.error(err.message, err.span ?? stmt.target.span, err.code);
      if (err.downstream && diag !== undefined) diag.downstream = true;
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }

    if (stmt.target.kind === "VarTarget") {
      const local = this.lookupLocal(stmt.target.name)!;
      if (stmt.op === "=") {
        // The field-path freeze's whole-binding law: a live view borrows a
        // field of this struct through the binding's own object, and the
        // assignment would move (or release) that object under the view.
        if (local.sliceFrozenPaths !== undefined && local.sliceFrozenPaths.size > 0) {
          this.error(
            `cannot assign to '${stmt.target.name}': a field-path slice view is live over its fields — the binding cannot move while a view borrows a field; wait for the view's scope to end`,
            stmt.target.span,
            "E0222",
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        const valueType = this.checkExpr(stmt.value, local.type);
        this.unify(valueType, local.type, stmt.value.span, `assigning to '${stmt.target.name}'`, stmt.value);
        // The unboxed-twin mark follows the value: another index read over a
        // qualifying array is another twin (the mark holds), any other value
        // — a place the write could reach, a clone, anything unjudgeable —
        // clears it, so the write law never fires past its proof.
        const twinFrom = this.unboxedTwinReadSpell(stmt.value);
        if (twinFrom !== undefined) this.markUnboxedTwin(local, twinFrom, "indexRead");
        else this.clearUnboxedTwin(local);
        // A view value never flows UP into an outer-scope binding (E0222):
        // the view's life is its creating scope — the scope that ends the
        // bytes binding's silence — and a binding declared outside this
        // block would carry the borrowed address past that end.
        if (valueType.kind !== "error" && isPackedView(valueType) && local.scopeIndex < this.scope.length - 1) {
          this.error(
            `cannot assign a '${typeName(valueType)}' view to '${stmt.target.name}': the view's life is the block that created it — the Bytes binding's silence ends at that block's exit, and an outer binding would carry the borrowed address past it — bind the view with a 'let' in the same block, or copy the fields out ('let x = view.field;')`,
            stmt.value.span,
            "E0222",
          );
          return this.ctx.unit;
        }
        // The outlives law, at the one binding shape that can break it: a
        // slice value bound into a binding whose scope is SHALLOWER than the
        // value's owner scope. The view would outlive the owner's scope and
        // dangle after the owner's slot drops — `let t: Slice[i32];` then
        // `t = xs[a..b];` inside a deeper block is the refused shape (E0222).
        // A `let` never reaches this (its binding lives in the statement's
        // own scope); call arguments never reach it (the callee's frame dies
        // inside the statement). The scope reads through `sliceViewInfo`, so
        // a call result's owner (the caller-scope law's recorded scope)
        // governs the comparison exactly as a slice expr's root does.
        if (isSlice(local.type)) {
          const info = this.sliceViewInfo(stmt.value);
          const ownerScope = info?.scope;
          if (ownerScope !== undefined && local.scopeIndex < ownerScope) {
            this.error(
              `this slice would outlive the region it views: '${stmt.target.name}' is declared outside the owner's scope, and the view holds no reference of its own — the owner drops at its scope end while '${stmt.target.name}' lives on. Declare the binding where the owner is in scope, or take the view inside that scope`,
              stmt.value.span,
              "E0222",
            );
          }
          // The root's move-hold follows the view chain's life: a legal
          // binding into THIS (possibly outer) frame keeps the root silenced
          // until this binding's scope ends, even when that outlives the
          // view's creating block — the shallowest live view decides when
          // the root wakes (`holdSliceMoveUntil`).
          if (info !== undefined) {
            for (const r of info.roots) this.holdSliceMoveUntil(r, local.scopeIndex);
          }
          // The binding now views the new value's owner chain; later
          // re-slices and copies compare against this scope, and the
          // slice-return law reads the same chain's root.
          if (ownerScope !== undefined) {
            local.sliceOwnerScope = ownerScope;
          }
          if (info !== undefined) {
            // The whole root set, unions included (the `let` initializer
            // records the same way): the slice-return law judges the
            // binding spelling by the expression spelling's facts.
            if (info.roots.length > 0) local.sliceRootOwners = [...info.roots];
          }
        }
        // The initializing assignment of a deferred binding: from here on the
        // binding reads on this path. (placeMutabilityError allowed exactly
        // this first write on a non-`mut` binding.) The target records
        // assigned: this very statement is the initialization the later
        // reads lean on.
        if (local.deferred) this.flow.record(stmt.target.span.start, true);
        // The one add to the live flow set. Under a loop's restore journal the
        // addition is journaled too — but only when it is real (the set lacked
        // the id) AND fresh (the loop's entry state lacked it): a body
        // assignment of an already-assigned binding must not retract the
        // entry state's own mark at the restore.
        const journal = this.assignedFlowJournals[this.assignedFlowJournals.length - 1];
        if (journal !== undefined && !this.assignedFlow.has(local.id) && !journal.entry.has(local.id)) {
          this.assignedFlow.add(local.id);
          journal.ids.push(local.id);
        } else {
          this.assignedFlow.add(local.id);
        }
        return this.ctx.unit;
      }
      // Compound assignment: the value type follows the binary operator's rule,
      // so a shift count may legitimately differ from the place type. The
      // target is a read of the binding, so a deferred one records its state.
      if (local.deferred) {
        this.flow.record(stmt.target.span.start, this.assignedFlow.has(local.id));
      }
      const shift = stmt.op === "<<=" || stmt.op === ">>=";
      // The value checks against the place's impl's `Rhs` binding (the
      // scalar-Rhs impl answers a scalar expected type), unchecked when
      // several bindings resolve and the pair picks by the value's type.
      const valueType = this.checkExpr(stmt.value, shift ? undefined : this.compoundValueExpected(local.type, stmt.op));
      this.checkCompoundAssign(stmt, stmt.op, local.type, valueType, stmt.value.span);
      return this.ctx.unit;
    }

    // Index assignment `a[i] = v` / `a[i] op= v`: the element-write sugar over
    // `a.set(i, v)` on an Array and over `b.set(i, v)` on Bytes (the Bytes
    // element is the i32 the read yields; the write takes i32 or `byte`, with
    // the store keeping the value's low eight bits, push's own law). Map,
    // Set, string and every other type is rejected (a Map write is `set`).
    if (stmt.target.kind === "IndexTarget") {
      // The field-path freeze keeps even element writes through the viewed
      // chain refused: the view is the write window (`v[i] = w`), the owner
      // stays frozen — the same law the moved binding obeys (reads observe,
      // writes go through the view).
      if (this.frozenBlocks(stmt.target.object) !== undefined) {
        this.error(
          `cannot write through '${this.fieldPathSpelling(stmt.target.object)}': a slice view is live over this region — element writes under a live view are refused; write through the view itself ('v[i] = w')`,
          stmt.target.object.span,
          "E0222",
        );
        for (const idx of stmt.target.indices) this.checkExpr(idx, undefined);
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      const objectType = this.checkExpr(stmt.target.object, undefined);
      if (objectType.kind === "error") {
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      // The list law on the write side, same voice as the read's: the
      // compiler's own index surface takes ONE expression per bracket — a
      // component list is the `impl Index` overload surface, and the frozen
      // guard above already ran for it.
      if (stmt.target.indices.length > 1 && (isFixArray(objectType) || BUILTIN_WRITE_KINDS.has(objectType.kind))) {
        const noun =
          objectType.kind === "array"
            ? "an Array"
            : objectType.kind === "bytes"
              ? "a Bytes buffer"
              : "a slice view";
        this.error(
          `${noun} takes one index per bracket — write 'a[i] = v'; a nested write chains the brackets ('grid[i][j] = v'), and a comma list is the impl-Index overload surface`,
          stmt.target.span,
        );
        for (const idx of stmt.target.indices) this.checkExpr(idx, undefined);
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      const index = stmt.target.indices[0]!;
      if (objectType.kind === "bytes") {
        const it = this.checkExpr(index, this.ctx.i32);
        this.unify(it, this.ctx.i32, index.span, "Bytes index");
        if (stmt.op === "=") {
          const vt = this.checkExpr(stmt.value, this.ctx.i32);
          if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
            this.unify(vt, this.ctx.i32, stmt.value.span, "assigning to a Bytes element", stmt.value);
          }
          return this.ctx.unit;
        }
        // Compound assignment: the element reads as i32 and writes back as
        // i32, so the operator rule is the plain i32 one.
        const shift = stmt.op === "<<=" || stmt.op === ">>=";
        const valueType = this.checkExpr(stmt.value, shift ? undefined : this.ctx.i32);
        this.checkCompoundAssign(stmt, stmt.op, this.ctx.i32, valueType, stmt.value.span);
        return this.ctx.unit;
      }
      // Fixed-array element write: a compile-time integer literal in 0..N
      // writes the member (the static path); an out-of-range literal is a
      // TYPE error (E0221 — the compiler already knows the answer); a
      // non-literal index takes the runtime paths the read law serves — the
      // member dispatch over a group receiver (N <= 16) or the address
      // arithmetic over a heap-object field (any N) — and anything outside
      // 0..N-1 traps. No `mut` needed: like every index write, the place is
      // written in place (the binding's own members or the containing
      // object's inline words) — no reference moves.
      if (isFixArray(objectType)) {
        const fa = objectType.def.fixArray!;
        const literal = this.literalIndexValue(index);
        if (literal !== undefined && (literal < 0 || literal >= fa.n)) {
          this.error(
            `fixed-array index ${literal} is out of range for '[${typeName(fa.elem)}; ${fa.n}]': valid indexes are 0..${fa.n - 1}, and the check is a compile-time law (E0221) — a literal the compiler can already judge never reaches a runtime trap`,
            index.span,
            "E0221",
          );
          this.checkExpr(index, this.ctx.i32);
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        if (literal === undefined && this.fixArrayRuntimeIndexPath(stmt.target.object, fa) === undefined) {
          this.error(
            `a runtime index on '[${typeName(fa.elem)}; ${fa.n}]' needs a receiver the compiler can address: a fixed-array field of a heap object ('box.data[i]') addresses by bounds check and arithmetic at any length, and a group of locals dispatches member-wise up to ${FIX_INDEX_SWITCH_MAX} elements — this receiver is a longer local group, so iterate it with 'for v in arr', move the data under a heap object, or copy it to a heap array with 'arr.toArray()'`,
            index.span,
            "E0221",
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        // The index is a checked i32 expression on the write side too —
        // the law every other element write keeps (Bytes, slices, heap
        // arrays), and the record the comptime evaluator's index read
        // needs.
        const it = this.checkExpr(index, this.ctx.i32);
        this.unify(it, this.ctx.i32, index.span, "Fixed-array index");
        const elemType = fa.elem;
        if (stmt.op === "=") {
          const vt = this.checkExpr(stmt.value, elemType);
          this.unify(vt, elemType, stmt.value.span, "assigning to a fixed-array element");
          return this.ctx.unit;
        }
        // Compound assignment: scalar elements only — a whole-group element
        // (`[[i32; 2]; 2]`'s element) has no operator of its own to dispatch
        // (no impl can be written on the '[T; N]' spelling), so the operator
        // rule is the element type's plain one. A nested-array element is
        // refused with the same wording the heap Array's element would take.
        if (isFixArray(elemType)) {
          this.error(
            `cannot apply '${stmt.op}' to a fixed-array element of type '${typeName(elemType)}': a fixed array has no arithmetic of its own — write the element copies out, or store them in an 'Array' with 'toArray()' first`,
            stmt.value.span,
          );
          this.checkExpr(stmt.value, undefined);
          return this.ctx.unit;
        }
        const shift = stmt.op === "<<=" || stmt.op === ">>=";
        const valueType = this.checkExpr(stmt.value, shift ? undefined : this.compoundValueExpected(elemType, stmt.op));
        this.checkCompoundAssign(stmt, stmt.op, elemType, valueType, stmt.value.span);
        return this.ctx.unit;
      }
      if (isSlice(objectType)) {
        // `s[i] = v`: the view's own check (`0 <= i < s.len`, the kind-1
        // record) then the write through (owner, start + i). Writes need no
        // `mut` — the slice is the mutable window the same way `a[i] = v`
        // writes through the array object. A `Slice[byte]` write takes i32
        // (low eight bits stored) or `byte`, Bytes.set's own law; a slice
        // over Array[T] takes the element type with the ordinary move law
        // (the array owns the stored reference afterwards).
        const elem = objectType.def.slice.elem;
        const it = this.checkExpr(index, this.ctx.i32);
        this.unify(it, this.ctx.i32, index.span, "Slice index");
        if (stmt.op === "=") {
          if (elem.kind === "prim" && elem.name === "byte") {
            const vt = this.checkExpr(stmt.value, this.ctx.i32);
            if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
              this.unify(vt, this.ctx.i32, stmt.value.span, "assigning to a Bytes-view element", stmt.value);
            }
          } else {
            const vt = this.checkExpr(stmt.value, elem);
            this.unify(vt, elem, stmt.value.span, "assigning to a slice element");
          }
          return this.ctx.unit;
        }
        // Compound: the element reads as its own type (a `Slice[byte]`
        // element reads as `byte`, the same element law Array[byte]'s
        // compound form follows; the write-back keeps the low eight bits).
        const shift = stmt.op === "<<=" || stmt.op === ">>=";
        const valueType = this.checkExpr(stmt.value, shift ? undefined : this.compoundValueExpected(elem, stmt.op));
        this.checkCompoundAssign(stmt, stmt.op, elem, valueType, stmt.value.span);
        return this.ctx.unit;
      }
      // A user type's index write: the `Index` trait's `set` requirement,
      // dispatched exactly like the written `t.set(i, v)` call — the mut
      // place law already ran above (a `let` root refuses with the E0217
      // voice), the frozen-region guard too, and the synthesized call carries
      // the whole statement (the compound form's argument is the
      // read-compute expression whose read is the impl's own `get` call), so
      // the lowerer lowers one call and nothing else.
      if (
        objectType.kind === "struct" ||
        objectType.kind === "enum" ||
        objectType.kind === "prim"
      ) {
        const setSig = this.resolveIndexMethod(objectType, "set", index.span);
        if (setSig !== undefined) {
          this.checkUserIndexAssign(stmt, setSig, objectType);
          return this.ctx.unit;
        }
      }
      if (objectType.kind !== "array") {
        const hint =
          objectType.kind === "map"
            ? "use m.set(k, v) to write a map entry"
            : (objectType.kind === "struct" || objectType.kind === "enum" || objectType.kind === "prim")
              ? `write 'impl Index for ${typeName(objectType)}' with 'fn set(mut self, i: i32, v: Item)' to write through the index`
              : "only Array[T] and Bytes values support index assignment";
        this.error(
          `cannot assign into a value of type '${typeName(objectType)}' by index; ${hint}`,
          stmt.target.object.span,
        );
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      const it = this.checkExpr(index, this.ctx.i32);
      this.unify(it, this.ctx.i32, index.span, "Array index");
      if (stmt.op === "=") {
        const valueType = this.checkExpr(stmt.value, objectType.elem);
        this.unify(valueType, objectType.elem, stmt.value.span, "assigning to an array element", stmt.value);
        return this.ctx.unit;
      }
      // Compound assignment: same operand rule as the binary operator.
      const shift = stmt.op === "<<=" || stmt.op === ">>=";
      const valueType = this.checkExpr(stmt.value, shift ? undefined : this.compoundValueExpected(objectType.elem, stmt.op));
      this.checkCompoundAssign(stmt, stmt.op, objectType.elem, valueType, stmt.value.span);
      return this.ctx.unit;
    }

    // Field assignment
    const fieldTarget = stmt.target;
    // The field-path freeze: a write through a chain that is (or leads
    // into) a live view's path would rewrite a slot the view's lifetime
    // leans on — `img.data = other` releases the viewed array, and a write
    // to an intermediate hop (`img.inner = other` under a view over
    // `img.inner.data`) drops the object holding it. Sibling slots
    // (`img.w = ...`) stay writable.
    if (this.frozenBlocksForTarget(fieldTarget.object, fieldTarget.field) !== undefined) {
      this.error(
        `cannot assign to '${this.fieldPathSpelling(fieldTarget.object)}.${fieldTarget.field}': a slice view is live over this field chain — rewriting it would release or replace the region the view borrows; wait for the view's scope to end`,
        fieldTarget.fieldSpan,
        "E0222",
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    const objFrozen = this.frozenBlocks(fieldTarget.object);
    if (objFrozen !== undefined) this.frozenNavDepth++;
    const objectType = this.checkExpr(fieldTarget.object, undefined);
    if (objFrozen !== undefined) this.frozenNavDepth--;
    if (objectType.kind === "error") {
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // The parser's recovery placeholder for a missing field name: the
    // expectation's diagnostic already named the spot, so the resolution
    // stays silent — no user-facing message ever quotes '<error>'.
    if (fieldTarget.field === RECOVERY_NAME) {
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // An extern handle's property write: the class's declared
    // setters — resolved and recorded for the lowerer's extern path, the
    // write carrying the receiver borrowed and the value moved.
    if (objectType.kind === "handle") {
      return this.checkHandleSetter(stmt, objectType);
    }
    // Tuples are immutable: no field-by-field assignment, even on a `let mut`
    // tuple. A new tuple replaces the old one whole.
    if (objectType.kind === "struct" && objectType.def.isTuple) {
      this.error(
        "tuple fields are immutable; bind a new tuple instead",
        fieldTarget.fieldSpan,
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    if (objectType.kind !== "struct") {
      this.error(
        `cannot access field '${fieldTarget.field}' on non-struct type '${typeName(objectType)}'`,
        fieldTarget.fieldSpan,
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // A future exposes no fields to write either: the frame's words are the
    // state machine's own representation, and a hand-written store would
    // corrupt the machine (the same law the read path spells).
    if (objectType.def.future !== undefined) {
      this.error(
        `a future exposes no fields — the frame's words are the state machine's own: await it ('await f', or 'await f?' across a Result answer), or read its state with 'cancelled(f)'`,
        fieldTarget.fieldSpan,
        "E0208",
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // A packed-struct view target: the elem's fields are the write surface
    // (the write lands in the borrowed region at the packed offset).
    const fieldType =
      objectType.def.view !== undefined && objectType.def.view.elem.kind === "struct"
        ? fieldAt(objectType.def.view.elem.def, fieldTarget.field)?.type
        : fieldAt(objectType.def, fieldTarget.field)?.type;
    if (fieldType === undefined) {
      this.error(
        `struct '${objectType.def.name}' has no field '${fieldTarget.field}'${this.didYouMean(fieldTarget.field, objectType.def.fields.map((f) => f.name))}`,
        fieldTarget.fieldSpan,
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    const field: FieldLayout = { ...objectType.def.fields[0]!, type: fieldType, name: fieldTarget.field };
    if (stmt.op === "=") {
      const valueType = this.checkExpr(stmt.value, field.type);
      this.unify(valueType, field.type, stmt.value.span, `assigning to field '${fieldTarget.field}'`, stmt.value);
      return this.ctx.unit;
    }
    // Compound assignment: same operand rule as the binary operator.
    const shift = stmt.op === "<<=" || stmt.op === ">>=";
    const valueType = this.checkExpr(stmt.value, shift ? undefined : this.compoundValueExpected(field.type, stmt.op));
    this.checkCompoundAssign(stmt, stmt.op, field.type, valueType, stmt.value.span);
    return this.ctx.unit;
  }

  /**
   * `loop { BODY }` as an EXPRESSION — the divergence loop's value law. The
   * body checks like a loop body (unit, re-entered every iteration), labels
   * resolve like `while`'s and `for`'s, and the loop's VALUE is the join of
   * its break exits: every `break EXPR;` targeting this loop contributes
   * EXPR's type and every bare `break;` (plain or labeled) contributes unit,
   * all exits unified against the first contribution (two different types
   * refuse, naming the law). When no break targets this loop its value is
   * never observed — a body with no `break` anywhere (closures excluded, the
   * conservative `containsBreak` scan `exprDiverges` reads) is PROVEN
   * divergence and the loop answers the expected type exactly like the other
   * diverging forms, with no `never` type materialized. The resolved
   * contributions land in `loopValueTypes` for the lowerer: it decides there
   * whether the loop-result local exists and what type it rides.
   */
  checkLoopExpr(expr: LoopExpr, expected: RhoType | undefined): RhoType {
    // The scope pushed next and the body block are re-entered every iteration,
    // so bindings declared at this depth or deeper are re-initialized before
    // any closure site in the body runs (see `loopScopes`).
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(expr);
    // The break-value join record: the break sites contributing to this
    // loop's value register here while the body checks (the target
    // resolution is the loop stack's, so only breaks that exit THIS loop
    // land in the record — a break inside a nested loop contributes to that
    // loop's record, never this one).
    const record: LoopBreakRecord = { valued: false, expected };
    this.loopValueTypes.set(expr, record);
    // Definite assignment: the body runs one or more times, but the loop has
    // no exit but break/return — when it CAN exit, it exits on an arbitrary
    // iteration, so the pre-loop flow state is what survives at the exits
    // (conservative by design, the same law the other loops check). The
    // restore journal retracts the body's own additions at the exit instead
    // of snapshotting the whole set here.
    this.pushAssignedFlowJournal();
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(expr);
      this.checkBlock(expr.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(expr.body, this.ctx.unit, "loop body");
    }
    this.popAssignedFlowJournal();
    this.popLoopLabel(expr);
    this.loopScopes.pop();
    this.popScope();
    if (record.joinType !== undefined) {
      // The break sites already unified every contribution against the first
      // one; the answer the enclosing position sees is the record's join (a
      // loop whose only exits are bare breaks hands out unit).
      return record.joinType;
    }
    // No break targeted this loop: the value is never observed. The
    // never-observed law answers the expected type (unit when there is none).
    return expected ?? this.ctx.unit;
  }

  checkWhileStmt(stmt: WhileStmt): RhoType {
    if (stmt.letPattern !== undefined) {
      return this.checkWhileLetStmt(stmt);
    }
    const condType = this.checkExpr(stmt.cond, this.ctx.bool);
    this.unify(condType, this.ctx.bool, stmt.cond.span, "while condition");
    // The scope pushed next and the body block are re-entered every iteration,
    // so bindings declared at this depth or deeper are re-initialized before
    // any closure site in the body runs (see `loopScopes`).
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(stmt);
    // Definite assignment: the body runs zero or more times, so an
    // initialization inside it is never definite at the loop's exit — the
    // pre-loop flow state is what survives (conservative by design). The
    // restore journal retracts the body's own additions at the exit instead
    // of snapshotting the whole set here.
    this.pushAssignedFlowJournal();
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(stmt);
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
    }
    this.popAssignedFlowJournal();
    this.popLoopLabel(stmt);
    this.loopScopes.pop();
    this.popScope();
    return this.ctx.unit;
  }

  /**
   * `while let PATTERN = EXPR { ... }` — the loop that runs its body only
   * while the pattern matches, re-evaluating the expression at the top of
   * every iteration. The pattern must be REFUTABLE (an irrefutable one could
   * never end the loop, and `while true` is the honest spelling), its
   * bindings are fresh per iteration and live in the body only, and the
   * label/break/continue and definite-assignment laws are the plain `while`
   * ones. The lowerer replays the dispatch through the ordinary match
   * machinery, so the resolved pattern goes into `patternInfo` like a match
   * arm's.
   */
  checkWhileLetStmt(stmt: WhileStmt): RhoType {
    const pattern = stmt.letPattern!;
    const scrutineeType = this.checkExpr(stmt.cond, undefined);
    if (scrutineeType.kind === "error") {
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
    } else if (!isMatchableScrutinee(scrutineeType)) {
      this.error(
        `'while let' scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        stmt.cond.span,
        "E0216",
      );
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
    } else {
      const before = this.diagnostics.length;
      const resolved = this.resolvePattern(pattern, scrutineeType, false);
      this.patternInfo.set(pattern, resolved);
      // A pattern error already reported leaves the irrefutability check
      // unrun — one refusal per pattern, the same law the match arms keep.
      if (this.diagnostics.length === before && patternIsIrrefutable(resolved, scrutineeType)) {
        this.error(
          `'while let' pattern is irrefutable: it matches every value of '${typeName(scrutineeType)}', so the loop can only exit through 'break'; write 'while true' instead`,
          pattern.span,
          "E0216",
        );
      }
    }
    // The scope pushed next and the body block are re-entered every iteration
    // (the pattern's bindings re-bind per iteration), so bindings declared at
    // this depth or deeper are re-initialized before any closure site in the
    // body runs (see `loopScopes`).
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(stmt);
    this.declarePatternBindings(this.patternInfo.get(pattern)!, pattern.span);
    // Definite assignment: the body runs zero or more times, so an
    // initialization inside it is never definite at the loop's exit — the
    // pre-loop flow state is what survives (conservative by design). The
    // restore journal retracts the body's own additions at the exit instead
    // of snapshotting the whole set here.
    this.pushAssignedFlowJournal();
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(stmt);
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
    }
    this.popAssignedFlowJournal();
    this.popLoopLabel(stmt);
    this.loopScopes.pop();
    this.popScope();
    return this.ctx.unit;
  }

  /**
   * Register a loop's label in the enclosing function's label stack, so
   * `break`/`continue` inside the body (however deeply nested in inner loops)
   * can resolve it. A label must be unique among the loops currently
   * enclosing: reusing an enclosing loop's name would make `break name`
   * ambiguous to readers, so it is rejected instead of silently shadowed.
   */
  pushLoopLabel(stmt: WhileStmt | LoopExpr | ForStmt): void {
    if (this.fnCtx === undefined || stmt.label === undefined) return;
    if (this.fnCtx.labels.some((l) => l.name === stmt.label)) {
      this.error(
        `label '${stmt.label}' is already used by an enclosing loop; label names must be unique down the nesting`,
        stmt.labelSpan ?? stmt.span,
      );
    }
    this.fnCtx.labels.push({ name: stmt.label, node: stmt });
  }

  popLoopLabel(stmt: WhileStmt | LoopExpr | ForStmt): void {
    if (this.fnCtx === undefined || stmt.label === undefined) return;
    this.fnCtx.labels.pop();
  }

  /** Nearest enclosing loop with the given label, or undefined. */
  resolveLoopLabel(
    name: string,
  ): { name: string; node: WhileStmt | LoopExpr | ForStmt } | undefined {
    if (this.fnCtx === undefined) return undefined;
    for (let i = this.fnCtx.labels.length - 1; i >= 0; i--) {
      if (this.fnCtx.labels[i]!.name === name) return this.fnCtx.labels[i];
    }
    return undefined;
  }

  /**
   * The record's iterator trait (`spec/internals/numeric-surface.md` section
   * 12 fixes the name and the member set at publication): the trait named
   * `Iterator` — bare in the module that declares it, module-qualified after
   * the project merge (`iter.Iterator`) — whose member set is exactly one
   * associated type `Item` and one requirement `next(mut self) ->
   * Option[Self.Item]`. A user trait that shares the name without the shape
   * is not it (the for-gate reads only the shape-matched declaration), and a
   * program whose sources never declare the trait (never import a unit
   * carrying it) finds none — `for` answers by the ordinary iterate law
   * alone.
   */
  iteratorTraitOf(): { name: string; decl: TraitDecl } | undefined {
    for (const [name, decl] of this.traits) {
      if (name !== "Iterator" && !name.endsWith(".Iterator")) continue;
      if (decl.methods.length !== 1) continue;
      const next = decl.methods[0]!;
      if (next.name !== "next") continue;
      if (next.params.length !== 1 || next.params[0]?.mutSelf !== true) continue;
      const ret = next.returnType;
      if (ret === undefined || ret.kind !== "NamedType") continue;
      if (ret.name !== "Option" || ret.typeArgs.length !== 1) continue;
      const assoc = decl.assocTypes ?? [];
      if (assoc.length !== 1 || assoc[0]!.name !== "Item") continue;
      if ((decl.assocConsts ?? []).length !== 0) continue;
      return { name, decl };
    }
    return undefined;
  }

  /**
   * The iterator record one iterable expression's type builds, or undefined
   * when the type implements no iterator trait (the ordinary iterate refusal
   * answers). The record carries the impl's mangled `next`, the yielded
   * `Item` type and the `Option[Item]` answer the lowerer pulls: a concrete
   * impl registers its member eagerly (the trait's own member — the
   * uniqueness carve keeps an inherent `next` from colliding with it, and
   * the trait impl's member is the one the trait reads), a generic template
   * materializes per instance here, at the first need.
   */
  iteratorImplFor(
    iterType: RhoType,
    span: Span,
  ): ForIteratorRecord | undefined {
    if (iterType.kind !== "struct" && iterType.kind !== "enum") return undefined;
    const trait = this.iteratorTraitOf();
    if (trait === undefined) return undefined;
    if (!this.hasTraitImpl(trait.name, iterType)) return undefined;
    const item = this.materializeAssocType(trait.name, "Item", iterType, span);
    if (item === undefined || item.kind === "error") return undefined;
    const base = iterType.def.genericBase;
    let nextSig: FnSignature | undefined;
    if (base !== undefined && this.genericTraitImpls.get(base)?.has(trait.name)) {
      nextSig = this.instantiateGenericTraitMethod(iterType, "next", span, trait.name);
    } else {
      nextSig = this.methods.get(typeName(iterType))?.get("next");
    }
    if (nextSig === undefined) return undefined;
    // The pull's answer shape: `Option[Item]` per the requirement agreement
    // law (the impl's signature equals the requirement's). A shape the loop
    // cannot read (never reachable through the agreement) keeps the ordinary
    // refusal — no false dispatch.
    if (
      nextSig.returnType.kind !== "enum" ||
      nextSig.returnType.def.genericBase !== "Option" ||
      nextSig.returnType.def.typeArgs?.length !== 1
    ) {
      return undefined;
    }
    return {
      nextMangled: nextSig.name,
      itemType: item,
      optionType: nextSig.returnType,
    };
  }

  /**
   * `for v in range_or_collection { body }`: the loop variable is immutable,
   * its type is the range bound type (both bounds must be the same integer-like
   * type), the array element type, the `Set[T]` element type, the `(K, V)`
   * pair type for `Map[K, V]`, or `byte` for `Bytes`. The iterable is checked
   * but the bounds and the collection expression are evaluated once, at loop
   * entry (a property of the lowering, not of this check).
   */
  /**
   * The element type one collection iterable yields — the classification the
   * plain `for` and both zip sides share (so the two shapes the zip refuses
   * name the zip law where they differ, and everything else states its law
   * once). `zipSide` is 0 for the plain form, 1/2 for the zip side.
   */
  collectionElemType(expr: Expr, zipSide: 0 | 1 | 2): RhoType {
    const iterType = this.checkExpr(expr, undefined);
    if (iterType.kind === "error") {
      return { kind: "error" };
    }
    if (isFixArray(iterType)) {
      if (zipSide !== 0) {
        // The zip rides the index loop with two bounds checked; a fixed
        // array's own for-loop unrolls element-wise, a different shape.
        this.error(
          "the zip form rides the index loop: a fixed array's 'for' unrolls element-wise — iterate it alone ('for v in arr') or through a slice",
          expr.span,
          "E0208",
        );
        return { kind: "error" };
      }
      // `for v in arr` over a fixed array: the loop lowers as an unrolled
      // element sequence (N straight-line bindings, one per element, in
      // element order), so the loop variable's type is the element type.
      return iterType.def.fixArray!.elem;
    }
    if (iterType.kind === "array") {
      return iterType.elem;
    }
    if (iterType.kind === "set") {
      // The loop walks the live table's slots (the fail-fast modification
      // rule); the element type is the set's.
      return iterType.elem;
    }
    if (iterType.kind === "map") {
      // `for (k, v) in m` / `for kv in m`: the loop variable is a (K, V)
      // pair. Lowering walks the live table, binding the entry's fields
      // directly (the flat form allocates nothing).
      return this.ctx.tupleType([iterType.key, iterType.val]);
    }
    if (isSlice(iterType)) {
      // `for v in s` rides the ordinary index-loop lowering: the cursor
      // walks 0..s.len (the view's own window), each element reads through
      // (owner, start + cursor) with the view's own bounds check. The
      // element type is the view's — `Slice[byte]` yields bytes. A view
      // handed in from a call (`for v in grid.rows(i)`) rides the
      // caller-scope law: the owner argument was a binding, frozen against
      // mutation at the call, and its scope contains the loop.
      return iterType.def.slice.elem;
    }
    if (iterType.kind === "handle" && iterType.def.dynamic === true) {
      // `for v in d` over a dynamic: the streaming walk. The
      // loop binds the bridge's iterator once (`dynamic.iter`), then per
      // iteration pulls one step (`dynamic.next` — the { value, done }
      // wrapper as a fresh dynamic), ends on `dynamic.doneOf`, and binds
      // the loop variable from `dynamic.get(n, "value")` — the JS iterator
      // protocol through the same doors a written call takes. The ELEMENT
      // stays opaque: the loop variable is a `dynamic` naming the yielded
      // JS value, read through the surface's own doors (`v.get(...)`,
      // `v.index(i)`, `v.call(...)`) when the body wants at its shape.
      if (zipSide !== 0) {
        this.error(
          "the zip form rides the index loop: a dynamic's 'for' streams a host iterator with no index — iterate it alone ('for v in d')",
          expr.span,
          "E0208",
        );
        return { kind: "error" };
      }
      return iterType;
    }
    if (iterType.kind === "bytes") {
      return this.ctx.byte;
    }
    if (iterType.kind === "prim" && iterType.name === "string") {
      // The loop decodes in place: one cursor rides the byte offsets, each
      // iteration decodes one scalar under the chars() law.
      return this.ctx.char;
    }
    // The iterator trait (the record's section 12 fixes its name and member
    // set): a user struct or enum whose type implements it iterates through
    // `for`, pulling one value at a time. The zip form is not extended to
    // iterators — its side refuses with the zip voice — and the Item
    // resolution answers the loop variable's type; a binding the impl omits
    // (E0235 already refused the omission) falls to the iterate refusal
    // below, one report per root cause.
    const iterTrait = this.iteratorTraitOf();
    if (
      iterTrait !== undefined &&
      (iterType.kind === "struct" || iterType.kind === "enum") &&
      this.hasTraitImpl(iterTrait.name, iterType)
    ) {
      if (zipSide !== 0) {
        this.error(
          "the zip form rides the index loop: an iterator's 'for' pulls one value at a time with no index — iterate it alone ('for v in it')",
          expr.span,
          "E0208",
        );
        return { kind: "error" };
      }
      const item = this.materializeAssocType(iterTrait.name, "Item", iterType, expr.span);
      if (item !== undefined && item.kind !== "error") {
        return item;
      }
    }
    // The compiler-provided `Range` value (the record's range law): the walk
    // is the compiler's own — `for x in r` over a bound, stepped or reversed
    // range answers i32 and rides the iterator shape. The zip form is not
    // extended to it (its side refuses with the zip voice, the iterator
    // branch's own).
    if (this.isRangeType(iterType)) {
      if (zipSide !== 0) {
        this.error(
          "the zip form rides the index loop: a range value's 'for' pulls one value at a time with no index — iterate it alone ('for v in r')",
          expr.span,
          "E0208",
        );
        return { kind: "error" };
      }
      return this.ctx.i32;
    }
    this.error(
      `cannot iterate a value of type '${typeName(iterType)}'; only Array[T] values, Set[T] values, Map[K, V] values, Bytes values, string values and integer ranges can be iterated — a value whose type implements the iterator trait ('Iterator': an associated 'type Item' plus 'fn next(mut self) -> Option[Item]') iterates through 'for' as well`,
      expr.span,
    );
    return { kind: "error" };
  }

  checkForStmt(stmt: ForStmt): RhoType {
    const zipping = stmt.second !== undefined;
    let varType: RhoType;
    if (stmt.iterable.kind === "range") {
      if (stmt.iterable.start === undefined || stmt.iterable.end === undefined) {
        // The open form in the header (`for x in a..`): the literal spelling
        // outside a sized context — the record's unset-endpoint law, the
        // iterate refusal's family. The bounds that are present still check.
        if (stmt.iterable.start !== undefined) this.checkExpr(stmt.iterable.start, undefined);
        if (stmt.iterable.end !== undefined) this.checkExpr(stmt.iterable.end, undefined);
        this.error(
          "a range with an unset endpoint has no iteration outside a sized bracket — write both bounds ('for x in a..b' or 'for x in a..=b')",
          stmt.iterable.span,
          "E0208",
        );
        varType = { kind: "error" };
      } else if (zipping) {
        this.error(
          "the zip form iterates collections: a range's counter is its own loop variable — write 'for a, b in xs, ys' over two collections, or a plain range for-loop beside one",
          stmt.iterable.start.span,
          "E0208",
        );
        varType = { kind: "error" };
      } else {
        // The end bound adapts an unsuffixed integer literal to the start's type.
        const startType = this.checkExpr(stmt.iterable.start, undefined);
        const endType = this.checkExpr(stmt.iterable.end, startType);
        if (startType.kind === "error" || endType.kind === "error") {
          varType = { kind: "error" };
        } else if (!isIntLike(startType) || !isIntLike(endType)) {
          const badIsStart = !isIntLike(startType);
          const badType = badIsStart ? startType : endType;
          const badSpan = badIsStart ? stmt.iterable.start.span : stmt.iterable.end.span;
          this.error(
            `for range bounds must be integer types (i32, i64 or byte), found '${typeName(badType)}'`,
            badSpan,
          );
          varType = { kind: "error" };
        } else if (!typesEqual(startType, endType)) {
          this.error(
            `for range bounds must have the same type: '${typeName(startType)}' and '${typeName(endType)}'`,
            stmt.iterable.end.span,
          );
          varType = { kind: "error" };
        } else {
          varType = startType;
        }
      }
    } else {
      varType = this.collectionElemType(stmt.iterable.expr, zipping ? 1 : 0);
      // The streaming walk's doors mint at the check: the
      // lowerer's loop shape calls them directly, and no written call site
      // records them — the import rows must exist by lowering time.
      if (varType.kind === "handle" && varType.def.dynamic === true && stmt.second === undefined) {
        this.mintDynamicLoopDoors(stmt.iterable.expr.span);
      }
    }

    let secondType: RhoType | undefined;
    if (stmt.second !== undefined) {
      if (stmt.second.iterable.kind === "range") {
        this.error(
          "the zip form iterates collections: a range's counter is its own loop variable — write 'for a, b in xs, ys' over two collections, or a plain range for-loop beside one",
          stmt.second.iterable.span,
          "E0208",
        );
        secondType = { kind: "error" };
        // The bounds still check (recovery evaluates for effect).
        if (stmt.second.iterable.start !== undefined) this.checkExpr(stmt.second.iterable.start, undefined);
        if (stmt.second.iterable.end !== undefined) this.checkExpr(stmt.second.iterable.end, undefined);
      } else {
        secondType = this.collectionElemType(stmt.second.iterable.expr, 2);
      }
    }

    this.forVarTypes.set(stmt, varType);
    if (stmt.second !== undefined && secondType !== undefined) {
      this.forZipTypes.set(stmt, [varType, secondType]);
    }
    // The iterator loop's lowering record, after the element type resolves:
    // the gate ran in collectionElemType (the Item type rode back as the
    // loop variable's type); the row carries the impl's mangled `next` and
    // the Option answer the lowerer pulls. The zip form never takes an
    // iterator (its side refused there), so the plain form records the only
    // rows; the lowerer dispatches the seventh for shape off this map.
    if (stmt.second === undefined && stmt.iterable.kind === "expr" && varType.kind !== "error") {
      const iterableType = this.typeOf.get(stmt.iterable.expr);
      if (iterableType !== undefined) {
        let rec = this.iteratorImplFor(iterableType, stmt.iterable.expr.span);
        if (rec === undefined && this.isRangeType(iterableType)) {
          // The compiler-provided `Range` value's walk (the record's range
          // law): the loop rides the iterator shape with the synthesized
          // pull — the loop variable's type answered i32 above, and the
          // walk-entry invariants check at the lowering's pull sites.
          rec = this.compilerRangeIterator(stmt.iterable.expr.span);
        }
        if (rec !== undefined) this.forIterators.set(stmt, rec);
      }
    }
    // The loop variable is re-bound every iteration, so it (and anything
    // declared deeper) is freshly initialized before each closure site; a
    // move-capture of a binding declared outside this depth is rejected.
    this.loopScopes.push(this.scope.length);
    this.pushScope();
    this.pushLoopLabel(stmt);
    this.declareForBindings(stmt, varType);
    // The unboxed-twin mark on the loop bind: the loop's per-iteration read
    // is the same boxing element read `a[i]` is (the lowerer calls the same
    // `s` get, the variable owning a fresh struct each round), so a
    // `for mut v` bind over an unboxed-element ARRAY is a twin like the
    // spelled read's — a field write or a mut-method call through it mutates
    // the round's twin alone. Only the plain-name bind marks (a destructured
    // pair binds the tuple's fields, a shape this walk does not judge), and
    // only the Array iterable (a slice view's element read boxes too, but
    // the view's element is no place — the in-place fix the refusal names
    // has no spelling there — so the slice bind stays silent).
    if (stmt.destructure === undefined) {
      const loopLocal = this.lookupLocalInCurrentScope(stmt.name);
      if (loopLocal !== undefined) this.markUnboxedTwinForBind(loopLocal, varType, stmt.iterable, stmt.indexName);
    }
    if (stmt.second !== undefined) {
      const secondLocal = this.lookupLocalInCurrentScope(stmt.second.name);
      if (secondLocal !== undefined) {
        this.markUnboxedTwinForBind(secondLocal, secondType ?? { kind: "error" }, stmt.second.iterable, undefined);
      }
    }
    // Definite assignment: same law as the while loop — assignments inside
    // the body never count as definite at the loop's exit. The restore
    // journal retracts the body's own additions at the exit instead of
    // snapshotting the whole set here.
    this.pushAssignedFlowJournal();
    if (this.fnCtx !== undefined) {
      this.fnCtx.loopDepth++;
      this.fnCtx.loopStack.push(stmt);
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
      this.fnCtx.loopStack.pop();
      this.fnCtx.loopDepth--;
    } else {
      this.checkBlock(stmt.body, this.ctx.unit, "loop body");
    }
    this.popAssignedFlowJournal();
    this.popLoopLabel(stmt);
    this.loopScopes.pop();
    this.popScope();
    return this.ctx.unit;
  }

  /**
   * Declare the loop variable(s) of a `for`: a single name, a destructured
   * (k, v) pair, and optionally the element's index binding (`for i, v in
   * items`), which is an immutable i32 over collection iterables only.
   */
  declareForBindings(stmt: ForStmt, varType: RhoType): void {
    // The dynamic stream binds the element alone: the yielded
    // JS value crosses as one opaque `dynamic`, with no index the walk
    // counts and no pair shape a pattern could split — an entry pair is
    // the HOST's own two-element array, read through `v.index(0)` /
    // `v.index(1)`, not a rho tuple.
    if (varType.kind === "handle" && varType.def.dynamic === true) {
      if (stmt.indexName !== undefined) {
        this.error(
          "a dynamic 'for' binds the element alone: a host iterator streams values with no index — count your own iterations in the body, or take the host's array as a boundary Array[T] parameter",
          stmt.indexNameSpan ?? stmt.span,
          "E0216",
        );
      }
      if (stmt.destructure !== undefined) {
        this.error(
          "cannot destructure a dynamic 'for' binding: the element is the yielded JS value held opaque — read its shape through the surface ('v.index(0)', 'v.index(1)', 'v.get(\"key\")')",
          stmt.destructure.span,
          "E0216",
        );
      }
    }
    if (stmt.second !== undefined) {
      // The zip form binds exactly two plain element names, one per sequence
      // (the parser refuses every other header shape). Both ride `for mut`
      // the same way the single binding does.
      const secondType = this.forZipTypes.get(stmt)?.[1] ?? { kind: "error" as const };
      this.declareLocal(stmt.name, varType, stmt.mutVars === true, stmt.nameSpan);
      this.declareLocal(stmt.second.name, secondType, stmt.mutVars === true, stmt.second.nameSpan);
      return;
    }
    if (stmt.indexName !== undefined) {
      if (stmt.iterable.kind === "range") {
        this.error(
          "a range 'for' already binds its counter as the loop variable; drop the ', i' index binding",
          stmt.indexNameSpan ?? stmt.span,
        );
      } else if (this.forIterators.has(stmt)) {
        // The iterator loop binds the yield alone: `next` answers one value
        // with no ordinal the walk counts (the same voice the dynamic's
        // stream refuses with — an iterator is not a sequence with an
        // index). No i32 binding is declared, so the body cannot read one.
        this.error(
          "an iterator 'for' binds the element alone: the iterator's 'next' yields one value with no index — count your own iterations in the body",
          stmt.indexNameSpan ?? stmt.span,
          "E0216",
        );
      } else {
        // The index stays an immutable counter even under `for mut` — the
        // modifier relaxes the ELEMENT bindings only.
        this.declareLocal(stmt.indexName, this.ctx.i32, false, stmt.indexNameSpan ?? stmt.span);
        this.forIndexNames.set(stmt, stmt.indexName);
      }
    }
    if (stmt.destructure === undefined) {
      this.declareLocal(stmt.name, varType, stmt.mutVars === true, stmt.nameSpan);
      return;
    }
    const pat = stmt.destructure;
    if (isFixArray(varType)) {
      this.error(
        `cannot destructure the loop variable of type '${typeName(varType)}': a pattern binds a tuple's fields, and a fixed array is a sequence of same-typed elements — bind the element whole ('for v in arr') and read its members/indexes from 'v'`,
        pat.span,
        "E0216",
      );
      // Declare nothing for the pattern; error recovery continues.
      return;
    }
    const def = varType.kind === "struct" && varType.def.isTuple ? varType.def : undefined;
    if (def !== undefined && pat.elems.length !== def.fields.length) {
      this.error(
        `pattern binds ${pat.elems.length} name(s), but the loop variable '${typeName(varType)}' has ${def.fields.length} field(s)`,
        pat.span,
        "E0216",
      );
    }
    if (def !== undefined) {
      this.declareDestructureElems(pat.elems, def, stmt.mutVars === true);
    }
  }

  checkReturnStmt(stmt: ReturnStmt): RhoType {
    const retType = this.fnCtx !== undefined ? this.fnCtx.sig.returnType : this.ctx.unit;
    if (stmt.value === undefined) {
      if (!typesEqual(retType, this.ctx.unit)) {
        this.error(
          `return in function '${this.fnCtx?.sig.name ?? "?"}' must return a value of type '${typeName(retType)}'`,
          stmt.span,
        );
      }
      return this.ctx.unit;
    }
    const valueType = this.checkExpr(stmt.value, retType);
    this.unify(valueType, retType, stmt.value.span, "return value", stmt.value);
    // The slice-return law: the returned view must root at one of
    // this function's parameters (a local-rooted view dangles at return).
    if (valueType.kind !== "error" && isSlice(retType)) {
      this.enforceSliceReturnLaw(stmt.value, stmt.value.span);
    }
    // A packed-struct view never returns (E0222): the view's life is its
    // creating scope — the frame's exit ends the bytes binding's silence
    // and drops its reference, and a returned view's words would address a
    // dropped region. Hand the fields out (a packed struct copy, or the
    // field values) instead.
    if (valueType.kind !== "error" && isPackedView(valueType)) {
      this.error(
        `a '${typeName(valueType)}' view cannot be returned: the view's words are a borrowed address over the Bytes it was created from, and the binding's scope ends with this function's frame — return the fields instead (copy them into a value, or hand the whole region back as 'Bytes')`,
        stmt.value.span,
        "E0222",
      );
    }
    return this.ctx.unit;
  }

  checkBreakStmt(stmt: BreakStmt): RhoType {
    if (stmt.label !== undefined) {
      // A labeled break never carries a value (the parser never builds one);
      // it exits contributing unit, so it joins the target loop's record as
      // the unit contribution.
      const target = this.resolveLoopLabel(stmt.label);
      if (target === undefined) {
        this.error(
          `'break' label '${stmt.label}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it`,
          stmt.labelSpan ?? stmt.span,
        );
      } else {
        this.labelTargets.set(stmt, target.node);
        if (stmt.value !== undefined) {
          // Unreachable through the parser; a defensive shape keeps the join
          // law total should a recovery path synthesize one.
          this.recordBreakContribution(target.node, stmt, true);
        } else {
          this.recordBreakContribution(target.node, stmt, false);
        }
      }
      return this.ctx.unit;
    }
    // A bare break targets the innermost enclosing loop.
    const innermost = this.fnCtx !== undefined
      ? this.fnCtx.loopStack[this.fnCtx.loopStack.length - 1]
      : undefined;
    if (innermost === undefined) {
      // A bare identifier that resolves to nothing speaks in the label voice
      // (the parse resolved it as the value because no enclosing loop carries
      // the name — a typo'd label, or a label across a closure boundary).
      if (
        stmt.value !== undefined &&
        stmt.value.kind === "IdentExpr" &&
        this.lookupLocal(stmt.value.name) === undefined
      ) {
        this.error(
          `'break' label '${stmt.value.name}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out`,
          stmt.value.span,
          "E0208",
        );
        return this.ctx.unit;
      }
      this.error("'break' outside of a loop", stmt.span);
      return this.ctx.unit;
    }
    if (stmt.value !== undefined) {
      if (innermost.kind !== "LoopExpr") {
        // A bare identifier that resolves to nothing speaks in the label
        // voice (the parse resolved it as the value because no enclosing
        // loop carries the name — a typo'd label, not a value). Anything
        // else is the value law: while/for exit with no value.
        if (stmt.value.kind === "IdentExpr" && this.lookupLocal(stmt.value.name) === undefined) {
          this.error(
            `'break' label '${stmt.value.name}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out`,
            stmt.value.span,
            "E0208",
          );
          return this.ctx.unit;
        }
        this.error(
          `a 'break' with a value needs a 'loop': 'while' and 'for' exit with no value — hand the result out of 'loop { ... break EXPR; ... }'`,
          stmt.value.span,
          "E0208",
        );
        // Still check the value (error recovery keeps one refusal per site).
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      this.recordBreakContribution(innermost, stmt, true);
      return this.ctx.unit;
    }
    this.recordBreakContribution(innermost, stmt, false);
    return this.ctx.unit;
  }

  /**
   * Land one break's contribution in its target loop's join record. A valued
   * break checks its value against the loop's expected type (the same
   * guidance an annotated initializer gives a literal) and joins it against
   * the first contribution's type; a bare break (plain or labeled)
   * contributes unit. Two different exit types refuse at the offending
   * break's span, naming the law.
   */
  recordBreakContribution(target: WhileStmt | LoopExpr | ForStmt, stmt: BreakStmt, hasValue: boolean): void {
    if (target.kind !== "LoopExpr") return; // while/for exits carry no value
    const record = this.loopValueTypes.get(target);
    if (record === undefined) return; // error recovery: the loop check never ran
    if (!hasValue || stmt.value === undefined) {
      const unit = this.ctx.unit;
      if (record.joinType === undefined) {
        record.joinType = unit;
      } else if (record.joinType.kind !== "error" && !typesEqual(unit, record.joinType)) {
        this.error(
          `this 'break' exits with no value (unit), but an earlier 'break' handed out '${typeName(record.joinType)}' — every exit of a 'loop' must agree on the value it hands out`,
          stmt.span,
          "E0208",
        );
      }
      return;
    }
    const valueDiagsBefore = this.diagnostics.length;
    const valueType = this.checkExpr(stmt.value, record.expected);
    // The break-value escape law: a slice-typed break value rooted at a
    // binding of the loop body (or deeper) escapes the body's scope — the
    // iteration's blocks end before the loop's value is observed, and the
    // view holds no reference of its own, so the loop's value would borrow
    // a region already dropped. The law compares against the loop
    // expression's own scope — the depth `loopScopes` recorded when the
    // loop was entered (the enclosing scope the body sits one inside of).
    // Only a valued bare break reaches here (a labeled break carries no
    // value), and its target is the innermost loop — the stack's last entry.
    // A lone identifier that resolves to nothing speaks in the label voice:
    // the parse resolved it as the value (no enclosing loop carries the
    // name), so a typo'd label surfaces as an undefined variable — re-voice
    // that one diagnostic, naming both the label rule and the value law.
    if (
      stmt.value.kind === "IdentExpr" &&
      this.diagnostics.length > valueDiagsBefore &&
      this.diagnostics[this.diagnostics.length - 1]!.message ===
        `undefined variable '${stmt.value.name}'`
    ) {
      this.diagnostics[this.diagnostics.length - 1]!.message =
        `'break' label '${stmt.value.name}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it — a lone identifier that names no label is the value the break hands out`;
    }
    const valueErrored = this.diagnostics.length > valueDiagsBefore;
    if (!valueErrored && isSlice(valueType) && this.loopScopes.length > 0) {
      const info = this.sliceViewInfo(stmt.value);
      const loopScope = this.loopScopes[this.loopScopes.length - 1]!;
      if (info === undefined || info.scope > loopScope) {
        const law =
          "a slice borrows the owner's buffer, and the borrow may not outlive the owner's scope";
        const who =
          info !== undefined && info.roots.length > 0
            ? ` the view roots at ${info.roots.map((r) => `'${this.nameOfLocal(r)}'`).join(", ")},`
            : "";
        this.error(
          `cannot hand this slice value out of the loop:${who} the binding lives in the loop body's own scope, the body ends with the iteration, and the view holds no reference of its own — the loop's value would borrow a region already dropped (E0222: ${law}). Make one root slice before the loop and break a re-slice of it, or declare the owner binding outside the loop`,
          stmt.value.span,
          "E0222",
        );
        record.joinType = { kind: "error" };
        return;
      }
    }
    if (record.joinType === undefined) {
      // A break value that already reported its own refusal poisons the
      // join: the loop answers `error`, so the enclosing position's own
      // unification stays silent (one refusal per mistake).
      record.joinType = valueErrored ? { kind: "error" } : valueType;
      record.valued = !valueErrored;
    } else if (!valueErrored && valueType.kind !== "error" && record.joinType.kind !== "error") {
      this.unify(valueType, record.joinType, stmt.value.span, "'break' value");
    }
  }

  checkContinueStmt(stmt: ContinueStmt): RhoType {
    if (stmt.label !== undefined) {
      const target = this.resolveLoopLabel(stmt.label);
      if (target === undefined) {
        this.error(
          `'continue' label '${stmt.label}' names no enclosing loop; write the label before a 'while', 'loop' or 'for' as 'label: while ...' to target it`,
          stmt.labelSpan ?? stmt.span,
        );
      } else {
        this.labelTargets.set(stmt, target.node);
      }
      return this.ctx.unit;
    }
    if (this.fnCtx === undefined || this.fnCtx.loopDepth === 0) {
      this.error("'continue' outside of a loop", stmt.span);
    }
    return this.ctx.unit;
  }

  /**
   * The exact divergence walk behind the must-return law: like
   * `blockDiverges`, but a statement-position `loop` counts as diverging when
   * its resolved join record carries NO contribution — no `break` targeted
   * the loop, so control can never fall out of it (every `break` in its body
   * belongs to an inner loop). The conservative scan misses that shape (it
   * counts any `break`); this one reads the records the body check filled.
   * Closures are skipped: their bodies are separate functions with their own
   * label scopes.
   */
  blockProvenDivergingExact(block: BlockExpr): boolean {
    for (const stmt of block.stmts) {
      if (
        stmt.kind === "ReturnStmt" ||
        stmt.kind === "BreakStmt" ||
        stmt.kind === "ContinueStmt"
      ) {
        return true;
      }
      if (stmt.kind === "ExprStmt") {
        if (this.exprProvenDivergingExact(stmt.expr)) return true;
      }
    }
    return block.tail !== undefined && this.exprProvenDivergingExact(block.tail);
  }

  exprProvenDivergingExact(expr: Expr): boolean {
    switch (expr.kind) {
      case "BlockExpr":
        return this.blockProvenDivergingExact(expr);
      case "LoopExpr":
        return this.loopValueTypes.get(expr)?.joinType === undefined;
      case "IfExpr":
        if (expr.elseBranch === undefined) return false;
        if (!this.blockProvenDivergingExact(expr.thenBranch)) return false;
        return expr.elseBranch.kind === "IfExpr"
          ? this.exprProvenDivergingExact(expr.elseBranch)
          : this.blockProvenDivergingExact(expr.elseBranch);
      case "MatchExpr":
        return expr.arms.every(
          (arm) =>
            arm.guard === undefined &&
            (arm.body.kind === "BlockExpr" || arm.body.kind === "IfExpr" || arm.body.kind === "MatchExpr" || arm.body.kind === "LoopExpr"
              ? this.exprProvenDivergingExact(arm.body)
              : false),
        );
      default:
        return false;
    }
  }

  // ------------------------------------------------------------------
  // Function bodies
  // ------------------------------------------------------------------

  checkFnBody(decl: FnDecl, sig: FnSignature): void {
    const prevModule = this.currentModule;
    this.currentModule = moduleOfName(sig.name);
    // An impl method's body reads `Self` as its impl's target type — the
    // receiver carries it. A trait's DEFAULT body (`fn toStr(self) -> string
    // { ... }`) lands here through its synthesized impl-side method, and it
    // is spelled against the trait's `Self`, so the body check answers the
    // name the same way the signature registration did. (Generic instances
    // set the type themselves around this call; the undefined guard keeps
    // their answer.)
    const prevSelf = this.currentSelfType;
    if (this.currentSelfType === undefined && sig.isImplMethod === true) {
      // The impl's own target answers first (the registration records it):
      // a receiverless default whose FIRST PARAMETER is not `Self`-typed
      // (`saturatingFromF64(x: f64)`, the protocol's shape) must read the
      // impl's type, never the first parameter's. The first-parameter
      // reading stays the inherent-method fallback (the receiver law
      // already answers it there).
      this.currentSelfType = sig.implSelfType ?? (sig.params[0] !== undefined ? sig.params[0].type : undefined);
    }
    this.fnCtx = { sig, loopDepth: 0, labels: [], loopStack: [], modulePrefix: modulePrefixOf(sig.name) };
    // The slice-return law's seat: a slice-returning signature
    // opens the body law — every `return` of a slice value and the body's
    // tail must root their view chains at one of THESE parameters, and the
    // recorded owners land on the signature for the call sites when the
    // body check ends. Closures never set this (their slice-typed
    // signatures refuse before the body runs).
    const paramIndexById = new Map<number, number>();
    if (isSlice(sig.returnType) && !sig.isExport && sig.extern === undefined) {
      this.fnCtx.sliceReturn = { paramIndexById, ownerParams: new Set<number>() };
    }
    this.bareParamBoundsById = new Map();
    // Parameters count as assigned; a function body starts from an empty
    // flow set (deferred bindings are per-function).
    const outerFlow = this.assignedFlow;
    this.assignedFlow = new Set();
    const outerScopeDepth = this.scope.length;
    this.pushScope();
    let paramIndex = 0;
    for (const param of sig.params) {
      // The mutable parameter bindings: a `mut self` receiver (the borrowed
      // view the mut-self design reserves — mutable but never moveable) and,
      // under the one mutability law, an ordinary parameter declared
      // `mut name: T` whose body writes through it (field writes, builtin
      // mutators, index writes). Everything else — plain parameters, `for`
      // variables — stays immutable.
      const isMutSelfRecv = sig.mutSelf === true && param.name === "self";
      const astParam = decl.params[paramIndex];
      const isMutBinding = astParam !== undefined && astParam.mutBinding === true;
      this.declareLocal(param.name, param.type, isMutSelfRecv || isMutBinding, param.nameSpan, undefined, false, true);
      if (this.fnCtx.sliceReturn !== undefined) {
        const declaredParam = this.scope[this.scope.length - 1]!.get(param.name);
        if (declaredParam !== undefined) {
          this.fnCtx.sliceReturn.paramIndexById.set(declaredParam.id, paramIndex);
        }
      }
      paramIndex++;
      if (isMutSelfRecv) {
        const declared = this.scope[this.scope.length - 1]!.get(param.name);
        if (declared !== undefined) declared.isMutSelfRecv = true;
      }
      // Record which parameters stand for a bounded type parameter of the
      // instance being checked, keyed by binding id so a shadowing `let` in
      // the body does not inherit the bound rules.
      const bounds = this.instanceParamBounds?.get(param.name);
      if (bounds !== undefined) {
        const local = this.scope[this.scope.length - 1]!.get(param.name);
        if (local !== undefined) this.bareParamBoundsById.set(local.id, bounds);
      }
    }
    // The stack seam: an AST the parser admitted (its guard bounds every
    // chain at 600) can still outrun the engine's real stack in this walk
    // under load — the construct families' per-node frame costs differ, so
    // the uniform budget is a margin, not a proof. The engine's RangeError
    // converts to the parser guard's own refusal, spelled once, and the
    // checker state unwinds to the body's entry; it never escapes as a
    // crash. The body's records stay partial, which the post-body phases
    // already tolerate for errored compiles (a body that errored has no
    // trustworthy records to prove over).
    try {
      const bodyType = this.checkBlock(decl.body, sig.returnType, "function body");

      // A non-unit function must produce its result either via a tail expression,
      // via at least one return statement, or via PROVEN divergence: a body that
      // can never fall off its end (a `loop` without a `break`, or a body ending
      // in a diverging expression) needs no tail return — the fall-through value
      // is unreachable, which is what this rule guards against. The proof
      // refines the conservative `blockDiverges` scan with the resolved break
      // targets: a `loop` NO break targeted (its record carries no
      // contribution) never falls out — every `break` in its body belongs to an
      // inner loop — so it diverges exactly, the same answer its own type gave.
      if (
        decl.body.tail === undefined &&
        bodyType.kind !== "error" &&
        !typesEqual(this.ctx.unit, sig.returnType) &&
        !containsReturn(decl.body) &&
        !blockDiverges(decl.body) &&
        !this.blockProvenDivergingExact(decl.body)
      ) {
        this.error(
          `function '${sig.name}' must return a value of type '${typeName(sig.returnType)}'`,
          decl.body.span,
        );
      }
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
      while (this.scope.length > outerScopeDepth) this.popScope();
      this.assignedFlow = outerFlow;
      this.fnCtx = undefined;
      this.currentModule = prevModule;
      this.currentSelfType = prevSelf;
      this.reportNestingDepthOverflow(decl.body.span);
      return;
    }

    this.popScope();
    this.assignedFlow = outerFlow;
    // The body's answer to the slice-return law lands on the signature: the
    // parameter indices every returned view rooted at. A legal body has at
    // least one (every slice return registered its owners); an empty set
    // only ever follows already-reported errors.
    const activeSliceReturn = this.fnCtx?.sliceReturn;
    if (activeSliceReturn !== undefined) {
      sig.sliceReturnOwnerParams = activeSliceReturn.ownerParams;
    }
    // The async fn's end-of-body pass: the frame plan (spills, await sites,
    // memo fields) lands while the scope stack still resolves names, and the
    // W0018 scan runs over the future bindings the body never awaited.
    if (sig.async === true) {
      this.finishAsyncBody(decl, sig);
    }
    this.fnCtx = undefined;
    this.currentModule = prevModule;
    this.currentSelfType = prevSelf;
  }
};
}
