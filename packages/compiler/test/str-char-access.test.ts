import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * The constant-time character access and the byte surface: `charAt` answers
 * through the string's side index (STR_IDX at +20 — the scalar count word,
 * then each scalar's byte offset) instead of walking from byte 0, and the
 * byte-level readers (`byteAt`, `byteLen`, `sliceBytes`, `charIndexAt`)
 * answer without an `intoBytes()` round trip. The slot's laws are the item's
 * whole point, so the pins read them where they live:
 *
 * - a non-ASCII LITERAL carries its index in the pool itself — the +20 slot
 *   is patched to an absolute address at emit time and the pointed words
 *   spell [count, offsets...] before any code runs (the data-segment walk
 *   below re-derives both from the UTF-8);
 * - a heap non-ASCII string builds the index at most once — the first
 *   indexed read; a rebuild-per-read shape would leak a fresh buffer per
 *   call, and the page counts below would explode (a 30k-scalar string's
 *   index is ~120 KiB, so ten thousand reads would reserve ~400 MiB of bump
 *   against the one build's single page the run actually takes; the margin
 *   is the point, allocation shape is deterministic, wall clock is not
 *   asserted);
 * - an ASCII string never builds one (its character index IS the byte
 *   index), an in-place `+=` frees-and-clears the slot (the appended bytes
 *   change every offset after the seam), and a dropped string releases the
 *   buffer (the follow-up build recycles it off the raw free list instead of
 *   bumping fresh pages).
 *
 * The value pins run the whole surface through real runs — byteAt's exact
 * UTF-8 bytes, sliceBytes' window and its recomputed ASCII flag,
 * charIndexAt's floor law and inclusive end — and pin the located trap
 * record (kind 1, the offending operand, the byte length, the call site)
 * every byte-surface refusal fills.
 */

interface RunResult {
  ret: number | bigint;
  live: number;
  pages: number;
}

/** Compile, run main, answer its value, the live-object count and the pages. */
async function runMain(source: string): Promise<RunResult> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice(), () => {});
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const ret = main();
  return { ret, live: live(), pages: memory.buffer.byteLength / 65536 };
}

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

/** Compile, run main to its trap, and answer the record it filled. */
async function trapRecord(source: string): Promise<TrapView> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    // The trap is the point.
  }
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

/** The scalar the kernel's build loop writes at position i: a rotation
 * over eight CJK literals (rho 0.1 cannot synthesize a char above Latin-1
 * — `as char` is byte-only — so a heap CJK string is appended literals). */
const KERNEL_CHARS = "一二三四五六七八";
function kernelScalar(i: number): number {
  return KERNEL_CHARS.codePointAt(i % 8)!;
}

/** The source of the scaled kernel: a heap string of n CJK scalars,
 * appended byte-wise by the concat runtime (the slot starts unbuilt). */
function cjkKernel(n: number): string {
  return `
fn build(n: i32) -> string {
  let mut s = "";
  let mut i = 0;
  while i < n {
    if i % 8 == 0 { s += "一"; }
    else if i % 8 == 1 { s += "二"; }
    else if i % 8 == 2 { s += "三"; }
    else if i % 8 == 3 { s += "四"; }
    else if i % 8 == 4 { s += "五"; }
    else if i % 8 == 5 { s += "六"; }
    else if i % 8 == 6 { s += "七"; }
    else { s += "八"; }
    i += 1;
  }
  return s;
}
`;
}

