import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { performance } from "node:perf_hooks";
import {
  compile,
  instantiateRho,
  eliminateTailRecursion,
  lowerModule,
  check,
  TRAP_KIND_STACK,
  TRAP_RECORD_ADDR,
} from "../src/index.js";
import type { IrFunc, IrInstr, IrModule } from "../src/index.js";
import {
  churnReading,
  compileInflatedOverAnchor,
  compileInflationSkipMessage,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";

/** Compile (TCO on unless overridden), run main(), and leak-check. */
async function runMain(
  source: string,
  opts?: { tailCallOpt?: boolean; build?: Record<string, unknown> },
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

  it("eliminates mutual recursion: both members become wrappers around one trampoline loop", () => {
    const { ir, transformed } = tcoIr(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(9) * 10 + even(10) }
    `);
    assert.deepEqual(transformed, ["even", "odd"], "the mutually tail-recursive pair transforms");
    assert.equal(selfCalls(findFunc(ir, "even"), "even"), 0);
    assert.equal(selfCalls(findFunc(ir, "odd"), "odd"), 0);
    const trampoline = ir.funcs.find((f) => f.name.startsWith("$tco$"));
    assert.ok(trampoline, "the module gains one hidden trampoline function");
    assert.equal(trampoline.body[0]?.k, "while", "the trampoline body is one wrapper loop");
    assert.equal(selfCalls(trampoline.body, "even"), 0, "no direct call to a member remains");
    assert.equal(selfCalls(trampoline.body, "odd"), 0, "no direct call to a member remains");
  });

  it("does not touch a mutual pair with a non-tail edge (the component's honest wall)", () => {
    // `1 + odd(...)` computes on after the call, so the even->odd edge is not
    // a tail call: the whole component disqualifies and keeps plain (correct,
    // depth-bound) recursion. Self-recursion inside a member would still
    // eliminate through the singleton path.
    const { ir, transformed } = tcoIr(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { 1 + odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(9) }
    `);
    assert.deepEqual(transformed, [], "a non-tail intra-component edge disqualifies the component");
    assert.equal(selfCalls(findFunc(ir, "even"), "odd") + selfCalls(findFunc(ir, "odd"), "even"), 2,
      "both plain cross-calls remain");
    assert.ok(!ir.funcs.some((f) => f.name.startsWith("$tco$")), "no trampoline is appended");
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
          Chain.End(_) => { return acc; }
          Chain.More(_, rest) => { return len(rest, acc + 1); }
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
    const fn = ir.funcs.find((f) => f.name === "f")!;
    const selfCall = fn.body.find((instr) => instr.k === "call" && instr.func === "f") as
      | Extract<IrInstr, { k: "call" }>
      | undefined;
    assert.ok(selfCall, "a self call exists pre-transform");
    assert.equal(selfCall.args.length, 2, "arity matches so the slot check is what fires");
    selfCall.args[1] = fn.params[0]!.index;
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
  function loweredWalkWithFlag(): { ir: IrModule; flagSlot: number } {
    const checked = check(MATCH_WALK);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    // The pins here are release-shape pins: the returned ir is the RELEASE
    // lowering (default options). The flag temp is only FOUND through a
    // second, debug lowering — a debug build mints the `$t<count>.<label>`
    // labels (a release build leaves them absent, per the release lever),
    // and it stamps instruction spans the release body does not carry, so
    // the debug body is never the pin's subject. What lets the slot index
    // carry over is minting order: both lowerings declare the same locals
    // in the same order, and that is pinned right here, so a future
    // lowering that breaks the carry-over fails loudly instead of injecting
    // a violation into the wrong slot.
    const ir = lowerModule(checked, {});
    const debugIr = lowerModule(checked, { debug: true });
    const fn = ir.funcs.find((f) => f.name === "walk");
    assert.ok(fn, "walk lowered");
    const debugFn = debugIr.funcs.find((f) => f.name === "walk");
    assert.ok(debugFn, "walk lowered (debug)");
    const declared = (f: IrFunc): number[] =>
      f.body.filter((i) => i.k === "declareLocal").map((i) => i.local);
    assert.deepEqual(declared(fn), declared(debugFn), "debug and release mint the same locals in the same order");
    for (const instr of debugFn.body) {
      if (instr.k === "declareLocal" && debugFn.locals[instr.local]?.name?.endsWith(".armOk")) {
        return { ir, flagSlot: instr.local };
      }
    }
    assert.fail("no armOk flag temp found in the lowered match");
  }

  function flagStore(flagSlot: number): IrInstr {
    return { k: "storeLocal", dst: flagSlot, src: flagSlot, wasm: "i32" };
  }

  it("the pristine match still transforms (control for the injected-violation rejects)", () => {
    const { ir } = loweredWalkWithFlag();
    assert.deepEqual(eliminateTailRecursion(ir).transformed, ["walk"]);
  });

  it("rejects the skip when an if's else writes the flag deeper than one flat store", () => {
    const { ir, flagSlot } = loweredWalkWithFlag();
    const fn = ir.funcs.find((f) => f.name === "walk")!;
    // Before the trailing return: after it the pass would bail at the
    // trailing-carrier check before any suffix scan runs.
    fn.body.splice(fn.body.length - 1, 0, {
      k: "if",
      cond: flagSlot,
      then: [],
      else: [flagStore(flagSlot), flagStore(flagSlot)],
    });
    assert.deepEqual(
      eliminateTailRecursion(ir).transformed,
      [],
      "an unsanctioned flag write must reject the transparent skip",
    );
  });

  it("rejects the skip when a while's condition writes the flag", () => {
    const { ir, flagSlot } = loweredWalkWithFlag();
    const fn = ir.funcs.find((f) => f.name === "walk")!;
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
    const fn = ir.funcs.find((f) => f.name === "walk")!;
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
    const fn = ir.funcs.find((f) => f.name === "walk")!;
    const last = fn.body[fn.body.length - 1]!;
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
          E.Leaf(_) => { acc }
          E.Node(v, rest) => { depth(rest, acc + v) }
        }
      }
      fn main() -> i32 {
        let e = E.Node(1, E.Node(2, E.Node(3, E.Leaf(4))));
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
      fn main() -> i32 { h(600, 0) }
    `);
    assert.equal(value, 600);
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
            Chain.End(v) => { return acc + v; }
            Chain.More(v, rest) => { return rest.total(acc + v); }
          }
        }
      }
      fn build(n: i32, acc: Chain) -> Chain {
        if n == 0 { return acc; }
        return build(n - 1, Chain.More(n, acc));
      }
      fn main() -> i32 {
        let c = build(1000, Chain.End(0));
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
    // The converted body carries the carried rows' home stores before the
    // loop (the persistent environment spells its prelude first), so the
    // loop is asserted by count rather than at position 0.
    assert.equal(count.body.filter((s) => s.k === "while").length, 1, "emitted body is a loop");
    assert.equal(selfCalls(count.body, "count"), 0, "no recursive call is emitted");

    const off = compile(COUNT_1M, { tailCallOpt: false });
    assert.equal(off.ok, true);
    const offCount = off.ir!.funcs.find((f) => f.name === "count");
    assert.ok(offCount, "count is in the module");
    assert.ok(!offCount.body.some((s) => s.k === "while"), "with the pass off, the body is not a loop");
    assert.equal(selfCalls(offCount.body, "count"), 1, "with the pass off, the recursive call remains");
  });
});

const PING_PONG_1M = `
  fn ping(n: i64, acc: i64) -> i64 {
    if n == 0i64 { acc } else { pong(n - 1i64, acc + 1i64) }
  }
  fn pong(n: i64, acc: i64) -> i64 {
    if n == 0i64 { acc } else { ping(n - 1i64, acc + 1i64) }
  }
  fn main() -> i64 { ping(1000000i64, 0i64) }
`;

describe("tailrec: mutual recursion (behavior)", () => {
  it("runs ping/pong 1,000,000 cross-calls deep in constant stack, leak-free", async () => {
    // At the default 5000 depth limit this trapped before the pass learned
    // about components; the trampoline loop must chew through it.
    const { value } = await runMain(PING_PONG_1M);
    assert.equal(value, 1000000n);
  });

  it("answers correctly at shallow depths through both entry points", async () => {
    // even(9)=0, even(10)=1, odd(7)=1, odd(8)=0 — every entry point must
    // dispatch into its own member's body.
    const { value } = await runMain(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(9) * 10 + even(10) * 100 + odd(7) * 1000 + odd(8) }
    `);
    assert.equal(value, 0 * 10 + 1 * 100 + 1 * 1000 + 0);
  });

  it("runs a 3-fn cycle with different parameter shapes deep and correctly", async () => {
    // a(i32, i64) -> b(i32, i64) -> c(i64, i64) -> a: one common return shape
    // (the qualification law forces it), different parameter slots per
    // member — the trampoline's union carries them all and each re-bind must
    // land in the callee's own slots. The cycle adds 1, 2, 3 per lap, so
    // 300000 steps of (1+2+3)/3 average 6 per lap.
    const { value } = await runMain(`
      fn a(n: i32, acc: i64) -> i64 {
        if n == 0 { acc } else { b(n - 1, acc + 1i64) }
      }
      fn b(n: i32, acc: i64) -> i64 {
        if n == 0 { acc } else { c(n as i64 - 1i64, acc + 2i64) }
      }
      fn c(n: i64, acc: i64) -> i64 {
        if n == 0i64 { acc } else { a(n as i32 - 1, acc + 3i64) }
      }
      fn main() -> i64 { a(300000, 0i64) }
    `);
    assert.equal(value, 300000n / 3n * 6n);
  });

  it("supports unit-returning mutual recursion", async () => {
    const { value } = await runMain(`
      fn ping(n: i32) {
        if n > 0 { pong(n - 1); }
      }
      fn pong(n: i32) {
        if n > 0 { ping(n - 1); }
      }
      fn main() -> i32 {
        ping(500000);
        return 5;
      }
    `);
    assert.equal(value, 5);
  });

  it("carries a heap value around the cycle leak-free", async () => {
    // The trampoline's union carries a heap slot (the Chain enum), and the
    // members' re-binds seed the other members' unused slots. The edge-store
    // materialization law (a hand-off whose source row a sibling hand-off
    // writes loads the row into a fresh temp before the sequence runs) keeps
    // every hand-off reading the value its SSA row named, so the module
    // balances and the run answers the source program's sum — the earlier
    // E9000 seed-law refusal named a spelling the materialization cured.
    const { value } = await runMain(`
      enum Chain {
        End(i32),
        More(i32, Chain)
      }
      fn walkA(c: Chain, acc: i32) -> i32 {
        match c {
          Chain.End(v) => { acc + v }
          Chain.More(v, rest) => { walkB(rest, acc + v) }
        }
      }
      fn walkB(c: Chain, acc: i32) -> i32 {
        match c {
          Chain.End(v) => { acc + v }
          Chain.More(v, rest) => { walkA(rest, acc + v) }
        }
      }
      fn build(n: i32, acc: Chain) -> Chain {
        if n == 0 { return acc; }
        return build(n - 1, Chain.More(1, acc));
      }
      fn main() -> i32 {
        let c = build(100000, Chain.End(7));
        walkA(c, 0)
      }
    `);
    assert.equal(value, 100000 + 7);
  });

  it("handles mutual tail recursion mixed with self tail recursion in one module", async () => {
    // count is singleton self-recursion; even/odd form a separate component.
    // Both transforms must fire and both runs must stay deep-safe.
    const { value } = await runMain(`
      fn count(n: i64, acc: i64) -> i64 {
        if n == 0i64 { acc } else { count(n - 1i64, acc + 1i64) }
      }
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i64 {
        count(500000i64, 0i64) + even(300000) as i64
      }
    `);
    assert.equal(value, 500000n + 1n);
  });

  it("mutual tail calls through match arms and explicit returns run deep", async () => {
    const { value } = await runMain(`
      fn ping(n: i32, acc: i32) -> i32 {
        if n <= 0 { return acc; }
        match n % 2i32 {
          0 => { pong(n - 1, acc + 1) },
          _ => { return pong(n - 1, acc + 2); }
        }
      }
      fn pong(n: i32, acc: i32) -> i32 {
        if n <= 0 { return acc; }
        match n % 2i32 {
          0 => { ping(n - 1, acc + 1) },
          _ => { return ping(n - 1, acc + 3); }
        }
      }
      fn main() -> i32 { ping(1000000, 0) }
    `);
    let want = 0;
    let n = 1000000;
    let inPing = true;
    while (n > 0) {
      if (n % 2 === 0) want += 1;
      else want += inPing ? 2 : 3;
      n -= 1;
      inPing = !inPing;
    }
    assert.equal(value, want);
  });

  it("a member used as a function value still answers through its wrapper", async () => {
    const { value } = await runMain(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 {
        let g = even;
        g(400000)
      }
    `);
    assert.equal(value, 1);
  });

  it("mutual components coexist: two independent pairs in one module", async () => {
    const { value } = await runMain(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn up(n: i32, acc: i32) -> i32 {
        if n == 0 { acc } else { down(n - 1, acc + 1) }
      }
      fn down(n: i32, acc: i32) -> i32 {
        if n == 0 { acc } else { up(n - 1, acc + 10) }
      }
      fn main() -> i32 { even(200000) + up(100000, 0) }
    `);
    // even(200000)=1; the up/down cycle adds 1 on an up step and 10 on a
    // down step, 100000 steps of (1+10)/2 average 5.5 each.
    assert.equal(value, 1 + 100000 / 2 * 11);
  });
});

