# Consumer SIMD inventory — audio, graphics, nn

The read-only inventory the consumers-migration item stands on: every
place in `@rho-libs/audio`, `@rho-libs/graphics` and `@rho-libs/nn` that
touches the SIMD surface today, the shape each site needs from a shared
numeric substrate, and the sites where order or semantics makes a
substitution dangerous. MIGRATION STATUS: the nn matmul pair is migrated
(see the blocked-matmul grouping); the packages' remaining arms are the
pending slices this note's groupings name.

## How the consumers touch SIMD

- **No module in the three packages imports `std/simd`.** The grep over
  every unit answers zero `import "std/simd"` lines. Every vector op is
  the language's own lane-typed builtin surface — `F32x4`/`F64x2`/
  `I32x4`/`I16x8`/`I8x16` values, their methods (`splat`, `shuffle`,
  `narrow*`, `dotI16x8S`, `truncSatF64x2SZero`, …) and the `load*/store*`
  window calls over `Array[f32]`, `Array[f64]` and `Bytes` — gated by
  the packages' own `#[cfg(simd)]` / `#[cfg(not(simd))]` capability
  pairs. The migration item's "they import neither std/simd nor the raw
  layer" law is therefore already half-true at the import level; the
  work is replacing the raw builtin calls, not removing an import.
