/**
 * Abstract Syntax Tree (AST) node definitions for rho.
 * All AST nodes are discriminated unions carrying exact source spans.
 */

import { Span } from "./span.js";

/**
 * The name the parser stands in wherever a required identifier is missing
 * (a function or field or variant name it could not read): the expectation's
 * own diagnostic already names that spot, so every downstream resolution of
 * this placeholder stays silent — one report per root cause, and no
 * user-facing message ever quotes the placeholder itself.
 */
export const RECOVERY_NAME = "<error>";

export interface Module {
  kind: "Module";
  /**
   * The `#![...]` attributes spelled at the top of the file, before the
   * first item — exactly the module-level contract form
   * `#![requires(name)]`. The project driver evaluates them against the
   * build's features before anything else runs.
   */
  attributes?: Attribute[];
  items: Item[];
  span: Span;
  /**
   * The load's completion order, per module internal name: a dependency
   * module's rank sits below its importer's (a DFS post-order). A checker
   * phase that must read one module's tables before another module's items
   * — the impl collection's dependency-first law — sorts by this, never by
   * the merged item order (pre-order entry: an importer precedes its own
   * imports there).
   */
  moduleCompleteOrder?: Map<string, number>;
}

/**
 * An attribute: the conditional-compilation grammar's scoped forms plus the
 * host-boundary mark and the real-time mark — the attribute spellings the
 * language carries.
 * `#[cfg(simd)]` / `#[cfg(not(simd))]` mark an item as one variant of its
 * name (the project driver compiles exactly the variants the build's
 * features select); `#[requires(simd)]` states a function's own requirement
 * — the loud contract a bare cfg hides; `#![requires(threads)]` at the top
 * of a file states the module-level contract the code cannot show;
 * `#[export]` marks the item as the compiled module's host surface (a `pub
 * fn` exported under its rho name, or a `pub` struct/enum JavaScript can
 * construct), and `#[export("jsName")]` renames the JS-facing export;
 * `#[real_time]` marks a function whose body — and everything it calls —
 * must allocate nothing and grow nothing (the audio-callback law; the
 * checker's transitive proof refuses the first allocating call, E0308). The
 * name inside cfg/requires' parentheses is one of the build's wasm feature
 * names — or, spelled `cfg(target(name))`, one of the build's targets (`wasm`,
 * `browser`, `node`, the manifest's `[host].target` names it); an unknown
 * attribute or name is a pointed parse error naming the supported set.
 */
export interface Attribute {
  kind: "Attribute";
  /**
   * The attribute's word: `cfg` selects a variant, `requires` states a
   * contract, `export` marks the host boundary, `repr` states a memory
   * layout (`#[repr(packed)]`, structs only), `real_time` states the
   * allocation-free law a function's body must keep.
   */
  attr: "cfg" | "requires" | "export" | "repr" | "real_time";
  /** True for the negative selection, `#[cfg(not(simd))]`. */
  negated: boolean;
  /**
   * True for the target selection, `#[cfg(target(browser))]`: `name` carries
   * the build target the predicate selects (the same field a feature cfg
   * carries its tier in — one name field, this bit says which vocabulary the
   * name reads against). Never set on `requires` (the grammar refuses a
   * target contract — the negative selection is cfg's alone) nor on `export`.
   */
  isTarget?: boolean;
  /**
   * The feature or target name cfg/requires carry, as written between the
   * parentheses. An `#[export]` carries no name — the field stays empty (the
   * rename rides `rename`).
   */
  name: string;
  nameSpan: Span;
  /**
   * The JS-facing export name `#[export("jsName")]` spells — the unescaped
   * string value and the literal's span. Present only on the parenthesized
   * export form; the bare `#[export]` keeps the item's own rho name.
   */
  rename?: string;
  renameSpan?: Span;
  /**
   * The export face `#[export(handle)]` / `#[export(value)]` spells — how an
   * annotated type's instances cross (a live pointer the host class holds
   * and releases, or the plain by-value object). Present only on the
   * identifier parenthesized form; the bare `#[export]` lets the explicit
   * mode's default answer (handle for a struct with `pub` methods, value
   * otherwise), and the string rename form is mutually exclusive with it.
   */
  mode?: "handle" | "value";
  /**
   * True for the worker mode, `#[export(worker)]` (or the comma form
   * `#[export("jsName", worker)]`): the export answers a `Promise` — the
   * glue runs the call on a worker instance of the same module, the result
   * crossing by value. The worker form names a function export: a struct or
   * enum carrying it refuses at the placement law.
   */
  worker?: boolean;
  /**
   * True when the parser refused the attribute's name (an unknown capability
   * or target name) with its pointed E0100 and kept the attribute only so
   * recovery continues — the refusal is the one diagnostic for the name. Every
   * downstream gate reads this mark and skips the spelling it cannot judge:
   * the module contract's E0318, the target-arm coverage's E0321, the
   * checker's stated-tier E0318 and the emitter's recorded set answer only
   * for names the vocabulary accepted, so one root cause never reports twice.
   */
  refused?: true;

  span: Span;
}

export type Item =
  | FnDecl
  | StructDecl
  | EnumDecl
  | ImportDecl
  | TraitDecl
  | ImplDecl
  | ExtDecl
  | ExternDecl
  | ExternTypeDecl
  | ConstDecl;

/**
 * A top-level constant: `const NAME: T = EXPR;` (optionally `pub`). The type
 * annotation is required — there is no inference for a name that stands for
 * its value at every use site — and the initializer must be a scalar literal
 * (a number, bool, char or string literal, or a leading `-` on a number):
 * the exact shape the fixed-array index law already calls a compile-time
 * value. The constant is INLINED at every use site, exactly like the literal
 * it replaces — no wasm export, no data section beyond the static string
 * pool a string literal already rides, nothing for `rho build --dts` to
 * declare. A constant has no export slot, so the mark is never an ABI row —
 * it marks the module's import surface the same way `pub` on types does
 * (a qualified read across an import answers `pub` constants alone, E0205).
 */
export interface ConstDecl {
  kind: "ConstDecl";
  isPub: boolean;
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  name: string;
  nameSpan: Span;
  type: TypeExpr;
  init: Expr;
  span: Span;
}

/**
 * One `const` parameter of a generic declaration: the `const N: i32` head
 * of `fn eye[const R: i32, const C: i32]() -> Mat[R, C]`. The declared
 * `type` must be a scalar the const law carries — an integer width, `bool`
 * or `char` — because a const argument compares by value, and a float (a
 * bit pattern that is not its value) or a string (a heap reference) has no
 * value identity the type system can pin. The parameter is never inferred:
 * every instantiation spells its argument explicitly as a constant
 * expression.
 */
export interface ConstParamDecl {
  name: string;
  nameSpan: Span;
  /** The declared scalar type (`i32`); a non-scalar or float/string type refuses (E0321). */
  type: TypeExpr;
}

export interface Param {
  name: string;
  nameSpan: Span;
  type: TypeExpr;
  isSelf?: boolean;
  /**
   * True for a `mut self` receiver: the method's body may assign through
   * `self` (fields) and the call passes the receiver as a borrowed view
   * instead of an owned copy. Only the bare `self` spelling carries it
   * (`mut` before the binding, the same reading of `mut` a `let mut` has);
   * the checker refuses it on the carriers the mut-self design reserves
   * (trait requirements and operator traits, enums, value structs).
   */
  mutSelf?: boolean;
  /**
   * A trailing parameter's default value, `= expr`: a call may omit the
   * argument, and the call site fills the slot by evaluating this expression
   * there (no hidden thunk — the expression compiles into every omitting
   * call site, exactly like a written argument). The parser accepts it only
   * on a declaration's trailing parameters (once one parameter carries a
   * default, every parameter after it must too), and the checker holds the
   * expression to the constant law: literals, `const` items and enum
   * constructors — anything with a side effect or a runtime-only name is
   * E0208. Defaults are a declaration's own surface: trait requirements and
   * externs refuse them, and they never take part in overload resolution.
   */
  defaultValue?: Expr;
  /**
   * True for an ordinary (`non-self`) parameter declared `mut name: T`: the
   * body may write through the binding — field writes, builtin mutators,
   * index writes — exactly like a `let mut` local. The mut-self spelling
   * keeps its own flag; this one is the one-mutability-law's parameter form
   * (a parameter is a binding like any other).
   */
  mutBinding?: boolean;
  /**
   * True for the variadic parameter, `rest: T...`: the call site gathers the
   * arguments beyond the fixed prefix into one array and the callee sees
   * `rest: Array[T]` (the checker builds that type; the AST keeps the ELEM
   * type the source wrote). The written `type` is the element type — a bare
   * name the declaration never bounds introduces an implicit, per-call-site
   * inferred type parameter. The variadic parameter is a free function's
   * trailing parameter only; the checker refuses it on closures, externs,
   * trait requirements and impl methods, and the parser enforces the
   * trailing shape (`...` after one parameter leaves room for no other).
   */
  variadic?: boolean;
  span: Span;
}

