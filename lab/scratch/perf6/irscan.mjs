// PERF6 scratch: dump main's IR right after insertRc (pre hoist/strength).
import { check, lowerModule, eliminateTailRecursion, inlineFunctions, elideBoundsChecks, insertRc } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const file = process.argv[2];
const src = readFileSync(file, "utf8");
const checked = check(src);
if (!checked.ok) { console.error(checked.diagnostics); process.exit(1); }
const ir = lowerModule(checked);
eliminateTailRecursion(ir);
inlineFunctions(ir);
elideBoundsChecks(ir);
insertRc(ir);
const fn = ir.funcs.find((f) => f.name === "main");
const dump = (instrs, ind) => {
  for (const instr of instrs) {
    const d = instr.dst !== undefined ? ` dst=${instr.dst}` : "";
    let extra = "";
    if (instr.k === "call") extra = ` ${instr.func} args=[${instr.args.join(",")}]${instr.borrowRecv ? " borrowRecv" : ""}${instr.borrowArgs ? " borrowArgs" : ""}`;
    if (instr.k === "loadField") extra = ` local=${instr.local} offset=${instr.offset}${instr.heap ? " HEAP" : ""}`;
    if (instr.k === "loadLocal") extra = ` src=${instr.src}`;
    if (instr.k === "storeLocal") extra = ` src=${instr.src}`;
    if (instr.k === "dup") extra = ` src=${instr.src}`;
    if (instr.k === "dupReg") extra = ` reg=${instr.reg}`;
    if (instr.k === "drop") extra = ` local=${instr.local}`;
    if (instr.k === "declareLocal") extra = ` local=${instr.local}${instr.init !== undefined ? " init=" + instr.init : ""}`;
    if (instr.k === "binop") extra = ` ${instr.op} lhs=${instr.lhs} rhs=${instr.rhs}`;
    if (instr.k === "if") { console.log(`${ind}if cond=${instr.cond}`); dump(instr.then, ind + "  "); console.log(`${ind}else`); dump(instr.else, ind + "  "); continue; }
    if (instr.k === "while") { console.log(`${ind}while`); console.log(`${ind} cond:`); dump(instr.condInstrs, ind + "  "); console.log(`${ind} body:`); dump(instr.body, ind + "  "); continue; }
    if (instr.k === "blockScope") { console.log(`${ind}blockScope`); dump(instr.body, ind + "  "); continue; }
    console.log(`${ind}${instr.k}${d}${extra}`);
  }
};
dump(fn.body, "");
