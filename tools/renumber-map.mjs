#!/usr/bin/env node
/**
 * The diagnostics renumbering map — the cleanup audit's Section 1 recluster.
 *
 * Reads the diagnostic registry straight out of
 * `packages/compiler/src/diagnostics.ts` (the same rows
 * `tools/gen-errors-page.mjs` renders, but parsed from the TypeScript source
 * so this tool runs before any build), computes the old->new code mapping
 * from the ordered family table below, and emits two artifacts:
 *
 *   tools/renumber-map.json        the mapping the applier consumes; every
 *                                  key except `$meta` is a registry code and
 *                                  maps to { old, new, family, phase, note }
 *   tools/renumber-map-preview.md  the human-readable diff preview
 *
 * Both artifacts are deterministic and byte-stable (no timestamps, stable
 * ordering), so regenerating them on an unchanged registry is a no-op and
 * `--check` can hold the committed files to a fresh computation:
 *
 *   node tools/renumber-map.mjs                 regenerate the artifacts
 *   node tools/renumber-map.mjs --check         drift guard: exit 0 iff the
 *                                               committed artifacts match a
 *                                               fresh computation
 *   node tools/renumber-map.mjs --narrow-e0206  preview the optional E0206
 *                                               split (stdout only; never
 *                                               touches the committed map)
 *
 * A registry code the family table does not cover (a late-landing code) fails
 * the computation with a named error, which is what makes `--check` the
 * drift guard: the applier refuses to run against a stale committed map.
 *
 * The clustering is DATA — the ordered family table below is the whole plan.
 * The apply pass adjusts order or membership there (plus the KEPT blocks and
 * the warning table) without touching the assignment or rendering logic.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const REGISTRY_REL = "packages/compiler/src/diagnostics.ts";
export const MAP_JSON_REL = "tools/renumber-map.json";
export const MAP_PREVIEW_REL = "tools/renumber-map-preview.md";

// ---------------------------------------------------------------------------
// The locked decisions (cleanup audit Section 1).
// ---------------------------------------------------------------------------

export const DECISIONS = {
  // Cluster order for the E02xx block (phase-of-reporting, then families).
  clusterOrder: [
    "1 driver & imports",
    "2 type core (incl. the export/extern boundary)",
    "3 statements, patterns & data-shape laws",
    "4 calls, inference & generics",
    "5 traits & impls",
    "6 the export surface (attribute, names, privacy, closure boundary)",
    "7 capabilities, features & host gates -> the E03xx block",
    "8 comptime & build",
    "9 link, extern marks, worker, async & real-time",
  ],
  // DECISION LOCKED: cluster 7 moves into the reserved E03xx block so the
  // policy text becomes true — the block already reserves E03xx for
  // capability gates ("a use under a build without the capability, the
  // cfg/features design"), and these six rows are exactly that: the build
  // feature gates (E0213), the panic hook's intrinsic-module-only surface
  // (E0235), the host wasi-tier gate (E0238), the cfg target-arm coverage
  // (E0239), the handle capability law (E0253) and the shared region's
  // threads-tier contract (E0256). E0239 and E0256 join the plan's named
  // trio because they are the same feature/target-tier design.
  e03xxMove: true,
  // DECISION LOCKED: E0001-E0011 (lexer + the phase-wide E0008), E0100
  // (parser) and E0900-E0901 (emit internals) keep their slots. E0008 stays
  // in place and phase-wide; its block note is relabeled by the apply pass.
  keptBlocks: ["E0001-E0011", "E0100", "E0900-E0901"],
  // DECISION (flagged optional by the plan): --narrow-e0206 splits method
  // resolution out of E0206's trait-impl family so unknown-method carries its
  // own code. Default OFF; the committed map is the unsplit map. Applying the
  // flag is a REAL content change (raise-site rewiring), left to the apply
  // pass's decision.
  narrowE0206Flag: "--narrow-e0206 (default OFF)",
};

// ---------------------------------------------------------------------------
// THE FAMILY TABLE — the whole clustering plan, as data.
// Each cluster lists its families in numbering order; each family lists its
// registry codes (old codes) in order. Clusters with block "E03" allocate
// their codes in the capability block instead of E02xx. Family labels must
// match the registry rows' own `family` fields (buildMap cross-checks).
// ---------------------------------------------------------------------------

export function familyTable({ narrowE0206 = false } = {}) {
  return [
    {
      id: 1,
      title: "driver & imports",
      block: "E02",
      rationale:
        "the project driver's import/module-name laws, plus the checker's module-path law (checker-level module rules)",
      families: [
        { family: "modules & paths", codes: ["E0209"] },
        { family: "import paths & module names", codes: ["E0210"] },
        { family: "unresolved imports", codes: ["E0211"] },
        { family: "ambiguous imports", codes: ["E0212"] },
        { family: "import file spellings", codes: ["E0224"] },
      ],
    },
    {
      id: 2,
      title: "type core (incl. the export/extern boundary)",
      block: "E02",
      rationale:
        "the checker's fallback voice first, then the two ABI boundaries, then the literal-fit law",
      families: [
        { family: "types & bindings (fallback)", codes: ["E0200"] },
        { family: "export boundary", codes: ["E0201"] },
        { family: "extern boundary", codes: ["E0202"] },
        { family: "float literal fit", codes: ["E0234"] },
      ],
    },
    {
      id: 3,
      title: "statements, patterns & data-shape laws",
      block: "E02",
      rationale:
        "statement-level laws first, then the naming laws, then the representation laws — the Map/Set key law sits directly beside the placement laws that cite it",
      families: [
        { family: "deferred init", codes: ["E0203"] },
        { family: "match & patterns", codes: ["E0204"] },
        { family: "top-level constants", codes: ["E0217"] },
        { family: "the one mutability law (writes through a binding)", codes: ["E0218"] },
        { family: "Map/Set key types", codes: ["E0231"] },
        { family: "value-type placements", codes: ["E0214"] },
        { family: "fixed-array indexing", codes: ["E0215"] },
        { family: "slice laws", codes: ["E0216"] },
        { family: "inline enums", codes: ["E0223"] },
      ],
    },
    {
      id: 4,
      title: "calls, inference & generics",
      block: "E02",
      rationale:
        "calls, then inference, then the explicit type-argument and generic-declaration forms, then the closure voices, then the type-less construction family",
      families: [
        { family: "calls & overloads", codes: ["E0205"] },
        { family: "type inference", codes: ["E0207"] },
        { family: "explicit type arguments", codes: ["E0220"] },
        { family: "generic declarations & methods", codes: ["E0229"] },
        { family: "closure inference", codes: ["E0230"] },
        { family: "closures & captures", codes: ["E0208"] },
        { family: "collection construction without type information", codes: ["E0232"] },
      ],
    },
    {
      id: 5,
      title: "traits & impls",
      block: "E02",
      rationale:
        "the umbrella family first, then the impl-header laws (conversion, drop), membership, associated members and ownership",
      families: [
        {
          family: "traits, impls & methods",
          codes: ["E0206"],
          narrowNote:
            "with --narrow-e0206 this row narrows to trait/impl conformance and method resolution takes the next family's own code",
        },
        // With the flag ON, method resolution takes its own family slot (and
        // code) directly after the narrowed trait-impl family.
        ...(narrowE0206
          ? [
              {
                family: "method resolution",
                codes: [],
                added:
                  "unknown-method split out of E0206's trait-impl family (the plan's optional content change; every existing E0206 raise site must be re-judged by the apply pass)",
              },
            ]
          : []),
        { family: "the conversion impls (From, TryFrom)", codes: ["E0219"] },
        { family: "the drop hook (`impl Drop`)", codes: ["E0221"] },
        { family: "trait impl membership", codes: ["E0222"] },
        { family: "associated types and consts", codes: ["E0236"] },
        { family: "impl ownership & extension methods", codes: ["E0237"] },
      ],
    },
    {
      id: 6,
      title: "the export surface (attribute, names, privacy, closure boundary)",
      block: "E02",
      rationale:
        "the #[export] mark, the JS-name collisions, then the two export-closure walks (E0201's boundary contract stays in cluster 2)",
      families: [
        { family: "the #[export] attribute", codes: ["E0225"] },
        { family: "export names", codes: ["E0226"] },
        { family: "the export closure (privacy)", codes: ["E0227"] },
        { family: "the export closure (the boundary)", codes: ["E0228"] },
      ],
    },
    {
      id: 7,
      title: "capabilities, features & host gates",
      block: "E03",
      rationale:
        "DECISION LOCKED — these codes move into the reserved E03xx block so the policy text becomes true: the block already reserves E03xx for capability gates (the cfg/features design) and these rows are exactly that",
      families: [
        { family: "build feature gates", codes: ["E0213"] },
        { family: "the panic hook's registration surface", codes: ["E0235"] },
        { family: "the host surface's wasi-tier gate", codes: ["E0238"] },
        { family: "target arm coverage", codes: ["E0239"] },
        { family: "the handle capability law", codes: ["E0253"] },
        { family: "the shared region's build contract", codes: ["E0256"] },
      ],
    },
    {
      id: 8,
      title: "comptime & build",
      block: "E02",
      rationale:
        "build-time overrides, the comptime evaluation law, and the compile-time value questions (const generics, layout constants)",
      families: [
        { family: "build-time constant overrides", codes: ["E0233"] },
        { family: "the comptime evaluation law", codes: ["E0240"] },
        { family: "const generic arguments", codes: ["E0244"] },
        { family: "the layout constants (sizeOf / alignOf / offsetOf)", codes: ["E0251"] },
      ],
    },
    {
      id: 9,
      title: "link, extern marks, worker, async & real-time",
      block: "E02",
      rationale:
        "the binary-link families first, then the real-time proof, the throws-extern trio, the fn-value invoke surface, the worker and extern-class laws, and the async marks",
      families: [
        { family: "binary dependency link surfaces", codes: ["E0241"] },
        { family: "[lib.instantiate] instantiation lists", codes: ["E0242"] },
        { family: "the link door boundary", codes: ["E0243"] },
        { family: "the real-time allocation law", codes: ["E0245"] },
        { family: "the throws extern's Result wrap", codes: ["E0246"] },
        { family: "the throws extern (the optional dispatch)", codes: ["E0247"] },
        { family: "the throws extern (the unit return)", codes: ["E0248"] },
        { family: "the fn-value boundary", codes: ["E0249"] },
        { family: "the fn invoke set", codes: ["E0250"] },
        { family: "the worker export's module law", codes: ["E0252"] },
        { family: "the extern class member law", codes: ["E0254"] },
        { family: "the async marks' laws", codes: ["E0255"] },
      ],
    },
  ];
}

/** Blocks whose codes keep their slots outright (the plan pins these). */
export const KEPT = [
  {
    block: "E00",
    title: "lexer (+ the phase-wide E0008 truncation note)",
    codes: [
      "E0001", "E0002", "E0003", "E0004", "E0005", "E0006", "E0007", "E0008",
      "E0009", "E0010", "E0011",
    ],
    note:
      "kept: the lexer block keeps its slots; E0008 stays in place and phase-wide (the apply pass relabels the block note)",
  },
  { block: "E01", title: "parser", codes: ["E0100"], note: "kept: the parser's one code keeps its slot" },
  {
    block: "E09",
    title: "emit internals",
    codes: ["E0900", "E0901"],
    note: "kept: the internal emit codes keep their slots",
  },
];

