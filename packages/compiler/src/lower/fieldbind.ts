// The field-path element-access binding: the lowering half of the
// field-path tax's cure.
//
// THE TAX. An element access whose receiver is a struct field path inside a
// hot loop (`y.data[i]`) lowered through the ordinary expression walk: every
// access evaluated the path into a fresh OWNED temp (one `loadField` plus
// the retain the owned read carries), and the element call took the OWNED
// runtime twin — per access one retain, one release (the twin's receiver
// drop, a real `rho_drop` call), and none of the loop-invariant treatment
// the passes give a binding's register (hoisted header words,
// strength-reduced addressing). The same access through a local binding of
// the field (`let yv = y.data; yv[i]`) rides the binding's own reference:
// the calls take the borrowed twins and the loop passes hoist everything the
// spelling can prove. The reference record measured the gap at ~5.4x
// read-write / ~3.0x read-only (lab/results/numerics-reference.json), and it
// is purely a lowering artifact: the field slot already holds the reference
// the access needs, exactly like a binding does.
//
// THE CURE. The tax lives where the loop lives, so the binding does too: a
// loop whose body indexes through a field path of a PLACE binds that path
// ONCE into a loop-preheader BINDING — a declared row (one `declareLocal`)
// initialized by the `&place.field`-equivalent borrowed chain a mut call's
// receiver walks (one borrowed read per hop, no dup, no drop; the field slot
// keeps its reference and the accesses ride the OWNER object's lifetime).
// The declared row is the local-binding spelling's own shape, so rc-insert's
// declareLocal law (borrowed init in, borrowed view out) and the substrate's
// value facts (a heap row's carrier is a heap value) read the binding the
// same way they read `let yv = y.data` — and every element access in the
// loop whose receiver is that path lowers against the binding's register:
// the indexed access exactly as the access through a local binding lowers,
// with no retain or release around the path walk and no helper call the
// local spelling would not make (the sites call the borrowed runtime twins
// by name — the same bodies the local spelling's sites ride after
// rc-insert's rename). The downstream passes (hoist, strength reduction)
// see a heap binding in the receiver position, so the cured spelling
// converges to the local spelling's instruction sequence modulo the field
// load itself.
//
// THE PROOF. The binding is sound when the loop cannot move what it names.
// One walk over the loop's condition expressions and body collects:
//   - the candidate paths: a receiver chain rooted at a plain frame local
//     (`lookupEntry` names no capture and no cell — a boxed binding can be
//     reassigned by a closure's call, which no scan can see), every hop a
//     field of a heap struct, the final field `Array[T]`- or `Bytes`-typed
//     (the element surfaces this binder serves); the site a BUILTIN read or
//     write (`impl Index` sites lower as user calls and keep their own
//     receiver laws);
//   - the movers: every assignment in the loop (nested statements, defer
//     actions and closure bodies included) whose written slot's type can
//     alias any prefix of a candidate chain — the chain's root struct, the
//     intermediate hops' structs, or the final array/bytes type. Aliasing is
//     never absent: a write through ANY binding of the same type may be a
//     write through the candidate's own slot, and a released slot frees the
//     array a borrowed binding reads;
//   - the call events: every call's argument and receiver types. A callee
//     handed a value of a candidate-aliasing type can store through it
//     (`p.data = other` inside the callee) — the same free the movers make,
//     one frame away.
// A candidate is bound only when no mover and no call event can touch any
// prefix of it. Otherwise the access keeps the ordinary owned lowering:
// semantically identical, only slower — conservatism costs traffic, never
// soundness. Between two accesses of a bound path nothing can free the
// array (no mover, no dangerous call), so the borrowed binding stays valid
// for the loop's whole extent; a bounds trap inside an access kills the
// instance, so the disqualification law needs no trap reasoning. The binder
// never changes the LANGUAGE: nothing is refused, nothing frozen — a shape
// the scan cannot prove keeps today's code path.
//
// WRITTEN ONCE. This file holds the whole cure: the scan, the binding
// emission (through `evalBorrowedReceiver`, the same walk a mut call's
// receiver uses) and the access-site lookup. No IR pass grows a shape
// matcher — the downstream passes see an ordinary borrowed-receiver site
// and apply their standing laws.

