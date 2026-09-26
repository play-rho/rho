# rho type system — the law

The type rules of rho 0.1.0, made concrete. §1–§11 number the core
rules; §12–§15 make the named mechanisms (`?`, operator typing, the
mut view, the operator traits) law of their own.

## 1. Literals adapt to their consumer

An integer or float literal has no type of its own: it takes the type
its context demands. **Consumers**, exhaustively:

- the annotated type of a `let`/`const`/`static`/field/parameter/
  return type the literal flows into directly,
- the element type of a slice literal or `new` constructor field,
- the operand position of a binary operator whose other side has a
  determined type (same type must result),
- a function argument whose parameter type is determined,
- the subject of an `as` cast,
- an arm of a match/if whose other arms determine the type.

With no consumer: integers are `i32`, floats are `f64`, and the value
must fit. `bool` and `string` literals always have their own type.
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

## 3. `as` is the only conversion

One conversion operator, one semantics — constants truncate exactly
like variables.

| from \ to | integers                             | f32/f64                |
| --------- | ------------------------------------ | ---------------------- |
| integers  | wrap/truncate/extend two's complement | exact (round to nearest, narrowing) |
| floats    | truncate toward zero, saturate out of range (NaN → 0) | convert |
| enum      | its tag (declared order, `i32`)       | —                      |

`enum_value as i32` yields the tag. There is no integer → enum
conversion. `bool` and `string` do not participate in `as` in either
direction. Pointer types do not convert via `as`.

## 4. traits: impl blocks and bare methods coexist

