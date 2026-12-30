# Perf survey, 2026-12-30 — the non-numerics surfaces (startup, watch, test lanes, playground, LSP)

Maintainer doc. This lane surveyed everything the numerics record does not
measure — compile-driving hosts, CLI startup, the watch and test loops, the
playground's per-keystroke path and the LSP's session start — and landed five
cures, all host-side: **no `packages/rho-libs/` file moved and no compiler
change landed**, so every number the numerical record measures is untouched by
construction (the cures ride compiler options that already existed:
`ProjectOptions.parsedModules`, and Node's own `module.enableCompileCache()`).
Measurements are ratio form, same-process or stash-round-trip A/B, everything
under the memory-bounded runner; records live in
`lab/results/perfsurvey-startup.json` and
`lab/results/perfsurvey-parse-supply.json`. Machine: darwin arm64, node
v26.15.0, 12-core M-series, near-idle.

## Landed cures (ranked by user-visible win x cost)

1. **The V8 compile cache in the `rho` bin** — `packages/cli/src/cli.ts` is
   now a thin entry that calls `module.enableCompileCache()` and dynamically
   imports the body (`cli-impl.ts`, the former `cli.ts`). The point of the
   split: a static import chain compiles the compiler's ~500-file ESM graph
   before the entry's body — and the cache call — could run. Measured
   (12-round medians, stash round-trip A/B): `rho --version` 58.1 → 48.7 ms
   (0.84), `rho check examples/projects/linalg` 137.3 → 104.0 ms (0.76).
   An earlier env-var probe (`NODE_COMPILE_CACHE`, no code change) read the
   same effect independently (0.87 / 0.737). The call degrades silently where
   the cache directory is unwritable and defers to a set `NODE_COMPILE_CACHE`;
   entries key on source text, so a stale cache after a compiler rebuild is a
   miss, never wrong bytes — the identity law `cache.ts` already states for
   its own key.
2. **The same cache for the editor bins** — `rho-lsp` and `rho-dap` gain thin
   entries (`packages/lsp/src/bin.ts`, `packages/lsp/src/debug/bin.ts`); the
   LSP session start reads 112.7 → 77.4 ms (0.69). The vscode extension's dev
   layout still runs `lsp/dist/src/server.js` directly (its resolution pins
   that file name and the vscode tests spawn it), so that path keeps the old
   cost — see the recommendations.
3. **The playground's per-keystroke check rides the parsed-module supply** —
   `packages/playground/src/project.ts` threads `parsedModules` into
   `checkProjectProgram`/`compileProjectProgram`, one supply per file map
   (the page holds one map per session). The debounced keystroke check on a
   std/text+std/unicode project reads 9.8 → 7.8 ms (0.80). The compile shape
   (Run) reads 76.4 → 74.0 ms (0.97 — no measurable win at this closure
   size; the supply's win is the import closure's parse minus the loader's
   span walk, and it scales with that share).
4. **`rho watch` rebuilds ride the supply** — one per session in
   `watch.ts`, beside the session's existing `FunctionReuseCache` (which
   reuse-lowers; the supply re-parses — complementary layers). The
   manifest-shaped rebuild (the disk closure a std-importing project loads:
   the `std/tests/unicode.rho` driver through `diskResolver` +
   `repoDependencyTable`) reads 160.4 → 140.5 ms per rebuild (0.876), root
   edited per round.
5. **`rho test` lanes share the supply across files** — one per worker
   thread in `runOneTest`'s compile. The mechanism reads 71.4 → 64.3 ms per
   repeated file (0.90, 8 roots sharing one closure, supply absent vs shared
   in one process); the end-to-end suite wall (a 30-file scratch suite on 12
   lanes) read 1700.3 → 1699.9 ms — no visible win at that shape, because
   each lane repeats the closure only two or three times and the wall is
   dominated by the runs and the 12-way compile contention. Kept for the
   std-heavy suites (121 drivers in `packages/std/tests` alone), where each
   lane's repeat count is ten or more; the record holds both numbers.

All five are the same two mechanisms (Node's compile cache; the compiler's
`parsedModules` supply) applied at five sites, and every one is a
loader-validated read path: the compiler's own law (`project.ts`, the loader
comment) rejects a supplied entry whose recorded text differs from the served
text or whose cfg vocabulary differs, never mutates an entry it was given,
and parses fresh on any mismatch. Bounded maps (clear at 512 entries) keep
watch sessions and test lanes from holding every AST they ever served; a
miss always parses fresh, so the clear costs time, never correctness.

## The open findings' rows, re-validated against this tree

- **perf3-findings.md's compile-profile rows (form.js's trie/seal/env
  machinery, rc.js's walks): NOT STALE — re-validated.** A fresh
  single-program profile through the real pipeline (the `std/tests/unicode.rho`
  driver, 502 ms sampled) reads `src/oir/form.js` as the top compiler file
  (66.7 ms self, ~13% of the sample) ahead of `rc.js` (38.2) and
  `oir/legalize.js` (29.7), with the GC bucket at 24.7 ms — the same shape
  perf3's 13-entry corpus profile named. The named owners all still exist
  (`trieSet` form.ts:415, `entriesSince` :568, `runAfter` :1208, `seal`,
  `computeDominance` :2520, `resumeChild` rc.ts:2745); the substrate flip
  moved their lines, not their costs. A form.js allocation round is still
  the next compile-time tier.
