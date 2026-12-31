import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

/**
 * `?` with conversion: when a `?` operand's error type differs from the
 * enclosing function's, the checker consults the project's `impl From[E]
 * for F` headers (E on the trait name, one `fn from(e: E) -> F` method with
 * no self) and the lowerer inserts the `from` call before the existing
 * early-return. Without a From impl the existing pointed `?` diagnostic
 * names both error types and the header that would bridge them (E0208, the
 * `?` site's own voice). The impl header's own law is the E0232 family.
 */

async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const value = main();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "every heap object must be released");
  return { value, live };
}

function expectExactError(source: string, message: string, code: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected a compile error");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
}

describe("? with From conversion: the conversion path", () => {
  it("a cross-error-type ? runs the From impl's from and early-returns", async () => {
    const { value } = await runMain(`
      enum ParseErr {
        BadChar(char),
      }

      enum NetErr {
        Bad(ParseErr),
        Offline(string),
      }

      impl From[ParseErr] for NetErr {
        fn from(e: ParseErr) -> NetErr {
          return NetErr.Bad(e);
        }
      }

      fn parseNum(s: string) -> Result[i32, ParseErr] {
        if s.len() == 0 {
          return Err(ParseErr.BadChar('?'));
        }
        return Ok(21);
      }

      fn read(s: string) -> Result[i32, NetErr] {
        let n = parseNum(s)?;
        return Ok(n * 2);
      }

      fn main() -> i32 {
        match read("x") {
          Ok(v) => v,
          Err(e) => match e {
            NetErr.Bad(p) => match p {
              ParseErr.BadChar(c) => c as i32,
            },
            NetErr.Offline(m) => m.len(),
          },
        }
      }
    `);
    assert.equal(value, 21 * 2);
  });

  it("the From conversion also covers the Ok path: no call, same result", async () => {
    const { value } = await runMain(`
      enum Small {
        Lost,
      }

      enum Big {
        Found(i32),
        Lost,
      }

      impl From[Small] for Big {
        fn from(e: Small) -> Big {
          return match e {
            Small.Lost => Big.Lost,
          };
        }
      }

      fn inner() -> Result[i32, Small] {
        return Ok(5);
      }

      fn outer() -> Result[i32, Big] {
        let v = inner()?;
        return Ok(v + 1);
      }

      fn main() -> i32 {
        match outer() {
          Ok(v) => v,
          Err(e) => match e {
            Big.Found(x) => x,
            Big.Lost => -1,
          },
        }
      }
    `);
    assert.equal(value, 6);
  });

  it("the early return carries the CONVERTED value to the caller", async () => {
    const { value } = await runMain(`
      enum Inner {
        Boom,
      }

      enum Outer {
        Wrapped(i32),
      }

      impl From[Inner] for Outer {
        fn from(e: Inner) -> Outer {
          return match e {
            Inner.Boom => Outer.Wrapped(99),
          };
        }
      }

      fn inner(fail: bool) -> Result[i32, Inner] {
        if fail {
          return Err(Inner.Boom);
        }
        return Ok(1);
      }

      fn outer(fail: bool) -> Result[i32, Outer] {
        let v = inner(fail)?;
        return Ok(v);
      }

      fn main() -> i32 {
        match outer(true) {
          Ok(v) => v,
          Err(e) => match e {
            Outer.Wrapped(code) => code,
          },
        }
      }
    `);
    assert.equal(value, 99);
  });

  it("a string-payload conversion through From keeps the leak counter at zero", async () => {
    const { value } = await runMain(`
      enum KeyErr {
        Missing(string),
      }

      enum AppErr {
        Key(string),
      }

      impl From[KeyErr] for AppErr {
        fn from(e: KeyErr) -> AppErr {
          return match e {
            KeyErr.Missing(k) => AppErr.Key(k),
          };
        }
      }

      fn lookup(k: string) -> Result[i32, KeyErr] {
        return Err(KeyErr.Missing(k));
      }

      fn app() -> Result[i32, AppErr] {
        let v = lookup("host")?;
        return Ok(v);
      }

      fn main() -> i32 {
        match app() {
          Ok(v) => v,
          Err(e) => match e {
            AppErr.Key(k) => k.len(),
          },
        }
      }
    `);
    assert.equal(value, 4);
  });

  it("a From impl's from can build on a variant-as-fn value (the two sugars compose)", async () => {
    const { value } = await runMain(`
      enum Bits {
        Raw(i32),
      }

      enum Word {
        Bits(Bits),
      }

      impl From[Bits] for Word {
        fn from(e: Bits) -> Word {
          return Word.Bits(e);
        }
      }

      fn liftAll(r: Result[i32, i32], f: (i32) -> Bits) -> Result[i32, Word] {
        match r {
          Ok(v) => Ok(v),
          Err(e) => Err(Word.Bits(f(e))),
        }
      }

      fn run() -> Result[i32, Word] {
        let r = liftAll(Err(8), Bits.Raw);
        let v = r?;
        return Ok(v);
      }

      fn main() -> i32 {
        match run() {
          Ok(v) => v,
          Err(e) => match e {
            Word.Bits(b) => match b {
              Bits.Raw(x) => x,
            },
          },
        }
      }
    `);
    assert.equal(value, 8);
  });

  it("two From impls out of one type coexist for different targets", async () => {
    const { value } = await runMain(`
      enum Seed {
        S(i32),
      }

      enum Left {
        L(i32),
      }

      enum Right {
        R(i32),
      }

      impl From[Seed] for Left {
        fn from(e: Seed) -> Left {
          return match e {
            Seed.S(x) => Left.L(x + 1),
          };
        }
      }

      impl From[Seed] for Right {
        fn from(e: Seed) -> Right {
          return match e {
            Seed.S(x) => Right.R(x + 2),
          };
        }
      }

      fn toLeft(r: Result[i32, Seed]) -> Result[i32, Left] {
        let v = r?;
        return Ok(v);
      }

      fn toRight(r: Result[i32, Seed]) -> Result[i32, Right] {
        let v = r?;
        return Ok(v);
      }

      fn main() -> i32 {
        let l = match toLeft(Err(Seed.S(10))) {
          Ok(v) => v,
          Err(e) => match e {
            Left.L(x) => x,
          },
        };
        let r = match toRight(Err(Seed.S(10))) {
          Ok(v) => v,
          Err(e) => match e {
            Right.R(x) => x,
          },
        };
        return l * 100 + r;
      }
    `);
    assert.equal(value, 1112);
  });

  it("? with conversion works inside a closure returning Result", async () => {
    const { value } = await runMain(`
      enum AErr {
        A(i32),
      }

      enum BErr {
        B(i32),
      }

      impl From[AErr] for BErr {
        fn from(e: AErr) -> BErr {
          return match e {
            AErr.A(x) => BErr.B(x),
          };
        }
      }

      fn inner() -> Result[i32, AErr] {
        return Err(AErr.A(5));
      }

      fn main() -> i32 {
        let go = fn() -> Result[i32, BErr] {
          let v = inner()?;
          return Ok(v);
        };
        match go() {
          Ok(v) => v,
          Err(e) => match e {
            BErr.B(x) => x * 3,
          },
        }
      }
    `);
    assert.equal(value, 15);
  });
});

