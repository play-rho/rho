# testaudit — 2026-12-30: the coverage audit after the December waves

Maintainer doc. This round walked the test suite's surfaces against the
December cures (the structured-SSA substrate flip, the bounds prelude and
its window elisions, the compound-window refusal, the borrow-inlining of
monomorphized leaves, the SIMD math lanes, the ndarray families, the
formatter and the CLI), ranked the gaps by likelihood-of-a-hiding-bug
times cost-if-it-ships, and landed the top batch. The audit's standing
lessons live in `lab/notes/testaudit.md`; this note records this round's
findings, the bug the round found, and what landed.

Method: read-only survey first (the pass suites' headers and refusal
lists, the bail-reason census against the test tree, the std sweeps'
build axes, the ndarray pins' shape grid, the formatter sweep, the CLI
refusal net), then probe programs through the real pipeline
(`lab/testaudit-2026-12-30/probe-*.mjs`, kept as the findings' evidence),
then the pins and the cure. No TODO/FIXME markers exist in the test tree
(`tools/census.test.mjs` forbids them — the grep is clean by law).

## The ranked gap list

Each row names the untested surface (file:line as of the survey), the bug
class it could hide, and the pin that holds it. Rows 1-2 were REAL — the
probes red on the untouched tree; the rest are the still-open rows in
priority order.

1. **The ndarray folds' window slices at the absolute offset (REAL,
   found and cured this round).** Five `flatWindow` consumers sliced the
   window answer at the handle's absolute offset —
   `packages/rho-libs/ndarray/src/numeric.rho`'s `sumSequential`,
   `norm1`, `normInf`, `argmin`, `argmax` (pre-cure lines 2686, 2745,
   2758, 2772, 2785) — but `flatWindow` (numeric.rho:84) answers the
   view's own cells in row-major order from 0 in BOTH arms (its zero-copy
   arm requires offset 0; its materialize arm returns a fresh
   view-ordered array). Every handle with a nonzero offset — every
   `row`/`col`/bracket view — trapped the program (out-of-bounds slice ->
   `unreachable`), and the width-2 byte-stored rows (i16/u16) at offset 0
   answered HALF their cells silently (a whole-array i16 `sumSequential`
   of [1,2,3,4] answered 3). The same stale-offset read rode the mask
   family (`notMask`, `any`, `all`, `countTrue`, numeric.rho pre-cure
   2541/2556/2566/2576 — a strided column view answered the buffer's
   first cells: count 0 where 1 holds) and `diag` (pre-cure 399 — a
   strided rank-1 diagonal built the wrong matrix). The existing pins
   held only the owning offset-0 face and only the f64 row — exactly the
   input-provenance lesson `lab/notes/testaudit.md` names. Likelihood:
   high (the views are the family's advertised surface; `grain-filter`
   feeds `max`/`min` window views one refactoring away from the same
   read). Cost: silent wrong numeric answers. CURED this round — the
   cure and pins below.

2. **The degenerate shape classes through the substrate pipeline
   (REAL gap, pinned this round).** The census pins
   (`packages/compiler/test/bail-census.test.ts`) held representative
   shapes but nothing at the empty end of any class: no empty-bodied
   function, no single straight-line block, no false-on-entry loop, no
   nested loop whose inner body breaks, no labeled break out of the
   outer loop, no runtime zero-trip walk. The probes answered exactly at
   every level on the untouched tree (no crash, no decline), but nothing
   held that — a mis-sealed join or mis-spelled exit edge at the
   degenerate end would have shipped unseen. Likelihood: medium (every
   pass walks these shapes on every compile). Cost: a wrong-code or a
   decline regression in the compiler's most-trodden path. PINNED this
   round.

3. **The gated SIMD submodules' empty-module law (pinned this round).**
   `packages/std/src/simd.rho`'s gate doc promises "importing any of the
   three stays clean" under `features = []`, but the pure-instantiation
   drivers (`tools/capabilities.test.mjs`) imported only the front door;
   `std/simd/typed`, `std/simd/raw` and `std/mathsimd` rode the promise
   unpinned (a no-op-for-DCE import that a future cfg regression would
   break silently — the E0300 gate refusals themselves are per-family
   pinned in `build-gates.test.ts`). PINNED this round by widening the
   `simd` driver's imports.

