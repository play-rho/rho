#!/usr/bin/env node
/**
 * The wrapper-chain survey probe: compile one census row's library driver
 * and dump the IR of the named functions around the passes that decide the
 * wrapper chain's fate (inline, devirt-inter, rc-insert).
 *
 *   node lab/wrapperchain-survey.mjs --row "kernels/bytes.copyInto-byte" \
 *     --fns "copyInto,copyCore" --after inline,rc-insert --build scalar
 *
 * --build scalar compiles with features:[] (the parity floor's build);
 * the default build is the accelerated one. The dump rides
 * RHO_PIPELINE_TRACE=2 (per-pass IR text on stderr), so nothing here
 * re-implements the pipeline.
 */

import { parseArgs } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const LAB = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    row: { type: "string", default: "" },
    shape: { type: "string", default: "" },
    fns: { type: "string", default: "" },
    after: { type: "string", default: "inline,rc-insert" },
    build: { type: "string", default: "default" },
  },
});

const { ROWS } = await import(new URL("./numerics/table.mjs", import.meta.url).href);
const { armSources, repoScopes, repoResolve } = await import(
  new URL("./numerics/harness.mjs", import.meta.url).href
);

const rowId = (r) => `${r.module}.${r.op}-${r.dtype}`;
const row = ROWS.find((r) => rowId(r) === args.values.row);
if (row === undefined) {
  process.stderr.write(`survey: no row ${args.values.row}\n`);
  process.exit(1);
}
const shapes = row.shapes ?? {};
const shapeKey = args.values.shape || Object.keys(shapes)[0];
const shape = shapes[shapeKey]?.shape ?? { n: 4096 };
const arms = armSources(row, shape, undefined);
const reps = shapes[shapeKey]?.reps ?? 400;
// The config keys (`reps`, `n`, ...) substitute; the language's own
// interpolation tokens (${ck}, ${ms}) stay for the compiler to read.
const config = { reps, ...shape };
const source = arms.libSource.replace(/\$\{(\w+)\}/g, (whole, key) => {
  const v = config[key];
  return v === undefined ? whole : String(v);
});

const build = args.values.build === "scalar" ? { features: [] } : undefined;

process.env.RHO_PIPELINE_TRACE = "2";
const errChunks = [];
const origErrWrite = process.stderr.write;
process.stderr.write = (chunk) => {
  errChunks.push(chunk);
  return true;
};
const compilerMod = await import(
  new URL("../packages/compiler/dist/src/index.js", import.meta.url).href
);
const result = compilerMod.compileProject(source, {
  path: "/survey/driver.rho",
  scopes: repoScopes,
  resolve: repoResolve,
  ...(build !== undefined ? { build } : {}),
});
process.stderr.write = origErrWrite;
if (!result.result.ok) {
  process.stderr.write(
    `survey: compile failed: ${result.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}\n`,
  );
  process.exit(1);
}

// The trace prints one header line per pass record with the pass's name and
// the dump after it. Split on the pass headers.
const trace = errChunks.join("");
const wantedAfter = args.values.after.split(",").map((s) => s.trim()).filter(Boolean);
const needles = args.values.fns.split(",").map((s) => s.trim()).filter(Boolean);

// Pass records print `[pipeline] <name> ...` headers, the dump after
// `[pipeline] <name> dump:` — slice each record to the next header.
const headerRe = /^\[pipeline\] (\S+)[^\n]*(\n\[pipeline\] \1 dump:\n)?/gm;
const passes = [];
const starts = [];
let m;
while ((m = headerRe.exec(trace)) !== null) {
  starts.push({ name: m[1], at: m.index, dumpAt: m.index + (m[2]?.length ?? 0) });
}
for (let i = 0; i < starts.length; i++) {
  const cur = starts[i];
  const end = i + 1 < starts.length ? starts[i + 1].at : trace.length;
  passes.push({ name: cur.name, body: trace.slice(cur.dumpAt, end) });
}

process.stdout.write(`passes: ${passes.map((p) => p.name).join(", ")}\n\n`);

function dumpFunctions(body, labels) {
  const lines = body.split("\n");
  const out = [];
  let current = null;
  for (const line of lines) {
    const fn = line.match(/^fn (\S+)/);
    if (fn !== null) {
      current = fn[1];
      if (labels.some((l) => current === l || current.includes(l))) {
        out.push(line);
        continue;
      }
      current = null;
      continue;
    }
    if (current !== null) out.push(line);
  }
  return out.join("\n");
}

for (const name of wantedAfter) {
  const p = passes.find((x) => x.name === name);
  if (p === undefined) {
    process.stdout.write(`(no pass ${name})\n`);
    continue;
  }
  process.stdout.write(`===== after ${name} =====\n`);
  process.stdout.write(dumpFunctions(p.body, needles));
  process.stdout.write("\n");
}
