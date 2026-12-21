# The engines note: the wasm start-up split and the per-commit regression flags

Todo 20's Measurement row, measurement-only lane (no compiler change rides
it). Two deliverables: the per-engine start-up split
(`tools/engine-startup.mjs`, committed record
`lab/results/engine-startup.json`) and the per-commit regression-flag gate
(`tools/regression-flags.mjs`, manual/pre-release, not wired into the fast
suite). This note carries the engines this machine offered, the split they
charge, the tool contracts, and the re-run law.

## 1. What "running a rho module" costs per engine

rho's execution policy is "standard WebAssembly, WASI preview1 in and out"
— so the population of engines that can run a rho module is every wasm
engine that answers `wasi_snapshot_preview1` imports, not one chosen
runtime. The compiled lab kernels (mandel, fft, resize, json at the tool's
own small size table) import exactly `fd_write` and `proc_exit`, so each
engine leg needs only that shim: the tool's generated drivers bind a
minimal fd_write/proc_exit pair (the same observable contract the CLI's
WASI shim keeps), and every engine must print the golden checksum line the
harness fixed with its own untimed run first — a wrong engine answer is a
hard per-kernel error, never a timing row.

The split, per engine per kernel:

| Phase | What it is | Where it is timed |
| --- | --- | --- |
| `boot` | the engine process itself on an empty script | the harness's spawnSync wall, identical measurement for every engine |
| `module` | bytes → `WebAssembly.Module` (the engine's wasm compiler) | inside the engine's driver, the engine's own timer |
| `instance` | `Module` → `WebAssembly.Instance` with the imports bound | in-driver |
| `first` | the first `main()` call (lazy tier entry, first-touch of memory) | in-driver |
| `steady` | min-of-N further `main()` calls (the kernel's throughput) | in-driver, churn re-check (re-min within 1.5x of the batch min) under a wall budget |

Engines are interleaved inside every round (the starting engine rotates
round to round), the record keeps the min across rounds per metric, and
`loadavg` rides the record — the machine may carry parallel lanes while a
run happens, and mins across interleaved rounds are the honest floor under
that load. The tool asserts values only (checksums, zero live heap
objects) and never wall-clock; it exits 0 with any engine set.

## 2. The engines this machine offered

Reference machine: Apple M4 Pro (darwin arm64 25.2.0), Node
`v26.15.0` (V8 14.6). Probed, in order:

- **Node's V8** — the baseline, always present (the harness runs on it).
- **JavaScriptCore** — the macOS system `jsc` at
  `/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc`
  (the tool probes the framework's Helpers/Resources paths under Current
  and A, then `which jsc`; `RHO_JSC` names one explicitly). It runs the
  shell driver: no file I/O, so the driver embeds the kernel spec with the
  modules base64-encoded.
- **bun** — `which bun` (`RHO_BUN` to name one); bun embeds a newer JSC
  and runs the same host driver node runs, so it is a second JSC data
  point with a different framework vintage.
- **SpiderMonkey** — `which spidermonkey`, `which js`, the Homebrew cellar
  under `/opt/homebrew/Cellar/spidermonkey` (and `/usr/local/...`);
  `RHO_SPIDERMONKEY` names one. **Not present on this machine** — the tool
  prints a named SKIP row and exits 0; it is never brew-installed for a
  measurement. When one appears, the same shell driver runs (the driver
  body is deliberately conservative JavaScript: no imports, no `atob`, a
  timer fallback to `Date.now` recorded as such).

## 3. The committed split

(lab/results/engine-startup.json; the numbers below are that record's —
re-take with `node tools/engine-startup.mjs --out lab/results/walls-retake/engine-startup.json`
under the walls-ledger's quiet gate before quoting them anywhere.)

| Kernel (size) | phase | node / V8 14.6 | jsc 21623 | bun 1.3.13 (JSC) |
| --- | --- | ---: | ---: | ---: |
| boot (empty script) | process spawn wall | 29.50 | 5.30 | 10.80 |
| mandel (100x62, 4335 B) | module / instance / first / steady ms | 0.01 / 0.04 / 1.96 / 0.77 | 0.12 / 0.06 / 1.66 / 0.80 | 0.12 / 0.07 / 1.81 / 0.72 |
| fft (4096 pts, 11127 B) | module / instance / first / steady ms | 0.01 / 0.03 / 0.70 / 0.13 | 0.14 / 0.04 / 0.68 / 0.10 | 0.15 / 0.04 / 0.66 / 0.13 |
| resize (256x256→64x64, 9283 B) | module / instance / first / steady ms | 0.01 / 0.02 / 1.39 / 0.36 | 0.10 / 0.04 / 1.52 / 0.32 | 0.11 / 0.03 / 1.54 / 0.46 |
| json (~64 KiB doc, 56639 B) | module / instance / first / steady ms | 0.02 / 0.03 / 23.55 / 7.69 | 0.22 / 0.46 / 16.16 / 7.36 | 0.22 / 0.07 / 15.89 / 7.17 |

(steady is min-of-9 in-driver calls per round, min across 9 interleaved
rounds; the record's `churn_ok` marks resize false on all three engines —
the same burst touched that kernel's rounds on each, which is exactly
what the guard is for — and every other cell green; the whole-run driver
wall per engine is node 212.1ms, jsc 173.4ms, bun 177.9ms, all four
kernels included. The run carried loadavg 22.01→20.57, recorded in the
record per the method.)

The reading that matters:

1. **The engines converge at steady state.** jsc's steady column sits on
   node's within a few percent on every kernel (mandel 0.80 vs 0.77ms,
   fft 0.10 vs 0.13ms, json 7.36 vs 7.69ms) — JSC's OMG tier catches the
   hot loops, so a rho module that survives its first call runs at the
   same speed whichever of these engines answers the WASI imports. The
   start-up phases, not the steady state, are where the engines differ.
2. **Module compile is V8's start-up edge, one order of magnitude.**
   V8 turns these 4-57 KB modules into a `WebAssembly.Module` in
   0.01-0.02ms; the JSC family charges 0.10-0.22ms (jsc) / 0.11-0.22ms
   (bun, same family, newer vintage — bun's instance column runs the
   widest spread on the allocation-heavy kernel, 0.03-0.07ms vs V8's
   flat 0.03-0.04). For rho's start-up story this line is small against
   the first call everywhere, but it is the one phase an embedder pays
   purely on the engine's compiler.
3. **The first call dominates start-up, and tier-up pays it back.**
   Every kernel's first main() costs 2-30x its steady call (json: 23.6ms
   first vs 7.7ms steady on node; the allocation-heavy parser's first
   call builds the same heap shapes twice as the tiers warm). jsc's CLI
   tiers up these kernels within the first call and lands at node's
   steady state — the earlier fear that a standalone shell would sit on
   an interpreter tier does not survive measurement: on this machine's
   jsc the steady column proves the optimized tier ran.
4. **The allocation-bound kernel is engine-independent.** json's steady
   7.2-7.7ms is identical across all three engines: a workload dominated
   by the module's own GC/RC runtime (rho's linear-memory object model)
   does not care which engine executes it — portable codegen, one cost.
