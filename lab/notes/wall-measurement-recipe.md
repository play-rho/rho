# Wall-measurement recipe

Lab wall-clock numbers are only comparable when the machine is quiet; this
file is the exact recipe for a measurement run.

## Quiet-window preconditions

1. `uptime` — the 1-minute load average must be **< 1.5** and stay there for
   the whole run (check again between kernels). No other measurement,
   browser, or build running.
2. Plugged in / no thermal throttle: `pmset -g therm` shows no throttle; the
   first kernel's numbers should reproduce within a few percent of a repeat.
3. Same toolchain as `lab/results/baseline.json` records (Node version, rustc,
   wasmtime) so the columns stay comparable.

## Commands

```
pnpm build && node lab/run.mjs            # rewrites results/baseline.json + rust/prebuilt/
```

`lab/run.mjs` asserts the rho/Rust/JS checksums agree before recording anything
(the goldens in `baseline.json` must not move — the kernels are bit-exact and
any checksum drift is a miscompile, not a measurement). To measure without
churning the committed artifacts:

```
pnpm build && node lab/run.mjs --out results/<pass>.json
```

## Quoting rules

- `lab/README.md`'s baseline table updates from a churn-guarded run — the
  min-of-9 method with the 3 re-runs within 1.5x of the batch min — with the
  machine's load recorded (`results/baseline.json`'s `load_note` and
  `churn_guard` carry both).
- The quiet window is the bar for quoting walls without a load caveat: a
  number quoted outside `lab/results/` and the pages fed by it should come
  from a run that met the preconditions above, or must state its load.
- A ledger row's currency is machine-checked, never assumed: `node
  lab/walls-retake.mjs --currency` names every retake row whose measured
  program or harness bytes drifted from its capture anchor (the row's own
  `capture` block, the record's 40-hex tree slot, or the record's landing
  commit), and `tools/walls-retake.test.mjs` holds `lab/walls-ledger.json`'s
  committed `currency` block to exactly that set — a stale row is re-taken
  under this recipe's gate or named in the block in the same commit, never
  silently quoted on.

## Named budgets

The memory-bounded runner's named ceilings and the measurements that moved them.

- `pnpm test`'s ndarray leg (`tools/ndarray-tests.test.mjs`): defaults 2048/4096 MiB until 2026-12-28, when the ndarray storage/array suites (the
  `NdArray[T]` handle and its views) pushed the leg's peak to 2150.5 MiB process / 2166.1 MiB tree (measured on an M4 Pro, one warm run, exit 0
  under 4096/8192) — the leg now names 4096 MiB per process and 8192 MiB per tree in the root `test` script. Its prior peaks are in
  `lab/results/memdiet-pool-ab.json`.
- `pnpm test:soak` (the compiler's `stack-safety.test.ts` pins): defaults 2048/4096 MiB until 2027-01-01. History: the file peaked 1398 MiB under
  the defaults when the seal-marker cure landed (2026-12-29), then 1324 MiB quiet / 1555.0 loaded at the 2026-12-31 re-measure (the move-repair
  walk's size gate plus the rename pins' decline face; "no bump" recorded then). The straddle moved the name: at master 2d1afed12 (12-core
  M-series, 24 GiB) a take riding sibling lanes at 1-minute load 3.2–6.9 was killed exit 137 at 2091.2 MiB process peak (tree 2182.0 MiB, 8.1 s
  in) — the nine-pins-one-process accumulation plus GC timing, not any one pin: every per-pin face stayed flat at its 2026-12-29 reading
  (counting-loop 20000-arm 1462.2 MiB, build-law 1397.7, dead-code 726.3, 7000-arm 765.6); solo re-runs read 1750.8 and 1631.9 MiB, and a
  heavier-name take (8192/12288) completed at 1503.8 MiB. The root `test:soak` script now names 4096 MiB per process and 8192 MiB per tree —
  one step up, 2x the recorded quiet class, the same response the ndarray leg's re-names followed.
