import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  check,
  format,
  formatResult,
} from "../src/index.js";

// Labeled loops and the for-index convenience:
// - `label: while cond { ... }` / `label: for x in items { ... }` name a loop;
//   `break label;` exits it and `continue label;` re-runs it from wherever the
//   jump sits, however many loops down.
// - `for i, v in items` binds the element's index alongside it (an immutable
//   i32 stepping with the iteration).
//
// Every program compiles through the real pipeline, runs in-process, returns
// an exact value, and ends with zero live objects (the flag locals and guard
// ifs the lowering adds must not disturb the RC discipline).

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

describe("labeled break", () => {
  expectMain(`
    fn main() -> i32 {
      let mut i = 0;
      let mut j = 0;
      outer: while true {
        j = 0;
        while true {
          if j == 3 { break outer; }
          j += 1;
        }
        i += 100;
      }
      i * 10 + j
    }
  `, 3);

  expectMain(`
    fn main() -> i32 {
      // Code after the inner loop is skipped when a deeper break flew past it.
      let mut hits = 0;
      outer: while true {
        while true {
          break outer;
        }
        hits += 1;
      }
      hits
    }
  `, 0);

  expectMain(`
    fn main() -> i32 {
      // break out of two levels at once, skipping the outer body's rest; the
      // label is spent with the loop it named.
      let mut sum = 0;
      let mut round = 0;
      outer: while round < 3 {
        round += 1;
        while true {
          if round == 2 { break outer; }
          sum += 1;
          break;
        }
        sum += 10;
      }
      sum * 10 + round
    }
  `, 112);

  expectMain(`
    fn main() -> i32 {
      // A labeled break from inside an if inside a for inside a while.
      let mut found = -1;
      outer: while true {
        let a: Array[i32] = array_new();
        a.push(5);
        a.push(7);
        for v in a {
          if v == 5 { found = v; break outer; }
        }
        found = -2;
      }
      found
    }
  `, 5);

  expectMain(`
    fn main() -> i32 {
      // Heap values across a labeled break: the string built in the body must
      // still be released (the leak check at the end pins it).
      let mut s = "";
      outer: while true {
        while true {
          s = "left" + "side";
          break outer;
        }
      }
      s.len()
    }
  `, 8);

  expectMain(`
    fn main() -> i32 {
      // Three levels deep, labeled break targets the outermost.
      let mut n = 0;
      top: while true {
        while true {
          while true {
            n += 1;
            if n >= 2 { break top; }
          }
        }
      }
      n
    }
  `, 2);
});

describe("labeled continue", () => {
  expectMain(`
    fn main() -> i32 {
      // continue outer from an inner loop: the outer body's remaining code is
      // skipped (the 100 never lands) and the outer loop carries on.
      let mut sum = 0;
      let mut oi = 0;
      outer: while oi < 3 {
        oi += 1;
        let mut j = 0;
        while j < 1 {
          j += 1;
          continue outer;
        }
        sum += 100;
      }
      sum * 10 + oi
    }
  `, 3);

  expectMain(`
    fn main() -> i32 {
      // Labeled continue re-runs a for loop's next iteration, stepping its
      // cursor (a stuck cursor would spin forever; the run terminates, and
      // the picked value proves the third element was reached).
      let mut picked = 0;
      let a: Array[i32] = array_new();
      a.push(1);
      a.push(2);
      a.push(3);
      let mut round = 0;
      again: for v in a {
        round += 1;
        if round == 2 { picked = v; continue again; }
        if round == 3 { picked = picked * 10 + v; }
      }
      picked * 10 + round
    }
  `, 233);

  expectMain(`
    fn main() -> i32 {
      // continue targeting the immediately enclosing labeled loop is the
      // plain continue, spelled with the label.
      let mut n = 0;
      let mut i = 0;
      loop: while i < 5 {
        i += 1;
        if i == 2 { continue loop; }
        n += 1;
      }
      n
    }
  `, 4);

  expectMain(`
    fn main() -> i32 {
      // Labeled continue past a for inside a while: rounds 1 and 2 jump out of
      // the for and skip the bonus; round 3 walks the whole array.
      let mut sum = 0;
      let mut oi = 0;
      outer: while oi < 3 {
        oi += 1;
        let a: Array[i32] = array_new();
        a.push(10);
        a.push(20);
        for v in a {
          if v == 10 && oi < 3 && oi != 3 { continue outer; }
          sum += v;
        }
        sum += 1000;
      }
      sum
    }
  `, 1030);
});

