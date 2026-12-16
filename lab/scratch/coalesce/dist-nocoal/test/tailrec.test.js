import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, eliminateTailRecursion, lowerModule, check } from "../src/index.js";
/** Compile (TCO on unless overridden), run main(), and leak-check. */
async function runMain(source, opts) {
    const result = compile(source, opts);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.wasm, "expected wasm output");
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const instance = await instantiateRho(result.wasm.slice());
    const main = instance.exports["main"];
    const live = instance.exports["__rho_live_objects"];
    const value = main();
    assert.equal(live(), 0, "every heap object must be released");
    return { value, live: 0 };
}
/** Run the raw tail-recursion pass over a lowered module (pre-RC shape). */
function tcoIr(source) {
    const checked = check(source);
    assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked.diagnostics, null, 2)}`);
    const ir = lowerModule(checked);
    const { transformed } = eliminateTailRecursion(ir);
    return { ir, transformed };
}
/** Deep count of direct calls to `name` in a function body. */
function selfCalls(fnBody, name) {
    let n = 0;
    const walk = (instrs) => {
        for (const instr of instrs) {
            if (instr.k === "call") {
                if (instr.func === name)
                    n++;
            }
            else if (instr.k === "if") {
                walk(instr.then);
                walk(instr.else);
            }
            else if (instr.k === "while") {
                walk(instr.condInstrs);
                walk(instr.body);
            }
        }
    };
    walk(fnBody);
    return n;
}
function findFunc(ir, name) {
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
    it("a while loop inside a non-final match arm's body keeps the arm-skip transparent", () => {
        // The flag-discipline walk must look through the arm body's while loop
        // (its condition and body never write the armOk flag), so the tail call
        // after the loop still re-enters the function directly.
        const { ir, transformed } = tcoIr(`
      fn walk(n: i64, acc: i64) -> i64 {
        if n <= 0i64 { return acc; }
        match n % 3i64 {
          0 => {
            let mut i = 0;
            while i < 2 { i += 1; }
            walk(n - 1i64, acc + 1i64)
          },
          1 => { walk(n - 1i64, acc + 1i64) },
          _ => { walk(n - 1i64, acc + 1i64) },
        }
      }
      fn main() -> i32 { walk(9, 0) as i32 }
    `);
        assert.deepEqual(transformed, ["walk"]);
        assert.equal(selfCalls(findFunc(ir, "walk"), "walk"), 0);
    });
    it("passing a parameter's value as a tail-call argument transforms (the lowerer evaluates args into fresh temps)", () => {
        // Re-binding writes arguments into parameter slots sequentially, so a
        // slot would read its already-overwritten neighbor — but source programs
        // never pass slots: `n` below reaches the call through a fresh temp, and
        // the rewrite is safe. The defensive bail for a real slot argument is
        // pinned at the IR level further down.
        const { transformed } = tcoIr(`
      fn f(n: i32, acc: i32) -> i32 {
        if n == 0 { return acc; }
        return f(n - 1, n);
      }
      fn main() -> i32 { f(3, 0) }
    `);
        assert.deepEqual(transformed, ["f"]);
    });
    it("bails when a self call's argument IS a parameter slot (the lowerer-change defense)", () => {
        // The exported pass accepts any IrModule; if a future lowering handed it
        // a call whose argument names a parameter slot directly, the sequential
        // re-binding would read a clobbered value, so the site must stay
        // unrewritten and the whole function bail to plain recursion. Source
        // programs cannot produce this shape (the test above shows why), so the
        // violation is injected into the lowered IR.
        const src = `
      fn f(n: i32, acc: i32) -> i32 {
        if n == 0 { return acc; }
        return f(n - 1, n);
      }
      fn main() -> i32 { f(3, 0) }
    `;
        const checked = check(src);
        assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
        const ir = lowerModule(checked);
        const fn = ir.funcs.find((f) => f.name === "f");
        const selfCall = fn.body.find((instr) => instr.k === "call" && instr.func === "f");
        assert.ok(selfCall, "a self call exists pre-transform");
        assert.equal(selfCall.args.length, 2, "arity matches so the slot check is what fires");
        selfCall.args[1] = fn.params[0].index;
        assert.deepEqual(eliminateTailRecursion(ir).transformed, []);
    });
    // Each `x = x + 1i64;` lowers to four IR instructions, so the statement
    // count tunes the flattened body size in steps of four: 6,200 statements
    // land at 24,814 instructions (just under MAX_TRANSFORM_INSTRS), 6,400 at
    // 25,614 (just over).
    it("a body just under the 25,000-instruction bound still transforms", () => {
        const churn = Array.from({ length: 6200 }, () => "    x = x + 1i64;").join("\n");
        const { transformed } = tcoIr(`
      fn f(n: i64, acc: i64) -> i64 {
        if n == 0i64 { return acc; }
        let mut x = 0i64;
${churn}
        return f(n - 1i64, x);
      }
      fn main() -> i64 { f(3i64, 0i64) }
    `);
        assert.deepEqual(transformed, ["f"], "just under the bound the rewrite still fires");
    });
    it("a body just over the 25,000-instruction bound keeps plain recursion", () => {
        const churn = Array.from({ length: 6400 }, () => "    x = x + 1i64;").join("\n");
        const { ir, transformed } = tcoIr(`
      fn f(n: i64, acc: i64) -> i64 {
        if n == 0i64 { return acc; }
        let mut x = 0i64;
${churn}
        return f(n - 1i64, x);
      }
      fn main() -> i64 { f(2i64, 0i64) }
    `);
        assert.deepEqual(transformed, [], "the size guard keeps the function recursive");
        assert.equal(selfCalls(findFunc(ir, "f"), "f"), 1, "the recursive call stays");
    });
    // The flag-discipline checks in the transparent-skip scan are a structural
    // defense: today's lowering always satisfies them, so the reject paths are
    // reachable only through IR built by hand (a future lowering change, or a
    // host feeding its own IrModule to the exported pass). These tests clone
    // the lowered module and inject violating writes to pin each reject.
    const MATCH_WALK = `
    fn walk(n: i64) -> i64 {
      if n <= 0i64 { return 0; }
      match n % 3i64 {
        0 => { walk(n - 1i64) },
        1 => { walk(n - 1i64) },
        _ => { walk(n - 1i64) },
      }
    }
    fn main() -> i32 { walk(5) as i32 }
  `;
    /** Lower MATCH_WALK; also return arm0's armOk flag slot. */
    function loweredWalkWithFlag() {
        const checked = check(MATCH_WALK);
        assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
        const ir = lowerModule(checked);
        const fn = ir.funcs.find((f) => f.name === "walk");
        assert.ok(fn, "walk lowered");
        for (const instr of fn.body) {
            if (instr.k === "declareLocal" && fn.locals[instr.local]?.name?.endsWith(".armOk")) {
                return { ir, flagSlot: instr.local };
            }
        }
        assert.fail("no armOk flag temp found in the lowered match");
    }
    function flagStore(flagSlot) {
        return { k: "storeLocal", dst: flagSlot, src: flagSlot, wasm: "i32" };
    }
    it("the pristine match still transforms (control for the injected-violation rejects)", () => {
        const { ir } = loweredWalkWithFlag();
        assert.deepEqual(eliminateTailRecursion(ir).transformed, ["walk"]);
    });
    it("rejects the skip when an if's else writes the flag deeper than one flat store", () => {
        const { ir, flagSlot } = loweredWalkWithFlag();
        const fn = ir.funcs.find((f) => f.name === "walk");
        // Before the trailing return: after it the pass would bail at the
        // trailing-carrier check before any suffix scan runs.
        fn.body.splice(fn.body.length - 1, 0, {
            k: "if",
            cond: flagSlot,
            then: [],
            else: [flagStore(flagSlot), flagStore(flagSlot)],
        });
        assert.deepEqual(eliminateTailRecursion(ir).transformed, [], "an unsanctioned flag write must reject the transparent skip");
    });
    it("rejects the skip when a while's condition writes the flag", () => {
        const { ir, flagSlot } = loweredWalkWithFlag();
        const fn = ir.funcs.find((f) => f.name === "walk");
        fn.body.splice(fn.body.length - 1, 0, {
            k: "while",
            condInstrs: [flagStore(flagSlot)],
            cond: flagSlot,
            body: [],
        });
        assert.deepEqual(eliminateTailRecursion(ir).transformed, []);
    });
    it("rejects the skip when a while's body writes the flag", () => {
        const { ir, flagSlot } = loweredWalkWithFlag();
        const fn = ir.funcs.find((f) => f.name === "walk");
        fn.body.splice(fn.body.length - 1, 0, {
            k: "while",
            condInstrs: [],
            cond: flagSlot,
            body: [flagStore(flagSlot)],
        });
        assert.deepEqual(eliminateTailRecursion(ir).transformed, []);
    });
    it("bails on a non-unit function whose body has no trailing return carrier", () => {
        // The lowerer always synthesizes a trailing return for checked modules;
        // through the pass's exported IrModule entry a hand-built body can end
        // differently, and then no call can be a tail call.
        const { ir } = loweredWalkWithFlag();
        const fn = ir.funcs.find((f) => f.name === "walk");
        const last = fn.body[fn.body.length - 1];
        assert.equal(last.k, "return");
        fn.body[fn.body.length - 1] = { k: "unreachable" };
        assert.deepEqual(eliminateTailRecursion(ir).transformed, []);
    });
});
describe("tailrec: behavior", () => {
    it("a self call passing a parameter's value re-binds the swap correctly", async () => {
        // f swaps its argument order each level; the rewrite must respect the
        // fresh-temp evaluation and produce the swapped-accumulator result.
        const { value } = await runMain(`
      fn f(n: i32, acc: i32) -> i32 {
        if n == 0 { return acc; }
        return f(n - 1, n);
      }
      fn main() -> i32 { f(3, 0) }
    `);
        assert.equal(value, 1);
    });
    it("a body just over the 25,000-instruction bound runs correctly as plain recursion", async () => {
        const churn = Array.from({ length: 6400 }, () => "    x = x + 1i64;").join("\n");
        // Each level adds its 6,400 increments into the accumulator; two levels run.
        const { value } = await runMain(`
      fn f(n: i64, acc: i64) -> i64 {
        if n == 0i64 { return acc; }
        let mut x = 0i64;
${churn}
        return f(n - 1i64, acc + x);
      }
      fn main() -> i64 { f(2i64, 0i64) }
    `);
        assert.equal(value, 12800n);
    });
    it("a body just under the bound transforms and runs deep in constant stack", async () => {
        const churn = Array.from({ length: 6200 }, () => "    x = x + 1i64;").join("\n");
        // Plain recursion at depth 50,000 would blow the host stack; the
        // transformed loop must chew through it with correct accounting.
        const { value } = await runMain(`
      fn f(n: i64, acc: i64) -> i64 {
        if n == 0i64 { return acc; }
        let mut x = 0i64;
${churn}
        return f(n - 1i64, acc + x);
      }
      fn main() -> i64 { f(50000i64, 0i64) }
    `);
        assert.equal(value, 50000n * 6200n);
    });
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
        for (let n = 1; n <= 1000; n++)
            want += n % 2 === 0 ? n : 2 * n;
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
        const instance = await instantiateRho(result.wasm.slice());
        const main = instance.exports["main"];
        assert.throws(() => main(), (err) => {
            const message = String(err);
            assert.ok(/stack|call stack|RuntimeError|RangeError/i.test(message), `expected a stack overflow, got: ${message}`);
            return true;
        });
    });
    it("the emitted (post-RC) IR for the 1M program has a loop and no recursive call", async () => {
        const result = compile(COUNT_1M);
        assert.equal(result.ok, true);
        assert.ok(result.ir, "compile exposes the final IR");
        const count = result.ir.funcs.find((f) => f.name === "count");
        assert.ok(count, "count is in the module");
        assert.equal(count.body[0]?.k, "while", "emitted body is a loop");
        assert.equal(selfCalls(count.body, "count"), 0, "no recursive call is emitted");
        const off = compile(COUNT_1M, { tailCallOpt: false });
        assert.equal(off.ok, true);
        const offCount = off.ir.funcs.find((f) => f.name === "count");
        assert.ok(offCount, "count is in the module");
        assert.notEqual(offCount.body[0]?.k, "while", "with the pass off, the body is not a loop");
        assert.equal(selfCalls(offCount.body, "count"), 1, "with the pass off, the recursive call remains");
    });
});
//# sourceMappingURL=tailrec.test.js.map