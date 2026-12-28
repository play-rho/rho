/**
 * The contract table generator: the per-operation contract, the
 * promise marking by the group's rule, and the gap-to-row mapping,
 * all generated FROM a census record (never hand-written).
 *
 * The group's rule (spec/internals/numeric-surface.md section 18):
 * - Floor 1 (promise): a features=[] scalar kernel at most 1.10x the
 *   JS TypedArray loop of the same work on large inputs, a
 *   high-level dense-array call judged with its wrappers — every
 *   census row carries this promise.
 * - Floor 2 (promise): an Accelerated kernel at least 2.5x over its
 *   SIMD-off twin; a memory-bound elementwise kernel instead within
 *   1.5x of the memory copy of the same bytes (compared per byte:
 *   the row moves 3n cells of traffic, the copy 2n, so the row's
 *   per-byte cost is at most 1.5x the copy's per-byte cost at the
 *   same size).
 * - Floor 3: compute-heavy rows (GEMM, convolution, FFT,
 *   factorizations, the mixed-precision GEMM) are judged against the
 *   Rust-wasm reference — a LATER wave; those rows are marked
 *   `reference pending` and this record says so per row.
 * - Floor 4: the small-array bound — the whole call at the smallest
 *   size within the family multiple of the plain in-driver loop at
 *   that size (elementwise 3.0, reduction 3.0, matmul 2.0,
 *   convolution 2.0, sort 3.0, storage conversion 3.0, fft 2.0; the
 *   plain reference here is the probes' local-binding loop, a mac
 *   loop, so the bar reads conservative where the plain loop is
 *   lighter).
 * - Floor 5: the mixed-precision fraction — f16/bf16 at most 0.75x of
 *   the same-shape f32 kernel (the int8/int16/f8 GEMM rows have no
 *   kernel this wave and are stated as such).
 * - Floor 6: the storage conversions within 2.0x of the memory copy
 *   per byte (the lane arms within 1.5x).
 *
 * The gap rule: every compiler gap lands under the rows it affects,
 * generated from the probes' measured taxes; a promise row that
 * misses and has no gap filed against it is itself a finding, and
 * the generator emits it.
 */

import { COMPUTE_HEAVY } from "./registry.mjs";

export const PARITY_BAR = 1.1;
export const GAIN_BAR = 2.5;
export const COPY_BAR = 1.5;
export const COPY_BAR_STORE = { off: 2.0, on: 1.5 };
export const SMALL_ARRAY_MULTIPLE = {
  elementwise: 3.0,
  reduction: 3.0,
  mask: 3.0,
  broadcast: 3.0,
  bytes: 3.0,
  smallint: 3.0,
  conversion: 3.0,
  complex: 3.0,
  matmul: 2.0,
  convolution: 2.0,
  fft: 2.0,
  sort: 3.0,
  linalg: 2.0,
  quant: 3.0,
  structural: 3.0,
};
export const MIXED_FRACTION = 0.75;

// The family whose copy row is the memory-copy baseline, and the row id.
const COPY_REF = { family: "kernels-vector-f64", op: "copy" };
const COPY_REF_BYTES = { family: "kernels-bytes", op: "copy" };

/** The probes' tax table: per probe row, per cell cost at each size,
 * from the census record's probe section (features=[] scalar). */
function probeTable(record) {
  const table = {};
  const probes = record.probes;
  if (!probes) return table;
  for (const cfg of probes.configs) {
    const mins = probes.mins[cfg.cfgId];
    if (!mins || !Number.isFinite(mins.off)) continue;
    const perCell = mins.off / cfg.reps / cfg.n;
    table[cfg.opId] ??= {};
    table[cfg.opId][cfg.n] = perCell;
  }
  return table;
}

/** The per-byte copy reference at a size (the f64 copy row's on-arm;
 * the JS twin's copy rides beside it). */
function copyRefPerByte(record, engine, n) {
  const fam = record.families[COPY_REF.family];
  if (!fam) return null;
  const cfgId = `${COPY_REF.family}.${COPY_REF.op}@n${n}`;
  const mins = fam.mins?.[cfgId];
  if (!mins) return null;
  const ms = engine === "wasmtime" ? fam.wasmtime?.mins?.[cfgId]?.on : mins.on;
  if (!Number.isFinite(ms)) return null;
  return ms / (2 * n * 8); // one copy pass moves 2n cells of traffic
}

