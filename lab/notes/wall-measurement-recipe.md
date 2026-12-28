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

## Named budgets

The memory-bounded runner's named ceilings and the measurements that moved them.

- `pnpm test`'s ndarray leg (`tools/ndarray-tests.test.mjs`): defaults 2048/4096 MiB until 2026-12-28, when the ndarray storage/array suites (the
  `NdArray[T]` handle and its views) pushed the leg's peak to 2150.5 MiB process / 2166.1 MiB tree (measured on an M4 Pro, one warm run, exit 0
  under 4096/8192) — the leg now names 4096 MiB per process and 8192 MiB per tree in the root `test` script. Its prior peaks are in
  `lab/results/memdiet-pool-ab.json`.
