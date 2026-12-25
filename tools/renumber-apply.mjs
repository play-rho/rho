#!/usr/bin/env node
/**
 * The diagnostics renumbering applier — registry-first.
 *
 * Applies the mapping in `tools/renumber-map.json` (built by
 * `tools/renumber-map.mjs` from the cleanup audit's Section 1 recluster):
 *
 *   1. Parses the live registry rows out of `packages/compiler/src/diagnostics.ts`
 *      and gates on them: fresh tree (registry holds exactly the map's old
 *      codes) proceeds; already-applied tree (registry holds exactly the map's
 *      new codes) is a verified no-op; anything else (a partial apply, a
 *      late-landing code) is a named failure. The committed map itself is
 *      first held against a fresh computation, so a stale map cannot drive a
 *      rewrite.
 *   2. Rewrites the registry: codes renamed token-boundary-safe, and the
 *      DIAGNOSTIC_CODES rows re-sorted ascending by their new codes (the
 *      array is ascending today and must stay so).
 *   3. Walks the repository for every text file carrying a mapped old code
 *      (word-boundary matched: `E0206` but not `E02060`, `W0217` but not
 *      `XW0217`; `docs/errors.md#E0236` anchors rewrite too) and replaces in
 *      one pass — no cascading renames.
 *   4. Excludes history and machinery outright: lab/, CHANGELOG.md, todo.md,
 *      .git/, node_modules, dist, coverage, the map/codemod/test files
 *      themselves. The two hand-pinned prose surfaces
 *      (spec/internals/diagnostics.md, packages/site/src/spec/index.html)
 *      are counted but left UNTOUCHED — the apply pass's human edits need the
 *      blast radius, not a mangled rewrite (the compiler's census pins both
 *      surfaces to the allocated set, so they fail loudly until re-edited).
 *   5. Regenerates docs/errors.md via tools/gen-errors-page.mjs (which needs
 *      the compiler built: run `pnpm build` first; on failure the remedy is
 *      printed, never swallowed).
 *
 * Re-runnable by construction: on an applied tree the registry gate exits 0
 * after verifying no old code lingers anywhere.
 *
 * Usage:
 *   node tools/renumber-apply.mjs --dry            print the full plan; touch nothing
 *   node tools/renumber-apply.mjs                  apply
 *   node tools/renumber-apply.mjs --narrow-e0206   apply the optional E0206 split
 *                                                  (the map computes fresh; the
 *                                                  raise-site rewiring stays a
 *                                                  content edit for the apply pass)
 *
 * After a real apply the human pass still owns the content edits this script
 * deliberately does not attempt (the checklist prints at the end): the
 * DIAGNOSTIC_BLOCKS table (E02's next pointer/purpose, un-reserving E03, the
 * relabeled E0008 note), the census test's contiguity pins, the policy prose
 * in the registry header and spec/overview.md, and the two hand-pinned
 * surfaces.
 */

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  REPO_ROOT,
  REGISTRY_REL,
  MAP_JSON_REL,
  MAP_PREVIEW_REL,
  buildMapFromRegistry,
  parseRegistryRows,
  renderMapJson,
} from "./renumber-map.mjs";

export const APPLY_TEST_REL = "tools/renumber.test.mjs";
export const COUNT_ONLY_FILES = [
  "spec/internals/diagnostics.md",
  "packages/site/src/spec/index.html",
];
export const EXCLUDED_DIRS = [".git", "node_modules", "dist", "lab", "coverage"];
export const EXCLUDED_FILES = [
  "CHANGELOG.md",
  "todo.md",
  MAP_JSON_REL,
  MAP_PREVIEW_REL,
  "tools/renumber-map.mjs",
  "tools/renumber-apply.mjs",
  APPLY_TEST_REL,
  "lab/notes/renumber-plan.md",
];

const toPosix = (p) => p.split(sep).join("/");

/**
 * Every file under `root` the applier may consider, as posix-relative paths,
 * with the exclusion list applied. Deterministic order (sorted walk).
 */
export function listFiles(root, { extraExcludedDirs = [], extraExcludedFiles = [] } = {}) {
  const skipDirs = new Set([...EXCLUDED_DIRS, ...extraExcludedDirs]);
  const skipFiles = new Set([...EXCLUDED_FILES, ...extraExcludedFiles]);
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // unreadable (permission, vanished symlink) — skip silently
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(abs);
      } else if (entry.isFile()) {
        const rel = toPosix(relative(root, abs));
        if (skipFiles.has(rel)) continue;
        out.push(rel);
      }
    }
  };
  walk(root);
  return out;
}

