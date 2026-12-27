#!/usr/bin/env node
/**
 * Compute-kernel lane runner (the compute-kernel measurement row): measures the three
 * compute kernels — fft, resize, json — in the two implementations and
 * writes the record to `lab/results/compute-baseline.json`, printing a
 * human table on stdout. The four-kernel baseline (`lab/run.mjs` and
 * `results/baseline.json`) is left alone: that file feeds the site, the
 * regression goldens and the Rust/prebuilt artifacts, and this lane adds no
 * Rust column.
 *
 * Per kernel it measures:
 *   - rho:   compiled by @play-rho/compiler (the json kernel through the
 *            builtin `std` dependency route, the CLI's own) and run in Node
 *            via WebAssembly.instantiate with rho's WASI host shim. Startup
 *            is recorded separately (compile, instantiate, first call). The
 *            program also runs through `wasmtime` on PATH when present
 *            (those numbers include CLI process start and engine compile).
 *   - js:    the plain JavaScript implementations in `lab/kernels/*.mjs`.
 *
 * Method — the house one, identical to `lab/run.mjs`: 3 warm-up calls, then
 * the MIN of 9 wall-clock times (performance.now) per implementation,
 * churn-guarded — 3 further runs whose min must stay within 1.5x of the
 * batch min (the verdict is recorded beside the numbers). The timed unit is
 * the same everywhere: deterministic input generation, the self-checks, the
 * kernel, and the exact checksum; rho prints the checksum line inside the
 * timed main(), the JavaScript checksums return to the host, which prints
 * nothing. Both implementations run the same self-checks in the timed unit
 * (fft's N=8 direct-DFT comparison, resize's 4x4 hand check, json's
 * generation tally vs the parsed walk), so a wrong kernel cannot print a
 * checksum here. Time is recorded, never asserted.
 *
 * The runner asserts the rho and js checksums agree (default and small)
 * before recording anything.
 *
 * Usage: pnpm build && node lab/compute-run.mjs
 * (`--out <path>` records under a different results file, relative to
 * `lab/`, and leaves the committed record alone.)
 */

const outArg = process.argv.indexOf("--out");
const OUT_OVERRIDE = outArg !== -1 ? process.argv[outArg + 1] : undefined;

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { compile, compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import {
  COMPUTE_KERNELS,
  applySmallSizes,
  checksumString,
  instantiateRhoProgram,
  instantiateRhoProgramWithStd,
  parseChecksum,
  readRhoKernel,
  stdCompileOptions,
} from "./common.mjs";

const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));
const RESULTS_JSON = OUT_OVERRIDE ? `${LAB_DIR}${OUT_OVERRIDE}` : `${LAB_DIR}results/compute-baseline.json`;

const WARMUPS = 3;
const TIMED_RUNS = 9;
const WASMTIME_WARMUPS = 1;
const WASMTIME_RUNS = 9;
// The churn guard: this many further runs after the timed batch, and the
// factor their min may exceed the batch min by before the verdict flips.
const CHURN_RUNS = 3;
const CHURN_FACTOR = 1.5;

const fftJs = (await import("./kernels/fft.mjs")).checksum;
const resizeJs = (await import("./kernels/resize.mjs")).checksum;
const jsonJs = (await import("./kernels/json.mjs")).checksum;

const jsCall = {
  fft: (p) => checksumString(fftJs(p.points)),
  resize: (p) => checksumString(resizeJs(p.width, p.height)),
  json: (p) => checksumString(jsonJs(p.bytes_target)),
};

/** Which kernels compile through the builtin std dependency route. */
const STD_KERNELS = new Set(["json"]);

/** Compile one kernel source by its route (single file, or project + std). */
function compileOnce(name, source) {
  if (STD_KERNELS.has(name)) {
    return compileProject(source, stdCompileOptions()).result;
  }
  return compile(source);
}

/**
 * The house timing: `warmups` untimed calls, then `runs` timed ones, then a
 * churn re-check of CHURN_RUNS further runs whose min must stay within
 * CHURN_FACTOR of the batch min. Returns the guard in the shape the record
 * stores ({min, reMin, ok, max}); the column's wall is `guard.min`.
 */
function churnGuarded(fn, warmups, runs) {
  for (let i = 0; i < warmups; i++) fn();
  const batch = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    batch.push(performance.now() - t0);
  }
  const reBatch = [];
  for (let i = 0; i < CHURN_RUNS; i++) {
    const t0 = performance.now();
    fn();
    reBatch.push(performance.now() - t0);
  }
  const min = Math.min(...batch);
  const reMin = Math.min(...reBatch);
  return {
    min,
    reMin,
    ok: reMin <= CHURN_FACTOR * min,
    max: Math.max(...batch, ...reBatch),
  };
}

