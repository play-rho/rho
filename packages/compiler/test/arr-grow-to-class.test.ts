import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The array-buffer grow-to-class cap law (the string lever's law,
 * generalized — mem audit enabler #2): when an array/bytes buffer's push
 * growth reallocates ABOVE the fine band, the fresh capacity fills the
 * allocator class the request lands in (`classSize(idx) / stride`, floor)
 * instead of doubling into the next power of two and straddling it — a
 * doubled cap at a non-pow2 stride lands just past a class boundary most
 * steps, and the pow2 class law then reserves a block up to twice the size
 * the live elements need. Below the fine band's top (classes under 256 B)
 * today's doubling stands unchanged, and at class 32+ (requests of 32 MiB
 * and up) the table is skipped and the oversized path reserves the request
 * exactly — doubling stands there too.
 *
 * The observables are white-box but law-level: after main() returns, every
 * block the program allocated sits on its class's LIFO free list (FREE_HEADS
 * at 3712, one head word per class), an array object states 24 bytes and a
 * buffer states exactly the `cap * stride` request it was allocated with.
 * The oracle below re-derives the whole growth chain from the class ladder —
 * every realloc's filled-or-doubled cap, every stated size, every class —
 * and the module's free-list chains must match it exactly. The growth
 * program allocates nothing but the one growing group array (the inline
 * value-struct element has no per-element object), so the whole heap's
 * free-list state is the oracle's.
 */

const FREE_HEADS = 3712; // layout.ts: one head word per class, 32 classes
const CLASSES = 32;

/** The allocator's class ladder (alloc.ts emitSizeClassIndex's law). */
function classIdx(size: number): number {
  if (size <= 56) return Math.max(0, (size - 9) >> 3);
  if (size <= 128) return 3 + ((size - 1) >> 4);
  if (size <= 256) return 7 + ((size - 1) >> 5);
  return 38 - Math.clz32(size - 1);
}

/** The ladder's inverse (alloc.ts emitClassSizeBody's law). */
function classSize(cl: number): number {
  if (cl < 6) return 16 + cl * 8;
  if (cl < 11) return 64 + (cl - 6) * 16;
  if (cl < 14) return 160 + (cl - 11) * 32;
  return 1 << (cl - 6);
}

/**
 * The growth chain the cap-fill law produces for one push-built buffer of
 * `stride` bytes filled to `n` elements: the starter cap 4, then one realloc
 * per `len >= cap` step, each new cap the filled class (pow2 band) or the
 * doubling (fine band and oversized). Every chain entry's buffer is pushed
 * to its free list at the NEXT realloc (the last one at main's exit), so the
 * chains carry one block per entry.
 */
function growthChain(stride: number, n: number): number[] {
  const caps: number[] = [4];
  let cap = 4;
  for (let len = 0; len < n; len++) {
    if (len >= cap) {
      const idx = classIdx(stride * (len + 1));
      cap = idx >= 14 && idx < CLASSES ? Math.floor(classSize(idx) / stride) : cap * 2;
      caps.push(cap);
    }
  }
  return caps;
}

const SRC = `
value struct S3 { a: i32, b: i32, c: i32 }
fn main() -> i32 {
  let mut xs: Array[S3] = Array.new();
  let mut i = 0;
  while i < 2000 {
    xs.push(S3 { a: i, b: 1, c: 2 });
    i += 1;
  }
  let mut s = 0;
  let mut k = 0;
  while k < 2000 {
    let e = xs.get(k);
    s += e.a + e.b + e.c;
    k += 1;
  }
  s
}
`;

