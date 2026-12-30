import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho, readRhoAbi, TRAP_RECORD_ADDR } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";

const TESTS_DIR = fileURLToPath(new URL("../tests/kernels/", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));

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

/**
 * The trap record's kind word and message bytes, read off a trapped
 * instance's exported memory (the six-u32 record at TRAP_RECORD_ADDR:
 * kind, index, length, offset, msgPtr, msgLen). Read after the trap, the
 * same pair the host-side `trapState()` documents.
 */
function trapKind(instance) {
  return new DataView(instance.exports.memory.buffer).getUint32(TRAP_RECORD_ADDR, true);
}

function trapMessage(instance) {
  const view = new DataView(instance.exports.memory.buffer);
  const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
  const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
  return new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer, msgPtr, msgLen));
}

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
  let stdout = "";
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
    stdout += t;
  });
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live, stdout };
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
      'import "kernels/conv";',
      'import "kernels/ops";',
      'import "kernels/mask";',
      'import "kernels/convert";',
      'import "kernels/smallint";',
      'import "kernels/quant";',
      'import "kernels/matmul";',
      'import "kernels/convolve";',
      'import "kernels/mixed";',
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
      "  conv.conv2dValidIntoF32(fo, fa, 6, 6, fa, 3);",
      "  conv.conv2dSameIntoF32(fo, fa, 6, 6, fa, 3);",
      "  conv.convolveF64(a, b);",
      "  let ga: Array[f64] = Array.new(36, 1.25);",
      "  let gb: Array[f64] = Array.new(36, 0.5);",
      "  let gb16: Array[f64] = Array.new(16, 0.5);",
      "  let gb9: Array[f64] = Array.new(9, 0.5);",
      "  let gb4: Array[f64] = Array.new(4, 0.5);",
      "  let gaW = ga[0..36];",
      "  let gbW = gb[0..36];",
      "  let gb16W = gb16[0..16];",
      "  let gb9W = gb9[0..9];",
      "  let gb4W = gb4[0..4];",
      "  let mut go: Array[f64] = Array.new(36, 0.0);",
      "  let goW = go[0..36];",
      "  matmul.gemmInto[f64](goW, gaW, gbW, 6, 6, 6, 6, 6, 6, 0, 0);",
      "  matmul.gemmBatchInto[f64](goW, gaW, gbW, 1, 6, 6, 6, 6, 6, 6, 0, 0, 36, 36, 36);",
      "  convolve.conv2dValidInto[f64](goW, gaW, gb16W, 6, 6, 4, 4);",
      "  convolve.conv2dSameInto[f64](goW, gaW, gb9W, 6, 6, 3, 3);",
      "  convolve.conv2dStridedInto[f64](goW, gaW, gb4W, 6, 6, 2, 2, 2, 2, 0, 0);",
      "  let mut mo: Array[f64] = Array.new(36, 0.0);",
      "  let moW = mo[0..36];",
      "  ops.sqrtInto[f64](moW, gaW);",
      "  ops.expInto[f64](moW, gaW);",
      "  ops.lnInto[f64](moW, gaW);",
      "  ops.log2Into[f64](moW, gaW);",
      "  ops.log10Into[f64](moW, gaW);",
      "  ops.floorInto[f64](moW, gaW);",
      "  ops.ceilInto[f64](moW, gaW);",
      "  ops.roundInto[f64](moW, gaW);",
      "  ops.reluInto[f64](moW, gaW);",
      "  ops.sigmoidInto[f64](moW, gaW);",
      "  ops.tanhInto[f64](moW, gaW);",
      "  ops.powInto[f64](moW, gaW, gbW);",
      "  ops.powScalarInto[f64](moW, gaW, 2.0);",
      "  let mut ko: Array[byte] = Array.new(36, 0);",
      "  let koW = ko[0..36];",
      "  mask.eqInto[f64](koW, gaW, gbW);",
      "  mask.ltInto[f64](koW, gaW, gbW);",
      "  mask.leInto[f64](koW, gaW, gbW);",
      "  mask.gtInto[f64](koW, gaW, gbW);",
      "  mask.geInto[f64](koW, gaW, gbW);",
      "  mask.eqScalarInto[f64](koW, gaW, 1.0);",
      "  mask.ltScalarInto[f64](koW, gaW, 1.0);",
      "  mask.leScalarInto[f64](koW, gaW, 1.0);",
      "  mask.gtScalarInto[f64](koW, gaW, 1.0);",
      "  mask.geScalarInto[f64](koW, gaW, 1.0);",
      "  smallint.addWrapInto[byte](koW, koW, koW);",
      "  smallint.subWrapInto[i8](koW, koW, koW);",
      "  smallint.mulWrapInto[u16](koW, koW, koW);",
      "  smallint.satAddInto[i16](koW, koW, koW);",
      "  smallint.satSubInto[byte](koW, koW, koW);",
      "  smallint.satMulInto[u16](koW, koW, koW);",
      "  smallint.avgInto[i8](koW, koW, koW);",
      "  smallint.ltInto[byte](koW, koW, koW);",
      "  smallint.q15MulInto(koW, koW, koW);",
      "  let mut co: Array[f32] = Array.new(36, 0.0);",
      "  let coW = co[0..36];",
      "  quant.quantI8Into[f32](koW, coW, 0.01);",
      "  quant.quantU8Into[f32](koW, coW, 0.01, 128);",
      "  quant.quantF8e4m3Into[f32](koW, coW);",
      "  quant.quantF8e5m2Into[f32](koW, coW);",
      "  let hf: Array[f32] = Array.new(36, 1.0);",
      "  let hfW = hf[0..36];",
      "  let mut ho16: Array[f16] = Array.new(36, f16.fromF32(0.0));",
      "  let ho16W = ho16[0..36];",
      "  let mut hob: Array[bf16] = Array.new(36, bf16.fromF32(0.0));",
      "  let hobW = hob[0..36];",
      "  let mut ho8: Array[byte] = Array.new(36, 0);",
      "  let ho8W = ho8[0..36];",
      "  convert.f32ToF16Into(ho16W, hfW);",
      "  convert.f16ToF32Into(coW, ho16W);",
      "  convert.f32ToBf16Into(hobW, hfW);",
      "  convert.bf16ToF32Into(coW, hobW);",
      "  convert.f32ToF8e4m3Into(ho8W, hfW);",
      "  convert.f8e4m3ToF32Into(coW, ho8W);",
      "  convert.f32ToF8e5m2Into(ho8W, hfW);",
      "  convert.f8e5m2ToF32Into(coW, ho8W);",
      "  let nsrc: Array[byte] = Array.new(36, 7);",
      "  let nsrcW = nsrc[0..36];",
      "  let mut nib: Array[byte] = Array.new(18, 0);",
      "  let nibW = nib[0..18];",
      "  convert.packNibblesInto(nibW, nsrcW);",
      "  convert.unpackNibblesInto(koW, nibW, 36);",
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
    // The bare cores: every function the package names `*Core` (the
    // module-pair arms) or `*CoreT` (the dtype-generic walks the
    // protocol instantiates per row).
    const coreAllocs = allocsIn(ir, (name) => name.endsWith("Core") || name.endsWith("CoreT"));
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