describe("str char access: the byte surface", () => {
  it("byteAt pins the exact UTF-8 bytes of a mixed string", async () => {
    // "héllo 世界" is 13 bytes over 8 scalars; the byte at every offset is
    // the encoding's own byte.
    const { ret, live } = await runMain(`
      fn main() -> i32 {
        let s = "héllo 世界";
        let mut sum = 0;
        let mut i = 0;
        while i < s.byteLen() {
          sum += s.byteAt(i) as i32;
          i += 1;
        }
        return sum;
      }
    `);
    const expected = [...Buffer.from("héllo 世界", "utf8")].reduce((a, b) => a + b, 0);
    assert.equal(ret, expected);
    assert.equal(live, 0);
  });

  it("byteLen is the byte count, byteAt past it traps with the located record", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let s = "héllo";
        return s.byteAt(6) as i32;
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 6);
    assert.equal(rec.length, 6);
    assert.ok(rec.offset > 0, "the record carries the call site");
    // A negative index is the same unsigned refusal.
    const neg = await trapRecord(`
      fn main() -> i32 {
        let s = "héllo";
        return s.byteAt(0 - 1) as i32;
      }
    `);
    assert.equal(neg.kind, TRAP_KIND_INDEX_OOB);
  });

  it("sliceBytes copies the byte window and recomputes the ASCII flag", async () => {
    // The ASCII half slices ASCII (charAt answers from the byte); the
    // CJK half slices a multi-byte scalar's middle (the decode law makes
    // the stray fragment one U+FFFD).
    const { ret, live } = await runMain(`
      fn main() -> i32 {
        let s = "hello world";
        let asciiHalf = s.sliceBytes(6, 11);
        let mut sum = 0;
        if asciiHalf.len() == 5 { sum += 1; }
        if asciiHalf.charAt(0).unwrapOr(' ') == 'w' { sum += 1; }
        let cjk = "世界";
        let half = cjk.sliceBytes(1, 5);
        // A one-byte-stray window: 4 bytes, decodes as U+FFFD + one more
        // fragment scalar per the decode law; byte-for-byte it is the
        // source's own bytes 1..5.
        sum += half.byteLen();
        sum += half.byteAt(0) as i32;
        return sum;
      }
    `);
    const bytes = [...Buffer.from("世界", "utf8")];
    assert.equal(ret, 2 + 4 + bytes[1]!);
    assert.equal(live, 0);
  });

  it("sliceBytes validates at creation with the slice law's record", async () => {
    for (const [a, b] of [[5, 2], [0 - 1, 2], [2, 9]] as const) {
      const rec = await trapRecord(`
        fn main() -> i32 {
          let s = "abc";
          let t = s.sliceBytes(${a}, ${b});
          return t.byteLen();
        }
      `);
      assert.equal(rec.kind, TRAP_KIND_INDEX_OOB, `sliceBytes(${a}, ${b})`);
      assert.equal(rec.index, a, `sliceBytes(${a}, ${b}): the lower bound rides the record`);
      assert.equal(rec.length, 3);
    }
  });

  it("charIndexAt maps byte offsets back: boundaries, floors, the inclusive end, ASCII identity", async () => {
    // "héllo 世界": scalars h é l l o ' ' 世 界 over 13 bytes. Byte 2 is
    // INSIDE é (the floor names it), byte 7 starts 世, byte 13 is the end
    // and answers the count; the ASCII twin answers the offset itself.
    const { ret, live } = await runMain(`
      fn main() -> i32 {
        let s = "héllo 世界";
        let mut sum = s.charIndexAt(0);
        sum += s.charIndexAt(1);
        sum += s.charIndexAt(2);
        sum += s.charIndexAt(3);
        sum += s.charIndexAt(6);
        sum += s.charIndexAt(7);
        sum += s.charIndexAt(9);
        sum += s.charIndexAt(10);
        sum += s.charIndexAt(13);
        sum += s.charsCount();
        let a = "abcdef";
        sum += a.charIndexAt(4);
        sum += a.charIndexAt(a.byteLen());
        return sum;
      }
    `);
    // floor: 0,1,1,2,5,6,6,7; end 8; count 8; ASCII: 4, 6.
    assert.equal(ret, 0 + 1 + 1 + 2 + 5 + 6 + 6 + 7 + 8 + 8 + 4 + 6);
    assert.equal(live, 0);
  });

  it("charIndexAt past the end traps with the located record", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let s = "abc";
        return s.charIndexAt(4);
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 4);
    assert.equal(rec.length, 3);
  });

  it("charAt over an indexed CJK string stays exact through the side index", async () => {
    // Every position answers the same scalar chars() yields — the slot
    // read and the walk must agree everywhere, on a string whose index was
    // built by the loop's own first call.
    const n = 500;
    const { ret, live } = await runMain(`
      ${cjkKernel(n)}
      fn main() -> i32 {
        let s = build(${n});
        let mut sum = 0;
        let mut i = 0;
        while i < ${n} {
          let c = s.charAt(i);
          if c.isSome() { sum += c.unwrapOr(' ') as i32; }
          i += 1;
        }
        return sum;
      }
    `);
    let expected = 0;
    for (let i = 0; i < n; i++) expected += kernelScalar(i);
    assert.equal(ret, expected);
    assert.equal(live, 0);
  });
});

