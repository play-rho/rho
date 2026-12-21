import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr } from "../src/index.js";

/**
 * Escape promotion (escape.ts): a heap struct constructor whose local never
 * escapes its function — every write is the constructor's own binding, every
 * other mention a field-access base — dissolves into plain frame slots: no
 * `allocStruct`, no whole-object `drop`, no RC traffic on the container, the
 * fields becoming ordinary locals whose reads, overwrites and scope-end
 * releases ride the standard RC discipline. These tests pin both halves of
 * the contract:
 *
 *  - the promoted shapes: the allocation is gone from the final IR (a zero
 *    `allocStruct` count in the owning function is the pin), including the
 *    loop-carried reassignment form and heap-typed fields;
 *  - the refusals: every escaping use — a return, a collection store, a
 *    closure capture, a whole-value copy, a mut-method receiver (direct or
 *    through a borrowed field read), a user `Drop` hook, a weak field, a
 *    group-typed field, a branch-select merge — keeps today's heap path,
 *    so a future widening cannot silently weaken the law;
 *  - the run law: every promoted program answers the same values leak-free
 *    (`__rho_live_objects() == 0`), and the promoted death points (scope
 *    end, `break`, `continue`, field overwrite) release exactly what the
 *    object's own `rho_drop` used to.
 */

