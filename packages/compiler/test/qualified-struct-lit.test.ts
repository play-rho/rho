/**
 * Module-qualified struct literals: `vector::Point { x: 1, y: 2 }` and the
 * generic spelling with explicit type arguments `vector::Pair[i32] { ... }`,
 * compiled through the real multi-file pipeline and executed.
 *
 * The law under test (spec/overview.md's generics section: "struct literals
 * may spell them out") holds through a module path exactly as it does for a
 * same-module literal — and the refusal law stays intact: a `[...]` that is
 * NOT followed by a struct literal (`vector::g[i32](1)`) lands on the
 * checker's targeted voice — the list reads as an explicit type-argument
 * list, and an overload set is one callee it cannot mean (E0220) — never a
 * silent misparse.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compileProject,
  formatResult,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";

function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => map[path.replace(/^\.\//, "")] ?? null;
}

const VECTOR = [
  "pub struct Point {",
  "  x: i32,",
  "  y: i32,",
  "}",
  "",
  "pub struct Pair[T] {",
  "  a: T,",
  "  b: T,",
  "}",
  "",
  "pub fn g(v: Point) -> i32 {",
  "  v.x * 10 + v.y",
  "}",
  "",
  "pub fn g(a: i32, b: i32) -> i32 {",
  "  a * 100 + b",
  "}",
  "",
].join("\n");

describe("module-qualified struct literals", () => {
  it("a plain qualified literal constructs and reads through the module", async () => {
    const project = compileProject(
      [
        'import "vector.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vector::Point { x: 3, y: 4 };",
        "  vector::g(p)",
        "}",
        "",
      ].join("\n"),
      { resolve: files({ "vector.rho": VECTOR }) },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const instance = await instantiateRho(project.result.wasm!.slice());
    assert.equal((instance.exports.main as () => number)(), 34);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("a qualified generic literal takes explicit type arguments through the path", async () => {
    const project = compileProject(
      [
        'import "vector.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vector::Pair[i32] { a: 7, b: 9 };",
        "  let q: vector::Pair[string] = vector::Pair[string] { a: \"ab\", b: \"c\" };",
        "  p.a * 100 + p.b + q.a.len() * 10 + q.b.len()",
        "}",
        "",
      ].join("\n"),
      { resolve: files({ "vector.rho": VECTOR }) },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const instance = await instantiateRho(project.result.wasm!.slice());
    // 7*100 + 9 + 2*10 + 1
    assert.equal((instance.exports.main as () => number)(), 730);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("qualified overload call sites keep resolving beside the literal spellings", async () => {
    const project = compileProject(
      [
        'import "vector.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vector::Point { x: 1, y: 2 };",
        "  vector::g(p) * 1000 + vector::g(5, 6)",
        "}",
        "",
      ].join("\n"),
      { resolve: files({ "vector.rho": VECTOR }) },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const instance = await instantiateRho(project.result.wasm!.slice());
    // (1*10+2)*1000 + 5*100+6
    assert.equal((instance.exports.main as () => number)(), 12506);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("a bracket that is not a struct literal lands on the overload-set refusal", () => {
    const project = compileProject(
      [
        'import "vector.rho";',
        "",
        "fn main() -> i32 {",
        "  vector::g[i32](1)",
        "}",
        "",
      ].join("\n"),
      { resolve: files({ "vector.rho": VECTOR }) },
    );
    assert.equal(project.result.ok, false, "the bracketed spelling must be refused");
    assert.ok(
      project.result.diagnostics.some((d) =>
        d.message.includes("explicit type arguments cannot pick a member"),
      ),
      `expected the targeted refusal, got: ${JSON.stringify(project.result.diagnostics.map((d) => d.message))}`,
    );
  });

  it("an undeclared qualified generic literal names the type through the path", () => {
    const project = compileProject(
      [
        'import "vector.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vector::Ghost[i32] { a: 1 };",
        "  0",
        "}",
        "",
      ].join("\n"),
      { resolve: files({ "vector.rho": VECTOR }) },
    );
    assert.equal(project.result.ok, false);
    assert.ok(
      project.result.diagnostics.some((d) => d.message.includes("vector::Ghost")),
      `the error names the qualified type, got: ${JSON.stringify(project.result.diagnostics.map((d) => d.message))}`,
    );
  });

  it("the formatter prints the qualified literal back in compiled form", () => {
    const src = [
      'import "vector.rho";',
      "",
      "fn main() -> i32 {",
      "  let p = vector::Pair[i32] { a: 7, b: 9 };",
      "  p.a + p.b",
      "}",
      "",
    ].join("\n");
    const formatted = formatResult(src);
    assert.equal(formatted.unplacedComments, 0);
    assert.match(formatted.text, /vector::Pair\[i32\] \{ a: 7, b: 9 \}/);
    const again = compileProject(formatted.text, { resolve: files({ "vector.rho": VECTOR }) });
    assert.equal(again.result.ok, true, JSON.stringify(again.result.diagnostics));
  });
});
