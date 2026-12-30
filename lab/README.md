# Performance lab

The kernel suite the roadmap measures itself against (spec/roadmap.md): four
numeric kernels, each written three times over the same
algorithm, the same deterministic input generation, and the same exact
checksum definition. Every later optimization pass measures itself against
the committed numbers in `results/baseline.json`. A second track, the
compute kernels, adds the browser-compute
shapes — FFT, image resize, JSON parsing — with their own committed record
in `results/compute-baseline.json`. A third track lives in
`tools/`: `tools/engine-startup.mjs` measures the per-engine start-up
split (boot / module / instance / first call / steady) for every wasm
engine the machine offers, with its committed record in
`results/engine-startup.json` and the note in `notes/engines.md`; and
`tools/regression-flags.mjs` is the manual pre-release gate that re-runs
the committed kernel records against fresh runs and flags a regression
only beyond both churn guards on a machine the calibration kernel proves
healthy.

## Layout

| Path | What it is |
| --- | --- |
| `kernels/<name>.rho` | Self-contained rho programs that print one line `checksum <integer>` |
| `kernels/<name>.mjs` | Plain JavaScript functions returning the checksum |
| `kernels/fir-simd.rho` | The fir kernel's four-lane SIMD companion — outside the registry (the lab does not time it); the website's live bench embeds and gates it |
| `kernels/bench/` | The benchmark-suite trio (fib30, sum-loop, struct-churn) that `bench-run.mjs` compiles, runs and times — outside the registry (the lab times only the four kernels above); the landing page's benchmark table embeds the same three sources |
| `rust/` | One cargo workspace (std only, zero crates, builds `--offline`) exporting a `*_checksum` function per kernel |
| `common.mjs` | The kernel registries (the four-kernel `KERNELS`, the compute track's `COMPUTE_KERNELS`): DEFAULT and SMALL parameter sets, the rho size rewriting, the builtin-std compile route, shared helpers |
| `run.mjs` | The four-kernel measurement runner; writes `results/baseline.json` and prints the table |
| `numerics/` | The unified numerical performance system (one system; the retired `perf-system/` and its `perf-census`/`perf-contract`/`perf-hostbound` records are superseded — see `numerics/README.md`): one command (`numerics-run.mjs`, through the memory-bounded runner) re-takes every numerical record — the census (`results/numerics-census.json`: the whole operation table, every row as the library call under the default build, its `features=[]` twin, the in-driver plain twin, the JS TypedArray twin on the same rounds, and the Rust reference where one exists, over calibrated interleaved min-of-rounds on V8 and the clocked-spawn protocol on wasmtime), the abstraction-tax reference (`numerics-reference.json`), and the host boundary (`numerics-boundary.json`, copy and zero-copy view, in and out); the consumer section inside the census carries ONE consumer definition, superseding `kernelcons.json` and `nnmig.json`. The contract table is GENERATED from the measurements with the promise rows marked, the gap-to-row mapping filed from the arm deltas and the vectorizer's own remarks, and a promise miss with no gap filed is the finding the gate fails on. The consumption side: `gate.mjs --records census,reference,boundary` judges the committed records (the drift check recomputes the verdicts from the readings; an unrun gate is red, never green), `gate.mjs --plant <row>[:scalar|reverse|small]` re-measures a row live under a planted arm substitution and must red on it, `gate.mjs --verdict <record> [--plant <needle>]` is the release gate's no-measure verdict path (one line per promise miss, one tally line), and `tables.mjs` regenerates the owning packages' README comparison blocks from the same record (`--check` is that block's drift guard; `tools/readme-tables.test.mjs` pins it) |
| `compute-run.mjs` | The compute-track runner (rho and JavaScript; wasmtime when on PATH); writes `results/compute-baseline.json` and prints the table |
| `bench-run.mjs` | The benchmark-suite runner: compiles every `kernels/bench/*.rho` with the built compiler, runs each module in Node and, with `wasmtime` on PATH, there too, checking each result and the leak count |
| `compiletime-ab.mjs` | The compile-time margin's harness: this tree's compile walls over the oir-parity corpus selection at the default build (each entry's own baked opt level), min across interleaved rounds, joined per label against the RECORDED legacy-oracle face (`results/oir-parity-2026-12-29-pre-flip-green.json`) — a cross-day face comparison at comparable calibration, never a same-machine A/B (no live legacy pipeline remains to race; the ratio rides advisory — the optimization record states the compile-time margin, and a quiet-window retake re-states it). The gate is machine-fit / machine-loaded-skip: the calibration kernel (calibration-class), a fixed compile-kernel module's min-of-5 within 1.5x of its pinned quiet anchor and churn-probed, and the recipe's load < 1.5 — re-read before every round after the first and after the last round; a refusal is a named skip (exit 2, nothing written), a compile failure reds the run. An explicit `--loaded-window` operator override (the wall pins' `RHO_WALLPINS=1` precedent) forces past ONLY the load-shaped refusals — the compile kernel's ratio/churn checks and the load bar, at the start and at every re-read (boundaries record, never stop; the clock calibration stays no-flag-forces-past) — because the interleaved min-of-rounds form is the honest-under-load estimator: the record names the loaded window, carries every gate reading, and its ratio rides advisory. Quiet-window take: `python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 -- node lab/compiletime-ab.mjs --out results/compiletime-ab-<date>.json` (alone, after `pnpm build`, on a machine `--gate` passes) |
| `tierbudget.mjs` | The tier-up probe: one hot kernel at four controlled emitted body sizes, the engines' tier-up knees, compile-time scaling and steady states on V8, the never-tiers-in-run walls on wasmtime, and the real corpus's per-function body-size survey; writes `results/tierbudget.json` (see `notes/tierbudget.md`) |
| `results/baseline.json` | The committed baseline: date, machine line, method, per-kernel timings, startup, module bytes, goldens |
| `results/compute-baseline.json` | The compute track's committed record, same shape minus the Rust column |
| `rust/prebuilt/lab-kernels.wasm` | The built Rust module, refreshed by `run.mjs`; the regression test rebuilds from source when cargo is available and falls back to this copy when it is not |

