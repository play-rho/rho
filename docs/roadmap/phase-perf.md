# Phase PERF — the performance line

**Status**: registered 2026-11-24. **Optimization rows have not
started**, deliberately: the register's ordering law puts the syntax
batch (`TODO.md` W.R19) before semantic optimization. A performance
change measured on a surface that is still moving would need new
benchmarks after every syntax landing. The platform prerequisites in
§5 belong to W.R20 and may land first.

This phase has **no end target**. It is the standing place for
optimization rows, added as evidence demands and closed with recorded
measurements; the phase itself remains open. "Faster" is not a row: a
row carries the bench that witnesses it and the number it moved.

## 1. The two layers

Every row names its layer, because the two are optimized with different
instruments:

- **Design** — data layout, ownership traffic, algorithm choice, API
  shape. Shows up in bytes emitted and instructions retired, and is
  cheapest to fix before callers depend on it.
- **Implementation** — passes, codegen choices, inlining, table
  placement, drivers. Shows up per site, and multiplies whatever the
  design already costs.

## 2. What is measured

`tools/bench_line.sh` is the evidence line: four benches (n-body,
json, hash walk, text parse) × three columns, median of 7. The
`README.md` table is this phase's front page. An optimization row
that moves no cell there is unfinished; a platform row in §5 instead
carries gate wall-time evidence.

Gate integration follows the cumulative tier definitions in
[`../targets.md`](../targets.md) §2:

| tier | benches | rule |
| --- | --- | --- |
| 0 (default) | n-body, json | a budget regression is a red leg |
| 1 | all four | budgets against the stored baseline |
| 2 | all four, plus the wasm-size column | budgets plus the size ceiling |

Budgets live beside the stored baseline, never inline in a script.

## 3. Design rows

| id | row | evidence |
| --- | --- | --- |
| P1 | **Escape analysis and frame slots** — a non-escaping literal that provably dies inside the function should not allocate, subject to `spec/spec.md` §8's weak/capture escape law | every struct literal is one `k.alloc` and every buffer one `k.buf_alloc` (defect L11) |
| P2 | **Bounds-check elision** — the index and slice checks are unconditional | `bounds_check` (lowidx.rho:219) emits Cmp+BrIf with no elision path — re-verified 2026-11-25 (defect L12) |
| P3 | **Ownership traffic** — rc/wrc pairs ride every copy; the walker table is the only type channel | the bench deltas track allocations, not arithmetic |
| P4 | **Iteration and container access** — `while` outnumbers `for`, and `Map.entries()/keys()/values()` return a fresh `Vec` | std census 2026-11-23 (3,619/1,372 whole-file); line-start re-count 2026-11-25: 3,411 vs 708 — the ratio story holds |
| P5 | **String building** — the `x = x + …` accumulation family; `std.text` returns spans, not substrings | std census 2026-11-23 (3,767); re-count 2026-11-25: 3,761 — unmoved |
| P6 | **std data structures** — grow policy, hash function, tombstone policy | defect L9; the 2026-11-25 audit names grow_to's two concrete seats: the make-fill writes all `want` cells before the copy overwrites the `n` live ones (up to 2× write amplification per growth — language-shaped, `make` has no uninit form), and the one-copy-step loop is the registered emitter-peephole target |

## 4. Implementation rows

| id | row |
| --- | --- |
| I1 | index and loop codegen: the arithmetic wrapped around a checked index |
| I2 | inlining for one-line accessors (`Vec.get`, `Map.has`): none today |
| I3 | walker-table placement and locality |
| I4 | rc elision at call boundaries (the A-class elision seat is the template) |
| I5 | the interpreter's dispatch — **the candidate LANDED before the phase was registered**: boot's `step` runs computed-goto direct threading over the 132-op table (fe676f3, 2026-10-23, the dt-experiment's shape); the row's remaining substance is what comes AFTER threading (superinstructions, hot-op inlining). The 2026-11-25 audit's readings: the interpreted json run retires 1.2–2.15G wasm instructions, nbody 2–4.3G (fuel binary-search), and a `sample` profile puts ~92% of the wall at top-of-stack in `step` smeared across the op bodies — no single dominant op, so the superinstruction row's named prerequisite is an op-frequency instrument (an env-gated counter array in `step`; a boot-side edit awaiting a free machine) |
| I6 | batch drivers: one process for N files — this is what makes the gate fast **and** what makes the compiler usable on trees |
| I7 | **the in-process build accumulation** — N sequential `driver.build_native` calls in ONE interpreted process slow down superlinearly: the 12-build honest-gates walk measured 2m20s–2m56s interpreted while the SAME twelve builds as twelve fresh processes answer ~2.3s each through the selfcli's per-process floor (measured 2026-11-27, session 197, chasing battery_native_v4's 45s per-case cap — the row was borderline green for its whole life and tripped the moment the machine got slower); the suspect seats are the driver's cross-build state that never resets (modsys's probes Map, the newline-offset carriers, the driver-graph module tables) — each build should pay for its own work, not the accumulated history of its predecessors |

