import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";

const TESTS_DIR = fileURLToPath(new URL("../tests/kernels/", import.meta.url));

/**
 * The @rho-libs/kernels pins: `tests/kernels/*.test.rho`, ordinary rho
 * programs whose `std/test` checks hold every kernel to its naive scalar
 * reference over the empty/singleton/odd/tail/non-power-of-two sizes, the
 * aliasing law in place, the typed refusals by variant and payload — and
 * the allocation law, pinned here one level sharper than the suites can
 * spell it: this leg compiles a driver through the real pipeline and
 * requires zero allocation instructions inside every bare core (the
 * checked wrappers' walks) and every answer-free kernel. A Result
 * answer's own box is the language's enum layout — the suite-level pin
 * covers the walks whose answers are not boxed, this one proves the walks
 * themselves never touch the allocator. Three further laws ride the same
 * leg: every check passes (a suite's `main` answers `test.exitCode`, 0
 * only when every check passed), the run leaks nothing, and the source is
 * in canonical format.
 */

function listTestFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.rho"))
    .sort();
}

const resolveImport = diskResolver();

async function runSuite(file) {
  const source = readFileSync(join(TESTS_DIR, file), "utf8");
  const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
  const compiled = compileProject(source, {
    path: join(TESTS_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
    dependencyUnits: ["test"],
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  const instance = await instantiateRho(compiled.result.wasm.slice(), () => {});
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live };
}

/**
 * The allocation walk over the compiled IR: every allocation instruction
 * (a `rho_alloc` call, an allocStruct, an allocEnum) inside the named
 * functions. The cores are private (`kernels/vector`'s `axpyCore` and its
 * siblings across the three widths), the answer-free kernels public.
 */
function allocsIn(ir, matcher) {
  let allocs = 0;
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "call" && ins.func === "rho_alloc") allocs += 1;
      if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs += 1;
      if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) {
    if (matcher(f.name)) walk(f.body);
  }
  return allocs;
}

