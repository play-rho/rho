# PERF12 lane: computed-fill pre-sizing — fir/fnv stop paying the doubling chain (2026-12-17)

Branch `lane-perf12`, base master c02e1f95. Machine: Apple M4 Pro, contended
(box load 5–13 across the session, parallel lanes compiling) — **every wall
number below is PROVISIONAL per `wall-measurement-recipe.md`; the quiet
re-take is OWED.** The page and byte numbers are exact (allocation-shape
deterministic, no timing involved). The lane's run lives in
`lab/scratch/perf12-fill/`; the committed `results/baseline.json` is
untouched. Reproducing the A/B: snapshot `packages/compiler/dist` to
`lab/scratch/perf12-fill/base-dist` BEFORE rebuilding the compiler, then run
`ab.mjs` / `memab.mjs` (the scripts import that snapshot by path; the
snapshot itself was removed after the runs to keep the tree light).

## The survey

1. **Memory footprint** (fresh-instance page deltas through the real
   pipeline, `lab/scratch/perf12-fill/memab.mjs`): fir +685 pages (42.8 MiB)
   against the ~256 its data minimally needs after size-class rounding; fnv
   +45 pages (2.8 MiB) against ~17; luma +129 (exact — the perf9 bulk-fill
   path already owns its constant prefill); mandel +0 (no heap). The
   overshoot is the computed fills' doubling push sequence: each grow retires
   a block the bump allocator cannot reuse for the next (larger) class, so
   the peak bump high-water rides at roughly twice the final buffer.
   `perf10` had surveyed fir's fill for a *capacity-check* lever and refused
   an unguarded rewrite; the *memory* residue was open.
2. **Compiler complexity** (log-log curve fit over per-stage marginal times,
   `lab/scratch/perf12-complex/curve.mjs`, sizes x8): the checker's
   exhaustiveness walk is O(arms x variants) on big enum matches (slope
   1.83; 3200 arms = 109 ms), overload registration is O(members²) per name
   (slope 1.94; 3200 overloads = 1.14 s), wide-struct construction is
   O(fields²) through check+lower (1.65/1.74). Real workloads are far below
   the quadratic knee: the biggest match in std/examples/tests is ~125 arms,
   std carries no overload sets near the knee, so no real-program A/B ≥5%
   exists for these — REPORTED, not claimed. The audits' older items
   (big-match unreachable-arm scan, word-pack, inline, coalesce) are landed.
3. **Receiver-length tracking**: already banked by perf10 (condition-spelled
   loops stop calling len) plus hoist.ts's prologue loads — not re-done.
4. **FMA formation: refused without an A/B** — illegal, not unprofitable.
   The fir checksum sums raw f32 bit patterns (`f32::toBits`), bit-exact
   against the Rust reference, and LLVM contracts nothing without fast-math:
   a fused `a*b+c` changes the bits the checksum reads. The only legal fma
   is an explicit intrinsic spelling, which is a language-surface change,
   not this lane's lever.

## The lever

`presize.ts` — computed-fill pre-sizing: `fresh array + counting push loop
storing one computed scalar per iteration` becomes one exact-capacity
constructor call (`rho_array_new_cap*` / `rho_bytes_new_cap` — the prealloc
constructors perf11 shipped, reused here with no new runtime code) plus
bounds-proven `*_set_unchecked` element stores (the elision family's own
shape, so rc-insert's borrow fold, the loop hoist and strength reduction all
treat the rewritten stores like any renamed site), and one length store after
the loop from the counter's final value. The uniform-constant fills stay with
bulkfill (one `memory.fill` beats a store loop).

Soundness carries the perf9 family's law ("allocation timing is not
observable") and its accepted boundary (perf10's refusal was the *unguarded*
form; the landed bulk-fill helper carries the same one-big-allocation
physics, and the accepted resolution is that a program too big for its
ceiling traps under either strategy). The recognition law mirrors
bulkfill's, extended for computed values: fresh receiver, canonical
counting shape (`i` from 0, `i < n` over plain loads, one push, one +1
step), the bound written nowhere in the span/condition/body and at most once
in the function, every body instruction scalar and non-heap (heap-typed
pushes keep their pushes — the element's RC belongs to rc-insert's call
shapes).

