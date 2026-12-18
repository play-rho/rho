#!/usr/bin/env node
/**
 * A/B harness: runs every probe against two compiler builds (before/after a
 * change) in an interleaved order and reports min times plus wasm sizes.
 *
 * Usage: node lab/probes-archive/ab.mjs /tmp/rho-dist-before /tmp/rho-dist-after
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const RHO_DIR = fileURLToPath(new URL("./rho/", import.meta.url));
const [beforeDir, afterDir] = process.argv.slice(2);

const before = await import(`${beforeDir}/src/index.js`);
const after = await import(`${afterDir}/src/index.js`);

const PASSES = Number(process.env.AB_PASSES ?? 5);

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

const files = readdirSync(RHO_DIR).filter((f) => f.endsWith(".rho")).sort();
const stats = new Map();
for (const f of files) stats.set(f.replace(/\.rho$/, ""), { beforeMs: Infinity, afterMs: Infinity, beforeBytes: 0, afterBytes: 0, ok: true });

// Interleave: for each pass, alternate before/after per probe.
for (let pass = 0; pass < PASSES; pass++) {
  for (const f of files) {
    const name = f.replace(/\.rho$/, "");
    const s = stats.get(name);
    if (!s.ok) continue;
    const text = readFileSync(join(RHO_DIR, f), "utf8");
    for (const [tag, mod] of [
      ["before", before],
      ["after", after],
    ]) {
      const compiled = mod.compile(text);
      if (!compiled.ok) {
        s.ok = false;
        s.error = compiled.diagnostics.map((d) => d.message).join("; ");
        break;
      }
      s[`${tag}Bytes`] = compiled.wasm.length;
      const instance = await mod.instantiateRho(compiled.wasm.slice());
      const main = instance.exports.main;
      main(); // warm-up
      const t0 = performance.now();
      main();
      const ms = performance.now() - t0;
      if (ms < s[`${tag}Ms`]) s[`${tag}Ms`] = ms;
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) {
        s.ok = false;
        s.error = `live=${live} after run (${tag})`;
      }
    }
  }
}

const rows = [];
for (const [name, s] of stats) {
  rows.push([
    s.ok ? name : `${name} (FAIL: ${s.error ?? "?"})`,
    s.beforeBytes,
    s.afterBytes,
    s.beforeMs.toFixed(3),
    s.afterMs.toFixed(3),
    s.beforeMs > 0 ? `${((s.afterMs / s.beforeMs - 1) * 100).toFixed(1)}%` : "-",
  ]);
}
console.log(
  fmtTable(
    ["Probe", "Bytes before", "Bytes after", "ms before (min)", "ms after (min)", "delta"],
    rows,
    ["l", "r", "r", "r", "r", "r"],
  ),
);
