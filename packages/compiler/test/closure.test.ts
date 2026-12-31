import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  format,
  formatResult,
  instantiateRho,
  parse,
  trapState,
  TRAP_KIND_INDEX_OOB,
} from "../src/index.js";
import type { ClosureDef, EnumDef, EnumType } from "../src/index.js";

async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(live(), 0, "every heap object must be released");
  return { value, live: live() };
}

/** Compile failure with one diagnostic containing `text`. */
function expectError(source: string, text: string, label = ""): void {
  const result = check(source);
  assert.equal(result.ok, false, `expected a compile error${label ? ` (${label})` : ""}`);
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(text)),
    `expected a diagnostic mentioning '${text}', got: ${result.diagnostics.map((d) => d.message).join(" | ")}`,
  );
}

/**
 * Compile failure reporting `message` exactly, with `code` (default: the
 * checker's general E0208 voice; the same pin shape as checker.test.ts's
 * expectCheckerError). Used by the use-after-move family, whose wording the
 * census pins.
 */
function expectExactError(source: string, message: string, code = "E0208"): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
}

describe("closures: basics", () => {
  it("calls a capture-free closure immediately and via a variable", async () => {
    const { value } = await runMain(`
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }

      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x * 2; };
        return apply(f, 21) + f(5);
      }
    `);
    assert.equal(value, 52);
  });

  it("infers the closure type from an annotated let", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let f: (i32) -> i32 = fn(x: i32) -> i32 { return x + 7; };
        f(35)
      }
    `);
    assert.equal(value, 42);
  });

  it("passes a top-level function as a value and calls it back", async () => {
    const { value } = await runMain(`
      fn twice(x: i32) -> i32 { return x * 2; }

      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }

      fn main() -> i32 {
        let f = twice;
        apply(f, 10) + apply(twice, 3)
      }
    `);
    assert.equal(value, 26);
  });

  it("reuses the same closure value for several calls", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x * x; };
        f(3) + f(4)
      }
    `);
    assert.equal(value, 25);
  });

  it("calls a function value stored in a let through several calls", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut g = fn() -> i32 { return 1; };
        let a = g();
        g = fn() -> i32 { return 2; };
        a + g()
      }
    `);
    assert.equal(value, 3);
  });
});

describe("closures: captures", () => {
  it("captures a value type at creation: each iteration sees its own copy", async () => {
    // The loop variable is re-bound every iteration; a closure created in an
    // iteration keeps the value from its creation, proving capture by value.
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut fns: Array[(i32) -> i32] = Array.new();
        for i in 0..3 {
          fns.push( fn(x: i32) -> i32 { return x + i * 10; });
        }
        let mut sum = 0;
        for i in 0..3 {
          sum += fns.get( i)(1);
        }
        return sum;
      }
    `);
    assert.equal(value, 33); // 1 + 11 + 21
  });

  it("captures a string by reference and the original stays usable (leak-free)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let greeting = "hello";
        let f = fn() -> i32 { return greeting.len(); };
        let n = f();
        println(greeting);
        n + greeting.len()
      }
    `);
    assert.equal(value, 10);
  });

  it("moves a struct capture: the value flows into the closure and back out", async () => {
    const { value } = await runMain(`
      struct Box { v: i32 }
      fn make(b: Box) -> () -> i32 {
        return fn() -> i32 { return b.v + 1; };
      }
      fn main() -> i32 {
        make(Box { v: 41 })()
      }
    `);
    assert.equal(value, 42);
  });

  it("chains captures through nested closures (heap and values)", async () => {
    const { value } = await runMain(`
      fn make(base: i32) -> (i32) -> () -> i32 {
        let tag = "tag";
        return fn(x: i32) -> () -> i32 {
          return fn() -> i32 { return base + x + tag.len(); };
        };
      }
      fn main() -> i32 {
        let f = make(10);
        let g = f(20);
        g()
      }
    `);
    assert.equal(value, 33); // 10 + 20 + 3
  });

  it("captures a weak handle in the env: upgrade sees the value, then None once the strong dies", async () => {
    // The env field for `w` is a `Weak[S]`: the closure's first call upgrades
    // while main's `s` still holds the only strong reference; after the
    // reassignment drops that object, the same closure must observe None. The
    // env drop at function exit runs the weak dropField path (leak-free).
    const { value } = await runMain(`
      struct S {
        x: i32
      }

      fn main() -> i32 {
        let mut s = S { x: 41 };
        let w = Weak.new(s);
        let f = fn() -> i32 {
          match w.upgrade() {
            Some(v) => { return v.x; }
            None => { return -1; }
          }
        };
        let alive = f();
        s = S { x: 7 };
        let dead = f();
        return alive * 100 + (dead + 1);
      }
    `);
    assert.equal(value, 4100);
  });

  it("captures the for-loop variable by value", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut total = 0;
        for i in 0..4 {
          let f = fn() -> i32 { return i; };
          total += f();
        }
        return total;
      }
    `);
    assert.equal(value, 6); // 0+1+2+3
  });

  it("keeps the env alive when a closure escapes its creating frame", async () => {
    const { value } = await runMain(`
      fn makeAdder(base: i32) -> (i32) -> i32 {
        return fn(x: i32) -> i32 { return base + x; };
      }
      fn main() -> i32 {
        let a = makeAdder(100);
        let b = makeAdder(200);
        a(1) + b(2)
      }
    `);
    assert.equal(value, 303);
  });

  it("captures a heap string returned through the closure (leak-free)", async () => {
    const { value } = await runMain(`
      fn pick(s: string) -> () -> string {
        return fn() -> string { return s; };
      }
      fn main() -> i32 {
        let g = pick("gone");
        g().len()
      }
    `);
    assert.equal(value, 4);
  });
});