The CLI command `rho bench` is the project-level entry to the
wall-measurement recipe (notes/wall-measurement-recipe.md): it measures
`*.bench.rho` files — each one's `main` speaks std/bench's summarize line
per kernel (`name: batches=N iters=M min=Xms median=Yms`), and the runner
does what a program cannot do honestly — the warm-up, the rounds, the
aggregation, the quiet gate (the calibration kernel inside its band plus
load < 1.5, `--force` to override loudly) and the reporting with the
calibration and load named on every number. `rho bench --json` writes a
record in this directory's shape (`kernels.<name>.best_ms`); a record
committed under `results/` needs its `walls-ledger.json` row like any other
member of the family. `rho bench --baseline <record>` is the per-commit
regression gate: the compare refuses a record whose kernels do not match
today's bench set, refuses a record without its `.quiet.json` sidecar
(numbers from a loaded machine are not a baseline) unless `--allow-loaded`
says otherwise, and exits 1 when a kernel regresses beyond the noise bar —
the record's own `noise_bar` where it carries one, else the recipe's 1.5x
re-run bar.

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

## The compute kernels

The three browser-compute shapes the four numeric kernels don't cover. Each
exists twice over the same algorithm (`kernels/<name>.rho` and `.mjs`; no
Rust column), is verified by an in-code self-check that runs inside the
timed unit on both sides, and is recorded in `results/compute-baseline.json`
by `compute-run.mjs` — same method as `run.mjs` (3 warm-ups, min of 9,
churn-guarded), same timed unit (input generation + self-checks + kernel +
checksum), but the record lives beside `baseline.json`, which stays the
four-kernel artifact the site renders.

