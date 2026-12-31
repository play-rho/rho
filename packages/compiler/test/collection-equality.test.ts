import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, TRAP_RECORD_ADDR } from "../src/index.js";

/**
 * The builtin structural equality (`==` / `!=` on `Array[T]`, `[T; N]` and
 * `Bytes`) and the search/end-element method surface built on the same law
 * (`contains`, `indexOf`, `first`, `last`) plus the mutation additions
 * (`insert`, `removeAt`, `clear`, `truncate`). Every runtime test compiles,
 * statically verifies RC balance, runs, and pins zero live objects — the
 * equality walk and the slide loops are exactly the paths where a dropped or
 * double-held element reference hides.
 */
async function runMain(
  source: string,
  expected: number | bigint,
  wantOutput?: string,
): Promise<string> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);

  let out = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    out += t;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  if (wantOutput !== undefined) {
    assert.equal(out, wantOutput);
  }
  return out;
}

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

/**
 * Compile, run, expect the trap, then read the fixed trap record out of
 * linear memory the way a host does: `kind` 1 is the index-out-of-bounds
 * family every bounds-checked access (insert's final store, removeAt's take,
 * pop's empty law) reports through, with `index` and `length` spelled.
 */
const TRAP = async (
  source: string,
  want: { kind: number; index: number; length: number },
): Promise<void> => {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  assert.ok(result.wasm, "expected wasm output");
  const instance = await instantiateRho(result.wasm.slice(), () => {});
  assert.throws(() => (instance.exports["main"] as () => number)(), /unreachable/, "main must trap");
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  const record = {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
  };
  assert.deepEqual(record, want);
};

