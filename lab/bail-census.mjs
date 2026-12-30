/**
 * The substrate migration's bail census (spec/internals/optimization-ir.md,
 * the conversion census law): compile a broad corpus at the default opt
 * level through the ONE pipeline and print, per substrate pass, the
 * functions whose judgment ran on the structured-SSA form, the ones
 * whose conversion declined (the original body kept whole — since the
 * fallback retirement there is no MIR treatment to hand them), and
 * every distinct bail reason with its count.
 *
 * The law the census serves: NO function declines conversion for a loop.
 * The construction models `if`/`while`/`switch`/`blockScope` with block
 * arguments over the whole instruction set (form.ts's leaf law), so a
 * loop-shaped bail reason is a bug, not a surface limit. The remaining
 * lawful bails are the function-level shapes the form cannot see (an
 * extern has no body; guarded defers reference the body from outside it)
 * and the lawful gates (the substrate size cap, the locals ceiling) —
 * each must name itself and be counted honestly.
 *
 * The corpus: every `examples/*.rho`, every `examples/projects/*` manifest
 * project (its entry and its `src/*.test.rho` suites, compiled with the
 * project's scopes), every `tests/examples/*.test.rho` suite (the parity
 * harness's tests corpora, compiled with the dependency-unit table), and
 * every top-level `lab/kernels/*.rho` — the file sets the differential
 * gate (tools/oir-parity.mjs) already exercises, at the default level the
 * shipped builds ride.
 *
 * Usage:
 *
 *   node lab/bail-census.mjs                 # print the census table
 *   node lab/bail-census.mjs --out <file>    # also write the record JSON
 *
 * Heavy legs run under the memory-bounded runner (AGENTS.md's memory law);
 * this tool is a compile-only census — no instantiation — so the default
 * per-process budget bounds it.
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject } from "../packages/compiler/dist/src/index.js";
import { entryPath, loadDependencyScopes, loadManifest } from "../packages/cli/dist/manifest.js";
import { diskResolver } from "../tools/import-resolver.mjs";
import { repoDependencyTable } from "../tools/package-catalog.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const outArg = process.argv.indexOf("--out");
const OUT = outArg >= 0 ? process.argv[outArg + 1] : undefined;

/** One corpus entry: how to compile it, plus its display label. */
function entries() {
  const list = [];
  const push = (group, label, path, opts) => list.push({ group, label, path, opts });

  // Every standalone example, the parity harness's standalone compile shape.
  const examplesDir = join(ROOT, "examples");
  for (const name of readdirSync(examplesDir).sort()) {
    if (!name.endsWith(".rho")) continue;
    const file = join(examplesDir, name);
    if (!statSync(file).isFile()) continue;
    push("examples", `examples/${name}`, file, {
      path: file,
      modulePath: `corpus/examples/${name}`,
      scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
  }

  // Every manifest project: the entry and each in-code test suite, compiled
  // with the project's own scopes exactly the way the CLI and `rho test` do.
  const projectsDir = join(ROOT, "examples", "projects");
  let projects = [];
  try {
    projects = readdirSync(projectsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(projectsDir, e.name, "rho.toml"))
      .filter((p) => statSync(p, { throwIfNoEntry: false })?.isFile() === true)
      .sort();
  } catch {
    // no projects directory in this checkout
  }
  for (const manifestPath of projects) {
    const dir = dirname(manifestPath);
    const display = (p) => p.split(sep).join("/");
    let manifest;
    try {
      manifest = loadManifest(manifestPath);
    } catch (err) {
      push("projects", `projects/${relative(projectsDir, manifestPath)}`, manifestPath, {
        __manifestError: String(err?.message ?? err),
      });
      continue;
    }
    const entry = entryPath(manifest);
    const scopes = loadDependencyScopes(manifest).map((scope) => ({
      dir: display(scope.dir),
      dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: display(dep.root) })),
    }));
    if (!scopes[0].dependencies.some((dep) => dep.name === "std")) {
      scopes[0].dependencies.push(...repoDependencyTable());
    }
    const name = manifest.name;
    const rhoFiles = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith(".") || e.name === "target") continue;
        const full = join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".rho")) rhoFiles.push(full);
      }
    };
    walk(dir);
    for (const file of rhoFiles.sort()) {
      const rel = relative(dir, file).split(sep).join("/");
      push("projects", `projects/${name}/${rel}`, file, {
        path: file,
        resolve: diskResolver(),
        scopes,
      });
    }
  }

  // The example tests' suites, the parity harness's testSuite compile shape.
  const testsDir = join(ROOT, "tests", "examples");
  for (const name of readdirSync(testsDir).sort()) {
    if (!name.endsWith(".rho")) continue;
    const file = join(testsDir, name);
    push("tests", `tests/examples/${name}`, file, {
      path: file,
      modulePath: `corpus/${name}`,
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
      dependencyUnits: ["test"],
    });
  }

  // The measurement kernels, the parity harness's standalone shape.
  const kernelsDir = join(ROOT, "lab", "kernels");
  for (const name of readdirSync(kernelsDir).sort()) {
    if (!name.endsWith(".rho")) continue;
    const file = join(kernelsDir, name);
    if (!statSync(file).isFile()) continue;
    push("kernels", `kernels/${name}`, file, {
      path: file,
      modulePath: `corpus/kernels/${name}`,
      scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
  }

  return list;
}

const PASS_ORDER = [
  "oir-constprop",
  "oir-bounds",
  "oir-lcgunroll",
  "oir-vectorize",
  "oir-unroll",
  "oir-hoist",
  "oir-strength",
];

const census = {}; // pass -> { oirFuncs, bailedFuncs, bailReasons: {reason -> count}, witnesses: [...] }
for (const p of PASS_ORDER) {
  census[p] = { oirFuncs: 0, bailedFuncs: 0, bailReasons: {}, witnesses: [] };
}
const groups = {};
const compileErrors = [];
let total = 0;

for (const entry of entries()) {
  groups[entry.group] = (groups[entry.group] ?? 0) + 1;
  total++;
  if (entry.opts?.__manifestError !== undefined) {
    compileErrors.push({ label: entry.label, detail: entry.opts.__manifestError });
    continue;
  }
  let result;
  try {
    result = compileProject(readFileSync(entry.path, "utf8"), entry.opts).result;
  } catch (err) {
    compileErrors.push({ label: entry.label, detail: String(err?.message ?? err).slice(0, 300) });
    continue;
  }
  if (result.ok !== true) {
    compileErrors.push({
      label: entry.label,
      detail: result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 300),
    });
    continue;
  }
  const bc = result.bailCensus ?? {};
  for (const [pass, e] of Object.entries(bc)) {
    const slot = census[pass];
    if (slot === undefined) {
      // A pass name the table does not know: record it honestly rather than
      // dropping it (a new substrate pass must surface in the census).
      census[pass] = { oirFuncs: 0, bailedFuncs: 0, bailReasons: {}, witnesses: [] };
    }
    const s = census[pass];
    s.oirFuncs += e.oirFuncs;
    s.bailedFuncs += e.bailedFuncs;
    for (const [reason, n] of Object.entries(e.bailReasons)) {
      s.bailReasons[reason] = (s.bailReasons[reason] ?? 0) + n;
      s.witnesses.push({ label: entry.label, reason, n });
    }
  }
}

