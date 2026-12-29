import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  compileProject,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * The typed scalar loads and stores over byte storage (`loadI32` and its
 * seventeen siblings on `Bytes`, `Array[byte]` and `Slice[byte]`): the
 * behavior end to end (every form's value, the little-endian byte order,
 * the unaligned offsets, the sub-range independence), the bounds law (the
 * whole width must fit; the record names the offset and the length; the
 * Unchecked hatch skips the check and nothing else), the carrier law
 * (byte storage alone — the word-wide arrays refuse, and the narrow scalar
 * arrays keep their word-wide layout), the refusals (no 8-bit float scalar
 * type), and the IR pins (exactly one wasm load or store instruction per
 * site, and the checked form's two-compare window check shape).
 *
 * Every form lowers to ONE plain wasm memory instruction — no SIMD
 * capability is demanded, so these tests run on any engine.
 */

/** Compile, run main, return { stdout, liveObjects, ok, diags }. */
async function runMain(
  source: string,
): Promise<{ stdout: string; live: number; ok: boolean; value: number; diags: string[] }> {
  const result = compile(source);
  if (!result.ok) {
    return { stdout: "", live: -1, ok: false, value: 0, diags: result.diagnostics.map((d) => d.message) };
  }
  let stdout = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    stdout += chunk;
  });
  const value = Number((instance.exports["main"] as () => unknown)());
  return { stdout, live: (instance.exports["__rho_live_objects"] as () => number)(), ok: true, value, diags: [] };
}

/** Compile and read the trap record left behind by a trapping main. */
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

const FILL = (n: number, v = 0): string =>
  ["let mut i = 0;", `while i < ${n} { b.push(${v}); i += 1; }`].join("\n");

describe("typed scalar loads and stores: every form round-trips on Bytes", () => {
  it("answers every form's own value, sign- or zero-extending as the name says", async () => {
    const { ok, value, live } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(34)}
        b.storeI8(0, -5);
        b.storeU8(1, 250);
        b.storeI16(2, -300);
        b.storeU16(4, 65530);
        b.storeI32(6, -70000);
        b.storeU32(10, 4294967290);
        b.storeI64(14, 5000000000);
        b.storeF32(22, 1.5);
        b.storeF64(26, -2.25);
        let mut bad = 0;
        if b.loadI8(0) != -5 { bad = 1; }
        if b.loadU8(1) != 250 { bad = 2; }
        if b.loadI16(2) != -300 { bad = 3; }
        if b.loadU16(4) != 65530 { bad = 4; }
        if b.loadI32(6) != -70000 { bad = 5; }
        if b.loadU32(10) != 4294967290 { bad = 6; }
        if b.loadI64(14) != 5000000000 { bad = 7; }
        if b.loadF32(22) != 1.5 { bad = 8; }
        if b.loadF64(26) != -2.25 { bad = 9; }
        return bad;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0, "every form answers its stored value");
    assert.equal(live, 0, "no leaks across the whole surface");
  });

  it("the store truncates exactly the form's width (the wrapping narrow)", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8, 255)}
        b.storeI8(0, -5);
        if b.get(0) as i32 != 251 { return 1; }
        if b.get(1) as i32 != 255 { return 2; }
        b.storeU16(2, 65530);
        if b.get(2) as i32 != 250 { return 3; }
        if b.get(3) as i32 != 255 { return 4; }
        b.storeI32(4, 305419896);
        if b.get(4) as i32 != 120 { return 5; }
        if b.get(7) as i32 != 18 { return 6; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0, "each store keeps exactly its own bytes");
  });
});

describe("typed scalar loads and stores: alignment and byte order", () => {
  it("offsets 1, 3 and 7 answer the same value as the 0-aligned read", async () => {
    // The buffer's data starts 8-aligned (the allocator's floor), so the
    // 0-offset read is an aligned access and the odd offsets prove the
    // arbitrary-offset law: the same one instruction answers wherever the
    // width lands.
    // One buffer per offset: the same value lands at 0, 1, 3 and 7 and each
    // read answers it, whatever the width's alignment.
    const { ok, value } = await runMain(`
      fn make() -> Bytes {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 16 { b.push(0); i += 1; }
        return b;
      }
      fn main() -> i32 {
        let mut b0 = make();
        b0.storeI32(0, 16909060);
        let mut b1 = make();
        b1.storeI32(1, 16909060);
        let mut b3 = make();
        b3.storeI32(3, 16909060);
        let mut b7 = make();
        b7.storeI32(7, 16909060);
        let mut bl = make();
        bl.storeI64(1, 5000000000);
        if b0.loadI32(0) != 16909060 { return 1; }
        if b1.loadI32(1) != 16909060 { return 2; }
        if b1.loadU32(1) != 16909060 { return 3; }
        if b3.loadI32(3) != 16909060 { return 4; }
        if b3.loadF32(3) != f32.fromBits(16909060) { return 5; }
        if b7.loadI32(7) != 16909060 { return 6; }
        if bl.loadI64(1) != 5000000000 { return 7; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });

  it("a stored i32 reads back the same through a Bytes window beginning one byte before it", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(20)}
        b.storeI32(5, -70000);
        if b.loadI32(5) != -70000 { return 1; }
        // The 16-byte window at 1 carries the stored word as its second
        // lane (lane k is bytes 1 + 4k..4k+4 — lane 1 is exactly the word at
        // 5..8; little-endian, the lane order IS the byte order).
        let lane = b.loadI32x4(1).bits().i32x4ExtractLane(1);
        if lane != -70000 { return 2; }
        // The 8-byte window beginning one byte before the word (at 4),
        // widened into u16 lanes: its lane 1 is the word's low half.
        let half = b.load8x8U(4).bits().i16x8ExtractLaneU(1);
        if half != 144 { return 3; }
        return 0;
      }
    `);
    assert.equal(ok, true, "the scalar, lane and widened reads answer the same bits");
    assert.equal(value, 0);
  });

  it("the narrow forms see the same little-endian bytes the wide form wrote", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8)}
        b.storeI32(2, -70000);
        // -70000 = 0xFFFEEE90: the low byte 0x90 first, then 0xEE, 0xFE, 0xFF.
        if b.loadU8(2) != 144 { return 1; }
        if b.loadI8(2) != -112 { return 2; }
        if b.loadU16(2) != 61072 { return 3; }
        if b.loadI16(4) != -2 { return 4; }
        if b.loadU8(5) != 255 { return 5; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });
});

