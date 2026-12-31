import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, format, instantiateRho, rhoClockGroupFor } from "../packages/compiler/dist/src/index.js";
import { SYNTAX_INVENTORY, validateInventory } from "./syntax-inventory.mjs";
import { resolveCandidate } from "./import-resolver.mjs";

const SYNTAX_DIR = fileURLToPath(new URL("../tests/syntax/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../packages/std/src/", import.meta.url));
const SPEC_DIR = fileURLToPath(new URL("../spec/", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));

/**
 * The spec's prose surface: every markdown file under `spec/` — the tour
 * (`overview.md`), the reference sections (`spec/reference/`, two of them
 * generated), the internals (`spec/internals/`) and the process pages
 * (`style.md`, `versions.md`, `roadmap.md`, …). The keyword law walks them
 * all, so a construct's documentation may move between the files of the
 * reference split without turning the index red — deleting it from the spec
 * entirely still does.
 */
function specMarkdownFiles() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) found.push(full);
    }
  };
  walk(SPEC_DIR);
  return found.sort();
}

const SPEC_TEXT = specMarkdownFiles()
  .map((file) => readFileSync(file, "utf8"))
  .map(normalized)
  .join("\n");
const README_TEXT = normalized(readFileSync(README, "utf8"));

/**
 * The reference sections the heading laws walk, in two strengths. The
 * language-surface sections (types, statements, generics) carry the strict
 * law: every `###` heading must be covered by at least one index entry —
 * adding documented syntax without an index entry turns the test red. The
 * modules and formatting sections carry the exempt-allowed law: a heading
 * must be covered or registered in EXEMPT_SECTIONS with a reason (they hold
 * tooling and build-mode sections — not constructs). The generated pages
 * (`syntax.md`, `builtins.md`) are not walked: their content is the
 * inventory's own output.
 */
const STRICT_REFERENCE_SECTIONS = ["types.md", "statements.md", "generics.md"];
const EXEMPT_OK_REFERENCE_SECTIONS = ["modules.md", "formatting.md"];
const REFERENCE_DIR = fileURLToPath(new URL("../spec/reference/", import.meta.url));

/**
 * The syntax index: one small rho program per language
 * construct under `tests/syntax/`, each compiled, run and leak-checked by
 * this test, and each held against the prose that documents it. The three
 * laws:
 *
 * (a) every index file compiles and runs through the real pipeline (its
 *     `std/test` suite answers 0, the run leaks nothing, the source is in
 *     canonical format) — a construct the language drops fails
 *     here first, as a compile error;
 * (b) every file's keywords (the construct's spellings, carried by this
 *     inventory and named in the file's `// title:` line) must appear in the
 *     English spec (every spec markdown file), and in README where the construct
 *     is showcased — deleting a construct from the docs turns the test red;
 * (c) every `###` heading of the strict reference sections
 *     (`spec/reference/types.md`, `statements.md`, `generics.md`) must be
 *     covered by at least one index entry, a heading of the exempt-allowed
 *     sections (`modules.md`, `formatting.md`) must be covered or exempt,
 *     and every section an entry names must still exist — adding documented
 *     syntax without an index entry turns the test red.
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
 * must appear in some spec markdown file — the tour, the reference sections,
 * the internals, the process pages. `readme` keywords must appear in
 * README.md — set for the constructs the README showcases in its fenced
 * programs (keyed by the same distinctive markers `tools/readme.test.mjs`
 * pins) or names in its prose. The README is the landing page: the full
 * showcase lives in the spec and the site's docs, so the
 * readme set covers only what it actually carries. The first `spec`
 * keyword is the primary: it must appear in the file's `// title:` line,
 * tying the title, the inventory and the spec wording together. `sections`
 * names the reference `###` headings the file covers.
 */

const INDEX = SYNTAX_INVENTORY;
const inventoryErrors = validateInventory();
if (inventoryErrors.length > 0) {
  throw new Error(`the syntax inventory is malformed:\n${inventoryErrors.join("\n")}`);
}


/** Headings of the exempt-allowed reference sections that the
 * example-project, doc and build-mode tests own, not the syntax index. */