describe("builtin equality: Array[T]", () => {
  it("compares scalars element-wise, both spellings, in generic bodies too", async () => {
    await runMain(
      `
      fn eqAll[T](a: Array[T], b: Array[T]) -> bool {
        a == b
      }
      fn main() -> i32 {
        let a: Array[i32] = [1, 2, 3];
        let b: Array[i32] = [1, 2, 3];
        let c: Array[i32] = [1, 2, 4];
        if !(a == b) { return 1; }
        if a != b { return 2; }
        if a == c { return 3; }
        if !(a != c) { return 4; }
        if !eqAll(a, b) { return 5; }
        if eqAll(a, c) { return 6; }
        return 0;
      }
    `,
      0,
    );
  });

  it("compares strings by content, not identity", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[string] = ["x", "yy"];
        let b: Array[string] = ["x", "y" + "y"];
        let c: Array[string] = ["x", "z"];
        if !(a == b) { return 1; }
        if a == c { return 2; }
        return 0;
      }
    `,
      0,
    );
  });

  it("gates on length before any element read", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[i32] = [1];
        let b: Array[i32] = [1, 1];
        let c: Array[i32] = Array.new();
        if a == b { return 1; }
        if a == c { return 2; }
        if c == c { return 0; }
        return 3;
      }
    `,
      0,
    );
  });

  it("compares nested arrays recursively", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[Array[i32]] = [[1, 2], [3]];
        let b: Array[Array[i32]] = [[1, 2], [3]];
        let c: Array[Array[i32]] = [[1, 2], [4]];
        let d: Array[Array[i32]] = [[1, 2], [3], [4]];
        if !(a == b) { return 1; }
        if a == c { return 2; }
        if a == d { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("compares tuple elements field-wise", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[(i32, string)] = [(1, "x"), (2, "y")];
        let b: Array[(i32, string)] = [(1, "x"), (2, "y")];
        let c: Array[(i32, string)] = [(1, "x"), (2, "z")];
        if !(a == b) { return 1; }
        if a == c { return 2; }
        return 0;
      }
    `,
      0,
    );
  });

  it("covers every slot width: i64, f64, f32, byte, bool, char", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[i64] = [1i64, 2i64];
        let b: Array[i64] = [1i64, 2i64];
        if !(a == b) { return 1; }
        let c: Array[f64] = [1.5, 2.5];
        let d: Array[f64] = [1.5, 2.5];
        if !(c == d) { return 2; }
        let e: Array[f32] = [1.5f32];
        let f: Array[f32] = [1.5f32];
        if !(e == f) { return 3; }
        let g: Array[byte] = [1, 2];
        let h: Array[byte] = [1, 2];
        if !(g == h) { return 4; }
        let i: Array[bool] = [true, false];
        let j: Array[bool] = [true, false];
        if !(i == j) { return 5; }
        let k: Array[char] = ['a', 'b'];
        let l: Array[char] = ['a', 'b'];
        if !(k == l) { return 6; }
        return 0;
      }
    `,
      0,
    );
  });

  it("leaves no element reference behind or double-held", async () => {
    // The walk dups both receivers per element read; a mismatch breaks out
    // mid-loop. 200 string elements, every path leak-checked.
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = Array.new();
        let mut b: Array[string] = Array.new();
        let mut i = 0;
        while i < 200 {
          let s = "s" + "\${i}";
          a.push(s);
          if i == 199 {
            b.push("other");
          } else {
            b.push(s);
          }
          i += 1;
        }
        if a == b { return 1; }
        b.pop();
        b.push("s199");
        if !(a == b) { return 2; }
        return 0;
      }
    `,
      0,
    );
  });
});

describe("builtin equality: Bytes", () => {
  it("compares bytewise, both spellings", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a = Bytes.new();
        a.push(65);
        a.push(66);
        let mut b = Bytes.new();
        b.push(65);
        b.push(66);
        let mut c = Bytes.new();
        c.push(65);
        if !(a == b) { return 1; }
        if a != b { return 2; }
        if a == c { return 3; }
        if !(a != c) { return 4; }
        return 0;
      }
    `,
      0,
    );
  });

  it("gates on length and answers true for two empty buffers", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a = Bytes.new();
        let mut b = Bytes.new();
        let mut c = Bytes.new();
        c.push(1);
        if !(a == b) { return 1; }
        if a == c { return 2; }
        return 0;
      }
    `,
      0,
    );
  });

  it("answers on contents, not capacity", async () => {
    // A preallocated buffer and a grown-from-empty one holding the same
    // bytes are equal, both spellings, both argument orders — the walk
    // reads contents, never the header's capacity. The corner a
    // capacity-comparing shortcut would fail: every buffer above grows
    // through the same doubling, so the earlier pins cannot catch it.
    await runMain(
      `
      fn main() -> i32 {
        let mut a = Bytes.new(64);
        a.push(65);
        a.push(66);
        let mut b = Bytes.new();
        b.push(65);
        b.push(66);
        if !(a == b) { return 1; }
        if !(b == a) { return 2; }
        if a != b { return 3; }
        if b != a { return 4; }
        return 0;
      }
    `,
      0,
    );
  });

  it("rides Array[Bytes] element comparisons", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mk = fn() -> Array[Bytes] {
          let mut out: Array[Bytes] = Array.new();
          let mut x = Bytes.new();
          x.push(1);
          x.push(2);
          out.push(x);
          let mut y = Bytes.new();
          y.push(3);
          out.push(y);
          out
        };
        let a = mk();
        let b = mk();
        let mut c = mk();
        let mut z = Bytes.new();
        z.push(9);
        c.pop();
        c.push(z);
        if !(a == b) { return 1; }
        if a == c { return 2; }
        return 0;
      }
    `,
      0,
    );
  });
});