describe("closures: method values", () => {
  it("binds an inherent struct method and calls the value twice (leak-free)", async () => {
    const { value } = await runMain(`
      struct Counter { n: i32 }
      impl Counter {
        fn bump(self) -> i32 { return self.n + 1; }
      }
      fn main() -> i32 {
        let c = Counter { n: 40 };
        let f = c.bump;
        f() + f()
      }
    `);
    assert.equal(value, 82);
  });

  it("binds a method with arguments and keeps the receiver usable for value types", async () => {
    const { value } = await runMain(`
      impl i32 {
        fn scaled(self, k: i32) -> i32 { return self * k; }
      }
      fn main() -> i32 {
        let v = 6;
        let f = v.scaled;
        f(7) + v
      }
    `);
    assert.equal(value, 48);
  });

  it("moves a string receiver into the method value (leak-free)", async () => {
    const { value } = await runMain(`
      impl string {
        fn shout(self) -> string { return self + "!"; }
      }
      fn main() -> i32 {
        let s = "hey";
        let f = s.shout;
        f().len()
      }
    `);
    assert.equal(value, 4);
  });

  it("binds a trait impl method and an enum receiver method", async () => {
    // The enum carries a heap payload, so the receiver rides the guarded
    // inline layout (the user-declared lever — a tag word plus the guarded
    // handle word, no heap record): the method value's env capture packs the
    // member words into the capture span like any inline-group capture, and
    // the closure env never stores this enum as a reference-sized slot.
    const { value } = await runMain(`
      trait Greeter {
        fn greet(self) -> string;
      }
      impl Greeter for i32 {
        fn greet(self) -> string { return "hi"; }
      }
      enum Slot {
        Held(string),
      }
      impl Slot {
        fn take(self) -> i32 {
          match self {
            Slot.Held(text) => text.len(),
          }
        }
      }
      fn main() -> i32 {
        let t = 3;
        let g = t.greet;
        let e = Slot.Held("hey");
        let k = e.take;
        g().len() + k()
      }
    `);
    assert.equal(value, 5);
  });

  it("stores a method value in a struct field and calls it through the receiver", async () => {
    const { value } = await runMain(`
      impl i32 {
        fn scaled(self, k: i32) -> i32 { return self * k; }
      }
      struct Op { apply: (i32) -> i32 }
      fn main() -> i32 {
        let v = 7;
        let o = Op { apply: v.scaled };
        o.apply(6)
      }
    `);
    assert.equal(value, 42);
  });

  it("stores method values in an Array and calls them later (leak-free)", async () => {
    const { value } = await runMain(`
      impl i32 {
        fn scaled(self, k: i32) -> i32 { return self * k; }
      }
      fn main() -> i32 {
        let mut a: Array[(i32) -> i32] = Array.new();
        let x = 2;
        let y = 3;
        a.push( x.scaled);
        a.push( y.scaled);
        a.get( 0)(10) + a.get( 1)(10)
      }
    `);
    assert.equal(value, 50);
  });

  it("rejects using a struct receiver after it moved into a method value", () => {
    expectExactError(
      `
      struct Counter { n: i32 }
      impl Counter {
        fn bump(self) -> i32 { return self.n + 1; }
      }
      fn main() -> i32 {
        let c = Counter { n: 1 };
        let f = c.bump;
        c.n
      }
      `,
      "cannot use 'c': it was moved into a closure and is no longer usable here", "E0230",
    );
  });

  it("rejects using a string receiver after it moved into a method value", () => {
    expectExactError(
      `
      impl string {
        fn shout(self) -> string { return self + "!"; }
      }
      fn main() -> i32 {
        let s = "a";
        let f = s.shout;
        s.len()
      }
      `,
      "cannot use 's': it was moved into a closure and is no longer usable here", "E0230",
    );
  });

  it("rejects moving a heap receiver out of a mutable capture into a method value", () => {
    expectError(
      `
      impl string {
        fn shout(self) -> string { return self + "!"; }
      }
      fn main() -> i32 {
        let mut s = "a";
        let r = fn() -> i32 { return s.len(); };
        let f = s.shout;
        r() + f().len()
      }
      `,
      "mutable capture held in a shared cell",
    );
  });

  it("rejects a method value moved twice out of the same receiver", () => {
    expectExactError(
      `
      struct Counter { n: i32 }
      impl Counter {
        fn bump(self) -> i32 { return self.n + 1; }
        fn drop1(self) -> i32 { return self.n - 1; }
      }
      fn main() -> i32 {
        let c = Counter { n: 1 };
        let f = c.bump;
        let g = c.drop1;
        f() + g()
      }
      `,
      "cannot use 'c': it was moved into a closure and is no longer usable here", "E0230",
    );
  });

  it("rejects moving a long-lived variable into a method value inside a loop", () => {
    expectError(
      `
      struct Counter { n: i32 }
      impl Counter {
        fn bump(self) -> i32 { return self.n + 1; }
      }
      fn main() -> i32 {
        let c = Counter { n: 1 };
        let mut total = 0;
        for i in 0..3 {
          let f = c.bump;
          total += f();
        }
        return total;
      }
      `,
      "cannot move 'c' into a method value inside a loop",
    );
  });
});

