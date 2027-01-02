/**
 * The unified numerical performance record schema (`rho-numerics/1`).
 *
 * ONE schema for every record the numerical harness takes — the census,
 * the abstraction-tax reference, the host boundary, and the consumer
 * section inside the census — replacing the divergent shapes the older
 * records carried (each of those spelled its own headers, its own floor
 * vocabulary and its own consumer definition; the retired
 * `lab/results/kernelcons*` and `lab/results/nnmig.json` are superseded
 * by the new records — see `lab/numerics/README.md`).
 *
 * Every record carries the same header (schema name, kind, date, machine,
 * load at start), the same `baselines` block naming every baseline's
 * version (the JS engine, wasmtime, the Rust toolchain and target flags,
 * the compiler build, and each baseline's exactness law), the same
 * `laws` block (timing, ratio form, exactness) and the same floor
 * vocabulary below. Ratios between arms measured in the same process and
 * the same rounds are the only claims; every absolute wall is
 * machine-readable only, never a prose guarantee.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as osMod from "node:os";

/** The schema name fresh takes carry; bump on a breaking shape change.
 * `rho-numerics/1` is the committed 2026-12-29 census's version: its
 * contract verdict vocabulary is {promise-holds, promise-miss,
 * unmeasured}, and an empty floors block always reads "unmeasured".
 * `rho-numerics/2` adds the `no-promise` verdict — a measured row whose
 * operation declares no promise floor (the section-20 range-parallel
 * rows: the wired thresholds and the bit-for-bit equality law instead of
 * floors 1 and 2) reads "no-promise" with its readings riding its sizes
 * block, and "unmeasured" is reserved for a row whose arms have not
 * landed. The gate and the guards accept both versions and judge each
 * record by its own version's rule (`contractVerdict`), so the committed
 * /1 record stays lawful while every fresh take carries /2. */
export const SCHEMA = "rho-numerics/2";

/** The schema versions the gate and the guards judge. */
export const SCHEMAS = ["rho-numerics/1", SCHEMA];