/** Read a file for rewriting: null when binary or undecodable UTF-8. */
export function readTextFile(abs) {
  const bytes = readFileSync(abs);
  if (bytes.includes(0)) return null; // binary
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null; // not UTF-8 text
  }
}

/**
 * The token-boundary replacer. `oldToNew` maps old code -> new code (active
 * entries only; identity entries are the caller's business and would only
 * muddy the counts). One combined alternation, one pass — a rename can never
 * cascade into a later rename. Word boundaries both sides: `E0206` matches,
 * `E02060` and `XW0206` do not, `docs/errors.md#E0236` does.
 */
export function replaceCodes(text, oldToNew) {
  const codes = [...oldToNew.keys()].sort();
  if (codes.length === 0) return { text, counts: {} };
  const re = new RegExp(`\\b(?:${codes.join("|")})\\b`, "g");
  const counts = {};
  const out = text.replace(re, (tok) => {
    counts[tok] = (counts[tok] ?? 0) + 1;
    return oldToNew.get(tok);
  });
  return { text: out, counts };
}

/**
 * The registry gate. Compares the live registry's code set against the map
 * by FULL-SET equality (the renumbering moves codes within the E02xx block,
 * so "some old codes present, some new codes present" is true of every fresh
 * tree — only the exact set tells the states apart):
 *   fresh   — registry == the map's old set exactly: the apply may proceed
 *   applied — registry == the map's new set exactly (plus the narrow split's
 *             added code): re-running is a no-op
 *   mixed   — neither set matches: refuse, naming the difference
 */
export function classifyState(registryCodes, entries, addedNewCodes = []) {
  const olds = new Set(entries.map((e) => e.old));
  const news = new Set([...entries.map((e) => e.new), ...addedNewCodes]);
  const live = new Set(registryCodes);
  const setEq = (a, b) => a.size === b.size && [...a].every((c) => b.has(c));
  if (setEq(live, olds)) return { state: "fresh" };
  if (setEq(live, news)) return { state: "applied" };
  const oldOnly = [...live].filter((c) => olds.has(c) && !news.has(c));
  const newOnly = [...live].filter((c) => news.has(c) && !olds.has(c));
  const unexpected = [...live].filter((c) => !olds.has(c) && !news.has(c));
  return { state: "mixed", oldOnly, newOnly, unexpected };
}

/**
 * Re-sort the DIAGNOSTIC_CODES rows ascending by their mapped new codes,
 * preserving every row's exact text. The separators between rows must be
 * plain `,\n  ` (they are); anything else is a named refusal rather than a
 * silently dropped comment.
 */
export function resortRegistry(text, rows, oldToNew) {
  if (rows.length === 0) return text;
  for (let k = 0; k < rows.length - 1; k++) {
    const sep = text.slice(rows[k].end, rows[k + 1].start);
    if (!/^,\n[ \t]*$/.test(sep)) {
      throw new Error(
        `refusing to re-sort the registry: the text between rows ${k} and ${k + 1} is not a bare ` +
          `comma+newline (it reads ${JSON.stringify(sep.slice(0, 60))}) — re-sort by hand or relax this guard knowingly`,
      );
    }
  }
  const head = text.slice(0, rows[0].start);
  const tail = text.slice(rows[rows.length - 1].end);
  const sorted = [...rows]
    .map((r) => ({ ...r, newCode: oldToNew.get(r.code) ?? r.code }))
    .sort((a, b) => (a.newCode < b.newCode ? -1 : a.newCode > b.newCode ? 1 : 0))
    .map((r) => r.text);
  return `${head}${sorted.join(",\n  ")}${tail}`;
}

/** Merge per-code counts maps. */
function mergeCounts(into, from) {
  for (const [code, n] of Object.entries(from)) into[code] = (into[code] ?? 0) + n;
}

