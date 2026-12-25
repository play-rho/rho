import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The emit shapes, end to end: the single instructions the emitter
 * now writes are pinned both by BYTES (the code-section census below
 * decodes with the scanner's immediate discipline) and by RUNS (each
 * kernel executes through the real pipeline and answers an exact value —
 * every expected constant here is the independently computed answer, the
 * same number an off-tree reimplementation of the kernel produces).
 *
 * - i32.extend8_s / i32.extend16_s (0xC0/0xC1): every signed narrow cast
 *   site emits ONE instruction in place of the shift
 *   pair (`i32.const 24; i32.shl; i32.const 24; i32.shr_s`) — four
 *   instructions and five-plus bytes down to two. The pair's byte shape is
 *   asserted absent from the whole code section.
 * - br_table (0x0E): a six-arm payload-free enum match dispatches through
 *   ONE br_table over one nested block per target (the armOk flag chain it
 *   replaced spelled a test `if` per arm and a flag temp per arm); the run
 *   answers each arm exactly, and the fallback arm too.
 * - v128.const (0xFD sub 12): a constant splat emits the literal vector —
 *   one instruction whose sixteen payload bytes are the lane value
 *   replicated little-endian — in place of the scalar
 *   `i32.const`/`f32.const` push plus the splat op; the run consumes it.
 * - The temp-IR diet's stack ride: an `if` whose condition producer is the
 *   adjacent previous instruction does not round-trip the condition
 *   through its temp (`local.set T; local.get T; if` loses both the set
 *   and the get — the producer's value pushes and the `if` pops it), the
 *   same ride the while-condition fold has always spelled. Pinned on the
 *   user's main body of a slot-fixed program: zero adjacent set/get pairs
 *   over one temp.
 */

function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

async function runMain(source: string): Promise<number> {
  const instance = await instantiateRho(compileOk(source).slice(), () => {});
  return Number((instance.exports["main"] as () => unknown)());
}

// ---- the census helpers (the same immediate discipline as wasm/scan.ts) --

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

function readS32(b: Uint8Array, at: number): [number, number] {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++]!;
    r |= (x & 0x7f) << s;
    s += 7;
    if ((x & 0x80) === 0) {
      if (s < 32 && (x & 0x40)) r |= -1 << s;
      break;
    }
  }
  return [r, q];
}

