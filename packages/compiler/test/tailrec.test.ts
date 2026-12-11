import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, eliminateTailRecursion, lowerModule, check } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/index.js";

/** Compile (TCO on unless overridden), run main(), and leak-check. */
async function runMain(
  source: string,
  opts?: { tailCallOpt?: boolean },
): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(live(), 0, "every heap object must be released");
  return { value, live: 0 };
}

/** Run the raw tail-recursion pass over a lowered module (pre-RC shape). */
function tcoIr(source: string): { ir: IrModule; transformed: string[] } {
  const checked = check(source);
  assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked.diagnostics, null, 2)}`);
  const ir = lowerModule(checked);
  const { transformed } = eliminateTailRecursion(ir);
  return { ir, transformed };
}

/** Deep count of direct calls to `name` in a function body. */
function selfCalls(fnBody: IrInstr[], name: string): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (instr.func === name) n++;
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      }
    }
  };
  walk(fnBody);
  return n;
}

function findFunc(ir: IrModule, name: string): IrInstr[] {
  const fn = ir.funcs.find((f) => f.name === name);
  assert.ok(fn, `expected function ${name} in the IR`);
  return fn.body;
}

const COUNT_1M = `
  fn count(n: i64, acc: i64) -> i64 {
    if n == 0i64 { acc } else { count(n - 1i64, acc + 1i64) }
  }
  fn main() -> i64 { count(1000000i64, 0i64) }
`;

describe("tailrec: IR shape", () => {
  it("transforms a tail call in a non-final match arm's block body (the arm-skip suffix is transparent)", () => {
    const { ir, transformed } = tcoIr(`
      fn walk(n: i64) -> i64 {
        if n <= 0i64 { return 0; }
        match n % 3i64 {
          0 => { walk(n - 1i64) },
          1 => { walk(n - 1i64) },
          _ => { walk(n - 1i64) },
        }
      }
      fn main() -> i32 { walk(5) as i32 }
    `);
    assert.ok(transformed.includes("walk"), `walk should transform, got ${transformed}`);
    const body = findFunc(ir, "walk");
    assert.equal(selfCalls(body, "walk"), 0, "no self-call may remain");
  });

  it("runs 1,000,000-deep match-arm-block recursion in constant stack, leak-free", async () => {
    const { value } = await runMain(`
      fn walk(n: i64) -> i64 {
        if n <= 0i64 { return 0; }
        match n % 3i64 {
          0 => { walk(n - 1i64) },
          1 => { walk(n - 1i64) },
          _ => { walk(n - 1i64) },
        }
      }
      fn main() -> i32 { walk(1000000) as i32 }
    `);
    assert.equal(value, 0);
  });

  it("keeps a user-shaped if/return suffix from being treated as transparent", () => {
    // A user flag cleared under a condition the pass cannot prove: the
    // structural check must reject the suffix and leave plain recursion.
    const { transformed } = tcoIr(`
      fn f(n: i32, acc: i32) -> i32 {
        if n == 0 { return acc; }
        let mut ok = true;
        let r = f(n - 1, acc + 1);
        if n > 5 { ok = false; }
        if ok { return r; }
        return acc;
      }
      fn main() -> i32 { f(9, 0) }
    `);
    assert.ok(!transformed.includes("f"), "the suffix must not count as transparent");
  });

  it("rewrites a tail-recursive function into a loop and removes the self-call", () => {
    const { ir, transformed } = tcoIr(COUNT_1M);
    assert.deepEqual(transformed, ["count"], "count must be transformed, main untouched");
    const body = findFunc(ir, "count");
    assert.equal(body[0]?.k, "while", "the function body becomes one wrapper loop");
    assert.equal(selfCalls(body, "count"), 0, "no direct self-call may remain");
    const mainBody = findFunc(ir, "main");
    assert.equal(selfCalls(mainBody, "count"), 1, "the call site in main is unchanged");
  });

  it("does not touch non-tail self-recursion", () => {
    const { ir, transformed } = tcoIr(`
      fn fact(n: i32) -> i32 {
        if n <= 1 { 1 } else { n * fact(n - 1) }
      }
      fn main() -> i32 { fact(6) }
    `);
    assert.deepEqual(transformed, [], "n * fact(n-1) is not a tail call: no rewrite");
    assert.equal(selfCalls(findFunc(ir, "fact"), "fact"), 1, "the recursive call stays");
  });

  it("does not touch mutual recursion", () => {
    const { ir, transformed } = tcoIr(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(9) * 10 + even(10) }
    `);
    assert.deepEqual(transformed, [], "mutual recursion is out of scope for the pass");
    assert.equal(selfCalls(findFunc(ir, "even"), "even"), 0);
    assert.equal(selfCalls(findFunc(ir, "odd"), "odd"), 0);
  });

  it("bails when a closure captures a parameter, keeping plain recursion", () => {
    const { ir, transformed } = tcoIr(`
      fn g(n: i32, acc: i32) -> i32 {
        let read = fn() -> i32 { return n; };
        if n == 0 { acc + read() } else { g(n - 1, acc + 1) }
      }
      fn main() -> i32 { g(5, 0) }
    `);
    assert.deepEqual(transformed, [], "a captured parameter makes the function bail");
    assert.equal(selfCalls(findFunc(ir, "g"), "g"), 1, "the recursive call stays");
  });

  it("keeps transforming when only a non-parameter local is captured", () => {
    const { transformed } = tcoIr(`
      fn f(n: i32) -> i32 {
        if n == 0 { 42 } else {
          let mut x = 0;
          let inc = fn() -> unit { x += 1; };
          inc();
          f(n - 1)
        }
      }
      fn main() -> i32 { f(100) }
    `);
    assert.deepEqual(transformed, ["f"], "capturing a local does not block the rewrite");
  });

  it("transforms tail calls through if/else arms where one arm falls through", () => {
    const { ir, transformed } = tcoIr(`
      fn pick(n: i32, acc: i32) -> i32 {
        if n == 0 { acc } else { pick(n - 1, acc + n) }
      }
      fn main() -> i32 { pick(10, 0) }
    `);
    assert.deepEqual(transformed, ["pick"]);
    assert.equal(selfCalls(findFunc(ir, "pick"), "pick"), 0);
  });

  it("bails when a self call sits inside a while body (continue would bind to that loop)", () => {
    const { ir, transformed } = tcoIr(`
      fn h(n: i32, a: i32) -> i32 {
        let mut acc = a;
        while n > 0 {
          return h(n - 1, acc + 1);
        }
        acc
      }
      fn main() -> i32 { h(1000, 0) }
    `);
    assert.deepEqual(transformed, [], "a call inside a loop body is not rewritten");
    assert.equal(selfCalls(findFunc(ir, "h"), "h"), 1, "the recursive call stays");
  });

  it("transforms when the tail call follows a while loop in the same body", () => {
    const { ir, transformed } = tcoIr(`
      fn g(n: i32, acc: i32) -> i32 {
        let mut i = 0;
        while i < 2 { i += 1; }
        if n == 0 { acc } else { g(n - 1, acc + i) }
      }
      fn main() -> i32 { g(100000, 0) }
    `);
    assert.deepEqual(transformed, ["g"]);
    assert.equal(selfCalls(findFunc(ir, "g"), "g"), 0);
  });

  it("transforms an explicit `return f(...)` inside a match arm (return temp, not the match carrier)", () => {
    const { ir, transformed } = tcoIr(`
      enum Chain {
        End(i32),
        More(i32, Chain)
      }
      fn len(c: Chain, acc: i32) -> i32 {
        match c {
          Chain::End(_) => { return acc; }
          Chain::More(_, rest) => { return len(rest, acc + 1); }
        }
      }
      fn main() -> i32 { return 0; }
    `);
    assert.deepEqual(transformed, ["len"]);
    assert.equal(selfCalls(findFunc(ir, "len"), "len"), 0);
  });
});