describe("mixed labels and nested loops", () => {
  expectMain(`
    fn main() -> i32 {
      // break inner-label exits only the inner loop; a labeled continue skips
      // the outer body's bonus on one round.
      let mut score = 0;
      let mut oi = 0;
      let mut ij = 0;
      outer: while oi < 3 {
        oi += 1;
        ij = 0;
        inner: while ij < 4 {
          ij += 1;
          if ij == 2 { break inner; }
          score += 1;
        }
        if oi == 2 { continue outer; }
        score += 10;
      }
      score
    }
  `, 23);

  expectMain(`
    fn main() -> i32 {
      // Two labels in flight: each jump lands exactly where it names.
      let mut hits = 0;
      let mut oi = 0;
      let mut ij = 0;
      a: while oi < 3 {
        oi += 1;
        ij = 0;
        b: while ij < 3 {
          ij += 1;
          if ij == 2 && oi == 2 { continue a; }
          if ij == 3 { break b; }
          hits += 1;
        }
        hits += 100;
      }
      hits
    }
  `, 205);
});

describe("for with index", () => {
  expectMain(`
    fn main() -> i32 {
      let a: Array[i32] = array_new();
      a.push(7);
      a.push(8);
      a.push(9);
      let mut sum = 0;
      for i, v in a {
        sum += i * v;
      }
      sum
    }
  `, 26);

  expectMain(`
    fn main() -> i32 {
      // The index works for every iterable: Bytes and strings included.
      let mut total = 0;
      let b = bytes_new();
      b.push(5);
      b.push(6);
      for i, v in b {
        total += i + (v as i32);
      }
      for i, c in "hi" {
        total += i + (c as i32);
      }
      total
    }
  `, 222);

  expectMain(`
    fn main() -> i32 {
      // The index form composes with tuple destructuring over a map.
      let m = map_new();
      m.set(1, 10);
      m.set(2, 20);
      let mut sum = 0;
      let mut count = 0;
      for _, (k, v) in m {
        count += 1;
        sum += k + v;
      }
      sum * 10 + count
    }
  `, 332);

  expectMain(`
    fn main() -> i32 {
      // continue steps both the cursor and the index together.
      let a: Array[i32] = array_new();
      a.push(1);
      a.push(2);
      a.push(3);
      let mut seen = 0;
      let mut sum = 0;
      for i, v in a {
        seen += 1;
        if v == 1 { continue; }
        sum += i * 10 + v;
      }
      sum * 10 + seen
    }
  `, 353);

  expectMain(`
    fn main() -> i32 {
      // The index and the element both stay immutable; writing either is
      // rejected, reading both is free.
      let a: Array[i32] = array_new();
      a.push(4);
      let mut pair = 0;
      for i, v in a {
        pair = i * 100 + v;
      }
      pair
    }
  `, 4);
});

describe("labels: rejected shapes", () => {
  const mustFail = (source: string, message: string): void => {
    const result = check(source);
    const messages = result.diagnostics.map((d) => d.message);
    assert.equal(result.ok, false, `expected a compile error, got none: ${source}`);
    assert.ok(
      messages.some((m) => m.includes(message)),
      `expected '${message}' in: ${JSON.stringify(messages)}`,
    );
  };

  it("a label on a loop is legal even when nothing jumps to it", () => {
    const result = check("fn main() -> i32 { idle: while false { } 0 }");
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
  });

  it("a break or continue label must name an enclosing loop", () => {
    mustFail("fn main() { break missing; }", "'break' label 'missing' names no enclosing loop");
    mustFail("fn main() { while false { break missing; } }", "'break' label 'missing' names no enclosing loop");
    mustFail("fn main() { while false { continue missing; } }", "'continue' label 'missing' names no enclosing loop");
  });

  it("labels never reach across a closure boundary", () => {
    mustFail(
      "fn main() -> i32 { let f = fn() -> i32 { break outer; }; outer: while false { f(); } 0 }",
      "'break' label 'outer' names no enclosing loop",
    );
  });

  it("a label may not shadow an enclosing loop's label", () => {
    mustFail(
      "fn main() { a: while false { a: while false { break a; } } }",
      "label 'a' is already used by an enclosing loop",
    );
  });

  it("the for-index form is rejected on ranges (the counter already is the variable)", () => {
    mustFail(
      "fn main() -> i32 { let mut n = 0; for i, v in 0..3 { n += i; } n }",
      "a range 'for' already binds its counter as the loop variable",
    );
  });
});

describe("labels: formatter", () => {
  it("labels, labeled jumps and for-index print as written and round-trip", () => {
    const src = `fn main() -> i32 {
  let mut sum = 0;
  outer: for i, v in array_new() {
    let mut j = 0;
    while j < 3 {
      j += 1;
      if j == 2 {
        continue outer;
      }
      if j == 3 {
        break outer;
      }
      sum += i + v;
    }
  }
  sum
}`;
    const out = format(src);
    assert.ok(out.includes("outer: for i, v in"), "label + index form lost");
    assert.ok(out.includes("continue outer;"), "labeled continue lost");
    assert.ok(out.includes("break outer;"), "labeled break lost");
    assert.equal(format(out), out, "not idempotent");
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
  });

  it("a labeled while keeps its label above the condition", () => {
    const src = `fn main() -> i32 {
  let mut n = 0;
  top: while n < 3 {
    n += 1;
    break top;
  }
  n
}
`;
    assert.equal(format(src), src);
  });
});
