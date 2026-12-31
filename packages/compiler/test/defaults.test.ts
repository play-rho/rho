import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  formatConstDefault,
  formatResult,
  generateDeclarations,
  instantiateRho,
  parse,
  readRhoAbi,
  type Expr,
} from "../src/index.js";

/**
 * One default expression from a written `= expr` fragment, for the
 * const-default text renderer's pins: a tiny declaration is parsed and its
 * parameter's default expr is lifted out.
 */
function parseExprText(fragment: string): Expr {
  const parsed = parse(`fn f(x: i32 = ${fragment}) -> i32 {\n  x\n}\n`);
  assert.deepEqual(parsed.diagnostics, [], `the fragment '${fragment}' must parse`);
  const fn = parsed.module.items.find((item) => item.kind === "FnDecl")!;
  const param = (fn as { params: { defaultValue?: Expr }[] }).params[0]!;
  assert.ok(param.defaultValue !== undefined);
  return param.defaultValue;
}

/**
 * Default parameter values: a trailing parameter may carry `= expr` and a
 * call may omit the argument, the call site filling the slot by evaluating
 * the default expression there (no hidden thunk — a defaulted string
 * literal allocates a fresh object per omitting call, so the run's leak
 * counter pins the fill's copy law). Pinned here: omission and explicit
 * passing, the constant law (E0208) and its accepted forms, the trailing
 * shape, the surface laws (overload members, trait requirements and impls,
 * externs, `self`), generics (the default type-checks against the
 * instantiated signature; a T-mention is refused), the formatter's
 * canonical spelling, and the export story — the ABI v4 default row and
 * the `width?: number` declaration.
 */

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(BigInt(value), BigInt(expected));
  assert.equal(live(), 0, "program must end with zero live objects");
}

function expectCheckerError(source: string, message: string, code = "E0208"): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code);
}