function byteCopyRefPerByte(record, engine, n) {
  const fam = record.families[COPY_REF_BYTES.family];
  if (!fam) return null;
  const cfgId = `${COPY_REF_BYTES.family}.${COPY_REF_BYTES.op}@n${n}`;
  const mins = fam.wasmtime && engine === "wasmtime" ? fam.wasmtime.mins[cfgId] : fam.mins?.[cfgId];
  if (!mins) return null;
  const ms = engine === "wasmtime" ? mins.on : mins.on;
  if (!Number.isFinite(ms)) return null;
  return ms / (2 * n); // one byte-copy pass moves 2n bytes
}

/** The gap tag for a parity miss: the tax whose measured per-cell cost
 * best explains the row's per-cell excess over the local-binding
 * loop, within the match band; "codegen" when the row already sits at
 * the plain-loop floor; "unattributed" when no tax fits. */
function attributeRow(record, probes, family, op, size, offPerCell) {
  const at = (name) => {
    const sizes = Object.keys(probes[name] ?? {}).map(Number).sort((a, b) => a - b);
    if (sizes.length === 0) return null;
    let best = sizes[0];
    for (const s of sizes) if (Math.abs(s - size) < Math.abs(best - size)) best = s;
    return probes[name][best];
  };
  const localMac = at("local-mac-len");
  if (localMac !== null && offPerCell <= localMac * 1.35) {
    return { tag: "codegen", evidence: { rowPerCell: offPerCell, localMacPerCell: localMac }, note: "the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax" };
  }
  const taxes = [
    ["field-path access", "field-mac", "the row's hot walk reads or writes through a struct field path (st.data[i] shape)"],
    ["per-call trait dispatch", "trait-mac", "the row's hot walk pays a per-element call through a monomorphized trait method with the array as an argument (T.load(buf, i) shape)"],
    ["bounds checks (parameter-bound loop)", "local-mac-param", "the row's loop bound is a parameter, not a length, so the per-element bounds checks stay"],
    ["integer division walk", "div-i32", "the row's hot walk pays the checked integer division"],
  ];
  const found = [];
  for (const [tag, probe, note] of taxes) {
    const perCell = at(probe);
    if (perCell === null) continue;
    const localMac2 = at("local-mac-len") ?? perCell;
    // The tax's cost is the probe's excess over the local loop's.
    const taxExcess = perCell - localMac2;
    const rowExcess = offPerCell - localMac2;
    if (taxExcess > 0 && rowExcess >= taxExcess * 0.5 && rowExcess <= taxExcess * 2.0 + localMac2 * 0.35) {
      found.push({ tag, probe, rowPerCell: offPerCell, probePerCell: perCell, localPerCell: localMac2, taxExcess, rowExcess, note });
    }
  }
  if (found.length === 0) {
    return { tag: "unattributed", evidence: { rowPerCell: offPerCell, localMacPerCell: localMac }, note: "no measured tax's excess matches the row's; this finding needs its own probe" };
  }
  found.sort((a, b) => b.taxExcess - a.taxExcess);
  return { tag: found[0].tag, evidence: found[0], note: found[0].note, also: found.slice(1).map((f) => f.tag) };
}

