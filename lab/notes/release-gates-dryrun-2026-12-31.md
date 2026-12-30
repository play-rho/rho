# Release-gate dry run — 2026-12-31 (lane gaterun)

A survey of `docs/release-gates.md`'s table, run today so the cut's lead
executes against a recorded state instead of guesses. One gate at a time,
sequentially; every command launched through the memory-bounded runner
(`python3 tools/memwatch.py run --process-mib <p> --tree-mib <t> --timeout <s> -- <cmd>`)
with the lane registry (`RHO_MEMWATCH_REGISTRY=$PWD/.memwatch-registry`);
`pnpm install --prefer-offline` first; the two gates whose table command
already wraps the runner ran as written.

Conditions: worktree `worktrees/gaterun`, branch `lane-gaterun`, base
`master` `545b4d420`, Node v26.15.0, pnpm 10.13.1, 12-core arm64 / 24 GiB.
The machine carried four concurrent lanes the whole time — the 1-minute
load average moved between ~4 and ~22 — so every green below is a
loaded-machine green. No memwatch kill happened anywhere: no gate asked
for a bigger budget than the one it ran under.

Verdict classes used below: **GREEN** (ran, exit 0, zero failed/skipped
tests), **RED** (ran, the gate's own judgment is red), **NOT RUN**
(unrunnable today, reason stated), **SMOKE** (a short stand-in, not the
gate's full command).

## The table

| gate | command as run | verdict | the exact line | what turns it green at the cut |
| --- | --- | --- | --- | --- |
| `build` | `pnpm build` (the script wraps the runner, 4096/8192) | GREEN | `build-tree-check: git status carries no .rho.d.ts trace — clean` (exit 0) | nothing — rerun as is |
| `typecheck` | `memwatch run 4096/8192/900 -- pnpm -r typecheck` | GREEN | exit 0, every package `typecheck: Done` (peak 605.3 MiB) | nothing — rerun as is |
| `probes` | `memwatch run 8192/16384/1800 -- node tools/claimcheck.mjs` (unfiltered) | GREEN | `GREEN=1090 RED=0` (86.2 s, peak 1431.0 MiB) | nothing — the tally is the gate and it holds |
| `metadata` | `memwatch run 2048/4096/300 -- node --test tools/versions.test.mjs` | GREEN | `tests 8 pass 8 fail 0 cancelled 0 skipped 0` | nothing — rerun as is |
| `sync-check` | `memwatch run 2048/4096/600 -- node tools/sync-check.mjs` | GREEN | `sync-check: GREEN — 15 rho source packages in sync with their rho.toml projections` | nothing — rerun as is |
| `security-policy` | `memwatch run 2048/4096/300 -- node --test tools/security-policy.test.mjs` | GREEN | `tests 5 pass 5 fail 0 cancelled 0 skipped 0` | nothing — rerun as is |
| `bench-programs` | the table's own command: `memwatch run --timeout 3600 -- node lab/bench-run.mjs` | GREEN | all three programs compiled, ran, pinned (`fib(30)` 832040, `structChurn(50_000)` 1250125000, `sumLoop(1_000_000)` 500000500000), `Live Objects 0` on every row (wasmtime 52.0.1 aboard, 0.42 s) | nothing — rerun as is |
| `suite` | `pnpm test:all` | NOT RUN | — | the gate's verdict tolerates zero named-guard skips, so it needs the quiet machine (and the whole corpus: fast + browser + Electron + soak). This survey ran on a machine carrying four lanes (loadavg to ~22). Command stated; run it quiet at the cut. |
| `pack` | `memwatch run 4096/8192/1800 -- node --test tools/publish.test.mjs` | GREEN | `tests 120 pass 120 fail 0 cancelled 0 skipped 0` (43.0 s) | nothing — rerun as is |
| `consumer` | `memwatch run 4096/8192/1800 -- node --test tools/libpack.test.mjs` | GREEN | `tests 4 pass 4 fail 0 cancelled 0 skipped 0` (tsc --strict accept + refuse, two-library Node run, isolated-prefix install) | nothing — rerun as is |
| `isolated-consumer` | `memwatch run 4096/8192/1800 -- node --test tools/isolated-consumer.test.mjs` | GREEN | `tests 14 pass 14 fail 0 cancelled 0 skipped 0` (variant A tarball-alone and variant B shared both whole; the load gate passed at its pre-flight) | nothing — rerun as is; on a saturated machine its spawn legs skip by name and the zero-skip verdict would red |
| `site` | the table's own command plus a named wall: `memwatch run 4096/8192/1800 -- pnpm --filter @play-rho/site build` | GREEN | exit 0, `Done` (peak 2244.8 MiB process / 2928.7 MiB tree — the ~2 GiB build fits its 4096/8192 name with room) | nothing — rerun as is |
| `fuzz` | SMOKE only: `memwatch run 8192/16384/900 -- node tools/fuzz.mjs --mode all --start 9100000000 --seeds 150` | SMOKE GREEN | `FUZZ OK — 150 seeds, 201 programs executed, 26 cleanly rejected, 22 mirror-checked, ... formatter: 133 structural, semantic oracle 62 compared / 26 skipped` (47.9 s, peak 448.4 MiB) | the gate itself is `pnpm fuzz` — the full default campaign (4000 seeds) through the runner (timeout 900). The smoke clears the tree; the campaign still owes its full run at the cut. |
| `freeze` | `memwatch run 2048/4096/600 -- node tools/freeze-check.mjs` | PASS (computable legs) | `freeze-check: leg 1: no breaking entry in [Unreleased] across the section's whole recorded history (884 commits) — the calm holds`; `freeze-check: leg 2: the syntax index is green`; `freeze-check: PASS — the freeze criterion's computable legs are green` | leg 3 is `node tools/release-gate.mjs` green — the full runner, which rides `suite`; it is unproven today by the same quiet-machine debt |
| `numerical` | `memwatch run 2048/4096/300 -- node lab/numerics/gate.mjs --verdict lab/results/numerics-census.json` | RED | `PROMISE rows=175 pass=127 miss=48 unmeasured=0 findings=6` | the pre-re-take state, as expected: the runner reds the gate on any promise miss. All 48 misses carry their filed compiler gaps (`vectorizer-refusal`, `wrapper-chain`, `param-bound-checks`); none is unmeasured. Details below. The census re-take cures this row, not a code fix. |
| `perf-record` | `memwatch run 2048/4096/300 -- node tools/release-gate.mjs --only perf-record` | PASS (record) | `[PASS] perf-record  record  0.0s  the committed lab record against the 1.5x-of-Rust law`; `1 pass, 0 failed gate(s), 0 red record(s)` | nothing — the committed `lab/results/baseline.json` (dated 2026-12-21; kernels `mandel`, `fir`, `luma`, `fnv`) holds the 1.5x law. A fresh quiet `pnpm bench` re-record is the cut-day nicety, not a red. |

## The numerical gate's red, spelled out

The verdict recomputed every promise verdict from the committed census
(`lab/results/numerics-census.json`; the record is the whole input — no
measurement, no build). Tally: **175 promise rows, 127 pass, 48 miss, 0
unmeasured, 6 findings** (rows named as carrying no promise floor —
`ndarray/numeric.axpyShared-f32`, `kernels/reduce.sumSharedWorker-f64`,
`kernels/reduce.sumSharedPooled-f64`, `kernels/gemm.matmulSharedF64-f64`,
`kernels/gemm.matmulSharedF32-f32` — named, never silently passed).

The 48 misses, grouped:

- The `cmath` group dominates (44 of 48): every complex-math kernel's
  `acceleration` promise on v8 and wasmtime reads a fraction of the 2.5x
  bar (0.16x–0.97x typical; the wasmtime `magnitude` rows print negative
  ratios — the SIMD-off twin is slower there), every one filed against
  `vectorizer-refusal` (and `wrapper-chain` on wasmtime). Two parity
  misses ride the 1.1x scalar bar: `cmath.realScaleIntoC128-f64/parity:v8`
  at 1.484x and `ndarray/numeric.sort-f64/parity:v8` at 1.875x, both
  filed `param-bound-checks`.
- `lab/kernels.fft-f64/acceleration` on both engines at both point
  counts: 0.997x–1.040x against the 2.5x bar, filed
  `vectorizer-refusal` (+`wrapper-chain` on wasmtime).
- The memory-bound band's two misses against the 1.5x copy floor:
  `kernels/vector.sub-f64/memoryBound:v8` at 1.549x and
  `kernels/intvector.mul-i32/memoryBound:wasmtime` at 1.567x, both filed
  `vectorizer-refusal, wrapper-chain`.

(An earlier cut-scope estimate said ~46 misses; the current census reads
48. The number moved because the census moved; the tally line above is
the state of record.)

## Lane notes

- One process slip, recorded for honesty: a probe of the fuzz tool's
  flags (`node tools/fuzz.mjs --help`) was launched bare — the tool
  ignores unknown flags and started its default 4000-seed campaign; it
  was killed within seconds (verified gone via `pgrep`), before any
  finding printed, and its seeds consumed nothing. Everything else on
  this page ran under the runner.
- The `site` build's measured peak (2244.8 MiB process, 2928.7 MiB tree)
  confirms the table's 4096/8192 name; no budget moved.
- The `isolated-consumer` gate is the one row whose green is
  load-sensitive on spawn legs (the named-line skip); today its load
  gate passed and all 14 tests ran whole.
- Trees stayed clean throughout (`git status` empty after the build
  gate's hygiene check and at every later look).
