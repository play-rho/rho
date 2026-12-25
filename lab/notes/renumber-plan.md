# The diagnostics renumber — the 0.1.0 cleanup, measured on this tree

Rewritten 2026-12-26 against master at `7aecf06fc`, restated for the tree the
diagnostics renumber merge landed. This
replaces the earlier preparation plan: the machinery below is unchanged and still
valid, but the tree moved (89 codes now, new blast-radius numbers, one stale
metadata field), so the plan is restated for the tree as it stands.

## 1. Where the codes live

- **The registry**: `packages/compiler/src/diagnostics.ts` — `DIAGNOSTIC_CODES`
  (89 rows: code, name, phase, family, summary/cause/fix/example, repro) and
  `DIAGNOSTIC_BLOCKS` (7 blocks with purpose/next/reserved). Re-exported from
  `packages/compiler/src/index.ts`. Every E/W code in the compiler is defined
  here; there is no second registry.
- **Raise sites**: mostly `packages/compiler/src/checker/*.ts` and `project.ts`
  (`checker/builtin-calls.ts`, `checker/impls.ts`, `checker/mono.ts`,
  `checker/methods.ts`, `checker/items.ts`, `checker/patterns.ts`,
  `checker/signatures.ts`, `checker/statements.ts`, `checker/const-args.ts` are
  the biggest); the language server's lint voice raises in
  `packages/lsp/src/analysis/{lints,fixes,doc}.ts` and `analysisJob.ts`; the
  server's size skip is `packages/lsp/src/handlers.ts` (`DOCUMENT_TOO_LARGE_CODE`
  = the `W0214` literal).
- **Generated surfaces**: `docs/errors.md` (rendered by `tools/gen-errors-page.mjs`
  from the registry; freshness-pinned by `tools/errors-page.test.mjs`) and the
  site's errors-page code index (one row per code, generated at build by
  `packages/site/prepare.mjs` from the same registry).
- **Hand-pinned prose surfaces**: `spec/internals/diagnostics.md` and
  `packages/site/src/spec/index.html` — the compiler's census holds both to
  exactly the allocated set (`diagnostics-codes.test.ts`).
- **Runtime link**: `errorsAnchor(code)` in the registry builds
  `docs/errors.md#<code>`; `rho check` prints it, `rho --explain` prints the
  row, the LSP attaches it to every published diagnostic. All three read the
  code at runtime — no literals to move there beyond the ones the codemod
  rewrites.

## 2. The census as of this tree

- **Totals**: 89 allocated codes — 71 E (E0001–E0011 lexer, E0100 parser,
  E0200–E0256 checker/driver, E0900–E0901 emit internals) and 18 W
  (W0200–W0217).
- **Dead codes: 0.** The compiler suite is green (6084 pass / 0 fail), including
  the census: every registry row's reproducer compiles and raises exactly its
  code, the compiled surface (compiler dist + `packages/lsp/dist/src`) emits
  exactly the registry set, and every one of the 89 codes has a `docs/errors.md`
  entry (generated, 89 anchors), spec references, site references and test
  references. **The migration map's DELETED column is empty** — nothing to
  retire; the cleanup is purely renumbering.
- **Numeric gaps: 0.** Every landed block is contiguous (E0001–E0011,
  E0200–E0256, E0900–E0901, W0200–W0217), the census pins each block's next
  pointer to its first free slot, and no number is duplicated or reused.
  Collisions: 0.
- **The real defect is placement, not gaps**: 57 codes share one E02xx block
  across four voices (checker, project driver, build/capability gates,
  link/extern/async surfaces), and six capability/feature-gate codes (E0213,
  E0235, E0238, E0239, E0253, E0256) sit in E02xx while the policy text reserves
  E03xx for exactly that design. The W block interleaves four voices out of
  order (server lints W0202–W0205 land inside the checker's run).
- **Ghost literals**: none that matter. The only non-registry E/W literals in
  the tree are the blocks' next pointers (E0012, E0101, E0257, E0902, W0218 in
  the registry and the generated page), the renumber machinery's own fixtures
  (E0299, E0999) and its future-block data (E0300–E0306).

## 3. The final numbering (after the apply)

