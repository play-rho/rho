# COV2 lane — measurement-driven coverage deepening (2026-12-15)

Worktree: `/tmp/rho-lane-cov2`, branch `lane-cov2` at master `83db5001`. Tests and
probes only; no `src/` file touched. One compiler-visible lsp bug found, pinned as
a skipped repro, reported below, NOT fixed.

## Verification status (end of lane)

- `pnpm build` exit 0; `pnpm test` exit 0.
- `node .probe/claimcheck.mjs`: GREEN=342 RED=0 (baseline GREEN=330; +12 COV2 probes).
- `node .probe/fuzz.mjs` (default seeds): FUZZ OK — 4000 seeds, mirror-checked 207
  (baseline 107), formatter structural 4335 (baseline 2701), semantic oracle 1932
  compared / 969 skipped (baseline 1536 compared / 1354 skipped).

## Gap inventory — verified-current vs already-fixed

### 1. Fuzz grammar breadth — PARTIALLY already-fixed, three forms missing, now added

Already generated at baseline (verified against `.probe/fuzz.mjs`): collection
literals incl. `Bytes.new(n)` and `Type.new()` sugar (`genCollectionLiteralProgram`,
previous lane), indexing sugar `a[i]`/`a[i] = v` (`genBoundsProgram`), `b.set`,
compound assignment (`+=`, `-=` in the classic soup, `p1 += p2` with an `Add`
impl), `?` (`genQuestionProgram`), dyn Trait (`genClassicProgram` shapes arm),
imports/multi-file (`genMulti`), plus match/generics/weak/bytes/capture/string/
cast/char/pubExport/tuple focused generators.

Missing and added this lane (each carries a JS mirror of `main()` via `expect`,
so every generated program of the shape is value-pinned, not just crash-pinned):

- `genDeferredInitProgram` — `let x: T;` declare-then-assign: straight line,
  both-branch join, `let mut` reassigned, loop-body assignment read inside the
  body, a returning branch contributing nothing to the join, heap-typed
  (string/Array) null slots, closure capture AFTER the assignment.
- `genLabeledLoopProgram` — `break outer` from a nested `for` at a data-dependent
  point, `continue rows` skipping an iteration, a labeled `while` with both
  `continue top` and `break top`, sibling loops sharing a label name.
- `genOverloadProgram` — overload sets resolved by arity, exact parameter types
  (i32 vs string), a cast steering to the i64 member, an array literal
  re-inferring under `Array[i32]`, suffixed byte/i64 same-arity literals. Member
  bodies return distinct value bands so the mirror pins WHICH member resolved.
  The ambiguous/refusal shapes stay out of the compilable grammar on purpose
  (the claimcheck DIAG probes own them).

Weight slice rebalanced in `genProgram` (classic 0.15→0.13; mid-weight focused
shapes cede the rest); header comment updated. Weights: deferred-init 0.04,
labels 0.05, overload 0.06.

### 2. Formatter semantics — already-fixed for single files, multi-file was NOT covered

The run-based semantic oracle exists since `deb894db`/`ef93b3d1`
(`checkFormatterSemantics`: format → compile → run → same stdout + `main()`
value + zero-leak law) plus the AST-equality structural oracle
(`checkFormatter`, fmt∘fmt idempotence, comment-count law). Skips are counted
honestly. Examples/ are run with expected outputs by `tools/examples.test.mjs`
and checked to be in formatted form, so their round-trip is trivially pinned.

Genuinely missing: **multi-file mode never formatted at all** — no structural
oracle on generated project files, and the semantic rerun was skipped with
"the formatted rerun would need the whole project, not one file". Fixed:

- `genMulti` now sprinkles comments into files (the never-lose-a-comment law
  applies to every file of a project; unplaceable comments keep the source
  untouched, which the structural oracle asserts).
- The multi branch now runs `checkFormatter` on every file and, when formatting
  changed any file, recompiles the WHOLE project from the formatted table and
  compares stdout + `main()` against the original run
  (`checkFormatterSemantics`-equivalent at project level).

Note: every generated multi project changes under formatting (the printer
inserts a blank line between the import block and the following `fn`), so the
project-level rerun really executes. Result: multi went from 100% skipped to
100% compared (1200/1200 in the dedicated run; the full run's summary shows
multi-file skips 0).

### 3. Spans/LSP — collection literals were covered; labels, overload failures and the compound read were NOT