describe("typed scalar loads and stores: carriers", () => {
  it("Array[byte] carries the same surface at unaligned offsets", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        let mut i = 0;
        while i < 16 { a.push(0); i += 1; }
        a.storeI32(1, 16909060);
        a.storeI16(9, -300);
        a.storeI8(11, -1);
        if a.loadI32(1) != 16909060 { return 1; }
        if a.loadI16(9) != -300 { return 2; }
        if a.loadI8(11) != -1 { return 3; }
        let mut f: Array[byte] = Array.new();
        let mut j = 0;
        while j < 12 { f.push(0); j += 1; }
        f.storeF32(3, 0.5);
        if f.loadF32(3) != 0.5 { return 4; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });

  it("Slice[byte] indexes bytes INSIDE the view, independently of the bytes around it", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(0); i += 1; }
        let mut s = b[4..20];
        s.storeI32(3, 305419896);
        s.storeI16(1, -2);
        if s.loadI32(3) != 305419896 { return 1; }
        if s.loadI16(1) != -2 { return 2; }
        // The same bytes through the owner's offsets (view start 4).
        if b.loadI32(7) != 305419896 { return 3; }
        if b.loadI16(5) != -2 { return 4; }
        // The bytes before and after the writes are untouched: a sub-range
        // loads and stores independently of its surroundings.
        if b.loadU32(0) != 0 { return 5; }
        if b.loadU8(4) != 0 { return 6; }
        if b.loadU8(11) != 0 { return 7; }
        if b.loadU32(20) != 0 { return 8; }
        if b.loadU32(12) != 0 { return 9; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });

  it("two views over separate buffers store independently; the owner reads through", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b1 = Bytes.new();
        let mut i = 0;
        while i < 8 { b1.push(0); i += 1; }
        let mut b2 = Bytes.new();
        i = 0;
        while i < 8 { b2.push(0); i += 1; }
        let mut lo = b1[0..8];
        let mut hi = b2[0..8];
        lo.storeI32(0, 111);
        hi.storeI32(0, 222);
        if lo.loadI32(0) != 111 { return 1; }
        if hi.loadI32(0) != 222 { return 2; }
        // The owners read the views' writes (reads observe a live view).
        if b1.loadI32(0) != 111 { return 3; }
        if b2.loadI32(0) != 222 { return 4; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });

  it("a Slice[byte] over an Array[byte] works through the same surface", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        let mut i = 0;
        while i < 12 { a.push(0); i += 1; }
        let mut s = a[2..10];
        s.storeF64(0, 2.5);
        if s.loadF64(0) != 2.5 { return 1; }
        if a.loadF64(2) != 2.5 { return 2; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });
});

describe("typed scalar loads and stores: the bounds law", () => {
  it("a width ending exactly at the last byte succeeds; one crossing it traps", async () => {
    const good = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8, 7)}
        return b.loadI32(4);
      }
    `);
    assert.equal(good.ok, true);
    assert.equal(good.value, 7 * 0x01010101, "the whole width inside the buffer answers");

    const record = await trapRecord(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8, 7)}
        return b.loadI32(5);
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.indexSigned, 5, "the record names the offset");
    assert.equal(record.length, 8, "the record names the byte length");
  });

  it("every form's width is the bound: i64 at len-8 fits, at len-7 traps", async () => {
    const good = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8)}
        b.storeI64(0, 5);
        return b.loadI64(0) as i32;
      }
    `);
    assert.equal(good.value, 5, "the 8-byte width fills the 8-byte buffer exactly");

    // One byte past each form's last-fitting offset: the record names the
    // offset and the length.
    const cases: [string, number][] = [
      ["loadI16", 7],
      ["loadU16", 7],
      ["loadI32", 5],
      ["loadU32", 5],
      ["loadI64", 1],
      ["loadF32", 5],
      ["loadF64", 1],
    ];
    for (const [form, offset] of cases) {
      const record = await trapRecord(`
        fn main() -> i32 {
          let mut b = Bytes.new();
          ${FILL(8)}
          let v = b.${form}(${offset});
          return 0;
        }
      `);
      assert.equal(record.kind, TRAP_KIND_INDEX_OOB, `${form} at the first crossing offset traps`);
      assert.equal(record.indexSigned, offset, `${form}'s record names the offset`);
      assert.equal(record.length, 8, `${form}'s record names the length`);
    }

    const stores = await trapRecord(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8)}
        b.storeF64(2, 1.0);
        return 0;
      }
    `);
    assert.equal(stores.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(stores.indexSigned, 2);
    assert.equal(stores.length, 8, "a store's record names the offset and the length the same way");
  });

  it("a negative offset traps with the signed offset in the record", async () => {
    const record = await trapRecord(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8)}
        let mut n = 0 - 3;
        return b.loadI32(n);
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.indexSigned, -3);
    assert.equal(record.length, 8);
  });

  it("an empty buffer refuses every width", async () => {
    const record = await trapRecord(`
      fn main() -> i32 {
        let b = Bytes.new();
        return b.loadU8(0);
      }
    `);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(record.length, 0);
  });

  it("the Unchecked hatch skips the check and nothing else", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8, 7)}
        b.storeI32Unchecked(0, 305419896);
        return b.loadI32Unchecked(0);
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 305419896, "the hatch reads and writes the same bytes, check-free");

    // The store twins' value law is the checked twins': same widths, same
    // little-endian bytes.
    const { ok: ok2, value: v2 } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(16)}
        b.storeU16Unchecked(0, 65530);
        b.storeI16Unchecked(2, -300);
        b.storeU32Unchecked(4, 4294967290);
        b.storeF64Unchecked(8, -2.25);
        let mut bad = 0;
        if b.loadU16(0) != 65530 { bad = 1; }
        if b.loadI16(2) != -300 { bad = 2; }
        if b.loadU32(4) != 4294967290 { bad = 3; }
        if b.loadF64(8) != -2.25 { bad = 4; }
        return bad;
      }
    `);
    assert.equal(ok2, true);
    assert.equal(v2, 0);
  });

  it("the Unchecked slice hatches skip the view's check and nothing else", async () => {
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(24)}
        let mut s = b[4..20];
        s.storeI32Unchecked(3, 305419896);
        return s.loadI32Unchecked(3);
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 305419896);
  });
});

