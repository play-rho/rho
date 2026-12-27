import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult } from "../src/index.js";
import type { IrModule } from "../src/ir.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectE0214(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === "E0219" && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an E0219 naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-value-structs.rho"): Promise<{
  stdout: string;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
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
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stdout, ret, liveObjects: live() };
}

/** Every heap allocation shape the value lane must never emit. */
function heapAllocations(ir: IrModule): number {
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
  for (const f of ir.funcs) {
    if (f.extern !== undefined) continue;
    walk(f.body);
  }
  return n;
}

describe("value structs: the performance law", () => {
  it("a value-struct program compiles to zero heap allocations", async () => {
    const src = `
      value struct Point { x: i32, y: i32 }
      fn dot(p: Point, q: Point) -> i32 { p.x * q.x + p.y * q.y }
      fn main() -> i32 {
        let a = Point { x: 3, y: 4 };
        let mut b = a;
        b.x = 30;
        let c = dot(a, b);
        let d = Point { y: 9, ..b };
        c + d.x + d.y
      }
    `;
    const compiled = compile(src, { path: "value-structs.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    assert.equal(heapAllocations(compiled.ir), 0, "a value struct must never allocate");
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 145);
    assert.equal(liveObjects, 0);
  });

  it("a heap struct that CONTAINS value-struct fields allocates exactly one object", async () => {
    const src = `
      value struct Inner { a: i32, b: i64 }
      struct Outer { tag: i32, inner: Inner, name: string }
      fn main() -> i32 {
        let o = Outer { tag: 1, inner: Inner { a: 2, b: 3 }, name: "n" };
        o.tag + o.inner.a + o.inner.b as i32 + o.name.len()
      }
    `;
    const compiled = compile(src, { path: "value-structs-outer.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    // One allocStruct for the Outer object; nothing for the Inline fields.
    assert.equal(heapAllocations(compiled.ir), 1);
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 7);
    assert.equal(liveObjects, 0);
  });
});

describe("value structs: the copy law", () => {
  it("assignment copies field-wise: writing one binding never moves the other", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let a = P { x: 1, y: 2 };
        let mut b = a;
        b = a;
        b.x = 10;
        b.y = 20;
        let r = if a.x == 1 && a.y == 2 && b.x == 10 && b.y == 20 { 1 } else { 0 };
        r
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 1);
  });

  it("argument passing copies: the callee's member writes stay local", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn bump(p: P) -> i32 {
        let mut local = p;
        local.x = local.x * 100;
        local.x + local.y
      }
      fn main() -> i32 {
        let p = P { x: 3, y: 4 };
        let r = bump(p);
        if p.x != 3 { return -1; }
        r
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 304);
  });

  it("method receivers copy field-wise", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      impl P {
        fn dist2(self, o: P) -> i32 {
          let dx = self.x - o.x;
          let dy = self.y - o.y;
          dx * dx + dy * dy
        }
      }
      fn main() -> i32 {
        let a = P { x: 0, y: 0 };
        let b = P { x: 3, y: 4 };
        a.dist2(b)
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 25);
  });

  it("a value struct may be used again after every copy (the move law does not apply)", async () => {
    const src = `
      value struct P { x: i32 }
      fn take(p: P) -> i32 { p.x }
      fn main() -> i32 {
        let p = P { x: 7 };
        take(p) + take(p) + p.x
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 21);
  });

  it("copying OUT of a container is independent: heap field, tuple element, self-assign, swap", async () => {
    // Every read of a value-struct field copies the group: mutating the
    // copy must never reach back into the heap Holder, the heap tuple,
    // or the source binding — and a self-assign through the heap field
    // (h.p = h.p) copies onto itself without aliasing trouble.
    const src = `
      value struct P { x: i32, y: i32 }
      struct Holder { tag: i32, p: P }
      fn main() -> i32 {
        let mut h = Holder { tag: 1, p: P { x: 5, y: 6 } };
        let mut copy = h.p;
        copy.x = 100;
        copy.y = 200;
        let out1 = h.p.x == 5 && h.p.y == 6 && copy.x == 100 && copy.y == 200;
        let t = (P { x: 7, y: 8 }, P { x: 9, y: 10 });
        let mut tc = t.0;
        tc.x = 700;
        let out2 = t.0.x == 7 && t.0.y == 8 && tc.x == 700;
        h.p = h.p;
        let out3 = h.p.x == 5 && h.p.y == 6;
        let mut a = P { x: 1, y: 2 };
        let mut b = P { x: 3, y: 4 };
        let tmp = a;
        a = b;
        b = tmp;
        let out4 = a.x == 3 && a.y == 4 && b.x == 1 && b.y == 2;
        let r = if out1 && out2 && out3 && out4 { 1 } else { 0 };
        r
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 1);
  });
});

