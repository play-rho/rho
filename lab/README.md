# Performance lab

The kernel suite the roadmap measures itself against (spec/roadmap.md): four
numeric kernels, each written three times over the same
algorithm, the same deterministic input generation, and the same exact
checksum definition. Every later optimization pass measures itself against
the committed numbers in `results/baseline.json`.

## Layout

| Path | What it is |
| --- | --- |
| `kernels/<name>.rho` | Self-contained rho programs that print one line `checksum <integer>` |
| `kernels/<name>.mjs` | Plain JavaScript functions returning the checksum |
| `kernels/fir-simd.rho` | The fir kernel's four-lane SIMD companion — outside the registry (the lab does not time it); the website's live bench embeds and gates it |
| `kernels/bench/` | The benchmark-suite trio (fib30, sum-loop, struct-churn) that `bench-run.mjs` compiles, runs and times — outside the registry (the lab times only the four kernels above); the landing page's benchmark table embeds the same three sources |
| `rust/` | One cargo workspace (std only, zero crates, builds `--offline`) exporting a `*_checksum` function per kernel |
| `common.mjs` | The kernel registry: DEFAULT and SMALL parameter sets, the rho size rewriting, shared helpers |
| `run.mjs` | The measurement runner; writes `results/baseline.json` and prints the table |
| `bench-run.mjs` | The benchmark-suite runner: compiles every `kernels/bench/*.rho` with the built compiler, runs each module in Node and, with `wasmtime` on PATH, there too, checking each result and the leak count |
| `results/baseline.json` | The committed baseline: date, machine line, method, per-kernel timings, startup, module bytes, goldens |
| `rust/prebuilt/lab-kernels.wasm` | The built Rust module, refreshed by `run.mjs`; the regression test rebuilds from source when cargo is available and falls back to this copy when it is not |

The four kernels:

| Kernel | Work | Checksum (exact everywhere) |
| --- | --- | --- |
| `mandel` | Mandelbrot escape counts, f64, 1600×1000, up to 255 iterations | sum of escape iteration counts |
| `fir` | 32-tap FIR filter over 2^21 f32 samples, fixed coefficients | sum of the raw f32 bit patterns of the outputs (bit-exact) |
| `luma` | luma reduce (BT.601 weights, integer) over an RGBA8 buffer 1920×1080, 20 frames | sum of luma bytes |
| `fnv` | FNV-1a 64 over a fixed 1 MiB pseudo-random byte buffer | the digest (seed fixed once so it stays below 2^63; rho prints the signed i64 reading, which is the same digits) |

Inputs come from a shared 32-bit LCG (`state = state * 1664525 + 1013904223`,
wrapping; bytes `(state >> 16) & 0xFF`, samples a power-of-two scaling of the
same word) so all three implementations see identical data. All arithmetic in
the checksum paths is integer or exact, so any divergence between the three
implementations is a real semantic difference and fails the test.

Sizes are configurable. Every kernel has DEFAULT parameters (what `run.mjs`
records) and SMALL parameters (what `tools/lab.test.mjs` runs, with their own
golden checksums recorded in the same baseline). The rho sources keep their
sizes in small `fn width() -> i32 { ... }` functions; `applySmallSizes` in
`common.mjs` rewrites them for the test and fails loudly if the shape drifts.

The FIR checksum reads each output's bit pattern through the `f32::toBits()`
intrinsic (a wasm `i32.reinterpret_f32`), one instruction per output. The
2026-12-12 baseline predates that intrinsic: `fir.rho` then rebuilt the
IEEE-754 pattern arithmetically (scale into [1, 2) with exact powers of two,
saturating cast for the 24-bit significand, subnormals and the sign handled
separately), and that reconstruction was part of rho's FIR time.

The 2026-12-13 re-measure shows that win more than offset by a cost the old
baseline never paid: it predates bounds-checked element access entirely
(`array.get` checked nothing then). Today every access compares against the
length, and the exclusion pass only elides checks its analysis can prove —
`for`-over-array and snapshot-length loops — which the FIR and luma kernels'
`xs.get(idx - k2)`-shaped index arithmetic is not (the counting and interval
range analysis, landed since this re-measure, is what proves those). Net: fir 104 -> 135 ms, luma 276 -> 338 ms against a
Rust reference whose LLVM proves the same ranges, and modules that shrank
(fir 6366 -> 4583 bytes, the `f32_bits` reconstruction gone). The reclaim
path is the range analysis, not fewer checks.

## Method (2026-12-13, same method as 2026-12-12)

- Machine: Apple M4 Pro, darwin arm64 25.2.0. Node v26.15.0 (V8
  14.6.202.34-node.58) for rho-on-V8 and JavaScript; rustc/cargo 1.92.0 for
  the Rust reference (`cargo build --release --offline --target
  wasm32-unknown-unknown`); wasmtime 40.0.0 for the rho CLI column.
- Timing (2026-12-19 method): 3 warm-up calls, then the MIN of 9
  wall-clock times (`performance.now`) per implementation, churn-guarded —
  3 further runs whose min must stay within 1.5x of the batch min (a
  machine carrying parallel lanes answers with medians that lie; the min
  with a re-check is the house method, and the guard's verdict is recorded
  beside the numbers). The timed unit is identical everywhere:
  deterministic input generation + kernel + checksum (rho prints the
  checksum line inside the timed `main()`; the JS and Rust checksums
  return to the host).
- rho on V8 is compiled in-process and instantiated through rho's WASI host
  shim (`instantiateRho`). Startup is recorded separately: compile,
  instantiate, and first call, each measured once on a warmed process.
