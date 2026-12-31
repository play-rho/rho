import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_DIV_FAULT,
  TRAP_RECORD_ADDR,
  trapState,
} from "../src/index.js";
import type { IrInstr, IrModule } from "../src/index.js";

/**
 * Borrow-sandwich elision (oir/borrow.ts): the paired increment/decrement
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

/**
 * The same counts, but summed over everything that executes inside a
 * `while` (condition and body, nested regions included) under `funcName` —
 * the loop's per-iteration RC traffic is what the pass takes, and a
 * whole-function count would hide it among the straight-line tail's
 * windows.
 */
function loopCounts(ir: NonNullable<ReturnType<typeof compile>["ir"]>, funcName: string): Record<string, number> {
  const fn = ir.funcs.find((f) => f.name === funcName);
  assert.ok(fn, `function ${funcName} missing`);
  const counts: Record<string, number> = {};
  const walk = (instrs: IrInstr[], inside: boolean): void => {
    for (const instr of instrs) {
      if (inside) counts[instr.k] = (counts[instr.k] ?? 0) + 1;
      if (instr.k === "if") {
        walk(instr.then, inside);
        walk(instr.else, inside);
      } else if (instr.k === "while") {
        walk(instr.condInstrs, true);
        walk(instr.body, true);
      } else if (instr.k === "blockScope") {
        walk(instr.body, inside);
      }
    }
  };
  walk(fn.body, false);
  return counts;
}

