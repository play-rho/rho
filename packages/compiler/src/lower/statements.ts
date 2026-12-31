// The lowering pass, statements: let/assign/while and their targets.

import {
 FieldTarget,
 AssignStmt,
 AssignTarget,
 BlockExpr,
 BreakStmt,
 ContinueStmt,
 DeferStmt,
 DestructureElem,
 DestructurePattern,
 Expr,
 FieldExpr,
 IndexExpr,
 IndexTarget,
 IntLitExpr,
 LetStmt,
 LoopExpr,
 Stmt,
 WhileStmt,
} from "../ast.js";
import {
  IrArgConv,
  IrFieldInit,
  IrInstr,
  IrLocal,
  TRAP_KIND_INDEX_OOB,
} from "../ir.js";
import type { Span } from "../span.js";
import type { PatternInfo } from "../checker/records.js";
import {
  FieldLayout,
  FIX_INDEX_SWITCH_MAX,
  RhoType,
  StructDef,
  StructType,
  TYPE_TAG_OFFSET,
  WasmVal,
  fieldAt,
  isV128,
  groupTypeMembers,
  isFixArray,
  isGuardedInlineEnum,
  isHeap,
  isPackedView,
  isValueStruct,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import { fixAccessAligned, fixArrayHelperName, fixSlotMembers, type GroupArrayMember } from "../grouparray.js";

import { unboxedArrayElem, unboxedHelperName,
  DeferReg,
  BOOL_TYPE,
  CaptureSlot,
  CellSlot,
  I32_TYPE,
  LoopCtx,
  fixArrayElementStride,
  irOpForCompoundAssign,
  isStringType,
  narrowLawOf,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithStatements<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  // ------------------------------------------------------------------
  // Statements
  // ------------------------------------------------------------------

  lowerStmt(stmt: Stmt): void {
    switch (stmt.kind) {
      case "LetStmt":
        if (stmt.pattern !== undefined) {
          this.lowerLetElse(stmt);
          break;
        }
        this.lowerLet(stmt);
        break;
      case "AssignStmt":
        this.lowerAssign(stmt);
        break;
      case "WhileStmt":
        this.lowerWhile(stmt);
        break;
      case "ForStmt":
        this.lowerFor(stmt);
        break;
      case "ReturnStmt":
        this.lowerReturn(stmt);
        break;
      case "BreakStmt":
        this.lowerBreak(stmt);
        break;
      case "ContinueStmt":
        this.lowerContinue(stmt);
        break;
      case "DeferStmt":
        this.lowerDefer(stmt);
        break;
      case "ExprStmt": {
        this.evalToTemp(stmt.expr, "stmt");
        break;
      }
    }
  }

  /**
   * `defer <statement>;` — capture the action's operands into frame locals
   * and register the action on the enclosing block's frame. The captures
   * evaluate HERE (the Go law: the arguments evaluate at the `defer`), one
   * frame local per operand; the block's exits replay the statement over
   * those locals. The variable target of a deferred assignment needs no
   * capture — the write names the binding when it lands at the exits.
   */
  lowerDefer(stmt: DeferStmt): void {
    const frame = this.deferFrames[this.deferFrames.length - 1];
    const inner = stmt.stmt;
    if (frame === undefined) {
      // Recovery (a defer outside any statement list — compile already
      // failed elsewhere): run the action once, here, so the wasm stays valid.
      this.lowerStmt(inner);
      return;
    }
    const subst = new Map<Expr, IrLocal>();
    if (inner.kind === "ExprStmt" && inner.expr.kind === "CallExpr") {
      const call = inner.expr;
      if (call.callee.kind === "FieldExpr") {
        this.captureDeferOperand((call.callee as FieldExpr).object, subst);
      }
      for (const arg of call.args) this.captureDeferOperand(arg, subst);
    } else if (inner.kind === "AssignStmt") {
      const target = inner.target;
      if (target.kind === "FieldTarget") this.captureDeferOperand(target.object, subst);
      if (target.kind === "IndexTarget") {
        this.captureDeferOperand(target.object, subst);
        for (const idx of target.indices) this.captureDeferOperand(idx, subst);
      }
      this.captureDeferOperand(inner.value, subst);
    }
    // The unwind build's pad registration: the action's operands
    // are captured above — a trap during the capture leaves the flag 0, so
    // the landing pad correctly skips an action that never registered — and
    // the pad-flag local arms the guarded replay from here on. One fresh
    // non-temp i32 per registration (a plain frame local: the coalescing
    // pass folds write-once temp chains, and a flag is write-many; the
    // frame-end walk never touches a scalar).
    let padFlag: number | undefined;
    if (this.unwindMode) {
      const flag = this.makeLocal(I32_TYPE, `$deferPad.${this.padRegs.length}`, false, false);
      this.emit({ k: "const", dst: flag.index, wasm: "i32", value: 1 });
      padFlag = flag.index;
    }
    const reg: DeferReg = { stmt: inner, subst, ...(padFlag !== undefined ? { padFlag } : {}) };
    if (padFlag !== undefined) this.padRegs.push({ flag: padFlag, reg });
    frame.regs.push(reg);
  }

  /** Evaluate one operand now and keep its frame local as the replay's source. */
  captureDeferOperand(expr: Expr, subst: Map<Expr, IrLocal>): void {
    const cap = this.evalToTemp(expr, "deferCap");
    if (cap !== undefined) {
      // The unwind build reads the capture twice (the natural replay and the
      // pad's guarded one), so the capture temp is an ordinary frame local:
      // marking it non-temp keeps the coalescing pass from folding a
      // single-replay capture chain away while the pad still reads it, and
      // rc-insert homes it like any user local (dropped at frame end,
      // null-safely, exactly what the pad's replay wants).
      if (this.unwindMode) cap.isTemp = false;
      subst.set(expr, cap);
    }
  }

  /**
   * `break` / `break label`. A plain break — or one whose target is the
   * innermost loop — is a single branch out of the loop.
   * A labeled break crossing at least one loop boundary sets its target's
   * flag first: the branch itself only exits the innermost loop, and the
   * enclosing body-end checks and region guards carry the exit the rest of
   * the way up.
   */
  lowerBreak(stmt: BreakStmt): void {
    const { ctx, targetCtx, target } = this.labeledJumpTargetOf(stmt);
    // `break EXPR;` — the value moves into the target loop's result local
    // BEFORE the branch: the loop's join reads it after the `while`. A valued
    // break is never labeled (the parser's label resolution owns the lone
    // identifier), so the target is the innermost loop — the checker refused
    // every while/for target before lowering ever ran.
    if (stmt.value !== undefined) {
      if (targetCtx?.resultLocal !== undefined) {
        this.evalExpr(stmt.value, targetCtx.resultLocal);
      } else {
        // Error recovery (the checker refused this break); evaluate anyway.
        this.evalExpr(stmt.value, undefined);
      }
    }
    // The blocks this break leaves replay their defers before the jump: the
    // frames up to and including the target loop's body, each
    // last-registered first.
    this.emitDefersForJump(targetCtx);
    this.labeledJumpCrosses(stmt, ctx, target);
    this.emit({ k: "brk" });
  }

  /**
   * Replay the defers a `break`/`continue` runs: the registrations of every
   * open frame from the innermost up to and including the target loop's body
   * frame — the blocks the jump leaves. The frame sits below on the stack
   * exactly while the body lowers, so the lookup answers while it can matter.
   */
  emitDefersForJump(targetCtx: LoopCtx | undefined): void {
    const frame = targetCtx?.bodyFrame;
    if (frame === undefined) return;
    const index = this.deferFrames.indexOf(frame);
    if (index < 0) return;
    this.emitDefersUpTo(index);
  }

  /**
   * `continue` / `continue label`. A plain continue steps the desugared for's
   * counter or index, then branches to the loop head. A labeled continue
   * targeting an outer loop sets that loop's continue flag and breaks out of
   * the innermost loop; the target's body-end consumption clears the flag,
   * steps the target loop (if it is a desugared for), and branches to its
   * condition — the exact semantics of jumping straight to that loop's head.
   */
  lowerContinue(stmt: ContinueStmt): void {
    const { ctx, targetCtx, target } = this.labeledJumpTargetOf(stmt);
    // The iteration this continue ends replays its defers first: the frames
    // up to and including the target loop's body, each last-registered first.
    this.emitDefersForJump(targetCtx);
    const plain = !this.labeledJumpCrosses(stmt, ctx, target);
    if (plain) {
      if (ctx?.asyncBackEdge !== undefined) {
        // An async loop's back-edge: reset the state word (and step the
        // async for's cursor) exactly as the natural loop bottom does.
        ctx.asyncBackEdge();
      } else if (ctx !== undefined && ctx.kind !== "while") {
        this.emitForStep(ctx);
      }
      this.emit({ k: "continue" });
    } else {
      this.emit({ k: "brk" });
    }
  }

  lowerLet(stmt: LetStmt): void {
    const declared = this.check.localTypes.get(stmt) ?? this.typeOf(stmt.init);
    const cellDef = this.check.boxedLocals.get(stmt);
    if (cellDef !== undefined) {
      this.lowerBoxedLet(stmt, declared, cellDef);
      return;
    }

    if (stmt.destructure !== undefined) {
      this.lowerDestructuringLet(stmt.destructure, declared, stmt.init);
      return;
    }

    // Deferred initialization (`let x: T;`): the slot declares without a
    // value. A heap slot starts null, and the RC pass treats a valueless
    // declare as "uninit" — no frame-end drop, no defensive drop on the
    // first store — while `rho_drop(0)` is a runtime no-op, so the
    // scope-exit paths stay sound on every partial path (see rc.ts's
    // ownership-model header). The checker has already rejected every read
    // before the initializing assignment.
    if (stmt.deferred === true) {
      const local = this.makeLocal(declared, stmt.name, false, false);
      this.declareInScope(stmt.name, local);
      this.emit({ k: "declareLocal", local: local.index });
      return;
    }

    const local = this.makeLocal(declared, stmt.name, false, false);

    // The initializer is evaluated before the name enters scope, so a shadowing
    // redeclaration reads the value it shadows (`let x = 1; let x = x + 1;`
    // binds 2), matching the checker's resolution; declaring first would make
    // the initializer read the fresh, still-uninitialized local.
    if (local.wasm === "none") {
      this.evalExpr(stmt.init, undefined);
      this.declareInScope(stmt.name, local);
      this.emit({ k: "declareLocal", local: local.index });
      return;
    }

    const temp = this.evalToTemp(stmt.init, `init.${stmt.name}`);
    this.declareInScope(stmt.name, local);
    if (temp !== undefined) {
      this.emit({ k: "declareLocal", local: local.index, init: temp.index });
      // Devirtualization: when the initializer was a closure object allocated
      // right here (lambda, method value, or fn reference), the variable holds
      // an object whose funcref slot is statically known — until some later
      // use kills that fact (see devirtFacts).
      const hoisted = this.closureProvenance.get(temp.index);
      if (hoisted !== undefined) {
        this.devirtFacts.set(local.index, hoisted);
      }
    } else {
      this.emit({ k: "declareLocal", local: local.index });
    }
  }

  /**
   * `let (a, b) = t;`: evaluate the initializer once, then read each bound
   * element out of the tuple object into its own fresh local. Heap elements
   * load with `heap: true`, so the RC pass gives every binding its own strong
   * reference and the tuple itself (still owned by this scope) releases its
   * references at scope end — the same discipline a struct field read uses.
   */
  /**
   * `let PATTERN = EXPR else { BLOCK };` — the early-exit binding. The
   * expression evaluates once into the match local, the pattern's test tree
   * runs against it exactly as a match arm's does, and the funnel is an
   * `if` whose else branch lowers the always-leaving block the checker
   * proved: any failed test clears the arm flag, so the else block lowers
   * ONCE (never per failed leaf), and control continues after the funnel
   * only on the match path.
   *
   * The bindings ride the OR-PATTERN's shared-local law: one slot per bound
   * name hoisted BEFORE the test tree (declared valueless, like a deferred
   * `let`), the binds storing into those slots on a match (`bindingTargets`)
   * instead of declaring arm-scope locals. That seat is what keeps the RC
   * balances exact on both paths: the else block's exit drops see valueless
   * slots (no-ops), the match path's stores move the dup'd payloads in, and
   * the uses after the statement read slots the merge holds as `maybe` —
   * dropped null-safely at the enclosing block's end, exactly an ordinary
   * `let`'s discipline. The test tree runs WITHOUT a scope of its own, so
   * the hoisted names resolve in the enclosing block for every following
   * statement.
   */
  lowerLetElse(stmt: LetStmt): void {
    const pattern = stmt.pattern!;
    const scrutType = this.typeOf(stmt.init);
    const scrutTemp = this.evalToTemp(stmt.init, "letElseScrut");
    if (scrutTemp === undefined) {
      // Ill-typed expression (compile already failed): keep the block's
      // shape so the rest of the enclosing block lowers, then fall through
      // with no bindings — the funnel's else-lowering itself.
      this.lowerLetElseBlock(stmt.elseBlock!);
      return;
    }
    const matchLocal = this.newTemp(scrutType, "matchTmp");
    this.emit({ k: "declareLocal", local: matchLocal.index, init: scrutTemp.index });

    const info = this.check.patternInfo.get(pattern);
    if (info === undefined || info.kind === "wildcard") {
      // A pattern the checker failed to resolve: run the else block (its
      // transfers still leave correctly) and continue with no bindings —
      // the compile has already failed; the wasm stays valid.
      this.lowerStmtBlock(stmt.elseBlock!);
      return;
    }

    // One shared slot per bound name, hoisted before the dispatch (the
    // or-pattern's hoist — collectOrBindings walks every nested bind).
    const targets = new Map<string, IrLocal>();
    const binds: Extract<PatternInfo, { kind: "bind" }>[] = [];
    this.collectOrBindings(info, binds);
    for (const bind of binds) {
      const local = this.makeLocal(bind.type, bind.name, false, false);
      this.emit({ k: "declareLocal", local: local.index });
      targets.set(bind.name, local);
      this.declareInScope(bind.name, local);
    }

    // The arm flag and the constants it clears from. Scalars — no RC
    // interaction; the same shape the match chain's arms keep.
    const ok = this.newTemp(BOOL_TYPE, "armOk");
    const okTrue = this.newTemp(BOOL_TYPE, "armOkYes");
    const okFalse = this.newTemp(BOOL_TYPE, "armOkNo");
    this.emit({ k: "const", dst: okTrue.index, wasm: "i32", value: 1 });
    this.emit({ k: "declareLocal", local: ok.index, init: okTrue.index });
    this.emit({ k: "const", dst: okFalse.index, wasm: "i32", value: 0 });
    const clearOk = (): void => {
      this.emit({ k: "storeLocal", dst: ok.index, src: okFalse.index, wasm: "i32" });
    };

    // No pushScope here: the hoisted binds already resolve in the enclosing
    // block's scope. onMatch is empty — the statement is the fall-through.
    this.emitPatternTests(info, { local: matchLocal, type: scrutType }, () => {}, clearOk, targets);

    const elseList: IrInstr[] = [];
    this.intoList(elseList, () => this.lowerLetElseBlock(stmt.elseBlock!));
    this.emit({ k: "if", cond: ok.index, then: [], else: elseList });
  }

  /**
   * The `let ... else` block's lowering: a nested block with its own scope
   * and defer frame — the same shape an if branch lowers with, never the
   * innermost loop's body frame (a let-else inside a loop body must not
   * steal the break/continue replay target).
   */
  lowerLetElseBlock(block: BlockExpr): void {
    this.pushScope();
    this.lowerStmtList(block.stmts, block.tail, (t, after) => {
      this.evalExpr(t, undefined);
      after();
    });
    this.popScope();
  }

  lowerDestructuringLet(pat: DestructurePattern, tupleType: RhoType, init: Expr): void {
    if (tupleType.kind !== "struct") {
      // Ill-typed initializer (compile already failed): evaluate for effect.
      this.evalExpr(init, undefined);
      return;
    }
    const tuple = this.evalToTemp(init, "destructure");
    if (tuple === undefined) return;
    this.emitDestructureReads(pat.elems, tuple, tupleType.def);
  }

  /**
   * Emit the reads behind a (possibly nested) destructuring pattern: every
   * bound name loads its tuple field into a fresh local; a nested pattern
   * loads the sub-tuple first, then recurses into it. Heap fields load with
   * `heap: true`, so the RC pass gives each binding its own strong reference.
   */
  emitDestructureReads(elems: DestructureElem[], holder: IrLocal, def: StructDef): void {
    elems.forEach((elem, i) => {
      const slot = def.fields[i];
      if (slot === undefined) return;
      const wasm = wasmOf(slot.type);
      if (elem.kind === "nested") {
        if (slot.type.kind !== "struct" || wasm === "none") return;
        const sub = this.newTemp(slot.type, "destr.sub");
        this.emit({
          k: "loadField",
          dst: sub.index,
          local: holder.index,
          offset: slot.offset,
          wasm: wasm as WasmVal,
          heap: slot.heap,
        });
        this.emitDestructureReads(elem.pattern.elems, sub, slot.type.def);
        return;
      }
      if (elem.wildcard) return;
      const local = this.makeLocal(slot.type, elem.name, false, false);
      this.declareInScope(elem.name, local);
      if (wasm === "none") {
        this.emit({ k: "declareLocal", local: local.index });
        return;
      }
      const value = this.newTemp(slot.type, `destr.${elem.name}`);
      this.emit({
        k: "loadField",
        dst: value.index,
        local: holder.index,
        offset: slot.offset,
        wasm: wasm as WasmVal,
        heap: slot.heap,
      });
      this.emit({ k: "declareLocal", local: local.index, init: value.index });
    });
  }

  /**
   * A `let mut` variable that closures capture mutably: the value goes into a
   * one-field heap cell allocated right here (a fresh cell per iteration when
   * the declaration runs inside a loop). The variable's scope entry is a
   * CellSlot, so every later read and write in this function routes through
   * the cell, and each capturing closure dup's the cell pointer into its env.
   */
  lowerBoxedLet(stmt: LetStmt, valueType: RhoType, cellDef: StructDef): void {
    const cellType: RhoType = { kind: "struct", def: cellDef };
    const local = this.makeLocal(cellType, stmt.name, false, false);

    // Same ordering as `lowerLet`: the initializer evaluates before the name
    // enters scope, so a shadowing redeclaration reads the value it shadows.
    // A deferred declaration has no initializer: the cell allocates with its
    // field zeroed (null), and the checker's definite-assignment rule keeps
    // every read and capture off that path until the initializing store.
    const init = stmt.deferred === true ? undefined : this.evalToTemp(stmt.init, `init.${stmt.name}`);
    this.declareInScope(stmt.name, { cell: true, local: local.index, valueType, cellDef });
    const cell = this.newTemp(cellType, `cell.${stmt.name}`);
    const fields: IrFieldInit[] = [];
    const wasm = wasmOf(valueType);
    if (init !== undefined && wasm !== "none") {
      fields.push({ offset: cellDef.fields[0]!.offset, src: init.index, wasm: wasm as WasmVal });
    }
    this.emit({
      k: "allocStruct",
      dst: cell.index,
      typeId: cellDef.typeId,
      size: cellDef.size,
      fields,
      site: stmt.span.start,
    });
    this.emit({ k: "declareLocal", local: local.index, init: cell.index });
  }

  resolveTarget(
    target: AssignTarget,
    writeHazard = false,
  ):
    | { kind: "local"; local: IrLocal }
    | { kind: "cell"; slot: CellSlot }
    | { kind: "capturedCell"; slot: CaptureSlot }
    | { kind: "field"; objTemp: IrLocal; field: FieldLayout }
    | { kind: "groupMember"; local: IrLocal; start: number; count: number }
    | { kind: "fixSwitchWrite"; local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef }
    | { kind: "fixMemWrite"; base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType }
    | { kind: "viewField"; viewTemp: IrLocal; elem: RhoType; start: number; count: number }
    | { kind: "elemBoxed"; recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span; owned?: number }
    | undefined {
    if (target.kind === "VarTarget") {
      const entry = this.lookupEntry(target.name);
      if (entry === undefined) return undefined;
      if ("cell" in entry) return { kind: "cell", slot: entry };
      if ("capture" in entry) {
        if (entry.boxed) return { kind: "capturedCell", slot: entry };
        return undefined; // plain captured name: writes were rejected by the checker
      }
      return { kind: "local", local: entry };
    }
    // A fixed-array index target resolves here (lowerAssign routes only the
    // non-fixed-array index shapes to lowerIndexAssign): `a[i] = v` writes
    // the binding's own member slots, `heap.field[i] = v` writes the
    // containing object's inline words at the member's absolute offset.
    if (target.kind === "IndexTarget") {
      // lowerAssign routed only the fixed-array index shapes here; undefined
      // is a checker-rejected site (the value emits for effect).
      return this.resolveFixArrayIndexTarget(target);
    }
    const objType = this.typeOf(target.object);
    if (objType.kind !== "struct") return undefined;
    // Writing through a packed-struct VIEW (`v.f = e`): the view's two words
    // ARE an address (the region pointer + the view offset — copied into a
    // temp, the copy addresses the same region), so the write lands at the
    // field's packed offset over the borrowed bytes via storePacked. The
    // write method handles plain, compound and whole-group forms.
    if (isPackedView(objType) && objType.def.view !== undefined) {
      const elem = objType.def.view.elem;
      if (elem.kind !== "struct") return undefined;
      const span = valueStructFieldSpan(elem.def, target.field);
      if (span === undefined || span.count === 0) return undefined;
      const viewTemp = this.evalToTemp(target.object, "viewPlace");
      if (viewTemp === undefined) return undefined;
      return { kind: "viewField", viewTemp, elem, start: span.start, count: span.count };
    }
    const field = fieldAt(objType.def, target.field);
    if (field === undefined) return undefined;
    // An unboxed-struct element's field place rides FIRST: the chain may
    // address the element's own fields or descend into an inline value-struct
    // field of the element (`items[0].g.a = v` — objType here is the VALUE
    // struct, whose own memory place would evaluate the element into a twin
    // and store into the dying copy). The round-trip place keeps the write:
    // the element boxes once, the folded-offset write lands on the twin, the
    // set decomposes it back. The write hazard (the borrowed-place window
    // law) keeps the round-trip but roots it at an owned array temp — the
    // ONLY sound hazard shape here, because the ordinary owned evaluation's
    // read boxes a fresh twin whose write would die with it.
    const elemBoxed = this.resolveUnboxedElemFieldWrite(target, writeHazard);
    if (elemBoxed !== undefined) return elemBoxed;
    // Writing through a VALUE STRUCT object: its members are wasm locals
    // (a group binding) or inline words of the containing heap object (a
    // group field read) — never a pointer, so the ordinary "copy the object
    // into a temp and store into it" path would write into a dying copy.
    // Two places result: a group binding member (`p.x = v` — groupSet into
    // the binding's own locals) and a group field of a heap object
    // (`line.a.x = v` — a storeField at the member's absolute offset, the
    // object pointer evaluated once).
    if (isValueStruct(objType)) {
      const span = valueStructFieldSpan(objType.def, target.field);
      if (span === undefined) return undefined;
      // A chain over group BINDINGS (a plain binding, a fixed-array element
      // `pts[0].x`, a value-struct field chain `g.inner.x`): the members are
      // the head binding's own wasm locals — write them through groupSet at
      // the accumulated member start.
      const binding = this.resolveGroupBindingPlace(target.object);
      if (binding !== undefined) {
        return {
          kind: "groupMember",
          local: binding.local,
          start: binding.start + span.start,
          count: span.count,
        };
      }
      // A group reached through memory: only a field chain over heap
      // objects (the checker refuses every other write place), so evaluate
      // the chain's HEAP BASE once and accumulate the member byte offset.
      // The ordinary field path then handles the write itself — scalar
      // member, whole group member, compound arithmetic or overload — at
      // the absolute offset, because it dispatches on the FIELD's own type
      // (the emitter expands a group-typed storeField member-wise).
      const place = this.resolveGroupMemoryPlace(target.object, writeHazard);
      if (place !== undefined) {
        const subOffset = this.groupMemberByteOffset(objType.def, target.field);
        return {
          kind: "field",
          objTemp: place.base,
          field: { ...field, offset: place.byteOffset + subOffset },
        };
      }
      // A runtime-indexed fixed-array step inside the chain
      // (`heap.field[i].x = v`): the place is the helper family's.
      return this.resolveFixArrayRuntimeWrite(target);
    }
    const objTemp = this.resolveBorrowedIndexedFieldObject(target.object, writeHazard);
    if (objTemp !== undefined) return { kind: "field", objTemp, field };
    const owned = this.newTemp(objType, "place");
    this.evalExpr(target.object, owned);
    return { kind: "field", objTemp: owned, field };
  }

  /**
   * The field-write place over an unboxed-struct element (`items[0].n = v`,
   * `items[0].p = v`, `items[0].g.x = v`): the chain's index step over an
   * Array whose element is an unboxed struct answers the round-trip place —
   * the receiver and index evaluated once, and the TARGET field folded to
   * its offset inside the BOXED twin (the twin is the struct the `s` get
   * allocates, so its field offsets are the def's own). The write lands on
   * the twin through the ordinary field-write body and the `s` set
   * decomposes it back. The place's span is the INDEX STEP's own — the trap
   * record stages it, so an out-of-range box reports the indexing site.
   * A chain descending THROUGH a handle field answers undefined — the
   * ordinary owned evaluation handles it soundly, because the deeper write
   * reaches shared pointee objects the element's handle word names. A write
   * hazard (the value's window may free the chain — the borrowed-place
   * window law) answers undefined too: the owned evaluation at the tail
   * takes the write.
   */
  resolveUnboxedElemFieldWrite(target: FieldTarget, writeHazard = false): { kind: "elemBoxed"; recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span; owned?: number } | undefined {
    // Collect the chain steps from the target down to the root: field steps
    // only here (the literal fixed-array index spellings ride the IndexTarget
    // resolver, which collects its own outer step before calling the walk).
    const collected: ({ kind: "field"; field: string } | { kind: "litIndex"; lit: number })[] = [];
    let cursor: Expr | FieldTarget = target;
    let depth = 0;
    while (depth++ < 64) {
      if (cursor.kind === "FieldTarget") {
        collected.push({ kind: "field", field: cursor.field });
        cursor = cursor.object;
        continue;
      }
      if (cursor.kind === "FieldExpr") {
        collected.push({ kind: "field", field: cursor.field });
        cursor = cursor.object;
        continue;
      }
      break;
    }
    if (cursor.kind !== "IndexExpr") return undefined;
    return this.resolveUnboxedElemPlaceWalk(cursor, collected, writeHazard);
  }

  /**
   * The shared walk behind the unboxed element's write places: the chain
   * above `root` (an index step over an unboxed-element array) is `collected`
   * — field steps and checker-proven literal fixed-array index steps. Folds
   * the target field's offset inside the BOXED twin and answers the
   * round-trip place; undefined for every chain the twin law cannot carry,
   * and for a write hazard (the borrowed-place window law — the value's
   * window may free the array between the walk and the set).
   */
  resolveUnboxedElemPlaceWalk(
    root: IndexExpr,
    collected: ({ kind: "field"; field: string } | { kind: "litIndex"; lit: number })[],
    writeHazard = false,
  ): { kind: "elemBoxed"; recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span; owned?: number } | undefined {
    const objType = this.typeOf(root.object);
    if (objType.kind !== "array") return undefined;
    const ub = unboxedArrayElem(objType.elem);
    if (ub === undefined) return undefined;
    // The write hazard keeps the round-trip but roots it at an OWNED array:
    // the chain's prefix evaluates once into a strong reference the value's
    // window cannot release, the twin get/set borrow it, and the caller
    // drops it after the set (`owned`). The ordinary owned evaluation is
    // NOT the fallback here — its read boxes a fresh twin whose write dies
    // with it, so the element would never see the value.
    let recv: number | undefined;
    let owned: number | undefined;
    if (writeHazard) {
      const ownedArr = this.fillOwnedPlace(root.object, objType, "elemWriteOwned");
      if (ownedArr === undefined) return undefined;
      recv = ownedArr.index;
      owned = ownedArr.index;
    } else {
      recv = this.evalBorrowedReceiver(root.object);
      if (recv === undefined) return undefined;
    }
    const idx = this.evalToTemp(root.indices[0]!, "elemPlaceIdx");
    if (idx === undefined) return undefined;
    // The field steps above the index step, addressed type outward-in. The
    // step directly on the element folds its BOXED def offset (the twin IS
    // the boxed struct, so the storeField law matches the def's field list
    // exactly); every deeper step lives inside a value-struct or fixed-array
    // field, whose members ride the GROUP law from zero (valueStructMembers —
    // the boxed def offsets carry the heap header the group doesn't have). A
    // heap-typed descent answers undefined (the shared pointee's own law).
    let addressed: RhoType = objType.elem;
    let offset = 0;
    let targetField: FieldLayout | undefined;
    for (let k = collected.length - 1; k >= 0; k--) {
      const step = collected[k]!;
      if (step.kind === "litIndex") {
        // A literal fixed-array element: the members ride the group law off
        // the anonymous def (the member named by the literal index).
        if (!isFixArray(addressed)) return undefined;
        const span = valueStructFieldSpan(addressed.def, String(step.lit));
        const m = span !== undefined ? valueStructMembers(addressed.def)[span.start] : undefined;
        if (m === undefined) return undefined;
        offset += m.offset;
        if (k === 0) {
          const slotField = addressed.def.fields[step.lit]!;
          targetField = { ...slotField, type: m.type, offset: 0 };
        } else {
          addressed = addressed.def.fields[step.lit]!.type;
        }
        continue;
      }
      if (addressed.kind !== "struct") return undefined;
      const field = fieldAt(addressed.def, step.field);
      if (field === undefined || field.size === 0) return undefined;
      // A heap-typed field keeps boxed semantics: only the TARGET field may
      // be one (the whole-field write releases the old word); a deeper chain
      // through it falls back to the owned evaluation (sound: the deeper
      // write reaches the shared pointee).
      if (field.heap && k > 0) return undefined;
      if (k === collected.length - 1) {
        offset += field.offset;
      } else {
        const span = valueStructFieldSpan(addressed.def, step.field);
        const m = span !== undefined ? valueStructMembers(addressed.def)[span.start] : undefined;
        if (m === undefined) return undefined;
        offset += m.offset;
      }
      if (k === 0) {
        targetField = field;
      } else {
        addressed = field.type;
      }
    }
    if (targetField === undefined) return undefined;
    return { kind: "elemBoxed", recv: recv!, idx, elem: objType.elem, field: { ...targetField, offset }, span: root.span, ...(owned !== undefined ? { owned } : {}) };
  }

  /**
   * The write through an unboxed-struct element's round-trip place: the `s`
   * get boxes the element into a fresh twin (bounds-checked, the receiver
   * borrowed), the ordinary field-write body lands the write on the twin's
   * struct-def'd slot (rc-insert keeps every heap-field law there), and the
   * `s` set decomposes the twin back into the element — releasing the old
   * element's handle words, dup'ing the twin's in, dropping the twin. The
   * bounds check rides the get, so an out-of-range index traps exactly like
   * the whole-element assign does.
   */
  lowerElemBoxedFieldWrite(
    stmt: AssignStmt,
    r: { recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span; owned?: number },
  ): void {
    const ub = unboxedArrayElem(r.elem)!;
    const twin = this.newTemp(r.elem, "elemTwin");
    const tag = this.emitConstI32(ub.structTypeId, "elemTwinTag");
    // Both calls stage the INDEX STEP's own span (the place carried it): a
    // trapping bounds check reports the indexing site, not the statement.
    this.emit({
      k: "call",
      dst: twin.index,
      func: unboxedHelperName("get", ub.layout, false),
      args: [r.recv, r.idx.index, tag.index],
      borrowRecv: true,
      span: r.span,
    });
    this.lowerFieldWriteBody(stmt, twin, r.field);
    this.emit({
      k: "call",
      func: unboxedHelperName("set", ub.layout, false),
      args: [r.recv, r.idx.index, twin.index],
      borrowRecv: true,
      span: r.span,
    });
    // The window cure's owned array dies here, not at the frame's end.
    if (r.owned !== undefined) this.emit({ k: "drop", local: r.owned });
  }

  /**
   * The field-write place over an indexed chain whose element is a heap
   * struct: the borrowed element pointer (`items[0].n = v`'s write place),
   * zero RC operations on the chain. Undefined — and the caller falls back
   * to the ordinary owned evaluation — for every chain without a heap-Array
   * index step (those keep their exact IR), the lowerer cannot walk, or a
   * write hazard (the borrowed-place window law: the value's window may
   * free the element between the walk and the write).
   */
  resolveBorrowedIndexedFieldObject(object: Expr, writeHazard = false): IrLocal | undefined {
    if (!this.chainHasHeapIndexStep(object)) return undefined;
    if (writeHazard) return undefined;
    return this.evalBorrowedIndexedPlace(object);
  }

  /**
   * A fixed-array index target `a[i]` / `g.cells[i]` / `heap.grid.cells[i]` /
   * `pairs[1][0]`: the checker's E0220 law already proved every index a
   * literal in range, so the place resolves like the value-struct member
   * law's — a chain over group BINDINGS writes the binding's own member
   * slots (`groupMember`, the groupSet path, the member start accumulated
   * through every field and index step), and a chain whose head is a HEAP
   * object writes the object's inline words at the member's absolute offset
   * (`field`, the storeField path, the base pointer evaluated once).
   * Undefined only on checker-rejected or unrepresentable sites, which the
   * caller lowers for effect.
   */
  resolveFixArrayIndexTarget(
    target: IndexTarget,
  ):
    | { kind: "field"; objTemp: IrLocal; field: FieldLayout }
    | { kind: "groupMember"; local: IrLocal; start: number; count: number }
    | { kind: "fixSwitchWrite"; local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef }
    | { kind: "fixMemWrite"; base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType }
    | { kind: "viewField"; viewTemp: IrLocal; elem: RhoType; start: number; count: number }
    | { kind: "elemBoxed"; recv: number; idx: IrLocal; elem: RhoType; field: FieldLayout; span: Span; owned?: number }
    | undefined {
    const objType = this.typeOf(target.object);
    if (!isFixArray(objType)) return undefined;
    const literal = target.indices.length === 1 && target.indices[0]!.kind === "IntLitExpr"
      ? Number((target.indices[0]! as IntLitExpr).value)
      : undefined;
    if (literal === undefined) {
      // The runtime paths the checker's law admitted: the member dispatch
      // over a group receiver, or the address family over a memory-backed
      // one. A literal index below 0 or past N is checker-rejected and the
      // ordinary path emits nothing.
      return this.resolveFixArrayRuntimeWrite(target);
    }
    if (literal < 0 || literal >= objType.def.fixArray!.n) return undefined;
    const span = valueStructFieldSpan(objType.def, String(literal));
    if (span === undefined || span.count === 0) return undefined;
    if (target.object.kind === "IdentExpr") {
      const entry = this.lookupEntry(target.object.name);
      if (entry === undefined || "cell" in entry || "capture" in entry) return undefined;
      return { kind: "groupMember", local: entry, start: span.start, count: span.count };
    }
    // A chain over group bindings (a value struct local's field, a nested
    // array's element): the members live in the head binding's own locals,
    // flattened member order — accumulate each step's member start.
    const binding = this.resolveGroupBindingPlace(target.object);
    if (binding !== undefined) {
      return {
        kind: "groupMember",
        local: binding.local,
        start: binding.start + span.start,
        count: span.count,
      };
    }
    // A chain over heap objects: evaluate the base once, write at the
    // absolute offset. The unboxed element's round-trip rides FIRST: when the
    // chain below the literal index bottoms at an unboxed index step, the
    // memory place would evaluate the element into a twin and store into the
    // dying copy — the round-trip keeps the write (box, fold the member
    // offset, set back).
    if (target.object.kind === "FieldExpr" || target.object.kind === "IndexExpr") {
      const below: ({ kind: "field"; field: string } | { kind: "litIndex"; lit: number })[] = [];
      let cursor: Expr = target.object;
      let depth = 0;
      while (depth++ < 64) {
        if (cursor.kind === "FieldExpr") {
          below.push({ kind: "field", field: cursor.field });
          cursor = cursor.object;
          continue;
        }
        if (cursor.kind === "IndexExpr") {
          const innerType = this.typeOf(cursor.object);
          const innerLit =
            cursor.indices.length === 1 && cursor.indices[0]!.kind === "IntLitExpr"
              ? Number((cursor.indices[0]! as IntLitExpr).value)
              : undefined;
          if (isFixArray(innerType) && innerLit !== undefined && innerLit >= 0 && innerLit < innerType.def.fixArray!.n) {
            below.push({ kind: "litIndex", lit: innerLit });
            cursor = cursor.object;
            continue;
          }
        }
        break;
      }
      if (cursor.kind === "IndexExpr") {
        const elemBoxed = this.resolveUnboxedElemPlaceWalk(cursor, [{ kind: "litIndex", lit: literal }, ...below]);
        if (elemBoxed !== undefined) return elemBoxed;
      }
    }
    const place = this.resolveGroupMemoryPlace(target.object);
    if (place === undefined) {
      // A runtime-indexed step inside the chain (`heap.rows[i][0] = v`): the
      // literal folds into the flat index the helper family checks.
      return this.resolveFixArrayRuntimeWrite(target);
    }
    const m = valueStructMembers(objType.def)[span.start]!;
    const slot = objType.def.fields[literal]!;
    const pseudo: FieldLayout = {
      name: `[${literal}]`,
      type: slot.type,
      offset: place.byteOffset + m.offset,
      align: m.align,
      size: m.size,
      heap: false,
      weak: false,
    };
    return { kind: "field", objTemp: place.base, field: pseudo };
  }

  /**
   * The runtime-indexed fixed-array write place — `a[i] = v` (i a computed
   * expression) and the shapes a static step above it spells:
   * `heap.field[i].x = v`, `g.rows[i][2] = v`, `a[i].x += v`. The walk peels
   * the static steps above the runtime one (field steps and in-range literal
   * index steps), resolves the chain BELOW it to a place, and answers one of
   * the two lowering shapes the checker's law admitted:
   *
   * - `fixSwitchWrite`: the chain below roots at a group BINDING and the
   *   length is within the dispatch budget — case k writes member
   *   `start + span(k) + delta`, the out-of-range index taking the trap
   *   fallback. Zero copies, the write lands in the binding's own locals.
   * - `fixMemWrite`: the chain below resolves to a memory place (a heap
   *   base) — one `rho_fix_setg` call writes the addressed slot at
   *   `base + off + idxArg * stride`, the helper's own compare-and-trap
   *   carrying the bounds law. A literal index step above the runtime one
   *   folds into a FLAT index (`idxArg = idx * n_inner + lit`, the flat
   *   length `n * n_inner`) — exact because the outer element stride equals
   *   `n_inner` inner strides (no padding between packed equal elements),
   *   and the flat check still bounds both components when the literal is
   *   in range (a negative runtime index wraps huge unsigned and traps).
   *
   * Undefined for every shape the checker refused (a longer local group, a
   * second runtime step, an out-of-range literal above the runtime one) —
   * the caller emits the value for effect, exactly like its other
   * checker-rejected recoveries.
   */
  resolveFixArrayRuntimeWrite(
    target: AssignTarget,
  ):
    | { kind: "fixSwitchWrite"; local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef }
    | { kind: "fixMemWrite"; base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType }
    | { kind: "viewField"; viewTemp: IrLocal; elem: RhoType; start: number; count: number }
    | undefined {
    // The static steps above the runtime one, peeled OUTSIDE-IN (the fold
    // below walks them reversed, receiver-first). The AssignTarget head
    // contributes its own step; the rest of the chain is an Expr walk.
    type Step = { kind: "field"; field: string } | { kind: "index"; lit: number };
    const steps: Step[] = [];
    // The walk answers { recv, idx } at the runtime step, undefined on a
    // checker-rejected literal, null when the chain is all static.
    const walk = (expr: Expr): { recv: Expr; idx: Expr } | undefined | null => {
      if (expr.kind === "FieldExpr") {
        steps.push({ kind: "field", field: expr.field });
        return walk(expr.object);
      }
      if (expr.kind === "IndexExpr") {
        const lit =
          expr.indices.length === 1 && expr.indices[0]!.kind === "IntLitExpr"
            ? Number((expr.indices[0]! as IntLitExpr).value)
            : undefined;
        if (lit !== undefined && lit >= 0) {
          steps.push({ kind: "index", lit });
          return walk(expr.object);
        }
        if (lit !== undefined) return undefined; // out of range: checker-rejected
        return { recv: expr.object, idx: expr.indices[0]! };
      }
      return null; // a binding or any other head: all static below
    };
    let found: { recv: Expr; idx: Expr } | undefined | null;
    if (target.kind === "FieldTarget") {
      steps.push({ kind: "field", field: target.field });
      found = walk(target.object);
    } else if (target.kind === "IndexTarget") {
      const lit =
        target.indices.length === 1 && target.indices[0]!.kind === "IntLitExpr"
          ? Number((target.indices[0]! as IntLitExpr).value)
          : undefined;
      if (lit !== undefined && lit >= 0) {
        steps.push({ kind: "index", lit });
        found = walk(target.object);
      } else if (lit !== undefined) {
        return undefined; // checker-rejected literal index
      } else {
        found = { recv: target.object, idx: target.indices[0]! };
      }
    } else {
      return undefined;
    }
    if (found === null || found === undefined) return undefined;
    const objType = this.typeOf(found.recv);
    if (!isFixArray(objType)) return undefined;
    const fa = objType.def.fixArray!;
    const idx = this.evalToTemp(found.idx, "fixIdx");
    if (idx === undefined) return undefined;

    // The step fold, receiver-first. A field step addresses a member within
    // the current element (a value struct); a literal index step descends
    // into the element's own fixed array.
    const foldSteps = (): {
      addressed: RhoType;
      offDelta: number;
      memberDelta: number;
      flatMul: number;
      litAdd: number;
      len: number;
      stride: number;
      /** The addressed slot's MEMORY byte width when it is one scalar: the
       * packed span the stepped member carries (the whole-element case the
       * stride speaks). A group-addressed slot rides its own layout. */
      slotBytes: number;
    } | undefined => {
      let addressed: RhoType = fa.elem;
      let offDelta = 0;
      let memberDelta = 0;
      let flatMul = 1;
      let litAdd = 0;
      let len = fa.n;
      // The stride the helper multiplies the (possibly flat) index by: the
      // RECEIVER level's element stride, narrowing to the inner level's own
      // stride as a literal index step descends into the element's array.
      let stride = fixArrayElementStride(objType.def);
      let slotBytes = stride;
      for (let s = steps.length - 1; s >= 0; s--) {
        const step = steps[s]!;
        if (step.kind === "field") {
          const def = addressed.kind === "struct" ? addressed.def : undefined;
          if (def === undefined) return undefined;
          const span = valueStructFieldSpan(def, step.field);
          if (span === undefined || span.count === 0) return undefined;
          const members = valueStructMembers(def);
          offDelta += members[span.start]!.offset;
          slotBytes = members[span.start]!.size;
          memberDelta += span.start;
          addressed = fieldAt(def, step.field)!.type;
        } else {
          if (!isFixArray(addressed)) return undefined;
          const innerFa = addressed.def.fixArray!;
          if (step.lit >= innerFa.n) return undefined; // checker-refused; emit nothing
          flatMul *= innerFa.n;
          litAdd = litAdd * innerFa.n + step.lit;
          len *= innerFa.n;
          stride = fixArrayElementStride(addressed.def);
          slotBytes = stride;
          memberDelta += valueStructFieldSpan(addressed.def, String(step.lit))?.start ?? 0;
          addressed = innerFa.elem;
        }
      }
      return { addressed, offDelta, memberDelta, flatMul, litAdd, len, stride, slotBytes };
    };

    // The memory shape: the helper family over the chain's heap base.
    const place = this.resolveGroupMemoryPlace(found.recv);
    if (place !== undefined) {
      const folded = foldSteps();
      if (folded === undefined) return undefined;
      const slotMembers = fixSlotMembers(folded.addressed, folded.slotBytes);
      const memSafe = !fixAccessAligned(place.byteOffset + folded.offDelta, folded.stride, slotMembers);
      let idxArg = idx;
      if (folded.flatMul !== 1 || folded.litAdd !== 0) {
        const mulT = this.newTemp(I32_TYPE, "fixFlatMul");
        this.emit({ k: "const", dst: mulT.index, wasm: "i32", value: folded.flatMul });
        const prod = this.newTemp(I32_TYPE, "fixFlatProd");
        this.emit({ k: "binop", dst: prod.index, op: "mul", wasm: "i32", lhs: idx.index, rhs: mulT.index });
        const addT = this.newTemp(I32_TYPE, "fixFlatAdd");
        this.emit({ k: "const", dst: addT.index, wasm: "i32", value: folded.litAdd });
        idxArg = this.newTemp(I32_TYPE, "fixFlat");
        this.emit({ k: "binop", dst: idxArg.index, op: "add", wasm: "i32", lhs: prod.index, rhs: addT.index });
      }
      return { kind: "fixMemWrite", base: place.base, off: place.byteOffset + folded.offDelta, idx: idxArg, len: folded.len, stride: folded.stride, members: slotMembers, safe: memSafe, type: folded.addressed };
    }

    // The switch shape: the chain below roots at a group binding and the
    // length fits the dispatch budget. The steps above fold into a member
    // delta within the element's own member span.
    if (fa.n > FIX_INDEX_SWITCH_MAX) return undefined;
    const binding = this.resolveGroupBindingPlace(found.recv);
    if (binding === undefined) return undefined;
    const folded = foldSteps();
    if (folded === undefined) return undefined;
    return {
      kind: "fixSwitchWrite",
      local: binding.local,
      start: binding.start,
      n: fa.n,
      idx,
      memberDelta: folded.memberDelta,
      count: groupTypeMembers(folded.addressed)?.length ?? 1,
      elemType: fa.elem,
      fixDef: objType.def,
    };
  }

  /**
   * The OOB trap fallback one runtime dispatch spells: `__rho_trap` with the
   * index-ob record's (kind, index, static length, the site's span start) —
   * the same record shape the checked runtime helpers report.
   */
  emitFixTrapFallback(idx: IrLocal, n: number, spanStart: number): IrInstr[] {
    const body: IrInstr[] = [];
    this.intoList(body, () => {
      const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "oobKind");
      const len = this.emitConstI32(n, "oobLen");
      const spanOff = this.emitConstI32(spanStart, "oobSpan");
      const zero = this.emitConstI32(0, "oobZero");
      this.emit({
        k: "call",
        func: "__rho_trap",
        args: [kind.index, idx.index, len.index, spanOff.index, zero.index, zero.index],
      });
    });
    return body;
  }

  /**
   * The runtime-indexed write over a GROUP binding: one index `switch` whose
   * case k writes element k's addressed members (`groupSet`s into the
   * binding's own slots — no copy, the binding's other members keep their
   * values) and whose fallback is the OOB trap. The value evaluates ONCE
   * before the dispatch; a compound form reads the addressed members,
   * applies the operator (the plain binop on a scalar slot, or the
   * overloaded impl call on a whole-element value-struct write), and writes
   * back — all inside each case, so every case is self-contained.
   */
  lowerFixSwitchWrite(
    stmt: AssignStmt,
    r: { local: IrLocal; start: number; n: number; idx: IrLocal; memberDelta: number; count: number; elemType: RhoType; fixDef: StructDef },
  ): void {
    this.devirtFacts.delete(r.local.index);
    const def = r.local.type.kind === "struct" ? r.local.type.def : undefined;
    if (def === undefined || r.count === 0) {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    // Two different defs, each with its own job — the split the read path
    // (`emitFixArraySwitchRead`) spells as `start + span.start + m`:
    // - the member LIST comes from the receiver binding's own def: the
    //   addressed slots are the head group's flattened members, so the slot
    //   index `r.start + span.start + r.memberDelta + m` reads that list's
    //   wasm (the receiver's members mirror the array's layout exactly).
    // - the element SPANS come from the DISPATCHED fixed array's own def,
    //   whose fields are named "0".."n-1" (`r.fixDef`, the type of the
    //   chain's indexed receiver). Looking a span up in the receiver's def
    //   answers undefined whenever the chain roots at a value-struct field
    //   (`g.rows[i]`: the receiver binding is `g`, which has no field "0"),
    //   and every case body then stayed EMPTY — the switch dispatched, the
    //   write silently dropped. A direct binding binds the array itself, so
    //   both defs were the same and the write worked.
    const members = valueStructMembers(def);
    const spanOf = (k: number) => valueStructFieldSpan(r.fixDef, String(k));
    const overloaded = stmt.op !== "=" ? this.check.compoundAssignCalls.get(stmt) : undefined;
    const rhs = stmt.op !== "=" ? this.evalToTemp(stmt.value, "rhs") : undefined;
    if (stmt.op !== "=" && rhs === undefined) return;
    const value = stmt.op === "=" ? this.evalToTemp(stmt.value, "fixVal") : undefined;
    if (stmt.op === "=" && value === undefined) return;
    const wholeCompound = overloaded !== undefined && r.count > 1;
    const cases = [];
    for (let k = 0; k < r.n; k++) {
      const span = spanOf(k);
      const body: IrInstr[] = [];
      if (span !== undefined && span.count > 0) {
        this.intoList(body, () => {
          if (wholeCompound) {
            // The whole-element compound: read the element into its own
            // group temp, call the impl, write the result's members back.
            const cur = this.newTemp(r.elemType, "fixCur");
            for (let m = 0; m < r.count; m++) {
              const member = members[r.start + span.start + r.memberDelta + m]!;
              this.emit({
                k: "groupGet",
                dst: cur.index,
                src: r.local.index,
                member: r.start + span.start + r.memberDelta + m,
                wasm: member.wasm,
                ...(r.count > 1 ? { dstMember: m } : {}),
              });
            }
            const result = this.newTemp(r.elemType, "assignOp");
            this.emit({ k: "call", dst: result.index, func: overloaded, args: [cur.index, rhs!.index] });
            for (let m = 0; m < r.count; m++) {
              const member = members[r.start + span.start + r.memberDelta + m]!;
              const piece = this.newTemp(member.type, "assignOp.member");
              this.emit({ k: "groupGet", dst: piece.index, src: result.index, member: m, wasm: member.wasm });
              this.emit({ k: "groupSet", dst: r.local.index, member: r.start + span.start + r.memberDelta + m, src: piece.index, wasm: member.wasm });
            }
            return;
          }
          for (let m = 0; m < r.count; m++) {
            const member = members[r.start + span.start + r.memberDelta + m]!;
            const slot = r.start + span.start + r.memberDelta + m;
            if (stmt.op === "=") {
              // A scalar value writes straight in; a group value extracts
              // each member into a piece first (the group read law).
              if (r.count === 1) {
                this.emit({ k: "groupSet", dst: r.local.index, member: slot, src: value!.index, wasm: member.wasm });
              } else {
                const piece = this.newTemp(member.type, "fixValPiece");
                this.emit({ k: "groupGet", dst: piece.index, src: value!.index, member: m, wasm: member.wasm });
                this.emit({ k: "groupSet", dst: r.local.index, member: slot, src: piece.index, wasm: member.wasm });
              }
              continue;
            }
            const cur = this.newTemp(member.type, "fixCur");
            this.emit({ k: "groupGet", dst: cur.index, src: r.local.index, member: slot, wasm: member.wasm });
            const irOp = irOpForCompoundAssign(stmt.op, member.type);
            if (irOp === undefined) continue;
            let rhsOperand = rhs!;
            if (stmt.op === "<<=" || stmt.op === ">>=") rhsOperand = this.convertShiftCount(rhs!, member.type);
            const result = this.newTemp(member.type, "assignOp");
            this.emit({
              k: "binop",
              dst: result.index,
              op: irOp,
              wasm: member.wasm,
              lhs: cur.index,
              rhs: rhsOperand.index,
              ...(narrowLawOf(member.type) !== undefined ? { mask: narrowLawOf(member.type)! } : {}),
              ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
              ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(member.type, stmt.span) : {}),
            });
            this.emit({ k: "groupSet", dst: r.local.index, member: slot, src: result.index, wasm: member.wasm });
          }
        });
      }
      cases.push({ body });
    }
    this.emit({ k: "switch", cond: r.idx.index, base: 0, cases, fallback: this.emitFixTrapFallback(r.idx, r.n, stmt.span.start) });
  }

  /**
   * The write through a packed-struct view (`v.f = e` / `v.f += e`): the
   * view temp's two words give the region address (owner + off, computed
   * once per write), and each of the field's PACKED members stores through
   * `storePacked` — the aligned direct form or the byte-assembly, the
   * static offset's alignment deciding. A plain scalar write evaluates the
   * value once; a whole-group field extracts the value's members member-wise
   * (the group read law) and stores each; a compound form reads the current
   * member through `loadPacked`, applies the operator (the plain binop on a
   * scalar slot, or the overloaded impl call), and stores back. No RC
   * traffic anywhere — the members are scalars, the view words are an
   * address.
   */
  lowerViewFieldWrite(
    stmt: AssignStmt,
    r: { viewTemp: IrLocal; elem: RhoType; start: number; count: number },
  ): void {
    const ownerT = this.newTemp(I32_TYPE, "viewOwner");
    this.emit({ k: "groupGet", dst: ownerT.index, src: r.viewTemp.index, member: 0, wasm: "i32" });
    const offT = this.newTemp(I32_TYPE, "viewOff");
    this.emit({ k: "groupGet", dst: offT.index, src: r.viewTemp.index, member: 1, wasm: "i32" });
    const addrT = this.newTemp(I32_TYPE, "viewAddr");
    this.emit({ k: "binop", dst: addrT.index, op: "add", wasm: "i32", lhs: ownerT.index, rhs: offT.index });
    const elemDef = (r.elem as StructType).def;
    const members = valueStructMembers(elemDef);
    const storeMember = (slot: number, m: (typeof members)[number]): void => {
      this.emit({
        k: "storePacked",
        addr: addrT.index,
        offset: m.offset,
        bytes: m.size as 1 | 2 | 4 | 8,
        wasm: m.wasm as WasmVal,
        src: slot,
      });
    };
    if (stmt.op === "=" || r.count > 1) {
      // The whole write: a scalar field stores the value once; a group
      // field extracts the value's members member-wise first.
      const value = this.evalToTemp(stmt.value, "viewVal");
      if (value === undefined) return;
      for (let i = 0; i < r.count; i++) {
        const m = members[r.start + i]!;
        if (r.count === 1) {
          storeMember(value.index, m);
        } else {
          const piece = this.newTemp(m.type, "viewValPiece");
          this.emit({ k: "groupGet", dst: piece.index, src: value.index, member: i, wasm: m.wasm as WasmVal });
          storeMember(piece.index, m);
        }
      }
      return;
    }
    // The compound form over one scalar member: read, apply, store back.
    const m = members[r.start]!;
    const cur = this.newTemp(m.type, "viewCur");
    this.emit({
      k: "loadPacked",
      dst: cur.index,
      addr: addrT.index,
      offset: m.offset,
      bytes: m.size as 1 | 2 | 4 | 8,
      wasm: m.wasm as WasmVal,
      ...(m.type.kind === "prim" && (m.type.name === "i8" || m.type.name === "i16") ? { signed: true } : {}),
    });
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    const overloaded = this.check.compoundAssignCalls.get(stmt);
    if (overloaded !== undefined) {
      const result = this.newTemp(m.type, "assignOp");
      this.emit({ k: "call", dst: result.index, func: overloaded, args: [cur.index, rhs.index] });
      storeMember(result.index, m);
      return;
    }
    const op = irOpForCompoundAssign(stmt.op, m.type);
    if (op === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") rhsOperand = this.convertShiftCount(rhs, m.type);
    const result = this.newTemp(m.type, "viewAssignOp");
    this.emit({ k: "binop", dst: result.index, op, wasm: m.wasm as WasmVal, lhs: cur.index, rhs: rhsOperand.index });
    storeMember(result.index, m);
  }

  /**
   * The runtime-indexed write over a MEMORY-BACKED receiver: one
   * `rho_fix_setg` call — the helper's compare-and-trap carries the bounds
   * law, the member stores land at `base + off + idx * stride`. The value
   * evaluates once; a compound form reads through the get helper, applies
   * the operator, and writes the result back through the set helper.
   */
  lowerFixMemWrite(
    stmt: AssignStmt,
    r: { base: IrLocal; off: number; idx: IrLocal; len: number; stride: number; members: GroupArrayMember[]; safe: boolean; type: RhoType },
  ): void {
    const off = this.emitConstI32(r.off, "fixOff");
    const len = this.emitConstI32(r.len, "fixLen");
    const stride = this.emitConstI32(r.stride, "fixStride");
    const setCall = (valueMembers: number[]): void => {
      this.emit({
        k: "call",
        func: fixArrayHelperName("set", r.members, r.safe),
        args: [r.base.index, off.index, r.idx.index, len.index, stride.index, ...valueMembers],
        span: stmt.span,
      });
    };
    const valuePieces = (value: IrLocal): number[] => {
      if (r.members.length === 1) return [value.index];
      // The value's members extract member-wise into their own temps (the
      // group read law): a group source's member m rides groupGet's member.
      const layoutMembers = r.type.kind === "struct" ? valueStructMembers(r.type.def) : [];
      const pieces: number[] = [];
      for (let m = 0; m < r.members.length; m++) {
        const piece = this.newTemp(layoutMembers[m]!.type, "fixValPiece");
        this.emit({ k: "groupGet", dst: piece.index, src: value.index, member: m, wasm: r.members[m]!.wasm });
        pieces.push(piece.index);
      }
      return pieces;
    };
    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "fixVal");
      if (value === undefined) return;
      setCall(valuePieces(value));
      return;
    }
    // Compound: read, apply, write back.
    const cur = this.newTemp(r.type, "fixCur");
    this.emit({
      k: "call",
      dst: cur.index,
      func: fixArrayHelperName("get", r.members, r.safe),
      args: [r.base.index, off.index, r.idx.index, len.index, stride.index],
      resultConv: this.f32ResultConv(r.type),
      span: stmt.span,
    });
    const overloaded = this.check.compoundAssignCalls.get(stmt);
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    if (overloaded !== undefined && r.members.length > 1) {
      const result = this.newTemp(r.type, "assignOp");
      this.emit({ k: "call", dst: result.index, func: overloaded, args: [cur.index, rhs.index] });
      setCall(valuePieces(result));
      return;
    }
    const irOp = irOpForCompoundAssign(stmt.op, r.type);
    if (irOp === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") rhsOperand = this.convertShiftCount(rhs, r.type);
    const result = this.newTemp(r.type, "assignOp");
    this.emit({
      k: "binop",
      dst: result.index,
      op: irOp,
      wasm: wasmOf(r.type) as WasmVal,
      lhs: cur.index,
      rhs: rhsOperand.index,
      ...(narrowLawOf(r.type) !== undefined ? { mask: narrowLawOf(r.type)! } : {}),
      ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
      ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(r.type, stmt.span) : {}),
    });
    setCall([result.index]);
  }

  /**
   * The member place of a group-typed chain whose head is a group BINDING:
   * `g.cells`, `g.inner.cells`, `pairs[1]` — each names a run of the head
   * binding's own wasm locals, at the flattened member start every field
   * and constant index step accumulates. A heap step (a heap struct's field
   * read) breaks the walk — that chain belongs to `resolveGroupMemoryPlace`.
   */
  resolveGroupBindingPlace(expr: Expr): { local: IrLocal; start: number } | undefined {
    if (expr.kind === "IdentExpr") {
      const entry = this.lookupEntry(expr.name);
      if (entry === undefined || "cell" in entry || "capture" in entry) return undefined;
      return { local: entry, start: 0 };
    }
    if (expr.kind === "IndexExpr") {
      // A constant index into a fixed array: the element IS a run of the
      // same binding's members, `span(index)` further in.
      const objType = this.typeOf(expr.object);
      if (!isFixArray(objType) || expr.indices.length !== 1) return undefined;
      const indexExpr = expr.indices[0]!;
      const literal = indexExpr.kind === "IntLitExpr" ? Number(indexExpr.value) : undefined;
      if (literal === undefined || literal < 0 || literal >= objType.def.fixArray!.n) {
        return undefined;
      }
      const inner = this.resolveGroupBindingPlace(expr.object);
      if (inner === undefined) return undefined;
      const span = valueStructFieldSpan(objType.def, String(literal));
      if (span === undefined) return undefined;
      return { local: inner.local, start: inner.start + span.start };
    }
    if (expr.kind !== "FieldExpr") return undefined;
    const objType = this.typeOf(expr.object);
    if (!isValueStruct(objType)) return undefined;
    const inner = this.resolveGroupBindingPlace(expr.object);
    if (inner === undefined) return undefined;
    const span = valueStructFieldSpan(objType.def, expr.field);
    if (span === undefined) return undefined;
    return { local: inner.local, start: inner.start + span.start };
  }

  /**
   * The memory place of a group-typed field chain: evaluate the chain's
   * HEAP BASE pointer once (the outermost object) and return it with the
   * byte offset the whole chain accumulates. `line.a.b.x` over group fields
   * a and b yields (linePtr, a.offset + memberOffset(b in a) +
   * memberOffset(x in b) - memberOffset(x's own start))... in practice the
   * caller adds the final field's member offset itself; this walk returns
   * the base of the FIELD the target names (`line.a`'s first member), so
   * every step through a nested group adds its member-relative offset.
   */
  resolveGroupMemoryPlace(expr: Expr, writeHazard = false): { base: IrLocal; byteOffset: number } | undefined {
    if (expr.kind === "IndexExpr") {
      // A constant index into a fixed-array field of a heap object: the
      // element's members sit `span(index)` members into the same bytes the
      // walk is already addressing.
      const objType = this.typeOf(expr.object);
      if (!isFixArray(objType) || expr.indices.length !== 1) return undefined;
      const indexExpr = expr.indices[0]!;
      const literal = indexExpr.kind === "IntLitExpr" ? Number(indexExpr.value) : undefined;
      if (literal === undefined || literal < 0 || literal >= objType.def.fixArray!.n) {
        return undefined;
      }
      const inner = this.resolveGroupMemoryPlace(expr.object);
      if (inner === undefined) return undefined;
      const span = valueStructFieldSpan(objType.def, String(literal));
      if (span === undefined) return undefined;
      return { base: inner.base, byteOffset: inner.byteOffset + valueStructMembers(objType.def)[span.start]!.offset };
    }
    if (expr.kind !== "FieldExpr") return undefined;
    const objType = this.typeOf(expr.object);
    if (objType.kind !== "struct") return undefined;
    const field = fieldAt(objType.def, expr.field);
    if (field === undefined) return undefined;
    if (isValueStruct(objType)) {
      // Another group step: recurse; this field's first member sits at the
      // accumulated offset plus the field's own member offset (0 for the
      // first field, aligned offsets deeper in).
      const inner = this.resolveGroupMemoryPlace(expr.object);
      if (inner === undefined) return undefined;
      return { base: inner.base, byteOffset: inner.byteOffset + this.groupMemberByteOffset(objType.def, field.name) };
    }
    // The heap base: evaluate once. When the chain below carries a heap-Array
    // index step the base is the borrowed indexed place (`items[0].p.x = v`:
    // the element pointer read with zero RC operations, the group members
    // written at their absolute offsets); otherwise the ordinary owned field
    // read (a heap struct field read dups its reference, so the temp owns
    // its reference and the RC pass releases it at frame end). The write
    // hazard takes the owned read — the borrowed base would dangle if the
    // value's window freed the chain.
    const borrowed = writeHazard ? undefined : this.resolveBorrowedIndexedFieldObject(expr.object);
    if (borrowed !== undefined) return { base: borrowed, byteOffset: field.offset };
    const baseTemp = this.newTemp(objType, "place");
    this.evalExpr(expr.object, baseTemp);
    return { base: baseTemp, byteOffset: field.offset };
  }

  /** Byte offset of a field's FIRST member within its value struct's group. */
  groupMemberByteOffset(def: StructDef, fieldName: string): number {
    const span = valueStructFieldSpan(def, fieldName);
    if (span === undefined || span.count === 0) return 0;
    const mem = valueStructMembers(def);
    return mem[span.start]!.offset;
  }

  /**
   * The boxed enum's whole-variant replace — `self = E.V(payloads...)` as a
   * mut enum method's body write: the borrowed receiver's heap slot is
   * rewritten IN PLACE, through five steps.
   *
   * 1. The new variant's payload expressions evaluate FIRST, into temps —
   *    a payload may read the old variant (`self = Node(self.v + 1)`), and
   *    the temps hold their own references across the release.
   * 2. The old variant's heap payloads release: the receiver's variant tag
   *    read (`enumTag` — the runtime-dispatched shape, the same read a
   *    match arm takes) feeds one `if` per heap-carrying variant, each
   *    dropping that variant's heap slots (`dropField` — the load-and-
   *    `rho_drop` pair the disposal walk's own enum branch expands).
   * 3. The new payload words store through the receiver at the variant's
   *    slot offsets (`storeField` — each payload temp's reference moves in,
   *    the RC pass consuming the temp's slot).
   * 4. The packed tag word stores (`typeId | variant << 16`, the same word
   *    `allocEnum` writes).
   *
   * The receiver itself is never consumed and never released — its slot is
   * the caller's — and the count the header carries stays exactly where it
   * was: the replace swaps CONTENTS, aliases keep seeing the same object
   * under its new variant. The RC balance is the temps' law: consumed by
   * the stores, never dropped; the verifier's per-offset field law does not
   * track a base with no struct def (see the verifier's storeField case).
   */
  lowerEnumSelfReplace(stmt: AssignStmt, selfLocal: IrLocal): void {
    const ctor = stmt.value.kind === "CallExpr" ? this.check.enumCtors.get(stmt.value) : undefined;
    if (ctor === undefined) {
      // Checker-refused shape (error recovery): evaluate for completeness.
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const variant = ctor.def.variants[ctor.variantIndex]!;

    // 1. The payloads evaluate first.
    const temps: (IrLocal | undefined)[] = [];
    for (let i = 0; i < variant.slots.length; i++) {
      const slot = variant.slots[i]!;
      const arg = stmt.value.kind === "CallExpr" ? stmt.value.args[i] : undefined;
      const payloadType = ctor.payloadTypes[i] ?? slot.type;
      if (arg === undefined || wasmOf(payloadType) === "none") {
        if (arg !== undefined) this.evalExpr(arg, undefined);
        temps.push(undefined);
        continue;
      }
      temps.push(this.evalToTemp(arg, `replace${i}`));
    }
    for (let i = variant.slots.length; i < (stmt.value.kind === "CallExpr" ? stmt.value.args.length : 0); i++) {
      const arg = stmt.value.kind === "CallExpr" ? stmt.value.args[i] : undefined;
      if (arg !== undefined) this.evalExpr(arg, undefined);
    }

    // 2. The old variant's heap payloads release, dispatched on the tag.
    // A slot EMBEDDING a guarded inline enum's group releases the same way
    // under the embedded enum's own tag (`dropFieldGuarded` — the disposal
    // walk's per-variant guarded arm at an overwrite site): the embedded
    // words are non-heap slots the plain dropField never names.
    const heapCarrying = ctor.def.variants
      .map((v, idx) => ({ v, idx }))
      .filter(
        (item) =>
          item.v.slots.some((s) => s.heap) ||
          item.v.slots.some((s) => !s.heap && s.type.kind === "enum" && s.type.def.inline === true && isGuardedInlineEnum(s.type)),
      );
    if (heapCarrying.length > 0) {
      const tag = this.newTemp(this.check.ctx.i32, "replaceTag");
      this.emit({ k: "enumTag", dst: tag.index, local: selfLocal.index });
      for (const { v, idx } of heapCarrying) {
        const constT = this.emitConstI32(idx, "replaceCmp");
        const cond = this.newTemp(this.check.ctx.i32, "replaceCond");
        this.emit({
          k: "binop",
          dst: cond.index,
          op: "eq",
          wasm: "i32",
          lhs: tag.index,
          rhs: constT.index,
        });
        const then: IrInstr[] = [];
        for (const slot of v.slots) {
          if (slot.heap) {
            then.push({ k: "dropField", local: selfLocal.index, offset: slot.offset, ...(slot.weak ? { weak: true } : {}) });
          } else if (slot.type.kind === "enum" && slot.type.def.inline === true && isGuardedInlineEnum(slot.type)) {
            then.push({ k: "dropFieldGuarded", local: selfLocal.index, offset: slot.offset });
          }
        }
        this.emit({ k: "if", cond: cond.index, then, else: [] });
      }
    }

    // 3. The new payload words store through the receiver.
    for (let i = 0; i < variant.slots.length; i++) {
      const slot = variant.slots[i]!;
      const temp = temps[i];
      if (temp === undefined || wasmOf(slot.type) === "none") continue;
      this.emit({
        k: "storeField",
        local: selfLocal.index,
        offset: slot.offset,
        src: temp.index,
        wasm: wasmOf(slot.type) as WasmVal,
      });
    }

    // 4. The packed tag word.
    const packed = this.emitConstI32(ctor.def.typeId | (ctor.variantIndex << 16), "replaceTagWord");
    this.emit({
      k: "storeField",
      local: selfLocal.index,
      offset: TYPE_TAG_OFFSET,
      src: packed.index,
      wasm: "i32",
    });
  }

  lowerAssign(stmt: AssignStmt): void {
    // A boxed enum's whole-variant replace (`self = E.V(...)` inside a mut
    // enum method): `self` is the borrowed receiver — the BORROWED marking
    // (the callee's own pointer parameter) identifies it, and the checker
    // admitted exactly the constructor spellings. The write goes through
    // the pointer in place; a plain storeLocal would overwrite the
    // caller's binding slot instead.
    if (stmt.target.kind === "VarTarget" && stmt.target.name === "self" && stmt.op === "=") {
      const entry = this.lookupEntry("self");
      if (entry !== undefined && !("cell" in entry) && !("capture" in entry) && (entry as IrLocal).borrowedRecv === true) {
        this.lowerEnumSelfReplace(stmt, entry as IrLocal);
        return;
      }
    }
    if (stmt.target.kind === "IndexTarget") {
      // A fixed-array element write is a member write in place: resolveTarget
      // resolves it to the group place (the binding's own members, or the
      // containing object's inline words), and the shared group/field write
      // path below handles plain, compound and whole-group forms. Every
      // other index write (heap Array, Bytes) takes the runtime-call route.
      if (!isFixArray(this.typeOf(stmt.target.object))) {
        this.lowerIndexAssign(stmt, stmt.target);
        return;
      }
    }
    // An extern class setter: the write lowers to the setter
    // door — the value evaluates first (the door's second argument), the
    // receiver borrows, and no place is written at all. Only the plain `=`
    // resolves here (a compound form was refused at checking).
    const setterMangled = this.check.handlePropWrites.get(stmt);
    if (setterMangled !== undefined && stmt.op === "=" && stmt.target.kind === "FieldTarget") {
      const sig = this.check.functions.get(setterMangled);
      if (sig !== undefined) {
        const valueTemp = this.newTemp(sig.params[1]!.type, "setVal");
        this.evalExpr(stmt.value, valueTemp);
        const recvArg = this.evalBorrowedReceiver(stmt.target.object);
        if (recvArg !== undefined) {
          this.emit({ k: "call", func: sig.name, args: [recvArg, valueTemp.index], borrowArgs: true, span: stmt.span });
        }
        return;
      }
    }
    // The write hazard (the borrowed-place window law): a field-write place
    // resolved through a borrowed read keeps that read only while nothing
    // can free the chain — the value's evaluation is the window here, so a
    // value that may run code against a capturable or named root takes the
    // owned place instead. (The plain/compound INDEX writes took their owned
    // receiver at lowerIndexAssign already; the fixed-array shapes resolve
    // to bindings and inline words, which no window can free.)
    const writeHazard =
      stmt.target.kind === "FieldTarget"
        ? this.placeWindowMayFree(stmt.target.object, [stmt.value])
        : false;
    const resolved = this.resolveTarget(stmt.target, writeHazard);
    if (resolved === undefined) {
      // Invalid target (compile already failed); evaluate for completeness.
      this.evalExpr(stmt.value, undefined);
      return;
    }

    if (resolved.kind === "cell") {
      this.lowerCellAssign(stmt, resolved.slot);
      return;
    }
    if (resolved.kind === "capturedCell") {
      this.lowerCapturedCellAssign(stmt, resolved.slot);
      return;
    }

    if (resolved.kind === "fixSwitchWrite") {
      this.lowerFixSwitchWrite(stmt, resolved);
      return;
    }
    if (resolved.kind === "fixMemWrite") {
      this.lowerFixMemWrite(stmt, resolved);
      return;
    }
    if (resolved.kind === "viewField") {
      this.lowerViewFieldWrite(stmt, resolved);
      return;
    }
    if (resolved.kind === "elemBoxed") {
      this.lowerElemBoxedFieldWrite(stmt, resolved);
      return;
    }

    if (resolved.kind === "local") {
      const local = resolved.local;
      // Reassignment destroys any devirtualization proof for this variable:
      // the value is whatever the right-hand side evaluates to.
      this.devirtFacts.delete(local.index);
      if (local.wasm === "none") {
        this.evalExpr(stmt.value, undefined);
        return;
      }
      if (stmt.op === "=") {
        const temp = this.evalToTemp(stmt.value, `assign.${local.name ?? local.index}`);
        if (temp !== undefined) {
          this.emit({ k: "storeLocal", dst: local.index, src: temp.index, wasm: local.wasm });
        }
        return;
      }
      // Appending to a string hands the variable's own reference to the helper
      // so that it can extend the string in place; the result is stored back.
      if (isStringType(local.type) && stmt.op === "+=") {
        // A single-scalar interpolation appends without the intermediate
        // one-value string: the helper formats the scalar into the
        // accumulator's buffer directly (same consuming law as concat).
        const scalar = this.scalarAppendTarget(stmt.value);
        if (scalar !== undefined) {
          const arg = this.evalToTemp(scalar.expr, "append");
          if (arg !== undefined) {
            const joined = this.newTemp(local.type, "appended");
            this.emit({ k: "call", dst: joined.index, func: scalar.func, args: [local.index, arg.index] });
            this.emit({ k: "storeLocal", dst: local.index, src: joined.index, wasm: local.wasm });
          }
          return;
        }
        const rhs = this.evalToTemp(stmt.value, "append");
        if (rhs !== undefined) {
          const joined = this.newTemp(local.type, "appended");
          this.emit({ k: "call", dst: joined.index, func: "rho_str_concat", args: [local.index, rhs.index] });
          this.emit({ k: "storeLocal", dst: local.index, src: joined.index, wasm: local.wasm });
        }
        return;
      }
      // Overloaded compound assignment on a user struct/enum — or on the
      // raw V128, whose impls are the operator surface (the record's
      // widening): `x op= y` calls the impl method and stores the result
      // back. Passing the variable's own reference as `self` moves its
      // current value into the call (the impl method takes self by value,
      // so the old value drops exactly as in `x = x op y`) and the store
      // binds the new one. A v128 local stores back like any pure value.
      if (local.type.kind === "struct" || local.type.kind === "enum" || isV128(local.type)) {
        const method = this.check.compoundAssignCalls.get(stmt);
        const rhs = this.evalToTemp(stmt.value, "rhs");
        if (method !== undefined && rhs !== undefined) {
          const result = this.newTemp(local.type, "assignOp");
          this.emit({ k: "call", dst: result.index, func: method, args: [local.index, rhs.index] });
          this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: local.wasm });
        }
        return;
      }
      // Compound assignment: x op= e
      const irOp = irOpForCompoundAssign(stmt.op, local.type);
      if (irOp === undefined) return;
      const cur = this.readLocal(local, ".cur");
      // x /= const and x %= const take the same reduction as the binary form.
      if (cur !== undefined && (irOp === "div" || irOp === "rem")) {
        const d = this.strengthDivRem ? this.constDivisorValue(stmt.value, local.type) : undefined;
        if (d !== undefined) {
          const result = this.emitDivRemByConst(cur, d, irOp === "rem", local.type);
          this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: local.wasm });
          return;
        }
      }
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (cur !== undefined && rhs !== undefined) {
        let rhsOperand = rhs;
        if (stmt.op === "<<=" || stmt.op === ">>=") {
          rhsOperand = this.convertShiftCount(rhs, local.type);
        }
        const result = this.newTemp(local.type, "assignOp");
        this.emit({
          k: "binop",
          dst: result.index,
          op: irOp,
          wasm: local.wasm,
          lhs: cur.index,
          rhs: rhsOperand.index,
          // Byte masking law: a compound assignment on a byte target masks.
          ...(narrowLawOf(local.type) !== undefined ? { mask: narrowLawOf(local.type)! } : {}),
          // A plain division keeps its site's span (trap record kind 3).
          ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
          // Debug builds stamp += -= *= on i32/i64 bindings with the
          // overflow-check marker (kind 9), same as the binary form.
          ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(local.type, stmt.span) : {}),
        });
        this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: local.wasm });
      }
      return;
    }

    // Assignment into a value-struct BINDING's member(s): `p.x = v` writes
    // the binding's own wasm local (groupSet); `p.a = q` copies q's members
    // into the binding's member slots — no memory, no RC traffic, and the
    // other members keep their values.
    if (resolved.kind === "groupMember") {
      const { local, start, count } = resolved;
      this.devirtFacts.delete(local.index);
      if (count === 0) {
        this.evalExpr(stmt.value, undefined);
        return;
      }
      const def = local.type.kind === "struct" ? local.type.def : undefined;
      if (def === undefined) return;
      const members = valueStructMembers(def);
      const overloaded = stmt.op !== "=" ? this.check.compoundAssignCalls.get(stmt) : undefined;
      if (overloaded !== undefined && count > 1) {
        // Overloaded compound on a whole group field: read the members into
        // a group temp, call, write back member-wise.
        const curType = local.type;
        const cur = this.newTemp(curType, "curMember");
        const fieldMembers = valueStructMembers(curType.kind === "struct" ? curType.def : def);
        for (let i = 0; i < count; i++) {
          const m = members[start + i]!;
          this.emit({ k: "groupGet", dst: cur.index, src: local.index, member: start + i, wasm: m.wasm, ...(count > 1 ? { dstMember: i } : {}) });
        }
        const rhs = this.evalToTemp(stmt.value, "rhs");
        if (rhs !== undefined) {
          const result = this.newTemp(curType, "assignOp");
          this.emit({ k: "call", dst: result.index, func: overloaded, args: [cur.index, rhs.index] });
          for (let i = 0; i < count; i++) {
            const m = fieldMembers[i]!;
            const piece = this.newTemp(m.type, "assignOp.member");
            this.emit({ k: "groupGet", dst: piece.index, src: result.index, member: i, wasm: m.wasm });
            this.emit({ k: "groupSet", dst: local.index, member: start + i, src: piece.index, wasm: m.wasm });
          }
        }
        return;
      }
      if (stmt.op !== "=" && count === 1) {
        const m = members[start]!;
        const irOp = irOpForCompoundAssign(stmt.op, m.type);
        if (irOp !== undefined) {
          const cur = this.newTemp(m.type, "curMember");
          this.emit({ k: "groupGet", dst: cur.index, src: local.index, member: start, wasm: m.wasm });
          const rhs = this.evalToTemp(stmt.value, "rhs");
          if (rhs !== undefined) {
            let rhsOperand = rhs;
            if (stmt.op === "<<=" || stmt.op === ">>=") rhsOperand = this.convertShiftCount(rhs, m.type);
            const result = this.newTemp(m.type, "assignOp");
            this.emit({
              k: "binop",
              dst: result.index,
              op: irOp,
              wasm: m.wasm,
              lhs: cur.index,
              rhs: rhsOperand.index,
              ...(narrowLawOf(m.type) !== undefined ? { mask: narrowLawOf(m.type)! } : {}),
              ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
              ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(m.type, stmt.span) : {}),
            });
            this.emit({ k: "groupSet", dst: local.index, member: start, src: result.index, wasm: m.wasm });
          }
        }
        return;
      }
      // Plain `=`: a scalar member takes its temp straight in; a whole
      // group field copies member by member.
      if (count === 1) {
        const m = members[start]!;
        const temp = this.evalToTemp(stmt.value, `assign.${local.name ?? local.index}`);
        if (temp !== undefined) {
          this.emit({ k: "groupSet", dst: local.index, member: start, src: temp.index, wasm: m.wasm });
        }
        return;
      }
      const srcTemp = this.evalToTemp(stmt.value, `assign.${local.name ?? local.index}`);
      if (srcTemp === undefined) return;
      for (let i = 0; i < count; i++) {
        const m = members[start + i]!;
        const piece = this.newTemp(m.type, "copy.member");
        this.emit({ k: "groupGet", dst: piece.index, src: srcTemp.index, member: i, wasm: m.wasm });
        this.emit({ k: "groupSet", dst: local.index, member: start + i, src: piece.index, wasm: m.wasm });
      }
      return;
    }

    // Field assignment
    this.lowerFieldWriteBody(stmt, resolved.objTemp, resolved.field);
  }

  /**
   * The field-place write body (`x.f = v` and every compound spelling): the
   * plain store, the overloaded compound's read-call-store, and the scalar
   * compound arithmetic — all riding `storeField`/`loadField` on the
   * struct-def'd base slot, whose heap-field overwrite law rc-insert keeps
   * (the dropField + move). The unboxed-element round-trip arm calls this
   * with the boxed twin as the base slot.
   */
  lowerFieldWriteBody(stmt: AssignStmt, objTemp: IrLocal, field: FieldLayout): void {
    if (field.size === 0) return;
    const fieldWasm = wasmOf(field.type) as WasmVal;

    if (stmt.op === "=") {
      const temp = this.evalToTemp(stmt.value, "fieldVal");
      if (temp !== undefined) {
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: temp.index });
      }
      return;
    }

    // Overloaded compound field assignment on a user struct/enum: read the
    // field as a fresh reference, call the impl method with it as `self`, and
    // store the result back (the RC pass drops the field's old value on the
    // overwrite — the same law as `x.f = x.f op y`).
    if (field.type.kind === "struct" || field.type.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const cur = this.newTemp(field.type, "curField");
      this.emit({
        k: "loadField",
        dst: cur.index,
        local: objTemp.index,
        offset: field.offset,
        wasm: fieldWasm,
        heap: field.heap,
      });
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(field.type, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
      }
      return;
    }

    // Compound field assignment
    const irOp = irOpForCompoundAssign(stmt.op, field.type);
    if (irOp === undefined) return;
    const cur = this.newTemp(field.type, "curField");
    this.emit({
      k: "loadField",
      dst: cur.index,
      local: objTemp.index,
      offset: field.offset,
      wasm: fieldWasm,
      heap: field.heap,
    });
    // f /= const and f %= const take the same reduction as the binary form.
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, field.type);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", field.type);
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
        return;
      }
    }
    // A single-scalar interpolation appends without the intermediate
    // one-value string: the helper formats the scalar into the field's buffer
    // directly (the fresh field reference is consumed exactly like concat's).
    const fieldScalar =
      stmt.op === "+=" && isStringType(field.type) ? this.scalarAppendTarget(stmt.value) : undefined;
    if (fieldScalar !== undefined) {
      const arg = this.evalToTemp(fieldScalar.expr, "rhs");
      if (arg !== undefined) {
        const result = this.newTemp(field.type, "assignOp");
        this.emit({ k: "call", dst: result.index, func: fieldScalar.func, args: [cur.index, arg.index] });
        this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
      }
      return;
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, field.type);
    }
    const result = this.newTemp(field.type, "assignOp");
    if (isStringType(field.type) && stmt.op === "+=") {
      // The old field value was read as a new reference, so the helper builds
      // a new string; storing it drops the one the field held.
      this.emit({ k: "call", dst: result.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
    } else {
      this.emit({
        k: "binop",
        dst: result.index,
        op: irOp,
        wasm: fieldWasm,
        lhs: cur.index,
        rhs: rhsOperand.index,
        // Byte masking law: a compound assignment on a byte field masks.
        ...(narrowLawOf(field.type) !== undefined ? { mask: narrowLawOf(field.type)! } : {}),
        // A plain division keeps its site's span (trap record kind 3).
        ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
        // Debug builds stamp += -= *= on i32/i64 fields with the
        // overflow-check marker (kind 9), same as the binary form.
        ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(field.type, stmt.span) : {}),
      });
    }
    this.emit({ k: "storeField", local: objTemp.index, offset: field.offset, wasm: fieldWasm, src: result.index });
  }

  /**
   * Assignment to a boxed variable from the enclosing function: the value is
   * written straight into the variable's cell (whose pointer the variable's
   * own local holds). The RC pass drops the old heap value before the
   * overwrite and the new value's ownership moves into the cell.
   */
  lowerCellAssign(stmt: AssignStmt, slot: CellSlot): void {
    this.emitCellStore(slot.local, slot.valueType, slot.cellDef, stmt, String(slot.local));
  }

  /**
   * Assignment to a boxed capture from inside a closure body: take a fresh
   * reference to the shared cell out of the env, then store through it. The
   * cell temp is released at frame end; the cell itself lives until the last
   * env (or the enclosing function) drops its reference.
   */
  lowerCapturedCellAssign(stmt: AssignStmt, slot: CaptureSlot): void {
    const cell = this.newTemp(slot.type, "capCell");
    this.emitCaptureRead(cell, slot);
    const label = stmt.target.kind === "VarTarget" ? stmt.target.name : "cap";
    this.emitCellStore(cell.index, slot.valueType!, slot.cellDef!, stmt, label);
  }

  /** Store `stmt.value` (or its compound-assignment result) into a cell's field. */
  emitCellStore(
    holderIndex: number,
    valueType: RhoType,
    cellDef: StructDef,
    stmt: AssignStmt,
    label: string,
  ): void {
    const wasm = wasmOf(valueType);
    if (wasm === "none") {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const fieldWasm = wasm as WasmVal;
    const offset = cellDef.fields[0]!.offset;

    if (stmt.op === "=") {
      const temp = this.evalToTemp(stmt.value, `assign.${label}`);
      if (temp !== undefined) {
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: temp.index });
      }
      return;
    }

    // Appending through a cell: the current value is read as a fresh
    // reference, so the helper builds a new string; storing it drops the one
    // the cell held (inserted by the RC pass via dropField). A single-scalar
    // interpolation appends through the scalar-append helpers directly —
    // no intermediate one-value string.
    if (isStringType(valueType) && stmt.op === "+=") {
      const cur = this.newTemp(valueType, "curCell");
      this.emit({ k: "loadField", dst: cur.index, local: holderIndex, offset, wasm: fieldWasm, heap: true });
      const scalar = this.scalarAppendTarget(stmt.value);
      if (scalar !== undefined) {
        const arg = this.evalToTemp(scalar.expr, "append");
        if (arg !== undefined) {
          const joined = this.newTemp(valueType, "appended");
          this.emit({ k: "call", dst: joined.index, func: scalar.func, args: [cur.index, arg.index] });
          this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: joined.index });
        }
        return;
      }
      const rhs = this.evalToTemp(stmt.value, "append");
      if (rhs !== undefined) {
        const joined = this.newTemp(valueType, "appended");
        this.emit({ k: "call", dst: joined.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: joined.index });
      }
      return;
    }

    // Overloaded compound assignment through a cell on a user struct/enum:
    // read the cell's value as a fresh reference, call the impl method with
    // it as `self`, and store the result back (the RC pass drops the cell's
    // old value on the overwrite, mirroring `x = x op y` for boxed places).
    if (valueType.kind === "struct" || valueType.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const cur = this.newTemp(valueType, "curCell");
      this.emit({
        k: "loadField",
        dst: cur.index,
        local: holderIndex,
        offset,
        wasm: fieldWasm,
        heap: isHeap(valueType),
      });
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(valueType, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: result.index });
      }
      return;
    }

    // Compound assignment through the cell.
    const irOp = irOpForCompoundAssign(stmt.op, valueType);
    if (irOp === undefined) return;
    const cur = this.newTemp(valueType, "curCell");
    this.emit({
      k: "loadField",
      dst: cur.index,
      local: holderIndex,
      offset,
      wasm: fieldWasm,
      heap: isHeap(valueType),
    });
    // x /= const and x %= const on a captured variable take the same
    // reduction as the binary form.
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, valueType);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", valueType);
        this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: result.index });
        return;
      }
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, valueType);
    }
    const result = this.newTemp(valueType, "assignOp");
    this.emit({
      k: "binop",
      dst: result.index,
      op: irOp,
      wasm: fieldWasm,
      lhs: cur.index,
      rhs: rhsOperand.index,
      // Byte masking law: a compound assignment on a byte target masks.
      ...(narrowLawOf(valueType) !== undefined ? { mask: narrowLawOf(valueType)! } : {}),
      // A plain division keeps its site's span (trap record kind 3).
      ...((stmt.op === "/=" || stmt.op === "%=") ? { span: stmt.span } : {}),
      // Debug builds stamp += -= *= on captured i32/i64 cells with the
      // overflow-check marker (kind 9), same as the binary form.
      ...(stmt.op === "+=" || stmt.op === "-=" || stmt.op === "*=" ? this.debugArithSpan(valueType, stmt.span) : {}),
    });
    this.emit({ k: "storeField", local: holderIndex, offset, wasm: fieldWasm, src: result.index });
  }

  lowerWhile(stmt: WhileStmt): void {
    if (stmt.letPattern !== undefined) {
      this.lowerWhileLet(stmt);
      return;
    }
    // The loop body runs many times, and its condition is re-evaluated after
    // every iteration: any assignment inside the body is loop-carried, so
    // devirtualization facts die before the condition is lowered (a use in the
    // condition must stay indirect when a later iteration may see a new value).
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder (lower/fieldbind.ts): paths the condition and
    // body index through bind once into the preheader (the instructions this
    // method emits before the `while` below), and every qualifying access in
    // the loop lowers against the binding. The scan refuses every path the
    // loop could move; refused paths keep the ordinary owned lowering.
    this.bindLoopFieldPaths([stmt.cond], stmt.body);
    const condTemp = this.newTemp(BOOL_TYPE, "cond");

    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.evalExpr(stmt.cond, condTemp);
    });

    const ctx: LoopCtx = { kind: "while", node: stmt };
    // One scan drives the whole labeled-jump machinery: the flags this loop's
    // own label needs, the escapes its body leaves set, and its body-end
    // propagation checks.
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);

    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.emitLoopJumpExits(stmt, ctx, jumpSites);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `loop { BODY }` — the divergence loop. The shape is exactly the plain
   * `while` one with a constant-true condition (the `while let` desugar's
   * condition emission), so no new IR, runtime or RC shape exists: labels,
   * `break`/`continue`, the escape-flag machinery and the RC loop frames all
   * resolve through the ordinary paths. A checker-proven diverging loop (no
   * `break` anywhere in the body) lowers identically — the unreachable code
   * after it is the block walker's business, not this one's.
   */
  /**
   * `loop { BODY }` as an expression — the divergence loop with its value
   * law. The shape is exactly the plain `while` one with a constant-true
   * condition (the `while let` desugar's condition emission), so no new IR,
   * runtime or RC shape exists: labels, `break`/`continue`, the escape-flag
   * machinery and the RC loop frames all resolve through the ordinary paths.
   * The VALUE rides the loop-result local: declared BEFORE the loop (its RC
   * home sits outside the loop frame, so a break's frame drops keep it — the
   * same discipline the inliner's carrier local follows), zeroed to the
   * slot's own type (the value is never observed on the paths that reach the
   * zero), written by every `break EXPR;` targeting this loop, read by the
   * enclosing position after the loop. A loop with no break value skips the
   * local entirely.
   */
  lowerLoopExpr(expr: LoopExpr, dst: IrLocal | undefined): void {
    const record = this.check.loopValueTypes.get(expr);
    const valueType = record?.valued === true ? record.joinType : undefined;
    let resultLocal: IrLocal | undefined;
    if (dst !== undefined) {
      resultLocal = dst;
    } else if (valueType !== undefined && wasmOf(valueType) !== "none") {
      // Discarded position (a statement `loop` with break values): the
      // throwaway local owns each break's value so the RC pass releases it —
      // the value moves, nothing leaks.
      resultLocal = this.newTemp(valueType, "loopVal");
    }
    if (resultLocal !== undefined) {
      this.emit({ k: "declareLocal", local: resultLocal.index });
      // Zero of the destination slot's own type before the loop: the slot is
      // initialized for the never-observed paths (a diverging loop's dead
      // reads, the RC state after the while), and a break's store overwrites
      // it (the zero's drop rides the store, the same law an if-branch's
      // zeroed else arm follows). A group carrier takes the zero member by
      // member (`emitDeadZero`) — the placeholder `wasm` never names a group
      // slot's declared width.
      this.emitDeadZero(resultLocal, "loop.zero");
    }

    const condTemp = this.newTemp(BOOL_TYPE, "cond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.emit({ k: "const", dst: condTemp.index, wasm: "i32", value: 1 });
    });

    const ctx: LoopCtx = { kind: "while", node: expr, resultLocal };
    // One scan drives the whole labeled-jump machinery: the flags this loop's
    // own label needs, the escapes its body leaves set, and its body-end
    // propagation checks.
    const jumpSites = this.scanLabeledJumps(expr.body.stmts, expr.body.tail, expr).sites;
    this.registerLabelFlags(expr, jumpSites);

    const bodyInstrs: IrInstr[] = [];
    this.bindLoopFieldPaths([], expr.body);
    this.intoList(bodyInstrs, () => {
      this.loopStack.push(ctx);
      this.lowerStmtBlock(expr.body);
      this.loopStack.pop();
      this.emitLoopJumpExits(expr, ctx, jumpSites);
    });

    this.unregisterLabelFlags(expr);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `while let PATTERN = EXPR { ... }`: the ordinary `while` shape whose
   * condition is constant true and whose body re-runs the match dispatch
   * every iteration — evaluate EXPR fresh, run the body with the pattern's
   * bindings on a match, and leave the loop through a `brk` on a non-match.
   * The dispatch reuses the match machinery's test tree (the same
   * `patternInfo` entries the checker resolved), so the sugar adds no new
   * wasm shape; labels and `break`/`continue` resolve exactly as in a plain
   * `while`, because this IS one at the IR level.
   */
  lowerWhileLet(stmt: WhileStmt): void {
    const pattern = stmt.letPattern!;
    // The body runs many times and the matched expression is re-evaluated at
    // the top of every iteration: any assignment inside the body is
    // loop-carried (the same law lowerWhile applies).
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: same hook as the plain while — the matched
    // expression and the body are the loop's repeated evaluation.
    this.bindLoopFieldPaths([stmt.cond], stmt.body);
    const condTemp = this.newTemp(BOOL_TYPE, "cond");

    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.emit({ k: "const", dst: condTemp.index, wasm: "i32", value: 1 });
    });

    const ctx: LoopCtx = { kind: "while", node: stmt };
    // One scan drives the whole labeled-jump machinery: the flags this loop's
    // own label needs, the escapes its body leaves set, and its body-end
    // propagation checks.
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);

    // The per-iteration dispatch: the scrutinee re-evaluates into the same
    // match local every pass (the RC pass drops the previous pass's value
    // where the re-initialization lands), the test tree runs the body on a
    // full match, and a rejection clears the arm flag.
    const scrutType = this.typeOf(stmt.cond);
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const scrutTemp = this.evalToTemp(stmt.cond, "whileLetScrut");
      if (scrutTemp === undefined) {
        // Ill-typed expression (compile already failed): an empty body keeps
        // the wasm valid — the loop would spin forever, but it is dead code.
        return;
      }
      const matchLocal = this.newTemp(scrutType, "matchTmp");
      this.emit({ k: "declareLocal", local: matchLocal.index, init: scrutTemp.index });

      const ok = this.newTemp(BOOL_TYPE, "armOk");
      const okTrue = this.newTemp(BOOL_TYPE, "armOkYes");
      const okFalse = this.newTemp(BOOL_TYPE, "armOkNo");
      this.emit({ k: "const", dst: okTrue.index, wasm: "i32", value: 1 });
      this.emit({ k: "declareLocal", local: ok.index, init: okTrue.index });
      this.emit({ k: "const", dst: okFalse.index, wasm: "i32", value: 0 });
      const clearOk = (): void => {
        this.emit({ k: "storeLocal", dst: ok.index, src: okFalse.index, wasm: "i32" });
      };

      const info = this.check.patternInfo.get(pattern);
      const runBody = (): void => {
        this.loopStack.push(ctx);
        this.lowerStmtBlock(stmt.body);
        this.loopStack.pop();
        this.emitLoopJumpExits(stmt, ctx, jumpSites);
      };
      this.pushScope();
      if (info === undefined || info.kind === "wildcard") {
        // A pattern the checker failed to resolve: run the body every pass.
        runBody();
      } else {
        this.emitPatternTests(info, { local: matchLocal, type: scrutType }, runBody, clearOk);
      }
      this.popScope();

      // A completed body falls through to the loop's end (the next
      // iteration's dispatch); a rejected pattern exits the loop.
      this.emit({ k: "if", cond: ok.index, then: [], else: [{ k: "brk" }] });
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * Kill devirtualization facts for every variable assigned anywhere inside
   * `block`, recursively (a loop body runs repeatedly and its condition is
   * re-checked, so any assignment inside it is loop-carried: a local that is
   * provably one closure before an iteration may hold another after it, and
   * uses before the assignment in source order still execute after it on the
   * next pass). Matching by name rather than by resolved local is
   * deliberately loose — a same-named shadow only kills more facts, which is
   * always sound. Bodies of nested closures do not count: their statements
   * target their own frame, not this one.
   */
  f32ArgConv(t: RhoType | undefined): IrArgConv | undefined {
    return t !== undefined && t.kind === "prim" && t.name === "f32" ? "f32bits" : undefined;
  }

  f32ResultConv(t: RhoType | undefined): IrArgConv | undefined {
    return t !== undefined && t.kind === "prim" && t.name === "f32" ? "bitsf32" : undefined;
  }

  killFactsAssignedIn(block: BlockExpr): void {
    if (this.devirtFacts.size === 0) return;
    const names = new Set<string>();

    const visitStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "AssignStmt":
          if (stmt.target.kind === "VarTarget") {
            names.add(stmt.target.name);
          } else {
            visitExpr(stmt.target.object);
          }
          break;
        case "LetStmt":
          visitExpr(stmt.init);
          break;
        case "WhileStmt":
          visitExpr(stmt.cond);
          visitBlock(stmt.body);
          break;
        case "ForStmt":
          if (stmt.iterable.kind === "range") {
            if (stmt.iterable.start !== undefined) visitExpr(stmt.iterable.start);
            if (stmt.iterable.end !== undefined) visitExpr(stmt.iterable.end);
          } else {
            visitExpr(stmt.iterable.expr);
          }
          visitBlock(stmt.body);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
        case "ExprStmt":
          visitExpr(stmt.expr);
          break;
        case "DeferStmt":
          // The deferred action's replay assigns at the block's exits — a
          // deferred write to a fact-carrying local kills the fact the same
          // way its straight-line twin does. The replay's operands are
          // captured reads (no expression walk needed), but the written
          // statement's own shapes go through the same switch.
          visitStmt(stmt.stmt);
          break;
        case "BreakStmt":
        case "ContinueStmt":
          break;
      }
    };

    const visitExpr = (expr: Expr): void => {
      switch (expr.kind) {
        case "BlockExpr":
          visitBlock(expr);
          break;
        case "LoopExpr":
          visitBlock(expr.body);
          break;
        case "IfExpr":
          visitExpr(expr.cond);
          visitBlock(expr.thenBranch);
          if (expr.elseBranch !== undefined) {
            if (expr.elseBranch.kind === "IfExpr") {
              visitExpr(expr.elseBranch);
            } else {
              visitBlock(expr.elseBranch);
            }
          }
          break;
        case "MatchExpr":
          visitExpr(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) visitExpr(arm.guard);
            visitExpr(arm.body);
          }
          break;
        case "ClosureExpr":
          break; // another function: its statements do not touch this frame
        case "CallExpr":
          visitExpr(expr.callee);
          for (const arg of expr.args) visitExpr(arg);
          break;
        case "UnaryExpr":
          visitExpr(expr.operand);
          break;
        case "BinaryExpr":
          visitExpr(expr.left);
          visitExpr(expr.right);
          break;
        case "FieldExpr":
          visitExpr(expr.object);
          break;
        case "TryExpr":
          visitExpr(expr.expr);
          break;
        case "CastExpr":
          visitExpr(expr.expr);
          break;
        case "StructLitExpr":
          for (const field of expr.fields) visitExpr(field.value);
          if (expr.base !== undefined) visitExpr(expr.base);
          break;
        case "TupleExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "ArrayLitExpr":
        case "SetLitExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "MapLitExpr":
          for (const entry of expr.entries) {
            visitExpr(entry.key);
            visitExpr(entry.value);
          }
          break;
        case "InterpStringExpr":
          for (const part of expr.parts) {
            if (part.kind === "expr") visitExpr(part.expr);
          }
          break;
        default:
          break;
      }
    };

    const visitBlock = (b: BlockExpr): void => {
      for (const stmt of b.stmts) visitStmt(stmt);
      if (b.tail !== undefined) visitExpr(b.tail);
    };

    visitBlock(block);

    for (const [index] of this.devirtFacts) {
      const name = this.locals[index]?.name;
      if (name !== undefined && names.has(name)) {
        this.devirtFacts.delete(index);
      }
    }
  }
};
}
