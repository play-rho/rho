import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  missingWasmFeatures,
  readRhoAbi,
  RhoFeatureUnsupported,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  simdSupported,
  wasmFeatureProbe,
  WASM_FEATURES,
} from "../src/index.js";

/**
 * The wasm feature tiers: a module's `rho_abi` section records
 * the optional wasm features its code NEEDS — `simd` when the emitted bytes
 * carry v128, plus every reserved tier the build declared — and every host
 * probes the recorded names with `WebAssembly.validate` over one tiny
 * per-feature module before instantiating, refusing by name. The pins:
 *
 * - a baseline build records NOTHING (the acceptance: a module built with
 *   no `features` validates on an engine without SIMD, threads or tail
 *   calls — the empty set is what the glue probes);
 * - a SIMD-using program records exactly `["simd"]`, spelled or not;
 * - `features = []` is the portable fallback: the SIMD surface is refused
 *   at its call sites (E0300) — every raw builtin family, and the raw
 *   surface's own `V128` type spelling in any type position — and the
 *   scalar twin of the kernel builds baseline and runs. The off build IS
 *   the scalar build: an ordinary scalar program's bytes are identical to
 *   the default build's, and a vectorizable loop the default build rewrites
 *   stays scalar (no SIMD opcode byte, no recorded tier, the same answer).
 * - a reserved tier a build declares is recorded verbatim (the tier has no
 *   codegen yet — declaring it is a run-target statement, and the glue
 *   probes it);
 * - the probes: one tiny module per probeable tier, each validated by THIS
 *   engine (which carries every probeable tier), and the refusal path: a
 *   recorded name no probe can prove refuses the instantiation naming it.
 */

async function runMain(source: string, opts?: Parameters<typeof compile>[1]): Promise<string> {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  (instance.exports["main"] as () => number)();
  return out;
}

/** The SIMD kernel the fallback law twins below. */
const SIMD_KERNEL = `fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push(1.5);
    i += 1;
  }
  let v = xs.loadF32x4(0).bits();
  let w = v.f32x4Add(v);
  let sum = w.f32x4ExtractLane(0) + w.f32x4ExtractLane(1) + w.f32x4ExtractLane(2) + w.f32x4ExtractLane(3);
  let scaled = sum as i32;
  return scaled;
}
`;

/** The scalar twin: the same computation over the scalar surface. */
const SCALAR_TWIN = `fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push(1.5);
    i += 1;
  }
  let mut sum = 0.0f32;
  let mut j = 0;
  while j < 4 {
    sum += xs.get(j) + xs.get(j);
    j += 1;
  }
  let scaled = sum as i32;
  return scaled;
}
`;

