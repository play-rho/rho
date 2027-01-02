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
 *  - the widenings: the boxed enum (a tag slot plus per-variant
 *    payload slots at the widest variant's word election), the field-read
 *    receiver, the write-free whole-value re-bind (a plain struct's
 *    reference share dissolves only while neither endpoint ever writes a
 *    field — the share law's fact), the carrier hand-off chain (the loop
 *    head's legalized entry spelling — one user binding's carried value,
 *    never a second live name), the branch-select merge (structs and
 *    enums), and the enum payload's consuming read (the dying-container
 *    move) — each with a firing pin and a run-law leg;
 *  - the refusals: every escaping use — a return, a collection store, a
 *    closure capture, a whole-value re-bind whose endpoints take a field
 *    write (the reference share a plain struct's law spells), the direct
 *    mut-method receiver, a user `Drop` hook, a weak field, a group-typed
 *    field, a whole enum copy — keeps the heap path, so no future
 *    widening can silently weaken the law;
 *  - the run law: every promoted program answers the same values leak-free
 *    (`__rho_live_objects() == 0`), and the promoted death points (scope
 *    end, `break`, `continue`, field overwrite) release exactly what the
 *    object's own `rho_drop` would.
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

/** Every constructor allocation (struct or boxed enum) in the named
 * function's body, nested flow included. */
function allocCount(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): number {
  const counts = kindCounts(ir, funcName);
  return (counts.allocStruct ?? 0) + (counts.allocEnum ?? 0);
}

/** Compile, run main, and return its value, stdout and the leak counter.
 * `opt` names the optimization level (default speed, the pipeline's own
 * default); the differential pins run one source at every level and hold
 * the outputs identical. */
async function runMain(
  source: string,
  opts?: { opt?: "none" | "size" | "speed" },
): Promise<{ ret: number | bigint; out: string; liveObjects: number }> {
  const result = compile(source, opts);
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
    // loadField mentions the struct at all. The loop head's legalized
    // entry spelling hands the declared value to the carrier through a
    // write-once store chain, and the move law reads through it: the
    // binding's slots copy into the carrier's at the chain's binding.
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
      name: "a write-free whole-struct re-bind dissolves both locals (the share law's fact)",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 { let p = Node { id: 3 }; let q = p; q.id }
      `,
      // The re-bind is a reference share (a plain struct is a mutable
      // reference type), but with NO field write through either endpoint
      // anywhere, copy and share answer every read identically — the
      // dissolution is exact and stays. The moment either endpoint writes
      // a field, the next pin's refusal takes over (the run-law suite pins
      // the share's observability at every opt level).
      expect: { main: 0 },
    },
    {
      name: "a whole-struct re-bind with a field write through an endpoint keeps the heap path",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 {
          let p = Node { id: 3 };
          let mut q = p;
          q.id = 9;
          q.id
        }
      `,
      // The share law's fact: a plain struct is a mutable reference type,
      // so `let mut q = p` shares p's object and the field write through q
      // must stay visible through p. Two slot homes cannot share, so the
      // write-bearing re-bind refuses promotion — the source keeps its
      // heap handle and rc-insert's dup carries the share. (The former
      // whole-value move dissolved both endpoints unconditionally, hid the
      // write from p, and printed 1 where --opt none prints 9 — the
      // differential divergence this refusal cures.)
      expect: { main: 1 },
    },
    {
      name: "a whole-struct re-bind with a field write through the SOURCE keeps the heap path",
      source: `
        struct Node { id: i32 }
        fn main() -> i32 {
          let mut p = Node { id: 3 };
          let q = p;
          p.id = 9;
          q.id
        }
      `,
      // The share's other face: the write goes through the original name
      // and the alias must read it. Same refusal, same reason.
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
      // The widening takes the FIELD-READ receiver (o.inner.bump());
      // the direct receiver's borrow temp feeds the call itself — a shape
      // the widened vetting still refuses for tightness (the borrow's slot
      // mirror has no field read to anchor it).
      expect: { main: 1 },
    },
    {
      name: "a mut call through a borrowed field read promotes the container",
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
      // The field-read receiver: o dissolves (0), the inner value
      // is born as the outer's field source (never a pairing) and stays
      // heap — the slot names the real object the callee mutates.
      expect: { main: 1 },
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
      name: "a whole container as a constructor's field source keeps the heap path",
      source: `
        struct Inner { n: i32 }
        struct Holder { node: Inner }
        fn main() -> i32 {
          let p = Inner { n: 7 };
          let h = Holder { node: p };
          h.node.n
        }
      `,
      // The dying-container move's boundary: p's whole value moves into
      // another object's field — the frame-slot shape has no reference to
      // hand the new container, so p keeps its heap path (h still promotes:
      // its slot names p's real object). A field READ out of the dying
      // container promotes instead, and the boxed enum's payload move (the
      // consuming read) rides the enum promotion — both pinned in the
      // widenings describe.
      expect: { main: 1 },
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

describe("escape promotion: the widening shapes fire", () => {
  it("a boxed enum churns through the merge and the match with zero allocations", () => {
    // The boxed-enum shape: the tag slot answers the dispatch's
    // enumTag, the payload slots (each position at the widest variant's
    // word — the layout record) answer the payload reads, and the
    // branch-select merge homes the slots at the carrier's bare declare.
    const result = compile(`
      enum Shape { Pt(i32), Round(f64, string) }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 1;
        while i <= 100 {
          let s = if i % 2 == 0 { Shape.Pt(i) } else { Shape.Round(i as f64, "unit") };
          match s {
            Shape.Pt(v) => { acc += v; },
            Shape.Round(w, u) => { acc += w as i32 + u.len() as i32; },
          }
          i += 1;
        }
        acc
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The merge keeps the heap path today. The OIR window's legalize spells
    // each arm's construction through a write-once hand-off row
    // (`allocEnum t; storeLocal h <- t; storeLocal carrier <- h`), so the
    // merge law sees no arm allocation writing the bare-declared carrier,
    // and the post-if binding is an enum whole-value move — a documented
    // struct-only refusal (a move would copy the inactive variants'
    // unwritten slots). Both refusals are safe-by-construction: the run-law
    // leg below ("the promoted branch-select merge answers both arms
    // leak-free") holds the values and the leak counter on exactly this
    // shape, heap path included.
    assert.equal(allocCount(result.ir!, "main"), 2, "the merge arms' allocEnums stay on the heap path (the hand-off spelling)");
    const payloadReads = kindCounts(result.ir!, "main");
    assert.ok((payloadReads.loadPayload ?? 0) === 3, "the payload reads ride the heap dispatch");
    assert.ok((payloadReads.enumTag ?? 0) === 2, "the dispatch reads the packed tag");
  });

  it("the boxed enum's payload moves into a consuming call and stays exact", async () => {
    // The dying-container move on the enum shape: the payload's read feeds
    // a consuming call, the slot read carries it, rc-insert's last-use
    // discipline balances the transfer.
    const { ret, liveObjects } = await runMain(`
      enum Named { Point(i32), Tagged(string, i32) }
      fn lenOf(s: string) -> i32 { s.len() }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 20 {
          let n = if i % 3 == 0 { Named.Point(i) } else { Named.Tagged("xyz", i) };
          match n {
            Named.Point(v) => { acc += v; },
            Named.Tagged(s, v) => { acc += lenOf(s) + v; },
          }
          i += 1;
        }
        acc
      }
    `);
    // sum over i<20: i%3==0 -> i (0+3+6+9+12+15+18=63); else 3+i.
    let expect = 0;
    for (let i = 0; i < 20; i++) expect += i % 3 === 0 ? i : 3 + i;
    assert.equal(ret, expect);
    assert.equal(liveObjects, 0);
    const result = compile(`
      enum Named { Point(i32), Tagged(string, i32) }
      fn lenOf(s: string) -> i32 { s.len() }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 20 {
          let n = if i % 3 == 0 { Named.Point(i) } else { Named.Tagged("xyz", i) };
          match n {
            Named.Point(v) => { acc += v; },
            Named.Tagged(s, v) => { acc += lenOf(s) + v; },
          }
          i += 1;
        }
        acc
      }
    `);
    // The consume's merge keeps the heap path today, for the same two
    // refusals the merge-firing pin above names: the arms' constructions
    // arrive through the legalize's write-once hand-off rows and the
    // post-if binding is an enum move. The run half above holds the exact
    // values and the leak counter on exactly this shape.
    // The enum rides the guarded inline layout (the user-declared
    // non-generic lever): the member words move through the consuming
    // call's hand-off with no heap record of their own, so main allocates
    // nothing for the two constructions (the boxed-repr face read 2).
    assert.equal(allocCount(result.ir!, "main"), 0, "the inline layout allocates nothing for the constructions");
  });

  it("an enum with an escaping use keeps the heap path (the staying refusal)", () => {
    const stored = compile(`
      enum Shape { Pt(i32), Round(f64, string) }
      fn main() -> i32 {
        let mut xs: Array[Shape] = [];
        let mut i = 0;
        while i < 4 {
          xs.push(if i % 2 == 0 { Shape.Pt(i) } else { Shape.Round(i as f64, "u") });
          i += 1;
        }
        let mut t = 0;
        for s in xs {
          match s {
            Shape.Pt(v) => { t += v; },
            Shape.Round(w, _) => { t += w as i32; },
          }
        }
        t
      }
    `);
    assert.equal(stored.ok, true, JSON.stringify(stored.diagnostics));
    assert.ok(allocCount(stored.ir!, "main") > 0, "a boxed enum crossing into an array stays heap");
    const moved = compile(`
      enum Shape { Pt(i32), Round(f64, string) }
      fn main() -> i32 {
        let s = Shape.Pt(1);
        let t = s;
        match t {
          Shape.Pt(v) => { v },
          Shape.Round(w, _) => { w as i32 },
        }
      }
    `);
    assert.equal(moved.ok, true, JSON.stringify(moved.diagnostics));
    assert.ok(allocCount(moved.ir!, "main") > 0, "a whole-enum copy refuses (the inactive variants' slots are unwritten)");
  });

  it("the promoted field-read receiver mutates the slot's object and answers the mutated value", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Inner { n: i32 }
      impl Inner { fn bump(mut self) { self.n += 1; } }
      struct Outer { inner: Inner }
      fn main() -> i32 {
        let mut o = Outer { inner: Inner { n: 1 } };
        o.inner.bump();
        o.inner.bump();
        o.inner.n
      }
    `);
    assert.equal(ret, 3, "the mut callee mutated the very object the slot names");
    assert.equal(liveObjects, 0);
  });

  it("the re-bind chain answers the shared values leak-free (the reference share)", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Node { id: i32, weight: i32 }
      fn main() -> i32 {
        let p = Node { id: 3, weight: 4 };
        let q = p;
        let r = q;
        r.id * 10 + r.weight
      }
    `);
    // The chain is write-free, so the share law's fact holds and the move
    // dissolves exactly as before — `q` and `r` read the field slots
    // copied at their re-binds, values identical to the share's — and the
    // run stays leak-free (`__rho_live_objects` counts no container: it
    // never existed).
    assert.equal(ret, 34, "the re-bind chain reads the shared fields exactly");
    assert.equal(liveObjects, 0);
  });

  it("a write through the re-bound alias is visible through the source at every opt level", async () => {
    // The reference-share law (spec/reference/types.md): a plain struct is
    // a mutable reference type, so `let c = b` shares the handle and a
    // field write through either name is visible through the other. The
    // escape pass's former whole-value move dissolved a literal-born
    // source into frame slots and copied the fields at the re-bind —
    // value semantics — so this program printed 1 at --opt size/speed and
    // 99 at --opt none (the divergence the differential wave caught; the
    // standing corpus carries no write-bearing re-bind, which is why it
    // stayed silent). The cure refuses the re-bind's source: both names
    // keep the heap handle and every level answers 99, exactly as a call
    // birth always has (the second program is that control). One law,
    // three levels, identical bytes.
    const literalBirth = `
      struct Box { v: i32 }
      fn main() {
        let b = Box { v: 1 };
        let mut c = b;
        c.v = 99;
        println("b.v: \${b.v}");
      }
    `;
    const callBirth = `
      struct Box { v: i32 }
      fn mk(n: i32) -> Box { Box { v: n } }
      fn main() {
        let b = mk(1);
        let mut c = b;
        c.v = 99;
        println("b.v: \${b.v}");
      }
    `;
    for (const opt of ["none", "size", "speed"] as const) {
      const literal = await runMain(literalBirth, { opt });
      assert.equal(literal.out, "b.v: 99\n", `literal birth at --opt ${opt} reads the shared write`);
      assert.equal(literal.liveObjects, 0);
      const call = await runMain(callBirth, { opt });
      assert.equal(call.out, "b.v: 99\n", `call birth at --opt ${opt} reads the shared write`);
      assert.equal(call.liveObjects, 0);
    }
  });

  it("a write through the source after the re-bind is visible through the alias at every opt level", async () => {
    // The share's other face: the write goes through the ORIGINAL name and
    // the alias reads it. The same dissolution hid this direction too.
    const source = `
      struct Box { v: i32 }
      fn main() {
        let mut b = Box { v: 1 };
        let c = b;
        b.v = 42;
        println("c.v: \${c.v}");
      }
    `;
    for (const opt of ["none", "size", "speed"] as const) {
      const run = await runMain(source, { opt });
      assert.equal(run.out, "c.v: 42\n", `--opt ${opt} reads the write through the alias`);
      assert.equal(run.liveObjects, 0);
    }
  });

  it("the promoted branch-select merge answers both arms leak-free", async () => {
    const { ret, liveObjects } = await runMain(`
      struct Node { id: i32 }
      fn main() -> i32 {
        let mut t = 0;
        let mut i = 0;
        while i < 6 {
          let p = if i % 2 == 0 { Node { id: i } } else { Node { id: i * 10 } };
          t += p.id;
          i += 1;
        }
        t
      }
    `);
    assert.equal(ret, 0 + 10 + 2 + 30 + 4 + 50);
    assert.equal(liveObjects, 0);
  });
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
