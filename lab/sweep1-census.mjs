#!/usr/bin/env node
// sweep1 census — the firing solution for todo item 124's sweep 1 ("Work
// records"): a machine-checkable count of every todo-item citation, lane
// name, phase/wave planning phrase, TODO/FIXME-class note and narration
// marker over the census's scope, per file with line numbers and the
// matched text, sorted worst-first. Read-only: walks the tree, prints,
// writes nothing.
//
// Basis (the exact scope and the exact patterns this script counts):
//
// Scope: spec/**, docs/**, lab/notes/**, tools/**, std/**, tests/**,
// examples/**, packages/*/src/** and packages/*/test/**. Any path
// carrying node_modules/, dist/, .rho-cache/ or backup/ is skipped (the
// dist rule covers the site's generated bundle, packages/site/dist).
// Only the extensions in TEXT_EXT are read; a file that fails to decode
// as UTF-8 is skipped and named in the output.
//
// Patterns (each match is one count; a line can serve several
// categories):
//
//   itemSpace : /\bitems?\s+[0-9]+[a-z]?\b/gi      "item 104", "items 65",
//               "Item 130", "item 87b", "item 104's"; a range ("items
//               80–85") counts the numbers each pattern spell catches.
//   itemDash  : /\bitem-[0-9]+[a-z]?\b/gi          "the item-63 capture law"
//   todoBare  : /\btodos?\s+[0-9]+\b/gi            "todo 42's phases 2-3"
//   lanePlan  : matches of /\blanes?\b/gi on lines outside the vector
//               sense — the line must not match VECTOR_LEXICON and the
//               file must not match VECTOR_FILES (std/simd.rho, the
//               compiler's vector/checker/wasm sources, the vector
//               tests, tests/syntax/v128, spec/reference/types.md, the
//               site's spec port: there every lane word is the vector
//               sense) — the planning-sense upper bound ("this lane
//               landed", "the packages55 lane's tool"); a few
//               vector-sense lines phrased loosely survive the filter
//               and the hand triage settles them file by file.
//   laneRaw   : /\blanes?\b/gi — context only: every lane word,
//               vector sense included.
//   laneHyph  : /\blane-[a-z0-9]+\b/gi — the census test's `lane-`
//               vocabulary preview.
//   phaseWave : /\b(?:phases?|waves?)\s+[0-9]+\b/gi — "phase 1", "wave
//               4"; includes algorithm-internal and signal-phase
//               senses, triaged by hand.
//   waveNoun  : matches of lowercase /\bwaves?\b/g on lines NOT matching
//               WAVE_LEXICON — the work-batch noun ("the handle wave"),
//               not the audio file format (WAVE, uppercase, never
//               matches).
//   notes     : /\b(?:TODO|FIXME|XXX|HACK)\b/g — notes to self
//               (case-sensitive, the conventional spellings).
//   narrSub   : /\b(?:previously|used to|no longer|the old shape|historically)\b/gi
//               — the narration markers sweep 1 deletes ("used to be"
//               is one match of "used to").
//
// The six reportable categories are itemSpace, itemDash, todoBare,
// lanePlan, phaseWave, waveNoun, notes and narrSub; laneRaw and laneHyph
// ride along as context figures.
//
// Usage: node lab/sweep1-census.mjs [--top N] [--cat NAME] [--counts]
//   --top N     show only the first N files (worst-first)
//   --cat NAME  show match lines for NAME only (itemSpace|itemDash|
//               todoBare|lanePlan|phaseWave|waveNoun|notes|narrSub)
//   --counts    print the ranking and tallies, no match lines

import { readdirSync, statSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const TEXT_EXT = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json", ".md",
  ".rho", ".toml", ".html", ".css", ".h", ".c", ".cc", ".cpp", ".txt",
  ".scm", ".skeleton", ".yml", ".yaml", ".gyp",
]);
const SKIP_DIR = new Set(["node_modules", "dist", ".rho-cache", "backup"]);

