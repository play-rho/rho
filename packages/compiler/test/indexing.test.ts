import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  format,
  formatResult,
  instantiateRho,
  offsetToLineCol,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
  check,
} from "../src/index.js";

// Indexing sugar: `a[i]` and `a[i] = v`. The checker resolves every site to
// the exact builtin element read/write the equivalent `.get`/`.set` call
// carries, and the lowering emits that same call with the whole `a[i]`
// expression as the trap-record site — so the two spellings must agree on
// types, results, bounds traps and reported locations, which is what these
// tests pin. Compound forms (`a[i] += 1`) read, compute and write back
// through the same helpers.

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ value: unknown; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => unknown;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

function expectMain(source: string, want: unknown): void {
  it(
    source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0]?.trim() ?? "main",
    async () => {
      const { value, liveObjects } = await runMain(source);
      if (typeof want === "bigint" || typeof want === "number" || typeof want === "boolean") {
        assert.equal(BigInt(value as number | bigint), BigInt(want as number | bigint));
      } else {
        assert.deepEqual(value, want);
      }
      assert.equal(liveObjects, 0, "leaked objects");
    },
  );
}

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
}

/** Compile, run main, expect a trap, and read the record the module left. */
async function trapRecord(source: string): Promise<TrapView> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable/, "main must trap");
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
  };
}

describe("indexing: reads", () => {
  expectMain(`
    fn main() -> i32 {
      let a: Array[i32] = array_new();
      a.push(41);
      a.push(7);
      a[1]
    }
  `, 7);

  expectMain(`
    fn main() -> i64 {
      let a: Array[i64] = array_new();
      a.push(4294967297i64);
      a[0]
    }
  `, 4294967297n);

  expectMain(`
    fn main() -> i32 {
      // Byte elements read unboxed: the sugar answers the byte's value.
      let a: Array[byte] = array_new();
      a.push(250);
      a[0] as i32
    }
  `, 250);

  expectMain(`
    fn main() -> i32 {
      // Bytes index like an array of bytes (bounds-checked, i32 answer).
      let b = bytes_new();
      b.push(77);
      b[0]
    }
  `, 77);

  expectMain(`
    fn main() -> i32 {
      // Indexing chains and composes with calls and fields.
      let grid: Array[Array[i32]] = array_new();
      let row: Array[i32] = array_new();
      row.push(5);
      grid.push(row);
      grid[0][0]
    }
  `, 5);

  expectMain(`
    struct P { x: i32, y: i32 }
    fn main() -> i32 {
      let a: Array[P] = array_new();
      a.push(P { x: 3, y: 4 });
      a[0].y
    }
  `, 4);
});

describe("indexing: writes", () => {
  expectMain(`
    fn main() -> i32 {
      let mut a: Array[i32] = array_new();
      a.push(1);
      a.push(2);
      a[1] = 9;
      a[0] + a[1]
    }
  `, 10);

  expectMain(`
    fn main() -> i32 {
      // Compound writes read the element, apply the operator, write it back.
      let mut a: Array[i32] = array_new();
      a.push(10);
      a[0] += 5;
      a[0] *= 2;
      a[0] -= 3;
      a[0]
    }
  `, 27);

  expectMain(`
    fn main() -> i64 {
      let mut a: Array[i64] = array_new();
      a.push(1000000000000i64);
      a[0] += 1i64;
      a[0]
    }
  `, 1000000000001n);

  expectMain(`
    fn main() -> i32 {
      // Writing through a temporary sub-object is the set method's own law:
      // b.get(i).set(j, v) mutates the inner array, and so does the sugar.
      let mut grid: Array[Array[i32]] = array_new();
      let row: Array[i32] = array_new();
      row.push(1);
      grid.push(row);
      grid[0][0] = 8;
      grid[0][0]
    }
  `, 8);

  expectMain(`
    fn main() -> i32 {
      // A copy of the array value shares storage (the documented collection
      // aliasing law), so writes through one name are visible through both.
      let mut a: Array[i32] = array_new();
      a.push(1);
      let b = a;
      b[0] = 42;
      a[0]
    }
  `, 42);

  expectMain(`
    fn main() -> i32 {
      // The index can be any expression, evaluated once.
      let mut a: Array[i32] = array_new();
      a.push(3);
      a.push(4);
      let i = 0;
      a[i + 1] = a[i] + a[i];
      a[1]
    }
  `, 6);

  expectMain(`
    fn main() -> i32 {
      // Bytes write back through the same sugar: the store keeps the value's
      // low eight bits, so the 0 and 255 edges read back exactly.
      let mut b = bytes_new();
      b.push(0);
      b.push(0);
      b[0] = 255;
      b[1] = 0;
      b[0] + b[1]
    }
  `, 255);

  expectMain(`
    fn main() -> i32 {
      // A byte value rides the write as the already-masked word.
      let mut b = bytes_new();
      b.push(0);
      let v: byte = 200;
      b[0] = v;
      b[0]
    }
  `, 200);

  expectMain(`
    fn main() -> i32 {
      // b.set(i, v) is the write the sugar lowers to; bytes_set(b, i, v) is
      // its free-function spelling.
      let mut b = bytes_new();
      b.push(1);
      b.push(2);
      b.set(0, 10);
      bytes_set(b, 1, 20);
      b[0] + b[1]
    }
  `, 30);

  expectMain(`
    fn main() -> i32 {
      // Compound writes read the byte's i32 value, apply the operator and
      // store the low eight bits back: 250 + 5 stores 255, then 255 + 5
      // stores 260's low byte, 4 — the same answer masking gives.
      let mut b = bytes_new();
      b.push(250);
      b[0] += 5;
      let at0 = b[0];
      b[0] += 5;
      at0 * 100 + b[0]
    }
  `, 25504);

  expectMain(`
    fn main() -> i32 {
      // The other compound spellings follow the plain i32 operator rule
      // before the store truncates: 15 - 7 = 8, 8 << 1 = 16, 16 ^ 3 = 19.
      let mut b = bytes_new();
      b.push(15);
      b[0] -= 7;
      b[0] <<= 1;
      b[0] ^= 3;
      b[0]
    }
  `, 19);

  expectMain(`
    fn main() -> i32 {
      // The index write needs no mut on the binding either (the Bytes object
      // itself is what mutates), and an alias sees the write.
      let b = bytes_new();
      b.push(9);
      let alias = b;
      b[0] = 40;
      alias[0]
    }
  `, 40);

  expectMain(`
    fn main() -> i32 {
      // The compound form in a loop — the shape the hoist fix guards: the
      // receiver temp is re-duped per iteration, the read borrows it, the
      // write-back consumes it, and the answer stays exact.
      let mut b = bytes_new();
      b.push(100);
      b.push(200);
      let mut k = 0;
      while k < 2 {
        b[k] += 3;
        k += 1;
      }
      b[0] + b[1]
    }
  `, 306);
});

