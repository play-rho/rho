import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import { compileProject } from "../src/index.js";

/**
 * `Map.getOr(key, fallback)` — the presence-tested read the hand-rolled
 * `m.get(k).unwrapOr(fb)` shape spelled. The law under test:
 * - the value on a present key, the fallback on an absent one, the receiver
 *   keeping its value (a second ask on the same binding stays valid);
 * - the fallback is an ORDINARY argument: always evaluated, on a hit
 *   included (rho has no lazy arguments — the doc says so honestly);
 * - the same answer through the bare `m.getOr( k, fb)` spelling;
 * - every slot width (word, i64, f64, heap strings, user structs) and the
 *   moved-temp receiver shape in a loop, each ending leak-free with RC
 *   balance statically verified;
 * - the builtin surface wins over an imported unit's same-named free fn
 *   (the method-sugar law: built-ins are consulted first).
 */

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

async function run(source: string): Promise<{ ret: number | bigint; liveObjects: number; stdout: string }> {
  const compiled = compile(source, { path: "test-map-get-or.rho" });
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
  const ret = (instance.exports.main as () => number | bigint)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, liveObjects: live(), stdout };
}

describe("Map.getOr: the checker's resolution law", () => {
  it("resolves the method spelling and answers V, not Option[V]", () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 1);
        let v: i32 = m.getOr("a", 0);
        return v;
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
    // The answer type is the VALUE type: binding it to an Option is an error.
    assert.match(errorsOf("fn main() { let m: Map[string, i32] = Map.new(); let o: Option[i32] = m.getOr(\"a\", 0); }")[0]!, /expected 'Option\[i32\]', found 'i32'/);
  });

  it("pins the fallback to V at the argument", () => {
    assert.match(
      errorsOf("fn main() { let m: Map[string, i32] = Map.new(); let _ = m.getOr(\"a\", \"x\"); }")[0]!,
      /getOr fallback: expected 'i32', found 'string'/,
    );
    assert.match(
      errorsOf("fn main() { let m: Map[string, i32] = Map.new(); let _ = m.getOr(7, 0); }")[0]!,
      /Map.getOr key: expected 'string', found 'i32'/,
    );
  });

  it("the bare primitive refuses; the qualified wrapper carries the shape laws", () => {
    // The vocabulary law: the snake spelling refuses with the twin named,
    // std route or not. The wrapper's own signature carries the arity and
    // type-parameter laws at the qualified call.
    const messagesOf = (source: string): string[] =>
      check(source).diagnostics.map((d) => d.message);
    assert.match(
      messagesOf('fn main() { let m: Map[string, i32] = Map.new(); let _ = map_get_or(m, "a"); }')[0]!,
      /resolve only through the compiler's 'core\/raw' intrinsic module/,
    );
    assert.match(
      messagesOf('import "core/raw";\nfn main() { let m: Map[string, i32] = Map.new(); let _ = raw.mapGetOr(m, "a"); }')[0]!,
      /'raw.mapGetOr' expects 3 argument\(s\), found 2/,
    );
    assert.match(
      messagesOf('import "core/raw";\nfn main() { let m: Map[string, i32] = Map.new(); let _ = raw.mapGetOr(m, "a", "x"); }')[0]!,
      /type parameter 'V' cannot be both 'i32' and 'string'/,
    );
  });

  it("has no method value: getOr must be called, not referenced", () => {
    assert.match(
      errorsOf("fn main() { let m: Map[string, i32] = Map.new(); let _ = m.getOr; }")[0]!,
      /method values are not supported for built-in methods: 'getOr' must be called/,
    );
  });

  it("refuses a wrong arity with the method-arity error", () => {
    // `getOr` IS on the Map surface — the miscount names the expected
    // count, never the no-method line that would claim the method is not
    // there.
    assert.match(
      errorsOf("fn main() { let m: Map[string, i32] = Map.new(); let _ = m.getOr(\"a\"); }")[0]!,
      /method 'Map\[string, i32\]\.getOr' expects 2 argument\(s\), found 1/,
    );
  });
});

