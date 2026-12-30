#!/usr/bin/env node
/**
 * Interleaved A/B for the array-construction bulk-copy cures
 * (lab/results/bulkcopy-ab.json).
 *
 * The two compiler-side cures the algtail record's ndarray/array.from-f32
 * row named (lab/results/algtail-ab.json):
 *
 * 1. word-slot bulkcopy — bulkcopy.ts's recognition was byte-slots-only;
 *    the construction copy loops over word (4-byte) and wide (8-byte)
 *    slots now take the same one-instruction memory.copy (with the
 *    scalar-twin word loop kept for the one overlap direction memmove
 *    would get wrong).
 * 2. fill-then-overwrite fusion — `Array.new(n, zero)` followed by a
 *    counting copy loop that provably writes EVERY cell (whole-window
 *    proof: the copy's destination offset is 0 and its count is the
 *    fill's count) drops the dead zero fill; a partial overwrite keeps
 *    it (the conservative law the pin in test/bulkcopy-words.test.ts
 *    holds).
 *
 * The shapes, per the algtail split plus the ndarray copy family the
 * same law serves (each rides the library's own doors — `array.from`,
 * `array.copy`, `array.fromElements` — so the measurement is the
 * library's real cost, not a synthetic loop):
 *
 * - from-f32 / from-f64 / from-i32 / from-byte: `array.from[T](data,
 *   [n])` + `cellsOf` per pass (the algtail row's libPass spelling at
 *   n=4096 f32; the other widths widen the sweep);
 * - copy-f32 / copy-f64: `array.copy(a)` (the materialize contiguous
 *   arm) + `cellsOf` per pass over a contiguous rank-1 handle;
 * - fromElements-f32: the word-packed literal constructor.
 *
 * Protocol (the numerics harness's law, restated for one self-contained
 * probe): both compilers compile the SAME sources; the V8 leg
 * interleaves base/post rounds in one process (min-of-rounds per side),
 * the wasmtime leg alternates clocked spawns (min-of-rounds); the
 * checksum line, the exit status and the leak law (live objects == 0)
 * hold before any wall is recorded. Only within-record ratios are
 * claims; the machine load is sampled into the record and every
 * absolute wall is provisional under it.
 *
 * Usage: node lab/bulkcopy-ab.mjs [--base <dist>] [--rounds N]
 *   [--wasmtime-rounds N] [--out lab/results/bulkcopy-ab.json]
 *   [--label <tag>] [--skip-wasmtime]
 */

import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import os from "node:os";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    base: { type: "string", default: "/Users/ning/Developer/play-rho/rho/packages/compiler/dist" },
    rounds: { type: "string", default: "7" },
    "wasmtime-rounds": { type: "string", default: "3" },
    out: { type: "string", default: join(REPO, "lab/results/bulkcopy-ab.json") },
    label: { type: "string", default: "" },
    "skip-wasmtime": { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WT_ROUNDS = Number(args.values["wasmtime-rounds"]);
const load0 = os.loadavg();

const base = await import(pathToFileURL(join(args.values.base, "src/index.js")).href);
const post = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);

const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);

const SCOPES = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();

// -- kernels ------------------------------------------------------------------

const N = 4096;

/** The per-pass shapes. Each kernel fills `data` once at init, then runs
 * `reps` passes of {construct from the source, read the result's cells
 * into the checksum carrier} and prints one checksum line (the wrapping
 * i64 bit-pattern sum of the carrier's last state). */