describe("tailrec: guarded inline-enum cycles (the GVN may not common the null seeds)", () => {
  // A guarded inline enum (an inline enum whose layout carries heap
  // handles) is a GROUP row the RC machine manages (rc.ts's isManagedSlot)
  // while its `heap` flag stays false — it is never a heap pointer. The
  // trampoline entry wrappers seed the other members' slots with null
  // `const` temps (`$tco.seed`), and several seeds share the `const|i32|0`
  // key the GVN commons on: folding them into the guarded row's const made
  // the wrapper's trampoline call name that row at two argument positions,
  // and the balance verifier refused the module with E9000 ("slot
  // '$tco.seed#...' is consumed after being consumed"). The cure is the
  // GVN's own law (oir/fold.ts pureKey): a const writing a managed row is
  // refused on both faces, exactly the refusal the heap flag already
  // spelled for the plain heap rows. These pins hold the runs (the default
  // speed level, the GVN on) and the shape family.
  it("carries a guarded inline enum around the cycle leak-free at the speed level", async () => {
    const { value } = await runMain(`
      enum Opt {
        None,
        Some(string)
      }
      fn a(o: Opt, n: i32) -> i32 {
        match o {
          Opt.None => 0,
          Opt.Some(s) => b(n, s)
        }
      }
      fn b(n: i32, s: string) -> i32 {
        if n <= 0 {
          s.len()
        } else {
          a(Opt.Some(s), n - 1)
        }
      }
      fn main() -> i32 {
        a(Opt.Some("hi"), 5)
      }
    `);
    // The string payload crosses the cycle five times; the base face
    // answers its length.
    assert.equal(value, 2);
  });

  it("keeps one seed const per managed slot: both members transform and the trampoline forms", () => {
    const { ir, transformed } = tcoIr(`
      enum Opt {
        None,
        Some(string)
      }
      fn a(o: Opt, n: i32) -> i32 {
        match o {
          Opt.None => 0,
          Opt.Some(s) => b(n, s)
        }
      }
      fn b(n: i32, s: string) -> i32 {
        if n <= 0 {
          s.len()
        } else {
          a(Opt.Some(s), n - 1)
        }
      }
      fn main() -> i32 {
        a(Opt.Some("hi"), 5)
      }
    `);
    assert.deepEqual(
      ir.funcs.filter((f) => f.name.startsWith("$tco$")).map((f) => f.name),
      ["$tco$0$1"],
      "one trampoline for the two-member component",
    );
    assert.ok(transformed.includes("a") && transformed.includes("b"));
  });

  it("two guarded enums of different types in one component stay apart, leak-free", async () => {
    // The refusal is per row, not per key: two distinct guarded enum
    // params seed two distinct managed rows whose consts share the same
    // `const|i32|0` key, and each keeps its own def.
    const { value } = await runMain(`
      enum OptA {
        Na,
        Sa(string)
      }
      enum OptB {
        Nb,
        Sb(string)
      }
      fn a(x: OptA, k: i32) -> i32 {
        match x {
          OptA.Na => b(k, OptB.Sb("q")),
          OptA.Sa(s) => { if k <= 0 { s.len() } else { b(k - 1, OptB.Nb) } }
        }
      }
      fn b(k: i32, y: OptB) -> i32 {
        match y {
          OptB.Nb => a(OptA.Na, k),
          OptB.Sb(s) => k + s.len()
        }
      }
      fn main() -> i32 {
        a(OptA.Sa("hi"), 5)
      }
    `);
    // a: Sa arm with k=5 > 0 -> b(4, Nb) -> a(Na, 4) -> b(4, Sb("q")) -> 4 + 1.
    assert.equal(value, 5);
  });

  it("a guarded enum whose first variant carries the payload runs deep, leak-free", async () => {
    // The wrapper seeds read tag 0 — here that names the heap-payload
    // variant, so the seeds' payload word must stay a null the guarded
    // drop releases as a no-op while the cycle runs 300,001 cross-calls.
    const { value } = await runMain(`
      enum Opt2 {
        S(string),
        N
      }
      fn a(o: Opt2, k: i32) -> i32 {
        match o {
          Opt2.S(s) => { if k <= 0 { s.len() } else { b(k - 1, s) } }
          Opt2.N => 0 - 1
        }
      }
      fn b(k: i32, s: string) -> i32 {
        a(Opt2.S(s), k)
      }
      fn main() -> i32 {
        a(Opt2.S("xyz"), 300000)
      }
    `);
    assert.equal(value, 3);
  });

  it("value-struct parameters around the cycle stay balanced (untracked group seeds)", async () => {
    // A value struct's group row is untracked (its words are plain
    // scalars), so its seeds still commons freely — the pin holds the
    // other face: the untracked commoning stays balanced.
    const { value } = await runMain(`
      struct P {
        x: i32,
        y: i32
      }
      fn a(p: P, k: i32) -> i32 {
        if k <= 0 { p.x + p.y } else { b(p, k - 1) }
      }
      fn b(p: P, k: i32) -> i32 {
        if k <= 0 { p.x * p.y } else { a(P { x: p.x + 1, y: p.y }, k - 1) }
      }
      fn main() -> i32 {
        a(P { x: 2, y: 3 }, 4)
      }
    `);
    // The x field increments on every a-iteration (2 -> 4 across the four
    // cross-calls); the base face reads the final x + y = 4 + 3.
    assert.equal(value, 7);
  });

  it("mixed guarded-enum and heap-string seeds in one wrapper stay balanced, leak-free", async () => {
    const { value } = await runMain(`
      enum Opt {
        N,
        S(string)
      }
      fn a(o: Opt, s: string, k: i32) -> i32 {
        match o {
          Opt.N => { if k <= 0 { s.len() } else { b("z", s, k - 1) } },
          Opt.S(t) => b(t, s, k - 1)
        }
      }
      fn b(t: string, s: string, k: i32) -> i32 {
        if k <= 0 { t.len() + s.len() } else { a(Opt.S(t), s, k - 1) }
      }
      fn main() -> i32 {
        a(Opt.N, "hi", 3)
      }
    `);
    // a(N,"hi",3) -> b("z","hi",2) -> a(S("z"),"hi",1) -> b("z","hi",0) -> 1 + 2.
    assert.equal(value, 3);
  });

  it("self tail recursion over a guarded enum (the singleton path) runs deep, leak-free", async () => {
    const { value } = await runMain(`
      enum Opt {
        N,
        S(string)
      }
      fn depth(o: Opt, k: i32) -> i32 {
        match o {
          Opt.N => 0 - 1,
          Opt.S(s) => { if k <= 0 { s.len() } else { depth(Opt.S(s), k - 1) } }
        }
      }
      fn main() -> i32 {
        depth(Opt.S("abc"), 100000)
      }
    `);
    assert.equal(value, 3);
  });
});

