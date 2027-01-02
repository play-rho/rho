#!/usr/bin/env node
/**
 * The README comparison tables — the numerical census contract's
 * consumer-facing face, generated into the README of the package that
 * owns each operation and nowhere else (the root README gains no
 * performance section):
 *
 *   - `@rho-libs/kernels`   the kernel families, the storage conversions,
 *                           and the FFT compute row (the unit the record
 *                           puts it in)
 *   - `@rho-libs/ndarray`   the dense-array paths, the dense linear
 *                           algebra, the ndarray FFT, and the threads path
 *   - `@rho-libs/tensors`   the tensor container's read/write rows
 *   - `@play-rho/std`       the math functions
 *
 * Per operation row: the `features=[]` scalar arm against the JS
 * TypedArray twin (the parity floor, a V8-leg reading — the JS twin rides
 * the JS host's rounds), the accelerated arm against its own SIMD-off
 * twin (the acceleration speedup) or, for the memory-bound band, against
 * the memory copy of the same bytes, per engine measured, and the other
 * floors (small-array multiple, mixed-precision fraction,
 * storage-conversion fraction, the Rust-wasm band) met or stated as a
 * miss with their measured numbers. Every cell carries the bar beside the
 * reading; an unmet floor appears as measured, beside its floor, with
 * the compiler gaps the census filed against it; a reading whose ratio is
 * non-positive (a broken arm measurement — a ratio of durations cannot be
 * non-positive while both times are) renders as an invalid reading with
 * its raw value, never as a bare negative "speedup"; a row measured at
 * more than one bulk size renders one line per size — no promise floor a
 * census measured is dropped from its table, and each line's verdict
 * names that size's own misses; an area the record
 * measures no rows for states exactly that instead of claiming anything,
 * and the engine-absence note renders only when the record's floors
 * actually carry no wasmtime readings.
 *
 * The section-20 range-parallel rows carry no ratio floor, and the
 * record measures their serial / copy-free / copying-pool triple: when
 * the triple's readings ride the record (a sizes entry whose minMs
 * carries the three arms), the row renders as its own table beside the
 * arms' names — copy-free vs serial, copying vs serial, copy-free vs
 * copying, the wired threshold beside the shape, the bit-for-bit
 * equality answer, the no-promise marking in the verdict cell, and the
 * V8-only ceiling named from the record's own engine note (absolute
 * walls stay in the record, per the preamble's own law — the ratios are
 * the table's claims). A row with neither floor readings nor a measured
 * triple renders as the pending line, never as an empty table.
 *
 *   node lab/numerics/tables.mjs              # regenerate into the READMEs
 *   node lab/numerics/tables.mjs --check      # the drift guard: exit 1 on drift
 *   node lab/numerics/tables.mjs --record <path>
 *
 * The generator reads the committed census record's contract (the
 * contract is generated from the rows by the census run itself; the gate
 * recomputes its verdicts, this block renders them). The drift guard is
 * `tools/readme-tables.test.mjs`, which runs `--check` and pins the
 * coverage and marker laws.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(HERE, "..", "..");

const args = parseArgs({
  options: {
    check: { type: "boolean", default: false },
    record: { type: "string", default: join(REPO, "lab/results/numerics-census.json") },
  },
});

const BEGIN = "<!-- BEGIN GENERATED: perf-comparison";
const END = "<!-- END GENERATED: perf-comparison -->";

/**
 * The package table's home and its areas. The matchers read the record's
 * row metadata (module), so a later census wave that adds a family (a
 * threads family, the tensor container's read/write rows, a std/math
 * family) lands in the right block without this table changing — and an
 * area with no rows renders as a stated absence, never a claim.
 */
