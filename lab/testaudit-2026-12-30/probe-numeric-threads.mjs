// testaudit probe: run the touched ndarray suites with stdout captured,
// under the plain build and the threads build.
import { compileProject, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { repoDependencyTable } from "../../tools/package-catalog.mjs";
import { join } from "node:path";
import { readFileSync } from "node:fs";

const TESTS_DIR = join(process.cwd(), "tests", "ndarray");
const FILES = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["numeric.test.rho", "masks.test.rho"];

for (const file of FILES) {
  for (const [name, build] of [["plain", undefined], ["threads", { features: ["threads"] }]]) {
    const source = readFileSync(join(TESTS_DIR, file), "utf8");
    const compiled = compileProject(source, {
      path: join(TESTS_DIR, file),
      resolve: diskResolver(),
      scopes: [{ dir: TESTS_DIR, dependencies: repoDependencyTable() }],
      ...(build !== undefined ? { build } : {}),
    });
    if (!compiled.result.ok) {
      console.log(`${file}@${name}: compile refused:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n").slice(0, 900)}`);
      continue;
    }
    let out = "";
    let status = "?";
    let live = "?";
    try {
      const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => { out += t; });
      status = instance.exports.main();
      live = instance.exports.__rho_live_objects();
    } catch (e) {
      console.log(`${file}@${name}: RUN THREW ${String(e.message || e).slice(0, 200)}`);
      console.log(out);
      continue;
    }
    console.log(`${file}@${name}: exit=${status} live=${live}`);
    if (out.length > 0) console.log(out.slice(0, 2000));
  }
}
