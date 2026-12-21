import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/index.js";

/**
 * Borrow-sandwich elision (rcborrow.ts): the paired increment/decrement
 * rc-insert leaves around borrow-only reads of heap locals — `dup t, x`
 * feeding only field/tag reads, `storeField` bases and borrowed call
 * arguments before `drop t` — is deleted and the reads point at `x`. These
 * tests pin both halves of the contract:
 *
 *  - the IR shape: windows that qualify lose their dup/drop pair exactly
 *    (a zero `dup` count in a read-only loop body is the pin), while a
 *    window whose temp is genuinely consumed (a call argument the last-use
 *    move cannot take, because the source is loop-carried) keeps its dup;
 *  - the runtime behavior: every elided shape answers the same values,
 *    with zero leaked objects and statically balanced RC (compile implies
 *    the balance verifier ran clean — its failure branch is the E0900
 *    tripwire).
 *
 * The elision never lets an object's strong count reach 0 inside a window
 * (`x` holds its own reference throughout, and the law refuses any consume
 * or write of `x`), so the weak-timing observer stays unconfused: the weak
 * program below pins that `weak_upgrade` still answers from an untouched
 * count.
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

describe("borrow-sandwich elision: the IR shapes", () => {
  // The fixtures take their struct from a call: a constructor bound straight
  // into a local whose mentions are all field bases is escape-promotion
  // material (the allocation dissolves and no dup/drop shape exists at all —
  // escape.test.ts pins that). The sandwich shapes these tests pin live on
  // the heap path, so the struct here is born escaping and stays heap.
  it("a read-only loop's field reads lose every dup/drop pair", () => {
    const result = compile(`
      struct P { x: i32, y: i32 }
      fn mk() -> P { P { x: 10, y: 20 } }
      fn main() -> i32 {
        let p = mk();
        let mut t = 0;
        let mut i = 0;
        while i < 5 {
          t += p.x + p.y;
          i += 1;
        }
        t
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // Before the pass each of the two field reads carried `dup; loadField;
    // drop` — the reads now borrow `p` directly, and the single surviving
    // `drop` is p's own scope-end release (the object's real death).
    assert.equal(counts.dup ?? 0, 0);
    assert.equal(counts.dupReg ?? 0, 0);
    assert.equal(counts.loadField ?? 0, 2);
    assert.equal(counts.drop ?? 0, 1);
  });

  it("a storeField base temp spanning inner read sandwiches loses all three pairs", () => {
    const result = compile(`
      struct P { x: i32, y: i32 }
      fn mk() -> P { P { x: 10, y: 20 } }
      fn main() -> i32 {
        let mut p = mk();
        let mut i = 0;
        while i < 5 {
          p.x = p.x + p.y;
          i += 1;
        }
        p.x
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // The update statement dup'd its container base (written through it)
    // and each read's base; the outer window rewrote first, the inner read
    // windows surfaced after, and every pair is gone.
    assert.equal(counts.dup ?? 0, 0);
    assert.equal(counts.storeField ?? 0, 1);
    assert.equal(counts.loadField ?? 0, 3);
    assert.equal(counts.drop ?? 0, 1);
  });

  it("a heap field read borrows its base but keeps the field copy's dupReg", () => {
    const result = compile(`
      struct Named { name: string }
      fn mk() -> Named { Named { name: "abc" } }
      fn main() -> i32 {
        let n = mk();
        let mut t = 0;
        let mut i = 0;
        while i < 3 {
          t += n.name.len() + n.name.len();
          i += 1;
        }
        t
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const counts = kindCounts(result.ir!, "main");
    // The base temp of each `n.name` read is a borrow-only window (elided);
    // the FIELD itself is a heap value whose copy the length call consumes,
    // so the copy traffic stays. The bound reads through the copies.
    assert.equal(counts.dup ?? 0, 0);
    assert.ok((counts.dupReg ?? 0) >= 1, "the heap field copy must keep its bump");
  });

  it("a call-argument copy keeps its dup (a real transfer, loop-carried source)", () => {
    const result = compile(`
      struct P { x: i32, y: i32 }
      fn give(p: P) -> i32 { p.x + p.y }
      fn main() -> i32 {
        let p = P { x: 10, y: 20 };
        let mut t = 0;
        let mut i = 0;
        while i < 5 {
          t += give(p);
          i += 1;
        }
        t
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The callee's own field reads elided (give's body carries no dup), but
    // main's argument copy is a genuine transfer: the callee drops its
    // parameter, and the loop-carried `p` must keep its own reference for
    // the next iteration.
    const giveCounts = kindCounts(result.ir!, "give");
    assert.equal(giveCounts.dup ?? 0, 0);
    const mainCounts = kindCounts(result.ir!, "main");
    assert.equal(mainCounts.dup ?? 0, 1);
  });
});

describe("borrow-sandwich elision: the run law", () => {
  it("an elided read loop answers the same value, leak-free", async () => {
    const { ret, liveObjects } = await runMain(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let p = P { x: 10, y: 20 };
        let mut t = 0;
        let mut i = 0;
        while i < 1000 {
          t += p.x + p.y;
          i += 1;
        }
        t
      }
    `);
    assert.equal(ret, 30000);
    assert.equal(liveObjects, 0);
  });

  it("an elided storeField base answers the same value, leak-free", async () => {
    const { ret, liveObjects } = await runMain(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut p = P { x: 10, y: 20 };
        let mut i = 0;
        while i < 1000 {
          p.x = p.x + p.y;
          i += 1;
        }
        p.x
      }
    `);
    assert.equal(ret, 20010);
    assert.equal(liveObjects, 0);
  });

  it("an elided heap-field read chain answers the same value, leak-free", async () => {
    const { ret, out, liveObjects } = await runMain(`
      struct Named { name: string }
      fn main() -> i32 {
        let n = Named { name: "abc" };
        let mut t = 0;
        let mut i = 0;
        while i < 3 {
          t += n.name.len() + n.name.len();
          i += 1;
        }
        println("\${t} \${n.name}");
        t
      }
    `);
    assert.equal(ret, 18);
    assert.equal(out, "18 abc\n");
    assert.equal(liveObjects, 0);
  });

  it("a struct array updated through elided base windows stays alias-correct", async () => {
    // The 18-particles shape: get/set borrowed receivers, per-iteration
    // struct copies whose base and read windows all elide. The storeField
    // must land in the ARRAY's element, not a detached copy.
    const { ret, liveObjects } = await runMain(`
      struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let mut ps: Array[P] = [P { a: 1, b: 2 }, P { a: 3, b: 4 }];
        let mut i = 0;
        while i < 2 {
          ps[i].a = ps[i].a + ps[i].b;
          i += 1;
        }
        ps[0].a + ps[1].a + ps[0].b + ps[1].b
      }
    `);
    assert.equal(ret, 3 + 7 + 2 + 4);
    assert.equal(liveObjects, 0);
  });

  it("weak modules observe the same strong count through elided windows", async () => {
    // The elision moves no count to 0 and never mints the copy, so
    // `weak_upgrade` answers exactly as before: the object stays alive on
    // its owner's reference while the field reads borrow it.
    const { ret, liveObjects } = await runMain(`
      struct S { n: i32 }
      fn main() -> i32 {
        let s = S { n: 7 };
        let w = Weak.new(s);
        let mut hits = 0;
        let mut i = 0;
        while i < 5 {
          if w.upgrade().isSome() {
            hits += s.n;
          }
          i += 1;
        }
        hits
      }
    `);
    assert.equal(ret, 35);
    assert.equal(liveObjects, 0);
  });

  it("an elided window inside an inlined callee returns the moved value", async () => {
    // Inlined callees receive their arguments as plain locals; their field
    // reads elide the same way, and the value must survive the region's
    // leaveBlock paths.
    const { ret, liveObjects } = await runMain(`
      struct P { x: i32, y: i32 }
      fn dist(p: P) -> i32 {
        if p.x > 100 { return p.x - p.y; }
        p.x + p.y
      }
      fn main() -> i32 {
        let p = P { x: 300, y: 40 };
        dist(p)
      }
    `);
    assert.equal(ret, 260);
    assert.equal(liveObjects, 0);
  });
});

describe("borrow-sandwich elision composed with the borrowed-env convention", () => {
  it("a fn-value call loop keeps its borrow-load callee temps and elides only the field-read windows", () => {
    const result = compile(`
      struct Named { name: string, y: i32 }
      fn mk() -> Named { Named { name: "abc", y: 4 } }
      fn main() -> i32 {
        let p = mk();
        let f = fn(s: string) -> i32 { return s.len(); };
        let mut t = 0;
        let mut i = 0;
        while i < 5 {
          t += f(p.name) + p.y;
          i += 1;
        }
        t
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const counts = kindCounts(result.ir!, "main");
    // The fn-value call passes its callee as a READ (borrowed-env): the
    // callee temp is a `loadLocal.borrow`, never a dup, and the pass neither
    // adds nor removes any dup for it — every indirect callee temp in main
    // is produced by a borrow read. The `p.y` read is a borrow-only window
    // and elides (no dup of the struct remains). The `p.name` argument is a
    // HEAP field: its copy (the dupReg bump) is a real transfer the callee
    // consumes and stays.
    assert.equal(counts.dup ?? 0, 0);
    assert.ok((counts.dupReg ?? 0) >= 1, "the heap argument copy must keep its bump");
    // The callee read is a borrow load whether the call stays indirect
    // (`callIndirect borrowRecv`) or rides the devirtualized direct spelling
    // (the borrowed callee temp becomes env argument 0). No dup feeds
    // either spelling.
    let borrowReads = 0;
    const scan = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "loadLocal" && instr.borrow === true) borrowReads += 1;
        if (instr.k === "if") { scan(instr.then); scan(instr.else); }
        else if (instr.k === "while") { scan(instr.condInstrs); scan(instr.body); }
        else if (instr.k === "blockScope") scan(instr.body);
      }
    };
    scan(result.ir!.funcs.find((f) => f.name === "main")!.body);
    assert.ok(borrowReads >= 1, "the fn-value callee must ride a borrow read");
  });

  it("a fn value called in a loop answers the same values, leak-free", async () => {
    const { ret, liveObjects } = await runMain(`
      fn main() -> i32 {
        let f = fn(a: i32) -> i32 { return a * 3; };
        let g = fn(a: i32) -> i32 { return a + 7; };
        let mut t = 0;
        let mut i = 0;
        while i < 10 {
          t += f(i) + g(i);
          i += 1;
        }
        t
      }
    `);
    // sum(i*3 + i + 7) for i in 0..10 = 4*45 + 70
    assert.equal(ret, 250);
    assert.equal(liveObjects, 0);
  });

  it("a fn value parked in a struct field and called through it stays alias-correct and leak-free", async () => {
    // The parked-then-borrowed callee shape: the call result temp is stored
    // into the field (owned transfer), and the call reads it back through a
    // borrow load. The sandwich pass must leave both halves' bookkeeping
    // intact.
    const { ret, liveObjects } = await runMain(`
      struct Holder { f: (i32) -> i32 }
      fn main() -> i32 {
        let mut h = Holder { f: fn(a: i32) -> i32 { return a * 10; } };
        let mut t = 0;
        let mut i = 0;
        while i < 4 {
          t += h.f(i + 1);
          i += 1;
        }
        t
      }
    `);
    assert.equal(ret, 100);
    assert.equal(liveObjects, 0);
  });

  it("a string-keyed map (composite-key callbacks) and closure calls in one loop stay leak-free", async () => {
    // The cfnref$ owned-env thunk family keeps the consumed law: the hash
    // tables' composite-key callbacks take their eq closures as owned
    // transfers, and those dups refuse every window. The run must stay
    // leak-free with the pass wired.
    const { ret, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        let f = fn(a: i32) -> i32 { return a * 2; };
        let mut i = 0;
        while i < 20 {
          m.set("k\${i}", f(i));
          i += 1;
        }
        let mut t = 0;
        for k in m.keys() {
          t += m.get(k).unwrapOr(0);
        }
        t
      }
    `);
    assert.equal(ret, 2 * (0 + 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9 + 10 + 11 + 12 + 13 + 14 + 15 + 16 + 17 + 18 + 19));
    assert.equal(liveObjects, 0);
  });
});
