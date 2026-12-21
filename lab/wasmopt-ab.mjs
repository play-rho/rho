#!/usr/bin/env node
/**
 * The optional offline wasm-opt pass A/B (lab/results/wasmopt.json) — todo
 * 20's Codegen row, measured after it shipped. The pass (the CLI's `rho
 * build --wasm-opt[=1|2|3]` and `[build] wasm-opt = true`, packages/cli/src/
 * wasmopt.ts) hands the compiler's own emitted module to a locally installed
 * Binaryen `wasm-opt`; this script measures what that buys at run time on
 * the lab's four standard kernels.
 *
 * The A/B is one compiler, three flavors of the SAME module: the plain
 * emission, and the same bytes run through `wasm-opt --all-features
 * --debuginfo -O2` / `-O3` (exactly the invocation packages/cli/src/
 * wasmopt.ts makes). Each kernel compiles ONCE; the flavors differ only by
 * the pass. The exactness law: all three flavors print the identical
 * checksum line, held against the JavaScript replica of the kernel's exact
 * association (lab/kernels/*.mjs), and every in-process run balances to
 * zero live objects.
 *
 * The user law this record keeps: the pass is a RUN-PERFORMANCE lever. The
 * record frames run speed and instantiability only — module byte counts are
 * not a result here and appear nowhere, because a size win is not this
 * lane's goal and must never be reported as one. If the pass only shrank
 * bytes and did not help speed, the honest reading below would say so.
 *
 * Timing: min-of-25 interleaved rounds after 3 warm-ups in-process on V8
 * (main() called on the compiler's own host, flavors alternating inside
 * every round so all sides share the machine's load window), with the
 * 8-round churn guard (the guard's min must stay within 1.5x of the batch
 * min); min-of-25 interleaved `new WebAssembly.Module()` compilations for
 * the instantiability leg; min-of-15 interleaved whole-process `wasmtime
 * run` spawns after 1 warm-up with per-round stdout/exit/stderr equality.
 * The machine runs several parallel agent lanes — absolute walls are
 * provisional under the recorded load, and the within-record ratios are the
 * claims. The wasmtime leg's ratios carry each spawn's startup, so they are
 * the conservative bound; the V8 leg's kernel-only ratios are the reading.
 *
 * Then: pnpm build && node lab/wasmopt-ab.mjs [--rounds 25] [--smoke]
 *       [--out-dir lab/results]
 * --smoke compiles, optimizes and checks every kernel without timing or
 * writing the record.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "25" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 8;
const WARMUPS = 3;
const WASMTIME_ROUNDS = 15;

const load0 = osMod.loadavg();

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);
const { KERNELS, readRhoKernel, applySmallSizes, parseChecksum, checksumString } = await import(
  pathToFileURL(join(LAB, "common.mjs")).href
);
const mandelJs = await import(pathToFileURL(join(LAB, "kernels/mandel.mjs")).href);
const firJs = await import(pathToFileURL(join(LAB, "kernels/fir.mjs")).href);
const lumaJs = await import(pathToFileURL(join(LAB, "kernels/luma.mjs")).href);
const fnvJs = await import(pathToFileURL(join(LAB, "kernels/fnv.mjs")).href);

/** The JavaScript replica per kernel, the exactness oracle. */
const jsReplica = {
  mandel: (p) => checksumString(mandelJs.checksum(p.width, p.height, p.max_iter)),
  fir: (p) => checksumString(firJs.checksum(p.samples)),
  luma: (p) => checksumString(lumaJs.checksum(p.width, p.height, p.frames)),
  fnv: (p) => checksumString(fnvJs.checksumBigInt(p.bytes)),
};

// --- The wasm-opt binary (the same probe order packages/cli/src/wasmopt.ts keeps) ---

function resolveWasmOpt() {
  const env = process.env.RHO_WASM_OPT?.trim();
  if (env !== undefined && env !== "") {
    if (spawnSync(env, ["--version"], { encoding: "utf8" }).status !== 0) {
      throw new Error(`RHO_WASM_OPT names '${env}', but running it with --version failed`);
    }
    return { path: env, via: "RHO_WASM_OPT" };
  }
  for (const [path, via] of [
    ["wasm-opt", "PATH"],
    ["/opt/homebrew/bin/wasm-opt", "Homebrew"],
    ["/usr/local/bin/wasm-opt", "Homebrew"],
  ]) {
    if (path !== "wasm-opt" && !existsSync(path)) continue;
    const v = spawnSync(path, ["--version"], { encoding: "utf8" });
    if (v.status === 0) return { path, via, version: v.stdout.trim().split("\n")[0] };
  }
  throw new Error(
    "no wasm-opt binary resolvable (probed $PATH and the Homebrew locations; set RHO_WASM_OPT) — the harness needs the real binary",
  );
}