describe("typed scalar loads and stores: the view and slice laws", () => {
  it("loads are observing reads over a live slice view; stores demand a mutable place", () => {
    // A store through a `let` binding is the mut law's refusal.
    const frozen = check(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8)}
        let s = b[0..8];
        s.storeI32(0, 1);
        return 0;
      }
    `);
    assert.equal(frozen.ok, false);
    assert.ok(frozen.diagnostics.some((d) => d.code === "E0216"), "an immutable view refuses a store");

    // A load through the same view is a read: fine.
    const reading = check(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(8)}
        let s = b[0..8];
        return s.loadI32(0);
      }
    `);
    assert.equal(reading.ok, true, "a load is an observing read");
  });

  it("runs clean and leak-free in a loop over all three carriers", async () => {
    const { ok, value, live } = await runMain(`
      fn sumBytes(b: Bytes) -> i64 {
        let mut total: i64 = 0;
        let mut off = 0;
        while off + 4 <= b.len() {
          total += b.loadI32(off);
          off += 4;
        }
        return total;
      }
      fn sumBytesView(b: Bytes) -> i64 {
        let mut s = b[0..b.len()];
        let mut total: i64 = 0;
        let mut off = 0;
        while off + 4 <= s.len() {
          total += s.loadI32(off);
          off += 4;
        }
        return total;
      }
      fn sumByteView(a: Array[byte]) -> i64 {
        let mut s = a[0..a.len()];
        let mut total: i64 = 0;
        let mut off = 0;
        while off + 4 <= s.len() {
          total += s.loadI32(off);
          off += 4;
        }
        return total;
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 40 { b.push(0); i += 1; }
        i = 0;
        while i < 40 { b.storeU8(i, i as byte); i += 1; }
        let mut a: Array[byte] = Array.new();
        let mut j = 0;
        while j < 40 { a.push(j as byte); j += 1; }
        let s1 = sumBytes(b);
        let s2 = sumBytesView(b);
        let s3 = sumByteView(a);
        // Every arm walks the same i32 reads over the same bytes.
        if s1 != 3536371380 { return 1; }
        if s2 != s1 { return 2; }
        if s3 != s1 { return 3; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0, "the same bytes through all three carriers");
    assert.equal(live, 0, "no leaks across the borrowed sites");
  });
});

describe("typed scalar loads and stores: the carrier and refusal laws", () => {
  it("refuses the word-wide array carriers: byte offsets are byte storage's surface", () => {
    for (const [src, needle] of [
      ["fn main() -> i32 { let mut a: Array[i32] = Array.new(); a.push(1); return a.loadI32(0); }", "only defined on Array[byte]"],
      ["fn main() -> i32 { let mut a: Array[f32] = Array.new(); a.push(1.0); return a.loadF32(0) as i32; }", "only defined on Array[byte]"],
      ["fn main() -> i32 { let mut a: Array[i8] = Array.new(); a.push(1); return a.loadI8(0); }", "only defined on Array[byte]"],
    ] as [string, string][]) {
      const result = check(src);
      assert.equal(result.ok, false, src);
      assert.ok(
        result.diagnostics.some((d) => d.code === "E0230" && d.message.includes(needle)),
        JSON.stringify(result.diagnostics.map((d) => d.message)),
      );
    }
  });

  it("refuses the element-view carriers: a Slice[T] view answers only Slice[byte]", () => {
    for (const [src, needle] of [
      ["fn main() -> i32 { let mut a: Array[i32] = Array.new(); a.push(1); let s = a[0..1]; return s.loadI32(0); }", "only defined on Slice[byte]"],
      ["fn main() -> i32 { let mut a: Array[f32] = Array.new(); a.push(1.0); let s = a[0..1]; return s.loadF32(0) as i32; }", "only defined on Slice[byte]"],
    ] as [string, string][]) {
      const result = check(src);
      assert.equal(result.ok, false, src);
      assert.ok(
        result.diagnostics.some((d) => d.code === "E0230" && d.message.includes(needle)),
        JSON.stringify(result.diagnostics.map((d) => d.message)),
      );
    }
  });

  it("refuses the value type a form does not name", () => {
    const result = check(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(4)}
        b.storeI8(0, 300);
        return 0;
      }
    `);
    assert.equal(result.ok, false);
    // A literal adapts to the expected type (the element law's own literal
    // rule); a TYPED value of the wrong width refuses.
    const result2 = check(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(4)}
        let x = 1;
        b.storeF32(0, x);
        return 0;
      }
    `);
    assert.equal(result2.ok, false, "an i32 value does not ride an f32 slot");
    const result3 = check(`
      fn main() -> i32 {
        let mut b = Bytes.new();
        ${FILL(4)}
        let x = 1.0;
        b.storeI32(0, x);
        return 0;
      }
    `);
    assert.equal(result3.ok, false, "a float does not ride an i32 slot");
  });

  it("refuses wrong arities with the E0230 voice", () => {
    const result = check("fn main() -> i32 { let mut b = Bytes.new(); return b.loadI32(); }");
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.code === "E0230" && d.message.includes("expects 1 argument(s)")));
    const result2 = check("fn main() -> i32 { let mut b = Bytes.new(); b.storeI32(0); return 0; }");
    assert.equal(result2.ok, false);
    assert.ok(result2.diagnostics.some((d) => d.code === "E0230" && d.message.includes("expects 2 argument(s)")));
  });

  it("no 8-bit float scalar type joins the language", () => {
    for (const name of ["f8", "f8e4m3", "f8e5m2", "e4m3", "e5m2"]) {
      const result = check(`fn main() -> i32 { let f: ${name} = 0; return 0; }`);
      assert.equal(result.ok, false, `${name} is not a type`);
      assert.ok(
        result.diagnostics.some((d) => d.code === "E0207"),
        `${name} is the unknown-type refusal, not a silent alias`,
      );
    }
  });

  it("the narrow scalar arrays keep their word-wide layout (no packed spelling joins)", async () => {
    // The word-wide arrays admit the narrow scalars and answer their own
    // values; the layout pin is the IR census below (the element stride
    // stays the 4-byte word slot, the loads stay word loads).
    const { ok, value } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[i8] = Array.new();
        a.push(-3);
        let mut c: Array[u16] = Array.new();
        c.push(65535);
        let mut d: Array[i16] = Array.new();
        d.push(-300);
        if a.get(0) != -3 { return 1; }
        if c.get(0) != 65535 { return 2; }
        if d.get(0) != -300 { return 3; }
        return 0;
      }
    `);
    assert.equal(ok, true);
    assert.equal(value, 0);
  });

  it("the lane windows' Unchecked twins exist for every width a stored dtype uses", () => {
    // The stored dtypes use 1-byte cells (i8, byte, the 8-bit floats as
    // bytes), 2-byte cells (i16, u16, f16, bf16), and the word/wide 4- and
    // 8-byte cells — the window surface's Unchecked twins must cover them
    // all over byte storage (Bytes and the byte view) and over the typed
    // arrays the wider rows ride. Two compiles pin every name's existence
    // (one binding yields one root view, so the Bytes arm and the byte-view
    // arm do not share a buffer).
    const bytesArm = `
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 64 { b.push(0); i += 1; }
        // 1-byte cells: the I8x16 windows.
        b.storeI8x16Unchecked(0, 0.i8x16Splat().asI8x16());
        let _ = b.loadI8x16Unchecked(0).bits();
        // 2-byte cells: the I16x8 windows.
        b.storeI16x8Unchecked(16, 0.i16x8Splat().asI16x8());
        let _ = b.loadI16x8Unchecked(16).bits();
        // 4-byte cells: the F32x4/I32x4 windows.
        b.storeF32x4Unchecked(32, 0.0f32.f32x4Splat().asF32x4());
        let _ = b.loadF32x4Unchecked(32).bits();
        b.storeI32x4Unchecked(32, 0.i32x4Splat().asI32x4());
        let _ = b.loadI32x4Unchecked(32).bits();
        // 8-byte cells: the F64x2/I64x2 windows.
        b.storeF64x2Unchecked(48, 0.0f64.f64x2Splat().asF64x2());
        let _ = b.loadF64x2Unchecked(48).bits();
        b.storeI64x2Unchecked(48, 0i64.i64x2Splat().asI64x2());
        let _ = b.loadI64x2Unchecked(48).bits();
        // The extended loads (an 8-byte window): the Unchecked twins.
        let _ = b.load8x8UUnchecked(0).bits();
        let _ = b.load16x4UUnchecked(0).bits();
        let _ = b.load32x2UUnchecked(0).bits();
        // The typed arrays the word rows ride: the 4-byte row through
        // Array[i32]/Array[f32], the 8-byte row through Array[i64]/Array[f64]
        // (the unsigned rows and the bitcast families ride the same windows).
        let mut a32: Array[i32] = Array.new();
        let mut k = 0;
        while k < 8 { a32.push(0); k += 1; }
        a32.storeI32x4Unchecked(0, 0.i32x4Splat().asI32x4());
        let _ = a32.loadI32x4Unchecked(0).bits();
        let mut af: Array[f32] = Array.new();
        k = 0;
        while k < 8 { af.push(0.0); k += 1; }
        af.storeF32x4Unchecked(0, 0.0f32.f32x4Splat().asF32x4());
        let _ = af.loadF32x4Unchecked(0).bits();
        let mut a64: Array[i64] = Array.new();
        k = 0;
        while k < 4 { a64.push(0); k += 1; }
        a64.storeI64x2Unchecked(0, 0i64.i64x2Splat().asI64x2());
        let _ = a64.loadI64x2Unchecked(0).bits();
        let mut ad: Array[f64] = Array.new();
        k = 0;
        while k < 4 { ad.push(0.0); k += 1; }
        ad.storeF64x2Unchecked(0, 0.0f64.f64x2Splat().asF64x2());
        let _ = ad.loadF64x2Unchecked(0).bits();
        // The half-storage rows (f16, bf16 — 2-byte cells) ride the i16x8
        // windows over Array[f16]/Array[bf16].
        let mut ah: Array[f16] = Array.new();
        k = 0;
        while k < 8 { ah.push(f16.fromBits(0)); k += 1; }
        ah.storeI16x8Unchecked(0, 0.i16x8Splat().asI16x8());
        let _ = ah.loadI16x8Unchecked(0).bits();
        return 0;
      }
    `;
    const bytesResult = check(bytesArm);
    assert.equal(bytesResult.ok, true, JSON.stringify(bytesResult.diagnostics.map((d) => `${d.code} ${d.message}`)));

    const sliceArm = `
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 64 { b.push(0); i += 1; }
        let mut s = b[0..64];
        s.storeI8x16Unchecked(0, 0.i8x16Splat().asI8x16());
        let _ = s.loadI8x16Unchecked(0).bits();
        s.storeI16x8Unchecked(16, 0.i16x8Splat().asI16x8());
        let _ = s.loadI16x8Unchecked(16).bits();
        s.storeF32x4Unchecked(32, 0.0f32.f32x4Splat().asF32x4());
        let _ = s.loadF32x4Unchecked(32).bits();
        s.storeI32x4Unchecked(32, 0.i32x4Splat().asI32x4());
        let _ = s.loadI32x4Unchecked(32).bits();
        s.storeF64x2Unchecked(48, 0.0f64.f64x2Splat().asF64x2());
        let _ = s.loadF64x2Unchecked(48).bits();
        s.storeI64x2Unchecked(48, 0i64.i64x2Splat().asI64x2());
        let _ = s.loadI64x2Unchecked(48).bits();
        let _ = s.load8x8UUnchecked(0).bits();
        let _ = s.load16x4UUnchecked(0).bits();
        let _ = s.load32x2UUnchecked(0).bits();
        return 0;
      }
    `;
    const sliceResult = check(sliceArm);
    assert.equal(sliceResult.ok, true, JSON.stringify(sliceResult.diagnostics.map((d) => `${d.code} ${d.message}`)));
  });
});