5. **Boot is the engine binary's, not the module's.** The standalone jsc
   boots in 5.3ms, bun in 10.8ms, node in 29.5ms — measured at load ~21
   with min-of-9 spawn rounds; a `rho`-shaped CLI embedding JSC or
   SpiderMonkey would pay the same few milliseconds before its first
   module.

## 4. The per-commit regression flags

`tools/regression-flags.mjs` re-runs the committed lab kernel records
against fresh runs of the same kernels on the current compiler and flags a
regression only when the fresh wall is provably worse than the committed
bar. Manual/pre-release by design — the fast suite stays
wall-clock-free; this is the tool you run before a release or after a
compiler-pass change:

```
pnpm build && node tools/regression-flags.mjs
    [--families compute,escape,rcborrow,vec]   # default: all four
    [--factor 1.5]                             # flag threshold over the bar
    [--results-dir lab/results]                # where the bars live
```

Exit 0 when everything is within band or unjudged; exit 1 when at least
one FLAG fired — and a FLAG means "re-measure under the quiet-window
recipe (lab/notes/wall-measurement-recipe.md)", not "guilty": the tool
prints fresh-vs-bar, both churn guards and the load so the human call is
informed.

The guards, in the order they run (the wall-pins.ts law applied across
runs instead of inside one process):

