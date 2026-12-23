# Vectorization: the engine prize probe, the landed pass, and the numbers

Item 20's Codegen row: an auto-vectorizer for alias-free element-wise loops
over `Array[f32]`/`Array[i32]`. Prototype-first with a hard go/no-go, per the
todo's own law ("auto-vectorizing loops whose aliasing is unknown" stays in
the not-to-do list; the BASELINE simd tier is the riding surface). This note
carries the engine probe (`lab/results/vec-prize.json`, the harness
`lab/vec-ab.mjs --mode=hand`), the landed pass (`packages/compiler/src/vec.ts`),
and the landed A/B (`lab/results/vec-autovec.json`, `lab/vec-ab.mjs
--mode=autovec`). All walls ride a 10-lane machine; only within-record ratios
are claims and every record carries its load note and churn guards.

## 1. The engine prize (probe)

The question before any compiler complexity: does the hand-spelled std/simd
shape — 4-wide window loads, per-lane arithmetic, window store, scalar tail —
beat the scalar element-wise loop on both engines (Node's V8, wasmtime 40)?
The probe compiles both spellings through the same built compiler and runs
them interleaved; a zero-rep base module (fill + checksum only, shared by both
sides) timed as a third interleaved side gives the kernel-only ratio (pass
wall over pass wall) by subtraction, and the whole-spawn ratios stay in the
record as the conservative lower bound. stdout bit-equality is enforced per
config on both engines (f32 add/mul are per-lane IEEE; i32 and byte ops are
exact).

Findings (two runs, both on the loaded shared machine — the first at loadavg
60 with the pre-base-subtraction harness, the committed re-take at loadavg
148 whose kernel-only ratios are the reading; every landed-shape big leg is
churn-clean in the re-take, the flagged legs are named below):

- The scalar loop does NOT auto-tier to SIMD anywhere. V8's TurboFan compiles
  the scalar element-wise loop to per-element loads/adds/stores (the kernel
  moves ~1.1 ns/element at 4M — exactly the scalar op count), and wasmtime's
  Liftoff never optimizes at all. The TurboFan-reality question the lane
  started with is answered: the prize is real on both engines, not an engine
  artifact.
- The kernel-only simd/scalar ratios on the big element-wise kernels (4M/1M
  elements, 24-48 in-main reps): V8 0.393-0.563 (1.78-2.55x), wasmtime
  0.435-0.638 (1.57-2.30x) — every big kernel clears the 1.5x bar on BOTH
  engines on the kernel-only reading (the whole-spawn ratios run 0.398-0.684,
  compressed by the spawn's startup and the fill/checksum dilution the base
  subtraction removes).
- The small sizes (16/256/257 elements, L1-resident, high rep counts) are the
  BIGGEST relative wins, not the epilogue-cost losses the todo feared:
  1.15-11.4x on both engines — they are instruction-issue-bound, and 4-wide
  cuts the per-element instruction count 4x. No small config regresses.
- The bytes shapes win hardest (xor at 4M: 6.1x V8 / 5.2x wasmtime
  kernel-only).
- The re-take's churn-BAD legs (bytesxor-4m, f32add-256 scalar, f32add-16
  scalar, f32add-257 simd, i32add-256 simd, bytesxor-256 scalar) are the
  machine's load swings, not the measurement's: the four LANDED shapes' big
  legs (f32add/f32wide/i32add/f32scale at 4M) are all churn-clean, and the
  flagged small legs show no regression either way. A quiet re-take rides the
  walls-retake machinery.

Verdict: GO. The engine win is real on both engines, far outside the 0.94-1.06
control band, and the hand shape itself is not already reaching the same speed
anywhere.

## 2. The landed pass

`vectorizeElementwiseLoops` (`packages/compiler/src/vec.ts`), wired after
`unswitchInvariantLoops`, before `unrollCountingLoops` and rc-insert; it runs
only where the SIMD tier is on (`simdSurfaceEnabled` — an off-tier build is
untouched, byte for byte). The rewrite emits exactly the IR a hand-spelled
std/simd loop produces — `rho_simd_load_*`/`rho_simd_store_*` calls the
emitter expands in place and `wasm: "v128"` lane binops — so rc-insert,
the hoist, strength reduction and coalescing see ordinary std/simd code. No
emitter change rides the pass.

The firing law (full statement in vec.ts's header; the shape the language can
prove):