describe("feature tiers: the section records what the module needs", () => {
  it("a baseline build records no features at all", () => {
    const result = compile(`fn main() -> i32 { 2 * 21 }`);
    assert.equal(result.ok, true);
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi, "the module carries a readable rho_abi section");
    assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
    assert.deepEqual(abi.features, [], "no v128 in the code, no tier declared: nothing recorded");
    // And the light walk the instantiate path uses reads the same names.
    assert.deepEqual(readRhoAbi(result.wasm!)!.features, []);
  });

  it("a SIMD-using program records [simd], spelled or not", () => {
    for (const opts of [undefined, { build: { features: ["simd"] } }]) {
      const result = compile(SIMD_KERNEL, opts);
      assert.equal(result.ok, true);
      const abi = readRhoAbi(result.wasm!);
      assert.ok(abi);
      assert.deepEqual(abi.features, ["simd"], "the v128 bytes are the module's need");
    }
  });

  it("a declared-but-unused simd tier records nothing; a declared reserved tier records itself", () => {
    // The section carries what the module NEEDS: `simd` in the list without
    // a single v128 byte is a no-op; a reserved tier is a declared run
    // target, recorded verbatim so every host probes for it.
    const result = compile(`fn main() -> i32 { 6 * 7 }`, { build: { features: ["simd", "threads"] } });
    assert.equal(result.ok, true);
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi);
    assert.deepEqual(abi.features, ["threads"]);
    // A name spelled twice is one declared tier (the recorded set dedupes;
    // the manifest refuses the duplicate spelling, the compiler options
    // accept it): a twice-spelled unused simd still records nothing.
    const twice = compile(`fn main() -> i32 { 6 * 7 }`, { build: { features: ["simd", "simd"] } });
    assert.equal(twice.ok, true);
    assert.deepEqual(readRhoAbi(twice.wasm!)!.features, []);
  });

  it("reserved tiers record in the canonical tier order; the per-byte tail-call tier records only when a byte went out", () => {
    const result = compile(`fn main() -> i32 { 0 }`, {
      build: { features: ["memory64", "tail-call", "threads", "relaxed-simd"] },
    });
    assert.equal(result.ok, true);
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi);
    // tail-call is a codegen tier now, and its shape is per-byte exactly
    // like simd's: a program with no eligible tail site records nothing
    // even when the build declares the tier — the emitted return_call is
    // the mark, and this module carries none.
    assert.deepEqual(abi.features, ["relaxed-simd", "threads", "memory64"]);
    assert.deepEqual(readRhoAbi(result.wasm!)!.features, abi.features, "the one reader's list");
    // A module whose code DOES carry a return_call records the tier.
    const tail = compile(`
fn even(n: i64) -> bool {
  if n == 0 { true } else { return odd(n - 1); }
}
fn odd(n: i64) -> bool {
  if n == 0 { false } else {
    let anchor = even(0);
    if n < 0 && anchor { return false; }
    return even(n - 1);
  }
}
fn main() -> i32 { if even(6) { 1 } else { 0 } }
`, { build: { features: ["memory64", "tail-call"] } });
    assert.equal(tail.ok, true);
    assert.deepEqual(
      readRhoAbi(tail.wasm!)!.features,
      ["tail-call", "memory64"],
      "the fired site records the tier (memory64 is a declared reserved tier and records itself), in canonical order",
    );
  });

  it("an unknown feature name is refused with the known set named", () => {
    assert.throws(
      () => compile(`fn main() -> i32 { 0 }`, { build: { features: ["bogus"] } }),
      /unknown build feature 'bogus' — known features: simd, relaxed-simd, threads, tail-call, exception-handling, memory64, js-promise-integration/,
    );
  });
});

