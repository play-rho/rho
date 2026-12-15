// PERF8: dump the IR of a kernel function after the FULL compile pipeline
// (unroll, strength, coalesce included) — the shape the emitter actually sees.
// Usage: node lab/scratch/perf8/irdump-full.mjs <file.rho> [funcName]
import { compile } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "lab/kernels/fir.rho";
const src = readFileSync(file, "utf8");
const r = compile(src);
if (!r.ok) { console.error(r.diagnostics); process.exit(1); }
const ir = r.ir;
const want = process.argv[3] ?? "fir_checksum";
for (const fn of ir.funcs) {
  if (fn.name !== want) continue;
  const dump = (instrs, ind) => {
    for (const instr of instrs) {
      const d = instr.dst !== undefined ? ` dst=${instr.dst}` : "";
      let extra = "";
      if (instr.k === "call") extra = ` ${instr.func} args=[${instr.args.join(",")}]${instr.borrowRecv ? " borrowed" : ""}${instr.hoistedLen !== undefined ? " hoistedLen=" + instr.hoistedLen : ""}${instr.hoistedPtr !== undefined ? " hoistedPtr=" + instr.hoistedPtr : ""}${instr.addrLocal !== undefined ? " addrLocal=" + instr.addrLocal : ""}`;
      if (instr.k === "binop") extra = ` ${instr.op}/${instr.wasm} lhs=${instr.lhs} rhs=${instr.rhs}${instr.addrLocal !== undefined ? " addrLocal=" + instr.addrLocal : ""}`;
      if (instr.k === "loadLocal") extra = ` src=${instr.src}`;
      if (instr.k === "storeLocal") extra = ` src=${instr.src}`;
      if (instr.k === "const") extra = ` val=${String(instr.value).slice(0, 22)} wasm=${instr.wasm}`;
      if (instr.k === "convert") extra = ` src=${instr.src} ${instr.from?.name}->${instr.to?.name}`;
      if (instr.k === "unop") extra = ` ${instr.op}/${instr.wasm} src=${instr.src}`;
      if (instr.k === "declareLocal") extra = ` local=${instr.local}${instr.init !== undefined ? " init=" + instr.init : ""}`;
      console.log(`${ind}${instr.k}${d}${extra}`);
      if (instr.k === "if") dump(instr.then, ind + "  "), dump(instr.else, ind + "  ");
      if (instr.k === "while") { console.log(ind + " cond:"); dump(instr.condInstrs, ind + "  "); console.log(ind + " body:"); dump(instr.body, ind + "  "); }
      if (instr.k === "blockScope") dump(instr.body, ind + "  ");
    }
  };
  dump(fn.body, "");
}
