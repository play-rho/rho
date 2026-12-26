import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scanBodyCalls } from "../src/wasm/scan.js";
import { compile } from "../src/index.js";

/**
 * `scanBodyCalls` is the checksum on emitted binaries: it re-walks each
 * function body and must decode it exactly to the last byte, throwing when the
 * structure runs off either side of the buffer. These tests pin that contract
 * on hand-assembled bodies — real emitted bodies are already covered every
 * time the emitter validates its helper inclusion — together with the
 * immediate-skip arithmetic for every opcode shape the walker knows.
 */

/** The one error message the scanner produces (a compiler-internal tripwire). */
const DID_NOT_END = "internal: runtime body scan did not end where the body does";

function scan(...bytes: number[]): number[] {
  return scanBodyCalls(new Uint8Array(bytes));
}

function scanThrows(...bytes: number[]): void {
  assert.throws(() => scanBodyCalls(new Uint8Array(bytes)), (err: Error) => {
    assert.equal(err.message, DID_NOT_END);
    return true;
  });
}

describe("scan: well-formed bodies", () => {
  it("returns the call targets of a body with locals and one call", () => {
    // 1 local group (1 x i32); i32.const 5; call 7; end
    assert.deepEqual(scan(0x01, 0x01, 0x7f, 0x41, 0x05, 0x10, 0x07, 0x0b), [7]);
  });

  it("collects every call in order, including multi-byte targets", () => {
    // call 300: LEB [0xac, 0x02]
    assert.deepEqual(scan(0x00, 0x10, 0xac, 0x02, 0x10, 0x03, 0x0b), [300, 3]);
  });

  it("skips block/loop/if block types, br depths, and call_indirect operands", () => {
    // block (void); br 0; end; loop (void); end; if (void); call_indirect type 2 table 0; end; end
    assert.deepEqual(
      scan(0x00, 0x02, 0x40, 0x0c, 0x00, 0x0b, 0x03, 0x40, 0x0b, 0x04, 0x40, 0x11, 0x02, 0x00, 0x0b, 0x0b),
      [],
    );
  });

  it("skips the two-u32 memarg of every load/store opcode", () => {
    // i32.load align=2 offset=4; i32.store8 align=0 offset=1; end
    assert.deepEqual(scan(0x00, 0x28, 0x02, 0x04, 0x3a, 0x00, 0x01, 0x0b), []);
  });

  it("skips const immediates: s32 sign extension, i64 up to ten bytes, f32/f64 raw", () => {
    // i32.const -1 (single byte, sign bit set); i64.const overlong 10-byte form; f32 4 bytes; f64 8 bytes; call 3; end
    assert.deepEqual(
      scan(
        0x00,
        0x41, 0x7f,
        0x42, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
        0x43, 0x00, 0x00, 0x80, 0x3f,
        0x44, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xf0, 0x3f,
        0x10, 0x03,
        0x0b,
      ),
      [3],
    );
  });

  it("skips local/global index immediates, memory.size/grow, and br_if", () => {
    // local.get 1; local.set 2; local.tee 3; global.get 4; global.set 5; br_if 0; memory.size 0; memory.grow 0; end
    assert.deepEqual(
      scan(0x00, 0x20, 0x01, 0x21, 0x02, 0x22, 0x03, 0x23, 0x04, 0x24, 0x05, 0x0d, 0x00, 0x3f, 0x00, 0x40, 0x00, 0x0b),
      [],
    );
  });

  it("skips the 0xFC bulk-memory sub-opcode and its memory indices", () => {
    // memory.copy (sub 0x0a, two memory indices); memory.fill (sub 0x0b, one); data.drop (sub 0x0c, no extra); call 1; end
    assert.deepEqual(
      scan(0x00, 0xfc, 0x0a, 0x00, 0x00, 0xfc, 0x0b, 0x00, 0xfc, 0x0c, 0x10, 0x01, 0x0b),
      [1],
    );
  });

  it("skips the 0xFD SIMD immediates: the memarg forms and the lane-index forms (hole: the 0xFD arm had no pin at all — only real SIMD modules exercised it, and only through the helper-inclusion walk; class a)", () => {
    // v128.load (sub 0, memarg align=1 offset=8); v128.store (sub 11, align=0 offset=0); call 2; end
    assert.deepEqual(
      scan(0x00, 0xfd, 0x00, 0x01, 0x08, 0xfd, 0x0b, 0x00, 0x00, 0x10, 0x02, 0x0b),
      [2],
    );
    // i32x4.extract_lane 3 (sub 27), i32x4.replace_lane 1 (sub 28),
    // f32x4.extract_lane 0 (sub 31), f32x4.replace_lane 2 (sub 32);
    // i32x4.splat (17) and f32x4.splat (19) take no immediate; call 5; end
    assert.deepEqual(
      scan(
        0x00,
        0xfd, 0x1b, 0x03,
        0xfd, 0x1c, 0x01,
        0xfd, 0x1f, 0x00,
        0xfd, 0x20, 0x02,
        0xfd, 0x11,
        0xfd, 0x13,
        0x10, 0x05,
        0x0b,
      ),
      [5],
    );
    // A v128 binop with a multi-byte sub-opcode (f32x4.add = 228 -> LEB
    // 0xe4 0x01) takes none; call 1; end
    assert.deepEqual(scan(0x00, 0xfd, 0xe4, 0x01, 0x10, 0x01, 0x0b), [1]);
  });

  it("treats unknown bare opcodes as immediate-free (the default arm)", () => {
    // drop 0x1a and nop 0x01 take no immediate; end
    assert.deepEqual(scan(0x00, 0x01, 0x1a, 0x0b), []);
  });
});

