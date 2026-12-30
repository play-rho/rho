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
      { name: "the dense-array paths", match: (row) => row.module === "ndarray/array" || row.module === "ndarray/numeric" },
      { name: "the dense linear algebra", match: (row) => row.module === "ndarray/linalggeneric" || row.module === "ndarray/linrow" },
      { name: "the FFT rows", match: (row) => row.module === "ndarray/fft" },
      { name: "the threads path", match: (row) => row.module.startsWith("ndarray/threads") || row.module.startsWith("ndarray/shared") },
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

function moduleTable(module, rows) {
  const lines = [];
  lines.push(`#### \`${module}\``);
  lines.push("");
  lines.push("| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |");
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
  lines.push("");
  return lines;
}

/** The generated block for one package: the owned heading, the
 * provenance preamble, one sub-table per measured module per area, and a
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
      // The rows with no floor readings render as named lines, never as
      // empty tables: an "unmeasured" row states its pending arms, a
      // "no-promise" row (the section-20 range-parallel rows) states
      // that it holds no ratio floor and where its readings ride.
      const measured = rows.filter(([, r]) => r.verdict !== "unmeasured" && r.verdict !== "no-promise");
      const pending = rows.filter(([, r]) => r.verdict === "unmeasured" || r.verdict === "no-promise");
      if (measured.length > 0) {
        lines.push(...moduleTable(module, measured));
      }
      for (const [id] of pending) {
        const src = record.rows?.[id] ?? {};
        const measuredSizes = Object.keys(src.sizes ?? {}).length > 0;
        const why = src.pendingArms
          ?? (measuredSizes
            ? "the range-parallel arms carry no design-record ratio floor (section 20 holds the thresholds and the bit-for-bit equality requirement instead) — the serial / copy-free / copying readings ride the row's sizes block"
            : "the row's arms have not landed");
        lines.push(`- \`${id}\` — ${measuredSizes ? "no promise floor" : "pending"}: ${why}`);
      }
      if (measured.length === 0 && pending.length > 0) {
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
