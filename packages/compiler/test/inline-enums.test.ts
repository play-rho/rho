import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerModule } from "../src/index.js";
import type { IrModule } from "../src/ir.js";
import { inlineEnumGuardSlots, inlineEnumMembers } from "../src/types.js";
import type { EnumDef } from "../src/types.js";

/**
 * The two-layout enum law, end to end: an enum whose every payload is a
 * non-heap type and whose widest variant fits a tag word plus two payload
 * words is represented INLINE — a tag word plus payload words in plain
 * wasm locals, copied by value, never counted by the reference-counter —
 * while an enum carrying any heap payload keeps the boxed layout (a
 * pointer to an RC-managed object) byte-for-byte. The pins cover the
 * acceptance set: a `find` answering `Option[i32]` allocates nothing over
 * 100 000 calls, the match/`?`/method surface behaves identically on both
 * layouts, value-struct payloads round-trip, an inline-enum field of a
 * heap struct moves with no RC traffic, the collection-element and
 * closure-capture refusals name the boxing alternative, and a mixed-width
 * payload keeps every word bit-exact.
 */

/** Every heap allocation shape an inline lane must never emit. */
function heapAllocations(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: { k: string }[]): void => {
    for (const ins of instrs) {
      if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") n++;
      if (ins.k === "call" && (ins as { func?: string }).func === "rho_alloc") n++;
      for (const key of ["then", "else", "body", "condInstrs"] as const) {
        const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
        if (sub !== undefined) walk(sub);
      }
    }
  };
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} missing from the IR`);
  if (fn.extern !== undefined) return 0;
  walk(fn.body);
  return n;
}

/** The reference-counter traffic a function's body emits: dup plus drop. */
function rcTraffic(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: { k: string }[]): void => {
    for (const ins of instrs) {
      if (ins.k === "dup" || ins.k === "drop") n++;
      for (const key of ["then", "else", "body", "condInstrs"] as const) {
        const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
        if (sub !== undefined) walk(sub);
      }
    }
  };
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} missing from the IR`);
  if (fn.extern !== undefined) return 0;
  walk(fn.body);
  return n;
}

/** Compile (with RC balance verified), run main, and check the leak count. */
async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => number | bigint)();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(
    (instance.exports["__rho_live_objects"] as () => number)(),
    0,
    "program must end with zero live objects",
  );
}

