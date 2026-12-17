// PERF12 survey: peak linear-memory growth over one run of each lab kernel
// (memory.buffer.byteLength deltas are deterministic; pages are the currency
// on a contended machine). Also reports __rho_live_objects() after main().
import { compile, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const kernels = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["fir", "fnv", "luma", "mandel"];
const files = {
  fir: "lab/kernels/fir.rho",
  fnv: "lab/kernels/fnv.rho",
  luma: "lab/kernels/luma.rho",
  mandel: "lab/kernels/mandel.rho",
};
const PAGE = 65536;
for (const k of kernels) {
  const src = readFileSync(files[k], "utf8");
  const r = compile(src);
  if (!r.ok) { console.error(k, r.diagnostics); process.exit(1); }
  let out = "";
  const inst = await instantiateRho(r.wasm, (chunk) => { out += chunk; });
  const mem = inst.exports.memory;
  const before = mem.buffer.byteLength;
  inst.exports.main();
  const after = mem.buffer.byteLength;
  const live = inst.exports.__rho_live_objects();
  const initialPages = Math.round(before / PAGE);
  const peakGrowthPages = Math.round((after - before) / PAGE);
  console.log(`${k}: initial ${initialPages}p, growth +${peakGrowthPages}p (${((after - before) / 1048576).toFixed(2)} MiB), live after main ${live}, out ${out.trim().slice(0, 40)}`);
}
