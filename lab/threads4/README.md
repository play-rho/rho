# Threads phase 4: the allocation-shaped probe

Todo item 102's gated phase — the probe that decides whether per-worker
heap regions ever land. The question: the worker pool's law is an
allocation-free body (rho heap objects are single-threaded, RC never
crosses a thread, and every instance shares one bump heap pointer), so a
worker body that allocates cannot run — does any real data-parallel
workload pay against that law, or does the phase-2 answer (kernels fit it
exactly) extend?

## The workload

Per element: the phase-2 map kernel's f32 chain (`y = y*ka + kb`, 128
steps), truncated to i32, rendered as its DECIMAL DIGIT bytes and folded
(`acc = acc*31 + byte`, i64 wrap). Digit rendering is the allocation
shape: the natural spelling produces a fresh heap string per element —
two million of them per rep, lengths varying 1..7 digits with the value.
This is the shape a worker body cannot run: not fixed-width arithmetic
over region words but an object-per-element map with kept heap results.

## The programs

| File | What it is |
| --- | --- |
| `digits-natural.rho` | the natural spelling: `fmt.i32` per element into an `Array[string]`, the fold walking each string's bytes. Serial by construction — pooling it hands two threads one bump heap |
| `digits-serial.rho` | the no-allocation spelling, serial: two words per element (digit count, value) into a flat `Array[i32]`, the digit bytes derived by division — the exact body a worker runs, on one thread |
| `digits-par.rho` | the encoded body pipelined through the shared region: main copies chunks in, workers encode disjoint slices, main copies out and folds. `[build] shared-region-bytes = 16384` carries the two-word payload at 1362-element chunks (16 + 5448 IN + 10896 OUT = 16360 of 16368), and the harness build spells `[build].max-pages = 1024` — a shared memory carries a REQUIRED maximum, so both the two-array working set (~24 MiB) and the allocator's geometric grow overshoot (`memory.grow` refuses whole deltas) must fit under the import's declared ceiling; the default 256 pages fail on the working set, 512 on the overshoot, and a serial build's defined memory needs no maximum at all |
| `run.mjs` | the A/B harness (below) |

The exactness law: all four variants print the SAME line — the fold
sequence (rep-major, element-minor, digit bytes most-significant first,
`acc = acc*31 + byte` wrapped to i64) is identical across the spellings,
and the encoded fold derives by division the bytes `fmt.i32` renders.
The harness holds every pilot's line to one JS replica of the exact
association (`Math.fround` per f32 step, `Math.trunc` at the cast — the
emitter's `trunc_sat` — the same two-pass digit fold), run to run.

## The measurement

The house method, the phase-2 record's shape: one untimed pilot per
variant (the functional leg), 3 warm-up spawns, 9 timed spawns of `rho
run` on the prebuilt module (min reported), a churn re-check of 3 spawns
within 1.5x of the batch min. The process spawn floor is measured
separately (`spawn_baseline_ms`) and cancels in the within-record ratios
— the record's only claims. niter=128 rides the phase-2 crossover's only
pooled-win point (w4 at 0.670x vs serial, `lab/results/threads2-parallel.json`),
so the probe asks the strongest version of the question: does that answer
survive the allocation-shaped payload and its wider (two-word) copy?

```
node lab/threads4/run.mjs                     # table to stdout, nothing written
node lab/threads4/run.mjs --out lab/results/threads4-heaps.json
```

## The verdict (from the committed record)

See `lab/results/threads4-heaps.json` and the phase-4 section of
`lab/notes/threads.md`.
