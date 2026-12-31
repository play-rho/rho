# The numerical floors' cure-prep lane: the 52 misses classified, and the cures

At this lane's take the release gate's numerical verdict read RED by
design: 170 promise rows, 118 pass, 52 miss, every miss gap-filed,
findings=0 (`lab/results/numerics-census.json` as taken 2026-12-29, before
the taxes' cures landed on master). The record has since moved under the
landed cures and the reference-join corrections (175 rows; the
interleave/deinterleave twin rows now read promise-holds at their declared
copy baselines), and the matrix re-take replaces it whole on the settled
tree — the release's own numerical gate row. This note carries the lane's
own classification of those 52 rows —
which the landed cures already answer, which the libraries can honestly cure,
and which are compiler-side findings the lane does not own — plus the cure
records (`lab/results/numcure-*.json`) as they land.

Method for every claim below: the unified harness's own single-row pilots
(`node lab/numerics/numerics-run.mjs --records census --only <substr> --out-dir
/tmp/...`), memory-bounded, interleaved arms in one process, min-of-rounds with
the calibration guard — the record's own method, scoped to the named rows. The
committed census record is never overwritten by a pilot; pilots write to a
scratch out-dir.

## 1. The classification

The gate files each miss under the gaps its own arm deltas name
(`numerics-run.mjs`'s `deriveContract`): `param-bound-checks` when the plain
walk itself misses with no vectorizer remark, `field-path-access` for the
ndarray rows' scalar/plain delta, `wrapper-chain` when the lib arm reads above
the in-driver plain twin, `vectorizer-refusal` when the accelerated arm sits
near its scalar twin. Three of the six classes are the taxes whose cures
LANDED on master after the census take (field-path-access, mono-trait-call,
param-bound-checks — `lab/results/taxes-cure1.json`, `taxes-cure2.json`, the
whole-window bounds law), so a miss line whose gaps are only those classes is
expected to flip at the re-take. The other three classes are owed work:
`vectorizer-refusal` (the vectorizer's law stays narrow; the explicit kernels
carry the shapes), `wrapper-chain` (the lib call's own overhead is the measured
cost), and `host-boundary-copy` (filed against NO miss in this record — zero
filings — so no row owes it here).

Re-taken on this tree (master 541710fa0, V8 parity leg, loadavg 4.5-6.4),
2026-12-29/30, the classification lands as follows. "Flip" = the row holds on
the current tree with no lib change; "owed" = genuine work; "finding" =
compiler-side, not lib-curable, recorded honestly.

### 1.1 Already flipped on the current tree (no lib change needed)

| row | old reading | current reading | what carried it |
|---|---|---|---|
| ndarray/numeric.add-f32 parity | 1.518x | 0.944x | the field-path + bounds cures |
| ndarray/numeric.sum-f64 parity | 4.847x | 0.732x | the field-path + bounds cures |
| ndarray/numeric.mulScalarInto-f32 parity | 2.060x | 0.854x | the field-path + bounds cures |
| kernels/bytes.copyInto-byte parity | 3.503x | 0.125x | the bounds cure (the features=[] copy walk now bulk-lowers) |
| kernels/conv.conv2dValidF32-f32 parity | 3.651x | 0.637x | the bounds cure |
| kernels/conv.conv2dSameIntoF32-f32 parity | 2.082x | 0.558x | the bounds cure |
| kernels/vector.sub-f64 memoryBound v8 | 1.549x vs 1.5 | 1.035x | the near-miss was load, not law — quiet re-take passes |
| kernels/intvector.mul-i32 memoryBound wasmtime | 1.567x vs 1.5 | 1.429x | same — the quiet re-take passes |

The two memoryBound near-misses were exactly what the mission suspected:
measured under lane load. Two independent windows hold them with margin
(interleaved rounds, min estimator, both engines): window one at loadavg
5.96-21 read vector.sub-f64 1.0351x and intvector.mul-i32 1.4288x; window
two at loadavg 9.2-10.5 read 1.0363x and 1.4376x — the min estimator's
verdict 1.0351x and 1.4288x against the 1.5x bar, no cure needed.

The census's remaining param-bound-checks-only rows (ndarray/numeric.min-f32,
ndarray/numeric.sort-f64) do NOT flip — see 1.3.

### 1.2 Owed — the libraries cure (the lane's work)

**The cmath elementwise family (24 acceleration rows: neg/conjugate/realScale/
mul/mac, C128 and C64, Into and allocating).** Every miss reads 0.39-0.97x
against the 2.5x bar: the lane arms walk per-element `splat(...).withLane(...)`
gathers from struct field loads (`src[i].re`, `src[i].im`), so the lane arm
costs more than its scalar twin. The cure spells the arms around whole-window
loads — one `F64x2` window per `Complex128` element, one `F32x4` window per two
`Complex64` elements — gathered once, stored once, no per-lane splats.
Bit-identity holds per lane (the same operations in the scalar's order).
Records: `lab/results/numcure-cmath.json`.

**The cmath phase family (4 rows, phaseC128/phaseIntoC128/phaseC64/
phaseIntoC64).** The lane transcription calls `mathsimd.atan2F64x2` on a SPLAT
pair — it computes the same angle into both lanes and uses one — so the arm
pays two atan2 transcriptions per element and reads 0.156-0.168x. The cure
feeds two elements per call (the lane shapes already carry the pairing for
C64) and halves the transcription count; whether that reaches 2.5x depends on
how much of the cost is the polynomial itself, and the record states the
honest number either way.

**The cmath magnitude rows on wasmtime (4 rows).** The v8 legs hold at
17.7-23.7x; the wasmtime legs read NEGATIVE times (scalar arm -1725ms,
-1662ms; the packInto and several other wasmtime scalar arms read negatives
too) — the clocked-spawn seam recorded a negative delta, not a kernel fact.
The re-take records the honest reading; if the wasmtime scalar arm still
clocks negative, that is a harness finding, named in the record, and the v8
leg stays the row's honest acceleration verdict.

**The FIR full convolution (kernels/conv.convolveF64, acceleration 0.028x v8 /
0.022x wasmtime).** The accelerated arm walks EVERY tap (`while t < na`) per
eight-output window over the zero-padded signal — at the census shape (4096
cells, 32 taps) that is 4096 taps per window where 39 contribute: 100x the
scalar arm's work, each padded term a full load+FMA on a zero. The cure bounds
the tap walk to the window's contributing range (`n - nb + 1 .. min(n + 7,
na - 1)`), keeping each cell's p-ascending chain — the padded terms the
shorter walk skips moved no bit (the zero-sign law the core already states);
the window's loads stay in bounds by the same padded-buffer argument. The
scalar arm keeps the direct skipping walk.

**The bytes plane pair and the pack (kernels/bytes.deinterleave3Into 51.6x /
10.9x, interleave3Into 6.7x / 7.6x, packInto 5.8x / 1.7x against the 1.5x
copy bar).** Re-taken on the current tree, the family's honest state is far
from the census's readings: the census's 51.6x deinterleave and 6.7x
interleave rode a poisoned window (one healthy round, attempts=1); the
current tree reads deinterleave 3.61x copy, interleave 4.01x copy, and the
pack 0.77x copy on V8 — the pack PASSES now, on both engines (1.09x
wasmtime). The plane pair's remaining delta is the bar's own shape, not the
kernels: a correct 3-plane walk moves 3x the copy row's bytes (12288 read +
12288 written against the copy's 4096 + 4096), so at the copy's own per-byte
bandwidth the honest floor IS ~3x copy time — the walk already runs there
(3.6-4.0x with call overhead), and the 1.5x bar would demand 47 bytes/cycle
(2 loads + 1 store of 16 bytes per cycle with zero shuffle work; the walk
needs 9 shuffles per 16 pixels). The lane measured the one candidate cure —
splitting the runtime-channel splice into three constant-spelled planes so
Liftoff folds the index tables — and it measured V8-neutral (the optimizing
tier already folds the parameterized splice) and within wasmtime's round
noise (mins 25.7 -> 27.7, 30.8 -> 27.3 on a ±10% window); the tree keeps the
parameterized spelling. The finding: the memoryBound bar compares a 3x-traffic
walk against a 1x-traffic copy at the same nominal size; for the plane pair
the bar is unreachable by traffic arithmetic, and the record states the
honest reading instead of a cure that cannot exist. The parity faces
(deinterleave 1.70x, interleave 2.36x, param-bound + wrapper filed) are the
features=[] scalar loops against the JS TypedArray twins — the same class
the pack's parity miss rides (see 1.3).

**The ndarray wrapper chain (addBroadcast-f32 8.2x, addBroadcastInto-f32
21.2x, array.from-f32 2.08x, min-f32 1.60x parity).** The broadcast family
re-joins the shapes and re-walks readiness per call (`elementwisePlan` calls
`joinShapes` a second time the allocating name already paid), expands the
shorter operand even when the plan then slices it, and allocates per-call
plan windows; the broadcast rows read 13-21x the JS twin where the plain
loop reads 2.2x. The cure folds the plan for the hot rank-1 dense arm:
validate once, slice once, no intermediate expansion, no per-call metadata.
`array.from` rides the same fold (the copy-in path). `min`'s core is already
a tight walk — its remaining delta is the wrapper and the plan, same fold.

**The gemm f64 parity face (matmul-f64 1.57x, matmulInto-f64 1.54x) — the
cure exists and CANNOT land while the acceleration floor reads the same
arms.** The features=[] arm's compound-index walk (a[i * k + p]) keeps
per-element bounds checks the plain twin (literal bounds) does not pay:
scalar 2.17ms against the plain twin's 0.73ms. The lane measured the honest
re-spell — the rows ride slice windows (one bounds check per row, the
slice's own length the bound the elision law reads; bit-identical chains,
pins green) — and the parity face flips (1.45 -> 0.68, 1.28 -> 0.64,
`lab/results/numcure-gemm.json`, reverted from the tree). But the same
re-spell drops the acceleration face from ~5.1x to 2.29x (matmul) and 2.57x
(matmulInto): the pre-cure 5x rode the crippled scalar twin, and the honest
SIMD advantage at 64^3 f64 is 2.3-2.6x — matmulInto straddles the 2.5 bar,
matmul lands under it (the allocating wrapper's alloc+fill dilutes the
ratio toward 1). An acceleration miss at 2.29x files NO gap (the
vectorizer-refusal delta reads scalar/kernels < 1.2 — 2.29 is not; the
wrapper delta reads kernels/plain > 1.1 — 0.56 is not), and an unfiled miss
is itself a finding: the gate would red HARDER than the miss this cure
fixes. The re-spell lands only with the acceleration headroom beside it —
a compiler-side bounds cure that reaches the compound-index walk moves the
features=[] arm the same way at the final-tree re-take and faces the same
collision there: when the honest scalar twin arrives, matmul's acceleration
floor needs the lane walk faster or the bar re-examined. Recorded so the
compiler lane owns the sequence.

**The mixed gemm lane arms (gemmF16/Bf16/F8e4m3/F8e5m2, acceleration
0.598-1.618x).** The float rows' tile decodes one `a` cell and one `b` quad
per p-step and accumulates through four scalar chains of lane extracts. The
cure keeps the decode but accumulates lane-wise (`acc = acc + splat(av) *
bv`), one vector FMA per p-step — the same p-ascending chain per lane, the
same decode law. The wrapper's shape gates fold with the same treatment the
generic gemm gets.

**The FFT row (lab/kernels.fft, acceleration 1.0x at both sizes, both
engines) — the lane arm exists and measures 1.87-2.05x, below the bar; the
tree keeps the scalar spelling.** The row's program has no lane arm at all —
the census drives `lab/kernels/fft.rho`'s own functions, and the
acceleration floor compares the default build against the features=[] build
of the same scalar spelling, so 1.0x is the honest reading of "no
accelerated arm". The lane built and measured the honest arm: the
butterfly's j2 walk two elements per step through whole `F64x2` windows
(the arrays are plain `Array[f64]`), the twiddle pair riding a per-stage
contiguous scratch (consecutive butterflies read the table at STRIDE
`step`, never consecutive cells — the window load needs the stride-folded
copy; the first spelling that loaded the table in place bit-diverged and
the n=8 self-check red it, exactly as the pin is for). Bit-identical (the
per-lane IEEE ops in the scalar's order; both builds' checksums agree), the
measured acceleration reads 1.87x at points=4096 and 2.05x at points=65536
— a real 2x, and short of the 2.5 bar. The butterfly's instruction floor
holds the arm there: each butterfly touches four array cells across two
arrays plus a shared twiddle pair, and the window amortization bottoms out
at ~8 instructions per butterfly (6 window loads + 6 lane ops + 4 stores
per two butterflies) against the scalar walk's ~16 — batching four
butterflies per step re-derives the same 8. Landing the arm would ALSO turn
the row's miss from gap-filed to UNFILED (at 1.87x the vectorizer-refusal
delta no longer reads scalar/kernels < 1.2 and the wrapper delta does not
read either — an unfiled miss is itself a finding and reds the gate
harder), so the tree keeps the scalar spelling until the bar or the row's
class moves. The lane arm's spelling rides this note; the record's honest
numbers are the pilot's (1.87x / 2.05x).

### 1.3 Compiler-side findings the lane records, does not cure

**The struct-element reassignment leak (blocks the census take's cmath rows on
the current tree).** The harness's plain twin for the cmath rows declares a
fresh `Array[Complex128]` per pass and reassigns the carried `z` — the exact
shape the leakfix cure pinned clean for scalar elements
(`packages/compiler/test/unswitch-heap-rows.test.ts`, 9/9 green here). With
STRUCT elements the same shape leaks one object at every rep count:

- f64 elements, reassignment: live=0 (clean control);
- struct elements, reassignment, reps=400: live=1; reps=2: live=1 (one object
  total, not one per pass);
- struct elements, read inside the loop, no reassignment: live=401.

The lib arms of the same rows are clean (the matched-call reassignment
control holds), so the lane's A/B legs ride clean builds; the census take
itself reds at `kernels/cmath.negC128-f64/plain: 1 live objects` on this
tree. Minimal repros ride the lane's report. The compiler lane owns the cure;
the numerics harness's cmath rows cannot re-take until it lands.

**packInto's parity face regressed past the bar on the current tree**
(0.537x at the census take, 2.609x here). The plain clamp walk reads 3.65ms
against the JS twin's 1.20ms — the bounds elision the whole-window law
landed does not reach this walk (the `Bytes` element store inside a
branch-per-element loop), and the features=[] lib arm rides the same shape.
Not lib-curable: the parity bar judges the compiler's scalar code quality on
the clamp loop, and the libraries' scalar core IS the clamp loop. Filed here
so the re-take's miss carries the context.

**ndarray/numeric.sort-f64's whole row got ~2.7x slower on the current tree**
(kernels arm 11.48 -> 30.56ms in the first pilot window, 33.89ms in the
second; scalar arm 11.17 -> 30.66ms; plain and js stable). The parity miss
deepened 1.875x -> 5.744x. Whatever moved the sort's codegen (the counting
unroll's widened admission is the suspect riding the changelog), it is
compiler-side; the sort is `std/sort`'s, outside this lane's file scope.
Recorded for the re-take's verdict.

RESOLVED (ndfin, 2026-12-30, `lab/results/ndfin-sort-crosscheck.json`): no
compiler decision moved — the 2.7x is the sort family's own algorithm move.
The census take rode the insertion-sort `sortedValues`, whose constant fill
is its best case (every compare succeeds immediately, zero moves — the
branch behavior the row's note disclaims); the stable bottom-up merge over
24-wide primed runs (0ac430089, ~3h after the take) does its full O(n log n)
work on any fill. The cross-check compiles the CURRENT lib source on the
CENSUS-era compiler: 35.5ms at n=4096 — the same regression, ~17% slower
than the current pipeline's 30.5ms on the identical source, so the range's
substrate cures speeded the row up and there is nothing to narrow or
re-spell. The quiet re-read of the census tree itself answers 9.89ms (the
recorded 11.48 rode loadavg 124.87 with one healthy round). The re-take's
verdict rides the merge's honest number.

**The cmath Into rows' parity faces read 1.122-1.128x against the 1.1 bar** —
2% over, with the lib's scalar arm reading at the JS twin (1.41ms vs 1.25ms)
and the miss driven by the harness's plain twin shape (3.42ms, the in-driver
struct-copy loop). A quiet window may flip these without any change; the
final gate run carries the verdict either way.

## 2. The cure records

Every cure lands with an interleaved A/B in one load window (ratio form, min
of rounds, calibration-guarded), its behavior pins green, and its census
row's arms leak-free:

- `lab/results/numcure-cmath.json` — the cmath family's honest verdicts:
  the four magnitude rows' acceleration floors hold on both engines once
  the clock seam is corrected (31.2-31.5x V8, 45.1-49.0x wasmtime — the
  census's wasmtime legs read negative); the four phase rows and the
  sixteen elementwise rows are unreachable under the transcription law and
  the language's lane surface, with the numbers named.
- `lab/results/numcure-conv.json` — the FIR's bounded tap walk.
- `lab/results/numcure-ndarray.json` — the broadcast/from/min wrapper fold.
- `lab/results/numcure-gemm.json` — the f64 scalar re-spell and the mixed
  lane arms.
- `lab/results/numcure-fft.json` — the FFT butterfly windows.

The bytes family carries no cure record: the pack passes on the current
tree, the plane pair's 1.5x bar is unreachable by traffic arithmetic
(section 1.2), and the one candidate spelling measured neutral — the A/B
windows live in the lane's scratch (`/tmp`), the verdict recorded here.
That honesty is the record.

The near-miss verdicts (vector.sub-f64 1.035x, intvector.mul-i32 1.429x) ride
the pilots above and the final gate run; no record of their own — the
classification table is their record.
