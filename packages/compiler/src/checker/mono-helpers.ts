// Generic monomorphization helpers: AST cloning and type-parameter walks.

import { CallExpr, CastExpr, LetStmt, StructLitExpr, TypeExpr } from "../ast.js";

// ----------------------------------------------------------------------
// Generic monomorphization helpers
// ----------------------------------------------------------------------

/**
 * Deep-clone a function declaration AST. Monomorphized bodies are checked one
 * clone per instantiation: the checker's per-node type maps (`typeOf`,
 * `localTypes`, ...) are keyed by node identity, so each instance needs its
 * own nodes. AST nodes are plain data, so a structural copy is exact.
 */
export function deepCloneAst<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(deepCloneAst) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = deepCloneAst(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Whether a NAME appears inside a constant expression written in a type
 * position (a const slot's argument, a fixed-array length expression): the
 * literals carry none, the names read one, the operators descend.
 */
function constArgExprMentions(expr: unknown, name: string): boolean {
  if (expr === null || typeof expr !== "object") return false;
  const e = expr as { kind?: string; name?: string; segments?: string[]; operand?: unknown; left?: unknown; right?: unknown };
  switch (e.kind) {
    case "IdentExpr":
      return e.name === name;
    case "PathExpr":
      return e.segments!.includes(name);
    case "UnaryExpr":
      return constArgExprMentions(e.operand, name);
    case "BinaryExpr":
      return constArgExprMentions(e.left, name) || constArgExprMentions(e.right, name);
    default:
      return false;
  }
}

/**
 * Whether a type expression mentions a single type parameter name. The
 * name-in-a-list spelling below delegates here, so the inference guards can
 * iterate their bindings without materializing an array per candidate.
 */
export function typeExprMentions(te: TypeExpr, name: string): boolean {
  if (te.kind === "FnTypeExpr") {
    for (const p of te.params) {
      if (typeExprMentions(p, name)) return true;
    }
    return typeExprMentions(te.ret, name);
  }
  if (te.kind === "TupleTypeExpr") {
    for (const e of te.elems) {
      if (typeExprMentions(e, name)) return true;
    }
    return false;
  }
  if (te.kind === "ArrayTypeExpr") {
    // A constant-expression length (`[f64; N]`, `[f64; SIZE * 2]`) mentions
    // the names it reads; the projection spelling keeps its existing
    // behavior (a projection names its head, which the NamedType path of a
    // dotted spelling never carried — a `[f32; T.CAP]` length has never
    // counted as a mention, and the associated-const law does not need it
    // to).
    if (te.lengthExpr !== undefined && constArgExprMentions(te.lengthExpr, name)) return true;
    return typeExprMentions(te.elem, name);
  }
  if (te.kind === "ConstArgTypeExpr") {
    return constArgExprMentions(te.expr, name);
  }
  if (te.kind !== "NamedType") return false;
  // The head names itself: a plain parameter (`T`) and a spelled plain
  // type (`Slice`) match alike, so a `Slice[T.Store]` return annotation
  // names `Slice` to the door-law probe. Existing callers pass type
  // parameter names only, which a named plain type can never collide with.
  if (te.name === name) return true;
  for (const arg of te.typeArgs) {
    if (typeExprMentions(arg, name)) return true;
  }
  return false;
}

function constArgExprMentionsAny(expr: unknown, names: readonly string[]): boolean {
  for (const name of names) {
    if (constArgExprMentions(expr, name)) return true;
  }
  return false;
}

/** Whether a type expression mentions any of the given type parameter names. */
export function typeExprMentionsAny(te: TypeExpr, names: readonly string[]): boolean {
  for (const name of names) {
    if (typeExprMentions(te, name)) return true;
  }
  return false;
}

/**
 * Whether a type expression names any of the given type parameters, DEEP:
 * the appearance law's walker for a generic struct's/enum's declaration-time
 * check. Differs from `typeExprMentionsAny` in exactly one case — a dotted
 * spelling names its HEAD, so a parameter named only through an
 * associated-type projection (`data: Array[T.Store]`) counts as appearing.
 * That field's type resolves per instantiation exactly as it already does
 * whenever another field names the parameter, so the projection is an
 * honest sample for the instantiation law.
 *
 * Deliberately NOT a change to `typeExprMentionsAny`: that walker feeds
 * argument inference, the default-constructor law and the methods sugar,
 * where a dotted head must keep its existing answer.
 */
export function typeExprMentionsParamDeep(te: TypeExpr, names: readonly string[]): boolean {
  if (te.kind === "FnTypeExpr") {
    return te.params.some((p) => typeExprMentionsParamDeep(p, names)) || typeExprMentionsParamDeep(te.ret, names);
  }
  if (te.kind === "TupleTypeExpr") {
    return te.elems.some((e) => typeExprMentionsParamDeep(e, names));
  }
  if (te.kind === "ArrayTypeExpr") {
    // The same length law `typeExprMentionsAny` keeps: a constant-expression
    // length (`[f64; N]`, `[f64; SIZE * 2]`) mentions the names it reads,
    // while the associated-const projection spelling (`[f32; T.CAP]`) has
    // never counted as a mention — the length is a value read, not a type
    // sample, and the exclusion stands here too.
    if (te.lengthExpr !== undefined && constArgExprMentionsAny(te.lengthExpr, names)) return true;
    return typeExprMentionsParamDeep(te.elem, names);
  }
  if (te.kind === "ConstArgTypeExpr") {
    return constArgExprMentionsAny(te.expr, names);
  }
  if (te.kind !== "NamedType") return false;
  const head = te.name.split(".")[0]!;
  if (names.includes(head)) return true;
  return te.typeArgs.some((arg) => typeExprMentionsParamDeep(arg, names));
}

/**
 * Visit every type annotation written inside an AST fragment: let-binding
 * types, cast targets, and explicit struct-literal type arguments. Generic
 * function bodies are only checked per instantiation (dead ones never run),
 * so these annotations are validated at declaration time to report unknown
 * names even when the function is never called.
 */
export function walkBodyTypeExprs(node: unknown, visit: (te: TypeExpr) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkBodyTypeExprs(item, visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.kind === "LetStmt" && obj.type !== undefined) {
    visit(obj.type as TypeExpr);
  }
  if (obj.kind === "CastExpr") {
    visit(obj.targetType as TypeExpr);
  }
  if (obj.kind === "TypedBindPat") {
    // A downcast arm's written type: validated like any body annotation, so
    // an unknown name reports even when the match never runs.
    visit(obj.ty as TypeExpr);
  }
  if (obj.kind === "StructLitExpr" && Array.isArray(obj.typeArgs)) {
    // The literal's argument list validates WHOLE: the name and its slots
    // together, so a const slot's argument (`Row[N]`'s `N`) is judged by its
    // position against the declaration's parameters — the elements visited
    // one by one would read a bare const parameter as a type.
    visit({
      kind: "NamedType",
      name: obj.name as string,
      typeArgs: obj.typeArgs as TypeExpr[],
      span: obj.span as import("../span.js").Span,
    });
  }
  for (const value of Object.values(obj)) {
    if (value !== null && typeof value === "object") walkBodyTypeExprs(value, visit);
  }
}

/**
 * Visit every explicit type-argument list written inside a default parameter
 * expression. Defaults are constant expressions (literals, `const` names,
 * enum constructors), so the only type positions they can carry are the
 * explicit type arguments on a constructor call (`Tree.Leaf[T](v)`) — the
 * walk a generic function's default law uses to refuse a default that
 * mentions one of the function's type parameters.
 */
export function walkDefaultCtorTypeArgs(node: unknown, visit: (te: TypeExpr) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkDefaultCtorTypeArgs(item, visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.kind === "CallExpr" && Array.isArray(obj.typeArgs)) {
    for (const te of obj.typeArgs as TypeExpr[]) visit(te);
  }
  for (const value of Object.values(obj)) {
    if (value !== null && typeof value === "object") walkDefaultCtorTypeArgs(value, visit);
  }
}

