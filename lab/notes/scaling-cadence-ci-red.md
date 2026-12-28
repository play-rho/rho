# The 24k-instance cadence pin's CI red — measurement record

The investigation of the CI red on the merged line: the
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
| 51941958737 11:44 | the scaling-cure pull request | node 24 | SKIP — kernel 26.4ms, 3.3x |
| 51948914950 13:15 | the scaling-cure pull request | node 24 | RAN — passed, test wall 4,938.9ms |
| 51948914950 13:15 | the scaling-cure pull request | node 26 | RAN — passed, test wall 5,175.8ms |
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
   appears in any run log grepped above; the number comes from the report
   that filed the red, not from a log this sweep could find.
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
- Valid-window runs and their verdict: the final section (2026-12-27, the
  machine's quiet windows landed).

## The verdict (2026-12-27, strict interleaved windows)

`node lab/scaling-kernel.mjs --dist <base> --dist <tip> --strict`, base
`3eeb76d6e` vs tip `226268860` (the pipeline-merge comparison the CI red
was blamed on), both dists pre-built, order-alternated rounds, the
window strict-quiet (calibration ratio <= 1.3, compile anchor healthy):

| window | calibration before/after | kernel min base | kernel min tip | factor (slow side) |
|---|---|---|---|---|
| 1 (load 8.9 → 9.2) | 0.99x / 1.03x | 1251.95ms | 1306.44ms | 1.04x tip |
| 2 (load 7.7 → 7.0) | 0.98x / 1.04x | 1137.65ms | 1278.86ms | 1.12x tip |
| 3 (load 28.8 → 24.5, calib 1.07-1.13) | strict | 1432.88ms | 1417.26ms | 1.01x base |

The sign is not stable: 1.04x tip, 1.12x tip, 1.01x base. The two trees
read at parity within the harness's spread — **no compiler regression on
the merged line**. Every strict-window min sits 3.5-4.4x under the pin's
5,000ms ceiling. The reported 5,693ms is 4.3-4.7x the quiet cost of this
shape; nothing in the compiler's own behavior produces it.

Corroborating legs, same night:

- The load-independent GC A/B (`lab/scaling-gc.mjs`, 4 pairs,
  order-alternated, entries attributed by startTime into per-build
  compile intervals): base scavenge 370 / mark-compact 5 / gcMs 527 vs
  tip scavenge 378 / mark-compact 4 / gcMs 536 — allocation parity
  (~2%). GC counts track allocations, not CPU speed, so this holds
  regardless of the machine's load.
- The solo legs of the same night went load-poisoned and were recorded
  as such: each build alone read kernel mins of 4,381ms / 4,106ms while
  the calibration kernel held 1.005x-1.18x — same-priority compile bursts
  inflating the compiler's workload while the little kernel stays near
  its band (the darwin corner, live: exactly the guard class the pins'
  compile anchor exists for). Interleaving exists so one burst hits both
  sides; the strict-window table above is the estimator that survives.

Root cause, named: the CI red is load-shaped, not compiler-shaped. The
sweep (previous section) found the pin skipping on the runner class
everywhere, passing in the one window it ran, and no log line carrying
the 5,693ms figure; the arithmetic puts the class's quiet cost at
~2.0-2.3s with ~2.2x ceiling headroom, and a same-priority burst of
2-3x compile inflation spanning the measurement and the single
re-measure round — ending inside the next re-validation window — is the
one residual the one-round shape cannot cover. The cure, landed with
this record: the ceiling pin's breach path re-measures up to
`BREACH_REMEASURE_ROUNDS` (2) extra rounds with full clock
re-validation between them, throwing on the min when a breach survives
— a real regression still reds exactly as before, the burst-shaped
false red gets the chances the machine needed. No recorded quiet number
moved: this machine's strict-window kernel cost (1.14-1.31s) sits where
the pin's law comment says it does, and the probe anchor (30ms) held in
every window.
