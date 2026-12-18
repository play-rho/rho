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

- Machine: Apple M4 Pro, darwin arm64 25.2.0. Node v24.1.0 (V8
  13.6.233.10-node.16) for rho-on-V8 and JavaScript; rustc/cargo 1.92.0 for
  the Rust reference (`cargo build --release --offline --target
  wasm32-unknown-unknown`); wasmtime 40.0.0 for the rho CLI column.
- Timing: 3 warm-up calls, then the best of 5 wall-clock times
  (`performance.now`) per implementation. The timed unit is identical
  everywhere: deterministic input generation + kernel + checksum (rho prints
  the checksum line inside the timed `main()`; the JS and Rust checksums
  return to the host).
- rho on V8 is compiled in-process and instantiated through rho's WASI host
  shim (`instantiateRho`). Startup is recorded separately: compile,
  instantiate, and first call, each measured once on a warmed process.
- The wasmtime column spawns the CLI (`wasmtime -W unknown-imports-trap
  --invoke main`), one warm-up and best of 3, and includes process start and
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

## Baseline (2026-12-15, Apple M4 Pro)

Best of 5 after 3 warm-ups; the timed unit includes input generation and the
checksum. rho ÷ X is rho's time divided by the other implementation's.

| Kernel | DEFAULT params | rho (V8) | Rust→wasm (V8) | JavaScript | rho ÷ Rust | rho ÷ JS | rho bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| mandel | 1600×1000, ≤255 iterations | 202.05 ms | 187.22 ms | 215.26 ms | 1.08 | 0.94 | 3,894 |
| fir | 2^21 samples, 32 taps | 27.19 ms * | 21.19 ms * | 70.82 ms * | 1.28 * | 0.38 * | 4,875 * |
| luma | 1920×1080, 20 frames | 83.55 ms | 73.06 ms | 209.63 ms | 1.14 | 0.40 | 5,178 |
| fnv | 1 MiB | 2.13 ms | 2.08 ms | 39.73 ms | 1.03 | 0.05 | 4,508 |

\* The fir row is a PROVISIONAL re-measure from the perf8 investigation (2026-12-15,
contended machine — load 5-13 across the run; the quiet re-take per
`notes/wall-measurement-recipe.md` is owed and replaces the asterisk). The
-43% delta is far beyond the contention band — under the same load the other
three kernels' ratios moved at most 0.05 — and the lever is a branchless
`i64.extend_i32_u` for the sign-fix idiom in fir's checksum loop (see
`notes/perf8-fir-gap.md` for the attribution). The other rows are the
committed 2026-12-15 baseline (`results/baseline.json`).

rho through the wasmtime CLI (process start included; fir provisional):
mandel 205.02 ms, fir 35.39 ms, luma 91.91 ms, fnv 12.83 ms. Startup on V8
(compile / instantiate / first call; fir provisional): mandel 3.2 / 0.2 /
206.2 ms, fir 2.8 / 0.2 / 28.7 ms, luma 2.7 / 0.3 / 84.0 ms, fnv 1.3 / 0.3 /
2.3 ms. Memory growth over one run: mandel 0 pages, fir 685, luma 129
(byte-packed `Array[byte]`: one byte per element, down from 1368 when each
byte rode a 4-byte word slot), fnv 45.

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