describe("default parameter values", () => {
  it("fills an omitted trailing argument from the default, per call", async () => {
    await runMain(
      `
      fn tag(s: string, width: i32 = 3) -> string {
        let mut out = s;
        while out.len() < width {
          out = out + ".";
        }
        out
      }
      fn main() -> i32 {
        let mut n = 0;
        let mut acc = 0;
        while n < 100 {
          acc += tag("ab").len();
          acc += tag("ab", 5).len();
          n += 1;
        }
        return acc;
      }
    `,
      100 * (3 + 5),
    );
  });

  it("a defaulted string literal allocates per omitting call and stays leak-free", async () => {
    // The fill is an ordinary argument expression: each omitting call
    // allocates a fresh string, moves it into the call, and the callee
    // releases it — the same law a written literal lives by.
    await runMain(
      `
      fn with(stem: string, tail: string = "-end") -> string {
        stem + tail
      }
      fn main() -> i32 {
        let mut n = 0;
        let mut acc = 0;
        while n < 200 {
          acc += with("x").len();
          n += 1;
        }
        return acc;
      }
    `,
      200 * 5,
    );
  });

  it("a const default and an enum-constructor default fill on omission", async () => {
    await runMain(
      `
      enum Shade {
        Pale,
        Deep(i32),
      }
      const BASE: i32 = 6;
      fn score(c: Shade = Shade.Deep(7)) -> i32 {
        match c {
          Shade.Pale => 1,
          Shade.Deep(n) => n,
        }
      }
      fn width(base: i32 = BASE) -> i32 {
        base * 2
      }
      fn main() -> i32 {
        if score() != 7 { return 1; }
        if score(Shade.Pale) != 1 { return 2; }
        if width() != 12 { return 3; }
        if width(10) != 20 { return 4; }
        return 0;
      }
    `,
      0,
    );
  });

  it("a generic call omits the defaulted parameter; the default type-checks against the instantiation", async () => {
    await runMain(
      `
      fn id[T](x: T, pad: i32 = 0) -> T {
        x
      }
      fn main() -> i32 {
        if id(41) != 41 { return 1; }
        if id[i64](41i64, 1) != 41 { return 2; }
        if id(41, 0) != 41 { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("an instantiation contradicting the default refuses at the call site", () => {
    // The clone carries the declaration's span, so the diagnostic names the
    // default's own text; the pinned parameter comparison is the law.
    expectCheckerError(
      "fn rep[T](x: T = 0) -> T {\n  x\n}\nfn main() -> i32 {\n  rep[string]();\n  return 0;\n}",
      "type parameter 'T' is pinned to 'string' by the explicit type arguments, but argument 1 of 'rep' gives 'i32'",
      "E0226",
    );
  });

  it("a method call omits the defaulted trailing step; the receiver is written", async () => {
    await runMain(
      `
      struct Counter {
        n: i32,
      }
      impl Counter {
        fn bump(self, step: i32 = 2) -> Counter {
          Counter { n: self.n + step }
        }
        fn bumpMut(mut self, step: i32 = 2) {
          self.n = self.n + step;
        }
      }
      fn main() -> i32 {
        let a = Counter { n: 5 }.bump();
        let b = Counter { n: 5 }.bump(4);
        if a.n != 7 { return 1; }
        if b.n != 9 { return 2; }
        let mut c = Counter { n: 0 };
        c.bumpMut();
        c.bumpMut(10);
        if c.n != 12 { return 3; }
        return 0;
      }
    `,
      0,
    );
  });

  it("a call inside a light closure fills the default at each evaluation", async () => {
    await runMain(
      `
      fn inc(x: i32, step: i32 = 1) -> i32 {
        x + step
      }
      fn twice(f: (i32) -> i32, x: i32) -> i32 {
        f(x) + f(x)
      }
      fn main() -> i32 {
        twice(fn(x) => inc(x), 10)
      }
    `,
      22,
    );
  });

  it("a non-constant default is E0208", () => {
    expectCheckerError(
      "fn side() -> i32 {\n  1\n}\nfn f(x: i32 = side()) -> i32 {\n  x\n}\nfn main() -> i32 {\n  f()\n}",
      "the default of parameter 'x' of 'f' must be a constant expression — a literal, a 'const' item or an enum constructor (E0208): a default is inlined into every call site that omits the argument, so a form with a side effect or a runtime value has nothing to inline",
    );
  });

  it("a runtime name in a default is E0208", () => {
    expectCheckerError(
      "fn f(x: i32, y: i32 = x) -> i32 {\n  x + y\n}\nfn main() -> i32 {\n  f(1)\n}",
      "the default of parameter 'y' of 'f' must be a constant expression — a literal, a 'const' item or an enum constructor; 'x' names no constant (E0208)",
    );
  });

  it("a const item default is accepted; an unknown name is refused", () => {
    assert.equal(
      check("const W: i32 = 4;\nfn f(w: i32 = W) -> i32 {\n  w\n}\nfn main() -> i32 {\n  f()\n}").ok,
      true,
    );
    expectCheckerError(
      "fn f(w: i32 = NOT_A_CONST) -> i32 {\n  w\n}\nfn main() -> i32 {\n  f()\n}",
      "the default of parameter 'w' of 'f' must be a constant expression — a literal, a 'const' item or an enum constructor; 'NOT_A_CONST' names no constant (E0208)",
    );
  });

  it("defaults are trailing: a required parameter after a defaulted one is a parse error", () => {
    const result = compile("fn f(x: i32 = 1, y: i32) -> i32 {\n  x + y\n}\nfn main() -> i32 {\n  f(1, 2)\n}");
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("a parameter without a default cannot follow 'x'"),
      ),
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
  });

  it("too few arguments still refuses, naming the defaulted range", () => {
    expectCheckerError(
      "fn pad(s: string, width: i32 = 8) -> string {\n  s\n}\nfn main() -> i32 {\n  pad()\n}",
      "function 'pad' expects between 1 and 2 argument(s), found 0 — the trailing parameters with '= expr' defaults may be omitted",
      "E0225",
    );
    expectCheckerError(
      "fn pad(s: string, width: i32 = 8) -> string {\n  s\n}\nfn main() -> i32 {\n  pad(\"a\", 2, 3)\n}",
      "function 'pad' expects between 1 and 2 argument(s), found 3 — the trailing parameters with '= expr' defaults may be omitted",
      "E0225",
    );
  });

  it("defaults never take part in overload resolution: a defaulted member cannot join a set", () => {
    expectCheckerError(
      "fn g(x: i32) -> i32 {\n  x\n}\nfn g(x: i32, y: i32 = 0) -> i32 {\n  x + y\n}\nfn main() -> i32 {\n  g(1)\n}",
      "cannot overload 'g' while default parameters are in play: resolution reads only the written arguments, so a default inside a set would never fill — write one function whose trailing parameters carry '= expr' and every call omits them there",
      "E0225",
    );
    expectCheckerError(
      "fn h(x: i32, y: i32 = 0) -> i32 {\n  x + y\n}\nfn h(s: string) -> i32 {\n  1\n}\nfn main() -> i32 {\n  h(1)\n}",
      "cannot overload 'h' while default parameters are in play: resolution reads only the written arguments, so a default inside a set would never fill — write one function whose trailing parameters carry '= expr' and every call omits them there",
      "E0225",
    );
  });

  it("a trait impl method cannot carry a default; a trait requirement cannot either", () => {
    // The requirement carries no default; the impl's same-arity default
    // would split the surface a bound call or a dyn receiver reads.
    const result = check(
      "trait Shape {\n  fn area(self, scale: i32) -> i32;\n}\nstruct S {\n  n: i32,\n}\nimpl Shape for S {\n  fn area(self, scale: i32 = 1) -> i32 {\n    self.n * scale\n  }\n}\nfn main() -> i32 {\n  0\n}",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("a trait impl's method signature must match the trait's requirement"),
      ),
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
    const requirement = check(
      "trait Shape {\n  fn area(self, scale: i32 = 1) -> i32;\n}\nfn main() -> i32 {\n  0\n}",
    );
    assert.equal(requirement.ok, false);
    assert.ok(
      requirement.diagnostics.some((d) =>
        d.message.includes("a trait requirement's signature is the surface every impl and every bound call must match"),
      ),
      JSON.stringify(requirement.diagnostics.map((d) => d.message)),
    );
  });

  it("an extern declaration refuses a default", () => {
    const result = check(
      'extern "env" fn now(since: f64 = 0.0) -> f64;\nfn main() -> i32 {\n  0\n}',
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("an extern imports one fixed host function"),
      ),
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
  });

  it("the receiver cannot take a default", () => {
    const result = check(
      "struct S {\n  n: i32,\n}\nimpl S {\n  fn get(self, fallback: i32 = 0) -> i32 {\n    self.n + fallback\n  }\n}\nfn main() -> i32 {\n  0\n}",
    );
    assert.equal(result.ok, true);
    const selfDefault = check(
      "struct S {\n  n: i32,\n}\nimpl S {\n  fn get(self, fallback: i32 = 0) -> i32 {\n    self.n + fallback\n  }\n  fn drop(self = 0) {\n  }\n}\nfn main() -> i32 {\n  0\n}",
    );
    assert.equal(selfDefault.ok, false);
    assert.ok(
      selfDefault.diagnostics.some((d) => d.message.includes("the receiver cannot take a default value")),
      JSON.stringify(selfDefault.diagnostics.map((d) => d.message)),
    );
  });

  it("a generic fn's default cannot mention a type parameter", () => {
    // The concrete default is legal and the call fills it per instantiation.
    const concrete = check(
      "fn make[T](x: T, alt: Option[i32] = Some(0)) -> T {\n  x\n}\nfn main() -> i32 {\n  make(1)\n}",
    );
    assert.equal(concrete.ok, true, JSON.stringify(concrete.diagnostics.map((d) => d.message)));
    // The T-mention (an explicit type argument on the constructor) is
    // refused: a default is one fixed constant shared by every
    // instantiation.
    const result = check(
      "fn or[T](v: T, alt: Option[T] = Option.None[T]()) -> T {\n  v\n}\nfn main() -> i32 {\n  0\n}",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("cannot mention type parameter 'T'"),
      ),
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
  });

  it("the formatter's canonical spelling keeps ` = expr` and round-trips", () => {
    const src = 'const W: i32 = 8;\n\nfn pad(s: string, width: i32 = W, punct: string = "!") -> string {\n  s\n}\n\nfn main() -> i32 {\n  pad("a")\n}\n';
    const formatted = formatResult(src);
    assert.equal(formatted.text, src);
    assert.equal(formatted.unplacedComments, 0);
    // The standalone const-default renderer spells what the printer would.
    assert.equal(formatConstDefault(parseExprText("Color.Red(3)")), "Color.Red(3)");
    assert.equal(formatConstDefault(parseExprText("-4.5")), "-4.5");
  });

  it("the export carries the folded default in the ABI and spells `width?: number`", () => {
    const src = [
      "pub fn pad(s: string, width: i32 = 8, tag: string = \"t\") -> string {",
      "  s",
      "}",
      "",
      "pub fn wide(v: i64 = 9007199254740993, ratio: f32 = 0.5, exact: f64 = 0.25, ok: bool = true, c: char = 'x') -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(result.wasm);
    const abi = readRhoAbi(result.wasm)!;
    const pad = abi.exports.find((e) => e.name === "pad")!;
    assert.deepEqual(pad.paramDefaults, [
      undefined,
      { kind: "scalar", name: "i32", value: 8 },
      { kind: "string", value: "t" },
    ]);
    // The wider scalar rows fold exactly: the i64 default keeps bigint
    // exactness (outside the f64 exact-integer window), the f32 row keeps
    // its own width, bool/char ride their scalar names.
    const wide = abi.exports.find((e) => e.name === "wide")!;
    assert.deepEqual(wide.paramDefaults, [
      { kind: "scalar", name: "i64", value: 9007199254740993n },
      { kind: "scalar", name: "f32", value: 0.5 },
      { kind: "scalar", name: "f64", value: 0.25 },
      { kind: "scalar", name: "bool", value: true },
      { kind: "scalar", name: "char", value: 120 },
    ]);
    const generated = generateDeclarations(result.wasm, { moduleName: "demo" })!;
    assert.ok(
      generated.text.includes("export declare function pad(s: number, width?: number, tag?: number): number;"),
      generated.text,
    );
    assert.ok(
      generated.text.includes(
        "export declare function wide(v?: bigint, ratio?: number, exact?: number, ok?: boolean, c?: number): bigint;",
      ),
      generated.text,
    );
  });

  it("an export's enum-constructor default is refused (no boundary spelling)", () => {
    const result = check(
      "enum Color {\n  Red,\n}\n\npub fn pick(c: Color = Color.Red) -> i32 {\n  1\n}\n\nfn main() -> i32 {\n  pick()\n}",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("an export's default must be a scalar or string constant"),
      ),
      JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`)),
    );
    assert.ok(result.diagnostics.some((d) => d.code === "E0300"));
  });

  it("refuses a default on a trait requirement's parameter (the surface law, E0208)", () => {
    // A trait requirement is the signature every impl and every bound call
    // must match; the default is one function's own call-site law, so it has
    // no meaning there. The span is the default expression itself.
    const source = "trait Speak { fn speak(self, times: i32 = 1); }\nfn main() -> i32 { 0 }";
    const message =
      "a parameter default has no meaning here: a trait requirement's signature is the surface every impl and every bound call must match — defaults are one function's own call-site law, so they have no meaning here";
    const hit = check(source).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(source).diagnostics)}`);
    assert.equal(hit.code, "E0208");
    assert.equal(hit.start, source.indexOf("= 1") + 2);
    assert.equal(hit.end, source.indexOf("= 1") + 3);
  });
});

describe("default parameters: recovery keeps the checker total", () => {
  it("a broken defaulted-parameter declaration refuses without throwing at the omitted-argument call", () => {
    // The parser's recovery for `r: (=, i32)` absorbs the stray `=` into a
    // default on `r` and keeps the bare successor — the trailing-defaults
    // law's own refusal, diagnosed at the declaration. The call below
    // omitted one argument, and the checker's trailing fill used to read
    // the successor's nonexistent default and crash (fuzz mut seed
    // 14027433: "Cannot read properties of undefined (reading 'kind')" out
    // of the checker). The whole shape must come back as diagnostics.
    const src = `fn f(r: (=, i32)) -> i32 {
  1
}

