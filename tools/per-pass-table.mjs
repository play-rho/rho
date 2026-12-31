/**
 * The per-pass owner/status table's generator: the "## The per-pass table"
 * section of spec/internals/optimization-ir.md, rendered from the tree.
 *
 * The table is the record's own face of the optimizer: every module in
 * packages/compiler/src/oir/ — the substrate's form, fold, legalize,
 * looptree and facts; the seven pass drivers and the modules beside them
 * (the facts layer, the vectorizer's shared lane vocabulary) — with its
 * entry function, its home, its role, and the record's owner of its laws. Nothing about the row set is
 * hand-listed: the derivation reads whatever exists when it runs, so a
 * lane that deletes or adds modules in src/oir/ re-derives the table by
 * re-running this script — no row is ever edited by hand.
 *
 * The sources it reads:
 *
 * - the oir directory listing — the module set IS the listing, so a
 *   file's deletion drops its row on the next render and a new file
 *   joins one;
 * - the pipeline wiring (packages/compiler/src/pipeline.ts) — the
 *   descriptors' value imports from ./oir/ name a wired module's entry
 *   functions, and the descriptor chunk whose step site calls a function
 *   names that row's descriptor;
 * - each module's consumers (the oir files' own imports from their
 *   siblings) — a module the registry does not wire names the function
 *   its consumers import; when several functions qualify, the one a
 *   consumer calls at the walked-function boundary (`name(fn …)`) is the
 *   entry; the bail-path adjacency (the nearest call at or after the
 *   consumer's `instanceof OirBail` test) breaks a tie — the decline
 *   path is the driver's own census count site (since Decision 7's
 *   fallback retirement a bail keeps the original body and counts its
 *   reason; no treatment row rides beside a driver);
 * - each module's header block — its first sentence is the row's role,
 *   and an explicit `decision 4, step N` citation in it is cross-checked
 *   against the step list below;
 * - the record's decision-4 step list, encoded here (step 2 constprop,
 *   3 bounds, 4 hoist, 5 strength, 6 unroll, 7 vectorize) — the owner
 *   cell's authority. The encoding never demands a row: a file the map
 *   lacks derives its owner from its header's own citation, then from
 *   the family that imports it; a file nothing derives is a loud error
 *   here, not a silent cell.
 *
 * The section is committed; tools/per-pass-table.test.mjs re-renders it
 * in memory and fails when the page and the sources disagree — a moved,
 * renamed, re-owned or deleted module reds there until the section is
 * re-rendered with
 *
 *   node tools/per-pass-table.mjs
 *
 * or verified without writing with
 *
 *   node tools/per-pass-table.mjs --check
 *
 * (exit 1 on drift).
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));

const OIR_DIR = join(REPO, "packages/compiler/src/oir");
const PIPELINE_SRC = join(REPO, "packages/compiler/src/pipeline.ts");
const SPEC = join(REPO, "spec/internals/optimization-ir.md");

/** The generated section's heading — the splice anchor in the record. */
export const SECTION_HEADING = "## The per-pass table";
/** The heading the section sits above (the placement law's lower bound). */
export const NEXT_HEADING = "## Status";

// ---------------------------------------------------------------------------
// The record's decision-4 step list, encoded here — the owner cell's
// authority, never restated in source comments. Step 1 is the substrate
// itself (the construction, dominance, use-def, the loop tree); its
// modules and decision 2's and 3's carry their own decision labels below.
// ---------------------------------------------------------------------------

const STEP_TITLES = {
  2: "constant propagation and GVN",
  3: "bounds and range elision",
  4: "LICM / hoisting",
  5: "strength reduction",
  6: "unrolling",
  7: "SIMD vectorization",
};

/** The row's owner phrase per module role inside its step. */
const KIND_PHRASE = {
  driver: "the step's driver",
  rewrite: "the step's rewrite",
  vocabulary: "the step's shared lane vocabulary",
};

/**
 * The module owners: basename -> { step, kind } for the decision-4 steps,
 * or { decision, label } for the substrate's own modules. The map is
 * tolerant by law: a file the directory lacks contributes no row (a
 * deletion re-derives the table), and a file the map lacks falls through
 * to its header's own citation and then to the family that imports it.
 */