describe("feature tiers: the fallback path", () => {
  it("features = [] refuses every SIMD surface at its call site (E0300)", () => {
    for (const source of [
      `fn main() -> i32 { let v = 1.0f32.f32x4Splat(); 0 }`,
      `fn main() -> i32 { let mut a: Array[f32] = Array.new(); a.push(1.0); let v = a.loadF32x4(0); 0 }`,
    ]) {
      const result = compile(source, { build: { features: [] } });
      assert.equal(result.ok, false, "the baseline build must refuse SIMD calls");
      assert.ok(result.diagnostics.some((d) => d.code === "E0300"), "the gate names E0300");
    }
  });

  it("features = [] refuses every raw builtin family by name (E0300): splats, V128 ops, the Array/Bytes/Slice windows", () => {
    // The whole raw builtin surface answers to one gate; every family's
    // entry point is refused with the same code naming the tier.
    const sources = [
      `fn main() -> i32 { let v = 1.0f32.f32x4Splat(); 0 }`,
      `fn main() -> i32 { let v = 2i32.i8x16Splat(); 0 }`,
      `fn main() -> i32 { let v = 1.0f32.f32x4Splat(); let w = v.f32x4Add(v); 0 }`,
      `fn main() -> i32 { let v = 1.0f32.f32x4Splat(); let x = v.f32x4ExtractLane(0); 0 }`,
      `fn main() -> i32 { let mut a: Array[f32] = Array.new(4, 0.0); let v = a.loadF32x4(0); 0 }`,
      `fn main() -> i32 { let mut a: Array[f32] = Array.new(4, 0.0); a.storeF32x4(0, 1.0f32.f32x4Splat()); 0 }`,
      `fn main() -> i32 { let mut b = Bytes.new(16); let v = b.loadF32x4(0); 0 }`,
      `fn main() -> i32 { let mut b = Bytes.new(16); b.storeI32x4(0, 1i32.i32x4Splat()); 0 }`,
      `fn main() -> i32 { let mut a: Array[f64] = Array.new(2, 0.0); let v = a[0..2].loadF64x2(0); 0 }`,
    ];
    for (const source of sources) {
      const result = compile(source, { build: { features: [] } });
      assert.equal(result.ok, false, `the off build must refuse: ${source}`);
      assert.ok(
        result.diagnostics.some((d) => d.code === "E0300"),
        `the gate must name E0300 for: ${source} — got ${JSON.stringify(result.diagnostics.map((d) => d.code))}`,
      );
    }
  });

  it("the V128 type spelling refuses by name (E0300) in the off build, in every type position", () => {
    // The raw surface's type is the surface: an accepted annotation would
    // put a v128 slot into the emitted module and record the tier the build
    // asked to omit. Every position the name can appear in refuses.
    const off = { build: { features: [] } };
    const sources = [
      `fn main() -> i32 { let v: V128; 0 }`,
      `fn f(v: V128) -> i32 { 0 } fn main() -> i32 { 0 }`,
      `fn f() -> V128 { unreachable("no") } fn main() -> i32 { 0 }`,
      `fn main() -> i32 { let f: (V128) -> i32 = fn(v: V128) -> i32 { 0 }; 0 }`,
    ];
    for (const source of sources) {
      const result = compile(source, off);
      assert.equal(result.ok, false, `the off build must refuse the V128 spelling: ${source}`);
      const gate = result.diagnostics.find((d) => d.code === "E0300");
      assert.ok(gate, `the gate must name E0300 for: ${source}`);
      assert.match(gate.message, /SIMD vector type 'V128'/, "the refusal names the type spelling");
    }
    // On the default build the same shapes compile (the surface is on), and
    // the reachable one's module honestly records the tier its bytes need.
    assert.equal(compile(`fn main() -> i32 { let v: V128; 0 }`).ok, true);
    const param = compile(`fn f(v: V128) -> i32 { 0 } fn main() -> i32 { 0 }`);
    assert.equal(param.ok, true);
    assert.deepEqual(readRhoAbi(param.wasm!)!.features, [], "the uncalled fn's v128 never reaches the module");
    const local = compile(`fn main() -> i32 { let v: V128; 0 }`);
    assert.deepEqual(readRhoAbi(local.wasm!)!.features, ["simd"], "the reachable v128 local is a real need");
  });

  it("the scalar twin of a SIMD kernel builds baseline and runs to the same value", async () => {
    const simdOut = await runMain(SIMD_KERNEL);
    const twinOut = await runMain(SCALAR_TWIN, { build: { features: [] } });
    assert.equal(simdOut, twinOut, "the portable path answers what the SIMD path answers");
    const abi = readRhoAbi(compile(SCALAR_TWIN, { build: { features: [] } }).wasm!);
    assert.ok(abi);
    assert.deepEqual(abi.features, [], "the fallback module stays on the baseline");
  });

  it("the kernel's module validates on this engine and its recorded needs are provable", async () => {
    const result = compile(SIMD_KERNEL);
    assert.equal(result.ok, true);
    const recorded = readRhoAbi(result.wasm!)!.features;
    assert.deepEqual(missingWasmFeatures(recorded), [], "this engine carries everything the module records");
    await runMain(SIMD_KERNEL); // the recorded-features probe path admits it
  });
});