```
E0001–E0011  lexer (KEPT verbatim; E0008 stays phase-wide in its block slot)
E0100        parser (KEPT)
E0200–E0250  the checker/driver recluster, dense, 8 groups:
             1 driver & imports        E0200–E0204
             2 type core               E0205–E0208
             3 statements/patterns/
               data-shape laws         E0209–E0217
             4 calls, inference,
               generics                E0218–E0224
             5 traits & impls          E0225–E0230
             6 the export surface      E0231–E0234
             8 comptime & build        E0235–E0238
             9 link, extern marks,
               worker, async,
               real-time               E0239–E0250
E0300–E0305  capabilities/features/host gates (cluster 7 moves out of E02xx;
             the E03 block un-reserves)
E04xx        still reserved, untouched
E0900–E0901  emit internals (KEPT)
W0200–W0217  re-voiced in place, dense, 4 voices:
             checker warnings          W0200–W0207
             doc & style lints
             (rho lint)                W0208–W0211
             server lints              W0212–W0216
             driver lint               W0217
Next pointers after the apply: E02 -> E0251, E03 -> E0306 (was reserved),
W02 -> W0218; E00 -> E0012, E01 -> E0101, E09 -> E0902 unchanged.
```

## 4. The migration map

69 codes move, 20 keep their slot, 0 are deleted. The mapping is the committed
data in `tools/renumber-map.json` (regenerate with `node tools/renumber-map.mjs`
— see step 1: the committed artifacts are stale by one cosmetic field, the
old→new pairs are exact). The full table; `refs` = code literals outside the
registry (total / files), `tests` = test files mentioning it, `src` = the two
busiest source files carrying the literal (raises + law comments, orientation
only — the registry row is the definition site for every code):