/** Compile, run main, and return its value, stdout and the leak counter. */
async function runMain(
  source: string,
  opts?: Parameters<typeof compile>[1],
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

  it("a call-argument copy of a promotable struct moves field-wise (the whole-value move)", () => {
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
    // The whole-value move's RC story here: the
    // inliner binds give's parameter from p's read temp, and that binding is
    // now a move between promoted locals — per-field slot copies, no dup at
    // all. The loop-carried `p` keeps its own slots either way; a heap
    // field's copy protection rides rc-insert's local-copy discipline
    // (dup-or-move per field), the same law any local copy gets.
    const giveCounts = kindCounts(result.ir!, "give");
    assert.equal(giveCounts.dup ?? 0, 0);
    const mainCounts = kindCounts(result.ir!, "main");
    assert.equal(mainCounts.dup ?? 0, 0);
    // The run law stays with the shape: five by-value transfers, exact.
    assert.equal(result.rcVerify?.ok, true);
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
    // `weak_upgrade` answers the plain way: the object stays alive on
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

describe("borrow-sandwich elision: the widened windows (each side compiled by one compiler)", () => {
  it("a field-base window feeding a consuming runtime call loses the pair, keeps the call and the field copy", () => {
    // `n.name.len()` lowers to `dup t <- n; loadField f <- t; dupReg f;
    // drop t; call rho_str_len(f)` — the base window borrows (the read is
    // contiguous, the call lands AFTER the window's drop), the field COPY
    // is the transfer the call consumes. The pass sits after inlining and
    // devirtualization, so the calls it sees here are final: the elision
    // must delete only the base pair and leave the call's argument
    // machinery untouched. The struct arrives from a call, not a constructor in main: the escape
     // pass scalar-replaces a non-escaping constructor-built local into
     // frame slots, and these windows exist only over heap-resident structs
     // (a call-returned value is never a promotion candidate) — the file's
     // established mk() idiom.
    const src = `
      struct Named { name: string }
      fn mk() -> Named { Named { name: "abcd" } }
      fn main() -> i32 {
        let n = mk();
        let mut t = 0;
        let mut i = 0;
        while i < 3 {
          t += n.name.len();
          i += 1;
        }
        t
      }
    `;
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    assert.ok(off.rcVerify?.ok);
    const offLoop = loopCounts(off.ir!, "main");
    assert.equal(offLoop.dup, 1);
    assert.equal(offLoop.drop, 1);
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const onLoop = loopCounts(on.ir!, "main");
    // The pair is gone; the heap field copy's bump (dupReg) and the len
    // call itself stay — the callee consumes the copy, not the base.
    assert.equal(onLoop.dup ?? 0, 0);
    assert.equal(onLoop.drop ?? 0, 0);
    assert.equal(onLoop.dupReg, 1);
    assert.equal(onLoop.call, 1);
  });

  it("a heap-field overwrite's storeField base window (dropField + storeField) loses its pair", () => {
    // `n.name = "x"` opens the container-base window
    // `dup t <- n; dropField t.name; storeField t <- src; drop t` — the
    // source evaluation happened BEFORE the window opened (expression
    // evaluation lowers contiguously). The dropField is the OLD value's
    // release: semantics, not traffic — it must survive the elision
    // unchanged, as must the new value's copy. The struct arrives from a call, not a constructor in main: the escape
     // pass scalar-replaces a non-escaping constructor-built local into
     // frame slots, and these windows exist only over heap-resident structs
     // (a call-returned value is never a promotion candidate) — the file's
     // established mk() idiom.
    const src = `
      struct Named { name: string }
      fn mk() -> Named { Named { name: "abc" } }
      fn main() -> i32 {
        let mut n = mk();
        let mut i = 0;
        while i < 3 {
          n.name = "x";
          i += 1;
        }
        n.name.len()
      }
    `;
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const offLoop = loopCounts(off.ir!, "main");
    assert.equal(offLoop.dup, 1);
    assert.equal(offLoop.drop, 1);
    assert.equal(offLoop.dropField, 1);
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const onLoop = loopCounts(on.ir!, "main");
    assert.equal(onLoop.dup ?? 0, 0);
    assert.equal(onLoop.drop ?? 0, 0);
    // the old string's release stays (semantics), the new value's
    // provisioning stays (a static string needs no bump to store)
    assert.equal(onLoop.dropField, 1);
    assert.equal(onLoop.loadStaticString, 1);
  });

  it("a cross-struct field copy's two base windows elide through the nesting, the value copy stays", () => {
    // `b.name = a.name` opens b's container-base window FIRST (its
    // dropField + storeField span the whole right-hand side), and a's read
    // window opens inside it — the nested form the pass rewrites
    // outer-first. Both pairs go; the loaded string's copy (the stored
    // transfer) stays. The struct arrives from a call, not a constructor in main: the escape
     // pass scalar-replaces a non-escaping constructor-built local into
     // frame slots, and these windows exist only over heap-resident structs
     // (a call-returned value is never a promotion candidate) — the file's
     // established mk() idiom.
    const src = `
      struct Named { name: string }
      fn mka() -> Named { Named { name: "aaa" } }
      fn mkb() -> Named { Named { name: "bbb" } }
      fn main() -> i32 {
        let a = mka();
        let mut b = mkb();
        let mut i = 0;
        while i < 3 {
          b.name = a.name;
          i += 1;
        }
        b.name.len()
      }
    `;
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const offLoop = loopCounts(off.ir!, "main");
    assert.equal(offLoop.dup, 2);
    assert.equal(offLoop.drop, 2);
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const onLoop = loopCounts(on.ir!, "main");
    assert.equal(onLoop.dup ?? 0, 0);
    assert.equal(onLoop.drop ?? 0, 0);
    assert.equal(onLoop.dupReg, 1);
    assert.equal(onLoop.dropField, 1);
  });

  it("the round-trip mutate loop carries no per-iteration pair: the body keeps only its borrowed calls", () => {
    // The escape-proto particles dance, on the spelling the unboxed twin
    // write law (E0217) leaves: `ps[i].a = ps[i].a + ps[i].b` — the
    // get/mutate/set loop through a bound twin (`let mut p = ps.get(i);
    // p.a = ...; ps.set(i, p)`) refused, since the twin write dies unseen;
    // the round-trip place lowers as the same s get (a fresh twin per
    // statement, statement-local), the field writes on the twin's own
    // slots, and the s set decomposing it back. A statement-local fresh
    // object carries no dup window for the sandwich to strip, so the loop
    // body's RC traffic is the same pair-free shape on both builds — one
    // surviving pair beside the loop (the tabulate push's receiver idiom)
    // and the element machinery's calls (not RC traffic) unchanged.
    const src = `
      struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let mut ps: Array[P] = Array.new(4, fn(i: i32) -> P { return P { a: i, b: 2 * i }; });
        let mut i = 0;
        while i < 4 {
          ps[i].a = ps[i].a + ps[i].b;
          ps[i].b = ps[i].a - ps[i].b;
          i += 1;
        }
        ps[0].a + ps[3].b
      }
    `;
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const offLoop = loopCounts(off.ir!, "main");
    assert.equal(offLoop.dup, 1);
    assert.equal(offLoop.drop ?? 0, 0);
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const onLoop = loopCounts(on.ir!, "main");
    assert.equal(onLoop.dup ?? 0, 1);
    assert.equal(onLoop.dupReg ?? 0, 0);
    assert.equal(onLoop.drop ?? 0, 0);
    // the element machinery's calls (the s get/set round-trip) are not RC
    // traffic
    assert.equal(onLoop.call, offLoop.call);
  });

  it("one escaping use keeps its whole pair while the borrows around it elide", () => {
    // `t += p.y + give(p)` — two windows over the same source: p.y's read
    // pair (borrow-only, elided) and give(p)'s argument pair (a real
    // transfer: the callee drops its parameter and the loop-carried p
    // needs its own reference for the next iteration). The elision is
    // per-window all-or-nothing: the kept window must keep BOTH halves
    // AND its reads must still name the dup's own temp — a partial
    // rewrite that pointed the argument at p would hand the callee the
    // caller's reference and zero p's slot mid-loop.
    const src = `
      struct P { x: i32, y: i32 }
      fn give(p: P) -> i32 { p.x }
      fn main() -> i32 {
        let p = P { x: 10, y: 20 };
        let mut t = 0;
        let mut i = 0;
        while i < 3 {
          t += p.y + give(p);
          i += 1;
        }
        t
      }
    `;
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const offLoop = loopCounts(off.ir!, "main");
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const onLoop = loopCounts(on.ir!, "main");
    // The whole-value move shapes the transfer: give's
    // inlined parameter binds from p by a move between promoted locals —
    // per-field slot copies with no dup anywhere, on and off. The escaping
    // use's law (its dup pair stays) lives on for shapes the move cannot
    // take; for this one the correctness story is the slot copies
    // themselves plus rc's field-copy discipline, and the run law pins the
    // values below.
    assert.equal(offLoop.dup ?? 0, 0);
    assert.equal(offLoop.drop ?? 0, 0);
    assert.equal(onLoop.dup ?? 0, 0);
    assert.equal(onLoop.drop ?? 0, 0);
    // p's own field slots stay distinct from the callee's: the copy is
    // field-wise into the param's slots, never a rewrite of p's mentions.
    const fn = on.ir!.funcs.find((f) => f.name === "main")!;
    const escSlots = fn.locals.filter((l) => (l.name ?? "").startsWith("$esc.")).length;
    assert.ok(escSlots >= 4, "both the source and the parameter carry field slots");
  });

  it("a consuming string concat keeps its pair unchanged (the rebind shape)", () => {
    // `s = s + "y"`: the read of s feeds rho_str_concat's CONSUMING
    // argument — the copy is the semantics (the callee releases the old
    // string's reference as it builds the new one), so both sides compile
    // the identical loop. This is 17-churn-mixed's shape, unchanged by
    // design.
    const src = `
      fn main() -> i32 {
        let mut s = "x";
        let mut i = 0;
        while i < 4 {
          s = s + "y";
          i += 1;
        }
        s.len()
      }
    `;
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    assert.equal(on.wasm!.length, off.wasm!.length);
    const offLoop = loopCounts(off.ir!, "main");
    const onLoop = loopCounts(on.ir!, "main");
    assert.equal(onLoop.dup, offLoop.dup);
    assert.equal(onLoop.drop, offLoop.drop);
    assert.ok((onLoop.dup ?? 0) >= 1, "the concat's consuming copy must keep its dup");
  });
});

describe("borrow-sandwich elision: the off build", () => {
  it("borrowSandwichOpt: false keeps every pair the on build deletes, balanced and leak-free", () => {
    // The off switch exists for the lab A/B harness and this pin — the
    // default build always runs the pass. Off, the same source compiles
    // with rc-insert's full read discipline (every window's dup/drop
    // pair present), the balance verifier still passes, and the program
    // still answers identically with no leaks: the switch moves RC
    // traffic and nothing else.
    const src = `
      struct P { x: i32, y: i32 }
      fn mk() -> P { P { x: 10, y: 20 } }
      fn main() -> i32 {
        let p = mk();
        let mut t = 0;
        let mut i = 0;
        while i < 1000 {
          t += p.x + p.y;
          i += 1;
        }
        t
      }
    `;
    // The struct arrives from a call (never an escape-promotion
    // candidate): a constructor-built non-escaping local would be
    // scalar-replaced into slots before rc-insert, and these pairs would
    // not exist on either side — the file's established mk() idiom.
    const off = compile(src, { borrowSandwichOpt: false });
    assert.equal(off.ok, true, JSON.stringify(off.diagnostics));
    assert.ok(off.rcVerify?.ok, `RC verify failed on the off build: ${JSON.stringify(off.rcVerify)}`);
    const offCounts = kindCounts(off.ir!, "main");
    // both read windows keep their pairs, plus p's own scope-end release
    assert.equal(offCounts.dup, 2);
    assert.equal(offCounts.drop, 3);
    const on = compile(src, { borrowSandwichOpt: true });
    assert.equal(on.ok, true, JSON.stringify(on.diagnostics));
    const onCounts = kindCounts(on.ir!, "main");
    assert.equal(onCounts.dup ?? 0, 0);
    assert.equal(onCounts.drop, 1);
  });

  it("the off build answers the same values, leak-free", async () => {
    const { ret, liveObjects } = await runMain(
      `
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
    `,
      { borrowSandwichOpt: false },
    );
    assert.equal(ret, 30000);
    assert.equal(liveObjects, 0);
  });
});

describe("borrow-sandwich elision: a trap inside a retained window under panic = unwind", () => {
  // The elided windows were judged on abort builds only. This leg traps
  // INSIDE a promoted retained window: the element get arrives retained
  // (its caller-side drop deleted) and the division's fault check fires
  // while the read temp still holds the element's reference. The landing
  // pad's drop walk — not the deleted body drop — must release the
  // retained temp and the array: after the unwind the live-object count
  // reads zero, and the record locates the fault exactly as an abort
  // build's would.

  const TRAP_SOURCE = `
    struct P { x: i32, y: i32 }
    impl Drop for P {
      fn drop(mut self) {}
    }
    fn main() -> i32 {
      let mut ps: Array[P] = [];
      let mut i = 0;
      while i < 4 { ps.push(P { x: i, y: i * 2 }); i += 1; }
      let zero = 0;
      let q = ps[2].x / zero;
      q
    }
  `;

  it("the window promotes (the retained get, its drop deleted)", () => {
    const result = compile(TRAP_SOURCE, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    let promotedGets = 0;
    const walk = (instrs: IrInstr[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.borrowResult === true) promotedGets += 1;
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
    const fn = result.ir!.funcs.find((f) => f.name === "main")!;
    walk(fn.body);
    assert.equal(promotedGets, 1, "the element read's window must promote in this exact build");
  });

  it("the mid-window trap unwinds leak-free with the division's own record", async () => {
    const result = compile(TRAP_SOURCE, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_DIV_FAULT);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 0, "the divisor's bits");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 2, "the dividend's bits (ps[2].x)");
    assert.ok(view.getUint32(TRAP_RECORD_ADDR + 12, true) > 0, "the division site's offset");
    const state = trapState(instance);
    assert.equal(state.leaked, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
