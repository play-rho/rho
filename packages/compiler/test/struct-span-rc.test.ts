import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The guarded-span row law, end to end: a value struct whose layout reaches
 * a guarded inline enum (a guarded field, or a nested value-struct field
 * that reaches one) joins the reference counter — the row is the frame's
 * owner of the embedded handle words, so every one of them dies under its
 * group's tag exactly once, whether the member is read or not (the drop-side
 * law), and a read takes its own count instead of consuming the row's (the
 * read-side twin: the uncured tree's read stole the row's reference — the
 * second read answered freed memory, the leak masked as a use-after-free).
 * The pins hold `__rho_live_objects()` to zero after every shape (the plain
 * local, the mut local with a member overwrite, the nested and depth-3
 * embeddings, the heap struct's value-struct member, the closure capture
 * riding the looped call, and the two-guarded-fields row whose first member
 * is overwritten) and hold the read values exact with the payload's drop
 * count exact where a `Drop` hook prints it.
 */

/** Compile (RC balance verified), run main, and check the leak count. */
async function runMain(source: string, expected: number): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => number)();
  assert.equal(value, expected, `main answered ${value}, expected ${expected}`);
  assert.equal(
    (instance.exports["__rho_live_objects"] as () => number)(),
    0,
    "program must end with zero live objects",
  );
}

/** Compile, run main, and hold the printed lines to the exact list. */
async function runMainPrints(source: string, expectedMain: number, expectedPrints: string[]): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  let stdout = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    stdout += t;
  });
  assert.equal((instance.exports["main"] as () => number)(), expectedMain);
  assert.equal(stdout, expectedPrints.join(""), `printed: ${JSON.stringify(stdout)}`);
}