/** THE GENERATOR: record -> { contract, markdown }. */
export function generate(record) {
  const probes = probeTable(record);
  const rows = [];
  const findings = [];

  // The copy reference rows first (per byte, V8 and wasmtime).
  const copyV8 = {};
  const copyWT = {};
  {
    const fam = record.families[COPY_REF.family];
    if (fam) {
      for (const cfg of fam.configs) {
        const mins = fam.mins[cfg.cfgId];
        if (mins && Number.isFinite(mins.on)) copyV8[cfg.n] = mins.on / (2 * cfg.n * 8);
        const wt = fam.wasmtime?.mins?.[cfg.cfgId];
        if (wt && Number.isFinite(wt.on)) copyWT[cfg.n] = wt.on / (2 * cfg.n * 8);
      }
    }
  }

  for (const [familyId, fam] of Object.entries(record.families)) {
    if (fam.probeFamily) continue;
    const familyRowIds = new Set();
    for (const cfg of fam.configs) familyRowIds.add(cfg.opId);
    for (const opId of familyRowIds) {
      const cfgs = fam.configs.filter((c) => c.opId === opId);
      const sizes = cfgs.map((c) => c.n);
      const bulk = Math.max(...sizes);
      const bulkCfg = cfgs.find((c) => c.n === bulk);
      const bulkId = bulkCfg.cfgId;
      const mins = fam.mins[bulkId] ?? {};
      const wt = fam.wasmtime?.mins?.[bulkId];
      const small = fam.mins[cfgs.find((c) => c.n === Math.min(...sizes))?.cfgId ?? ""] ?? {};

      // The registry's declared class rides the record only through
      // the census's families block is not carried per op; the
      // contract reads the registry live (the drift guard pins the
      // record against the same registry the drivers came from).
      const decl = declaredFor(familyId, opId);
      const isComputeHeavy = COMPUTE_HEAVY.has(decl.opClass);

      const offMs = mins.off;
      const onMs = mins.on;
      const jsMs = mins.js;
      const parity = Number.isFinite(offMs) && Number.isFinite(jsMs) ? offMs / jsMs : null;
      const gainV8 = Number.isFinite(offMs) && Number.isFinite(onMs) ? offMs / onMs : null;
      const gainWT = wt && Number.isFinite(wt.off) && Number.isFinite(wt.on) ? wt.off / wt.on : null;

      // Floor 1: parity (promise).
      let parityVerdict = "unmeasured";
      let gap = null;
      if (parity !== null) {
        if (parity <= PARITY_BAR) parityVerdict = "pass";
        else {
          parityVerdict = record.plant && mins.planted ? "miss (planted)" : "miss";
          const offPerCell = offMs / bulkCfg.reps / bulk;
          gap = attributeRow(record, probes, familyId, opId, bulk, offPerCell);
        }
      }

      // Floor 2: acceleration (promise) — gain, or the copy floor for
      // the memory-bound elementwise band.
      let gainVerdict = "n/a (not declared Accelerated)";
      if (decl.accelerated) {
        if (gainV8 !== null && gainV8 >= GAIN_BAR) gainVerdict = "pass (gain)";
        else if (decl.memoryBound) {
          // The copy reference at the row's size, else the nearest
          // measured copy size (per-byte costs compare across nearby
          // sizes; the row names its reference size).
          const copySizes = Object.keys(copyV8).map(Number).sort((a, b) => a - b);
          let refSize = copySizes[0];
          for (const s of copySizes) if (Math.abs(s - bulk) < Math.abs(refSize - bulk)) refSize = s;
          const ref = copySizes.length > 0 ? copyV8[refSize] : undefined;
          if (ref !== undefined && onMs !== undefined) {
            const rowPerByte = onMs / (3 * bulk * 8); // 2 reads + 1 write
            const ratio = rowPerByte / ref;
            const at = refSize === bulk ? "" : ` at the copy's nearest measured size n=${refSize}`;
            gainVerdict = ratio <= COPY_BAR ? `pass (copy floor, ${ratio.toFixed(2)}x per byte${at})` : `miss (copy floor, ${ratio.toFixed(2)}x per byte${at})`;
          } else {
            gainVerdict = "unmeasured (no copy reference at this size)";
          }
        } else {
          gainVerdict = gainV8 === null ? "unmeasured" : `miss (gain ${gainV8.toFixed(2)}x)`;
        }
        // The wasmtime reading beside the V8 verdict.
        if (gainWT !== null) {
          gainVerdict += `; wasmtime ${gainWT.toFixed(2)}x`;
        }
      }

      // Floor 4: the small-array bound (no promise).
      let smallVerdict = "n/a";
      {
        const smallSize = Math.min(...sizes);
        const smallCfg = cfgs.find((c) => c.n === smallSize);
        const smallMins = fam.mins[smallCfg.cfgId];
        const probeKey = bestProbeSize(probes, "local-mac-len", smallSize);
        const probePerPass = probeKey !== null ? probes["local-mac-len"][probeKey] : null;
        if (smallMins && Number.isFinite(smallMins.off) && probePerPass !== null) {
          const multiple = SMALL_ARRAY_MULTIPLE[decl.opClass] ?? 3.0;
          const callPerPass = smallMins.off / smallCfg.reps;
          const ratio = callPerPass / probePerPass;
          smallVerdict = ratio <= multiple ? `pass (${ratio.toFixed(2)}x <= ${multiple}x)` : `miss (${ratio.toFixed(2)}x > ${multiple}x)`;
        } else {
          smallVerdict = "unmeasured (no plain-loop reference at the smallest size)";
        }
      }

      // Floor 3: the Rust-wasm band (compute-heavy rows). A record that
      // carries the prebuilt lab/rust phase's readings judges the row's
      // whole call against its reference arm at the 1.5x bar (the
      // release gate's existing law value); without them the row stays
      // reference pending — the band is never claimed where the record
      // has no measured reference.
      let referenceNote = "judged against JS TypedArray and the plain-loop twin only (no like-for-like Rust reference for this path — the record says so)";
      let referenceValue = null;
      let referenceVerdict = null;
      let rustMs;
      if (isComputeHeavy) {
        const rustReading = fam.rust?.mins?.[bulkId];
        if (rustReading && Number.isFinite(rustReading.ms) && Number.isFinite(offMs) && offMs > 0) {
          rustMs = rustReading.ms;
          referenceValue = offMs / rustReading.ms;
          referenceVerdict = referenceValue <= 1.5 ? "pass" : "miss";
          referenceNote = `${referenceValue.toFixed(3)}x ${referenceVerdict} against the 1.5x bar (the SIMD-off arm over the prebuilt lab/rust reference)`;
        } else {
          referenceNote = "reference pending — the Rust-wasm band (floor 3) is a later wave; this row carries no Rust reference this record";
        }
      }

      // Floor 6: the storage conversions (no promise).
      let conversionVerdict = "n/a";
      if (decl.opClass === "conversion") {
        const ref = byteCopyRefPerByte(record, "v8", bulk);
        if (ref !== undefined && ref !== null && onMs !== undefined && offMs !== undefined) {
          const rowOffPerByte = offMs / (6 * bulk); // read st + write out = 6 bytes/cell
          const rowOnPerByte = onMs / (6 * bulk);
          const offRatio = rowOffPerByte / ref;
          const onRatio = rowOnPerByte / ref;
          conversionVerdict = `off ${offRatio.toFixed(2)}x (<= ${COPY_BAR_STORE.off}x), on ${onRatio.toFixed(2)}x (<= ${COPY_BAR_STORE.on}x)`;
        } else {
          conversionVerdict = "unmeasured (no byte-copy reference)";
        }
      }

      // Floor 5: the mixed-precision fraction (no promise).
      let mixedVerdict = "n/a";
      if (decl.opClass === "mixed-gemm") {
        const f32Fam = record.families["kernels-gemm"];
        const f32Cfg = f32Fam?.mins?.["kernels-gemm.matmulF32-64@n4096"];
        if (f32Cfg && Number.isFinite(f32Cfg.on) && Number.isFinite(onMs)) {
          const fraction = onMs / f32Cfg.on;
          mixedVerdict = fraction <= MIXED_FRACTION ? `pass (${fraction.toFixed(3)}x <= ${MIXED_FRACTION}x of the same-shape f32 kernel)` : `miss (${fraction.toFixed(3)}x > ${MIXED_FRACTION}x of the same-shape f32 kernel)`;
        } else {
          mixedVerdict = "unmeasured (no same-shape f32 kernel reading)";
        }
      }

      // The promise flags by the group's rule.
      const promise = true; // every census row carries the parity promise
      const promiseGain = decl.accelerated;

      // Findings: a promise row that misses with no gap filed.
      if (promise && parityVerdict.startsWith("miss")) {
        if (!gap || gap.tag === "unattributed") {
          findings.push({
            finding: `promise-parity miss without a filed gap: ${familyId}/${opId} at n=${bulk} reads ${parity?.toFixed(3)}x`,
            row: `${familyId}/${opId}`,
            severity: "promise row unexplained",
          });
        }
      }
      if (promiseGain && gainVerdict.startsWith("miss")) {
        findings.push({
          finding: `acceleration promise miss: ${familyId}/${opId} at n=${bulk} — ${gainVerdict} (an operation that meets neither half of floor 2 is not advertised as accelerated)`,
          row: `${familyId}/${opId}`,
          severity: "promise row miss",
        });
      }

      rows.push({
        family: familyId,
        op: opId,
        dtype: fam.dtype,
        sizes,
        bulk,
        class: decl.opClass,
        declared: { accelerated: decl.accelerated, memoryBound: decl.memoryBound, allocating: decl.allocating },
        promise,
        promiseGain,
        computeHeavy: isComputeHeavy,
        verdicts: {
          parity: { bar: PARITY_BAR, value: parity, verdict: parityVerdict, gap },
          gain: { bar: GAIN_BAR, value: gainV8, verdict: gainVerdict },
          smallArray: { verdict: smallVerdict },
          conversion: { verdict: conversionVerdict },
          mixed: { verdict: mixedVerdict },
          reference: referenceNote,
          ...(referenceValue !== null ? { referenceBar: 1.5, referenceValue, referenceVerdict } : {}),
        },
        ms: { off: offMs, on: onMs, js: jsMs, wasmtimeOff: wt?.off, wasmtimeOn: wt?.on, ...(rustMs !== undefined ? { rust: rustMs } : {}) },
      });
    }
  }

  const contract = {
    table: "perf-contract — the per-operation contract generated from perf-census.json",
    generatedFrom: "lab/results/perf-census.json",
    rule: "the group's rule, spec/internals/numeric-surface.md section 18: floors 1 and 2 are the promise floors and hold the cut; the others are worked to and reported",
    floors: {
      parity: { bar: PARITY_BAR, baseline: "the JS TypedArray twin of the same work (whole call, allocation included), V8, same rounds", promise: true },
      gain: { bar: GAIN_BAR, copyBar: COPY_BAR, baseline: "the kernel's SIMD-off twin; the memory copy per byte for the memory-bound band", promise: true },
      reference: { bar: 1.5, baseline: "the Rust-wasm reference (compute-heavy rows)", promise: false, status: "reference pending — a later wave" },
      smallArray: { multiples: SMALL_ARRAY_MULTIPLE, baseline: "the probes' local-binding plain loop at the smallest harness size", promise: false },
      mixedFraction: { f16bf16: MIXED_FRACTION, promise: false, status: "the int8/int16/f8 GEMM rows have no kernel this wave" },
      conversion: { off: COPY_BAR_STORE.off, on: COPY_BAR_STORE.on, baseline: "the byte-window copy per byte", promise: false },
    },
    gapRule: "every compiler gap lands under the rows it affects, generated from the probes' measured taxes; a promise row that misses with no gap filed is itself a finding",
    rows,
    findings,
    plant: record.plant,
  };

  return { contract, markdown: renderMarkdown(contract) };
}