describe("feature tiers: the off build is the scalar build", () => {
  /**
   * The element-wise zip the vectorizer rewrites on a default build (the
   * vec pass's qualifying shape: a len-bound counting loop over same-sized
   * local builds, a pure element-wise body). The default build's bytes
   * carry the windowed main loop; the off build's must carry no v128 byte
   * at all — the vectorizer is inert when the surface is off.
   */
  const VECTORIZABLE = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut b: Array[f32] = Array.new(64, 0.0);
  let mut c: Array[f32] = Array.new(64, 0.0);
  let mut i = 0;
  while i < 64 {
    a.set(i, (i as f32) + 1.0);
    b.set(i, (i as f32) * 2.0);
    i += 1;
  }
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  let mut k = 0;
  while k < 4 {
    print(c.get(k));
    k += 1;
  }
  0
}`;

  /** Whether any byte of the module is the SIMD opcode prefix (0xFD). */
  const carriesSimdByte = (wasm: Uint8Array): boolean => wasm.includes(0xfd);
  /** Whether the lowered IR uses any v128 lane type or instruction — the
   * structural form of the off-build law (a raw 0xFD byte can appear inside
   * an instruction's immediate without being a SIMD opcode). */
  const carriesV128 = (ir: NonNullable<ReturnType<typeof compile>["ir"]>): boolean => {
    for (const fn of ir.funcs) {
      if (fn.locals.some((l) => l.wasm === "v128")) return true;
      const stack = [fn.body];
      while (stack.length > 0) {
        for (const ins of stack.pop()!) {
          const rec = ins as unknown as Record<string, unknown>;
          if (rec.wasm === "v128" || rec.lanes !== undefined) return true;
          if (ins.k === "if") stack.push(ins.then, ins.else);
          else if (ins.k === "while") stack.push(ins.condInstrs, ins.body);
          else if (ins.k === "switch") stack.push(...ins.cases.map((c) => c.body), ins.fallback);
          else if (ins.k === "blockScope") stack.push(ins.body);
        }
      }
    }
    return false;
  };

  it("an ordinary scalar program compiles byte-identically under features = [] and records nothing", () => {
    // The features list is a gate, not a codegen input: a program that
    // touches no gated surface and gives the vectorizer nothing to rewrite
    // produces the same bytes either way, and the module stays baseline.
    const program = `fn main() -> i32 {
  let mut sum = 0;
  let mut i = 0;
  while i < 10 {
    sum += i * i;
    i += 1;
  }
  print(sum);
  sum
}`;
    const plain = compile(program);
    const off = compile(program, { build: { features: [] } });
    const explicit = compile(program, { build: { features: ["simd"] } });
    assert.equal(plain.ok && off.ok && explicit.ok, true);
    assert.deepEqual(off.wasm, plain.wasm, "features = [] is byte-identical to the default build");
    assert.deepEqual(explicit.wasm, plain.wasm, "spelling the default explicitly changes nothing");
    for (const r of [plain, off, explicit]) {
      assert.deepEqual(readRhoAbi(r.wasm!)!.features, [], "the scalar module records no tier");
    }
  });

  it("a vectorizable loop stays scalar in the off build: no v128, no recorded tier, the same answer", async () => {
    const vectorized = compile(VECTORIZABLE);
    const scalar = compile(VECTORIZABLE, { build: { features: [] } });
    assert.equal(vectorized.ok && scalar.ok, true);
    // On the default build the rewrite fired (the module needs the tier);
    // on the off build the same source is byte-for-byte scalar.
    assert.deepEqual(readRhoAbi(vectorized.wasm!)!.features, ["simd"], "the default build vectorizes");
    assert.ok(carriesSimdByte(vectorized.wasm!), "the vectorized module carries the SIMD opcode prefix");
    assert.deepEqual(readRhoAbi(scalar.wasm!)!.features, [], "the off build records no tier");
    assert.equal(carriesV128(vectorized.ir!), true, "the vectorized IR carries v128 lanes");
    assert.equal(carriesV128(scalar.ir!), false, "the off build's IR carries no v128 lane type or instruction");
    assert.notDeepEqual(scalar.wasm, vectorized.wasm, "the two builds differ exactly where the vectorizer fired");
    // And the scalar module answers what the vectorized one answers.
    const runOff = await runMain(VECTORIZABLE, { build: { features: [] } });
    const runOn = await runMain(VECTORIZABLE);
    assert.equal(runOff, runOn, "the scalar build computes what the vectorized build computes");
  });
});

describe("feature tiers: the probes and the refusal", () => {
  it("every probeable tier validates on THIS engine, and the probe table is complete", () => {
    // This engine (like every fast-suite engine) implements the six
    // probeable tiers; a tier it lacks skips cleanly below. The table
    // carries a row for every canonical name — the value may be undefined
    // (the import-shaped reserved tiers) but the KEY exists for each.
    const probeNames = WASM_FEATURES.filter((f) => wasmFeatureProbe(f) !== undefined);
    assert.deepEqual(
      probeNames,
      ["simd", "relaxed-simd", "threads", "tail-call", "exception-handling", "memory64"],
      "the six validate-probeable tiers",
    );
    if (!simdSupported()) return; // a v128-less engine skips the true pins
    for (const name of probeNames) {
      assert.equal(WebAssembly.validate(wasmFeatureProbe(name)!), true, `${name}'s probe validates here`);
    }
  });

  it("the probes are discriminating shapes: simd needs v128, threads shared memory + atomics", () => {
    // Byte-level honesty: each probe is a complete wasm module (magic +
    // version + a body carrying exactly the feature's minimum shape).
    const simd = wasmFeatureProbe("simd")!;
    assert.equal(simd[0], 0x00, "wasm magic starts the probe");
    assert.ok(simd.includes(0xfd), "the simd probe carries the 0xFD opcode space");
    const threads = wasmFeatureProbe("threads")!;
    assert.ok(threads.includes(0x03), "the threads probe's memory limits carry the shared flag");
    assert.ok(threads.includes(0xfe), "the threads probe carries an atomic opcode");
  });

  it("missingWasmFeatures answers the engine's truth for the known set", () => {
    // On an engine carrying every probeable tier nothing is missing; on a
    // weaker engine the answer names exactly what it lacks. Either way the
    // unknown name is always missing — a newer producer's tier.
    const answer = missingWasmFeatures([...WASM_FEATURES]);
    for (const name of WASM_FEATURES) {
      const probe = wasmFeatureProbe(name);
      if (probe !== undefined) {
        const engineHasIt = WebAssembly.validate(probe);
        assert.equal(answer.includes(name), !engineHasIt, `${name} rides the engine's validate answer`);
      } else {
        assert.equal(answer.includes(name), false, "the probe-less tier is never refused as missing");
      }
    }
  });

  it("a recorded name with no probe passes; an unknown recorded name is missing", () => {
    assert.deepEqual(
      missingWasmFeatures(["js-promise-integration"]),
      [],
      "the import-shaped tier has no probe: the engine answers at instantiate",
    );
    assert.deepEqual(
      missingWasmFeatures(["warp-drive"]),
      ["warp-drive"],
      "a name this host does not know is refused, the same law an ABI version mismatch follows",
    );
  });

  it("instantiateRho refuses a module recording an unprovable feature, naming it", async () => {
    const result = compile(`fn main() -> i32 { 6 * 7 }`);
    assert.equal(result.ok, true);
    // Hand-patch the recorded feature set from [] to a name no engine can
    // prove — the refusal path needs no real SIMD-less engine this way.
    const patchedBytes = patchRecordedFeatures(result.wasm!, ["warp-drive"]);
    await assert.rejects(
      () => instantiateRho(patchedBytes),
      (err: unknown) => {
        assert.ok(err instanceof RhoFeatureUnsupported, "the refusal carries the feature error type");
        assert.deepEqual((err as RhoFeatureUnsupported).missing, ["warp-drive"]);
        assert.match((err as Error).message, /'warp-drive'/);
        assert.match((err as Error).message, /this WebAssembly engine cannot run the compiled module/);
        return true;
      },
    );
  });

  it("instantiateRho refuses two missing tiers, naming both", async () => {
    const result = compile(`fn main() -> i32 { 0 }`);
    const patchedBytes = patchRecordedFeatures(result.wasm!, ["ghost-tier", "warp-drive"]);
    await assert.rejects(
      () => instantiateRho(patchedBytes),
      (err: unknown) => {
        assert.ok(err instanceof RhoFeatureUnsupported);
        assert.deepEqual((err as RhoFeatureUnsupported).missing, ["ghost-tier", "warp-drive"]);
        assert.match((err as Error).message, /'ghost-tier', 'warp-drive'/, "both names, in order");
        return true;
      },
    );
  });

  it("a module recording only provable features instantiates", async () => {
    const result = compile(SIMD_KERNEL, { build: { features: ["simd", "threads"] } });
    assert.equal(result.ok, true);
    const recorded = readRhoAbi(result.wasm!)!.features;
    assert.deepEqual(recorded, ["simd", "threads"]);
    // Engine-dependent admission: on an engine that cannot prove a recorded
    // tier the probe path refuses instead — pinned by the unprovable-name
    // tests above, so this leg simply skips there.
    if (missingWasmFeatures(recorded).length > 0) return;
    await runMain(SIMD_KERNEL, { build: { features: ["simd", "threads"] } });
  });
});

