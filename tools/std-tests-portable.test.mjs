// The SIMD-off tier's std leg: std's SIMD-twin drivers compiled AND run
// under `features: []`. std/src/simd.rho states the law — "the scalar
// spelling stays the baseline a `features = []` build runs" — and until
// this file no std suite ever selected that build (the runners pass no
// features option), so the units' baseline arms were shipped code the std
// tier never executed. The capabilities page's law file
// (tools/capabilities.test.mjs) runs its arm-agreement probes; this file
// is the std-suite home for the same coverage, on the std tests' own
// runner pattern.
//
// Two laws live here:
//
// - THE TWINS' EXACTNESS (dsp_simd_api.rho, audio_simd_api.rho,
//   yuv_simd_api.rho): the drivers' units (audio/dsp's convolve,
//   audio/audio's resample, graphics/image's yuv converts) ship the
//   accelerated/baseline kernel pairs, and each driver's in-code std/test
//   checks pin every answer against the naive in-driver reference — the
//   exact values recorded in the source. The default-build legs
//   (std-tests-media, std-tests-graphics2) hold those pins under the
//   accelerated arm; the `features: []` run against the SAME pins is the
//   law's exactness proof for the baseline arm. Both arms run here and
//   the runs' stdout and exit codes must agree — a drift prints the
//   failing arm's std/test report straight into the assertion diff.
//
// - THE SIMD TRIO'S GATE LAW (std/src/simd.rho, std/simd/raw.rho,
//   std/simd/typed.rho): the three modules are wholly `#[cfg(simd)]`
//   surfaces — every wrapper in both submodules, no baseline twin — so
//   under `features = []` they compile to EMPTY modules, by law: importing
//   any of the three stays clean, retains no FEATURE in the abi, and
//   instantiates from the empty import object, while a use refuses by name
//   (the raw mnemonic through E0225 naming the #[cfg(simd)] declaration,
//   the family type spelling through E0318 naming the disabled 'simd'
//   feature). simd_raw_api.rho and simd_typed_api.rho therefore have no
//   `features: []` run — their wrapper inventory (every column 1, checked
//   per lane against the hand-built scalar twins) is pinned under the
//   default build by std-tests-fmt-parse; under the baseline build the
//   drivers themselves are the refusal this leg pins.

import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compileProject,
  instantiateRho,
  readRhoAbi,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { gatedDescribe, root, testsDir } from "./std-test-shared.mjs";

// The std-resolving compile the std tests spell, with the capability
// probes' build option (tools/capabilities.test.mjs is the established
// features spelling): `undefined` = the default build, `{ features: [] }` =
// the SIMD-off baseline. Like the shared runners, the compile goes through
// the real pipeline — a driver's routed imports resolve exactly the way a
// manifest project's do — and the run instantiates from the empty import
// object, exactly like suiteDriver.
const resolveStd = diskResolver();
const stdScopes = [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }];

