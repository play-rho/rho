// The string-pool pruned-tail corpus scan: compile every example, example
// project unit and lab kernel through the real pipeline and record, per
// program, the string pool's whole interning weight vs the live weight the
// segments carry. The difference is the pruned tail — the linear-memory
// address range below `heapStart` reserved for tree-shaken literals (the
// segments never carry it; `heapStart` keeps the whole-pool reservation,
// strpool.ts's law). The scan answers the one question the tail's
// reclamation turns on: does any corpus program's `heapStart` cross a 64 KiB
// page boundary, where the reserved tail would cost a real page?
//
// Usage: node lab/memfoot-poolscan.mjs [--json <out.json>]
// The std-heavy programs compile through the shared disk resolver and the
// examples scope table (`stdCompileOptions()`); the project units compile
// with their own directory's scope, std declared alongside.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { stdCompileOptions } from "./common.mjs";

const require = createRequire(import.meta.url);
const compiler = require("../packages/compiler/dist/src/index.js");

const ROOT = new URL("..", import.meta.url).pathname;
const STD_ROOT = join(ROOT, "packages/std/src");

const programs = [];
for (const f of readdirSync(join(ROOT, "examples"))) {
  if (f.endsWith(".rho") && !f.endsWith(".test.rho")) {
    programs.push({ name: "examples/" + f, path: join(ROOT, "examples", f) });
  }
}
for (const proj of readdirSync(join(ROOT, "examples/projects"))) {
  const base = join(ROOT, "examples/projects", proj);
  let dir;
  try {
    readdirSync(join(base, "src"));
    dir = join(base, "src");
  } catch {
    dir = base;
  }
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    continue;
  }
  for (const f of entries) {
    if (f.endsWith(".rho") && !f.includes(".test.")) {
      programs.push({ name: `projects/${proj}/${f}`, path: join(dir, f), dir });
    }
  }
}
for (const f of readdirSync(join(ROOT, "lab/kernels"))) {
  if (f.endsWith(".rho") && !f.endsWith("-simd.rho")) {
    programs.push({ name: "kernels/" + f, path: join(ROOT, "lab/kernels", f) });
  }
}

const rows = [];
let totalPruned = 0;
let totalWhole = 0;
let okCount = 0;
for (const prog of programs) {
  let report;
  try {
    const src = readFileSync(prog.path, "utf8");
    const opts = prog.dir
      ? {
          path: prog.path,
          resolve: (p) => {
            try {
              return readFileSync(join(prog.dir, p), "utf8");
            } catch {
              return null;
            }
          },
          scopes: [{ dir: prog.dir, dependencies: [{ name: "std", root: STD_ROOT }] }],
          build: { onReport: (r) => { report = r; } },
        }
      : { ...stdCompileOptions(), path: prog.path, build: { onReport: (r) => { report = r; } } };
    const compiled = compiler.compileProject(src, opts).result;
    if (!compiled.ok) {
      rows.push({ name: prog.name, error: compiled.diagnostics?.[0]?.message?.slice(0, 60) });
      continue;
    }
    okCount++;
    const live = report?.stringPoolBytes ?? 0;
    const pruned = report?.stringPoolPruned?.bytes ?? 0;
    const heapStart = report?.heapStart ?? 0;
    rows.push({
      name: prog.name,
      whole: live + pruned,
      live,
      pruned,
      heapStart,
      pagesWhole: Math.ceil(heapStart / 65536),
      pagesCompacted: Math.ceil((heapStart - pruned) / 65536),
    });
    totalPruned += pruned;
    totalWhole += live + pruned;
  } catch (e) {
    rows.push({ name: prog.name, error: String(e).slice(0, 60) });
  }
}

const jsonIdx = process.argv.indexOf("--json");
const jsonOut = jsonIdx >= 0 ? process.argv[jsonIdx + 1] : undefined;
const summary = {
  programs: rows.length,
  compiled: okCount,
  withPrunedTail: rows.filter((r) => (r.pruned ?? 0) > 0).length,
  totalWholePoolBytes: totalWhole,
  totalPrunedTailBytes: totalPruned,
  pageCrossingPrograms: rows.filter((r) => !r.error && r.pagesWhole > r.pagesCompacted).length,
};
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ summary, rows }, (_, v) => (typeof v === "bigint" ? Number(v) : v), 1));

rows.sort((a, b) => (b.pruned ?? 0) - (a.pruned ?? 0));
for (const r of rows.slice(0, 15)) {
  if (r.error) console.log(`${r.name}: ERR ${r.error}`);
  else console.log(`${r.name}: whole ${r.whole} live ${r.live} pruned ${r.pruned} heapStart ${r.heapStart} pages ${r.pagesWhole}->${r.pagesCompacted}`);
}
console.log(
  `\nok ${okCount}/${rows.length}; with pruned tail ${summary.withPrunedTail}; ` +
    `whole ${totalWhole} B; PRUNED-TOTAL ${totalPruned} B; page-crossing ${summary.pageCrossingPrograms}`,
);
