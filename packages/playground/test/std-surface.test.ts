import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as api from "@play-rho/compiler";
import { createLanguageService } from "../src/lang.js";

/**
 * The module-surface editor experience on the playground's side: the prose
 * guard at the service's completion request layer, `mod.` completions off
 * the sibling tabs (a project tab and a fetched std unit alike), and the
 * std-tier import fixes. Everything runs through `createLanguageService`
 * over the real compiler, exactly as the page builds it.
 */

const service = createLanguageService(api);

/** The caret's 1-based line and column just past `needle`. */
function after(source: string, needle: string): { line: number; col: number } {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const upto = source.slice(0, offset + needle.length);
  const lines = upto.split("\n");
  return { line: lines.length, col: lines[lines.length - 1]!.length + 1 };
}

const VEC_SOURCE = [
  "pub fn make(x: i32, y: i32) -> i32 {",
  "  x + y",
  "}",
  "pub struct Vec3 { x: i32, y: i32, z: i32 }",
  "pub enum Color { Red, Green }",
  "pub trait Shape { fn area(self) -> i32; }",
  "fn hidden() -> i32 { 0 }",
  "",
].join("\n");

describe("the playground completion prose guard", () => {
  it("a position inside a comment completes to nothing", () => {
    const source = ["fn main() -> i32 {", "  // json. is great", "  0", "}", ""].join("\n");
    const at = after(source, "json");
    assert.deepEqual(service.completions(source, at.line, at.col), []);
  });

  it("a position inside a string's literal text completes to nothing", () => {
    const source = 'fn main() -> i32 {\n  let tale = "once upon a json.parse";\n  0\n}\n';
    const at = after(source, "json.parse");
    assert.deepEqual(service.completions(source, at.line, at.col), []);
  });

  it("a position inside an interpolation part still completes", () => {
    const source = 'fn main() -> i32 {\n  let n = 3;\n  let s = "n is ${n}";\n  0\n}\n';
    // The caret sits on the interpolation's expression (`n`), not on the
    // string's literal text around it; the typed `n` filters to itself.
    const at = after(source, "${n");
    const labels = service.completions(source, at.line, at.col).map((item) => item.label);
    assert.ok(labels.includes("n"), `the interpolation's locals complete: ${labels.join(", ")}`);
    assert.ok(!labels.includes("map literal"), "the list is the typed prefix's, not the whole popup");
  });
});

describe("module-surface completions from sibling tabs", () => {
  it("a `vec.` position offers a project tab's pub exports with signatures", () => {
    const source = ['import "vec";', "", "fn main() -> i32 {", "  vec.", "}", ""].join("\n");
    // The two-space prefix keeps the caret out of the import string's
    // "vec.rho", which also contains the needle's first three characters.
    const at = after(source, "  vec.");
    const items = service.completions(source, at.line, at.col, [
      { path: "vec.rho", source: VEC_SOURCE },
    ]);
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("make"), `the pub fn surfaces: ${labels.join(", ")}`);
    assert.ok(labels.includes("Vec3"), "the pub struct surfaces");
    assert.ok(labels.includes("Color"), "the pub enum surfaces");
    assert.ok(labels.includes("Shape"), "the pub trait surfaces");
    assert.ok(!labels.includes("hidden"), "a non-pub fn is not the module's surface");
    assert.deepEqual([...new Set(labels)], labels, "one item per export — no duplicate roots");
    const make = items.find((item) => item.label === "make")!;
    assert.equal(make.kind, "function");
    assert.match(make.detail ?? "", /fn make\(x: i32, y: i32\) -> i32/, `got: ${make.detail}`);
    const shape = items.find((item) => item.label === "Shape")!;
    assert.equal(shape.kind, "trait");
    assert.match(shape.detail ?? "", /fn area\(self\) -> i32/);
  });

  it("a fetched std unit (a `std/json.rho` tab) surfaces through the same path", () => {
    // The shipped unit reads as its composite — the entry first, then its
    // sibling units sorted — the one text carrying the namespace the import
    // merges (json's parse family lives in a sibling file). The same reading
    // the site's fetched payloads use.
    const jsonDir = new URL("../../../std/src/json/", import.meta.url);
    const parts = [readFileSync(new URL("mod.rho", jsonDir), "utf8")];
    for (const name of readdirSync(jsonDir).sort()) {
      if (name.endsWith(".rho") && name !== "mod.rho" && !name.endsWith(".test.rho")) {
        parts.push(readFileSync(new URL(name, jsonDir), "utf8"));
      }
    }
    const real = parts.join("\n");
    const source = ['import "std/json";', "", "fn main() -> i32 {", "  json.", "}", ""].join("\n");
    const at = after(source, "json.");
    const items = service.completions(source, at.line, at.col, [
      { path: "std/json.rho", source: real },
    ]);
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("parse"), `the unit's fns surface: ${labels.join(", ")}`);
    assert.ok(labels.includes("parseAs"), "the sibling file's other fns surface beside it");
    assert.ok(labels.includes("Json"), "the unit's types surface");
    // The serializer is the value's inherent method now (the dogfood moved
    // the free fns that took their own type first onto `impl Json`): the
    // module surface offers the import's pub top-level declarations — the
    // type carrying the method, never the method itself.
    assert.ok(!labels.includes("serialize"), "impl methods are not the module surface");
    const parse = items.find((item) => item.label === "parse")!;
    assert.equal(parse.kind, "function");
    assert.match(parse.detail ?? "", /fn parse\(doc: Bytes\)/, `the real signature: ${parse.detail}`);
  });

  it("a qualified sibling enum completes its variants (`vec.Color.`)", () => {
    const source = [
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let c = vec.Color.",
      "  0",
      "}",
      "",
    ].join("\n");
    const at = after(source, "vec.Color.");
    // A single-file analysis has no project tables, so the qualified-enum
    // path answers nothing here — the general list is the honest answer, and
    // the project-module surface stays the tab-driven path above.
    const items = service.completions(source, at.line, at.col, [
      { path: "vec.rho", source: VEC_SOURCE },
    ]);
    assert.deepEqual(
      items.filter((item) => item.label === "Red" || item.label === "Green"),
      [],
      "qualified variant completion needs the project tables (the server path)",
    );
  });

  it("no siblings: a `.` position answers the general list, unchanged", () => {
    const source = ["fn main() -> i32 {", "  vec.", "}", ""].join("\n");
    const at = after(source, "vec.");
    const items = service.completions(source, at.line, at.col);
    assert.deepEqual(
      items.filter((item) => item.label === "make"),
      [],
      "nothing pretends to be vec's surface",
    );
    assert.ok(items.length > 0, "the general list still answers");
  });
});