export const PACKAGES = [
  {
    pkg: "@rho-libs/kernels",
    readme: "packages/rho-libs/kernels/README.md",
    insertBefore: "## Example",
    areas: [
      { name: "the kernel families", match: (row) => row.module.startsWith("kernels/") && row.module !== "kernels/convert" },
      { name: "the storage conversions", match: (row) => row.module === "kernels/convert" },
      { name: "the FFT compute row (the unit the record puts it in)", match: (row) => row.module.startsWith("lab/kernels") },
    ],
  },
  {
    pkg: "@rho-libs/ndarray",
    readme: "packages/rho-libs/ndarray/README.md",
    insertBefore: "## Tests",
    areas: [
      // A threads-family row of an ndarray module owns the threads area,
      // never the dense-array area — the range-parallel arms are the
      // threads path's content, and ownership must stay unique (the
      // drift guard reds on a row two areas claim).
      { name: "the dense-array paths", match: (row) => (row.module === "ndarray/array" || row.module === "ndarray/numeric") && row.family !== "threads" },
      { name: "the dense linear algebra", match: (row) => row.module === "ndarray/linalggeneric" || row.module === "ndarray/linrow" },
      { name: "the FFT rows", match: (row) => row.module === "ndarray/fft" },
      { name: "the threads path", match: (row) => row.module.startsWith("ndarray/threads") || row.module.startsWith("ndarray/shared") || (row.family === "threads" && row.module.startsWith("ndarray/")) },
    ],
  },
  {
    pkg: "@rho-libs/tensors",
    readme: "packages/rho-libs/tensors/README.md",
    insertBefore: "## Not promised",
    areas: [{ name: "the tensor container's read/write rows", match: (row) => row.module.startsWith("tensors/") }],
  },
  {
    pkg: "@play-rho/std",
    readme: "packages/std/README.md",
    insertBefore: "## Packaging",
    areas: [{ name: "the math functions", match: (row) => row.module.startsWith("std/") }],
  },
];

/** Which package area a contract row belongs to, by its module. Returns
 * null for a row no area claims — the coverage pin treats that as a
 * finding, never a silent drop. */
export function homeOf(row) {
  for (const spec of PACKAGES) {
    for (const area of spec.areas) {
      if (area.match(row)) return { spec, area };
    }
  }
  return null;
}

function fmtRatio(v) {
  return v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3);
}

/** The reading's ratio as text: the speedup figure for a positive ratio,
 * an explicitly invalid reading for a non-positive one. A ratio of
 * durations cannot be non-positive while both times are, so a non-positive
 * reading is a broken arm measurement — the renderer names it invalid with
 * its raw value beside the verdict instead of printing a bare negative
 * "speedup" a reader would misread (as slower or as faster). Exported
 * for the drift guard's per-reading presence pin. */
export function ratioText(f) {
  return f.ratio > 0 ? `${fmtRatio(f.ratio)}x` : `invalid (ratio ${f.ratio})`;
}

/** One floor reading cell: `0.047x holds` or `1.658x miss (wrapper-chain)`.
 * The floor keys are `floor:engine:sizeKey`; when a size is named the
 * search scopes to that size's readings — a multi-size row (the FFT row
 * rides two point counts) must not let the first matching key stand in
 * for the size's own reading. Exported for the drift guard's
 * per-reading presence pin. */
export function cellOf(floors, floor, engine, size) {
  const key = Object.keys(floors).find((k) => {
    const [f, e, s] = k.split(":");
    return (
      f === floor &&
      (engine === undefined || e === engine) &&
      (size === undefined || s === size)
    );
  });
  if (key === undefined) return "no reading";
  const f = floors[key];
  const gaps = f.gaps?.length ? ` (${f.gaps.join(", ")})` : "";
  return `${ratioText(f)} ${f.verdict}${gaps}`;
}

/** The other floors' cell: every non-promise, non-headline reading the
 * row carries at the line's size, each engine named (the mixedFraction
 * and storageConversion floors ride both engines — two bare numbers
 * would leave the reader guessing which is which), bar beside number,
 * join named where the reading rode one. */