| Kernel | Work | Self-check (inside the timed unit) | Checksum (exact everywhere) |
| --- | --- | --- | --- |
| `fft` | iterative radix-2 Cooley-Tukey over f64 re/im arrays, 65536 points | the same fft at N=8 against a direct O(n²) DFT of the same input, sum of squared deviations < 1e-18 | sum of the raw f64 bit patterns of the outputs (64-bit wrap) |
| `resize` | separable box-then-bilinear downscale of a synthetic RGBA8 buffer, 1024×1024 → 256×256 (box by 2, then std/image's `resizeBilinear` shape spelled in plain loops) | a fixed hand-checkable 4×4 through the same two functions to 1×1, held to the channel-by-channel hand computation | sum of the final RGBA bytes |
| `json` | parse a generated ~1 MiB document through std/json (objects, arrays, strings, int and float spellings, booleans, null, nesting, whitespace), then walk the parsed tree | the walk's tallies against the generator's own (ints, float bit patterns, string/key byte lengths, node count, true-count) | the walk total (64-bit wrap) |

Notes the record's numbers rest on:

- The fft's twiddle table is built without trig — wasm has no
  transcendentals and a software sin/cos is not bit-identical across hosts —
  by sqrt half-angle bisection from the exact quarter turn plus the
  angle-doubling identities (validated against a trig DFT to ~1e-12
  relative). Every operation is one correctly-rounded IEEE instruction, so
  rho's wasm and the JavaScript twin agree bit for bit (the mandel kernel's
  exactness argument).
- The json kernel's float spellings denote exactly representable dyadic
  values (k/2^d as `q.fff`, `MMMe-d` or `n.0`); the expected f64 comes from
  an exact power-of-two multiply, so neither implementation trusts the
  other's decimal converter — the parse must land on the same
  correctly-rounded double on both sides. Keys are distinct per object
  (`m0`..`m5`): std/json collapses a duplicate key to one member, which
  would make the parsed tree smaller than the generator's tally.
