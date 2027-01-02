#!/usr/bin/env node
/**
 * IR body-size introspection for the smallArray miss rows' whole chains:
 * compile one driver that touches every miss row's public call once, then
 * lower and walk the pre-inline IR — the instruction count of every wrapper
 * and core the chains ride (the inline pass's 40-instruction entry budget
 * judges each), then run the inline pass and show what actually spliced
 * into main and what stays a real call.
 *
 *   node lab/smallarray-irsize.mjs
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

// One call per miss row, spelled exactly as the census drivers spell them.
const DRIVER = `
import "kernels/vector";
import "kernels/vectorf32";
import "kernels/intvector";
import "kernels/bytes";
import "kernels/reduce";
import "kernels/convert";
import "kernels/gemm";

fn main() -> i32 {
  let n = 8;
  let a: Array[f64] = Array.new(n, 1.25);
  let b: Array[f64] = Array.new(n, 0.5);
  let mut z: Array[f64] = Array.new(n, 0.0);
  let af: Array[f32] = Array.new(n, 1.25);
  let bf: Array[f32] = Array.new(n, 0.5);
  let mut zf: Array[f32] = Array.new(n, 0.0);
  let ai: Array[i32] = Array.new(n, 3);
  let bi: Array[i32] = Array.new(n, 5);
  let mut zi: Array[i32] = Array.new(n, 0);
  let mut src = Bytes.new(n);
  let mut si = 0;
  while si < n {
    src.push(0);
    si += 1;
  }
  si = 0;
  while si < n {
    src[si] = (si * 7 + 3) & 255;
    si += 1;
  }
  let mut dst = Bytes.new(n);
  let mut di = 0;
  while di < n {
    dst.push(0);
    di += 1;
  }
  let mut cur = Bytes.new(n);
  let mut ci = 0;
  while ci < n {
    cur.push(0);
    ci += 1;
  }
  let mut prev = Bytes.new(n);
  let mut pj = 0;
  while pj < n {
    prev.push(0);
    pj += 1;
  }
  let srcWin = src[0..n];
  let sb: Array[bf16] = Array.new(n, bf16.fromF32(1.0));
  let c: Array[f32] = Array.new(n * n, 0.0);
  let r = 0;
  match vector.addInto(z, a, b) { Ok(_) => {}, Err(_) => return 1 };
  match vector.axpyInto(z, 1.25, a, b) { Ok(_) => {}, Err(_) => return 1 };
  match vector.copyInto(z, a) { Ok(_) => {}, Err(_) => return 1 };
  match vectorf32.addInto(zf, af, bf) { Ok(_) => {}, Err(_) => return 1 };
  match vectorf32.axpyInto(zf, 1.25, af, bf) { Ok(_) => {}, Err(_) => return 1 };
  match intvector.addInto(zi, ai, bi) { Ok(_) => {}, Err(_) => return 1 };
  match bytes.copyInto(dst, srcWin) { Ok(_) => {}, Err(_) => return 1 };
  match bytes.addInto(cur, prev) { Ok(_) => {}, Err(_) => return 1 };
  let asl = a[0..n];
  let s = match reduce.sum[f64](asl) { Ok(v) => v, Err(_) => return 1 };
  let w = match convert.bf16ToF32(sb[0..n]) { Ok(v) => v, Err(_) => return 1 };
  match gemm.matmulIntoF32(c, af, bf, 2, 2, 2) { Ok(_) => {}, Err(_) => return 1 };
  let mut ck: i64 = z[0].toBits() + zf[0].toBits() + (zi[0] as i64) + (dst[0] as i64) + (cur[0] as i64) + s.toBits() + ((w[0] + c[0]) as f64).toBits() + (r as i64);
  println("ck=\\\${ck}");
  0
}
`;

const projectJs = await import(
  new URL("../packages/compiler/dist/src/project.js", import.meta.url).href
);
const project = projectJs.buildProject(DRIVER, {
  path: "/numerics/irsize.rho",
  scopes: SCOPES,
  resolve: RESOLVE,
});
if (!project.ok) {
  console.log("check failed:", project.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  process.exit(1);
}
const ir = compiler.lowerModule(project.check);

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

function callsOf(instrs) {
  const out = [];
  const stack = [instrs];
  while (stack.length > 0) {
    for (const ins of stack.pop()) {
      if (ins.k === "call" && ins.func !== undefined) out.push(ins.func);
      stack.push(...kidsOf(ins));
    }
  }
  return out;
}

const WATCH =
  /^(main$|vector\.(addInto|addCore|axpyInto|axpyCore|copyInto|copyCore)|vectorf32\.(addInto|addCore|axpyInto|axpyCore|copyInto|copyCore)|intvector\.(addInto|addCore)|bytes\.(copyInto|copyCore|addInto|addCore)|reduce\.|ops\.|convert\.(bf16ToF32|bf16ToF32Into|bf16ToF32Core|decodeBf16Lanes|gatherBf16Quad)|gemm\.(matmulIntoF32|matmulCoreF32|matmulKernelF32))/;

console.log("== pre-inline IR body sizes (the inline budget judges <= 40) ==");
for (const f of ir.funcs) {
  if (!WATCH.test(f.name)) continue;
  const size = countBody(f.body ?? []);
  const callees = [...callsOf(f.body ?? [])];
  console.log(`  ${f.name.padEnd(52)} size=${String(size).padStart(4)}  calls=[${callees.join(", ")}]`);
}

const inlineStats = compiler.inlineFunctions(ir, 1);
console.log(`\ninline sites=${inlineStats.sites} iterations=${inlineStats.iterations}`);
console.log("\n== post-inline: main's remaining calls and the surviving wrappers ==");
for (const f of ir.funcs) {
  if (!WATCH.test(f.name)) continue;
  const size = countBody(f.body ?? []);
  const callees = [...callsOf(f.body ?? [])];
  console.log(`  ${f.name.padEnd(52)} size=${String(size).padStart(4)}  calls=[${callees.join(", ")}]`);
}
