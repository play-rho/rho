# Threads phase 2: the chunked data-parallel probe

The Parallelism lever's phase-2 probe — behind std/parallel
and the design note's phase-2 section (lab/notes/threads.md). The question:
can a rho worker body process real data with zero heap allocation, at what
cost, and where is the crossover against the serial loop — with the shared
4 KiB region as the only bytes that cross a thread.

## The shape

The heap is not shared (RC never crosses a thread), so the data moves:
main copies a chunk of its heap array into the shared region as raw words
(`copyIn*`), the workers map disjoint slices of the chunk in place
(allocation-free: pure arithmetic over the region bytes through std/atomic's
primitives), main copies the chunk back out (`copyOut*`), and the next
chunk follows. Coordination is std/atomic's poll/notify pair — workers PARK
between chunks, main parks per chunk — and a reduce shape accumulates each
worker's f64 partial in a local, stored into its own region cell at
shutdown, with main folding the cells in worker-id order (the deterministic
reduction order).

## The programs

| File | What it is |
| --- | --- |
| `map.rho` | the serial map baseline: LCG f32 array, `y = y*ka + kb` `niter()` steps per element, i64 wrap checksum of the f32 bit patterns |
| `map-par.rho` | the pooled map: same LCG, same kernel, chunked through the region (the `workers()` const must equal the `--workers` flag) |
| `reduce.rho` | the serial reduce baseline: sum of f32 squares in f64, element order; prints the f64 total's signed bit pattern per run, accumulated over reps |
| `reduce-par.rho` | the pooled reduce: per-worker f64 partials over disjoint slices, folded in worker-id order — a DIFFERENT association from the serial loop, so the two legitimately print different totals |
| `run.mjs` | the A/B harness (below) |

Each pooled program's printed line is held to a bit-exact JavaScript replica
of its EXACT instruction association (inside `run.mjs`): the map programs
all print the same line (the map is elementwise); the pooled reduce prints
the worker-id-order fold's total, the serial one the element-order loop's —
each matches its replica bit for bit, run to run.

## The measurement

`run.mjs` compiles each variant once (out of the timed unit) and spawns
`rho run [--workers N] <module.wasm>` for it: 1 untimed pilot (the
functional leg — the checksum against the replica), 3 warm-up spawns, 9
timed spawns (min reported), then a churn re-check of 3 further spawns
whose min must stay within 1.5x of the batch min. The timed unit carries
one CLI process spawn, measured separately as `spawn_baseline_ms`; it
cancels in the ratios, which are the record's only claims.

```
node lab/threads-parallel/run.mjs                     # table to stdout, nothing written
node lab/threads-parallel/run.mjs --out lab/results/threads2-parallel.json
```

## The verdict (from the committed record)

See `lab/results/threads2-parallel.json` (the walls ledger row names its
retake plan). The findings the record states:

- The chunked lane works end to end and answers exactly: every pooled
  checksum matched its replica bit for bit, at both pool sizes, every
  kernel cost.
- At a trivial per-element kernel the copy protocol dominates — each
  element crosses the region three times (copy-in, kernel, copy-out,
  all atomic words) plus a chunk handshake: 3.55x / 5.54x slower than
  serial at niter 1 (two / four workers), 3.30x / 2.56x at niter 16.
- The crossover sits between 16 and 128 multiply-adds per element: at
  niter 128 the two-worker lane breaks even (1.013x) and the
  four-worker lane wins — 0.670x, about 1.5x faster than serial. The
  reduce shape (one crossing, trivially cheap kernel) pays 5.8x and
  14.3x — the same lesson from the other side.
- `[build].max-pages` raises the shared memory's DECLARED maximum (the
  grow ceiling the importing host creates the Memory with), NOT the 4 KiB
  region — the region's size is the emitter constant
  (`SHARED_REGION_BYTES`, packages/compiler/src/wasm/emit/layout.ts). The
  record's `max_pages_leg` pins the ceiling path at 512 pages and the
  run's exactness under it.
- Worker-side allocation stayed at zero throughout: nothing in the useful
  shape needed it, so the design note's per-worker-heap clause stays a
  decision for a future note revision, not a silent workaround.