Two shape details the composition forced, both learned from red tests:

- The store's index rides its own write-once copy of the counter — the
  exact shape the lowerer's `a.set(i, v)` emits — because the LCG
  recurrence unroll downstream clones the store segment per group element
  and substitutes the counter through those copies; an arg naming the
  counter directly clones unstepped and stores every group element at one
  slot (caught by the value-identity twin in `presize.test.ts`).
- The heap-element flag argument is a fresh const 0 (the pass only stores
  non-heap elements), and the value's `f32bits` argConv moves to the set's
  value position unchanged.

## Measured (same-process interleaved A/B, base dist snapshot vs new,
15 rounds median, checksums re-asserted every call; script
`lab/scratch/perf12-fill/ab.mjs`; five full runs 2026-12-17, load 5-13)

| kernel | wall (base → new) | peak pages (base → new) |
|---|---|---|
| fnv | −27.0% .. −54.8% across runs (≈−41% at the medians; 2.9→1.7 ms in a mid run) | 45 → 17 (**−62.2%**) |
| fir | −2.1% .. −12.1%, negative in all eight rounds (≈−6..−12% in the quieter runs) | 685 → 257 (**−62.5%**) |
| luma | ±3.5% (noise; bulkfill owns its fill — untouched) | 129 → 129 (±0) |
| mandel | −7.7% .. +16.4% (noise control: no heap at all) | 0 → 0 |

fnv clears the ≥5% bar decisively in every round; fir's wall is marginal on
a contended box (its fill is ~10% of its runtime) but every round reads
negative and its memory win is exact. Module bytes grow (fir 4875 → 6036,
fnv 4490 → 4788): the store loop is emitter-inlined per site and the LCG
unroll — which never fired on a push loop (its law demands the set shape) —
now composes on the rewritten loops, duplicating the fill body per the
owner's standing law that bundle size is not a quality axis.

## Verification

- `packages/compiler/test/presize.test.ts` — 17 tests: fires (word/f32/
  Bytes shapes, the LCG-unroll value-identity twin against a refused twin,
  zero/negative bounds, append-after-fill, counter readability) and
  refusals (uniform constants stay with bulkfill, heap values, second call,
  span-written bound, moving bound, guarded body, non-canonical step, two
  pushes, second fill loop on the same array, non-fresh receiver).
- Compiler suite: 2763 pass / 0 fail. The bounds/hoist refusal assertions
  were updated to pin their actual subjects (unchecked READS; the consuming
  loop only) — a presized build loop legitimately carries `*_set_unchecked`
  stores and hoist annotations now. `tools/reliability.test.mjs`'s two
  kind-2 record pins now expect the precise fill's own full allocation
  (`index >= 100000*4`) where they expected a doubling step ≤ 64 KiB: the
  trap kind, the operand law and the stranding count are unchanged — this
  is the perf10-surveyed boundary realized under the landed perf9 family
  law, now pinned instead of implied.
- `tools/claimcheck.mjs` — 426 green / 0 red, including the new
  `opt/presize-fires` probe (firing vs refused twin, identical checksums,
  zero leaks, body-count pin). `opt/bulkfill-fires`' twin is now presized
  (it IS the computed-fill family) — its pins re-taken (body delta 0, twin
  bytes ≥ 20, measured 32). `opt/walker-share-irshape` scopes its count to
  the tap loop (the fill loop now carries its own strength-reduced site).
- Pre-existing red found and NOT caused by this lane: `tools/oom-sim.mjs`
  fails identically on the base dist (patch-A hit count 6 vs expected 4 —
  some earlier landed helper added `memory.size` sites; the probe predates
  it and is not part of `pnpm test`). Left untouched: out of lane scope.
- `tools/fuzz.mjs` — see the run below.
- Full `pnpm build && pnpm test` green.

## Refused / reported

- **FMA formation** — refused by the bit-exact checksum law (above).
- **Receiver-length tracking** — banked by perf10 + hoist.ts.
- **Checker O(n²)s (big-match arms 1.83, overload registration 1.94,
  wide-struct 1.65/1.74)** — measured, reported, not claimed: no real
  workload reaches the knee (largest real match ≈125 arms), so no honest
  ≥5% real-example A/B exists. The synthetic shapes live in
  `lab/scratch/perf12-complex/` for a future lane.

