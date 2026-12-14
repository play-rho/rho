import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * Negative and edge sweep for deferred initialization, beyond the matrix in
 * deferred-init.test.ts: the branch-use shapes (the read in the branch that
 * did NOT assign), nested-if joins, the break path out of an assigning loop,
 * shadowing, the `?` propagation paths, and the scope-exit soundness when a
 * heap-typed binding is NEVER assigned (zero live objects at exit).
 */

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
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

function reject(source: string, messagePart: string): Diagnostic | undefined {
  const result = check(source);
  assert.equal(result.ok, false, `expected the program to be rejected: ${source}`);
  const diag = result.diagnostics.find((d) => d.message.includes(messagePart));
  assert.ok(diag, `wanted a diagnostic containing '${messagePart}': ${JSON.stringify(result.diagnostics)}`);
  return diag;
}

describe("deferred init: branch shapes at the join", () => {
  it("the branch that did NOT assign cannot read the binding either", () => {
    // The then-branch assigns AND returns, so the else-branch is the only
    // path with the join as its target — and the binding is unassigned
    // along it. A read there is the use error.
    reject(
      `fn main() -> i32 {
        let x: i32;
        if 1 < 2 { x = 1; return x; } else { return x; }
      }`,
      "not assigned yet",
    );
  });

  it("a nested if under both outer branches must assign in BOTH inner arms", async () => {
    await runMain(
      `fn main() -> i32 {
        let x: i32;
        if 1 < 2 { if 2 < 3 { x = 10; } else { x = 20; } } else { x = 30; }
        return x;
      }`,
      10,
    );
  });

  it("a nested if assigning in only one inner arm leaves the join unassigned", () => {
    reject(
      `fn main() -> i32 {
        let x: i32;
        if 1 < 2 { if 2 < 3 { x = 10; } } else { x = 30; }
        return x;
      }`,
      "not assigned yet",
    );
  });

  it("an inner one-sided if poisons the whole outer branch", () => {
    // Even though the outer if covers both arms, the then-arm's inner if
    // leaves a path where the binding stays unassigned.
    reject(
      `fn main() -> i32 {
        let x: i32;
        if 1 < 2 {
          if 3 < 4 { x = 1; }
        } else {
          x = 2;
        }
        return x;
      }`,
      "not assigned yet",
    );
  });

  it("an else-if chain assigning in every leaf joins assigned", async () => {
    await runMain(
      `fn main() -> i32 {
        let x: i32;
        if 1 > 2 { x = 1; } else if 2 > 3 { x = 2; } else if 3 > 4 { x = 3; } else { x = 4; }
        return x;
      }`,
      4,
    );
  });

  it("an else-if chain whose last arm has no else leaves a fall-through path unassigned", () => {
    reject(
      `fn main() -> i32 {
        let x: i32;
        if 1 > 2 { x = 1; } else if 2 > 3 { x = 2; }
        return x;
      }`,
      "not assigned yet",
    );
  });
});

describe("deferred init: loop shapes", () => {
  it("an assignment before a break does not survive the loop either", () => {
    // Every iteration assigns, and the only exit is the break — the
    // conservative rule still refuses the read after the loop.
    reject(
      `fn main() -> i32 {
        let x: i32;
        let mut n = 0;
        while n < 5 {
          x = n * 2;
          if n == 2 { break; }
          n += 1;
        }
        return x;
      }`,
      "not assigned yet",
    );
  });

  it("a let mut binding reassigned inside the loop reads only after a post-loop assignment", async () => {
    // The loop-body law holds for the mut form too: the loop's last
    // assignment never escapes, so the read must come after a fresh one.
    reject(
      `fn main() -> i32 {
        let mut x: i32;
        let mut n = 0;
        while n < 3 { x = n; n += 1; }
        return x;
      }`,
      "not assigned yet",
    );
    await runMain(
      `fn main() -> i32 {
        let mut x: i32;
        let mut n = 0;
        while n < 3 { x = n; n += 1; }
        x = 9;
        return x;
      }`,
      9,
    );
  });

  it("a deferred binding declared per iteration assigns and reads inside the body", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut total = 0;
        for i in 0..3 {
          let x: i32;
          x = i * 10;
          total += x;
        }
        return total;
      }`,
      30,
    );
  });

  it("a heap-typed per-iteration deferral releases each iteration's value", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < 100 {
          let a: Array[i32];
          a = [i, i + 1];
          total += a.len();
          i += 1;
        }
        return total;
      }`,
      200,
    );
  });

  it("an assignment inside a labeled inner loop never survives the outer", () => {
    reject(
      `fn main() -> i32 {
        let x: i32;
        outer: while true {
          inner: while true {
            x = 1;
            break outer;
          }
        }
        return x;
      }`,
      "not assigned yet",
    );
  });
});

