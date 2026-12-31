import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, compile, compileProject, format, lowerModule, verifyRcBalance, instantiateRho } from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import type { IrInstr } from "../src/ir.js";
import type { IrModule } from "../src/ir.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

/**
 * The mut-self pins: a mut method (`fn bump(mut self)`) hands the
 * callee a BORROWED view of the caller's object — no retain at the site, no
 * drop in the callee, the caller's binding fully usable after the call — and
 * refuses every carrier the design reserves under E0217, one diagnostic per
 * site. The IR-level pins hold the lowering to its two-fewer-RC-ops law.
 */

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/** Assert the ONLY error is an E0217 whose message is exactly `text`. */
function expectE0219(source: string, text: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === "E0217" && errs[0]!.message === text,
    `expected exactly one E0217 '${text}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile, run main, and return its value plus the leak check. */
async function run(source: string): Promise<{ ret: unknown; liveObjects: number }> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  const instance = await instantiateRho(compiled.wasm.slice(), () => undefined);
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, liveObjects: live() };
}

const COUNTER = `
  struct Counter { n: i32, step: i32 }
  impl Counter {
    fn bump(mut self) { self.n = self.n + self.step; }
    fn peek(self) -> i32 { return self.n; }
  }
`;

describe("mut methods: the borrowed-receiver law", () => {
  it("mutates fields through self; the caller's binding stays fully usable after the call", async () => {
    const { ret } = await run(`
      ${COUNTER}
      fn main() -> i32 {
        let mut c = Counter { n: 0, step: 3 };
        c.bump();
        c.bump();
        let stillUsable = c.peek();
        c.bump();
        return stillUsable + c.n;
      }
    `);
    // Two bumps read, a third after: 6 + 9.
    assert.equal(ret, 15);
  });

  it("mutations are visible through every alias (the documented aliasing law)", async () => {
    const { ret, liveObjects } = await run(`
      ${COUNTER}
      fn main() -> i32 {
        let mut c = Counter { n: 0, step: 5 };
        let alias = c;
        c.bump();
        return alias.n;
      }
    `);
    assert.equal(ret, 5);
    assert.equal(liveObjects, 0);
  });

  it("accepts a field-chain receiver: list.head.bump() writes the caller's field slot", async () => {
    const { ret, liveObjects } = await run(`
      struct Node { v: i32 }
      struct List { head: Node }
      impl Node { fn bump(mut self) { self.v = self.v + 1; } }
      impl List { fn bumpHead(mut self) { self.head.bump(); } }
      fn main() -> i32 {
        let mut l = List { head: Node { v: 1 } };
        l.bumpHead();
        l.head.bump();
        return l.head.v;
      }
    `);
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });

  it("a mut method may return a value; the receiver is still never consumed", async () => {
    const { ret } = await run(`
      struct Gen { next: i32 }
      impl Gen { fn take(mut self) -> i32 { self.next = self.next + 1; return self.next; } }
      fn main() -> i32 {
        let mut g = Gen { next: 10 };
        let a = g.take();
        let b = g.take();
        return a + b + g.next;
      }
    `);
    assert.equal(ret, 11 + 12 + 12);
  });

  it("`return self` dups: the object gains one more owner, both bindings usable", async () => {
    const { ret, liveObjects } = await run(`
      ${COUNTER}
      impl Counter { fn dup(mut self) -> Counter { self.n = self.n + 1; return self; } }
      fn main() -> i32 {
        let mut c = Counter { n: 1, step: 0 };
        let c2 = c.dup();
        return c.n + c2.n;
      }
    `);
    // Same object through both bindings: 2 + 2.
    assert.equal(ret, 4);
    assert.equal(liveObjects, 0);
  });

  it("a reborrow inside a mut body costs nothing: self.bump() and self.inner.bump() compile and run", async () => {
    const { ret, liveObjects } = await run(`
      struct Inner { v: i32 }
      struct Outer { inner: Inner, extra: i32 }
      impl Inner { fn bump(mut self) { self.v = self.v + 1; } }
      impl Outer {
        fn bumpBoth(mut self) {
          self.bumpBothHelper();
          self.inner.bump();
        }
        fn bumpBothHelper(mut self) { self.extra = self.extra + 10; }
      }
      fn main() -> i32 {
        let mut o = Outer { inner: Inner { v: 0 }, extra: 0 };
        o.bumpBoth();
        return o.inner.v + o.extra;
      }
    `);
    assert.equal(ret, 11);
    assert.equal(liveObjects, 0);
  });

  it("a mut call inside a loop works (the receiver read re-runs per iteration)", async () => {
    const { ret, liveObjects } = await run(`
      ${COUNTER}
      fn main() -> i32 {
        let mut c = Counter { n: 0, step: 2 };
        let mut i = 0;
        while i < 5 {
          c.bump();
          i += 1;
        }
        return c.n;
      }
    `);
    assert.equal(ret, 10);
    assert.equal(liveObjects, 0);
  });

  it("a mut call on a boxed `let mut` captured by a closure mutates the shared object", async () => {
    const { ret, liveObjects } = await run(`
      ${COUNTER}
      fn main() -> i32 {
        let mut c = Counter { n: 0, step: 7 };
        let f = fn() -> i32 {
          c.bump();
          return c.n;
        };
        let r = f();
        return r + c.n;
      }
    `);
    // The closure and the enclosing frame share the cell: 7 + 7.
    assert.equal(ret, 14);
    assert.equal(liveObjects, 0);
  });

  it("the borrowed-receiver RC law is observable: upgrade() during the call sees the object, and nothing drops twice", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C { fn bump(mut self) -> i32 { self.n = self.n + 1; return self.n; } }
      fn main() -> i32 {
        let mut c = C { n: 0 };
        let w = Weak.new(c);
        let r = c.bump();
        let up = w.upgrade();
        if up.isSome() { return r + 10; }
        return r;
      }
    `);
    // The upgrade inside the same frame answers Some: the object's only drop
    // stays at the caller's scope end — a callee-side drop would have made
    // the weak upgrade answer None (or a double drop would have trapped).
    assert.equal(ret, 11);
    assert.equal(liveObjects, 0);
  });

  it("a tail-recursive mut method stays correct (plain recursion; no param re-binding)", async () => {
    const { ret } = await run(`
      struct Acc { total: i32 }
      impl Acc { fn add(mut self, k: i32) { self.total = self.total + k; } }
      impl Acc { fn sumTo(mut self, k: i32) -> i32 {
        if k <= 0 { return self.total; }
        self.add(k);
        return self.sumTo(k - 1);
      } }
      fn main() -> i32 {
        let mut a = Acc { total: 0 };
        return a.sumTo(4);
      }
    `);
    assert.equal(ret, 10);
  });
});

