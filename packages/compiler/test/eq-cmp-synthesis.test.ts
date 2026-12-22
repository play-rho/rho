import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The synthesized structural `Eq` and `Cmp` pins: the compiler synthesizes
 * the impls on demand exactly as it synthesizes a Show printer — structs,
 * enums (payloads included, `Option`/`Result` and the inline law with them),
 * tuples and value structs whose members themselves carry the law — with a
 * user impl declared anywhere in the module winning over the walk, and a
 * member with no law turning the owner's operator into a refusal that names
 * the member. The ordering is lexicographic in declaration order; enums
 * order by tag then payload. The map/set key law and `==` agree: a type the
 * walk can compare is a type the table can hash, by the same member walk —
 * and a user `impl Eq` stays out of the table (E0231) while still owning
 * `==`. The `derive` keyword is reserved: the lexer carries it, and every
 * identifier position refuses it with the pin the word is saved for.
 */

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/** Compile, run main, collect stdout, and answer the run's facts. */
async function run(
  source: string,
): Promise<{ ret: unknown; out: string; liveObjects: number }> {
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
  let out = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (s) => {
    out += s;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, out, liveObjects: live() };
}

/** Assert the ONLY error is `code` whose message contains `part`. */
function expectOneError(source: string, code: string, part: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === code && errs[0]!.message.includes(part),
    `expected exactly one ${code} '${part}', got: ${JSON.stringify(errs)}`,
  );
}