describe("closures: mutable captures", () => {
  it("lets a closure increment a variable the enclosing function observes", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut x = 0;
        let inc = fn() -> unit { x += 1; };
        inc();
        inc();
        inc();
        x
      }
    `);
    assert.equal(value, 3);
  });

  it("shares one cell between two closures", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut x = 0;
        let inc = fn() -> unit { x += 2; };
        let get = fn() -> i32 { return x; };
        inc();
        inc();
        let seen = get();
        x = 41;
        seen + get()
      }
    `);
    assert.equal(value, 45); // seen = 4 after two increments; then get() = 41
  });

  it("lets the enclosing function write after the closure exists (both see it)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut x = 0;
        let get = fn() -> i32 { return x; };
        x = 41;
        get() + x
      }
    `);
    assert.equal(value, 82);
  });

  it("allocates a fresh cell per loop iteration", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut fns: Array[() -> i32] = Array.new();
        for i in 0..3 {
          let mut x = i * 10;
          fns.push( fn() -> i32 { x += 1; return x; });
        }
        fns.get( 0)() + fns.get( 1)() + fns.get( 2)() + fns.get( 1)()
      }
    `);
    assert.equal(value, 45); // 1 + 11 + 21 + 12: fresh cell per iteration, its own cell per closure
  });

  it("keeps the cell alive when the closure escapes and stays leak-free", async () => {
    const { value } = await runMain(`
      fn makeCounter() -> () -> i32 {
        let mut n = 0;
        return fn() -> i32 { n += 1; return n; };
      }
      fn main() -> i32 {
        let mut fns: Array[() -> i32] = Array.new();
        fns.push( makeCounter());
        fns.push( makeCounter());
        let a = fns.get( 0)();
        let b = fns.get( 0)();
        let c = fns.get( 1)();
        a * 100 + b * 10 + c
      }
    `);
    assert.equal(value, 121);
  });

  it("appends through a string cell from both sides (leak-free)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut msg = "a";
        let app = fn() -> unit { msg += "b"; };
        let read = fn() -> i32 { return msg.len(); };
        app();
        app();
        msg += "c";
        read() * 10 + msg.len()
      }
    `);
    assert.equal(value, 44); // "abbc"
  });

  it("writes struct fields through a shared cell from closure and enclosing function", async () => {
    const { value } = await runMain(`
      struct P { x: i32, s: string }
      fn main() -> i32 {
        let mut p = P { x: 1, s: "one" };
        let w = fn() -> unit { p.x += 10; p.s = "two"; };
        let r = fn() -> i32 { return p.x + p.s.len(); };
        w();
        p.x += 100;
        r()
      }
    `);
    assert.equal(value, 114); // 111 + 3
  });

  it("shares a cell through nested closures", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut x = 0;
        let outer = fn() -> unit {
          let inner = fn() -> unit { x += 2; };
          inner();
        };
        outer();
        outer();
        x
      }
    `);
    assert.equal(value, 4);
  });

  it("supports compound assignment through the cell with the byte masking law", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut b: byte = 200;
        let bump = fn() -> unit { b += 100; };
        bump();
        return b as i32;
      }
    `);
    assert.equal(value, 44);
  });

  it("rejects writing a captured immutable variable", () => {
    expectError(
      `
      fn main() -> i32 {
        let x = 1;
        let f = fn() -> i32 { x = 2; return x; };
        f()
      }
      `,
      "cannot assign to captured variable",
    );
  });

  it("rejects field writes through a captured immutable struct", () => {
    expectError(
      `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let p = Point { x: 1, y: 2 };
        let f = fn() -> i32 { p.x = 5; return p.x; };
        f()
      }
      `,
      "captures are immutable",
    );
  });
});

describe("closures: re-invoked fn values keep the shared cell", () => {
  // The dispatch path (a fn value passed as an argument, invoked through the
  // parameter) must observe the same shared-cell writes the direct-call path
  // does: a decided guard delivers exactly once, no matter how many times the
  // holder invokes it.
  it("delivers a decided guard exactly once through a fn parameter", async () => {
    const { value } = await runMain(`
      fn deliver(guard: () -> unit) -> unit {
        guard();
        guard();
      }
      fn main() -> i32 {
        let mut decided = 0;
        let mut delivered = 0;
        let consume = fn() -> unit {
          delivered += 1;
        };
        let guard = fn() -> unit {
          if decided == 0 {
            decided = 1;
            consume();
          }
        };
        deliver(guard);
        decided * 10 + delivered
      }
    `);
    assert.equal(value, 11); // decided = 1 in the enclosing function's view; one delivery
  });

  it("delivers a decided guard exactly once when the caller is inlined at two calls", async () => {
    const { value } = await runMain(`
      fn deliver(guard: () -> unit) -> unit {
        guard();
        guard();
      }
      fn main() -> i32 {
        let mut decided = 0;
        let mut delivered = 0;
        let consume = fn() -> unit {
          delivered += 1;
        };
        let guard = fn() -> unit {
          if decided == 0 {
            decided = 1;
            consume();
          }
        };
        deliver(guard);
        deliver(guard);
        decided * 100 + delivered * 10 + decided
      }
    `);
    assert.equal(value, 111); // two deliveries, both decided: exactly one consume per guard pair
  });

  it("lets a re-invoked fn parameter see its own earlier write", async () => {
    const { value } = await runMain(`
      fn twice(g: () -> i32) -> i32 {
        g() + g()
      }
      fn main() -> i32 {
        let mut seen = 0;
        let bump = fn() -> i32 {
          if seen == 0 {
            seen = 7;
            return 1;
          }
          return seen;
        };
        twice(bump) * 10 + seen
      }
    `);
    assert.equal(value, 87); // second invocation reads 7 through the shared cell; main sees 7 too
  });

  it("shares one cell between a fn-parameter closure and the enclosing function", async () => {
    const { value } = await runMain(`
      fn run(g: () -> unit) -> unit {
        g();
        g();
      }
      fn main() -> i32 {
        let mut hits = 0;
        let bump = fn() -> unit {
          hits += 5;
        };
        run(bump);
        hits
      }
    `);
    assert.equal(value, 10); // both invocations write one shared cell main reads
  });

  it("keeps the cell shared when a closure alias is re-invoked (leak-free)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut decided = 0;
        let mut delivered = 0;
        let consume = fn() -> unit {
          delivered += 1;
        };
        let guard = fn() -> unit {
          if decided == 0 {
            decided = 1;
            consume();
          }
        };
        let alias = guard;
        alias();
        alias();
        decided * 10 + delivered
      }
    `);
    assert.equal(value, 11);
  });

  it("shares a cell across a captured consumer chain delivered through a fn parameter", async () => {
    const { value } = await runMain(`
      fn run(outer: () -> unit) -> unit {
        outer();
        outer();
      }
      fn main() -> i32 {
        let mut hits = 0;
        let inner = fn() -> unit {
          hits += 1;
        };
        let outer = fn() -> unit {
          inner();
        };
        run(outer);
        hits
      }
    `);
    assert.equal(value, 2); // the inner cell accumulates across both outer invocations
  });
});

