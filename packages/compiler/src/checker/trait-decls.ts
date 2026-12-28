// Synthesized trait declarations and operator tables the checker registers on demand.

import {
  AssignOp,
  BinaryOp,
  Param,
  TraitDecl,
  TraitMethodSig,
  TypeExpr,
} from "../ast.js";
import { Span } from "../span.js";
import { RhoType } from "../types.js";
import { typeExprMentionsAny } from "./mono-helpers.js";

/**
 * The binary operator whose operand rule each compound assignment follows.
 * `=` is not a compound operator and is handled before this table is consulted.
 */
export const COMPOUND_BINARY_OP: Record<Exclude<AssignOp, "=">, BinaryOp> = {
  "+=": "+",
  "-=": "-",
  "*=": "*",
  "/=": "/",
  "%=": "%",
  "&=": "&",
  "|=": "|",
  "^=": "^",
  "<<=": "<<",
  ">>=": ">>",
};

/**
 * The predefined operator traits. Each is a compiler-provided `trait`
 * declaration (a user `trait Add` is rejected as a duplicate), so an
 * `impl Add for Vec2 { fn add(self, other: Vec2) -> Vec2 { ... } }` needs no
 * trait declaration of its own. Dispatch is compile-time: `a + b` where `a`
 * is a user struct/enum resolves to the impl's mangled method exactly like a
 * trait-method call, and primitives keep their built-in operators (an impl
 * targeting a primitive is rejected, so nothing can shadow them).
 */
export const OPERATOR_TRAIT_SPECS: { trait: string; method: string; ret: "Self" | "bool" | "i32" }[] = [
  { trait: "Add", method: "add", ret: "Self" },
  { trait: "Sub", method: "sub", ret: "Self" },
  { trait: "Mul", method: "mul", ret: "Self" },
  { trait: "Div", method: "div", ret: "Self" },
  { trait: "Rem", method: "rem", ret: "Self" },
  { trait: "Neg", method: "neg", ret: "Self" },
  { trait: "BitAnd", method: "bitand", ret: "Self" },
  { trait: "BitOr", method: "bitor", ret: "Self" },
  { trait: "BitXor", method: "bxor", ret: "Self" },
  { trait: "Shl", method: "shl", ret: "Self" },
  { trait: "Shr", method: "shr", ret: "Self" },
  // `Eq` provides both `==` and `!=`: the lowerer negates the impl result for `!=`.
  { trait: "Eq", method: "eq", ret: "bool" },
  // `Cmp` provides all four ordering operators: the lowerer compares the
  // impl's i32 result against zero (negative / zero / positive).
  { trait: "Cmp", method: "cmp", ret: "i32" },
];

export const OPERATOR_TRAIT_NAMES: ReadonlySet<string> = new Set(OPERATOR_TRAIT_SPECS.map((s) => s.trait));

/**
 * The ten binary operator traits — the ones whose right operand rides the
 * trait's associated type `Rhs`. Every one carries `type Rhs;` in its
 * synthesized declaration and spells its requirement's second parameter as
 * that associated name (`fn mul(self, other: Rhs) -> Self`), so an impl
 * binding `Rhs` away from `Self` (`impl[T: Dtype] Mul[f64] for NdArray[T]`,
 * the type argument written on the trait name in the impl header) conforms
 * with a scalar-taking method, and an impl that does not name the binding
 * binds `Rhs` to `Self` — exactly the shape every existing operator impl
 * writes. `Neg` is unary and `Eq`/`Cmp` keep their same-type law (both
 * operands one type, `bool` and `i32` answers), so none of the three
 * carries `Rhs`.
 */
export const BINARY_OPERATOR_TRAIT_NAMES: ReadonlySet<string> = new Set([
  "Add",
  "Sub",
  "Mul",
  "Div",
  "Rem",
  "BitAnd",
  "BitOr",
  "BitXor",
  "Shl",
  "Shr",
]);

/** Whether `trait` is one of the ten binary operator traits carrying `Rhs`. */
export function isBinaryOperatorTrait(trait: string): boolean {
  return BINARY_OPERATOR_TRAIT_NAMES.has(trait);
}