1. **Calibration** — the compiler's fixed-instruction kernel
   (`packages/compiler/src/calibration.ts`) runs before anything
   compiles; a uniformly slow machine skips the whole run with a named
   reason and exits 0. Uniform slowdown has no churn spread to see, so
   this gate is what catches it (wall-pins.ts's header carries the full
   argument).
2. **The committed bar's own churn guard** — a bar whose record says its
   churn re-check failed is not a bar; the kernel is unjudged, named as
   such (`rcborrow.json`'s json@8MiB leg sits there today).
3. **The fresh churn guard** — house timing (3 warm-ups, min-of-9, 3-run
   re-check within 1.5x); a fresh run that fails its own re-check is
   unjudged.
4. **The factor** — flag only when fresh_min > bar × 1.5 (the same margin
   the house churn guard uses; mins are the load-robust estimator on both
   sides, and the committed bars were taken under recorded parallel load,
   so a quiet fresh run sits at or below a healthy bar).
5. **The checksum law** — every fresh kernel must print the exact value
   its record committed; a mismatch is STALE — reported loudly, never
   compared.

The families, each re-running its record's own kernels through the same
route its harness used: `compute` (compute-baseline.json: fft, resize,
json), `escape` (escape-stack.json's six kernels — the bar is the post
side, so the current pass must keep performing like the committed pass
build), `rcborrow` (rcborrow.json — the bar is the on side, the default
build keeps the pass), `vec` (vec-autovec.json — both spellings re-run, n
and reps read from the record, either side regressing flags). The kernel
spellings that live inline in the era harnesses are pinned in the tool;
the checksum law is what catches drift between those pins and the sources
that produced the bars.

Three facts the first runs surfaced, each one the guard law doing its job:

1. **A FLAG must be re-measured quiet before believing — observed, not
   hypothetical.** The first full run rode loadavg ~55 (other lanes on
   the machine) and flagged `compute/json` at 2.16x its bar (fresh
   66.18ms vs bar 30.67ms, the fresh churn guard green); the quiet
   re-run (calibration 1.00x, load 20.8→15.8) measured the same kernel
   at 30.50ms = 0.99x of the same bar and flagged nothing. The quiet
   run's full verdict: every judgable row across the four families sits
   at 0.88x-1.07x of its committed bar — 0 flags, exit 0.
2. **Faster-than-bar rows are how landed levers show up, not noise.**
   `rcborrow`'s structChurn@2M reads 0.03x of its bar (fresh 0.57ms vs
   the committed on-side 20.95ms): that bar predates the
   escape-promotion landing, and the shape it measured — a struct
   rebuilt every iteration for 2M iterations — is exactly the shape the
   pass dissolves. The tool only flags slower-than-bar, so a bar left
   behind by a later lever reads as a wide green band; the notes of the
   lever that moves a bar are where the story lives, and a walls-retake
   quiet re-take is what tightens it again.
3. **The guards fire on real records, not just in tests.** `rcborrow`'s
   json@8MiB leg is permanently unjudged (its committed bar's own churn
   re-check failed — guard 2 refuses it by name); and during the
   uniformly-slow window the whole tool skipped with the calibration
   message and exit 0 (kernel 30.1ms vs the 8.0ms anchor = 3.8x —
   guard 1), exactly the misbiased-clock red the guard exists to
   prevent.

## 5. Maintenance

- New committed wall record under `lab/results/` → add its ledger row
  (`lab/walls-ledger.json`); the coverage law is a fast-suite leg.
- Engine binaries move or appear: `RHO_JSC` / `RHO_BUN` /
  `RHO_SPIDERMONKEY` name one explicitly; the skip rows name the probes
  they tried.
- The regression bars age with the records they ride; when a re-take
  refreshes a record under the walls-ledger's quiet gate, the flags tool's
  bar moves with it — no separate configuration anywhere.
