# rho — usability overhaul TODO

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the 0.1.0 freeze (item 17). This file is the plan; none of
it is implemented yet.

Working rules for every item:

- One item per commit, `pnpm build && pnpm test` green, `master` merged first.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index (item 0) turns red when a change skips the docs.
- Each item below is written as **Why** (the observation that makes it a
  problem), **Change** (the rule to implement) and **Acceptance** (the test
  that proves it). Items marked *independent* can land in any order.

## Decisions already taken

| Question | Decision | Rejected, and why |
| --- | --- | --- |
| Path separator | one `.` everywhere: modules, enum variants, type statics (item 1) | the double colon — an extra keystroke, visual noise, and special cases against the single `:` of annotations, struct literals, loop labels and format specs |
| Import syntax | aliases only: `import "std/json" as j;` (item 4) | selective imports (`import { parse } from …`) — method-call sugar already drops most prefixes, and cross-module name ambiguity is not worth the complexity |
| `pub` semantics | keep both roles; fix only the misleading diagnostic (item 5) | a separate `export` keyword — tree-shaking is reachability from `pub fn` roots and does not depend on the keyword; manifest-declared exports — more ceremony for the same law |
| Integers | implicit lossless widening plus a type-definition audit (item 6); `u32` and the narrow types after (item 7) | staying strict — std carries 765 `as` casts for it; literal-only polymorphism — variables are where the casts live |
| Default float text | Rust-Debug-like: `2.0`, `3.5`, `1e21`, `1e-7`, `-0.0` (item 2) | `2` — erases the int/float distinction on the page; `.0` only — keeps 21-digit spellings of `1e21` |
| Builtin primitives | resolvable only inside `std`; the user surface is camelCase methods and statics (item 3) | renaming them camelCase and keeping them visible — two spellings for every operation; hiding them in docs only — the code still shows three generations |
| Map/Set keys | automatic structural keys (item 8) | explicit `Hash`/`Eq` traits — there is no derive mechanism yet, so every key type would need hand-written impls |
| `Array.new(n)` | keep `new(n)` as the capacity form; `new(n, v)` fills (item 25) | `withCapacity(n)` — `new()` and `new(10)` side by side is a normal overload shape (`Bytes.new(10)` reads naturally) |
| Recursion limit | a stack-byte budget (item 10) | lowering the call-count limit — frame size, not call count, is what overflows the engine |
| Reference cycles | tooling first: leak report and a cycle lint; a collector only as an opt-in build flag (item 12) | a mandatory collector — violates pay-for-what-you-use |
| Derive | compiler-synthesized impls, as `Show` already is: structural `Eq`/`Hash`, `ToJson`/`FromJson` (items 8, 32, 37); `#[derive]` only when an attribute system lands, as a way to pin an impl | an attribute and derive system now — parser, expansion and LSP interplay for one use case |
| Debugging | rho-native: shadow-stack backtraces, instrumented builds, a DAP adapter that works in every engine including the playground (item 42) | DWARF and source maps first — Chrome and Node only |
| Bilingual scope | the README only (item 16) | maintaining the Chinese changelog and spec twins |
| REPL | not planned: the playground's edit-run loop covers learning, and the debugger's evaluate (item 42) covers inspecting state with context | a line REPL — multiline definitions, typed top-level bindings and a recompile per line for little gain |
| Migration tool | backlog after 0.1.0 | — |
| npm publication | the owner's call; this file says nothing about it | — |

## 0. Syntax index test and generated Status — do first

**Why.** README's Status section calls itself "the complete, tested list of
what works" and mentions `if let`, `while let`, `value struct`, `Slice`,
`mut self`, `Show` and `unwrapOr` zero times; README line 790 says type
arguments are "never written at call sites" while line 108 shows `id[i32](5)`.
The format specs `${x:.2}` and `${x:08}` exist, are compile-time checked, and
are not surfaced anywhere a reader would find them. Docs drift because
nothing fails when they do.

**Change.** `tests/syntax/*.rho`: one small file per construct with a
`// title:` line, compiled and run by `tools/syntax-index.test.mjs`. The same
test checks that every title's keyword appears in `spec/*.md` (and in README
where the construct is showcased). The Status section becomes a page rendered
from the claimcheck registry (`tools/claimcheck.mjs`): one probe per "works
today" line; a claim without a probe is red.

**Acceptance.** Deleting a construct from the overview turns the index test
red; adding syntax without an index entry turns it red; the Status page lists
exactly the claimcheck probes.

## 1. One path separator: `.` replaces the double colon

**Why.** The double colon costs an extra keystroke and adds visual noise, and it sits
next to rho's many single colons — annotations, struct literals, map
literals, loop labels, format specs — which already forced a special case
(`${hex.digitVal(10)}` must not read as a spec). The static-call sugar is
inconsistent today: `Array.new()` uses a dot, enum variants and module items
use the double colon, and the natural spelling of a float-from-bits constructor would be
the odd `f64.fromBits`.

**Change.** `.` is the only separator. What `a.b` means is decided by what
`a` is, resolved in a fixed order: a local binding (field or method), then a
type name (variant or static call — `Result.Ok(v)`, `f64.fromBits(b)`), then
a module name (`json.parse`). A name that would be both a module and a type
in one file is an error at the import or declaration. A binding that shadows
a module the file uses later is a W lint whose fix is an import alias
(item 4). Migration is lexical: the double colon is one token, so a token-level
rewrite covers std, examples, README, the site and the LSP tests.

**Acceptance.** Every double-colon separator in the tree is gone; `${json.parse(s).len():08}`
parses without a special case; the shadowing lint fires on
`let json = json.parse(s)` followed by a later `json.` use; go-to-definition,
completion and rename work across `.` paths into modules.

## 2. String templates: the default float text, and the spec gaps

**Why.** rho's string templates — `"${expr}"` with a compile-time format
spec — are the one feature the owner could not find in the docs:
`"${x:.2}"` keeps two decimals today, is checked at compile time and cannot
fail at run time, yet the README never shows it. Where the docs do speak of
floats they describe the wrong default: `1.0` prints as `1`, which erases
the int/float distinction the language insists on, and `1e21` prints as
`1000000000000000000000`. The spec grammar itself lacks explicit right
alignment (strings cannot be right-aligned at all), centering, digit
grouping, radix prefixes, exponent output, and a width or precision that
comes from a variable.

**Change.** Name the feature "string templates" everywhere (a guide page, a
reference page, a README link) and make the default text Rust-Debug-like.
Digits stay the shortest round-trip (Dragon4 unchanged); with `exp` the
scientific exponent (`kappa - 1`):

| Condition | Text | Examples |
| --- | --- | --- |
| `exp < -4` or `exp >= 16` | `d[.ddd]e[-]exp` — no `+`, no zero padding | `1e16`, `1.5e-7`, `5e-324` |
| integral, fixed | append `.0` | `2.0`, `-0.0`, `1000000000000000.0` |
| other fixed | unchanged | `3.5`, `0.0001` |

JSON keeps its own number law (`2.0` serializes as `2`);
`fmt.f64(x, fmt.spec())` without a precision takes the same default. The
spec grammar:

```
spec  := flags? width? ('.' prec)? type?
flags := ('<' | '>' | '^')? ('+')? ('0')? (',')? ('#')?   ; each at most once
width := digits | '${' expr '}'                            ; dynamic, i32
prec  := digits | '${' expr '}'                            ; dynamic, i32
type  := 'e' | 'E' | 'x' | 'X' | 'o' | 'b' | 'd' | ε
```

The canonical examples, each of which becomes a guide card:

```rho
println("${price:.2}");        // 3.14         two decimals
println("${price:08.2}");      // 0003.14      zero-filled width
println("${price:+.2}");       // +3.14        forced sign
println("${name:<10}|");       // rho       |  left-aligned width
println("${255:x} ${255:#x}"); // ff 0xff      radix, with and without prefix
println("${1234567:,}");       // 1,234,567    grouped
println("${1e21:e}");          // 1e21         exponent form
println("${price:.${p}}");     // precision from a variable
```

