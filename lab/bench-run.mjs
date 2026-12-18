#!/usr/bin/env node
/**
 * rho benchmark suite.
 *
 * Compiles every program in `lab/kernels/bench/` with `@play-rho/compiler`, runs
 * each generated WebAssembly module in Node.js and, when `wasmtime` is on
 * PATH, through `wasmtime` as well.
 *
 * Usage:
 *   pnpm build && node lab/bench-run.mjs
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { compile } from "../packages/compiler/dist/src/index.js";
import { listExamples } from "../tools/examples.mjs";

const BENCHMARKS = listExamples(fileURLToPath(new URL("./kernels/bench/", import.meta.url)));

// A compiled module imports `rho.oom` for its allocator and, with a `main`,
// `proc_exit` for its generated `_start` wrapper; these runs call `main`
// directly, so the proc_exit shim never fires.
const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    return null;
  }
  return probe.stdout.trim() || "wasmtime";
}

function runWithWasmtime(wasmBytes, slug, expected) {
  const dir = mkdtempSync(join(tmpdir(), "rho-bench-"));
  const tmpPath = join(dir, `${slug}.wasm`);
  try {
    writeFileSync(tmpPath, wasmBytes);
    const t0 = performance.now();
    // `-W unknown-imports-trap` links the module's `rho.oom` import to an
    // implementation that traps — the allocator never calls it on a run that
    // finishes, and wasmtime has no host hooks to bind it to.
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", tmpPath], {
      encoding: "utf8",
    });
    const elapsedMs = performance.now() - t0;

    if (proc.error) {
      throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    }
    if (proc.status !== 0) {
      throw new Error(`wasmtime exited with code ${proc.status}: ${proc.stderr.trim()}`);
    }

    const output = proc.stdout.trim();
    if (output !== expected) {
      throw new Error(`wasmtime result mismatch: expected ${expected}, got '${output}'`);
    }

    return elapsedMs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Compile, instantiate and call `main` once; checks the result and the heap. */
async function runInNode(benchmark) {
  const compiled = compile(benchmark.text);
  if (!compiled.ok || !compiled.wasm) {
    const details = compiled.diagnostics.map((d) => d.message).join("; ");
    throw new Error(`Benchmark '${benchmark.title}' failed to compile: ${details}`);
  }
  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  if (typeof instance.exports.main !== "function") {
    throw new Error(`Benchmark '${benchmark.title}' did not export main()`);
  }
  const result = instance.exports.main();
  if (String(result) !== benchmark.expect) {
    throw new Error(
      `Benchmark '${benchmark.title}' returned ${result}, expected ${benchmark.expect}`,
    );
  }
  const liveObjects = instance.exports.__rho_live_objects();
  if (liveObjects !== 0) {
    throw new Error(
      `Benchmark '${benchmark.title}' left ${liveObjects} heap object(s) alive after main() returned`,
    );
  }
  return { wasmBytes: compiled.wasm, result, liveObjects };
}

function formatTable(headers, rows, alignments) {
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => row[i].length)),
  );

  const formatRow = (cells) =>
    "| " +
    cells
      .map((cell, i) =>
        alignments[i] === "right" ? cell.padStart(widths[i]) : cell.padEnd(widths[i]),
      )
      .join(" | ") +
    " |";

  const separator =
    "|" +
    widths
      .map((w, i) => (alignments[i] === "right" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2)))
      .join("|") +
    "|";

  return [formatRow(headers), separator, ...rows.map(formatRow)].join("\n");
}

async function main() {
  const wasmtimeVersion = detectWasmtime();

  console.log("rho benchmark suite");
  console.log(`Runtime: Node ${process.version} (${process.platform}/${process.arch})`);
  console.log(`Wasmtime: ${wasmtimeVersion ?? "not found on PATH (skipped)"}`);
  console.log("");

  // One untimed pass first: the very first compile and run pay for warming up
  // Node's JIT, which says nothing about rho.
  for (const benchmark of BENCHMARKS) {
    await runInNode(benchmark);
  }

  const rows = [];

  for (const benchmark of BENCHMARKS) {
    const tCompile0 = performance.now();
    const compiled = compile(benchmark.text);
    const compileMs = performance.now() - tCompile0;
    if (!compiled.ok || !compiled.wasm) {
      throw new Error(`Benchmark '${benchmark.title}' failed to compile on the timed pass`);
    }

    const tNode0 = performance.now();
    const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
    const result = instance.exports.main();
    const liveObjects = instance.exports.__rho_live_objects();
    const nodeMs = performance.now() - tNode0;

    if (String(result) !== benchmark.expect || liveObjects !== 0) {
      throw new Error(`Benchmark '${benchmark.title}' did not reproduce its warm-up result`);
    }

    const wasmtimeMs = wasmtimeVersion
      ? runWithWasmtime(compiled.wasm, benchmark.file.replace(/\.rho$/, ""), benchmark.expect)
      : null;

    rows.push([
      benchmark.title,
      compileMs.toFixed(2),
      String(compiled.wasm.length),
      nodeMs.toFixed(2),
      wasmtimeMs !== null ? wasmtimeMs.toFixed(2) : "n/a",
      String(result),
      String(liveObjects),
    ]);
  }

  const headers = [
    "Benchmark",
    "Compile (ms)",
    "Wasm (bytes)",
    "Node (ms)",
    "Wasmtime (ms)",
    "Result",
    "Live Objects",
  ];
  const alignments = ["left", "right", "right", "right", "right", "right", "right"];

  console.log(formatTable(headers, rows, alignments));
  console.log(
    "\nNode columns are measured after one warm-up pass. Wasmtime time includes the CLI process start and JIT compilation.",
  );
}

await main();
