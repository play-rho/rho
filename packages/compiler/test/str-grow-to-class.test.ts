import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The grow-to-class cap law (mem audit candidate 3): when an owned string's
 * `+=` growth reallocates ABOVE the fine band, the fresh capacity fills the
 * allocator class the request lands in (`classSize(idx) - 20`) instead of
 * doubling into the next power of two and straddling it — a doubled cap
 * lands just past a class boundary most steps, and the pow2 class law then
 * reserves a block twice the size the bytes need. Below the fine band's top
 * (classes under 256 B) today's doubling stands unchanged.
 *
 * The observables are white-box but law-level: after main() returns, every
 * string block sits on its class's LIFO free list (FREE_HEADS at 3712, see
 * wasm/emit.ts), and a block's capacity word at +16 must (a) equal the law's
 * predicted capacity, (b) carry the ASCII flag in bit 31 alone, and (c)
 * recover through the drop walk's `align8(24 + cap)` to EXACTLY its listed
 * class — the capacity law the reentry/TWICE guards depend on. The oracle
 * below re-derives every capacity and every free-list chain from the class
 * ladder, not from the implementation's locals. The growth programs allocate
 * nothing but the one growing string, so the whole heap's free-list state is
 * the oracle's.
 */

const FREE_HEADS = 3712; // emit.ts: one head word per class, 32 classes
const STR_CAP = 16; // the capacity word's offset in a string object
const STR_CAP_MASK = 0x7fffffff; // bit 31 is the ASCII flag, not capacity
const CLASSES = 32;

/** The allocator's class ladder (emit.ts emitSizeClassIndex's law). */
function classIdx(size: number): number {
  if (size <= 56) return Math.max(0, (size - 9) >> 3);
  if (size <= 128) return 3 + ((size - 1) >> 4);
  if (size <= 256) return 7 + ((size - 1) >> 5);
  return 38 - Math.clz32(size - 1);
}

