# rho type system — the law

The type rules of rho 0.1.0, made concrete. §1–§11 number the core
rules; §12–§16 make the named mechanisms (`?`, operator typing, the
mut view, the operator traits, Show) law of their own.

## 1. Literals adapt to their consumer

An integer or float literal has no type of its own: it takes the type
its context demands. **Consumers**, exhaustively:

- the annotated type of a `let`/`const`/`static`/field/parameter/
  return type the literal flows into directly,
- the tail expression of a function or closure body (its declared
  return type — `fn f() -> i64 { 5 }` pins `5` to `i64`),
- the element type of a slice literal or struct-literal field,
- the operand position of a binary operator whose other side has a
  determined type (same type must result),
- a function argument whose parameter type is determined,
- the subject of an `as` cast,
- an arm of a match/if whose other arms determine the type.

With no consumer: integers are `i32`, floats are `f64`, and the value
must fit (the one range-position exception: a both-bare-literal
range defaults to `usize` — §20, cut 11a-r2). `bool` and `string`
literals always have their own type.

**Context-driven freezing for bare-literal lets (W.0.2.4a).** A
`let` whose initializer is a bare integer literal (optionally
negated; no width suffix, no annotation) starts *open*: at a
demand site — a binary operator about to refuse the same-type
law, an assignment whose typed side disagrees, or another
position with a determined integer type — an open binding on
one side *freezes* to the other side's integer type, exactly as
if the annotation had been written, and checking continues. The
demand site may stand in any nested block of the let's own
function (11a-r2's nested-demand reach): the first demand inside
a loop body, an if arm, or a match arm freezes the outer binding
the same way — a closure body is the one boundary (a capture
copies the value at one width, so a closure's read pins the
binding and never freezes it). The freeze is blocked when the
binding was mentioned by anything checked before the demand —
an earlier statement of the let's block, or of any block between
it and the demand, or the containing statement's own earlier
parts (a loop's condition, an if's earlier arms) — that site
already typed it at the default width, and a binding must never
emit at two widths; a blocked freeze leaves today's ordinary
error. The one-statement scan itself is conservative and
order-insensitive: it sees the containing statement (and, in a
block expression, the tail expression carrying the demand's
block) whole, minus the demand's own child subtree — a mention
anywhere in it blocks, even one that would textually type after
the demand (the check order inside one expression is not a law
to lean on). A negated literal adopts no unsigned type (the
suffix law's own refusal text), and the literal must fit the
frozen type (the annotated-let law's text, never a silent
wrap). The first demand wins: a later site demanding a
different width meets the frozen binding and refuses with the
ordinary same-type text.
A literal that cannot fit its consumer is a compile error (never a
silent wrap). For floats, **fit** means finite and representable: a
literal that rounds to ±inf, or to zero from a nonzero literal, is
out of range (subnormal-but-nonzero fits).

## 2. `const` infers; annotation pins a builtin

`const N = 4;` infers from the initializer (integer without other
consumer → `i32`). `const N: i64 = 4;` pins the type; the initializer
must comptime-fit it. The annotation may be any builtin type only.
Initializers must be comptime-evaluable: literals, other consts,
builtin operators on comptime values, `as` casts of comptime values.
"Other consts" reaches across modules through use bindings
(qualified, item-imported, or facade re-exported); the fold runs
after the module graph binds. An initializer that cannot fold — a
cycle, a non-comptime form, an unresolvable name, a value that does
not fit — is a compile error, never a silent zero. Statics fold in
the same fixpoint under the same law.

## 3. `as` is the general explicit conversion

One explicit conversion operator, one semantics — constants
truncate exactly like variables. The checked integer-to-`usize`
conversions at the positions in §20 are the only implicit
conversion; they do not extend this matrix or any operator's
same-type rule.

| from \ to | integers                             | f32/f64                |
| --------- | ------------------------------------ | ---------------------- |
| integers  | wrap/truncate/extend two's complement | exact (round to nearest, narrowing) |
| floats    | truncate toward zero, saturate out of range (NaN → 0) | convert |
| enum      | its tag (declared order, `i32`)       | —                      |

`enum_value as i32` yields the tag. There is no integer → enum
conversion. `bool`, `string`, slices, struct references, and `fn`
types do not participate in `as` in either direction.

## 4. traits: satisfaction is the impl block

A trait is a set of method signatures, any of which may carry a
**default body**. A user struct or enum **satisfies** a trait when
an `impl Trait for T` block exists and is visible (§6) — never
through a coincidentally matching method. Bare methods and dotted
names are ordinary methods: callable, but they never constitute
satisfaction. An impl block is checked at declaration: its path must
resolve to a trait declaration, and the block must provide every
signature of the trait **that lacks a default body** (name +
signature, with `Self` substituted by the target); an omitted
member with a default resolves to that body instantiated for the
target — its calls to the trait's other members dispatch statically
to the target's satisfying methods. Extra methods in the block are
ordinary methods of the target. The prelude's operator traits and
`Show` declare no default bodies: their members are the law. Since
coverage is total, a fully substituted (trait, type) pair has
exactly one impl block in the whole program. A duplicate is a
declaration error naming both impls, whether it is written by hand
or produced by `derive`. The orphan law admits an impl only when
its trait or its target type is declared in the impl's own package;
a foreign trait on a foreign type is a declaration error
(`module-system.md` §8). Visibility still determines which methods
a caller may name (§6), but it never creates a second satisfying
impl for one pair.

**Generic impls.** The target of an impl may be a generic type: the
impl carries the parameters as its own generics prefix and repeats
them on the target — `impl[T: Eq, Hash] Eq for Vec[T]` (arity must
match exactly; the bracket contents bind fresh variables, never
concrete types). The body is checked once under those bounds; at
every instantiation the bounds are verified like any §8 bound.
This is how std types carry their operator and `Show` impls: the
default slotwise `==` cannot see through a container's buffer
slice (slices are never comparable), so collections implement
`Eq`/`Hash` explicitly.

**Native satisfaction.** Builtins satisfy the prelude's `Show` (the
text kinds) and the operator traits `Eq`/`Ord`/`Hash` wherever the
corresponding operator exists — without impl blocks; the prelude's
own method declarations anchor them (§15, §16). An impl of such a
prelude trait targeting a builtin is an error: the operators and
format routing never consult it (a dead door the law closes).

**Supertraits** (A1, 0.4.0). A trait declaration may carry
supers — `trait Ord: Eq` — and the declaration is law in three
seats, all checked at declarations, both compilers, one text:

- **The impl gate.** `impl Sub for X` requires an impl of every
  declared super of Sub for X **in the same module** (transitively
  — the whole acyclic super set). §15's single pinned edge
  (Ord requires Eq) becomes the prelude's own
  `trait Ord: Eq` declaration under this general law.
- **The bound closure.** A type parameter bounded by Sub carries
  every super's bound: `T: Ord` satisfies an `Eq` demand at §8's
  transitive check. The closure walks the declared super set; a
  cyclic set refuses at the trait's own declaration, so the walk
  always terminates.
- **Nullary supers only.** A supertrait with type parameters
  refuses by name (`syntax.md` §4.2) — the parameterized seat is
  future work, lawed shut so no window opens it by accident.

## 5. Function overloading — exact match unique

Several functions may share one name. A call resolves by **exact
match**: parameter types + count + receiver equal to the argument
types. Exactly one match resolves; zero or more than one → compile
error naming the candidates (module + name + signature each).
Literal arguments use the consumer rule against each candidate: if
two distinct signatures both exact-match after literal adaptation,
it is ambiguous. Trait satisfaction is not this rule — it is the
impl-block lookup of §4. Receiver `mut`-ness is not a resolution
axis: two candidates differing only in `mut self` are an ambiguity.

A fn-typed VALUE called in place (a closure or an fn binding) has
ONE signature — no resolution: each argument types against its
parameter by the consumer rule (§1), and a typed argument at
another width refuses by position ("argument 1 of 'g' must be
'i32', got 'bool'"); the arity law rides unconditionally (a
unit-returning fn at the wrong arity refuses the same). The
extern import lane rides the same two laws.

## 6. Method visibility is import-scoped

The candidate set for `x.m(args)`:

- **native methods** — declared in the module that declares `x`'s
  type. They travel with the type: visible wherever the type is.
- **extension methods** — declared in any other module; they
  participate only if that module is in the caller's use closure
  (transitively via `use`/`pub use`).

Same-signature collisions between two contributing modules are a
compile error naming both — detected at the call site.

## 7. `use` has one form

Dotted `use a.b.c;` — the final segment binds a module or a public
item; the brace sugar and collision law live in `module-system.md`
§2. (Numbering preserved for cross-references.)

## 8. Trait bounds, verified per instantiation

Generic functions and types may carry bounds: `fn show[T: Show](x: T)`.
At every instantiation the bound is verified: the type argument must
satisfy the trait (§4). Bounds stack (`[T: Show, Eq]` — inside the
bracket after a `:`, or beside the signature in a `where` clause,
`syntax.md` §4.1 — the two spellings are one seat); a struct's
bounds are checked at each instantiation site. Calls through a bound
dispatch statically to the satisfying method for that instantiation
(bounds dispatch is always static). A bound licenses exactly its own
trait's operators (§15) **and every supertrait's** (§4's bound
closure — `T: Ord` licenses `==` through `Eq`); builtins satisfy
the operator-trait bounds natively (§4), and `Clone` natively for
the copy classes (§26-5).

## 9. References non-null; `T?` is Option sugar; weak

A struct type is a **non-null reference** to a reference-counted
object. There is no `null` value, no address-of, and no dereference
operator — none is needed: field access, method calls, and stores go
through the reference directly. Absence has one mechanism and two
spellings: `T?` and `Option[T]` denote the same type (**landed
2026-11-27, W.R19 B2** — the postfix spelling is the sugar; the
retired prefix `?T` refuses by name). There are
**no smart casts**: an `if` that
checked an Option does not refine the branch's types; unwrap via
`match` or the prelude's methods (`Option.get`, `Option.get_or`,
`Result.unwrap`, `Result.unwrap_or`). `Option[T]` and
`Result[T, E]` are ordinary generic enums of the prelude; user code
matches on them; `?` (§12) is the propagation sugar.

`weak[T]` — `T` a struct type — is the non-owning view of a
reference: `weak.from(p)` takes the view (bumps the weak count),
and `w.get()` yields `T?` — `Some` is a peek the consumer's
keep owns, `None` once the object has died. `weak.none` is the
**null view** — the zero handle the runtimes already carry; it
takes its `T` from context exactly as a bare enum constructor
does (a `weak[T]` want; with no want or a non-weak want the
program refuses), `w.get()` on it answers `None`, and its
copies and destructions are no-ops (the zero-safety law). A weak view is a
**managed value** (`spec.md` §1.1): every copy retains the view
(`wrc` += 1), every destruction releases it — struct fields and
captures of view type ride the ordinary drop walkers — so
reclamation (rc and wrc both 0) is real: no block is ever
leaked by having been observed. weak values are not
comparable; compare the results of `get()`. weak views are never
comparable, never hashable, never printable, and accept no impls —
locked (§10, §15, §16).

## 10. The `==` comparability law

`==`/`!=` require both sides the same type, and that type
comparable:

