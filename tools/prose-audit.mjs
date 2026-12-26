/**
 * The prose audit: the user-documentation register's mechanical checks,
 * over every file a user reads (spec/style.md's "Writing for rho's
 * readers" defines the register; this file enforces it).
 *
 * Scope — the user documentation surface, and nothing else:
 * - the repository README;
 * - the user docs under `docs/` that are hand-written prose
 *   (libraries, hosts, ecosystem, capabilities; the generated status and
 *   error indexes stay out — they are generated reference);
 * - every public package's README (`tools/public-packages.mjs`'s list,
 *   the `@rho-libs/*` source libraries included);
 * - the site's copy layers (the `src/assets/*-copy.ts` files and the
 *   guide's block model), whose string literals are the shipped English
 *   and Chinese text — the TS comments around them are internal notes
 *   and stay out of scope;
 * - the site fragments of the docs hub and the prose pages (their text
 *   nodes are the shipped English defaults);
 * - the CLI's help text (`packages/cli/src/help.ts` — every string
 *   literal is shipped text) and the scaffolds' emitted text (the two
 *   `scaffold*Files` functions in `packages/cli/src/manifest.ts`).
 *
 * Explicitly out of scope — the internal registers: `spec/` (including
 * `spec/internals/`), `lab/` (including `lab/notes/`), `todo.md`,
 * `CHANGELOG.md`, the design and release documents. Internal design
 * records are never rewritten to satisfy this audit. Source-file comments
 * are out of THIS scope and under their own (`auditSourceComments`,
 * below): spec/style.md gives comments a register of their own.
 *
 * The scope above is the contract. `PENDING_CURES` (below the checks)
 * names the contract's pages a parallel documentation pass still has to
 * cure or create; the wired check the test asserts green is the full
 * scope minus that one list, and emptying the list flips the audit to
 * the full scope. A bare `node tools/prose-audit.mjs` always reports
 * the full scope (both registers).
 *
 * Checks (all carries context allowlists — the ban targets the internal
 * sense, never the ordinary word):
 * - `stage`    — lane/phase/wave as development-stage names;
 * - `metaphor` — law/seat/door/cure/pinned/landed as the project's
 *                shorthand;
 * - `history`  — item numbers and work-item references;
 * - `hash`     — commit-like hex hashes in prose;
 * - `stale-main` — a runnable example's `main() -> i32` that falls
 *                through to a bare trailing `0` with no `return` in the
 *                fence: the scaffold shape the unit-main modernization
 *                retired. A status main is fine exactly where the fence
 *                is about the status; those fences carry named entries
 *                in STALE_MAIN_ALLOW below.
 *
 * The source-comment register (`auditSourceComments`): over
 * `packages/compiler/src`, `packages/std/src`, `packages/rho-libs`,
 * `packages/lsp/src` and `packages/cli/src`, the rules a comment lives by
 * (spec/style.md's two shapes: a comment states the invariant or the
 * non-obvious why beside the code; a `///` doc states the caller's
 * contract — neither is a diary). Every rule carries its context
 * allowlist, and the ban targets the chronicle sense, never the ordinary
 * technical word:
 * - `used-to`    — "X used to Y" past-change narration (the passive
 *                  "is used to size" and the tombstone state transition
 *                  "from used to tombstones" stay);
 * - `old-thing`  — "the old gate/lowering/walk/…" implementation history
 *                  (the data-structure "old buffer/value/length" stays);
 * - `historical` — "historical law/behavior/name/…" (state the law that
 *                  now holds, not its age);
 * - `version-since` — "SINCE 1.2" / "since 1.2.0" version narration
 *                  (a module's version is its package's, spec/versions.md);
 * - `measurement` — copied measurement provenance in a comment: a
 *                  `MEASURED (...)` header, "measured on/with/at/per ...",
 *                  a dated observation ("observed 2026-12-19"). Copied
 *                  measurements are data: they live in the lab results
 *                  files and the calibration record, not beside the code;
 * - `doc-test-narration` — `///` blocks only: a doc page that names the
 *                  tests ("the suite pins…", "the driver pins…", "the
 *                  test drivers end at zero live objects"). `rho doc`
 *                  renders the run onto the site's API pages, so the page
 *                  states the guarantee itself; the pinned-by header shape
 *                  on a plain `//` comment stays legal
 *                  (spec/style.md's `// LAW (pinned by std/tests/…)`).
 *
 * Two named exemptions, each the ordinary technical sense the rules must
 * not touch: `packages/compiler/src/calibration.ts` is the calibration
 * record — its date-and-machine provenance is the maintained contract
 * AGENTS.md names (re-measured when the machine moves) — so it skips the
 * measurement rule; `packages/std/src/time.rho` and
 * `packages/std/src/clock.rho` skip the dated-observation shape only,
 * because their ISO stamps are the modules' example outputs.
 *
 * `node tools/prose-audit.mjs` prints the report and exits 1 on any
 * finding; `auditUserProse()` and `auditSourceComments()` answer the
 * finding lists for the test.
 */

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLIC } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The hand-written user docs under docs/ (the generated indexes stay out).
 *  The glossary is not here: the site's glossary page is the one canonical
 *  glossary, and it rides the site scope below (glossary-copy.ts plus the
 *  glossary fragment). */