// ------------------------------------------------------------------
// The floors, as numbers. The first three are the group's promise floors
// (the two the release holds on, plus the memory-bound multiple that
// states what "accelerated" means for a bandwidth-bound operation); the
// rest are worked to and reported, not held-on. The numbers are the
// design record's (`spec/internals/numeric-surface.md`, section 18); a
// floor may be tightened by a reviewed record change; loosening one
// needs the change to say why. The per-family and per-dtype bars (the
// small-array multiples, the mixed-precision fractions, a row-declared
// conversion bar, the acceleration bars per compute-width family)
// resolve through `floorBarFor` and ride the readings.
// ------------------------------------------------------------------
export const FLOORS = {
  /** The promise of parity: a `features=[]` scalar kernel on large
   * inputs is at most 1.10x a JS TypedArray loop of the same work; a
   * high-level dense-array call is at most 1.10x of the JS loop that
   * does the whole call's work (shape gate, output allocation and call
   * boundary included). The band is the V8 harness's observed inter-round
   * noise on these walks (a few percent) widened to cover the wasmtime
   * leg's clocked-spawn residual — the same bar the ndarray record
   * judged by. */
  parity: { value: 1.1, promise: true },

  /** The promise of acceleration: an `Accelerated` compute kernel (the
   * work is arithmetic-bound: matmul, convolution) beats its SIMD-off
   * twin by at least the row's family bar — the f32-class four-lane
   * faces at 2.5x (the minimum the matmul perf gate already declares),
   * the f64 rows at 2.2x, the two-lane width the 128-bit SIMD law spells
   * plus the amortization headroom the honest widened walks measure
   * above it (`ACCELERATION_BARS` resolves the row's bar from its dtype;
   * the design record, `spec/internals/numeric-surface.md` section 18,
   * carries the derivation). The ratio keeps the record-wide
   * guarded-over-baseline form: the SIMD-off twin's time over the
   * accelerated arm's — the speedup — and is HIGHER-is-better; every
   * other floor's ratio is a time ceiling, lower-or-equal. A walk that
   * did not widen reads ~1.0 and misses. */
  acceleration: { value: 2.5, promise: true, higherIsBetter: true },

  /** The promise of acceleration for a memory-bound elementwise kernel:
   * a bandwidth-bound pass cannot show a 2.5x gain, so its floor is the
   * memory copy of the same bytes, measured in the same run. Declared
   * multiple: 1.5 — the design record's number, in time form: a copy
   * moves read+write traffic for n cells; the widest elementwise form
   * (two reads, one write — add/axpy) moves 1.5x that traffic, so a lane
   * walk running at the copy's own bandwidth lands at exactly the 1.5
   * boundary and holds only there — the promise admits a walk at the
   * copy's bandwidth with no visible overhead, and any read above it is
   * overhead or a refused lane walk, stated with its number and its
   * filed gaps. */
  memoryBound: { value: 1.5, promise: true },

  /** The compute-heavy band (reported, not held-on): a compute-heavy
   * kernel is within 1.5x of the Rust-to-wasm reference on V8 — the
   * release gate's existing law value. Judged only where a like-for-like
   * Rust reference exists; the record says so per row. */
  rustBand: { value: 1.5, promise: false },

  /** The small-array bound (reported, not held-on): the whole call at
   * the smallest measured (sweep) size is within the family's multiple
   * of the same operation's plain in-driver loop at that size, measured
   * in the same rounds. The multiples are the design record's numbers,
   * per family; `smallArrayValueFor` resolves a row's bar from its
   * family and the contract stores the resolved bar beside the reading.
   * A row whose census leg rode no sweep size carries no reading — the
   * floor is reported, not held-on, so an unmeasured smallArray row is
   * stated, never guessed. */
  smallArray: { value: 3.0, promise: false },

  /** The mixed-precision fraction (reported, not held-on): a
   * mixed-precision kernel reaches at least this fraction of the
   * same-shape `f32` kernel — the row's time at most this multiple of
   * the `f32` kernel's time at the same shape, per the design record's
   * numbers (`MIXED_FRACTIONS` resolves the row's bar from its dtype).
   * The `f32` baseline is the kernels gemm f32 kernel measured in the
   * same run over the same shape and reps (the join the contract names
   * per reading). */
  mixedFraction: { value: 0.75, promise: false },

  /** The storage-conversion fraction (reported, not held-on): a storage
   * conversion is within 2.0x of the memory copy of the larger byte
   * side — the row's time at most 2.0x the copy kernel's time moving the
   * larger side's bytes for the same cell count (the f32 copy for every
   * narrow-to-f32 and f32-to-narrow conversion), measured in the same
   * run. The design record holds the lane-arm spellings to 1.5x; the
   * census rows this wave spell the production Into forms (bar 2.0), and
   * a lane-arm row joins with its row-declared bar beside the reading. */
  storageConversion: { value: 2.0, promise: false },
};

/**
 * The small-array time multiples, per family, at the smallest harness
 * size — the design record's declared numbers
 * (`spec/internals/numeric-surface.md`, section 18: the elementwise-class
 * families 3.0x, the matmul-class families 2.0x, every census family
 * named). The drift pin (`tools/numerics.test.mjs`) holds this map to the
 * design record's declared list in both directions, so a census family
 * without its declared number reds there and a declared name or number
 * the map does not resolve reds too. A family this map does not name
 * takes the elementwise multiple.
 */
export const SMALL_ARRAY_MULTIPLES = {
  elementwise: 3.0,
  "elementwise-allocating": 3.0,
  reduction: 3.0,
  "closure-map": 3.0,
  bytes: 3.0,
  complex: 3.0,
  mask: 3.0,
  broadcast: 3.0,
  sort: 3.0,
  conversion: 3.0,
  quant: 3.0,
  matmul: 2.0,
  gemm: 2.0,
  convolution: 2.0,
  fft: 2.0,
  linalg: 2.0,
  mixed: 2.0,
  dense: 3.0,
  "dense-matmul": 2.0,
};

export function smallArrayValueFor(family) {
  return SMALL_ARRAY_MULTIPLES[family] ?? 3.0;
}

