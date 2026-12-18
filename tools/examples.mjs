/**
 * Loader for the showcased rho programs under `examples/`.
 *
 * Every example is a complete program whose first lines carry metadata:
 *
 *   // title: <display name>
 *   // expect: <what main() must return>
 *   // expect-print: <one line of expected stdout, repeated per line>
 *   // externs: <space-separated extern namespaces the harness must supply>
 *
 * `expect-print` lines are optional. Together they state the program's whole
 * stdout: the compiled module must write exactly those lines, each terminated
 * by a newline, to file descriptor 1. `externs` is optional too: it names the
 * extern namespaces a program declares itself (rather than through a std
 * unit), and `tools/examples.test.mjs` binds each named namespace from its
 * host-side function table before instantiating.
 *
 * `examples/*.rho` feed the playground, the website and the README;
 * `lab/kernels/bench/*.rho` feed the benchmark suite and the live benchmark on
 * the website. `tools/examples.test.mjs` compiles and runs every one of them.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Parse one example file.
 * `text` is the whole file; `program` is what a reader should be shown
 * (the metadata header and the blank line after it removed).
 */
export function parseExample(file, text) {
  const meta = {};
  const expectPrint = [];
  let rest = text;
  for (;;) {
    const match = /^\/\/ (title|expect|expect-print|externs): (.*)\n?/.exec(rest);
    if (!match) break;
    if (match[1] === "expect-print") {
      expectPrint.push(match[2].trim());
    } else {
      meta[match[1]] = match[2].trim();
    }
    rest = rest.slice(match[0].length);
  }
  if (!meta.title || !meta.expect) {
    throw new Error(`${file}: missing '// title:' or '// expect:' header line`);
  }
  return {
    file,
    title: meta.title,
    expect: meta.expect,
    expectPrint: expectPrint.length > 0 ? expectPrint : undefined,
    externs: meta.externs !== undefined ? meta.externs.split(/\s+/).filter((ns) => ns !== "") : undefined,
    text,
    program: rest.replace(/^\n/, ""),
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