const DOCS_FILES = [
  "docs/libraries.md",
  "docs/hosts.md",
  "docs/ecosystem.md",
  "docs/capabilities.md",
];

/**
 * The site copy layers whose strings are shipped user prose: the full
 * `src/assets/*-copy.ts` set the header names, plus the example-title
 * lookup's two files (the gallery and the playground dropdown read them;
 * the data file is generated from examples/catalog.ts — cure a title at
 * the catalog, never by hand here). Each layer is the contract's
 * destination the moment the file exists; a missing file is a finding,
 * never a silent skip.
 */
const SITE_LAYERS = [
  "packages/site/src/assets/landing-copy.ts",
  "packages/site/src/assets/docs-copy.ts",
  "packages/site/src/assets/guide-copy.ts",
  "packages/site/src/assets/guide-blocks.ts",
  "packages/site/src/assets/cookbook-copy.ts",
  "packages/site/src/assets/faq-copy.ts",
  "packages/site/src/assets/migration-copy.ts",
  "packages/site/src/assets/interop-copy.ts",
  "packages/site/src/assets/glossary-copy.ts",
  "packages/site/src/assets/start-copy.ts",
  "packages/site/src/assets/errors-copy.ts",
  "packages/site/src/assets/modules-copy.ts",
  "packages/site/src/assets/publishing-copy.ts",
  "packages/site/src/assets/cli-copy.ts",
  "packages/site/src/assets/perf-copy.ts",
  "packages/site/src/assets/abi-copy.ts",
  "packages/site/src/assets/api-copy.ts",
  "packages/site/src/assets/bench-copy.ts",
  "packages/site/src/assets/changelog-copy.ts",
  "packages/site/src/assets/cheatsheet-copy.ts",
  "packages/site/src/assets/examples-copy.ts",
  "packages/site/src/assets/libs-copy.ts",
  "packages/site/src/assets/pg-copy.ts",
  "packages/site/src/assets/spec-copy.ts",
  "packages/site/src/assets/std-copy.ts",
  "packages/site/src/assets/std-unit-copy.ts",
  "packages/site/src/assets/style-copy.ts",
  "packages/site/src/assets/example-titles.ts",
  "packages/site/src/assets/example-titles-data.ts",
];

/** The site fragments whose text nodes are shipped English prose. */
const SITE_FRAGMENTS = [
  "packages/site/src/docs/index.html",
  "packages/site/src/start/index.html",
  "packages/site/src/errors/index.html",
  "packages/site/src/modules/index.html",
  "packages/site/src/publishing/index.html",
  "packages/site/src/cli/index.html",
  "packages/site/src/glossary/index.html",
  "packages/site/src/perf/index.html",
];

/** The CLI's shipped help text and the scaffolds' emitted text. */
const CLI_HELP = "packages/cli/src/help.ts";
const CLI_SCAFFOLD = "packages/cli/src/manifest.ts";

/**
 * Context allowlists: a match is a finding only when no allowlist rule
 * of its word fires on the line. The rules name the domain senses the
 * register keeps — the mathematical law, the audio phase, the sound
 * wave, the SIMD lane, the pinned dependency, the landing page, and the
 * ABI artifact's own key names (the abi.json `link.doors` array and the
 * `link doors:` label `rho abi` prints beside it — a wire-format name a
 * user reads verbatim, quoted the way any artifact key is).
 */