// ---- the IR pins (the acceptance) -----------------------------------------
//
// The census DECODES the module's code section op by op (the scanner's
// immediate discipline) and counts instructions; the DELTA between two
// compilations that differ only in the one access site isolates exactly what
// the site adds, so wrapper and runtime scaffolding cancel.

function readU32Leb(b: Uint8Array, at: number): [number, number] {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, q];
}

function readS32Leb(b: Uint8Array, at: number): [number, number] {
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
    const [size, after] = readU32Leb(b, p);
    p = after;
    if (id === 10) {
      const [count, q0] = readU32Leb(b, p);
      let q = q0;
      for (let i = 0; i < count; i++) {
        const [bsize, q1] = readU32Leb(b, q);
        bodies.push(b.subarray(q1, q1 + bsize));
        q = q1 + bsize;
      }
    }
    p += size;
  }
  return bodies;
}

interface Op {
  op: number;
  imm?: number;
  /** A decoded memory instruction's (align, offset) memarg. */
  align?: number;
  off?: number;
}

const MEMARG_OPS = new Set([0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b]);
const CONST_OPS = new Set([0x41, 0x42, 0x43, 0x44]);

/** Decode one body into its opcode+immediate stream (throws on drift). */
function decodeBody(body: Uint8Array): Op[] {
  const b = body;
  let pc = 0;
  const [localGroups, afterLocals] = readU32Leb(b, 0);
  pc = afterLocals;
  for (let g = 0; g < localGroups; g++) {
    const [, afterCount] = readU32Leb(b, pc);
    pc = afterCount + 1; // count LEB, then one valtype byte
  }
  const ops: Op[] = [];
  while (pc < b.length) {
    const op = b[pc++]!;
    if (op === 0xfb) {
      const [, after] = readU32Leb(b, pc);
      pc = after;
      ops.push({ op: 0xfb });
      continue;
    }
    if (op === 0xfc || op === 0xfd || op === 0xfe) {
      const [sub, after] = readU32Leb(b, pc);
      pc = after;
      if (op === 0xfd) {
        if (sub === 12) pc += 16; // v128.const payload
        else pc += 2; // memarg
      }
      ops.push({ op: -op * 1000 - sub });
      continue;
    }
    if (CONST_OPS.has(op)) {
      if (op === 0x43) {
        pc += 4;
        ops.push({ op, imm: 0 });
      } else if (op === 0x44) {
        pc += 8;
        ops.push({ op, imm: 0 });
      } else {
        const [v, next] = readS32Leb(b, pc);
        pc = next;
        ops.push({ op, imm: v });
      }
      continue;
    }
    if (MEMARG_OPS.has(op)) {
      const [align, aNext] = readU32Leb(b, pc);
      const [off, oNext] = readU32Leb(b, aNext);
      pc = oNext;
      ops.push({ op, align, off });
      continue;
    }
    if (op === 0x10 || op === 0xd2 || op === 0x12 || op === 0x13 || op === 0x14 || op === 0x11) {
      const [f, fN] = readU32Leb(b, pc);
      pc = fN;
      if (op === 0x11) {
        const [, tN] = readU32Leb(b, pc);
        pc = tN;
      }
      ops.push({ op, imm: f });
      continue;
    }
    if (op === 0x0c || op === 0x0d || op === 0x20 || op === 0x21 || op === 0x22 || op === 0x23 || op === 0x24 || op === 0x25 || op === 0xd3) {
      const [f, fN] = readU32Leb(b, pc);
      pc = fN;
      ops.push({ op, imm: f });
      continue;
    }
    if (op === 0x0e) {
      const [n, nN] = readU32Leb(b, pc);
      pc = nN;
      for (let k = 0; k <= n; k++) {
        const [, tN] = readU32Leb(b, pc);
        pc = tN;
      }
      ops.push({ op: 0x0e });
      continue;
    }
    ops.push({ op });
  }
  return ops;
}