describe("closures: function types in every type position", () => {
  it("stores closures in struct fields and overwrites them (leak-free)", async () => {
    const { value } = await runMain(`
      struct Calc { f: (i32) -> i32, label: string }
      fn main() -> i32 {
        let mut c = Calc { f: fn(x: i32) -> i32 { return x * 2; }, label: "double" };
        let a = c.f(10);
        c = Calc { f: fn(x: i32) -> i32 { return x * 3; }, label: "triple" };
        a + c.f(10)
      }
    `);
    assert.equal(value, 50);
  });

  it("calls a fn-typed struct field through the receiver", async () => {
    const { value } = await runMain(`
      struct Handler { f: (i32) -> i32 }
      fn main() -> i32 {
        let h = Handler { f: fn(x: i32) -> i32 { return x - 1; } };
        h.f(11)
      }
    `);
    assert.equal(value, 10);
  });

  it("drops an Array[(i32) -> i32] holding two closures (leak-free)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut fns: Array[(i32) -> i32] = Array.new();
        fns.push( fn(x: i32) -> i32 { return x + 1; });
        fns.push( fn(x: i32) -> i32 { return x + 2; });
        fns.get( 0)(0) + fns.get( 1)(0)
      }
    `);
    assert.equal(value, 3);
  });

  it("holds closures in enum payloads and matches them out", async () => {
    const { value } = await runMain(`
      enum Op {
        Map((i32) -> i32),
        Id,
      }
      fn run(op: Op, v: i32) -> i32 {
        match op {
          Map(g) => g(v),
          Id => v,
        }
      }
      fn main() -> i32 {
        run(Op.Map(fn(x: i32) -> i32 { return x * 10; }), 4)
          + run(Op.Id, 7)
      }
    `);
    assert.equal(value, 47);
  });

  it("holds closures as Map values (leak-free)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[i32, () -> i32] = Map.new();
        m.set( 1, fn() -> i32 { return 7; });
        m.set( 2, fn() -> i32 { return 8; });
        let mut s = 0;
        match m.get( 1) {
          Some(g) => { s += g(); }
          None => { s += 1; }
        }
        match m.get( 2) {
          Some(g) => { s += g(); }
          None => { s += 2; }
        }
        return s;
      }
    `);
    assert.equal(value, 15);
  });

  it("accepts function types with several parameters and nested returns", async () => {
    const { value } = await runMain(`
      fn combine(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {
        f(a, b)
      }
      fn main() -> i32 {
        combine(fn(a: i32, b: i32) -> i32 { return a * b; }, 6, 7)
      }
    `);
    assert.equal(value, 42);
  });

  it("rejects a Map keyed by a function type (not hashable)", () => {
    expectError(
      `
      fn main() -> i32 {
        let m: Map[(i32) -> i32, i32] = Map.new();
        return 0;
      }
      `,
      "cannot be hashed",
      "map key",
    );
  });
});

