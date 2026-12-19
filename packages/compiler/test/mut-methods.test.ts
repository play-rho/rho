import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, compile, compileProject, format, lowerModule, insertRc, verifyRcBalance, instantiateRho } from "../src/index.js";
import type { IrModule } from "../src/ir.js";

/**
 * The mut-self lane's pins: a mut method (`fn bump(mut self)`) hands the
 * callee a BORROWED view of the caller's object — no retain at the site, no
 * drop in the callee, the caller's binding fully usable after the call — and
 * refuses every carrier the design reserves under E0218, one diagnostic per
 * site. The IR-level pins hold the lowering to its two-fewer-RC-ops law.
 */

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/** Assert the ONLY error is an E0218 whose message is exactly `text`. */
function expectE0218(source: string, text: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === "E0218" && errs[0]!.message === text,
    `expected exactly one E0218 '${text}', got: ${JSON.stringify(errs)}`,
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

  it("the borrowed-receiver RC law is observable: weak_upgrade during the call sees the object, and nothing drops twice", async () => {
    const { ret, liveObjects } = await run(`
      struct C { n: i32 }
      impl C { fn bump(mut self) -> i32 { self.n = self.n + 1; return self.n; } }
      fn main() -> i32 {
        let mut c = C { n: 0 };
        let w = weak_new(c);
        let r = c.bump();
        let up = weak_upgrade(w);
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
    const after = structuredClone(ir);
    insertRc(after);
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
    // the loadLocal flag's name since the slices lane's IR rename), not an
    // ordinary one (which rc-insert would turn into a dup), and the call
    // carries borrowRecv with the borrowed temp as its first argument.
    const pre = lowerModule(checked);
    insertRc(pre);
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
    const ir = lowerModule(checked);
    insertRc(ir);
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

describe("mut methods: the formatter and the E0218 refusal family", () => {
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

  it("an immutable root is refused with the `let mut` fix (E0218)", () => {
    expectE0218(
      `${COUNTER}
       fn main() -> i32 { let c = Counter { n: 0, step: 1 }; c.bump(); return 0; }`,
      "receiver of a mut call must be a mutable place: 'c' is immutable, and the method writes through the caller's object — change its declaration to 'let mut c'",
    );
  });

  it("a call-result receiver is refused with the bind-first fix (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn mk() -> C { return C { n: 0 }; }
       fn main() -> i32 { mk().bump(); return 0; }`,
      "receiver of a mut call must be a mutable place: a call result is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.bump();'",
    );
  });

  it("a method-call step in the receiver path is refused with the aliasing workaround (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn main() -> i32 {
         let mut arr: Array[C] = Array.new();
         arr.push(C { n: 0 });
         arr.get(0).bump();
         return 0;
       }`,
      "receiver path of a mut call cannot go through a call or index step: a receiver read through a method call hands the method a fresh owned copy, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.bump();'); the write lands in the object the collection still references",
    );
  });

  it("an index step in the receiver path is refused (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn main() -> i32 {
         let mut arr: Array[C] = Array.new();
         arr.push(C { n: 0 });
         arr[0].bump();
         return 0;
       }`,
      "receiver path of a mut call cannot go through a call or index step: an element read ('a[i]') hands the method a fresh owned copy, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.bump();'); the write lands in the object the collection still references",
    );
  });

  it("`mut self` in a trait requirement is refused (E0218)", () => {
    expectE0218(
      "trait G { fn grow(mut self); }",
      "trait method 'grow' cannot declare 'mut self': trait requirements cannot spell receiver mutability — declare 'fn grow(self)' in the trait; a mutating method belongs to an inherent impl",
    );
  });

  it("`mut self` in a trait impl is refused (E0218)", () => {
    expectE0218(
      `trait G { fn grow(self); }
       struct C { n: i32 }
       impl G for C { fn grow(mut self) { self.n = 0; } }
       fn main() -> i32 { return 0; }`,
      "method 'grow' cannot declare 'mut self' in a trait impl: trait requirements cannot spell receiver mutability (and the dyn path's by-value payload forwarding has no borrowed slot) — declare 'fn grow(self)' in the impl, or move the mutating method into an inherent 'impl C'",
    );
  });

  it("`mut self` on an operator-trait method is refused (E0218)", () => {
    expectE0218(
      `struct V { x: i32 }
       impl Add for V { fn add(mut self, other: V) -> V { return V { x: self.x + other.x }; } }
       fn main() -> i32 { return 0; }`,
      "method 'add' cannot declare 'mut self' in an impl of operator trait 'Add': the operator laws pin by-value 'self' (the dispatcher owns the operands it forwards) — implement 'add' with the plain 'self'",
    );
  });

  it("a mut method on an enum is refused (E0218)", () => {
    expectE0218(
      `enum E { A(i32) }
       impl E { fn bump(mut self) { } }
       fn main() -> i32 { return 0; }`,
      "method 'bump' cannot declare 'mut self' on enum 'E': an enum's payload cannot be rewritten in place — match on 'E' and rebuild the variant instead",
    );
  });

  it("a mut method on a value struct is refused: the receiver rides the pointer ABI (E0218)", () => {
    expectE0218(
      `value struct P { x: i32 }
       impl P { fn bump(mut self) { } }
       fn main() -> i32 { return 0; }`,
      "method 'bump' cannot declare 'mut self' on value struct 'P': the borrowed-receiver convention rides the pointer ABI and a value struct is an inline group of scalars with no pointer — use an immutable method that returns a new value, or make 'P' a plain (heap) struct",
    );
  });

  it("a generic value struct's mut method is refused where the instance materializes (E0218)", () => {
    expectE0218(
      `value struct Box[T] { v: T }
       impl Box[T] { fn bump(mut self) { } }
       fn main() -> i32 { let mut b = Box { v: 5 }; b.bump(); return b.v; }`,
      "method 'bump' cannot declare 'mut self' on value struct 'Box[i32]': the borrowed-receiver convention rides the pointer ABI and a value struct is an inline group of scalars with no pointer — use an immutable method that returns a new value, or make 'Box[i32]' a plain (heap) struct",
    );
  });

  it("a method value of a mut method is refused: a closure over a copy loses the mutation (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       fn main() -> i32 { let mut c = C { n: 0 }; let f = c.bump; return 0; }`,
      "method values of a mut method are not supported: 'bump' mutates 'mut self', and a method value is a closure over a COPY of the receiver — the mutation would be lost — call 'bump' directly on a 'let mut' binding instead",
    );
  });

  it("capturing `self` in a closure inside a mut body is refused: struct captures move (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) -> i32 { let f = fn() -> i32 { return self.n; }; return f(); } }
       fn main() -> i32 { let mut c = C { n: 0 }; c.bump(); return c.n; }`,
      "cannot capture 'self' in a closure inside a mut method: 'self' is the borrowed receiver and a struct capture moves its value into the closure — copy the fields the closure needs first (e.g. 'let snapshot = self.n;') and capture that",
    );
  });

  it("an assignment to the `self` binding itself is refused: the borrowed view is never moveable (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self = C { n: 0 }; } }
       fn main() -> i32 { return 0; }`,
      "cannot assign to 'self' inside a mut method: 'self' is the borrowed view of the caller's object and is never moveable — assign to a field instead ('self.n = ...')",
    );
  });

  it("a mut call on a bare type parameter is refused: a bound cannot require receiver mutability (E0218)", () => {
    expectE0218(
      `struct C { n: i32 }
       impl C { fn bump(mut self) { self.n = self.n + 1; } }
       trait G { fn g(self); }
       impl G for C { fn g(self) {} }
       fn useIt[T: G](x: T) -> i32 { x.bump(); return 0; }
       fn main() -> i32 { let c = C { n: 0 }; return useIt(c); }`,
      "mut method 'bump' cannot be called on a bare type parameter: a bound cannot require receiver mutability (the static-dispatch law needs the bound to provide the method, and trait requirements cannot spell 'mut self') — bind the value to a 'let mut' and call through it",
    );
  });

  it("a generic enum impl template refuses `mut self` at the declaration (E0218)", () => {
    expectE0218(
      `enum Tree[T] { Leaf(T) }
       impl Tree[T] { fn bump(mut self) { } }
       fn main() -> i32 { return 0; }`,
      "method 'bump' cannot declare 'mut self' on enum 'Tree': an enum's payload cannot be rewritten in place — match on 'Tree' and rebuild the variant instead",
    );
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

  /** Same shape as expectE0218 but for the parser's misplaced-mut error (E0100). */
  function expectE0218noCascade(source: string, text: string): void {
    const errs = errorsOf(source);
    assert.ok(
      errs.length === 1 && errs[0]!.message === text,
      `expected exactly one parser refusal '${text}', got: ${JSON.stringify(errs)}`,
    );
  }
});