function otherFloorsCell(floors, size) {
  const parts = [];
  for (const [key, f] of Object.entries(floors)) {
    if (f.floor === "parity" || f.floor === "acceleration" || f.floor === "memoryBound") continue;
    if (size !== undefined && (f.sizeKey ?? "n=4096") !== size) continue;
    const join = f.joinBase !== undefined ? ` via ${f.joinBase.split("@")[0]}` : "";
    const engine = f.engine !== undefined ? ` ${f.engine}` : "";
    parts.push(`${f.floor}${engine}: ${ratioText(f)}/${f.value} ${f.verdict}${join}`);
  }
  return parts.length > 0 ? parts.join("; ") : "n/a";
}

/** The verdict cell for one size's line: the size's own promise floors
 * judged, never the row's cross-size summary — a second size's miss must
 * not ride a line whose readings all hold, and a holding size must not
 * borrow another size's miss. A size carrying no promise floor states
 * that instead of claiming the rows met. */
function verdictCell(row, size) {
  const atSize = Object.values(row.floors).filter(
    (f) => size === undefined || (f.sizeKey ?? "n=4096") === size,
  );
  const missed = atSize
    .filter((f) => f.promise && f.verdict === "miss")
    .map((f) => `${f.floor} ${ratioText(f)}`);
  if (missed.length > 0) return `promise miss (${missed.join(", ")})`;
  if (!atSize.some((f) => f.promise)) return "no promise floor at this size";
  return "promise rows met";
}

function moduleTable(rows) {
  const lines = [];
  lines.push(`| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |`);
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const [id, row] of rows) {
    // One line per measured size: a row measured at more than one bulk
    // shape renders every size's readings, so no promise floor a census
    // measured is dropped from its table — the previous single-line
    // spelling let the first matching key stand for the whole row and
    // the other sizes' readings survived only inside the verdict cell,
    // detached from their floors.
    const sizes = [...new Set(Object.values(row.floors).map((f) => f.sizeKey ?? "n=4096"))];
    for (const size of sizes.length > 0 ? sizes : [undefined]) {
      const atSize = size === undefined ? [] : Object.values(row.floors).filter((f) => (f.sizeKey ?? "n=4096") === size);
      const gainFloor = atSize.some((f) => f.floor === "memoryBound") ? "memoryBound" : "acceleration";
      // The gain column renders every engine the record carries a reading
      // for at this size (parity stays the V8 leg alone — its JS twin rides the JS
      // host's rounds, so the wasmtime leg carries no parity reading by
      // the schema's scope law).
      const engines = [...new Set(atSize.filter((f) => f.floor === gainFloor).map((f) => f.engine))];
      const gainCell = engines.length > 0
        ? engines.map((e) => `${e} ${cellOf(row.floors, gainFloor, e, size)}`).join("; ")
        : "no reading";
      lines.push(
        `| ${id} | ${size ?? "n=4096"} | ${cellOf(row.floors, "parity", "v8", size)} | ${gainCell} | ${otherFloorsCell(row.floors, size)} | ${verdictCell(row, size)} |`,
      );
    }
  }
  return lines;
}

/** The measured threads triple a contract row carries, read from the
 * record's own row entry — null for a row the census measured no triple
 * for (a floor row, or a no-promise row whose arms have not landed).
 * The triple's presence is the record's own fact: a sizes entry whose
 * minMs carries the three arms (serial / shared copy-free / copying
 * pool) with a ratios block beside them. The verdict stamp is
 * deliberately not read: the /2 stamping names these rows "no-promise",
 * an /1-era record stamps the same readings "unmeasured" — the
 * readings, not the stamp, say what the row is. Exported for the drift
 * guard's per-triple pin. */
