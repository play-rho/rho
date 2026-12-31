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
 *   re-attaches it to the answer);
 * - the node prettier's offset plumbing sees: the span is the input's, and
 *   a refusal's answer is the input itself, so span and answer agree there;
 * - range formatting never mangles: a strict sub-range (the format-on-save
 *   offsets) comes back untouched, the whole-document range formats;
 * - the cursor offset rides prettier's mapping while the bytes stay
 *   canonical, over astral characters and over a refusal alike;
 * - the pragma options meet no pragma vocabulary: the plugin declares no
 *   `hasPragma`, so `requirePragma` gates nothing and `insertPragma`
 *   inserts nothing — the canonical bytes either way;
 * - `endOfLine` rides prettier's presentation layer over the untouched
 *   answer too: a refused CRLF file keeps its content under the default
 *   `lf` (prettier normalizes the input before the parser runs) and comes
 *   back byte for byte under `auto` and `crlf`;
 * - files with nothing or only noise to lay out: empty, whitespace-only,
 *   comment-only, tab-indented, multi-statement lines, trailing whitespace;
 * - comments at odd offsets through the plugin entry: at EOF without a
 *   trailing newline, before the first import, at column 0 inside a block,
 *   stacked, between items, inside a match arm's block and between two
 *   arms — parity, fixpoint, survival every time; a comment with no slot
 *   in any unit (an arm's value position, between the generics, between
 *   the parameters, in a type position) rides back byte for byte under
 *   the unplacedComments law;
 * - the extern host surfaces: the extern class's member kinds (the
 *   constructor, a static, the methods, the accessor pair) and the bare
 *   extern type; a comment between the members places like any member
 *   list's, while a comment the body walk has no slot for (inside a
 *   member's parameter list) is refused and the input rides back.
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