/**
 * The acceleration bars, per compute-width family — the design record's
 * declared numbers (`spec/internals/numeric-surface.md`, section 18: the
 * f64 family 2.2x, every other row the f32-class 2.5x). The family is
 * the row's dtype: the f64 rows compute on 64-bit lanes and wasm SIMD is
 * 128 bits wide — two f64 lanes per vector instruction — so the lane
 * arithmetic alone tops at 2.0x and the honest bar is that width base
 * plus the amortization headroom the honest widened walks measure above
 * it (the measured band +0.04..+0.22x); every other row computes on the
 * f32-class four-lane face (f32 itself, and the mixed rows whose compute
 * lanes are f32 over their narrow storage), the 2.5x face the matmul
 * perf gate declared. The drift pin (`tools/numerics.test.mjs`) holds
 * this map to the design record's declared list in both directions. A
 * dtype this map does not name takes the f32-class bar.
 */
export const ACCELERATION_BARS = {
  f64: 2.2,
};

export function accelerationBarFor(dtype) {
  return ACCELERATION_BARS[dtype] ?? FLOORS.acceleration.value;
}

/**
 * The mixed-precision fractions, per storage dtype — the design record's
 * numbers: int8 <= 0.50x, int16 <= 0.60x, f16/bf16 <= 0.75x, f8 <= 0.60x
 * of the same-shape `f32` kernel's time. A mixed row whose dtype this
 * map does not name carries no fraction floor.
 */
export const MIXED_FRACTIONS = {
  i8: 0.5,
  i16: 0.6,
  f16: 0.75,
  bf16: 0.75,
  f8e4m3: 0.6,
  f8e5m2: 0.6,
};

export function mixedFractionValueFor(dtype) {
  return MIXED_FRACTIONS[dtype];
}

/**
 * The bar a floor reading is judged by, resolved from the row's own
 * metadata: the small-array multiple from the row's family, the
 * mixed-precision fraction from the row's dtype, a row-declared
 * storage-conversion bar (the lane-arm spellings' 1.5x) when the row
 * names one, and the floor's own value otherwise. The contract stores
 * the resolved bar beside every reading and the gate recomputes it the
 * same way, so a bar can only change through this map — never through a
 * hand-edited record.
 */
export function floorBarFor(floor, rowMeta) {
  if (floor === "smallArray") return smallArrayValueFor(rowMeta?.family);
  if (floor === "mixedFraction") return mixedFractionValueFor(rowMeta?.dtype) ?? FLOORS.mixedFraction.value;
  if (floor === "storageConversion") return rowMeta?.conversionBar ?? FLOORS.storageConversion.value;
  if (floor === "acceleration") return accelerationBarFor(rowMeta?.dtype);
  return FLOORS[floor]?.value;
}

/** The burst bar: a calibration ratio past it names a misbiased round
 * (the sibling lanes' compile bursts); that round's verdict counts for
 * nothing while its samples still ride the min (a burst only ever
 * inflates a wall, never deflates it). */
export const CALIBRATION_BURST_FACTOR = 1.8;

/**
 * The gap catalog: the compiler gaps a missing floor can be filed
 * under, each with the measured predicate that files it. The mapping
 * from gaps to contract rows is GENERATED from the measurements by the
 * one classifier (`lab/numerics/gapfile.mjs` — the harness files every
 * miss under the gaps its own arm deltas name; a promise row that
 * misses with no gap filed against it is itself a finding, and the
 * take's exit status fails on it). The mapping is drift-checked like
 * every generated table: the guard re-derives every stored filing
 * through the same classifier. Re-classifying a gap is a change to the
 * record's generated mapping, never a remark.
 */
