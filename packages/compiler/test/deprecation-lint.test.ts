import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, instantiateRho } from "../src/index.js";
import { RHO_BUILTIN_CONSTRUCTORS } from "../src/builtins-doc.js";

/**
 * The deprecation lint (W0202): the checker's warning voice for the
 * modernization of the builtin constructor surface. spec/style.md names the
 * `Type.new()` spellings the constructor forms of the language, so the
 * legacy bare spellings (`array_new()`, `map_new()`, `set_new()`,
 * `bytes_new()`) warn here. Each case pins the exact message AND the code.
 * The laws under test:
 * - every legacy bare constructor call warns, once per call site;
 * - the `Type.new()` sugar never warns — it is the spelling the warning
 *   points to;
 * - a program shadowing a bare name keeps its own function and never warns;
 * - the bare aliases still compile and run: the answer is a warning, never
 *   an error;
 * - the other bare builtins (`str_len`, `array_push`, …) stay silent — only
 *   the constructor forms modernized.
 */

function deprecationWarnings<T extends { severity: string; code?: string }>(
  diagnostics: readonly T[],
): T[] {
  return diagnostics.filter((d) => d.severity === "warning" && d.code === "W0202");
}

const messageOf = (name: string, modern: string): string =>
  `'${name}' is deprecated — write '${modern}' (spec/style.md prefers the Type.new() constructor spellings)`;

/** The legacy bare spelling and the `Type.new()` sugar that replaces it. */
const LEGACY_FORMS: readonly [string, string][] = [
  ["array_new", "Array.new()"],
  ["map_new", "Map.new()"],
  ["set_new", "Set.new()"],
  ["bytes_new", "Bytes.new()"],
];

describe("deprecation lint W0202: the warning fires", () => {
  for (const [name, modern] of LEGACY_FORMS) {
    it(`a bare ${name}() call warns, naming the ${modern} spelling`, () => {
      const result = check(
        `fn main() -> i32 { let v = ${name}(); return 0; }`,
      );
      const hits = deprecationWarnings(result.diagnostics);
      assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
      assert.equal(hits[0]!.message, messageOf(name, modern));
      // The span points at the callee identifier, not the whole call.
      const source = `fn main() -> i32 { let v = ${name}(); return 0; }`;
      const hit = hits[0] as unknown as { start: number; end: number };
      assert.equal(source.slice(hit.start, hit.end), name, "the span is the callee name");
    });
  }

  it("each legacy form warns once per call site: two sites, two warnings", () => {
    const result = check(
      "fn main() -> i32 {\n  let a = array_new();\n  let b = array_new();\n  return a.len() + b.len();\n}",
    );
    const hits = deprecationWarnings(result.diagnostics);
    assert.equal(hits.length, 2, JSON.stringify(result.diagnostics));
  });

  it("a legacy call inside a generic function warns once, not once per instance", () => {
    // The body is checked once per monomorphized instance; the span key
    // collapses the repeated checks into a single warning, like W0201 does.
    const result = check(
      "fn twice[T](v: T) -> i32 {\n  let mut a = array_new();\n  a.push(1);\n  return a.len();\n}\nfn main() -> i32 {\n  let x = twice(5);\n  let y = twice(\"s\");\n  return x + y;\n}",
    );
    const hits = deprecationWarnings(result.diagnostics);
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
  });

  it("every documented constructor sugar form compiles warning-free", () => {
    // The sugar is what the warning points to; all of it must be silent.
    // The table drives the spellings so the test cannot drift from the docs:
    // every snippet placeholder fills with a literal (the capacity/count
    // slot 16, a second slot 0), so the zero-, one- and two-argument forms
    // all render as real calls.
    const lines: string[] = ["fn main() -> i32 {"];
    const names: string[] = [];
    let i = 0;
    for (const spec of RHO_BUILTIN_CONSTRUCTORS) {
      const args = spec.snippet
        .replace("$0", "")
        .replace(/\$\{\d+:\w+\}/g, (placeholder) => (placeholder.endsWith(":count}") ? "16" : placeholder.endsWith(":fill}") ? "0" : "16"));
      const call = `${spec.type}.${args}`;
      const name = `v${i++}`;
      names.push(name);
      lines.push(`  let ${name} = ${call};`);
    }
    lines.push(`  return ${names.map((n) => `${n}.len()`).join(" + ")};`);
    lines.push("}");
    const result = check(lines.join("\n"));
    assert.deepEqual(deprecationWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });

  it("the other bare builtins stay silent: only the constructor forms modernized", () => {
    const result = check(
      'fn main() -> i32 {\n  let s = str_len("abcd");\n  let mut a: Array[i32] = [1];\n  a.push(2);\n  let n = a.len();\n  return s + n;\n}',
    );
    assert.deepEqual(deprecationWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("a program shadowing a bare name keeps its own function and never warns", () => {
    const result = check(
      "fn array_new(x: i32) -> i32 { return x + 1; }\nfn main() -> i32 { return array_new(41); }",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(deprecationWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });
});

describe("deprecation lint W0202: warning-only", () => {
  it("a program of nothing but legacy forms compiles, runs and answers", async () => {
    const result = compile(
      "fn main() -> i32 {\n  let mut a = array_new();\n  let mut m: Map[string, i32] = map_new();\n  let mut s = set_new();\n  let mut b = bytes_new();\n  a.push(7);\n  m.set(\"k\", 1);\n  s.add(2);\n  b.push(3);\n  return a.len() + m.len() + s.len() + b.len();\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(deprecationWarnings(result.diagnostics).length, 4);
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports.main as () => number;
    const live = instance.exports.__rho_live_objects as () => number;
    assert.equal(main(), 4);
    assert.equal(live(), 0);
  });

  it("a legacy call next to a real error still reports the error, not just the warning", () => {
    const result = check("fn main() -> i32 {\n  let a = array_new();\n  let x: i32 = \"s\";\n  return 0;\n}");
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.severity === "error"),
      JSON.stringify(result.diagnostics),
    );
    assert.equal(deprecationWarnings(result.diagnostics).length, 1);
  });

  it("the warning survives the project pipeline: ok stays true, warning stays attached", () => {
    const project = compileProject(
      'import "lib.rho";\nfn main() -> i32 {\n  let a = array_new();\n  return a.len();\n}',
      { resolve: (path) => (path === "lib.rho" ? "pub fn helper() -> i32 { return 1; }\n" : null) },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.equal(deprecationWarnings(project.result.diagnostics).length, 1);
  });
});