/**
 * One associated-type constraint inside a trait bound: the `Item = i32` of
 * `T: Iter[Item = i32]`. At every instantiation the concrete argument's impl
 * of the trait must bind the associated type exactly as the constraint
 * spells (types compare by the type equality law), so a body bounded this
 * way may rely on the projection answering that type.
 */
export interface AssocConstraint {
  /** The associated type's name as written before `=`. */
  name: string;
  nameSpan: Span;
  /** The required binding, exactly as written after `=`. */
  type: TypeExpr;
}

/**
 * One type parameter's trait bound: the `Draw + Hashable` part of `T: Draw + Hashable`.
 * Traits are listed in written order with the span of each name. A trait may
 * carry associated-type constraints on the bound (`Iter[Item = i32]`), one
 * per associated type, each pinning the binding every satisfying impl must
 * make.
 */
export interface TypeParamBound {
  param: string;
  traits: { name: string; nameSpan: Span; assoc?: AssocConstraint[] }[];
}

export interface FnDecl {
  kind: "FnDecl";
  isPub: boolean;
  /**
   * Declared `async` (`async fn fetch(url: string) -> string { ... }`): the
   * function is a state machine whose call answers a future; its body may
   * `await` other futures and async externs. Top-level functions only — an
   * impl or trait method carries no async form.
   */
  async?: boolean;
  /** The `#[...]` attributes spelled directly above the declaration (top-level fns and methods alike). */
  attributes?: Attribute[];
  /**
   * The `///` doc-comment run attached to the declaration (the contiguous
   * run ending on the line directly above it — `doc-text.ts`'s convention),
   * as one `\n`-joined string. Set by the loader's doc attach pass, never by
   * the parser; absent when the declaration carries no run. The pipeline's
   * consumers read it: the `rho_abi` section records it for the exports (the
   * generated `.d.ts` renders it as JSDoc), `rho doc` renders it, the lints
   * judge it.
   */
  doc?: string;
  name: string;
  nameSpan: Span;
  /**
   * Every parameter's name — the plain type parameters AND the `const`
   * parameters — in written order. A name's const-ness is the membership in
   * `constParams`; every generic path (registration, resolution, the
   * shadowing law) reads this list whole.
   */
  typeParams?: string[];
  /**
   * The `const` parameters (`fn eye[const R: i32, const C: i32]()`), in
   * written order. Each names a compile-time VALUE of one scalar type —
   * integer widths, `bool` or `char` — that the declaration's type
   * positions name (`Mat[R, C]`, `[f64; N]`) and every call site passes as
   * a constant expression. Absent when the declaration takes none.
   */
  constParams?: ConstParamDecl[];
  /** Trait bounds of the type parameters; present when at least one is bounded. */
  typeParamBounds?: TypeParamBound[];
  params: Param[];
  returnType?: TypeExpr;
  body: BlockExpr;
  span: Span;
}

export interface StructField {
  name: string;
  nameSpan: Span;
  type: TypeExpr;
  span: Span;
}

export interface StructDecl {
  kind: "StructDecl";
  isPub: boolean;
  /**
   * True for a `value struct`: stored inline (one wasm local per scalar
   * field, no heap object, no RC), copied field-wise. The eligibility law —
   * every field non-heap — is checked by the type checker, at the
   * declaration and again at every generic instantiation.
   */
  isValue?: boolean;
  /**
   * True for `#[repr(packed)]`: the packed memory layout — fields in
   * declaration order at their byte widths, no padding, little-endian,
   * alignment 1. Implies the value-struct law (`isValue`): the value rides
   * the same flat scalar locals; only the MEMORY placement (a heap field's
   * span, a fixed array's stride, an array element) differs — byte-packed
   * instead of word-slotted. The eligibility law is the value struct's
   * tightened: every field is a scalar, a fixed array over packed-legal
   * elements, or another `#[repr(packed)]` struct — never a heap type.
   */
  isPacked?: boolean;
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /**
   * The `///` doc-comment run attached to the declaration (`doc-text.ts`'s
   * convention), as one `\n`-joined string. Set by the loader's doc attach
   * pass, never by the parser; absent when the declaration carries no run.
   */
  doc?: string;
  name: string;
  nameSpan: Span;
  /** Every parameter's name (type and `const` alike), in written order — see FnDecl.typeParams. */
  typeParams?: string[];
  /** The `const` parameters (`struct Row[const N: i32]`), in written order — see ConstParamDecl. */
  constParams?: ConstParamDecl[];
  /** Trait bounds of the type parameters; present when at least one is bounded. */
  typeParamBounds?: TypeParamBound[];
  /**
   * The `phantom` parameters (`struct W[T, phantom M]`), in written order:
   * parameters marked `phantom` in the declaration's parameter list. The
   * appearance check skips them — no field type names one by law, so no
   * value could ever infer it — and every construction spells its type
   * argument explicitly (the literal's argument list, or the annotation).
   * Absent when the declaration marks none.
   */
  phantomParams?: string[];
  fields: StructField[];
  span: Span;
}

export interface EnumVariant {
  name: string;
  nameSpan: Span;
  payload?: TypeExpr[];
  span: Span;
}

export interface EnumDecl {
  kind: "EnumDecl";
  isPub: boolean;
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /**
   * The `///` doc-comment run attached to the declaration (`doc-text.ts`'s
   * convention), as one `\n`-joined string. Set by the loader's doc attach
   * pass, never by the parser; absent when the declaration carries no run.
   */
  doc?: string;
  name: string;
  nameSpan: Span;
  /** Every parameter's name (type and `const` alike), in written order — see FnDecl.typeParams. */
  typeParams?: string[];
  /** The `const` parameters (`enum Grid[const N: i32]`), in written order — see ConstParamDecl. */
  constParams?: ConstParamDecl[];
  /** Trait bounds of the type parameters; present when at least one is bounded. */
  typeParamBounds?: TypeParamBound[];
  /**
   * The `phantom` parameters (`enum E[T, phantom M]`), in written order: the
   * same law a struct's carries — no variant payload names one, and every
   * construction spells its type argument explicitly. Absent when the
   * declaration marks none.
   */
  phantomParams?: string[];
  variants: EnumVariant[];
  span: Span;
}

export interface TraitMethodSig {
  name: string;
  nameSpan: Span;
  params: Param[];
  returnType?: TypeExpr;
  /**
   * The requirement method's own type parameters (`fn parse[T](self, s:
   * string) -> T;`), in written order. The parameters are the requirement's
   * own signature variables: every impl serving the requirement declares the
   * same count of its own (local names allowed), the call infers them from
   * its arguments, and a trait with any generic requirement method has no
   * trait-object form (a flat vtable cannot spell a generic signature).
   */
  typeParams?: string[];
  /** The requirement method's own const parameters — parsed so the checker can refuse the form (E0213). */
  constParams?: ConstParamDecl[];
  /** Trait bounds of the requirement method's type parameters, as written. */
  typeParamBounds?: TypeParamBound[];
  /**
   * The method's default body, written in the trait itself (`fn toStr(self)
   * -> string { ... }`). An impl that omits the method inherits it: the
   * checker synthesizes the impl-side method from this signature and body,
   * so the body checks (and dispatches) exactly like a written impl method —
   * `Self` is the impl's target type and `self.other()` resolves through the
   * impl's own method set, defaults included.
   */
  body?: BlockExpr;
  span: Span;
}

/**
 * One associated type a trait declares: `type Item;` in the trait body. The
 * name is abstract in the trait's own signatures (bare `Item`, or the
 * `Self.Item` spelling) and every impl of the trait binds it exactly once
 * (`type Item = i32;`); a generic body bounded by the trait spells the
 * binding through the projection `T.Item` where `T: Trait`. A bound list
 * after the name (`type Compute: Numeric;`) constrains every binding: the
 * impl's type must implement each bound trait, and the projection's own
 * members (`Self.Compute.Vec`) resolve through the bounds the declaration
 * carries.
 */
export interface AssocTypeDecl {
  kind: "AssocTypeDecl";
  name: string;
  nameSpan: Span;
  span: Span;
  /** The bound traits the member carries (`type Compute: Numeric;`). */
  bounds?: { name: string; nameSpan: Span }[];
}

/**
 * One associated const a trait declares: `const CAP: i32;` in the trait
 * body — a name, a scalar type, and NO value: the impls set it, each with
 * its own scalar-literal initializer (`const CAP: i32 = 64;`), the same
 * binding law the associated types follow. The value inlines at every use
 * site of the projection (`T.CAP`), so it must be a compile-time scalar.
 */
export interface AssocConstDecl {
  kind: "AssocConstDecl";
  name: string;
  nameSpan: Span;
  /** The declared scalar type (`i32`); a non-scalar type refuses. */
  type: TypeExpr;
  span: Span;
}

/**
 * One associated type an impl binds: `type Item = i32;` — the impl's answer
 * to the trait's `type Item;` requirement. The written type resolves in the
 * impl's scope (a generic impl's binding may name its own type parameters:
 * `type Item = U;` inside `impl[T, U] View for Lazy[T, U]`), and it must
 * satisfy every constraint the use sites put on it.
 */