describe("value structs: fields, nesting, layout", () => {
  it("nested value structs flatten: reads, writes and update go member-wise", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      value struct Line { a: P, b: P }
      fn main() -> i32 {
        let l = Line { a: P { x: 1, y: 2 }, b: P { x: 3, y: 4 } };
        let m = Line { b: P { x: 30, y: 40 }, ..l };
        let r1 = m.a.y + m.b.x;
        let r2 = l.b.x;
        r1 * 100 + r2
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 3203);
  });

  it("i64 members ride the group as one local each, aligned in heap objects", async () => {
    const src = `
      value struct Big { w: i64, x: i32 }
      struct Outer { tag: i32, big: Big, tail: i64 }
      fn main() -> i32 {
        let mut o = Outer { tag: 1, big: Big { w: 5, x: 6 }, tail: 7 };
        o.big.w = 90;
        o.big.x = 10;
        (o.big.w as i32) + o.big.x + o.tag + (o.tail as i32)
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 108);
  });

  it("value-struct fields of a heap object write member-wise through the pointer", async () => {
    const src = `
      value struct V { a: i32, w: i64 }
      struct Mixed { name: string, v: V }
      fn take(v: V, s: string) -> i64 { v.w + v.a as i64 + s.len() as i64 }
      fn main() -> i32 {
        let mut m = Mixed { name: "abc", v: V { a: 10, w: 11 } };
        m.v.a = 12;
        (take(m.v, m.name) - 11) as i32
      }
    `;
    const { ret } = await run(src);
    // take reads the WRITTEN a (12): 11 + 12 + 3 = 26 -> 15
    assert.equal(ret, 15);
  });

  it("tuple elements may be value structs (inline words in the heap tuple)", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let t = (P { x: 5, y: 6 }, P { x: 7, y: 8 });
        let (a, b) = t;
        a.x * 100 + a.y * 10 + b.y
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 568);
  });

  it("generic value structs instantiate at scalar and value-struct arguments", async () => {
    const src = `
      value struct Wrap[T] { v: T }
      fn get(w: Wrap[i32]) -> i32 { w.v }
      fn main() -> i32 {
        let w = Wrap[i32] { v: 21 };
        let nest = Wrap[Wrap[i32]] { v: w };
        get(w) * 2 + nest.v.v
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 63);
  });

  it("the struct update's base reads member-wise", async () => {
    const src = `
      value struct P { x: i32, y: i32, z: i32 }
      fn main() -> i32 {
        let p = P { x: 1, y: 2, z: 3 };
        let q = P { z: 30, ..p };
        q.x * 100 + q.y * 10 + q.z
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 150);
  });

  it("member compound assignment goes through the binding's own locals", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut p = P { x: 6, y: 7 };
        p.x += 4;
        p.y *= 3;
        p.x * 100 + p.y
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 1021);
  });

  it("deferred initialization binds the group, then the first assignment fills it", async () => {
    const src = `
      value struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut p: P;
        p = P { x: 8, y: 9 };
        p.x * 10 + p.y
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 89);
  });

  it("deferred initialization joins branches: both arms assign, the join reads", async () => {
    // The deferral's group binds at the declaration; each branch's
    // assignment fills its own copy and the join reads whichever ran.
    const src = `
      value struct P { x: i32, y: i32 }
      fn pick(n: i32) -> i32 {
        let mut p: P;
        if n > 0 {
          p = P { x: 11, y: 12 };
        } else {
          p = P { x: 13, y: 14 };
        }
        p.x * 100 + p.y
      }
      fn main() -> i32 {
        pick(1) * 10000 + pick(-1)
      }
    `;
    const { ret } = await run(src);
    assert.equal(ret, 11121314);
  });

  it("containers of value structs allocate exactly the containers, never the copies", async () => {
    // The performance law at the container seam: the heap Holder and the
    // heap tuple each allocate once; every value-struct copy, swap,
    // self-assign, branch fill and read allocates nothing.
    const src = `
      value struct P { x: i32, y: i32 }
      struct Holder { tag: i32, p: P }
      fn main() -> i32 {
        let mut h = Holder { tag: 1, p: P { x: 5, y: 6 } };
        let mut copy = h.p;
        copy.x = 100;
        copy.y = 200;
        let out1 = h.p.x == 5 && h.p.y == 6 && copy.x == 100 && copy.y == 200;
        let t = (P { x: 7, y: 8 }, P { x: 9, y: 10 });
        let mut tc = t.0;
        tc.x = 700;
        let out2 = t.0.x == 7 && t.0.y == 8 && tc.x == 700;
        h.p = h.p;
        let mut a = P { x: 1, y: 2 };
        let mut b = P { x: 3, y: 4 };
        let tmp = a;
        a = b;
        b = tmp;
        let mut d: P;
        if out1 && out2 {
          d = P { x: 11, y: 12 };
        } else {
          d = P { x: 13, y: 14 };
        }
        let r = if out1 && out2 && h.p.x == 5 && tc.x == 700 && a.x == 3 && d.x == 11 { 1 } else { 0 };
        r + h.tag - 1
      }
    `;
    const compiled = compile(src, { path: "test-value-struct-containers.rho" });
    assert.equal(
      compiled.ok,
      true,
      `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.ok(compiled.ir !== undefined);
    assert.equal(heapAllocations(compiled.ir), 2, "only the Holder and the tuple may allocate");
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1);
    assert.equal(liveObjects, 0);
  });

  it("a field-less value struct behaves like a zero-width value (with the no-fields warning)", async () => {
    const src = `
      value struct Unit {}
      fn main() -> i32 {
        let u = Unit {};
        let v = u;
        v == u == false
      }
    `;
    const checked = check(src);
    assert.ok(
      checked.diagnostics.some(
        (d) => d.severity === "warning" && d.message.includes("has no fields"),
      ),
      JSON.stringify(checked.diagnostics),
    );
    const { ret } = await run(src.replace("v == u == false", "7"));
    assert.equal(ret, 7);
  });
});

describe("value structs: `value` stays a contextual keyword", () => {
  it("`value` is an ordinary identifier everywhere else", () => {
    const src = `
      enum Opt { Some(i32), None }
      fn fill(n: i32, value: i32) -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < n { acc += value; i += 1; }
        acc
      }
      fn main() -> i32 {
        let value = fill(2, 5);
        let o = Opt.Some(value);
        let doubled = match o { Some(value) => value * 2, None => 0 };
        doubled
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });

  it("an item cannot be named `value` twice without `struct`", () => {
    // `value` alone at item position is still the plain identifier error.
    const errs = errorsOf("value\nfn main() -> i32 { 0 }");
    assert.ok(errs.length > 0);
    assert.ok(!errs.some((e) => e.message.includes("value struct")));
  });
});

