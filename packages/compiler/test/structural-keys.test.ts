import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * Structural Map/Set keys (todo item 8): the key-type law, the synthesized
 * per-type walks (hash, eq, clone), and the table operations' composite
 * path. The laws under test:
 * - the key-type law: the primitive leaves and `Bytes`, plus tuples, structs
 *   (`value struct` included) and enums (Option/Result included) whose
 *   members are all key types; a user `impl Eq` is not a key (E0231 names
 *   the reason), and neither are floats, dyn, closures, collections, weak,
 *   slices, V128, unit or a self-referential shape;
 * - the runtime law: insert, lookup, remove and iterate over composite
 *   keys; the caller's object mutated after insertion leaves the entry
 *   findable under its old content (the table owns a deep copy);
 * - the RC law: the live-object count returns to zero after the tables
 *   drop (the staged clones and eq closures all die exactly once);
 * - the value-struct law: every operation boxes the group member-wise, and
 *   `keys()` refuses the snapshot (an Array cannot hold the group).
 */

function errorsOf(source: string): { code?: string; message: string }[] {
  return check(source).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code, message: d.message } as { code?: string; message: string }));
}

function refuse(source: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected an error naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

async function run(source: string): Promise<{ ret: number | bigint; liveObjects: number }> {
  const compiled = compile(source, { path: "structural-keys.rho" });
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
  const instance = await instantiateRho(compiled.wasm.slice(), () => {});
  const ret = (instance.exports.main as () => number | bigint)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, liveObjects: live() };
}

