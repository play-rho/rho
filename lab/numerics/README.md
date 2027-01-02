# lab/numerics — the unified numerical performance system

One harness, one schema, one command that re-takes every numerical
record, and the gate that judges them.

```
RHO_MEMWATCH_REGISTRY=/Users/ning/Developer/play-rho/rho/tools/.memwatch-registry \
python3 tools/memwatch.py run --process-mib 8192 --tree-mib 12288 \
  --timeout 21600 -- node lab/numerics/numerics-run.mjs
```

The registry names the MAIN checkout's registry file: the standing
`watch` daemon consults every watched checkout's registry in both shapes
(the `tools/` directory beside the script and the checkout root a
worktree's override names), re-scans the worktree set while it patrols,
and holds a registered run to its own published budgets instead of the
daemon's defaults — the command points at the main checkout's path so
the record publishes where the daemon has always looked, and a
worktree-local override is honored the same way (the run's own watchdog
stays the only killer of its tree either way).

The census's in-process compiles outgrew the workspace's default
2048 MiB-per-process runner ceiling when the table reached 170 rows: the
2026-12-29 take breached at 2075.9 MiB process peak (exit 137, row 44 of
170, the cmath family) — the re-named 8192/12288 ceiling follows the
root test batch's precedent (the fast suite's compile class measured
4131-6146 MiB per process; see `lab/notes/wall-measurement-recipe.md`;
the 2026-12-29 landing take — the whole 170-row table, the bulk shapes
on BOTH engines, the consumer section — peaked at 1088.7 MiB process /
1999.1 MiB tree under it, wall 13.3 minutes on the 12-core M4 Pro
beside the fleet's own loaded lanes). `--sweep none` takes the bulk
shapes alone when the wall window cannot carry the small/medium sweep —
a named skip the landing take rode: the smallArray readings (a
reported-not-held floor) and the sweep-size conversion joins state
their absence, and the full sweep rides the matrix take.

Both engines ride the take. The one cross-engine divergence this
harness ever hit — this machine's wasmtime disagreeing with V8 on the
cmath mac rows' checksums — was CURED at the rows' own spelling, not
skipped: the accumulating `*Into` multiply-accumulate passes never
refilled their accumulator, so the checksum was rep-dependent and the
wasmtime leg's scaled rep ladder answered a different integer than the
V8 leg's; the per-pass refill (`table-cmath.mjs`'s `refill`, spelled
identically on every arm) makes the checksum rep-independent, and the
mac rows ride both engines bit-identically since. The transcendental
rows (the magnitude/phase pair per width) carry `repsLocked` for the
same wall-class reason: their call-heavy chains cost milliseconds per
pass already, so the wasmtime rep scale buys nothing the clock's
jitter needs and put minutes on every spawn under load.
`--skip-wasmtime` with `--wasmtime-note "<reason>"` stays for the day
an engine leg genuinely cannot ride: the record stamps that reason,
never a bare flag, and the README blocks carry the absence line the
renderer spells.

