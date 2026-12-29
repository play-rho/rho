/**
 * The substrate pass table's generator: the "The substrate pass table:
 * the oir directory" section of spec/internals/pipeline.md, rendered from
 * the tree. The sources it reads:
 *
 * - the pass registry (`packages/compiler/src/pipeline.ts`) — every
 *   descriptor whose `run` calls a function imported from
 *   `packages/compiler/src/oir/` is a substrate pass, with the registry's
 *   own order as the table's row order (the order is the pipeline);
 * - each wired pass file's header comment — its first sentence is the
 *   row's one-line "what it does". A file may state the line directly
 *   with a structured marker (` * pass-table: <one line>` inside its
 *   header block); a file with neither a header comment nor a marker is
 *   a named error here, so a pass cannot join the directory without the
 *   source line its row renders;
 * - the registry's own inclusion gates, evaluated against the built
 *   `PIPELINE_PASSES` (the same evaluation `tools/pipeline-passes.test.mjs`
 *   performs) for the status cell: the levels the pass runs at, with the
 *   SIMD tier named where the descriptor's `requires` names it.
 *
 * The section is committed; tools/pass-table.test.mjs re-renders it in
 * memory and fails when the file and the sources disagree — add a pass,
 * move a file, re-gate a step or edit a header line, then run
 *
 *   node tools/pass-table.mjs
 *
 * to re-render. The generator cross-checks the parsed names against the
 * built registry and refuses a name the build does not carry, so a stale
 * dist cannot render a table the sources do not state.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));

const PIPELINE_SRC = join(REPO, "packages/compiler/src/pipeline.ts");
const SPEC = join(REPO, "spec/internals/pipeline.md");

/** The generated section's heading — the splice anchor in the spec page. */
export const SECTION_HEADING = "## The substrate pass table: the oir directory";
/** The heading the section sits above (the placement law's lower bound). */
const NEXT_HEADING = "## The optimization levels";

/** The built registry, imported once: the gate evaluator reads the same
 * compiled module the pins read, so the status cell answers what the
 * pipeline actually runs. */
let builtRegistry;
function builtPipelineModule() {
  if (builtRegistry === undefined) {
    builtRegistry = import(pathToFileURL(join(REPO, "packages/compiler/dist/src/pipeline.js")).href);
  }
  return builtRegistry;
}

/**
 * The registry's oir wiring, parsed from the source: one row per (pass,
 * home file) pair, in registry order. A descriptor chunk that calls two
 * imported oir functions contributes two rows; a function imported from
 * `./oir/` but called by no descriptor contributes none (it is support
 * code, not a pass).
 */