function kernelSource({ ty, zero, ctor, reps }) {
  const ckStep = ckOf(ty);
  const init = ctor === "from"
    ? [
        `let mut data: Array[${ty}] = Array.new(n, ${zero});`,
        // A non-zero, non-uniform payload so the copy must move real bits
        // (an all-zero source would let a broken copy hide behind the fill).
        "let mut k = 0;",
        "while k < n {",
        `  data[k] = payload(k);`,
        "  k += 1;",
        "}",
        "let shape: Array[i32] = [n];",
      ]
    : ctor === "fromElements"
      ? [
          `let mut data: Array[${ty}] = Array.new(n, ${zero});`,
          "let mut k = 0;",
          "while k < n {",
          "  data[k] = payload(k);",
          "  k += 1;",
          "}",
          "let shape: Array[i32] = [n];",
        ]
      : [
          // copy: build the handle once, then copy it per pass.
          `let mut data: Array[${ty}] = Array.new(n, ${zero});`,
          "let mut k = 0;",
          "while k < n {",
          "  data[k] = payload(k);",
          "  k += 1;",
          "}",
          "let shape: Array[i32] = [n];",
          `let a = match array.from[${ty}](data, shape) { Ok(m) => m, Err(_) => return 1 };`,
        ];
  const pass =
    ctor === "from"
      ? [
          `let z = match array.from[${ty}](data, shape) { Ok(m) => m, Err(_) => return 1 };`,
          "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
        ]
      : ctor === "fromElements"
        ? [
            `let z = match array.fromElements[${ty}](data, shape) { Ok(m) => m, Err(_) => return 1 };`,
            "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
          ]
        : [
            `let z = match array.copy(a) { Ok(m) => m, Err(_) => return 1 };`,
            "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
          ];
  return `import "ndarray/array";

fn payload(k: i32) -> ${ty} {
  ${payloadExpr(ty)}
}

fn main() -> i32 {
  let n = ${N};
  ${joinLines(init)}
  let mut zdata: Array[${ty}] = data;
  let reps = ${reps};
  let mut r = 0;
  while r < reps {
    ${joinLines(pass)}
    r += 1;
  }
  let mut cki: i32 = 0;
  let mut ck: i64 = 0;
  while cki < n {
    ${ckStep}
    cki += 1;
  }
  print(ck);
  return 0;
}
`;
}

function payloadExpr(ty) {
  if (ty === "f32") return "return ((k * (-1640531535)) % 1024) as i32 as f32 / 16.0;";
  if (ty === "f64") return "return ((k * (-1640531535)) % 1024) as i32 as f64 / 16.0;";
  if (ty === "i32") return "return (k * (-1640531535)) % 1000003;";
  return "return ((k * (-1640531535)) % 251) as byte;"; // byte
}

function ckOf(ty) {
  // The numerics harness's bit-sum spellings (table-base.mjs).
  if (ty === "f32") return "ck = ck + (zdata[cki].toBits() as i64);";
  if (ty === "f64") return "ck = ck + zdata[cki].toBits();";
  if (ty === "i32") return "ck = ck + (zdata[cki] as i64);";
  return "ck = ck + (zdata[cki] as i64);"; // byte widens
}

function joinLines(lines) {
  return lines.join("\n  ");
}

const SHAPES = [
  { name: "from-f32", ty: "f32", zero: "0.0", ctor: "from" },
  { name: "from-f64", ty: "f64", zero: "0.0", ctor: "from" },
  { name: "from-i32", ty: "i32", zero: "0", ctor: "from" },
  { name: "from-byte", ty: "byte", zero: "0 as byte", ctor: "from" },
  { name: "copy-f32", ty: "f32", zero: "0.0", ctor: "copy" },
  { name: "copy-f64", ty: "f64", zero: "0.0", ctor: "copy" },
  { name: "fromElements-f32", ty: "f32", zero: "0.0", ctor: "fromElements" },
];
const REPS = 400;
// The wasmtime leg's kernel rides 10x the passes so the spawn + JIT floor
// stays noise against the compute it clocks.
const WT_REPS = REPS * 10;
const KERNELS = SHAPES.map((k) => ({ ...k, source: kernelSource({ ...k, reps: REPS }) }));
const WT_KERNELS = SHAPES.map((k) => ({ ...k, source: kernelSource({ ...k, reps: WT_REPS }) }));

