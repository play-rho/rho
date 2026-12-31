// The lowering pass, struct/tuple/array/map/set literals and composite hash keys.

import {
  ArrayLitExpr,
  BlockExpr,
  CallExpr,
  CastExpr,
  ClosureExpr,
  ComptimeExpr,
  Expr,
  FieldExpr,
  IdentExpr,
  IfExpr,
  IndexExpr,
  InterpStringExpr,
  LoopExpr,
  MapLitExpr,
  MatchExpr,
  SetLitExpr,
  SliceExpr,
  SpreadExpr,
  Stmt,
  StructLitExpr,
  TryExpr,
  TupleExpr,
  UnaryExpr,
  AwaitExpr,
} from "../ast.js";
import { KeyHelperSet } from "../checker.js";
import type { Span } from "../span.js";
import {
  IrArgConv,
  IrFieldInit,
  IrInstr,
  IrLocal,
} from "../ir.js";
import {
  MAP_KHEAP_TYPE_TAG,
  MAP_KVHEAP_TYPE_TAG,
  MAP_TYPE_TAG,
  MAP_VHEAP_TYPE_TAG,
  RhoType,
  SET_HEAP_TYPE_TAG,
  SET_TYPE_TAG,
  StructType,
  ValueStructMember,
  WasmVal,
  fieldAt,
  groupTypeMembers,
  isFixArray,
  isGroupType,
  isHeap,
  isValueStruct,
  typeName,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import {
 unboxedArrayElem,
 unboxedHelperName,
 I32_TYPE,
 arrayElemSuffix,
 arrayElemTag,
 isUnitType,
 mapValueSuffix,
 wideSlotSuffix,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

/**
 * The rho type a zero temp of the given wasm width must be DECLARED at: the
 * width itself, so the `const` (or the v128 splat) stores into a slot of its
 * own kind — an i32 placeholder declares f32/i64/v128 constants into the
 * wrong local type and the module fails validation at the host.
 */
function zeroTypeOf(wasm: WasmVal): RhoType {
  switch (wasm) {
    case "i64":
      return { kind: "prim", name: "i64", wasm: "i64", heap: false };
    case "f32":
      return { kind: "prim", name: "f32", wasm: "f32", heap: false };
    case "f64":
      return { kind: "prim", name: "f64", wasm: "f64", heap: false };
    case "v128":
      return { kind: "prim", name: "v128", wasm: "v128", heap: false };
    default:
      return { kind: "prim", name: "i32", wasm: "i32", heap: false };
  }
}

export function WithLiterals<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  /**
   * The zero-fill plan for a hoisted group slot: one zero temp per member
   * (hoisted with the slot, constant across the loop), emitted as ONE
   * `groupInit` over the slot's base local — the emitter addresses member k
   * at the slot's own wasm slot + k. A non-group type fills nothing — its
   * evaluation always writes the whole slot.
   */
  groupSlotFill(slot: IrLocal): { slot: number; fields: { src: number; wasm: WasmVal }[] } {
    const members = groupTypeMembers(slot.type);
    if (members === undefined) return { slot: slot.index, fields: [] };
    return {
      slot: slot.index,
      fields: members.map((m) => ({ src: this.emitZeroOf(m.wasm, "lit.zero").index, wasm: m.wasm })),
    };
  }

  /** Emit a slot fill plan: one `groupInit` of the zero temps, before the evaluation. */
  emitGroupSlotFill(fill: { slot: number; fields: { src: number; wasm: WasmVal }[] } | undefined): void {
    if (fill === undefined) return;
    this.emit({ k: "groupInit", dst: fill.slot, fields: fill.fields });
  }

  lowerStructLit(expr: StructLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    if (type.kind !== "struct" || dst === undefined) {
      for (const field of expr.fields) this.evalExpr(field.value, undefined);
      if (expr.base !== undefined) this.evalExpr(expr.base, undefined);
      return;
    }
    // A value struct literal is the whole point of the value lane: NO
    // allocation — the fields land in the destination group's consecutive
    // wasm locals (one per scalar member), assembled by `groupInit`.
    if (isValueStruct(type)) {
      this.lowerValueStructLit(expr, type, dst);
      return;
    }
    const structType = type as StructType;
    const fields: IrFieldInit[] = [];
    // The listed inits evaluate in WRITTEN order — the spec's law, the same
    // order call arguments and collection elements evaluate — so a literal
    // with side-carrying inits observes its own spelling, not the struct's
    // field layout. (First occurrence wins; a duplicate name is already a
    // checker error.) Each init lands in a temp first, and the layout-ordered
    // fields array is assembled afterwards: allocStruct addresses every slot
    // by offset, so the array's order carries no evaluation meaning.
    const tempsByName = new Map<string, IrLocal>();
    const evaluated = new Set<string>();
    for (const field of expr.fields) {
      if (evaluated.has(field.name)) continue;
      evaluated.add(field.name);
      const temp = this.evalToTemp(field.value, `field.${field.name}`);
      if (temp !== undefined) tempsByName.set(field.name, temp);
    }
    for (const defField of structType.def.fields) {
      if (defField.size === 0) continue;
      const temp = tempsByName.get(defField.name);
      if (temp === undefined) continue;
      fields.push({
        offset: defField.offset,
        src: temp.index,
        wasm: wasmOf(defField.type) as WasmVal,
      });
    }
    // The struct update's base: evaluated AFTER the listed inits (source
    // order is evaluation order), read field-wise for everything the listed
    // inits leave out. The loadField reads copy — a heap field dups its
    // reference — so the base is not consumed and stays exactly it was.
    if (expr.base !== undefined) {
      const baseTemp = this.evalToTemp(expr.base, "updBase");
      for (const defField of structType.def.fields) {
        if (defField.size === 0) continue;
        if (evaluated.has(defField.name)) continue;
        const wasm = wasmOf(defField.type);
        if (wasm === "none") continue;
        if (baseTemp === undefined) continue; // error recovery: slot stays zeroed
        const copy = this.newTemp(defField.type, `updBase.${defField.name}`);
        this.emit({
          k: "loadField",
          dst: copy.index,
          local: baseTemp.index,
          offset: defField.offset,
          wasm: wasm as WasmVal,
          heap: isHeap(defField.type),
        });
        fields.push({
          offset: defField.offset,
          src: copy.index,
          wasm: wasm as WasmVal,
        });
      }
    }
    this.emit({
      k: "allocStruct",
      dst: dst.index,
      typeId: structType.def.typeId,
      size: structType.def.size,
      fields,
      site: expr.span.start,
    });
  }

  /**
   * Evaluate the receiver of a mut call as a BORROWED place: the root binding
   * (plain local, boxed cell, or boxed capture) and every step of the path —
   * field hops, heap-`Array` index steps, and the array's `get` spelled as a
   * method call — each emit one borrowed read, so rc-insert inserts no dup,
   * homes no temp, and the call receives the caller's own pointer with zero
   * RC operations — the two-fewer-RC-ops law the design pins (no retain at
   * the site, no drop in the callee). An index or get step lowers exactly
   * like the indexed place's element read: the ordinary bounds-checked
   * `rho_array_get` site flagged `borrowRecv` + `borrowResult`, its trap
   * record carrying the step's own span. Returns the IR local holding the
   * borrowed pointer, or undefined when the shape is not a place the
   * checker's law admits (the undefined path makes the call fall back to the
   * ordinary owned receiver, semantically identical for a heap type and only
   * costing the dup/drop pair, so nothing unsound emits).
   */
  evalBorrowedReceiver(expr: Expr): number | undefined {
    // A defer action's replay: the captured receiver answers as a borrowed
    // read of the frame local the `defer` filled — a `mut` call's mutation
    // lands in the object the defer captured, exactly as the source reads.
    if (this.deferReplay !== undefined) {
      const cap = this.deferReplay.get(expr);
      if (cap !== undefined && cap.wasm !== "none") {
        const temp = this.newTemp(cap.type, "deferRecv");
        this.emit({ k: "loadLocal", dst: temp.index, src: cap.index, wasm: cap.wasm, borrow: true });
        return temp.index;
      }
    }
    const steps: Expr[] = [];
    let object = expr;
    while (true) {
      if (object.kind === "FieldExpr") {
        steps.unshift(object);
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        steps.unshift(object);
        object = (object as IndexExpr).object;
        continue;
      }
      if (object.kind === "CallExpr" && this.getStepIndexOf(object as CallExpr) !== undefined) {
        steps.unshift(object);
        object = ((object as CallExpr).callee as FieldExpr).object;
        continue;
      }
      break;
    }
    let current: number | undefined;
    if (object.kind === "IdentExpr") {
      const entry = this.lookupEntry((object as IdentExpr).name);
      if (entry === undefined) return undefined;
      if ("capture" in entry) {
        // A `let mut` captured by this closure: both hops are borrowed loads
        // — the env keeps its cell, the cell keeps the value — so the read
        // costs no RC operation and the mutation lands in the shared object.
        if (entry.boxed !== true || entry.valueType === undefined || entry.cellDef === undefined) {
          return undefined; // an immutable capture cannot feed a mut call
        }
        const cell = this.newTemp(entry.type, "mutRecvCell");
        const env = this.currentEnvLocal;
        if (env === undefined || wasmOf(entry.type) === "none") return undefined;
        this.emit({
          k: "loadField",
          dst: cell.index,
          local: env.index,
          offset: entry.offset,
          wasm: wasmOf(entry.type) as WasmVal,
          heap: true,
          borrowed: true,
        });
        const value = this.newTemp(entry.valueType, "mutRecv");
        this.emit({
          k: "loadField",
          dst: value.index,
          local: cell.index,
          offset: entry.cellDef.fields[0]!.offset,
          wasm: wasmOf(entry.valueType) as WasmVal,
          heap: isHeap(entry.valueType),
          borrowed: true,
        });
        current = value.index;
      } else if ("cell" in entry) {
        // Same-frame boxed binding: the frame local owns the cell; one
        // borrowed field read hands over the value's pointer.
        if (wasmOf(entry.valueType) === "none") return undefined;
        const value = this.newTemp(entry.valueType, "mutRecv");
        this.emit({
          k: "loadField",
          dst: value.index,
          local: entry.local,
          offset: entry.cellDef.fields[0]!.offset,
          wasm: wasmOf(entry.valueType) as WasmVal,
          heap: isHeap(entry.valueType),
          borrowed: true,
        });
        current = value.index;
      } else {
        const local = entry as IrLocal;
        if (local.wasm === "none") return undefined;
        const temp = this.newTemp(local.type, "mutRecv");
        this.emit({ k: "loadLocal", dst: temp.index, src: local.index, wasm: local.wasm, borrow: true });
        current = temp.index;
      }
    } else {
      return undefined;
    }
    for (const step of steps) {
      if (step.kind === "FieldExpr") {
        const objType = this.typeOf(step.object);
        if (objType.kind !== "struct" || objType.def.value === true) return undefined;
        const field = fieldAt(objType.def, step.field);
        if (field === undefined || field.size === 0) return undefined;
        const temp = this.newTemp(field.type, "mutRecvStep");
        this.emit({
          k: "loadField",
          dst: temp.index,
          local: current!,
          offset: field.offset,
          wasm: wasmOf(field.type) as WasmVal,
          heap: field.heap,
          borrowed: true,
        });
        current = temp.index;
        continue;
      }
      // An index step or the array's `get` spelled as a method call: one
      // borrowed element read over the chain so far. The element type rides
      // the step expression's own recorded type.
      const elem = this.typeOf(step);
      if (!isHeap(elem)) return undefined;
      const indexExpr = step.kind === "IndexExpr" ? (step as IndexExpr).indices[0]! : (step as CallExpr).args[0]!;
      const next = this.emitBorrowedElementRead(current!, indexExpr, elem, step.span);
      if (next === undefined) return undefined;
      current = next.index;
    }
    return current;
  }

  /**
   * Whether a call expression is the array's element read spelled as a
   * method (`items.get(i)` on a heap-`Array` receiver) — the mirror of the
   * checker's step law, keyed on the receiver's own recorded type so a user
   * method of the same name never rides this walk.
   */
  getStepIndexOf(call: CallExpr): number | undefined {
    if (call.callee.kind !== "FieldExpr") return undefined;
    if ((call.callee as FieldExpr).field !== "get") return undefined;
    if (call.args.length !== 1) return undefined;
    const objType = this.typeOf((call.callee as FieldExpr).object);
    if (objType.kind !== "array" || !isHeap(objType.elem)) return undefined;
    return 0;
  }

  // ------------------------------------------------------------------
  // The borrowed-place window law (the mut-call receiver cure).
  //
  // A BORROWED place read costs zero RC operations because the reference it
  // hands the call is the owner chain's own — sound only while nothing
  // between the read and the consuming call can release that chain. User
  // code runs in exactly the windows the call site names: the argument
  // expressions, the receiver chain's own index/get steps, and whatever
  // bodies those evaluations reach. One frame of it can drop the chain when
  // the root lives in a box (a captured `let mut` is a cell any call may
  // reassign through) or when a window expression names the root (the value
  // is handed to code that may move or drop it). A chain whose own index
  // step evaluates a call can free the chain's already-read prefix
  // mid-walk. Every other site keeps the borrowed lowering untouched:
  // conservatism spends the dup/drop pair only where the window can
  // actually run the freeing code, and a false YES costs two RC operations
  // where a false NO is the miscompile class this predicate closes.
  // ------------------------------------------------------------------

  /**
   * Whether a borrowed read of `recv` must take the owned shape because the
   * window expressions (`windows` — the call's arguments, or the write's
   * value) can run code that may release the receiver's owner chain. The
   * walk is deliberately syntactic (no structured-SSA substrate yet): any
   * call anywhere in a window counts, a closure literal counts as its body,
   * and a mention of the root's name counts wherever it appears.
   */
  placeWindowMayFree(recv: Expr, windows: Expr[]): boolean {
    const chainCall = this.chainStepsMayCall(recv);
    let windowCall = false;
    for (const w of windows) {
      if (!windowCall && this.exprTreeMayCall(w)) windowCall = true;
    }
    if (!chainCall && !windowCall) return false;
    if (chainCall) return true;
    // The root's binding law: a capture or a same-frame cell can be
    // reassigned by any call the window reaches; a plain frame local only
    // when a window names it.
    const rootName = this.rootNameOf(recv);
    const entry = rootName !== "" ? this.lookupEntry(rootName) : undefined;
    if (entry === undefined || "capture" in entry || "cell" in entry) return true;
    for (const w of windows) {
      if (this.exprTreeMentions(w, rootName)) return true;
    }
    return false;
  }

  /**
   * Whether the receiver chain's own index/get steps evaluate calls — the
   * mid-walk free: the chain's earlier hops are already borrowed when the
   * step's index expression runs. Rooted at a non-name (a recovery tape),
   * any receiver at all answers true — the caller takes the owned shape.
   */
  chainStepsMayCall(recv: Expr): boolean {
    let object = recv;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = object.object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        for (const idx of object.indices) {
          if (this.exprTreeMayCall(idx)) return true;
        }
        object = object.object;
        continue;
      }
      if (object.kind === "CallExpr" && this.getStepIndexOf(object) !== undefined) {
        if (this.exprTreeMayCall(object.args[0]!)) return true;
        object = (object.callee as FieldExpr).object;
        continue;
      }
      return false;
    }
  }

  /** Conservative: does evaluating this expression run ANY user call? */
  exprTreeMayCall(expr: Expr): boolean {
    switch (expr.kind) {
      case "CallExpr":
        return true;
      case "IndexExpr":
        return this.exprTreeMayCall(expr.object) || expr.indices.some((i) => this.exprTreeMayCall(i));
      case "FieldExpr":
        return this.exprTreeMayCall(expr.object);
      case "UnaryExpr":
        return this.exprTreeMayCall(expr.operand);
      case "BinaryExpr":
        return this.exprTreeMayCall(expr.left) || this.exprTreeMayCall(expr.right);
      case "SliceExpr":
        // The overload reading (the bracket range on an `impl Index` type)
        // synthesizes a get call: the window runs user code.
        if (this.check.userSliceIndexCalls.has(expr)) return true;
        // Open slice bounds desugar upstream; there is no expression to walk.
        return (
          this.exprTreeMayCall(expr.object) ||
          (expr.start !== undefined && this.exprTreeMayCall(expr.start)) ||
          (expr.end !== undefined && this.exprTreeMayCall(expr.end))
        );
      case "TryExpr":
      case "AwaitExpr":
      case "CastExpr":
        return this.exprTreeMayCall(expr.expr);
      case "StructLitExpr":
        return (
          expr.fields.some((f) => this.exprTreeMayCall(f.value)) ||
          (expr.base !== undefined && this.exprTreeMayCall(expr.base))
        );
      case "TupleExpr":
        return expr.elems.some((e) => this.exprTreeMayCall(e));
      case "ArrayLitExpr":
      case "SetLitExpr":
        return expr.elems.some((e) => this.exprTreeMayCall(e));
      case "MapLitExpr":
        return expr.entries.some((e) => this.exprTreeMayCall(e.key) || this.exprTreeMayCall(e.value));
      case "InterpStringExpr":
        return expr.parts.some((p) => p.kind === "expr" && this.exprTreeMayCall(p.expr));
      case "SpreadExpr":
      case "ComptimeExpr":
        return this.exprTreeMayCall(expr.expr);
      case "BlockExpr":
        return this.blockMayCall(expr);
      case "LoopExpr":
        return this.blockMayCall(expr.body);
      case "IfExpr":
        return (
          this.exprTreeMayCall(expr.cond) ||
          this.blockMayCall(expr.thenBranch) ||
          (expr.elseBranch !== undefined &&
            (expr.elseBranch.kind === "IfExpr"
              ? this.exprTreeMayCall(expr.elseBranch)
              : this.blockMayCall(expr.elseBranch)))
        );
      case "MatchExpr":
        return (
          this.exprTreeMayCall(expr.scrutinee) ||
          expr.arms.some(
            (a) =>
              (a.guard !== undefined && this.exprTreeMayCall(a.guard)) ||
              this.exprTreeMayCall(a.body),
          )
        );
      case "ClosureExpr":
        return this.blockMayCall(expr.body);
      default:
        return false;
    }
  }

  /** The statement walk behind `exprTreeMayCall`'s block forms. */
  blockMayCall(b: BlockExpr): boolean {
    for (const stmt of b.stmts) {
      if (this.stmtMayCall(stmt)) return true;
    }
    return b.tail !== undefined && this.exprTreeMayCall(b.tail);
  }

  stmtMayCall(stmt: Stmt): boolean {
    switch (stmt.kind) {
      case "AssignStmt": {
        if (this.exprTreeMayCall(stmt.value)) return true;
        if (stmt.target.kind === "IndexTarget") {
          if (this.exprTreeMayCall(stmt.target.object)) return true;
          for (const idx of stmt.target.indices) {
            if (this.exprTreeMayCall(idx)) return true;
          }
        } else if (stmt.target.kind === "FieldTarget") {
          if (this.exprTreeMayCall(stmt.target.object)) return true;
        }
        return false;
      }
      case "LetStmt":
        return this.exprTreeMayCall(stmt.init) || (stmt.elseBlock !== undefined && this.blockMayCall(stmt.elseBlock));
      case "WhileStmt":
        return this.exprTreeMayCall(stmt.cond) || this.blockMayCall(stmt.body);
      case "ForStmt": {
        if (stmt.iterable.kind === "range") {
          // Unset for-head endpoints refuse at the checker; optionals stay
          // typed for the value spellings that refuse earlier.
          if (
            (stmt.iterable.start !== undefined && this.exprTreeMayCall(stmt.iterable.start)) ||
            (stmt.iterable.end !== undefined && this.exprTreeMayCall(stmt.iterable.end))
          )
            return true;
        } else if (this.exprTreeMayCall(stmt.iterable.expr)) {
          return true;
        }
        if (stmt.second !== undefined) {
          if (stmt.second.iterable.kind === "range") {
            if (
              (stmt.second.iterable.start !== undefined && this.exprTreeMayCall(stmt.second.iterable.start)) ||
              (stmt.second.iterable.end !== undefined && this.exprTreeMayCall(stmt.second.iterable.end))
            )
              return true;
          } else if (this.exprTreeMayCall(stmt.second.iterable.expr)) {
            return true;
          }
        }
        return this.blockMayCall(stmt.body);
      }
      case "ReturnStmt":
        return stmt.value !== undefined && this.exprTreeMayCall(stmt.value);
      case "BreakStmt":
        return stmt.value !== undefined && this.exprTreeMayCall(stmt.value);
      case "DeferStmt":
        return this.stmtMayCall(stmt.stmt);
      case "ExprStmt":
        return this.exprTreeMayCall(stmt.expr);
      case "ContinueStmt":
        return false;
    }
  }

  /** Conservative: does this expression mention the given name anywhere? */
  exprTreeMentions(expr: Expr, name: string): boolean {
    switch (expr.kind) {
      case "IdentExpr":
        return expr.name === name;
      case "IndexExpr":
        return this.exprTreeMentions(expr.object, name) || expr.indices.some((i) => this.exprTreeMentions(i, name));
      case "FieldExpr":
        return this.exprTreeMentions(expr.object, name);
      case "UnaryExpr":
        return this.exprTreeMentions(expr.operand, name);
      case "BinaryExpr":
        return this.exprTreeMentions(expr.left, name) || this.exprTreeMentions(expr.right, name);
      case "SliceExpr":
        return (
          this.exprTreeMentions(expr.object, name) ||
          (expr.start !== undefined && this.exprTreeMentions(expr.start, name)) ||
          (expr.end !== undefined && this.exprTreeMentions(expr.end, name))
        );
      case "TryExpr":
      case "AwaitExpr":
      case "CastExpr":
        return this.exprTreeMentions(expr.expr, name);
      case "StructLitExpr":
        return (
          expr.fields.some((f) => this.exprTreeMentions(f.value, name)) ||
          (expr.base !== undefined && this.exprTreeMentions(expr.base, name))
        );
      case "TupleExpr":
        return expr.elems.some((e) => this.exprTreeMentions(e, name));
      case "ArrayLitExpr":
      case "SetLitExpr":
        return expr.elems.some((e) => this.exprTreeMentions(e, name));
      case "MapLitExpr":
        return expr.entries.some((e) => this.exprTreeMentions(e.key, name) || this.exprTreeMentions(e.value, name));
      case "InterpStringExpr":
        return expr.parts.some((p) => p.kind === "expr" && this.exprTreeMentions(p.expr, name));
      case "SpreadExpr":
      case "ComptimeExpr":
        return this.exprTreeMentions(expr.expr, name);
      case "BlockExpr":
        return this.blockMentions(expr, name);
      case "LoopExpr":
        return this.blockMentions(expr.body, name);
      case "IfExpr":
        return (
          this.exprTreeMentions(expr.cond, name) ||
          this.blockMentions(expr.thenBranch, name) ||
          (expr.elseBranch !== undefined &&
            (expr.elseBranch.kind === "IfExpr"
              ? this.exprTreeMentions(expr.elseBranch, name)
              : this.blockMentions(expr.elseBranch, name)))
        );
      case "MatchExpr":
        return (
          this.exprTreeMentions(expr.scrutinee, name) ||
          expr.arms.some(
            (a) =>
              (a.guard !== undefined && this.exprTreeMentions(a.guard, name)) ||
              this.exprTreeMentions(a.body, name),
          )
        );
      case "ClosureExpr":
        return this.blockMentions(expr.body, name);
      default:
        return false;
    }
  }

  blockMentions(b: BlockExpr, name: string): boolean {
    for (const stmt of b.stmts) {
      if (this.stmtMentions(stmt, name)) return true;
    }
    return b.tail !== undefined && this.exprTreeMentions(b.tail, name);
  }

  stmtMentions(stmt: Stmt, name: string): boolean {
    switch (stmt.kind) {
      case "AssignStmt": {
        if (this.exprTreeMentions(stmt.value, name)) return true;
        if (stmt.target.kind === "IndexTarget") {
          if (this.exprTreeMentions(stmt.target.object, name)) return true;
          for (const idx of stmt.target.indices) {
            if (this.exprTreeMentions(idx, name)) return true;
          }
        } else if (stmt.target.kind === "FieldTarget") {
          if (this.exprTreeMentions(stmt.target.object, name)) return true;
        }
        return false;
      }
      case "LetStmt":
        return this.exprTreeMentions(stmt.init, name) || (stmt.elseBlock !== undefined && this.blockMentions(stmt.elseBlock, name));
      case "WhileStmt":
        return this.exprTreeMentions(stmt.cond, name) || this.blockMentions(stmt.body, name);
      case "ForStmt": {
        if (stmt.iterable.kind === "range") {
          if (
            (stmt.iterable.start !== undefined && this.exprTreeMentions(stmt.iterable.start, name)) ||
            (stmt.iterable.end !== undefined && this.exprTreeMentions(stmt.iterable.end, name))
          )
            return true;
        } else if (this.exprTreeMentions(stmt.iterable.expr, name)) {
          return true;
        }
        if (stmt.second !== undefined) {
          if (stmt.second.iterable.kind === "range") {
            if (
              (stmt.second.iterable.start !== undefined && this.exprTreeMentions(stmt.second.iterable.start, name)) ||
              (stmt.second.iterable.end !== undefined && this.exprTreeMentions(stmt.second.iterable.end, name))
            )
              return true;
          } else if (this.exprTreeMentions(stmt.second.iterable.expr, name)) {
            return true;
          }
        }
        return this.blockMentions(stmt.body, name);
      }
      case "ReturnStmt":
        return stmt.value !== undefined && this.exprTreeMentions(stmt.value, name);
      case "BreakStmt":
        return stmt.value !== undefined && this.exprTreeMentions(stmt.value, name);
      case "DeferStmt":
        return this.stmtMentions(stmt.stmt, name);
      case "ExprStmt":
        return this.exprTreeMentions(stmt.expr, name);
      case "ContinueStmt":
        return false;
    }
  }

  /**
   * The owned read of a borrowed-call receiver (the window cure's shape):
   * the ordinary expression walk into a fresh temp — one retain at the walk
   * — the temp the call borrows, the caller's drop after the call. The
   * evaluation order is the borrowed walk's own; the only difference is the
   * strong reference the window cannot release.
   */
  evalOwnedReceiver(expr: Expr, type: RhoType): number | undefined {
    const temp = this.fillOwnedPlace(expr, type, "mutRecvOwned");
    return temp !== undefined ? temp.index : undefined;
  }

  /**
   * Fill a fresh temp with an OWNED reference to `expr` — the window cure's
   * fill. A bare frame-local source copies through an explicit `dup`: a
   * plain `loadLocal` read is the shape rc-insert's borrowed-receiver and
   * last-use rewrites consume (they would elide the fill and strand the
   * cure's post-call drop — the audit's E9000), while the dup is a real
   * reference nothing rewrites. Every other source (a field hop's
   * loadField, a cell read, an element get) already lands its own retained
   * word, so the ordinary walk fills the temp directly.
   */
  fillOwnedPlace(expr: Expr, type: RhoType, label: string): IrLocal | undefined {
    if (wasmOf(type) === "none") return undefined;
    const temp = this.newTemp(type, label);
    if (expr.kind === "IdentExpr") {
      const entry = this.lookupEntry(expr.name);
      if (entry !== undefined && !("capture" in entry) && !("cell" in entry)) {
        const local = entry as IrLocal;
        if (local.wasm !== "none") {
          this.emit({ k: "dup", dst: temp.index, src: local.index });
          return temp;
        }
      }
    }
    this.evalExpr(expr, temp);
    return temp;
  }

  /**
   * One borrowed element read over a borrowed chain pointer — the indexed
   * place's exact site: the bounds-checked `rho_array_get` call with the
   * receiver borrowed (`borrowRecv`, the chain is never consumed) and the
   * result borrowed (`borrowResult`, the slot's own word, no dup). The trap
   * record carries `span`, so a failing bounds check reports the step's own
   * source position like every element read does.
   */
  emitBorrowedElementRead(base: number, indexExpr: Expr, elem: RhoType, span: Span): IrLocal | undefined {
    // An unboxed element has no pointer to borrow: the `s` get allocates a
    // fresh boxed twin, so the borrowed-result law (the slot's own word,
    // never dup'd) cannot hold. The mut-call site's round-trip arm
    // intercepts these receivers before the walk; every other caller's
    // undefined fallback is the ordinary owned evaluation, sound for reads.
    if (unboxedArrayElem(elem) !== undefined) return undefined;
    const idx = this.evalToTemp(indexExpr, "elemPlaceIdx");
    if (idx === undefined) return undefined;
    const temp = this.newTemp(elem, "mutRecvElem");
    const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemPlaceHeap");
    this.emit({
      k: "call",
      dst: temp.index,
      func: `rho_array_get${arrayElemSuffix(elem)}`,
      args: [base, idx.index, heapFlag.index],
      borrowRecv: true,
      borrowResult: true,
      resultConv: this.f32ResultConv(elem),
      span,
    });
    return temp;
  }

  /**
   * Whether the chain carries a heap-`Array` index step: the one step kind
   * that makes a field-write target an indexed PLACE (the element slot holds
   * a pointer to a shared object, so the write lands in the element itself).
   * A slice view's element, a fixed array's (those targets resolve through
   * the group places) and every non-array chain answer false.
   */
  chainHasHeapIndexStep(expr: Expr): boolean {
    if (expr.kind === "IndexExpr") {
      const objType = this.typeOf(expr.object);
      if (objType.kind === "array" && isHeap(objType.elem)) return true;
      return this.chainHasHeapIndexStep(expr.object);
    }
    if (expr.kind === "FieldExpr") return this.chainHasHeapIndexStep(expr.object);
    return false;
  }

  /**
   * The borrowed evaluation of an indexed PLACE chain — `items[0]`,
   * `items[0].inner`, `grid.rows[i].cells[j]`: a chain with at least one
   * heap-`Array` index step, every step a borrowed read, so writing a field
   * through the result mutates the shared element object with ZERO RC
   * operations on the chain (the mutself2 borrowed-receiver law, extended
   * over index steps). The root binding (or its cell, for a captured `let
   * mut`) keeps its own reference — a `loadLocal borrow` reads it — each
   * field step is a `loadField borrowed` (one plain load, no dup), and each
   * index step is the ordinary bounds-checked `rho_array_get` site flagged
   * `borrowRecv` + `borrowResult`: the check, the data-pointer load and the
   * slot load all expand exactly like an owned element read, minus the dup.
   * The trap record carries the index expression's own span, so a failing
   * bounds check reports the indexing site's file:line:col like every `a[i]`
   * read does.
   *
   * Undefined for every chain the checker-approved shapes cannot produce
   * (no index step, a slice or fixed-array step, a non-heap element, a
   * value-struct field step) — callers fall back to the ordinary owned
   * evaluation, which is semantically identical (the element read yields the
   * shared object's own pointer) and only costs the dup/drop pair.
   */
  evalBorrowedIndexedPlace(expr: Expr): IrLocal | undefined {
    if (expr.kind === "IndexExpr") {
      const objType = this.typeOf(expr.object);
      if (objType.kind !== "array" || !isHeap(objType.elem)) return undefined;
      // An unboxed element has no pointer to borrow (the `s` get boxes a
      // fresh twin): the field-write place resolves through its own
      // round-trip arm, and the chains that reach the fallback here descend
      // through a handle field — the owned evaluation writes the shared
      // pointee soundly.
      if (unboxedArrayElem(objType.elem) !== undefined) return undefined;
      const elem = objType.elem;
      let base: number | undefined;
      if (this.chainHasHeapIndexStep(expr.object)) {
        base = this.evalBorrowedIndexedPlace(expr.object)?.index;
      } else {
        // The chain below carries no index step of its own: the binding
        // root (plain local, same-frame cell or captured cell) and the field
        // steps over it are the mut-receiver walk's exact shape.
        base = this.evalBorrowedReceiver(expr.object);
      }
      if (base === undefined) return undefined;
      const idx = this.evalToTemp(expr.indices[0]!, "elemPlaceIdx");
      if (idx === undefined) return undefined;
      const temp = this.newTemp(elem, "elemPlace");
      const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemPlaceHeap");
      this.emit({
        k: "call",
        dst: temp.index,
        func: `rho_array_get${arrayElemSuffix(elem)}`,
        args: [base, idx.index, heapFlag.index],
        // The receiver is the borrowed chain pointer (never consumed); the
        // result is the borrowed slot word (never dup'd): the whole read
        // leaves every reference exactly where it was.
        borrowRecv: true,
        borrowResult: true,
        span: expr.span,
      });
      return temp;
    }
    if (expr.kind === "FieldExpr") {
      const inner = this.evalBorrowedIndexedPlace(expr.object);
      if (inner === undefined) return undefined;
      const objType = this.typeOf(expr.object);
      if (objType.kind !== "struct") return undefined;
      // A group field (a value struct or fixed array) is inline words of the
      // object — no pointer step to borrow; the value-struct machinery
      // resolves those chains.
      if (objType.def.value === true) return undefined;
      const field = fieldAt(objType.def, expr.field);
      if (field === undefined || field.size === 0 || !field.heap) return undefined;
      const temp = this.newTemp(field.type, "elemPlaceStep");
      this.emit({
        k: "loadField",
        dst: temp.index,
        local: inner.index,
        offset: field.offset,
        wasm: wasmOf(field.type) as WasmVal,
        heap: field.heap,
        borrowed: true,
      });
      return temp;
    }
    return undefined;
  }

  /**
   * A `value struct` literal: assemble the destination GROUP from one scalar
   * temp per member — `groupInit` — with no allocation anywhere. Provided
   * fields evaluate as written; everything the struct update's `..base`
   * leaves out reads member-wise from the base group (a group temp, only
   * read). Fields run in declaration order and each contributes its flat
   * member span (`valueStructFieldSpan`), so the assembled order is exactly
   * `valueStructMembers` order — the order copies, call operands and the
   * parameter ABI all use.
   */
  lowerValueStructLit(expr: StructLitExpr, type: StructType, dst: IrLocal): void {
    const providedBy = new Map<string, (typeof expr.fields)[number]>();
    for (const field of expr.fields) {
      if (!providedBy.has(field.name)) providedBy.set(field.name, field);
    }
    const baseTemp = expr.base !== undefined ? this.evalToTemp(expr.base, "updBase") : undefined;
    const members: { src: number; wasm: WasmVal }[] = [];
    for (const defField of type.def.fields) {
      const span = valueStructFieldSpan(type.def, defField.name);
      if (span === undefined || span.count === 0) continue;
      const provided = providedBy.get(defField.name);
      if (provided !== undefined) {
        // A provided field of group type: read its members out of the field
        // temp, which is a group of the FIELD's own type — its members index
        // 0..count. (The flat `start` offset lives in the ENCLOSING group's
        // index space; it must never be applied to the field temp's reads.)
        // A scalar field is one entry straight from its temp.
        const temp = this.evalToTemp(provided.value, `field.${defField.name}`);
        if (temp === undefined) {
          for (let i = 0; i < span.count; i++) {
            const member = valueStructMembers(type.def)[span.start + i]!;
            const zero = this.emitZeroOf(member.wasm, `zero.${defField.name}`);
            members.push({ src: zero.index, wasm: member.wasm });
          }
          continue;
        }
        this.pushGroupMembers(temp, defField.type, members, `field.${defField.name}`);
        continue;
      }
      // Missing field: read from the struct update's base (a group of the
      // SAME value-struct type). Error recovery (no base temp) zeroes the
      // members so the emitted module stays valid.
      if (baseTemp === undefined) {
        for (let i = 0; i < span.count; i++) {
          const member = valueStructMembers(type.def)[span.start + i]!;
          const zero = this.emitZeroOf(member.wasm, `zero.${defField.name}`);
          members.push({ src: zero.index, wasm: member.wasm });
        }
        continue;
      }
      const fieldMembers = isGroupType(defField.type)
        ? groupTypeMembers(defField.type)
        : undefined;
      for (let i = 0; i < span.count; i++) {
        const copy = this.newTemp(
          fieldMembers !== undefined ? fieldMembers[i]!.type : defField.type,
          `updBase.${defField.name}`,
        );
        this.emit({
          k: "groupGet",
          dst: copy.index,
          src: baseTemp.index,
          member: span.start + i,
          wasm: (fieldMembers !== undefined ? fieldMembers[i]!.wasm : wasmOf(defField.type)) as WasmVal,
        });
        members.push({
          src: copy.index,
          wasm: (fieldMembers !== undefined ? fieldMembers[i]!.wasm : wasmOf(defField.type)) as WasmVal,
        });
      }
    }
    this.emit({ k: "groupInit", dst: dst.index, fields: members });
  }

  /**
   * Append one flat member entry per member of `type`'s group, reading each
   * out of `temp` (a group of that same type) at its OWN member index `i` —
   * the temp is the field's value, so its member list starts at 0. Used by
   * the value-struct literal for provided nested-group fields.
   */
  pushGroupMembers(
    temp: IrLocal,
    type: RhoType,
    members: { src: number; wasm: WasmVal }[],
    label: string,
  ): void {
    if (!isGroupType(type)) {
      // A scalar field's temp IS the member.
      members.push({ src: temp.index, wasm: wasmOf(type) as WasmVal });
      return;
    }
    const fieldMembers = groupTypeMembers(type)!;
    for (let i = 0; i < fieldMembers.length; i++) {
      const member = fieldMembers[i]!;
      const copy = this.newTemp(member.type, `${label}.${i}`);
      this.emit({
        k: "groupGet",
        dst: copy.index,
        src: temp.index,
        member: i,
        wasm: member.wasm,
      });
      members.push({ src: copy.index, wasm: member.wasm });
    }
  }

  /** A zero constant of the given wasm width, as a fresh temp. */
  emitZeroOf(wasm: WasmVal, label: string): IrLocal {
    const temp = this.newTemp(zeroTypeOf(wasm), label);
    if (wasm === "v128") {
      // The IR `const` carries the four scalars only — the vector's zero is
      // the byte splat of an i32 zero (one SIMD instruction, or a planned
      // v128.const when the planner folds the operand at the use site).
      const lane = this.emitZeroOf("i32", `${label}.lane`);
      this.emit({ k: "simdSplat", dst: temp.index, src: lane.index, lanes: "i8x16" });
      return temp;
    }
    this.emit({ k: "const", dst: temp.index, wasm, value: 0 });
    return temp;
  }

  /**
   * The dead zero a never-returning call leaves in the slot its result was
   * meant to fill (`unreachable`, `Option.None.unwrap`) — the existing-slot
   * shape variant of `emitZeroOf`, the same zero law: the four scalar widths
   * take the plain `const`, a vector slot takes the byte splat of an i32
   * zero, because the IR `const` carries the four scalars only and the
   * emitter spells no vector `const` (a vector `const` in IR would emit no
   * opcode and leave the slot's store standing on an empty stack — the
   * module refusing to validate). Unit and absent destinations need nothing.
   *
   * A GROUP destination (a value struct, or an inline enum) takes one zero
   * PER MEMBER with each member's own width: the local's `wasm` field is the
   * "i32" placeholder every group answers so generic value flow treats it as
   * a real value, never a slot's declared type — the group's member 0 may
   * declare f64 (a Complex128 carrier's `re`), and the placeholder's i32
   * const stored into it is a module no engine accepts, dead code included.
   * Every consumer of this helper zeroes a match/branch/loop carrier that
   * the merged live paths never read (a diverging arm's carrier the RC
   * verifier skips as unreachable), so the member zeros ride the same skip;
   * the shape they leave behind is simply one the engines accept.
   */
  emitDeadZero(dst: IrLocal | undefined, label: string): void {
    if (dst === undefined || dst.wasm === "none") return;
    const members = groupTypeMembers(dst.type);
    if (members !== undefined) {
      for (const member of members) {
        const zero = this.emitZeroOf(member.wasm, `${label}.m${member.index}`);
        this.emit({
          k: "groupSet",
          dst: dst.index,
          member: member.index,
          src: zero.index,
          wasm: member.wasm,
        });
      }
      return;
    }
    if (dst.wasm === "v128") {
      const lane = this.emitZeroOf("i32", `${label}.lane`);
      this.emit({ k: "simdSplat", dst: dst.index, src: lane.index, lanes: "i8x16" });
      return;
    }
    this.emit({ k: "const", dst: dst.index, wasm: dst.wasm, value: 0 });
  }

  /**
   * A tuple literal `(a, b, ...)`: an anonymous struct allocation with the
   * elements packed at their layout offsets — exactly `lowerStructLit`, minus
   * the name. Tuple values are heap objects with the ordinary header, so the
   * RC pass and the drop dispatch treat them like any struct.
   */
  lowerTupleExpr(expr: TupleExpr, dst: IrLocal | undefined): void {
    if (dst === undefined) {
      for (const elem of expr.elems) this.evalExpr(elem, undefined);
      return;
    }
    const tupleType = this.typeOf(expr);
    if (tupleType.kind !== "struct") return;
    const def = tupleType.def;
    const fields: IrFieldInit[] = [];
    expr.elems.forEach((elem, i) => {
      const slot = def.fields[i];
      if (slot === undefined) return; // error recovery: arity already reported
      const wasm = wasmOf(slot.type);
      if (wasm === "none") {
        this.evalExpr(elem, undefined);
        return;
      }
      const temp = this.evalToTemp(elem, `tuple.${i}`);
      if (temp === undefined) return; // error recovery: slot stays zeroed
      fields.push({ offset: slot.offset, src: temp.index, wasm: wasm as WasmVal });
    });
    this.emit({
      k: "allocStruct",
      dst: dst.index,
      typeId: def.typeId,
      size: def.size,
      fields,
      site: expr.span.start,
    });
  }

  /**
   * A runtime call the literal lowerings emit: the same shape the builtin
   * switch's `emitCall` closure produces (conversions only when one is real,
   * result reinterpretation for f32), factored out so the collection
   * literals route through the identical call discipline — and the identical
   * rc-insert shapes (a heap producer into `dst`, a dup'd receiver per
   * insert that the borrowed-call rewrite folds into the `_b` variants).
   */
  emitLiteralCall(
    dst: IrLocal | undefined,
    func: string,
    args: number[],
    argConv?: (IrArgConv | undefined)[],
  ): void {
    const call: IrInstr =
      dst !== undefined && dst.wasm !== "none"
        ? { k: "call", dst: dst.index, func, args }
        : { k: "call", func, args };
    if (argConv !== undefined && argConv.some((c) => c !== undefined)) {
      (call as Extract<IrInstr, { k: "call" }>).argConv = argConv;
    }
    this.emit(call);
  }

  /**
   * Hash-table key modes (same table as lowerBuiltinCall): 1 = string object,
   * 2 = Bytes object, 0 = any other primitive riding its raw words.
   */
  /**
   * The composite-key law's walks for one key type, or undefined on the
   * scalar-key path: the checker's synthesis registered the three walks
   * (hash, eq, clone) and the boxed key type (the composite itself, or the
   * equivalent anonymous tuple a `value struct` boxes into) under both the
   * written key type's name and the box's.
   */
  compositeKeyHelpers(t: RhoType | undefined): KeyHelperSet | undefined {
    if (t === undefined) return undefined;
    return this.check.keyHelpers?.get(typeName(t));
  }

  /**
   * The hash-table key flag one key type carries: a composite key is ALWAYS
   * heap — the slot stores a pointer to the staged (cloned, boxed) key
   * object — so the table's drop walk releases every entry's key and the
   * type tag says key-heap even for a `value struct` key.
   */
  compositeKeyTableFlag(t: RhoType | undefined): number {
    return this.compositeKeyHelpers(t) !== undefined ? 1 : t !== undefined && isHeap(t) ? 1 : 0;
  }

  /**
   * Stage a composite key for one table operation, from the temp the caller
   * already made: a heap composite is the key as-is; a `value struct` boxes
   * member-wise into the equivalent anonymous tuple (one groupGet per scalar
   * member, one heap tuple the slot stores). The table only ever sees the
   * boxed pointer, so every composite op's key rides ONE i32 argument.
   */
  stageCompositeKey(
    keyType: RhoType | undefined,
    keyTemp: IrLocal | undefined,
    label: string,
  ): { key: IrLocal; kh: KeyHelperSet } | undefined {
    const kh = this.compositeKeyHelpers(keyType);
    if (kh === undefined || keyTemp === undefined) return undefined;
    let key = keyTemp;
    const members = keyType !== undefined ? groupTypeMembers(keyType) : undefined;
    if (members !== undefined) {
      // A group-shaped key — a value struct or an INLINE enum — rides the
      // table as the equivalent tuple box: the group's members read out
      // member-wise and land at the box tuple's own field offsets.
      const boxDef = (kh.boxType as StructType).def;
      const fields: IrFieldInit[] = [];
      members.forEach((slot, i) => {
        const m = this.newTemp(slot.type, `${label}.member`);
        this.emit({ k: "groupGet", dst: m.index, src: keyTemp.index, member: i, wasm: wasmOf(slot.type) as WasmVal });
        fields.push({ offset: boxDef.fields[i]!.offset, src: m.index, wasm: wasmOf(slot.type) as WasmVal });
      });
      const box = this.newTemp(kh.boxType, `${label}.box`);
      this.emit({ k: "allocStruct", dst: box.index, typeId: boxDef.typeId, size: boxDef.size, fields });
      key = box;
    }
    return { key, kh };
  }

  /**
   * The hash and eq closure one composite table operation carries: the hash
   * reads the staged key through the synthesized `__key_hash` (the callee
   * consumes its own dup'd copy — the staging stays live for the clone), the
   * eq closure allocates over the synthesized `__key_eq` (a capture-less
   * fn-reference thunk the runtime dispatches through).
   */
  stageCompositeHashEq(
    key: IrLocal,
    kh: KeyHelperSet,
    label: string,
  ): { h: IrLocal; eq: IrLocal } {
    const h = this.newTemp(I32_TYPE, `${label}.hash`);
    // The read rides a loadLocal copy: the hash call and the clone both
    // consume the staging, so each takes its own dup'd reference (rc-insert
    // makes the copy owned and the staging dies at scope end).
    const arg = this.newTemp(I32_TYPE, `${label}.hashArg`);
    this.emit({ k: "loadLocal", dst: arg.index, src: key.index, wasm: "i32" });
    this.emit({ k: "call", dst: h.index, func: kh.hash, args: [arg.index] });
    const eq = this.newTemp(kh.eqFnType, `${label}.eq`);
    // The CONSUMED-ENV twin: the runtime's composite-key probes dup the eq
    // closure per call and rely on the callee's frame-end release, so this
    // object names a `cfnref$` thunk (owned env) — the borrowed-env law the
    // rho-side dispatches use never applies to it.
    this.emitFnRefAllocConsumed({ fnName: kh.eq, fnType: kh.eqFnType }, eq);
    return { h, eq };
  }

  /**
   * The deep copy one composite INSERT stages before the runtime call:
   * `__key_clone` consumes a dup'd read of the staged key and the table
   * stores the fresh copy, so a later write through the caller's reference
   * cannot corrupt the entry.
   */
  stageCompositeClone(key: IrLocal, kh: KeyHelperSet, label: string): IrLocal {
    const clone = this.newTemp(kh.boxType, `${label}.clone`);
    // The loadLocal copy law: the clone call consumes its own dup'd
    // reference of the staged key (see stageCompositeHashEq).
    const arg = this.newTemp(I32_TYPE, `${label}.cloneArg`);
    this.emit({ k: "loadLocal", dst: arg.index, src: key.index, wasm: "i32" });
    this.emit({ k: "call", dst: clone.index, func: kh.clone, args: [arg.index] });
    return clone;
  }

  /**
   * Unbox one composite table entry for a `value struct` key binding: the
   * slot's key rides the anonymous tuple the operations stage, so the
   * binding loads the tuple's fields (the box def's own offsets, all
   * scalars) into fresh temps and assembles the destination group
   * member-wise. The box temp stays owned by the caller — it dies at the
   * iteration's scope end while the entry's stored copy keeps its own
   * reference.
   */
  unboxCompositeKey(box: IrLocal, keyType: RhoType, kh: KeyHelperSet, dst: IrLocal, label: string): void {
    const boxDef = (kh.boxType as StructType).def;
    const members: { src: number; wasm: WasmVal }[] = [];
    const vsFields = groupTypeMembers(keyType)!;
    vsFields.forEach((slot: ValueStructMember, i: number) => {
      const m = this.newTemp(slot.type, `${label}.unbox`);
      this.emit({ k: "loadField", dst: m.index, local: box.index, offset: boxDef.fields[i]!.offset, wasm: wasmOf(slot.type) as WasmVal, heap: false });
      members.push({ src: m.index, wasm: wasmOf(slot.type) as WasmVal });
    });
    this.emit({ k: "groupInit", dst: dst.index, fields: members });
  }

  /**
   * The full composite-key staging one literal insertion shares: box (a
   * value struct's group), deep copy, cached hash, eq closure — the exact
   * sequence the `set` builtin's composite path spells, factored for the
   * literal lowerings that reach it from outside the builtin switch.
   */
  stageLitCompositeKey(
    kh: KeyHelperSet,
    keyType: RhoType | undefined,
    keyTemp: IrLocal,
    label: string,
  ): { clone: IrLocal; h: IrLocal; eq: IrLocal } | undefined {
    const staged = this.stageCompositeKey(keyType, keyTemp, label);
    if (staged === undefined) return undefined;
    const clone = this.stageCompositeClone(staged.key, kh, label);
    const { h, eq } = this.stageCompositeHashEq(staged.key, kh, label);
    return { clone, h, eq };
  }

  litKeyMode(t: RhoType | undefined): number {
    if (t !== undefined && t.kind === "prim" && t.name === "string") return 1;
    if (t !== undefined && t.kind === "bytes") return 2;
    return 0;
  }

  /**
   * Key arguments for the hash-table runtime, which takes every key as two
   * i32 params (lo, hi) — the same split lowerBuiltinCall performs for i64
   * (lo32/hi32), f32 (bits reinterpretation) and word-typed keys.
   */
  litKeyArgs(
    keyType: RhoType | undefined,
    keyLocal: IrLocal,
  ): { args: number[]; conv: (IrArgConv | undefined)[] } {
    if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "i64") {
      return { args: [keyLocal.index, keyLocal.index], conv: ["lo32", "hi32"] };
    }
    if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "f32") {
      const zero = this.emitConstI32(0, "keyHi");
      return { args: [keyLocal.index, zero.index], conv: ["f32bits", undefined] };
    }
    const zero = this.emitConstI32(0, "keyHi");
    return { args: [keyLocal.index, zero.index], conv: [undefined, undefined] };
  }

  /**
   * An array literal `[a, b, ...]`: `array_new` into `dst`, then one push per
   * element in written order. Each push dup's the array (the receiver's
   * ordinary read); rc-insert folds the dup+call into the borrowed `_b`
   * variant, so the sequence costs exactly what the equivalent
   * `array_new(); a.push(...)` statements cost. In a discarded position the
   * container is skipped and the elements evaluate for effect (the same law
   * lowerStructLit / lowerTupleExpr follow).
   *
   * The receiver read and the element value land in ONE pair of locals
   * hoisted above the loop, re-initialized every element — the exact shape a
   * `while` body's `t = a; push(t, v)` spells, so rc-insert's re-init drop
   * law already owns the balance. A group element's slot additionally
   * zero-fills its members every element (groupSlotFill's doc): a narrower
   * enum variant writes only its own span, and a reused slot must not hand
   * the insert the previous element's payload bits where a fresh temp's
   * zero-initialized word stood. A fresh temp pair per element instead
   * grows the function's declared wasm locals with the width (2 per element,
   * tens of thousands at the stress widths), and the host's baseline
   * compiler copies its whole cache state at every push's capacity-check
   * merge — first-call compile memory then grows with width squared, which
   * crossed multi-GiB around the ten-thousand-element widths the wide
   * literals legitimately reach. Reused slots make the declared local count
   * constant; the merge count stays linear and the host compiles any width
   * inside its normal budget.
   */
  lowerArrayLit(expr: ArrayLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    // A fixed-array literal (an array literal spelling under a `[T; N]`
    // expectation): NO allocation — the elements land in the destination
    // group's consecutive wasm locals, assembled by one `groupInit`. The
    // struct literal's written-order law extends here: every element
    // evaluates in WRITTEN order into its temp first, and the member list
    // assembles afterwards — `groupInit` addresses members by index, so the
    // assembly order carries no evaluation meaning (the law is pinned in the
    // value-struct lowering and holds identically here).
    if (isFixArray(type)) {
      if (dst === undefined) {
        for (const e of expr.elems) this.evalExpr(e, undefined);
        return;
      }
      // The repeat spelling `[v; N]`: the ONE value evaluates once into its
      // temps, and the member list assembles N copies of it — the same
      // written-order law with the sharing rule the literal spells: N slots,
      // one evaluation, N value copies.
      if (expr.repeat !== undefined) {
        const def = type.def;
        const members: { src: number; wasm: WasmVal }[] = [];
        const elemType = def.fields[0]?.type ?? ({ kind: "error" } as RhoType);
        const temp = this.evalToTemp(expr.elems[0]!, "arr.rep");
        if (temp === undefined) {
          // Error recovery: zero every member so the module stays valid.
          const all = valueStructMembers(def);
          for (let i = 0; i < expr.repeat.count; i++) {
            for (const m of all) {
              members.push({ src: this.emitZeroOf(m.wasm, "arr.zero.rep").index, wasm: m.wasm });
            }
          }
        } else {
          const perElem: { src: number; wasm: WasmVal }[] = [];
          this.pushGroupMembers(temp, elemType, perElem, "arr.rep");
          for (let i = 0; i < expr.repeat.count; i++) {
            members.push(...perElem);
          }
        }
        this.emit({ k: "groupInit", dst: dst.index, fields: members });
        return;
      }
      const def = type.def;
      const members: { src: number; wasm: WasmVal }[] = [];
      for (let i = 0; i < expr.elems.length; i++) {
        const span = valueStructFieldSpan(def, String(i));
        if (span === undefined || span.count === 0) {
          // A zero-width element (`[unit; N]`) contributes no member; its
          // expression still evaluates (for effect).
          this.evalExpr(expr.elems[i]!, undefined);
          continue;
        }
        const slot = def.fields[i];
        const elemType = slot !== undefined ? slot.type : ({ kind: "error" } as RhoType);
        const temp = this.evalToTemp(expr.elems[i]!, `arr.${i}`);
        if (temp === undefined) {
          // Error recovery (a rejected init): zero the element's members so
          // the emitted module stays valid.
          const all = valueStructMembers(def);
          for (let k = span.start; k < span.start + span.count; k++) {
            const m = all[k]!;
            members.push({ src: this.emitZeroOf(m.wasm, `arr.zero.${i}`).index, wasm: m.wasm });
          }
          continue;
        }
        this.pushGroupMembers(temp, elemType, members, `arr.${i}`);
      }
      this.emit({ k: "groupInit", dst: dst.index, fields: members });
      return;
    }
    const elem = type.kind === "array" ? type.elem : undefined;
    if (dst === undefined) {
      for (const e of expr.elems) this.evalExpr(e, undefined);
      return;
    }
    const elemHeap = elem !== undefined && isHeap(elem);
    const tag = this.emitConstI32(
      arrayElemTag(elem, elemHeap),
      "arrTag",
    );
    this.emitLiteralCall(dst, `rho_array_new${arrayElemSuffix(elem)}`, [tag.index]);
    // The hoisted pair (the why lives on the method's doc). Without the
    // element type — a refused literal's recovery — the per-element temp
    // shape stays: the module only has to stay valid there, never run.
    const recv = this.newTemp(type, "lit.recv");
    const elemSlot = elem !== undefined ? this.newTemp(elem, "lit.elem") : undefined;
    // A group element's slot needs its members zeroed before every
    // re-initialization: a narrower variant writes only its own span, so a
    // reused slot would hand the insert the previous element's payload bits
    // where a fresh temp's zero-initialized word stood. The zero temps
    // hoist with the slot — one per member, constant across the loop.
    const elemFill = elemSlot !== undefined ? this.groupSlotFill(elemSlot) : undefined;
    for (const e of expr.elems) {
      // The receiver read rides the same loadLocal shape a method call's
      // `a.push(v)` produces, so rc-insert's borrowed-call rewrite sees the
      // identical pair (load feeding a collection builtin) and folds it into
      // `rho_array_push_b` when the argument evaluation between the two is
      // provably innocent; otherwise it degrades to the ordinary dup+owned
      // call, which is equally correct.
      this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(type) as WasmVal });
      this.emitGroupSlotFill(elemFill);
      if (elemSlot === undefined || isUnitType(this.typeOf(e))) {
        // A unit element cannot occur against a known element type (the
        // checker unifies against it); evaluate for effect and drop the
        // receiver so the shape stays balanced.
        const value = elemSlot === undefined ? this.evalToTemp(e, "lit.elem") : undefined;
        if (isUnitType(this.typeOf(e))) this.evalExpr(e, undefined);
        if (value === undefined) {
          this.emit({ k: "drop", local: recv.index });
          continue;
        }
        const ubLit = unboxedArrayElem(elem);
        this.emitLiteralCall(
          undefined,
          ubLit !== undefined ? unboxedHelperName("push", ubLit.layout, false) : `rho_array_push${arrayElemSuffix(elem)}`,
          [recv.index, value.index],
          ubLit !== undefined ? [undefined, undefined] : [undefined, this.f32ArgConv(elem)],
        );
        continue;
      }
      this.evalExpr(e, elemSlot);
      const ubLit = unboxedArrayElem(elem);
      this.emitLiteralCall(
        undefined,
        ubLit !== undefined ? unboxedHelperName("push", ubLit.layout, false) : `rho_array_push${arrayElemSuffix(elem)}`,
        [recv.index, elemSlot.index],
        ubLit !== undefined ? [undefined, undefined] : [undefined, this.f32ArgConv(elem)],
      );
    }
  }

  /**
   * A map literal `{k: v, ...}`: `map_new` into `dst`, then one `set` per
   * entry in written order (later entries overwrite earlier ones for a
   * repeated key, exactly like the explicit calls). The dup-per-insert keeps
   * the receiver law identical to `m.set(k, v)`. Like the array literal, the
   * receiver read and the key/value values land in locals hoisted above the
   * loop and re-initialize every entry, so a wide literal's declared local
   * count stays constant and the host's baseline compiler never meets a
   * merge-per-entry over a width-proportional cache state.
   */
  lowerMapLit(expr: MapLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    const key = type.kind === "map" ? type.key : undefined;
    const val = type.kind === "map" ? type.val : undefined;
    if (dst === undefined) {
      for (const entry of expr.entries) {
        this.evalExpr(entry.key, undefined);
        this.evalExpr(entry.value, undefined);
      }
      return;
    }
    const kh = this.check.keyHelpers?.get(key !== undefined ? typeName(key) : "");
    const kHeap = key !== undefined && (kh !== undefined || isHeap(key));
    const vHeap = val !== undefined && isHeap(val);
    const tagVal =
      kHeap && vHeap
        ? MAP_KVHEAP_TYPE_TAG
        : kHeap
          ? MAP_KHEAP_TYPE_TAG
          : vHeap
            ? MAP_VHEAP_TYPE_TAG
            : MAP_TYPE_TAG;
    const tag = this.emitConstI32(tagVal, "mapTag");
    this.emitLiteralCall(dst, `rho_map_new${wideSlotSuffix(val)}`, [tag.index]);
    // The hoisted trio (the why lives on the method's doc). A refused
    // literal's recovery (no key/value type) keeps the per-entry temps.
    const recv = this.newTemp(type, "lit.recv");
    const keySlot = key !== undefined ? this.newTemp(key, "lit.key") : undefined;
    const valSlot = val !== undefined ? this.newTemp(val, "lit.val") : undefined;
    // The group fills (the why lives on groupSlotFill's doc): a narrower
    // enum variant must not leave a reused key or value slot carrying the
    // previous entry's payload bits into its set call.
    const keyFill = keySlot !== undefined ? this.groupSlotFill(keySlot) : undefined;
    const valFill = valSlot !== undefined ? this.groupSlotFill(valSlot) : undefined;
    for (const entry of expr.entries) {
      this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(type) as WasmVal });
      this.emitGroupSlotFill(keyFill);
      this.emitGroupSlotFill(valFill);
      let keyTemp = keySlot;
      if (keyTemp === undefined) keyTemp = this.evalToTemp(entry.key, "lit.key");
      else this.evalExpr(entry.key, keyTemp);
      let value = valSlot;
      if (value === undefined) value = this.evalToTemp(entry.value, "lit.val");
      else this.evalExpr(entry.value, value);
      if (keyTemp === undefined || value === undefined) continue; // error recovery
      // A composite key stages exactly like the `set` builtin: box (a value
      // struct's group), deep copy, hash, eq closure — then the `_c` call.
      const staged =
        kh !== undefined
          ? this.stageLitCompositeKey(kh, key, keyTemp, "lit")
          : undefined;
      if (staged !== undefined) {
        const vHeapFlag = this.emitConstI32(vHeap ? 1 : 0, "vHeap");
        this.emitLiteralCall(
          undefined,
          `rho_map_set${mapValueSuffix(val)}_c`,
          [recv.index, staged.clone.index, staged.h.index, staged.eq.index, value.index, vHeapFlag.index],
          [undefined, undefined, undefined, undefined, this.f32ArgConv(val), undefined],
        );
        continue;
      }
      const keyArgs = this.litKeyArgs(key, keyTemp);
      const kStr = this.emitConstI32(this.litKeyMode(key), "kStr");
      const kHeapFlag = this.emitConstI32(kHeap ? 1 : 0, "kHeap");
      const vHeapFlag = this.emitConstI32(vHeap ? 1 : 0, "vHeap");
      this.emitLiteralCall(
        undefined,
        `rho_map_set${mapValueSuffix(val)}`,
        [
          recv.index,
          ...keyArgs.args,
          value.index,
          kStr.index,
          kHeapFlag.index,
          vHeapFlag.index,
        ],
        [undefined, ...keyArgs.conv, this.f32ArgConv(val), undefined, undefined, undefined, undefined],
      );
    }
  }

  /**
   * A set literal `{a, b, ...}`: `set_new` into `dst`, then one `add` per
   * element in written order (repeats are the set's own no-op, same as the
   * explicit calls). The dup-per-insert keeps the receiver law identical to
   * `s.add(v)`. The receiver read and the element value land in locals
   * hoisted above the loop, re-initialized every element — the same constant
   * declared-local count the array literal's hoisted pair buys.
   */
  lowerSetLit(expr: SetLitExpr, dst: IrLocal | undefined): void {
    const type = this.typeOf(expr);
    const elem = type.kind === "set" ? type.elem : undefined;
    if (dst === undefined) {
      for (const e of expr.elems) this.evalExpr(e, undefined);
      return;
    }
    const kh = this.compositeKeyHelpers(elem);
    const tag = this.emitConstI32(kh !== undefined || (elem !== undefined && isHeap(elem)) ? SET_HEAP_TYPE_TAG : SET_TYPE_TAG, "setTag");
    this.emitLiteralCall(dst, "rho_set_new", [tag.index]);
    // The hoisted pair (the why lives on lowerArrayLit's doc). A refused
    // literal's recovery (no element type) keeps the per-element temps.
    const recv = this.newTemp(type, "lit.recv");
    const elemSlot = elem !== undefined ? this.newTemp(elem, "lit.elem") : undefined;
    // The group fill (the why lives on groupSlotFill's doc) — same law as
    // the array literal's element slot.
    const elemFill = elemSlot !== undefined ? this.groupSlotFill(elemSlot) : undefined;
    for (const e of expr.elems) {
      this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(type) as WasmVal });
      this.emitGroupSlotFill(elemFill);
      let value = elemSlot;
      if (value === undefined) value = this.evalToTemp(e, "lit.elem");
      else this.evalExpr(e, value);
      if (value === undefined) continue; // error recovery
      const staged = kh !== undefined ? this.stageLitCompositeKey(kh, elem, value, "lit") : undefined;
      if (staged !== undefined) {
        this.emitLiteralCall(undefined, "rho_set_add_c", [
          recv.index,
          staged.clone.index,
          staged.h.index,
          staged.eq.index,
        ]);
        continue;
      }
      const keyArgs = this.litKeyArgs(elem, value);
      const eStr = this.emitConstI32(this.litKeyMode(elem), "eStr");
      const eHeap = this.emitConstI32(elem !== undefined && isHeap(elem) ? 1 : 0, "eHeap");
      this.emitLiteralCall(
        undefined,
        "rho_set_add",
        [recv.index, ...keyArgs.args, eStr.index, eHeap.index],
        [undefined, ...keyArgs.conv, undefined, undefined],
      );
    }
  }
};
}
