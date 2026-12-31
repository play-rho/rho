import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  run,
  MISSING_DOC_LINT_CODE,
  MISSING_MODULE_EXAMPLE_LINT_CODE,
  MANUAL_INDEX_LOOP_LINT_CODE,
  REDUNDANT_CAST_LINT_CODE,
  UNWRAP_OR_LINT_CODE,
  missingDocSkeleton,
  rangeLoopConversionEdits,
} from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The lint voice: the documentation-coverage lints (W0010 missing pub-item
 * paragraphs, W0011 a std unit's missing module example) and the
 * manual-index-loop lint (W0012), over the dedicated pass the compiler runs
 * when a compile asks for lints (`ProjectOptions.lints`) or whose root is
 * itself a std unit. The laws under test:
 * - a plain compile (`rho check`'s voice) never carries these lints — a
 *   program that merely compiles gains no warnings;
 * - the lint voice (or a std-unit root) surfaces them, with exact codes and
 *   message shapes, once per finding;
 * - the doc lints follow a std unit wherever it is the linted file, and a
 *   documented surface stays silent (the false-positive fixture);
 * - W0012 fires only on the plain local manual-index-loop shape, at the
 *   rule table's declared hint severity (never a CLI failure) and never
 *   carries a fix; a walk with extra behavior (counter writes or reads
 *   after the loop, `continue`, sequence access by name, calls, closures,
 *   deferred or indexed writes, or growth through an alias) stays silent
 *   instead of becoming a finding that needs a suppression list;
 * - W0004's fix deletes exactly the ` as T` text: a parenthesized operand's
 *   fix keeps the paren, and a comment inside the kept grouping is kept
 *   text;
 * - W0004 never flags a cast whose removal re-types the operator: a pair of
 *   jointly load-bearing casts (the checked.rho overflow forms, the
 *   font.rho bounds sum), a shift's width-bearing left cast, and a cast the
 *   sibling literal's adaptation leaned on all stand unflagged, while the
 *   sound singles beside them still flag;
 * - non-shapes (a bare counting loop, an immutable counter, a `for` loop)
 *   stay silent;
 * - W0013 fires on the exact two-arm Option/Result match whose absent arm
 *   answers a plain-value fallback, the applied fix compiles and runs with
 *   the same value, and every near-miss (a computed fallback, a block with a
 *   `return`, a guard, a third arm, an `Err(e)` payload the fallback names,
 *   a user enum with `Some`-spelled variants) stays silent — the checker
 *   records only matches it resolved over the builtin enums, so the lint
 *   never suggests a rewrite the type checker would refuse.
 */

const LINTS = { all: true } as const;

/** Apply a diagnostic's fix edits the way `rho lint --fix` does. */
function applyFix(source: string, diagnostic: Diagnostic): string {
  return applyFixes(source, [diagnostic]);
}

/** Apply several diagnostics' fix edits the way `rho lint --fix` does: all edits, right-to-left. */
function applyFixes(source: string, diagnostics: readonly Diagnostic[]): string {
  const edits = diagnostics
    .flatMap((d) => d.fix?.edits ?? [])
    .sort((a, b) => b.start - a.start);
  let out = source;
  for (const edit of edits) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

const codeHits = (diagnostics: readonly Diagnostic[], code: string): Diagnostic[] =>
  diagnostics.filter((d) => d.code === code);

describe("the lint voice stays out of a plain compile", () => {
  it("an undocumented pub fn compiles warning-free without lint options", () => {
    const result = check("pub fn area(w: i32, h: i32) -> i32 { w * h }\nfn main() -> i32 { 0 }");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });

  it("a manual index loop compiles warning-free without lint options", () => {
    const result = check(manualLoopSource());
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });
});

describe("W0010 missing-doc", () => {
  const cases: readonly [string, string, string][] = [
    ["fn", "pub fn area(w: i32, h: i32) -> i32 { w * h }", "area"],
    ["struct", "pub struct Point { x: i32 }", "Point"],
    ["enum", "pub enum Shade { Light }", "Shade"],
    ["trait", "pub trait Draw { fn draw(self) -> i32; }", "Draw"],
    ["const", "pub const LIMIT: i32 = 8;", "LIMIT"],
  ];
  for (const [kind, decl, name] of cases) {
    it(`an undocumented pub ${kind} warns once, with a skeleton fix`, () => {
      const source = `${decl}\nfn main() -> i32 { 0 }`;
      const result = check(source, { lints: LINTS });
      const hits = codeHits(result.diagnostics, MISSING_DOC_LINT_CODE);
      assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
      assert.ok(
        hits[0]!.message.startsWith(`'${name}' carries no doc paragraph`),
        hits[0]!.message,
      );
      assert.ok(hits[0]!.message.includes(`pub ${kind} ${name}`), hits[0]!.message);
      assert.ok(hits[0]!.fix !== undefined, "the skeleton fix rides the warning");
      const fixed = applyFix(source, hits[0]!);
      assert.ok(fixed.includes(missingDocSkeleton(kind, name, "")), fixed);
      const recheck = check(fixed, { lints: LINTS });
      assert.deepEqual(
        codeHits(recheck.diagnostics, MISSING_DOC_LINT_CODE),
        [],
        "the inserted skeleton silences the lint",
      );
    });
  }

  it("a documented pub item stays silent (the false-positive fixture)", () => {
    const source = [
      "/// Computes the rectangle's area, width times height.",
      "///",
      "/// # Params",
      "/// - w: the width, in pixels",
      "/// - h: the height, in pixels",
      "pub fn area(w: i32, h: i32) -> i32 { w * h }",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.deepEqual(codeHits(result.diagnostics, MISSING_DOC_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("a run that opens with a section header carries no summary paragraph and warns", () => {
    const source = [
      "/// # Params",
      "/// - w: the width",
      "pub fn area(w: i32) -> i32 { w }",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.equal(codeHits(result.diagnostics, MISSING_DOC_LINT_CODE).length, 1);
  });

  it("a plain `//` comment above the item is not a doc paragraph and warns", () => {
    const source = "// Computes the area.\npub fn area(w: i32) -> i32 { w }\nfn main() -> i32 { 0 }";
    const result = check(source, { lints: LINTS });
    assert.equal(codeHits(result.diagnostics, MISSING_DOC_LINT_CODE).length, 1);
  });

  it("non-pub items never warn: the doc law tracks the pub surface only", () => {
    const source = "fn hidden() -> i32 { 1 }\nstruct Internal { x: i32 }\nfn main() -> i32 { 0 }";
    const result = check(source, { lints: LINTS });
    assert.deepEqual(codeHits(result.diagnostics, MISSING_DOC_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("a dependency module's pub items never warn: the author's compile is not the importer's", () => {
    const project = check('import "geom/util";\nfn main() -> i32 { geom.util.helper() }', {
      lints: LINTS,
      scopes: [{ dir: "/work", dependencies: [{ name: "geom", root: "/deps/geom" }] }],
      resolve: (candidate: string) =>
        candidate.endsWith("util.rho") ? "pub fn helper() -> i32 { 1 }\n" : null,
    });
    assert.deepEqual(
      codeHits(project.diagnostics, MISSING_DOC_LINT_CODE),
      [],
      JSON.stringify(project.diagnostics),
    );
  });

  it("the skeleton insert preserves the item's indentation", () => {
    const source = "mod_shaped();\nfn main() -> i32 {\n\t\tpub fn deep(x: i32) -> i32 { x }\n\t\t0\n}\nfn mod_shaped() -> i32 { 0 }";
    // A nested fn is not a pub-item shape the lint walks; use a top-level
    // indented-by-context item instead: the lint reads the item line's own
    // whitespace, so a top-level item at column 0 gets column 0.
    const top = "pub fn area(w: i32) -> i32 { w }\nfn main() -> i32 { 0 }";
    const result = check(top, { lints: LINTS });
    const hit = codeHits(result.diagnostics, MISSING_DOC_LINT_CODE)[0]!;
    const edit = hit.fix!.edits[0]!;
    assert.equal(top.slice(edit.start, edit.start + 2), "pu", "the zero-width edit sits at the item line's start");
  });
});

describe("W0011 missing-module-example", () => {
  // The profile rides the explicit stdProfile roots (the lint command's
  // --std-profile spelling); no directory or route name selects it.
  const STDLINTS = {
    all: true,
    stdProfile: ["/stdtree"],
  } as const;
  const EYELINTS = { all: true } as const;

  it("a std-profile unit with no header example warns, once, at the file start", () => {
    const source = "/// A tiny unit.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }";
    const result = check(source, {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    const hits = codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.includes("std-profile unit 'probe'"), hits[0]!.message);
  });

  it("the same unit without the profile stays silent: no name selects the lint", () => {
    const source = "/// A tiny unit.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }";
    const result = check(source, {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: EYELINTS,
    });
    assert.deepEqual(codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("a std unit whose header run carries a rho example stays silent", () => {
    const source = [
      "/// A tiny unit.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      '/// import "std/probe";',
      "/// fn main() -> i32 { 0 }",
      "/// ```",
      "",
      "/// Returns x.",
      "pub fn id(x: i32) -> i32 { x }",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const result = check(source, {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    assert.deepEqual(codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("a directory unit's entry carries the law: the warning names the unit, not 'mod'", () => {
    // The directory module `std/probe/` documents itself on its entry: the
    // entry's own header run is the module doc W0011 reads, and the message
    // names the unit (the segment above `mod.rho`).
    const source = "/// A tiny directory unit.\npub fn id(x: i32) -> i32 { x }\n";
    const result = check(source, {
      path: "/stdtree/probe/mod.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    const hits = codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.includes("std-profile unit 'probe'"), hits[0]!.message);

    // The entry with its example stays silent.
    const documented = [
      "/// A tiny directory unit.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      '/// import "std/probe";',
      "/// fn main() -> i32 { 0 }",
      "/// ```",
      "",
      "/// Returns x.",
      "pub fn id(x: i32) -> i32 { x }",
    ].join("\n");
    const quiet = check(documented, {
      path: "/stdtree/probe/mod.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    assert.deepEqual(codeHits(quiet.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(quiet.diagnostics));

    // A sibling file compiled as its own root is not the unit's page.
    const sibling = check("/// A sibling unit.\npub fn g() -> i32 { 0 }\n", {
      path: "/stdtree/probe/parts.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    assert.deepEqual(codeHits(sibling.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(sibling.diagnostics));

    // A nested directory (a driver tree) stays outside the law.
    const nested = check("fn main() -> i32 { 0 }\n", {
      path: "/stdtree/tests/sub/mod.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    assert.deepEqual(codeHits(nested.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(nested.diagnostics));
  });

  it("the same file without the std context carries no module-example lint", () => {
    const source = "/// A tiny unit.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }";
    const result = check(source, { lints: { all: true } });
    assert.deepEqual(codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("a nested file of the std tree (a driver, not a unit page) carries no module-example lint", () => {
    const source = "fn main() -> i32 { 0 }";
    const result = check(source, {
      path: "/stdtree/tests/driver_api.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    assert.deepEqual(codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });
});

/** The exact manual-index-loop shape, summing an array by hand. */
function manualLoopSource(): string {
  return [
    "fn main() -> i32 {",
    "  let xs: Array[i32] = [3, 1, 4];",
    "  let mut total = 0;",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    total += xs[i];",
    "    i += 1;",
    "  }",
    "  total",
    "}",
  ].join("\n");
}

describe("W0012 manual-index-loop", () => {
  it("the exact shape hints once at the declared severity, carries no fix, and the original still runs", () => {
    const source = manualLoopSource();
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.severity, "hint", "the table declares W0012 a hint: advisory, never a CLI failure");
    assert.ok(hits[0]!.message.startsWith("'i' paces the loop by hand"), hits[0]!.message);
    assert.ok(hits[0]!.message.includes("'rho lint --fix' does not rewrite it"), hits[0]!.message);
    assert.equal(hits[0]!.fix, undefined, "the syntactic shape is not proof that a for-range rewrite is equivalent");
    const original = compile(source);
    assert.equal(original.ok, true, JSON.stringify(original.diagnostics.map((d) => d.message)));
    return instantiateRho(original.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      const live = instance.exports.__rho_live_objects as () => number;
      assert.equal(main(), 8, "3 + 1 + 4, summed by the original while loop");
      assert.equal(live(), 0);
    });
  });

  it("a counter with a second name (j) reports under its own name", () => {
    const source = manualLoopSource().replace(/\bi\b/g, "k").replace("let mut ks = 0;", "let mut ks = 0;");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.startsWith("'k' paces the loop by hand"), hits[0]!.message);
  });

  it("a user-defined len and Index implementation is not the lint's shape", () => {
    // The syntax looks identical to the builtin-array walk, but `.len()` and
    // `w[i]` are user code. The checker's type for `w` is a struct, not a
    // builtin indexable sequence, so W0012 stays silent instead of
    // prescribing a range over methods whose effects it cannot bound.
    const source = [
      "struct Wrap { xs: Array[i32] }",
      "impl Wrap {",
      "  fn len(self) -> i32 { self.xs.len() }",
      "}",
      "impl Index for Wrap {",
      "  type Item = i32;",
      "  fn get(self, i: i32) -> i32 { self.xs[i] }",
      "  fn set(mut self, i: i32, v: i32) { self.xs.set(i, v) }",
      "}",
      "fn main() -> i32 {",
      "  let w = Wrap { xs: [1, 2] };",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < w.len() {",
      "    total += w[i];",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.deepEqual(codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("no ignore directive exists: any comment spelling suppresses nothing", () => {
    // The disposition law ships no acknowledgement mechanism: an inline
    // directive is an ordinary comment, however it is spelled, wherever it
    // sits, for any rule.
    const shapes = [
      manualLoopSource().replace(
        "  let mut i = 0;",
        "  // rho-lint-ignore W0012: the cursor layout mirrors the C kernel\n  let mut i = 0;",
      ),
      manualLoopSource().replace(
        "  let mut i = 0;",
        "  let mut i = 0; // rho-lint-ignore W0012: the cursor layout mirrors the C kernel",
      ),
      manualLoopSource().replace("  let mut i = 0;", "  // rho-lint-ignore W0013: wrong rule\n  let mut i = 0;"),
      manualLoopSource().replace("  let mut i = 0;", "  // rho-lint-ignore W0012\n  let mut i = 0;"),
      manualLoopSource().replace("  let mut i = 0;", "  // rho-lint-ignore W0012:   \n  let mut i = 0;"),
      manualLoopSource().replace("  let mut i = 0;", "  /// rho-lint-ignore W0012: a doc comment is not a directive\n  let mut i = 0;"),
      manualLoopSource().replace("  let mut i = 0;", "  /* rho-lint-ignore W0012: block comments do not govern lines */\n  let mut i = 0;"),
      manualLoopSource().replace("  let mut i = 0;", "  // rho-lint-ignore-all: no wildcard form exists\n  let mut i = 0;"),
      manualLoopSource().replace("    total += xs[i];", "    // rho-lint-ignore W0012: beside the read\n    total += xs[i];"),
    ];
    for (const source of shapes) {
      const result = check(source, { lints: LINTS });
      assert.equal(
        codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE).length,
        1,
        `the comment must not suppress this site:\n${source}\n${JSON.stringify(result.diagnostics)}`,
      );
    }
  });

  it("a bare counting loop (no xs[i] in the body) is not the shape and stays silent", () => {
    const source = [
      "fn main() -> i32 {",
      "  let mut xs: Array[i32] = [3, 1, 4];",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    i += 1;",
      "  }",
      "  i",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.deepEqual(codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE), [], JSON.stringify(result.diagnostics));
  });

  it("an immutable counter, a non-zero start and a `!=` condition are not the shape", () => {
    const shapes = [
      manualLoopSource().replace("let mut i = 0;", "let i = 0;").replace("i += 1;", "// immutable"),
      manualLoopSource().replace("let mut i = 0;", "let mut i = 1;"),
      manualLoopSource().replace("i < xs.len()", "i != xs.len()"),
      manualLoopSource().replace("while i < xs.len() {", "outer: while i < xs.len() {"),
    ];
    for (const source of shapes) {
      const result = check(source, { lints: LINTS });
      assert.deepEqual(
        codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE),
        [],
        JSON.stringify([source, result.diagnostics]),
      );
    }
  });

  const refusal = (label: string, body: string, tail = "  total"): string =>
    [
      "fn main() -> i32 {",
      "  let mut xs: Array[i32] = [3, 1, 4];",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      body,
      "    i += 1;",
      "  }",
      tail,
      "}",
    ].join("\n");

  const silent = (label: string, source: string): void => {
    const result = check(source, { lints: LINTS });
    assert.deepEqual(
      codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE),
      [],
      `${label}: a walk with extra behavior is deliberate, not a finding: ${JSON.stringify(result.diagnostics)}`,
    );
  };

  it("a `continue` targeting the loop is a deliberate walk and stays silent", () => {
    silent("continue", refusal("continue", "    if xs[i] == 1 { continue; }\n    total += xs[i];"));
  });

  it("a second write to the counter is a deliberate walk and stays silent", () => {
    silent("double-write", refusal("double-write", "    if xs[i] == 1 { i = 5; }\n    total += xs[i];"));
  });

  it("a method call on the sequence is a deliberate walk and stays silent", () => {
    silent("push", refusal("push", "    xs.push(xs[i]);\n    total += xs[i];", "  total + xs.len() as i32"));
  });

  it("a callee growing the sequence through an alias is silent, not a style finding", () => {
    // Regression: passing xs by value passes the same array reference.
    // grow mutates its length; the while re-reads xs.len() every iteration
    // (answers 21), while a range would cache the initial bound of 2
    // (answers 3). Calling grow(xs) is a deliberate walk with a side effect,
    // so the conservative lint reports nothing and no rewrite is suggested.
    const source = [
      "fn grow(mut xs: Array[i32]) {",
      "  if xs.len() < 4 {",
      "    xs.push(9);",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let xs: Array[i32] = [1, 2];",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    grow(xs);",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    silent("aliased mutation", source);
  });

  it("a read of the counter after the loop is a deliberate walk and stays silent", () => {
    silent("after", refusal("after", "    total += xs[i];", "  total + i"));
  });

  it("a shadowed counter inside the body is a deliberate walk and stays silent", () => {
    silent("shadow", refusal("shadow", "    let mut i = 9;\n    total += xs[i];"));
  });

  it("a write through an index is a deliberate walk and stays silent", () => {
    silent("indexed write", refusal("index-write", "    xs[i] = xs[i] + 1;\n    total += xs[i];"));
  });

  it("a closure in the body is a deliberate walk and stays silent", () => {
    silent("closure", refusal("closure", "    let read = || xs[i];\n    total += read();"));
  });

  it("a comment in the plain walk still warns once and never becomes a fix", () => {
    const source = [
      "fn main() -> i32 {",
      "  let mut xs: Array[i32] = [3, 1, 4];",
      "  let mut total = 0;",
      "  let mut i = 0; // the walk's cursor",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.fix, undefined, "W0012 is report-only whether or not comments sit nearby");
  });
});

describe("W0012's opt-in range-loop conversion", () => {
  /** The proven plain scalar sum, with comments an edit must keep. */
  const sumWithComments = [
    "fn main() -> i32 {",
    "  let xs: Array[i32] = [3, 1, 4];",
    "  let mut total = 0;",
    "  // The walk's cursor: renamed below by the conversion, nowhere else.",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    // The read the walk exists for.",
    "    total += xs[i];",
    "    i += 1;",
    "  }",
    "  total",
    "}",
  ].join("\n");

  it("the proven scalar sum converts, recompiles, runs to the same value with comments intact", async () => {
    const result = check(sumWithComments, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const conversion = rangeLoopConversionEdits(
      sumWithComments,
      result.module,
      0,
      result.typeOf,
      hits[0]!.start,
    );
    assert.ok(conversion !== undefined, "the strict proof holds for the plain scalar sum");
    assert.equal(conversion.spelling, "for i in 0..xs.len()");
    assert.deepEqual(
      conversion.edits.map((edit) => edit.text),
      ["", "for i in 0..xs.len()", ""],
      "the counter line and the step line delete; the header rewrites",
    );
    const edits = [...conversion.edits].sort((a, b) => b.start - a.start);
    let converted = sumWithComments;
    for (const edit of edits) converted = converted.slice(0, edit.start) + edit.text + converted.slice(edit.end);
    // Every comment survives byte for byte.
    assert.ok(converted.includes("The walk's cursor"), converted);
    assert.ok(converted.includes("The read the walk exists for"), converted);
    // The rewrite compiles, raises no W0012 of its own, and answers the
    // same value the while answered.
    const recheck = check(converted, { lints: LINTS });
    assert.deepEqual(
      codeHits(recheck.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE),
      [],
      `the converted loop is a for loop:\n${converted}\n${JSON.stringify(recheck.diagnostics)}`,
    );
    assert.equal(recheck.ok, true, JSON.stringify(recheck.diagnostics));
    const compiled = compile(converted);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics.map((d) => d.message)));
    const instance = await instantiateRho(compiled.wasm!.slice());
    const main = instance.exports.main as () => number;
    const live = instance.exports.__rho_live_objects as () => number;
    assert.equal(main(), 8, "3 + 1 + 4, the same sum the while answered");
    assert.equal(live(), 0);
  });

  it("the growing-array walk gets no conversion and still answers 21", async () => {
    const source = [
      "fn grow(mut xs: Array[i32]) {",
      "  if xs.len() < 4 {",
      "    xs.push(9);",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let xs: Array[i32] = [1, 2];",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    grow(xs);",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    // The callee's alias escape fails the proof: the lint raises no finding
    // at all, and the conversion over the counter's own anchor (a stale
    // editor could still ask) is none.
    const letOffset = source.indexOf("let mut i = 0;");
    assert.equal(codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE).length, 0, JSON.stringify(result.diagnostics));
    const strict = rangeLoopConversionEdits(source, result.module, 0, result.typeOf, letOffset);
    assert.equal(strict, undefined, "a body with a call converts nothing");
    const compiled = compile(source);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics.map((d) => d.message)));
    const instance = await instantiateRho(compiled.wasm!.slice());
    const main = instance.exports.main as () => number;
    assert.equal(main(), 21, "the while re-reads the grown length; the original answers 21");
  });

  it("a comment in a rewritten region refuses the conversion; the hint stands", () => {
    const shapes = [
      // A trailing comment rides the counter's line: the whole-line deletion
      // would take it.
      manualLoopSource().replace("  let mut i = 0;", "  let mut i = 0; // the cursor"),
      // A trailing comment rides the step's line.
      manualLoopSource().replace("    i += 1;", "    i += 1; // the step"),
    ];
    for (const source of shapes) {
      const result = check(source, { lints: LINTS });
      const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
      assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
      const conversion = rangeLoopConversionEdits(source, result.module, 0, result.typeOf, hits[0]!.start);
      assert.equal(conversion, undefined, `a comment sits in a rewritten region:\n${source}`);
    }
  });

  it("a stale anchor, a finding-less shape and a non-loop offset convert nothing", () => {
    // An anchor naming no let statement (a stale diagnostic over an edited
    // buffer) converts nothing.
    const fresh = check(manualLoopSource(), { lints: LINTS });
    assert.equal(
      rangeLoopConversionEdits(manualLoopSource(), fresh.module, 0, fresh.typeOf, 0),
      undefined,
      "an offset naming no counter declaration converts nothing",
    );
    // The user-defined Index walk is not the shape for either surface.
    const wrap = [
      "struct Wrap { xs: Array[i32] }",
      "impl Wrap {",
      "  fn len(self) -> i32 { self.xs.len() }",
      "}",
      "impl Index for Wrap {",
      "  type Item = i32;",
      "  fn get(self, i: i32) -> i32 { self.xs[i] }",
      "  fn set(mut self, i: i32, v: i32) { self.xs.set(i, v) }",
      "}",
      "fn main() -> i32 {",
      "  let w = Wrap { xs: [1, 2] };",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < w.len() {",
      "    total += w[i];",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const wrapChecked = check(wrap, { lints: LINTS });
    assert.equal(codeHits(wrapChecked.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE).length, 0);
    assert.equal(
      rangeLoopConversionEdits(wrap, wrapChecked.module, 0, wrapChecked.typeOf, wrap.indexOf("let mut i = 0;")),
      undefined,
      "a user-defined len/Index dispatches to code; the proof refuses",
    );
  });

  it("the conversion's offer matches the finding exactly: a Bytes walk converts too, a string walk cannot exist", () => {
    // The proof's sequence law is the checker's own type answer, so the
    // builtin Bytes walk carries the same offer the array walk does. A
    // string has no manual-loop shape at all: the language refuses `s[i]`,
    // so the compile errors and the lint voice never runs.
    const shapes: ReadonlyArray<readonly [string, string]> = [
      ['  let b: Bytes = b"rho";', "    total += b[i] as i32;"],
    ];
    for (const [decl, body] of shapes) {
      const source = [
        "fn main() -> i32 {",
        decl,
        "  let mut total = 0;",
        "  let mut i = 0;",
        decl.includes("string") ? "  while i < s.len() {" : "  while i < b.len() {",
        body,
        "    i += 1;",
        "  }",
        "  total",
        "}",
      ].join("\n");
      const result = check(source, { lints: LINTS });
      const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
      assert.equal(hits.length, 1, `${decl}: ${JSON.stringify(result.diagnostics)}`);
      const conversion = rangeLoopConversionEdits(source, result.module, 0, result.typeOf, hits[0]!.start);
      assert.ok(conversion !== undefined, `the builtin sequence converts:\n${source}`);
    }
    // A string walk is a compile refusal, not a lint finding.
    const stringSource = [
      "fn main() -> i32 {",
      '  let s: string = "rho";',
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < s.len() {",
      "    total += s[i] as i32;",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const stringChecked = check(stringSource, { lints: LINTS });
    assert.equal(
      codeHits(stringChecked.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE).length,
      0,
      "the index refusal is the checker's voice; the lint never adds a finding",
    );
  });
});

describe("the lint voice rides the documented file wherever it compiles", () => {
  it("no lint rides a plain compile, whatever the root's path names", () => {
    // No lint voice, no lints: a root under a std-named directory gains
    // nothing by the name — the doc lints follow the eye, and W0011 the
    // explicit profile, never a path.
    const result = check("pub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }", {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
    });
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });

  it("the lint voice rides the documented file wherever it compiles (the per-file target)", () => {
    const result = check("pub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }", {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: { targets: ["/stdtree/probe.rho"] },
    });
    assert.equal(codeHits(result.diagnostics, MISSING_DOC_LINT_CODE).length, 1, JSON.stringify(result.diagnostics));
  });
});

describe("W0004 redundant-widening-cast", () => {
  const redundantCastSource = () =>
    [
      "fn take(v: i64) -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = 7;",
      "  let _ = take(x as i64);",
      "  0",
      "}",
    ].join("\n");

  it("the argument cast the widening absorbs warns once, with the deleting fix", () => {
    const source = redundantCastSource();
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.includes("cast to 'i64' is redundant"), hits[0]!.message);
    // The span is exactly the removable ` as i64` (from the cast's operand
    // end to the cast's end), so the fix is one deletion.
    const edits = hits[0]!.fix!.edits;
    assert.equal(edits.length, 1, JSON.stringify(edits));
    assert.equal(source.slice(edits[0]!.start, edits[0]!.end), " as i64");
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("take(x)"), fixed);
    // The fixed source compiles and answers the same value.
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    return instantiateRho(rerun.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      assert.equal(main(), 0);
    });
  });

  it("a plain compile stays silent; only the lint voice reports the cast", () => {
    const result = check(redundantCastSource());
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE).length, 0);
  });

  it("a narrowing cast is not the shape and stays silent", () => {
    const source = "fn main() -> i32 {\n  let n: i64 = 5;\n  let v: i32 = n as i32;\n  v\n}\n";
    const result = check(source, { lints: LINTS });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE).length, 0);
  });

  it("a cast whose result rides a further conversion is not flagged — the tensors count shape", async () => {
    // The record's shape (the dogfood3 census's load-bearing twelfth):
    // `count as u32` at an i64 payload. u32At answers an i32 carrying the
    // unsigned reading; the cast's same-width re-read lets the implicit
    // u32 -> i64 widening ZERO-extend, where the operand's own direct
    // widening would SIGN-extend. The proof must chase the removed cast's
    // value into its next conversion — flagging here would bless a mechanical
    // fix that answers -1 where the pinned law reads 4294967295
    // (tests/tensors/hostile.test.rho).
    const source = [
      "fn take(v: i64) -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let count: i32 = -1;",
      "  let _ = take(count as u32);",
      "  0",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.deepEqual(
      codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
      [],
      JSON.stringify(result.diagnostics),
    );
    // The value law the flag would have broken: the cast's composed widening
    // and the operand's direct widening answer different i64 words.
    const withCast = "fn take(v: i64) -> i64 { v }\nfn main() -> i64 {\n  let count: i32 = -1;\n  take(count as u32)\n}\n";
    const compiled = compile(withCast);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics.map((d) => d.message)));
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const answer = (instance.exports.main as () => bigint)();
    assert.equal(answer, 4294967295n);
  });

  it("a chain that truncates or re-reads mid-path is not flagged", () => {
    // Three refused proofs, one describe: a narrower target truncates
    // mid-path (`x as u16` at a u32 slot narrows then widens back); a
    // same-width unsigned target re-reads the bits before the slot's
    // conversion (`x as u32` over an i16 at an i64 slot); a narrower target
    // from a wider operand truncates outright (`x as i16` at an i64 slot).
    const shapes = [
      "fn f(x: u32) -> u32 {\n  x as u16\n}\n",
      "fn take(v: i64) -> i64 { v }\nfn main() -> i32 {\n  let x: i16 = 5;\n  let _ = take(x as u32);\n  0\n}\n",
      "fn take(v: i64) -> i64 { v }\nfn main() -> i32 {\n  let x = 5;\n  let _ = take(x as i16);\n  0\n}\n",
    ];
    for (const source of shapes) {
      const result = check(source, { lints: LINTS });
      assert.deepEqual(
        codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
        [],
        `${JSON.stringify(result.diagnostics)} for:\n${source}`,
      );
    }
  });

  it("the chain shapes whose composition is exact stay flagged", () => {
    // The sound chains the proof must keep serving: an unsigned operand's
    // widening cast composes with the slot's widening into the same
    // zero-extend (byte as u16 at an i32 slot), and every target-equals-slot
    // cast stays the direct shape it always was (the i16 -> i32 typed-load
    // twin, the u32 -> i64 widen twin).
    const shapes = [
      "fn take(v: i32) -> i32 { v }\nfn main() -> i32 {\n  let b: byte = 7;\n  let _ = take(b as u16);\n  0\n}\n",
      "fn take(v: i32) -> i32 { v }\nfn main() -> i32 {\n  let x: i16 = 5;\n  let _ = take(x as i32);\n  0\n}\n",
      "fn take(v: i64) -> i64 { v }\nfn main() -> i32 {\n  let x: u32 = 5;\n  let _ = take(x as i64);\n  0\n}\n",
    ];
    for (const source of shapes) {
      const result = check(source, { lints: LINTS });
      const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
      assert.equal(hits.length, 1, `${JSON.stringify(result.diagnostics)} for:\n${source}`);
      // Every served fix compiles: the rewritten program is the same value.
      const fixed = applyFix(source, hits[0]!);
      const rerun = compile(fixed);
      assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    }
  });

  it("a comment between operand and target keeps the warning and drops the fix", () => {
    const source = [
      "fn take(v: i64) -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = 7;",
      "  let _ = take(x /* the seed */ as i64);",
      "  0",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.fix, undefined, "a comment is never deleted text");
  });

  it("a parenthesized operand's fix keeps the paren and the fixed text compiles", () => {
    const source = [
      "fn take(v: i64) -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = 7;",
      "  let _ = take((x) as i64);",
      "  0",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const edits = hits[0]!.fix!.edits;
    assert.equal(edits.length, 1, JSON.stringify(edits));
    // The deleted region is the ` as i64` that follows the closing paren:
    // the parenthesized operand's recorded span stops INSIDE the grouping
    // (the parser spans `(x)` like `x`), so the region starts at the
    // operand's true textual end — after the `)` — and the paren is kept.
    assert.equal(source.slice(edits[0]!.start - 1, edits[0]!.start), ")");
    assert.equal(source.slice(edits[0]!.start, edits[0]!.end), " as i64");
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("take((x))"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    return instantiateRho(rerun.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      assert.equal(main(), 0);
    });
  });

  it("nested parens survive whole, and a comment inside the kept grouping is kept text", () => {
    const source = [
      "fn take(v: i64) -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = 7;",
      "  let a = take(((x)) as i64);",
      "  let b = take((x /* the seed */) as i64);",
      "  0",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 2, JSON.stringify(result.diagnostics));
    const fixed = applyFixes(source, hits);
    assert.ok(fixed.includes("take(((x)))"), fixed);
    assert.ok(fixed.includes("take((x /* the seed */))"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });

  it("a pair of jointly load-bearing casts is not flagged — the checked.rho overflow shape", async () => {
    // Each cast is redundant alone (the other side's i64 holds the operator's
    // width), but removing BOTH re-types the sum to i32: the wrapping op
    // loses the overflow detection this module exists to provide. The pair
    // stands, and the program's law (Some/None at the i32 edges) is what the
    // lint must not touch.
    const source = [
      "fn addChecked(a: i32, b: i32) -> Option[i32] {",
      "  let p = a as i64 + b as i64;",
      "  if p < -2147483648i64 || p > 2147483647i64 {",
      "    None",
      "  } else {",
      "    Some(p as i32)",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  match addChecked(2147483647, 1) {",
      "    Some(v) => println(v),",
      "    None => println(\"none\"),",
      "  }",
      "  0",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.deepEqual(
      codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
      [],
      JSON.stringify(result.diagnostics),
    );
    const ran = await run(source);
    assert.equal(ran.ok, true, JSON.stringify(ran));
    assert.equal(ran.stdout, "none\n");
  });

  it("the font.rho bounds shape keeps its pair and flags only the sound single", () => {
    // `off as i64 + len as i64` is jointly load-bearing (removing both turns
    // the bounds sum into an i32 wrap-around bypass); `data.len() as i64` is
    // a sound single whose removal the compare's widening absorbs.
    const source = [
      "fn bounds(data: Array[byte], at: i32) -> i32 {",
      "  let off = 3;",
      "  let len = 4;",
      "  if off < 0 || len < 0 || off as i64 + len as i64 > data.len() as i64 {",
      "    return -1;",
      "  }",
      "  off + len",
      "}",
      "",
      "fn main() -> i32 {",
      "  bounds([1, 2, 3, 4, 5, 6], 0)",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const edits = hits[0]!.fix!.edits;
    assert.equal(source.slice(edits[0]!.start, edits[0]!.end), " as i64");
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("off as i64 + len as i64 > data.len()"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });

  it("a pair whose bare unification reaches the slot stays flagged (sound together)", () => {
    // `x as i64 + y as i64` over an i32 x and an i64 y: removing both leaves
    // the operator at i64 by exact widening, so both notes are sound.
    const source = [
      "fn add(x: i32, y: i64) -> i64 {",
      "  x as i64 + y as i64",
      "}",
      "",
      "fn main() -> i32 {",
      "  add(1, 2) as i32",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 2, JSON.stringify(result.diagnostics));
    const fixed = applyFixes(source, hits);
    assert.ok(fixed.includes("x + y"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    return instantiateRho(rerun.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      assert.equal(main(), 3);
    });
  });

  it("a cast whose sibling literal adapted to its width is not flagged", () => {
    // `len as i64 * 8`: the literal has no width of its own — it adapted to
    // i64 because the cast set the multiply's width, so removing the cast
    // re-types the multiply to i32 (a wrap the written form never runs).
    const unsound = [
      "fn bitLen(len: i32) -> i64 {",
      "  len as i64 * 8",
      "}",
      "",
      "fn main() -> i32 {",
      "  bitLen(3) as i32",
      "}",
    ].join("\n");
    const result = check(unsound, { lints: LINTS });
    assert.deepEqual(
      codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
      [],
      JSON.stringify(result.diagnostics),
    );
    // The suffixed literal owns its width: the flag is sound there, and the
    // fix keeps the operator at i64.
    const sound = [
      "fn bitLen(len: i32) -> i64 {",
      "  len as i64 * 8i64",
      "}",
      "",
      "fn main() -> i32 {",
      "  bitLen(3) as i32",
      "}",
    ].join("\n");
    const soundResult = check(sound, { lints: LINTS });
    const hits = codeHits(soundResult.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(soundResult.diagnostics));
    const fixed = applyFix(sound, hits[0]!);
    assert.ok(fixed.includes("len * 8i64"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });

  it("a shift's width-bearing left cast is not flagged; an identity cast is", () => {
    // `x as u64 << y` over a u32 x and an i32 y: removing the cast shifts in
    // i32 — the cast IS the shift's width, so the note would be a re-type.
    const unsound = [
      "fn widen(x: u32, y: i32) -> u64 {",
      "  x as u64 << y",
      "}",
      "",
      "fn main() -> i32 {",
      "  widen(3, 2) as i32",
      "}",
    ].join("\n");
    const result = check(unsound, { lints: LINTS });
    assert.deepEqual(
      codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
      [],
      JSON.stringify(result.diagnostics),
    );
    // An identity left cast re-derives identically: the flag is sound, and
    // the fix keeps the paren the grouping spelled.
    const sound = [
      "fn shift(w: u64, n: i32) -> u64 {",
      "  (w as u64) << n",
      "}",
      "",
      "fn main() -> i32 {",
      "  shift(8, 2) as i32",
      "}",
    ].join("\n");
    const soundResult = check(sound, { lints: LINTS });
    const hits = codeHits(soundResult.diagnostics, REDUNDANT_CAST_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(soundResult.diagnostics));
    const fixed = applyFix(sound, hits[0]!);
    assert.ok(fixed.includes("(w) << n"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });

  it("the synthesized range walk's i64 casts are not written casts and raise no W0004", () => {
    const source = [
      "fn main() -> i32 {",
      "  let mut s = 0;",
      "  for i in (0..4).rev() {",
      "    s += i;",
      "  }",
      "  for i in (0..6).step(2) {",
      "    s += i;",
      "  }",
      "  s",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(
      codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
      [],
      JSON.stringify(result.diagnostics),
    );
  });

  it("a driver importing a module that uses .step() and .rev() carries no 1:1 W0004", () => {
    const helper = [
      "pub fn walkRev(n: i32) -> i32 {",
      "  let mut s = 0;",
      "  for i in (0..n).rev() {",
      "    s += i;",
      "  }",
      "  s",
      "}",
      "",
      "pub fn walkStep(n: i32) -> i32 {",
      "  let mut s = 0;",
      "  for i in (0..n).step(2) {",
      "    s += i;",
      "  }",
      "  s",
      "}",
    ].join("\n");
    const driver = [
      'import "geom/util";',
      "",
      "fn main() -> i32 {",
      "  util.walkRev(4) + util.walkStep(6)",
      "}",
    ].join("\n");
    const result = check(driver, {
      lints: LINTS,
      path: "/work/main.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "geom", root: "/deps/geom" }] }],
      resolve: (candidate: string) => (candidate === "/deps/geom/util.rho" ? helper : null),
    });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(
      codeHits(result.diagnostics, REDUNDANT_CAST_LINT_CODE),
      [],
      JSON.stringify(result.diagnostics),
    );
  });

  it("the cast and the inserted widening lower identically and answer identically", async () => {
    // The lint's mechanical fix removes a written widening cast on the
    // promise that the language inserts the same widening where the value
    // flows — so the two spellings must lower to the same instruction
    // stream and answer the same at run time. (Their wasm bytes still
    // differ: the emitter embeds each trace frame's and the stack-trap
    // record's source offset, and the spellings occupy different text.
    // Only those coordinates move; the lowering site names this in prose.)
    // The pin strips the span metadata from the IR and compares the
    // instruction streams, then runs both spellings and compares answers,
    // over the widening sites (return, binding, argument, operator
    // operand, store) and the lattice's edges (i32→i64 at both extremes,
    // byte→i32 past the sign boundary, f32→f64).
    const strip = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(strip);
      if (value !== null && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (k === "span" || k === "site" || k === "declSpan") continue;
          out[k] = strip(v);
        }
        return out;
      }
      return typeof value === "bigint" ? String(value) : value;
    };
    const normalizedIr = (source: string): string => {
      const result = compile(source);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      return JSON.stringify(strip(result.ir!.funcs.map((f) => ({ name: f.name, body: f.body }))));
    };
    const answers = async (source: string): Promise<string> => {
      const result = compile(source);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice());
      return String((instance.exports.main as () => number | bigint)());
    };
    const sites: [string, (v: string) => { implicit: string; explicit: string }, string[]][] = [
      [
        "return",
        (v) => ({
          implicit: `fn f(x: i32) -> i64 { x }\nfn main() -> i64 { f(${v}) }`,
          explicit: `fn f(x: i32) -> i64 { x as i64 }\nfn main() -> i64 { f(${v}) }`,
        }),
        ["0", "2147483647", "-2147483648"],
      ],
      [
        "let",
        (v) => ({
          implicit: `fn f(x: i32) -> i64 { let y: i64 = x; y }\nfn main() -> i64 { f(${v}) }`,
          explicit: `fn f(x: i32) -> i64 { let y: i64 = x as i64; y }\nfn main() -> i64 { f(${v}) }`,
        }),
        ["7", "-5"],
      ],
      [
        "argument",
        (v) => ({
          implicit: `fn g(y: i64) -> i64 { y }\nfn f(x: i32) -> i64 { g(x) }\nfn main() -> i64 { f(${v}) }`,
          explicit: `fn g(y: i64) -> i64 { y }\nfn f(x: i32) -> i64 { g(x as i64) }\nfn main() -> i64 { f(${v}) }`,
        }),
        ["2147483647", "-2147483648"],
      ],
      [
        "operand",
        (v) => ({
          implicit: `fn f(x: i32) -> i64 { x + 1i64 }\nfn main() -> i64 { f(${v}) }`,
          explicit: `fn f(x: i32) -> i64 { x as i64 + 1i64 }\nfn main() -> i64 { f(${v}) }`,
        }),
        ["2147483647", "-2147483648"],
      ],
      [
        "store",
        (v) => ({
          implicit: `fn f(x: i32) -> i64 { let mut y: i64 = 0i64; y = x; y }\nfn main() -> i64 { f(${v}) }`,
          explicit: `fn f(x: i32) -> i64 { let mut y: i64 = 0i64; y = x as i64; y }\nfn main() -> i64 { f(${v}) }`,
        }),
        ["-1"],
      ],
      [
        "byte widen",
        (v) => ({
          implicit: `fn f(b: byte) -> i32 { b }\nfn main() -> i32 { f(${v}) }`,
          explicit: `fn f(b: byte) -> i32 { b as i32 }\nfn main() -> i32 { f(${v}) }`,
        }),
        ["0byte", "200byte", "255byte"],
      ],
      [
        "f32 widen",
        (v) => ({
          implicit: `fn f(s: f32) -> f64 { s }\nfn main() -> i32 { let d = f(${v}); if d != d { 2 } else if d > 0.0 { 1 } else { 3 } }`,
          explicit: `fn f(s: f32) -> f64 { s as f64 }\nfn main() -> i32 { let d = f(${v}); if d != d { 2 } else if d > 0.0 { 1 } else { 3 } }`,
        }),
        ["1.5f32", "-2.25f32"],
      ],
    ];
    for (const [name, site, values] of sites) {
      for (const v of values) {
        const { implicit, explicit } = site(v);
        assert.equal(normalizedIr(implicit), normalizedIr(explicit), `${name} @ ${v}: the instruction streams must match`);
        assert.equal(await answers(implicit), await answers(explicit), `${name} @ ${v}: the answers must match`);
      }
    }
  });
});

/** A minimal Option-carrying fn, for the W0013 shapes below. */
const optionSource = (body: string): string =>
  [
    "fn take(v: i32) -> Option[i32] {",
    "  if v > 0 { Some(v) } else { None }",
    "}",
    "",
    "fn main() -> i32 {",
    body,
    "}",
  ].join("\n");

describe("W0013 manual-unwrap-or", () => {
  it("the exact two-arm shape warns once and the fix compiles, runs and answers the same value", async () => {
    const source = optionSource([
      "  let v = match take(3) {",
      "    Some(x) => x,",
      "    None => 0,",
      "  };",
      "  v",
    ].join("\n"));
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.includes("spells the builtin 'unwrapOr' by hand"), hits[0]!.message);
    assert.ok(hits[0]!.message.includes("'rho lint --fix' rewrites it"), hits[0]!.message);
    const edits = hits[0]!.fix!.edits;
    assert.equal(edits.length, 1, JSON.stringify(edits));
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("take(3).unwrapOr(0);"), fixed);
    assert.ok(!fixed.includes("match take(3)"), fixed);
    // The rewritten program compiles, runs, and answers the same sum.
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    return instantiateRho(rerun.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      const live = instance.exports.__rho_live_objects as () => number;
      assert.equal(main(), 3, "the Some payload survives the rewrite");
      assert.equal(live(), 0);
    });
  });

  it("no ignore directive exists for W0013 either: the warning and its fix stand", () => {
    const source = optionSource(
      [
        "  // rho-lint-ignore W0013: the match form is deliberate here",
        "  let v = match take(3) {",
        "    Some(x) => x,",
        "    None => 0,",
        "  };",
        "  v",
      ].join("\n"),
    );
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.fix !== undefined, "the mechanical rewrite still stands");
  });

  it("the bare spelling and the Result twin both fire, either arm order", () => {
    const shapes = [
      // bare variants, carrying arm second
      optionSource(["  let v = match take(0) { None => 7, Some(x) => x };", "  v"].join("\n")),
      // the Result twin, qualified, Err first, negative-literal fallback
      [
        "fn g() -> Result[i32, string] { Err(\"x\") }",
        "",
        "fn main() -> i32 {",
        "  let a = match g() {",
        "    Err(_) => -1,",
        "    Ok(v) => v,",
        "  };",
        "  a",
        "}",
      ].join("\n"),
    ];
    for (const source of shapes) {
      const result = check(source, { lints: LINTS });
      const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
      assert.equal(hits.length, 1, JSON.stringify([source, result.diagnostics]));
      assert.ok(hits[0]!.fix !== undefined, JSON.stringify(hits[0]));
    }
  });

  it("a loose scrutinee takes the grouping fix, and it compiles", () => {
    const source = optionSource([
      "  let b = true;",
      "  let v = match if b { take(1) } else { take(2) } { Some(x) => x, None => 4 };",
      "  v",
    ].join("\n"));
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("(if b { take(1) } else { take(2) }).unwrapOr(4);"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });

  it("a parenthesized scrutinee's fix keeps the call spelling", () => {
    const source = optionSource([
      "  let o = take(5);",
      "  let v = match (o) { Some(x) => x, None => 0 };",
      "  v",
    ].join("\n"));
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("o.unwrapOr(0);"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });

  const silent = (label: string, source: string): void => {
    it(`${label} stays silent (the false-positive fixture)`, () => {
      const result = check(source, { lints: LINTS });
      assert.deepEqual(
        codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE),
        [],
        JSON.stringify(result.diagnostics),
      );
    });
  };

  silent(
    "a call fallback (the method evaluates it eagerly — the match did not)",
    optionSource(["  let v = match take(1) { Some(x) => x, None => expensive() };", "  v"].join("\n"))
      .replace("fn main() -> i32 {", "fn expensive() -> i32 { 9 }\n\nfn main() -> i32 {"),
  );

  silent(
    "a block fallback with a return (the early-exit shape)",
    [
      "fn g() -> Result[i32, i32] { Ok(1) }",
      "",
      "fn main() -> i32 {",
      "  let v = match g() { Ok(x) => x, Err(_) => { return 2; } };",
      "  v",
      "}",
    ].join("\n"),
  );

  silent(
    "arithmetic fallback (the debug build's overflow trap would move)",
    optionSource(["  let n = 3;", "  let v = match take(1) { Some(x) => x, None => n * 2 };", "  v"].join("\n")),
  );

  silent(
    "an index fallback (bounds-checked, can trap)",
    optionSource([
      "  let xs: Array[i32] = [1, 2];",
      "  let v = match take(1) { Some(x) => x, None => xs[0] };",
      "  v",
    ].join("\n")),
  );

  silent(
    "a guard on the carrying arm",
    [
      "fn take(v: i32) -> Option[i32] {",
      "  if v > 0 { Some(v) } else { None }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let v = match take(2) {",
      "    Some(x) if x > 1 => x,",
      "    Some(x) => 0 - x,",
      "    None => 0,",
      "  };",
      "  v",
      "}",
    ].join("\n"),
  );

  silent(
    "a third arm",
    optionSource(["  let v = match take(1) { Some(x) => x, None => 0, _ => 5 };", "  v"].join("\n")),
  );

  silent(
    "an Err(e) payload the fallback names",
    [
      "fn g() -> Result[i32, i32] { Ok(1) }",
      "",
      "fn main() -> i32 {",
      "  let v = match g() { Ok(x) => x, Err(e) => e };",
      "  v",
      "}",
    ].join("\n"),
  );

  silent(
    "a user enum with Some/None-spelled variants (unwrapOr does not exist there)",
    [
      "enum Fetch { Some(i32), None }",
      "fn f() -> Fetch { Fetch.Some(1) }",
      "fn main() -> i32 {",
      "  let v = match f() { Fetch.Some(x) => x, Fetch.None => 0 };",
      "  v",
      "}",
    ].join("\n"),
  );

  silent(
    "a guard on the absent arm, Err-first order (the shape needs both arms unguarded)",
    [
      "fn g() -> Result[i32, i32] { Ok(1) }",
      "",
      "fn main() -> i32 {",
      "  let v = match g() { Err(e) if e > 0 => 0 - e, Ok(x) => x };",
      "  v",
      "}",
    ].join("\n"),
  );

  silent(
    "a nested match in the carrying arm (the arm does not answer the binding bare)",
    optionSource([
      "  let v = match take(1) { Some(x) => match x { 0 => 5, _ => x }, None => 0 };",
      "  v",
    ].join("\n")),
  );

  it("a tuple payload and a tuple fallback fire, and the fix compiles, runs and leaks nothing", () => {
    // A tuple of plain values is a plain value the rewrite may spell: the
    // fallback's eager evaluation costs nothing observable, and the fix
    // carries the tuple's parens verbatim.
    const source = [
      "fn pair() -> Option[(i32, i32)] {",
      "  Some((1, 2))",
      "}",
      "",
      "fn main() -> i32 {",
      "  let p = match pair() { Some(t) => t, None => (0, 0) };",
      "  p.0 * 10 + p.1",
      "}",
    ].join("\n");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("pair().unwrapOr((0, 0));"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    return instantiateRho(rerun.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      const live = instance.exports.__rho_live_objects as () => number;
      assert.equal(main(), 12, "the tuple fallback rides the rewrite");
      assert.equal(live(), 0);
    });
  });

  it("a comment outside the two kept regions keeps the warning and drops the fix", () => {
    const source = optionSource([
      "  let v = match take(3) {",
      "    Some(x) => x, /* which arm wins */",
      "    None => 0,",
      "  };",
      "  v",
    ].join("\n"));
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.fix, undefined, "a comment is never deleted text");
    assert.ok(hits[0]!.message.includes("keeps the mechanical rewrite off"), hits[0]!.message);
  });

  it("a comment trailing the fallback literal is deleted text and drops the fix too", () => {
    // The fallback's span covers `0` alone: the comment sits between the
    // span and the comma, inside the region the rewrite deletes — the same
    // never-lose-a-comment law, one token further right.
    const source = optionSource([
      "  let v = match take(3) {",
      "    Some(x) => x,",
      "    None => 0 /* the floor */,",
      "  };",
      "  v",
    ].join("\n"));
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.fix, undefined, JSON.stringify(hits[0]));
  });

  it("a comment inside the scrutinee's own text is kept text and the fix stands", () => {
    const source = optionSource([
      "  let v = match take(/* the seed */ 3) {",
      "    Some(x) => x,",
      "    None => 0,",
      "  };",
      "  v",
    ].join("\n"));
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, UNWRAP_OR_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("take(/* the seed */ 3).unwrapOr(0);"), fixed);
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
  });
});