const PATTERNS = {
  itemSpace: /\bitems?\s+[0-9]+[a-z]?\b/gi,
  itemDash: /\bitem-[0-9]+[a-z]?\b/gi,
  todoBare: /\btodos?\s+[0-9]+\b/gi,
  laneRaw: /\blanes?\b/gi,
  laneHyph: /\blane-[a-z0-9]+\b/gi,
  phaseWave: /\b(?:phases?|waves?)\s+[0-9]+\b/gi,
  waveNoun: /\bwaves?\b/g, // lowercase only: the format spelling WAVE is not a work record
  notes: /\b(?:TODO|FIXME|XXX|HACK)\b/g,
  narrSub: /\b(?:previously|used to|no longer|the old shape|historically)\b/gi,
};

// A line matching this carries the SIMD/vector lane sense, not the
// planning sense — spelled out so the lanePlan figure is reproducible.
const VECTOR_LEXICON =
  /i8x16|i16x8|i32x4|i64x2|f32x4|f64x2|v128|simd|swar|per[- ]lane|lane[- ]?wise|lane[- ]?blind|lane (indexing|index|indexes|indices|range|mask|masks|wholesale|broadcast|splat|min|max|floor|ceil|ceiling|truncat\w*|nearest|negat\w*|abs|average|count|lookup|blend|dot|widening|saturat\w*|clamp|wrap\w*|accumulat\w*|window|pair|pairs|picks|give|gives|carry|carries|drive|drives|halve)|\blanes?['’s]* [0-9]|\blanes? (i8|i16|i32|i64|f32|f64|byte|two|three|four|eight|sixteen|both|each|every|its|their|the result|result|source|argument|receiver|first|second|third|low|high|wide|signed|unsigned|saturating|wrapping|ieee|index|indexes|indices|logical|less|left|leftmost|greater|conversion|conversions|arithmetic|equality|inequality|read|reads|block|blocks|instruction|instructions|op|ops|operation|operations|family|families|shift|shifts|extract|extracts|value|values|word|words|count|counts|layout|width|widths|across|per|twin|twins|differential|give|halve|carry|picks|keep|keeps|copies|copy|split|splits|reaches|must|feeds|feed|accumulates|pack|packs|load|loads|store|stores|are|is|or|and|at|of|to|into|in|from|with|as)\b/i;

// In these files every lane word describes SIMD vectors (the vector
// unit's own sources, tests and reference chapter) — none of their lane
// words are planning sense, so they are excluded from lanePlan wholesale.
const VECTOR_FILES =
  /std[/\\]simd\.rho|std[/\\]tests[/\\]|packages[/\\]compiler[/\\]src[/\\](vec\.ts|checker[/\\]|wasm[/\\]|lower[/\\]|ir\.ts)|packages[/\\]compiler[/\\]test[/\\](vec|simd|instruction-coverage)|tests[/\\]syntax[/\\]v128|spec[/\\]reference[/\\]types\.md|packages[/\\]site[/\\]src[/\\]spec[/\\/]/;

// A line matching this talks about the WAVE audio file or a sound wave,
// not a wave of work.
const WAVE_LEXICON =
  /\.wav|wavfile|wavefile|wave file|waveform|microwav|wavelength|sine|oscillat|audio|sound|riff|y4m|acoust|speech|signal/i;

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    let s;
    try {
      s = statSync(p);
    } catch {
      continue;
    }
    if (s.isDirectory()) {
      if (SKIP_DIR.has(entry)) continue;
      yield* walk(p);
    } else {
      const dot = entry.lastIndexOf(".");
      if (dot !== -1 && TEXT_EXT.has(entry.slice(dot))) yield p;
    }
  }
}

function scopeFiles() {
  const files = [];
  for (const r of ["spec", "docs", join("lab", "notes"), "tools", "std", "tests", "examples"]) {
    files.push(...walk(join(ROOT, r)));
  }
  for (const pkg of readdirSync(join(ROOT, "packages"))) {
    for (const sub of ["src", "test"]) {
      const dir = join(ROOT, "packages", pkg, sub);
      try {
        if (statSync(dir).isDirectory()) files.push(...walk(dir));
      } catch {
        /* package without src/ or test/ */
      }
    }
  }
  return files;
}

