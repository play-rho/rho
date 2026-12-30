#!/usr/bin/env node
/**
 * The wrapper-chain budget probe: compile one census row's library driver,
 * lower it to the pre-pass module (the inliner's input shape), and print
 * every function's instruction count in the inliner's own metric, sorted
 * descending, with the INLINE_BODY_BUDGET marked. Answers the survey's
 * budget question: which wrapper-chain callees the 30-instruction budget
 * declines, and what budget would admit them.
 *
 *   node lab/wrapperchain-budget.mjs --row "ndarray/numeric.add-f32" \
 *     --build scalar --min 20
 */

import { parseArgs } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const LAB = dirname(fileURLToPath(import.meta.url));

const args = parseArgs({
  options: {
    row: { type: "string", default: "" },
    shape: { type: "string", default: "" },
    build: { type: "string", default: "default" },
    min: { type: "string", default: "20" },
  },
});

const { ROWS } = await import(new URL("./numerics/table.mjs", import.meta.url).href);
const { armSources, repoScopes, repoResolve } = await import(
  new URL("./numerics/harness.mjs", import.meta.url).href
);

const rowId = (r) => `${r.module}.${r.op}-${r.dtype}`;
const row = ROWS.find((r) => rowId(r) === args.values.row);
if (row === undefined) {
  process.stderr.write(`budget: no row ${args.values.row}\n`);
  process.exit(1);
}
const shapes = row.shapes ?? {};
const shapeKey = args.values.shape || Object.keys(shapes)[0];
const shape = shapes[shapeKey]?.shape ?? { n: 4096 };
const arms = armSources(row, shape, undefined);
const reps = shapes[shapeKey]?.reps ?? 400;
const config = { reps, ...shape };
const source = arms.libSource.replace(/\$\{(\w+)\}/g, (whole, key) => {
  const v = config[key];
  return v === undefined ? whole : String(v);
});

const build = args.values.build === "scalar" ? { features: [] } : undefined;
const compilerMod = await import(
  new URL("../packages/compiler/dist/src/index.js", import.meta.url).href
);
const checked = compilerMod.check(source, {
  path: "/budget/driver.rho",
  scopes: repoScopes,
  resolve: repoResolve,
  ...(build !== undefined ? { build } : {}),
});
if (!checked.ok) {
  process.stderr.write(
    `budget: check failed: ${checked.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}\n`,
  );
  process.exit(1);
}
const ir = compilerMod.lowerCheckedForTest(checked);
const { INLINE_BODY_BUDGET: budget, instrCount } = await import(
  new URL("../packages/compiler/dist/src/inline.js", import.meta.url).href
);
const min = Number(args.values.min);
const rows = [];
for (const fn of ir.funcs) {
  rows.push({ name: fn.name, count: instrCount(fn.body) });
}
rows.sort((a, b) => b.count - a.count);
process.stdout.write(`INLINE_BODY_BUDGET = ${budget}; functions >= ${min} instrs:\n`);
for (const r of rows) {
  if (r.count >= min) {
    process.stdout.write(`${String(r.count).padStart(5)}${r.count > budget ? "  over" : "      "}  ${r.name}\n`);
  }
}
