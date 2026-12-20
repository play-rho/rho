import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, format, instantiateRho, rhoClockGroupFor } from "../packages/compiler/dist/src/index.js";
import { SYNTAX_INVENTORY, validateInventory } from "./syntax-inventory.mjs";

const SYNTAX_DIR = fileURLToPath(new URL("../tests/syntax/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));
const OVERVIEW = fileURLToPath(new URL("../spec/overview.md", import.meta.url));
const STYLE = fileURLToPath(new URL("../spec/style.md", import.meta.url));
const VERSIONS = fileURLToPath(new URL("../spec/versions.md", import.meta.url));
const ROADMAP = fileURLToPath(new URL("../spec/roadmap.md", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));

/**
 * The syntax index (todo item 0): one small rho program per language
 * construct under `tests/syntax/`, each compiled, run and leak-checked by
 * this test, and each held against the prose that documents it. The three
 * laws, in the item's own words:
 *
 * (a) every index file compiles and runs through the real pipeline (its
 *     `std/test` suite answers 0, the run leaks nothing, the source is in
 *     canonical format) — a construct the language no longer carries fails
 *     here first, as a compile error;
 * (b) every file's keywords (the construct's spellings, carried by this
 *     inventory and named in the file's `// title:` line) must appear in the
 *     English spec (`spec/*.md`), and in README where the construct is
 *     showcased — deleting a construct from the docs turns the test red;
 * (c) every `###` heading of the overview's syntax sections (§2 Types, §3
 *     Statements, plus the §4 entries the language surface owns) must be
 *     covered by at least one index entry, and every section an entry names
 *     must still exist — adding documented syntax without an index entry
 *     turns the test red.
 *
 * Expectations live in this file and in the rho code's own checks, never in
 * a comment convention: the `// title:` line is display metadata whose
 * construct name this inventory echoes, exactly like the README's compiled
 * blocks are pinned by their markers in `tools/readme.test.mjs`.
 */

/**
 * The inventory: file → the keywords that name its construct. Keywords
 * match against backtick-stripped, whitespace-collapsed, lowercased text,
 * so a phrase the prose wraps across lines still matches. `spec` keywords
 * must appear in spec/overview.md, spec/style.md, spec/versions.md or
 * spec/roadmap.md. `readme` keywords must appear in README.md — set for the
 * constructs the README showcases in its fenced programs (keyed by the same
 * distinctive markers `tools/readme.test.mjs` pins) or names in its prose.
 * The README is the landing page (todo item 16): the full showcase lives in
 * the spec and the site's docs, so the readme set covers only what it
 * actually carries. The first `spec` keyword is the primary: it must appear in the
 * file's `// title:` line, tying the title, the inventory and the spec
 * wording together. `sections` names the overview `###` headings the file
 * covers.
 */

const INDEX = SYNTAX_INVENTORY;
const inventoryErrors = validateInventory();
if (inventoryErrors.length > 0) {
  throw new Error(`the syntax inventory is malformed:\n${inventoryErrors.join("\n")}`);
}


/** §4 headings the example-project and doc tests own, not the syntax index. */
const EXEMPT_SECTIONS = new Map([
  ["Path dependencies", "covered by the example projects' manifests (tools/examples.test.mjs projects leg)"],
  ["npm dependencies", "covered by the publish/package tests, not a single-file construct"],
  ["Tests", "this whole index leg IS the Tests section's law: every file here is a *.rho suite judged by its exit status"],
  ["Documentation", "covered by tools/doc-examples.test.mjs over std's /// runs"],
  ["Debug builds", "a build mode, not a construct — the index compiles every file in the default (release) build, and the debug laws (overflow traps, the located records) are pinned by tools/debug-overflow.test.mjs and the trap/stack-budget probes"],
  ["Coverage builds", "a build mode, not a construct — the counter region's layout, the byte-identical off build, the per-slot execution counts and the escape-guard stamping are pinned by tools/coverage-build.test.mjs, and the per-file reports and the LCOV trace by the CLI's testrun suite"],
  ["The leak report and the cycle lint", "tooling, not a construct — the side table's laws are pinned end-to-end by the compiler's alloc-log suite and the alloclog/ claimcheck probes (including the byte-identical off build), the W0207 fire/silence laws by the compiler's cycle-lint suite, and the host histogram by the CLI's leak-report suite"],
]);

/** Backtick-stripped, whitespace-collapsed, lowercased text for prose search. */
function normalized(text) {
  return text.replace(/[`]/g, "").replace(/\s+/g, " ").toLowerCase();
}

/** The same normalization on one keyword, so both sides strip the markup. */
function normKeyword(keyword) {
  return normalized(keyword);
}

const SPEC_TEXT = [readFileSync(OVERVIEW, "utf8"), readFileSync(STYLE, "utf8"), readFileSync(VERSIONS, "utf8"), readFileSync(ROADMAP, "utf8")]
  .map(normalized)
  .join("\n");
const README_TEXT = normalized(readFileSync(README, "utf8"));

/** The `// title:` line's text, or null. */
function titleOf(source) {
  const match = /^\/\/ title: (.*)$/m.exec(source);
  return match === null ? null : match[1].trim();
}

function listIndexFiles() {
  return readdirSync(SYNTAX_DIR)
    .filter((name) => name.endsWith(".rho"))
    .sort();
}

/**
 * The disk resolver the CLI compiles with: an import path as written,
 * resolved against the importing file's directory; null when unread. The
 * module fixtures under tests/syntax/modules/ answer this way, and the
 * builtin `std` dependency answers `import "std/…";` for every file.
 */
function resolveImport(path, importingFile) {
  try {
    return readFileSync(resolve(resolve(importingFile, ".."), path), "utf8");
  } catch {
    return null;
  }
}

async function runFile(file) {
  const source = readFileSync(join(SYNTAX_DIR, file), "utf8");
  const compiled = compileProject(source, {
    path: join(SYNTAX_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: SYNTAX_DIR.replace(/[/\\]+$/, ""), dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }] }],
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  // The host plays the CLI: the builtin rho_clock group binds when the wasm
  // declares it, stdin reads end of input, stdout goes nowhere — the suites
  // print their own report lines.
  const clock = rhoClockGroupFor(compiled.result.wasm);
  const opts = clock === undefined ? undefined : { imports: clock };
  const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null, opts);
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live, exports: instance.exports };
}

/** The overview's `###` headings inside one `## N.` section, in order. */
function headingsOf(markdown, sectionNumber) {
  const start = markdown.indexOf(`## ${sectionNumber}.`);
  assert.ok(start !== -1, `spec/overview.md carries a section ${sectionNumber}`);
  const rest = markdown.slice(start + `## ${sectionNumber}.`.length);
  const next = rest.search(/^## \d+\./m);
  const body = next === -1 ? rest : rest.slice(0, next);
  return [...body.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim());
}

describe("syntax index (tests/syntax/*.rho)", () => {
  const files = listIndexFiles();
  const byFile = new Map(INDEX.map((entry) => [entry.file, entry]));

  it("has an index of the language's constructs to run", () => {
    assert.ok(files.length >= 40, `expected the syntax index files, found ${files.length}`);
  });

  it("carries exactly one index entry per file, in both directions", () => {
    const missingEntry = files.filter((file) => !byFile.has(file));
    const missingFile = INDEX.filter((entry) => !files.includes(entry.file)).map((entry) => entry.file);
    assert.deepEqual(
      missingEntry,
      [],
      `index files with no inventory entry (add one — the entry is where the construct's keywords live): ${missingEntry.join(", ")}`,
    );
    assert.deepEqual(missingFile, [], `inventory entries whose file is gone: ${missingFile.join(", ")}`);
  });

  it("titles every file exactly once with its construct's name", () => {
    const titles = new Map();
    for (const file of files) {
      const title = titleOf(readFileSync(join(SYNTAX_DIR, file), "utf8"));
      assert.ok(title !== null, `${file}: missing '// title:' header line`);
      assert.ok(!titles.has(title), `duplicate index title '${title}' (${file} and ${titles.get(title)})`);
      titles.set(title, file);
      const entry = byFile.get(file);
      const primary = entry.spec[0].toLowerCase();
      assert.ok(
        title.toLowerCase().includes(primary),
        `${file}: the title must name the construct its inventory entry checks ('${entry.spec[0]}') — the title is the index's display row`,
      );
    }
  });

  it("documents every entry's keywords in the spec", () => {
    const failures = [];
    for (const entry of INDEX) {
      for (const keyword of entry.spec) {
        if (!SPEC_TEXT.includes(normKeyword(keyword))) {
          failures.push(`${entry.file}: keyword '${keyword}' appears in no spec/*.md — the construct's documentation moved or vanished`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });

  it("keeps the README showcasing every entry marked for it", () => {
    const failures = [];
    for (const entry of INDEX) {
      for (const keyword of entry.readme ?? []) {
        if (!README_TEXT.includes(normKeyword(keyword))) {
          failures.push(`${entry.file}: README no longer carries '${keyword}' — the showcased construct or the Status summary lost its mention`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });

  it("covers every documented syntax section of the overview with an index entry", () => {
    const markdown = readFileSync(OVERVIEW, "utf8");
    const covered = new Set(INDEX.flatMap((entry) => entry.sections));
    const failures = [];
    for (const section of [2, 3]) {
      for (const heading of headingsOf(markdown, section)) {
        if (!covered.has(heading)) {
          failures.push(`overview §${section} documents '${heading}' with no index entry — add tests/syntax coverage and inventory it`);
        }
      }
    }
    for (const heading of headingsOf(markdown, 4)) {
      if (!covered.has(heading) && !EXEMPT_SECTIONS.has(heading)) {
        failures.push(
          `overview §4 documents '${heading}' with no index entry — cover it or exempt it with a reason (the exempt set is the law, not a habit)`,
        );
      }
    }
    assert.deepEqual(failures, []);
  });

  it("maps every entry's section to a heading the overview still carries", () => {
    const markdown = readFileSync(OVERVIEW, "utf8");
    const present = new Set([2, 3, 4].flatMap((n) => headingsOf(markdown, n)));
    const failures = [];
    for (const entry of INDEX) {
      for (const heading of entry.sections) {
        if (!present.has(heading) && !EXEMPT_SECTIONS.has(heading)) {
          failures.push(`${entry.file}: section '${heading}' exists in no overview heading — the construct's section moved or was deleted`);
        }
      }
    }
    for (const heading of EXEMPT_SECTIONS.keys()) {
      if (!present.has(heading)) {
        failures.push(`exempt section '${heading}' is no longer an overview heading — drop the exemption`);
      }
    }
    assert.deepEqual(failures, []);
  });

  for (const entry of INDEX) {
    it(`${entry.file}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { source, result, live, exports } = await runFile(entry.file);
      assert.equal(result, 0, `${entry.file}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(format(source), source, `${entry.file}: index files must be in canonical format`);
      // The pub law's export half: a root file's `pub fn` is a host export.
      if (entry.file === "pub.rho") {
        assert.equal(typeof exports.visible, "function", "the root file's `pub fn visible` must be a wasm export");
      }
    });
  }
});
