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
- **Enum members are `PascalCase`**: `Json::Null`, `Json::Int(i64)`.
- **Functions, methods and every local binding are `camelCase`**:
  `isAsciiDigit`, `sampleRate`. Underscores are not separators inside
  names; they appear only where the language itself writes `self`.
- **Files and modules are lower-case and concise, one word where one
  word will do**: `json.rho`, `bitset.rho`, `bytesio.rho`. The file's
  stem is the module's name — it is what `import "std/json";` names and
  what `vector::Item` qualifies through.
- Two names the language writes for you stay as they are: `self` and
  the builtin constructor spellings (`Array.new()`, `Map.new()`,
  `Set.new()`, `Bytes.new()` — prefer these over the legacy bare
  `array_new`-family builtins, which remain accepted but warn).
- The camelCase rename is complete: the eight legacy spellings
  (`char_at`, `chars_count`, `is_nan`, `is_infinite`, `is_finite`,
  `is_normal`, `into_bytes`, `read_line`) no longer answer — code writes
  `charAt`, `charsCount`, `isNaN`, `isInfinite`, `isFinite`, `isNormal`,
  `intoBytes`, `readLine`. Nothing remains on the schedule. The bare
  snake builtins (`str_len`, `array_new`, …) stay as accepted aliases.
  The four constructor aliases (`array_new`, `map_new`, `set_new`,
  `bytes_new`) additionally warn — the checker's deprecation lint
  (W0202) names their `Type.new()` spelling, the one this section
  prefers. The checker's naming lint (W0201) warns on the underscore
  shapes this section outlaws.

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
  `pub` and qualified at the use site (`geom::Vec::scale`).

## Errors

- Error types are enums named `<Thing>Err` and travel as
  `Result[T, ThingErr]`. Data-shaped failures — bad input, truncated
  bytes, unsupported features — return `Result`; `panic` is for broken
  invariants, never for input the caller could have validated.
- Error members name the failure, not the place it was found:
  `BadSignature`, `Truncated`, `Unsupported`. Callers match on the
  member, so a message string is display text, not an API.

## Doc comments and module headers

- `///` doc comments go on `pub` items — one summary line, then the
  contract: arguments, the return, the error members, the bounds. What
  `rho doc` renders is this contract, so write it for the reader of the
  API, not the reader of the file.
- A module opens with `// name — one line.` and, when the module has
  laws worth pinning, CAPS section headers (`// GRAMMAR.`, `// STRICTNESS.`,
  `// LAW (pinned by std/tests/…)`) stating the law. Comments state law,
  not mechanics — the code shows the mechanics.

## Tests and examples

- A standard-library module's API tests live in `std/tests/<module>_api.rho`
  and cover the whole public surface plus its error paths, compiled
  through the real pipeline.
- `examples/*.rho` are the only place showcased programs live, each
  starting `// title:` and `// expect:` (plus `// expect-print:` when it
  prints). Anything the README, the site or a benchmark claims about the
  language must trace to one of these programs.

## Formatting

- `rho fmt` owns layout: width 100, one argument per line when a call
  breaks, operators at line end on wrapped chains. Never hand-wrap —
  run `rho fmt -w` before committing. A comment the formatter cannot
  place is a formatter bug: it leaves the file untouched rather than
  lose the comment.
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
- The legacy bare constructor builtins are checked by the deprecation
  lint, warning `W0202`: one warning per call site still spelling
  `array_new`/`map_new`/`set_new`/`bytes_new`, suggesting the `Type.new()`
  spelling this file prefers. Like the naming lint it never fails a
  compile — the aliases keep working, reported rather than rejected.
- The camelCase spelling of functions, methods, parameters and local
  bindings is checked by the language server's lint, warning `W0203`: a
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
  server's lint, warning `W0204`: an expression statement whose value is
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
  server's lint, warning `W0205`: `==` or `!=` whose operands are both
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
  server's lint, warning `W0206`: an assignment or `push` that puts a
  struct value into a field, element or buffer of that same object
  (`a.next = Option::Some(a);`, `a.kids.push(a);`) — a reference cycle the
  reference counter cannot free, since the object is reachable from itself
  and its strong count never reaches zero. The warning names the remedy
  for back-references: keep one side `weak` (`weak_new` to store,
  `weak_upgrade` to read), or remove the self-reference.
- The lint's edges: a chain step stays quiet (`a.next = Option::Some(b)`
  stores another object), as do a field write-back that only reads the
  receiver (`r.acc = r.acc | bit`), the `weak` spelling, a self-referential
  type definition (a `Tree` enum with `Fork(Tree[T], Tree[T])`, a
  `Json::Arr(Array[Json])` payload — a value tree cannot tie a knot
  without one of the mutating stores), and the two-step mutual cycle
  (`a.next = Some(b); b.next = Some(a);`) — that needs cross-statement
  flow the lint does not attempt; the exit-time leak check
  (`__rho_live_objects`) stays the detector for cycles the lint cannot
  see. Like the other lints it never fails a compile — the objects stay
  live, reported rather than rejected.
- Diagnostic codes are allocated in blocks, append-only per family, no
  gaps: the lexer owns `E0001`–`E0009` (top `E0009`; `E0008` inside the
  block is the phase-wide report-limit note, not a family), the parser
  owns `E0100` (one family, one code).
- The type checker owns `E0200`–`E0209` with the project driver continuing
  the block through `E0212`, and the checker's build-feature-gates family
  takes `E0213` (top `E0213`); emit owns `E0900` (the internal RC balance
  tripwire — runtime failures are wasm traps and carry no codes); the
  checker's warnings own `W0200`–`W0202` (top `W0202`), and the language
  server's lint voice continues the warnings at `W0203` (camelCase
  spelling), `W0204` (discarded results), `W0205` (float equality) and
  `W0206` (direct reference cycles).
- A new family takes the next unallocated number in its phase's block —
  never a skipped number, never a re-use; a block that fills to the next
  hundreds boundary opens the next one (`E0900` did for emit) and this
  allocation moves with it. Two census tests keep the law: the compiler's
  table, spec/overview.md's Diagnostics section and the site's spec page
  must name exactly the allocated codes, and the language server's own
  lint codes must start where the compiler's warning block ends.
- Shadowing is not a defect: an inner binding may reuse an outer name
  (`let x = 1; let x = x + 1;`), and no lint speaks against it — a
  shadow is one more immutable step in the same story, which rho's
  single-assignment habits prefer.
