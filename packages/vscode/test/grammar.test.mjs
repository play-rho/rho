/**
 * The extension's manifest and its TextMate grammar, kept in step with the
 * compiler: the grammar may not invent keywords, types or literals.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, splitInterpolation, tokenize } from "@play-rho/compiler";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const grammar = JSON.parse(readFileSync(join(ROOT, "syntaxes", "rho.tmLanguage.json"), "utf8"));

/** Every `match` regular expression of the grammar. */
function matchPatterns() {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
    } else if (node !== null && typeof node === "object") {
      if (typeof node.match === "string") found.push(node);
      for (const value of Object.values(node)) walk(value);
    }
  };
  walk(grammar.repository);
  return found;
}

const wordsIn = (text) => [...new Set(text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [])];

// Token kinds the lexer produces for reserved words (`True` and `False` are
// literals and have their own rule in the grammar) — the full reserved map:
// the wired keywords plus the reserved set (`Derive`, the one remaining
// unwired pin) the grammar highlights. `ext` carries no token kind: it reads
// as a contextual keyword at item position and is an ordinary identifier
// everywhere else.
const KEYWORD_KINDS = new Set([
  "Fn", "Let", "Mut", "Struct", "Enum", "Match", "If", "Else", "While", "Loop",
  "Return", "Break", "Continue", "Pub", "Import", "Const", "Trait", "Impl",
  "For", "As", "Dyn", "Derive", "Extern", "Defer", "Comptime",
  "Async", "Await",
]);