/** Per-instruction-kind counts over one function's body, nested flow included. */
function kindCounts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): Record<string, number> {
  const fn = ir.funcs.find((f) => f.name === funcName);
  assert.ok(fn, `function ${funcName} missing`);
  const counts: Record<string, number> = {};
  const walk = (instrs: IrInstr[]): void => {
    for (const instr of instrs) {
      counts[instr.k] = (counts[instr.k] ?? 0) + 1;
      if (instr.k === "if") {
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
  walk(fn.body);
  return counts;
}

/** Every `allocStruct` in the named function's body, nested flow included. */
function allocCount(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): number {
  return kindCounts(ir, funcName).allocStruct ?? 0;
}

/** Compile, run main, and return its value, stdout and the leak counter. */
async function runMain(
  source: string,
): Promise<{ ret: number | bigint; out: string; liveObjects: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const captured = { text: "" };
  const instance = await instantiateRho(result.wasm.slice(), (chunk: string) => {
    captured.text += chunk;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const ret = main();
  return { ret, out: captured.text, liveObjects: live() };
}

describe("escape promotion: the promoted shapes", () => {
  it("a loop-carried churn binding dissolves: no allocation, no container drop, no field loads", () => {
    const result = compile(`
      struct Node { id: i32, weight: i32 }
      fn main() -> i32 {
        let mut acc = 0;
        let mut current = Node { id: 0, weight: 0 };
        let mut i = 1;
        while i <= 50_000 {
          current = Node { id: i, weight: i * 2 };
          acc += current.id;
          i += 1;
        }
        acc + current.weight
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // The declaration pairing and the per-iteration assignment pairing both
    // dissolved: the allocation count is zero and no whole-object drop
    // exists. The field reads ride the slots (plain loadLocal), so no
    // loadField mentions the struct at all.
    assert.equal(counts.allocStruct ?? 0, 0);
    assert.equal(counts.drop ?? 0, 0);
    assert.equal(counts.loadField ?? 0, 0);
    assert.ok(result.rcVerify?.ok);
  });

  it("a heap-field struct dissolves but the field's own release stays", () => {
    const result = compile(`
      struct Named { id: i32, name: string }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 500_000 {
          let e = Named { id: i, name: "item" };
          acc += e.id + e.name.len() as i32;
          i += 1;
        }
        acc
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // The container is gone. The `name` slot is an ordinary heap local: its
    // per-iteration death is a real release (the frame-end drop rc-insert
    // homes into the loop frame), and its read rides the borrowed-receiver
    // fold. No allocation, no dupReg'd field copy.
    assert.equal(counts.allocStruct ?? 0, 0);
    assert.equal(counts.dupReg ?? 0, 0);
    assert.ok((counts.drop ?? 0) >= 1, "the heap field slot keeps its per-iteration release");
  });

  it("a whole-field copy out of a promoted struct stays an owning read", () => {
    const result = compile(`
      struct Pair { name: string, n: i32 }
      fn main() -> i32 {
        let p = Pair { name: "abc", n: 2 };
        let mut t = 0;
        let mut i = 0;
        while i < 3 {
          let nm = p.name;
          t += nm.len() as i32 + p.n;
          i += 1;
        }
        t
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // The struct dissolved; `nm`'s read of the name slot is a genuine heap
    // read (rc-insert dups the slot and nm owns its copy), not a borrow.
    assert.equal(counts.allocStruct ?? 0, 0);
    assert.ok((counts.dup ?? 0) >= 1, "the field copy dups the slot");
    assert.ok(result.rcVerify?.ok);
  });

  it("an inlined constructor's carrier dissolves positionally", async () => {
    // The inliner rewrites an inlined callee's `return structValue` into a
    // store into a carrier whose allocation sits INSIDE the synthesized
    // blockScope while the carrier's own declaration sits before it. The
    // field slots must mirror the carrier's mentions position-for-position
    // — slots declared at the allocation would home in the block's frame
    // and die at its end, before the outer reads. This shape is the
    // struct-update lowering (`Spec { prec: 3, ..defaults() }` with the
    // callee inlined): the balance verifier is the tripwire, the run answers
    // the field-wise copy law.
    const source = `
      struct Spec { prec: i32, width: i32, name: string }
      fn defaults() -> Spec {
        Spec { prec: 2, width: 8, name: "std" }
      }
      fn main() -> i32 {
        let tuned = Spec { prec: 3, ..defaults() };
        let copied = Spec { ..tuned };
        copied.name.len() as i32 + tuned.prec + copied.width
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const value = (instance.exports["main"] as () => number | bigint)();
    assert.equal(value, 3 + 3 + 8);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("escape promotion: the refusals", () => {
  const refusalCases: { name: string; source: string; expect: Record<string, number> }[] = [
    {
      name: "a returned struct keeps the heap path",
      source: `
        struct Node { id: i32 }
        fn mk() -> Node { Node { id: 7 } }
        fn main() -> i32 { let a = mk(); a.id }
      `,
      // The inliner's carrier shape refuses in main too; both copies of the
      // constructor stay heap.
      expect: { mk: 1, main: 1 },
    },
    {
      name: "a struct stored into an array keeps the heap path",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 {
          let mut xs: Array[Node] = [];
          let mut i = 0;
          while i < 5 { xs.push(Node { id: i }); i += 1; }
          let mut t = 0;
          for node in xs { t += node.id; }
          t
        }
      `,
      expect: { main: 1 },
    },
    {
      name: "a closure-captured struct keeps the heap path",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 {
          let p = Node { id: 9 };
          let f = fn() -> i32 { p.id };
          f()
        }
      `,
      expect: { main: 1 },
    },
    {
      name: "a whole-struct copy keeps the heap path",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 { let p = Node { id: 3 }; let q = p; q.id }
      `,
      expect: { main: 1 },
    },
    {
      name: "a mut-method receiver keeps the heap path",
      source: `
        struct Counter { n: i32 }
        impl Counter {
          fn bump(mut self) { self.n += 1; }
        }
        fn main() -> i32 {
          let mut c = Counter { n: 1 };
          c.bump();
          c.n
        }
      `,
      expect: { main: 1 },
    },
    {
      name: "a mut call through a borrowed field read keeps the heap path",
      source: `
        struct Inner { n: i32 }
        impl Inner { fn bump(mut self) { self.n += 1; } }
        struct Outer { inner: Inner }
        fn main() -> i32 {
          let mut o = Outer { inner: Inner { n: 1 } };
          o.inner.bump();
          o.inner.n
        }
      `,
      // Both constructors stay: `o` refuses on the borrowed field read, the
      // inner value is born as the outer's field source (never a pairing).
      expect: { main: 2 },
    },
    {
      name: "a struct with a user Drop hook keeps the heap path",
      source: `
        struct Loud { id: i32 }
        impl Drop for Loud {
          fn drop(mut self) { println("drop \${self.id}"); }
        }
        fn main() -> i32 {
          let l = Loud { id: 5 };
          l.id
        }
      `,
      expect: { main: 1 },
    },
    {
      name: "a struct with a weak field keeps the heap path",
      source: `
        struct Inner { v: i32 }
        struct Holder { obs: Weak[Inner] }
        fn main() -> i32 {
          let inner = Inner { v: 4 };
          let h = Holder { obs: Weak.new(inner) };
          if h.obs.upgrade().isSome() { 1 } else { 0 }
        }
      `,
      expect: { main: 2 },
    },
    {
      name: "a struct with a group-typed field keeps the heap path",
      source: `
        value struct V { a: i32, b: i32 }
        struct Outer { v: V, n: i32 }
        fn main() -> i32 { let o = Outer { v: V { a: 1, b: 2 }, n: 3 }; o.n + o.v.a }
      `,
      expect: { main: 1 },
    },
    {
      name: "a branch-select merge keeps both constructors on the heap path",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 {
          let mut i = 0;
          let mut t = 0;
          while i < 6 {
            let p = if i % 2 == 0 { Node { id: i } } else { Node { id: i * 10 } };
            t += p.id;
            i += 1;
          }
          t
        }
      `,
      // The if-expression's carrier is read once per branch-written value —
      // a whole-value move out of the candidate slot, refused.
      expect: { main: 2 },
    },
    {
      name: "a match-select carrier written per arm refuses every arm's constructor",
      source: `
        struct Node { id: i32 }
        fn pick(n: i32) -> i32 {
          let p = if n == 0 {
            Node { id: 1 }
          } else {
            if n == 1 {
              Node { id: 2 }
            } else {
              Node { id: 3 }
            }
          };
          p.id
        }
        fn main() -> i32 { pick(1) }
      `,
      // The nested match arms all write one expression-result slot (the
      // carrier is a multi-write temp, not the lowerer's write-once read
      // temp), so each arm's constructor is a whole-value move into the
      // carrier — every arm refuses and stays heap.
      expect: { pick: 3 },
    },
  ];

  for (const testCase of refusalCases) {
    it(testCase.name, () => {
      const result = compile(testCase.source);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      assert.ok(result.rcVerify?.ok);
      for (const [fnName, expected] of Object.entries(testCase.expect)) {
        assert.equal(
          allocCount(result.ir!, fnName),
          expected,
          `allocStruct count in ${fnName}`,
        );
      }
    });
  }
});

describe("escape promotion: the run law", () => {
  it("a promoted churn loop answers the same sum, leak-free", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Node { id: i32, weight: i32 }
      fn main() -> i32 {
        let mut acc = 0;
        let mut current = Node { id: 0, weight: 0 };
        let mut i = 1;
        while i <= 1000 {
          current = Node { id: i, weight: i * 2 };
          acc += current.id;
          i += 1;
        }
        acc + current.weight
      }
    `);
    // sum(1..1000) + 1000*2 + the initial weight 0.
    assert.equal(ret, 500500 + 2000);
    assert.equal(liveObjects, 0);
  });

  it("a promoted struct with a heap field overwrites and releases it per iteration", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Named { id: i32, name: string }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 5 {
          let mut e = Named { id: i, name: "x" };
          if i == 2 { e.name = "yy"; }
          acc += e.id + e.name.len() as i32;
          i += 1;
        }
        acc
      }
    `);
    // (0+1) + (1+1) + (2+2) + (3+1) + (4+1): the overwritten iteration
    // reads the new field value.
    assert.equal(ret, 16);
    assert.equal(liveObjects, 0);
  });

  it("break and continue release a promoted struct's slots mid-loop", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Node { id: i32, tag: string }
      fn main() -> i32 {
        let mut t = 0;
        let mut i = 0;
        while i < 10 {
          let p = Node { id: i, tag: "xy" };
          if p.id == 3 { i += 1; continue; }
          if p.id == 7 { break; }
          t += p.id + p.tag.len() as i32;
          i += 1;
        }
        t
      }
    `);
    // ids 0,1,2 skip via continue at 3; 4,5,6 add (id + 2); 7 breaks.
    assert.equal(ret, (0 + 2) + (1 + 2) + (2 + 2) + (4 + 2) + (5 + 2) + (6 + 2));
    assert.equal(liveObjects, 0);
  });

  it("a promoted outer struct over a heap inner field reads and writes it", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Inner { n: i32, name: string }
      struct Outer { inner: Inner, k: i32 }
      fn main() -> i32 {
        let mut o = Outer { inner: Inner { n: 1, name: "a" }, k: 2 };
        let mut i = 0;
        while i < 3 {
          o.inner.n += o.k;
          i += 1;
        }
        o.inner.n + o.inner.name.len() as i32
      }
    `);
    // The outer dissolved; the inner stays a heap object (it is born as the
    // outer's field source), its field mutated in place 3 times: 1 + 6.
    assert.equal(ret, 7 + 1);
    assert.equal(liveObjects, 0);
  });

  it("a user Drop hook still fires exactly once on its refused struct", async () => {
    const { ret, out, liveObjects } = await runMain(`
      struct Loud { id: i32 }
      impl Drop for Loud {
        fn drop(mut self) { println("drop \${self.id}"); }
      }
      fn main() -> i32 {
        let l = Loud { id: 5 };
        println("using \${l.id}");
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(out, "using 5\ndrop 5\n");
    assert.equal(liveObjects, 0);
  });

  it("a weak-field holder still answers through the heap path", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Inner { v: i32 }
      struct Holder { obs: Weak[Inner] }
      fn main() -> i32 {
        let inner = Inner { v: 4 };
        let h = Holder { obs: Weak.new(inner) };
        let mut t = 0;
        if h.obs.upgrade().isSome() {
          t += 1;
        }
        t * 10 + inner.v
      }
    `);
    assert.equal(ret, 14);
    assert.equal(liveObjects, 0);
  });
});
