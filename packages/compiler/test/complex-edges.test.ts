import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, type ProjectScope } from "../src/index.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

/**
 * The complex rows' operator-law refusals at the checker. The real scale
 * and real divide impls bind the primitive on the RIGHT (`Rhs`), so the
 * spelled operator keeps the left-operand rule: `z * 2.0` resolves the
 * impl, and the reversed spelling `2.0 * z` is a compile refusal naming
 * both operand types — for both complex rows, `*` and `/` alike. The
 * positive twins compile (the language suites run their answers), the
 * reversed spellings refuse byte-exact with E0208.
 */

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

function compileLines(lines: string[]) {
  return compileProject(lines.join("\n"), {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
  });
}

function expectExactError(lines: string[], message: string, code: string): void {
  const result = compileLines(lines);
  assert.equal(result.result.ok, false, "expected a compile error");
  const hit = result.result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(
      result.result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
  assert.equal(hit.severity, "error", `unexpected severity for '${message}'`);
}

function mainBody(body: string[]): string[] {
  return ['import "std/complex";', "fn main() -> i32 {", ...body, "}"];
}

describe("the complex rows' operator left-operand rule", () => {
  it("the positive spelling compiles for both rows and both operators", () => {
    const result = compileLines(
      mainBody([
        "  let z = complex.Complex128 { re: 3.0, im: -4.0 };",
        "  let w = z * 2.5;",
        "  let q = z / 2.0;",
        "  let c64 = complex.Complex64 { re: 3.0, im: -4.0 };",
        "  let w64 = c64 * 2.5f32;",
        "  let q64 = c64 / 2.0f32;",
        "  let total = w.re + q.re + w64.re + q64.re;",
        "  let _ = total;",
        "  return 0;",
      ]),
    );
    assert.equal(
      result.result.ok,
      true,
      `the positive spellings compile: ${JSON.stringify(result.result.diagnostics)}`,
    );
  });

  it("a primitive left operand of '*' refuses at f64 x Complex128", () => {
    expectExactError(
      mainBody([
        "  let z = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let w = 2.0 * z;",
        "  let _ = w;",
        "  return 0;",
      ]),
      "operator '*' requires numeric operands, found 'f64' and 'complex.Complex128'",
      "E0208",
    );
  });

  it("a primitive left operand of '/' refuses at f64 x Complex128", () => {
    expectExactError(
      mainBody([
        "  let z = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let q = 2.0 / z;",
        "  let _ = q;",
        "  return 0;",
      ]),
      "operator '/' requires numeric operands, found 'f64' and 'complex.Complex128'",
      "E0208",
    );
  });

  it("a primitive left operand refuses at f32 x Complex64 too", () => {
    expectExactError(
      mainBody([
        "  let z = complex.Complex64 { re: 1.0f32, im: 2.0f32 };",
        "  let w = 2.0f32 * z;",
        "  let _ = w;",
        "  return 0;",
      ]),
      "operator '*' requires numeric operands, found 'f32' and 'complex.Complex64'",
      "E0208",
    );
  });

  it("a primitive left operand of '/' refuses at f32 x Complex64", () => {
    expectExactError(
      mainBody([
        "  let z = complex.Complex64 { re: 1.0f32, im: 2.0f32 };",
        "  let q = 2.0f32 / z;",
        "  let _ = q;",
        "  return 0;",
      ]),
      "operator '/' requires numeric operands, found 'f32' and 'complex.Complex64'",
      "E0208",
    );
  });
});

/**
 * The complex rows' ordering operators are the language's own structural
 * law, not a complex-specific one: the operator-trait law synthesizes the
 * comparison on demand for every struct whose members themselves can order
 * (spec/reference/generics.md's `Cmp` bullet — "a hand-written impl is for
 * giving a type a DIFFERENT comparison, not for making comparison
 * possible"; the statements page spells the member boundary), and these
 * rows are value structs of two floats. The unit header carried the
 * opposite voice — "`<` refuses as it does for every unordered type" — and
 * that voice reds against the tree (pinned red, then replaced by these
 * rows): the resolved law is the spec's, the walk lexicographic over
 * `(re, im)` in declaration order, each member stepping through the plain
 * `<` chain (`a < b` first, `b < a` else, else the next member). The rows
 * below pin that walk end to end, the incompatible-with-complex-arithmetic
 * nature included: the real parts decide with the imaginary parts taking
 * no part, a NaN real part ties by the chain and the equal imaginaries
 * answer zero — so `<=` and `>=` answer true across a NaN real part.
 */
describe("the complex rows' synthesized structural ordering", () => {
  function runRows(fns: string[], calls: [string, number][]): Promise<void> {
    return (async () => {
      const src = [
        'import "std/complex";',
        ...fns,
        "fn main() -> i32 {",
        "  return 0;",
        "}",
      ].join("\n");
      const { instantiateRho } = await import("../src/index.js");
      const compiled = compileProject(src, {
        path: "/proj/src/main.rho",
        resolve: resolveStd,
        scopes: STD_SCOPES,
      });
      assert.equal(
        compiled.result.ok,
        true,
        `the ordering driver compiles: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`,
      );
      const instance = await instantiateRho(compiled.result.wasm!.slice(), () => {});
      for (const [name, want] of calls) {
        const fn = instance.exports[name] as () => number;
        assert.equal(fn(), want, `export ${name}`);
      }
    })();
  }

  it("the real parts decide and the imaginary parts take no part at f64", async () => {
    await runRows(
      [
        "pub fn ltDiscriminates() -> i32 {",
        "  let z = complex.Complex128 { re: 1.0, im: 100.0 };",
        "  let w = complex.Complex128 { re: 3.0, im: 4.0 };",
        "  return if z < w { 1 } else { 0 };",
        "}",
        "pub fn lePlain() -> i32 {",
        "  let z = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let w = complex.Complex128 { re: 3.0, im: 4.0 };",
        "  return if z <= w { 1 } else { 0 };",
        "}",
        "pub fn gePlain() -> i32 {",
        "  let z = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let w = complex.Complex128 { re: 3.0, im: 4.0 };",
        "  return if z >= w { 1 } else { 0 };",
        "}",
        "pub fn gtReverse() -> i32 {",
        "  let z = complex.Complex128 { re: 3.0, im: 4.0 };",
        "  let w = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  return if z > w { 1 } else { 0 };",
        "}",
      ],
      [
        ["ltDiscriminates", 1],
        ["lePlain", 1],
        ["gePlain", 0],
        ["gtReverse", 1],
      ],
    );
  });

  it("a full tie answers the tie row, the imaginary parts breaking real ties at f64", async () => {
    await runRows(
      [
        "pub fn tieRow() -> i32 {",
        "  let z = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let w = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let a = if z < w { 1 } else { 0 };",
        "  let b = if z <= w { 1 } else { 0 };",
        "  let c = if z > w { 1 } else { 0 };",
        "  let d = if z >= w { 1 } else { 0 };",
        "  return a * 1000 + b * 100 + c * 10 + d;",
        "}",
        "pub fn imaginaryDecides() -> i32 {",
        "  let z = complex.Complex128 { re: 1.0, im: 2.0 };",
        "  let w = complex.Complex128 { re: 1.0, im: 3.0 };",
        "  return if z < w { 1 } else { 0 };",
        "}",
      ],
      [
        ["tieRow", 101],
        ["imaginaryDecides", 1],
      ],
    );
  });

  it("a NaN real part ties by the plain operator chain and the equal imaginaries answer zero", async () => {
    await runRows(
      [
        "pub fn nanTieRow() -> i32 {",
        "  let z = complex.Complex128 { re: 0.0 / 0.0, im: 1.0 };",
        "  let w = complex.Complex128 { re: 0.0, im: 1.0 };",
        "  let a = if z < w { 1 } else { 0 };",
        "  let b = if z <= w { 1 } else { 0 };",
        "  let c = if z > w { 1 } else { 0 };",
        "  let d = if z >= w { 1 } else { 0 };",
        "  return a * 1000 + b * 100 + c * 10 + d;",
        "}",
      ],
      [["nanTieRow", 101]],
    );
  });

  it("the f32 row walks the same declaration order at its own width", async () => {
    await runRows(
      [
        "pub fn lt64Discriminates() -> i32 {",
        "  let z = complex.Complex64 { re: 1.0f32, im: 100.0f32 };",
        "  let w = complex.Complex64 { re: 3.0f32, im: 4.0f32 };",
        "  return if z < w { 1 } else { 0 };",
        "}",
        "pub fn ge64Plain() -> i32 {",
        "  let z = complex.Complex64 { re: 1.0f32, im: 2.0f32 };",
        "  let w = complex.Complex64 { re: 3.0f32, im: 4.0f32 };",
        "  return if z >= w { 1 } else { 0 };",
        "}",
      ],
      [
        ["lt64Discriminates", 1],
        ["ge64Plain", 0],
      ],
    );
  });
});
