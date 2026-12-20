/**
 * The capability page generator: docs/capabilities.md, rendered from the
 * std tree's sources through the compiler's own capability inference — the
 * same `inferSourceCapabilities` walk `rho doc --capabilities` runs, so the
 * page, the command and the `rho_abi` section's vocabulary cannot drift.
 *
 * One row per unit (the `.rho` stems directly under `std/`), one capability
 * set per row: the stated `#[requires(...)]` tiers, the `simd` tier the
 * body's own calls infer, and the built-in `rho_*` host groups the unit's
 * extern declarations name. A unit with none is pure — it instantiates from
 * the empty import object on any baseline engine. The page is committed;
 * tools/capabilities.test.mjs regenerates it in memory and fails when
 * the file and the tree disagree — after changing a std unit, run
 *
 *   node tools/capabilities-page.mjs
 *
 * to re-render. The engine cross-reference is cheap on purpose: the wasm
 * tiers are probeable per engine (docs/engine-matrix.md owns that grid), so
 * the page links it instead of copying it — one tier, one grid, one law.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HOST_GROUP_NAMES,
  inferSourceCapabilities,
  parse,
  SIMD_SURFACE_METHOD_NAMES,
  WASM_FEATURES,
  hostGroupLabel,
} from "../packages/compiler/dist/src/index.js";

const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));

/** The std units, in sorted stem order — the page's row order. */
export function stdUnits() {
  return readdirSync(STD_DIR)
    .filter((name) => name.endsWith(".rho"))
    .map((name) => name.slice(0, -".rho".length))
    .sort();
}

/** One unit's inferred capability row: { unit, features, hostGroups }. */
export function unitCapabilities(unit) {
  const source = readFileSync(join(STD_DIR, `${unit}.rho`), "utf8");
  const inferred = inferSourceCapabilities(parse(source).module, SIMD_SURFACE_METHOD_NAMES);
  return { unit, features: inferred.features, hostGroups: inferred.hostGroups };
}

/**
 * The whole page as one markdown string, deterministic in stem order.
 * Columns: pure (spelled when the set is empty), the six wasm tiers, then
 * the seven host groups — the canonical order both `features.ts` and
 * `capabilities.ts` write.
 */
export function renderCapabilitiesPage(units = stdUnits()) {
  const rows = units.map(unitCapabilities);

  const tierColumns = [...WASM_FEATURES];
  const groupColumns = [...HOST_GROUP_NAMES];
  const lines = [];
  lines.push("# The capability matrix");
  lines.push("");
  lines.push("What each std unit needs, inferred from its parsed body by the");
  lines.push("compiler's own walk (`inferSourceCapabilities`, the same one");
  lines.push("`rho doc --capabilities` runs): the wasm feature tiers the unit states");
  lines.push("with `#[requires(...)]` or uses (the `V128` type, a SIMD builtin call),");
  lines.push("and the built-in host groups (`rho_*` import namespaces) its `extern`");
  lines.push("declarations read. A unit with none is **pure**: it instantiates from");
  lines.push("the empty import object on any baseline engine. The matrix is the");
  lines.push("source-level maximal reading; a build's `[build].features` list picks");
  lines.push("which cfg'd bodies compile, and the compiled module's `rho_abi` section");
  lines.push("records the build-shaped union (ABI v6), probeable per engine — the");
  lines.push("tier grid lives in [the engine matrix](engine-matrix.md), which this");
  lines.push("page links instead of copying: one tier, one grid, one law.");
  lines.push("");
  lines.push("Regenerate with `node tools/capabilities-page.mjs` after changing a std");
  lines.push("unit — `tools/capabilities.test.mjs` fails when this file and the");
  lines.push("tree disagree, so the page cannot drift from the sources.");
  lines.push("");
  lines.push(
    `| Unit | pure | ${tierColumns.concat(groupColumns.map(hostGroupLabel)).join(" | ")} |`,
  );
  lines.push(
    `| --- | --- | ${tierColumns.concat(groupColumns).map(() => ":---:").join(" | ")} |`,
  );
  for (const row of rows) {
    const cells = tierColumns.map((tier) =>
      row.features.includes(tier) ? "**yes**" : "·",
    );
    const groups = groupColumns.map((group) =>
      row.hostGroups.includes(group) ? "**yes**" : "·",
    );
    const pure = row.features.length === 0 && row.hostGroups.length === 0 ? "**pure**" : "·";
    lines.push(`| \`${row.unit}\` | ${pure} | ${cells.concat(groups).join(" | ")} |`);
  }
  lines.push("");
  lines.push("## The columns");
  lines.push("");
  lines.push(
    "- **pure** — no capability recorded: the unit instantiates from the empty import object. The capability test pins it: every unit marked pure here compiles under `features = []` and instantiates from `{}`.",
  );
  lines.push(
    "- The wasm tiers (`simd` and the reserved `relaxed-simd`, `threads`, `tail-call`, `memory64`, `js-promise-integration`) are the build's `[build].features` vocabulary — `features.ts` carries the tier law and the per-engine probes.",
  );
  lines.push(
    "- The host groups (`clock`, `canvas`, `audio`, `crypto`, `console`, `stream`, `debug`) are the built-in `rho_*` import namespaces: a host that cannot bind one refuses the module at instantiate, naming the group. The `std/host`-bound units say which; every other unit reads none.",
  );
  lines.push(
    "- Conditional compilation is the vocabulary's selection law: `#[cfg(tier)]` / `#[cfg(not(tier))]` mark an item as one variant of its name (the build compiles exactly the selected variants; a use of a dropped name is the ordinary undefined-name error naming the variant), `#[requires(tier)]` states a function's own contract (E0213, `feature-disabled`, at the use under a build without the tier), and `#![requires(tier)]` states a module's. The worked example is std/image's `copyRow16` — the accelerated arm under `#[cfg(simd)]`, the byte-identical baseline under `#[cfg(not(simd))]`, both pinned.",
  );
  lines.push("");
  return lines.join("\n");
}

/** Write the page to docs/capabilities.md. */
export function writeCapabilitiesPage() {
  const page = renderCapabilitiesPage();
  const target = fileURLToPath(new URL("../docs/capabilities.md", import.meta.url));
  writeFileSync(target, page, "utf8");
  return { target, bytes: Buffer.byteLength(page, "utf8") };
}

// CLI entry: node tools/capabilities-page.mjs
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { target, bytes } = writeCapabilitiesPage();
  console.log(`wrote ${target} (${bytes} bytes)`);
}
