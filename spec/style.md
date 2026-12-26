# The rho style guide (0.1.x)

One voice across the standard library, the examples and the docs. The
compiler and the formatter carry most of it mechanically; the rest is
convention this file states, so a review can point at a rule instead of
a taste. The casing family is camelCase/PascalCase — the same shape
JavaScript, TypeScript and the wasm host ecosystem use, because most
rho programs are written next to JS/TS code and cross the boundary
through `rho build --web`.

## Naming

- **Types are `PascalCase`.** Structs, enums and traits: `CsvPlan`,
  `Bitset`, `Json`, `Cmp`. A trait names a capability the type carries
  (`Cmp`, `Payable`), not the type that carries it.
- **Acronyms do not shout.** The whole acronym capitalizes once, like
  an ordinary word: `CsvErr`, `Json`, `Wav`, `Base64Err` — never
  `CSVErr`, `JSON`, `WAV`.
- **Enum members are `PascalCase`**: `Json.Null`, `Json.Int(i64)`.
- **Functions, methods and every local binding are `camelCase`**:
  `isAsciiDigit`, `sampleRate`. Underscores are not separators inside
  names; they appear only where the language itself writes `self`.
- **Top-level constants spell `SCREAMING_CAPS`**: `BASE`, `MAX_RETRY`. A
  shared knob is a `const`, not a literal pasted at every use site — the
  constant names the compile-time value once and inlines wherever it is
  named. Caps reads as a compile-time value, the one name family outside
  the camelCase laws and outside the naming lints.
- **Files and modules are lower-case and concise, one word where one
  word will do**: `json.rho`, `bitset.rho`, `bytesio.rho`. The file's
  stem is the module's name — it is what `import "std/json";` names and
  what `vector.Item` qualifies through.
- Two names the language writes for you stay as they are: `self` and
  the builtin constructor spellings (`Array.new()`, `Map.new()`,
  `Set.new()`, `Bytes.new()`).
- The two built-in enums' constructors follow the guide's canonical
  bare-constructor rule — write bare `Some`/`None`/`Ok`/`Err` where the
  expected type is the built-in `Option` or `Result`, and keep the
  qualified `Option.Some[...]`/`Result.Ok[...]` spellings for explicit
  type arguments, disambiguation and positions with no expected type.
- **The naming law: user-visible names are camelCase or PascalCase;
  snake_case belongs to the runtime primitives and is never
  user-visible.** The snake_case functions the emitter's vocabulary is
  written in (`array_push`, `str_from_bytes`, `weak_new`,
  `f64_from_bits` and their kin) resolve only inside the compiler's
  reserved intrinsic module `core/raw` — the raw implementation
  vocabulary's one door, answered by `import "core/raw"` in a manifest
  project and a manifest-less single file alike — and the bare spelling
  refuses at every other site with that door named (E0205). Nothing
  about a name, a route, a directory or a filename resolves one, the
  standard library's own files included: a std unit calls the builtin
  surface exactly the way a user program does, because every primitive
  has a user twin — the constructor sugar
  (`Array.new()`, `Weak.new(v)`), a method or static spelling
  (`a.push(v)`, `s.len()`, `f64.fromBits(b)`, `w.upgrade()`), or the
  qualified namespace form (`string.fromBytes(b)`). The eight visible
  builtins (`print`, `println`, `eprint`, `eprintln`, `readLine`,
  `assert`, `debug_assert`, `unreachable`) are the language's own
  vocabulary and resolve everywhere; beside them the public builtin
  families — the threads tier's atomic operations, gated on the build's
  `threads` feature alone (E0213), and the memory statistics' readers —
  resolve bare in every source. The primitives themselves are
  documented in spec/internals/primitives.md, never in the user-facing
  builtin pages. `Weak[T]` is the weak-reference type's only spelling —
  the type names are PascalCase like every other type, and the lowercase
  `weak[T]` form refuses with the pointed error naming `Weak[T]`. The
  four bare constructor spellings (`array_new()`, `map_new()`,
  `set_new()`, `bytes_new()`) left the language outright, and the
  name refuses everywhere (std included) with the sugar named. The
  checker's naming lint (W0201) warns on the
  underscore shapes this section outlaws.

## Files and imports

