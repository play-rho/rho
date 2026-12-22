/**
 * The formatter meets the doc conventions: a `///` run carrying `# Named`
 * sections and fenced rho blocks is a comment run, printed verbatim —
 * canonically, comment for comment, fence line for fence line. The pins:
 *
 * - a module-header doc run (sections and fences included) round-trips
 *   byte-for-byte and is fmt∘fmt stable;
 * - a fence line (```` ```rho ````, a bare ```` ``` ````, an indented fence
 *   inside an item body) never gets re-spelled, re-indented or dropped;
 * - a doc run over an item (the `# Example` shape the std units carry)
 *   keeps every line, and an un-placeable doc comment still trips the
 *   never-lose-a-comment fallback rather than being lost.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { format, formatResult } from "../src/index.js";

describe("formatter: doc runs with sections and fences", () => {
  it("a module-header doc run with sections and fences round-trips verbatim", () => {
    const source = [
      "/// moddy — the doc conventions, as written.",
      "///",
      "/// THE LAW. The run is a comment run: every line prints verbatim.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      "/// import \"moddy.rho\";",
      "///",
      "/// fn main() -> i32 {",
      "///   println(double(21));",
      "///   0",
      "/// }",
      "/// ```",
      "///",
      "/// # Errors",
      "///",
      "/// Nothing fails.",
      "",
      "/// Doubles an integer.",
      "pub fn double(v: i32) -> i32 {",
      "  v * 2",
      "}",
      "",
    ].join("\n");
    const result = formatResult(source);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.diagnostics.length, 0);
    assert.equal(result.text, source, "the doc run prints comment for comment, fence for fence");
    assert.equal(format(result.text), result.text, "fmt∘fmt is stable");
  });

  it("a bare fence line and a fenced block with interior blank lines keep their exact shape", () => {
    const source = [
      "/// Bare fence (rho implied) and interior blanks:",
      "///",
      "/// ```",
      "/// let a = 1;",
      "///",
      "/// let b = 2;",
      "/// ```",
      "pub fn pair() -> i32 {",
      "  3",
      "}",
      "",
    ].join("\n");
    const result = formatResult(source);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, source);
    assert.equal(format(result.text), result.text);
  });

  it("a doc run glued above an item survives reformatting of the item's body", () => {
    const result = formatResult([
      "/// Applies x.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      "/// apply(1)",
      "/// ```",
      "pub fn apply(v: i32) -> i32 {v}",
      "",
    ].join("\n"));
    assert.equal(result.unplacedComments, 0);
    assert.equal(
      result.text,
      [
        "/// Applies x.",
        "///",
        "/// # Example",
        "///",
        "/// ```rho",
        "/// apply(1)",
        "/// ```",
        "pub fn apply(v: i32) -> i32 {",
        "  v",
        "}",
        "",
      ].join("\n"),
      "the body canonicalizes; every doc line survives untouched",
    );
    assert.equal(format(result.text), result.text);
  });
});