describe("Map.getOr: the runtime laws", () => {
  it("answers the value on a hit, the fallback on a miss, and the receiver keeps its value", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 1);
        let hit = m.getOr("a", 99);
        let miss = m.getOr("z", 42);
        // The receiver keeps its value: a second ask on the same binding
        // stays valid, exactly like get's receiver law.
        let again = m.getOr("a", -1);
        if hit != 1 || miss != 42 || again != 1 { return -1; }
        hit + miss + again
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 44);
    assert.equal(liveObjects, 0);
  });

  it("evaluates the fallback eagerly, on a hit included", async () => {
    // rho has no lazy arguments: the fallback expression runs even when the
    // key is present. The bump closure counts BOTH calls — 122 = hit(1)*100
    // + miss(2)*10 + count(2).
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 1);
        let mut count = 0;
        let bump = fn() -> i32 { count += 1; return count; };
        let hit = m.getOr("a", bump());
        let miss = m.getOr("z", bump());
        if count != 2 { return -1; }
        hit * 100 + miss * 10 + count
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 122);
    assert.equal(liveObjects, 0);
  });

  it("moves heap values and heap fallbacks with no leaks", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, string] = Map.new();
        m.set("k", "hello");
        let hit = m.getOr("k", "fallback");
        let miss = m.getOr("missing", "fallback2");
        if hit.charsCount() != 5 || miss != "fallback2" { return -1; }
        hit.charsCount()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 5);
    assert.equal(liveObjects, 0);
  });

  it("rides the wide slots: i64 and f64 values answer exactly", async () => {
    const src = `
      fn main() -> i64 {
        let mut m: Map[string, i64] = Map.new();
        m.set("big", 4294967297i64);
        let hit = m.getOr("big", 0i64);
        let miss = m.getOr("nope", 5000000000i64);
        let mut f: Map[i64, f64] = Map.new();
        f.set(7i64, 2.5);
        let fh = f.getOr(7i64, 0.0);
        let fm = f.getOr(8i64, 0.25);
        if fh != 2.5 || fm != 0.25 || miss != 5000000000i64 { return -1i64; }
        hit + miss
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 9294967297n);
    assert.equal(liveObjects, 0);
  });

  it("the bare spelling answers the same law", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 7);
        m.getOr( "a", 0) * 10 + m.getOr( "z", 3)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 73);
    assert.equal(liveObjects, 0);
  });

  it("a moved-temp receiver in a loop (the counter shape) stays leak-free", async () => {
    // The showcase counting loop: `m.set(k, m.getOr(k, 0) + 1)` — the map
    // rides evalArgs' temp on every call, 200 times over.
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        let mut i = 0;
        while i < 200 {
          let key = "k-\${i % 4}";
          m.set(key, m.getOr(key, 0) + 1);
          let _ = m.getOr("absent", i);
          i += 1;
        }
        if m.len() != 4 { return -1; }
        let mut total = 0;
        for (_, v) in m {
          total += v;
        }
        if total != 200 { return -2; }
        total
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 200);
    assert.equal(liveObjects, 0);
  });

  it("answers over a generic map of user structs, heap both sides", async () => {
    const src = `
      struct P { x: i32, tag: string }
      fn pick[K, T](m: Map[K, T], k: K, fb: T) -> T {
        m.getOr(k, fb)
      }
      fn main() -> i32 {
        let mut m: Map[i32, P] = Map.new();
        m.set(1, P { x: 10, tag: "one" });
        let hit = pick(m, 1, P { x: 0, tag: "none" });
        let miss = pick(m, 2, P { x: 99, tag: "default" });
        if hit.x != 10 || miss.x != 99 || miss.tag != "default" { return -1; }
        hit.x + miss.x
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 109);
    assert.equal(liveObjects, 0);
  });

  it("collapses the showcase get-or-default counting idiom end to end", async () => {
    const src = `
      fn main() -> i32 {
        // The shape the showcase spelled m.get(k).unwrapOr(0) + 1 per line;
        // getOr is the same law in one call.
        let lines = ["alpha", "beta", "alpha"];
        let mut counts: Map[string, i32] = Map.new();
        for w in lines {
          counts.set(w, counts.getOr(w, 0) + 1);
        }
        counts.getOr("alpha", -1) * 100 + counts.getOr("beta", -1) * 10 + counts.getOr("gamma", -1)
      }
    `;
    const { ret, liveObjects } = await run(src);
    // alpha=2, beta=1, gamma missing -> -1: 2*100 + 1*10 - 1.
    assert.equal(ret, 209);
    assert.equal(liveObjects, 0);
  });

  it("a miss is a read, not a write: the fallback is never inserted (the empty map included)", async () => {
    // The presence-tested READ: a miss answers the fallback and touches the
    // map — no setdefault. The zero-length edge rides the same law: the
    // empty map stays empty, and the second ask on the same absent key
    // misses again to the NEW fallback.
    const src = `
      fn main() -> i32 {
        let m: Map[string, i32] = Map.new();
        let f1 = m.getOr("gone", 41);
        let n1 = m.len();
        let f2 = m.getOr("gone", 7);
        f1 * 100 + n1 * 10 + f2
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 4107);
    assert.equal(liveObjects, 0);
  });

  it("a Bytes key reads by content: a content-equal key hits, distinct bytes miss", async () => {
    // Map[Bytes, V] keys hash by content, and getOr rides the same lookup
    // get does: the fresh Bytes carrying equal bytes hits the entry, a
    // different content (the empty buffer) misses.
    const src = `
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = Map.new();
        let mut k = Bytes.new();
        k.push(1);
        k.push(2);
        m.set(k, 9);
        let mut probe = Bytes.new();
        probe.push(1);
        probe.push(2);
        let hit = m.getOr(probe, 0);
        let miss = m.getOr(Bytes.new(), 3);
        hit * 10 + miss
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 93);
    assert.equal(liveObjects, 0);
  });

  it("a Set receiver has no getOr — Set gains nothing", async () => {
    // The changelog's stated boundary: set's presence test is `has`, and a
    // set holds no values to default — the name never resolves on a Set
    // receiver, with the plain no-method error (which points at the law).
    assert.match(
      errorsOf("fn main() { let s: Set[i32] = Set.new(); let _ = s.getOr(1, 0); }")[0]!,
      /type 'Set\[i32\]' has no method 'getOr'/,
    );
  });
});

