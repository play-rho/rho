// PERF7 static diff: compile a kernel with two compiler builds and compare
// the emitted wasm per function (instruction counts, call sites) plus the
// disassembly of a chosen function. Load-independent.
//
// Usage: node diffwat.mjs <kernel.rho> <old-dist-dir> [new-dist-dir] [funcName]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { analyze } from "../perf6/count.mjs";

const kernelFile = process.argv[2];
const oldDir = process.argv[3];
const newDir = process.argv[4] ?? new URL("../../../packages/compiler/", import.meta.url).pathname;
const funcName = process.argv[5];

const oldCompiler = await import(oldDir.replace(/\/?$/, "/") + "dist/src/index.js");
const newCompiler = await import(newDir.replace(/\/?$/, "/") + "dist/src/index.js");

const src = readFileSync(kernelFile, "utf8");
const compileOrDie = (compiler, tag) => {
  const r = compiler.compile(src);
  if (!r.ok) throw new Error(tag + " compile fail: " + r.diagnostics[0]?.message);
  return r.wasm;
};
const oldWasm = compileOrDie(oldCompiler, "old");
const newWasm = compileOrDie(newCompiler, "new");

const strip = (funcs) =>
  funcs.map((f) => ({
    name: f.name,
    instrs: f.instrs,
    calls: Object.fromEntries([...f.calls].map(([k, v]) => [k.replace("call ", ""), v])),
  }));
const oldF = strip(analyze(oldWasm));
const newF = strip(analyze(newWasm));

const names = [...new Set([...oldF.map((f) => f.name), ...newF.map((f) => f.name)])].sort();
let changed = 0;
for (const n of names) {
  const a = oldF.find((f) => f.name === n);
  const b = newF.find((f) => f.name === n);
  const line = `${n}: old=${a ? a.instrs : "-"} new=${b ? b.instrs : "-"}`;
  const same = a && b && a.instrs === b.instrs && JSON.stringify(a.calls) === JSON.stringify(b.calls);
  if (!same) { changed++; console.log("CHANGED " + line + (a?.calls && Object.keys(a.calls).length ? "  calls old=" + JSON.stringify(a.calls) : "") + (b?.calls && Object.keys(b.calls).length ? " new=" + JSON.stringify(b.calls) : "")); }
  else if (a.instrs > 0) console.log("same    " + line);
}
console.log(`${changed} function bodies changed; module bytes old=${oldWasm.length} new=${newWasm.length}`);

if (funcName) {
  mkdirSync(new URL("./wat/", import.meta.url).pathname, { recursive: true });
  const dir = new URL("./wat/", import.meta.url).pathname;
  writeFileSync(dir + "old.wasm", oldWasm);
  writeFileSync(dir + "new.wasm", newWasm);
  for (const t of ["old", "new"]) {
    execFileSync("wasm2wat", ["--enable-all", "-o", dir + t + ".wat", dir + t + ".wasm"]);
  }
  const grab = (wat, name) => {
    const lines = readFileSync(wat, "utf8").split("\n");
    const start = lines.findIndex((l) => l.includes(`(func $${name} `));
    if (start < 0) return "(not found)";
    let end = start + 1;
    while (end < lines.length && !lines[end].startsWith("  (func ")) end++;
    return lines.slice(start, end).join("\n") + "\n";
  };
  writeFileSync(dir + "old." + funcName + ".txt", grab(dir + "old.wat", funcName));
  writeFileSync(dir + "new." + funcName + ".txt", grab(dir + "new.wat", funcName));
  console.log(`wrote wat/old.${funcName}.txt and wat/new.${funcName}.txt`);
}
