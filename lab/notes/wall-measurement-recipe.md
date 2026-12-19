# Wall-measurement recipe for the perf lane's levers (2026-12-14)

The 2026-12-14 perf lane (branch `lane-perf`, uncommitted) landed three codegen
levers and skipped wall measurement because the machine was busy with parallel
lanes (load average 3.65 sustained, threshold 1.5). The quiet-window numbers are
owed; this file is the exact recipe.

## Quiet-window preconditions

1. `uptime` — the 1-minute load average must be **< 1.5** and stay there for
   the whole run (check again between kernels). No other lane, browser, or
   build running.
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
any checksum drift is a miscompile, not a measurement). To lane-measure without
churning the committed artifacts:

```
pnpm build && node lab/run.mjs --out results/lane-perf.json
```

Expectations to check the numbers against (from the attribution, not from wall
claims — the quiet window decides):

- **luma**: the LCG recurrence rewrite (lcgunroll.ts) breaks the serial imul
  chain; the attribution's source-level experiment measured -34% on the whole
  kernel and the IR-level rewrite additionally strength-reduces the four
  grouped stores. A busy-machine interleaved A/B (grouped fill vs its own
  serial twin, same process) showed the fill portion at 2.14x. Quiet-window
  expectation: luma meaningfully below the 2.48x baseline ratio; treat 1.4-1.7x
  as the plausible band, parity needs the temp-local coalescing that is still
  unlanded.
- **fnv**: the `for b in buf` hash loop now strength-reduces its element read
  (the const-init cursor fix). The attribution says fnv is chain-bound at
  ~1.23x, so expect little wall movement; the instruction-count win is real
  but mostly hidden.
- **fir / mandel**: no lever targeted them; expect ratios unchanged (fir
  ~2.38x, mandel ~1.03x). fir's remaining gap is the tap-loop shape
  (temp-local coalescing + unroll — still unlanded, see
  lab/results/perf-attribution.json priority 2).
- Module bytes: luma grows (the 4x group + tail duplicate the store segment);
  the kernel budgets are committed bytes x 1.25 and `tools/lab.test.mjs` still
  enforces them.

Update `lab/README.md`'s baseline table only after the quiet-window run, and
keep the "must be re-measured before quoted" rule for every number.

## 2026-12-16 re-take status (perf8 fir + perf9 bulk-copy quiet numbers)

Owed. The 2026-12-16 session merged perf8's provisional fir 1.28x and perf9's
contended A/B (-92.8% copy / -94.5% fill) and armed the quiet watcher three
times (load<1.6 before AND after a 120-150 s settle): every attempt rebounded
to 2.2-2.7 — the machine carried interactive use (Chrome, Spotlight mdworker,
XProtect, mediaanalysisd) through 04:30-04:45 CST. A long-cycle watcher (5 min
poll) stays armed; `pnpm build && node lab/run.mjs` runs the moment a window
holds, and the goldens' own checksum assertions gate the record.

## 2026-12-19 status: the record arrived churn-guarded; the quiet window stays owed

The walls this file owed were re-taken on 2026-12-19 — not in a quiet
window, but with the house min-of-9 churn-guarded method under load ~20
(parallel lanes on the box; every column's guard passed). The committed
record (`results/baseline.json`, with its `load_note` and `churn_guard`)
and `lab/README.md`'s baseline section tell it: mandel 1.13x, luma 1.03x,
fir 0.60x, fnv 0.63x of Rust on V8. Two consequences for this recipe:

- The "update the baseline table only after the quiet-window run" rule
  above predates the churn-guard house method. The table now updates
  from a guarded run with its load note recorded; the quiet window
  remains the bar for quoting walls without that caveat.
- The quiet-window re-take itself stays owed for the published site
  numbers (`lab/README.md`, "Baseline"): the preconditions above are
  still its recipe — a window that holds — and the lever expectations
  above are historical (the levers that landed since moved fir and luma
  past their predicted bands).