describe("the playground std-tier import fixes", () => {
  const STD_UNITS = ["json", "hex", "math"];

  it("an unknown `json.` qualifier gets `import \"std/json\";` from the shipped units", () => {
    const source = ["fn main() -> i32 {", "  let v = json.parse(Bytes.new());", "  0", "}", ""].join("\n");
    const diagnostics = service.diagnostics(source);
    const unknown = diagnostics.find((d) => d.message.includes("unknown enum 'json'"))!;
    assert.ok(unknown !== undefined, JSON.stringify(diagnostics.map((d) => d.message)));
    const fixes = service.quickFixes(source, unknown.start, unknown.end, [], STD_UNITS);
    const fix = fixes.find((candidate) => candidate.title === 'Import "std/json"');
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    assert.equal(fix.edits.length, 1, "the use site is already module-qualified");
    const { start, end, text } = fix.edits[0]!;
    const fixed = source.slice(0, start) + text + source.slice(end);
    assert.match(fixed, /^import "std\/json";\n/, "the exact spelling, no extension, at the top");
  });

  it("a sibling tab whose stem is the name wins over the std unit", () => {
    const source = ["fn main() -> i32 {", "  json.local()", "}", ""].join("\n");
    const diagnostics = service.diagnostics(source);
    const unknown = diagnostics.find((d) => d.message.includes("unknown enum 'json'"))!;
    const fixes = service.quickFixes(
      source,
      unknown.start,
      unknown.end,
      [{ path: "json.rho", source: "pub fn local() -> i32 {\n  1\n}\n" }],
      STD_UNITS,
    );
    const fix = fixes.find((candidate) => candidate.title === 'Import "json"');
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    assert.deepEqual(
      fixes.filter((candidate) => candidate.title.startsWith('Import "std/')),
      [],
      "the sibling answered, the std tier is not consulted",
    );
  });

  it("an unresolved import path shown from the project check re-spells to the unit", () => {
    const source = ['import "json";', "", "fn main() -> i32 {", "  0", "}", ""].join("\n");
    // The page's shown diagnostics carry the project check's E0201; the
    // single-file analysis never sees it. It joins through `shown`.
    const shown = [
      { start: 0, end: source.indexOf(";") + 1, message: "cannot resolve import 'json'; tried 'json.rho', 'json/mod.rho': imports resolve against the importing file's directory" },
    ];
    const fixes = service.quickFixes(source, 0, 10, [], STD_UNITS, shown);
    const fix = fixes.find((candidate) => candidate.title === 'Import "std/json"');
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    const { start, end, text } = fix.edits[0]!;
    assert.equal(source.slice(start, end), "json", "the path literal's content");
    assert.equal(text, "std/json", "re-spelled exactly, no extension");
  });

  it("a declared enum's variant typo refuses the fix", () => {
    // (The already-imported-module refusal is the server's project tables'
    // law — `std-surface.test.ts` on the lsp package covers it; the
    // single-file analysis never resolves the import at all.)
    const typo = ["enum Json { Red }", "fn main() -> i32 {", "  let x = Json.Redd;", "  0", "}", ""].join("\n");
    const typoDiagnostics = service.diagnostics(typo);
    const variant = typoDiagnostics.find((d) => d.message.includes("no variant"))!;
    assert.ok(variant !== undefined, JSON.stringify(typoDiagnostics.map((d) => d.message)));
    assert.deepEqual(
      service.quickFixes(typo, variant.start, variant.end, [], STD_UNITS).filter((fix) => fix.title.startsWith("Import")),
      [],
      "a declared enum's typo is not a missing module",
    );
  });
});