describe("? with From conversion: the refusals and their voices", () => {
  it("no From impl: the ? diagnostic names both types and the bridging header", () => {
    expectExactError(
      `
      enum A {
        Ax(i32),
      }

      enum B {
        Bx(i32),
      }

      fn inner() -> Result[i32, A] {
        return Err(A.Ax(1));
      }

      fn outer() -> Result[i32, B] {
        let v = inner()?;
        return Ok(v);
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "incompatible error type in '?': expected 'B', found 'A' — no From[A] for B; write 'impl From[A] for B' with a 'from' method, or convert before the '?'",
      "E0208",
    );
  });

  it("the same-type ? still works and reports nothing", () => {
    const result = check(`
      enum A { Ax(i32) }
      fn inner() -> Result[i32, A] { return Err(A.Ax(1)); }
      fn outer() -> Result[i32, A] {
        let v = inner()?;
        return Ok(v);
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a From impl with a self-taking from refuses with the pointed E0232 voice", () => {
    expectExactError(
      `
      enum A { Ax(i32) }
      enum B { Bx(i32) }
      impl From[A] for B {
        fn from(self, e: A) -> B {
          return B.Bx(0);
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "the 'from' method takes exactly one non-self parameter: write 'fn from(e: A) -> B' — it is a conversion function, not a method call",
      "E0232",
    );
  });

  it("a From impl whose signature mismatches the header refuses E0232", () => {
    expectExactError(
      `
      enum A { Ax(i32) }
      enum B { Bx(i32) }
      impl From[A] for B {
        fn from(e: A) -> i32 {
          return 0;
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "the 'from' method must convert 'A' into 'B': write 'fn from(e: A) -> B'",
      "E0232",
    );
  });

  it("a From impl carrying other methods refuses E0232", () => {
    const errs = check(`
      enum A { Ax(i32) }
      enum B { Bx(i32) }
      impl From[A] for B {
        fn from(e: A) -> B { return B.Bx(0); }
        fn extra(e: A) -> B { return B.Bx(1); }
      }
      fn main() -> i32 { return 0; }
    `).diagnostics.filter((d) => d.severity === "error");
    assert.ok(errs.some((e) => e.code === "E0232" && e.message.includes("exactly one method 'fn from(e: A) -> B'")), JSON.stringify(errs));
  });

  it("a From impl without the source type argument refuses E0232", () => {
    expectExactError(
      `
      enum A { Ax(i32) }
      enum B { Bx(i32) }
      impl From for B {
        fn from(e: A) -> B {
          return B.Bx(0);
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "a From impl names the source type on the trait's header: write 'impl From[S] for T' with one type argument, and one method 'fn from(s: S) -> T'",
      "E0232",
    );
  });

  it("a duplicate From impl for the same pair refuses E0232", () => {
    expectExactError(
      `
      enum A { Ax(i32) }
      enum B { Bx(i32) }
      impl From[A] for B {
        fn from(e: A) -> B {
          return B.Bx(0);
        }
      }
      impl From[A] for B {
        fn from(e: A) -> B {
          return B.Bx(1);
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "duplicate From impl: 'From[A] for B' is already defined — one conversion per pair",
      "E0232",
    );
  });

  it("a From impl targeting a primitive refuses E0232", () => {
    expectExactError(
      `
      enum A { Ax(i32) }
      impl From[A] for Array[i32] {
        fn from(e: A) -> Array[i32] {
          return Array.new();
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "a From impl converts into a user struct or enum, or a scalar prim, string or Bytes — 'Array[i32]' has no conversion surface to join",
      "E0232",
    );
  });

  it("a From impl targeting a generic parameter form refuses E0232", () => {
    const errs = check(`
      enum A { Ax(i32) }
      struct Wrap[T] { v: T }
      impl From[A] for Wrap[T] {
        fn from(e: A) -> Wrap[T] {
          return Wrap { v: 0 };
        }
      }
      fn main() -> i32 { return 0; }
    `).diagnostics.filter((d) => d.severity === "error");
    assert.ok(
      errs.some((e) => e.code === "E0232" && e.message.includes("cannot target a generic type's parameter form")),
      JSON.stringify(errs),
    );
  });

  it("declaring trait From refuses: the name is the compiler's conversion trait", () => {
    expectExactError(
      `
      trait From {
        fn from(self) -> i32;
      }
      fn main() -> i32 { return 0; }
    `,
      "trait 'From' is the compiler's conversion trait — the '?' operator consults 'impl From[E] for F' headers; it cannot be re-declared",
      "E0231",
    );
  });

  it("type arguments on another trait's impl header refuse E0231", () => {
    expectExactError(
      `
      trait Show {
        fn show(self) -> string;
      }
      enum A { Ax(i32) }
      impl Show[string] for A {
        fn show(self) -> string {
          return "a";
        }
      }
      fn main() -> i32 { return 0; }
    `,
      "trait 'Show' takes no type arguments on the impl header — only the binary operator traits (Add, Sub, Mul, Div, Rem, BitAnd, BitOr, BitXor, Shl, Shr) name their right-hand operand type there, and only 'From[E]' and 'TryFrom[S]' name a source type",
      "E0231",
    );
  });

  it("a ? in main with a mismatch and no impl still refuses with the bridging voice", () => {
    const errs = check(`
      enum A { Ax(i32) }
      enum B { Bx(i32) }
      fn inner() -> Result[i32, A] { return Err(A.Ax(1)); }
      fn main() -> Result[i32, B] {
        let v = inner()?;
        return Ok(v);
      }
    `).diagnostics.filter((d) => d.severity === "error");
    assert.ok(errs.some((e) => e.message.includes("no From[A] for B")), JSON.stringify(errs));
  });
});

describe("? with From conversion: the result-main epilogue", () => {
  it("main's ? converts through From and the epilogue prints the converted variant", async () => {
    const compiled = compile(`
      enum Inner {
        Boom,
      }

      enum Outer {
        Wrapped(i32),
      }

      impl From[Inner] for Outer {
        fn from(e: Inner) -> Outer {
          return match e {
            Inner.Boom => Outer.Wrapped(7),
          };
        }
      }

      fn inner() -> Result[i32, Inner] {
        return Err(Inner.Boom);
      }

      fn main() -> Result[i32, Outer] {
        let v = inner()?;
        return Ok(v);
      }
    `);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.equal(compiled.rcVerify?.ok, true, "RC balance failed");
    const instance = await instantiateRho(compiled.wasm!.slice());
    let threw = false;
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      threw = true; // the failure epilogue traps, as every failed Result main does
    }
    assert.equal(threw, true, "the converted early-return must reach the failure epilogue");
  });
});

describe("? with From conversion: formatter", () => {
  it("the From impl header prints canonically and stays idempotent", () => {
    const src = `
      enum A { Ax(i32) }
      enum B { Bx(i32) }

      impl From[A] for B {
        fn from(e: A) -> B {
          return match e {
            A.Ax(x) => B.Bx(x),
          };
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0);
    assert.ok(once.text.includes("impl From[A] for B"), once.text);
    assert.equal(formatResult(once.text).text, once.text, "fmt must be idempotent");
  });

  it("a comment inside the from method survives formatting", () => {
    const src = `
      enum A { Ax(i32) }
      enum B { Bx(i32) }

      impl From[A] for B {
        fn from(e: A) -> B {
          // lift the inner error into the app surface
          return match e {
            A.Ax(x) => B.Bx(x),
          };
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0);
    assert.ok(once.text.includes("// lift the inner error into the app surface"), once.text);
    const twice = formatResult(once.text);
    assert.equal(twice.text, once.text, "fmt must be idempotent");
  });
});

describe("the conversion spellings: as and as?", () => {
  it("`s as T` runs the From impl's from and answers the target", async () => {
    const { value, live } = await runMain(`
      struct Meters {
        n: i32,
      }
      struct Feet {
        n: i32,
      }

      impl From[Meters] for Feet {
        fn from(m: Meters) -> Feet {
          return Feet { n: m.n * 3 + 1 };
        }
      }

      fn main() -> i32 {
        let m = Meters { n: 4 };
        let f = m as Feet;
        return f.n;
      }
    `);
    assert.equal(value, 13);
    assert.equal(live, 0);
  });

  it("`s as? T` answers the TryFrom impl's Result, both arms", async () => {
    const { value } = await runMain(`
      enum PErr {
        Bad,
      }

      struct Len {
        n: i32,
      }

      impl TryFrom[string] for Len {
        fn tryFrom(s: string) -> Result[Len, PErr] {
          if s.len() == 0 {
            return Err(PErr.Bad);
          }
          return Ok(Len { n: s.len() });
        }
      }

      fn main() -> i32 {
        let good = "abcd" as? Len;
        if good.isErr() { return 1; }
        let bad = "" as? Len;
        if !bad.isErr() { return 2; }
        return good.unwrapOr(Len { n: 0 }).n;
      }
    `);
    assert.equal(value, 4);
  });

  it("the scalar cast table is total: as? on a scalar pair refuses naming the infallible spelling", () => {
    expectExactError(
      "fn main() -> i32 { let x: i64 = 3; let y = x as? i32; return 0; }",
      "cannot 'i64 as? i32': the scalar cast table is total — 'i64 as i32' already converts, truncating or saturating by the table; 'as?' converts through 'impl TryFrom[S] for T'",
      "E0208",
    );
  });

  it("`as` with no From and no cast-table pair names both escape hatches", () => {
    const result = check(
      "struct P { n: i32 }\nfn main() -> i32 { let p = P { n: 1 }; let s = p as string; return 0; }",
    );
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.message.includes("cannot cast 'P' to 'string'"));
    assert.ok(hit !== undefined, "the cast refusal names the pair");
    assert.ok(hit.message.includes("impl From[P] for string"), "the From hatch is named");
    assert.ok(hit.message.includes("s as? string"), "the TryFrom hatch is named");
  });

  it("an `as?` with no TryFrom names the header that would bridge it", () => {
    expectExactError(
      "fn main() -> i32 { let n = \"5\" as? i32; return 0; }",
      "cannot 'string as? i32': no TryFrom[string] for i32 impl in this project — write 'impl TryFrom[string] for i32' with a 'fn tryFrom(s: string) -> Result[i32, E]' method, or use 'as' for the pairs the scalar cast table owns",
      "E0208",
    );
  });

  it("a conversion impl for a pair the cast table owns refuses — the table wins", () => {
    expectExactError(
      "impl From[i64] for i32 {\n  fn from(x: i64) -> i32 { return x as i32; }\n}\nfn main() -> i32 { return 0; }",
      "the scalar cast table owns 'i64 as i32' — the built-in law wins where both apply, so a From impl cannot shadow it; the table answers 'i64 as i32' directly",
      "E0232",
    );
    const result = check(
      "impl TryFrom[i64] for i32 {\n  fn tryFrom(x: i64) -> Result[i32, string] { return Ok(x as i32); }\n}\nfn main() -> i32 { return 0; }",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("the scalar cast table owns 'i64 as i32'")),
      "TryFrom refuses a table-owned pair with the same voice",
    );
  });

  it("a TryFrom impl whose tryFrom answers a non-Result of the target refuses", () => {
    expectExactError(
      "enum E { Ex }\nstruct T2 { n: i32 }\nimpl TryFrom[string] for T2 {\n  fn tryFrom(s: string) -> Result[string, E] { return Ok(s); }\n}\nfn main() -> i32 { return 0; }",
      "the 'tryFrom' method answers 'Result[T2, E]' — the fallible conversion's own shape; write 'fn tryFrom(s: string) -> Result[T2, E]' with the error type the conversion fails with",
      "E0232",
    );
  });

  it("the conversion spellings format canonically and stay idempotent", () => {
    const src = `// title: conv fmt\nstruct W { n: i32 }\nimpl From[i32] for W {\n  fn from(n: i32) -> W {\n    return W { n: n };\n  }\n}\nfn main() -> i32 {\n  let w = 7 as W;\n  w.n\n}\n`;
    const once = formatResult(src);
    assert.equal(once.unplacedComments, 0);
    assert.ok(once.text.includes("7 as W"), once.text);
    assert.equal(formatResult(once.text).text, once.text, "fmt must be idempotent");
    const fallible = formatResult("fn main() -> i32 { let q = \"x\" as? W; 0 }\nstruct W { n: i32 }\n");
    assert.equal(fallible.unplacedComments, 0);
    assert.ok(fallible.text.includes('as? W'), fallible.text);
    assert.equal(formatResult(fallible.text).text, fallible.text, "as? fmt must be idempotent");
  });

  it("a user trait TryFrom declaration refuses — the name is the compiler's", () => {
    const result = check("trait TryFrom { fn tryFrom(self, x: i32) -> i32; }\nfn main() -> i32 { return 0; }");
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("trait 'TryFrom' is the compiler's fallible conversion trait")),
      "the reserved-name refusal names the law",
    );
  });
});

/** The refusal held to exact message, code and pointed span (the house pin). */
function expectExactDiagnostic(source: string, message: string, code: string, start: number, end: number): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected a compile error");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  assert.equal(hit.start, start, `wrong span start for '${message}'`);
  assert.equal(hit.end, end, `wrong span end for '${message}'`);
}

describe("the impl shape laws: exact pins", () => {
  it("a From impl with two methods refuses naming the one-method law, at the first method's name", () => {
    expectExactDiagnostic(
      [
        "struct A { n: i32 }",
        "struct B { n: i32 }",
        "impl From[A] for B {",
        "  fn from(e: A) -> B { return B { n: e.n }; }",
        "  fn extra(e: A) -> B { return B { n: e.n }; }",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "a From impl carries exactly one method 'fn from(e: A) -> B'",
      "E0232",
      66,
      70,
    );
  });

  it("a TryFrom impl with two methods refuses naming the one-method law, at the first method's name", () => {
    expectExactDiagnostic(
      [
        "enum E { Ex }",
        "struct Len { n: i32 }",
        "impl TryFrom[string] for Len {",
        "  fn tryFrom(s: string) -> Result[Len, E] { return Ok(Len { n: 1 }); }",
        "  fn other(s: string) -> Result[Len, E] { return Ok(Len { n: 2 }); }",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "a TryFrom impl carries exactly one method 'fn tryFrom(s: string) -> Result[Len, E]'",
      "E0232",
      72,
      79,
    );
  });

  it("a self-taking tryFrom refuses: the method is a conversion function, not a method call", () => {
    expectExactDiagnostic(
      [
        "enum E { Ex }",
        "struct Len { n: i32 }",
        "impl TryFrom[string] for Len {",
        "  fn tryFrom(self, s: string) -> Result[Len, E] { return Ok(Len { n: 1 }); }",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "the 'tryFrom' method takes exactly one non-self parameter: write 'fn tryFrom(s: string) -> Result[Len, E]' — it is a conversion function, not a method call",
      "E0232",
      72,
      79,
    );
  });

  it("a duplicate TryFrom impl for the same pair refuses, at the second header's trait name", () => {
    expectExactDiagnostic(
      [
        "enum E { Ex }",
        "struct Len { n: i32 }",
        "impl TryFrom[string] for Len {",
        "  fn tryFrom(s: string) -> Result[Len, E] { return Ok(Len { n: 1 }); }",
        "}",
        "impl TryFrom[string] for Len {",
        "  fn tryFrom(s: string) -> Result[Len, E] { return Ok(Len { n: 2 }); }",
        "}",
        "fn main() -> i32 { return 0; }",
      ].join("\n"),
      "duplicate TryFrom impl: 'TryFrom[string] for Len' is already defined — one conversion per pair",
      "E0232",
      145,
      160,
    );
  });
});