export interface AssocTypeBinding {
  kind: "AssocTypeBinding";
  name: string;
  nameSpan: Span;
  /** The bound type, exactly as written after `=`. */
  type: TypeExpr;
  span: Span;
}

/**
 * One associated const an impl binds: `const CAP: i32 = 64;` — the impl's
 * answer to the trait's `const CAP: i32;` requirement. The initializer
 * follows the constant law (a scalar literal, or a constant expression the
 * checker folds), because every projection use site inlines the value.
 */
export interface AssocConstBinding {
  kind: "AssocConstBinding";
  name: string;
  nameSpan: Span;
  /** The declared scalar type; it must agree with the trait's declared type. */
  type: TypeExpr;
  /** The compile-time value, under the constant initializer law. */
  init: Expr;
  span: Span;
}

export interface TraitDecl {
  kind: "TraitDecl";
  isPub: boolean;
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  name: string;
  nameSpan: Span;
  /**
   * The supertraits the trait requires (`trait Shape: Show` — one or more
   * comma-separated trait names). An impl of this trait must come with an
   * impl of each supertrait for the same target type, and a `dyn` of this
   * trait upcasts (`as dyn Super`) to a `dyn` of any transitive supertrait.
   * The names resolve like any type position: module-qualified spellings
   * ride the project merge's rewrite.
   */
  supertraits?: TypeExpr[];
  /** The associated types the trait declares (`type Item;`), in written order. */
  assocTypes?: AssocTypeDecl[];
  /** The associated consts the trait declares (`const CAP: i32;`), in written order. */
  assocConsts?: AssocConstDecl[];
  methods: TraitMethodSig[];
  span: Span;
}

export interface ImplDecl {
  kind: "ImplDecl";
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /**
   * The block's own type parameters (`impl[T: Dtype] NdArray[T]`'s `[T: Dtype]`),
   * type and `const` alike in written order. Present only on the bounded-impl
   * spelling: the list names the target type's own parameters, in order, and
   * the bounds it spells are ADDITIONAL to the declaration's — the block's
   * members resolve only where an instance's type argument carries them.
   */
  typeParams?: string[];
  /** The block's own `const` parameters (`impl[const N: i32] Row[N]`), in written order — see ConstParamDecl. */
  constParams?: ConstParamDecl[];
  /** Trait bounds spelled on the block's parameters; present when at least one is bounded. */
  typeParamBounds?: TypeParamBound[];
  traitName?: string;
  traitNameSpan?: Span;
  /**
   * Type arguments written on the trait name (`From[ParseErr]`'s `[ParseErr]`,
   * `impl Mul[f64] for V`'s `[f64]`). The `From`/`TryFrom` conversions name
   * their source type, and the ten binary operator traits name the
   * right-hand operand type their associated `Rhs` binds to (omitting the
   * list binds `Rhs` to `Self`); every other trait takes no type arguments
   * on the impl header, so the checker refuses the spelling.
   */
  traitTypeArgs?: TypeExpr[];
  targetType: TypeExpr;
  /**
   * The associated types the impl binds (`type Item = i32;`), in written
   * order. Present only on trait impls; an inherent impl carrying one
   * refuses (there is no trait to name the requirement), and a trait impl
   * that omits one of its trait's associated types refuses with the
   * unbound-associated-type error.
   */
  assocTypes?: AssocTypeBinding[];
  /** The associated consts the impl binds (`const CAP: i32 = 64;`), in written order. */
  assocConsts?: AssocConstBinding[];
  methods: FnDecl[];
  /**
   * The module the impl was written in, as the project merge prefixed it
   * ("" for the root file, `pair` for the `pair` unit's own items). The
   * impl-ownership law reads it: an inherent impl only in the type's own
   * module, a trait impl in the trait's or the type's. Undefined on an
   * un-merged single-file parse, which is that law's own module.
   */
  originModule?: string;
  span: Span;
}

/**
 * An extension block: `ext[T] List[T] { pub fn sum() -> T { ... } }` —
 * methods added to a type another module owns. The header's parameter list
 * names the block's own type parameters, bound positionally to the target
 * type's parameters (the target's arguments must be exactly those names, in
 * order — a parameterized instance refuses: specialization belongs to
 * inherent impls, which only the type's own module writes). The methods
 * dispatch statically through the ordinary method lookup and materialize per
 * instantiation like a generic impl's.
 */
export interface ExtDecl {
  kind: "ExtDecl";
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /** The block's own type parameters (`ext[T, U]`'s `[T, U]`), type and `const` alike in written order. */
  typeParams?: string[];
  /** The block's own `const` parameters (`ext[const N: i32] Row[N]`), in written order — see ConstParamDecl. */
  constParams?: ConstParamDecl[];
  /** Type-parameter bounds spelled on the block's parameters. */
  typeParamBounds?: TypeParamBound[];
  targetType: TypeExpr;
  methods: FnDecl[];
  /** The module the ext was written in (see ImplDecl.originModule). */
  originModule?: string;
  span: Span;
}

export interface ImportDecl {
  kind: "ImportDecl";
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /**
   * The module path exactly as written between the quotes (`"vector.rho"`).
   * It resolves relative to the importing file's directory. The module's
   * name — the qualifier for its items (`vector.Item`) — is the file's
   * stem, or the alias when the import names one (`import "std/json" as j;`).
   */
  path: string;
  /**
   * The file-local name the import binds (`as j`): an identifier written
   * after the path. Absent for the plain form, where the file's stem names
   * the module. The name lives per file — another file may bind the same
   * path (or a different file with the same stem) under any name it likes.
   */
  alias?: string;
  /** Span of the alias identifier itself, in this file's coordinates. */
  aliasSpan?: Span;
  span: Span;
}

/**
 * A host function the compiled module imports: `extern "env" fn now() -> f64;`.
 * The declaration has no body — the host provides one at instantiation — and
 * its signature may only use the boundary value set (scalars, `string`,
 * `Bytes`, `Array[byte]`, the typed scalar arrays and the composite kinds —
 * parameters only; a rich parameter is a BORROW the host reads for the call).
 * `module` is the wasm import's module name, exactly as written between the
 * quotes (dots and any other content allowed); the wasm field name is the
 * function's name. Declared `pub` is accepted nowhere (like `pub import`):
 * an extern is an import, never an export, and an imported module's externs
 * are used qualified like its functions.
 */
export interface ExternDecl {
  kind: "ExternDecl";
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /** The wasm import module, as written between the quotes. */
  module: string;
  /**
   * Declared `optional` (`extern "env" optional fn now() -> f64;`): a host
   * may omit the function. An optional extern contributes NO wasm import —
   * the module carries it in its exported optional-extern table instead, the
   * loader binds the slots it finds an import object entry for, and a call
   * to an unbound slot traps with the located unbound-extern record while
   * `externBound("ns", "name")` lets the program take a rho fallback.
   */
  optional?: boolean;
  /**
   * Declared `throws` (`extern "dom" throws fn parse(s: string) -> i32;`):
   * the group is the catch-at-the-boundary kind. A host exception does not
   * end the rho call — the boundary's glue catches it and answers the
   * extern's own `Result[T, JsError]` (the checker wraps the declared
   * return automatically; `JsError { name, message }` carries the
   * exception's constructor name and message text). A group without the
   * mark keeps the default law: the exception propagates out of the export
   * call uncaptured. Refused beside `optional` (the optional dispatch has
   * no JS boundary to catch at) and beside a source-declared `Result`
   * return (the wrap is the mark's own doing — a double wrap has no
   * meaning).
   */
  throws?: boolean;
  /**
   * Declared `async` (`extern "host" async fn fetch(url: string) -> string;`):
   * the group is the asynchronous kind. The call returns at once — the wasm
   * import takes the declared parameters plus one trailing i32 ticket and
   * answers nothing — and the completion's `Result[T, JsError]` reaches the
   * rho closure the call site passes as its last argument when the host
   * resolves. The section's import row carries the mark with the resolve
   * export's ordinal (chapter 8); the boundary's glue drives the Promise the
   * host function answers. Refused beside `optional` and beside `throws`
   * (E0312).
   */
  async?: boolean;
  name: string;
  /**
   * The wasm import's FIELD name when it differs from the merged function
   * name: preview1's namespace is a fixed vocabulary every host binds by
   * the plain names (wasmtime natively), so an `extern
   * "wasi_snapshot_preview1"` import binds `fd_read`, never the
   * module-qualified spelling the rho_* groups keep (there the field is
   * the unit-qualified name — two units declaring one group's name bind
   * two distinct imports). Set at the merge, read by the checker's
   * signature and the emitter's import section.
   */
  wasmName?: string;
  /**
   * The exit intrinsic's mark, set at the merge for the compiler-owned
   * intrinsic module's `rho_process` extern: the one declaration whose
   * import is the process exit handoff. The emitter finds the unwind
   * build's exit landing by this mark — intrinsic identity, never the
   * import field a source spelling would derive — while the module law
   * keeps every other extern's field derived from its declaring unit.
   */
  intrinsicExit?: boolean;
  nameSpan: Span;
  /**
   * Type parameters, when the declaration wrongly carries them. They are
   * parsed only so `[T, U]` recovers cleanly; the checker rejects them (a
   * monomorphized call site has no host function to instantiate), so no
   * valid extern ever carries this field.
   */
  typeParams?: string[];
  typeParamBounds?: TypeParamBound[];
  params: Param[];
  returnType?: TypeExpr;
  span: Span;
}