describe("value structs: the formatter", () => {
  it("prints the modifier back, keeps comments, and is idempotent", () => {
    const src = [
      "// leading comment",
      "value struct P { x: i32, y: i32 }",
      "",
      "pub value struct Q { a: i64 }",
      "",
      "fn main() -> i32 {",
      "  let p = P { x: 1, y: 2 }; // trailing",
      "  p.x + p.y",
      "}",
    ].join("\n");
    const once = formatResult(src);
    assert.ok(once.text.includes("value struct P {"), once.text);
    assert.ok(once.text.includes("pub value struct Q {"), once.text);
    assert.ok(once.text.includes("// leading comment"));
    assert.ok(once.text.includes("// trailing"));
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "fmt of fmt must be the identity");
  });
});

describe("value structs: the E0219 refusal set", () => {
  it("a closure capture moves the group into the env (the capture law's lift)", async () => {
    // The capture-span law: the env object's capture span packs the
    // group's member words (one slot per member, the same alignment struct
    // fields keep), the creation stores them member-wise, and every read
    // copies them back out — the old E0219 capture refusal turned into
    // acceptance. The capture moves: a later use of the binding is the
    // moved error (E0229).
    const errs = errorsOf(
      "value struct P { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = P { x: 1, y: 2 };\n  let c = fn() -> i32 { p.x + p.y };\n  let v = c();\n  if p.x == 1 { return 1; }\n  v\n}",
    );
    assert.ok(
      errs.some((e) => e.code === "E0229" && e.message.includes("moved into a closure")),
      `the capture moves, got: ${JSON.stringify(errs)}`,
    );
    const { ret, liveObjects } = await run(
      "value struct P { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = P { x: 1, y: 2 };\n  let c = fn() -> i32 { p.x * 10 + p.y };\n  c()\n}",
    );
    assert.equal(ret, 12);
    assert.equal(liveObjects, 0);
  });

  it("a `let mut` capture boxes into a shared cell; a method value copies the receiver", async () => {
    // The same law's two mutable shapes: a `let mut` group binding boxes
    // into a heap cell whose field is the group (every party reads and
    // writes through the cell member-wise), and a method value on a group
    // receiver copies the member words into its env (the value-receiver
    // law — nothing moves, nothing boxes).
    const { ret, liveObjects } = await run(
      "value struct P { x: i32 }\nfn main() -> i32 {\n  let mut p = P { x: 1 };\n  let c = fn() -> i32 { p.x };\n  let first = c();\n  let bump = fn() -> i32 { p = P { x: p.x + 5 }; 0 };\n  bump();\n  let second = c();\n  first * 100 + second\n}",
    );
    assert.equal(ret, 106, "the write through the cell lands: first 1, second 6");
    assert.equal(liveObjects, 0, "the cell dies with the last reference");
    const mv = await run(
      "value struct P { x: i32 }\nimpl P { fn m(self) -> i32 { self.x * 3 } }\nfn main() -> i32 {\n  let p = P { x: 4 };\n  let f = p.m;\n  let v = f();\n  let again = p.m();\n  v + again\n}",
    );
    assert.equal(mv.ret, 24, "the receiver copy keeps the original usable: 12 + 12");
    assert.equal(mv.liveObjects, 0);
  });

  it("refuses dyn boxing, explicit and implicit, naming the one-reference box", () => {
    expectE0214(
      "trait T { fn m(self) -> i32 }\nvalue struct P { x: i32 }\nimpl T for P { fn m(self) -> i32 { self.x } }\nfn main() -> i32 { let d = P { x: 1 } as dyn T; d.m() }",
      "cannot box 'P' into a trait object",
    );
    expectE0214(
      "trait T { fn m(self) -> i32 }\nvalue struct P { x: i32 }\nimpl T for P { fn m(self) -> i32 { self.x } }\nfn take(v: dyn T) -> i32 { v.m() }\nfn main() -> i32 { take(P { x: 1 }) }",
      "cannot box 'P' into a trait object",
    );
  });

  it("an Array element rides the inline-array law, written type or inferred literal", () => {
    // The inline-array law: an Array[P] slot stores the group
    // inline at stride sizeof(P), written type and inferred literal alike
    // (array-inline-structs.test.ts runs the whole law).
    const written = check(
      "value struct P { x: i32 }\nfn main() -> i32 { let a: Array[P] = Array.new(); 0 }",
    );
    assert.equal(written.ok, true, JSON.stringify(written.diagnostics));
    const literal = check(
      "value struct P { x: i32 }\nfn main() -> i32 { let a = [P { x: 1 }]; 0 }",
    );
    assert.equal(literal.ok, true, JSON.stringify(literal.diagnostics));
  });

  it("a value struct keys a table (boxed member-wise); values stay refused", () => {
    // As a KEY the group is fine: every table operation boxes it into the
    // equivalent anonymous tuple the slot stores (structural-keys.test.ts
    // runs the whole law). As a VALUE it would ride an Array slot — the
    // snapshot arrays and the heap value slots — so the E0219 law holds.
    const key = check(
      "value struct P { x: i32 }\nfn main() -> i32 { let m: Map[P, i32] = Map.new(); 0 }",
    );
    assert.equal(key.ok, true, JSON.stringify(key.diagnostics));
    const setElem = check(
      "value struct P { x: i32 }\nfn main() -> i32 { let s: Set[P] = Set.new(); 0 }",
    );
    assert.equal(setElem.ok, true, JSON.stringify(setElem.diagnostics));
    expectE0214(
      "value struct P { x: i32 }\nfn main() -> i32 { let m: Map[i32, P] = Map.new(); 0 }",
      "collections cannot hold 'P'",
    );
  });

  it("carries value-struct payloads in enums, boxed slots included", () => {
    // The old blanket enum-payload refusal lifted: an enum that qualifies
    // inline carries the struct's members beside the tag, and a BOXED one
    // embeds the group member-wise in the payload slot's span — the slot
    // model is group-aware, so no width forces a refusal any more.
    const wide = compile(
      "value struct Big { a: i32, b: i32, c: i32 }\nenum E { Pt(Big), Bare }\nfn main() -> i32 { match E.Pt(Big { a: 1, b: 2, c: 3 }) { Pt(b) => b.a + b.b + b.c, Bare => 0 } }",
    );
    assert.equal(wide.ok, true, JSON.stringify(wide.diagnostics));
    const opt = compile(
      "value struct P { x: i32, y: i32 }\nfn main() -> i32 { let o: Option[P] = Some(P { x: 5, y: 6 }); match o { Some(p) => p.x * 10 + p.y, None => 0 } }",
    );
    assert.equal(opt.ok, true, JSON.stringify(opt.diagnostics));
  });

  it("refuses Weak[T] over a value struct", () => {
    expectE0214(
      "value struct P { x: i32 }\nfn read(observer: Weak[P]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
      "Weak[P] is refused",
    );
    expectE0214(
      "value struct P { x: i32 }\nfn main() -> i32 { let u: Weak[P] = 0; 0 }",
      "Weak[P] is refused",
    );
  });

  it("refuses the export boundary for parameters and returns", () => {
    expectE0214(
      "value struct P { x: i32 }\npub fn go(p: P) -> i32 { p.x }\nfn main() -> i32 { 0 }",
      "exported functions cannot take or return 'P'",
    );
    const errs = errorsOf("value struct P { x: i32 }\npub fn go() -> P { P { x: 1 } }");
    assert.equal(
      errs.filter((e) => e.code === "E0219").length,
      1,
      "one diagnostic per site, not a cascade",
    );
  });

  it("refuses the extern boundary", () => {
    expectE0214(
      'value struct P { x: i32 }\nextern "h" fn take(p: P) -> i32;\nfn main() -> i32 { 0 }',
      "externs cannot take or return 'P'",
    );
  });

  it("refuses heap-typed fields at the declaration, naming the field", () => {
    expectE0214(
      "value struct P { name: string }\nfn main() -> i32 { 0 }",
      "field 'name' of value struct 'P' cannot hold 'string'",
    );
    expectE0214(
      "value struct P { xs: Array[i32] }\nfn main() -> i32 { 0 }",
      "field 'xs' of value struct 'P' cannot hold 'Array[i32]'",
    );
    expectE0214(
      "struct H { y: i32 }\nvalue struct P { h: H }\nfn main() -> i32 { 0 }",
      "field 'h' of value struct 'P' cannot hold 'H'",
    );
  });

  it("carries a V128 field inline (the 16-byte slot), member reads and writes intact", async () => {
    // The layout widening: the vector field rides the group as one 16-byte
    // member at its natural alignment; the reads, the writes and the
    // parameter ABI flatten it like any member.
    const result = await run(
      "value struct P { v: V128, tag: i64 }\nfn main() -> i32 { let a = (2.0f32).f32x4Splat(); let p = P { v: a, tag: 9 }; let mut q = p; q.v = (5.0f32).f32x4Splat(); print(q.v.f32x4ExtractLane(0)); print(p.tag + q.tag); return 0; }",
    );
    assert.ok(result.stdout.includes("5.0"), result.stdout);
    assert.ok(result.stdout.includes("18"), result.stdout);
    assert.equal(result.liveObjects, 0);
  });

  it("refuses self-containment, direct and mutual, before layout", () => {
    expectE0214(
      "value struct P { p: P }\nfn main() -> i32 { 0 }",
      "a value struct cannot contain itself",
    );
    expectE0214(
      "value struct A { b: B }\nvalue struct B { a: A }\nfn main() -> i32 { 0 }",
      "a value struct cannot contain itself",
    );
  });

  it("refuses a generic value struct instantiated at a heap argument, naming the field AT the instantiation", () => {
    expectE0214(
      "value struct W[T] { v: T }\nstruct H { y: i32 }\nfn main() -> i32 { let w: W[H] = W { v: H { y: 1 } }; 0 }",
      "field 'v' of value struct 'W[H]' cannot hold 'H'",
    );
  });

  it("a slice return rides the same group return as a value struct: legal over a parameter, refused over a local (E0221)", () => {
    // The phase-2 law: the view leaving the function must root at a
    // PARAMETER (the caller's argument owns the region). The legal shape
    // compiles through the same multi-value return the value structs use.
    const legal = check("fn f(xs: Array[i32]) -> Slice[i32] { xs[0..1] }\nfn main() -> i32 { 0 }");
    assert.equal(
      legal.diagnostics.filter((d) => d.severity === "error").length,
      0,
      JSON.stringify(legal.diagnostics),
    );
    // The local-rooted return refuses at the return site, naming the law.
    const errs = errorsOf(
      "fn f() -> Slice[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs[0..1];\n}\nfn main() -> i32 { 0 }",
    );
    assert.ok(
      errs.some((e) => e.code === "E0221" && e.message.includes("root owner is one of its PARAMETERS")),
      JSON.stringify(errs),
    );
  });
});