- Every accelerated walk is one arm of a pair whose baseline twin is
  byte-for-byte the same computation in a scalar loop, and every pair is
  pinned bit-identical under both builds (`tools/capabilities.test.mjs`
  plus the units' own `std/tests` drivers). Any migration that changes
  a bit breaks a pin that exists today — that is the bar each grouping
  below carries.
- **The boundary is pinned mechanically** (`tools/consumers-boundary.test.mjs`):
  no `std/simd` import anywhere in the three packages, and the raw
  lane-typed surface only in the files the test's pending register names
  — the not-yet-migrated arms below. A migrated path that regains the
  surface, or a finished migration that lingers on the register, fails
  the suite.

## Site counts

The nn matmul pair's rows below carry MIGRATED status: `nn/product.rho`
no longer carries any vector arm (the file imports `kernels/gemm` and
answers zero lane-typed tokens), so the migrated table is 8 files /
17 kernels:

| package | files carrying vector calls | `#[cfg(simd)]` kernels | notes |
| --- | --- | --- | --- |
| `@rho-libs/audio` | 2 (`audio.rho`, `dsp.rho`) | 2 | resample, the FIR |
| `@rho-libs/graphics` | 2 (`image/png/mod.rho`, `image/yuv/mod.rho`) | 6 | PNG row pair, the two YUV converts, 2 lane helpers |
| `@rho-libs/nn` | 4 (`backward.rho`, `conv.rho`, `elementwise.rho`, `optim.rho`) | 9 | the elementwise family, the conv2d pair, the SGD steps, denseBackward |
| **total** | **8** | **17** | `image/mod.rho` and `nn/mod.rho` name the walks only in prose |

(Migrated away: `nn/product.rho`'s `matmulImpl` and `matmulBlockedImpl`
pair — both matmuls now ride `kernels/gemm.matmulF32`, the shared
register-tiled core's own capability pair; the consumer record is
`lab/results/nnmig159.json`, the kernel-side three-way record
`lab/results/kernelsgemm155.json`. `denseBackward`'s dW/dX legs and
`dense` ride the migrated `matmul` unchanged.)

## Grouped by the primitive each site needs

### axpy / scale / elementwise (f32, whole-array or strided rows)

- `nn/elementwise` `addImpl`, `subImpl`, `hadamardImpl`, `scaleImpl` —
  stride-4 `F32x4` window walks over `Matrix.data`, one IEEE op per lane,
  fresh output; `scale` splats once. Whole-array contiguous f32.
- `nn/optim` `sgdStepImpl` — `out = param - lr*grad`: one axpy
  (`alpha = -lr`) per element, contiguous whole-array f32.
- `nn/optim` `sgdMomentumStepImpl` — the fused pair
  `vel = mu*velocity + grad`, `nextP = param - lr*vel`: two axpy-shaped
  passes over contiguous f32 where the unit spells one walk; a substrate
  that only ships whole-array axpy pays two passes plus temporaries here.
- All three groups keep every output cell on its own lane (each cell
  rides the same ops as the scalar loop through one lane), so
  substitution is safe **iff** the primitive computes each cell with the
  scalar's own op order — nothing here reassociates.

### blocked matmul

- MIGRATED — `nn/product` `matmulImpl` and `matmulBlockedImpl`: both
  public methods are now one call into `kernels/gemm.matmulF32` (the
  shared register-tiled core's own `#[cfg(simd)]`/`#[cfg(not(simd))]`
  pair carries the acceleration; the unit carries no lane-typed surface
  on the product path and imports no raw layer — the boundary test's
  migrated-site pin holds both). Bit-exactness needed no new pin: every
  cell takes the same k-ascending multiply-add chain, so the migrated
  paths answer the pre-migration bits and the existing pins
  (`tools/std-tests-nn.test.mjs`'s differential lines,
  `tools/capabilities.test.mjs`'s both-builds drivers) pass unchanged
  under both builds. The consumer record — migrated paths vs the hand
  arms they replaced, both engines, nn's own shapes — is
  `lab/results/nnmig159.json`: parity-or-better at the cost-center
  shapes (the api-blocked twin, the scale driver's second tile, the
  64^3 bench shape read 2-11.6x better on V8), with the tiny
  correctness-pin shapes' fixed wrapper premium named beside them.
- `nn/backward` `denseBackwardImpl` — its `dW`/`dX` legs ride the
  migrated `matmul` (so they moved with it); only the `db` column walk
  is its own (see reductions).

### conv / stencil / window

- `nn/conv` `conv2dValidImpl`, `conv2dSameImpl` — sliding k x k windows,
  4-wide over the input row: per tap, `splat(kernel[kx]) * loadF32x4`
  accumulated into the output row's lane accumulator. The reads are
  strided windows, not whole arrays; the accumulation order is
  ascending-tap per output cell.
- `audio/dsp` `convolveImpl` — the FIR: a padded ring (`xp`), per tap
  `F64x2.splat(a[t])` times two shifted window loads, ascending-tap per
  output cell over f64, with a scalar tail. Shape: overlapping strided
  windows over a padded f64 buffer — no whole-array form expresses it.
- `graphics/image/png` `addPrevRow16` — the Up filter: a SWAR byte add
  per 16-byte lane (mask-high-bit, add, xor-carry-restore) over `Bytes`
  windows; byte semantics, mod-256 exact, and the pin walks all 65 536
  byte pairs.
- `graphics/image/png` `copyRow16` — a pure 16-byte window copy between
  a `Bytes` owner and a `Slice[byte]` window; the trivial byte-window
  member.

### byte-window map (Bytes in place, byte lanes)

- `graphics/image/yuv` `yuvFromRgbImpl`, `rgbFromYuvImpl` — the converts:
  extended byte loads (`load8x8U`), one byte shuffle per channel
  (deinterleave), the exact dot-widen to i32 (below), fixed-point i32
  lane chains (wrap-exact, same association as the scalar), arithmetic
  shift, lane min/max clamps, then narrowing packs and the re-interleave
  shuffle. Byte windows over `Bytes`, four pixels per step, plus a
  scalar tail that rewrites the group's junk bytes.
- Nothing in kernels/ndarray today speaks byte lanes; this family is the
  strongest byte-window-map candidate (and its 12x-class win is the
  measured prize — `lab/results/simd-library.json`'s yuv rows).

### interleave / deinterleave

- `graphics/image/yuv` `interleave16` — the `[a, b, a, b, …]` i16 lane
  layout from two splats through one `I8x16` shuffle (bitcast bridges,
  pure typing).
- `graphics/image/yuv` `widen32` — i16 lanes to exact i32 lanes via
  zero-interleave + `I32x4.dotI16x8S` with `[1, 0]` pair constants: the
  pack-free widen the converts lean on.
- The converts' output re-interleave (`yb.shuffle(ub, …)` then the
  three-way pixel shuffle) — same primitive family, per-store.

### pack

- `graphics/image/yuv` — the `narrowI32x4U` → `narrowI16x8U` chains that
  bring each channel back to bytes (unsigned saturations that never fire
  on 0..255, so they are exactness-bearing, not value-bearing). No
  kernels/ndarray primitive exists.

### reductions / dot (the order-sensitive heart)

- `nn/backward` `denseBackwardImpl`'s `db` walk — four columns per lane,
  each lane ascending rows: a STRIDED reduction whose lanes carry
  independent partial sums that are pushed as four separate answers. A
  whole-array sum primitive reassociates it; a strided/window reduction
  with the lane law is the only expressible form. Measured only ~1.1x —
  the accumulator chain sets the pace — but never a regression.
- The units' own scalar-by-law members: `nn/elementwise` `sum`, `mean`,
  `mse`, `softmax`'s row max/sum, `argmax` (first-index tie law),
  `relu` (strict `>`), `maxpool2d` (strict `>` chain — `f32x4Max`
  carries the wasm NaN/signed-zero law, not the strict law), the
  activations' f64-transcendental chains rounded once on store. No
  vector call exists at any of these today — on purpose, and any
  migration must keep them scalar for the same reasons.
- `nn/conv` `dense`'s bias row — per-row window adds; the unit measured
  its window add slower than the scalar walk, stays scalar.
- The dot-shaped member that does exist is inside YUV's `widen32`
  (integer dot as a widen trick), not a float reduction.

### mixed-lane cast chains

- `audio/audio` `resampleImpl` — positions per `F64x2` lane, the
  trunc-saturate cast (`truncSatF64x2SZero`), convert-back, the blend in
  f64, the f32 demote and the clamp: lanes ride the scalar chain exactly,
  but the per-lane source frames are gathered at DATA-DEPENDENT addresses
  and the hold-last tail branches per frame — the gather and the tail
  stay scalar inside the unit's own walk. No flat primitive expresses
  this; a migration would need a gather-shaped resampler, not axpy.

## Order- and semantics-sensitive sites (the migration's red flags)

1. **Every f32 walk's bit law is per-cell order, not speed.** The pairs
   are pinned bit-identical, NaN payloads and signed zeros included,
   because lanes carry independent outputs. A substitute primitive that
   reassociates (a tree sum, an FMA, a widened accumulator) breaks the
   pins even when it is faster. Concretely: elementwise/axpy need
   `out[i] = a[i] op b[i]` in the flat order; matmul needs k-ascending
   per cell; the FIR needs ascending taps per cell.
2. **`denseBackward`'s `db`** — a strided reduction whose lanes carry
   their own partial answers; the only reduction-shaped vector walk in
   the three packages. Whole-array `sum` cannot express it; a
   window/strided reduction primitive could, at the same lane order.
3. **`maxpool2d` / `relu`** — semantics-sensitive comparisons (strict
   `>`, first-index ties). The wasm lane max law differs on NaN and
   signed zeros; no substitution without a strict-compare primitive.
4. **`resample`** — data-dependent gathers and a per-frame branch; a
   flat primitive cannot spell it (the record that first refused it:
   `lab/results/kernelcons.json`'s resample no-go row).
5. **The YUV converts** — exactness-bearing integer lanes (wrap i32,
   saturating packs that must never fire) rather than float order: the
   substitution risk is a primitive whose lanes wrap or clamp
   differently, which would move bytes the decode pins hold.
6. **The scalar-by-law members** (sum family, activations, argmax,
   softmax, mse) — already refused by the units' own records; a
   migration item must not rediscover them as candidates.

## What a substrate would have to carry (read-only summary)

Already carried by `@rho-libs/kernels` (over contiguous typed arrays):
fill/copy/map/zipMap, scale/axpy, the elementwise arithmetic with scalar
forms, the exact-order reductions and dot, row-major gemm. The inventory
above adds the gaps the consumers actually need: a conv/stencil/window
family (f32 strided windows, f64 padded FIR), byte-window map over
`Bytes` (copy, SWAR byte add, byte-lane fixed-point chains), the
interleave/deinterleave/pack quartet, a strided reduction with the
lane law for `db`-shaped sites, and either a fused momentum-shaped axpy
pair or the acceptance of two passes there. The whole-array f32 members
are already expressible today — their adoption is decided by measured
regressions, recorded per site in `lab/results/kernelcons.json`; the
gemm adoption's own consumer record is `lab/results/nnmig159.json`
(the first migration slice to move).