| type            | compares by                     |
| --------------- | ------------------------------- |
| bool, integers, floats | value (`NaN != NaN`)      |
| string          | content (bytes)                 |
| enums           | tag, then payload slots as if by `==` (the Eq default) |
| structs         | slotwise, each slot as if by `==` (the Eq default) |

Every comparison is Eq: reference-typed slots dispatch that slot
type's `eq` — the default recurses structurally; a home-module
`impl Eq for T` **replaces** the default entirely (§15). `!=` is
always `!(==)` — never independently implementable.

**Aggregates compare slot by slot under one law, struct and enum
alike.** A slot (field or payload) of slice, `fn`, or `Result`
type **disables the default entirely**: `==`/`hash` on the
aggregate is a compile error naming the slot until the type's
home module supplies `impl Eq`/`impl Hash` — a prelude type's
home is the prelude, so the error is permanent there (std
containers live on the user side of this rule — a buffer slice
is never comparable, so `Vec` implements its own). A `weak[T]`
slot **never participates and never disables**: weak is
invisible to the default equality and hash — two objects
differing only in their weak slots are equal and hash
identically (the byte law folds exactly what `==` compares).

On user structs and enums the element-wise default holds until the
impl exists.

**The defaults are total over acyclic data.** `==` and `hash`
terminate on every acyclic instance, at any depth and with any
amount of sharing: a copy equals its original and hashes
identically — sharing never influences a result. The walkers are
iterative — comparison depth never consumes the call stack — and
may key internal memo tables on placement, but addresses never
enter a result (`spec.md` §8). `x == x` is `true` on acyclic data.

**Strong cycles are a named panic.** A reference cycle reachable
through compared slots — only user struct references qualify; no
builtin cycles on its own, and slice, `Result`, and `weak` slots
are never traversed — meets a defined panic at the walker's cycle
check: `eq cycle`, `hash cycle` (`spec.md` §3). The blessed cyclic
shape needs no impl: break the back-edge with `weak` and the
comparison never traverses the cycle at all. When a cyclic
structure must compare equal to itself, carry a unique-id field
and `impl Eq`/`impl Hash` on it. Recursion inside a **user**
`eq`/`hash` impl is the impl's own law — unbounded user recursion
meets the general stack-overflow panic (`spec.md` §3), and `lt` is
always user-written (§15: no default ordering).

The language defines **no built-in identity comparison**, and no
address values: addresses never participate in `==`, hash, or any
observable behavior (`spec.md` §8). What is forbidden is the
address, not the semantics — programs needing object identity
attach a unique-id field and implement `Eq`/`Hash` on it.

Never comparable — **locked, no impl can unlock them**: `fn` types,
slices `[]T`, `weak[T]`, `Result[T, E]`. The lock binds those
types themselves; an aggregate containing one is not locked — its
default is disabled (above) until its own home-module impl
exists.

## 11. Values and references

