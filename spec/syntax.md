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
- Comments: `//` runs to end of line. There are no block comments.
  Comments never form tokens; the compiler records them in a
  side-table keyed by line so the formatter can replay them
  verbatim.

## 2. Lexical grammar

### 2.1 Identifiers and keywords

```
ident := [a-zA-Z_][a-zA-Z0-9_]*
```

Reserved words (final for 0.1.0):

```
fn let mut const static extern struct enum trait impl for dyn test
use pub as if else while loop match return defer break continue
new null true false Self
i8 i16 i32 i64 u8 u16 u32 u64 usize f32 f64 bool string
```

`null` is reserved **and removed**: it never parses (pointers are
non-null; absence is `?T`). `Self` is a type expression, legal only
inside trait declarations and impl blocks (`type-system.md` §15).

### 2.2 Integer literals

```
int_lit := dec | hex | bin
dec     := [0-9][0-9_]*
hex     := 0x[0-9a-fA-F_]+
bin     := 0b[01_]+
```

Underscores separate digits and carry no value. The value is a
non-negative mathematical integer; negation is the unary `-`
operator. A literal that does not fit its consumer type is a compile
error; with no consumer an integer defaults to `i32` (and must fit
`i32`).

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

```
type    := builtin | ptr | opt | slice | fn_type | app | dyn | 'Self'
builtin := i8|i16|i32|i64|u8|u16|u32|u64|usize|f32|f64|bool|string
ptr     := '*' type
opt     := '?' type
slice   := '[' ']' type
fn_type := 'fn' '(' [types] ')' ['->' type]
app     := ident ['[' types ']']
dyn     := 'dyn' ident
```

`?T` parses as `Option[T]` — one absence mechanism. `usize` is the
unsigned word type of the target (u32 on wasm32). `Self` parses as a
type only in trait/impl contexts (§4.2); elsewhere it is an unknown
type.

## 4. Declarations

A module is a sequence of declarations; order within a module is
free.

```
decl := fndecl | struct | enum | trait | impl | const | static
      | extern | use | pub_use | test
```

### 4.1 Functions

```
fndecl   := 'fn' name generics? '(' params ')' ['->' type] block
generics := '[' gparam (',' gparam)* ']'
gparam   := ident [':' bound (',' bound)*]
bound    := ident
params   := param (',' param)*
param    := 'mut'? ident ':' type '...'?
```

(No trailing comma in parameter lists; struct fields, enum variants,
and variant payload type lists may carry one.)

**Bounds grammar**: once a `:` introduces a bound list inside the
generics bracket, every comma-separated identifier up to `]` is a
bound of that parameter — a comma never returns to parameter
position. `[A, B: Eq]` = two parameters; `[T: Show, Eq]` = one
parameter with two bounds; `[A: Show, B]` = one parameter with bounds
`Show` and `B` (a checker error when `B` is not a trait).

- The last parameter may be variadic: `rest: T...` — a concrete
  element type, seen as `[]T` in the body. At most one per function,
  must be last; variadic functions are not first-class values.
- A function whose first parameter is `self: *T` (or `self: T`) is a
  **method** of `T` and must be named `fn T.name(...)`. A `fn T.name`
  whose first parameter is not `self` is an **associated function**,
  called `T.name(args)`.
- In impl methods (both homes — impl blocks and dotted names) the
  receiver may be written bare: `self` (read-only) or `mut self`
  (writable); the receiver's type is **the header type exactly as
  written** — `impl Show for Pt` gives `self: Pt` (the value),
  `impl Show for *Pt` gives `self: *Pt`, `fn Pt.to_str(self)` gives
  `self: Pt`. `mut self` is legal only when that type is a handle
  (`*T`, `[]T`, `string`, `dyn`); value receivers are immutable (the
  body rebinds with `let mut self = self;`). The fully-typed form
  stays legal. In a **trait declaration** a bare `self` names the
  satisfying type itself (`Self`), so the operator traits anchor on
  value receivers: `trait Eq { fn eq(self, other: Self) -> bool }`.
  `mut self` is not legal in a trait signature: `Self` is not a
  handle.