describe("kernels test suites (tests/kernels/*.test.rho)", () => {
  const files = listTestFiles(TESTS_DIR);

  it("has the kernels suites to run", () => {
    assert.ok(files.length >= 3, `expected the kernels suites, found ${files.length}`);
  });

  for (const file of files) {
    it(`${file}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { source, result, live } = await runSuite(file);
      assert.equal(result, 0, `${file}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      const { format } = await import("../packages/compiler/dist/src/index.js");
      assert.equal(
        format(source),
        source,
        `${file}: test suites must be in canonical format`,
      );
    });
  }

  it("every bare core and every answer-free kernel allocates nothing (the IR pin)", async () => {
    // The driver exercises the whole surface once; the compiled IR's core
    // bodies carry the loops the wrappers admit.
    const driver = [
      'import "kernels/vector";',
      'import "kernels/vectorf32";',
      'import "kernels/intvector";',
      'import "kernels/gemm";',
      "",
      "fn twice(v: f64) -> f64 {",
      "  v * 2.0",
      "}",
      "",
      "fn addPair(x: f64, y: f64) -> f64 {",
      "  x + y",
      "}",
      "",
      "fn main() -> i32 {",
      "  let a: Array[f64] = Array.new(37, 1.5);",
      "  let b: Array[f64] = Array.new(37, 2.0);",
      "  let mut o: Array[f64] = Array.new(37, 0.0);",
      "  vector.fillInto(o, 1.0);",
      "  vector.copyInto(o, a);",
      "  vector.scaleInto(o, a, 2.0);",
      "  vector.axpyInto(o, 2.0, a, b);",
      "  vector.addInto(o, a, b);",
      "  vector.subInto(o, a, b);",
      "  vector.mulInto(o, a, b);",
      "  vector.divInto(o, a, b);",
      "  vector.addScalarInto(o, a, 1.0);",
      "  vector.subScalarInto(o, a, 1.0);",
      "  vector.mulScalarInto(o, a, 2.0);",
      "  vector.divScalarInto(o, a, 2.0);",
      "  vector.mapInto(o, a, twice);",
      "  vector.zipMapInto(o, a, b, addPair);",
      "  vector.sum(a);",
      "  vector.min(a);",
      "  vector.max(a);",
      "  vector.countEq(a, 0.5);",
      "  vector.dot(a, b);",
      "  let fa: Array[f32] = Array.new(37, 1.5);",
      "  let fb: Array[f32] = Array.new(37, 2.0);",
      "  let mut fo: Array[f32] = Array.new(37, 0.0);",
      "  vectorf32.fillInto(fo, 1.0);",
      "  vectorf32.copyInto(fo, fa);",
      "  vectorf32.axpyInto(fo, 2.0, fa, fb);",
      "  vectorf32.addInto(fo, fa, fb);",
      "  vectorf32.subInto(fo, fa, fb);",
      "  vectorf32.mulInto(fo, fa, fb);",
      "  vectorf32.divInto(fo, fa, fb);",
      "  vectorf32.scaleInto(fo, fa, 2.0);",
      "  vectorf32.addScalarInto(fo, fa, 1.0);",
      "  vectorf32.subScalarInto(fo, fa, 1.0);",
      "  vectorf32.mulScalarInto(fo, fa, 2.0);",
      "  vectorf32.divScalarInto(fo, fa, 2.0);",
      "  vectorf32.sum(fa);",
      "  vectorf32.min(fa);",
      "  vectorf32.max(fa);",
      "  vectorf32.countEq(fa, 0.5);",
      "  vectorf32.dot(fa, fb);",
      "  let ia: Array[i32] = Array.new(37, 3);",
      "  let ib: Array[i32] = Array.new(37, 5);",
      "  let mut io: Array[i32] = Array.new(37, 0);",
      "  intvector.fillInto(io, 1);",
      "  intvector.copyInto(io, ia);",
      "  intvector.addInto(io, ia, ib);",
      "  intvector.subInto(io, ia, ib);",
      "  intvector.mulInto(io, ia, ib);",
      "  intvector.divInto(io, ia, ib);",
      "  intvector.addScalarInto(io, ia, 1);",
      "  intvector.subScalarInto(io, ia, 1);",
      "  intvector.mulScalarInto(io, ia, 2);",
      "  intvector.divScalarInto(io, ia, 2);",
      "  intvector.sum(ia);",
      "  intvector.min(ia);",
      "  intvector.max(ia);",
      "  intvector.countEq(ia, 3);",
      "  intvector.dot(ia, ib);",
      "  gemm.matmulInto(o, a, b, 6, 6, 6);",
      "  gemm.matmulIntoF32(fo, fa, fb, 6, 6, 6);",
      "  0",
      "}",
      "",
    ].join("\n");
    const compiled = compileProject(driver, {
      path: "/kernels-pin/probe.rho",
      resolve: resolveImport,
      scopes: [{ dir: "/kernels-pin", dependencies: repoDependencyTable() }],
    });
    assert.equal(
      compiled.result.ok,
      true,
      `the pin driver failed to compile:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
    );
    const ir = compiled.ir ?? compiled.result.ir;
    // The bare cores: every function the package names `*Core`.
    const coreAllocs = allocsIn(ir, (name) => name.endsWith("Core"));
    assert.equal(
      coreAllocs,
      0,
      `a bare core allocates — the no-temporary law broke (${coreAllocs} allocation instructions)`,
    );
    // The answer-free kernels: unit/f64/i64 answers and the Option
    // extremes (the escape analysis keeps a matched-in-scope Option off
    // the heap; the walk itself allocates nothing either way).
    const answerFree = /^(vector|vectorf32|intvector)\.(fillInto|sum|min|max|countEq)$/;
    const freeAllocs = allocsIn(ir, (name) => answerFree.test(name));
    assert.equal(
      freeAllocs,
      0,
      `an answer-free kernel allocates (${freeAllocs} allocation instructions)`,
    );
  });
});
