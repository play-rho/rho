import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-opt-res.rho"): Promise<{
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

describe("Option/Result methods: the checker's resolution law", () => {
  it("resolves the is* family and answers bool", () => {
    const src = `
      fn main() -> i32 {
        let o = Some(1);
        let r = Err("x");
        if !o.isSome() { return 1; }
        if o.isNone() { return 2; }
        if !r.isErr() { return 3; }
        if r.isOk() { return 4; }
        0
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });

  it("rejects wrong arities and unknown names with the collection method's diagnostic", () => {
    assert.match(errorsOf("fn main() { let _ = Some(1).isSome(1); }")[0]!, /method 'isSome' expects 0 argument\(s\), found 1/);
    assert.match(errorsOf("fn main() { let _ = Some(1).unwrapOr(); }")[0]!, /method 'unwrapOr' expects 1 argument\(s\), found 0/);
    assert.match(errorsOf("fn main() { let _ = Some(1).nope(); }")[0]!, /has no method 'nope'/);
    // mapErr is Result's word only.
    assert.match(errorsOf("fn main() { let _ = Some(1).mapErr(fn(e: i32) -> i32 { e }); }")[0]!, /has no method 'mapErr'/);
  });

  it("unwrapOrElse and expect are not the surface: both refuse naming the receiver", () => {
    // The names other languages spell for the lazy fallback and the
    // labelled trap have no rho method behind them — the manual-unwrap-or
    // rewrite targets unwrapOr alone, so a coming-from-Rust spelling gets
    // the pointed method-family refusal, never a silent fallback.
    assert.match(
      errorsOf("fn main() { let _ = Some(1).unwrapOrElse(fn() -> i32 { 0 }); }")[0]!,
      /has no method 'unwrapOrElse'/,
    );
    assert.match(errorsOf("fn main() { let _ = Some(1).expect(\"boom\"); }")[0]!, /has no method 'expect'/);
    assert.match(errorsOf("fn main() { let r = Ok(1); let _ = r.unwrapOrElse(fn() -> i32 { 0 }); }")[0]!, /has no method 'unwrapOrElse'/);
  });

  it("pins unwrapOr's fallback to the payload type", () => {
    assert.match(errorsOf("fn main() { let _ = Some(1).unwrapOr(\"x\"); }")[0]!, /unwrapOr fallback/);
  });

  it("demands a one-parameter function whose parameter is the payload", () => {
    assert.match(
      errorsOf("fn main() { let _ = Some(1).map(2); }")[0]!,
      /method 'map' takes a function 'i32 -> R'/,
    );
    assert.match(
      errorsOf("fn main() { let _ = Some(1).map(fn(a: i32, b: i32) -> i32 { a }); }")[0]!,
      /takes a one-parameter function, found 2/,
    );
    assert.match(
      errorsOf("fn main() { let _ = Some(1).map(fn(s: string) -> i32 { 0 }); }")[0]!,
      /map's function parameter/,
    );
  });

  it("pins andThen's function return to the same enum shape", () => {
    assert.match(
      errorsOf("fn main() { let _ = Some(1).andThen(fn(v: i32) -> i32 { v }); }")[0]!,
      /takes a function returning Option\[U\], found a function returning 'i32'/,
    );
    assert.match(
      errorsOf(
        `enum Other { One }
        fn main() { let _ = Some(1).andThen(fn(v: i32) -> Other { Other.One }); }`,
      )[0]!,
      /takes a function returning Option\[U\]/,
    );
  });

  it("keeps the user's own enum methods reachable — the builtin surface resolves only on the builtin enums", () => {
    const src = `
      enum Opt { Yes(i32) }
      impl Opt {
        fn isSome(self) -> bool { true }
      }
      fn main() -> i32 {
        let o = Opt.Yes(1);
        if o.isSome() { 1 } else { 0 }
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });
});

describe("Option/Result methods: the runtime laws", () => {
  it("unwrapOr answers the payload or the fallback, and the receiver keeps its value", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 1);
        let hit = m.get("a");
        let miss = m.get("z");
        let a = hit.unwrapOr(0);
        let b = miss.unwrapOr(42);
        // The receiver keeps its value through unwrapOr: both is* reads and
        // a second unwrapOr on the same bindings stay valid.
        let a2 = hit.unwrapOr(7);
        if !hit.isSome() || miss.isSome() { return -1; }
        a + b + a2
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1 + 42 + 1);
    assert.equal(liveObjects, 0);
  });

  it("unwrapOr moves a heap payload and a heap fallback with no leaks", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, string] = Map.new();
        m.set("k", "hello");
        let s = m.get("k").unwrapOr("fallback");
        let n = m.get("missing").unwrapOr("fallback2");
        if s.charsCount() != 5 || n != "fallback2" { return -1; }
        s.charsCount()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 5);
    assert.equal(liveObjects, 0);
  });

  it("the fallback evaluates eagerly: its effect lands even when the value carries", async () => {
    // The law the W0013 rewrite stands on: the method materializes its
    // argument on EVERY call, the match only on the absent arm — so a
    // side-effecting fallback is observed even on the carrying path, and
    // the rewrite must never suggest itself there.
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 1);
        let hit = m.get("a").unwrapOr(note(m));
        let ran = m.get("ran").unwrapOr(0);
        let miss = m.get("z").unwrapOr(note(m));
        hit * 100 + ran * 10 + miss
      }
      fn note(mut m: Map[string, i32]) -> i32 {
        m.set("ran", 1);
        9
      }
    `;
    const { ret, liveObjects } = await run(src);
    // hit = 1 (the payload — the effect ran anyway: m["ran"] = 1), the miss
    // path answers the fallback's own 9.
    assert.equal(ret, 119);
    assert.equal(liveObjects, 0);
  });

  it("Result's unwrapOr answers the Ok payload or the Err fallback, leak-free", async () => {
    const src = `
      fn ok() -> Result[i32, string] { Ok(7) }
      fn bad() -> Result[i32, string] { Err("boom") }
      fn main() -> i32 {
        let a = ok().unwrapOr(0);
        let b = bad().unwrapOr(0 - 1);
        if !bad().isErr() { return -2; }
        a * 10 + b
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 69);
    assert.equal(liveObjects, 0);
  });

  it("a three-deep unwrapOr chain over nested Options stays leak-free", async () => {
    // Each hop's eager fallback is itself an Option the chain unwraps: the
    // fallbacks materialize on every hop and the nested groups move and
    // drop to zero live objects.
    const src = `
      fn main() -> i32 {
        let deep: Option[Option[Option[i32]]] = Some(Some(Some(5)));
        let half: Option[Option[Option[i32]]] = Some(Some(None));
        let gone: Option[Option[Option[i32]]] = None;
        let a = deep.unwrapOr(None).unwrapOr(None).unwrapOr(0);
        let b = half.unwrapOr(None).unwrapOr(None).unwrapOr(0);
        let c = gone.unwrapOr(None).unwrapOr(None).unwrapOr(0);
        a * 100 + b * 10 + c
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 500);
    assert.equal(liveObjects, 0);
  });

  it("map over a scalar payload, including a heap result built into a fresh Some", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 2);
        let doubled = m.get("a").map(fn(v: i32) -> i32 { v * 10 });
        let text = m.get("a").map(fn(v: i32) -> string { "x" });
        let miss = m.get("z").map(fn(v: i32) -> i32 { v * 10 });
        let d = doubled.unwrapOr(0);
        let t = text.unwrapOr("?");
        let z = miss.unwrapOr(0);
        if t != "x" || z != 0 || !miss.isNone() { return -1; }
        d
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 20);
    assert.equal(liveObjects, 0);
  });

  it("andThen chains, the None path stays None, and a heap chain stays leak-free", async () => {
    const src = `
      fn parseDigit(c: char) -> Option[i32] {
        if c >= '0' && c <= '9' { return Some(c as i32 - '0' as i32); }
        None
      }
      fn main() -> i32 {
        let digits = "a1b".chars();
        let mut total = 0;
        let mut i = 0;
        while i < digits.len() {
          let d = Some(digits.get(i)).andThen(fn(c: char) -> Option[i32] { parseDigit(c) });
          total = total + d.unwrapOr(0);
          i = i + 1;
        }
        total
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1);
    assert.equal(liveObjects, 0);
  });

  it("Result map keeps the Err payload and mapErr re-renders it", async () => {
    const src = `
      fn main() -> i32 {
        let ok = Ok(2);
        let bad = Err(404);
        let mapped = ok.map(fn(v: i32) -> i32 { v * 100 });
        let stillErr = bad.map(fn(v: i32) -> i32 { v });
        let rendered = bad.mapErr(fn(code: i32) -> string { "code" });
        let m = mapped.unwrapOr(0);
        if stillErr.isOk() { return 1; }
        // Read the re-rendered error through the match (unwrapOr answers the
        // OK side; the Err side is the match's word).
        let mut msg = "";
        match rendered {
          Err(text) => { msg = text; }
          Ok(_) => { return 2; }
        }
        if msg != "code" || m != 200 { return 3; }
        println(msg);
        0
      }
    `;
    const { stdout, ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(stdout, "code\n");
    assert.equal(liveObjects, 0);
  });

  it("Result andThen propagates the Err payload the receiver keeps", async () => {
    const src = `
      fn half(v: i32) -> Result[i32, string] {
        if v % 2 == 0 { return Ok(v / 2); }
        Err("odd")
      }
      fn main() -> i32 {
        let a = Ok(20).andThen(fn(v: i32) -> Result[i32, string] { half(v) });
        let b = Err(1).andThen(fn(v: i32) -> Result[i32, string] { half(v) });
        if !b.isErr() { return -1; }
        a.unwrapOr(0) + b.unwrapOr(0)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 10);
    assert.equal(liveObjects, 0);
  });

  it("a method call on a fresh receiver (the moved-temp shape) stays leak-free in a loop", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        let mut i = 0;
        while i < 50 {
          m.set("k", i);
          let _ = m.get("k").unwrapOr(-1);
          let _ = m.get("z").map(fn(v: i32) -> i32 { v + 1 }).unwrapOr(0);
          i = i + 1;
        }
        m.len()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 1);
    assert.equal(liveObjects, 0);
  });
});

describe("Option/Result methods: nested payloads and first-class fns", () => {
  it("methods over Option[Option[T]]: the payload fallback, the nested map, the flattening chain", async () => {
    // The builtin surface resolves on whatever T already is — an Option
    // included. unwrapOr's fallback IS the nested Option (None typed by the
    // payload), map's closure rebuilds the inner enum, and andThen's law
    // shows its flatten: a function returning Option[U] answers Option[U],
    // one level fewer than the receiver.
    const src = `
      fn main() -> i32 {
        let o: Option[Option[i32]] = Some(Some(3));
        let none: Option[Option[i32]] = None;
        let inner = o.unwrapOr(None);
        let miss = none.unwrapOr(None);
        let doubled = o.map(fn(oo: Option[i32]) -> Option[i32] { oo.map(fn(v: i32) -> i32 { v * 2 }) });
        let chainSome = o.andThen(fn(oo: Option[i32]) -> Option[i32] { oo });
        let chainMiss = none.andThen(fn(oo: Option[i32]) -> Option[i32] { oo });
        if !miss.isNone() || !chainMiss.isNone() { return -1; }
        inner.unwrapOr(0) + doubled.unwrapOr(None).unwrapOr(0) + chainSome.unwrapOr(0)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 12);
    assert.equal(liveObjects, 0);
  });

  it("mapErr over Result[T, Option[E]]: the error payload is itself an Option", async () => {
    // The errType side of the same law: mapErr's function parameter is
    // checked against Option[E] when the error payload is an Option.
    const src = `
      fn main() -> i32 {
        let bad: Result[i32, Option[string]] = Err(Some("deep"));
        let quiet: Result[i32, Option[string]] = Err(None);
        let re = bad.mapErr(fn(o: Option[string]) -> Option[string] { o.map(fn(s: string) -> string { "was: \${s}" }) });
        let kept = quiet.mapErr(fn(o: Option[string]) -> Option[string] { o });
        if !re.isErr() || !kept.isErr() { return -1; }
        let mut msg = "";
        match re {
          Err(Some(text)) => { msg = text; }
          _ => { return -2; }
        }
        if msg.charsCount() != 9 { return -3; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("a Result whose Ok payload is itself a Result: two-level match arms pick the inner row", async () => {
    // The nesting the method suites never spell: Result[Result[T, E], E],
    // where the outer pattern must destructure through Ok into the inner
    // enum's own constructors. Each of the three reachable rows picks its
    // own arm; an Err on the outer row never inspects the payload.
    const src = `
      fn inner(ok: bool) -> Result[i32, string] {
        if ok { return Ok(5); }
        return Err("deep");
      }
      fn outer(ok: bool, innerOk: bool) -> Result[Result[i32, string], string] {
        if ok { return Ok(inner(innerOk)); }
        return Err("outer");
      }
      fn main() -> i32 {
        let mut h = 0;
        match outer(true, true) {
          Ok(Ok(v)) => { h += v; }
          Ok(Err(m)) => { h += 100; }
          Err(m) => { h += 1000; }
        }
        match outer(true, false) {
          Ok(Ok(v)) => { h += 1; }
          Ok(Err(m)) => { h += 10; }
          Err(m) => { h += 100; }
        }
        match outer(false, true) {
          Ok(Ok(v)) => { h += 1; }
          Ok(Err(m)) => { h += 1; }
          Err(m) => { h += 100; }
        }
        return h;
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 115);
    assert.equal(liveObjects, 0);
  });

  it("the function argument may be a first-class fn, not only a closure", async () => {
    // The spec's sentence: "The function is a closure or a first-class fn".
    // Every pinned call site passed a closure; the named-fn spelling rides
    // the ordinary fn-value wrapping.
    const src = `
      fn dub(v: i32) -> i32 { v * 2 }
      fn half(v: i32) -> Result[i32, string] {
        if v % 2 == 0 { Ok(v / 2) } else { Err("odd") }
      }
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("k", 21);
        let mapped = m.get("k").map(dub);
        let chained = Ok(24).andThen(half);
        mapped.unwrapOr(0) + chained.unwrapOr(0)
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 54);
    assert.equal(liveObjects, 0);
  });
});

describe("Option.unwrap: the trapping builtin", () => {
  it("Some answers the payload, a temporary receiver included", async () => {
    const src = `
      fn main() -> i32 {
        let o = Some(21);
        o.unwrap() + Some(21).unwrap()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 42);
    assert.equal(liveObjects, 0);
  });

  it("a heap payload comes back whole and the receiver's RC stays balanced", async () => {
    const src = `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("k", 7);
        let v = m.get("k").unwrap();
        println("\${v}");
        0
      }
    `;
    const { ret, liveObjects, stdout } = await run(src);
    assert.equal(ret, 0);
    assert.equal(stdout, "7\n");
    assert.equal(liveObjects, 0);
  });

  it("None traps — the runtime half lives in traps.test.ts (kind 8)", () => {
    // Checker-side: None's unwrap type-checks fine (the trap is a runtime
    // law, like an out-of-bounds index); this pin only fixes the method's
    // answer type at the Some arm's payload.
    assert.equal(check("fn main() -> i32 { let v = Option.None.unwrap(); v }").ok, true);
  });

  it("Result has no unwrap: the method-family diagnostic names the receiver", () => {
    assert.match(
      errorsOf("fn main() { let r = Ok(1); let _ = r.unwrap(); }")[0]!,
      /type 'Result\[i32, i32\]' has no method 'unwrap'/,
    );
  });

  it("arity is zero, pinned with the collection-method voice", () => {
    assert.match(
      errorsOf("fn main() { let _ = Some(1).unwrap(2); }")[0]!,
      /method 'unwrap' expects 0 argument\(s\), found 1/,
    );
  });
});