// -- compile both sides --------------------------------------------------------

function compileOf(mod, kernel, side) {
  const project = mod.compileProject(kernel.source, {
    path: `/bulkcopy/${kernel.name}.rho`,
    scopes: SCOPES,
    resolve: RESOLVE,
  });
  if (!project.result.ok) {
    const dump = `/tmp/bulkcopy-fail-${side}-${kernel.name}.rho`;
    writeFileSync(dump, kernel.source);
    throw new Error(
      `${kernel.name} (${side}) failed to compile: ${project.result.diagnostics
        .map((d) => `${d.code}: ${d.message}`)
        .join("; ")} — source at ${dump}`,
    );
  }
  return project.result.wasm;
}

// -- runners -------------------------------------------------------------------

function stubs(capture) {
  const state = { memory: undefined };
  return {
    state,
    imports: {
      wasi_snapshot_preview1: {
        proc_exit: () => undefined,
        fd_write: (fd, iovs, iovsLen, nwritten) => {
          const view = new DataView(state.memory.buffer);
          let total = 0;
          for (let i = 0; i < iovsLen; i++) {
            const ptr = view.getUint32(iovs + i * 8, true);
            const len = view.getUint32(iovs + i * 8 + 4, true);
            if (capture) {
              for (let b = 0; b < len; b++) capture.push(view.getUint8(ptr + b));
            }
            total += len;
          }
          view.setUint32(nwritten, total, true);
          return 0;
        },
      },
      rho: { oom: () => { throw new Error("out of memory"); } },
    },
  };
}

async function instantiate(wasmBytes, capture) {
  const { state, imports } = stubs(capture);
  const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
  state.memory = instance.exports.memory;
  return instance.exports;
}

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() || "wasmtime";
}

const WASMTIME = args.values["skip-wasmtime"] ? null : detectWasmtime();