const EXEMPT_SECTIONS = new Map([
  ["Path dependencies", "covered by the example projects' manifests (tools/examples.test.mjs projects leg)"],
  ["npm dependencies", "covered by the publish/package tests, not a single-file construct"],
  ["Tests", "this whole index leg IS the Tests section's law: every file here is a *.rho suite judged by its exit status"],
  ["Documentation", "covered by tools/doc-examples.test.mjs over std's /// runs"],
  ["Debug builds", "a build mode, not a construct — the index compiles every file in the default (release) build, and the debug laws (overflow traps, the located records) are pinned by tools/debug-overflow.test.mjs and the trap/stack-budget probes"],
  ["Coverage builds", "a build mode, not a construct — the counter region's layout, the byte-identical off build, the per-slot execution counts and the escape-guard stamping are pinned by tools/coverage-build.test.mjs, and the per-file reports and the LCOV trace by the CLI's testrun suite"],
  ["The panic mode", "a build mode, not a construct — the index compiles every file in the default (abort) build, and the unwind laws (the landing pads' reverse-order defer and drop runs, the exit-inside-a-defer case, the trap through a re-entered host call, abort's byte-identical shape) are pinned by the compiler's unwind suite (packages/compiler/test/unwind.test.ts), with the engine floors the mode waits on measured in lab/results/exception-handling.json and docs/engine-matrix.md's tier rows"],
  ["The leak report, the exit check and the cycle lint", "tooling, not a construct — the side table's laws are pinned end-to-end by the compiler's alloc-log suite and the alloclog/ claimcheck probes (including the byte-identical off build), the leak exit check's failing verdicts by the CLI's leak-fail suite, the W0003 fire/silence laws by the compiler's cycle-lint suite, and the host histogram by the CLI's leak-report suite"],
  ["Runtime failures", "runtime trap records, not a construct — the kinds, their operands and their reported positions are pinned by the trap-record and located-error probes and the CLI's testrun suite"],
  ["The formatter (`rho fmt`)", "a tool, not a construct — the formatter's laws (idempotence, meaning preservation, never lose a comment) are pinned by the compiler's format suite and the fuzz formatter invariant"],
  ["The panic mode", "a build mode, not a construct — the unwinding build's laws (landing pads, the defers-and-drops run on the trap and exit paths, the recovery boundary's fuel restore, the pad verifier's E9001, abort staying the byte-identical default) are pinned by the compiler's unwind suite, and the wasm-opt composition by the CLI's wasmopt suite"],
]);