A trait is a set of method signatures. Satisfaction is **name +
signature match**: a type satisfies `trait Show { fn to_str(self) -> string }`
when a method `to_str` with a matching signature exists for it
(including the receiver's `mut` form, §14). Impl blocks and bare
methods both provide methods; multiple impl blocks may target the
same trait; methods and impls may be defined in any module. Coherence
is enforced at call sites (§5, §6), not by ownership.

## 5. Function overloading — exact match unique

Several functions may share a name. A call resolves by **exact
match**: parameter types + count + receiver equal to the argument
types. Exactly one match resolves; zero or more than one → compile
error naming the candidates (module + name + signature each).
Literal arguments use the consumer rule against each candidate: if
two distinct signatures both exact-match after literal adaptation,
it is ambiguous. Trait satisfaction uses the same rule. Receiver
`mut`-ness is not a resolution axis: two candidates differing only in
`mut self` are an ambiguity.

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
satisfy the trait (name + signature, §4). Bounds stack
(`[T: Show, Eq]`); a struct's bounds are checked at each
instantiation site. Calls through a bound dispatch statically to the
satisfying method for that instantiation (bounds are not `dyn`).

## 9. Pointers non-null; `?T` is Option sugar

`*T` is a non-null pointer; there is no `null` value. Absence is
expressed once: `?T` parses as `Option[T]`. `weak.get()` returns
`?*T` — dead-or-alive. There are **no smart casts**: an `if` that
checked an Option does not refine the branch's types; unwrap via
`match` or methods (`Option.get_or`, `Result.unwrap_or`, … per the
prelude). `Option[T]` and `Result[T, E]` are ordinary generic enums
of the prelude; user code matches on them; `?` (§12) is the
propagation sugar.

`dyn Trait` is the existential: a value of some type satisfying the
trait plus its vtable. Coercion `*T → dyn Trait` happens at
expected-type sites (annotation, argument, field initializer,
return) when `T` satisfies the trait. Method calls through `dyn`
dispatch virtually. `dyn` values are not comparable (§10) and not
printable.

## 10. The `==` comparability law

`==`/`!=` require both sides the same type, and that type comparable:

| type            | compares by                     |
| --------------- | ------------------------------- |
| bool, integers, floats | value (`NaN != NaN`)      |
| string          | content (bytes)                 |
| `*T`            | identity (same object)          |
| enums           | tag, then payload element-wise (the Eq default) |
| structs         | element-wise (the Eq default)   |
| `Option[T]`     | constructor, then payload       |

On user structs and enums the element-wise default holds until an
`impl Eq for T` exists — then the trait's `eq` **replaces** the
default entirely (§15). Cyclic data (through user `eq` impls as much
as the defaults) recurses and ends in a **stack-overflow panic** —
documented, not detected.

Never comparable — **locked, no impl can unlock them**: `fn` types,
`dyn`, slices `[]T`, `Result[T, E]`.

## 11. Everything is a value type

No moves, no borrows, no address-of (`&x` does not exist; `new` is
the only heap operator). Assignment and argument passing copy the
value; copies of managed values (pointers, strings, slices, dyn)
retain per the memory law (`spec.md` §1). Structs and enums are
values (inline storage); `*T` boxes them.

## 12. `?` on Result/Option

`e?` requires `e: Option[T]` (propagates `None`) or `e: Result[T, E]`
(propagates `Err(e)`); the expression yields `T`. The enclosing
function must return `Option[U]` (any `U`) or `Result[U, F]` with
`F` exactly the propagated error type. Mixing — `?` on `Result`
inside a function returning `Option`, or the converse — is a compile
error in both directions.

## 13. Operator typing

Binary arithmetic/bitwise/shift/comparison operators require both
sides the **same** type; the result is that type (comparisons yield
`bool`). No mixed-width arithmetic: widen explicitly with `as`.
`&&`/`||` take and return `bool`. Unary `-` takes the operand's type
(integer or float); `!` is bool-not; `~` is integer bitwise-not —
one operator, one meaning, no conversions.

Comparisons on user types resolve through the operator traits (§15):
`==`/`!=` through `Eq` (slotwise default, impl overrides);
`<`/`<=`/`>`/`>=` through `Ord` (explicit impl only). Integer
semantics (wrap, `MIN / -1 = MIN`, `/0 %0` panic, shifts mask by the
left width) and float semantics (IEEE-754, `/0.0` = inf) are
`spec.md` §4.

## 14. The mut view

Assignment through a handle binding — field stores, slice-element
stores, `mut`-receiver method calls — requires the binding to be
`mut`; a call-site argument marker pairs with a `mut` parameter in
both directions. `mut` is permission, never representation: copying,
retain/release, and layout are unchanged. The view is shallow: a
handle copied out of a non-`mut` binding is governed by its own
binding's `mut`. Value parameters carry no `mut`; the body rebinds
with `let mut p = p;` to mutate its copy.

## 15. The operator traits — Eq, Ord, Hash

Three prelude traits anchor the comparison and hash laws:

```
trait Eq   { fn eq(self, other: Self) -> bool }
trait Ord  { fn lt(self, other: Self) -> bool }
trait Hash { fn hash(self) -> u64 }
```

**Self** is reserved: inside a trait declaration it names the type
satisfying the trait; inside an impl block (and its methods) the
impl's target type. It is a type expression valid nowhere else.

**Resolution.** Builtins never consult the traits — bool, integers,
floats, `string`, and `*T` compare by direct emission. On user
structs and enums:

- `==`/`!=` resolve to the slotwise element-wise default until an
  `impl Eq for T` exists; the impl's `eq` then replaces the default
  entirely (never merges).
- `<`/`<=`/`>`/`>=` exist on a user type **only** through
  `impl Ord for T` — no lexicographic auto-derive. `a < b` calls
  `lt`; the others derive: `a <= b` is `!(b < a)`, `a > b` is
  `b < a`, `a >= b` is `!(a < b)`.
- The default `hash` and an explicit `impl Hash for T` follow the
  same replace-don't-merge law. The default folds the same values the
  `==` law compares: 64-bit FNV-1a (offset basis `0xcbf29ce484222325`,
  prime `0x100000001b3`) over the slots in declaration order —
  string = content bytes; `*T` = the 32-bit address little-endian;
  integers/floats = little-endian bit patterns (`f32` 4 bytes,
  `f64` 8); bool = one byte; enums = tag (`i32` little-endian) then
  payload slots; `Option[T]` = constructor then payload. The byte law
  is pinned because hash values are behavior, and behavior must be
  identical across compilers.

**The never-list is locked**: `fn` types, `dyn`, slices `[]T`,
`Result[T, E]` are never comparable and never hashable, and no impl
can unlock them. The `==` operator never applies to `dyn` — though a
`dyn Eq` value dispatches `.eq(...)` virtually like any trait method;
there is no separate dyn mechanism for operators.

**Coherence and bounds** are the existing laws unchanged: impls in
any module, exact-match-unique satisfaction, `[T: Eq]`/`[T: Ord]`/
`[T: Hash]` as ordinary §8 bounds with static dispatch. The traits
live in the prelude and are addressed by identity; a user trait named
`Eq` in another module does not hijack the operators.
