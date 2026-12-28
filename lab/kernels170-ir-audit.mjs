#!/usr/bin/env node
/**
 * The kernels generic-surface IR audit (the perfrev lane's survey probe).
 *
 * Reuses tools/kernels-tests.test.mjs's IR-pin mechanism (compileProject +
 * a walk over compiled.ir.funcs) and extends the walk with loop depth:
 * every call is counted at its loop-nesting depth, so a per-element
 * protocol call that survived monomorphization shows up as a call at
 * depth >= 1 inside the hot core. Prints, per audited function:
 *   - the calls grouped by callee, with the deepest loop each callee is
 *     reached from and the count at that depth;
 *   - the instruction-kind census (the raw load/store and bounds-check
 *     picture of the core).
 *
 * The audited cores are the three representative hot walks of the generic
 * units plus the ops pair the existing pin names:
 *   reduce.sum__f64            (the blocked reduction),
 *   matmul.mmTileT__f64        (the GEMM tile),
 *   broadcast.addInto__f64     (the fast paths + general-strided walk),
 *   ops.addCoreT__f64          (the elementwise core the pin already holds),
 *   ops.divCoreT__f64          (the divisor pre-scan twin),
 * and their features: [] builds compile the same driver too, so the
 * scalar-build arms are audited on the same run.
 *
 * Usage: node lab/kernels170-ir-audit.mjs [--json <path>]
 */

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: { json: { type: "string" } },
});

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);

// The driver exercises every audited core once. Sizes are irrelevant to
// the IR (loop bodies do not depend on n); the shapes only need to reach
// the code paths — contiguous, scalar, row/column and the general
// strided fallback for broadcast, one GEMM tile for matmul.
const DRIVER = `import "kernels/ops";
import "kernels/reduce";
import "kernels/matmul";
import "kernels/broadcast";

fn main() -> i32 {
  let n = 64;
  let a: Array[f64] = Array.new(n, 1.0);
  let b: Array[f64] = Array.new(n, 2.0);
  let mut o: Array[f64] = Array.new(n, 0.0);
  let asl = a[0..n];
  let bsl = b[0..n];
  let osl = o[0..n];
  match ops.addInto[f64](osl, asl, bsl) { Ok(_) => {}, Err(_) => {} }
  match ops.divInto[f64](osl, bsl, asl) { Ok(_) => {}, Err(_) => {} }
  match reduce.sum[f64](asl) { Ok(_) => {}, Err(_) => {} }
  match matmul.gemmInto[f64](osl, asl, bsl, 8, 8, 8, 8, 8, 8, 0, 0) { Ok(_) => {}, Err(_) => {} }
  // Contiguous rank-2: delegates into ops.addInto's window arm.
  let sh2: Array[i32] = [8, 8];
  let cst: Array[i32] = [8, 1];
  match broadcast.addInto[f64](osl, asl, cst, bsl, cst, sh2) { Ok(_) => {}, Err(_) => {} }
  // General strided fallback: no contiguous, scalar or row/column pattern.
  let gst: Array[i32] = [5, 2];
  let gsb: Array[i32] = [3, 2];
  match broadcast.addInto[f64](osl, asl, gst, bsl, gsb, sh2) { Ok(_) => {}, Err(_) => {} }
  return 0;
}
`;

function compileDriver(build) {
  const compiled = compiler.compileProject(DRIVER, {
    path: "/kernels170-ir-audit/probe.rho",
    resolve: diskResolver(),
    scopes: [{ dir: "/kernels170-ir-audit", dependencies: repoDependencyTable() }],
    ...(build !== undefined ? { build } : {}),
  });
  if (compiled.result.ok !== true) {
    const details = compiled.result.diagnostics
      .map((d) => `${d.code}: ${d.message}`)
      .join("\n");
    throw new Error(`the audit driver failed to compile:\n${details}`);
  }
  return compiled.ir ?? compiled.result.ir;
}