export function threadsTripleOf(id, row, record) {
  if (Object.keys(row.floors ?? {}).length > 0) return null;
  const sizes = record?.rows?.[id]?.sizes ?? {};
  const triples = [];
  for (const [sizeKey, entry] of Object.entries(sizes)) {
    const m = entry.minMs ?? {};
    const r = entry.ratios ?? {};
    if (
      Number.isFinite(m.serial) &&
      Number.isFinite(m.shared) &&
      Number.isFinite(m.copying) &&
      Number.isFinite(r.sharedVsSerial) &&
      Number.isFinite(r.copyingVsSerial)
    ) {
      triples.push({ sizeKey, entry });
    }
  }
  return triples.length > 0 ? triples : null;
}

/** The equality cell from the record's own equality block — the
 * bit-for-bit law's recorded answer, spelled as the record carries it
 * (the copying fold's per-worker order is its own stated checksum for
 * the reduction rows, the shared arms' one checksum everywhere else). */
function equalityText(equality) {
  const parts = [];
  if (equality.serialPooled === true) parts.push("serial = pooled bit for bit");
  if (equality.copying === "same" || equality.copying === true) {
    parts.push("copying: the shared arms' one checksum");
  } else if (typeof equality.copying === "string") {
    parts.push(`copying: its own stated checksum (${equality.copying})`);
  }
  if (equality.refillAtReps === true) parts.push("refill re-proven at the config's rep count");
  return parts.length > 0 ? parts.join("; ") : "stated in the record";
}

/** The threads rows' own table: one line per row per measured size, the
 * three arms' ratios (never the absolute walls — the preamble's law
 * keeps those in the record), the wired threshold beside the shape, the
 * equality answer, and the no-promise marking in the verdict cell. The
 * record's engine note renders once under the table, verbatim — the
 * wasmtime ceiling named where the record names it. */