/**
 * One member of an `extern "ns" class` body: the
 * host-side surface a declared opaque handle carries. A member lowers to
 * one wasm import the host binding implements — `rho_extern_<ns>` imports
 * whose field names the class and the member — with the receiver (for the
 * instance shapes) riding the handle object pointer the import already
 * receives. Overloads of one name live at distinct arities (the language's
 * resolution law); two members at the same name and arity refuse.
 */
export type ExternTypeMember =
  | {
      /** `new(params);` — the constructor: the host builds the object. */
      kind: "constructor";
      params: Param[];
      span: Span;
    }
  | {
      /** `static fn name(params) -> T;` — a static: no receiver. */
      kind: "static";
      name: string;
      nameSpan: Span;
      params: Param[];
      returnType?: TypeExpr;
      span: Span;
    }
  | {
      /** `fn name(self, params) -> T;` — a method: the receiver first. */
      kind: "method";
      name: string;
      nameSpan: Span;
      params: Param[];
      returnType?: TypeExpr;
      span: Span;
    }
  | {
      /** `get name() -> T;` — the accessor read. */
      kind: "getter";
      name: string;
      nameSpan: Span;
      returnType?: TypeExpr;
      span: Span;
    }
  | {
      /** `set name(value: T);` — the accessor write. */
      kind: "setter";
      name: string;
      nameSpan: Span;
      param: Param;
      span: Span;
    };

/**
 * An opaque host-object declaration:
 * `extern "ns" type Name;` — the bare handle, usable only as a value —
 * and `extern "ns" class Name { members }` — the same handle with its
 * host-side member surface spelled in rho. The declared type is a
 * reference-counted heap object holding an id into the host's object
 * table (the `[RC header][namespace][id]` record spec/abi.md chapter 5
 * spells); `ns` is the wasm import's module name for the member doors,
 * exactly as written between the quotes.
 */
export interface ExternTypeDecl {
  kind: "ExternTypeDecl";
  /** The `#[...]` attributes spelled directly above the declaration. */
  attributes?: Attribute[];
  /** The namespace, as written between the quotes (the member doors' module). */
  ns: string;
  /** Whether the `class` spelling (members follow) or the bare `type` form. */
  isClass: boolean;
  name: string;
  nameSpan: Span;
  members: ExternTypeMember[];
  span: Span;
}

// Type expressions

export type TypeExpr =
  | NamedType
  | UnitType
  | FnTypeExpr
  | DynTypeExpr
  | TupleTypeExpr
  | ArrayTypeExpr
  | ConstArgTypeExpr
  | ErrorType;

export interface NamedType {
  kind: "NamedType";
  name: string;
  typeArgs: TypeExpr[];
  span: Span;
}

/**
 * A trait object type, written `dyn Trait`. Values of this type are heap
 * boxes carrying a per-(concrete type, trait) vtable pointer plus the
 * concrete value as a strong reference. The trait must be a declared trait
 * name; type arguments are not part of the syntax (traits have no type
 * parameters of their own).
 */
export interface DynTypeExpr {
  kind: "DynTypeExpr";
  /** The trait's name as written, possibly module-qualified (`draw.Shape`). */
  name: string;
  span: Span;
}

export interface UnitType {
  kind: "UnitType";
  span: Span;
}

/**
 * A function type written `(T1, T2) -> R` or `() -> R`. The parentheses around
 * the parameter list are part of the syntax: a single-parameter type keeps
 * them (`(i32) -> i32`), and an empty list is `()` followed by `->` (without
 * the arrow, `()` is the unit type).
 */
export interface FnTypeExpr {
  kind: "FnTypeExpr";
  params: TypeExpr[];
  ret: TypeExpr;
  span: Span;
}

/**
 * A tuple type written `(T1, T2, ...)` with at least two element types: the
 * parenthesized list without `->` and without exactly one element. `()` is the
 * unit type and `(T)` is just `T`, so neither collides with this form.
 */
export interface TupleTypeExpr {
  kind: "TupleTypeExpr";
  elems: TypeExpr[];
  span: Span;
}

export interface ErrorType {
  kind: "ErrorType";
  span: Span;
}

/**
 * A constant expression written in a type position: the `4096` of
 * `sumTo[4096](xs)`, the `SIZE * 2` of `Row[f64, SIZE * 2]`, the length of
 * `[f64; N]` when `N` names a constant. The parser produces it wherever a
 * type-argument slot or a fixed-array length slot starts a constant
 * expression (an integer literal, a leading `-`, or a name — bare or
 * module-qualified — followed by an arithmetic operator); a bare name with
 * no operator stays a `NamedType`, because the same spelling names a type
 * (`Pair[T]`) and a constant (`Row[SIZE]`) and only the checker can tell
 * them apart. The checker folds the expression under the const-argument
 * law (E0321) — literals, `const` items and the enclosing declaration's own
 * `const` parameters, arithmetic over them — and the value lands in the
 * instantiation; anything runtime-shaped (a call, a mutable binding) is
 * refused by name.
 */
export interface ConstArgTypeExpr {
  kind: "ConstArgTypeExpr";
  /** The constant expression exactly as written. */
  expr: Expr;
  span: Span;
}

/**
 * A fixed-array type written `[T; N]` — an inline, unboxed sequence of
 * exactly `N` elements. Legal in every type position; the `[` that leads an
 * EXPRESSION is the array literal, so the two never collide (the grammar
 * disambiguates by position, not by shape). The length must be a plain
 * positive integer literal — the parser enforces the literal shape, the
 * checker refuses `N = 0` and refuses a heap-typed `T`.
 */
export interface ArrayTypeExpr {
  kind: "ArrayTypeExpr";
  elem: TypeExpr;
  /** The length as written (its decimal digits), for diagnostics and printing. */
  lengthText: string;
  /** The length's value; always >= 1 on a well-formed type (0 is a checker error). */
  length: number;
  /**
   * The length written as an associated-const projection (`T.CAP`, where `T`
   * is a type parameter whose bounds name a trait declaring `const CAP`).
   * The parser fills it instead of a literal length; the checker resolves it
   * per instantiation — the projection's impl binding is a compile-time
   * scalar, and its value lands in `length` (and `lengthText`) when the type
   * materializes, so every downstream consumer reads the ordinary literal
   * fields.
   */
  lengthProj?: { head: string; headSpan: Span; member: string; memberSpan: Span };
  /**
   * The length written as a constant expression (`[f64; N]` over a `const`
   * parameter, `[f64; SIZE * 2]` over a `const` item). The parser fills it
   * when the slot starts an integer literal with a suffix or a `-`, or a
   * name followed by an arithmetic operator; the plain literal and the
   * `T.CAP` projection keep their own fields. The checker folds it per
   * resolution under the const-argument law and lands the value in
   * `length`/`lengthText`, so every downstream consumer reads the ordinary
   * literal fields — the same law `lengthProj` follows.
   */
  lengthExpr?: Expr;
  span: Span;
}

// Statements

export type Stmt =
  | LetStmt
  | AssignStmt
  | WhileStmt
  | ForStmt
  | ReturnStmt
  | BreakStmt
  | ContinueStmt
  | DeferStmt
  | ExprStmt;

/**
 * `defer <statement>;` — a deferred action for the enclosing block. The
 * action's operands (a call's receiver and arguments, an assignment's value
 * and its target's base and index) evaluate when the `defer` statement runs;
 * the action itself runs on every exit of the enclosing block — the natural
 * end, every `break`/`continue` leaving it, every `return` and every `?`
 * that leaves the function through it — last registered first. The inner
 * statement is exactly an expression statement over a call or an assignment;
 * every other statement form is refused (a `let`, a loop or a control
 * transfer has no action the exits could replay).
 */
export interface DeferStmt {
  kind: "DeferStmt";
  /** The deferred action, kept as the written statement so printing round-trips. */
  stmt: ExprStmt | AssignStmt;
  span: Span;
}

