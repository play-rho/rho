import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { createLanguageService } from "../src/lang.js";
import { checkProjectProgram } from "../src/project.js";
import { applyQuickFix, fixToggleLabel, type SiblingSource } from "../src/fixes.js";

/** A language service over the real compiler, like the site page builds one. */
const service = createLanguageService(api);

describe("createLanguageService quickFixes", () => {
  it("a list a non-generic callee cannot take gets a fix deleting the bracket group", () => {
    const source = "fn fib(n: i32) -> i32 {\n  n\n}\n\nfn main() -> i32 {\n  fib[i32](5)\n}\n";
    const diagnostics = service.diagnostics(source);
    const hint = diagnostics.find((d) => d.message.includes("explicit type argument"))!;
    assert.ok(hint !== undefined);
    const fixes = service.quickFixes(source, hint.start, hint.end);
    const fix = fixes.find((candidate) => candidate.title.includes("Remove explicit type arguments"))!;
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    assert.equal(fix.edits.length, 1);
    const { start, end, text } = fix.edits[0]!;
    const fixed = source.slice(0, start) + text + source.slice(end);
    assert.ok(fixed.includes("fib(5)"), `the call stays: ${JSON.stringify(fixed)}`);
    assert.ok(!fixed.includes("[i32]"), "the type arguments are gone");
    assert.deepEqual(api.check(fixed).diagnostics.map((d) => d.message), [], "the fix compiles");
  });

  it("an unknown name with one close candidate renames to it", () => {
    const source = "fn main() -> i32 {\n  let valu = 1;\n  value\n}\n";
    const diagnostics = service.diagnostics(source);
    const unknown = diagnostics.find((d) => d.message.includes("undefined variable 'value'"))!;
    assert.ok(unknown !== undefined);
    const fixes = service.quickFixes(source, unknown.start, unknown.end);
    const fix = fixes.find((candidate) => candidate.title === "Did you mean 'valu'?")!;
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    const { start, end, text } = fix.edits[0]!;
    assert.equal(source.slice(start, end), "value");
    assert.equal(text, "valu");
  });

  it("a naming warning offers the rename to the suggested spelling, references included", () => {
    // The same action the server offers, through the same engine
    // (`quickFixesOf` -> the shared `quickFixesFor`): the warning's
    // `(write '...')` clause becomes a rename of the declaration and every
    // reference, and the applied program re-checks without the warning.
    const source = "fn bad_name(n: i32) -> i32 {\n  return n;\n}\n\nfn main() -> i32 {\n  bad_name(1)\n}\n";
    const diagnostics = service.diagnostics(source);
    const warning = diagnostics.find((d) => d.code === "W0201")!;
    assert.ok(warning !== undefined, JSON.stringify(diagnostics.map((d) => d.message)));
    const fixes = service.quickFixes(source, warning.start, warning.end);
    const fix = fixes.find((candidate) => candidate.title === "Rename to 'badName'");
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    assert.equal(fix.edits.length, 2, "the declaration and the call site");
    let fixed = source;
    for (const { start, end, text } of [...fix.edits].sort((a, b) => b.start - a.start)) {
      fixed = fixed.slice(0, start) + text + fixed.slice(end);
    }
    assert.ok(fixed.includes("fn badName(n: i32) -> i32 {"), `the declaration renames: ${JSON.stringify(fixed)}`);
    assert.ok(fixed.includes("badName(1)"), "the call renames");
    assert.deepEqual(
      api.check(fixed).diagnostics.map((d) => d.message),
      [],
      "the renamed program compiles clean",
    );
  });

  it("a naming fix whose target already names a declaration refuses, like the server's", () => {
    const source = "fn bad_name() -> i32 { 1 }\nfn badName() -> i32 { 2 }\nfn main() -> i32 {\n  bad_name() + badName()\n}\n";
    const diagnostics = service.diagnostics(source);
    const warning = diagnostics.find((d) => d.code === "W0201")!;
    assert.ok(warning !== undefined);
    const fixes = service.quickFixes(source, warning.start, warning.end);
    assert.deepEqual(
      fixes.filter((fix) => fix.title.startsWith("Rename to")),
      [],
      "a duplicate definition is not a mechanical fix, in the playground either",
    );
  });

  it("an unknown name exactly one sibling pub-exports gets the import and the qualified use", () => {
    const source = "fn main() -> i32 {\n  let n = triple(3);\n  n\n}\n";
    const diagnostics = service.diagnostics(source);
    const unknown = diagnostics.find((d) => d.message.includes("undefined function 'triple'"))!;
    assert.ok(unknown !== undefined);
    const siblings: SiblingSource[] = [{ path: "vec.rho", source: "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n" }];
    const fixes = service.quickFixes(source, unknown.start, unknown.end, siblings);
    const fix = fixes.find((candidate) => candidate.title === 'Import "vec.rho"')!;
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    // Two edits, ascending: the import line at the top, then the use spelled
    // through the module — the import alone leaves the name unreachable.
    assert.equal(fix.edits.length, 2);
    let fixed = source;
    for (const { start, end, text } of [...fix.edits].sort((a, b) => b.start - a.start)) {
      fixed = fixed.slice(0, start) + text + fixed.slice(end);
    }
    assert.equal(fixed, 'import "vec.rho";\nfn main() -> i32 {\n  let n = vec::triple(3);\n  n\n}\n');
    // The repaired project compiles: the single-file check rejects imports by
    // design, so the proof goes through the project check the tabs drive.
    const outcome = checkProjectProgram(api, {
      files: new Map([
        ["main.rho", fixed],
        ["vec.rho", siblings[0]!.source],
      ]),
      main: "main.rho",
    });
    assert.deepEqual(
      outcome.main.map((d) => d.message),
      [],
      "the repaired program compiles across the tabs",
    );
  });

  it("the import fix keeps a collection literal argument intact through the rewrite", () => {
    // The qualified-use edit must not disturb the argument list: a map
    // literal inside the call survives the `vec::` prefix rewrite verbatim,
    // and the repaired project compiles (the literal's own typing rides the
    // imported fn's parameter).
    const source = 'fn main() -> i32 {\n  let total = weigh({"a": 1, "b": 2});\n  total\n}\n';
    const diagnostics = service.diagnostics(source);
    const unknown = diagnostics.find((d) => d.message.includes("undefined function 'weigh'"))!;
    assert.ok(unknown !== undefined);
    const siblings: SiblingSource[] = [
      { path: "vec.rho", source: "pub fn weigh(m: Map[string, i32]) -> i32 {\n  m.len()\n}\n" },
    ];
    const fixes = service.quickFixes(source, unknown.start, unknown.end, siblings);
    const fix = fixes.find((candidate) => candidate.title === 'Import "vec.rho"')!;
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    let fixed = source;
    for (const { start, end, text } of [...fix.edits].sort((a, b) => b.start - a.start)) {
      fixed = fixed.slice(0, start) + text + fixed.slice(end);
    }
    assert.equal(
      fixed,
      'import "vec.rho";\nfn main() -> i32 {\n  let total = vec::weigh({"a": 1, "b": 2});\n  total\n}\n',
    );
    const outcome = checkProjectProgram(api, {
      files: new Map([["main.rho", fixed], ["vec.rho", siblings[0]!.source]]),
      main: "main.rho",
    });
    assert.deepEqual(outcome.main.map((d) => d.message), [], "the repaired program compiles");
  });

  it("two sibling exporters refuse the import fix, a guess is not mechanical", () => {
    const source = "fn main() -> i32 {\n  triple(3)\n}\n";
    const unknown = service.diagnostics(source).find((d) => d.message.includes("undefined function 'triple'"))!;
    const siblings: SiblingSource[] = [
      { path: "a.rho", source: "pub fn triple(n: i32) -> i32 {\n  n\n}\n" },
      { path: "b.rho", source: "pub fn triple(n: i32) -> i32 {\n  n + 1\n}\n" },
    ];
    const fixes = service.quickFixes(source, unknown.start, unknown.end, siblings);
    assert.deepEqual(
      fixes.filter((fix) => fix.title.startsWith("Import")),
      [],
    );
  });

  it("a range over a trait impl with gaps gets the implement-the-missing-methods action", () => {
    const source = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "  fn name(self) -> string;",
      "  fn draw(self) -> i32;",
      "}",
      "",
      "struct Point {",
      "  x: i32,",
      "}",
      "",
      "impl Draw for Point {",
      "  fn draw(self) -> i32 {",
      "    self.x",
      "  }",
      "}",
      "",
    ].join("\n");
    const implAt = source.indexOf("impl Draw for Point");
    const fixes = service.quickFixes(source, implAt, implAt + 12);
    const fix = fixes.find((candidate) => candidate.title.includes("Implement the 2 missing Draw methods"))!;
    assert.ok(fix !== undefined, JSON.stringify(fixes.map((f) => f.title)));
    const { start, end, text } = fix.edits[0]!;
    assert.equal(start, end, "the action is an insertion");
    const fixed = source.slice(0, start) + text + source.slice(end);
    assert.ok(fixed.indexOf("fn area") < fixed.indexOf("fn name"), "trait order");
    assert.ok(fixed.indexOf("fn name") < fixed.indexOf("fn draw"), "ahead of the existing method");
    // Already in the formatter's shape, and it compiles: `0` for i32, `""`
    // for string.
    assert.equal(api.formatResult(fixed).text, fixed, "formatter-clean");
    assert.deepEqual(api.check(fixed).diagnostics.map((d) => d.message), []);
  });

  it("the implement-the-missing-methods action sorts first among the quick fixes", () => {
    // One impl missing `area`, and a typed call a non-generic fn cannot take
    // inside a body the strip's range covers: the button list shows the impl
    // fix on top — it is the reason the caret is inside the impl at all.
    // The typed call lives in an inherent impl method: a trait impl carries
    // only its trait's requirements (the checker refuses an extra member,
    // E0222), so the second diagnostic's body checks there.
    const source = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "struct Point {",
      "  x: i32,",
      "}",
      "",
      "impl Draw for Point {",
      "}",
      "",
      "impl Point {",
      "  fn draw(self) -> i32 {",
      "    fib[i32](self.x)",
      "  }",
      "}",
      "",
      "fn fib(n: i32) -> i32 {",
      "  n",
      "}",
      "",
    ].join("\n");
    const implStart = source.indexOf("impl Draw for Point");
    // The range spans both impl blocks: the trait impl the insert fix
    // targets, and the inherent impl whose body carries the turbofish
    // diagnostic.
    const rangeEnd = source.indexOf("\n}", source.indexOf("impl Point")) + 1;
    const fixes = service.quickFixes(source, implStart, rangeEnd);
    assert.ok(fixes.length >= 2, JSON.stringify(fixes.map((f) => f.title)));
    assert.ok(
      fixes[0]!.title.startsWith("Implement the 1 missing Draw method"),
      `the implement fix is first: ${JSON.stringify(fixes.map((f) => f.title))}`,
    );
    assert.ok(
      fixes.slice(1).some((fix) => fix.title.startsWith("Remove explicit type arguments")),
      "the turbofish fix is still answered, behind the impl fix",
    );
  });
});

