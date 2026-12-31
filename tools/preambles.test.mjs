import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

/**
 * The spec preambles' freshness pin: the errors-page pattern applied to the
 * charter's behavior preambles. spec/charter.md's "What the language
 * defines" and "The determinism law" state laws the rest of the tree
 * carries — the arithmetic wrap contract the language tests pin, the trap
 * record the ABI chapter's table owns, the Unchecked doorway the builtins
 * reference rows state, the hash-order law the types section states — and
 * this file ties each sentence to the place that makes it true. A change
 * that moves the tree away from what the preamble says (a twelfth trap
 * kind, a new unchecked builtin without its sandbox sentence, a moved
 * hash-order law, a drifted wrap value) fails here, and so does an edit
 * that detaches the preamble from the section it points at.
 */

const REPO = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(`${REPO}/${p}`, "utf8");

/** Phrase matching over wrapped prose: backticks stripped, whitespace
    collapsed, case kept (the values are case-bearing). */
const norm = (text) => text.replace(/`/g, "").replace(/\s+/g, " ");
const states = (haystack, phrase) => norm(haystack).includes(norm(phrase));

describe("the charter's defined-behavior preamble", () => {
  const charter = read("spec/charter.md");

  it("the two preamble sections are present", () => {
    assert.match(charter, /^## What the language defines$/m);
    assert.match(charter, /^## The determinism law$/m);
  });

  it("the preamble's wrap examples are the tree's wrap values", async () => {
    // The exact values the preamble names, run through the real pipeline in
    // the default (release) build: the same contract tests/language pins.
    const source = [
      "fn main() -> i32 {",
      "  if 2147483647 + 1 != -2147483648 { return 1; }",
      "  if -2147483648 - 1 != 2147483647 { return 2; }",
      "  if -2147483648 * -1 != -2147483648 { return 3; }",
      "  if 200byte + 100byte != 44byte { return 4; }",
      "  if 0byte - 1byte != 255byte { return 5; }",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source, { path: "preambles-wrap.rho" });
    assert.ok(result.ok, result.ok ? "" : result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm.slice());
    assert.equal(instance.exports.main(), 0, "the preamble's wrap values hold");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the probe leaks nothing");
  });

  it("the preamble's kind count names the ABI trap table's kinds", () => {
    // The trap record's table is the one source of the kinds; the preamble
    // states their count in words. A kind added or retired there goes stale
    // here first.
    const abi = read("spec/abi.md");
    const start = abi.indexOf("**The trap record.**");
    assert.ok(start >= 0, "spec/abi.md carries the trap record section");
    const tableStart = abi.indexOf("| Kind |", start);
    assert.ok(tableStart > start, "the trap record section carries the kind table");
    const tableEnd = abi.indexOf("\n\n", tableStart);
    const table = abi.slice(tableStart, tableEnd === -1 ? undefined : tableEnd);
    const kinds = [...table.matchAll(/^\| (\d+) \|/gm)].map((m) => Number(m[1]));
    assert.deepEqual(
      kinds,
      Array.from({ length: kinds.length }, (_, i) => i + 1),
      "the trap table's kinds are a contiguous run from 1",
    );
    const countWords = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
    assert.ok(
      states(charter, `${countWords[kinds.length - 1]} kinds and their operands`),
      `the preamble must state the table's kind count (${kinds.length})`,
    );
  });

  it("every unchecked builtin row carries the sandbox sentence the preamble cites", () => {
    assert.ok(charter.includes("*Unchecked"), "the preamble names the Unchecked doorway");
    const builtins = read("spec/reference/builtins.md");
    const sections = builtins.split(/^#### /m).slice(1);
    const unchecked = sections.filter((s) => /^`?(get|set)Unchecked`?/.test(s));
    assert.ok(unchecked.length >= 6, `the reference carries the unchecked family, found ${unchecked.length}`);
    for (const section of unchecked) {
      const name = section.slice(0, section.indexOf("\n"));
      assert.ok(
        states(section, "undefined within the sandbox"),
        `builtins.md's ${name} row must state the sandbox law the preamble cites`,
      );
    }
  });
});