- **toolchain-findings.md row 0 (the vectorize-report pins red on master):
  STALE — resolved on this tree.** The two pins now pass
  (5/5 under `node --test --test-name-pattern vectorize
  packages/cli/test/build.test.mjs`); the expected line no longer carries
  ` guards=1`, so the pin re-take the row proposed has happened.
- **toolchain-findings.md row 1 (`rho dts`'s skipped-file note names no
  files): STILL OPEN.** Re-probed today, exact line: `note: 732 files
  compile only inside their project's imports — no declarations beside
  them`. The proposed wording fix (append the paths, fix the singular)
  stands; the pin that moves with it is the same one the row names
  (`abi-dts-edges.test.mjs`'s exact-stdout leg).
- **toolchain-findings.md row 2 (the nested-`fn` refusal does not name the
  law): STILL OPEN.** Re-probed today with the row's own reproducer: the
  answer is still the bare `error[E0100]: expected '}', found 'fn'` plus
  the cascade at the call, with no closure-binding cure named. The
  proposal (spell `let inner = fn() => 1;` the way the manifest refusals
  spell theirs) stands with the parser voice's next owner.
- **mem-survey.md / mem-levers.md: no rows re-measured this round.** The
  allocator is the numerics-adjacent surface (its laws ride the emitted
  kernels), the fine-band lever is landed and its guard probes
  (`mem/reentry-reuse`, `mem/string-cap-word-law`) ride claimcheck, which
  stays the standing verifier; the refused levers' refusals stand on their
  recorded measurements. Nothing in this lane's cures touches an allocator
  law.

## New findings (recorded, not cured)

- **`rho dts <dir>` silently ignores the positional.** The usage line spells
  `rho dts [--project <dir>|<rho.toml>]`, but a bare positional argument is
  neither refused nor used: `rho dts /tmp/proj` (a project with its own
  `rho.toml`) generated for the *enclosing* project — at the repository root
  that is the whole worktree, and the pass wrote 732+ ignored `.d.ts` files
  across `packages/`, `tests/` and `tools/` as a side effect. Every other
  command refuses an unexpected positional (`cli-negative` pins it). Found
  while re-validating row 1; the cure is a positional refusal (or honoring
  the spelling) plus whichever pin set moves — see recommendations.
- **The vscode dev layout keeps the un-cached LSP start.** `serverCommand.ts`
  resolves the sibling build by the file name `server.js`, so a workspace
  checkout's extension pays the old 113 ms graph load every session while a
  PATH-installed `rho-lsp` (the thin bin) pays 77 ms. The flip is one line
  plus its test pins (`server.test.mjs` spawns the real server and fakes
  packaged layouts around the file name).
- **The worker threads do not ride the compile cache.** `run-worker`,
  `test-worker` and `dts-worker` each re-compile the graph once per lane
  (worker threads compile their own module graph). Small (once per lane,
  not per file), but the same thin-entry split per worker entry would carry
  it if a lane's bootstrap ever shows up in a profile.
- **The playground's Run does not ride the incremental function-reuse
  cache.** `watch.ts` holds a `FunctionReuseCache` across rebuilds; the
  playground's `compileProjectProgram` re-lowers everything on every Run.
  The browser compile has no session object to hold one — a design question
  (where the cache lives across worker-bound runs), not a cure.

## Recommendations (need a design decision, filed for the next owner)

1. The `rho dts` positional refusal (wording + the pin move) — the
   help↔parser cross-check (`help.test.mjs`) makes the change land as a
   pin pair.
2. The vscode dev layout's `file: "server.js"` → `bin.js` flip, with the
   `server.test.mjs` pin updates.
3. Worker-entry compile-cache coverage, if a lane's bootstrap ever shows in
   a profile.
4. A request-path profile of the LSP (`handlers.ts` is 7218 lines and was
   not profiled this round; the analysis worker already threads
   `parsedModules`, so the per-keystroke check is in good shape) — the same
   treatment perf3 gave the compiler.
5. A playground session object for `FunctionReuseCache` (finding 4 above).

## What probed clean

Every suite the cures touch runs green on the cure tree, through the
memory-bounded runner: the CLI suite 1358 pass / 0 fail / 1 load-gate skip,
the LSP suite 1034 pass / 0 fail, the playground suite 282 pass / 0 fail,
the vscode suite 177 pass / 0 fail / 3 skips, the esbuild-plugin suite
20/20 and the vite-plugin suite 78/78. The `rho` bin's argv surface is
unchanged — the thin entry keeps the realpath gate, and the workers'
import path (`cli-impl.js`) is the only repointed import. The bundler
plugins' fixture `.d.ts` files regenerate byte-stable under the cured tree
(both plugin suites green; the only movers during the survey were a
`rho dts` probe's own regenerations, restored before commit).