describe("deferred init: match and try paths", () => {
  it("a brace-less match arm cannot carry an assignment (assignments are not expressions)", () => {
    reject(
      `fn main() -> i32 {
        let x: i32;
        match 1 {
          1 => x = 10,
          _ => x = 20,
        }
        return x;
      }`,
      "expected ',' or '}' after match arm, found '='",
    );
  });

  it("an Option payload arm that assigns joins like any branch", async () => {
    await runMain(
      `fn pick() -> Option[i32] {
        Some(6)
      }
      fn main() -> i32 {
        let x: i32;
        match pick() {
          Some(v) => { x = v; }
          None => { x = 0 - 1; }
        }
        return x;
      }`,
      6,
    );
  });

  it("a deferred binding initialized from a '?' propagation runs and propagates", async () => {
    // The assignment initializes (the Ok path); the Err path returns before
    // the binding is ever read, so the null slot is sound.
    await runMain(
      `fn inner(ok: bool) -> Result[i32, string] {
        if ok {
          return Ok(5);
        }
        return Err("bad");
      }
      fn load(ok: bool) -> Result[i32, string] {
        let x: i32;
        x = inner(ok)?;
        Ok(x)
      }
      fn main() -> i32 {
        let ok = match load(true) { Ok(v) => v, Err(_) => 0 - 1 };
        let errLen = match load(false) { Ok(_) => 0, Err(e) => str_len(e) as i32 };
        return ok * 10 + errLen;
      }`,
      53,
    );
  });

  it("reading an unassigned binding through '?' is the use error", () => {
    reject(
      `fn inner() -> Result[i32, string] {
        Ok(1)
      }
      fn load() -> Result[i32, string] {
        let r: Result[i32, string];
        let v = r?;
        Ok(v)
      }`,
      "not assigned yet",
    );
  });
});

describe("deferred init: shadowing and captures", () => {
  it("an inner shadow leaves the outer deferral untouched", async () => {
    await runMain(
      `fn main() -> i32 {
        let x: i32;
        {
          let x = 5;
        }
        x = 1;
        return x;
      }`,
      1,
    );
  });

  it("an inner shadow's own reads do not count as the outer's assignment", () => {
    reject(
      `fn main() -> i32 {
        let x: i32;
        {
          let x = 5;
        }
        return x;
      }`,
      "not assigned yet",
    );
  });

  it("a closure defined after the assignment captures the value", async () => {
    await runMain(
      `fn main() -> i32 {
        let x: i32;
        x = 5;
        let f = fn() -> i32 { x };
        return f();
      }`,
      5,
    );
  });

  it("a closure capture before the assignment is the use error, mut form included", () => {
    reject(
      `fn main() -> i32 {
        let mut x: i32;
        let f = fn() -> i32 { x };
        x = 1;
        return f();
      }`,
      "not assigned yet",
    );
  });

  it("the assignment must precede the capture textually, not just run earlier", () => {
    // The capture is in the closure body; a later assignment does not make
    // the earlier capture sound.
    reject(
      `fn main() -> i32 {
        let x: i32;
        let f = fn() -> i32 { x };
        x = 1;
        return f();
      }`,
      "not assigned yet",
    );
  });
});

describe("deferred init: never-assigned bindings stay sound", () => {
  it("a heap binding never assigned releases nothing and leaks nothing", async () => {
    await runMain(`fn main() -> i32 { let a: Array[i32]; return 0; }`, 0);
  });

  it("several never-assigned heap bindings all release soundly", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32];
        let s: Set[string];
        let m: Map[string, i32];
        let b: Bytes;
        let t: (i32, i32);
        return 0;
      }`,
      0,
    );
  });

  it("a struct-typed binding never assigned leaks nothing", async () => {
    await runMain(
      `struct P {
        x: i32,
        y: i32,
      }
      fn main() -> i32 {
        let p: P;
        return 0;
      }`,
      0,
    );
  });

  it("a heap binding assigned only inside a function that returns before the use", async () => {
    // The function-level exit releases whatever the branch assigned; the
    // never-reached path's slot is never even materialized.
    await runMain(
      `fn f(assign: bool) -> i32 {
        let a: Array[i32];
        if assign {
          a = [1, 2, 3];
          return a.len();
        }
        return 0;
      }
      fn main() -> i32 {
        return f(true) + f(false) * 10;
      }`,
      3,
    );
  });

  it("a never-assigned binding may be re-shadowed after its scope", async () => {
    await runMain(
      `fn main() -> i32 {
        {
          let a: Array[i32];
        }
        let a: Array[i32];
        a = [1];
        return a.len();
      }`,
      1,
    );
  });
});

describe("deferred init: the annotation and pattern laws", () => {
  it("a destructuring deferral names the single-name rule", () => {
    reject(
      `fn main() -> i32 {
        let (a, b): (i32, i32);
        return 0;
      }`,
      "deferred initialization binds a single name",
    );
  });

  it("an annotation-less deferral names the rewrite", () => {
    reject(
      `fn main() -> i32 {
        let x;
        return 0;
      }`,
      "needs a type annotation",
    );
  });

  it("a deferral with only a mut keyword and no annotation is the same error", () => {
    reject(
      `fn main() -> i32 {
        let mut x;
        return 0;
      }`,
      "needs a type annotation",
    );
  });

  it("a tuple-typed deferral is fine — the tuple is one value", async () => {
    await runMain(
      `fn main() -> i32 {
        let t: (i32, string);
        t = (3, "xy");
        return t.0 * 10 + t.1.len();
      }`,
      32,
    );
  });

  it("a dyn trait binding defers and dispatches after assignment", async () => {
    await runMain(
      `trait Speak {
        fn word(self) -> i32
      }
      struct Dog {
        n: i32
      }
      impl Speak for Dog {
        fn word(self) -> i32 {
          self.n
        }
      }
      fn main() -> i32 {
        let s: dyn Speak;
        s = Dog { n: 7 };
        return s.word();
      }`,
      7,
    );
  });
});
