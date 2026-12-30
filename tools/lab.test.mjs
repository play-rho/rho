import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile, compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import {
  COMPUTE_KERNELS,
  KERNELS,
  applySmallSizes,
  checksumString,
  computeKernelByName,
  kernelByName,
  loadBaseline,
  parseChecksum,
  readRhoKernel,
  stdCompileOptions,
} from "../lab/common.mjs";

const baseline = loadBaseline();

// The Rust module: prefer a fresh offline build so the test checks the
// current crate source (a kernel edit without re-running lab/run.mjs then
// fails against the committed goldens, as it should). Without cargo the
// prebuilt module lab/run.mjs refreshes is used; it must not be older than
// the crate source in that case, or the goldens could be stale.
const RUST_DIR = fileURLToPath(new URL("../lab/rust/", import.meta.url));
const RUST_TARGET = fileURLToPath(
  new URL("../lab/rust/target/wasm32-unknown-unknown/release/lab_kernels.wasm", import.meta.url),
);
const RUST_PREBUILT = fileURLToPath(new URL("../lab/rust/prebuilt/lab-kernels.wasm", import.meta.url));

function loadRustWasm() {
  const build = spawnSync(
    "cargo",
    ["build", "--release", "--offline", "--target", "wasm32-unknown-unknown"],
    { cwd: RUST_DIR, encoding: "utf8" },
  );
  if (!build.error && build.status === 0) {
    return readFileSync(RUST_TARGET);
  }
  const sourceTime = statSync(fileURLToPath(new URL("../lab/rust/src/lib.rs", import.meta.url)))
    .mtimeMs;
  const prebuiltTime = statSync(RUST_PREBUILT).mtimeMs;
  assert.ok(
    prebuiltTime >= sourceTime - 2000,
    "lab/rust/prebuilt/lab-kernels.wasm is older than lab/rust/src/lib.rs and cargo is unavailable; run `node lab/run.mjs` to refresh it",
  );
  return readFileSync(RUST_PREBUILT);
}

const rustWasm = loadRustWasm();
const { instance: rust } = await WebAssembly.instantiate(rustWasm, {});
const rustChecksum = {
  mandel: (p) => rust.exports.mandel_checksum(p.width, p.height, p.max_iter),
  fir: (p) => rust.exports.fir_checksum(p.samples),
  luma: (p) => rust.exports.luma_checksum(p.width, p.height, p.frames),
  fnv: (p) => rust.exports.fnv_checksum(p.bytes),
};

// The JavaScript kernels, keyed like the rho side.
const jsChecksum = {
  mandel: await import("../lab/kernels/mandel.mjs"),
  fir: await import("../lab/kernels/fir.mjs"),
  luma: await import("../lab/kernels/luma.mjs"),
  fnv: await import("../lab/kernels/fnv.mjs"),
};

async function runRhoSmall(kernel) {
  const source = applySmallSizes(readRhoKernel(kernel.name), kernel);
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `${kernel.name}.rho (small sizes) failed to compile:\n${compiled.diagnostics
      .map((d) => `${d.severity}: ${d.message}`)
      .join("\n")}`,
  );
  const captured = { text: "" };
  const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  instance.exports.main();
  return {
    line: parseChecksum(captured.text),
    live: instance.exports.__rho_live_objects(),
  };
}

describe("performance lab (lab/)", () => {
  it("records every kernel in the committed baseline", () => {
    for (const kernel of KERNELS) {
      assert.ok(baseline.kernels[kernel.name], `baseline.json has no entry for ${kernel.name}`);
    }
  });

  for (const kernel of KERNELS) {
    const entry = baseline.kernels[kernel.name];
    const golden = entry?.checksums?.small;

    it(`${kernel.name}: rho (small sizes) prints the golden checksum and leaks nothing`, async () => {
      const { line, live } = await runRhoSmall(kernel);
      assert.equal(line, golden);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
    });

    it(`${kernel.name}: javascript (small sizes) matches the golden checksum`, () => {
      const s = kernel.small;
      const value = {
        mandel: () => jsChecksum.mandel.checksum(s.width, s.height, s.max_iter),
        fir: () => jsChecksum.fir.checksum(s.samples),
        luma: () => jsChecksum.luma.checksum(s.width, s.height, s.frames),
        fnv: () => jsChecksum.fnv.checksum(s.bytes).toString(),
      }[kernel.name]();
      assert.equal(checksumString(value), golden);
    });

    it(`${kernel.name}: rust (small sizes) matches the golden checksum`, () => {
      assert.equal(checksumString(BigInt(rustChecksum[kernel.name](kernel.small))), golden);
    });

    it(`${kernel.name}: rho module stays within its size budget`, () => {
      const budget = Math.ceil((entry.bytes * 5) / 4);
      const compiled = compile(readRhoKernel(kernel.name));
      assert.equal(compiled.ok, true, `${kernel.name}.rho failed to compile`);
      assert.ok(
        compiled.wasm.length <= budget,
        `${kernel.name}: module is ${compiled.wasm.length} bytes, budget is ${budget} (baseline ${entry.bytes} x 1.25)`,
      );
    });
  }

  it("every lab kernel is registered in lab/common.mjs", () => {
    // A .rho file without a registry entry would silently miss its tests.
    for (const name of ["mandel", "fir", "luma", "fnv"]) {
      assert.equal(kernelByName(name).name, name);
    }
  });
});

