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
 * reversed spellings refuse byte-exact with E0207.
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
      "E0207",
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
      "E0207",
    );
  });

  it("a primitive left operand refuses at f32 x Complex64 too", () => {
    expectExactError(
      mainBody([
        "  let z = complex.Complex64 { re: 1.0, im: 2.0 };",
        "  let w = 2.0f32 * z;",
        "  let _ = w;",
        "  return 0;",
      ]),
      "operator '*' requires numeric operands, found 'f32' and 'complex.Complex64'",
      "E0207",
    );
  });

  it("a primitive left operand of '/' refuses at f32 x Complex64", () => {
    expectExactError(
      mainBody([
        "  let z = complex.Complex64 { re: 1.0, im: 2.0 };",
        "  let q = 2.0f32 / z;",
        "  let _ = q;",
        "  return 0;",
      ]),
      "operator '/' requires numeric operands, found 'f32' and 'complex.Complex64'",
      "E0207",
    );
  });
});