describe("inline enums: the two-layout law", () => {
  it("a find answering Option[i32] allocates nothing over 100 000 calls", async () => {
    const src = `
      fn find(xs: Array[i32], t: i32) -> Option[i32] {
        for x in xs {
          if x == t { return Some(x); }
        }
        return None;
      }
      fn main() -> i32 {
        let mut xs: Array[i32] = Array.new();
        xs.push(1);
        xs.push(7);
        xs.push(9);
        let mut acc = 0;
        let mut i = 0;
        while i < 100000 {
          acc = acc + find(xs, 7).unwrapOr(0) + (if find(xs, 5).isSome() { 1 } else { 0 });
          i += 1;
        }
        acc
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "find"), 0, "an inline find must not allocate");
    await runMain(src, 700000);
  });

  it("the method and match surface pins on the inline Option and Result", async () => {
    const src = `
      enum Fail {
        Bad(i32),
      }
      fn take(o: Option[i32]) -> i64 {
        if o.isNone() {
          return 0 - 1;
        }
        (o.unwrap() * 2) as i64
      }
      fn raise(r: Result[i32, Fail]) -> i64 {
        match r {
          Ok(v) => v as i64,
          Err(e) => {
            match e {
              Fail.Bad(n) => (n * 10) as i64,
            }
          },
        }
      }
      fn quess(r: Result[i32, Fail]) -> Result[i64, Fail] {
        let v = r?;
        Ok((v * 3) as i64)
      }
      fn main() -> i32 {
        let mut acc = 0i64;
        acc += take(Some(21));
        acc += take(None);
        acc += raise(Ok(100));
        acc += raise(Err(Fail.Bad(9)));
        let q = quess(Ok(7)).unwrapOr(0 - 1);
        acc += q;
        acc += (if quess(Err(Fail.Bad(2))).isErr() { 5 } else { 0 });
        let shifted: Result[i32, i32] = Err(Fail.Bad(4)).mapErr(fn(e) => match e { Fail.Bad(n) => n + 1 });
        match shifted {
          Err(n) => {
            acc += n as i64;
          },
          Ok(_) => {},
        }
        acc as i32
      }
    `;
    // 42 + (-1) + 100 + 90 + 21 + 5 + 5 = 262
    await runMain(src, 262);
  });

  it("a payload-less enum stays inline and allocates nothing", async () => {
    const src = `
      enum Gate {
        Open,
        Shut,
      }
      fn toggle(g: Gate) -> Gate {
        match g {
          Gate.Open => Gate.Shut,
          Gate.Shut => Gate.Open,
        }
      }
      fn main() -> i32 {
        let mut g = Gate.Shut;
        let mut flips = 0;
        while flips < 10 {
          g = toggle(g);
          flips += 1;
        }
        match g {
          Gate.Open => 1,
          Gate.Shut => 0,
        }
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "toggle"), 0, "a payload-less enum must not allocate");
    await runMain(src, 0);
  });

  it("Option[string] rides the niche repr, byte for byte", async () => {
    const src = `
      fn find(xs: Array[string], t: string) -> Option[string] {
        for x in xs {
          if x == t { return Some(x); }
        }
        return None;
      }
      fn main() -> i32 {
        let mut xs: Array[string] = Array.new();
        xs.push("alpha");
        xs.push("beta");
        find(xs, "beta").unwrapOr("").len()
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    // The nullable-pointer repr: Option[string] takes the niche, so find's
    // Some hands back the element's own pointer — the box is gone. The two
    // allocEnum IR instructions remain (Some and None) but neither reaches
    // rho_alloc: the function's heap-allocating sites are zero.
    let allocCalls = 0;
    {
      const walk = (instrs: { k: string }[]): void => {
        for (const ins of instrs) {
          if (ins.k === "call" && (ins as { func?: string }).func === "rho_alloc") allocCalls++;
          for (const key of ["then", "else", "body", "condInstrs"] as const) {
            const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
            if (sub !== undefined) walk(sub);
          }
        }
      };
      for (const fn of result.ir!.funcs) {
        if (fn.name === "find") walk(fn.body);
      }
    }
    assert.equal(allocCalls, 0, "a niche option allocates no box");
    // The boxed-layout byte law: this program compiles to exactly the bytes
    // the pre-inline compiler emits — the recorded length is the current
    // master's own pre-inline output for the same source (4021), +1 for
    // ABI v6's empty capability list (this program is pure), +2 for ABI
    // v8's core version pair (two u32s, one LEB byte each), and +198 of
    // allocator-guard bytes on the aggregate-constants landing (4433 →
    // 4631, measured on the ABI v8 composite: a pointer below the heap
    // base never enters the free lists — one compare per push body), +15
    // on the OOM-site landing (4631 → 4646: rho_alloc's site argument
    // becomes universal — one more i32.const at every call site, and the
    // push/get/new/eq bodies this module pulls carry the extra constant) —
    // and any real change to it must land as a deliberate re-pin.
    // +42 on the rho_abi record grammar's reshaping, +87 more on the
    // trap-law composite (the __rho_trap_leaked entry every module carries),
    // then the memory statistics' helpers and getters in the runtime this
    // module's push/get/new/eq bodies pull, riding the OOM-site landing the
    // comment above names.
    // +166 on the `rho_trap` specification export: the specification
    // export joins every module at ordinal 95 (its export entry, its
    // name-section entry and body, and the entry-clear prologue stores
    // main and _start carry).
    // +113 on the constant-time character access landing: rho_drop's
    // string branch (the side-index slot's raw buffer release) rides the
    // disposal walk, and this module's charAt Option body consults the
    // slot beside it.
    // −4 on the temp-IR diet (5874 → 5870): find's compare/return
    // and main's eq/br_if pairs each lose their `local.set T; local.get T`
    // to the adjacent stack ride (the while fold's straight-line twin) —
    // two bytes per pair on the two pairs this module spells. +13 on the
    // [host] wasi recording (5983 → 5996 on this union): the capability
    // list records the tiers the import section carries, and this
    // module's status main carries the `_start` wrapper's `proc_exit` —
    // one count byte plus the 12-char `wasi-streams` name. +4 on the
    // closures-out landing (5996 → 6000): the entry-context law saves and
    // restores per entry depth, and the entry wrapper now clears the
    // boundary region's save-state store — four bytes in the `_start`
    // body every module carries. The half-array disposal branch
    // then added its +85 (the tag compare-and-push every walk-carrying
    // module carries, Array[f16]/Array[bf16] recycling at cap * 2). The
    // wide-array strand's heal added its +82 (the same compare-and-push
    // shape, the wide tag recycling Array[i64]/Array[u64]/Array[f64]
    // buffers at cap * 8). The buffer grow-to-class cap fill added its
    // +36 (the string-array push body's growth computes class_index and
    // class_size above the fine band instead of doubling unconditionally
    // — the string lever's law generalized to array buffers).
    // +91 on the two movers master's own lanes landed (6203 → 6294,
    // re-recorded with compile+run evidence: the program answers 4 and
    // reads zero live objects on the recording build and this one alike,
    // and the count compiles deterministically): rho_drop's dispatch
    // became a dense br_table over the tag (the rcalloc lane's jump
    // table — the arm bodies are the disposal branches the walk always
    // carried, behavior identical by construction, the differential set
    // in lab/results/rcalloc-jumptable-ab.json), and main's boxed-option
    // hand-off rides the escape carrier chain (the redcompiler cures —
    // for-in strength registers keep their carriers, the hoist
    // rebound-source dup-before-init cure), whose copy-then-zero moves
    // are the +1081 of WAT main grew. The nullable-pointer Option repr
    // (EnumDef.niche) is the current mover: this module's Option[string]
    // takes the niche, so find's Some loses its rho_alloc call and the
    // niche def's drop-walk arm skips the br_table (6294 -> 6225,
    // re-measured on this composite with the run answering 4 and zero live
    // objects).
    assert.equal(result.wasm!.length, 6225);

    await runMain(src, 4);
  });

  it("a boxed enum's method and match surface is unchanged", async () => {
    const src = `
      fn pick(names: Array[string]) -> Result[string, string] {
        if names.len() == 0 {
          return Err("empty");
        }
        Ok(names[0])
      }
      fn main() -> i32 {
        let mut acc = 0;
        let good = pick(["zeta"]);
        match good {
          Ok(s) => {
            acc += s.len();
          },
          Err(_) => {},
        }
        acc += pick([]).unwrapOr("xy").len();
        let o: Option[string] = Some("abcd");
        if o.isSome() {
          acc += o.unwrap().len();
        }
        acc
      }
    `;
    await runMain(src, 10);
  });

  it("a value-struct payload round-trips through locals, params, returns and heap fields", async () => {
    const src = `
      value struct Pt {
        x: i32,
        y: i32,
      }
      enum Shape {
        Cir(Pt),
        Origin,
      }
      struct Holder {
        s: Shape,
        n: i32,
      }
      fn grow(s: Shape, k: i32) -> Shape {
        match s {
          Shape.Cir(p) => Shape.Cir(Pt { x: p.x * k, y: p.y * k }),
          Shape.Origin => Shape.Origin,
        }
      }
      fn main() -> i32 {
        let mut h = Holder { s: Shape.Cir(Pt { x: 3, y: 5 }), n: 1 };
        h.s = grow(h.s, 2);
        let mut acc = h.n;
        match h.s {
          Shape.Cir(p) => {
            acc += p.x * 100 + p.y;
          },
          Shape.Origin => {},
        }
        h.s = Shape.Origin;
        match h.s {
          Shape.Cir(_) => {
            acc += 1000;
          },
          Shape.Origin => {},
        }
        acc
      }
    `;
    // 1 + 600 + 10 = 611 (the Origin store clears the circle)
    await runMain(src, 611);
  });

  it("a heap-struct field of inline-enum type moves with no RC traffic", async () => {
    const src = `
      struct Cell {
        v: Option[i32],
        tag: i32,
      }
      fn store(mut c: Cell, v: i32) {
        c.v = Some(v);
        c.tag = v;
      }
      fn load(c: Cell) -> i32 {
        c.v.unwrapOr(0) + c.tag
      }
      fn main() -> i32 {
        let mut c = Cell { v: None, tag: 0 };
        store(c, 41);
        load(c)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    // The same shape with a plain i32 field is the RC baseline: the inline
    // enum field adds exactly as much counter traffic as the scalar does —
    // none — where the boxed option would dup and drop a box per store.
    const scalarSrc = src
      .replaceAll("v: Option[i32]", "v: i32")
      .replaceAll("Some(v)", "v")
      .replaceAll("None", "0")
      .replaceAll("c.v.unwrapOr(0)", "c.v");
    const scalar = compile(scalarSrc);
    assert.equal(scalar.ok, true, JSON.stringify(scalar.diagnostics));
    assert.equal(
      rcTraffic(result.ir!, "load"),
      rcTraffic(scalar.ir!, "load"),
      "an inline-enum field read carries no counter traffic a scalar field does not",
    );
    assert.equal(heapAllocations(result.ir!, "store"), 0, "an inline-enum field store allocates nothing");
    await runMain(src, 82);
  });

  it("collection elements and closure captures ride the group law", async () => {
    // The old E0223 refusals turned into acceptance: an inline enum element
    // rides the group array (one packed group per slot, no header, no RC
    // word), and a captured inline enum packs its member words into the env
    // object's capture span — both leak-free, both zero-allocation past the
    // array's own shell.
    await runMain(`
      fn main() -> i32 {
        let mut xs: Array[Option[i32]] = Array.new();
        xs.push(Some(1));
        xs.push(None);
        let mut acc = 0;
        for v in xs {
          match v {
            Some(n) => { acc += n; }
            None => { acc += 100; }
          }
        }
        let held: Option[i32] = Some(5);
        let f = fn() -> i32 {
          match held {
            Some(v) => v,
            None => 0,
          }
        };
        acc * 10 + f()
      }
    `, 1015);
  });

  it("a mixed-width payload keeps every word bit-exact", async () => {
    const src = `
      enum Tag {
        T(i32),
      }
      enum Found {
        Yes(i64),
        No(Tag),
      }
      struct Slot {
        f: Found,
      }
      fn widen(f: Found) -> Found {
        match f {
          Found.Yes(v) => Found.Yes(v),
          Found.No(t) => Found.No(t),
        }
      }
      fn main() -> i64 {
        let mut s = Slot { f: Found.Yes(1234567890123) };
        s.f = widen(s.f);
        let mut acc: i64 = 0;
        match s.f {
          Found.Yes(v) => {
            acc += v;
          },
          Found.No(t) => {
            match t {
              Tag.T(n) => {
                acc += 0 - (n as i64);
              },
            }
          },
        }
        s.f = Found.No(Tag.T(9));
        match s.f {
          Found.Yes(_) => {
            acc += 1000000;
          },
          Found.No(t) => {
            match t {
              Tag.T(n) => {
                acc += (n * 100) as i64;
              },
            }
          },
        }
        acc
      }
    `;
    await runMain(src, 1234567891023);
  });

  it("inline enums cross calls as tag plus payload words, three calls deep", async () => {
    const src = `
      fn inner(scale: f64, v: Option[f64]) -> Option[f64] {
        match v {
          Some(x) => Some(x * scale),
          None => None,
        }
      }
      fn mid(scale: f64, v: Option[f64]) -> Option[f64] {
        inner(scale * 2.0, v)
      }
      fn outer(scale: f64, v: Option[f64]) -> f64 {
        match mid(scale, v) {
          Some(x) => x,
          None => 0 - 1.0,
        }
      }
      fn main() -> i32 {
        let a = outer(1.5, Some(2.0));
        let b = outer(1.5, None);
        let mut ok = 0;
        if a == 6.0 {
          ok += 1;
        }
        if b == 0.0 - 1.0 {
          ok += 1;
        }
        ok
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "inner"), 0);
    assert.equal(heapAllocations(result.ir, "mid"), 0);
    assert.equal(heapAllocations(result.ir, "outer"), 0);
    await runMain(src, 2);
  });

  // The self-reference refusal: an enum whose payload closure reaches the
  // enum's own def (`Json.Cell(Json)`, a cycle through value structs) has no
  // finite flat member list, so the INLINE lever refuses it and the whole
  // family keeps the boxed layout, whose slots measure payload pointers.
  // The stamp sites are order-independent — the collection re-layout and the
  // final sweep both refuse, whichever member laid out first.
  it("keeps a self-referential family boxed and correct", async () => {
    await runMain(
      `
      enum Json { Null, Int(i32), Cell(Json) }
      fn depth(j: Json) -> i32 {
        return match j {
          Json.Null => 1,
          Json.Int(_) => 1,
          Json.Cell(inner) => 1 + depth(inner),
        };
      }
      fn main() -> i32 {
        let j = Json.Cell(Json.Cell(Json.Int(5)));
        return depth(j);
      }
    `,
      3,
    );
    // A cycle THROUGH a value struct refuses the same way: A's payload is a
    // value struct whose field is A again — the flat list would never end.
    await runMain(
      `
      enum A { X(B), Stop }
      struct B { a: A }
      fn sum(a: A) -> i32 {
        return match a {
          A.X(b) => 1 + sum(b.a),
          A.Stop => 0,
        };
      }
      fn main() -> i32 {
        let v = A.X(B { a: A.X(B { a: A.Stop }) });
        return sum(v);
      }
    `,
      2,
    );
  });

  // An ACYLCIC payload enum with a heap-payload variant beside scalar
  // variants keeps the guarded inline layout: the boxed payload rides the
  // guarded handle word, the refusal answers only for true cycles.
  it("keeps an acyclic guarded family inline", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      fn get(h: Hold) -> i64 {
        return match h {
          Hold.Some(n) => n.v as i64,
          Hold.None => 0 - 1,
          Hold.Pair(w) => w,
        };
      }
      fn main() -> i32 {
        let h = Hold.Some(Node { v: 21 });
        let p = Hold.Pair(9 as i64);
        let n = Hold.None;
        let mut acc = 0;
        acc += get(h) as i32;
        acc += get(p) as i32;
        acc += get(n) as i32;
        return acc;
      }
    `,
      21 + 9 - 1,
    );
  });
});

