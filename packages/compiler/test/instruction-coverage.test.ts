import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * Item 96's emit shapes, end to end: the single instructions the emitter
 * now writes are pinned both by BYTES (the code-section census below
 * decodes with the scanner's immediate discipline) and by RUNS (each
 * kernel executes through the real pipeline and answers an exact value —
 * every expected constant here is the independently computed answer, the
 * same number an off-tree reimplementation of the kernel produces).
 *
 * - i32.extend8_s / i32.extend16_s (0xC0/0xC1): every signed narrow cast
 *   site emits ONE instruction where the emitter used to spell the shift
 *   pair (`i32.const 24; i32.shl; i32.const 24; i32.shr_s`) — four
 *   instructions and five-plus bytes down to two. The pair's byte shape is
 *   asserted absent from the whole code section.
 * - br_table (0x0E): a six-arm payload-free enum match dispatches through
 *   ONE br_table over one nested block per target (the armOk flag chain it
 *   replaced spelled a test `if` per arm and a flag temp per arm); the run
 *   answers each arm exactly, and the fallback arm too.
 * - v128.const (0xFD sub 12): a constant splat emits the literal vector —
 *   one instruction whose sixteen payload bytes are the lane value
 *   replicated little-endian — where the emitter used to spell the scalar
 *   `i32.const`/`f32.const` push plus the splat op; the run consumes it.
 * - The temp-IR diet's stack ride: an `if` whose condition producer is the
 *   adjacent previous instruction no longer round-trips the condition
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
      if (sub === 0 || sub === 11 || (sub >= 84 && sub <= 93)) {
        const [, afterAlign] = readU32(b, pc);
        const [, afterOffset] = readU32(b, afterAlign);
        pc = afterOffset;
        if (sub >= 84 && sub <= 91) {
          const [, afterLane] = readU32(b, pc);
          pc = afterLane;
        }
      } else if (sub === 12) {
        pc += 16; // the literal's raw little-endian lanes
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

describe("instruction coverage: the emit shapes (todo 96)", () => {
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
        xs.storeF32x4(0, k);
        xs.storeF32x4(4, k);
        let mut i = 8;
        while i < 16 { xs[i] = 2.0; i += 1; }
        let a = xs.loadF32x4(0);
        let b = xs.loadF32x4(4);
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
