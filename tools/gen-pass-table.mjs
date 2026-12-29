/**
 * The substrate pass table's generator: the "The substrate pass table:
 * the oir directory" section of spec/internals/pipeline.md, rendered from
 * the tree. The sources it reads:
 *
 * - the pass registry (`packages/compiler/src/pipeline.ts`) — every
 *   descriptor whose `run` calls a function imported from
 *   `packages/compiler/src/oir/` is a substrate pass, with the registry's
 *   own order as the table's row order (the order is the pipeline, and
 *   the row's `step` cell is that position); a descriptor chunk's
 *   `consumes` field names the row's declared analyses and the chunk's
 *   `oir/mir*.ts` mention names its per-function MIR bail treatment;
 * - the facts layer (`packages/compiler/src/oir/facts.ts`) — the exported
 *   query functions and the `OirFacts` face's methods are the query
 *   vocabulary; the `reads facts` cell names the queries the pass file
 *   actually calls, so a pass that starts consuming a fact joins the
 *   cell on the next render;
 * - each wired pass file's header comment — its first sentence is the
 *   row's one-line "what it does". A file may state the line directly
 *   with a structured marker (` * pass-table: <one line>` inside its
 *   header block); a file with neither a header comment nor a marker is
 *   a named error here, so a pass cannot join the directory without the
 *   source line its row renders;
 * - the registry's own inclusion gates, evaluated against the built
 *   `PIPELINE_PASSES` (the same evaluation `tools/pipeline-passes.test.mjs`
 *   performs) for the status cell's level clause: the levels the pass
 *   runs at, with the SIMD tier named where the descriptor's `requires`
 *   names it.
 *
 * The section is committed; tools/pass-table.test.mjs re-renders it in
 * memory and fails when the file and the sources disagree — add a pass,
 * move a file, re-gate a step, consume a fact or edit a header line,
 * then run
 *
 *   node tools/gen-pass-table.mjs
 *
 * to re-render, or
 *
 *   node tools/gen-pass-table.mjs --check
 *
 * to verify the committed bytes without writing (exit 1 on drift). The
 * generator cross-checks the parsed names against the built registry and
 * refuses a name the build does not carry, so a stale dist cannot render
 * a table the sources do not state.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));

const PIPELINE_SRC = join(REPO, "packages/compiler/src/pipeline.ts");
const FACTS_SRC = join(REPO, "packages/compiler/src/oir/facts.ts");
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
 * The facts layer's query vocabulary, parsed from facts.ts itself: the
 * exported query functions plus the `OirFacts` face's method names, in
 * the file's own order (the cell keeps that order, so a query renamed in
 * facts.ts re-orders the cells with it).
 */