function compileDriver(name, build) {
  const source = readFileSync(join(testsDir, name), "utf8");
  const opts = {
    path: join(testsDir, name),
    resolve: resolveStd,
    scopes: stdScopes,
  };
  if (build !== undefined) opts.build = build;
  const project = compileProject(source, opts);
  assert.equal(
    project.result.ok,
    true,
    `${name} must compile under ${build === undefined ? "the default build" : "features = []"}:\n${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  return { source, project };
}

// The std/test suite drivers' shape (rc 0 only when every check passed),
// with the abi's FEATURE record read off the wasm.
async function runSuiteDriver(name, build) {
  const { project } = compileDriver(name, build);
  let stdout = "";
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk) => {
    stdout += chunk;
  });
  const rc = Number(instance.exports.main());
  const live = Number(instance.exports.__rho_live_objects());
  return { rc, live, stdout, abi: readRhoAbi(project.result.wasm).features };
}

const SIMD_TWIN_DRIVERS = ["dsp_simd_api.rho", "audio_simd_api.rho", "yuv_simd_api.rho"];

// The scalar specials' drivers: std/complex's own suites hold the
// special-value laws (NaN poisoning, the ±inf walk, Smith's scaling
// bands, the signed zeros, the unordered equality) in code, and neither
// std/complex nor std/math carries a `#[cfg(simd)]` surface — so the
// same pins must hold under both builds, and both builds must record no
// FEATURE (a recorded FEATURE here would mean the driver's units grew a
// gated arm, and the baseline run below would then be the accelerated
// arm's parity proof the day that lands).
const SCALAR_SPECIALS_DRIVERS = ["complex_api.rho", "complex_specials.rho"];

gatedDescribe("std portable: the scalar specials' drivers under features = []", () => {
  for (const name of SCALAR_SPECIALS_DRIVERS) {
    it(`${name}: every check passes on both build arms against the same pins`, async () => {
      const on = await runSuiteDriver(name, undefined);
      const off = await runSuiteDriver(name, { features: [] });
      assert.deepEqual(on.abi, [], "the scalar surface imports no gated unit: no FEATURE on the default build");
      assert.deepEqual(off.abi, [], "the no-features build records no FEATURE");
      assert.equal(
        on.rc,
        0,
        `${name}: test.exitCode must be 0 under the default build — a check failed:\n${on.stdout}`,
      );
      assert.equal(
        off.rc,
        0,
        `${name}: test.exitCode must be 0 under features = [] — a baseline-arm check failed against the same pinned values:\n${off.stdout}`,
      );
      assert.equal(on.live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(off.live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        off.stdout,
        on.stdout,
        `${name} must answer identically under both builds (a drift prints the failing arm's std/test report)`,
      );
    });
  }
});

gatedDescribe("std portable: the SIMD twins' drivers under features = []", () => {
  for (const name of SIMD_TWIN_DRIVERS) {
    it(`${name}: every check passes on the baseline arm against the same pins, and both arms answer identically`, async () => {
      const on = await runSuiteDriver(name, undefined);
      const off = await runSuiteDriver(name, { features: [] });
      // The arms are genuinely different shapes: the default build records
      // the accelerated tier, the no-features build records no FEATURE.
      assert.deepEqual(on.abi, ["simd"], "the default build records the accelerated tier");
      assert.deepEqual(off.abi, [], "the no-features build records no FEATURE");
      assert.equal(
        on.rc,
        0,
        `${name}: test.exitCode must be 0 under the default build — a check failed:\n${on.stdout}`,
      );
      assert.equal(
        off.rc,
        0,
        `${name}: test.exitCode must be 0 under features = [] — a baseline-arm check failed against the same pinned values:\n${off.stdout}`,
      );
      assert.equal(on.live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(off.live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        off.stdout,
        on.stdout,
        `${name} must answer identically under both builds (a drift prints the failing arm's std/test report)`,
      );
    });
  }
});

// The gate probes: one source per probe file, compiled through the same
// std-resolving pipeline. The probe path is a tools-side name so the
// routed std imports answer through the catalog, not a physical std/
// climb.
const PROBE_PATH = (name) => join(root, "tools", name);

function compileProbe(source, probeName, build) {
  const opts = {
    path: PROBE_PATH(probeName),
    resolve: resolveStd,
    scopes: stdScopes,
  };
  if (build !== undefined) opts.build = build;
  return compileProject(source, opts);
}

gatedDescribe("std portable: the simd trio's gate law under features = []", () => {
  it("importing all three modules stays clean under features = [], retains no FEATURE, and instantiates from {}", async () => {
    const project = compileProbe(
      `import "std/simd";\nimport "std/simd/raw";\nimport "std/simd/typed";\n\nfn main() -> i32 {\n  0\n}\n`,
      "simdoff-gate-clean.rho",
      { features: [] },
    );
    assert.equal(project.result.ok, true, project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(
      project.result.diagnostics.length,
      0,
      "the empty-module law: the gated imports answer no diagnostic",
    );
    assert.deepEqual(readRhoAbi(project.result.wasm).features, []);
    const instance = await instantiateRho(project.result.wasm.slice(), () => {});
    assert.ok(instance.exports.memory, "instantiated from the empty import object");
    assert.equal(Number(instance.exports.main()), 0);
  });

  it("a raw mnemonic use refuses through the gate (E0225 naming the #[cfg(simd)] declaration)", () => {
    const project = compileProbe(
      `import "std/simd/raw";\n\nfn main() -> i32 {\n  let v = raw.f32x4Splat(1.0);\n  0\n}\n`,
      "simdoff-gate-raw.rho",
      { features: [] },
    );
    assert.equal(project.result.ok, false, "the gated use must refuse");
    const codes = project.result.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("E0225"), `expected E0225 among ${codes.join(", ")}`);
    assert.match(
      project.result.diagnostics.map((d) => d.message).join("\n"),
      /#\[cfg\(simd\)\]/,
      "the refusal must name the #[cfg(simd)] declaration",
    );
  });

  it("a family type spelling refuses through the gate (E0318 naming the disabled simd feature)", () => {
    const project = compileProbe(
      `import "std/simd/typed";\n\nfn main() -> i32 {\n  let v = F32x4.splat(1.0);\n  0\n}\n`,
      "simdoff-gate-typed.rho",
      { features: [] },
    );
    assert.equal(project.result.ok, false, "the gated use must refuse");
    const codes = project.result.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("E0318"), `expected E0318 among ${codes.join(", ")}`);
  });

  it("the same spellings compile under the default build, and the abi records the tier", () => {
    const raw = compileProbe(
      `import "std/simd/raw";\n\nfn main() -> i32 {\n  let v = raw.f32x4Splat(1.0);\n  0\n}\n`,
      "simdoff-gate-raw.rho",
      undefined,
    );
    assert.equal(raw.result.ok, true, raw.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.deepEqual(readRhoAbi(raw.result.wasm).features, ["simd"]);
    const typed = compileProbe(
      `import "std/simd/typed";\n\nfn main() -> i32 {\n  let v = F32x4.splat(1.0);\n  0\n}\n`,
      "simdoff-gate-typed.rho",
      undefined,
    );
    assert.equal(typed.result.ok, true, typed.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.deepEqual(readRhoAbi(typed.result.wasm).features, ["simd"]);
  });
});