describe("structural keys: the key-type law", () => {
  it("accepts every composite shape whose members are key types", () => {
    const shapes = [
      "fn main() -> i32 { let m: Map[(i32, string), i32] = Map.new(); return 0; }",
      "fn main() -> i32 { let m: Map[((i32, i64), bool), i32] = Map.new(); return 0; }",
      "struct P { x: i32, y: i32 }\nfn main() -> i32 { let m: Map[P, i32] = Map.new(); return 0; }",
      "struct Inner { s: string }\nstruct Outer { i: Inner, w: bool }\nfn main() -> i32 { let m: Map[Outer, i32] = Map.new(); return 0; }",
      "value struct V { a: i32, b: char }\nfn main() -> i32 { let m: Map[V, i32] = Map.new(); return 0; }",
      "enum E { A, B(i32), C(string, bool) }\nfn main() -> i32 { let m: Map[E, i32] = Map.new(); return 0; }",
      "fn main() -> i32 { let m: Map[Option[i32], i32] = Map.new(); return 0; }",
      "fn main() -> i32 { let m: Map[Result[i32, string], i32] = Map.new(); return 0; }",
      "fn main() -> i32 { let m: Map[Option[Option[(string, i32)]], i32] = Map.new(); return 0; }",
      "fn main() -> i32 { let s: Set[Bytes] = Set.new(); return 0; }",
      "fn main() -> i32 { let m: Map[[i32; 3], i32] = Map.new(); return 0; }",
    ];
    for (const src of shapes) {
      assert.equal(check(src).ok, true, `must check: ${src}`);
    }
  });

  it("refuses non-key leaves and composites, each with its reason", () => {
    refuse(
      "fn main() -> i32 { let m: Map[f64, i32] = Map.new(); return 0; }",
      "'f64' cannot be hashed — a float's bit pattern is not its value",
    );
    refuse(
      "struct P { r: f32 }\nfn main() -> i32 { let m: Map[P, i32] = Map.new(); return 0; }",
      "'P' cannot be hashed — not every member is a key type ('f32' cannot be hashed",
    );
    refuse(
      "fn main() -> i32 { let m: Map[Option[f64], i32] = Map.new(); return 0; }",
      "'Option[f64]' cannot be hashed",
    );
    refuse(
      "fn main() -> i32 { let m: Map[Array[i32], i32] = Map.new(); return 0; }",
      "'Array[i32]' cannot be hashed — a collection is not a fixed-size key",
    );
    refuse(
      "struct P { xs: Set[i32] }\nfn main() -> i32 { let m: Map[P, i32] = Map.new(); return 0; }",
      "'P' cannot be hashed",
    );
    refuse(
      "struct N { w: Weak[N] }\nfn main() -> i32 { let m: Map[N, i32] = Map.new(); return 0; }",
      "'Weak[N]' cannot be hashed — a weak reference can die while the entry lives",
    );
    refuse(
      "fn main() -> i32 { let m: Map[Slice[i32], i32] = Map.new(); return 0; }",
      "'Slice[i32]' cannot be hashed — a slice borrows its owner",
    );
    refuse(
      "trait T { fn f(self) -> i32; }\nfn main() -> i32 { let m: Map[dyn T, i32] = Map.new(); return 0; }",
      "'dyn T' cannot be hashed",
    );
    refuse(
      "fn main() -> i32 { let m: Map[(i32) -> i32, i32] = Map.new(); return 0; }",
      "'(i32) -> i32' cannot be hashed — a closure has no value identity",
    );
    refuse(
      "fn main() -> i32 { let m: Map[unit, i32] = Map.new(); return 0; }",
      "'unit' cannot be hashed",
    );
    const set = check("fn main() -> i32 { let s: Set[f64] = Set.new(); return 0; }");
    assert.equal(set.ok, false);
    assert.ok(set.diagnostics.some((d) => d.message.startsWith("Set elements: ")));
    // The refusal is an E0231 (the key-type law).
    const errs = errorsOf("fn main() -> i32 { let m: Map[f64, i32] = Map.new(); return 0; }");
    assert.ok(errs.some((e) => e.code === "E0231" && e.message.includes("cannot be hashed")));
  });

  it("refuses a self-referential key shape instead of emitting an unbounded walk", () => {
    refuse(
      "struct Node { next: Option[Node] }\nfn main() -> i32 { let m: Map[Node, i32] = Map.new(); return 0; }",
      "'Node' cannot be hashed — the type reaches itself through its members",
    );
    // The reach counts through one hop too.
    refuse(
      "struct A { b: Option[B] }\nstruct B { a: Option[A] }\nfn main() -> i32 { let m: Map[A, i32] = Map.new(); return 0; }",
      "reaches itself through its members",
    );
  });

  it("refuses a user impl Eq with the disagreement spelled", () => {
    refuse(
      "struct P { x: i32 }\nimpl Eq for P { fn eq(self, other: P) -> bool { return self.x == other.x; } }\nfn main() -> i32 { let m: Map[P, i32] = Map.new(); return 0; }",
      "'P' cannot be hashed — it carries a user 'impl Eq', so the table's field-walk hash and the impl's equality could disagree",
    );
    refuse(
      "enum E { A, B }\nimpl Eq for E { fn eq(self, other: E) -> bool { return true; } }\nfn main() -> i32 { let s: Set[E] = Set.new(); return 0; }",
      "it carries a user 'impl Eq'",
    );
  });

  it("synthesizes one walk set per key type, shared across operations", () => {
    // Two tables and a set keyed by the same struct reuse one synthesis; the
    // checker never registers the walks twice.
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut a: Map[P, i32] = Map.new();
        let mut b: Map[P, string] = Map.new();
        let mut s: Set[P] = Set.new();
        a.set(P { x: 1, y: 2 }, 1);
        b.set(P { x: 1, y: 2 }, "x");
        s.add(P { x: 1, y: 2 });
        return a.len() + b.len() + s.len();
      }
    `;
    const checked = check(src);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const names = [...checked.functions.keys()];
    const hashes = names.filter((n) => n.endsWith("__key_hash"));
    const eqs = names.filter((n) => n.endsWith("__key_eq"));
    const clones = names.filter((n) => n.endsWith("__key_clone"));
    assert.equal(hashes.length, 1, `one hash walk, got: ${JSON.stringify(hashes)}`);
    assert.equal(eqs.length, 1, `one eq walk, got: ${JSON.stringify(eqs)}`);
    assert.equal(clones.length, 1, `one clone walk, got: ${JSON.stringify(clones)}`);
  });

  it("refuses the keys() snapshot when the key is a value struct", () => {
    refuse(
      "value struct V { x: i32 }\nfn main() -> i32 { let m: Map[V, i32] = Map.new(); let ks = m.keys(); return 0; }",
      "collections cannot hold 'V'",
    );
    // The whole-table iteration stays available.
    assert.equal(
      check(
        "value struct V { x: i32 }\nfn main() -> i32 { let m: Map[V, i32] = Map.new(); let mut n = 0; for kv in m { n += 1; } return 0; }",
      ).ok,
      true,
    );
  });
});

describe("structural keys: the runtime laws", () => {
  it("inserts, looks up, removes and iterates struct keys, leak-free", async () => {
    const { ret, liveObjects } = await run(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut m: Map[P, i32] = Map.new();
        m.set(P { x: 1, y: 2 }, 10);
        m.set(P { x: 3, y: 4 }, 20);
        let a = match m.get(P { x: 1, y: 2 }) { Some(v) => v, None => 0 };
        let miss = match m.get(P { x: 1, y: 3 }) { Some(v) => v, None => -1 };
        let had = m.remove(P { x: 3, y: 4 });
        let mut walked = 0;
        for kv in m { walked += kv.1; }
        if (a == 10 && miss == -1 && had && m.len() == 1 && walked == 10) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("tuple and enum keys answer the same four operations, leak-free", async () => {
    const { ret, liveObjects } = await run(`
      enum Shape { Pt(i32, i32), Ring(i32), Unit }
      fn main() -> i32 {
        let mut t: Map[(i32, string), i32] = Map.new();
        t.set((1, "a"), 10);
        t.set((2, "b"), 20);
        let t1 = t.getOr((1, "a"), -1);
        let tMiss = t.getOr((1, "b"), -1);
        let tHad = t.remove((1, "a"));
        let mut shapeSum = 0;
        let mut e: Map[Shape, i32] = Map.new();
        e.set(Shape.Pt(1, 2), 1);
        e.set(Shape.Ring(9), 2);
        e.set(Shape.Unit, 3);
        shapeSum += e.getOr(Shape.Pt(1, 2), 0);
        shapeSum += e.getOr(Shape.Ring(9), 0);
        shapeSum += e.getOr(Shape.Unit, 0);
        shapeSum += e.getOr(Shape.Pt(2, 1), 0);
        shapeSum += e.getOr(Shape.Ring(2), 0);
        let mut optSum = 0;
        let mut o: Map[Option[i32], i32] = Map.new();
        o.set(Option.None, 1);
        o.set(Option.Some(5), 2);
        optSum += o.getOr(Option.None, 0) + o.getOr(Option.Some(5), 0) + o.getOr(Option.Some(6), 0);
        if (t1 == 10 && tMiss == -1 && tHad && shapeSum == 6 && optSum == 3) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("the caller's object mutated after insertion leaves the entry findable", async () => {
    const { ret, liveObjects } = await run(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut m: Map[P, string] = Map.new();
        let mut p = P { x: 1, y: 2 };
        m.set(p, "kept");
        p.x = 99;
        let underOld = m.getOr(P { x: 1, y: 2 }, "");
        let underNew = m.getOr(p, "");
        if (underOld == "kept" && underNew == "") { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("wide-value tables key structurally too (i64 and f64 values)", async () => {
    const { ret, liveObjects } = await run(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut w: Map[P, i64] = Map.new();
        w.set(P { x: 1, y: 2 }, 10i64);
        let a = w.getOr(P { x: 1, y: 2 }, 0i64);
        let had = w.remove(P { x: 1, y: 2 });
        let mut f: Map[P, f64] = Map.new();
        f.set(P { x: 5, y: 6 }, 1.5);
        let b = f.getOr(P { x: 5, y: 6 }, 0.0);
        if (a == 10i64 && had && b == 1.5) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("a Bytes member copies deep: the stored key keeps its old content", async () => {
    const { ret, liveObjects } = await run(`
      struct Tag { name: string, blob: Bytes }
      fn main() -> i32 {
        let mut m: Map[Tag, i32] = Map.new();
        let mut b = Bytes.new();
        b.push(1);
        b.push(2);
        m.set(Tag { name: "x", blob: b }, 7);
        b.push(3);
        let mut probe = Bytes.new();
        probe.push(1);
        probe.push(2);
        let kept = m.getOr(Tag { name: "x", blob: probe }, -1);
        let stale = m.getOr(Tag { name: "x", blob: b }, -1);
        if (kept == 7 && stale == -1) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("value-struct keys run the whole operation surface, leak-free", async () => {
    const { ret, liveObjects } = await run(`
      value struct V { x: i32, y: i32 }
      fn main() -> i32 {
        let mut m: Map[V, i32] = Map.new();
        let mut v = V { x: 1, y: 2 };
        m.set(v, 5);
        v.x = 77;
        let got = m.getOr(V { x: 1, y: 2 }, -1);
        let stale = m.getOr(v, -1);
        let mut walked = 0;
        for kv in m { walked += kv.0.x + kv.0.y + kv.1; }
        let mut flat = 0;
        for (k, val) in m { flat += k.x + k.y + val; }
        let had = m.remove(V { x: 1, y: 2 });
        let mut s: Set[V] = Set.new();
        s.add(V { x: 1, y: 1 });
        s.add(V { x: 1, y: 1 });
        if (got == 5 && stale == -1 && walked == 8 && flat == 8 && had && s.len() == 1) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("map and set literals insert composite keys through the same staging", async () => {
    const { ret, liveObjects } = await run(`
      struct P { x: i32, y: i32 }
      enum E { A, B(i32) }
      fn main() -> i32 {
        let m: Map[P, i32] = { P { x: 1, y: 2 }: 10, P { x: 3, y: 4 }: 20 };
        let s: Set[E] = { E.A, E.B(1), E.B(1) };
        let v = m.getOr(P { x: 3, y: 4 }, 0);
        if (v == 20 && s.len() == 2 && m.len() == 2) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("the keys() snapshot yields the stored copies for heap composite keys", async () => {
    const { ret, liveObjects } = await run(`
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut m: Map[P, i32] = Map.new();
        m.set(P { x: 1, y: 2 }, 10);
        m.set(P { x: 3, y: 4 }, 20);
        let ks = m.keys();
        let mut found = 0;
        let mut n = 0;
        for k in ks {
          n += 1;
          if m.has(k) { found += 1; }
        }
        if (n == 2 && found == 2) { return 0; }
        return 1;
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

});
