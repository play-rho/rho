import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileProject, type EmitOptions } from "../src/index.js";

/**
 * The build feature gates: a build whose `features` list omits "simd"
 * rejects every SIMD builtin call at its site with a pointed E0318
 * diagnostic — the gate the compile PROFILE system sets (a
 * `[profiles.<name>] features = []` row, the `[build] features = []` key, or
 * a host's `build: { features: [] }`). The retired `simd = false` spelling
 * has no say: the manifest refuses the key and the API's type no longer
 * carries it. One law over every SIMD surface: the V128 arithmetic methods,
 * the splats, the window loads/stores over Array and Bytes, and the typed
 * lane-typed families whole — the associated splats, the family methods,
 * the builtin operators (binary, compound and unary), the conversions, the
 * bitcast bridges and the family-typed windows — each refusing BY NAME
 * through the same E0318; the family receivers' `bits()` bridge back — the
 * one direction whose method gate an off build still reaches — names the op
 * and the direction in its E0318 (`F32x4→V128 bitcast bridge`). The default
 * (the SIMD tier available) compiles
 * every one of them, and the gate must not disturb any other build option's
 * behavior.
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
    source: `fn main() -> i32 { let mut b = Bytes.new(); b.storeI32x4(0, 1i32.i32x4Splat().asI32x4()); 0 }`,
  },
];

describe("build gates: the SIMD tier off", () => {
  for (const surface of SURFACES) {
    it(`rejects ${surface.name} with the pointed E0318 diagnostic (features without simd)`, () => {
      const off = compile(surface.source, { build: { features: [] } });
      assert.equal(off.ok, false, "the gated build must fail");
      const diag = off.diagnostics.find((d) => d.code === "E0318");
      assert.ok(diag, `expected an E0318, got: ${off.diagnostics.map((d) => d.code).join(", ")}`);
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
    const diag = off.result.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag, `expected an E0318, got: ${off.result.diagnostics.map((d) => d.code).join(", ")}`);
    // The call site lives in the imported unit, not the root file.
    assert.equal(diag.file, "lib.rho");
  });

  it("the gate composes with the other build options (memory shape rides along)", () => {
    const result = compile(`fn main() -> i32 { 0 }`, { build: { features: [], initialPages: 3 } });
    assert.equal(result.ok, true);
    assert.ok(result.wasm, "wasm emitted");
  });

  // The typed SIMD surface (the lane-typed families — the design
  // lab/notes/typed-vectors.md records) answers to the same gate: every
  // producer and consumer of a family value — the associated splats, the
  // family methods, the builtin operators (the binary forms, their compound
  // `op=` forms and the unary neg), the conversions, the bitcast bridges
  // and the family-typed windows — refuses by name through E0318 in a
  // features=[] build. No surface silently emulates on an off build.
  // The sources take the family values as PARAMETERS (the type surface is
  // not gated — the producers are), so the E0318 each pin reads names THAT
  // surface, not a gated producer feeding it.
  // `clause` overrides the shared features-clause assert for the one shape
  // whose FIRST SIMD use is the type spelling itself (the receiver's
  // annotation): the type-spelling gate answers there, with its own
  // wording of the same omission.
  const TYPED_SURFACES: { name: string; source: string; message: RegExp; clause?: RegExp }[] = [
    {
      name: "an associated splat",
      source: `fn main() -> i32 { let v = F32x4.splat(1.0); 0 }`,
      message: /SIMD method 'F32x4\.splat' is disabled by this build/,
    },
    {
      name: "a family method",
      source: `fn probe(v: F32x4, w: F32x4) -> i32 { let r = v.add(w); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'add' is disabled by this build/,
    },
    {
      name: "a lane extract",
      source: `fn probe(v: F32x4) -> i32 { return v.lane(0) as i32; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'lane' is disabled by this build/,
    },
    {
      name: "a lane replace",
      source: `fn probe(v: F32x4, x: f32) -> i32 { let r = v.withLane(1, x); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'withLane' is disabled by this build/,
    },
    {
      name: "a binary operator",
      source: `fn probe(v: F32x4, w: F32x4) -> i32 { let r = v * w; return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD operator '\*' on 'F32x4' is disabled by this build/,
    },
    {
      name: "a shift operator",
      source: `fn probe(v: I32x4) -> i32 { let r = v << 1; return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD operator '<<' on 'I32x4' is disabled by this build/,
    },
    {
      name: "a compound operator",
      source: `fn probe(mut v: F32x4, w: F32x4) -> i32 { v += w; return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD operator '\+' on 'F32x4' is disabled by this build/,
    },
    {
      name: "a unary neg",
      source: `fn probe(v: F32x4) -> i32 { let r = -v; return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD operator '-' on 'F32x4' is disabled by this build/,
    },
    {
      name: "a conversion",
      source: `fn probe(fv: F32x4) -> i32 { let r = I32x4.truncSatF32x4S(fv); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'I32x4\.truncSatF32x4S' is disabled by this build/,
    },
    {
      name: "a narrow conversion's two sources",
      source: `fn probe(lo: I32x4, hi: I32x4) -> i32 { let r = I16x8.narrowI32x4S(lo, hi); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'I16x8\.narrowI32x4S' is disabled by this build/,
    },
    {
      name: "a bitcast bridge to a family",
      source: `fn probe(raw: V128) -> i32 { let r = raw.asF32x4(); return 0; }\nfn main() -> i32 { 0 }`,
      // The receiver's annotation is the first SIMD use in this shape, so
      // the type-spelling gate answers first (E0318, the same code the
      // method gates carry) — the type wording IS the named refusal here.
      message: /the SIMD vector type 'V128' is disabled by this build/,
      clause: /'features' list omits 'simd' rejects every use of the raw SIMD surface/,
    },
    {
      name: "the bitcast bridge back",
      source: `fn probe(v: F32x4) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the F32x4→V128 bitcast bridge/,
    },
    // The bridge back refuses BY FAMILY: the receiver's own type names the
    // direction the gate records, one pin per family so a new family's bits()
    // cannot land ungated.
    {
      name: "the bitcast bridge back on I32x4",
      source: `fn probe(v: I32x4) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the I32x4→V128 bitcast bridge/,
    },
    {
      name: "the bitcast bridge back on F64x2",
      source: `fn probe(v: F64x2) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the F64x2→V128 bitcast bridge/,
    },
    {
      name: "the bitcast bridge back on I64x2",
      source: `fn probe(v: I64x2) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the I64x2→V128 bitcast bridge/,
    },
    {
      name: "the bitcast bridge back on I16x8",
      source: `fn probe(v: I16x8) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the I16x8→V128 bitcast bridge/,
    },
    {
      name: "the bitcast bridge back on I8x16",
      source: `fn probe(v: I8x16) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the I8x16→V128 bitcast bridge/,
    },
    {
      // The compound-assign path rides the same gates as its parts: the
      // operator gate answers for `+=`, and the bridge inside the right-hand
      // side refuses under its own name (the F32x4→V128 direction recorded).
      name: "a compound assign whose right-hand side crosses a bridge",
      source: `fn probe(mut v: F32x4, w: F32x4) -> i32 { v += v.bits().asF32x4(); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'bits' is disabled by this build \(the F32x4→V128 bitcast bridge/,
    },
    {
      name: "a typed Array window load",
      source: `fn probe(a: Array[f32]) -> i32 { let r = a.loadF32x4(0); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'loadF32x4' is disabled by this build/,
    },
    {
      name: "a typed Bytes window store",
      source: `fn probe(mut b: Bytes, v: I8x16) -> i32 { b.storeI8x16(0, v); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'storeI8x16' is disabled by this build/,
    },
    {
      name: "an extended load",
      source: `fn probe(b: Bytes) -> i32 { let r = b.load8x8S(0); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'load8x8S' is disabled by this build/,
    },
    {
      name: "a shuffle",
      source: `fn probe(v: I8x16, w: I8x16) -> i32 { let r = v.shuffle(w, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'shuffle' is disabled by this build/,
    },
    {
      name: "a select",
      source: `fn probe(v: F32x4, w: F32x4) -> i32 { let r = v.select(w, v); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'select' is disabled by this build/,
    },
    // The per-family extension pins: one operator spelling and one method
    // call on families the earlier entries never name, so a new family
    // whose operator or method row misses the gate table trips the same
    // way the per-family bits pins do.
    {
      name: "an I64x2 operator use",
      source: `fn probe(v: I64x2, w: I64x2) -> i32 { let r = v + w; return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD operator '\+' on 'I64x2' is disabled by this build/,
    },
    {
      name: "an I8x16 method call",
      source: `fn probe(v: I8x16, w: I8x16) -> i32 { let r = v.add(w); return 0; }\nfn main() -> i32 { 0 }`,
      message: /SIMD method 'add' is disabled by this build/,
    },
  ];

  describe("the typed SIMD surface answers to the same gate", () => {
    for (const surface of TYPED_SURFACES) {
      it(`rejects ${surface.name} by name through E0318 (features without simd)`, () => {
        const off = compile(surface.source, { build: { features: [] } });
        assert.equal(off.ok, false, "the gated build must fail");
        const diag = off.diagnostics.find((d) => d.code === "E0318");
        assert.ok(diag, `expected an E0318, got: ${off.diagnostics.map((d) => d.code).join(", ")}`);
        assert.match(diag.message, surface.message);
        assert.match(diag.message, surface.clause ?? /'features' list omits 'simd' rejects every SIMD builtin call/);
      });

      it(`compiles ${surface.name} with the default and with simd spelled explicitly`, () => {
        for (const options of [undefined, { build: { features: ["simd"] } }]) {
          const on = compile(surface.source, options);
          assert.equal(
            on.ok,
            true,
            `compile failed under ${options === undefined ? "the default" : "features: [\"simd\"]"}: ${on.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
          );
        }
      });
    }

    // The as* direction, every family: a raw receiver can never EXIST on an
    // off build (the annotation is the raw use the type gate refuses before
    // any method is named), so each spelling's refusal carries the type
    // voice — the proof that no raw receiver slips past it. The bridge
    // branch behind them stays the defense in depth, its own E0318 naming
    // the op and the family (V128→Fam bitcast bridge) should a producer
    // ever escape its gate.
    const AS_BRIDGES = ["asF32x4", "asI32x4", "asF64x2", "asI64x2", "asI16x8", "asI8x16"] as const;
    const asBridgeSource = AS_BRIDGES.map(
      (bridge, i) => `fn probe${i}(raw: V128) -> i32 { let r = raw.${bridge}(); return 0; }`,
    ).join("\n") + "\nfn main() -> i32 { 0 }";
    it("refuses a bitcast bridge to every family by name through E0318 (features without simd)", () => {
      const off = compile(asBridgeSource, { build: { features: [] } });
      assert.equal(off.ok, false, "the gated build must fail");
      const diag = off.diagnostics.find((d) => d.code === "E0318");
      assert.ok(diag, `expected an E0318, got: ${off.diagnostics.map((d) => d.code).join(", ")}`);
      assert.match(diag.message, /the SIMD vector type 'V128' is disabled by this build/);
    });

    it("compiles a bitcast bridge to every family with the default and with simd spelled explicitly", () => {
      const sources = AS_BRIDGES.map(
        (bridge) => `fn probe(raw: V128) -> i32 { let r = raw.${bridge}(); return 0; }\nfn main() -> i32 { 0 }`,
      );
      for (const options of [undefined, { build: { features: ["simd"] } }]) {
        for (const source of sources) {
          const on = compile(source, options);
          assert.equal(
            on.ok,
            true,
            `compile failed under ${options === undefined ? "the default" : "features: [\"simd\"]"}: ${on.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
          );
        }
      }
    });

    it("compiles every bits bridge with the default and with simd spelled explicitly", () => {
      const FAMILIES = ["F32x4", "I32x4", "F64x2", "I64x2", "I16x8", "I8x16"] as const;
      const sources = FAMILIES.map(
        (family) => `fn probe(v: ${family}) -> i32 { let r = v.bits(); return 0; }\nfn main() -> i32 { 0 }`,
      );
      for (const options of [undefined, { build: { features: ["simd"] } }]) {
        for (const source of sources) {
          const on = compile(source, options);
          assert.equal(
            on.ok,
            true,
            `compile failed under ${options === undefined ? "the default" : "features: [\"simd\"]"}: ${on.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
          );
        }
      }
    });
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

describe("build gates: the shared region's build contract (E0323)", () => {
  const SOURCE = `fn main() -> i32 { 0 }`;

  it("the manifest's reachable orphan answers as the E0323 diagnostic naming the cure", () => {
    // The manifest loader accepts `shared-region-bytes` without the
    // feature on purpose (a profile may layer the feature in), so this
    // shape reaches the compile — where it must be the build gate's
    // diagnostic, never an emit-time throw with a raw stack.
    const orphan = compile(SOURCE, { build: { sharedRegionBytes: 4096 } });
    assert.equal(orphan.ok, false, "the orphan build must fail");
    const diag = orphan.diagnostics.find((d) => d.code === "E0323");
    assert.ok(diag, `expected an E0323, got: ${orphan.diagnostics.map((d) => d.code).join(", ")}`);
    assert.match(diag.message, /shared region/);
    assert.match(diag.message, /add "threads" to the build's \[build\]\.features list, or drop shared-region-bytes/);
  });

  it("the project path answers the same diagnostic", () => {
    const orphan = compileProject(SOURCE, { path: "main.rho", resolve: () => null, build: { sharedRegionBytes: 16 } });
    assert.equal(orphan.result.ok, false, "the orphan project must fail");
    const diag = orphan.result.diagnostics.find((d) => d.code === "E0323");
    assert.ok(diag, `expected an E0323, got: ${orphan.result.diagnostics.map((d) => d.code).join(", ")}`);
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