Scalars, bools, and enums are values: assignment and argument
passing copy them. A copy of a value that CARRIES managed
elements (a managed-payload enum, a tuple, an array — §22-6) owns
+1 per managed element it carries: the copy retains, the death
releases (the S1.3 conversion; the slot row still copies bare —
the counts are the elements' own). Struct objects are shared references: assignment
and argument passing hand over the reference and retain (`spec.md`
§1) — copies never duplicate the object. Strings and slices are
handles — copied as references to the same data. There is no
deep-copy operator: cloning a struct is a user-written constructor
or method (a fresh `T { … }` built from its fields).

Value semantics pin observable behavior, not the calling
convention. Value parameters are immutable (§14), so no callee can
observe whether it received a copy: an implementation may pass
values by reference and materialize the copy only at a `mut`
rebind; likewise it may place a non-escaping object in a frame slot
or a heap block — placement is unobservable (`spec.md` §8).

## 12. `?` on Result/Option

`e?` requires `e: Option[T]` (propagates `None`) or `e: Result[T, E]`
(propagates `Err(e)`); the expression yields `T`. The enclosing
function must return `Option[U]` (any `U`) or `Result[U, F]` with
`F` exactly the propagated error type. Mixing — `?` on `Result`
inside a function returning `Option`, or the converse — is a compile
error in both directions.

**The explicit crossing (0.2.x additive, W.R9)**: the prelude's
`Option.ok_or[E](e: E)` / `ok_or_else[E](f: fn() -> E)` turn an
Option into `Result[T, E]`, after which `?` propagates it
same-channel — the bridge is the call, never an implicit
conversion. (The generic-`E` form landed with method-level type
parameters, §21 / W.0.2.3a; the W.R9 first cut pinned `E = string`
only.)

**The From ring (0.4.0, B1)**: `?` on `e: Result[T, E]` inside a
function returning `Result[U, F]` accepts three shapes, in order:

- `F` is exactly `E` — propagate as-is (the law above);
- exactly ONE **visible** `impl From[E] for F` exists — the
  failure value converts through its `from` member (`F.from(err)`;
  the call is compiler-inserted). The conversion is inserted
  **once**: From never chains — a crossing that would need two
  conversions is an error, not a search;
- neither — a compile error naming both types ("no visible
  From[E] for F").

The Option channel stays pure: `?` on `Option` inside a
`Result`-returning function (or the converse) is still the mixing
error above — From never crosses channels.

**The traits (§4's impl blocks)**: `trait From[T] { fn from(v: T)
-> Self }` and `trait Error: Debug` — prelude traits, addressed
by identity like the operators. A `From` impl lives in its
TARGET's home module (the operator-impl home law — conversion is
semantics, not presentation) and its member is `from`. `Error`
carries no members; an `impl Error for E` demands a visible
`impl Debug for E` in the same module (A1's supertrait law) and
is the bound the main protocol's `Result[(), E: Error]` rides
(W.0.4.0c).

## 13. Operator typing

Binary arithmetic/bitwise/shift/comparison operators require both
sides the **same** type; the result is that type (comparisons yield
`bool`). No mixed-width arithmetic: widen explicitly with `as`.
`&&`/`||` take and return `bool`. Unary `-` takes the operand's type
(integer or float); `!` is bool-not; `~` is integer bitwise-not —
one operator, one meaning, no conversions.

Comparisons on user types resolve through the operator traits (§10,
§15): `==`/`!=` through `Eq` (slotwise default, impl overrides);
`<`/`<=`/`>`/`>=` through `Ord` (explicit impl only). Integer
semantics (wrap, `MIN / -1 = MIN`, `MIN % -1 = 0`, `/0 %0` panic,
shifts mask by the left width) and float semantics (IEEE-754,
`/0.0` = inf) are `spec.md` §4.

## 14. The mut view

Assignment through a handle binding — field stores through struct
references, slice-element stores, `mut`-receiver method calls —
requires the binding to be `mut`; a call-site argument marker pairs
with a `mut` parameter in both directions. Handles: struct
references, `[]T`, `string`; values (scalars, enums) carry no
`mut`; `weak[T]` and fn values are managed but not handles
(`spec.md` §1.1's two axes) — they carry no `mut` parameters or
receivers either (nothing to store through), while a `let mut`
binding of either is as legal as any rebindable binding.
`mut` is permission, never representation: copying, retain/release,
and layout are unchanged. The view is shallow: a handle copied out
of a non-`mut` binding is governed by its own binding's `mut`. Value
parameters are immutable; the body rebinds with `let mut p = p;` to
mutate its copy.

## 15. The operator traits — Eq, Ord, Hash

Three prelude traits anchor the comparison and hash laws:

```
trait Eq    { fn eq(self, other: Self) -> bool }
trait Ord : Eq { fn lt(self, other: Self) -> bool }
trait Hash  { fn hash(self) -> u64 }
```

**Self** is reserved: inside a trait declaration it names the type
satisfying the trait; inside an impl block (and its methods) the
impl's target type. It is a type expression valid nowhere else.

### Enforced laws

The operator traits are addressed by **identity** against the
prelude — a user trait named `Eq` in another module does not hijack
the operators. On top of the §4 satisfaction law they carry four
pinned rules, all checked at declaration:

- **Struct/enum targets only.** An impl of an operator trait may
  target only a user struct or enum. Builtins satisfy the operator
  traits natively (§4) and their operators are locked to direct
  emission, so a builtin-targeting impl could never be observed by
  the operators while still satisfying bounds — a dead door the law
  closes.
- **Home module only.** The impl must live in the target type's home
  module. `==` semantics are a property of the type, identical in
  every module, independent of imports.
- **Sealed signatures.** `eq`, `lt`, and `hash` with the operator
  shapes (`(T, T) -> bool`, `(T) -> u64`) may be declared in
  exactly two places: the prelude's own operator-trait
  declarations (which anchor the shapes) and, as members, the
  matching operator-trait impl in the target's home module.
  Nowhere else — in particular a user trait may not declare a
  member with an operator shape, with or without a default body:
  the trait could never be satisfied, since its impl's `eq` would
  violate the seal — a dead door the law closes at the
  declaration. As a result `a == b`, `a.eq(b)`, and bound dispatch
  all name the same function — there is no second `eq` they could
  diverge to.
- **Ord requires Eq — declared, not pinned.** `impl Ord for T`
  requires `impl Eq for T` in the same module: the derived
  orderings (below) are sound only when `lt` and `eq` agree.
  0.1.0 pinned this single edge instead of growing a supertrait
  mechanism; 0.4.0 (A1) grew the mechanism — the prelude now
  declares `trait Ord: Eq` and §4's supertrait law carries the
  requirement (the impl gate and the bound closure alike).

### The contract

The compiler enforces shapes; the meanings are law:

- `eq` must be an **equivalence relation** (reflexive, symmetric,
  transitive).
- `lt` must be a **strict total order** consistent with `eq`:
  `a == b` exactly when `!lt(a, b) && !lt(b, a)`.
- `hash` must agree with `eq`: `a == b` implies
  `hash(a) == hash(b)`. An `impl Eq` **retires the default hash**:
  while the impl exists without an `impl Hash`, hashing `T` is a
  compile error. The retire law is this congruence guarded: the
  default hash folds exactly the values the default `==` compares,
  so an `eq` that redefines equality would silently break
  hash-based containers while the default hash lives on.

Violating the contract is a programming error the compiler does not
detect. **IEEE exception**: builtin float `==` is IEEE-754
(`NaN != NaN`, `-0.0 == 0.0`), not an equivalence relation; the
contract binds user impls, and aggregates with float slots inherit
the exception.

### Derivation and the byte law

- `==`/`!=` on user structs and enums resolve to the slotwise
  element-wise default until the home module's `impl Eq for T`
  exists; the impl's `eq` then replaces the default entirely
  (never merges) — and where §10 has disabled the default (a
  never-comparable slot), the impl is the only route to `==`.
  `!=` is always `!(==)` — never independently implementable.
- `<`/`<=`/`>`/`>=` exist on a user type **only** through
  `impl Ord for T` — no lexicographic auto-derive. `a < b` calls
  `lt(a, b)`; the rest derive: `a > b` is `lt(b, a)`, `a <= b` is
  `!lt(b, a)`, `a >= b` is `!lt(a, b)`.
- The default `hash` folds the same values the `==` law compares:
  64-bit FNV-1a (offset basis `0xcbf29ce484222325`,
  prime `0x100000001b3`) over the slots in declaration order —
  integers = little-endian bit patterns; **floats are normalized
  (`-0.0` folds as `+0.0`) then taken as little-endian bit
  patterns** (`f32` 4 bytes, `f64` 8); bool = one byte; string =
  content bytes; a struct-reference slot folds the referenced
  object's hash — recursively, the same values its `Eq` compares;
  enums = tag (`i32` little-endian) then payload slots; `Option[T]` =
  constructor then payload. Addresses are never hashed. Cyclic data
  meets the same defined `hash cycle` panic as `==` does `eq cycle`
  — the §10 cycle law covers both; node-memoized recomputation is
  invisible (a shared slot folds the same subhash it would
  recompute). The byte law
  is pinned because hash values are behavior, and behavior must be
  identical across compilers.

**The never-list is locked**: `fn` types, slices `[]T`, `weak[T]`,
and `Result[T, E]` are never comparable and never hashable, and no
impl can unlock them. The `derive Eq, Hash` opt-in (§25) can
materialize these defaults as explicit satisfactions but never
extends them past the never-list.

Bounds follow §4–§8 unchanged: `[T: Eq]`/`[T: Ord]`/`[T: Hash]` as
ordinary §8 bounds with static dispatch.

## 16. Show and Debug — the two printing traits

```
trait Show  { fn to_str(self) -> string }
trait Debug { fn debug(self) -> string }
```

Prelude traits, addressed by identity against the prelude like the
operator traits.

- **Builtins satisfy `Show` natively** (§4): integers, floats,
  bools, and string print directly (`string.to_str` is the value
  itself); no impl blocks exist for them and none are allowed.
- **User structs and enums** satisfy `Show` via `impl Show for T`,
  subject to §4's orphan and whole-program coherence laws. The
  impl's receiver follows the target's kind: a reference for
  structs, the value for enums. Unlike the operator traits, Show
  impls need not live in the home module when the trait is local to
  the impl's package or the target is local to it. Exactly one impl
  exists for a (trait, type) pair, so output is deterministic;
  operator traits retain their stricter home-module rule because
  equality feeds hashing and program logic (§15).
- `printf`/`eprintf`/`format` placeholders accept exactly: the text
  kinds, and types with a visible `impl Show` — routed through the
  impl's `to_str`. `Option`/`Result`, slices, `weak`, and `fn`
  types are **never printable** — locked, no impl unlocks them.
- **Directives** (F1.5) refine a placeholder's rendering without
  touching its routing — the grammar is spec §5's (`{:spec}`:
  align, `'0'`, width, `.prec`, base). The type agreements are
  compile-time laws: a base (`x`/`X`/`o`/`b`) requires an integer
  argument; the `'0'` flag requires a number (integer or float)
  and a width; a precision requires a float. Width and alignment
  apply to any printable value — Show text pads around its
  `to_str` output. A base renders the argument's two's-complement
  declared-width bit pattern unsigned; a precision rounds
  half-even on the value's exact decimal expansion (fixed
  notation); `-0.0` keeps its sign; `inf`/`nan` print as-is.
- `to_str` may also be called directly as an ordinary method
  wherever the trait is visible.

### 16.1 Debug — the debugging lane (A8, 0.4.0)

The second printing trait: Debug is the lane for programmer-facing
structure, Show the lane for presentation. One directive routes
through it.

- **Builtins satisfy `Debug` natively**, rendering exactly as the
  Show lane (`string.debug` is the value itself — no quoting in
  0.4.0); no impl blocks for builtins, as ever.
- **`Option`/`Result` satisfy `Debug` by default, slotwise** — the
  operator-trait default family's printing member: `None`/`Some(v)`
  render `"None"`/`"Some(" + v's debug + ")"`, `Ok(v)`/`Err(e)`
  alike. Unlike Eq/Hash, `Result` is NOT refused here — Debug is
  presentation (an unprintable `Err` is the debugging lane's own
  failure), and both channels' payloads must themselves be
  debug-able. A hand `impl Debug for Option`/`Result` is not
  allowed: the defaults are prelude-owned, like the operators'
  native satisfaction of builtins.
- **The Debug never-list**: slices `[]T`, `weak[T]`, and `fn`
  types are never debug-printable, and no impl unlocks them
  (`Option`/`Result` print in this lane alone — `{}` keeps them
  unprintable, §16 above unchanged).
- **User structs and enums** satisfy `Debug` via
  `impl Debug for T`, with Show's receiver, orphan, and coherence
  rules; the member is `debug`. Debug is presentation, not
  semantics, but one (trait, type) pair still has only one impl in
  the whole program.
- **`derive Debug for T;`** (§25) MINTS the member as ordinary
  code: the body pass appends a real `fn debug(self) -> string`
  to the derive's impl — a format-composition body checked and
  emitted like user code, routed by `{:?}`, by bounds, and by a
  direct `.debug()` call exactly as a hand impl's method is.
  The derived renderings, the byte law: a struct is
  `Name { f: <debug>, .. }` (declaration order, `Name { }` when
  there are no fields); an enum's nullary variant is `Name`; a
  tuple-payload variant is `Name(<debug>)` (`Name()` when the
  payload is empty); a brace variant is `Name { f: <debug> }`.
  A slot on the never-list — or nesting to one — refuses by name
  at the derive. Two named refusals beside it: the target must be
  a non-generic aggregate in 0.4.0 (a generic target hand-writes
  the impl with its own `[T: Debug, …]` bounds), and a brace
  variant's payload field may not be spelled `format` — braces
  bind by field name (`syntax.md` §7), and the derived arm's
  holes call the prelude's `format`, which the binder would
  shadow; hand-write the impl. The derived positional binders are
  unspellable (`$d0`, `$d1`, …): a bare binder that names a unit
  variant of the payload's enum is that variant, never a binder
  (§7), so a spellable binder would refuse a legal program. The
  cost law: a type that never derives `Debug` never grows a debug
  method — the derive is the only cost; an unused derive still
  mints (the method is ordinary code).
- **`{:?}`** is the Debug directive: the placeholder accepts
  exactly the text kinds (natively), `Option`/`Result` (the
  defaults), tuples and arrays (elementwise through the debug
  lane, the §16 tuple/array renderings `(a, b)`/`[a, b]`), and
  types with a visible `impl Debug` — hand and derived impls
  route through the impl's `debug` alike. The directive
  takes **no companions in 0.4.0**: the spec is exactly `?`
  (`{:?}`); any align/`'0'`/width/`.prec`/base beside it is a
  compile error, one text both compilers.
- `debug` may also be called directly as an ordinary method
  wherever the trait is visible.

## 17. Expression and block values; the definite-exit law

**Every block has a value** (`syntax.md` §5): the optional final
expression is the block's value; without one it is **unit**.

**Unit** is the type of nothing-at-all. Its notation is `()` in
type position alone (B3, 0.4.0 — main's `Result[(), E]` protocol
names it, module-system §5); everywhere else it has no name — it
is the return type of every function and closure declared without
`-> T` ("void" in these documents means unit). The unit VALUE has
exactly one literal, `()` (B3 — the argument of a unit-payload
constructor, `Result.Ok(())`); it cannot be bound, passed,
stored, or used as a type argument outside the protocol's own
seat (a `let`, parameter, or field of unit type is a compile
error); and it is always discardable — an expression statement
throws any value away.

Values compose:

- `if`/`match` in expression position unify their arms; an arm's
  value is the expression's value or its block's value (literals
  adapt per §1); an `if` expression requires `else`.
- A `while` or `for` has unit value when it completes. A `loop`
  takes its value from the `break` statements that target it: each
  must carry the same type, and `break;` carries unit. A value-
  carrying `break` may target only `loop`, never `while` or `for`.
  A `loop` with no `break` targeting it never completes — it is a
  **diverging expression**; one with a targeting break may complete
  and is conservatively treated as completing.
- A block that never reaches its end never yields: it is a
  diverging expression usable as any type.

**Divergence.** The primitive diverging expression is `panic(e)`
(`syntax.md` §6.6): it never yields, is legal wherever an
expression is expected, and does not constrain unification.
Derived divergence: an if/match whose arms all diverge, a unary
expression over a diverging operand, a `loop` with no break
targeting it, a block whose tail diverges or whose end is
unreachable. `e?` is not
divergence: it yields `T` or propagates (§12). Note what is *not*
an expression: `return`, `break`, `continue`, `let`, assignments,
and `defer` are statements.

**The definite-exit law.** The end of a function body must not
complete without a value. Define **never continues** over
statements — a statement never continues when execution cannot
proceed past it:

- `return e;` / `return;`, `become f(...);`, `break`, and
  `continue` never continue.
- A statement that always evaluates a diverging expression
  never continues: the expression statement `panic(e);`, a `let`
  or assignment whose right side is `panic(e)`.
- `if`/`else` never continues iff both branches never continue;
  an `if` without `else` always continues. (A branch is a block —
  the block predicate is defined below.)
- `match` never continues iff it is exhaustive and every arm
  never continues: an expression arm does when it is a diverging
  expression, a block arm when its block never continues.
- `loop` never continues iff no `break` targeting it is lexically
  inside it — a break-free loop never completes, and any break,
  even a conditional one (`loop { if c { break; } }`), makes the
  loop conservatively continue (it may spin forever and yet be
  escaped; reachability of the break is not analyzed). `while`
  always continues — its condition may be false on the first check.
  `for` also always continues — its range or iterator may be empty.
- Every other statement — `defer`, plain assignments, `let` with
  `?` (propagation is conditional), expression statements —
  continues.

A block **never continues** when its end is unreachable or its
tail expression diverges; its end is unreachable iff some
statement in it never continues (verified recursively through
nested blocks and arms; statements after such a statement are
still checked, though unreachable). A function body is well-typed
when its tail expression has the declared return type, or the body
diverges (divergent tail, or unreachable end). Falling off the end
of a non-unit function is a compile error; a unit function falls
off normally.

This — plus value receivers on generic enums (§4's generic impls
over the prelude's enums) — is what lets the prelude define its
accessors as ordinary rho source:

```
fn get(self) -> T {
  match self {
    Some(v) => v,
    None    => panic("unwrap on empty"),
  }
}
```

That is `Option[T].get`; `get_or`, `Result.unwrap`, and
`unwrap_or` are the same shape. No intrinsic anchors exist for
them: the `intrinsics.` window stays closed to control flow.

## 18. Variant construction and inference

A variant constructor — path form (`Result.Ok(e)`,
`Shape.Rect { w: 7 }`) or bare form (`Ok(e)`, `None`) — produces a
value of its enum instance. Type arguments are **inferred, never
written at the constructor**:

- a type parameter that occurs in the variant's payload is bound by
  unifying the payload argument types against the declared payload
  types;
- a parameter not so bound comes from the **consumer** type — the
  position the constructor flows into (§1's consumer list);
- a parameter still undetermined is a compile error; a payload-less
  variant always needs a consumer or an annotation.

The bare form's **enum** is the consumer's as well: `Ok(1)` in a
position of type `Result[i32, string]` means `Result.Ok(1)`, and
`None` in a position of type `i32?` means `Option.None`. Bare
resolution is consumer-directed — the name is tried as a variant of
the consumer's enum, after ordinary name and function resolution
(an explicit binding or function of the same name still wins).
There is no variant scope to fall back on (`use` imports types and
items, not variants, `module-system.md` §2), so a bare constructor
in a position with no determining consumer type is a compile error
(annotate the consumer, or use the path form).

## 19. The unsafe window and the intrinsics (0.2.x additive, W.R11)

`unsafe { … }` is a **contextual keyword** block (`unsafe` remains a
legal identifier everywhere else; only `unsafe {` at statement
position opens a window) whose only semantic is the gate: inside it,
the reserved `intrinsics.` namespace resolves. Nothing else about
checking changes — the window is lexical (a closure inside it keeps
the gate), its exit-ness is its body's, and the zero-UB promise of
§1.2 covers exactly the safe subset: **inside unsafe, UB is the
programmer's.**

`ptr[T]` is a builtin type — a raw linear-memory address with a
phantom element type. It is born only from the intrinsics (so
"constructible only inside unsafe" holds by construction), it is
never comparable (addresses are unobservable, §1.5), never
printable, never hashable, and a struct slot of ptr type disables
the slotwise Eq/Hash defaults like `fn` and slices do. It passes,
returns, and stores like a scalar (an i32 lane).

The intrinsic table is closed and target-split (`intrinsics.core`
is the portable memory mechanism; `intrinsics.wasm` names wasm
facts — the split exists so "grow the linear memory" never becomes
a portable primitive):

| entry | shape | law |
| --- | --- | --- |
| `core.alloc(n)` | `(i32) -> ptr[u8]` | a fresh zeroed raw block |
| `core.free(p)` | `(ptr[T]) -> unit` | releases the block `p` was born from |
| `core.realloc(p, old, new)` | `(ptr[T], i32, i32) -> ptr[u8]` | grow/move; `min(old, new)` bytes survive |
| `core.memcpy(d, s, n)` / `memmove` | `(ptr, ptr, i32) -> unit` | byte copy; memmove is overlap-safe |
| `core.memset(d, byte, n)` | `(ptr, i32) -> unit` | byte fill |
| `core.size_of(v)` / `align_of(v)` | `(T) -> i32` | the layout constants of `v`'s type (the operand still evaluates) |
| `core.load(p)` / `store(p, v)` | `(ptr[T]) -> T` / `(ptr[T], T) -> unit` | typed scalar access; the element must be a scalar |
| `core.ptr_add(p, n)` | `(ptr[T], i32) -> ptr[T]` | byte offset |
| `core.reinterpret(p)` | `(ptr[A]) -> ptr[B]` | B from the consumer's annotation — inference cannot pick it |
| `wasm.memory_size()` | `() -> i32` | pages |
| `wasm.memory_grow(d)` | `(i32) -> i32` | pages before, −1 on refusal |
| `wasm.table_size()` | — | deferred: the table is kernel-internal; a later 0.2.x cut carries it |
| `native.isa()` | `() -> i32` | the target's ISA: 0 = amd64, 1 = arm64 (0.3.0, D6) |
| `native.os()` | `() -> i32` | the target's OS: 0 = linux, 1 = darwin |
| `native.page_size()` | `() -> i32` | the target's mmap page constant (16384 darwin-arm64; 4096 the linux seats) |

The kernel's `k.memcpy`/`k.memmove`/`k.memset`/`k.realloc` are the
mechanism's audited growth (spec.md §9): raw bytes over the linear
memory, outside the object world — a raw block carries no header
discipline the compiler will defend.

### 19.2 The native facts table (0.3.0, D6)

`intrinsics.native` is the wasm table's mirror on the native side:
it names **target facts**, and the split is the whole law — the
entries are **compile-time constants of the target** (a cross
compiler knows them; the native backends fold them at lowering,
they are never runtime calls), and each table refuses on the
other side's builds BY NAME: a wasm build consuming
`intrinsics.native.*` refuses (the wasm roads never gain a
machine fact), and a native build consuming `intrinsics.wasm.*`
refuses symmetrically (the linear memory's probes never become
portable). The refusals are named diagnostics at CHECK — the
wasm-only toolchain refuses the native table outright; the self
compiler carries the build's road through its checker (wasm the
default, the native driver marks its seat) and refuses each
table on the wrong road — never silent wrong code. The safe
wrapper surface over this table is `std.native`
(the 0.3.0 wave's `std.native…` component, plan §2.4).

**The table's one non-fact entry (D2b cut 2, 0.4.0)**:
`native.data_ptr(buf)` answers the buffer's DATA pointer as
`ptr[E]` (`E` = the element; a string is bytes — `ptr[u8]`). It
is the C lane's own mint (spec.md §1.6): the pointer a
`extern "C"` call receives, inside the same unsafe window as the
whole intrinsics family. THE ROAD LAW: it lowers on the arm64-mac
road alone (the C lane's first cut seats its imports there); the
wasm roads refuse it with the facts table's own split, the other
native roads refuse at lowering by name — never a truncated
pointer. A rho string is never implicitly a C string: the caller
builds the NUL-terminated bytes and hands `data_ptr` the buffer.

### 19.1 The `v128` register value (W.0.2.3j, 0.2.x additive)

`v128` is a builtin **register value** type: a fixed 128-bit
SIMD register whose lane arrangement the OPERATOR names, never the
type (the type carries no shape). It is born only from the
`intrinsics.v128` table, and its laws mirror `ptr`'s minus the
address: it is never printable (§16), never hashable, never Eq
(no slotwise default — a hypothetical slot would disable it), and
refused by the FFI whitelist (§1.6). It is **zero-safe** (zeroed
lanes are legal) and copies bitwise with no refcount — a value,
not an object.

In this cut `v128` lives only in **bindings, parameters, and
results** — `let` bindings, fn params, fn returns, and temporary
values. Struct fields, array rows (`[N]v128`), tuple lanes, and
slice elements refuse with a named diagnostic: 16-byte alignment
rides the layout wave. The operand of an index, a comparison, or
any operator other than the table below is a compile error.

The `intrinsics.v128` table (the SIMD minimal set): four lane
widths — `i32x4`, `i64x2`, `f32x4`, `f64x2` — for the lane
operations (the narrow `i8x16`/`i16x8` lanes ride the follow-up
wave on this table's template); the lane index is a comptime
literal:

| entry | shape | law |
| --- | --- | --- |
| `v128.splat_i32x4(n)` / `splat_i64x2` / `splat_f32x4` / `splat_f64x2` | `(lane) -> v128` | every lane holds the operand |
| `v128.extract_i32x4(v, l)` / `extract_i64x2` / `extract_f32x4` / `extract_f64x2` | `(v128, lane-idx) -> lane` | reads lane `l` (0-based; comptime) |
| `v128.replace_i32x4(v, l, x)` / `replace_i64x2` / `replace_f32x4` / `replace_f64x2` | `(v128, lane-idx, lane) -> v128` | lane `l` becomes `x` |
| `v128.add_i32x4(a, b)` … `add_i64x2`, `add_f32x4`, `add_f64x2` (and `sub_`, `mul_`) | `(v128, v128) -> v128` | lane-wise; integer mul wraps, float follows IEEE |
| `v128.bitand(a, b)` / `bitor` / `bitxor` | `(v128, v128) -> v128` | shape-free whole-register bitwise |
| `v128.load(p)` | `(ptr) -> v128` | 16 bytes at `p` (in-bounds, the §1.2 panic law) |
| `v128.store(p, v)` | `(ptr, v128) -> unit` | writes 16 bytes at `p` |

The set is closed: no comparisons, no `any_true`, no shuffle, no
conversions — lanes come out as scalars and compare there (the
minimal set's answer to masking; the follow-up wave carries the
rest on this table's template).

## 20. `usize` is the index and count currency

`len` returns `usize`. Indexing and allocation ultimately operate
on a target-width `usize`, but the following positions accept **any
integer type** and perform one checked conversion at the seat
(lawed 2026-11-23; LANDED 2026-11-28, session 200, row W.R19 C1):

- the operand of built-in indexing `s[i]` (fixed arrays additionally
  follow §23's computed-index purity and frame-view rules);
- each supplied bound of built-in slicing `s[a..b]` or `s[a..=b]`;
- the count of `make([]T, n)` and `make([]T, n, fill)`;
- the count of `Vec.with_capacity`.

This list is exhaustive. The source operand is evaluated exactly
once, then converted to `usize`. A negative value, or a positive
value above the target's maximum `usize`, is the defined **`index
out of range`** panic. Conversion never wraps and never selects
from the end. It remains a runtime panic when the operand is
comptime-known, exactly as constant division by zero remains a
runtime panic. Thus `xs[-1]` has an `i32` index and panics at the
check, while the explicitly unsigned literal `-1usize` remains a
compile-time refusal under `syntax.md` §2.2.

After conversion, the ordinary operation still applies: an index
at least `len(s)` is `index out of bounds`, invalid slice bounds
are `slice out of bounds`, and an allocation whose valid count
cannot be satisfied is `out of memory`. A closed slice bound is
compared inclusively; an implementation that forms an exclusive
successor must check it, and overflow is `slice out of bounds`,
never a wrapped empty range. On wasm32,
`a[0..=4294967295usize]` is therefore a defined
`slice out of bounds` panic, not an empty slice (implementation
defect A9 tracks the current nonconforming desugar).
`make([]T, 0)` is legal.

Float, `bool`, `string`, and every other non-integer type refuse
at compile time. No other position converts implicitly:
arithmetic, comparisons, ordinary function arguments, and library
methods not named above keep their declared types. In particular,
`Vec.get/set/insert/remove_at` and `Map.reserve` continue to take
`usize` exactly; an explicit `as usize` conversion at those call
sites follows §3's wrapping semantics and is checked by the
operation that consumes the result.

**Range bounds have their own typing rule; they are not conversion
seats.** Both bounds evaluate exactly once and must have one integer
type. A bare literal bound, including its negated form, adopts the
other bound's integer type and must fit it; two computed bounds of
different types refuse. Two bare literal bounds default to `usize`.
A negated literal never adopts an unsigned type (`syntax.md` §2.2).
The loop variable has the bounds' type. A half-open range is empty
when `lo >= hi`; a closed range is empty when `lo > hi` and includes
`hi` otherwise. After a closed range yields `hi`, it terminates
without evaluating a successor, so the maximum value of the integer
type cannot wrap the loop.

**A count of things is `usize`.** Element, byte, and entry counts
use `usize` in language and library signatures, never a signed
width. The conversion seats above do not change the declared type
of these APIs:

- `Vec.n`, `Vec.len`, `Vec.get/set/insert/remove_at` — the index
  surfaces take and return `usize` exactly;
- `Map.count`, `Map.len`, `Map.reserve(want)`;
- `rand.fill(r, n)`, `utf8.step(s, at)`, `utf8.cp_count`,
  `utf8.Step.width` (a byte count; `Step.cp` stays `i32` — a code
  point is a VALUE, not a count), `wasm.Rd.take(n)`.

File descriptors, file offsets (`fs.seek/tell`), exit codes, errno,
read/write `ssize_t` results, and code points are values rather
than element counts and keep their own contract widths.

Every access keeps its runtime bounds check; elision is permitted
only when the compiler proves the check redundant (W.R5). On a
32-bit target the conversion rejects values above the `usize`
ceiling before they can truncate into an address lane.

## 21. Method-level type parameters (W.0.2.3a, 0.2.x additive)

A method may declare type parameters of its own —
`fn Option.or_wrap[E](self, e: E) -> Result[T, E]`. The owner's
grafted parameters come first, the method's own appended: inside
the body `T` still names the owner's variable and `E` the method's,
and the instantiation site binds them in that order. Four laws:

1. **No shadowing**: a method's own parameter may not reuse an
   owner parameter's name — the owner's names are reserved on its
   methods (a compile error, both compilers, identical text).
2. **The receiver binds only the owner's**: a bare `self` defaults
   to the owner instance over the owner's variables
   (`Option[T]`, never `Option[T, E]`); the method's own
   parameters bind from the **arguments** at the call site — the
   free-fn inference law, receiver first.
3. **Bounds verify per instantiation** exactly like any generic:
   `[E: Show]` on the method refuses a non-Show `E` with the §8
   diagnostic.
4. **Unbound is refusal**: a method parameter that no argument
   mentions (appearing only in the return type, or nowhere)
   cannot be inferred — `cannot infer the type argument(s) of
   'Owner.method'`, the free-fn text; inside another generic's
   template body the unbound variable passes through and the
   clone's re-check binds it (the H1.20 law).

Impl methods may not declare own parameters yet — the refusal
stands (the surface opens if a consumer appears).

## 22. Tuples (W.0.2.3b, 0.2.x additive)

A tuple `(A, B)` is an **inline positional value aggregate** — the
enum payload row (`§15`: "tag, then payload slots") without the tag.
It is not a value-model change: multi-field inline values already
exist as enum payload slots; a tuple gives that shape a type
identity. Six laws:

1. **Identity is structural**: arity, order, and element types
   `(A, B) = (A, B)` — and nothing else; `(A, B) ≠ (B, A)` and
   `(A,) ≠ A`. Tuples nest (`((A, B), C)`) and instantiate
   generics (`Map[K, (V, u32)]`, `Option[(A, B)]` — an enum
   payload row may be a tuple).
2. **Elements ride the enum-payload laws**: any type legal in an
   enum payload is legal in a tuple; `weak[T]` and `fn` types
   refuse (the same refusal, the same text shape). A tuple is
   zero-safe exactly when every element is (§1.3's law applied
   elementwise — a struct field of tuple type may be omitted only
   then).
3. **`==` is the slotwise default, forever**: elementwise in
   order, recursively (§15's derivation law applied to elements);
   a never-comparable element (slice, `fn`, `Result`, `ptr`,
   `weak`) disables `==` for the whole tuple and **no impl can
   rescue it** — operator-trait impls target user structs and
   enums only (§15), so a tuple's comparability is fixed by its
   elements for good. Float elements carry the IEEE exception.
   `!=` is `!(==)`. The law holds wherever the tuple sits — as a
   value, an enum payload row, or a struct field: a struct's
   derived `==` compares a tuple field's elements in order, never
   the row's leading bytes alone.
4. **`hash` folds the same values `==` compares** — 64-bit FNV-1a
   over the elements in order, recursively (§15's byte law
   elementwise; a struct-reference element folds the referenced
   object's subhash, an enum element folds tag then payload).
   Hashable exactly when comparable. A tuple inside a struct
   field or an enum payload row folds through the containing
   object's derived hash the same elementwise way.
5. **`{}` prints `(e0, e1, …)`** — a builtin rendering, elements
   through their own printable form (`1, abc` for `(i32, string)` —
   text kinds print bare, Show impls route through their `to_str`);
   not overridable (no impl can target a tuple), printable exactly
   when every element is. **`Ord` never exists** on a tuple (§15's
   no-auto-derive law, permanent for the same no-impl reason).
6. **A tuple owns its managed elements** — the inline-aggregate
   conversion (S1.3, landed in the 0.3.0 window; the pre-S1.3
   borrow law is retired): the value carries +1 per managed
   element (a struct reference, a buffer, a managed-payload enum,
   a nested managed aggregate). Every read of the whole row
   retains — a copy aliases the row, so retain-on-copy and
   release-at-death land paired — and every death releases:
   scope ends, param deaths, overwrites, discards, match
   scrutinee parks, eq operand rows. The projection `t.0` is a
   SELECT: the projected element's +1 passes to the consumer
   bare, the row's other counts die at the selection. A managed
   tuple inside a struct field, a slice cell, an array, or a
   closure capture dies through the containing object's walker
   (§24) — the row's steps precomputed at layout time, arrays
   unrolled (N is comptime).

**Projection** `t.0` is a compile-time position (the token after
the dot is an integer literal): the receiver must be a tuple and
the index smaller than its arity, else a compile error naming the
receiver's type and arity. The element type is the indexed
element's.

**Patterns**: tuple patterns match elementwise (§7); a
destructuring `let (a, b) = t;` requires an irrefutable pattern.
Binders are fresh immutable (or `mut`-marked, let position only)
bindings of the element types.

**Comptime refusal**: a tuple literal in a `const`/`static`
initializer is a compile error by name — `a tuple literal is not a
comptime value` (the fold pass substitutes `Const` nodes only;
folding may arrive later as an additive change, never silently).

The never-list extends: a tuple **containing** a never-listed
element inherits the element's refusal — a tuple with a slice
element never compares, never hashes, never prints.

## 23. Array types `[T; N]` (W.0.2.3c, 0.2.x additive)

An array `[T; N]` is a **fixed-arity inline value aggregate** — N
elements of one type parked as a lane row (§15's payload-slot law
applied to N identical positions; a tuple whose elements all share
one type). Seven laws, four of them §22's applied positionally:

1. **Identity is `(T, N)`**: the element type and the literal
   arity; `[T; 4] ≠ [T; 5]` and `[T; N] ≠ []T` (a slice is a
   heap-backed (ptr, len) pair — a different value model, the
   dynamically indexed buffer). **N is a comptime integer
   literal**, `u32`, `1 ≤ N`; a named length refuses by name in
   0.2.x (no const-generic surface). The CAP: `N ×` the element's
   parked byte width ≤ **512** and the total lane count ≤ **128**
   — beyond either the type refuses by name, naming both bounds
   and the heap path (`make`, slices) as the large-buffer story;
   the ABI wave (§3's fixed header) owns the frame-memory
   revisit.
2. **Where it lives**: the value IS its lane row — locals under
   the wasm compilers (that is the frame there), zero
   allocations, exactly like an enum value's payload row. No
   header, no walker, no heap traffic.
3. **Construction**: the LIST literal `[a, b, c]` types by
   context — under an array-typed want it is an array literal
   (elementwise unification), everywhere else a slice literal
   (the comma law rides the existing grammar unchanged); the
   REPEAT literal `[v; N]` fills every position with `v` (the
   same literal-only N). `[T; 0]` and `[v; 0]` refuse — there is
   no empty array (the unit-stays-unnameable twin). The zero-form
   asymmetry with slices is DELIBERATE, not an oversight: a slice's
   zero length is a real value with two constructions (`[]` and
   `make([]T, 0)`, `type-system.md` §20), while an array is an
   inline row in a frame slot or a register row, and an inline row
   of zero lanes has no representation to name.
4. **`==`/`hash` are slotwise in element order, forever** — §22's
   laws 3 and 4 applied to positions: elementwise, recursively;
   a never-comparable element disables `==` for the whole array
   and no impl can rescue it (impls cannot target an array);
   `hash` folds the same values (FNV-1a, element order); floats
   compare/fold through the IEEE exception. **`Ord` never
   exists.**
5. **`{}` prints `[e0, e1, …]`** — the slice-literal rendering
   law (elements through their own printable form); printable
   exactly when every element is.
6. **A copy owns what it carries** — §22-6's law, positional:
   assignment, argument passing, and returns copy the lane row
   AND retain per managed element; the copy's death releases
   through the same walk (the S1.3 conversion; the repeat literal
   `[v; N]` retains per cell past the first — one fill +1 cannot
   serve N cells).
7. **Indexing — the literal fast path and the computed frame
   view (F4b, 0.4.0)**: an integer-LITERAL `k` is the comptime
   fast path — within bounds the element type is `T`, out of
   bounds a COMPILE error naming the bound (W.R5 cut-6's
   elision, kept whole). A COMPUTED index is legal since F4b:
   `k` is `usize` (the §20 currency; the slice seat's own
   want-adaptation and open-binding freeze ride here too), and
   the access **borrows a frame view** — the desugar is a
   select chain over the lane row (`if k == 0 { a[0] } else if
   k == 1 { a[1] } … else { panic }`), every arm a LITERAL index
   (the comptime lane read), the final arm the runtime bounds
   check (`panic`, the slice OOB family's own trap). No copy is
   made, no block is allocated, and the chain is bounded by the
   arity cap (≤ 128 lanes, law 1) — a memory-parked
   representation is deliberately NOT taken (an array is a
   value; its frame slots are its home). The receiver of a
   computed index must be a side-effect-free lvalue (a binding,
   a field chain, an index chain) and the index itself a
   side-effect-free expression (a path, a literal, pure
   arithmetic over them) — every arm re-reads both; a call at
   either seat refuses by name (bind it first). `.as_slice()`
   remains the ESCAPING-view seat — a heap
   slice COPY under the slice literal's +1 ownership law —
   never the toll for indexing.

Arrays sit in every aggregate seat a tuple sits in: struct
fields, enum payload rows, generic arguments (`Vec[[4]i32]`),
slice elements, tuple elements — with the same flattened
engine steps (a `[4]i32` field compares as four i32 steps; a
`[(i32, string); 2]` field as the two tuples' steps).

The never-list extends positionally: an array **of** a
never-listed element inherits the element's refusal. `weak` and
`fn` elements refuse at the type (the enum-payload law).
`comptime` refuses array literals by name — `an array literal
is not a comptime value` (the fold pass substitutes `Const`
nodes only).

## 24. `Drop` — the death hook (W.0.2.3d, 0.2.x additive)

The prelude declares the resource hook:

```
trait Drop { fn drop(mut self); }
```

`Drop` is the user's seat at the **death check** — the release
that takes a block's `rc` to 0 (`spec.md` §1.1/§1.4). It is the
RAII surface: a guard type closes its handle, logs its exit,
releases its lock — as a property of the type, at the moment the
last owner lets go, wherever that is (scope exit, overwrite,
container death, process wind-down). Ten laws:

1. **The hook seats in the walker, before the field releases.**
   At `rc → 0` the block's drop walker runs the satisfying
   `drop` FIRST — the body sees every field still alive — and
   then releases the managed fields exactly as the default
   walker always did. **`Drop` is a hook, not a replacement**:
   a type without an impl keeps the default walker unchanged.
   This is deliberately the opposite of `Eq` (§15), whose impl
   replaces the default comparison entirely; the asymmetry is
   law because the two defaults mean different things — one is
   an observation the type may redefine, the other is ownership
   bookkeeping the type may only observe.
2. **Exactly once, at the death check — never at scope exit of a
   non-final owner.** `let b = a;` does not run `drop` at `b`'s
   exit unless `b` is the last owner; the check is the count,
   not the syntax. Overwrites, container deaths, and closure-
   environment deaths all route through the same check and so
   all run the hook.
3. **Order at a scope exit**: the scope's deferred statements
   run LIFO among themselves, then the scope's bindings die LIFO
   (each death check firing its hook); inner scopes unwind
   entirely before outer ones. `defer` registered before a
   binding runs after that binding's death.
4. **Panic paths skip it.** A panic is process-fatal (there is
   no unwinding); drops of live locals do not run — the same law
   `defer` rides. Stack overflow and out-of-memory are panics.
5. **No resurrect — enforced.** Inside a `drop` body the name
   `self` may appear ONLY as the base of a field access or as
   the receiver of a method call; any other occurrence (an
   argument, an assignment right side, a return value, a
   closure capture, a match scrutinee) is a compile error by
   name. The death check cannot re-enter: while the body runs
   the block's `rc` sits at a negative sentinel, so balanced
   transient retains (`self.helper()`) never re-fire the walker,
   and `weak.get()` on any view of the dying block reads `None`
   — **a dying object is dead to weak views for the duration of
   its own drop** (weak aliveness is `rc > 0`). When the body
   returns, the walker restores `rc` to 0 and the field releases
   proceed; a stored alias fabricated against these laws would
   watch a dead block — the refusal closes the door at the
   source. A helper that stores its own receiver (transitive
   escape) is a contract violation the compiler does not detect,
   the same stance §15 takes on `eq`'s equivalence contract.
6. **Targets are user structs, in the home module** — the same
   two pinned rules as the operator traits (§15): death is a
   property of the type, identical in every module. Enum
   targets, builtin targets, and slice targets refuse by name
   (enums are inline values with no death check; builtins and
   slices carry no user hook — a slice's cells die through
   their own types' hooks). **The target may be generic**
   (lawed 2026-11-23; LANDED WHOLE, sessions 203/205, row W.R19 B6;
   `impl[T] Drop for Box[T]`): the impl's own bounds govern
   whether an instantiation satisfies it, and the hook runs per
   instantiation exactly as a concrete target's does.
7. **The shape is sealed**: a member named `drop` with the
   death shape (`mut self`, no further parameters, unit return)
   may be declared in exactly two places — the prelude's own
   `Drop` trait and a `Drop` impl's method. A user trait
   declaring it is a dead door closed at the declaration (the
   §15 operator-shape seal, applied to the hook).
8. **`drop` cannot be called.** The method exists for the death
   check alone; an explicit `x.drop()` (or `self.drop()` inside
   a drop body — double death) is a compile error by name. A
   type that needs an explicit close writes a second,
   ordinary method and calls it from `drop`.
9. **A drop body that panics traps the process** — the remaining
   field releases of that block and the drops of any other live
   values do not run (law 4 applied mid-hook). The walker runs
   no cleanup of its own: panic is fatal.
10. **Death recursion rides the call stack**: a parent's field
    release may run a child's hook, transitively; the depth cap
    is the call-stack cap (the comparison walkers' law). The
    iterative-walker design stays with the ABI wave's
    frame-memory revisit.

Satisfaction is the §4 impl-block law; `Drop` declares no
default body, so the impl must provide `drop`. `Drop` interacts
with no operator: it adds no `==`/`hash`/`Show` behavior, and an
`impl Eq` (say) beside an `impl Drop` is two independent impls.
A `weak[T]` field of a dropping block releases as the default
walker always released it — the hook sees the weak alive (law
5's sentinel governs the dying block itself, not its fields).

## 25. `Default`, `derive`, and marker traits (W.0.2.3e, 0.2.x additive)

Three additive surfaces, one law each:

1. **`Default` — the initial-value trait.** The prelude declares
   `trait Default { fn default() -> Self }` — a SELF-LESS member
   (an associated constructor, not a method: no receiver value
   exists yet). An impl provides it; the call form is the
   associated call `T.default()` (`Vec[i32].default()`), and
   `Self` binds the impl's target per §4. The shape is sealed to
   the prelude's trait and its impls exactly like the operator
   shapes and the death shape (§15, §24-7): `default` with zero
   parameters and a `Self` return may be declared nowhere else.
   Targets follow the operator-traits law (§15): user structs and
   enums, in the home module. `default()` is ordinary code — it
   may allocate, print, or panic; nothing runs it implicitly (a
   `Default` impl seats no walker, hooks no death, and changes no
   zero-initialization law: `make`'s zeroed form still requires a
   zero-safe element).
2. **`derive` — the explicit compiler-generated impl.** The
   contextual declaration `derive Eq, Hash for T;` is legal only at
   declaration position. The derivable set is closed: **Eq, Hash,
   Debug, Default, and Clone**. Every derive materializes a real
   satisfaction for §4 lookup, and a second hand-written or derived
   impl of the same (trait, type) pair anywhere in the program is a
   duplicate-impl error.

   Derived `Eq` and `Hash` expose the §15 defaults to bounds while
   the operators keep their native slotwise lowering. Any slot on
   the corresponding never-list, including one reached through
   nesting, refuses the derive; a hand-written `Eq` still retires
   the default hash. Derived `Debug` mints the format-composition
   body in §16.1. `Ord` and `Show` have no derive; `Drop` and every
   trait outside the closed set also refuse by name.

   **`derive Default`** (lawed 2026-11-23; LANDED WHOLE 2026-11-29,
   session 203, row W.R19 B5) requires a struct target whose every field is
   zero-safe at the declaration, the same condition
   `syntax.md` §6.2 uses for omitted literal fields. The derived
   body is the empty struct literal. A struct with any non-zero-safe
   field, or with a generic field whose zero-safety cannot be proved
   at the declaration, refuses the derive and keeps a hand-written
   `fn T.default()`. An enum has no empty struct literal and must
   likewise hand-write its `Default` impl.

   **`derive Clone`** follows the deep slotwise rule in §26-4.
3. **Marker traits — compile-time only.** A trait may declare no
   members: `trait Sendable { }`. Satisfaction is the ordinary §4
   impl block (`impl Sendable for T { }`, empty), visible to §8
   bounds like any trait. A marker generates NOTHING: no vtable
   entry, no walker, no emission, no method — its only use is the
   bound. A marker impl with methods is an ordinary impl (the
   methods are the target's, per §4's extra-methods law); a
   non-empty trait is not a marker (its members must be provided).
   The prelude declares no markers in 0.2.3 — the thread-affinity
   family rides W.0.2.3h with its `Shared[T]` laws.

## 26. `Clone` — the deep-copy trait (W.0.2.3f, 0.2.x additive)

The prelude declares the copying constructor:

```
trait Clone { fn clone(self) -> Self }
```

§11's law stands — there is no deep-copy OPERATOR; `Clone`
formalizes the hand-written constructor idiom (a fresh `T { … }`
built from the fields) as a satisfiable trait, so generic code
can demand it: `[T: Clone]` is an ordinary §8 bound with static
dispatch, `x.clone()` an ordinary method call. Six laws (5 grew the native
consult, W.0.4.0h row 4):

1. **The shape is sealed**: `clone` with exactly one `self`
   parameter (no `mut` — a copy does not mutate its source) and
   a `Self` return may be declared only in the prelude's trait
   and its impls (§15's seal, §24-7's twin).
2. **Targets are user structs and enums, in the home module**
   — the §15 family law (a copy is a property of the type).
   Builtin targets refuse by name (a `string` or slice copy is
   concatenation-into-a-fresh-buffer, an ordinary library fn's
   business, not a trait seat).
3. **A Clone impl may not target an enum whose any variant
   payload refuses as a field** — the body constructs variants;
   the never-list does not apply (the impl is user-written and
   may compare or copy however it likes), but `weak` and `fn`
   payloads refuse at the layout as always.
4. **`derive Clone` is a deep slotwise copy** (lawed 2026-11-23;
   LANDED WHOLE 2026-11-29, session 203, row W.R19 B5): the derive constructs a
   fresh struct or enum value and initializes every field or
   payload with that slot's `clone()`. Scalars copy natively;
   immutable strings share their buffer through the native string
   `Clone`; nested struct references are cloned rather than merely
   retained. Every slot must satisfy `Clone`, and a generic derived
   impl carries the `Clone` bounds needed to prove that condition.
   A slot without `Clone` refuses the derive; `weak` and `fn`
   payloads refuse at the layout as always. A second hand-written
   or derived `Clone` impl for the same target anywhere in the
   program is a duplicate-impl error. Record update's shallow field
   retain (`syntax.md` §6.2) is a separate operation, not `Clone`.
5. **Builtins satisfy `Clone` natively — the copy classes ride
   the value copy** (W.0.4.0h row 4, §4's twin for the copying
   trait): integers, floats, `bool`, and `string` satisfy the
   bound at every §8 consult, and `x.clone()` on them routes to
   the assignment law itself — scalars ride the value, a string's
   immutable handle retains +1. No impl exists or may exist for
   them (law 2 stands — the builtin TARGET refusal is unchanged);
   the consult is the only seat. The store-side consumer is the
   collections snapshot contract: `Map`/`HashSet` keys snapshot
   at insert and on every key-returning read, so a key mutated
   after insertion can never strand its entry (a registered
   in-window breaking change: record keys derive `Clone` when every
   slot supports it, or hand-write their copy).
6. **`Clone` interacts with no operator and no death path**: no
   `==`, no hash, no walker seat; a `Drop` impl beside a `Clone`
   impl is two independent impls (the copy is born
   zero-fresh like any literal and dies by the same counting).

Generic impls (`impl[T: Clone] Clone for Pair[T]`) ride §4's
generic-impl law unchanged.

## 27. Threads and capability gating (W.0.2.3h, 0.2.x additive)

Sharing is **explicit**, and thread availability is a **build-time
capability, never a runtime probe**. Nine laws:

1. **`Shared[T]` — the atomic-counting wrapper** (a builtin type
   former, `T` a struct type): a value that crosses a thread
   boundary lives in `Shared[T]`; every retain/release the
   counting law (spec §1.4) inserts on it is an **atomic RMW**
   (`Shared.from(v)` wraps, `s.get()` borrows under the shared
   count). Ordinary objects are untouched — single-threaded
   programs pay nothing.
2. **`Atomic[T]` — the atomic slot** (a builtin type former,
   `T` one of the integer or bool types): `Atomic.new(v)`,
   `a.load()`, `a.store(v)`, `a.fetch_add(n)`, `a.fetch_sub(n)`,
   `a.cas(expect, want) -> bool` — each a single atomic lane.
   Nothing else may sit in the slot (no Managed values: the
   counting law owns those, and `Shared` is the shared form).
   **The futex pair (E2, `docs/design/sync.md`)**:
   `a.wait(expect) -> bool` and `a.notify_all()` ride the
   lock-word class alone (`T` exactly `u32` or `i32` — a wait
   compares the whole 4-byte cell; anything else refuses by
   name). `wait` parks while the cell still equals `expect`,
   BOUNDED — the join protocol's own 50ms law (liveness never
   depends on the engine's wake fidelity; a missed notify costs
   one timeout cycle): `false` means the value differed at
   entry, ALONE; a timeout returns as a wake — `true` only means
   the wait ended, so the caller rechecks its condition and
   retries either way (the ABA discipline is the wrapper's
   loop, never the user's memory). `notify_all` wakes every
   waiter on the cell.
   Both refuse outside the threads target with the atomic
   family's own named refusal.
3. **`weak` is thread-affine**: a `weak[T]` view may be used only
   by the thread that created it; passing one across a spawn
   boundary is a compile error (weak death observation stays
   deterministic — spec §8).
4. **`Shared`/`Atomic` are never-listed**: never comparable,
   never hashable, never printable, no impls, never FFI seats
   (§16's family; §1.6's whitelist). `Atomic[T]` is zero-safe
   exactly when `T` is; `Shared[T]` is not zero-safe (a
   reference).
5. **Capability is a root const**: `have_threads: bool` is a
   build parameter (`spec` §6, `--set have_threads=false`);
   dead-branch pruning removes the unavailable path at compile
   time — zero size, zero runtime cost. The seat is **sealed**:
   the target profile seats the default and `--set` is the one
   override face — a user redeclaration of the name never flips
   the gate (the fold resolves the seat on every road; pinned by
   `tests/lang/have_threads_shadow_test.rho`). When a program
   spawns on a host that refuses, the **named panic** `thread:
   spawn refused by host` closes the gap (both halves:
   compile-time pruning for size, the runtime panic for honesty).
6. **The spawn surface is a prelude anchor** (`thread_spawn`),
   like the io syscall anchors — call sites desugar to the
   target's tail; on `wasm32/wasi` (no atomics — the module would
   fail validation) the anchor is inert and spawning is the
   refusal above or a `have_threads=false` compile error.
7. **Target profiles** (plan §4.5/D19): `wasm32/wasi` — no
   atomics; `wasm32/wasi-threads` — shared memory + atomics;
   native — atomics, and on the mac lane the futex pair and the
   pthread spawn/join seats (E2's native cuts 2+4: the §27-2
   wait/notify over the darwin `__ulock` through the rt band,
   and `pthread_create`/`pthread_join` through libSystem — the
   spawn answers the small-i32 SLOT HANDLE, the window band's
   64-slot table parking the full 64-bit pthread_t, the 65th
   spawn the defined panic; the linux roads seat the family
   whole — E2's linux window, cuts 6-9 (2026-11-19): the §27-2
   wait/notify over the real futex(2), the rmw family through
   the LSE forms (arm64) and the LOCK FORMS (amd64 —
   MOV/XCHG/LOCK XADD/LOCK CMPXCHG, the RAX law's stack bench),
   the spawn/join through the raw clone(2) (the inline
   trampoline, THE RAW-ORDER LAW: the x86-64 kernel's child_tid
   rides r10; THE SENTINEL LAW: the parent writes the tid word
   pre-clone; THE CLEARTID-BUCKET LAW: the join's plain
   FUTEX_WAIT shares the kernel's exit-wake bucket), and the
   allocator seat — THE ATOMIC BUMP: the ELF roads' bump cell
   advances by one LOCK XADD/LDADDAL, the CAS-seeded lazy init
   race-safe, the mac lane's spin guarding its lists alone). A module
   using atomics on a non-threads
   target fails validation, so this is known at BUILD time.
   **The threads profile's segment law (E2, the spawn-state
   law)**: a wasi-threads host re-instantiates the module for
   every spawned child over the SHARED imported memory, and
   ACTIVE data segments would re-apply at each instantiation —
   resetting the kernel state words under the parent's live heap
   (the post-spawn allocations then hand out addresses inside
   live blocks). The threads profile therefore serializes every
   data segment PASSIVE with a DataCount section, and `_start`
   applies them once through a `memory.init`/`data.drop`
   prologue — the child's instance never runs `_start`. The
   plain profile's bytes are unchanged (active segments, as
   ever).
8. **Multithreaded programs sit outside the deterministic
   floor**: interleaving is nondeterministic; `// concurrent:
   true` marks such tests (spec §12) — verified by repeat-run
   invariants (run N times, compare final state), excluded from
   the canary and byte comparison. The NATIVE lanes ride the
   same marker law (E2 native cut 5): the capability seats
   answer at the target (the wasm test verb routes the profile;
   the native builds seat the family at their targets
   directly), and the smoke's row is the verification — the
   fixture runs whole on the mac host with its FINAL state
   pinned, in the join-fenced discipline (the rc words stay
   plain until the Shared native seat lands, so a fixture
   never touches one struct concurrently from two threads —
   the contended twins ride that row).
9. **The user-level task surface (W.ulc, 0.4.x)** — a second
   concurrency face beside the OS threads: ONE cooperative
   runner per program. The surface is anchored std names, not
   grammar — no keyword, no new expression form (§9 of
   `syntax.md`'s symbol register owns the names; the never-list
   stays shut, `async`/`await` included): the raw anchor
   `task_spawn(body: ptr[u8]) -> i64` with
   `task_yield`/`task_join`/`task_count`/`task_death`, the
   typed face `Task[T]` (`spawn_t[T](f: fn() -> T) -> Task[T]`,
   `task_join_t[T](t: Task[T]) -> T` — the result rides the
   typed slot lane), `Mailbox[T]` (`Mailbox.new`,
   `mailbox_send`, `mailbox_recv` — send parks the sender on a
   full ring, recv parks the receiver until a value hands
   off), and `sleep_ns(ns: i64)` (the deadline wheel — equal
   deadlines fire in insertion order; the wheel's capacity
   doubles as it fills). The capability is the runner road:
   the surface answers on the native exec roads (mac-arm64,
   linux/amd64, linux/arm64) and refuses on the runner-less
   roads by name at RUNTIME with the plain bodies kept there
   (`panic: task: the mailbox surface needs the runner's
   native roads` — the sleep pair names its own), so the
   refusal is provable byte-for-byte on every road; ulc
   programs refuse the `wasm32/wasi-threads` target outright
   at build — the OS-threads profile has no cooperative
   runner, and the two faces never mix. THE INTERLOCK IS
   BUILD-TIME on the native roads: a task body whose
   reachable call set touches a blocking seat (`Mutex.with`,
   `RwLock.read`/`write`, `Channel.send`/`recv`,
   `Atomic.wait`) refuses at build with the one text (`the
   task body reaches <seat> — a blocking seat would hang the
   single cooperative runner (the capability interlock); the
   yield surfaces are the task's only waits`). The scheduling
   is deterministic: the yield points are the only reordering
   seats (spawn order, then the wheel's deadline/insertion
   order), so ulc fixtures pin byte-stable output across
   runs — `// concurrent: true` still marks them (spec §12),
   as with the OS-threads face.

## 28. `become` and the Iterator protocol (W.0.2.3i, 0.2.x additive)

### 28.1 `become` — the guaranteed tail call

```
become := 'become' expr ';'
```

A **statement** legal only in tail position: the last statement of
a fn's body (or of a block whose value is the fn's value), where a
`return` could stand. Six laws:

1. **The operand is a call** whose result type matches the fn's
   return type exactly (no coercion, no `as`).
2. **Self-recursion reuses the frame**: `become f(...)` where the
   callee is the ENCLOSING fn (through a generic instance: the
   same emitted clone) lowers to the block-parameter loop —
   constant stack, the M5 metric (≥ 10⁶ depth) holds.
3. **Cross-fn `become` refuses at emission in this cut** with a
   named diagnostic — frame reuse across fns rides the wasm
   tail-call proposal (a registered follow-up); the checker still
   accepts the shape so libraries can carry it.
4. **The scope's death path runs first**: `become` is a scope exit
   — the frame's managed locals release (and `defer`s fire) before
   the jump, exactly as a `return` through the same tail.
5. **Not in tail position refuses**: a `become` anywhere else (mid
   block, inside a loop body that continues, an arm that falls
   through) is a compile error naming the position.
6. **`become` interacts with no other surface**: no value (the
   statement is unit), no divergence change (§17 counts it a
   definite exit exactly like `return`).

### 28.2 The Iterator protocol

```
trait Iterator {
  type Item;
  fn next(mut self) -> Option[Item],
}
```

The prelude declares it; an impl targets a user struct in its home
module (the §15 family law) and pins `Item` under §30. `next`
advances the iterator and answers `Some(item)` or `None`
(exhausted). The shape is sealed: `next` with exactly one `mut self`
and an `Option[Item]` return may be declared only here and in its
impls. Five laws:

1. **`for x in it` over an Iterator** lowers to `loop { match
   it.next() { Some(x) => { body }, None => break } }`. The
   iterator is consumed; range, slice, and `Vec` operands keep their
   index-loop lowering.
2. The iterator value is **moved into the loop** (a `mut` binding
   the lowering owns); using it after the `for` is an error.
3. The element type rides the impl's associated `Item` pin (§30).
   `for` binds `x: Item` fresh per iteration as an immutable copy.
   A trait-object operand must pin the seat explicitly, as in
   `dyn Iterator[Item = i32]` (§32).
4. **No default, no derive**: the impl's body is the advancement.
   An `Iterator` impl with no `next` body is incomplete.
5. `next` may not be called after `None` (a capacity the impl may
   assume; the prelude's adapters never do it).

The prelude grows no adapters in this wave — `Map.entries`,
`Vec.iter`, and the combinators are std surface for later waves.

## 29. Field visibility is package-scoped (W.0.3.0a, the 0.3.0 window)

A struct field is **package-private by default**; `pub` on the field
is the opt-out (`syntax.md` §4.2 seats the modifier; enum
struct-form variant payload fields share it). Before this law the
modifier seat did not exist and every field was public — the
encapsulation gap this law closes.

1. **The scope of a private field** is the declaring package's
   directory tree: the declaring module, every module of the same
   package, and every sub-package nested under the declaring
   package's directory (`module-system.md` §4). The predicate is
   one law, the same `path_in_package` the item-privacy law rides:
   the touching module's path lies inside the declaring struct's
   package directory.
2. **Touching has four lanes, all refused identically outside the
   tree**: reading `v.f`, writing `v.f = e`, naming the field in a
   struct literal (`T { f: e }`), and binding it in a struct
   pattern. Tuple projections (`.0`) are not field touches;
   tuple-form variant payloads construct through the variant
   constructor, not the fields. A record-update base (`T { ..old }`)
   copies fields without naming them and is not a field touch;
   every explicitly listed initializer still obeys lane three
   (`syntax.md` §6.2).
3. **`pub` fields** are visible wherever the struct is. A struct
   may mix `pub` and private fields; the zero-safe omitted-field
   law (`syntax.md` §6.2) rides unchanged on whatever fields a
   literal may legally name. Record update copies omitted fields
   from its base rather than zero-initializing them.
4. **The constructor surface is ordinary code**: `Default` impls,
   `new`-family associated functions, getters, and builder methods
   are how a private-field struct meets the world when no existing
   value is available. Record update from an existing value is the
   sole exception: its base copy may carry private fields, but the
   caller still cannot read, write, name, or pattern-bind those
   fields directly.
5. The refusal is a named diagnostic quoting the field, the
   struct, and the declaring package — both compilers
   byte-identically (the differential law).

## 30. Associated types (W.0.4.0 register, docs-first)

A trait may declare **associated type seats** — named type holes
each satisfying impl pins exactly once — so a trait can name a
type that is only knowable from the impl. This is the 0.4.0
register's item 2; the law is settled here before any compiler
work (the register's own discipline).

### 30.1 Declaration

Inside a trait, `type Item;` declares a seat.
   A seat has **no default** and **no bound** in 0.4.0 (both are
   additive windows; the no-defaults law is §28.2's own). A trait
   may declare several seats; seats and methods interleave freely.
   The seat's name shares the trait's member namespace: a seat and
   a method with one name is a declaration collision.

### 30.2 The impl pins

A satisfying impl pins every seat of its
   trait exactly once: `type Item = i32;`. The right side is a
   type expression over names visible at the impl, including the
   impl's own generics — `impl[K, V] MapIter[K, V] for Map[K, V] {
   type Key = K; ... }`. Pinning is checked at the impl: an
   unpinned seat, a doubly-pinned seat, or an unresolved name in a
   pin is a declaration error naming the seat. Pins are ordinary
   impl surface for coherence: one pin per (trait, type, seat),
   the §4 duplicate/ambiguity laws whole.

### 30.3 Projection

Where a generic parameter is bounded by a
   trait with a seat, the projection `T.Item` names the pinned
   type in any type position — parameter and return annotations,
   let annotations, struct fields, enum payloads, constructor
   arguments. Inside a generic body the projection is **symbolic**:
   it renders in diagnostics by its spelling, Eq-compares only to
   itself, and satisfies no operator or format trait (a projection
   is not `Eq` until it is a concrete type — the bound's own law;
   bounded seats are the registered additive window).

### 30.4 Resolution is at instantiation

A projection never reaches
   a checked tree of concrete code: the generic-instance machinery
   (the clone mint, §21's method-parameter wave law) substitutes
   the bounded parameter for the concrete type and the projection
   for the satisfying impl's pin — the clone's body is checked at
   the pinned type, exactly as annotations naming the parameter
   substitute today. The types dump therefore carries no
   projection syntax: pins render substituted, and the byte law
   with boot holds at every seat.

### 30.5 Iterator uses an associated seat

Its final declaration is
   `trait Iterator { type Item; fn next(mut self) -> Option[Item]; }`.
   The `for` lowering types the bound copy from the impl's pin;
   `Iterator[T]` is an arity error rather than an alternate spelling
   (§28.2).

6. **Projections and existentials are distinct.** Associated type
   projections resolve statically at instantiation. `dyn Trait`
   instead uses the explicit existential and associated-type pinning
   rules in §32. Native lowering sees only the concrete pinned types;
   no projection requires a runtime type descriptor.

## 31. `#[repr(C)]` by-value aggregates (W.0.4.0 register, docs-first)

The FFI whitelist (§1.6, D30) passes rho aggregates as REFERENCES
only — the C side holds `rho_obj*` and the payload sits behind the
header. The register's item 3 opens one explicit by-value class:
a struct declaration may pin its payload to the C layout and cross
the boundary as a plain value copy. The law is settled here before
any compiler work (the register's own discipline, §30's twin).

### 31.1 The attribute

`#[repr(C)]` precedes a struct declaration.
   rho has no attribute grammar today; the attribute seat is
   minimal and closed — exactly one attribute name exists in
   0.4.0 (`repr`), its argument is exactly `C`, and it attaches
   to struct declarations alone. Anything else inside `#[...]`
   is a parse refusal naming the attribute surface ("the
   attribute seat carries 'repr(C)' alone in 0.4.0").

### 31.2 The field law

A `#[repr(C)]` struct's fields are the
   scalar whitelist whole — the integer and float widths, `bool`,
   `usize`, payload-free enums (the C-enum shape), and `[N]T`
   rows of exactly those. **Managed fields refuse** — `string`,
   `[]T`, struct references (rho objects are headered), `weak`,
   `Shared`, `Atomic`, `fn`, tuples, v128: a by-value copy has no
   reference to borrow (§1.6's borrow law never reaches a value
   copy; C owns the bytes). The refusal names the field and the
   law ("a repr(C) field is a scalar, a C-shaped enum, or a fixed
   row of those — 'string' is managed, pass a reference or
   (ptr,len)").

3. **The layout.** Fields sit in DECLARATION order at their
   natural C alignment — the layout the target's ABI gives the
   equivalent C struct. There is no `rho_obj` header in the
   value: the copy is the payload bytes alone. The struct's
   REFERENCE form (an ordinary binding of the type) keeps the
   object ABI whole (§1.6) — the attribute pins the BOUNDARY
   shape, not the in-rho representation; `rho_size_of` answers
   the headered size, the boundary copy is the payload stride.

### 31.4 The crossing

A `#[repr(C)]` struct may appear as an
   extern fn's parameter and result type — the C side receives
   and returns the struct by value (the sret lowering rides the
   target ABI: aggregates over the register count pass by hidden
   pointer, both directions, the platform's own rule). The
   signature whitelist (D30) grows exactly this class; variadics
   stay refused; the tuple stays refused (a tuple is rho's
   by-value aggregate — the repr(C) struct is the spelled,
   nameable form; pass a struct reference or scalars otherwise).

### 31.5 The ownership law

The by-value copy is a plain byte copy
   — no retain, no release, no death check. A `#[repr(C)]`
   struct therefore carries no `Drop` impl (the impl refuses at
   the declaration: a value copy would skip the death check by
   construction), no `Clone` requirement (the byte copy IS the
   clone at the boundary; in-rho clone rides the object ABI as
   for any struct), and Eq/Hash/Show ride the ordinary impl laws.
   Zero-UB unchanged: the copy is bytes of whitelisted scalars —
   no trap class exists in it.

6. **The roads.** Both compilers pin the same field order and
   alignment from the same declaration (deterministic
   compilation unchanged); the native roads emit the C struct in
   the emitted header (`--emit-header` grows the typedef beside
   `rho_obj`), and the wasm road lays the value copy the same —
   the byte law (same input, byte-identical output) holds at
   every seat. W.ffi-native (dlopen seats, `extern "C"`, the
   varargs tail — a later row) consumes this table; nothing in
   it waits on `dyn` (the register's item 4 stays after).

## 32. `dyn Trait` — trait objects (W.0.4.0 register, docs-first; D1)

The register's item 4 opens the one existential rho has reserved
since 0.1.0: `dyn Draw` is a REFERENCE TYPE whose value pairs any
concrete object with the vtable of one visible impl — dynamic
dispatch through a compiler-materialized record, no new runtime,
no inspection. This section is the whole law; the surface was
registered at `syntax.md` §9.1 (named type arguments exist ONLY
inside the dyn bracket, this section's own §32.4).

### 32.1 The type and its representation

```
dyn_type := 'dyn' path ['[' namedarg (',' namedarg)* ','? ']']
namedarg := ident '=' type
```

- `dyn Draw` — a seated trait MUST carry a bracket pinning every
  seat (`dyn Iterator[Item = i32]`); a seatless trait takes the bare
  form (`dyn Draw`). A bracket that omits a declared seat is a
  compile error naming the seat; a bracket on a seatless trait names
  the trait in its error; an unknown or duplicate name names that
  argument. Identical text on both compilers.
- A value of `dyn Draw` is a non-null reference to a
  compiler-materialized PAIR object: field 0 the vtable reference,
  field 1 the object reference. The VTABLE is one
  compiler-materialized struct per (trait, concrete type) pair
  with one `fn`-typed field per trait method, in the trait's
  declaration order — each field holds the impl's method as a
  plain fn value (receivers ride the fn's first parameter, the
  object reference itself). Both objects are ordinary RC'd rho
  references: the pair's death releases the object (and the
  object's `Drop` fires exactly as any field release would) — the
  zero-UB law unchanged, addresses never observable.
- **Coercion is annotation-driven**: wherever a dyn type is pinned
  — a `let` annotation, a parameter, a field, a container element
  type, a return type — an expression of any concrete type with a
  visible `impl Draw for T` in scope coerces by materializing the
  pair (one reference, one vtable lookup at the coercion site).
  No coercion happens without the pinned dyn type on the left;
  `let x = square;` keeps `square`'s concrete type.
- **Method calls**: `d.draw(args)` resolves against the TRAIT's
  declaration (visibility, arity, types — checked statically) and
  dispatches through the vtable field (an indirect call). The
  dyn type's own methods are exactly the trait's methods; no
  concrete-type method is reachable through a dyn.
- **`dyn` is a reference type like any struct handle**: it sits in
  bindings, params, fields, slices, `Vec[dyn Draw]`, tuples, enum
  payloads. It is NOT legal: as a generic parameter bound (bounds
  take traits, `T: Draw` stays static), as an impl target, as
  `Self`, or nested inside another dyn bracket's pin annotations
  (pins are concrete annotations). `Option[dyn Draw]`,
  `Vec[dyn Draw]`, tuples, and fields carry it because the pair is
  an ordinary reference; `weak[dyn Draw]` refuses because weak's
  target law requires a concrete struct object.

### 32.2 Object safety (the dyn constraint table)

A trait is dyn-able when every method in its declaration passes
the table — all refusals name the method and the law:

1. **Receiver is `self` or `mut self`** (the object crosses as a
   reference; a by-value receiver cannot sit behind a pair).
2. **No `Self` in the signature** — parameter or return. The dyn
   call site knows the trait, not the concrete type.
3. **No method-level type parameters** (0.2.3a's gparams are
   static-instantiation machinery; a dyn call cannot mint one).
4. **Seats in signatures must be pinned at the TYPE**: a method
   whose signature mentions a seat (`Option[Item]`) is callable
   on a dyn only through a bracket that pins that seat — §32.1's
   bracket law. A seat NOT named by any method still must be
   pinned (the pair's vtable is per (trait, type); the seats are
   part of the trait's identity — one rule, no exceptions).
5. **Operator traits are never dyn-able** (`Eq`, `Ord`, `Hash`,
   `Show`, `Debug`, `Clone`, `Default`, `Drop`): their calls route
   by operator syntax against static types; a dyn lane would
   fork that routing. `dyn Eq` refuses naming the operator-trait
   law.
6. **Underlying object behavior is unchanged.** The excluded
   sealed traits above never become dyn methods. The concrete
   object's `Drop` hook still runs when the pair releases its last
   object reference; no default constructor or clone is implicit.

### 32.3 The never-list additions

`dyn` values are **never comparable, never hashable, never
printable** (`==`, `.hash()`, `{}`/`{:?}` all refuse by name) —
the pair is compiler-materialized, no impl can target it (impls
target user structs and enums only). The underlying object's Eq
or Show is reachable only through the concrete type, never
through the dyn. No runtime inspection exists and none is
registered: **no downcast, no `type_name`, no `is`** — this
project's shape stays (the production plan's own note: the
runtime-inspection half this language never had, still hasn't).

### 32.4 The named-argument seat (§9.1's law, here executed)

`Name = Ty` inside a dyn bracket is the ONLY place a type
argument carries a name. It is not a named-parameter mechanism
for functions, not a struct-literal form, not a generic
application shape — `Iterator[i32]` (positional) and
`Iterator[Item = i32, Other = bool]` outside a dyn bracket remain
what they were (the first the old-form refusal §30 carries, the
second a parse error). The grammar in §32.1 is the whole surface.

### 32.5 The T1 revision (static dispatch's asset, re-scoped)

W.T1 pinned "no non-kernel fn holds a `call_indirect`". `dyn`
opens exactly one more lane, and the revision says it precisely:
**every `call_indirect` in a compiled program is either (a) the
kernel's own dispatch (unchanged) or (b) a dyn method call
through a compiler-materialized vtable field** — no other
indirect call exists, and (b)'s table slot always derives from
the pair's vtable reference, never from user data. The T1
white-box row re-pins with the dyn lane when D1's emit lands (the
row's witness table gains the (b) arm; the kernel arm unchanged).

### 32.6 The roads

Both compilers materialize the same vtable record (field order =
trait declaration order), the same pair layout (vtable field,
object field), and dispatch through the same field —
deterministic compilation unchanged, the byte law holds at every
seat. The native roads dispatch through the same `fn`-value ABI
(the closure calling convention); no runtime seat exists. The
acceptance fixture: a heterogeneous container (`Vec[dyn Draw]`
holding two impls), called in a loop, byte-identical output on
every road; the parity legs byte-compare the new forms' tokens,
AST, and types.