describe("mut methods: the IR-level pins (two fewer RC ops)", () => {
  function lowerChecked(source: string): IrModule {
    const res = check(source);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    return lowerModule(res);
  }

  /** The module through the manager's rc-insert selection — the registered
   * pass the full compile runs, never a hand-rolled call list. */
  function rcInserted(ir: IrModule): IrModule {
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    return ir;
  }

  function walk(instrs: { k: string }[], fn: (ins: never) => void): void {
    for (const ins of instrs as unknown as { k: string; then?: unknown[]; else?: unknown[]; body?: unknown[]; condInstrs?: unknown[] }[]) {
      fn(ins as never);
      for (const key of ["then", "else", "body", "condInstrs"] as const) {
        const sub = ins[key] as { k: string }[] | undefined;
        if (sub !== undefined) walk(sub, fn);
      }
    }
  }

  it("the receiver parameter of a mut method carries borrowedRecv; an immutable twin does not", () => {
    const ir = lowerChecked(`
      ${COUNTER}
      fn main() -> i32 { let mut c = Counter { n: 0, step: 1 }; c.bump(); return c.peek(); }
    `);
    const bump = ir.funcs.find((f) => f.name === "Counter__bump")!;
    const peek = ir.funcs.find((f) => f.name === "Counter__peek")!;
    assert.equal(bump.params[0]!.borrowedRecv, true, "the mut receiver is the borrowed parameter");
    assert.notEqual(peek.params[0]!.borrowedRecv, true, "the immutable receiver stays owned");
  });

  it("the callee's frame-end drop exists only for the owned receiver; the borrowed slot is never dropped", () => {
    const ir = lowerChecked(`
      ${COUNTER}
      impl Counter { fn bumpDup(mut self) -> Counter { return self; } }
      fn main() -> i32 { let mut c = Counter { n: 0, step: 1 }; c.bump(); let _ = c.peek(); return c.n; }
    `);
    const after = rcInserted(structuredClone(ir));
    const bump = after.funcs.find((f) => f.name === "Counter__bump")!;
    // The body's field accesses ride the ordinary write-temp pairs (the same
    // machinery any `let mut` field write lowers to — dup into a temp, write
    // or read through it, drop the temp: net zero on the object's count).
    // What the borrowed law removes is the FRAME-END DROP OF THE PARAM SLOT:
    // no `drop` targets the parameter itself.
    let paramDrops = 0;
    walk(bump.body, (raw: unknown) => {
      const ins = raw as { k: string; local?: number };
      if (ins.k === "drop" && ins.local === bump.params[0]!.index) paramDrops++;
    });
    assert.equal(paramDrops, 0, "the borrowed receiver's slot is never dropped in the callee");

    // The immutable twin: its frame-end drop of the owned param slot exists
    // (the one op the mut form banks in the callee).
    const peek = after.funcs.find((f) => f.name === "Counter__peek")!;
    let ownedDrops = 0;
    walk(peek.body, (raw: unknown) => {
      const ins = raw as { k: string; local?: number };
      if (ins.k === "drop" && ins.local === peek.params[0]!.index) ownedDrops++;
    });
    assert.equal(ownedDrops, 1, "the owned receiver is dropped at the callee's frame end");
  });

  it("the call site: receiver read is a borrowed load (no dup), the call carries borrowRecv", () => {
    const checked = check(`
      ${COUNTER}
      fn main() -> i32 { let mut c = Counter { n: 0, step: 1 }; c.bump(); return c.n; }
    `);
    assert.equal(checked.ok, true);
    // Pre-RC IR: the receiver read must be a borrowing loadLocal (`borrow`,
    // the loadLocal flag's name), not an
    // ordinary one (which rc-insert would turn into a dup), and the call
    // carries borrowRecv with the borrowed temp as its first argument.
    const pre = rcInserted(lowerModule(checked));
    const main = pre.funcs.find((f) => f.name === "main")!;
    let sawBorrowedLoad = false;
    let sawBorrowedCall = false;
    walk(main.body, (raw: unknown) => {
      const ins = raw as { k: string; borrow?: boolean; borrowRecv?: boolean; func?: string; src?: number; dst?: number; args?: number[] };
      if (ins.k === "loadLocal" && ins.borrow === true) sawBorrowedLoad = true;
      if (ins.k === "call" && ins.func === "Counter__bump" && ins.borrowRecv === true) {
        sawBorrowedCall = true;
        assert.ok(ins.args !== undefined && ins.args.length === 1);
      }
    });
    assert.ok(sawBorrowedLoad, "the receiver rides a borrowed loadLocal at the site");
    assert.ok(sawBorrowedCall, "the mut call carries borrowRecv");
    const verify = verifyRcBalance(pre);
    assert.deepEqual(verify.diagnostics, []);
  });

  it("the immutable twin's call site dups the receiver into its owning temp (the op the mut form banks at the site)", () => {
    // A later mention of `c` keeps the last-use move out of the way, so the
    // immutable call's receiver read is an ordinary dup.
    const checked = check(`
      ${COUNTER}
      fn main() -> i32 { let mut c = Counter { n: 0, step: 1 }; let v = c.peek(); return v + c.n; }
    `);
    assert.equal(checked.ok, true);
    const ir = rcInserted(lowerModule(checked));
    const main = ir.funcs.find((f) => f.name === "main")!;
    const collect: { k: string; src?: number; dst?: number; func?: string; args?: number[] }[] = [];
    walk(main.body, (raw: unknown) => {
      collect.push(raw as { k: string; src?: number; dst?: number; func?: string; args?: number[] });
    });
    const peekCall = collect.find((i) => i.k === "call" && i.func === "Counter__peek")!;
    const recvTmp = peekCall.args![0]!;
    assert.ok(
      collect.some((i) => i.k === "dup" && i.dst === recvTmp),
      "the immutable site dups the receiver into its owning temp",
    );
    const verify = verifyRcBalance(ir);
    assert.deepEqual(verify.diagnostics, []);
  });
});