- The json kernel compiles through the builtin `std` dependency route
  (`stdCompileOptions` in `common.mjs` — the CLI's own registration), so
  `import "std/json"` resolves into the toolchain's std directory.
- JavaScript has no i64 wrap: the fft and json checksums accumulate exact
  32-bit halves and reassemble a BigInt (rho sums a wrapping i64) — the
  same modular value. The document buffers grow like rho's `Bytes`; a
  fixed `Uint8Array` would silently drop the tail past the target size.

Re-running the track: `pnpm build && node lab/compute-run.mjs` (quiet machine,
same recipe as below). `--out results/<pass>.json` records without touching
the committed record. `tools/lab.test.mjs` checks the track's checksum
goldens (small sizes) and module size budgets — never a wall time.

## Compute-track record (2026-12-20, Apple M4 Pro)

Min of 9 after 3 warm-ups, churn-guarded — every column of every kernel
passed (see `results/compute-baseline.json`'s `churn_guard`). Load caveat:
this box carried parallel lanes all session; no window reached the recipe's
quiet bar (1-minute load < 1.5). The record was taken with no other
build or test process running (`ps` clean, load_1m 8.46), the lowest
window observed; across four guarded sessions the fft and json ratios held
to a few percent while resize's rho column swung widest (see below), so the
resize ratio carries the largest error bar of the three. rho ÷ js is rho's
time divided by the JavaScript twin's; wasmtime is the CLI spawn column
(process start and engine compile included).

| Kernel | DEFAULT params | rho (V8) | JavaScript | wasmtime | rho ÷ JS | rho bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fft | 65536 points, forward in place | 2.83 ms | 2.68 ms | 8.34 ms | 1.06 | 10,718 |
| resize | 1024×1024 → 256×256 | 12.53 ms | 7.65 ms | 16.54 ms | 1.64 | 11,207 |
| json | ~1 MiB document through std/json | 66.44 ms | 18.55 ms | 129.83 ms | 3.58 | 54,863 |

Startup on V8 (compile / instantiate / first call): fft 11.56 / 0.36 /
2.93 ms, resize 8.42 / 0.36 / 18.60 ms, json 104.20 / 0.26 / 69.20 ms.
Memory growth over one default run: fft 34 pages, resize 179, json 379.

Checksums (default / small), identical in rho and JavaScript:

| Kernel | Default | Small |
| --- | --- | --- |
| fft | 850971698150341554 | 2022379300470857277 |
| resize | 33577664 | 2101268 |
| json | -3649055892341508324 | 3323133157674442225 |

Reading the numbers honestly: resize's rho column moved 12.5–17.7 ms across
the guarded runs (its JavaScript column held 7.5–7.9 ms
throughout; one other guarded run recorded 2.31 and this record's own batch
spread is 1.66x), so its rho ÷ JS carries the widest error bar — the
committed 1.64 is the quietest window's min. fft's 1.04–1.06 and json's
3.47–3.58 held across every guarded run. The json kernel's rho time is
std/json's parse (the unit parses a fresh ~1 MiB tree each run) plus the
walk; the JavaScript twin is a plain recursive-descent parser over the same
bytes, so the 3.58 is rho's std/json against hand-rolled JS, not against
the engines' built-in JSON.parse.

Sizes are configurable. Every kernel has DEFAULT parameters (what `run.mjs`
records) and SMALL parameters (what `tools/lab.test.mjs` runs, with their own
golden checksums recorded in the same baseline). The rho sources keep their
sizes in small `fn width() -> i32 { ... }` functions; `applySmallSizes` in
`common.mjs` rewrites them for the test and fails loudly if the shape drifts.

The FIR checksum reads each output's bit pattern through the `f32.toBits()`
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
range analysis is what proves those). Net: fir 104 -> 135 ms, luma 276 -> 338 ms against a
Rust reference whose LLVM proves the same ranges, and modules that shrank
(fir 6366 -> 4583 bytes, the `f32_bits` reconstruction gone). The reclaim
path is the range analysis, not fewer checks.

## Method

- Machine: Apple M4 Pro, darwin arm64 25.2.0. Node v26.15.0 (V8
  14.6.202.34-node.58) for rho-on-V8 and JavaScript; rustc/cargo 1.92.0 for
  the Rust reference (`cargo build --release --offline --target
  wasm32-unknown-unknown`); wasmtime 40.0.0 for the rho CLI column.
- Timing: 3 warm-up calls, then the MIN of 9
  wall-clock times (`performance.now`) per implementation, churn-guarded —
  3 further runs whose min must stay within 1.5x of the batch min (a
  machine carrying parallel jobs answers with medians that lie; the min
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
`node lab/run.mjs --out results/<pass>.json` writes its own results file and
leaves `baseline.json`, the dated records and `rust/prebuilt/` alone.

`run.mjs` asserts the three checksums agree before recording anything. Time is
recorded, never asserted; the only assertions in the
regression test are the checksum goldens and the module size budgets
(committed bytes × 1.25, rounded up).

## Baseline (2026-12-19, Apple M4 Pro)

Min of 9 after 3 warm-ups, churn-guarded (3 re-runs within 1.5x of the batch
min — every column's guard passed; see `results/baseline.json`'s
`churn_guard`). Machine load during the run averaged ~20 (parallel jobs on
the box): the min-of-N method keeps the columns mutually comparable — all
four implementations measured in the same run — and the quiet-window
preconditions in `notes/wall-measurement-recipe.md` are the bar for quoting
the published site numbers without a load caveat. The timed unit includes input generation and the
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
±3% band is run-to-run noise, not a lever).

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
reductions there did not move it (`notes/fir-scheduling.md`); luma's 1.14×
is its own LCG fill chain and reduce body.

## The string-hash track

`lab/strhash/strmap.rho` is the Map[string, i32] micro kernel: fill a table
built from the starter capacity with 60,000 generated string keys, look
every key up, probe 60,000 absent keys. `lab/strhash/run.mjs` compiles it
twice — by the committed base compiler (master as of the record's
`before.commit`, built outside the repo from a detached worktree) and by
the current compiler — and times the sides interleaved (3 warm-ups, best of
8 passes, the timed unit is instantiate + main). The kernel's checksum sums
the hit values in key order and counts the misses, so it reads nothing the
hash change is allowed to move (Map slot order is unspecified across
toolchain versions); both sides must answer alike before anything is
recorded, and both must finish with zero live objects — the disposal walk
recycles the new control-byte array too.

The runtime's slot hash is an xxhash64-style mix (one 64-bit round per
eight bytes, two overlapping in-bounds u32 tail rounds, the avalanche
folded to i32) and the probe is a control-byte walk: each slot's state byte
lives in a compact array beside the slots (0x00 empty — free initialization
on the zero-filled allocation, 0x01 tombstone, occupied =
`0x80 | hash >>> 25`), with the old probe's two fast paths kept — the start
slot's cached-hash word answers a hit at the run head, the start slot's
empty byte answers a miss or an insert's write slot without walking.

