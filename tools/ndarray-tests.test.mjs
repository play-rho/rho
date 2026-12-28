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
 * a hidden copy could hide in. The slice-c surface rides the same pins:
 * every scalar-answer reduction (`sum`/`product`/`min`/`max`/
 * `countTrue`/`norm`/`norm1`/`normInf`) and `dot` contains zero real
 * allocations at every width (the enumerations bounded at the measured
 * answer boxes), the plain cores (`transposeCore`, the integer widths'
 * `matmulCore`, the i64 reduction cores) contain no allocation of any
 * kind, and a call-target pin holds every slice-c function to its own
 * documented helpers — the teeth the allocation counts cannot carry
 * alone, because an array allocation lowers to the array-fill
 * intrinsics no alloc walk sees, so a hidden cells copy would be a call
 * into `copied`/`copyInto`/a kernels routine and the sets refuse it.
 * Since the shared-spine refactor the faces delegate their shape law
 * and their walks to `ndarray/core`, so the walk reads the `core.`
 * calls too and every set names the spine helpers that face's source
 * spells, beside the face's own wrapper spellings.
 * `transpose` and `matmul` answer new arrays: their law is the answer's
 * own struct as the one real allocation, their callees the documented
 * helpers — and matmul's input side rides its own sharpened law: the
 * arrays' own flats feed the kernels' gemm (the struct's row-major
 * store is the layout the kernel spells), the call-target set admits no
 * `copied`/`toArray`, and the suite-side steady-state pin
 * (tests/ndarray/linalg.test.rho) holds the runtime counter to that
 * same per-call cost. The slice-d surface rides the same pins: the broadcast Into
 * family joins the no-temporary list, the broadcast walks
 * (`windowCore`, `broadcastCopyCore`, `broadcastZipCore`) join the plain
 * cores (their working set is the O(rank) stride arrays the array-fill
 * intrinsics carve — the same shape transposeCore spells), the join
 * gate `intoJoinErr` and the counter `joinedCells` carry real == 0, and
 * the call-target pin extends to every slice-d function — the windows
 * call their gather core and nothing else, the broadcast family calls
 * the join law and the zip core and nothing else. Since the spine
 * refactor the faces' walk names are one-line delegates: the bare-loop
 * law itself lives on the compiled spine bodies (`core.transposeCore__f64`
 * and siblings, the devirtualized zip specializations included), pinned
 * to zero calls and zero allocations with the spelling required present,
 * and the gate wrappers the slice-d paths ride (`validate`, `intoJoinErr`,
 * `joinedCells`, `shapeErr`) carry their spine call and the `NdErr`
 * mapper alone. The copy-taking
 * operations (`from`,
 * `zeros`, `filled`, `reshape`, `flatten`, `toArray`, `clone`, `shape`,
 * and the allocating elementwise conveniences: `add` and its scalar
 * forms, `map`/`zipMap`, the six mask comparisons, and the slice-d
 * answers-a-new-array faces `window`/`row`/`col`/`broadcastTo`/the
 * broadcast zips) are the documented
 * passes — deliberately not pinned here; the suites hold their
 * independence and their costs to the docs' words.
 */

function listTestFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.rho"))
    .sort();
}

const resolveImport = diskResolver();

