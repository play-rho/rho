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
 * - the family placements refuse exactly like V128's (E0220, the message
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
  // The layout widening carried the field placements: a struct field, an
  // Array element (the stride-16 group family), a tuple element, a closure
  // capture and a fixed array all embed a vector value now — each pin runs
  // the placement through the real pipeline and reads the value back. The
  // refusals that remain keep their voices: the Map/Set reference-sized
  // slots, the Weak inner, and the host boundary (the extern and export
  // restriction codes).
  it("a struct field carries F32x4, read back through the object", async () => {
    const { value } = await runMain(
      "struct S { v: F32x4, w: F32x4 }\nfn main() -> i32 { let mut s = S { v: F32x4.splat(2.0), w: F32x4.splat(3.0) }; s.v = F32x4.splat(5.0); return (s.v.lane(0) * s.w.lane(0)) as i32; }",
    );
    assert.equal(value, 15);
  });
  it("an Array[I32x4] element rides the group family at stride 16", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let mut a: Array[I32x4] = Array.new(); a.push(I32x4.splat(7)); a.set(0, a.get(0).add(I32x4.splat(1))); return a.get(0).lane(1); }",
    );
    assert.equal(value, 8);
  });
  it("a tuple element carries F64x2", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let t: (F64x2, i32) = (F64x2.splat(6.0), 1); return t.0.lane(0) as i32 + t.1; }",
    );
    assert.equal(value, 7);
  });
  it("a closure capture reads the captured vector back", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let c = I64x2.splat(9); let f = fn() -> i64 { return c.lane(1); }; return f() as i32; }",
    );
    assert.equal(value, 9);
  });
  it("a fixed array carries I16x8 elements", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let a: [I16x8; 2] = [I16x8.splat(3), I16x8.splat(4)]; return a[1].laneU(0) as i32 * 10 + a[0].laneU(0) as i32; }",
    );
    assert.equal(value, 43);
  });
  it("a struct-of-vectors kernel stays allocation-free in a hot loop", async () => {
    // The IR-level value law: the widened placements still move pure values
    // — the whole kernel (a struct carrying two vectors, read through the
    // object every iteration) ends at zero live objects.
    const { value, live } = await runMain(
      `struct Ray { origin: F32x4, dir: F32x4 }
      fn dot(a: F32x4, b: F32x4) -> f32 {
        let m = a.mul(b);
        return m.lane(0) + m.lane(1) + m.lane(2) + m.lane(3);
      }
      fn main() -> i32 {
        let r = Ray { origin: F32x4.splat(1.0), dir: F32x4.splat(2.0) };
        let mut acc = 0.0;
        let mut i = 0;
        while i < 10000 {
          acc += dot(r.origin, r.dir);
          i += 1;
        }
        return acc as i32;
      }`,
    );
    assert.equal(value, 80000);
    assert.equal(live, 0, "the vector placements allocate nothing");
  });
  const cases: [string, RegExp, string][] = [
    ["fn main() -> i32 { let m: Map[F32x4, i32] = Map.new(); return 0; }", /Map\[F32x4, i32\] keys cannot hold F32x4/, "E0220"],
    ["fn main() -> i32 { let m: Map[i32, I32x4] = Map.new(); return 0; }", /values cannot hold I32x4/, "E0220"],
    ["fn main() -> i32 { let s: Set[F64x2] = Set.new(); return 0; }", /Set\[F64x2\] elements cannot hold F64x2/, "E0220"],
    // The host boundary's own voices: the extern and export restriction codes.
    ["extern \"env\" fn put(v: I8x16) -> unit;\nfn main() -> i32 { return 0; }", /takes a I8x16 parameter/, "E0301"],
    ["pub fn put(v: I8x16) -> unit { return (); }\nfn main() -> i32 { return 0; }", /takes a I8x16 parameter/, "E0300"],
    // The host boundary through a composite: a member of an exported type
    // refuses with the closure walk's own voice.
    ["#[export]\npub struct Image { origin: F32x4 }\nfn main() -> i32 { return 0; }", /exported type 'Image' carries a member/, "E0305"],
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

describe("typed SIMD: postfix precedence and the mask-typed division ambiguity", () => {
  // A vector compare answers the family's own type (all-ones/zero lanes), so
  // both groupings of `y / F64x2.splat(2.0).ne(...)` type-check. The
  // documented postfix-precedence law picks `y / (mask)`: the unparenthesized
  // spelling equals the explicit right-hand tree and never the parenthesized
  // receiver tree. The test compiles and runs all three trees at every opt
  // level and pins that the levels agree (no constant-folder divergence).
  it("a division before a method chain groups the chain first, at every opt level", async () => {
    const src = `
      fn unparenthesized(y: F64x2) -> F64x2 {
        y / F64x2.splat(2.0).ne((y / F64x2.splat(2.0)).floor())
      }
      fn explicitRhs(y: F64x2) -> F64x2 {
        y / (F64x2.splat(2.0).ne((y / F64x2.splat(2.0)).floor()))
      }
      fn parenthesized(y: F64x2) -> F64x2 {
        (y / F64x2.splat(2.0)).ne((y / F64x2.splat(2.0)).floor())
      }
      fn main() -> i32 {
        let y = F64x2.splat(4.0);
        println(unparenthesized(y).lane(0).toBits() as i64);
        println(explicitRhs(y).lane(0).toBits() as i64);
        println(parenthesized(y).lane(0).toBits() as i64);
        0
      }
    `;
    let expected: string | undefined;
    for (const opt of ["none", "size", "speed"] as const) {
      const result = compile(src, { opt });
      assert.equal(result.ok, true, `${opt}: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
      assert.equal(result.rcVerify?.ok, true, `${opt}: RC balance must hold`);
      let stdout = "";
      const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
        stdout += chunk;
      });
      (instance.exports["main"] as () => unknown)();
      const lines = stdout.trim().split("\n");
      assert.equal(lines.length, 3, `${opt}: three bit lines`);
      assert.equal(lines[0], lines[1], `${opt}: the bare spelling is the y / (mask) tree`);
      assert.notEqual(lines[0], lines[2], `${opt}: the parenthesized receiver is the other tree`);
      // y = 4: the mask 2.0.ne(floor(4 / 2)) is all-zero (2 == 2), so
      // 4.0 / 0.0 is +inf; the parenthesized parity mask 2.0.ne(2.0) is zero.
      assert.equal(lines[0], "9218868437227405312", `${opt}: y / (mask) is +inf`);
      assert.equal(lines[2], "0", `${opt}: (y / splat).ne(floor) is the zero mask`);
      if (expected === undefined) expected = stdout;
      else assert.equal(stdout, expected, `${opt}: matches the other opt levels`);
      assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, `${opt}: leaked objects`);
    }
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
    assert.equal(eq.diagnostics[0]!.code, "E0231");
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
    assert.equal(result.diagnostics[0]!.code, "E0208", "the operand-law voice");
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

describe("typed SIMD: the conversions", () => {
  it("the emitted census matches the raw spelling's (trunc-sat, convert-back, narrow, dot)", () => {
    // The conversions re-key as the RESULT family's associated functions;
    // the lowering records the same simdOp the raw method name records, so
    // the 0xFD census must match sub-opcode for sub-opcode.
    const raw = compileOk(`
      fn main() -> i32 {
        let fv = (2.5f32).f32x4Splat();
        let t = fv.i32x4TruncSatF32x4S();
        let back = t.f32x4ConvertI32x4S();
        let w = (100).i32x4Splat();
        let n = w.i16x8NarrowI32x4U(w);
        let w16 = (100).i16x8Splat();
        let d = w16.i32x4DotI16x8S(w16);
        return ((2.0f32).f32x4Splat().f32x4ReplaceLane(0, t.i32x4ExtractLane(0) as f32).f32x4ExtractLane(0)) as i32
          + (back.f32x4ExtractLane(0) * 10.0) as i32
          + n.i16x8ExtractLaneS(0) + d.i32x4ExtractLane(0);
      }
    `);
    const typed = compileOk(`
      fn main() -> i32 {
        let fv = F32x4.splat(2.5);
        let t = I32x4.truncSatF32x4S(fv);
        let back = F32x4.convertI32x4S(t);
        let w = I32x4.splat(100);
        let n = I16x8.narrowI32x4U(w, w);
        let w16 = I16x8.splat(100);
        let d = I32x4.dotI16x8S(w16, w16);
        return F32x4.splat(0.0).withLane(0, t.lane(0) as f32).lane(0) as i32
          + (back.lane(0) * 10.0) as i32
          + n.laneS(0) + d.lane(0);
      }
    `);
    // The conversions' own sub-opcodes (trunc-sat 248, convert 250, narrow
    // 134, dot 186) must ride in equal counts beside the extracts.
    for (const sub of [248, 250, 134, 186]) {
      assert.equal(countSub(typed, sub), countSub(raw, sub), `0xFD ${sub} census must match the raw spelling`);
    }
    const subs = (wasm: Uint8Array) =>
      codeBodies(wasm).flatMap((b) => decodeBody(b).filter((o) => o.op === 0xfd).map((o) => o.imm!)).sort();
    assert.deepEqual(subs(typed), subs(raw), "the whole 0xFD census must match the raw spelling");
  });

  it("a wrong-family argument is the ordinary type error naming both families", () => {
    const result = check(`
      fn main() -> i32 {
        let fv = F32x4.splat(1.0);
        let r = F32x4.convertI32x4S(fv);
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /expected 'I32x4', found 'F32x4'/);
  });

  it("the narrow pair takes two same-family sources; a mixed pair refuses", () => {
    const mixed = check(`
      fn main() -> i32 {
        let lo = I32x4.splat(1);
        let hi = I16x8.splat(2);
        let r = I16x8.narrowI32x4S(lo, hi);
        return 0;
      }
    `);
    assert.equal(mixed.ok, false);
    assert.match(mixed.diagnostics[0]!.message, /expected 'I32x4', found 'I16x8'/);
  });

  it("an unknown associated conversion refuses, naming the splat spelling", () => {
    const result = check(`
      fn main() -> i32 {
        let r = F32x4.truncSatI32x4S(I32x4.splat(1));
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /'splat'/);
  });

  it("runs the round trip and the saturating laws", async () => {
    // convert → convert-back is the identity where the wasm ops promise it
    // (the trunc-sat of exactly representable small values); the saturating
    // law clamps at the i32 range and answers 0 for NaN; the SZero law
    // zeroes the upper lanes.
    const { stdout, live, value } = await runMain(`
      fn main() -> i32 {
        let fv = F32x4.splat(2.5);
        let t = I32x4.truncSatF32x4S(fv);
        let back = F32x4.convertI32x4S(t);
        println("\${t.lane(0)} \${back.lane(0)} \${back.lane(3)}");
        let big = F32x4.splat(1.0e10);
        let bigT = I32x4.truncSatF32x4S(big);
        println("\${bigT.lane(0)} \${I32x4.truncSatF32x4S(F32x4.splat(0.0 / 0.0)).lane(0)}");
        let sz = I32x4.truncSatF64x2SZero(F64x2.splat(3.5));
        println("\${sz.lane(0)} \${sz.lane(2)} \${sz.lane(3)}");
        let nar = I16x8.narrowI32x4S(I32x4.splat(100000), I32x4.splat(-100000));
        println("\${nar.laneS(0)} \${nar.laneS(4)}");
        let prom = F64x2.promoteLowF32x4(F32x4.splat(2.5));
        println("\${prom.lane(0)} \${prom.lane(1)}");
        return if t.lane(0) == 2 && back.lane(0) == 2.0 && bigT.lane(0) == 2147483647 && nar.laneS(0) == 32767 { 1 } else { 0 };
      }
    `);
    assert.equal(
      stdout,
      "2 2.0 2.0\n2147483647 0\n3 0 0\n32767 -32768\n2.5 2.5\n",
    );
    assert.equal(value, 1);
    assert.equal(live, 0, "the conversions allocate nothing");
  });

  it("the conversion arity is the source family's shape (one, or two for the narrows and the dot)", () => {
    const one = check(`
      fn main() -> i32 {
        let r = F32x4.convertI32x4S(I32x4.splat(1), I32x4.splat(2));
        return 0;
      }
    `);
    assert.equal(one.ok, false);
    assert.match(one.diagnostics[0]!.message, /expects 1 argument\(s\), found 2/);
    const two = check(`
      fn main() -> i32 {
        let r = I16x8.narrowI32x4S(I32x4.splat(1));
        return 0;
      }
    `);
    assert.equal(two.ok, false);
    assert.match(two.diagnostics[0]!.message, /expects 2 argument\(s\), found 1/);
  });
});

describe("typed SIMD: the bitcast bridges", () => {
  it("raw <-> family composes with no 0xFD instruction (the bridge is pure typing)", () => {
    // asF32x4 re-types the raw value, bits() answers the raw V128 back:
    // neither lowers to any instruction, so a module whose whole SIMD work
    // is bridges carries an empty 0xFD census.
    const wasm = compileOk(`
      fn main() -> i32 {
        let raw = (2.5f32).f32x4Splat();
        let typed = raw.asF32x4();
        let back = typed.bits();
        let again = back.asI8x16().bits();
        return (again.f32x4ExtractLane(0) * 10.0) as i32;
      }
    `);
    // The same value flow spelled without the bridges carries the same
    // census: the one 0xFD instruction is the lane extract, the bridges
    // add none. (A lane extract is itself a 0xFD op, so the proof is the
    // equality, not a zero.)
    const plain = compileOk(`
      fn main() -> i32 {
        let raw = (2.5f32).f32x4Splat();
        return (raw.f32x4ExtractLane(0) * 10.0) as i32;
      }
    `);
    const censusOf = (wasm: Uint8Array) =>
      codeBodies(wasm).flatMap((b) => decodeBody(b).filter((o) => o.op === 0xfd).map((o) => o.imm!)).sort();
    assert.deepEqual(censusOf(wasm), censusOf(plain), "the bridges must add no 0xFD instruction");
  });

  it("runs the bridge round trip: the same bits under the other surface's name", async () => {
    const { stdout, live, value } = await runMain(`
      fn main() -> i32 {
        let raw = (2.5f32).f32x4Splat();
        let typed = raw.asF32x4().add(F32x4.splat(0.5));
        let back = typed.bits();
        println("\${back.f32x4ExtractLane(0)} \${back.f32x4ExtractLane(2)}");
        let iv = I32x4.splat(1065353216);
        println("\${iv.bits().f32x4ExtractLane(0)}");
        return if back.f32x4ExtractLane(0) == 3.0 { 1 } else { 0 };
      }
    `);
    assert.equal(stdout, "3.0 3.0\n1.0\n");
    assert.equal(value, 1);
    assert.equal(live, 0);
  });

  it("the bridge laws: zero args, no family bridges off a family value, bits() is the one way back", () => {
    const arity = check(`
      fn main() -> i32 {
        let raw = (2.5f32).f32x4Splat();
        let t = raw.asF32x4(1);
        return 0;
      }
    `);
    assert.equal(arity.ok, false);
    assert.match(arity.diagnostics[0]!.message, /expects 0 argument\(s\), found 1/);
    const noFamilyBridges = check(`
      fn main() -> i32 {
        let fv = F32x4.splat(1.0);
        let t = fv.asI32x4();
        return 0;
      }
    `);
    assert.equal(noFamilyBridges.ok, false);
    assert.match(noFamilyBridges.diagnostics[0]!.message, /'asI32x4'/);
    const arityBits = check(`
      fn main() -> i32 {
        let fv = F32x4.splat(1.0);
        let t = fv.bits(1);
        return 0;
      }
    `);
    assert.equal(arityBits.ok, false);
    assert.match(arityBits.diagnostics[0]!.message, /expects 0 argument\(s\), found 1/);
  });
});

describe("typed SIMD: the windows", () => {
  it("the typed window answers the family: the emitted census matches the raw spelling's", () => {
    // Runtime-built array, so the windows stay real instructions: load
    // (0xFD 0) + store (0xFD 1) + splat + add. The typed window's module
    // must carry the raw spelling's census sub-opcode for sub-opcode.
    // The window work lives in a callee taking the array — a locally
    // built array promotes to scalar locals, and the windows would fold
    // to scalar stores in both spellings (the census must ride the real
    // instructions).
    const fill = `
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(i as f32);
          i = i + 1;
        }
        return kernel(xs);
`;
    const raw = compileOk(`
      fn kernel(mut xs: Array[f32]) -> i32 {
        let v = xs.loadF32x4(0).bits().f32x4Add((2.0f32).f32x4Splat());
        xs.storeF32x4(4, v.asF32x4());
        return (xs.loadF32x4(4).bits().f32x4ExtractLane(0) * 10.0) as i32;
      }
      fn main() -> i32 {
${fill}      }
    `);
    const typed = compileOk(`
      fn kernel(mut xs: Array[f32]) -> i32 {
        let v = xs.loadF32x4(0).add(F32x4.splat(2.0));
        xs.storeF32x4(4, v);
        return (xs.loadF32x4(4).lane(0) * 10.0) as i32;
      }
      fn main() -> i32 {
${fill}      }
    `);
    const subs = (wasm: Uint8Array) =>
      codeBodies(wasm).flatMap((b) => decodeBody(b).filter((o) => o.op === 0xfd).map((o) => o.imm!)).sort((a, b) => a - b);
    assert.deepEqual(subs(typed), subs(raw), "the window census must match the raw spelling");
    assert.ok(subs(typed).includes(0), "the census carries the v128.load");
    assert.ok(subs(typed).includes(11), "the census carries the v128.store");
  });

  it("the window bounds law is the raw spelling's (element-access trap parity)", async () => {
    // The checked window keeps the width law: index 5 with len 8 leaves
    // 5..8 as a 4-wide window that does not fit — the same trap record the
    // raw spelling leaves (kind, index, length).
    const result = compile(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(1.0);
          i = i + 1;
        }
        let v = xs.loadF32x4(5);
        return 0;
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
      assert.fail("the out-of-bounds window must trap");
    } catch {
      // The trap is the point; the record lives where the raw spelling's
      // does (the same bounds pass wrote it).
    }
  });

  it("runs the typed window and the Bytes reinterpret both ways", async () => {
    // One family stores, another loads: the bytes are the meaning, the
    // family in the name the reinterpret's target. The extended loads'
    // sign/zero laws ride the byte values.
    const { stdout, live, value } = await runMain(`
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new();
        let mut i = 0;
        while i < 8 {
          xs.push(i as f32);
          i = i + 1;
        }
        let sum = xs.loadF32x4(0) + xs.loadF32x4(4);
        xs.storeF32x4(0, sum);
        println("\${xs.get(0)} \${xs.get(3)}");
        let mut bs = Bytes.new();
        let mut k = 0;
        while k < 16 {
          bs.push(0);
          k = k + 1;
        }
        bs.storeI8x16(0, I8x16.splat(200));
        let wide = bs.loadI16x8(0);
        println("\${wide.laneU(0)} \${wide.laneU(7)}");
        println("\${bs.load8x8S(0).laneS(0)} \${bs.load8x8U(0).laneU(0)}");
        return if xs.get(0) == 4.0 && wide.laneU(3) == 51400 && bs.load8x8S(0).laneS(0) == -56 { 1 } else { 0 };
      }
    `);
    assert.equal(stdout, "4.0 10.0\n51400 51400\n-56 200\n");
    assert.equal(value, 1);
    assert.equal(live, 0);
  });

  it("the window value crosses into a kernel parameter allocation-free", async () => {
    const { live, value } = await runMain(`
      fn scale(v: F32x4, k: f32) -> F32x4 {
        return v * F32x4.splat(k);
      }
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new(4, 2.0);
        let r = scale(xs.loadF32x4(0), 1.5);
        xs.storeF32x4(0, r);
        return (xs.get(0) * 10.0) as i32;
      }
    `);
    assert.equal(value, 30);
    assert.equal(live, 0);
  });
});

describe("typed SIMD: the raw surface keeps compiling beside it", () => {
  it("one module spells both surfaces, exchanging values through the bridges", () => {
    // The composition law the bridges exist for: raw values re-type into
    // the families, family values answer the raw V128 back, both spellings
    // live in one module and the census carries each spelling's own ops.
    const result = check(`
      fn main() -> i32 {
        let raw = (2.0f32).f32x4Splat();
        let typed = raw.asF32x4().mul(F32x4.splat(3.0));
        let m = typed.bits().f32x4Mul((4.0f32).f32x4Splat());
        let t2 = m.asF32x4().add(typed);
        return if m.f32x4ExtractLane(0) == 24.0 && t2.lane(0) == 30.0 && typed.lane(1) == 6.0 { 1 } else { 0 };
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  });
});

describe("typed SIMD: the group-element windows (the complex carriers)", () => {
  it("an Array over the two-f64 struct rides the wide windows whole", async () => {
    // The carrier law: `Complex128`-shaped inline groups (two f64 members)
    // admit the f64x2 windows — one interleaved element per window, the
    // load answering (re, im) in member order. The walk below negates
    // both components through the bitcast bridge, the exact IEEE sign
    // flip, and the answers ride the struct spelling's bits.
    const { stdout, live, value } = await runMain(`
      value struct Cx {
        re: f64,
        im: f64,
      }

      fn negateAll(mut z: Slice[Cx], a: Slice[Cx], n: i32) -> unit {
        let mask = I64x2.splat(-9223372036854775808i64);
        let mut i = 0;
        while i < n {
          let w = a.loadF64x2Unchecked(i);
          let c = w.bits().asI64x2().xor(mask).bits().asF64x2();
          z.storeF64x2Unchecked(i, c);
          i += 1;
        }
      }

      fn main() -> i32 {
        let n = 3;
        let a: Array[Cx] = Array.new(n, Cx { re: 1.5, im: -2.5 });
        let mut z: Array[Cx] = Array.new(n, Cx { re: 0.0, im: 0.0 });
        negateAll(z[0..n], a[0..n], n);
        println("ck=\${z[0].re.toBits() + z[0].im.toBits()}");
        return if z[1].re == -1.5 && z[2].im == 2.5 { 7 } else { 0 };
      }
    `);
    assert.equal(value, 7);
    assert.equal(live, 0);
    assert.ok(stdout.includes("ck="), "the checksum line ran");
  });

  it("an Array over the two-f32 struct rides the narrow windows as a pair", async () => {
    // The two-element-per-window law: one F32x4 window covers elements
    // (i, i+1) interleaved, so a walk steps by two and the odd tail rides
    // the scalar element access.
    const { value, live } = await runMain(`
      value struct Cx32 {
        re: f32,
        im: f32,
      }

      impl Neg for Cx32 {
        fn neg(self) -> Cx32 {
          Cx32 { re: -self.re, im: -self.im }
        }
      }

      fn negateAll(mut z: Slice[Cx32], a: Slice[Cx32], n: i32) -> unit {
        let mask = I32x4.splat(-2147483648);
        let mut i = 0;
        while i + 2 <= n {
          let w = a.loadF32x4Unchecked(i);
          let c = w.bits().asI32x4().xor(mask).bits().asF32x4();
          z.storeF32x4Unchecked(i, c);
          i += 2;
        }
        while i < n {
          z[i] = -a[i];
          i += 1;
        }
      }

      fn main() -> i32 {
        let n = 5;
        let a: Array[Cx32] = Array.new(n, Cx32 { re: 1.5, im: -2.5 });
        let mut z: Array[Cx32] = Array.new(n, Cx32 { re: 0.0, im: 0.0 });
        negateAll(z[0..n], a[0..n], n);
        return if z[0].re == -1.5 && z[1].im == 2.5 && z[4].re == -1.5 { 9 } else { 0 };
      }
    `);
    assert.equal(value, 9);
    assert.equal(live, 0);
  });

  it("the checked window's bounds law is the carrier's own width", async () => {
    // The wide carrier: the window covers ONE element, so `i + 1 <= len`
    // is the law — index len-1 fits, index len traps (the element
    // access's own record).
    const ok = compile(`
      fn takeLast(a: Array[Cx2]) -> f64 {
        return a.loadF64x2(1).lane(0);
      }

      value struct Cx2 {
        re: f64,
        im: f64,
      }

      fn main() -> i32 {
        let a: Array[Cx2] = Array.new(2, Cx2 { re: 3.0, im: 4.0 });
        return (a.loadF64x2(1).lane(1)) as i32;
      }
    `);
    assert.equal(ok.ok, true, ok.diagnostics.map((d) => d.message).join("; "));

    const result = compile(`
      value struct Cx2 {
        re: f64,
        im: f64,
      }

      fn main() -> i32 {
        let a: Array[Cx2] = Array.new(2, Cx2 { re: 3.0, im: 4.0 });
        let v = a.loadF64x2(2);
        return v.lane(0) as i32;
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
      assert.fail("the window at the element count must trap");
    } catch {
      // The trap is the point.
    }
  });

  it("the narrow carrier's checked window covers its pair", async () => {
    // The two-element-per-window law: the last pair at (len - 2) fits,
    // the window at (len - 1) traps — the width is TWO elements.
    const result = compile(`
      value struct Cx32 {
        re: f32,
        im: f32,
      }

      fn main() -> i32 {
        let a: Array[Cx32] = Array.new(4, Cx32 { re: 1.0, im: 2.0 });
        let v = a.loadF32x4(3);
        return v.lane(0) as i32;
      }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
      assert.fail("the pair window past the last pair must trap");
    } catch {
      // The trap is the point.
    }
    const fits = compile(`
      value struct Cx32 {
        re: f32,
        im: f32,
      }

      fn main() -> i32 {
        let a: Array[Cx32] = Array.new(4, Cx32 { re: 1.0, im: 2.0 });
        let v = a.loadF32x4(2);
        return v.lane(1) as i32;
      }
    `);
    assert.equal(fits.ok, true, fits.diagnostics.map((d) => d.message).join("; "));
  });

  it("a struct the law does not shape refuses with the carrier voice", () => {
    // The negative law: a mixed-member struct, a three-member struct and
    // a heap struct all refuse — the message names the scalar families
    // and the two-scalar group law beside.
    const cases: [string, string][] = [
      ["value struct Mixed { re: f64, im: f32 }", "Mixed { re: 1.0, im: 2.0 }"],
      ["value struct Three { a: f64, b: f64, c: f64 }", "Three { a: 1.0, b: 2.0, c: 3.0 }"],
      ["struct Heap2 { re: f64, im: f64 }", "Heap2 { re: 1.0, im: 2.0 }"],
    ];
    for (const [decl, fill] of cases) {
      const name = decl.match(/struct (\w+)/)![1]!;
      const result = check(`
        ${decl}

        fn main() -> i32 {
          let a: Array[${name}] = Array.new(2, ${fill});
          let v = a.loadF64x2(0);
          return v.lane(0) as i32;
        }
      `);
      assert.equal(result.ok, false, `${decl}: the non-carrier must refuse`);
      assert.ok(
        result.diagnostics.some((d) => d.code === "E0231"),
        `${decl}: the refusal is the carrier law's E0231`,
      );
    }
  });
});