describe("service completions carry snippet templates", () => {
  it("the brace-bearing keywords complete as snippets, plain ones as text", () => {
    const items = service.completions("fn main() -> i32 {\n  0\n}\n", 2, 3);
    const fn = items.find((item) => item.label === "fn")!;
    assert.equal(fn.kind, "keyword");
    assert.equal(fn.snippet, "fn $1() {\n  $0\n}");
    assert.equal(fn.apply, undefined);
    assert.equal(items.find((item) => item.label === "let")!.snippet, undefined);
  });

  it("a dyn Trait item keeps its plain insert text, matched by the trait's name", () => {
    const source = [
      "trait Payable {",
      "  fn total(self) -> i32;",
      "}",
      "fn charge(p: Pay) -> i32 {",
      "  p.total()",
      "}",
      "",
    ].join("\n");
    const items = service.completions(source, 4, 16);
    const dyn = items.find((item) => item.label === "dyn Payable")!;
    assert.ok(dyn !== undefined);
    assert.equal(dyn.apply, "dyn Payable");
    assert.equal(dyn.snippet, undefined);
    assert.equal(dyn.filterText, "Payable");
    // The prefix filters the list: only the dyn item matches `Pay`.
    assert.deepEqual(
      items.map((item) => item.label),
      ["dyn Payable"],
    );
  });

  it("a struct completed in a value position expands into its literal", () => {
    const items = service.completions("struct Point {\n  x: i32,\n  y: i32,\n}\n\nfn main() {\n  let p = \n}\n", 6, 9);
    const point = items.find((item) => item.label === "Point")!;
    assert.ok(point !== undefined);
    assert.equal(point.snippet, "Point { x: $1, y: $2 }$0");
  });

  it("a trait impl's missing methods come first as stub snippets", () => {
    const source = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "  fn name(self) -> string;",
      "  fn draw(self) -> i32;",
      "}",
      "struct Point {",
      "  x: i32,",
      "}",
      "impl Draw for Point {",
      "  fn draw(self) -> i32 {",
      "    self.x",
      "  }",
      "}",
      "",
    ].join("\n");
    const afterBrace = source.indexOf("impl Draw for Point {") + "impl Draw for Point {".length;
    const before = source.slice(0, afterBrace).split("\n");
    const items = service.completions(source, before.length, before[before.length - 1]!.length + 1);
    assert.deepEqual(items.slice(0, 2).map((item) => item.label), ["area", "name"]);
    assert.equal(items[0]!.kind, "method");
    assert.equal(items[0]!.detail, "fn area(self) -> i32");
    // The template starts on its own line: the offering position is most
    // often right after the impl body's `{`.
    assert.equal(items[0]!.snippet, "\nfn area(self) -> i32 {\n  $0\n}");
  });
});