Re-running the track: `pnpm build && node lab/strhash/run.mjs` (`--before`
points at another base build; `--out` records beside the committed file).

## String-hash record (2026-12-21, Apple M4 Pro)

Best of 8 interleaved passes after 3 warm-ups, checksums asserted equal,
live == 0 asserted (see `results/strhash.json`'s method). Load caveat: this
box carried parallel lanes all session; no window reached the recipe's
quiet bar (1-minute load 22-30), so the absolute walls inflate and only the
ratio is the verdict — it held at 0.73-0.97 across four recorded windows
(the wide spread is the machine's bursts, not the code), and the committed
window is the one whose base side sat closest to its stable floor.

| Side | Best (ms) | Wasm (B) | Pages | Live | Checksum |
| --- | ---: | ---: | ---: | ---: | ---: |
| before (master f27ab864) | 8.41 | 6,393 | 1 -> 121 | 0 | 5399970000 |
| after (the working tree) | 8.17 | 7,350 | 1 -> 121 | 0 | 5399970000 |

rho ÷ base 0.97 on the composite unit; the scratch phase splits ran fill
0.96, fill+hits 0.98, fill+misses 0.96, long-key (40-char) keys 0.91, and
warm gets 1.00 — the fill's gain is the control-byte walk, the long-key
gain is the eight-byte rounds, and the hash's extra constant per short key
spends most of the probe's savings back.

## The arena-per-frame probe (report-only)

`lab/arena/*.rho` holds seven frame kernels (1000 frames each) and
`lab/arena-probe.mjs` runs them leg-interleaved: today's churn shape (a
fresh per-frame collection dropped with the frame), the hoisted-reuse
alternative (allocated once, fields overwritten in place — what a careful
programmer writes today with no lever), and the bump cost model (one
region, an offset per frame, reset at the frame's end). Families: structs
(all three legs, identical arithmetic and checksum), strings (today/sim —
strings are immutable, so there is no reuse alternative), map and mixed
(today only). The traffic columns come from separate counters builds and
are exact; the walls are min-of-12 interleaved rounds under the churn
guard, and only within-record ratios are claims. Verdict and numbers:
`notes/arena.md`; record: `results/arena-probe.json`.

Re-running the probe: `pnpm build && node lab/arena-probe.mjs` (`--smoke`
compiles and checks without timing; `--rounds N`; `--out-dir` records
beside the committed file).

## The indexed-element read lever (the arena probe's adjacent RC elision)

The probe surfaced the cheaper adjacent lever aimed at the same residual
(`notes/arena.md`, fact 4): an indexed read `ps[j].f` of a heap element
retains the element inside the get (the inline expansion's `rho_dup`; the
array keeps its own reference) and releases the read temp right after — one
retain plus one release per read, per field, on both the churn and the reuse
shapes, unfixed by hoisting. The compiler now folds it: where the window law
can prove the array's slot pins the element for the whole window (no call
inside — the slot is released only by the array's own runtime operations; no
control flow; the read temp only in borrow positions; the array binding
never written or consumed), the get is marked `borrowResult` (the expansion
skips the `rho_dup`, the same flag the indexed-place writes lower with
directly) and the release is deleted. Zero RC operations per read. The
balance verifier re-checks the module — the borrowed-destination law the
indexed-place path already carries — and every shape the law refuses (a move
into a binding, a consuming call argument, a returned element, a match
scrutinee, an owned receiver, a nested-array step) compiles byte-identical
to the off build (pinned in the compiler suite's element-read-elision
tests).

`lab/rcidx-ab.mjs` measures the lever on the census kernels the arena probe
measured — `lab/arena/today-structs.rho` and its reuse twin, unmodified —
through the lever's own switch (`elementGetBorrowOpt: false`), one compiler
for both sides. Recipe as the probe's: the sides alternate inside every
phase, 3 warm-ups, min-of-12 timed rounds with an 8-round churn re-check at
1.5x over 3 rounds; every run asserts leak-freedom and byte-identical stdout
across the sides (the printed checksum is the bit-identity proof); the
traffic columns come from separate counters builds and are exact. The
harness asserts the off build carries zero IR `dup` instructions, so no
other pass's traffic rides the delta.

Re-running the lever's A/B: `pnpm build && node lab/rcidx-ab.mjs` (`--smoke`
compiles and checks without timing; `--rounds N`; `--out` records beside
the committed file).