/** All decoded instructions of the module's code section, in order. */
function allOps(wasm: Uint8Array): Op[] {
  const out: Op[] = [];
  for (const body of codeBodies(wasm)) out.push(...decodeBody(body));
  return out;
}

/** Count decoded memory instructions of one opcode+align across the section. */
function countMem(wasm: Uint8Array, opcode: number, align: number): number {
  return allOps(wasm).filter((o) => o.op === opcode && o.align === align).length;
}

/** Count decoded instructions of one opcode across the section. */
function countOp(wasm: Uint8Array, opcode: number): number {
  return allOps(wasm).filter((o) => o.op === opcode).length;
}

/** Count decoded `i32.const N; i32.mul` adjacencies (the stride multiply). */
function countConstMul(wasm: Uint8Array, n: number): number {
  const ops = allOps(wasm);
  let hits = 0;
  for (let i = 0; i + 1 < ops.length; i++) {
    if (ops[i]!.op === 0x41 && ops[i]!.imm === n && ops[i + 1]!.op === 0x6c) hits += 1;
  }
  return hits;
}

const wasmOf = (source: string): Uint8Array => {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
};

function deltaMem(withSite: Uint8Array, without: Uint8Array, opcode: number, align: number): number {
  return countMem(withSite, opcode, align) - countMem(without, opcode, align);
}

function deltaOp(withSite: Uint8Array, without: Uint8Array, opcode: number): number {
  return countOp(withSite, opcode) - countOp(without, opcode);
}

