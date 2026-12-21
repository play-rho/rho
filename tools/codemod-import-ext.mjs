#!/usr/bin/env node
/**
 * One-shot codemod for todo.md item 51 (phase a): an import names a module,
 * never a file, so the `.rho` extension leaves every import literal in the
 * repository's own trees.
 *
 * The rewrite rule, applied to the path inside `import "…";` literals only:
 * - `import "x";`          -> `import "x";`          (strip the extension)
 * - `import "geom/vec";`   -> `import "geom/vec";`   (strip the extension)
 * - `import "std/json";`  and every deeper `..`-spelled cousin ->
 *     `import "std/json";`  (the legacy relative std spelling routes through
 *     the `std` dependency every host registers, so the relative climb goes
 *     away with the extension)
 *
 * The rule matches the import STATEMENT's double-quoted path only — a TS
 * `import … from "…"` never carries the `import "` shape, so file-map keys
 * (`"vector.rho"` as a resolver-map key), URL strings and prose that merely
 * names a file stay untouched. Markdown fences rewrite like source.
 *
 * Scope: every `.rho` file, every `.md` file, and the embedded rho sources
 * in the TS/MJS/CJS/HTML of the repo's own trees (demo, tests, showcase,
 * lab, packages, tools, std, examples, spec, docs, README). Generated or
 * copied trees are skipped (dist, build, coverage, node_modules, the
 * gitignored std copies under packages/cli/std; the @play-rho/std package
 * ships its units at the package root, so the root's own files need the
 * skip too).
 *
 * Run from the repo root: `node tools/codemod-import-ext.mjs [--dry]`.
 * Kept as a tool: item 55's package-layout migration reuses the same
 * import-literal walk.
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname, sep } from "node:path";

const ROOT = process.cwd();
const DRY = process.argv.includes("--dry");

/** An import statement's double-quoted path (rho's one import spelling). */
const IMPORT_LITERAL = /import\s+"([^"\n]+)"/g;

/**
 * The legacy relative std spellings (`../../std/test.rho` and friends)
 * become the dependency-routed form; anything else just strips `.rho`.
 */
function rewritePath(path) {
  const selfSegment = path === "." || path.startsWith("./");
  if (!path.endsWith(".rho") && !selfSegment) return undefined;
  const stripped = path.endsWith(".rho") ? path.slice(0, -".rho".length) : path;
  const bare = stripped.startsWith("./") ? stripped.slice(2) : stripped;
  const std = /^(?:\.\.\/)+std\/([^/]+)$/.exec(bare);
  if (std !== null) return `std/${std[1]}`;
  return bare === "" ? undefined : bare;
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  "backup",
  "scratch",
  ".pnpm-store",
  "build",
  "coverage",
  "out-site-rewrite",
]);
/**
 * The gitignored std build copies (regenerated from std/, never edited), the
 * history files — a changelog and the todo record what pinned the law at the
 * time, so the import spellings quoted in their prose stay as written (an
 * earlier run rewrote them into nonsense ("`import "std/json";` and
 * `import "std/json";` name the same file") and had to be reverted) — and
 * the refusals' own specimens: the registry entry, the errors page
 * generated from it, the pin test, and the spec's module pages all spell
 * the retired `.rho` and `./` forms ON PURPOSE, because compiling them is
 * what triggers the refusals.
 */
const SKIP_PATHS = [
  join("packages", "cli", "std"),
  join("packages", "std"),
  "CHANGELOG.md",
  "CHANGELOG.zh.md",
  "todo.md",
  "docs/errors.md",
  "spec/reference/modules.md",
  "spec/reference/syntax.md",
  join("packages", "site", "src", "spec", "index.html"),
  join("packages", "compiler", "src", "diagnostics.ts"),
  join("packages", "compiler", "test", "multi-file.test.ts"),
  join("packages", "lsp", "test", "lsp-negative.test.ts"),
];
const TEXT = new Set([".rho", ".md", ".ts", ".tsx", ".mjs", ".js", ".cjs", ".html"]);

let filesChanged = 0;
let sitesChanged = 0;

function walk(dir, rel) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, relPath);
    } else if (TEXT.has(extname(entry.name))) {
      rewriteFile(full, relPath);
    }
  }
}

function rewriteFile(full, relPath) {
  const rel = relPath.split(sep).join("/");
  // A skip entry names a file exactly, or a subtree by directory prefix
  // (the std build copies are directories whose every file is skipped).
  if (SKIP_PATHS.some((p) => rel === p || rel.startsWith(`${p}/`))) return;
  let text;
  try {
    text = readFileSync(full, "utf8");
  } catch {
    return;
  }
  let count = 0;
  const out = text.replace(IMPORT_LITERAL, (whole, path, offset) => {
    const next = rewritePath(path);
    if (next === undefined) return whole;
    // A regex literal (`/import "x.rho" as y/`) is a pin over the spelling,
    // not a spelling — and rewriting inside one would eat the
    // backslash-dot (`.rho` -> `\`). Skip any match whose nearest preceding
    // non-whitespace character is the slash that opens the regex.
    let before = offset - 1;
    while (before >= 0 && /\s/.test(text[before])) before--;
    if (before >= 0 && text[before] === "/") return whole;
    count++;
    return `import "${next}"`;
  });
  if (count > 0) {
    filesChanged++;
    sitesChanged += count;
    console.log(`${relPath}: ${count}`);
    if (!DRY) writeFileSync(full, out);
  }
}

walk(ROOT, "");
console.log(
  DRY
    ? `dry run: ${sitesChanged} import literals in ${filesChanged} files`
    : `rewrote ${sitesChanged} import literals in ${filesChanged} files`,
);
