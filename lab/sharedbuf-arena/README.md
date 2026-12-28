# The published shared buffer's timing lab

The measured record the shared-memory mechanism's landing names:
**one shared buffer, two workers running one elementwise kernel over it
with no copy anywhere — through the PUBLISHED surface
(`kernels/shared`'s `SharedArena`, spans, and typed scalar family), not
the validating probe's hand-bridged layout.** The committed record is
`lab/results/sharedbuf-arena.json`; the probe's committed ratios
(`lab/results/sharedbuf-probe.json`) are the model this table sits
beside, and the serial and copying legs here ARE the probe's committed
sources (`lab/sharedbuf-probe/serial.rho`, `copying.rho`), unchanged —
only the zero-copy leg is new.

## The legs

| leg | source | storage | workers | copies of bulk data |
| --- | --- | --- | --- | --- |
| serial | `lab/sharedbuf-probe/serial.rho` | two heap `Array[f32]` | 0 | 0 |
| copying | `lab/sharedbuf-probe/copying.rho` | heap arrays; std/parallel's `copyInF32` / map / `copyOutF32`, 32768-element chunks | 2 | 2 passes per element per round |
| arena | `arena.rho` (this directory) | **x and y are SPANS the `SharedArena` handed out of the region** (16-aligned, generation-counted; the manifest spells `shared-region-bytes = 2621440`) | 2 | **0 — the workers read and write the span bytes in place** |

The arena leg's protocol is the probe's, now through the published law:
main fills the spans (plain stores through the span addresses — the flag
is the ordering), publishes the spans' words to region cells, then
publishes the fill with `atomic.handoffI32` (store the flag FIRST, then
notify — a parked worker wakes on a notify, never on the store alone).
Each worker parks past the fill flag (`waitPastI32`), runs `rounds()`
rounds of the kernel over its disjoint half (the fixed contiguous split,
one output range to exactly one worker), and publishes its done flag
with an atomic add; main spins on the flags under the watchdog budget (a
spinning waiter never parks, so the store alone is exact there) and
reads y through its own span loads. Every element access rides the typed
family's f32 form — one plain `f32.load`/`f32.store` each, the bits
moved with no conversion step beside the memory access (the probe's leg
rode `raw.load32` + `f32.fromBits`, two instructions).

## Exactness

The three legs print ONE checksum per (niter, rounds) — the harness's
JavaScript replica's value, bit for bit, held by `run.mjs`. The arena
leg's committed pilot checksum (433593880831709 at niter=1) is also
bit-identical to the probe's shared leg's committed checksum: the
published surface answers exactly what the hand-bridged probe answered.
The leg's own CLI run additionally sampled-verifies 17 elements against
the fill formula, so a plain `rho run` answers with a real verdict.

## Measurement

```sh
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
  --timeout 1200 -- node lab/sharedbuf-arena/run.mjs \
  --out lab/results/sharedbuf-arena.json
```

The house method (the probe's, and
`lab/notes/wall-measurement-recipe.md`'s): pilot, 3 warm-ups, 9 timed
`rho run` spawns, min reported, 3-spawn churn re-check within 1.5x. The
committed record's load fields name the load it was taken under; the
within-record ratios are the only claims, as the record's `load_note`
says.

The committed record's table (2026-12-28, taken under load — the ratios
are the claims):

| shape | niter=1 (memory-bound, 400 rounds) | niter=32 (compute-bound, 24 rounds) |
| --- | --- | --- |
| serial | 1.0x | 1.0x |
| copying pool (2 workers) | 4.64x **slower** than serial | 1.74x slower |
| arena, published surface (2 workers) | **0.92x serial, 0.20x of the copying pool** | 0.94x serial, 0.54x of the copying pool |

Beside the probe's committed ratios (copying 4.90x / shared 0.84x
memory-bound; 0.93x churn-named / 0.76x compute-bound, also taken under
load), the
published surface keeps the zero-copy win: the copying pool erases the
second core for any kernel that is not compute-heavy, and the shared
spans are the only path that keeps it.