describe("inline enums: the cyclic-flat-form refusal", () => {
  // A variant payload whose flat member form is cyclic — the enum holding
  // itself, directly or through other value groups — has no finite flat
  // spelling: each level's width needs the next level's. The qualification
  // must refuse the shape (the boxed layout, whose pointer payload breaks
  // the cycle, is the one repr a recursive payload has); stamping the
  // truncated inline answer miscompiled — the flattened member list read as
  // the tag word alone, constructors silently dropped the inner values, and
  // payload reads addressed locals the layout never wrote.
  it("a self-payload variant keeps the boxed layout and the values whole", async () => {
    const src = `
      enum Chain {
        End,
        Link(Chain),
      }
      fn unwind(c: Chain, steps: i32) -> i32 {
        match c {
          Chain.End => { steps }
          Chain.Link(rest) => { unwind(rest, steps + 1) }
        }
      }
      fn main() -> i32 {
        let c0 = Chain.End;
        let c1 = Chain.Link(c0);
        let c2 = Chain.Link(c1);
        let c3 = Chain.Link(c2);
        let d = unwind(c3, 0);
        println(d);
        d
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    assert.ok(result.ir !== undefined);
    // The boxed layout: every Link constructor allocates, and the RC
    // families run over the pointers (a truncated inline stamp allocated
    // nothing here at all).
    assert.ok(heapAllocations(result.ir!, "main") > 0, "a cyclic-payload enum must stay boxed (allocating)");
    assert.ok(rcTraffic(result.ir!, "main") > 0, "the boxed chain's pointers must carry counter traffic");
    await runMain(src, 3);
  });

  it("a heap struct holding the cyclic enum copies and drops the pointer", async () => {
    const src = `
      enum Chain {
        End,
        Link(Chain),
      }
      struct Holder {
        c: Chain,
      }
      fn unwind(c: Chain, steps: i32) -> i32 {
        match c {
          Chain.End => { steps }
          Chain.Link(rest) => { unwind(rest, steps + 1) }
        }
      }
      fn main() -> i32 {
        let h = Holder { c: Chain.Link(Chain.End) };
        let d = unwind(h.c, 0);
        println(d);
        d
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    assert.ok(result.ir !== undefined);
    assert.ok(heapAllocations(result.ir!, "main") >= 2, "the holder and the Link must both allocate");
    await runMain(src, 1);
  });

  it("mutually recursive enums keep the boxed layouts and the values whole", async () => {
    const src = `
      enum A {
        AEnd,
        AVia(B),
      }
      enum B {
        BEnd,
        BVia(A),
      }
      fn unwindA(a: A, n: i32) -> i32 {
        match a {
          A.AEnd => { n }
          A.AVia(b) => { unwindB(b, n + 1) + 0 }
        }
      }
      fn unwindB(b: B, n: i32) -> i32 {
        match b {
          B.BEnd => { n }
          B.BVia(a) => { unwindA(a, n + 1) + 0 }
        }
      }
      fn main() -> i32 {
        let a = A.AVia(B.BVia(A.AEnd));
        let d = unwindA(a, 0);
        println(d);
        d
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    await runMain(src, 2);
  });

  it("a value struct cannot hold the cyclic enum (E0220, the boxed layout named)", () => {
    // The field law consults the enum's final layout: the cyclic refusal
    // keeps Chain boxed, so the field is heap-typed and refuses exactly as
    // it would for any other boxed enum.
    const errs = check(`
      enum Chain {
        End,
        Link(Chain),
      }
      value struct V {
        c: Chain,
      }
      fn main() -> i32 {
        let v = V { c: Chain.End };
        return 0;
      }
    `).diagnostics.filter((d) => d.severity === "error");
    const hit = errs.find((e) => e.code === "E0220" && e.message.includes("field 'c' of value struct 'V'"));
    assert.ok(hit !== undefined, `expected the value-struct field refusal, got: ${JSON.stringify(errs)}`);
    assert.ok(hit!.message.includes("cannot hold 'Chain'"));
    assert.ok(hit!.message.includes("use a plain struct for heap-typed fields"));
  });

  it("legal nested inline enums stay inline beside the refusal", async () => {
    // The refusal is not a blanket on inline-enum payloads: a non-cyclic
    // inline payload still qualifies, allocation-free end to end.
    const src = `
      enum Inner {
        One(i32),
      }
      enum Outer {
        Wrapped(Inner),
        Empty,
      }
      fn main() -> i32 {
        let o = Outer.Wrapped(Inner.One(7));
        let mut acc = 0;
        match o {
          Outer.Wrapped(inner) => {
            match inner {
              Inner.One(n) => { acc = n; }
            }
          },
          Outer.Empty => { acc = 0 - 1; }
        }
        acc
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "main"), 0, "legal inline nesting must not box");
    await runMain(src, 7);
  });
});

