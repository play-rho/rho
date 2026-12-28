import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format, EnumDef } from "../src/index.js";

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number | bigint>(source: string): Promise<{
  value: T;
  liveObjects: number;
}> {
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
    `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );

  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => T;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  const liveObjects = live();
  return { value, liveObjects };
}

function errorsOf(source: string): string[] {
  return check(source).diagnostics.map((d) => `${d.severity}: ${d.message}`);
}

function warningsOf(source: string): { warnings: string[]; errors: string[]; ok: boolean } {
  const res = check(source);
  return {
    warnings: res.diagnostics.filter((d) => d.severity === "warning").map((d) => d.message),
    errors: res.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    ok: res.ok,
  };
}

describe("match: multi-payload variants", () => {
  it("constructs, matches and destructures two payload values", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { Two(i32, i32), One(i32), Empty }

      fn describe(e: E) -> i32 {
        match e {
          E.Two(a, b) => a * 100 + b,
          E.One(x) => x,
          E.Empty => -1,
        }
      }

      fn main() -> i32 {
        describe(E.Two(3, 21)) * 1000 + describe(E.One(7)) * 10 + describe(E.Empty)
      }
    `);
    // Two(3,21) = 321, One(7) = 7, Empty = -1 => 321000 + 70 - 1 = 321069
    assert.equal(value, 321069);
    assert.equal(liveObjects, 0);
  });

  it("packs the variant into the tag word and lays payload slots out from +12", () => {
    const res = compile(`
      enum Layout { A(i64), B(i32, i32), C(string, i64), D }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const def = res.ir!.enums.find((e: EnumDef) => e.name === "Layout")!;
    const a = def.variants[0]!;
    const b = def.variants[1]!;
    const c = def.variants[2]!;
    const d = def.variants[3]!;
    // The variant rides the type-tag word's high half (no variant word of
    // its own), so payload slots begin at +12; an 8-byte slot keeps its
    // natural alignment (+16).
    assert.equal(a.payloads.length, 1);
    assert.equal(a.slots[0]!.offset, 16);
    assert.equal(a.slots[0]!.heap, false);
    assert.equal(b.slots[0]!.offset, 12);
    assert.equal(b.slots[1]!.offset, 16);
    assert.equal(c.slots[0]!.offset, 12);
    assert.equal(c.slots[0]!.heap, true);
    assert.equal(c.slots[1]!.offset, 16);
    assert.equal(d.payloads.length, 0);
    assert.equal(d.slots.length, 0);
    // The enum size accommodates the widest variant (A and C end at 24).
    assert.equal(def.size, 24);
  });

  it("the packed variant survives rebinding through every variant, and the shrunken wrappers stay leak-free under churn", async () => {
    // The variant rides the type-tag word's high half (allocEnum packs
    // `typeId | (variant << 16)`; every tag read masks or shifts). This
    // program rebinds ONE variable through every variant of a mixed-shape
    // enum — each rebinding rewrites the whole tag word, each match peels
    // the variant back off — then churns the 16-byte wrapper class (an
    // Option[i32] wrapper is align8(12 + 4) = 16 bytes under the packed
    // layout) so the free list recycles the shrunken blocks across variant
    // boundaries. A mis-packed tag read or write shows up as a wrong arm,
    // a missed drop, or live objects at exit.
    const { value, liveObjects } = await runMain(`
      enum Shape { Dot, Bar(string, i32), Wide(i64), Nest(Option[i32]) }

      fn none() -> Option[i32] {
        None
      }

      fn label(s: Shape) -> i32 {
        match s {
          Shape.Dot => 1,
          Shape.Bar(text, n) => n + text.len() * 10,
          Shape.Wide(v) => if v > 7_000_000_000i64 { 300 } else { 301 },
          Shape.Nest(o) => if o.isSome() { 400 + o.unwrapOr(-7) } else { 499 },
        }
      }

      fn main() -> i32 {
        let mut s = Shape.Dot;
        let mut acc = label(s);
        s = Shape.Bar("abc", 5);
        acc += label(s);
        s = Shape.Wide(8_000_000_000i64);
        acc += label(s);
        s = Shape.Nest(none());
        acc += label(s);
        s = Shape.Nest(Some(23));
        acc += label(s);
        // Churn the wrapper class: every arm allocates, drops and leaves the
        // block for the next iteration's different variant.
        let mut i = 0;
        while i < 20000 {
          let a = Some(i);
          if a.isSome() { acc += 1; }
          let b = none();
          if b.isNone() { acc += 1; }
          let r = Ok(i);
          if r.isOk() { acc += 1; }
          let e = Err("x");
          if e.isErr() { acc += 1; }
          i += 1;
        }
        acc
      }
    `);
    // 1 + 35 + 300 + 499 + 423 = 1258, plus 4 per churn iteration.
    assert.equal(value, 1258 + 4 * 20000);
    assert.equal(liveObjects, 0);
  });

  it("handles payloads mixing a heap string and value types with zero leaks", async () => {
    const { value, liveObjects } = await runMain(`
      enum Pair { Two(string, i32), None }

      fn pick(p: Pair) -> i32 {
        match p {
          Pair.Two(s, n) => n + s.len(),
          Pair.None => 0,
        }
      }

      fn main() -> i32 {
        let a = Pair.Two("hello", 40);
        let b = Pair.None;
        pick(a) * 100 + pick(b) + pick(Pair.Two("", 5))
      }
    `);
    // 45 * 100 + 0 + 5 = 4505
    assert.equal(value, 4505);
    assert.equal(liveObjects, 0);
  });

  it("handles two heap payload slots (string, string) with zero leaks", async () => {
    const { value, liveObjects } = await runMain(`
      enum Names { Both(string, string), Neither }

      fn joined_len(n: Names) -> i32 {
        match n {
          Names.Both(a, b) => a.len() + b.len(),
          Names.Neither => 0,
        }
      }

      fn first(n: Names) -> string {
        match n {
          Names.Both(a, _) => a,
          Names.Neither => "x",
        }
      }

      fn main() -> i32 {
        let n = Names.Both("alpha", "beta!");
        let f = first(n);
        joined_len(n) * 100 + f.len()
      }
    `);
    // ("alpha" + "beta!") = 10 chars, first = "alpha" => 10 * 100 + 5 = 1005
    assert.equal(value, 1005);
    assert.equal(liveObjects, 0);
  });

  it("rejects wrong payload arity in constructor calls and patterns", () => {
    const ctor = errorsOf(`
      enum E { Two(i32, i32), None }
      fn main() -> i32 {
        let e = E.Two(1);
        0
      }
    `);
    assert.ok(ctor.some((m) => m.includes("expects 2 payload value(s), found 1")));

    const pattern = errorsOf(`
      enum E { Two(i32, i32), None }
      fn f(e: E) -> i32 {
        match e {
          E.Two(a) => a,
          E.None => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(pattern.some((m) => m.includes("expects 2 pattern(s), found 1")));
  });
});

describe("match: literal scrutinees", () => {
  it("matches i32 literals including negative integers", async () => {
    const { value, liveObjects } = await runMain(`
      fn classify(n: i32) -> i32 {
        match n {
          -1 => 10,
          0 => 20,
          7 => 30,
          _ => 40,
        }
      }

      fn main() -> i32 {
        classify(-1) + classify(0) * 100 + classify(7) * 10000 + classify(-42)
      }
    `);
    // 10 + 2000 + 300000 + 40 = 302050
    assert.equal(value, 302050);
    assert.equal(liveObjects, 0);
  });

  it("matches i64 literals", async () => {
    const { value, liveObjects } = await runMain(`
      fn w(v: i64) -> i64 {
        match v {
          -4611686018427387904i64 => 7i64,
          123456789012i64 => 2i64,
          x => x,
        }
      }

      fn main() -> i64 {
        let halfMin = 0i64 - 4611686018427387904i64;
        w(halfMin) * 10 + w(123456789012i64) * 100 + w(5i64)
      }
    `);
    // 7 * 10 + 2 * 100 + 5 = 275
    assert.equal(value, 275n);
    assert.equal(liveObjects, 0);
  });

  it("matches byte and char literals", async () => {
    const { value, liveObjects } = await runMain(`
      fn from_byte(v: byte) -> byte {
        match v {
          0 => 0,
          other => other,
        }
      }

      fn from_char(v: char) -> i32 {
        match v {
          'a' => 1,
          'b' => 2,
          _ => 3,
        }
      }

      fn main() -> i64 {
        let mut acc = 0i64;
        if from_byte(0) == 0
          && from_byte(200) == 200
          && from_char('a') == 1
          && from_char('b') == 2
          && from_char('z') == 3
        {
          acc = 1123i64;
        }
        acc
      }
    `);
    assert.equal(value, 1123n);
    assert.equal(liveObjects, 0);
  });

  it("matches bool with both literals", async () => {
    const { value, liveObjects } = await runMain(`
      fn b(v: bool) -> i32 {
        match v {
          true => 1,
          false => 2,
        }
      }

      fn main() -> i32 {
        b(true) * 10 + b(false)
      }
    `);
    assert.equal(value, 12);
    assert.equal(liveObjects, 0);
  });

  it("matches string literals against a string scrutinee with a binding catch-all", async () => {
    const { value, liveObjects } = await runMain(`
      fn len2(s: string) -> i32 {
        match s {
          "ab" => 100,
          other => other.len(),
        }
      }

      fn main() -> i32 {
        len2("ab") * 10 + len2("wxyz") + len2("")
      }
    `);
    // 1000 + 4 + 0 = 1004
    assert.equal(value, 1004);
    assert.equal(liveObjects, 0);
  });

  it("rejects an integer literal pattern against a float scrutinee", () => {
    const msgs = errorsOf(`
      fn main() -> i32 {
        match 1.5 {
          1 => 1,
          _ => 0,
        }
      }
    `);
    assert.ok(msgs.some((m) => m.includes("integer literal pattern requires an integer scrutinee, found 'f64'")));
  });

  it("rejects literal patterns that cannot compare with the scrutinee type", () => {
    const msgs = errorsOf(`
      fn main() -> i32 {
        match 5 {
          "five" => 1,
          _ => 0,
        }
      }
    `);
    assert.ok(msgs.some((m) => m.includes("string literal pattern requires a string scrutinee")));

    const bools = errorsOf(`
      fn main() -> i32 {
        match 5 {
          true => 1,
          _ => 0,
        }
      }
    `);
    assert.ok(bools.some((m) => m.includes("boolean literal pattern requires a bool scrutinee")));
  });

  it("requires a catch-all arm for non-enum scrutinees", () => {
    const i32Msgs = errorsOf(`
      fn main() -> i32 {
        match 5 {
          1 => 1,
          2 => 2,
        }
      }
    `);
    assert.ok(i32Msgs.some((m) => m.includes("match on i32 needs a catch-all arm; add '_ =>'")));

    const strMsgs = errorsOf(`
      fn main() -> i32 {
        match "x" {
          "y" => 1,
        }
      }
    `);
    assert.ok(strMsgs.some((m) => m.includes("match on string needs a catch-all arm; add '_ =>'")));

    const boolMsgs = errorsOf(`
      fn main() -> i32 {
        match true {
          true => 1,
        }
      }
    `);
    assert.ok(boolMsgs.some((m) => m.includes("match on bool is not exhaustive")));

    // A binding arm counts as a catch-all.
    const binding = check(`
      fn main() -> i32 {
        match 5 {
          1 => 10,
          other => 20,
        }
      }
    `);
    assert.equal(binding.ok, true, JSON.stringify(binding.diagnostics));

    // Both bool literals count as exhaustive.
    const both = check(`
      fn main() -> i32 {
        match false {
          true => 1,
          false => 2,
        }
      }
    `);
    assert.equal(both.ok, true, JSON.stringify(both.diagnostics));
  });

  it("warns on unreachable literal and variant arms but not on refinements", () => {
    const dupLit = warningsOf(`
      fn f(n: i32) -> i32 {
        match n {
          1 => 10,
          1 => 20,
          _ => 30,
        }
      }
      fn main() -> i32 { f(1) }
    `);
    assert.equal(dupLit.ok, true);
    assert.ok(dupLit.warnings.some((w) => w.includes("unreachable match arm")));

    const afterWildcard = warningsOf(`
      fn f(n: i32) -> i32 {
        match n {
          _ => 1,
          2 => 3,
        }
      }
      fn main() -> i32 { f(1) }
    `);
    assert.ok(
      afterWildcard.warnings.some((w) => w.includes("unreachable match arm: a previous arm already matches everything")),
    );

    const dupVariant = warningsOf(`
      enum E { A(i32), B }
      fn f(e: E) -> i32 {
        match e {
          E.A(x) => x,
          E.A(y) => y,
          E.B => 2,
        }
      }
      fn main() -> i32 { f(E.A(1)) }
    `);
    assert.ok(dupVariant.warnings.some((w) => w.includes("unreachable match arm")));
    assert.equal(dupVariant.errors.length, 0);

    // A literal arm followed by the general arm of the same variant is fine.
    const refined = warningsOf(`
      enum E { A(i32), B }
      fn f(e: E) -> i32 {
        match e {
          E.A(5) => 50,
          E.A(x) => x,
          E.B => 2,
        }
      }
      fn main() -> i32 { f(E.A(6)) }
    `);
    assert.equal(refined.ok, true);
    assert.equal(refined.warnings.length, 0);
  });
});

describe("match: unreachable arm analysis", () => {
  /** The { message, start, end } view of the warning diagnostics of `source`. */
  function warningsWithSpans(source: string): { message: string; start: number; end: number }[] {
    const res = check(source);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    return res.diagnostics
      .filter((d) => d.severity === "warning")
      .map((d) => ({ message: d.message, start: d.start, end: d.end }));
  }

  it("warns on the second of two identical literal arms only, on its pattern span", () => {
    const source = [
      "fn f(n: i32) -> i32 {",
      "  match n {",
      "    3 => 1,",
      "    3 => 2,",
      "    _ => 0,",
      "  }",
      "}",
      "fn main() -> i32 { f(3) }",
    ].join("\n");
    const warns = warningsWithSpans(source);
    assert.equal(warns.length, 1, JSON.stringify(warns));
    assert.equal(warns[0]!.message, "unreachable match arm");
    const start = source.indexOf("3 => 2");
    // The span is the duplicated `3` pattern of the second arm.
    assert.deepEqual(warns[0], { message: "unreachable match arm", start, end: start + 1 });
  });

  it("uses the previous-arm wording for every arm after a catch-all", () => {
    const source = [
      "fn f(n: i32) -> i32 {",
      "  match n {",
      "    _ => 1,",
      "    2 => 3,",
      "    4 => 5,",
      "  }",
      "}",
      "fn main() -> i32 { f(2) }",
    ].join("\n");
    const warns = warningsWithSpans(source);
    assert.equal(warns.length, 2, JSON.stringify(warns));
    const wording = "unreachable match arm: a previous arm already matches everything";
    const at = (text: string) => {
      const start = source.indexOf(text);
      return { message: wording, start, end: start + 1 };
    };
    assert.deepEqual(warns, [at("2 => 3"), at("4 => 5")]);
  });

  it("keeps the plain wording after an or-pattern with a wildcard alternative", () => {
    // No top-level catch-all exists, so the later arm must get the plain
    // "unreachable match arm", not the previous-arm wording.
    const { warnings, errors, ok } = warningsOf(`
      enum Opt { Some(i32), None }
      fn f(o: Opt) -> i32 {
        match o {
          Opt.Some(_) | None => 1,
          Opt.Some(3) => 2,
        }
      }
      fn main() -> i32 { f(Opt.Some(3)) }
    `);
    assert.equal(ok, true, JSON.stringify(errors));
    assert.deepEqual(warnings, ["unreachable match arm"]);
  });

  it("reports every later arm after an integer or-pattern with a wildcard alternative", () => {
    const { warnings, errors } = warningsOf(`
      fn f(n: i32) -> i32 {
        match n {
          1 | _ => 1,
          2 => 2,
          3 => 4,
        }
      }
      fn main() -> i32 { f(2) }
    `);
    assert.deepEqual(errors, []);
    assert.deepEqual(warnings, ["unreachable match arm", "unreachable match arm"]);
  });

  it("reports a catch-all after a jointly-total or-pattern with the plain wording", () => {
    // `Some(_) | None` covers the whole enum without any wildcard
    // alternative, and the catch-all still counts as unreachable.
    const { warnings, errors, ok } = warningsOf(`
      enum Opt { Some(i32), None }
      fn f(o: Opt) -> i32 {
        match o {
          Opt.Some(_) | None => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { f(Opt.None) }
    `);
    assert.equal(ok, true, JSON.stringify(errors));
    assert.deepEqual(warnings, ["unreachable match arm"]);
  });

  it("warns on duplicate variant arms with identical payloads but not on different ones", () => {
    const source = `
      enum E { A(i32), B }
      fn f(e: E) -> i32 {
        match e {
          E.A(5) => 50,
          E.A(5) => 55,
          E.A(6) => 60,
          E.B => 2,
          E.A(_) => 0,
        }
      }
      fn main() -> i32 { f(E.A(5)) }
    `;
    const warns = warningsWithSpans(source);
    assert.equal(warns.length, 1, JSON.stringify(warns));
    assert.equal(warns[0]!.message, "unreachable match arm");
    // The warning sits on the second `E.A(5)` pattern, not the first.
    const armStart = source.indexOf("E.A(5) => 55");
    assert.ok(
      warns[0]!.start >= armStart && warns[0]!.end <= armStart + "E.A(5) => 55".length,
      `warning span ${warns[0]!.start}..${warns[0]!.end} is not on the second E.A(5) arm`,
    );
  });
});

describe("match: nested patterns", () => {
  it("matches three-deep nested variants with heap payloads", async () => {
    const { value, liveObjects } = await runMain(`
      enum Leaf { V(string), Tip }
      enum Mid { Wrap(Leaf), Slot }
      enum Top { Hold(Mid), Nothing }

      fn depth(t: Top) -> i32 {
        match t {
          Top.Hold(Mid.Wrap(Leaf.V(s))) => s.len() + 100,
          Top.Hold(_) => 250,
          Top.Nothing => 400,
        }
      }

      fn main() -> i32 {
        depth(Top.Hold(Mid.Wrap(Leaf.V("abcd")))) * 10
          + depth(Top.Hold(Mid.Wrap(Leaf.Tip)))
          + depth(Top.Nothing)
      }
    `);
    // 104 * 10 + 250 + 400 = 1690
    assert.equal(value, 1690);
    assert.equal(liveObjects, 0);
  });

  it("moves a bound nested heap payload out of the match without leaks", async () => {
    const { value, liveObjects } = await runMain(`
      enum Leaf { V(string), Tip }
      enum Mid { Wrap(Leaf), Slot }
      enum Top { Hold(Mid), Nothing }

      fn unwrapped(t: Top) -> string {
        match t {
          Top.Hold(Mid.Wrap(Leaf.V(s))) => s,
          Top.Hold(_) => "fallback",
          Top.Nothing => "nothing",
        }
      }

      fn main() -> i32 {
        let a = unwrapped(Top.Hold(Mid.Wrap(Leaf.V("hello"))));
        let b = unwrapped(Top.Hold(Mid.Slot));
        let c = unwrapped(Top.Nothing);
        a.len() * 100 + b.len() * 10 + c.len()
      }
    `);
    // 5 * 100 + 8 * 10 + 7 = 587
    assert.equal(value, 587);
    assert.equal(liveObjects, 0);
  });

  it("matches a literal inside a variant inside a variant", async () => {
    const { value, liveObjects } = await runMain(`
      enum Inner { A(i32), B }
      enum Outer { W(Inner), Z }

      fn f(o: Outer) -> i32 {
        match o {
          Outer.W(Inner.A(5)) => 1,
          Outer.W(Inner.A(n)) => n,
          Outer.W(_) => 100,
          Outer.Z => 200,
        }
      }

      fn main() -> i32 {
        f(Outer.W(Inner.A(5))) * 1000
          + f(Outer.W(Inner.A(42))) * 10
          + f(Outer.W(Inner.B))
          + f(Outer.Z)
      }
    `);
    // 1000 + 420 + 100 + 200 = 1720
    assert.equal(value, 1720);
    assert.equal(liveObjects, 0);
  });

  it("matches a string literal nested in a Some pattern without consuming the scrutinee on mismatch", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(o: Option[string]) -> i32 {
        match o {
          Some("x") => 1,
          Some(s) => s.len(),
          None => 0,
        }
      }

      fn main() -> i32 {
        f(Some("x")) * 100
          + f(Some("abcd")) * 10
          + f(None)
      }
    `);
    // 100 + 40 + 0 = 140 (the failing literal arm must not disturb the payload)
    assert.equal(value, 140);
    assert.equal(liveObjects, 0);
  });

  it("rejects a variant pattern against a non-enum scrutinee", () => {
    const msgs = errorsOf(`
      fn main() -> i32 {
        match 5 {
          Some(x) => x,
          _ => 0,
        }
      }
    `);
    assert.ok(msgs.some((m) => m.includes("requires an enum scrutinee")));
  });

  it("rejects a nested pattern whose sub-pattern type is wrong", () => {
    const msgs = errorsOf(`
      enum Inner { A(i32) }
      enum Outer { W(Inner), Z }
      fn f(o: Outer) -> i32 {
        match o {
          Outer.W(7) => 1,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("cannot match a literal pattern against type 'Inner'")));
  });

  it("keeps RC balanced when arms use break and continue inside a loop", async () => {
    const { value, liveObjects } = await runMain(`
      enum Ev { Add(string, i32), Skip, End }

      fn main() -> i32 {
        let mut events: Array[Ev] = Array.new();
        events.push( Ev.Add("a", 1));
        events.push( Ev.Add("bb", 2));
        events.push( Ev.Skip);
        events.push( Ev.Add("ccc", 3));
        events.push( Ev.End);
        let mut total = 0;
        let mut i = 0;
        while i < 5 {
          let e = events.get( i);
          total += match e {
            Ev.Add(name, n) => name.len() * n,
            Ev.Skip => { i += 1; continue; }
            Ev.End => { break; }
          };
          i += 1;
        }
        total
      }
    `);
    // 1*1 + 2*2 + 3*3 = 14
    assert.equal(value, 14);
    assert.equal(liveObjects, 0);
  });

  it("drops the match state cleanly on early return from an arm", async () => {
    const { value, liveObjects } = await runMain(`
      enum File { Text(string), Binary }

      fn find_text(f: File, needle: i32) -> i32 {
        match f {
          File.Text(s) => {
            if s.len() > needle {
              return s.len();
            }
            0
          }
          File.Binary => -1,
        }
      }

      fn main() -> i32 {
        find_text(File.Text("abcdefgh"), 3) * 10
          + find_text(File.Text("ab"), 3)
          + find_text(File.Binary, 3)
      }
    `);
    // 8 * 10 + 0 + -1 = 79
    assert.equal(value, 79);
    assert.equal(liveObjects, 0);
  });

  it("binds an enum-typed payload slot with a bare identifier in a nested position", async () => {
    const { value, liveObjects } = await runMain(`
      enum Inner { Val(i32), Zero }
      enum Rec { Row(Inner, string, i32), Nil }

      fn score(r: Rec) -> i32 {
        match r {
          Rec.Row(inner, tag, n) => match inner {
            Inner.Val(v) => v + tag.len() + n,
            Inner.Zero => 0,
          },
          Rec.Nil => -1,
        }
      }

      fn main() -> i32 {
        score(Rec.Row(Inner.Val(10), "abc", 5)) * 10
          + score(Rec.Row(Inner.Zero, "", 99)) * 100
          + score(Rec.Nil)
      }
    `);
    // 18 * 10 + 0 * 100 - 1 = 179
    assert.equal(value, 179);
    assert.equal(liveObjects, 0);
  });
});

