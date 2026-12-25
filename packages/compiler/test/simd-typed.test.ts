import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, simdSupported } from "../src/index.js";

/**
 * The typed SIMD surface (the lane-typed primitives F32x4, I32x4, F64x2,
 * I64x2, I16x8, I8x16 — the decision lab/notes/typed-vectors.md records):
 *
 * - the six primitives check like any scalar in locals, parameters, returns
 *   and fn types, and the lowercase internal names refuse (the PascalCase
 *   surface spellings only);
 * - a cross-family call is the ordinary TYPE ERROR naming both families —
 *   the silent bit-reinterpret the raw surface rode is refused (the design's
 *   §8 first bullet, now a named compile error);
 * - the family placements refuse exactly like V128's (E0214, the message
 *   naming the family), the host boundary included;
 * - the lowering is the raw spelling's: the emitted module carries the same
 *   0xFD census the V128 spelling carries (the re-key moves the family from
 *   the method name into the receiver's type; nothing below the checker
 *   changes), and a constant splat still folds to one v128.const literal;
 * - a family value allocates nothing: a typed kernel's run ends at zero
 *   live objects.
 *
 * The raw V128 surface keeps compiling beside this one (the design's
 * reversibility law); its own pins live in simd.test.ts.
 */

function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

async function runMain(source: string): Promise<{ stdout: string; live: number; value: number }> {
  let stdout = "";
  const instance = await instantiateRho(compileOk(source).slice(), (chunk) => {
    stdout += chunk;
  });
  const value = Number((instance.exports["main"] as () => unknown)());
  return { stdout, live: (instance.exports["__rho_live_objects"] as () => number)(), value };
}

// ---- the 0xFD census helpers (the same immediate discipline as scan.ts) ---

function readU32(b: Uint8Array, at: number): [number, number] {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, q];
}

function codeBodies(wasm: Uint8Array): Uint8Array[] {
  const b = wasm;
  let p = 8;
  const bodies: Uint8Array[] = [];
  while (p < b.length) {
    const id = b[p++]!;
    const [size, after] = readU32(b, p);
    p = after;
    if (id === 10) {
      const [count, q0] = readU32(b, p);
      let q = q0;
      for (let i = 0; i < count; i++) {
        const [bsize, q1] = readU32(b, q);
        bodies.push(b.subarray(q1, q1 + bsize));
        q = q1 + bsize;
      }
    }
    p += size;
  }
  return bodies;
}

