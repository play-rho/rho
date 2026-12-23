#!/usr/bin/env node
/**
 * The core type registry's intern at scale (the optsurvey's row 7, lane
 * perfopts2): the survey called the intern a "bounded linear" scan — one
 * linear pass over the registered shapes per registration
 * (packages/compiler/src/wasm/emit/module.ts's emitted
 * `__rho_core_register_type` body, the fixed 2048-entry region of
 * dynamiccore.ts) — and left it open pending a measurement: does the bound
 * keep it trivial at real scale, or does the quadratic total (N registrations
 * x N/2 average entry checks) bite at the capacity wall?
 *
 * The probe drives a real core provider's registry export (compiled through
 * the real pipeline, instantiated against the three WASI shims) with:
 *
 * - the corpus scale: 40 distinct shapes (the survey's own wording — "a link
 *   chain filling the table" at a 40-export corpus),
 * - the scale ladder: 40 / 256 / 1024 / 2048 distinct shapes — the last is
 *   the documented capacity wall, the worst case the shape can reach (every
 *   intern scans the whole existing table),
 * - the dedup shape: 2048 calls over 40 distinct hashes — separately
 *   compiled modules describing the same shapes, every call after a shape's
 *   first scanning up to that shape's slot (average half the table's fill).
 *
 * Two channels: the STATIC entry-check count (deterministic — for distinct
 * registrations N(N-1)/2 checks, each ~8 wasm instructions: two i32.loads,
 * two compares, a branch, the index advance) and the wall of the
 * registrations themselves (calibration and 1-minute load named beside every
 * number, per the walls-ledger law).
 *
 *   node lab/perfopts2-registry-intern.mjs [--out lab/results/registry-intern-scale.json]
 */

import { performance } from "node:perf_hooks";
import { writeFileSync } from "node:fs";
import { resolve as pathResolve } from "node:path";
import os from "node:os";
import { compile } from "../packages/compiler/dist/src/index.js";
import { calibrationReading } from "../packages/compiler/dist/src/calibration.js";

const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const OUT = argOf("--out", "lab/results/registry-intern-scale.json");

/** The three WASI shims — the smallest host a static module needs (the
 * provider build imports exactly them; link.test.ts's shape). */
const WASI_SHIMS = {
  wasi_snapshot_preview1: {
    fd_write(_fd, _iovs, _len, _nwritten) {
      return 8;
    },
    fd_read(_fd, _iovs, _len, _nread) {
      return 8;
    },
    proc_exit(_code) {
      throw new Error("exit");
    },
  },
};

async function providerRegistry() {
  const result = compile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  if (!result.ok) throw new Error(`the provider build failed: ${result.diagnostics.slice(0, 3).map((d) => d.message).join("; ")}`);
  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), WASI_SHIMS);
  const register = instance.exports.__rho_core_register_type;
  if (typeof register !== "function") throw new Error("the provider does not export the registry intern");
  return register;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

const hashOf = (i) => 0x0102030405060708n + BigInt(i) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn;

async function main() {
  const calibration = calibrationReading();
  const machine = {
    takenAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpuModel: (() => {
      const c = os.cpus()[0];
      return c ? c.model : "";
    })(),
    cores: os.availableParallelism(),
    calibration: {
      verdict: calibration.verdict,
      observedMs: calibration.observedMs,
      referenceMs: calibration.referenceMs,
      ratio: calibration.ratio,
    },
    loadavg1m: os.loadavg()[0],
    note: "each ladder rung drives a FRESH provider instance (an empty registry each time); the wall is the registration calls only, not the compile or instantiate; the entry-check column is the deterministic instruction-shape count, load-independent",
  };

  const register = await providerRegistry();
  const record = { machine, ladders: {} };

  // -- the scale ladder: fresh provider per rung, N distinct shapes -----------
  for (const n of [40, 256, 1024, 2048]) {
    const reg = await providerRegistry();
    const perCall = [];
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      const a = performance.now();
      reg(hashOf(i));
      perCall.push(performance.now() - a);
    }
    const total = performance.now() - t0;
    record.ladders[`distinct-${n}`] = {
      distinctShapes: n,
      entryChecksTotal: (n * (n - 1)) / 2, // worst case every intern scans the whole existing table
      totalMs: total,
      perCallP50Ms: median(perCall),
      perCallMaxMs: Math.max(...perCall),
    };
    process.stdout.write(
      `distinct-${n}: total ${total.toFixed(2)}ms p50 ${(median(perCall) * 1000).toFixed(1)}us max ${(Math.max(...perCall) * 1000).toFixed(1)}us checks ${(n * (n - 1)) / 2}\n`,
    );
  }

  // -- the dedup shape: the shared-shape chain (40 shapes, 2048 calls) --------
  {
    const reg = await providerRegistry();
    const shapes = 40;
    const calls = 2048;
    const perCall = [];
    const t0 = performance.now();
    for (let i = 0; i < calls; i++) {
      const a = performance.now();
      reg(hashOf(i % shapes));
      perCall.push(performance.now() - a);
    }
    const total = performance.now() - t0;
    // Every call after a shape's first scans up to that shape's slot: the
    // first round mints (checks i), the rest scan to the slot (checks i+1
    // average half of it) — the static count below is the exact total.
    let checks = 0;
    const slot = new Map();
    for (let i = 0; i < calls; i++) {
      const s = i % shapes;
      if (!slot.has(s)) {
        checks += slot.size; // scans the entries minted so far
        slot.set(s, slot.size);
      } else {
        checks += slot.get(s) + 1;
      }
    }
    record.ladders["dedup-40x2048"] = {
      distinctShapes: shapes,
      calls,
      entryChecksTotal: checks,
      totalMs: total,
      perCallP50Ms: median(perCall),
      perCallMaxMs: Math.max(...perCall),
    };
    process.stdout.write(
      `dedup-40x2048: total ${total.toFixed(2)}ms p50 ${(median(perCall) * 1000).toFixed(1)}us max ${(Math.max(...perCall) * 1000).toFixed(1)}us checks ${checks}\n`,
    );
  }

  // -- the full-chain instantiation floor: what a 2048-shape chain pays beside
  //    the intern (compile + instantiate dominate or not) ---------------------
  {
    const t0 = performance.now();
    const reg = await providerRegistry();
    const compileInstantiateMs = performance.now() - t0;
    record.providerFloor = {
      note: "one provider compile + instantiate — the fixed cost every registration ride rides beside; the intern's worst-case total (2048 shapes) is compared against this",
      compileInstantiateMs,
    };
    process.stdout.write(`provider floor: ${compileInstantiateMs.toFixed(2)}ms\n`);
  }

  writeFileSync(pathResolve(OUT), JSON.stringify(record, null, 1) + "\n");
  process.stdout.write(`record: ${pathResolve(OUT)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
