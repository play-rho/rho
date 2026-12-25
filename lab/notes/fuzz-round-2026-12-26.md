# The 2026-12-26 fuzz round — one harness cure, no compiler bug

A full seeded fuzz campaign over the tree as it stood at master tip
(`400167168`), on one branch, one worktree. The fuzzer is `tools/fuzz.mjs`
(grammar generation, the exact-JS-oracle expr family, corpus mutation,
stress, multi-file projects, extern host shims, inflate streams, async,
build surfaces, manifest tables, the parsed-module supply, the
manifest/resolver routes, the formatter corpus with comment placements,
and the sourcemap laws — plus the formatter invariants everywhere:
`fmt∘fmt` idempotence, the never-lose-a-comment count, the AST equality,
and the re-run semantic oracle).

## The finding

One finding, harness-side, class "false positive": the routes family's
`std` moods still pinned the pre-cutover spellings — `std = false` as a
legal removal and `std = true` refusing with the interim "spells
nothing" wording — while the landed dependency grammar (`packages/resolver/src/manifest.ts`
`parseDependenciesGrammar`) refuses a boolean spelling of either mood at
load, naming "names no dependency root", and `std = {}` refuses with
"must spell a range" (that pin already agreed). The loader is the landed
law; the harness expectation was stale. The cure updates both boolean
moods to the landed keyword; the family's mutation half, the path mood
and the empty-table mood stay as they were.

- Minimized seeds: **routes seed 101404** (start-100000 window, "true"
  mood) and **routes seed 987655236** (start-987654321 window, same
  mood, same class). Both reproduce against the pre-cure harness and are
  green after it; the full start-100000 window re-ran clean after the
  cure (3000 seeds, 1048 keyword pins, 738 compiled projects).
- Classification: harness false positive (stale expectation), not a
  compiler crash, hang, span-law violation, miscompile or formatter
  loss. No compiler diagnostic, emit path or runtime behavior changed.

## The campaigns

Pre-cure (the discovery legs):

| leg | seeds | verdict |
| --- | --- | --- |
| full mix, start 1 | 4000 | OK (4880 programs, 848 rejected, 381 mirror-checked) |
| full mix, start 100000 | 3000 | 1 fail — routes seed 101404 |
| full mix, start 987654321 | 3000 | 1 fail — routes seed 987655236 (same class) |
| interesting seeds (0, 1, 2, 3, -1, -2147483648, 2147483647, 65535, 65536, 123456789, 424242, 1337, 999999999, 4194304, 524287) | 1 each | all OK |

Post-cure, per-mode deep legs (every family gets its own window, the
formatter sweep included):

gen 1500, expr 1200, mut 1200, stress 700, multi 800, extern 400,
inflate 400, async 400, surface 400, manifest 500, supply 400, routes
400, fmtgen 500, smap 400 — every leg OK — and the `--fmt-sweep` leg:
271 sources (examples/, demo/, std tests), 271 parsed and
contract-checked, 0 failures.

Post-cure confirmation windows: routes start 100000 over 3000 seeds
(the discovering window, re-run), then full-mix start 2000000 over 4000
seeds, routes starts 3000000 and 4000000 over 2000 seeds each, gen start
2147483000 over 300 seeds — all OK (numbers in the branch's final
summary).

No compiler crash, hang, span-law violation, miscompile, leak, OOM-shape
failure or formatter comment loss surfaced anywhere in the round. The
mut family ran its complete corpus including the V128-heavy files with
no throw — the error-recovery hole the mutation-skip env var once
worked around stays closed, so `FUZZ_MUT_SKIP_V128` remains a
second-leg convenience only.

## The one red the final suite met (not the round's)

The closing `pnpm test` met one red, present at the branch point and
independent of this round: `packages/compiler/test/build-gates.test.ts`'s
"a bitcast bridge to a family" case expects the method-voice E0213 for
`raw.asF32x4()`, while master tip's own simdoff landing (the raw V128
type spelling joining the gate) refuses the `raw: V128` annotation
first, so the compile answers exactly one diagnostic — the type
spelling's voice. Everything else in the fast suite runs green on this
branch (the compiler leg without that file: 6,125 tests, 0 failures;
every other package's fast leg: 0 failures). The owning typed-vector
carries the cure already — the raw-receiver pin holding the law that
can fire, with the shared tail reading both voices of the gate — so
this branch leaves the file alone.

## Where things live

- The cure: `tools/fuzz.mjs`, the routes family's `std`-mood shape
  (branch commit names both seeds in its message).
- The two failing draws are also preserved here, by seed and mode, so a
  future harness change can re-check both windows:
  `--mode routes --start 100000 --seeds 3000` and
  `--mode routes --start 987654321 --seeds 3000`.
