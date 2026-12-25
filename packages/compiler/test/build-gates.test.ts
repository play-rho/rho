import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileProject, type EmitOptions } from "../src/index.js";

/**
 * The build feature gates: a build whose `features` list omits "simd"
 * rejects every SIMD builtin call at its site with a pointed E0213
 * diagnostic — the gate the compile PROFILE system sets (a
 * `[profiles.<name>] features = []` row, the `[build] features = []` key, or
 * a host's `build: { features: [] }`). The retired `simd = false` spelling
 * has no say: the manifest refuses the key and the API's type no longer
 * carries it. Four surfaces to gate, one law: the V128
 * arithmetic methods, the splats, and the window loads/stores over Array
 * and Bytes. The default (the SIMD tier available) compiles every one of
 * them, and the gate must not disturb any other build option's behavior.
 */

/** The four SIMD surfaces, each a one-call main. */
const SURFACES: { name: string; source: string }[] = [
  {
    name: "a V128 arithmetic method",
    source: `fn main() -> i32 { let v = 1.0f32.f32x4Splat(); let w = v.f32x4Add(v); if w.f32x4ExtractLane(0) == 2.0 { 0 } else { 1 } }`,
  },
  {
    name: "a splat constructor",
    source: `fn main() -> i32 { let v = 2i32.i32x4Splat(); 0 }`,
  },
  {
    name: "an Array window load",
    source: `fn main() -> i32 { let mut a: Array[f32] = Array.new(); a.push(1.0); let v = a.loadF32x4(0); 0 }`,
  },
  {
    name: "a Bytes window store",
    source: `fn main() -> i32 { let mut b = Bytes.new(); b.storeI32x4(0, 1i32.i32x4Splat()); 0 }`,
  },
];

