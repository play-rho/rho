# lab/numerics — the unified numerical performance system

One harness, one schema, one command that re-takes every numerical
record, and the gate that judges them.

```
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
  --timeout 5400 -- node lab/numerics/numerics-run.mjs
```

takes the census (`lab/results/numerics-census.json`), the reference
(`numerics-reference.json`) and the boundary (`numerics-boundary.json`)
records. `node lab/numerics/gate.mjs --records census,reference,boundary`
judges the committed records; `--plant <row>[:scalar|reverse|small]`
re-measures one row live with a planted arm substitution and requires
the gate to red on it.

## The supersession

The new records SUPERSEDE the older per-lane records; those stay as
history:

- `lab/results/kernels.json`, `kernels-engines.json`,
  `kernelsgemm.json`, `kernelsbytes.json`, `kernelsconv.json` — the
  kernels families' three-way records. Their questions (the accelerated
  arm against its SIMD-off twin and the plain twin) are answered by the
  census's rows, one schema, both engines, with the JS TypedArray arm
  the old records never carried on the same rounds.
- `lab/results/ndarray.json` — the ndarray convenience record. Its
  parity bar (1.10) is the census's parity floor verbatim; its rows are
  the census's dense rows.
- `lab/results/simd-library.json` — the audio/dsp pair record. Its
  rows ride the census's byte/closure rows' schema.
- `lab/results/kernelcons.json` and `lab/results/nnmig.json` — the two
  divergent consumer records. Their definitions disagreed (one timed
  bare cores, the other whole public calls whose hand side allocated by
  a push per cell); the census's consumer section carries ONE
  definition (see `consumers.mjs`): the whole public call a consumer
  spells today against the whole pre-migration hand arm it replaced,
  both builds both sides, the JS twin of the whole call's work riding
  the same rounds.

A number in a superseded record answers nothing at the cut; the gate
reads the numerics records only.

## The one schema (`rho-numerics/1`, `schema.mjs`)

Every record carries: the schema name, the record kind, the date and
machine, the load average at start, the `baselines` block naming every
baseline's version (the compiler build, the JS engine and flags, the
wasmtime version and invocation flags, the Rust toolchain, targets and
cargo flags — a missing toolchain records its absence and the record
says so, never a faked column), the sizes, the exactness law, the
`laws` block (timing, ratio form, exactness), the floors as numbers,
and the gap catalog.

The floors (the design record may tighten one; loosening one needs a
reviewed record change that says why):