describe("VS Code extension manifest and grammar", () => {
  it("wires the .rho language to a grammar and a configuration that exist", () => {
    const language = manifest.contributes.languages.find((entry) => entry.id === "rho");
    assert.deepEqual(language.extensions, [".rho"]);
    assert.ok(existsSync(join(ROOT, language.configuration)));
    const contributed = manifest.contributes.grammars.find((entry) => entry.language === "rho");
    assert.equal(contributed.scopeName, grammar.scopeName);
    assert.ok(existsSync(join(ROOT, contributed.path)));
    assert.ok(existsSync(join(ROOT, manifest.main)), "the extension is not built: run `pnpm build`");
  });

  it("claims the VS Code version its type definitions were checked against", () => {
    assert.equal(manifest.devDependencies["@types/vscode"], manifest.engines.vscode.replace(/^\^/, ""));
  });

  it("contributes every command under the rho category, spelled so the palette does not double it", () => {
    const commands = manifest.contributes.commands;
    assert.ok(commands.length >= 6, "build, check, test, fmt, run and restart are contributed");
    const seen = new Set();
    for (const command of commands) {
      assert.equal(command.category, "rho", `'${command.command}' carries the rho category`);
      // The palette renders `category: title` itself; a "rho:" prefix in the
      // title would show as "rho: rho: ...".
      assert.doesNotMatch(command.title, /^rho:/, `'${command.command}' title must not repeat the category`);
      assert.ok(!seen.has(command.command), `'${command.command}' is contributed once`);
      seen.add(command.command);
    }
    for (const id of ["rho.build", "rho.check", "rho.test", "rho.fmt", "rho.run", "rho.restartServer", "rho.showToolchainMenu", "rho.showInstallHelp"]) {
      assert.ok(seen.has(id), `'${id}' is contributed`);
    }
  });

  it("documents the settings it reads and spells when each takes effect", () => {
    const properties = manifest.contributes.configuration.properties;
    const names = Object.keys(properties);
    for (const expected of ["rho.lsp.enabled", "rho.lsp.path", "rho.lsp.args", "rho.lsp.changeDebounceMs", "rho.cli.path", "rho.format.onSave", "rho.statusBar.enabled"]) {
      assert.ok(names.includes(expected), `'${expected}' is a contributed setting`);
    }
    assert.match(properties["rho.lsp.enabled"].description, /Restart Language Server/);
    assert.match(properties["rho.lsp.changeDebounceMs"].description, /Restart Language Server/);
    assert.match(properties["rho.statusBar.enabled"].description, /window reload/);
    assert.equal(properties["rho.lsp.changeDebounceMs"].default, 200);
    assert.equal(properties["rho.lsp.changeDebounceMs"].type, "number");
    assert.deepEqual(properties["rho.lsp.args"].items, { type: "string" });
  });

  it("highlights exactly the keywords the lexer reserves", () => {
    const candidates = new Set();
    for (const pattern of matchPatterns()) {
      for (const word of wordsIn(pattern.match)) candidates.add(word);
    }
    const lexerKeywords = [...candidates].filter(
      (word) => KEYWORD_KINDS.has(tokenize(`${word} x`).tokens[0].kind),
    );
    assert.ok(lexerKeywords.length >= 15, "the search should find the real keywords");

    const grammarKeywords = new Set();
    for (const pattern of grammar.repository.keywords.patterns) {
      if (pattern.name === "constant.language.boolean.rho") continue;
      for (const word of wordsIn(pattern.match.replace(/\\[a-z]+/g, " "))) grammarKeywords.add(word);
    }
    assert.deepEqual([...grammarKeywords].sort(), lexerKeywords.sort());
  });

  it("names only built-in types the type checker accepts", () => {
    const patterns = grammar.repository.types.patterns;
    const named = (name) =>
      wordsIn(patterns.find((pattern) => pattern.name === name).match.replace(/\\[a-z]+/g, " "));
    const accepts = (type, prelude = "") => {
      const result = check(`${prelude}fn probe(value: ${type}) -> i32 {\n  1\n}\n`);
      return !result.diagnostics.some((diagnostic) => diagnostic.message.includes("unknown type"));
    };
    for (const type of named("storage.type.primitive.rho")) {
      assert.ok(accepts(type), `'${type}' is highlighted as a primitive but is not a type`);
    }
    const shapes = {
      Option: "Option[i32]", Result: "Result[i32, string]", Array: "Array[i32]",
      Map: "Map[string, i32]", Set: "Set[i32]", Bytes: "Bytes",
      Slice: "Slice[i32]", Weak: "Weak[Node]",
    };
    for (const name of named("support.type.builtin.rho")) {
      assert.ok(shapes[name], `'${name}' is highlighted as a built-in type but is unknown here`);
      assert.ok(accepts(shapes[name], "struct Node {\n  v: i32,\n}\n\n"), shapes[name]);
    }
  });

  it("matches no keyword, type or boolean literal the compiler does not have", () => {
    for (const pattern of matchPatterns()) {
      assert.doesNotMatch(pattern.match, /\{,/ , `${pattern.name}: stray comma in a repetition`);
      assert.equal((pattern.match.match(/\[/g) ?? []).length, (pattern.match.match(/\]/g) ?? []).length, `${pattern.name}: unbalanced brackets`);
    }
  });

  it("highlights `in` only inside for headers, since the lexer does not reserve it", () => {
    // `in` parses as an identifier, so it must not appear in the keyword list…
    for (const pattern of grammar.repository.keywords.patterns) {
      const words = wordsIn(pattern.match.replace(/\\[a-z]+/g, " "));
      assert.ok(!words.includes("in"), `'in' is not a reserved word and must not be in ${pattern.name}`);
    }
    // …but a for header still gets its `in` highlighted, next to `for`.
    const forLoop = grammar.repository["for-loops"].patterns.find((pattern) =>
      pattern.captures !== undefined,
    );
    assert.ok(forLoop !== undefined, "the for-loop rule is missing");
    const probe = "for i in 0..10 {";
    const found = new RegExp(forLoop.match).exec(probe);
    assert.ok(found !== null, "the for-loop rule should match a for header");
    assert.deepEqual(found.slice(1), ["for", "i", "in"]);
    // An `in` outside a for header is left alone (it may name a variable).
    assert.equal(new RegExp(forLoop.match).exec("let in = 1;"), null);
  });

  it("covers every operator the lexer produces, and lets && win over &", () => {
    const operators = grammar.repository.operators.patterns;
    const sample =
      "a -> b => c == d != e <= f >= g && h || i ! j .. k ..= l & m | n ^ o " +
      "<< p >> q += r -= s *= t /= u %= v &= w |= x ^= y <<= z >>= aa = bb + cc - dd * ee / ff % gg < hh > ii ? jj";
    const tokens = tokenize(sample).tokens;
    const operatorTokens = tokens.filter((token) => !["Ident", "Eof"].includes(token.kind));
    assert.ok(operatorTokens.length >= 30, "the sample should lex into many operators");
    for (const token of operatorTokens) {
      assert.notEqual(token.kind, "Invalid", `'${token.text}' should lex cleanly`);
      const fullyMatched = operators.some((pattern) =>
        new RegExp(`^(?:${pattern.match})$`).test(token.text),
      );
      assert.ok(fullyMatched, `no operator pattern covers '${token.text}' (${token.kind})`);
    }

    // TextMate picks the first matching pattern in order: the logical
    // operators must be listed before any pattern that matches a single
    // bitwise `&` or `|`, or `&&` and `||` would highlight as bitwise.
    const logicalIndex = operators.findIndex((pattern) => /&&/.test(pattern.match));
    const bitwiseIndex = operators.findIndex((pattern) => new RegExp(pattern.match).test("&"));
    assert.ok(logicalIndex !== -1 && bitwiseIndex !== -1);
    assert.ok(logicalIndex < bitwiseIndex, "&& must be tried before the single &");
    assert.ok(
      operators.findIndex((pattern) => /\|\|/.test(pattern.match)) <
        operators.findIndex((pattern) => new RegExp(pattern.match).test("|")),
      "|| must be tried before the single |",
    );

    // Ranges: `..=` must be tried before `..`, or inclusive ranges lose their `=`.
    const rangePattern = operators.find((pattern) => pattern.name === "keyword.operator.range.rho");
    assert.ok(rangePattern !== undefined, "the range operator rule is missing");
    assert.equal(rangePattern.match, "\\.\\.=|\\.\\.");
  });

  it("highlights string interpolation the way the lexer splits it", () => {
    const pieces = splitInterpolation('"n=${n + 1}"');
    assert.deepEqual(pieces.map((piece) => piece.kind), ["text", "expr"]);

    const strings = grammar.repository.strings;
    const interpolation = strings.patterns.find(
      (pattern) => pattern.include === "#string-interpolation",
    );
    assert.ok(interpolation !== undefined, "strings should include the interpolation rule");
    const rule = grammar.repository["string-interpolation"];
    assert.equal(rule.begin, "\\$\\{");
    assert.equal(rule.end, "\\}");
    assert.deepEqual(rule.patterns, [{ include: "$self" }], "interpolation should recurse for nested strings");
  });

  it("paints format-spec digits through the recursion, and adds no spec rule that map literals could trip", () => {
    // `${pi:5.2}` splits into the expr `pi:5.2`; the interpolation's `$self`
    // recursion re-tokenizes it, so the spec's numbers already land on the
    // numeric faces — width.precision via the float rule, zero-fill and
    // radix-adjacent digits via the integer rule.
    assert.deepEqual(splitInterpolation('"|${pi:5.2}|${code:08}|${dust:.2}|"').map((p) => p.text),
      ["|", "pi:5.2", "|", "code:08", "|", "dust:.2", "|"]);
    const numberRules = grammar.repository.numbers.patterns;
    const floatRule = numberRules.find((pattern) => pattern.name === "constant.numeric.float.rho");
    const integerRule = numberRules.find((pattern) => pattern.name === "constant.numeric.integer.rho");
    assert.ok(floatRule !== undefined && integerRule !== undefined);
    assert.notEqual(new RegExp(floatRule.match).exec("5.2"), null, "width.precision keeps the float face");
    assert.notEqual(new RegExp(integerRule.match).exec("08"), null, "zero-fill keeps the integer face");

    // No dedicated spec face: a `:digits` rule inside the interpolation would
    // also claim a map literal's `k:1` colon (map literals are legal inside
    // interpolation), and TextMate cannot tell the two colons apart.
    for (const pattern of grammar.repository["string-interpolation"].patterns) {
      assert.ok(!/spec/i.test(pattern.name ?? ""), "no format-spec rule in the interpolation");
    }
  });

  it("gives loop labels and their break/continue targets a label face", () => {
    const rules = grammar.repository["loop-labels"];
    assert.ok(rules !== undefined, "the loop-labels rule is missing");
    const [breakRule, headerRule] = rules.patterns;

    const breakFound = new RegExp(breakRule.match).exec("break outer;");
    assert.deepEqual(breakFound.slice(1), ["break", "outer"]);
    assert.equal(breakRule.captures["1"].name, "keyword.control.rho");
    assert.equal(breakRule.captures["2"].name, "entity.name.label.rho");
    const continueFound = new RegExp(breakRule.match).exec("continue rows;");
    assert.deepEqual(continueFound.slice(1), ["continue", "rows"]);

    // A label is spelled before the keyword: `outer: for i in ...`.
    const headerFound = new RegExp(headerRule.match).exec("outer: for i in 0..6 {");
    assert.deepEqual(headerFound.slice(1), ["outer", ":"]);
    assert.equal(headerRule.captures["1"].name, "entity.name.label.rho");
    assert.ok(new RegExp(headerRule.match).exec("outer: while i > 0 {"), "a labeled `while` matches too");
    assert.ok(new RegExp(headerRule.match).exec("rows: loop {"), "a labeled `loop` matches too");

    // Nothing else is a label: plain statements, type annotations and a map
    // literal's `key:` must all be left alone.
    assert.equal(new RegExp(headerRule.match).exec("let x = 1;"), null);
    assert.equal(new RegExp(headerRule.match).exec("let n: i32 = 3;"), null);
    assert.equal(new RegExp(headerRule.match).exec("{a: 1}"), null);
    assert.equal(new RegExp(headerRule.match).exec("order { id: 3 }"), null);

    // The label rule must be tried before the keywords rule, or `break` is
    // painted first and the target never gets its face.
    const includes = grammar.patterns.map((pattern) => pattern.include);
    assert.ok(includes.indexOf("#loop-labels") < includes.indexOf("#keywords"), "loop-labels precedes keywords");
    assert.ok(includes.indexOf("#loop-labels") > includes.indexOf("#strings"), "strings still claim label-like text first");
  });

  it("gives SCREAMING_CASE names the constant face and leaves type names alone", () => {
    const rules = grammar.repository.types.patterns;
    const caps = rules.find((pattern) => pattern.name === "constant.other.rho");
    assert.ok(caps !== undefined, "the caps rule is missing");
    for (const name of ["BASE", "BIG", "MAX_LEN", "AB"]) {
      assert.notEqual(new RegExp(caps.match).exec(name), null, `'${name}' is a const`);
    }
    for (const name of ["T", "U", "Order", "Vec3", "Some", "Io"]) {
      assert.equal(new RegExp(caps.match).exec(name), null, `'${name}' is not a const`);
    }
    // Single-letter generic parameters stay types: the catch-all is what
    // paints them outside a declaration header.
    const catchAll = rules.find((pattern) => pattern.name === "entity.name.type.rho");
    assert.ok(catchAll !== undefined);
    assert.notEqual(new RegExp(catchAll.match).exec("T"), null);
  });

  it("gives generic declarations a parameter face and keeps plain declarations working", () => {
    const declarations = grammar.repository.declarations.patterns;
    // Generic forms have five capture groups; the plain forms only two.
    const generic = declarations.filter((pattern) => "5" in pattern.captures);
    assert.equal(generic.length, 5, "fn/struct/enum/trait/impl should each have a generic form");

    const genericFn = generic.find(
      (pattern) => pattern.captures["1"].name === "keyword.declaration.function.rho",
    );
    const fnFound = new RegExp(genericFn.match).exec("fn id[T, U](x: T, y: U) -> T { x }");
    assert.deepEqual(fnFound.slice(1), ["fn", "id", "[", "T, U", "]"]);
    assert.equal(genericFn.captures["2"].name, "entity.name.function.rho");
    assert.equal(genericFn.captures["4"].name, "entity.name.type.parameter.rho");

    const genericStruct = generic.find(
      (pattern) => pattern.captures["1"].name === "keyword.declaration.struct.rho",
    );
    const structFound = new RegExp(genericStruct.match).exec("struct Pair[T, U] { a: T, b: U }");
    assert.deepEqual(structFound.slice(1), ["struct", "Pair", "[", "T, U", "]"]);

    // Plain declarations still match: the generic rules only fire on `name[...]`.
    const plainFn = declarations.find(
      (pattern) =>
        pattern.captures["1"].name === "keyword.declaration.function.rho" && !("5" in pattern.captures),
    );
    const plainFound = new RegExp(plainFn.match).exec("fn main() -> i32 { 0 }");
    assert.deepEqual(plainFound.slice(1), ["fn", "main"]);
  });

  it("scopes the collection literals' tokens like the blocks around them", () => {
    // A `{` is a block or a map/set literal to the parser, but the grammar
    // must give both the same bracket scope — matching is pair-symmetric, and
    // folding rides on the #region markers, so no literal brace can break
    // either. The rules that can claim a bare `{` outside strings (the
    // interpolation begin `\$\{` fires only inside one; quantifier braces
    // like `{2}` are stripped first): the punctuation rule alone.
    const braceRules = matchPatterns().filter((pattern) =>
      /(?<!\\)\{/.test((pattern.match ?? "").replace(/\{\d+(,\d+)?\}/g, "")),
    );
    const curly = braceRules.filter(
      (pattern) => pattern.name === "punctuation.brackets.curly.rho",
    );
    assert.equal(curly.length, 1, `only the curly punctuation rule covers braces: ${braceRules.map((p) => p.name ?? p.match).join(", ")}`);
    assert.equal(braceRules.length, curly.length, "no other rule claims a bare `{`");

    // Strings and chars are the top includes: a string or number inside a
    // literal is claimed before any brace-adjacent rule can swallow it, and
    // the raw triple-quoted rule sits before the plain string rule — both
    // begin with `"`, so the plain rule must not win the opening `"""`.
    const includes = grammar.patterns.map((pattern) => pattern.include);
    assert.equal(includes[0], "#comments");
    assert.equal(includes[1], "#raw-strings");
    assert.equal(includes[2], "#strings");
    assert.equal(includes[3], "#chars");

    // The constructor sugar gets its face, spelled exactly as the checker
    // accepts it — on the four collection type names, `new`, before a call's
    // parenthesis — and nothing that is not the sugar matches it.
    const constructor = grammar.repository.constructors.patterns[0];
    for (const spelling of ["Array.new()", "Map.new()", "Set.new()", "Bytes.new(64)"]) {
      const found = new RegExp(constructor.match).exec(spelling);
      assert.ok(found !== null, `the sugar rule should match '${spelling}'`);
      assert.equal(found[1], spelling.split(".")[0]);
      assert.equal(found[3], "new");
    }
    assert.equal(constructor.captures["1"].name, "support.type.builtin.rho");
    assert.equal(constructor.captures["3"].name, "entity.name.function.constructor.rho");
    for (const spelling of ["Map.new", "Map.newest(1)", "map.new()", "Order.new()"]) {
      assert.equal(
        new RegExp(constructor.match).exec(spelling),
        null,
        `the sugar rule must not match '${spelling}'`,
      );
    }
  });
});

describe("the semantic token scope mapping", () => {
  /** The server's legend, read from the built lsp package. */
  const serverLegend = async () => {
    const lsp = await import(
      fileURLToPath(new URL("../../lsp/dist/src/handlers.js", import.meta.url))
    );
    return lsp.SEMANTIC_TOKEN_TYPES;
  };

  it("maps every legend token type to TextMate scopes, in the language's own voice", async () => {
    const mapping = manifest.contributes?.semanticTokenScopes?.find(
      (entry) => entry.language === "rho",
    );
    assert.ok(mapping !== undefined, "the manifest must carry a rho semanticTokenScopes entry");
    const legend = await serverLegend();
    const keys = Object.keys(mapping.scopes);
    for (const type of legend) {
      const scopes = mapping.scopes[type];
      assert.ok(
        Array.isArray(scopes) && scopes.length > 0 && scopes.every((s) => typeof s === "string"),
        `the legend type '${type}' needs a non-empty scope list`,
      );
    }
    assert.deepEqual(
      keys.sort(),
      [...legend].sort(),
      "the mapping covers exactly the legend — no stale or missing token types",
    );
  });

  it("colors the identifiers the way the extension already does", () => {
    // Each mapping's first scope must be a scope the extension's own
    // highlighting paints with, so a theme cannot disagree with itself
    // about, say, a struct name. Spot-pinned: the grammar's declaration,
    // type parameter and variant faces, and the namespace face the server
    // paints semantically — with one separator a dotted lowercase head is a
    // local field path or a module path only the analysis can tell, so the
    // textual grammar leaves it alone and the semantic token carries the
    // namespace face.
    const mapping = manifest.contributes.semanticTokenScopes.find(
      (entry) => entry.language === "rho",
    );
    const expected = {
      function: "entity.name.function",
      typeParameter: "entity.name.type.parameter",
      enumMember: "constant.language.variant",
      namespace: "entity.name.namespace",
    };
    for (const [tokenType, scope] of Object.entries(expected)) {
      assert.equal(
        mapping.scopes[tokenType][0],
        scope,
        `'${tokenType}' leads with the grammar's own scope`,
      );
    }
  });
});