describe("array-buffer grow-to-class: push growth fills the pow2 class above the fine band", () => {
  it("the 12-byte stride's chain fills every class exactly and the exit free lists match the law", async () => {
    const compiled = compile(SRC, { path: "arr-grow-to-class.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true);
    let live = -1;
    let ret: unknown;
    const inst = await instantiateRho(compiled.wasm!.slice(), () => {});
    const mem = inst.exports.memory as WebAssembly.Memory;
    ret = (inst.exports.main as () => unknown)();
    live = (inst.exports.__rho_live_objects as () => number)();
    assert.equal(ret, 1999 * 1000 + 3 * 2000, "the element sum pin (values rode every realloc)");
    assert.equal(live, 0, "the leak law");

    // The law's chains: one buffer block per growth entry and ONE array
    // object (the object survives every realloc; only the buffer moves).
    // Every realloc-pushed buffer states the TRUE cap * stride (the group
    // push body knows the stride statically); the FINAL buffer is pushed at
    // main's exit through the disposal walk, whose shared scalar-array tag
    // states cap * 4 — at or below the true cap * 12 (the free-list law
    // permits the understatement; grouparray.ts carries it).
    const caps = growthChain(12, 2000);
    const want = new Map<number, number>();
    for (let e = 0; e < caps.length; e++) {
      const cap = caps[e]!;
      const stated = e === caps.length - 1 ? cap * 4 : cap * 12;
      const bufCls = classIdx(stated);
      want.set(bufCls, (want.get(bufCls) ?? 0) + 1);
    }
    want.set(classIdx(24), (want.get(classIdx(24)) ?? 0) + 1);
    // The straddle is actually exercised: above the fine band the filled
    // caps must NOT be the doubling sequence's powers-of-two-times-stride
    // (cap 42 at the 12-byte stride is the fill's answer; doubling would
    // say 64, whose 768-byte buffer straddles into the 1 KiB class).
    assert.ok(caps.includes(42), "the pow2-band growth filled the class (cap 42, not the doubled 64)");
    assert.deepEqual(
      caps.slice(caps.indexOf(42)),
      [42, 85, 170, 341, 682, 1365, 2730],
      "every pow2-band step fills the class the request names",
    );

    const u32 = new DataView(mem.buffer);
    const chains = new Map<number, number[]>();
    for (let cls = 0; cls < CLASSES; cls++) {
      const headAddr = FREE_HEADS + cls * 4;
      let ptr = u32.getUint32(headAddr, true);
      const list: number[] = [];
      while (ptr !== 0) {
        list.push(ptr);
        ptr = u32.getUint32(ptr, true);
      }
      if (list.length > 0) chains.set(cls, list);
    }
    const got = new Map<number, number>();
    for (const [cls, list] of chains) got.set(cls, list.length);
    assert.deepEqual(
      [...got.entries()].sort((a, b) => a[0] - b[0]),
      [...want.entries()].sort((a, b) => a[0] - b[0]),
      "the exit free-list chains are exactly the growth law's blocks",
    );
  });

  it("a word-slot array keeps the doubling law's cliffs (the fill is a pow2-stride no-op)", async () => {
    // Array[i32] at the 4-byte stride: stride * pow2-cap is always a class
    // top, so the fill answers what doubling answered — the probe-06/07
    // cliffs stay. The chain at 2000 elements is the plain doubling one.
    const src = `
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        let mut i = 0;
        while i < 2000 { xs.push(i); i += 1; }
        let mut s = 0;
        let mut k = 0;
        while k < 2000 { s += xs.get(k); k += 1; }
        s
      }
    `;
    const compiled = compile(src, { path: "arr-grow-to-class-word.rho" });
    assert.equal(compiled.ok, true);
    const inst = await instantiateRho(compiled.wasm!.slice(), () => {});
    assert.equal((inst.exports.main as () => number)(), 1999000);
    assert.equal((inst.exports.__rho_live_objects as () => number)(), 0);
    const caps = growthChain(4, 2000);
    // Every cap above the fine band is a power of two: the fill and the
    // doubling agree at the word stride (stride * pow2-cap is always a
    // class top, so classSize(idx)/stride == the doubled cap).
    for (const cap of caps) {
      if (cap >= 64) assert.equal(Math.log2(cap) % 1, 0, `cap ${cap} stays the doubling law's pow2`);
    }
  });
});
