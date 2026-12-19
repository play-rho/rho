#!/usr/bin/env node
/**
 * Performance lab runner: measures the kernel suite in the three
 * implementations and writes the recorded results to
 * `lab/results/baseline.json` plus a dated copy
 * `lab/results/bench-<date>.json`, and prints a human table on stdout.
 * This is the program the workspace-root `pnpm bench` script runs: one
 * command that updates every recorded number the site and the tests read.
 *
 * Per kernel it measures:
 *   - rho:   compiled by @play-rho/compiler, run in Node via
 *            WebAssembly.instantiate with rho's WASI host shim. Startup is
 *            recorded separately (compile, instantiate, first call). The
 *            program also runs through `wasmtime` on PATH when present
 *            (those numbers include CLI process start and engine compile).
 *   - rust:  the `lab/rust` crate built for wasm32-unknown-unknown with
 *            cargo --offline, instantiated with empty imports on V8.
 *   - js:    the plain JavaScript implementations in `lab/kernels/*.mjs`.
 *
 * Method: 3 warm-up calls, then the MIN of 9 wall-clock times
 * (performance.now) per implementation, churn-guarded — 3 further runs
 * whose min must stay within 1.5x of the batch min (the verdict is recorded
 * beside the numbers, per kernel for the rho column and globally per
 * column kind). A machine carrying parallel lanes answers with medians
 * that lie; the min with a re-check is the house method. The timed unit is
 * the same everywhere: deterministic input generation, the kernel, and the
 * exact checksum. rho additionally prints the checksum line inside the
 * timed main(); the JavaScript and Rust checksums return to the host, which
 * prints nothing. Time is recorded, never asserted.
 *
 * Usage: pnpm build && node lab/run.mjs
 *
 * `--out <path>` records the same measurements under a different results file
 * and leaves both the committed baseline and the prebuilt Rust module alone:
 * an optimization pass measures itself against the baseline without churning
 * them (path is relative to `lab/`, e.g. `--out results/lane-perf.json`).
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
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import {
  KERNELS,
  applySmallSizes,
  checksumString,
  instantiateRhoProgram,
  parseChecksum,
  readRhoKernel,
} from "./common.mjs";

const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));
const RUST_WASM = `${LAB_DIR}rust/target/wasm32-unknown-unknown/release/lab_kernels.wasm`;
const PREBUILT_WASM = `${LAB_DIR}rust/prebuilt/lab-kernels.wasm`;
const RESULTS_JSON = OUT_OVERRIDE ? `${LAB_DIR}${OUT_OVERRIDE}` : `${LAB_DIR}results/baseline.json`;
// The dated record a default run keeps beside the baseline: one file per
// measurement day, so the history survives the baseline's refresh.
const DATED_JSON =
  OUT_OVERRIDE === undefined
    ? `${LAB_DIR}results/bench-${new Date().toISOString().slice(0, 10)}.json`
    : undefined;
// A `--out` run writes its own results file only: the prebuilt module is a
// committed artifact the regression test runs, so it is not touched unless
// the baseline itself is being re-measured.
const WRITE_PREBUILT = OUT_OVERRIDE === undefined;

const WARMUPS = 3;
const TIMED_RUNS = 9;
const WASMTIME_WARMUPS = 1;
const WASMTIME_RUNS = 9;
// The churn guard: this many further runs after the timed batch, and the
// factor their min may exceed the batch min by before the verdict flips.
const CHURN_RUNS = 3;
const CHURN_FACTOR = 1.5;

const mandelJs = (await import("./kernels/mandel.mjs")).checksum;
const firJs = (await import("./kernels/fir.mjs")).checksum;
const lumaJs = (await import("./kernels/luma.mjs")).checksum;
const fnvJs = (await import("./kernels/fnv.mjs")).checksum;

const jsCall = {
  mandel: (p) => checksumString(mandelJs(p.width, p.height, p.max_iter)),
  fir: (p) => checksumString(firJs(p.samples)),
  luma: (p) => checksumString(lumaJs(p.width, p.height, p.frames)),
  fnv: (p) => checksumString(fnvJs(p.bytes)),
};

/**
 * The house timing: `warmups` untimed calls, then `runs` timed ones, then a
 * churn re-check of CHURN_RUNS further runs whose min must stay within
 * CHURN_FACTOR of the batch min. A machine carrying parallel lanes answers
 * with medians that lie; the min with a re-check is the record, and the
 * guard's verdict travels beside it. Returns the guard in the shape the
 * results file records ({min, reMin, ok, max}); the column's wall is
 * `guard.min`.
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
  const dir = mkdtempSync(join(tmpdir(), "rho-lab-"));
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
      const match = /^checksum (\d+)$/m.exec(proc.stdout);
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
  const rustcVersion = detect("rustc", ["--version"]);
  const cargoVersion = detect("cargo", ["--version"]);

  console.log("rho performance lab");
  console.log(`Node ${process.version} (V8 ${process.versions.v8}), ${os.cpus()[0].model}`);
  console.log(`rustc: ${rustcVersion ?? "not found"}; cargo: ${cargoVersion ?? "not found"}`);
  console.log(`wasmtime: ${wasmtimeVersion ?? "not found on PATH (column skipped)"}`);
  console.log(
    "Method: 3 warm-ups, min of 9 wall-clock per implementation, churn-guarded (3 re-runs within 1.5x of the batch min); timed unit = input generation + kernel + checksum",
  );
  console.log("");

  // The Rust crate: build fresh (offline) and load. The built module also
  // becomes the prebuilt copy the regression test runs, so the test never
  // needs cargo.
  if (!cargoVersion) {
    throw new Error("cargo not found on PATH; cannot rebuild the Rust kernels");
  }
  const build = spawnSync("cargo", ["build", "--release", "--offline", "--target", "wasm32-unknown-unknown"], {
    cwd: `${LAB_DIR}rust`,
    encoding: "utf8",
  });
  if (build.error || build.status !== 0) {
    throw new Error(`cargo build failed: ${build.stderr?.trim() || build.error?.message}`);
  }
  const rustBytes = readFileSync(RUST_WASM);
  if (WRITE_PREBUILT) {
    mkdirSync(`${LAB_DIR}rust/prebuilt`, { recursive: true });
    writeFileSync(PREBUILT_WASM, rustBytes);
  }
  const { instance: rust } = await WebAssembly.instantiate(rustBytes, {});
  const rustCall = {
    mandel: (p) => () => rust.exports.mandel_checksum(p.width, p.height, p.max_iter),
    fir: (p) => () => rust.exports.fir_checksum(p.samples),
    luma: (p) => () => rust.exports.luma_checksum(p.width, p.height, p.frames),
    fnv: (p) => () => rust.exports.fnv_checksum(p.bytes),
  };

  const results = {};
  // The churn guards, one per kernel per column kind, recorded globally in
  // the baseline (and, for the rho column, again inside each kernel's own
  // entry, where the site's per-kernel rendering reads them).
  const churnGuards = {};

  for (const kernel of KERNELS) {
    // --- rho, default sizes: untimed pass fixes the golden line ---
    const source = readRhoKernel(kernel.name);
    const untimed = await instantiateRhoProgram({ compile, instantiateRho }, source);
    untimed.instance.exports.main();
    const goldenLine = parseChecksum(untimed.captured.text);

    const tCompile0 = performance.now();
    const compiled = compile(source);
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
    const smallRun = await instantiateRhoProgram(
      { compile, instantiateRho },
      applySmallSizes(source, kernel),
    );
    smallRun.instance.exports.main();
    const smallLine = parseChecksum(smallRun.captured.text);
    if (smallRun.instance.exports.__rho_live_objects() !== 0) {
      throw new Error(`${kernel.name}: small run leaks heap objects`);
    }

    // --- rust, both sizes ---
    const rustGuard = churnGuarded(() => rustCall[kernel.name](kernel.defaults)(), WARMUPS, TIMED_RUNS);
    const rustMs = rustGuard.min;
    const rustDefault = checksumString(BigInt(rustCall[kernel.name](kernel.defaults)()));
    const rustSmall = checksumString(BigInt(rustCall[kernel.name](kernel.small)()));
    if (rustDefault !== goldenLine) {
      throw new Error(`${kernel.name}: rust checksum ${rustDefault} disagrees with rho's ${goldenLine}`);
    }

    // --- js, both sizes ---
    const jsDefault = jsCall[kernel.name](kernel.defaults);
    const jsSmall = jsCall[kernel.name](kernel.small);
    if (jsDefault !== goldenLine) {
      throw new Error(`${kernel.name}: js checksum ${jsDefault} disagrees with rho's ${goldenLine}`);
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
        rust_default: rustDefault,
        rust_small: rustSmall,
        js_default: jsDefault,
        js_small: jsSmall,
      },
      rho_ms: round(rhoMs),
      rust_ms: round(rustMs),
      js_ms: round(jsMs),
      wasmtime_ms: wasmtimeMs !== null ? round(wasmtimeMs) : null,
      ratio_rust: round(rhoMs / rustMs),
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
    churnGuards[`${kernel.name}:rust`] = rustGuard;
    churnGuards[`${kernel.name}:js`] = jsGuard;
    if (wasmtimeGuard !== null) churnGuards[`${kernel.name}:wasmtime`] = wasmtimeGuard;

    console.log(
      `${kernel.name}: measured (checksum default ${goldenLine}, small ${smallLine})`,
    );
  }

  const baseline = {
    date: new Date().toISOString().slice(0, 10),
    machine: {
      node: process.version,
      v8: process.versions.v8,
      cpu: os.cpus()[0].model,
      os: `${os.platform()} ${os.arch()} ${os.release()}`,
      rustc: rustcVersion,
      cargo: cargoVersion,
      wasmtime: wasmtimeVersion,
      // Sampled when the record is written — after the timed session — so
      // the published numbers carry the load they were taken under. The
      // site renders these rows when present (and the machine may carry
      // parallel lanes; the min-of-9 churn guard is the answer to that).
      load_1m: os.loadavg()[0].toFixed(2),
      load_15m: os.loadavg()[2].toFixed(2),
    },
    method:
      "min-of-9 timed runs (performance.now) after 3 warm-ups per implementation, " +
      "churn-guarded (see churn_guard); the timed unit is deterministic input generation + " +
      "kernel + exact checksum (rho prints the checksum line inside the timed main, " +
      "js/rust return it to the host). rho modules are compiled by @play-rho/compiler and run " +
      "in Node via WebAssembly.instantiate with rho's WASI host shim; startup (compile, " +
      "instantiate, first call) is recorded separately. wasmtime numbers are CLI process spawns " +
      "(one warm-up, min of 9) and include process start and engine compile. Rust is built with " +
      "cargo --release --offline for wasm32-unknown-unknown and instantiated with empty imports " +
      "on V8. memory_growth_pages is the linear-memory growth in 64 KiB pages observed over one " +
      "default rho run.",
    // The run's own load note, rendered verbatim by the site next to the
    // method: what the load was (or may have been) during the session and
    // how to read numbers taken under it.
    load_note:
      "min-of-9 timed runs per column after 3 warm-ups, then a churn re-check " +
      `(3 further runs, min within ${CHURN_FACTOR}x of the batch min); recorded per kernel ` +
      "for the rho column and globally per column kind; the machine may carry parallel lanes " +
      "— medians lie, the min with a re-check does not",
    kernels: results,
    churn_guard: churnGuards,
  };

  mkdirSync(`${LAB_DIR}results`, { recursive: true });
  writeFileSync(RESULTS_JSON, JSON.stringify(baseline, null, 2) + "\n");
  if (DATED_JSON !== undefined) {
    writeFileSync(DATED_JSON, JSON.stringify(baseline, null, 2) + "\n");
  }

  const rows = KERNELS.map((kernel) => {
    const r = results[kernel.name];
    return [
      kernel.name,
      kernel.params,
      r.rho_ms.toFixed(1),
      r.rust_ms.toFixed(1),
      r.js_ms.toFixed(1),
      r.wasmtime_ms !== null ? r.wasmtime_ms.toFixed(1) : "n/a",
      r.ratio_rust.toFixed(2),
      r.ratio_js.toFixed(2),
      r.bytes.toLocaleString("en-US"),
      `${r.checksums.default} / ${r.checksums.small}`,
    ];
  });
  console.log("");
  console.log(
    formatTable(
      ["Kernel", "Default params", "rho ms", "rust ms", "js ms", "wasmtime ms", "rho/rust", "rho/js", "rho bytes", "checksum default/small"],
      rows,
      ["l", "l", "r", "r", "r", "r", "r", "r", "r", "l"],
    ),
  );
  console.log("");
  console.log(`Wrote ${RESULTS_JSON}`);
  if (DATED_JSON !== undefined) {
    console.log(`Wrote ${DATED_JSON}`);
  }
}

await main();