## Indexed-element read record (2026-12-22, Apple M4 Pro)

Min-of-mins across 3 interleaved rounds, churn-guarded; load_1m 8.3
(parallel lanes on the box — absolute walls provisional, the within-record
ratios are the claims; every round's own verdict read on-faster on both
kernels).

| Kernel | off (ms) | on (ms) | ratio | dups/run | drops/run |
| --- | ---: | ---: | ---: | --- | --- |
| census-today | 1.136 | 0.832 | 0.732 | 256,000 -> 0 | 257,000 -> 1,000 |
| census-reuse | 0.504 | 0.136 | 0.270 | 256,000 -> 0 | 256,001 -> 1 |

Checksum 2036812500000, byte-identical across sides on every run; live
objects 0 on every run, both sides. Within this record, the promoted reuse
leg rides x0.120 of the churn leg's off wall (0.136 / 1.136) — under the
bump-model ceiling the arena probe measured for the same shape (x0.150 of
its churn leg) — the read residual the probe left on the table is gone.

## The instruction-scheduling probe (closed no-go)

`lab/sched/run.mjs` is the instruction-scheduling probe: it compiles the fir
kernel, finds the tap stream (the 32 fully-unrolled tap groups inside the
sample loop's while body — the emitted instruction list after the whole
pipeline), and hand-schedules it the way the pass would have — each tap's
two element loads move D tap groups ahead of their `mul`/`add` consumers,
D in {2, 4, 8, 16, 31}, the acc chain's op order untouched so the checksum
is bit-identical (asserted on every run: every variant prints the
committed golden). The transform refuses shapes outside its laws (a
store in a moved group breaches the memory law; a trapping binop the
trap-parity law). Timing is interleaved rounds whose per-module sample is
the min of 5 runs, order rotated per round, the calibration kernel read
and recorded every round; the wasmtime CLI leg (`--wasmtime 6`) adds the
one engine that honors emitted order, and `node --no-wasm-tier-up` locks
V8 to Liftoff — the probe's own named tier.

Verdict and numbers: `lab/notes/fir-scheduling.md`; records:
`results/scheduling-probe.json` (default V8 + wasmtime) and
`results/scheduling-probe-liftoff.json`. NO-GO — every depth holds ratio
1.000 on both V8 legs (floors land on the committed baseline's own 12.5 ms
wall even at load 79-236), wasmtime shows no sustained win while its deep
parkings regress from the +12-bytes-per-moved-pair parking traffic, and
the fill-share isolate (taps=1) attributes the tap loop at ~72% of the
wall, moved by zero. The tap loop's 224-instruction body hides its 64
independent loads in the hardware's out-of-order window on every engine;
the wall is the bit-exact fadd chain. The scheduling probe closed on this
record; the scheduling lever in `notes/fir-scheduling.md`'s closing line
was true of the pre-fusion compiler and is answered here.

Re-running the probe: `pnpm build && node lab/sched/run.mjs` (`--smoke`
skips timing; `--out` records beside the committed file).

## The library-experience budgets