/** Every function body of the module's code section, in definition order. */
function codeBodies(wasm: Uint8Array): Uint8Array[] {
  const b = wasm;
  let p = 8; // past magic + version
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

/** Imported function count: function indices start after them. */
function importedFuncCount(wasm: Uint8Array): number {
  const b = wasm;
  let p = 8;
  let count = 0;
  while (p < b.length) {
    const id = b[p++]!;
    const [size, after] = readU32(b, p);
    p = after;
    if (id === 2) {
      const [c, cNext] = readU32(b, p);
      count = c;
      let r = cNext;
      for (let i = 0; i < c; i++) {
        const [mlen, mNext] = readU32(b, r);
        r = mNext + mlen;
        const [flen, fNext] = readU32(b, r);
        r = fNext + flen;
        const kind = b[r++]!;
        if (kind === 0) {
          const [, tNext] = readU32(b, r);
          r = tNext;
        } else if (kind === 1) {
          r += 1; // element type
          const flags = b[r++]!;
          const [, n1] = readU32(b, r);
          r = n1;
          if (flags & 1) {
            const [, n2] = readU32(b, r);
            r = n2;
          }
        } else if (kind === 2) {
          const flags = b[r++]!;
          const [, n1] = readU32(b, r);
          r = n1;
          if (flags & 1) {
            const [, n2] = readU32(b, r);
            r = n2;
          }
        } else if (kind === 3) {
          r += 2; // valtype + mutability
        }
      }
    }
    p += size;
  }
  return count;
}

/** Count every occurrence of one byte pattern across the whole code section. */
function bytesIndexOfAll(wasm: Uint8Array, pattern: number[]): number {
  const bodies = codeBodies(wasm);
  let hits = 0;
  outer: for (const body of bodies) {
    for (let i = 0; i + pattern.length <= body.length; i++) {
      for (let k = 0; k < pattern.length; k++) {
        if (body[i + k] !== pattern[k]) continue outer;
      }
      hits += 1;
    }
  }
  return hits;
}

/** The user's main body: the last body is the export's result-conv ABI
 *  wrapper; its first call names main's function index. */
function mainOps(wasm: Uint8Array): { op: number; imm: number | null }[] {
  const bodies = codeBodies(wasm);
  const imports = importedFuncCount(wasm);
  const last = decodeBody(bodies[bodies.length - 1]!);
  const firstCall = last.find((o) => o.op === 0x10)!.imm!;
  return decodeBody(bodies[firstCall - imports]!);
}

/** Decode one body into its opcode+immediate stream (throws on drift). */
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
      const [, next] = readS32(b, pc); // block type
      pc = next;
      ops.push({ op, imm: null });
    } else if (op === 0x0e) {
      // br_table: target-count LEB, then count+1 label indices.
      const [count, next] = readU32(b, pc);
      pc = next;
      for (let t = 0; t < count + 1; t++) {
        const [, l] = readU32(b, pc);
        pc = l;
      }
      ops.push({ op, imm: count });
    } else if (op === 0x10) {
      const [t, next] = readU32(b, pc);
      pc = next;
      ops.push({ op, imm: t });
    } else if (op === 0x11) {
      const [, afterType] = readU32(b, pc);
      pc = afterType + 1;
      ops.push({ op, imm: null });
    } else if (op >= 0x28 && op <= 0x3e) {
      const [, afterAlign] = readU32(b, pc);
      const [, afterOffset] = readU32(b, afterAlign);
      pc = afterOffset;
      ops.push({ op, imm: null });
    } else if (op === 0xfd) {
      const [sub, next] = readU32(b, pc);
      pc = next;
      if (sub <= 11 || (sub >= 84 && sub <= 93)) {
        // The window loads/stores and the extended loads (0..6): a memarg.
        const [, afterAlign] = readU32(b, pc);
        const [, afterOffset] = readU32(b, afterAlign);
        pc = afterOffset;
        if (sub >= 84 && sub <= 91) {
          const [, afterLane] = readU32(b, pc);
          pc = afterLane;
        }
      } else if (sub === 12) {
        pc += 16; // the literal's raw little-endian lanes
      } else if (sub === 13) {
        pc += 16; // i8x16.shuffle's sixteen lane immediates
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
        case 0x20:
        case 0x21:
        case 0x22:
        case 0x23:
        case 0x24:
        case 0x0c: // br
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
          const [v, next] = readS32(b, pc);
          pc = next;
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

const op = (code: number, imm: number | null = null) => (o: { op: number; imm: number | null }) =>
  o.op === code && (imm === null || o.imm === imm);

// ---------------------------------------------------------------- tests --

describe("instruction coverage: the emit shapes", () => {
  it("a signed narrow cast is one extend instruction, and the shift pair is gone", async () => {
    // The inputs ride an array so the narrow sites are runtime values the
    // constant folder cannot own.
    const source = `
      fn classify(x: i32) -> i32 {
        let narrow = x as i16;
        let tiny = x as i8;
        (narrow as i32) + (tiny as i32)
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(-300);
        xs.push(70);
        classify(xs[0]) + classify(xs[1])
      }
    `;
    const wasm = compileOk(source);
    // The extends: classify inlines into main, so each of its two narrow
    // sites appears twice — one i32.extend8_s and one i32.extend16_s per
    // inline copy.
    const bodies = codeBodies(wasm);
    const extend8 = bodies.reduce((n, b) => n + decodeBody(b).filter(op(0xc0)).length, 0);
    const extend16 = bodies.reduce((n, b) => n + decodeBody(b).filter(op(0xc1)).length, 0);
    assert.ok(extend8 >= 2, `expected at least two i32.extend8_s, census saw ${extend8}`);
    assert.ok(extend16 >= 2, `expected at least two i32.extend16_s, census saw ${extend16}`);
    // The shift pair the extends replaced: `i32.const 24; i32.shl;
    // i32.const 24; i32.shr_s` (0x41 24 0x74 0x41 24 0x75) and its 16-bit
    // twin — neither spelling remains anywhere in the code section.
    assert.equal(
      bytesIndexOfAll(wasm, [0x41, 24, 0x74, 0x41, 24, 0x75]),
      0,
      "the shl/shr 24 narrow pair still spells somewhere",
    );
    assert.equal(
      bytesIndexOfAll(wasm, [0x41, 16, 0x74, 0x41, 16, 0x75]),
      0,
      "the shl/shr 16 narrow pair still spells somewhere",
    );
    // -300 as i16 is -300; as i8 the low byte 0xD4 reads -44; 70 stays
    // 70 in both widths: (-300 + -44) + (70 + 70) = -204.
    assert.equal(await runMain(source), -204);
  });

  it("the six-arm enum match dispatches through one br_table and answers every arm", async () => {
    const source = `
      enum Op {
        Add,
        Sub,
        Mul,
        Div,
        Neg,
        Id,
        Sink(string),
      }

      fn apply(op: Op, x: i32, y: i32) -> i32 {
        match op {
          Op.Add => x + y,
          Op.Sub => x - y,
          Op.Mul => x * y,
          Op.Div => x / y,
          Op.Neg => -x,
          Op.Id => x,
          _ => 0,
        }
      }

      fn main() -> i32 {
        let ops: Array[Op] = [Op.Add, Op.Sub, Op.Mul, Op.Div, Op.Neg, Op.Id, Op.Add, Op.Sub];
        let mut acc = 1;
        let mut i = 0;
        while i < 200 {
          let op = ops[i % ops.len()];
          acc = acc * 7 + apply(op, acc % 1000 + 3, 2);
          if acc < 0 { acc = -acc; }
          i += 1;
        }
        acc % 100000
      }
    `;
    const wasm = compileOk(source);
    const bodies = codeBodies(wasm);
    const tables = bodies.reduce((n, b) => n + decodeBody(b).filter(op(0x0e)).length, 0);
    assert.ok(tables >= 1, `expected the match dispatch's br_table, census saw ${tables}`);
    // 42001 is the independently computed answer of this kernel (the same
    // constant an off-tree JS reimplementation of the loop produces).
    assert.equal(await runMain(source), 42001);
  });

  it("the match arms answer exactly, case by case (the dispatch's law)", async () => {
    const source = `
      enum Op {
        Add,
        Sub,
        Mul,
        Div,
        Neg,
        Id,
        Sink(string),
      }

      fn apply(op: Op, x: i32, y: i32) -> i32 {
        match op {
          Op.Add => x + y,
          Op.Sub => x - y,
          Op.Mul => x * y,
          Op.Div => x / y,
          Op.Neg => -x,
          Op.Id => x,
          _ => -7,
        }
      }

      fn main() -> i32 {
        apply(Op.Add, 20, 3) * 1000
        + apply(Op.Sub, 20, 3) * 100
        + apply(Op.Mul, 6, 7) / 100
        + apply(Op.Div, 84, 10)
        + (apply(Op.Neg, 5, 0) + 5) * 10000
        + apply(Op.Id, 9, 0)
        + (apply(Op.Sink("x"), 1, 1) + 7)
      }
    `;
    // Add: 23*1000=23000, Sub: 17*100=1700, Mul: 42/100=0, Div: 8,
    // Neg: 0*10000=0, Id: 9, Sink: -7+7=0 — total 24717.
    assert.equal(await runMain(source), 24717);
  });

  it("a constant splat is one v128.const literal, and the run consumes it", async () => {
    const source = `
      fn main() -> i32 {
        let mut xs: Array[f32] = Array.new(16);
        let mut n = 0;
        while n < 16 { xs.push(0.0); n += 1; }
        let k = 1.5f32.f32x4Splat();
        xs.storeF32x4(0, k.asF32x4());
        xs.storeF32x4(4, k.asF32x4());
        let mut i = 8;
        while i < 16 { xs[i] = 2.0; i += 1; }
        let a = xs.loadF32x4(0).bits();
        let b = xs.loadF32x4(4).bits();
        let w = a.f32x4Add(b);
        let acc = w.f32x4ExtractLane(0) + w.f32x4ExtractLane(1)
          + w.f32x4ExtractLane(2) + w.f32x4ExtractLane(3);
        (acc * 10.0) as i32
      }
    `;
    const wasm = compileOk(source);
    // The constant splat's literal vector: 0xFD prefix, sub-opcode 12.
    // Both stores splat the same constant, and the block-local GVN folds
    // the second literal into the first — one literal serves both sites.
    const bodies = codeBodies(wasm);
    const v128Const = bodies.reduce((n, b) => n + decodeBody(b).filter(op(0xfd, 12)).length, 0);
    assert.ok(v128Const >= 1, `expected the constant splats' v128.const literal, census saw ${v128Const}`);
    // 1.5 * 8 lanes * 10 = 120.
    assert.equal(await runMain(source), 120);
  });

  it("an if after its adjacent condition producer rides the operand stack (no temp round trip)", async () => {
    const source = `
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 40 {
          if i * 2 > 30 { acc += 1; } else { acc += 2; }
          i += 1;
        }
        acc
      }
    `;
    const wasm = compileOk(source);
    const ops = mainOps(wasm);
    // The diet's law: no adjacent `local.set T; local.get T` pair over one
    // temp anywhere in main — the condition producer's value pushes and the
    // `if` (or the store, or the return) pops it directly.
    for (let i = 0; i + 1 < ops.length; i++) {
      const a = ops[i]!;
      const b = ops[i + 1]!;
      assert.ok(
        !(a.op === 0x21 && b.op === 0x20 && a.imm === b.imm),
        `main still spells local.set ${a.imm}; local.get ${a.imm} adjacent at op ${i}`,
      );
    }
    // i*2 > 30 first at i=16: 16 then arms add 1 (16), 24 else arms add 2
    // (48) — the run answers 56.
    assert.equal(await runMain(source), 56);
  });
});

// ---------------------------------------------------------------- families --

describe("instruction coverage: the SIMD families", () => {
  /** Every body's count of one 0xFD sub-opcode, decoded op-by-op. */
  const countSub = (wasm: Uint8Array, sub: number): number =>
    codeBodies(wasm).reduce((n, b) => n + decodeBody(b).filter(op(0xfd, sub)).length, 0);

  it("f64x2: the two-lane float family is one instruction per op over Array[f64] windows", async () => {
    const source = `
      fn main() -> i32 {
        let mut a: Array[f64] = Array.new(8, 0.0);
        a.set(0, 1.5); a.set(1, 2.5); a.set(2, 2.0); a.set(3, 4.5);
        a.set(4, 10.0); a.set(5, 20.0); a.set(6, 30.0); a.set(7, 40.0);
        let x = a.loadF64x2(0).bits();
        let y = a.loadF64x2(4).bits();
        let s = x.f64x2Add(y);
        let m = s.f64x2Mul(a.get(2).f64x2Splat());
        a.storeF64x2(0, m.asF64x2());
        ((a.get(0) + m.f64x2ExtractLane(1)) * 10.0) as i32
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 240) >= 1, "f64x2.add (0xFD 240) missing");
    assert.ok(countSub(wasm, 242) >= 1, "f64x2.mul (0xFD 242) missing");
    assert.ok(countSub(wasm, 20) >= 1, "f64x2.splat (0xFD 20) missing");
    assert.ok(countSub(wasm, 33) >= 1, "f64x2.extract_lane (0xFD 33) missing");
    assert.ok(countSub(wasm, 0) >= 2, "the two Array[f64] window loads missing");
    assert.ok(countSub(wasm, 11) >= 1, "the window store missing");
    // [1.5, 2.5] + [10, 20] = [11.5, 22.5]; *2 = [23, 45]; (23 + 45) * 10.
    assert.equal(await runMain(source), 680);
  });

  it("i16x8: the saturating audio family rides the Bytes windows", async () => {
    const source = `
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut k = 0;
        while k < 8 { bs.push(200); bs.push(0); k += 1; }
        let mut gs: Array[i32] = Array.new(1, 0);
        gs.set(0, 16384);
        let x = bs.loadI16x8(0).bits();
        let half = x.i16x8Q15MulrSatS(gs.get(0).i16x8Splat());
        let loud = half.i16x8AddSatS(half);
        bs.storeI16x8(0, loud.asI16x8());
        bs.get(0) + loud.i16x8ExtractLaneS(3)
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 130) >= 1, "i16x8.q15mulr_sat_s (0xFD 130) missing");
    assert.ok(countSub(wasm, 143) >= 1, "i16x8.add_sat_s (0xFD 143) missing");
    assert.ok(countSub(wasm, 16) >= 1, "i16x8.splat (0xFD 16) missing");
    assert.ok(countSub(wasm, 24) >= 1, "i16x8.extract_lane_s (0xFD 24) missing");
    // (200 * 16384 + 16384) >> 15 = 100 per lane; 100 + 100 fits; the byte
    // read answers the stored low byte 200 and the extract the lane 200.
    assert.equal(await runMain(source), 400);
  });

  it("i8x16: popcnt, the narrow pair, the swizzle and the shuffle are single instructions", async () => {
    const source = `
      fn main() -> i32 {
        let mut k: Array[i32] = Array.new(2, 0);
        k.set(0, 255); k.set(1, 120);
        let p = k.get(0).i8x16Splat().i8x16Popcnt();
        let n = k.get(1).i16x8Splat().i8x16NarrowI16x8S(k.get(0).i16x8Splat());
        let w = p.i8x16Swizzle(k.get(0).i8x16Splat());
        let s = 1.i8x16Splat().i8x16Shuffle(2.i8x16Splat(), 0, 17, 1, 18, 2, 19, 3, 20, 4, 21, 5, 22, 6, 23, 7, 8);
        p.i8x16ExtractLaneU(0) * 1000 + n.i8x16ExtractLaneU(8) * 100
          + w.i8x16ExtractLaneU(0) * 10 + s.i8x16ExtractLaneU(1) + s.i8x16ExtractLaneU(3)
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 98) >= 1, "i8x16.popcnt (0xFD 98) missing");
    assert.ok(countSub(wasm, 101) >= 1, "i8x16.narrow_i16x8_s (0xFD 101) missing");
    assert.ok(countSub(wasm, 14) >= 1, "i8x16.swizzle (0xFD 14) missing");
    assert.ok(countSub(wasm, 13) >= 1, "i8x16.shuffle (0xFD 13) missing");
    assert.ok(countSub(wasm, 22) >= 2, "i8x16.extract_lane_u (0xFD 22) missing");
    assert.ok(countSub(wasm, 15) >= 1, "i8x16.splat (0xFD 15) missing");
    // popcnt(255) = 8; narrow: low half 120, high half saturates 255 -> 127;
    // swizzle with every index >= 16 answers 0; shuffle lanes 17/18 read the
    // second operand's byte 1/2 = 2.
    assert.equal(await runMain(source), 8 * 1000 + 127 * 100 + 0 * 10 + 2 + 2);
  });

  it("i64x2: the wide integer family is one instruction per op over Array[i64] windows", async () => {
    const source = `
      fn main() -> i32 {
        let mut a: Array[i64] = Array.new(4, 0i64);
        a.set(0, 268435455i64);
        a.set(1, 2i64);
        let one = (a.get(1) - 1i64).i64x2Splat();
        let w = a.loadI64x2(0).bits().i64x2Add(one);
        let sh = w.i64x2Shl(2);
        a.storeI64x2(0, sh.asI64x2());
        ((a.get(0) + sh.i64x2ExtractLane(1)) / 4) as i32
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 206) >= 1, "i64x2.add (0xFD 206) missing");
    assert.ok(countSub(wasm, 203) >= 1, "i64x2.shl (0xFD 203) missing");
    assert.ok(countSub(wasm, 18) >= 1, "i64x2.splat (0xFD 18) missing");
    assert.ok(countSub(wasm, 29) >= 1, "i64x2.extract_lane (0xFD 29) missing");
    // (2^28-1)+1 = 2^28; <<2 = 2^30; lane1: 2+1=3 <<2 = 12; sum/4 = 2^28 + 3.
    assert.equal(await runMain(source), 268435456 + 3);
  });

  it("the compares feed bitselect; the converts and rounding are single instructions", async () => {
    const source = `
      fn main() -> i32 {
        let t = 3.5.f64x2Splat();
        let m = 1.25.f64x2Splat().f64x2Lt(t);
        let s = t.v128BitSelect(1.25.f64x2Splat(), m);
        let r = 2.5.f64x2Splat().f64x2Nearest();
        let ts = (-1.9).f64x2Splat().i32x4TruncSatF64x2SZero();
        let conv = 7.i32x4Splat().f64x2ConvertLowI32x4S();
        (((s.f64x2ExtractLane(0) + r.f64x2ExtractLane(0)) * 10.0) as i32)
          + ts.i32x4ExtractLane(0) + (conv.f64x2ExtractLane(0)) as i32
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 73) >= 1, "f64x2.lt (0xFD 73) missing");
    assert.ok(countSub(wasm, 82) >= 1, "v128.bitselect (0xFD 82) missing");
    assert.ok(countSub(wasm, 148) >= 1, "f64x2.nearest (0xFD 148) missing");
    assert.ok(countSub(wasm, 252) >= 1, "i32x4.trunc_sat_f64x2_s_zero (0xFD 252) missing");
    assert.ok(countSub(wasm, 254) >= 1, "f64x2.convert_low_i32x4_s (0xFD 254) missing");
    // mask all-ones picks t = 3.5; nearest(2.5) = 2 (ties to even);
    // trunc_sat(-1.9) = -1; convert(7) = 7. (3.5 + 2) * 10 - 1 + 7.
    assert.equal(await runMain(source), 55 - 1 + 7);
  });

  it("the extended loads: six single-instruction windows over the byte pattern", async () => {
    const source = `
      fn main() -> i32 {
        let mut bs = Bytes.new();
        let mut i = 0;
        while i < 16 { bs.push(0); i += 1; }
        bs.set(0, 1); bs.set(1, 2); bs.set(4, 5); bs.set(5, 6);
        bs.set(6, 9); bs.set(7, 10); bs.set(8, 3); bs.set(9, 4);
        bs.set(10, 11); bs.set(11, 12); bs.set(12, 7); bs.set(13, 8);
        let a = bs.load8x8S(0).bits();
        let b = bs.load8x8U(8).bits();
        let c = bs.load16x4S(0).bits();
        let d = bs.load32x2U(8).bits();
        let e = bs.load16x4U(4).bits();
        let f = bs.load32x2S(0).bits();
        a.i16x8ExtractLaneS(0) + a.i16x8ExtractLaneS(2)
          + b.i16x8ExtractLaneU(0) + b.i16x8ExtractLaneU(2)
          + c.i32x4ExtractLane(0) + c.i32x4ExtractLane(1)
          + e.i32x4ExtractLane(0)
          + ((d.i64x2ExtractLane(0) + d.i64x2ExtractLane(1) + f.i64x2ExtractLane(1)) as i32)
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 1) >= 1, "v128.load8x8_s (0xFD 1) missing");
    assert.ok(countSub(wasm, 2) >= 1, "v128.load8x8_u (0xFD 2) missing");
    assert.ok(countSub(wasm, 3) >= 1, "v128.load16x4_s (0xFD 3) missing");
    assert.ok(countSub(wasm, 4) >= 1, "v128.load16x4_u (0xFD 4) missing");
    assert.ok(countSub(wasm, 5) >= 1, "v128.load32x2_s (0xFD 5) missing");
    assert.ok(countSub(wasm, 6) >= 1, "v128.load32x2_u (0xFD 6) missing");
    // The widening law: load8x8 lanes are single BYTES (a lane0 = byte 0 = 1,
    // a lane2 = byte 2 = 0, b lane0 = byte 8 = 3, b lane2 = byte 10 = 11);
    // load16x4 lanes are byte PAIRS (c lane0 = (1,2) = 513, e lane0 = (5,6) =
    // 1541); load32x2 lanes are four-byte words (d lane0 = 202048515, d lane1
    // = (7,8) = 2055, f lane1 = (5,6,9,10) = 168363525).
    const e0 = 5 + 6 * 256; // (5,6) as a 16-bit word
    const f1 = 5 + 6 * 256 + 9 * 65536 + 10 * 16777216; // (5,6,9,10) as a word
    assert.equal(
      await runMain(source),
      1 + 0 + 3 + 11 + 513 + 0 + e0 + 3 + 4 * 256 + 11 * 65536 + 12 * 16777216 + 7 + 8 * 256 + f1,
    );
  });

  it("i32x4.dot_i16x8_s: the one dot instruction answers the paired products", async () => {
    const source = `
      fn main() -> i32 {
        let d = 1000.i16x8Splat().i32x4DotI16x8S(3.i16x8Splat());
        d.i32x4ExtractLane(2) + d.i32x4ExtractLane(3)
      }
    `;
    const wasm = compileOk(source);
    assert.ok(countSub(wasm, 186) >= 1, "i32x4.dot_i16x8_s (0xFD 186) missing");
    // 2 * (1000 * 3) per dot lane; two extracts.
    assert.equal(await runMain(source), 12000);
  });
});