const CONTEXT_ALLOW = {
  law: [/law of (nature|physics|motion|gravity)/i, /mathematical/i, /scientific/i, /physical law/i, /kirchhoff|ohm/i],
  seat: [],
  door: [/doorway/i, /\blink doors?\b/i, /\babi\.json\b/i, /\brho_abi\b/i],
  cure: [/chiropract|curfew/i],
  pinned: [/pinned (dependency|version|memory|package)/i, /pin(ned)? the (dependency|version)/i, /pinned memory/i],
  landed: [/landing page/i],
  // The SIMD/data-parallel sense: lanes over a v128, or over the bytes,
  // channels or pixels of a buffer ("one byte four lanes").
  lane: [/simd|v128|road/i, /\b(bytes?|channels?|pixels?|vector|parallel)\b/i],
  // The signal's phase, and the compiler-pipeline sense a diagnostic
  // registry states ("the phase and family" of a diagnostic code).
  phase: [
    /audio|dsp|signal|waveform|moon|oscillator|phase (of|offset|shift|angle)/i,
    /\b(family|families|diagnostics?|registry|pipeline)\b/i,
  ],
  wave: [/\bwav\b/i, /waveform/i, /audio/i, /sound/i, /water/i, /shock wave/i, /\bWAVE\b/],
};

/** The banned internal senses: word -> the rule name it reports under.
 *  The plural forms report under the same rule as their singular — the
 *  internal sense does not care about a final s. */
const BANNED_WORDS = {
  law: "metaphor",
  laws: "metaphor",
  seat: "metaphor",
  seats: "metaphor",
  door: "metaphor",
  doors: "metaphor",
  cure: "metaphor",
  cures: "metaphor",
  pinned: "metaphor",
  landed: "metaphor",
  lane: "stage",
  lanes: "stage",
  phase: "stage",
  phases: "stage",
  wave: "stage",
  waves: "stage",
};

/** Word-boundary matcher per banned word. */
const BANNED_RE = Object.fromEntries(
  Object.keys(BANNED_WORDS).map((word) => [word, new RegExp(`\\b${word}\\b`, "i")]),
);

/** Item-number references in prose. The `\s` spans the line break an
 * 80-column wrap puts between "item" and its number, so the whole-text
 * scan catches a wrapped reference a per-line check would miss. */
const ITEM_SCAN_RE = /\b(?:item|task|issue|work item)\s*#?\s*\d{2,4}\b/gi;
/** A markdown heading that is a bare work-item number (`### 146`). */
const ITEM_HEADING_RE = /^#{1,6}\s*\d{2,4}\s*$/;
/** Commit-like hex hash: 7..40 hex digits carrying both a letter [a-f]
 * and a digit — so plain decimal numbers (2.67499999999999982) and
 * hex-letter English words (feedbac) stay out. */
const HASH_RE = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\b/i;

/**
 * Fences whose stale main shape is deliberate: each names the file, the
 * fence's distinguishing line, and why the status main is the point.
 * The fence is located by a unique line it carries, not by index, so an
 * edit above it cannot silently re-point the exemption.
 */
const STALE_MAIN_ALLOW = [
  {
    file: "README.md",
    line: 'match sumLots("{\\"lots\\": [2, 7, 4]}")',
    why: "the JSON example's main is about the exit status — the prose states the value main answers",
  },
];

/**
 * The contract's pages a parallel documentation pass still has to cure.
 * The wired check the test asserts green is the full scope minus this
 * list:
 *
 *     auditUserProse({ skipFiles: PENDING_CURES })
 *
 * Emptying this one array flips the audit to the full scope. A page
 * leaves the list in the same change that cures it — the test fails on
 * a pending entry the full run no longer flags, so the list cannot
 * quietly outlive the findings it names. Every site page, the docs
 * files, the CLI's help text, the scaffolds and every public package's
 * README ride the full scope conforming now: the kernels and csv
 * READMEs — the last two registered entries — were cured by their own
 * passes, and the list below is empty by the same mechanism that will
 * re-extend it if a future page lands un-cured.
 */
export const PENDING_CURES = [];

/** Every path the audit's contract names, in walk order. */
export function fullScopePaths() {
  return [
    "README.md",
    ...DOCS_FILES,
    ...PUBLIC.map((pkg) => `packages/${pkg}/README.md`),
    ...SITE_LAYERS,
    ...SITE_FRAGMENTS,
    CLI_HELP,
    CLI_SCAFFOLD,
  ];
}