/**
 * The promise judgment over generated contract rows: the two promise
 * floors hold the cut, so a row stands only when its parity verdict
 * reads pass and — for a row whose declaration promises a gain — its
 * gain verdict reads pass too. Every row lands in exactly one bucket:
 * "pass", "miss" (a promised floor read miss) or "unmeasured" (a
 * promised floor had no reading — the gate that consumes this never
 * skips a row, so unmeasured is a failure state, not a skip). The
 * returned lines name every missed floor per row (the failure text the
 * release gate enumerates); planted rows carry the harness's
 * `miss (planted)` mark so a planted breach names itself.
 */
export function judgePromises(rows) {
  const pass = [];
  const miss = [];
  const unmeasured = [];
  const lines = [];
  for (const r of rows) {
    const where = `${r.family}/${r.op} bulk n=${r.bulk}`;
    const parity = r.verdicts.parity;
    const gain = r.verdicts.gain;
    const rowMisses = [];
    const rowUnmeasured = [];
    // Floor 1 (promise): the features=[] scalar arm against the JS
    // TypedArray twin.
    if (parity.verdict === "pass") {
      // holds
    } else if (parity.verdict.startsWith("unmeasured") || parity.value === null || !Number.isFinite(parity.value)) {
      rowUnmeasured.push(`promise-unmeasured ${where}: parity has no reading (the JS twin's round is missing)`);
    } else {
      rowMisses.push(`promise-miss ${where}: parity ${parity.value.toFixed(3)}x against the ${parity.bar}x bar — ${parity.verdict}`);
    }
    // Floor 2 (promise): an accelerated row's gain over its own twin,
    // or the memory copy per byte for the memory-bound band.
    if (r.promiseGain) {
      if (gain.verdict.startsWith("pass")) {
        // holds
      } else if (gain.verdict.startsWith("unmeasured") || gain.verdict.startsWith("n/a")) {
        rowUnmeasured.push(`promise-unmeasured ${where}: the gain floor has no reading (${gain.verdict})`);
      } else {
        rowMisses.push(`promise-miss-gain ${where}: gain ${gain.verdict}`);
      }
    }
    if (rowMisses.length > 0) {
      miss.push(r);
      lines.push(...rowMisses);
    } else if (rowUnmeasured.length > 0) {
      unmeasured.push(r);
      lines.push(...rowUnmeasured);
    } else {
      pass.push(r);
    }
  }
  return { pass, miss, unmeasured, lines };
}

