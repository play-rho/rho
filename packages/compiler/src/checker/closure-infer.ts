// The type checker, closure parameter inference without an expected fn type:
// the light `fn(a, b) => expr` form checked where no fn type is known derives
// each bare parameter's type from the body's own uses. Checker members live in
// a mixin so `closures.ts` stays the closure forms' home.

import {
  ArrayLitExpr,
  AssignStmt,
  BinaryExpr,
  BlockExpr,
  CallExpr,
  CastExpr,
  ClosureExpr,
  DeferStmt,
  DestructurePattern,
  Expr,
  FieldExpr,
  ForStmt,
  IdentExpr,
  IfExpr,
  IndexExpr,
  ForIterable,
  RangeExpr,
  InterpStringExpr,
  LetStmt,
  LoopExpr,
  MapLitExpr,
  MatchArm,
  MatchExpr,
  Pattern,
  SetLitExpr,
  SliceExpr,
  SpreadExpr,
  Stmt,
  StructLitExpr,
  TryExpr,
  TupleExpr,
  UnaryExpr,
  WhileStmt,
} from "../ast.js";
import { RHO_BUILTIN_METHODS } from "../builtins-doc.js";
import { Span } from "../span.js";
import { FnSignature, RhoType, typeName, typesEqual } from "../types.js";
import type { CheckerCtor, LocalVar } from "./core.js";

interface ParamInference {
  /** Singleton pins the body's typed uses contributed, in walk order. */
  constraints: { type: RhoType; desc: string; span: Span }[];
  /** The method names the body calls on the bare parameter as a receiver. */
  receivers: { method: string; span: Span }[];
}

interface MoveSnapshot {
  binding: LocalVar;
  moved: boolean;
  movedKind?: "closure" | "slice" | "await";
  movedBy?: Expr;
}