/* ------------------------------------------------------------------ */
/* The source-comment register                                         */
/* ------------------------------------------------------------------ */

/**
 * The source trees the comment register covers: the compiler, the std
 * sources, the rho-libs sources, the LSP and the CLI — the trees a
 * reader of the code lives in and the trees whose `///` runs `rho doc`
 * renders onto the site's API pages.
 */
const SOURCE_TREES = [
  "packages/compiler/src",
  "packages/std/src",
  "packages/rho-libs",
  "packages/lsp/src",
  "packages/cli/src",
];

/** The measurement rule's one named exemption: the calibration record.
 * Its date-and-machine provenance is the maintained contract (re-measure
 * when the machine moves, per the repo conventions), not copied history. */
const SOURCE_MEASUREMENT_EXEMPT = new Set([
  "packages/compiler/src/calibration.ts",
]);

/** The doc-test-narration rule's one named exemption: std/test.rho's
 * "the suite" is the module's own API noun (the `Suite` it exports), not
 * the test suite of the unit. */
const SOURCE_DOC_TEST_EXEMPT = new Set(["packages/std/src/test.rho"]);

/**
 * The chronicle markers, one rule each. `allow` lines keep the ordinary
 * technical sense; `docOnly` marks a rule that fires on `///` blocks only
 * (the publishable pages), never on a plain comment.
 */
const COMMENT_RULES = [
  {
    rule: "used-to",
    re: /\b[Uu]sed to\b/,
    allow: [
      // The passive ("a slot is used to hold the flag") and the tombstone
      // state transition ("move one count from used to tombstones") are
      // ordinary technical senses, not past narration.
      /\b(?:is|are|was|were|be|been|being|get|gets|[Ii]s|[Aa]re)\s+used to\b/i,
      /\bfrom used to\b/,
    ],
  },
  {
    rule: "old-thing",
    re: /\b[Tt]he old (?:gate|lowering|approach|implementation|design|plan|behavior|behaviour|walk|form|window|permanent|version|code)\b/,
  },
  {
    rule: "historical",
    re: /\b[Hh]istorical (?:laws?|behavior|behaviour|name|walk|form|sketch|window)\b/,
  },
  {
    rule: "version-since",
    re: /\bSINCE \d|\bsince \d+\.\d+\b/,
  },
  {
    rule: "measurement",
    re: /\bMEASURED\b|\b[Mm]easured (?:on|with|at)\b|\b(?:[Mm]easured|observed|recorded) (?:at|on)?\s*20\d\d-\d\d-\d\d\b/,
  },
  {
    rule: "doc-test-narration",
    docOnly: true,
    // Scanned over the whole block, not per line: the narration's subject
    // and verb sit on different lines of an 80-column wrap ("...the
    // test suite pins..."). The article is optional so a wrapped
    // continuation line still matches.
    wholeBlock: true,
    re: /\b(?:test drivers?|drivers?|tests?|suite|test suite|JS oracle)[ \t\n]+(?:(?:pins?|pin)\b|keep pinning|exercise|exercised|feed|fed|ask|asserts?|re-?parses?|ends?|end\b|do\b|checks?|compares?|proves?|bounds?)|its probes pin\b/,
  },
];

function* walkSources(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      yield* walkSources(p);
    } else if (/\.(ts|mjs|rho)$/.test(entry.name) && !/\.(test|d)\.(ts|mjs|rho)$/.test(entry.name)) {
      yield p;
    }
  }
}

/**
 * Every comment block of a source file, as { line, kind, lines } where
 * `kind` is "///" for a doc run and "//" for a plain run (a TS `/*...* /`
 * block counts under "//": the register cares about the doc/plain class,
 * not the delimiter). A block ends at a non-comment line, a blank line,
 * or a switch between the classes.
 */
