#!/usr/bin/env node
/**
 * Compile-side profile harness (lab-only, untracked).
 *
 * Mirrors the shipped pipeline phase for phase — parse, check, lower, then
 * the exact compileChecked pass sequence — timing each stage separately on a
 * fixed heavy corpus, and prints a per-phase table plus per-file walls and
 * the wasm sha256 of every corpus entry (the byte-identity witness for
 * before/after comparisons).
 *
 * Usage:  node lab/compspeed-profile.mjs [--json <out>] [--repeat N]
 *         [--only name,name]
 *
 * The check phase for import-using entries is `buildProject` (lex+parse+check
 * of every module, exactly what `check()` does when `resolve` is set); a
 * separate `parse(root)` / `lex(root)` column times parse/tokenize of the
 * root source alone so the front-end share stays visible. Pure single-file
 * entries time parse and checkModule directly.
 */

import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve as pathResolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");
const STD_DIR = join(ROOT, "packages", "std", "src");
const EXAMPLES_DIR = join(ROOT, "examples");
const SHOWCASE_DIR = join(ROOT, "showcase");

const { parse } = await import(join(DIST, "parser.js"));
const { tokenize } = await import(join(DIST, "lexer.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { buildProject } = await import(join(DIST, "project.js"));
const { lowerModule } = await import(join(DIST, "lower.js"));
const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
const { inlineFunctions } = await import(join(DIST, "inline.js"));
const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
const { propagateConstants } = await import(join(DIST, "constprop.js"));
const { elideBoundsChecks } = await import(join(DIST, "bounds.js"));
const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
const { presizeComputedFills } = await import(join(DIST, "presize.js"));
const { unrollLcgRecurrences } = await import(join(DIST, "lcgunroll.js"));
const { unrollCountingLoops } = await import(join(DIST, "unroll.js"));
const { insertRc, verifyRcBalance } = await import(join(DIST, "rc.js"));
const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
const { reduceInductionAddresses } = await import(join(DIST, "strength.js"));
const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
const { emitWasm } = await import(join(DIST, "wasm/emit.js"));

// ---------- corpus ----------



function stdScope(dir) {
  return [{ dir, dependencies: repoDependencyTable() }];
}

const diskResolve = diskResolver();

/** A match with `arms` literal arms inside a counting loop (the
 * stack-safety.test.ts generator, mirrored verbatim). */
function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

function corpus() {
  const items = [];
  const addSource = (name, source, opts) => items.push({ name, source, opts });
  const addFile = (name, file, opts) =>
    addSource(name, readFileSync(file, "utf8"), { ...(opts ?? {}), path: file });

  // Showcase projects (entry files, resolved like the CLI resolves them).
  for (const [name, entry] of [
    ["showcase/logsum", "showcase/logsum/src/main.rho"],
    ["showcase/mathpaper", "showcase/mathpaper/main.rho"],
    ["showcase/imgkit", "showcase/imgkit/main.rho"],
  ]) {
    const dir = join(SHOWCASE_DIR, name.split("/")[1]);
    addFile(name, join(ROOT, entry), {
      resolve: diskResolve,
      scopes: stdScope(dir),
    });
  }

  // The largest std units, each compiled as a dependency of a minimal driver
  // in std/ — the only way the repo compiles a unit (`pub` on types is inert
  // only in dependency modules), and how tools/demo.test.mjs compiles
  // std/json.rho. The driver body is trivial: the unit rides the check stage
  // whole; lower/emit see only what a driver touches, so these entries are
  // check-heavy by construction.
  for (const [unit, spell] of [
    ["json", "std/json"],
    ["inflate", "binary/inflate"],
    ["regex", "std/regex"],
    ["math", "std/math"],
    ["text", "std/text"],
    ["geom", "graphics/geom"],
    ["image", "graphics/image"],
    ["nn", "nn/nn"],
    ["csv", "csv/csv"],
    ["decimal", "decimal/decimal"],
  ]) {
    addSource(
      `unit/${unit}`,
      `import "${spell}";\nfn main() -> i32 { return 0; }\n`,
      { resolve: diskResolve, scopes: stdScope(ROOT), path: join(ROOT, "unit_driver.rho") },
    );
  }

  // The biggest examples.
  for (const ex of [
    "67-arc-dial",
    "73-bytesio-format",
    "70-text-encodings",
    "64-heart-svg",
    "74-fixed-arrays",
    "45-nn-train",
    "63-video-write",
    "66-regex-log",
    "69-json",
    "25-word-frequency",
  ]) {
    const file = join(EXAMPLES_DIR, `${ex}.rho`);
    addFile(`examples/${ex}`, file, {
      resolve: diskResolve,
      scopes: stdScope(EXAMPLES_DIR),
    });
  }

  // The compiler's own heavy test input (stack-safety.test.ts's generator).
  addSource("gen/match-20000", loopMatchSource(20000), {});

  return items;
}

// ---------- phased compile (mirrors compile()/compileChecked()) ----------

const now = () => performance.now();

function phasedCompile(source, opts) {
  const phases = {};
  const step = (name, fn) => {
    const t = now();
    const r = fn();
    phases[name] = now() - t;
    return r;
  };

  let checked;
  if (opts?.resolve === undefined) {
    const parsed = step("parse", () => parse(source));
    checked = step("check", () =>
      checkModule(parsed.module, parsed.diagnostics, {}),
    );
  } else {
    const project = step("check", () => buildProject(source, opts));
    checked = project.check;
  }
  // Informative columns: front-end cost of the root source alone.
  step("lex(root)", () => tokenize(source));
  step("parse(root)", () => parse(source));
  if (!checked.ok) {
    throw new Error(
      `compile failed: ${checked.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
  }

  const cOpts = { ...opts, source };
  const ir = step("lower", () =>
    lowerModule(checked, {
      debug: opts?.build?.debug === true,
      ...(cOpts.source !== undefined ? { source: cOpts.source } : {}),
      ...(cOpts.path !== undefined ? { path: cOpts.path } : {}),
    }),
  );
  step("tailrec", () => eliminateTailRecursion(ir));
  step("inline", () => inlineFunctions(ir));
  step("devirt", () => devirtualizeCalls(ir));
  step("constprop", () => propagateConstants(ir));
  step("bounds", () => elideBoundsChecks(ir));
  step("bulkfill", () => rewriteBulkFills(ir));
  step("bulkcopy", () => rewriteBulkCopies(ir));
  step("presize", () => presizeComputedFills(ir));
  step("lcgunroll", () => unrollLcgRecurrences(ir));
  step("unroll", () => unrollCountingLoops(ir));
  step("rc", () => insertRc(ir));
  step("hoist", () => hoistInvariantAccess(ir));
  step("strength", () => reduceInductionAddresses(ir));
  step("coalesce", () => coalesceTempLocals(ir));
  const rcVerify = step("rcverify", () => verifyRcBalance(ir));
  if (!rcVerify.ok) throw new Error("rc verify failed");
  const wasm = step("emit", () => emitWasm(ir, cOpts?.modulePath ?? cOpts?.path, cOpts?.build));
  return { phases, wasm };
}

// ---------- main ----------

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const ONLY = arg("--only");
const JSON_OUT = arg("--json");
const REPEAT = Number(arg("--repeat") ?? 3);

let items = corpus();
if (ONLY) {
  const names = new Set(ONLY.split(","));
  items = items.filter((it) => names.has(it.name));
}

const phaseTotals = {};
const rows = [];
const hashes = {};

for (const item of items) {
  // Warm-up (JIT) then min-of-REPEAT per phase; wasm from the last run.
  let best = null;
  let wasm = null;
  for (let r = 0; r < REPEAT; r++) {
    const { phases, wasm: w } = phasedCompile(item.source, item.opts);
    wasm = w;
    if (best === null) best = { ...phases };
    else for (const k of Object.keys(phases)) best[k] = Math.min(best[k], phases[k]);
  }
  const wall = Object.values(best).reduce((a, b) => a + b, 0)
    - (best["lex(root)"] ?? 0) - (best["parse(root)"] ?? 0);
  hashes[item.name] = createHash("sha256").update(wasm).digest("hex").slice(0, 16);
  rows.push({ name: item.name, phases: best, wall });
  for (const [k, v] of Object.entries(best)) {
    if (k === "lex(root)" || k === "parse(root)") continue;
    phaseTotals[k] = (phaseTotals[k] ?? 0) + v;
  }
}

// ---------- report ----------

const phaseNames = Object.keys(phaseTotals).sort((a, b) => phaseTotals[b] - phaseTotals[a]);
const grand = phaseNames.reduce((a, k) => a + phaseTotals[k], 0);

console.log(`=== per-phase totals across corpus (min-of-${REPEAT}, ms) ===`);
for (const k of phaseNames) {
  const ms = phaseTotals[k];
  const top = rows
    .map((r) => [r.name, r.phases[k]])
    .filter(([, v]) => v > Math.max(5, 0.03 * ms))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([n, v]) => `${n} ${v.toFixed(0)}`)
    .join(", ");
  console.log(
    `${k.padEnd(10)} ${ms.toFixed(1).padStart(9)} ms  ${((100 * ms) / grand).toFixed(1).padStart(5)} %   (${top})`,
  );
}
console.log(`${"TOTAL".padEnd(10)} ${grand.toFixed(1).padStart(9)} ms  100.0 %`);

console.log(`\n=== per-file walls (ms, min-of-${REPEAT}) ===`);
for (const r of rows.sort((a, b) => b.wall - a.wall)) {
  console.log(`${r.name.padEnd(24)} ${r.wall.toFixed(1).padStart(9)}  sha256:${hashes[r.name]}`);
}

const lexRoot = rows.reduce((a, r) => a + (r.phases["lex(root)"] ?? 0), 0);
const parseRoot = rows.reduce((a, r) => a + (r.phases["parse(root)"] ?? 0), 0);
console.log(
  `\nroot-source front-end only: lex ${lexRoot.toFixed(1)} ms, parse ${parseRoot.toFixed(1)} ms (info columns, not in TOTAL)`,
);

if (JSON_OUT) {
  mkdirSync(dirname(pathResolve(JSON_OUT)), { recursive: true });
  writeFileSync(JSON_OUT, JSON.stringify({ repeat: REPEAT, phaseTotals, rows, hashes }, null, 2));
  console.log("wrote %s", JSON_OUT);
}
