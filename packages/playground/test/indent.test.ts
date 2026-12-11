import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { indentColumn } from "../src/indent.js";

const UNIT = 2;
const TAB_SIZE = 4;

/** The text around the `|` of `source`, split the way a key press sees it. */
function around(source: string): { above: string[]; before: string; after: string; line: string } {
  const cursor = source.indexOf("|");
  assert.ok(cursor >= 0, "the case must mark the cursor with '|'");
  const lines = source.slice(0, cursor).split("\n");
  const line = lines[lines.length - 1]!;
  return {
    above: lines.slice(0, -1),
    before: line,
    after: source.slice(cursor + 1).split("\n")[0]!,
    line: line + source.slice(cursor + 1).split("\n")[0]!,
  };
}

/**
 * The column Enter puts the new line at, for the cursor at the `|` of
 * `source`. A cursor between two brackets that close each other gives the
 * closing one a line of its own, and the column wanted is the one between:
 * there the text after the cursor is not looked at, as in the editor.
 */
function afterEnter(source: string): number {
  const { above, before, after } = around(source);
  const pair = before.endsWith("(") || before.endsWith("[") || before.endsWith("{");
  return indentColumn({
    above,
    before,
    after: pair && after.startsWith(closeOf(before)) ? "" : after,
    unit: UNIT,
    tabSize: TAB_SIZE,
  });
}

/** The bracket that closes the one `text` ends with. */
function closeOf(text: string): string {
  return text.endsWith("(") ? ")" : text.endsWith("[") ? "]" : "}";
}

/** The column the line holding the `|` of `source` belongs at, as a typed closer asks. */
function ofLine(source: string): number {
  const { above, line } = around(source);
  return indentColumn({ above, before: "", after: line, unit: UNIT, tabSize: TAB_SIZE });
}

/**
 * The column each line of `lines` ends up at when the block is re-indented:
 * the editor walks top down and tells the rule where it has already put the
 * lines it moved. The lines in `untouched` stay as they are above the block.
 */
function reindent(lines: string[], untouched: string[] = []): number[] {
  const written: number[] = [];
  lines.forEach((line, index) => {
    written.push(
      indentColumn({
        above: [...untouched, ...lines.slice(0, index)],
        aboveIndented: [...untouched.map(() => undefined), ...written],
        before: "",
        after: line,
        unit: UNIT,
        tabSize: TAB_SIZE,
      }),
    );
  });
  return written;
}