/** The same front end with a cursor to map. */
function formatWithCursor(source, cursorOffset, extra = {}) {
  return prettier.formatWithCursor(source, { parser: "rho", plugins: [rhoPlugin], cursorOffset, ...extra });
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

describe("the node prettier's offset plumbing sees", () => {
  it("spans the input, while the attached text is the canonical answer", () => {
    const node = rhoPlugin.parsers.rho.parse(messy);
    assert.equal(node.type, "rho-document");
    assert.equal(rhoPlugin.parsers.rho.locStart(node), 0);
    assert.equal(rhoPlugin.parsers.rho.locEnd(node), messy.length);
    assert.equal(node.text, canonical, "the answer is the canonical text");
    assert.notEqual(canonical.length, messy.length, "the canonical text's length differs from the span");
  });

  it("carries the input itself when the formatter refuses, so span and answer agree", () => {
    const broken = "fn f( { return 1; }\n";
    const node = rhoPlugin.parsers.rho.parse(broken);
    assert.equal(node.text, broken, "the refusal's answer is exactly the input");
    assert.equal(rhoPlugin.parsers.rho.locEnd(node), broken.length);
  });
});

describe("range formatting never mangles", () => {
  it("hands a strict sub-range back untouched — never a partial splice", async () => {
    const source = "let a = 1;\n" + messy + "let b = 2;\n";
    assert.equal(await format(source, { rangeStart: 15, rangeEnd: 40 }), source);
    assert.equal(await format(messy, { rangeStart: 10, rangeEnd: 30 }), messy);
  });

  it("the whole document as the range formats to canonical", async () => {
    assert.equal(await format(messy, { rangeStart: 0, rangeEnd: messy.length }), canonical);
  });

  it("a degenerate range comes back untouched", async () => {
    assert.equal(await format(messy, { rangeStart: 10, rangeEnd: 10 }), messy);
  });
});

describe("the cursor offset rides prettier's mapping, never the bytes", () => {
  it("bytes stay canonical for cursors at the edges and the middle", async () => {
    for (const cursorOffset of [0, 10, messy.length]) {
      const { formatted, cursorOffset: mapped } = await formatWithCursor(messy, cursorOffset);
      assert.equal(formatted, canonical, `cursor ${cursorOffset}`);
      assert.equal(typeof mapped, "number", `cursor ${cursorOffset} maps to a number`);
      assert.ok(mapped === -1 || (mapped >= 0 && mapped <= formatted.length), `cursor ${cursorOffset} -> ${mapped} lands in the answer`);
    }
  });

  it("the cursor stays in bounds across astral characters the formatter respaces", async () => {
    const astral = 'fn main() -> i32 {\n  let s="🦀✨";\n  let y=2;\n  y\n}\n';
    const answer = formatResult(astral).text;
    for (const cursorOffset of [5, 28, 30, 32, astral.length]) {
      const { formatted, cursorOffset: mapped } = await formatWithCursor(astral, cursorOffset);
      assert.equal(formatted, answer, `cursor ${cursorOffset}`);
      assert.ok(mapped >= 0 && mapped <= formatted.length, `cursor ${cursorOffset} -> ${mapped} lands in the answer`);
    }
  });

  it("a refused file keeps its bytes and the cursor it was asked about", async () => {
    const broken = "fn f( {\n";
    const { formatted, cursorOffset } = await formatWithCursor(broken, 5);
    assert.equal(formatted, broken);
    assert.equal(cursorOffset, 5);
  });
});

describe("the pragma options meet no pragma vocabulary", () => {
  it("requirePragma gates nothing — the parser declares no hasPragma", async () => {
    assert.equal(await format(messy, { requirePragma: true }), canonical);
  });

  it("insertPragma inserts nothing", async () => {
    assert.equal(await format(messy, { insertPragma: true }), canonical);
  });
});

describe("endOfLine over the untouched answer, not just the formatted one", () => {
  const crlfMessy = messy.replace(/\n/g, "\r\n");
  const crlfBroken = "fn f( {\r\n  return 1;\r\n}\r\n";
  const crlfUnplaceable = "fn main() -> i32 {\r\n  let x /* mid */ = 1;\r\n  x\r\n}\r\n";

  it("auto answers the canonical text in the input's own endings", async () => {
    assert.equal(await format(crlfMessy, { endOfLine: "auto" }), canonical.replace(/\n/g, "\r\n"));
    assert.equal(await format(messy, { endOfLine: "auto" }), canonical);
  });

  it("a refused CRLF file keeps its content under the default lf, endings normalized", async () => {
    const answer = await format(crlfBroken);
    assert.equal(answer, crlfBroken.replace(/\r\n/g, "\n"), "the content is untouched");
    assert.notEqual(answer, crlfBroken, "prettier normalizes the input before the parser runs");
  });

  it("auto and crlf hand a refused file back byte for byte", async () => {
    assert.equal(await format(crlfBroken, { endOfLine: "auto" }), crlfBroken);
    assert.equal(await format(crlfBroken, { endOfLine: "crlf" }), crlfBroken);
  });

  it("an unplaceable comment survives a CRLF file byte for byte under auto", async () => {
    assert.equal(await format(crlfUnplaceable, { endOfLine: "auto" }), crlfUnplaceable);
  });

  it("a BOM rides over a refused file too", async () => {
    const bomBroken = "\uFEFF" + "fn f( {\n  return 1;\n}\n";
    assert.equal(await format(bomBroken), bomBroken);
  });
});

describe("files with nothing or only noise to lay out", () => {
  it("the empty file answers the empty file", async () => {
    assert.equal(await format(""), "");
  });

  it("whitespace-only collapses to nothing, like the formatter's own answer", async () => {
    const source = "   \n\n";
    assert.equal(formatResult(source).text, "");
    assert.equal(await format(source), "");
  });

  it("a comment-only file keeps its comment and is its own fixpoint", async () => {
    const source = "// just a note\n";
    assert.equal(await format(source), source);
  });

  it("tab-indented input lands on the canonical spaces", async () => {
    const tabbed = "fn main() -> i32 {\n\tlet total=1;\n\t\ttotal+0\n}\n";
    assert.equal(await format(tabbed), canonical);
  });

  it("several statements on one line split onto their own lines", async () => {
    const packed = "fn main() -> i32 {\n  let a=1; let b=2; a+b\n}\n";
    assert.equal(
      await format(packed),
      "fn main() -> i32 {\n  let a = 1;\n  let b = 2;\n  a + b\n}\n",
    );
  });

  it("trailing whitespace on every line changes nothing in the answer", async () => {
    const trailing = "fn main() -> i32 {\n  let total=1;   \n  total+0   \n}   \n";
    assert.equal(await format(trailing), canonical);
  });
});

describe("comments at odd offsets through the plugin entry", () => {
  const shapes = {
    "on the last line, without a trailing newline": "fn main() -> i32 {\n  0\n}\n// tail",
    "before the first import": "// header\nimport \"std/io\";\nfn main() -> i32 {\n  print(\"x\");\n  0\n}\n",
    "at column 0 inside a block": "fn main() -> i32 {\n// odd\n  0\n}\n",
    "stacked above and beside a statement": "fn main() -> i32 {\n  // a\n  // b\n  let x=1; // c\n  x\n}\n",
    "in a block comment after the closing brace": "fn main() -> i32 {\n  0\n}\n/* last */",
    "between two items": "fn a() -> i32 {\n  1\n}\n// between\nfn b() -> i32 {\n  2\n}\n",
    "in a doc comment on a function": "/// docs on f\nfn f() -> i32 {\n  1\n}\n",
    "inside a match arm's block":
      "fn main() -> i32 {\n  let x = match 0 {\n    0 => {\n      // c\n      1\n    },\n    _ => 2,\n  };\n  x\n}\n",
    "between two match arms":
      "fn main() -> i32 {\n  let x = match 0 {\n    0 => 1,\n    // c\n    _ => 2,\n  };\n  x\n}\n",
  };
  for (const [name, source] of Object.entries(shapes)) {
    it(`keeps a comment ${name} — parity, fixpoint, survival`, async () => {
      const once = await format(source);
      assert.equal(once, formatResult(source).text, "parity with the formatter's canonical text");
      const comments = source.match(/(?:\/\/|\/\*)[^\n]*/g) ?? [];
      assert.ok(comments.length > 0, "the fixture carries a comment");
      for (const comment of comments) {
        assert.ok(once.includes(comment), `${comment} survives`);
      }
      assert.equal(await format(once), once, "fmt∘fmt is fmt");
    });
  }

  it("a comment with no slot in any unit rides back byte for byte — the unplacedComments law", async () => {
    // The characterized refusals: the interiors no placement walk offers
    // a line to — an arm's value position, the space between two generic
    // arguments, the space between two parameters, and a type position —
    // parse clean, place nowhere, and come back exactly as they arrived
    // through both faces (the same verdict every declaration header's
    // interior comment gets).
    const interiors = {
      "in an arm's value position":
        "fn main() -> i32 {\n  let x = match 0 {\n    0 => /* c */ 1,\n    _ => 2,\n  };\n  x\n}\n",
      "between the generics":
        "fn main() -> i32 {\n  let m: Map[i32, /* c */ string] = Map.new();\n  m\n}\n",
      "between the parameters": "fn f(a: i32, /* c */ b: i32) -> i32 {\n  a + b\n}\n",
      "in a type position": "fn main() -> i32 {\n  let x: /* c */ i32 = 1;\n  x\n}\n",
    };
    for (const [name, source] of Object.entries(interiors)) {
      const result = formatResult(source);
      assert.equal(result.diagnostics.length, 0, `${name}: the program parses`);
      assert.ok(result.unplacedComments > 0, `${name}: the formatter cannot place the comment`);
      assert.equal(result.text, source, `${name}: the formatter answers the source untouched`);
      assert.equal(await format(source), source, `${name}: the plugin answers the same bytes`);
    }
  });
});

describe("the extern host surfaces through the plugin", () => {
  const externMessy = [
    'extern "rho_demo" type Handle;',
    "",
    'extern "rho_demo" class Window {',
    "  new(width: i32);",
    "  static fn open(title: string) -> Window;",
    "    fn resize(self, w: i32, h: i32);",
    "}",
    "",
  ].join("\n");

  it("the class's member kinds and the bare type land on the canonical text", async () => {
    const externCanonical = formatResult(externMessy).text;
    assert.equal(await format(externMessy), externCanonical);
    assert.equal(await format(externCanonical), externCanonical, "the canonical form is its own fixpoint");
  });

  it("a comment between the members places; an interior comment is refused — the input rides back", async () => {
    const commented = [
      'extern "rho_demo" class Window {',
      "  // the constructor",
      "  new(width: i32);",
      "}",
      "",
    ].join("\n");
    const placed = formatResult(commented);
    assert.equal(placed.diagnostics.length, 0, "the program parses");
    assert.equal(placed.unplacedComments, 0, "the body walk places the member's lead comment");
    assert.equal(placed.text, commented, "the shape above is already canonical");
    assert.equal(await format(commented), placed.text, "the plugin answers the same bytes");
    // The characterized refusal: inside a member's parameter list no unit
    // offers the comment a line, so the never-lose-a-comment law leaves the
    // file byte-exact with the count (the same verdict every other
    // declaration header's interior comment gets).
    const interior = 'extern "rho_demo" class Window {\n  new(width /* c */: i32);\n}\n';
    const refused = formatResult(interior);
    assert.equal(refused.diagnostics.length, 0, "the program parses");
    assert.ok(refused.unplacedComments > 0, "the formatter cannot place the interior comment");
    assert.equal(refused.text, interior, "the formatter answers the source untouched");
    assert.equal(await format(interior), interior, "the plugin answers the same bytes");
  });
});
