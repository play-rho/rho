/**
 * The TextMate grammar, driven through the real tokenizer engine VS Code
 * itself runs (vscode-textmate + vscode-oniguruma, the same packages in the
 * editor's bundle) over the language's newer shapes: slice views
 * (`xs[a..b]`), field-path views (`img.data[1..3]`), `dyn Trait`, match
 * patterns (`0..3 =>`, variant arms), and string interpolation `${...}`
 * (nested strings and format specs included). A wrong rule, a rule in the
 * wrong order, or a rule another rule shadows would show up here as a wrong
 * scope — the regex-level checks in `grammar.test.mjs` cannot see those,
 * because they never run the engine.
 */

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import textmate from "vscode-textmate";
import oniguruma from "vscode-oniguruma";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let scopesOf;

before(async () => {
  await oniguruma.loadWASM(
    readFileSync(join(ROOT, "node_modules", "vscode-oniguruma", "release", "onig.wasm")),
  );
  const { Registry, parseRawGrammar, INITIAL } = textmate;
  const grammarJson = readFileSync(join(ROOT, "syntaxes", "rho.tmLanguage.json"), "utf8");
  const registry = new Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (sources) => new oniguruma.OnigScanner(sources),
      createOnigString: (string) => oniguruma.createOnigString(string),
    }),
    loadGrammar: async (scopeName) =>
      scopeName === "source.rho"
        ? parseRawGrammar(grammarJson, "rho.tmLanguage.json")
        : null,
  });
  const grammar = await registry.loadGrammar("source.rho");
  scopesOf = (source) => {
    const tokens = [];
    let ruleStack = INITIAL;
    for (const line of source.split("\n")) {
      const result = grammar.tokenizeLine(line, ruleStack);
      ruleStack = result.ruleStack;
      for (const token of result.tokens) {
        tokens.push({
          text: line.slice(token.startIndex, token.endIndex),
          scopes: token.scopes.filter((scope) => scope !== "source.rho"),
        });
      }
    }
    return tokens;
  };
});

/**
 * The token spelling `text` must carry `scope` among its scopes, and no
 * token of the same spelling may carry a different pattern scope — the
 * precise face, not a superset, so a rule that over-paints fails too.
 */
function assertScope(tokens, text, scope) {
  const carrying = tokens.filter(
    (token) => token.text === text && token.scopes.includes(scope),
  );
  assert.ok(
    carrying.length > 0,
    `'${text}' should carry '${scope}' (tokens: ` +
      JSON.stringify(tokens.map((token) => [token.text, token.scopes])),
  );
  const other = tokens.find(
    (token) =>
      token.text === text &&
      token.scopes.length > 0 &&
      !token.scopes.includes(scope),
  );
  assert.equal(
    other,
    undefined,
    `'${text}' also appears with a different face: ` +
      JSON.stringify(tokens.filter((token) => token.text === text)),
  );
}

/**
 * The identifier `word` must stay uncolored: unscoped runs merge with the
 * whitespace around them, so the check is that no scoped token's text
 * contains the word at all.
 */
function assertUnscoped(tokens, word) {
  const painted = tokens.filter(
    (token) => token.text.includes(word) && token.scopes.length > 0,
  );
  assert.deepEqual(
    painted,
    [],
    `'${word}' should stay uncolored (painted tokens containing it: ` +
      JSON.stringify(painted.map((token) => [token.text, token.scopes])) +
      ")",
  );
}