// The compute kernels: fft, resize, json —
// two implementations per kernel, the committed record in
// `lab/results/compute-baseline.json`. Correctness only, like the block
// above: the checksum goldens and the module size budgets; no wall time is
// ever asserted (the walls live in the record, measured by
// `lab/compute-run.mjs` on a quiet machine).
const computeRecord = JSON.parse(
  readFileSync(fileURLToPath(new URL("../lab/results/compute-baseline.json", import.meta.url)), "utf8"),
);

async function runRhoComputeSmall(kernel) {
  const source = applySmallSizes(readRhoKernel(kernel.name), kernel);
  let compiled;
  let captured = { text: "" };
  if (kernel.name === "json") {
    const project = compileProject(source, stdCompileOptions());
    compiled = project.result;
    assert.equal(
      compiled.ok,
      true,
      `${kernel.name}.rho (small sizes) failed to compile:\n${compiled.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
    const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
      if (fd === 1) captured.text += chunk;
    });
    instance.exports.main();
    return {
      line: parseChecksum(captured.text),
      live: instance.exports.__rho_live_objects(),
    };
  }
  compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `${kernel.name}.rho (small sizes) failed to compile:\n${compiled.diagnostics
      .map((d) => `${d.severity}: ${d.message}`)
      .join("\n")}`,
  );
  const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  instance.exports.main();
  return {
    line: parseChecksum(captured.text),
    live: instance.exports.__rho_live_objects(),
  };
}

describe("performance lab compute kernels (lab/)", () => {
  it("records every compute kernel in the committed record", () => {
    for (const kernel of COMPUTE_KERNELS) {
      assert.ok(computeRecord.kernels[kernel.name], `compute-baseline.json has no entry for ${kernel.name}`);
    }
  });

  for (const kernel of COMPUTE_KERNELS) {
    const entry = computeRecord.kernels[kernel.name];
    const golden = entry?.checksums?.small;

    it(`${kernel.name}: rho (small sizes) prints the golden checksum and leaks nothing`, async () => {
      const { line, live } = await runRhoComputeSmall(kernel);
      assert.equal(line, golden);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
    });

    it(`${kernel.name}: javascript (small sizes) matches the golden checksum`, () => {
      const s = kernel.small;
      const value = {
        fft: () => jsComputeChecksum.fft(s.points),
        resize: () => jsComputeChecksum.resize(s.width, s.height),
        json: () => jsComputeChecksum.json(s.bytes_target),
      }[kernel.name]();
      assert.equal(checksumString(value), golden);
    });

    // The build-pair law (the fft kernel's cfg(simd)/cfg(not(simd)) arms):
    // a `features = []` build answers the same integer — the accelerated
    // and scalar arms are bit-identical by construction, and the pin holds
    // the pair to it (the census's checksum law names the same shape for
    // the measured rows).
    if (kernel.name === "fft") {
      it(`${kernel.name}: the features=[] build answers the golden checksum`, async () => {
        const source = applySmallSizes(readRhoKernel(kernel.name), kernel);
        const compiled = compile(source, { features: [] });
        assert.equal(
          compiled.ok,
          true,
          `${kernel.name}.rho (small sizes, features=[]) failed to compile:\n${compiled.diagnostics
            .map((d) => `${d.severity}: ${d.message}`)
            .join("\n")}`,
        );
        const captured = { text: "" };
        const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
          if (fd === 1) captured.text += chunk;
        });
        instance.exports.main();
        assert.equal(parseChecksum(captured.text), golden);
        assert.equal(instance.exports.__rho_live_objects(), 0);
      });
    }

    it(`${kernel.name}: rho module stays within its size budget`, () => {
      const budget = Math.ceil((entry.bytes * 5) / 4);
      const compiled =
        kernel.name === "json"
          ? compileProject(readRhoKernel(kernel.name), stdCompileOptions()).result
          : compile(readRhoKernel(kernel.name));
      assert.equal(compiled.ok, true, `${kernel.name}.rho failed to compile`);
      assert.ok(
        compiled.wasm.length <= budget,
        `${kernel.name}: module is ${compiled.wasm.length} bytes, budget is ${budget} (record ${entry.bytes} x 1.25)`,
      );
    });
  }

  it("every compute kernel is registered in lab/common.mjs", () => {
    for (const name of ["fft", "resize", "json"]) {
      assert.equal(computeKernelByName(name).name, name);
    }
  });
});

// The JavaScript compute twins, keyed like the rho side.
const jsCompute = {
  fft: await import("../lab/kernels/fft.mjs"),
  resize: await import("../lab/kernels/resize.mjs"),
  json: await import("../lab/kernels/json.mjs"),
};
const jsComputeChecksum = {
  fft: (n) => BigInt.asIntN(64, jsCompute.fft.checksum(n)),
  resize: (w, h) => BigInt(jsCompute.resize.checksum(w, h)),
  json: (bytes) => BigInt.asIntN(64, jsCompute.json.checksum(bytes)),
};