export function WithClosureInference<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * One closure-inference refusal: counted and indexed as a WALL — the
   * closure's own honest answer, never the carrying call's refusal — so the
   * open-expectation keying (`refusingCallCovers`) keeps a sibling closure's
   * own answer firing and a refused call's primary owning the root cause.
   * Only a diagnostic that entered the list indexes (the limit may drop the
   * push; the counter still rose).
   */
  wallRefusal(message: string, span: Span, notes?: { span: Span; message: string }[]): void {
    this.closureWallCount++;
    const wallIndex = this.diagnostics.length;
    const diag = this.error(message, span, "E0228");
    if (this.diagnostics.length > wallIndex) {
      this.closureWallDiagnostics.add(wallIndex);
      if (diag !== undefined && notes !== undefined) {
        for (const note of notes) this.noteOn(diag, note.span, note.message);
      }
    }
  }
  /**
   * Infer the bare parameters of a light closure checked with NO expected fn
   * type. Every use of a parameter must agree on one type; the shapes that
   * can pin one:
   *
   * - a binary or comparison operand beside an operand whose type the body
   *   already names (`x * 2` pins `i32` — the literal's own default);
   * - the parameter as a method-call receiver: the concrete builtin surfaces
   *   that carry the method race in the builtins table's order, and the
   *   first one under which every method the body calls on the parameter
   *   exists takes it (`s.len()` pins `string`);
   * - the tail expression's own type, which pins the closure's return (the
   *   ordinary body check answers it once the parameters stand).
   *
   * A disagreement — two uses naming two types — is one error naming both
   * uses. A parameter nothing pins keeps the pointed wall, and the closure's
   * body never checks, so the wall is the closure's one diagnostic. The
   * expected-type path (a closure passed to a typed parameter) is unchanged.
   *
   * Returns the resolved parameter list, or undefined when the closure
   * refused (the diagnostic is already on the tape; the caller answers the
   * error type and the body never checks).
   */
  inferLightClosureParams(expr: ClosureExpr): FnSignature["params"] | undefined {
    const bare = new Map<string, ParamInference>();
    for (const param of expr.params) {
      // A duplicate name already refuses (E0229, the caller's loop); the
      // inference reads the first spelling so the walk stays total.
      if (param.type.kind === "ErrorType" && !bare.has(param.name)) {
        bare.set(param.name, { constraints: [], receivers: [] });
      }
    }
    if (bare.size > 0 && expr.light !== undefined) {
      this.walkClosureParamUses(expr.light.body, bare, new Set());
    }

    const pinned = new Map<string, RhoType>();
    for (const [name, state] of bare) {
      let pin: RhoType | undefined;
      let conflict: { type: RhoType; desc: string; span: Span } | undefined;
      for (const constraint of state.constraints) {
        if (pin === undefined) {
          pin = constraint.type;
          continue;
        }
        if (!typesEqual(pin, constraint.type)) {
          conflict = constraint;
          break;
        }
      }
      if (conflict !== undefined) {
        const first = state.constraints[0]!;
        this.wallRefusal(
          `closure parameter '${name}' is pinned to two different types by its body — '${typeName(first.type)}' (${first.desc}) and '${typeName(conflict.type)}' (${conflict.desc}); make every use of '${name}' agree, or write the typed form 'fn(${name}: T) -> R { ... }'`,
          expr.span,
          [
            { span: first.span, message: `pinned to '${typeName(first.type)}' — ${first.desc}` },
            { span: conflict.span, message: `pinned to '${typeName(conflict.type)}' — ${conflict.desc}` },
          ],
        );
        return undefined;
      }
      if (pin !== undefined) {
        pinned.set(name, pin);
        continue;
      }
      if (state.receivers.length > 0) {
        const race = this.receiverRace(state.receivers.map((r) => r.method));
        if (race.length === 0) {
          const methods = [...new Set(state.receivers.map((r) => `'${r.method}()'`))].join(" and ");
          this.wallRefusal(
            `closure parameter '${name}' has nothing to pin its type — no builtin type carries ${methods} the way the body calls it on '${name}'; write the typed form 'fn(${name}: T) -> R { ... }'`,
            expr.span,
          );
          return undefined;
        }
        pinned.set(name, race[0]!);
        continue;
      }
      this.wallRefusal(
        `closure parameter '${name}' has nothing to pin its type — no use in the body gives it a type; write the typed form 'fn(${name}: T) -> R { ... }' or bind the closure where a fn type is expected`,
        expr.span,
      );
      return undefined;
    }

    return expr.params.map((param) => ({
      name: param.name,
      type:
        param.type.kind === "ErrorType"
          ? pinned.get(param.name) ?? { kind: "error" }
          : this.resolveTypeExpr(param.type),
      nameSpan: param.nameSpan,
      ...(param.mutBinding === true ? { mutBinding: true } : {}),
    }));
  }

  /**
   * The receiver race: the concrete builtin surfaces (the builtins table's
   * own row order — `string` before `Bytes`, so `s.len()` reads `string`)
   * that carry EVERY method the body calls on the parameter, intersected
   * across the method set. The first survivor is the parameter's type.
   * Generic surfaces sit out: their type arguments cannot be named from the
   * closure alone, so a collection receiver keeps the pointed wall and the
   * typed form spells the intent.
   */
  receiverRace(methods: string[]): RhoType[] {
    const unique = [...new Set(methods)];
    let race: RhoType[] | undefined;
    for (const method of unique) {
      const carriers: RhoType[] = [];
      for (const surface of RHO_BUILTIN_METHODS) {
        if (surface.typeParams.length !== 0) continue;
        if (!surface.methods.some((m) => m.name === method)) continue;
        const t = this.receiverSurfaceType(surface.type);
        if (t.kind !== "error") carriers.push(t);
      }
      if (race === undefined) {
        race = carriers;
      } else {
        race = race.filter((t) => carriers.some((c) => typesEqual(c, t)));
      }
      if (race.length === 0) return [];
    }
    return race ?? [];
  }

  /** The RhoType of one concrete builtin surface row. */
  receiverSurfaceType(name: string): RhoType {
    switch (name) {
      case "string":
        return this.ctx.string;
      case "Bytes":
        return this.ctx.bytes;
      case "i32":
        return this.ctx.i32;
      case "i64":
        return this.ctx.i64;
      case "f32":
        return this.ctx.f32;
      case "f64":
        return this.ctx.f64;
      default:
        return { kind: "error" };
    }
  }

  /**
   * The body walk: collects the constraint shapes per bare parameter.
   * `shadowed` carries the names nested scopes have taken over — a nested
   * closure's parameters, a block's `let`, a match arm's bindings, a loop's
   * element bindings — so an inner shadowed use never pins the outer
   * parameter. The walk itself checks nothing; the constraint sites hand the
   * OTHER operand to `probeOperandType`, the one place a check runs.
   */
  walkClosureParamUses(
    expr: Expr,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): void {
    switch (expr.kind) {
      case "BinaryExpr": {
        const node = expr as BinaryExpr;
        // A shift's count never pins its left operand (any int converts) and
        // the left never pins the count — the operator law widens both ways.
        if (node.op !== "<<" && node.op !== ">>") {
          this.noteOperandConstraint(node.left, node.right, "left", node.op, bare, shadowed);
          this.noteOperandConstraint(node.right, node.left, "right", node.op, bare, shadowed);
        }
        this.walkClosureParamUses(node.left, bare, shadowed);
        this.walkClosureParamUses(node.right, bare, shadowed);
        return;
      }
      case "CallExpr": {
        const node = expr as CallExpr;
        const callee = node.callee;
        if (callee.kind === "FieldExpr" && (callee as FieldExpr).object.kind === "IdentExpr") {
          const head = (callee as FieldExpr).object as IdentExpr;
          if (bare.has(head.name) && !shadowed.has(head.name)) {
            bare.get(head.name)!.receivers.push({
              method: (callee as FieldExpr).field,
              span: node.span,
            });
            // The receiver IS the parameter; only the arguments can carry
            // further uses.
            for (const arg of node.args) this.walkClosureParamUses(arg, bare, shadowed);
            return;
          }
        }
        // The parser spells a method call on a bare head as one path
        // (`s.len()` — a two-segment PathExpr the checker desugars into the
        // field chain): the head is the parameter, the last segment the
        // method. A longer chain reads through a field of the parameter
        // (`s.inner.m()`), which is no receiver use of the parameter itself.
        if (callee.kind === "PathExpr") {
          const path = callee as unknown as { segments: string[] };
          const head = path.segments[0] ?? "";
          if (bare.has(head) && !shadowed.has(head)) {
            if (path.segments.length === 2) {
              bare.get(head)!.receivers.push({ method: path.segments[1]!, span: node.span });
            }
            for (const arg of node.args) this.walkClosureParamUses(arg, bare, shadowed);
            return;
          }
        }
        this.walkClosureParamUses(node.callee, bare, shadowed);
        for (const arg of node.args) this.walkClosureParamUses(arg, bare, shadowed);
        return;
      }
      case "IdentExpr":
        // A bare use outside the constraint shapes (passed to a call, read as
        // a tail): records nothing — it neither pins nor blocks a pin another
        // use makes.
        return;
      case "UnaryExpr":
        this.walkClosureParamUses((expr as UnaryExpr).operand, bare, shadowed);
        return;
      case "FieldExpr":
        this.walkClosureParamUses((expr as FieldExpr).object, bare, shadowed);
        return;
      case "IndexExpr": {
        const node = expr as IndexExpr;
        this.walkClosureParamUses(node.object, bare, shadowed);
        for (const idx of node.indices) this.walkClosureParamUses(idx, bare, shadowed);
        return;
      }
      case "SliceExpr": {
        const node = expr as SliceExpr;
        this.walkClosureParamUses(node.object, bare, shadowed);
        if (node.start !== undefined) this.walkClosureParamUses(node.start, bare, shadowed);
        if (node.end !== undefined) this.walkClosureParamUses(node.end, bare, shadowed);
        return;
      }
      case "RangeExpr": {
        const node = expr as RangeExpr;
        if (node.start !== undefined) this.walkClosureParamUses(node.start, bare, shadowed);
        if (node.end !== undefined) this.walkClosureParamUses(node.end, bare, shadowed);
        return;
      }
      case "TryExpr":
        this.walkClosureParamUses((expr as TryExpr).expr, bare, shadowed);
        return;
      case "CastExpr":
        this.walkClosureParamUses((expr as CastExpr).expr, bare, shadowed);
        return;
      case "TupleExpr":
        for (const elem of (expr as TupleExpr).elems) {
          this.walkClosureParamUses(elem, bare, shadowed);
        }
        return;
      case "ArrayLitExpr":
        for (const elem of (expr as ArrayLitExpr).elems) {
          this.walkClosureParamUses(elem, bare, shadowed);
        }
        return;
      case "SetLitExpr":
        for (const elem of (expr as SetLitExpr).elems) {
          this.walkClosureParamUses(elem, bare, shadowed);
        }
        return;
      case "MapLitExpr":
        for (const entry of (expr as MapLitExpr).entries) {
          this.walkClosureParamUses(entry.key, bare, shadowed);
          this.walkClosureParamUses(entry.value, bare, shadowed);
        }
        return;
      case "StructLitExpr": {
        const node = expr as StructLitExpr;
        for (const field of node.fields) this.walkClosureParamUses(field.value, bare, shadowed);
        if (node.base !== undefined) this.walkClosureParamUses(node.base, bare, shadowed);
        return;
      }
      case "InterpStringExpr":
        for (const part of (expr as InterpStringExpr).parts) {
          if (part.kind === "expr") this.walkClosureParamUses(part.expr, bare, shadowed);
        }
        return;
      case "SpreadExpr":
        this.walkClosureParamUses((expr as SpreadExpr).expr, bare, shadowed);
        return;
      case "BlockExpr":
        this.walkBranchBlock(expr as BlockExpr, bare, shadowed);
        return;
      case "IfExpr": {
        const node = expr as IfExpr;
        this.walkClosureParamUses(node.cond, bare, shadowed);
        // The `if let` pattern's bindings shadow the bare parameter names in
        // the then branch only; the else branch runs without them.
        const inner = new Set(shadowed);
        if (node.letPattern !== undefined) this.rawPatternNames(node.letPattern, inner);
        this.walkBranchBlock(node.thenBranch, bare, inner);
        if (node.elseBranch !== undefined) {
          this.walkClosureParamUses(node.elseBranch, bare, shadowed);
        }
        return;
      }
      case "MatchExpr": {
        const node = expr as MatchExpr;
        this.walkClosureParamUses(node.scrutinee, bare, shadowed);
        for (const arm of node.arms) this.walkMatchArm(arm, bare, shadowed);
        return;
      }
      case "LoopExpr":
        this.walkBranchBlock((expr as LoopExpr).body, bare, shadowed);
        return;
      case "ClosureExpr": {
        const node = expr as ClosureExpr;
        // The nested closure's own parameters shadow the outer bare names for
        // its body; the nested closure's bare parameters are ITS inference's
        // business (its own check runs the same walk).
        const inner = new Set(shadowed);
        for (const param of node.params) inner.add(param.name);
        if (node.light !== undefined) {
          this.walkClosureParamUses(node.light.body, bare, inner);
        } else {
          this.walkBranchBlock(node.body, bare, inner);
        }
        return;
      }
      default:
        // Literals, paths, unit, error recovery: no uses to read.
        return;
    }
  }

  /**
   * A block scope (an if/else branch, a loop body, a match arm written as a
   * block): the block's `let`s shadow for the rest of the block and the tail.
   */
  walkBranchBlock(
    block: BlockExpr,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): void {
    const inner = new Set(shadowed);
    for (const stmt of block.stmts) {
      this.walkClosureStmt(stmt, bare, inner);
    }
    if (block.tail !== undefined) this.walkClosureParamUses(block.tail, bare, inner);
  }

  walkClosureStmt(stmt: Stmt, bare: Map<string, ParamInference>, shadowed: Set<string>): void {
    switch (stmt.kind) {
      case "LetStmt": {
        const node = stmt as LetStmt;
        this.walkClosureParamUses(node.init, bare, shadowed);
        // The early-exit binding: the else block runs without the pattern's
        // bindings (checked in the enclosing scope), so it walks BEFORE the
        // names shadow — the exact order the initializer keeps.
        if (node.elseBlock !== undefined) {
          this.walkBranchBlock(node.elseBlock, bare, shadowed);
        }
        if (node.pattern !== undefined) {
          this.rawPatternNames(node.pattern, shadowed);
        } else if (node.destructure !== undefined) {
          this.rawDestructureNames(node.destructure, shadowed);
        } else {
          shadowed.add(node.name);
        }
        return;
      }
      case "AssignStmt": {
        const node = stmt as AssignStmt;
        this.walkClosureParamUses(node.value, bare, shadowed);
        if (node.target.kind === "FieldTarget") {
          this.walkClosureParamUses(node.target.object, bare, shadowed);
        } else if (node.target.kind === "IndexTarget") {
          this.walkClosureParamUses(node.target.object, bare, shadowed);
          for (const idx of node.target.indices) this.walkClosureParamUses(idx, bare, shadowed);
        }
        return;
      }
      case "WhileStmt": {
        const node = stmt as WhileStmt;
        this.walkClosureParamUses(node.cond, bare, shadowed);
        const inner = new Set(shadowed);
        if (node.letPattern !== undefined) this.rawPatternNames(node.letPattern, inner);
        this.walkBranchBlock(node.body, bare, inner);
        return;
      }
      case "ForStmt": {
        const node = stmt as ForStmt;
        this.walkForIterable(node.iterable, bare, shadowed);
        if (node.second !== undefined) this.walkForIterable(node.second.iterable, bare, shadowed);
        const inner = new Set(shadowed);
        if (node.destructure !== undefined) {
          this.rawDestructureNames(node.destructure, inner);
        } else {
          inner.add(node.name);
        }
        if (node.indexName !== undefined) inner.add(node.indexName);
        if (node.second !== undefined) inner.add(node.second.name);
        this.walkBranchBlock(node.body, bare, inner);
        return;
      }
      case "DeferStmt":
        this.walkClosureStmt((stmt as DeferStmt).stmt, bare, shadowed);
        return;
      case "ReturnStmt": {
        const value = (stmt as { value?: Expr }).value;
        if (value !== undefined) this.walkClosureParamUses(value, bare, shadowed);
        return;
      }
      case "BreakStmt": {
        const value = (stmt as { value?: Expr }).value;
        if (value !== undefined) this.walkClosureParamUses(value, bare, shadowed);
        return;
      }
      case "ExprStmt":
        this.walkClosureParamUses((stmt as { expr: Expr }).expr, bare, shadowed);
        return;
      default:
        // ContinueStmt: no expressions.
        return;
    }
  }

  walkForIterable(
    iterable: ForIterable,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): void {
    if (iterable.kind === "range") {
      if (iterable.start !== undefined) this.walkClosureParamUses(iterable.start, bare, shadowed);
      if (iterable.end !== undefined) this.walkClosureParamUses(iterable.end, bare, shadowed);
    } else {
      this.walkClosureParamUses(iterable.expr, bare, shadowed);
    }
  }

  walkMatchArm(arm: MatchArm, bare: Map<string, ParamInference>, shadowed: ReadonlySet<string>): void {
    const inner = new Set(shadowed);
    this.rawPatternNames(arm.pattern, inner);
    if (arm.guard !== undefined) this.walkClosureParamUses(arm.guard, bare, inner);
    this.walkClosureParamUses(arm.body, bare, inner);
  }

  /**
   * One binary operand's chance to pin its sibling: the use must BE the bare
   * parameter, the other operand must mention no bare parameter of this
   * closure, and the other operand must be one the probe can type. The
   * probe's answer — or nothing, when it cannot answer cleanly — is the
   * constraint.
   */
  noteOperandConstraint(
    use: Expr,
    other: Expr,
    side: "left" | "right",
    op: string,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): void {
    if (use.kind !== "IdentExpr") return;
    const name = (use as IdentExpr).name;
    const state = bare.get(name);
    if (state === undefined || shadowed.has(name)) return;
    if (this.mentionsClosureParam(other, bare, shadowed)) return;
    if (!this.operandProbes(other)) return;
    const type = this.probeOperandType(other);
    if (type === undefined || type.kind === "error") return;
    state.constraints.push({
      type,
      desc: `the ${side} operand of '${op}'`,
      span: use.span,
    });
  }

  /** Whether `expr` mentions any bare parameter of the closure being inferred. */
  mentionsClosureParam(
    expr: Expr,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): boolean {
    switch (expr.kind) {
      case "IdentExpr":
        return bare.has((expr as IdentExpr).name) && !shadowed.has((expr as IdentExpr).name);
      case "PathExpr": {
        const head = (expr as unknown as { segments: string[] }).segments[0] ?? "";
        return bare.has(head) && !shadowed.has(head);
      }
      case "UnaryExpr":
        return this.mentionsClosureParam((expr as UnaryExpr).operand, bare, shadowed);
      case "BinaryExpr": {
        const node = expr as BinaryExpr;
        return (
          this.mentionsClosureParam(node.left, bare, shadowed) ||
          this.mentionsClosureParam(node.right, bare, shadowed)
        );
      }
      case "CallExpr": {
        const node = expr as CallExpr;
        return (
          this.mentionsClosureParam(node.callee, bare, shadowed) ||
          node.args.some((a) => this.mentionsClosureParam(a, bare, shadowed))
        );
      }
      case "FieldExpr":
        return this.mentionsClosureParam((expr as FieldExpr).object, bare, shadowed);
      case "IndexExpr": {
        const node = expr as IndexExpr;
        return (
          this.mentionsClosureParam(node.object, bare, shadowed) ||
          node.indices.some((idx) => this.mentionsClosureParam(idx, bare, shadowed))
        );
      }
      case "SliceExpr": {
        const node = expr as SliceExpr;
        return (
          this.mentionsClosureParam(node.object, bare, shadowed) ||
          (node.start !== undefined && this.mentionsClosureParam(node.start, bare, shadowed)) ||
          (node.end !== undefined && this.mentionsClosureParam(node.end, bare, shadowed))
        );
      }
      case "RangeExpr": {
        const node = expr as RangeExpr;
        return (
          (node.start !== undefined && this.mentionsClosureParam(node.start, bare, shadowed)) ||
          (node.end !== undefined && this.mentionsClosureParam(node.end, bare, shadowed))
        );
      }
      case "TryExpr":
        return this.mentionsClosureParam((expr as TryExpr).expr, bare, shadowed);
      case "CastExpr":
        return this.mentionsClosureParam((expr as CastExpr).expr, bare, shadowed);
      case "TupleExpr":
        return (expr as TupleExpr).elems.some((e) => this.mentionsClosureParam(e, bare, shadowed));
      case "ArrayLitExpr":
        return (expr as ArrayLitExpr).elems.some((e) => this.mentionsClosureParam(e, bare, shadowed));
      case "SetLitExpr":
        return (expr as SetLitExpr).elems.some((e) => this.mentionsClosureParam(e, bare, shadowed));
      case "MapLitExpr":
        return (expr as MapLitExpr).entries.some(
          (e) =>
            this.mentionsClosureParam(e.key, bare, shadowed) ||
            this.mentionsClosureParam(e.value, bare, shadowed),
        );
      case "StructLitExpr": {
        const node = expr as StructLitExpr;
        return (
          node.fields.some((f) => this.mentionsClosureParam(f.value, bare, shadowed)) ||
          (node.base !== undefined && this.mentionsClosureParam(node.base, bare, shadowed))
        );
      }
      case "InterpStringExpr":
        return (expr as InterpStringExpr).parts.some(
          (p) => p.kind === "expr" && this.mentionsClosureParam(p.expr, bare, shadowed),
        );
      case "SpreadExpr":
        return this.mentionsClosureParam((expr as SpreadExpr).expr, bare, shadowed);
      case "ClosureExpr": {
        // The nested closure's body reads through its own parameters: they
        // shadow the outer bare names for the descent.
        const node = expr as ClosureExpr;
        const inner = new Set(shadowed);
        for (const param of node.params) inner.add(param.name);
        const body = node.light !== undefined ? node.light.body : node.body;
        return this.mentionsClosureParam(body, bare, inner);
      }
      case "BlockExpr": {
        const node = expr as BlockExpr;
        const inner = new Set(shadowed);
        for (const stmt of node.stmts) {
          if (this.stmtMentionsClosureParam(stmt, bare, inner)) return true;
          if (stmt.kind === "LetStmt") {
            const letNode = stmt as LetStmt;
            if (letNode.pattern !== undefined) {
              this.rawPatternNames(letNode.pattern, inner);
            } else if (letNode.destructure !== undefined) {
              this.rawDestructureNames(letNode.destructure, inner);
            } else {
              inner.add(letNode.name);
            }
          }
        }
        return node.tail !== undefined && this.mentionsClosureParam(node.tail, bare, inner);
      }
      case "IfExpr": {
        const node = expr as IfExpr;
        if (this.mentionsClosureParam(node.cond, bare, shadowed)) return true;
        // The `if let` pattern's bindings shadow the bare parameter names in
        // the then branch only; the else branch runs without them.
        let thenShadowed: ReadonlySet<string> = shadowed;
        if (node.letPattern !== undefined) {
          const inner = new Set(shadowed);
          this.rawPatternNames(node.letPattern, inner);
          thenShadowed = inner;
        }
        if (this.blockMentions(node.thenBranch, bare, thenShadowed)) return true;
        return (
          node.elseBranch !== undefined && this.mentionsClosureParam(node.elseBranch, bare, shadowed)
        );
      }
      case "MatchExpr": {
        const node = expr as MatchExpr;
        if (this.mentionsClosureParam(node.scrutinee, bare, shadowed)) return true;
        return node.arms.some((arm) => {
          const inner = new Set(shadowed);
          this.rawPatternNames(arm.pattern, inner);
          return (
            (arm.guard !== undefined && this.mentionsClosureParam(arm.guard, bare, inner)) ||
            this.mentionsClosureParam(arm.body, bare, inner)
          );
        });
      }
      case "LoopExpr":
        return this.blockMentions((expr as LoopExpr).body, bare, shadowed);
      default:
        return false;
    }
  }

  blockMentions(
    block: BlockExpr,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): boolean {
    const inner = new Set(shadowed);
    for (const stmt of block.stmts) {
      if (this.stmtMentionsClosureParam(stmt, bare, inner)) return true;
      if (stmt.kind === "LetStmt") {
        const letNode = stmt as LetStmt;
        if (letNode.pattern !== undefined) {
          this.rawPatternNames(letNode.pattern, inner);
        } else if (letNode.destructure !== undefined) {
          this.rawDestructureNames(letNode.destructure, inner);
        } else {
          inner.add(letNode.name);
        }
      }
    }
    return block.tail !== undefined && this.mentionsClosureParam(block.tail, bare, inner);
  }

  stmtMentionsClosureParam(
    stmt: Stmt,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): boolean {
    switch (stmt.kind) {
      case "LetStmt": {
        const letNode = stmt as LetStmt;
        if (this.mentionsClosureParam(letNode.init, bare, shadowed)) return true;
        // The early-exit binding: its else block is part of the statement.
        if (letNode.elseBlock !== undefined) {
          return this.blockMentions(letNode.elseBlock, bare, shadowed);
        }
        return false;
      }
      case "AssignStmt": {
        const node = stmt as AssignStmt;
        if (this.mentionsClosureParam(node.value, bare, shadowed)) return true;
        if (node.target.kind === "FieldTarget") {
          return this.mentionsClosureParam(node.target.object, bare, shadowed);
        }
        if (node.target.kind === "IndexTarget") {
          return (
            this.mentionsClosureParam(node.target.object, bare, shadowed) ||
            node.target.indices.some((idx) => this.mentionsClosureParam(idx, bare, shadowed))
          );
        }
        return false;
      }
      case "WhileStmt": {
        const node = stmt as WhileStmt;
        if (this.mentionsClosureParam(node.cond, bare, shadowed)) return true;
        const inner = new Set(shadowed);
        if (node.letPattern !== undefined) this.rawPatternNames(node.letPattern, inner);
        return this.blockMentions(node.body, bare, inner);
      }
      case "ForStmt": {
        const node = stmt as ForStmt;
        if (this.forIterableMentions(node.iterable, bare, shadowed)) return true;
        if (node.second !== undefined && this.forIterableMentions(node.second.iterable, bare, shadowed)) {
          return true;
        }
        const inner = new Set(shadowed);
        if (node.destructure !== undefined) {
          this.rawDestructureNames(node.destructure, inner);
        } else {
          inner.add(node.name);
        }
        if (node.indexName !== undefined) inner.add(node.indexName);
        if (node.second !== undefined) inner.add(node.second.name);
        return this.blockMentions(node.body, bare, inner);
      }
      case "DeferStmt":
        return this.stmtMentionsClosureParam((stmt as DeferStmt).stmt, bare, shadowed);
      case "ReturnStmt": {
        const value = (stmt as { value?: Expr }).value;
        return value !== undefined && this.mentionsClosureParam(value, bare, shadowed);
      }
      case "BreakStmt": {
        const value = (stmt as { value?: Expr }).value;
        return value !== undefined && this.mentionsClosureParam(value, bare, shadowed);
      }
      case "ExprStmt":
        return this.mentionsClosureParam((stmt as { expr: Expr }).expr, bare, shadowed);
      default:
        return false;
    }
  }

  forIterableMentions(
    iterable: ForIterable,
    bare: Map<string, ParamInference>,
    shadowed: ReadonlySet<string>,
  ): boolean {
    if (iterable.kind === "range") {
      return (
        (iterable.start !== undefined && this.mentionsClosureParam(iterable.start, bare, shadowed)) ||
        (iterable.end !== undefined && this.mentionsClosureParam(iterable.end, bare, shadowed))
      );
    }
    return this.mentionsClosureParam(iterable.expr, bare, shadowed);
  }

  /**
   * Whether the operand is one the probe may check: the shapes whose check
   * mutates state the real check then reports against stay out — the same
   * conservatism the method-sugar receiver replay keeps. Statement-shaped
   * nodes (blocks, if/match, struct literals, loops), `?` (it validates
   * against the enclosing function's return type, which the probe's context
   * does not carry) and slice creation (the view's move law) refuse the
   * probe; literals, reads, calls, casts, interpolated strings and closures
   * all answer.
   */
  operandProbes(expr: Expr): boolean {
    switch (expr.kind) {
      case "FieldExpr":
        return this.operandProbes((expr as FieldExpr).object);
      case "IndexExpr": {
        const node = expr as IndexExpr;
        return this.operandProbes(node.object) && node.indices.every((idx) => this.operandProbes(idx));
      }
      case "UnaryExpr":
        return this.operandProbes((expr as UnaryExpr).operand);
      case "BinaryExpr": {
        const node = expr as BinaryExpr;
        return this.operandProbes(node.left) && this.operandProbes(node.right);
      }
      case "CallExpr": {
        const node = expr as CallExpr;
        return this.operandProbes(node.callee) && node.args.every((a) => this.operandProbes(a));
      }
      case "CastExpr":
        return this.operandProbes((expr as CastExpr).expr);
      case "TupleExpr":
        return (expr as TupleExpr).elems.every((e) => this.operandProbes(e));
      case "ArrayLitExpr":
        return (expr as ArrayLitExpr).elems.every((e) => this.operandProbes(e));
      case "SetLitExpr":
        return (expr as SetLitExpr).elems.every((e) => this.operandProbes(e));
      case "MapLitExpr":
        return (expr as MapLitExpr).entries.every(
          (e) => this.operandProbes(e.key) && this.operandProbes(e.value),
        );
      case "InterpStringExpr":
        return (expr as InterpStringExpr).parts.every(
          (p) => p.kind !== "expr" || this.operandProbes(p.expr),
        );
      case "ClosureExpr": {
        const node = expr as ClosureExpr;
        const body = node.light !== undefined ? node.light.body : node.body;
        return this.operandProbes(body);
      }
      case "SpreadExpr":
        return this.operandProbes((expr as SpreadExpr).expr);
      case "BlockExpr":
      case "IfExpr":
      case "MatchExpr":
      case "LoopExpr":
      case "StructLitExpr":
      case "TryExpr":
      case "SliceExpr":
      case "ErrorExpr":
        return false;
      default:
        // Literals, identifiers, paths, unit.
        return true;
    }
  }

  /**
   * Check `expr` for its type with every observable effect withdrawn: the
   * diagnostics (and the wall bookkeeping and open expectations they index),
   * the capture recorders (a probe read records no capture — the real body
   * check records every capture the body makes), and the move state of every
   * local in scope (a probe's method value or slice move never survives).
   * The type stands; nothing else does. Any error the probe raised makes it
   * answer undefined — an operand the checker cannot type context-free pins
   * nothing.
   */
  probeOperandType(expr: Expr): RhoType | undefined {
    const diagLen = this.diagnostics.length;
    const errCount = this.errorCount;
    const wallCount = this.closureWallCount;
    const wallSet = this.closureWallDiagnostics;
    this.closureWallDiagnostics = new Set(wallSet);
    const openLen = this.openExpectations.length;
    const recorders = this.captureRecorders;
    this.captureRecorders = [];
    const moves = this.snapshotLocalMoves();
    try {
      const type = this.checkExpr(expr, undefined);
      if (this.errorCount !== errCount) return undefined;
      return type;
    } finally {
      this.diagnostics.length = diagLen;
      this.errorCount = errCount;
      this.closureWallCount = wallCount;
      this.closureWallDiagnostics = wallSet;
      this.openExpectations.length = openLen;
      this.captureRecorders = recorders;
      this.restoreLocalMoves(moves);
    }
  }

  snapshotLocalMoves(): MoveSnapshot[] {
    const snap: MoveSnapshot[] = [];
    for (const scope of this.scope) {
      for (const binding of scope.values()) {
        const entry: MoveSnapshot = { binding, moved: binding.moved };
        if (binding.movedKind !== undefined) entry.movedKind = binding.movedKind;
        if (binding.movedBy !== undefined) entry.movedBy = binding.movedBy;
        snap.push(entry);
      }
    }
    return snap;
  }

  restoreLocalMoves(snap: MoveSnapshot[]): void {
    for (const entry of snap) {
      entry.binding.moved = entry.moved;
      if (entry.movedKind !== undefined) {
        entry.binding.movedKind = entry.movedKind;
      } else {
        delete entry.binding.movedKind;
      }
      if (entry.movedBy !== undefined) {
        entry.binding.movedBy = entry.movedBy;
      } else {
        delete entry.binding.movedBy;
      }
    }
  }
};
}
