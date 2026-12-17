import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { createLanguageService, type ServiceCompletion } from "../src/lang.js";

/**
 * Coverage gaps closed (each case names its hole and class):
 * - `renameProject` of a LOCAL binding in a multi-tab project: the active
 *   file's edits with an empty `fileEdits` (the pub-decl crossing path was
 *   tested; the local path was not) — class (a);
 * - the sibling auto-import candidates for a pub struct, enum, trait and fn,
 *   each with its rendered detail and the `module::name` apply text (the
 *   fn branch was tested; the type branches were not) — class (a);
 * - an unparseable sibling file: its candidates are skipped and the active
 *   file's completions still answer (negative-path guard) — class (b).
 */

const service = createLanguageService(api);

/** The 1-based line/column of the caret just after `needle`. */
function caretAfter(source: string, needle: string): { line: number; col: number } {
  const offset = source.indexOf(needle) + needle.length;
  const line = source.slice(0, offset).split("\n").length;
  const col = offset - (source.lastIndexOf("\n", offset - 1) + 1) + 1;
  return { line, col };
}

describe("renameProject of a local (hole: local path in a multi-tab project; class a)", () => {
  const files = new Map<string, string>([
    ["lib.rho", "pub fn helper(x: i32) -> i32 {\n  let local = x + 1;\n  return local;\n}\n"],
    ["main.rho", 'import "lib.rho";\nfn main() -> i32 {\n  lib::helper(1);\n}\n'],
  ]);

  it("renames the local in its own file alone and crosses no tab", () => {
    const lib = files.get("lib.rho")!;
    // The caret sits on the declaration's name (its first character).
    const offset = lib.indexOf("local");
    const line = lib.slice(0, offset).split("\n").length;
    const col = offset - (lib.lastIndexOf("\n", offset - 1) + 1) + 1;
    const result = service.renameProject(files, "lib.rho", line, col, "total");
    assert.ok(result !== undefined && !("error" in result), `rename answers: ${JSON.stringify(result)}`);
    assert.deepEqual(
      result.edits.map((edit) => edit.text),
      ["total", "total"],
      "the declaration and the return use",
    );
    assert.deepEqual(result.fileEdits, [], "a local is not namable from another tab");
  });
});

describe("sibling auto-import candidates (hole: struct/enum/trait branches; class a)", () => {
  const siblings = [
    {
      path: "geom.rho",
      source: [
        "pub struct Point {",
        "  x: i32,",
        "  y: i32,",
        "}",
        "",
        "pub enum Shape { Circle, Square }",
        "",
        "pub trait Draw { fn draw(self); }",
        "",
        "pub fn area(s: Shape) -> i32 { return 0; }",
        "",
      ].join("\n"),
    },
  ];

  const candidates = (word: string): ServiceCompletion[] => {
    const active = ["fn main() -> i32 {", `  let v = ${word};`, "  return 0;", "}"].join("\n");
    const col = `  let v = ${word};`.indexOf(word) + word.length + 1;
    return service
      .completions(active, 2, col, siblings)
      .filter((item) => item.label.startsWith(word));
  };

  it("a pub struct is offered with its rendered shape and the qualified apply", () => {
    const [point] = candidates("Poi");
    assert.ok(point !== undefined, `Point offered: ${JSON.stringify(candidates("Poi"))}`);
    assert.equal(point.kind, "struct");
    assert.equal(point.apply, "geom::Point");
    assert.match(point.detail!, /geom\.rho — pub struct Point/);
  });

  it("a pub enum is offered with its variants in the detail", () => {
    const [shape] = candidates("Sha");
    assert.ok(shape !== undefined, `Shape offered: ${JSON.stringify(candidates("Sha"))}`);
    assert.equal(shape.kind, "enum");
    assert.equal(shape.apply, "geom::Shape");
    assert.match(shape.detail!, /pub enum Shape/);
    assert.match(shape.detail!, /Circle/);
  });

  it("a pub trait is offered with its method surface", () => {
    const [draw] = candidates("Dra");
    assert.ok(draw !== undefined, `Draw offered: ${JSON.stringify(candidates("Dra"))}`);
    assert.equal(draw.kind, "trait");
    assert.equal(draw.apply, "geom::Draw");
    assert.match(draw.detail!, /trait Draw/);
  });

  it("a pub fn keeps its signature detail", () => {
    const [area] = candidates("are");
    assert.ok(area !== undefined, `area offered: ${JSON.stringify(candidates("are"))}`);
    assert.equal(area.kind, "function");
    assert.equal(area.apply, "geom::area");
    assert.equal(area.detail, "geom.rho — pub fn area(s: Shape) -> i32");
  });

  it("an unparseable sibling is skipped without breaking completions (hole: parse guard; class b)", () => {
    const broken = [{ path: "junk.rho", source: "@@@ not rho @@\n" }];
    const active = ["fn main() -> i32 {", "  let v = Poi;", "  return 0;", "}"].join("\n");
    const items = service.completions(active, 2, 14, broken);
    assert.ok(Array.isArray(items), "completions still answer");
    assert.equal(
      items.filter((item) => item.label === "Point").length,
      0,
      "nothing is auto-imported from a broken sibling",
    );
  });
});