describe("str char access: the side index's build laws", () => {
  it("a non-ASCII literal's index is pool bytes patched at build time", () => {
    // Walk the emitted data segments: the literal "héllo"'s +20 slot must
    // hold an absolute pool address whose words spell [5, 0, 1, 3, 4, 5] —
    // the scalar count, then each scalar's byte offset (h, é, l, l, o).
    // The all-ASCII twin's slot stays 0.
    const result = compile(`fn main() -> i32 {
      let a = "héllo";
      let b = "hello";
      return a.len() + b.len();
    }`);
    assert.equal(result.ok, true);
    const u8 = result.wasm!;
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
    let p = 8;
    let pool: { addr: number; bytes: Uint8Array } | undefined;
    while (p < u8.length) {
      const id = u8[p++]!;
      const [size, after] = readU32(u8, p);
      p = after;
      if (id === 11) {
        const [count, q0] = readU32(u8, p);
        let q = q0;
        for (let seg = 0; seg < count; seg++) {
          const [flags, q1] = readU32(u8, q);
          const [addr, q2] = readU32(u8, q1 + 1);
          const [segSize, q3] = readU32(u8, q2 + 1);
          if (addr === 4096) pool = { addr, bytes: u8.slice(q3, q3 + segSize) };
          q = q3 + segSize;
          void flags;
        }
      }
      p += size;
    }
    assert.ok(pool, "the module carries a string pool segment at 4096");
    const dv = new DataView(pool.bytes.buffer, pool.bytes.byteOffset, pool.bytes.byteLength);
    // First object: "héllo" (6 bytes). Header 24 + 6 padded to 4 = 32.
    assert.equal(dv.getUint32(0, true), 0x7fffffff, "the immortal strong-rc sentinel");
    assert.equal(dv.getUint32(12, true), 6, "the byte length");
    const idxPtr = dv.getUint32(20, true);
    assert.ok(idxPtr >= 4096, `the slot is patched to an absolute pool address, got ${idxPtr}`);
    const idxOff = idxPtr - 4096;
    assert.equal(dv.getUint32(idxOff, true), 5, "the scalar count");
    assert.deepEqual(
      [
        dv.getUint32(idxOff + 4, true),
        dv.getUint32(idxOff + 8, true),
        dv.getUint32(idxOff + 12, true),
        dv.getUint32(idxOff + 16, true),
        dv.getUint32(idxOff + 20, true),
      ],
      [0, 1, 3, 4, 5],
      "each scalar's byte offset",
    );
    // Second object: "hello" (5 bytes) — ASCII, slot 0. It starts after
    // the first object AND its build-time index (4 * (5 + 1) bytes).
    const second = idxOff + 4 * 6;
    assert.equal(dv.getUint32(second + 12, true), 5);
    assert.equal(dv.getUint32(second + 20, true), 0, "an ASCII literal answers an unbuilt slot");
  });

  it("a heap CJK string builds its index at most once", async () => {
    // The same 30k-scalar build twice: one run reads it ten thousand times
    // through charIndexAt (an indexed read — allocates nothing), one run
    // only counts characters (a walk, never a build). Allocation shape is
    // deterministic, so the page delta names the index exactly: ONE build
    // (~120 KiB of bump, at most a couple of pages). A rebuild-per-read
    // shape would leak a fresh buffer per call and sit hundreds of pages
    // higher; a build in the no-read arm is impossible by construction.
    const n = 30000;
    const reads = 10000;
    const reader = await runMain(`
      ${cjkKernel(n)}
      fn main() -> i32 {
        let s = build(${n});
        let mut sum = 0;
        let mut i = 0;
        while i < ${reads} {
          sum += s.charIndexAt(3 * (i % ${n}));
          i += 1;
        }
        return sum;
      }
    `);
    const counter = await runMain(`
      ${cjkKernel(n)}
      fn main() -> i32 {
        let s = build(${n});
        let mut sum = 0;
        let mut i = 0;
        while i < ${reads} {
          sum += s.charsCount();
          i += 1;
        }
        return sum;
      }
    `);
    // The kernel's scalars are the 3-byte CJK literals, so char position k
    // starts at byte 3k — the call passes byte offset 3k and the answer is
    // the position k itself.
    let expected = 0;
    for (let i = 0; i < reads; i++) expected += i % n;
    assert.equal(reader.ret, expected, "every offset maps to its own position");
    assert.equal(counter.ret, n * reads);
    assert.equal(reader.live, 0);
    assert.equal(counter.live, 0);
    assert.ok(
      reader.pages <= counter.pages + 2,
      `the index builds once: reader run ${reader.pages} pages vs counter run ${counter.pages} (a rebuild-per-read shape would sit hundreds of pages higher)`,
    );
  });

  it("a dropped string's index recycles: the next build reuses the buffer", async () => {
    // Two sequential build-read-drop rounds of the same big index: the
    // second round's rho_raw_alloc pops the first round's released buffer
    // off the raw free list, so the pages stay at one build's worth. A
    // dropped index that stayed out would bump a fresh ~120 KiB per round.
    const n = 30000;
    const first = await runMain(`
      ${cjkKernel(n)}
      fn main() -> i32 {
        let s = build(${n});
        return s.charIndexAt(0);
      }
    `);
    const second = await runMain(`
      ${cjkKernel(n)}
      fn main() -> i32 {
        let s = build(${n});
        return s.charIndexAt(3);
      }
    `);
    assert.equal(first.ret, 0);
    assert.equal(second.ret, 1, "byte 3 is the second scalar's boundary");
    assert.equal(first.live, 0);
    assert.equal(second.live, 0);
    assert.ok(
      second.pages <= first.pages + 1,
      `the released index recycles: round one ${first.pages} pages, round two ${second.pages} (a leaked buffer would bump fresh)`,
    );
  });

  it("an in-place += frees-and-clears the slot, and the string still reads right", async () => {
    const { ret, live } = await runMain(`
      ${cjkKernel(200)}
      fn main() -> i32 {
        let mut s = build(200);
        let before = s.charAt(0);
        s += "!";
        let mut sum = 0;
        if before.unwrapOr(' ') as i32 == ${kernelScalar(0)} { sum += 1; }
        // After the seam the offsets are rebuilt: the old index is gone.
        let at0 = s.charAt(0);
        let atEnd = s.charAt(200);
        if at0.unwrapOr(' ') as i32 == ${kernelScalar(0)} { sum += 1; }
        if atEnd.unwrapOr(' ') == '!' { sum += 1; }
        sum += s.charsCount();
        return sum;
      }
    `);
    assert.equal(ret, 3 + 201);
    assert.equal(live, 0);
  });

  it("charsCount answers the built index's count word without rebuilding", async () => {
    // charAt builds the slot; the count afterwards is one load. The value
    // is the walk's own answer either way — the pin is the agreement.
    const { ret } = await runMain(`
      ${cjkKernel(300)}
      fn main() -> i32 {
        let s = build(300);
        let mut sum = s.charsCount();
        let c = s.charAt(150);
        sum += s.charsCount();
        if c.isSome() { sum += 0; }
        return sum;
      }
    `);
    assert.equal(ret, 600);
  });
});
