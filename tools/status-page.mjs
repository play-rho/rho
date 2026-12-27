/**
 * The Status page generator: docs/status.md, rendered from the claimcheck
 * registry (tools/claim-registry.mjs) — the same P array tools/claimcheck.mjs
 * runs. One line per probe, grouped by the probe family the name's prefix
 * spells, so the page lists exactly the probes and nothing else: a claim
 * without a probe has no line to live on, and a probe cannot dodge the page.
 *
 * The page is committed; tools/status-page.test.mjs regenerates it in memory
 * and fails when the file and the registry disagree — add a probe, run
 *
 *   node tools/status-page.mjs
 *
 * to re-render, and the README's Documentation list links the page as
 * the tested "what works" answer instead of carrying its own hand-written
 * claim list.
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { P } from "./claim-registry.mjs";

/**
 * The probe's family: the prefix before the first `/`, or `misc` when the
 * name carries no slash. Grouping is mechanical — the registry has no family
 * metadata, and the page invents none.
 */
function familyOf(name) {
  const slash = name.indexOf("/");
  return slash === -1 ? "misc" : name.slice(0, slash);
}

/** The whole page as one markdown string, deterministic in registry order. */
export function renderStatusPage() {
  const families = new Map();
  for (const [name] of P) {
    const family = familyOf(name);
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(name);
  }
  const lines = [];
  lines.push("# rho — Status: what works today");
  lines.push("");
  lines.push("Generated from the claimcheck registry (`tools/claim-registry.mjs`) — one");
  lines.push("line per probe, each a claim verified through the real pipeline: the");
  lines.push("probe's program compiles, runs and ends leak-free (`node");
  lines.push("tools/claimcheck.mjs`; every probe must report OK). This page is the");
  lines.push("complete, tested list of what works; the README's Documentation list");
  lines.push("links here instead of carrying its own hand-written list.");
  lines.push("");
  lines.push("Regenerate with `node tools/status-page.mjs` after adding or removing a");
  lines.push("probe — `tools/status-page.test.mjs` fails when this file and the");
  lines.push("registry disagree, so the page cannot drift from the probes.");
  for (const [family, names] of families) {
    lines.push("");
    lines.push(`## ${family}`);
    lines.push("");
    for (const name of names) lines.push(`- \`${name}\``);
  }
  lines.push("");
  return lines.join("\n");
}

/** Is this module the main module (run directly)? */
function isMain() {
  return process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
}

if (isMain()) {
  const out = fileURLToPath(new URL("../docs/status.md", import.meta.url));
  writeFileSync(out, renderStatusPage());
  console.log(`wrote ${out} (${P.length} probes)`);
}