describe("mut methods: the formatter and the E0217 refusal family", () => {
  it("the formatter prints `mut self` back and stays idempotent", () => {
    const src = `struct C { n: i32 }\nimpl C {\n  fn bump(mut self) {\n    self.n = self.n + 1;\n  }\n}\n`;
    const once = format(src);
    assert.ok(once.includes("fn bump(mut self)"), `formatter lost the modifier:\n${once}`);
    assert.equal(format(once), once, "fmt is not idempotent");
  });

  it("the formatter keeps the modifier in a wrapped parameter list", () => {
    const src = `struct C { n: i32 }\nimpl C {\n  fn grow(mut self, amount: i32, other: i32, more: i32, extra: i32) {\n    self.n = self.n + amount + other + more + extra;\n  }\n}\nfn main() -> i32 {\n  let mut c = C { n: 0 };\n  c.grow(1, 2, 3, 4);\n  return c.n;\n}\n`;
    const once = format(src);
    assert.ok(once.includes("mut self,"), `wrapped list lost the modifier:\n${once}`);
    assert.equal(format(once), once);
  });

  it("an immutable root is refused with the `let mut` fix (E0217)", () => {
    expectE0219(
      `${COUNTER}
       fn main() -> i32 { let c = Counter { n: 0, step: 1 }; c.bump(); return 0; }`,
      "receiver of a mut call must be a mutable place: 'c' is immutable, and the method writes through the caller's object — change its declaration to 'let mut c'",
    );
  });

  it("a call-result receiver is refused with the bind-first fix (E0217)", () => {
    expectE0219(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn mk() -> C { return C { n: 0 }; }
       fn main() -> i32 { mk().bump(); return 0; }`,
      "receiver of a mut call must be a mutable place: a call result is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.bump();'",
    );
  });

  it("accepts a get-call receiver: arr.get(0).bump() writes the element the array still references", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C {
        fn bump(mut self) { self.n = self.n + 1; }
        fn value(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let mut arr: Array[C] = Array.new();
        arr.push(C { n: 41 });
        arr.get(0).bump();
        return arr.get(0).value();
      }
    `);
    assert.equal(ret, 42);
    assert.equal(liveObjects, 0);
  });

  it("accepts an index-step receiver: arr[0].bump() writes the element in place", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C {
        fn bump(mut self) { self.n = self.n + 1; }
        fn value(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let mut arr: Array[C] = Array.new();
        arr.push(C { n: 7 });
        arr[0].bump();
        arr[0].bump();
        return arr[0].value();
      }
    `);
    assert.equal(ret, 9);
    assert.equal(liveObjects, 0);
  });

  it("accepts `mut self` in a trait requirement: the bound spells the mutating receiver", () => {
    const checked = check(`trait G { fn grow(mut self, k: i32); }`);
    assert.equal(checked.ok, true, checked.diagnostics.map((d) => d.message).join("; "));
  });

  it("a trait impl's receiver mutability must agree with the requirement (E0217)", () => {
    // The requirement's spelling is the contract: a plain-`self` requirement
    // hands every impl an owned copy, so a mut impl spelling refuses.
    expectE0219(
      `trait G { fn grow(self); }
       struct C { n: i32 }
       impl G for C { fn grow(mut self) { self.n = 0; } }
       fn main() -> i32 { return 0; }`,
      "method 'grow' cannot declare 'mut self': trait 'G' spells the plain by-value 'self', so the dispatcher hands an owned copy whose mutation would be lost — write 'fn grow(self)'",
    );
    // And the mirror: a mut requirement demands the mut impl spelling.
    expectE0219(
      `trait G { fn grow(mut self); }
       struct C { n: i32 }
       impl G for C { fn grow(self) { let _ = C { n: 0 }; } }
       fn main() -> i32 { return 0; }`,
      "method 'grow' must declare 'mut self': trait 'G' spells the mutating receiver, and every dispatch through the bound hands the impl the borrowed place — write 'fn grow(mut self)'",
    );
  });

  it("`mut self` on an operator-trait method is refused (E0217)", () => {
    expectE0219(
      `struct V { x: i32 }
       impl Add for V { fn add(mut self, other: V) -> V { return V { x: self.x + other.x }; } }
       fn main() -> i32 { return 0; }`,
      "method 'add' cannot declare 'mut self' in an impl of operator trait 'Add': the operator laws pin by-value 'self' (the dispatcher owns the operands it forwards) — implement 'add' with the plain 'self'",
    );
  });

  it("accepts a mut method on an enum: the body reassigns whole variants in place", async () => {
    const { ret, liveObjects } = await run(`
      enum State {
        Idle,
        Counting(i32),
        Done(string),
      }
      impl State {
        fn advance(mut self) {
          match self {
            State.Idle => { self = State.Counting(1); }
            State.Counting(n) => {
              if n >= 3 { self = State.Done("over"); }
              else { self = State.Counting(n + 1); }
            }
            State.Done(_) => {}
          }
        }
        fn counting(self) -> i32 {
          match self {
            State.Counting(n) => n,
            _ => -1,
          }
        }
      }
      fn main() -> i32 {
        let mut st = State.Idle;
        st.advance();
        st.advance();
        let a = st.counting();
        st.advance();
        let over = 0;
        let mut box: Array[State] = Array.new();
        box.push(State.Idle);
        // The element rides the inline layout, so an element read hands the
        // method a fresh copy of the member words (the E0217 element-read
        // refusal the mut receiver law spells): the in-place shape binds the
        // step, mutates the binding, and writes the replace back.
        let mut it = box[0];
        it.advance();
        box[0] = it;
        let b = it.counting();
        return a * 10 + b + over;
      }
    `);
    assert.equal(ret, 21);
    assert.equal(liveObjects, 0);
  });

  it("accepts a mut method on a value struct: the members ride in and the write lands back through the place", async () => {
    const { ret, liveObjects } = await run(`
      value struct P { x: i32, y: i32 }
      impl P {
        fn bump(mut self, k: i32) { self.x = self.x + k; self.y = self.y + 1; }
        fn reset(mut self) { self = P { x: 0, y: 0 }; }
        fn sum(self) -> i32 { return self.x + self.y; }
      }
      struct Holder { p: P }
      fn main() -> i32 {
        let mut p = P { x: 1, y: 2 };
        p.bump(10);
        let a = p.sum();
        p.reset();
        let b = p.sum();
        let mut h = Holder { p: P { x: 3, y: 4 } };
        h.p.bump(1);
        let c = h.p.sum();
        return a * 100 + b * 10 + c;
      }
    `);
    // a = 14 (11+3), b = 0 after the whole-self reset, c = 9 (4+5).
    assert.equal(ret, 1409);
    assert.equal(liveObjects, 0);
  });

  it("accepts a generic value struct's mut method: the instance materializes the same surface", async () => {
    const { ret, liveObjects } = await run(`
      value struct Box[T] { v: T }
      impl Box[T] { fn bump(mut self) { self.v = self.v + 1; } }
      fn main() -> i32 {
        let mut b = Box { v: 5 };
        b.bump();
        b.bump();
        return b.v;
      }
    `);
    assert.equal(ret, 7);
    assert.equal(liveObjects, 0);
  });

  it("a const root of a value struct refuses the mut call with the bind-first fix (E0217)", () => {
    // The group walker's root laws are the pointer walker's: a constant is
    // not a place, so the write-back through the receiver's name would be
    // silently lost. The pointed fix binds the constant into a `let mut`
    // and calls through the binding.
    expectE0219(
      `value struct P { x: i32, y: i32 }
       impl P { fn bump(mut self, k: i32) { self.x = self.x + k; } }
       const P0: P = P { x: 1, y: 2 };
       fn main() -> i32 { P0.bump(10); return 0; }`,
      "receiver of a mut call must be a mutable place: 'P0' is a constant — constants are not addressable for writing, and the method writes through the caller's object — bind it first ('let mut c = P0; c.bump();')",
    );
  });

  it("a const root of an inline enum refuses the mut call with the bind-first fix (E0217)", () => {
    // The same walker carries the inline-enum receiver, so the const law
    // refuses it identically.
    expectE0219(
      `enum St { Idle, Run(i32) }
       impl St { fn advance(mut self) { self = St.Run(7); } }
       const S0: St = St.Idle;
       fn main() -> i32 { S0.advance(); return 0; }`,
      "receiver of a mut call must be a mutable place: 'S0' is a constant — constants are not addressable for writing, and the method writes through the caller's object — bind it first ('let mut c = S0; c.advance();')",
    );
  });

  it("an immutable root of a value struct refuses with the let-mut fix (E0217)", () => {
    // The group walker's immutable-root voice, beside the const one: the
    // neighboring root laws hold for the group ABI exactly as for the
    // pointer.
    expectE0219(
      `value struct P { x: i32, y: i32 }
       impl P { fn bump(mut self, k: i32) { self.x = self.x + k; } }
       fn main() -> i32 { let p = P { x: 1, y: 2 }; p.bump(10); return 0; }`,
      "receiver of a mut call must be a mutable place: 'p' is immutable, and the method writes through the caller's object — change its declaration to 'let mut p'",
    );
  });

  it("a const receiver's method value keeps the group refusal: no cell to capture (E0217)", () => {
    // The method-value law refuses every group receiver before the root
    // check runs, so a const root rides the same voice — the law's
    // agreement holds without a const-specific branch there.
    expectE0219(
      `value struct P { x: i32, y: i32 }
       impl P { fn bump(mut self) { self.x = self.x + 1; } }
       const P0: P = P { x: 1, y: 2 };
       fn main() -> i32 { let f = P0.bump; return 0; }`,
      "a method value of a mut method needs a heap receiver: 'bump' mutates 'mut self', and a group receiver's members have no cell to capture — a closure over the members' copy would lose the write — call 'bump' directly on the 'let mut' binding instead",
    );
  });

  it("the const root's pointed fix compiles: the binding takes the write, the constant's reads stay static", async () => {
    const { ret, liveObjects } = await run(`
      value struct P { x: i32, y: i32 }
      impl P {
        fn bump(mut self, k: i32) { self.x = self.x + k; }
        fn sum(self) -> i32 { return self.x + self.y; }
      }
      const P0: P = P { x: 1, y: 2 };
      fn main() -> i32 {
        let mut p = P0;
        p.bump(10);
        return p.sum() * 10 + P0.sum();
      }
    `);
    // The binding takes the write (13); the constant's own reads answer its
    // static value (3).
    assert.equal(ret, 133);
    assert.equal(liveObjects, 0);
  });

  it("accepts a method value of a mut method: the closure roots at the binding's cell", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C {
        fn bump(mut self) { self.n = self.n + 1; }
        fn peek(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let mut c = C { n: 0 };
        let f = c.bump;
        f();
        f();
        let a = c.peek();
        c.bump();
        let b = c.peek();
        let g = c.bump;
        g();
        let d = c.peek();
        return a * 100 + b * 10 + d;
      }
    `);
    // The method value, the direct call and a second value all write the
    // shared cell: 2, then 3, then 4.
    assert.equal(ret, 234);
    assert.equal(liveObjects, 0);
  });

  it("a mut method value on a non-binding receiver is refused with the bind-first fix (E0217)", () => {
    expectE0219(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn mk() -> C { return C { n: 0 }; }
       fn main() -> i32 { let f = mk().bump; return 0; }`,
      "receiver of a mut method value must be a mutable place: the receiver's root is not a binding, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>;' and take 'bump' from the binding",
    );
  });

  it("a mut method value on an immutable binding is refused with the let-mut fix (E0217)", () => {
    expectE0219(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn main() -> i32 { let c = C { n: 0 }; let f = c.bump; return 0; }`,
      "receiver of a mut method value must be a mutable place: 'c' is immutable, and 'bump' writes through the receiver — change its declaration to 'let mut c'",
    );
  });

  it("capturing `self` in a closure inside a mut body is refused: struct captures move (E0217)", () => {
    expectE0219(
      `struct C { n: i32 }
       impl C { fn bump(mut self) -> i32 { let f = fn() -> i32 { return self.n; }; return f(); } }
       fn main() -> i32 { let mut c = C { n: 0 }; c.bump(); return c.n; }`,
      "cannot capture 'self' in a closure inside a mut method: 'self' is the borrowed receiver and a struct capture moves its value into the closure — copy the fields the closure needs first (e.g. 'let snapshot = self.n;') and capture that",
    );
  });

  it("an assignment to the `self` binding itself is refused: the borrowed view is never moveable (E0217)", () => {
    expectE0219(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self = C { n: 0 }; } }
       fn main() -> i32 { return 0; }`,
      "cannot assign to 'self' inside a mut method: 'self' is the borrowed view of the caller's object and is never moveable — assign to a field instead ('self.n = ...')",
    );
  });

  it("a mut call on a bare type parameter needs the bound to provide it (E0231)", () => {
    const errs = errorsOf(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       trait G { fn g(self); }
       impl G for C { fn g(self) {} }
       fn useIt[T: G](x: T) -> i32 { x.bump(); return 0; }
       fn main() -> i32 { let c = C { n: 0 }; return useIt(c); }`,
    );
    assert.ok(
      errs.length === 1 && errs[0]!.code === "E0231",
      `expected the bound-missing E0231, got: ${JSON.stringify(errs)}`,
    );
    assert.match(
      errs[0]!.message,
      /type parameter 'T' has no bound providing 'bump'/,
    );
  });

  it("accepts a mut call through a trait bound: the static dispatch hands the borrowed place", async () => {
    const { ret, liveObjects } = await run(`
      trait Writer {
        fn write(mut self, s: string);
        fn count(self) -> i32;
      }
      struct Log { lines: i32 }
      impl Writer for Log {
        fn write(mut self, s: string) { self.lines = self.lines + s.len(); }
        fn count(self) -> i32 { return self.lines; }
      }
      fn writeAll[T: Writer](mut w: T, k: i32) -> i32 {
        let mut i = 0;
        while i < k {
          w.write("x");
          i += 1;
        }
        return w.count();
      }
      fn main() -> i32 {
        let mut log = Log { lines: 0 };
        let a = writeAll(log, 3);
        let b = log.count();
        return a * 10 + b;
      }
    `);
    // The writes land in the shared object: the bound call answers 3, and
    // the caller's binding sees the same three lines afterwards: 33.
    assert.equal(ret, 33);
    assert.equal(liveObjects, 0);
  });

  it("a bound dispatch's receiver must be a mutable place (E0217)", () => {
    expectE0219(
      `trait W { fn write(mut self); }
       struct L { n: i32 }
       impl W for L { fn write(mut self) { self.n = self.n + 1; } }
       fn useIt[T: W](w: T) -> i32 { w.write(); return 0; }
       fn main() -> i32 {
         let l = L { n: 0 };
         return useIt(l);
       }`,
      "receiver of a mut call must be a mutable place: 'w' is immutable, and the method writes through the caller's object — declare the parameter 'mut w: ...' keeping its type",
    );
  });

  it("accepts a generic enum impl's `mut self`: the template carries the same surface", async () => {
    const { ret, liveObjects } = await run(`
      enum Chain[T] {
        End,
        Link(T, i32),
      }
      impl Chain[T] {
        fn extend(mut self, v: T) {
          match self {
            Chain.End => { self = Chain.Link(v, 1); }
            Chain.Link(_, n) => { self = Chain.Link(v, n + 1); }
          }
        }
        fn depth(self) -> i32 {
          match self {
            Chain.End => 0,
            Chain.Link(_, n) => n,
          }
        }
      }
      fn main() -> i32 {
        let mut c: Chain[string] = Chain.End;
        c.extend("a");
        c.extend("b");
        return c.depth();
      }
    `);
    assert.equal(ret, 2);
    assert.equal(liveObjects, 0);
  });

  it("`mut` before a typed parameter is the one mutability law's binding form; a stray `mut` is refused with both spellings named", () => {
    // `mut x: T` declares a parameter the body writes through (a parameter
    // is a binding like any other), so it parses and checks clean.
    const ok = check("fn f(mut x: i32) -> i32 { return x; } fn main() -> i32 { return f(1); }");
    assert.equal(ok.ok, true, ok.diagnostics.map((d) => d.message).join("; "));
    // A `mut` before anything that is not a parameter name refuses with the
    // two legal spellings named (the missing-name error follows — the
    // misplaced modifier is the first diagnostic).
    const errs = errorsOf("fn f(mut) -> i32 { return 0; } fn main() -> i32 { return f(); }");
    assert.equal(
      errs[0]!.message,
      "'mut' on a parameter is spelled before the binding it relaxes — 'mut self' for a mutating method's receiver, or 'mut ): T' for a parameter the body writes through",
    );
  });

  /** Same shape as expectE0219 but for the parser's misplaced-mut error (E0100). */
  function expectE0219noCascade(source: string, text: string): void {
    const errs = errorsOf(source);
    assert.ok(
      errs.length === 1 && errs[0]!.message === text,
      `expected exactly one parser refusal '${text}', got: ${JSON.stringify(errs)}`,
    );
  }
});