export function substratePassesOf() {
  const src = readFileSync(PIPELINE_SRC, "utf8");
  const fnToFile = new Map();
  for (const match of src.matchAll(/^import \{([^}]+)\} from "\.\/oir\/([A-Za-z]+)\.js";$/gm)) {
    for (const name of match[1].split(",").map((s) => s.trim()).filter(Boolean)) {
      fnToFile.set(name, `packages/compiler/src/oir/${match[2]}.ts`);
    }
  }
  const arrayStart = src.indexOf("export const PIPELINE_PASSES");
  if (arrayStart === -1) throw new Error("packages/compiler/src/pipeline.ts carries no PIPELINE_PASSES registry");
  const arrayEnd = src.indexOf("\n];", arrayStart);
  const registry = src.slice(arrayStart, arrayEnd);
  const rows = [];
  for (const chunk of registry.split(/\n  \{\n    name: "/).slice(1)) {
    const name = chunk.slice(0, chunk.indexOf('"'));
    for (const [fn, file] of fnToFile) {
      if (new RegExp(`\\b${fn}\\(`).test(chunk)) rows.push({ name, file });
    }
  }
  if (rows.length === 0) throw new Error("the registry wires no oir pass — the substrate table would be empty");
  return rows;
}

/**
 * The pass file's one-line "what it does": the structured `pass-table:`
 * marker when the header states one, otherwise the header comment's first
 * sentence. A header comment's wrapped path ("spec/internals/" ending a
 * line) joins without the wrap's space, so the sentence keeps the real
 * path spelling.
 */
function whatItDoesOf(file) {
  const src = readFileSync(join(REPO, file), "utf8");
  const marker = src.match(/^[ \t]*\*[ \t]*pass-table:[ \t]*(.+)$/m);
  if (marker !== null) return marker[1].trim();
  const block = src.match(/^\/\*\*\n([\s\S]*?)\n[ \t]*\*\//);
  if (block === null) {
    throw new Error(
      `${file}: the pass file carries no header comment and no \`pass-table:\` marker — ` +
        "add a one-line header (or the marker) so its table row has a source line to render",
    );
  }
  const lines = block[1]
    .split("\n")
    .map((line) => line.replace(/^[ \t]*\*[ \t]?/, "").trim())
    .filter((line) => line !== "");
  let joined = "";
  for (const line of lines) {
    joined += (joined === "" || joined.endsWith("/") ? "" : " ") + line;
  }
  const cut = joined.indexOf(". ");
  return cut === -1 ? joined : joined.slice(0, cut + 1);
}

/**
 * The status cell: the registry's own gate answer, in the table's
 * vocabulary. The switch-bearing gates read the absent defaults exactly
 * as `tools/pipeline-passes.test.mjs` reads them, so a pass gated by an
 * A/B switch spells the switch's cell, never a level's.
 */
function statusCellOf(pass) {
  const features = new Set(["simd"]);
  const speed = { level: "speed", features };
  const size = { level: "size", features };
  const runsSpeed = pass.included ? pass.included(speed) : true;
  const runsSize = pass.included ? pass.included(size) : true;
  const needsSimd = (pass.requires ?? []).includes("simd");
  if (runsSpeed && runsSize) return "runs at every optimizing level";
  if (runsSpeed) return needsSimd ? "runs at the speed level on the SIMD tier" : "runs at the speed level";
  return "runs behind its switch";
}

/** One table row's markdown line, with the cell grammar asserted. */
function rowLine(name, file, what, status) {
  for (const cell of [name, file, what, status]) {
    if (cell.includes("|") || /\n/.test(cell)) {
      throw new Error(`the ${name} row's cell carries a table grammar character: ${JSON.stringify(cell)}`);
    }
  }
  return `| \`${name}\` | \`${file}\` | ${what} | ${status} |`;
}

/** The whole section as one markdown string, ending in exactly one newline. */
export async function renderSubstrateTableSection() {
  const rows = substratePassesOf();
  const { PIPELINE_PASSES } = await builtPipelineModule();
  const distByName = new Map(PIPELINE_PASSES.map((p) => [p.name, p]));
  const seen = new Set();
  const lines = [];
  lines.push(SECTION_HEADING);
  lines.push("");
  lines.push(
    "Generated from the source: `tools/pass-table.mjs` reads the pass registry",
    "(`packages/compiler/src/pipeline.ts`), takes every descriptor whose work",
    "calls into `packages/compiler/src/oir/`, reads each pass file's header",
    "line and the registry's own inclusion gates, and renders this section;",
    "`tools/pass-table.test.mjs` re-renders it and holds these bytes to the",
    "sources — a renamed pass, a moved file, a re-gated step or an edited",
    "header line reds here until the section is re-rendered with",
    "`node tools/pass-table.mjs`. The rows run in the registry's own order,",
    "and the order is the pipeline; a home file registering two passes",
    "carries a row for each. The status cell is the registry's own gate",
    "answer: the levels the pass runs at, with the SIMD tier named where",
    "the descriptor's prerequisites require it.",
  );
  lines.push("");
  lines.push("| pass | home file | what it does | status |");
  lines.push("| --- | --- | --- | --- |");
  for (const { name, file } of rows) {
    if (seen.has(name)) throw new Error(`the registry wires '${name}' twice — the substrate table cannot publish it`);
    seen.add(name);
    const built = distByName.get(name);
    if (built === undefined) {
      throw new Error(
        `the built registry carries no '${name}' — the build is stale relative to ` +
          "packages/compiler/src/pipeline.ts (run pnpm build, then re-render)",
      );
    }
    lines.push(rowLine(name, file, whatItDoesOf(file), statusCellOf(built)));
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * The spec page with the generated section spliced in: the bytes between
 * the section's heading and the next `## ` heading are replaced (or the
 * section is inserted above `## The optimization levels` when the page
 * does not carry it yet). The rest of the page is untouched bytes.
 */
export async function spliceSubstrateSection(markdown) {
  const section = await renderSubstrateTableSection();
  const start = markdown.indexOf(SECTION_HEADING);
  if (start !== -1) {
    const next = markdown.indexOf("\n## ", start);
    if (next === -1) {
      throw new Error(
        `${SECTION_HEADING} has no following '## ' heading — the generated section must sit above '${NEXT_HEADING}'`,
      );
    }
    return markdown.slice(0, start) + section + markdown.slice(next);
  }
  const insertAt = markdown.indexOf(NEXT_HEADING);
  if (insertAt === -1) {
    throw new Error(`spec/internals/pipeline.md carries neither the generated section nor '${NEXT_HEADING}' to insert it above`);
  }
  return markdown.slice(0, insertAt) + section + "\n" + markdown.slice(insertAt);
}

/** Is this module the main module (run directly)? */
function isMain() {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
}

if (isMain()) {
  const current = readFileSync(SPEC, "utf8");
  const spliced = await spliceSubstrateSection(current);
  writeFileSync(SPEC, spliced);
  console.log(`wrote ${SPEC} (${substratePassesOf().length} substrate pass rows)`);
}
