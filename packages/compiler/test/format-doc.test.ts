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

describe("formatter: doc runs over the member-level declarations", () => {
  /** Placed, verbatim, canonical, fmt∘fmt stable. */
  function assertPlaced(source: string, out: string): void {
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, [], source);
    assert.equal(result.unplacedComments, 0, source);
    assert.equal(result.text, out, source);
    assert.equal(format(result.text), result.text, "fmt∘fmt must be stable");
  }

  /** The never-lose law at the positions the member walk has no slot for. */
  function assertUnplacedUntouched(source: string): void {
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, [], source);
    assert.equal(result.unplacedComments, 1, source);
    assert.equal(result.changed, false, source);
    assert.equal(result.text, source, source);
    assert.equal(format(result.text), result.text, "the untouched source is idempotent");
  }

  it("a doc run above an enum variant rides the variant's canonical line", () => {
    assertPlaced(
      ["enum Opt {", "  /// the payload", "    Some(i32),", "  None,", "}", "fn main() -> i32 { 0 }", ""].join("\n"),
      ["enum Opt {", "  /// the payload", "  Some(i32),", "  None,", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
  });

  it("a doc run trailing a struct field stays on the field's line", () => {
    assertPlaced(
      ["struct P {", "  x: i32, /// the x", "  y: i32,", "}", "fn main() -> i32 { 0 }", ""].join("\n"),
      ["struct P {", "  x: i32, /// the x", "  y: i32,", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
  });

  it("a doc run above a trait member and one between two members both ride their member", () => {
    assertPlaced(
      ["trait D {", "  /// draws", "    fn draw(self) -> i32;", "}", "fn main() -> i32 { 0 }", ""].join("\n"),
      ["trait D {", "  /// draws", "  fn draw(self) -> i32;", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
    assertPlaced(
      ["trait D {", "  fn a(self) -> i32;", "  /// the b", "  fn b(self) -> i32;", "}", "fn main() -> i32 { 0 }", ""].join("\n"),
      ["trait D {", "  fn a(self) -> i32;", "  /// the b", "  fn b(self) -> i32;", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
  });

  it("a doc run above an impl method rides the method while the impl body canonicalizes", () => {
    assertPlaced(
      [
        "struct P { x: i32 }",
        "impl P {",
        "    /// the getter",
        "  fn get(self) -> i32 {",
        "        self.x",
        "  }",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      [
        "struct P {",
        "  x: i32,",
        "}",
        "",
        "impl P {",
        "  /// the getter",
        "  fn get(self) -> i32 {",
        "    self.x",
        "  }",
        "}",
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("a doc run above an extern class member and an extern fn ride their declarations", () => {
    assertPlaced(
      [
        'extern "env" class Dom {',
        "  /// builds",
        "     new(w: i32);",
        "  fn size(self) -> i32;",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      [
        'extern "env" class Dom {',
        "  /// builds",
        "  new(w: i32);",
        "  fn size(self) -> i32;",
        "}",
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n"),
    );
    assertPlaced(
      ["  /// host fn", 'extern "env" fn host(n: i32) -> i32;', "fn main() -> i32 { 0 }", ""].join("\n"),
      ["/// host fn", 'extern "env" fn host(n: i32) -> i32;', "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
  });

  it("a doc run above a const rides the const's canonical line", () => {
    assertPlaced(
      ["/// capacity", "  const CAP: i32 = 8;", "fn main() -> i32 { 0 }", ""].join("\n"),
      ["/// capacity", "const CAP: i32 = 8;", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
    );
  });

  it("a doc run inside a payload's type position and inside an impl's target are unplaceable: untouched with the count", () => {
    // The same never-lose fallback the module and fn runs take: a doc
    // comment written where no member line can keep it (inside an enum
    // variant's payload, between `impl` and its target) leaves the file
    // byte-exact with the comment reported unplaced.
    assertUnplacedUntouched("enum Opt {\n  Some(/// x\n i32),\n  None,\n}\nfn main() -> i32 { 0 }\n");
    assertUnplacedUntouched("struct P { x: i32 }\nimpl /// why\n P {\n  fn get(self) -> i32 { self.x }\n}\nfn main() -> i32 { 0 }\n");
  });
});