const MODULE_OWNERS = {
  "form.ts": { decision: 1, label: "decisions 1 and 2 — the structured-SSA form" },
  "looptree.ts": { decision: 1, label: "decision 1 — the loop tree" },
  "cap.ts": { decision: 8, label: "decision 8 — the substrate's per-function budget at the measured-linear range's edge" },
  "legalize.ts": { decision: 2, label: "decision 2 — the materialization to MIR" },
  "facts.ts": { decision: 3, label: "decision 3 — the declared analyses" },
  "borrow.ts": { decision: 3, label: "decision 3 — the declared analyses (the RC elisions riding them)" },
  "constprop.ts": { step: 2, kind: "driver" },
  "fold.ts": { step: 2, kind: "rewrite" },
  "bounds.ts": { step: 3, kind: "driver" },
  "hoist.ts": { step: 4, kind: "driver" },
  "strength.ts": { step: 5, kind: "driver" },
  "unroll.ts": { step: 6, kind: "driver" },
  "vec.ts": { step: 7, kind: "driver" },
  "veclanes.ts": { step: 7, kind: "vocabulary" },
};

/**
 * The entries the derivation cannot name: basename -> the entry function.
 * The facts layer's entry is the face constructor `oirFacts(module …)` — a
 * per-module boundary the walked-FUNCTION heuristic (`name(fn …)`) cannot
 * see, and the RC elisions beside it now value-import the layer's shared
 * role helpers, so the consumer-import heuristic would settle on a walk
 * helper instead of the face. Named here by hand, per the derivation's own
 * escape ("derive it by hand or widen the law").
 */
const ENTRY_OVERRIDES = {
  "facts.ts": "oirFacts",
};

// ---------------------------------------------------------------------------
// The source parses
// ---------------------------------------------------------------------------

/** The oir directory listing, sorted: the module set the table publishes. */
export function oirModulesOf() {
  return readdirSync(OIR_DIR)
    .filter((f) => f.endsWith(".ts"))
    .sort();
}

/** The module's exported functions, in the file's own declaration order. */
function exportFunctionsOf(src) {
  return [...src.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]);
}

/** Value-import names only (an `import type { … }` list never matches). */
function importedNamesOf(importClause) {
  return importClause
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "" && !/^type\s/.test(s));
}

/**
 * The pipeline's wiring: oir base -> the value names pipeline.ts imports
 * from it, and entry function -> the descriptor whose step site calls it.
 * Exported for the drift pin's independent wiring leg.
 */
export function wiringOf() {
  const src = readFileSync(PIPELINE_SRC, "utf8");
  const importsByBase = new Map();
  for (const m of src.matchAll(/import\s*\{([^}]*?)\}\s*from\s*"\.\/oir\/([A-Za-z]+)\.js"/g)) {
    const base = `${m[2]}.ts`;
    const names = importedNamesOf(m[1]);
    const seen = importsByBase.get(base) ?? [];
    importsByBase.set(base, seen.concat(names));
  }
  const arrayStart = src.indexOf("export const PIPELINE_PASSES");
  if (arrayStart === -1) throw new Error("pipeline.ts carries no PIPELINE_PASSES registry");
  const registry = src.slice(arrayStart, src.indexOf("\n];", arrayStart));
  const descriptorOf = new Map();
  for (const chunk of registry.split(/\n  \{\n    name: "/).slice(1)) {
    const name = chunk.slice(0, chunk.indexOf('"'));
    for (const names of importsByBase.values()) {
      for (const fn of names) {
        if (!descriptorOf.has(fn) && new RegExp(`\\b${fn}\\(`).test(chunk)) descriptorOf.set(fn, name);
      }
    }
  }
  return { importsByBase, descriptorOf };
}

/**
 * The oir modules' own wiring of each other: base -> { consumers, names }
 * — who value-imports from this module, and the union of the names they
 * import (type-only lists excluded).
 */
function consumerWiringOf(sources) {
  const consumersByBase = new Map();
  const namesByBase = new Map();
  const nameConsumersByBase = new Map();
  for (const [base, src] of sources) {
    for (const m of src.matchAll(/import\s*\{([^}]*?)\}\s*from\s*"\.\/([A-Za-z]+)\.js"/g)) {
      const target = `${m[2]}.ts`;
      if (!sources.has(target)) continue;
      const names = importedNamesOf(m[1]);
      if (names.length === 0) continue;
      const consumers = consumersByBase.get(target) ?? [];
      if (!consumers.includes(base)) consumers.push(base);
      consumersByBase.set(target, consumers);
      const seen = namesByBase.get(target) ?? new Set();
      for (const n of names) seen.add(n);
      namesByBase.set(target, seen);
      const perName = nameConsumersByBase.get(target) ?? new Map();
      for (const n of names) {
        const set = perName.get(n) ?? new Set();
        set.add(base);
        perName.set(n, set);
      }
      nameConsumersByBase.set(target, perName);
    }
  }
  return { consumersByBase, namesByBase, nameConsumersByBase };
}