function decodeBody(body: Uint8Array): { op: number; imm: number | null }[] {
  const b = body;
  let pc = 0;
  const [localGroups, afterLocals] = readU32(b, 0);
  pc = afterLocals;
  for (let g = 0; g < localGroups; g++) {
    const [, afterCount] = readU32(b, pc);
    pc = afterCount + 1; // count LEB, then one valtype byte
  }
  const ops: { op: number; imm: number | null }[] = [];
  const end = b.length;
  while (pc < end) {
    const op = b[pc++]!;
    if (op === 0x02 || op === 0x03 || op === 0x04) {
      const [, next] = readU32(b, pc); // block type
      pc = next;
      ops.push({ op, imm: null });
    } else if (op === 0x0e) {
      const [count, next] = readU32(b, pc);
      pc = next;
      for (let t = 0; t < count + 1; t++) {
        const [, l] = readU32(b, pc);
        pc = l;
      }
      ops.push({ op, imm: count });
    } else if (op >= 0x28 && op <= 0x3e) {
      const [, afterAlign] = readU32(b, pc);
      const [, afterOffset] = readU32(b, afterAlign);
      pc = afterOffset;
      ops.push({ op, imm: null });
    } else if (op === 0xfd) {
      const [sub, next] = readU32(b, pc);
      pc = next;
      if (sub <= 11 || (sub >= 84 && sub <= 93)) {
        // The window loads/stores and the extended loads: a memarg.
        const [, afterAlign] = readU32(b, pc);
        const [, afterOffset] = readU32(b, afterAlign);
        pc = afterOffset;
        if (sub >= 84 && sub <= 91) {
          const [, afterLane] = readU32(b, pc);
          pc = afterLane;
        }
      } else if (sub === 12 || sub === 13) {
        pc += 16; // the literal's lanes / shuffle's sixteen lane immediates
      } else if (sub >= 21 && sub <= 34) {
        const [, afterLane] = readU32(b, pc);
        pc = afterLane;
      }
      ops.push({ op, imm: sub });
    } else {
      switch (op) {
        case 0x0b:
        case 0x05:
        case 0x1a:
        case 0x1b:
          ops.push({ op, imm: null });
          break;
        case 0x10:
        case 0x20:
        case 0x21:
        case 0x22:
        case 0x23:
        case 0x24:
        case 0x0c:
        case 0x0d: {
          const [t, next] = readU32(b, pc);
          pc = next;
          ops.push({ op, imm: t });
          break;
        }
        case 0x3f:
        case 0x40: {
          const [, next] = readU32(b, pc);
          pc = next;
          ops.push({ op, imm: null });
          break;
        }
        case 0x41: {
          let v = 0, sh = 0;
          for (;;) {
            const x = b[pc++]!;
            v |= (x & 0x7f) << sh;
            sh += 7;
            if ((x & 0x80) === 0) {
              if (sh < 32 && (x & 0x40)) v |= -1 << sh;
              break;
            }
          }
          ops.push({ op, imm: v });
          break;
        }
        case 0x42: {
          for (;;) {
            const x = b[pc++]!;
            if ((x & 0x80) === 0) break;
          }
          ops.push({ op, imm: null });
          break;
        }
        case 0x43:
          pc += 4;
          ops.push({ op, imm: null });
          break;
        case 0x44:
          pc += 8;
          ops.push({ op, imm: null });
          break;
        default:
          ops.push({ op, imm: null }); // every remaining opcode takes no immediate
      }
    }
  }
  if (pc !== end) throw new Error("internal: body census did not decode exactly to the body's end");
  return ops;
}

/** Every body's count of one 0xFD sub-opcode, decoded op-by-op. */
function countSub(wasm: Uint8Array, sub: number): number {
  return codeBodies(wasm).reduce((n, b) => n + decodeBody(b).filter((o) => o.op === 0xfd && o.imm === sub).length, 0);
}

describe("typed SIMD: engine gate", () => {
  it("the probe module validates on this engine (the run pins below need it)", () => {
    assert.equal(simdSupported(), true);
  });
});

