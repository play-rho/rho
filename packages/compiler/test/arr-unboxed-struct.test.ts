import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The unboxed-struct array lever (the struct-array law, grouparray.ts's
 * `unboxedStructLayout`): an `Array[S]` whose S is a qualifying HEAP struct
 * (every field flat or a handle word — no `impl Drop`, no `weak` fields)
 * stores its elements INLINE in the array's own buffer, one strided member
 * group per element — no boxed object and no RC word per element. The IR
 * value of S stays a boxed pointer, so the `s` runtime family converts at
 * the edges: push/set DECOMPOSE the boxed struct member-wise (handle-field
 * words DUP'd — the element holds copies; the struct's own death releases
 * the originals), get/pop BOX an element (a fresh struct allocation, the
 * members copied out — get dups the handles it copies, pop moves them).
 *
 * These tests pin the lever through real engines: the element semantics
 * survive the representation change (reads, writes, field writes through
 * the get/set round-trip, mut-method receivers, pop, for-in), the RC story
 * balances on runtime-built strings (the leak law — each element's handle
 * word is the element's own), and the element buffer's growth rides the
 * group family's law at the struct's stride (the grow-to-class cap fill
 * included; the disposal walk recycles the buffer at the TRUE cap * stride,
 * unlike the group arrays' shared scalar tag).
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

/** The growth chain the cap-fill law produces at `stride` filled to `n`. */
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

describe("unboxed Array[S]: the qualifying heap struct's elements ride the buffer inline", () => {
  it("the element semantics survive the representation: reads, writes, field writes, pop, for-in", async () => {
    const src = `
      struct P { x: f64, name: string, g: G }
      value struct G { a: i32, b: i32 }
      impl P {
        fn scale(mut self, k: f64) { self.x *= k; }
      }
      fn main() -> i32 {
        let mut xs: Array[P] = [];
        xs.push(P { x: 1.0, name: "one", g: G { a: 1, b: 2 } });
        xs.push(P { x: 2.0, name: "two", g: G { a: 3, b: 4 } });
        // whole-element write
        xs[1] = P { x: 20.0, name: "two", g: G { a: 3, b: 5 } };
        // field writes through the round-trip: scalar, heap, nested group
        xs[0].x = 11.5;
        xs[0].x += 1.5;
        xs[0].name = "runtime-" + "eleven";
        xs[0].g.a = 42;
        xs[0].g.b += 7;
        // mut-method receiver through the round-trip
        xs.get(0).scale(2.0);
        // reads
        let mut sum = 0;
        let p = xs[0];
        sum += p.g.a + p.g.b;            // 42 + 9
        if p.name == "runtime-eleven" { sum += 1000; } else { return 91; }
        if xs[1].name == "two" { sum += 10; }
        // for-in boxes per iteration; the loop variable owns a fresh struct
        for q in xs {
          if q.g.b == 9 || q.g.b == 5 { sum += 1; } else { return 92; }
        }
        // pop moves the last element's words out
        let last = xs.pop();
        sum += xs.len();                 // 1
        if last.x != 20.0 { return 93; }
        if xs[0].x != 26.0 { return 94; } // (11.5 + 1.5) * 2
        sum
      }
    `;
    const compiled = compile(src, { path: "arr-unboxed-struct.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, "the RC balance verifier");
    const inst = await instantiateRho(compiled.wasm!.slice(), () => {});
    assert.equal((inst.exports.main as () => number)(), 1064, "the semantics pin: 42+9+1000+10+1+1+1");
    assert.equal((inst.exports.__rho_live_objects as () => number)(), 0, "the leak law");
  });

  it("runtime-built strings balance: every push/get/set/pop handle word is the element's own", async () => {
    // The first cut's failure mode, pinned: each element's string was one
    // count short (the dup read the dying struct's pointer, not the field
    // word) and the exit read live == pushes. Constant strings ride the
    // const pool (no heap object); only runtime concats allocate.
    const src = `
      struct P { x: f64, name: string }
      fn main() -> i32 {
        let mut xs: Array[P] = [];
        let mut i = 0;
        while i < 8 {
          let nm = "item-" + "\${i}";
          xs.push(P { x: i as f64, name: nm });
          xs[0] = P { x: 0.0, name: "over-" + "write" };
          let p = xs.get(0);
          if p.name.len() == 0 { return 91; }
          let popped = xs.pop();
          if popped.name.len() == 0 { return 92; }
          i += 1;
        }
        xs.len() as i32
      }
    `;
    const compiled = compile(src, { path: "arr-unboxed-rc.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true);
    const inst = await instantiateRho(compiled.wasm!.slice(), () => {});
    assert.equal((inst.exports.main as () => number)(), 0);
    assert.equal((inst.exports.__rho_live_objects as () => number)(), 0, "the RC balance across push/set/get/pop on runtime strings");
  });

  it("the 16-byte stride's growth chain fills the pow2 classes and the exit free lists state the true cap * stride", async () => {
    // Constant strings ride the const pool (immortal, no heap blocks), so
    // the heap's exit state is exactly the buffer chain plus the one array
    // shell — the sibling grow-to-class test's oracle at the 16-byte stride.
    // The unboxed disposal walk states the TRUE cap * stride (the shape's
    // own), unlike the group arrays' shared scalar tag (cap * 4).
    const src = `
      struct P { x: f64, name: string }
      fn main() -> i32 {
        let mut xs: Array[P] = Array.new();
        let mut i = 0;
        while i < 2000 {
          xs.push(P { x: i as f64, name: "c" });
          i += 1;
        }
        let mut s = 0;
        let mut k = 0;
        while k < 2000 {
          let e = xs.get(k);
          s += e.x as i32 + e.name.len() as i32;
          k += 1;
        }
        s
      }
    `;
    const compiled = compile(src, { path: "arr-unboxed-grow.rho" });
    assert.equal(compiled.ok, true);
    assert.equal(compiled.rcVerify?.ok, true);
    const inst = await instantiateRho(compiled.wasm!.slice(), () => {});
    assert.equal((inst.exports.main as () => number)(), (2000 * 1999) / 2 + 2000, "the values rode every realloc");
    assert.equal((inst.exports.__rho_live_objects as () => number)(), 0);

    const caps = growthChain(16, 2000);
    const want = new Map<number, number>();
    for (const cap of caps) {
      const bufCls = classIdx(cap * 16);
      want.set(bufCls, (want.get(bufCls) ?? 0) + 1);
    }
    // The array shell (24 bytes), plus the read loop's twin churn: every
    // `xs.get(k)` boxes one twin (the boxed P — the f64 field's alignment
    // rounds it to 32 bytes), frees it, and the class's LIFO hand-out reuses
    // the same block — exactly one twin block rests on its list at the exit,
    // beside the shell.
    want.set(classIdx(24), (want.get(classIdx(24)) ?? 0) + 1);
    want.set(classIdx(32), (want.get(classIdx(32)) ?? 0) + 1);

    const mem = inst.exports.memory as WebAssembly.Memory;
    const u32 = new DataView(mem.buffer);
    const got = new Map<number, number>();
    for (let cls = 0; cls < CLASSES; cls++) {
      let ptr = u32.getUint32(FREE_HEADS + cls * 4, true);
      let count = 0;
      while (ptr !== 0) {
        count += 1;
        ptr = u32.getUint32(ptr, true);
      }
      if (count > 0) got.set(cls, count);
    }
    assert.deepEqual(
      [...got.entries()].sort((a, b) => a[0] - b[0]),
      [...want.entries()].sort((a, b) => a[0] - b[0]),
      "the exit free-list chains are exactly the 16-byte-stride growth law's blocks",
    );
  });

  it("an out-of-range field write traps through the round-trip's get (the bounds check rides the box)", async () => {
    const src = `
      struct P { x: f64, name: string }
      fn main() -> i32 {
        let mut xs: Array[P] = [];
        xs.push(P { x: 1.0, name: "a" });
        xs[3].x = 9.0;
        0
      }
    `;
    const compiled = compile(src, { path: "arr-unboxed-oob.rho" });
    assert.equal(compiled.ok, true);
    const inst = await instantiateRho(compiled.wasm!.slice(), () => {});
    assert.throws(() => (inst.exports.main as () => unknown)(), /unreachable/, "the field write must trap at the box");
  });
});