/**
 * The distance from the consumer's first `instanceof OirBail` test to the
 * nearest call site of `name` at or after it — Infinity when either is
 * absent. The bail path is the decline path: the driver counts the
 * reason there (Decision 7's retirement removed the treatments that
 * once lived on it).
 */
function bailAdjacencyOf(src, name) {
  const bail = src.match(/instanceof OirBail/);
  if (bail === null) return Infinity;
  const bailLine = src.slice(0, bail.index).split("\n").length;
  let best = Infinity;
  for (const m of src.matchAll(new RegExp(`\\b${name}\\(`, "g"))) {
    const line = src.slice(0, m.index).split("\n").length;
    if (line >= bailLine && line - bailLine < best) best = line - bailLine;
  }
  return best;
}

/**
 * The header block's first sentence — the row's role. A line ending in a
 * colon opens a code example (the vectorizer's shape sketch) and ends
 * the sentence there when no sentence has closed before it; a wrapped
 * path ("…spec/internals/" ending a line) joins without the wrap's
 * space, so the sentence keeps the real path spelling. A sentence ends
 * at ". " — never inside an ellipsis ("… + ... + …" is prose, not a
 * sentence end).
 */
function roleOf(src, base) {
  const block = src.match(/^\/\*\*\n([\s\S]*?)\n[ \t]*\*\//);
  if (block === null) {
    throw new Error(`${base}: the module carries no header comment — its row's role has no source line`);
  }
  const lines = block[1]
    .split("\n")
    .map((line) => line.replace(/^[ \t]*\*[ \t]?/, "").trimEnd())
    .filter((line) => line.trim() !== "");
  let joined = "";
  const sentenceEnd = (text) => {
    let at = 0;
    while ((at = text.indexOf(". ", at)) !== -1) {
      if (text[at - 1] !== "." && text[at + 2] !== ".") return at;
      at += 1;
    }
    return -1;
  };
  for (const line of lines) {
    joined += (joined === "" || joined.endsWith("/") ? "" : " ") + line;
    const cut = sentenceEnd(joined);
    if (cut !== -1) return joined.slice(0, cut + 1);
    if (joined.endsWith(":")) return joined.slice(0, -1);
  }
  if (joined === "") throw new Error(`${base}: the header comment is empty — its row's role has no source line`);
  return joined;
}

// ---------------------------------------------------------------------------
// The row derivation
// ---------------------------------------------------------------------------

/**
 * One row per wired entry function (a home registering two passes — the
 * unroll slot's counting and LCG spellings — carries a row for each), one
 * row per derived entry otherwise. The row: pass cell, home, role, owner,
 * and the record's order key (the substrate's decisions first, then the
 * steps in the record's own order).
 */
export function deriveRows() {
  const listing = oirModulesOf();
  const sources = new Map(listing.map((base) => [base, readFileSync(join(OIR_DIR, base), "utf8")]));
  const { importsByBase, descriptorOf } = wiringOf();
  const { consumersByBase, namesByBase, nameConsumersByBase } = consumerWiringOf(sources);

  // A module's decision-4 step, for the family fallback: the encoded map
  // first, then the header's own citation.
  const stepOfBase = (base) => {
    const mapped = MODULE_OWNERS[base];
    if (mapped?.step !== undefined) return mapped.step;
    const cited = sources.get(base)?.match(/decision 4, step (\d+)/) ?? null;
    return cited === null ? undefined : Number(cited[1]);
  };

  const rows = [];
  for (const base of listing) {
    const src = sources.get(base);
    const exportFns = exportFunctionsOf(src);
    const role = roleOf(src, base);
    const wired = (importsByBase.get(base) ?? []).filter((fn) => exportFns.includes(fn));
    const entries = [];

    if (wired.length > 0) {
      // The registry wires this module: one row per wired entry, in the
      // module's own declaration order.
      for (const fn of exportFns) if (wired.includes(fn)) entries.push(fn);
    } else if (ENTRY_OVERRIDES[base] !== undefined) {
      // The named entry (see the map's comment): the derivation's
      // by-hand escape, held to an exported function like every path.
      const named = ENTRY_OVERRIDES[base];
      if (!exportFns.includes(named)) {
        throw new Error(`${base}: the entry override names "${named}", which the module does not export`);
      }
      entries.push(named);
    } else {
      const imported = [...(namesByBase.get(base) ?? [])].filter((fn) => exportFns.includes(fn));
      if (imported.length === 0) {
        throw new Error(
          `${base}: the pipeline does not wire it and no oir module value-imports a function of it — ` +
            "the table cannot derive its entry",
        );
      }
      let entry;
      if (imported.length === 1) {
        entry = imported[0];
      } else {
        // Several candidates: the walked-function boundary narrows them —
        // the entry is called with the walked function as its first
        // argument (`name(fn …)`).
        const boundary = imported.filter((fn) =>
          [...sources.values()].some((s) => new RegExp(`\\b${fn}\\(fn`).test(s)),
        );
        const pool = boundary.length > 0 ? boundary : imported;
        // Still several: the bail-path adjacency decides — the entry is
        // what the consumer calls at or after its OirBail test (the
        // decline path's own helper).
        let best = Infinity;
        for (const fn of pool) {
          for (const s of sources.values()) {
            const d = bailAdjacencyOf(s, fn);
            if (d < best) {
              best = d;
              entry = fn;
            }
          }
        }
        if (entry === undefined || best === Infinity) {
          // The construction lane: nothing is called on the bail path
          // because the entry is what THROWS the bail — the module's
          // central walk, the function the most consumers import (the
          // form's construction: every driver's try calls it).
          let top = 0;
          for (const fn of pool) {
            const n = (nameConsumersByBase.get(base)?.get(fn) ?? new Set()).size;
            if (n > top) {
              top = n;
              entry = fn;
            } else if (n === top && entry !== undefined) {
              throw new Error(
                `${base}: the candidates ${entry} and ${fn} tie at ${n} consumers — ` +
                  "the entry is ambiguous, derive it by hand or widen the law",
              );
            }
          }
          if (entry === undefined) {
            throw new Error(`${base}: neither the walked-function boundary, a bail-path call nor centrality derives its entry`);
          }
        }
      }
      entries.push(entry);
    }

    // The owner: the encoded step list first (cross-checked against the
    // header's own citation), then the citation, then the family.
    const mapped = MODULE_OWNERS[base];
    let owner;
    if (mapped !== undefined && mapped.step !== undefined) {
      const cited = src.match(/decision 4, step (\d+)/);
      if (cited !== null && Number(cited[1]) !== mapped.step) {
        throw new Error(
          `${base}: the header cites decision 4, step ${cited[1]} but the record's step list owns it step ${mapped.step}`,
        );
      }
      owner = `decision 4, step ${mapped.step} — ${STEP_TITLES[mapped.step]} (${KIND_PHRASE[mapped.kind]})`;
    } else if (mapped !== undefined) {
      owner = mapped.label;
    } else {
      const cited = src.match(/decision 4, step (\d+)/);
      if (cited !== null) {
        owner = `decision 4, step ${cited[1]} — ${STEP_TITLES[Number(cited[1])] ?? `step ${cited[1]}`} (the header's own citation)`;
      } else {
        // The family that imports it: the importing module's own step
        // owns the module beside it (a new law-tables module reads its
        // step from the driver that consumes it).
        const importer = (consumersByBase.get(base) ?? []).find((b) => stepOfBase(b) !== undefined);
        if (importer === undefined) {
          throw new Error(`${base}: neither the record's step list, the header's citation nor an importing family derives its owner`);
        }
        const step = stepOfBase(importer);
        owner = `decision 4, step ${step} — ${STEP_TITLES[step] ?? `step ${step}`} (the family of \`${importer}\`)`;
      }
    }

    const kindRank = { driver: 0, rewrite: 1, treatment: 2 }[mapped?.kind] ?? 3;
    const group = mapped?.decision !== undefined ? 0 : (mapped?.step ?? stepOfBase(base) ?? 8);
    const sub = mapped?.decision ?? 0;
    for (const entry of entries) {
      const descriptor = descriptorOf.get(entry);
      rows.push({
        base,
        entry,
        descriptor,
        role,
        owner,
        order: [group, sub, kindRank, base],
      });
    }
  }
  rows.sort((a, b) =>
    a.order[0] - b.order[0] ||
    a.order[1] - b.order[1] ||
    a.order[2] - b.order[2] ||
    (a.order[3] < b.order[3] ? -1 : a.order[3] > b.order[3] ? 1 : 0),
  );
  return rows;
}

// ---------------------------------------------------------------------------
// The section render and splice
// ---------------------------------------------------------------------------

/** One table row's markdown line, with the cell grammar asserted. */
function rowLine(row) {
  const pass = row.descriptor !== undefined ? `\`${row.descriptor}\` (\`${row.entry}\`)` : `\`${row.entry}\``;
  const cells = [pass, `packages/compiler/src/oir/${row.base}`, row.role, row.owner, "substrate"];
  for (const cell of cells) {
    if (cell.includes("|") || /\n/.test(cell)) {
      throw new Error(`the ${row.base} row's cell carries a table grammar character: ${JSON.stringify(cell)}`);
    }
  }
  return `| ${cells.join(" | ")} |`;
}

/** The whole section as one markdown string, ending in exactly one newline. */
export function renderSection() {
  const rows = deriveRows();
  const lines = [];
  lines.push(SECTION_HEADING);
  lines.push("");
  lines.push(
    "Generated from the source: `tools/per-pass-table.mjs` reads the oir",
    "directory listing (`packages/compiler/src/oir/`), each module's own",
    "header block, the pipeline wiring (`packages/compiler/src/pipeline.ts`'s",
    "value imports and the descriptors' step sites), and the record's",
    "decision-4 step list — the mapping the generator encodes, never a",
    "hand-listed row — and renders this section;",
    "`tools/per-pass-table.test.mjs` re-renders it and holds these bytes to",
    "the sources. The module set is the listing itself: a file deleted from",
    "`src/oir/` drops its row on the next render, a file added joins one,",
    "and a renamed entry re-names its row — re-render with `node",
    "tools/per-pass-table.mjs` (`--check` verifies without writing) and",
    "commit the result; the pin reds until then.",
    "",
    "The columns: the pass is the module's entry function — the descriptor",
    "that wires it named beside it when the registry carries one; a module",
    "the registry does not wire names the function its consumers call at",
    "the walked-function boundary, the bail-path adjacency breaking a tie",
    "(the decline path is the driver's own census count site — Decision 7",
    "retired the treatments that once lived on it). The home is the",
    "file. The role is the header block's own first sentence. The owner is",
    "the record — the decision or the decision-4 step that owns the",
    "module's laws — taken from the generator's encoded step list and",
    "agreed by the module's own header citation where its header states",
    "one. The status is one word for every row, on purpose: decision 6",
    "left the substrate as the pipeline's only engine, and decision 7",
    "retired the last second engine — the per-function MIR treatments —",
    "so every module reads substrate, and `--opt none` runs no optimizing",
    "pass for any row to claim.",
  );
  lines.push("");
  lines.push("| pass | home | role (the file's header) | owner (the record) | status |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const row of rows) lines.push(rowLine(row));
  lines.push("");
  return lines.join("\n");
}

/**
 * The record page with the generated section spliced in: the bytes
 * between the section's heading and the next `## ` heading are replaced
 * (or the section is inserted above `## Status` when the page does not
 * carry it yet). The rest of the page is untouched bytes.
 */
export function spliceSection(markdown) {
  const section = renderSection();
  const start = markdown.indexOf(SECTION_HEADING);
  if (start !== -1) {
    const next = markdown.indexOf("\n## ", start);
    if (next === -1) {
      throw new Error(`${SECTION_HEADING} has no following '## ' heading — the generated section must sit above '${NEXT_HEADING}'`);
    }
    return markdown.slice(0, start) + section + markdown.slice(next);
  }
  const insertAt = markdown.indexOf(`\n${NEXT_HEADING}`);
  if (insertAt === -1) {
    throw new Error(`spec/internals/optimization-ir.md carries neither the generated section nor '${NEXT_HEADING}' to insert it above`);
  }
  return markdown.slice(0, insertAt + 1) + section + "\n" + markdown.slice(insertAt + 1);
}

/**
 * The `--check` answer: does the committed page already carry the bytes
 * the sources render? True when splicing is a no-op — the whole-file
 * comparison, so a stale section, a lost heading or a hand edit inside
 * the generated span all read stale.
 */
export function checkCommitted() {
  const current = readFileSync(SPEC, "utf8");
  const spliced = spliceSection(current);
  if (spliced === current) return { stale: false };
  return {
    stale: true,
    detail:
      `${SPEC} is stale against the sources — rerun \`node tools/per-pass-table.mjs\` ` +
      "(tools/per-pass-table.test.mjs pins the same bytes)",
  };
}

/** Is this module the main module (run directly)? */
function isMain() {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
}

if (isMain()) {
  if (process.argv[2] === "--check") {
    const verdict = checkCommitted();
    if (verdict.stale) {
      console.error(verdict.detail);
      process.exit(1);
    }
    console.log(`${SPEC} matches the sources (${deriveRows().length} per-pass rows)`);
  } else {
    const current = readFileSync(SPEC, "utf8");
    writeFileSync(SPEC, spliceSection(current));
    console.log(`wrote ${SPEC} (${deriveRows().length} per-pass rows)`);
  }
}