- Overloads: several functions may share one name in a module (and
  across modules). Resolution is exact-match-unique
  (`type-system.md` §5).
- `mut` before a parameter name is legal only on handle-typed
  parameters (`*T`, `[]T`, `string`, `dyn`); it grants write access
  to the shared view. Value parameters are immutable; the body
  rebinds with `let mut p = p;`.
- Closures are anonymous function expressions (§6.8).

### 4.2 Structs, enums, traits, impls

```
struct  := 'struct' name generics? '{' fields '}'
fields  := field (',' field)* ','?
field   := ident ':' type
enum    := 'enum' name generics? '{' variants '}'
variant := name | name '(' types ')' | name '{' fields '}'
trait   := 'trait' name '{' sigs '}'
sig     := 'fn' name '(' params ')' ['->' type]
impl    := 'impl' path 'for' type '{' fndecl* '}'
```

- Trait signatures use the method form: `fn to_str(self) -> string`.
  Signatures may name `Self` where a type is expected. The prelude's
  operator traits (`Eq`, `Ord`, `Hash`) are ordinary trait
  declarations of this shape. Trait type parameters are future work;
  `Self` is a trait's only parameter.
- An impl block must provide **every** signature of the trait,
  checked at declaration; a (trait, type) pair is the unit of
  satisfaction and has exactly one impl block per module
  (`type-system.md` §4). Extra methods in the block are ordinary
  methods of the target.
- Impls of user traits may live in any module and may target any
  type, including builtins and pointer types. Impls of the
  **operator traits** may target only structs and enums and must
  live in the target's home module; the operator signature shapes
  are sealed to those impls (`type-system.md` §15). Inside impl
  methods `Self` = the target type.

### 4.3 Constants, statics, externs

```
const  := 'const' name ':' type '=' expr ';'
        | 'const' name '=' expr ';'
static := 'static' 'mut' name ':' type '=' expr ';'
extern := 'extern' name ':' fn_type ';'
```

- `const` is immutable and folded at compile time. The annotation may
  pin any builtin type; without it the type is inferred.
- `static mut` is the only global state: module lifetime, mutable.
  Initializers must be acyclic and comptime-evaluable.
- Root-file consts are build parameters (`spec.md` §6).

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
unqualified, under its own or the `as` name). The brace form is pure
sugar expanding to one plain `use` per item. Resolution order,
package boundary, and collisions: `module-system.md` §2/§4. `pub use`
is legal only in a facade (`lib.rho`) and keeps the re-export
monopoly (four forms exactly).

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
block  := '{' stmt* '}'
stmt   := letstmt | assign | if | while | loop | match | return
        | defer | 'break' [ident] ';' | 'continue' [ident] ';'
        | expr ';'
letstmt := 'let' ['mut'] ident ':' type '=' expr ';'
        | 'let' ['mut'] ident '=' expr ';'
assign := lvalue ('=' | '+=' | '-=' | '*=' | '/=' | '%='
        | '&=' | '|=' | '^=' | '<<=' | '>>=') expr ';'
