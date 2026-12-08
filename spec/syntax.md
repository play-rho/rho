# rho syntax — the law

This document is the complete syntactic law of rho 0.1.0. Together
with `type-system.md`, `module-system.md`, and `spec.md` it defines
the whole language surface. Where wording and intent disagree, the
more restrictive reading wins; implementation gaps are bugs, not
license.

## 1. Source files

- A source file is UTF-8 text. The compiler accepts any mix of `\n`
  and `\r\n` line endings and normalizes to `\n` internally. A file
  ends with an optional final newline.
- One file is one module (`module-system.md`). The file stem is the
  module name; `main.rho` is a program's entry file.
- Comments: `//` runs to end of line. **Block comments (0.2.x
  additive, W.R8)**: `/* ... */`, **nested** (`/* a /* b */ c */`
  is one comment), multi-line, terminated or the file refuses with
  `unterminated block comment`. Both forms attach to the comment
  side table — never tokens — and fmt replays them verbatim. `/`
  followed by `*` is impossible as a token sequence today, so the
  addition is A1-clean.
  Comments never form tokens; the compiler records them in a
  side-table keyed by line so the formatter can replay them
  verbatim.

## 2. Lexical grammar

### 2.1 Identifiers and keywords

```
ident := [a-zA-Z_][a-zA-Z0-9_]*
```

Reserved words:

```
fn let mut const static extern struct enum trait impl for dyn test
use pub as type where if else while loop match return defer become
break continue panic make null true false Self weak ptr
i8 i16 i32 i64 u8 u16 u32 u64 usize f32 f64 bool string v128
```

(The list was final for 0.1.0; the 0.2.x–0.4.0 windows added
`type` (§30's seats), `become` (the guaranteed tail call),
`v128` (§19.1), `where` (A1 below), and `ptr` (W.R19 B2) — each
at its own breaking or additive window, each still closed: no identifier
may spell any of them.)

- `null` is reserved **and removed**: it never parses (references
  are non-null; absence is `T?`, §3).
- `dyn` introduces the existential type form (`dyn Trait`,
  `dyn Trait[Item = i32]`; `type-system.md` §32). It is a reserved
  word and never names an identifier.
- `weak` introduces the weak-view type form (§3) and `ptr` the
  raw-address form (§3). Both are **keyword type forms**, not
  applications of generic types.
- `panic(e)` is the divergence expression (§6.6,
  `type-system.md` §17): not a function — none may be named
  `panic`.
- `make` introduces the slice-allocation forms (§6.2); it is
  syntax, not a function — none may be named `make`.
- `Self` is a type expression, legal only inside trait declarations
  and impl blocks (`type-system.md` §15).
- Identifiers beginning with `__` are reserved to the prelude: user
  code never defines or calls them (`spec.md` §1.2).

### 2.2 Integer literals

```
int_lit := dec suffix? | hex suffix? | bin suffix?
dec     := [0-9][0-9_]*
hex     := 0x[0-9a-fA-F_]+
bin     := 0b[01_]+
suffix  := 'i8' | 'i16' | 'i32' | 'i64'
         | 'u8' | 'u16' | 'u32' | 'u64' | 'usize'
```

Underscores separate digits and carry no value. The value is a
non-negative mathematical integer; negation is the unary `-`
operator. A literal that does not fit its consumer type is a compile
error; with no consumer an integer defaults to `i32` (and must fit
`i32`).

A **suffix pins the literal's type** (N1.0 slice 11c). Without one
the §2.2 default above still holds in full. With one, nine laws:

1. **The suffix IS the type.** A suffixed literal carries it and the
   consumer rule does NOT apply to it: `fn f(x: i32)` called as
   `f(0usize)` is a refusal, not an adaptation, and the site's own
   message names what it wanted and what it got.
2. **Fit is in the suffix's type.** `300u8` is `integer literal 300
   does not fit 'u8'` — the §2.2 message, reused verbatim; a negated
   literal keeps its `-N` spelling. Nothing wraps silently.
3. **An unsigned literal cannot be negated.** `-1usize` refuses BY
   NAME: an unsigned type has no value to name, and the wrap would
   put a huge count exactly where the author wrote "minus one". The
   rule also covers a negated literal that reaches an unsigned type
   by adaptation, including either bound of a range. At the checked
   conversion seats in `type-system.md` §20 there is no such
   adaptation: `xs[-1]` has the signed `i32` index `-1`, and the
   checked conversion panics at runtime. An explicitly unsigned
   spelling such as `-1usize` still refuses at compile time.
   **Binary `-` on unsigned
   operands is NOT this rule** — `a - b` keeps `spec.md` §4's wrap;
   only the unary form and the adaptive one refuse. The annotated
   let (`let x: u8 = -1`) is the operator form and wraps by §4,
   pinned by `params/neg_unsigned_test`.
4. **A suffixed literal is a TYPED expression**, so §5's "literal
   arguments use the consumer rule against each candidate" does not
   apply to it: `g(0usize)` resolves to the `usize` candidate
   uniquely where `g(0)` would be ambiguous. This is the property the
   suffix buys.
5. **Widths still never mix** (§1/§13): `0usize + 1i32` refuses,
   while `0usize + 1` adapts the bare `1` to `usize`. Integer
   arithmetic is untouched (`spec.md` §4).
6. **The suffix is part of the printed form** (formatting §2.1): both
   printers emit it and `0usize` round-trips through `fmt`.
7. **The dumps carry it.** `--dump-tokens` prints the digits and the
   suffix as one token; the AST and type dumps carry the pinned type,
   so `astparity`/`typarity` see the type the literal now has.
8. **An unknown suffix refuses BY NAME** — `0foo` is `unknown integer
   suffix 'foo'`, not the suffix-free grammar's `malformed number
   literal`. No program that compiles today can hold `0foo`, so this
   changes no meaning.
9. **No reservation.** The nine suffix words are already builtin type
   names, so the suffix costs no keyword and no usable identifier.
   Plan §0.1's A1 holds on its own terms: the token sequence was
   impossible before this row.

### 2.3 Float literals

```
float_lit := digits '.' digits [exponent] | digits exponent
exponent  := [eE] [+-]? digits
digits    := [0-9][0-9_]*
```

With no consumer a float defaults to `f64` and must be finite in
`f64`. A float literal that rounds to ±inf, or to zero from a
nonzero literal, is out of range for its consumer: a compile error,
never a silent `inf`. `1.` and `.5` are not float literals.

### 2.4 Boolean literals

`true` and `false`, of type `bool`.

### 2.5 String literals

**Single-line** `"…"` with exactly this escape set:

| escape  | value                              |
| ------- | ---------------------------------- |
| `\n`    | 0x0A                               |
| `\r`    | 0x0D                               |
| `\t`    | 0x09                               |
| `\\`    | 0x5C                               |
| `\0`    | 0x00                               |
| `\"`    | 0x22                               |
| `\xHH`  | one byte, HH hex                   |
| `\u{…}` | UTF-8 encoding of one code point   |

Any other escape is a compile error. A raw newline inside a
single-line string is a compile error. Strings are immutable UTF-8
byte slices.

**Triple-quoted** `"""…"""` are fully verbatim: every byte between
the opening `"""` and the first subsequent `"""` is the value exactly
as written — no escape decoding, no indentation stripping, the
newline right after the opening `"""` included, content may run up to
the closing `"""` mid-line. `\""` and `""` inside are literal text.
An unterminated triple-quoted string is a compile error.

## 3. Types

The grammar below carries the postfix `?` suffixes as law;
**landed 2026-11-27 (W.R19 B2)** — the retired prefix spelling
`?T` refuses by name (the refusal names the postfix form), `ptr`
became a reserved word (the identifier; the `ptr[T]` constructor
keeps its grammar), and the live `ptr` identifiers in the tree
migrated in the same landing.

```
type        := primary_type '?'*           (postfix; binds tightest)
primary_type := builtin | slice | array | fn_type | app | weak | ptr
              | tuple | dyn_type | unit | 'Self' | '(' type ')'
builtin     := i8|i16|i32|i64|u8|u16|u32|u64|usize|f32|f64
             | bool|string|v128
unit        := '(' ')'
slice       := '[' ']' type
array       := '[' type ';' int ']'
fn_type     := 'fn' '(' [types [',' '...']] ')' ['->' type]
app         := path ['[' types ']']
path        := ident ('.' ident)*
weak        := 'weak' '[' type ']'
ptr         := 'ptr' '[' type ']'
tuple       := '(' type ',' type (',' type)* ','? ')' | '(' type ',' ')'
dyn_type    := 'dyn' path ['[' namedarg (',' namedarg)* ','? ']']
namedarg    := ident '=' type
types       := type (',' type)* ','?
```

- Struct types are **non-null references** to reference-counted
  objects (`spec.md` §1); enum types and the built-in scalars are
  inline values. Struct references have no dereference operator —
  field access, method calls, and stores go through the reference
  directly. The unsafe `ptr[T]` address below is not a general
  reference or smart pointer.
- `T?` is the postfix absence form and parses as `Option[T]` — one
  absence mechanism, two spellings (`Option[T]` is the long form;
  the printer emits the authored one — the minted type carries the
  sugar seat, and the annotation chase unwraps it, so the checker's
  and emitter's world never sees it). **Landed 2026-11-27 (W.R19
  B2)**: the operator is **postfix** and binds tightest:
  `[]T?` is a slice of optional elements,
  `([]T)?` is an optional slice, `T??` is `Option[Option[T]]`.
  Repeated suffixes are legal and each wraps the preceding type:
  `T???` is `((T?)?)?`, hence `Option[Option[Option[T]]]`. The
  retired prefix `?T` refuses by name; the grouping `'(' type ')'`
  primary lands with B2 (it is parse/format only — the chase
  unwraps it — and exists so `([]T)?` can spell an optional
  slice).
- **Keyword type forms are not applications.** `weak[T]` and
  `ptr[T]` are builtin constructors introduced by reserved words:
  `weak` is the non-owning, count-aware view (`type-system.md`
  §9), `ptr` the raw linear-memory address of the C lane
  (`type-system.md` §19). Neither form is a general smart pointer
  or a generic application. `ptr[T]` has no safe dereference;
  typed loads, stores, and address arithmetic stay inside the
  intrinsic window.
- **`...` is a variadic marker, not a type.** In a function type it
  is legal only after the last named parameter of an `extern "C"`
  declaration (`spec.md` §1.6), which must have at least one named
  parameter. Every other function-type position refuses it. The
  `rest: T...` form on an ordinary function declaration is the
  separate slice-variadic parameter rule in §4.1.
- `usize` is the unsigned word type of the target (u32 on wasm32).
- `weak[T]` is the non-owning view over a struct reference; `T` must
  be a struct type (`type-system.md` §9).
- **Tuple types** `(A, B)` (W.0.2.3b, 0.2.x additive) are inline
  positional aggregates — two or more types separated by commas, or
  exactly one type followed by a trailing comma for the 1-tuple
  `(T,)`. `()` IS the unit type's notation in type position (B3,
  0.4.0 — main's `Result[(), E]` protocol names it, module-system
  §5). `(T)` without a comma is a parenthesized type and means
  exactly `T`; it also groups a composite type before postfix `?`,
  as in `([]T)?`. `type-system.md` §§17/22 carry the laws.