describe("scan: the checksum boundary", () => {
  it("throws when the buffer is empty (no locals header at all)", () => {
    scanThrows();
  });

  it("throws when the locals header promises more groups than the buffer holds", () => {
    // claims 2 local groups, only one (count, type) pair present
    scanThrows(0x02, 0x01, 0x7f, 0x0b);
  });

  it("throws when a truncated immediate runs the walk past the last byte", () => {
    // i32.load with the offset immediate cut off
    scanThrows(0x00, 0x28, 0x02);
    // an if whose block-type byte is cut off
    scanThrows(0x00, 0x02);
  });

  it("accepts a body that decodes exactly to the end even without a final end opcode", () => {
    // locals 0; i32.const 0 — the immediate lands on the last byte, so the
    // structural checksum passes (the walker checks structure, not semantics).
    assert.deepEqual(scan(0x00, 0x41, 0x00), []);
  });

  it("a truncated call immediate swallows the end byte and checksums clean", () => {
    // call missing its target byte reads the following `end` (0x0b = 11) as
    // the target and lands exactly on the buffer end: structurally valid.
    assert.deepEqual(scan(0x00, 0x10, 0x0b), [11]);
  });
});

describe("scan: real emitted bodies", () => {
  it("every code body of a compiled module decodes exactly", () => {
    const result = compile(`fn main() -> i32 {
      let mut a: Array[i32] = Array.new();
      a.push(2);
      return a.len();
    }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const wasm = result.wasm!;
    // Walk sections to the code section, then scan each body in it.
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
    let p = 8; // magic + version
    let scanned = 0;
    let totalCalls = 0;
    while (p < wasm.length) {
      const id = wasm[p++]!;
      const [size, after] = readU32(wasm, p);
      p = after;
      if (id === 10) {
        const end = p + size;
        const [count, afterCount] = readU32(wasm, p);
        let q = afterCount;
        for (let i = 0; i < count; i++) {
          const [bodySize, afterSize] = readU32(wasm, q);
          q = afterSize;
          totalCalls += scanBodyCalls(wasm.subarray(q, q + bodySize)).length;
          scanned += 1;
          q += bodySize;
        }
        assert.equal(q, end, "bodies tile the code section exactly");
      }
      p += size;
    }
    assert.ok(scanned > 1, "the module has several bodies");
    assert.ok(totalCalls > 1, "bodies call the array runtime");
  });

  /**
   * Cov4's dead-code list named the scanner's `sub === 12` (v128.const) and
   * `sub === 13` (i8x16.shuffle) immediate-skip arms. Cov5 proved them
   * unreachable ("listed not removed"); the arms left the scanner's
   * vocabulary, and this file is the guard. The constant-splat
   * fold keeps 12 IN the emitter's vocabulary — a splat whose
   * operand the plan serves as a constant emits the whole vector as one
   * `v128.const` literal — and the scanner's decode arm answers it
   * (the immediate walk reads the sixteen raw little-endian payload bytes).
   * The pin holds both halves: the sweep drives the WHOLE SIMD surface
   * through the real compiler, independently decodes every emitted body,
   * and asserts (a) the scanner's structural checksum holds on every body,
   * (b) the set of 0xFD sub-opcodes that actually occur is exactly within
   * the emitter's enumerated set, (c) the constant-splat shape IS exercised
   * (12 occurs, so the scanner's decode arm is live, not dead again), and
   * (d) 13 (i8x16.shuffle) still never occurs — no emitter path writes it,
   * and a body that did would fail the vocabulary assertion here and,
   * unchecked, trip the scanner's structural checksum at compile time.
   */
  it("every emitted 0xFD body decodes: v128.const is the constant splat's shape, shuffle never occurs", () => {
    // The maximal SIMD surface: both splats, the full arithmetic set of both
    // lane families (each method's encoding is a distinct sub-opcode), the
    // extract/replace lanes, and the checked window loads/stores over all
    // three collection families (the v128.load/store memarg forms).
    const result = compile(`fn sinkF32(v: V128) -> f32 {
      let a = (1.0f32).f32x4Splat();
      let b = (2.0f32).f32x4Splat();
      let _s = a.f32x4Add(b);
      let _d = a.f32x4Sub(b);
      let _m = a.f32x4Mul(b);
      let _q = b.f32x4Div(a);
      let _n = a.f32x4Min(b);
      let _x = a.f32x4Max(b);
      let _abs = a.f32x4Abs();
      let _neg = a.f32x4Neg();
      let _sq = b.f32x4Sqrt();
      let _r = a.f32x4ReplaceLane(1, 3.5);
      return _r.f32x4ExtractLane(2);
    }
    fn sinkI32(v: V128) -> i32 {
      let a = 1.i32x4Splat();
      let b = 2.i32x4Splat();
      let _s = a.i32x4Add(b);
      let _d = a.i32x4Sub(b);
      let _m = a.i32x4Mul(b);
      let _nd = a.i32x4And(b);
      let _or = a.i32x4Or(b);
      let _xr = a.i32x4Xor(b);
      let _r = a.i32x4ReplaceLane(1, 7);
      return _r.i32x4ExtractLane(3);
    }
    fn main() -> i32 {
      let mut xs: Array[f32] = Array.new(8);
      let mut ys: Array[i32] = Array.new(8);
      let mut bs: Bytes = Bytes.new();
      let mut i = 0;
      while i < 8 { xs.push(1.0); ys.push(i); bs.push(0); i += 1; }
      let vf = xs.loadF32x4(0).bits();
      xs.storeF32x4(4, vf.asF32x4());
      let vi = ys.loadI32x4(0).bits();
      ys.storeI32x4(4, vi.asI32x4());
      let bf = bs.loadF32x4(0).bits();
      bs.storeF32x4(0, bf.asF32x4());
      let bi = bs.loadI32x4(0).bits();
      bs.storeI32x4(0, bi.asI32x4());
      return sinkF32(vf) as i32 + sinkI32(vi);
    }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const wasm = result.wasm!;
    // The emitter's enumerated 0xFD vocabulary (emit.ts's own constants):
    // the memarg forms 0/11, the literal vector 12 (the constant splat's
    // shape), the splats 17/19, the lane forms 27/28/31/32, the bit ops
    // 78/80/81, and the arithmetic 174..233 the tables name.
    const EMITTED_SUBS = new Set([
      0, 11, 12, 17, 19, 27, 28, 31, 32, 78, 80, 81,
      174, 177, 181, 224, 225, 227, 228, 229, 230, 231, 232, 233,
    ]);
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
    /** Independent decode of one body, collecting every 0xFD sub-opcode. */
    const subsOf = (b: Uint8Array): number[] => {
      const subs: number[] = [];
      let pc = 0;
      const [localGroups, afterLocals] = readU32(b, 0);
      pc = afterLocals;
      for (let g = 0; g < localGroups; g++) {
        const [, afterCount] = readU32(b, pc);
        pc = afterCount + 1;
      }
      while (pc < b.length) {
        const op = b[pc++]!;
        if (op === 0x02 || op === 0x03 || op === 0x04) {
          const [, next] = readS32Decode(b, pc);
          pc = next;
        } else if (op === 0x10) {
          const [, next] = readU32(b, pc);
          pc = next;
        } else if (op === 0x11) {
          const [, afterType] = readU32(b, pc);
          pc = afterType + 1;
        } else if (op >= 0x28 && op <= 0x3e) {
          const [, a1] = readU32(b, pc);
          const [, a2] = readU32(b, a1);
          pc = a2;
        } else if (op === 0xfd) {
          const [sub, next] = readU32(b, pc);
          pc = next;
          subs.push(sub);
          if (sub === 0 || sub === 11) {
            const [, a1] = readU32(b, pc);
            const [, a2] = readU32(b, a1);
            pc = a2;
          } else if (sub >= 21 && sub <= 34) {
            const [, a1] = readU32(b, pc);
            pc = a1;
          } else if (sub === 12 || sub === 13) {
            pc += 16;
          }
        } else {
          // Everything else the emitter writes is immediate-free at the
          // shapes this module produces (consts carry no 0xFD prefix byte).
        }
      }
      if (pc !== b.length) throw new Error("independent decode did not end with the body");
      return subs;
    };
    const readS32Decode = (b: Uint8Array, p: number): [number, number] => {
      let r = 0, s = 0;
      for (;;) {
        const x = b[p++]!;
        r |= (x & 0x7f) << s;
        s += 7;
        if ((x & 0x80) === 0) break;
      }
      return [r, p];
    };
    let p = 8;
    let scanned = 0;
    const seen = new Set<number>();
    while (p < wasm.length) {
      const id = wasm[p++]!;
      const [size, after] = readU32(wasm, p);
      p = after;
      if (id === 10) {
        const [count, afterCount] = readU32(wasm, p);
        let q = afterCount;
        for (let i = 0; i < count; i++) {
          const [bodySize, afterSize] = readU32(wasm, q);
          q = afterSize;
          const body = wasm.subarray(q, q + bodySize);
          // (a) the scanner's structural checksum holds on the body.
          scanBodyCalls(body.slice());
          // (b) every 0xFD sub-opcode the body carries is one the emitter
          // writes — 13 (i8x16.shuffle) never occurs.
          for (const sub of subsOf(body)) seen.add(sub);
          scanned += 1;
          q += bodySize;
        }
      }
      p += size;
    }
    assert.ok(scanned > 1, "the SIMD module has several bodies");
    assert.ok(seen.size > 0, "the surface produced SIMD instructions");
    for (const sub of seen) {
      assert.ok(
        EMITTED_SUBS.has(sub),
        `emitted 0xFD sub-opcode ${sub} is outside the emitter's vocabulary (13 would be a live arm, not a dead one)`,
      );
    }
    assert.ok(seen.has(12), "the constant splat's v128.const reached the scanner (the decode arm is live)");
    assert.ok(!seen.has(13), "i8x16.shuffle never reaches the scanner");
  });
});