describe("builtin equality: [T; N]", () => {
  it("compares member-wise for scalars, strings and tuples", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a = [1, 2, 3];
        let b = [1, 2, 3];
        let c = [1, 2, 4];
        if !(a == b) { return 1; }
        if a != b { return 2; }
        if a == c { return 3; }
        let s1 = ["x", "yy"];
        let s2 = ["x", "yy"];
        let s3 = ["x", "zz"];
        if !(s1 == s2) { return 4; }
        if s1 == s3 { return 5; }
        let t1 = [(1, "a"), (2, "b")];
        let t2 = [(1, "a"), (2, "b")];
        let t3 = [(1, "a"), (2, "c")];
        if !(t1 == t2) { return 6; }
        if t1 == t3 { return 7; }
        return 0;
      }
    `,
      0,
    );
  });

  it("compares fixed arrays inside generic bodies through the Array law", async () => {
    await runMain(
      `
      fn main() -> i32 {
        // The fixed-array spelling (the unannotated literal IS a heap
        // Array literal): member-wise compares, heap conversion aside.
        let a: [i32; 3] = [3, 1, 2];
        let b: [i32; 3] = [3, 1, 2];
        let c: [i32; 3] = [3, 1, 3];
        if !(a == b) { return 1; }
        if a == c { return 2; }
        // The heap conversion compares element-wise too.
        if !(a.toArray() == b.toArray()) { return 3; }
        return 0;
      }
    `,
      0,
    );
  });
});

describe("builtin equality: refusals", () => {
  it("refuses struct elements even when an impl Eq exists (the tuple law)", () => {
    reject(
      `
      struct P { x: i32 }
      impl Eq for P {
        fn eq(self, other: P) -> bool {
          self.x == other.x
        }
      }
      fn main() -> i32 {
        let a: Array[P] = Array.new();
        let b: Array[P] = Array.new();
        let _q = a == b;
        return 0;
      }
    `,
      "element type 'P' does not support equality",
    );
  });

  it("refuses nested struct elements with the offender named", () => {
    reject(
      `
      struct P { x: i32 }
      impl Eq for P {
        fn eq(self, other: P) -> bool {
          self.x == other.x
        }
      }
      fn main() -> i32 {
        let a: Array[Array[P]] = Array.new();
        let b: Array[Array[P]] = Array.new();
        let _q = a == b;
        return 0;
      }
    `,
      "element type 'P' does not support equality",
    );
  });

  it("an enum element's equality computes through the guarded walk", async () => {
    // An enum element rides the guarded inline element layout, and the
    // equality walk carries it: equal arrays (same variants, same payload
    // words) answer true, the differing string payload answers false — the
    // old face refused the element outright, the guarded layout's own
    // element law carries the comparison now.
    // runMain asserts the computed answer 10 and the zero-live-objects exit.
    await runMain(
      `
      enum E { A(i32), B(string) }
      fn main() -> i32 {
        let mut a: Array[E] = Array.new();
        let mut b: Array[E] = Array.new();
        a.push(E.A(1));
        a.push(E.B("x"));
        b.push(E.A(1));
        b.push(E.B("x"));
        let mut c: Array[E] = Array.new();
        c.push(E.A(1));
        c.push(E.B("y"));
        let q1 = a == b;
        let q2 = a == c;
        return (if q1 { 10 } else { 0 }) + (if q2 { 1 } else { 0 });
      }
    `,
      10,
    );
  });

  it("refuses mismatched collection types with the plain comparison voice", () => {
    reject(
      `
      fn main() -> i32 {
        let a: Array[i32] = [1];
        let b: Array[string] = ["x"];
        let _q = a == b;
        return 0;
      }
    `,
      "cannot compare values of type 'Array[i32]' and 'Array[string]' with '=='",
    );
    reject(
      `
      fn main() -> i32 {
        let mut a = Bytes.new();
        let b = [1];
        let _q = a == b;
        return 0;
      }
    `,
      "cannot compare",
    );
  });

  it("refuses weak elements (a weak is an identity, not a value)", () => {
    reject(
      `
      struct Node {
        next: Weak[Node],
      }
      fn main() -> i32 {
        let a: Array[Weak[Node]] = Array.new();
        let b: Array[Weak[Node]] = Array.new();
        let _q = a == b;
        return 0;
      }
    `,
      "does not support equality",
    );
  });
});

describe("Array.contains / Array.indexOf", () => {
  it("finds scalars and reports -1 when absent", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[i32] = [5, 6, 7];
        if !a.contains(6) { return 1; }
        if a.contains(9) { return 2; }
        if a.indexOf(5) != 0 { return 3; }
        if a.indexOf(7) != 2 { return 4; }
        if a.indexOf(9) != -1 { return 5; }
        return 0;
      }
    `,
      0,
    );
  });

  it("runs the machine's f64 equality: NaN is found by nothing, -0.0 IS 0.0", async () => {
    // The pinned float-equality law (cov7): contains and indexOf (and the
    // element-wise == below) answer exactly what wasm f64 equality answers —
    // a NaN element is found by nothing, and a -0.0 needle reads the 0.0
    // slot. A switch to bit-equality would flip every answer here.
    await runMain(
      `
      fn main() -> i32 {
        let xs: Array[f64] = [1.0, 2.0];
        let nan = 0.0 / 0.0;
        if xs.contains(nan) { return 1; }
        if xs.indexOf(nan) != -1 { return 2; }
        let a: Array[f64] = [-0.0, 5.0];
        let b: Array[f64] = [0.0, 5.0];
        if !(a == b) { return 3; }
        let c: Array[f64] = [0.0, 5.0];
        if c.indexOf(-0.0) != 0 { return 4; }
        if c.indexOf(0.0) != 0 { return 5; }
        if !c.contains(-0.0) { return 6; }
        return 0;
      }
    `,
      0,
    );
  });

  it("answers by content for string and Bytes elements", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[string] = ["alpha", "beta"];
        if !a.contains("bet" + "a") { return 1; }
        if a.contains("gamma") { return 2; }
        if a.indexOf("beta") != 1 { return 3; }
        let mk = fn() -> Bytes {
          let mut b = Bytes.new();
          b.push(7);
          b
        };
        let mut bs: Array[Bytes] = Array.new();
        bs.push(mk());
        if !bs.contains(mk()) { return 4; }
        return 0;
      }
    `,
      0,
    );
  });

  it("answers empty for empty arrays without trapping", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[i32] = Array.new();
        if a.contains(1) { return 1; }
        if a.indexOf(1) != -1 { return 2; }
        return 0;
      }
    `,
      0,
    );
  });

  it("walks generic bodies (T inferred per instantiation)", async () => {
    await runMain(
      `
      fn firstIndex[T](xs: Array[T], v: T) -> i32 {
        xs.indexOf(v)
      }
      fn main() -> i32 {
        let a: Array[i32] = [4, 5, 6];
        let s: Array[string] = ["p", "q"];
        if firstIndex(a, 5) != 1 { return 1; }
        if firstIndex(s, "q") != 1 { return 2; }
        if firstIndex(a, 9) != -1 { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("refuses element types without builtin equality, at the call", () => {
    reject(
      `
      struct P { x: i32 }
      fn main() -> i32 {
        let a: Array[P] = Array.new();
        let p = P { x: 1 };
        let _q = a.contains(p);
        return 0;
      }
    `,
      "cannot search 'Array[P]' with 'contains': element type 'P' does not support equality",
    );
    reject(
      `
      struct P { x: i32 }
      fn main() -> i32 {
        let a: Array[P] = Array.new();
        let p = P { x: 1 };
        let _q = a.indexOf(p);
        return 0;
      }
    `,
      "cannot search 'Array[P]' with 'indexOf': element type 'P' does not support equality",
    );
  });

  it("keeps the searched value alive across a full miss walk", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = Array.new();
        let mut i = 0;
        while i < 100 {
          a.push("x" + "\${i}");
          i += 1;
        }
        let needle = "nope";
        if a.contains(needle) { return 1; }
        if a.indexOf(needle) != -1 { return 2; }
        if !a.contains("x50") { return 3; }
        return 0;
      }
    `,
      0,
    );
  });
});

