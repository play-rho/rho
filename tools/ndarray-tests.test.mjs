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
 * allocation of any kind. The copy-taking operations (`from`, `zeros`,
 * `filled`, `reshape`, `flatten`, `toArray`, `clone`, `shape`) are the
 * documented passes — deliberately not pinned here; the suites hold their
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
  });
});