/* ------------------------------ the table ------------------------------ */

console.log(`bail census — ${total} corpus programs at the default opt level (speed)`);
console.log(
  `groups: ${Object.entries(groups)
    .map(([g, n]) => `${g} ${n}`)
    .join(", ")}`,
);
if (compileErrors.length > 0) {
  console.log(`compile refusals (lawful surfaces named honestly): ${compileErrors.length}`);
  for (const e of compileErrors) console.log(`  ${e.label}: ${e.detail}`);
}
let bailedTotal = 0;
for (const pass of Object.keys(census)) {
  const s = census[pass];
  bailedTotal += s.bailedFuncs;
  const reasons = Object.entries(s.bailReasons)
    .map(([r, n]) => `${r} x${n}`)
    .join(", ");
  console.log(
    `${pass}: ${s.oirFuncs} converted, ${s.bailedFuncs} bailed` +
      `${reasons.length > 0 ? ` — ${reasons}` : ""}`,
  );
  for (const w of s.witnesses) console.log(`    ${w.reason}: ${w.label} x${w.n}`);
}
console.log(bailedTotal === 0 ? "census: every function rode its substrate pass" : `census: ${bailedTotal} bail(s) named above`);

if (OUT !== undefined) {
  const { loadavg } = await import("node:os");
  const record = {
    record: "the substrate migration's bail census: per substrate pass, the functions converted and the ones whose conversion declined (the original body kept whole — no second pipeline since the fallback retirement), with every distinct bail reason and count, over the examples, the manifest projects, the example-test suites and the measurement kernels at the default opt level",
    date: new Date().toISOString(),
    method: "node lab/bail-census.mjs --out results/bail-census-<date>.json — every corpus program compiles through the real pipeline (compileProject, the default speed level), the compile result's bailCensus (the pipeline's per-pass outputs) aggregated here; no instantiation, a compile-only census",
    machine: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
    },
    load_1m: loadavg()[0],
    corpus: { total, groups, compileErrors },
    census,
  };
  writeFileSync(OUT, `${JSON.stringify(record, null, 1)}\n`);
  console.log(`record written: ${OUT}`);
}
