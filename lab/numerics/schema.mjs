/**
 * The unified numerical performance record schema (`rho-numerics/1`).
 *
 * ONE schema for every record the numerical harness takes — the census,
 * the abstraction-tax reference, the host boundary, and the consumer
 * section inside the census — replacing the divergent shapes the older
 * records carried (each of those spelled its own headers, its own floor
 * vocabulary and its own consumer definition; `lab/results/kernelcons*`
 * and `lab/results/nnmig.json` stay as history, and the new records
 * supersede them — see `lab/numerics/README.md`).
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
import * as osMod from "node:os";

/** The schema name the records carry; bump on a breaking shape change. */
export const SCHEMA = "rho-numerics/1";

// ------------------------------------------------------------------
// The floors, as numbers. The first three are the group's promise floors
// (the two the release holds on, plus the memory-bound multiple that
// states what "accelerated" means for a bandwidth-bound operation); the
// last two are worked to and reported, not held-on. A floor may be
// tightened by a reviewed record change; loosening one needs the change
// to say why.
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
   * twin by at least 2.5x — the minimum the matmul perf gate already
   * declares. The ratio keeps the record-wide guarded-over-baseline
   * form: the SIMD-off twin's time over the accelerated arm's — the
   * speedup — and is HIGHER-is-better; every other floor's ratio is a
   * time ceiling, lower-or-equal. A walk that did not widen reads ~1.0
   * and misses. */
  acceleration: { value: 2.5, promise: true, higherIsBetter: true },

  /** The promise of acceleration for a memory-bound elementwise kernel:
   * a bandwidth-bound pass cannot show a 2.5x gain, so its floor is a
   * multiple of the time of the memory copy of the same bytes, measured
   * in the same rounds. Declared multiple: 2.0. The byte-traffic
   * rationale: a copy moves read+write traffic for n cells; the widest
   * elementwise form (two reads, one write — add/axpy) moves 1.5x that
   * traffic, a reduction (reads only) moves less, so a lane walk at the
   * copy's bandwidth lands at or under ~1.5x the copy's time; 2.0 gives
   * the walk its margin without loosening into noise. */
  memoryBound: { value: 2.0, promise: true },

  /** The compute-heavy band (reported, not held-on): a compute-heavy
   * kernel is within 1.5x of the Rust-to-wasm reference on V8 — the
   * release gate's existing law value. Judged only where a like-for-like
   * Rust reference exists; the record says so per row. */
  rustBand: { value: 1.5, promise: false },

  /** The small-array bound (reported, not held-on): the whole call at
   * the smallest measured size is within this multiple of the same
   * operation's plain in-driver loop at that size, measured in the same
   * rounds. Declared multiple: 15.0 — the measured per-call premium of a
   * public kernels/ndarray call (~80-100 ns: shape checks, boxed Result,
   * the output allocation where the form allocates) against an 8-cell
   * plain walk (~8-15 ns) reads 6-13x on the reference machine class;
   * 15.0 bounds the observed band and stays a ratio, so a uniformly
   * slower machine moves both sides alike. */
  smallArray: { value: 15.0, promise: false },
};

/** The burst bar: a calibration ratio past it names a misbiased round
 * (the sibling lanes' compile bursts); that round's verdict counts for
 * nothing while its samples still ride the min (a burst only ever
 * inflates a wall, never deflates it). */
export const CALIBRATION_BURST_FACTOR = 1.8;

/**
 * The gap catalog: the compiler gaps a missing floor can be filed
 * under, each with the measured predicate that files it. The mapping
 * from gaps to contract rows is GENERATED from the measurements (the
 * harness files every miss under the gaps its own arm deltas name, and a
 * promise row that misses with no gap filed against it is itself a
 * finding — the gate fails on it). Re-classifying a gap is a change to
 * the record's generated mapping, never a remark.
 */
export const GAP_CATALOG = {
  "wrapper-chain": {
    law:
      "the library call's own overhead (the wrapper's shape checks, the boxed Result the *Into spelling answers, the moved-argument drop chain, a core call the inliner declined) is the measured cost — the row's library arm reads above its in-driver plain-loop twin of the same work on the same build",
    applies: "rows whose rho arms read above the plain-loop twin while the plain twin itself meets its baseline",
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
  },
  "vectorizer-refusal": {
    law:
      "the loop vectorizer refuses every shape through a handle (bound is not a length, body shape, unsupported call) — an Accelerated row whose SIMD arm reads at its scalar twin shows the walk did not widen",
    applies: "Accelerated rows whose simd/scalar reading sits at parity",
  },
  "host-boundary-copy": {
    law:
      "arrays cross the host boundary by copy today; a consumer that feeds a kernel from host-owned TypedArray bytes pays the crossing the view path would not",
    applies: "the boundary record's copy-vs-view rows and any row measured across the boundary",
  },
};

/** The record header every record carries. `kind` names the record
 * ("census", "reference", "boundary"); `supersedes` names the older
 * records whose questions this record now answers. */
export function makeRecord(kind, { supersedes = [], method, methodNote } = {}) {
  return {
    schema: SCHEMA,
    record: kind,
    supersedes: [...supersedes],
    date: new Date().toISOString().slice(0, 10),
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
    sizes: "per row: the bulk set on both engines (elementwise 4096 and the 2050 tail; matmul 64^3 and 128^3; convolution 64^2 and 128^2; the FFT 4096 and 65536), the small/medium sweep (8, 16, 64, 128, 1000) and the 4095 tail on the V8 leg for the family representatives; the sub-4096 wasmtime rows are skipped as spawn-dominated and say so",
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
 * The contract table: GENERATED from the measured rows. Each row lands
 * with its floors' readings and verdicts; every miss on a promise floor
 * must carry at least one filed gap, or the contract itself records the
 * finding (`unfiledMisses`) and the gate fails on it.
 */
export function buildContract(rows) {
  const table = {};
  const unfiledMisses = [];
  const gapToRows = {};
  const holdsOf = (floor, ratio) => {
    const law = FLOORS[floor];
    return law.higherIsBetter ? ratio >= law.value : ratio <= law.value;
  };
  const missesOf = (floor, ratio) => !holdsOf(floor, ratio);
  for (const [id, row] of Object.entries(rows)) {
    const floors = {};
    for (const f of row.floorsMeasured ?? []) {
      floors[`${f.floor}:${f.engine}:${f.sizeKey}`] = {
        value: FLOORS[f.floor].value,
        promise: FLOORS[f.floor].promise,
        floor: f.floor,
        engine: f.engine,
        sizeKey: f.sizeKey,
        ratio: f.ratio,
        verdict: holdsOf(f.floor, f.ratio) ? "holds" : "miss",
        ...(f.higherIsBetter ? { higherIsBetter: true } : {}),
        ...(f.copyBaseline ? { copyBaseline: true } : {}),
        ...(f.gaps !== undefined && f.gaps.length ? { gaps: f.gaps } : {}),
      };
      if (missesOf(f.floor, f.ratio)) {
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
      verdict: Object.values(floors).every((f) => !f.promise || f.verdict === "holds")
        ? "promise-holds"
        : "promise-miss",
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
