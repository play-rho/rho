// Scratch: dump the IR of a kernel's checksum function (post all passes
// except emit). Usage: node lab/scratch/irdump.mjs lab/kernels/fir.rho
import { check, lowerModule, eliminateTailRecursion, inlineFunctions, elideBoundsChecks, insertRc, hoistInvariantAccess } from "../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "lab/kernels/fir.rho";
const src = readFileSync(file, "utf8");
const checked = check(src);
if (!checked.ok) { console.error(checked.diagnostics); process.exit(1); }
const ir = lowerModule(checked);
eliminateTailRecursion(ir);
inlineFunctions(ir);
elideBoundsChecks(ir);
insertRc(ir);
hoistInvariantAccess(ir);

const want = process.argv[3] ?? "fir_checksum";
for (const fn of ir.funcs) {
  if (fn.name !== want) continue;
  console.log(`func ${fn.name} locals:`);
  fn.locals.forEach((l, i) => {
    if (l.wasm !== "none") console.log(`  ${i}: wasm=${l.wasm} heap=${l.heap} temp=${l.isTemp} param=${l.isParam} type=${JSON.stringify(l.type?.name ?? l.type?.kind)}`);
  });
  const dump = (instrs, ind) => {
    for (const instr of instrs) {
      const d = instr.dst !== undefined ? ` dst=${instr.dst}` : "";
      let extra = "";
      if (instr.k === "call") extra = ` ${instr.func} args=[${instr.args.join(",")}]${instr.borrowRecv ? " borrowed" : ""}${instr.hoistedLen !== undefined ? " hoistedLen=" + instr.hoistedLen : ""}${instr.hoistedPtr !== undefined ? " hoistedPtr=" + instr.hoistedPtr : ""}`;
      if (instr.k === "binop") extra = ` ${instr.op}/${instr.wasm} lhs=${instr.lhs} rhs=${instr.rhs}`;
      if (instr.k === "loadLocal") extra = ` src=${instr.src}`;
      if (instr.k === "storeLocal") extra = ` src=${instr.src}`;
      if (instr.k === "const") extra = ` val=${String(instr.val).slice(0, 20)}`;
      if (instr.k === "convert") extra = ` src=${instr.src} ${instr.from?.name}->${instr.to?.name}`;
      if (instr.k === "unop") extra = ` ${instr.op}/${instr.wasm} src=${instr.src}`;
      console.log(`${ind}${instr.k}${d}${extra}`);
      if (instr.k === "if") dump(instr.then, ind + "  "), dump(instr.else, ind + "  ");
      if (instr.k === "while") { console.log(ind + " cond:"); dump(instr.condInstrs, ind + "  "); console.log(ind + " body:"); dump(instr.body, ind + "  "); }
      if (instr.k === "blockScope") dump(instr.body, ind + "  ");
    }
  };
  dump(fn.body, "");
}
