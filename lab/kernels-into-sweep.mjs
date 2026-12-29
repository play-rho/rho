// The kernels Into sweep: enumerate every `pub fn *Into*` of
// @rho-libs/kernels and report which ones no test file names. The
// coverage audit's set-difference, kept rerunnable so a new Into form
// lands with its block or names its reason.
//
//   python3 tools/memwatch.py run --timeout 120 -- node lab/kernels-into-sweep.mjs
//
// Zero arguments answers with the full table; `--gaps` prints only the
// zero-reference names grouped by source file. Exits 1 when a gap
// exists, 0 when every Into form is referenced (so a re-take can gate on
// it), and always prints the tallies either way.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const srcDir = join(root, "packages/rho-libs/kernels/src");
const refDirs = [
  join(root, "tests"),
  join(root, "examples"),
  join(root, "tools"),
];

function collectIntoNames() {
  const names = new Map(); // fn name -> sorted list of source files
  for (const file of readdirSync(srcDir).filter((f) => f.endsWith(".rho"))) {
    const text = readFileSync(join(srcDir, file), "utf8");
    for (const m of text.matchAll(/^pub fn ([A-Za-z0-9_]+)/gm)) {
      if (!m[1].includes("Into")) continue;
      const files = names.get(m[1]) ?? [];
      files.push(file.replace(/\.rho$/, ""));
      names.set(m[1], files);
    }
  }
  return names;
}

function collectTestText() {
  let text = "";
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        walk(p);
      } else if (/\.(rho|mjs|ts|md)$/.test(entry.name)) {
        text += readFileSync(p, "utf8");
      }
    }
  };
  for (const dir of refDirs) walk(dir);
  return text;
}

const gapsOnly = process.argv.includes("--gaps");
const names = collectIntoNames();
const text = collectTestText();

const gaps = [];
for (const [name, files] of [...names.entries()].sort()) {
  // A site spelling, not a substring: `.nameInto` (the call or the
  // manifest entry) — `scaleInto` must not count for `leInto`,
  // `conv2dValidIntoF32` must not count for `conv2dValidInto`.
  const re = new RegExp(`\\.${name}\\b`);
  if (!re.test(text)) gaps.push([name, files]);
}

if (!gapsOnly) {
  console.log(`Into forms: ${names.size} (${new Set([...names.values()].flat()).size} source modules)`);
  console.log(`referenced in tests/examples/tools: ${names.size - gaps.length}`);
}
console.log(`zero-reference Into forms: ${gaps.length}`);
const byModule = new Map();
for (const [name, files] of gaps) {
  for (const f of files) {
    const list = byModule.get(f) ?? [];
    list.push(name);
    byModule.set(f, list);
  }
}
for (const [mod, list] of [...byModule.entries()].sort()) {
  console.log(`  ${mod}: ${list.length} — ${list.sort().join(" ")}`);
}
process.exitCode = gaps.length > 0 ? 1 : 0;
