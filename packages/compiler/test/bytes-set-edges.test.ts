import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  offsetToLineCol,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * Edge sweep for the Bytes element write beyond indexing.test.ts: the wrap
 * law at every operator edge (plain, compound and the free-function
 * spelling), the trap-record site of the compound form, and the once-only
 * evaluation of index/value expressions with side effects.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function compileMain(source: string) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  return instance;
}

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const instance = await compileMain(source);
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
}

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

async function trapRecord(source: string): Promise<TrapView> {
  const instance = await compileMain(source);
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  let trapped = false;
  try {
    (instance.exports["main"] as () => number)();
  } catch {
    trapped = true;
  }
  assert.equal(trapped, true, "expected the program to trap");
  const record = TRAP_RECORD_ADDR;
  return {
    kind: view.getUint32(record, true),
    index: view.getInt32(record + 4, true),
    length: view.getUint32(record + 8, true),
    offset: view.getUint32(record + 12, true),
  };
}

describe("bytes write: the wrap law at the byte edge", () => {
  it("the plain sugar form stores the low eight bits: 256, 300 and -1", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(0);
        b[0] = 256;
        let at256 = b[0];
        b[0] = 300;
        let at300 = b[0];
        b[0] = 0 - 1;
        return at256 * 10000 + at300 * 100 + b[0];
      }`,
      0 * 10000 + 44 * 100 + 255,
    );
  });

  it("a compound add wraps: 255 + 1 lands on 0, 200 + 100 on 44", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(255);
        b[0] += 1;
        let at = b[0];
        b[0] = 200;
        b[0] += 100;
        return at * 1000 + b[0];
      }`,
      0 * 1000 + 44,
    );
  });

  it("a compound subtract wraps from below: 0 - 1 is 255", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(0);
        b[0] -= 1;
        return b[0];
      }`,
      255,
    );
  });

  it("every compound operator keeps the same truncate-on-store law", async () => {
    // mul: 6*5=30; div: 7/2=3; shl: 200<<1=400 -> low byte 144; shr: 200>>1=100.
    await runMain(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(6);   b[0] *= 5;
        b.push(7);   b[1] /= 2;
        b.push(200); b[2] <<= 1;
        b.push(200); b[3] >>= 1;
        return b[0] + b[1] * 100 + b[2] * 10000 + b[3] * 1000000;
      }`,
      30 + 300 + 1440000 + 100000000,
    );
  });

  it("the bitwise compound forms truncate after the whole-word operation", async () => {
    // and: 255 & 0x1FF = 255; or: 1 | 0x100 = 0x101 -> low byte 1;
    // xor: 15 ^ 3 = 12.
    await runMain(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(255); b[0] &= 0x1FF;
        b.push(1);   b[1] |= 0x100;
        b.push(15);  b[2] ^= 3;
        return b[0] * 10000 + b[1] * 100 + b[2];
      }`,
      2550000 + 100 + 12,
    );
  });

  it("the free function and the method keep the same wrap law", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(0);
        b.set(0, 257);
        let viaMethod = b[0];
        bytes_set(b, 0, 256);
        return viaMethod * 100 + b[0];
      }`,
      1 * 100 + 0,
    );
  });

  it("a byte operand to the compound form is a type error: the read is an i32", () => {
    // The compound form's operator works on the element's i32 read value;
    // rho has no byte arithmetic, so a byte operand is rejected the same way
    // `let x: byte = 100; 200 + x` is. (The plain write accepts a byte —
    // pinned by indexing.test.ts — only the compound operator is stricter.)
    const result = check(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(200);
        let v: byte = 100;
        b[0] += v;
        return b[0];
      }`,
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("mismatched operand types for '+': 'i32' and 'byte'")),
      JSON.stringify(result.diagnostics),
    );
  });
});

describe("bytes write: compound traps and sites", () => {
  it("a compound write past the end traps with kind 1 on the read half", async () => {
    const rec = await trapRecord(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(1);
        b[1] += 2;
        return b[0];
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 1);
    assert.equal(rec.length, 1);
    assert.equal(rec.offset > 0, true);
  });

  it("the compound trap's offset names the whole b[i] site", async () => {
    const source = `fn main() -> i32 {
  let mut b = bytes_new();
  b.push(1);
  b[4] += 2;
  b[0]
}`;
    const rec = await trapRecord(source);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
    assert.equal(source.slice(rec.offset, rec.offset + 9).startsWith("b[4] += 2"), true);
  });

  it("a compound write with a wrapping value still traps on a bad index", async () => {
    // The index fails before any wrap arithmetic matters.
    const rec = await trapRecord(
      `fn main() -> i32 {
        let mut b = bytes_new();
        b.push(255);
        let i = 0 - 1;
        b[i] += 1;
        return b[0];
      }`,
    );
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, -1);
    assert.equal(rec.length, 1);
  });
});

describe("bytes write: index and value expressions evaluate once", () => {
  it("a pop() index in a plain write is evaluated exactly once", async () => {
    // a = [0, 1]: the write lands on element 1 and the array keeps one
    // element. A second evaluation would land on element 0.
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(0);
        a.push(1);
        let mut b = bytes_new();
        b.push(0);
        b.push(0);
        b[a.pop()] = 7;
        return b[1] * 10 + a.len() + b[0];
      }`,
      71,
    );
  });

  it("a pop() index in a compound write is evaluated exactly once", async () => {
    // The sugar reads b[i] and writes b[i] with ONE i: b[1] 10 -> 11, and
    // the popped array keeps one element.
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(0);
        a.push(1);
        let mut b = bytes_new();
        b.push(10);
        b.push(10);
        b[a.pop()] += 1;
        return b[1] * 10 + b[0] * 5 + a.len();
      }`,
      161,
    );
  });

  it("a side-effecting value expression in a plain write runs once", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(5);
        let mut b = bytes_new();
        b.push(0);
        b[0] = a.pop() * 2;
        return b[0] * 10 + a.len();
      }`,
      100,
    );
  });

  it("a side-effecting value expression in a compound write runs once", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(5);
        let mut b = bytes_new();
        b.push(10);
        b[0] += a.pop();
        return b[0] * 10 + a.len();
      }`,
      150,
    );
  });

  it("both sides side-effecting: index once, value once, order is index-then-value", async () => {
    // The pops are distinguishable: the index pop sees [2, 1] and takes 1;
    // the value pop then sees [2] and takes 2. b[1] = 10 + 2 = 12, and the
    // array is empty.
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(2);
        a.push(1);
        let mut b = bytes_new();
        b.push(10);
        b.push(10);
        b[a.pop()] += a.pop();
        return b[1] * 100 + b[0] * 10 + a.len();
      }`,
      1200 + 100 + 0,
    );
  });
});