/**
 * Rewrite a compiled module's recorded feature set to `features`, walking
 * the section headers the way `readRhoAbi` does and rebuilding the
 * `rho_abi` payload's feature block. The tool the refusal pins use to get a
 * module whose features the engine cannot prove — no real SIMD-less engine
 * is needed to exercise the refusal path.
 */
function patchRecordedFeatures(wasm: Uint8Array, features: string[]): Uint8Array<ArrayBuffer> {
  const u32At = (p: number): { value: number; next: number } => {
    let result = 0;
    let shift = 0;
    let q = p;
    for (;;) {
      const byte = wasm[q++]!;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return { value: result, next: q };
    }
  };
  let p = 8;
  for (;;) {
    const sectionStart = p;
    const id = wasm[p++]!;
    const size = u32At(p);
    const bodyStart = size.next;
    const bodyEnd = bodyStart + size.value;
    if (id !== 0) {
      p = bodyEnd;
      continue;
    }
    const nameLen = u32At(size.next);
    const nameText = String.fromCharCode(...wasm.slice(nameLen.next, nameLen.next + nameLen.value));
    if (nameText !== "rho_abi") {
      p = bodyEnd;
      continue;
    }
    // Section found: the payload spans [nameEnd, bodyEnd). Walk the
    // grammar: the 8-byte prologue, then [kindByte|mu][fixed u32 len]
    // records, until the features record (kind 2). Rebuild that one
    // record's payload (a u32 count and that many names) and splice the
    // whole record back with its new fixed-width length.
    const nameEnd = nameLen.next + nameLen.value;
    const leb = (value: number): number[] => {
      const out: number[] = [];
      let v = value;
      for (;;) {
        const byte = v & 0x7f;
        v >>>= 7;
        out.push(v === 0 ? byte : byte | 0x80);
        if (v === 0) return out;
      }
    };
    const nameBytes = (text: string): number[] => [text.length, ...[...text].map((c) => c.charCodeAt(0))];
    const newFeaturesPayload: number[] = [...leb(features.length)];
    for (const f of features) newFeaturesPayload.push(...nameBytes(f));
    const newFeaturesRecord = [
      2 | 0x80,
      ...[newFeaturesPayload.length & 0xff, (newFeaturesPayload.length >>> 8) & 0xff, (newFeaturesPayload.length >>> 16) & 0xff, (newFeaturesPayload.length >>> 24) & 0xff],
      ...newFeaturesPayload,
    ];
    let q = nameEnd + 8; // the prologue
    let featuresStart = -1;
    let featuresEnd = -1;
    while (q < bodyEnd) {
      const recordStart = q;
      const kindByte = wasm[q++]!;
      const length = (wasm[q]! | (wasm[q + 1]! << 8) | (wasm[q + 2]! << 16) | (wasm[q + 3]! << 24)) >>> 0;
      q += 4;
      const recordEnd = q + length;
      if ((kindByte & 0x7f) === 2) {
        featuresStart = recordStart;
        featuresEnd = recordEnd;
        break;
      }
      q = recordEnd;
    }
    if (featuresStart < 0) throw new Error("patchRecordedFeatures: no features record");
    // The section's new body: everything before the features record, the
    // rebuilt record, everything after it — inside the same body bounds.
    const newBody = [
      ...wasm.slice(bodyStart, featuresStart),
      ...newFeaturesRecord,
      ...wasm.slice(featuresEnd, bodyEnd),
    ];
    // The section's size LEB covers name + body; its byte length moved, so
    // the header is rebuilt around the new length.
    const out2 = [
      ...wasm.slice(0, sectionStart + 1),
      ...leb(newBody.length),
      ...newBody,
      ...wasm.slice(bodyEnd),
    ];
    return new Uint8Array(out2);
  }
}
