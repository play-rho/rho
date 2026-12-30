// testaudit probe: what happens when a no-SIMD build imports std/mathsimd
// (whose every function is #[cfg(simd)] with no baseline arm)?
import { compileProject } from "../../packages/compiler/dist/src/index.js";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { testsDir } from "../../tools/std-test-shared.mjs";
import { repoDependencyTable } from "../../tools/package-catalog.mjs";
import { join } from "node:path";

const SOURCE = `import "std/mathsimd";
import "std/math";

fn main() -> i32 {
  println(math.exp(1.0));
  0
}
`;

for (const features of [[], ["simd"]]) {
  const project = compileProject(SOURCE, {
    path: join(testsDir, "simdoff_probe.rho"),
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    build: { features },
  });
  const result = project.result;
  if (result.ok) {
    console.log(`features=${JSON.stringify(features)}: OK (compiled)`);
  } else {
    console.log(`features=${JSON.stringify(features)}: refused — ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`.slice(0, 500));
  }
}