- Counting shape: condition exactly `k < end`, `end` produced by
  `rho_array_len`/`rho_bytes_len` on one receiver X (the for-range lowering
  and the `let n = a.len()` spelling both qualify — the bounds elision's own
  counting-law shape), the counter a non-negative constant init written
  before the loop, step +1 in the body's last flat position, flat body.
- Every access site's index is EXACTLY the counter; every get precedes every
  set; the body writes nothing but the step (an accumulator is a reduction —
  no horizontal add in std/simd — and refuses).
- The ops: f32 add/sub/mul/div/min/max/abs/neg/sqrt over f32 windows; i32
  add/sub/mul and the lane-blind and/or/xor over i32 windows; and/or/xor only
  over Bytes windows (a byte add wraps at 8 bits, the lane at 32); integer
  division refuses; the debug build's overflow-stamped ops refuse; the
  instrumented build's step calls refuse.
- The receivers: X, plus any Y proven by the build law — Y produced by
  `rho_array_fill_val` (Array.new(count, value)) whose count traces to the
  same constant or source local as X's own build. Two parameters could alias,
  so a body over two parameters never fires. Same-index windows would keep
  even aliased receivers' values equal (same window, loads before stores),
  but the windowed stores' bounds need the length law regardless.
- The strict scan (the elision's exhaustiveness argument, re-derived): the
  executed stretch from the builds and the len call to the loop, and the
  loop's own body, admit plain scalar computation, the length-preserving
  element accesses, the builds and the trap guards — nothing else. Pushes,
  pops, user calls, allocations, field stores refuse: a grow-by-push kernel
  keeps its scalar loop (Bytes built by the standard push loop therefore
  never fires in v1 — a Bytes receiver is provable only as X itself).

Trap parity is the reason the law is this narrow: a 4-wide window at `i`
needs `i + 4 <= len`, so a windowed rewrite of a CHECKED loop traps up to
three iterations earlier than the scalar's first out-of-range element, with
a different record and different pre-trap side effects. The pass fires only
where nothing it emits can trap — the main loop's own condition `i + 4 <= end`
plus `end == len(X)` proves every window in range, which is also why the pass
emits UNCHECKED window calls and the natural hand-spelled `loadF32x4` shape
(checked) cannot.

The proofs (`packages/compiler/test/vec.test.ts`): the firing pins (while and
for-range spellings, zip, in-place, parameter receiver; the main loop's
`i + 4 <= end` shape), the refusal pins (both-parameter aliasing, accumulator,
constant bound, offset index, integer division, byte add, nested control, a
user call in the body, a push or a user call in the scanned stretch,
mismatched zip sizes, the debug build's stamps, the off-tier build), and
exactness — the 1..257 sweep (every odd size drives the scalar tail) for the
f32 add/wide and i32 add/bitwise bodies, in-program and across separate
compilations, leak-free, bit-identical.

## 3. The landed A/B

`lab/results/vec-autovec.json` (`lab/vec-ab.mjs --mode=autovec`): the same
scalar element-wise kernel compiled twice by this compiler — the len-bound
spelling (the pass fires) against the const-bound spelling (refused, stays
scalar) — interleaved rounds on V8 and interleaved spawns on wasmtime, the
zero-rep base subtracting the fill/checksum dilution. The scalar twin's
accesses keep their checked sites (the const-bound shape has no length law),
the pass's side runs unchecked windows 4-wide; the kernel-only ratios:

| Config | V8 whole | V8 kernel | wasmtime whole | wasmtime kernel |
|---|---|---|---|---|
| f32add-4m (zip, 48 reps) | 0.147 | 0.106 | 0.178 | 0.103 |
| f32wide-4m (24 reps) | 0.167 | 0.105 | 0.227 | 0.114 |
| i32add-4m (48 reps) | 0.139 | 0.100 | 0.179 | 0.104 |
| f32scale-4m (in-place, 24 reps) | 0.304 | 0.174 | 0.278 | 0.106 |
| f32add-256 (200k reps) | 0.076 | 0.076 | 0.183 | 0.097 |
| f32add-16 (1M reps) | 0.127 | 0.127 | 0.336 | 0.136 |
| f32add-257 (epilogue runs) | 0.079 | 0.079 | 0.184 | 0.099 |
| f32wide-256 | 0.064 | 0.064 | 0.239 | 0.121 |
| f32scale-256 | 0.123 | 0.123 | 0.229 | 0.125 |

Every config churn-clean, every pair's stdout bit-identical on both engines,
every run leak-free. The pass beats the scalar spelling 5.7-10x kernel-only on
the big shapes and 7.4-13x on the L1-resident shapes — the scalar twin's
per-element bounds checks (three checked sites per element, no length law for
the const-bound spelling) are most of the gap, the 4-wide arithmetic the rest.

## 4. The honest splits

- The hand-spelled checked `loadF32x4` shape captures only part of the prize
  (kernel-only 1.57-2.55x on the big shapes; its window checks stay). A hand
  writer who spells `loadF32x4Unchecked` — claiming the same proof the pass
  derives — reaches the pass's numbers. The pass's output is faster than the
  idiomatic shape because its proof lets it drop the checks: the landed A/B
  runs the same shapes 5.7-10x over the scalar twin.
- The wasmtime spawn walls carry ~5.5-19 ms of process startup (recorded);
  the kernel-only ratios are the engine's answer.
- The todo's small-size fear is refuted: the epilogue's scalar tail costs
  nothing measurable — the small shapes are the biggest relative wins.
- Bytes vectorization never fires on push-built Bytes in v1 (the build law
  has no Bytes shape); a Bytes param receiver's in-place xor fires.
- Reductions (`total += a[i]`) refuse: no horizontal add in std/simd — the
  lane partial sums would need one, and relaxed-SIMD stays reserved.

## 5. What would move this

- The build law widening to `rho_array_new_cap` + push-loop length tracking
  (presize's counting shapes) would let the standard grow-by-push kernels
  fire, Bytes included.
- Alias-aware receiver pairs (the same-window argument is already sound for
  them) would let the two-parameter library shape fire.
- A horizontal add in the tier's vocabulary would open reductions.

## 6. The widened ops (the item-96 remainder)

Once the std/simd surface carried the full family set, the pass's own op
vocabulary was the remainder: the shifts and the rounding family the
families name and the scalar loops spell. The map (each entry exact where
it rides, `packages/compiler/src/vec.ts`'s THE WIDENED OPS paragraph):

- The shifts: scalar `<<`/`>>` over i32 windows ride the `i32x4` shifts,
  over i64 windows the `i64x2` shifts, for a constant or a write-once-local
  count — both sides of the map take the count modulo the lane width by the
  same wasm law, and the count is the lane instruction's scalar i32 operand
  (an i64 count slot — the lowerer widens shift counts to the left operand's
  width — wraps to i32 first, exact because 64 divides 2^32). Over Bytes the
  count must be a constant with `count & 31 < 8` and the signed byte shift
  refuses (the lane reads 0x80 as negative i8); the Bytes shapes stay latent
  behind the push-built length law either way.
- The rounding family: scalar ceil/floor/trunc/nearest over f32/f64 windows
  are the scalar IEEE method per lane — bit-identical to the twin.
- The refusals the widening wrote down: a narrow-law op on a word-slot
  narrow array (u16/i16/i8) refuses — the scalar op masks at production
  (`Array[u16]`'s `x + 10000` wraps at 16 before the store), the lane
  vocabulary has no 16-bit mask, and until this law the rewrite STORED THE
  UNMASKED WORDS (the scalar twin answered 4464, the vectorized loop 70000 —
  the divergence the pin holds); and a shift count that is the counter or
  any per-iteration operand refuses (no varying-lane shape exists).
- The scanned stretch admits `rho_array_get8f` now — its set twin was
  listed and its get twin was not, and one earlier Array[f64] loop silently
  kept every later candidate in the function scalar.

The A/B (`lab/results/vec-widened.json`, harness `lab/vec-widened-ab.mjs`,
the era-free vec-autovec shape at load 1m ~32/28 under the 120 bar,
calibration healthy both ends): kernel-only simd/scalar ratios — i32 `<<`
and `>>` at 4M elements 0.23 on V8 and 0.10 on wasmtime (4.3x/9.6x), i64
`>>` at 2M 0.46/0.21 (2.2x/4.8x), the f64 rounding pair at 2M 0.41/0.19
(2.4x/5.3x), the 256-element shapes 0.15/0.10 and 0.35/0.21 (the scalar
twin's checked sites are most of even the small gap), and the sequential
f64-then-i32 pair at 2M 0.44/0.28 — every config's stdout bit-identical
across the spellings on both engines, every run leak-free, every leg
churn-clean.
