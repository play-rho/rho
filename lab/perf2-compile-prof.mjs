#!/usr/bin/env node
/**
 * Compile-side --cpu-prof driver (lane-perf2, lab-only).
 *
 * Compiles ONE representative corpus program N times through the shipped
 * `compile()` / `compileProject()` pipeline (the exact public API the CLI
 * calls, not the phased mirror lab/compspeed-profile.mjs spells), so one
 * `node --cpu-prof` run's samples all belong to that program. Prints the
 * wasm sha256 of the first and last compile (the byte-identity witness for
 * a before/after profiling pair) and the per-compile walls.
 *
 * Usage:
 *   node lab/perf2-compile-prof.mjs --name <entry> [--iters 6]
 *   node lab/perf2-compile-prof.mjs --list
 *
 * Profile it:
 *   node --cpu-prof --cpu-prof-dir lab/profiles/perf2 \
 *     --cpu-prof-name <entry>.cpuprofile lab/perf2-compile-prof.mjs --name <entry>
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";
import { compile } from "../packages/compiler/dist/src/index.js";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLES_DIR = join(ROOT, "examples");
const SHOWCASE_DIR = join(ROOT, "showcase");

const diskResolve = diskResolver();
const scope = (dir) => [{ dir, dependencies: repoDependencyTable() }];

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** A match with `arms` literal arms inside a counting loop — the
 * stack-safety.test.ts generator's shape at a size the fast suite can ride
 * (5000 arms, below the soak-class 20000 leg's scale). */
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

const CORPUS = {
  // SIMD-heavy + deep generic library (@rho-libs/kernels' conv stack).
  "kernels-conv": () => ({
    source: read("tests/kernels/conv.test.rho"),
    opts: { resolve: diskResolve, scopes: scope(join(ROOT, "tests/kernels")), path: join(ROOT, "tests/kernels/conv.test.rho") },
  }),
  // Wide generic kernels surface (into/matmul/broadcast families).
  "kernels-into": () => ({
    source: read("tests/kernels/into.test.rho"),
    opts: { resolve: diskResolve, scopes: scope(join(ROOT, "tests/kernels")), path: join(ROOT, "tests/kernels/into.test.rho") },
  }),
  // Wide-generic multi-module project with a match-heavy parser.
  mathpaper: () => ({
    source: read("showcase/mathpaper/main.rho"),
    opts: { resolve: diskResolve, scopes: scope(join(SHOWCASE_DIR, "mathpaper")), path: join(ROOT, "showcase/mathpaper/main.rho") },
  }),
  // Deep-inline numerics (nn/nn training loop, every helper a call).
  "nn-train": () => ({
    source: read("examples/nn-train.rho"),
    opts: { resolve: diskResolve, scopes: scope(EXAMPLES_DIR), path: join(EXAMPLES_DIR, "nn-train.rho") },
  }),
  // The heaviest multi-module showcase (imgkit): the compspeed corpus's
  // top wall.
  imgkit: () => ({
    source: read("showcase/imgkit/main.rho"),
    opts: { resolve: diskResolve, scopes: scope(join(SHOWCASE_DIR, "imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") },
  }),
  // Big-match lowering, single file, no imports.
  "match-5000": () => ({ source: loopMatchSource(5000), opts: {} }),
};

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};

if (arg("--list")) {
  for (const name of Object.keys(CORPUS)) console.log(name);
  process.exit(0);
}

const NAME = arg("--name");
const ITERS = Number(arg("--iters") ?? 6);
const OUT = arg("--out");
if (!NAME || !CORPUS[NAME]) {
  console.error(`usage: perf2-compile-prof.mjs --name <${Object.keys(CORPUS).join("|")}> [--iters N]`);
  process.exit(2);
}

const { source, opts } = CORPUS[NAME]();
const walls = [];
let firstHash = null;
let lastHash = null;
let lastWasm = null;
for (let i = 0; i < ITERS; i++) {
  const t = performance.now();
  const res = compile(source, opts);
  walls.push(performance.now() - t);
  if (!res.ok || !res.wasm) {
    console.error(`compile failed on iter ${i}: ${res.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ")}`);
    process.exit(1);
  }
  const h = createHash("sha256").update(res.wasm).digest("hex").slice(0, 16);
  if (i === 0) firstHash = h;
  lastHash = h;
  lastWasm = res.wasm;
}

console.log(
  `${NAME}: ${ITERS} compiles, walls ms [${walls.map((w) => w.toFixed(0)).join(", ")}] ` +
    `min ${Math.min(...walls).toFixed(0)}, sha256 first ${firstHash} last ${lastHash}`,
);

if (OUT) {
  writeFileSync(pathResolve(OUT), lastWasm);
  console.log(`wrote ${OUT}`);
}
