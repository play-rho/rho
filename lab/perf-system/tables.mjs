#!/usr/bin/env node
/**
 * The README comparison tables — the census contract's consumer-facing
 * face, generated into the README of the package that owns each
 * operation and nowhere else (the root README gains no performance
 * section):
 *
 *   - `@rho-libs/kernels`   the kernel families + the storage conversions
 *   - `@rho-libs/ndarray`   the dense-array paths + the dense linear
 *                           algebra + the FFT rows (the unit the record
 *                           puts them in) + the threads path
 *   - `@rho-libs/tensors`   the tensor container's read/write rows
 *   - `@play-rho/std`       the math functions
 *
 * Per operation family: the `features=[]` scalar arm against the JS
 * TypedArray twin (the parity floor, V8), the SIMD arm against its own
 * scalar twin (the acceleration floor, V8 and wasmtime — the JS twin
 * rides the V8 rounds, so parity is a V8-leg reading), and the other
 * floors (small-array multiple, storage-conversion and mixed-precision
 * fractions) met or stated as a miss with their measured numbers. The
 * floor sits beside the measured number in every cell; compute-heavy
 * rows keep the Rust-wasm band `reference pending` exactly as the
 * record scopes them. Only ratios are claims — absolute walls are
 * provisional under their load and stay in the record — so the tables
 * carry ratios, and an area the record measures no rows for states
 * exactly that instead of claiming anything (a later census that adds
 * the family lands in the same block untouched).
 *
 *   node lab/perf-system/tables.mjs              # regenerate into the READMEs
 *   node lab/perf-system/tables.mjs --check      # the drift guard: exit 1 on drift
 *   node lab/perf-system/tables.mjs --record <path>
 *
 * The generator reads the record and regenerates the contract from it
 * (the same generation the committed contract table rides), so a stale
 * committed table cannot masquerade here; the census's own `--check`
 * guards that table against the record. This file's guard is the
 * README blocks: `tools/readme-tables.test.mjs` runs `--check` and
 * pins the coverage and marker laws.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..", "..");

const args = parseArgs({
  options: {
    check: { type: "boolean", default: false },
    record: { type: "string", default: join(REPO, "lab/results/perf-census.json") },
  },
});

const BEGIN = "<!-- BEGIN GENERATED: perf-comparison";
const END = "<!-- END GENERATED: perf-comparison -->";

/**
 * The package table's home and its areas. The areas are the comparison
 * the numeric-surface record promises per package; the matchers read
 * the record's family metadata (module, package), so a later census
 * wave that adds a family (a threads family, the tensor container's
 * read/write rows, a std/math family) lands in the right block without
 * this table changing — and an area with no rows renders as a stated
 * absence, never a claim.
 */
export const PACKAGES = [
  {
    pkg: "@rho-libs/kernels",
    readme: "packages/rho-libs/kernels/README.md",
    insertBefore: "## Example",
    areas: [
      { name: "the kernel families", match: (fam) => fam.module.startsWith("kernels/") && fam.module !== "kernels/convert" },
      { name: "the storage conversions", match: (fam) => fam.module === "kernels/convert" },
    ],
  },
  {
    pkg: "@rho-libs/ndarray",
    readme: "packages/rho-libs/ndarray/README.md",
    insertBefore: "## Tests",
    areas: [
      { name: "the dense-array paths", match: (fam) => ["ndarray/dense", "ndarray/densef32", "ndarray/numeric"].includes(fam.module) },
      { name: "the dense linear algebra", match: (fam) => fam.module === "ndarray/linalg" },
      { name: "the FFT rows (the unit the record puts them in)", match: (fam) => fam.module === "ndarray/fft" },
      { name: "the threads path", match: (fam) => fam.module.startsWith("ndarray/threads") || fam.module.startsWith("ndarray/shared") },
    ],
  },
  {
    pkg: "@rho-libs/tensors",
    readme: "packages/rho-libs/tensors/README.md",
    insertBefore: "## Not promised",
    areas: [{ name: "the tensor container's read/write rows", match: (fam) => fam.module.startsWith("tensors/") }],
  },
  {
    pkg: "@play-rho/std",
    readme: "packages/std/README.md",
    insertBefore: "## Packaging",
    areas: [{ name: "the math functions", match: (fam) => fam.module.startsWith("std/") }],
  },
];

/** Which package spec and area a contract row belongs to, by its
 * family's record metadata. Returns null for a row whose family no
 * area claims — the coverage pin treats that as a finding, never a
 * silent drop. */
export function homeOf(row, familiesById) {
  const fam = familiesById[row.family];
  if (!fam) return null;
  for (const spec of PACKAGES) {
    for (const area of spec.areas) {
      if (area.match(fam)) return { spec, area };
    }
  }
  return null;
}

function parityCell(r) {
  const p = r.verdicts.parity;
  if (p.value === null || !Number.isFinite(p.value)) return "no reading";
  return `${p.value.toFixed(3)}x ${p.verdict}`;
}