- The wasmtime column spawns the CLI (`wasmtime -W unknown-imports-trap
  --invoke main`), one warm-up and min of 9, and includes process start and
  engine compilation — not comparable to the in-process columns.
- The Rust module is instantiated with an empty import object on V8.
- JavaScript f32 code rounds through `Math.fround` on every float operation
  (the price of f32 semantics on f64 numbers), and the FNV-1a 64 kernel uses
  exact 32-bit-half arithmetic instead of BigInt — that emulation cost is
  why its fnv number is far above rho's.
- `memory_growth_pages` is the linear-memory growth (64 KiB pages) observed
  over one default rho run.

## Re-running

```
pnpm build && pnpm bench           # the composed run: re-measure everything
node --test tools/lab.test.mjs     # regression: small goldens + size budgets
```

`pnpm bench` (the workspace-root script, `node lab/run.mjs`) is the one command
that updates the recorded numbers: it rebuilds the Rust crate offline,
re-measures all four kernels in all implementations, asserts the three checksums
agree before recording anything, rewrites `results/baseline.json`, keeps the same
measurement as a dated copy `results/bench-<date>.json`, refreshes
`rust/prebuilt/`, and prints the table. The website renders
`results/baseline.json` at build time (the landing page's kernel table and the
`/bench` page), so a re-measure and a `pnpm --filter @play-rho/site build` are
all it takes to update every published number. Only run it on a quiet machine
(load average below 1.5 — see `notes/wall-measurement-recipe.md`); every number
the site shows carries its measured-at date and machine record, so a stale table
is visible, and a loud-machine run must not be presented as current.

An optimization pass measures itself without churning the committed artifacts:
`node lab/run.mjs --out results/lane-perf.json` writes its own results file and
leaves `baseline.json`, the dated records and `rust/prebuilt/` alone.

`run.mjs` asserts the three checksums agree before recording anything. Time is
recorded, never asserted; the only assertions in the
regression test are the checksum goldens and the module size budgets
(committed bytes × 1.25, rounded up).

## Baseline (2026-12-19, Apple M4 Pro)

Min of 9 after 3 warm-ups, churn-guarded (3 re-runs within 1.5x of the batch
min — every column's guard passed; see `results/baseline.json`'s
`churn_guard`). Machine load during the run averaged ~20 (parallel lanes on
the box): the min-of-N method keeps the columns mutually comparable — all
four implementations measured in the same session — and the quiet-window
re-take per `notes/wall-measurement-recipe.md` remains owed for the
published site numbers. The timed unit includes input generation and the
checksum. rho ÷ X is rho's time divided by the other implementation's.

| Kernel | DEFAULT params | rho (V8) | Rust→wasm (V8) | JavaScript | rho ÷ Rust | rho ÷ JS | rho bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| mandel | 1600×1000, ≤255 iterations | 224.91 ms | 199.71 ms | 224.18 ms | 1.13 | 1.00 | 3,885 |
| fir | 2^21 samples, 32 taps | 12.79 ms | 21.28 ms | 71.21 ms | 0.60 | 0.18 | 5,877 |
| luma | 1920×1080, 20 frames | 78.96 ms | 76.39 ms | 216.32 ms | 1.03 | 0.36 | 4,754 |
| fnv | 1 MiB | 1.35 ms | 2.14 ms | 41.59 ms | 0.63 | 0.03 | 4,500 |

Wall movement 2026-12-17 → 2026-12-19 (same min-of-9 method, same box,
comparable load): luma 95.92 → 78.96 ms (-17.7% — the LCG group-clone
coalescing, the store-value reposition and the widened chain ride stack
there), fnv 1.43 → 1.35 ms, fir 12.60 → 12.79 ms (its tap loop dominates
and no lever touches it), mandel 218.93 → 224.91 ms (code untouched; the
±3% band is the session noise, not a lever).

rho through the wasmtime CLI (process start included): mandel 217.35 ms,
fir 26.00 ms, luma 96.22 ms, fnv 6.06 ms. Startup on V8 (compile /
instantiate / first call): mandel 4.25 / 1.21 / 227.89 ms, fir 6.13 / 0.20 /
13.33 ms, luma 4.00 / 0.23 / 80.16 ms, fnv 2.14 / 0.14 / 1.44 ms. Memory
growth over one run: mandel 0 pages, fir 257, luma 129 (byte-packed
`Array[byte]`: one byte per element, down from 1368 when each byte rode a
4-byte word slot), fnv 17.

Checksums (default / small), identical in rho, Rust and JavaScript:

| Kernel | Default | Small |
| --- | --- | --- |
| mandel | 99989452 | 1562711 |
| fir | 4483884111405158 | 140155835816922 |
| luma | 5266964821 | 32895964 |
| fnv | 4282374358021653509 | 4579857950290183545 |

Reading the numbers honestly: these kernels generate their own inputs
inside the timed unit, and the JavaScript FIR and luma carry per-operation
`fround` plus checksum costs, so they are not directly comparable to the
earlier scratch measurements they replaced. Element access is fully
inlined and bounds-elided where the range analysis proves it, and
`Array[byte]` storage is byte-packed. fir's remaining 1.28× is its tap loop,
whose wall is the serial `acc = acc + c·x` f32 dependency chain (bit-exact
op order, not breakable) plus scheduling quality — instruction-count
reductions there did not move it (`notes/perf8-fir-gap.md`); luma's 1.14×
is its own LCG fill chain and reduce body.