function wasmtimeRun(wasmBytes) {
  const dir = mkdtempSync(join(tmpdir(), "rho-bulkcopy-"));
  const path = join(dir, "k.wasm");
  try {
    writeFileSync(path, wasmBytes);
    const t0 = performance.now();
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], {
      encoding: "utf8",
    });
    const ms = performance.now() - t0;
    if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    if (proc.status !== 0) throw new Error(`wasmtime exited ${proc.status}: ${proc.stderr.trim()}`);
    return { ms, stdout: proc.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const best = (xs) => Math.min(...xs);

// -- the measurement -----------------------------------------------------------

const record = {
  schema: "bulkcopy-ab/1",
  record:
    "the bulkcopy lane's A/B for the array-construction cures: the word-slot bulkcopy generalization and the fill-then-overwrite fusion (whole-window proof, conservative)",
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.type()} ${os.release()} ${os.arch()}, ${os.cpus().length} cores, ${Math.round(
    os.totalmem() / 2 ** 20,
  )} MiB RAM; loadavg at start ${load0.map((x) => x.toFixed(2)).join("/")}`,
  method:
    "both compilers compile the same ndarray kernels (array.from / array.copy / array.fromElements + cellsOf per pass, one checksum line per main); the V8 leg interleaves base/post rounds in one process (best-of-rounds per side), the wasmtime leg alternates clocked spawns (best-of-rounds); exit status, checksum line and live-objects==0 hold before any wall is recorded",
  baseTree: args.values.base,
  postTree: join(REPO, "packages/compiler/dist"),
  label: args.values.label,
  n: N,
  reps: REPS,
  rounds: ROUNDS,
  wasmtimeRounds: WT_ROUNDS,
  rows: {},
};

for (const kernel of KERNELS) {
  const wasmBase = compileOf(base, kernel, "base");
  const wasmPost = compileOf(post, kernel, "post");

  const capBase = [];
  const capPost = [];
  const exportsBase = await instantiate(wasmBase.slice(), capBase);
  const exportsPost = await instantiate(wasmPost.slice(), capPost);

  // Warm both sides alike before any timed window (tier-up).
  for (let warm = 0; warm < 2; warm++) {
    exportsBase.main();
    exportsPost.main();
  }

  const baseRounds = [];
  const postRounds = [];
  for (let round = 0; round < ROUNDS; round++) {
    let t0 = performance.now();
    const exitBase = exportsBase.main();
    baseRounds.push(performance.now() - t0);
    t0 = performance.now();
    const exitPost = exportsPost.main();
    postRounds.push(performance.now() - t0);
    if (exitBase !== exitPost) {
      throw new Error(`${kernel.name}: exit ${exitBase} != ${exitPost}`);
    }
    if (round === 0) {
      // The checksum line must agree before any wall is recorded.
      const outBase = capBase.join("");
      const outPost = capPost.join("");
      capBase.length = 0;
      capPost.length = 0;
      if (outBase !== outPost) {
        throw new Error(`${kernel.name}: output differs — base ${JSON.stringify(outBase)} post ${JSON.stringify(outPost)}`);
      }
      kernel.checksum = outBase.trim();
    } else {
      capBase.length = 0;
      capPost.length = 0;
    }
  }

  const liveBase = exportsBase.__rho_live_objects();
  const livePost = exportsPost.__rho_live_objects();
  if (liveBase !== 0 || livePost !== 0) {
    throw new Error(`${kernel.name}: leak — live base ${liveBase}, post ${livePost}`);
  }

  const row = {
    checksum: kernel.checksum,
    v8: {
      baseMs: best(baseRounds),
      postMs: best(postRounds),
      baseRounds: baseRounds.map((x) => Number(x.toFixed(3))),
      postRounds: postRounds.map((x) => Number(x.toFixed(3))),
      ratio: best(baseRounds) / best(postRounds),
      perPassPostNs: (best(postRounds) * 1e6) / REPS,
    },
  };

  // The wasmtime leg: alternated clocked spawns over the 10x-reps kernel,
  // min per side (the spawn + JIT floor stays noise at this pass count).
  if (WASMTIME !== null) {
    const wtWasmBase = compileOf(base, WT_KERNELS.find((k) => k.name === kernel.name), "base-wt");
    const wtWasmPost = compileOf(post, WT_KERNELS.find((k) => k.name === kernel.name), "post-wt");
    const wtBase = [];
    const wtPost = [];
    for (let round = 0; round < WT_ROUNDS; round++) {
      const b = wasmtimeRun(wtWasmBase.slice());
      const p = wasmtimeRun(wtWasmPost.slice());
      if (b.stdout.trim() !== p.stdout.trim()) {
        throw new Error(`${kernel.name}: wasmtime output differs — ${b.stdout} vs ${p.stdout}`);
      }
      wtBase.push(b.ms);
      wtPost.push(p.ms);
    }
    row.wasmtime = {
      baseMs: best(wtBase),
      postMs: best(wtPost),
      baseRounds: wtBase.map((x) => Number(x.toFixed(1))),
      postRounds: wtPost.map((x) => Number(x.toFixed(1))),
      ratio: best(wtBase) / best(wtPost),
      reps: WT_REPS,
    };
  }

  record.rows[kernel.name] = row;
  const rV8 = row.v8.ratio.toFixed(3);
  const rWt = row.wasmtime ? ` wasmtime ${row.wasmtime.ratio.toFixed(3)}x` : "";
  console.log(
    `${kernel.name}: v8 ${row.v8.baseMs.toFixed(2)} -> ${row.v8.postMs.toFixed(2)} ms (${rV8}x speedup),` +
      ` per-pass ${row.v8.perPassPostNs.toFixed(0)} ns${rWt}`,
  );
}

record.loadavgEnd = os.loadavg().map((x) => x.toFixed(2));
writeFileSync(args.values.out, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${args.values.out}`);