describe("typed SIMD: the six family primitives", () => {
  it("checks in locals, parameters, returns and fn types (each family)", () => {
    const result = check(`
      fn passF(v: F32x4) -> F32x4 { return v; }
      fn passI(v: I32x4) -> I32x4 { return v; }
      fn passD(v: F64x2) -> F64x2 { return v; }
      fn passL(v: I64x2) -> I64x2 { return v; }
      fn passH(v: I16x8) -> I16x8 { return v; }
      fn passB(v: I8x16) -> I8x16 { return v; }
      fn main() -> i32 {
        let a: F32x4 = F32x4.splat(1.0);
        let b: I32x4 = I32x4.splat(2);
        let c: F64x2 = F64x2.splat(3.0);
        let d: I64x2 = I64x2.splat(4);
        let e: I16x8 = I16x8.splat(5);
        let f: I8x16 = I8x16.splat(6);
        let g: (F32x4) -> F32x4 = passF;
        return if passF(a).lane(0) == 1.0 && passI(b).lane(1) == 2 && passH(e).laneS(0) == 5 { 1 } else { 0 };
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  });

  it("refuses the lowercase internal spellings (the surface names are PascalCase only)", () => {
    for (const name of ["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"]) {
      const result = check(`fn main() -> i32 { let v: ${name} = 0; return 0; }`);
      assert.equal(result.ok, false, `expected refusal for ${name}`);
      assert.match(result.diagnostics[0]!.message, /unknown type/);
    }
  });

  it("refuses user declarations of the surface names", () => {
    const result = check("struct F32x4 { x: i32 }\nfn main() -> i32 { return 0; }");
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /already defined/);
  });
});

describe("typed SIMD: family mixing is the type error", () => {
  it("refuses an i32x4 value through an F32x4 method, naming both families", () => {
    // The design's §8 probe, spelled on the typed surface: the raw surface
    // silently reinterpreted the integer bits as floats; the typed call is
    // a named compile error.
    const result = check(`
      fn main() -> i32 {
        let iv = I32x4.splat(1065353216);
        let fv = F32x4.splat(1.0);
        let r = fv.add(iv);
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /expected 'F32x4', found 'I32x4'/);
  });

  it("refuses the reverse ride and every other family pair through add", () => {
    const cases: [string, RegExp][] = [
      ["fn main() -> i32 { let a = I32x4.splat(1); let b = F32x4.splat(1.0); let r = a.add(b); return 0; }", /expected 'I32x4', found 'F32x4'/],
      ["fn main() -> i32 { let a = I8x16.splat(1); let b = I16x8.splat(1); let r = a.add(b); return 0; }", /expected 'I8x16', found 'I16x8'/],
      ["fn main() -> i32 { let a = F64x2.splat(1.0); let b = F32x4.splat(1.0); let r = a.add(b); return 0; }", /expected 'F64x2', found 'F32x4'/],
      ["fn main() -> i32 { let a = I64x2.splat(1); let b = I32x4.splat(1); let r = a.add(b); return 0; }", /expected 'I64x2', found 'I32x4'/],
    ];
    for (const [src, pattern] of cases) {
      const result = check(src);
      assert.equal(result.ok, false, `expected refusal: ${src}`);
      assert.match(result.diagnostics[0]!.message, pattern);
    }
  });

  it("refuses a cross-family assignment and a cross-family select", () => {
    const assign = check(`
      fn main() -> i32 {
        let fv = F32x4.splat(1.0);
        let bad: I32x4 = fv;
        return 0;
      }
    `);
    assert.equal(assign.ok, false);
    assert.match(assign.diagnostics[0]!.message, /expected 'I32x4', found 'F32x4'/);
    const select = check(`
      fn main() -> i32 {
        let a = F32x4.splat(1.0);
        let m = I32x4.splat(-1);
        let r = a.select(F32x4.splat(2.0), m);
        return 0;
      }
    `);
    assert.equal(select.ok, false);
    assert.match(select.diagnostics[0]!.message, /expected 'F32x4', found 'I32x4'/);
  });

  it("refuses a lane value of the wrong scalar type", () => {
    const result = check(`
      fn main() -> i32 {
        let v = F32x4.splat(1.0);
        let w = v.withLane(0, 1i64);
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /SIMD lane value/);
  });

  it("refuses a runtime lane index (the compile-time immediate law, per family)", () => {
    const runtime = check(`
      fn main() -> i32 {
        let v = F32x4.splat(1.0);
        let l = 1;
        return if v.lane(l) == 1.0 { 1 } else { 0 };
      }
    `);
    assert.equal(runtime.ok, false);
    assert.match(runtime.diagnostics[0]!.message, /compile-time lane index literal in 0..3/);
    const outOfRange = check(`
      fn main() -> i32 {
        let v = F64x2.splat(1.0);
        return if v.lane(2) == 1.0 { 1 } else { 0 };
      }
    `);
    assert.equal(outOfRange.ok, false);
    assert.match(outOfRange.diagnostics[0]!.message, /in 0..1/);
  });

  it("refuses an unknown bare method on a family value (the table is the family's own)", () => {
    const result = check(`
      fn main() -> i32 {
        let v = F32x4.splat(1.0);
        let r = v.i32x4Add(v);
        return 0;
      }
    `);
    assert.equal(result.ok, false);
  });

  it("refuses a family method as a method value (the builtin-method law, keyed by the receiver)", () => {
    const result = check(`
      fn main() -> i32 {
        let v = F32x4.splat(1.0);
        let m = v.add;
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /method values are not supported/);
  });

  it("refuses an unknown associated function on a family head", () => {
    const result = check(`
      fn main() -> i32 {
        let v = F32x4.nope(1.0);
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /'F32x4\.nope' is not a thing/);
  });
});

describe("typed SIMD: the placement law names the family", () => {
  const cases: [string, RegExp, string][] = [
    ["struct S { v: F32x4 }\nfn main() -> i32 { return 0; }", /field 'v' of struct 'S' cannot hold F32x4/, "E0214"],
    ["fn main() -> i32 { let a: Array[I32x4] = Array.new(); return 0; }", /Array\[I32x4\] elements cannot hold I32x4/, "E0214"],
    ["fn main() -> i32 { let t: (F64x2, i32) = (F64x2.splat(1.0), 1); return 0; }", /tuple element 0 .* cannot hold F64x2/, "E0214"],
    ["fn main() -> i32 { let f = fn() -> I64x2 { let c = I64x2.splat(1); return fn() -> I64x2 { c }; }; return 0; }", /cannot capture 'c'.*I64x2/, "E0214"],
    ["fn main() -> i32 { let a: [I16x8; 2] = [I16x8.splat(1), I16x8.splat(2)]; return 0; }", /elements cannot hold I16x8/, "E0214"],
    // The host boundary's own voices: the extern and export restriction codes.
    ["extern \"env\" fn put(v: I8x16) -> unit;\nfn main() -> i32 { return 0; }", /takes a I8x16 parameter/, "E0202"],
    ["pub fn put(v: I8x16) -> unit { return (); }\nfn main() -> i32 { return 0; }", /takes a I8x16 parameter/, "E0201"],
  ];
  for (const [src, pattern, code] of cases) {
    it(`refuses (${code}): ${pattern}`, () => {
      const result = check(src);
      assert.equal(result.ok, false, `expected refusal: ${src}`);
      assert.match(result.diagnostics[0]!.message, pattern);
      assert.equal(result.diagnostics[0]!.code, code);
    });
  }
});

describe("typed SIMD: the lowering is the raw spelling's", () => {
  it("the emitted module carries the same 0xFD census as the raw spelling", () => {
    // Same three operations, same value flow: the raw spelling rides the
    // V128 methods, the typed spelling rides the family methods. The census
    // must match sub-opcode for sub-opcode (f32x4.add 228, f32x4.mul 230,
    // splat 15, extract_lane 21).
    const raw = compileOk(`
      fn main() -> i32 {
        let a = (2.0f32).f32x4Splat();
        let b = (3.0f32).f32x4Splat();
        let m = a.f32x4Mul(b);
        let s = m.f32x4Add(b);
        return (s.f32x4ExtractLane(0) * 10.0) as i32;
      }
    `);
    const typed = compileOk(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let m = a.mul(b);
        let s = m.add(b);
        return (s.lane(0) * 10.0) as i32;
      }
    `);
    for (const sub of [228, 230, 15, 21]) {
      assert.equal(countSub(typed, sub), countSub(raw, sub), `0xFD ${sub} census must match the raw spelling`);
    }
    // And the run answers the same number: (2*3)+3 = 9 -> 90.
  });

  it("runs the typed kernel and answers the raw spelling's value", async () => {
    const { stdout, live, value } = await runMain(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let m = a.mul(b);
        let s = m.add(b);
        println("\${s.lane(0)} \${s.lane(1)}");
        let i = I16x8.splat(100);
        let h = i.add(i);
        println("\${h.laneS(0)}");
        return (s.lane(0) * 10.0) as i32;
      }
    `);
    assert.equal(stdout, "9.0 9.0\n200\n");
    assert.equal(value, 90);
    assert.equal(live, 0, "a family value allocates nothing");
  });

  it("a constant splat still folds to one v128.const literal", () => {
    // The design keeps the comptime fold: F32x4.splat(1.5) at a constant is
    // the emitter's v128.const (0xFD 12), not a scalar push plus the splat.
    const source = `
      fn main() -> i32 {
        let a = F32x4.splat(1.5);
        let b = a.add(a);
        return (b.lane(0) * 10.0) as i32;
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 12) >= 1, "expected the constant splat's v128.const literal");
    const spills = countSub(wasm, 15);
    assert.equal(spills, 0, `the constant splat must not emit the runtime splat, saw ${spills}`);
  });

  it("the family value passes through parameters and returns allocation-free", async () => {
    const { live, value } = await runMain(`
      fn scale(v: F32x4, k: f32) -> F32x4 {
        return v.mul(F32x4.splat(k));
      }
      fn main() -> i32 {
        let r = scale(F32x4.splat(2.0), 1.5);
        return (r.lane(1) * 10.0) as i32;
      }
    `);
    assert.equal(value, 30);
    assert.equal(live, 0);
  });
});

describe("typed SIMD: the operators", () => {
  it("a * b + c compiles to the same three 0xFD instructions the method spelling emits", () => {
    const methods = compileOk(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let c = F32x4.splat(1.0);
        let m = a.mul(b).add(c);
        return (m.lane(0) * 10.0) as i32;
      }
    `);
    const operators = compileOk(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let c = F32x4.splat(1.0);
        let m = a * b + c;
        return (m.lane(0) * 10.0) as i32;
      }
    `);
    // f32x4.add 228, f32x4.mul 230, splat 15, extract_lane 21.
    for (const sub of [228, 230, 15, 21]) {
      assert.equal(countSub(operators, sub), countSub(methods, sub), `0xFD ${sub} census must match the method spelling`);
    }
  });

  it("runs the operator kernel: the per-lane laws the scalar operators carry", async () => {
    const { stdout, value } = await runMain(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let c = a * b + b;
        println("\${c.lane(0)}");
        let mut x = I32x4.splat(7);
        let y = I32x4.splat(3);
        println("\${(x * y + y).lane(0)} \${(x - y).lane(1)} \${(x & y).lane(0)} \${(x | y).lane(0)} \${(x ^ y).lane(0)}");
        println("\${(x << 2).lane(1)} \${(x >> 1).lane(2)}");
        x += y;
        println("\${x.lane(2)}");
        let d = -a;
        println("\${d.lane(1)}");
        let q = a / b;
        println("\${q.lane(3)}");
        return (c.lane(0) * 10.0) as i32;
      }
    `);
    assert.equal(stdout, "9.0\n24 4 3 7 4\n28 3\n10\n-2.0\n0.6666667\n");
    assert.equal(value, 90);
  });

  it("a == b on F32x4 refuses, naming the mask law", () => {
    const eq = check(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let m = a == b;
        return 0;
      }
    `);
    assert.equal(eq.ok, false);
    assert.match(eq.diagnostics[0]!.message, /a SIMD compare answers the family's lane mask, not bool/);
    assert.equal(eq.diagnostics[0]!.code, "E0206");
    const lt = check(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = F32x4.splat(3.0);
        let m = a < b;
        return 0;
      }
    `);
    assert.equal(lt.ok, false);
    assert.match(lt.diagnostics[0]!.message, /the ordering masks are the methods/);
  });

  it("shifts take the i32 count with the modulo law; an i64 count refuses", () => {
    const i64Count = check(`
      fn main() -> i32 {
        let x = I32x4.splat(7);
        let c = 2i64;
        let y = x << c;
        return 0;
      }
    `);
    assert.equal(i64Count.ok, false);
    assert.match(i64Count.diagnostics[0]!.message, /count of '<<' on 'I32x4'/);
  });

  it("the operator set is per family: %, an integer /, and the narrow/float bit ops refuse", () => {
    const cases: [string, RegExp][] = [
      ["fn main() -> i32 { let x = I32x4.splat(7); let y = x / 2; return 0; }", /no lane division/],
      ["fn main() -> i32 { let x = I32x4.splat(7); let y = x % 2; return 0; }", /no lane remainder/],
      ["fn main() -> i32 { let x = I16x8.splat(7); let y = x & I16x8.splat(1); return 0; }", /the lane-blind bit instructions are the wide integer families' spellings/],
      ["fn main() -> i32 { let x = F32x4.splat(1.0); let y = x & F32x4.splat(1.0); return 0; }", /the lane-blind bit instructions are the wide integer families' spellings/],
      ["fn main() -> i32 { let x = I8x16.splat(7); let y = x * I8x16.splat(1); return 0; }", /operator '\*' is not defined for 'I8x16'/],
      ["fn main() -> i32 { let x = I32x4.splat(7); let y = -x; return 0; }", /no integer lane neg/],
    ];
    for (const [src, pattern] of cases) {
      const result = check(src);
      assert.equal(result.ok, false, `expected refusal: ${src}`);
      assert.match(result.diagnostics[0]!.message, pattern);
    }
  });

  it("the operator-mixing refusal names both families", () => {
    const result = check(`
      fn main() -> i32 {
        let a = F32x4.splat(2.0);
        let b = I32x4.splat(3);
        let c = a * b;
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /mismatched operand types for '\*': 'F32x4' and 'I32x4'/);
    assert.equal(result.diagnostics[0]!.code, "E0200", "the operand-law voice");
  });

  it("the v128.const fold survives the operator spelling", () => {
    const wasm = compileOk(`
      fn main() -> i32 {
        let f = F32x4.splat(1.5) * F32x4.splat(2.0);
        return (f.lane(1) * 10.0) as i32;
      }
    `);
    assert.ok(countSub(wasm, 12) >= 2, "both constant splats fold to v128.const literals");
    assert.equal(countSub(wasm, 15), 0, "no runtime splat remains");
    assert.ok(countSub(wasm, 230) >= 1, "the operator spelling's f32x4.mul is there");
  });

  it("an operator-trait impl targeting a family primitive refuses (the builtins' own law)", () => {
    const result = check(`
      impl Add for F32x4 {
        fn add(self, other: F32x4) -> F32x4 { return self; }
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /primitives keep their built-in operators/);
  });

  it("the compound form stores back into the family place", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut v = F32x4.splat(1.0);
        v += F32x4.splat(2.5);
        v *= F32x4.splat(2.0);
        let mut w = I32x4.splat(10);
        w <<= 1;
        return (v.lane(0) + w.lane(0) as f32) as i32;
      }
    `);
    assert.equal(value, 27); // (1.0 + 2.5) * 2.0 = 7.0; 10 << 1 = 20 -> 7 + 20 = 27.
  });
});

describe("typed SIMD: the raw surface keeps compiling beside it", () => {
  it("one module spells both surfaces beside each other", () => {
    // Until the bitcast bridges land (the conversions/bridges slice), the
    // two surfaces exchange values through the scalar line: raw lanes out,
    // typed splats back. Both spellings compile in one module.
    const result = check(`
      fn main() -> i32 {
        let raw = (2.0f32).f32x4Splat();
        let typed = F32x4.splat(3.0);
        let m = raw.f32x4Mul((4.0f32).f32x4Splat());
        let t2 = typed.mul(F32x4.splat(2.0));
        return if m.f32x4ExtractLane(0) == 8.0 && t2.lane(1) == 6.0 && typed.lane(0) == 3.0 { 1 } else { 0 };
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  });
});