describe("tailrec: mutual recursion (fallback walls)", () => {
  it("keeps a component with a call inside a member's while body depth-bound and correct", async () => {
    // A call inside a loop body is not a tail position: the component
    // disqualifies, the cross-calls stay real calls, and the run answers
    // correctly at depths the limit admits.
    const { transformed } = tcoIr(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else {
          let mut i = 0;
          while i < 1 { i += 1; return odd(n - 1); }
          0
        }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(7) }
    `);
    assert.deepEqual(transformed, [], "the in-loop cross-call disqualifies the component");
    const { value } = await runMain(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else {
          let mut i = 0;
          while i < 1 { i += 1; return odd(n - 1); }
          0
        }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(7) }
    `);
    assert.equal(value, 0, "even(7) is 0 — the plain cross-call chain still answers");
  });

  it("keeps a component with a parameter captured by a closure depth-bound and correct", async () => {
    const { transformed } = tcoIr(`
      fn even(n: i32) -> i32 {
        let read = fn() -> i32 { return n; };
        if n == 0 { 1 + read() } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(5) }
    `);
    assert.deepEqual(transformed, [], "a captured parameter disqualifies the component");
    const { value } = await runMain(`
      fn even(n: i32) -> i32 {
        let read = fn() -> i32 { return n; };
        if n == 0 { 1 + read() } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(5) }
    `);
    assert.equal(value, 0, "even(5) is 0 — the plain cross-call chain still answers");
  });

  it("a run past the limit through a disqualified component traps (never misexecutes)", async () => {
    const result = compile(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { 1 + odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(100000) }
    `, { build: { stackBudget: 16384 } });
    assert.equal(result.ok, true);
    assert.ok(result.rcVerify?.ok, "the fallback keeps RC balance");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable|RuntimeError/);
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_STACK, "the trap is the stack-budget check");
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 16384, "the configured budget");
    assert.ok(view.getUint32(TRAP_RECORD_ADDR + 8, true) > 0 && view.getUint32(TRAP_RECORD_ADDR + 8, true) <= 16384, "the charged bytes fit the budget");
  });
});

describe("tailrec: mutual recursion (IR shape + limits)", () => {
  it("the emitted IR shows wrappers calling one trampoline whose body is a loop", async () => {
    const result = compile(PING_PONG_1M);
    assert.equal(result.ok, true);
    assert.ok(result.rcVerify?.ok, "the trampoline's slots balance");
    const ir = result.ir!;
    const trampolines = ir.funcs.filter((f) => f.name.startsWith("$tco$"));
    assert.equal(trampolines.length, 1, "exactly one trampoline for the pair");
    const t = trampolines[0]!;
    // The trampoline's body spells the carried rows' home stores before the
    // loop (the persistent environment's prelude), so the loop is asserted
    // by count rather than at position 0.
    assert.equal(t.body.filter((s) => s.k === "while").length, 1, "the trampoline body is one wrapper loop");
    assert.equal(t.params.length, 5, "ping's two slots, pong's two slots, the selector");
    assert.ok(t.params.every((p) => p.isParam), "the union slots and selector are parameters");
    assert.equal(selfCalls(t.body, "ping"), 0, "no member call survives inside the loop");
    assert.equal(selfCalls(t.body, "pong"), 0, "no member call survives inside the loop");
    const ping = ir.funcs.find((f) => f.name === "ping")!;
    const pong = ir.funcs.find((f) => f.name === "pong")!;
    const callsOf = (body: IrInstr[]): string[] => {
      const out: string[] = [];
      const walk = (instrs: IrInstr[]): void => {
        for (const instr of instrs) {
          if (instr.k === "call") out.push(instr.func);
          else if (instr.k === "if") { walk(instr.then); walk(instr.else); }
          else if (instr.k === "while") { walk(instr.condInstrs); walk(instr.body); }
        }
      };
      walk(body);
      return out;
    };
    assert.deepEqual(callsOf(ping.body), [t.name], "ping is a thin entry wrapper");
    assert.deepEqual(callsOf(pong.body), [t.name], "pong is a thin entry wrapper");
    assert.equal(ping.params.length, 2, "the wrapper keeps its own signature");
  });

  it("tailCallOpt: false keeps the plain cross-calls and appends no trampoline", async () => {
    const result = compile(PING_PONG_1M, { tailCallOpt: false });
    assert.equal(result.ok, true);
    const ir = result.ir!;
    assert.equal(ir.funcs.some((f) => f.name.startsWith("$tco$")), false, "no trampoline");
    const ping = ir.funcs.find((f) => f.name === "ping")!;
    assert.equal(selfCalls(ping.body, "pong"), 1, "the cross-call stays a call");
  });

  it("a qualified component runs deep under a small stack budget (the loop adds ~2 frames)", async () => {
    // Entry: main -> ping's wrapper -> the trampoline. No per-iteration
    // frames, so a 16 KiB budget admits any depth of ping/pong iteration.
    const { value } = await runMain(`
      fn ping(n: i64, acc: i64) -> i64 {
        if n == 0i64 { acc } else { pong(n - 1i64, acc + 1i64) }
      }
      fn pong(n: i64, acc: i64) -> i64 {
        if n == 0i64 { acc } else { ping(n - 1i64, acc + 1i64) }
      }
      fn main() -> i64 { ping(100000i64, 0i64) }
    `, { build: { stackBudget: 16384 } });
    assert.equal(value, 100000n);
  });

  it("the trampoline appends after the module's own functions (stable identities)", () => {
    const { ir } = tcoIr(`
      fn even(n: i32) -> i32 {
        if n == 0 { 1 } else { odd(n - 1) }
      }
      fn odd(n: i32) -> i32 {
        if n == 0 { 0 } else { even(n - 1) }
      }
      fn main() -> i32 { even(3) }
    `);
    assert.deepEqual(
      ir.funcs.map((f) => f.name),
      ["even", "odd", "main", "$tco$0$1"],
      "the trampoline's name carries the members' module indices",
    );
  });

  it("non-tail cross-calls between non-recursive functions stay untouched", () => {
    // No component at all: the pass must not invent one.
    const { transformed } = tcoIr(`
      fn f(x: i32) -> i32 { g(x + 1) }
      fn g(x: i32) -> i32 { x * 2 }
      fn main() -> i32 { f(2) }
    `);
    assert.deepEqual(transformed, []);
  });

  it("a tiny trampoline inlined by the inliner keeps its back-edges on its own loop", async () => {
    // This trampoline is small enough for the inliner's 30-instruction
    // budget: the whole loop can ride into the caller. Its `continue`s must
    // keep binding to the loop the rewrite built (the inliner preserves
    // while nesting), even when the call site sits inside the caller's own
    // while loop.
    const { value } = await runMain(`
      fn p(n: i32) -> i32 {
        if n == 0 { 0 } else { q(n - 1) }
      }
      fn q(n: i32) -> i32 {
        if n == 0 { 1 } else { p(n - 1) }
      }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 10 {
          acc = acc + p(51);
          i += 1;
        }
        acc
      }
    `);
    assert.equal(value, 10 * 1, "p(51) is 1 — odd depth lands on q's base case");
  });
});

/**
 * An N-member mutual chain: f_i tail-calls f_(i+1) (wrapping to f0), the
 * shape of a generated dispatch loop / state machine.
 */
function chainScc(n: number): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    parts.push(`fn f${i}(x: i32) -> i32 { if x > 0 { return f${(i + 1) % n}(x - 1); } return x + ${i}; }`);
  }
  parts.push("fn main() -> i32 { return f0(100000); }");
  return parts.join("\n");
}

describe("tailrec: component fuse bound (MAX_SCC_FUSE_MEMBERS)", () => {
  it("fuses a component at the bound: 64 members become wrappers over one trampoline", () => {
    const { ir, transformed } = tcoIr(chainScc(64));
    assert.equal(transformed.length, 64, "every member of an at-the-bound component transforms");
    const trampolines = ir.funcs.filter((f) => f.name.startsWith("$tco$"));
    assert.equal(trampolines.length, 1, "exactly one trampoline");
  });

  it("declines above the bound deterministically: plain cross-calls, no trampoline", () => {
    // The decline is a constant comparison in the pass, so identical input
    // always takes the same path. The members keep plain recursion (the
    // same depth-bound honest wall as every other disqualification) — each
    // has no self-call, so the per-function path below leaves them alone.
    const { ir, transformed } = tcoIr(chainScc(65));
    assert.deepEqual(transformed, [], "an over-the-bound component declines");
    assert.equal(ir.funcs.some((f) => f.name.startsWith("$tco$")), false, "no trampoline");
    const f0 = ir.funcs.find((f) => f.name === "f0")!;
    assert.equal(selfCalls(f0.body, "f1"), 1, "the cross-call stays a call");
  });

  it("a component at the bound still runs deep in constant stack, leak-free", async () => {
    // 100000 hops wrap 1562.5 times around the 64-member cycle; the hop
    // count mod 64 is 32, so the base case answers from f32.
    const { value } = await runMain(chainScc(64), { build: { stackBudget: 16384 } });
    assert.equal(value, 32);
  });

  it("a run past the stack limit through an over-the-bound component traps (never misexecutes)", async () => {
    const result = compile(chainScc(65), { build: { stackBudget: 16384 } });
    assert.equal(result.ok, true);
    assert.ok(result.rcVerify?.ok, "the fallback keeps RC balance");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable|RuntimeError/);
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_STACK, "the trap is the stack-budget check");
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 16384, "the configured budget");
    assert.ok(view.getUint32(TRAP_RECORD_ADDR + 8, true) > 0 && view.getUint32(TRAP_RECORD_ADDR + 8, true) <= 16384, "the charged bytes fit the budget");
  });
});

/**
 * The compile-scaling cadence for the mutual-chain shape, in the wall-pin
 * idiom of scaling.test.ts: an N-member SCC once fused into one trampoline
 * produced N x N instructions of entry-wrapper seeds (measured 168k / 656k
 * / 2.59M IR instructions at N=400/800/1600 — four times per doubling),
 * which every later pass and the emitter then walked. With the fuse bound
 * the component declines and the shape compiles in linear-ish module work.
 * Measured at the default opt level on the reference machine, quiet
 * (2026-12-29): 6.3x compile time for 4x the size after the cure; the
 * unfused shape read 13.7x and 5.5s for the large compile. The bound sits
 * at 10x — the same ratio limit the other compile-scaling pins carry —
 * plus a 2s flat ceiling, both of which the unfused shape breaches and
 * the cured shape passes with headroom.
 *
 * The wall-pin law applies in full: the calibration gate, the saturation
 * re-read, the churn probe and the compile anchor open the leg; the rounds
 * alternate sizes so a load spike hits both; the min of each set decides;
 * the clock re-validates immediately before the assertions and a breach
 * takes one more alternating round on a re-validated quiet clock before it
 * throws.
 */
const CHAIN_PROBE_SOURCE = chainScc(400);

/**
 * The gate probe's quiet anchor: chainScc(400) compiles in ~38ms at the
 * default opt level on the reference machine class (2026-12-29,
 * best-of-three warm), carrying ~1.5x headroom. When the machine class or
 * the compiler moves this number, re-measure and update this one line,
 * exactly like scaling.test.ts's PROBE_QUIET_ANCHOR_MS.
 */
const CHAIN_PROBE_QUIET_ANCHOR_MS = 60;

/** The compile anchor's guard factor: the same house factor scaling.test.ts rides. */
const CHAIN_PROBE_INFLATION_FACTOR = 3;

const CHAIN_BASE = 400;
const CHAIN_SCALE_FACTOR = 4;
const CHAIN_RATIO_LIMIT = 10;
const CHAIN_RATIO_SLACK_MS = 50;
const CHAIN_CEILING_MS = 2_000;
const CHAIN_ROUNDS = 3;

type ChainGate = { skipped: true } | { skipped: false; probeMinMs: number };

function chainProbe(): void {
  const r = compile(CHAIN_PROBE_SOURCE);
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
}

/** The wall gate, in scaling.test.ts's order, over the chain probe workload. */
function chainWallGate(t: TestContext): ChainGate {
  if (skipOnLoadedMachine(t)) return { skipped: true };
  if (skipOnSaturatedMachine(t)) return { skipped: true };
  chainProbe();
  const reading = churnReading(chainProbe);
  if (skipWallPin(t, reading)) return { skipped: true };
  if (compileInflatedOverAnchor(CHAIN_PROBE_QUIET_ANCHOR_MS, CHAIN_PROBE_INFLATION_FACTOR, reading.min)) {
    t.skip(compileInflationSkipMessage(CHAIN_PROBE_QUIET_ANCHOR_MS, CHAIN_PROBE_INFLATION_FACTOR, reading.min));
    return { skipped: true };
  }
  return { skipped: false, probeMinMs: reading.min };
}

function timedChainCompileMs(source: string): number {
  const start = performance.now();
  const result = compile(source);
  const ms = performance.now() - start;
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.wasm !== undefined);
  return ms;
}

describe("tailrec: compile scaling cadence", () => {
  it("a mutual-tail-call chain scales without a quadratic blowup", (t) => {
    const gate = chainWallGate(t);
    if (gate.skipped) return;
    const small = chainScc(CHAIN_BASE);
    const large = chainScc(CHAIN_BASE * CHAIN_SCALE_FACTOR);
    // Warm up JIT and module caches once per size before timing anything.
    timedChainCompileMs(small);
    timedChainCompileMs(large);
    const smallTimes: number[] = [];
    const largeTimes: number[] = [];
    for (let i = 0; i < CHAIN_ROUNDS; i++) {
      // Alternate so a load spike hits both sizes, not just one.
      smallTimes.push(timedChainCompileMs(small));
      largeTimes.push(timedChainCompileMs(large));
    }
    // The min of each set: load inflates readings, never deflates them.
    const mins = () => ({ smallMs: Math.min(...smallTimes), largeMs: Math.min(...largeTimes) });
    let { smallMs, largeMs } = mins();
    if (revalidateWallPin(t, chainProbe, gate.probeMinMs, smallTimes, largeTimes)) return;
    const overLimit = () => largeMs >= CHAIN_CEILING_MS || largeMs > CHAIN_RATIO_LIMIT * smallMs + CHAIN_RATIO_SLACK_MS;
    if (overLimit()) {
      // One more alternating round on a re-validated quiet clock, then the
      // bounds throw on the min across rounds.
      smallTimes.push(timedChainCompileMs(small));
      largeTimes.push(timedChainCompileMs(large));
      if (skipOnReloadedMachine(t)) return;
      ({ smallMs, largeMs } = mins());
    }
    assert.ok(largeMs < CHAIN_CEILING_MS, `the ${CHAIN_BASE * CHAIN_SCALE_FACTOR}-member chain compiled in ${largeMs.toFixed(0)}ms, over the ${CHAIN_CEILING_MS}ms ceiling`);
    assert.ok(
      largeMs <= CHAIN_RATIO_LIMIT * smallMs + CHAIN_RATIO_SLACK_MS,
      `compiling ${CHAIN_BASE * CHAIN_SCALE_FACTOR} chain members took ${largeMs.toFixed(0)}ms vs ${smallMs.toFixed(0)}ms at ${CHAIN_BASE} — that is ${(largeMs / smallMs).toFixed(1)}x for ${CHAIN_SCALE_FACTOR}x the size; the SCC fuse went quadratic again`,
    );
  });
});