async function runSuite(file, build) {
  const source = readFileSync(join(TESTS_DIR, file), "utf8");
  const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
  const compiled = compileProject(source, {
    path: join(TESTS_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
    dependencyUnits: ["test"],
    ...(build !== undefined ? { build } : {}),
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
      "",
      "  // The slice-c calls: every reduction, the linear algebra and the",
      "  // transposing copy at every width, so the compiled bodies are the",
      "  // ones the slice-c pins name.",
      "  dense.sum(oa);",
      "  dense.product(oa);",
      "  dense.min(oa);",
      "  dense.max(oa);",
      "  dense.countTrue(oa);",
      "  dense.dot(oa, ia);",
      "  dense.matmul(oa, ia);",
      "  dense.norm(oa);",
      "  dense.norm1(oa);",
      "  dense.normInf(oa);",
      "  dense.transpose(oa);",
      "",
      "  densef32.sum(of);",
      "  densef32.product(of);",
      "  densef32.min(of);",
      "  densef32.max(of);",
      "  densef32.countTrue(of);",
      "  densef32.dot(of, iff);",
      "  densef32.matmul(of, iff);",
      "  densef32.norm(of);",
      "  densef32.norm1(of);",
      "  densef32.normInf(of);",
      "  densef32.transpose(of);",
      "",
      "  densei32.sum(oi);",
      "  densei32.product(oi);",
      "  densei32.min(oi);",
      "  densei32.max(oi);",
      "  densei32.countTrue(oi);",
      "  densei32.dot(oi, ii);",
      "  densei32.matmul(oi, ii);",
      "  densei32.norm(oi);",
      "  densei32.norm1(oi);",
      "  densei32.normInf(oi);",
      "  densei32.transpose(oi);",
      "",
      "  densei64.sum(ow);",
      "  densei64.product(ow);",
      "  densei64.min(ow);",
      "  densei64.max(ow);",
      "  densei64.countTrue(ow);",
      "  densei64.dot(ow, iw);",
      "  densei64.matmul(ow, iw);",
      "  densei64.norm(ow);",
      "  densei64.norm1(ow);",
      "  densei64.normInf(ow);",
      "  densei64.transpose(ow);",
      '  println("${oa} ${of} ${oi} ${ow}");',
      "",
      "  // The slice-d calls: every window read, the broadcast shape, the",
      "  // stretch, the four zips and the four Into forms at every width,",
      "  // so the compiled bodies are the ones the slice-d pins name.",
      "  dense.window(oa, [0, 0], [1, 2]);",
      "  dense.row(oa, 0);",
      "  dense.col(oa, 1);",
      "  dense.broadcastShape([3, 1], [1, 2]);",
      "  dense.broadcastTo(ia, [2, 2]);",
      "  let bc = match dense.filled([2, 1], 2.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let br = match dense.filled([1, 2], 3.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  dense.addBroadcast(bc, br);",
      "  dense.subBroadcast(bc, br);",
      "  dense.mulBroadcast(bc, br);",
      "  dense.divBroadcast(bc, br);",
      "  dense.addBroadcastInto(oa, bc, br);",
      "  dense.subBroadcastInto(oa, bc, br);",
      "  dense.mulBroadcastInto(oa, bc, br);",
      "  dense.divBroadcastInto(oa, bc, br);",
      "",
      "  let bcf = match densef32.filled([2, 1], 2.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let brf = match densef32.filled([1, 2], 3.0) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let obf = match densef32.zeros([2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  densef32.window(obf, [0, 0], [1, 2]);",
      "  densef32.row(obf, 1);",
      "  densef32.col(obf, 0);",
      "  densef32.broadcastShape([3, 1], [1, 2]);",
      "  densef32.broadcastTo(brf, [2, 2]);",
      "  densef32.addBroadcast(bcf, brf);",
      "  densef32.subBroadcast(bcf, brf);",
      "  densef32.mulBroadcast(bcf, brf);",
      "  densef32.divBroadcast(bcf, brf);",
      "  densef32.addBroadcastInto(obf, bcf, brf);",
      "  densef32.subBroadcastInto(obf, bcf, brf);",
      "  densef32.mulBroadcastInto(obf, bcf, brf);",
      "  densef32.divBroadcastInto(obf, bcf, brf);",
      "",
      "  let bci = match densei32.filled([2, 1], 2) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let bri = match densei32.filled([1, 2], 3) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let obi = match densei32.zeros([2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  densei32.window(obi, [0, 0], [1, 2]);",
      "  densei32.row(obi, 1);",
      "  densei32.col(obi, 0);",
      "  densei32.broadcastShape([3, 1], [1, 2]);",
      "  densei32.broadcastTo(bri, [2, 2]);",
      "  densei32.addBroadcast(bci, bri);",
      "  densei32.subBroadcast(bci, bri);",
      "  densei32.mulBroadcast(bci, bri);",
      "  densei32.divBroadcast(bci, bri);",
      "  densei32.addBroadcastInto(obi, bci, bri);",
      "  densei32.subBroadcastInto(obi, bci, bri);",
      "  densei32.mulBroadcastInto(obi, bci, bri);",
      "  densei32.divBroadcastInto(obi, bci, bri);",
      "",
      "  let bcw = match densei64.filled([2, 1], 2) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let brw = match densei64.filled([1, 2], 3) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let obw = match densei64.zeros([2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  densei64.window(obw, [0, 0], [1, 2]);",
      "  densei64.row(obw, 1);",
      "  densei64.col(obw, 0);",
      "  densei64.broadcastShape([3, 1], [1, 2]);",
      "  densei64.broadcastTo(brw, [2, 2]);",
      "  densei64.addBroadcast(bcw, brw);",
      "  densei64.subBroadcast(bcw, brw);",
      "  densei64.mulBroadcast(bcw, brw);",
      "  densei64.divBroadcast(bcw, brw);",
      "  densei64.addBroadcastInto(obw, bcw, brw);",
      "  densei64.subBroadcastInto(obw, bcw, brw);",
      "  densei64.mulBroadcastInto(obw, bcw, brw);",
      "  densei64.divBroadcastInto(obw, bcw, brw);",
      '  println("${oa} ${of} ${oi} ${ow} ${obf} ${obi} ${obw}");',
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
    // layout, which the inliner merges into the caller's body; ten
    // admits every measured shape while a stray eleventh box still trips
    // it (the KerErr row set crossed the inline-enum threshold at nine
    // variants, adding the folded call's two boxed Err constructions).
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
      "addBroadcastInto",
      "subBroadcastInto",
      "mulBroadcastInto",
      "divBroadcastInto",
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
          enums <= 10,
          `${unit}.${method} allocates beyond its answer boxes (${enums} enum allocations)`,
        );
      }
      // The fused core and the boolean shape walk: no allocation of any
      // kind — the fused pass reads then writes, the walk compares, and
      // neither delegates anything the inliner could fold in. The
      // slice-d counter (joinedCells) rides the same law.
      for (const helper of ["sameShape", "mulAddCore", "joinedCells"]) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.${helper}`);
        assert.equal(
          real + enums,
          0,
          `${unit}.${helper} allocates (${real} real, ${enums} enum) — the core allocates`,
        );
      }
      // The integer widths' divisor pre-pass and the broadcast join
      // gate: their Option answers are enum boxes alone, no real
      // allocation a divisor re-copy or a shape re-build could hide in.
      for (const helper of ["firstZeroDivisor", "intoJoinErr"]) {
        if (helper === "firstZeroDivisor" && unit !== "densei32" && unit !== "densei64") continue;
        if (helper === "intoJoinErr") {
          const { real } = allocsIn(ir, (name) => name === `${unit}.${helper}`);
          assert.equal(
            real,
            0,
            `${unit}.${helper} makes a real allocation — the gate allocates`,
          );
          continue;
        }
        const { real } = allocsIn(ir, (name) => name === `${unit}.${helper}`);
        assert.equal(
          real,
          0,
          `${unit}.${helper} makes a real allocation — the pre-pass allocates`,
        );
      }
    }

    // The slice-c reductions and the inner product: every scalar answer
    // contains ZERO real allocations at every width — no cells copy, no
    // struct — and enumerations are the answer boxes alone. The bounds
    // are the measured shapes plus headroom (norm folds the kernels'
    // dot Result; dot carries its gate's boxes beside the kernels' own),
    // so a stray extra box still trips.
    const scalarFamily = {
      dense: {
        sum: 4,
        product: 4,
        min: 4,
        max: 4,
        countTrue: 4,
        norm: 4,
        norm1: 4,
        normInf: 4,
        dot: 8,
      },
    };
    scalarFamily.densef32 = scalarFamily.dense;
    scalarFamily.densei32 = scalarFamily.dense;
    scalarFamily.densei64 = scalarFamily.dense;
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      for (const [method, enumBound] of Object.entries(scalarFamily[unit])) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.${method}`);
        assert.equal(
          real,
          0,
          `${unit}.${method} makes a real allocation — a copy hid on the reduction path`,
        );
        assert.ok(
          enums <= enumBound,
          `${unit}.${method} allocates beyond its answer boxes (${enums} enum allocations)`,
        );
      }
    }

    // The slice-c plain cores: no allocation of any kind — the fold is
    // the loop, the answer is a scalar or a write into the caller's
    // array. Since the shared-spine refactor the four element walks
    // (`transposeCore`, `windowCore`, `broadcastCopyCore`,
    // `broadcastZipCore`) live in `ndarray/core`: the faces' own names
    // are zero-allocation one-line delegates (the plainCores walk still
    // holds them to that), and the bare-loop law itself moved to the
    // compiled spine bodies, pinned below beside the call-target sets.
    const plainCores = [
      "transposeCore",
      "matmulCore",
      "sumCore",
      "productCore",
      "minCore",
      "maxCore",
      "countTrueCore",
      "dotCore",
      "normCore",
      "norm1Core",
      "normInfCore",
      "windowCore",
      "broadcastCopyCore",
      "broadcastZipCore",
    ];
    // The walk names the spine refactor turned into delegates, and the
    // plain-core names that are still the loops themselves.
    const spineWalks = ["transposeCore", "windowCore", "broadcastCopyCore", "broadcastZipCore"];
    const bareCores = plainCores.filter((helper) => !spineWalks.includes(helper));
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      for (const helper of plainCores) {
        const { real, enums } = allocsIn(ir, (name) => name === `${unit}.${helper}`);
        assert.equal(
          real + enums,
          0,
          `${unit}.${helper} allocates (${real} real, ${enums} enum) — the core allocates`,
        );
      }
    }

    // The slice-c call-target pin — the teeth the allocation counts
    // cannot carry alone, because an array allocation lowers to the
    // array-fill intrinsics no alloc walk sees. Every slice-c function
    // may call only its own documented helpers: a hidden cells copy
    // would be a call into `copied`/`copyInto`/a kernels routine, and
    // the sets below refuse it. Since the shared-spine refactor the
    // faces delegate their shape law and their walks to `ndarray/core`,
    // so the walk reads the `core.` calls too and each set names the
    // spine helpers that face's source spells — the face's own wrapper
    // name beside the folded `core.*` spelling of the same helper (the
    // inliner folds a one-line wrapper into its caller or leaves the
    // call; both spellings pass, and a generic spine walk carries the
    // face's width in the IR name — `core.transposeCore__f64`). The
    // delegated names stay allowed beside the folded body (the inliner
    // may fold the kernels' core in or leave it a call — both spellings
    // pass; anything else trips).
    const kernelCallees = {
      dense: { sum: "vector.sum", min: "vector.min", max: "vector.max", dot: "vector.dot", norm: "vector.dot" },
      densef32: {
        sum: "vectorf32.sum",
        min: "vectorf32.min",
        max: "vectorf32.max",
        dot: "vectorf32.dot",
        norm: "vectorf32.dot",
      },
      densei32: {
        sum: "intvector.sum",
        min: "intvector.min",
        max: "intvector.max",
        dot: "intvector.dot",
      },
    };
    const ownCoreCallees = {
      sum: "sumCore",
      product: "productCore",
      min: "minCore",
      max: "maxCore",
      countTrue: "countTrueCore",
      norm: "normCore",
      norm1: "norm1Core",
      normInf: "normInfCore",
      dot: "dotCore",
    };
    // Each face's generic delegation monomorphizes at its element width,
    // so the spine helper's IR name carries the suffix
    // (`core.transposeCore__f64` for `dense`).
    const spineWidth = { dense: "f64", densef32: "f32", densei32: "i32", densei64: "i64" };
    const pkgCall = /^(dense|densef32|densei32|densei64|vector|intvector|vectorf32|gemm|core)\./;
    function callTargetsIn(ir, name) {
      const targets = new Set();
      const walk = (instrs) => {
        for (const ins of instrs) {
          if (ins.k === "call" && pkgCall.test(ins.func ?? "")) targets.add(ins.func);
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
        if (f.name === name) walk(f.body);
      }
      return [...targets].sort();
    }
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      const width = spineWidth[unit];
      // The spine spellings a face may ride for one walk: the face's own
      // wrapper name beside the folded spine spelling of the same walk.
      const spineOf = (walk) => [`${unit}.${walk}`, `core.${walk}__${width}`];
      const unitKernels = kernelCallees[unit] ?? {};
      // The i64 module's own cores ride the same shape one level in: a
      // public name may call its own core (which the inliner may fold
      // away entirely), nothing else.
      const own = unit === "densei64" ? ownCoreCallees : {};
      const allowedOf = (method) => {
        if (unitKernels[method]) {
          // The kernels' public name rides an explicit private core behind
          // it now (the kernels window arms): the inliner may fold the
          // core in or leave it a call — both spellings pass.
          const pub = unitKernels[method];
          return new Set([pub, `${pub}Core`]);
        }
        return new Set(own[method] ? [`${unit}.${own[method]}`] : []);
      };
      const allowed = {
        sum: allowedOf("sum"),
        product: allowedOf("product"),
        min: allowedOf("min"),
        max: allowedOf("max"),
        countTrue: allowedOf("countTrue"),
        norm: allowedOf("norm"),
        norm1: allowedOf("norm1"),
        normInf: allowedOf("normInf"),
        dot: allowedOf("dot"),
        // transpose's source: the answer's shape from the spine's
        // reversedShape, the cells through its own walk name beside the
        // monomorphized spine body.
        transpose: new Set([...spineOf("transposeCore"), "core.reversedShape"]),
        // The slice-d faces, exact to each source: the windows call
        // their gather walk and the cell counter (row and col are bare
        // loops over the flat — nothing at all), the join law rides the
        // spine's broadcastShape (whose body carries the validate
        // pre-pass and, on the error path, the `?` crossing's mapper
        // through the From bridge), the stretch calls the constructor's
        // validator and the copy walk, the zips call the join law, the
        // cell counter and the zip walk — each helper in its wrapper
        // spelling beside the folded spine spelling, the NdErr mapper
        // riding every folded validator.
        window: new Set([...spineOf("windowCore"), `${unit}.joinedCells`, "core.joinedCells"]),
        row: new Set([]),
        col: new Set([]),
        broadcastShape: new Set(["core.broadcastShape", "core.validate", `${unit}.shapeErr`]),
        broadcastTo: new Set([
          `${unit}.validate`,
          "core.validate",
          `${unit}.shapeErr`,
          "core.broadcastJoinGate",
          ...spineOf("broadcastCopyCore"),
        ]),
        addBroadcast: new Set([
          `${unit}.broadcastShape`,
          "core.broadcastShape",
          "core.validate",
          `${unit}.shapeErr`,
          `${unit}.joinedCells`,
          "core.joinedCells",
          ...spineOf("broadcastZipCore"),
        ]),
        subBroadcast: new Set([
          `${unit}.broadcastShape`,
          "core.broadcastShape",
          "core.validate",
          `${unit}.shapeErr`,
          `${unit}.joinedCells`,
          "core.joinedCells",
          ...spineOf("broadcastZipCore"),
        ]),
        mulBroadcast: new Set([
          `${unit}.broadcastShape`,
          "core.broadcastShape",
          "core.validate",
          `${unit}.shapeErr`,
          `${unit}.joinedCells`,
          "core.joinedCells",
          ...spineOf("broadcastZipCore"),
        ]),
        addBroadcastInto: new Set([
          `${unit}.intoJoinErr`,
          "core.intoJoinErr",
          `${unit}.shapeErr`,
          ...spineOf("broadcastZipCore"),
        ]),
        subBroadcastInto: new Set([
          `${unit}.intoJoinErr`,
          "core.intoJoinErr",
          `${unit}.shapeErr`,
          ...spineOf("broadcastZipCore"),
        ]),
        mulBroadcastInto: new Set([
          `${unit}.intoJoinErr`,
          "core.intoJoinErr",
          `${unit}.shapeErr`,
          ...spineOf("broadcastZipCore"),
        ]),
      };
      // matmul's documented helpers: the kernels' gemm entered with the
      // arrays' own flats (the struct's row-major store is the layout the
      // kernel spells — no input copy, so no `copied`/`toArray` call may
      // appear), or, at the widths the kernels' gemm does not spell, the
      // module's own plain core.
      allowed.matmul =
        unit === "dense"
          ? new Set(["gemm.matmul"])
          : unit === "densef32"
            ? new Set(["gemm.matmulF32"])
            : new Set([`${unit}.matmulCore`]);
      // The integer widths' divides carry the zero-divisor pre-pass
      // beside their family's helpers (the source spells it; the
      // inliner folds it in today, so the admission guards the
      // unfolded spelling).
      allowed.divBroadcast = new Set([
        `${unit}.broadcastShape`,
        "core.broadcastShape",
        "core.validate",
        `${unit}.shapeErr`,
        `${unit}.joinedCells`,
        "core.joinedCells",
        ...spineOf("broadcastZipCore"),
        ...(unit === "densei32" || unit === "densei64" ? [`${unit}.firstZeroDivisor`] : []),
      ]);
      allowed.divBroadcastInto = new Set([
        `${unit}.intoJoinErr`,
        "core.intoJoinErr",
        `${unit}.shapeErr`,
        ...spineOf("broadcastZipCore"),
        ...(unit === "densei32" || unit === "densei64" ? [`${unit}.firstZeroDivisor`] : []),
      ]);
      for (const [method, allowedSet] of Object.entries(allowed)) {
        const targets = callTargetsIn(ir, `${unit}.${method}`);
        // The devirtualizer's specializations of a documented callee
        // carry a `$dN` suffix on the callee's own name — the same
        // helper one level in, so the set check reads the stripped
        // spelling; anything else is a stray call path.
        const stray = targets.filter(
          (t) => !allowedSet.has(t) && !allowedSet.has(t.replace(/\$d\d+$/, "")),
        );
        assert.deepEqual(
          stray,
          [],
          `${unit}.${method} calls outside its documented helpers (${stray.join(", ")}) — a hidden copy path`,
        );
      }
      // The gate wrappers the slice-d paths delegate through: each
      // carries its spine call and the NdErr mapper alone. The
      // method-level walk reads one body only, so a hidden copy inside
      // a wrapper would evade it — these hold the wrappers to the same
      // exact law one level in.
      const wrapperAllowed = {
        validate: new Set(["core.validate", `${unit}.shapeErr`]),
        intoJoinErr: new Set(["core.intoJoinErr", `${unit}.shapeErr`]),
        joinedCells: new Set(["core.joinedCells"]),
        shapeErr: new Set([]),
      };
      for (const [name, allowedSet] of Object.entries(wrapperAllowed)) {
        const targets = callTargetsIn(ir, `${unit}.${name}`);
        const stray = targets.filter(
          (t) => !allowedSet.has(t) && !allowedSet.has(t.replace(/\$d\d+$/, "")),
        );
        assert.deepEqual(
          stray,
          [],
          `${unit}.${name} calls outside its documented helpers (${stray.join(", ")}) — a hidden copy path`,
        );
      }
      // The faces' walk names are one-line delegates since the spine
      // refactor: the wrapper body may call only its spine walk at the
      // face's width (the inliner may fold the wrapper away entirely —
      // an absent body carries no call and holds the same law).
      for (const walk of spineWalks) {
        const targets = callTargetsIn(ir, `${unit}.${walk}`);
        const stray = targets.filter((t) => t !== `core.${walk}__${width}`);
        assert.deepEqual(
          stray,
          [],
          `${unit}.${walk} calls outside its spine delegate (${stray.join(", ")}) — a hidden copy path`,
        );
      }
      // The spine bodies are the walks now: every `core.<walk>__width`
      // spelling present (the devirtualized zip specializations
      // included) calls nothing of the package's or the kernels' and
      // allocates nothing — its stride arrays ride the array-fill
      // intrinsics. The spelling must BE present: a face that stops
      // delegating drops the monomorphization, and this pin goes red on
      // the vanished walk — the premise moving is a red, never a silent
      // pass.
      for (const walk of spineWalks) {
        const spellingRe = new RegExp(`^core\\.${walk}__${width}(\\$d\\d+)?$`);
        const spellings = ir.funcs.map((f) => f.name).filter((n) => spellingRe.test(n));
        assert.ok(
          spellings.length >= 1,
          `core.${walk}__${width} is missing from the IR — the spine walk vanished`,
        );
        for (const spelling of spellings) {
          const { real, enums } = allocsIn(ir, (name) => name === spelling);
          assert.equal(
            real + enums,
            0,
            `${spelling} allocates (${real} real, ${enums} enum) — the spine walk allocates`,
          );
          const targets = callTargetsIn(ir, spelling);
          assert.deepEqual(
            targets,
            [],
            `${spelling} calls ${targets.join(", ")} — the spine walk is a bare loop`,
          );
        }
      }
      // The remaining plain cores call nothing of the package's or the
      // kernels': the walk is still the loop itself, the indexing the
      // intrinsics (the four walk names above now ride the delegate and
      // spine pins instead).
      for (const helper of bareCores) {
        const targets = callTargetsIn(ir, `${unit}.${helper}`);
        assert.deepEqual(
          targets,
          [],
          `${unit}.${helper} calls ${targets.join(", ")} — a core is a bare loop`,
        );
      }
    }

    // The documented copies' cost shape: transpose and matmul answer a
    // NEW array, so their law is not zero-allocation — it is the answer
    // alone. The one real allocation each body carries is the answer's
    // own struct (the arrays ride the array-fill intrinsics), and the
    // call-target pin above holds every other call out — matmul's input
    // side especially: the arrays' own flats feed the kernels' gemm and
    // no `copied`/`toArray` call may ride the path (the sets refuse it).
    // matmul's enumerations are its three gates' boxes plus the folded
    // kernels Result (measured post-change: 9 at the delegated widths,
    // 7 at the plain); the bounds leave headroom while a stray extra
    // still trips.
    for (const unit of ["dense", "densef32", "densei32", "densei64"]) {
      const t = allocsIn(ir, (name) => name === `${unit}.transpose`);
      assert.ok(
        t.real <= 1,
        `${unit}.transpose makes ${t.real} real allocations — beyond the answer's own struct`,
      );
      assert.ok(
        t.enums <= 2,
        `${unit}.transpose allocates ${t.enums} enum boxes — it refuses nothing`,
      );
      const mm = allocsIn(ir, (name) => name === `${unit}.matmul`);
      assert.ok(
        mm.real <= 1,
        `${unit}.matmul makes ${mm.real} real allocations — beyond the answer's own struct`,
      );
      assert.ok(
        mm.enums <= 12,
        `${unit}.matmul allocates ${mm.enums} enum boxes — beyond its gates and the kernels' Result`,
      );
      // The slice-d answers-a-new-array faces: the answer's own struct
      // is the one real allocation (its cells and shape ride the
      // array-fill intrinsics), and the enumerations are the gates'
      // refusal boxes plus the Ok — the bounds leave the measured
      // shapes headroom while a stray extra still trips.
      for (const method of [
        "window",
        "row",
        "col",
        "broadcastTo",
        "addBroadcast",
        "subBroadcast",
        "mulBroadcast",
        "divBroadcast",
      ]) {
        const a = allocsIn(ir, (name) => name === `${unit}.${method}`);
        assert.ok(
          a.real <= 1,
          `${unit}.${method} makes ${a.real} real allocations — beyond the answer's own struct`,
        );
        assert.ok(
          a.enums <= 12,
          `${unit}.${method} allocates ${a.enums} enum boxes — beyond its gates`,
        );
      }
    }
  });
  it("the generic surface's accessors and Into family allocate nothing a copy could hide in (the IR pin)", async () => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    // The driver exercises the generic surface's doors once each at the
    // f64 row and the width-2 byte-stored row (i16), so the compiled
    // bodies are the ones the law names.
    const driver = [
      'import "ndarray/array";',
      'import "ndarray/numeric";',
      "",
      "fn main() -> i32 {",
      "  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0], [2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let b = match array.fromElements[f64]([10.0, 20.0, 30.0, 40.0], [2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      '  let mut w16 = match array.fromElements[i16]([1, 2, 3, 4], [2, 2]) {',
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      '  let mut w16b = match array.fromElements[i16]([4, 3, 2, 1], [2, 2]) {',
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match array.set(a, [1, 1], 9.0) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  let v = match array.get(a, [0, 1]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let r = array.rank(a);",
      "  let n = array.len(a);",
      "  let d = match array.dim(a, 1) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let mut out = match array.zeros[f64]([2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match numeric.addInto(out, a, b) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  match numeric.subInto(out, a, b) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  match numeric.mulInto(out, a, b) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  match numeric.mulAddInto(out, a, b, out) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  match numeric.addScalarInto(out, a, 1.0) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  let sv: i16 = 7;",
      "  match array.set(w16, [0, 0], sv) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      "  let v16 = match array.get(w16, [1, 0]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let mut out16 = match array.zeros[i16]([2, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match numeric.addInto(out16, w16, w16b) {",
      "    Ok(_) => {},",
      "    Err(_) => return 1,",
      "  }",
      '  println("${v} ${r} ${n} ${d} ${v16} ${out[1, 0]} ${out16[0, 1]}");',
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const compiled = compileProject(driver, {
      path: "generic-ir-driver.rho",
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
      dependencyUnits: ["main"],
    });
    assert.equal(
      compiled.result.ok,
      true,
      `the generic IR driver compiles: ${compiled.result.diagnostics.map((x) => x.message).join("; ")}`,
    );
    const ir = compiled.result.ir;
    // The Into family: zero real allocations at both rows — the writes
    // land in the caller's buffer through the kernels' own bodies, and a
    // hidden copy (a cells clone, a shape clone) would be a real one.
    // The enumerations are the language's answer boxes (the gates' Ok and
    // the folded kernels' Result), bounded at the measured shapes.
    for (const name of [
      "numeric.addInto__f64",
      "numeric.subInto__f64",
      "numeric.mulInto__f64",
      "numeric.mulAddInto__f64",
      "numeric.addScalarInto__f64",
      "numeric.addInto__i16",
    ]) {
      const { real, enums } = allocsIn(ir, (x) => x === name);
      assert.equal(
        real,
        0,
        `${name} makes ${real} real allocations — a temporary hid on the no-temporary path`,
      );
      assert.ok(
        enums <= 6,
        `${name} allocates ${enums} enum boxes — beyond its answer boxes`,
      );
    }
    // The accessor doors: the cell read and the write are direct indexed
    // accesses over the handle's tables at both rows — no real
    // allocation a copy could ride, the enumerations the Result boxes
    // alone. The answer-free reads allocate nothing of any kind.
    for (const name of ["array.get__f64", "array.set__f64", "array.get__i16", "array.set__i16"]) {
      const { real, enums } = allocsIn(ir, (x) => x === name);
      assert.equal(real, 0, `${name} makes ${real} real allocations — the accessor law broke`);
      assert.ok(enums <= 8, `${name} allocates ${enums} enum boxes — the envelopes only`);
    }
    for (const name of ["array.rank__f64", "array.cellTotal__f64", "array.rank__i16", "array.cellTotal__i16"]) {
      const { real, enums } = allocsIn(ir, (x) => x === name);
      assert.equal(
        real + enums,
        0,
        `${name} allocates (${real} real, ${enums} enum) — the answer-free law broke`,
      );
    }
  });

  it("the handle's views allocate exactly the handle (the IR pin)", async () => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    const driver = [
      'import "ndarray/array";',
      'import "ndarray/storage";',
      "",
      "fn main() -> i32 {",
      "  let r = array.from[f64]([1.0, 2.0, 3.0, 4.0], [2, 2]);",
      "  match r {",
      "    Err(_) => return 1,",
      "    Ok(m) => {",
      "      let t = array.transpose(m);",
      "      let rv = match array.row(m, 0) { Ok(x) => x, Err(_) => return 2 };",
      "      let cv = match array.col(m, 1) { Ok(x) => x, Err(_) => return 3 };",
      "      let sq = array.squeeze(m);",
      "      let rv2 = match array.ravel(m) { Ok(x) => x, Err(_) => return 4 };",
      "      let b = match array.broadcastTo(m, [1, 2, 2]) { Ok(x) => x, Err(_) => return 5 };",
      "      let w = match array.window(m, [0, 0], [1, 1]) { Ok(x) => x, Err(_) => return 6 };",
      '      println("${t} ${rv} ${cv} ${sq} ${rv2} ${b} ${w}");',
      "      return 0;",
      "    }",
      "  }",
      "}",
    ].join("\n");
    const compiled = compileProject(driver, {
      path: "handle-ir-driver.rho",
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
      dependencyUnits: ["main"],
      });
    assert.equal(compiled.result.ok, true, `the IR driver compiles: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`);
    const ir = compiled.result.ir;
    // The one allocation every view name makes is the handle: `like`, the
    // frame builder, carries exactly one struct allocation and nothing
    // else, and no view body allocates at all (their enumerations are the
    // language's own answer envelopes where the name answers a Result).
    const like = allocsIn(ir, (name) => name === "array.like__f64");
    assert.equal(like.real, 1, `array.like__f64 makes ${like.real} real allocations — the handle is the one`);
    assert.equal(like.enums, 0, `array.like__f64 allocates ${like.enums} enum boxes — it answers the handle bare`);
    for (const view of ["transpose", "squeeze"]) {
      const v = allocsIn(ir, (name) => name === `array.${view}__f64`);
      assert.equal(v.real, 0, `array.${view}__f64 makes ${v.real} real allocations — the handle rides like`);
      assert.equal(v.enums, 0, `array.${view}__f64 allocates ${v.enums} enum boxes — it answers the handle bare`);
    }
    for (const view of ["row", "col", "ravel"]) {
      const v = allocsIn(ir, (name) => name === `array.${view}__f64`);
      assert.equal(v.real, 0, `array.${view}__f64 makes ${v.real} real allocations — the handle rides like`);
      // The enumerations are the language's own boxes: the Ok envelope and
      // the typed refusals' payloads (a bad row, a strided ravel) — no
      // copy a hidden cell walk could ride.
      assert.ok(v.enums <= 8, `array.${view}__f64 allocates ${v.enums} enum boxes — the envelopes only`);
    }
    for (const view of ["broadcastTo", "window"]) {
      const v = allocsIn(ir, (name) => name === `array.${view}__f64`);
      assert.ok(v.real <= 1, `array.${view}__f64 makes ${v.real} real allocations — the handle is the one`);
    }
  });

  it("no handle carries a value of its dtype parameter (the layout pin at two rows)", async () => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    const driver = [
      'import "ndarray/array";',
      "",
      "fn main() -> i32 {",
      "  let a = match array.from[f64]([1.0, 2.0, 3.0, 4.0], [2, 2]) { Ok(v) => v, Err(_) => return 1 };",
      "  let b = match array.from[i32]([1, 2, 3, 4], [2, 2]) { Ok(v) => v, Err(_) => return 2 };",
      "  let x = array.get(a, [0, 1]);",
      "  let y = array.get(b, [0, 1]);",
      "  match x { Ok(v) => { let _ = v; }, Err(_) => return 3 }",
      "  match y { Ok(v) => { let _ = v; }, Err(_) => return 4 }",
      "  return 0;",
      "}",
    ].join("\n");
    const compiled = compileProject(driver, {
      path: "handle-layout-driver.rho",
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
      dependencyUnits: ["main"],
      });
    assert.equal(compiled.result.ok, true, `the layout driver compiles: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`);
    const ir = compiled.result.ir;
    const row = (name) => {
      const s = ir.structs.find((d) => d.name === name);
      assert.ok(s !== undefined, `the struct '${name}' is lowered`);
      return s;
    };
    const fieldShapes = (s) =>
      s.fields.map((f) => ({
        name: f.name,
        offset: f.offset,
        size: f.size,
        kind: f.type.kind,
        prim: f.type.kind === "prim" ? f.type.name : undefined,
      }));
    const h64 = row("array.NdArray[f64]");
    const h32 = row("array.NdArray[i32]");
    // The handle's fields are the record's five, at identical offsets and
    // sizes across the two rows: the dtype parameter never appears as a
    // field value (a carried f64 vs i32 would change the layout).
    assert.deepEqual(fieldShapes(h64), fieldShapes(h32), "the handle layout must not vary with its dtype row");
    assert.deepEqual(
      h64.fields.map((f) => f.name),
      ["storage", "offset", "rank", "shapeInline", "stridesInline"],
      "the handle carries the record's five fields and no dtype value",
    );
    assert.equal(h64.size, h32.size, "one handle size for every row");
    assert.ok(
      !h64.fields.some((f) => f.type.kind === "prim" && f.type.name === "f64"),
      "no handle field is the f64 row's value type",
    );
    const b64 = row("storage.NdBuffer[f64]");
    const b32 = row("storage.NdBuffer[i32]");
    assert.deepEqual(
      b64.fields.map((f) => f.name),
      ["cells", "serial"],
      "the owning buffer carries the cell array and the serial, nothing else",
    );
    assert.deepEqual(fieldShapes(b64).filter((f) => f.name === "serial"), fieldShapes(b32).filter((f) => f.name === "serial"));
  });

  it("the borrowing doors' scope law refuses the second root and the temporary buffer", async () => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    const compile = (lines) =>
      compileProject(lines.join("\n"), {
        path: "handle-scope-driver.rho",
        resolve: resolveImport,
        scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
        dependencyUnits: ["main"],
          });
    // A second door call on one buffer binding in one straight-line scope.
    const second = compile([
      'import "ndarray/array";',
      'import "ndarray/storage";',
      "",
      "fn main() -> i32 {",
      "  let r = array.from[f64]([1.0, 2.0], [2]);",
      "  match r {",
      "    Err(_) => return 1,",
      "    Ok(m) => {",
      "      match m.storage {",
      "        storage.NdStorage.Shared(_) => return 2,",
      "        storage.NdStorage.Owning(buf) => {",
      "          let a = array.asSlice(buf, m);",
      "          let b = array.asSlice(buf, m);",
      '          println("${a.len()} ${b.len()}");',
      "          return 0;",
      "        }",
      "      }",
      "    }",
      "  }",
      "}",
    ]);
    assert.equal(second.result.ok, false, "the second root view in one scope refuses");
    assert.ok(
      second.result.diagnostics.some((d) => d.code === "E0207"),
      "the second root view names the one-root law (E0207)",
    );
    // A temporary buffer argument: the view would borrow a region that
    // dies with the call.
    const temp = compile([
      'import "ndarray/array";',
      'import "ndarray/storage";',
      "",
      "fn main() -> i32 {",
      "  let r = array.from[f64]([1.0, 2.0], [2]);",
      "  match r {",
      "    Err(_) => return 1,",
      "    Ok(m) => {",
      "      let empty: Array[f64] = Array.new();",
      "      let s = array.asSlice(storage.makeOwning[f64](empty), m);",
      '      println("${s.len()}");',
      "      return 0;",
      "    }",
      "  }",
      "}",
    ]);
    assert.equal(temp.result.ok, false, "a temporary buffer argument refuses");
    assert.ok(
      temp.result.diagnostics.some((d) => d.code === "E0221"),
      "the temporary buffer names the owning-snapshot law (E0221)",
    );
  });

  it("the pin door answers both cfg(fixed-memory) arms and copies nothing", async () => {
    const { compileProject: compilePin, instantiateRho: runPin } = await import("../packages/compiler/dist/src/index.js");
    const driver = (pinned) =>
      [
        'import "ndarray/array";',
        'import "ndarray/storage";',
        'import "std/memory";',
        "",
        "fn main() -> i32 {",
        "  let m = match array.from[f64]([1.0, 2.0, 3.0, 4.0], [2, 2]) {",
        "    Ok(v) => v,",
        "    Err(_) => return 1,",
        "  };",
        "  let before = memory.allocations();",
        "  let res = array.pin(m);",
        "  let after = memory.allocations();",
        "  match res {",
        pinned
          ? [
              "    Ok(cells) => {",
              "      if after - before != 2 { return 2; }",
              "      if cells.len() != 4 { return 3; }",
              "      if cells[2] != 3.0 { return 4; }",
              "      let mut pinned = cells;",
              "      pinned[0] = 9.0;",
              "      match array.get(m, [0, 0]) {",
              "        Ok(v) => { if v != 9.0 { return 5; } }",
              "        Err(_) => return 6,",
              "      }",
              "      return 0;",
              "    }",
              "    Err(_) => return 7,",
            ].join("\n")
          : [
              "    Ok(_) => return 8,",
              "    Err(e) => {",
              "      if storage.errCode(e) != 14 { return 9; }",
              "      return 0;",
              "    }",
            ].join("\n"),
        "  }",
        "}",
      ].join("\n");
    const runArm = async (enabled) => {
      const compiled = compilePin(driver(enabled), {
        path: "handle-pin-driver.rho",
        resolve: resolveImport,
        scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
        dependencyUnits: ["main"],
        ...(enabled ? { build: { fixedMemory: true, initialPages: 16 } } : {}),
      });
      assert.equal(
        compiled.result.ok,
        true,
        `the pin driver (fixed-memory ${enabled}) compiles: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`,
      );
      const instance = await runPin(compiled.result.wasm.slice(), () => {});
      assert.equal(instance.exports.main(), 0, `the pin driver (fixed-memory ${enabled}) passes`);
      assert.equal(
        instance.exports.__rho_live_objects(),
        0,
        `the pin driver (fixed-memory ${enabled}) leaks nothing`,
      );
      return compiled.result.ir;
    };
    const fixedIr = await runArm(true);
    await runArm(false);
    // The fixed-memory arm hands out the buffer's own cells: the door's
    // body makes no real allocation (its two enumerations are the language's
    // Result boxes) and the write through the returned array reads back
    // through the handle — the alias, not a copy.
    const pinBody = allocsIn(fixedIr, (name) => name === "array.pin__f64");
    assert.equal(pinBody.real, 0, "pin makes no real allocation — the cells are the buffer's own array");
  });
});

