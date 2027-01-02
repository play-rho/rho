#!/usr/bin/env node
/**
 * Per-row post-inline state for the census's own lib drivers: build the
 * exact driver source the harness measures (armSources over the real
 * table row), lower it, run the inline pass, and report main's body and
 * the chain's surviving calls. The per-row truth the smallArray floor
 * rides.
 *
 *   node lab/smallarray-irrows.mjs [row-substring]
 */

import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
const compilerMod = await import(
  new URL("../packages/compiler/dist/src/index.js", import.meta.url).href
);
const compiler = compilerMod;
const { diskResolver } = await import(
  new URL("../tools/import-resolver.mjs", import.meta.url).href
);
const { repoDependencyTable } = await import(
  new URL("../tools/package-catalog.mjs", import.meta.url).href
);

const SCOPES = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();

const { ROWS } = await import("./numerics/table.mjs");
const { armSources } = await import("./numerics/harness.mjs");

const filter = process.argv[2] ?? "";
const MISS_ROWS = [
  "kernels/bytes.copyInto",
  "kernels/bytes.addInto",
  "kernels/intvector.addInto",
  "kernels/vectorf32.addInto",
  "kernels/vectorf32.axpyInto",
  "kernels/vector.addInto",
  "kernels/vector.axpyInto",
  "kernels/reduce.sum",
  "kernels/vector.copyInto",
  "kernels/convert.bf16ToF32",
  "kernels/gemm.matmulIntoF32",
  // the holds faces beside them, for contrast
  "kernels/reduce.sum-f32",
  "kernels/vectorf32.copyInto",
  "kernels/convert.f16ToF32",
];

function kidsOf(ins) {
  if (ins.k === "if") return [ins.then, ins.else];
  if (ins.k === "while") return [ins.condInstrs ?? [], ins.body];
  if (ins.k === "switch") return [...ins.cases.map((c) => c.body), ins.fallback];
  if (ins.k === "blockScope") return [ins.body];
  return [];
}

function countBody(instrs) {
  let c = 0;
  const stack = [instrs];
  while (stack.length > 0) {
    for (const ins of stack.pop()) {
      if (ins.k === "declareLocal") continue;
      c += 1;
      stack.push(...kidsOf(ins));
    }
  }
  return c;
}

function libCalls(instrs) {
  const out = [];
  const stack = [instrs];
  while (stack.length > 0) {
    for (const ins of stack.pop()) {
      if (ins.k === "call" && ins.func !== undefined && !ins.func.startsWith("rho_") && !ins.func.startsWith("__rho") && !ins.func.startsWith("raw.")) out.push(ins.func);
      stack.push(...kidsOf(ins));
    }
  }
  return out;
}

const shape = { n: 8 };
for (const rowId of MISS_ROWS) {
  const row = ROWS.find((r) => `${r.module}.${r.op}-${r.dtype}`.startsWith(rowId) || `${r.module}.${r.op}` === rowId);
  if (row === undefined) continue;
  const { libSource } = armSources(row, shape, undefined);
  const projectJs = await import(
    new URL("../packages/compiler/dist/src/project.js", import.meta.url).href
  );
  const project = projectJs.buildProject(libSource.replace(/\$\{(\w+)\}/g, (w, k) => (k === "n" ? "8" : k === "reps" ? "20000" : w)), {
    path: `/numerics/${rowId.replace(/\W+/g, "-")}.rho`,
    scopes: SCOPES,
    resolve: RESOLVE,
  });
  if (!project.ok) {
    console.log(`${rowId}: check failed: ${project.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ").slice(0, 300)}`);
    continue;
  }
  const ir = compiler.lowerModule(project.check);
  const pre = {};
  for (const f of ir.funcs) {
    if (f.name === "main" || /Tiny|^vector\.(addInto|axpyInto|errMismatch|errTooSmall)/.test(f.name)) pre[f.name] = countBody(f.body);
  }
  compiler.inlineFunctions(ir, 1);
  const mainF = ir.funcs.find((f) => f.name === "main");
  const calls = [...new Set(libCalls(mainF.body))];
  const chain = {};
  for (const f of ir.funcs) {
    if (f.name === "main") continue;
    const sz = countBody(f.body);
    if ((sz >= 25 || /Tiny/.test(f.name)) && !/^(ops\.|protocol\.|f64__|f32__)/.test(f.name)) chain[f.name] = sz;
  }
  console.log(`${(row.module + "." + row.op + "-" + row.dtype).padEnd(40)} mainEntry=${String(pre.main).padStart(4)} post=${String(countBody(mainF.body)).padStart(4)} libCalls=[${calls.join(", ")}]`);
  const preStr = Object.entries(pre).filter(([k]) => k !== "main").map(([k, v]) => `${k}:${v}`).join(" ");
  if (preStr) console.log(`    entries: ${preStr}`);
  console.log(`    big survivors: ${Object.entries(chain).map(([n, s]) => `${n}(${s})`).join(" ") || "none"}`);
}