/**
 * The W02xx re-voicing, as data: checker warnings first, then the doc/style
 * lints, then the language server's lints, then the driver's — families in
 * numbering order inside each voice.
 */
export function warningTable() {
  return [
    {
      id: "W1",
      title: "checker warnings (the type checker's voice)",
      families: [
        { family: "warnings (fallback)", codes: ["W0200"] },
        { family: "naming style", codes: ["W0201"] },
        { family: "struct reference cycles", codes: ["W0206"] },
        { family: "redundant widening casts", codes: ["W0211"] },
        { family: "unknown build-time overrides", codes: ["W0213"] },
        { family: "the worker export's discarded output", codes: ["W0215"] },
        { family: "unawaited futures", codes: ["W0216"] },
        { family: "redundant qualified constructors", codes: ["W0217"] },
      ],
    },
    {
      id: "W2",
      title: "doc & style lints (the lint command's voice)",
      families: [
        { family: "missing doc paragraphs", codes: ["W0207"] },
        { family: "module example coverage", codes: ["W0208"] },
        { family: "manual index loops", codes: ["W0209"] },
        { family: "manual unwrap-or matches", codes: ["W0212"] },
      ],
    },
    {
      id: "W3",
      title: "server lints (the language server's voice)",
      families: [
        { family: "camelCase law", codes: ["W0202"] },
        { family: "discarded statement values", codes: ["W0203"] },
        { family: "float equality", codes: ["W0204"] },
        { family: "reference cycles", codes: ["W0205"] },
        { family: "oversized document", codes: ["W0214"] },
      ],
    },
    {
      id: "W4",
      title: "driver lints (the project driver's voice)",
      families: [{ family: "module shadowing", codes: ["W0210"] }],
    },
  ];
}