lvalue := ident | lvalue '.' ident | lvalue '[' expr ']'
while  := [ident ':'] 'while' expr block
loop   := [ident ':'] 'loop' block
```

- `let` requires an initializer; the annotation may be omitted when
  the initializer's type is determined (an annotation is a
  consumer for literals).
- **Inner shadowing is allowed**; two `let`s of one name in the same
  scope are an error. A `let` may not shadow a root build parameter.
- Assignment is a statement, not an expression.
- Labels: plain identifier + `:` on `while`/`loop`; `break L;` /
  `continue L;`. Labels are function-unique, live in their own
  namespace (may share a name with a variable). No goto.
- `defer expr;` or `defer lvalue op= expr;` runs when the enclosing
  scope exits — LIFO across defers, every exit path except panic.
- Compound assignment is defined for every arithmetic/bitwise
  operator (`<<`/`>>` included) on mutable lvalues; both sides same
  type.

## 6. Expressions

### 6.1 Precedence (C-style, 11 levels + postfix)

Highest to lowest; all binary levels left-associative:

| level | operators                       |
| ----- | ------------------------------- |
| 11    | postfix: call, field, index, slice, `?` |
| 10    | unary `-` `!` `*` `~`           |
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

- literals (§2); paths (`a`, `a.b` — module items and enum
  constructors); calls `f(args)` — an argument may be prefixed `mut`
  exactly when the callee's parameter is a `mut` view, and the
  argument's own binding must be `mut`; method calls `x.m(args)`;
  associated calls `T.m(args)`
- field access `p.x`; indexing `s[i]` (index type `usize`)
- slicing `s[a..b]`, either end open (`s[..n]`, `s[n..]`)
- parenthesized `(e)`
- `new T { f: e, … }` with optional explicit generics
  (`new Pair[i32, i64] { … }`); `*new T { … }` copies the value inline
- unary `*p` dereference (yields a copy of the pointee value);
  unary `~` integer bitwise-not
- `make([]T, n)` — builtin zeroed-slice allocation; `make` is syntax,
  not a function
- enum variant constructors by path: `Shape.Circle(r)`,
  `Shape.Rect(w: 7, h: 3)` — tuple or named form
- slice literals `[a, b, c]` (type `[]T`); empty `[]` with a consumer
- `if`/`match` expressions (same-type arms; `if` as an expression
  requires `else`)
- closures (§6.8), `?` (§6.9), `as` casts (§6.7)

### 6.7 `as`

`e as T` — the only conversion (`type-system.md` §3 for the matrix).
Level 9 exactly: `(-x) as T`, but tighter than every binary operator.

### 6.8 Closures and function values

```
closure := 'fn' '(' params ')' ['->' type] block
```

Non-variadic functions and closures are first-class values of `fn`
type. Closures capture locals **by copy**. Capturing a `mut` local of
**value type** is a compile error (two live paths to one mutable
value could diverge after a rebind). Capturing a `mut` **handle**
binding (`*T`, `[]T`, `string`, `dyn`) is legal: the copy is the
shared view; the heap object holds the state.

### 6.9 `?`

`e?` where `e: Option[T]` or `e: Result[T, E]` — propagates absence
out of the enclosing function; the expression's value is `T`. The
enclosing return type must be a compatible `Option`/`Result`
(`type-system.md` §12).

## 7. Patterns

```
pattern   := literal | ident | '_' | variant | struct_pat
variant   := path '(' patterns? ')' | path '{' binders? '}'
binders   := ident (',' ident)* ','?
struct_pat := path '{' ident ':' pattern (',' …)* ','? '}'
literal   := int | float | bool | string (single-line)
arm       := arm_pat ['if' expr] '=>' (expr | block)
arm_pat   := pattern ('|' pattern)*
```

- `ident` binds; the same binder twice in one pattern is an error;
  `_` matches anything.
- Enum variants appear by full path (`Shape.Circle(r)`) or bare by
  the scrutinee's type (`Some(v)` — resolution against the matched
  enum first, no scope fallback). The binder form must match the
  declared payload form: braces bind struct-form payloads by field
  name, parens bind positional payloads, unit payloads take neither;
  mismatches are compile errors.
- Match arms: `arm_pat => expr` or `=> block`; or-pattern alternatives
  bind the identical name set. An optional guard evaluates after the
  pattern matches, in scope of its bindings. Arms of an expression
  match have the same type.
- Exhaustive unless `_` is present: a match on an enum covers every
  variant or carries `_`; guarded arms never close exhaustiveness.

## 8. Formatting (fmt)

`rho fmt` prints the canonical form: 2-space indent, one statement per
line, trailing struct/enum commas, normalized spacing per this
document. `rho fmt` then re-parse is byte-for-byte identity — fmt's
output is a fixed point, and **comments survive verbatim** (never
dropped, never edited, replayed per the side-table law of §1).