Already covered at baseline: collection literal error spans across didOpen AND
didChange (`literal-edges.test.ts` + "LSP collection literal diagnostics" in
`lsp.test.ts`), the deferred-init use-before-assignment published diagnostic
(line check), deferred-init hovers (the whole "LSP deferred initialization
awareness" suite), overload hover/completion/rename on VALID sets.

Added `packages/lsp/test/labels-overloads-edges.test.ts` (12 tests), each pinning
the published range's exact source text:

- labels: unresolved `break`/`continue` label (span over the name, message
  names the `label: while` spelling), duplicate nested label (span over the
  inner name, not the outer), a label not followed by a loop (the span is the
  `:` — the position where the loop keyword was expected), and the
  span-tracks-the-moved-line didChange case.
- overloads: ambiguous unsuffixed literal call (span over the whole call),
  empty `[]` between two array-typed members (span over `f([])`), an argument
  no member accepts (span over the argument `3i64`), same-params redefinition,
  generic-fn-cannot-join, `pub fn`-cannot-join (all three span the second
  declaration's name).
- deferred init: the compound-read error (`cannot += 'x'`) spans the target
  name on its own line.

Also added: playground `core.test.ts` (+2) — deferred-read error line/span and
ambiguous-call line/span through `runProgram` (the page-level diagnostic path);
vscode `server.test.mjs` (+1) — the ambiguous-overload diagnostic flowing
through the REAL spawned `rho-lsp` stdio server with its exact range
(line 2, chars 19–23).

### 4. ABI-consumer / d.ts — positives were covered; rich real exports, externs-only libraries and negative tsc were NOT

Already covered at baseline: byte-identical regenerations, pinned scalar text,
tsc --strict accepting the file, RhoImports pointer law, char row, skipped
exports (synthetic section), main-only module (header only), no-rho_abi
(→ undefined), module-name header, library module with pub fns.

Host error paths were ALL already covered (verified, nothing added):
`RhoAbiMismatch` exact-message with a patched version byte
(`lower-edges.test.ts`), `RhoOOM` in hook mode (`e2e.test.ts` + cli
`build.test.mjs`), `RhoExit` code+message (`e2e.test.ts`, `extern.test.ts`),
missing-import rejection naming the pair (`extern.test.ts` "the host rejects a
module its imports do not cover").

Added to `dts.test.ts` (+3):

- Real pub exports over every rich row: `string→string`, `Bytes→Uint8Array`,
  `Array[byte]→Uint8Array`, `i64→bigint` (only a synthetic STRING kind was
  pinned before; the real `Bytes`/`Array[byte]` spellings were not).
- A library module with externs but no main: both sides declared, exports
  before the `RhoImports` interface, i64 riding bigint on both sides.
- A NEGATIVE tsc case: a consumer passing a bigint into an i32 row and a
  number into an i64 row must FAIL `tsc --strict` with TS2345 in both spots,
  while the well-typed consumer passes — proving the number/bigint split is an
  enforced contract, not decoration.

### 5. claimcheck DIAG probes — deferred/collection negatives existed; overload ambiguity, closure-capture, labels and literal-row mismatches did NOT

Already pinned by the previous lane's COV block: `defer/*` (use-before-assign,
one-sided if join, while-body, double-init, compound-is-a-read, nested if,
break path, read-through-`?`), `cov/lit/*` (empty-set law, statement-brace,
scan-256 both sides, unhashable key, array scrutinee), `cov/overload/*`
(two POSITIVES: arity-first, args-once RC churn), `cov/bytes/*`, `cov/defer`
heap-exit and `?`-assign positives.

Added 12 `cov2/*` probes (all compiler-diagnosed today, no src change):

- `cov2/overload/unsuffixed-literal-ambiguous`, `cov2/overload/empty-literal-ambiguous`
  (the literal re-inference law's two named ambiguity consequences),
  `cov2/overload/same-params-redefinition`.
- `cov2/defer/closure-capture-unassigned` (capture at creation is the read).
- `cov2/label/break-unresolved`, `cov2/label/continue-unresolved`,
  `cov2/label/duplicate-nested` DIAGs + `cov2/label/sibling-names-reuse-runs`
  positive (sibling reuse is a law, so its probe belongs beside the refusal).
- `cov2/lit/array-element-mismatch`, `cov2/lit/map-key-mismatch`,
  `cov2/lit/map-value-mismatch`, `cov2/lit/set-element-mismatch` (each slot
  names its row).

### 6. pnpm coverage — weakest non-trivial files, tested where behavior-visible

Own-suite ranking (foreign-suite noise excluded):

| file | suite | before | after | action |
| --- | --- | --- | --- | --- |
| `packages/compiler/src/bulkfill.ts` | compiler | 86% (48 lines) | 96.5% (12 lines) | new `bulkfill-edges.test.ts`, 9 tests |
| `packages/lsp/src/analysis.ts` | lsp | 89.3% (383 lines) | 91.0% | new `highlight-edges.test.ts`, 3 tests + 1 skipped repro |
| `packages/lsp/src/manifest.ts` | lsp | 84.6% (26 lines) | — | not attempted (time-boxed) |
| `packages/playground/src/download.ts` | playground | 56.3% (7 lines) | — | REFUSED, see below |
| `packages/cli/src/*` | cli | 96–100% | — | nothing to do |

bulkfill additions (all behavior-visible fire/refuse pins in the IR the pass
rewrites, plus run-value + leak checks): the uniform-byte law per slot width
(i64 zero fires `__rho_array_fill_new8`, i64 `1` refuses, f64 `0.0` fires,
f64 `1.5` refuses, f32 `0.0` fires the 4-byte helper, byte takes any constant
with the low-byte law), the step spelled `1 + i` firing vs `i + 2` refusing,
the counter's zero riding a write-once copy chain and firing, and a firing fill
sharing its function with structs/enums/closures/dyn boxes/multi-piece concat
(the dead-counter read walk crosses every instruction kind). One measurement
note: a literal loop bound never reaches this pass (the unroll rewrites it
first) — the tests use a parameter bound, the same shape the claimcheck
`opt/bulkfill-fires` probe pins.

Refusals with evidence:

- `packages/playground/src/download.ts` (56%): the uncovered lines are
  `downloadBlob`'s DOM dance (`document.createElement`, `URL.createObjectURL`,
  the revoke timeout). The module's own docstring says "Browser only"; a Node
  test would be a DOM shim testing the shim. The behavior IS exercised by the
  site suite's real-browser tests (`packages/site/test/browser.mjs` runs the
  pages headless). Lines-for-lines' sake refused.
- `packages/cli/src/*`: already 96–100% in its own suite; no branch worth a
  synthetic test.
- Remaining bulkfill 12 lines: the `constOf` loop-exhaust guard (needs a
  write-once copy CYCLE, unreachable through the checker's use-before-assign
  rules) and a few sub-arms of the f32/i64 byte readers — defensive, refused.

## Compiler/lsp bug found (NOT fixed — for the fixing lane)

**Interpolation reads drop out of the lsp occurrence index** —
`packages/lsp/src/analysis.ts` (the occurrence walk feeding
`documentHighlightsAt`, rename and references; the `collectKindsInExpr`
`InterpStringExpr` arm at ~line 4314 collects the parts, but the read
REGISTRATION side never records a use of a binding inside `${...}`).

Repro (pinned as `describe.skip` in
`packages/lsp/test/highlight-edges.test.ts` — unskip when fixed):

```rho
struct P { x: i32 }
fn main() -> i32 {
  let mut x = 1;
  let z = "v=${x}";
  x += z.len();
  0
}
```

- documentHighlight at the `x` declaration returns 5 of 6 occurrences; the
  `${x}` read is absent (expected `x:R` between the other reads).
- rename `x`→`xx` emits 5 of 6 edits; the string keeps `"v=${x}"`.
- The renamed text FAILS the real checker: `undefined variable 'x'` — so
  rename across an interpolation hands the user a broken program.
- every other occurrence kind tested renames/highlights correctly (unary,
  binary, struct-literal field value, call args, `?` chain, cast, guard,
  variant payload, closure params).

Suggested fix direction: the read-pairing walk should descend into
`InterpStringExpr` parts (mirroring `collectKindsInExpr`'s arm), so the
occurrence index gains the interpolation use for highlight, rename and
references together.

## Tests added per package (before → after)

| package | before | after | delta | files |
| --- | --- | --- | --- | --- |
| compiler | 2497 | 2509 | +12 | `test/dts.test.ts` (+3), `test/bulkfill-edges.test.ts` (new, 9) |
| lsp | 249 | 264 | +15 | `test/labels-overloads-edges.test.ts` (new, 12), `test/highlight-edges.test.ts` (new, 3 active + 1 skipped repro suite) |
| vscode | 91 (1 skipped) | 92 (1 skipped) | +1 | `test/server.test.mjs` |
| playground | 135 | 137 | +2 | `test/core.test.ts` |
| cli | 230 | 230 | 0 | — |
| site | 35 | 35 | 0 | — |

Probe/tool changes: `.probe/fuzz.mjs` (3 generators + multi-file formatter
oracle), `.probe/claimcheck.mjs` (12 `cov2/*` probes; GREEN 330 → 342).

## Verification log

- Baseline: build 0, tests all-pass, claimcheck GREEN=330, fuzz OK (4000 seeds).
- After changes: build 0, tests all-pass (counts above), claimcheck GREEN=342
  RED=0, fuzz OK — 4000 seeds, 207 mirror-checked, 0 abandoned, formatter
  4335 structural / 1932 semantic-compared.