import type { BlockExpr, Expr, FieldExpr, IndexExpr, Stmt } from "../ast.js";
import type { IrLocal } from "../ir.js";
import type { LowererCtor } from "./core.js";
import {
  ArrayType,
  MapType,
  RhoType,
  SetType,
  StructType,
  fieldAt,
} from "../types.js";
import { unboxedArrayElem } from "./shared.js";

/**
 * One bound path: the IR local holding the borrowed field reference (the
 * preheader walk's answer) and the root frame local it was read from. The
 * root rides the record so an access site can refuse the binding when the
 * name it sees resolves elsewhere — an inner `let` shadowing the root reads
 * a different object and must not ride the outer path's binding.
 */
interface FieldPathBind {
  local: IrLocal;
  root: IrLocal;
}

/** One candidate chain: the root binding plus every hop's alias keys. */
interface FieldPathCandidate {
  root: IrLocal;
  /** The alias keys of every prefix: the root's type, each hop's parent, the final field. */
  chainKeys: string[];
}

/**
 * The chain's identity: the root local's index plus each hop's field name.
 * Every receiver node spelling the same chain shares one binding — the
 * reference the preheader loads once serves all of them, exactly the one
 * binding `let yv = place.field` makes for every access through `yv`.
 */
function chainKeyOf(root: IrLocal, names: string[]): string {
  return `${root.index}:${names.join(".")}`;
}