// ---------------------------------------------------------------------------
// The acceleration contract's pins. The package's elementwise kernels carry
// explicit arms — the `#[cfg(simd)]` window walk and the `#[cfg(not(simd))]`
// scalar loop — so the pair law is pins, not prose:
//
// 1. The identical-results law: every suite (and a driver exercising every
//    accelerated kernel over the empty/singleton/tail/bulk sizes) runs under
//    the default build and under `features: []`, and the runs agree byte for
//    byte. A divergence is a bug, not a rounding story.
// 2. The tier law: a driver whose hot calls are the accelerated kernels
//    records the simd tier under the default build and none under
//    `features = []` (the recording follows the bytes: the scalar fallback
//    build stays on the baseline).
// 3. The perf-class manifest: every public operation of every module states
//    its class in its doc (`# Performance`, **Accelerated** or **Scalar**
//    with the reason), and the manifest table below — the test-side list the
//    measured record's classes answer to — names exactly the exported
//    operations with exactly the classes the docs state. Docs, manifest and
//    bytes must agree; any drift reds here.
// ---------------------------------------------------------------------------

/** The performance-class manifest: module -> operation -> class. `reason`
 * rides every Scalar entry (the doc states the same reason); Accelerated
 * entries carry the window family the arm walks. */
const PERF_CLASSES = {
  vector: {
    accelerated: [
      "fillInto", "fill", "copyInto", "copy",
      "scaleInto", "scale", "axpyInto", "axpy",
      "addInto", "add", "subInto", "sub", "mulInto", "mul", "divInto", "div",
      "addScalarInto", "addScalar", "subScalarInto", "subScalar",
      "mulScalarInto", "mulScalar", "divScalarInto", "divScalar",
      "min", "max", "countEq",
    ],
    scalar: {
      mapInto: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      map: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      zipMapInto: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      zipMap: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      sum: "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it",
      dot: "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it",
    },
  },
  vectorf32: {
    accelerated: [
      "fillInto", "fill", "copyInto", "copy",
      "scaleInto", "scale", "axpyInto", "axpy",
      "addInto", "add", "subInto", "sub", "mulInto", "mul", "divInto", "div",
      "addScalarInto", "addScalar", "subScalarInto", "subScalar",
      "mulScalarInto", "mulScalar", "divScalarInto", "divScalar",
      "min", "max", "countEq",
    ],
    scalar: {
      mapInto: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      map: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      zipMapInto: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      zipMap: "an arbitrary closure call sits in the loop body; no lane face exists for one",
      sum: "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it",
      dot: "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it",
    },
  },
  bytes: {
    accelerated: [
      "copyInto", "copy", "addInto",
      "deinterleave3Into", "interleave3Into", "packInto",
    ],
    scalar: {
      fillInto: "the byte-set loop is the language's bulk-store shape — the compiler's deterministic bulk-fill lowering answers it with a memset that beats the splat walk on both engines",
      fill: "the byte-set loop is the language's bulk-store shape — the compiler's deterministic bulk-fill lowering answers it with a memset that beats the splat walk on both engines",
    },
  },
  intvector: {
    accelerated: [
      "fillInto", "fill", "copyInto", "copy",
      "addInto", "add", "subInto", "sub", "mulInto", "mul",
      "addScalarInto", "addScalar", "subScalarInto", "subScalar",
      "mulScalarInto", "mulScalar",
      "min", "max", "countEq",
    ],
    scalar: {
      divInto: "the tier's lane vocabulary spells no integer divide",
      div: "the tier's lane vocabulary spells no integer divide",
      divScalarInto: "the tier's lane vocabulary spells no integer divide",
      divScalar: "the tier's lane vocabulary spells no integer divide",
      sum: "the exact wide face needs i32-to-i64 lane widening, which the tier's vocabulary does not spell",
      dot: "the exact wide face needs i32-to-i64 lane widening, which the tier's vocabulary does not spell",
    },
  },
  conv: {
    accelerated: [
      "conv2dValidIntoF32", "conv2dValidF32", "conv2dSameIntoF32", "conv2dSameF32", "convolveF64",
    ],
    scalar: {},
  },
  cmath: {
    accelerated: [
      "copyIntoC128", "copyC128",
      "negIntoC128", "negC128",
      "conjugateIntoC128", "conjugateC128",
      "realScaleIntoC128", "realScaleC128",
      "mulIntoC128", "mulC128", "macIntoC128", "macC128",
      "magnitudeIntoC128", "magnitudeC128",
      "copyIntoC64", "copyC64",
      "negIntoC64", "negC64",
      "conjugateIntoC64", "conjugateC64",
      "realScaleIntoC64", "realScaleC64",
      "mulIntoC64", "mulC64", "macIntoC64", "macC64",
      "magnitudeIntoC64", "magnitudeC64",
    ],
    scalar: {
      phaseIntoC128: "the transcription law pins the lane spelling to the scalar atan2 algorithm per lane, and the branch-free transcription loses to the branchy scalar walk on both engines",
      phaseC128: "the transcription law pins the lane spelling to the scalar atan2 algorithm per lane, and the branch-free transcription loses to the branchy scalar walk on both engines",
      phaseIntoC64: "the transcription law pins the lane spelling to the scalar atan2 algorithm per lane, and the branch-free transcription loses to the branchy scalar walk on both engines",
      phaseC64: "the transcription law pins the lane spelling to the scalar atan2 algorithm per lane, and the branch-free transcription loses to the branchy scalar walk on both engines",
    },
  },
};