// The build-variant legs: the same suites ride every build the package
// documents — the SIMD-off build (the kernels' scalar arms under every
// row), the fixed-memory build (the pin door answers the buffer's own
// cells — the suite's owning-pin checks split on `#[cfg(fixed-memory)]`)
// and the threads build (whose linear memory cannot detach a view, so it
// rides the fixed-memory arm's law). Every check passes and every run
// leaks nothing under each variant, exactly as under the default build.
describe("ndarray test suites under the other builds", () => {
  const variants = [
    ["features: []", { features: [] }],
    ["the fixed-memory build", { fixedMemory: true, initialPages: 32 }],
    ["the threads build", { features: ["threads"] }],
  ];

  for (const [name, build] of variants) {
    for (const file of listTestFiles(TESTS_DIR)) {
      it(`${file}: every check passes under ${name}`, async () => {
        const { result, live } = await runSuite(file, build);
        assert.equal(result, 0, `${file}: test.exitCode must be 0 under ${name}`);
        assert.equal(live, 0, `${file}: leaked under ${name}`);
      });
    }
  }
});

describe("the borrowing doors inside generic bodies (the pending-drain cure)", () => {
  const compileDriver = async (source, path = "handle-generic-slice-driver.rho") => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    return compileProject(source, {
      path,
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
      dependencyUnits: ["main"],
    });
  };
  const runDriver = async (source, path) => {
    const compiled = await compileDriver(source, path);
    assert.equal(
      compiled.result.ok,
      true,
      `compile failed: ${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
    const { instantiateRho } = await import("../packages/compiler/dist/src/index.js");
    const instance = await instantiateRho(compiled.result.wasm.slice(), () => {});
    const ret = instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    return { ret, live };
  };

  it("a generic function calling array.asSlice compiles and runs", async () => {
    const { ret, live } = await runDriver(
      [
        'import "ndarray/array";',
        'import "ndarray/storage";',
        'import "kernels/protocol";',
        "",
        "fn first[T: protocol.Cell](buf: storage.NdBuffer[T], a: array.NdArray[T]) -> i32 {",
        "  let s = array.asSlice(buf, a);",
        "  return s.len();",
        "}",
        "fn main() -> i32 {",
        "  let r = array.from[f64]([1.0, 2.0], [2]);",
        "  match r {",
        "    Err(_) => return 1,",
        "    Ok(m) => {",
        "      match m.storage {",
        "        storage.NdStorage.Shared(_) => return 2,",
        "        storage.NdStorage.Owning(buf) => return first[f64](buf, m),",
        "      }",
        "    },",
        "  }",
        "}",
      ].join("\n"),
    );
    assert.equal(ret, 2);
    assert.equal(live, 0);
  });

  it("a generic function returning Slice[T.Store] through array.asSlice compiles and runs", async () => {
    const { ret, live } = await runDriver(
      [
        'import "ndarray/array";',
        'import "ndarray/storage";',
        'import "kernels/protocol";',
        "",
        "fn tail[T: protocol.Cell](buf: storage.NdBuffer[T], a: array.NdArray[T]) -> Slice[T.Store] {",
        "  return array.asSlice(buf, a);",
        "}",
        "fn main() -> i32 {",
        "  let r = array.from[f64]([1.0, 2.0], [2]);",
        "  match r {",
        "    Err(_) => return 1,",
        "    Ok(m) => {",
        "      match m.storage {",
        "        storage.NdStorage.Shared(_) => return 2,",
        "        storage.NdStorage.Owning(buf) => {",
        "          let s = tail[f64](buf, m);",
        "          return s.len() * 10 + (s[1] as i32);",
        "        },",
        "      }",
        "    },",
        "  }",
        "}",
      ].join("\n"),
    );
    assert.equal(ret, 22);
    assert.equal(live, 0);
  });

  it("a generic asSlice caller compiles whether the direct asSlice user checks before or after it", async () => {
    const program = (directAfterMain) =>
      [
        'import "ndarray/array";',
        'import "ndarray/storage";',
        'import "kernels/protocol";',
        "",
        ...(directAfterMain
          ? []
          : [
              "fn direct(buf: storage.NdBuffer[f64], a: array.NdArray[f64]) -> i32 {",
              "  let s = array.asSlice(buf, a);",
              "  return s.len();",
              "}",
              "",
            ]),
        "fn first[T: protocol.Cell](buf: storage.NdBuffer[T], a: array.NdArray[T]) -> i32 {",
        "  let s = array.asSlice(buf, a);",
        "  return s.len();",
        "}",
        "",
        "fn main() -> i32 {",
        "  let r1 = array.from[f64]([1.0, 2.0], [2]);",
        "  let a = match r1 {",
        "    Err(_) => return 1,",
        "    Ok(m) => m,",
        "  };",
        "  let r2 = array.from[f64]([3.0, 4.0, 5.0], [3]);",
        "  let b = match r2 {",
        "    Err(_) => return 1,",
        "    Ok(m) => m,",
        "  };",
        "  let n1 = match a.storage {",
        "    storage.NdStorage.Shared(_) => 0,",
        "    storage.NdStorage.Owning(buf) => direct(buf, a),",
        "  };",
        "  let n2 = match b.storage {",
        "    storage.NdStorage.Shared(_) => 0,",
        "    storage.NdStorage.Owning(buf) => first[f64](buf, b),",
        "  };",
        "  return n1 * 10 + n2;",
        "}",
        ...(directAfterMain
          ? [
              "",
              "fn direct(buf: storage.NdBuffer[f64], a: array.NdArray[f64]) -> i32 {",
              "  let s = array.asSlice(buf, a);",
              "  return s.len();",
              "}",
            ]
          : []),
      ].join("\n");
    for (const directAfterMain of [false, true]) {
      const { ret, live } = await runDriver(
        program(directAfterMain),
        directAfterMain ? "handle-generic-slice-after.rho" : "handle-generic-slice-before.rho",
      );
      assert.equal(ret, 23, `direct asSlice checked ${directAfterMain ? "after" : "before"} the generic caller`);
      assert.equal(live, 0);
    }
  });

  it("two asSlice calls over one binding in a generic body still refuse E0207", async () => {
    const compiled = await compileDriver(
      [
        'import "ndarray/array";',
        'import "ndarray/storage";',
        'import "kernels/protocol";',
        "",
        "fn two[T: protocol.Cell](buf: storage.NdBuffer[T], a: array.NdArray[T]) -> i32 {",
        "  let s = array.asSlice(buf, a);",
        "  let t = array.asSlice(buf, a);",
        "  return s.len() + t.len();",
        "}",
        "fn main() -> i32 {",
        "  let r = array.from[f64]([1.0, 2.0], [2]);",
        "  match r {",
        "    Err(_) => return 1,",
        "    Ok(m) => match m.storage {",
        "      storage.NdStorage.Shared(_) => return 2,",
        "      storage.NdStorage.Owning(buf) => return two[f64](buf, m),",
        "    },",
        "  }",
        "}",
      ].join("\n"),
      "handle-generic-slice-two.rho",
    );
    assert.equal(compiled.result.ok, false, "two root views over one buffer refuse");
    assert.ok(
      compiled.result.diagnostics.some(
        (d) => d.code === "E0207" && d.message.includes("one binding yields one root view"),
      ),
      JSON.stringify(compiled.result.diagnostics.map((d) => [d.code, d.message])),
    );
  });

  it("a temporary buffer in a generic asSlice caller still refuses E0221", async () => {
    const compiled = await compileDriver(
      [
        'import "ndarray/array";',
        'import "ndarray/storage";',
        'import "kernels/protocol";',
        "",
        "fn temp[T: protocol.Cell](a: array.NdArray[T]) -> i32 {",
        "  let empty: Array[T.Store] = Array.new();",
        "  let s = array.asSlice(storage.makeOwning[T](empty), a);",
        "  return s.len();",
        "}",
        "fn main() -> i32 {",
        "  let r = array.from[f64]([1.0, 2.0], [2]);",
        "  match r {",
        "    Err(_) => return 1,",
        "    Ok(m) => return temp[f64](m),",
        "  }",
        "}",
      ].join("\n"),
      "handle-generic-slice-temp.rho",
    );
    assert.equal(compiled.result.ok, false, "a temporary buffer argument refuses");
    assert.ok(
      compiled.result.diagnostics.some((d) => d.code === "E0221"),
      JSON.stringify(compiled.result.diagnostics.map((d) => [d.code, d.message])),
    );
  });
});
