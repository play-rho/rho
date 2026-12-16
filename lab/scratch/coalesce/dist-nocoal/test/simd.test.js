import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, format, instantiateRho, simdSupported, simdSupported as simdSupportedProbe, TRAP_KIND_INDEX_OOB, TRAP_RECORD_ADDR, } from "../src/index.js";
/**
 * The V128 surface, end to end: the type name, the refusal list (every
 * placement that would put a SIMD vector on the heap or across the host
 * boundary is a LOUD diagnostic, never a miscompile), the 1:1 lowering of
 * the arithmetic/splat/extract methods to wasm SIMD opcodes (pinned by
 * executing compiled modules in this engine), the window loads/stores over
 * Array[f32]/Array[i32]/Bytes (bounds law + trap parity + range-analysis
 * elision), the std/simd one-liner wrappers inlining to zero calls, and the
 * leak law (a V128 is not a heap object).
 */
/** Compile, run main, return { stdout, liveObjects, result }. */
async function runMain(source) {
    const result = compile(source);
    if (!result.ok) {
        return { stdout: "", live: -1, ok: false, diags: result.diagnostics.map((d) => d.message) };
    }
    let stdout = "";
    const instance = await instantiateRho(result.wasm.slice(), (chunk) => {
        stdout += chunk;
    });
    instance.exports["main"]();
    return { stdout, live: instance.exports["__rho_live_objects"](), ok: true, diags: [] };
}
/** Compile and read the trap record left behind. */
async function trapRecord(source) {
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm.slice(), () => { });
    const memory = instance.exports["memory"];
    const view = new DataView(memory.buffer);
    try {
        instance.exports["main"]();
    }
    catch {
        // The trap is the point.
    }
    return {
        kind: view.getUint32(TRAP_RECORD_ADDR, true),
        index: view.getUint32(TRAP_RECORD_ADDR + 4, true),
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
    it("refuses heap containers loudly: Array, Map, Set, struct field, enum payload, tuple", () => {
        const cases = [
            ["fn main() -> i32 { let a: Array[V128] = Array.new(); return 0; }", /Array\[V128\] elements/],
            ["fn main() -> i32 { let m: Map[V128, i32] = Map.new(); return 0; }", /keys cannot hold V128/],
            ["fn main() -> i32 { let m: Map[i32, V128] = Map.new(); return 0; }", /values cannot hold V128/],
            ["fn main() -> i32 { let s: Set[V128] = Set.new(); return 0; }", /Set\[V128\] elements/],
            ["struct S { v: V128 }\nfn main() -> i32 { return 0; }", /field 'v' of struct 'S'/],
            ["enum E { V(V128) }\nfn main() -> i32 { return 0; }", /payload 0 of variant 'V'/],
            ["fn main() -> i32 { let t: (V128, i32) = ((0.0f32).f32x4Splat(), 1); return 0; }", /tuple element 0/],
            // Array and Map literals build the same containers from values.
            [
                "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let a = [v, v]; return 0; }",
                /array literal of 'V128' elements/,
            ],
            [
                "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let m = {0: v}; return 0; }",
                /map literal 'V128' value/,
            ],
        ];
        for (const [src, pattern] of cases) {
            const result = check(src);
            assert.equal(result.ok, false, `expected refusal: ${src}`);
            assert.match(result.diagnostics[0].message, pattern);
        }
    });
    it("refuses closure captures (a capture env is a heap object), boxed or not", () => {
        const value = check("fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let f = fn() -> f32 { return v.f32x4ExtractLane(0); }; return 0; }");
        assert.equal(value.ok, false);
        assert.match(value.diagnostics[0].message, /cannot capture 'v' in a closure/);
    });
    it("refuses the host boundary: extern parameters, extern results, pub exports", () => {
        const externParam = check(`extern "env" fn take(v: V128) -> unit;\nfn main() -> i32 { return 0; }`);
        assert.equal(externParam.ok, false);
        assert.match(externParam.diagnostics[0].message, /V128 parameter/);
        const externResult = check(`extern "env" fn give() -> V128;\nfn main() -> i32 { return 0; }`);
        assert.equal(externResult.ok, false);
        assert.match(externResult.diagnostics[0].message, /returns V128/);
        const pubExport = check("pub fn kern(v: V128) -> V128 { return v; }\nfn main() -> i32 { return 0; }");
        assert.equal(pubExport.ok, false);
        assert.match(pubExport.diagnostics[0].message, /V128 parameter/);
        // A non-pub rho fn is module-internal: fine.
        const internal = check("fn kern(v: V128) -> V128 { return v; }\nfn main() -> i32 { return if kern((2.0f32).f32x4Splat()).f32x4ExtractLane(0) == 2.0 { 1 } else { 0 }; }");
        assert.equal(internal.ok, true, internal.diagnostics.map((d) => d.message).join("; "));
    });
    it("refuses print and string interpolation of V128", () => {
        const printed = check("fn main() -> i32 { print((1.0f32).f32x4Splat()); return 0; }");
        assert.equal(printed.ok, false);
        assert.match(printed.diagnostics[0].message, /cannot write a value of type 'V128'/);
        const interp = check('fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let s = "v=${v}"; return 0; }');
        assert.equal(interp.ok, false);
        assert.match(interp.diagnostics[0].message, /cannot put a value of type 'V128' in a string/);
    });
    it("refuses casts touching V128 in either position", () => {
        const toV = check("fn main() -> i32 { let v = 1.0f32 as V128; return 0; }");
        assert.equal(toV.ok, false);
        assert.match(toV.diagnostics[0].message, /V128 has no casts/);
        const fromV = check("fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let x = v as f32; return 0; }");
        assert.equal(fromV.ok, false);
        assert.match(fromV.diagnostics[0].message, /V128 has no casts/);
    });
    it("refuses non-literal and out-of-range lane indices (the wasm immediate law)", () => {
        const runtime = check("fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let l = 1; return if v.f32x4ExtractLane(l) == 1.0 { 1 } else { 0 }; }");
        assert.equal(runtime.ok, false);
        assert.match(runtime.diagnostics[0].message, /compile-time lane index literal in 0..3/);
        const range = check("fn main() -> i32 { let v = (1.0f32).f32x4Splat(); return if v.f32x4ExtractLane(4) == 1.0 { 1 } else { 0 }; }");
        assert.equal(range.ok, false);
        assert.match(range.diagnostics[0].message, /compile-time lane index literal in 0..3/);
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
        return b.get(byteIndex) + b.get(byteIndex + 1) * 256 + b.get(byteIndex + 2) * 65536 + b.get(byteIndex + 3) * 16777216;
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
        bs.storeF32x4(0, zeros.f32x4Min(negZero));
        println(bits(bs, 0));
        bs.storeF32x4(0, zeros.f32x4Max(negZero));
        println(bits(bs, 0));
        bs.storeF32x4(0, one.f32x4Abs());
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
        assert.deepEqual(stdout.split("\n"), ["1", "100.5", "3", "-3", "8", "42", "5", ""]);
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
        xs.storeF32x4(0, v);
        xs.storeF32x4(12, (4.0f32).f32x4Splat());
        println(xs.loadF32x4(0).f32x4ExtractLane(2));
        println(xs.loadF32x4(12).f32x4ExtractLane(3));
        println(xs.get(5));
        let mut is: Array[i32] = Array.new();
        i = 0;
        while i < 8 {
          is.push(i);
          i = i + 1;
        }
        is.storeI32x4(4, (99).i32x4Splat());
        println(is.loadI32x4(4).i32x4ExtractLane(0));
        println(is.get(3));
        let mut bs = Bytes.new();
        i = 0;
        while i < 16 {
          bs.push(0);
          i = i + 1;
        }
        bs.storeF32x4(0, (2.0f32).f32x4Splat());
        println(bs.loadF32x4(0).f32x4ExtractLane(1));
        return 0;
      }
    `);
        assert.equal(ok, true);
        assert.deepEqual(stdout.split("\n"), ["-2.5", "4", "0", "99", "3", "2", ""]);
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
        let v = xs.loadF32x4(5);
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
        print(xs.loadF32x4(4).f32x4ExtractLane(0));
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
        let v = bs.loadF32x4(1);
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
          let s = xs.loadF32x4(p);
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
          let s = xs.loadF32x4Unchecked(q);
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
        const walk = (instrs) => {
            for (const ins of instrs) {
                if (ins.k === "call" && typeof ins.func === "string" && ins.func.startsWith("rho_simd")) {
                    if (ins.func.includes("_unchecked"))
                        uncheckedWindows += 1;
                    else
                        checkedWindows += 1;
                }
                for (const key of ["then", "else", "body", "condInstrs"]) {
                    if (Array.isArray(ins[key]))
                        walk(ins[key]);
                }
            }
        };
        for (const fn of result.ir.funcs)
            walk(fn.body);
        assert.equal(checkedWindows, 0, "the sliding window renames; only the Unchecked spelling remains");
        assert.equal(uncheckedWindows, 2, "the renamed slide site plus the explicit stride-4 spelling");
        const { stdout } = await runMain(source);
        assert.deepEqual(stdout.split("\n"), ["480", "120", ""]);
    });
});
describe("std/simd wrappers", () => {
    it("are formatter-clean and flatten to zero runtime calls at call sites", async () => {
        const { readFileSync } = await import("node:fs");
        const unit = readFileSync(new URL("../../../../std/simd.rho", import.meta.url), "utf8");
        assert.equal(format(unit), unit, "std/simd.rho must be formatter-clean");
        const driver = [
            'import "simd.rho";',
            "",
            "fn main() -> i32 {",
            "  let a = simd::f32x4Splat(3.0);",
            "  let b = simd::f32x4Splat(4.0);",
            "  let s = simd::f32x4Add(a, b);",
            "  println(s.f32x4ExtractLane(1));",
            "  return 0;",
            "}",
        ].join("\n");
        const project = compileProject(driver, {
            resolve: (p) => (p === "simd.rho" ? unit : null),
        });
        assert.equal(project.result.ok, true, project.result.diagnostics.map((d) => d.message).join("; "));
        // No call may name a simd:: wrapper anywhere in the merged module's IR:
        // every wrapper one-liner inlined into its callers, and the dead callees
        // drop out of the emitted module.
        let wrapperCalls = 0;
        for (const fn of project.result.ir.funcs) {
            const walk = (instrs) => {
                for (const ins of instrs) {
                    if (ins.k === "call" && ins.func?.startsWith("simd::"))
                        wrapperCalls += 1;
                }
            };
            walk(fn.body);
        }
        assert.equal(wrapperCalls, 0);
        let stdout = "";
        const instance = await instantiateRho(project.result.wasm.slice(), (chunk) => {
            stdout += chunk;
        });
        instance.exports["main"]();
        assert.equal(stdout, "7\n");
    });
    it("keeps a V128-heavy loop leak-free (V128 is not a heap object)", async () => {
        const { readFileSync } = await import("node:fs");
        const unit = readFileSync(new URL("../../../../std/simd.rho", import.meta.url), "utf8");
        const driver = [
            'import "simd.rho";',
            "",
            "fn fir(coeffs: Array[f32], samples: Array[f32]) -> f32 {",
            "  let mut acc = 0.0f32;",
            "  let n = samples.len();",
            "  let mut p = 0;",
            "  while p < n - 4 {",
            "    let c = simd::loadF32x4(coeffs, p);",
            "    let s = simd::loadF32x4(samples, p);",
            "    let m = simd::f32x4Mul(c, s);",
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
            resolve: (p) => (p === "simd.rho" ? unit : null),
        });
        assert.equal(project.result.ok, true);
        assert.equal(project.result.rcVerify?.ok, true, "RC balance must hold with v128 locals in play");
        let stdout = "";
        const instance = await instantiateRho(project.result.wasm.slice(), (chunk) => {
            stdout += chunk;
        });
        instance.exports["main"]();
        assert.equal(stdout, "2016\n"); // 252 sliding iterations x 4 lanes x (1.0 * 2.0)
        assert.equal(instance.exports["__rho_live_objects"](), 0);
    });
});
//# sourceMappingURL=simd.test.js.map