function commentBlocksOf(source) {
  const blocks = [];
  const raw = source.split("\n");
  let i = 0;
  while (i < raw.length) {
    const line = raw[i];
    const trimmed = line.trimStart();
    const inBlockOpen = trimmed.startsWith("/*");
    const isDoc = trimmed.startsWith("///");
    const isPlain = trimmed.startsWith("//") || (inBlockOpen && !isDoc);
    if (inBlockOpen) {
      // A TS block comment: one block through its closing delimiter.
      const kind = isDoc ? "///" : "//";
      const start = i;
      const lines = [];
      while (i < raw.length) {
        const t = raw[i].trimStart();
        lines.push(raw[i]);
        i++;
        if (t.includes("*/")) break;
      }
      blocks.push({ line: start + 1, kind, lines });
      continue;
    }
    if (!isDoc && !isPlain) {
      i++;
      continue;
    }
    const kind = isDoc ? "///" : "//";
    const start = i;
    const lines = [];
    while (i < raw.length) {
      const t = raw[i].trimStart();
      const d = t.startsWith("///");
      const c = t.startsWith("//");
      if ((kind === "///" ? d : c) && t !== "") {
        lines.push(raw[i]);
        i++;
        continue;
      }
      break;
    }
    blocks.push({ line: start + 1, kind, lines });
  }
  return blocks;
}

/**
 * The source-comment register's findings over the five source trees. A
 * blank line ends a block, so a `///` doc run with its example blank
 * lines still scans whole (the example's indented comment lines belong to
 * the run only when they are `///` lines themselves).
 */
export function auditSourceComments() {
  const findings = [];
  const report = (finding) => findings.push(finding);
  for (const dir of SOURCE_TREES) {
    for (const file of walkSources(join(ROOT, dir))) {
      const rel = file.slice(ROOT.length).replace(/^[/\\]/, "");
      const source = readFileSync(file, "utf8");
      for (const block of commentBlocksOf(source)) {
        for (const { rule, re, allow = [], docOnly, wholeBlock } of COMMENT_RULES) {
          if (docOnly && block.kind !== "///") continue;
          if (rule === "measurement" && SOURCE_MEASUREMENT_EXEMPT.has(rel)) continue;
          if (rule === "doc-test-narration" && SOURCE_DOC_TEST_EXEMPT.has(rel)) continue;
          if (wholeBlock) {
            // The whole-block scan: a match may span a wrapped line, so
            // the reported line is the match's first line.
            const joined = block.lines.join("\n");
            for (const match of joined.matchAll(new RegExp(re.source, "g" + (re.flags.includes("i") ? "i" : "")))) {
              const at = joined.slice(0, match.index).split("\n").length - 1;
              report({
                file: rel,
                line: block.line + at,
                rule,
                word: rule,
                text: match[0].replace(/\s+/g, " ").slice(0, 160),
              });
            }
            continue;
          }
          for (const [i, line] of block.lines.entries()) {
            if (!re.test(line)) continue;
            if (allow.some((a) => a.test(line))) continue;
            report({
              file: rel,
              line: block.line + i,
              rule,
              word: rule,
              text: line.trim().slice(0, 160),
            });
          }
        }
      }
    }
  }
  return findings;
}

/* ------------------------------------------------------------------ */
/* Text extraction                                                     */
/* ------------------------------------------------------------------ */

/** One fenced block: { lang, code }, plus the prose line it starts on. */
function fencedBlocksOf(markdown) {
  const blocks = [];
  const lines = markdown.split("\n");
  let inFence = false;
  let lang = "";
  let start = 0;
  let code = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = /^```(.*)$/.exec(lines[i]);
    if (fence !== null) {
      if (!inFence) {
        inFence = true;
        lang = fence[1].trim();
        start = i + 1;
        code = [];
      } else {
        inFence = false;
        blocks.push({ lang, code: code.join("\n"), line: start });
      }
      continue;
    }
    if (inFence) code.push(lines[i]);
  }
  return blocks;
}

/** The markdown with fences and inline code spans blanked, line count kept. */
function proseOnlyOf(markdown) {
  return markdown
    .replace(/```[^\n]*\n[\s\S]*?\n```/g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/`[^`\n]*`/g, (span) => span.replace(/[^\n]/g, " "));
}

/**
 * Every string literal of a TypeScript source, as { line, text, key }.
 * A small scanner: double and single quotes, template literals with
 * one nesting level (the site's copy layers interpolate placeholders,
 * never nested templates), escape sequences honored, comments skipped.
 * `key` marks an object key — the string is followed by `:` — which the
 * copy-layer audit skips (an i18n key name is an identifier, not prose).
 */