describe("indentColumn", () => {
  it("goes one unit further in after a line that leaves a bracket open", () => {
    assert.equal(afterEnter("fn main() {|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  if x {|"), 2 * UNIT);
    assert.equal(afterEnter("fn main() {\n  let a = [|"), 2 * UNIT);
    assert.equal(afterEnter("fn main() {\n  let y = add(1,|"), 2 * UNIT);
    // Several openers on one line still make one step.
    assert.equal(afterEnter("fn main() {\n  foo(bar({|"), 2 * UNIT);
  });

  it("stays where the line is when nothing is left open", () => {
    assert.equal(afterEnter("fn main() {\n  let x = 1;|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  let p = Point { x: 1 };|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  if x { y(); } else {|"), 2 * UNIT);
    assert.equal(afterEnter("|"), 0);
    assert.equal(afterEnter("fn main() {\n  }|"), UNIT);
  });

  it("lines a closing bracket up with the line that opened it", () => {
    // Enter at the end of a line that opens a block starts a line inside it.
    assert.equal(afterEnter("fn main() {|\n}"), UNIT);
    assert.equal(afterEnter("fn main() {\n|}"), 0);
    assert.equal(afterEnter("fn main() {\n  if x {\n|  }"), UNIT);
    assert.equal(afterEnter("fn main() {\n  let a = [\n    1,\n|  ];"), UNIT);
    assert.equal(afterEnter("fn main() {\n    foo(\n      a,\n|    );"), 2 * UNIT);
    // The cursor's own text before it counts as the line it follows.
    assert.equal(afterEnter("fn main() {\n  let a = [|  ];"), UNIT);
    // As the indentation of a line that already starts with the bracket.
    assert.equal(ofLine("fn main() {\n  if x {\n      }|"), UNIT);
    assert.equal(ofLine("fn main() {\n  let a = [\n    1,\n      ];|"), UNIT);
    assert.equal(ofLine("fn main() {\n}|"), 0);
  });

  it("gives the line between a just-opened bracket pair the inner indentation", () => {
    assert.equal(afterEnter("fn main() {|}"), UNIT);
    assert.equal(afterEnter("fn main() {\n  let a = [|]"), 2 * UNIT);
    assert.equal(afterEnter("fn main() {\n  if x {\n    foo(|)|"), 3 * UNIT);
  });

  it("follows the last line that holds code, across blank lines", () => {
    assert.equal(afterEnter("fn main() {\n  if x {\n\n|"), 2 * UNIT);
    assert.equal(afterEnter("fn main() {\n  let x = 1;\n\n\n|"), UNIT);
    assert.equal(afterEnter("fn main() {\n|\n}"), UNIT);
  });

  it("re-indents a block line by line, following the lines already moved", () => {
    assert.deepEqual(
      reindent(["fn main() {", "let a = 1;", "if a > 0 {", "foo(a);", "}", "}", ""]),
      [0, UNIT, UNIT, 2 * UNIT, UNIT, 0, 0],
    );
    // Re-indenting from the top gives one unit per open bracket, whatever the lines had.
    assert.deepEqual(
      reindent(["fn main() {", "    let a = 1;", "    if a > 0 {", "      foo(a);", "    }", "}"]),
      [0, UNIT, UNIT, 2 * UNIT, UNIT, 0],
    );
    // Inside a block that is left alone, the lines follow its own indentation.
    assert.deepEqual(reindent(["if a > 0 {", "foo(a);", "}"], ["fn main() {", "    let a = 1;"]), [
      4,
      6,
      4,
    ]);
  });

  it("is relative to the indentation the document already has", () => {
    // A block indented by hand keeps its extra step.
    assert.equal(afterEnter("fn main() {\n    let a = [|"), 6);
    assert.equal(afterEnter("fn main() {\n    let a = [\n      1,\n|    ];"), 4);
    assert.equal(afterEnter("fn main() {\n      let x = 1;|"), 6);
  });

  it("never counts a bracket inside a string, a character literal or a comment", () => {
    assert.equal(afterEnter("fn main() {\n  let s = \"}{([\";|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  let s = \"a\\\"{\";|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  let c = '}';|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  let c = '\\'';|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  // {|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  /* { */ let a = 1;|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  /* { {|"), UNIT);
    assert.equal(afterEnter("fn main() {\n  /* { /* x */\n|"), UNIT);
    // A nested block comment stays open until every level is closed.
    const opened = "fn main() {\n  /* { /* x */";
    assert.equal(afterEnter(`${opened}\n  let y = [|`), UNIT);
    assert.equal(afterEnter(`${opened}\n  */\n  let y = [|`), 2 * UNIT);
  });

  it("ignores a closing bracket that has nothing to close", () => {
    assert.equal(afterEnter("}|"), 0);
    assert.equal(afterEnter("fn main() {\n  let a = [\n    1,\n  ];\n  ]|"), UNIT);
    assert.equal(ofLine("}\n  }|"), 0);
  });

  it("counts tabs as columns and takes the editor's unit and tab size", () => {
    const above = ["\tfn main() {"];
    const blankLine = { above, before: "", after: "" };
    assert.equal(indentColumn({ ...blankLine, unit: UNIT, tabSize: TAB_SIZE }), TAB_SIZE + UNIT);
    assert.equal(indentColumn({ ...blankLine, unit: 4, tabSize: TAB_SIZE }), TAB_SIZE + 4);
    assert.equal(indentColumn({ ...blankLine, unit: UNIT, tabSize: 8 }), 8 + UNIT);
    assert.equal(
      indentColumn({ above, before: "\t\tlet x = [", after: "", unit: UNIT, tabSize: TAB_SIZE }),
      2 * TAB_SIZE + UNIT,
    );
  });
});