describe("value structs: the multi-value return ABI", () => {
  // The return path's zero-RC law: every RC shape the value lane must never
  // emit. A group is unboxed locals, so the return moves it with zero RC
  // operations — no dup/drop/dupReg instructions, no rho_alloc/rho_dup/
  // rho_drop call sites, no heap allocation shapes at all.
  function rcOperations(ir: IrModule): { dupDrop: number; rcCalls: number; allocShapes: number } {
    let dupDrop = 0;
    let rcCalls = 0;
    let allocShapes = 0;
    const walk = (instrs: { k: string }[]): void => {
      for (const ins of instrs) {
        if (ins.k === "dup" || ins.k === "drop" || ins.k === "dupReg" || ins.k === "dropField") dupDrop++;
        if (ins.k === "call") {
          const f = (ins as { func?: string }).func ?? "";
          if (f === "rho_alloc" || f === "rho_dup" || f === "rho_drop" || f === "rho_weak_dup" || f === "rho_weak_drop") rcCalls++;
        }
        if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure" || ins.k === "allocDyn") allocShapes++;
        for (const key of ["then", "else", "body", "condInstrs"] as const) {
          const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
          if (sub !== undefined) walk(sub);
        }
        if (ins.k === "blockScope") walk((ins as unknown as { body: { k: string }[] }).body);
      }
    };
    for (const f of ir.funcs) {
      if (f.extern !== undefined) continue;
      walk(f.body);
    }
    return { dupDrop, rcCalls, allocShapes };
  }

  it("a returned value struct moves with zero RC operations and runs", async () => {
    // Mixed member widths, and the checksum is order-sensitive: swapping the
    // group's members (a buggy collect order) changes the answer.
    const src = `
      value struct P { a: i32, b: i64 }
      fn make(x: i32, y: i64) -> P { P { a: x, b: y } }
      fn swap(p: P) -> P { P { a: p.b as i32, b: p.a as i64 } }
      fn main() -> i32 {
        let p = make(2, 30);
        let q = swap(p);
        (p.a * 100 + p.b as i32) * 1000 + q.a * 10 + q.b as i32
      }
    `;
    const compiled = compile(src, { path: "vsret-return.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.ir !== undefined);
    assert.equal(compiled.rcVerify?.ok, true, JSON.stringify(compiled.rcVerify?.diagnostics));
    const counts = rcOperations(compiled.ir);
    assert.deepEqual(counts, { dupDrop: 0, rcCalls: 0, allocShapes: 0 }, "a group return must move zero RC ops");
    const { ret, liveObjects } = await run(src);
    // make(2, 30) -> (2, 30): 2*100 + 30 = 230; swap -> (30, 2): 30*10 + 2 = 302; 230*1000 + 302.
    assert.equal(ret, 230302);
    assert.equal(liveObjects, 0);
  });

  it("a call's collect order mirrors the return push order (mixed widths)", async () => {
    // The collect pops the operand stack top-down, so the emitter must set
    // the LAST member first; a wrong order lands an i64 in the i32 slot and
    // fails validation, or (same widths) swaps the values. f64 makes the
    // checksum width- and order-sensitive.
    const src = `
      value struct T { i: i32, f: f64 }
      fn build(i: i32) -> T { T { i, f: i as f64 / 2.0 } }
      fn main() -> i32 {
        let t = build(5);
        (t.i * 100) + t.f as i32
      }
    `;
    const { ret, liveObjects } = await run(src);
    // (5 * 100) + 2 = 502; a swapped collect reads 5.0 as the i32's bits.
    assert.equal(ret, 502);
    assert.equal(liveObjects, 0);
  });

  it("`impl Add for Vec2` opens: `a + b` compiles and runs", async () => {
    const src = `
      value struct Vec2 { x: f64, y: f64 }
      impl Add for Vec2 {
        fn add(self, other: Vec2) -> Vec2 { Vec2 { x: self.x + other.x, y: self.y + other.y } }
      }
      impl Sub for Vec2 {
        fn sub(self, other: Vec2) -> Vec2 { Vec2 { x: self.x - other.x, y: self.y - other.y } }
      }
      fn vec(x: f64, y: f64) -> Vec2 { Vec2 { x, y } }
      fn main() -> i32 {
        let a = vec(1.0, 2.0);
        let b = vec(10.0, 20.0);
        let s = a + b;
        let d = b - a;
        let acc = (s.x * 100.0 + s.y) * 1000.0 + d.x * 100.0 + d.y;
        acc as i64 as i32
      }
    `;
    const compiled = compile(src, { path: "vsret-add.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const { ret, liveObjects } = await run(src);
    // s = (11, 22), d = (9, 18): 11*100+22 = 1122; 1122*1000 + 900 + 18 = 1122918.
    assert.equal(ret, 1122918);
    assert.equal(liveObjects, 0);
  });

  it("a method returns a value struct, including a `mut self` method on a heap struct", async () => {
    const src = `
      value struct Pair { lo: i32, hi: i64 }
      struct Acc { total: i32 }
      fn build() -> Acc { Acc { total: 4 } }
      impl Acc {
        fn bounds(self) -> Pair { Pair { lo: self.total, hi: self.total as i64 * 100 } }
        fn take(mut self) -> Pair { Pair { lo: self.total + 1, hi: 7 } }
      }
      fn main() -> i32 {
        let mut owner = build();
        let taken = owner.take();
        let bounds = owner.bounds();
        (taken.lo * 10 + bounds.lo) * 1000 + taken.hi as i32 * 10 + (bounds.hi / 100) as i32
      }
    `;
    const compiled = compile(src, { path: "vsret-method.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const { ret, liveObjects } = await run(src);
    // taken = (5, 7), bounds = (4, 400): (5*10 + 4) * 1000 + 70 + 4 = 54074.
    assert.equal(ret, 54074);
    assert.equal(liveObjects, 0);
  });

  it("a closure returns a value struct, direct and through a fn-typed parameter", async () => {
    const src = `
      value struct P { a: i32, b: i64 }
      fn apply(f: (i32) -> P, v: i32) -> P { f(v) }
      fn main() -> i32 {
        let f = fn(k: i32) -> P { P { a: k + 1, b: k as i64 * 3 } };
        let direct = f(5);
        let viaParam = apply(f, 10);
        (direct.a * 100 + viaParam.a) * 1000 + direct.b as i32 * 10 + viaParam.b as i32
      }
    `;
    const compiled = compile(src, { path: "vsret-closure.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const { ret, liveObjects } = await run(src);
    // direct = (6, 15), viaParam = (11, 30): (6*100 + 11) * 1000 + 150 + 30 = 611180.
    assert.equal(ret, 611180);
    assert.equal(liveObjects, 0);
  });

  it("the host boundary keeps its refusal: a `pub fn` export returning a value struct", () => {
    const errs = errorsOf("value struct V { x: i32 }\npub fn go() -> V { V { x: 1 } }\nfn main() -> i32 { 0 }");
    const hit = errs.find((e) => e.code === "E0219" && e.message.includes("exported functions cannot take or return 'V'"));
    assert.ok(hit !== undefined, JSON.stringify(errs));
    assert.ok(
      hit!.message.includes("the host ABI carries single values and heap pointers"),
      "the refusal names the host-ABI law",
    );
    const externErrs = errorsOf('value struct V { x: i32 }\nextern "h" fn host() -> V;\nfn main() -> i32 { 0 }');
    assert.ok(
      externErrs.some((e) => e.code === "E0219" && e.message.includes("externs cannot take or return 'V'")),
      JSON.stringify(externErrs),
    );
  });

  it("an operator-impl method answers Self where a heap struct keeps the same ABI", () => {
    // The heap twin: an impl Add over a PLAIN struct compiles exactly as
    // before — its return type carries one wasm result, so the heap return
    // path's signature and codegen are untouched by the multi-value ABI.
    const errs = errorsOf(
      "struct H { x: i32 }\nimpl Add for H { fn add(self, o: H) -> H { H { x: self.x + o.x } } }\nfn main() -> i32 { let a = H { x: 1 }; let b = a + a; b.x }",
    );
    assert.deepEqual(errs, [], JSON.stringify(errs));
  });
});