function stringLiteralsOf(source) {
  const literals = [];
  let line = 1;
  let i = 0;
  const n = source.length;
  const pushAt = (text, at, key) => literals.push({ line: at, text, key });
  while (i < n) {
    const c = source[i];
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    // Comments (line and block) are internal notes — skipped.
    if (c === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const at = line;
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line++;
        i++;
      }
      i += 2;
      pushAt(" ", at); // keep the line bookkeeping honest for callers
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      const at = line;
      let text = "";
      i++;
      while (i < n && source[i] !== quote) {
        if (source[i] === "\\") {
          text += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (source[i] === "\n") break; // unterminated: stop, do not loop
        text += source[i];
        i++;
      }
      i++;
      // An object key: the next non-space character is the colon of a
      // record entry. Keys are identifiers — not prose.
      let j = i;
      while (j < n && (source[j] === " " || source[j] === "\n")) {
        if (source[j] === "\n") j++;
        else break;
      }
      pushAt(text, at, source[j] === ":");
      continue;
    }
    if (c === "`") {
      const at = line;
      let text = "";
      i++;
      let depth = 0;
      while (i < n) {
        if (source[i] === "\\") {
          text += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          depth++;
          text += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (depth > 0 && source[i] === "}") {
          depth--;
          text += source[i];
          i++;
          continue;
        }
        if (depth === 0 && source[i] === "`") break;
        if (source[i] === "\n") line++;
        text += source[i];
        i++;
      }
      i++;
      let j = i;
      while (j < n && (source[j] === " " || source[j] === "\n")) {
        if (source[j] === "\n") j++;
        else break;
      }
      pushAt(text, at, source[j] === ":");
      continue;
    }
    i++;
  }
  return literals;
}

/**
 * The scaffold functions' source in manifest.ts, from `export function
 * scaffoldFiles` / `scaffoldLibFiles` to the next `export function` at
 * column 0 — the region whose string literals are the emitted text.
 */
function scaffoldRegionOf(source, name) {
  const start = source.indexOf(`export function ${name}`);
  if (start === -1) return "";
  const next = source.indexOf("\nexport function", start + 1);
  return source.slice(start, next === -1 ? source.length : next);
}

/** The HTML fragment's text nodes: tags stripped, entities kept as text. */
function htmlTextOf(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, "");
}

/* ------------------------------------------------------------------ */
/* The checks                                                          */
/* ------------------------------------------------------------------ */

/** The audit's one finding shape. */
// { file, line, rule, word, text }

function* bannedWordFindings(lineNo, text) {
  for (const [word, re] of Object.entries(BANNED_RE)) {
    if (!re.test(text)) continue;
    // The allowlists are keyed by the singular; the plural forms ("lanes",
    // "doors", "waves") qualify under their singular's patterns.
    const allows = CONTEXT_ALLOW[word] ?? CONTEXT_ALLOW[word.replace(/s$/, "")] ?? [];
    if (allows.some((allow) => allow.test(text))) continue;
    yield {
      rule: BANNED_WORDS[word],
      word,
      relLine: lineNo,
      text: text.trim().slice(0, 160),
    };
  }
}

/** The line checks over one text: banned words, item references, hashes. */
function* proseFindings(text) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    yield* bannedWordFindings(i + 1, line);
    if (ITEM_HEADING_RE.test(line)) {
      yield { rule: "history", word: "heading", relLine: i + 1, text: line.trim().slice(0, 160) };
    }
    if (HASH_RE.test(line)) {
      yield { rule: "hash", word: "hash", relLine: i + 1, text: line.trim().slice(0, 160) };
    }
  }
  // The item reference scans the whole text so a reference the 80-column
  // wrap splits ("item\n132's") is still caught; the reported line is
  // the match's first line.
  for (const match of text.matchAll(ITEM_SCAN_RE)) {
    const line = text.slice(0, match.index).split("\n").length;
    yield {
      rule: "history",
      word: "item",
      relLine: line,
      text: match[0].replace(/\s+/g, " ").slice(0, 160),
    };
  }
}

/** Report one finding under a file, resolving the relative line. */
function reportFinding(report, file, baseLine, finding) {
  report({
    file,
    line: baseLine + finding.relLine - 1,
    rule: finding.rule,
    word: finding.word,
    text: finding.text,
  });
}

/**
 * The stale-main check over one rho fence: `fn main() -> i32` whose body
 * falls through to a bare trailing `0` — the scaffold shape the
 * unit-main modernization retired. A main that returns a computed value
 * (`total * 10 + LABEL.len()`, `s.exitCode()`) or carries a `return` is
 * a real status main, not the stale shape.
 */
