/**
 * The doc-text conventions (packages/compiler/src/doc-text.ts): the one
 * parser every doc consumer shares. Pinned here, edge first:
 *
 * - SECTIONS: a `# ` header at the run's start (empty summary), an empty
 *   section, a fenced block inside a section, `#` mid-line and a `#tag`
 *   with no space staying body text, `## x` staying body text, sections
 *   keeping their order, blank-line edges trimmed;
 * - FENCES: bare ``` means rho, ```rho names the language, an unterminated
 *   fence closes at the run's end, prose around blocks keeps its shape;
 * - the markdown renderer: summary verbatim, headings spelled by the
 *   consumer's function, empty pieces contributing nothing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  docExampleBlocks,
  isRhoDocBlock,
  parseDocSections,
  renderDocMarkdown,
  splitDocFences,
} from "../src/doc-text.js";

describe("parseDocSections", () => {
  it("a run without headers is all summary", () => {
    const parsed = parseDocSections("Encode `b` as hex.\n\nTwo digits per byte.");
    assert.equal(parsed.summary, "Encode `b` as hex.\n\nTwo digits per byte.");
    assert.deepEqual(parsed.sections, []);
  });

  it("a header at the run's start leaves the summary empty", () => {
    const parsed = parseDocSections("# Example\n\nlet s = fmt::spec();");
    assert.equal(parsed.summary, "");
    assert.equal(parsed.sections.length, 1);
    assert.equal(parsed.sections[0]!.title, "Example");
    assert.equal(parsed.sections[0]!.body, "let s = fmt::spec();");
  });

  it("un-sectioned leading text stays the summary; sections keep their order", () => {
    const parsed = parseDocSections(
      ["Short summary.", "", "# Errors", "Returns Err on bad input.", "# Panics", "Never panics."].join("\n"),
    );
    assert.equal(parsed.summary, "Short summary.");
    assert.deepEqual(
      parsed.sections.map((s) => s.title),
      ["Errors", "Panics"],
    );
    assert.equal(parsed.sections[0]!.body, "Returns Err on bad input.");
    assert.equal(parsed.sections[1]!.body, "Never panics.");
  });

  it("an empty section keeps its place with an empty body", () => {
    const parsed = parseDocSections("# Syntax\n# Example\n1 + 1");
    assert.equal(parsed.sections.length, 2);
    assert.equal(parsed.sections[0]!.title, "Syntax");
    assert.equal(parsed.sections[0]!.body, "");
    assert.equal(parsed.sections[1]!.body, "1 + 1");
  });

  it("`#` mid-line is not a header: only a line START opens a section", () => {
    const parsed = parseDocSections("use the # flag here\nand # this one too");
    assert.equal(parsed.summary, "use the # flag here\nand # this one too");
    assert.deepEqual(parsed.sections, []);
  });

  it("`#tag` with no space and a bare `#` are not headers", () => {
    const parsed = parseDocSections("#tag stays prose\n#\n#also no space, no header");
    assert.equal(parsed.summary, "#tag stays prose\n#\n#also no space, no header");
    assert.deepEqual(parsed.sections, []);
  });

  it("`## x` is not a header: exactly one hash opens a section", () => {
    const parsed = parseDocSections("## not a section");
    assert.equal(parsed.summary, "## not a section");
    assert.deepEqual(parsed.sections, []);
  });

  it("a fenced block inside a section stays in that section's body", () => {
    const doc = ["# Example", "", "```rho", "println(\"hi\");", "```", "", "prints hi."].join("\n");
    const parsed = parseDocSections(doc);
    assert.equal(parsed.summary, "");
    assert.equal(parsed.sections[0]!.title, "Example");
    assert.equal(parsed.sections[0]!.body, "```rho\nprintln(\"hi\");\n```\n\nprints hi.");
  });

  it("blank edges of a summary and a section trim away", () => {
    const parsed = parseDocSections("\n\nsummary\n\n# Errors\n\n\nbody\n\n");
    assert.equal(parsed.summary, "summary");
    assert.equal(parsed.sections[0]!.body, "body");
  });

  it("the empty run parses to empty", () => {
    const parsed = parseDocSections("");
    assert.equal(parsed.summary, "");
    assert.deepEqual(parsed.sections, []);
  });

  it("a header's title trims its trailing spaces", () => {
    const parsed = parseDocSections("# Example   \nbody");
    assert.equal(parsed.sections[0]!.title, "Example");
  });
});

describe("splitDocFences", () => {
  it("a bare ``` fence means rho (lang \"\")", () => {
    const parts = splitDocFences("prose\n\n```\n1 + 1\n```\n");
    assert.deepEqual(parts, [
      { kind: "text", body: "prose" },
      { kind: "code", lang: "", code: "1 + 1" },
    ]);
  });

  it("```rho names the language", () => {
    const parts = splitDocFences("```rho\nlet x = 1;\n```");
    assert.deepEqual(parts, [{ kind: "code", lang: "rho", code: "let x = 1;" }]);
  });

  it("an unterminated fence closes at the end of the body", () => {
    const parts = splitDocFences("prose\n\n```rho\nlet x = 1;");
    assert.deepEqual(parts, [
      { kind: "text", body: "prose" },
      { kind: "code", lang: "rho", code: "let x = 1;" },
    ]);
  });

  it("fence content keeps its blank lines verbatim", () => {
    const parts = splitDocFences("```\na\n\nb\n```");
    assert.deepEqual(parts, [{ kind: "code", lang: "", code: "a\n\nb" }]);
  });

  it("an empty body splits to nothing", () => {
    assert.deepEqual(splitDocFences(""), []);
    assert.deepEqual(splitDocFences("\n\n\n"), []);
  });
});

describe("docExampleBlocks", () => {
  it("collects blocks in order, tagged with the section they sit in", () => {
    const doc = [
      "Summary with a block:",
      "",
      "```rho",
      "let a = 1;",
      "```",
      "",
      "# Example",
      "",
      "```rho",
      "let b = 2;",
      "```",
      "",
      "# Notes",
      "",
      "```text",
      "output only",
      "```",
    ].join("\n");
    const blocks = docExampleBlocks(doc);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0]!.section, undefined);
    assert.equal(blocks[0]!.lang, "rho");
    assert.equal(blocks[0]!.code, "let a = 1;");
    assert.equal(blocks[1]!.section, "Example");
    assert.equal(blocks[1]!.code, "let b = 2;");
    assert.equal(blocks[2]!.section, "Notes");
    assert.equal(blocks[2]!.lang, "text");
    assert.equal(blocks[2]!.code, "output only");
  });

  it("a run with no blocks collects none", () => {
    assert.deepEqual(docExampleBlocks("plain prose only"), []);
    assert.deepEqual(docExampleBlocks("# Example\n\nstill prose"), []);
  });
});

describe("isRhoDocBlock", () => {
  it("rho or bare compiles; other languages do not", () => {
    assert.equal(isRhoDocBlock({ lang: "rho" }), true);
    assert.equal(isRhoDocBlock({ lang: "" }), true);
    assert.equal(isRhoDocBlock({ lang: "text" }), false);
    assert.equal(isRhoDocBlock({ lang: "json" }), false);
  });
});

describe("renderDocMarkdown", () => {
  it("the summary renders verbatim; sections render under the default #### headings", () => {
    const doc = ["Encode bytes.", "", "# Example", "", "```rho", "hex::encode(b);", "```"].join("\n");
    assert.equal(
      renderDocMarkdown(doc),
      "Encode bytes.\n\n#### Example\n\n```rho\nhex::encode(b);\n```",
    );
  });

  it("the consumer's heading function spells the heading line", () => {
    const doc = "# Errors\nbad input";
    assert.equal(renderDocMarkdown(doc, (t) => `**${t}**`), "**Errors**\n\nbad input");
  });

  it("an empty summary or an empty section contributes no blank runs", () => {
    assert.equal(renderDocMarkdown(""), "");
    assert.equal(renderDocMarkdown("# Syntax"), "#### Syntax");
    assert.equal(renderDocMarkdown("only a summary"), "only a summary");
  });

  it("two sections join with one blank line between pieces", () => {
    const doc = "# A\none\n# B\ntwo";
    assert.equal(renderDocMarkdown(doc), "#### A\n\none\n\n#### B\n\ntwo");
  });
});