| floor | value | promise? | judged by |
| --- | --- | --- | --- |
| parity | 1.10 | yes | rho `features=[]` over the JS TypedArray loop of the same work at large inputs — a V8-leg floor (the JS twin rides the JS host's rounds; the wasmtime leg carries no JS arm) |
| acceleration | 2.5 | yes | the accelerated arm over its SIMD-off twin (compute-bound rows), every engine the record covers — higher is better |
| memoryBound | 2.0 | yes | the accelerated arm over the memory copy of the same bytes, same rounds (bandwidth-bound rows), every engine the record covers |
| rustBand | 1.5 | no | the accelerated compute arm over the Rust-to-wasm reference on V8, only where a like-for-like reference exists |
| smallArray | 15.0 | no | the whole call at the smallest measured size over the plain in-driver twin, same rounds |

Ratio form: a floor is judged by the ratio of arms measured in the same
process and the same rounds (V8) or the same clocked-spawn protocol
(wasmtime), never by an absolute wall. The wasmtime leg runs the same
round structure over clocked in-module runs — the module reads the WASI
preview1 monotonic clock around its rep loop and prints `ms=` ahead of
the checksum, so the process spawn never enters the reading.

Exactness: every arm prints one checksum line — the 64-bit wrapping sum
of the raw element bit patterns of the LAST pass's output — byte-
identical across every arm, build and engine; a divergence is a bug,
not a rounding story. Live objects read 0 after every V8 run.

## The arms

Every row takes: the library call under the default build (the
accelerated arm), the SAME driver under `features: []` (the SIMD-off
twin), the in-driver plain-loop twin of the same work (the
gap-diagnosis arm), the hand-written JS TypedArray arm (fround at every
f32 rounding step — the conservative exact spelling; it can only make
the JS baseline harder to beat), and for the compute rows the
Rust-to-wasm reference. The JS arm rides the same V8 rounds as the rho
arms — the parity ratios come from one process and one round set.

## The census and the gap mapping

The census covers every public operation of `kernels/vector` (f64),
`kernels/vectorf32` (f32), `kernels/intvector` (i32), `kernels/bytes`,
`kernels/gemm`, `kernels/conv`, the FFT compute row
(`lab/kernels/fft.rho`'s own functions, its own JS twin answering
beside), and the ndarray faces' high-level paths — 127 rows, classes as
the packages' perf-class manifest states them. The contract table is
GENERATED from the measurements: each row's floor readings with their
verdicts, and for every missed promise floor the compiler gaps the arm
deltas name (the vectorizer's own refusal remarks are collected per row
and cited; the wrapper-chain, field-path, trait-call and bounds
predicates read the record's own numbers). A promise row that misses
with no gap filed against it is itself a finding: the run names it and
the gate fails on it. Re-classifying a gap is a change to the record's
generated mapping, never a remark.

## The reference record

The three abstraction-tax shapes — field-path element access against a
local binding (read-write and read-only), the monomorphized
trait-method call with array arguments against direct access, the
parameter-bounded loop against the length-bounded loop — each against
its JS twin, both engines. The record's `taxes` block carries each
shape's tax reading; every cure's BEFORE/AFTER delta lives beside it in
the per-cure records.

## The per-cure A/B records

`node lab/taxes-ab.mjs` (through the memory-bounded runner) re-takes the
three shapes across the cures' internal switch states in ONE load
window — `baseline` (both switches off: `fieldPathBindOpt: false`,
`traitLeafInlineOpt: false`, the pre-cure code paths), `cure1` (the
field-path binder on) and `cured` (the shipped tree) — and writes the
record set: `lab/results/taxes-baseline.json` (the A/B every cure is
judged by), `taxes-cure1.json` (the lowering cure's delta, the two
field-path shapes) and `taxes-cure2.json` (the trait-leaf inline's
delta, the trait-call shape). Every arm of a shape — every switch
state, both engines — answers one checksum integer and zero live
objects; the arms ride the same rounds, rotated. The parameter-bounded
shape rides every state unchanged (its cure is the vectorizer's
per-receiver conjunct law and carries no switch); its baseline-state row
is the shape's baseline, not its cure's. On wasmtime the cured trait
arm reads above its vectorized direct spelling (the inline is scalar
where the direct loop vectorizes — the scalar-fallback class, stated in
the records); the inline itself is what the bar holds.

## The boundary record

A large array in and out by copy and by zero-copy view, over the
module's own ABI surface (`rho_abi_alloc`/`rho_abi_free`; the 24-byte
array object, the length at +12 and the data pointer at +20), plus the
view-write arm (what a producer pays to write linear memory directly).
V8 only — the boundary is a host-language shape.

## The gate and the plant

`gate.mjs` fails on: a stale contract (the verdicts are recomputed from
the readings), a promise miss with no gap filed, an unmeasured promise
row, a missing record (an unrun gate reads red, never green). The
plant: `--plant <row>` forces the named row's scalar arm in place of
its accelerated one (compiling the accelerated arm at `features: []`);
`:reverse` forces the accelerated arm in place of the SIMD-off twin
(the twin compiles at the default build); `:small` measures the row at
its smallest size while the labels claim the large-input parity floor.
The gate re-measures the row live and must red on the plant — a gate
that stayed green under a planted breach is a gate that reads labels,
not measurements, and it fails itself. The plant directions are tested
in `tools/numerics.test.mjs`.