describe("Array.first / Array.last", () => {
  it("answer Some for non-empty arrays, None for empty ones", async () => {
    await runMain(
      `
      fn show(v: Option[i32]) -> string {
        match v {
          Some(n) => "s\${n}",
          None => "none",
        }
      }
      fn main() -> i32 {
        let a: Array[i32] = [7, 8, 9];
        if show(a.first()) != "s7" { return 1; }
        if show(a.last()) != "s9" { return 2; }
        let e: Array[i32] = Array.new();
        if show(e.first()) != "none" { return 3; }
        if show(e.last()) != "none" { return 4; }
        let one: Array[i32] = [5];
        if show(one.first()) != "s5" { return 5; }
        if show(one.last()) != "s5" { return 6; }
        return 0;
      }
    `,
      0,
    );
  });

  it("hand over owned heap elements that stay live after mutations", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = ["head", "mid", "tail"];
        let f = a.first();
        let l = a.last();
        a.clear();
        match f {
          Some(s) => {
            if s != "head" { return 1; }
          }
          None => { return 2; }
        }
        match l {
          Some(s) => {
            if s != "tail" { return 3; }
          }
          None => { return 4; }
        }
        return 0;
      }
    `,
      0,
    );
  });

  it("work in generic bodies", async () => {
    await runMain(
      `
      fn endsLen[T](xs: Array[T]) -> i32 {
        let mut n = 0;
        match xs.first() {
          Some(_) => { n += 1; }
          None => {}
        }
        match xs.last() {
          Some(_) => { n += 1; }
          None => {}
        }
        n
      }
      fn main() -> i32 {
        let a: Array[i32] = [1];
        let s: Array[string] = ["x", "y"];
        if endsLen(a) != 2 { return 1; }
        if endsLen(s) != 2 { return 2; }
        let e: Array[f64] = Array.new();
        if endsLen(e) != 0 { return 3; }
        return 0;
      }
    `,
      0,
    );
  });
});

describe("Array.insert", () => {
  it("slides the tail up at the front, middle and end", async () => {
    await runMain(
      `
      fn joinNums(a: Array[i32]) -> string {
        let mut out = "";
        let mut i = 0;
        while i < a.len() {
          if i > 0 { out += ","; }
          out += "\${a[i]}";
          i += 1;
        }
        out
      }
      fn main() -> i32 {
        let mut a: Array[i32] = [2, 3];
        a.insert(0, 1);
        if joinNums(a) != "1,2,3" { return 1; }
        a.insert(3, 4);
        if joinNums(a) != "1,2,3,4" { return 2; }
        a.insert(2, 99);
        if joinNums(a) != "1,2,99,3,4" { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("grows through several doublings without losing heap elements", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = Array.new();
        let mut i = 0;
        while i < 64 {
          a.insert(a.len(), "s" + "\${i}");
          i += 1;
        }
        // insert at random positions, content order checked by sum of lengths
        a.insert(0, "head");
        a.insert(33, "mid");
        if a.len() != 66 { return 1; }
        if a[0] != "head" { return 2; }
        if a[33] != "mid" { return 3; }
        if a[65] != "s63" { return 4; }
        return 0;
      }
    `,
      0,
    );
  });

  it("keeps the inserted heap element owned by the array exactly once", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = ["a", "c"];
        let v = "b";
        a.insert(1, v);
        // v still owned by the caller, the slot holds its own copy.
        if a[1] != "b" || v != "b" { return 1; }
        a.clear();
        if v != "b" { return 2; }
        return 0;
      }
    `,
      0,
    );
  });

  it("traps with the element access record when the index is past the end", async () => {
    await TRAP(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = [1, 2];
        a.insert(9, 3);
        return 0;
      }
    `,
      { kind: 1, index: 9, length: 3 },
    );
    await TRAP(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.insert(-1, 1);
        return 0;
      }
    `,
      { kind: 1, index: -1, length: 1 },
    );
  });
});