## Resumption verification (2026-12-17, second session)

The lane was resumed from the uncommitted tree above; everything was
re-verified from scratch, no implementation change was needed:

- `pnpm build` green. Compiler suite **2763 pass / 0 fail** (the 17
  presize tests included); `tools/reliability.test.mjs` **31 pass /
  0 fail**; `tools/claimcheck.mjs` **GREEN=426 RED=0** (`opt/presize-fires`
  -> 39600, bodies 13/14; `opt/bulkfill-fires` re-taken pins hold at
  bodies 13/13, bytes 2866/2898 = 32 >= 20; `opt/walker-share-irshape`
  scoped to the tap loop, "shape pinned").
- Full `pnpm test`: tools chunk 444 tests / 437 pass / 7 skipped
  (opt-in browser + VS Code smoke) / **0 fail**; every package green
  except the ONE intended red: the site suite's markdown-parity test
  counts CHANGELOG.md's Unreleased bullets 58 vs CHANGELOG.zh.md's 57 —
  the EN-only changelog entry's zh mirror is the coordinator's merge-time
  job (the base commit's own message documents that pattern: "58/58
  parity" restored at merge). Everything else in the site suite,
  including the real-browser run, is green; packages cli 296, lsp 379,
  vscode 103, vite-plugin 18, playground 186 all pass. The earlier
  "full pnpm test green" line above was written before the changelog
  entry landed; at the final tree state the parity red is the expected
  hand-off.
- Memory A/B reproduced exactly with a fresh c02e1f95 base build
  (pages/bytes are deterministic, so these are exact, not samples):
  fir 685 -> 257 pages (module 4875 -> 6036 B), fnv 45 -> 17
  (4490 -> 4788 B), luma 129 -> 129 (module byte-identical), mandel
  0 -> 0; live 0 everywhere.
- Wall A/B re-run at loadavg 14-17 (heavier contention than the five
  original runs, PROVISIONAL as ever): fnv -34.1% in the one fir+fnv
  run; fir read +15.3% once during a load spike (base itself inflated
  31.3 -> 40.2 ms across adjacent runs) then -7.3% / -6.3% / -3.4% in
  three immediate re-runs — the negative-in-every-quiet-round pattern
  holds; checksums bit-identical across base/new in every call
  (fir 448388411, fnv 428237435). The quiet re-take stays OWED.
- Soundness spot-checks: `rho_array_new_cap`'s emitted body clamps
  n < 4 (negative included) to the plain cap-4 starter, so an
  under-size or negative bound degrades to the ordinary grow path and
  can never truncate; the pass's length store (offset 12) matches the
  fill-new body's layout (len 12 / cap 16 / data 20).
- Pre-existing red re-confirmed NOT lane-caused: `tools/oom-sim.mjs`
  throws `patch A hit 6 times, expected 4` identically on a fresh
  c02e1f95 base build and on the lane build (probe not part of
  `pnpm test`; left untouched).
- Fuzz: the default all-modes run is impractical on today's box (load
  14-17 with parallel lanes: every simulated run rides the 1200 ms
  run cap, so a single seed can take minutes and the 420 s budget
  cannot trip at a seed boundary — two attempts and the parallel
  `--quiet` run all sat in one seed far past budget). Bounded
  per-mode slices instead, all FUZZ OK / exit 0 against the lane
  build: expr 4000 seeds (formatter oracle 2777 compared, 1 s), mut
  4000 seeds (148 programs executed, 3841 cleanly rejected, 1 OOB
  run abandoned — generated mutations may legitimately trap), gen
  4000 seeds (7014 executed, 1121 mirror-checked), multi 4000 seeds
  (14074 executed), extern 4000 seeds (8000 executed, oracle 4000
  compared), inflate 1502 seeds in its budget (3004 executed), and a
  stress slice (x8 program sizes — the quadratic-checker territory
  this lane REPORTED) of 12 seeds (20 programs executed, FUZZ OK) —
  so the stall was one unlucky giant seed among the thousands, not a
  mode-wide cost. Every mode is FUZZ OK on the lane build; on a quiet
  box the full default all-modes run remains part of the quiet
  re-take that is OWED.

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