export function factsQueriesOf() {
  const src = readFileSync(FACTS_SRC, "utf8");
  const names = [];
  const push = (name, at) => {
    if (!names.some((q) => q.name === name)) names.push({ name, at });
  };
  for (const match of src.matchAll(/^export function (\w+)/gm)) push(match[1], match.index);
  const faceStart = src.indexOf("export interface OirFacts {");
  if (faceStart === -1) throw new Error("facts.ts carries no OirFacts face — the reads-facts vocabulary has no source");
  const face = src.slice(faceStart, src.indexOf("\n}", faceStart));
  for (const match of face.matchAll(/^ {2}(\w+)\(/gm)) push(match[1], faceStart + match.index);
  if (names.length === 0) throw new Error("facts.ts parses to no query names — the reads-facts column would be blind");
  return names.sort((a, b) => a.at - b.at).map((q) => q.name);
}

/**
 * The registry's oir wiring, parsed from the source: one row per pass, in
 * registry order. A descriptor chunk that calls two imported oir
 * functions contributes two rows; a function imported from `./oir/` but
 * called by no descriptor contributes none (it is support code, not a
 * pass). Each row carries the chunk's own declarations: `consumes` (the
 * declared analyses) and the `oir/mir*.ts` mention (the per-function MIR
 * bail treatment the status cell names).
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
    const oirCalls = [...fnToFile].filter(([fn]) => new RegExp(`\\b${fn}\\(`).test(chunk));
    if (oirCalls.length === 0) continue;
    const consumes = [...chunk.matchAll(/consumes: \[([^\]]*)\]/g)].flatMap((m) =>
      [...m[1].matchAll(/"([^"]+)"/g)].map((s) => s[1]),
    );
    const bail = chunk.match(/oir\/mir[A-Za-z]+\.ts/)?.[0];
    for (const [, file] of oirCalls) rows.push({ name, file, consumes, bail });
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
 * The `reads facts` cell: the facts.ts queries the pass file actually
 * calls, in facts.ts's own order, with the descriptor's declared analyses
 * named after them; a pass that consumes neither reads "—".
 */
function readsFactsCellOf(file, consumes, queries) {
  const src = readFileSync(join(REPO, file), "utf8");
  const read = queries.filter((q) => new RegExp(`\\b${q}\\(`).test(src));
  const cells = [];
  if (read.length > 0) cells.push(read.map((q) => `\`${q}\``).join(", "));
  if (consumes.length > 0) cells.push(`declared analyses: ${consumes.map((a) => `\`${a}\``).join(", ")}`);
  return cells.length === 0 ? "—" : cells.join("; ");
}

/**
 * The status cell: the registry's own gate answer, in the table's
 * vocabulary, with the chunk's per-function MIR bail treatment named
 * after it. The switch-bearing gates read the absent defaults exactly
 * as `tools/pipeline-passes.test.mjs` reads them, so a pass gated by an
 * A/B switch spells the switch's cell, never a level's.
 */
function statusCellOf(pass, bail) {
  const features = new Set(["simd"]);
  const speed = { level: "speed", features };
  const size = { level: "size", features };
  const runsSpeed = pass.included ? pass.included(speed) : true;
  const runsSize = pass.included ? pass.included(size) : true;
  const needsSimd = (pass.requires ?? []).includes("simd");
  let cell;
  if (runsSpeed && runsSize) cell = "runs at every optimizing level";
  else if (runsSpeed) cell = needsSimd ? "runs at the speed level on the SIMD tier" : "runs at the speed level";
  else cell = "runs behind its switch";
  if (bail !== undefined) cell += `; a bail takes the per-function MIR treatment (\`${bail}\`)`;
  return cell;
}

/** One table row's markdown line, with the cell grammar asserted. */
function rowLine(step, name, file, reads, what, status) {
  for (const cell of [name, file, reads, what, status]) {
    if (cell.includes("|") || /\n/.test(cell)) {
      throw new Error(`the ${name} row's cell carries a table grammar character: ${JSON.stringify(cell)}`);
    }
  }
  return `| ${step} | \`${name}\` | \`${file}\` | ${reads} | ${what} | ${status} |`;
}

/** The whole section as one markdown string, ending in exactly one newline. */
export async function renderSubstrateTableSection() {
  const rows = substratePassesOf();
  const queries = factsQueriesOf();
  const { PIPELINE_PASSES } = await builtPipelineModule();
  const distByName = new Map(PIPELINE_PASSES.map((p) => [p.name, p]));
  const seen = new Set();
  const lines = [];
  lines.push(SECTION_HEADING);
  lines.push("");
  lines.push(
    "Generated from the source: `tools/gen-pass-table.mjs` reads the pass registry",
    "(`packages/compiler/src/pipeline.ts`), takes every descriptor whose work",
    "calls into `packages/compiler/src/oir/`, reads each pass file's header",
    "line, the facts layer's query vocabulary (`packages/compiler/src/oir/facts.ts`)",
    "and the registry's own inclusion gates, and renders this section;",
    "`tools/pass-table.test.mjs` re-renders it and holds these bytes to the",
    "sources — a renamed pass, a moved file, a re-gated step, a consumed fact",
    "or an edited header line reds here until the section is re-rendered with",
    "`node tools/gen-pass-table.mjs` (`--check` verifies without writing).",
    "The rows run in the registry's own order, and the order is the pipeline;",
    "the step cell is that position, and a home file registering two passes",
    "carries a row for each. The `reads facts` cell names the facts.ts queries",
    "the pass file calls (the descriptor's declared analyses after them); the",
    "status cell is the registry's own gate answer — the levels the pass runs",
    "at, with the SIMD tier named where the descriptor's prerequisites require",
    "it — and the per-function MIR bail treatment the descriptor names: every",
    "row's proof runs on the structured-SSA form, and a function the",
    "conversion bails takes that treatment, never a silent pass-through.",
    "`--opt none` remains the scalar oracle and runs no optimizing pass, so no",
    "row claims it.",
  );
  lines.push("");
  lines.push("| step | pass | home file | reads facts (facts.ts) | what it does | status |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const [i, { name, file, consumes, bail }] of rows.entries()) {
    if (seen.has(name)) throw new Error(`the registry wires '${name}' twice — the substrate table cannot publish it`);
    seen.add(name);
    const built = distByName.get(name);
    if (built === undefined) {
      throw new Error(
        `the built registry carries no '${name}' — the build is stale relative to ` +
          "packages/compiler/src/pipeline.ts (run pnpm build, then re-render)",
      );
    }
    lines.push(rowLine(i + 1, name, file, readsFactsCellOf(file, consumes, queries), whatItDoesOf(file), statusCellOf(built, bail)));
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

/**
 * The `--check` answer: does the committed page already carry the bytes
 * the sources render? True when splicing is a no-op — the whole-file
 * comparison, so a stale section, a lost heading or a hand edit inside
 * the generated span all read stale.
 */
export async function checkCommitted() {
  const current = readFileSync(SPEC, "utf8");
  const spliced = await spliceSubstrateSection(current);
  if (spliced === current) return { stale: false };
  return {
    stale: true,
    detail:
      `${SPEC} is stale against the sources — rerun \`node tools/gen-pass-table.mjs\` ` +
      "(tools/pass-table.test.mjs pins the same bytes)",
  };
}

/** Is this module the main module (run directly)? */
function isMain() {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
}

if (isMain()) {
  if (process.argv[2] === "--check") {
    const verdict = await checkCommitted();
    if (verdict.stale) {
      console.error(verdict.detail);
      process.exit(1);
    }
    console.log(`${SPEC} matches the sources (${substratePassesOf().length} substrate pass rows)`);
  } else {
    const current = readFileSync(SPEC, "utf8");
    const spliced = await spliceSubstrateSection(current);
    writeFileSync(SPEC, spliced);
    console.log(`wrote ${SPEC} (${substratePassesOf().length} substrate pass rows)`);
  }
}