describe("Array.removeAt", () => {
  it("removes the front, middle and last, returning the element", async () => {
    await runMain(
      `
      fn joinNums(a: Array[i32]) -> string {
        let mut out = "";
        let mut i = 0;
        while i < a.len() {
          if i > 0 { out += ","; }
          out += "\${a[i]}";
          i += 1;
        }
        out
      }
      fn main() -> i32 {
        let mut a: Array[i32] = [1, 2, 3, 4];
        if a.removeAt(0) != 1 { return 1; }
        if joinNums(a) != "2,3,4" { return 2; }
        if a.removeAt(1) != 3 { return 3; }
        if joinNums(a) != "2,4" { return 4; }
        if a.removeAt(1) != 4 { return 5; }
        if joinNums(a) != "2" { return 6; }
        if a.removeAt(0) != 2 { return 7; }
        if a.len() != 0 { return 8; }
        return 0;
      }
    `,
      0,
    );
  });

  it("returns an owned heap element that survives the removal", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = ["a", "b", "c"];
        let taken = a.removeAt(1);
        if taken != "b" { return 1; }
        if a.len() != 2 || a[0] != "a" || a[1] != "c" { return 2; }
        // the taken element is fully owned: keep it after clearing the array
        a.clear();
        if taken != "b" { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("mirrors pop's empty law through the same bounds-record family", async () => {
    await TRAP(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let _x = a.removeAt(0);
        return 0;
      }
    `,
      { kind: 1, index: 0, length: 0 },
    );
    await TRAP(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = [1, 2];
        let _x = a.removeAt(5);
        return 0;
      }
    `,
      { kind: 1, index: 5, length: 2 },
    );
    await TRAP(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = [1, 2];
        let _x = a.removeAt(-1);
        return 0;
      }
    `,
      { kind: 1, index: -1, length: 2 },
    );
  });

  it("removes across many heap elements without leaking or doubling", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = Array.new();
        let mut i = 0;
        while i < 100 {
          a.push("s" + "\${i}");
          i += 1;
        }
        // remove every even index; 50 survive
        let mut k = 0;
        while a.len() > 50 {
          let _gone = a.removeAt(k);
          k += 1;
        }
        if a.len() != 50 { return 1; }
        if a[0] != "s1" { return 2; }
        if a[49] != "s99" { return 3; }
        return 0;
      }
    `,
      0,
    );
  });
});

describe("Array.clear / Array.truncate", () => {
  it("clear drops every element and keeps the usable array", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = ["x", "y", "z"];
        a.clear();
        if a.len() != 0 { return 1; }
        a.push("again");
        if a.len() != 1 || a[0] != "again" { return 2; }
        let mut e: Array[i32] = Array.new();
        e.clear();
        if e.len() != 0 { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("truncate keeps the first n, clamps out-of-range counts", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = [1, 2, 3, 4, 5];
        a.truncate(2);
        if a.len() != 2 || a[0] != 1 || a[1] != 2 { return 1; }
        a.truncate(99);
        if a.len() != 2 { return 2; }
        a.truncate(-3);
        if a.len() != 0 { return 3; }
        let mut e: Array[i32] = Array.new();
        e.truncate(4);
        if e.len() != 0 { return 4; }
        return 0;
      }
    `,
      0,
    );
  });

  it("truncate drops heap tails exactly once", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[string] = Array.new();
        let mut i = 0;
        while i < 50 {
          a.push("s" + "\${i}");
          i += 1;
        }
        a.truncate(7);
        if a.len() != 7 { return 1; }
        if a[6] != "s6" { return 2; }
        a.clear();
        return 0;
      }
    `,
      0,
    );
  });
});