export interface LetStmt {
  kind: "LetStmt";
  isMut: boolean;
  name: string;
  nameSpan: Span;
  /**
   * Tuple destructuring: `let (a, b) = t;`. When present, `name`/`nameSpan`
   * are unused placeholders and the binding list defines the names.
   */
  destructure?: DestructurePattern;
  /**
   * The early-exit binding: `let PATTERN = EXPR else { BLOCK };`. When
   * present, `name`/`nameSpan` are unused placeholders, `elseBlock` is set,
   * and the pattern is a REFUTABLE one: the matched expression evaluates
   * once, a match declares the pattern's bindings into the ENCLOSING block
   * exactly like an ordinary `let`'s (mutability rides the statement's
   * `isMut`, like a destructuring let), and a miss runs `elseBlock` without
   * the bindings in scope. The else block must always leave — a `return`, a
   * `break`/`continue`, an `unreachable` trap, or another never-returning
   * shape; normal completion is a compile error. Read `pattern` before
   * `name`, and `deferred` before `init` (an early-exit binding always has
   * the initializer and never an annotation — the parser refuses both).
   */
  pattern?: Pattern;
  /** The always-leaving block of the `let ... else` form (see `pattern`). */
  elseBlock?: BlockExpr;
  type?: TypeExpr;
  /**
   * The initializer expression. Meaningful only when `deferred` is unset:
   * a deferred declaration `let x: T;` has no initializer, and the parser
   * fills this field with a zero-width `UnitLitExpr` placeholder so every
   * consumer can rely on `init` being present. Read `deferred` first.
   */
  init: Expr;
  /**
   * Deferred initialization: `let x: T;` declares the binding without a
   * value. The first plain assignment `x = v` initializes it — exactly one
   * on a non-`mut` binding, any number on a `let mut` — and every read
   * before that assignment is a compile error. Only simple named bindings
   * defer; a destructuring pattern (or an annotation-less binding) cannot.
   */
  deferred?: boolean;
  span: Span;
}

/**
 * The `(a, b, ..)` binding list of a destructuring `let` or `for`. Every
 * element is a plain name, the wildcard `_`, or a nested pattern in
 * parentheses; the bindings are immutable, exactly like every other `let` /
 * `for` binding. At least two elements are required: `(x)` would be a
 * parenthesized `x`, not a pattern.
 */
export type DestructureElem =
  | { kind: "name"; name: string; nameSpan: Span; wildcard: boolean }
  | { kind: "nested"; pattern: DestructurePattern; span: Span };

export interface DestructurePattern {
  kind: "DestructurePattern";
  elems: DestructureElem[];
  span: Span;
}

export type AssignOp =
  | "="
  | "+="
  | "-="
  | "*="
  | "/="
  | "%="
  | "&="
  | "|="
  | "^="
  | "<<="
  | ">>=";

export type AssignTarget = VarTarget | FieldTarget | IndexTarget;

export interface VarTarget {
  kind: "VarTarget";
  name: string;
  span: Span;
}

export interface FieldTarget {
  kind: "FieldTarget";
  object: Expr;
  field: string;
  fieldSpan: Span;
  span: Span;
}

/**
 * An index-assignment target: `a[i] = v` (and the compound forms `a[i] += v`),
 * or a bracket list write `a[i, j] = v`. Sugar over the receiver's element
 * write — for `Array[T]` the one-component form is exactly `a.set(i, v)` and
 * for `Bytes` exactly `b.set(i, v)`, with the same bounds check and trap span;
 * a list of two or more components lowers to the receiver's `set` (an
 * `impl Index` overload) with the components and the written value as the
 * call's arguments in written order. Other types do not support index
 * assignment and are rejected by the checker.
 */
export interface IndexTarget {
  kind: "IndexTarget";
  object: Expr;
  /** The bracket's index components, in written order (the value is not one of them). */
  indices: Expr[];
  span: Span;
}

export interface AssignStmt {
  kind: "AssignStmt";
  target: AssignTarget;
  op: AssignOp;
  value: Expr;
  span: Span;
}

/**
 * The divergence loop as an EXPRESSION: `loop { BODY }` — no condition, no
 * exit except `break` (optionally labeled), `return`, or a trap. Like `if`
 * and `match` it is an expression in every position; statement position is
 * the ordinary expression statement (the value is discarded). Its value is
 * the join of its break exits: every `break EXPR;` targeting it contributes
 * EXPR's type and every bare `break;` contributes unit, and all exits must
 * agree. When no break targets the loop, its value is never observed — the
 * checker answers the expected type (unit when there is none), the same
 * never-observed law the other diverging forms use; a body with no `break`
 * anywhere (closures excluded) is PROVEN diverging and treats the loop like
 * `return` for everything downstream. Lowered as the ordinary `while` shape
 * with a constant-true condition, the break value riding a loop-result local
 * (the break site stores, the loop's join loads) — no new IR, runtime or RC
 * shape exists for it.
 */
export interface LoopExpr {
  kind: "LoopExpr";
  /**
   * A loop label written before the keyword: `outer: loop { ... }`, exactly
   * as on `while` and `for` — `break outer;` / `continue outer;` inside the
   * body target this loop.
   */
  label?: string;
  labelSpan?: Span;
  body: BlockExpr;
  span: Span;
}

export interface WhileStmt {
  kind: "WhileStmt";
  /**
   * A loop label written before the keyword: `outer: while cond { ... }`.
   * `break outer;` / `continue outer;` inside the body (however deeply nested
   * in inner loops) target this loop. Labels must be unique among the loops
   * enclosing any point; the checker enforces that.
   */
  label?: string;
  labelSpan?: Span;
  /**
   * The pattern of a `while let PATTERN = EXPR { ... }` loop. When present the
   * loop re-evaluates `cond` every iteration: a match runs the body with the
   * pattern's bindings in scope, a non-match ends the loop. The pattern must
   * be refutable (an irrefutable one is rejected — the loop could never exit
   * through the pattern, so `while true` is the honest spelling).
   */
  letPattern?: Pattern;
  cond: Expr;
  body: BlockExpr;
  span: Span;
}

/**
 * What a `for` statement iterates. The `range` kind is the literal range
 * spelling written in the header (`a..b` exclusive, `a..=b` inclusive) — the
 * head spelling that keeps the specialized counter lowering (the record's
 * builtin-sequence law); an open form there (`for x in a..`) carries
 * `undefined` and refuses at the check naming the unset-endpoint law. The
 * `expr` kind is every other iterable: an `Array[T]`/`Set`/`Map`/string/
 * `Bytes` expression, or a range VALUE (the compiler-provided `Range`
 * struct — a bound range, a stepped or reversed one), whose iteration rides
 * the iterator shape (the loop owns the value, `next` pulls
 * one `Option[Item]` per turn).
 */
export type ForIterable =
  | { kind: "range"; start?: Expr; end?: Expr; inclusive: boolean; span: Span }
  | { kind: "expr"; expr: Expr };

export interface ForStmt {
  kind: "ForStmt";
  /** A loop label, exactly as on `while`: `outer: for x in items { ... }`. */
  label?: string;
  labelSpan?: Span;
  /** The loop variable; immutable inside `body`. */
  name: string;
  nameSpan: Span;
  /**
   * Tuple destructuring of the loop variable: `for (k, v) in m { ... }`.
   * When present, `name`/`nameSpan` are unused placeholders.
   */
  destructure?: DestructurePattern;
  /**
   * The element's index bound alongside it: `for i, v in items { ... }` (and
   * `for i, (k, v) in pairs { ... }` combined with destructuring). Only the
   * collection form accepts it — a range loop's variable already is the
   * counter — and the index is an immutable i32, 0-based, stepping with the
   * iteration exactly like the loop variable.
   */
  indexName?: string;
  indexNameSpan?: Span;
  /**
   * True when the header spelled `for mut x in ...`: the element bindings
   * (the loop variable, every destructured name) are mutable bindings — the
   * body may write through them (field writes, builtin mutators, index
   * writes) under the one mutability law. The optional index binding (`for
   * i, v in ...`) stays an immutable counter either way.
   */
  mutVars?: boolean;
  iterable: ForIterable;
  /**
   * The second half of the two-sequence zip form: `for a, b in xs, ys` binds
   * `a` over `iterable` and `b` over `second.iterable`, position-wise to the
   * shorter side. When present the header carried exactly two plain names
   * before `in` and two collection sequences after it; `name`/`nameSpan` are
   * the first element binding and `second.name`/`second.nameSpan` the second
   * (neither is an index). Both sequences evaluate once, in order, at loop
   * entry, and each side keeps its own single-sequence iteration law (arrays
   * read live through the entry window, tables fail-fast on their
   * modification counter, strings decode in place, Bytes read the entry
   * length).
   */
  second?: { name: string; nameSpan: Span; iterable: ForIterable };
  body: BlockExpr;
  span: Span;
}

export interface ReturnStmt {
  kind: "ReturnStmt";
  value?: Expr;
  span: Span;
}

export interface BreakStmt {
  kind: "BreakStmt";
  /**
   * The loop label this break exits, written as `break outer;`. When absent
   * the break applies to the innermost enclosing loop. The label must name an
   * enclosing loop of the same function (closures start a fresh label scope).
   * A labeled break never carries a value: `break outer;` exits contributing
   * unit.
   */
  label?: string;
  labelSpan?: Span;
  /**
   * The value the break hands out: `break EXPR;` targets a `loop` expression,
   * and the loop's value is the join of its break values (a bare `break`
   * contributes unit). Only a `loop` accepts it — a `break` with a value
   * inside a `while` or a `for` is refused, naming `loop` as the spelling
   * that hands a value out. A lone identifier before the semicolon resolves
   * as a loop label when an enclosing loop carries it; otherwise it parses as
   * this value expression (`break found;` hands `found` out).
   */
  value?: Expr;
  span: Span;
}

