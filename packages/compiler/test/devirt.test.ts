import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerModule, TRAP_KIND_DIV_FAULT, TRAP_RECORD_ADDR, trapState } from "../src/index.js";
import type { IrInstr } from "../src/index.js";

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

/** Dispatch-shape counters for one function body, descending into if/while/blockScope. */
function dispatchShape(body: IrInstr[]): { indirect: number; directHoisted: string[] } {
  const hoisted: string[] = [];
  let indirect = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      if (instr.k === "callIndirect") {
        indirect++;
      } else if (instr.k === "call" && /^(closure|fnref|mval)\$/.test(instr.func)) {
        hoisted.push(instr.func);
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(body);
  return { indirect, directHoisted: hoisted };
}

function mainShape(source: string): { indirect: number; directHoisted: string[] } {
  const checked = check(source);
  assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked.diagnostics, null, 2)}`);
  const ir = lowerModule(checked);
  const main = ir.funcs.find((f) => f.name === "main");
  assert.ok(main, "expected a main function in the IR");
  return dispatchShape(main.body);
}

describe("devirt: IR shape", () => {
  it("lowers a hot loop over a same-frame lambda to direct hoisted calls", () => {
    const shape = mainShape(`
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x + 1; };
        let mut acc = 1;
        let mut i = 0;
        while i < 1_000_000 {
          acc = f(acc);
          i += 1;
        }
        acc
      }
    `);
    assert.equal(shape.indirect, 0, "no call_indirect may remain for a provable callee");
    assert.equal(shape.directHoisted.length, 1, "the call becomes a direct call to the hoisted body");
    assert.ok(shape.directHoisted[0]!.startsWith("closure$"), "direct callee is the hoisted closure body");
  });

  it("keeps a call through an escaped closure (stored in an array) indirect", async () => {
    const source = `
      fn main() -> i32 {
        let mut a: Array[(i32) -> i32] = Array.new();
        a.push(fn(x: i32) -> i32 { return x + 1; });
        return a.get(0)(1);
      }
    `;
    const shape = mainShape(source);
    assert.equal(shape.indirect, 1, "a callee read out of an array dispatches indirectly");
    assert.equal(shape.directHoisted.length, 0);
    const { value } = await runMain(source);
    assert.equal(value, 2);
  });

  it("reassignment kills the proof: direct before it, indirect after it", () => {
    const shape = mainShape(`
      fn main() -> i32 {
        let mut g = fn() -> i32 { return 10; };
        let a = g();
        g = fn() -> i32 { return 3; };
        let b = g();
        return a * 100 + b;
      }
    `);
    assert.equal(shape.directHoisted.length, 1, "the call before the reassignment stays direct");
    assert.equal(shape.indirect, 1, "the call after the reassignment falls back to call_indirect");
  });

  it("a reassignment anywhere in a loop body kills the proof for the whole body", () => {
    const shape = mainShape(`
      fn main() -> i32 {
        let mut f = fn(x: i32) -> i32 { return x + 1; };
        let mut acc = 0;
        let mut i = 0;
        while i < 3 {
          acc = acc + f(i);
          f = fn(x: i32) -> i32 { return x * 10; };
          i += 1;
        }
        acc
      }
    `);
    assert.equal(shape.directHoisted.length, 0, "loop-carried reassignment: no direct calls in the body");
    assert.equal(shape.indirect, 1);
  });

  it("a method value created and called in the same frame devirtualizes", () => {
    const shape = mainShape(`
      struct Counter {
        n: i32
      }
      impl Counter {
        fn bump(self) -> i32 {
          return self.n + 1;
        }
      }
      fn main() -> i32 {
        let c = Counter { n: 40 };
        let f = c.bump;
        return f() + f();
      }
    `);
    assert.equal(shape.indirect, 0);
    assert.equal(shape.directHoisted.length, 2);
    assert.ok(shape.directHoisted.every((name) => name.startsWith("mval$")), "direct callee is the mval thunk");
  });

  it("a top-level function reference called in-frame devirtualizes to its thunk", () => {
    const shape = mainShape(`
      fn twice(x: i32) -> i32 { return x * 2; }
      fn main() -> i32 {
        let f = twice;
        return f(21);
      }
    `);
    assert.equal(shape.indirect, 0);
    assert.equal(shape.directHoisted.length, 1);
    assert.ok(shape.directHoisted[0]!.startsWith("fnref$"));
  });
});

describe("devirt: behavior", () => {
  it("hot-loop direct calls over an immutable capture return correct values, leak-free", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let k = 7;
        let f = fn(x: i32) -> i32 { return x + k; };
        let mut acc = 1;
        let mut i = 0;
        while i < 1_000_000 {
          acc = f(acc);
          i += 1;
        }
        acc
      }
    `);
    assert.equal(value, 7_000_001);
  });

  it("the mutable-capture cell survives devirtualization: every direct call writes the same cell", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut x = 0;
        let inc = fn() -> unit { x += 1; };
        let mut i = 0;
        while i < 100_000 {
          inc();
          i += 1;
        }
        x
      }
    `);
    assert.equal(value, 100_000);
  });

  it("a closure stored into an array and called through it stays correct and leak-free", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[(i32) -> i32] = Array.new();
        a.push(fn(x: i32) -> i32 { return x + 1; });
        a.push(fn(x: i32) -> i32 { return x * 3; });
        return a.get(0)(1) + a.get(1)(2);
      }
    `);
    assert.equal(value, 8);
  });

  it("a reassigned local returns each closure's own value", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut g = fn() -> i32 { return 10; };
        let a = g();
        g = fn() -> i32 { return 3; };
        let b = g();
        return a * 100 + b;
      }
    `);
    assert.equal(value, 1003);
  });

  it("loop-carried reassignment: the body sees the new closure on the next iteration", async () => {
    const { value } = await runMain(`
      fn main() -> i32 {
        let mut f = fn(x: i32) -> i32 { return x + 1; };
        let mut acc = 0;
        let mut i = 0;
        while i < 3 {
          acc = acc + f(i);
          f = fn(x: i32) -> i32 { return x * 10; };
          i += 1;
        }
        acc
      }
    `);
    // i=0: f is +1 -> acc = 1; then f becomes *10; i=1: acc = 1 + 10; i=2: acc = 11 + 20.
    assert.equal(value, 31);
  });

  it("a method value called in-frame applies the by-value receiver each time", async () => {
    const { value } = await runMain(`
      struct Counter {
        n: i32
      }
      impl Counter {
        fn bump(self) -> i32 {
          return self.n + 1;
        }
      }
      fn main() -> i32 {
        let c = Counter { n: 40 };
        let f = c.bump;
        return f() * 3 + f();
      }
    `);
    assert.equal(value, 164);
  });

  it("recursion through a reassigned local closure stays indirect and returns correct values", async () => {
    // `let mut f` referenced by a closure becomes a shared mutable cell, so the
    // reassignment is a reassignment CYCLE: the inner call must stay indirect
    // and must read the cell at call time to see the recursive closure.
    // NOTE: this shape leaks 2 objects at program end on the BASELINE compiler
    // too (pre-existing boxed-reassignment bookkeeping, unrelated to
    // devirtualization), so only the result value is asserted here.
    const result = compile(`
      fn main() -> i32 {
        let mut f: (i32) -> i32 = fn(x: i32) -> i32 { return x; };
        f = fn(x: i32) -> i32 {
          if x <= 0 { return 0; }
          return 2 + f(x - 1);
        };
        return f(5);
      }
    `);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.rcVerify?.ok, "rc balance must hold through the indirect recursion");
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports["main"] as () => number;
    assert.equal(main(), 10, "2 per level over 5 levels via the cell-dispatched callee");
  });

  it("passing the closure as an argument kills the proof without breaking later calls", async () => {
    // apply() calls its parameter indirectly; main's local has escaped (moved),
    // so a later same-named call site cannot be direct.
    const { value } = await runMain(`
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x + 1; };
        let a = apply(f, 1);
        return a;
      }
    `);
    assert.equal(value, 2);
  });
});

describe("devirt: fact-killing walk over loop bodies", () => {
  it("walks every statement family inside a loop when killing facts (compiles and stays direct)", async () => {
    // A devirt fact exists before the loop (f is bound to a lambda), so the
    // fact-killing walk must visit the whole body: nested loops, for, if/else
    // chains, match arms with guards, unary/binary/field/cast/interpolation
    // expressions and struct literals. None of these may crash or lose the
    // hoisted direct call shape.
    const { value } = await runMain(`
      enum E { A(i32), B }
      struct P { x: i32 }
      fn main() -> i32 {
        let f = fn(v: i32) -> i32 { return v + 1; };
        let mut acc = 0;
        let mut i = 0;
        while i < 2 {
          if i == 0 {
            acc = acc + f(i);
          } else {
            let p = P { x: f(i) };
            acc = acc + p.x;
            let neg = -1;
            let wide: i64 = p.x as i64;
            let tag = "i=\${i}";
            let e = E.B;
            acc = match e {
              E.A(n) => acc - n,
              E.B if acc > 0 => acc - 1,
              E.B => acc + neg,
            };
            acc = acc + (wide as i32) + tag.len() - 3;
          }
          for k in 0..2 {
            acc = acc + f(k) - 1;
          }
          i += 1;
        }
        return -acc;
      }
    `);
    // i=0: acc=f(0)=1, then for adds (f(0)-1)+(f(1)-1)=1 -> 2.
    // i=1: acc=2+f(1)=4, guard arm takes acc-1 -> 3, plus wide(2)+tag(3)-3 -> 5,
    // then for adds 1 -> 6. Negated: -6.
    assert.equal(value, -6);
  });
});

describe("devirt: post-inline pass", () => {
  /** The dispatch shape of one compiled program's main, through the full pipeline. */
  function compiledShape(source: string): { indirect: number; directHoisted: string[] } {
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected a main function in the IR");
    return dispatchShape(main!.body);
  }

  it("devirtualizes a closure passed through an inlined call's parameter", async () => {
    // The lowerer kills the fact at the argument use; the inliner re-opens it:
    // apply()'s parameter becomes a plain local of main holding the closure
    // object, and the inlined body's call_indirect is statically dispatchable.
    const source = `
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { return x + 1; };
        return apply(f, 41);
      }
    `;
    const shape = compiledShape(source);
    assert.equal(shape.indirect, 0, "the inlined parameter's dispatch must go direct");
    // The rewritten dispatch is inlining fuel for the SECOND inline round:
    // the hoisted body splices into main, so no direct call remains in the
    // IR. The run twin holds the answer the rewrite served.
    assert.equal(shape.directHoisted.length, 0);
    const { value } = await runMain(source);
    assert.equal(value, 42);
  });

  it("devirtualizes a fn reference through an inlined caller inside a loop", async () => {
    const source = `
      fn twice(x: i32) -> i32 { return x * 2; }
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 5 {
          acc = acc + apply(twice, i);
          i += 1;
        }
        acc
      }
    `;
    const shape = compiledShape(source);
    assert.equal(shape.indirect, 0, "every in-loop dispatch through the stable parameter goes direct");
    // The rewritten loop-body site splices its hoisted body into main's
    // loop (the second inline round), so the IR keeps no direct call — the
    // per-element work rides main inline, call-free. The run twin below
    // holds the loop's answer.
    const { value } = await runMain(source);
    assert.equal(value, 20);
  });

  it("copies keep the fact: a closure moved local-to-local before an inlined call", async () => {
    const source = `
      fn twice(x: i32) -> i32 { return x * 2; }
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }
      fn main() -> i32 {
        let f = twice;
        let g = f;
        return apply(g, 21);
      }
    `;
    const shape = compiledShape(source);
    assert.equal(shape.indirect, 0);
    const { value } = await runMain(source);
    assert.equal(value, 42);
  });

  it("loop-carried reassignment keeps the loop body indirect through the full pipeline", () => {
    // The stability fixpoint: the callee local's value set grows past one
    // closure site across the back-edge, so the whole body stays indirect.
    const shape = compiledShape(`
      fn main() -> i32 {
        let mut f = fn(x: i32) -> i32 { return x + 1; };
        let mut acc = 0;
        let mut i = 0;
        while i < 3 {
          acc = acc + f(i);
          f = fn(x: i32) -> i32 { return x * 10; };
          i += 1;
        }
        acc
      }
    `);
    assert.equal(shape.indirect, 1, "a loop-reassigned callee must stay indirect");
    assert.equal(shape.directHoisted.length, 0);
  });

  it("a callee read out of an array stays indirect through the full pipeline", async () => {
    const source = `
      fn main() -> i32 {
        let mut a: Array[(i32) -> i32] = Array.new();
        a.push(fn(x: i32) -> i32 { return x * 3; });
        return a.get(0)(7);
      }
    `;
    const shape = compiledShape(source);
    assert.equal(shape.indirect, 1, "no fact crosses a heap read");
    const { value } = await runMain(source);
    assert.equal(value, 21);
  });

  it("two inlined callers with different closures dispatch each to its own body", async () => {
    const source = `
      fn apply(f: (i32) -> i32, v: i32) -> i32 {
        return f(v);
      }
      fn main() -> i32 {
        return apply(fn(x: i32) -> i32 { return x + 1; }, 1)
          + apply(fn(x: i32) -> i32 { return x * 100; }, 2);
      }
    `;
    const shape = compiledShape(source);
    assert.equal(shape.indirect, 0);
    // The two rewritten dispatches are ordinary inlining fuel for the SECOND
    // inline round (the borrowed-env site law): each closure body splices
    // into main, so no direct closure$ call remains in main's IR. The
    // per-site distinctness law this pin guards reads in the run twin: 1+1
    // from the first body, 100*2 from the second — 202 only if each site
    // kept its own closure.
    assert.equal(shape.directHoisted.length, 0);
    const { value } = await runMain(source);
    assert.equal(value, 202);
  });
});

describe("devirt: a trap inside the devirtualized closure under panic = unwind", () => {
  // The devirtualized shapes above were judged on abort builds only. This
  // leg compiles the hot-loop shape with `panic: "unwind"`: the stable
  // closure's dispatch goes direct (the precondition below pins it) and
  // the closure body's division fault fires inside the loop. The landing
  // pads must release what the loop held — the closure object among it —
  // and the record locates the fault exactly as an abort build's would.
  const source = `
    fn main() -> i32 {
      let zero = 0;
      let f = fn(x: i32) -> i32 { return (x + 41) / zero; };
      let mut acc = 0;
      let mut i = 0;
      while i < 5 {
        acc = acc + f(i);
        i += 1;
      }
      acc
    }
  `;

  it("the hot-loop dispatch goes direct in the unwinding build", () => {
    const result = compile(source, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected a main function in the IR");
    const shape = dispatchShape(main!.body);
    assert.equal(shape.indirect, 0, "the stable closure's dispatch must go direct under unwind too");
  });

  it("the trap inside the closure unwinds leak-free with the division's own record", async () => {
    const result = compile(source, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_DIV_FAULT);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 0, "the divisor's bits");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 41, "the dividend's bits (the first iteration's x + 41)");
    assert.equal(state.leaked, 0, "the pads released the loop's closure object");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