/**
 * Whether the compiler itself provides `trait` for the primitive `name` —
 * the bound-satisfaction law's builtin half. The answer is mechanical: the
 * trait holds exactly where the operator it carries is defined by the
 * checker's builtin operand rules (the same tables the operator spelling
 * is judged by — `checkArithOperands`, the compare paths). `Add` through
 * `Div` cover the numeric widths, and `Add` also covers string (the
 * concatenation is the `+` there); `Rem` and the bitwise/shift traits
 * cover the integer widths; `Neg` the numerics; `Eq` every primitive but
 * `unit` and the v128 shapes; `Cmp` the numerics and `char`. An
 * operator-trait impl targeting a primitive is still refused, so a user
 * impl can never shadow these — the trait holds where the operator works,
 * nowhere else (a `T: Cmp` bound admits `i32` but refuses `bool`).
 */
const PRIM_NUMERIC: ReadonlySet<string> = new Set([
  "i32", "i64", "f32", "f64", "byte", "u32", "u16", "u64", "i8", "i16",
]);
const PRIM_INT_LIKE: ReadonlySet<string> = new Set([
  "i32", "i64", "byte", "u32", "u16", "u64", "i8", "i16",
]);
const SIMD_LANES_SET: ReadonlySet<string> = new Set(["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"]);

export function primOperatorTraitSupport(trait: string, name: string): boolean {
  switch (trait) {
    case "Add":
      // `+` is the one arithmetic operator string carries (concatenation);
      // the other three hold on the numeric types only.
      return PRIM_NUMERIC.has(name) || name === "string";
    case "Sub":
    case "Mul":
    case "Div":
      return PRIM_NUMERIC.has(name);
    case "Rem":
    case "BitAnd":
    case "BitOr":
    case "BitXor":
    case "Shl":
    case "Shr":
      return PRIM_INT_LIKE.has(name);
    case "Neg":
      return PRIM_NUMERIC.has(name);
    case "Eq":
      // The trait's law is the compare path's own: `==` is defined for every
      // primitive leaf but `unit` and the v128 shapes — the storage-only
      // scalars (`f16`, `bf16`) included, their compare the pattern compare
      // the operator spelling lowers to. The narrower numeric list this row
      // once rode disagreed with `canEq`'s prim rule and refused the half
      // floats a bound the language's own operator admits.
      return (
        name !== "unit" &&
        name !== "v128" &&
        !SIMD_LANES_SET.has(name) &&
        (PRIM_NUMERIC.has(name) ||
          name === "bool" ||
          name === "char" ||
          name === "string" ||
          name === "f16" ||
          name === "bf16")
      );
    case "Cmp":
      return PRIM_NUMERIC.has(name) || name === "char";
    default:
      return false;
  }
}

/** Binary operator -> the operator trait and its method that provide it. */
export const BINARY_OPERATOR_TRAITS: Partial<Record<BinaryOp, { trait: string; method: string }>> = {
  "+": { trait: "Add", method: "add" },
  "-": { trait: "Sub", method: "sub" },
  "*": { trait: "Mul", method: "mul" },
  "/": { trait: "Div", method: "div" },
  "%": { trait: "Rem", method: "rem" },
  "&": { trait: "BitAnd", method: "bitand" },
  "|": { trait: "BitOr", method: "bitor" },
  "^": { trait: "BitXor", method: "bxor" },
  "<<": { trait: "Shl", method: "shl" },
  ">>": { trait: "Shr", method: "shr" },
  "==": { trait: "Eq", method: "eq" },
  "!=": { trait: "Eq", method: "eq" },
  // All four ordering operators share the one `cmp` method; the lowerer
  // compares its i32 result against zero per operator.
  "<": { trait: "Cmp", method: "cmp" },
  "<=": { trait: "Cmp", method: "cmp" },
  ">": { trait: "Cmp", method: "cmp" },
  ">=": { trait: "Cmp", method: "cmp" },
};