// The nine forms' ONE load and ONE store, as (opcode, memarg align). u8/u16/
// u32 share their signed twin's instruction — u32 IS an i32.load, the
// interpretation rides the type, and the zero-extending forms ARE the
// widening their name says.
const LOAD_OF: Record<string, [number, number]> = {
  i8: [0x2c, 0],
  u8: [0x2d, 0],
  i16: [0x2e, 1],
  u16: [0x2f, 1],
  i32: [0x28, 2],
  u32: [0x28, 2],
  i64: [0x29, 3],
  f32: [0x2a, 2],
  f64: [0x2b, 3],
};
const STORE_OF: Record<string, [number, number]> = {
  i8: [0x3a, 0],
  u8: [0x3a, 0],
  i16: [0x3b, 1],
  u16: [0x3b, 1],
  i32: [0x36, 2],
  u32: [0x36, 2],
  i64: [0x37, 3],
  f32: [0x38, 2],
  f64: [0x39, 3],
};

/**
 * The two programs a site's census compares: with the access, and with the
 * access replaced by a checked read of a DIFFERENT shape — the baseline
 * keeps the same scaffolding (a trapping read, so __rho_trap ships in both
 * arms) while never carrying the site form's own opcode pair, so the
 * decoded-op delta isolates the site.
 */
function loadPair(read: string, form: string): [string, string] {
  const fill = FILL(8);
  const base = (access: string) => `
    fn main() -> i32 {
      let mut b = Bytes.new();
      ${fill}
      ${access}
      return 0;
    }
  `;
  const baseline = form === "i32" || form === "u32"
    ? `if b.loadU8(0) as i32 == 998 { return 2; }`
    : `if b.loadI32(4) as i32 == 998 { return 2; }`;
  return [base(read), base(baseline)];
}