describe("closures: checker diagnostics", () => {
  it("rejects assignment to a captured name", () => {
    expectError(
      `
      fn main() -> i32 {
        let x = 1;
        let f = fn() -> i32 { x += 1; return x; };
        f()
      }
      `,
      "cannot assign to captured variable",
    );
  });

  it("rejects field assignment through a captured struct", () => {
    expectError(
      `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let p = Point { x: 1, y: 2 };
        let f = fn() -> i32 { p.x = 5; return p.x; };
        f()
      }
      `,
      "captures are immutable",
    );
  });

  it("moves a struct capture and rejects later use of the original", () => {
    expectExactError(
      `
      struct Point { x: i32, y: i32 }
      fn main() -> i32 {
        let p = Point { x: 1, y: 2 };
        let f = fn() -> i32 { return p.x; };
        p.y
      }
      `,
      "cannot use 'p': it was moved into a closure and is no longer usable here", "E0230",
    );
  });

  it("rejects a second capture of a moved variable", () => {
    expectExactError(
      `
      struct Point { x: i32 }
      fn main() -> i32 {
        let p = Point { x: 1 };
        let f = fn() -> i32 { return p.x; };
        let g = fn() -> i32 { return p.x; };
        f() + g()
      }
      `,
      "cannot use 'p': it was moved into a closure and is no longer usable here", "E0230",
    );
  });

  it("rejects moving a long-lived variable into a closure inside a loop", () => {
    expectError(
      `
      struct Point { x: i32 }
      fn main() -> i32 {
        let p = Point { x: 1 };
        let mut total = 0;
        for i in 0..3 {
          let f = fn() -> i32 { return p.x; };
          total += f();
        }
        return total;
      }
      `,
      "cannot move 'p' into a closure inside a loop",
    );
  });

  it("allows moving a per-iteration variable into a closure inside a loop", async () => {
    const { value } = await runMain(`
      struct Point { x: i32 }
      fn main() -> i32 {
        let mut total = 0;
        for i in 0..3 {
          let p = Point { x: i };
          let f = fn() -> i32 { return p.x; };
          total += f();
        }
        return total;
      }
    `);
    assert.equal(value, 3);
  });

  it("rejects comparing function values with ==", () => {
    expectError(
      `
      fn twice(x: i32) -> i32 { return x * 2; }
      fn main() -> i32 {
        let f = twice;
        let g = fn(x: i32) -> i32 { return x * 2; };
        if f == g { return 1; }
        return 0;
      }
      `,
      "function values cannot be compared",
    );
  });

  it("rejects calls with the wrong arity on a function value", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x; };
        f(1, 2)
      }
      `,
      "expects 1 argument(s), found 2",
    );
  });

  it("rejects calls with the wrong parameter type on a function value", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x; };
        f("s")
      }
      `,
      "expected 'i32', found 'string'",
    );
  });

  it("rejects calling a value of a non-function type", () => {
    expectError(
      `
      fn main() -> i32 {
        let x = 3;
        x(1)
      }
      `,
      "is not callable",
    );
  });

  it("rejects bare builtin method values", () => {
    expectError(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        let f = a.push;
        return 0;
      }
      `,
      "method values are not supported",
    );
  });

  it("rejects printing a function value", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn() -> i32 { return 1; };
        println(f);
        return 0;
      }
      `,
      "cannot write a value of type '() -> i32'",
    );
  });

  it("rejects interpolating a function value", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn() -> i32 { return 1; };
        let s = "f = \${f}";
        return s.len();
      }
      `,
      "cannot put a value of type",
    );
  });

  it("rejects a match on a function value", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x; };
        match f {
          _ => { return 0; }
        }
      }
      `,
      "match scrutinee must be an enum, a struct or a matchable primitive",
    );
  });

  it("rejects casting a function value with 'as'", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x; };
        f as i32
      }
      `,
      "function types cannot be cast with 'as'",
    );
  });

  it("rejects a closure with a non-unit return type that can fall through", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { let y = x + 1; };
        f(1)
      }
      `,
      "closure must return a value of type 'i32'",
    );
  });

  it("rejects duplicate closure parameter names", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32, x: i32) -> i32 { return x; };
        f(1, 2)
      }
      `,
      "duplicate parameter name",
    );
  });

  it("rejects a return value of the wrong type in a closure body", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return "s"; };
        f(1)
      }
      `,
      "return value: expected 'i32', found 'string'",
    );
  });

  it("rejects a closure whose declared return type does not match its tail", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn() -> i32 { true };
        f()
      }
      `,
      "function body: expected 'i32', found 'bool'",
    );
  });

  it("shadows a capture with an inner let (inner binding wins)", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let x = 1;
        let f = fn() -> i32 {
          let x = 40;
          return x + 2;
        };
        x + f()
      }
    `);
    assert.equal(value, 43);
  });
});

describe("closures: function types", () => {
  it("equals structurally regardless of spelling", () => {
    const result = check(`
      fn apply(f: (i32) -> i32, v: i32) -> i32 { return f(v); }
      fn main() -> i32 {
        let f: (i32) -> i32 = fn(x: i32) -> i32 { return x; };
        apply(f, 1)
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("reports mismatched function types by name", () => {
    const result = check(`
      fn apply(f: (i32) -> i32, v: i32) -> i32 { return f(v); }
      fn main() -> i32 {
        apply(fn(x: i64) -> i64 { return x; }, 1)
      }
    `);
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("expected '(i32) -> i32', found '(i64) -> i64'")),
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
  });

  it("keeps weak references to function types heap-typed", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let f = fn() -> i32 { return 9; };
        let w = Weak.new(f);
        let mut got = 0;
        match w.upgrade() {
          Some(g) => { got = g(); }
          None => { got = -1; }
        }
        return got;
      }
    `);
    assert.equal(value, 9);
  });
});

