import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  compileProject,
  format,
  instantiateRho,
  simdSupported,
  simdSupported as simdSupportedProbe,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
  trapState,
} from "../src/index.js";

/**
 * The V128 surface, end to end: the type name, the refusal list (every
 * placement that would put a SIMD vector on the heap or across the host
 * boundary is a LOUD diagnostic, never a miscompile), the 1:1 lowering of
 * the arithmetic/splat/extract methods to wasm SIMD opcodes (pinned by
 * executing compiled modules in this engine), the window loads/stores over
 * Array[f32]/Array[i32]/Bytes (bounds law + trap parity + range-analysis
 * elision), the std/simd/raw one-liner wrappers inlining to zero calls, and
 * the leak law (a V128 is not a heap object).
 */

/** Compile, run main, return { stdout, liveObjects, result }. */
async function runMain(
  source: string,
): Promise<{ stdout: string; live: number; ok: boolean; diags: string[] }> {
  const result = compile(source);
  if (!result.ok) {
    return { stdout: "", live: -1, ok: false, diags: result.diagnostics.map((d) => d.message) };
  }
  let stdout = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    stdout += chunk;
  });
  (instance.exports["main"] as () => unknown)();
  return { stdout, live: (instance.exports["__rho_live_objects"] as () => number)(), ok: true, diags: [] };
}

/** Compile and read the trap record left behind. */
async function trapRecord(
  source: string,
): Promise<{ kind: number; index: number; indexSigned: number; length: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getUint32(TRAP_RECORD_ADDR + 4, true),
    indexSigned: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
  };
}

describe("engine SIMD support", () => {
  it("the probe module validates on this engine (the tests below need it)", () => {
    assert.equal(simdSupportedProbe(), true);
    assert.equal(simdSupported(), true);
  });
});