/** Backtick-stripped, whitespace-collapsed, lowercased text for prose search. */
function normalized(text) {
  return text.replace(/[`]/g, "").replace(/\s+/g, " ").toLowerCase();
}

/** The same normalization on one keyword, so both sides strip the markup. */
function normKeyword(keyword) {
  return normalized(keyword);
}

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
 * declared `std` dependency — the scope table below names the std package's
 * source root, the same declaration a rho.toml carries — answers
 * `import "std/…";` for every file.
 * A directory-entry probe — the candidate whose FILE NAME is `mod.rho`,
 * exact — answers the whole directory module (the entry plus its sibling
 * units, sorted, `*.test.rho` drivers excluded): the string answer would
 * hide the siblings from the namespace merge.
 */
const resolveImport = resolveCandidate;
/** The file's text, or null when it cannot be read. */
function readOrNull(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

async function runFile(file) {
  const source = readFileSync(join(SYNTAX_DIR, file), "utf8");
  const compiled = compileProject(source, {
    path: join(SYNTAX_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: SYNTAX_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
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

/** A reference file's `###` headings, in order. */
function headingsOf(markdown, file) {
  return [...markdown.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim());
}

/** A reference section's file body, by its file name. */
function referenceFile(name) {
  return readFileSync(join(REFERENCE_DIR, name), "utf8");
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
          failures.push(`${entry.file}: README does not carry '${keyword}' — the showcased construct or the Status summary lost its mention`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });

  it("covers every heading of the strict reference sections with an index entry", () => {
    const covered = new Set(INDEX.flatMap((entry) => entry.sections));
    const failures = [];
    for (const name of STRICT_REFERENCE_SECTIONS) {
      for (const heading of headingsOf(referenceFile(name))) {
        if (!covered.has(heading)) {
          failures.push(`spec/reference/${name} documents '${heading}' with no index entry — add tests/syntax coverage and inventory it`);
        }
      }
    }
    for (const name of EXEMPT_OK_REFERENCE_SECTIONS) {
      for (const heading of headingsOf(referenceFile(name))) {
        if (!covered.has(heading) && !EXEMPT_SECTIONS.has(heading)) {
          failures.push(
            `spec/reference/${name} documents '${heading}' with no index entry — cover it or exempt it with a reason (the exempt set is the law, not a habit)`,
          );
        }
      }
    }
    assert.deepEqual(failures, []);
  });

  it("maps every entry's section to a heading the reference sections still carry", () => {
    const present = new Set(
      [...STRICT_REFERENCE_SECTIONS, ...EXEMPT_OK_REFERENCE_SECTIONS].flatMap((name) =>
        headingsOf(referenceFile(name)),
      ),
    );
    const failures = [];
    for (const entry of INDEX) {
      for (const heading of entry.sections) {
        if (!present.has(heading) && !EXEMPT_SECTIONS.has(heading)) {
          failures.push(`${entry.file}: section '${heading}' exists in no reference heading — the construct's section moved or was deleted`);
        }
      }
    }
    for (const heading of EXEMPT_SECTIONS.keys()) {
      if (!present.has(heading)) {
        failures.push(`exempt section '${heading}' is not a reference heading — drop the exemption`);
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

describe("the directory-unit fixture (tests/syntax/dirunit/)", () => {
  const DIR_UNIT = join(SYNTAX_DIR, "dirunit");
  const ENTRY = join(DIR_UNIT, "mod.rho");

  it("has the three files of the one module, plus the vec sub-module", () => {
    // Dot-entries are never module content (the resolver's candidate law
    // answers only x.rho and x/mod.rho spellings), and the CLI's shared
    // compile cache parks a generated .rho-cache/ beside any directory a
    // root file compiled in — the fixture's own compile legs below write
    // one here, so the enumeration reads the module's law, not the
    // gitignored dev litter beside it.
    const names = readdirSync(DIR_UNIT).filter((n) => !n.startsWith(".")).sort();
    assert.deepEqual(names, ["helpers.rho", "mod.rho", "parts.rho", "vec"]);
    assert.deepEqual(readdirSync(join(DIR_UNIT, "vec")).sort(), ["mod.rho"]);
  });

  it("compiles, runs and leak-checks as one module: the files share one namespace", async () => {
    // The driver imports the directory unit the way any root file does; the
    // resolver answers the entry probe with the whole module (the entry plus
    // its sibling units), and the namespace merge is proven by the compile
    // itself: the entry's main calls its siblings' names with no import.
    const driver = [
      'import "dirunit";',
      'import "dirunit/vec" as vec;',
      "",
      "fn main() -> i32 {",
      '  let p = dirunit.Part { id: 4 };',
      "  if dirunit.label(p) != \"part-4\" {",
      "    return 1;",
      "  }",
      "  if dirunit.run(p) != 40 {",
      "    return 2;",
      "  }",
      "  // The namespace merge, from the outside: the entry's own fn calls its",
      "  // siblings' names with no import inside the module.",
      "  if dirunit.all(p) != 40 + 6 {",
      "    return 3;",
      "  }",
      "  // The sub-module imports as its own module: its namespace is the",
      "  // enclosing tree minus the enclosing entries, so its fn reads the",
      "  // sibling units' names and constructs its own copy of Part.",
      "  if vec.twice(vec.Part { id: 2 }) != 40 {",
      "    return 4;",
      "  }",
      "  // The parent carries the sub-module's items beside the entry's.",
      "  if dirunit.twice(p) != 80 {",
      "    return 5;",
      "  }",
      "  0",
      "}",
      "",
    ].join("\n");
    const driverPath = join(SYNTAX_DIR, "dirunit-driver.rho");
    const compiled = compileProject(driver, {
      path: driverPath,
      resolve: resolveImport,
      scopes: [{ dir: SYNTAX_DIR.replace(/[/\\]+$/, ""), dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }] }],
    });
    assert.equal(
      compiled.result.ok,
      true,
      `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    const clock = rhoClockGroupFor(compiled.result.wasm);
    const opts = clock === undefined ? undefined : { imports: clock };
    const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null, opts);
    const result = instance.exports.main();
    assert.equal(result, 0, "the fixture's main must answer 0 — a namespace check failed");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the run must leak nothing");

    // The three files stay in canonical format.
    for (const name of ["mod.rho", "parts.rho", "helpers.rho", "vec/mod.rho"]) {
      const source = readFileSync(join(DIR_UNIT, name), "utf8");
      assert.equal(format(source), source, `${name}: the fixture must be formatter-clean`);
    }
  });
});