export interface ContinueStmt {
  kind: "ContinueStmt";
  /**
   * The loop label this continue re-runs, written as `continue outer;`. When
   * absent the continue applies to the innermost enclosing loop.
   */
  label?: string;
  labelSpan?: Span;
  span: Span;
}

export interface ExprStmt {
  kind: "ExprStmt";
  expr: Expr;
  hasSemi: boolean;
  span: Span;
}

// Expressions

type UnaryOp = "-" | "!";

export type BinaryOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "=="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | "&&"
  | "||";

export type Expr =
  | IntLitExpr
  | FloatLitExpr
  | BoolLitExpr
  | CharLitExpr
  | StringLitExpr
  | BytesLitExpr
  | InterpStringExpr
  | UnitLitExpr
  | IdentExpr
  | PathExpr
  | UnaryExpr
  | BinaryExpr
  | CallExpr
  | FieldExpr
  | IndexExpr
  | SliceExpr
  | RangeExpr
  | TryExpr
  | AwaitExpr
  | CastExpr
  | StructLitExpr
  | TupleExpr
  | ArrayLitExpr
  | MapLitExpr
  | SetLitExpr
  | BlockExpr
  | IfExpr
  | MatchExpr
  | LoopExpr
  | ClosureExpr
  | SpreadExpr
  | ComptimeExpr
  | ErrorExpr;

/**
 * A call-site spread argument, `f(prefix, xs...)`: the written expression's
 * elements (an `Array[T]` or `Slice[T]`) append after the spread-free
 * arguments to fill a variadic callee's rest parameter. The parser accepts
 * it only as the LAST argument of an argument list — a comma after a spread
 * is a pointed syntax error — and the checker answers every other position
 * (a bare `xs...` expression, a spread to a non-variadic callee) with the
 * refusal that names the shape. The inner expression keeps its own span; the
 * spread's span covers `expr...` whole.
 */
export interface SpreadExpr {
  kind: "SpreadExpr";
  expr: Expr;
  span: Span;
}

/**
 * The opt-in compile-time evaluation prefix: `const T: T2 = comptime f(args);`.
 * The parser accepts `comptime` before any prefix expression; the checker
 * confines the form — a ComptimeExpr is legal ONLY as a whole top-level
 * constant's initializer, and the expression it wraps must be one call — so
 * `comptime` everywhere else refuses with the pointed spelling (E0321). The
 * wrapped call evaluates at compile time under the build's stated budgets
 * (steps and depth): the callee must be a function whose body the compiler
 * holds and whose evaluation stays pure (no externs, no I/O, no clocks), and
 * the result becomes the constant's compile-time value — a heap aggregate in
 * the static pool, a scalar the folded family carries — exactly the shapes
 * the aggregate-constant law already serves.
 */
export interface ComptimeExpr {
  kind: "ComptimeExpr";
  /** The wrapped expression: the checker accepts exactly one call here. */
  expr: Expr;
  span: Span;
}

export interface IntLitExpr {
  kind: "IntLitExpr";
  raw: string;
  value: bigint;
  suffix?: string;
  span: Span;
}

export interface FloatLitExpr {
  kind: "FloatLitExpr";
  raw: string;
  value: number;
  suffix?: string;
  span: Span;
}

export interface BoolLitExpr {
  kind: "BoolLitExpr";
  value: boolean;
  span: Span;
}

export interface CharLitExpr {
  kind: "CharLitExpr";
  value: number;
  span: Span;
}

export interface StringLitExpr {
  kind: "StringLitExpr";
  value: string;
  /**
   * The token's exact source text when the literal was written as a raw
   * triple-quoted string (`"""…"""`): the value's own spelling, which the
   * formatter prints as written — the raw form's lines, indentation and the
   * `\"""` guard cannot be re-encoded from the stripped value. Undefined for
   * ordinary quoted literals, which the formatter re-escapes canonically.
   */
  raw?: string;
  span: Span;
}

/**
 * A bytes literal `b"\xFF\x00"`: raw content bytes, never text. `bytes` holds
 * the escaped content as one number per byte (0-255); the literal builds a
 * fresh `Bytes` object at run time, so every mention owns its buffer.
 */
export interface BytesLitExpr {
  kind: "BytesLitExpr";
  bytes: number[];
  span: Span;
}

/**
 * The parsed format spec of a `${expr:spec}` interpolation piece: a compact
 * field mini-grammar over the std/fmt `Spec` knobs, extended with the
 * alignment letters, digit grouping, the radix prefix, the exponent types
 * and a dynamic width or precision (`${expr}`, an i32 expression evaluated
 * at run time). The parser accepts only well-formed grammars (the strict
 * element order below); whether a spec applies to the embedded expression's
 * type is the checker's law.
 *
 *   spec := flags? width? ('.' prec)? type?
 *   flags := ('<' | '>' | '^')? ('+')? ('0')? (',')? ('#')?   ; each at most once
 *   width := digits | '${' expr '}'                            ; dynamic, i32
 *   prec  := digits | '${' expr '}'                            ; dynamic, i32
 *   type  := 'e' | 'E' | 'x' | 'X' | 'o' | 'b' | 'd' | (none)
 */
export interface InterpFormatSpec {
  /** The spec text exactly as written, without the leading `:`. */
  text: string;
  /** Span of the spec text (after the `:`, before the `}`), in file coordinates. */
  span: Span;
  /**
   * The written alignment letter: `<` pads right, `^` centers, `>` pads
   * left. Absent when no letter was written — the type's own default then
   * decides (numbers right-align, the string/bool/char plain forms
   * left-align), so an explicit `>` on a plain form must stay visible.
   */
  align: "left" | "right" | "center" | undefined;
  /** `0`: pad numbers with zeros after the sign. */
  zero: boolean;
  /** `+`: a nonnegative finite number carries an explicit `+`. */
  plus: boolean;
  /** `,`: group an integer's digits in threes (`1234567` as `1,234,567`). */
  group: boolean;
  /** `#`: a radix type spells its prefix (`#x` as `0xff`). */
  prefix: boolean;
  /** Minimum width of the whole result in characters (0 = no padding). */
  width: number;
  /** The `${expr}` the width comes from at run time, when one was written. */
  widthExpr: Expr | undefined;
  /** Whether `.prec` was written. */
  hasPrec: boolean;
  /** The digits after `.` (meaningful only when `hasPrec`). */
  prec: number;
  /** The `${expr}` the precision comes from at run time, when one was written. */
  precExpr: Expr | undefined;
  /** The type letter, when one was written (`d` is the explicit decimal). */
  type: "b" | "d" | "e" | "E" | "o" | "x" | "X" | undefined;
}

/** One piece of an interpolated string: literal text, or an embedded expression in `${...}`. */
export type InterpPart =
  | { kind: "text"; value: string }
  | { kind: "expr"; expr: Expr; spec?: InterpFormatSpec };

/** A string with at least one embedded expression, such as `"total: ${total}"`. */
export interface InterpStringExpr {
  kind: "InterpStringExpr";
  parts: InterpPart[];
  span: Span;
}

export interface UnitLitExpr {
  kind: "UnitLitExpr";
  span: Span;
}

export interface IdentExpr {
  kind: "IdentExpr";
  name: string;
  span: Span;
}

export interface PathExpr {
  kind: "PathExpr";
  segments: string[];
  /**
   * Each segment's own source span, parallel to `segments`. The parser fills
   * it for the dot-separated paths it parses (`json.parse`, `Result.Ok`);
   * synthesized paths (the driver's collapsed module forms) may omit it.
   * The checker's local-head desugar uses the spans as the desugared field
   * chain's `fieldSpan`s, so hover and go-to-definition stay pointed at the
   * segment that was written.
   */
  segmentSpans?: Span[];
  span: Span;
}

export interface UnaryExpr {
  kind: "UnaryExpr";
  op: UnaryOp;
  operand: Expr;
  span: Span;
}

export interface BinaryExpr {
  kind: "BinaryExpr";
  op: BinaryOp;
  left: Expr;
  right: Expr;
  span: Span;
}

export interface CallExpr {
  kind: "CallExpr";
  callee: Expr;
  args: Expr[];
  /**
   * Explicit type arguments at the call site, `f[T, U](...)` — parsed only
   * when the bracketed list follows a named callee head (`f`, `mod.f`,
   * `Enum.Variant`, or the `Type.new` constructor sugar) and is itself
   * directly followed by `(`; anything else stays an index/slice postfix.
   * The checker unifies them against the callee's type parameters (a generic
   * function's, a generic enum's at a variant constructor, or the builtin
   * constructor sugar's type) and pins those parameters so inference fills
   * only the rest.
   */
  typeArgs?: TypeExpr[];
  span: Span;
}

export interface FieldExpr {
  kind: "FieldExpr";
  object: Expr;
  field: string;
  fieldSpan: Span;
  span: Span;
}