function bestProbeSize(probes, name, size) {
  const sizes = Object.keys(probes[name] ?? {}).map(Number).sort((a, b) => a - b);
  if (sizes.length === 0) return null;
  let best = sizes[0];
  for (const s of sizes) if (Math.abs(s - size) < Math.abs(best - size)) best = s;
  return best;
}

function renderMarkdown(contract) {
  const lines = [];
  lines.push("# perf-contract — the per-operation contract");
  lines.push("");
  lines.push(`Generated from \`${contract.generatedFrom}\` by \`lab/perf-system/contract.mjs\` — never hand-edited; the drift guard fails when this file and the record disagree.`);
  lines.push("");
  lines.push("The group's rule (the numeric surface record, section 18): **floors 1 and 2 are the promise floors and hold the cut**; the others are worked to and reported. Compute-heavy rows carry the Rust-wasm band (floor 3) whose reference is a later wave — those rows read `reference pending`.");
  lines.push("");
  lines.push("| family | row | dtype | class | bulk n | parity off/js (V8) | gain off/on (V8) | gain (wasmtime) | small-array | other floors | verdict |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of contract.rows) {
    const parity = r.verdicts.parity.value !== null ? `${r.verdicts.parity.value.toFixed(3)}x ${r.verdicts.parity.verdict}` : "n/a";
    const gain = r.declared.accelerated ? `${r.verdicts.gain.value !== null && Number.isFinite(r.verdicts.gain.value) ? r.verdicts.gain.value.toFixed(2) + "x" : "n/a"} ${r.verdicts.gain.verdict.split(";")[0]}` : "n/a";
    const gainWT = r.declared.accelerated && Number.isFinite(r.ms.wasmtimeOff) && Number.isFinite(r.ms.wasmtimeOn) ? `${(r.ms.wasmtimeOff / r.ms.wasmtimeOn).toFixed(2)}x` : "n/a";
    const other = [];
    if (r.verdicts.smallArray.verdict !== "n/a") other.push(`small: ${r.verdicts.smallArray.verdict}`);
    if (r.verdicts.conversion.verdict !== "n/a") other.push(`conv: ${r.verdicts.conversion.verdict}`);
    if (r.verdicts.mixed.verdict !== "n/a") other.push(`mixed: ${r.verdicts.mixed.verdict}`);
    const verdict = r.computeHeavy
      ? r.verdicts.referenceValue !== undefined
        ? `${r.verdicts.referenceValue.toFixed(3)}x ${r.verdicts.referenceVerdict} (rust band)`
        : "reference pending (Rust band)"
      : r.verdicts.parity.verdict === "pass" && (!r.declared.accelerated || r.verdicts.gain.verdict.startsWith("pass"))
        ? "promise rows met"
        : "see columns";
    lines.push(`| ${r.family} | ${r.op} | ${r.dtype} | ${r.class} | ${r.bulk} | ${parity} | ${gain} | ${gainWT} | ${r.verdicts.smallArray.verdict === "n/a" ? "n/a" : r.verdicts.smallArray.verdict} | ${other.join("; ") || "n/a"} | ${verdict} |`);
  }
  lines.push("");
  if (contract.findings.length > 0) {
    lines.push("## Findings");
    lines.push("");
    for (const f of contract.findings) lines.push(`- ${f.finding}`);
    lines.push("");
  }
  const gapRows = contract.rows.filter((r) => r.verdicts.parity.gap);
  if (gapRows.length > 0) {
    lines.push("## The gap-to-row mapping");
    lines.push("");
    lines.push("Generated from the probes' measured taxes (a promise row that misses and has no gap filed against it is itself a finding, listed above):");
    lines.push("");
    lines.push("| row | parity | gap tag | evidence |");
    lines.push("| --- | --- | --- | --- |");
    for (const r of gapRows) {
      const g = r.verdicts.parity.gap;
      const ev = g.evidence ? `row ${g.evidence.rowPerCell !== undefined ? (g.evidence.rowPerCell * 1e9).toFixed(2) + "ns/cell" : ""}${g.evidence.localMacPerCell !== undefined ? `, local loop ${(g.evidence.localMacPerCell * 1e9).toFixed(2)}ns/cell` : ""}` : "";
      lines.push(`| ${r.family}/${r.op}@${r.bulk} | ${r.verdicts.parity.value?.toFixed(3)}x | ${g.tag} | ${ev} — ${g.note} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** The declared classes, read from the registry the drivers came from
 * (the census record carries the readings; the contract carries the
 * declarations — the drift guard pins the two together).
 *
 * The registry's family ids are the surface's CURRENT spellings; a record
 * taken before a mechanical renaming still judges by the same declarations.
 * The consolidated ndarray's adoption renamed three families without
 * touching the operations (the four dense faces became the generic
 * modules): the alias table bridges a record's pre-adoption family id to
 * the registry's current one, and the one operation the consolidation
 * renamed (the in-place scale is the generic face's mulScalarInto — same
 * class, same flags). A renaming that is NOT mechanical — a family whose
 * operations changed — must not land here; it is a record change: re-take
 * the census and regenerate the table. */
const FAMILY_ALIASES = new Map([
  ["ndarray-dense-f64", "ndarray-numeric-f64"],
  ["ndarray-densef32-f32", "ndarray-numeric-f32"],
  ["ndarray-linalg-f64", "ndarray-linalggeneric-f64"],
]);
const OP_ALIASES = new Map([["ndarray-dense-f64/scaleInPlace", "mulScalarInto"]]);
import { buildFamilies } from "./registry.mjs";
const DECLARED = (() => {
  const map = new Map();
  for (const fam of buildFamilies()) {
    for (const op of fam.rows) {
      map.set(`${fam.id}/${op.id}`, { opClass: op.opClass, accelerated: op.accelerated ?? false, memoryBound: op.memoryBound ?? false, allocating: op.allocating ?? false });
    }
  }
  return map;
})();
function declaredFor(familyId, opId) {
  const direct = DECLARED.get(`${familyId}/${opId}`);
  if (direct) return direct;
  const famAlias = FAMILY_ALIASES.get(familyId);
  if (famAlias) {
    const viaFam = DECLARED.get(`${famAlias}/${opId}`);
    if (viaFam) return viaFam;
  }
  const opAlias = OP_ALIASES.get(`${familyId}/${opId}`);
  if (opAlias) {
    const viaOp = DECLARED.get(`${familyId}/${opAlias}`);
    if (viaOp) return viaOp;
    if (famAlias) {
      const viaBoth = DECLARED.get(`${famAlias}/${opAlias}`);
      if (viaBoth) return viaBoth;
    }
  }
  return { opClass: "elementwise", accelerated: false, memoryBound: false, allocating: false };
}