export function WithFieldPathBinding<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  /**
   * Innermost last: the active loops' binding maps, one per loop whose body
   * is being lowered, keyed by the chain's identity (root local index plus
   * hop names — every spelling of one path shares the binding). An access
   * site checks the innermost scope first and walks outward — a node was
   * collected only by loops containing it, so the first hit is the innermost
   * loop that QUALIFIED for that path (a nested loop that disqualified falls
   * through to an enclosing loop's binding, whose proof covers the nested
   * body a fortiori — the enclosing scan descended into the nested
   * statements to gather its hazards).
   */
  fieldPathBindScopes: Map<string, FieldPathBind>[] = [];

  /**
   * Bind the loop's field-path receivers: scan the condition expressions and
   * the body, emit each qualifying path's borrowed walk into the CURRENT
   * (enclosing) instruction list — the loop's preheader, because the caller
   * emits the `while` itself only after this returns — and push the scope
   * the body's access sites read. Pair every call with
   * `unbindLoopFieldPaths`.
   */
  bindLoopFieldPaths(extraExprs: Expr[], block: BlockExpr): void {
    // The A/B switch's off value (the field-path tax's baseline side): no scan,
    // no binding, no scope — every access keeps the ordinary owned lowering
    // and the bound-receiver sites' lookups answer undefined (the scopes
    // stay empty, so the paired pop is a no-op).
    if (!this.fieldPathBind) return;
    const candidates = new Map<string, { candidate: FieldPathCandidate; recv: Expr }>();
    const moverKeys = new Set<string>();
    const callArgKeys = new Set<string>();

    // The receiver chain's shape: a plain frame local root, heap-struct field
    // hops only, an Array/Bytes-typed final field. `undefined` for every
    // chain the binder does not serve (index steps, value structs, view and
    // fixed-array members, captures, cells — those keep the ordinary
    // lowering).
    const chainOf = (recv: Expr): { candidate: FieldPathCandidate; key: string } | undefined => {
      const hopNodes: FieldExpr[] = [];
      let object = recv;
      while (object.kind === "FieldExpr") {
        hopNodes.unshift(object);
        object = object.object;
        if (hopNodes.length > 16) return undefined; // depth-bounded: no path needs more
      }
      if (object.kind !== "IdentExpr") return undefined;
      const entry = this.lookupEntry(object.name);
      if (entry === undefined || "capture" in entry || "cell" in entry) return undefined;
      const root = entry as IrLocal;
      if (root.wasm === "none") return undefined;
      if (hopNodes.length === 0) return undefined; // a bare local receiver keeps its own machinery
      const keys: string[] = [];
      let t = this.typeOf(object);
      for (let i = 0; i < hopNodes.length; i++) {
        keys.push(aliasKeyOf(t));
        if (t.kind !== "struct" || t.def.value === true) return undefined;
        if (t.def.fixArray !== undefined || t.def.slice !== undefined) return undefined;
        const field = fieldAt(t.def, hopNodes[i]!.field);
        if (field === undefined || field.size === 0) return undefined;
        t = field.type;
      }
      if (t.kind !== "array" && t.kind !== "bytes") return undefined;
      if (t.kind === "array" && unboxedArrayElem((t as ArrayType).elem) !== undefined) {
        return undefined; // the unboxed twin's reads keep their own receiver laws
      }
      keys.push(aliasKeyOf(t));
      const key = chainKeyOf(root, hopNodes.map((h) => h.field));
      return { candidate: { root, chainKeys: keys }, key };
    };

    // Whether this IndexExpr is a BUILTIN array/bytes read (a user `impl
    // Index` site lowers as a call and keeps its own receiver discipline).
    const isBuiltinRead = (expr: IndexExpr): boolean => {
      if (this.check.userIndexCalls.has(expr)) return false;
      const t = this.typeOf(expr.object);
      return t.kind === "array" || t.kind === "bytes";
    };

    const collectCandidate = (recv: Expr): void => {
      const chain = chainOf(recv);
      if (chain !== undefined) candidates.set(chain.key, { candidate: chain.candidate, recv });
    };

    // The walk. Candidates and hazards gather in one traversal; the judgment
    // runs after, against the complete hazard sets.
    const visitExpr = (expr: Expr): void => {
      switch (expr.kind) {
        case "IndexExpr": {
          if (isBuiltinRead(expr)) collectCandidate(expr.object);
          visitExpr(expr.object);
          for (const idx of expr.indices) visitExpr(idx);
          break;
        }
        case "CallExpr": {
          // The callee's receiver (a method call) and every argument are
          // values the callee can reach: their types join the hazard keys
          // before the arguments walk for their own hazards.
          if (expr.callee.kind === "FieldExpr") {
            callArgKeys.add(aliasKeyOf(this.typeOf(expr.callee.object)));
            visitExpr(expr.callee.object);
          } else {
            visitExpr(expr.callee);
          }
          for (const arg of expr.args) {
            callArgKeys.add(aliasKeyOf(this.typeOf(arg)));
            visitExpr(arg);
          }
          break;
        }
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
            if (expr.elseBranch.kind === "IfExpr") visitExpr(expr.elseBranch);
            else visitBlock(expr.elseBranch);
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
          // Conservative: the closure body runs whenever some call in the
          // loop reaches it, and its assignments move what they name. The
          // checker boxes a captured `mut` root (the root law refuses it),
          // so this walk only ever adds hazards through OTHER bindings of
          // the same types.
          visitBlock(expr.body);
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
        case "SliceExpr":
          visitExpr(expr.object);
          // An open slice bound desugars to 0 or the receiver's length
          // upstream; there is no user expression to walk for it.
          if (expr.start !== undefined) {
            visitExpr(expr.start);
          }
          if (expr.end !== undefined) {
            visitExpr(expr.end);
          }
          break;
        case "TryExpr":
          visitExpr(expr.expr);
          break;
        case "AwaitExpr":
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
        case "SpreadExpr":
          visitExpr(expr.expr);
          break;
        case "ComptimeExpr":
          visitExpr(expr.expr);
          break;
        default:
          break;
      }
    };

    const visitStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "AssignStmt": {
          // The mover record: the WRITTEN SLOT's type — the assignment
          // releases that slot's old value, and a released value may be the
          // array a bound path reads (or the struct a bound chain walks).
          // For a plain write the value's own type names the slot (the
          // checker refused every mismatch); a compound form's operand type
          // is the slot's own type (the operator-trait impl's operand law).
          // The value walks first so its own hazards land regardless.
          visitExpr(stmt.value);
          moverKeys.add(aliasKeyOf(this.typeOf(stmt.value)));
          if (stmt.target.kind === "IndexTarget") {
            // The element slot's old value: the receiver's element type.
            const recvType = this.typeOf(stmt.target.object);
            if (recvType.kind === "array") moverKeys.add(aliasKeyOf(recvType.elem));
            else if (recvType.kind === "map") moverKeys.add(aliasKeyOf(recvType.val));
            else if (recvType.kind === "set") moverKeys.add(aliasKeyOf(recvType.elem));
            for (const idx of stmt.target.indices) visitExpr(idx);
            visitExpr(stmt.target.object);
            // The write's own receiver is a candidate like a read's: a
            // BUILTIN index write (`y.data[i] = v`) lowers through the same
            // bound-receiver shape; an `impl Index` write lowers as a call
            // and keeps its own laws.
            if (
              !this.check.userIndexAssignCalls.has(stmt) &&
              (recvType.kind === "array" || recvType.kind === "bytes")
            ) {
              collectCandidate(stmt.target.object);
            }
          } else if (stmt.target.kind === "FieldTarget") {
            // A field write releases the field slot's old value (and stores
            // through the parent object): the field's own type is the
            // hazard.
            const fieldTarget = stmt.target;
            const parentType = this.typeOf(fieldTarget.object);
            if (parentType.kind === "struct") {
              const field = fieldAt(parentType.def, fieldTarget.field);
              if (field !== undefined) moverKeys.add(aliasKeyOf(field.type));
            }
            visitExpr(fieldTarget.object);
          }
          break;
        }
        case "LetStmt":
          visitExpr(stmt.init);
          if (stmt.elseBlock !== undefined) visitBlock(stmt.elseBlock);
          break;
        case "WhileStmt":
          visitExpr(stmt.cond);
          visitBlock(stmt.body);
          break;
        case "ForStmt":
          if (stmt.iterable.kind === "range") {
            // The checker refuses unset for-head endpoints (E0207), so both
            // are present by lowering time; the type stays optional for the
            // value spellings that refuse earlier.
            if (stmt.iterable.start !== undefined) {
              visitExpr(stmt.iterable.start);
            }
            if (stmt.iterable.end !== undefined) {
              visitExpr(stmt.iterable.end);
            }
          } else {
            visitExpr(stmt.iterable.expr);
          }
          if (stmt.second !== undefined) {
            if (stmt.second.iterable.kind === "range") {
              if (stmt.second.iterable.start !== undefined) {
                visitExpr(stmt.second.iterable.start);
              }
              if (stmt.second.iterable.end !== undefined) {
                visitExpr(stmt.second.iterable.end);
              }
            } else {
              visitExpr(stmt.second.iterable.expr);
            }
          }
          visitBlock(stmt.body);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
        case "BreakStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
        case "ContinueStmt":
          break;
        case "DeferStmt":
          // The action replays at the block's exits — for a defer inside the
          // loop body that is per iteration. Its statements walk like the
          // body's own.
          visitStmt(stmt.stmt);
          break;
        case "ExprStmt":
          visitExpr(stmt.expr);
          break;
      }
    };

    const visitBlock = (b: BlockExpr): void => {
      for (const stmt of b.stmts) visitStmt(stmt);
      if (b.tail !== undefined) visitExpr(b.tail);
    };

    for (const expr of extraExprs) visitExpr(expr);
    visitBlock(block);

    // Judge, emit, register. A candidate already bound by an enclosing loop
    // reuses that binding (the enclosing proof covers this body a fortiori —
    // the enclosing scan descended into every nested statement to gather its
    // hazards).
    const binds = new Map<string, FieldPathBind>();
    for (const [key, { candidate, recv }] of candidates) {
      const existing = this.boundFieldReceiverPath(recv);
      if (existing !== undefined) {
        binds.set(key, existing);
        continue;
      }
      let qualified = true;
      for (const hazard of candidate.chainKeys) {
        if (moverKeys.has(hazard) || callArgKeys.has(hazard)) {
          qualified = false;
          break;
        }
      }
      if (!qualified) continue;
      // The binding emission: the borrowed walk (root borrowed read, one
      // borrowed field load per hop), exactly the chain a mut call's
      // receiver walks — no dup, no drop — bound into a DECLARED row (one
      // `declareLocal` whose init is the walk's answer). The declared row is
      // the local-binding spelling's own shape (`let yv = y.data`): a named
      // slot the loop passes' receiver questions read as a heap binding, so
      // the hoisted header words, the strength-reduced addressing and the
      // borrowed runtime twins — every standing treatment a local binding's
      // register rides — apply to the bound path unchanged. The row is a
      // VIEW, not an owner: the init is the borrowed read (rc-insert's
      // declareLocal law inherits the init's borrowed state — no frame-end
      // drop, alive at exit by design), and the view's validity across the
      // loop is the scan's own proof above — the same proof the sites'
      // borrowed reads already ride. A refusal (a shape the walk does not
      // serve) keeps the ordinary lowering.
      const walked = this.evalBorrowedReceiver(recv);
      if (walked === undefined) continue;
      const walkedLocal = this.locals[walked]!;
      const row = this.makeLocal(walkedLocal.type, undefined, false, false);
      this.emit({ k: "declareLocal", local: row.index, init: walked });
      binds.set(key, { local: row, root: candidate.root });
    }
    if (binds.size > 0) this.fieldPathBindScopes.push(binds);
  }

  /** Pop the binding scope (pair with `bindLoopFieldPaths`). */
  unbindLoopFieldPaths(): void {
    this.fieldPathBindScopes.pop();
  }

  /**
   * The binding for an element access's receiver path — innermost scope
   * first — or undefined when the path is not bound (the ordinary owned
   * lowering applies). The shadow check: the root name must still resolve to
   * the recorded frame local; a same-named inner `let` resolves to its own
   * local and refuses the outer path's binding.
   */
  boundFieldReceiverPath(recv: Expr): FieldPathBind | undefined {
    if (this.fieldPathBindScopes.length === 0) return undefined;
    const key = this.fieldPathChainKey(recv);
    if (key === undefined) return undefined;
    for (let i = this.fieldPathBindScopes.length - 1; i >= 0; i--) {
      const bind = this.fieldPathBindScopes[i]!.get(key);
      if (bind !== undefined) {
        const name = this.rootNameOf(recv);
        const entry = name !== "" ? this.lookupEntry(name) : undefined;
        if (entry === undefined || "capture" in entry || "cell" in entry) return undefined;
        if ((entry as IrLocal).index !== bind.root.index) return undefined;
        return bind;
      }
    }
    return undefined;
  }

  /**
   * The chain identity of a receiver node — root local index plus the hop
   * names — when the node spells a bindable chain, else undefined. The
   * lookup never runs the full candidate shape (the hop types matter only
   * at collection time); a root that resolves nowhere refuses.
   */
  fieldPathChainKey(recv: Expr): string | undefined {
    const names: string[] = [];
    let object = recv;
    while (object.kind === "FieldExpr") {
      names.unshift(object.field);
      object = object.object;
      if (names.length > 16) return undefined;
    }
    if (object.kind !== "IdentExpr" || names.length === 0) return undefined;
    const entry = this.lookupEntry(object.name);
    if (entry === undefined || "capture" in entry || "cell" in entry) return undefined;
    const root = entry as IrLocal;
    if (root.wasm === "none") return undefined;
    return chainKeyOf(root, names);
  }

  /** The chain's root identifier's name (the receiver is a collected chain). */
  rootNameOf(recv: Expr): string {
    let object = recv;
    while (object.kind === "FieldExpr") object = object.object;
    return object.kind === "IdentExpr" ? object.name : "";
  }
};
}

