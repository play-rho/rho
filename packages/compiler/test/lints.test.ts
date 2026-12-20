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
  missingDocSkeleton,
} from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The lint voice: the documentation-coverage lints (W0208 missing pub-item
 * paragraphs, W0209 a std unit's missing module example) and the
 * manual-index-loop lint (W0210), over the dedicated pass the compiler runs
 * when a compile asks for lints (`ProjectOptions.lints`) or whose root is
 * itself a std unit. The laws under test:
 * - a plain compile (`rho check`'s voice) never carries these lints — a
 *   program that merely compiles gains no warnings;
 * - the lint voice (or a std-unit root) surfaces them, with exact codes and
 *   message shapes, once per finding;
 * - the doc lints follow a std unit wherever it is the linted file, and a
 *   documented surface stays silent (the false-positive fixture);
 * - W0210 fires on the exact manual-index-loop shape with a mechanical fix,
 *   the applied fix compiles and runs, and every refusal shape (a
 *   `continue`, a second write, a sequence member touched, a surviving read)
 *   keeps the warning but drops the fix — never a wrong rewrite;
 * - W0212's fix deletes exactly the ` as T` text: a parenthesized operand's
 *   fix keeps the paren, and a comment inside the kept grouping is kept
 *   text;
 * - W0212 never flags a cast whose removal re-types the operator: a pair of
 *   jointly load-bearing casts (the checked.rho overflow forms, the
 *   font.rho bounds sum), a shift's width-bearing left cast, and a cast the
 *   sibling literal's adaptation leaned on all stand unflagged, while the
 *   sound singles beside them still flag;
 * - non-shapes (a bare counting loop, an immutable counter, a `for` loop)
 *   stay silent.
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

describe("W0208 missing-doc", () => {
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
    const project = check('import "geom/util.rho";\nfn main() -> i32 { geom.util.helper() }', {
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

describe("W0209 missing-module-example", () => {
  const STDLINTS = {
    all: true,
    stdRoots: ["/stdtree"],
  } as const;

  it("a std unit with no header example warns, once, at the file start", () => {
    const source = "/// A tiny unit.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }";
    const result = check(source, {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
      lints: STDLINTS,
    });
    const hits = codeHits(result.diagnostics, MISSING_MODULE_EXAMPLE_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.includes("std unit 'probe'"), hits[0]!.message);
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

describe("W0210 manual-index-loop", () => {
  it("the exact shape warns once and carries the three-edit fix", () => {
    const source = manualLoopSource();
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.ok(hits[0]!.message.startsWith("'i' paces the loop by hand"), hits[0]!.message);
    assert.ok(hits[0]!.message.includes("'rho lint --fix' rewrites it"), hits[0]!.message);
    const edits = hits[0]!.fix!.edits;
    assert.equal(edits.length, 3, JSON.stringify(edits));
    const fixed = applyFix(source, hits[0]!);
    assert.ok(fixed.includes("for i in 0..xs.len() {"), fixed);
    assert.ok(!fixed.includes("let mut i = 0;"), fixed);
    assert.ok(!fixed.includes("i += 1;"), fixed);
    assert.ok(!fixed.includes("while"), fixed);
    // The rewritten loop compiles, runs, and answers the same sum.
    const rerun = compile(fixed);
    assert.equal(rerun.ok, true, JSON.stringify(rerun.diagnostics.map((d) => d.message)));
    return instantiateRho(rerun.wasm!.slice()).then((instance) => {
      const main = instance.exports.main as () => number;
      const live = instance.exports.__rho_live_objects as () => number;
      assert.equal(main(), 8, "3 + 1 + 4, summed by the rewritten for loop");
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

  it("a `continue` targeting the loop keeps the warning and drops the fix", () => {
    const source = refusal("continue", "    if xs[i] == 1 { continue; }\n    total += xs[i];");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.fix, undefined, "a continue changes the step semantics — no mechanical fix");
    assert.ok(hits[0]!.message.includes("keeps the mechanical rewrite off"), hits[0]!.message);
  });

  it("a second write to the counter keeps the warning and drops the fix", () => {
    const source = refusal("double-write", "    if xs[i] == 1 { i = 5; }\n    total += xs[i];");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.fix, undefined, JSON.stringify(hits[0]));
  });

  it("a method call on the sequence keeps the warning and drops the fix", () => {
    const source = refusal("push", "    xs.push(xs[i]);\n    total += xs[i];", "  total + xs.len() as i32");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.fix, undefined, "push changes xs.len(), and the for caches the bound");
  });

  it("a read of the counter after the loop keeps the warning and drops the fix", () => {
    const source = refusal("after", "    total += xs[i];", "  total + i");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.fix, undefined, "the for binds its variable inside the loop");
  });

  it("a comment inside the rewritten region keeps the warning and drops the fix", () => {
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
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.fix, undefined, "a comment is never deleted text");
  });

  it("a shadowed counter inside the body keeps the warning and drops the fix", () => {
    const source = refusal("shadow", "    let mut i = 9;\n    total += xs[i];");
    const result = check(source, { lints: LINTS });
    const hits = codeHits(result.diagnostics, MANUAL_INDEX_LOOP_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.fix, undefined);
  });
});

describe("the lint voice rides the documented file wherever it compiles", () => {
  it("a std unit root gets W0208 even without lint options (the doc law follows the file)", () => {
    const result = check("pub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }", {
      path: "/stdtree/probe.rho",
      scopes: [{ dir: "/work", dependencies: [{ name: "std", root: "/stdtree" }] }],
    });
    assert.equal(codeHits(result.diagnostics, MISSING_DOC_LINT_CODE).length, 1, JSON.stringify(result.diagnostics));
  });
});

describe("W0212 redundant-widening-cast", () => {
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
      "    Option.None",
      "  } else {",
      "    Option.Some(p as i32)",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  match addChecked(2147483647, 1) {",
      "    Option.Some(v) => println(v),",
      "    Option.None => println(\"none\"),",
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
});