4. **The construction-only bail reasons of the SSA form (open, by
   design).** `packages/compiler/src/oir/form.ts:1171/1179/1187`
   (`brk-outside-loop`, `continue-outside-loop`, `leave-outside-scope`)
   and `form.ts:2298/2350` + `legalize.ts`'s `arg-no-local-row`,
   `legalize-while-branch`, `legalize-loop-header`,
   `legalize-unmodeled` have no test-reachable reproducer: the checker
   refuses the AST shapes first, and the legalize-side reasons are
   self-consistency checks over the pass's own output. They are the
   census keys a construction bug WOULD land on (`bail-census.test.ts`
   reds on any new reason), so the residual risk is a reason spelled
   twice with different keys, not an unpinned behavior. Worth a white-box
   unit only if a reason ever fires in the wild; not worth a synthetic-MIR
   harness now.

5. **The bounds/range prelude's refusal edges (covered — verify claim
   checked, no gap).** The brief's named classes all have pins:
   a bound the analysis cannot tie (`oir-window-elision.test.ts:640`
   "the body-written bound, the non-monotone induction"), a receiver
   mutated mid-loop (`oir-window-edges.test.ts:350/571`, the
   planted-alias mutations at 1129-1187), a loop whose bound variable is
   reassigned inside (`unroll.test.ts:318` the single-write law;
   `oir-vec.test.ts:747` "a bound written inside its own subtree keeps
   the scalar loop"). The mutation twins ride `__factsCorruption`
   (`oir-mutation.test.ts`, `oir-bounds.test.ts`). No action.

6. **The SIMD-off arms of the math lanes (covered where the language has
   arms; the lane unit is simd-only by design).** The kernels A/B legs
   (`tools/kernelsbytes/conv/gemm.test.mjs`, `tools/kernels-tests.test.mjs:339`)
   run both arms through the same rows; the capability pairs'
   identical-results law runs both builds (`tools/capabilities.test.mjs:168/266/318/382`);
   the mathsimd sweeps compare lane-vs-scalar bit for bit
   (`tools/std-tests-mathsimd.test.mjs`) — a SIMD-off row cannot exist
   there because the unit has no `cfg(not(simd))` arm (packages/std/src/mathsimd/mod.rho
   is `#[cfg(simd)]`-whole by its own transcription law). The calling
   program's refusal is the pointed E0300/E0224, pinned
   (`build-gates.test.ts`, `capabilities.test.ts:169-222`). Row 3 was
   the only unpinned face; it is pinned now.

7. **The ndarray accelerated ops' strided faces (partially covered;
   widened this round).** matmul's transposed operands were pinned
   (`tests/ndarray/linalg.test.rho:294-302`), the unary walks and unique
   had strided rows (`tests/ndarray/math.test.rho:357/450-467`), the
   empty-axis refusals were deep (`tests/ndarray/stats.test.rho:182-302`);
   the reductions/norms/arg twins and the mask logical walks had NO
   strided row — row 1's other face. The suite-wide zero-fill now rides
   every suite under the SIMD-off, fixed-memory and threads builds
   (`tools/ndarray-tests.test.mjs` variants), so a strided regression
   on any row reds five builds at once.

8. **The formatter's never-lose-a-comment edges (covered — no gap).**
   `format-edge-sweeps.test.ts` sweeps a block and a line comment at
   EVERY byte offset of a form battery with the survival + idempotence
   + byte-exact-refusal oracles; `format-deep-edges.test.ts` holds the
   astral/CJK/combining comment texts and the unplaceable-interior
   report; the fuzz's `--fmt-sweep` carries both laws over the corpus.
   The "comment between every token class" grid is subsumed by the
   every-offset sweep. No action.

9. **The CLI error paths (covered — no gap).** `lab/notes/testaudit.md`'s
   CLI section ends "No unpinned refusal is known"; this round's
   spot-check of the newest commands (`add.test.mjs`, `deps-command.test.mjs`,
   `discover.test.mjs`) found the refusal twins riding beside the
   accepted-flags pins as the note describes. No action.

10. **The compiler boundary edges and diagnostics registry (covered —
    no gap).** 101 codes, each with a compiling reproducer pinned to its
    exact code under the severity law (`diagnostics-codes.test.ts`), the
    numbering/example/link/page freshness laws holding the registry
    whole (`diagnostics-law/examples.test.ts`, `diagnostic-links.test.mjs`,
    `errors-page.test.mjs`). The width axis (4,000-char names, 50-tuples)
    rides `nesting-limits.test.ts`. No action.

