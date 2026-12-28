# The range-parallel arms' threshold lab

The measured record item 189 names: **per arm — the elementwise axpy
(f32, `numeric.axpyShared*`), the float reduction (f64,
`reduce.sumShared*`), the dense matmul (f64, `gemm.matmulShared*`) — the
serial / pooled / copying ladder over the shared arena, the wired
thresholds' measured record, and the copy-free / copying / serial
comparison at the record shapes.** The committed record is
`lab/results/threads-arms.json`.

## The legs

Per ladder point one threads module is compiled from the committed
source here (the `n()` / `t()` / `reps()` const functions rewritten —
the fir.rho size-function convention) and instantiated in-process
against one shared `WebAssembly.Memory` with two `node:worker_threads`
(the CLI pool's shape in miniature, `hostview-worker.mjs` the glue).
The legs, per module:

| mode | leg | what runs |
| --- | --- | --- |
| 0 | serial | the arm's serial walk over the arena spans (the driver's below-threshold path) |
| 1 | pooled copy-free | one publish per rep, the workers run the arm's worker face over their split — no copy anywhere |
| 2 | copying pool | std/parallel's copy-in / map / copy-out over heap arrays (the two passes the arms remove) |

The untimed pilot per (point, leg) reads the module's checksum cell and
holds it against the JavaScript replica of the kernel's exact
association — serial and pooled print ONE checksum (the answer-equality
law at every measured point, the blocked fixed order bit for bit); the
copying elementwise and GEMM maps are association-free and print the
same; the copying FOLD's per-worker partials are the association the
blocked order refuses, and the record names that leg's checksum as the
copying answer's own.

## Measurement

```sh
python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
  --timeout 3600 -- node lab/threads-arms/run.mjs \
  --out lab/results/threads-arms.json
```

The timed unit is one rep of the leg's loop; the reps adapt per leg so a
segment lands in the tens of ms (capped), and the PER-REP wall is what
the min reports — the legs' rep counts differ, so only per-rep walls
compare. Rounds interleave the three legs (order rotated per round) with
one calibration reading after each round; a round whose calibration
reads past the 1.8x burst bar is poisoned and its samples ride no min (a
burst only ever inflates a wall), and a point whose every round read
poisoned is load-masked — the record carries the reading as
`load_masked` and the point neither establishes nor blocks a threshold.
The record carries the calibration and load lines; the within-record
ratios and the crossing's shape are the only claims, as its `load_note`
says.

**The threshold per family** is the smallest clean ladder point where the
pooled arm's per-rep min sits at or under the serial arm's per-rep min
and every larger clean point holds there (the wired constants'
measured record — numeric-surface spec section 20: a change lands as a
record amendment with its measured record). The pooled arm's per-call
price is the publish/park/wake round trip; the serial walk is pure
compute, so the crossing sits where the walk's own cost outgrows the
round trip — and under a loaded machine the wake latency inflates and
pushes it right, which the record's load line names.

## The engines

The thresholds and the ratios are V8-row facts (Node's in-process
engine; the shared memory's engine matrix rows). The wasmtime side
cannot carry the tier at all — a plain wasmtime refuses a shared memory
at instantiate (docs/engine-matrix.md's threads row) — so the record's
wasmtime rows are the plain serial twins (the heap-array library
kernels, `*-serial.rho`, the same words, two-pass spawn-wall subtraction
per the kernelsgemm method) plus the shared module's refusal line, taken
once.