| old | new | name | family (phase) | refs | tests | src |
|---|---|---|---|---|---|---|
| E0001 | kept | unterminated-block-comment | comment scanning (lexer) | 38/15f | 5 | lexer.ts, parser.ts |
| E0002 | kept | bad-radix-literal | radix literals (lexer) | 31/11f | 3 | lexer.ts |
| E0003 | kept | float-exponent-empty | float literals (lexer) | 20/11f | 3 | lexer.ts |
| E0004 | kept | unknown-literal-suffix | literal suffixes (lexer) | 19/11f | 3 | lexer.ts |
| E0005 | kept | bad-string-escape | string escapes (lexer) | 47/12f | 2 | lexer.ts |
| E0006 | kept | unterminated-string | string literals (lexer) | 29/13f | 3 | lexer.ts, parser.ts |
| E0007 | kept | bad-char-literal | character literals (lexer) | 27/10f | 2 | lexer.ts |
| E0008 | kept | report-truncated | report limit (lexer) | 74/18f | 8 | span.ts |
| E0009 | kept | unknown-character | unknown characters (lexer) | 26/13f | 4 | lexer.ts, parser.ts |
| E0010 | kept | double-colon-separator | path separators (lexer) | 32/18f | 2 | lexer.ts, project.ts |
| E0011 | kept | raw-string-layout | raw string literals (lexer) | 41/13f | 3 | lexer.ts |
| E0100 | kept | syntax-error | syntax (parser) | 196/52f | 38 | parser.ts |
| E0200 | E0205 | type-error | types & bindings (fallback) | 431/114f | 66 | ast.ts, checker/blocks.ts |
| E0201 | E0206 | export-boundary | export boundary | 63/34f | 12 | abi.ts, checker/defaults.ts |
| E0202 | E0207 | extern-boundary | extern boundary | 60/27f | 9 | abi.ts, checker/dynamic.ts |
| E0203 | E0209 | use-before-init | deferred init | 25/14f | 3 | checker/env.ts, checker/methods.ts |
| E0204 | E0210 | match-pattern-error | match & patterns | 103/25f | 12 | checker/blocks.ts, checker/patterns.ts |
| E0205 | E0218 | call-mismatch | calls & overloads | 291/58f | 32 | checker/async.ts, checker/builtin-calls.ts |
| E0206 | E0225 | trait-impl-error | traits, impls & methods | 328/56f | 27 | checker/assoc.ts, checker/calls.ts |
| E0207 | E0219 | inference-failure | type inference | 54/25f | 7 | checker/expressions.ts, checker/genmethods.ts |
| E0208 | E0223 | closure-capture-error | closures & captures | 64/29f | 11 | checker/closure-infer.ts, checker/closures.ts |
| E0209 | E0200 | module-path-error | modules & paths | 19/12f | 2 | checker/expressions.ts, checker/items.ts |
| E0210 | E0201 | import-path-rule | import paths & module names | 33/17f | 4 | checker/naming-lints.ts, project.ts |
| E0211 | E0202 | unresolved-import | unresolved imports | 35/19f | 10 | project.ts |
| E0212 | E0203 | ambiguous-import | ambiguous imports | 25/13f | 4 | project.ts |
| E0213 | E0300 | feature-disabled | build feature gates | 133/63f | 17 | builtins-doc.ts, capabilities.ts |
| E0214 | kept | value-type-placement | value-type placements | 118/37f | 13 | abi.ts, checker/builtin-calls.ts |
| E0215 | kept | fixed-array-index | fixed-array indexing | 53/22f | 5 | builtins-doc.ts, checker/indexing.ts |
| E0216 | kept | slice-law | slice laws | 163/42f | 12 | builtins-doc.ts, checker/closures.ts |
| E0217 | E0211 | const-law | top-level constants | 71/19f | 3 | checker/const-fold.ts, checker/methods.ts |
| E0218 | E0212 | mut-self-law | the one mutability law | 120/33f | 13 | checker/env.ts, checker/genmethods.ts |
| E0219 | E0226 | from-conversion-impl | the conversion impls (From, TryFrom) | 49/12f | 3 | checker/impls.ts |
| E0220 | kept | explicit-type-arguments | explicit type arguments | 89/31f | 10 | checker/builtin-calls.ts, checker/expressions.ts |
| E0221 | E0227 | drop-impl-law | the drop hook (`impl Drop`) | 42/15f | 3 | checker/impls.ts, types.ts |
| E0222 | E0228 | trait-impl-extra-method | trait impl membership | 31/18f | 5 | checker/genmethods.ts, checker/impls.ts |
| E0223 | E0217 | inline-enum-placement | inline enums | 52/29f | 17 | checker/items.ts, checker/signatures.ts |
| E0224 | E0204 | import-file-spelling | import file spellings | 30/17f | 6 | project.ts |
| E0225 | E0231 | export-attribute | the #[export] attribute | 72/22f | 8 | checker/impls.ts, checker/items.ts |
| E0226 | E0232 | export-name-collision | export names | 38/16f | 5 | checker/impls.ts, checker/mono.ts |
| E0227 | E0233 | export-closure-privacy | the export closure (privacy) | 46/18f | 5 | checker/core.ts, checker/items.ts |
| E0228 | E0234 | export-closure-boundary | the export closure (the boundary) | 65/23f | 9 | abi.ts, checker/items.ts |
| E0229 | E0221 | generic-declaration-error | generic declarations & methods | 55/19f | 5 | checker/genmethods.ts, checker/impls.ts |
| E0230 | E0222 | closure-inference | closure inference | 48/18f | 5 | checker/closure-infer.ts, checker/closures.ts |
| E0231 | E0213 | key-type-law | Map/Set key types | 43/18f | 7 | checker/core.ts, checker/items.ts |
| E0232 | E0224 | collection-type-info | collection construction without type information | 39/14f | 4 | checker/builtin-calls.ts, checker/literals.ts |
| E0233 | E0235 | build-define-mismatch | build-time constant overrides | 46/24f | 6 | checker/builddefine.ts, checker/core.ts |
| E0234 | E0208 | float-literal-fit | float literal fit | 34/15f | 5 | checker/expressions.ts, checker/types.ts |
| E0235 | E0301 | panic-hook-intrinsic-only | the panic hook's registration surface | 27/14f | 4 | builtins-doc.ts, checker/builtin-calls.ts |
| E0236 | E0229 | unbound-associated-member | associated types and consts | 55/15f | 4 | checker/assoc.ts, checker/impls.ts |
| E0237 | E0230 | impl-ownership-error | impl ownership & extension methods | 31/12f | 4 | checker/impls.ts |
| E0238 | E0302 | host-surface | the host surface's wasi-tier gate | 47/24f | 5 | capabilities.ts, checker.ts |
| E0239 | E0303 | target-arm-coverage | target arm coverage (driver) | 44/21f | 5 | ast.ts, checker/calls.ts |
| E0240 | E0236 | comptime-eval | the comptime evaluation law | 79/23f | 4 | checker.ts, checker/comptime.ts |
| E0241 | E0239 | binary-dependency-link | binary dependency link surfaces | 35/16f | 5 | checker.ts, checker/calls.ts |
| E0242 | E0240 | lib-instantiate-key | [lib.instantiate] instantiation lists | 28/12f | 3 | checker/mono.ts |
| E0243 | E0241 | link-door-boundary | the link door boundary | 23/12f | 3 | checker/mono.ts |
| E0244 | E0237 | const-generic-argument | const generic arguments | 119/20f | 6 | checker/const-args.ts, checker/impls.ts |
| E0245 | E0242 | real-time-allocation | the real-time allocation law | 35/15f | 3 | ast.ts, checker/realtime.ts |
| E0246 | E0243 | throws-result-wrap | the throws extern's Result wrap | 29/15f | 4 | checker/mono.ts |
| E0247 | E0244 | throws-optional-extern | the throws extern (optional dispatch) | 18/9f | 1 | checker/mono.ts |
| E0248 | E0245 | throws-unit-return | the throws extern (unit return) | 27/13f | 3 | checker/mono.ts |
| E0249 | E0246 | fn-value-position | the fn-value boundary | 34/15f | 3 | ast.ts, checker/mono.ts |
| E0250 | E0247 | fn-invoke-set | the fn invoke set | 33/16f | 4 | checker/signatures.ts, lower/functions.ts |
| E0251 | E0238 | layout-constant-shape | the layout constants (sizeOf/alignOf/offsetOf) | 37/16f | 5 | checker/builtin-calls.ts, checker/impls.ts |
| E0252 | E0248 | worker-export-required-extern | the worker export's module law | 35/18f | 4 | checker/mono.ts, ir.ts |
| E0253 | E0304 | handle-capability | the handle capability law | 46/19f | 5 | checker/clone.ts, checker/dynamic.ts |
| E0254 | E0249 | extern-class-member | the extern class member law | 21/11f | 2 | checker/extern-class.ts, checker/methods.ts |
| E0255 | E0250 | async-mark-law | the async marks' laws | 43/15f | 5 | checker/async.ts, checker/mono.ts |
| E0256 | E0305 | shared-region-contract | the shared region's build contract | 47/17f | 5 | capabilities.ts, index.ts |
| E0900 | kept | rc-balance-tripwire | RC balance tripwire (emit) | 60/18f | 6 | index.ts, lower/binary.ts |
| E0901 | kept | unwind-pad-verification | unwind landing pad verification (emit) | 34/13f | 4 | index.ts |
| W0200 | kept | checker-warning | warnings (fallback) | 47/21f | 10 | checker/core.ts, lsp/analysis/lints.ts |
| W0201 | kept | naming-style | naming style | 81/33f | 18 | checker/env.ts, checker/naming-lints.ts |
| W0202 | W0212 | camelcase-law | camelCase law (server) | 53/19f | 8 | lsp/analysis/fixes.ts, lsp/analysis/lints.ts |
| W0203 | W0213 | discarded-result | discarded statement values (server) | 39/17f | 6 | lsp/analysis/doc.ts, lsp/analysis/lints.ts |
| W0204 | W0214 | float-equality | float equality (server) | 35/17f | 6 | lsp/analysis/doc.ts, lsp/analysis/lints.ts |
| W0205 | W0215 | reference-cycle | reference cycles (server) | 40/19f | 6 | checker/naming-lints.ts, lsp/analysis/doc.ts |
| W0206 | W0202 | struct-reference-cycle | struct reference cycles | 46/23f | 8 | checker/env.ts, checker/naming-lints.ts |
| W0207 | W0208 | missing-doc | missing doc paragraphs (rho lint) | 49/21f | 9 | lints.ts, project.ts |
| W0208 | W0209 | missing-module-example | module example coverage (rho lint) | 65/21f | 8 | lints.ts, project.ts |
| W0209 | W0210 | manual-index-loop | manual index loops (rho lint) | 76/24f | 9 | lints.ts |
| W0210 | W0217 | module-shadowing | module shadowing (driver) | 32/15f | 6 | project.ts |
| W0211 | W0203 | redundant-widening-cast | redundant widening casts | 48/21f | 7 | checker/records.ts, checker/types.ts |
| W0212 | W0211 | manual-unwrap-or | manual unwrap-or matches (rho lint) | 47/19f | 8 | checker/patterns.ts, checker/records.ts |
| W0213 | W0204 | unknown-build-define | unknown build-time overrides | 41/23f | 5 | checker/builddefine.ts, checker/core.ts |
| W0214 | W0216 | document-too-large | oversized document (server) | 44/19f | 6 | lsp/handlers.ts (raise), lsp/server.ts |
| W0215 | W0205 | worker-export-prints | the worker export's discarded output | 35/19f | 6 | checker.ts, checker/realtime.ts |
| W0216 | W0206 | future-never-awaited | unawaited futures | 25/15f | 5 | checker/async.ts |
| W0217 | W0207 | qualified-builtin-constructor | redundant qualified constructors | 63/20f | 5 | checker/core.ts, checker/env.ts |