/** The content edits no script should attempt — printed after a real apply. */
function followUpChecklist(narrow) {
  const lines = [
    "content edits this script leaves to the apply pass (the census fails loudly until they land):",
    "  - DIAGNOSTIC_BLOCKS in packages/compiler/src/diagnostics.ts: E02's purpose/next -> E0251;",
    "    un-reserve E03 (purpose, next E0306); W02's purpose re-voiced; E00's block note relabeled (E0008).",
    "  - The registry header's allocation-policy comment and spec/overview.md's Diagnostics mirror",
    "    (mechanically renumbered; re-read for wording).",
    "  - packages/compiler/test/diagnostics-codes.test.ts: the contiguity loops pin E0200..E0256 and",
    "    W0200..W0217 — retarget to E0200..E0250 + E0300..E0305 (and its per-code comment block).",
    "  - spec/internals/diagnostics.md and packages/site/src/spec/index.html: hand-pinned, untouched",
    "    (counts above); the census pins both to the allocated set, so edit them to the new codes.",
    "  - The old next-pointer E0257 still appears in prose (5 occurrences) — sweep it.",
    "  - Then: pnpm build, node tools/gen-errors-page.mjs, and the compiler's census must pass.",
  ];
  if (narrow) {
    lines.splice(1, 0,
      "  - --narrow-e0206: every former E0206 literal now reads the narrowed family's code; re-judge the",
      "    method-resolution raise sites (and their census rows) onto the fresh unknown-method code.",
    );
  }
  return lines;
}