I6 is a prerequisite of the gate's tier-0 time budget (§5), not merely
a performance idea: today the self printer pays a 1.56 s process floor
per file, and leg 2e formats ~400 files per run.

## 5. Platform work that this phase owns

The gate's own runtime is part of the line:

1. **Build once** — nine legs rebuild `libs/compiler/zz_selfcli.rho`
   independently (2i–2q). One artifact, reused.
   *Landed 2026-11-24 (cut 1): one shared build into /tmp, every
   sandbox copies it; measured, the build is 1.8s boot-native — the
   hoist's honesty is structural (one proven module), not wall time.*
2. **Batch per leg** — one driver process per leg instead of one per
   file (I6).
   *Landed 2026-11-24 for the printer's leg (2e): one interpreter
   process per 45-file chunk, four lanes, `driver.fmt_file` holding
   the whole fixpoint law in-process — the old leg paid a measured
   2.1s parse-and-link floor twice per file (~12.5 min over the
   178-file tree); the batch lands the same 178/178 green in 44s.
   Landed 2026-11-25 too (cut 3, session 192): 2d's re-host rows
   ride `runner.test_paths` in-process (tools/selfcli_batch.sh,
   the measured wall 6:32.69 → 3:40.28 under the resident ring
   flight), and leg 4's ~1000-file boot walk lanes four ways with
   the walk counted back whole. Owed on I6 still: leg 4's
   boot-side batch verb (CLI surfaces, post-park — the serial
   wall it removes is small on the boot road).
3. **Tiered execution** — `RHO_GATE_TIER` ∈ {0,1,2}, default 0; a leg
   declares its tier and a skipped leg prints `SKIP (tier N)` with the
   reason. Tier 0 is the everyday gate and must stay under ten minutes.
   *Landed 2026-11-24 (cut 1): the leg registry, per-leg tiers,
   honest SKIP reasons (the tier, or not-selected under
   RHO_GATE_ONLY), RHO_GATE_LIST as the plan mirror, and the ring
   guard on leg 1. The tier-0 wall owes one COMPLETE free-machine
   run including leg 1's rebuild and leg 2b, with host and concurrent
   workload recorded; partial or ring-concurrent timings are not the
   acceptance baseline (TODO.md W.R20).*
4. **Leg concurrency** — independent legs run concurrently under their
   own caps; the report keeps one line per leg.
   *Landed 2026-11-24 (cut 1): the nine sandbox legs in waves of
   four (the 2b wave law's measured-safe width), one log per leg,
   the report sequential; 97s under a resident ring flight — the
   two monster fixtures are the whole cost, the seven small
   fixtures answer in ~1s each.*
5. **Incremental reuse** — the check cache keyed per source hash, so an
   edit re-checks what changed (the ring's "cold consult" log is the
   measurement of what this costs today).
   *Verified already true 2026-11-24: `make clean` preserves
   build/ck (the store law) and the interpreted legs ride it warm —
   the residual 2.1s per-process floor is parse+link, not check;
   the ring's cold consult was sources genuinely moving, the cache
   working, not failing.*

Gate tiers are recorded per target in
[`../targets.md`](../targets.md); this phase owns the **bench budgets**
and the numbers, not the tier assignment. The tier-0 bench pair
landed 2026-11-24 as `tools/bench_gate.sh` + the baseline file
beside it (nbody 29.2ms → budget 45, json 58.5ms → budget 90;
recorded under a resident ring flight — conservative ceilings, the
release cut re-measures with the full line).

## 6. Order

1. The tier mechanism and the build-once hoist land first: they are
   platform, not optimization, and they shorten every later loop.
2. W.R19 lands and stabilizes. The benches are re-taken once, as the
   phase's baseline.
3. P1 and P2 are the first two rows: they are design decisions that
   later code would otherwise grow around.
4. I6 rides the tier work (same change).
5. Rows then enter by bench delta: the worst cell first.
