// testaudit probe 2: calling the SIMD-only surface under a no-SIMD build —
// the error's shape, and the pure-instantiation law for the lane family.
import { compileProject } from "../../packages/compiler/dist/src/index.js";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { repoDependencyTable } from "../../tools/package-catalog.mjs";
import { readRhoAbi } from "../../packages/compiler/dist/src/index.js";

const STD = { scopes: undefined };
const CASES = [
  ["call lane fn", `import "std/mathsimd";
fn main() -> i32 {
  let v = mathsimd.expF64x2(F64x2.splat(1.0));
  println(v.lane(0));
  0
}`],
  ["call typed wrapper", `import "std/simd";
fn main() -> i32 {
  let v = simd.f64x2Splat(1.0);
  println(v.lane(0));
  0
}`],
];
for (const [label, src] of CASES) {
  for (const features of [[], ["simd"]]) {
    const project = compileProject(src, {
      path: "/tmp/probe.rho",
      scopes: [{ dir: process.cwd() + "/tools", dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
      build: { features },
    });
    const r = project.result;
    console.log(`${label} features=${JSON.stringify(features)}: ${r.ok ? "OK" : r.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ").slice(0, 220)}`);
  }
}
