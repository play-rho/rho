/**
 * Smoke tests of the manifest grammar's own export (`@play-rho/resolver`'s
 * `parseToml`): the package that owns the parser answers for it directly.
 * A healthy manifest parses to the table; a broken one answers a positioned
 * error — the 1-based line, the 1-based column and the parser's own words —
 * never a silent misread and never a throw (the CLI's manifest loader turns
 * the error into its `rho.toml:LINE:COLUMN: …` refusal, and the CLI's
 * re-export shim pins the whole grammar; this file pins the resolver's own
 * door and the position law's shape).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseToml } from "../dist/index.js";

describe("the manifest grammar's own export", () => {
  it("parses a healthy manifest to its table, through the resolver's own export", () => {
    const result = parseToml(
      ["# the manifest", "[package]", 'name = "hello"', 'version = "0.1.0"', "", "[dependencies]", 'std = { package = "@play-rho/std", version = "^0.1.0" }', ""].join("\n"),
    );
    assert.deepEqual(result, {
      ok: true,
      root: {
        package: { name: "hello", version: "0.1.0" },
        dependencies: { std: { package: "@play-rho/std", version: "^0.1.0" } },
      },
    });
  });

  it("a broken manifest answers a positioned error — line, column and the parser's own words — and never throws", () => {
    // The operator's '=' is missing: the error sits on the offending line,
    // at the character after the key.
    const missing = parseToml('[package]\nname "x"\n');
    assert.deepEqual(missing, {
      ok: false,
      error: { line: 2, column: 6, message: "expected '=' after key 'name'" },
    });
    // Positions count newlines: the error sits on the fourth line, at the
    // offending key's own character.
    const fourth = parseToml('# one\n# two\nx = "a"\nz!\n');
    assert.deepEqual(fourth, {
      ok: false,
      error: { line: 4, column: 2, message: "expected '=' after key 'z'" },
    });
    // A duplicate key names the second spelling's position.
    const twice = parseToml('[package]\nname = "a"\nname = "b"\n');
    assert.deepEqual(twice, {
      ok: false,
      error: { line: 3, column: 1, message: "key 'name' is set twice" },
    });
    // Every answer is the same discriminated union: no input throws. (The
    // empty document is a legal parse — a comment-only manifest reads the
    // same way — so the junk list carries only refusals.)
    for (const text of ["not toml at all", "[package\n", 'name = "unterminated\n', "a = 1.5\n"]) {
      const result = parseToml(text);
      assert.equal(result.ok, false, `the junk input is refused: ${JSON.stringify(text)}`);
      assert.ok(
        typeof result.error?.line === "number" && typeof result.error?.column === "number" && result.error.message.length > 0,
        "every refusal carries a position and the parser's words",
      );
    }
  });
});
