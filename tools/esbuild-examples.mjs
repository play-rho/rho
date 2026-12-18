/**
 * esbuild plugin exposing the showcased programs as data.
 *
 * `import examples from "examples:playground"` -> `examples/*.rho`
 * `import benchmarks from "examples:bench"`   -> `lab/kernels/bench/*.rho`
 * `import examples from "examples:landing"`   -> the examples the landing
 *                                                page's tour cards name
 *
 * The bundles therefore carry the very files that `tools/examples.test.mjs`
 * compiles and runs, so the website can never show a program that stopped
 * working. The landing page runs only its tour cards, so it carries only
 * the sources those cards name; the playground's dropdown is the one
 * consumer of the whole set.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listExamples } from "./examples.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SETS = {
  "examples:playground": "examples",
  "examples:bench": "lab/kernels/bench",
};

/** The examples the landing page's `data-example` cards name. */
function landingTour() {
  const html = readFileSync(join(ROOT, "packages/site/src/index.html"), "utf8");
  const named = new Set([...html.matchAll(/data-example="([^"]+)"/g)].map((m) => m[1]));
  const all = listExamples(join(ROOT, "examples"));
  const tour = all.filter((example) => named.has(example.file));
  if (tour.length !== named.size) {
    throw new Error("the landing page names an example that is not in examples/");
  }
  return tour;
}

/**
 * The example files `example-titles.ts` translates. A mapped example's
 * name ships once, in that map; only an unmapped example carries its
 * `// title:` header as the untranslated fallback.
 */
function mappedTitles() {
  const source = readFileSync(join(ROOT, "packages/site/src/assets/example-titles.ts"), "utf8");
  return new Set([...source.matchAll(/"([^"]+\.rho)":/g)].map((match) => match[1]));
}

export function rhoExamplesPlugin() {
  return {
    name: "rho-examples",
    setup(build) {
      build.onResolve({ filter: /^examples:(playground|bench|landing)$/ }, (args) => ({
        path: args.path,
        namespace: "rho-examples",
      }));
      build.onLoad({ filter: /.*/, namespace: "rho-examples" }, (args) => {
        const examples =
          args.path === "examples:landing" ? landingTour() : listExamples(join(ROOT, SETS[args.path]));
        // The pages use the file's name, its title (when the titles map
        // lacks it) and the shown program; the rest of the parsed record
        // (the whole text duplicating the program, the expected result and
        // print lines) is the test suite's business and stays out of the
        // bundles.
        const titles = mappedTitles();
        const shipped = examples.map(({ file, title, program }) =>
          titles.has(file) ? { file, program } : { file, title, program },
        );
        return {
          contents: `export default ${JSON.stringify(shipped)};\n`,
          loader: "js",
        };
      });
    },
  };
}
