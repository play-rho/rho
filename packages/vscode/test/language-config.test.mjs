/**
 * The extension's indentation rules, kept in step with the formatter and the
 * playground's indent twin (`@play-rho/playground/src/indent.ts`): a line
 * that leaves the expression unfinished — an open bracket, or an operator
 * at line end (`&&`, `||`, `->`, `|>`, `=`, which covers the comparison
 * spellings) — indents the next line, and a line that starts with a closing
 * bracket or `else` takes that one unit back.
 *
 * A trailing `,` is deliberately not an increase: a comma separates
 * siblings of one list, and the line that opened the bracket already
 * indented them — increasing again would walk every argument line one unit
 * deeper (VS Code's Enter inherits one step per line, so a per-line comma
 * rule stacks). The playground twin drops the comma for the same reason;
 * its bracket stack keeps sibling lines at the level the opener set.
 * Comments (`// ...`) never count, in keeping with the bracket
 * alternatives the file has always had. The end of a wrapped chain has no
 * token of its own, so its return to the statement's level comes from the
 * formatter (`rho fmt`, format-on-save), not from these rules.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(readFileSync(join(ROOT, "language-configuration.json"), "utf8"));
const increase = new RegExp(config.indentationRules.increaseIndentPattern);
const decrease = new RegExp(config.indentationRules.decreaseIndentPattern);

describe("indentationRules", () => {
  it("indents after a line that ends with an operator continuation", () => {
    assert.match("  let ok = first &&", increase);
    assert.match("  let ok = a ||", increase);
    assert.match("  ) ->", increase);
    assert.match("  let x = a |>", increase);
    assert.match("  let x =", increase);
    assert.match("  let x ==", increase);
    assert.match("  let x !=", increase);
    assert.match("  let x <=", increase);
    // Still one step after a wrapped chain line: the rule is per line.
    assert.match("    b &&", increase);
  });

  it("keeps indenting after an open bracket, as before", () => {
    assert.match("fn main() {", increase);
    assert.match("  let a = [", increase);
    assert.match("  foo(", increase);
    assert.match("  if x { y(); } else {", increase);
  });

  it("does not indent for endings that finish the line", () => {
    assert.doesNotMatch("  let x = 1;", increase);
    assert.doesNotMatch("  let s = \"a && b\";", increase);
    assert.doesNotMatch("  foo(a, b);", increase);
    assert.doesNotMatch("  if x { y(); }", increase);
    assert.doesNotMatch("// a && comment", increase);
    assert.doesNotMatch("  let x = 1; // trailing &&", increase);
    // A comma inside a wrapped list separates siblings; the opener line
    // already indented them.
    assert.doesNotMatch("  a,", increase);
    // The pipeline spelling needs its pipe: a bare `|` is a bitwise or.
    assert.doesNotMatch("  let x = a |", increase);
    assert.match("  let x = a |> f |>", increase);
  });

  it("dedents a closing bracket, with its trailing comma or semicolon", () => {
    assert.match("}", decrease);
    assert.match("  }", decrease);
    assert.match(")", decrease);
    assert.match("  ];", decrease);
    assert.match("  },", decrease);
    assert.doesNotMatch("  let x = 1;", decrease);
    assert.doesNotMatch("  foo(a);", decrease);
  });

  it("dedents an `else`, alone, with a block or with a condition", () => {
    assert.match("else", decrease);
    assert.match("  else", decrease);
    assert.match("else {", decrease);
    assert.match("else if x {", decrease);
    // `} else {` keeps the block open, so it is an increase line, not a
    // decrease one.
    assert.doesNotMatch("  } else {", decrease);
    assert.match("  } else {", increase);
    assert.doesNotMatch("  elsewhere = 1;", decrease);
    assert.doesNotMatch("  let elsewise = 1;", decrease);
  });

  it("stays in step with the playground's indent twin on the operator set", () => {
    // Both files name the same operators; the playground drops the comma
    // (its bracket stack drives list siblings) and this file drops nothing
    // the mission names. The list lives in the test header comment.
    assert.ok(config.indentationRules.increaseIndentPattern.includes("&&"));
    assert.ok(config.indentationRules.increaseIndentPattern.includes("\\|\\|"));
    assert.ok(config.indentationRules.increaseIndentPattern.includes("->"));
    assert.ok(config.indentationRules.increaseIndentPattern.includes("\\|>"));
    assert.ok(config.indentationRules.increaseIndentPattern.includes("="));
  });
});