/**
 * The mut-self law against a REAL std unit: std/random's `Rng` object (the
 * stateful surface the std library ships on `mut self` methods). Compiling
 * through the toolchain's own std sources keeps the pin honest — the
 * refusal below is the shipped unit's refusal, not a trimmed local copy.
 */
const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../std");

const STD_SCOPES = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

describe("mut methods: the std/random Rng object (the law at a shipped unit)", () => {
  /** Compile a std-importing project and return its error diagnostics. */
  function stdErrors(source: string): { code: string; message: string }[] {
    const project = compileProject(source, {
      path: "/proj/src/main.rho",
      resolve: (candidate, importingFile) => {
        const rooted = candidate.startsWith("/")
          ? candidate
          : `${importingFile.slice(0, importingFile.lastIndexOf("/") + 1)}${candidate}`;
        if (!rooted.startsWith(STD_ROOT + "/")) return null;
        try {
          return readFileSync(rooted, "utf8");
        } catch {
          return null;
        }
      },
      scopes: STD_SCOPES,
    });
    assert.equal(project.result.ok, false, "expected a compile error");
    return project.result.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => ({ code: d.code ?? "", message: d.message }));
  }

  it("a `let` (non-mut) Rng is refused at its first mutating call with the `let mut` fix (E0218)", () => {
    const errs = stdErrors(`
      import "std/random";
      fn main() -> i32 {
        let r = random::new(7);
        r.nextInt(0, 9);
        return 0;
      }
    `);
    assert.ok(
      errs.length === 1 &&
        errs[0]!.code === "E0218" &&
        errs[0]!.message ===
          "receiver of a mut call must be a mutable place: 'r' is immutable, and the method writes through the caller's object — change its declaration to 'let mut r'",
      `expected exactly one E0218 at the first mutating call, got: ${JSON.stringify(errs)}`,
    );
  });
});