export const GAP_CATALOG = {
  "wrapper-chain": {
    law:
      "the library call's own overhead (the wrapper's shape checks, the boxed Result the *Into spelling answers, the moved-argument drop chain, a core call the inliner declined) is the measured cost — the row's library arm reads above its in-driver plain-loop twin of the same work on the same build",
    applies: "rows whose rho arms read above the plain-loop twin while the plain twin itself meets its baseline",
    status:
      "no compiler gap remains behind this filing (lane-gapcures, 2027-01-02): the chains are already spliced — the IR after the inline pass shows main calling cmath.macCore64 and conv.convolveCore directly (the shape checks and the boxed Result splice with them), and the fft row's arms carry no library call at all (the kernels arm IS the program, the row's own note). The filings ride the classifier's documented cross-engine plain fallback (the wasmtime leg's kernels wall against the V8 leg's plain wall — the fallback names itself in the gap's engine); the same-process V8 arms read far BELOW their plain twins (fft 65536 1.49ms vs 1.52ms — no wrapper overhead). The macIntoC64 filing left the class on lane-macintocure (2027-01-02): the row's memoryBound miss was the JOIN, not the walk — the read-modify-write op moves twice the bytes the same-size copy reference moves (its kernel walk measured at ~100 GB/s across four spellings, the A/B in lab/results/macinto-ab.json), and the row now declares copyAt: 2, the same-bytes widened reference, holding at 0.78x on wasmtime. The remaining filings (convolution, fft) are wasmtime arms whose residual is Cranelift's codegen for the hand-SIMD faces (the deinterleave shuffle seams), which no substrate lowering cures; the honest statement is an engine-face note beside the rows, not a cure.",
  },
  "field-path-access": {
    law:
      "an element access whose receiver is a struct field path inside a hot loop costs the measured multiple of the same access through a local binding of the array (the reference record measures the multiple) — the row's spelling (or the library internals it calls) indexes through field paths",
    applies: "high-level dense-array rows and consumer rows whose walks index through a field path",
  },
  "mono-trait-call": {
    law:
      "a per-element call through a monomized trait method with array arguments costs the measured multiple of direct access even with the arrays bound to locals (the reference record measures the multiple) — the row's spelling routes its element traffic through such calls",
    applies: "closure map/zipMap rows and generic-spine rows whose per-element work rides trait-method calls",
  },
  "param-bound-checks": {
    law:
      "a loop whose bound is a parameter keeps its per-element bounds checks where the elision law recognizes only a length-shaped bound — the row's walk is parameter-bounded",
    applies: "rows whose rho arms miss with the plain loop also missing and the walk bound a parameter names",
    status:
      "partly cured on lane-gapcures (the seed-slot chain and the +1 twin counters; lab/results/seedprelude-2027-01-02.json, the runner lab/seedprelude-ab.mjs): loops whose counters seed from one loop-invariant row now gain the one-time chain — the census sort row's own plain twin reads 1.25x its checked state on V8 (1.14x wasmtime), the twin-counter copy window 2.31x/2.55x. The class holds no promise-miss filing today (lane-floorrows, 2027-01-02): the sort row's parity miss re-derives away under the parity baseline's re-spelled JS arm — the hand-written merge sort the baseline's law names (the host's native sort measured the library's adaptive O(n) best case on the constant fill, not the work) — and the row holds at 0.6028x. The row's dominant window — the compound merge loop's `while i < mid && j < hi`, a condition-region join with a conditionally stepped counter — is still a shape the chain does not price (its checks stay; the seedprelude A/B's sortplain face reads the bounds delta the cure does take beside the window it does not). The next slice is a compound-CONDITION route with its own first-trap decision tree over two bounds and three counters — a compiler slice, named and unattempted; no promise row currently rides it.",
  },
  "vectorizer-refusal": {
    law:
      "the loop vectorizer refuses every shape through a handle (bound is not a length, body shape, unsupported call) — an Accelerated row whose SIMD arm reads at its scalar twin shows the walk did not widen",
    applies: "Accelerated rows whose simd/scalar reading sits at parity",
    status:
      "the classifier's predicate reads the walk's own widening evidence (the reviewed change, lane-floorrows 2027-01-02): the memoryBound refusal fires when the SPEEDUP (scalar over kernels) sits under 1.2 — the same parity signature the acceleration predicate reads — never on a time-form ratio, which admitted every widening above 0.83x and filed a 3.47x-widened walk as a refusal (the lane-gapcures diagnosis, lab/results/gapcures-2027-01-02.json). A widened walk is not a refusal; a memoryBound miss on a widened walk files wrapper-chain (the class whose law and engine-face residual the wrapper-chain entry states).",
  },
  "widened-below-bar": {
    law:
      "the walk widened and the row's parity holds, yet the speedup reads below the acceleration bar — the measured speedup is the honest one and the bar's remainder is named by the arm deltas, not by a compiler refusal: either the f64 surface's two lanes are the width the hand SIMD face spells (the FFT's butterfly pair widening ~1.8x against a 2.5x bar), or the SIMD-off twin's own door/spelling cure moved its parity inside the bar and shrank the very ratio the floor reads (the twin's before/after readings name that delta; the accelerated arm still reads at or below its plain-loop twin)",
    applies:
      "acceleration misses with no refusal (the SIMD arm reads at or below its plain twin, the speedup between 1.2x and the bar) whose same-size V8 parity reading holds",
    status:
      "the FFT's f64 faces are CURED (lane-fftf64cure, 2027-01-02): the butterfly stage walk split by stage footprint — small stages hoist the twiddle pair above the block walk (the four table reads, the splat/withLane packing and the index math left the innermost loop), large stages keep the sequential block order with a block pair sharing one twiddle pair and two j pairs per step, the twiddle table reads ride the unchecked doors under the caller's own proof, the checksum walks two accumulators and the LCG fill two state chains — the faces read 3.06x (4096) and 2.35x (65536) on V8 against the 2.2x f64 bar, the wasmtime faces 4.39x and 2.79x, the goldens bit-identical (lab/results/fftf64-ab.json). magnitudeC128's V8 face reads 2.4376x and magnitudeC64's wasmtime face 2.4948x against twins whose own spelling cures moved parity inside the bar (the twin's before/after readings name the delta — the accelerated arms read at 0.41x-0.45x their plain twins). convolveF64's V8 face reads 2.0419x with its accelerated arm at 5.7x BELOW its plain twin (1.21ms vs 6.93ms — the walk widened; the bar's remainder is the same two-lane width).",
  },
  "host-boundary-copy": {
    law:
      "arrays cross the host boundary by copy today; a consumer that feeds a kernel from host-owned TypedArray bytes pays the crossing the view path would not",
    applies: "the boundary record's copy-vs-view rows and any row measured across the boundary",
  },
};

