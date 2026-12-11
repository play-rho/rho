/**
 * esbuild plugin exposing the showcased programs as data.
 *
 * `import examples from "examples:playground"` -> `examples/*.rho`
 * `import benchmarks from "examples:bench"`     -> `examples/bench/*.rho`
 *
 * The bundles therefore carry the very files that `tools/examples.test.mjs`
 * compiles and runs, so the website can never show a program that stopped
 * working.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listExamples } from "./examples.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SETS = {
  "examples:playground": "examples",
  "examples:bench": "examples/bench",
};

export function rhoExamplesPlugin() {
  return {
    name: "rho-examples",
    setup(build) {
      build.onResolve({ filter: /^examples:(playground|bench)$/ }, (args) => ({
        path: args.path,
        namespace: "rho-examples",
      }));
      build.onLoad({ filter: /.*/, namespace: "rho-examples" }, (args) => {
        const examples = listExamples(join(ROOT, SETS[args.path]));
        return {
          contents: `export default ${JSON.stringify(examples)};\n`,
          loader: "js",
        };
      });
    },
  };
}