A spec containing `${` lowers to the runtime formatter (`fmt_spec`) instead
of the compile-time path; literal widths keep the 1024/27 bounds, dynamic
ones do not. Unknown flag or type → E0100; a flag that does not apply to
the expression's type (`,` on `bool`, `#` without a radix) → E0200; a
dynamic part that is not `i32` → E0200. One documented trap: `.N` rounds
the binary value, so `2.675:.2` is `2.67` (JavaScript's `toFixed` agrees);
`fmt.roundHalfAway(x, n)` is added for the decimal reading.

**Acceptance.** Both oracles in `packages/compiler/test/float-fmt.test.ts`
follow the new law; the exponent battery pins the four switch points
`1e-4`/`1e-5`/`1e15`/`1e16`; every flag has one pin per applicable type and
one refusal pin; a dynamic width prints correctly and a non-`i32` dynamic
width is refused; the guide page's cards compile and the README reaches them
in one click.

## 3. Builtin primitives are std-only; the surface is camelCase

**Why.** Three generations of API are visible at once: `array_new()` beside
`Array.new()` beside `[]`; `str_from_bytes` beside `string.from_bytes`; the
snake_case primitives `weak_new`, `weak_upgrade`, `f64_from_bits` beside the
camelCase methods `charAt`, `intoBytes`, `isSome`. `weak[T]` is the only
builtin type spelled in lower case. std itself has zero snake_case functions,
and user code in the tree calls a raw primitive at five sites, so the
restriction costs nothing.

**Change.** The project loader marks the files it resolves under the `std`
dependency; the checker resolves `array_new`, `str_from_bytes`,
`weak_new`, `f64_from_bits` and their kin only inside those files. Elsewhere
the name is undefined (E0205) with a note naming the method spelling. Before
hiding them, complete the camelCase twins: `Weak.new(v)`, `w.upgrade()`,
`f64.fromBits(b)`, `f32.fromBits(b)`, `string.fromBytes(b)`,
`string.fromBytesLossy(b)`. Rename `weak[T]` to `Weak[T]`.
`rho doc --builtins` lists only `print`, `println`, `eprint`, `eprintln`,
`readLine`, `assert`, `debug_assert` and `unreachable` under Functions; the
primitives are documented in `spec/internals`. The naming law goes into
`spec/style.md`: user-visible names are camelCase or PascalCase; snake_case
belongs to runtime primitives and is never user-visible.

**Acceptance.** A program outside std that names a primitive is refused with
the method spelling in the message; every std unit still compiles; the
`--builtins` page shows no snake_case name; `Weak[T]` is the only spelling
and the `weak[T]` form is a pointed error.

## 4. Import aliases, and per-file module namespaces — *independent*

**Why.** Module names are file stems in one project-wide namespace, so two
dependencies cannot both ship a `vec.rho`, and a long stem is repeated at
every use. There is no way to rename a module.

**Change.** `import "std/json";` keeps the stem as the module name;
`import "std/json" as j;` names it. Module names live per file: two imports
in one file that land on the same name are an error naming both lines and
the `as` fix; the project-wide stem uniqueness rule is removed. An alias is
an identifier that is not a keyword and does not collide with a top-level
item of the file. LSP: go-to-definition on an alias opens the import line or
the target file; renaming an alias is a file-local rename; auto-import quick
fixes always generate the plain form; `rho doc` prints the stem; the
formatter prints the alias back unchanged.

**Acceptance.** Two same-stem modules import together under two aliases;
the collision without aliases is one error; `rho fmt` round-trips the alias;
LSP rename of an alias updates every `j.` use in the file and nothing else.

## 5. `pub`: one meaning, one diagnostic — *independent*

**Why.** In the root file `pub fn` exports to the host; in any other file
`pub` on a struct is refused with "'pub' on a struct is not supported yet"
although imported items are all visible and `rho doc` already lists pub
items only. The message is false and the two roles are undocumented.

**Change.** `pub` marks an item as its module's surface — visible to
importers, listed by `rho doc` — in every file. In the root file of a program
or library build, `pub fn` additionally exports to the host. `pub` on a
struct, enum, trait or const is accepted everywhere; the "not supported yet"
diagnostic is removed; the rule is stated once in the overview's Modules
section.

**Acceptance.** A std unit checked as a root file passes; a library's
`pub struct` is listed by `rho doc`; `rho build --lib` still roots exactly
the root file's `pub fn`s.

## 6. Integers: implicit lossless widening, and the audit fixes

**Why.** std carries 765 `as` casts, most of them the same three shapes:
`.len()` (i32) meeting a parsed or hashed i64, `Bytes.get` (i32) meeting a
`byte`, `f32` meeting `f64`. The audit found definitions that are wrong on
their own terms: an i32 literal "wrap window" turns `2147483648` into
`-2147483648` silently (i64 already refuses); the i64 minimum cannot be
written as a literal (`-9223372036854775808i64` is an error, the idiom is
`-9223372036854775807i64 - 1`); `Bytes.get(i)` answers an `i32` in 0..255
while `for b in bytes` yields `byte`.

**Change.**

Widening, only where it loses nothing:

| Site | Rule |
| --- | --- |
| binary operands (`+ - * / % < <= > >= == !=`, shifts' left side) | `byte`+`i32` → i32, `i32`+`i64` → i64, `byte`+`i64` → i64, `f32`+`f64` → f64; int with float and `char` with int never mix implicitly |
| assignment, argument, return, field initialization | an expression flows into a wider slot by an inserted widening |
| generics | no widening through `T`; arguments infer exactly |
| collections | element types must match exactly |
| overloads | widening ranks below an exact match; two candidates reachable only by widening is an ambiguity error |

Narrowing stays explicit with `as`. A cast that widening made redundant is a
W lint with a quick fix.

Literals: an integer literal outside its annotated type's range is E0200
naming the range — the i32 wrap window goes (hex bit patterns wait for
`u32`, item 7). A unary `-` directly before an integer literal is part of the
literal for the range check, which is what lets `-2147483648` and
`-9223372036854775808i64` spell the minima. `Bytes.get(i)` answers `byte`.

**Acceptance.** A program mixing `.len()` with an i64 compiles with no cast;
`2147483648` as i32 is refused; `-9223372036854775808i64` compiles to the
minimum; `Bytes.get` in an i32 expression needs no cast; a narrowing without
`as` is still an error; a generic `T` pinned by an i32 argument stays i32;
the redundant-cast lint fires on `x as i64` where `x` is i64.

## 7. `u32` and the narrow integer types — after 6

**Why.** Unsigned semantics are patches on i32/i64: `udiv`, `urem`, `shr_u`,
`ult`, `ule`, `ugt`, `uge`, `ucmp` are methods, and `std/bits` prints a bit
pattern as unsigned with `u32Decimal`/`u64Decimal`. Codecs need 8- and
16-bit lanes with the `byte` law (mask every result). The wrap window's only
legitimate use, `0xFFFFFFFF`, has no home once it is gone.

**Change.** Types `u16 u32 u64 i8 i16`; `byte` is the 8-bit unsigned type and
gets no second name. Suffixes `42u32`, `0xFFu32`; hex literals under a signed
type are range-checked like decimals. `u16`, `i8` and `i16` live in i32
locals and mask or sign-extend after every operation (the `byte` law);
`u32` uses the i32 unsigned compare/div/rem/shift instructions; `u64` the
i64 ones. The widening lattice: i8→i16→i32→i64, byte→u16→u32→u64, plus the
lossless crossings byte→i16, u16→i32, u32→i64; i32 with u32, or i32 into u64,
needs `as`. The unsigned method family is retired; `u32Decimal` and
`u64Decimal` stay as conveniences. The boundary maps `u32` to a validated
number and `u64` to bigint. Land `u32` first, then `u16`/`i16`/`i8`, `u64`
last.

**Acceptance.** Every type's wrap, shift and conversion rules are pinned at
their documented boundaries; `x.ult(y)` is a pointed error naming `u32`;
the boundary round-trips each new type; the std bits unit compiles on the
types with the method family deleted.

## 8. Structural Map/Set keys — after 3 and 6

**Why.** `Map[K, V]` refuses every user type: `Map keys must be a primitive
type like i32 or string; 'K' cannot be hashed`. Counting by a struct, a tuple
or an enum is ordinary code in every other typed language, and rho already
compares tuples and arrays structurally.

**Change.** A key type is: `string`, `i32`, `i64`, `byte`, `char`, `bool`,
`Bytes` (today's set), a tuple whose elements are all key types, a struct
(`value struct` included) whose fields are all key types, or an enum whose
every variant payload is a key type — `Option` and `Result` included. A type
with a user `impl Eq` is not a key (its hash and its equality would
disagree): E0207 says so. `dyn`, closures, `Array`/`Map`/`Set`, `Weak`,
`Slice`, `V128` and any float field are refused. For each composite `K`, the
`Map[K, V]`/`Set[K]` instantiation emits `K.hash` and `K.eq` (a field walk;
strings and `Bytes` hash by content), and the table operations take the
hash and an `eq` closure; probing compares hashes, then calls `eq`. Insertion
deep-copies a composite key (`K.clone`), so a later write through another
reference cannot corrupt the table. Iteration yields the stored copies.

**Acceptance.** Insert, lookup, remove and iterate over tuple, struct and
enum keys; a struct with a user `Eq` is refused with the reason; mutating the
caller's object after insertion leaves the entry findable; the live-object
count returns to zero after the table drops.

## 9. `std/random`: an `Rng` object beside the pure functions — *independent*

**Why.** The unit is state-passing by design ("No global state exists"), and
every draw is two lines — `let (r2, x) = random.nextIntIn(r, lo, hi); r = r2;`
— where forgetting `r = r2` repeats a draw: a real bug class. The design
predates `mut self`.

**Change.** `random.Rng(seed)` (or `random.new(seed)`) holds the four-word
state; `r.nextInt(lo, hi)`, `r.nextF64()`, `r.nextGauss()`, `r.shuffle(xs)`
advance it in place under the `mut self` law; `r.save()` answers the `Xo`
snapshot and `random.restore(snap)` resumes it. The pure functions stay for
replay and stateless callers.

**Acceptance.** The same seed yields identical streams through the object
and the pure functions; a `let` (non-`mut`) `Rng` is refused at its first
mutating call with the `mut self` message.

## 10. A stack-byte budget instead of the call count — *independent*

**Why.** The depth check counts calls, so it fires at 5000 regardless of
frame size, and the engine's stack often goes first: a 20 000-node list
summed recursively dies between 3000 and 4500 frames with V8's raw
`RangeError: Maximum call stack size exceeded` and a `wasm://` stack, not the
promised `call depth overflow (limit 5000, …)` with a rho location.
`emit.ts` itself notes that Node's wasm stack fits roughly 1 900 ten-local
frames. `std/json` had to become an explicit-stack state machine for it.

**Change.** At emit time each function gets `frameBytes = fixed overhead +
8 × (locals + peak operand-stack depth)`, both known to the body builder.
Prologue: `g_stack += frameBytes`, trap kind 4 when it passes the budget;
epilogue: subtract; `main` and the exports reset the count (today's law).
`rho.toml [build] stack-budget = 524288` in bytes, `0` disables;
`depth-limit` is removed. The default is measured as the smallest native
stack across V8, JavaScriptCore and wasmtime minus a margin, starting at
512 KiB. The trap reads `error: stack budget exceeded (used 520192 of
524288 bytes) at fib.rho:3:3`.

**Acceptance.** A frame-heavy recursion traps with rho's record, not the
engine's, on Node, JavaScriptCore and wasmtime; a frame-light recursion
reaches a deeper count than a frame-heavy one under the same budget; the
export-entry reset law keeps re-entry after a trap clean.

## 11. Value structs, fixed arrays and slices as return values

**Why.** `value struct` exists to make pixel and vector work competitive,
yet `fn add(a: V, b: V) -> V` is refused (E0214: "a function result is a
single value — returning it would box it straight back onto the heap"), so
vector math either allocates or writes through out-parameters, and
`impl Add for Vec2` stays closed. Fixed arrays and slices are refused the
same way.

**Change.** Phase 1: a multi-value wasm ABI (every engine since 2020) —
calls and returns carry n results; `value struct` and `[T; N]` are legal
results of functions, methods and closures; the operator traits open for
value structs. The host boundary keeps its refusal. Phase 2: slice returns,
which are a lifetime question, not an ABI one — legal only when the view's
root owner is a parameter of the returning function (`fn row(self, i: i32)
-> Slice[T]`), with the caller's outlives law treating the returned view's
owner scope as that argument's scope (a temporary argument limits the view to
the statement).

**Acceptance.** Phase 1: a returned value struct costs zero RC operations
(IR scan) and `impl Add for Vec2` runs; a heap struct returning through the
same ABI is unchanged byte-for-byte. Phase 2: a view over a local is still
refused; a view over a parameter returned to the caller is accepted and the
caller's scope law holds.

## 12. Reference cycles: leak report, cycle lint, opt-in collector, reset

**Why.** Reference counting cannot free a cycle and the leak check is a
single number at exit, so a long-running program's leak has no shape. The
roadmap's standing decision is "discipline and tooling first; a collector
only if soak tests demand it", and the tooling half does not exist yet.

**Change.**

1. Leak report. Under `debug = true` or `[build] alloc-log = true`, every
   `rho_alloc` records `(type tag, allocation-site offset)` in a side table
   keyed by address; when `__rho_live_objects()` is nonzero at exit,
   `rho run --leak-report` prints a histogram with source locations:
   `3 × Node (allocated at main.rho:42, main.rho:57)`. Zero cost when off.
2. Cycle lint (W0206). Build the struct field-type graph; a strongly
   connected component of size > 1 whose edges are all strong fields is a
   possible leak — the diagnostic names the back edge to make `Weak[B]`.
3. Opt-in collector. `[build] cycle-collector = true` links every object
   into a registry (+8 bytes) and emits a shape table per type tag (the
   pointer-holding field offsets; enums per variant); `rho_gc_collect()`
   runs Bacon–Rajan trial deletion over the heap (candidate counts, internal
   reference decrements, root restoration, free the remaining zeroes) and
   answers the number of cycles freed. Full-heap, O(live), for idle time.
4. Whole-heap reset. `[build] heap-reset = true` exports `rho_abi_reset()`,
   which drops every object and resets the allocator — the per-request tool
   for request-shaped workloads, legal only while the host holds no view.
5. A Memory chapter in the guide: parent→child strong, back edges `Weak`,
   caches `Weak`, handlers do not capture owners strongly, the leak report
   as the debugging entry point.

**Acceptance.** A leaking program's report names the type and the
allocation lines; the lint fires on a two-struct cycle and stays silent when
the back edge is `Weak`; with the collector on, a cycle-building soak ends
at zero live objects after `rho_gc_collect()` and the off build is
byte-identical to today's; `rho_abi_reset()` returns the leak count to zero.

## 13. Style lints with quick fixes — after 4, 6

**Why.** std has 912 `while` loops against 449 `for` loops and 580
`let mut x = 0;` index counters; the shapes are recognizable and the
language already has the better spelling for most of them. The method-call
sugar and `unwrapOr` are newer than much of std.

**Change.** W codes in `rho check`, quick fixes in the LSP; each lint lands
only if a run over std shows real hits and zero false positives, else it
becomes a `rho lint` suggestion:

| Code | Shape | Fix |
| --- | --- | --- |
| W0203 | `let mut i = 0; while i < xs.len() { … xs[i] …; i += 1 }` with `i` used only as that index | `for i, x in xs` or `for i in 0..xs.len()` |
| W0204 | `match o { Some(x) => x, None => d }` (and the `Result` twin) | `o.unwrapOr(d)` |
| W0205 | a cast widening made redundant | remove it |
| W0206 | the cycle lint of item 12 | `Weak[B]` on the back edge |

`spec/style.md` gains a section per landed lint. Two small language gaps
remain and are worth closing on their own: `loop { break value }` (a loop
that hands a result out) and a two-sequence `for a, b in xs, ys` zip form.

**Acceptance.** Each lint's hit count over std is recorded in its test; a
false-positive fixture stays silent; the quick fix produces code that
compiles and passes the existing tests.

## 14. The JS glue accepts safe integers for i64 — *independent*

**Why.** A glue parameter typed `i64` requires `typeof a === "bigint"`, so
every call from TypeScript spells `5n`; i64 is the one type that makes the
JS side awkward, and most values in practice are small.

**Change.** An `i64` parameter accepts a `bigint` or a `number` for which
`Number.isSafeInteger` holds (converted with `BigInt(v)`); anything else
keeps today's `TypeError` with the wording "an i64 (bigint, or a safe
integer number)". Results stay `bigint` (exactness above 2^53 is the
documented law); `Number(bigint)` remains the caller's choice. The `.d.ts`
spells `bigint | number` on parameters and `bigint` on results.

**Acceptance.** A safe integer crosses exactly; `2.5`, `1e20` and a numeric
string are refused by name; results and the `.d.ts` are unchanged.

## 15. Debug builds trap on integer overflow — *independent*

**Why.** The raw operators wrap silently: `2147483647 + 1` is `-2147483648`
and `byte` wraps modulo 256; the only opt-ins are the `checked_*` methods
and `std/checked`. In a debug build a silent wrap is a bug looking for a
place to happen; in release the wrap is the wasm contract and costs nothing.

**Change.** With `debug = true` (the flag that already keeps
`debug_assert`), `+ - *` on `i32`/`i64` (and the narrow types once they
land) trap with a located record like the division fault:
`integer overflow at …`. Release keeps wrapping. The roadmap already lists
this; `spec/roadmap.md`'s open-decisions table already records the owner's
choice — "Wrap as the default, explicit forms (landed), trap in debug
builds".

**Acceptance.** The same program wraps in release and traps with a rho
location in debug; the debug module is the only one that grows.

## 16. Documentation redesign — after the syntax above is frozen

**Why.** README is 1 472 lines and stale where it claims completeness; the
overview is 2 358 lines of dense "law" prose that mixes a learner's
reference with contributor internals; the help text is a wall; the website's
guide exists but does not surface formatting. The design principle
"WebAssembly first, native later" promises a native backend the roadmap
lists as a non-goal.

**Change.**

- README (~300 lines): what and why, two snippets, install and get started,
  links. Status, the std table and the long laws move out.
- `docs/guide/` (runnable cards; English — the README is the only bilingual
  document): Hello → values and types →
  functions and closures → structs, enums, match → collections and
  iteration → errors → imports and projects → **formatting and printing**
  (prominent) → memory and RC → testing → building for the web → performance.
- `spec/` as the reference: syntax (rendered from the item-0 index), types,
  statements, patterns, generics and traits, modules, builtins (rendered from
  `rho doc --builtins`), formatting. Every section is rule + example +
  diagnostic codes, nothing longer.
- `spec/internals/`: the current law prose moves here (memory model, RC pass,
  ABI, the emitter analyses), for contributors.
- The principle becomes: *WebAssembly is the target, not the first of
  several. rho compiles to standard WebAssembly (linear memory, WASI
  preview1 for I/O). The IR and memory model stay portable, but no native
  backend is planned — that is a separate decision for after the WebAssembly
  story meets the release gates.*
- Drift-proofing is item 0 plus: every fenced `rho` block in README, guide
  and reference is compiled (today only README's are).
- Bilingual scope is the README alone: the Chinese changelog and spec twins
  stop being maintained (frozen, or removed with their pages in one commit).
- `rho help` is rewritten per command with examples; the one-paragraph
  manual per command becomes the `rho help <command>` text, and the bare
  `--help` lists commands with one line each.

**Acceptance.** The item-0 index and Status page are green against the new
tree; every fenced block compiles; a reader can reach `${x:.2}` from the
README in one click.

## 17. Release policy

**Why.** The mechanics exist (`docs/release-gates.md`, `tools/release-gate.mjs`,
`.github/workflows/release.yml`); the policy does not: when to publish,
what is stable, and what happens to the next breaking change.

**Change.**

1. Nothing is published until items 1–16 have landed.
2. Prereleases go to npm under the `alpha` dist-tag as `0.1.0-alpha.N`;
   `latest` is reserved for 0.1.0.
3. The freeze criterion: no breaking change in CHANGELOG Unreleased for 14
   consecutive days, the syntax index green, `node tools/release-gate.mjs`
   green.
4. The 0.1.0 stability statement: the syntax in the reference is frozen
   under the 0.x rules (`0.x.0` may break, `0.x.y` may not); std units move
   under their own `// version:` lines.
5. After 0.1.0, a breaking change is a minor bump with a migration note;
   language editions remain the long-term mechanism once a second break is
   needed.

**Acceptance.** `spec/versions.md` carries the dist-tag and freeze rules;
`docs/release-gates.md` names the freeze criterion as a gate.

## 18. Positioning charter and a 1.0 target — decide before item 16

**Why.** The roadmap states the aim ("production libraries for
compute-intensive browser work … callable from TypeScript") but no document
says what rho is *not*, and two statements pull against it: the overview
promises "native later" while the roadmap lists native backends as a
non-goal, and "0.2: compile rho with rho" pulls against the property that the
whole toolchain runs anywhere JS runs (a self-hosted compiler is a wasm
program with its own start-up, size and iteration costs). Without a charter
every feature is decided on its own merits and the language grows in every
direction.

**Change.** `spec/charter.md`, one page. rho is the language TypeScript
projects write wasm kernels in. Five pillars: deterministic memory
(reference counting, verified, optional cycle collector); a small strict type
system (sum types, exhaustive `match`, no null, no exceptions); a first-class
typed boundary (generated declarations, validated calls, zero-copy views); a
toolchain that compiles in the browser (TypeScript, zero runtime
dependencies); pay for what you use (unused code disappears, modules of a few
kilobytes). Non-goals: general-purpose application development, GC objects,
a UI framework, text shaping, codecs, GPU shaders, native backends.
Self-hosting becomes a long-term option re-evaluated against the
browser-compiler property, not "the 0.2 goal". Then `spec/1.0-target.md`: a
one-page sketch of the frozen shape (types, modules, memory, tooling, host
model, guarantees) and the scenario set of roadmap §5 as the feature filter —
a feature enters only when a scenario needs it.

**Acceptance.** Every roadmap stage maps to a pillar or is marked out; the
"WebAssembly first, native later" sentence is gone; the 0.2 line reads
differently.

## 19. Wasm feature tiers

**Why.** Engines do not share one wasm. rho special-cases SIMD today
(`simd = false`, `simdSupported()`, the vite plugin's browserslist mapping)
but has no law for the next optional feature — relaxed SIMD, threads, tail
calls, memory64, string builtins, JS Promise Integration — and nothing in a
module says which features it needs.

**Change.** Tiers. *Baseline*: core plus bulk memory, multi-value, sign
extension, non-trapping float-to-int and reference types — every engine
since 2021, the default, and everything in rho including std lowers to it.
*SIMD*: today's default, switchable. Then one opt-in tier per optional
feature, each a `[build].features` entry with a portable fallback path in the
compiler. The `rho_abi` section records the features a module uses; the glue
probes them with `WebAssembly.validate` on a tiny module before instantiating
and refuses by name. Target selection comes from browserslist for every
feature (the vite plugin's SIMD rule generalized); a dual build (enhanced
plus baseline) with a runtime validate fallback is a per-project choice.
Determinism law: a tier that can change results across engines (relaxed
SIMD) is opt-in, and its docs say that path gives up bit-identity. CI: the
engine matrix as a published, tested grid.

**Acceptance.** A module built with no `features` validates on an engine
without SIMD, threads or tail calls; every optional feature has a probe test
and a fallback-path test; the glue refuses a module whose features the engine
lacks, naming them.

## 20. Performance program — the levers not yet in the repo

**Why.** The four kernels run at 0.6–1.13× Rust, but they are scalar loop
code. The costs outside kernels are reference-count traffic, allocation and
pointer-chasing — a 200 000-struct sort with a closure comparator runs about
4× slower than JavaScript's own sort — and no engine auto-vectorizes wasm,
so SIMD is manual today.

**Change.** By lever, largest first:

| Lever | Items | Where |
| --- | --- | --- |
| Parallelism | threads over SharedArrayBuffer with atomics; data-parallel loops with a deterministic reduction order; RC values never cross a thread; worker pools from the glue | roadmap stage 7 |
| Allocation and RC | paired increment/decrement elision and a local-value (borrow) analysis; escape analysis that stack-allocates non-escaping structs, tuples and enums; non-capturing closures as plain function references; borrowed iteration (a loop variable that does not escape is not retained); no-snapshot iteration (item 21); inline arrays of value structs (item 22) | roadmap stage 4, items 21–22 |
| Codegen | an auto-vectorizer for alias-free element-wise loops over `Array[f32]`/`Array[i32]`/`Bytes` (new); the relaxed-SIMD tier; `return_call` where the engine has tail calls, the loop rewrite elsewhere; typed function references instead of integer table indices; an optional offline `wasm-opt`; per-engine function-size budgets for tier-up; loop unswitching | roadmap stage 4, item 19 |
| Layout | packed layout for file and wire formats; strided views (rows, planes, pitch); a faster string hash (eight bytes a step instead of FNV-1a byte-by-byte) and control-byte probing for `Map[string]`; arena scopes that reset per frame | roadmap stage 5 |
| Strings | an ASCII flag in the string header so `charAt`/`chars` skip decoding on ASCII strings | new |
| Measurement | FFT, image resize and JSON parsing in the three-way kernel suite; JavaScriptCore start-up split, SpiderMonkey; per-commit regression flags; the "why is my module slow or large" analyzer with allocation counting | roadmap stage 10 |

Not to do: engine-specific tricks in the language, a GC, exceptions,
auto-vectorizing loops whose aliasing is unknown, and relaxed SIMD as a
default — each trades a pillar for speed.

**Acceptance.** Every sub-item lands with a kernel or micro-benchmark in
`lab/` showing the delta on the committed record, results bit-identical
where the law says so.

## 21. Iteration without snapshots — *independent*

**Why.** `for c in s` materializes an `Array[char]` of the whole string,
`for x in set` snapshots the set, and `for (k, v) in map` builds an array of
fresh pairs — the most common loops allocate O(n) before they start, against
the pay-for-what-you-use rule.

**Change.** Strings decode in place. Map and Set carry a modification
counter; a loop records it at entry and traps with a located record when the
same table changes underneath it ("map changed during iteration") — the Java
rule. Order stays the slot order, deterministic within a toolchain version.
The docs say the old "mutate freely inside the loop" semantics is replaced
by the trap.

**Acceptance.** A string loop and a map loop allocate nothing; a `set` or
`remove` inside the loop traps with the location; the iteration-order pins
still hold.

## 22. Arrays of value structs stored inline — after 11

**Why.** `Array[Vec2]` with a `value struct` element is refused (E0214:
slots are reference-sized words), so a growable list of points, vertices or
particles needs an array of heap structs (pointer-chasing, RC traffic) or
parallel `Array[f32]`s — for the exact workload value structs were built for.

**Change.** An `Array[T]` whose `T` is a value struct (or a fixed array of
scalars) stores elements inline with stride `sizeof(T)`, the layout `[T; N]`
already uses inside objects; `get`/`set` copy field-wise, `push` grows the
same way, `for x in xs` copies. Map/Set keys and values and enum payloads
stay refused.

**Acceptance.** A particle loop over `Array[Vec2]` allocates nothing per
frame (IR scan) and beats the heap-struct version on the lab record; the
array surface (`get`, `set`, `push`, `pop`, `insert`, `removeAt`,
`indexOf`, `contains`, `==`) is pinned for the inline form.

## 23. `std/test` ergonomics and a generic `eq` — after 8

**Why.** The suite threads a value — `let s = test.suiteNew(); let s =
test.eqI32(s, …)` — because the unit predates `mut self`. Equality is per
type (`eqI32`, `eqI64`, `eqStr`, `eqBytes`, `eqF64`) plus `eqShow`, which
compares printed text; there is no generic `eq` because user types have no
trait-borne equality.

**Change.** `let mut s = test.suite(); s.eqI32("label", want, got);` — the
checks become `mut self` methods, the free functions stay as wrappers for
one release. `eq[T]` over the builtin structural equality (item 8's law):
any type whose `==` is builtin compares by value, a type with a user `Eq`
impl uses it. `approxF64` is unchanged.

**Acceptance.** The scaffold's test and every `tests/examples/*.test.rho`
run in the method form; `eq[T]` works on structs, tuples and enums without
`Show`.

## 24. Small semantics fixes — *independent*

- `\xNN` in a string literal is ASCII only (00–7F), Rust's rule, and raw
  bytes get a `Bytes` literal `b"\xFF\x00"` with byte escapes (none exists).
  **Why:** today `"\xFF"` is `ÿ` — a byte spelling that silently means a code
  point, conflating bytes with text. **Acceptance:** `"\xFF"` is E0005 naming
  `b"…"`; `b"\xFF".get(0)` is 255.
- `assert(cond, msg)` takes an interpolated message. **Why:** the message
  must be a string literal because the host reads it from the string pool
  after the trap, and `"${x} out of range"` is the message people want.
  **Change:** the static parts go to the pool and the values to the trap
  record's operand slots (or a small debug-only side buffer the host
  formats). **Acceptance:** `assert(x < n, "${x} >= ${n}")` traps with the
  formatted text.

## 25. `Array.new(n, v)` and the tabulate form — *independent*

**Why.** `Array.new` takes 0 or 1 arguments (E0205 "expects 0 or 1
argument"), so a ten-element array of zeros is a loop. `vec![v; n]`,
`Array(n).fill(v)` and `MutableList(n) { … }` are everyday spellings in
comparable languages, and `new()` / `new(n)` already form one overload
family: with an element you get elements, without it you get room.

**Change.** `Array.new(count, fill)`: a length-`count` array whose every
slot holds `fill`, evaluated once — so `fill`'s type must be value-semantic
or immutable: scalars, `byte`, `char`, `bool`, `string`, `value struct`,
fixed arrays, tuples and enums (`Array.new(n, Option.None)` is fine).
Mutable reference types — struct, `Array`, `Map`, `Set`, `Bytes`, `dyn` —
are refused with the fix named: `'Point' is a mutable reference type: every
slot would alias one object; build the elements with Array.new(n, fn(i) =>
…)`. That tabulate form is the second overload: `Array.new(n, fn(i) =>
Point { x: i, y: 0 })` calls the closure for each `i` in `0..n`, so each slot
is a fresh object; the light closure form infers `i: i32` and `T` from the
expected type. `count < 0` traps with the located record (a length is data,
not a hint — only the capacity hint clamps); `count == 0` is empty.
`Bytes.new(count, fill)` is the same law with a `byte`. Signature help names
the first parameter `capacity` in the one-argument form and `count` in the
two-argument forms. The fixed-array literal `[v; N]` (`[0.0; 16]` is
`[f64; 16]`) joins under the same sharing rule.

**Acceptance.** `Array.new(10, 0).len()` is 10 with every slot 0 and no
allocation beyond the buffer; a struct fill is refused with the tabulate
spelling; the tabulate form yields `n` distinct objects; a negative count
traps with a location; `Bytes.new(16, 0xFF)` and `[0.0; 16]` are pinned.

## 26. One mutability law

**Why.** A `mut self` call requires `let mut` at the binding (E0218,
measured), but `let xs = …; xs.push(1)` and `let m = …; m.set(k, v)` pass:
the builtin mutators ignore the binding's mutability while user-defined
ones do not, so "immutable by default" is true for fields and false for
collections, and the split is invisible until a reader compares the two.

**Change.** Mutability is a property of the binding. Every write through a
binding — a field write, a builtin mutator (`push`, `set`, `add`, `insert`,
`remove`, `clear`, an index write), a `mut self` call — requires `let mut`;
readers (`get`, `len`, `keys`, snapshots) stay available on `let`. A
parameter is a binding like any other: one the body mutates is declared
`mut xs: Array[T]`. The E0218 voice is reused with the method named. The
migration is mechanical and `rho lint --fix` (item 43) rewrites the
declaration line.

**Acceptance.** `xs.push` on a `let` binding is E0218; the same on `let mut`
compiles; `for (k, v) in m` and `m.get` on `let` compile; std and examples
pass with their declarations updated.

## 27. Inline enums

**Why.** Every enum value is a heap object — `Option[i32]`, a `Result` with
a scalar payload, a payload-less state flag — so each construction allocates
and each drop releases; a lookup that answers `Option` allocates on every
call. The roadmap lists "Inline enums" as remaining.

**Change.** An enum whose every payload is a non-heap type and whose widest
variant fits a tag plus two words is represented inline as a value-struct
group: a tag word and payload words in locals, copied by value, never
counted by RC. `Option[i32]`, `Option[f64]`, `Result[i32, i64]`,
payload-less enums and enums over value structs qualify; one heap payload
keeps the whole enum on today's layout. `match`, `?`, the method surface
(`isSome`, `unwrapOr`, `map`, …) and the `Show` printer follow the
representation. Placements: locals, parameters, returns, heap-struct fields
(embedded words) and — once item 22 lands — collection elements; closure
captures stay refused until the env layout admits them.

**Acceptance.** A `find` answering `Option[i32]` allocates nothing over
100 000 calls (IR scan, `__rho_live_objects` flat); `match`, `?` and the
methods pin on both layouts; `Option[string]` still allocates and behaves
as today.

## 28. Default parameter values

**Why.** An optional knob today needs an overload set or a `Spec` object
with `..base` — both heavier than `fn pad(s: string, width: i32 = 0)`. The
roadmap lists default parameters only for the generated declarations.

**Change.** A trailing parameter may carry `= expr`, a constant expression
(literals, consts, enum constructors); a call may omit it. Defaults never
take part in overload resolution (two overloads differing only in defaults
are an error). The `.d.ts` renders them as optional parameters.

**Acceptance.** Omission and explicit passing both pin; a non-constant
default is E0200; the declaration reads `pad(s: string, width?: number)`.

## 29. `Drop`

**Why.** rho frees deterministically but gives the programmer no hook at
that moment; host handles (a decoded frame, an `AudioBuffer`, a port) will
need one — the roadmap's Handles stage names `Symbol.dispose` on the JS
side and nothing on rho's.

**Change.** `trait Drop { fn drop(mut self); }` — inserted when the strong
count reaches zero, before the memory returns to the free list, run
iteratively through the existing drop stack. No `Drop` on value structs.
Cycles still never drop; the leak report (item 12) names stranded `Drop`
objects.

**Acceptance.** A struct with `Drop` prints exactly once at scope end, in
reverse declaration order, through `?` early returns and `break`; a cycle
of `Drop` structs shows in the leak report.

## 30. An error convention

**Why.** std and the examples mix `Result[_, string]` (`"the bytes are not
utf-8"`, `"unknown key"`) with per-unit enums (`JErr`, `RegexErr`,
`GeomErr`); the string form cannot be matched, loses its position and makes
every `?` crossing an ad hoc `mapErr`.

**Change.** A convention in the style guide, applied to std: every unit has
one `XxxErr` enum with positioned variants; cross-unit failures bridge
through `impl From[E] for F`; `Result[_, string]` is for `main` and the
examples only. `Show` synthesizes the text of an error enum for `main`'s
one-line report.

**Acceptance.** No std pub fn returns `Result[_, string]`; an example that
chains two units' errors through `?` needs no `mapErr`.

## 31. Pattern gaps — after 27

`@` bindings (`Some(v @ 1..=9)`) and slice patterns (`[a, b, ..rest]` over
`Array`, `Slice` and fixed arrays, with the length check at run time).
**Why:** the two shapes a pattern language is most often asked for that
rho lacks. **Acceptance:** each has a pinned match; a wrong-length slice
pattern falls through to the next arm, never traps.

## 32. Synthesized trait impls — the derive answer

**Why.** rho has no derive and no attribute syntax, and writing `impl ToJson
for X` for every struct by hand is what keeps JSON a hand-built tree. But the
compiler already synthesizes a `Show` printer for any type on first use —
the same mechanism answers the derive question without an attribute system.

**Change.** The synthesized-impl machinery is generalized: structural
`Eq`/`Hash` (item 8), `ToJson`/`FromJson` (item 37) and `Show` are
compiler-provided per type; a user `impl` overrides. No `#[derive]`, no
attribute parsing. When the attribute system lands later, `#[derive(…)]`
pins a synthesized impl explicitly — it is not a prerequisite.

**Acceptance.** Every synthesized trait has a test overriding it with a
user impl and one using the synthesized form.

## 33. The std's organization: tiers

**Why.** 45 units sit flat in `std/` with no signal of what is basic, what
needs a host, or what is accelerated; the roadmap's own stages (core, codecs,
graphics and media, platform) are invisible in the tree and in the imports.

**Change.** Five tiers — directories and import paths together:

```
std/core    arrays bytesio bits text unicode(new) case fmt parse math checked bigint
            hash random iter sort time simd
std/data    json csv ini xml(new) base64 hex inflate regex codec(new) io(new)
            omap deque pqueue bitset lru(new) crypto(new)
std/media   linalg(new) geom color image svg font hyphen tex pdf design
            audio dsp wav video nn
std/dev     test props bench log(new) debug(new)
std/host    clock securerandom(new) canvas(new) webgl(new) webaudio(new)
            webcodecs(new) serial(new) …
```

`core` is pure baseline wasm (SIMD only inside `core/simd`); `data` and
`media` are pure; `dev` may need the clock or a log sink; `host` requires
host functions and says which. Module names stay file stems
(`import "std/media/image";` → `image.decodePng`). Acceleration is layered,
never moved: every unit has a baseline implementation and an accelerated
path beside it under `#[cfg(simd)]` (item 34) through `core/simd` — one
home per function, as today's rule. The root `std/` stays the canonical
tree; the copies under `packages/std/std` and `packages/cli/std` follow it
(the freshness tests pin that).

**Acceptance.** Every unit is in exactly one tier; a capability test
proves `core`, `data` and `media` instantiate from the empty import object;
no stem collides across tiers without an alias.

## 34. Capabilities, conditional compilation, and the "what runs where" page

**Why.** A unit's needs are invisible until a module fails to instantiate
(`rho_clock` missing, SIMD unsupported); the only knob is `simd = …`;
nothing lets a unit offer a baseline and an accelerated body side by side;
and the browser-usable set is listed nowhere.

**Change.** (1) *Inferred requirements* — the compiler computes each
module's capability set from its body (extern namespaces → host groups,
V128 ops → simd, atomics → threads, string builtins, memory64), records it
in the `rho_abi` section and exposes it to `rho doc --capabilities`.
(2) *Build features* — `[build].features = ["simd", "relaxed-simd",
"threads", "tail-call", "memory64"]` (item 19); `simd = …` stays a
deprecated alias for one release. (3) *Conditional compilation* —
`#[cfg(simd)]` / `#[cfg(not(simd))]` on items; `#![requires(threads)]` as a
module attribute for a contract the code cannot show; `#[requires(simd)]`
on a function for an explicit per-item requirement. A use under a build
without the capability is E03xx (a new block, item 47) naming the
capability and the flag; a `cfg`'d name with no definition under the
current features is the ordinary undefined-name error naming the variant.
(4) *The page* — a generated capability matrix: rows units, columns pure /
SIMD / relaxed SIMD / threads / clock / console / crypto host, crossed with
the engine matrix (item 19) to say per host engine what runs; the
playground imports the same index to mark the units it can run.

**Acceptance.** A build with no features instantiates every `core`, `data`
and `media` unit from the empty import object; `media/image`'s accelerated
path is chosen under `simd` and the baseline under `not(simd)` with
identical results; the page is generated; the E03xx refusal names the flag.

## 35. Host bindings — the first platforms (P0)

**Why.** The roadmap's reason to exist — Canvas, WebGL/WebGPU, Web Audio,
WebCodecs, Serial/USB — has zero bindings; all 45 units are pure
computation, so no scenario of roadmap §5 runs end to end today.

**Change.** In dependency order, each a `std/host/<name>` unit plus the JS
side it needs: (1) Canvas 2D — `ImageData` in and out with a stated
lifetime rule (zero-copy views under `[web.views]`), offscreen canvas in
workers; (2) Web Audio — AudioWorklet glue that loads a rho module in the
worklet scope with the callback's inputs, outputs and parameters as views;
(3) WebCodecs — frames in and out with sizes, strides and pixel formats
stated, frame pools with strict ownership; (4) WebGL/WebGPU — packed
vertex and uniform layouts and upload paths over typed-array views;
(5) Web Serial/USB — over `std/io` and `std/codec` (item 38). Each ships a
TypeScript project that runs in CI against recorded data (roadmap §5).

**Acceptance.** The canvas-filter scenario runs at its stated budget; each
binding has a round-trip test and a lifetime-law test; the capability page
lists each under its host group.

## 36. `std/linalg` — 3D math (P0, after 11 and 22)

**Why.** `geom` is 2D affine (`Mat2d`), `nn` has a float matmul, and
nothing provides `Vec3`, `Mat4`, quaternions, transforms or bounding
volumes — the vocabulary of every WebGL/WebGPU scene and of roadmap stage 8.

**Change.** `value struct` vectors (`Vec2/3/4` over f32 and f64),
column-major `Mat3/Mat4`, `Quat`, affine transforms (translate, rotate,
scale, lookAt, perspective), bounding boxes and spheres, SIMD variants of
the hot paths under `cfg(simd)`, half-float conversion. Operator traits
over value structs (item 11) make `a + b` and `m * v` read as math; results
are bit-exact against the lab's Rust twin where the operation is exact.

**Acceptance.** A 100 000-vertex transform loop over `Array[Vec3]`
(item 22) allocates nothing per frame; `Mat4 * Vec4` agrees with the
reference; the unit sits in `std/media` and is pure baseline.

## 37. JSON ↔ structs

**Why.** Example 39 spends 96 lines turning three CSV rows into JSON by
building `Json` trees by hand and converting every string to `Bytes`;
nothing reads a document back into a struct.

**Change.** `trait ToJson { fn toJson(self) -> Json }` and `trait FromJson
{ fn fromJson(v: Json) -> Result[X, JsonErr] }` (the type named in the
impl). Compiler-synthesized (item 32): field names are keys, `Option` is
nullable, payload-less enums are strings and other enums `{"tag": …}`
objects, tuples are arrays, `string` fields are JSON strings. A user `impl`
overrides per type. `json.parseAs[Point](text)` and `p.toJson()` are the
entry points.

**Acceptance.** Example 39's pipeline becomes a `fromJson`/`toJson` round
trip under 30 lines; a synthesized round trip is a fixed point for every
std type that has one; a user impl wins over the synthesized one.

## 38. `std/io` and `std/codec`

**Why.** Every unit hand-rolls `bytesio` calls with its own position
variable; protocol decoders (Serial/USB, containers) need a reader whose
end is an `Option`, and nothing provides the varints, tagged fields and
checksum framing that roadmap stage 8 assumes.

**Change.** `std/io`: `Reader` over `Bytes`, `Array[byte]` or a host
stream (`read(n) -> Option[Bytes]`, `readU32LE`, `readUntil`, position,
remaining) and `Writer` over a growable `Bytes` (the endian writes
`bytesio` has today), both under the located-error law. `std/codec`:
LEB128 varints signed and unsigned, tagged fields, byte stuffing,
checksums over `std/hash`, with round-trip and hostile-input tests.

**Acceptance.** A recorded serial frame decodes through `io` and `codec`
with no manual index arithmetic; truncated input answers a positioned
error, never a trap.

## 39. `std/crypto` and secure randomness

**Why.** `std/random` says in its header that it is not cryptographic, and
there is no SHA-256, HMAC or secure byte source — every web use that
touches tokens, signatures or key derivation has nothing.

**Change.** `std/data/crypto`: SHA-256/512, HMAC and a constant-time
compare over published vectors, pure rho. `std/host/securerandom`:
`secureBytes(n)` through a host extern (`crypto.getRandomValues` in the
browser, `crypto.randomBytes` in Node); a host without it fails at
instantiation with the named missing import, never a silently weak stream.

**Acceptance.** The vectors pass; the capability page lists the host unit
under its group; a build for a host without the extern refuses by name.

## 40. Std fill-ins

| Unit | Adds | Why |
| --- | --- | --- |
| `core/iter` | lazy `zip`, `enumerate`, `chain`, `flatten`, `chunks`, `windows` | the lazy view has `map`/`filter`/`take` only |
| `core/text` | `replaceFirst`, `splitN`, `splitOnce`, `editDistance` | `replaceAll` exists, the first-only and limited forms do not |
| `core/unicode` (new) | NFC/NFD normalization, grapheme clusters, East Asian width (consolidating text's line-break helpers) | text does case mapping and UTF-8 validation only |
| `data/lru` (new) | LRU and LFU caches | the common web cache shape |
| `dev/log` (new) | levels and a pluggable sink extern, a default no-op sink | every long-running host program needs it |
| `data/xml` (new) | a lenient tokenizer in rholex's recovery style | web work meets XML/HTML constantly |
| `media/image` | blur, morphology, histograms, YUV → RGB, resampling beyond bilinear | roadmap stage 8 |
| `data/decimal` (optional) | a fixed-point decimal type | money |

**Acceptance.** Each unit lands with its drivers under `std/tests`, the
independent JS oracle where one exists, and a probe in the claimcheck
registry.

## 41. The documentation-coverage lint

**Why.** The owner's rule: every pub item — std and user code — carries a
doc paragraph, every std module a worked example, every std function
preferably one. Today `rho doc` lists what it finds and nothing reports
what is missing.

**Change.** Two lints in the `W02xx` block (the next free numbers at
landing): W0207 `missing-doc` — a `pub` item without a `///` paragraph
directly above it (an error inside std, where the std suite fails; a
warning elsewhere, shown by the LSP with a quick fix that inserts the
skeleton); W0208 `missing-module-example` — a std unit whose header `///`
run has no fenced `rho` example (an error in std). Function examples stay
recommended: `rho doc` reports the per-unit share of pub fns with an
example as a metric, not a diagnostic.

**Acceptance.** A std unit without a module example fails `pnpm test`; a
user pub fn without docs shows the LSP warning and its quick fix yields
compiling code; the metric prints per unit.

## 42. Debugging: backtraces, instrumented builds, DAP

**Why.** A trap prints one line; the JavaScript stack is
`wasm://wasm/…:wasm-function[10]:0x99b`; there are no breakpoints, no
stepping, no variable inspection, no source maps, no DWARF — the one DX
area where rho is behind every compiled language a contributor has used.

**Change.** Four phases, rho-native first so that it works in every engine
including the playground: (1) *Shadow-stack backtraces* — under `debug =
true` every call stores its call-site offset in a per-frame shadow slot;
`rho run` prints `at sum (list.rho:12:9) ← main (list.rho:19:3)` after a
trap, and the LSP and playground render it as a call stack. (2) *Debug
section and instrumented builds* — `debug = "full"` emits a debug section
(functions, locals, statement ranges) and spills locals to a frame shadow
block around a `rho_debug.step(frame, stmt)` extern; the hook blocks (in a
worker, `Atomics.wait`) while the adapter inspects or edits the block.
(3) *DAP* — a debug adapter (`rho-dap`, in `@play-rho/lsp`) speaking the
Debug Adapter Protocol: breakpoints by source position, step in/over/out,
locals and watch, evaluate; the VS Code extension gains a launch
configuration. (4) *Playground debugger* — gutter breakpoints and a
variables panel over the same protocol in the worker. Source maps and
DWARF stay the Chrome-and-Node alternative, lower priority.

**Acceptance.** Phase 1: the list-overflow program prints a rho stack with
locations. Phase 2: an instrumented build without the step hook is
byte-identical to a plain debug build. Phase 3: VS Code stops at a
breakpoint in rho source, steps, and shows locals. Phase 4: the same in
the playground.

## 43. `rho lint --fix`

**Why.** The lints live inside `rho check` as warnings; no command applies
a fix from the CLI, and the quick fixes exist only in the LSP.

**Change.** `rho lint [paths] [--fix] [--list]`: the `W02xx` set as a
first-class command; `--fix` applies every fixable diagnostic in place
under the formatter's never-lose-a-comment law; `--list` prints the
registry (item 47). `rho check` keeps reporting warnings.

**Acceptance.** `rho lint --fix` on a manual index loop rewrites it to a
`for` loop whose result passes the tests; an unfixable warning leaves the
file untouched and exits 1.

## 44. Running `.rho` from Node, and the other bundlers

**Why.** The only build integration is the vite plugin; a Node project must
run `rho build --web` and import the artifact by hand, and Rollup, webpack
and esbuild users have nothing.

**Change.** `@play-rho/register`: `node --import @play-rho/register
app.mjs` resolves `.rho` imports through Node's `module.register` hooks
(compiled with the project's `rho.toml`, instantiated through the glue).
Then the roadmap's plugins: esbuild (which a Rollup plugin can wrap) and
webpack.

**Acceptance.** A plain Node script imports a `.rho` file and calls an
export; the same file through vite; a broken `.rho` file is refused with a
diagnostic, never a crash.

## 45. The test runner: parallel, timeouts, coverage

**Why.** `rho test` runs its files one after another, a hung test hangs
the suite, and nothing reports which lines of a rho program ran.

**Change.** Parallel execution across files with a per-test timeout
(`--timeout`, default 60 s; a hung run fails naming the file);
`rho test --coverage` — an instrumented build keeps a counter per statement
range in the debug section (item 42's) and reports lines per file with an
LCOV summary; `--filter` and `--list` as today.

**Acceptance.** A suite with a sleeping test fails at the timeout with the
file named; the coverage of an example matches a hand count; a 100-file
suite runs faster than serially on a multicore machine.

## 46. `rho build --report`

**Why.** "Why is my module slow or large" has no user-facing answer: the
name section helps a profiler and the playground's panel breaks bytes by
section, but nothing says which function kept which, how much RC traffic a
loop causes, or where allocations happen.

**Change.** `rho build --report[=file]`: size per function and per unit
with the chain of reasons an item was kept, string-pool bytes, the
dependency list; under `debug`, allocation and increment/decrement
counters per function over a run (`rho run --report`), and a comparison
against a previous report.

**Acceptance.** The mandel kernel's report names its functions with byte
counts that sum to the code section; a run with allocation counting ends
at zero live objects and lists the allocating sites.

## 47. The error-code registry and the generated index

**Why.** An allocation policy exists — blocks per phase (`E0001–E0009`
lexing, `E0100` parsing, `E02xx` the checker and the project driver,
`E0900` emission, `W02xx` warnings), one code per family, contiguous,
never reused, a census test — but it is buried in a spec section; no page
explains a code, nothing links a diagnostic to its explanation, and the
families this file adds (capabilities, lints) have no blocks.

**Change.** (1) *Registry*: the compiler's diagnostics table becomes the
machine-readable registry — code, short name, phase, family, summary,
cause, fix, a minimal reproducer — and the census test pins every field.
(2) *Blocks for what comes*: `E03xx` capabilities and features (a use
under a build without the capability), `E04xx` reserved; lints continue
in `W02xx` with the next free numbers; the existing blocks unchanged.
(3) *Index*: a generated `errors` page, one anchor per code with the
registry text and the reproducer's output, linked from the LSP's "more
information" and from `rho check` (`E0200 → …/errors#E0200`), plus
`rho --explain E0200`. (4) *Rule for extension*: a new rule takes a new
family code; a code is never reused; a message joins an existing code only
when the fix is identical; the registry entry lands in the commit that
adds the raise site.

**Acceptance.** Every code has a registry entry with a reproducer whose
compiled message is pinned; `rho --explain E0200` prints it; the page is
generated; a raise site without an entry fails the census test.

## 48. A tree-sitter grammar

**Why.** Zed, Helix, Neovim, GitHub's highlighting and many analysis tools
read tree-sitter; rho's only editor support is the unpublished VS Code
extension.

**Change.** `tree-sitter-rho` (a small repository, or `tools/tree-sitter`),
kept in lockstep by a test that parses every example and std file without
errors and agrees with `rho fmt` on the token stream; a `linguist`
submission; the VS Code extension may switch its highlighting to it.

**Acceptance.** The grammar parses the whole tree; the lockstep test fails
when syntax changes without a grammar change.

## 49. LSP refactorings

Extract function and variable, inline, organize imports (sort, drop the
unused, add the missing through auto-import), call hierarchy, "find the
implementing trait". **Why:** the analysis for rename, references and
auto-import already exists; these are the everyday edits it enables.
**Acceptance:** each refactoring has a test whose result compiles and
passes the existing tests.

## 50. Docs additions: migration guides, cookbook, cheat sheet, FAQ

**Why.** The site has a guide and a reference but nothing for the reader
arriving from another language, nothing task-shaped, no single-page syntax
card, and no place where the recurring traps are written down.

**Change.** (1) *Migration guides* — from TypeScript, from Rust, from
AssemblyScript: a concept table, the traps in each direction, one ported
example each. (2) *Cookbook* — task-shaped recipes with runnable cards:
JSON to a struct, a PNG from code, an AudioWorklet filter, CSV to JSON, a
serial frame decoder, a canvas filter in a worker. (3) *Cheat sheet* — one
page, generated from the syntax index (item 0): syntax, types, patterns,
`Option`/`Result` methods, string templates, imports, build commands.
(4) *FAQ* — the traps: `.2` rounds the binary value; `len()` is bytes; Map
order; RC cycles; `charAt` is O(n); i64 is `bigint` in JS; `Array.new(n)`
is capacity — each with a runnable card. All compiled by the docs tests
like every other fenced block.

**Acceptance.** Every card compiles; the FAQ lists every trap named in
this file; the cheat sheet cannot omit a construct because it is generated.

## Backlog — after 0.1.0

- A migration tool (`rho codemod`) for the breaking changes that come
  after a release; until then a release may simply break.
- A standalone executable (`node --experimental-sea-config`).
- Versioned docs and embeddable playground cards.
- A WIT / component-model layer over `rho_abi`; WASI preview2.
- `data/decimal` and `data/xml` if item 40's optional units are not pulled
  in earlier.

## Examined and kept — do not reopen without new evidence

- `char` is a Unicode scalar compared and printed by code point.
- `string.len()` counts bytes (Rust's law); `charsCount()` counts scalars.
- `charAt(i)` decodes from the start; an indexed form is a roadmap item, not
  a defect.
- `as` from float to int saturates and from int to float rounds — the wasm
  law, documented.
- Tuples are immutable.
- Map and Set iteration order is unspecified across toolchain versions and
  deterministic within one; `for`, `keys()` and `values()` agree; `std/omap`
  is the ordered map.
- Compile speed is not a problem: a program importing image, geom, svg and
  font type-checks in 100–170 ms including Node start-up.

## Order and dependencies

```
Phase A — decide and instrument (first)
  18 charter ──► 0 syntax index + Status page (runs through everything) ──► 47 error registry

Phase B — surface syntax and types (breaking; freeze before any docs rewrite)
  1 '.' separator (lexical)      2 string templates      3 primitives std-only + Weak      4 import aliases ──► 5 pub diagnostic
  6 widening + literal rules ──► 7 u32 and narrow types ──► the unsigned methods retire
  25 Array.new(n, v)      26 mutability law ──► 43 lint --fix      27 inline enums ──► 31 pattern gaps
  24 small semantics      28 default parameters      29 Drop      30 error convention      32 synthesized impls

Phase C — memory and performance
  10 stack budget (independent)      11 value-struct returns, then slice returns ──► 22 inline value-struct arrays
  12 leak report + cycle lint (collector and reset as follow-ups)      21 no-snapshot iteration (independent)
  8 structural keys (after 3, 6)      9 Rng (independent)      13 lints (after 4, 6)      20 performance program (after 11)

Phase D — the std's organization and the host
  19 feature tiers ──► 34 capabilities + cfg ──► 33 std tiers ──► 41 doc lint
  35 host bindings (P0)      36 linalg (P0; after 11, 22)      37 json (after 32)
  38 io + codec      39 crypto + secure randomness      40 fill-ins

Phase E — toolchain and docs
  42 debugging (phase 1 any time; phases 2–4 before 50)      44 node register + bundlers      45 test runner      46 build --report
  14 glue i64 (independent)      15 debug overflow traps (independent)      48 tree-sitter      49 LSP refactorings
  16 docs redesign (after Phase B is frozen) ──► 50 migration guides, cookbook, cheat sheet, FAQ ──► 17 release policy (last)
```