fn main() -> i32 {
  let s = f((1, 2));
  0
}
`;
    let result;
    let threw = null as string | null;
    try {
      result = compile(src);
    } catch (e) {
      threw = String(e);
    }
    assert.equal(threw, null, `the compile must not throw: ${threw ?? ""}`);
    assert.equal(result!.ok, false, "the broken declaration must refuse");
    assert.ok(
      result!.diagnostics.some((d) => d.message.includes("default parameters are trailing")),
      JSON.stringify(result!.diagnostics.map((d) => d.message)),
    );
    assert.ok(result!.diagnostics.some((d) => d.message.includes("expected type")));
  });

  it("a well-formed trailing default still fills at the omitted-argument call", async () => {
    // The same call shape the recovery broke, over a legal declaration:
    // the fill answers the default and the run pins the value.
    await runMain(
      `fn f(a: i32, b: i32 = 7) -> i32 {
  a * 10 + b
}

fn main() -> i32 {
  f(1) + f(2, 3)
}
`,
      (1 * 10 + 7) + (2 * 10 + 3),
    );
  });
});

describe("default parameter values: receiver shapes", () => {
  it("a value-struct mut receiver fills the omitted default and writes back", async () => {
    await runMain(
      `
      value struct V { a: i32, b: i32 }
      impl V {
        fn bump(mut self, k: i32 = 2) {
          self.a += k;
          self.b += k;
        }
      }
      fn main() -> i32 {
        let mut v = V { a: 10, b: 20 };
        v.bump();
        v.bump(5);
        if v.a != 17 || v.b != 27 { return 1; }
        v.a * 100 + v.b
      }
    `,
      1727,
    );
  });

  it("an unboxed heap-struct array element receiver fills the omitted default", async () => {
    await runMain(
      `
      struct H { x: i32, y: i32 }
      impl H {
        fn bump(mut self, k: i32 = 3) {
          self.x += k;
          self.y += k * 2;
        }
        fn get(self, k: i32 = 1) -> i32 {
          self.x * k + self.y
        }
      }
      fn main() -> i32 {
        let mut hs: Array[H] = [H { x: 1, y: 2 }, H { x: 3, y: 4 }];
        hs[0].bump();
        if hs[0].x != 4 || hs[0].y != 8 { return 1; }
        hs[0].bump(10);
        if hs[0].x != 14 || hs[0].y != 28 { return 2; }
        if hs[1].get() != 7 || hs[1].get(2) != 10 { return 3; }
        hs[0].get() + hs[1].get()
      }
    `,
      49,
    );
  });

  it("a generic struct's method fills the omitted default at the call site", async () => {
    await runMain(
      `
      struct Box[T] { v: T }
      impl Box[T] {
        fn pick(self, fallback: T, n: i32 = 1) -> T {
          if n > 0 { fallback } else { self.v }
        }
      }
      fn main() -> i32 {
        let b = Box[i32] { v: 9 };
        if b.pick(4) != 4 { return 1; }
        if b.pick(4, 0) != 9 { return 2; }
        0
      }
    `,
      0,
    );
  });
});
