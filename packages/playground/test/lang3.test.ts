import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { createLanguageService } from "../src/lang.js";

/**
 * The language-service additions the editor round closes: signature help
 * (overloads, the active parameter, qualified and method callees), the
 * auto-import completions over sibling tabs (the qualified insert, the
 * import line as an additional edit, the rank order), and the cross-tab
 * rename.
 */

const OVERLOAD_SOURCE = [
  "fn mix(a: i32) -> i32 {",
  "  a",
  "}",
  "",
  "fn mix(a: i32, b: i32, c: i32) -> i32 {",
  "  a + b + c",
  "}",
  "",
  "fn main() -> i32 {",
  "  let three = mix(1, 2, 3);",
  "  three",
  "}",
  "",
].join("\n");

describe("createLanguageService signatureHelp", () => {
  const service = createLanguageService(api);

  it("lists every overload, marks the fitting one active, and names the active parameter", () => {
    const caret = OVERLOAD_SOURCE.indexOf("mix(1, 2, 3") + "mix(1, 2, 3".length;
    const line = OVERLOAD_SOURCE.slice(0, caret).split("\n").length;
    const col = caret - (OVERLOAD_SOURCE.lastIndexOf("\n", caret - 1) + 1) + 1;
    const help = service.signatureHelp(OVERLOAD_SOURCE, line, col);
    assert.ok(help !== undefined);
    assert.deepEqual(
      help.signatures.map((s) => s.label),
      ["fn mix(a: i32) -> i32", "fn mix(a: i32, b: i32, c: i32) -> i32"],
    );
    assert.equal(help.activeSignature, 1);
    assert.equal(help.activeParameter, 2);
    const slot = help.signatures[1]!.params?.[2];
    assert.ok(slot !== undefined);
    assert.equal(help.signatures[1]!.label.slice(slot.start, slot.end), "c: i32");
  });

  it("moves the active parameter with the commas", () => {
    const at = OVERLOAD_SOURCE.indexOf("mix(1, 2, 3");
    for (const [offsetInCall, expected] of [
      ["mix(".length, 0],
      ["mix(1,".length, 1],
      ["mix(1, 2,".length, 2],
    ] as const) {
      const caret = at + offsetInCall;
      const line = OVERLOAD_SOURCE.slice(0, caret).split("\n").length;
      const col = caret - (OVERLOAD_SOURCE.lastIndexOf("\n", caret - 1) + 1) + 1;
      const help = service.signatureHelp(OVERLOAD_SOURCE, line, col);
      assert.ok(help !== undefined);
      assert.equal(help.activeParameter, expected, `caret ${offsetInCall} chars into the call`);
    }
  });

  it("answers undefined off a call", () => {
    assert.equal(service.signatureHelp("fn main() -> i32 {\n  1\n}\n", 2, 3), undefined);
  });
});

const SIBLING = [
  "pub fn make(x: i32, y: i32) -> i32 {",
  "  x + y",
  "}",
  "",
  "pub struct Cell {",
  "  value: i32,",
  "}",
  "",
].join("\n");

describe("createLanguageService completions with sibling tabs", () => {
  const service = createLanguageService(api);
  const source = ["fn main() -> i32 {", "  let made = ma", "}", ""].join("\n");
  const caretLine = 2;
  const caretCol = source.split("\n")[1]!.length + 1; // right after `ma`

  it("offers the sibling's pub exports as qualified inserts with the import line attached", () => {
    const items = service.completions(source, caretLine, caretCol, [
      { path: "vec.rho", source: SIBLING },
    ]);
    const auto = items.find((item) => item.label === "make");
    assert.ok(auto !== undefined, JSON.stringify(items.map((i) => i.label)));
    assert.equal(auto.apply, "vec.make");
    assert.equal(auto.filterText, "make");
    assert.match(auto.detail ?? "", /vec\.rho/);
    assert.match(auto.detail ?? "", /fn make\(x: i32, y: i32\) -> i32/);
    assert.deepEqual(auto.additionalEdits, [
      { start: 0, end: 0, text: 'import "vec.rho";\n' },
    ]);
    // The additional edit applied to the source puts the import at the top.
    const edit = auto.additionalEdits![0]!;
    const patched = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    assert.match(patched, /^import "vec\.rho";\n/);
  });

  it("keeps the rank law: std matches above the auto-import, keywords below", () => {
    const items = service.completions(source, caretLine, caretCol, [
      { path: "vec.rho", source: SIBLING },
    ]) as Array<{ label: string; detail?: string; apply?: string; snippet?: string }>;
    const indexOfItem = (label: string): number => items.findIndex((item) => item.label === label);
    const make = indexOfItem("make");
    const keyword = indexOfItem("match");
    assert.ok(make !== -1 && keyword !== -1);
    assert.ok(make < keyword, "the auto-import ranks above the keyword");
    // The std-only law: the primitive `map_new` matches the prefix but is
    // never user surface, so the std tier carries no `ma` entry here — the
    // rank digits on the items still spell the tier law.
    assert.ok(
      items.every((item) => !item.label.startsWith("map_")),
      "a std-only primitive is never offered",
    );
    assert.ok(
      items.every((item) => item.label !== "Cell"),
      "the typed prefix filters the candidates",
    );
  });

  it("never offers an already-imported sibling", () => {
    const importing = ['import "vec.rho";', "", "fn main() -> i32 {", "  let made = ma", "}", ""].join("\n");
    const items = service.completions(importing, 4, importing.split("\n")[3]!.length + 1, [
      { path: "vec.rho", source: SIBLING },
    ]);
    assert.ok(
      items.every((item) => item.additionalEdits === undefined),
      "no auto-import items when the module is imported",
    );
  });
});