describe("typed scalar loads and stores: the IR pins", () => {
  // The census counts DECODED instructions; the site is located by its own
  // memarg: a constant offset folds into the load/store's memarg offset
  // field (the strength pass's constant-index fold), and the offset 123
  // appears in no other instruction of these small modules. The deltas
  // between two compilations that differ only in the one site's spelling
  // isolate exactly what the site adds — the scaffolding cancels.

  /** Count decoded memory instructions with the exact (opcode, align,
   * offset) memarg — the site's own signature at the constant offset. */
  function countSite(wasm: Uint8Array, opcode: number, align: number): number {
    return allOps(wasm).filter((o) => o.op === opcode && o.align === align && o.off === 123).length;
  }

  /** Count decoded instructions of one opcode across the section. */
  function countOp(wasm: Uint8Array, opcode: number): number {
    return allOps(wasm).filter((o) => o.op === opcode).length;
  }

  function deltaOp(withSite: Uint8Array, without: Uint8Array, opcode: number): number {
    return countOp(withSite, opcode) - countOp(without, opcode);
  }

  it("each load site is exactly ONE wasm load instruction — checked and unchecked", () => {
    // The structured-SSA spelling adds the constant offset arithmetically
    // (the site's address rides the plan's addrLocal form) instead of
    // folding it into the memarg, so the site's census is the DELTA against
    // the same-scaffold baseline — the scaffolding cancels and exactly one
    // site instruction is what remains, checked and unchecked alike.
    // The checked arm's baseline is the trapping read (same runtime, the
    // scaffolding cancels). The unchecked arm's baseline is the UNCHECKED
    // read of a different form — same runtime family (no __rho_trap body),
    // so its scaffolding cancels too; a trapping baseline would ship a
    // different helper set and the module-level counts would drift.
    const uncheckedBaseline = (form: string): string => (form === "i32" || form === "u32" ? `let v = b.loadU8Unchecked(0);` : `let v = b.loadI32Unchecked(4);`);
    for (const [form, [opcode, align]] of Object.entries(LOAD_OF) as [string, [number, number]][]) {
      const cap = form.charAt(0).toUpperCase() + form.slice(1);
      const [checked, baseline] = loadPair(`let v = b.load${cap}(123);`, form);
      assert.equal(deltaMem(wasmOf(checked), wasmOf(baseline), opcode, align), 1, `load${form} is exactly one instruction`);
      const site = wasmOf(`
        fn main() -> i32 {
          let mut b = Bytes.new();
          let mut i = 0;
          while i < 8 { b.push(7); i += 1; }
          let v = b.load${cap}Unchecked(123);
          return 0;
        }
      `);
      const baselineWasm = wasmOf(`
        fn main() -> i32 {
          let mut b = Bytes.new();
          let mut i = 0;
          while i < 8 { b.push(7); i += 1; }
          ${uncheckedBaseline(form)}
          return 0;
        }
      `);
      assert.equal(deltaMem(site, baselineWasm, opcode, align), 1, `load${form}Unchecked is exactly one instruction`);
    }
  });

  it("each store site is exactly ONE wasm store instruction — checked and unchecked", () => {
    const cases: [string, string][] = [
      ["i8", `b.storeI8(123, 1);`],
      ["u8", `b.storeU8(123, 1);`],
      ["i16", `b.storeI16(123, 1);`],
      ["u16", `b.storeU16(123, 1);`],
      ["i32", `b.storeI32(123, 1);`],
      ["u32", `b.storeU32(123, 1);`],
      ["i64", `b.storeI64(123, 1);`],
      ["f32", `b.storeF32(123, 1.0);`],
      ["f64", `b.storeF64(123, 1.0);`],
    ];
    const patterns: Record<string, [number, number]> = STORE_OF;
    // The site census is the delta against the same-scaffold baseline (the
    // structured-SSA spelling adds the constant offset arithmetically, so
    // the memarg no longer carries the site's offset): the scaffolding
    // cancels and exactly one site store is what remains.
    for (const [form, access] of cases) {
      const [opcode, align] = patterns[form]!;
      const [checked, baseline] = loadPair(access, "i32");
      assert.equal(deltaMem(wasmOf(checked), wasmOf(baseline), opcode, align), 1, `store${form} is exactly one instruction`);
      const [unchecked, baseline2] = loadPair(access.replace("(", "Unchecked("), "i32");
      assert.equal(deltaMem(wasmOf(unchecked), wasmOf(baseline2), opcode, align), 1, `${access.replace("(", "Unchecked(").trim()} is exactly one instruction`);
    }
  });

  it("the checked form's check is the whole width's two unsigned arms", () => {
    // loadI64's width makes the check's own constants (8, then 7 = width-1)
    // distinctive against every other compare this small body carries (the
    // fill loop's bound rides br_if, never an if-block). The two arms are
    // pinned as the CONTIGUOUS decoded sequences the emitter writes:
    // [const width, lt_u, if] — len <u width: the always-trap arm — and
    // [len load, const width-1, sub, ge_u, if, block] — idx >=u len-(width-1):
    // the tail arm. Each if's cold path is one trap call.
    // The fill constructor keeps the body free of loop compares, so the
    // check's own constants are the body's only `if`-fed compares.
    const checked = wasmOf(`
      fn main() -> i32 {
        let mut b = Bytes.new(8, 7);
        if b.loadI64(123) as i64 == 997 { return 1; }
        return 0;
      }
    `);
    const unchecked = wasmOf(`
      fn main() -> i32 {
        let mut b = Bytes.new(8, 7);
        if b.loadI64Unchecked(123) as i64 == 997 { return 1; }
        return 0;
      }
    `);
    // The site's body: the one carrying an i64.load of the window width
    // beside the probe's own i64.const 997 — the structured-SSA spelling
    // adds the constant offset arithmetically (the memarg's offset is 0),
    // so the (opcode, align) signature plus the probe's own const is the
    // body's identity, the same vocabulary the delta censuses above use.
    const siteOf = (wasm: Uint8Array): Op[] => {
      for (const body of codeBodies(wasm)) {
        const ops = decodeBody(body);
        if (ops.some((o) => o.op === 0x29 && o.align === 3) && ops.some((o) => o.op === 0x42 && Number(o.imm) === 997)) {
          return ops;
        }
      }
      return [];
    };
    const checkedOps = siteOf(checked);
    const uncheckedOps = siteOf(unchecked);
    assert.ok(checkedOps.length > 0 && uncheckedOps.length > 0, "both site bodies are found");
    const hasSeq = (ops: Op[], seq: Op[]): number => {
      let hits = 0;
      outer: for (let i = 0; i + seq.length <= ops.length; i++) {
        for (let k = 0; k < seq.length; k++) {
          const a = ops[i + k]!;
          const b = seq[k]!;
          if (a.op !== b.op) continue outer;
          if (b.imm !== undefined && a.imm !== b.imm) continue outer;
          if (b.align !== undefined && a.align !== b.align) continue outer;
        }
        hits += 1;
      }
      return hits;
    };
    // The window's two arms, after the strength pass's signed refinement of
    // the compares: i32.const 8; i32.lt_s; if — len < width, the
    // always-trap arm — and i32.const 7; i32.sub; i32.ge_u; if —
    // idx >=u len - (width - 1), the tail arm.
    assert.equal(hasSeq(checkedOps, [{ op: 0x41, imm: 8 }, { op: 0x49 }, { op: 0x04 }]), 1, "len < width, branching to its cold path");
    assert.equal(
      hasSeq(checkedOps, [{ op: 0x41, imm: 7 }, { op: 0x6b }, { op: 0x4f }, { op: 0x04 }]),
      1,
      "idx >=u len - (width - 1), branching to its cold path",
    );
    // The unchecked spelling: the one instruction, no check anywhere — no
    // ge_u at all and no width-1 sub in the body.
    assert.equal(uncheckedOps.filter((o) => o.op === 0x4f).length, 0, "no tail-arm compare unchecked");
    assert.equal(hasSeq(uncheckedOps, [{ op: 0x41, imm: 7 }, { op: 0x6b }]), 0, "no width-1 subtraction unchecked");
    // The site itself: exactly one i64.load in each body — the checked
    // arm beside its two compares, the unchecked arm bare (the offset
    // rides the address arithmetic, the memarg carries 0).
    assert.equal(checkedOps.filter((o) => o.op === 0x29 && o.align === 3).length, 1, "the checked site is one i64.load");
    assert.equal(uncheckedOps.filter((o) => o.op === 0x29 && o.align === 3).length, 1, "the unchecked site is the same one i64.load");
  });

  it("the slice site carries the view's own check over the view's own length", async () => {
    // The offset rides a runtime read (the buffer's own first byte), so no
    // analysis can fold the view's check away.
    const checked = wasmOf(`
      fn probe(mut s: Slice[byte], k: i32) -> i32 {
        return s.loadI32(k);
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(7); i += 1; }
        let mut s = b[4..20];
        return probe(s, b.loadU8(0) as i32 / 2);
      }
    `);
    const unchecked = wasmOf(`
      fn probe(mut s: Slice[byte], k: i32) -> i32 {
        return s.loadI32Unchecked(k);
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(7); i += 1; }
        let mut s = b[4..20];
        return probe(s, b.loadU8(0) as i32 / 2);
      }
    `);
    // The slice's check lowers at the IR level: one if, one trap call, and
    // the SIGNED pair (idx < 0; idx > len - width) — the slice subtraction
    // form keeps every compare exact. A runtime index (the probe parameter)
    // keeps the check out of every fold's reach; the deltas cancel whatever
    // scaffolding the two arms share.
    assert.equal(deltaOp(checked, unchecked, 0x04), 1, "the view's check is one if-block");
    assert.equal(deltaOp(checked, unchecked, 0x10), 1, "the if's cold path is one trap call");
    assert.equal(deltaOp(checked, unchecked, 0x48), 1, "idx < 0 (signed low arm)");
    assert.equal(deltaOp(checked, unchecked, 0x4a), 1, "idx > len - width (signed high arm)");
    assert.equal(deltaOp(checked, unchecked, 0x4e), 0, "no unsigned window pair over a slice");
    assert.equal(deltaOp(checked, unchecked, 0x4f), 0, "no unsigned window pair over a slice");
    // The record names the VIEW's length, not the owner's.
    const result = compile(`
      fn probe(mut s: Slice[byte], k: i32) -> i32 {
        return s.loadI32(k);
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(7); i += 1; }
        let mut s = b[4..20];
        return probe(s, 14);
      }
    `);
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 14, "the offset inside the view");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 16, "the record carries the VIEW's length, not the owner's");
  });

  it("the narrow scalar arrays keep their word-wide slot (the layout pin)", () => {
    // Array[i8].get(123) folds the constant index into the memarg of a WORD
    // load — the same one instruction a word-slot family's element read is;
    // a byte-slot spelling would answer with a load8 at the byte offset.
    // The word-wide arrays keep their layout, and no packed spelling joins.
    const i8arm = wasmOf(`
      fn main() -> i32 {
        let mut a: Array[i8] = Array.new();
        a.push(1);
        let v = a.get(123);
        return v as i32;
      }
    `);
    const byteArm = wasmOf(`
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        a.push(1);
        let v = a.get(123);
        return v as i32;
      }
    `);
    // The layout law under the structured-SSA spelling: the constant index
    // no longer folds into the memarg (the offset rides the address
    // arithmetic, the memarg carries 0 — the same spelling the delta
    // censuses above record), so the word-wide slot's proof is the module
    // carrying NO byte-width load anywhere — the i8 element read rides the
    // word-load family whole — while the byte slot's own probe body keeps
    // exactly one byte load at align 0 (its helper twin carries the
    // second).
    const probeBodyOf = (wasm: Uint8Array): Op[] => {
      for (const body of codeBodies(wasm)) {
        const ops = decodeBody(body);
        if (ops.some((o) => o.op === 0x41 && o.imm === 123)) return ops;
      }
      return [];
    };
    assert.equal(allOps(i8arm).filter((o) => o.op === 0x2d).length, 0, "no byte-width load anywhere: the i8 element read rides the word load");
    assert.ok(probeBodyOf(i8arm).some((o) => o.op === 0x28 && o.align === 2), "the probe body reads through the word-load family");
    const byteProbe = probeBodyOf(byteArm);
    assert.equal(byteProbe.filter((o) => o.op === 0x2d).length, 1, "the byte element read is exactly one byte load in the probe's own body");
  });
  it("the slice site carries the view's own check over the view's own length", async () => {
    // The offset rides a runtime read (the buffer's own first byte), so no
    // analysis can fold the view's check away.
    const checked = wasmOf(`
      fn probe(mut s: Slice[byte], k: i32) -> i32 {
        return s.loadI32(k);
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(7); i += 1; }
        let mut s = b[4..20];
        return probe(s, b.loadU8(0) as i32 / 2);
      }
    `);
    const unchecked = wasmOf(`
      fn probe(mut s: Slice[byte], k: i32) -> i32 {
        return s.loadI32Unchecked(k);
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(7); i += 1; }
        let mut s = b[4..20];
        return probe(s, b.loadU8(0) as i32 / 2);
      }
    `);
    // The slice's check lowers at the IR level: one if, one trap call, and
    // the SIGNED pair (idx < 0; idx > len - width) — the slice subtraction
    // form keeps every compare exact. A runtime index (the probe parameter)
    // keeps the check out of every fold's reach; the deltas cancel whatever
    // scaffolding the two arms share.
    assert.equal(deltaOp(checked, unchecked, 0x04), 1, "the view's check is one if-block");
    assert.equal(deltaOp(checked, unchecked, 0x10), 1, "the if's cold path is one trap call");
    assert.equal(deltaOp(checked, unchecked, 0x48), 1, "idx < 0 (signed low arm)");
    assert.equal(deltaOp(checked, unchecked, 0x4a), 1, "idx > len - width (signed high arm)");
    assert.equal(deltaOp(checked, unchecked, 0x4e), 0, "no unsigned window pair over a slice");
    assert.equal(deltaOp(checked, unchecked, 0x4f), 0, "no unsigned window pair over a slice");
    // The record names the VIEW's length, not the owner's.
    const result = compile(`
      fn probe(mut s: Slice[byte], k: i32) -> i32 {
        return s.loadI32(k);
      }
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut i = 0;
        while i < 24 { b.push(7); i += 1; }
        let mut s = b[4..20];
        return probe(s, 14);
      }
    `);
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 14, "the offset inside the view");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 16, "the record carries the VIEW's length, not the owner's");
  });

  it("the narrow scalar arrays keep their word-wide slot (the layout pin)", () => {
    // Array[i8].get(123) folds the constant index into the memarg of a WORD
    // load — the same one instruction a word-slot family's element read is;
    // a byte-slot spelling would answer with a load8 at the byte offset.
    // The word-wide arrays keep their layout, and no packed spelling joins.
    const i8arm = wasmOf(`
      fn main() -> i32 {
        let mut a: Array[i8] = Array.new();
        a.push(1);
        let v = a.get(123);
        return v as i32;
      }
    `);
    const byteArm = wasmOf(`
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        a.push(1);
        let v = a.get(123);
        return v as i32;
      }
    `);
    // The layout law under the structured-SSA spelling: the constant index
    // no longer folds into the memarg (the offset rides the address
    // arithmetic, the memarg carries 0 — the same spelling the delta
    // censuses above record), so the word-wide slot's proof is the module
    // carrying NO byte-width load anywhere — the i8 element read rides the
    // word-load family whole — while the byte slot's own probe body keeps
    // exactly one byte load at align 0 (its helper twin carries the
    // second).
    const probeBodyOf = (wasm: Uint8Array): Op[] => {
      for (const body of codeBodies(wasm)) {
        const ops = decodeBody(body);
        if (ops.some((o) => o.op === 0x41 && o.imm === 123)) return ops;
      }
      return [];
    };
    assert.equal(allOps(i8arm).filter((o) => o.op === 0x2d).length, 0, "no byte-width load anywhere: the i8 element read rides the word load");
    assert.ok(probeBodyOf(i8arm).some((o) => o.op === 0x28 && o.align === 2), "the probe body reads through the word-load family");
    const byteProbe = probeBodyOf(byteArm);
    assert.equal(byteProbe.filter((o) => o.op === 0x2d).length, 1, "the byte element read is exactly one byte load in the probe's own body");
  });
});
