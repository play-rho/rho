#!/usr/bin/env node
/**
 * Frontend profile driver (lab-only): exercises exactly the lex + parse +
 * check path that runs on every playground keystroke and every one-shot
 * compile, with no backend phases, so a CPU profile attributes its samples
 * to the frontend alone.
 *
 *   node --cpu-prof --cpu-prof-dir=<dir> lab/lexparse-profile.mjs
 *
 * Three legs, mirroring the real hot paths:
 *   scale      a generated 150-file project (the lab/incremental-scaling.mjs
 *              shape, ~10 functions per file) checked through buildProject —
 *              the multi-module name-resolution walk;
 *   wide       one generated wide-match single file (20k arms) through
 *              parse + checkModule — the parser's big-switch recovery path;
 *   midsize    examples/parallel-filter.rho (the largest example) through
 *              parse + checkModule — the playground type-check-on-keystroke
 *              analog at its worst realistic size.
 *
 * Each leg runs REPEAT rounds after warmup so the profile's inline caches
 * reflect steady state, not the first compile.
 */

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");
const REPEAT = Number(process.argv[2] ?? 6);

const { parse } = await import(join(DIST, "parser.js"));
const { tokenize } = await import(join(DIST, "lexer.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { buildProject } = await import(join(DIST, "project.js"));

// ---------- scale leg: 150 generated files ----------

const FILE_COUNT = 150;
const FUNCS_PER_FILE = 10;

const dir = mkdtempSync(join(tmpdir(), "rho-lexparse-profile-"));
const lib = join(dir, "lib");
mkdirSync(lib, { recursive: true });

const fileSource = (i) => {
  const parts = [];
  for (let f = 0; f < FUNCS_PER_FILE - 1; f++) {
    parts.push(`fn helper_${i}_${f}(x: i32) -> i32 {
  let mut acc = x + ${f};
  for j in 0..x { if j % 3 == 0 { acc += j; } else { acc -= j / 2; } }
  return acc;
}`);
  }
  parts.push(`fn helper_${i}_${FUNCS_PER_FILE - 1}(x: i32) -> i32 {
  let mut acc = x * 2;
  for j in 0..x { acc += j % 7; }
  return acc;
}`);
  const calls = Array.from({ length: FUNCS_PER_FILE - 1 }, (_, f) => `  total += helper_${i}_${f}(x);`).join("\n");
  parts.push(`pub fn entry_${i}(x: i32) -> i32 {
  let mut total = helper_${i}_${FUNCS_PER_FILE - 1}(x);
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
};

for (let i = 0; i < FILE_COUNT; i++) {
  const file = join(lib, `mod${i}.rho`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSyncLite(file, fileSource(i));
}

function writeFileSyncLite(file, text) {
  writeFileSync(file, text);
}

const rootSource = () => {
  const imports = Array.from({ length: FILE_COUNT }, (_, i) => `import "lib/mod${i}";`).join("\n");
  const calls = Array.from({ length: FILE_COUNT }, (_, i) => `    total += mod${i}.entry_${i}(i);`).join("\n");
  return `${imports}

fn main() -> i32 {
  let mut total = 0;
  for i in 0..${FILE_COUNT} {
${calls}
  }
  return total;
}
`;
};

const diskResolve = diskResolver();

function runScale() {
  const root = join(dir, "main.rho");
  writeFileSyncLite(root, rootSource());
  const check = buildProject(rootSource(), {
    path: root,
    resolve: diskResolve,
    scopes: [{ dir, dependencies: repoDependencyTable() }],
  });
  if (!check.ok) {
    throw new Error("scale leg failed check: " + check.diagnostics.slice(0, 3).map((d) => d.message).join("; "));
  }
}

// ---------- wide leg: 20k-arm match ----------

function wideMatchSource(arms) {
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

const WIDE = wideMatchSource(20000);

function runWide() {
  const parsed = parse(WIDE);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  if (!checked.ok) throw new Error("wide leg failed check");
}

// ---------- midsize leg: the largest example, parse + check ----------

const MID_FILE = join(ROOT, "examples", "parallel-filter.rho");
const MID = readFileSync(MID_FILE, "utf8");

function runMidsize() {
  // The playground type-check analog: one file, its std imports resolved the
  // way the CLI resolves them — buildProject's lex + parse + resolve + check
  // walk over the root file and every module it pulls in.
  const checked = buildProject(MID, {
    path: MID_FILE,
    resolve: diskResolve,
    scopes: [{ dir: join(ROOT, "examples"), dependencies: repoDependencyTable() }],
  });
  if (!checked.ok) throw new Error("midsize leg failed check");
}

// ---------- drive ----------

const legs = [
  ["midsize", runMidsize],
  ["wide", runWide],
  ["scale", runScale],
];

// Warmup: two rounds of everything so the JIT reaches steady state.
for (const [name, run] of legs) {
  run();
  run();
}
console.error(`warm: midsize ${MID.length} B, wide ${WIDE.length} B, scale ${FILE_COUNT} files`);

// Marked steady-state rounds: the profile reader keys on these markers.
for (let r = 0; r < REPEAT; r++) {
  for (const [name, run] of legs) {
    const t = performance.now();
    run();
    const dt = performance.now() - t;
    console.error(`round ${r} ${name}: ${dt.toFixed(1)} ms`);
  }
}

// Keep the temp dir alive until the end (profiling covers it), then clean up.
rmSync(dir, { recursive: true, force: true });
console.error("done");