// ---------------------------------------------------------------------------
// Registry parsing (source-level, no build needed).
// ---------------------------------------------------------------------------

/**
 * Parse the DIAGNOSTIC_CODES rows out of the registry source. Returns one
 * record per row: { code, name, phase, family, start, end, text } where
 * start/end delimit the row's object literal in `text` (the applier uses the
 * spans to re-sort the array).
 */
export function parseRegistryRows(text) {
  const marker = "export const DIAGNOSTIC_CODES";
  const markerAt = text.indexOf(marker);
  if (markerAt === -1) throw new Error(`registry marker not found in ${REGISTRY_REL}`);
  // The declaration line reads `... = [` — anchor on the assignment's bracket,
  // not the `[` of the `DiagnosticCodeInfo[]` type annotation.
  const declLineEnd = text.indexOf("\n", markerAt);
  const arrayOpen = text.indexOf("[", Math.max(text.lastIndexOf("=", declLineEnd), markerAt));
  if (arrayOpen === -1) throw new Error("DIAGNOSTIC_CODES array opening bracket not found");

  const rows = [];
  let depth = 1; // inside the array's `[`
  let rowStart = -1;
  let inString = null;
  let i = arrayOpen + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (inString !== null) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === inString) inString = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inString = ch;
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? text.length : close + 2;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      depth += 1;
      if (ch === "{" && depth === 2 && rowStart === -1) rowStart = i;
      i += 1;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      depth -= 1;
      if (ch === "}" && depth === 1 && rowStart !== -1) {
        const rowText = text.slice(rowStart, i + 1);
        const code = rowField(rowText, "code");
        if (code === undefined) {
          throw new Error(`a DIAGNOSTIC_CODES row carries no code literal: ${rowText.slice(0, 80)}…`);
        }
        rows.push({
          code,
          name: rowField(rowText, "name") ?? "",
          phase: rowField(rowText, "phase") ?? "",
          family: rowField(rowText, "family") ?? "",
          start: rowStart,
          end: i + 1,
          text: rowText,
        });
        rowStart = -1;
      }
      if (depth === 0) break;
      i += 1;
      continue;
    }
    i += 1;
  }
  if (depth !== 0) throw new Error("DIAGNOSTIC_CODES array has no closing bracket");
  if (rows.length === 0) throw new Error("no registry rows parsed");
  return rows;
}