describe("guarded span rows: the drop-side law", () => {
  // The uncured tree leaked the Node here (live == 1 after main) whenever
  // the member was never read: the row's embedded handle word had no owner
  // at the frame's death.
  it("releases a plain local's embedded payload the program never reads", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        return cap.n;
      }
    `,
      3,
    );
  });

  it("releases a mut local's embedded payload across a scalar overwrite", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let mut cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        cap.n = 5;
        return cap.n;
      }
    `,
      5,
    );
  });

  it("releases a nested embedding's payload the program never reads", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      value struct Outer { cap: Cap, m: i32 }
      fn main() -> i32 {
        let o = Outer { cap: Cap { e: Hold.Some(Node { v: 11 }), n: 3 }, m: 1 };
        return o.m + o.cap.n;
      }
    `,
      4,
    );
  });

  it("releases a depth-3 embedding's payload the program never reads", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      value struct Mid { cap: Cap, k: i32 }
      value struct Top { mid: Mid, j: i32 }
      fn main() -> i32 {
        let t = Top { mid: Mid { cap: Cap { e: Hold.Some(Node { v: 7 }), n: 3 }, k: 1 }, j: 2 };
        return t.j + t.mid.k + t.mid.cap.n;
      }
    `,
      6,
    );
  });

  it("releases a heap struct's value-struct member the program never reads", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      struct Wrap { cap: Cap, k: i32 }
      fn main() -> i32 {
        let w = Wrap { cap: Cap { e: Hold.Some(Node { v: 7 }), n: 3 }, k: 1 };
        return w.k;
      }
    `,
      1,
    );
  });

  it("releases a moved argument's embedded payload in the callee's frame", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn take(c: Cap) -> i32 { return c.n; }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        return take(cap);
      }
    `,
      3,
    );
  });

  it("releases a returned value struct's embedded payload in the caller's frame", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn make() -> Cap { return Cap { e: Hold.Some(Node { v: 7 }), n: 3 }; }
      fn main() -> i32 {
        let cap = make();
        return cap.n;
      }
    `,
      3,
    );
  });

  it("releases every per-iteration row's embedded payload", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let mut acc = 0;
        for mut i in 0..10 {
          let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
          acc += cap.n;
        }
        return acc;
      }
    `,
      30,
    );
  });

  it("releases a boxed enum's value-struct payload's embedded words", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      enum Big { Big(Cap), Empty }
      fn main() -> i32 {
        let b = Big.Big(Cap { e: Hold.Some(Node { v: 7 }), n: 3 });
        return 3;
      }
    `,
      3,
    );
  });

  it("releases the row's remaining members after one member's overwrite", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Pair2 { a: Hold, b: Hold, n: i32 }
      fn main() -> i32 {
        let mut p = Pair2 { a: Hold.Some(Node { v: 7 }), b: Hold.Some(Node { v: 9 }), n: 1 };
        p.a = Hold.None;
        let x = match p.a { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        let y = match p.b { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        return x + y;
      }
    `,
      9,
    );
  });

  it("releases a heap struct's value member after a whole-member overwrite", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      struct Wrap { cap: Cap, k: i32 }
      fn main() -> i32 {
        let mut w = Wrap { cap: Cap { e: Hold.Some(Node { v: 7 }), n: 3 }, k: 1 };
        w.cap = Cap { e: Hold.None, n: 5 };
        let x = match w.cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w2) => w2 as i32 };
        return x + w.k + w.cap.n;
      }
    `,
      6,
    );
  });
});

describe("guarded span rows: the member-overwrite law", () => {
  // The uncured tree wrote the new variant's words straight over the old
  // ones: the old Some(Node)'s handle never released (the print below never
  // fired), and the count leaked.
  it("releases the old variant's payload when a member overwrites it", async () => {
    await runMainPrints(
      `
      struct Node { v: i32 }
      impl Drop for Node {
        fn drop(mut self) { println("NODE-DROP"); }
      }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let mut cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        cap.e = Hold.None;
        let x = match cap.e { Hold.Some(node) => node.v, Hold.None => 42, Hold.Pair(w) => w as i32 };
        return x;
      }
    `,
      42,
      ["NODE-DROP\n"],
    );
  });
});

describe("guarded span rows: the read-side law", () => {
  // The uncured tree's read consumed the row's reference into the match's
  // working temp: a second read through the same row answered freed memory
  // (the values looked right while the allocator sat still, and corrupted
  // the recycled block's header under churn). The cured read takes its own
  // count — both reads answer the live payload, and the row's own count
  // releases once at the frame's end (exactly one NODE-DROP).
  it("reads the member twice through the struct and drops the payload once", async () => {
    await runMainPrints(
      `
      struct Node { v: i32 }
      impl Drop for Node {
        fn drop(mut self) { println("NODE-DROP"); }
      }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        let a = match cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        let b = match cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        return a * 100 + b;
      }
    `,
      707,
      ["NODE-DROP\n"],
    );
  });

  it("answers both reads exactly with the allocator churned between them", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn churn() -> i32 {
        let a = Node { v: 111111 };
        let b = Node { v: 222222 };
        let c = Node { v: 333333 };
        return a.v + b.v + c.v;
      }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        let a = match cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        let t = churn();
        let b = match cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        let r = a * 1000 + b;
        if t == 666666 { return r; }
        return r + 100000;
      }
    `,
      7007,
    );
  });

  it("keeps the nested embedding's reads exact at depth 3", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      value struct Mid { cap: Cap, k: i32 }
      value struct Top { mid: Mid, j: i32 }
      fn main() -> i32 {
        let t = Top { mid: Mid { cap: Cap { e: Hold.Some(Node { v: 7 }), n: 3 }, k: 1 }, j: 2 };
        let x = match t.mid.cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        let y = match t.mid.cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        return x * 1000 + y * 10 + t.j;
      }
    `,
      7072,
    );
  });

  it("keeps the looped closure's env-captured row balanced", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 3 }), n: 3 };
        let f = fn() -> i32 {
          return match cap.e {
            Hold.Some(node) => node.v,
            Hold.None => 0,
            Hold.Pair(w) => w as i32,
          };
        };
        let mut acc = 0;
        for mut i in 0..5 {
          acc += f();
        }
        return acc;
      }
    `,
      15,
    );
  });

  it("reads the mut local's member exactly across the overwrite", async () => {
    await runMainPrints(
      `
      struct Node { v: i32 }
      impl Drop for Node {
        fn drop(mut self) { println("NODE-DROP"); }
      }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let mut cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        cap.e = Hold.None;
        let x = match cap.e { Hold.Some(node) => node.v, Hold.None => 42, Hold.Pair(w) => w as i32 };
        let y = match cap.e { Hold.Some(node) => node.v, Hold.None => 42, Hold.Pair(w) => w as i32 };
        return x * 100 + y;
      }
    `,
      4242,
      ["NODE-DROP\n"],
    );
  });

  it("keeps a row copy's counts exact (copy then two reads)", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        let cap2 = cap;
        let x = match cap2.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        let y = match cap.e { Hold.Some(node) => node.v, Hold.None => 0, Hold.Pair(w) => w as i32 };
        return x * 100 + y + cap.n;
      }
    `,
      710,
    );
  });
});
