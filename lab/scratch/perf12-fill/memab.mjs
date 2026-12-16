// PERF12 memory A/B: one FRESH instance per side (growth accumulates in a
// module's memory, so the peak must be measured from the initial page count),
// compile+run on both compilers, page deltas compared.
import { readFileSync } from "node:fs";
import os from "node:os";

const base = await import("../../../lab/scratch/perf12-fill/base-dist/src/index.js");
const next = await import("../../../packages/compiler/dist/src/index.js");
const files = {
  fir: "lab/kernels/fir.rho",
  fnv: "lab/kernels/fnv.rho",
  luma: "lab/kernels/luma.rho",
  mandel: "lab/kernels/mandel.rho",
};
const kernels = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["fir", "fnv", "luma", "mandel"];
console.log(`perf12 memory A/B, loadavg ${os.loadavg().map((v) => v.toFixed(2)).join(" ")}`);
for (const k of kernels) {
  const src = readFileSync(files[k], "utf8");
  const rb = base.compile(src);
  const rn = next.compile(src);
  const peak = async (mod, out) => {
    const inst = await mod.instantiateRho(out, (c) => { void c; });
    const mem = inst.exports.memory;
    const before = mem.buffer.byteLength;
    inst.exports.main();
    const after = mem.buffer.byteLength;
    const live = inst.exports.__rho_live_objects();
    return { pages: (after - before) / 65536, live, bytes: out.length };
  };
  const a = await peak(base, rb.wasm.slice());
  const b = await peak(next, rn.wasm.slice());
  console.log(
    `${k}: base +${a.pages}p (${(a.pages * 64 / 1024).toFixed(2)} MiB, module ${a.bytes} B, live ${a.live})  ->  new +${b.pages}p (${(b.pages * 64 / 1024).toFixed(2)} MiB, module ${b.bytes} B, live ${b.live})  delta ${(((b.pages - a.pages) / a.pages) * 100).toFixed(1)}%`,
  );
}