/** Build the synthetic `trait` declaration for one operator trait. */
export function makeOperatorTraitDecl(spec: { trait: string; method: string; ret: "Self" | "bool" | "i32" }): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const selfParam = (name: string): Param => ({
    name,
    nameSpan: zero,
    type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
    isSelf: true,
    span: zero,
  });
  // The binary traits' right operand names the trait's associated type
  // `Rhs` — the bare associated spelling resolves per impl against the
  // binding the impl makes (the header's type argument, or the un-named
  // impl's `Self`), the same law the Index trait's bare `Item` follows.
  const rhsParam = (name: string): Param => ({
    name,
    nameSpan: zero,
    type: { kind: "NamedType", name: "Rhs", typeArgs: [], span: zero },
    isSelf: true,
    span: zero,
  });
  const params =
    spec.method === "neg"
      ? [selfParam("self")]
      : isBinaryOperatorTrait(spec.trait)
        ? [selfParam("self"), rhsParam("other")]
        : [selfParam("self"), selfParam("other")];
  const returnType: TypeExpr =
    spec.ret === "Self"
      ? { kind: "NamedType", name: "Self", typeArgs: [], span: zero }
      : { kind: "NamedType", name: spec.ret, typeArgs: [], span: zero };
  const method: TraitMethodSig = {
    name: spec.method,
    nameSpan: zero,
    params,
    returnType,
    span: zero,
  };
  const decl: TraitDecl = {
    kind: "TraitDecl",
    isPub: true,
    name: spec.trait,
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
  if (isBinaryOperatorTrait(spec.trait)) {
    decl.assocTypes = [{ kind: "AssocTypeDecl", name: "Rhs", nameSpan: zero, span: zero }];
  }
  return decl;
}

/**
 * The Show trait, the one printing contract: `println`/`print`/`eprint`/
 * `eprintln` and the `${...}` interpolation dispatch through it for every
 * type the scalars' formatters do not already cover. One trait, not Rust's
 * two (`Debug` + `Display`): rho has no streaming writer and no derive, the
 * two-trait split buys nothing, and the one thing it would price in — quoted
 * nested strings — is a rendering law of the compiler-provided printers, not
 * a second trait (§14's decision row). Like the operator traits it is a
 * compiler-provided declaration (a user `trait Show` is rejected as a
 * duplicate), an `impl Show for P` needs no declaration of its own, and a
 * user impl always wins over the compiler-provided default printer.
 *
 * The signature names `Self` only in the receiver, so `dyn Show` falls out
 * of the object-safety rule: a trait object's flat vtable can resolve
 * `show`, and any Show-carrying value upcasts into it.
 */
export function makeShowTraitDecl(): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const method: TraitMethodSig = {
    name: "show",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        span: zero,
      },
    ],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: zero },
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: "Show",
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
}

/**
 * The Drop trait, the one destructor hook: `impl Drop for S { fn drop(mut
 * self) { ... } }` runs when a value of `S` dies — the moment its strong
 * reference count reaches zero, BEFORE the heap fields are disposed and the
 * memory returns to the free list, so the body can still read its own
 * fields. Like the operator traits and Show it is a compiler-provided
 * declaration (a user `trait Drop` is rejected as a duplicate); unlike them
 * its one requirement spells `mut self` — the hook receives the dying object
 * as a borrowed view the way every mut method does, and the runtime's
 * disposal walk owns the release, so there is no `self` to drop at the
 * method's frame end. `mut self` is exactly why `dyn Drop` has no
 * trait-object form (the vtable forwards the payload by value); a bound
 * `[T: Drop]` names the impl for the bounds law but cannot dispatch the hook
 * (mut methods are never bound-reachable). The hook is the compiler's to
 * call: it fires through the iterative disposal walk, in reverse
 * declaration order at scope end and through `?` early returns and `break`,
 * and a reference cycle keeps every count above zero — the hooks never run
 * and the leak report marks the stranded type.
 */
export function makeDropTraitDecl(): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const method: TraitMethodSig = {
    name: "drop",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        mutSelf: true,
        span: zero,
      },
    ],
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: "Drop",
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
}

/**
 * The Clone trait, the one deep-copy contract: `x.clone()` answers a value
 * that shares no heap object with `x`. Like the operator traits and Show it
 * is a compiler-provided declaration (a user `trait Clone` is rejected as a
 * duplicate), so an `impl Clone for P` needs no trait declaration of its own
 * — and a user impl always wins over the compiler-provided deep copy, the
 * `impl Eq` precedent: the impl defines what copying the type means, and a
 * member whose own type refuses the walk (a closure field, a `Weak`) no
 * longer refuses the owner once the impl exists. The signature names `Self`
 * in the receiver and the result, so `dyn Clone` exists through the
 * boxed-result object form: a clone of a trait object dispatches through the
 * vtable, the impl's deep copy answers the concrete type, and the entry's
 * thunk boxes the fresh copy into a new object — `d.clone()` answers another
 * `dyn Clone` holding its own deep copy. The deep-copy walk itself is
 * the checker's synthesis (`Checker.ensureCloneDefault`): strings retain,
 * collections clone their elements, value structs copy flat.
 */