/** The tree the take rode: the working tree's commit, stamped in the
 * record header's `tree` slot. The release gate's freshness law reads
 * it — the verdict cites the stamp and the gate's verify holds the tree
 * against the judged HEAD's history, so a record taken on a tree
 * outside it reads red as stale. A tree without git states that instead
 * of guessing a hash; an unstamped record (the committed /1 records
 * predate the slot) cannot prove freshness and reads stale at the gate. */
export function treeCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown (git unavailable)";
  }
}

/** The record header every record carries. `kind` names the record
 * ("census", "reference", "boundary"); `supersedes` names the older
 * records whose questions this record now answers; `tree` names the
 * commit the take rode (the freshness law's slot). */
export function makeRecord(kind, { supersedes = [], method, methodNote } = {}) {
  return {
    schema: SCHEMA,
    record: kind,
    supersedes: [...supersedes],
    date: new Date().toISOString().slice(0, 10),
    tree: treeCommit(),
    machine: machineBlock(),
    loadAverageAtStart: loadavgString(),
    method,
    ...(methodNote !== undefined ? { methodNote } : {}),
    laws: LAWS,
    floors: FLOORS,
    gapCatalog: GAP_CATALOG,
    baselines: null, // filled by stampBaselines
  };
}

export function machineBlock() {
  return {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  };
}

export function loadavgString() {
  return osMod
    .loadavg()
    .map((v) => v.toFixed(2))
    .join(" ");
}