/** The ladder's inverse (emit.ts emitClassSizeBody's law). */
function classSize(cl: number): number {
  if (cl < 6) return 16 + cl * 8;
  if (cl < 11) return 64 + (cl - 6) * 16;
  if (cl < 14) return 160 + (cl - 11) * 32;
  return 1 << (cl - 6);
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

interface BlockLaw {
  /** the live final block's capacity and class */
  final: { cap: number; cls: number };
  /** per class: the free-list chain's cap words, head first */
  chains: Map<number, number[]>;
}

/**
 * Every block a 1-byte-append growth allocates, and the free-list state at
 * exit, re-derived from the law: the seed literal is not owned (its drop
 * never lists a block — immortals are never freed), so the first append
 * takes `cap = total` exactly; every later append is owned, reallocates only
 * when `total > cap` (the old block is pushed at the realloc, the final one
 * at exit, LIFO), and above the fine band (classes 14..31, the table's
 * powers of two 256 B..32 MiB) fills the class the `24 + total` request
 * lands in.
 */
function growBlockLaw(seedBytes: number, totalLen: number): BlockLaw {
  let cap = 0;
  let cls = 0;
  let len = seedBytes;
  let firstAppend = true;
  // The allocator's own law, simulated: an allocation of class C pops class
  // C's LIFO head when one is listed (the popped block IS the new block —
  // its cap word is rewritten by the growth store), a death pushes back.
  // The side-index slot's arrival moved every string block's class one word
  // up (24 + cap, was 20 + cap), and in the fine band that shift makes
  // neighboring growth blocks collide on one class — cap 2 and cap 4 both
  // land in the 32 B class — where the pop law now visibly recycles. The
  // simulation is the oracle exactly because of that: the chains are a
  // run's full allocator history, not a push log.
  const lists = new Map<number, number[]>(); // per class: cap words, head first
  const pop = (c: number): number | undefined => {
    const chain = lists.get(c);
    if (chain === undefined || chain.length === 0) return undefined;
    return chain.shift()!;
  };
  const push = (c: number, capWord: number): void => {
    const chain = lists.get(c) ?? [];
    chain.unshift(capWord);
    lists.set(c, chain);
  };
  while (len < totalLen) {
    const total = len + 1;
    if (total > cap) {
      let newCap: number;
      if (firstAppend) {
        newCap = total; // the literal accumulator is shared: exact capacity
      } else if (2 * cap > total) {
        const idx = classIdx(24 + total);
        newCap = idx >= 14 && idx < 32 ? classSize(idx) - 24 : 2 * cap;
      } else {
        newCap = total;
      }
      const newCls = classIdx(24 + newCap);
      pop(newCls); // the fresh block's allocation: exact-class LIFO
      if (!firstAppend) push(cls, cap); // the old block dies at the realloc
      cap = newCap;
      cls = newCls;
      firstAppend = false;
    }
    len = total;
  }
  push(cls, cap); // the final block: dropped when main returns
  return { final: { cap, cls }, chains: new Map(lists) };
}

/** A program that grows one string to `totalLen` by 1-byte appends. */
function growMain(totalLen: number, seed: string, piece: string): string {
  const seedBytes = Buffer.byteLength(seed, "utf8");
  return (
    `fn main() -> i32 {\n` +
    `  let mut s = "${seed}";\n` +
    `  let mut i = ${seedBytes};\n` +
    `  while i < ${totalLen} {\n` +
    `    s += "${piece}";\n` +
    `    i += 1;\n` +
    `  }\n` +
    `  return s.len();\n` +
    `}\n`
  );
}

interface Grown {
  value: number;
  liveAfter: number;
  pages: number;
  /** per class: the free-list chain's cap words, head first */
  chains: Map<number, number[]>;
  /** per class: the same blocks' cap-word bit 31 (the ASCII flag), head first */
  flags: Map<number, number[]>;
}

/** Compile + run one grow program, then white-box read every free list. */
async function growOnce(totalLen: number, seed: string, piece: string): Promise<Grown> {
  const result = compile(growMain(totalLen, seed, piece));
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const value = instance.exports["main"] as () => number;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const ret = value();
  const liveAfter = live();
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const pages = memory.buffer.byteLength / 65536;
  const dv = new DataView(memory.buffer);
  const chains = new Map<number, number[]>();
  const flags = new Map<number, number[]>();
  for (let cl = 0; cl < CLASSES; cl++) {
    const caps: number[] = [];
    const flagBits: number[] = [];
    let p = dv.getUint32(FREE_HEADS + cl * 4, true);
    let guard = 0;
    while (p !== 0 && guard++ < 10000) {
      const word = dv.getUint32(p + STR_CAP, true);
      caps.push(word & STR_CAP_MASK);
      flagBits.push(word >>> 31);
      p = dv.getUint32(p, true);
    }
    if (caps.length > 0) {
      chains.set(cl, caps);
      flags.set(cl, flagBits);
    }
  }
  return { value: ret, liveAfter, pages, chains, flags };
}

/** The whole-heap law check: every class's chain equals the oracle's. */
function assertChainsEqualLaw(run: Grown, law: BlockLaw, label: string): void {
  for (let cl = 0; cl < CLASSES; cl++) {
    const want = law.chains.get(cl) ?? [];
    const got = run.chains.get(cl) ?? [];
    assert.deepEqual(got, want, `${label}: class ${cl} (size ${classSize(cl)}) free-list chain`);
    for (const cap of got) {
      // The capacity law the TWICE guards walk: a block's own cap word
      // recovers to a class at or under the class it is listed at.
      assert.ok(classIdx(align8(24 + cap)) <= cl, `${label}: class ${cl} cap ${cap} recovers into its class`);
    }
  }
}

describe("str grow-to-class: owned += growth fills the pow2 class above the fine band", () => {
  it("keeps the fine band's doubling exactly (classes under 256 B)", async () => {
    // L=130 reallocs at total 129, still in the fine band: cap doubles to
    // 256, the request (276) straddles into the 512 class — today's law,
    // pinned so the rounding is provably confined to the pow2 band. L=255
    // and L=256 stay in that same block in place: no pow2-band realloc
    // ever fires, so their heap state is identical to L=130's.
    for (const totalLen of [130, 255, 256]) {
      const law = growBlockLaw(1, totalLen);
      assert.equal(law.final.cap, 256, `L=${totalLen}: fine-band doubling keeps cap 256`);
      assert.equal(law.final.cls, 15, `L=${totalLen}: the 276-byte request rides class 15 (512 B)`);
      const run = await growOnce(totalLen, "a", "b");
      assert.equal(run.value, totalLen);
      assert.equal(run.liveAfter, 0, `L=${totalLen}: leak-free`);
      assertChainsEqualLaw(run, law, `L=${totalLen}`);
    }
  });

  it("fills the class from the first pow2-band growth (L=257, 300, 493)", async () => {
    // L=257: the old law doubled 256 -> 512 and the 532-byte request jumped
    // to the 1024 class; the new law fills the 512 class (cap 488 — the
    // class fill minus the 24-byte string header, which the side-index slot
    // grew by one word), and the retired 256-cap block sits behind it on the
    // same class list. L=493 climbs one more class (cap 1000), retiring the
    // 488 block.
    for (const totalLen of [257, 300, 493]) {
      const law = growBlockLaw(1, totalLen);
      const run = await growOnce(totalLen, "a", "b");
      assert.equal(run.value, totalLen);
      assert.equal(run.liveAfter, 0, `L=${totalLen}: leak-free`);
      assertChainsEqualLaw(run, law, `L=${totalLen}`);
      assert.ok(law.final.cap >= totalLen, `L=${totalLen}: cap word stays >= the byte length`);
    }
    // Every block of the L=300 chain was all-ASCII while live, so its cap
    // word's bit 31 must read 1 — the rounding may not disturb the flag.
    const run300 = await growOnce(300, "a", "b");
    const law300 = growBlockLaw(1, 300);
    assert.equal(law300.final.cap, 488);
    assert.deepEqual(run300.flags.get(15), [1, 1], "L=300: bit 31 set on the final and retired blocks");
  });

  it("stays on class boundaries through 4096 and 64 KiB (no 2x straddle)", async () => {
    for (const totalLen of [4096, 65536, 65537]) {
      const law = growBlockLaw(1, totalLen);
      const run = await growOnce(totalLen, "a", "b");
      assert.equal(run.value, totalLen);
      assert.equal(run.liveAfter, 0, `L=${totalLen}: leak-free`);
      assertChainsEqualLaw(run, law, `L=${totalLen}`);
      assert.ok(law.final.cap >= totalLen, `L=${totalLen}: cap word stays >= the byte length`);
    }
    // L=65537 is the audit's probe-16 shape: the old law's final block rode
    // the 262144 class (align8(24 + 131072)); the new law's final block is
    // the 131072 class filled exactly.
    assert.deepEqual(growBlockLaw(1, 65537).final, { cap: 131048, cls: 23 });
    assert.deepEqual(growBlockLaw(1, 65537).chains.get(24) ?? [], [], "no block ever rides the 262144 class");
  });
});

describe("str grow-to-class: flags, re-entry, and the scalar-append twin", () => {
  it("re-entry reuse: a second main() recycles the grown blocks (TWICE)", async () => {
    const result = compile(growMain(65537, "a", "b"));
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports["main"] as () => number;
    const live = instance.exports["__rho_live_objects"] as () => number;
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const r1 = main();
    const live1 = live();
    const pages1 = memory.buffer.byteLength;
    const r2 = main();
    const live2 = live();
    const pages2 = memory.buffer.byteLength;
    assert.equal(r1, 65537);
    assert.equal(r2, 65537);
    assert.equal(live1, 0);
    assert.equal(live2, 0);
    assert.ok(pages2 <= pages1, `re-entry must not grow: ${pages1} -> ${pages2} pages`);
    // The second run's blocks came off the free lists: the 131072-class head
    // still states the class-filled capacity.
    const dv = new DataView(memory.buffer);
    const head = dv.getUint32(FREE_HEADS + 23 * 4, true);
    assert.equal(dv.getUint32(head + STR_CAP, true) & STR_CAP_MASK, 131048);
  });

  it("the scalar-append twin (rho_str_concat_char) fills the class too", async () => {
    // Same growth driven by one-char pieces: the scalar-append helper shares
    // the grow-to-class law and its exact free-list end state.
    const source =
      `fn main() -> i32 {\n` +
      `  let mut s = "a";\n` +
      `  let mut i = 1;\n` +
      `  while i < 300 {\n` +
      `    s += 'b';\n` +
      `    i += 1;\n` +
      `  }\n` +
      `  return s.len();\n` +
      `}\n`;
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports["main"] as () => number;
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(main(), 300);
    assert.equal(live(), 0);
    const law = growBlockLaw(1, 300);
    assert.equal(law.final.cap, 488);
    const dv = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    const head = dv.getUint32(FREE_HEADS + law.final.cls * 4, true);
    const capWord = dv.getUint32(head + STR_CAP, true);
    assert.equal(capWord & STR_CAP_MASK, law.final.cap, "scalar-append head keeps the class-filled cap");
    assert.equal(capWord >>> 31, 1, "scalar-append keeps the ASCII flag set");
  });

  it("a non-ASCII accumulator keeps bit 31 clear through the rounded growth", async () => {
    // Seed with a 2-byte UTF-8 char and grow past two class fills: the flag
    // must stay CLEAR through every class-filled realloc (the rounding
    // touches capacity bits only), and the chains must match the oracle's.
    const run = await growOnce(600, "é", "b");
    assert.equal(run.value, 600);
    assert.equal(run.liveAfter, 0);
    const law = growBlockLaw(2, 600);
    assert.equal(law.final.cap, 1000, "law: the é seed's chain fills the 1024 class");
    assertChainsEqualLaw(run, law, "é L=600");
    for (const [cl, bits] of run.flags) {
      assert.deepEqual(bits, bits.map(() => 0), `é L=600: class ${cl} keeps bit 31 clear on every block`);
    }
  });
});
