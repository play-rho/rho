# Generics and traits

The parametric surface: generic declarations and their per-instantiation
law, explicit type arguments, the predefined operator traits and their
overload law, function overload sets, default parameter values, and `dyn
Trait` dynamic dispatch. Every `###` heading here is covered by one runnable
index program under `tests/syntax/` (compiled, run and leak-checked by
`tools/syntax-index.test.mjs`). The section's rules name their diagnostic
families inline — E0225 (calls and overloads), E0231 (traits, impls and
methods), E0226 (type inference), E0232 (From conversion impls),
E0227 (explicit type arguments, call sites and type expressions alike),
E0234 (trait impl membership), E0228 (generic declarations & methods),
E0229 (closure inference), E0219 (the Map/Set key-type law), E0236 (impl
ownership & extension methods), E0213 (the const-argument family); the registry
— one row per code, the single source of truth — is
`spec/internals/diagnostics.md`.

### Operator overloading

Thirteen operator traits are predefined by the compiler — `Add`, `Sub`, `Mul`, `Div`,
`Rem` (binary arithmetic), `Neg` (unary minus), `BitAnd`, `BitOr`, `BitXor`, `Shl`,
`Shr` (bitwise and shifts), `Eq` (`==`/`!=`) and `Cmp` (`<`, `<=`, `>`, `>=`) — so an
impl needs no trait declaration:

```rho
impl Add for Vec2 {
  fn add(self, other: Vec2) -> Vec2 { ... }
}
```