/** The laws block: the same three laws on every record. */
export const LAWS = {
  timing:
    "calibrated interleaved min-of-rounds: warm-ups, then healthy rounds with the order rotated per round and one calibration reading between rounds; a round whose calibration ratio passes the 1.8 burst bar is named poisoned in the record while its samples still ride the min (a burst only ever inflates a side's wall). The wasmtime leg runs the same round structure over clocked in-module runs (the module reads the WASI preview1 monotonic clock around its rep loop and prints ms= ahead of the checksum), one spawned process per round",
  ratioForm:
    "a floor is judged by the ratio of the arms measured in the same process and the same rounds (V8) or the same clocked-spawn protocol (wasmtime), never by an absolute wall: a uniformly slowed machine moves both sides alike. Only within-record ratios are claims; every absolute wall is provisional under its load and the record carries the load average and the per-round calibration ratios beside the numbers",
  exactness:
    "every arm prints one checksum line: the 64-bit wrapping sum of the raw element bit patterns of the LAST pass's output (arrays sum every cell in the flat order; a scalar output contributes its own pattern; multi-output kernels sum their outputs in a fixed order). The line must be byte-identical across every arm of a config and across both builds — a divergence is a bug, not a rounding story — and the JS arm's integer must equal the rho line's exactly. Live objects must read 0 after every V8 run. The cross-engine comparison reads like with like: a pass whose state evolves cumulatively (an accumulate or an in-place decay) makes the last pass's output a function of the rep count, so such rows carry repsLocked and their legs run the SAME rep count on both engines — a rep-count mismatch between the legs is a protocol artifact, never an engine divergence",
};

/**
 * The baselines block: every baseline's version named, so two runs
 * compare like with like. `compiler` names the compiler build; `jsEngine`
 * the JS engine and flags (the harness runs no V8 flags — default);
 * `wasmtime` the external wasmtime (null when absent, and the record
 * says its legs were skipped); `rust` the toolchain, targets and cargo
 * flags (null when absent — the reference arms are skipped and the
 * record says so, never faked).
 */
export function stampBaselines(record, { compilerVersion, wasmtime, rust }) {
  record.baselines = {
    compiler: compilerVersion,
    jsEngine: {
      name: "V8 (Node)",
      version: process.version,
      flags: "default (no V8 flags; tier-up on; one instance per arm held across every timed call)",
    },
    wasmtime,
    rust,
    sizes: "per row: the bulk set on both engines (elementwise 4096 and the 2050 tail; matmul 64^3 and 128^3; convolution 64^2 and 128^2; the FFT 4096 and 65536), the small/medium sweep (8, 16, 64, 128, 1000) and the 4095 tail on the V8 leg for the family representatives; the sub-4096 wasmtime rows are skipped as spawn-dominated and say so; the threads-path rows ride their section 20 shapes on the V8 leg alone (a plain wasmtime refuses a shared memory at instantiate — the engine matrix's threads row)",
    exactness: LAWS.exactness,
  };
  return record;
}

/** A stable row id: `module.op-dtype`. */
export function rowId(row) {
  return `${row.module}.${row.op}-${row.dtype}`;
}

/** Ratio helper: fixed to 4 decimals, the records' reading precision. */
export function ratioOf(a, b) {
  return Number((a / b).toFixed(4));
}

/**
 * The copy reference key a memory-bound row's floor joins: the row's own
 * size key, widened by the row's declared `copyAt` multiple when it
 * declares one (the RGB plane pair's `copyAt: 3` joins `n=<3 * n>` — the
 * same bytes the row moves), the same-size key otherwise. Rows recorded
 * before the declaration carry no `copyAt` and keep the same-size join
 * their take rode. One helper for the take's contract derivation, the
 * gate's re-derivation and the merge templates, so every reader joins
 * the reference the take measured.
 */
export function copyRefKeyFor(row, sizeKey) {
  const wide = row.copyAt;
  if (wide === undefined || wide <= 1 || !/^n=\d+$/.test(sizeKey)) {
    return `${row.module}@${row.dtype}@${sizeKey}`;
  }
  return `${row.module}@${row.dtype}@n=${wide * Number(sizeKey.slice(2))}`;
}

