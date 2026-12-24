/**
 * The plugin's surface and its boundary behavior, through real prettier
 * invocations:
 *
 * - the language declaration: `rho` with the `.rho` extension, so prettier
 *   infers the parser from a file's name (the `.prettierrc` spelling, no
 *   explicit `parser` option) and a prettier-based editor maps the `rho`
 *   language id to the plugin;
 * - the unplacedComments law at the plugin boundary: a program that does
 *   not parse, or a comment the printer cannot place without moving it,
 *   comes back exactly as it arrived — never dropped, never moved, the same
 *   verdict `rho fmt` prints — with the compiler's own refusal agreeing;
 * - a placeable comment is kept: formatting keeps every comment's text and
 *   the result is a fixpoint;
 * - parity on crafted, deliberately messy programs: the plugin answers the
 *   compiler formatter's canonical text (import sorting included);
 * - prettier's presentation options get no vote over the canonical form;
 * - a leading BOM rides through (prettier strips it before the parse and
 *   re-attaches it to the answer).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import prettier from "prettier";
import rhoPlugin, { rhoPrettierPlugin } from "../dist/index.js";
import { formatResult } from "@play-rho/compiler";

/** The plugin through the real prettier front end: one format call. */
function format(source, extra = {}) {
  return prettier.format(source, { parser: "rho", plugins: [rhoPlugin], ...extra });
}

const canonical = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";

describe("the plugin surface", () => {
  it("declares the rho language over the .rho extension and the rho editor id", () => {
    assert.equal(rhoPlugin.languages.length, 1);
    const language = rhoPlugin.languages[0];
    assert.equal(language.name, "rho");
    assert.deepEqual(language.parsers, ["rho"]);
    assert.deepEqual(language.extensions, [".rho"]);
    assert.deepEqual(language.vscodeLanguageIds, ["rho"]);
    assert.equal(typeof rhoPlugin.parsers.rho.parse, "function");
    assert.equal(rhoPlugin.parsers.rho.astFormat, "rho");
    assert.equal(typeof rhoPlugin.printers.rho.print, "function");
    assert.equal(rhoPrettierPlugin, rhoPlugin, "the named export is the default plugin");
  });

  it("is selected by the file's name alone — no explicit parser option", async () => {
    assert.equal(await prettier.format(messy, { filepath: "app.rho", plugins: [rhoPlugin] }), canonical);
  });
});

describe("the unplacedComments law at the plugin boundary", () => {
  it("hands a parse error back exactly as it arrived", async () => {
    const broken = "fn f( { return 1; }\n";
    const result = formatResult(broken);
    assert.ok(result.diagnostics.length > 0, "the compiler refuses the program");
    assert.equal(await format(broken), broken);
  });

  it("hands a comment the printer cannot place back exactly as it arrived", async () => {
    const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
    const result = formatResult(unplaceable);
    assert.equal(result.diagnostics.length, 0);
    assert.ok(result.unplacedComments > 0, "the compiler refuses to move the comment");
    assert.equal(result.text, unplaceable, "the compiler returns the source untouched");
    assert.equal(await format(unplaceable), unplaceable, "the plugin answers the same bytes");
  });

  it("keeps every placeable comment and lands on a fixpoint", async () => {
    const commented = [
      "fn main() -> i32 {",
      "  // own line",
      "  let x=1; // trailing",
      "  x",
      "}",
    ].join("\n");
    const once = await format(commented);
    for (const comment of ["// own line", "// trailing"]) {
      assert.ok(once.includes(comment), `the comment ${comment} must survive`);
    }
    assert.equal(await format(once), once, "fmt∘fmt is fmt");
  });
});

describe("the parity contract on crafted programs", () => {
  const cases = {
    messy: messy,
    "import order": 'import "std/assert";\nimport "std/io";\nfn main() -> i32 {\n  print("x");\n  0\n}\n',
    "dense expressions": "fn f(a: i32, b: i32) -> i32 {\n  let y=a*b+2-3/1;\n  y%4\n}\n",
    "blank-line noise": "struct P { x: i32, y: i32 }\n\n\n\nfn area(p: &P) -> i32 {\n\n  p.x*p.y\n\n}\n",
  };
  for (const [name, source] of Object.entries(cases)) {
    it(`formats ${name} to the compiler's canonical text`, async () => {
      assert.equal(await format(source), formatResult(source).text, name);
    });
  }

  it("formats a comment inside an extern class body to the canonical placement", async () => {
    // The characterized refusal: the extern member walk never offered the
    // comment machinery, so this shape came back untouched with the comment
    // reported unplaced. The body now places it like any member list's.
    const src = 'extern "ns" class W {\n  // c\n  new(w: i32);\n}\n';
    const result = formatResult(src);
    assert.equal(result.diagnostics.length, 0);
    assert.equal(result.unplacedComments, 0, "the comment places now");
    assert.equal(result.changed, false, "the shape above is already canonical");
    assert.equal(await format(src), result.text, "the plugin answers the same bytes");
    assert.equal(await format(await format(src)), result.text, "fmt∘fmt is fmt");
  });
});

describe("the canonical form is the whole truth", () => {
  it("prettier's layout options get no vote", async () => {
    for (const options of [{ printWidth: 20 }, { tabWidth: 8, useTabs: true }, { semi: false }]) {
      assert.equal(await format(messy, options), canonical, JSON.stringify(options));
    }
  });

  it("endOfLine stays prettier's presentation call, as for any language", async () => {
    // The canonical text is decided by the formatter; `endOfLine` only
    // converts its line endings afterwards, exactly like it would for a
    // language with its own AST.
    assert.equal(await format(messy, { endOfLine: "crlf" }), canonical.replace(/\n/g, "\r\n"));
  });

  it("a leading BOM rides through the format", async () => {
    const formatted = await format("\uFEFF" + messy);
    assert.ok(formatted.startsWith("\uFEFF"), "the BOM survives");
    assert.equal(formatted.slice(1), canonical);
  });
});
