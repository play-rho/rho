#!/usr/bin/env node
/**
 * The smallArray whole-call boundary's structural probe: compile one
 * driver per boundary arm (the pure call boundary with the boxed Result,
 * the same boundary with a unit return, the checks layer, the shipped
 * call), walk the pre- and post-inline IR, and name what the boundary
 * rides — which functions fold into main, which stay real calls, and
 * which runtime calls (the RC dup/release chain, the Result's box) each
 * boundary spelling carries. The timing decomposition
 * (lab/smallarray-decompose.mjs) prices the layers; this probe names the
 * machinery so the attribution is structural, not inferred.
 *
 *   node lab/smallarray-boundary-ir.mjs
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

// The four boundary drivers, each touching one spelling once.
const DRIVERS = {
  callOnly: `
import "kernels/vector";
import "kernels/vectorf32";

fn probeCallOnly(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> Result[unit, vector.KerErr] {
  Ok(())
}

fn main() -> i32 {
  let n = 8;
  let a: Array[f32] = Array.new(n, 1.25);
  let b: Array[f32] = Array.new(n, 0.5);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 20000 {
    match probeCallOnly(z, a, b) {
      Ok(_) => {},
      Err(_) => return 1,
    };
    r += 1;
  }
  let mut ck: i64 = z[0].toBits();
  println("ck=\\\${ck}");
  0
}
`,
  callUnit: `
import "kernels/vector";
import "kernels/vectorf32";

fn probeCallUnit(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> unit {
}

fn main() -> i32 {
  let n = 8;
  let a: Array[f32] = Array.new(n, 1.25);
  let b: Array[f32] = Array.new(n, 0.5);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 20000 {
    probeCallUnit(z, a, b);
    r += 1;
  }
  let mut ck: i64 = z[0].toBits();
  println("ck=\\\${ck}");
  0
}
`,
  callUnitStore: `
import "kernels/vector";
import "kernels/vectorf32";

fn probeCallUnitStore(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> unit {
  z[0] = a[0] + b[0];
}

fn main() -> i32 {
  let n = 8;
  let a: Array[f32] = Array.new(n, 1.25);
  let b: Array[f32] = Array.new(n, 0.5);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 20000 {
    probeCallUnitStore(z, a, b);
    r += 1;
  }
  let mut ck: i64 = z[0].toBits();
  println("ck=\\\${ck}");
  0
}
`,
  checks: `
import "kernels/vector";
import "kernels/vectorf32";

fn probeChecks(mut z: Array[f32], a: Array[f32], b: Array[f32]) -> Result[unit, vector.KerErr] {
  let n = a.len();
  if b.len() != n {
    return Err(vector.KerErr.LengthMismatch(n, b.len()));
  }
  if z.len() < n {
    return Err(vector.KerErr.BufferTooSmall(n, z.len()));
  }
  Ok(())
}

fn main() -> i32 {
  let n = 8;
  let a: Array[f32] = Array.new(n, 1.25);
  let b: Array[f32] = Array.new(n, 0.5);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 20000 {
    match probeChecks(z, a, b) {
      Ok(_) => {},
      Err(_) => return 1,
    };
    r += 1;
  }
  let mut ck: i64 = z[0].toBits();
  println("ck=\\\${ck}");
  0
}
`,
  lib: `
import "kernels/vector";
import "kernels/vectorf32";

fn main() -> i32 {
  let n = 8;
  let a: Array[f32] = Array.new(n, 1.25);
  let b: Array[f32] = Array.new(n, 0.5);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 20000 {
    match vectorf32.addInto(z, a, b) {
      Ok(_) => {},
      Err(_) => return 1,
    };
    r += 1;
  }
  let mut ck: i64 = z[0].toBits();
  println("ck=\\\${ck}");
  0
}
`,
};

const projectJs = await import(
  new URL("../packages/compiler/dist/src/project.js", import.meta.url).href
);

function kidsOf(ins) {
  if (ins.k === "if") return [ins.then, ins.else];
  if (ins.k === "while") return [ins.condInstrs ?? [], ins.body];
  if (ins.k === "switch") return [...ins.cases.map((c) => c.body), ins.fallback];
  if (ins.k === "blockScope") return [ins.body];
  return [];
}

function callsOf(instrs) {
  const out = [];
  const stack = [instrs];
  while (stack.length > 0) {
    for (const ins of stack.pop()) {
      if (ins.k === "call") out.push(ins.func ?? ins.callee ?? "?");
      stack.push(...kidsOf(ins));
    }
  }
  return out;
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

for (const [name, source] of Object.entries(DRIVERS)) {
  const project = projectJs.buildProject(source, {
    path: `/numerics/boundary-${name}.rho`,
    scopes: SCOPES,
    resolve: RESOLVE,
  });
  if (!project.ok) {
    console.log(`${name}: check failed:`, project.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    continue;
  }
  const ir = compiler.lowerModule(project.check);
  const pre = {};
  for (const f of ir.funcs) {
    if (f.name === "main" || /probeCall|probeChecks|vectorf32\.(addInto|addTiny8|addCore)/.test(f.name)) {
      pre[f.name] = { size: countBody(f.body ?? []), calls: [...new Set(callsOf(f.body ?? []))].slice(0, 12) };
    }
  }
  const inlineStats = compiler.inlineFunctions(ir, 1);
  const post = {};
  for (const f of ir.funcs) {
    if (f.name === "main" || /probeCall|probeChecks|vectorf32\.(addInto|addTiny8|addCore)/.test(f.name)) {
      post[f.name] = { size: countBody(f.body ?? []), calls: [...new Set(callsOf(f.body ?? []))].slice(0, 12) };
    }
  }
  console.log(`\n== ${name} (inline sites=${inlineStats.sites} iterations=${inlineStats.iterations}) ==`);
  console.log("  pre-inline:");
  for (const [fn, v] of Object.entries(pre)) {
    console.log(`    ${fn.padEnd(48)} size=${String(v.size).padStart(4)}  calls=[${v.calls.join(", ")}]`);
  }
  console.log("  post-inline:");
  for (const [fn, v] of Object.entries(post)) {
    console.log(`    ${fn.padEnd(48)} size=${String(v.size).padStart(4)}  calls=[${v.calls.join(", ")}]`);
  }
}
