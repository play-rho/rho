/**
 * The tested-examples law's machinery: every fenced rho block inside a
 * `///` doc-comment run must COMPILE, and a block that carries
 * `// expect-print:` lines must RUN and print exactly those lines.
 *
 * A doc block documents a module's usage, so it is compiled the same way a
 * reader would use it — as a small driver program that imports the
 * documented module:
 *
 * - a block in `std/<unit>.rho` gets `import "std/<unit>.rho";` prepended
 *   and compiles with the builtin `std` dependency pointed at the repo's
 *   `std/` — the same route `examples/*.rho` take (`tools/examples.test.mjs`);
 * - a block in an example's doc run compiles standalone (the example is a
 *   program, not a module to import), with the same builtin `std` scope;
 * - a block with no `fn main` gets a trivial one synthesized — the block
 *   still has to parse and type-check as a module-plus-main driver, but
 *   nothing runs beyond startup;
 * - `// expect-print:` lines (the exact convention the example headers use)
 *   make the block run: the driver's stdout must equal those lines, and the
 *   run must end leak-free, like every example.
 *
 * The section/block conventions themselves (what counts as a fenced block,
 * `# ` section headers, `#tag` not being a header) live in the compiler's
 * `doc-text` module — the one parser every consumer shares. This module is
 * only the scan (find the `///` runs in a source) and the driver assembly;
 * `doc-examples.test.mjs` applies the law to every real file and proves the
 * check catches a deliberately broken block.
 */

import { tokenize } from "../packages/compiler/dist/src/index.js";
import { docExampleBlocks, isRhoDocBlock } from "../packages/compiler/dist/src/doc-text.js";

/** True for a doc-comment comment token: exactly `///`, not a `////` rule. */
function isDocComment(comment) {
  return comment.text.startsWith("///") && comment.text.charAt(3) !== "/";
}

/** A doc-comment line's text: the comment minus `///` and one space. */
function docCommentText(comment) {
  return comment.text.slice(3).replace(/^ /, "");
}

/**
 * True when only whitespace and exactly one line break sit between two
 * offsets (the lexer ends each line comment's span at its newline).
 */
function isNextLine(source, from, to) {
  return /^[ \t\r]*\n[ \t\r]*$/.test(source.slice(from, to));
}

/**
 * Every `///` doc-comment run in a source, in order, as plain text: the
 * contiguous `///` lines (a blank line, any other comment or any code ends
 * a run), each stripped of `///` and one space, `\n`-joined. Runs are found
 * whether or not they attach to anything — a fenced block is a code
 * example wherever its run sits.
 */
export function docRunsOf(source) {
  const comments = [];
  tokenize(source, (comment) => comments.push(comment));
  const runs = [];
  let i = 0;
  while (i < comments.length) {
    if (!isDocComment(comments[i])) {
      i++;
      continue;
    }
    const lines = [docCommentText(comments[i])];
    let last = comments[i];
    i++;
    while (i < comments.length && isDocComment(comments[i]) && isNextLine(source, last.end, comments[i].start)) {
      lines.push(docCommentText(comments[i]));
      last = comments[i];
      i++;
    }
    runs.push(lines.join("\n"));
  }
  return runs;
}

/** The `// expect-print:` lines of a block, in order (the example header convention). */
function expectPrintOf(code) {
  const lines = [];
  for (const line of code.split("\n")) {
    const match = /^\/\/ expect-print: (.*)$/.exec(line);
    if (match !== null) lines.push(match[1].trim());
  }
  return lines;
}

/**
 * Every fenced rho block of a source's doc runs, in order: the block's code,
 * the section it sits in (`undefined` for the summary), the fence's language
 * (`""` when bare — rho implied), and its `// expect-print:` lines. Blocks
 * in other languages (`text`, output transcripts) are not code examples and
 * come back nowhere.
 */
export function docBlocksOf(source) {
  const blocks = [];
  for (const run of docRunsOf(source)) {
    for (const block of docExampleBlocks(run)) {
      if (!isRhoDocBlock(block)) continue;
      blocks.push({
        section: block.section,
        lang: block.lang,
        code: block.code,
        expectPrint: expectPrintOf(block.code),
      });
    }
  }
  return blocks;
}

/** True when the block spells its own `fn main`. */
export function blockHasMain(code) {
  return /(^|\n)\s*(pub\s+)?fn\s+main\s*\(/.test(code);
}

/** True when the block already imports `importPath` under either spelling (`std/fmt`, `std/fmt.rho`). */
function blockImports(code, importPath) {
  const bare = importPath.replace(/\.rho$/, "");
  return new RegExp(`import\\s+"(?:${bare.replace(/[/.]/g, "\\$&")}(?:\\\\.rho)?)"`).test(code);
}

/**
 * The driver a doc block compiles as: the documented module's import first
 * — unless the block carries its own (a block that shows its imports is the
 * better documentation, and a second import would name the module twice) —
 * then the block, then a synthesized `fn main` when the block carries none.
 * The import goes ABOVE the block — a reader's mental model of "usage of
 * module X" is exactly this file.
 */
export function docDriverOf(block, importPath) {
  const lines = [];
  if (importPath !== undefined && !blockImports(block.code, importPath)) {
    lines.push(`import "${importPath}";`, "");
  }
  lines.push(block.code);
  if (!blockHasMain(block.code)) lines.push("", "fn main() -> i32 {", "  0", "}");
  return `${lines.join("\n")}\n`;
}

/**
 * One doc block's compile plan: the driver source, the virtual path it
 * compiles under (inside a `.doc-examples` scratch directory, so a std
 * unit's own sibling imports resolve at the std root while the driver never
 * collides with a real file), and the compile scopes (the builtin `std`
 * dependency, exactly as the CLI and the example harness register it).
 *
 * `kind` is `"std"` for a block documented in `std/<unit>.rho` (the import
 * of that unit is prepended) and `"example"` for a block in an example's
 * doc run (no import: the example is a program, its block self-contained).
 */
export function docCompilePlan(block, file) {
  if (file.kind === "std") {
    const driverDir = `${file.stdDir}.doc-examples`;
    return {
      kind: "std",
      source: docDriverOf(block, `std/${file.unit}.rho`),
      path: `${driverDir}/${file.unit}.driver.rho`,
      scopes: [{ dir: driverDir, dependencies: [{ name: "std", root: file.stdDir }] }],
    };
  }
  return {
    kind: "example",
    source: docDriverOf(block, undefined),
    path: file.path,
    scopes: [{ dir: file.dir, dependencies: [{ name: "std", root: file.stdDir }] }],
  };
}