describe("inline enums: the embedded guarded capture", () => {
  // The shapes the type law allows: a value struct (through any finite
  // depth of value-struct members) over a guarded inline enum, captured
  // whole by an ordinary closure. The env span owns the group's words, so
  // the closure drop arm releases every embedded handle word depth-first
  // under its own group's tag — the uncured tree leaked the Node here
  // (live == 1 after main) whenever the closure read no enum member, and
  // dropped it early (before a second read) when it did. `runMain`'s
  // zero-live pin plus the RC balance are the leak law.

  it("releases a captured struct's embedded payload the closure never reads", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        let f = fn() -> i32 { return cap.n; };
        return f() + f();
      }
    `,
      6,
    );
  });

  it("releases a nested capture's embedded payload depth-first", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      value struct Outer { cap: Cap, m: i32 }
      fn main() -> i32 {
        let o = Outer { cap: Cap { e: Hold.Some(Node { v: 11 }), n: 3 }, m: 1 };
        let f = fn() -> i32 { return o.cap.n + o.m; };
        return f();
      }
    `,
      4,
    );
  });

  it("releases a mut capture's cell-held embedded payload", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let mut cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        let f = fn() -> i32 { return cap.n; };
        let a = f();
        let b = f();
        return a * 100 + b;
      }
    `,
      303,
    );
  });

  it("keeps the loop's per-iteration reads balanced", async () => {
    await runMain(
      `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 3 }), n: 3 };
        let f = fn() -> i32 {
          return match cap.e {
            Hold.Some(node) => node.v,
            Hold.None => 0,
            Hold.Pair(w) => w as i32,
          };
        };
        let mut acc = 0;
        for mut i in 0..5 {
          acc += f();
        }
        return acc;
      }
    `,
      15,
    );
  });

  // The positive-value pin with the drop count: two reads of the captured
  // enum through the closure — each read's copy takes its own count (the
  // embedded copy bump), the copy's release consumes it, and the env's
  // death releases the env's own — so the values stay exact, the handle
  // dies exactly once (one NODE-DROP, at the env's death), and a second
  // read answers the still-live payload.
  it("reads the captured enum exactly twice and drops the payload once", async () => {
    const src = `
      struct Node { v: i32 }
      impl Drop for Node {
        fn drop(mut self) { print("NODE-DROP"); }
      }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Some(Node { v: 7 }), n: 3 };
        let f = fn() -> i32 {
          return match cap.e {
            Hold.Some(node) => node.v,
            Hold.None => 0,
            Hold.Pair(w) => w as i32,
          };
        };
        let a = f();
        let b = f();
        return a * 100 + b;
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
    let stdout = "";
    const instance = await instantiateRho(result.wasm!.slice(), (t) => {
      stdout += t;
    });
    assert.equal((instance.exports["main"] as () => number)(), 707);
    assert.equal(stdout, "NODE-DROP", `the payload drops exactly once, got: ${stdout}`);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  // The boundary the cure states: a value struct whose members reach a
  // guarded enum cannot ride a fixed array or a growable array slot — the
  // type law refuses both spellings (E0219), so the walk never meets one.
  it("refuses the array shapes the walk need not handle", () => {
    const prefix = `
      struct Node { v: i32 }
      enum Hold { Some(Node), None, Pair(i64) }
      value struct Cap { e: Hold, n: i32 }
    `;
    for (const src of [
      `${prefix}\n fn main() -> i32 { let xs = [Cap { e: Hold.None, n: 1 }; 2]; return xs[0].n; }`,
      `${prefix}\n fn main() -> i32 { let xs: Array[Cap] = Array.new(); return 0; }`,
    ]) {
      const res = check(src);
      assert.equal(res.ok, false, `expected a compile error: ${src}`);
      assert.ok(
        res.diagnostics.some((d) => d.severity === "error" && d.code === "E0219"),
        `expected E0219, got: ${JSON.stringify(res.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The guarded slot's word width: a slot position one variant fills with
// f64 and another with a heap handle spells the union word i64 — the guard
// ops' canonical spelling (the handle rides the wide word's low half and
// every guarded load wraps) — never the f64 the 8-byte width-union winner
// would spell, which emitted a module the engine refused (the guard
// expansions read the word i64). The f64 variant's stores and loads ride
// the emitter's width casts, bit-exact both ways, so every payload — ±0,
// ±inf and NaN included — reads back bit-exact through the i64-spelled
// word.
// ---------------------------------------------------------------------------

describe("inline enums: the guarded slot's word spells i64", () => {
  it("the guarded slot's first word spells i64, never the f64 width-union winner", () => {
    // The width law's layout unit pin, read off the real lowering: Hold's
    // slot 0 is guarded (Tagged's string is the heap handle) while Wide's
    // f64 wins the width union — the union word must still spell i64.
    const res = check(`enum Hold { Wide(f64), Tagged(string) } fn main() -> i32 { let h = Hold.Wide(1.5); return 0; }`);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    let def: EnumDef | undefined;
    for (const f of ir.funcs) {
      for (const l of f.locals) {
        const t = l.type;
        if (t !== undefined && t.kind === "enum" && t.def.name === "Hold") def = t.def;
      }
    }
    assert.ok(def !== undefined, "the compiled IR carries the Hold def");
    assert.equal(def.inline, true, "Hold qualifies for the inline layout");
    const words = inlineEnumMembers(def).map((m) => m.wasm);
    assert.ok(words.includes("i64"), `the guarded slot's word is spelled i64, got: ${words.join(", ")}`);
    assert.ok(!words.includes("f64"), "no word spells f64 — the guard ops read i64");
    const guards = inlineEnumGuardSlots(def);
    assert.equal(guards.length, 1, "one guarded slot");
    assert.equal(guards[0]!.slot, 0, "the payload slot is guarded");
    assert.equal(guards[0]!.mask, 2, "the Tagged variant (index 1) is the heap one");
    assert.equal(guards[0]!.wide, true, "the slot rides the wide (i64) spelling");
  });

  it("enum Hold { Wide(f64), Tagged(string) } runs both variants leak-free with every f64 payload bit-exact", async () => {
    // The gate red's face, end to end: both variants constructed, the f64
    // payloads read back through the i64-spelled guarded word and compared
    // against their exact bit patterns — ±0 (the sign word survives the
    // i64 round trip), ±inf, and NaN (no float op touches the bits on the
    // way through, so the canonical quiet NaN arrives intact). Before the
    // cure this module failed the engine's validation (i32.wrap_i64 over
    // an f64 local).
    await runMain(
      `
      enum Hold { Wide(f64), Tagged(string) }
      fn main() -> i32 {
        let mut ok = 0;
        let a = Hold.Wide(1.5);
        match a { Hold.Wide(v) => { if v.toBits() == 4609434218613702656 { ok += 1; } }, Hold.Tagged(s) => {} }
        let b = Hold.Wide(-1.5);
        match b { Hold.Wide(v) => { if v.toBits() == -4613937818241073152 { ok += 1; } }, Hold.Tagged(s) => {} }
        let c = Hold.Wide(0.0);
        match c { Hold.Wide(v) => { if v.toBits() == 0 { ok += 1; } }, Hold.Tagged(s) => {} }
        let d = Hold.Wide(-0.0);
        match d { Hold.Wide(v) => { if v.toBits() == -9223372036854775808 { ok += 1; } }, Hold.Tagged(s) => {} }
        let e = Hold.Wide(1.0 / 0.0);
        match e { Hold.Wide(v) => { if v.toBits() == 9218868437227405312 { ok += 1; } }, Hold.Tagged(s) => {} }
        let f = Hold.Wide(-1.0 / 0.0);
        match f { Hold.Wide(v) => { if v.toBits() == -4503599627370496 { ok += 1; } }, Hold.Tagged(s) => {} }
        let g = Hold.Wide(0.0 / 0.0);
        match g { Hold.Wide(v) => { if v.toBits() == 9221120237041090560 { ok += 1; } }, Hold.Tagged(s) => {} }
        let t = Hold.Tagged("guard");
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "guard" { ok += 1; } } }
        ok
      }
    `,
      8,
    );
  });

  it("the guarded payloads round-trip bit-exact through a guarded group array", async () => {
    // The array element law's face: Array[Hold] stores the guarded groups
    // inline, so the f64 word rides the guarded element copy too — the
    // same width law one level down, leak-free with the string variant
    // stored beside the float ones.
    await runMain(
      `
      enum Hold { Wide(f64), Tagged(string) }
      fn main() -> i32 {
        let mut arr: Array[Hold] = Array.new();
        arr.push(Hold.Wide(1.5));
        arr.push(Hold.Wide(-0.0));
        arr.push(Hold.Wide(0.0 / 0.0));
        arr.push(Hold.Tagged("kept"));
        let mut ok = 0;
        match arr[0] { Hold.Wide(v) => { if v.toBits() == 4609434218613702656 { ok += 1; } }, Hold.Tagged(s) => {} }
        match arr[1] { Hold.Wide(v) => { if v.toBits() == -9223372036854775808 { ok += 1; } }, Hold.Tagged(s) => {} }
        match arr[2] { Hold.Wide(v) => { if v.toBits() == 9221120237041090560 { ok += 1; } }, Hold.Tagged(s) => {} }
        match arr[3] { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "kept" { ok += 1; } } }
        ok
      }
    `,
      4,
    );
  });

  it("the guarded word's copies and releases ride the guarded ops", () => {
    // The rc-traffic pin, the guarded layout's own spelling: main's body
    // carries dupGuarded bumps for the guarded copies and dropGuarded
    // releases at the frame end — the plain dup/drop pair would speak no
    // tag guard.
    const result = compile(
      `
      enum Hold { Wide(f64), Tagged(string) }
      fn main() -> i32 {
        let a = Hold.Wide(1.5);
        let t = Hold.Tagged("guard");
        let mut ok = 0;
        match a { Hold.Wide(v) => { if v.toBits() == 4609434218613702656 { ok += 1; } }, Hold.Tagged(s) => {} }
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "guard" { ok += 1; } } }
        ok
      }
    `,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main !== undefined, "expected main in the IR");
    let dupGuarded = 0;
    let dropGuarded = 0;
    const walk = (instrs: { k: string }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "dupGuarded") dupGuarded += 1;
        if (ins.k === "dropGuarded") dropGuarded += 1;
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
          if (sub !== undefined) walk(sub);
        }
      }
    };
    walk(main.body);
    assert.ok(dupGuarded >= 1, "the guarded copies bump through dupGuarded");
    assert.ok(dropGuarded >= 1, "the guarded releases walk through dropGuarded");
  });

  // The f32 twin of the width law: the guard letters carry no f32 word (a
  // guarded member rides O, the 4-byte i32 slot, or Q, the 8-byte i64
  // slot), so an f32 width-union winner spelling the guarded slot's first
  // word f32 handed the group-array helpers a Q (i64) signature over f32
  // member rows and locals — the module refused at the engine (`call
  // expected type i64, found local.get of type f32`). The law's own width:
  // the first word spells i64 whenever the slot guards and a float won the
  // union. The order law: NO ordering spells f32 — the f32-first ordering's
  // winner rides the i64 rewrite (wide), and the string-first ordering's
  // i32 tie winner keeps the 4-byte O slot whose one word the handle fills
  // exactly (both orderings construct and run green — the original bug was
  // order-dependent: only the f32-first spelling emitted).
  it("the guarded slot's first word spells i64 for an f32 width-union winner, no ordering spells f32", () => {
    for (const [decl, expectedMask, expectedWord, expectedWide] of [
      ["enum Hold { Wide(f32), Tagged(string) }", 2, "i64", true],
      ["enum Hold { Tagged(string), Wide(f32) }", 1, "i32", false],
    ] as const) {
      const res = check(`${decl} fn main() -> i32 { let a = Hold.Wide(1.5); return 0; }`);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
      const ir = lowerModule(res);
      let def: EnumDef | undefined;
      for (const f of ir.funcs) {
        for (const l of f.locals) {
          const t = l.type;
          if (t !== undefined && t.kind === "enum" && t.def.name === "Hold") def = t.def;
        }
      }
      assert.ok(def !== undefined, "the compiled IR carries the Hold def");
      assert.equal(def.inline, true, "Hold qualifies for the inline layout");
      const words = inlineEnumMembers(def).map((m) => m.wasm);
      assert.ok(!words.includes("f32"), `no word spells f32 in either ordering, got: ${words.join(", ")}`);
      assert.equal(words[1], expectedWord, `the guarded slot's word spells ${expectedWord}`);
      const guards = inlineEnumGuardSlots(def);
      assert.equal(guards.length, 1, "one guarded slot");
      assert.equal(guards[0]!.slot, 0, "the payload slot is guarded");
      assert.equal(guards[0]!.mask, expectedMask, "the heap variant carries the guard mask's own bit");
      assert.equal(guards[0]!.wide, expectedWide, `the slot rides the ${expectedWord} word's own width class`);
    }
  });

  it("enum Hold { Wide(f32), Tagged(string) } runs both variants leak-free with every f32 payload bit-exact", async () => {
    // The f32 twin's gate red's face, end to end: both variants constructed,
    // the f32 payloads read back through the i64-spelled guarded word and
    // compared against their exact bit patterns — ±0 (the sign word
    // survives the i64 round trip), ±inf, the canonical NaN, the subnormal
    // extremes, and a negative non-power value by value equality. The bit
    // pins ride the f32-exact integer constants (the same convention the
    // f64 twin's pins keep). Before the cure this shape compiled but the
    // group-array helpers refused the module (an i64 slot over f32 rows).
    await runMain(
      `
      enum Hold { Wide(f32), Tagged(string) }
      fn main() -> i32 {
        let mut ok = 0;
        let a = Hold.Wide(1.5);
        match a { Hold.Wide(v) => { if v.toBits() == 1069547520 { ok += 1; } }, Hold.Tagged(s) => {} }
        let b = Hold.Wide(-2.25);
        match b { Hold.Wide(v) => { if v == -2.25 { ok += 1; } }, Hold.Tagged(s) => {} }
        let c = Hold.Wide(0.0);
        match c { Hold.Wide(v) => { if v.toBits() == 0 { ok += 1; } }, Hold.Tagged(s) => {} }
        let d = Hold.Wide(-0.0);
        match d { Hold.Wide(v) => { if v.toBits() == -2147483648 { ok += 1; } }, Hold.Tagged(s) => {} }
        let e = Hold.Wide(1.0 / 0.0);
        match e { Hold.Wide(v) => { if v.toBits() == 2139095040 { ok += 1; } }, Hold.Tagged(s) => {} }
        let f = Hold.Wide(-1.0 / 0.0);
        match f { Hold.Wide(v) => { if v.toBits() == -8388608 { ok += 1; } }, Hold.Tagged(s) => {} }
        let g = Hold.Wide(0.0 / 0.0);
        match g { Hold.Wide(v) => { if v.toBits() == 2143289344 { ok += 1; } }, Hold.Tagged(s) => {} }
        let h = Hold.Wide(1.0e-45);
        match h { Hold.Wide(v) => { if v.toBits() == 1 { ok += 1; } }, Hold.Tagged(s) => {} }
        let i = Hold.Wide(-1.0e-45);
        match i { Hold.Wide(v) => { if v.toBits() == -2147483647 { ok += 1; } }, Hold.Tagged(s) => {} }
        let t = Hold.Tagged("guard");
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "guard" { ok += 1; } } }
        ok
      }
    `,
      10,
    );
  });

  it("enum Hold { Tagged(string), Wide(f32) } runs both variants leak-free with every f32 payload bit-exact", async () => {
    // The order twin: the string declared FIRST, the f32 winner second —
    // the same bits through the same i64-spelled word, the order law's
    // other face.
    await runMain(
      `
      enum Hold { Tagged(string), Wide(f32) }
      fn main() -> i32 {
        let mut ok = 0;
        let a = Hold.Wide(1.5);
        match a { Hold.Wide(v) => { if v.toBits() == 1069547520 { ok += 1; } }, Hold.Tagged(s) => {} }
        let b = Hold.Wide(-2.25);
        match b { Hold.Wide(v) => { if v == -2.25 { ok += 1; } }, Hold.Tagged(s) => {} }
        let c = Hold.Wide(0.0);
        match c { Hold.Wide(v) => { if v.toBits() == 0 { ok += 1; } }, Hold.Tagged(s) => {} }
        let d = Hold.Wide(-0.0);
        match d { Hold.Wide(v) => { if v.toBits() == -2147483648 { ok += 1; } }, Hold.Tagged(s) => {} }
        let e = Hold.Wide(1.0 / 0.0);
        match e { Hold.Wide(v) => { if v.toBits() == 2139095040 { ok += 1; } }, Hold.Tagged(s) => {} }
        let f = Hold.Wide(-1.0 / 0.0);
        match f { Hold.Wide(v) => { if v.toBits() == -8388608 { ok += 1; } }, Hold.Tagged(s) => {} }
        let g = Hold.Wide(0.0 / 0.0);
        match g { Hold.Wide(v) => { if v.toBits() == 2143289344 { ok += 1; } }, Hold.Tagged(s) => {} }
        let h = Hold.Wide(1.0e-45);
        match h { Hold.Wide(v) => { if v.toBits() == 1 { ok += 1; } }, Hold.Tagged(s) => {} }
        let i = Hold.Wide(-1.0e-45);
        match i { Hold.Wide(v) => { if v.toBits() == -2147483647 { ok += 1; } }, Hold.Tagged(s) => {} }
        let t = Hold.Tagged("guard");
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "guard" { ok += 1; } } }
        ok
      }
    `,
      10,
    );
  });

  it("the f32 payloads round-trip bit-exact through a guarded group array", async () => {
    // The array element law's face — the engine refusal's own: Array[Hold]
    // stores the guarded groups inline, the f32 word rides the guarded
    // element copy through the Q (i64) slot, leak-free with the string
    // variant stored beside the float ones.
    await runMain(
      `
      enum Hold { Wide(f32), Tagged(string) }
      fn main() -> i32 {
        let mut arr: Array[Hold] = Array.new();
        arr.push(Hold.Wide(1.5));
        arr.push(Hold.Wide(-0.0));
        arr.push(Hold.Wide(0.0 / 0.0));
        arr.push(Hold.Tagged("kept"));
        let mut ok = 0;
        match arr[0] { Hold.Wide(v) => { if v.toBits() == 1069547520 { ok += 1; } }, Hold.Tagged(s) => {} }
        match arr[1] { Hold.Wide(v) => { if v.toBits() == -2147483648 { ok += 1; } }, Hold.Tagged(s) => {} }
        match arr[2] { Hold.Wide(v) => { if v.toBits() == 2143289344 { ok += 1; } }, Hold.Tagged(s) => {} }
        match arr[3] { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "kept" { ok += 1; } } }
        ok
      }
    `,
      4,
    );
  });

  it("the f32 payloads survive a value-struct embed and a call boundary", async () => {
    // The copy law's faces the width casts ride: a value struct embeds the
    // guarded enum (its members splice the i64 word beside the struct's own
    // — the groupGet/groupInit reinterprets), and a call flattens the group
    // over the declared i64 spelling both ways. The negative payload pins
    // value equality (the exact bit word the i64 spelling carries); the
    // string variant rides along so the guard's masks stay live.
    await runMain(
      `
      enum Hold { Wide(f32), Tagged(string) }
      value struct Cap { e: Hold, n: i32 }
      fn widen(a: Hold) -> Hold { return a; }
      fn main() -> i32 {
        let cap = Cap { e: Hold.Wide(1.5), n: 3 };
        let mut ok = 0;
        match cap.e { Hold.Wide(v) => { if v.toBits() == 1069547520 { ok += 1; } }, Hold.Tagged(s) => {} }
        let b = widen(Hold.Wide(-2.25));
        match b { Hold.Wide(v) => { if v == -2.25 { ok += 1; } }, Hold.Tagged(s) => {} }
        let u = widen(Hold.Tagged("call"));
        match u { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "call" { ok += 1; } } }
        ok
      }
    `,
      3,
    );
  });

  it("the f32 guarded word's copies and releases ride the guarded ops", async () => {
    // The rc-traffic pin, the f32 twin's spelling: the guarded layout's
    // dup/drop pair speaks the tag guard, the balance verifier holds, and
    // the run is leak-free.
    const result = compile(
      `
      enum Hold { Wide(f32), Tagged(string) }
      fn main() -> i32 {
        let a = Hold.Wide(1.5);
        let t = Hold.Tagged("guard");
        let mut ok = 0;
        match a { Hold.Wide(v) => { if v.toBits() == 1069547520 { ok += 1; } }, Hold.Tagged(s) => {} }
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s == "guard" { ok += 1; } } }
        ok
      }
    `,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const main = result.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main !== undefined, "expected main in the IR");
    let dupGuarded = 0;
    let dropGuarded = 0;
    const walk = (instrs: { k: string }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "dupGuarded") dupGuarded += 1;
        if (ins.k === "dropGuarded") dropGuarded += 1;
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
          if (sub !== undefined) walk(sub);
        }
      }
    };
    walk(main.body);
    assert.ok(dupGuarded >= 1, "the guarded copies bump through dupGuarded");
    assert.ok(dropGuarded >= 1, "the guarded releases walk through dropGuarded");
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 2);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