- **Array types** `[T; N]` (W.0.2.3c, 0.2.x additive) are
  fixed-arity inline aggregates — the element type, a semicolon,
  and a comptime integer literal arity. `[` therefore opens THREE
  forms: `[]T` the slice type (empty bracket), `[T; N]` the
  array type (a type then a semicolon), and the bracket
  expression `[e, …]`/`[v; N]` (§6) — the empty-bracket and
  semicolon shapes disambiguate the type forms; the expression
  forms disambiguate by the same two shapes plus the comma law
  (§6). `type-system.md` §23 carries the laws.
- `Self` parses as a type only in trait/impl contexts (§4.2);
  elsewhere it is an unknown type.

## 4. Declarations

A module is a sequence of declarations; order within a module is
free.

```
decl := fndecl | struct | enum | trait | impl | const | static
      | extern | use | pub_use | test | alias | derive
```

### 4.1 Functions

```
fndecl   := 'fn' name generics? '(' params ')' ['->' type] wherecl? block
wherecl  := 'where' witem (',' witem)*
witem    := ident ':' bound (',' bound)*
generics := '[' gparam (',' gparam)* ']'
gparam   := ident [':' bound (',' bound)*]
bound    := path ['[' types ']']
params   := param (',' param)*
param    := 'mut'? ident ':' type '...'?
```

(No trailing comma in parameter lists; struct fields, enum variants,
variant payload type lists, and trait member lists may carry one.)

**Bounds grammar** (A1, 0.4.0 — the never-return comma law
retired): inside the generics bracket, a `:` opens a bound list
that the **trait table splits** at the declaration's
registration — the bound list runs while its names resolve to
traits in scope at the declaring module; from the first name
that is not a trait, that name and every name after it are
generic parameters of the declaration, appended in source
order. `[A, B: Eq]` = two parameters; `[T: Show, Eq]` = one
parameter with two bounds; `[K: Eq, Hash, V]` = `K` with bounds
`Eq` and `Hash`, then a second parameter `V`; `[A: Show, B]` =
`A` bounded by `Show` and `B` a second parameter — the 0.1.0
reading (one parameter, bounds `Show` and `B`, a checker error
when `B` is not a trait) is retired by this window. A
misspelled bound name therefore lands as a fresh parameter and
surfaces where the declaration is used (the call site's
inference cannot bind it), not as a not-a-trait error — the
price of the comma's return. The split consults the same
resolution as every other name (the declaring module's scope
and its imports); both compilers split identically, and the
parity legs pin it.

