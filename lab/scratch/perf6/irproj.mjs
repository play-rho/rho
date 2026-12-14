// PERF6 scratch: dump one function's IR after insertRc from a project.
import { check, lowerModule, eliminateTailRecursion, inlineFunctions, elideBoundsChecks, insertRc, compileProject } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [entry, want] = [process.argv[2], process.argv[3]];
const src = readFileSync(entry, "utf8");
const project = compileProject(src, {
  path: entry,
  resolve: (p, importingFile) => {
    try { return readFileSync(join(dirname(importingFile), p), "utf8"); } catch { return null; }
  },
});
if (!project.result.ok) {
  console.error(project.result.diagnostics.slice(0, 3).map((d) => d.message.slice(0, 160)));
  process.exit(1);
}
// Re-derive the pre-emit IR for the wanted function by lowering the merged module? The
// compileProject result carries the module: use result.ir if present.
const ir = project.result.ir;
const fn = ir.funcs.find((f) => f.name === want);
if (!fn) { console.error("no func " + want + " in " + ir.funcs.map((f) => f.name).join(",")); process.exit(1); }
const dump = (instrs, ind) => {
  for (const instr of instrs) {
    const d = instr.dst !== undefined ? ` dst=${instr.dst}` : "";
    let extra = "";
    if (instr.k === "call") extra = ` ${instr.func} args=[${instr.args.join(",")}]${instr.borrowRecv ? " borrowRecv" : ""}${instr.borrowArgs ? " borrowArgs" : ""}`;
    if (instr.k === "loadField") extra = ` local=${instr.local} offset=${instr.offset}${instr.heap ? " HEAP" : ""}${instr.borrowed ? " BORROWED" : ""}`;
    if (instr.k === "loadLocal") extra = ` src=${instr.src}`;
    if (instr.k === "storeLocal") extra = ` src=${instr.src}`;
    if (instr.k === "dup") extra = ` src=${instr.src}`;
    if (instr.k === "dupReg") extra = ` reg=${instr.reg}`;
    if (instr.k === "drop") extra = ` local=${instr.local}`;
    if (instr.k === "declareLocal") extra = ` local=${instr.local}${instr.init !== undefined ? " init=" + instr.init : ""}`;
    if (instr.k === "concatN") extra = ` pieces=[${instr.pieces.join(",")}]`;
    if (instr.k === "binop") extra = ` ${instr.op} lhs=${instr.lhs} rhs=${instr.rhs}`;
    if (instr.k === "if") { console.log(`${ind}if cond=${instr.cond}`); dump(instr.then, ind + "  "); console.log(`${ind}else`); dump(instr.else, ind + "  "); continue; }
    if (instr.k === "while") { console.log(`${ind}while`); dump(instr.condInstrs, ind + "  "); console.log(`${ind}body:`); dump(instr.body, ind + "  "); continue; }
    if (instr.k === "blockScope") { console.log(`${ind}blockScope`); dump(instr.body, ind + "  "); continue; }
    console.log(`${ind}${instr.k}${d}${extra}`);
  }
};
fn.locals.forEach((l, i) => { if (l.wasm !== "none" && l.isTemp) console.log(`  temp ${i}: ${l.name} heap=${l.heap}`); });
dump(fn.body, "");
