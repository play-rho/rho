# COV lane findings (2026-12-15, branch `lane-cov`)

Negative-and-edge sweep of the surfaces the last two sessions landed:
collection literals, deferred initialization, function overloads,
`Bytes.new(n)` preallocation, the Bytes element write, `rho doc`, and the
editor behaviors. Method per law: write the test expected to pass first;
on failure, classify it as a real bug or a stale premise before deciding
whether it joins the suite.

**Verdict: no compiler bugs found.** 113 new compiler unit tests, 8 LSP
tests, 1 playground test, 4 CLI doc tests and 19 claimcheck probes were
added and are green; every mismatch encountered during the sweep traced to
a wrong premise in the drafted test (documented below), not to compiler
behavior. The suite totals after the sweep: compiler 2486, lsp 242,
playground 134, cli 230, all passing; `node .probe/claimcheck.mjs`
GREEN=326 RED=0.

## Verified non-bugs (stale premises, classified)

These two drafted tests failed and were investigated before being rewritten
to pin the actual law. Recorded here because both could read as bugs on a
cursory look.

1. **A `pub` overload set inside an imported module compiles cleanly.**
   - Drafted test: `overloads-edges.test.ts` "a pub overload in an imported
     module is rejected at the module's own compile" — expected E0201 from
     `compileProject` when `lib.rho` holds `pub fn mix(a: i32)` +
     `pub fn mix(a: string)`.
   - Expected vs actual: expected `result.ok === false` with E0201; actual
     `result.ok === true`, the set resolves through qualified calls,
     runs leak-free, and the `rho_abi` section exports no `mix`.
   - Classification: intended behavior, not a bug. `checkModule`
     (packages/compiler/src/checker.ts, the `pub` audit at the top and the
     overload collector's `(decl.isPub && !decl.name.includes("::"))` guard)
     keeps `pub` inert for imported modules — their names carry the
     `module::` prefix and never become ABI exports of the merged program,
     so a set there is an ordinary private set. The root file's own pub
     overload is still E0201 (pinned in the same test file), and a
     single-file `rho build`/`rho doc` of the lib still refuses it. The
     rewritten test pins the whole law: imported set compiles + runs +
     exports nothing; root set is E0201.
   - Severity if it had been real: high (ABI boundary). As-is: none.

2. **A `byte` operand to a compound Bytes element write is a type error.**
   - Drafted test: `bytes-set-edges.test.ts` "a byte-typed value rides
     masked through the compound form too" — expected `b[0] += v` with
     `v: byte` to wrap to 44 like the i32 path.
   - Expected vs actual: expected compile success; actual
     `mismatched operand types for '+': 'i32' and 'byte'`.
   - Classification: intended, consistent with the language-wide rule that
     `byte` has no arithmetic (the same rejection fires for plain
     `200byte + 100`). The compound form reads the element as `i32` and
     applies the ordinary i32 operator before the low-8-bits store, so its
     operand law is the i32 operator's law. The plain write accepts a byte
     (pinned in indexing.test.ts); only the compound operator is stricter.
     The rewritten test pins the rejection with the message.
   - Severity if it had been real: low (diagnostic quality). As-is: none.

## Premises the sweep verified as documented (highlights)

Laws from the CHANGELOG that the new tests/probes confirm hold exactly:

- `[]` is legal and context-typed everywhere (annotation, argument, return,
  no-annotation i32 default); `{}` is the empty map; the empty set has no
  brace spelling (`Set[i32] = {}` and `= []` are both pointed type errors
  naming the found type).
- Heterogeneity diagnostics are pointed: the array/set element error
  underlines the offending element, the map key error the key, the value
  error the value — through annotations, call arguments and deferred
  assignments alike (compiler spans verified; LSP ranges verified through
  didOpen and incremental didChange).
- The map key law: primitive types and Bytes (content-hashed) are keys;
  `f64`, arrays, sets, maps and tuples are refused with the
  `cannot be hashed` rule named.
- The statement law: a `{` that leads a statement or a match arm is never a
  literal — `{ 1, 2 };` dies as `expected ';' or '}'`, however
  literal-shaped the contents. The 256-token bounded scan applies in
  expression position only, and the boundary is real: a parenthesized
  126-number chain followed by `, 3` is a set literal (comma at token
  offset 254), 127 numbers is a block and a parse error (comma at 256).
  The cutoff itself is documented only in parser.ts
  (`COLLECTION_LIT_SCAN_LIMIT`), not in the CHANGELOG — the probe pair
  pins the behavior.
- Collection literals cannot be match patterns (`expected pattern`) and
  arrays are not match scrutinees (pointed type error); a brace chain in a
  header scrutinee reads as a block (brace literals stay off in headers).
- Deferred init: every negative shape refuses with the same pointed message
  (read in the non-assigning branch, nested-if one-sided paths, loop bodies
  including break-carrying and labeled-inner loops, `?` reads, closure
  captures, compound/index/field writes), positives join correctly (both
  inner arms, else-if leaves, returning branches), and a never-assigned
  heap binding of every aggregate kind exits at zero live objects.
- Overload precedence: `f(1)` with candidates `f(i32, i32)` and `f(i64)`
  resolves to the arity-1 member (20, not ambiguous) — the discriminator
  where arity-first and exact-types-first orders disagree. Unsuffixed
  literals re-infer to numbers only, never to `string`. An argument's own
  error is reported once, not once per candidate. The args-checked-exactly-
  once RC law holds under churn (500 iterations through a two-candidate
  set, exact checksum, zero live objects) — claimcheck probe
  `cov/overload/args-once-rc-churn`.
- `Bytes.new(n)`: 0, negative, 1 and 7 clamp to the plain form's behavior
  (probe `cov/bytes/new-clamp-edges`); growth from exactly n keeps earlier
  bytes; the reservation shows in no rho-visible surface (len stays 0).
- Bytes element write: the wrap law is the low-8-bits store through every
  spelling (`256 -> 0`, `300 -> 44`, `-1 -> 255`, compound `+=`/`-=`
  wrap both directions, bitwise compound forms truncate after the whole
  word, `set`/`bytes_set` agree); compound traps carry kind 1 with the
  whole `b[i]` expression as the record site; index and value expressions
  with side effects (`a.pop()`) evaluate exactly once in plain and compound
  forms, index before value.
- `rho doc`: orphan `///` runs (above externs, above private fns, at EOF)
  render nowhere and never leak onto another item; externs and imports are
  not the documented surface; the run-ending convention holds before
  structs/enums/traits; an empty unit documents just the heading;
  non-ASCII doc text renders verbatim and byte-stable across runs.
- Editor behaviors: literal diagnostic spans survive didOpen and
  incremental didChange; the constructor-sugar completion honors the shadow
  law across edits (renaming the shadowing local away brings the sugar
  back); the missing-import quick-fix keeps a collection-literal argument
  intact through the qualified-use rewrite, and the repaired project
  compiles.

## Fuzz grammar addition

`.probe/fuzz.mjs` gained `genCollectionLiteralProgram` (gen-mode weight
0.15–0.20, taken from the classic soup): annotated/unannotated array
literals, nested rows, `[]` under an annotation, map literals over one
legal key type with last-wins duplicate keys, set literals with dedup and
the one-element trailing comma, the four constructor spellings with a
runtime `Bytes.new(n)` count, statement-leading brace blocks, and
block-with-tail — with an exact JS mirror of `main()`. 200-seed gen sweep
plus a 40-seed all-mode sweep pass (one early failure was a generator
bug — the mirror consumed the PRNG twice for the same emitted constant —
not a compiler bug).

## Files added or extended

- packages/compiler/test/collection-literal-edges.test.ts (36 tests)
- packages/compiler/test/deferred-init-edges.test.ts (30 tests)
- packages/compiler/test/overloads-edges.test.ts (19 tests)
- packages/compiler/test/bytes-prealloc-edges.test.ts (13 tests)
- packages/compiler/test/bytes-set-edges.test.ts (15 tests)
- packages/lsp/test/literal-edges.test.ts (8 tests)
- packages/playground/test/fixes.test.ts (+1 test)
- packages/cli/test/doc.test.mjs (+4 tests)
- .probe/claimcheck.mjs (+19 `cov/*` probes, plus the `scanSrc` helper)
- .probe/fuzz.mjs (+genCollectionLiteralProgram, dispatch weight, header)

Nothing was committed; the worktree stays uncommitted on `lane-cov`.