describe("fixToggleLabel", () => {
  it("the default toggle names the fix count on the button", () => {
    assert.equal(fixToggleLabel(2), "Fix · 2");
    assert.equal(fixToggleLabel(1), "Fix · 1");
  });

  it("a page's own wording overrides the default", () => {
    assert.equal(fixToggleLabel(3, { toggle: (count) => `${count} quick fixes` }), "3 quick fixes");
  });
});

describe("applyQuickFix", () => {
  it("dispatches every edit of a fix into the editor as one transaction", () => {
    // A minimal Editor facade over a recorder: applyQuickFix only needs
    // view.state.doc.length, view.dispatch and view.focus.
    const applied: Array<{ changes: unknown }> = [];
    let focused = false;
    const editor = {
      view: {
        get state() {
          return { doc: { length: 100 } };
        },
        dispatch(transaction: { changes: unknown }) {
          applied.push(transaction);
        },
        focus() {
          focused = true;
        },
      },
    } as unknown as Parameters<typeof applyQuickFix>[0];
    applyQuickFix(editor, {
      title: "two edits",
      edits: [
        { start: 0, end: 0, text: "a" },
        { start: 10, end: 12, text: "b" },
      ],
      diagnostic: { start: 0, end: 0, message: "" },
    });
    assert.equal(applied.length, 1);
    assert.deepEqual(applied[0]!.changes, [
      { from: 0, to: 0, insert: "a" },
      { from: 10, to: 12, insert: "b" },
    ]);
    assert.ok(focused);
  });
});