const args = process.argv.slice(2);
function flag(name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}
const topN = flag("--top") ? Number(flag("--top")) : Infinity;
const catFilter = flag("--cat");
const countsOnly = args.includes("--counts");

const REPORT = ["itemSpace", "itemDash", "todoBare", "lanePlan", "phaseWave", "waveNoun", "notes", "narrSub"];
const files = scopeFiles();
const skipped = [];
const perFile = [];

for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    skipped.push(file);
    continue;
  }
  const lines = text.split("\n");
  const cats = {};
  const vectorFile = VECTOR_FILES.test(relative(ROOT, file));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length === 0) continue;
    const vectorLine = vectorFile || VECTOR_LEXICON.test(line);
    const waveLine = WAVE_LEXICON.test(line);
    for (const [cat, re] of Object.entries(PATTERNS)) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        if (cat === "laneRaw") {
          add(i + 1, "laneRaw", m[0]); // the context figure
          if (!vectorLine) add(i + 1, "lanePlan", m[0]);
          continue;
        }
        if (cat === "waveNoun") {
          if (!waveLine) add(i + 1, "waveNoun", m[0]);
          continue;
        }
        add(i + 1, cat, m[0]);
      }
    }
  }
  function add(ln, cat, matched) {
    (cats[cat] ??= { matches: 0, hits: [] }).matches++;
    cats[cat].hits.push({ line: ln, matched });
  }
  if (Object.keys(cats).length === 0) continue;
  const report = Object.fromEntries(REPORT.map((c) => [c, cats[c]?.matches ?? 0]));
  perFile.push({
    file,
    lines,
    cats,
    report,
    total: REPORT.reduce((a, c) => a + report[c], 0),
  });
}

perFile.sort((a, b) => b.total - a.total || a.file.localeCompare(b.file));

// ---- output ----
const tally = Object.fromEntries(REPORT.map((c) => [c, 0]));
const context = { laneRaw: 0, laneHyph: 0 };
for (const f of perFile) {
  for (const c of REPORT) tally[c] += f.report[c];
  context.laneRaw += f.cats.laneRaw?.matches ?? 0;
  context.laneHyph += f.cats.laneHyph?.matches ?? 0;
}
const totalMatches = REPORT.reduce((a, c) => a + tally[c], 0);

console.log("== sweep1 census — todo item 124 sweep 1's firing solution ==");
console.log(
  "scope: spec/ docs/ lab/notes/ tools/ std/ tests/ examples/ packages/*/src packages/*/test" +
    " — node_modules, dist, .rho-cache, backup skipped; text extensions only" +
    (skipped.length ? `; ${skipped.length} non-text file(s) skipped: ${skipped.join(", ")}` : ""),
);
console.log(`files in scope: ${files.length}; files with hits: ${perFile.length}; reportable matches: ${totalMatches}`);
console.log("tally (matches): " + REPORT.map((c) => `${c}=${tally[c]}`).join("  "));
console.log(`context: laneRaw=${context.laneRaw} (vector sense included)  laneHyph=${context.laneHyph} (the census test's lane- vocabulary)`);
console.log("");

let shown = 0;
for (const f of perFile) {
  if (shown >= topN) break;
  shown++;
  const head = REPORT.map((c) => (f.report[c] ? `${c}:${f.report[c]}` : null)).filter(Boolean).join(" ");
  console.log(`${relative(ROOT, f.file)}  total=${f.total}  [${head}]`);
  if (countsOnly) continue;
  const byLine = new Map();
  for (const c of REPORT) {
    if (catFilter && c !== catFilter) continue;
    for (const h of f.cats[c]?.hits ?? []) {
      byLine.set(h.line, (byLine.get(h.line) ?? []).concat(c));
    }
  }
  for (const [ln, cs] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
    const text = (f.lines[ln - 1] ?? "").trim();
    const clip = text.length > 240 ? `${text.slice(0, 237)}...` : text;
    console.log(`   L${ln} [${[...new Set(cs)].join(",")}] ${clip}`);
  }
}
if (skipped.length && !countsOnly) {
  console.log(`\nskipped as non-text (${skipped.length}):`);
  for (const s of skipped) console.log(`   ${relative(ROOT, s)}`);
}