function staleMainFindings(file, block, report) {
  if (!/fn main\(\)\s*->\s*i32/.test(block.code)) return;
  if (/\breturn\b/.test(block.code)) return; // a checked return main: the test's verdict
  const tail = block.code.slice(block.code.lastIndexOf("fn main"));
  const bareZeroTail =
    /(?:^|\n)[ \t]*0;?[ \t]*\n?[ \t]*\}\s*$/.test(tail) ||
    /\{[^{}]*;[ \t]*0[ \t]*\}\s*$/.test(tail);
  if (!bareZeroTail) return;
  const allow = STALE_MAIN_ALLOW.find(
    (entry) => entry.file === file && block.code.includes(entry.line),
  );
  if (allow !== undefined) return;
  report({
    file,
    line: block.line,
    rule: "stale-main",
    word: "main -> i32",
    text: block.code.split("\n").find((l) => l.includes("fn main"))?.trim().slice(0, 120) ?? "",
  });
}

/* ------------------------------------------------------------------ */
/* The walk                                                            */
/* ------------------------------------------------------------------ */

/**
 * Run every check over every in-scope file. `skipFiles` names contract
 * paths to leave out of one run (the wired check skips PENDING_CURES).
 * Missing files are skipped with a named marker finding (rule "missing")
 * so a deleted page cannot silently leave the scope — the test treats
 * that rule as a failure.
 */
export function auditUserProse({ skipFiles = [] } = {}) {
  const skip = new Set(skipFiles);
  const findings = [];
  const report = (finding) => findings.push(finding);

  const auditMarkdown = (path) => {
    if (skip.has(path)) return;
    const abs = join(ROOT, path);
    if (!existsSync(abs)) {
      report({ file: path, line: 0, rule: "missing", word: "file", text: "in scope but absent" });
      return;
    }
    const markdown = readFileSync(abs, "utf8");
    for (const block of fencedBlocksOf(markdown)) {
      if (block.lang === "rho") staleMainFindings(path, block, report);
    }
    for (const finding of proseFindings(proseOnlyOf(markdown))) {
      reportFinding(report, path, 1, finding);
    }
  };

  const auditCopyLayer = (path) => {
    if (skip.has(path)) return;
    const abs = join(ROOT, path);
    if (!existsSync(abs)) {
      report({ file: path, line: 0, rule: "missing", word: "file", text: "in scope but absent" });
      return;
    }
    const source = readFileSync(abs, "utf8");
    for (const { line, text, key } of stringLiteralsOf(source)) {
      if (key) continue;
      for (const finding of proseFindings(text)) {
        reportFinding(report, path, line, finding);
      }
      // A literal that carries a whole program (several lines) gets the
      // stale-main check; a one-line fragment cannot decide it.
      if (text.includes("fn main") && text.split("\n").length >= 4) {
        staleMainFindings(path, { code: text, line }, report);
      }
    }
  };

  const auditFragment = (path) => {
    if (skip.has(path)) return;
    const abs = join(ROOT, path);
    if (!existsSync(abs)) {
      report({ file: path, line: 0, rule: "missing", word: "file", text: "in scope but absent" });
      return;
    }
    const html = readFileSync(abs, "utf8");
    for (const finding of proseFindings(htmlTextOf(html))) {
      reportFinding(report, path, 1, finding);
    }
  };

  auditMarkdown("README.md");
  for (const path of DOCS_FILES) auditMarkdown(path);

  for (const pkg of PUBLIC) {
    const path = `packages/${pkg}/README.md`;
    if (skip.has(path)) continue;
    const abs = join(ROOT, path);
    if (!existsSync(abs)) {
      report({ file: path, line: 0, rule: "missing", word: "file", text: "public package without a README" });
      continue;
    }
    const markdown = readFileSync(abs, "utf8");
    for (const block of fencedBlocksOf(markdown)) {
      if (block.lang === "rho") staleMainFindings(path, block, report);
    }
    for (const finding of proseFindings(proseOnlyOf(markdown))) {
      reportFinding(report, path, 1, finding);
    }
  }

  for (const path of SITE_LAYERS) auditCopyLayer(path);
  for (const path of SITE_FRAGMENTS) auditFragment(path);

  {
    const abs = join(ROOT, CLI_HELP);
    if (!skip.has(CLI_HELP)) {
      if (!existsSync(abs)) {
        report({ file: CLI_HELP, line: 0, rule: "missing", word: "file", text: "in scope but absent" });
      } else {
        const source = readFileSync(abs, "utf8");
        for (const { line, text, key } of stringLiteralsOf(source)) {
          if (key) continue;
          for (const finding of proseFindings(text)) {
            reportFinding(report, CLI_HELP, line, finding);
          }
        }
      }
    }
  }

  if (!skip.has(CLI_SCAFFOLD)) {
    const abs = join(ROOT, CLI_SCAFFOLD);
    if (!existsSync(abs)) {
      report({ file: CLI_SCAFFOLD, line: 0, rule: "missing", word: "file", text: "in scope but absent" });
    } else {
      const source = readFileSync(abs, "utf8");
      for (const name of ["scaffoldFiles", "scaffoldLibFiles"]) {
        const region = scaffoldRegionOf(source, name);
        if (region === "") {
          report({
            file: CLI_SCAFFOLD,
            line: 0,
            rule: "missing",
            word: name,
            text: "the scaffold function disappeared — the audit's scope names it",
          });
          continue;
        }
        const baseLine = source.slice(0, source.indexOf(region)).split("\n").length;
        // The scaffold's literals are the lines of its emitted files, so
        // the line checks run per literal and the stale-main check runs
        // over the whole scaffold (one scaffold, one virtual text).
        for (const { line, text, key } of stringLiteralsOf(region)) {
          if (key) continue;
          for (const finding of proseFindings(text)) {
            reportFinding(report, CLI_SCAFFOLD, line + baseLine - 1, finding);
          }
        }
        const joined = stringLiteralsOf(region)
          .filter(({ key }) => !key)
          .map(({ text }) => text)
          .join("\n");
        if (joined.includes("fn main")) {
          staleMainFindings(CLI_SCAFFOLD, { code: joined, line: baseLine }, report);
        }
      }
    }
  }

  return findings;
}