/** One 4-space-indented string field of a registry row (`code`, `name`, …). */
function rowField(rowText, field) {
  const m = rowText.match(new RegExp(`^    ${field}: "((?:[^"\\\\]|\\\\.)*)"`, "m"));
  return m === undefined ? undefined : m[1];
}

/** Parse DIAGNOSTIC_BLOCKS (prefix, reserved, next) for the preview/meta. */
export function parseBlocks(text) {
  const marker = "export const DIAGNOSTIC_BLOCKS";
  const markerAt = text.indexOf(marker);
  if (markerAt === -1) throw new Error("DIAGNOSTIC_BLOCKS not found");
  const start = text.indexOf("[", markerAt);
  const end = text.indexOf("];", start);
  const slice = text.slice(start, end);
  const re = /\{\s*prefix: "([EW]\d{2})"/g;
  const positions = [];
  let match;
  while ((match = re.exec(slice)) !== null) positions.push({ prefix: match[1], at: match.index });
  const blocks = [];
  for (let k = 0; k < positions.length; k++) {
    const upto = k + 1 < positions.length ? positions[k + 1].at : slice.length;
    const seg = slice.slice(positions[k].at, upto);
    const next = seg.match(/next: "([EW]\d{4})"/);
    blocks.push({
      prefix: positions[k].prefix,
      reserved: /\breserved: true\b/.test(seg),
      next: next === null ? undefined : next[1],
    });
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Map construction.
// ---------------------------------------------------------------------------

const codeOf = (prefix, n) => `${prefix}${String(n).padStart(3, "0")}`;

/**
 * Compute the whole mapping from the family table against parsed registry
 * rows. Throws (with a named error) on any drift: a registry code the table
 * does not cover, a table code the registry does not allocate, a family
 * label that no longer matches its row, duplicate assignments, or a block
 * that is not contiguous ascending.
 *
 * Returns { entries, addedFamilies, blocksAfter, counts, narrowE0206 } where
 * entries is the list of { old, new, family, phase, note, clusterLabel,
 * order } (one per registry code, sorted by old code; clusterLabel/order are
 * rendering metadata the committed JSON does not carry) and addedFamilies
 * carries the flag-ON families that take a fresh code with no old row.
 */
export function buildMap(registryRows, { narrowE0206 = false } = {}) {
  const byCode = new Map(registryRows.map((r) => [r.code, r]));

  const entries = [];
  const addedFamilies = [];
  const claimSeen = new Map();
  const claim = (newCode, holder) => {
    const prev = claimSeen.get(newCode);
    if (prev !== undefined) {
      throw new Error(`collision: ${prev} and ${holder} both map to ${newCode}`);
    }
    claimSeen.set(newCode, holder);
  };

  let order = 0;
  const push = ({ oldCode, newCode, clusterLabel, note }) => {
    const row = byCode.get(oldCode);
    if (row === undefined) {
      throw new Error(`the family table names ${oldCode} but the registry does not allocate it`);
    }
    claim(newCode, oldCode);
    entries.push({
      old: oldCode,
      new: newCode,
      family: row.family,
      phase: row.phase,
      note,
      clusterLabel,
      order: order++,
    });
  };

  let e02 = 200;
  let e03 = 300;
  let w02 = 200;
  const nextCode = (block) =>
    block === "E03" ? codeOf("E0", e03++) : block === "W02" ? codeOf("W0", w02++) : codeOf("E0", e02++);

  // Kept blocks first (identity rows).
  for (const kept of KEPT) {
    for (const code of kept.codes) {
      if (!byCode.has(code)) {
        throw new Error(`the KEPT table names ${code} but the registry does not allocate it`);
      }
      push({ oldCode: code, newCode: code, clusterLabel: "kept", note: kept.note });
    }
  }

  const assignCluster = (cluster) => {
    const clusterLabel =
      cluster.block === "W02" ? `${cluster.id}. ${cluster.title}` : `${cluster.id}. ${cluster.title}`;
    const families = cluster.families;
    families.forEach((fam, famIndex) => {
      if (fam.added !== undefined) {
        const newCode = nextCode(cluster.block);
        claim(newCode, `(new family) ${fam.family}`);
        addedFamilies.push({ new: newCode, cluster: cluster.title, family: fam.family, note: fam.added });
        return;
      }
      fam.codes.forEach((oldCode, codeIndex) => {
        const newCode = nextCode(cluster.block);
        const position =
          `${clusterLabel}, family ${famIndex + 1} of ${families.length} (${fam.family}), slot ${codeIndex + 1}`;
        const note =
          newCode === oldCode
            ? `slot unchanged — ${position}`
            : cluster.block === "E03"
              ? `capability/features/host gate moved into the reserved E03xx block — ${position}`
              : `reclustered — ${position}`;
        push({ oldCode, newCode, clusterLabel, note });
      });
    });
  };

  for (const cluster of familyTable({ narrowE0206 })) assignCluster(cluster);
  for (const voice of warningTable()) {
    assignCluster({ id: voice.id, title: voice.title, block: "W02", families: voice.families });
  }

  // Completeness: every registry code assigned exactly once.
  const olds = entries.map((e) => e.old);
  if (new Set(olds).size !== olds.length) {
    const dupes = olds.filter((c, k) => olds.indexOf(c) !== k);
    throw new Error(`family table assigns these codes twice: ${[...new Set(dupes)].join(", ")}`);
  }
  const covered = new Set(olds);
  const missing = registryRows.filter((r) => !covered.has(r.code)).map((r) => r.code);
  if (missing.length > 0) {
    throw new Error(
      `registry codes not covered by the family table (add them — this is the late-landing drift guard): ${missing.join(", ")}`,
    );
  }

  // Family labels must match the registry rows' own wording.
  const labelMismatch = [];
  for (const table of [...familyTable({ narrowE0206 }), ...warningTable()]) {
    for (const fam of table.families) {
      for (const code of fam.codes ?? []) {
        const row = byCode.get(code);
        if (row !== undefined && row.family !== fam.family) {
          labelMismatch.push(`${code}: table says "${fam.family}", registry says "${row.family}"`);
        }
      }
    }
  }
  if (labelMismatch.length > 0) {
    throw new Error(`family labels drifted from the registry rows:\n  ${labelMismatch.join("\n  ")}`);
  }

  // Block contiguity: each allocated run must be gap-free ascending (the
  // added-families codes count into their run even though no old row maps
  // to them).
  const newCodes = [...entries.map((e) => e.new), ...addedFamilies.map((f) => f.new)].sort();
  const blockRuns = [
    { prefix: "E02", codes: newCodes.filter((c) => /^E02/.test(c)) },
    { prefix: "E03", codes: newCodes.filter((c) => /^E03/.test(c)) },
    { prefix: "W02", codes: newCodes.filter((c) => /^W02/.test(c)) },
  ];
  for (const run of blockRuns) {
    const nums = run.codes.map((c) => Number(c.slice(1)));
    for (let k = 1; k < nums.length; k++) {
      if (nums[k] !== nums[k - 1] + 1) {
        throw new Error(`${run.prefix} run is not contiguous: ${run.codes[k - 1]} -> ${run.codes[k]}`);
      }
    }
    if (nums.length > 0 && nums[0] !== Number(`${run.prefix.slice(1)}00`)) {
      throw new Error(`${run.prefix} run must start at ${run.prefix.slice(1)}00, got ${run.codes[0]}`);
    }
  }

  // Within-family ascending: family order and code order agree with the new
  // numbers by construction; assert it anyway (the test pins the same law).
  for (const table of [...familyTable({ narrowE0206 }), ...warningTable()]) {
    for (const fam of table.families) {
      const news = fam.codes.map((old) => entries.find((e) => e.old === old).new);
      for (let k = 1; k < news.length; k++) {
        if (Number(news[k].slice(1)) <= Number(news[k - 1].slice(1))) {
          throw new Error(`family "${fam.family}" is not ascending: ${news[k - 1]} -> ${news[k]}`);
        }
      }
    }
  }

  const blocksAfter = {
    E02: { next: codeOf("E0", e02) },
    E03: { next: codeOf("E0", e03), wasReserved: true },
    W02: { next: codeOf("W0", w02) },
  };

  const moved = entries.filter((e) => e.old !== e.new).length;
  return {
    entries: entries.sort((a, b) => (a.old < b.old ? -1 : a.old > b.old ? 1 : 0)),
    addedFamilies,
    blocksAfter,
    counts: {
      codes: entries.length,
      moved,
      unchanged: entries.length - moved,
      registryRows: registryRows.length,
      addedFamilies: addedFamilies.length,
    },
    narrowE0206,
  };
}

// ---------------------------------------------------------------------------
// Artifact rendering (deterministic, byte-stable).
// ---------------------------------------------------------------------------

/** The committed JSON: { "$meta": ..., "<old>": { old, new, family, phase, note } }. */
export function renderMapJson(result) {
  const meta = {
    tool: "tools/renumber-map.mjs",
    registry: REGISTRY_REL,
    narrowE0206: result.narrowE0206,
    decisions: DECISIONS,
    blocksAfter: result.blocksAfter,
    counts: result.counts,
    addedFamilies: result.addedFamilies,
    shape: "every other key is a registry code (the old code) mapping to { old, new, family, phase, note }",
  };
  const body = {};
  for (const e of result.entries) {
    body[e.old] = { old: e.old, new: e.new, family: e.family, phase: e.phase, note: e.note };
  }
  return `${JSON.stringify({ $meta: meta, ...body }, null, 2)}\n`;
}

/** One grouped markdown table: a heading from the group's code range, then rows. */
function previewGroup(out, label, group) {
  const news = group.map((e) => e.new).sort();
  const range =
    group.length === 1 ? news[0] : `${news[0]}-${news[news.length - 1]} (${group.length} codes)`;
  out.push(`### ${label} — ${range}`);
  out.push("");
  out.push("| old | new | family | phase |");
  out.push("|---|---|---|---|");
  for (const e of group) out.push(`| ${e.old} | ${e.new} | ${e.family} | ${e.phase} |`);
  out.push("");
}

/** The human-readable diff preview (checked in beside the JSON). */
export function renderPreview(result) {
  const out = [];
  out.push("<!-- Generated by tools/renumber-map.mjs — do not edit by hand.");
  out.push("     Regenerate: node tools/renumber-map.mjs");
  out.push("     Drift guard: node tools/renumber-map.mjs --check -->");
  out.push("");
  out.push("# Diagnostics renumbering map — the cleanup audit's recluster");
  out.push("");
  const c = result.counts;
  out.push(
    `The registry keeps ${c.registryRows} codes: ${c.moved} move, ${c.unchanged} keep their slot.` +
      (result.addedFamilies.length > 0
        ? ` The --narrow-e0206 split adds ${result.addedFamilies.length} fresh family code(s).`
        : ""),
  );
  out.push("");
  const codesWithPrefix = (prefix) =>
    result.entries.map((e) => e.new).filter((n) => n.startsWith(prefix)).sort();
  const e02 = codesWithPrefix("E02");
  const e03 = codesWithPrefix("E03");
  const w02 = codesWithPrefix("W02");
  out.push(
    "Blocks after the renumber: `E0001`-`E0011`, `E0100`, `E0900`-`E0901` kept;" +
      ` \`E02xx\` runs \`${e02[0]}\`-\`${e02[e02.length - 1]}\` (next \`${result.blocksAfter.E02.next}\`);` +
      " the capability/features/host gates move into the reserved `E03xx` block, now" +
      ` \`${e03[0]}\`-\`${e03[e03.length - 1]}\` (next \`${result.blocksAfter.E03.next}\`);` +
      ` \`W02xx\` re-voices in place, \`W0200\`-\`${w02[w02.length - 1]}\` (next \`${result.blocksAfter.W02.next}\`).`,
  );
  out.push("");
  out.push("## Locked decisions");
  out.push("");
  for (const line of DECISIONS.clusterOrder) out.push(`- E02xx cluster order: ${line}.`);
  out.push(
    "- Cluster 7 moves into the reserved E03xx block (the policy text already reserves E03xx for capability gates; E0239 and E0256 join the plan's named trio E0213/E0238/E0253 because they are the same feature/target-tier design).",
  );
  out.push(
    "- E0001-E0011, E0100, E0900-E0901 keep their slots; E0008 stays in place (block note relabeled by the apply pass).",
  );
  out.push(
    "- The optional E0206 split (unknown-method its own family) rides --narrow-e0206, default OFF; the committed map is the unsplit map.",
  );
  out.push("");
  out.push("## Error codes — the clusters");
  out.push("");
  const eEntries = result.entries
    .filter((e) => /^E/.test(e.old) && e.clusterLabel !== "kept")
    .sort((a, b) => a.order - b.order);
  let current = null;
  let group = [];
  for (const e of eEntries) {
    if (e.clusterLabel !== current) {
      if (group.length > 0) previewGroup(out, current, group);
      current = e.clusterLabel;
      group = [];
    }
    group.push(e);
  }
  if (group.length > 0) previewGroup(out, current, group);
  out.push("## Warning codes — by voice");
  out.push("");
  const wEntries = result.entries
    .filter((e) => /^W/.test(e.old))
    .sort((a, b) => a.order - b.order);
  current = null;
  group = [];
  for (const e of wEntries) {
    if (e.clusterLabel !== current) {
      if (group.length > 0) previewGroup(out, current, group);
      current = e.clusterLabel;
      group = [];
    }
    group.push(e);
  }
  if (group.length > 0) previewGroup(out, current, group);
  out.push("## Kept blocks");
  out.push("");
  for (const e of result.entries.filter((x) => x.note.startsWith("kept:"))) {
    out.push(`- ${e.old} stays ${e.new} — ${e.note.replace(/^kept: /, "")}`);
  }
  out.push("");
  if (result.addedFamilies.length > 0) {
    out.push("## Families added by the map (no old code)");
    out.push("");
    for (const fam of result.addedFamilies) {
      out.push(`- \`${fam.new}\` — ${fam.cluster} / ${fam.family}: ${fam.note}`);
    }
    out.push("");
  }
  out.push("## The optional E0206 split (--narrow-e0206, default OFF)");
  out.push("");
  const narrow = buildMapFromRegistry({ narrowE0206: true });
  const narrowCluster5 = narrow.entries
    .filter((e) => e.clusterLabel !== "kept" && /^E/.test(e.old))
    .filter((e) => e.clusterLabel.startsWith("5."))
    .sort((a, b) => a.order - b.order)
    .map((e) => `${e.old}->${e.new}`);
  const narrowAdded = narrow.addedFamilies.map((f) => `${f.family}=${f.new}`);
  const narrowTrait = narrow.entries.find((e) => e.old === "E0206");
  out.push(
    `With the flag the traits & impls cluster numbers ${narrowCluster5.join(", ")}` +
      ` plus the added family ${narrowAdded.join(", ")}: E0206 narrows to trait/impl conformance` +
      ` (new ${narrowTrait === undefined ? "?" : narrowTrait.new}) and method resolution takes the fresh` +
      ` ${narrow.addedFamilies[0] === undefined ? "?" : narrow.addedFamilies[0].new}.` +
      " Every later cluster shifts by one; the committed map stays the unsplit map, and applying the" +
      " split is a real content change (raise-site rewiring) the apply pass decides.",
  );
  out.push("");
  return out.join("\n");
}

/** Convenience for callers that start from the registry file itself. */
export function buildMapFromRegistry({ narrowE0206 = false, text } = {}) {
  const source = text ?? readFileSync(`${REPO_ROOT}/${REGISTRY_REL}`, "utf8");
  return buildMap(parseRegistryRows(source), { narrowE0206 });
}

// ---------------------------------------------------------------------------
// CLI.
// ---------------------------------------------------------------------------

/**
 * The drift-guard comparison, as a pure function (the test pins its teeth
 * without touching the committed files): ok iff both artifacts match a fresh
 * computation byte-for-byte; otherwise the first differing artifact and line.
 */
export function compareArtifacts(currentJson, currentPreview, json, preview) {
  if (currentJson === json && currentPreview === preview) {
    return { ok: true };
  }
  const label = currentJson !== json ? MAP_JSON_REL : MAP_PREVIEW_REL;
  const committed = (currentJson !== json ? currentJson : currentPreview).split("\n");
  const fresh = (currentJson !== json ? json : preview).split("\n");
  let line;
  let committedLine;
  let freshLine;
  for (let k = 0; k < Math.max(committed.length, fresh.length); k++) {
    if (committed[k] !== fresh[k]) {
      line = k + 1;
      committedLine = committed[k] ?? "(absent)";
      freshLine = fresh[k] ?? "(absent)";
      break;
    }
  }
  return { ok: false, label, line, committedLine, freshLine };
}

export function main(argv = process.argv.slice(2)) {
  const check = argv.includes("--check");
  const narrow = argv.includes("--narrow-e0206");
  if (check && narrow) {
    console.error(
      "--check compares the committed (unsplit) map; do not combine it with --narrow-e0206.",
    );
    return 2;
  }

  if (narrow) {
    const result = buildMapFromRegistry({ narrowE0206: true });
    process.stdout.write(renderPreview(result));
    return 0;
  }

  const result = buildMapFromRegistry({});
  const json = renderMapJson(result);
  const preview = renderPreview(result);

  if (check) {
    const currentJson = readFileSync(`${REPO_ROOT}/${MAP_JSON_REL}`, "utf8");
    const currentPreview = readFileSync(`${REPO_ROOT}/${MAP_PREVIEW_REL}`, "utf8");
    const verdict = compareArtifacts(currentJson, currentPreview, json, preview);
    if (verdict.ok) {
      console.log(
        `ok: ${MAP_JSON_REL} and ${MAP_PREVIEW_REL} match a fresh computation ` +
          `(${result.counts.registryRows} registry codes, ${result.counts.moved} moved, ` +
          `${result.counts.unchanged} kept)`,
      );
      return 0;
    }
    console.error(
      `drift: the committed map differs from a fresh computation — a code landed or the table moved. ` +
        `Regenerate: node tools/renumber-map.mjs (then review the preview and commit).`,
    );
    console.error(`first differing line in ${verdict.label}:`);
    console.error(`  line ${verdict.line}`);
    console.error(`  committed: ${verdict.committedLine}`);
    console.error(`  fresh:     ${verdict.freshLine}`);
    return 1;
  }

  writeFileSync(`${REPO_ROOT}/${MAP_JSON_REL}`, json);
  writeFileSync(`${REPO_ROOT}/${MAP_PREVIEW_REL}`, preview);
  console.log(
    `wrote ${MAP_JSON_REL} and ${MAP_PREVIEW_REL}: ${result.counts.registryRows} registry codes, ` +
      `${result.counts.moved} moved, ${result.counts.unchanged} kept` +
      (result.addedFamilies.length > 0 ? `, ${result.addedFamilies.length} added family(ies)` : ""),
  );
  const codesWithPrefix = (prefix) =>
    result.entries.map((e) => e.new).filter((n) => n.startsWith(prefix)).sort();
  const e02 = codesWithPrefix("E02");
  const e03 = codesWithPrefix("E03");
  const w02 = codesWithPrefix("W02");
  console.log(
    `blocks after: E02xx through ${e02[e02.length - 1]} (next ${result.blocksAfter.E02.next}), ` +
      `E03xx ${e03[0]}-${e03[e03.length - 1]} (next ${result.blocksAfter.E03.next}), ` +
      `W02xx through ${w02[w02.length - 1]} (next ${result.blocksAfter.W02.next})`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