describe("tailrec: behavior", () => {
  it("runs tail-recursive sum, fact, and fib correctly", async () => {
    const { value } = await runMain(`
      fn sum(n: i32, acc: i32) -> i32 {
        if n == 0 { acc } else { sum(n - 1, acc + n) }
      }
      fn fact(n: i64, acc: i64) -> i64 {
        if n <= 1i64 { acc } else { fact(n - 1i64, acc * n) }
      }
      fn fib(n: i32, a: i32, b: i32) -> i32 {
        if n == 0 { a } else { fib(n - 1, b, a + b) }
      }
      fn main() -> i64 {
        sum(100, 0) as i64 + fact(20i64, 1i64) + fib(20, 0, 1) as i64
      }
    `);
    // sum(100)=5050, fact(20)=2432902008176640000, fib(20)=6765
    assert.equal(value, 5050n + 2432902008176640000n + 6765n);
  });

  it("handles tail calls through match arms with a heap parameter, leak-free", async () => {
    const { value } = await runMain(`
      enum E {
        Leaf(i32),
        Node(i32, E)
      }
      fn depth(e: E, acc: i32) -> i32 {
        match e {
          E::Leaf(_) => { acc }
          E::Node(v, rest) => { depth(rest, acc + v) }
        }
      }
      fn main() -> i32 {
        let e = E::Node(1, E::Node(2, E::Node(3, E::Leaf(4))));
        depth(e, 0)
      }
    `);
    // The accumulation adds every Node payload; the Leaf returns acc as is.
    assert.equal(value, 1 + 2 + 3);
  });

  it("rebinds arguments without clobbering mutated locals", async () => {
    const { value } = await runMain(`
      fn go(n: i32, acc: i32) -> i32 {
        let mut m = n;
        let mut a = acc;
        if m == 0 {
          a
        } else {
          a = a + m;
          m = m - 1;
          go(m, a)
        }
      }
      fn main() -> i32 { go(1000, 0) }
    `);
    assert.equal(value, (1000 * 1001) / 2);
  });

  it("keeps correct results when only some branches tail-call", async () => {
    const { value } = await runMain(`
      fn mix(n: i32, acc: i32) -> i32 {
        if n == 0 {
          acc
        } else if n / 2 * 2 == n {
          mix(n - 1, acc + n)
        } else {
          mix(n - 1, acc + 2 * n)
        }
      }
      fn main() -> i32 { mix(1000, 0) }
    `);
    // Even steps add n, odd steps add 2n.
    let want = 0;
    for (let n = 1; n <= 1000; n++) want += n % 2 === 0 ? n : 2 * n;
    assert.equal(value, want);
  });

  it("supports unit-returning tail recursion", async () => {
    const { value } = await runMain(`
      fn tick(n: i32) {
        if n > 0 { tick(n - 1); }
      }
      fn main() -> i32 {
        tick(500000);
        return 5;
      }
    `);
    assert.equal(value, 5);
  });

  it("supports a transformed function used as a closure value elsewhere", async () => {
    const { value } = await runMain(`
      fn count(n: i32, acc: i32) -> i32 {
        if n == 0 { acc } else { count(n - 1, acc + 1) }
      }
      fn main() -> i32 {
        let g = count;
        g(300000, 0)
      }
    `);
    assert.equal(value, 300000);
  });

  it("still bails correctly at runtime when a captured-parameter function recurses", async () => {
    const { value } = await runMain(`
      fn g(n: i32, acc: i32) -> i32 {
        let read = fn() -> i32 { return n; };
        if n == 0 { acc + read() } else { g(n - 1, acc + 1) }
      }
      fn main() -> i32 { g(100, 0) }
    `);
    // read() observes each frame's own n; at the base frame n is 0.
    assert.equal(value, 100);
  });

  it("keeps in-loop tail calls recursive and correct", async () => {
    const { value } = await runMain(`
      fn h(n: i32, a: i32) -> i32 {
        let mut acc = a;
        while n > 0 {
          return h(n - 1, acc + 1);
        }
        acc
      }
      fn main() -> i32 { h(1000, 0) }
    `);
    assert.equal(value, 1000);
  });

  it("keeps a tail call that follows a while loop deep and correct", async () => {
    const { value } = await runMain(`
      fn g(n: i32, acc: i32) -> i32 {
        let mut i = 0;
        while i < 2 { i += 1; }
        if n == 0 { acc } else { g(n - 1, acc + i) }
      }
      fn main() -> i32 { g(300000, 0) }
    `);
    assert.equal(value, 600000);
  });

  it("transforms a tail-recursive trait method reached through devirtualized dispatch", async () => {
    const { value } = await runMain(`
      trait Seq {
        fn total(self, acc: i32) -> i32;
      }
      enum Chain {
        End(i32),
        More(i32, Chain)
      }
      impl Seq for Chain {
        fn total(self, acc: i32) -> i32 {
          match self {
            Chain::End(v) => { return acc + v; }
            Chain::More(v, rest) => { return rest.total(acc + v); }
          }
        }
      }
      fn build(n: i32, acc: Chain) -> Chain {
        if n == 0 { return acc; }
        return build(n - 1, Chain::More(n, acc));
      }
      fn main() -> i32 {
        let c = build(1000, Chain::End(0));
        return c.total(0);
      }
    `);
    assert.equal(value, (1000 * 1001) / 2);
  });
});

