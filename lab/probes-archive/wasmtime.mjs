#!/usr/bin/env node
/**
 * Probe harness (wasmtime): compile every probe, run `main` under the
 * `wasmtime` CLI, report wall time including process start + JIT.
 *
 * Usage: pnpm build && node lab/probes-archive/wasmtime.mjs [--filter substr]
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { compile } from "../packages/compiler/dist/src/index.js";

const RHO_DIR = fileURLToPath(new URL("./rho/", import.meta.url));
const filter = process.argv.includes("--filter")
  ? process.argv[process.argv.indexOf("--filter") + 1]
  : "";

const WASMTIME_CANDIDATES = ["/opt/homebrew/bin/wasmtime", "wasmtime"];

function detectWasmtime() {
  for (const cmd of WASMTIME_CANDIDATES) {
    const probe = spawnSync(cmd, ["--version"], { encoding: "utf8" });
    if (!probe.error && probe.status === 0) return cmd;
  }
  return null;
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
    "|" + widths.map((w, i) => (alignments[i] === "r" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") + "|";
  return [line(headers), sep, ...rows.map(line)].join("\n");
}

async function main() {
  const wasmtime = detectWasmtime();
  if (!wasmtime) {
    console.log("wasmtime not found");
    process.exitCode = 1;
    return;
  }
  console.log(`wasmtime: ${spawnSync(wasmtime, ["--version"], { encoding: "utf8" }).stdout.trim()}`);

  const files = readdirSync(RHO_DIR).filter((f) => f.endsWith(".rho")).sort();
  const rows = [];
  const dir = mkdtempSync(join(tmpdir(), "rho-probe-"));
  try {
    for (const f of files) {
      if (filter && !f.includes(filter)) continue;
      const name = f.replace(/\.rho$/, "");
      const compiled = compile(readFileSync(join(RHO_DIR, f), "utf8"));
      if (!compiled.ok || !compiled.wasm) {
        rows.push([name, "COMPILE FAIL", "-"]);
        continue;
      }
      const wasmPath = join(dir, `${name}.wasm`);
      writeFileSync(wasmPath, compiled.wasm);
      let best = Infinity;
      let result = null;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const proc = spawnSync(wasmtime, ["--invoke", "main", wasmPath], { encoding: "utf8" });
        const ms = performance.now() - t0;
        if (proc.status !== 0) {
          rows.push([name, `TRAP exit ${proc.status}`, (proc.stderr || "").trim().slice(0, 60)]);
          result = "error";
          break;
        }
        result = proc.stdout.trim();
        best = Math.min(best, ms);
      }
      if (result !== "error") rows.push([name, best.toFixed(2), result]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(
    formatTable(
      ["Probe", "Wasmtime ms (min of 3, incl. process start)", "Result"],
      rows,
      ["l", "r", "r"],
    ),
  );
}

await main();
