/**
 * Loader for the showcased rho programs under `examples/` (and the same
 * shape shared by `lab/kernels/bench/*.rho`).
 *
 * Every example is a complete program whose first line carries one piece of
 * metadata:
 *
 *   // title: <display name>
 *
 * The title names the program in the playground dropdown, the website's
 * gallery and `rho test --filter`. Everything a program does is pinned by
 * real tests — the in-code suites under `tests/examples/*.test.rho` (and
 * each example project's own `src/*.test.rho`), run by `rho test` and by
 * `tools/example-tests.test.mjs` — never by conventions inside comments.
 * `tools/examples.test.mjs` compiles and runs every showcased program and
 * only asks for a clean, leak-free run in canonical format.
 *
 * `examples/*.rho` feed the playground, the website and the README;
 * `lab/kernels/bench/*.rho` feed the benchmark suite and the live benchmark
 * on the website.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Parse one example file.
 * `text` is the whole file; `program` is what a reader should be shown
 * (the `// title:` line and the blank line after it removed).
 */
export function parseExample(file, text) {
  const match = /^\/\/ title: (.*)\n?/.exec(text);
  if (!match) {
    throw new Error(`${file}: missing '// title:' header line`);
  }
  return {
    file,
    title: match[1].trim(),
    text,
    program: text.slice(match[0].length).replace(/^\n/, ""),
  };
}

/**
 * List every `.rho` example in `dir` (non-recursive), sorted by file name.
 */
export function listExamples(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".rho"))
    .sort()
    .map((name) => parseExample(name, readFileSync(join(dir, name), "utf8")));
}