**The `where` clause** (A1): `fn f[T, U](x: T) -> U where T:
Eq, Hash, U: Show { .. }` — the bounds ride beside the
signature instead of inside the bracket. Inside the list, a
comma followed by `ident ':'` begins the next item; a comma
followed by a bare identifier continues the current item's
bound list (deterministic in one lookahead — every item carries
its own `:`). The clause is **sugar into the bracket's own
seats**: at the declaration's check each item's bounds append
to the named parameter's bound list, after the split above has
run, and the item's name must be a parameter of the same
declaration — a where clause naming anything else refuses at
check, both compilers, one text. fmt prints the clause back
(the authored form is preserved; the fixpoint law is untouched),
and the AST dump carries it as its own seat. The clause seats
on `fndecl` alone this window — a where on a struct, enum,
trait, or impl head is a parse refusal.

**The Map reorder rides this grammar** (W.0.4.0b, the
register's decision, lawed here): the never-return comma was
why std's Map declared value-first (`Map[V, K: Eq, Hash]` —
the bounded key had to come last, phase-s §1.2's own record).
A1's grammar lifts the constraint, and the 0.4.0 migration (C1)
moves Map to key-first — `Map[K, V]` with `K: Eq, Hash`, the
spelling `type-system.md` §30's own examples have carried since
§30 landed. The whole tree migrates in one commit; the old shape
refuses by name; there is no compat alias and no deprecation
window — 0.4.0 is the window.

- The last parameter may be variadic: `rest: T...` — a concrete
  element type, seen as `[]T` in the body. At most one per function,
  must be last; variadic functions are not first-class values.
- A function whose first parameter is `self` (typed or bare) is a
  **method** of that parameter's type and must be named
  `fn Owner.name(...)`. A `fn T.name` whose first parameter is not
  `self` is an **associated function**, called `T.name(args)`.
- A method may declare type parameters of its own —
  `fn Owner.name[E](self, e: E)`: they ride beside the owner's
  grafted ones (owner's first, own appended; no shadowing), bind
  from the arguments at the call site, and never enter the bare
  receiver's shape (`type-system.md` §21, W.0.2.3a).
- Receivers: the receiver's type is the annotated type, or for the
  bare forms the owner type itself — `self` (read-only view) or
  `mut self` (writable). For **struct** owners the receiver is a
  reference: bare `self` reads through it, `mut self` also stores
  through it. For **enum** and builtin owners the receiver is the
  value; `mut self` is refused (not a handle — the body rebinds with
  `let mut self = self;`). The fully-typed form stays legal. In a
  **trait declaration** a bare `self` names the satisfying type
  (`Self`); `mut self` in a signature is legal and every satisfying
  impl must match it — only handle-kinded targets (struct types)
  can.
- Overloads: several functions may share one name in a module (and
  across modules). Resolution is exact-match-unique
  (`type-system.md` §5).
- `mut` before a parameter name is legal only on handle-typed
  parameters (struct references, `[]T`, `string`); it grants write
  access to the shared view. Value parameters are immutable; the
  body rebinds with `let mut p = p;`.
- Closures are anonymous function expressions (§6.4).

### 4.2 Structs, enums, traits, impls

```
struct  := 'struct' name generics? '{' fields '}'
fields  := field (',' field)* ','?
field   := 'pub'? ident ':' type
enum    := 'enum' name generics? '{' variants '}'
variant := name | name '(' types ')' | name '{' fields '}'
trait         := 'trait' name generics? supers? '{' trait_entries '}'
supers        := ':' path (',' path)*
trait_entries := trait_entry* [sig [',']]
trait_entry   := assoc_decl | sig ',' | fndecl
assoc_decl    := 'type' ident ';'
sig           := 'fn' name '(' params ')' ['->' type]
impl          := 'impl' generics? trait_ref 'for' impltype '{' impl_item* '}'
impl_item     := fndecl | assoc_pin
assoc_pin     := 'type' ident '=' type ';'
trait_ref     := path ['[' types ']']
impltype      := ident ['[' ident (',' ident)* ']']
derive        := 'derive' ident (',' ident)* 'for' impltype ';'
```

- A field may carry `pub`; a bare field is **package-private**
  (`type-system.md` §29 names the law and its four refusal lanes).
  The modifier seats on struct fields and struct-form variant
  payload fields alike (the `variant` rule shares `fields`).
- Trait signatures use the method form: `fn to_str(self) -> string`.
  Signatures may name `Self` where a type is expected. A member
  with a body (`fndecl`) is a **default**: impls may omit it
  (`type-system.md` §4). The prelude's
  operator traits (`Eq`, `Ord`, `Hash`) and `Show` are ordinary
  trait declarations of this shape and declare no defaults.
  **A trait takes type parameters** (`trait Conv[T]`, `trait
  From[T]`); `Self` names the satisfying type beside them. A
  **parameterized supertrait** (`trait Ord[T]: Eq[T]`) refuses by
  name — that seat stays future work.
- **Supertraits** (A1, 0.4.0): `trait Ord: Eq { .. }` — the
  declared supers sit between the (optional) generics and the
  body. Each super must resolve to a **nullary** trait (a
  supertrait carrying type parameters refuses by name — the
  parameterized-supertrait seat is future work), and the
  supertrait set must be acyclic — a cycle refuses at the
  trait's declaration, both compilers, one text. The
  satisfaction law is `type-system.md` §4's own.
- An impl block must provide **every** signature of the trait that
  lacks a default body, checked at declaration. A fully substituted
  (trait, type) pair is the unit of satisfaction and has exactly one
  impl block in the whole program (`type-system.md` §4). Extra
  methods in the block are ordinary methods of the target.
- **Generic impls**: the target may be a generic type — the impl
  carries the parameters as its own generics prefix and repeats
  them on the target, bounds included: `impl[T: Eq, Hash] Eq for
  Vec[T]`. Arity must match exactly, and the bracket contents bind
  fresh type variables — concrete type arguments in an impl target
  are not 0.1.0. Per-instantiation bound verification:
  `type-system.md` §4.
- Impls of user traits may target structs, enums, and builtins,
  subject to the orphan and whole-program coherence laws in
  `module-system.md` §8. Impls of the **operator traits** have the
  stricter struct/enum target and home-module rules; their signature
  shapes are sealed to those impls (`type-system.md` §15). Impls of
  `Show` may target user structs and enums outside the home module
  when the orphan law admits them (`type-system.md` §16). Inside
  impl methods `Self` = the target type.

### 4.3 Constants, statics, externs

```
const  := 'const' name ':' type '=' expr ';'
        | 'const' name '=' expr ';'
static := 'static' 'mut' name ':' type '=' expr ';'
extern := 'extern' name ':' fn_type ';'
        | 'extern' STRING STRING ':' fn_type ';'   // W.R10
alias  := 'pub'? 'type' ident '=' type ';'        (A6, 0.4.0)
```

- `const` is immutable and folded at compile time. The annotation may
  pin any builtin type; without it the type is inferred.
- `static mut` is the only global state: module lifetime, mutable.
  Initializers must be acyclic and comptime-evaluable.
- Root-file consts are build parameters (`spec.md` §6).
- **The two-segment extern (0.2.x additive, W.R10)**: `extern
  "mod" "name" : fn-type;` declares a REAL host import — the
  module imports `name` from `mod` and calls it as a plain fn
  (arguments and result are SCALARS; the annotation must be a fn
  type). The grammar is target-neutral: on wasm `mod` is the
  import module name; a native backend reads it as a library
  hint. D2b (0.4.0) reserves one first-segment value: `"C"` is
  the NATIVE C-ABI selector (spec.md §1.6's C lane — the wasm
  road refuses it by name, and the C lane's seats are the scalar
  class alone). The one-segment form keeps the inert 0.2.0 shape (it
  parses, type-checks as a value, and emits nothing). A missing
  import at instantiation is the host's refusal. The build flags
  `--export f` (export a named fn), `--no-entry` (no `_start`),
  `--initial-memory P` (pages floor), and `--import-memory`
  (the one memory rides the import section under
  `--import-module M`, default `"env"` — wasm-only, and
  `rho run`'s interpreter stands in as the host) are additive
  CLI surface.
- **The module-level type alias (A6, 0.4.0)**: `type Coord =
  Pt;` — non-generic (a generic alias is §9.2's own reservation;
  arguments on a use refuse by name). The alias registers as a
  type name and DISSOLVES at check: every type position (fields,
  params, results, bounds, targs) expands to the right side IN
  PLACE — the right side was validated at its own declaration
  (unknown names, arity), so the copy carries the home's
  resolution and a consumer's shadowing name never splits it
  (the paystamp law's own class). A bound or trait path chases
  the chain to its leaf. The chain must terminate — a cycle
  refuses at the declaration, one text on both compilers. The
  alias emits nothing; fmt prints the authored form back.
- **The FFI whitelist (0.2.3g, spec.md §1.6)**: an extern fn
  type's parameters accept scalars, payload-free enums (the
  C-enum shape), `ptr[T]`, `string`, `[]T`, and struct
  references (a reference IS the pointer; `string`/`[]T` pass
  the block pointer — one seat, with length/capacity readable
  through the published header offsets). **Refused with a named
  diagnostic**: variadics (D2-LNX cut 5, 0.4.0: the fn-type
  grammar now parses a trailing `...`, and it refuses by name
  at check EVERYWHERE except the extern `"C"` annotation's last
  parameter — the C variadic tail, spec.md §1.6's own law),
  tuple parameters or results (rho's by-value aggregate shape —
  pass a struct reference or separate scalars), any multi-lane
  seat — a payload enum's tag+row or a wide row (until an sret
  lowering exists) — and `fn`/`weak`/`Shared`/`Atomic` parameter
  or result types (never in the whitelist; a closure's captures,
  a weak view, and the shared/atomic cells are rho-internal
  shapes).

### 4.4 use and pub use

```
use     := 'use' segs ['as' ident] ';'
        | 'use' segs '.' '{' items '}' ';'
items   := item (',' item)* ','?
item    := ident ['as' ident]
pub_use := 'pub' 'use' useform ';'
useform := segs | segs '.' ident | segs '.' ident 'as' ident
        | segs '.' '*'
segs    := ident ('.' ident)*
```

A plain `use` binds one name: module (if the final segment resolves
to a file/directory — access stays qualified) or public item (used
unqualified, under its own or the `as` name). **`as` renames either
kind**, so `use std.collections as c;` gives `c.Vec` — the alias is
the short form of a qualified path. The brace form is pure sugar
expanding to one plain `use` per item and **may follow any prefix**:
`use a.{x}`, `use a.b.{x}` and `use a.b.c.{x}` are one form; a brace
item that resolves to a module binds the module, exactly as the
plain form would. **A plain `use` never carries a star**: `use a.*;`
refuses at resolution, because the star is a `pub use` form.
Resolution order, package boundary, and collisions:
`module-system.md` §2/§4. `pub use` is legal only in a facade
(`lib.rho`) and keeps the re-export monopoly (four forms exactly).

### 4.5 Test blocks

```
test := 'test' string block
```

A top-level `test "name" { … }` declares one test: a synthesized void
fn in its own module, white-box (sees the module's private items),
judged by panic versus clean return. Test blocks are checked in every
mode and emitted only under `rho test`. The full protocol (file
tests, golden headers, the runner's law) is `spec.md` §12.

## 5. Statements

```
block  := '{' stmt* [expr] '}'
stmt   := letstmt | letelse | assign | if | iflet | while | whilelet
        | loop | for | match | ret | become
        | defer | 'break' [label] [expr] ';'
        | 'continue' [label] ';'
        | expr ';'
label  := '\'' ident                   (the sigil distinguishes a
                                          label from a value)
letstmt := 'let' ['mut'] ident ':' type '=' expr ';'
        | 'let' ['mut'] ident '=' expr ';'
        | 'let' tuple_pat [':' type] '=' expr ';'   (W.0.2.3b)
tuple_pat := '(' pat_elem (',' pat_elem)* ','? ')'
pat_elem  := ['mut'] (ident | '_' | tuple_pat)
// A2 (0.4.0): the refutable-consumption trio — one cut, three
// heads; refutable patterns are legal in these heads and nowhere
// else in statement position
letelse  := 'let' pat '=' expr 'else' block ';'
iflet    := 'if' 'let' pat '=' expr block ('else' (iflet | if | block))?
whilelet := 'while' 'let' pat '=' expr block
assign := lvalue ('=' | '+=' | '-=' | '*=' | '/=' | '%='
        | '&=' | '|=' | '^=' | '<<=' | '>>=') expr ';'
lvalue := ident | lvalue '.' ident | lvalue '[' expr ']'
if     := 'if' expr block ('else' (if | block))?
ret    := 'return' [expr] ';'
defer  := 'defer' expr ';'
while  := [label ':'] 'while' expr block
loop   := [label ':'] 'loop' block
for    := [label ':'] 'for' forhead 'in' (range | expr) block
range  := expr ('..' | '..=') expr          (A5: ..= is the closed
                                          form — the guard <=)
forhead := ident | pat                    (A3: the plain var, or any
                                          irrefutable pattern —
                                          tuples, struct patterns in
                                          the colon form)
become := 'become' expr ';'
```

- **Labels carry a sigil** (`'outer: while …`). The label token is
  an apostrophe followed immediately by an identifier, with no
  closing apostrophe; it is not a character literal or a lifetime.
  Thus `break x;` carries a value, `break 'outer;` targets a label,
  and `break 'outer x;` does both. Labels are function-unique, live
  in their own namespace (a variable may reuse the identifier), and
  are visible only inside their loop body. There is no `goto`.
- **`loop` is an expression**; its type is the type of its `break`
  values and every `break` that targets it must agree. A `break`
  without a value carries unit. `while` and `for` have type `()`: a
  `break <expr>` targeting them refuses by name, and a `break 'l`
  targeting a value-carrying `loop` must carry a value. `continue`
  takes a label and nothing else.
- **`become` (W.0.2.3i, 0.2.x additive)**: the guaranteed tail
  call — a statement legal only where a `return` could stand
  (type-system §28-1's position law); `become f(args);` reuses
  the frame on self-recursion, refuses at emission cross-fn in
  this cut (the tail-call proposal follow-up).
- **For-head patterns (A3, 0.4.0)**: `for (k, v) in pairs { .. }`
  and `for Pt { x: px, y: py } in pts { .. }` — the head takes any
  IRREFUTABLE pattern (binders, `_`, tuples, struct patterns in
  the colon form; the bare-brace shorthand is the variant pattern
  and refuses, one text on both compilers, at parse). The pattern
  binds through the existing loop-var seat: the desugar binds a
  synthetic (`__for<off>_pat`, span-derived, identical on both
  compilers) and expands the pattern into per-binder field-read
  lets — tuples through the positional projections, struct fields
  through their names; plain lets and field reads only, zero new
  pattern machinery downstream. The plain-ident head is unchanged
  (R6's own pins).
- **The refutable-consumption trio (A2, 0.4.0)**:
  `if let PAT = e { a } else { b }` lowers for checking and emission
  to `match e { PAT => a, _ => b }` (an absent else is an empty
  block; an else-if chain nests through the same recursion);
  `while let PAT = e { a }` lowers to
  `loop { match e { PAT => a, _ => break } }` — the body's
  `continue` reaches the synthesized loop, the miss arm exits it;
  `let PAT = e else { b };` splices the following statements (and
  the block's tail) into the matched arm, with the else block as the
  refuted arm, so bindings live exactly where the continuation does.
  The AST retains the authored surface seat for the printer
  (`formatting.md` §8); lowering never decides the printed spelling.
  THE ELSE-DIVERGENCE LAW: the else arm of a let-else must diverge —
  `return`, `panic`, `break`, or `continue` (`type-system.md` §17's
  definite-exit law). The final semicolon is required and the
  printer emits it. An else-if after a let-else's `else` refuses.
  Refutable patterns are legal in these three heads and nowhere else
  in statement position — a pattern-headed `let` without an else
  keeps the irrefutable-tuple law and its refusals.

- **Every block has a value**: the optional final expression,
  written without a semicolon, is the block's value; a block with
  no final expression has the **unit** value. The semicolon is the
  discard — `expr ;` is a statement whose value is thrown away.
  With one token of lookahead the parser always knows which it is
  reading: `;` continues the statement list, `}` ends the block
  and makes the expression its tail. Statements carry no value of
  their own: `let`, assignments, `defer`, `return`,
  `break`/`continue`. The typing law — unit's rules, divergence,
  the definite-exit law — is `type-system.md` §17.

- `let` requires an initializer; the annotation may be omitted when
  the initializer's type is determined (an annotation is a
  consumer for literals).
- **Tuple destructuring `let` (W.0.2.3b, 0.2.x additive)**: the
  binding head may be a tuple pattern — `let (a, b) = t;`, `let
  (mut a, _) = t;`, nested `let ((a, b), c) = t;`, with an optional
  annotation `let (a, b): (i32, i64) = t;`. The pattern must be
  **irrefutable** (§7's law: every element sub-pattern a binder,
  `_`, or a nested irrefutable tuple pattern). `mut` is legal on
  the pattern's binders (`let (mut a, b)`) — the whole-head `let
  mut (a, b)` does not parse; match-arm patterns never carry
  `mut`. Every binder is a fresh binding in the enclosing scope
  (shadowing and name-uniqueness per the ordinary `let` laws);
  the same binder twice in one pattern is an error.
- **Inner shadowing is allowed**; two `let`s of one name in the same
  scope are an error. A `let` may not shadow a root build parameter.
- Assignment is a statement, not an expression.
- **`for` takes an integer range, a slice, a `Vec`, or an
  `Iterator`.** `for v in a..b` and `for v in a..=b` evaluate both
  bounds exactly once. Bounds have one integer type; a bare literal
  adopts the other bound's type, and two bare literals default to
  `usize` (`type-system.md` §20). The half-open form stops at
  `lo >= hi`; the closed form also includes `hi`. Slice and `Vec`
  operands snapshot their length once and lower to the ordinary
  index loop. An `Iterator` operand is moved into the loop and
  lowered through `next()` (`type-system.md` §28.2); this includes a
  `dyn Iterator[Item = T]` with its associated type pinned. The loop
  variable is an immutable per-iteration copy. `in` is contextual to
  the for-head, and `..`/`..=` in expression position remain limited
  to ranges in for-heads and slice bounds. Any other operand type is
  a compile-time refusal.
- `defer expr;` or `defer lvalue op= expr;` runs when the enclosing
  scope exits — LIFO across defers, every exit path except panic.
  The exit order holds across a tail-position `return f(…)` too:
  when the returning frame still has a live defer, the call runs on
  its own frame and the defer unwinds **after** it returns — the
  frame is never reused for the call (so a defer-bearing tail
  recursion may reach the stack-overflow panic rather than loop).
- Compound assignment is defined for every arithmetic/bitwise
  operator (`<<`/`>>` included) on mutable lvalues; both sides same
  type.

## 6. Expressions

### 6.1 Precedence (C-style, 11 levels + postfix)

Highest to lowest; all binary levels left-associative:

| level | operators                       |
| ----- | ------------------------------- |
| 11    | postfix: call, field, index, slice, `?` |
| 10    | unary `-` `!` `~`               |
| 9     | `as`                            |
| 8     | `*` `/` `%`                     |
| 7     | `+` `-`                         |
| 6     | `<<` `>>`                       |
| 5     | `<` `<=` `>` `>=`               |
| 4     | `==` `!=`                       |
| 3     | `&`                             |
| 2     | `^`                             |
| 1     | `\|`                            |
| 0     | `&&` then `\|\|` (&& tighter)   |

`&&`/`||` short-circuit. Conditions of `if`/`while` are `bool`; there
is no truthiness.

### 6.2 Primary expressions

```
struct_lit   := app '{' [struct_items] '}'
struct_items := struct_item (',' struct_item)* ','?
struct_item  := '..' expr | ident [':' expr]
```

- literals (§2); paths (`a`, `a.b` — module items and enum
  constructors); calls `f(args)` — an argument may be prefixed `mut`
  exactly when the callee's parameter is a `mut` view, and the
  argument's own binding must be `mut`; method calls `x.m(args)`;
  associated calls `T.m(args)`
- field access `p.x` (loads through the reference); indexing `s[i]`
  (any integer index, checked and converted to `usize` under
  `type-system.md` §20); **tuple projection `t.0`** (W.0.2.3b) — a
  non-negative integer literal after the dot names an element by
  position; the receiver must be a tuple and the index smaller
  than its arity (`type-system.md` §22). An integer after the dot
  parses only as a tuple projection — field and method names stay
  identifiers, so `x.0` on a non-tuple is a compile error, never
  a field lookup. **Chained projections parenthesize** (`(t.0).1`):
  unparenthesized `t.0.1` never parses — the lexer reads `0.1` as
  one float literal (§2.3), a law older than tuples; fmt prints
  the parenthesized form
- slicing `s[a..b]` or `s[a..=b]`, with the lower or upper end open
  in the half-open form (`s[..n]`, `s[n..]`); bounds follow the
  checked integer conversion in `type-system.md` §20
- parenthesized `(e)`; **tuple literals** `(e1, e2, …)` and the
  1-tuple `(e,)` (W.0.2.3b): two or more comma-separated
  expressions, or exactly one expression followed by a trailing
  comma. `()` is the unit value's one literal (B3, 0.4.0 — the
  argument of a unit-payload constructor, `Result.Ok(())`; it
  cannot be bound, §17) and `(e)` without a comma is the
  ordinary parenthesized expression
- **struct literals** `Pt { x: 1, y: 2 }`, with optional explicit
  generics (`Pair[i32, i64] { … }`) and field shorthand (`Pt { x }`
  when a local `x` supplies `x: x`). The literal's type is the
  struct type — a fresh reference to a new object. Fields of
  non-zero-safe type (struct, string, slice, fn — and enums whose
  first variant is not zero-safe) must be present. Zero-safe fields
  (scalars, bool, zero-safe enums, `T?`, and `weak[T]`) may be
  omitted and read zero; an omitted weak field is `weak.none`
  (`spec.md` §1.3).
- **Record update**: one `..old` item may appear first in a struct
  literal, as in `S { ..old, x: 1 }`; `S { ..old }` is a full copy.
  The base is evaluated exactly once and must have exactly the
  literal's struct type after aliases dissolve (§4.3). Every field
  not explicitly listed is read from the base and copied into the
  NEW object: managed fields are retained, scalar fields copied.
  Explicit initializers then replace the corresponding copied
  fields, releasing each replaced managed value under the ordinary
  ownership law. This is a shallow field copy, not `Clone`. The base copy
  does not name fields and therefore does not bypass field privacy;
  every explicitly listed field still obeys the ordinary visibility
  rule (`type-system.md` §29). There is no update between different
  generic instantiations.
- In the condition of `if`/`while` and the scrutinee of `match`, a
  struct literal must be parenthesized — the literal's braces are
  otherwise indistinguishable from the following block's
  (`if c == Pt { x: 1 } { … }` does not parse; write
  `if c == (Pt { x: 1 }) { … }`)
- `make([]T, n)` and `make([]T, n, fill)` — builtin slice allocation:
  zeroed (legal only for zero-safe element types) or filled with
  `fill` (any element type, shared — one retain per slot); `make`
  is syntax, not a function — the word is reserved (§2.1), none
  may be named `make` (`spec.md` §1.3). **W.R19 C1 (landed
  2026-11-28)** extends the count to any integer and applies the
  checked `usize` conversion in `type-system.md` §20. A negative or
  target-unrepresentable count panics `index out of range` at
  runtime, whichever spelling computed it. Zero is legal in both
  states.
- enum variant constructors: by path (`Shape.Circle(r)`,
  `Shape.Rect(w: 7, h: 3)` — tuple or named form) or bare by the
  consumer type (`Ok(1)`, `Some(v)`, `None`; `type-system.md`
  §18). A bare name that is not a variant of the consumer's enum
  falls back to ordinary name/function resolution; with no
  determining consumer a bare constructor is an error.
- slice literals `[a, b, c]` (type `[]T`); empty `[]` with a consumer
- **array literals** (W.0.2.3c): the LIST form `[a, b, c]` under an
  array-typed consumer — the same comma law as the slice literal,
  typed by context (everywhere else it stays a slice literal); the
  REPEAT form `[v; N]` — one expression, a semicolon, a comptime
  integer literal arity, filling every position with `v`. The
  semicolon shape cannot be a slice literal, so the repeat form
  needs no consumer to disambiguate. `[v; 0]` never parses as an
  array (arity ≥ 1). An integer-literal array index takes the
  comptime fast path, with out-of-bounds reported as a compile
  error. A computed index is also legal: it uses the bounded
  frame-view lowering and obeys the receiver/index purity rules in
  `type-system.md` §23; `.as_slice()` is not required for indexing
- `weak.from(p)` — the weak view of a reference (`type-system.md` §9)
- **Arm statements (0.2.x additive, W.R7)**: an arm body may be
  `return`, `defer`, `break`, or `continue` — written WITHOUT the
  trailing `;`: the arm's comma is the one terminator (`0 =>
  return e,`). `return`/`defer` arms diverge like a tail `return`;
  `break`/`continue` arms carry no value (they neither constrain
  nor anchor the arms' unified type). The checker wraps the
  statement into a one-statement block, so emission and the
  definite-exit laws see only the block form. `let` and
  assignments are not arm bodies — use a block.
- `if`/`match` expressions (same-type arms — branch and arm values
  are block values, §5; `if` as an expression requires `else`);
  `loop` expressions, whose value comes from `break` (§5)
- unary `-`, `!`, `~`
- closures (§6.4), `?` (§6.5), `as` casts (§6.3), `panic(e)` (§6.6)

### 6.3 `as`

`e as T` — the general explicit conversion (`type-system.md` §3 for
  the matrix). The checked integer-to-`usize` conversions at the
  positions in `type-system.md` §20 are the only implicit exception.
Level 9 exactly: `(-x) as T`, but tighter than every binary operator.

### 6.4 Closures and function values

```
closure := 'fn' '(' params ')' ['->' type] block
         | '|' params? '|' expr                      (A7, 0.4.0)
```

Non-variadic functions and closures are first-class values of `fn`
type. A closure without `-> T` returns unit; a value-carrying
closure declares its return type — the annotation is its tail
expression's consumer. Closures capture locals **by copy**.
Capturing is a retain: a closure value is a managed value
(`spec.md` §1.1) — its capture environment holds the captured
values and releases them at its death, so a captured binding
stays alive as long as any copy of the closure lives.

**The short closure (A7, 0.4.0)**: `|x, y| e` and `|| e` — one
expression body, no annotations. The desugar is the closure
expression verbatim with BARE parameters; the checker adopts the
CONSUMER's fn type — the parameters and the return, installed in
place so emit and every later reader see the adopted signature.
Without a matching annotated want at the consumer the form
refuses by name (both compilers, one text); a zero-argument
short carries its own marker (a long `fn() { e }` is the
unit-returning shape and never adopts). fmt prints the short
form back; §6.4's capture laws ride unchanged.

A closure may capture any binding: value locals by copy (a `mut`
value capture is refused, below), and managed locals — struct
references, `[]T`, `string`, `weak[T]`, and fn values
(`spec.md` §1.1) — as shared views, each retained into the
environment and released by its drop walker. `weak[T]` and fn
values are managed but not handles: a `mut` binding of either
captures legally (the copy is the shared view), and neither ever
appears as a `mut` parameter or receiver — there is nothing to
store through a weak view or an fn value (the two axes:
`spec.md` §1.1).

Capturing a `mut` local
of **value type** (scalars, enums) is a compile error (two live
paths to one mutable value could diverge after a rebind). Capturing
a `mut` **handle** binding (struct references, `[]T`, `string`) is
legal: the copy is the shared view; the object holds the state.

**The rebind law (F3a, 0.4.0)**: an ASSIGNMENT to a captured
binding inside the closure body is a compile error, both
compilers one text — the write lands on the closure's copy and
its visibility is a lie (`s = s + x` compiles nowhere). The
captured handle IS the shared view: stores THROUGH it
(`v.push(..)`, `v.set(..)`) land on the one object and stay
visible — through-handle mutation is the visible path, a rebind
never is. Return a value, or route the accumulator through a
handle.

### 6.5 `?`

`e?` where `e: Option[T]` or `e: Result[T, E]` — propagates absence
out of the enclosing function; the expression's value is `T`. The
enclosing return type must be a compatible `Option`/`Result`
(`type-system.md` §12).

### 6.6 `panic` — the divergence expression

`panic(e)` — `e` a `string`. It is an expression, never a call:
no function named `panic` exists or may be defined (the word is
reserved, §2.1). It may appear wherever an expression is expected
and never yields a value: it prints `panic: ` + `e` to stderr and
exits 101 (`spec.md` §2). In arm and tail position it does not
constrain the unified type — the divergence law is
`type-system.md` §17.

## 7. Patterns

```
pattern   := literal | ident | '_' | variant | struct_pat | tuple_pat
variant   := path '(' patterns? ')' | path '{' binders? '}'
binders   := ident (',' ident)* ','?
struct_pat := path '{' ident ':' pattern (',' …)* ','? '}'
tuple_pat := '(' pattern ',' pattern (',' pattern)* ','? ')'
          | '(' pattern ',' ')'
literal   := int | float | bool | string (single-line)
match     := 'match' expr '{' arm (',' arm)* ','? '}'
arm       := arm_pat ['if' expr] '=>' (expr | block | arm_stmt)
arm_stmt  := 'return' [expr] | 'defer' expr
          | 'break' [label] [expr] | 'continue' [label]
arm_pat   := pattern ('|' pattern)*
```

- `ident` binds; the same binder twice in one pattern is an error;
  `_` matches anything.
- **Tuple patterns** (W.0.2.3b) are parenthesized positional
  sub-pattern lists — two or more, or one with a trailing comma
  (`(a, _)`, `((x, y), 0)`). A tuple pattern matches a tuple
  scrutinee of the same arity, elementwise. It is **irrefutable**
  when every element sub-pattern is irrefutable (a binder, `_`, or
  a nested irrefutable tuple/struct pattern); a literal or variant
  element makes the arm refutable. Tuple patterns nest inside
  variant payloads (`Some((k, v))`) and struct-pattern fields. A
  bare `(` never starts anything else in pattern position.
- Enum variants appear by full path (`Shape.Circle(r)`) or bare by
  the scrutinee's type. A bare identifier whose name is a variant of
  the scrutinee's enum is that variant, in every payload form —
  `Some(v)` (tuple), `Shape.Rect { w, h }` (named), `None` / `Red`
  (unit) — and the matched enum wins over any like-named binding:
  under an enum scrutinee a variant name is never a binder (no
  scope fallback). A bare identifier naming a payload-carrying
  variant without its payload is an error (bind it, `Some(v)`). A
  bare identifier that is not a variant of the scrutinee's enum
  binds; when the scrutinee is not an enum — or is a type variable
  — every bare identifier binds. The binder form must match the
  declared payload form: braces bind struct-form payloads by field
  name, parens bind positional payloads, unit payloads take neither;
  mismatches are compile errors.
- Struct patterns `Pt { x: pat, … }` match the referenced object's
  fields. A struct pattern is **irrefutable** when every field
  sub-pattern is irrefutable (a binder, `_`, or a nested
  irrefutable struct pattern); any other field sub-pattern (a
  literal, a variant) makes the arm refutable. Refutable arms
  never open coverage and never close exhaustiveness — a match on
  a struct scrutinee is exhaustive only through `_` or an
  irrefutable struct-pattern arm.
- Match arms: `arm_pat => expr` or `=> block`; or-pattern alternatives
  bind the identical name set. An optional guard evaluates after the
  pattern matches, in scope of its bindings. An arm's value is the
  expression's value, or its block's value (§5) — every arm form is
  legal in every position; a consumed `match` unifies its arms to
  one type with diverging arms exempt (`type-system.md` §17).
- Exhaustiveness is judged by the scrutinee's kind: an **enum**
  scrutinee (bool included — its two variants) is covered when
  every variant is matched or `_` is present; a **struct**
  scrutinee is covered by `_` or one irrefutable struct-pattern
  arm; a **tuple** scrutinee (W.0.2.3b) is covered by `_` or one
  irrefutable tuple-pattern arm; every other scrutinee (integers,
  floats, strings) requires `_` — no set of literal arms is
  exhaustive. Guarded arms never close exhaustiveness.

## 8. Formatting (fmt)

`rho fmt` prints the canonical form of a program: 2-space indent,
one statement per line, trailing commas, a block's tail expression
on its own line without a semicolon, normalized spacing per this
document. `rho fmt` then re-parse is byte-for-byte identity — fmt's
output is a fixed point, and **comments survive verbatim** (never
dropped, never edited, replayed per the side-table law of §1).

That document — the layout law, the literal rewrites, and the
output shape of each form — is `formatting.md`. This section fixes
only the grammar the printer prints.

## 9. The symbol-space register (W.0.4.0d, 0.4.0)

The grammar's anti-relapse anchor: one register, four states, and
the law that a change growing the grammar without touching this
table is a defect (the docs-consistency gate leg refuses it).
Registered with the 0.4.0 window (2026-11-10); the states:

- **owned** — the grammar above has it, frozen as landed (fmt's
  fixpoint and the parity legs pin its spelling).
- **registered** — a W.0.4 row lands it in this window; the row
  owns the law text.
- **reserved-0.5** — named now, additive when it comes; the
  reservation fixes the SHAPE so a later window never re-opens
  syntax to add it.
- **never** — the door stays shut; no window re-litigates it.

### 9.1 Registered this window (the Wave A–D rows own the landings)

- **owned (A1, landed)** — a `where` clause, per-parameter bound
  lists, and supertraits (`fn f[T, U](..) where T: Eq, Hash`;
  `trait Ord: Eq`); §4.1's bounds grammar and §4.2's trait rule
  carry the law, `type-system.md` §4 the satisfaction seats
- **owned (A2, landed)** — `if let` / `while let` / `let .. else`
  (checking/emission lower to match and loop+match while the AST
  retains the authored form for `fmt`; refutable patterns are legal
  in these heads and only there in statement position; §5's trio
  bullet carries the law)
- **owned (A5, landed)** — the closed range `a..=b` (expression
  and pattern in one cut: the for-head guard `<=`, the checked
  exclusive-bound calculation for slicing, and the match-arm
  literal-range lowering to a fresh binder plus the guard
  `lo <= v && v <= hi`; `a..b` stays half-open forever. The AST
  retains the closed form and never exposes the synthetic binder to
  `fmt`; the widen law rides — no literal adoption at the pattern's
  comparisons)
- **owned (A4, landed)** — struct-literal init shorthand
  (`Pt { x, y }` initializes from same-named locals; the desugar
  rides the value seat and fmt prints the shorthand exactly when
  the spellings match — W.0.2.4b's preservation inverts; §6.2's
  field-initializer grammar line carries it)
- **owned (A3, landed)** — for-head patterns (`for (k, v) in ..` —
  any irrefutable pattern where the single ident stands today;
  §5's for-head bullet carries the law)
- **owned (A6, landed)** — `type Alias = T;` (non-generic; the
  generic alias is 9.2's reservation; §4.3's alias bullet carries
  the law)
- **owned (A7, landed)** — short closures `|x| e` (one form, now
  or never — a later arrival would split the ecosystem's style;
  §6.4's short-closure paragraph carries the law)
- **owned (A8, landed)** — `trait Debug` and the `{:?}` directive
  (Show keeps `{}`; Option and Result print in the Debug lane
  alone; `type-system.md` §16.1 carries the law)
- **owned (B1, landed)** — `trait From[T]` and `trait Error:
  Debug`, with the `?` ring (`?` matches the channel exactly,
  else converts through one visible From impl, never twice)
- **owned (D1, landed)** — `dyn Trait` and the named-argument
  seat (`dyn Draw`, `dyn Iterator[Item = i32]`; named type
  arguments exist ONLY inside the dyn bracket)
- **owned (D2, landed)** — `#[repr(C)]` and
  `#[repr(transparent)]` (§31's execution; the attribute set is
  closed at these two)
- **owned (B2, landed)** — postfix `T?`, including repeated application and
  parenthesized composite types; `ptr` joins the reserved-word list
  as a keyword type form (lawed 2026-11-23; LANDED 2026-11-27,
  session 199 — the grammar byte-for-byte, the retired prefix
  refuses by name)
- **owned (B3, landed)** — apostrophe labels, value-carrying `break`, and
  `loop` as an expression (lawed 2026-11-23; LANDED WHOLE
  2026-11-29, session 203 — the unsigiled forms refuse by name)
- **owned (B4, landed)** — record update `S { ..old, x: 1 }` (lawed
  2026-11-23; LANDED 2026-11-28, session 200 — parse/check/
  emit-lower/fmt, both compilers)
- **owned (B5, landed)** — `derive Default` and `derive Clone` join the
  closed derive set (lawed 2026-11-23; LANDED WHOLE
  2026-11-29, session 203 — struct targets, the widened zero-safe law one text
  both roads)
- **owned (W.ulc, landed)** — the `std.task` surface: `task_spawn`/
  `task_yield`/`task_join`/`task_count`/`task_death`, the typed
  `Task[T]` face (`spawn_t`, `task_join_t`), `Mailbox[T]`
  (`Mailbox.new`, `mailbox_send`, `mailbox_recv`), and `sleep_ns` —
  anchored std names with NO grammar growth (no keyword, no new
  expression form; the never-list stays shut, `async`/`await`
  included). The capability law, the runner roads, the
  `wasm32/wasi-threads` refusal, and the blocking-seat interlock
  live in `type-system.md` §27-9

### 9.2 Reserved for 0.5 (additive; the shape is fixed now)

- first-class range values (`let r = 0..5`; today a range lives
  only in `for` heads and slice bounds)
- generic type aliases (`type Pair[T] = ..` — rides A6's head)
- `@` pattern bindings
- `repr(packed)`
- the associated-type default and the associated-const seats
  (§30's own named windows)
- generic-parameter defaults

### 9.3 Never

Operator overloading beyond the Eq/Ord/Hash/Show/Debug family
(`type-system.md` §15's family, Debug the one addition this
window); Index and
Deref traits; new operators (`??`, `?.`, `|>`); declarative
macros and the `foo!()` form; string-interpolation literals; raw
strings; named call arguments (the variant constructor's `w: 7`
is the one form, §6.2); UFCS for free functions; destructuring
assignment (patterns bind in `let` and `for` heads alone);
inline modules; visibility finer than pub/private plus the
package-private field (`type-system.md` §29); `_` type holes;
`impl Trait`
positions; trailing-closure and dot-shorthand call forms;
call-site spread; `const fn`; `asm!`; the `async`/`await`
keywords (ulc's 0.5 profile names its own shape, never these
words); `try` blocks; a `char` type and `'a'` literals; lifetime
annotations (the apostrophe label in §5 is neither a character
literal nor a lifetime, and the reference model has none, `spec.md`
§1); octal
`0o` and byte-string `b""` literals; `#[derive]` (the derive
STATEMENT, `type-system.md` §25, is the one form); a formatted
`panic` (the divergence expression takes one string, §6.6 —
compose with `format`); a blocking sync seat inside a task body
(`Mutex.with`, `RwLock.read`/`write`, `Channel.send`/`recv`,
`Atomic.wait`) — the build-time refusal is the interlock
(`type-system.md` §27-9), never a runtime deadlock.

### 9.4 Frozen

The 0.1.0 grammar whole — §§2–7 of this document — plus every
additive form the 0.2.x and 0.3.0 waves landed (`for`, block
comments, arm statements, `?`, the two-segment extern, `unsafe`,
tuples, arrays, `become`, the field's `pub`): their spellings are
byte-pinned by the fmt fixpoint and the dump-parity legs, and
§10's compatibility promises own them. A frozen form is not
re-opened by a later window — it is kept whole or carried by an
explicit breaking register.
