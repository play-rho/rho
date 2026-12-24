/**
 * The embedding surface: prettier's markdown printer reads the plugin's
 * `rho` language declaration and formats a ```rho fence's content through
 * the plugin — the same parser/printer pair a `.rho` file rides. The fence
 * is where the plugin's answer meets a second prettier document, so these
 * tests hold the whole-document laws at that boundary:
 *
 * - parity: a messy fence's content lands on `rho fmt`'s canonical text,
 *   byte for byte, with the fence markers and the surrounding prose
 *   untouched; a fence already canonical changes nothing;
 * - the refusal law: a fence the formatter refuses — a parse error, or a
 *   comment it would have to move — keeps its content exactly, as does a
 *   fence tagged with a language no loaded plugin declares;
 * - fixpoint: the whole markdown document, prose and fences together, is
 *   its own fixpoint;
 * - the mapping's corners: astral characters inside a fence and CRLF fence
 *   content answer canonical bytes with the markers intact.
 *
 * One pinned corner is prettier's own, not this plugin's: a fence indented
 * inside a list item leaves the embed splice broken — the fence emptied and
 * the formatted content expelled below it, unindented, between stray fence
 * pairs. The same shape mangles prettier's builtin js fence identically
 * (asserted beside it), so the flaw sits in prettier's markdown printer;
 * the pin turns red the day a prettier upgrade cures it.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import prettier from "prettier";
import rhoPlugin from "../dist/index.js";
import { formatResult } from "@play-rho/compiler";

const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
const canonical = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";

/** A markdown document with one top-level fence carrying `body`. */
function fence(body, tag = "rho") {
  return `# Doc\n\n\`\`\`${tag}\n${body}\`\`\`\n`;
}

/** The markdown printer through the real prettier front end. */
async function formatMarkdown(source, extra = {}) {
  return prettier.format(source, { parser: "markdown", plugins: [rhoPlugin], ...extra });
}

describe("a rho fence formats through the plugin", () => {
  it("a messy program lands on the canonical text, markers intact", async () => {
    assert.equal(await formatMarkdown(fence(messy)), fence(canonical));
  });

  it("the fence's content is the formatter's canonical answer, byte for byte", async () => {
    const doc = await formatMarkdown(fence(messy));
    const marker = "```rho\n";
    const inner = doc.slice(doc.indexOf(marker) + marker.length, doc.lastIndexOf("```"));
    assert.equal(inner, formatResult(messy).text);
  });

  it("a canonical fence changes nothing", async () => {
    assert.equal(await formatMarkdown(fence(canonical)), fence(canonical));
  });

  it("prose around fences stays untouched and only the messy fence moves", async () => {
    const source = [
      "Intro says things.",
      "",
      "```rho",
      messy + "```",
      "",
      "Middle prose.",
      "",
      "```rho",
      canonical + "```",
      "",
      "Done.",
    ].join("\n");
    const expected = [
      "Intro says things.",
      "",
      "```rho",
      canonical + "```",
      "",
      "Middle prose.",
      "",
      "```rho",
      canonical + "```",
      "",
      "Done.",
      "",
    ].join("\n");
    assert.equal(await formatMarkdown(source), expected);
  });
});

describe("the refusal law inside a fence", () => {
  it("a fence whose program does not parse keeps its content exactly", async () => {
    const broken = "fn f( {\n";
    assert.equal(await formatMarkdown(fence(broken)), fence(broken));
  });

  it("a fence with a comment the printer cannot place keeps its content exactly", async () => {
    const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
    const result = formatResult(unplaceable);
    assert.equal(result.diagnostics.length, 0);
    assert.ok(result.unplacedComments > 0, "the formatter refuses to move the comment");
    assert.equal(await formatMarkdown(fence(unplaceable)), fence(unplaceable));
  });

  it("a fence no loaded plugin declares stays untouched", async () => {
    assert.equal(await formatMarkdown(fence(messy, "text")), fence(messy, "text"));
  });
});

describe("the whole markdown document is a fixpoint", () => {
  it("prose, a messy fence's canonical answer and its comments survive two rounds", async () => {
    const commented = "fn main() -> i32 {\n  // own\n  let x=1; // trailing\n  x\n}\n";
    const once = await formatMarkdown(fence(commented));
    assert.ok(once.includes("// own"), "the own-line comment survives");
    assert.ok(once.includes("// trailing"), "the trailing comment survives");
    assert.equal(await formatMarkdown(once), once, "markdown∘markdown is markdown");
  });
});

describe("the mapping's corners inside a fence", () => {
  it("astral characters answer canonical bytes with the markers intact", async () => {
    const astral = 'fn main() -> i32 {\n  let s="🦀✨";\n  let y=2;\n  y\n}\n';
    const astralCanonical = formatResult(astral).text;
    assert.notEqual(astral, astralCanonical, "the fixture is messy in the formatter's eyes");
    assert.equal(await formatMarkdown(fence(astral)), fence(astralCanonical));
  });

  it("CRLF fence content answers the canonical LF text", async () => {
    const crlf = messy.replace(/\n/g, "\r\n");
    assert.equal(await formatMarkdown(fence(crlf)), fence(canonical));
  });
});

describe("the embed corner prettier owns", () => {
  it("a fence inside a list item inherits prettier's own broken splice", async () => {
    // The exact bytes prettier's markdown printer produces today for a
    // fence indented under a list item: the fence emptied, the plugin's
    // answer expelled below it unindented, between two stray fence pairs.
    const source = "- item\n\n  ```rho\n" + messy + "  ```\n";
    const answer = await formatMarkdown(source);
    assert.equal(
      answer,
      "- item\n\n  ```rho\n\n  ```\n\nfn main() -> i32 {\nlet total=1;\ntotal+0\n}\n\n```\n\n```\n",
    );
    // The same shape with no rho involved: prettier's builtin js fence
    // empties and expels identically, so the flaw is the markdown printer's
    // splice, not this plugin's mapping. A prettier upgrade that cures the
    // js fence turns both halves of this test red at once.
    const jsTwin = await prettier.format("- item\n\n  ```js\nconst a=1;\nconst  b=2;\n  ```\n", {
      parser: "markdown",
    });
    assert.ok(jsTwin.includes("  ```js\n\n  ```"), "the js twin's fence empties the same way");
    assert.ok(jsTwin.includes("\n\nconst a=1;\nconst b=2;\n\n```\n\n```"), "the js twin expels its content the same way");
  });
});