`lab/libbudget/convertlib/` is the sample rho library a JS/TS consumer
installs: built with `rho build --lib` (the build's default is the
standalone package shape — one static wasm carrying its own runtime,
initialized once at import; the committed record measures the dynamic-core
shape, whose loader takes a core provider build, provisioned the way any
host provisions it; `--shared` selects the dynamic shape), its exports
span the boundary's shapes — scalars, strings, a Bytes pass-through, a
typed f32 pass-through, a composite (struct) return — and `toGray` is the
realistic conversion kernel (RGBA8 1920x1080 in across the boundary,
grayscale out, the lab luma kernel's BT.601 integer weights).

`lab/libbudget.mjs` measures the consumer's experience and writes
`results/libbudget.json`: package sizes (recorded as measured FACTS — the
project does not chase byte sizes, and no lever in this record aims at a
byte column), cold start (one fresh process or one fresh headless-Chrome
page per round: glue import, core compile/instantiate, library
read/compile/instantiate, first call), first-call and steady-state
boundary overhead per shape against a plain JS call, and the kernel's
throughput in Node and Chrome against the same transform in plain
JavaScript. Three A/B levers ride the record, each measured, none aimed
at bytes: the bundling shape (the shipped sibling-wasm pair against a
single-file embedded-base64 bundle), `--wasm-opt` (cold start and kernel
wall; sizes recorded as facts), and the shared core (two library loads
against one runtime-core instance against two loads each with its own
core). The Chrome pages load from a loopback server under cross-origin
isolation (COOP/COEP — the page clock answers ~5us quanta there, 100us
without), every URL cache-busted per page; the checksum (the gray bytes'
sum) must answer equal across Node, Chrome and the `--wasm-opt` module,
and every instance must answer `liveObjects() === 0` — the load-immune
assertions.

The wall law: the measure run records walls and never asserts them — it
rides the box's load, the record's `gate` and `loads` name every reading,
and `load_note` says plainly whether the quiet bar was met (the
committed record was taken under load; its numbers are provisional
floors). A uniformly slow calibration clock is a dead run the script
refuses by name. The budget gate is the record's only wall asserter:
`node lab/libbudget.mjs --gate` reads the record's `budgets` checks
(measured floors x named multipliers, the derivation stated in the
record), re-measures every budgeted quantity on a quiet machine (the
fixed-kernel calibration inside its band AND load < 1.5), churn-probes
every batch, re-validates the clock immediately before asserting, and
takes one more re-measure round on a re-validated quiet clock before a
breach fails it. Exit 0 hold, 1 breach, 2 not quiet. The sample
library's README quotes the record — its measured section is generated
(`node lab/libbudget.mjs --readme`), never hand-written, and
`tools/libbudget.test.mjs` pins the committed section to the committed
record. The website renders `results/baseline.json` only — there is no
lab-records page — so this record's site consumption is that note
(recorded in the record's `site_state`); its lab consumption is the
gate, this ledger's row, and the README.

Re-running the gate: `pnpm build && node lab/libbudget.mjs` (the loaded-machine
recipe; a quiet window re-takes it honestly through the walls-ledger row);
`node lab/libbudget.mjs --smoke` compiles and checks without timing.

## The optimization-IR spike driver (dev-only)

`lab/ssa-spike/run.mjs` drives the optimizer ADR's step-1 spike — the
structured-SSA form with block arguments that
`spec/internals/optimization-ir.md` decides and the compiler test tree's
`packages/compiler/test/ssair.ts` implements (dev-only, never wired into
the production pipeline; `tools/adr-optimization-ir.test.mjs` pins the
surface and the not-wired law). The driver compiles the record's numeric
loop at `--opt none`, converts it, answers the dominance and use-def
queries, runs the declared-law fold + GVN rewrite, and legalizes back to
structured MIR that the production emitter spells — the loop's stdout,
exit and live-object answers identical to the compile's own module on
every leg. Verdict, honest micro-costs and re-run commands:
`results/ssa-spike.json` (the driver's clean run re-answers every check).

Re-running the driver: `pnpm build && node lab/ssa-spike/run.mjs`
(`--out` records elsewhere, `--rounds N` sets the timing sample size).
