/**
 * The ndarray/fft pins: the committed reference tables
 * (tests/ndarray/fixtures/fft — the inputs and the arbitrary-precision
 * references generated once outside this tree by lab/fft-refgen.py, the
 * algorithm-exact outputs written once by lab/fft-gen.mjs through the
 * real pipeline; the suite verifies their SHA-256 hashes and never
 * regenerates):
 *
 * - the hash census: every table file matches the manifest's committed
 *   digest and row count, the manifest names the evaluator and both
 *   contract bounds;
 * - per-row sweeps: every committed row (f64 and f32, complex and real)
 *   runs through the real implementation in one driver with the inputs
 *   embedded by BIT PATTERN, and the answer must equal the algorithm's
 *   committed exact table BIT FOR BIT (a drift is a bug, never a
 *   re-record) while sitting within the contract's relative bound of the
 *   decimal reference (1e-12 for f64, 1e-5 for f32, against the largest
 *   reference bin magnitude);
 * - the unsupported lengths answer the typed refusal
 *   (`NdError.UnsupportedLength` naming the length), never a trap — the
 *   refusal driver covers 7, 11, 14, 49, 0 and -8 for the plans, an odd
 *   real length, and a transform whose data length disagrees with its
 *   plan.
 *
 * The exact-vs-reference double check rides one driver per table: the
 * outputs' bit lines are compared to the exact table in this file, then
 * parsed as floats and held to the decimal references' bound.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURES = join(ROOT, "tests", "ndarray", "fixtures", "fft");

// The bit lines back to numbers: the f64 lines are signed i64 decimal
// spellings of the bit pattern, the f32 lines signed i32.
const f64buf = new Float64Array(1);
const u64view = new BigUint64Array(f64buf.buffer);
const f32buf = new Float32Array(1);
const u32view = new Uint32Array(f32buf.buffer);

function bitsTo64(line) {
  const b = BigInt(line);
  u64view[0] = b < 0n ? b + 0x10000000000000000n : b;
  return f64buf[0];
}

function bitsTo32(line) {
  const b = BigInt(line);
  u32view[0] = Number(b < 0n ? b + 0x100000000n : b);
  return f32buf[0];
}

function loadManifest() {
  return JSON.parse(readFileSync(join(FIXTURES, "manifest.json"), "utf8"));
}

function verifyFixtureHashes() {
  const manifest = loadManifest();
  for (const [file, entry] of Object.entries(manifest.tables)) {
    const text = readFileSync(join(FIXTURES, file), "utf8");
    const digest = createHash("sha256").update(text).digest("hex");
    assert.equal(digest, entry.sha256, `${file} does not match its committed sha256`);
    const rows = text.split("\n").filter((l) => l !== "").length;
    assert.equal(rows, entry.rows, `${file} row count drifted from the manifest`);
  }
  return manifest;
}

// One fixture row: the length and the raw bit-pattern cells.
function readTable(name) {
  const text = readFileSync(join(FIXTURES, name), "utf8");
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((line) => line.split(" "));
}

async function runDriver(source, entryName) {
  const compiled = compileProject(source, {
    path: join(FIXTURES, entryName),
    scopes: [{ dir: join(ROOT, "tools"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  const stdout = { text: "" };
  const instance = await instantiateRho(compiled.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  instance.exports.main();
  return stdout.text;
}

// The same embedding lab/fft-gen.mjs spells: the bit patterns ride the
// V128 bridges so no literal round trip can perturb a row.
function f64Line(varName, bits) {
  return `  let ${varName} = I64x2.splat(${bits}).bits().asF64x2().lane(0);`;
}

function f32Line(varName, bits) {
  return `  let ${varName} = I32x4.splat(${bits}).bits().asF32x4().lane(0);`;
}

function complexDriver(width, rows) {
  const is64 = width === "f64";
  const ct = is64 ? "complex.Complex128" : "complex.Complex64";
  const planName = is64 ? "planC128" : "planC64";
  const transform = is64 ? "transformC128" : "transformC64";
  const embed = is64 ? f64Line : f32Line;
  const body = ['import "ndarray/fft";', 'import "std/complex";', 'import "std/simd/typed";', ""];
  const calls = [];
  rows.forEach((row, index) => {
    const n = row[0];
    const values = row.slice(1);
    const fnName = `sweep${width}Row${index}`;
    body.push(`fn ${fnName}() -> i32 {`);
    for (let i = 0; i < n; i++) {
      body.push(embed(`re${i}`, values[2 * i]));
      body.push(embed(`im${i}`, values[2 * i + 1]));
      body.push(`  let c${i} = ${ct} { re: re${i}, im: im${i} };`);
    }
    body.push(`  let mut data: Array[${ct}] = [${Array.from({ length: n }, (_, i) => `c${i}`).join(", ")}];`);
    body.push(`  let plan = match fft.${planName}(${n}, false) {`);
    body.push("    Ok(p) => p,");
    body.push('    Err(_) => { println("refused"); return 1; },');
    body.push("  };");
    body.push(`  fft.${transform}(plan, data);`);
    for (let i = 0; i < n; i++) {
      body.push(`  println(data[${i}].re.toBits());`);
      body.push(`  println(data[${i}].im.toBits());`);
    }
    body.push("  0");
    body.push("}");
    calls.push(fnName);
  });
  body.push("fn main() -> i32 {");
  for (const c of calls) body.push(`  ${c}();`);
  body.push("  0");
  body.push("}");
  return body.join("\n");
}

function realDriver(width, rows) {
  const is64 = width === "f64";
  const ft = is64 ? "f64" : "f32";
  const planName = is64 ? "planR64" : "planR32";
  const forward = is64 ? "forwardR64" : "forwardR32";
  const embed = is64 ? f64Line : f32Line;
  const body = ['import "ndarray/fft";', 'import "std/complex";', 'import "std/simd/typed";', ""];
  const calls = [];
  rows.forEach((row, index) => {
    const n = row[0];
    const values = row.slice(1);
    const fnName = `sweepReal${width}Row${index}`;
    body.push(`fn ${fnName}() -> i32 {`);
    for (let i = 0; i < n; i++) {
      body.push(embed(`x${i}`, values[i]));
    }
    body.push(`  let mut data: Array[${ft}] = [${Array.from({ length: n }, (_, i) => `x${i}`).join(", ")}];`);
    body.push(`  let plan = match fft.${planName}(${n}, false) {`);
    body.push("    Ok(p) => p,");
    body.push('    Err(_) => { println("refused"); return 1; },');
    body.push("  };");
    body.push(`  match fft.${forward}(plan, data) {`);
    body.push("    Ok(out) => {");
    for (let i = 0; i < n / 2 + 1; i++) {
      body.push(`      println(out[${i}].re.toBits());`);
      body.push(`      println(out[${i}].im.toBits());`);
    }
    body.push("    },");
    body.push('    Err(_) => println("forward failed"),');
    body.push("  }");
    body.push("  0");
    body.push("}");
    calls.push(fnName);
  });
  body.push("fn main() -> i32 {");
  for (const c of calls) body.push(`  ${c}();`);
  body.push("  0");
  body.push("}");
  return body.join("\n");
}

// The f32 bit spelling prints a signed i32 (the u32 pattern's sign
// carried); normalize to the unsigned pattern the ulp math wants.
function norm32(line) {
  const b = BigInt(line);
  return b < 0n ? b + 0x100000000n : b;
}

describe("ndarray/fft committed reference tables", () => {
  it("carries the manifest with its evaluator, both bounds, and matching hashes", () => {
    const manifest = loadManifest();
    assert.equal(manifest.quick, false, "the committed fixtures are the full run, not a quick one");
    assert.match(manifest.evaluator, /decimal/, "the manifest names its evaluator");
    assert.equal(manifest.bounds.f64, 1e-12, "the f64 contract bound is 1e-12 relative");
    assert.equal(manifest.bounds.f32, 1e-5, "the f32 contract bound is 1e-5 relative");
    verifyFixtureHashes();
  });
});

const TABLES = [
  { name: "complex_f64", kind: "complex", width: "f64", bound: 1e-12 },
  { name: "complex_f32", kind: "complex", width: "f32", bound: 1e-5 },
  { name: "real_f64", kind: "real", width: "f64", bound: 1e-12 },
  { name: "real_f32", kind: "real", width: "f32", bound: 1e-5 },
];

for (const t of TABLES) {
  describe(`ndarray/fft ${t.name} vs the committed tables`, () => {
    it("sweeps every committed row: bit-exact against the algorithm, within the bound against the reference", async () => {
      const inputs = readTable(`${t.name}.inputs.txt`);
      const exact = readTable(`${t.name}.exact.txt`);
      const refs = readTable(`${t.name}.ref.txt`);
      assert.equal(inputs.length, exact.length, "the inputs and the exact tables agree in rows");
      assert.equal(inputs.length, refs.length, "the inputs and the reference tables agree in rows");
      const source = t.kind === "complex" ? complexDriver(t.width, inputs) : realDriver(t.width, inputs);
      const out = await runDriver(source, `${t.name}_sweep.rho`);
      const got = out.split("\n").filter((l) => l !== "");
      let cursor = 0;
      let worst = 0;
      let worstWhere = "";
      let bitDrifts = 0;
      for (let r = 0; r < inputs.length; r++) {
        const n = Number(inputs[r][0]);
        const cells = t.kind === "complex" ? n : n / 2 + 1;
        const count = cells * 2;
        let refScale = 0;
        for (let i = 0; i < count; i += 2) {
          const reRef = Number(refs[r][i]);
          const imRef = Number(refs[r][i + 1]);
          const mag = Math.hypot(reRef, imRef);
          if (mag > refScale) refScale = mag;
        }
        if (refScale < 1e-300) refScale = 1;
        const toNum = t.width === "f64" ? bitsTo64 : bitsTo32;
        for (let i = 0; i < count; i++) {
          const gotLine = got[cursor + i];
          const exactLine = exact[r][i];
          const same = t.width === "f64" ? gotLine === exactLine : norm32(gotLine) === norm32(exactLine);
          if (!same) bitDrifts += 1;
          const reRef = Number(refs[r][i - (i % 2)]);
          const imRef = Number(refs[r][i + 1 - (i % 2)]);
          const componentRef = i % 2 === 0 ? reRef : imRef;
          const gotValue = toNum(gotLine);
          const err = Math.abs(gotValue - componentRef) / refScale;
          if (err > worst) {
            worst = err;
            worstWhere = `row ${r} (n=${n}) component ${i}`;
          }
        }
        cursor += count;
      }
      assert.equal(bitDrifts, 0, `${t.name}: ${bitDrifts} bit lines drifted from the algorithm's committed exact table`);
      assert.ok(
        worst <= t.bound,
        `${t.name}: worst component-relative error ${worst} at ${worstWhere} exceeds the bound ${t.bound}`,
      );
      console.log(`  ${t.name}: ${inputs.length} rows, worst component-relative error ${worst.toExponential(3)}`);
    });
  });
}

describe("ndarray/fft the typed refusal", () => {
  it("refuses the unsupported lengths by name, before any allocation or write", async () => {
    const src = [
      'import "ndarray/fft";',
      'import "ndarray/storage";',
      'import "std/complex";',
      "",
      "fn main() -> i32 {",
      "  let mut refusals = 0;",
      "  match fft.planC128(7, false) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == 7 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  match fft.planC128(11, true) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == 11 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  match fft.planC128(14, false) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == 14 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  match fft.planC128(49, false) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == 49 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  match fft.planC128(0, false) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == 0 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  match fft.planC128(-8, false) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == -8 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  match fft.planR64(15, false) {",
      "    Err(storage.NdError.UnsupportedLength(bad)) => { if bad == 15 { refusals += 1; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  let mut mismatch = false;",
      "  let mut data: Array[complex.Complex128] = [complex.Complex128 { re: 1.0, im: 0.0 }];",
      "  let plan = match fft.planC128(4, false) {",
      "    Ok(p) => p,",
      "    Err(_) => { println(\"plan failed\"); return 1; },",
      "  };",
      "  match fft.transformC128(plan, data) {",
      "    Err(storage.NdError.SizeMismatch(want, got)) => { if want == 4 && got == 1 { mismatch = true; } },",
      "    Ok(_) => {},",
      "    Err(_) => {},",
      "  }",
      "  if mismatch { refusals += 1; }",
      "  println(refusals);",
      "  0",
      "}",
    ].join("\n");
    const out = await runDriver(src, "fft_refusals.rho");
    assert.equal(out.trim(), "8", "all eight refusals answer the typed variant naming its payload");
  });
});

// ------------------------------------------------------------- workers --
//
// The plan cache's two-worker law (the record's: one plan per worker,
// identical answers, no leak). The tree's worker law keeps every pool
// worker body allocation-free — no constructing, no printing — so no
// plan object can ever cross a worker boundary, and the law's workers
// are the two module instances here: each instantiates the same module
// fresh, builds its OWN FftCache on its own heap, transforms the same
// seed through a forward and an inverse, and prints the round trip's
// cell bits. The verdicts: the two workers' bit lines agree exactly
// (the plan is a pure function of the length — allocation addresses
// differ, answers may not), and each worker's heap drains to zero live
// objects through the leak-check hook, cache and tables included.

const TWO_WORKER_PROGRAM = [
  'import "ndarray/fft";',
  'import "std/complex";',
  "",
  "fn main() -> i32 {",
  "  let cache = fft.newCache();",
  "  let mut data: Array[complex.Complex128] = Array.new(64, complex.Complex128 { re: 0.0, im: 0.0 });",
  "  let mut i = 0;",
  "  while i < 64 {",
  "    data[i] = complex.Complex128 { re: 1.0 + i as f64 * 0.25, im: (i % 7) as f64 - 3.0 };",
  "    i += 1;",
  "  }",
  "  fft.cfft128(cache, false, data);",
  "  fft.cfft128(cache, true, data);",
  "  let mut j = 0;",
  "  while j < 64 {",
  "    println(data[j].re.toBits());",
  "    println(data[j].im.toBits());",
  "    j += 1;",
  "  }",
  "  0",
  "}",
].join("\n");

describe("ndarray/fft the plan cache under two workers", () => {
  it("two workers each build their own cache: identical bit lines, both heaps drain to zero", async () => {
    const compiled = compileProject(TWO_WORKER_PROGRAM, {
      path: join(FIXTURES, "fft_cache_worker.rho"),
      scopes: [{ dir: join(ROOT, "tools"), dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      compiled.result.ok,
      true,
      `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    const wasm = compiled.result.wasm.slice();
    const runWorker = async () => {
      const stdout = { text: "" };
      const instance = await instantiateRho(wasm, (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      });
      instance.exports.main();
      return { lines: stdout.text, live: instance.exports.__rho_live_objects() };
    };
    const workerA = await runWorker();
    const workerB = await runWorker();
    assert.equal(workerA.live, 0, `worker A leaked ${workerA.live} live objects (cache, tables or data)`);
    assert.equal(workerB.live, 0, `worker B leaked ${workerB.live} live objects (cache, tables or data)`);
    assert.equal(workerA.lines.length > 0, true, "the worker's round trip printed its cells");
    assert.equal(workerA.lines, workerB.lines, "the two workers' round trips must agree bit for bit");
  });
});