describe("synthesized Eq: the structural walk", () => {
  it("compares a struct, an enum with payloads, a tuple and a value struct", async () => {
    const r = await run(`
      struct P { x: i32, tag: string }
      enum Shape { Point(i32, i32), Unit }
      value struct Vec2i { a: i64, b: byte }
      fn main() -> i32 {
        let mut hits = 0;
        let s1 = P { x: 1, tag: "a" };
        let s2 = P { x: 1, tag: "a" };
        let s3 = P { x: 1, tag: "b" };
        if s1 == s2 { hits += 1; }
        if s1 != s3 { hits += 1; }
        if Shape.Point(1, 2) == Shape.Point(1, 2) { hits += 1; }
        if Shape.Point(1, 2) != Shape.Unit { hits += 1; }
        if Shape.Unit == Shape.Unit { hits += 1; }
        if (1, "x", true) == (1, "x", true) { hits += 1; }
        if (1, "x") != (2, "x") { hits += 1; }
        let v1 = Vec2i { a: 7, b: 9 };
        let v2 = Vec2i { a: 7, b: 9 };
        let v3 = Vec2i { a: 7, b: 8 };
        if v1 == v2 { hits += 1; }
        if v1 != v3 { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 9);
    assert.equal(r.liveObjects, 0);
  });

  it("compares Option and Result instances (payload walk, tag inequality)", async () => {
    const r = await run(`
      fn main() -> i32 {
        let mut hits = 0;
        if Some(5) == Some(5) { hits += 1; }
        if Some(5) != Some(6) { hits += 1; }
        if None == None { hits += 1; }
        if Some(1) != None { hits += 1; }
        let ok1 = Result.Ok(2);
        let ok2 = Result.Ok(2);
        let err = Result.Err(3);
        if ok1 == ok2 { hits += 1; }
        if ok1 != err { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 6);
    assert.equal(r.liveObjects, 0);
  });

  it("compares a generic instance and a tuple of composites through their impls", async () => {
    const r = await run(`
      struct Pair[T, U] { first: T, second: U }
      struct P { x: i32 }
      fn main() -> i32 {
        let mut hits = 0;
        let g1 = Pair[i32, string] { first: 1, second: "a" };
        let g2 = Pair[i32, string] { first: 1, second: "a" };
        let g3 = Pair[i32, string] { first: 2, second: "a" };
        if g1 == g2 { hits += 1; }
        if g1 != g3 { hits += 1; }
        let t1 = (P { x: 1 }, 2);
        let t2 = (P { x: 1 }, 2);
        let t3 = (P { x: 2 }, 2);
        if t1 == t2 { hits += 1; }
        if t1 != t3 { hits += 1; }
        if Some(Some(1)) == Some(Some(1)) { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 5);
    assert.equal(r.liveObjects, 0);
  });

  it("walks an empty struct and a payload-less enum as always-equal constants", async () => {
    const r = await run(`
      struct Marker {}
      enum Flag { On, Off }
      fn main() -> i32 {
        let mut hits = 0;
        let m1 = Marker {};
        let m2 = Marker {};
        if m1 == m2 { hits += 1; }
        if Flag.On == Flag.On { hits += 1; }
        if Flag.On != Flag.Off { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 3);
    assert.equal(r.liveObjects, 0);
  });

  it("compares recursively-shaped types by name-resolved walks", async () => {
    const r = await run(`
      struct Node { depth: i32, next: Option[Node] }
      fn main() -> i32 {
        let a = Node { depth: 1, next: Some(Node { depth: 2, next: None }) };
        let b = Node { depth: 1, next: Some(Node { depth: 2, next: None }) };
        let c = Node { depth: 1, next: Some(Node { depth: 9, next: None }) };
        if a == b && a != c { return 1; }
        return 0;
      }
    `);
    assert.equal(r.ret, 1);
    assert.equal(r.liveObjects, 0);
  });
});

describe("synthesized Cmp: the lexicographic walk", () => {
  it("orders structs and tuples by declaration order", async () => {
    const r = await run(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut hits = 0;
        let a = P { x: 1, y: 2 };
        let b = P { x: 1, y: 3 };
        let c = P { x: 1, y: 2 };
        let d = P { x: 2, y: 0 };
        let e = P { x: 1, y: 9 };
        let f = P { x: 2, y: 2 };
        if a < b { hits += 1; }
        if d > e { hits += 1; }
        if a <= c { hits += 1; }
        if f >= e { hits += 1; }
        let t1 = (1, 2);
        let t2 = (1, 3);
        let t3 = (1, 2, 3);
        let t4 = (1, 2, 2);
        let t5 = (1, 2);
        let t6 = (1, "a");
        let t7 = (1, "a");
        if t1 < t2 { hits += 1; }
        if t3 > t4 { hits += 1; }
        if (t1 < t5) == false { hits += 1; }
        if t6 == t7 { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 8);
    assert.equal(r.liveObjects, 0);
  });

  it("orders enums by tag then payload", async () => {
    const r = await run(`
      enum V { A(i32), B(i64), C }
      fn main() -> i32 {
        let mut hits = 0;
        if V.A(1) < V.A(2) { hits += 1; }
        if V.B(100) > V.A(999) { hits += 1; }
        if V.A(0) < V.C { hits += 1; }
        if V.C >= V.C { hits += 1; }
        if V.B(5) <= V.B(5) { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 5);
    assert.equal(r.liveObjects, 0);
  });

  it("orders Option and Result by declaration order (Some before None, Ok before Err)", async () => {
    const r = await run(`
      fn main() -> i32 {
        let mut hits = 0;
        if Some(0) < None { hits += 1; }
        if Some(1) < Some(2) { hits += 1; }
        let ok1 = Result.Ok(1);
        let ok2 = Result.Ok(2);
        let err = Result.Err(9);
        if ok1 < ok2 { hits += 1; }
        if ok1 < err { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 4);
    assert.equal(r.liveObjects, 0);
  });

  it("orders value structs and inline enums", async () => {
    const r = await run(`
      value struct Vec2i { a: i32, b: i32 }
      enum Mode { On, Off(i32) }
      fn main() -> i32 {
        let mut hits = 0;
        let v1 = Vec2i { a: 1, b: 2 };
        let v2 = Vec2i { a: 1, b: 3 };
        if v1 < v2 { hits += 1; }
        if Mode.On < Mode.Off(0) { hits += 1; }
        if Mode.Off(1) < Mode.Off(2) { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 3);
    assert.equal(r.liveObjects, 0);
  });
});

describe("the user impl wins over the walk", () => {
  it("a user impl Eq overrides: the synthesized walk is not the answer", async () => {
    // The impl answers by oddness: values the field walk would separate
    // compare equal, values it would join do not — the impl is the only
    // law the operator reads.
    const r = await run(`
      struct P { x: i32 }
      impl Eq for P {
        fn eq(self, other: P) -> bool { self.x % 2 == other.x % 2 }
      }
      fn main() -> i32 {
        let mut hits = 0;
        let a = P { x: 1 };
        let b = P { x: 3 };
        let c = P { x: 2 };
        let d = P { x: 4 };
        if a == b { hits += 1; }
        if a != c { hits += 1; }
        if d == c { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 3);
    assert.equal(r.liveObjects, 0);
  });

  it("a user impl Cmp overrides the lexicographic walk", async () => {
    const r = await run(`
      struct P { x: i32, y: i32 }
      impl Cmp for P {
        fn cmp(self, other: P) -> i32 { other.x - self.x }
      }
      fn main() -> i32 {
        let a = P { x: 1, y: 0 };
        let b = P { x: 2, y: 0 };
        if a > b { return 1; }
        return 0;
      }
    `);
    assert.equal(r.ret, 1);
    assert.equal(r.liveObjects, 0);
  });

  it("a struct with a user-Eq member still compares (through the member's impl) but is no map key", () => {
    // `Outer`'s synthesized walk dispatches `==` on the `Keyed` member to
    // the user impl; the table still refuses the member (its impl equality
    // and the field-walk hash could disagree), so the owner is no key
    // either — the laws agree by refusing together.
    const src = `
      struct Keyed { k: i32 }
      impl Eq for Keyed {
        fn eq(self, other: Keyed) -> bool { true }
      }
      struct Outer { m: Keyed }
      fn main() -> i32 {
        let a = Outer { m: Keyed { k: 1 } };
        let b = Outer { m: Keyed { k: 2 } };
        if a == b {
          let mut t: Map[Outer, i32] = Map.new();
          t.set(a, 1);
        }
        return 0;
      }
    `;
    expectOneError(src, "E0231", "user 'impl Eq'");
  });
});

describe("the member refusal names the member", () => {
  it("a field of a type with no Eq refuses the owner's == naming the field", () => {
    expectOneError(
      `
      struct Bad { m: Map[i32, i32], n: i32 }
      fn main() -> i32 {
        let a = Bad { m: Map.new(), n: 1 };
        let b = Bad { m: Map.new(), n: 1 };
        if a == b { return 1; }
        return 0;
      }
    `,
      "E0206",
      "field 'm' of type 'Map[i32, i32]' does not support equality",
    );
  });

  it("an enum payload with no Eq refuses naming the variant", () => {
    expectOneError(
      `
      enum E { Node(Map[i32, i32]), Tip }
      fn main() -> i32 {
        let a = E.Tip;
        let b = E.Tip;
        if a == b { return 1; }
        return 0;
      }
    `,
      "E0206",
      "the payload of variant 'Node' of type 'Map[i32, i32]' does not support equality",
    );
  });

  it("a field with no Cmp refuses the owner's < naming the field", () => {
    expectOneError(
      `
      struct Log { lines: Array[string], n: i32 }
      fn main() -> i32 {
        let a = Log { lines: Array.new(), n: 1 };
        let b = Log { lines: Array.new(), n: 1 };
        if a < b { return 1; }
        return 0;
      }
    `,
      "E0206",
      "field 'lines' of type 'Array[string]' does not support ordering",
    );
  });

  it("a string field refuses ordering with the text.compare hint, equality fine", async () => {
    const r = await run(`
      struct Named { name: string, n: i32 }
      fn main() -> i32 {
        let a = Named { name: "a", n: 1 };
        let b = Named { name: "a", n: 1 };
        if a == b { return 1; }
        return 0;
      }
    `);
    assert.equal(r.ret, 1);
    expectOneError(
      `
      struct Named { name: string, n: i32 }
      fn main() -> i32 {
        let a = Named { name: "a", n: 1 };
        let b = Named { name: "b", n: 1 };
        if a < b { return 1; }
        return 0;
      }
    `,
      "E0206",
      "field 'name' of type 'string' does not support ordering",
    );
  });

  it("a tuple element with no Eq keeps the element wording", () => {
    expectOneError(
      `
      fn main() -> i32 {
        let a = (1, ());
        let b = (1, ());
        if a == b { return 1; }
        return 0;
      }
    `,
      "E0200",
      "element type 'unit' does not support equality",
    );
  });
});

describe("the map/set laws agree with ==", () => {
  it("a struct keys a map and compares by the same walk", async () => {
    const r = await run(`
      struct Key { a: i32, b: string }
      fn main() -> i32 {
        let mut m: Map[Key, i32] = Map.new();
        m.set(Key { a: 1, b: "x" }, 42);
        let probe = Key { a: 1, b: "x" };
        let twin = Key { a: 1, b: "x" };
        let other = Key { a: 1, b: "y" };
        let mut hits = 0;
        if m.has(probe) { hits += 1; }
        if probe == twin { hits += 1; }
        if probe != other { hits += 1; }
        return hits + m.get(probe).unwrapOr(0);
      }
    `);
    assert.equal(r.ret, 45);
    assert.equal(r.liveObjects, 0);
  });

  it("an enum keys a set and orders beside it", async () => {
    const r = await run(`
      enum Shape { Point(i32, i32), Unit }
      fn main() -> i32 {
        let mut s: Set[Shape] = Set.new();
        s.add(Shape.Point(1, 2));
        let mut hits = 0;
        if s.has(Shape.Point(1, 2)) { hits += 1; }
        let a = Shape.Point(1, 2);
        let b = Shape.Point(1, 2);
        let c = Shape.Point(2, 0);
        if a == b { hits += 1; }
        if a < c { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 3);
    assert.equal(r.liveObjects, 0);
  });

  it("ordering and hashing agree on a composite key: equal keys order equal", async () => {
    const r = await run(`
      struct Key { a: i32, b: i32 }
      fn main() -> i32 {
        let mut m: Map[Key, i32] = Map.new();
        m.set(Key { a: 1, b: 2 }, 7);
        m.set(Key { a: 1, b: 2 }, 9);
        let k1 = Key { a: 1, b: 2 };
        let k2 = Key { a: 1, b: 2 };
        let mut hits = 0;
        if (k1 < k2) == false { hits += 1; }
        return hits + m.len();
      }
    `);
    assert.equal(r.ret, 2);
    assert.equal(r.liveObjects, 0);
  });
});

describe("the `derive` keyword is reserved", () => {
  it("let derive = 1 is a reserved-word error with the pin named", () => {
    expectOneError(
      `
      fn main() -> i32 {
        let derive = 1;
        return 0;
      }
    `,
      "E0100",
      "'derive' is a reserved word — reserved for a future '#[derive]' pin",
    );
  });

  it("derive refuses as a function name, parameter, field, type and attribute word", () => {
    const cases: [string, string][] = [
      ["fn derive() -> i32 { 0 }", "reserved word"],
      [
        "fn f(derive: i32) -> i32 { derive }",
        "reserved word",
      ],
      ["struct derive { x: i32 }", "reserved word"],
      ["struct S { derive: i32 }", "reserved word"],
      ["enum derive { A }", "reserved word"],
      ["struct S { x: i32 } impl Eq for derive { fn eq(self, other: S) -> bool { true } }", "reserved word"],
      ["struct S { x: i32 } #[derive(S)] struct T { x: i32 }", "reserved word"],
    ];
    for (const [src, part] of cases) {
      const errs = errorsOf(`fn main() -> i32 { 0 }\n${src}`);
      assert.ok(
        errs.some((d) => d.message.includes(part) && d.message.includes("'#[derive]' pin")),
        `${src}: ${JSON.stringify(errs)}`,
      );
    }
  });

  it("derive stays legal inside a longer identifier and in a string", () => {
    const res = check(`
      fn main() -> i32 {
        let derived = 1;
        let deriveX = 2;
        let s = "derive is just text here";
        return derived + deriveX + s.len();
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
});

describe("the synthesized impl rides the trait machinery", () => {
  it("satisfies an `T: Eq` bound through the synthesized impl", async () => {
    const r = await run(`
      struct P { x: i32 }
      fn firstEqual[T: Eq](a: T, b: T) -> bool {
        return a == b;
      }
      fn main() -> i32 {
        if firstEqual(P { x: 1 }, P { x: 1 }) {
          return 1;
        }
        return 0;
      }
    `);
    assert.equal(r.ret, 1);
    assert.equal(r.liveObjects, 0);
  });

  it("one synthesis per type: two compare sites share the one walk", () => {
    const checked = check(`
      struct P { x: i32 }
      fn main() -> i32 {
        let a = P { x: 1 };
        let b = P { x: 2 };
        let q1 = a == b;
        let q2 = a != b;
        let q3 = a == b;
        if q1 == false && q2 == true && q3 == false {
          return 1;
        }
        return 0;
      }
    `);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    // The walk registers once per type, whatever the number of compare
    // sites: the default set carries `P` exactly once (the set membership
    // the reachable synthesis mirrors).
    assert.equal(checked.eqDefaults.size, 1);
    assert.ok(checked.eqDefaults.has("P"));
    assert.equal(checked.cmpDefaults.size, 0, "no ordering site, no synthesized Cmp walk (reachability)");
  });

  it("a module that never compares a type emits no walk (the size law)", () => {
    const checked = check(`
      struct P { x: i32 }
      fn main() -> i32 {
        let p = P { x: 1 };
        return p.x;
      }
    `);
    assert.equal(checked.ok, true);
    assert.equal(checked.eqDefaults.size, 0, "no compare site, no synthesized Eq walk");
    assert.equal(checked.cmpDefaults.size, 0, "no ordering site, no synthesized Cmp walk");
  });

  it("a user impl keeps the synthesized walk out of the module", () => {
    const checked = check(`
      struct P { x: i32 }
      impl Eq for P {
        fn eq(self, other: P) -> bool { self.x % 2 == other.x % 2 }
      }
      fn main() -> i32 {
        let a = P { x: 1 };
        let b = P { x: 3 };
        if a == b {
          return 1;
        }
        return 0;
      }
    `);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    // The impl is the user's: the synthesized walk never registers, and the
    // `==` sites dispatch to the impl method the source declared.
    assert.equal(checked.eqDefaults.size, 0);
    assert.ok(checked.operatorCalls.size >= 1);
    assert.ok(
      [...checked.operatorCalls.values()].every((name) => name === "P__eq"),
      `the sites dispatch to the user impl: ${JSON.stringify([...checked.operatorCalls.values()])}`,
    );
  });
});