/**
 * The conservative alias key of a type: two keys are EQUAL only when values
 * of the types may name the same object. Everything the scan cannot
 * enumerate (the error kind, a generic parameter's placeholder, anything
 * newer) collapses to the wildcard that matches everything — the
 * conservative direction, so a hazard the scan cannot name still
 * disqualifies. Distinct representations never match: a slice view
 * (a three-word group) cannot alias an Array object, a fixed array is a
 * group, prim names are exact.
 */
function aliasKeyOf(type: RhoType): string {
  switch (type.kind) {
    case "prim":
      return `p:${type.name}`;
    case "bytes":
      return "bytes";
    case "array":
      return `[${aliasKeyOf(type.elem)}]`;
    case "struct": {
      if (type.def.fixArray !== undefined) return `fa:${type.def.typeId}`;
      if (type.def.slice !== undefined) return `sl:${aliasKeyOf(type.def.slice.elem)}`;
      return `t${type.def.typeId}`;
    }
    case "enum":
      return `t${type.def.typeId}`;
    case "handle":
      return `h:${type.def.name}`;
    case "weak":
      return `w:${aliasKeyOf(type.inner)}`;
    case "map":
      return `m{${aliasKeyOf(type.key)}->${aliasKeyOf(type.val)}}`;
    case "set":
      return `s{${aliasKeyOf(type.elem)}}`;
    case "fn":
      return `f(${type.params.map(aliasKeyOf).join(",")})->${aliasKeyOf(type.ret)}`;
    case "dyn":
      return `d:${type.traitName}`;
    default:
      return "*"; // error, placeholders, anything newer: match everything
  }
}
