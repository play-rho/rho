// Generic monomorphization helpers: AST cloning and type-parameter walks — moved verbatim from checker.ts.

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

/** Whether a type expression mentions any of the given type parameter names. */
export function typeExprMentionsAny(te: TypeExpr, names: readonly string[]): boolean {
  if (te.kind === "FnTypeExpr") {
    return te.params.some((p) => typeExprMentionsAny(p, names)) || typeExprMentionsAny(te.ret, names);
  }
  if (te.kind === "TupleTypeExpr") {
    return te.elems.some((e) => typeExprMentionsAny(e, names));
  }
  if (te.kind !== "NamedType") return false;
  if (te.typeArgs.length === 0) return names.includes(te.name);
  return te.typeArgs.some((arg) => typeExprMentionsAny(arg, names));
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
    for (const te of obj.typeArgs as TypeExpr[]) visit(te);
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

