/**
 * The cleanup pass's census pin: the banned vocabulary over the sweep's
 * scope, counted by the suite instead of by hand.
 *
 * The vocabulary is narrow and mechanical — `item <number>` citations of
 * the working list (any capitalization, and no spelling escapes the
 * scanner: the spaced, hyphenated and compound forms — `item 52`,
 * `item-52`, `item52b` — all read, and the working list's own name citing
 * a number, `todo 52` / `todo-52`, reads the same), work-lane branch
 * spellings (`lane-…`), and the notes-to-self shouters (`TODO`, `FIXME`,
 * `XXX`, `HACK`) — and none of it may appear in a source comment, a test
 * or a document. The lawful exceptions are pinned exactly:
 *  - `lane-` bans the work-lane spelling only. The SIMD lane's own
 *    compounds (`lane-blind`, `lane-mappable`, `lane-width`,
 *    `lane-immediate`, `lane-index`, `lane-wide`, `lane-literal`,
 *    `lane-type`, `lane-family`, `lane-combining`, `lane-op`, `lane-run`,
 *    `lane-wise`, `lane-typed`, `lane-face`, `lane-extract`,
 *    `lane-local`, `lane-multiple`, `lane-window`) and any `Xlane-` word
 *    the lookbehind already excludes (`plane-index`) name vectors, not
 *    work — a new lawful compound goes on this list in the same change
 *    that spells it.
 *  - The law's own words (`legacy`, `backward`, `deprecat`, `fallback`)
 *    name what the code refuses and stay out of the census; so do the
 *    narration words (`previously`, `used to`, `no longer`, `today`) —
 *    those are swept by reading, not by this file.
 *  - The working list (`todo.md`) and the changelog (`CHANGELOG.md`) are
 *    outside the scope by construction: the working list is the source of
 *    the `item <number>` vocabulary, and the changelog narrates releases.
 *  - This file is outside the scan: its header has to spell the patterns
 *    it enforces. The same reason spares `tools/prose-audit.test.mjs`
 *    (its self-test seeds violations, so its cases spell the patterns to
 *    prove the rules fire) and `spec/style.md` (the citation rule's own
 *    examples name the banned shapes it defines).
 *
 * Beside the vocabulary, the file holds the retired-spelling law: an
 * import names a module, so the retired std key spelling — the `../std/`
 * path prefix — reads zero wherever a key can live (`.rho` sources and
 * `.toml` manifests over the scope plus `demo/`). The `../std/` byte
 * sequence in a TypeScript or JavaScript harness is a filesystem path to
 * the std tree on disk (a test reading `std/simd.rho`, the CLI locating
 * its generated copy) or a site-relative href — not a module key — and is
 * outside this pin by construction.
 *
 * Scope: every `packages/<pkg>/src` and `packages/<pkg>/test`, the
 * packages' own `.rho` sources (`packages/std`, `packages/rho-libs`,
 * `packages/core`), `tools/`, `spec/`, `docs/`, `lab/notes/`, and the lab
 * tree's root-level harness and kernel sources (every `.mjs`/`.rho` file
 * directly under `lab/` — working code, so the same vocabulary law rides
 * it; the dated record classes stay governed by their own genres:
 * `lab/notes/` is the scope above exempting its decision records by name,
 * and `lab/results/` holds the dated measurement records the harnesses
 * write — evidence by genre, not sources the census polices) — text
 * files only, `node_modules`/`dist`/`.rho-cache` always skipped.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SELF = join(REPO, "tools", "census.test.mjs");

const TEXT_EXT = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js", ".jsx",
  ".rho", ".md", ".mdx", ".html", ".css", ".json", ".toml", ".yaml", ".yml",
  ".txt", ".wit", ".d.ts",
]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".rho-cache", "target", ".git"]);
const SKIP_FILES = new Set([
  SELF,
  // The prose audit's self-test seeds violations on purpose: its cases must
  // spell the patterns to prove the rules fire — the same reason SELF is
  // outside the scan.
  join(REPO, "tools", "prose-audit.test.mjs"),
  // The style guide's citation rule names the banned shapes' examples
  // ("item 137", "### 146") because it is the law defining them.
  join(REPO, "spec", "style.md"),
  // The internal decision records — records whose subject is the working
  // list itself, so they cite its vocabulary as evidence: the
  // release-readiness ledger (the owner's checklist, the todo.md
  // register's release-side twin: its rows are keyed by the items they
  // track and their evidence cells are dated run records — recipes and
  // re-run outputs naming the branch and the commands the run used).
  // Revoicing the vocabulary out of an evidence cell would falsify the
  // run it cites, so this keeps the exemption through the cut (the
  // owner-decision ledger's verdict, lab/notes/owner-decisions-2026-12-27.md
  // §2). The records that once rode this entry left it either with their
  // last cures (the did-you-mean survey, the typed-vectors note, the
  // comment dispositions, the test-gap audit — revoiced at their sites)
  // or with the records themselves retired (the acceptance ledger, the
  // examples audit, the dead-file sweep) — the exemption belongs to the
  // vocabulary a record still carries, never to its name. The working
  // list itself stays outside the scan by construction for the same
  // reason.
  join(REPO, "docs", "RELEASE-READINESS.md"),
  // The owner-decision ledger is the legacy sweep's decision record: its
  // marker census names the shouters it recommends banning, so the note
  // must spell the patterns to state its own finding — the same reason
  // the prose audit's self-test joins the list above.
  join(REPO, "lab", "notes", "owner-decisions-2026-12-27.md"),
]);

// The work-lane spellings the sweep already named lawful — every one a
// SIMD lane compound.
const LAWFUL_LANE_WORDS = new Set([
  "lane-blind",
  "lane-face",
  "lane-exact",
  "lane-exactly",
  "lane-face",
  "lane-mappable",
  "lane-width",
  "lane-window",
  "lane-sequence",
  "lane-immediate",
  "lane-index",
  "lane-wide",
  "lane-literal",
  "lane-type",
  "lane-family",
  "lane-combining",
  "lane-op",
  "lane-run",
  "lane-wise",
  "lane-mixed",
  "lane-typed",
  "lane-2",
  "lane-extract",
  "lane-local",
  "lane-multiple",
  "lane-window",
  // The kernels' lane-conversion A/B record (lab/results/kernels179-laneconv.json)
  // names the per-lane conversion it measures (f8/f16 lanes transcribed to
  // f32), the same lane sense as the unhyphenated "lane transcription" the
  // kernels' ops unit Performance notes carry — vectors, not work.
  "lane-conversion",
  // The frozen-arm pins name "the lane-returning member shapes" and "the
  // generic lane-returning frozen members": the compound says the member's
  // result type is the row's lane family (F64x2) — the same vectors-not-work
  // lane sense the list already carries.
  "lane-returning",
  // The boundstax A/B harness's convertNote names the SIMD lane math the
  // storage-conversion walk rides: the encode's four-lane transcription
  // (encodeF16Lanes) and the four per-lane 16-bit stores its narrowing
  // surface names — the same vectors-not-work lane sense, spelled in the
  // harness's own record block.
  "lane-encode",
  "lane-store",
  // The kernels' convert family spells the SIMD walk's per-lane kernels —
  // the extends, splits and shuffles that act on the lanes — as chains
  // interleaving in the engine's scheduler ("the two lane-kernel chains,
  // one per quad"): the kernel is the walk's own vector arithmetic, not
  // the work that built it — the same vectors-not-work lane sense the
  // file's "lane kernels'" spelling already carries.
  "lane-kernel",
]);

const PATTERNS = [
  // The spaced citation, the original form. The trailing boundary keeps
  // `item 42.` and `ITEM 128` reading while a longer word cannot borrow it.
  ["item citation", /\bitem\s+[0-9]+\b/gi],
  // The hyphenated citation (`item-159`) and the compound one (`item146b`,
  // digits followed by a letter): the same pointer with the separator
  // spelled differently or fused. The compound's trailing boundary keeps
  // ordinary identifiers (`item2`, `item2Name`) lawful — an identifier is
  // not a citation; a digits-then-letter suffix is the working list's own
  // slice spelling.
  ["item citation", /\bitem-[0-9]+\b/gi],
  ["item citation", /\bitem[0-9]+[a-z]\b/gi],
  // The working list's own name citing a number (`todo 139`, `todo-139`):
  // the same pointer, whatever word carries it.
  ["item citation", /\btodo[-\s]?[0-9]+\b/gi],
  ["work lane", /(?<![A-Za-z])lane-[a-z0-9]+/g],
  ["TODO", /\bTODO\b/g],
  ["FIXME", /\bFIXME\b/g],
  ["XXX", /\bXXX\b/g],
  ["HACK", /\bHACK\b/g],
];

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(join(dir, entry.name));
    } else if (TEXT_EXT.has(entry.name.endsWith(".d.ts") ? ".d.ts" : entry.name.slice(entry.name.lastIndexOf(".")))) {
      yield join(dir, entry.name);
    }
  }
}

function scopeFiles() {
  const roots = ["tools", "spec", "docs", join("lab", "notes"), "std"];
  const packagesDir = join(REPO, "packages");
  for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    roots.push(join("packages", pkg.name, "src"));
    roots.push(join("packages", pkg.name, "test"));
    if (pkg.name === "std" || pkg.name === "core" || pkg.name === "rho-libs") roots.push(join("packages", pkg.name));
    if (pkg.name === "cli") roots.push(join("packages", pkg.name, "rho-libs"));
  }
  const files = [];
  const seen = new Set();
  for (const root of roots) {
    const abs = join(REPO, root);
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    for (const file of st.isDirectory() ? [...walk(abs)] : [abs]) {
      if (SKIP_FILES.has(file) || seen.has(file)) continue;
      seen.add(file);
      files.push(file);
    }
  }
  // The lab tree's root-level harness and kernel sources: every .mjs/.rho
  // file directly under lab/ (never a walk — the dated record classes stay
  // out by genre, per the header's scope paragraph).
  const labDir = join(REPO, "lab");
  if (existsSync(labDir)) {
    for (const entry of readdirSync(labDir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (!entry.name.endsWith(".mjs") && !entry.name.endsWith(".rho")) continue;
      const file = join(labDir, entry.name);
      if (SKIP_FILES.has(file) || seen.has(file)) continue;
      seen.add(file);
      files.push(file);
    }
  }
  return files;
}

function violations() {
  const found = [];
  for (const file of scopeFiles()) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue; // unreadable here is unreadable for the sweep; not census material
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      for (const [label, re] of PATTERNS) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(lines[i])) !== null) {
          if (label === "work lane" && LAWFUL_LANE_WORDS.has(match[0])) continue;
          found.push(`${file.replace(`${REPO}/`, "")}:${i + 1}: [${label}] ${lines[i].trim().slice(0, 120)}`);
        }
      }
    }
  }
  return found;
}

/** The demo tree's .rho and .toml files — where a retired key could live. */
function* demoWalk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* demoWalk(join(dir, entry.name));
    } else if (entry.name.endsWith(".rho") || entry.name.endsWith(".toml")) {
      yield join(dir, entry.name);
    }
  }
}