function gainCellV8(r) {
  if (!r.declared.accelerated) return "n/a (not declared Accelerated)";
  const g = r.verdicts.gain;
  const core = g.verdict.split(";")[0].trim();
  if (core === "pass (gain)" && Number.isFinite(g.value)) return `pass (gain ${g.value.toFixed(2)}x)`;
  return core;
}

function gainCellWasmtime(r) {
  if (!r.declared.accelerated) return "n/a";
  const off = r.ms.wasmtimeOff;
  const on = r.ms.wasmtimeOn;
  if (!Number.isFinite(off) || !Number.isFinite(on) || on === 0) return "no reading";
  return `${(off / on).toFixed(2)}x`;
}

function otherFloorsCell(r) {
  const parts = [];
  if (r.verdicts.smallArray.verdict !== "n/a") parts.push(`small-array: ${r.verdicts.smallArray.verdict}`);
  if (r.verdicts.conversion.verdict !== "n/a") parts.push(`conversion: ${r.verdicts.conversion.verdict}`);
  if (r.verdicts.mixed.verdict !== "n/a") parts.push(`mixed-precision: ${r.verdicts.mixed.verdict}`);
  return parts.length > 0 ? parts.join("; ") : "n/a";
}

function verdictCell(r) {
  if (r.computeHeavy) return "reference pending (Rust band)";
  const gainOk = !r.declared.accelerated || r.verdicts.gain.verdict.startsWith("pass");
  return r.verdicts.parity.verdict === "pass" && gainOk ? "promise rows met" : "see columns";
}

function familyTable(fam, rows) {
  const lines = [];
  lines.push(`#### \`${fam.module}\` — ${fam.dtype}`);
  lines.push("");
  lines.push("| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    lines.push(
      `| ${r.op} | ${r.bulk} | ${parityCell(r)} | ${gainCellV8(r)} | ${gainCellWasmtime(r)} | ${otherFloorsCell(r)} | ${verdictCell(r)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

/** The generated block for one package: the owned heading, the
 * provenance preamble, one sub-table per measured family per area, and
 * a stated absence for every area the record measures no rows for. */
export function renderPackage(contract, record, spec) {
  const familiesById = record.families;
  const lines = [];
  lines.push("## Measured performance");
  lines.push("");
  lines.push(
    `Generated by \`lab/perf-system/tables.mjs\` from \`lab/results/perf-census.json\` — the record's own header carries the measurement's date, machine and method; never hand-edited, the drift guard regenerates and compares. The whole contract (every row, the gap-to-row mapping) is the repository's \`lab/results/perf-contract.md\`. Ratios are the claims; absolute walls are provisional under their load and stay in the record. The promise floors — scalar parity at most 1.10x of the JS TypedArray twin of the same work, an accelerated row at least 2.5x over its own SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy of the same bytes per byte — hold the cut (\`spec/internals/numeric-surface.md\`, section 18); the other floors are worked to and reported, and an unmet floor appears here as measured, beside its floor. \`features=[]\` is the SIMD-off scalar build; "SIMD" is the default build's tier. Compute-heavy rows keep the Rust-wasm band \`reference pending\` exactly as the record scopes it.`,
  );
  if (record.engines?.wasmtime?.skipped) {
    lines.push("");
    lines.push(`The wasmtime leg skipped this wave (${record.engines.wasmtime.skipped}); the wasmtime column reads "no reading" — an engine leg absent from the record is stated, never borrowed.`);
  }
  lines.push("");
  for (const area of spec.areas) {
    const fams = new Map();
    for (const r of contract.rows) {
      const fam = familiesById[r.family];
      if (!fam || !area.match(fam)) continue;
      if (!fams.has(r.family)) fams.set(r.family, { fam, rows: [] });
      fams.get(r.family).rows.push(r);
    }
    lines.push(`### ${area.name}`);
    lines.push("");
    if (fams.size === 0) {
      lines.push(
        "The census record carries no rows for this area — nothing is measured here, so nothing is claimed; the block regenerates with the rows when a census measures them.",
      );
      lines.push("");
      continue;
    }
    for (const { fam, rows } of fams.values()) {
      lines.push(familyTable(fam, rows));
    }
  }
  return `${BEGIN} (regenerate: \`node lab/perf-system/tables.mjs\`; drift guard: \`tools/readme-tables.test.mjs\` — never hand-edit between the markers) -->\n\n${lines.join("\n")}\n${END}`;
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
    if (endIdx < 0) throw new Error("a BEGIN marker without its END marker — the block was hand-mangled; restore it with `node lab/perf-system/tables.mjs`");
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
  const contractMod = await import(pathToFileURL(join(LAB, "contract.mjs")).href);
  let record;
  try {
    record = JSON.parse(readFileSync(resolve(args.values.record), "utf8"));
  } catch (e) {
    process.stdout.write(`TABLES-UNREADABLE: the census record cannot be read at ${args.values.record} (${e.message})\n`);
    process.exit(1);
  }
  const { contract } = contractMod.generate(record);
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
        process.stdout.write(`DRIFT: ${spec.readme}'s generated block does not match the record — run \`node lab/perf-system/tables.mjs\`\n`);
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