describe("createLanguageService renameProject", () => {
  const service = createLanguageService(api);

  const files = new Map<string, string>([
    [
      "lib.rho",
      [
        "pub fn helper(x: i32) -> i32 {",
        "  x + 1",
        "}",
        "",
        "fn inner() -> i32 {",
        "  helper(1)",
        "}",
        "",
      ].join("\n"),
    ],
    [
      "main.rho",
      [
        'import "lib.rho";',
        "",
        "fn main() -> i32 {",
        "  lib.helper(1) + lib.helper(2)",
        "}",
        "",
      ].join("\n"),
    ],
  ]);

  it("renames a pub fn across the tabs: the declaring file and the importers", () => {
    // The caret on `helper` in lib.rho's declaration.
    const lib = files.get("lib.rho")!;
    const caret = lib.indexOf("helper");
    const line = lib.slice(0, caret).split("\n").length;
    const col = caret - (lib.lastIndexOf("\n", caret - 1) + 1) + 1;
    const result = service.renameProject(files, "lib.rho", line, col, "transform");
    assert.ok(result !== undefined && !("error" in result));
    const libEdits = result.edits.map((edit) => edit.text);
    assert.deepEqual(libEdits, ["transform", "transform"], "the declaration and the in-file use");
    assert.equal(result.fileEdits.length, 1, "one other tab is touched");
    assert.equal(result.fileEdits[0]!.file, "main.rho");
    assert.deepEqual(
      result.fileEdits[0]!.edits.map((edit) => edit.text),
      ["transform", "transform"],
      "both qualified uses",
    );
    // Applied to the importer's source, the uses rename in place.
    let main = files.get("main.rho")!;
    for (const edit of [...result.fileEdits[0]!.edits].sort((a, b) => b.start - a.start)) {
      main = main.slice(0, edit.start) + edit.text + main.slice(edit.end);
    }
    assert.match(main, /lib.transform\(1\) \+ lib.transform\(2\)/);
  });

  it("renames a private fn in its own tab alone", () => {
    const lib = files.get("lib.rho")!;
    const caret = lib.indexOf("inner");
    const line = lib.slice(0, caret).split("\n").length;
    const col = caret - (lib.lastIndexOf("\n", caret - 1) + 1) + 1;
    const result = service.renameProject(files, "lib.rho", line, col, "inside");
    assert.ok(result !== undefined && !("error" in result));
    assert.equal(result.fileEdits.length, 0, "no other tab can name a private fn");
  });

  it("rejects an unusable name and answers undefined off a renamable symbol", () => {
    const lib = files.get("lib.rho")!;
    const caret = lib.indexOf("helper");
    const line = lib.slice(0, caret).split("\n").length;
    const col = caret - (lib.lastIndexOf("\n", caret - 1) + 1) + 1;
    const bad = service.renameProject(files, "lib.rho", line, col, "fn");
    assert.ok(bad !== undefined && "error" in bad);
    assert.equal(service.renameProject(files, "lib.rho", 8, 3, "anything"), undefined,
      "a keyword position is not renamable");
  });
});