describe("tailrec: depth proof", () => {
  it("runs 1,000,000 tail iterations in constant stack (TCO on)", async () => {
    const { value } = await runMain(COUNT_1M);
    assert.equal(value, 1000000n);
  });

  it("the same program with the pass off overflows the stack (proof the transform fired)", async () => {
    const result = compile(COUNT_1M, { tailCallOpt: false });
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports["main"] as () => number | bigint;
    assert.throws(() => main(), (err: unknown) => {
      const message = String(err);
      assert.ok(
        /stack|call stack|RuntimeError|RangeError/i.test(message),
        `expected a stack overflow, got: ${message}`,
      );
      return true;
    });
  });

  it("the emitted (post-RC) IR for the 1M program has a loop and no recursive call", async () => {
    const result = compile(COUNT_1M);
    assert.equal(result.ok, true);
    assert.ok(result.ir, "compile exposes the final IR");
    const count = result.ir!.funcs.find((f) => f.name === "count");
    assert.ok(count, "count is in the module");
    assert.equal(count.body[0]?.k, "while", "emitted body is a loop");
    assert.equal(selfCalls(count.body, "count"), 0, "no recursive call is emitted");

    const off = compile(COUNT_1M, { tailCallOpt: false });
    assert.equal(off.ok, true);
    const offCount = off.ir!.funcs.find((f) => f.name === "count");
    assert.ok(offCount, "count is in the module");
    assert.notEqual(offCount.body[0]?.k, "while", "with the pass off, the body is not a loop");
    assert.equal(selfCalls(offCount.body, "count"), 1, "with the pass off, the recursive call remains");
  });
});