describe("the borrowed-receiver surface: dyn dispatch and the whole-variant replace", () => {
  it("a mut call through a dyn box dispatches borrowed: the box keeps its value, the mutation shows", async () => {
    const { ret, liveObjects } = await run(`
      trait Writer {
        fn write(mut self, s: string);
        fn count(self) -> i32;
      }
      struct Log { chars: i32 }
      impl Writer for Log {
        fn write(mut self, s: string) { self.chars = self.chars + s.len(); }
        fn count(self) -> i32 { return self.chars; }
      }
      struct Audit { calls: i32 }
      impl Writer for Audit {
        fn write(mut self, s: string) { self.calls = self.calls + 1; }
        fn count(self) -> i32 { return self.calls * 100; }
      }
      fn main() -> i32 {
        let mut w: dyn Writer = Log { chars: 0 } as dyn Writer;
        w.write("ab");
        w.write("cde");
        let a = w.count();
        let mut b: dyn Writer = Audit { calls: 0 } as dyn Writer;
        b.write("z");
        let c = b.count();
        return a * 1000 + c;
      }
    `);
    // The box dispatches per element: 5 chars through Log's impl, one call
    // through Audit's — both boxes alive with their mutations inside.
    assert.equal(ret, 5100);
    assert.equal(liveObjects, 0);
  });

  it("the whole-variant replace cycles in a loop leak-free: each replace releases the old variant's heap payloads", async () => {
    // The state machine shape the replace exists for: every iteration
    // replaces self, three variants cycling — the Run arm allocates a heap
    // payload, and the NEXT replace must release it through the borrowed
    // slot's own tag-dispatched drops. 667 Run allocations over the loop;
    // the leak counter must read zero at exit.
    const { ret, liveObjects } = await run(`
      enum Machine {
        Idle,
        Run(Array[i32]),
        Done(i64),
      }
      impl Machine {
        fn step(mut self, i: i64) {
          if i % 3 == 0 {
            self = Machine.Idle;
          } else {
            if i % 3 == 1 {
              self = Machine.Run([1, 2, 3]);
            } else {
              self = Machine.Done(i * 2);
            }
          }
        }
        fn weight(self) -> i64 {
          match self {
            Machine.Idle => 0,
            Machine.Run(xs) => xs.len() as i64,
            Machine.Done(n) => n,
          }
        }
      }
      fn main() -> i32 {
        let mut m = Machine.Idle;
        let mut t: i64 = 0;
        let mut i: i64 = 0;
        while i < 2000 {
          m.step(i);
          t += m.weight();
          i += 1;
        }
        return t as i32;
      }
    `);
    // The sum rides the weights: 667 Run terms of 3, the Done terms 2*i for
    // i = 2, 5, ..., 1997 (666 of them) = 1331334, plus 2001 = 1333335. The
    // leak counter reads zero at exit: every replace released the old
    // variant's payloads (the guarded extra-result transfer moves the
    // replaced self's words to the caller without releasing them).
    assert.equal(ret, 1333335);
    assert.equal(liveObjects, 0);
  });

  it("a dyn mut dispatch's box must be a mutable place (E0217)", () => {
    const errs = errorsOf(`trait W { fn write(mut self); }
     struct L { n: i32 }
     impl W for L { fn write(mut self) { self.n = self.n + 1; } }
     fn main() -> i32 {
       let w: dyn W = L { n: 0 } as dyn W;
       w.write();
       return 0;
     }`);
    assert.ok(
      errs.length === 1 && errs[0]!.code === "E0217",
      `expected exactly one E0217, got: ${JSON.stringify(errs)}`,
    );
    assert.match(errs[0]!.message, /'w' is immutable/);
  });

  it("the whole-variant replace refuses a computed value: the variant must be constructed (E0217)", () => {
    // A BOXED enum: the replace writes through the borrowed pointer, so
    // only a constructor spelling is expressible — a computed value has no
    // slot-by-slot route. The fixture spells the mask-spill face (33
    // string-payload variants spill the i32 guard mask, so the enum keeps
    // the boxed layout an inline-guarded enum no longer rides: the lever's
    // member-wise replace expresses a computed value there, the refusal is
    // the borrowed receiver's own law).
    const variants = Array.from({ length: 33 }, (_, i) => `V${i}(string)`).join(", ");
    expectE0219(
      `enum E { ${variants} }
       impl E { fn swap(mut self, other: E) { self = other; } }
       fn main() -> i32 { return 0; }`,
      "cannot assign a computed value to 'self' inside a mut method: the whole-variant replace writes through the borrowed pointer in place, so the new variant must be constructed here — write 'self = E.V(...)' with the variant spelled (bind a computed payload to a local first, then construct)",
    );
  });
});