describe("V128 type", () => {
  it("parses and checks in locals, parameters, returns and fn types", () => {
    const result = check(`
      fn pass(v: V128) -> V128 {
        return v;
      }
      fn main() -> i32 {
        let v: V128 = (1.0f32).f32x4Splat();
        let w: V128 = pass(v);
        let f: (V128) -> V128 = pass;
        return if w.f32x4ExtractLane(0) == 1.0 { 1 } else { 0 };
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  });

  it("refuses a lowercase v128 spelling (the surface name is V128 only)", () => {
    const result = check("fn main() -> i32 { let v: v128 = 0; return 0; }");
    assert.equal(result.ok, false);
  });

  it("carries the field placements; the reference-sized slots keep their refusals", () => {
    // The layout widening: a struct field, an Array element (the stride-16
    // group family), an enum payload, a tuple element and an array literal
    // all embed a V128 now — the run pins live in simd-typed.test.ts (the
    // typed surface's own table) and value-structs.test.ts. The refusals
    // that remain keep the same family code (E0220, the type-placement
    // family the raise site passes explicitly) — the exact code/text pairs
    // are load-bearing for tooling that matches on either.
    const compiles: string[] = [
      "fn main() -> i32 { let a: Array[V128] = Array.new(); return 0; }",
      "struct S { v: V128 }\nfn main() -> i32 { return 0; }",
      "enum E { V(V128) }\nfn main() -> i32 { return 0; }",
      "fn main() -> i32 { let t: (V128, i32) = ((0.0f32).f32x4Splat(), 1); return 0; }",
      "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let a = [v, v]; return 0; }",
    ];
    for (const src of compiles) {
      const result = check(src);
      assert.equal(result.ok, true, `expected compile: ${src} — got ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`);
    }
    const cases: [string, RegExp, string][] = [
      ["fn main() -> i32 { let m: Map[V128, i32] = Map.new(); return 0; }", /keys cannot hold V128/, "E0220"],
      ["fn main() -> i32 { let m: Map[i32, V128] = Map.new(); return 0; }", /values cannot hold V128/, "E0220"],
      ["fn main() -> i32 { let s: Set[V128] = Set.new(); return 0; }", /Set\[V128\] elements/, "E0220"],
      [
        "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let m = {0: v}; return 0; }",
        /map literal 'V128' value/,
        "E0220",
      ],
    ];
    for (const [src, pattern, code] of cases) {
      const result = check(src);
      assert.equal(result.ok, false, `expected refusal: ${src}`);
      assert.match(result.diagnostics[0]!.message, pattern);
      assert.equal(result.diagnostics[0]!.code, code, `expected code ${code}: ${src}`);
    }
  });

  it("a capture rides the env object (value and boxed cell alike)", async () => {
    // The layout widening: the capture span packs the 16-byte word, value
    // captures and `let mut` cell captures alike.
    const value = await runMain(
      'fn main() -> i32 { let v = (2.0f32).f32x4Splat(); let f = fn() -> f32 { return v.f32x4ExtractLane(0); }; print(f()); return 0; }',
    );
    assert.equal(value.ok, true, value.diags.join("; "));
    assert.equal(value.stdout, "2.0");
    assert.equal(value.live, 0, "the capture allocates only the closure object");
    const cell = await runMain(
      'fn main() -> i32 { let mut v = (3.0f32).f32x4Splat(); let w = (1.0f32).f32x4Splat(); let f = fn() -> f32 { v = v.f32x4Add(w); return v.f32x4ExtractLane(0); }; print(f()); print(f()); return 0; }',
    );
    assert.equal(cell.ok, true, cell.diags.join("; "));
    assert.equal(cell.stdout, "4.05.0");
    assert.equal(cell.live, 0);
  });

  it("refuses the host boundary: extern parameters, extern results, pub exports", () => {
    const externParam = check(`extern "env" fn take(v: V128) -> unit;\nfn main() -> i32 { return 0; }`);
    assert.equal(externParam.ok, false);
    assert.match(externParam.diagnostics[0]!.message, /V128 parameter/);
    assert.equal(externParam.diagnostics[0]!.code, "E0301", "the extern boundary family");

    const externResult = check(`extern "env" fn give() -> V128;\nfn main() -> i32 { return 0; }`);
    assert.equal(externResult.ok, false);
    assert.match(externResult.diagnostics[0]!.message, /returns V128/);
    assert.equal(externResult.diagnostics[0]!.code, "E0301", "the extern boundary family");

    const pubExport = check(
      "pub fn kern(v: V128) -> V128 { return v; }\nfn main() -> i32 { return 0; }",
    );
    assert.equal(pubExport.ok, false);
    assert.match(pubExport.diagnostics[0]!.message, /V128 parameter/);
    assert.equal(pubExport.diagnostics[0]!.code, "E0300", "the export boundary family");

    // A non-pub rho fn is module-internal: fine.
    const internal = check(
      "fn kern(v: V128) -> V128 { return v; }\nfn main() -> i32 { return if kern((2.0f32).f32x4Splat()).f32x4ExtractLane(0) == 2.0 { 1 } else { 0 }; }",
    );
    assert.equal(internal.ok, true, internal.diagnostics.map((d) => d.message).join("; "));
  });

  it("refuses print and string interpolation of V128", () => {
    const printed = check(
      "fn main() -> i32 { print((1.0f32).f32x4Splat()); return 0; }",
    );
    assert.equal(printed.ok, false);
    assert.match(printed.diagnostics[0]!.message, /cannot write a value of type 'V128'/);
    assert.equal(printed.diagnostics[0]!.code, "E0225", "the calls & overloads family");

    const interp = check(
      'fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let s = "v=${v}"; return 0; }',
    );
    assert.equal(interp.ok, false);
    assert.match(interp.diagnostics[0]!.message, /cannot put a value of type 'V128' in a string/);
    assert.equal(interp.diagnostics[0]!.code, "E0208", "the types fallback family");
  });

  it("refuses casts touching a SIMD vector in either position (the raw and the typed surface alike)", () => {
    const toV = check(
      "fn main() -> i32 { let v = 1.0f32 as V128; return 0; }",
    );
    assert.equal(toV.ok, false);
    assert.match(toV.diagnostics[0]!.message, /SIMD vectors have no casts/);
    const fromV = check(
      "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let x = v as f32; return 0; }",
    );
    assert.equal(fromV.ok, false);
    assert.match(fromV.diagnostics[0]!.message, /SIMD vectors have no casts/);
    const toFam = check(
      "fn main() -> i32 { let v = 1.0f32 as F32x4; return 0; }",
    );
    assert.equal(toFam.ok, false);
    assert.match(toFam.diagnostics[0]!.message, /cannot cast 'f32' to 'F32x4'/);
  });

  it("refuses non-literal and out-of-range lane indices (the wasm immediate law)", () => {
    const runtime = check(
      "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let l = 1; return if v.f32x4ExtractLane(l) == 1.0 { 1 } else { 0 }; }",
    );
    assert.equal(runtime.ok, false);
    assert.match(runtime.diagnostics[0]!.message, /compile-time lane index literal in 0..3/);
    assert.equal(runtime.diagnostics[0]!.code, "E0231", "the methods family");

    const range = check(
      "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); return if v.f32x4ExtractLane(4) == 1.0 { 1 } else { 0 }; }",
    );
    assert.equal(range.ok, false);
    assert.match(range.diagnostics[0]!.message, /compile-time lane index literal in 0..3/);
    assert.equal(range.diagnostics[0]!.code, "E0231", "the methods family");
  });

  });

describe("SIMD arithmetic executes per lane", () => {
  it("splat, add, sub, mul, div and extract round-trip through the compiled module", async () => {
    const { stdout, ok } = await runMain(`
      fn main() -> i32 {
        let a = (1.0f32).f32x4Splat();
        let b = (2.5f32).f32x4Splat();
        let s = a.f32x4Add(b);
        let d = a.f32x4Sub(b);
        let m = a.f32x4Mul(b);
        let q = b.f32x4Div(a);
        println(s.f32x4ExtractLane(3));
        println(d.f32x4ExtractLane(0));
        println(m.f32x4ExtractLane(2));
        println(q.f32x4ExtractLane(1));
        let i = (7).i32x4Splat();
        let j = (3).i32x4Splat();
        println(i.i32x4Add(j).i32x4ExtractLane(0));
        println(i.i32x4Sub(j).i32x4ExtractLane(1));
        println(i.i32x4Mul(j).i32x4ExtractLane(2));
        println(i.i32x4And(j).i32x4ExtractLane(3));
        println(i.i32x4Or(j).i32x4ExtractLane(0));
        println(i.i32x4Xor(j).i32x4ExtractLane(1));
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.deepEqual(stdout.split("\n"), [
      "3.5", // 1 + 2.5
      "-1.5", // 1 - 2.5
      "2.5", // 1 * 2.5
      "2.5", // 2.5 / 1
      "10",
      "4",
      "21",
      "3", // 7 & 3
      "7", // 7 | 3
      "4", // 7 ^ 3
      "",
    ]);
  });

  it("min keeps the spec's signed-zero order bit-exactly; NaN stays NaN", async () => {
    // The sign bit rides a Bytes window: store the v128 and read the raw
    // lane bytes back, so signed zeros are observable through ==, which
    // cannot distinguish them. Byte composition is little-endian.
    const { stdout, ok } = await runMain(`
      fn bits(b: Bytes, byteIndex: i32) -> i32 {
        let v0 = b.get(byteIndex) as i32;
        let v1 = b.get(byteIndex + 1) as i32;
        let v2 = b.get(byteIndex + 2) as i32;
        let v3 = b.get(byteIndex + 3) as i32;
        return v0 + v1 * 256 + v2 * 65536 + v3 * 16777216;
      }
      fn main() -> i32 {
        let zeros = (0.0f32).f32x4Splat();
        let negZero = zeros.f32x4Neg();
        let nan = zeros.f32x4Div(zeros);
        let one = (1.0f32).f32x4Splat();
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 16 {
          bs.push(0);
          i = i + 1;
        }
        bs.storeF32x4(0, zeros.f32x4Min(negZero).asF32x4());
        println(bits(bs, 0));
        bs.storeF32x4(0, zeros.f32x4Max(negZero).asF32x4());
        println(bits(bs, 0));
        bs.storeF32x4(0, one.f32x4Abs().asF32x4());
        println(bits(bs, 0));
        // NaN propagation is the law; the payload bits are not pinned.
        let n = nan.f32x4Min(one).f32x4ExtractLane(0);
        print(if n != n { 1 } else { 0 });
        return 0;
      }
    `);
    assert.equal(ok, true);
    const lines = stdout.split("\n");
    assert.equal(lines[0], "-2147483648"); // min(+0, -0) = -0: sign bit set (spec-required)
    assert.equal(lines[1], "0"); // max(+0, -0) = +0 (spec-required)
    assert.equal(lines[2], "1065353216"); // abs(1.0) = 1.0 = 0x3f800000
    assert.equal(lines[3], "1"); // min(NaN, 1) stays NaN
  });

  it("replaceLane writes exactly one lane; abs/neg/sqrt execute per lane", async () => {
    const { stdout, ok } = await runMain(`
      fn main() -> i32 {
        let v = (1.0f32).f32x4Splat().f32x4ReplaceLane(2, 100.5f32);
        println(v.f32x4ExtractLane(0));
        println(v.f32x4ExtractLane(2));
        let n = (9.0f32).f32x4Splat();
        println(n.f32x4Sqrt().f32x4ExtractLane(1));
        let neg = (3.0f32).f32x4Splat().f32x4Neg();
        println(neg.f32x4ExtractLane(0));
        println((-8.0f32).f32x4Splat().f32x4Abs().f32x4ExtractLane(3));
        let k = (5).i32x4Splat().i32x4ReplaceLane(1, 42);
        println(k.i32x4ExtractLane(1));
        println(k.i32x4ExtractLane(2));
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.deepEqual(stdout.split("\n"), ["1.0", "100.5", "3.0", "-3.0", "8.0", "42", "5", ""]);
  });
});

describe("window loads and stores", () => {
  it("move whole windows over Array[f32], Array[i32] and Bytes", async () => {
    const { stdout, ok } = await runMain(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 16 {
          xs.push(0.0);
          i = i + 1;
        }
        let v = (1.5f32).f32x4Splat().f32x4ReplaceLane(2, -2.5f32);
        xs.storeF32x4(0, v.asF32x4());
        xs.storeF32x4(12, (4.0f32).f32x4Splat().asF32x4());
        println(xs.loadF32x4(0).bits().f32x4ExtractLane(2));
        println(xs.loadF32x4(12).bits().f32x4ExtractLane(3));
        println(xs.get(5));
        let mut is: Array[i32] = Array.new();
        i = 0;
        while i < 8 {
          is.push(i);
          i = i + 1;
        }
        is.storeI32x4(4, (99).i32x4Splat().asI32x4());
        println(is.loadI32x4(4).bits().i32x4ExtractLane(0));
        println(is.get(3));
        let mut bs = Bytes.new();
        i = 0;
        while i < 16 {
          bs.push(0);
          i = i + 1;
        }
        bs.storeF32x4(0, (2.0f32).f32x4Splat().asF32x4());
        println(bs.loadF32x4(0).bits().f32x4ExtractLane(1));
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.deepEqual(stdout.split("\n"), ["-2.5", "4.0", "0.0", "99", "3", "2.0", ""]);
  });

  it("traps with the element-access record when the whole window does not fit", async () => {
    // len = 8; a window at 5 would cover 5..8 (fits exactly at 4, not at 5).
    const record = await trapRecord(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(1.0);
          i = i + 1;
        }
        let v = xs.loadF32x4(5).bits();
        println(v.f32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.index, 5);
    assert.equal(record.length, 8);

    // The boundary case is exact: index 4 with len 8 fits and must not trap.
    const { ok } = await runMain(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(1.0);
          i = i + 1;
        }
        print(xs.loadF32x4(4).bits().f32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(ok, true);

    // Bytes: the byte index bounds a 16-byte window.
    const bytesRecord = await trapRecord(`
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 16 {
          bs.push(0);
          i = i + 1;
        }
        let v = bs.loadF32x4(1).bits();
        println(v.f32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(bytesRecord.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(bytesRecord.index, 1);
    assert.equal(bytesRecord.length, 16);
  });

  it("the range analysis elides a sliding window's checks and keeps a stride-4 loop's", async () => {
    // The length-knowledge law is function-local (a parameter receiver could
    // alias a caller's array this pass does not track), so the kernels run
    // over arrays built in the same function; the build loop's own law is
    // what the rename gate folds against.
    const source = `
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 64 {
          xs.push(2.0);
          i = i + 1;
        }
        let n = xs.len();
        let mut acc = 0.0f32;
        // The sliding window (step +1, bound n - 4): the analysis proves the
        // whole window in range at every site, so the check renames away.
        let mut p = 0;
        while p < n - 4 {
          let s = xs.loadF32x4(p).bits();
          acc = acc + s.f32x4ExtractLane(0) + s.f32x4ExtractLane(1) + s.f32x4ExtractLane(2) + s.f32x4ExtractLane(3);
          p = p + 1;
        }
        println(acc);
        // Stride 4 over the same array: the analysis's wrap-safety law
        // refuses the induction (step >= 2 with a symbolic bound), so this
        // loop keeps its checks — and the Unchecked spelling is the
        // documented escape hatch for exactly this shape.
        let mut acc2 = 0.0f32;
        let mut q = 0;
        while q < n - 4 {
          let s = xs.loadF32x4Unchecked(q).bits();
          acc2 = acc2 + s.f32x4ExtractLane(0) + s.f32x4ExtractLane(1) + s.f32x4ExtractLane(2) + s.f32x4ExtractLane(3);
          q = q + 4;
        }
        println(acc2);
        return 0;
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true);
    let checkedWindows = 0;
    let uncheckedWindows = 0;
    const walk = (instrs: { k: string; func?: string; then?: unknown[]; else?: unknown[]; body?: unknown[]; condInstrs?: unknown[] }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "call" && typeof ins.func === "string" && ins.func.startsWith("rho_simd")) {
          if (ins.func.includes("_unchecked")) uncheckedWindows += 1;
          else checkedWindows += 1;
        }
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          if (Array.isArray(ins[key])) walk(ins[key] as never);
        }
      }
    };
    for (const fn of result.ir!.funcs) walk(fn.body as never);
    assert.equal(checkedWindows, 0, "the sliding window renames; only the Unchecked spelling remains");
    assert.equal(uncheckedWindows, 2, "the renamed slide site plus the explicit stride-4 spelling");
    const { stdout } = await runMain(source);
    assert.deepEqual(stdout.split("\n"), ["480.0", "120.0", ""]);
  });
});

describe("window edges: store parity, negatives, tails, unaligned bytes, Unchecked", () => {
  it("the checked STORES trap with the element-access record when the window does not fit", async () => {
    // Stores were not the pinned side before this test: only the loads were.
    // Every checked store records the same kind with the same index/length
    // the twin load would (len 8; a window at 5 covers 5..8 — 6 does not fit).
    const f32Record = await trapRecord(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(1.0);
          i = i + 1;
        }
        xs.storeF32x4(5, (2.0f32).f32x4Splat().asF32x4());
        return 0;
      }
    `);
    assert.equal(f32Record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(f32Record.index, 5);
    assert.equal(f32Record.length, 8);

    const i32Record = await trapRecord(`
      fn main() -> i32 {
        let mut is: Array[i32] = Array.new();
        let mut i = 0;
        while i < 8 {
          is.push(0);
          i = i + 1;
        }
        is.storeI32x4(5, (9).i32x4Splat().asI32x4());
        return 0;
      }
    `);
    assert.equal(i32Record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(i32Record.index, 5);
    assert.equal(i32Record.length, 8);

    // Bytes: the byte index bounds a 16-byte window; the store refuses at
    // the same byte index a load would.
    const bytesRecord = await trapRecord(`
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 16 {
          bs.push(0);
          i = i + 1;
        }
        bs.storeF32x4(1, (2.0f32).f32x4Splat().asF32x4());
        return 0;
      }
    `);
    assert.equal(bytesRecord.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(bytesRecord.index, 1);
    assert.equal(bytesRecord.length, 16);
  });

  it("a negative window index traps like element access (the unsigned-compare law)", async () => {
    // The check compares unsigned (`idx >=u len - (width - 1)`), so a
    // negative index cannot slip through `idx + width <= len` arithmetic:
    // it records the same OOB kind with the negative index spelled signed.
    const record = await trapRecord(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(1.0);
          i = i + 1;
        }
        let neg = 0 - 2;
        let v = xs.loadF32x4(neg).bits();
        println(v.f32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.indexSigned, -2);
    assert.equal(record.length, 8);

    // The store twin: a negative destination index is refused the same way.
    const storeRecord = await trapRecord(`
      fn main() -> i32 {
        let mut is: Array[i32] = Array.new();
        let mut i = 0;
        while i < 8 {
          is.push(0);
          i = i + 1;
        }
        let neg = 0 - 1;
        is.storeI32x4(neg, (5).i32x4Splat().asI32x4());
        return 0;
      }
    `);
    assert.equal(storeRecord.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(storeRecord.indexSigned, -1);
    assert.equal(storeRecord.length, 8);
  });

  it("a length that is not a multiple of 4: the fitting tail window runs, the next index traps", async () => {
    // len 6: the window at 2 covers exactly 2..5 (fits); the window at 3
    // would need 3..6 and refuses with the exact record.
    const record = await trapRecord(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 6 {
          xs.push((i + 1) as f32);
          i = i + 1;
        }
        let v = xs.loadF32x4(3).bits();
        println(v.f32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.index, 3);
    assert.equal(record.length, 6);

    // The fitting tail (index 2 on len 6) runs and reads lanes 2..5.
    const { stdout, ok } = await runMain(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 6 {
          xs.push((i + 1) as f32);
          i = i + 1;
        }
        let v = xs.loadF32x4(2).bits();
        println(v.f32x4ExtractLane(0));
        println(v.f32x4ExtractLane(3));
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.deepEqual(stdout.split("\n"), ["3.0", "6.0", ""]);

    // Bytes: len 20 admits exactly one 16-byte window (byteIndex 0..4);
    // byteIndex 5 refuses with the byte law's record.
    const bytesRecord = await trapRecord(`
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 20 {
          bs.push(0);
          i = i + 1;
        }
        let v = bs.loadI32x4(5).bits();
        println(v.i32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(bytesRecord.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(bytesRecord.index, 5);
    assert.equal(bytesRecord.length, 20);
  });

  it("Bytes windows carry no alignment requirement: odd byte indexes load and store whole", async () => {
    // The bytes twins hint 1-byte alignment and the memarg offset stays 0,
    // so any byte index is legal: windows at 5 (f32) and 7 (i32) cross the
    // lane grid and still round-trip bit-exactly through the byte law.
    const { stdout, ok } = await runMain(`
      fn word(b: Bytes, i: i32) -> i32 {
        let v0 = b.get(i) as i32;
        let v1 = b.get(i + 1) as i32;
        let v2 = b.get(i + 2) as i32;
        let v3 = b.get(i + 3) as i32;
        return v0 + v1 * 256 + v2 * 65536 + v3 * 16777216;
      }
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 32 {
          bs.push(0);
          i = i + 1;
        }
        bs.storeF32x4(5, (1.5f32).f32x4Splat().asF32x4());
        println(word(bs, 5));
        println(word(bs, 9));
        println(word(bs, 13));
        println(word(bs, 17));
        let v = bs.loadF32x4(5).bits();
        println(v.f32x4ExtractLane(2));
        bs.storeI32x4(7, (16909060).i32x4Splat().asI32x4());
        println(word(bs, 7));
        println(word(bs, 11));
        let w = bs.loadI32x4(7).bits();
        println(w.i32x4ExtractLane(3));
        return 0;
      }
    `);
    assert.equal(ok, true);
    // 1.5f32 is 0x3FC00000, little-endian bytes 00 00 C0 3F — the word law
    // reads 1069547520 at every lane start (5, 9, 13, 17).
    assert.deepEqual(stdout.split("\n"), [
      String(0x3fc00000),
      String(0x3fc00000),
      String(0x3fc00000),
      String(0x3fc00000),
      "1.5",
      String(16909060),
      String(16909060),
      String(16909060),
      "",
    ]);
  });

  it("the Unchecked spellings match the checked twins exactly where the window fits", async () => {
    // The Unchecked spellings are a no-check duplicate of the same window
    // access, not a different one: over Array and Bytes, loads and stores
    // at fitting indexes produce bit-identical values both spellings, and
    // the fitting tail of a not-multiple-of-4 length is no exception.
    const { stdout, ok } = await runMain(`
      fn word(b: Bytes, i: i32) -> i32 {
        let v0 = b.get(i) as i32;
        let v1 = b.get(i + 1) as i32;
        let v2 = b.get(i + 2) as i32;
        let v3 = b.get(i + 3) as i32;
        return v0 + v1 * 256 + v2 * 65536 + v3 * 16777216;
      }
      fn main() -> i32 {
        // Array[f32]: checked and unchecked read the same window; the store
        // twins write the same lanes.
        let mut a: Array[f32] = Array.new();
        let mut i = 0;
        while i < 6 {
          a.push((i + 1) as f32);
          i = i + 1;
        }
        let checked = a.loadF32x4(2).bits();
        let unchecked = a.loadF32x4Unchecked(2).bits();
        println(checked.f32x4ExtractLane(1));
        println(unchecked.f32x4ExtractLane(1));
        a.storeF32x4(2, (7.0f32).f32x4Splat().asF32x4());
        println(a.get(4));
        a.storeF32x4Unchecked(0, (8.0f32).f32x4Splat().asF32x4());
        println(a.get(2));
        // Array[i32] twins.
        let mut b: Array[i32] = Array.new();
        i = 0;
        while i < 5 {
          b.push(i * 3);
          i = i + 1;
        }
        println(b.loadI32x4(1).bits().i32x4ExtractLane(2));
        println(b.loadI32x4Unchecked(1).bits().i32x4ExtractLane(2));
        b.storeI32x4Unchecked(1, (66).i32x4Splat().asI32x4());
        println(b.get(3));
        // Bytes twins at an odd byte index.
        let mut bs = Bytes.new();
        i = 0;
        while i < 20 {
          bs.push(0);
          i = i + 1;
        }
        bs.storeF32x4Unchecked(3, (2.5f32).f32x4Splat().asF32x4());
        println(word(bs, 3));
        println(bs.loadF32x4(3).bits().f32x4ExtractLane(0));
        bs.storeI32x4(3, (15).i32x4Splat().asI32x4());
        println(bs.loadI32x4Unchecked(3).bits().i32x4ExtractLane(0));
        return 0;
      }
    `);
    assert.equal(ok, true);
    // len-6 array [1..6]: window at 2 is [3,4,5,6]; after the checked store
    // of 7s at 2, a.get(4) is 7; after the unchecked store of 8s at 0,
    // a.get(2) is 8. The len-5 i32 array [0,3,6,9,12]: window at 1 is
    // [3,6,9,12], lane 2 is 9; after the unchecked store of 66s, b.get(3)
    // is 66. Bytes: 2.5f32 is 0x40200000 (little-endian 00 00 20 40 =
    // 1075838976), read back at 3 both spellings; then the i32 15s.
    assert.deepEqual(stdout.split("\n"), [
      "4.0",
      "4.0",
      "7.0",
      "8.0",
      "9",
      "9",
      "66",
      String(0x40200000),
      "2.5",
      "15",
      "",
    ]);
  });
});

describe("window calls under parser recovery (fuzz bug 2)", () => {
  // Fuzz campaign B, seed 3298 (minimized 2026-12-19): a broken fn header, an
  // unterminated `Array[f32` annotation, a bare identifier the recovery
  // swallows as the let's init, and an SIMD window method with its argument
  // list cut off by end of file. All four ingredients are load-bearing —
  // dropping any one makes the same text a clean reject. The recovery hands
  // the checker a `xs.storeF32x4()` CallExpr with an EMPTY argument list, and
  // the window path must not index `args[0]` unguarded: `TypeError: Cannot
  // read properties of undefined (reading 'kind')` thrown out of compile().
  // The pin: check() terminates, the earned E0100/E0208 soup stays, and the
  // window path refuses the wrong arity with the same E0231 voice the v128
  // methods use.
  function expectWindowDiag(
    source: string,
    message: string,
    start: number,
    end: number,
    code = "E0231",
  ) {
    let result: ReturnType<typeof check> | undefined;
    assert.doesNotThrow(() => {
      result = check(source);
    }, "parser/checker recovery threw instead of reporting");
    assert.equal(result!.ok, false, `expected '${source}' to fail, it compiled`);
    const hit = result!.diagnostics.find((d) => d.message === message);
    assert.ok(
      hit !== undefined,
      `expected diagnostic '${message}' in: ${JSON.stringify(
        result!.diagnostics.map((d) => `[${d.code}] ${d.message}`),
      )}`,
    );
    assert.equal(hit.code, code, `wrong code for '${message}'`);
    assert.equal(hit.start, start, `wrong span start for '${message}'`);
    assert.equal(hit.end, end, `wrong span end for '${message}'`);
    return result!;
  }

  it("the seed: a recovered zero-arg window store refuses with the mutability law, not a throw", () => {
    // The recovered `let xs` is immutable, so the one mutability law fires
    // before the window method's own arity guard.
    const seed = "fn{let xs:Array[f32 n xs.storeF32x4()";
    const result = expectWindowDiag(
      seed,
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'storeF32x4' writes through the caller's object — change its declaration to 'let mut xs'",
      7,
      9,
      "E0217",
    );
    // The malformed text still earns its parse soup (the recovery is the
    // point — the fix is about not crashing, not about new messages).
    const parseErrors = result.diagnostics.filter((d) => d.code === "E0100");
    assert.ok(parseErrors.length >= 8, `expected the E0100 recovery soup, got ${parseErrors.length}`);
    assert.ok(
      result.diagnostics.some((d) => d.message === "undefined variable 'n'"),
      "the swallowed let init is still reported",
    );
  });

  it("the Bytes twin: the same soup over a recovered Bytes parameter", () => {
    expectWindowDiag(
      "fn(b Bytes{b.storeF32x4(",
      "receiver of a mut call must be a mutable place: 'b' is immutable, and 'storeF32x4' writes through the caller's object — declare the parameter 'mut b: ...' keeping its type",
      13,
      23,
      "E0217",
    );
  });

  it("the load spelling: a zero-arg window load refuses the same way", () => {
    expectWindowDiag(
      "fn{let xs:Array[f32 n xs.loadF32x4()",
      "SIMD method 'loadF32x4' expects 1 argument(s), found 0",
      22,
      36,
    );
  });

  it("near misses reject cleanly and keep doing so", () => {
    // Array[i32] under the same recovery: the lane-family refusal, not the
    // arity guard and never a throw.
    expectWindowDiag(
      "fn{let xs:Array[i32 n xs.storeF32x4()",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'storeF32x4' writes through the caller's object — change its declaration to 'let mut xs'",
      7,
      9,
      "E0217",
    );
    // A plain mutator name under the same recovery: the one mutability law
    // fires first here too (the recovered binding is immutable).
    expectWindowDiag(
      "fn{let xs:Array[f32 n xs.push()",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'",
      7,
      9,
      "E0217",
    );
  });

  it("extra arguments on a well-formed window call refuse with the same arity E0231", () => {
    // The other half of the same hole: a window path that checks the two
    // shaped arguments and ignores the rest silently. Every sibling method
    // family (v128, float, int) rejects wrong arity in place.
    expectWindowDiag(
      'fn main() { let mut xs = Array.new[f32](); xs.storeF32x4(0, (1.0f32).f32x4Splat(), (1.0f32).f32x4Splat()); }',
      "SIMD method 'storeF32x4' expects 2 argument(s), found 3",
      43,
      105,
    );
    expectWindowDiag(
      "fn main() { let mut xs = Array.new[f32](); xs.loadF32x4(0, 9); }",
      "SIMD method 'loadF32x4' expects 1 argument(s), found 2",
      43,
      61,
    );
    expectWindowDiag(
      "fn main() { let mut b = Bytes.new(); b.storeF32x4(0, (1.0f32).f32x4Splat(), 5); }",
      "SIMD method 'storeF32x4' expects 2 argument(s), found 3",
      37,
      78,
    );
  });
});

describe("std/simd/raw wrappers", () => {
  it("are formatter-clean and flatten to zero runtime calls at call sites", async () => {
    const { readFileSync } = await import("node:fs");
    const unit = readFileSync(new URL("../../../../packages/std/src/simd/raw.rho", import.meta.url), "utf8");
    assert.equal(format(unit), unit, "std/simd/raw.rho must be formatter-clean");
    const driver = [
      'import "simd/raw";',
      "",
      "fn main() -> i32 {",
      "  let a = raw.f32x4Splat(3.0);",
      "  let b = raw.f32x4Splat(4.0);",
      "  let s = raw.f32x4Add(a, b);",
      "  println(s.f32x4ExtractLane(1));",
      "  return 0;",
      "}",
    ].join("\n");
    const project = compileProject(driver, {
      resolve: (p) => (p === "simd/raw.rho" ? unit : null),
    });
    assert.equal(project.result.ok, true, project.result.diagnostics.map((d) => d.message).join("; "));
    // No call may name a raw wrapper anywhere in the merged module's IR:
    // every wrapper one-liner inlined into its callers, and the dead callees
    // drop out of the emitted module.
    let wrapperCalls = 0;
    for (const fn of project.result.ir!.funcs) {
      const walk = (instrs: { k: string; func?: string }[]): void => {
        for (const ins of instrs) {
          if (ins.k === "call" && ins.func?.startsWith("raw.")) wrapperCalls += 1;
        }
      };
      walk(fn.body as never);
    }
    assert.equal(wrapperCalls, 0);
    let stdout = "";
    const instance = await instantiateRho(project.result.wasm!.slice(), (chunk) => {
      stdout += chunk;
    });
    (instance.exports["main"] as () => unknown)();
    assert.equal(stdout, "7.0\n");
  });

  it("keeps a V128-heavy loop leak-free (V128 is not a heap object)", async () => {
    const { readFileSync } = await import("node:fs");
    const unit = readFileSync(new URL("../../../../packages/std/src/simd/raw.rho", import.meta.url), "utf8");
    const driver = [
      'import "simd/raw";',
      "",
      "fn fir(coeffs: Array[f32], samples: Array[f32]) -> f32 {",
      "  let mut acc = 0.0f32;",
      "  let n = samples.len();",
      "  let mut p = 0;",
      "  while p < n - 4 {",
      "    let c = raw.loadF32x4(coeffs, p);",
      "    let s = raw.loadF32x4(samples, p);",
      "    let m = raw.f32x4Mul(c, s);",
      "    acc = acc + m.f32x4ExtractLane(0) + m.f32x4ExtractLane(1) + m.f32x4ExtractLane(2) + m.f32x4ExtractLane(3);",
      "    p = p + 1;",
      "  }",
      "  return acc;",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut cs: Array[f32] = Array.new();",
      "  let mut xs: Array[f32] = Array.new();",
      "  let mut i = 0;",
      "  while i < 256 {",
      "    cs.push(1.0);",
      "    xs.push(2.0);",
      "    i = i + 1;",
      "  }",
      "  println(fir(cs, xs));",
      "  return 0;",
      "}",
    ].join("\n");
    const project = compileProject(driver, {
      resolve: (p) => (p === "simd/raw.rho" ? unit : null),
    });
    assert.equal(project.result.ok, true);
    assert.equal(project.result.rcVerify?.ok, true, "RC balance must hold with v128 locals in play");
    let stdout = "";
    const instance = await instantiateRho(project.result.wasm!.slice(), (chunk) => {
      stdout += chunk;
    });
    (instance.exports["main"] as () => unknown)();
    assert.equal(stdout, "2016.0\n"); // 252 sliding iterations x 4 lanes x (1.0 * 2.0)
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("window loads and stores over slice views", () => {
  it("move whole windows through a Slice[f32]/Slice[i32] window at element width", async () => {
    const { stdout, ok } = await runMain(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 16 { xs.push(0.0); i += 1; }
        let mut s = xs[4..16];
        let v = (1.5f32).f32x4Splat().f32x4ReplaceLane(2, -2.5f32);
        s.storeF32x4(0, v.asF32x4());
        s.storeF32x4(8, (4.0f32).f32x4Splat().asF32x4());
        println(s.loadF32x4(0).bits().f32x4ExtractLane(2));
        println(s.loadF32x4(8).bits().f32x4ExtractLane(0));
        println(xs.loadF32x4(4).bits().f32x4ExtractLane(1));
        println(xs.get(5));
        let mut is: Array[i32] = Array.new();
        i = 0;
        while i < 12 { is.push(i); i += 1; }
        let mut w = is[4..12];
        w.storeI32x4(0, (99).i32x4Splat().asI32x4());
        println(w.loadI32x4(4).bits().i32x4ExtractLane(0));
        println(is.get(4));
        println(is.get(7));
        println(is.get(8));
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.deepEqual(stdout.split("\n"), ["-2.5", "4.0", "1.5", "1.5", "8", "99", "99", "8", ""]);
  });

  it("a Slice[byte] window indexes BYTES at the Bytes twin's 16-byte width", async () => {
    const { ok } = await runMain(`
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 32 { bs.push(0); i += 1; }
        let mut s = bs[16..32];
        s.storeF32x4(0, (2.0f32).f32x4Splat().asF32x4());
        let v = s.loadI32x4(0).bits();
        if v.i32x4ExtractLane(0) == 0 { return 1; }
        if bs.get(16) as i32 != 0 { return 2; }
        if bs.get(19) as i32 != 64 { return 3; }
        if bs.get(31) as i32 != 64 { return 4; }
        if bs.get(15) as i32 != 0 { return 5; }
        return 0;
      }
    `);
    assert.equal(ok, true);
  });

  it("traps with the view's own record when the window does not fit the view", async () => {
    // len(view) = 6; a window at 3 would cover 3..7 — 4 fits, 3 does not.
    const record = await trapRecord(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 { xs.push(1.0); i += 1; }
        let s = xs[2..8];
        let v = s.loadF32x4(3).bits();
        return v.f32x4ExtractLane(0) as i32;
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.indexSigned, 3);
    assert.equal(record.length, 6, "the record carries the VIEW's length, not the owner's");
  });

  it("a negative index traps (the view's check is signed at both ends)", async () => {
    const record = await trapRecord(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 { xs.push(1.0); i += 1; }
        let s = xs[0..8];
        let mut n = 0 - 1;
        let v = s.loadF32x4(n).bits();
        return v.f32x4ExtractLane(0) as i32;
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.indexSigned, -1);
  });

  it("the Unchecked hatch skips the view's check and nothing else", async () => {
    const { ok } = await runMain(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 { xs.push(2.0); i += 1; }
        let s = xs[4..8];
        let v = s.loadF32x4Unchecked(0).bits();
        return v.f32x4ExtractLane(0) as i32;
      }
    `);
    assert.equal(ok, true);
  });

  it("the carrier law: an element view answers its own lane family, a byte view carries both", () => {
    const wrong = check(`fn main() -> i32 {
      let mut xs: Array[i64] = Array.new();
      xs.push(0);
      let s = xs[0..1];
      let v = s.loadF32x4(0).bits();
      return v.f32x4ExtractLane(0) as i32;
    }`);
    assert.equal(wrong.ok, false);
    assert.ok(
      wrong.diagnostics.some((d) => d.code === "E0231" && d.message.includes("only defined on Slice[f32]")),
      JSON.stringify(wrong.diagnostics.map((d) => d.message)),
    );
    // The byte view's twin names the Bytes family's carrier.
    const byteWrong = check(`fn main() -> i32 {
      let mut bs = Bytes.new();
      bs.push(0);
      let s = bs[0..1];
      let v = s.loadF64x4(0);
      return 0;
    }`);
    assert.equal(byteWrong.ok, false);
    assert.ok(byteWrong.diagnostics.some((d) => d.code === "E0231"), JSON.stringify(byteWrong.diagnostics.map((d) => d.message)));
  });

  it("the store windows obey the one mutability law: a let view refuses, a mut view writes", () => {
    const imm = check(`fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      xs.push(0.0);
      let s = xs[0..1];
      let w = (1.0f32).f32x4Splat();
      s.storeF32x4(0, w.asF32x4());
      return 0;
    }`);
    assert.equal(imm.ok, false);
    assert.ok(imm.diagnostics.some((d) => d.code === "E0217" && d.message.includes("'s' is immutable")));
    const mut = compile(`fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      let mut i = 0;
      while i < 8 { xs.push(0.0); i += 1; }
      let mut s = xs[0..8];
      s.storeF32x4(4, (9.0f32).f32x4Splat().asF32x4());
      let r = xs.get(5);
      if r == 9.0 { return 0; }
      return 1;
    }`);
    assert.equal(mut.ok, true, JSON.stringify(mut.diagnostics.map((d) => d.message)));
  });

  it("the window loads are observing reads of a moved root; the stores still refuse", () => {
    const read = compile(`fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      let mut i = 0;
      while i < 8 { xs.push(1.0); i += 1; }
      let s = xs[0..4];
      let v = xs.loadF32x4(4).bits();
      return v.f32x4ExtractLane(0) as i32;
    }`);
    assert.equal(read.ok, true, JSON.stringify(read.diagnostics.map((d) => d.message)));
    const store = check(`fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      xs.push(0.0);
      let s = xs[0..1];
      let w = (1.0f32).f32x4Splat();
      xs.storeF32x4(0, w.asF32x4());
      return 0;
    }`);
    assert.equal(store.ok, false);
    assert.ok(store.diagnostics.some((d) => d.code === "E0208"), JSON.stringify(store.diagnostics.map((d) => d.message)));
  });

  it("a build with the simd tier off refuses the slice windows at their call site (E0318)", () => {
    const result = check(`fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      xs.push(0.0);
      let s = xs[0..1];
      let v = s.loadF32x4(0).bits();
      return v.f32x4ExtractLane(0) as i32;
    }`, { build: { features: [] } });
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.code === "E0318" && d.message.includes("slice") === false), JSON.stringify(result.diagnostics.map((d) => d.message)));
  });

  it("the slice window's emitted expansion is the array twin's, byte for byte past the view words", async () => {
    // The window machinery is the ARRAY twin's own inline expansion: from
    // the data-pointer load through the v128.load and its result slot, the
    // two spellings emit the identical instruction bytes (the result slot's
    // index masked — the view's words live in different slots by
    // construction; the WINDOW's bytes do not).
    // A RUNTIME index (a constant one folds into the memarg offset on the
    // array twin and the twins would differ in the ADDRESS setup, not the
    // window): the length-derived count survives constprop, so both sites
    // scale and add at full width.
    const arrayTwin = compile(`fn twin(xs: Array[f32], p: i32) -> V128 {
      return xs.loadF32x4Unchecked(p).bits();
    }
    fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      let mut i = 0;
      while i < 8 { xs.push(1.0); i += 1; }
      let at = xs.len() - 7;
      return twin(xs, at).f32x4ExtractLane(0) as i32;
    }`);
    const sliceTwin = compile(`fn twin(s: Slice[f32], p: i32) -> V128 {
      return s.loadF32x4Unchecked(p).bits();
    }
    fn main() -> i32 {
      let mut xs: Array[f32] = Array.new();
      let mut i = 0;
      while i < 8 { xs.push(1.0); i += 1; }
      let at = xs.len() - 7;
      return twin(xs[2..8], at).f32x4ExtractLane(0) as i32;
    }`);
    assert.equal(arrayTwin.ok, true, JSON.stringify(arrayTwin.diagnostics.map((d) => d.message)));
    assert.equal(sliceTwin.ok, true, JSON.stringify(sliceTwin.diagnostics.map((d) => d.message)));
    const readU32 = (b: Uint8Array, p: number): [number, number] => {
      let r = 0, s = 0;
      for (;;) {
        const x = b[p++]!;
        r |= (x & 0x7f) << s;
        if ((x & 0x80) === 0) break;
        s += 7;
      }
      return [r >>> 0, p];
    };
    const leb = (b: Uint8Array, p: number): [number[], number] => {
      const start = p;
      for (;;) {
        const x = b[p++]!;
        if ((x & 0x80) === 0) break;
      }
      return [Array.from(b.slice(start, p)), p];
    };
    /** The window core of `twin`: [data load][add][v128.load][local.set],
     * with the result slot's index masked to 0. */
    const windowCore = (wasm: Uint8Array): number[] => {
      let p = 8;
      while (p < wasm.length) {
        const id = wasm[p++]!;
        const [size, after] = readU32(wasm, p);
        p = after;
        if (id !== 10) continue;
        const [count, afterCount] = readU32(wasm, p);
        let q = afterCount;
        for (let i = 0; i < count; i++) {
          const [bodySize, afterSize] = readU32(wasm, q);
          q = afterSize;
          const body = wasm.subarray(q, q + bodySize);
          q += bodySize;
          for (let at = body.indexOf(0x28); at >= 0 && at + 3 <= body.length; at = body.indexOf(0x28, at + 1)) {
            // i32.load with memarg (align 2, offset 20) — the data pointer.
            if (body[at + 1] !== 2 || body[at + 2] !== 20) continue;
            const [addTok, p1] = leb(body, at + 3);
            const next = body[p1]!;
            if (addTok.length === 1 && addTok[0] === 0x6a && next === 0xfd) {
              const [sub, p2] = readU32(body, p1 + 1);
              if (sub !== 0) continue;
              const [a1, p3] = readU32(body, p2);
              const [a2, p4] = readU32(body, p3);
              if (a1 !== 2 || a2 !== 0 || body[p4] !== 0x21) continue;
              const [, p5] = leb(body, p4 + 1);
              return Array.from(body.slice(at, p5)).map((v, k) =>
                k === p5 - at - 1 ? 0 : v,
              );
            }
          }
        }
      }
      throw new Error("no window core found");
    };
    const a = windowCore(arrayTwin.wasm!);
    const b = windowCore(sliceTwin.wasm!);
    assert.deepEqual(b, a, "the window's bytes past the view words are the array twin's");
    // The core is the documented shape: data load, add, v128.load (align 2,
    // offset 0), local.set — nine bytes with the masked slot.
    assert.equal(a.length, 10);
    assert.deepEqual(a.slice(0, 3), [0x28, 2, 20]);
    assert.equal(a[3], 0x6a);
    assert.deepEqual(a.slice(4, 8), [0xfd, 0, 2, 0]);
    assert.equal(a[8], 0x21);
    assert.equal(a[9], 0, "the result slot's index is the masked byte");
  });
});

// -- the newer families: shuffle, bitselect, trunc_sat, dot, narrow, extends --
//
// The f64x2/i16x8/i8x16/i64x2 families add six
// surfaces the earlier pins never executed: the 17-argument shuffle (one
// V128 argument plus sixteen compile-time lane literals 0..31, 0..15 the
// receiver's bytes, 16..31 the argument's), bitselect (the lane-blind
// per-bit blend), the four trunc_sat conversions (NaN -> 0, the
// saturation clamps, the f64 forms' zeroed high half), the i16x8 dot
// product (the pair products exact in i32, the pair sum wrapping at 2^31),
// the narrow pairs (the receiver's lanes the LOW half, the argument's the
// HIGH half, saturation per signedness), and the extended loads (an 8-byte
// window widened per byte/pair/word, sign- or zero-extended).

/** Compile, run main, and assert the i64 answer and that nothing leaked. */
async function runMainI64(source: string, want: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => bigint | number)();
  assert.equal(BigInt(value), BigInt(want));
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
}

describe("the shuffle: one V128 argument plus sixteen lane literals", () => {
  it("permutes bytes from BOTH operands, out of order, with repeats", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut lo = (0).i8x16Splat();
  lo = lo.i8x16ReplaceLane(0, 10);
  lo = lo.i8x16ReplaceLane(1, 20);
  let mut hi = (0).i8x16Splat();
  hi = hi.i8x16ReplaceLane(0, 30);
  // lane 0 comes from the argument's byte 0 (16 + 0), lane 1 the
  // receiver's byte 1, lane 4 the receiver's byte 15 (zero), lane 5
  // byte 0 again — the repeat is legal, the mix is the point.
  let sh = lo.i8x16Shuffle(hi, 16, 1, 0, 16, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
  let a0 = sh.i8x16ExtractLaneU(0) as i64 * 100000;
  let a1 = sh.i8x16ExtractLaneU(1) as i64 * 10000;
  let a2 = sh.i8x16ExtractLaneU(2) as i64 * 1000;
  let a3 = sh.i8x16ExtractLaneU(3) as i64 * 100;
  let a4 = sh.i8x16ExtractLaneU(4) as i64 * 10;
  let a5 = sh.i8x16ExtractLaneU(5) as i64;
  a0 + a1 + a2 + a3 + a4 + a5
}`,
      3213010, // 30 20 10 30 0 10
    );
  });

  it("refuses a lane literal past 31, a negative lane, and a non-literal lane (E0231)", () => {
    for (const lane of ["32", "-1"]) {
      const r = check(
        `fn main() -> i32 { let a = (1.0f32).f32x4Splat(); let s = a.i8x16Shuffle(a, 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,${lane}); return 0; }`,
      );
      assert.equal(r.ok, false);
      assert.equal(r.diagnostics[0]!.code, "E0231");
      assert.match(r.diagnostics[0]!.message, /sixteen compile-time integer literals in 0\.\.31/);
    }
    const nonLiteral = check(
      `fn main() -> i32 { let a = (1.0f32).f32x4Splat(); let mut k = 16; let s = a.i8x16Shuffle(a, 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,k); return 0; }`,
    );
    assert.equal(nonLiteral.ok, false);
    assert.equal(nonLiteral.diagnostics[0]!.code, "E0231");
    const arity = check(
      `fn main() -> i32 { let a = (1.0f32).f32x4Splat(); let s = a.i8x16Shuffle(a, 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14); return 0; }`,
    );
    assert.equal(arity.ok, false);
    assert.match(arity.diagnostics[0]!.message, /expects 17 argument\(s\), found 16/);
  });
});

describe("bitselect: the lane-blind per-bit blend", () => {
  it("a nibble mask picks BITS, not lanes: lane 0 blends half a byte, the rest ride the second operand", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let a = (0xF0).i8x16Splat();
  let b = (0x11).i8x16Splat();
  let mut mask = (0).i8x16Splat();
  mask = mask.i8x16ReplaceLane(0, 0x0F);
  let sel = a.v128BitSelect(b, mask);
  // lane 0: (F0 & 0F) | (11 & F0) = 10; lanes 1..15: (F0 & 00) | (11 & FF) = 11.
  let l0 = sel.i8x16ExtractLaneU(0) as i64 * 100;
  let l1 = sel.i8x16ExtractLaneU(1) as i64;
  l0 + l1
}`,
      1617,
    );
  });

  it("a blend operand read twice (compare + blend) answers the written value, not a stale slot", async () => {
    // The emit planner's temp diet defers a producer's `local.set` when it
    // believes its slot has one reader (the adjacent consumer the value
    // rides into). A blend's a/b/mask operand reads count like any other:
    // a def the blend reads BESIDE its compare must keep its store, or the
    // blend's `local.get` reads a never-written slot and the lane answers
    // zero. The optimizer's legalized spellings chain values through their
    // def slots directly, so this fires on the default speed build.
    const src = `fn main() -> i32 {
  let a = F64x2.splat(3.0);
  let b = F64x2.splat(4.0);
  let ax = a.abs();
  let bx = b.abs();
  let swap = ax.lt(bx);
  let big = bx.select(ax, swap);
  let bothZero = big.eq(F64x2.splat(0.0));
  let scaled = big / F64x2.splat(2.0);
  let out = F64x2.splat(0.0).select(scaled, bothZero);
  let l = out.lane(0) * 100.0;
  print("\${l}");
  0
}`;
    const on = await runMain(src);
    assert.equal(on.ok, true, on.diags.join("; "));
    assert.equal(on.stdout, "200.0", `the blend's def kept its store: '${on.stdout}'`);
  });
});

describe("the extended loads: an 8-byte window widened per lane", () => {
  it("load8x8S sign-extends the high bytes, load8x8U zero-extends them", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut bs = Bytes.new();
  let mut i = 0;
  while i < 16 { bs.push(0); i += 1; }
  bs.set(0, 240); // 0xF0: -16 signed, 240 unsigned
  bs.set(1, 127);
  bs.set(7, 255); // the boundary lane: -1 signed, 255 unsigned
  let s = bs.load8x8S(0).bits();
  let u = bs.load8x8U(0).bits();
  let mut ok = s.i16x8ExtractLaneS(0) == (-16);
  ok = ok && u.i16x8ExtractLaneU(0) == 240;
  ok = ok && s.i16x8ExtractLaneS(1) == 127;
  ok = ok && s.i16x8ExtractLaneS(7) == (-1);
  ok = ok && u.i16x8ExtractLaneU(7) == 255;
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });

  it("load16x4 and load32x2 widen pairs and words, signed and unsigned, little-endian", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut bs = Bytes.new();
  let mut i = 0;
  while i < 16 { bs.push(0); i += 1; }
  bs.set(0, 0x34); bs.set(1, 0x12); // i16 0x1234 = 4660
  bs.set(2, 0x00); bs.set(3, 0x80); // i16 0x8000: -32768 signed, 32768 unsigned
  bs.set(4, 0x78); bs.set(5, 0x56); bs.set(6, 0x34); bs.set(7, 0x12); // i32 0x12345678
  let s16 = bs.load16x4S(0).bits();
  let u16 = bs.load16x4U(0).bits();
  let s32 = bs.load32x2S(0).bits();
  let u32 = bs.load32x2U(0).bits();
  // The wide lanes carry the sign/zero boundary: word 0 is 0x80001234 —
  // -2147478988 read signed, 2147488308 read unsigned — and word 1 is
  // 0x12345678, identical either way.
  let mut ok = s16.i32x4ExtractLane(0) == 4660;
  ok = ok && s16.i32x4ExtractLane(1) == (-32768);
  ok = ok && u16.i32x4ExtractLane(1) == 32768;
  ok = ok && s32.i64x2ExtractLane(0) == (-2147478988);
  ok = ok && u32.i64x2ExtractLane(0) == 2147488308;
  ok = ok && s32.i64x2ExtractLane(1) == 305419896;
  ok = ok && u32.i64x2ExtractLane(1) == 305419896;
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });
});

describe("trunc_sat: NaN to 0, the saturation clamps, the f64 forms zero the high half", () => {
  it("f32x4 to i32 signed: [NaN, +inf, -inf, 1.9] -> [0, MAX, MIN, 1]", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut s = (0.0f32).f32x4Splat();
  s = s.f32x4ReplaceLane(0, 0.0f32 / 0.0f32);
  s = s.f32x4ReplaceLane(1, 1.0f32 / 0.0f32);
  s = s.f32x4ReplaceLane(2, -1.0f32 / 0.0f32);
  s = s.f32x4ReplaceLane(3, 1.9f32);
  let t = s.i32x4TruncSatF32x4S();
  let mut ok = t.i32x4ExtractLane(0) == 0;
  ok = ok && t.i32x4ExtractLane(1) == 2147483647;
  ok = ok && t.i32x4ExtractLane(2) == (-2147483648);
  ok = ok && t.i32x4ExtractLane(3) == 1;
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });

  it("f32x4 to i32 unsigned: negatives and NaN clamp to 0, past u32::MAX clamps to the all-ones pattern", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut s = (0.0f32).f32x4Splat();
  s = s.f32x4ReplaceLane(0, -1.5f32);
  s = s.f32x4ReplaceLane(1, 5.0e9f32); // past u32::MAX: clamps to 0xFFFFFFFF, the -1 bit pattern
  s = s.f32x4ReplaceLane(2, 0.0f32 / 0.0f32);
  s = s.f32x4ReplaceLane(3, 5.5f32);
  let t = s.i32x4TruncSatF32x4U();
  let mut ok = t.i32x4ExtractLane(0) == 0;
  ok = ok && t.i32x4ExtractLane(1) == (-1);
  ok = ok && t.i32x4ExtractLane(2) == 0;
  ok = ok && t.i32x4ExtractLane(3) == 5;
  // 3e9 fits u32::MAX: the lanes are bit patterns, read back through the
  // unsigned twin's law — 3e9 - 2^32 = -1294967296 as i32.
  let mut s3 = (0.0f32).f32x4Splat();
  s3 = s3.f32x4ReplaceLane(0, 3.0e9f32);
  let t3 = s3.i32x4TruncSatF32x4U();
  ok = ok && t3.i32x4ExtractLane(0) == (-1294967296);
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });

  it("f64x2 to i32: truncation toward zero with the wide saturation, NaN to 0, the HIGH lanes zero", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut d = (0.0).f64x2Splat();
  d = d.f64x2ReplaceLane(0, -2.7);
  d = d.f64x2ReplaceLane(1, 0.0 / 0.0);
  let t = d.i32x4TruncSatF64x2SZero();
  let mut ok = t.i32x4ExtractLane(0) == (-2);
  ok = ok && t.i32x4ExtractLane(1) == 0;
  ok = ok && t.i32x4ExtractLane(2) == 0;
  ok = ok && t.i32x4ExtractLane(3) == 0;
  let mut w = (0.0).f64x2Splat();
  w = w.f64x2ReplaceLane(0, 3.0e10);
  w = w.f64x2ReplaceLane(1, -3.0e10);
  let t2 = w.i32x4TruncSatF64x2SZero();
  ok = ok && t2.i32x4ExtractLane(0) == 2147483647;
  ok = ok && t2.i32x4ExtractLane(1) == (-2147483648);
  let mut u = (0.0).f64x2Splat();
  u = u.f64x2ReplaceLane(0, -1.5);
  u = u.f64x2ReplaceLane(1, 7.0e9);
  let t3 = u.i32x4TruncSatF64x2UZero();
  ok = ok && t3.i32x4ExtractLane(0) == 0;
  ok = ok && t3.i32x4ExtractLane(1) == (-1);
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });
});

describe("the i16x8 dot product: the pairs exact, the pair sum wrapping at 2^31", () => {
  it("MIN * MIN pairs sum to exactly INT32_MIN in every lane (the wrap law)", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let a = (-32768).i16x8Splat();
  let b = (-32768).i16x8Splat();
  let d = a.i32x4DotI16x8S(b);
  let mut ok = d.i32x4ExtractLane(0) == (-2147483648);
  ok = ok && d.i32x4ExtractLane(1) == (-2147483648);
  ok = ok && d.i32x4ExtractLane(2) == (-2147483648);
  ok = ok && d.i32x4ExtractLane(3) == (-2147483648);
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });

  it("mixed extremes answer the exact sums, the unused lanes stay zero", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut a = (0).i16x8Splat();
  a = a.i16x8ReplaceLane(0, 32767);
  a = a.i16x8ReplaceLane(1, 32767);
  a = a.i16x8ReplaceLane(2, -32768);
  a = a.i16x8ReplaceLane(3, 5);
  let mut b = (0).i16x8Splat();
  b = b.i16x8ReplaceLane(0, 32767);
  b = b.i16x8ReplaceLane(1, 3);
  b = b.i16x8ReplaceLane(2, -32768);
  b = b.i16x8ReplaceLane(3, -9);
  let d = a.i32x4DotI16x8S(b);
  // lane 0 = 32767*32767 + 32767*3 = 1073676289 + 98301; lane 1 = the
  // MIN*MIN pair (exact in i32) plus 5*(-9).
  let mut ok = d.i32x4ExtractLane(0) == 1073774590;
  ok = ok && d.i32x4ExtractLane(1) == 1073741779;
  ok = ok && d.i32x4ExtractLane(2) == 0;
  ok = ok && d.i32x4ExtractLane(3) == 0;
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });
});

describe("the narrow pairs: the receiver the LOW half, the argument the HIGH half", () => {
  it("i16x8NarrowI32x4S/U clamp at the i16 ends per signedness across both halves", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut a = (0).i32x4Splat();
  a = a.i32x4ReplaceLane(0, -2147483648);
  a = a.i32x4ReplaceLane(1, 2147483647);
  a = a.i32x4ReplaceLane(2, -40000);
  a = a.i32x4ReplaceLane(3, 40000);
  let mut b = (0).i32x4Splat();
  b = b.i32x4ReplaceLane(0, 5);
  b = b.i32x4ReplaceLane(3, -6);
  let n = a.i16x8NarrowI32x4S(b);
  let u = a.i16x8NarrowI32x4U(b);
  let mut ok = n.i16x8ExtractLaneS(0) == (-32768);
  ok = ok && n.i16x8ExtractLaneS(1) == 32767;
  ok = ok && n.i16x8ExtractLaneS(2) == (-32768);
  ok = ok && n.i16x8ExtractLaneS(3) == 32767;
  ok = ok && n.i16x8ExtractLaneS(4) == 5;
  ok = ok && n.i16x8ExtractLaneS(7) == (-6);
  ok = ok && u.i16x8ExtractLaneU(0) == 0;
  ok = ok && u.i16x8ExtractLaneU(1) == 65535;
  ok = ok && u.i16x8ExtractLaneU(3) == 40000;
  ok = ok && u.i16x8ExtractLaneU(7) == 0;
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });

  it("i8x16NarrowI16x8S/U clamp at the i8 ends per signedness across both halves", async () => {
    await runMainI64(
      `fn main() -> i64 {
  let mut a = (0).i16x8Splat();
  a = a.i16x8ReplaceLane(0, -32768);
  a = a.i16x8ReplaceLane(1, 32767);
  a = a.i16x8ReplaceLane(2, -200);
  a = a.i16x8ReplaceLane(3, 300);
  let mut b = (0).i16x8Splat();
  b = b.i16x8ReplaceLane(0, 7);
  b = b.i16x8ReplaceLane(7, -8);
  let n = a.i8x16NarrowI16x8S(b);
  let u = a.i8x16NarrowI16x8U(b);
  let mut ok = n.i8x16ExtractLaneS(0) == (-128);
  ok = ok && n.i8x16ExtractLaneS(1) == 127;
  ok = ok && n.i8x16ExtractLaneS(2) == (-128);
  ok = ok && n.i8x16ExtractLaneS(3) == 127;
  ok = ok && n.i8x16ExtractLaneS(8) == 7;
  ok = ok && n.i8x16ExtractLaneS(15) == (-8);
  ok = ok && u.i8x16ExtractLaneU(0) == 0;
  ok = ok && u.i8x16ExtractLaneU(1) == 255;
  ok = ok && u.i8x16ExtractLaneU(2) == 0;
  ok = ok && u.i8x16ExtractLaneU(3) == 255;
  ok = ok && u.i8x16ExtractLaneU(15) == 0;
  if ok { 1 } else { 0 }
}`,
      1,
    );
  });
});

describe("window trap under panic = unwind", () => {
  // The window-trap legs above are abort builds. The fitting-tail shape —
  // a length that is not a multiple of 4, where the last full window fits
  // and the next index refuses — must behave identically when the build
  // unwinds: the record locates the refusal exactly, and the pads release
  // everything the trapping path held.
  it("the refusing next index traps through the pads with the same record, leak-free", async () => {
    const source = `
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 6 {
          xs.push((i + 1) as f32);
          i = i + 1;
        }
        let v = xs.loadF32x4(3).bits();
        println(v.f32x4ExtractLane(0));
        return 0;
      }
    `;
    const result = compile(source, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => unknown)(), WebAssembly.RuntimeError);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 4, true), 3, "the refusing index");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 6, "the length that is not a multiple of 4");
    const state = trapState(instance);
    assert.equal(state.leaked, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