function threadsTable(entries) {
  const lines = [];
  lines.push(
    "| row | bulk size (threshold cells) | copy-free pooled vs serial (v8; no bar — lower is better) | copying pool vs serial (v8; no bar — lower is better) | copy-free vs copying pool (v8) | equality (the bit-for-bit law) | verdict |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  const engineNotes = new Set();
  for (const { id, triple } of entries) {
    for (const { sizeKey, entry } of triple) {
      const threshold = entry.thresholdCells !== undefined ? ` (threshold ${entry.thresholdCells} cells)` : "";
      const r = entry.ratios ?? {};
      if (entry.engineNote) engineNotes.add(entry.engineNote);
      lines.push(
        `| ${id} | ${sizeKey}${threshold} | ${ratioText({ ratio: r.sharedVsSerial })} | ${ratioText({ ratio: r.copyingVsSerial })} | ${ratioText({ ratio: r.sharedVsCopying })} | ${equalityText(entry.equality ?? {})} | no promise floor (section 20 holds the wired thresholds and the bit-for-bit equality law instead) |`,
      );
    }
  }
  for (const note of engineNotes) {
    lines.push("");
    lines.push(note);
  }
  return lines;
}

/** The generated block for one package: the owned heading, the
 * provenance preamble, one sub-table per measured module per area (a
 * module's heading renders once per block, so a family split across two
 * areas of its own package reads under its first heading), and a
 * stated absence for every area the record measures no rows for. */
export function renderPackage(contract, record, spec) {
  const lines = [];
  lines.push("## Measured performance");
  lines.push("");
  lines.push(
    `Generated by \`lab/numerics/tables.mjs\` from \`lab/results/numerics-census.json\` — the record's own header carries the measurement's date, machine, method and baselines (the compiler build, the JS engine, wasmtime and the Rust toolchain where a leg ran); never hand-edited, the drift guard regenerates and compares. Ratios are the claims — the arms ride the same process and the same rounds, so a uniformly slower machine moves both sides alike; absolute walls are provisional under their load and stay in the record. The promise floors — scalar parity at most 1.10x of the JS TypedArray twin of the same work, and an accelerated row at least 2.5x over its own SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy — hold the cut (\`spec/internals/numeric-surface.md\`, section 18); the other floors are worked to and reported, and an unmet floor appears here as measured, beside its bar, with the compiler gaps the census filed against it. \`features=[]\` is the SIMD-off scalar build.`,
  );
  // The absence question reads the floors' own engine values (the same
  // property the gain column's per-engine rendering reads) — the floor
  // keys carry a trailing size segment (`floor:engine:sizeKey`), so a key
  // suffix test never matches and the absence line would render even
  // while the tables above it carry wasmtime readings.
  const wtReadings = Object.values(contract.table).some((row) =>
    Object.values(row.floors).some((f) => f.engine === "wasmtime"),
  );
  if (!wtReadings) {
    const reason = record.baselines?.wasmtime?.reason ?? "the wasmtime leg did not ride this take";
    lines.push("");
    lines.push(`The wasmtime leg is absent from this record (${reason}); every column here is the V8 leg's — an engine leg absent from the record is stated, never borrowed.`);
  }
  lines.push("");
  const seenModules = new Set(); // a module's heading renders once per package block
  for (const area of spec.areas) {
    const mods = new Map();
    for (const [id, row] of Object.entries(contract.table)) {
      if (!area.match(row)) continue;
      if (!mods.has(row.module)) mods.set(row.module, []);
      mods.get(row.module).push([id, row]);
    }
    lines.push(`### ${area.name}`);
    lines.push("");
    if (mods.size === 0) {
      lines.push(
        "The census record carries no rows for this area — nothing is measured here, so nothing is claimed; the block regenerates with the rows when a census measures them.",
      );
      lines.push("");
      continue;
    }
    for (const [module, rows] of mods) {
      // The rows partition three ways: the floor rows table through
      // moduleTable; the measured range-parallel rows — the record
      // carries their serial / copy-free / copying triple — table through
      // threadsTable, beside the arms' names; only a row with neither
      // floor readings nor a measured triple renders as the pending
      // line (its arms have not landed), never as an empty table.
      const measured = [];
      const threadsRows = [];
      const pending = [];
      for (const [id, row] of rows) {
        const triple = threadsTripleOf(id, row, record);
        if (triple) threadsRows.push({ id, triple });
        else if (row.verdict !== "unmeasured" && row.verdict !== "no-promise") measured.push([id, row]);
        else pending.push([id, row]);
      }
      const emitted = [];
      if (!seenModules.has(module)) {
        emitted.push(`#### \`${module}\``);
        emitted.push("");
        seenModules.add(module);
      }
      if (measured.length > 0) {
        emitted.push(...moduleTable(measured));
      }
      if (measured.length > 0 && threadsRows.length > 0) {
        emitted.push(""); // two tables do not share one Markdown table
      }
      if (threadsRows.length > 0) {
        emitted.push(...threadsTable(threadsRows));
      }
      for (const [id, row] of pending) {
        const src = record.rows?.[id] ?? {};
        const measuredSizes = Object.keys(src.sizes ?? {}).length > 0;
        // Each no-reading class states its own truth: a pendingArms row
        // names the pending arms, a measured threads row points its
        // serial / copy-free / copying readings at the sizes block under
        // section 20's law, any other measured no-floor row (the phase
        // rows' measured refusal class) states the absence without
        // borrowing the threads law, and a row with no readings at all
        // is pending. Nothing renders as an empty table.
        if (src.pendingArms) {
          emitted.push(`- \`${id}\` — pending: ${src.pendingArms}`);
        } else if (measuredSizes && row.family === "threads") {
          emitted.push(
            `- \`${id}\` — no promise floor: the range-parallel arms carry no design-record ratio floor (section 20 holds the thresholds and the bit-for-bit equality requirement instead) — the serial / copy-free / copying readings ride the row's sizes block`,
          );
        } else if (measuredSizes) {
          emitted.push(
            `- \`${id}\` — no promise floor: the operation declares no design-record ratio floor — its readings ride the row's sizes block`,
          );
        } else {
          emitted.push(`- \`${id}\` — pending: the row's arms have not landed`);
        }
      }
      if (emitted.length > 0) {
        if (!seenModules.has(module)) {
          lines.push(`#### \`${module}\``);
          lines.push("");
          seenModules.add(module);
        }
        lines.push(...emitted);
        lines.push("");
      }
    }
  }
  return `${BEGIN} (regenerate: \`node lab/numerics/tables.mjs\`; drift guard: \`tools/readme-tables.test.mjs\` — never hand-edit between the markers) -->\n\n${lines.join("\n")}\n${END}`;
}

/** Splice a block into a README: replace the existing generated block,
 * or insert it before the spec's anchor heading when the README has
 * none yet. The block carries no trailing blank line of its own — the
 * replace path keeps whatever followed the old block, and the insert
 * path separates the block from the anchor heading with one blank
 * line, so both paths produce the same bytes for the same block. */
export function spliceBlock(readmeText, block, insertBefore) {
  const beginIdx = readmeText.indexOf(BEGIN);
  if (beginIdx >= 0) {
    const endIdx = readmeText.indexOf(END, beginIdx);
    if (endIdx < 0) throw new Error("a BEGIN marker without its END marker — the block was hand-mangled; restore it with `node lab/numerics/tables.mjs`");
    return readmeText.slice(0, beginIdx) + block + readmeText.slice(endIdx + END.length);
  }
  const anchorIdx = readmeText.indexOf(insertBefore);
  if (anchorIdx < 0) throw new Error(`no generated block and no '${insertBefore}' heading to insert before`);
  return readmeText.slice(0, anchorIdx) + block + "\n\n" + readmeText.slice(anchorIdx);
}

/** Regenerate every package's expectation. Returns one entry per
 * package with the rendered block and the README's current text. */
export function regenerateAll(contract, record) {
  return PACKAGES.map((spec) => {
    const readmePath = join(REPO, spec.readme);
    let current;
    try {
      current = readFileSync(readmePath, "utf8");
    } catch {
      current = null;
    }
    return { spec, readmePath, block: renderPackage(contract, record, spec), current };
  });
}

async function main() {
  let record;
  try {
    record = JSON.parse(readFileSync(resolve(args.values.record), "utf8"));
  } catch (e) {
    process.stdout.write(`TABLES-UNREADABLE: the census record cannot be read at ${args.values.record} (${e.message})\n`);
    process.exit(1);
  }
  const contract = record.contract;
  if (!contract?.table) {
    process.stdout.write(`TABLES-UNREADABLE: the record at ${args.values.record} carries no contract block (take the census first)\n`);
    process.exit(1);
  }
  const entries = regenerateAll(contract, record);

  if (args.values.check) {
    let drifted = 0;
    for (const { spec, block, current, readmePath } of entries) {
      if (current === null) {
        process.stdout.write(`DRIFT: ${spec.readme} is missing\n`);
        drifted++;
        continue;
      }
      const expected = spliceBlock(current, block, spec.insertBefore);
      if (expected !== current) {
        process.stdout.write(`DRIFT: ${spec.readme}'s generated block does not match the record — run \`node lab/numerics/tables.mjs\`\n`);
        drifted++;
      }
    }
    if (drifted > 0) {
      process.stdout.write(`${drifted} README block(s) drifted from the record\n`);
      process.exit(1);
    }
    process.stdout.write(`the ${entries.length} README comparison blocks match the record\n`);
    process.exit(0);
  }

  for (const { spec, block, current, readmePath } of entries) {
    if (current === null) throw new Error(`${spec.readme} is missing`);
    const updated = spliceBlock(current, block, spec.insertBefore);
    if (updated !== current) {
      writeFileSync(readmePath, updated);
      process.stdout.write(`regenerated ${spec.readme}\n`);
    } else {
      process.stdout.write(`unchanged ${spec.readme}\n`);
    }
  }
}

// The runner runs when executed as the entry script; an import (the
// drift guard's pins) sees only the exports.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
