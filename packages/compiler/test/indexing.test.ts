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
      let mut a: Array[i32] = Array.new();
      a.push(41);
      a.push(7);
      a[1]
    }
  `, 7);

  expectMain(`
    fn main() -> i64 {
      let mut a: Array[i64] = Array.new();
      a.push(4294967297i64);
      a[0]
    }
  `, 4294967297n);

  expectMain(`
    fn main() -> i32 {
      // Byte elements read unboxed: the sugar answers the byte's value.
      let mut a: Array[byte] = Array.new();
      a.push(250);
      a[0] as i32
    }
  `, 250);

  expectMain(`
    fn main() -> i32 {
      // Bytes index like an array of bytes (bounds-checked, i32 answer).
      let mut b = Bytes.new();
      b.push(77);
      b[0]
    }
  `, 77);

  expectMain(`
    fn main() -> i32 {
      // Indexing chains and composes with calls and fields.
      let mut grid: Array[Array[i32]] = Array.new();
      let mut row: Array[i32] = Array.new();
      row.push(5);
      grid.push(row);
      grid[0][0]
    }
  `, 5);

  expectMain(`
    struct P { x: i32, y: i32 }
    fn main() -> i32 {
      let mut a: Array[P] = Array.new();
      a.push(P { x: 3, y: 4 });
      a[0].y
    }
  `, 4);
});

describe("indexing: writes", () => {
  expectMain(`
    fn main() -> i32 {
      let mut a: Array[i32] = Array.new();
      a.push(1);
      a.push(2);
      a[1] = 9;
      a[0] + a[1]
    }
  `, 10);

  expectMain(`
    fn main() -> i32 {
      // Compound writes read the element, apply the operator, write it back.
      let mut a: Array[i32] = Array.new();
      a.push(10);
      a[0] += 5;
      a[0] *= 2;
      a[0] -= 3;
      a[0]
    }
  `, 27);

  expectMain(`
    fn main() -> i64 {
      let mut a: Array[i64] = Array.new();
      a.push(1000000000000i64);
      a[0] += 1i64;
      a[0]
    }
  `, 1000000000001n);

  expectMain(`
    fn main() -> i32 {
      // Writing through a temporary sub-object is the set method's own law:
      // b.get(i).set(j, v) mutates the inner array, and so does the sugar.
      let mut grid: Array[Array[i32]] = Array.new();
      let mut row: Array[i32] = Array.new();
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
      let mut a: Array[i32] = Array.new();
      a.push(1);
      let mut b = a;
      b[0] = 42;
      a[0]
    }
  `, 42);

  expectMain(`
    fn main() -> i32 {
      // The index can be any expression, evaluated once.
      let mut a: Array[i32] = Array.new();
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
      let mut b = Bytes.new();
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
      let mut b = Bytes.new();
      b.push(0);
      let v: byte = 200;
      b[0] = v;
      b[0]
    }
  `, 200);

  expectMain(`
    fn main() -> i32 {
      // b.set(i, v) is the write the sugar lowers to; b.set( i, v) is
      // its free-function spelling.
      let mut b = Bytes.new();
      b.push(1);
      b.push(2);
      b.set(0, 10);
      b.set( 1, 20);
      b[0] + b[1]
    }
  `, 30);

  expectMain(`
    fn main() -> i32 {
      // Compound writes read the element (byte), apply the operator in byte
      // and mask: 250 + 5 stores 255, then 255 + 5 stores 4 — the masked
      // wrap law the byte element carries.
      let mut b = Bytes.new();
      b.push(250);
      b[0] += 5;
      let at0 = b[0] as i32;
      b[0] += 5;
      at0 * 100 + b[0] as i32
    }
  `, 25504);

  expectMain(`
    fn main() -> i32 {
      // The other compound spellings follow the plain i32 operator rule
      // before the store truncates: 15 - 7 = 8, 8 << 1 = 16, 16 ^ 3 = 19.
      let mut b = Bytes.new();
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
      let mut b = Bytes.new();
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
      let mut b = Bytes.new();
      b.push(100);
      b.push(200);
      let mut k = 0;
      while k < 2 {
        b[k] += 3;
        k += 1;
      }
      b[0] as i32 + b[1] as i32
    }
  `, 306);
});

describe("indexing: bounds traps and locations", () => {
  it("a[i] out of bounds traps with the .get record shape", async () => {
    const rec = await trapRecord(`
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
  let mut a: Array[i32] = Array.new();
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
        let mut a: Array[i32] = Array.new();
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
        let mut b = Bytes.new();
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
        let mut b = Bytes.new();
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
        let mut b = Bytes.new();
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
  let mut b = Bytes.new();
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
        let mut b = Bytes.new();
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
    mustFail("fn main() { let mut m: Map[i32, i32] = Map.new(); let _ = m[0]; }", "use m.get(k)");
    mustFail("fn main() { let mut s: Set[i32] = Set.new(); let _ = s[0]; }", "sets have no positions");
    mustFail(
      "fn main() { let _ = \"abc\"[0]; }",
      "use for..in to walk characters, s.charAt(i) for one character, or s.byteAt(i) for one byte",
    );
  });

  it("a wrong-typed index names the place", () => {
    mustFail(
      "fn main() { let a: Array[i32] = Array.new(); let _ = a[\"x\"]; }",
      "Array index",
    );
  });

  it("index assignment on a non-array, non-bytes value names the write to use", () => {
    mustFail(
      "fn main() { let mut m: Map[i32, i32] = Map.new(); m[0] = 1; }",
      "use m.set(k, v) to write a map entry",
    );
    mustFail(
      "fn main() { let mut s: Set[i32] = Set.new(); s[0] = 1; }",
      "only Array[T] and Bytes values support index assignment",
    );
  });

  it("a Bytes write accepts i32 and byte values, nothing else", () => {
    mustFail(
      'fn main() { let mut b = Bytes.new(); b[0] = "x"; }',
      "assigning to a Bytes element: expected 'i32', found 'string'",
    );
    mustFail(
      "fn main() { let mut b = Bytes.new(); b[0] = 1.5; }",
      "assigning to a Bytes element: expected 'i32', found 'f64'",
    );
    mustFail(
      "fn main() { let mut b = Bytes.new(); b[0] = true; }",
      "assigning to a Bytes element: expected 'i32', found 'bool'",
    );
  });

  it("a field write through an indexed element over an immutable binding names the root", () => {
    mustFail(
      "struct P { x: i32 } fn main() { let a: Array[P] = Array.new(); a[0].x = 1; }",
      "cannot assign to field of immutable variable 'a'; change its declaration to 'let mut a'",
    );
  });

  it("a field write through a call result names the call and the dying temporary", () => {
    mustFail(
      "struct P { x: i32 } fn make() -> Array[P] { let mut a: Array[P] = Array.new(); a.push(P { x: 1 }); a } fn main() { make()[0].x = 1; }",
      "'make()' is a call result — the value dies at the end of this statement, so the write would be lost",
    );
  });

  it("a field write through a literal names the missing binding", () => {
    mustFail(
      "struct P { x: i32 } fn main() { [P { x: 1 }][0].x = 1; }",
      "a literal names no binding — the write would land in a temporary that dies at the end of this statement",
    );
  });

  it("a field write through a slice view's element names the view's value read", () => {
    mustFail(
      "struct P { x: i32 } fn main() { let mut xs: Array[P] = Array.new(); xs.push(P { x: 1 }); let s = xs[0..1]; s[0].x = 1; }",
      "a slice view's element read comes back by value — the view borrows its owner and hands out no place to write through",
    );
  });

  it("a field write through a scalar element read names the value, not a place", () => {
    mustFail(
      "fn main() { let mut a: Array[i32] = Array.new(); a.push(1); a[0].x = 1; }",
      "the element read comes back by value, not as a place",
    );
  });

  it("index assignment follows the set method's mutability law: a let root refuses, let mut compiles", () => {
    // The one mutability law: an index write goes through the binding, so
    // the root must be mutable, exactly like `a.set(0, v)` does now.
    const refused = check(
      "fn main() -> i32 { let a: Array[i32] = Array.new(); a[0] = 1; return a[0]; }",
    );
    assert.equal(refused.ok, false, "a let root must refuse");
    assert.deepEqual(
      refused.diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
      ["E0216"],
    );
    const ok = check(
      "fn main() -> i32 { let mut a: Array[i32] = Array.new(); a[0] = 1; return a[0]; }",
    );
    assert.equal(ok.ok, true, ok.diagnostics.map((d) => d.message).join("; "));
    const bytesOk = check(
      "fn main() -> i32 { let mut b = Bytes.new(); b.push(0); b[0] = 1; return b[0]; }",
    );
    assert.equal(bytesOk.ok, true, bytesOk.diagnostics.map((d) => d.message).join("; "));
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
      "cannot index a value of type 'i32'; write 'impl Index for i32' with 'fn get(self, i: i32) -> Item' to index it",
    );
    mustFail(
      "fn main() { let t = (1, 2); let _ = t[0]; }",
      "cannot index a value of type '(i32, i32)'; only Array[T] and Bytes values can be indexed",
    );
    mustFail(
      "struct P { x: i32 } fn main() { let p = P { x: 1 }; let _ = p[0]; }",
      "cannot index a value of type 'P'; write 'impl Index for P' with 'fn get(self, i: i32) -> Item' to index it",
    );
  });

  it("a wrong-width index is rejected on reads and writes, Array and Bytes alike", () => {
    mustFail(
      "fn main() { let a: Array[i32] = Array.new(); let _ = a[0i64]; }",
      "Array index: expected 'i32', found 'i64'",
    );
    mustFail(
      "fn main() { let a: Array[i32] = Array.new(); let _ = a[true]; }",
      "Array index: expected 'i32', found 'bool'",
    );
    mustFail(
      "fn main() { let mut a: Array[i32] = Array.new(); a[0i64] = 1; }",
      "Array index: expected 'i32', found 'i64'",
    );
    mustFail(
      "fn main() { let mut b = Bytes.new(); let _ = b[0i64]; }",
      "Bytes index: expected 'i32', found 'i64'",
    );
  });
});

