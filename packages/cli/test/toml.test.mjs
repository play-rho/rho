/**
 * Unit tests of the vendored TOML subset parser (`src/toml.ts`), which backs
 * the rho.toml manifest: what it accepts, and that every rejection carries a
 * positioned, human-readable error instead of a silent misread.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseToml } from "../dist/toml.js";

/** Parse, or fail the test with the parser's own message. */
function ok(text) {
  const result = parseToml(text);
  assert.equal(result.ok, true, `should parse: ${JSON.stringify(text)} — ${result.ok ? "" : result.error.message}`);
  return result.root;
}

/** Assert `text` fails with `pattern` at `line:column`. */
function rejected(text, pattern, line, column) {
  const result = parseToml(text);
  assert.equal(result.ok, false, `should reject: ${JSON.stringify(text)}`);
  assert.match(result.error.message, pattern, result.error.message);
  if (line !== undefined) assert.equal(result.error.line, line, "line");
  if (column !== undefined) assert.equal(result.error.column, column, "column");
}

describe("toml subset parser", () => {
  it("accepts a document with one table, all three value kinds and comments", () => {
    const root = ok([
      "# the manifest",
      "[package]",
      'name = "hello"      # the package name',
      "version = '0.1.0'",
      "retries = 3",
      "cache = true",
      "",
    ].join("\n"));
    assert.deepEqual(root, { package: { name: "hello", version: "0.1.0", retries: 3, cache: true } });
  });

  it("accepts dotted table headers and multiple tables", () => {
    const root = ok('[a]\nx = "1"\n\n[a.b]\ny = "2"\n\n[c]\nz = "3"\n');
    assert.deepEqual(root, { a: { x: "1", b: { y: "2" } }, c: { z: "3" } });
  });

  it("accepts bare keys with letters, digits, underscores and dashes", () => {
    assert.deepEqual(ok("[package]\nsome_key-2 = \"v\""), { package: { "some_key-2": "v" } });
  });

  it("decodes basic-string escapes and keeps literal strings raw", () => {
    const root = ok(['a = "line\\nnext\\t\\u0041\\\\\\""'].join("\n"));
    assert.equal(root.a, 'line\nnext\tA\\"');
    assert.equal(ok("b = 'raw \\n stays'").b, "raw \\n stays");
  });

  it("accepts integers with underscore separators and a sign", () => {
    assert.deepEqual(ok("a = 1_000\nb = -12\nc = +7"), { a: 1000, b: -12, c: 7 });
  });

  it("accepts an empty document and blank/comment-only documents", () => {
    assert.deepEqual(ok(""), {});
    assert.deepEqual(ok("# just a comment\n\n# another\n"), {});
  });

  it("rejects a key without '=', a valueless pair and stray text, with positions", () => {
    rejected('[package]\nname "x"\n', /expected '=' after key 'name'/, 2, 6);
    rejected("!bad\n", /expected a key, found '!'/, 1, 1);
    rejected('[package]\nname =\n', /expected a value, found 'end of line'/, 2, 7);
  });

  it("rejects unterminated strings and unknown escapes", () => {
    rejected('name = "unterminated\n', /unterminated string/, 1);
    rejected("name = 'unterminated", /unterminated literal string/, 1);
    rejected('name = "bad \\q escape"', /unknown string escape '\\q'/, 1);
    rejected('name = "bad \\u00 escape"', /expected 4 hex digits after \\u/, 1);
  });

  it("parses single-line inline tables and rejects their malformed shapes", () => {
    assert.deepEqual(ok("a = { b = 1 }\n"), { a: { b: 1 } });
    assert.deepEqual(ok('a = { b = "x" }\n'), { a: { b: "x" } });
    assert.deepEqual(ok('a = { b = "x", c = true }\n'), { a: { b: "x", c: true } });
    assert.deepEqual(ok("a = {  }\n"), { a: {} });
    assert.deepEqual(ok('a = { b = { c = "d" } }\n'), { a: { b: { c: "d" } } });
    rejected("a = { b = 1, }\n", /expected a key, found '\}'/);
    rejected("a = { b = 1\n", /an inline table stays on one line/);
    rejected("a = { b }\n", /expected '=' after key 'b'/);
    rejected("a = { b = 1 x = 2 }\n", /expected ',' or '\}' in the inline table, found 'x'/);
    rejected('a = { b = "x" b = "y" }\n', /expected ',' or '\}' in the inline table, found 'b'/);
    rejected('a = { b = "x", b = "y" }\n', /key 'b' is set twice/, 1, 16);
  });

  it("accepts single-line arrays of quoted strings and rejects their malformed shapes", () => {
    // The shape `[build].features` uses: one line, quoted-string elements.
    assert.deepEqual(ok('a = ["simd", "threads"]\n'), { a: ["simd", "threads"] });
    assert.deepEqual(ok("a = []\n"), { a: [] });
    assert.deepEqual(ok("a = [ 'x' ]\n"), { a: ["x"] });
    // Any other element kind names the supported shape, positioned.
    rejected("a = [1, 2]\n", /only arrays of quoted strings are supported in rho.toml/, 1, 6);
    rejected('a = ["x",]\n', /a trailing comma in an array names the next element or nothing — drop it/);
    rejected('a = ["x" "y"]\n', /expected ',' or '\]' in an array, found '"'/);
    rejected('a = ["x"\n', /expected ',' or '\]' in an array, found 'end of line'/);
    rejected('a = ["x",\n]\n', /an array stays on one line/);
  });

  it("rejects non-string arrays, floats and dates — never silently misreads", () => {
    rejected("a = [[\"x\"]]\n", /only arrays of quoted strings are supported in rho.toml/);
    rejected("a = 1.5\n", /expected a string, integer or boolean/);
    // A date reads as an integer, then the rest of the line is rejected.
    rejected("a = 1979-05-27\n", /expected end of line, found '-'/);
    rejected('a = """multi"""\n', /expected end of line, found '"'/);
  });

  it("rejects duplicate keys and duplicate tables", () => {
    rejected('[package]\nname = "a"\nname = "b"\n', /key 'name' is set twice/, 3, 1);
    rejected("[package]\n[package]\n", /table '\[package\]' is defined twice/, 2, 1);
  });

  it("rejects a table header without its closing bracket", () => {
    rejected("[package\n", /expected '\]' to close the table header/, 1, 9);
  });

  it("reports positions by line and column, counting newlines", () => {
    // The error must sit on the third line, at the 'z'.
    rejected('# one\n# two\nx = "a"\nz!\n', /expected '=' after key 'z'/, 4, 2);
  });

  it("a leading UTF-8 BOM is an encoding mark, not content", () => {
    // Editors add the mark silently; the compiler's own lexer skips it for
    // .rho sources, and the manifest reads the same way. Only a mark AT THE
    // START is skipped — anywhere else it stays an unexpected character.
    assert.deepEqual(ok("\uFEFF[package]\nname = \"bommed\"\n"), { package: { name: "bommed" } });
    rejected("x = 1\n\uFEFFy = 2\n", /expected a key, found/, 2, 1);
  });
});