describe("match: exhaustiveness", () => {
  it("still requires every enum variant", () => {
    const msgs = errorsOf(`
      enum Color { Red, Green, Blue }
      fn code(c: Color) -> i32 {
        match c {
          Color.Red => 1,
          Color.Green => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match is not exhaustive") && m.includes("'Blue'")));
  });

  it("treats an arm with literal sub-patterns as only partially covering its variant", () => {
    const msgs = errorsOf(`
      enum E { A(i32), B }
      fn f(e: E) -> i32 {
        match e {
          E.A(5) => 1,
          E.B => 2,
        }
      }
      fn main() -> i32 { f(E.B) }
    `);
    assert.ok(msgs.some((m) => m.includes("not exhaustive") && m.includes("'A'")));

    // Adding the plain variant arm makes it exhaustive.
    const fixed = check(`
      enum E { A(i32), B }
      fn f(e: E) -> i32 {
        match e {
          E.A(5) => 1,
          E.A(x) => x,
          E.B => 2,
        }
      }
      fn main() -> i32 { f(E.B) }
    `);
    assert.equal(fixed.ok, true, JSON.stringify(fixed.diagnostics));
  });

  it("fully covers a multi-payload variant only when every slot pattern covers its slot type", () => {
    const missing = errorsOf(`
      enum E { Two(i32, string), None }
      fn f(e: E) -> i32 {
        match e {
          E.Two(1, _) => 1,
          E.None => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(missing.some((m) => m.includes("not exhaustive") && m.includes("'Two'")));

    const covered = check(`
      enum E { Two(i32, string), None }
      fn f(e: E) -> i32 {
        match e {
          E.Two(_, _) => 1,
          E.None => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(covered.ok, true, JSON.stringify(covered.diagnostics));
  });

  it("accepts a variant pattern as total coverage only for single-variant enums", () => {
    const single = check(`
      enum Only { Just(i32, i32) }
      fn f(o: Only) -> i32 {
        match o {
          Only.Just(a, b) => a + b,
        }
      }
      fn main() -> i32 { f(Only.Just(2, 3)) }
    `);
    assert.equal(single.ok, true, JSON.stringify(single.diagnostics));

    const multi = errorsOf(`
      enum Inner { A(i32), B }
      enum Outer { W(Inner), Z }
      fn f(o: Outer) -> i32 {
        match o {
          Outer.W(Inner.A(n)) => n,
          Outer.Z => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(multi.some((m) => m.includes("not exhaustive") && m.includes("'W'")));
  });
});

describe("match: or-patterns", () => {
  it("tries alternatives left to right and shares one binding", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { A(i32), B(i32), C }

      fn twice(e: E) -> i32 {
        match e {
          E.A(x) | E.B(x) => x * 2,
          E.C => -1,
        }
      }

      fn main() -> i32 {
        twice(E.A(10)) * 100 + twice(E.B(7)) * 10 + twice(E.C)
      }
    `);
    // 20 * 100 + 14 * 10 - 1 = 2139
    assert.equal(value, 2139);
    assert.equal(liveObjects, 0);
  });

  it("moves the heap binding of whichever alternative matched, without leaks", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { A(string), B(string), C }

      fn pick(e: E) -> string {
        match e {
          E.A(s) | E.B(s) => s,
          E.C => "zz",
        }
      }

      fn main() -> i32 {
        let a = pick(E.A("ab"));
        let b = pick(E.B("cdef"));
        let c = pick(E.C);
        a.len() * 100 + b.len() * 10 + c.len() - 2
      }
    `);
    // 2 * 100 + 4 * 10 + 2 - 2 = 240
    assert.equal(value, 240);
    assert.equal(liveObjects, 0);
  });

  it("keeps RC balanced when one alternative binds and then a later slot fails", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { Pair(string, i32), None2 }

      fn f(e: E) -> i32 {
        match e {
          E.Pair(s, 1) | E.Pair(s, 2) => s.len() * 10,
          E.Pair(_, _) => 7,
          E.None2 => 0,
        }
      }

      fn main() -> i32 {
        f(E.Pair("abcd", 2)) * 1000 + f(E.Pair("xy", 1)) * 100
          + f(E.None2) * 10 + f(E.Pair("zz", 3))
      }
    `);
    // 40 * 1000 + 20 * 100 + 0 + 7 = 42007; the "abcd" binding bound by the
    // first alternative and abandoned there must be released before the
    // second alternative rebinds.
    assert.equal(value, 42007);
    assert.equal(liveObjects, 0);
  });

  it("accepts more than two alternatives and literal alternatives", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(n: i32) -> i32 {
        match n {
          1 | 2 | 3 => 10,
          _ => 20,
        }
      }

      fn main() -> i32 {
        f(1) * 100 + f(3) * 10 + f(9)
      }
    `);
    // 10 * 100 + 10 * 10 + 20 = 1120
    assert.equal(value, 1120);
    assert.equal(liveObjects, 0);
  });

  it("nests inside variant payloads with a shared binding and covers variants jointly", async () => {
    const { value, liveObjects } = await runMain(`
      enum Inner { P(i32), Q(i32) }
      enum Outer { W(Inner), Z }

      fn f(o: Outer) -> i32 {
        match o {
          Outer.W(Inner.P(x) | Inner.Q(x)) => x + 1,
          Outer.Z => 0,
        }
      }

      fn main() -> i32 {
        f(Outer.W(Inner.P(4))) * 10 + f(Outer.W(Inner.Q(5))) + f(Outer.Z)
      }
    `);
    // 5 * 10 + 6 + 0 = 56; the or-pattern covers both Inner variants, so the
    // match is exhaustive without a wildcard arm.
    assert.equal(value, 56);
    assert.equal(liveObjects, 0);
    const msgs = warningsOf(`
      enum Inner { P(i32), Q(i32) }
      enum Outer { W(Inner), Z }
      fn f(o: Outer) -> i32 {
        match o {
          Outer.W(Inner.P(x) | Inner.Q(x)) => x,
          Outer.W(_) => 100,
          Outer.Z => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(
      msgs.warnings.some((w) => w.includes("unreachable match arm")),
      "a wildcard arm after a total or-pattern is unreachable",
    );
  });

  it("combines ranges and alternatives over a variant slot", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { V(i32), N }

      fn f(e: E) -> i32 {
        match e {
          E.V(1..=3 | 10..=30) => 1,
          E.V(_) => 2,
          E.N => 3,
        }
      }

      fn main() -> i32 {
        f(E.V(2)) * 100 + f(E.V(15)) * 10 + f(E.V(5)) + f(E.N) - 2
      }
    `);
    // 100 + 10 + 2 + 3 - 2 = 113
    assert.equal(value, 113);
    assert.equal(liveObjects, 0);
  });

  it("satisfies bool exhaustiveness when the alternatives cover both values", () => {
    const res = check(`
      fn f(b: bool) -> i32 {
        match b {
          true | false => 1,
        }
      }
      fn main() -> i32 { f(true) }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("rejects alternatives that bind different names", () => {
    const msgs = errorsOf(`
      enum E { A(i32), B(string), C }
      fn f(e: E) -> i32 {
        match e {
          E.A(x) | E.B(y) => 1,
          E.C => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("or-pattern alternatives must bind the same names")));
    assert.ok(msgs.some((m) => m.includes("'x' is not bound by alternative 2")));
  });

  it("rejects alternatives that bind the same name with different types", () => {
    const msgs = errorsOf(`
      enum E { A(i32), B(string), C }
      fn f(e: E) -> i32 {
        match e {
          E.A(x) | E.B(x) => 1,
          E.C => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("or-pattern binds 'x' with type 'i32' in alternative 1")));
    assert.ok(msgs.some((m) => m.includes("'string' in alternative 2")));
  });

  it("rejects an alternative that binds nothing while another binds", () => {
    const msgs = errorsOf(`
      enum E { A(i32), B }
      fn f(e: E) -> i32 {
        match e {
          E.A(x) | E.B => x,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("or-pattern alternatives must bind the same names")));
  });
});

describe("match: or-patterns in loops", () => {
  // The or-pattern's matched flag is cleared at each entry; a stale flag
  // from a previous iteration skips every alternative's test and the body
  // then reads the previous iteration's bindings. Every test here walks a
  // loop whose iterations take DIFFERENT alternatives, so a stale flag or a
  // stale shared binding changes the result.
  it("rebinds from the current scrutinee each time the alternatives differ", async () => {
    const { value, liveObjects } = await runMain(`
      enum K { S(i32), P(i32, i32) }

      fn pick(s: i32) -> K {
        if s == 0 { K.S(4) } else { K.P(3, 0) }
      }

      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..2 {
          let k = pick(i);
          let mut got = 0;
          match k {
            K.S(w) | K.P(w, _) => { got = w; }
          }
          acc = acc * 10 + got;
        }
        acc
      }
    `);
    // Iteration 0 matches K.S and binds 4, iteration 1 matches K.P and binds
    // 3: 43. The stale-flag bug read 4 again (44).
    assert.equal(value, 43);
    assert.equal(liveObjects, 0);
  });

  it("reads differently-typed payload tuples through one shared binding in a loop", async () => {
    const { value, liveObjects } = await runMain(`
      enum V { A(f64, i32), B(i32, string) }

      fn main() -> i32 {
        let vs: Array[V] = [V.A(1.5, 7), V.B(9, "hi"), V.A(2.5, 11), V.B(13, "yo")];
        let mut acc = 0;
        for v in vs {
          let mut got = 0;
          match v {
            V.A(_, w) | V.B(w, _) => { got = w; }
          }
          acc = acc * 100 + got;
        }
        acc
      }
    `);
    // 7, 9, 11, 13 from differently shaped payload tuples; the string
    // payloads churn the heap across iterations (07091113 = 7091113).
    assert.equal(value, 7091113);
    assert.equal(liveObjects, 0);
  });

  it("re-enters the or-pattern from nested loops", async () => {
    const { value, liveObjects } = await runMain(`
      enum K { S(i32), P(i32, i32) }

      fn pick(s: i32) -> K {
        if s == 0 { K.S(4) } else { K.P(3, 0) }
      }

      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..2 {
          for j in 0..3 {
            let k = pick(if j == 0 { 0 } else { 1 });
            match k {
              K.S(w) | K.P(w, _) => { acc = acc * 10 + w; }
            }
          }
        }
        acc
      }
    `);
    // Each inner pass takes S then P then P: 433 per outer iteration.
    assert.equal(value, 433433);
    assert.equal(liveObjects, 0);
  });

  it("binds several names per alternative in a loop", async () => {
    const { value, liveObjects } = await runMain(`
      enum M { Two(i32, i32), Trio(i32, i32, i32) }

      fn make(i: i32) -> M {
        if i == 0 { M.Two(4, 1) } else { M.Trio(3, 0, 9) }
      }

      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..4 {
          let m = make(i % 2);
          match m {
            M.Two(a, b) | M.Trio(a, b, _) => { acc = acc * 100 + a * 10 + b; }
          }
        }
        acc
      }
    `);
    // Both names rebind per iteration: 41, 30, 41, 30 => 41304130 (the
    // stale flag read 4 again each time: 41414141).
    assert.equal(value, 41304130);
    assert.equal(liveObjects, 0);
  });

  it("keeps at-bindings current across loop iterations", async () => {
    const { value, liveObjects } = await runMain(`
      enum M { Two(i32, i32), Trio(i32, i32, i32) }

      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..2 {
          let k = if i == 0 { M.Two(4, 1) } else { M.Trio(3, 0, 9) };
          match k {
            t @ M.Two(a, _) | t @ M.Trio(a, _, _) => { acc = acc * 100 + a; }
          }
          let k2 = if i == 0 { M.Two(4, 1) } else { M.Trio(3, 0, 9) };
          match k2 {
            M.Two(a, _) | M.Trio(a, _, _) => { acc = acc * 10 + 1; }
          }
        }
        acc
      }
    `);
    // The payload binding feeds the accumulator (41 then 31), the plain
    // match appends a 1 per pass: 41031 (stale read 41041).
    assert.equal(value, 41031);
    assert.equal(liveObjects, 0);
  });

  it("re-evaluates a match-as-expression with or-alternatives each iteration", async () => {
    const { value, liveObjects } = await runMain(`
      enum K { S(i32), P(i32, i32) }

      fn pick(s: i32) -> K {
        if s == 0 { K.S(4) } else { K.P(3, 0) }
      }

      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..2 {
          let k = pick(i);
          let got = match k {
            K.S(w) | K.P(w, _) => w,
          };
          acc = acc * 10 + got;
        }
        acc
      }
    `);
    assert.equal(value, 43);
    assert.equal(liveObjects, 0);
  });
});

describe("match: guards", () => {
  it("falls through to later arms when the guard is false", async () => {
    const { value, liveObjects } = await runMain(`
      fn classify(n: i32) -> i32 {
        match n {
          x if x > 100 => 1,
          x if x > 10 => 2,
          _ => 3,
        }
      }

      fn main() -> i32 {
        classify(500) * 100 + classify(50) * 10 + classify(5)
      }
    `);
    assert.equal(value, 123);
    assert.equal(liveObjects, 0);
  });

  it("evaluates the guard against the arm's binding, heap bindings included", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { S(string), N }

      fn f(e: E) -> i32 {
        match e {
          E.S(s) if s.len() > 3 => 100,
          E.S(s) => s.len(),
          E.N => 0,
        }
      }

      fn main() -> i32 {
        f(E.S("abcdef")) * 10 + f(E.S("ab")) + f(E.N)
      }
    `);
    // 100 * 10 + 2 + 0 = 1002
    assert.equal(value, 1002);
    assert.equal(liveObjects, 0);
  });

  it("guards an or-pattern: the guard sees the shared binding", async () => {
    const { value, liveObjects } = await runMain(`
      enum E { A(i32), B(i32), C }

      fn f(e: E) -> i32 {
        match e {
          E.A(x) | E.B(x) if x > 5 => 100,
          E.A(x) | E.B(x) => x,
          E.C => 0,
        }
      }

      fn main() -> i32 {
        f(E.A(9)) * 1000 + f(E.B(2)) * 10 + f(E.C)
      }
    `);
    // 100 * 1000 + 2 * 10 + 0 = 100020
    assert.equal(value, 100020);
    assert.equal(liveObjects, 0);
  });

  it("does not count guarded arms toward exhaustiveness", () => {
    const msgs = errorsOf(`
      fn f(n: i32) -> i32 {
        match n {
          x if x > 0 => 1,
          x if x <= 0 => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match on i32 needs a catch-all arm")));
    assert.ok(msgs.some((m) => m.includes("guarded arms do not count toward exhaustiveness")));
  });

  it("keeps the missing-variant error once every variant is only guarded", () => {
    const msgs = errorsOf(`
      enum E { A, B }
      fn f(e: E) -> i32 {
        match e {
          E.A if true => 1,
          E.B if true => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match is not exhaustive")));
    assert.ok(msgs.some((m) => m.includes("guarded arms do not count toward exhaustiveness")));
  });

  it("accepts a match whose guards are backed by an unguarded catch-all", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(n: i32) -> i32 {
        match n {
          x if x > 0 => x,
          _ => 0 - n,
        }
      }

      fn main() -> i32 {
        f(7) * 10 + f(0 - 7)
      }
    `);
    assert.equal(value, 77);
    assert.equal(liveObjects, 0);
  });

  it("never reports a guarded arm unreachable and never lets a guard shadow later arms", () => {
    const res = warningsOf(`
      fn f(n: i32) -> i32 {
        match n {
          x if x > 0 => 1,
          5 => 2,
          _ => 3,
        }
      }
      fn main() -> i32 { f(5) }
    `);
    assert.equal(res.ok, true);
    assert.equal(res.warnings.length, 0, "the 5 arm stays reachable (guard may fail)");
  });

  it("rejects a guard that references an unknown name", () => {
    const msgs = errorsOf(`
      fn f(n: i32) -> i32 {
        match n {
          x if y > 0 => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("y")));
  });

  it("rejects a non-bool guard", () => {
    const msgs = errorsOf(`
      fn f(n: i32) -> i32 {
        match n {
          x if x => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match guard must be a bool expression")));
  });
});

describe("match: struct patterns", () => {
  it("matches by field names, with renamed bindings", async () => {
    const { value, liveObjects } = await runMain(`
      struct Point { x: i32, y: i32 }

      fn f(p: Point) -> i32 {
        match p {
          Point { x, y: yy } => x * 10 + yy,
        }
      }

      fn main() -> i32 {
        f(Point { x: 3, y: 7 })
      }
    `);
    assert.equal(value, 37);
    assert.equal(liveObjects, 0);
    assert.equal(
      format(`
        struct Point { x: i32, y: i32 }
        fn f(p: Point) -> i32 {
          match p {
            Point { x, y: yy } => x * 10 + yy,
          }
        }
        fn main() -> i32 { f(Point { x: 3, y: 7 }) }
      `).includes("Point { x, y: yy }"),
      true,
      "shorthand and renamed fields print",
    );
  });

  it("matches a struct nested in an enum payload with zero leaks", async () => {
    const { value, liveObjects } = await runMain(`
      struct Point { x: i32, y: i32 }
      enum Shape { Pt(Point), Other }

      fn area(s: Shape) -> i32 {
        match s {
          Shape.Pt(Point { x, y }) => x * y,
          Shape.Other => 0,
        }
      }

      fn main() -> i32 {
        area(Shape.Pt(Point { x: 4, y: 5 })) + area(Shape.Other)
      }
    `);
    assert.equal(value, 20);
    assert.equal(liveObjects, 0);
  });

  it("moves a heap struct field binding out of the match without leaks", async () => {
    const { value, liveObjects } = await runMain(`
      struct Named { name: string, score: i32 }

      fn take(n: Named) -> string {
        match n {
          Named { name, score: _ } => name,
        }
      }

      fn main() -> i32 {
        let a = take(Named { name: "alpha", score: 1 });
        let b = take(Named { name: "bet", score: 2 });
        a.len() * 10 + b.len()
      }
    `);
    // 5 * 10 + 3 = 53
    assert.equal(value, 53);
    assert.equal(liveObjects, 0);
  });

  it("treats a total struct pattern as exhaustive for a struct scrutinee", () => {
    const res = check(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x, y } => x + y,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("requires a catch-all when a field pattern is a literal", () => {
    const msgs = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x: 1, y } => y,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match on Point is not exhaustive")));

    const fixed = check(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x: 1, y } => y,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(fixed.ok, true, JSON.stringify(fixed.diagnostics));
  });

  it("rejects a struct pattern that misses a field", () => {
    const msgs = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x } => x,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("struct pattern is missing field(s) 'y'")));
  });

  it("rejects unknown and duplicate struct fields", () => {
    const unknown = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x, y, z } => x,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(unknown.some((m) => m.includes("has no field(s) 'z'")));

    const dup = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x, x } => x,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(dup.some((m) => m.includes("duplicate field 'x' in struct pattern")));
  });

  it("rejects a struct pattern against an enum scrutinee", () => {
    const msgs = errorsOf(`
      struct P { a: i32 }
      enum E { A }
      fn f(e: E) -> i32 {
        match e {
          P { a } => a,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("struct pattern 'P' requires a struct scrutinee, found 'E'")));
  });

  it("rejects a struct pattern naming a different struct", () => {
    const msgs = errorsOf(`
      struct P { a: i32 }
      struct Q { a: i32 }
      fn f(p: P) -> i32 {
        match p {
          Q { a } => a,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("pattern refers to struct 'Q' but scrutinee is 'P'")));
  });
});

describe("match: struct rest patterns", () => {
  // Position law: `..` may appear at most once, in any position (leading,
  // middle or trailing). Position carries no meaning — fields bind by name —
  // but the formatter keeps the written position so nothing is lost.

  it("matches 1 of 3 fields with a trailing rest, leaving a heap field unbound", async () => {
    const { value, liveObjects } = await runMain(`
      struct Triple { a: i32, b: string, c: i32 }

      fn f(t: Triple) -> i32 {
        match t {
          Triple { a, .. } => a,
        }
      }

      fn main() -> i32 {
        let x = f(Triple { a: 3, b: "heapy", c: 7 });
        let y = f(Triple { a: 5, b: "zz", c: 9 });
        x * 10 + y
      }
    `);
    // The 'b' field is neither bound nor checked: the scrutinee keeps owning
    // it and drops it with the match, so nothing leaks either way.
    assert.equal(value, 35);
    assert.equal(liveObjects, 0);
  });

  it("moves a heap field bound ahead of a rest without leaks", async () => {
    const { value, liveObjects } = await runMain(`
      struct Named { name: string, score: i32, tag: i32 }

      fn take(n: Named) -> i32 {
        match n {
          Named { name, .. } => name.len(),
        }
      }

      fn main() -> i32 {
        let a = take(Named { name: "alpha", score: 1, tag: 2 });
        let b = take(Named { name: "bet", score: 3, tag: 4 });
        a * 10 + b
      }
    `);
    assert.equal(value, 53);
    assert.equal(liveObjects, 0);
  });

  it("matches fields around a middle rest", async () => {
    const { value, liveObjects } = await runMain(`
      struct Triple { a: i32, b: i32, c: i32 }

      fn f(t: Triple) -> i32 {
        match t {
          Triple { a, .., c } => a * 100 + c,
        }
      }

      fn main() -> i32 {
        f(Triple { a: 3, b: 44, c: 7 })
      }
    `);
    assert.equal(value, 307);
    assert.equal(liveObjects, 0);
  });

  it("matches with a leading rest", async () => {
    const { value, liveObjects } = await runMain(`
      struct Triple { a: i32, b: i32, c: i32 }

      fn f(t: Triple) -> i32 {
        match t {
          Triple { .., c } => c,
        }
      }

      fn main() -> i32 {
        f(Triple { a: 3, b: 44, c: 9 })
      }
    `);
    assert.equal(value, 9);
    assert.equal(liveObjects, 0);
  });

  it("nests rest patterns through struct payloads and enum payloads", async () => {
    const { value, liveObjects } = await runMain(`
      struct Point { x: i32, y: i32 }
      struct Wrap { p: Point, tag: i32 }
      enum Shape { Pt(Wrap), Other }

      fn f(s: Shape) -> i32 {
        match s {
          Shape.Pt(Wrap { p: Point { x, .. }, .. }) => x,
          Shape.Other => 0,
        }
      }

      fn g(w: Wrap) -> i32 {
        match w {
          Wrap { p: Point { y, .. }, tag } => y * 10 + tag,
        }
      }

      fn main() -> i32 {
        f(Shape.Pt(Wrap { p: Point { x: 8, y: 99 }, tag: 5 })) * 1000
          + f(Shape.Other) * 100
          + g(Wrap { p: Point { x: 1, y: 4 }, tag: 2 })
      }
    `);
    // f(...) = 8, g(...) = 42 => 8000 + 0 + 42
    assert.equal(value, 8042);
    assert.equal(liveObjects, 0);
  });

  it("composes rest with or-patterns", async () => {
    const { value, liveObjects } = await runMain(`
      struct Point { x: i32, y: string }

      fn f(p: Point) -> i32 {
        match p {
          Point { x: 1, y, .. } | Point { y, x: 2, .. } => y.len(),
          _ => 0,
        }
      }

      fn main() -> i32 {
        f(Point { x: 1, y: "abcd" }) * 100
          + f(Point { x: 2, y: "vv" }) * 10
          + f(Point { x: 3, y: "zz" })
      }
    `);
    // Or-alternatives bind the same name ('y'); each carries a rest. x=1 and
    // x=2 match their alternative, x=3 falls to the catch-all.
    assert.equal(value, 420);
    assert.equal(liveObjects, 0);
  });

  it("composes rest with guards, falling through on a false guard", async () => {
    const { value, liveObjects } = await runMain(`
      struct Point { x: i32, y: string }

      fn f(p: Point) -> i32 {
        match p {
          Point { x, .. } if x > 10 => 1,
          Point { .. } => 2,
        }
      }

      fn main() -> i32 {
        f(Point { x: 20, y: "heap" }) * 10 + f(Point { x: 3, y: "k" })
      }
    `);
    // The guarded arm binds only x; a false guard falls through to the
    // total `Point { .. }` arm. The unbound 'y' strings leak nothing.
    assert.equal(value, 12);
    assert.equal(liveObjects, 0);
  });

  it("allows a rest with zero named fields and treats it as total", async () => {
    const { value, liveObjects } = await runMain(`
      struct Point { x: i32, y: string }

      fn f(p: Point) -> i32 {
        match p {
          Point { .. } => 7,
        }
      }

      fn main() -> i32 {
        f(Point { x: 1, y: "anything" })
      }
    `);
    // `Point { .. }` matches every Point and is exhaustive on its own.
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });

  it("treats a rest pattern with a covering named field as exhaustive", () => {
    const res = check(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x, .. } => x,
        }
      }
      fn main() -> i32 { 0 }
    `);
    // Unlisted fields impose no constraint, so `Point { x, .. }` covers Point.
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("keeps the catch-all requirement when a named field does not cover", () => {
    const msgs = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x: 1, .. } => x,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match on Point is not exhaustive")));
  });

  it("still checks named fields for unknown and duplicate names", () => {
    const unknown = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { z: 1, .. } => 1,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(unknown.some((m) => m.includes("has no field(s) 'z'")));

    const dup = errorsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x, x, .. } => x,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(dup.some((m) => m.includes("duplicate field 'x' in struct pattern")));
  });

  it("warns that a later arm is unreachable when an earlier rest arm covers everything", () => {
    const { warnings, errors } = warningsOf(`
      struct Point { x: i32, y: i32 }
      fn f(p: Point) -> i32 {
        match p {
          Point { x, .. } => x,
          Point { y, .. } => y,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(errors.length, 0, JSON.stringify(errors));
    assert.ok(warnings.some((m) => m.includes("unreachable match arm")));
  });

  it("rejects a second '..' in one struct pattern", () => {
    const msgs = errorsOf(`
      struct P { a: i32, b: i32, c: i32 }
      fn f(p: P) -> i32 {
        match p {
          P { a, .., b, .. } => a,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("'..' may appear at most once in a struct pattern")));
  });

  it("rejects binding a name after '..'", () => {
    const msgs = errorsOf(`
      struct P { a: i32, b: i32 }
      fn f(p: P) -> i32 {
        match p {
          P { a, .. rest } => a,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("'..' rest patterns cannot bind; write '..' alone")));
  });

  it("prints rest patterns in their written position, round-trip stable", () => {
    const src = `struct T { a: i32, b: i32, c: i32 }
fn f(t: T) -> i32 {
  match t {
    T { a, .., c } => a,
    T { .., c } => c,
    T { .. } => 0,
  }
}
fn main() -> i32 { 0 }
`;
    const once = format(src);
    // Every rest survives, in position: trailing, leading and bare.
    assert.ok(once.includes("T { a, .., c }"), once);
    assert.ok(once.includes("T { .., c }"), once);
    assert.ok(once.includes("T { .. }"), once);
    // Re-formatting the output is a fixed point.
    const twice = format(once);
    assert.equal(once, twice);
  });
});

describe("match: range patterns", () => {
  it("matches inclusive and exclusive ranges over i32", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(n: i32) -> i32 {
        match n {
          1..=5 => 1,
          6..9 => 2,
          _ => 3,
        }
      }

      fn main() -> i32 {
        f(3) * 1000 + f(5) * 100 + f(6) * 10 + f(9) + f(8) - 4 + f(0) + f(9) * 0
      }
    `);
    // f(3)=1, f(5)=1, f(6)=2, f(9)=3 (9 sits on the exclusive end), f(8)=2,
    // f(0)=3 => 1000 + 100 + 20 + 3 - 2 + 3 = 1124
    assert.equal(value, 1124);
    assert.equal(liveObjects, 0);
  });

  it("matches ranges over byte, char and i64", async () => {
    const { value } = await runMain(`
      fn g(b: byte) -> i32 {
        match b {
          0..=127 => 1,
          _ => 2,
        }
      }

      fn h(c: char) -> i32 {
        match c {
          'a'..='m' => 1,
          'x'..='z' => 2,
          _ => 3,
        }
      }

      fn k(v: i64) -> i64 {
        match v {
          -10i64..=10i64 => 1i64,
          1000i64..2000i64 => 2i64,
          _ => 3i64,
        }
      }

      fn main() -> i32 {
        g(0) * 100000 + g(127) * 10000 + g(128) * 1000
          + h('a') * 100 + h('m') * 10 + h('y')
          + k(5i64) as i32
      }
    `);
    // 100000 + 10000 + 2000 + 100 + 10 + 2 + 1 = 112113
    assert.equal(value, 112113);
  });

  it("requires a wildcard even when range arms cover contiguous spans", () => {
    const msgs = errorsOf(`
      fn f(n: i32) -> i32 {
        match n {
          0..=99 => 1,
          100..=199 => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match on i32 needs a catch-all arm")));
  });

  it("keeps a range in a variant slot from covering the variant", () => {
    const msgs = errorsOf(`
      enum E { V(i32), N }
      fn f(e: E) -> i32 {
        match e {
          E.V(0..=9) => 1,
          E.N => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("not exhaustive") && m.includes("'V'")));
  });

  it("rejects a range against a string scrutinee", () => {
    const msgs = errorsOf(`
      fn f(s: string) -> i32 {
        match s {
          'a'..='z' => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("range patterns support i32, i64, byte, u32, u64, u16, i8, i16 and char scrutinees, found 'string'")));
  });

  it("rejects a string-literal range at parse time", () => {
    const msgs = errorsOf(`
      fn f(s: string) -> i32 {
        match s {
          "a".."z" => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("range pattern endpoints must be integer or char literals")));
  });

  it("rejects float range endpoints", () => {
    const msgs = errorsOf(`
      fn f(n: i32) -> i32 {
        match n {
          1.0..=5.0 => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("range patterns do not support float endpoints")));
  });

  it("rejects mismatched range endpoint kinds and out-of-range endpoints", () => {
    const mixed = errorsOf(`
      fn f(c: char) -> i32 {
        match c {
          'a'..=5 => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(mixed.some((m) => m.includes("range endpoints must both be")));

    const outOfRange = errorsOf(`
      fn f(b: byte) -> i32 {
        match b {
          0..=300 => 1,
          _ => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(outOfRange.some((m) => m.includes("out of range for byte")));
  });
});

describe("match: float scrutinees", () => {
  it("matches float literals with NaN falling to the wildcard", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(v: f64) -> i32 {
        match v {
          1.5 => 1,
          -2.25 => 2,
          _ => 3,
        }
      }

      fn main() -> i32 {
        let nan = 0.0 / 0.0;
        f(1.5) * 1000 + f(-2.25) * 100 + f(nan) * 10 + f(0.1)
      }
    `);
    // 1 * 1000 + 2 * 100 + 3 * 10 + 3 = 1233: NaN and 0.1 match no literal
    // pattern and fall to the wildcard.
    assert.equal(value, 1233);
    assert.equal(liveObjects, 0);
  });

  it("matches f32 literals", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(v: f32) -> i32 {
        match v {
          0.5 => 1,
          _ => 2,
        }
      }

      fn main() -> i32 {
        f(0.5) * 10 + f(1.5)
      }
    `);
    assert.equal(value, 12);
    assert.equal(liveObjects, 0);
  });

  it("never satisfies exhaustiveness: float matches need a catch-all", () => {
    const msgs = errorsOf(`
      fn f(v: f64) -> i32 {
        match v {
          1.5 => 1,
          2.5 => 2,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.ok(msgs.some((m) => m.includes("match on f64 needs a catch-all arm; add '_ =>'")));

    const ok = check(`
      fn f(v: f32) -> i32 {
        match v {
          1.5 => 1,
          _ => 0,
        }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });
});

describe("match: formatter", () => {
  it("keeps the ? operator working on Result with a string payload", async () => {
    const { value, liveObjects } = await runMain(`
      fn inner(flag: bool) -> Result[i32, string] {
        if flag {
          Ok(21)
        } else {
          Err("bad input")
        }
      }

      fn outer(flag: bool) -> Result[i32, string] {
        let v = inner(flag)?;
        Ok(v * 2)
      }

      fn describe(r: Result[i32, string]) -> i32 {
        match r {
          Ok(n) => n,
          Err(msg) => msg.len(),
        }
      }

      fn main() -> i32 {
        describe(outer(true)) * 100 + describe(outer(false))
      }
    `);
    // 42 * 100 + 9 = 4209
    assert.equal(value, 4209);
    assert.equal(liveObjects, 0);
  });

  it("matches Option payloads from upgrade() with zero leaks", async () => {
    const { value, liveObjects } = await runMain(`
      struct Node { val: i32 }

      fn upgrade_val(w: Weak[Node]) -> i32 {
        match w.upgrade() {
          Some(n) => n.val,
          None => -1,
        }
      }

      fn main() -> i32 {
        let mut n = Node { val: 42 };
        let w = Weak.new(n);
        let alive = upgrade_val(w);
        n = Node { val: 99 };
        let dead = upgrade_val(w);
        alive * 100 + (dead + 2)
      }
    `);
    // alive = 42, dead = -1 => 42 * 100 + (-1 + 2) = 4201
    assert.equal(value, 4201);
    assert.equal(liveObjects, 0);
  });

  it("matches the Option returned by Map.get", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set( "k", 7);
        let hit = match m.get( "k") {
          Some(v) => v,
          None => 0,
        };
        let miss = match m.get( "nope") {
          Some(v) => v,
          None => 30,
        };
        hit * 10 + miss
      }
    `);
    assert.equal(value, 100);
    assert.equal(liveObjects, 0);
  });
});

describe("match: formatter", () => {
  it("prints multi-payload and nested patterns and round-trips with comments", () => {
    const src = `// leading comment
enum Inner { A(i32), B }
enum Outer { W(Inner), Z }
enum Two { Pair(i32, i32), One(i32), Nil }

fn pick(o: Outer) -> i32 {
  match o {
    // nested arm
    Outer.W(Inner.A(n)) => n, // trailing
    Outer.W(_) => 100,
    Outer.Z => 200,
  }
}

fn sum(t: Two) -> i32 {
  match t {
    Two.Pair(a, b) => a + b,
    /* block in arm */ Two.One(x) => x,
    Two.Nil => 0,
  }
}

fn main() -> i32 {
  sum(Two.Pair(1, 2)) + pick(Outer.W(Inner.A(9)))
}
`;
    const once = format(src);
    const twice = format(once);
    assert.equal(twice, once, "format must be idempotent");
    assert.ok(once.includes("Two.Pair(a, b)"), "multi-payload pattern must print");
    assert.ok(once.includes("Outer.W(Inner.A(n))"), "nested pattern must print");
    for (const comment of ["// leading comment", "// nested arm", "// trailing", "/* block in arm */"]) {
      assert.ok(once.includes(comment), `comment must survive: ${comment}`);
    }
    const reparsed = check(once);
    assert.equal(reparsed.ok, true, JSON.stringify(reparsed.diagnostics));
  });

  it("leaves source untouched when an arm comment cannot be placed", () => {
    const src = `enum E { A }
fn f(e: E) -> i32 {
  match e {
    E.A => /* odd */ 1,
  }
}
fn main() -> i32 { 0 }
`;
    const out = format(src);
    assert.equal(out, src, "unplaceable comment must return the source untouched");
  });

  it("prints or-patterns, guards, struct and range patterns and round-trips", () => {
    const src = `struct Point { x: i32, y: i32 }
enum E { A(i32), B(i32), C }

fn f(e: E, p: Point) -> i32 {
  match e {
    // or with shared binding
    E.A(x) | E.B(x) if x > 10 => x, // trailing
    E.A(x) | E.B(x) => x - 1,
    E.C => 0,
  }
}

fn g(n: i32, c: char, p: Point) -> i32 {
  match n {
    1..=5 => 1,
    6..9 => 2,
    _ => match c {
      'a'..='m' => 3,
      _ => match p {
        Point { x, y: yy } => x + yy,
      },
    },
  }
}

fn main() -> i32 {
  f(E.B(20), Point { x: 1, y: 2 }) + g(3, 'q', Point { x: 4, y: 5 })
}
`;
    const once = format(src);
    const twice = format(once);
    assert.equal(twice, once, "format must be idempotent");
    assert.ok(once.includes("E.A(x) | E.B(x) if x > 10 => x"), "or-pattern with guard must print");
    assert.ok(once.includes("1..=5"), "inclusive range must print");
    assert.ok(once.includes("6..9"), "exclusive range must print");
    assert.ok(once.includes("'a'..='m'"), "char range must print");
    assert.ok(once.includes("Point { x, y: yy }"), "struct pattern must print");
    assert.ok(once.includes("// or with shared binding"), "comment must survive");
    const reparsed = check(once);
    assert.equal(reparsed.ok, true, JSON.stringify(reparsed.diagnostics));
  });
});

// Pattern diagnostics must all be reachable and pinned by exact messages.
describe("match: pattern diagnostic messages are pinned", () => {
  /** Assert the program reports `message` exactly. */
  function expectPatternError(source: string, message: string): void {
    const result = check(source);
    assert.ok(
      result.diagnostics.some((d) => d.message === message),
      `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
  }

  it("a payload variant without a binding is rejected with the fix", () => {
    expectPatternError(
      "enum E { Has(i32), U } fn main() { match E.Has(1) { Has => (), _ => () } }",
      "variant 'E.Has' has a payload; use 'Has(binding)'",
    );
  });

  it("a struct pattern names the struct it requires", () => {
    expectPatternError(
      "struct S { x: i32 } fn main() { match 5 { S { x } => (), _ => () } }",
      "struct pattern 'S' requires a struct scrutinee, found 'i32'",
    );
    expectPatternError(
      "struct P { x: i32 } struct Q { y: i32 } fn main() { let q = Q { y: 1 }; match q { P { x } => (), _ => () } }",
      "pattern refers to struct 'P' but scrutinee is 'Q'",
    );
    expectPatternError(
      "struct P { x: i32 } fn main() { let p = P { x: 1 }; match p { Missing { x } => (), _ => () } }",
      "unknown struct 'Missing'",
    );
  });

  it("struct pattern fields must exist, be distinct, and be exhaustive", () => {
    expectPatternError(
      "struct P { x: i32 } fn main() { let p = P { x: 1 }; match p { P { z } => (), _ => () } }",
      "struct 'P' has no field(s) 'z'",
    );
    expectPatternError(
      "struct P { x: i32 } fn main() { let p = P { x: 1 }; match p { P { x, x } => (), _ => () } }",
      "duplicate field 'x' in struct pattern 'P'",
    );
    expectPatternError(
      "struct P { x: i32, y: i32 } fn main() { let p = P { x: 1, y: 2 }; match p { P { x } => (), _ => () } }",
      "struct pattern is missing field(s) 'y' of 'P' (list every field, or absorb the rest with '..')",
    );
  });

  it("guards and scrutinees are type-checked", () => {
    expectPatternError(
      "fn main() { match 1 { 1 if 5 => (), _ => () } }",
      "match guard must be a bool expression, found 'i32'",
    );
    // Array[T] joined the matchable scrutinees with the slice patterns; the
    // refusal's negative names a type that stayed out, Bytes.
    expectPatternError(
      "fn main() { match Bytes.new() { _ => () } }",
      "match scrutinee must be an enum, a struct or a matchable primitive type, found 'Bytes'",
    );
    expectPatternError(
      "fn main() { match Weak.new(Array.new[i32]()) { _ => () } }",
      "match scrutinee must be an enum, a struct or a matchable primitive type, found 'Weak[Array[i32]]'",
    );
  });

  it("literal and range patterns check their scrutinee types", () => {
    expectPatternError(
      "fn main() { match 5 { 1.0 => (), _ => () } }",
      "float literal pattern requires a float scrutinee, found 'i32'",
    );
    expectPatternError(
      "fn main() { match 5 { 'a' => (), _ => () } }",
      "char literal pattern requires a char scrutinee, found 'i32'",
    );
    expectPatternError(
      "fn main() { match 1.0f32 { 1.0f64 => (), _ => () } }",
      "float literal 1.0f64 has suffix 'f64' but the scrutinee is 'f32'",
    );
  });

  it("range patterns name what is wrong with their endpoints", () => {
    expectPatternError(
      "fn main() { match 'a' { 1..3 => (), _ => () } }",
      "a range over char requires char literal endpoints",
    );
    expectPatternError(
      "fn main() { match 'a' { 'a'..1 => (), _ => () } }",
      "range endpoints must both be char literals",
    );
    expectPatternError(
      "fn main() { match 5 { 'a'..'z' => (), _ => () } }",
      "a range over i32 requires integer literal endpoints",
    );
    expectPatternError(
      "fn main() { match 5 { 1.0..2.0 => (), _ => () } }",
      "range patterns do not support float endpoints; floats are matched with literal patterns",
    );
  });

  it("variant patterns name their enum and payload shape", () => {
    expectPatternError(
      "enum E1 { A } enum E2 { B } fn main() { match E1.A { E2.B => (), _ => () } }",
      "pattern refers to enum 'E2' but scrutinee is 'E1'",
    );
    expectPatternError(
      "enum E { A } fn main() { match E.A { E.B => (), _ => () } }",
      "enum 'E' has no variant 'B'",
    );
    expectPatternError(
      "enum E { A } fn main() { match E.A { A(x) => (), _ => () } }",
      "variant 'E.A' has no payload",
    );
    expectPatternError(
      "enum E { Has(i32) } fn main() { match E.Has(1) { E.Has => (), _ => () } }",
      "variant 'E.Has' expects 1 pattern(s), found 0",
    );
  });
});

// Deep arm chains: the arm chain lowers bottom-up with one flag per arm, so
// compile time, RC verification, and emission stay linear in the arm count
// (the previous recursive build overflowed the compiler stack around
// 1000-2000 arms and doubled a guarded arm's remaining tail per consumer).
describe("match: deep arm chains", () => {
  function literalArms(n: number, body: (k: number) => string): string {
    let arms = "";
    for (let k = 0; k < n; k++) arms += `    ${k} => ${body(k)},\n`;
    return arms;
  }

  it("matches a 2000-arm literal match on a loop-computed scrutinee", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut n = 0;
        for i in 0..3 {
          n = i;
        }
        match n {
${literalArms(2000, (k) => `${k}`)}
          _ => -1,
        }
      }
    `);
    assert.equal(value, 2);
    assert.equal(liveObjects, 0);
  });

  it("matches a 5000-arm literal match (comfortably past the old crash threshold)", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut n = 0;
        for i in 0..3 {
          n = i;
        }
        match n {
${literalArms(5000, (k) => `${k} * 2`)}
          _ => -1,
        }
      }
    `);
    assert.equal(value, 4);
    assert.equal(liveObjects, 0);
  });

  it("matches a 1500-arm match", async () => {
    const { value, liveObjects } = await runMain(`
      fn f(n: i32) -> i32 {
        match n {
${literalArms(1500, (k) => `${k} + 7`)}
          _ => -1,
        }
      }
      fn main() -> i32 {
        f(0) + f(749) + f(1499) + f(2000)
      }
    `);
    assert.equal(value, 7 + 756 + 1506 - 1);
    assert.equal(liveObjects, 0);
  });

  it("matches a 1200-arm chain with mixed guards, including guard fallthrough", async () => {
    let arms = "";
    for (let k = 0; k < 1200; k++) {
      if (k === 300) {
        // The only arm whose literal matches n == 300 carries a guard that is
        // false there, forcing a long fallthrough.
        arms += `    300 if n != 300 => -7,\n`;
      } else if (k % 10 === 0) {
        arms += `    ${k} if n == ${k} => ${k} + 50000,\n`;
      } else {
        arms += `    ${k} => ${k},\n`;
      }
    }
    const { value, liveObjects } = await runMain(`
      fn f(n: i32) -> i32 {
        match n {
${arms}
          _ => -1,
        }
      }
      fn main() -> i32 {
        f(500) + f(501) * 10 + f(300) * 100
      }
    `);
    // f(500): guarded arm with a true guard. f(501): the guard rejects and
    // the next literal arm matches. f(300): the only literal that matches
    // carries a false guard, so the chain falls through ~900 further arms to
    // the wildcard.
    assert.equal(value, 50500 + 5010 - 100);
    assert.equal(liveObjects, 0);
  });

  it("matches a 600-variant enum with payload binds in every arm", async () => {
    let types = "enum Big {\n";
    for (let k = 0; k < 600; k++) types += `  K${k}(i32),\n`;
    types += "}\n";
    let arms = "";
    for (let k = 0; k < 600; k++) arms += `    Big.K${k}(x) => x + ${k},\n`;
    const { value, liveObjects } = await runMain(`
      ${types}
      fn g(e: Big) -> i32 {
        match e {
${arms}
        }
      }
      fn main() -> i32 {
        g(Big.K0(1)) + g(Big.K599(2)) + g(Big.K250(3))
      }
    `);
    assert.equal(value, 1 + 601 + 253);
    assert.equal(liveObjects, 0);
  });

  it("keeps RC balanced when a deep match runs under loop repetition", async () => {
    let types = "enum Big {\n";
    for (let k = 0; k < 600; k++) types += `  K${k}(i32),\n`;
    types += "}\n";
    let arms = "";
    for (let k = 0; k < 600; k++) arms += `    Big.K${k}(x) => x + ${k},\n`;
    const { value, liveObjects } = await runMain(`
      ${types}
      fn g(e: Big) -> i32 {
        match e {
${arms}
        }
      }
      fn main() -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < 300 {
          total += g(Big.K0(i));
          total += g(Big.K299(i));
          total += g(Big.K599(i));
          i += 1;
        }
        return total;
      }
    `);
    // Per iteration: (i + 0) + (i + 299) + (i + 599) = 3i + 898.
    assert.equal(value, 3 * ((299 * 300) / 2) + 898 * 300);
    assert.equal(liveObjects, 0);
  });

  it("scopes each arm's pattern bindings to its own arm (outer shadowing wins later)", async () => {
    // The wildcard arm's `x` is the outer `let x = 5`, not arm 1's binding:
    // an earlier arm's pattern binding must not leak into later arms.
    const { value, liveObjects } = await runMain(`
      fn f(n: i32) -> i32 {
        let x = 5;
        match n {
          1 => 100,
          x if x > 2 => x,
          _ => x,
        }
      }
      fn main() -> i32 {
        f(0) * 10 + f(9)
      }
    `);
    assert.equal(value, 59);
    assert.equal(liveObjects, 0);
  });
});

describe("match: statement match with diverging arms in a non-i32 fn", () => {
  // A match in statement position whose arm blocks end in `return` has no
  // tail expression, so lowering writes a zero into the match's destination
  // carrier to keep it initialized. That zero must carry the destination's
  // own wasm type: an i32 zero stored into an i64/f32/f64 local fails
  // engine-side validation even though the store is statically dead.
  it("runs a statement match with early returns in an i64 fn", async () => {
    const { value, liveObjects } = await runMain(`
      fn pick(n: i64) -> i64 {
        match n {
          0 => { return 5; },
          _ => { return 6; }
        }
      }
      fn main() -> i64 { return pick(0) + pick(3) * 10; }
    `);
    // pick(0) + pick(3) * 10 = 5 + 60 = 65
    assert.equal(value, 65n);
    assert.equal(liveObjects, 0);
  });

  it("runs a statement match trailing the fn body with a later unreachable return", async () => {
    const { value, liveObjects } = await runMain(`
      fn pick(n: i64) -> i64 {
        match n {
          0 => { return 5; },
          _ => { return 6; }
        }
        return 0;
      }
      fn main() -> i64 { return pick(0) + pick(3) * 10; }
    `);
    assert.equal(value, 65n);
    assert.equal(liveObjects, 0);
  });

  it("runs a statement match with early returns in an f64 fn", async () => {
    const { value, liveObjects } = await runMain(`
      fn pick(n: f64) -> f64 {
        match n {
          0.0 => { return 2.5; },
          _ => { return 4.5; }
        }
      }
      fn main() -> i32 {
        let r = pick(9.0) + pick(0.0) * 10.0;
        return r as i32;
      }
    `);
    // 4.5 + 2.5 * 10 = 29
    assert.equal(value, 29);
    assert.equal(liveObjects, 0);
  });

  it("runs a statement match with early returns in an f32 fn", async () => {
    const { value, liveObjects } = await runMain(`
      fn pick(n: f32) -> f32 {
        match n {
          1.0f32 => { return 3.5f32; },
          _ => { return 7.5f32; }
        }
      }
      fn main() -> i32 {
        let r = pick(2.0f32) + pick(1.0f32) * 10.0f32;
        return r as i32;
      }
    `);
    // 7.5 + 3.5 * 10 = 42
    assert.equal(value, 42);
    assert.equal(liveObjects, 0);
  });

  it("returns early from enum-payload arms of an i64 fn", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i64), None }

      fn unwrap(o: Opt) -> i64 {
        match o {
          Opt.Some(v) => { return v; },
          Opt.None => { return -1; }
        }
      }

      fn main() -> i64 { return unwrap(Opt.Some(41)) + 1; }
    `);
    assert.equal(value, 42n);
    assert.equal(liveObjects, 0);
  });

  it("falls a guarded i64 arm through to the next arm", async () => {
    const { value, liveObjects } = await runMain(`
      enum Opt { Some(i64), None }

      fn unwrap(o: Opt) -> i64 {
        match o {
          Opt.Some(v) if v > 100 => { return v - 1; },
          Opt.Some(v) => { return v; },
          Opt.None => { return -1; }
        }
      }

      fn main() -> i64 {
        return unwrap(Opt.Some(200)) * 100 + unwrap(Opt.Some(7)) + unwrap(Opt.None) + 10000;
      }
    `);
    // 199 * 100 + 7 + (-1) + 10000 = 29906
    assert.equal(value, 29906n);
    assert.equal(liveObjects, 0);
  });
});

describe("match: joint exhaustiveness over the pattern matrix", () => {
  // Nested constructor patterns cover a variant jointly: two arms of
  // `Outer.W` with complementary `Inner` payloads cover W's payload column
  // exactly like `Outer.W(_)` would, and struct patterns cover their field
  // columns jointly too. The single-arm form reported these as missing
  // variants; the joint form proves the coverage. Everything that may fall
  // through — guards, ranges, float literals — still counts for nothing.

  it("accepts complementary nested variants as exhaustive, running each arm", async () => {
    const source = `
      enum Inner { A, B }
      enum Outer { W(Inner), Z }
      fn pick(o: Outer) -> i32 {
        match o {
          Outer.W(Inner.A) => 10,
          Outer.W(Inner.B) => 20,
          Outer.Z => 30,
        }
      }
      fn main() -> i32 {
        pick(Outer.W(Inner.A)) + pick(Outer.W(Inner.B)) + pick(Outer.Z)
      }
    `;
    const { value } = await runMain(source);
    assert.equal(value, 60);
  });

  it("accepts an or-pattern whose alternatives jointly cover a payload column", async () => {
    const source = `
      enum Inner { A, B }
      enum Outer { W(Inner), Z }
      fn main() -> i32 {
        let o = Outer.W(Inner.B);
        match o {
          Outer.W(Inner.A) | Outer.W(Inner.B) => 1,
          Outer.Z => 2,
        }
      }
    `;
    const { value } = await runMain(source);
    assert.equal(value, 1);
  });

  it("accepts jointly covered struct field columns", async () => {
    const source = `
      enum Inner { A, B }
      struct S { e: Inner, n: i32 }
      fn main() -> i32 {
        let s = S { e: Inner.B, n: 5 };
        match s {
          S { e: Inner.A, .. } => 1,
          S { e: Inner.B, .. } => s.n,
        }
      }
    `;
    const { value } = await runMain(source);
    assert.equal(value, 5);
  });

  it("still reports the missing variant when a payload arm is absent", () => {
    const result = check(`
      enum Inner { A, B }
      enum Outer { W(Inner), Z }
      fn main() -> i32 {
        let o = Outer.W(Inner.A);
        match o {
          Outer.W(Inner.A) => 1,
          Outer.Z => 3,
        }
      }
    `);
    const hit = result.diagnostics.find((d) => d.message.includes("match is not exhaustive"));
    assert.ok(hit !== undefined, "a jointly uncovered variant must still be reported");
    assert.match(hit.message, /missing variant\(s\) 'W'/);
  });

  it("guards still contribute nothing, with the dedicated wording", () => {
    const result = check(`
      enum Inner { A, B, C }
      enum Outer { W(Inner), Z }
      fn eq(a: Inner, b: Inner) -> bool {
        match a { Inner.A => match b { Inner.A => true, _ => false }, _ => false }
      }
      fn main() -> i32 {
        let o = Outer.W(Inner.A);
        match o {
          Outer.W(Inner.A) => 1,
          Outer.W(x) if eq(x, Inner.B) => 2,
          Outer.Z => 3,
        }
      }
    `);
    const hit = result.diagnostics.find((d) => d.message.includes("match is not exhaustive"));
    assert.ok(hit !== undefined, "a guard cannot complete the coverage");
    assert.match(hit.message, /guarded arms do not count toward exhaustiveness/);
  });

  // The joint check must never accept a set of arms whose columns are each
  // jointly covered while no single value is: the per-column shortcut used
  // to read the two bool columns independently and accept the pair below,
  // though `P { a: true, b: true }` matches neither arm. The matrix form
  // specializes per constructor WITH the rest of each row, so the columns
  // stay correlated, and the refusal names the uncovered shape.
  it("refuses the struct bool pair whose columns are jointly covered but no value is", () => {
    const result = check(`
      struct P { a: bool, b: bool }
      fn main() -> i32 {
        let p = P { a: true, b: false };
        match p {
          P { a: true, b: false } => 1,
          P { a: false, b: true } => 2,
        }
      }
    `);
    assert.equal(result.ok, false, JSON.stringify(result.diagnostics));
    const hit = result.diagnostics.find((d) => d.message.includes("not exhaustive"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(hit.code, "E0215");
    assert.match(hit.message, /match on P is not exhaustive/);
    assert.match(hit.message, /no arm covers P \{ a: true, b: true \}/);
  });

  it("refuses an int-literal struct column pair, neither arm total", () => {
    const result = check(`
      struct S { n: i32, f: bool }
      fn main() -> i32 {
        let s = S { n: 1, f: true };
        match s {
          S { n: 1, f: true } => 1,
          S { n: 2, f: false } => 2,
        }
      }
    `);
    assert.equal(result.ok, false, JSON.stringify(result.diagnostics));
    const hit = result.diagnostics.find((d) => d.message.includes("not exhaustive"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    // The uncovered vector rides an open (i32) column, so the witness is
    // dropped and the message keeps its standard shape — an int column has
    // no enumerable constructors to name a value with.
    assert.match(hit.message, /match on S is not exhaustive; add a total struct pattern/);
  });

  it("refuses a struct bool pair inside an enum payload, missing the variant", () => {
    const result = check(`
      struct P { a: bool, b: bool }
      enum Outer { W(P), Z }
      fn main() -> i32 {
        let o = Outer.Z;
        match o {
          Outer.W(P { a: true, b: false }) => 1,
          Outer.W(P { a: false, b: true }) => 2,
          Outer.Z => 3,
        }
      }
    `);
    assert.equal(result.ok, false, JSON.stringify(result.diagnostics));
    const hit = result.diagnostics.find((d) => d.message.includes("match is not exhaustive"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.match(hit.message, /missing variant\(s\) 'W'/);
  });

  it("refuses a multi-payload variant whose payload columns are jointly covered", () => {
    const result = check(`
      enum E { W(bool, bool), Z }
      fn main() -> i32 {
        let e = E.Z;
        match e {
          E.W(true, false) => 1,
          E.W(false, true) => 2,
          E.Z => 3,
        }
      }
    `);
    assert.equal(result.ok, false, JSON.stringify(result.diagnostics));
    const hit = result.diagnostics.find((d) => d.message.includes("match is not exhaustive"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.match(hit.message, /missing variant\(s\) 'W'/);
  });

  // The sound side of the same law: the matrix form keeps every match the
  // per-column form PROVED — a total arm anywhere, and rows whose columns
  // are covered by one and the same arm.
  it("keeps the per-column-consistent bool rows exhaustive, running each arm", async () => {
    const source = `
      struct P { a: bool, b: bool }
      fn pick(p: P) -> i32 {
        match p {
          P { a: true, b: _ } => 10,
          P { a: false, b: _ } => 20,
        }
      }
      fn main() -> i32 { pick(P { a: true, b: false }) + pick(P { a: false, b: true }) }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 30);
    assert.equal(liveObjects, 0);
  });

  it("keeps a literal beside a total row exhaustive over a struct", async () => {
    const source = `
      struct Q { n: i32, m: i32 }
      fn pick(q: Q) -> i32 {
        match q {
          Q { n: 1, m: _ } => q.n,
          Q { n: _, m: _ } => q.m,
        }
      }
      fn main() -> i32 { pick(Q { n: 3, m: 4 }) }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 4);
    assert.equal(liveObjects, 0);
  });

  it("keeps a total or-alternative inside a struct field exhaustive", async () => {
    const source = `
      struct P { a: bool, b: bool }
      fn pick(p: P) -> i32 {
        match p {
          P { a: true | false, b: false } => 1,
          P { a: _, b: _ } => 2,
        }
      }
      fn main() -> i32 { pick(P { a: false, b: true }) }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 2);
    assert.equal(liveObjects, 0);
  });

  it("keeps the struct bool pair's sound twin exhaustive, running each arm", async () => {
    const source = `
      struct P { a: bool, b: bool }
      fn pick(p: P) -> i32 {
        match p {
          P { a: true, b: false } => 1,
          P { a: false, b: true } => 2,
          P { a: true, b: true } => 3,
          P { a: false, b: false } => 4,
        }
      }
      fn main() -> i32 {
        pick(P { a: true, b: true }) + pick(P { a: false, b: false })
      }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });
});

describe("match: duplicate binding names inside one pattern", () => {
  // A name bound twice in one pattern is accepted: each slot binds, the
  // arm's scope sees the LAST slot's binding (the later declaration of the
  // same name wins), and the earlier slot's value releases through the
  // ordinary match-local walk — the heap churn stays leak-free.
  it("the later slot's binding wins on a scalar payload", async () => {
    const source = `
      enum E { P(i32, i32) }
      fn pick(e: E) -> i32 {
        match e { E.P(a, a) => a }
      }
      fn main() -> i32 {
        return pick(E.P(1, 2)) * 10 + pick(E.P(2, 1));
      }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 21);
    assert.equal(liveObjects, 0);
  });

  it("a heap payload bound twice stays leak-free and answers the later slot", async () => {
    const source = `
      enum E { P(string, string) }
      fn pick(e: E) -> i32 {
        match e { E.P(s, s) => s.len() }
      }
      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..100 {
          let e = E.P("xx", "yyy");
          acc += pick(e);
        }
        return acc;
      }
    `;
    const { value, liveObjects } = await runMain(source);
    assert.equal(value, 300);
    assert.equal(liveObjects, 0);
  });
});

describe("match: guards on a literal scrutinee (the fold decline)", () => {
  it("a false guard on a matching literal falls through to the next arm", async () => {
    const source = `
      fn pick(gate: bool) -> i32 {
        return match 0 {
          0 if gate => 100,
          0 => 150,
          _ => 200,
        };
      }
      fn pickWild(gate: bool) -> i32 {
        return match 0 {
          _ if gate => 300,
          _ => 400,
        };
      }
      fn main() -> i32 {
        let t = 1 > 0;
        return pick(!t) + pick(t) * 10 + pickWild(!t) * 100 + pickWild(t) * 1000;
      }
    `;
    const { value, liveObjects } = await runMain(source);
    // 150 + 1000 + 40000 + 300000 = 341150.
    assert.equal(value, 341150);
    assert.equal(liveObjects, 0);
  });
});
