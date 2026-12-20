#!/usr/bin/env node
/**
 * One-shot codemod for todo.md item 1: the `.` path separator replaces the
 * double colon everywhere rho source is spelled.
 *
 * The rewrite rule is deliberately narrow: an identifier character must sit
 * on BOTH sides of the old two-colon separator. That rewrites every
 * source-level path (module items, enum variants, prose mentions) while —
 * at run time — leaving the compiler's then-internal separator untouched:
 * the mangled-name machinery joined and split on a bare two-character
 * literal (`split`, `join`, template prefixes) which never has identifier
 * characters on both sides of the separator itself, so the rule's
 * adjacency requirement is exactly what left it alone. CSS
 * pseudo-elements and the Rust probes under lab/ (a different language,
 * compiled by rustc) are excluded by extension.
 *
 * Scope:
 * - every `.rho` file (std, tests, examples, demo, showcase, lab, seeds,
 *   example projects) — code, string literals and comments alike, so the
 *   doc comments stay consistent with the new spelling;
 * - every `.md` file (README, spec en+zh, docs, CHANGELOG en+zh, todo,
 *   AGENTS) — prose mentions of the syntax;
 * - embedded rho sources in the TS/MJS/CJS/HTML of the test and site trees
 *   (each package's test tree, tools, the site's pages and prepare scripts, the
 *   editor packages' snippets): the expectation strings these trees pin are
 *   user-facing spellings and follow the source.
 * - packages/compiler/src, packages/lsp/src and packages/cli/src are
 *   INTENTIONALLY untouched here: they mix internal representation
 *   strings with user-facing spellings, and were migrated by hand.
 *
 * Run from the repo root: `node tools/codemod-dot-separator.mjs [--dry]`.
 * Kept for the record at lab/codemod-dot-separator.mjs after the migration.
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname, sep } from "node:path";

const ROOT = process.cwd();
const DRY = process.argv.includes("--dry");

/** A double colon with identifier characters on both sides — never the bare
 * two-character literal. */
const PATH_SEP = /(?<=[A-Za-z0-9_])::(?=[A-Za-z0-9_])/g;

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  "backup",
  ".pnpm-store",
  "build",
]);
/** Text kinds the rewrite applies to without a safe-set question. */
const ALWAYS = new Set([".rho", ".md"]);
/**
 * Code kinds rewritten only inside the safe set (the trees whose old
 * separators are source spellings or user-facing pins, not the compiler's
 * internal representation).
 */
const CODE = new Set([".ts", ".tsx", ".mjs", ".js", ".cjs", ".html"]);
/** The safe set: directory prefixes (relative to ROOT) whose code files rewrite. */
const SAFE_PREFIXES = [
  "tools",
  "packages/compiler/test",
  "packages/cli/test",
  "packages/lsp/test",
  "packages/site/src",
  "packages/site/test",
  "packages/site/app",
  "packages/playground/src",
  "packages/playground/test",
  "packages/vite-plugin/src",
  "packages/vite-plugin/test",
  "packages/esbuild-plugin/src",
  "packages/esbuild-plugin/test",
  "packages/register/src",
  "packages/register/test",
  "packages/vscode/src",
  "packages/vscode/test",
  "packages/vscode/snippets",
  "packages/std",
  "lab",
  "demo",
  "seeds",
  "examples",
  "std",
  "tests",
  "showcase",
  "spec",
  "docs",
].map((p) => p.split("/").join(sep));
/** The grammar spells token regexes; its separator rules are migrated by hand. */
const SKIP_FILES = new Set([
  join("packages", "vscode", "syntaxes", "rho.tmLanguage.json"),
  "tools/codemod-dot-separator.mjs".split("/").join(sep),
]);

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      yield* walk(full);
    } else {
      yield full;
    }
  }
}

const rel = (p) => p.slice(ROOT.length + 1);
const inSafeSet = (p) => SAFE_PREFIXES.some((prefix) => p.startsWith(prefix + sep) || p === prefix);

let filesChanged = 0;
let totalRepl = 0;
const perArea = new Map();
for (const file of walk(ROOT)) {
  if (SKIP_FILES.has(rel(file))) continue;
  const ext = extname(file);
  const applies = ALWAYS.has(ext) || (CODE.has(ext) && inSafeSet(rel(file)));
  if (!applies) continue;
  const text = readFileSync(file, "utf8");
  let count = 0;
  const next = text.replace(PATH_SEP, () => {
    count++;
    return ".";
  });
  if (count === 0) continue;
  if (!DRY) writeFileSync(file, next);
  filesChanged++;
  totalRepl += count;
  const area = rel(file).split(sep).slice(0, 2).join("/");
  perArea.set(area, (perArea.get(area) ?? 0) + count);
}
for (const [area, n] of [...perArea].sort()) console.log(`${String(n).padStart(6)}  ${area}`);
console.log(`${DRY ? "would rewrite" : "rewrote"} ${totalRepl} separators across ${filesChanged} files`);