describe("closures: formatter", () => {
  const shapeOf = (source: string): string => {
    const parsed = parse(source);
    const strip = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(strip);
      if (node === null || typeof node !== "object") return node;
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (key === "span" || key.endsWith("Span")) continue;
        out[key] = strip(value);
      }
      return JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    };
    return String(strip(parsed.module));
  };

  it("normalizes closure formatting like a fn body and stays idempotent", () => {
    const messy = `fn main() -> i32 {
let f=fn( x : i32 )->i32{return x*2;};
f(1)
}
`;
    const expected = `fn main() -> i32 {
  let f = fn(x: i32) -> i32 {
    return x * 2;
  };
  f(1)
}
`;
    const once = format(messy);
    assert.equal(once, expected);
    assert.equal(format(once), once, "formatting must be idempotent");
    assert.equal(shapeOf(once), shapeOf(messy), "formatting must not change the AST");
  });

  it("formats function types with ', ' and ' -> ' separators", () => {
    const result = formatResult(`
      fn g(f: (i32,string)->bool, a: i32, s: string) -> bool { f(a, s) }
      fn h() -> () -> i32 { fn() -> i32 { return 1; } }
    `);
    assert.equal(result.unplacedComments, 0);
    assert.ok(result.text.includes("fn g(f: (i32, string) -> bool, a: i32, s: string) -> bool"), result.text);
    assert.ok(result.text.includes("fn h() -> () -> i32"), result.text);
    assert.equal(format(result.text), result.text);
    assert.equal(shapeOf(result.text), shapeOf(`fn g(f: (i32,string)->bool, a: i32, s: string) -> bool { f(a, s) }\nfn h() -> () -> i32 { fn() -> i32 { return 1; } }\n`));
  });

  it("keeps comments inside closure bodies in place", () => {
    const source = `fn main() -> i32 {
  let f = fn(x: i32) -> i32 {
    // double it
    return x * 2; // times two
  };
  f(1)
}
`;
    const result = formatResult(source);
    assert.equal(result.unplacedComments, 0, "closure-body comments must be placeable");
    assert.equal(result.text, source, "already-canonical source must not change");
    assert.equal(format(result.text), result.text);
    assert.equal(shapeOf(result.text), shapeOf(source));
  });

  it("leaves the source untouched when a comment cannot stay in place", () => {
    const source = `fn main() -> i32 {
  let f = fn(x: i32) -> i32 { return // header
    x; };
  f(1)
}
`;
    const result = formatResult(source);
    assert.equal(result.changed, false);
    assert.ok(result.unplacedComments > 0);
    assert.equal(result.text, source);
  });
});

