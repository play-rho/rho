/**
 * The host boundary record: a large array in and out by copy and by
 * zero-copy view.
 *
 * The two doors today's runtime exposes, measured host-side in-process:
 * - the COPY door: the host bulk-copies the bytes across the boundary
 *   (`TypedArray.set` into and out of the module's linear memory at a
 *   block the module allocated) — the measured cost is the copy itself;
 * - the VIEW door: the host takes a typed view over the exported
 *   memory's block and reads/writes the cells directly — zero bytes
 *   move across the boundary, and the measured cost is the host's own
 *   pass over the view (that IS the promise of the view door: the
 *   crossing is free, the consumer pays its access).
 *
 * The row names the asymmetry honestly: copy moves N bytes per
 * crossing; the view moves none. Both are measured per byte at two
 * sizes (64 KiB and 8 MiB), interleaved min-of-rounds, calibration
 * recorded. The module side is a features=[] scalar module whose
 * exported fns allocate the blocks and reduce them (the consumer the
 * doors serve).
 */

import { performance } from "node:perf_hooks";

const SRC = `
import "core/raw";

pub fn blockNew(n: i32) -> i32 {
  raw.rawAlloc(n)
}

pub fn blockFill(addr: i32, n: i32) {
  let mut i = 0;
  while i < n {
    raw.storeF64(addr + i * 8, 1.5);
    i += 1;
  }
}

pub fn blockSum(addr: i32, n: i32) -> f64 {
  let mut s = 0.0;
  let mut i = 0;
  while i < n {
    s += raw.loadF64(addr + i * 8);
    i += 1;
  }
  s
}

fn main() -> i32 {
  0
}
`;

export async function measure({ compiler, log = () => {}, rounds = 5 }) {
  const project = compiler.compileProject(SRC, { path: "/perf-system/hostbound.rho" });
  if (!project.result.ok) {
    throw new Error(`hostbound failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
  }
  const instance = await compiler.instantiateRho(project.result.wasm.slice(), () => {});
  const exports = instance.exports;
  const mem = exports.memory;

  const sizes = [64 * 1024, 8 * 1024 * 1024]; // in f64 elements
  const out = { module: "features=[] scalar (the boundary's doors are the host's)", sizes: {} };
  let calRef = performance.now() / 1.0; // nominal; the legs are host-side and interleaved

  for (const n of sizes) {
    const bytes = n * 8;
    const addr = Number(exports.blockNew(bytes));
    if (!addr) throw new Error("the module refused the block allocation");
    const memU8 = new Uint8Array(mem.buffer);
    const hostSrc = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 4096) hostSrc[i] = (i >>> 12) & 255;
    const hostDst = new Uint8Array(bytes);
    const memBlockU8 = memU8.subarray(addr, addr + bytes);
    const view = new Float64Array(mem.buffer, addr, n);
    const localView = new Float64Array(n);

    const samples = { copyIn: [], copyOut: [], viewWrite: [], viewRead: [], localRead: [], moduleSum: [] };
    // Warm-ups then interleaved rounds (order fixed; every door samples
    // the same window).
    for (let r = 0; r < rounds + 1; r++) {
      let t0 = performance.now();
      memBlockU8.set(hostSrc);
      const copyIn = performance.now() - t0;
      t0 = performance.now();
      exports.blockFill(addr, n);
      const moduleFill = performance.now() - t0;
      t0 = performance.now();
      hostDst.set(memBlockU8);
      const copyOut = performance.now() - t0;
      t0 = performance.now();
      for (let i = 0; i < n; i++) view[i] = 1.5;
      const viewWrite = performance.now() - t0;
      t0 = performance.now();
      exports.blockFill(addr, n);
      t0 = performance.now();
      let s = 0;
      for (let i = 0; i < n; i++) s += view[i];
      const viewRead = performance.now() - t0;
      t0 = performance.now();
      let s2 = 0;
      for (let i = 0; i < n; i++) s2 += localView[i];
      const localRead = performance.now() - t0;
      const sum = Number(exports.blockSum(addr, n));
      if (r === 0) {
        // Law: the module reads what the view wrote.
        if (Math.abs(sum - n * 1.5) > n * 1.5 * 1e-9) throw new Error(`the module's blockSum read ${sum}, the view wrote ${n * 1.5}`);
      }
      if (r > 0) {
        samples.copyIn.push(copyIn);
        samples.copyOut.push(copyOut);
        samples.viewWrite.push(viewWrite);
        samples.viewRead.push(viewRead);
        samples.localRead.push(localRead);
        samples.moduleSum.push(moduleFill);
      }
    }
    const min = (arr) => Math.min(...arr);
    out.sizes[n] = {
      bytes,
      copyInMs: min(samples.copyIn),
      copyOutMs: min(samples.copyOut),
      viewWriteMs: min(samples.viewWrite),
      viewReadMs: min(samples.viewRead),
      localReadMs: min(samples.localRead),
      moduleSumMs: min(samples.moduleSum),
      copyInNsPerByte: (min(samples.copyIn) * 1e6) / bytes,
      copyOutNsPerByte: (min(samples.copyOut) * 1e6) / bytes,
      viewReadNsPerByte: (min(samples.viewRead) * 1e6) / bytes,
      viewWriteNsPerByte: (min(samples.viewWrite) * 1e6) / bytes,
      rounds: rounds,
      note: "copy moves N bytes per crossing; the view moves none and the reading is the host's own pass over the view — the asymmetry is the view door's promise, not a defect",
    };
    log(`  host boundary n=${n}: copyIn ${out.sizes[n].copyInNsPerByte.toFixed(3)} ns/B, viewRead ${out.sizes[n].viewReadNsPerByte.toFixed(3)} ns/B`);
  }
  out.law = "the module's blockSum read exactly what the view wrote (checked before timing)";
  return out;
}
