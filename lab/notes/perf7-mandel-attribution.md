# The mandel "+4.7% regression" is the Node upgrade crossing the baselines (2026-12-15)

The 2026-12-15 quiet-window walls (lab/results/baseline.json at c9f54bdd)
showed mandel up 179.44 -> 202.05 ms against the 2026-12-13 baseline
(b4683fd2's baseline.json). Rust moved 174.08 -> 187.22 (+7.5%), so the raw
+12.6% leaves a +4.7% "machine-adjusted regression". The perf7 lane was sent
to attribute it to a compiler commit. Verdict: **no compiler commit regressed
mandel — the two baselines were measured on different engines** (Node
v24.1.0 / V8 13.6.233.10 on 12-13, Node v26.15.0 / V8 14.6.202.34 on 12-15),
and the rust adjustment under-corrects because V8 version effects are
module-shape dependent. No lever landed; every candidate was exonerated by
measurement.

## Evidence

1. **Same-process A/B of the two compilers' output** (one Node process,
   interleaved, 3 warm-ups + alternating best-of-5, load < 1.5,
   `lab/scratch/perf7/abwall.mjs`; old compiler built at b4683fd2): old wasm
   196.5-198.7 ms, new wasm 197.0-197.9 ms — ratio 0.996 and 1.002 over two
   runs (noise). The compiler changes in the window (rc.ts borrowed twins,
   the fine-band allocator, strength/bounds/unroll, coalescing) do not move
   mandel in either direction.
2. **Engine-independent cross-check** (wasmtime 40.0.0 — the same version both
   baselines recorded, so no engine change on this column): old wasm 209-212
   ms, new wasm 210-214 ms. Equal again, and BOTH are ~+8-11% over the 189.69
   ms the 12-13 baseline recorded on this very engine — the machine itself
   drifts, with zero compiler involvement.
3. **The plain-JS mandel kernel slowed +24.8%** (172.52 -> 215.26 ms) across
   the two baselines; `lab/kernels/mandel.mjs` is bit-identical in both
   commits (verified by git diff). No rho code involved at all — pure V8
   13.6 -> 14.6 plus machine state.
4. **The emitted hot function got LEANER, not slower**: `$mandel_checksum`
   went 180 -> 158 instructions; the wat diff (`lab/scratch/perf7/wat/`)
   shows only the coalescing pass's copy removals (temp `local.set`/`local.get`
   round-trips gone, operand order flips on commutative ops) plus the new
   allocator runtime helpers (rho_alloc/rho_drop dispatch, outside the hot
   loop). No RC call exists in the hot function on either side (mandel is
   all f64/i32 locals), which rules out the PERF6 borrowed-twin theory by
   construction, not just by timing.
5. **No tiering artifact hides a faster tier on the new engine**: 40
   consecutive main() calls time flat ~198-201 ms after the first call
   (448 ms incl. instantiate) — there is no later tier that the 3-warm-up +
   best-of-5 method misses on V8 14.6.

Why the rust adjustment under-corrects: rust's module is also instantiated on
V8, so its +7.5% includes the engine change — but V8 version effects depend
on the module's shape (js +24.8%, rust-wasm +7.5%, rho-wasm +12.6% on the
same engine change), so rust is an imperfect proxy. The residual +4.7% is the
V8 14.6 differential on rho's wasm shape, not compiler output: the OLD
compiler's wasm times the same ~198 ms on the new engine.

## Mandel has no compiler lever to bank

The escape loop is f64-latency-bound (y = 2xy + cy; x = x2 - y2 + cx; x2 = x*x;
y2 = y*y — a serial chain both compilers pay), and the attribution file already
notes instruction-count deltas hide on this kernel. Measured here: a 22-instruction
smaller hot body times identical (evidence 1). The kernel header pins the FP op
order ("the op order in the iteration loop must stay identical across the three
implementations" — the checksum is escape counts, which near-threshold orbits
would change under FP reassociation), so recurrence-breaking is off the table
for mandel even where it was legal for luma's integer LCG.

Refusals: no temp-local coalescing extension landed (the queued lever targets
fir's tap loop; mandel's premise was void, and landing speculative churn
against a phantom regression fails the "surgical and measured" bar); no
baseline.json edit (the lane re-measure lives in
`lab/scratch/perf7/results-perf7-quiet.json`; mandel reproduces the committed
202.05 ms machine-adjusted to 202.0, fir 2.31 / luma 1.15 / fnv 1.02 hold
their committed ratios within ~2%).

## Pinned

`rc/f64-escape-loop-no-rc-shape` (claimcheck 360 -> 361): the mandel escape
shape, scaled to 80x50/max 80, must run with checksum 92071 (cross-checked
against the JS twin of the kernel) and ZERO rho_dup/rho_drop call sites in
main. A future RC change that leaks traffic into float-only loops goes RED;
that is the PERF6-candidate theory this lane disproved, pinned as a law.

## Artifacts

- `lab/scratch/perf7/abwall.mjs` — interleaved two-compiler wall A/B
  (load-gated, checksum-asserted; stdout is captured asynchronously so the
  verification flushes after a tick).
- `lab/scratch/perf7/diffwat.mjs` — two-compiler wasm structure diff + wat
  body dump.
- `lab/scratch/perf7/bisectshape.mjs` — per-commit build + emitted-body hash
  (the static bisect; unused in the end because the A/B exonerated the whole
  window at once, kept for the next lane).
- `lab/scratch/perf7/results-perf7-quiet.json` — the quiet-window re-measure
  (all checksums asserted by lab/run.mjs).
- `lab/scratch/perf7/wat/old.mandel_checksum.txt`,
  `lab/scratch/perf7/wat/new.mandel_checksum.txt` — the emitted-body diff.

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