describe("the charter's determinism preamble", () => {
  const charter = read("spec/charter.md");

  it("the hash-order sentence stays in step with the types section's law", () => {
    assert.ok(
      states(charter, "iterates in slot order") && states(charter, "unspecified across toolchain versions"),
      "the preamble states the two-layer order law",
    );
    const types = read("spec/reference/types.md");
    assert.ok(
      states(types, "Iterating a hash table visits its entries in slot order") &&
        states(types, "unspecified and may change between releases"),
      "the section the preamble points at still states the hash-order law",
    );
    const builtins = read("spec/reference/builtins.md");
    assert.ok(
      states(builtins, "prints in its loop order"),
      "Show's default printer still renders a Map or Set in loop order",
    );
  });

  it("the byte-identity sentence names the same identity law the ABI pins", () => {
    assert.ok(
      states(charter, "byte-identical") && states(charter, "rho build --compare"),
      "the preamble states the same-compiler layer with its report path",
    );
    const abi = read("spec/abi.md");
    assert.ok(
      states(abi, "byte-identical") && states(abi, "the build is a pure function of its inputs"),
      "the reproducible-build law the preamble points at is still stated",
    );
  });
});

describe("the style guide's string-building rule", () => {
  it("the rule's cited records still state what the rule cites them for", () => {
    const style = read("spec/style.md");
    assert.ok(
      states(style, "Hot concatenation rebinds through") && style.includes("stdalg-census.md"),
      "the style guide carries the string-building rule with its record pointer",
    );
    const census = read("lab/notes/stdalg-census.md");
    assert.ok(
      states(census, "only-owner in-place grow law"),
      "the census still states the sole-owner amortization law the rule cites",
    );
    const leverMap = read("lab/notes/std-string-append-sites.md");
    assert.ok(
      states(leverMap, "one extra formatter call and one extra allocation"),
      "the lever map still states the per-character cost the rule cites",
    );
  });
});

describe("the types section's float literal fit law", () => {
  const types = read("spec/reference/types.md");

  /** `fn main` whose body binds one float literal at `ty` and answers 0. */
  const program = (ty, literal) =>
    `fn main() -> i32 {\n  let x: ${ty} = ${literal};\n  0\n}\n`;

  it("the section states the fit law beside the float literals' bullet", () => {
    assert.ok(
      states(types, "a literal that rounds to infinity, or a non-zero literal that rounds to zero, is a compile error (E0209)"),
      "the float literals' bullet must state the fit law with its code",
    );
  });

  it("the law's four named spellings answer exactly as the sentence says", () => {
    for (const [literal, ok] of [["1e999", false], ["1e-400", false], ["1e308", true], ["1e-308", true]]) {
      const result = compile(program("f64", literal), { path: `preambles-fit${literal}.rho` });
      assert.equal(result.ok, ok, `the f64 literal ${literal} must ${ok ? "compile" : "refuse"}`);
      if (!result.ok) {
        const diag = result.diagnostics.find((d) => d.code === "E0209");
        assert.ok(diag, `the ${literal} refusal is E0209`);
        assert.match(diag.message, /nearest representable neighbors/, "the refusal names the two neighbors");
      }
    }
  });

  it("the fit is judged at the literal's own type's precision", () => {
    // The same overflowing digits refuse in an f32 context naming f32's
    // neighbors, not the f64 ones — the precision law the bullet states.
    const result = compile(program("f32", "1e999"), { path: "preambles-fit-f32.rho" });
    assert.ok(!result.ok, "the f32 literal 1e999 refuses");
    const diag = result.diagnostics.find((d) => d.code === "E0209");
    assert.ok(diag && diag.message.includes("in f32"), "the refusal names f32's precision");
    const okFit = compile(program("f32", "1e38"), { path: "preambles-fit-f32-ok.rho" });
    assert.ok(okFit.ok, "1e38 fits f32 (it overflows nothing at f32's precision)");
  });
});