/** The module roots the manifest names, under the package's src. */
const KERNELS_SRC = join(root, "packages", "rho-libs", "kernels", "src");

/** One public operation's declared class, read out of its doc comment: the
 * `# Performance` section's first bold class line. Answers undefined when
 * the doc states no class — which is itself a manifest failure below. */
function declaredClass(source, fnName) {
  const decl = source.indexOf(`pub fn ${fnName}(`);
  if (decl < 0) return undefined;
  // Walk back over the doc comment block (contiguous `///` lines). The
  // slice ends mid-line (at the declaration's own start), so drop that
  // partial line before the walk.
  const lines = source.slice(0, decl).split("\n");
  lines.pop();
  let i = lines.length - 1;
  const doc = [];
  while (i >= 0 && lines[i].trimStart().startsWith("///")) {
    doc.unshift(lines[i]);
    i -= 1;
  }
  const perf = doc.findIndex((l) => l.includes("# Performance"));
  if (perf < 0) return undefined;
  for (const line of doc.slice(perf)) {
    if (line.includes("- **Accelerated**")) return "Accelerated";
    if (line.includes("- **Scalar**")) return "Scalar";
  }
  return undefined;
}

/** The source's exported functions, in declaration order. */
function exportedFns(source) {
  return [...source.matchAll(/^pub fn ([a-zA-Z][a-zA-Z0-9]*)\(/gm)].map((m) => m[1]);
}

describe("kernels acceleration contract: the perf-class manifest", () => {
  for (const [module, manifest] of Object.entries(PERF_CLASSES)) {
    it(`${module}: every export carries its class, docs and manifest agree`, () => {
      const source = readFileSync(join(KERNELS_SRC, `${module}.rho`), "utf8");
      const fns = exportedFns(source).filter((f) => f !== "errMsg");
      const want = [...manifest.accelerated, ...Object.keys(manifest.scalar)].sort();
      assert.deepEqual(
        [...fns].sort(),
        want,
        `${module}: the manifest must name exactly the exported operations`,
      );
      for (const fn of manifest.accelerated) {
        assert.equal(
          declaredClass(source, fn),
          "Accelerated",
          `${module}.${fn}: the doc must state the Accelerated class the manifest names`,
        );
      }
      for (const [fn, reason] of Object.entries(manifest.scalar)) {
        assert.equal(
          declaredClass(source, fn),
          "Scalar",
          `${module}.${fn}: the doc must state the Scalar class the manifest names`,
        );
        // The doc states the reason too: the reason's head noun rides the
        // doc line inside the same `# Performance` section.
        const decl = source.indexOf(`pub fn ${fn}(`);
        const section = source.slice(Math.max(0, decl - 2000), decl);
        const perfIdx = section.lastIndexOf("# Performance");
        const perfText = section.slice(perfIdx);
        const heads = {
          "closure": "closure",
          "left-to-right": "left-to-right",
          "wide face": "wide face",
          "integer divide": "integer divide",
          "bulk-store": "bulk-store",
          "transcription": "transcription",
        };
        const key = reason.includes("closure") ? "closure"
          : reason.includes("left-to-right") ? "left-to-right"
            : reason.includes("wide face") ? "wide face"
              : reason.includes("bulk-store") ? "bulk-store"
                : reason.includes("transcription") ? "transcription"
                  : "integer divide";
        assert.ok(
          perfText.includes(heads[key]),
          `${module}.${fn}: the Scalar doc must name its reason (${heads[key]})`,
        );
      }
    });
  }
});

/** The sweep's byte checksum: the cells' bytes, summed so every walk's
 * output rides the printed line (the integer ops are exact, so the same
 * bytes must sum to the same answer under both builds). */
function byteSumDecl() {
  return `
fn byteSum(b: Bytes) -> i64 {
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < b.len() {
    acc += b[i] as i64;
    i += 1;
  }
  acc
}
`;
}

// The identical-results driver: every accelerated kernel (and the scalar
// classes beside them) over the shape sweep the suites pin — empty,
// singleton, odd, tail, bulk — printing one checksum line per size, spelled
// identically on both sides of the build split.
const SWEEP_DRIVER = `import "kernels/vector";
import "kernels/vectorf32";
import "kernels/intvector";
import "kernels/bytes";
import "kernels/conv";
${byteSumDecl()}
fn main() -> i32 {
  let sizes: Array[i32] = [0, 1, 3, 7, 37, 4095, 4096];
  let mut k = 0;
  while k < sizes.len() {
    let n = sizes[k];
    let a: Array[f64] = Array.new(n, 1.5);
    let b: Array[f64] = Array.new(n, 2.0);
    let mut z: Array[f64] = Array.new(n, 0.0);
    let fa: Array[f32] = Array.new(n, 1.5);
    let fb: Array[f32] = Array.new(n, 2.0);
    let mut fz: Array[f32] = Array.new(n, 0.0);
    let ia: Array[i32] = Array.new(n, 3);
    let ib: Array[i32] = Array.new(n, 5);
    let mut iz: Array[i32] = Array.new(n, 0);
    let mut bsrc: Bytes = Bytes.new(n, 0byte);
    let mut bsrc2: Bytes = Bytes.new(n, 0byte);
    let mut bsrc3: Bytes = Bytes.new(n, 0byte);
    let mut bprev: Bytes = Bytes.new(n, 0byte);
    let mut bdst: Bytes = Bytes.new(n, 0byte);
    let mut bseed = 7000 + n;
    let mut bi = 0;
    while bi < n {
      bseed = bseed * 1664525 + 1013904223;
      bsrc[bi] = bseed >> 8 & 255;
      bsrc2[bi] = bseed >> 8 & 255;
      bsrc3[bi] = bseed >> 8 & 255;
      bprev[bi] = bseed >> 12 & 255;
      bi += 1;
    }
    let mut pvals: Array[i32] = Array.new(n, 0);
    let mut pi = 0;
    let mut pseed = 8000 + n;
    while pi < n {
      pseed = pseed * 1664525 + 1013904223;
      pvals[pi] = (pseed >> 12 & 511) - 256;
      pi += 1;
    }
    let mut accF = 0.0;
    let mut accS: f64 = 0.0;
    let mut accI: i64 = 0;
    let mut accB: i64 = 0;
    let mut cnt = 0;
    vector.fillInto(z, 1.0);
    accF += vector.sum(z);
    vector.copyInto(z, a);
    accF += vector.sum(z);
    vector.scaleInto(z, a, 2.0);
    accF += vector.sum(z);
    vector.axpyInto(z, 2.0, a, b);
    accF += vector.sum(z);
    vector.addInto(z, a, b);
    accF += vector.sum(z);
    vector.subInto(z, a, b);
    accF += vector.sum(z);
    vector.mulInto(z, a, b);
    accF += vector.sum(z);
    vector.divInto(z, b, a);
    accF += vector.sum(z);
    vector.addScalarInto(z, a, 1.0);
    accF += vector.sum(z);
    vector.subScalarInto(z, a, 0.5);
    accF += vector.sum(z);
    vector.mulScalarInto(z, a, 2.0);
    accF += vector.sum(z);
    vector.divScalarInto(z, b, 4.0);
    accF += vector.sum(z);
    match vector.min(a) { Some(v) => { accS += v; }, None => { cnt += 1; } }
    match vector.max(a) { Some(v) => { accS += v; }, None => { cnt += 1; } }
    cnt += vector.countEq(a, 1.5);
    accS += vector.dot(a, b).unwrapOr(0.0);
    let mapped = vector.map(a, fn(v: f64) -> f64 { v + 1.0 });
    accF += vector.sum(mapped);
    match vector.add(a, b) { Ok(w) => { accF += vector.sum(w); }, Err(_) => { cnt += 1; } }
    match vector.sub(a, b) { Ok(w) => { accF += vector.sum(w); }, Err(_) => { cnt += 1; } }
    match vector.mul(a, b) { Ok(w) => { accF += vector.sum(w); }, Err(_) => { cnt += 1; } }
    match vector.div(b, a) { Ok(w) => { accF += vector.sum(w); }, Err(_) => { cnt += 1; } }
    accF += vector.sum(vector.addScalar(a, 1.0));
    accF += vector.sum(vector.subScalar(a, 1.0));
    accF += vector.sum(vector.mulScalar(a, 2.0));
    accF += vector.sum(vector.divScalar(b, 2.0));
    vectorf32.fillInto(fz, 1.0);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.copyInto(fz, fa);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.scaleInto(fz, fa, 2.0);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.axpyInto(fz, 2.0, fa, fb);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.addInto(fz, fa, fb);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.subInto(fz, fa, fb);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.mulInto(fz, fa, fb);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.divInto(fz, fb, fa);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.addScalarInto(fz, fa, 1.0);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.subScalarInto(fz, fa, 0.5);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.mulScalarInto(fz, fa, 2.0);
    accS += vectorf32.sum(fz) as f64;
    vectorf32.divScalarInto(fz, fb, 4.0);
    accS += vectorf32.sum(fz) as f64;
    match vectorf32.min(fa) { Some(v) => { accS += v as f64; }, None => { cnt += 1; } }
    match vectorf32.max(fa) { Some(v) => { accS += v as f64; }, None => { cnt += 1; } }
    cnt += vectorf32.countEq(fa, 1.5);
    accS += vectorf32.dot(fa, fb).unwrapOr(0.0) as f64;
    intvector.fillInto(iz, 1);
    accI += intvector.sum(iz);
    intvector.copyInto(iz, ia);
    accI += intvector.sum(iz);
    intvector.addInto(iz, ia, ib);
    accI += intvector.sum(iz);
    intvector.subInto(iz, ia, ib);
    accI += intvector.sum(iz);
    intvector.mulInto(iz, ia, ib);
    accI += intvector.sum(iz);
    intvector.addScalarInto(iz, ia, 1);
    accI += intvector.sum(iz);
    intvector.subScalarInto(iz, ia, 1);
    accI += intvector.sum(iz);
    intvector.mulScalarInto(iz, ia, 2);
    accI += intvector.sum(iz);
    match intvector.min(ia) { Some(v) => { accI += v as i64; }, None => { cnt += 1; } }
    match intvector.max(ia) { Some(v) => { accI += v as i64; }, None => { cnt += 1; } }
    cnt += intvector.countEq(ia, 3);
    accI += intvector.dot(ia, ib).unwrapOr(0);
    accI += intvector.sum(intvector.add(ia, ib).unwrapOr(iz));
    bytes.fillInto(bdst, 0x5a);
    accB += byteSum(bdst);
    match bytes.copyInto(bdst, bsrc[0..n]) {
      Ok(_) => { accB += byteSum(bdst); },
      Err(_) => { cnt += 1; },
    }
    match bytes.addInto(bdst, bprev) {
      Ok(_) => { accB += byteSum(bdst); },
      Err(_) => { cnt += 1; },
    }
    match bytes.packInto(bdst, pvals) {
      Ok(_) => { accB += byteSum(bdst); },
      Err(_) => { cnt += 1; },
    }
    let mut br: Bytes = Bytes.new(n, 0byte);
    let mut bg: Bytes = Bytes.new(n, 0byte);
    let mut bb: Bytes = Bytes.new(n, 0byte);
    match bytes.deinterleave3Into(br, bg, bb, bsrc3, n / 3) {
      Ok(_) => { accB += byteSum(br) + byteSum(bg) + byteSum(bb); },
      Err(_) => { cnt += 1; },
    }
    match bytes.interleave3Into(bdst, br, bg, bb, n / 3) {
      Ok(_) => { accB += byteSum(bdst); },
      Err(_) => { cnt += 1; },
    }
    accB += byteSum(bytes.copy(bsrc2[0..n]));
    accB += byteSum(bytes.fill(n, 66));
    // The conv kernels over the same size sweep: a valid and a same
    // convolution on a (n+3)x(n+3) grid with a 3x3 kernel, and an FIR of
    // n+1 taps over 8n+1 samples — every tail shape from the singleton up.
    let crow = n + 3;
    let mut cker: Array[f32] = Array.new(9, 0.0);
    let mut cseed = 9000 + n;
    let mut ci = 0;
    while ci < 9 {
      cseed = cseed * 1664525 + 1013904223;
      cker[ci] = (cseed >> 8 & 65535) as f32 / 32768.0 - 1.0;
      ci += 1;
    }
    let cin: Array[f32] = Array.new(crow * crow, 1.0);
    match conv.conv2dValidF32(cin, crow, crow, cker, 3) {
      Ok(c) => { let mut j = 0; while j < c.len() { accS += c[j] as f64; j += 1; } },
      Err(_) => { cnt += 1; },
    }
    match conv.conv2dSameF32(cin, crow, crow, cker, 3) {
      Ok(c) => { let mut j = 0; while j < c.len() { accS += c[j] as f64; j += 1; } },
      Err(_) => { cnt += 1; },
    }
    let ctaps: Array[f64] = Array.new(n + 1, 0.5);
    let csig: Array[f64] = Array.new(n * 8 + 1, 1.5);
    let cfir = conv.convolveF64(ctaps, csig);
    let mut fj = 0;
    while fj < cfir.len() {
      accS += cfir[fj];
      fj += 1;
    }
    println("n=\${n} f=\${accF} s=\${accS} i=\${accI} b=\${accB} c=\${cnt}");
    k += 1;
  }
  0
}
`;

async function runSweep(build) {
  const compiled = compileProject(SWEEP_DRIVER, {
    path: join(root, "tools", "kern155-sweep.rho"),
    resolve: resolveImport,
    scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
    ...(build !== undefined ? { build } : {}),
  });
  assert.equal(
    compiled.result.ok,
    true,
    `the sweep driver failed to compile:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
    stdout += t;
  });
  const rc = Number(instance.exports.main());
  const live = instance.exports.__rho_live_objects();
  return { rc, live, stdout, wasm: compiled.result.wasm };
}

describe("kernels acceleration contract: the pair law", () => {
  it("every accelerated kernel answers the same bits under the default build and features: []", async () => {
    const accelerated = await runSweep(undefined);
    const baseline = await runSweep({ features: [] });
    assert.equal(accelerated.rc, 0, "the default-build sweep must exit 0");
    assert.equal(baseline.rc, 0, "the features=[] sweep must exit 0");
    assert.equal(accelerated.live, 0, "the sweep leaked under the default build");
    assert.equal(baseline.live, 0, "the sweep leaked under features=[]");
    assert.equal(
      accelerated.stdout,
      baseline.stdout,
      "both builds must print the same checksum lines — a divergence is a bug, not a rounding story",
    );
    assert.equal(accelerated.stdout.split("\n").filter((l) => l.startsWith("n=")).length, 7);
  });

  it("the accelerated kernels record the simd tier; the fallback build stays baseline", async () => {
    const accelerated = compileProject(SWEEP_DRIVER, {
      path: join(root, "tools", "kern155-sweep.rho"),
      resolve: resolveImport,
      scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
    });
    assert.equal(accelerated.result.ok, true);
    assert.deepEqual(readRhoAbi(accelerated.result.wasm).features, ["simd"]);
    const baseline = compileProject(SWEEP_DRIVER, {
      path: join(root, "tools", "kern155-sweep.rho"),
      resolve: resolveImport,
      scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
      build: { features: [] },
    });
    assert.equal(
      baseline.result.ok,
      true,
      `the features=[] sweep must compile (the scalar arms are the whole unit):\n${baseline.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
    );
    assert.deepEqual(readRhoAbi(baseline.result.wasm).features, []);
  });

  for (const file of listTestFiles(TESTS_DIR)) {
    it(`${file}: the suite passes under features: [] too (the scalar arms)`, async () => {
      const { result, live } = await runSuite(file, { features: [] });
      assert.equal(result, 0, `${file}: test.exitCode must be 0 under features=[]`);
      assert.equal(live, 0, `${file}: leaked under features=[]`);
    });
  }

  it("a frozen arm traps under features: [] and its simd twin answers under the default build", async () => {
    // The pair-law member shape: a `#[cfg(simd)]` arm walking the lane
    // family, a `#[cfg(not(simd))]` arm spelling `unreachable(...)` — the
    // frozen arm the build without the feature answers with. The frozen
    // arm's return type here is the scalar the caller reads, the shape
    // the trap law covers; the lane-typed twin shapes ride the next pin.
    const driver = `#[cfg(simd)]
fn tier(x: f64) -> f64 {
  let v = F64x2.splat(x);
  return v.lane(0) + v.lane(1);
}

#[cfg(not(simd))]
fn tier(x: f64) -> f64 {
  return unreachable("the lane families require the simd build tier");
}

fn main() -> i32 {
  let v = tier(1.0);
  if v == 2.0 {
    return 0;
  }
  return 1;
}
`;
    const on = compileProject(driver, {
      path: join(root, "tools", "kern-tier.rho"),
      resolve: resolveImport,
      scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
    });
    assert.equal(on.result.ok, true, `the default build must compile: ${on.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
    const onInstance = await instantiateRho(on.result.wasm.slice(), () => {});
    assert.equal(Number(onInstance.exports.main()), 0, "the simd arm must answer the splat's sum");
    const off = compileProject(driver, {
      path: join(root, "tools", "kern-tier.rho"),
      resolve: resolveImport,
      scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
      build: { features: [] },
    });
    assert.equal(
      off.result.ok,
      true,
      `the frozen build must compile (the frozen arm is the body):\n${off.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
    );
    const offInstance = await instantiateRho(off.result.wasm.slice(), () => {});
    assert.throws(
      () => offInstance.exports.main(),
      WebAssembly.RuntimeError,
      "the frozen build must trap at the frozen arm, never answer",
    );
  });

  it("a lane-typed frozen arm traps under features: [] with the source's message; its simd twin answers", async () => {
    // The lane-returning member shapes: the frozen arm's `unreachable(...)`
    // fills a v128 slot (and its unit twin the store shape) — the filler's
    // dead zero must lower to the wasm the module validates, never a
    // CompileError at instantiation, and the trap record must carry the
    // message the source spells. The used shape and the discarded shape
    // both ride the pair law: the simd twin answers under the default
    // build, the frozen arm traps under features: [].
    const tierPair = `#[cfg(simd)]
fn tier(x: f64) -> F64x2 {
  return F64x2.splat(x);
}

#[cfg(not(simd))]
fn tier(x: f64) -> F64x2 {
  return unreachable("the lane families require the simd build tier");
}

#[cfg(simd)]
fn answer(v: F64x2) -> i32 {
  if v.lane(0) == 1.0 && v.lane(1) == 1.0 {
    return 0;
  }
  return 1;
}

#[cfg(not(simd))]
fn answer(v: F64x2) -> i32 {
  return 1;
}
`;
    const drivers = {
      used: `${tierPair}
fn main() -> i32 {
  let v = tier(1.0);
  return answer(v);
}
`,
      discarded: `${tierPair}
fn main() -> i32 {
  let _ = tier(1.0);
  return 0;
}
`,
    };
    const compileOpts = {
      path: join(root, "tools", "kern-tier-lane.rho"),
      resolve: resolveImport,
      scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
    };
    for (const [name, driver] of Object.entries(drivers)) {
      const on = compileProject(driver, compileOpts);
      assert.equal(on.result.ok, true, `the default build must compile (${name}): ${on.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
      const onInstance = await instantiateRho(on.result.wasm.slice(), () => {});
      assert.equal(Number(onInstance.exports.main()), 0, `the simd arm must answer the splat (${name})`);
      const off = compileProject(driver, { ...compileOpts, build: { features: [] } });
      assert.equal(
        off.result.ok,
        true,
        `the frozen build must compile (${name}):\n${off.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
      );
      const offInstance = await instantiateRho(off.result.wasm.slice(), () => {});
      assert.throws(
        () => offInstance.exports.main(),
        WebAssembly.RuntimeError,
        `the frozen lane arm must trap at the frozen arm (${name}), never answer`,
      );
      assert.equal(trapKind(offInstance), 5, `the trap record rides the assert family (${name})`);
      assert.equal(
        trapMessage(offInstance),
        "the lane families require the simd build tier",
        `the trap record must carry the message the source spells (${name})`,
      );
    }
  });

  it("the protocol's generic lane-returning frozen members trap with the tier message under features: []", async () => {
    // The protocol's frozen members through a monomorphized + inlined
    // generic: every lane-returning arm (`splat`/`loadVec` answering F64x2,
    // the unit `storeVec`) hits the never-returning filler at a caller
    // shaped by the inliner — the compile must succeed and the module must
    // validate, and the run must trap with exactly the tier message the
    // frozen arms spell, never a CompileError at instantiation.
    const drivers = {
      sumVecOfSplat: `import "kernels/protocol";
fn probe[T: protocol.Numeric](x: T) -> T {
  return T.sumVec(T.splat(x));
}
fn main() -> i32 {
  let a = probe[f64](1.0);
  return 0;
}
`,
      sumVecOfLoadVec: `import "kernels/protocol";
fn probe[T: protocol.Numeric](a: Array[T], i: i32) -> T {
  return T.sumVec(T.loadVec(a, i));
}
fn main() -> i32 {
  let xs: Array[f64] = Array.new(4, 0.0);
  let a = probe[f64](xs, 0);
  return 0;
}
`,
      storeVec: `import "kernels/protocol";
fn probe[T: protocol.Numeric](a: Array[T], x: T) {
  T.storeVec(a, 0, T.splat(x));
}
fn main() -> i32 {
  let xs: Array[f64] = Array.new(4, 0.0);
  probe[f64](xs, 1.0);
  return 0;
}
`,
    };
    for (const [name, driver] of Object.entries(drivers)) {
      const compiled = compileProject(driver, {
        path: join(root, "tools", "frozen-min.rho"),
        resolve: resolveImport,
        scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
        build: { features: [] },
      });
      assert.equal(
        compiled.result.ok,
        true,
        `the features=[] compile must succeed (${name}):\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
      );
      const instance = await instantiateRho(compiled.result.wasm.slice(), () => {});
      assert.throws(
        () => instance.exports.main(),
        WebAssembly.RuntimeError,
        `the frozen member must trap at run time (${name}), never refuse the module`,
      );
      assert.equal(trapKind(instance), 5, `the trap record rides the assert family (${name})`);
      assert.equal(
        trapMessage(instance),
        "the lane families require the simd build tier",
        `the trap record must carry the tier message the protocol spells (${name})`,
      );
    }
  });

  it("a never-returning filler into a lane-typed slot stays valid across the family (the Option None shape)", async () => {
    // The same never-returning filler law beyond `unreachable`: an
    // `Option[F64x2]` None `unwrap()` fills a v128 slot with its dead zero —
    // the module must validate and the run must trap with the fixed None
    // message, never a CompileError.
    const driver = `fn main() -> i32 {
  let o: Option[F64x2] = Option.None;
  let v = o.unwrap();
  return 0;
}
`;
    const compiled = compileProject(driver, {
      path: join(root, "tools", "kern-tier-option.rho"),
      build: { features: [] },
    });
    assert.equal(
      compiled.result.ok,
      true,
      `the compile must succeed:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
    );
    const instance = await instantiateRho(compiled.result.wasm.slice(), () => {});
    assert.throws(
      () => instance.exports.main(),
      WebAssembly.RuntimeError,
      "the None unwrap must trap at run time, never refuse the module",
    );
    assert.equal(trapKind(instance), 8, "the trap record rides the Option None kind");
    assert.equal(trapMessage(instance), "unwrap on None", "the trap record carries the fixed None message");
  });
});


// The generic surface sweep: the new units' kernels over the same
// empty/singleton/odd/tail/bulk sizes with one checksum line per size,
// compiled and run under the default build and features: [] — the pair
// law's byte-identical answer holds for the whole generic surface too.
const GENERIC_SWEEP_DRIVER = `import "kernels/ops";
import "kernels/reduce";
import "kernels/mask";
import "kernels/broadcast";
import "kernels/convert";
import "kernels/smallint";
import "kernels/matmul";
import "kernels/convolve";
import "kernels/quant";
import "kernels/mixed";

fn genericSweep(n: i32) -> string {
  let a: Array[f64] = Array.new(n, 1.5);
  let b: Array[f64] = Array.new(n, 2.0);
  let mut o: Array[f64] = Array.new(n, 0.0);
  let asl = a[0..n];
  let bsl = b[0..n];
  let osl = o[0..n];
  let mut ok = 0;
  match ops.addInto[f64](osl, asl, bsl) { Ok(_) => {}, Err(_) => { ok += 1; } }
  match ops.mulInto[f64](osl, asl, bsl) { Ok(_) => {}, Err(_) => { ok += 1; } }
  match ops.axpyInto[f64](osl, 2.0, asl, bsl) { Ok(_) => {}, Err(_) => { ok += 1; } }
  match ops.expInto[f64](osl, asl) { Ok(_) => {}, Err(_) => { ok += 1; } }
  let s1 = reduce.sum[f64](asl).unwrapOr(0.0);
  let s2 = reduce.sumSequential[f64](asl).unwrapOr(0.0);
  let s3 = reduce.dot[f64](asl, bsl).unwrapOr(0.0);
  let s4 = reduce.norm2[f64](asl).unwrapOr(0.0);
  let mut m = 0;
  match mask.lt[f64](asl, bsl) {
    Ok(ms) => {
      let msl = ms[0..n];
      m = mask.countMask(msl);
      let sh: Array[i32] = [n];
      let st: Array[i32] = [1];
      let zt: Array[i32] = [0];
      match broadcast.add[f64](asl, st, bsl, zt, sh) {
        Ok(r) => {
          let rsl = r[0..n];
          if n > 0 && rsl.getUnchecked(n - 1) != bsl.getUnchecked(n - 1) + 2.0 { ok += 1; }
        },
        Err(_) => { ok += 1; },
      }
    },
    Err(_) => { ok += 1; },
  }
  let h: Array[f16] = Array.new(n, f16.fromF32(1.25));
  let hsl = h[0..n];
  let hx = convert.f16ToF32(hsl).unwrapOr(Array.new());
  let mut hs = 0.0;
  let mut i = 0;
  while i < hx.len() {
    hs += hx[i] as f64;
    i += 1;
  }
  let sb: Array[byte] = [250, 10, 255, 127];
  let sbsl = sb[0..4];
  let sat = smallint.satAdd[byte](sbsl, sbsl).unwrapOr(Array.new());
  let sc: Array[f32] = Array.new(1, 0.0);
  let scsl = sc[0..1];
  let qx: Array[f32] = [0.0, 0.5, -0.25, 1.0];
  let qxs = qx[0..4];
  let mut qs = 0.0;
  match quant.packI4Symmetric[f32](qxs, scsl, 4) {
    Ok(pq) => {
      let pqsl = pq[0..2];
      match quant.dequantI4Symmetric(pqsl, scsl, 4, 4) {
        Ok(dq) => {
          let mut j = 0;
          while j < 4 {
            qs += dq[j] as f64;
            j += 1;
          }
        },
        Err(_) => { ok += 1; },
      }
    },
    Err(_) => { ok += 1; },
  }
  let ma: Array[f64] = [1.0, 2.0, 3.0, 4.0];
  let mb: Array[f64] = [5.0, 6.0, 7.0, 8.0];
  let masl = ma[0..4];
  let mbsl = mb[0..4];
  let mc = matmul.gemm[f64](masl, mbsl, 2, 2, 2, 2, 2, 0, 0).unwrapOr(Array.new());
  let cv = convolve.conv2dValid[f64](masl, mbsl, 2, 2, 2, 2).unwrapOr(Array.new());
  let ta: Array[f64] = [1.0, 2.0];
  let tb: Array[f64] = [5.0, 6.0];
  let tasl = ta[0..2];
  let tbsl = tb[0..2];
  let fi = convolve.fir[f64](tasl, tbsl).unwrapOr(Array.new());
  let mf = mixed.gemmF16(hsl, hsl, 1, n, 1, n, 1, 0, 0);
  let mut mfl = 0;
  match mf {
    Ok(v) => { mfl = v.len(); },
    Err(_) => { ok += 1; },
  }
  return "n=" + "\${n}" + " ok=" + "\${ok}" + " s=" + "\${s1}" + " se=" + "\${s2}" + " d=" + "\${s3}" + " n2=" + "\${s4}"
    + " m=" + "\${m}" + " hs=" + "\${hs}" + " sat=" + "\${sat.len()}" + " qs=" + "\${qs}" + " g=" + "\${mc.len()}"
    + " c=" + "\${cv.len()}" + " f=" + "\${fi.len()}" + " mf=" + "\${mfl}";
}

fn main() -> i32 {
  let sizes: Array[i32] = [0, 1, 3, 7, 17];
  let mut k = 0;
  while k < sizes.len() {
    println(genericSweep(sizes[k]));
    k += 1;
  }
  0
}
`;

async function runGenericSweep(build) {
  const compiled = compileProject(GENERIC_SWEEP_DRIVER, {
    path: join(root, "tools", "kern170-sweep.rho"),
    resolve: resolveImport,
    scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
    ...(build !== undefined ? { build } : {}),
  });
  assert.equal(
    compiled.result.ok,
    true,
    `the generic sweep failed to compile:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => { stdout += t; });
  const rc = Number(instance.exports.main());
  const live = instance.exports.__rho_live_objects();
  return { rc, live, stdout, ir: compiled.ir };
}

describe("kernels generic surface: both-builds agreement and the IR review", () => {
  it("the generic surface prints the same bits under the default build and features: []", async () => {
    const on = await runGenericSweep(undefined);
    const off = await runGenericSweep({ features: [] });
    assert.equal(on.rc, 0);
    assert.equal(off.rc, 0);
    assert.equal(on.live, 0);
    assert.equal(off.live, 0);
    assert.equal(on.stdout, off.stdout, "the scalar and simd builds must agree bit for bit");
    assert.equal(on.stdout.trim().split("\n").length, 5);
  });

  it("the generic hot cores carry no per-element protocol call after monomorphization", async () => {
    const driver = `import "kernels/ops";
import "kernels/reduce";
fn probe(n: i32) -> f64 {
  let a: Array[f64] = Array.new(n, 1.0);
  let b: Array[f64] = Array.new(n, 2.0);
  let mut o: Array[f64] = Array.new(n, 0.0);
  let asl = a[0..n];
  let bsl = b[0..n];
  let osl = o[0..n];
  match ops.addInto[f64](osl, asl, bsl) { Ok(_) => {}, Err(_) => {} }
  match ops.mulInto[f64](osl, asl, bsl) { Ok(_) => {}, Err(_) => {} }
  return reduce.sum[f64](asl).unwrapOr(0.0);
}
fn main() -> i32 {
  println("\${probe(8)}");
  0
}
`;
    const compiled = compileProject(driver, {
      path: join(root, "tools", "kern170-ir.rho"),
      resolve: resolveImport,
      scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
    });
    assert.equal(compiled.result.ok, true);
    const ir = compiled.ir ?? compiled.result.ir;
    const names = ir.funcs.map((f) => f.name);
    for (const core of ["ops.addCoreT__f64", "ops.mulCoreT__f64", "reduce.sum__f64"]) {
      const fn = ir.funcs.find((f) => f.name === core);
      assert.ok(fn !== undefined, `${core} must lower (found ${names.filter((n) => n.includes("Core") || n.includes("sum__")).join(", ")})`);
      const calls = [];
      const walk = (instrs) => {
        for (const ins of instrs) {
          if (ins.k === "call") calls.push(ins.func);
          if (ins.k === "if") { walk(ins.then); walk(ins.else); }
          else if (ins.k === "while") { walk(ins.condInstrs); walk(ins.body); }
          else if (ins.k === "blockScope") walk(ins.body);
        }
      };
      walk(fn.body);
      const protocol = calls.filter((c) => /__(loadScalar|storeScalar|loadWindow|storeWindow|loadVec|storeVec|widen|truncate|zeroStore)$/.test(c));
      assert.deepEqual(
        protocol,
        [],
        `${core} must carry no per-element protocol call — the monomorphized helpers inlined (calls: ${[...new Set(calls)].join(", ")})`,
      );
    }
  });
});