No code maps to DELETED. Every "kept" slot stays on its number; everything else
moves exactly as the table says. The map is single-pass with no cascades — the
applier rewrites in one pass with token-boundary matching (`E0206` but not
`E02060` or `XW0217`; `docs/errors.md#E0236` anchors rewrite too).

## 5. The blast radius (measured on this tree, fresh map)

`node tools/renumber-apply.mjs --dry` (after step 1 below) plans:

- **The mechanical rewrite: 296 files carrying 3194 moved-code literals, plus
  the registry itself** (141 renamed literals inside `diagnostics.ts` including
  its header prose and `DIAGNOSTIC_BLOCKS`' purposes; the applier also re-sorts
  the rows ascending by new code). Largest single files:
  - `docs/errors.md` 343 (token-rewritten in place, then regenerated from the
    renumbered registry — never hand-edited),
  - `packages/compiler/test/diagnostics-quality.test.ts` 120,
  - `packages/compiler/src/checker/builtin-calls.ts` 111,
  - `packages/compiler/src/checker/impls.ts` 99, `checker/mono.ts` 89,
  - `packages/compiler/test/diagnostics-negative.test.ts` 79,
  - `checker/methods.ts` 73, `test/diagnostics-codes.test.ts` 67,
  - `checker/items.ts` 59, `packages/lsp/test/lints-inlays.test.ts` 56,
  - `test/diagnostics-law.test.ts` 53, `test/checker.test.ts` 47,
  - `spec/reference/generics.md` 41, and `checker/const-args.ts`,
    `checker/patterns.ts`, `checker/signatures.ts`, `checker/statements.ts`,
    `project.ts` at ~40 each.
  By area: packages/compiler 151 files / 2087 literals, docs/errors.md 343,
  packages/lsp 17 / 169, packages/cli 37 / 164, spec/reference 8 / 96,
  packages/std 4 / 49 (incl. `lint-keeps.toml`), packages/site 12 / 39,
  packages/vscode 7 / 38, spec/internals 4 / 29, spec/style.md 27, and long
  tails into the bundler plugins (esbuild/vite/webpack), register hooks,
  runtime worker, playground, rho-libs lint-keeps, examples, README,
  `.github/workflows/release.yml` (2), demo/README, tests/syntax.