function demoFiles() {
  return [...demoWalk(join(REPO, "demo"))];
}

describe("the cleanup pass's census", () => {
  it("the banned vocabulary reads zero over the sweep's scope", () => {
    const files = scopeFiles();
    assert.ok(files.length > 500, `the scope must not silently shrink (read ${files.length} files)`);
    const found = violations();
    assert.deepEqual(
      found,
      [],
      `the banned vocabulary must read zero; ${found.length} hits:\n${found.slice(0, 40).join("\n")}`,
    );
  });

  it("the retired std key spelling reads zero where a key can live", () => {
    // An import names a module, never a file, so the retired `../std/`
    // key spelling has no lawful home in a .rho source or a .toml
    // manifest — over the census's scope plus demo/, the pin reads zero.
    // The same bytes in a TS/JS harness are a filesystem path or a
    // site-relative href, not a module key, so those extensions are
    // outside the pin by construction (see the header).
    const files = scopeFiles().concat(demoFiles());
    const keyFiles = files.filter((f) => f.endsWith(".rho") || f.endsWith(".toml"));
    assert.ok(keyFiles.length > 300, `the key scope must not silently shrink (read ${keyFiles.length} files)`);
    const found = [];
    for (const file of keyFiles) {
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes("../std/")) {
          found.push(`${file.replace(`${REPO}/`, "")}:${i + 1}: [retired std key] ${lines[i].trim().slice(0, 120)}`);
        }
      }
    }
    assert.deepEqual(
      found,
      [],
      `the retired std key spelling must read zero; ${found.length} hits:\n${found.slice(0, 40).join("\n")}`,
    );
  });

  it("the census sees its own patterns (a red line proves the scanner works)", () => {
    // The scanner, run against a string carrying every banned form, must
    // answer one hit per pattern — the guard cannot sleep through its own
    // vocabulary. The item citation is caught shouting as well as spelled
    // plainly: capitalization is not an escape, and neither is the
    // spelling — the hyphenated, compound and todo-word forms all read.
    const sample =
      "// item 124's lane-sweep lane; TODO the rest; FIXME nothing; XXX the margin; HACK nothing else";
    const shouting = "the ITEM 128 seam rides a lower-case item 42 cite";
    const spellings =
      "the todo-139 note, the item-159 stages, item146b's slice and the lane-118prep branch";
    const lines = [sample, shouting, spellings];
    const hits = [];
    for (const line of lines) {
      for (const [label, re] of PATTERNS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) hits.push(label);
      }
    }
    assert.deepEqual(hits, [
      "item citation",
      "work lane",
      "TODO",
      "FIXME",
      "XXX",
      "HACK",
      // the shouting line: ITEM 128 and item 42, one line two citations
      "item citation",
      "item citation",
      // the spellings line: todo-139, item-159, item146b, lane-118prep
      "item citation",
      "item citation",
      "item citation",
      "work lane",
    ]);
    // And the lawful spellings stay lawful: an ordinary identifier
    // (`item2`, digits at a word boundary, no slice letter) is not a
    // citation, and the SIMD lane compounds keep naming vectors.
    const lawfulLine = "const item2 = read(item3); the lane-2 carry holds; see todo.md";
    const lawfulHits = [];
    for (const [label, re] of PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(lawfulLine)) !== null) {
        if (label === "work lane" && LAWFUL_LANE_WORDS.has(m[0])) continue;
        lawfulHits.push(label);
      }
    }
    assert.deepEqual(lawfulHits, []);
    // And the lawful lane compounds stay lawful.
    for (const lawful of LAWFUL_LANE_WORDS) {
      const m = /(?<![A-Za-z])lane-[a-z0-9]+/.exec(`the ${lawful} op`);
      assert.ok(m !== undefined && LAWFUL_LANE_WORDS.has(m[0]), `${lawful} must stay pinned`);
    }
    // And a work lane the list does not carry is caught — letters only or
    // digits in the spelling alike.
    const stray = /(?<![A-Za-z])lane-[a-z0-9]+/.exec("the lane-sweep3 branch");
    assert.ok(stray !== undefined && !LAWFUL_LANE_WORDS.has(stray[0]));
    const stray2 = /(?<![A-Za-z])lane-[a-z0-9]+/.exec("the lane-118prep branch");
    assert.ok(stray2 !== undefined && !LAWFUL_LANE_WORDS.has(stray2[0]));
    // And the retired std key spelling is caught in a .rho line: the
    // bytes are the bytes — the pin's scope (key-bearing extensions only)
    // is what keeps the harnesses' lawful filesystem paths outside.
    assert.ok('import "../std/text.rho";'.includes("../std/"));
    assert.ok('new URL("../std/", import.meta.url)'.includes("../std/"));
  });
});
