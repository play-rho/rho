#!/usr/bin/env node
/**
 * Interleaved wasmtime A/B: for each probe, alternately invoke `wasmtime
 * --invoke main` on the before-build and after-build modules, report the min.
 *
 * Usage: node lab/probes-archive/ab-wasmtime.mjs /tmp/rho-dist-before /path/to/compiler/dist
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const RHO_DIR = fileURLToPath(new URL("./rho/", import.meta.url));
const [beforeDir, afterDir] = process.argv.slice(2);
const WASMTIME = "/opt/homebrew/bin/wasmtime";

const before = await import(`${beforeDir}/src/index.js`);
const after = await import(`${afterDir}/src/index.js`);
const PASSES = Number(process.env.AB_PASSES ?? 3);
const ONLY = process.env.AB_ONLY ?? "mb-|mem-|gen-";

function fmtTable(headers, rows, alignments) {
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

const files = readdirSync(RHO_DIR).filter((f) => f.endsWith(".rho") && new RegExp(ONLY).test(f)).sort();
const dir = mkdtempSync(join(tmpdir(), "rho-abw-"));
const stats = new Map(files.map((f) => [f.replace(/\.rho$/, ""), { b: Infinity, a: Infinity }]));
try {
  // Compile both variants up front.
  const wasm = new Map();
  for (const f of files) {
    const text = readFileSync(join(RHO_DIR, f), "utf8");
    for (const [tag, mod] of [["b", before], ["a", after]]) {
      const compiled = mod.compile(text);
      if (!compiled.ok) throw new Error(`${f} (${tag}): ${compiled.diagnostics.map((d) => d.message).join("; ")}`);
      const p = join(dir, `${f.replace(/\.rho$/, "")}.${tag}.wasm`);
      writeFileSync(p, compiled.wasm);
      wasm.set(`${f}|${tag}`, p);
    }
  }
  for (let pass = 0; pass < PASSES; pass++) {
    for (const f of files) {
      const name = f.replace(/\.rho$/, "");
      for (const tag of ["b", "a"]) {
        const t0 = performance.now();
        const proc = spawnSync(WASMTIME, ["--invoke", "main", wasm.get(`${f}|${tag}`)], { encoding: "utf8" });
        const ms = performance.now() - t0;
        if (proc.status !== 0) throw new Error(`${name} (${tag}) trapped: ${proc.stderr}`);
        const s = stats.get(name);
        if (tag === "b") s.b = Math.min(s.b, ms);
        else s.a = Math.min(s.a, ms);
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const rows = [...stats].map(([name, s]) => [
  name,
  s.b.toFixed(2),
  s.a.toFixed(2),
  `${((s.a / s.b - 1) * 100).toFixed(1)}%`,
]);
console.log(fmtTable(["Probe", "wasmtime before ms", "after ms", "delta"], rows, ["l", "r", "r", "r"]));