## The bug this round found, and its cure

**Finding.** The offset-slice class of row 1: five folds plus the mask
family plus `diag` read the handle's absolute offset off a window whose
contract is view-order-from-0. Two faces: a hard trap (any nonzero-offset
view — `sumSequential`/`norm1`/`normInf`/`argmin`/`argmax` over a
`row()` view) and a silent wrong answer (i16/u16 whole arrays under
`sumSequential`; strided masks under `any`/`all`/`countTrue`/`notMask`;
strided rank-1 diagonals under `diag`). The probes
(`lab/testaudit-2026-12-30/probe-ndarray.mjs`, `probe-ndarray2.mjs`)
reproduce both faces on the pre-cure tree: `sumSequential(row1)` traps
`unreachable`; `sumSequential(i16 [1,2,3,4])` answers 3; `countTrue`
over a mask's column view answers 0 where 1 holds.

**Root cause.** `flatWindow`'s answer is view-ordered from 0 by
construction (numeric.rho:84-130 — the zero-copy arm requires
`a.offset == 0`, the materialize arm builds a fresh array); the
consumers' `cells[a.offset..a.offset + n]` spelling predates that
contract and reads the raw buffer's run.

**Cure (small and local, one file).** `numeric.rho`: the five folds
slice `cells[0..cells.len()]` (the spelling `sum` already used);
`notMask`/`any`/`all`/`countTrue` walk `flatWindow(mask)` from 0;
`diag` walks `flatWindow(diagonal)` (its `T.loadScalar` keeps the
slice the kernels take). No signature, no refusal, no kernel changed.

**The pins.** `tests/ndarray/numeric.test.rho:206-283` — the reductions
over the row and column views (`sum`, `sumSequential`, `norm1`,
`argmin`, `sumSequential`/`normInf`/`argmax` on the strided column),
the i16 whole-array sequential fold, and `diag` over the owning row and
the strided column; `tests/ndarray/masks.test.rho:215-237` — the mask
family over the mask's own column view (`any`/`all`/`countTrue`/
`notMask`). Each red on the pre-cure tree (trap or wrong value), each
green on the cured tree, the whole ndarray leg 155/155 across the
default, SIMD-off, fixed-memory and threads builds plus the wasmtime
twin.

## The batch landed (the pins, file:line)

- `packages/compiler/test/bail-census.test.ts:69-126` — the
  `DEGENERATE_SHAPES` and `ZERO_TRIP_WINDOW` census programs; rows
  367-372 in the census map (the zero-decline law at speed and size for
  both); the answer twins describe at 421-443 (both modules at none/
  speed/size: exact stdout, exit 0, leak-free). 10 new its.
- `tests/ndarray/numeric.test.rho:206-283` — the view reductions, the
  i16 sequential fold, the `diag` constructor (owning + strided).
  19 new checks.
- `tests/ndarray/masks.test.rho:215-237` — the mask logical walks over
  the strided column view. 6 new checks.
- `tools/capabilities.test.mjs:435-439` — the pure-instantiation `simd`
  driver imports `std/simd`, `std/simd/typed`, `std/simd/raw` and
  `std/mathsimd`: the gated family compiles clean under `features = []`,
  records no feature in the ABI, instantiates from `{}`. The same test
  still holds its default-build twin.

Every pin green under the memory-bounded runner before the commit:
bail-census 22/22, the ndarray leg 155/155 (five builds), capabilities
25/25, the examples leg (grain-filter rides the cured `max`/`min`/
countTrue paths) green.

## What the next audit should walk

- The still-unpinned `OirBail` reasons (row 4) — revisit if the bail
  census ever names one in the wild.
- `tests/ndarray/fft.test.rho` holds sizes 2 and up; a size-1 FFT row
  (the trivial transform) is the one ndarray edge this round did not
  pin — low value (the kernels' own sweeps cover the cores), keep on
  the list.
- The `rho-libs` lib sources' canonical format is checked nowhere (the
  ndarray leg format-checks only the test suites); `rho fmt --check`
  answers clean on this round's tree — worth a one-line sweep leg if a
  formatting drift ever lands in a lib source.