describe("indexing: field writes through indexed places", () => {
  // The indexed place: an index step over a mutable, place-addressable base
  // (`let mut` Array-of-struct binding, a field chain over one, a nested
  // index) yields a PLACE — the field write lowers as a bounds-checked
  // borrowed element read (zero RC operations on the chain) with the store
  // into the shared element object, so every alias sees it and nothing
  // leaks. Refusals keep the E0207 assignment family with the cause named.

  expectMain(`
    struct Item { n: i32 }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 1 });
      items[0].n = 5;
      items[0].n
    }
  `, 5);

  expectMain(`
    struct Inner { v: i32 }
    struct Item { n: i32, inner: Inner }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 1, inner: Inner { v: 2 } });
      // index step, then a heap-struct field step: one borrowed read per
      // step, the write through the deepest object
      items[0].inner.v = 11;
      items[0].inner.v
    }
  `, 11);

  expectMain(`
    struct Inner { v: i32 }
    struct Grid { rows: Array[Inner] }
    fn main() -> i32 {
      let mut row: Array[Inner] = Array.new();
      row.push(Inner { v: 2 });
      let mut grid = Grid { rows: row };
      // field step over the mut root, then the index step
      grid.rows[0].v = 9;
      grid.rows[0].v
    }
  `, 9);

  expectMain(`
    struct Inner { v: i32 }
    fn main() -> i32 {
      let mut outer: Array[Array[Inner]] = Array.new();
      let mut row: Array[Inner] = Array.new();
      row.push(Inner { v: 2 });
      outer.push(row);
      // nested index steps: every element read on the chain is borrowed
      outer[0][0].v = 13;
      outer[0][0].v
    }
  `, 13);

  expectMain(`
    struct Item { n: i32, cells: [i32; 2] }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 1, cells: [10, 20] });
      // the indexed element's value-struct (fixed-array) field writes at the
      // element's own inline words
      items[0].cells[1] = 22;
      items[0].cells[1]
    }
  `, 22);

  expectMain(`
    struct Item { n: i32 }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 1 });
      // compound form: read, compute, store — all through the same place
      items[0].n += 2;
      items[0].n *= 3;
      items[0].n
    }
  `, 9);

  expectMain(`
    struct Item { name: string, n: i32 }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { name: "rho", n: 1 });
      // a heap field overwrite (and the string compound) through the place:
      // the element object's old field reference releases exactly once
      items[0].name += "!";
      let shout = items[0].name;
      items[0].name = "wasmpress";
      if shout == "rho!" && items[0].name == "wasmpress" { 1 } else { 0 }
    }
  `, 1);

  expectMain(`
    struct Item { n: i32 }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 1 });
      // the write lands in the shared element object: an alias taken before
      // the write reads it, and the element the array holds IS the object
      let alias = items;
      items[0].n = 41;
      alias[0].n + items[0].n
    }
  `, 82);

  expectMain(`
    struct Item { n: i32 }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 0 });
      items.push(Item { n: 0 });
      // the place is re-derived every iteration: both elements written
      let mut i = 0;
      while i < items.len() {
        items[i].n = i + 3;
        i += 1;
      }
      items[0].n + items[1].n
    }
  `, 7);

  expectMain(`
    struct Item { n: i32 }
    fn main() -> i32 {
      let mut items: Array[Item] = Array.new();
      items.push(Item { n: 1 });
      // a captured 'let mut' boxes into the shared cell; the write through
      // the indexed place inside the closure mutates the same element
      let bump = fn() -> unit {
        items[0].n = 50;
      };
      bump();
      items[0].n
    }
  `, 50);

  expectMain(`
    struct Item { n: i32 }
    struct Holder { items: Array[Item] }
    impl Holder {
      fn bump(mut self) -> i32 {
        // the borrowed receiver's field chain feeds the indexed place
        self.items[0].n = 60;
        self.items[0].n
      }
    }
    fn main() -> i32 {
      let mut h = Holder { items: Array.new() };
      h.items.push(Item { n: 1 });
      h.bump()
    }
  `, 60);

  it("a field write through an indexed element bounds-traps at the indexing site", async () => {
    const source = `
      struct Item { n: i32 }
      fn main() -> i32 {
        let mut items: Array[Item] = Array.new();
        items.push(Item { n: 1 });
        items[3].n = 1;
        0
      }
    `;
    const rec = await trapRecord(source);
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 3);
    assert.equal(rec.length, 1);
    assert.equal(source.slice(rec.offset, rec.offset + 8).startsWith("items[3]"), true);
  });

  it("the unboxed place's write rides the box/write/set-back round-trip with zero chain RC ops", () => {
    // The struct-array lever moved the place's law: Item qualifies, so the
    // write boxes the element into a fresh twin (the checked s get, the
    // receiver borrowed), stores the field on the twin's struct-def'd slot,
    // and the s set decomposes it back — no dup anywhere on the chain, and
    // no borrowResult plain get remains for the unboxed element.
    const result = compile(`
      struct Item { n: i32 }
      fn main() -> i32 {
        let mut items: Array[Item] = Array.new();
        items.push(Item { n: 1 });
        items[0].n = 5;
        return items[0].n;
      }
    `);
    assert.equal(
      result.ok,
      true,
      result.diagnostics.map((d) => d.message).join("; "),
    );
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const main = result.ir?.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected main in the IR");
    type AnyInstr = Record<string, any> & { then?: any[]; else?: any[]; body?: any[]; condInstrs?: any[] };
    const collect = (instrs: AnyInstr[], out: AnyInstr[]): AnyInstr[] => {
      for (const ins of instrs) {
        out.push(ins);
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          if (ins[key]) collect(ins[key], out);
        }
      }
      return out;
    };
    const all = collect(main.body as AnyInstr[], []);
    assert.equal(
      all.some((i) => i.k === "call" && i.func === "rho_array_get" && i.borrowResult === true),
      false,
      "the unboxed element keeps no pointer-law borrowed get",
    );
    const box = all.find((i) => i.k === "call" && typeof i.func === "string" && i.func.startsWith("rho_array_gets"));
    assert.ok(box, "the write site boxes the element through the s get");
    assert.equal(box.borrowRecv, true, "the box borrows the array place");
    const twin = box.dst;
    assert.ok(twin !== undefined);
    const set = all.find((i) => i.k === "call" && typeof i.func === "string" && i.func.startsWith("rho_array_sets"));
    assert.ok(set, "the s set decomposes the twin back into the element");
    assert.deepEqual(set.args?.slice(0, 2), box.args?.slice(0, 2), "the set-back addresses the same place");
    assert.equal(set.args?.[2], twin, "the set-back consumes the twin");
    const recvTmp = box.args[0];
    const producer = all.find((i) => i.k === "loadLocal" && i.dst === recvTmp);
    assert.ok(producer !== undefined && producer.borrow === true, "the array place is read as a borrowed load");
    assert.equal(
      all.some((i) => i.k === "dup" && i.dst === recvTmp),
      false,
      "no dup feeds the place's receiver",
    );
    // The twin is owned by the round-trip itself: it never dups, and its
    // release is the s set's own (the body drops it) — no IR drop names it.
    assert.equal(
      all.some((i) => (i.k === "dup" && i.dst === twin) || (i.k === "drop" && i.local === twin)),
      false,
      "the twin performs zero IR-level RC operations",
    );
    assert.ok(
      all.some((i) => i.k === "storeField" && i.local === twin),
      "the write goes through the twin's struct-def'd slot",
    );
  });
});

describe("indexing: formatter", () => {
  it("a[i] and a[i] = v print as written and round-trip", () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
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
  let mut b = Bytes.new();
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
  let mut a: Array[i32] = Array.new();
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