/**
 * The contract verdict for one row, from the row's own facts — the ONE
 * rule the generator, the gate's drift check and the guard pins read:
 *
 * - a row with judged floor entries reads "promise-holds" when every
 *   promise entry holds, "promise-miss" otherwise;
 * - a row with an empty floors block is never a promise verdict nobody
 *   earned. Under `rho-numerics/2` the split is measuredness: a row the
 *   leg measured (a non-empty sizes block) whose operation declares no
 *   promise floor reads "no-promise" — measured, holding no ratio
 *   promise, its readings riding its sizes block (the section-20
 *   range-parallel rows); everything else reads "unmeasured", the
 *   reserved verdict for a row whose arms have not landed (`pendingArms`)
 *   or whose declared floors produced no reading. Under `rho-numerics/1`
 *   every empty floors block reads "unmeasured" — the committed 2026-12-29
 *   census's rule, which its own stored table rode.
 *
 * `row.floors` is the operation table's floor declaration, `row.measured`
 * whether the leg recorded any size for the row, and `floors` the judged
 * floor entries keyed `floor:engine:sizeKey`. `schemaVersion` names the
 * record's own schema version; the default is the current take's.
 */
export function contractVerdict(row, floors, schemaVersion = SCHEMA) {
  const judged = Object.values(floors);
  if (judged.length === 0) {
    if (schemaVersion === "rho-numerics/1") return "unmeasured";
    const declares = row.floors ?? [];
    const measured = row.measured ?? false;
    return measured && !declares.some((f) => FLOORS[f]?.promise) ? "no-promise" : "unmeasured";
  }
  return judged.every((f) => !f.promise || f.verdict === "holds") ? "promise-holds" : "promise-miss";
}

/**
 * The contract table: GENERATED from the measured rows. Each row lands
 * with its floors' readings and verdicts; every miss on a promise floor
 * must carry at least one filed gap, or the contract itself records the
 * finding (`unfiledMisses`) and the gate fails on it.
 */
export function buildContract(rows) {
  const table = {};
  const unfiledMisses = [];
  const gapToRows = {};
  const holdsOf = (floor, ratio, rowMeta) => {
    const law = FLOORS[floor];
    const bar = floorBarFor(floor, rowMeta);
    return law.higherIsBetter ? ratio >= bar : ratio <= bar;
  };
  const missesOf = (floor, ratio, rowMeta) => !holdsOf(floor, ratio, rowMeta);
  for (const [id, row] of Object.entries(rows)) {
    const floors = {};
    for (const f of row.floorsMeasured ?? []) {
      const bar = floorBarFor(f.floor, row);
      floors[`${f.floor}:${f.engine}:${f.sizeKey}`] = {
        value: bar,
        promise: FLOORS[f.floor].promise,
        floor: f.floor,
        engine: f.engine,
        sizeKey: f.sizeKey,
        ratio: f.ratio,
        verdict: holdsOf(f.floor, f.ratio, row) ? "holds" : "miss",
        ...(f.higherIsBetter ? { higherIsBetter: true } : {}),
        ...(f.copyBaseline ? { copyBaseline: true } : {}),
        ...(f.joinBase !== undefined ? { joinBase: f.joinBase } : {}),
        ...(f.gaps !== undefined && f.gaps.length ? { gaps: f.gaps } : {}),
      };
      if (missesOf(f.floor, f.ratio, row)) {
        const gaps = f.gaps ?? [];
        if (FLOORS[f.floor].promise && gaps.length === 0) {
          unfiledMisses.push({ row: id, floor: f.floor, engine: f.engine, sizeKey: f.sizeKey, ratio: f.ratio });
        }
        for (const g of gaps) {
          (gapToRows[g] ??= []).push(`${id}:${f.floor}:${f.engine}:${f.sizeKey}`);
        }
      }
    }
    table[id] = {
      family: row.family,
      module: row.module,
      op: row.op,
      dtype: row.dtype,
      class: row.class,
      // An empty floors block is never a pass: a measured row carrying no
      // promise floor reads "no-promise" (the section-20 threads rows), a
      // row with no readings reads "unmeasured" — "promise-holds" on no
      // readings would be a verdict nobody earned. The one rule lives in
      // `contractVerdict`, where the gate's drift check reads it too.
      verdict: contractVerdict(row, floors),
      floors,
      ...(row.note !== undefined ? { note: row.note } : {}),
    };
  }
  return { table, unfiledMisses, gapToRows };
}

/** The record's content hash: drift checks pin against it. */
export function recordHash(record) {
  const h = createHash("sha256");
  h.update(JSON.stringify({ rows: record.rows, contract: record.contract }));
  return h.digest("hex").slice(0, 16);
}