describe("closures: parser", () => {
  it("parses fn types in parameter, return, let and array positions", () => {
    const parsed = parse(`
      fn a(f: (i32, string) -> bool) -> () -> i32 { fn() -> i32 { return 1; } }
      fn b() -> Array[(i32) -> i32] { Array.new[(i32) -> i32]() }
      fn c() -> bool {
        let f: (i32) -> (i32) -> i32 = fn(x: i32) -> (i32) -> i32 { fn(y: i32) -> i32 { return y; } };
        f(1)(2) == 2
      }
    `);
    assert.deepEqual(parsed.diagnostics, [], JSON.stringify(parsed.diagnostics));
    const decls = parsed.module.items.filter((item) => item.kind === "FnDecl");
    assert.equal(decls.length, 3);
  });

  it("reads () -> R as a function type but () as the unit type", () => {
    const parsed = parse(`
      fn a(f: () -> i32) -> i32 { f() }
      fn b(u: ()) -> i32 { 0 }
    `);
    assert.deepEqual(parsed.diagnostics, [], JSON.stringify(parsed.diagnostics));
    const decls = parsed.module.items.filter((item): item is Extract<typeof item, { kind: "FnDecl" }> => item.kind === "FnDecl");
    assert.equal(decls.length, 2);
    const fnParam = decls[0]!.params[0]!.type;
    assert.equal(fnParam.kind, "FnTypeExpr");
    if (fnParam.kind === "FnTypeExpr") {
      assert.equal(fnParam.params.length, 0);
      assert.equal(fnParam.ret.kind, "NamedType");
    }
    assert.equal(decls[1]!.params[0]!.type.kind, "UnitType");
  });

  it("requires a return type on a closure", () => {
    expectError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) { return x; };
        f(1)
      }
      `,
      "must declare a return type",
    );
  });

  it("rejects a fn declaration inside an expression", () => {
    const parsed = parse(`
      fn main() -> i32 {
        let x = fn twice(y: i32) -> i32 { return y; };
        x
      }
    `);
    assert.ok(parsed.diagnostics.length > 0, "expected a parse diagnostic");
  });
});

// ---------------------------------------------------------------------------
// The guarded-layout pins: a user-declared enum whose payload slot carries a
// heap handle qualifies INLINE (the guarded lever), and the closure env's
// group-capture layout packs such a group's member words into the capture
// span — the tag word plus the guarded handle word, no boxing. The pins hold
// the layout fact off the compile IR, the captured value, and the disposal.
// ---------------------------------------------------------------------------

/** Compile and run main, returning the trail, the value, the live count and
 * the trap record. Like `runMain` it asserts the compile and the RC balance;
 * the LEAK assert is each pin's own, because the guarded env capture's
 * disposal is the one law in this describe that does not hold end to end
 * (see the disposal pin). */
async function runWithTrail(source: string, panic?: "unwind"): Promise<{
  value: number | bigint;
  live: number;
  trail: string;
  threw: boolean;
  trap: { kind: number; leaked: number } | undefined;
}> {
  const result = compile(source, panic !== undefined ? { build: { panic } } : undefined);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const chunks: string[] = [];
  const instance = await instantiateRho(result.wasm!.slice(), (s) => chunks.push(s), () => null);
  let value: number | bigint = 0;
  let threw = false;
  try {
    value = (instance.exports["main"] as () => number)();
  } catch {
    threw = true;
  }
  return {
    value,
    live: (instance.exports["__rho_live_objects"] as () => number)(),
    trail: chunks.join(""),
    threw,
    trap: threw ? { kind: trapState(instance).kind, leaked: trapState(instance).leaked } : undefined,
  };
}

describe("closures: env captures riding the guarded inline-enum layout", () => {
  const GUARDED_CAPTURE_SOURCE = `
    struct S3 { name: string, n: i32 }
    enum Opt { Some(S3), None }
    fn make(o: Opt) -> () -> i32 {
      return fn() -> i32 {
        match o { Opt.Some(s) => s.n, Opt.None => 0 }
      };
    }
    fn main() -> i32 {
      let f = make(Opt.Some(S3 { name: "cap", n: 41 }));
      f()
    }
  `;

  it("the env capture packs the guarded group's member words into the capture span (no boxing)", () => {
    const result = compile(GUARDED_CAPTURE_SOURCE);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const ir = result.ir!;
    const opt: EnumDef = ir.enums.find((e) => e.name === "Opt")!;
    assert.ok(opt !== undefined, "the fixture declares Opt");
    // The enum rides the guarded inline layout: the value is a group of
    // scalar locals — a tag word plus the heap-handle payload word.
    assert.equal(opt.inline, true, "Opt rides the inline layout");
    assert.equal(opt.variants[0]!.slots[0]!.heap, true, "Opt's payload slot is the guarded heap handle");
    // The env's capture field holds the GROUP itself, not a boxed pointer:
    // the member words sit in the capture span straight after the header
    // (8), the type tag (4) and the fn table slot (4).
    const def: ClosureDef = (ir.closures ?? []).find((c) => c.captures.length === 1)!;
    assert.ok(def !== undefined, "the fixture registers one capturing closure");
    const cap = def.captures[0]!;
    assert.notEqual(cap.heap, true, "the capture field is the group itself, not a boxed pointer");
    assert.equal(cap.type.kind, "enum", "the capture field's type is the enum");
    assert.equal((cap.type as EnumType).def.name, "Opt", "the capture field holds Opt");
    assert.equal(cap.offset, 16, "the capture span starts right after the fn table slot");
  });

  it("the capture reads back exactly after the creating frame died", async () => {
    // `make` returned and its frame is gone; the env's copy of the group is
    // the only one left, and the call reads the tag and the handle word it
    // kept — the exact value the creation captured. The env's natural death
    // (main's frame end, after the call) releases the capture's handle word
    // under the group's own tag — the closure drop arm's guarded walk — so
    // the module ends at zero live objects.
    const { value, live } = await runWithTrail(GUARDED_CAPTURE_SOURCE);
    assert.equal(value, 41);
    assert.equal(live, 0, "the env's natural death releases the guarded capture");
  });

  it("a method value over a guarded enum receiver answers after the original binding's scope ended", async () => {
    // The receiver is a guarded inline enum, so the method value's env
    // capture is the group's member-word copy taken at creation; the
    // original binding's block ends and the call still reads the env's
    // words — the after-death call the capture law admits. The env's
    // natural death at main's frame end releases the capture's handle word
    // under the group's own tag (the closure drop arm's guarded walk), so
    // the payload's object dies there exactly once and nothing stays live.
    const { value, live } = await runWithTrail(`
      struct S3 { name: string, n: i32 }
      enum Opt { Some(S3), None }
      impl Opt {
        fn take(self) -> i32 {
          match self { Opt.Some(s) => s.n, Opt.None => 0 }
        }
      }
      fn main() -> i32 {
        let k: () -> i32;
        {
          let o = Opt.Some(S3 { name: "recv", n: 33 });
          k = o.take;
        }
        k()
      }
    `);
    assert.equal(value, 33);
    assert.equal(live, 0, "the method value's env releases the guarded capture at its natural death");
  });

  it("a method value over a Drop-impl payload runs the hook once at the env's natural death", async () => {
    // The disposal law end to end: the payload struct carries `impl Drop`,
    // so the env's natural death (main's frame end) must fire the hook
    // exactly once — the closure drop arm's guarded walk releases the
    // capture's handle word under the group's own tag, the walk runs the
    // hook, and the live count lands at zero. The uncured tree answered
    // this shape with `live` = 1 and no hook (the arm walked only
    // heap-flagged captures; a guarded group capture's handle word is not
    // a heap field).
    const { value, live, trail } = await runWithTrail(`
      struct S3 { name: string, n: i32 }
      impl Drop for S3 {
        fn drop(mut self) { println("S3-DROP " + self.name); }
      }
      enum Opt { Some(S3), None }
      impl Opt {
        fn take(self) -> i32 {
          match self { Opt.Some(s) => s.n, Opt.None => 0 }
        }
      }
      fn main() -> i32 {
        let k: () -> i32;
        {
          let o = Opt.Some(S3 { name: "recv", n: 33 });
          k = o.take;
        }
        k()
      }
    `);
    assert.equal(value, 33);
    assert.equal(trail, "S3-DROP recv\n", "the hook fires exactly once, at the env's natural death");
    assert.equal(live, 0, "nothing survives the env's death");
  });

  it("a scalar-payload inline enum capture dies leak-free with its env", async () => {
    // The disposal law that holds end to end: an inline enum whose payloads
    // are scalar carries no handle word, so the env's death owes no release
    // and the live count reads zero.
    const { value, live } = await runWithTrail(`
      enum Shape { Circle(f64), Dot }
      fn make(s: Shape) -> () -> f64 {
        return fn() -> f64 {
          match s { Shape.Circle(r) => r, Shape.Dot => 0.0 }
        };
      }
      fn main() -> i32 {
        let f = make(Shape.Circle(1.5));
        (f() * 2.0) as i32
      }
    `);
    assert.equal(value, 3);
    assert.equal(live, 0, "the env's death owes no release for a scalar group capture");
  });

  it("an enum holding a fn value releases the fn and its env when the enum's frame slot dies", async () => {
    // The enum rides the guarded inline layout with the fn value as its
    // handle word; the frame-end walk's dropGuarded releases the word under
    // the enum's own tag, the closure object dies with it, and the env's
    // heap capture walks — the whole chain, exactly once per word.
    const { value, live, trail } = await runWithTrail(`
      struct Bx { v: i32 }
      impl Drop for Bx {
        fn drop(mut self) { println("drop bx"); }
      }
      enum Op { Map(() -> i32), Id }
      fn run(op: Op) -> i32 {
        match op { Op.Map(g) => g(), Op.Id => 0 }
      }
      fn main() -> i32 {
        let b = Bx { v: 42 };
        let op = Op.Map(fn() -> i32 { b.v });
        let op2 = op;
        run(op) * 10 + run(op2)
      }
    `);
    assert.equal(value, 462);
    assert.equal(trail, "drop bx\n");
    assert.equal(live, 0, "the enum's guarded word released the fn and the env's capture released with it");
  });

  it("the same chain releases through a trap's landing pad", async () => {
    const { live, trail, threw, trap } = await runWithTrail(`
      struct Bx { v: i32 }
      impl Drop for Bx {
        fn drop(mut self) { println("drop bx"); }
      }
      enum Op { Map(() -> i32), Id }
      fn run(op: Op) -> i32 {
        match op { Op.Map(g) => g(), Op.Id => 0 }
      }
      fn boom() {
        let mut a: Array[i32] = Array.new();
        a.push(1);
        let x = a[9];
      }
      fn main() -> i32 {
        let b = Bx { v: 42 };
        let op = Op.Map(fn() -> i32 { b.v });
        let r = run(op);
        boom();
        r
      }
    `, "unwind");
    assert.equal(threw, true, "the trap ends the call");
    assert.equal(trail, "drop bx\n", "the pad's walk released the chain exactly once");
    assert.equal(trap?.kind, TRAP_KIND_INDEX_OOB, "the record is the trapping read's own");
    assert.equal(trap?.leaked, 0, "the pad released everything the trapped call owned");
    assert.equal(live, 0, "nothing survived the landing");
  });
});

describe("closures meet generics", () => {
  it("stores a closure in a generic struct field whose type mentions T", async () => {
    const { value } = await runMain(`
      struct Op[T] {
        label: string,
        f: (T) -> T
      }

      fn main() -> i32 {
        let o: Op[i32] = Op {
          label: "inc",
          f: fn(x: i32) -> i32 { return x + 1; },
        };
        return o.f(41) + o.label.len();
      }
    `);
    assert.equal(value, 45);
  });

  it("passes a closure to a generic fn whose parameter type is (T) -> T", async () => {
    const { value } = await runMain(`
      fn apply2[T](f: (T) -> T, v: T) -> T {
        return f(f(v));
      }

      fn main() -> i32 {
        return apply2(fn(x: i32) -> i32 { return x * 3; }, 4);
      }
    `);
    assert.equal(value, 36);
  });

  it("matches a closure out of a multi-payload enum variant and calls it", async () => {
    const { value } = await runMain(`
      enum Cmd {
        Run((i32) -> i32, i32),
        Skip
      }

      fn main() -> i32 {
        let c = Cmd.Run(fn(x: i32) -> i32 { return x * 7; }, 6);
        match c {
          Cmd.Run(f, v) => { return f(v); }
          Cmd.Skip => { return 0; }
        }
      }
    `);
    assert.equal(value, 42);
  });

  it("stores fn values in a Map and calls them through Option", async () => {
    const { value } = await runMain(`
      fn double(x: i32) -> i32 { return x * 2; }

      fn main() -> i32 {
        let mut m: Map[string, (i32) -> i32] = Map.new();
        m.set("d", double);
        match m.get("d") {
          Some(f) => { return f(21); }
          None => { return 0; }
        }
      }
    `);
    assert.equal(value, 42);
  });

  it("binds T from a generic callback parameter via (T) -> i32", async () => {
    const { value } = await runMain(`
      fn twice[T](v: T, f: (T) -> T) -> T {
        return f(f(v));
      }

      fn main() -> i32 {
        return twice(2, fn(x: i32) -> i32 { return x * 10; });
      }
    `);
    assert.equal(value, 200);
  });
});
