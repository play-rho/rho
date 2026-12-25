import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";

const TESTS_DIR = fileURLToPath(new URL("../tests/ndarray/", import.meta.url));

/**
 * The @rho-libs/ndarray pins: `tests/ndarray/*.test.rho`, ordinary rho
 * programs whose `std/test` checks hold every unit to its laws — the
 * checked-shape constructions, the row-major get/set round trips, the
 * reshape/flatten orders, the documented copies' independence, the
 * equality law (NaN included), the display shape, and every NdErr refusal
 * matched by variant and payload with the nothing-written proofs. Three
 * further laws ride this leg: every check passes (a suite's `main`
 * answers `test.exitCode`, 0 only when every check passed), the run leaks
 * nothing, and the source is in canonical format.
 *
 * The no-copy accessor law is pinned here one level sharper than the
 * suites can spell it, exactly as the kernels leg pins its cores: this
 * leg compiles a driver through the real pipeline and walks the IR —
 * `get`/`set` contain ZERO real allocations (no `rho_alloc`, no
 * allocStruct): the only enumerations are the language's own two
 * `allocEnum` answer boxes per Result, and the cell read is a direct
 * indexed load, so no array copy can hide on the accessor path; the
 * answer-free reads (`rank`/`len`/`dim`) and the equality walk contain no
 * allocation of any kind. The slice-b no-temporary family rides the same
 * walker: every checked `*Into` form and `mulAddInto` contains zero real
 * allocations at all four widths (its enumerations are only the answer
 * boxes its return paths spell, the language's own Result layout — the
 * delegated kernels allocate their boxes in their own bodies), and
 * `scaleInPlace` — infallible, unit — contains no allocation of any
 * kind. The fused `mulAddCore` and the shape gates contain no allocation
 * a hidden copy could hide in. The copy-taking operations (`from`,
 * `zeros`, `filled`, `reshape`, `flatten`, `toArray`, `clone`, `shape`,
 * and the allocating elementwise conveniences: `add` and its scalar
 * forms, `map`/`zipMap`, the six mask comparisons) are the documented
 * passes — deliberately not pinned here; the suites hold their
 * independence and their costs to the docs' words.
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
 * The allocation walk over the compiled IR, split by kind: `real` counts
 * `rho_alloc` calls and struct allocations (a copy, a box, a grown
 * buffer), `enums` counts enum allocations (the language's Result/Option
 * answer boxes). The accessor law needs the split: a get/set whose every
 * allocation is its answer box is no-copy; one real allocation is a
 * hidden copy.
 */
function allocsIn(ir, matcher) {
  let real = 0;
  let enums = 0;
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "call" && ins.func === "rho_alloc") real += 1;
      if (ins.k === "allocStruct") real += 1;
      if (ins.k === "allocEnum") enums += 1;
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
  return { real, enums };
}