- One module per file. Project files import each other by relative
  path; the toolchain's library imports as `import "std/<name>";`.
  Relative is yours, `std/` is the toolchain's — a project's own
  `json.rho` never collides with the standard library's.
- An import run — consecutive `import` statements separated by nothing
  but whitespace and comments — is one canonical block. `rho fmt` sorts
  it by the import path as written, plain lexicographic byte order:
  no grouping by std versus relative, no locale or machine in the
  decision, equal paths keeping their written order. The block carries
  no empty lines between its imports. The run stays where the author
  put it — the formatter does not gather separate runs or move them to
  the top.
- Comments keep the import they describe when a run reorders: a comment
  block sitting directly on an import (no empty line between the block
  and the statement) travels with it, and a same-line comment stays on
  its import's line. Comments above the run's first import describe the
  run, so they stay above it.
- A comment an empty line floats between the imports — or one sitting
  inside a declaration — cannot be attributed once the run reorders: the
  formatter treats it as a comment it cannot place and leaves the file
  exactly as written, never dropping or moving one.
- Each file imports what it uses; there is no re-export, and import
  cycles are compile errors. Anything another file should reach is
  `pub` and qualified at the use site (`geom.Vec.scale`).

## Errors

- **Two tiers: the reusable library's named error and the application's
  plain one.** Data-shaped failures — bad input, truncated bytes,
  unsupported features — travel as `Result[T, E]`; `panic` is for broken
  invariants, never for input the caller could have validated. Which `E`
  an API answers is the API's own decision, and the guidance names the two
  right answers rather than one mandatory shape:
  - **A reusable library's public API returns a nameable, matchable error
    type when callers need to distinguish failures.** An error a caller
    cannot name is an error it cannot handle: the type is `pub` and the
    caller can match it. A multi-shape error is a `pub` enum; failures
    sharing one shape answer a `pub` struct carrying the reason and, where
    a position exists, where it sits (`JErr`'s `msg` and `pos`), matched by
    the struct pattern. Variants are positioned — wherever a position
    exists, a variant carries it next to the reason
    (`SvgErr.Malformed(reason, pos)`), so a report can point at the
    offending byte without re-deriving it — and the struct's fields are
    that law in the single shape. Variant members name the failure, not
    the place it was found: `BadSignature`, `Truncated`, `Unsupported` —
    the position is the payload's second half, and a message string is
    display text, not an API.
  - **One package may share one error type across its units, and its
    internal helpers reuse it rather than minting another.** A unit that
    extends another unit's surface may answer that unit's error type
    instead of re-wrapping it — std/bits is bytesio's reader at bit
    granularity and answers `BioErr`, and std/font's `pathPoly` walk
    refuses exactly when std/geom's flattener does, so it answers
    `GeomErr` — the error the caller matches is the error the failure is.
  - **Applications, examples and scripts may return `Result[T, string]` —
    or the library's own error type, or a small project enum.** A string
    is the right error for a program that reports the failure and stops:
    `main` answers `Result[i32, string]`, the `?` crossings read as plain
    calls, and no error enum exists to maintain. Where the failures are a
    library's typed errors, the program may answer that type as its own
    (`main` as `Result[i32, io.IoError]` — one `?` per crossing, no
    bridge), mint a small project enum with one variant per source, or
    bridge into `string` where the two error types meet. An example that
    chains several units carries the small enum — one variant per unit, a
    `From` bridge apiece (std/font's and std/tex's doc fences show the
    shape) — so the `?` crossings need no `mapErr` either.
  - **`From` bridges are written only where two distinct error types
    actually meet.** The `?` operator consults the project's `From`
    impls, so a call site writes the call and a `?` and the source error
    lands in the enclosing function's own error type — no per-site
    `mapErr`, no hand-rolled `match … { Err(e) => return Err(…) }` ladder.
    std/svg declares `From[geom.GeomErr] for SvgErr` once at the unit's
    top and its five geometry crossings read as plain calls. The exception
    is the crossing that genuinely enriches the failure with context the
    bridge cannot know — std/pdf names the codepoint a glyph failed at —
    and that site keeps its explicit match, building the positioned
    variant by hand.
- **The shipped libraries' typed errors stay as they are.** The standard
  library's and the `@rho-libs/*` packages' `<Thing>Err` types are the
  library tier's shape, and nothing here asks a shipped unit to re-shape
  its surface or forbids a string error anywhere else: the tiers name what
  each kind of program reaches for, not what a unit must own.
- **`Show` prints the failure.** The compiler synthesizes `Show` for an
  error enum like for any enum, and `main` returning `Result[T, E]`
  reports through it: the failure line reads
  `error: Font(Truncated("…")) at example.rho:29:9` — the variant's name
  and its payloads, one line, the position of the failure after it. A
  unit may still offer `e.errMsg()` for the caller who wants only the
  reason string; matching stays on the variants.

## Visibility

- **A trait method has no `pub` modifier and shares the trait's
  visibility.** `pub` belongs on the trait declaration, and there it makes
  the trait and its methods part of that trait's public surface; a trait
  without `pub` carries the module-internal contract, its methods with it.
  A trait impl's methods take no `pub` — they implement the trait's
  requirement and are visible wherever the trait is. Only inherent impl
  methods spell `pub` for exported access, and an `ext` block's methods
  keep their `pub fn` spelling (the block itself cannot be `pub`). The
  built-in operator traits — `Eq`, `Cmp`, `Add` and their kin — are public
  traits whose methods are public through the trait: `impl Eq for Pt {
  fn eq(self, other: Pt) -> bool { ... } }` takes no modifier, and `==`
  dispatches to it. Writing `pub` before a trait method or a trait impl's
  method is refused by the parser's pointed diagnostic (E0100), whose
  message names the fix — delete `pub` here, and spell `pub` on the trait
  declaration if the trait is meant to be public — and the language server
  offers the quick fix deleting the modifier.
- `pub` on any other item spelling keeps the reference's meaning
  (spec/reference/modules.md): the module's exported surface, checked
  against the export boundary where one exists.
## Constructors

- **The built-in constructors spell bare: `Some(x)`, `None`, `Ok(v)`,
  `Err(e)` — in expressions and in `match` arms alike.** Each name
  resolves by the type the site expects (a pattern, by the scrutinee's
  type), so one spelling builds an `Option[i32]` here and a
  `Result[string, NetErr]` there, and no qualification rides along.
  The checker proves the resolution at every site; a qualified
  spelling the bare form would carry identically — `Option.Some(x)`
  where `Some(x)` builds the same value — is a style warning (W0217),
  and the language server's quick fix deletes the `Option.`/`Result.`
  head.
- **The qualified forms are the fallbacks, and three shapes need
  them.** Write `Option.Some[T](...)`/`Result.Err[T, E](e)` where the
  call carries explicit type arguments (a bare constructor takes no
  list — E0220 names the qualified spelling); write the qualified path
  where a name you declared shadows a constructor (a fn, or a user
  enum's variant, named `Some`/`None`/`Ok`/`Err` — the bare spelling
  is theirs there); and write it where the constructor itself is a
  value passed to a fn-typed slot (`xs.map(Result.Ok)` — the bare
  name has no value spelling). A constructor prefix under further
  dots (`Option.None.unwrapOr(d)`) also keeps its head: the bare
  chain parses as a path call, not the constructor. Everywhere else,
  bare is the code the language expects to read.

## Idioms

- **Slice, don't re-derive a window.** `xs[start..end]` names a region
  once and hands the view on — a `Slice[T]` parameter borrows the
  caller's window, `v[i..i + width]` names one window per pass, and
  `for x in w` walks it without an index. Triples of `xs[i]`,
  `i + width` and `xs.len()` re-derive on every line what the view
  states once, and the view is a few words, not an allocation.
- **The closure spelling is the site's decision.** The light form
  `fn(x) => x * 2` — bare parameter names over one expression — reads
  best where the fn type is already known (a fn-typed parameter, an
  annotated `let`): the expectation supplies every type, and restating
  it would say nothing. The annotated block `fn(x: i32) -> i32 { ... }`
  carries its own types and its own statements, so it is the spelling
  where no expectation exists or the body has more than one step — the
  checker refuses a light form it cannot type (E0230 names the missing
  expectation).
- **Pun a field the scope already names.** `Point { x, y: 2 }` spells
  `x: x` once; where no binding of that name exists, spell the
  longhand. The formatter preserves whichever form was written (`x: x`
  round-trips), so punning stays the author's discipline, not the
  formatter's.
- **A format spec beats digit surgery.** `"${n:08}"`, `"${p:.2}"` state
  the zero-fill and the decimals in one compile-checked knob grammar;
  assembling the same text by hand re-implements the spec as runtime
  string code. A knob the expression's type cannot take is a compile
  error, and interpolation stays infallible at run time.
- **Hot concatenation rebinds through `+=`, or gathers and joins — never
  a chained self-rebind.** The runtime appends in place: a sole-owner
  self-rebind (`out += piece` in a loop) keeps the accumulator's buffer
  and grows it amortized, so the loop copies each byte a bounded number
  of times; `text.join(parts, sep)` is the same in-place pass over
  gathered pieces. The quadratic shape is the chained self-rebind —
  `out = prefix + out + suffix`, where the accumulator is not the sole
  owner of its buffer — every step copies the whole string; write the
  accumulation through `+=`, or build the pieces and join them once (the
  measured record: `lab/notes/stdalg-census.md`, the string-append
  amortization law and the census that keeps the chained shape out of
  std). Where the loop is byte-shaped, work over `Bytes` (`intoBytes`,
  `push`, `string.fromBytes` once at the end) instead of formatting one
  character per append — an interpolated per-character append
  (`out += "${c}"`) pays a format call and a fresh one-value string per
  character, the cost the std append sites' lever map records
  (`lab/notes/std-string-append-sites.md`).
- **Let `Show` print.** `println(v)` and `"${v}"` render any value
  carrying `Show` — write `impl Show for T` once and every print site
  and interpolation inherits it; a bespoke layout belongs in that impl,
  not re-rolled at each call.
- **Sort by sign, not by reflex.** `sort.byCmp(xs, fn(a, b) => a - b)` —
  the closure answers a sign, negative when `a` comes first: `a - b`
  sorts ascending, `b - a` descending, and a multi-key comparator
  subtracts the keys in sort order. The reflexive `b - a` is right
  exactly when descending is meant; `sortBy` remains the spelling where
  a `less` predicate already exists.
- **Methods are verbs; `mut self` marks the ones that move the object.**
  `c.bump()`, `q.pushBack(v)` read as sentences about the receiver, and
  a method that mutates through it declares `mut self` — the one
  borrowed slot, so the compiler already guards the caller's side. An
  operation that is not the type's own is a free function in the module
  that owns it (`sort.byCmp(xs, …)`), not a method bolted on for
  syntax.

## Doc comments and module headers

- `///` doc comments go on `pub` items — one summary line, then the
  contract: arguments, the return, the error members, the bounds. What
  `rho doc` renders is this contract, so write it for the reader of the
  API, not the reader of the file.
- **A public doc is the contract a caller needs, at the length a caller
  needs.** The shape has five slots, filled only when they exist:
  one summary line; arguments and return; the error variants a caller
  can match, each with what it means; ownership and resource-lifetime
  notes where they matter (who frees, what borrows, what invalidates a
  handle); and at most one short example that a doc test runs. A law is
  stated once, as the rule that now holds — the derivation behind it,
  the proof, the grammar enumeration and the background live in the
  reference or internals page that owns them, and the doc names that
  page in one clause instead of re-deriving (`… the full grammar is
  spec/reference/stdlib.md's std/json section`). A doc run longer than
  a printed page is a reference page wearing a comment's clothes: move
  the deep material to its owner and link, keep the caller-facing law.
- **A doc run never narrates development.** No stage or version
  narration ("since 1.7", "the 1.8 rewrite"), no item numbers, no
  history of when something arrived or which bug proved it. Where the
  boundary of current behavior matters, state the boundary ("no
  hyphenation: a word never splits"), not the change that drew it. This
  is the same register rule "Writing for rho's readers" applies to user
  documentation, applied at the source: `rho doc` renders a std unit's
  run onto the site's API pages, so the run is user documentation.
- A module opens with its first `///` doc comment naming the module —
  `/// sort — stable merge sort and ordered-array helpers, …`. Sources
  carry no version lines: a module's version is its package's `[package]`
  version (spec/versions.md, the packages law).
  Where a module has laws worth pinning, CAPS section headers (`// SIZE
  LAW.`, `// DETERMINISM.`, `// LAW (pinned by std/tests/…)`) state the
  law. Comments state law, not mechanics — the code shows the mechanics.
  A module header carries the unit-wide laws (index units, error shapes,
  determinism, feature gates) a few lines each; per-item detail sits on
  the item it describes, not in the header.
- **Inline comments keep what the code cannot say.** A contract, an
  invariant, a safety or ABI constraint, a genuinely non-obvious why
  beside the line that depends on it — those stay. Restatement of the
  next line, a second telling of an explanation the file already gave,
  self-congratulatory test narration ("this test proves the fix works")
  and prose addressed to a reviewer ("note that we considered…") go.
  The test is the reader: if deleting the comment loses nothing a
  reader of the code would otherwise miss, it was noise.
- **Shortening a comment is a move, not an erasure.** A normative rule,
  diagnostic contract or invariant a tighter doc displaces lands in the
  reference or internals page that owns it — never disappears — and
  when no owning page exists, the entry is created there or the
  sentence stays put. The formatter's law (never lose a comment, never
  drop a file it cannot place) binds the tools; a deliberate hand edit
  is the other half of the same discipline, and a diet pass records
  where each displaced block went in a `lab/notes/` disposition record.

## Tests and examples

- A standard-library module's API tests live in `std/tests/<module>_api.rho`
  and cover the whole public surface plus its error paths, compiled
  through the real pipeline.
- `examples/*.rho` are the only place showcased programs live, each
  carrying one metadata comment only: the leading `// title:` display
  line the site reads. What an example computes is pinned by real rho
  tests under `tests/examples/*.test.rho` — a std/test Suite whose exit
  code is the verdict; a multi-file example project pins itself with its
  own `src/*.test.rho`, compiled with the project's manifest. Anything
  the README, the site or a benchmark claims about the language must
  trace to one of these programs or the tests that pin them.

## Formatting

- `rho fmt` owns layout: width 100, one argument per line when a call
  breaks, operators at line end on wrapped chains. Never hand-wrap —
  run `rho fmt` (it writes in place) before committing. A comment the
  formatter cannot place is a formatter bug: it leaves the file
  untouched rather than lose the comment.
- Member access joins (`t.0`, `p.x`, `t.1.0`) — with one canonical
  exception the formatter prints for you: a tuple element read off a
  bare numeral takes the separator space, `1. 0`, because the joined
  spelling re-lexes as one float literal. The space is canonical, not
  a typo.
- An `if` expression keeps the shape its author wrote: a chain written
  on one line stays on one line while it fits the width
  (`let x = if c { a } else { b };`), and a chain written across lines
  is never merged into one. Write the one-line form whenever the arms
  are small — it is formatter-stable, not a hand-wrap.

## Enforcement

- Formatting is enforced mechanically (`rho fmt --check` and the test
  suites that re-format every example).
- Naming is checked by the compiler's naming lint, warning `W0201`: an
  underscore inside a function, method, parameter or local name; a type,
  trait or enum member that is not PascalCase with acronyms capitalized
  once. The warning cites this file's naming laws and never fails a
  compile — naming stays convention in 0.1.x, reported rather than
  rejected. File and module names stay with the project driver.
- The legacy bare constructor spellings are gone: the pre-release carries
  no deprecations (nothing is published, so there is nothing to carry),
  so `array_new`, `map_new`, `set_new` and `bytes_new` are removed
  outright — the constructor sugar
  (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`) is the only
  spelling, and the bare name refuses everywhere (E0205) with the sugar
  named. The deprecation lint returns with the 0.1.0 freeze, when there
  is a published surface to deprecate against.
- The camelCase spelling of functions, methods, parameters and local
  bindings is checked by the language server's lint, warning `W0202`: a
  declared name that starts uppercase (`fn Double(...)`, `let Total = ...`)
  — the shape neither W0201 check names, since the checker's lint owns the
  underscore shapes and the PascalCase type law.
- The lint's edges: reported on declarations only, never on uses;
  single-letter names of either case (`x`, `i`, `T` as a value), `self`
  and the discard `_` are allowed; every warning carries the suggested
  spelling, and the editor's rename quick fix applies it across the file.
  Like the other lints it never fails a compile — the name works,
  reported rather than rejected.
- A value a statement computes and drops is checked by the language
  server's lint, warning `W0203`: an expression statement whose value is
  neither `unit` nor a call's result (`1 + 2;`, `n;`, `order.total;`) —
  a value no call produced, so nothing else can ever read it. The explicit
  discard spelling — `let _ = expr;` — is the fix the warning names.
  Like the other lints it never fails a compile — the value was dropped,
  reported rather than rejected.
- Statement-position stays silent where the value is the language's own
  idiom: a call (or a `?` unwrap of one) acts through side effects and may
  ignore its return (`a.pop();` in a shrink loop), and a bare constant
  statement (`0;`) is a no-op filler, not a lost value.
- Exact equality between two computed floats is checked by the language
  server's lint, warning `W0204`: `==` or `!=` whose operands are both
  computed `f32`/`f64` values — two numbers rounding built on separate
  paths, where exact equality almost never holds. rho's deliberate exact
  comparisons stay quiet: a written constant anchors one side (`x == 0.0`,
  `v == 1.0 / 0.0` — exact by construction), and the self-comparison
  `x != x` is the NaN probe.
- The warning names an epsilon comparison and offers no quick fix — the
  right epsilon is the program's own decision. Like the other lints it
  never fails a compile — the comparison runs, reported rather than
  rejected.
- An object stored into a slot of itself is checked by the language
  server's lint, warning `W0205`: an assignment or `push` that puts a
  struct value into a field, element or buffer of that same object
  (`a.next = Some(a);`, `a.kids.push(a);`) — a reference cycle the
  reference counter cannot free, since the object is reachable from itself
  and its strong count never reaches zero. The warning names the remedy
  for back-references: keep one side weak (`Weak.new(v)` to store,
  `w.upgrade()` to read over a `Weak[T]` field), or remove the
  self-reference.
- The lint's edges: a chain step stays quiet (`a.next = Some(b)`
  stores another object), as do a field write-back that only reads the
  receiver (`r.acc = r.acc | bit`), the `Weak[T]` spelling, a self-referential
  type definition (a `Tree` enum with `Fork(Tree[T], Tree[T])`, a
  `Json.Arr(Array[Json])` payload — a value tree cannot tie a knot
  without one of the mutating stores), and the two-step mutual cycle
  (`a.next = Some(b); b.next = Some(a);`) — that needs cross-statement
  flow the lint does not attempt; the exit-time leak check
  (`__rho_live_objects`) stays the detector for cycles the lint cannot
  see. Like the other lints it never fails a compile — the objects stay
  live, reported rather than rejected.
- Diagnostic codes are allocated in blocks, append-only per family, no
  gaps: the lexer owns `E0001`–`E0011` (top `E0011`; `E0008` inside the
  block is the phase-wide report-limit note, not a family), the parser
  owns `E0100` (one family, one code).
- The type checker and the project driver own `E02xx`, allocated
  contiguously through `E0252` (E0200 the checker's fallback voice; among
  the families the registry's table carries: E0225–E0228 the `#[export]`
  attribute and the export-closure families, E0240 the comptime
  evaluation law, E0244 the const generic arguments, E0245 the real-time
  allocation law, E0246–E0248 the throws extern's wrap families, E0249
  the fn-value positions, E0252 the worker export's module law), and the
  next checker family takes `E0253`; emit owns `E0900` (the internal RC balance
  tripwire — runtime failures are wasm traps and carry no codes); the
  warnings block `W02xx` is one append-only table the checker's lint
  voice and the language server's lint voice share, allocated through
  `W0217` (W0206 the struct-reference-cycle lint, W0214 the oversized
  document, W0215 the worker's discarded stdout, W0216 the unawaited
  future, W0217 the qualified-builtin-constructor style lint among
  them), a family taking the next free code whichever voice owns it.
- A new family takes the next unallocated number in its block —
  never a skipped number, never a re-use; a block that fills to the next
  hundreds boundary opens the next one (`E0900` did for emit) and this
  allocation moves with it. The census keeps the law: the compiler's
  table, `spec/internals/diagnostics.md`, `docs/errors.md` (regenerated
  from the registry), spec/overview.md's Diagnostics section and the
  site's spec page must name exactly the allocated codes.
- Shadowing is not a defect: an inner binding may reuse an outer name
  (`let x = 1; let x = x + 1;`), and no lint speaks against it — a
  shadow is one more immutable step in the same story, which rho's
  single-assignment habits prefer.

## Writing for rho's readers

rho's prose reaches three different readers, and one voice does not fit
all three. Every document states which register it is written in by
being written in it; the prose audit (`tools/prose-audit.mjs`, run by
`tools/prose-audit.test.mjs`) enforces the user register mechanically
on the files in its scope, so a reviewer never has to argue taste.

- **User documentation** teaches a task to a JavaScript/TypeScript
  developer who wants to ship something. It covers the README, the
  site's guide, cookbook, FAQ and every docs page, the user docs under
  `docs/`, every public package's README, the CLI's help text, and the
  scaffolds' emitted text. Sentences start with what the reader does —
  a command to run, a file to write, a value to check — and stay in
  plain language: name the thing, show the command, state what the
  reader sees. User documentation never narrates the project's
  development: no item numbers, no commit hashes, no development-stage
  names, no history of when something changed. It states the current
  behavior and, where the boundary of that behavior matters, what does
  not work yet — without the meeting minutes.
- **Normative reference** states rules and signatures without
  narration: `spec/reference/`, `spec/overview.md`, `spec/abi.md`, the
  generated `docs/errors.md` and `docs/status.md`. The reference may
  name diagnostics, ABI sections and internal structures, because
  precision is its job; it still does not tell development history —
  a rule's record is the rule, not the story of its arrival.
- **Internal design notes** — `spec/internals/`, `lab/notes/`,
  `todo.md`, design documents and review records — may stay dense for
  implementers. They are where the project's working vocabulary (and
  its history) lives, and nothing in this section asks them to change.

The ban list below applies to the **user documentation** register only,
and targets the internal **senses**, never the ordinary English words.
The audit therefore flags a word only when its internal sense is the
one in play, and every rule carries a context allowlist for the domain
uses that stay legal:

- **Development-stage names** — lane, phase, wave — as names for the
  project's own work batches. "Phase" stays when it means a signal's
  or an audio waveform's phase, or a compiler pipeline's stage as a
  technical fact (a diagnostic's phase); "wave" stays when it means
  sound or water or a `.wav` file; "lane" stays when it means a SIMD
  lane inside a `v128`, the data-parallel lanes over a byte or pixel
  buffer, or a road. User prose names no internal stage at all: if a
  sentence needs the name of a work batch to make sense, it is
  narrating development, and the sentence goes.
- **Internal metaphors** — law, seat, door, cure, pinned, landed — as
  the project's shorthand. rho's user prose says *rule*, *guarantee*,
  *requirement*, *fix*, *remedy* — not *law* (except the mathematical
  and scientific sense: a law of nature, a physical law), not *the
  seat of X*, not *the one door* for an access path (an ordinary door
  in a UI metaphor is fine), not *the cure* for a fix, not *pinned*
  for a recorded expectation (a pinned dependency version or pinned
  memory stays), not *landed* for "was merged" (a landing page stays).
- **Item numbers and commit hashes.** A user-facing page never cites
  a work item by number (the `item <number>` shape, a bare `### <number>`
  heading) or a commit hash; the changelog
  and the design notes are where those live.
- **Stale scaffold snippets.** A runnable example whose `main` ends in
  a bare trailing `0` for an exit status it never uses — the shape the
  scaffolds carried before unit mains — reads as yesterday's language.
  A status main is fine exactly when the example is about the status
  (and the prose says what `main` returns); a test suite's `main`
  returning `s.exitCode()` or a checked `return 1` is the test's
  verdict, not a stale scaffold.

Each allowlist is a pattern list beside the word it qualifies, at the
top of `tools/prose-audit.mjs`; a match survives only when none of its
word's patterns fires on the line, and a new domain sense is added
there — with its sentence in this list — rather than argued in review.

The glossary — the site's glossary page (`packages/site/src/glossary/`,
published at the site's `/docs/glossary/`, its copy layer in
`packages/site/src/assets/glossary-copy.ts`) — is the one definition of
every term a newcomer meets — host, boundary, module, extern, glue,
handle, receiver, view, dynamic, package projection — and the rest of
rho's own vocabulary. User documentation uses the plain replacement
wherever one exists and links the glossary for the terms it must keep.