function detect(cmd, args) {
  const probe = spawnSync(cmd, args, { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim().split("\n")[0];
}

function round(x) {
  return Math.round(x * 100) / 100;
}

/** Run the rho program through the wasmtime CLI; returns the churn guard. */
function runWithWasmtime(wasmBytes, expectLine) {
  const dir = mkdtempSync(join(tmpdir(), "rho-compute-"));
  const path = join(dir, "kernel.wasm");
  try {
    writeFileSync(path, wasmBytes);
    const invoke = () => {
      const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], {
        encoding: "utf8",
      });
      if (proc.error || proc.status !== 0) {
        throw new Error(`wasmtime failed: ${proc.stderr?.trim() || proc.error?.message}`);
      }
      // --invoke prints the program's stdout plus main's return value; the
      // kernel line must appear and carry the expected checksum.
      const match = /^checksum (-?\d+)$/m.exec(proc.stdout);
      if (!match || match[1] !== expectLine) {
        throw new Error(`wasmtime checksum mismatch: expected '${expectLine}', got '${proc.stdout.trim()}'`);
      }
    };
    return churnGuarded(invoke, WASMTIME_WARMUPS, WASMTIME_RUNS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function formatTable(headers, rows, alignments) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) =>
    "| " +
    cells
      .map((c, i) => {
        const s = String(c);
        return alignments[i] === "r" ? s.padStart(widths[i]) : s.padEnd(widths[i]);
      })
      .join(" | ") +
    " |";
  const sep =
    "|" +
    widths.map((w, i) => (alignments[i] === "r" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") +
    "|";
  return [line(headers), sep, ...rows.map(line)].join("\n");
}

async function main() {
  const wasmtimeVersion = detect("wasmtime", ["--version"]);

  console.log("rho compute-kernel lane");
  console.log(`Node ${process.version} (V8 ${process.versions.v8}), ${os.cpus()[0].model}`);
  console.log(`wasmtime: ${wasmtimeVersion ?? "not found on PATH (column skipped)"}`);
  console.log(
    "Method: 3 warm-ups, min of 9 wall-clock per implementation, churn-guarded (3 re-runs within 1.5x of the batch min); timed unit = input generation + self-checks + kernel + checksum",
  );
  console.log("");

  const compiler = { compile, compileProject, instantiateRho };
  const results = {};
  const churnGuards = {};

  for (const kernel of COMPUTE_KERNELS) {
    // --- rho, default sizes: untimed pass fixes the golden line ---
    const source = readRhoKernel(kernel.name);
    const untimed = STD_KERNELS.has(kernel.name)
      ? await instantiateRhoProgramWithStd(compiler, source)
      : await instantiateRhoProgram(compiler, source);
    untimed.instance.exports.main();
    const goldenLine = parseChecksum(untimed.captured.text);

    const tCompile0 = performance.now();
    const compiled = compileOnce(kernel.name, source);
    if (!compiled.ok || !compiled.wasm) {
      throw new Error(`${kernel.name}.rho failed to compile on the timed pass`);
    }
    const compileMs = performance.now() - tCompile0;

    const tInstantiate0 = performance.now();
    const timedCaptured = { text: "" };
    const instance = await instantiateRho(compiled.wasm.slice(), (chunk) => {
      timedCaptured.text += chunk;
    });
    const instantiateMs = performance.now() - tInstantiate0;

    const pagesBefore = instance.exports.memory.buffer.byteLength;
    const tFirst0 = performance.now();
    instance.exports.main();
    const firstCallMs = performance.now() - tFirst0;
    const pagesAfter = instance.exports.memory.buffer.byteLength;

    const rhoGuard = churnGuarded(() => {
      timedCaptured.text = "";
      instance.exports.main();
      const line = parseChecksum(timedCaptured.text);
      if (line !== goldenLine) throw new Error(`${kernel.name}: rho checksum drifted between runs`);
    }, WARMUPS, TIMED_RUNS);
    const rhoMs = rhoGuard.min;
    const liveObjects = instance.exports.__rho_live_objects();
    if (liveObjects !== 0) {
      throw new Error(`${kernel.name}: ${liveObjects} heap objects left alive after main()`);
    }

    const wasmtimeGuard = wasmtimeVersion ? runWithWasmtime(compiled.wasm, goldenLine) : null;
    const wasmtimeMs = wasmtimeGuard !== null ? wasmtimeGuard.min : null;

    // --- rho, small sizes (the golden checksums the regression test uses) ---
    const smallSource = applySmallSizes(source, kernel);
    const smallRun = STD_KERNELS.has(kernel.name)
      ? await instantiateRhoProgramWithStd(compiler, smallSource)
      : await instantiateRhoProgram(compiler, smallSource);
    smallRun.instance.exports.main();
    const smallLine = parseChecksum(smallRun.captured.text);
    if (smallRun.instance.exports.__rho_live_objects() !== 0) {
      throw new Error(`${kernel.name}: small run leaks heap objects`);
    }

    // --- js, both sizes; the checksums must agree before anything records ---
    const jsDefault = jsCall[kernel.name](kernel.defaults);
    const jsSmall = jsCall[kernel.name](kernel.small);
    if (jsDefault !== goldenLine) {
      throw new Error(`${kernel.name}: js checksum ${jsDefault} disagrees with rho's ${goldenLine}`);
    }
    if (jsSmall !== smallLine) {
      throw new Error(`${kernel.name}: js small checksum ${jsSmall} disagrees with rho's ${smallLine}`);
    }
    const jsGuard = churnGuarded(() => jsCall[kernel.name](kernel.defaults), WARMUPS, TIMED_RUNS);
    const jsMs = jsGuard.min;

    results[kernel.name] = {
      description: kernel.description,
      params: kernel.params,
      small_params: kernel.smallParams,
      checksum_definition: kernel.checksumKind,
      checksums: {
        default: goldenLine,
        small: smallLine,
        js_default: jsDefault,
        js_small: jsSmall,
      },
      rho_ms: round(rhoMs),
      js_ms: round(jsMs),
      wasmtime_ms: wasmtimeMs !== null ? round(wasmtimeMs) : null,
      ratio_js: round(rhoMs / jsMs),
      bytes: compiled.wasm.length,
      churn_guard: rhoGuard,
      startup: {
        compile_ms: round(compileMs),
        instantiate_ms: round(instantiateMs),
        first_call_ms: round(firstCallMs),
      },
      memory_growth_pages: (pagesAfter - pagesBefore) / 65536,
    };
    churnGuards[`${kernel.name}:rho`] = rhoGuard;
    churnGuards[`${kernel.name}:js`] = jsGuard;
    if (wasmtimeGuard !== null) churnGuards[`${kernel.name}:wasmtime`] = wasmtimeGuard;

    console.log(
      `${kernel.name}: measured (checksum default ${goldenLine}, small ${smallLine})`,
    );
  }

  const record = {
    date: new Date().toISOString().slice(0, 10),
    machine: {
      node: process.version,
      v8: process.versions.v8,
      cpu: os.cpus()[0].model,
      os: `${os.platform()} ${os.arch()} ${os.release()}`,
      wasmtime: wasmtimeVersion,
      // Sampled when the record is written — after the timed session — so
      // the numbers carry the load they were taken under.
      load_1m: os.loadavg()[0].toFixed(2),
      load_15m: os.loadavg()[2].toFixed(2),
    },
    method:
      "min-of-9 timed runs (performance.now) after 3 warm-ups per implementation, " +
      "churn-guarded (see churn_guard); the timed unit is deterministic input generation + " +
      "the kernel's in-code self-checks + exact checksum (rho prints the checksum line inside " +
      "the timed main, js returns it to the host). rho modules are compiled by @play-rho/compiler " +
      "(json through the builtin std dependency route) and run in Node via WebAssembly.instantiate " +
      "with rho's WASI host shim; startup (compile, instantiate, first call) is recorded " +
      "separately. wasmtime numbers are CLI process spawns (one warm-up, min of 9) and include " +
      "process start and engine compile. memory_growth_pages is the linear-memory growth in " +
      "64 KiB pages observed over one default rho run.",
    load_note:
      "min-of-9 timed runs per column after 3 warm-ups, then a churn re-check " +
      `(3 further runs, min within ${CHURN_FACTOR}x of the batch min); recorded per kernel ` +
      "for the rho column and globally per column kind; the machine may carry parallel lanes " +
      "— medians lie, the min with a re-check does not",
    kernels: results,
    churn_guard: churnGuards,
  };

  mkdirSync(`${LAB_DIR}results`, { recursive: true });
  writeFileSync(RESULTS_JSON, JSON.stringify(record, null, 2) + "\n");

  const rows = COMPUTE_KERNELS.map((kernel) => {
    const r = results[kernel.name];
    return [
      kernel.name,
      kernel.params,
      r.rho_ms.toFixed(1),
      r.js_ms.toFixed(1),
      r.wasmtime_ms !== null ? r.wasmtime_ms.toFixed(1) : "n/a",
      r.ratio_js.toFixed(2),
      r.bytes.toLocaleString("en-US"),
      `${r.checksums.default} / ${r.checksums.small}`,
    ];
  });
  console.log("");
  console.log(
    formatTable(
      ["Kernel", "Default params", "rho ms", "js ms", "wasmtime ms", "rho/js", "rho bytes", "checksum default/small"],
      rows,
      ["l", "l", "r", "r", "r", "r", "r", "l"],
    ),
  );
  console.log("");
  console.log(`Wrote ${RESULTS_JSON}`);
}

await main();