/**
 * The single-line probes the negative controls use: the same checks the
 * walk applies, over one prose line or one rho fence, without a file.
 */
export function probeLine(text) {
  return [...proseFindings(text)].map(({ rule, word }) => ({ rule, word }));
}

export function probeRhoFence(code) {
  const found = [];
  staleMainFindings("(probe)", { code, line: 0 }, (finding) => found.push({ rule: finding.rule, word: finding.word }));
  return found;
}

/**
 * The comment-register probe: one synthetic source file's findings, no
 * tree. `doc` true reads the text as a `///` doc run, false as a plain
 * comment run.
 */
export function probeCommentBlock(text, doc) {
  const found = [];
  const block = { line: 1, kind: doc ? "///" : "//", lines: text.split("\n") };
  for (const { rule, re, allow = [], docOnly, wholeBlock } of COMMENT_RULES) {
    if (docOnly && block.kind !== "///") continue;
    if (wholeBlock) {
      const joined = block.lines.join("\n");
      for (const match of joined.matchAll(new RegExp(re.source, "g"))) {
        const at = joined.slice(0, match.index).split("\n").length - 1;
        found.push({ rule, line: at + 1 });
      }
      continue;
    }
    for (const [i, line] of block.lines.entries()) {
      if (!re.test(line)) continue;
      if (allow.some((a) => a.test(line))) continue;
      found.push({ rule, line: i + 1 });
    }
  }
  return found;
}

/** The report the CLI prints: one line per finding, grouped by rule. */
function printReport(findings) {
  const byRule = new Map();
  for (const finding of findings) {
    if (!byRule.has(finding.rule)) byRule.set(finding.rule, []);
    byRule.get(finding.rule).push(finding);
  }
  if (findings.length === 0) {
    console.log("prose audit: 0 findings — the user documentation and source-comment registers hold");
    return;
  }
  for (const [rule, list] of byRule) {
    console.log(`\n${rule}: ${list.length}`);
    for (const finding of list) {
      console.log(`  ${finding.file}:${finding.line} [${finding.word}] ${finding.text}`);
    }
  }
  console.log(`\ntotal: ${findings.length} findings`);
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const findings = [...auditUserProse(), ...auditSourceComments()];
  printReport(findings);
  process.exit(findings.length === 0 ? 0 : 1);
}
