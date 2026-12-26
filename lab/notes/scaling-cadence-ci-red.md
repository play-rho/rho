# The 24k-instance cadence pin's CI red — measurement record

The lane-scaling investigation of the CI red on the merged line: the
`manyInstances(8000)` ceiling pin (`test/scaling.test.ts`, "tens of
thousands of monomorphized instances stay under the ceiling", flat
5,000ms) reported a 5,693ms compile with every clock guard green.
Everything below carries its counting basis and the machine's load state.

## The kernel and the pin's law

The shape (`manyInstances(8000)`): 8,000 nominal structs, a generic `id`,
8,000 `use_i` functions each calling the generic `wrap` (which calls `id`),
one `main` calling all of them — the checker's monomorphization queue
drains tens of thousands of instances, then the ~25-pass pipeline and the
emitter walk every function. The pin opens with the wall gate
(calibration kernel, warm probe, churn probe over `wideStruct(4000)`, the
compile anchor 30ms x 3), times one full compile, and on a breach
re-validates the clock and takes one re-measure round; it throws only when
the min across rounds survives a re-validated quiet clock.

## What CI actually recorded, 2026-12-26 (all times UTC, logs read via gh)

Every `ci.yml` and `release.yml` run of the day grepped for the pin's
lines ("monomorphized instances stay", "24000-instance compile took"):

| run | ref state | leg | pin outcome |
|---|---|---|---|
| 51918763531 08:07 | master, pre-pipeline-merge (bf472b85d is 08:55) | node 24 | SKIP — kernel 28.7ms, 3.6x |
| 51919465316 08:16 | master, pre-pipeline-merge | node 24 | SKIP — kernel 26.6ms, 3.3x |
| 51930899742 10:00 | master, post-merge | node 24 | SKIP — kernel 22.8ms, 2.9x |
| 51932678926 10:18 | master, post-merge | node 24 | SKIP — kernel 27.3ms, 3.4x |
| 51941958737 11:44 | lane-ci118 PR | node 24 | SKIP — kernel 26.4ms, 3.3x |
| 51948914950 13:15 | lane-ci118 PR | node 24 | RAN — passed, test wall 4,938.9ms |
| 51948914950 13:15 | lane-ci118 PR | node 26 | RAN — passed, test wall 5,175.8ms |
| 51948942760 12:48 | release tag build | node 24 | SKIP — kernel 26.6ms, 3.3x |

Findings:

1. The GitHub runner class reads the calibration kernel at **2.9x-3.6x**
   over the 8.0ms M4-Pro anchor through the whole working day, pre- and
   post-pipeline-merge alike — the pin **skips** there; this is the wall
   law working as designed (a machine class at the bar skips; the wall
   law does not answer on CI).
2. In the one window where the pin **ran** post-merge (13:15, both node
   legs), it **passed**. Decomposition of the 4,938ms test wall: the gate
   and the re-validation together run the calibration kernel 14 reps
   (~100-280ms at the healthy band's <=20ms) and the probe workload 11
   reps, each anchor-admitted to <=90ms (the compile anchor's 30ms x 3
   bound), leaving ~4,000-4,500ms for the two full kernel compiles —
   roughly **2.0-2.3s per 24k compile quiet** on the runner class, about
   1.7-1.9x the reference machine's cost. The 5,000ms ceiling therefore
   holds ~2.2x headroom there (the bullet below says what that does).
3. No log line carrying the reported "24000-instance compile took 5693ms"
   appears in any run log grepped above; the number comes from the lane
   report, not from a log this sweep could find.
4. The pin's own files (`scaling.test.ts`, `wall-pins.ts`,
   `src/calibration.ts`) did not change across the window
   (`3eeb76d6e..master` touches none of them — the last pin-law change is
   851233e68, 2026-12-22, before the window), so every CI comparison
   across the window is the same law reading two compiler trees.
5. The runner's arithmetic: the 5,000ms ceiling holds **~2.2x headroom**
   over the CI class's quiet cost (~2.0-2.3s), versus **~4x** on the
   reference machine (quiet ~1.2-1.3s). The compile anchor admits up to 3x
   probe inflation; the leg runs test files in parallel (`node --test`'s
   default concurrency over sibling compile-heavy files on 4 vCPU), so
   same-priority contention windows of 2-3x compile inflation with a
   short-burst kernel reading <=2.5x are exactly the residual the
   wall-pins header names (a burst spanning the measurement and the
   re-measure round, ending inside the re-validation window). A 5,693ms
   reading is ~2.5x the CI class's quiet cost — inside that residual, with
   no compiler regression required.

## The local question (the decisive leg)

The paired A/B on this machine — base `3eeb76d6e` (byte-identical
compiler source to master's pre-merge tip `bf472b85d^1`) against tip
`226268860`, interleaved in one process, alternating the within-round
order (the second build of a round compiles in a dirtied heap; a fixed
order was measured taxing the second position ~6-8%):

- Loaded-window runs (1-minute load 73-129, kernel 1.05-1.35x): kernel
  mins base 6,459ms / tip 6,725ms (x1.04) and tip 7,737ms / base 8,271ms
  (x1.07 the other direction pre-fix), order-alternated base 4,148.9ms /
  tip 4,392.5ms (x1.06) — no stable delta, windows invalid per the pin's
  own law (the probe anchor inflated), recorded for the shape only.
- Valid-window runs and their verdict: see the final section (filled when
  the machine's quiet windows landed).