describe("indexing: bounds traps and locations", () => {
  it("a[i] out of bounds traps with the .get record shape", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        a[2]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 2);
    assert.equal(rec.length, 1);
    assert.equal(rec.offset > 0, true);
  });

  it("a negative index wraps unsigned and traps", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        let i = 0 - 1;
        a[i]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, -1);
  });

  it("the trap record's offset names the whole a[i] site", async () => {
    const source = `fn main() -> i32 {
  let a: Array[i32] = array_new();
  a.push(1);
  a[5]
}`;
    const rec = await trapRecord(source);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
    assert.equal(source.slice(rec.offset, rec.offset + 4).startsWith("a[5]"), true);
  });

  it("a[i] = v past the end traps on the write", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        a.push(1);
        a[1] = 2;
        a[0]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 1);
    assert.equal(rec.length, 1);
  });

  it("bytes[i] out of bounds traps", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let b = bytes_new();
        b[0]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 0);
    assert.equal(rec.length, 0);
  });

  it("b[i] = v past the end traps on the write", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let mut b = bytes_new();
        b.push(1);
        b[1] = 2;
        b[0]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 1);
    assert.equal(rec.length, 1);
  });

  it("a negative Bytes write index wraps unsigned and traps", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let mut b = bytes_new();
        b.push(1);
        let i = 0 - 3;
        b[i] = 9;
        b[0]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, -3);
    assert.equal(rec.length, 1);
  });

  it("the Bytes write trap record's offset names the whole b[i] site", async () => {
    const source = `fn main() -> i32 {
  let mut b = bytes_new();
  b.push(1);
  b[4] = 2;
  b[0]
}`;
    const rec = await trapRecord(source);
    const loc = offsetToLineCol(source, rec.offset);
    assert.equal(loc.line, 4);
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("b[4] = 2"), true);
  });

  it("a Bytes compound form past the end traps on the read", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let mut b = bytes_new();
        b.push(1);
        b[1] += 2;
        b[0]
      }
    `);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 1);
    assert.equal(rec.length, 1);
  });
});

describe("indexing: rejected shapes", () => {
  const mustFail = (source: string, message: string): void => {
    const result = check(source);
    const messages = result.diagnostics.map((d) => d.message);
    assert.equal(result.ok, false, `expected a compile error, got none: ${source}`);
    assert.ok(
      messages.some((m) => m.includes(message)),
      `expected '${message}' in: ${JSON.stringify(messages)}`,
    );
  };

  it("maps, sets and strings are not indexable, with the accessor named", () => {
    mustFail("fn main() { let m = map_new(); let _ = m[0]; }", "use m.get(k)");
    mustFail("fn main() { let s = set_new(); let _ = s[0]; }", "sets have no positions");
    mustFail(
      "fn main() { let _ = \"abc\"[0]; }",
      "use for..in to walk characters or s.charAt(i) for one",
    );
  });

  it("a wrong-typed index names the place", () => {
    mustFail(
      "fn main() { let a: Array[i32] = array_new(); let _ = a[\"x\"]; }",
      "Array index",
    );
  });

  it("index assignment on a non-array, non-bytes value names the write to use", () => {
    mustFail(
      "fn main() { let mut m = map_new(); m[0] = 1; }",
      "use m.set(k, v) to write a map entry",
    );
    mustFail(
      "fn main() { let mut s = set_new(); s[0] = 1; }",
      "only Array[T] and Bytes values support index assignment",
    );
  });

  it("a Bytes write accepts i32 and byte values, nothing else", () => {
    mustFail(
      'fn main() { let mut b = bytes_new(); b[0] = "x"; }',
      "assigning to a Bytes element: expected 'i32', found 'string'",
    );
    mustFail(
      "fn main() { let mut b = bytes_new(); b[0] = 1.5; }",
      "assigning to a Bytes element: expected 'i32', found 'f64'",
    );
    mustFail(
      "fn main() { let mut b = bytes_new(); b[0] = true; }",
      "assigning to a Bytes element: expected 'i32', found 'bool'",
    );
  });

  it("a field write through an indexed element stays a rejected temporary", () => {
    mustFail(
      "struct P { x: i32 } fn main() { let a: Array[P] = array_new(); a[0].x = 1; }",
      "cannot assign to a field of a temporary value",
    );
  });

  it("index assignment follows the set method's mutability law: no mut needed", () => {
    const result = check(
      "fn main() -> i32 { let a: Array[i32] = array_new(); a[0] = 1; return a[0]; }",
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const bytesResult = check(
      "fn main() -> i32 { let b = bytes_new(); b.push(0); b[0] = 1; return b[0]; }",
    );
    assert.equal(bytesResult.ok, true, bytesResult.diagnostics.map((d) => d.message).join("; "));
  });

  it("a type-shaped index on a non-indexable still gets the type-argument hint", () => {
    mustFail(
      "fn main() -> i32 { let x = 5; let _ = x[i32]; return 0; }",
      "if 'i32' is meant as an explicit type argument: it belongs on a generic call — 'x[i32](...)' — not on this index",
    );
  });

  it("only Array and Bytes are indexable: scalars, tuples and structs are named", () => {
    mustFail(
      "fn main() { let x = 5; let _ = x[0]; }",
      "cannot index a value of type 'i32'; only Array[T] and Bytes values can be indexed",
    );
    mustFail(
      "fn main() { let t = (1, 2); let _ = t[0]; }",
      "cannot index a value of type '(i32, i32)'; only Array[T] and Bytes values can be indexed",
    );
    mustFail(
      "struct P { x: i32 } fn main() { let p = P { x: 1 }; let _ = p[0]; }",
      "cannot index a value of type 'P'; only Array[T] and Bytes values can be indexed",
    );
  });

  it("a wrong-width index is rejected on reads and writes, Array and Bytes alike", () => {
    mustFail(
      "fn main() { let a: Array[i32] = array_new(); let _ = a[0i64]; }",
      "Array index: expected 'i32', found 'i64'",
    );
    mustFail(
      "fn main() { let a: Array[i32] = array_new(); let _ = a[true]; }",
      "Array index: expected 'i32', found 'bool'",
    );
    mustFail(
      "fn main() { let mut a: Array[i32] = array_new(); a[0i64] = 1; }",
      "Array index: expected 'i32', found 'i64'",
    );
    mustFail(
      "fn main() { let b = bytes_new(); let _ = b[0i64]; }",
      "Bytes index: expected 'i32', found 'i64'",
    );
  });
});

describe("indexing: formatter", () => {
  it("a[i] and a[i] = v print as written and round-trip", () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = array_new();
  a.push(1);
  a[0] += 2;
  a[a[0] - 3] = 7;
  a[0]
}
`;
    assert.equal(format(src), src);
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.changed, false);
  });

  it("the Bytes write sugar prints as written and round-trip", () => {
    const src = `fn main() -> i32 {
  let mut b = bytes_new();
  b.push(1);
  b[0] += 2;
  b[1] = b[0] + 3;
  b.set(0, 9);
  b[0]
}
`;
    assert.equal(format(src), src);
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.changed, false);
  });

  it("comments around indexing survive formatting", () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = array_new();
  a.push(1);
  // read the first slot
  let v = a[0];
  a[0] = v; // write it back
  a[0]
}`;
    const out = format(src);
    assert.ok(out.includes("// read the first slot"), "own-line comment lost");
    assert.ok(out.includes("// write it back"), "trailing comment lost");
    assert.equal(format(out), out, "not idempotent");
  });
});
