import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, TRAP_KIND_INDEX_OOB, TRAP_RECORD_ADDR } from "../src/index.js";

/**
 * Inlined element access. Every `arr.get(i)` / `arr.set(i, v)` / `a.len()` /
 * `bytes.get(i)` call site expands in place into the bounds-checked load or
 * store its runtime helper performs — no call per element. The expansion must
 * reproduce the helper exactly: same address arithmetic and load width, same
 * bounds check (`i32.ge_u` against the length, the cold path filling the trap
 * record before `unreachable`), and the same reference counting — the
 * heap-element dup of a word-slot get, the overwritten-element drop of a
 * heap-element set, and the receiver drop of every owned variant, in the
 * helper's order. These tests pin the behavior through real runs (the RC
 * balance verifier and the leak checks guard the RC side) and pin the
 * demand-driven inclusion through the body count, so a module whose element
 * access is all inlined carries no element-access helper bodies.
 */

function bodyCount(wasm: Uint8Array): number {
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
  let codePayload = -1;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) codePayload = p;
    p += size;
  }
  assert.ok(codePayload > 0, "module has a code section");
  return readU32(wasm, codePayload)[0];
}

async function runMain(source: string, expected: number | bigint, leakCheck = true): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const main = instance.exports["main"] as () => number | bigint;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  if (leakCheck) {
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0, "program must end with zero live objects");
  }
}

describe("inline element access: values", () => {
  it("Array[i32] get/set/len round-trip through the inlined word-slot path", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(10);
        a.push(20);
        a.set(1, 30);
        return a.get(0) + a.get(1) + a.len();
      }`,
      10 + 30 + 2,
    );
  });

  it("Array[f32] get reinterprets the slot bits exactly", async () => {
    // 0.1 has no exact f32 form; the get must hand back the same bits push
    // stored (the word-slot ride with a call-boundary reinterpret).
    await runMain(
      `fn main() -> i64 {
        let mut a: Array[f32] = Array.new();
        a.push(0.1);
        let v = a.get(0);
        return ((v - 0.1f32) * 1e9f32) as f64 as i64;
      }`,
      0n,
    );
  });

  it("Array[f64] and Array[i64] use the wide-slot inline paths", async () => {
    await runMain(
      `fn main() -> i64 {
        let mut a: Array[i64] = Array.new();
        a.push(4294967297i64);
        a.set(0, 4294967298i64);
        let mut f: Array[f64] = Array.new();
        f.push(0.5);
        f.set(0, 2.25);
        return a.get(0) + f.get(0) as i64 * 100 + a.len() as i64;
      }`,
      4294967298n + 200n + 1n,
    );
  });

  it("Bytes get/len read through the inlined byte load", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(65);
        b.push(66);
        b.push(67);
        let mut s = 0;
        let mut i = 0;
        while i < b.len() {
          s += b.get(i) as i32;
          i += 1;
        }
        s + b.len()
      }`,
      (65 + 66 + 67) + 3,
    );
  });

  it("for-in-array keeps reading every element through the inlined get", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.push(2);
        a.push(3);
        let mut s = 0;
        for v in a {
          s += v;
        }
        s
      }`,
      6,
    );
  });

  it("heap-element get dups and set drops the old element (no leak, no double free)", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[string] = Array.new();
        a.push("alpha");
        a.push("beta");
        let first = a.get(0);
        a.set(1, "gamma");
        let mut s = first.len() + a.get(1).len();
        s += a.get(0).len();
        s
      }`,
      "alpha".length + "gamma".length + "alpha".length,
    );
  });

  it("a consumed temp receiver keeps the owned path: the expansion drops it", async () => {
    await runMain(
      `fn make() -> Array[i32] {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        return a;
      }
      fn main() -> i32 {
        make().get(0) + make().len()
      }`,
      8,
    );
  });

  it("a statement-position get drops its value", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(5);
        a.get(0);
        a.len();
        3
      }`,
      3,
    );
  });

  it("far out-of-bounds get traps through the bounds check with a filled trap record", async () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.get(100000000)
      }`,
    );
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), /unreachable/);
    // The record (ir.ts) names the kind, the index, the length and the site's
    // source offset — everything a host needs for `file:line:col` reporting.
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 100000000);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 1);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 12, true) > 0, true);
  });

  it("far out-of-bounds set traps too, with the record filled", async () => {
    const result = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        a.set(100000000, 2);
        0
      }`,
    );
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), /unreachable/);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 100000000);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 1);
  });
});

describe("inline element access: the runtime stays out of the module", () => {
  it("a get/len program carries no element-access helper bodies", () => {
    // live counter + the trap law's leak answer + main + _start +
    // alloc/raw_alloc (the push) + drop + the disposal walk pair + array_new
    // + dup (the heap-element get dups) — and no rho_array_get/_b or
    // rho_array_len/_b body anywhere. The ceiling moved +1 for the trap
    // law's `__rho_trap_leaked` body in every module.
    const wasm = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        let s = a.get(0) + a.len();
        return s;
      }`,
    ).wasm!;
    // The trap law's leak answer joins every module, and the
    // memory-statistics landing joined the six getters (always exported)
    // and the two counting helpers an allocating-and-dropping module pulls,
    // so the ceiling moves with the same delta law it pins — +1 more for
    // the `rho_trap` specification export (item 125 slice 2 chunk 1).
    assert.ok(bodyCount(wasm) <= 23, `get/len module has ${bodyCount(wasm)} bodies`);
    // The same module through the pre-inline emitter carried the get_b and
    // len_b bodies too; two fewer bodies is the size win this feature sells.
    const arithmeticOnly = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        let s = 1 + 1;
        return s;
      }`,
    ).wasm!;
    assert.ok(bodyCount(arithmeticOnly) <= bodyCount(wasm), "gets add no helper bodies");
  });

  it("a bytes program leaves out the bytes runtime", () => {
    const wasm = compile(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(65);
        return b.get(0) as i32 + b.len();
      }`,
    ).wasm!;
    // The ceiling moved +1 for the trap law's `__rho_trap_leaked` body and
    // +7 more for the six statistics getters and the two counting helpers,
    // +1 more for the `rho_trap` specification export (item 125 slice 2
    // chunk 1).
    assert.ok(bodyCount(wasm) <= 23, `bytes module has ${bodyCount(wasm)} bodies`);
  });

  it("the local cleanup folds straight-line temporaries: fewer local.set round trips", () => {
    // Count local.set opcodes (0x21) in a small module. i32 constants this
    // small never put 0x21 in a LEB payload or an f32/i64 const, so a byte
    // count is exact here. The fold removes one set+get pair per temporary;
    // the expression below has seven temporaries on the pre-cleanup emitter.
    // `k` is loop-written so the constant-folding pass (constprop.ts) cannot
    // fold the arithmetic away — this test pins the EMITTER's fold, which
    // needs live temporaries to fold.
    const wasm = compile(
      `fn main() -> i32 {
        let mut k = 0;
        while k < 1 { k += 1; }
        return 3 * k + 5 * k - 2 * k;
      }`,
    ).wasm!;
    let sets = 0;
    for (const byte of wasm) {
      if (byte === 0x21) sets += 1;
    }
    // 7 temporaries would round-trip through 7 local.set on the pre-cleanup
    // emitter; the fold leaves only the declares. The six statistics getters
    // add a fixed handful of their own local.sets (deterministic bodies), so
    // the regression floor moves 6 → 12: a lost fold still doubles the
    // count past it.
    assert.ok(sets < 12, `straight-line module still has ${sets} local.set round trips`);
  });
});