/**
 * An indexed read: `a[i]`, or a bracket index list `a[i, j]`. Sugar over the
 * receiver's element read — for `Array[T]` the one-component form is exactly
 * `a.get(i)` and for `Bytes` exactly `b.get(i)` (same bounds check, same trap
 * span); a list of two or more components lowers to the receiver's `get` (an
 * `impl Index` overload) with the components as the call's arguments in
 * written order — no index array and no tuple is built, whatever the arity.
 * The checker rejects indexing on any other type.
 */
export interface IndexExpr {
  kind: "IndexExpr";
  object: Expr;
  /** The bracket's index components, in written order (arity 1 the common case). */
  indices: Expr[];
  /**
   * The bracket RANGE LIST mark (`g[0..4, 0..3]`, `g[..4, 0..3]`, computed
   * roots included): every component spelled a range at the bracket's own
   * level, so the checker resolves the list through an `impl Index`
   * overload taking the `Array[Range]` the components spell — the same
   * argument shape the method spelling's literal reaches the overload
   * through. A plain index list (the components as the call's arguments)
   * leaves this unset; the printer ignores it (the components print as
   * written).
   */
  rangeList?: boolean;
  span: Span;
}

/**
 * A slice view: `xs[start..end]`. Sugar over the receiver's borrowing window
 * — for an `Array[T]` binding it is a `Slice[T]` (a `Bytes` binding yields
 * `Slice[byte]`), at no allocation: the view is three scalar words (owner,
 * start, len) copied out of the source. A bound is evaluated once when
 * written; the range is checked at runtime (`0 <= start <= end <=` the
 * source's length) and out-of-range TRAPS with the element access's kind-1
 * record — never clamps. The checker refuses every source but a named
 * binding of `Array[T]`, `Bytes` or `Slice[T]` (the view needs an owner
 * whose scope contains the slice's — slicing a binding of `Array`/`Bytes`
 * moves it, the move law).
 *
 * An OPEN bound (`xs[..end]`, `xs[start..]`, `xs[..]`) is `undefined`: the
 * design record's open-end law resolves it to `0` (start) or the source's
 * length (end) before the borrowing walk — the desugaring rides the
 * existing slice lowering (the start constant and the already-read length),
 * so an open slice allocates nothing and lowers nothing new. `..=` has no
 * slice reading anywhere (a slice's end is exclusive — the design record's
 * slice law); the parser refuses it naming that law.
 */
export interface SliceExpr {
  kind: "SliceExpr";
  object: Expr;
  /** The lower bound, `undefined` when the open spelling left it unset. */
  start?: Expr;
  /** The upper bound, `undefined` when the open spelling left it unset. */
  end?: Expr;
  span: Span;
}

/**
 * A range value: `a..b` (end exclusive) or `a..=b` (end inclusive) as an
 * ordinary expression — the design record's range law. The value type is the
 * compiler-provided `Range` struct (four `i32` words: start, end, step,
 * flags), so the endpoints check as `i32` and the value rides every
 * placement a value struct rides. `..` and `..=` bind looser than every
 * operator in the statements reference's table and tighter than assignment:
 * each endpoint parses at the loosest operator level, so `0..n - 1` is
 * `0..(n - 1)` and `a == b..c == d` is `(a == b)..(c == d)` (a type error at
 * the check, never a different grouping).
 *
 * An open form (`..b`, `a..`, `..`, `..=b`) leaves the side `undefined`:
 * inside a bracket the slice reading consumes it before any value forms
 * (the open-end sugar), and everywhere else the literal spelling is refused
 * at compile time naming the law — outside a sized context a range with an
 * unset endpoint has no iteration and no length.
 */
export interface RangeExpr {
  kind: "RangeExpr";
  /** The lower bound, `undefined` when the open spelling left it unset. */
  start?: Expr;
  /** The upper bound, `undefined` when the open spelling left it unset. */
  end?: Expr;
  inclusive: boolean;
  span: Span;
}

export interface TryExpr {
  kind: "TryExpr";
  expr: Expr;
  span: Span;
}

/**
 * The `await` prefix (`let page = await fetch(url)?;`): suspend the
 * enclosing `async fn` until the operand resolves, answering the delivered
 * value. Two operand kinds type: a future value (an `async fn` call's
 * answer — the call consumed by this await) and an async extern call with
 * no explicit completion (its `Result[T, JsError]` delivery resumes the
 * frame). The grammar accepts the word anywhere an expression starts; the
 * checker holds the position law — an await fills a statement (a `let`'s
 * whole initializer, an expression statement, an assignment's whole right
 * side, each optionally under `?`) inside an `async fn`, and refuses
 * everywhere else, naming the enclosing function.
 */
export interface AwaitExpr {
  kind: "AwaitExpr";
  expr: Expr;
  span: Span;
}

/**
 * A postfix type conversion: `expr as Target` (for example `count as i64`).
 * The scalar pairs ride the compiler's cast table; a pair the table does not
 * own converts through the project's `impl From[S] for T` (the `from` method
 * the impl carries). The fallible spelling `expr as? Target` rides `impl
 * TryFrom[S] for T` and answers `Result[T, E]` — it never borrows the
 * scalar table, which is total.
 */
export interface CastExpr {
  kind: "CastExpr";
  expr: Expr;
  targetType: TypeExpr;
  /** The `as?` spelling: the conversion goes through `impl TryFrom`, answering `Result[T, E]`. */
  fallible?: true;
  span: Span;
}

export interface StructLitField {
  name: string;
  nameSpan: Span;
  value: Expr;
  /**
   * Punned field: written as a bare identifier (`P { x, y }`), the field
   * name standing for the in-scope binding of the same name. The parser
   * desugars the pun to exactly the longhand `field: field` — `value` is
   * the identifier at `nameSpan` — so the checker, the RC pass and the
   * lowering all see the expression the pun abbreviates. Absent on a
   * longhand field (`P { x: x }` stays longhand; the formatter prints it
   * back verbatim, punned only for input written punned).
   */
  punned?: true;
  span: Span;
}

export interface StructLitExpr {
  kind: "StructLitExpr";
  name: string;
  nameSpan: Span;
  /** Explicit type arguments: `Pair[i32] { a: 1, b: 2 }`. Usually absent. */
  typeArgs?: TypeExpr[];
  fields: StructLitField[];
  /**
   * Struct update: `P { x: 7, ..base }` — the one optional base expression.
   * Listed fields override in written order; every unlisted field copies
   * field-wise from `base`, which is read, never consumed. Absent on a plain
   * literal.
   */
  base?: Expr;
  span: Span;
}

/**
 * A tuple expression `(a, b, ...)` with at least two elements. Tuples are
 * immutable fixed-size products; elements are accessed by integer index
 * (`t.0`, `t.1`) and destructured by `let (x, y) = t;` / `for (x, y) in ...`.
 * There are no single-element tuples: `(x)` is just `x`.
 */
export interface TupleExpr {
  kind: "TupleExpr";
  elems: Expr[];
  span: Span;
}

/**
 * An array literal `[a, b, ...]`. The element type is inferred from the
 * context when one is written (an annotation, a parameter, a return
 * position), and otherwise from the first element; every other element must
 * have that same type — there is no heterogeneous fallback.
 *
 * The repeat spelling `[v; N]` (`[0.0; 16]`) carries `repeat` with the
 * literal count and holds the ONE value expression in `elems[0]`: a
 * fixed-array literal whose every slot is a copy of `v` (the sharing law the
 * `Array.new(count, fill)` constructor carries — `v` must be
 * value-semantic).
 */
export interface ArrayLitExpr {
  kind: "ArrayLitExpr";
  elems: Expr[];
  /** Present only on the repeat spelling `[v; N]`: the element count. */
  repeat?: {
    count: number;
    /**
     * The count written as an associated-const projection (`[0.0; T.CAP]`).
     * The parser fills it instead of a literal count; the checker resolves
     * the projection per instantiation and lands the value in `count`, the
     * same law the fixed-array type's `lengthProj` follows.
     */
    countProj?: { head: string; headSpan: Span; member: string; memberSpan: Span };
    /**
     * The count written as a constant expression (`[0.0; N]` over a `const`
     * parameter, `[0.0; SIZE * 2]` over a `const` item). The checker folds
     * it per instantiation under the const-argument law and lands the value
     * in `count` — the same law the fixed-array type's `lengthExpr`
     * follows.
     */
    countExpr?: Expr;
  };
  span: Span;
}

/** One `key: value` entry of a map literal. */
export interface MapLitEntry {
  key: Expr;
  value: Expr;
  span: Span;
}

/**
 * A map literal `{k: v, ...}`: each entry builds the same insert the
 * `Map.set` method performs, in written order (later entries overwrite
 * earlier ones for a repeated key, exactly like an explicit `set`).
 */
export interface MapLitExpr {
  kind: "MapLitExpr";
  entries: MapLitEntry[];
  span: Span;
}

/**
 * A set literal `{a, b, ...}`: elements are added in written order through
 * the same insert `Set.add` performs. The empty set has no literal — write
 * `Set.new()`; `{}` is the empty map.
 */
export interface SetLitExpr {
  kind: "SetLitExpr";
  elems: Expr[];
  span: Span;
}

