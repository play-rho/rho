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
 * future spelling, never the generic found-word wording. `defer`, `ext`,
 * `use`, `async` and `await` are no longer among them: their forms landed
 * (the deferred statements, the extension blocks, the dotted module
 * binding, the async fn declaration and the await expression), the words
 * are wired, and the pins below keep the still-unwired spellings (a pin row
 * leaves with the wiring, like `defer`'s did).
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
    // `ext` left the reserved set when the extension blocks landed: the
    // block header carries the methods added to a type from any module, and
    // the plain spelling compiles.
    const result = check(
      "struct Pt { x: i32 }\next Pt {\n  fn x3(self) -> i32 { self.x * 3 }\n}\nfn main() -> i32 {\n  let p = Pt { x: 4 };\n  return p.x3();\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("the wired statement: `defer` parses and checks as the deferred action", () => {
    // `defer` left the reserved set when its statement landed: the word
    // carries the block-scoped action now, and the plain spelling compiles.
    const result = check(
      "fn log() {}\nfn main() -> i32 {\n  defer log();\n  return 0;\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("the wired declaration: `use` parses as the dotted module binding", () => {
    // `use` left the reserved set when its declaration landed: the parser
    // accepts the dotted path and the alias, and the single-file check's
    // one refusal is the resolution-path law (E0209) — the declaration
    // itself parsed clean.
    const parsed = check("use graphics.linalg.transform as xf;\nfn main() -> i32 { 0 }");
    assert.equal(parsed.ok, false);
    assert.deepEqual(
      parsed.diagnostics.map((d) => d.code),
      ["E0209"],
      JSON.stringify(parsed.diagnostics),
    );
    assert.ok(
      parsed.diagnostics[0]!.message.includes("a single-file program cannot resolve them"),
      JSON.stringify(parsed.diagnostics),
    );
  });

  it("the wired declaration: `async fn` parses and `await` checks in its body", () => {
    // `async` and `await` left the reserved set when their constructs
    // landed: the parser accepts the async fn declaration and the await
    // prefix expression, and the position law holds them inside async fn
    // bodies only — outside one the refusal names the enclosing function
    // (E0249), not a reserved-word pin.
    const outside = check('extern "env" async fn fetch(url: string) -> string;\nfn main() -> i32 { let x = await fetch("u"); return 0; }');
    assert.equal(outside.ok, false);
    assert.deepEqual(
      outside.diagnostics.map((d) => d.code),
      ["E0252"],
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