- **Hand-pinned prose surfaces — counted, NOT rewritten by the codemod; the
  human edits re-voice them**:
  - `packages/site/src/spec/index.html`: 192 code literals total (89 distinct),
    of which 147 move.
  - `spec/internals/diagnostics.md`: 145 total (89 distinct), of which 116 move.
  Both fail the census loudly (`documents exactly the allocated set`) until
  re-edited.
- **Content edits the apply pass owns** (the codemod prints this checklist):
  1. `DIAGNOSTIC_BLOCKS`: E02's purpose/next → `E0251`; un-reserve E03
     (purpose + next `E0306`); W02's purpose re-voiced for the four-voice
     order; E00's block note relabeled (`E0008`'s slot vs its phase-wide law).
  2. The registry header's allocation-policy comment and `spec/overview.md`'s
     Diagnostics mirror (mechanically renumbered by the codemod; re-read for
     wording — E02xx no longer runs "through E0256").
  3. `packages/compiler/test/diagnostics-codes.test.ts`: the contiguity loops
     pin `E0200..E0256` / `W0200..W0217` — retarget to `E0200..E0250` +
     `E0300..E0305`, and its ~50-line per-code comment block re-voices to the
     new numbering.
  4. The two hand-pinned surfaces (counts above).
  5. The stale next-pointer `E0257`: 6 occurrences in prose today
     (`docs/RELEASE-READINESS.md`, `docs/errors.md` (regenerates),
     `diagnostics.ts`, `diagnostics-codes.test.ts` x1,
     `diagnostics-law.test.ts` x2); sweep the non-generated ones.
  6. `docs/RELEASE-READINESS.md` gate C2's row carries the stale blast-radius
     numbers (297 files / 3339 literals) — update to these numbers and retire
     the row once applied.