export function makeCloneTraitDecl(): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const method: TraitMethodSig = {
    name: "clone",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        span: zero,
      },
    ],
    returnType: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: "Clone",
    nameSpan: zero,
    methods: [method],
    span: zero,
  };
}

/**
 * The one name a trait object's flat vtable cannot resolve in a PARAMETER
 * position. A `Self` RESULT is the exception the boxed form carries: the
 * vtable's entry calls the concrete method (which answers the implementing
 * type) and boxes the answer into a fresh `dyn Trait` object, so a trait
 * using `Self` only in the receiver position or as the result of a
 * Self-free method keeps its object form.
 */
const SELF_ONLY: readonly string[] = ["Self"];

/**
 * The Index trait, the one user indexing contract: `impl Index for T` makes
 * `t[i]` and `t[i] = v` legal on a user type, exactly as the built-ins read.
 * The element names through the trait's own associated type (`type Item;`),
 * the read answers it (`fn get(self, i: i32) -> Item`) and the write takes it
 * (`fn set(mut self, i: i32, v: Item)`) — the mutating receiver spells the
 * write, so the one mutability law routes `t[i] = v` the same way every mut
 * call does. Like the operator traits and Show it is a compiler-provided
 * declaration (a user `trait Index` is rejected as a duplicate); dispatch is
 * compile-time through the impl's mangled methods, and the associated type
 * keeps `dyn Index` out of the language (no vtable can spell the signatures).
 *
 * THE TRAP LAW: `t[i]` is the trapping read. `get` returns `Item` — never an
 * `Option[Item]` (an impl that binds `Item` to an `Option` refuses) — so an
 * index that has no honest element traps, with its located record, exactly as
 * the built-ins do; a non-trapping read is an ordinary method the type's
 * author writes (`tryGet(i) -> Option[Item]`, `getOr(i, fallback)`), never an
 * index form.
 *
 * THE OVERLOAD LAW: an impl may declare further `get` and `set` members
 * beside this required single-index pair — a bracket list (`t[i, j]`) and
 * the written method call resolve over the impl's overload set by the
 * ordinary overload rules (an exact match beats a member reachable only by
 * widening; two widening-only members are the ambiguity; a list no member
 * takes is refused at the call, naming the candidate signatures). The
 * required pair keeps its law untouched; a further overload answers the
 * type it declares and states its own failure law in its documentation —
 * under one refusal that holds for every index form: no overload's answer
 * is a `Result` or an `Option` (the impl is refused naming the trait, the
 * overload and the trap law), and a read that may fail is an ordinary
 * method. No index array and no tuple is built at any arity — the list's
 * components ARE the call's arguments — and dispatch stays compile-time
 * (`dyn Index` stays out with the rest).
 */
export function makeIndexTraitDecl(): TraitDecl {
  const zero: Span = { start: 0, end: 0 };
  const i32Type: TypeExpr = { kind: "NamedType", name: "i32", typeArgs: [], span: zero };
  const getMethod: TraitMethodSig = {
    name: "get",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        span: zero,
      },
      { name: "i", nameSpan: zero, type: i32Type, span: zero },
    ],
    returnType: { kind: "NamedType", name: "Item", typeArgs: [], span: zero },
    span: zero,
  };
  const setMethod: TraitMethodSig = {
    name: "set",
    nameSpan: zero,
    params: [
      {
        name: "self",
        nameSpan: zero,
        type: { kind: "NamedType", name: "Self", typeArgs: [], span: zero },
        isSelf: true,
        mutSelf: true,
        span: zero,
      },
      { name: "i", nameSpan: zero, type: i32Type, span: zero },
      { name: "v", nameSpan: zero, type: { kind: "NamedType", name: "Item", typeArgs: [], span: zero }, span: zero },
    ],
    span: zero,
  };
  return {
    kind: "TraitDecl",
    isPub: true,
    name: "Index",
    nameSpan: zero,
    assocTypes: [{ kind: "AssocTypeDecl", name: "Item", nameSpan: zero, span: zero }],
    methods: [getMethod, setMethod],
    span: zero,
  };
}

