#!/usr/bin/env node
/**
 * Compile-side --cpu-prof driver for the perf3 round (lab-only).
 *
 * perf2-compile-prof.mjs's shape carried forward: compiles ONE
 * representative corpus program N times through the shipped `compile()`
 * pipeline (the exact public API the CLI calls), so one `node --cpu-prof`
 * run's samples all belong to that program. Prints the wasm sha256 of the
 * first and last compile (the byte-identity witness for a before/after
 * profiling pair) and the per-compile walls.
 *
 * The perf3 corpus widens perf2's six shapes toward the kernel side of
 * the oir-parity corpus: the lab/kernels compute programs (json, fft,
 * resize, fir-simd, nndot-simd, luma, mandel), two feature-showcase
 * examples (word-frequency, arc-dial), the heaviest multi-module showcase
 * (imgkit) and the wide-generic kernels project (tests/kernels/conv) —
 * every entry below compiles through the same pipeline the parity gate
 * drives.
 *
 * Usage:
 *   node lab/perf3-compile-prof.mjs --name <entry> [--iters 6]
 *   node lab/perf3-compile-prof.mjs --list
 *
 * Profile it:
 *   node --cpu-prof --cpu-prof-dir lab/profiles/perf3 \
 *     --cpu-prof-name <entry>.cpuprofile lab/perf3-compile-prof.mjs --name <entry>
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
const KERNELS_DIR = join(ROOT, "lab/kernels");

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

const KERNEL = (name) => () => ({
  source: read(`lab/kernels/${name}.rho`),
  opts: { resolve: diskResolve, scopes: scope(KERNELS_DIR), path: join(KERNELS_DIR, `${name}.rho`) },
});

const CORPUS = {
  // The std/json parse kernel — the biggest single lab program (parser
  // recursion, string/number scanners, tagged unions).
  "kernel-json": KERNEL("json"),
  // Numerics: radix-2 FFT over f64 arrays.
  "kernel-fft": KERNEL("fft"),
  // Image ops: the resize pipeline (240 lines, nested loops).
  "kernel-resize": KERNEL("resize"),
  // SIMD lane programs (the vectorizer's active surface).
  "kernel-fir-simd": KERNEL("fir-simd"),
  "kernel-nndot-simd": KERNEL("nndot-simd"),
  // Small scalar kernels (compile-fast floor of the corpus).
  "kernel-luma": KERNEL("luma"),
  "kernel-mandel": KERNEL("mandel"),
  // Feature showcase: traits, maps, tuples.
  "example-word-frequency": () => ({
    source: read("examples/word-frequency.rho"),
    opts: { resolve: diskResolve, scopes: scope(EXAMPLES_DIR), path: join(EXAMPLES_DIR, "word-frequency.rho") },
  }),
  // Feature showcase: graphics/svg, arcs and strokes.
  "example-arc-dial": () => ({
    source: read("examples/arc-dial.rho"),
    opts: { resolve: diskResolve, scopes: scope(EXAMPLES_DIR), path: join(EXAMPLES_DIR, "arc-dial.rho") },
  }),
  // Deep-inline numerics (nn training loop, every helper a call).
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
  // Wide generic kernels surface (conv stack over @rho-libs/kernels).
  "kernels-conv": () => ({
    source: read("tests/kernels/conv.test.rho"),
    opts: { resolve: diskResolve, scopes: scope(join(ROOT, "tests/kernels")), path: join(ROOT, "tests/kernels/conv.test.rho") },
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
  console.error(`usage: perf3-compile-prof.mjs --name <${Object.keys(CORPUS).join("|")}> [--iters N]`);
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