- **The machinery's own disposition** (missed by the earlier plan):
  `tools/renumber.test.mjs` computes the map from the live registry at module
  load, so on an applied tree the file fails to load and the fast suite goes
  red permanently. After the apply lands green, **delete the five machinery
  files** (`tools/renumber-map.mjs`, `tools/renumber-map.json`,
  `tools/renumber-map-preview.md`, `tools/renumber-apply.mjs`,
  `tools/renumber.test.mjs`) — the tree's permanent laws live in the census
  (`diagnostics-codes.test.ts`), the errors-page pin (`tools/errors-page.test.mjs`)
  and this document. Nothing else imports the machinery.
- **Excluded outright by the codemod**: `lab/`, `CHANGELOG.md`, `todo.md`,
  `.git/`, `node_modules`, `dist`, `coverage`, the machinery files themselves,
  and this notes file.

## 6. The execution order (every commit green)

Ordered, not big-bang: each numbered step is one commit whose tree passes the
fast suite. The applier refuses a late-landing code by name, so run it only
when the compiler-touching lanes have drained (the registry gate compares the
live registry against the map by full-set equality).

1. **Commit — refresh the map artifacts.** The committed
   `tools/renumber-map.json` / `tools/renumber-map-preview.md` are stale by one
   cosmetic field (E0008's `phase` reads "all phases" in the committed JSON;
   commit `a8a300f59` relabeled the row to "lexer"). The old→new mapping is
   exact. Run `node tools/renumber-map.mjs` (rewrites the two artifacts),
   verify `node tools/renumber-map.mjs --check` prints `ok:` and
   `node --test tools/renumber.test.mjs` is 29/29. This commit touches only the
   two machinery artifacts and is green by itself.
2. **Commit — the apply, one atomic change.** The census pins make any partial
   state red by design (raise sites vs registry must move together), so the
   codemod run and its content edits land as one commit:
   ```sh
   node tools/renumber-apply.mjs --dry     # re-read the plan on the day
   node tools/renumber-apply.mjs           # registry + 296 files + errors-page regen
   ```
   then the content-edit checklist from section 5 (DIAGNOSTIC_BLOCKS, the
   header policy prose + `spec/overview.md`, the census test's contiguity loops
   and comment block, the two hand-pinned surfaces, the `E0257` sweep, the
   RELEASE-READINESS row). The working tree is red between the codemod and the
   checklist's end — that is the pinned workflow, not a problem.
   Gates for this commit: `pnpm build && node tools/gen-errors-page.mjs`;
   `pnpm --filter @play-rho/compiler build && pnpm --filter @play-rho/compiler test`
   (the census inside); `node tools/errors-page.test.mjs`; the LSP fast leg
   (`packages/lsp` — `lints-inlays.test.ts` carries 56 moved literals); the CLI
   leg (`diagnostic-links.test.mjs` asserts the page anchors); the site build +
   `packages/site` fast test (its errors-page index regenerates from the
   registry via `prepare.mjs`; the spec-page census runs from the compiler side).
3. **Commit — retire the machinery.** Delete the five renumber files (section
   5); `docs/RELEASE-READINESS.md`'s C2 row retires with them. The fast suite's
   `tools/*.test.mjs` glob simply stops picking the file up; nothing else
   imports the machinery. Verify `pnpm build && pnpm test` green.

The optional `--narrow-e0206` split (method resolution out of the trait-impl
family onto a fresh code) is **not part of 0.1.0**: it is a real content change
requiring per-raise-site re-judgment, the committed map stays the unsplit map,
and the flag remains documented in the machinery until the cleanup lands.

## 7. Machine pins (how each step is verified)

- `node tools/renumber-map.mjs --check` — the drift guard; green after step 1,
  and required green before the applier will run (it re-checks the committed
  map against a fresh computation at apply time).
- `node --test tools/renumber.test.mjs` — 29 checks: map completeness against
  the live registry, block contiguity, the locked decisions, the drift guard's
  teeth (`compareArtifacts` names the first differing line), token-boundary
  fixtures, the registry re-sort's comment guard, the fresh/applied/mixed gate,
  the exclusion list. Two of these are red today (the stale artifacts) and go
  green in step 1.
- After the apply: `pnpm --filter @play-rho/compiler test` runs the census
  (`diagnostics-codes.test.ts`: surface == registry == spec page == site spec
  page; every block gap-free through its next pointer; every family one code)
  and `diagnostics-law.test.ts`; `node tools/errors-page.test.mjs` holds
  `docs/errors.md` byte-for-byte to the registry's render. The re-runnable
  applier verifies an applied tree (`--dry` then re-run prints
  "already applied ... nothing to do").