describe("build gates: the SIMD tier off", () => {
  for (const surface of SURFACES) {
    it(`rejects ${surface.name} with the pointed E0213 diagnostic (features without simd)`, () => {
      const off = compile(surface.source, { build: { features: [] } });
      assert.equal(off.ok, false, "the gated build must fail");
      const diag = off.diagnostics.find((d) => d.code === "E0213");
      assert.ok(diag, `expected an E0213, got: ${off.diagnostics.map((d) => d.code).join(", ")}`);
      assert.match(diag.message, /SIMD method '.*' is disabled by this build/);
      assert.match(diag.message, /'features' list omits 'simd' rejects every SIMD builtin call/);
      assert.ok(diag.start > 0, "the diagnostic points into the source");
    });

    it(`ignores the retired simd boolean for ${surface.name} (the alias no longer gates)`, () => {
      // The alias is gone: the manifest refuses the spelling and the API's
      // option type no longer carries the field (pre-0.1.0 break). The cast
      // stands in for an untyped caller still spelling the retired key, and
      // the pin holds the runtime honest: the key must not turn the surface
      // off — the default (the SIMD tier available) applies, so the compile
      // succeeds.
      const legacy = compile(surface.source, {
        build: { simd: false } as unknown as EmitOptions,
      });
      assert.equal(
        legacy.ok,
        true,
        `the retired simd key must not gate the surface: ${legacy.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
      );
    });

    it(`compiles ${surface.name} with the default (the SIMD tier available)`, () => {
      const on = compile(surface.source);
      assert.equal(on.ok, true, `default compile failed: ${on.diagnostics.map((d) => d.message).join("; ")}`);
    });

    it(`compiles ${surface.name} with simd spelled explicitly`, () => {
      const on = compile(surface.source, { build: { features: ["simd"] } });
      assert.equal(on.ok, true, `explicit compile failed: ${on.diagnostics.map((d) => d.message).join("; ")}`);
    });
  }

  it("the project path gates too: an importer of a SIMD-using unit fails at the unit's call sites", () => {
    const lib = `pub fn dot(a: Array[f32], b: Array[f32]) -> f32 {\n  let mut acc = 0.0f32;\n  let v = a.loadF32x4Unchecked(0);\n  let w = b.loadF32x4Unchecked(0);\n  acc += v.f32x4ExtractLane(0);\n  acc += w.f32x4ExtractLane(0);\n  acc\n}\n`;
    const main = `import "lib";\nfn main() -> i32 { 0 }\n`;
    const off = compileProject(main, {
      resolve(path) {
        return path === "lib.rho" ? lib : null;
      },
      build: { features: [] },
    });
    assert.equal(off.result.ok, false, "the gated project must fail");
    const diag = off.result.diagnostics.find((d) => d.code === "E0213");
    assert.ok(diag, `expected an E0213, got: ${off.result.diagnostics.map((d) => d.code).join(", ")}`);
    // The call site lives in the imported unit, not the root file.
    assert.equal(diag.file, "lib.rho");
  });

  it("the gate composes with the other build options (memory shape rides along)", () => {
    const result = compile(`fn main() -> i32 { 0 }`, { build: { features: [], initialPages: 3 } });
    assert.equal(result.ok, true);
    assert.ok(result.wasm, "wasm emitted");
  });

  it("an unknown feature name is refused with the known set named", () => {
    // The compiler API's own law: a build never records a name the tier
    // table does not define. The refusal is a thrown compile error (the
    // emitter's option validation), not a diagnostic in source coordinates.
    assert.throws(
      () => compile(`fn main() -> i32 { 0 }`, { build: { features: ["warp-drive"] } }),
      /unknown build feature 'warp-drive'.*known features: simd, relaxed-simd, threads, tail-call, exception-handling, memory64, js-promise-integration/,
    );
  });
});

describe("build gates: the shared region's build contract (E0256)", () => {
  const SOURCE = `fn main() -> i32 { 0 }`;

  it("the manifest's reachable orphan answers as the E0256 diagnostic naming the cure", () => {
    // The manifest loader accepts `shared-region-bytes` without the
    // feature on purpose (a profile may layer the feature in), so this
    // shape reaches the compile — where it must be the build gate's
    // diagnostic, never an emit-time throw with a raw stack.
    const orphan = compile(SOURCE, { build: { sharedRegionBytes: 4096 } });
    assert.equal(orphan.ok, false, "the orphan build must fail");
    const diag = orphan.diagnostics.find((d) => d.code === "E0256");
    assert.ok(diag, `expected an E0256, got: ${orphan.diagnostics.map((d) => d.code).join(", ")}`);
    assert.match(diag.message, /shared region/);
    assert.match(diag.message, /add "threads" to the build's \[build\]\.features list, or drop shared-region-bytes/);
  });

  it("the project path answers the same diagnostic", () => {
    const orphan = compileProject(SOURCE, { path: "main.rho", resolve: () => null, build: { sharedRegionBytes: 16 } });
    assert.equal(orphan.result.ok, false, "the orphan project must fail");
    const diag = orphan.result.diagnostics.find((d) => d.code === "E0256");
    assert.ok(diag, `expected an E0256, got: ${orphan.result.diagnostics.map((d) => d.code).join(", ")}`);
  });

  it("the paired build compiles", () => {
    const paired = compile(SOURCE, { build: { features: ["threads"], sharedRegionBytes: 4096 } });
    assert.equal(paired.ok, true, `paired compile failed: ${paired.diagnostics.map((d) => d.message).join("; ")}`);
    assert.ok(paired.wasm, "wasm emitted");
  });

  it("a profile layering the feature in compiles (the shape the manifest loader keeps the door open for)", () => {
    const layered = compile(SOURCE, { build: { features: ["threads"], sharedRegionBytes: 8192 } });
    assert.equal(layered.ok, true);
  });

  it("the emitter's shape refusal stays as the direct-API backstop", () => {
    // The manifest loader refuses unaligned and tiny values itself, so no
    // host path reaches the emitter with one; the throw remains for a
    // direct API caller.
    assert.throws(
      () => compile(SOURCE, { build: { features: ["threads"], sharedRegionBytes: 12 } }),
      /8-aligned integer of at least 16 bytes/,
    );
  });
});