- The laws, one per trait: `+` → `add`, `-` → `sub`, `*` → `mul`, `/` → `div`, `%` →
  `rem`, unary `-` → `neg` (one parameter), `&` → `bitand`, `|` → `bitor`, `^` →
  `bxor`, `<<` → `shl`, `>>` → `shr`, and both `==` and `!=` → `eq` (returning `bool`;
  `!=` is the negation of the same method). Each binary method takes the left operand as
  `self` and the right operand as its second parameter, and returns the type (`Self` in
  the trait's declaration, `bool` for `Eq`). An operator trait is a public trait —
  its method is public through the trait, and the impl's method carries no `pub`
  (the trait-visibility law in the types section's traits bullet).
- `Cmp` provides all four ordering operators from one method, `cmp(self, other: T) ->
  i32`, Rust-shaped: the method returns a negative value when `self` orders before
  `other`, zero when they tie, and a positive value when it orders after. A `-1/0/1`
  discipline is recommended but not enforced — the operators compare only the sign, so
  `self.tenths - other.tenths` is a valid `cmp`. `a < b` is `a.cmp(b) < 0`, and the
  other three operators compare against `0` the same way — the
  expression's type is `bool`, and only these four operators route through `Cmp`
  (`==`/`!=` stay on `Eq`). When no user impl resolves, the structural walk is
  the impl: the compiler synthesizes `Eq` and `Cmp` on demand for every struct,
  enum, tuple and value struct whose members themselves carry the law (the
  statements section spells the operator law; a member without it refuses the
  owner's operator naming the member), so a hand-written impl is for giving a
  type a DIFFERENT comparison, not for making comparison possible.
- `derive` is a reserved word: the lexer carries it as a keyword, and every
  position that expects an identifier (a binding, a parameter, a field, a type
  name, the attribute word of `#[...]`) refuses it with the pin the word is
  saved for — a future `#[derive]` attribute that will pin a synthesized impl
  to its type in source. The attribute itself is not wired yet; no spelling
  with `derive` compiles today, and `derived` and every longer identifier
  remain ordinary names. When the attribute lands it stays what the word
  reserves: a way to pin a synthesized impl (require it at the type's
  declaration, so a type that silently compared yesterday cannot lose the
  walk tomorrow), never an expansion system — the synthesis lives in the
  compiler, and source-level expansion would put a macro pass between the
  parser, the checker and the language server for one use case.
- `async` and `await` are the asynchronous forms' words (the async fn
  declaration; the await expression inside an async body): the lexer carries
  each as a keyword, the item position spells the construct, and every longer
  identifier (`deferred`, `uses`, `asyncTask`, `awaited`) remains an ordinary
  name. `ext` — the extension block's word — is wired the same way but
  carries no lexer keyword at all: it reads as a contextual keyword at item
  position (the law below) and is an ordinary identifier everywhere else.
- The traits cannot be re-declared (`trait Add` is a duplicate-definition error), an
  impl must supply the trait's method with the trait's shape (the ordinary trait
  completeness checks), and an inherent method of the same name does not satisfy the
  operator — the trait is the contract.
- Dispatch is compile-time and monomorphized, exactly like a trait-method call: the
  operator expression lowers to a direct call of the impl's mangled method. It applies
  to user structs and enums, including generic trait impls (`impl Add for Box[T]`)
  materialized per instantiation, and operators inside a generic body are re-checked
  per instantiation, so a `T: Add` bound admits `a + b` on the parameter (and `T: Cmp`
  admits `a < b`). The compiler itself is the impl for the primitive types: an
  operator-trait bound holds for a primitive exactly where the operator it carries is
  defined by the builtin operand rules — `Add`/`Sub`/`Mul`/`Div` on the numeric widths
  (and `Add` on string, whose `+` is the concatenation), `Rem` and the bitwise/shift
  traits on the integer widths, `Neg` on the numerics, `Eq` on every primitive but
  `unit` and the v128 shapes, `Cmp` on the numerics and `char` — so a generic
  algorithm bounded by the traits runs on numbers as-is (`sum[T: Add]`,
  `maximum[T: Cmp]`). The bound's body keeps the machine ops: an operator on a
  primitive never lowers to a call. The trait-method spelling materializes the
  compiler-provided impl on demand (`x.add(y)` on an i32 synthesizes a body of the one
  operator expression, registered exactly where a user impl registers — a `.rem()` on
  a float refuses, naming the operator the trait rides), and the operator spelling
  never routes through it. An operator-trait impl targeting a primitive is still
  rejected, so nothing can shadow the built-ins, and the traits keep their static-only
  form (`dyn Add` refuses). The rejection is scoped to the thirteen operator traits —
  a user trait impls for a primitive like a struct's would, which is the home the
  checked semantics take (std/checked's wrapping and saturating bounds): the operator
  traits carry the machine ops (release-wrap, trap under debug), never the wrap or
  saturate law. The rejection's one widening is the raw `V128`
  vector — the record below — and the compare pair refuses for it with the
  mask law: a SIMD compare answers the family's lane mask, never `bool`, so
  `==`/`!=` and the orderings have no impl shape for a vector (the mask
  methods — `a.eq(b)`, `a.ltS(b)`/`a.ltU(b)`, `a.lt(b)` — are the compare
  surface, and `a.select(b, mask)` blends through one). The builtin
  containers keep the rejection too, the deferral law named in the refusal:
  their operator surface is the compiler's own (`==` on an Array compares
  structurally, on Bytes bytewise), and the record that moves the container
  case must first answer aliasing and the deep-compare question — `==` on a
  Map must not begin to deep-compare invisibly.
- *Decision record — operator impls on the raw V128 (landed).* The
  libraries' adoption re-audit named the refusal:
  a wrapper carrier (`value struct Wrap { v: V128 }` with `impl Add for
  Wrap`) compiled while the raw vector itself refused the same impl. The law
  moves because nothing shadows: V128 carries NO builtin operators — it has
  no lane family to bind an arithmetic to (the family-typed primitives keep
  theirs, total and compiler-owned; the scalar primitives keep theirs), so an
  impl DEFINES the program's operator surface over raw vectors, coherence
  keys it like every operator impl (one impl per trait per type, the `Rhs`
  binding beside), and the lowering is the ordinary static dispatch a
  struct's operator impl uses — the method registers in the methods table
  under `V128`, the operator expression and the compound form lower to its
  direct call, and a v128 rides a call exactly as it rides `std/simd/raw`'s
  wrappers (no ABI change). std/simd/typed.rho carries the surface
  migration: the arithmetic wrappers spell the operators in their bodies
  (`a + b`, the float families' `a / b`); the operations WITHOUT an operator
  spelling (the lane minimum and maximum, the rounding and classification
  methods, the compare masks, the narrow families' bit ops — the wasm set
  has no instructions for them to name) keep the method spellings, which is
  the migration's honest boundary. The raw surface keeps the
  family-prefixed method spellings and takes no operator impls in std: no
  single family answers what `+` on a raw vector should mean, and choosing
  one silently would mislead every kernel that reads the other family — the
  typed surface is where an operator's family is definable.
- Compound assignment rides the same traits: when the place's type has the matching
  impl, `x += y`, `x -= y`, `x *= y`, `x /= y`, `x %= y`, `x &= y`, `x |= y`, `x ^= y`,
  `x <<= y` and `x >>= y` lower to the binary operator's impl call with the result
  assigned back — the same law as `x = x + y` (the old value drops, the new binds) and
  the same mutability law as plain assignment (`x` must be `let mut`, a struct field's
  root must be, and the impl method takes `self` by value). This holds for a plain
  local, a struct field (`h.acc += v`) and a captured `let mut` (the write goes through
  the shared cell). Primitives and strings keep their builtin fast paths: numeric
  compound assignment stays a machine op, and string `+=` keeps its in-place fold —
  a trait impl can never shadow them. A user type without the impl gets a pointed
  diagnostic (`type 'V' has no impl of 'Add'; 'x += y' needs one`), as does an
  ordering operator on a type without `impl Cmp`.

### Operator right-hand types

The ten binary operator traits — `Add`, `Sub`, `Mul`, `Div`, `Rem`, `BitAnd`,
`BitOr`, `BitXor`, `Shl`, `Shr` — carry an associated type `Rhs`, the right
operand's type. An impl that does not name the binding binds `Rhs` to `Self`
(the shape every same-type operator impl writes), and an impl that names it
spells the binding in the trait's type-argument list on the impl header —
the scalar operand of a numeric type rides it:

```rho
impl[T: Dtype] Mul[f64] for NdArray[T] {
  fn mul(self, other: f64) -> NdArray[T] { ... }
}
```

- Coherence keys an operator impl by trait, implementing type and `Rhs`
  binding: two impls of one trait for one type are legal when their bindings
  differ (`Mul[f64]` and the bare `Mul` over one array type) and refuse with
  the overlap error when they coincide. Bounds never specialize — a bounded
  impl block's law holds here unchanged, one impl per binding whatever the
  block's bounds spell.
- `a * b` resolves by BOTH operand types: the left operand's type picks the
  trait's impl set for the type, and the right operand's type picks the
  binding — an exact `Rhs` match beats the `Self` binding. No accepting impl
  refuses naming the bindings the type's impls make. A compound assignment
  `x *= y` resolves the same way, and the resolved impl answers `x`'s type
  (the trait law pins every operator method's return to `Self`), so the
  write-back is the place's own type whatever binding served the value.
- The impl's method takes its right operand by the binding its header
  spells: `impl Mul[f64] for V` takes `other: f64`, the un-named impl takes
  `other: V`, and a mismatching parameter refuses naming both spellings.
- `Eq` and `Cmp` keep their same-type law and carry no `Rhs` (both operands
  one type, `bool` and `i32` answers), `Neg` is unary — a comparison that
  answers a mask is an ordinary function, not an operator. The primitive law
  is untouched: an operator trait is never implemented for a primitive, and
  the traits keep their static-only form (the associated type keeps every
  `dyn` out). A bound keeps its plain shape — `T: Add` admits every impl
  binding the instantiation carries, and the bound position takes no type
  argument (`T: Add[f64]` refuses at the parser); the right-hand-specific
  algorithm is the generic impl block's to spell.

### Generics

- `struct Pair[T]`, `enum Tree[T]` (recursion included) and `fn id[T](x: T) -> T` are
  written by the programmer; `impl Pair[T] { ... }` defines generic inherent methods,
  and an inherent impl may fix some of the type's parameters (`impl List[T]` beside
  `impl List[i32]` — the impl-ownership section below holds the resolution law).
- Type arguments are inferred — from call arguments or annotations — and may be
  pinned explicitly at a call site: a named callee (`f`, `mod.f`, an enum's variant
  constructor, or the builtin constructor sugar) may carry a `[T, U]` list before the
  call's `(` — `id[i32](5)`, `Map.new[string, i32]()`,
  `Result.Err[i32, string](e)`, `Tree.Leaf[i32]()`. The list maps positionally onto
  the callee's type parameters and may be a prefix of them: every written argument is
  fixed (an argument that infers something else is refused, naming the pin), the tail
  keeps inferring from the call arguments, and the caller's expectation still never
  binds anything. This is what unlocks zero-sample constructors — a `fn new[T]() ->
  Deque[T]` needs the list to say `T`, because no argument carries it
  (`deque.new[i32]()`, `Map.new[K, V]()`). A list that does not spell types (or is
  not followed by `(`) stays an index/slice postfix; the checker refuses the list on
  every callee it cannot mean (E0227: a non-generic function, an overload set, a
  method, a concrete enum's variant, a plain value — with the spelling that works).
  Struct literals spell them out (`Pair[i32] { ... }`) as before.
- A type parameter that no parameter type mentions is legal since the list exists
  (no argument could infer it, so every call site must pass it explicitly); any use
  that leaves one uninferred is refused at the call site, naming the valve.
- Each instantiation is a separate monomorphic copy, type-checked when first needed —
  a method body that only works for numbers is not checked until it is called with
  numbers. A generic function that is never called is not checked at all.
- Monomorphic self-recursion compiles (the same `T` is the same instance); calling it
  without a base case traps at run time once the charged stack passes the build's
  budget — rho's own check, not the engine's (the stack budget, the
modules section).
  Recursion that keeps
  instantiating new types is stopped by the checker at depth 64 with an error naming
  the type.

### Projection parameters and phantom parameters

- A generic struct's or enum's parameter must be determinable at every
  construction: a field or variant payload type names it — directly, or through an
  associated-type projection, which names its head (`data: Array[T.Store]` names
  `T`), and the field resolves per instantiation like any other. A parameter no
  member type names is refused at the declaration (E0226) unless the declaration
  marks it `phantom`.
- A `phantom` parameter (`struct Tagged[T, phantom M] { v: T }`) names no field
  type by law, so no value could ever infer it: every construction spells its type
  argument through the explicit list (`Tagged[i32, byte] { ... }`) or the
  annotation (`let t: Tagged[string, i64] = ...`), and a construction that leaves
  it to inference is refused at that site (E0226), naming the valve. The marker is
  a struct's or an enum's parameter-list word — a fn, trait or impl block never
  carries it.
- A static path through a projection (`T.C.fromBits(...)`) stays refused: the
  conversion is a trait method, reached through the type parameter, never through
  the projected type.

### Impl block bounds

- An impl block may bound a type parameter the declaration leaves free —
  `impl[T: Dtype] NdArray[T] { ... }` (inherent) and `impl[T: Dtype] Add for
  NdArray[T]` (a trait impl) both parse. The declaration's own bounds still hold;
  the block's are additional, and the block's parameter list names the type's own
  parameters, in order, with the target spelled whole — a bounded block is a
  template over every carrying instance, and fixing a subset of the parameters
  keeps the unbounded spelling (`impl NdArray[i32, U]`).
- A member of a bounded block — a method, an operator, a trait requirement — is a
  candidate for an instance only where the instance's type argument carries the
  block's bound. A call that does not carry it refuses naming the missing bound
  and the block (E0237); the editor's completions hide the member the same way.
- Coherence: at most one impl of one trait for one generic type head, whatever
  its bounds — a bounded and an unbounded impl of one trait for the same head
  overlap and refuse (E0208), as two bounded ones do; bounds never specialize.
  Two inherent blocks on one type whose bounds differ may not declare the same
  method name — blocks do not overload, so the second declaration refuses
  (E0231), while two blocks whose bounds coincide refuse as the identical
  patterns they are (E0208).
- Inside the block the parameter carries every bound, the declaration's and the
  block's — a projection (`T.Compute`), an operator and a method call on the
  parameter resolve alike. Monomorphization stays per instantiation: a bounded
  block's methods compile per carrying instance with no runtime test of the
  bound, and a block whose bound no instantiation carries never materializes.

### Const generics

- A type parameter may be a `const` of scalar type: the head writes `const N: i32`,
  and the two families share one list in written order — `struct Mat[const R: i32,
  const C: i32]`, `fn sumTo[const N: i32](xs: [f64; N]) -> f64`,
  `fn take[const N: i32, T](r: Row[N, T]) -> T`. The declared family is checked at
  the declaration: the integer widths, `bool` and `char` — the families whose values
  have compile-time identities. A float refuses (its bit pattern is not its value), a
  string refuses (a heap reference), a composite refuses (no single value to pin) —
  E0213. A method never declares const parameters of its own (E0213): a method of an
  impl or ext block reads the parameters its owner's pattern already names, the same
  freshness law the own-type-parameter section carries.
- The argument is a **constant expression**: a literal of the parameter's family, a
  `const` item (bare or module-qualified), a `const` parameter of the enclosing
  declaration (`fn outer[const M: i32](xs: [f64; M]) -> i32` may write `inner[M](xs)`
  and `inner[M * 2](...)`), or arithmetic over those. The fold computes in exact
  integers and range-checks into the declared width at the end — a constant has one
  value and never wraps, so `Row[300]` fills a `const N: i32` but refuses a
  `const N: byte` naming the family's domain. A division or remainder by a folded
  zero refuses at compile time (there is no runtime to trap in), a float or string
  literal refuses (no compile-time identity), and a call or a mutable binding refuses
  by name — anything with only a runtime answer names no constant. Every refusal of
  the family is E0213.
- The written list maps onto the parameters **in written order**, a prefix of them,
  exactly the type list's positional law — each slot judged by its parameter's kind.
  A `const` slot takes a constant expression or a bare name reading a constant (the
  enclosing instantiation's parameter or a `const` item); a type slot takes a type.
  The two families stay nameable apart: a constant expression at a type slot refuses
  (a value is not a type), a type at a const slot refuses (E0213), and a plain type
  parameter named at a const slot refuses with the spelling that works (declare it
  `const R: i32`).
- A const argument is never inferred: it is a value the call must spell, and
  nothing runtime can infer it. An unpinned const parameter at a generic call refuses
  at the call site (E0226) naming the spelling that works; type inference never fixes
  a const, and a const argument never infers a type parameter. The exception the
  sections above already carry holds unchanged: where the expectation names the
  whole instantiation (`let r: Row[4, i32] = ...`, a struct literal, an expected fn
  type), its const arguments pin the call the way its type arguments do.
- **One compiled body per argument tuple.** Each distinct tuple instantiates its own
  monomorphic copy under the monomorphizer's budget — the same law type
  instantiation rides, the same depth and mangled-name limits, the mangled key
  spelling each const parameter's value in parameter order (`sumTo__4096`). Two call
  sites with the same tuple share the ONE instance body: a `[f64; 4096]` summing
  function compiles the loop once — no unrolling — and a second `N` adds exactly one
  body.
- The instance body reads its const parameters **as values**: each const parameter
  becomes one immutable `let N = <value>;` at the instance's head, an ordinary local
  the lowering initializes once — the declaration itself stays clean. So `for k in
  0..R`, `Array.new(R * C, 0.0)` and `self.d[r * C + c]` are ordinary reads, and the
  fixed-array lengths and repeat counts in the body fold to the pinned numbers
  (`[i8; N * 2]` under `N = 2` is `[i8; 4]`). The `[T; N]` type and the `[v; N]`
  repeat count take the same grammar everywhere a type is written: `N` may be a const
  parameter or a constant expression over them (`[f64; SIZE * 2]`), the length
  compare — the literal count's agreement, the runtime bounds check — sees the folded
  number, and zero refuses (E0213), the fixed-array chapter's law.
- **The dimensions law: nothing solves.** `fn mul[const R: i32, const C: i32,
  const K: i32](a: Mat[R, C], b: Mat[C, K]) -> Mat[R, K]` type-checks generically —
  the parameter chains from one argument's position to the next argument's slot, each
  position equal by name, no arithmetic over parameters anywhere in a signature. At
  the call every parameter pins to a value: `mul(a, b)` with `a: Mat[3, 3]` and
  `b: Mat[3, 1]` instantiates `Mat[3, 1]` cleanly, and `mul(a, bad)` with
  `bad: Mat[2, 3]` refuses (E0226) naming the conflict — `const parameter 'C' cannot
  be both 3 and 2`, the instantiation that disagrees, and what pinned it first. The
  checker never solves for a value: the only relation between parameters is the
  equality the positions spell.
- An impl pattern over a const-generic type keeps the impl-ownership section's law
  with const positions judged by value: the pattern's positions name the type's
  parameters (`impl Mat[R, C]`, reusing the type's own — an impl head declares no
  parameters) or fix them with folded constants (`impl Tile[8]` beside
  `impl Tile[N]`). A call resolves to the most specific matching impl — a fixed
  const position beats a free one, fixed positions compare by value (`Tile[8]`'s
  method wins at `Tile[8] { ... }` and the free pattern carries every other
  instantiation) — and two equally specific impls declaring the same method, or two
  impls spelling the identical pattern, refuse exactly as the type positions do
  (E0208). An ext block takes the parameter form whole (`ext[const N: i32]
  Tile[N] { ... }`), its const parameters binding the target's const positions
  positionally and readable in the bodies; a fixed instance in an ext header is the
  specialization the ext law already refuses (E0236).
- Across a binary package the boundary is the packaging law's, unchanged: a
  const-generic item is a generic item, and generics do not cross a binary interface.
  An instantiation reaches the consumer only through the list the package records —
  the recorded spellings carry the values (`Mat[3, 4]`), and no const argument is
  inferable at the link.

### Methods with their own type parameters

- A method of an inherent impl may declare type parameters of its own — `impl
  Lazy[T, U] { fn map[V](self, g: (U) -> V) -> Lazy[T, V] }` compiles, and so does the
  same shape on a concrete type's impl and in an ext block. The instance binds the
  impl's parameters (the receiver's type arguments), the call's arguments bind the
  method's own — structurally, exactly a generic function call's inference, with the
  light-closure and empty-literal arguments deferred until the parameters they need
  are bound — and an explicit list on the call pins the head (`xs.map[string](...)`,
  possibly a prefix, the tail inferring). A parameter nothing binds refuses at the
  call naming the valve and the explicit spelling (E0226).
- The instance materializes per call site under the monomorphizer's existing budget —
  depth and mangled-name limits included, the method's key gaining the own bindings'
  spellings (`Lazy[i32, string]__map__f64`). A never-called method is never checked;
  the declaration validates its annotations against the owner's and the method's
  parameters jointly, so a dead method still reports an unknown type. The method's
  own parameters must be fresh names: a duplicate refuses (E0228), and one shadowing
  the impl's own parameter refuses — the two families must stay nameable apart.
- Bounds ride both families: a bound on the impl's parameter is inherited by a bare
  parameter of that name in the method's signature, a bound on the method's own
  parameter is re-checked per call (`fn map[V: Show](...)`), and the body sees both
  parameter families as concrete.
- A trait requirement method may declare its own type parameters — `trait Make {
  fn make[T](self, seed: T) -> T; }` — and the impl serving the requirement
  declares the same count of its own (`fn make[U](self, seed: U) -> U { ... }`),
  names local to the method: the requirement's parameters are the signature
  variables the impl renames, so ONE impl serves every call site the signature
  admits, the call inferring the method's own parameter from its arguments exactly
  a generic method call does (the explicit list pins, `w.make[i32](...)`; a
  parameter nothing binds refuses at the call naming the valve, E0226). The
  conformance runs at the impl site: the same own-parameter count, the impl's
  bounds at least the requirement's (a stricter impl parameter is legal — its
  stronger bound re-checks at every call), the receiver mutability agreeing, and
  every signature type matching the requirement's shape under the positional
  renaming (an associated member in the requirement's spelling reads through the
  impl's binding). The refusals, each from the registry's existing families: own
  parameters against a CONCRETE requirement refuse (E0228 — the signature is
  fixed, and the impl must match it exactly), a parameter-count mismatch, a
  shape mismatch or a dropped bound refuse (E0231), the mut agreement refuses
  (E0217), duplicate and owner-shadowing parameters refuse (E0228), and a
  `const` parameter refuses on either side (E0213 — a method's own parameters
  infer from the call's arguments, and a constant is a value no runtime argument
  carries). A generic requirement may carry a DEFAULT body
  (`fn make[T](self, seed: T) -> T { ... }`), inherited whole like any default —
  the impl that omits the method inherits the generic one.
- A trait with a generic requirement method has no trait-object form (`dyn Make`
  refuses, E0231): a flat vtable cannot spell a generic signature — one slot
  would have to serve every call's binding, and dispatch pins nothing at run
  time. The trait is reached through a bound, the same law a generic fn's
  static-only form follows. Dispatch stays compile-time: the impl method
  materializes per call site under the monomorphizer's budget, the instance key
  gaining the own bindings' spellings (`Widget__make__i32`), and the materialized
  signature carries the trait's name, so a call through a bound reads the
  static-dispatch law unchanged. Generics do not cross a binary interface: the
  trait's generic methods ride source exactly like every generic fn.
- A method with its own parameters has no value form until they are named: `v.map`
  without a call refuses naming the call spelling (E0227), the same law a bare
  generic function name carries.

### Impl ownership and extension methods

- *The word.* The block's `ext` is a contextual keyword: a top-level item can
  never begin with an identifier, so `ext` at item position is unambiguously
  the block (`ext[T] Seq[T] { ... }`, `ext Pt { ... }`, `pub` refused before
  it — the per-method `pub fn` is the form's only visibility), and in every
  other position — a binding, a parameter, a field, a function or type name,
  an expression — `ext` is an ordinary identifier. The same law spells
  `value struct` in the types section.
- *The module law.* An inherent impl — an `impl` with no trait name, generic or
  concrete — is written only in the type's own module: the reader of one module
  resolves every inherent call from the type's own source, so a block in a third
  module refuses by name (E0236), naming the type's module and the block's. The
  legal carriers are spelled in the refusal: move the block, or write the method as
  an `ext` block, which any module may (the ext block is a one-way edge — the
  ext module imports the type's module to spell the target, and the type's own
  module can never import the ext module back, because the import graph stays
  acyclic, E0200).
- *Partial inherent impls.* An inherent impl of a generic type may fix some of the
  type's parameters: `impl List[T] { ... }` leaves the parameter free, `impl
  List[i32] { ... }` fixes it, `impl Map2[K, i32] { ... }` fixes one of two. Each
  argument is either the parameter that owns its position or a concrete type; a
  swapped parameter name refuses (the positions spell which code sees which
  parameter). A call on an instance resolves to the most specific matching impl —
  the one whose fixed positions are a superset of every other match's; the shared
  fixed positions are equal by the match. Two equally specific impls that both
  declare the called method are the ambiguity the law refuses (E0208, naming both
  headers), and two impls spelling the identical pattern refuse at the collection
  the same way — the second never dispatches. A method the most specific impl
  lacks falls through to the less specific matching impls, most specific first.
- *Coherence.* Two impls of one trait for one type never overlap: two concrete impls
  of the pair refuse (E0208, naming both blocks), a blanket template (`impl Shape
  for Box[T]`) and a concrete instantiation impl (`impl Shape for Box[i32]`) refuse
  the same way — the template already makes every instantiation satisfy the trait —
  and two templates of one trait over one base refuse at the second registration.
  The duplicate-method law holds per impl pattern: a trait impl template covers
  every instance of the base, so its method names collide with every inherent
  pattern's same-named method (E0231).
- *The orphan rule.* A trait impl of a user trait is written only in the trait's
  module or the implementing type's — never in a third one (E0236). The rule is
  what lets a reader resolve a trait impl by looking at one of two modules, and it
  is what the extension methods buy back. The compiler-provided traits (the
  operator set, `Show`, `Drop`, `Clone`, the `From`/`FromJson` conversion pair)
  have no module, so their impls keep the module-free law they have always had.
- Across a binary package the boundary is the packaging law's: a generic item is a
  source-package item (generics do not cross a binary interface — the surface a
  binary dependency offers holds concrete types only, and the declaration file it
  ships names only the concrete rows the module exports), so the generic-method and
  ext surfaces ride the source exactly as every generic fn does.

### Generic functions as values

- A generic function named with its type arguments is a first-class fn value:
  `id[i32]` has type `fn(i32) -> i32` (a single type argument names the whole
  instantiation — the parameters beyond the list are the call's inference, so a
  value reference names them all). The value is the instance's zero-capture closure
  object, exactly a bare function name's value form: it stores in a binding, passes
  as a fn-typed argument, and calls. A type argument that names no type keeps the
  ordinary index error (the brackets are decided by resolution — the object names a
  generic function and the entry resolves as a type).
- A bare reference to a generic function — `let f = id;` — has no single type and
  refuses (E0227) naming the instantiation to write, with the inference from the
  expected fn type where one is given: `let g: fn(string) -> string = id;` takes
  the `id[string]` instance, every parameter bound structurally from the
  expectation. Nothing is inferred from an impl's existence: a type argument comes
  from the call site or the expected type, never from which impls happen to be
  registered.

### Extension methods

- An ext block adds methods to a type from a module that does not own it: `ext[T]
  List[T] { pub fn sum() -> T { ... } }` in any module makes `.sum()` an ordinary
  method of every `List` instantiation — static dispatch, found by the ordinary
  method lookup after the type's own surface misses and before the imported-unit
  sugar (`s.g()` resolves the ext method even where an imported module also spells
  a free `g(s)` taking the receiver), listed by `rho doc` in the ext block's own
  module under the target type's name, and offered by the dot completions beside
  the type's own methods. The edge is one-way: the ext module imports the type's
  module to spell the target, and the type's own module can never import the ext
  module back — the import graph stays acyclic (E0200).
- The load law and the dispatch law. An ext block joins a program only when its
  own module loads: a module nothing imports contributes nothing, and a call
  naming one of its methods refuses with the plain no-method error wherever the
  call sits — the type's own module's methods included. Once the module loads,
  the methods dispatch program-wide: every call site of the type resolves them,
  including modules that never import the ext module — the method is found
  through the type, not through the caller's imports. The corollary a library
  reads before it designs on ext: a package cannot carry its own type's
  operations in a sibling module with ext, because the package's own calls
  compile only while the program using the package imports that sibling —
  package-internal organization spells more impl blocks (a same-module ext
  block is legal and spells exactly the split a second `impl` block already
  spells) and free functions. The ext block serves the program that extends a
  library type it imports — the one shape nothing else on the surface spells.
- The target names a user struct or enum, or one of the builtin containers —
  `Array`, `Map`, `Set`, `Bytes` (`ext[T] Array[T] { ... }`, `ext[K, V] Map[K,
  V] { ... }`, `ext[T] Set[T] { ... }`, `ext Bytes { ... }`). The primitives,
  string, `Slice` and `Option`/`Result` refuse (E0236). The header takes the
  target's parameter form whole: the block's own parameters bind the target's
  positionally (`ext[T] List[T]`, `ext[K, V] Map2[K, V]`, `ext[T] Array[T]`),
  and a non-generic target takes none (`ext Circle { ... }`, `ext Bytes { ...
  }`). An ext of a parameterized instance (`ext List[i32]`, `ext Array[i32]`)
  is refused (E0236) — a fixed-argument ext is a
  specialization, and specialization belongs to the inherent impls, which only the
  type's own module writes; the refusal names the owner-module impl and the
  parameter-form spelling.
- The methods carry the impl methods' laws: `self` first, no variadic rest, the
  mut spellings and the mut call's place law, trailing defaults, and — since the
  generic-method law — type parameters of their own. A method name is unique per
  target across its impls and every ext block: an ext method that names a method the
  target's own surface already declares refuses (E0236, naming both), and two ext blocks
  adding the same name refuse as the equally-specific ambiguity they are (E0208).
  The type's own methods win the lookup; an ext method never shadows one. On a
  builtin container the type's own surface is the builtin method vocabulary
  (`push`, `get`, `len`, the window loads/stores, `show`, `toJson`, `clone`),
  which dispatches before any ext reads — an ext method of one of those names
  refuses at the collection (E0236), because it would register a method that can
  never answer. On an array receiver a non-mut ext method is an observing read
  under a live slice view (exactly `get`/`len`'s law: its receiver enters as an
  immutable borrow, and the body's mutator calls refuse on that immutable place,
  so the call can neither rewrite nor reallocate the region); a `mut self` ext
  method is a write and refuses under a live view like every builtin mutator.
- *Decision record — ext targets on the builtin containers (landed).* The
  2026-12-29 adoption re-audit found the libraries spelling the unit-method
  sugar for what reads as a method (`iter.map(xs, f)`), gated on an import the
  dispatch does not need. The widening keeps the law's one soundness idea —
  ext methods are ordinary static dispatch, a plain function whose receiver
  rides as parameter 0 — and applies it where that is already true of the
  receiver: a builtin container's value lowers and crosses a call exactly like
  a user struct's (the ABI is the existing one, nothing moves), the lookup
  already orders the builtin vocabulary ahead of any user surface, and the
  per-instantiation materialization is the same walk user generic types ride.
  The refused targets keep their refusal for the reason the record names:
  their surfaces are compiler-owned and total, so an ext method there would
  promise a shadow no dispatch honors — the primitives and string keep their
  operator surfaces, `Option`/`Result` carry their own method vocabularies and
  rebuild by variant (no mutable receiver exists to serve), and `Slice` exposes
  no user-method surface at all (the view's spellings are the compiler's own,
  E0222's law). The builtin vocabulary joins the uniqueness check rather than
  risking the silent trap: a name the builtin dispatch answers can never reach
  the ext surface, so the collection refuses it by name. std/iter carries the
  migration: the generic combinators (`map`, `filter`, `fold`, `forEach` and
  the extremes' searches, predicates and slices) are ext methods beside their
  free-function wrappers, while the concrete-typed helpers (the sums, the
  numeric extremes family) stay free functions on purpose — an ext takes the
  parameter form whole, so a fixed element type would be the specialization
  the law refuses.
- The block itself cannot be `pub` — its methods join the target's surface through
  the lookup — and its methods take no `#[export]`: ext methods are call targets
  dispatched through the type, never host exports.

### Function overloads

- Several `fn` declarations sharing a name inside one module form an overload set
  (an impl method never joins — its name stays unique per type). A call resolves
  at compile time: the candidates with the call's argument count first, then each
  candidate ranks by how its parameters take the arguments — 0 for an exact
  parameter type (a literal's re-inference counts as exact), 1 when a slot takes
  the argument only through the lossless widening — and the best rank wins: an
  exact member beats a widening one (`f(x)` with `x: i32` and members `f(i32)` /
  `f(i64)` calls `f(i32)` with no cast), while two members both reachable only by
  widening share the best rank and the call is an ambiguity error, not a silent
  pick. Nothing dispatches at run time: each member
  lowers to its own internal function and every call site emits a direct call of
  the member it resolved to.
- The first declared member keeps the plain name (`f`); every later member takes
  a `$`-mangled internal name derived mechanically from its parameter types —
  `f$i64`, `f$(i64, string)`, `f$Array[i32]` — the spellings types print with,
  `$`-separated. `$` cannot occur in a rho identifier, so a mangled name never
  collides with a declared function, and two members with different parameter
  lists always mangle differently. The wasm `name` section carries these
  human-readable names; a member the inliner folds into its caller leaves no
  name behind, exactly like any small function.
- Literal arguments re-infer per candidate. When ONE candidate has the call's
  arity, its parameter types drive the arguments like a lone function's
  (`[1, 2]` under an `Array[i64]` parameter pushes i64 elements). When SEVERAL
  candidates share the arity, the arguments check context-free, each literal
  taking its own defaults, and a candidate is accepted when every argument either
  equals its parameter type in type or is a type-less literal form that
  re-infers under the parameter: an unsuffixed integer literal
  (`i32`/`i64`/`byte` within the target's range, `f32`/`f64` freely — a negated
  integer literal (`-1`) never re-infers to `byte`: it keeps its signed type, so a
  lone `byte` member refuses it, while the explicit `let b: byte = -1` wrap law is
  unchanged), an
  unsuffixed float, a collection or tuple literal whose elements re-infer
  likewise, and a bare `None` (any `Option[_]`). A light `=>` closure argument
  is one such form: it accepts a member whose fn parameter takes its arity, and
  reads its parameter types (and return type) from that winning member — so
  another argument can be what picks (`run(fn(x) => x * 2, 21i64)` calls the
  i64 member with `x` an i64). A closure that fits two members is ambiguous
  like any literal that fits two candidates; one whose arity fits no member's
  fn parameter refuses the call, naming the parameter list. Exactly one accepted
  candidate
  wins; none, or more than one, is an error. Two ambiguity consequences: an
  unsuffixed literal that fits two numeric candidates is ambiguous (`f(1)` over
  `f(i32)` and `f(i64)` — write `1i32`, or annotate a binding first), and so is
  an empty `[]` between an `Array[i32]` and an `Array[i64]` member. A literal
  that mixes its defaults with explicit types (`[1, 2i64]`) reports the
  mismatch at the element, exactly as the same literal would as a generic
  call's argument. A constructor call (`Some(1)`) or a struct literal carries
  its own types, so it matches exactly — no re-inference across candidates.
- The boundaries, each with its own diagnostic:
  - a set never mixes with a generic fn — a generic monomorphizes per call
    site, so its name is unique;
  - an `extern` cannot join a set from either side — it imports one fixed host
    function, so same-named functions have nothing to dispatch between;
  - impl methods are not overloadable — a call dispatches on the receiver's
    type, so a method name is unique per type;
  - two declarations with the same arity and parameter types are a redefinition,
    not an overload — the return type cannot distinguish members, because
    resolution looks only at the arguments;
  - a `pub fn` never joins a set: an export is one un-mangled name in the
    module ABI — the `rho_abi` section, the generated `.d.ts` and `rho doc`
    each carry one signature per export — so a second spelling would need name
    mangling across every consumer of the module. A deliberate 0.1.x
    boundary: pub names stay unique, overloading is for private helpers.
    The rejection is a compile error on both members' orders, and `rho doc`
    (which renders the pub surface from the AST without running the checker)
    refuses the same files under the same message;
  - a bare set name used as a value (`let g = f;`) is rejected — there is no
    single function to wrap, and rho has no call-site pick syntax; call the
    name with arguments instead;
  - a set member (either side of the join) cannot carry a trailing default
    parameter — resolution reads only the written arguments, so a default
    inside a set would never fill (see the section below); one function whose
    trailing parameters carry defaults serves the arities an overload pair
    would spell.
  - a variadic member (see the section below) joins on its own arity window:
    the fixed members match first, and a call whose argument count serves
    both a fixed member and a variadic one calls the fixed one.
- An internal set is invisible to the module's ABI: exports come only from
  `pub fns`, which cannot join a set, so `rho build --dts`, `rho doc` and the
  `rho_abi` section of an overload-using program are byte-identical to the
  same program with the members named apart.

### Variadic functions

- A variadic function's last parameter gathers the call's remaining arguments
  into one array: `fn sum(rest: T...) -> T` accepts every argument count at
  or above its fixed prefix (zero here), and the body sees `rest: Array[T]` —
  owned, storable, every array surface (`len`, indexing, `for`, `push`)
  working on it. The element type is homogeneous: every gathered argument
  carries it. When the element is a type parameter — the bare `T` spelling
  introduces one when it names no visible type — the gathered arguments
  infer it (`sum(1, 2, 3)` instantiates `sum` with `T = i32`, exactly as a
  generic call's arguments bind its parameters; explicit type arguments pin
  it, `sum[i64](1, 2)`), and a disagreement refuses: the odd argument names
  its position (E0208) or the parameter names the two types (E0226). With no
  gathered argument at all the rest is an empty array — legal for a concrete
  element, the cannot-infer valve (E0226) for an inferred one. A variadic
  function has no first-class type (the fn type is a fixed parameter list —
  call it directly), and the parameter is a free function's trailing
  parameter only: a closure, an extern, a trait requirement and an impl
  method refuse it, it never carries a `= expr` default, and a parameter
  after it is a syntax error (`...` gathers everything the call has left).
- A call site spreads an array or a slice as its last argument:
  `f(prefix, xs...)` evaluates `xs` once at its written position and appends
  its elements after the gathered prefix — the callee sees ONE array holding
  the prefix and spread elements in written order. The spread source is
  read, never consumed, and its element must equal the rest's (`Array[T]` or
  `Slice[T]`; anything else names both types, E0225). A spread is the last
  argument of the list — the parser refuses one with an argument after it.
- Overload resolution reads arity windows: a fixed-arity member matches its
  exact count, a variadic member matches every count at or above its
  required prefix (the fixed parameters' count), and at a count both can
  serve the fixed member wins — `f(5)` over `f(i32)` and
  `f(i32, rest: i32...)` calls the fixed one; several variadic members rank
  by the same argument-vs-parameter rules as fixed sets, the tail arguments
  ranking against the rest's element.
- The zero-alloc refinement: when the callee never stores `rest` — the body
  only reads the length, reads and writes elements, and walks it (`for x in
  rest`), with no other mention — the call passes a borrowing `Slice[T]`
  view over the caller's storage instead of an owned array, and the callee's
  reads ride the view. A spread-only call site (`maxOf(xs...)`) builds
  nothing at all: the view's three words are the source's own region, and
  the alloc-log records zero allocations for the call. Any other tail (a
  prefix, literal gathered arguments) builds one caller-owned temp array the
  view borrows — the array dies with the call site's scope. A callee that
  stores `rest` — returns it, pushes it into a collection, captures it —
  keeps the owned array form, built at the call site. A variadic function
  never returns a view itself: the rest array is built at the call site, and
  no scope protects a view rooted at it (E0222).
- `#[export]` of a variadic `pub fn` is a JS rest parameter: the boundary
  records the gathered array as the last parameter, the generated
  declarations spell `...rest: number[]` (the element's own TS row), and the
  generated glue's wrapper spells the same rest, validating each element and
  packing them into the one array the callee owns and releases. The element
  type is a boundary value — a concrete scalar (or `Array[byte]`-legal
  element); an inferred `T` makes the function generic, and generics do not
  cross a binary interface (E0300). An export never refines: the host's
  packed array is the callee's to own.

### Default parameter values

- A trailing parameter of a `fn` declaration may carry a default, `= expr`:
  `fn pad(s: string, width: i32 = 8)`. A call may omit the argument, and the
  CALL SITE fills the slot by evaluating the default expression there — no
  hidden thunk, no wrapper function: the expression is compiled into every
  omitting call site, exactly like a written argument, so a defaulted string
  literal allocates a fresh object per omitting call and the ordinary
  copy/move law (and the reference-counting discipline) holds unchanged.
  Once one parameter carries a default, every parameter after it must too:
  defaults are trailing, and the parser refuses a required parameter that
  follows one. The receiver never takes one (`self` is written by every
  call).
- The constant law (E0208): the default expression must name one compile-time
  value — a literal (an int, float, bool, char or string literal, or a leading
  `-` on a numeric literal), a `const` item (bare or module-qualified), or an
  enum constructor (a unit variant, or a payload variant whose every payload
  argument is itself constant). Anything with a side effect or a runtime-only
  name — a call, a binding reference, an array literal — is refused: the
  default is inlined into every omitting call site, so it must have one fixed
  value to inline. The default also type-checks against its parameter's type
  at the declaration (literals adapt exactly like a written argument, so
  `width: i32 = 8` and `name: string = "rho"` both check where they are
  written).
- Generic functions take defaults, and the type check runs per call site
  against the INSTANTIATED parameter type: `fn id[T](x: T, pad: i32 = 0)`
  accepts `id(41)` and `id[string]("z", 1)`, and a call whose instantiation
  contradicts the default (`id[string]("z")` — the `0` does not type as
  `string`) refuses at that call site. A default that mentions one of the
  function's type parameters is refused outright: it is one fixed constant
  shared by every instantiation. A defaulted parameter participates in
  inference like any other argument when its default is written concrete and
  the call omits it.
- Defaults never take part in overload resolution: resolution reads only the
  written arguments (see the boundaries above), so an overload member —
  either side of a join — cannot carry one. The same surface law keeps them
  off trait requirements, trait impl methods (a call through the trait or a
  `dyn` receiver reads the requirement, which carries none) and `extern`
  declarations (the wasm import takes every parameter). Closures cannot even
  spell them (the closure parameter grammar has no `=`). Inherent methods
  take them normally; the receiver is never defaulted. Function TYPES carry
  no defaults — a call through a fn-typed value (`(i32) -> i32`) always
  passes every argument.
- On an exported `pub fn` the declaration is honest in both directions: the
  folded default VALUE rides the `rho_abi` section (the export row's default record), the generated
  `.d.ts` spells the parameter optional (`width?: number`) in the raw and the
  glue flavor alike, and the glue's wrapper fills an omitted JS argument with
  the same constant the rho source's call sites inline. An export's default
  must fold to a scalar or a string — an enum-constructor default stays legal
  on non-exported functions but has no boundary spelling (E0300). A direct
  wasm host passes every slot; the raw `.d.ts` header names that law. Editor
  surfaces name the defaulted parameter and show its value: signature help
  reads `fn pad(s: string, width: i32 = 8) -> string`, and hover mirrors the
  written declaration.

### Associated types and consts

- A trait can name its own members: `trait Iter { type Item; fn next(mut self) ->
  Option[Item]; }` declares an associated type, and `trait Buf { const CAP: i32; }`
  declares an associated const — a name and a type, with no value anywhere in the
  trait body (the parser refuses the `=` shapes; the member is a REQUIREMENT, and
  the impls set it). The member names are in scope inside the trait's own
  signatures, spelled bare (`Option[Item]`) or as `Self.Item` — the same member
  either way.
- Every impl of the trait binds each member exactly once: `impl Iter for Counter {
  type Item = i32; ... }`, `impl Buf for Ring { const CAP: i32 = 4; type Page =
  i64; ... }`. The binding's type resolves in the impl's own scope — a generic
  impl's binding may name its own parameters (`type Item = U;` inside `impl View
  for Lazy[T, U]`). An impl that omits a member, invents one the trait does not
  declare, or binds one twice refuses (E0235, the unbound-associated-member
  error, naming the binding spelling that works). An associated const declares an
  integer type — its value inlines into the type positions that read it — and its
  initializer follows the constant law (a literal, or a constant expression the
  checker folds).
- A generic body bounded by the trait reads the binding through the projection:
  `T.Item` where `T: Iter` is the impl's bound type, usable in every type position
  (`let p: T.Page`, `Option[T.Item]`), and `T.CAP` reads an associated const.
  Inside an impl, `Self.Item` reads the impl's own binding. The projection resolves
  per instantiation — `T.Item` on `Counter` is `i32` because that impl binds it so —
  and a projection whose head bounds no trait declaring the member refuses with the
  bound named. A fixed-array length and a repeat-literal count read an associated
  const through the projection (`[f32; T.CAP]`, `[0.0; T.CAP]`): the length is
  resolved per instantiation from the impl's binding, and the resolved value rides
  the ordinary literal fields, so the lowering sees the fixed array it always did.
- A bound may constrain the associated type: `fn drive[T: Iter[Item = i32]](it: T)`
  accepts only instantiations whose impl binds `Item` exactly as `i32` (the type
  equality law, checked at the instantiation). The constraint names an associated
  type the trait declares; a trait takes no plain type arguments, so a bare type in
  the bound's brackets refuses with the pair shape named.
- Associated members have no trait-object form: a flat vtable needs every signature
  concrete, and a member is a name only the implementing type's impl resolves —
  `dyn Iter` is rejected (E0231) the same way a `Self`-naming signature is. Static
  dispatch through a bound is the form; the mangled names and the call sites are
  the trait impl's, exactly like any other impl method's.

### Receiverless members

- A trait member may spell **no receiver at all**: `self` appears nowhere in its
  parameter list — `trait Numeric { fn zero() -> Self; }`, with parameters the
  trait's shape carries (`fn widen(x: Self) -> Self.Acc`, `fn load(buf:
  Array[Self.Store], i: i32) -> Self`). The member is an identity or conversion of
  the implementing type itself, and the impl spells the member the same way: the
  signature resolves in the impl's own context, so `Self` and the trait's
  associated members are legal in the impl's spelling (`fn load(buf:
  Array[Self.Store], i: i32) -> Self` and the all-concrete spelling are the same
  member). An inherent impl keeps the receiver law — a method on the type takes a
  receiver — so a receiverless member belongs to a trait impl only.
- The member is called **through the type parameter the bound hangs on**:
  `fn f[T: Numeric]() { T.zero(); T.load(buffer, i); }`. The call resolves at
  compile time to the impl's member for the bound concrete type exactly as a
  trait method call on a receiver does, and monomorphizes to a direct call with
  no receiver argument. Every trait the bound reaches offers its receiverless
  members through the parameter — a supertrait's included (`trait Sub: Base`
  answers `T.baseFn()` where `T: Sub`).
- The member is **not callable on a concrete type** in 0.1.0: `i32.zero()` refuses
  with the bound spelling named (`fn f[T: Numeric](...) { T.zero() }`), and a
  value call on a receiverless member (`v.zero()`) refuses naming the call's
  spelling through the type parameter. The mirror mismatch refuses too: a
  receiver-taking member called through the type parameter (`T.widen(x)`) names
  the value call it wants.
- A trait may mix members with and without a receiver; a receiver member keeps
  its law untouched (dispatch, mut agreement, method values). A receiverless
  member has no method value and no dyn vtable entry — a trait carrying one
  takes no trait-object form (`dyn N` rejects, E0231) and dispatch on it stays
  compile-time. The member's parameters carry no defaults, like every trait
  requirement's: the requirement is the fixed surface every impl and every
  bound call matches.

### Dynamic dispatch: `dyn Trait`

- `dyn Trait` is a first-class type whose values are trait objects: a heap box carrying a
  per-(concrete type, trait) vtable pointer plus the concrete value as a strong
  reference. A `dyn Shape` value is pointer-sized like a string or an array, participates
  in reference counting like every other heap object, and dropping the box releases the
  value inside it.
- A concrete value becomes a trait object with an explicit upcast, `expr as dyn Trait`,
  whenever `expr`'s type implements the trait and is heap-allocated (a struct, an enum or
  a `string`) — an ENUM on either layout: the box-at-the-cast lever spells an inline
  (value-layout) enum's group into the carrier's capture span member-wise, so the box
  itself is the identity the vtable carrier needs (the inline-enum section in the types
  chapter carries the law). The same upcast happens implicitly wherever a value flows into a
  `dyn Trait` position — an annotated binding, an assignment, an argument, a `return`,
  a struct field, an enum payload, a collection element — so a `Circle` can be pushed
  into an `Array[dyn Shape]` without a cast. Boxing follows the ordinary heap rules:
  assignment takes a new reference and both bindings stay usable.
- One array holds mixed impls, and `for s in shapes { s.area(); }` dispatches per
  element. Method calls on a trait object go through the vtable: the entry is chosen by
  the trait's method declaration order, and the call lands on the concrete impl of the
  value inside the box. The receiver law matches static calls exactly — the call consumes
  a reference to the box, the method sees the boxed value as `self`, further parameters
  pass unchanged — and trait methods may take additional parameters.
- A `dyn Trait` value satisfies its own trait's bound: `fn render[T: Shape](s: T)` accepts
  a `dyn Shape` argument, and the `render[dyn Shape]` instantiation keeps dispatching
  through the vtable inside its body. `Option[dyn Shape]`, `weak[dyn Shape]`, struct
  fields and collection elements hold trait objects like any other heap value.
- **Downcasting** is the downcast match, not a cast: a typed binding in a match arm over a trait
  object — `match s { c: Circle => ..., _ => ... }` — tests the box's concrete type and
  binds the payload as that type (the arm's own methods dispatch statically). A type
  outside the scrutinee's trait's impls refuses at compile time (E0231: the box only
  ever holds an impl receiver, so the arm could never match), and the typed form on a
  non-`dyn` scrutinee refuses with the form named (E0216). `expr as Concrete` on a trait
  object refuses too, naming the match. The downcast match never proves exhaustiveness —
  impls outside the written set are always possible, so a catch-all arm stays required.
- **Object upcasts** widen along the supertrait chain: `d as dyn Super` where `Super` is
  a (transitive) supertrait of `d`'s trait re-boxes the payload under the
  (supertrait, concrete type) vtable — the box's stored slot names the concrete type, the
  upcast compares it against the impls it was ever built from, and the fresh object
  dispatches and downcasts exactly like a directly boxed one. An upcast between unrelated
  traits refuses (declare the supertrait first); the implicit widening (`let e: dyn Super
  = d`) refuses with it — the explicit form is the one that visibly allocates.
- A trait using `Self` in the receiver position — or as the RESULT of a Self-free method
  (`fn wrap(self) -> Self`) — keeps its object form: the vtable entry calls the impl
  method and **boxes the answer** into a fresh `dyn Trait`, so `d.wrap()` on a `dyn Wrap`
  answers another trait object holding the concrete result. A `Self` PARAMETER (or a
  nested result shape like `Array[Self]`) keeps the trait out of `dyn` — the operator
  traits all declare `other: Self`, which is what keeps them static-only.
- Not supported in 0.1:
  - **Non-heap payloads beyond the enum lever** — the source type must be heap-allocated,
    with the one lever named above (an ENUM boxes on either layout). A scalar (a number,
    a bool) cannot be boxed even when a trait declares a method for it — its impl methods
    expect a pointer receiver the box does not have — and a value struct refuses with the
    same voice (E0220): the box stores one reference, and the group's members would have
    nowhere to live.
  - **Mut requirements over an inline enum's box** — a requirement taking `mut self`
    refuses at the vtable's materialization when the concrete type is an inline enum
    (E0231): the borrowed dispatch would have no place to write the mutation back to, so
    the requirement's writes would be silently lost. Take the requirement by `self`, or
    hold the enum in a heap struct and box that.
  - **Dyn method values** — `d.area` without a call is rejected; a method value needs a
    concrete receiver.
  - **Upcasts over generic template impls** — when a trait's impls are a generic template
    (`impl Shape for Box[T]`), the concrete types a box may carry are not enumerable and
    the upcast's compare chain has no closed arm set; upcast the concrete value before
    boxing it.
- A trait whose method signatures stay concrete is dyn-safe by construction: a flat
  vtable — one slot per trait method, in declaration order — covers the whole trait. A
  signature naming `Self` only in the receiver or as a plain boxed result is dyn-safe
  too (see above). A trait with a `Self` parameter or nested `Self` result, a trait
  declaring associated members (`type Item;`, `const CAP: i32;`), a trait carrying a
  receiverless member (the member's resolution is the type parameter's, and a vtable
  entry is a call on the boxed value with nothing to hang it on — the receiverless
  members' law above), and a trait with a
  requirement method declaring its own type parameters (a generic signature is one
  slot no single entry can spell — the trait-method-parameters law above) has no
  trait object form (`dyn Join`, `dyn View`, `dyn Make` are rejected) and is reached
  through a bound (`[T: Join]`) or an impl.

### Supertraits

- A trait may require another: `trait Shape: Described` — the name list after the colon
  is the trait's **supertraits**, comma-separated for several (`trait S: A, B`). An impl
  of the trait must come with an impl of each transitive supertrait for the same type:
  `impl Shape for Circle` refuses until `impl Described for Circle` exists, wherever in
  the file the two sit (the law reads the full impl registry, so the impl order never
  turns a later impl into a false refusal). A generic template impl wants the matching
  template of each supertrait (`impl Described for Box[T]` beside `impl Shape for
  Box[T]`), and a cycle (`trait A: B` requiring `trait B: A`) refuses at the declaration —
  no type could implement either.
- The supertrait relation is what the object upcasts ride: a `dyn Shape` upcasts to
  `dyn Described` (see the dyn chapter above). A bound reaches its supertraits'
  members too: `T: Shape` answers Shape's methods and every transitive
  supertrait's — Described's methods resolve through the same bound, the closure
  every bound-backed resolution walks (receiver calls and receiverless members
  alike). A member no trait in the closure declares refuses naming the parameter
  and the bound that would provide it.

### Default method bodies

- A trait method may carry a **default method body**: `fn harvest(self) -> i32 { ... }`
  spelled whole in the trait itself, beside the bare requirement form
  (`fn seed(self) -> i32;`). An impl that omits the method inherits it — **the impls inherit** the default: the
  checker synthesizes the impl-side method from the trait's own signature and body, so
  the body checks exactly like a written impl method — `Self` is that impl's target type,
  and the body sees the trait's other methods through `self`, the inherited defaults
  included. An impl that writes the method overrides the default, and the other defaults
  dispatch to the override. Defaults ride static dispatch, bound dispatch and the dyn
  vtable alike — an inherited method materializes per impl exactly like a written one.
- A malformed default body answers with one diagnostic (the block's own parse error);
  the trait's remaining members parse on, never a cascade off every token inside the
  block. A requirement signature still refuses parameter defaults: the requirement is
  the surface every impl and every bound call must match.