// ---------------------------------------------------------------------------
// The guarded group array's disposal law: a GROWABLE Array[GuardedEnum]'s
// buffer dies with every element's handle word released exactly once —
// through the bracket literal (whose element type is INFERRED, so the mint
// cannot wait for the `Array[T]` type-expression choke point), through the
// set spellings' overwrite releases (the trailing mask word the bodies read
// under the OLD element tag), through the get spellings' dup (the read owns
// a fresh count), and through the fill constructor (the caller's
// transferred reference paints slot 0, every later slot dups). The uncured
// tree answered every one of these faces with live objects left behind —
// or, worse, with the read handing out an unowned copy the first overwrite
// freed. The negative face rides the type law: a guarded element refuses
// the repeat literal `[v; N]` (the fixed array's runtime-index families
// move member words raw) exactly as the `[T; N]` type slot refuses it.
// ---------------------------------------------------------------------------

describe("inline enums: the guarded group array's disposal law", () => {
  const FIXTURE = `
    struct S3 { name: string, n: i32 }
    impl Drop for S3 {
      fn drop(mut self) { println("S3-DROP " + self.name); }
    }
    enum Opt { Some(S3), None }
  `;

  /** Compile the fixture's main, run it, and answer the run's facts. */
  async function runFixture(body: string): Promise<{ value: number; stdout: string; live: number }> {
    const result = compile(`${FIXTURE}\n${body}`);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    let stdout = "";
    const instance = await instantiateRho(result.wasm!.slice(), (t) => {
      stdout += t;
    });
    const value = (instance.exports["main"] as () => number)();
    return { value, stdout, live: (instance.exports["__rho_live_objects"] as () => number)() };
  }

  it("the un-annotated bracket literal mints the guarded shape and dies leak-free without reading", async () => {
    // The mint's own face: the literal's element type is INFERRED from the
    // first element, so no `Array[T]` type expression ever resolves — the
    // checker must mint the guarded array tag beside the literal's element
    // gate. Without it the array allocated under the plain scalar tag, the
    // disposal walk's guarded arm was dead code for it, and the payload
    // survived the buffer's death (`live` = 1, no hook). The mint is
    // visible in the module's shape rows; the run holds the leak law.
    const result = check(`${FIXTURE}\n fn main() -> i32 { let s = S3 { name: "lit", n: 9 }; let arr = [Opt.Some(s), Opt.None]; return 0; }`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const ir = lowerModule(result);
    const shapes = ir.guardedGroupArrays ?? [];
    assert.equal(shapes.length, 1, "the literal's element type mints the guarded shape");
    assert.equal(shapes[0]!.stride, 8, "the element rides one tag word plus one handle word");
    assert.deepEqual(shapes[0]!.guardMembers, [{ offset: 4, mask: 1, wide: false }], "Some (variant 0) is the guarded variant");
    const { live, stdout } = await runFixture(
      `fn main() -> i32 { let s = S3 { name: "lit", n: 9 }; let arr = [Opt.Some(s), Opt.None]; return 0; }`,
    );
    assert.equal(stdout, "S3-DROP lit\n", "the hook fires exactly once, at the buffer's death");
    assert.equal(live, 0);
  });

  it("the growable array's overwrite releases the old element's handle — sugar and set method alike", async () => {
    // The set spellings' trailing word is the element's variant MASK (the
    // plain family's no-op heap flag rides the same slot): the body
    // releases the OLD element's handle word under the OLD element tag
    // before any store. The uncured tree passed the heap flag (0 for a
    // guarded inline enum) and both releases died — every overwritten
    // handle leaked. Both spellings release here: a's hook at the first
    // overwrite, b's at the second, c's at the buffer's death.
    const { live, stdout } = await runFixture(
      `fn main() -> i32 {
         let mut arr: Array[Opt] = Array.new();
         arr.push(Opt.Some(S3 { name: "a", n: 1 }));
         arr.push(Opt.Some(S3 { name: "b", n: 2 }));
         arr[0] = Opt.None;
         arr[1] = Opt.Some(S3 { name: "c", n: 3 });
         arr.set(0, Opt.None);
         return 0;
       }`,
    );
    assert.equal(stdout, "S3-DROP a\nS3-DROP b\nS3-DROP c\n", "every overwritten and surviving handle releases exactly once");
    assert.equal(live, 0);
  });

  it("the indexed read dups the handle: the read survives the slot's overwrite and the churn", async () => {
    // The get spellings' dup face: the read owns a fresh count, so the
    // slot's later release must NOT free the read value. The churn
    // allocates same-class blocks after the overwrite — a missing dup
    // would leave `v` pointing at the freed block the churn reused, and
    // the re-read would answer the churned payload, not 5.
    const { value, stdout, live } = await runFixture(
      `fn main() -> i32 {
         let mut arr: Array[Opt] = Array.new();
         arr.push(Opt.Some(S3 { name: "a", n: 5 }));
         let v = arr[0];
         arr[0] = Opt.None;
         let mut junk: Array[Opt] = Array.new();
         junk.push(Opt.Some(S3 { name: "q", n: 90 }));
         junk.push(Opt.Some(S3 { name: "r", n: 91 }));
         let mut acc = 0;
         match v { Opt.Some(s) => { acc = s.n; } Opt.None => { acc = 0; } }
         if acc == 5 { acc } else { println("WRONG"); 0 - 1 }
       }`,
    );
    assert.equal(value, 5, "the read answers its own value after the overwrite and the churn");
    assert.ok(stdout.includes("S3-DROP a\n"), "the overwritten slot's handle releases");
    assert.equal(live, 0);
  });

  it("the fill constructor paints the transferred reference once and dups the rest", async () => {
    // `Array.new(count, value)`'s group law: the caller transfers ONE
    // reference, slot 0 takes it, every later slot takes a `rho_dup` under
    // the element tag's guard — the heap `rho_array_fill_val_h` twin's
    // law. The pre-cure body's guarded dup never fired (the fill's ptr
    // local shared the mask param's slot), so every slot shared the one
    // count and the disposal freed the first slot's object under the
    // others. Both spellings hold the law: the hook fires once, at the
    // buffer's death.
    const annotated = await runFixture(
      `fn main() -> i32 {
         let v = Opt.Some(S3 { name: "f", n: 1 });
         let arr: Array[Opt] = Array.new(3, v);
         return 0;
       }`,
    );
    assert.equal(annotated.stdout, "S3-DROP f\n", "the hook fires exactly once, at the buffer's death");
    assert.equal(annotated.live, 0);
    // The un-annotated spelling derives its element type from the fill
    // value — the mint rides the derived-element gate, not a type slot.
    const derived = await runFixture(
      `fn main() -> i32 {
         let v = Opt.Some(S3 { name: "g", n: 1 });
         let arr = Array.new(3, v);
         return 0;
       }`,
    );
    assert.equal(derived.stdout, "S3-DROP g\n");
    assert.equal(derived.live, 0);
  });

  it("refuses the repeat literal's guarded element with the type slot's own refusal", () => {
    // The negative face: `[v; N]` builds a FIXED array whose runtime-index
    // families move member words raw — no guard dup on a read, no guard
    // release on an overwrite — so a guarded element refuses there exactly
    // as the `[T; N]` type-expression slot refuses it (E0219). The
    // value-struct twin stays lawful: a plain group's words need no guard.
    const guarded = check(`${FIXTURE}\n fn main() -> i32 { let v = Opt.Some(S3 { name: "r", n: 1 }); let arr = [v; 3]; return 0; }`);
    assert.equal(guarded.ok, false, "the repeat literal must refuse a guarded element");
    const err = guarded.diagnostics.find((d) => d.severity === "error" && d.code === "E0219");
    assert.ok(err !== undefined, `expected E0219, got: ${JSON.stringify(guarded.diagnostics)}`);
    assert.match(err!.message, /tag-guarded lifecycle/);
    const valueStruct = check(`
      value struct P { n: i32 }
      fn main() -> i32 { let v = P { n: 3 }; let arr = [v; 3]; return arr[2].n; }
    `);
    assert.equal(valueStruct.ok, true, JSON.stringify(valueStruct.diagnostics));
  });
});

// ---------------------------------------------------------------------------
// DIAGNOSTIC (temporary, CI triage only): the same five guarded faces with
// per-arm return codes, so a hosted-x64 one-short answer names its arm.
// ---------------------------------------------------------------------------

describe("inline enums: DIAGNOSTIC per-arm codes", () => {
  async function expectZero(source: string): Promise<void> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const value = (instance.exports["main"] as () => number | bigint)();
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(
      value,
      0,
      `arm ${value}: ${{
        11: "f64 +1.5 bits", 12: "f64 -1.5 bits", 13: "f64 +0.0 bits", 14: "f64 -0.0 bits",
        15: "f64 +inf bits", 16: "f64 -inf bits", 17: "f64 NaN bits", 18: "f64 string",
        21: "f64 arr +1.5", 22: "f64 arr -0.0", 23: "f64 arr NaN", 24: "f64 arr string",
        31: "f32 +1.5", 32: "f32 -2.25 value", 33: "f32 +0.0", 34: "f32 -0.0", 35: "f32 +inf",
        36: "f32 -inf", 37: "f32 NaN", 38: "f32 subnormal+1e-45", 39: "f32 -subnormal",
        40: "f32 string",
        41: "f32o +1.5", 42: "f32o -2.25", 43: "f32o +0.0", 44: "f32o -0.0", 45: "f32o +inf",
        46: "f32o -inf", 47: "f32o NaN", 48: "f32o subnormal", 49: "f32o -subnormal",
        50: "f32o string",
        51: "f32 arr +1.5", 52: "f32 arr -0.0", 53: "f32 arr NaN", 54: "f32 arr string",
      }[Number(value)] ?? "unknown arm"} — live objects ${live}`,
    );
    assert.equal(live, 0, "program must end with zero live objects");
  }

  it("f64 scalar per-arm codes", async () => {
    await expectZero(`
      enum Hold { Wide(f64), Tagged(string) }
      fn main() -> i32 {
        let a = Hold.Wide(1.5);
        match a { Hold.Wide(v) => { if v.toBits() != 4609434218613702656 { return 11; } }, Hold.Tagged(s) => {} }
        let b = Hold.Wide(-1.5);
        match b { Hold.Wide(v) => { if v.toBits() != -4613937818241073152 { return 12; } }, Hold.Tagged(s) => {} }
        let c = Hold.Wide(0.0);
        match c { Hold.Wide(v) => { if v.toBits() != 0 { return 13; } }, Hold.Tagged(s) => {} }
        let d = Hold.Wide(-0.0);
        match d { Hold.Wide(v) => { if v.toBits() != -9223372036854775808 { return 14; } }, Hold.Tagged(s) => {} }
        let e = Hold.Wide(1.0 / 0.0);
        match e { Hold.Wide(v) => { if v.toBits() != 9218868437227405312 { return 15; } }, Hold.Tagged(s) => {} }
        let f = Hold.Wide(-1.0 / 0.0);
        match f { Hold.Wide(v) => { if v.toBits() != -4503599627370496 { return 16; } }, Hold.Tagged(s) => {} }
        let g = Hold.Wide(0.0 / 0.0);
        match g { Hold.Wide(v) => { if v.toBits() != 9221120237041090560 { return 17; } }, Hold.Tagged(s) => {} }
        let t = Hold.Tagged("guard");
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s != "guard" { return 18; } } }
        return 0;
      }
    `);
  });

  it("f64 array per-arm codes", async () => {
    await expectZero(`
      enum Hold { Wide(f64), Tagged(string) }
      fn main() -> i32 {
        let mut arr: Array[Hold] = Array.new();
        arr.push(Hold.Wide(1.5));
        arr.push(Hold.Wide(-0.0));
        arr.push(Hold.Wide(0.0 / 0.0));
        arr.push(Hold.Tagged("kept"));
        match arr[0] { Hold.Wide(v) => { if v.toBits() != 4609434218613702656 { return 21; } }, Hold.Tagged(s) => {} }
        match arr[1] { Hold.Wide(v) => { if v.toBits() != -9223372036854775808 { return 22; } }, Hold.Tagged(s) => {} }
        match arr[2] { Hold.Wide(v) => { if v.toBits() != 9221120237041090560 { return 23; } }, Hold.Tagged(s) => {} }
        match arr[3] { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s != "kept" { return 24; } } }
        return 0;
      }
    `);
  });

  it("f32 wide-first per-arm codes", async () => {
    await expectZero(`
      enum Hold { Wide(f32), Tagged(string) }
      fn main() -> i32 {
        let a = Hold.Wide(1.5);
        match a { Hold.Wide(v) => { if v.toBits() != 1069547520 { return 31; } }, Hold.Tagged(s) => {} }
        let b = Hold.Wide(-2.25);
        match b { Hold.Wide(v) => { if v != -2.25 { return 32; } }, Hold.Tagged(s) => {} }
        let c = Hold.Wide(0.0);
        match c { Hold.Wide(v) => { if v.toBits() != 0 { return 33; } }, Hold.Tagged(s) => {} }
        let d = Hold.Wide(-0.0);
        match d { Hold.Wide(v) => { if v.toBits() != -2147483648 { return 34; } }, Hold.Tagged(s) => {} }
        let e = Hold.Wide(1.0 / 0.0);
        match e { Hold.Wide(v) => { if v.toBits() != 2139095040 { return 35; } }, Hold.Tagged(s) => {} }
        let f = Hold.Wide(-1.0 / 0.0);
        match f { Hold.Wide(v) => { if v.toBits() != -8388608 { return 36; } }, Hold.Tagged(s) => {} }
        let g = Hold.Wide(0.0 / 0.0);
        match g { Hold.Wide(v) => { if v.toBits() != 2143289344 { return 37; } }, Hold.Tagged(s) => {} }
        let h = Hold.Wide(1.0e-45);
        match h { Hold.Wide(v) => { if v.toBits() != 1 { return 38; } }, Hold.Tagged(s) => {} }
        let i = Hold.Wide(-1.0e-45);
        match i { Hold.Wide(v) => { if v.toBits() != -2147483647 { return 39; } }, Hold.Tagged(s) => {} }
        let t = Hold.Tagged("guard");
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s != "guard" { return 40; } } }
        return 0;
      }
    `);
  });

  it("f32 tagged-first per-arm codes", async () => {
    await expectZero(`
      enum Hold { Tagged(string), Wide(f32) }
      fn main() -> i32 {
        let a = Hold.Wide(1.5);
        match a { Hold.Wide(v) => { if v.toBits() != 1069547520 { return 41; } }, Hold.Tagged(s) => {} }
        let b = Hold.Wide(-2.25);
        match b { Hold.Wide(v) => { if v != -2.25 { return 42; } }, Hold.Tagged(s) => {} }
        let c = Hold.Wide(0.0);
        match c { Hold.Wide(v) => { if v.toBits() != 0 { return 43; } }, Hold.Tagged(s) => {} }
        let d = Hold.Wide(-0.0);
        match d { Hold.Wide(v) => { if v.toBits() != -2147483648 { return 44; } }, Hold.Tagged(s) => {} }
        let e = Hold.Wide(1.0 / 0.0);
        match e { Hold.Wide(v) => { if v.toBits() != 2139095040 { return 45; } }, Hold.Tagged(s) => {} }
        let f = Hold.Wide(-1.0 / 0.0);
        match f { Hold.Wide(v) => { if v.toBits() != -8388608 { return 46; } }, Hold.Tagged(s) => {} }
        let g = Hold.Wide(0.0 / 0.0);
        match g { Hold.Wide(v) => { if v.toBits() != 2143289344 { return 47; } }, Hold.Tagged(s) => {} }
        let h = Hold.Wide(1.0e-45);
        match h { Hold.Wide(v) => { if v.toBits() != 1 { return 48; } }, Hold.Tagged(s) => {} }
        let i = Hold.Wide(-1.0e-45);
        match i { Hold.Wide(v) => { if v.toBits() != -2147483647 { return 49; } }, Hold.Tagged(s) => {} }
        let t = Hold.Tagged("guard");
        match t { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s != "guard" { return 50; } } }
        return 0;
      }
    `);
  });

  it("f32 array per-arm codes", async () => {
    await expectZero(`
      enum Hold { Wide(f32), Tagged(string) }
      fn main() -> i32 {
        let mut arr: Array[Hold] = Array.new();
        arr.push(Hold.Wide(1.5));
        arr.push(Hold.Wide(-0.0));
        arr.push(Hold.Wide(0.0 / 0.0));
        arr.push(Hold.Tagged("kept"));
        match arr[0] { Hold.Wide(v) => { if v.toBits() != 1069547520 { return 51; } }, Hold.Tagged(s) => {} }
        match arr[1] { Hold.Wide(v) => { if v.toBits() != -2147483648 { return 52; } }, Hold.Tagged(s) => {} }
        match arr[2] { Hold.Wide(v) => { if v.toBits() != 2143289344 { return 53; } }, Hold.Tagged(s) => {} }
        match arr[3] { Hold.Wide(v) => {}, Hold.Tagged(s) => { if s != "kept" { return 54; } } }
        return 0;
      }
    `);
  });
});