describe("Map.getOr: the method-sugar law", () => {
  it("the builtin wins over an imported unit's same-named free fn", async () => {
    // Built-ins are consulted first: a unit exporting `getOr` over maps is
    // never reached through the dot-call on a Map receiver.
    const project = compileProject(
      `
      import "fb";
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 1);
        let hit = m.getOr("a", 99);
        let miss = m.getOr("z", 42);
        hit * 100 + miss
      }
      `,
      {
        resolve: (path) =>
          path.replace(/^\.\//, "") === "fb.rho"
            ? `pub fn getOr[T, U](m: Map[T, U], k: T, fb: U) -> U { return fb; }`
            : null,
      },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    assert.ok(project.result.rcVerify?.ok, "RC verify failed");
    const instance = await instantiateRho(project.result.wasm!.slice());
    const ret = (instance.exports.main as () => number)();
    // The builtin answers: 1 on the hit (the unit's always-fb would say 99).
    assert.equal(ret, 142);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });
});

describe("Map.getOrInit: the lazy build-and-store twin", () => {
  it("answers a hit without running the build, and builds and stores once on a miss", async () => {
    const src = `
      fn main() -> i32 {
        let mut runs = 0;
        let mut m: Map[i32, i32] = Map.new();
        m.set(7, 42);
        let hit = m.getOrInit(7, fn() -> i32 { runs += 1; return 99; });
        if hit != 42 || runs != 0 { return 1; }
        let miss = m.getOrInit(8, fn() -> i32 { runs += 1; return 99; });
        if miss != 99 || runs != 1 { return 2; }
        if m.get(8).unwrapOr(0) != 99 { return 3; }
        let again = m.getOrInit(8, fn() -> i32 { runs += 1; return -1; });
        if again != 99 || runs != 1 || m.len() != 2 { return 4; }
        // A second distinct miss builds its own stored entry once.
        let third = m.getOrInit(9, fn() -> i32 { runs += 1; return 7; });
        if third != 7 || runs != 2 || m.len() != 3 { return 5; }
        runs
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 2);
    assert.equal(liveObjects, 0);
  });

  it("moves heap keys and heap values through the miss arm leak-free", async () => {
    const src = `
      fn main() -> i32 {
        let mut runs = 0;
        let mut m: Map[string, string] = Map.new();
        let a = m.getOrInit("a", fn() -> string { runs += 1; return "first"; });
        let b = m.getOrInit("b", fn() -> string { runs += 1; return "second"; });
        let a2 = m.getOrInit("a", fn() -> string { runs += 1; return "third"; });
        if a != "first" || b != "second" || a2 != "first" { return 1; }
        if runs != 2 || m.len() != 2 { return 2; }
        // A Bytes key hashes by content; the built string value stays intact.
        let mut bm: Map[Bytes, string] = Map.new();
        let mut k = Bytes.new();
        k.push(1);
        k.push(2);
        let built = bm.getOrInit(k, fn() -> string { runs += 1; return "bytes"; });
        if built != "bytes" || runs != 3 || bm.len() != 1 { return 3; }
        // The hit over content-equal bytes does not build again.
        let mut probe = Bytes.new();
        probe.push(1);
        probe.push(2);
        if bm.getOrInit(probe, fn() -> string { runs += 1; return "nope"; }) != "bytes" { return 4; }
        if runs != 3 { return 5; }
        runs
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });

  it("handles tuple keys with a heap member and wide or f32 values", async () => {
    const src = `
      fn main() -> i32 {
        let mut runs = 0;
        let mut tm: Map[(i32, string), i32] = Map.new();
        let a = tm.getOrInit((1, "x"), fn() -> i32 { runs += 1; return 10; });
        let b = tm.getOrInit((1, "x"), fn() -> i32 { runs += 1; return 20; });
        if a != 10 || b != 10 || runs != 1 || tm.len() != 1 { return 1; }
        let c = tm.getOrInit((2, "y"), fn() -> i32 { runs += 1; return 30; });
        if c != 30 || runs != 2 || tm.len() != 2 { return 2; }
        let mut ts: Map[(i32, string), string] = Map.new();
        let s1 = ts.getOrInit((2, "y"), fn() -> string { runs += 1; return "built"; });
        let s2 = ts.getOrInit((2, "y"), fn() -> string { runs += 1; return "other"; });
        if s1 != "built" || s2 != "built" || runs != 3 { return 3; }
        let mut fm: Map[string, f64] = Map.new();
        if fm.getOrInit("pi", fn() -> f64 { return 3.5; }) != 3.5 { return 4; }
        if fm.getOrInit("pi", fn() -> f64 { return 0.0; }) != 3.5 { return 5; }
        let mut f32m: Map[string, f32] = Map.new();
        if f32m.getOrInit("h", fn() -> f32 { return 1.5f32; }) != 1.5f32 { return 6; }
        if f32m.getOrInit("h", fn() -> f32 { return 0.0f32; }) != 1.5f32 { return 7; }
        let mut f32t: Map[(i32, string), f32] = Map.new();
        if f32t.getOrInit((1, "a"), fn() -> f32 { return 2.5f32; }) != 2.5f32 { return 8; }
        if f32t.getOrInit((1, "a"), fn() -> f32 { return 0.0f32; }) != 2.5f32 { return 9; }
        let mut im: Map[i32, i64] = Map.new();
        if im.getOrInit(1, fn() -> i64 { return 5000000000i64; }) != 5000000000i64 { return 10; }
        if im.getOrInit(1, fn() -> i64 { return 1i64; }) != 5000000000i64 { return 11; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("stores a heap struct value and builds each key once inside a loop", async () => {
    const src = `
      struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let mut runs = 0;
        let mut pm: Map[i32, P] = Map.new();
        let p = pm.getOrInit(1, fn() -> P { return P { a: 3, b: 4 }; });
        if p.a != 3 || p.b != 4 { return 1; }
        let q = pm.getOrInit(1, fn() -> P { return P { a: 0, b: 0 }; });
        if q.a != 3 || q.b != 4 || pm.len() != 1 { return 2; }
        let mut lm: Map[string, string] = Map.new();
        let mut i = 0;
        while i < 50 {
          let k = "k-\${i % 5}";
          let v = lm.getOrInit(k, fn() -> string { return "v"; });
          if v != "v" { return 3; }
          i += 1;
        }
        if lm.len() != 5 { return 4; }
        if lm.getOrInit("k-0", fn() -> string { return "x"; }) != "v" { return 5; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });
});