export interface BlockExpr {
  kind: "BlockExpr";
  stmts: Stmt[];
  tail?: Expr;
  span: Span;
}

export interface IfExpr {
  kind: "IfExpr";
  /**
   * The pattern of an `if let PATTERN = EXPR { ... } else { ... }`. When
   * present `cond` is the matched expression, not a bool condition: a match
   * evaluates the then-branch with the pattern's bindings in scope, a
   * non-match takes the else branch (an `else if let` chain nests as the
   * usual IfExpr elseBranch). The pattern must be refutable — an irrefutable
   * one is rejected, because the else could never run and a plain `let` is
   * the honest spelling.
   */
  letPattern?: Pattern;
  cond: Expr;
  thenBranch: BlockExpr;
  elseBranch?: BlockExpr | IfExpr;
  span: Span;
}

export interface MatchArm {
  pattern: Pattern;
  /**
   * The arm body was written in the shorthand `return` form — `_ => return 9,`
   * — and the parser desugared it into the exact block arm the explicit
   * spelling `_ => { return 9; }` produces (one ReturnStmt, no tail). The
   * checker and the lowerer see the ordinary block arm, so divergence typing
   * and dead-completed-path handling need no new rule; the flag exists so the
   * formatter prints the written shape back instead of inventing braces (the
   * same spelling-carrying law as VariantPat's hasParens).
   */
  shorthandReturn?: boolean;
  /**
   * Optional guard: `pat if cond => body`. `cond` is a bool expression over
   * the arm's bindings, evaluated only after the pattern matches; when it is
   * false the arm falls through to the next one. A guarded arm never counts
   * toward exhaustiveness.
   */
  guard?: Expr;
  body: Expr;
  span: Span;
}

export interface MatchExpr {
  kind: "MatchExpr";
  scrutinee: Expr;
  arms: MatchArm[];
  span: Span;
}

/**
 * A closure expression: `fn(x: i32) -> i32 { ... }`. Parameter types and the
 * return type are required, matching top-level function declarations. Names
 * from enclosing scopes that the body references are captured by value at
 * closure creation; they are immutable inside the body. Each closure
 * expression site compiles to its own module-level function plus a heap
 * "environment" object holding the captured values.
 *
 * The light form `fn(a, b) => expr` spells bare parameter names and a single
 * expression body: the parameter types and the return type are inferred from
 * the expected fn type at the site (argument position, annotated `let`,
 * returns). Untyped parameters carry an `ErrorType` placeholder until the
 * checker binds the expected fn type's parameter types, and `body` wraps the
 * single expression as the block's tail so checking and lowering see one
 * shape.
 */
export interface ClosureExpr {
  kind: "ClosureExpr";
  params: Param[];
  returnType: TypeExpr;
  body: BlockExpr;
  /** Present only on the light `fn(a, b) => expr` form; `body` is its block. */
  light?: { body: Expr };
  span: Span;
}

export interface ErrorExpr {
  kind: "ErrorExpr";
  span: Span;
}

// Patterns

export type Pattern =
  | WildcardPat
  | IdentPat
  | TypedBindPat
  | LitPat
  | VariantPat
  | StructPat
  | TuplePat
  | RangePat
  | OrPat
  | AtPat
  | SlicePat
  | ErrorPat;

/**
 * A tuple pattern: `(a, b)`, `(a, (b, c))`, `(x, _)`. It matches a tuple
 * value element-wise; every element is a nested pattern, so literals,
 * wildcards, bindings and enum/struct/tuple patterns all nest. At least two
 * elements are required (a one-element list is a parenthesized pattern, not
 * a tuple).
 */
export interface TuplePat {
  kind: "TuplePat";
  elems: Pattern[];
  span: Span;
}

export interface WildcardPat {
  kind: "WildcardPat";
  span: Span;
}

export interface IdentPat {
  kind: "IdentPat";
  name: string;
  span: Span;
}

/**
 * A typed binding pattern, written `name: Type` in a match arm over a trait
 * object: the downcast form. The arm matches when the box's concrete type is
 * exactly `Type` (the object's vtable names the concrete type), and the name
 * then binds the boxed value as that concrete type. The type must implement
 * the scrutinee's trait — a pattern naming a type outside the trait's impls
 * is refused at compile time, never silently dead.
 */
export interface TypedBindPat {
  kind: "TypedBindPat";
  name: string;
  nameSpan: Span;
  /** The concrete type written after the colon, exactly as written. */
  ty: TypeExpr;
  span: Span;
}

export interface LitPat {
  kind: "LitPat";
  value: IntLitExpr | FloatLitExpr | BoolLitExpr | CharLitExpr | StringLitExpr;
  span: Span;
}

export interface VariantPat {
  kind: "VariantPat";
  enumName?: string;
  variantName: string;
  fields: Pattern[];
  /**
   * The qualified pattern was written with a paren list. `Opt.None` and
   * `Opt.None()` parse to the same empty `fields` — the checker treats the
   * two as the same zero-payload match — but the formatter prints the shape
   * that was written, so the flag carries the spelling. (The unqualified
   * pattern never sets it: `Some` there parses as an IdentPat, a different
   * node, and only the parenthesized spelling produces a VariantPat.)
   */
  hasParens?: boolean;
  span: Span;
}

export interface StructPatField {
  name: string;
  nameSpan: Span;
  /** The sub-pattern after `:`, or a shorthand binding when written bare. */
  pattern: Pattern;
  span: Span;
}

/**
 * A struct pattern: `Point { x, y }` or `Point { x: px, y: py }`. Named fields
 * may be written in any order and bind by name; duplicates and unknown names
 * are compile errors. A pattern may also carry one `..` rest, in any position,
 * which absorbs the unlisted fields without binding them: `Point { x, .. }`.
 */
export interface StructPat {
  kind: "StructPat";
  name: string;
  /** The named fields, in written order (the `..` rest is not an entry). */
  fields: StructPatField[];
  /**
   * The `..` rest pattern, when written: `before` counts how many entries of
   * `fields` were written ahead of it (so the formatter can print `..` back in
   * its written position) and `span` covers the `..` token. Undefined when the
   * pattern lists every field.
   */
  rest?: { before: number; span: Span };
  span: Span;
}

/** Endpoint literal of a range pattern: integer (possibly negative) or char. */
export type RangeEndpoint = IntLitExpr | CharLitExpr | FloatLitExpr;

/**
 * A range pattern: `1..=5` (inclusive) or `1..5` (exclusive). Allowed over
 * `i32`, `i64`, `byte` and `char` scrutinees only. A range never satisfies
 * exhaustiveness.
 */
export interface RangePat {
  kind: "RangePat";
  start: RangeEndpoint;
  end: RangeEndpoint;
  inclusive: boolean;
  span: Span;
}

/**
 * An or-pattern: `A(x) | B(x) => body`. Alternatives are tried left to right;
 * the body runs once with the bindings of the first alternative that matched.
 * Every alternative must bind the same name set with the same types.
 */
export interface OrPat {
  kind: "OrPat";
  alts: Pattern[];
  span: Span;
}

/**
 * An at-binding: `v @ subpattern`. The name binds the WHOLE value this
 * position matches while the sub-pattern checks it — `Some(v @ 1..=9)` both
 * tests the payload against the range and binds it to `v`. The `@` may
 * appear wherever patterns appear (match arms, `if let`, `while let`,
 * nested in variant/struct/tuple payload positions); the binding and the
 * sub-pattern's own bindings all live in the arm's scope.
 */
export interface AtPat {
  kind: "AtPat";
  name: string;
  /** The name token's own span (the identifier, not the whole pattern). */
  nameSpan: Span;
  /** The sub-pattern after `@`, which the matched value must also satisfy. */
  pattern: Pattern;
  span: Span;
}

/**
 * The `..rest` tail of a slice pattern: `..` (absorbs the remainder) or
 * `.. name` (binds the remainder as a `Slice[T]` view over an `Array[T]` or
 * `Slice[T]` scrutinee). A fixed-array scrutinee accepts only the bare `..`
 * — its elements are value members with no heap owner to view.
 */
export interface SliceRest {
  /** The `..` token's span. */
  span: Span;
  /** The bound name after `..`, with its own token span, when written. */
  name?: string;
  nameSpan?: Span;
}

/**
 * A slice pattern: `[a, b, ..rest]`. It matches an `Array[T]`, `Slice[T]` or
 * fixed-array scrutinee against a fixed prefix of element patterns plus at
 * most one `..rest` tail (rest last when written). Over the dynamic shapes
 * the length is a RUN-TIME check — a wrong length falls through to the next
 * arm exactly like a false guard (with a rest: at least the prefix's length;
 * without: exactly the prefix's length). Over a fixed array the length is
 * static, so a wrong length is a compile error.
 */
export interface SlicePat {
  kind: "SlicePat";
  /** The element patterns before the `..rest` tail, in written order. */
  prefix: Pattern[];
  /** The `..rest` tail, when written (at most one; always the last element). */
  rest?: SliceRest;
  span: Span;
}

export interface ErrorPat {
  kind: "ErrorPat";
  span: Span;
}
