/**
 * The bare-constructor census: counts qualified-vs-bare built-in
 * Option/Result constructor spellings across the repo's surfaces, one row
 * per area. It feeds the working list's bare-constructor acceptance ("no
 * replaceable qualified constructor left") and later drift reviews.
 *
 * THIS IS A CENSUS, NOT AN ORACLE. It counts text; it cannot resolve
 * names. A qualified occurrence it lists as a candidate is only a
 * candidate: the checker is the sole judge of whether the bare form
 * resolves to the same constructor (the W0217 lint fires exactly where it
 * does), and qualification is load-bearing for explicit type arguments
 * (`Result.Err[T, E](e)` — counted separately), user shadowing,
 * constructor-value positions (`xs.map(Result.Ok)`), constructor prefixes
 * under further dots (`Option.None.unwrapOr(d)`), the compiler's
 * synthesized bodies, and prose that deliberately teaches the fallback
 * rule (the W0217/E0220 registry rows, the spec's constructor law,
 * CHANGELOG history, todo.md). The census exits 0 whatever it finds; the
 * candidate list is a human's review queue, never a gate.
 *
 * Areas: every .rho source tree, the TS/JS surfaces that embed rho code
 * (probes, drivers, templates, fixtures), and the prose surfaces (README,
 * docs, spec, site pages and the site's generated data). Generated site
 * data reflects its sources as of the last site build — regenerate the
 * site before reading too much into its rows. The bare column is a raw
 * token count (it includes prose mentions and user variants of the same
 * names), so only its qualified-side counterpart is exact.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const QUALIFIED = /\b(?:Option\.(?:Some|None)|Result\.(?:Ok|Err))\b/g;
const BARE = /\b(?:Some|None|Ok|Err)\b/g;
// explicit type arguments: the qualified head is immediately followed by
// `[` (`Result.Err[T, E](e)`) — load-bearing by the language's own law
const TYPE_ARGS = /\b(?:Option\.(?:Some|None)|Result\.(?:Ok|Err))\s*\[/g;

// one area per row, first prefix match wins; `embedded` = TS/JS carrying
// rho code in strings, `rho` = plain .rho sources, `prose` = documents
const AREAS = [
  { label: "std (packages/std rho)", match: (p) => p.startsWith("packages/std/") && p.endsWith(".rho"), kind: "rho" },
  { label: "rho-libs (rho)", match: (p) => p.startsWith("packages/rho-libs/") && p.endsWith(".rho"), kind: "rho" },
  { label: "examples (rho)", match: (p) => p.startsWith("examples/") && p.endsWith(".rho"), kind: "rho" },
  { label: "tests (rho)", match: (p) => p.startsWith("tests/") && p.endsWith(".rho"), kind: "rho" },
  { label: "demos (rho)", match: (p) => p.startsWith("demo/") && p.endsWith(".rho"), kind: "rho" },
  { label: "showcase (rho)", match: (p) => p.startsWith("showcase/") && p.endsWith(".rho"), kind: "rho" },
  { label: "lab archive (before-* snapshots)", match: (p) => p.startsWith("lab/") && p.endsWith(".rho") && /(^|\/)(stdalg\/before-|probes-archive\/)/.test(p), kind: "rho" },
  { label: "lab (rho)", match: (p) => p.startsWith("lab/") && p.endsWith(".rho"), kind: "rho" },
  { label: "package test fixtures (rho)", match: (p) => p.startsWith("packages/") && p.endsWith(".rho"), kind: "rho" },

  { label: "compiler src (strings)", match: (p) => p.startsWith("packages/compiler/src/"), kind: "embedded" },
  { label: "compiler tests (embedded rho)", match: (p) => p.startsWith("packages/compiler/test/") && /\.(ts|mjs)$/.test(p), kind: "embedded" },
  { label: "cli (strings, fixtures)", match: (p) => p.startsWith("packages/cli/") && /\.(ts|mjs)$/.test(p), kind: "embedded" },
  { label: "lsp (strings, tests)", match: (p) => p.startsWith("packages/lsp/") && /\.(ts|mjs)$/.test(p), kind: "embedded" },
  { label: "playground", match: (p) => p.startsWith("packages/playground/") && /\.(ts|mjs)$/.test(p), kind: "embedded" },
  { label: "site assets + src pages", match: (p) => p.startsWith("packages/site/src/"), kind: "embedded" },
  { label: "site generated data", match: (p) => p.startsWith("packages/site/app/data/generated/"), kind: "embedded" },
  { label: "site tests (embedded rho)", match: (p) => p.startsWith("packages/site/test/"), kind: "embedded" },
  { label: "other packages (tests, drivers)", match: (p) => p.startsWith("packages/") && /\.(ts|mjs|js)$/.test(p), kind: "embedded" },
  { label: "tools/claims (probes)", match: (p) => p.startsWith("tools/claims/"), kind: "embedded" },
  { label: "tools (probes, tests)", match: (p) => p.startsWith("tools/") && /\.(ts|mjs|js)$/.test(p), kind: "embedded" },
  { label: "lab (embedded rho)", match: (p) => p.startsWith("lab/") && /\.(ts|mjs|js)$/.test(p), kind: "embedded" },

  { label: "README.md", match: (p) => p === "README.md", kind: "prose" },
  { label: "docs/ (generated errors page)", match: (p) => p.startsWith("docs/") && p.endsWith(".md"), kind: "prose" },
  { label: "spec/", match: (p) => p.startsWith("spec/") && p.endsWith(".md"), kind: "prose" },
  { label: "package READMEs", match: (p) => p.startsWith("packages/") && p.endsWith("README.md"), kind: "prose" },
  { label: "CHANGELOG.md (history)", match: (p) => p === "CHANGELOG.md", kind: "prose" },
  { label: "todo.md (planning)", match: (p) => p === "todo.md", kind: "prose" },
];

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === "dist" || e.name === "target" || e.name === ".rho-cache" || e.name === ".angular" || e.name === ".next") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
}

const files = [];
walk(root, files);
// never count the census's own source: its header and regexes quote the
// spellings it counts
const selfPath = relative(root, fileURLToPath(import.meta.url)).split(sep).join("/");
const scoped = files.filter((f) => relative(root, f).split(sep).join("/") !== selfPath);

const rows = new Map();
const candidates = [];
let unmatched = 0;
for (const abs of scoped) {
  const rel = relative(root, abs).split(sep).join("/");
  let area = null;
  for (const a of AREAS) {
    if (a.match(rel)) {
      area = a;
      break;
    }
  }
  const isRho = rel.endsWith(".rho");
  const isInteresting =
    area !== null || isRho || /\.(md|html|json)$/.test(rel);
  if (!isInteresting) continue;
  if (area === null) {
    // a md/html/json file no area claimed — count it under a fallback so
    // the totals stay honest
    unmatched += 1;
    continue;
  }
  let row = rows.get(area.label);
  if (!row) {
    row = { label: area.label, kind: area.kind, files: 0, qualified: 0, qualifiedTypeArgs: 0, bare: 0, byName: { "Option.Some": 0, "Option.None": 0, "Result.Ok": 0, "Result.Err": 0 } };
    rows.set(area.label, row);
  }
  row.files += 1;
  const text = readFileSync(abs, "utf8");
  const qualifiedHits = text.match(QUALIFIED) ?? [];
  row.qualified += qualifiedHits.length;
  row.qualifiedTypeArgs += (text.match(TYPE_ARGS) ?? []).length;
  for (const hit of qualifiedHits) {
    if (hit in row.byName) row.byName[hit] += 1;
  }
  row.bare += (text.match(BARE) ?? []).length - qualifiedHits.length;
  if (area.kind !== "prose" && qualifiedHits.length > 0) {
    // candidates: qualified occurrences outside the prose surfaces, with
    // the load-bearing shape visible on the line
    for (const [i, line] of text.split("\n").entries()) {
      if (!/\b(?:Option\.(?:Some|None)|Result\.(?:Ok|Err))\b/.test(line)) continue;
      const typeArgs = /\b(?:Option\.(?:Some|None)|Result\.(?:Ok|Err))\s*\[/.test(line);
      candidates.push({
        file: rel,
        line: i + 1,
        text: line.trim().slice(0, 160),
        hint: typeArgs
          ? "explicit type arguments on the line (load-bearing by law)"
          : "no type arguments on the line — review whether the bare form resolves here",
      });
    }
  }
}

const ordered = [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
let totalQualified = 0;
let totalTypeArgs = 0;
let totalBare = 0;
console.log("bare-constructor census — qualified Option./Result. constructors vs bare tokens");
console.log("(a census, not an oracle: see the header comment; bare counts are raw token counts)");
console.log("");
console.log("area".padEnd(38), "files", "qualified", "  w/[T,E]", "bare~", "  Some  None    Ok   Err");
for (const r of ordered) {
  totalQualified += r.qualified;
  totalTypeArgs += r.qualifiedTypeArgs;
  totalBare += r.bare;
  console.log(
    r.label.padEnd(38),
    String(r.files).padStart(5),
    String(r.qualified).padStart(9),
    String(r.qualifiedTypeArgs).padStart(8),
    String(r.bare).padStart(6),
    "  ",
    String(r.byName["Option.Some"]).padStart(5),
    String(r.byName["Option.None"]).padStart(5),
    String(r.byName["Result.Ok"]).padStart(5),
    String(r.byName["Result.Err"]).padStart(5),
  );
}
console.log("-".repeat(96));
console.log(
  "TOTAL".padEnd(38),
  "".padStart(5),
  String(totalQualified).padStart(9),
  String(totalTypeArgs).padStart(8),
  String(totalBare).padStart(6),
);
console.log("");
console.log(`candidates: ${candidates.length} qualified occurrence(s) outside prose, by line for review`);
for (const c of candidates) {
  console.log(`  ${c.file}:${c.line} [${c.hint}]`);
  console.log(`    ${c.text}`);
}
if (unmatched > 0) console.log(`(md/html/json files no area claimed: ${unmatched})`);
