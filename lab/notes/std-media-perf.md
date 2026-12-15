# Provisional perf numbers for the std media units (2026-12-15)

The std media lane (branch `lane-stdmedia`) measured its two new units
provisionally, with the same caveat the 2026-12-14 perf lane recorded: the
machine was busy with parallel lanes the whole time — load average 11.2 (1-min)
sustained against the quiet-window threshold of 1.5 — so these numbers are
upper bounds and NOT wall-measurement claims. The quiet-window recipe
(`wall-measurement-recipe.md`) applies unchanged if anyone wants honest
columns; nothing here feeds `lab/results/`.

## What was measured

Through the real pipeline (`compileProject` + `instantiateRho`, host-side
`process.hrtime` around repeated `main()` calls on one instance, median of 25
runs after one warmup, Node 26.15, Apple M4 Pro):

- **std/dsp FFT, N=4096**: **0.39 ms** median per transform (min 0.38, max
  1.98 under load spikes). The driver builds a 4096-point sine, perturbs it
  (4096 stores) so every in-place transform does full work, and transforms.
  One twiddle table of n/2 = 2048 cos/sin pairs is built per call from
  std/math's pure-rho trigonometry — the table, not a recurrence, is what
  keeps bin k's phase at the trigonometry's own error; 12 stages of 2048
  butterflies follow. A rho `math::cos` is a few hundred flops of fdlibm
  polynomial, so the table build is a substantial fraction of the 0.39 ms —
  a persistent table across calls (or rho-level memoization, which does not
  exist yet) is the obvious lever if a caller transforms many same-size
  signals.
- **std/video y4m pass**: a 20-frame 320x240 C420mpeg2 stream (2.30 MB) is
  synthesized once in the driver (23.2 ms median — per-byte `push`, itself a
  useful number for stream-shaped writers), then each timed pass is
  `video::read` (full header + frame walk, offsets recorded) plus
  `motionScore` (20 frames of 76,800 luma bytes, i64 accumulator):
  **48.4 ms** median for build + pass, i.e. **~25 ms** for read + score
  alone by subtraction of the build-only twin (23.2 ms).

## Caveats

- Parallel lanes: the numbers were taken at load 11.2 (1-min average), not
  the quiet window's < 1.5. Expect the quiet-window numbers to be tighter
  and less scattered (the max already drifts 2.5x the median).
- Host-side timing includes the wasm call boundary but nothing else; the
  leak check ran separately (the claimcheck probes drive both drivers
  leak-free).
- These are PROVISIONAL measurements of new code, not baselines: nothing in
  `lab/results/` or `lab/common.mjs` changed, and no kernel was added.