export function main(argv = process.argv.slice(2)) {
  const dry = argv.includes("--dry");
  const narrow = argv.includes("--narrow-e0206");

  // 1. Load the map. The committed JSON is the default contract; the narrow
  // flag computes the split map fresh (the committed artifact stays unsplit).
  let entries;
  let addedNewCodes = [];
  if (narrow) {
    const narrowMap = buildMapFromRegistry({ narrowE0206: true });
    entries = narrowMap.entries;
    addedNewCodes = narrowMap.addedFamilies.map((f) => f.new);
    console.log("--narrow-e0206: using the split map computed fresh (method resolution =");
    console.log(`${addedNewCodes.join(", ")}); the raise-site rewiring stays a content edit for the apply pass.`);
  } else {
    const committed = JSON.parse(readFileSync(`${REPO_ROOT}/${MAP_JSON_REL}`, "utf8"));
    entries = Object.keys(committed)
      .filter((k) => k !== "$meta")
      .map((k) => committed[k]);
    // Drift guard at apply time too: the committed map must match a fresh
    // computation, or a stale map could drive the rewrite.
    const freshJson = renderMapJson(buildMapFromRegistry({}));
    const committedJson = readFileSync(`${REPO_ROOT}/${MAP_JSON_REL}`, "utf8");
    if (committedJson !== freshJson) {
      console.error(
        `the committed ${MAP_JSON_REL} is stale against the live registry — run ` +
          `node tools/renumber-map.mjs, review the preview, commit, then re-run the applier.`,
      );
      return 1;
    }
  }
  const oldToNew = new Map(entries.filter((e) => e.old !== e.new).map((e) => [e.old, e.new]));
  const totalActive = oldToNew.size;

  // 2. The registry gate.
  const registryText = readFileSync(`${REPO_ROOT}/${REGISTRY_REL}`, "utf8");
  const rows = parseRegistryRows(registryText);
  const state = classifyState(rows.map((r) => r.code), entries, addedNewCodes);
  if (state.state === "mixed") {
    console.error("the registry is neither at the map's old codes nor at its new codes — refusing.");
    if (state.oldOnly?.length) console.error(`  old-side codes present: ${state.oldOnly.join(", ")}`);
    if (state.newOnly?.length) console.error(`  new-side codes present: ${state.newOnly.join(", ")}`);
    if (state.unexpected?.length) {
      console.error(`  codes neither side knows: ${state.unexpected.join(", ")}`);
    }
    console.error("re-run node tools/renumber-map.mjs to re-anchor the map, or finish/redo the partial apply.");
    return 1;
  }
  if (state.state === "applied") {
    // Re-runnable no-op — but verify it honestly: no old code may linger.
    const leftovers = scanLeftovers(oldToNew);
    if (leftovers.length > 0) {
      console.error("the registry is already renumbered, but old-code literals linger outside it:");
      for (const { file, count } of leftovers) console.error(`  ${file}: ${count}`);
      return 1;
    }
    console.log("already applied: the registry holds the map's new codes and no old code lingers. Nothing to do.");
    return 0;
  }
  console.log(`registry gate: fresh — ${rows.length} rows, ${totalActive} codes move (${dry ? "dry run" : "applying"}).`);

  // 3. Walk the tree, count and rewrite.
  const files = listFiles(REPO_ROOT);
  const changed = [];
  const skippedBinary = [];
  const handPinned = [];
  const totals = {};
  for (const rel of files) {
    const abs = `${REPO_ROOT}/${rel}`;
    const text = readTextFile(abs);
    if (text === null) {
      skippedBinary.push(rel);
      continue;
    }
    if (COUNT_ONLY_FILES.includes(rel)) {
      handPinned.push({ rel, before: countMatches(text, oldToNew) });
      continue;
    }
    const isRegistry = rel === REGISTRY_REL;
    let workText = text;
    if (isRegistry) workText = resortRegistry(workText, rows, oldToNew);
    const { text: after, counts } = replaceCodes(workText, oldToNew);
    const hits = Object.values(counts).reduce((a, b) => a + b, 0);
    if (isRegistry || hits > 0 || after !== text) {
      changed.push({ rel, counts, isRegistry });
      mergeCounts(totals, counts);
      if (!dry && after !== text) writeFileSync(abs, after);
    }
  }

  // 4. The report.
  const changedFiles = changed.filter((f) => !f.isRegistry);
  const registryFile = changed.find((f) => f.isRegistry);
  const totalReplacements = Object.values(totals).reduce((a, b) => a + b, 0);
  console.log("");
  console.log(
    `plan: rewrite ${changedFiles.length} files (${totalReplacements} code literals) + the registry` +
      `${dry ? "  [DRY — nothing written]" : ""}`,
  );
  if (registryFile) {
    console.log(
      `  registry: ${REGISTRY_REL} renamed and DIAGNOSTIC_CODES re-sorted ascending by new code`,
    );
  }
  const top = changedFiles
    .map((f) => ({ rel: f.rel, n: Object.values(f.counts).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.n - a.n);
  const shown = top.slice(0, 30);
  for (const { rel, n } of shown) console.log(`  ${String(n).padStart(5)}  ${rel}`);
  if (top.length > shown.length) {
    const rest = top.slice(shown.length).reduce((a, b) => a + b.n, 0);
    console.log(`  ...and ${top.length - shown.length} more files (${rest} further literals)`);
  }
  console.log("");
  console.log("per-code replacements:");
  const movedCodes = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  for (const [code, n] of movedCodes) {
    console.log(`  ${code} -> ${oldToNew.get(code)}: ${n}`);
  }
  if (handPinned.length > 0) {
    console.log("");
    console.log("hand-pinned prose surfaces (counted, NOT rewritten; counts are moved-code literals):");
    for (const s of handPinned) {
      console.log(`  ${s.rel}: ${s.before} before, ${s.before} after (untouched)`);
    }
  }
  if (skippedBinary.length > 0) {
    console.log("");
    console.log(`skipped binary/non-UTF-8 files: ${skippedBinary.length}`);
  }

  // 5. Regenerate the errors page (real run only; needs the compiler built).
  if (dry) {
    console.log("");
    console.log("would run: node tools/gen-errors-page.mjs  (docs/errors.md regenerates from the");
    console.log("renumbered registry; it needs the compiler built first: pnpm build)");
  } else {
    console.log("");
    console.log("regenerating docs/errors.md (tools/gen-errors-page.mjs)…");
    const gen = spawnSync("node", ["tools/gen-errors-page.mjs"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    if (gen.status !== 0) {
      console.error(
        "the errors-page generator failed — most likely the compiler is not built yet. Run:",
      );
      console.error("  pnpm build && node tools/gen-errors-page.mjs");
      console.error("docs/errors.md's own codes were token-rewritten in place meanwhile.");
    }
  }

  console.log("");
  for (const line of followUpChecklist(narrow)) console.log(line);
  return 0;
}

/** Count word-boundary hits of the map's old codes in a text (no rewrite). */
export function countMatches(text, oldToNew) {
  const codes = [...oldToNew.keys()].sort();
  if (codes.length === 0) return 0;
  const re = new RegExp(`\\b(?:${codes.join("|")})\\b`, "g");
  return (text.match(re) ?? []).length;
}

/** Files outside the registry that still carry old-code literals. */
function scanLeftovers(oldToNew) {
  const leftovers = [];
  for (const rel of listFiles(REPO_ROOT)) {
    if (COUNT_ONLY_FILES.includes(rel)) continue; // hand-pinned: expected until edited
    const text = readTextFile(`${REPO_ROOT}/${rel}`);
    if (text === null) continue;
    const n = countMatches(text, oldToNew);
    if (n > 0) leftovers.push({ file: rel, count: n });
  }
  return leftovers;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