const WASMOPT = resolveWasmOpt();

/** Run the pass exactly as the CLI does, and return the optimized bytes. */
function wasmOptPass(wasm, level) {
  const dir = mkdtempSync(join(tmpdir(), "wasmopt-ab-"));
  try {
    const input = join(dir, "in.wasm");
    const output = join(dir, "out.wasm");
    writeFileSync(input, wasm);
    const proc = spawnSync(WASMOPT.path, ["--all-features", "--debuginfo", `-O${level}`, input, "-o", output], {
      encoding: "utf8",
    });
    if (proc.status !== 0) {
      throw new Error(`wasm-opt -O${level} failed (exit ${proc.status}): ${(proc.stderr ?? "").trim()}`);
    }
    const out = readFileSync(output);
    if (!WebAssembly.validate(new Uint8Array(out))) {
      throw new Error(`wasm-opt -O${level} wrote a module that fails WebAssembly.validate`);
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

// --- Compile once per kernel, optimize into the three flavors ----------------

const SIDES = ["plain", "o2", "o3"];
const FLAVORS = new Map(KERNELS.map((k) => [k.name, {}]));

for (const kernel of KERNELS) {
  const source = applySmallSizes(readRhoKernel(kernel.name), kernel);
  const compiled = compiler.compile(source);
  if (!compiled.ok || !compiled.wasm) {
    throw new Error(
      `${kernel.name}: failed to compile: ${compiled.diagnostics.map((d) => d.message).join("; ")}`,
    );
  }
  const plain = compiled.wasm;
  FLAVORS.get(kernel.name).plain = plain;
  FLAVORS.get(kernel.name).o2 = wasmOptPass(plain, 2);
  FLAVORS.get(kernel.name).o3 = wasmOptPass(plain, 3);
}

// --- Exactness: one checksum line, identical across flavors, JS-replica-held --

/** Instantiate one flavor with stdout captured; the caller runs main() itself. */
async function instantiateCaptured(wasm) {
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  return { instance, captured };
}

const exactness = {};
for (const kernel of KERNELS) {
  const flavors = FLAVORS.get(kernel.name);
  const lines = {};
  for (const side of SIDES) {
    const { instance, captured } = await instantiateCaptured(flavors[side]);
    instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) throw new Error(`${kernel.name}/${side} leaked ${live} object(s)`);
    lines[side] = parseChecksum(captured.text);
  }
  if (new Set(Object.values(lines)).size !== 1) {
    throw new Error(`${kernel.name}: the flavors disagree — ${JSON.stringify(lines)}`);
  }
  const replica = jsReplica[kernel.name](kernel.small);
  if (lines.plain !== replica) {
    throw new Error(`${kernel.name}: checksum ${lines.plain} disagrees with the JS replica ${replica}`);
  }
  exactness[kernel.name] = { checksum: lines.plain, js_replica_agrees: true };
}

// --- V8 leg ------------------------------------------------------------------

/**
 * One runner per flavor: main() called on the compiler's own host, the
 * printed line captured, the leak counter checked per run. The flavors
 * alternate inside every round, so the ratios are same-load comparable.
 */
async function v8Leg() {
  const record = {};
  for (const kernel of KERNELS) {
    const runners = {};
    const sinks = {};
    for (const side of SIDES) {
      sinks[side] = [];
      const wasm = FLAVORS.get(kernel.name)[side];
      let printed = "";
      const instance = await compiler.instantiateRho(wasm.slice(), (text, fd) => {
        if (fd === 1) printed += text;
      });
      const main = instance.exports.main;
      if (typeof main !== "function") throw new Error(`kernel '${kernel.name}' has no main`);
      const live = () => instance.exports.__rho_live_objects();
      runners[side] = () => {
        printed = "";
        const t0 = performance.now();
        main();
        const ms = performance.now() - t0;
        const alive = live();
        if (alive !== 0) throw new Error(`kernel '${kernel.name}/${side}' leaked ${alive} object(s)`);
        sinks[side].push(printed);
        return ms;
      };
    }
    for (const side of SIDES) for (let i = 0; i < WARMUPS; i++) runners[side]();
    const times = new Map(SIDES.map((s) => [s, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const side of SIDES) {
        times.get(side).push(runners[side]());
      }
    }
    for (const side of SIDES) {
      const seen = [...new Set(sinks[side])];
      if (seen.length !== 1) throw new Error(`'${kernel.name}/${side}' answered different outputs across runs`);
    }
    if (sinks[SIDES[0]][0] !== sinks.o2[0] || sinks[SIDES[0]][0] !== sinks.o3[0]) {
      throw new Error(`'${kernel.name}' stdout differs across the flavors`);
    }
    const wall = { checksum: parseChecksum(sinks[SIDES[0]][0]) };
    for (const side of SIDES) {
      const runs = times.get(side);
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      const min = Math.min(...batch);
      const reMin = Math.min(...re);
      wall[side] = {
        min_ms: round3(min),
        re_min_ms: round3(reMin),
        churn_ok: reMin <= min * 1.5,
        all: runs.map(round3),
      };
    }
    wall.ratio_o2 = round3(wall.o2.min_ms / wall.plain.min_ms);
    wall.ratio_o3 = round3(wall.o3.min_ms / wall.plain.min_ms);
    record[kernel.name] = wall;
  }
  return record;
}

// --- Instantiation leg: new WebAssembly.Module() per flavor -------------------

/**
 * The engine's pre-instantiation cost (parse, validate, compile) per
 * flavor, interleaved the same way. This is the instantiability half of the
 * record: the pass changes the module the engine must compile before the
 * first call.
 */
function instantLeg() {
  const record = {};
  for (const kernel of KERNELS) {
    for (let i = 0; i < WARMUPS; i++) {
      for (const side of SIDES) void new WebAssembly.Module(FLAVORS.get(kernel.name)[side].slice());
    }
    const times = new Map(SIDES.map((s) => [s, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const side of SIDES) {
        const t0 = performance.now();
        void new WebAssembly.Module(FLAVORS.get(kernel.name)[side].slice());
        times.get(side).push(performance.now() - t0);
      }
    }
    const wall = {};
    for (const side of SIDES) {
      const runs = times.get(side);
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      const min = Math.min(...batch);
      wall[side] = {
        min_ms: round3(min),
        re_min_ms: round3(Math.min(...re)),
        churn_ok: Math.min(...re) <= min * 1.5,
      };
    }
    wall.ratio_o2 = round3(wall.o2.min_ms / wall.plain.min_ms);
    wall.ratio_o3 = round3(wall.o3.min_ms / wall.plain.min_ms);
    record[kernel.name] = wall;
  }
  return record;
}

// --- wasmtime leg ------------------------------------------------------------

const WASMTIME_BIN = "/opt/homebrew/bin/wasmtime";

function wasmtimeVersion() {
  const v = spawnSync(WASMTIME_BIN, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  return v.status === 0 ? v.stdout.toString().trim() : undefined;
}

function wasmtimeRun(wasmPath) {
  const proc = spawnSync(WASMTIME_BIN, ["run", wasmPath], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return { status: proc.status, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function wasmtimeLeg() {
  const version = wasmtimeVersion();
  if (version === undefined) return { skipped: "wasmtime not runnable at /opt/homebrew/bin/wasmtime" };
  const dir = mkdtempSync(join(tmpdir(), "wasmopt-ab-wt-"));
  try {
    const paths = new Map();
    for (const kernel of KERNELS) {
      for (const side of SIDES) {
        const p = join(dir, `${kernel.name}-${side}.wasm`);
        writeFileSync(p, FLAVORS.get(kernel.name)[side]);
        paths.set(`${kernel.name}-${side}`, p);
      }
    }
    const record = { wasmtime: version };
    for (const kernel of KERNELS) {
      const reference = {};
      for (const side of SIDES) {
        const one = wasmtimeRun(paths.get(`${kernel.name}-${side}`));
        reference[side] = one;
        if (one.status !== 0) throw new Error(`'${kernel.name}/${side}' exited ${one.status}: ${one.stderr}`);
      }
      for (const side of SIDES.slice(1)) {
        if (reference[side].stdout !== reference[SIDES[0]].stdout) {
          throw new Error(`'${kernel.name}' stdout differs across flavors under wasmtime`);
        }
      }
      const times = new Map(SIDES.map((s) => [s, []]));
      for (let round = 0; round < WASMTIME_ROUNDS + 1; round++) {
        for (const side of SIDES) {
          const t0 = performance.now();
          const one = wasmtimeRun(paths.get(`${kernel.name}-${side}`));
          const ms = performance.now() - t0;
          if (
            one.status !== reference[side].status ||
            one.stdout !== reference[side].stdout ||
            one.stderr !== reference[side].stderr
          ) {
            throw new Error(`'${kernel.name}/${side}' round ${round} disagreed with its reference run`);
          }
          times.get(side).push(ms);
        }
      }
      const wall = {};
      for (const side of SIDES) {
        const runs = times.get(side);
        wall[side] = { min_ms: round3(Math.min(...runs)), all: runs.map(round3) };
      }
      wall.ratio_o2 = round3(wall.o2.min_ms / wall.plain.min_ms);
      wall.ratio_o3 = round3(wall.o3.min_ms / wall.plain.min_ms);
      record[kernel.name] = wall;
    }
    return record;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Driver ------------------------------------------------------------------

if (args.values.smoke) {
  console.log(`smoke: every kernel compiled and optimized with ${WASMOPT.version} (${WASMOPT.via}); exactness held`);
  for (const kernel of KERNELS) {
    console.log(`${kernel.name}: checksum ${exactness[kernel.name].checksum}`);
  }
  process.exit(0);
}

const v8 = await v8Leg();
const instant = instantLeg();
const wt = wasmtimeLeg();
const load1 = osMod.loadavg();

const record = {
  record:
    "the optional offline wasm-opt pass A/B: the lab's four standard kernels (SMALL parameter sets), one compiler, three flavors of the same module (the plain emission, and the same bytes through wasm-opt --all-features --debuginfo -O2 / -O3, exactly the invocation the CLI's pass makes)",
  date: new Date().toISOString(),
  machine: {
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model,
    load_1m_start: Math.round(load0[0] * 100) / 100,
    load_1m_end: Math.round(load1[0] * 100) / 100,
    note: "measured on a shared machine carrying several parallel agent lanes; absolute walls are provisional, the within-record ratios are the claims (the flavors alternate inside every round)",
  },
  wasmopt: { binary: WASMOPT.path, via: WASMOPT.via, version: WASMOPT.version, invocation: "--all-features --debuginfo -O{2,3}" },
  sizes: "SMALL parameter sets (the lab's own small configs) so the whole-spawn wasmtime leg stays affordable; the ratios are size-agnostic",
  v8_node: process.version,
  v8: {
    ...v8,
    method: `min-of-${ROUNDS} interleaved rounds after ${WARMUPS} warm-ups, rounds ${ROUNDS + 1}-${ROUNDS + GUARD_ROUNDS} churn guard (min within 1.5x of batch min); live objects == 0 per run`,
  },
  instant: {
    ...instant,
    method: `min-of-${ROUNDS} interleaved new WebAssembly.Module() compilations after ${WARMUPS} warm-ups, ${GUARD_ROUNDS} churn rounds — the engine's pre-instantiation cost per flavor`,
  },
  wasmtime: {
    ...wt,
    method: `min-of-${WASMTIME_ROUNDS} interleaved whole-process spawns after 1 warm-up; stdout/exit/stderr equality asserted per round — each spawn carries wasmtime startup, so these ratios are the conservative bound`,
  },
  exactness: {
    note: "every flavor prints the identical checksum line in-process and under wasmtime; the checksum is held against the JavaScript replica of the kernel's exact association (lab/kernels/*.mjs); every in-process run balances to zero live objects",
    kernels: exactness,
  },
  validity:
    "stdout equality across flavors per run (V8) and per round (wasmtime); live objects == 0 per in-process run; WebAssembly.validate on every optimized flavor; the churn_ok flags are the validity instrument, load_note carries the load",
  reading:
    "the ratios are optimized/plain per kernel per engine; 1.0 is parity. RUN-PERFORMANCE FRAMING ONLY: the record carries no module byte counts — a size win is not this lane's goal and is never reported as one. If wasm-opt only shrank bytes here and did not help speed, the honest answer is the ratios at or above 1.0.",
};

const outPath = join(args.values.outDir, "wasmopt.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
for (const engine of ["v8", "instant", "wasmtime"]) {
  const leg = record[engine];
  for (const kernel of KERNELS) {
    const wall = leg[kernel.name];
    if (wall) {
      console.log(
        `${engine} ${kernel.name}: plain ${wall.plain.min_ms} ms, o2 ${wall.o2.min_ms} ms (x${wall.ratio_o2}), o3 ${wall.o3.min_ms} ms (x${wall.ratio_o3})`,
      );
    }
  }
}