describe("ndarray test suites (tests/ndarray/*.test.rho)", () => {
  const files = listTestFiles(TESTS_DIR);

  it("has the ndarray suites to run", () => {
    assert.ok(files.length >= 2, `expected the ndarray suites, found ${files.length}`);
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

  it("the accessor path allocates nothing a copy could hide in (the IR pin)", async () => {
    // The driver exercises every unit's accessors once each, matched in
    // scope, so the compiled bodies are the ones the law names.
    const driver = [
      'import "ndarray/dense";',
      'import "ndarray/densef32";',
      'import "ndarray/densei32";',
      'import "ndarray/densei64";',
      "",
      "fn main() -> i32 {",
      "  let mut a = match dense.from([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match a.set([1, 2], 9.0) {",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  let v = a.get([0, 1]);",
      "  let r = a.rank();",
      "  let n = a.len();",
      "  let d = a.dim(1);",
      "  let b = match dense.from([1.0, 2.0, 8.5, 4.0], [2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      '  println("${a} ${v.unwrapOr(0.0)} ${r} ${n} ${d.unwrapOr(0)} ${a == b}");',
      "",
      "  let mut f = match densef32.from([1.0, 2.0], [2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match f.set([1], 7.0) {",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  let fv = f.get([0]);",
      "  let fr = f.rank();",
      '  println("${f} ${fv.unwrapOr(0.0)} ${fr}");',
      "",
      "  let mut i = match densei32.from([1, 2], [2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match i.set([0], 7) {",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  let iv = i.get([1]);",
      "  let iw = i.len();",
      '  println("${i} ${iv.unwrapOr(0)} ${iw}");',
      "",
      "  let mut w = match densei64.from([1, 2], [2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match w.set([1], 7) {",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  let wv = w.get([0]);",
      "  let wd = w.dim(0);",
      '  println("${w} ${wv.unwrapOr(0)} ${wd.unwrapOr(0)}");',
      "",
      "  let mut oa = match dense.zeros([2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let ia = match dense.filled([2, 2], 2.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let ib = match dense.filled([2, 2], 3.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let ic = match dense.filled([2, 2], 1.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  dense.addInto(oa, ia, ib);",
      "  dense.subInto(oa, ia, ib);",
      "  dense.mulInto(oa, ia, ib);",
      "  dense.divInto(oa, ia, ib);",
      "  dense.mulAddInto(oa, ia, ib, ic);",
      "  dense.addScalarInto(oa, ia, 1.0);",
      "  dense.subScalarInto(oa, ia, 1.0);",
      "  dense.mulScalarInto(oa, ia, 2.0);",
      "  dense.divScalarInto(oa, ia, 2.0);",
      "  dense.scaleInPlace(ia, 2.0);",
      "",
      "  let of = match densef32.zeros([2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let iff = match densef32.filled([2], 2.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let jf = match densef32.filled([2], 3.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let kf = match densef32.filled([2], 1.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  densef32.addInto(of, iff, jf);",
      "  densef32.subInto(of, iff, jf);",
      "  densef32.mulInto(of, iff, jf);",
      "  densef32.divInto(of, iff, jf);",
      "  densef32.mulAddInto(of, iff, jf, kf);",
      "  densef32.addScalarInto(of, iff, 1.0);",
      "  densef32.subScalarInto(of, iff, 1.0);",
      "  densef32.mulScalarInto(of, iff, 2.0);",
      "  densef32.divScalarInto(of, iff, 2.0);",
      "  densef32.scaleInPlace(iff, 2.0);",
      "",
      "  let oi = match densei32.zeros([2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let ii = match densei32.filled([2], 2) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let ji = match densei32.filled([2], 3) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let ki = match densei32.filled([2], 1) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  densei32.addInto(oi, ii, ji);",
      "  densei32.subInto(oi, ii, ji);",
      "  densei32.mulInto(oi, ii, ji);",
      "  densei32.divInto(oi, ii, ji);",
      "  densei32.mulAddInto(oi, ii, ji, ki);",
      "  densei32.addScalarInto(oi, ii, 1);",
      "  densei32.subScalarInto(oi, ii, 1);",
      "  densei32.mulScalarInto(oi, ii, 2);",
      "  densei32.divScalarInto(oi, ii, 2);",
      "  densei32.scaleInPlace(ii, 2);",
      "",
      "  let ow = match densei64.zeros([2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let iw = match densei64.filled([2], 2) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let jw = match densei64.filled([2], 3) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let kw = match densei64.filled([2], 1) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  densei64.addInto(ow, iw, jw);",
      "  densei64.subInto(ow, iw, jw);",
      "  densei64.mulInto(ow, iw, jw);",
      "  densei64.divInto(ow, iw, jw);",
      "  densei64.mulAddInto(ow, iw, jw, kw);",
      "  densei64.addScalarInto(ow, iw, 1);",
      "  densei64.subScalarInto(ow, iw, 1);",
      "  densei64.mulScalarInto(ow, iw, 2);",
      "  densei64.divScalarInto(ow, iw, 2);",
      "  densei64.scaleInPlace(iw, 2);",
      '  println("${oa} ${of} ${oi} ${ow}");',
      "  0",
      "}",
      "",
    ].join("\n");
    const compiled = compileProject(driver, {
      path: "/ndarray-pin/probe.rho",
      resolve: resolveImport,
      scopes: [{ dir: "/ndarray-pin", dependencies: repoDependencyTable() }],
    });
    assert.equal(
      compiled.result.ok,
      true,
      `the pin driver failed to compile:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
    );
    const ir = compiled.ir ?? compiled.result.ir;

    // get/set: zero real allocations at every width — the only
    // enumerations are the language's own Ok/Err answer boxes, and the
    // cell access is a direct indexed load, so no copy can hide here.
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      for (const method of ["get", "set"]) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.NdArray__${method}`);
        assert.equal(
          real,
          0,
          `${unit}.${method} makes a real allocation — a copy hid on the accessor path`,
        );
        assert.ok(
          enums <= 2,
          `${unit}.${method} allocates beyond its two answer boxes (${enums} enum allocations)`,
        );
      }
      // The answer-free reads and the equality walk: no allocation of any
      // kind (the suites pin the same law through the memory counters).
      for (const method of ["rank", "len", "dim", "eq"]) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.NdArray__${method}`);
        assert.equal(
          real + enums,
          0,
          `${unit}.${method} allocates (${real} real, ${enums} enum) — the answer-free law broke`,
        );
      }
    }

    // The flat-index validator behind get/set: refusals and the answer
    // are enum boxes alone — no allocation a bounds re-copy could hide in.
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      const { real } = allocsIn(ir, (name) => name === `${unit}.flatOf`);
      assert.equal(
        real,
        0,
        `${unit}.flatOf makes a real allocation — the validator allocates`,
      );
    }

    // The slice-b no-temporary family: every Into form and scaleInPlace
    // contains ZERO real allocations at every width — the writes land in
    // the caller's array, and any hidden copy (a cells clone, a shape
    // clone, a grown buffer) would be a real allocation. The enumerations
    // are answer boxes only: the form's own gate refusals and Ok, plus —
    // on the delegated widths — the folded kernels call's own Result
    // layout, which the inliner merges into the caller's body; eight
    // admits every measured shape while a stray ninth box still trips it.
    const intoFamily = [
      "addInto",
      "subInto",
      "mulInto",
      "divInto",
      "mulAddInto",
      "scaleInPlace",
      "addScalarInto",
      "subScalarInto",
      "mulScalarInto",
      "divScalarInto",
    ];
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      for (const method of intoFamily) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.${method}`);
        assert.equal(
          real,
          0,
          `${unit}.${method} makes a real allocation — a temporary hid on the no-temporary path`,
        );
        assert.ok(
          enums <= 8,
          `${unit}.${method} allocates beyond its answer boxes (${enums} enum allocations)`,
        );
      }
      // The fused core and the boolean shape walk: no allocation of any
      // kind — the fused pass reads then writes, the walk compares, and
      // neither delegates anything the inliner could fold in.
      for (const helper of ["sameShape", "mulAddCore"]) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.${helper}`);
        assert.equal(
          real + enums,
          0,
          `${unit}.${helper} allocates (${real} real, ${enums} enum) — the core allocates`,
        );
      }
      // The integer widths' divisor pre-pass: its Option answer is enum
      // boxes alone, no real allocation a divisor re-copy could hide in.
      if (unit === "densei32" || unit === "densei64") {
        const { real } = allocsIn(ir, (name) => name === `${unit}.firstZeroDivisor`);
        assert.equal(
          real,
          0,
          `${unit}.firstZeroDivisor makes a real allocation — the pre-pass allocates`,
        );
      }
    }
  });
});