describe("the TextMate grammar under the real tokenizer engine", () => {
  it("tokenizes a slice view: the range operator, the window's numbers and the re-slice call", async () => {
    const tokens = scopesOf("  let head = xs[1..xs.len() - 1];");
    assertScope(tokens, "..", "keyword.operator.range.rho");
    assertScope(tokens, "1", "constant.numeric.integer.rho");
    assertScope(tokens, "len", "entity.name.function.call.rho");
    assertScope(tokens, "-", "keyword.operator.arithmetic.rho");
    assertScope(tokens, "[", "punctuation.brackets.square.rho");
    assertUnscoped(tokens, "head");
    assertUnscoped(tokens, "xs");
  });

  it("gives an inclusive range's ..= the range face, never a bare ..", async () => {
    const tokens = scopesOf("for n in 0..=10 {");
    assertScope(tokens, "..=", "keyword.operator.range.rho");
    assertScope(tokens, "0", "constant.numeric.integer.rho");
    assertScope(tokens, "10", "constant.numeric.integer.rho");
    assert.ok(
      !tokens.some((token) => token.text === ".."),
      "no separate .. token: at its position ..= wins (got: " +
        JSON.stringify(tokens.map((token) => token.text)) +
        ")",
    );
  });

  it("tokenizes a field-path view: the dot accessor, the unscoped field, the range", async () => {
    const tokens = scopesOf("  let view = img.data[0..2];");
    assertScope(tokens, ".", "punctuation.accessor.dot.rho");
    assertScope(tokens, "..", "keyword.operator.range.rho");
    assertScope(tokens, "0", "constant.numeric.integer.rho");
    assertScope(tokens, "2", "constant.numeric.integer.rho");
    assertUnscoped(tokens, "data");
    assertUnscoped(tokens, "view");
    assertUnscoped(tokens, "img");
  });

  it("paints dyn and the trait name it borrows", async () => {
    const tokens = scopesOf("fn render(s: dyn Shape) -> i32 { 0 }");
    assertScope(tokens, "dyn", "keyword.declaration.rho");
    assertScope(tokens, "Shape", "entity.name.type.rho");
    assertScope(tokens, "render", "entity.name.function.rho");
  });

  it("tokenizes match patterns: range arms, variant arms, the catch-all", async () => {
    const source = [
      "match value {",
      "  0..3 => 0,",
      "  Tree.Fork(left, v, right) => 1,",
      "  _ => 2,",
      "}",
    ].join("\n");
    const tokens = scopesOf(source);
    assertScope(tokens, "..", "keyword.operator.range.rho");
    assertScope(tokens, "0", "constant.numeric.integer.rho");
    assertScope(tokens, "3", "constant.numeric.integer.rho");
    assertScope(tokens, "Tree", "entity.name.type.rho");
    assertScope(tokens, ".", "punctuation.accessor.dot.rho");
    assertScope(tokens, "Fork", "entity.name.type.rho");
    assertScope(tokens, "=>", "keyword.operator.arrow.rho");
    assertUnscoped(tokens, "left");
    assertUnscoped(tokens, "_");
  });

  it("recurses into string interpolation, nested strings included", async () => {
    const tokens = scopesOf('  let s = "n=${1 + 1} and ${f("x")}";');
    assertScope(tokens, "${", "punctuation.definition.interpolation.begin.rho");
    assertScope(tokens, "}", "punctuation.definition.interpolation.end.rho");
    const ones = tokens.filter((token) => token.text === "1");
    assert.ok(
      ones.length === 2 && ones.every((token) => token.scopes.includes("meta.interpolation.rho")),
      "both hole literals ride under meta.interpolation (got: " +
        JSON.stringify(tokens.map((token) => [token.text, token.scopes])) +
        ")",
    );
    const x = tokens.find((token) => token.text === "x");
    assert.ok(
      x !== undefined &&
        x.scopes.includes("meta.interpolation.rho") &&
        x.scopes.includes("string.quoted.double.rho"),
      "the nested string's content keeps the string face under the interpolation",
    );
    assertScope(tokens, "+", "keyword.operator.arithmetic.rho");
    assertScope(tokens, "f", "entity.name.function.call.rho");
  });

  it("lands format-spec digits on the numeric faces through the recursion", async () => {
    const tokens = scopesOf('  let t = "pi=${pi:5.2} and ${code:08}";');
    assertScope(tokens, "5.2", "constant.numeric.float.rho");
    assertScope(tokens, "08", "constant.numeric.integer.rho");
    const colons = tokens.filter((token) => token.text === ":");
    assert.ok(
      colons.length === 2 &&
        colons.every((token) => token.scopes.includes("punctuation.separator.colon.rho")),
      "the spec's colons are the separator face (got: " +
        JSON.stringify(tokens.map((token) => [token.text, token.scopes])) +
        ")",
    );
  });

  it("gives a slice type and its element type their own faces", async () => {
    const tokens = scopesOf("fn total(v: Slice[i32]) -> i32 { 0 }");
    assertScope(tokens, "Slice", "support.type.builtin.rho");
    assertScope(tokens, "i32", "storage.type.primitive.rho");
    assertScope(tokens, "total", "entity.name.function.rho");
  });

  it("colors a raw triple-quoted string as one string: bare quotes stay content", async () => {
    const tokens = scopesOf('  let s = """a "b" c""";');
    const content = tokens.find((token) => token.text === 'a "b" c');
    assert.ok(
      content !== undefined && content.scopes.includes("string.quoted.triple.raw.rho"),
      "the raw content rides the triple-quoted string face (tokens: " +
        JSON.stringify(tokens.map((token) => [token.text, token.scopes])) +
        ")",
    );
    const delims = tokens.filter((token) => token.text === '"""');
    assert.equal(delims.length, 2, "both delimiters tokenize: " + JSON.stringify(tokens));
    assert.ok(delims[0].scopes.includes("punctuation.definition.string.begin.rho"));
    assert.ok(delims[1].scopes.includes("punctuation.definition.string.end.rho"));
    assert.ok(
      delims.every((token) => token.scopes.includes("string.quoted.triple.raw.rho")),
      "both delimiters sit under the raw string's scope",
    );
  });

  it("colors an associated member's keyword and name in trait and impl bodies", async () => {
    // The trait's requirement spelling and the impl's binding share the
    // `type` keyword face; the member name carries the associated-type face.
    const traitTokens = scopesOf("trait Iter { type Item; }");
    const traitKeyword = traitTokens.find((token) => token.text === "type");
    assert.ok(
      traitKeyword !== undefined && traitKeyword.scopes.includes("keyword.declaration.associated.rho"),
      "the trait's `type` keyword paints (tokens: " + JSON.stringify(traitTokens) + ")",
    );
    const traitName = traitTokens.find((token) => token.text === "Item");
    assert.ok(
      traitName !== undefined && traitName.scopes.includes("entity.name.type.associated.rho"),
      "the member name paints",
    );

    const implTokens = scopesOf("impl Iter for C { type Item = i32; }");
    const implName = implTokens.find((token) => token.text === "Item");
    assert.ok(
      implName !== undefined && implName.scopes.includes("entity.name.type.associated.rho"),
      "the binding's name paints (tokens: " + JSON.stringify(implTokens) + ")",
    );
    // A variable named `type` is an ordinary identifier: the rule needs
    // `type <name>`, and an equals alone never matches.
    const varTokens = scopesOf("  let type = 5;");
    const name = varTokens.find((token) => token.text.includes("type"));
    assert.ok(
      name !== undefined && !name.scopes.some((scope) => scope.startsWith("keyword.declaration")),
      "a binding named `type` stays an identifier (tokens: " + JSON.stringify(varTokens) + ")",
    );
  });

  it("paints the raw string's guard backslash as the escape face and closes on the next run", async () => {
    const tokens = scopesOf('  let t = """x\\"""y""";');
    const guard = tokens.find((token) => token.text === "\\");
    assert.ok(
      guard !== undefined && guard.scopes.includes("constant.character.escape.rho"),
      "the guard backslash carries the escape face (tokens: " +
        JSON.stringify(tokens.map((token) => [token.text, token.scopes])) +
        ")",
    );
    const content = tokens.find((token) => token.text === '"""y');
    assert.ok(
      content !== undefined && content.scopes.includes("string.quoted.triple.raw.rho"),
      "the quotes after the guard stay content between the delimiters (tokens: " +
        JSON.stringify(tokens.map((token) => [token.text, token.scopes])) +
        ")",
    );
  });
});