The reference record's shapes are the one load-sensitive surface: the
tax shapes ride microsecond passes, where one sibling lane's burst
dominates the min — a take under the fleet's loaded windows read the
field-path taxes 2.3x and 3.6x against the same tree's calm-window
parity readings. The committed reference record is a calm-window take;
its re-take waits for one (the walls-retake law's quiet-window class),
and the census's floors are the load-robust surface — same-process
same-round ratios with the burst-bar poisoning, taken under load by
design.

takes the census (`lab/results/numerics-census.json`), the reference
(`numerics-reference.json`) and the boundary (`numerics-boundary.json`)
records. `node lab/numerics/gate.mjs --records census,reference,boundary`
judges the committed records; `--plant <row>[:scalar|reverse|small]`
re-measures one row live with a planted arm substitution and requires
the gate to red on it. `node lab/numerics/gate.mjs --verdict
lab/results/numerics-census.json [--plant <needle>]` is the release
gate's verdict path: no measurement, no build — the record on disk is
the whole input — one line per promise miss and one tally line, with
the plant scaling a named row's scalar arm 1.5x in memory for the
breach proof. `node lab/numerics/tables.mjs [--check]` regenerates the
owning packages' README comparison blocks from the same record.

## The supersession

The records here SUPERSEDE the older per-lane records and the retired
first-census system; the superseded files are deleted — their git
history carries them:

- `lab/perf-system/` (deleted) and its records
  `results/perf-census.json`, `perf-contract.json`, `perf-contract.md`,
  `perf-hostbound.json` — the first census lane's system, built before
  the consolidated ndarray and before the schema law carried the
  baselines' versions, the gap catalog and the reference/boundary
  records. Its questions (the families' three-way ratios, the host
  boundary, the README comparison blocks, the release-gate verdict and
  its plant) are answered here, over one schema, by one harness; a
  number in its deleted records answers nothing — the gate reads the
  numerics records only.
- `lab/results/kernels.json`, `kernels-engines.json`,
  `kernelsgemm.json`, `kernelsbytes.json`, `kernelsconv.json`
  (deleted) — the kernels families' three-way records. Their questions
  (the accelerated arm against its SIMD-off twin and the plain twin)
  are answered by the census's rows, one schema, both engines, with the
  JS TypedArray arm the old records never carried on the same rounds.
- `lab/results/ndarray.json` (deleted) — the ndarray convenience
  record. Its parity bar (1.10) is the census's parity floor verbatim;
  its rows are the census's dense rows.
- `lab/results/simd-library.json` (deleted) — the audio/dsp pair
  record. Its rows ride the census's byte/closure rows' schema.
- `lab/results/kernelcons.json` and `lab/results/nnmig.json`
  (deleted) — the two divergent consumer records. Their definitions
  disagreed (one timed bare cores, the other whole public calls whose
  hand side allocated by a push per cell); the census's consumer
  section carries ONE definition (see `consumers.mjs`): the whole
  public call a consumer spells today against the whole pre-migration
  hand arm it replaced, both builds both sides, the JS twin of the
  whole call's work riding the same rounds.

A number in a superseded record answers nothing at the cut; the gate
reads the numerics records only.

## The one schema (`rho-numerics`, `schema.mjs`)

The records carry one of two schema versions, and the gate and the guards
judge both, each by its own rule: `rho-numerics/1` is the committed
2026-12-29 census's version — its contract verdict vocabulary is
{promise-holds, promise-miss, unmeasured} and an empty floors block always
reads "unmeasured"; `rho-numerics/2` (what every fresh take stamps) adds
the **`no-promise`** verdict — a measured row whose operation declares no
promise floor (the section-20 range-parallel rows: the wired thresholds
and the bit-for-bit equality law instead of floors 1 and 2) reads
"no-promise" with its readings riding its sizes block, and "unmeasured"
is reserved for a row whose arms have not landed. The one rule is
`schema.mjs`'s `contractVerdict`; the law it implements is
`spec/internals/numeric-surface.md` section 18's testable form.

Every record carries: the schema name, the record kind, the date and
machine, the tree commit the take rode (the header's `tree` slot, `makeRecord`
stamping it beside the date — the freshness law's mechanical stamp), the
load average at start, the `baselines` block naming every
baseline's version (the compiler build, the JS engine and flags, the
wasmtime version and invocation flags, the Rust toolchain, targets and
cargo flags — a missing toolchain records its absence and the record
says so, never a faked column), the sizes, the exactness law, the
`laws` block (timing, ratio form, exactness), the floors as numbers,
and the gap catalog.

The floors are the design record's numbers
(`spec/internals/numeric-surface.md`, section 18; the design record may
tighten one, and loosening one needs a reviewed record change that says
why). The per-family and per-dtype bars (the small-array multiples, the
mixed-precision fractions) resolve through `floorBarFor` and ride every
reading; the contract stores the resolved bar beside it and the gate
recomputes it the same way:

| floor | value | promise? | judged by |
| --- | --- | --- | --- |
| parity | 1.10 | yes | rho `features=[]` over the JS TypedArray loop of the same work at large inputs — a V8-leg floor (the JS twin rides the JS host's rounds; the wasmtime leg carries no JS arm) |
| acceleration | per family | yes | the SIMD-off twin's time over the accelerated arm's — the speedup, higher is better (compute-bound rows), every engine the record covers. The bar is a number per compute-width family in the design record (section 18): the f32-class four-lane faces at 2.5x, the f64 rows at 2.2x — the two-lane SIMD width plus the measured amortization band — and the drift pin holds `ACCELERATION_BARS` to that declaration in both directions |
| memoryBound | 1.5 | yes | the accelerated arm over the memory copy of the same bytes, same run (bandwidth-bound rows), every engine the record covers — a copy moves 2n cells of traffic and the widest elementwise form 1.5x that, so a walk at the copy's own bandwidth lands exactly at the boundary; the promise admits the walk at the copy's bandwidth with no visible overhead. The same bytes are the row's own: a row whose one pass moves a declared multiple of the size's bytes each way (the RGB plane pair's `copyAt: 3` — n pixels read, 3n bytes written) joins the family copy op measured at that width, in the same take under the same protocols; rows recorded before the declaration keep the same-size join their take rode |
| rustBand | 1.5 | no | the accelerated compute arm over the Rust-to-wasm reference on V8, only where a like-for-like reference exists |
| smallArray | per family | no | the whole call at the smallest SWEEP size over the plain in-driver twin, same rounds; the multiples are the design record's declared list (section 18: the elementwise-class families 3.0x, the matmul-class families 2.0x, every census family named by its own `family` key — the drift pin holds `SMALL_ARRAY_MULTIPLES` to that list in both directions, so a family without its declared number reds the suite); a row the census leg rode at no sweep size carries no reading — reported, not held-on, never guessed from a bulk-size ratio |

The `gemm` family resolves the matmul class's 2.0x multiple (the
2026-12-30 audit fix: the family name was missing from the map, so a
gemm row swept at a small size read the elementwise 3.0 fallback where
the design record holds the matmul class to 2.0x — no committed reading
rode the wrong bar, the gemm rows carried no sweep readings).
| mixedFraction | per dtype | no | the mixed row over the same-shape f32 gemm kernel (`kernels/gemm.matmulIntoF32`, joined from the row the census measures beside): int8 <= 0.50, int16 <= 0.60, f16/bf16 <= 0.75, f8 <= 0.60 |
| storageConversion | 2.0 | no | the conversion row over the memory copy of the larger byte side (the f32 copy kernel, joined from the copy row the census measures beside); the design record holds the lane-arm spellings to 1.5 — a lane-arm row joins with its row-declared bar |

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
`kernels/gemm` (the concrete matmuls — the shared arms ride the pending
threads rows below), `kernels/conv`, `kernels/convert` (the production
storage conversions, floor 6's band), `kernels/mixed` (the
mixed-precision gemm band, floor 5's band), `kernels/reduce` (the
blocked-order reduction family — sum and dot at f32 and f64,
sumSequential, mean, min, max, argmin, argmax and norm2 at f32, the
unit's own schedules spelled slot for slot in the JS twins), the FFT
compute row (`lab/kernels/fft.rho`'s own functions, its own JS twin
answering beside), the ndarray faces' high-level paths, and
`ndarray/numeric.sort` (the sort family) — classes as the packages'
perf-class manifest states them, and the table's coverage pin
(`tools/numerics.test.mjs`) holds the manifest and the table together.
The contract table is GENERATED from the measurements: each row's floor
readings with their verdicts, and for every missed promise floor the
compiler gaps the arm deltas name, filed by the one classifier
(`lab/numerics/gapfile.mjs` — the vectorizer's own refusal remarks are
collected per row, stored beside the readings and cited; the
wrapper-chain, field-path, trait-call and bounds predicates read the
record's own numbers). A promise row that misses and has no gap filed
against it is itself a finding: the take names it and FAILS — a
non-zero exit after the record is written (the record is the finding's
evidence) — and the gate fails on it too. The same exit law carries the
wall law: a reading whose wall is not a positive finite number is a
broken reading, never a data point — a negative wall is the clocked
timestamp's sign seam speaking, a zero wall measured no time — and the
take fails naming the row, engine, size, arm and reading. A miss the six-class catalog
cannot classify is the finding's own message: the catalog grows by a
reviewed record change (a new class or a bar refinement), never by a
guessed filing. The mapping is drift-checked like every generated
table: the gate re-derives every stored filing from the record's own
arm deltas through the same classifier and reds when a stored class
contradicts them, so re-classifying a gap is a change to the record's
generated mapping, never a remark.

The ndarray dense linear algebra and the ndarray plan-based FFT state
their absence this wave: their like-for-like baselines ride
tolerance-shaped laws (the factorization orders, the plan's butterfly),
which the checksum law refuses — their rows join the table when a
bit-identical twin or a named-tolerance arm class exists for them, and
the README blocks carry the stated absence until then. The tensor
container's read/write rows and std's math functions are the same
stated absence (no family carries them yet). The threads path is the
measured exception — the section-20 triples ride the owning packages'
blocks as their own tables (below).

## The stated-absence catalog

The design record's coverage law ("the contract table covers every
exported operation with no unmeasured row", section 18) reads
`absences.mjs`: every exported operation the census carries NO row for
is named there with its reason — op-level for the `@rho-libs/kernels`
units, unit-level for the ndarray units (whose sources carry no
per-operation perf-class annotations) and for the areas outside the two
packages. The inventory pin in `tools/numerics.test.mjs` holds the
catalog against the packages' actual sources in both directions: every
exported kernels op is a census row or named in the catalog, every
catalog entry names ops that still exist, and every ndarray unit is
named — a new export that escapes both the table and the catalog is a
red pin, never a silent hole. A wave that lands rows for an entry
shrinks it; a wave that lands every row deletes it.

One marker keeps the surface guard honest between takes,
machine-checked and inert once the record carries the rows:

- `pendingArms` — a row whose arms have not landed: the census run
  records it as verdict "unmeasured" (an empty floors block is never a
  promise verdict), the gate's verdict mode names it, and the renderer
  prints it as a pending line, never as an empty table. No row carries
  it today — the threads arms landed and their rows are measured-ready.

## The threads-path rows' shape

`table-threads.mjs` declares the range-parallel arms' census rows
(the elementwise arm's shared axpy, the reduction arm's
`sumSharedWorker`/`sumSharedPooled`, the matmul arms
`matmulSharedF64`/`matmulSharedF32`) as measured-ready rows: the arms
are landed (the pooled drivers and their worker faces in
`@rho-libs/kernels` and `@rho-libs/ndarray`), and the census leg
(`threads-leg.mjs`) measures each family's serial / shared copy-free /
copying-pool triple at section 20's shapes (elementwise 131072 cells,
reduction 98304, matmul 2304 output cells — row 48 at the square
shapes, k = 64). One threads module per family carries all three arms
(the mode-cell shape lab/threads-arms proved), compiled under
`features: ["threads", "simd"]` and instantiated in-process against
one shared `WebAssembly.Memory` with two `node:worker_threads` (the
CLI pool's shape in miniature, `lab/threads-arms/hostview-worker.mjs`
the glue); the arms ride the same interleaved calibrated rounds in
that one process at one rep count — the ratio form every other family
rides, and the reduction family's two rows ride ONE measured config
(the family's arms serve both rows).

The exactness law at this leg's own spelling: serial and pooled print
ONE checksum (the blocked fixed order bit for bit), the copying
elementwise and matmul maps are association-free and print the same,
and the copying fold's per-worker order is that leg's own stated
checksum — named in the row (`copyingChecksum: "own"`), never compared
against the others. The per-pass refill discipline (the cmath lesson
above) rides the accumulating arms: the axpy output and the copying
fold's running total reset every pass, spelled identically on every
arm, so every checksum answers one integer at any rep count — and the
leg proves it by re-reading the checksums after the timed rounds at
the config's own rep count. The fill's authority is the JavaScript
replica of the kernel's exact association, held against the module's
checksum cell before anything is timed. The entries also record the
publication facts (the pooled driver answered its published sequence,
the serial spelling answered -1), so the reading names which path
rode.

The rows carry no promise floor: the design record (section 20) holds
the range-parallel arms to the wired thresholds and the bit-for-bit
equality law, not to floor 2's SIMD-off speedup — no SIMD-off twin
exists for a threads-build arm. The rows are measured (the census leg
records the triple), so under `rho-numerics/2` the contract verdict is
"no-promise" — the triple's readings ride the row's sizes block, the
gate's verdict mode names them no-promise, and the renderer renders the
measured triple beside the arms' names (the ratios, the threshold, the
equality answer, the engine note); a row with no readings at all still
renders as the pending line. "unmeasured" is reserved for a row whose
arms have not landed. The renderer reads the record's readings, not the
stamp — an /1-era record's "unmeasured" on these rows and the /2
take's "no-promise" render the same table. The wasmtime leg cannot
carry the tier at all: a plain wasmtime refuses a shared memory at
instantiate (docs/engine-matrix.md's threads row), so the rows'
readings are V8-row facts and the entry names that ceiling. The
threshold queries
(`sumSharedThreshold`, `matmulSharedThreshold`, `axpySharedThreshold`)
stay the constant accessors beside the arms, never timed operations;
`lab/threads-arms/` stays the threshold lab (its record
`lab/results/threads-arms.json` names the ladders behind the wired
constants).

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

A re-take that proves the cures still hold lands as a dated file beside
the canonical records (the originals are never overwritten): the
2026-12-31 take (`taxes-cure1-2026-12-31.json`,
`taxes-cure2-2026-12-31.json`, on the structured-SSA tree under
wasmtime 52.0.1, every round's calibration healthy) re-read every cured
row at parity — read-write 0.98x and read-only 1.01x on V8, 1.03x and
1.02x on wasmtime, the trait call 1.03x and 1.00x — with every
checksum byte-identical to the predecessor takes.

The census's field-path-access gap class reads the same cure: the
classifier files it mechanically on any ndarray row whose SIMD-off twin
reads above the plain-loop twin (`lab/numerics/gapfile.mjs`), so the
class's presence in a row's filing is not the tax being paid — its
measured multiple is the reference record's, and the cure commit
predates every take that produced the committed census. The six rows
the census files under the class were re-taken in one healthy window
(`numerics-census-fieldpath-six-2026-12-31.json`, the harness's
`--only` subset): five hold the parity floor outright and the sixth
(the construction copy, 1.17x against the 1.1 bar) misses on the
wrapper-chain delta — the wrapper's own shape-guard machinery, that
class's row to cure.

## The boundary record

A large array in and out by copy and by zero-copy view, over the
module's own ABI surface (`rho_abi_alloc`/`rho_abi_free`; the 24-byte
array object, the length at +12 and the data pointer at +20), plus the
view-write arm (what a producer pays to write linear memory directly).
V8 only — the boundary is a host-language shape.

## The gate and the plant

`gate.mjs` fails on: a stale contract (the verdicts are recomputed from
the readings through the same bar resolution the generator used), a
promise miss with no gap filed, a gap filing the arm deltas contradict
(the mapping re-derives through `lab/numerics/gapfile.mjs` — a
hand-edited class is stale exactly as a stale verdict is), a stored
record carrying a broken wall reading (a wall that is not a positive
finite number — the judge names the row, engine, size, arm and
reading), an unmeasured promise row, a missing record (an unrun gate
reads red, never green). The live plant:
`--plant <row>` forces the named row's scalar arm in place of its
accelerated one (compiling the accelerated arm at `features: []`);
`:reverse` forces the accelerated arm in place of the SIMD-off twin
(the twin compiles at the default build); `:regression` plants a
scalar regression — every rho arm of the row compiles at `opt: "none"`
and the parity floor reds; `:small` measures the row at its smallest
size while the labels claim the large-input parity floor. The gate
re-measures the row live and must red on the plant — a gate that
stayed green under a planted breach is a gate that reads labels, not
measurements, and it fails itself. The plant directions are tested in
`tools/numerics.test.mjs`; the proven invocations on the M-series
machine are `--plant kernels/vectorf32.axpyInto-f32` (scalar) and the
same row with `:reverse`, `ndarray/numeric.add-f64:regression` (the
whole public call at `opt: "none"` reads 3x parity against the 1.10
bar) and `ndarray/numeric.add-f32:small` (the 8-cell whole call reads
15x parity) — the small plant needs a row whose whole-call overhead
breaches the parity floor at the smallest size, the allocating
whole-call rows being its class; a buffer-reusing Into row can hold
parity at n=8 and the plant says so with the same loud self-fail
instead of a fake red. The regression plant detects on any red verdict
the planted arms produce: the same-binary acceleration collapse reds
whenever the row carries an acceleration-family floor, and the parity
floor reds on the whole-call rows.

The release gate's verdict path (`--verdict <record>`) recomputes the
promise verdicts from the record's own readings — no measurement, no
compiler build — and prints the freshness citation (a `record-stamp`
line: the record's own date and `tree` slot beside the tree the verdict
ran under), one line per promise miss, one per broken reading, and one
tally
line (`PROMISE rows=... pass=... miss=... unmeasured=... findings=...`,
the findings count carrying the broken wall readings beside the gapless
misses, each broken reading named in its own line); it exits 0 whenever
the record judged (a miss is the tally's truth; the release gate's
verify reds on it) and 1 when the record cannot be read.
`--plant <needle>` scales the named row's `features=[]` arm 1.5x in
memory first and the planted miss names itself `(planted)`; the proof
rides in `tools/release-gates.test.mjs`.

The freshness law lives at the release gate's verify
(`tools/release-gate.mjs`'s `verifyNumericalVerdict`, the laws pinned
in `tools/release-gates.test.mjs`): the citation's record tree must be
the judged tree itself or an ancestor of it, so green only ever reads
from a record the judged tree's history carries — a record taken on a
different tree reads red as stale, as does a record with no tree slot
(the committed /1 records predate it) or a verdict with no citation.
The lawful cure of a stale red is the re-take (a fresh census take
through `lab/numerics/numerics-run.mjs`, quiet-gated per
`lab/notes/wall-measurement-recipe.md`), never a stamp edit.

## The README comparison blocks

`tables.mjs` renders the owning packages' comparison blocks from the
committed record's contract — `@rho-libs/kernels`' kernel families,
storage conversions and the FFT compute row, `@rho-libs/ndarray`'s
dense-array paths and threads path (the dense-linear-algebra and
ndarray-FFT areas as stated absences until their rows land),
`@rho-libs/tensors`' read/write area and `@play-rho/std`'s math area
the same way. Every cell carries the reading beside its bar; an unmet
floor appears as measured; a row measured at several bulk sizes renders
one line per size, so no reading a census measured drops from its
table; a reading whose ratio is non-positive (a broken arm measurement)
renders as an invalid reading with its raw value, never as a bare
negative "speedup"; the other floors' cells name the engine each
reading rode; a measured threads row renders its serial / copy-free /
copying triple as its own table — the ratios beside the arms' names,
the wired threshold beside the shape, the bit-for-bit equality answer,
the no-promise marking in the verdict cell, the record's engine note
naming the V8-only ceiling — while a row with no readings at all
renders as the pending line; an area the record measures no rows for
states exactly that, and the engine-absence note renders only when the
record's floors carry no wasmtime readings. `--check` is the drift
guard (`tools/readme-tables.test.mjs` pins it); the root README gains
no performance section.