/**
 * The trap answer a member's resolved return type would hand an index form:
 * the family's display name (`Option` / `Result`) when the type is one of
 * the two built-in enums, `undefined` otherwise. The impl-side refusal reads
 * it — no overload of an index form answers `Result` or `Option` (the
 * bracket's read is the trapping one), so the member is refused naming the
 * trait, the overload and the trap law, and a read that may fail is an
 * ordinary method the type's author writes under its own name.
 */
export function indexNoTrapAnswer(returnType: RhoType): "Option" | "Result" | undefined {
  if (returnType.kind !== "enum") return undefined;
  if (returnType.def.genericBase === "Option") return "Option";
  if (returnType.def.genericBase === "Result") return "Result";
  return undefined;
}

/**
 * The written-shape half of the same refusal: a return TypeExpr that SPELLS
 * `Option` or `Result` (either bare or under a module path's head name — the
 * built-ins have no module path, so the bare name is the whole shape). The
 * template impl's declaration reads this — its written member types resolve
 * per instantiation, so the declaration judges the spelling it can see and
 * the materialization judges the resolved answer.
 */
export function writtenNoTrapAnswerShape(returnType: TypeExpr): "Option" | "Result" | undefined {
  if (returnType.kind !== "NamedType") return undefined;
  const name = returnType.name;
  if (name === "Option") return "Option";
  if (name === "Result") return "Result";
  return undefined;
}

/**
 * Whether a method's return type keeps the object form: Self-free anywhere,
 * or the one PLAIN `Self` spelling (the boxed result). `Array[Self]` and
 * friends name a shape the vtable entry cannot spell (the box holds one
 * value), so they refuse like a parameter `Self` does.
 */
function objectSafeReturnType(method: TraitMethodSig): boolean {
  if (method.returnType === undefined) return true;
  if (typeExprMentionsAny(method.returnType, SELF_ONLY)) {
    return method.returnType.kind === "NamedType" && method.returnType.name === "Self";
  }
  return true;
}

/**
 * Whether `dyn Trait` can be written for this trait. A trait object's flat
 * vtable needs every method signature concrete in its parameters: one that
 * names `Self` there (the predefined operator traits all do — `add(self,
 * other: Self)`) is only known per implementing type, and stays static-only,
 * stated. A `Self` RESULT needs no such concreteness at the call site — the
 * entry's thunk calls the impl method, then boxes the answer into the
 * trait's own object form — so `fn clone(self) -> Self` keeps `dyn Clone`
 * alive (the plain spelling only; a nested `Array[Self]` refuses with its
 * parameter cousins). A trait that declares associated types or consts has
 * no object form the same way one step up: the members are per-impl names,
 * so no single vtable can spell the signatures that read them
 * (`Option[Item]`). A trait with a requirement method declaring its own
 * type parameters refuses the same way one more step up — a generic
 * signature is one vtable slot the box's every caller would have to pin,
 * and dispatch pins nothing at run time; the trait is reached through a
 * bound (the same law a generic fn's static-only form follows). A trait
 * carrying a RECEIVERLESS member refuses too: the member is a conversion or
 * identity of the implementing type itself, resolved through the type
 * parameter at compile time, and a vtable entry is a call on the boxed
 * value — the dispatch has no value of its own to hang a receiverless
 * member's resolution on.
 */
export function canBeTraitObject(trait: TraitDecl): boolean {
  if ((trait.assocTypes?.length ?? 0) > 0 || (trait.assocConsts?.length ?? 0) > 0) return false;
  // A receiverless member keeps its trait bound-only (the numeric protocol's
  // law: dispatch on those traits stays compile-time). `self` spelled
  // nowhere — zero parameters or parameters that are all the member's own —
  // is the receiverless shape.
  if (trait.methods.some((method) => method.params[0]?.isSelf !== true)) return false;
  return trait.methods.every(
    (method) =>
      // A requirement method with its own type parameters has no vtable
      // spelling (see above) — the trait stays bound-only, stated.
      (method.typeParams?.length ?? 0) === 0 &&
      // Self may appear only in the RECEIVER (the first parameter — the
      // operator traits' `other: Self` is position 1 and refuses here, which
      // is what keeps them static-only, stated).
      method.params.every(
        (param, i) => i === 0 || !typeExprMentionsAny(param.type, SELF_ONLY),
      ) && objectSafeReturnType(method),
  );
}