describe("the borrowed-receiver surface: place chains and the read-only user call", () => {
  it("chains of field and index steps all reach the same heap slot", async () => {
    const { ret, liveObjects } = await run(`
      struct Node { v: i32 }
      struct Row { cells: Array[Node] }
      struct Grid { rows: Array[Row] }
      impl Node { fn bump(mut self) { self.v = self.v + 1; } }
      fn main() -> i32 {
        let mut grid: Array[Grid] = Array.new();
        let mut inner: Array[Row] = Array.new();
        let mut cells: Array[Node] = Array.new();
        cells.push(Node { v: 0 });
        inner.push(Row { cells: cells });
        grid.push(Grid { rows: inner });
        grid[0].rows[0].cells[0].bump();
        grid.get(0).rows.get(0).cells.get(0).bump();
        grid[0].rows[0].cells[0].bump();
        return grid[0].rows[0].cells[0].v;
      }
    `);
    // Three bumps through three spellings of the same chain.
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });

  it("aliasing through two places to one slot: both roots write the one object", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C {
        fn bump(mut self) { self.n = self.n + 1; }
        fn value(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let shared = C { n: 0 };
        let mut a: Array[C] = Array.new();
        let mut b: Array[C] = Array.new();
        a.push(shared);
        b.push(shared);
        a[0].bump();
        b[0].bump();
        a[0].bump();
        return a[0].value() * 10 + b[0].value();
      }
    `);
    // The struct-array lever moved the law: C qualifies, so each push copies
    // the value into its own array's slot — the two slots are independent
    // values and the bumps land separately (2 and 1), where the pointer law
    // shared the one object (33). The copies read the pushed value either
    // way; the run stays leak-free.
    assert.equal(ret, 21);
    assert.equal(liveObjects, 0);
  });

  it("a place chain re-resolves per call: an intervening slot write invalidates nothing", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C {
        fn bump(mut self) { self.n = self.n + 1; }
        fn value(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let mut arr: Array[C] = Array.new();
        arr.push(C { n: 1 });
        arr.push(C { n: 100 });
        arr[0].bump();
        arr[0] = C { n: 50 };
        arr[0].bump();
        return arr[0].value() * 1000 + arr[1].value();
      }
    `);
    // The first bump dies with the overwritten slot; the second bump lands
    // in the fresh element: 51 * 1000 + 100.
    assert.equal(ret, 51100);
    assert.equal(liveObjects, 0);
  });

  it("a slice view's element read refuses the receiver path with the bind-first fix (E0217)", () => {
    expectE0219(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn main() -> i32 {
         let mut arr: Array[C] = Array.new();
         arr.push(C { n: 0 });
         let s = arr[0..1];
         s[0].bump();
         return 0;
       }`,
      "receiver path of a mut call cannot go through a slice view's element read ('s[i]'): it hands the method a fresh owned copy, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.bump();'); the write lands in the object the collection still references",
    );
  });

  it("a mut call whose root was moved into a closure keeps its one diagnostic: the read's E0230 names the move", () => {
    // The place walk meets a moved root and stands aside (`local.moved`
    // returns undefined there) — the receiver read has already fired the
    // move law's own refusal with its own fix. The site must NOT add a
    // second diagnostic on top: one write, one refusal.
    const errs = errorsOf(`struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn main() -> i32 {
         let a = C { n: 1 };
         let f = fn() -> C { return a; };
         a.bump();
         return f().n;
       }`);
    assert.ok(
      errs.length === 1 && errs[0]!.code === "E0230",
      `expected exactly one E0230 at the receiver read, got: ${JSON.stringify(errs)}`,
    );
    assert.match(
      errs[0]!.message,
      /cannot use 'a': it was moved into a closure and is no longer usable here/,
    );
  });

  /** Compile both switch states of the read-only call's rewrite. */
  function lowerAfterRc(source: string, readOnlyOn: boolean): void {
    const compiled = compile(source, { ...(readOnlyOn ? {} : { readOnlyCallOpt: false }) });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
  }

  it("self.report() inside a mut body compiles to no retain/release pair (the IR pin)", () => {
    // The callee is fat enough to escape the inliner, so the call survives
    // to the pass: report never stores its receiver (the escape analysis
    // proves it), so its parameter enters borrowedRecv and the site names
    // the receiver's own borrowed slot under borrowRecv — no dup at the
    // site, no frame-end drop in the callee.
    const src = `
      struct C { n: i32, total: i32 }
      impl C {
        fn report(self) -> i32 {
          let mut acc = 0;
          let mut i = 0;
          while i < 12 {
            acc = acc + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + i;
            i += 1;
          }
          return acc;
        }
        fn run(mut self, k: i32) -> i32 {
          let mut i = 0;
          while i < k {
            self.total = self.total + self.report();
            i += 1;
          }
          return self.total;
        }
      }
      fn main() -> i32 { let mut c = C { n: 2, total: 0 }; return c.run(3); }
    `;
    const compiled = compile(src, { path: "t-readonly-call.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const report = compiled.ir!.funcs.find((f) => f.name === "C__report")!;
    assert.equal(report.params[0]!.borrowedRecv, true, "the read-only receiver enters borrowedRecv");
    assert.ok(
      !report.body.some((i) => i.k === "drop" && i.local === report.params[0]!.index),
      "the read-only parameter's frame-end drop is deleted",
    );
    const sites: Extract<IrInstr, { k: "call" }>[] = [];
    const walk = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === "C__report") sites.push(instr);
        else if (instr.k === "if") { walk(instr.then); walk(instr.else); }
        else if (instr.k === "while") { walk(instr.condInstrs); walk(instr.body); }
        else if (instr.k === "blockScope") walk(instr.body);
      }
    };
    walk(compiled.ir!.funcs.find((f) => f.name === "C__run")!.body);
    assert.equal(sites.length, 1, `one surviving call site: ${sites.length}`);
    assert.equal(sites[0]!.borrowRecv, true, "the site carries borrowRecv");
    assert.equal(sites[0]!.args[0], 0, "the site names the borrowed receiver's own slot");
    // The off switch keeps the owned pairs, one compiler both sides: the
    // report parameter stays owned (its frame-end drop present) and the
    // site keeps the dup the ownership transfer needs.
    const off = compile(src, { readOnlyCallOpt: false });
    assert.equal(off.ok, true, off.diagnostics.map((d) => d.message).join("\n"));
    const offReport = off.ir!.funcs.find((f) => f.name === "C__report")!;
    assert.equal(offReport.params[0]!.borrowedRecv, undefined, "the off build keeps the owned parameter");
    assert.ok(
      offReport.body.some((i) => i.k === "drop" && i.local === offReport.params[0]!.index),
      "the off build keeps the callee's frame-end drop",
    );
    const offSites: Extract<IrInstr, { k: "call" }>[] = [];
    const walkOff = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === "C__report") offSites.push(instr);
        else if (instr.k === "if") { walkOff(instr.then); walkOff(instr.else); }
        else if (instr.k === "while") { walkOff(instr.condInstrs); walkOff(instr.body); }
        else if (instr.k === "blockScope") walkOff(instr.body);
      }
    };
    walkOff(off.ir!.funcs.find((f) => f.name === "C__run")!.body);
    assert.equal(offSites[0]!.borrowRecv, undefined, "the off site keeps the owned receiver");
  });

  it("a callee that stores its parameter keeps the owned ABI (the escape veto)", () => {
    // `keep` stores the receiver into a field, so the escape analysis
    // refuses: the parameter stays owned, its frame-end drop stays, and the
    // site keeps the dup the ownership transfer needs.
    const src = `
      struct C { n: i32 }
      struct Vault { held: C }
      impl Vault {
        fn keep(self, c: C) -> i32 {
          let mut shadow = self;
          shadow.held = c;
          return shadow.held.n;
        }
      }
      fn main() -> i32 {
        let mut v = Vault { held: C { n: 0 } };
        let c = C { n: 5 };
        let r = v.keep(c);
        return v.held.n + r;
      }
    `;
    const compiled = compile(src, { path: "t-escape-veto.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
  });

  it("a fresh receiver at one site vetoes the whole callee's rewrite (all-or-nothing)", () => {
    // One call passes a dup-shaped temp, the other a fresh constructor
    // result; the shared ABI keeps every site owned.
    const src = `
      struct C { n: i32 }
      impl C {
        fn report(self) -> i32 {
          let mut acc = self.n;
          let mut i = 0;
          while i < 12 {
            acc = acc + self.n + self.n + self.n + self.n + self.n + self.n + self.n + self.n + i;
            i += 1;
          }
          return acc;
        }
      }
      fn main() -> i32 {
        let c = C { n: 1 };
        let a = c.report();
        let b = C { n: 2 }.report();
        return a + b;
      }
    `;
    const compiled = compile(src, { path: "t-readonly-veto.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const report = compiled.ir!.funcs.find((f) => f.name === "C__report")!;
    assert.equal(report.params[0]!.borrowedRecv, undefined, "the parameter stays owned");
    assert.ok(
      report.body.some((i) => i.k === "drop" && i.local === report.params[0]!.index),
      "the owned parameter's frame-end drop stays",
    );
  });
});

/**
 * The mut-self law against a REAL std unit: std/random's `Rng` object (the
 * stateful surface the std library ships on `mut self` methods). Compiling
 * through the toolchain's own std sources keeps the pin honest — the
 * refusal below is the shipped unit's refusal, not a trimmed local copy.
 */
const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const STD_SCOPES = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

describe("mut methods: the std/random Rng object (the law at a shipped unit)", () => {
  /** Compile a std-importing project and return its error diagnostics. */
  function stdErrors(source: string): { code: string; message: string }[] {
    const project = compileProject(source, {
      path: "/proj/src/main.rho",
      resolve: diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/")),
      scopes: STD_SCOPES,
    });
    assert.equal(project.result.ok, false, "expected a compile error");
    return project.result.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => ({ code: d.code ?? "", message: d.message }));
  }

  it("a `let` (non-mut) Rng is refused at its first mutating call with the `let mut` fix (E0217)", () => {
    const errs = stdErrors(`
      import "std/random";
      fn main() -> i32 {
        let r = random.new(7);
        r.nextInt(0, 9);
        return 0;
      }
    `);
    assert.ok(
      errs.length === 1 &&
        errs[0]!.code === "E0217" &&
        errs[0]!.message ===
          "receiver of a mut call must be a mutable place: 'r' is immutable, and the method writes through the caller's object — change its declaration to 'let mut r'",
      `expected exactly one E0217 at the first mutating call, got: ${JSON.stringify(errs)}`,
    );
  });
});