// The protocol member names the no-per-element law names; any call whose
// callee ends in one of these is a surviving protocol dispatch.
const PROTOCOL_RE = /__(loadScalar|storeScalar|loadWindow|storeWindow|loadVec|storeVec|widen|truncate|zero|one|splat|sumVec|fromReal)$/;
const GENERIC_RE = /__(lessT|leT|greaterT|geT|eqT|minT|maxT|absT|divBadT|remT|cellStride|isFloatRow)$/;

function auditFn(ir, name) {
  const fn = ir.funcs.find((f) => f.name === name);
  if (fn === undefined) return { missing: true };
  const calls = {};
  const kinds = {};
  const walk = (instrs, depth) => {
    for (const ins of instrs) {
      kinds[ins.k] = (kinds[ins.k] ?? 0) + 1;
      if (ins.k === "call") {
        const rec = calls[ins.func] ?? { total: 0, maxDepth: 0, atDepth: {} };
        rec.total += 1;
        if (depth > rec.maxDepth) rec.maxDepth = depth;
        rec.atDepth[depth] = (rec.atDepth[depth] ?? 0) + 1;
        calls[ins.func] = rec;
      }
      if (ins.k === "if") { walk(ins.then, depth); walk(ins.else, depth); }
      else if (ins.k === "while") { walk(ins.condInstrs, depth + 1); walk(ins.body, depth + 1); }
      else if (ins.k === "blockScope") walk(ins.body, depth);
    }
  };
  walk(fn.body, 0);
  return { missing: false, calls, kinds };
}

function printAudit(build, ir, names) {
  console.log(`\n=== build: ${build === undefined ? "default (simd)" : JSON.stringify(build)} ===`);
  const all = ir.funcs.map((f) => f.name);
  console.log(`functions lowered: ${all.length}`);
  for (const name of names) {
    const a = auditFn(ir, name);
    if (a.missing) {
      const near = all.filter((n) => n.includes(name.split("__")[0]));
      console.log(`\n-- ${name}: NOT FOUND (candidates: ${near.slice(0, 6).join(", ")})`);
      continue;
    }
    const entries = Object.entries(a.calls).sort((x, y) => y[1].maxDepth - x[1].maxDepth);
    const looped = entries.filter(([_, r]) => r.maxDepth >= 1);
    console.log(`\n-- ${name}`);
    console.log(`   call sites total: ${entries.reduce((s, [_, r]) => s + r.total, 0)}, distinct callees: ${entries.length}, calls inside loops: ${looped.reduce((s, [_, r]) => s + r.atDepth[Object.keys(r.atDepth).filter((d) => d >= 1).join(",")] ?? 0, 0)}`);
    for (const [callee, r] of entries) {
      const tag = PROTOCOL_RE.test(callee) ? " [PROTOCOL]" : GENERIC_RE.test(callee) ? " [tag-fold]" : "";
      const depths = Object.entries(r.atDepth).map(([d, c]) => `d${d}x${c}`).join(" ");
      console.log(`   ${callee}${tag}  total=${r.total} maxDepth=${r.maxDepth} (${depths})`);
    }
    const kindLine = Object.entries(a.kinds).sort((x, y) => y[1] - x[1]).map(([k, c]) => `${k}:${c}`).join(" ");
    console.log(`   instr kinds: ${kindLine}`);
  }
}

const AUDITED = [
  "ops.addCoreT__f64",
  "ops.divCoreT__f64",
  "reduce.sum__f64",
  "matmul.mmTileT__f64",
  "broadcast.addInto__f64",
];

const irDefault = compileDriver(undefined);
printAudit(undefined, irDefault, AUDITED);
const irScalar = compileDriver({ features: [] });
printAudit({ features: [] }, irScalar, AUDITED);

if (args.values.json) {
  const report = { generatedBy: "lab/kernels170-ir-audit.mjs", builds: {} };
  for (const [label, ir] of [["default", irDefault], ["featuresEmpty", irScalar]]) {
    const fns = {};
    for (const name of AUDITED) {
      const a = auditFn(ir, name);
      fns[name] = a;
    }
    report.builds[label] = { functions: ir.funcs.length, audited: fns };
  }
  writeFileSync(args.values.json, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nwrote ${args.values.json}`);
}
