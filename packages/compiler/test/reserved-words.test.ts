import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile } from "../src/index.js";

/**
 * The reserved words (with `derive` from the Eq/Cmp landing): the lexer
 * carries `derive` as a keyword for the roadmap's unwired construct, so the
 * word cannot drift into use as an identifier before its construct lands.
 * Every position that expects an identifier — a binding, a parameter, a
 * field, a function name, a type name, an expression start — refuses with
 * the pin the word is saved for: one pointed diagnostic (E0100) naming the
 * future spelling, never the generic found-word wording. `defer`,
 * `async` and `await` are not among them: their forms are in the language
 * (the deferred statements, the async fn declaration and the await
 * expression), the words are wired, and the pins below keep the
 * still-unwired spellings (a pin row leaves with its wiring). `ext` left
 * with its wiring too — the extension block's word spells as a contextual
 * keyword at item position (`ext[T] List[T] { ... }`, the law `value struct`
 * spells) and is an ordinary identifier in every other position; the
 * contextual-law block below pins both halves.
 */

const PINS: readonly { word: string; message: string; example: string }[] = [
  {
    word: "derive",
    message: "'derive' is a reserved word — reserved for a future '#[derive]' pin",
    example: "derived",
  },
];

describe("reserved words: the lexer carries the unwired constructs", () => {
  for (const { word, message } of PINS) {
    it(`a binding named '${word}' refuses with the pin`, () => {
      const result = check(`fn main() -> i32 { let ${word} = 1; return 0; }`);
      assert.equal(result.ok, false);
      const hit = result.diagnostics.find((d) => d.code === "E0100");
      assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
      assert.equal(hit.message, message);
    });

    it(`a function named '${word}' refuses with the pin`, () => {
      const result = check(`fn ${word}() -> i32 { 0 }\nfn main() -> i32 { 0 }`);
      assert.equal(result.ok, false);
      const hit = result.diagnostics.find((d) => d.code === "E0100");
      assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
      assert.equal(hit.message, message);
    });

    it(`a type named '${word}' refuses with the pin`, () => {
      const result = check(`struct ${word} { x: i32 }\nfn main() -> i32 { 0 }`);
      assert.equal(result.ok, false);
      const hit = result.diagnostics.find((d) => d.code === "E0100");
      assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
      assert.equal(hit.message, message);
    });

    it(`a field named '${word}' refuses with the pin`, () => {
      const result = check(`struct S { ${word}: i32 }\nfn main() -> i32 { 0 }`);
      assert.equal(result.ok, false);
      const hit = result.diagnostics.find((d) => d.code === "E0100");
      assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
      assert.equal(hit.message, message);
    });

    it(`an expression position spelled '${word}' refuses with the pin`, () => {
      const result = check(`fn main() -> i32 { ${word}; return 0; }`);
      assert.equal(result.ok, false);
      const hit = result.diagnostics.find((d) => d.code === "E0100");
      assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
      assert.equal(hit.message, message);
    });
  }

  it("the wired construct: `ext` parses as the extension block and its methods dispatch", () => {
    // `ext` is the extension block's word: the block header carries the
    // methods added to a type from any module, and the plain spelling
    // compiles. The word reads contextually at item position — no keyword
    // token stands behind it — so the block survives beside the identifier
    // law the next test pins.
    const result = check(
      "struct Pt { x: i32 }\next Pt {\n  fn x3(self) -> i32 { self.x * 3 }\n}\nfn main() -> i32 {\n  let p = Pt { x: 4 };\n  return p.x3();\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("`ext` is an ordinary identifier in every position an identifier takes", () => {
    // The extension block's word is contextual: a binding, a parameter, a
    // function name, a field and an expression all take the spelling, and
    // the program runs end to end.
    const run = compile(
      "struct Ext { x: i32 }\nfn ext(ext: i32) -> i32 { return ext; }\nfn main() -> i64 {\n  let ext = ext(3);\n  let e = Ext { x: 4 };\n  return ext + e.x;\n}",
    );
    assert.equal(run.ok, true, JSON.stringify(run.diagnostics));
    assert.deepEqual(run.diagnostics, [], JSON.stringify(run.diagnostics));
  });

  it("a type named `ext` checks like any lowercase type name: the naming lint, not a refusal", () => {
    // The type position accepts the word too. What answers is the ordinary
    // W0002 naming-style voice (a lowercase type name), the same warning a
    // type named `pair` earns — never the reserved-word pin, which is gone.
    const result = check("struct ext { x: i32 }\nfn main() -> i32 {\n  let e = ext { x: 1 };\n  return e.x;\n}");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(
      result.diagnostics.some((d) => d.code === "E0100"),
      false,
      JSON.stringify(result.diagnostics),
    );
    assert.deepEqual(
      result.diagnostics.filter((d) => d.code === "W0002").map((d) => d.code),
      ["W0002"],
      JSON.stringify(result.diagnostics),
    );
  });

  it("no pin remains behind: `ext` spells no reserved-word refusal anywhere", () => {
    // The old pin's exact voice — the reserved-word message naming a future
    // 'ext' extension impl — is gone from the language: an identifier
    // expectation met by `ext` accepts the name, and no diagnostic carries
    // the future-impl wording.
    const result = check("fn main() -> i32 { let ext = 1; return ext; }");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(
      result.diagnostics.some((d) => d.message.includes("'ext' is a reserved word")),
      false,
      JSON.stringify(result.diagnostics),
    );
    assert.equal(
      result.diagnostics.some((d) => d.message.includes("extension impl")),
      false,
      JSON.stringify(result.diagnostics),
    );
  });

  it("the wired statement: `defer` parses and checks as the deferred action", () => {
    // `defer` is the deferred statement's word: the word carries the
    // block-scoped action, and the plain spelling compiles.
    const result = check(
      "fn log() {}\nfn main() -> i32 {\n  defer log();\n  return 0;\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("`use` is an ordinary identifier and starts no declaration", () => {
    // `use` is nobody's keyword: `import "..."` is the one module-binding
    // declaration, and the word reads as a plain name in every position an
    // identifier is expected.
    const binding = compile("fn main() -> i64 { let use = 7; return use; }");
    assert.equal(binding.ok, true, JSON.stringify(binding.diagnostics));
    const param = compile("fn f(use: i32) -> i32 { use }\nfn main() -> i32 { f(1) }");
    assert.equal(param.ok, true, JSON.stringify(param.diagnostics));
    // A dotted `use ...` line at item position is the top-level shape it is
    // not: the item expectation refuses it (E0100) and no module binds.
    const item = check("use graphics.linalg.transform as xf;\nfn main() -> i32 { 0 }");
    assert.equal(item.ok, false);
    assert.ok(
      item.diagnostics.every(
        (d) => d.code === "E0100" && d.message.includes("expected top-level item"),
      ),
      JSON.stringify(item.diagnostics),
    );
  });

  it("the wired declaration: `async fn` parses and `await` checks in its body", () => {
    // `async` and `await` are the asynchronous forms' words: the parser
    // accepts the async fn declaration and the await prefix expression,
    // and the position law holds them inside async fn
    // bodies only — outside one the refusal names the enclosing function
    // (E0316), not a reserved-word pin.
    const outside = check('extern "env" async fn fetch(url: string) -> string;\nfn main() -> i32 { let x = await fetch("u"); return 0; }');
    assert.equal(outside.ok, false);
    assert.deepEqual(
      outside.diagnostics.map((d) => d.code),
      ["E0316"],
      JSON.stringify(outside.diagnostics),
    );
    assert.ok(outside.diagnostics[0]!.message.includes("'main' is not async"), JSON.stringify(outside.diagnostics));
  });

  it("the refusal names the fix: rename, with the example spelling legal", () => {
    const result = check("fn main() -> i32 { let derive = 1; return 0; }");
    const hit = result.diagnostics.find((d) => d.code === "E0100");
    assert.ok(hit !== undefined);
    assert.ok(
      (hit.help ?? "").includes("rename the binding"),
      `the fix clause names the rename: ${hit.help}`,
    );
    assert.ok(
      (hit.help ?? "").includes("no spelling with 'derive' compiles today"),
      `the fix clause states the wall: ${hit.help}`,
    );
    // The example spelling is an ordinary name that compiles and runs.
    const run = compile("fn main() -> i64 { let deferred = 7; return deferred; }");
    assert.equal(run.ok, true, JSON.stringify(run.diagnostics));
  });

  it("every longer identifier stays an ordinary name", () => {
    const run = compile(
      "fn main() -> i64 {\n  let deferred = 1;\n  let uses = 2;\n  let extras = 3;\n  let asyncTask = 4;\n  let awaited = 5;\n  return deferred + uses + extras + asyncTask + awaited;\n}",
    );
    assert.equal(run.ok, true, JSON.stringify(run.diagnostics));
    assert.deepEqual(run.diagnostics, [], JSON.stringify(run.diagnostics));
  });

  it("a parameter spelled with a reserved word refuses once; each body mention is its own site, no cascade", () => {
    // The name refuses once; nothing derives from it (no type-error trail
    // behind the failed declaration).
    const once = check("fn probe(derive: i32) -> i32 { return 0; }\nfn main() -> i32 { 0 }");
    assert.equal(once.ok, false);
    const onceHits = once.diagnostics.filter((d) => d.code === "E0100");
    assert.equal(onceHits.length, 1, JSON.stringify(once.diagnostics));
    assert.equal(once.diagnostics.length, 1, JSON.stringify(once.diagnostics));
    // A body mention is a second written position with its own refusal.
    const twice = check("fn probe(derive: i32) -> i32 { return derive; }\nfn main() -> i32 { 0 }");
    assert.equal(
      twice.diagnostics.filter((d) => d.code === "E0100").length,
      2,
      JSON.stringify(twice.diagnostics),
    );
  });
});
