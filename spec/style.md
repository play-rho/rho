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
  `array_new`-family builtins, which remain accepted aliases).
- Legacy spellings scheduled for the camelCase rename (the standard
  library still answers them): `char_at`, `chars_count`, `is_nan`,
  `is_infinite`, `into_bytes`. New code writes the camelCase form once
  it lands; the rename is the rename lane's, not each caller's.

## Files and imports

- One module per file. Project files import each other by relative
  path; the toolchain's library imports as `import "std/<name>";`.
  Relative is yours, `std/` is the toolchain's — a project's own
  `json.rho` never collides with the standard library's.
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

## Enforcement

- Formatting is enforced mechanically (`rho fmt --check` and the test
  suites that re-format every example).
- Naming is convention in 0.1.x: the compiler does not yet warn when a
  function is written `char_at`-style or a type is written `SCREAMING`.
  A `W`-family naming lint (camelCase functions and locals, PascalCase
  types and enum members, lower-case file stems) is planned; this
  section says so only until that lint lands, and the lint's warning
  will cite this file's rules.
