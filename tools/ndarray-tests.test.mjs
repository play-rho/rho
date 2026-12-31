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
 * programs whose `std/test` checks hold the generic NdArray[T] surface to
 * its laws — the construction and shape laws, the row-major get/set round
 * trips, the O(1) views and the alias law, the broadcast join, the
 * elementwise and Into families, the reductions and the accumulator law
 * per row, and every NdError refusal matched by variant and payload with
 * the nothing-written proofs. Three further laws ride this leg: every
 * check passes (a suite's `main` answers `test.exitCode`, 0 only when
 * every check passed), the run leaks nothing, and the source is in
 * canonical format.
 *
 * The no-copy laws are pinned here one level sharper than the suites can
 * spell them, exactly as the kernels leg pins its cores: this leg
 * compiles a driver through the real pipeline and walks the IR at every
 * row of the dtype table, per group — the float rows (f64/f32), the
 * signed integer rows (i32/i16/i8, the wide i64 beside), the unsigned
 * rows (byte/u16 with u32/u64), the stored float rows (f16/bf16 and the
 * f8 markers), and the mask row (bool, its doors only — the numeric
 * family refuses it by the missing compute-type bound, pinned by its own
 * compile-refusal driver). Every row group's monomorphizations are
 * pinned where they stand: the bracket's fixed-arity doors (the
 * `Index` impl's `get`/`set` overloads and their flat helpers) carry zero
 * real allocations (no `rho_alloc`, no allocStruct — the cell read is a
 * direct indexed load over the handle's own strides, so no array copy
 * can hide on the accessor path; the f8 marker rows' read builds the
 * returned cell struct itself — the answer's own value, the one real
 * allocation their reference-typed cells cost), `array.rank`/
 * `array.cellTotal` contain no allocation of any kind, and
 * `numeric.addInto` carries zero real allocations (the writes land in
 * the caller's buffer through the kernels' own bodies; the enumerations
 * are the answer boxes the return paths spell). The f64 row keeps the wider family beside the per-row
 * walk: subInto/mulInto/divInto, the fused mulAddInto and the scalar
 * Into form ride the same zero-real-allocation walker. A group whose
 * every monomorphized body the inliner folded away is a red, never a
 * silent pass — the presence check holds at least one spelling per group
 * and per door.
 *
 * The rest of the handle's laws ride their own pins: the views allocate
 * exactly the handle (`like` carries the one struct allocation, the view
 * bodies none), the handle's layout carries no value of its dtype
 * parameter (the same five fields at the same offsets across two rows),
 * the borrowing doors' scope law refuses the second root and the
 * temporary buffer at compile time (E0208/E0222, straight-line and
 * generic bodies alike), and the pin door answers both cfg(fixed-memory)
 * arms and copies nothing. The build-variant legs run the same suites
 * under the SIMD-off, fixed-memory and threads builds; the pending-drain
 * legs compile the borrowing doors inside generic bodies. The
 * copy-taking operations (`from`, `zeros`, `filled`, `fromElements`,
 * `flatten`, `toArray`, `clone`, `copy`, `shape`, and the allocating
 * conveniences: `add` and its scalar forms and masks, `map`, `astype`,
 * `take`, `maskedPick`) are the documented passes — deliberately not
 * pinned here; the suites hold their independence and their costs to the
 * docs' words.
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

  it("the generic surface's accessors and Into family allocate nothing a copy could hide in (the IR pin, per dtype row group)", async () => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    // The driver exercises the generic surface's doors once each at every
    // row of the dtype table — the float rows, the signed narrow and wide
    // integer rows, the unsigned rows, the stored float rows, and the mask
    // row — so the compiled bodies are the ones the law names, each at its
    // own monomorphization spelling.
    const driver = [
      'import "ndarray/array";',
      'import "ndarray/numeric";',
      'import "kernels/markers";',
      'import "kernels/protocol";',
      "",
      "fn setAll[T: protocol.Cell](mut a: array.NdArray[T], v: T) -> i32 {",
      "  a[1] = v;",
      "  return 0;",
      "}",
      "",
      "fn main() -> i32 {",
      "  let h1 = f16.fromF32(1.0);",
      "  let h2 = f16.fromF32(2.0);",
      "  let b1 = bf16.fromF32(1.0);",
      "  let b2 = bf16.fromF32(2.0);",
      "  let a = match array.fromElements[f64]([1.0, 2.0], [2]) { Ok(x) => x, Err(_) => return 1 };",
      "  let b = match array.fromElements[f32]([1.0, 2.0], [2]) { Ok(x) => x, Err(_) => return 2 };",
      "  let mut hCells = Array.new(2, h1);",
      "  hCells[1] = h2;",
      "  let h = match array.fromElements[f16](hCells, [2]) { Ok(x) => x, Err(_) => return 3 };",
      "  let mut bfCells = Array.new(2, b1);",
      "  bfCells[1] = b2;",
      "  let bf = match array.fromElements[bf16](bfCells, [2]) { Ok(x) => x, Err(_) => return 4 };",
      "  let f4 = match array.fromElements[markers.F8e4m3](Array.new(2, fn(i) => markers.F8e4m3 { bits: 0 }), [2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 5,",
      "  };",
      "  let f5 = match array.fromElements[markers.F8e5m2](Array.new(2, fn(i) => markers.F8e5m2 { bits: 0 }), [2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 6,",
      "  };",
      "  let w = match array.fromElements[i64]([1, 2], [2]) { Ok(x) => x, Err(_) => return 7 };",
      "  let i = match array.fromElements[i32]([1, 2], [2]) { Ok(x) => x, Err(_) => return 8 };",
      "  let s16 = match array.fromElements[i16]([1, 2], [2]) { Ok(x) => x, Err(_) => return 9 };",
      "  let s8 = match array.fromElements[i8]([1, 2], [2]) { Ok(x) => x, Err(_) => return 10 };",
      "  let uw = match array.fromElements[u64]([1, 2], [2]) { Ok(x) => x, Err(_) => return 11 };",
      "  let u = match array.fromElements[u32]([1, 2], [2]) { Ok(x) => x, Err(_) => return 12 };",
      "  let u16 = match array.fromElements[u16]([1, 2], [2]) { Ok(x) => x, Err(_) => return 13 };",
      "  let by = match array.fromElements[byte]([1, 2], [2]) { Ok(x) => x, Err(_) => return 14 };",
      "  let m = match array.maskFromBytes(Array.new(2, 1), [2]) { Ok(x) => x, Err(_) => return 15 };",
      "  let g1 = a[0];",
      "  let g3 = h[0];",
      "  let g5 = f4[0];",
      "  let g7 = w[0];",
      "  let g8 = i[0];",
      "  let g9 = s16[0];",
      "  let g10 = s8[0];",
      "  let g11 = uw[0];",
      "  let g12 = u[0];",
      "  let g13 = u16[0];",
      "  let g14 = by[0];",
      "  let g15 = m[0];",
      "  let v64: i64 = 9;",
      "  let vu64: u64 = 9;",
      "  if setAll[f64](a, 9.0) != 0 { return 31; }",
      "  if setAll[f32](b, 9.0) != 0 { return 32; }",
      "  if setAll[f16](h, h1) != 0 { return 33; }",
      "  if setAll[bf16](bf, b1) != 0 { return 34; }",
      "  if setAll[markers.F8e4m3](f4, markers.F8e4m3 { bits: 1 }) != 0 { return 35; }",
      "  if setAll[markers.F8e5m2](f5, markers.F8e5m2 { bits: 1 }) != 0 { return 36; }",
      "  if setAll[i64](w, v64) != 0 { return 37; }",
      "  if setAll[i32](i, 9) != 0 { return 38; }",
      "  if setAll[i16](s16, 9) != 0 { return 39; }",
      "  if setAll[i8](s8, 9) != 0 { return 40; }",
      "  if setAll[u64](uw, vu64) != 0 { return 41; }",
      "  if setAll[u32](u, 9) != 0 { return 42; }",
      "  if setAll[u16](u16, 9) != 0 { return 43; }",
      "  if setAll[byte](by, 9) != 0 { return 44; }",
      "  if setAll[bool](m, true) != 0 { return 45; }",
      "  let mut out = match array.zeros[f64]([2]) { Ok(x) => x, Err(_) => return 46 };",
      "  match numeric.addInto(out, a, a) { Ok(_) => {}, Err(_) => return 47 };",
      "  let mut outf = match array.zeros[f32]([2]) { Ok(x) => x, Err(_) => return 48 };",
      "  match numeric.addInto(outf, b, b) { Ok(_) => {}, Err(_) => return 49 };",
      "  let mut outh = match array.zeros[f16]([2]) { Ok(x) => x, Err(_) => return 50 };",
      "  match numeric.addInto(outh, h, h) { Ok(_) => {}, Err(_) => return 51 };",
      "  let mut outbf = match array.zeros[bf16]([2]) { Ok(x) => x, Err(_) => return 52 };",
      "  match numeric.addInto(outbf, bf, bf) { Ok(_) => {}, Err(_) => return 53 };",
      "  let mut outf4 = match array.zeros[markers.F8e4m3]([2]) { Ok(x) => x, Err(_) => return 54 };",
      "  match numeric.addInto(outf4, f4, f4) { Ok(_) => {}, Err(_) => return 55 };",
      "  let mut outf5 = match array.zeros[markers.F8e5m2]([2]) { Ok(x) => x, Err(_) => return 56 };",
      "  match numeric.addInto(outf5, f5, f5) { Ok(_) => {}, Err(_) => return 57 };",
      "  let mut outw = match array.zeros[i64]([2]) { Ok(x) => x, Err(_) => return 58 };",
      "  match numeric.addInto(outw, w, w) { Ok(_) => {}, Err(_) => return 59 };",
      "  let mut outi = match array.zeros[i32]([2]) { Ok(x) => x, Err(_) => return 60 };",
      "  match numeric.addInto(outi, i, i) { Ok(_) => {}, Err(_) => return 61 };",
      "  let mut outs16 = match array.zeros[i16]([2]) { Ok(x) => x, Err(_) => return 62 };",
      "  match numeric.addInto(outs16, s16, s16) { Ok(_) => {}, Err(_) => return 63 };",
      "  let mut outs8 = match array.zeros[i8]([2]) { Ok(x) => x, Err(_) => return 64 };",
      "  match numeric.addInto(outs8, s8, s8) { Ok(_) => {}, Err(_) => return 65 };",
      "  let mut outuw = match array.zeros[u64]([2]) { Ok(x) => x, Err(_) => return 66 };",
      "  match numeric.addInto(outuw, uw, uw) { Ok(_) => {}, Err(_) => return 67 };",
      "  let mut outu = match array.zeros[u32]([2]) { Ok(x) => x, Err(_) => return 68 };",
      "  match numeric.addInto(outu, u, u) { Ok(_) => {}, Err(_) => return 69 };",
      "  let mut outu16 = match array.zeros[u16]([2]) { Ok(x) => x, Err(_) => return 70 };",
      "  match numeric.addInto(outu16, u16, u16) { Ok(_) => {}, Err(_) => return 71 };",
      "  let mut outby = match array.zeros[byte]([2]) { Ok(x) => x, Err(_) => return 72 };",
      "  match numeric.addInto(outby, by, by) { Ok(_) => {}, Err(_) => return 73 };",
      "  match numeric.mulAddInto(out, a, a, out) { Ok(_) => {}, Err(_) => return 74 };",
      "  match numeric.addScalarInto(out, a, 1.0) { Ok(_) => {}, Err(_) => return 75 };",
      "  match numeric.subInto(out, a, a) { Ok(_) => {}, Err(_) => return 76 };",
      "  match numeric.mulInto(out, a, a) { Ok(_) => {}, Err(_) => return 77 };",
      "  match numeric.divInto(out, a, a) { Ok(_) => {}, Err(_) => return 78 };",
      "  let r = array.rank(a);",
      "  let n = array.len(a);",
      "  let r16 = array.rank(s16);",
      "  let n16 = array.cellTotal(s16);",
      "  let rb = array.rank(m);",
      "  let nb = array.cellTotal(m);",
      '  println("${g1} ${g7} ${g8} ${g9} ${g10} ${g11} ${g12} ${g13} ${g14} ${g15} ${r} ${n} ${r16} ${n16} ${rb} ${nb}");',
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

    // The dtype rows the pins walk, per group: the float rows, the signed
    // integer rows (wide included), the unsigned rows, and the stored
    // float rows. The mask row rides the same doors below, and its
    // numeric refusal is pinned by its own compile-refusal driver after
    // this block.
    const groups = [
      ["f64/f32", ["f64", "f32"]],
      ["i32/i16/i8/i64", ["i32", "i16", "i8", "i64"]],
      ["byte/u16/u32/u64", ["byte", "u16", "u32", "u64"]],
      ["f16/bf16/f8", ["f16", "bf16", "markers.F8e4m3", "markers.F8e5m2"]],
    ];

    // The Into family: zero real allocations at every row — the writes
    // land in the caller's buffer through the kernels' own bodies, and a
    // hidden copy (a cells clone, a shape clone) would be a real one. The
    // enumerations are the language's answer boxes (the gates' Ok and the
    // folded kernels' Result), bounded at the measured shapes. A body the
    // inliner folded whole into its caller leaves no spelling to walk;
    // the spelling set per group must still answer for at least one
    // member, so a group whose every body vanished is a red, never a
    // silent pass.
    for (const [groupName, rows] of groups) {
      let groupBodies = 0;
      for (const row of rows) {
        const name = `numeric.addInto__${row}`;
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
        if (ir.funcs.some((f) => f.name === name)) groupBodies += 1;
      }
      assert.ok(
        groupBodies >= 1,
        `the ${groupName} group's addInto bodies all vanished — the monomorphizations are gone`,
      );
    }

    // The accessor doors: the bracket's fixed-arity reads and writes and
    // their flat helpers are direct indexed accesses over the handle's
    // tables at every row — no real allocation a copy could ride, the
    // enumerations the Result boxes alone (the trapping doors carry no
    // Result; the typed pair is not walked here — its Option envelope is
    // the language's own). The same group presence law: at least one
    // read and one write body per group must remain to walk.
    const doorRe = /(__get|__set|getAt[0-9]|setAt[0-9]|flatRead|flatWrite|flatDecompose)/;
    // The range-list door (`v[0..4, 0..3]` — the Index impl's Array[Range]
    // overload the Slice-position law resolves the bracket list through) is
    // a view-building door like `slice`: it answers a new handle over the
    // cells, so the accessor law's no-copy bound is not its own. The walk
    // pins the fixed-arity doors; the walk's presence law keeps a read and
    // a write body per group beside it.
    const isRangeListDoor = (name) => name.includes("__get$Array[Range]");
    for (const [groupName, rows] of groups) {
      let getBodies = 0;
      let setBodies = 0;
      for (const row of rows) {
        const doorBodies = ir.funcs.filter(
          (f) =>
            doorRe.test(f.name) &&
            !isRangeListDoor(f.name) &&
            (f.name.includes(`NdArray[${row}]__`) || f.name.endsWith(`__${row}`)),
        );
        for (const body of doorBodies) {
          const { real, enums } = allocsIn(ir, (x) => x === body.name);
          // The f8 marker rows carry reference-typed cells: the read
          // builds the returned cell struct itself — the answer's own
          // value, never a cells copy. Every other row's read and every
          // row's write allocate nothing real at all.
          const realBound = row.startsWith("markers.F8") ? 1 : 0;
          assert.ok(
            real <= realBound,
            `${body.name} makes ${real} real allocations — beyond the accessor law's ${realBound}`,
          );
          assert.ok(enums <= 8, `${body.name} allocates ${enums} enum boxes — the envelopes only`);
          if (/get|Read/.test(body.name)) getBodies += 1;
          else if (/set|Write/.test(body.name)) setBodies += 1;
        }
      }
      assert.ok(
        getBodies >= 1 && setBodies >= 1,
        `the ${groupName} group's accessor bodies all vanished — the monomorphizations are gone`,
      );
    }

    // The answer-free reads allocate nothing of any kind — rank and
    // cellTotal walk the inline tables only. One representative per group
    // (the reads are shape-only; their bodies carry no row-specific law
    // beyond the group's instantiation existing at all).
    for (const [groupName, rows] of groups) {
      const row = rows[0];
      for (const read of ["rank", "cellTotal"]) {
        const name = `array.${read}__${row}`;
        const present = ir.funcs.some((f) => f.name === name);
        if (!present) continue;
        const { real, enums } = allocsIn(ir, (x) => x === name);
        assert.equal(
          real + enums,
          0,
          `${name} allocates (${real} real, ${enums} enum) — the answer-free law broke`,
        );
      }
      const anyRead = ir.funcs.some((f) => f.name.startsWith(`array.rank__${row}`));
      const anyTotal = ir.funcs.some((f) => f.name.startsWith(`array.cellTotal__${row}`));
      assert.ok(
        anyRead || anyTotal,
        `the ${groupName} group's answer-free read bodies all vanished — the monomorphizations are gone`,
      );
    }

    // The mask row: the same accessor doors over its byte cells (its own
    // monomorphizations — bool is a Cell row and no Dtype row), the
    // answer-free reads included.
    const maskDoorRe = /(__get|__set|getAt[0-9]|setAt[0-9]|flatRead|flatWrite|flatDecompose)/;
    const maskDoors = ir.funcs.filter(
      (f) =>
        maskDoorRe.test(f.name) &&
        (f.name.includes("NdArray[bool]__") || f.name.endsWith("__bool")),
    );
    assert.ok(maskDoors.length >= 1, "the mask row's door bodies all vanished");
    for (const body of maskDoors) {
      const { real, enums } = allocsIn(ir, (x) => x === body.name);
      assert.equal(real, 0, `${body.name} makes ${real} real allocations — the accessor law broke`);
      assert.ok(enums <= 8, `${body.name} allocates ${enums} enum boxes — the envelopes only`);
    }

    // The f64 row keeps its wider family pins beside the per-row walk:
    // the fused mul-add and the scalar Into form carry the same
    // zero-real-allocation law, and the remaining elementwise Into forms
    // (sub, mul, div) ride the same walker.
    for (const name of [
      "numeric.subInto__f64",
      "numeric.mulInto__f64",
      "numeric.divInto__f64",
      "numeric.mulAddInto__f64",
      "numeric.addScalarInto__f64",
    ]) {
      const { real, enums } = allocsIn(ir, (x) => x === name);
      // The scalar Into form carries its plan's own face since the
      // nullable-pointer niche repr: the niche shrank scalarPlan's body
      // under the inliner's threshold at this call site, so the plan struct
      // ({aCells, n} — the one per-call metadata allocation scalarPlan has
      // always made) now builds inside the wrapper's body, and the inlined
      // plan walk carries its answer boxes with it (the merged tree reads
      // real 1 / enums 17 where the boxed era read 0 / 6 from the callee
      // side; the four array-walking siblings sit outside the threshold and
      // still read 0). The cell-data law holds unchanged: a SECOND real
      // allocation is a hidden copy and fails exactly here.
      const realBar = name === "numeric.addScalarInto__f64" ? 1 : 0;
      const enumBar = name === "numeric.addScalarInto__f64" ? 20 : 6;
      assert.ok(
        real <= realBar,
        `${name} makes ${real} real allocations — a temporary hid on the no-temporary path`,
      );
      assert.ok(
        enums <= enumBar,
        `${name} allocates ${enums} enum boxes — beyond its answer boxes`,
      );
    }

    // The kernels' generic cores beneath the family: every `*CoreT`
    // monomorphization the driver's rows instantiated walks the same
    // zero-real-allocation law one layer down — the Into wrappers'
    // no-temporary promise is only as good as the core it calls. A
    // hidden copy in a core body would serve every row at once, so the
    // pin holds at every spelling present; at least one must remain to
    // walk, and a vanished set is a red, never a silent pass.
    const coreBodies = ir.funcs.filter((f) => /CoreT__[A-Za-z0-9.]+$/.test(f.name));
    assert.ok(
      coreBodies.length >= 4,
      `the generic cores' monomorphizations are gone — only ${coreBodies.length} spellings remain to walk`,
    );
    for (const body of coreBodies) {
      const { real, enums } = allocsIn(ir, (x) => x === body.name);
      assert.equal(
        real,
        0,
        `${body.name} makes ${real} real allocations — a temporary hid in the kernels' generic core`,
      );
      assert.equal(
        enums,
        0,
        `${body.name} allocates ${enums} enum boxes — the core answers bare`,
      );
    }
  });

  it("the numeric operations refuse the mask row (the missing compute-type bound)", async () => {
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    const driver = [
      'import "ndarray/array";',
      'import "ndarray/numeric";',
      "",
      "fn main() -> i32 {",
      "  let m = match array.maskFromBytes(Array.new(2, 1), [2]) { Ok(x) => x, Err(_) => return 1 };",
      "  let mut out = match array.maskFromBytes(Array.new(2, 0), [2]) { Ok(x) => x, Err(_) => return 2 };",
      "  match numeric.addInto(out, m, m) {",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  return 0;",
      "}",
    ].join("\n");
    const compiled = compileProject(driver, {
      path: "mask-row-refusal-driver.rho",
      resolve: resolveImport,
      scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
      dependencyUnits: ["main"],
    });
    assert.equal(
      compiled.result.ok,
      false,
      "the mask row's numeric refusal compiles — the missing compute-type bound broke",
    );
  });

  it("the operator and the index form trap with the record's kinds and operands", async () => {
    // The operators are infallible only after validation: a shape the
    // broadcast cannot resolve is a program error — the language's
    // library trap kind 15, the offending axis and both lengths in the
    // record's operand words — and the bracket index past its axis is
    // kind 17, the index, the axis length, and the axis and rank packed
    // one word. The typed paths answer Result; these are the spellings
    // the surface names program errors, and the record is the contract.
    const {
      compileProject,
      instantiateRho,
      TRAP_RECORD_ADDR,
      TRAP_KIND_UNSUPPORTED_SHAPE,
      TRAP_KIND_DENSE_INDEX_OOB,
    } = await import("../packages/compiler/dist/src/index.js");
    const compile = (lines) =>
      compileProject(lines.join("\n"), {
        path: "trap-driver.rho",
        resolve: resolveImport,
        scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
        dependencyUnits: ["main"],
      });
    const raise = async (lines) => {
      const compiled = compile(lines);
      assert.equal(
        compiled.result.ok,
        true,
        `the trap driver compiles: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`,
      );
      const instance = await instantiateRho(compiled.result.wasm.slice(), () => {});
      try {
        instance.exports.main();
        assert.fail("the driver never returns — the trap is the point");
      } catch {
        // The trap is the point.
      }
      const view = new DataView(instance.exports.memory.buffer);
      return {
        kind: view.getUint32(TRAP_RECORD_ADDR, true),
        index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
        length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
        offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
      };
    };

    // The `+` operator on [2,3] against [3,2]: the broadcast's first
    // offending axis carries the operands' own lengths.
    const op = await raise([
      'import "ndarray/array";',
      'import "ndarray/numeric";',
      "",
      "fn main() -> i32 {",
      "  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let b = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [3, 2]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 2,",
      "  };",
      "  let c = a + b;",
      '  println("${c}");',
      "  return 0;",
      "}",
    ]);
    assert.equal(op.kind, TRAP_KIND_UNSUPPORTED_SHAPE, "the operator's trap is the shape kind");
    assert.equal(op.index, 0, "the first offending axis");
    assert.equal(op.length, 2, "the left operand's axis length");
    assert.equal(op.offset, 3, "the right operand's axis length");

    // The bracket write past the last axis: kind 17, the index, the
    // axis's length, the axis and the rank packed one word.
    const idx = await raise([
      'import "ndarray/array";',
      "",
      "fn main() -> i32 {",
      "  let mut a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  a[1, 5] = 9.0;",
      "  return 0;",
      "}",
    ]);
    assert.equal(idx.kind, TRAP_KIND_DENSE_INDEX_OOB, "the bracket's trap is the dense-index kind");
    assert.equal(idx.index, 5, "the offending index");
    assert.equal(idx.length, 3, "the axis's length");
    assert.equal(idx.offset, 1 | (2 << 16), "the axis in the low half, the rank in the high half");
  });

  it("the borrowing slice doors and the flat index trap with the record's kinds and operands", async () => {
    // The slice doors (asSlice, rowSlice, windowSlice) raise the invariant
    // kind with the refused law's error ordinal in the first operand word
    // and the handle's rank in the second — a non-contiguous window names
    // NotContiguous, an out-of-range window or row names its bounds, a
    // row door over a rank-0 handle names BadAxis. The flat index form is
    // the dense-index kind over the whole run: the flat position as
    // written, the run's length, and axis 0 with the rank packed high.
    // The handle suite carries the doors' happy shapes; these are the
    // records their trap-voiced refusals answer.
    const {
      compileProject,
      instantiateRho,
      TRAP_RECORD_ADDR,
      TRAP_KIND_INVARIANT,
      TRAP_KIND_DENSE_INDEX_OOB,
    } = await import("../packages/compiler/dist/src/index.js");
    const compile = (lines) =>
      compileProject(lines.join("\n"), {
        path: "trap-driver.rho",
        resolve: resolveImport,
        scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
        dependencyUnits: ["main"],
      });
    const raise = async (lines) => {
      const compiled = compile(lines);
      assert.equal(
        compiled.result.ok,
        true,
        `the trap driver compiles: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`,
      );
      const instance = await instantiateRho(compiled.result.wasm.slice(), () => {});
      try {
        instance.exports.main();
        assert.fail("the driver never returns — the trap is the point");
      } catch {
        // The trap is the point.
      }
      const view = new DataView(instance.exports.memory.buffer);
      return {
        kind: view.getUint32(TRAP_RECORD_ADDR, true),
        index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
        length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
        offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
      };
    };
    const twoByThree = [
      'import "ndarray/array";',
      'import "ndarray/storage";',
      "",
      "fn main() -> i32 {",
      "  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let t = array.transpose(a);",
      "  match t.storage {",
      "    storage.NdStorage.Owning(buf) => {",
      "      DoorCall",
      "    },",
      "    storage.NdStorage.Shared(_) => return 2,",
      "  }",
      "  return 0;",
      "}",
    ];

    // asSlice over the transposed window: the view's strides are swapped,
    // so the door refuses naming NotContiguous (7) with the rank (2).
    const notContiguous = await raise(
      twoByThree.map((l) => (l === "      DoorCall" ? "      let s = array.asSlice(buf, t);" : l)),
    );
    assert.equal(notContiguous.kind, TRAP_KIND_INVARIANT, "the door's refusal is the invariant kind");
    assert.equal(notContiguous.index, 7, "the ordinal names NotContiguous");
    assert.equal(notContiguous.length, 2, "the handle's rank rides the second word");
    assert.equal(notContiguous.offset, 0, "the pair kind's third word stays 0");

    // windowSlice past the run's end over the contiguous handle: the
    // window law names its bounds (start 4 against 6 cells) with the rank
    // beside — the transposed shape never reaches this law, its door
    // refuses contiguity first.
    const contiguous = [
      'import "ndarray/array";',
      'import "ndarray/storage";',
      "",
      "fn main() -> i32 {",
      "  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  match a.storage {",
      "    storage.NdStorage.Owning(buf) => {",
      "      DoorCall",
      "    },",
      "    storage.NdStorage.Shared(_) => return 2,",
      "  }",
      "  return 0;",
      "}",
    ];
    const badWindow = await raise(
      contiguous.map((l) => (l === "      DoorCall" ? "      let s = array.windowSlice(buf, a, 4, 3);" : l)),
    );
    assert.equal(badWindow.kind, TRAP_KIND_INVARIANT, "the window door's refusal is the invariant kind");
    assert.equal(badWindow.index, 4, "the ordinal names OutOfBounds");
    assert.equal(badWindow.length, 2, "the handle's rank rides the second word");
    assert.equal(badWindow.offset, 0, "the pair kind's third word stays 0");

    // rowSlice over the rank-0 scalar: no rows exist to name, the door
    // refuses naming BadAxis (12) with the rank (0) beside.
    const badAxis = await raise([
      'import "ndarray/array";',
      'import "ndarray/storage";',
      "",
      "fn main() -> i32 {",
      "  let sc = array.scalar[f64](7.5);",
      "  match sc.storage {",
      "    storage.NdStorage.Owning(buf) => {",
      "      let s = array.rowSlice(buf, sc, 0);",
      "      let _ = s;",
      "    },",
      "    storage.NdStorage.Shared(_) => return 2,",
      "  }",
      "  return 0;",
      "}",
    ]);
    assert.equal(badAxis.kind, TRAP_KIND_INVARIANT, "the rank-0 row door's refusal is the invariant kind");
    assert.equal(badAxis.index, 12, "the ordinal names BadAxis");
    assert.equal(badAxis.length, 0, "the rank-0 handle's rank is zero");
    assert.equal(badAxis.offset, 0, "the pair kind's third word stays 0");

    // rowSlice with a row past the last axis and one from the far end past
    // the head: both refuse at the bounds law, and the invariant record
    // carries the error ordinal (the payloads drop), so both name
    // OutOfBounds (4) with the rank beside — the negative spelling never
    // wraps into a valid row.
    const badRow = await raise(
      contiguous.map((l) =>
        l === "      DoorCall" ? "      let s = array.rowSlice(buf, a, 2);" : l,
      ),
    );
    assert.equal(badRow.kind, TRAP_KIND_INVARIANT, "the out-of-range row's refusal is the invariant kind");
    assert.equal(badRow.index, 4, "the ordinal names OutOfBounds");
    assert.equal(badRow.length, 2, "the handle's rank rides the second word");
    const negativeRow = await raise(
      contiguous.map((l) => (l === "      DoorCall" ? "      let s = array.rowSlice(buf, a, -4);" : l)),
    );
    assert.equal(negativeRow.kind, TRAP_KIND_INVARIANT, "the far-past-head row's refusal is the invariant kind");
    assert.equal(negativeRow.index, 4, "the far-past-head row names the same bounds ordinal");
    assert.equal(negativeRow.length, 2, "the handle's rank rides the second word");

    // The flat index form over the rank-2 handle: the dense-index kind
    // names the flat position as written, the run's whole length, and
    // axis 0 with the rank packed high.
    const flatOob = await raise([
      'import "ndarray/array";',
      "",
      "fn main() -> i32 {",
      "  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(x) => x,",
      "    Err(_) => return 1,",
      "  };",
      "  let v = a[7];",
      "  let _ = v;",
      "  return 0;",
      "}",
    ]);
    assert.equal(flatOob.kind, TRAP_KIND_DENSE_INDEX_OOB, "the flat read's trap is the dense-index kind");
    assert.equal(flatOob.index, 7, "the flat position as written");
    assert.equal(flatOob.length, 6, "the run's whole length");
    assert.equal(flatOob.offset, 0 | (2 << 16), "axis 0 with the rank in the high half");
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
      "  let x = a[0, 1];",
      "  let y = b[0, 1];",
      "  let _ = x;",,
      "  let _ = y;",,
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
      second.result.diagnostics.some((d) => d.code === "E0208"),
      "the second root view names the one-root law (E0208)",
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
      temp.result.diagnostics.some((d) => d.code === "E0222"),
      "the temporary buffer names the owning-snapshot law (E0222)",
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
              "      if after - before > 2 { return 2; }",
              "      if cells.len() != 4 { return 3; }",
              "      if cells[2] != 3.0 { return 4; }",
              "      let mut pinned = cells;",
              "      pinned[0] = 9.0;",
              "      if m[0, 0] != 9.0 { return 5; }",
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
    // The fixed-memory envelope: 320 pages (20 MiB) — the linalg engines
    // driver's row families set the floor: the wide complex row's 256 QR
    // (two 1 MiB complex flats through the walk's materialized copy),
    // its 128 LU solve and Cholesky and the f32 row's 128/256 legs (the
    // blocked floors are widths', not rows'). The build's allocation law
    // never reuses freed cells — the envelope covers a suite's total
    // allocation volume, not its live peak — and the extended engines
    // driver (the svd/eigh walks, the record doors, the norms and the
    // FFT families beside) measured 209 pages minimum under it (probed
    // 2027-01-01; 208 before the extension, 2026-12-29); named at the
    // envelope's 1.5x convention. The law pinned is "fixed"
    // (no growth), not a tightness contest, so the envelope names the
    // numeric suites' measured need.
    ["the fixed-memory build", { fixedMemory: true, initialPages: 320 }],
    // The threads build's shared memory requires a declared maximum (the
    // threads proposal's validation rule), and the default — layout.ts's
    // THREADS_DEFAULT_MAX_PAGES, 256 pages — is its own envelope: the
    // allocator grows to size classes, so a run whose next class target
    // passes the maximum refuses the grow and traps mid-allocation. The
    // extended engines driver's grow-class target measured 297 pages
    // (probed 2027-01-01: maxPages 288 traps at 189, 297 passes and the
    // memory lands at 297; the pre-extension file fit the 256 default),
    // so the variant names its own ceiling at the envelope's 1.5x
    // convention. The law pinned stays "fixed" (the cfg the threads tier
    // selects) — the named maximum is the host-side hand, not a
    // tightness contest.
    ["the threads build", { features: ["threads"], maxPages: 448 }],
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

// The engine twin: every suite runs under the external wasmtime
// reference engine beside Node's WebAssembly, and the exit statuses
// agree — the numeric surface is a deterministic-execution face the
// language's engine-parity law names. The leg skips with a named
// reason when no `wasmtime` is on PATH, exactly as the parity sweep
// does; a module the wasm type checker refuses is a red, never a skip.
describe("ndarray test suites under the wasmtime engine (the twin)", () => {
  const files = listTestFiles(TESTS_DIR);
  let wasmtimePath = null;
  it("finds the wasmtime engine", async () => {
    try {
      const { execFileSync } = await import("node:child_process");
      const out = execFileSync("which", ["wasmtime"], { encoding: "utf8" });
      wasmtimePath = out.trim().split("\n")[0];
    } catch {
      // not on PATH — the twin skips below, naming the reason
    }
    if (!wasmtimePath) {
      console.log(`-- skip: no wasmtime on PATH; the engine twin did not run`);
    }
    assert.ok(files.length >= 1, "no suites to twin");
  });

  for (const file of files) {
    it(`${file}: every check passes under wasmtime`, async () => {
      if (!wasmtimePath) return; // named skip above
      const { compileProject } = await import("../packages/compiler/dist/src/index.js");
      const { execFileSync } = await import("node:child_process");
      const { mkdtempSync, writeFileSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const source = readFileSync(join(TESTS_DIR, file), "utf8");
      const compiled = compileProject(source, {
        path: join(TESTS_DIR, file),
        resolve: resolveImport,
        scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
        dependencyUnits: ["test"],
      });
      assert.equal(
        compiled.result.ok,
        true,
        `compile failed for the twin: ${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      const dir = mkdtempSync(join(tmpdir(), "ndarray-twin-"));
      const wasmPath = join(dir, "suite.wasm");
      writeFileSync(wasmPath, compiled.result.wasm);
      let stdout;
      try {
        stdout = execFileSync(wasmtimePath, ["run", wasmPath], {
          encoding: "utf8",
          timeout: 120000,
        });
      } catch (e) {
        // wasmtime answers a nonzero exit through a thrown error carrying
        // the status; a nonzero status with the suite's failure report on
        // the streams is a failing suite, exactly as under Node.
        if (typeof e.status === "number" && e.status !== 0) {
          assert.fail(`${file}: test.exitCode must be 0 under wasmtime (got ${e.status})`);
        }
        throw e;
      }
      // A silent stdout is a passing suite (the suites print only their
      // failure report); any printed check failure is a red.
      assert.ok(
        !/want true, got false|: want /.test(stdout),
        `${file}: wasmtime printed a failure report:\n${stdout.slice(0, 400)}`,
      );
    });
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

  it("two asSlice calls over one binding in a generic body still refuse E0208", async () => {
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
        (d) => d.code === "E0208" && d.message.includes("one binding yields one root view"),
      ),
      JSON.stringify(compiled.result.diagnostics.map((d) => [d.code, d.message])),
    );
  });

  it("a temporary buffer in a generic asSlice caller still refuses E0222", async () => {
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
      compiled.result.diagnostics.some((d) => d.code === "E0222"),
      JSON.stringify(compiled.result.diagnostics.map((d) => [d.code, d.message])),
    );
  });
});
