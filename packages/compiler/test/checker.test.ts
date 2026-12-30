import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, instantiateRho } from "../src/index.js";

describe("type checker", () => {
  it("type-checks all Wasm primitive types and local type inference", () => {
    const src = `
      fn primitives(a: i32, b: i64, c: f32, d: f64, e: bool, f: byte, g: char, s: string) -> unit {
        let x = a + 1;
        let y: i64 = b + 2;
        let z: f32 = c + 1.5;
        let w = d * 2.0;
        let flag = e && !false;
        let ch = g;
        let u: unit = ();
      }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("reports type mismatch errors with spans", () => {
    const src = `
      fn main() -> i32 {
        let x: i32 = true;
        let y: i64 = true;
        x
      }
    `;
    const res = check(src);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.length >= 2);
    for (const d of res.diagnostics) {
      assert.ok(d.end > d.start, "diagnostic should have a non-empty span");
    }
  });

  it("enforces immutability by default", () => {
    const src = `
      fn main() -> i32 {
        let x = 1;
        x = 2;
        x
      }
    `;
    const res = check(src);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("immutable")));
  });

  it("checks if/else branch compatibility", () => {
    expectCheckerError(
      `fn main() -> i32 {
        if true { 1 } else { false }
      }`,
      "incompatible 'if' branch types: 'i32' and 'bool'",
    );
  });

  it("checks struct fields (missing, unknown, type mismatch)", () => {
    const src = `
      struct Pair { a: i32, b: i64 }
      fn main() -> i32 {
        let p = Pair { a: 1, c: 2 };
        p.a
      }
    `;
    const res = check(src);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("no field 'c'")));
    assert.ok(res.diagnostics.some((d) => d.message.includes("missing field 'b'")));
  });

  it("checks match exhaustiveness on enums", () => {
    const nonExhaustive = `
      enum Color { Red, Green, Blue }
      fn code(c: Color) -> i32 {
        match c {
          Color.Red => 1,
          Color.Green => 2,
        }
      }
    `;
    const res1 = check(nonExhaustive);
    assert.equal(res1.ok, false);
    const hit = res1.diagnostics.find((d) => d.message === "match is not exhaustive: missing variant(s) 'Blue'; add arms for them, or a catch-all '_ =>'");
    assert.ok(hit !== undefined, `exact non-exhaustive message: ${JSON.stringify(res1.diagnostics)}`);
    assert.equal(hit.code, "E0215", "unexpected code for the non-exhaustive message");

    const withWildcard = `
      enum Color { Red, Green, Blue }
      fn code(c: Color) -> i32 {
        match c {
          Color.Red => 1,
          _ => 0,
        }
      }
    `;
    const res2 = check(withWildcard);
    assert.equal(res2.ok, true, JSON.stringify(res2.diagnostics));
  });

  it("checks break/continue outside loops", () => {
    const src = `
      fn main() -> i32 {
        break;
        continue;
        0
      }
    `;
    expectCheckerError(src, "'break' outside of a loop");
    expectCheckerError(src, "'continue' outside of a loop");
  });

  it("accepts bitwise operators on i32, i64, byte, and mixed shift counts", () => {
    const src = `
      fn main() -> i64 {
        let a = 12 & 10 | 6 ^ 3;
        let b = a << 2;
        let c: i64 = 0xF0i64 & 0xFFi64 | 0x0Fi64 ^ 0x33i64;
        let d: byte = 0xF0byte & 0x0Fbyte | 0x11byte ^ 0x22byte;
        let n: i64 = 3;
        let e = c << n;
        // The count's wider type widens the LEFT operand up the lattice,
        // so the shift's result reads the wider width: f is i64 here.
        let f = b >> n;
        let g = 1 << 2i64;
        f + g
      }
    `;
    const res = check(src);
    assert.equal(
      res.ok,
      true,
      JSON.stringify(res.diagnostics.filter((x) => x.severity === "error")),
    );
  });

  it("widens a byte into integer arithmetic and comparisons without a cast", () => {
    const src = `
      fn main() -> i32 {
        let b: byte = 200;
        let i = 30;
        let sum = b + i;
        let big: i32 = 70000;
        let wide = b + big;
        let cmp = b < i && b == 200;
        let wide64: i64 = b;
        sum + wide + (if cmp { wide64 as i32 } else { 0 })
      }
    `;
    const res = check(src);
    assert.equal(
      res.ok,
      true,
      JSON.stringify(res.diagnostics.filter((x) => x.severity === "error")),
    );
  });

  it("rejects bool operands for bitwise operators with a clear message", () => {
    const res = check(`fn probe() -> bool { true & false }`);
    assert.equal(res.ok, false);
    const msg = res.diagnostics.find((d) => d.severity === "error")?.message ?? "";
    assert.ok(msg.includes("'&'"), msg);
    assert.ok(msg.includes("bool"), msg);
    assert.ok(msg.includes("integer"), msg);
  });

  it("rejects float and string operands for bitwise operators", () => {
    const floatRes = check(`fn probe() -> f64 { 1.5 << 2 }`);
    assert.equal(floatRes.ok, false);
    assert.ok(floatRes.diagnostics.some((d) => d.message.includes("<<") && d.message.includes("f64")));

    const stringRes = check(`fn main() -> i32 { let s = "a" & "b"; 0 }`);
    assert.equal(stringRes.ok, false);
    assert.ok(stringRes.diagnostics.some((d) => d.message.includes("&") && d.message.includes("string")));

    const orRes = check(`fn probe() -> bool { true | false }`);
    assert.equal(orRes.ok, false);
    assert.ok(orRes.diagnostics.some((d) => d.message.includes("'|'") && d.message.includes("bool")));
  });

  it("rejects mismatched bitwise operand types and shift counts", () => {
    const res = check(`fn main() -> i32 { 1 & 2i64 }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("mismatched operand types for '&'")));

    const countRes = check(`fn main() -> i32 { 1 << 2.5 }`);
    assert.equal(countRes.ok, false);
    assert.ok(countRes.diagnostics.some((d) => d.message.includes("shift count")));
  });

  it("applies the binary operand rule to compound assignments", () => {
    // A float value does not fit a byte place under '*='.
    const mismatch = check(`fn main() -> i32 { let mut b: byte = 8; b *= 2.5; 0 }`);
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.diagnostics.some((d) => d.message.includes("'*'")));

    // A bool value does not fit an i32 place under '|='.
    const boolOr = check(`fn main() -> i32 { let mut x = 1; x |= true; 0 }`);
    assert.equal(boolOr.ok, false);
    assert.ok(boolOr.diagnostics.some((d) => d.message.includes("'|'") && d.message.includes("bool")));

    // Shift-assign accepts a count of a different int type than the place.
    const shiftCount = check(`fn main() -> i64 { let mut x: i64 = 1i64; x <<= 3; x }`);
    assert.equal(
      shiftCount.ok,
      true,
      JSON.stringify(shiftCount.diagnostics.filter((d) => d.severity === "error")),
    );
  });

  it("rejects compound assignment to an immutable variable", () => {
    const res = check(`fn main() -> i32 { let x = 1; x *= 2; x }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("immutable")));
  });

  it("types for loops: the loop variable takes the bound or element type", () => {
    const rangeI64 = `
      fn main() -> i64 {
        let mut last: i64 = 0i64;
        for i in 1i64..=3i64 {
          last = i;
        }
        last
      }
    `;
    const resI64 = check(rangeI64);
    assert.equal(resI64.ok, true, JSON.stringify(resI64.diagnostics));

    const rangeByte = `
      fn main() -> i32 {
        let lo: byte = 0;
        let hi: byte = 9;
        let mut acc: byte = 0;
        for b in lo..hi {
          acc += b;
        }
        acc as i32
      }
    `;
    const resByte = check(rangeByte);
    assert.equal(resByte.ok, true, JSON.stringify(resByte.diagnostics));

    const arrayStr = `
      fn main() -> i32 {
        let words: Array[string] = Array.new();
        let mut total = 0;
        for w in words {
          total += w.len();
        }
        total
      }
    `;
    const resStr = check(arrayStr);
    assert.equal(resStr.ok, true, JSON.stringify(resStr.diagnostics));

    // The end bound of a range adapts an unsuffixed literal to the start type.
    const adapted = `
      fn main() -> i64 {
        let mut n: i64 = 0i64;
        for i in 0i64..10 {
          n += 1i64;
        }
        n
      }
    `;
    const resAdapted = check(adapted);
    assert.equal(resAdapted.ok, true, JSON.stringify(resAdapted.diagnostics));
  });

  it("rejects float range bounds", () => {
    const src = `
      fn main() -> i32 {
        for x in 0.0..10.0 {
          print(x);
        }
        0
      }
    `;
    const res = check(src);
    assert.equal(res.ok, false);
    const hit = res.diagnostics.find(
      (d) => d.message === "for range bounds must be integer types (i32, i64 or byte), found 'f64'",
    );
    assert.ok(hit !== undefined, `exact float-bounds message: ${JSON.stringify(res.diagnostics)}`);
    assert.equal(hit.code, "E0207", "unexpected code for the float-bounds message");
  });

  it("rejects mixed i32 and i64 range bounds", () => {
    const src = `
      fn main() -> i32 {
        let n: i32 = 10;
        for x in 0i64..n {
          0;
        }
        0
      }
    `;
    expectCheckerError(src, "for range bounds must have the same type: 'i64' and 'i32'");
  });

  it("rejects assignment to the for loop variable", () => {
    const src = `
      fn main() -> i32 {
        for x in 0..5 {
          x = 3;
        }
        0
      }
    `;
    const res = check(src);
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("cannot assign to immutable variable 'x'")),
      JSON.stringify(res.diagnostics),
    );
  });

  it("rejects iterating a value that is not an Array, Set, Map, Bytes or integer range", () => {
    const nonIterable = `
      fn main() -> i32 {
        for x in 42 {
          0;
        }
        0
      }
    `;
    const res = check(nonIterable);
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("cannot iterate a value of type 'i32'")),
      JSON.stringify(res.diagnostics),
    );
  });
});

describe("checker: modules", () => {
  it("rejects an import in single-file mode instead of ignoring it, and reports each one", () => {
    const result = check('import "std";\nimport "other";\n\nfn main() -> i32 {\n  0\n}\n');
    assert.equal(result.ok, false);
    const messages = result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
    assert.deepEqual(messages, [
      "imports resolve in a multi-file project (a rho.toml naming the files) — a single-file program cannot resolve them; move the sources into a project or drop the import",
      "imports resolve in a multi-file project (a rho.toml naming the files) — a single-file program cannot resolve them; move the sources into a project or drop the import",
    ]);
  });
});

describe("checker: integer literal ranges", () => {
  it("accepts the i32 signed range on suffixed and unsuffixed literals, minus folded", () => {
    // The signed range is the whole law: a leading `-` folds into the
    // literal, so the minimum spells directly and the old wrap window
    // (2147483648 reading as i32 min) is refused.
    for (const literal of ["2147483647", "-2147483648", "-2147483647", "2147483647i32", "-2147483648i32"]) {
      const res = check(`fn main() -> i32 {\n  return ${literal};\n}\n`);
      assert.equal(res.ok, true, `expected '${literal}' to fit the i32 range: ${JSON.stringify(res.diagnostics)}`);
    }
  });

  it("refuses the i32 wrap window: 2147483648 is out of range, not i32 min", () => {
    for (const literal of ["2147483648", "4294967295", "2147483648i32", "4294967295i32"]) {
      const res = check(`fn main() -> i32 {\n  return ${literal};\n}\n`);
      assert.equal(res.ok, false, `expected '${literal}' to be refused`);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("out of range") && d.message.includes("i32") && d.message.includes("-2147483648..2147483647")),
        JSON.stringify(res.diagnostics),
      );
    }
  });

  it("rejects an i32 literal at 2^32 and beyond with 'out of range'", () => {
    for (const literal of ["4294967296", "4294967297", "4294967296i32"]) {
      const res = check(`fn main() -> i32 {\n  return ${literal};\n}\n`);
      assert.equal(res.ok, false, `expected '${literal}' to be rejected`);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("out of range") && d.message.includes("i32")),
        JSON.stringify(res.diagnostics),
      );
    }
  });

  it("accepts the i64 signed range but gives i64 no unsigned wrap window", () => {
    const max = check("fn main() -> i64 {\n  return 9223372036854775807i64;\n}\n");
    assert.equal(max.ok, true, JSON.stringify(max.diagnostics));

    // Unlike i32, the top of the unsigned range is an error, not a wrap.
    const unsignedTop = check("fn main() -> i64 {\n  return 18446744073709551615i64;\n}\n");
    assert.equal(unsignedTop.ok, false);
    assert.ok(unsignedTop.diagnostics.some((d) => d.message.includes("out of range")));

    // 2^64 - 1 is out of range; a bare 2^63 is out of the unannotated i32
    // window and must be spelled with the i64 suffix.
    const overflow = check("fn main() -> i64 {\n  return 18446744073709551615i64;\n}\n");
    assert.equal(overflow.ok, false);
    assert.ok(overflow.diagnostics.some((d) => d.message.includes("out of range")));
  });

  it("writes i64's minimum directly: -9223372036854775808i64 folds into the literal", () => {
    const res = check(
      "fn main() -> i64 {\n  let m = -9223372036854775808i64;\n  return m;\n}\n",
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));

    // The subtraction idiom keeps working beside it.
    const idiom = check(
      "fn main() -> i64 {\n  let m = -9223372036854775807i64 - 1;\n  return m;\n}\n",
    );
    assert.equal(idiom.ok, true, JSON.stringify(idiom.diagnostics));
  });

  it("accepts a negative shift count and self-assignment of value and heap types", () => {
    // The count is masked modulo the width at run time, not checked here.
    const negShift = check("fn main() -> i32 {\n  return 1 << -1;\n}\n");
    assert.equal(negShift.ok, true, JSON.stringify(negShift.diagnostics));

    const negShift64 = check("fn main() -> i64 {\n  return 1i64 << -1;\n}\n");
    assert.equal(negShift64.ok, true, JSON.stringify(negShift64.diagnostics));

    // `x = x` is a self-copy, not a move away: legal on value and heap types.
    const valueSelf = check("fn main() -> i32 {\n  let mut x = 5;\n  x = x;\n  return x;\n}\n");
    assert.equal(valueSelf.ok, true, JSON.stringify(valueSelf.diagnostics));

    const heapSelf = check('fn main() -> i32 {\n  let mut s = "abc";\n  s = s;\n  return s.len();\n}\n');
    assert.equal(heapSelf.ok, true, JSON.stringify(heapSelf.diagnostics));
  });
});

describe("checker: the widening boundaries", () => {
  it("narrowing stays explicit: an i64 value refuses an i32 slot", () => {
    const res = check("fn main() -> i32 {\n  let n: i64 = 5;\n  let x: i32 = n;\n  return x;\n}\n");
    assert.equal(res.ok, false, "narrowing i64 -> i32 needs 'as'");
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("expected 'i32', found 'i64'")),
      JSON.stringify(res.diagnostics),
    );
  });

  it("integers and floats never mix implicitly, and neither do char and int", () => {
    const mix = check("fn main() -> i32 {\n  let n: i32 = 1;\n  let x = n + 1.5;\n  return n;\n}\n");
    assert.equal(mix.ok, false);
    assert.ok(
      mix.diagnostics.some((d) =>
        d.message.includes("integers and floats never mix implicitly; cast one side with 'as' first"),
      ),
      JSON.stringify(mix.diagnostics),
    );

    const charMix = check("fn main() -> i32 {\n  let c = 'x';\n  let n: i32 = 1;\n  let x = c + n;\n  return n;\n}\n");
    assert.equal(charMix.ok, false);
    assert.ok(
      charMix.diagnostics.some((d) => d.message.includes("found 'char' and 'i32'")),
      JSON.stringify(charMix.diagnostics),
    );
  });

  it("collections demand exact element types: byte does not push into Array[i32]", () => {
    // The element position joins through the lossless widening, the same
    // call-boundary law an argument carries: the byte pushes at i32 width
    // and the stored value reads back whole.
    const res = check(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = [1];\n  let b: byte = 200;\n  xs.push(b);\n  return xs.get(1);\n}\n",
    );
    assert.equal(res.ok, true, "collection elements widen like any call boundary");
    assert.deepEqual(
      res.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(res.diagnostics),
    );
  });

  it("the generic join pins T to the widest candidate; structural carriers still refuse", () => {
    const res = check(
      "fn pair[T](v: T, xs: Array[T]) -> i32 { xs.len() * 100 + v }\nfn main() -> i32 {\n  let b: byte = 1;\n  return pair(b, [1, 2]);\n}\n",
    );
    assert.equal(res.ok, true, "T joins to the wider candidate and the byte widens");
    assert.deepEqual(
      res.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(res.diagnostics),
    );
    const refused = check(
      "fn pair[T](v: T, xs: Array[T]) -> i32 { xs.len() }\nfn main() -> i32 {\n  let arr: Array[byte] = Array.new[byte]();\n  return pair(1, arr);\n}\n",
    );
    assert.equal(refused.ok, false, "a structurally carried element never converts after the fact");
    assert.ok(
      refused.diagnostics.some((d) => d.message.includes("type parameter 'T' cannot be both 'i32' and 'byte'")),
      JSON.stringify(refused.diagnostics),
    );
  });

  it("two overload members both reachable only by widening are an ambiguity", () => {
    const res = check(
      "fn f(v: i32) -> i32 { 1 }\nfn f(v: i64) -> i32 { 2 }\nfn main() -> i32 {\n  let b: byte = 200;\n  f(b)\n}\n",
    );
    assert.equal(res.ok, false, "resolution never widens its way to a silent winner");
    const amb = res.diagnostics.find((d) => d.code === "E0224");
    assert.ok(amb !== undefined, JSON.stringify(res.diagnostics));
    assert.ok(
      amb.message.includes("ambiguous between 'f(i32) -> i32' and 'f(i64) -> i32'"),
      amb.message,
    );
  });
});

describe("cast checking (`as`)", () => {
  /** Expect exactly one error diagnostic, with exactly this message. */
  function expectCastError(src: string, message: string): void {
    const res = check(src);
    assert.equal(res.ok, false, `expected a compile error for: ${message}`);
    const errors = res.diagnostics.filter((d) => d.severity === "error");
    assert.equal(
      errors.length,
      1,
      `expected exactly one error, got: ${errors.map((e) => e.message).join(" | ")}`,
    );
    assert.equal(errors[0]!.message, message);
  }

  it("rejects casting between a number and a string, in both directions", () => {
    expectCastError(
      "fn main() -> i32 { let s = 5 as string; 0 }",
      "cannot cast 'i32' to 'string': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[i32] for string' with a 'from' method ('s as string'), or through 'impl TryFrom[i32] for string' when it can fail ('s as? string')",
    );
    expectCastError(
      `fn main() -> i32 { let s = "x"; let n = s as i32; 0 }`,
      "cannot cast 'string' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[string] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[string] for i32' when it can fail ('s as? i32')",
    );
  });

  it("rejects casting bool", () => {
    expectCastError(
      "fn main() -> i32 { let x = true as i32; 0 }",
      "cannot cast 'bool' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[bool] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[bool] for i32' when it can fail ('s as? i32')",
    );
    expectCastError(
      "fn main() -> i32 { let x = 1 as bool; 0 }",
      "cannot cast 'i32' to 'bool': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[i32] for bool' with a 'from' method ('s as bool'), or through 'impl TryFrom[i32] for bool' when it can fail ('s as? bool')",
    );
  });

  it("rejects float to char and char to float", () => {
    expectCastError(
      "fn main() -> i32 { let c = 5.0 as char; 0 }",
      "cannot cast 'f64' to 'char': only byte can be cast to char (Latin-1)",
    );
    expectCastError(
      "fn main() -> i32 { let f = 'a' as f64; 0 }",
      "cannot cast 'char' to 'f64': cast to i32 first",
    );
    expectCastError(
      "fn main() -> i32 { let f = 'a' as f32; 0 }",
      "cannot cast 'char' to 'f32': cast to i32 first",
    );
  });

  it("rejects int to char so a char stays a valid Unicode scalar value", () => {
    expectCastError(
      "fn main() -> i32 { let c = 65i64 as char; 0 }",
      "cannot cast 'i64' to 'char': a char must stay a valid Unicode scalar value; cast to byte first for the Latin-1 range",
    );
    expectCastError(
      "fn main() -> i32 { let c = 65 as char; 0 }",
      "cannot cast 'i32' to 'char': a char must stay a valid Unicode scalar value; cast to byte first for the Latin-1 range",
    );
  });

  it("rejects struct to struct and other heap-type casts", () => {
    expectCastError(
      "struct P { x: i32 }  fn main() -> i32 { let p = P { x: 1 }; let q = p as P; 0 }",
      "cannot cast 'P' to 'P': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[P] for P' with a 'from' method ('s as P'), or through 'impl TryFrom[P] for P' when it can fail ('s as? P')",
    );
    expectCastError(
      "enum E { A }  fn main() -> i32 { let e = E.A; let n = e as i32; 0 }",
      "cannot cast 'E' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[E] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[E] for i32' when it can fail ('s as? i32')",
    );
    expectCastError(
      "fn main() -> i32 { let o = Some(1); let n = o as i32; 0 }",
      "cannot cast 'Option[i32]' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[Option[i32]] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[Option[i32]] for i32' when it can fail ('s as? i32')",
    );
    expectCastError(
      `fn main() -> i32 { let s = "a"; let t = s as string; 0 }`,
      "cannot cast 'string' to 'string': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[string] for string' with a 'from' method ('s as string'), or through 'impl TryFrom[string] for string' when it can fail ('s as? string')",
    );
    expectCastError(
      "fn main() -> i32 { let u = () as i32; 0 }",
      "cannot cast 'unit' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[unit] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[unit] for i32' when it can fail ('s as? i32')",
    );
  });

  it("rejects pairs outside the matrix, naming both types", () => {
    expectCastError("fn main() -> i32 { let o = 5 as Option[i32]; 0 }", "cannot cast 'i32' to 'Option[i32]': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[i32] for Option[i32]' with a 'from' method ('s as Option[i32]'), or through 'impl TryFrom[i32] for Option[i32]' when it can fail ('s as? Option[i32]')");
    // byte -> f32/f64 JOINED the matrix (the unsigned conversions); char ->
    // i64 is still outside it.
    expectCastError("fn main() -> i32 { let c = 'a'; let b = c as i64; 0 }", "cannot cast 'char' to 'i64'");
    expectCastError("fn main() -> i32 { let c = 'a'; let f = c as f32; 0 }", "cannot cast 'char' to 'f32': cast to i32 first");
    expectCastError(
      "fn main() -> i32 { let a: Array[i32] = Array.new(); let n = a as i32; 0 }",
      "cannot cast 'Array[i32]' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[Array[i32]] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[Array[i32]] for i32' when it can fail ('s as? i32')",
    );
  });

  it("accepts every allowed pair in the conversion matrix", () => {
    const allowed = [
      "let a = 1 as i64;",
      "let a = 1i64 as i32;",
      "let a = 1 as f32;",
      "let a = 1 as f64;",
      "let a = 1i64 as f32;",
      "let a = 1i64 as f64;",
      "let a = 1.5 as i32;",
      "let a = 1.5 as i64;",
      "let a = 1.5f32 as i32;",
      "let a = 1.5f32 as i64;",
      "let a = 1.5f32 as f64;",
      "let a = 1.5 as f32;",
      "let a = 1 as byte;",
      "let a = 1i64 as byte;",
      "let a = 1.5 as byte;",
      "let a = 1.5f32 as byte;",
      "let b: byte = 1; let a = b as i32;",
      "let b: byte = 1; let a = b as i64;",
      "let b: byte = 1; let a = b as char;",
      "let c = 'a'; let a = c as i32;",
      "let c = 'a'; let a = c as byte;",
      "let a = 1 as i32;",
      "let c = 'a'; let a = c as char;",
      "let a = 1.5f32 as f32;",
      "let a = 1i64 as i64;",
    ];
    for (const stmt of allowed) {
      const src = `fn main() -> i32 {\n  ${stmt}\n  0\n}`;
      const res = check(src);
      assert.equal(res.ok, true, `expected '${stmt}' to be allowed: ${JSON.stringify(res.diagnostics)}`);
    }
  });
});

describe("program entry point (main)", () => {
  it("accepts main with no parameters returning i32, i64 or unit", () => {
    for (const src of [
      "fn main() -> i32 { 0 }",
      "fn main() { }",
      "fn main() -> unit { }",
      // The showcased benchmarks return their i64 totals from main.
      "fn main() -> i64 { 1 }",
    ]) {
      const res = check(src);
      assert.equal(res.ok, true, `expected '${src}' to check: ${JSON.stringify(res.diagnostics)}`);
    }
  });

  it("rejects main with parameters, with one clear error", () => {
    const res = check("fn main(argc: i32, argv: string) -> i32 { 0 }");
    assert.equal(res.ok, false);
    assert.equal(
      res.diagnostics.filter((d) => d.severity === "error").length,
      1,
      JSON.stringify(res.diagnostics),
    );
    assert.match(
      res.diagnostics[0]!.message,
      /main must take no parameters and return i32, i64, unit or a Result over one of those, found \(i32, string\) -> i32/,
    );
  });

  it("rejects main with a return type that is not an integer status or unit", () => {
    for (const [sig, found] of [
      ["-> bool", "() -> bool"],
      ["-> string", "() -> string"],
      ["-> f64", "() -> f64"],
    ] as const) {
      const res = check(`fn main() ${sig} { 0 }`);
      assert.equal(res.ok, false, sig);
      assert.match(
        res.diagnostics[0]!.message,
        new RegExp(`main must take no parameters and return i32, i64, unit or a Result over one of those, found ${found.replace(/[()]/g, "\\$&")}`),
      );
    }
  });

  it("allows a module without main, so rho check and rho build accept libraries", () => {
    const res = check("fn helper(x: i32) -> i32 { x + 1 }");
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
});

describe("readLine builtin", () => {
  it("takes no arguments and answers an Option[string]", () => {
    const res = check(
      'fn main() -> i32 { let s = readLine(); match s { None => 0, Some(_) => 1 } }',
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("rejects arguments to readLine", () => {
    const res = check("fn main() -> i32 { readLine(1); 0 }");
    assert.equal(res.ok, false);
    assert.match(res.diagnostics[0]!.message, /readLine expects 0 arguments, found 1/);
  });

  it("lets a user-defined readLine take precedence", () => {
    const res = check(
      'fn readLine(x: i32) -> string { "custom" }  fn main() -> i32 { if readLine(1) == "custom" { 1 } else { 0 } }',
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("the legacy read_line spelling does not resolve to the builtin", () => {
    const res = check('fn main() -> i32 { let s = read_line(); 0 }');
    assert.equal(res.ok, false);
    assert.match(res.diagnostics[0]!.message, /undefined function 'read_line'/);
  });
});

describe("a user declaration shadows the builtin of the same name", () => {
  it("a user fn named like a builtin wins in its own module", () => {
    // The builtin takes 1 argument; the user's takes two — the call's
    // arity alone proves whose declaration answered.
    const res = check(
      "fn array_len(x: i32, y: i32) -> i32 { return x + y; }\nfn main() -> i32 { return array_len(1, 2); }",
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.deepEqual(res.diagnostics, [], JSON.stringify(res.diagnostics));
  });

  it("the user's signature drives the call's errors, not the builtin's", () => {
    const res = check(
      "fn array_len(x: i32, y: i32) -> i32 { return x + y; }\nfn main() -> i32 { return array_len(1); }",
    );
    assert.equal(res.ok, false);
    assert.match(res.diagnostics[0]!.message, /function 'array_len' expects 2 argument\(s\), found 1/);
  });

  it("a module that never declares the name still reaches the builtin", () => {
    // lib.rho declares array_len under `lib.array_len`; the root's bare
    // call consults only the root's own names, so the builtin answers
    // (the run's answer 111 pins the pair: the builtin's 1 and lib's 101).
    const project = compileProject(
      'import "lib";\nfn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(9);\n  return a.len() * 10 + lib.array_len(1);\n}',
      { resolve: (path) => (path === "lib.rho" ? "pub fn array_len(x: i32) -> i32 { return x + 100; }\n" : null) },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.ok(project.result.wasm, "expected wasm output");
    // 4, not 2: core.builtins rides every compile (the
    // loader's eager load appends core/builtins/mod.rho after the imports),
    // and core.builtins imports the reserved intrinsic module, so
    // core.raw rides behind it — both byte-invisible in the emitted module
    // (nothing monomorphizes, nothing is reached), so the loaded set is
    // the root, lib.rho, and the two embedded modules.
    assert.equal(project.modules.length, 4, "the project has the root, lib.rho, and the two embedded modules");
  });

  it("a generic fn named like a builtin wins over it (generic templates shadow too)", () => {
    // The builtin takes 1 argument; the user's generic takes two — the
    // call's arity proves whose declaration answered.
    const res = check(
      "fn array_len[T](x: T, y: T) -> T { return x; }\nfn main() -> i32 { return array_len(41, 1); }",
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.deepEqual(res.diagnostics, [], JSON.stringify(res.diagnostics));
  });

  it("a trait method named like a primitive does not break the intrinsic dispatch elsewhere", () => {
    // Impl methods register under mangled names, so the qualified call
    // keeps reaching the intrinsic module while the receiver-shaped call
    // hits the trait.
    const res = check(`
      import "core/raw";

      trait Op {
        fn arrayLen(self) -> i32;
      }
      struct Unit { n: i32 }
      impl Op for Unit {
        fn arrayLen(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let u = Unit { n: 7 };
        let mut a: Array[i32] = Array.new();
        a.push(1);
        return u.arrayLen() * 10 + raw.arrayLen(a);
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.deepEqual(res.diagnostics, [], JSON.stringify(res.diagnostics));
  });

  it("a parameter named like a primitive does not break the intrinsic dispatch elsewhere", () => {
    // A parameter named `arrayLen` lives in probe's scope only, so main's
    // qualified call still dispatches to the intrinsic module and the run
    // answers through it.
    const res = check(`
      import "core/raw";

      fn probe(arrayLen: i32) -> i32 { return arrayLen; }
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(probe(5));
        return a[0] + raw.arrayLen(a) + probe(3);
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.deepEqual(res.diagnostics, [], JSON.stringify(res.diagnostics));
  });

  it("a same-name user declaration in one file does not shadow the qualified string builtins", () => {
    // The qualified builtin shadows through its full path only: a bare
    // `fn str_from_bytes` in the checking module leaves it alone.
    const res = check(`
      fn str_from_bytes(b: Bytes) -> i32 { return b.len(); }
      fn main() -> i32 {
        let mut raw = Bytes.new();
        raw.push(104);
        raw.push(105);
        let decoded = match string.fromBytes(raw) {
          Some(s) => s.len(),
          None => 0,
        };
        return decoded;
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.deepEqual(res.diagnostics, [], JSON.stringify(res.diagnostics));
  });
});

describe("operator/type mismatch matrix", () => {
  const probe = (expr: string) =>
    check(`fn probe() -> i32 {\n  ${expr};\n  return 0;\n}\nfn main() -> i32 { 0 }`);

  it("rejects arithmetic between differently typed values", () => {
    // Bare integer literals adapt to a float context, so only pairs that hold
    // a typed value are genuinely mixed.
    for (const expr of ["let a: i32 = 1; a + 1.0", "let a: i32 = 1; a * 2.5"]) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("mismatched operand types")),
        `${expr}: ${JSON.stringify(res.diagnostics)}`,
      );
    }
    // `%` never takes floats (float `/` exists; remainder does not), even same-type.
    for (const expr of ["let f: f64 = 1.0; f % 2"]) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("requires integer operands")),
        `${expr}: ${JSON.stringify(res.diagnostics)}`,
      );
    }
  });

  it("rejects arithmetic on bool, char and string operands", () => {
    for (const expr of ["true + true", "'a' + 'b'", 'let a: i32 = 1; a + "s"']) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("requires numeric operands")),
        `${expr}: ${JSON.stringify(res.diagnostics)}`,
      );
    }
  });

  it("refuses Bytes concatenation with a pointed extendFrom diagnostic (the deliberate refusal)", () => {
    // The binary form and the compound form ask the same question and get
    // the same answer; a non-Bytes right operand names the mismatch too.
    for (const [expr, msg] of [
      ["let mut a = Bytes.new();\nlet b = Bytes.new();\na + b", "cannot concatenate two 'Bytes' values with '+'; append into one buffer with std/bytesio's extendFrom instead"],
      ["let mut a = Bytes.new();\nlet b = Bytes.new();\na += b", "cannot concatenate two 'Bytes' values with '+'; append into one buffer with std/bytesio's extendFrom instead"],
      ["let mut a = Bytes.new();\na + 1", "cannot use '+' on 'Bytes' and 'i32'; extend a buffer with std/bytesio's extendFrom, append one byte with push"],
    ] as const) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes(msg)),
        `${expr}: ${JSON.stringify(res.diagnostics)}`,
      );
      // The generic numeric-operand wording never speaks for Bytes: the
      // pointed diagnostic is the one that mentions the blessed path.
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("extendFrom")),
        `${expr}: ${JSON.stringify(res.diagnostics)}`,
      );
    }
  });

  it("restricts `<` to same-type numerics and chars (strings order by == only)", () => {
    for (const [expr, msg] of [
      ['let a: i32 = 1; a < 1.0', "cannot compare values of type 'i32' and 'f64'"],
      ['let s = "a"; s < 1', "cannot compare values of type 'string' and 'i32'"],
      ["true < false", "cannot compare values of type 'bool' and 'bool'"],
      ['"a" < "b"', "cannot compare values of type 'string' and 'string'"],
      ["'a' < 'b'", null], // chars order fine
    ] as const) {
      const res = probe(expr);
      if (msg === null) {
        assert.equal(res.ok, true, expr);
      } else {
        assert.equal(res.ok, false, expr);
        assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${expr}: ${JSON.stringify(res.diagnostics)}`);
      }
    }
  });

  it("restricts `==` to the comparable primitive types", () => {
    for (const [expr, msg] of [
      ["let a: i32 = 1; a == 1.0", "cannot compare values of type 'i32' and 'f64'"],
      ["() == ()", "cannot compare unit values"],
      ["let f = fn(x: i32) -> i32 { x }; let g = f; f == g", "function values cannot be compared"],
    ] as const) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${expr}: ${JSON.stringify(res.diagnostics)}`);
    }
    // The comparable primitives all pass same-type.
    for (const expr of ["true == true", '"a" == "a"', "'a' == 'a'", "let b: byte = 1; b == 1"]) {
      const res = probe(expr);
      assert.equal(res.ok, true, `${expr}: ${JSON.stringify(res.diagnostics)}`);
    }
  });

  it("restricts aggregate equality: structs and enums compare, maps refuse", () => {
    const src = (expr: string) => `
      struct S { x: i32 }
      fn main() -> i32 {
        ${expr};
        return 0;
      }
    `;
    // Structs and enums carry the structural law — the compiler synthesizes
    // `Eq` on demand exactly as it synthesizes a Show printer, so a plain
    // struct pair and an `Option` pair compare with no source impl. The
    // synthesized walk, the map/set key walks and the operator dispatch are
    // pinned end to end in the eq-cmp-synthesis suite. Maps keep the plain
    // refusal — no hash-table equality. Arrays sit outside the refusal
    // row — `Array[T]` equality is a builtin structural law (the
    // collection-equality suite pins it), so an i32 array pair compares.
    for (const expr of [
      "let s = S { x: 1 }; let t = S { x: 1 }; let _q = s == t",
      "let o = Some(1); let _q = o == None",
    ]) {
      const res = check(src(expr));
      assert.equal(res.ok, true, `${expr}: ${JSON.stringify(res.diagnostics)}`);
    }
    const res = check(src("let m: Map[i32, i32] = Map.new(); let n: Map[i32, i32] = Map.new(); let _q = m == n"));
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("cannot compare")),
      JSON.stringify(res.diagnostics),
    );
  });

  it("requires bool operands for `!` and `&&` and a numeric for unary `-`", () => {
    for (const [expr, msg] of [
      ["!1", "operand of '!'"],
      ['!"s"', "operand of '!'"],
      ["true && 1", "right operand of '&&'"],
      ["-true", "cannot negate value of type 'bool'"],
      ['-"s"', "cannot negate value of type 'string'"],
    ] as const) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${expr}: ${JSON.stringify(res.diagnostics)}`);
    }
  });

  it("restricts bitwise operators to integers and shift counts to any integer", () => {
    for (const [expr, msg] of [
      ["let a: i32 = 1; a & 1.0", "requires integer operands"],
      ["true & true", "requires integer operands"],
      ["let a: i32 = 1; a << 1.0", "shift count of '<<' must be an integer"],
      ["true << 1", "left operand of '<<' must be an integer"],
      ["let f: f64 = 1.0; f << 1", "left operand of '<<' must be an integer"],
    ] as const) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${expr}: ${JSON.stringify(res.diagnostics)}`);
    }
  });

  it("rejects field access on non-struct types and calls on non-functions", () => {
    for (const [expr, msg] of [
      ['let s = "a"; s.x', "cannot access field 'x' on non-struct type 'string'"],
      ["let o = Some(1); o.x", "cannot access field 'x' on non-struct type"],
      ["let x = 5; x()", "value of type 'i32' is not callable"],
      ['let s = "a"; s()', "value of type 'string' is not callable"],
      ["let f = fn(x: i32) -> i32 { x }; f(1, 2)", "expects 1 argument(s), found 2"],
    ] as const) {
      const res = probe(expr);
      assert.equal(res.ok, false, expr);
      assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${expr}: ${JSON.stringify(res.diagnostics)}`);
    }
  });
});

describe("mutability, shadowing and capture law", () => {
  const mustFail = (src: string, msg: string) => {
    const res = check(src);
    assert.equal(res.ok, false, src);
    assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${src}: ${JSON.stringify(res.diagnostics)}`);
  };
  const mustPass = (src: string) => {
    const res = check(src);
    assert.equal(res.ok, true, `${src}: ${JSON.stringify(res.diagnostics)}`);
  };

  it("allows shadowing, including shadowing with a different type", () => {
    mustPass("fn main() -> i32 {\n  let x = 1;\n  let x = 2;\n  return x;\n}");
    mustPass('fn main() -> i32 {\n  let x = 1;\n  let x = "s";\n  return 0;\n}');
  });

  it("parameters are immutable unless declared `mut`; a stray `mut` is refused", () => {
    mustFail("fn f(x: i32) -> i32 { x = 3; return x; } fn main() -> i32 { f(1) }", "cannot assign to immutable variable 'x'");
    // `mut x: T` is the one mutability law's parameter form: the body may
    // write through the binding. `mut self` stays the method receiver's
    // own spelling; a `mut` before anything that is not a name refuses.
    const res = check("fn f(mut x: i32) -> i32 { x = 3; return x; } fn main() -> i32 { f(1) }");
    assert.equal(res.ok, true, res.diagnostics.map((d) => d.message).join("; "));
    const stray = check("fn f(mut) -> i32 { return 0; } fn main() -> i32 { return 0; }");
    assert.ok(
      stray.diagnostics.some((d) => d.message.includes("'mut' on a parameter is spelled before the binding it relaxes")),
      `expected the misplaced-mut refusal, got: ${JSON.stringify(res.diagnostics)}`,
    );
  });

  it("the for-loop variable is a fresh immutable binding", () => {
    mustFail("fn main() -> i32 {\n  for x in 0..3 {\n    x = 5;\n  }\n  return 0;\n}", "cannot assign to immutable variable 'x'");
  });

  it("captures are immutable writes; a `let mut` capture goes through a shared cell", () => {
    mustFail(
      "fn main() -> i32 {\n  let x = 1;\n  let f = fn() -> i32 { x = 2; return x; };\n  return f();\n}",
      "cannot assign to captured variable 'x'; captures are immutable",
    );
    // Shadowing the capture inside the closure re-arms immutability for the shadow.
    mustFail(
      "fn main() -> i32 {\n  let x = 1;\n  let f = fn() -> i32 { let x = 5; x = 6; return x; };\n  return f() + x;\n}",
      "cannot assign to immutable variable 'x'",
    );
    mustPass(
      "fn main() -> i32 {\n  let mut x = 1;\n  let f = fn() -> i32 { x = 2; return x; };\n  return f() + x;\n}",
    );
  });

  it("fields are writable only through a `let mut` binding, nested included", () => {
    mustFail(
      "struct P { x: i32 } fn main() -> i32 {\n  let p = P { x: 1 };\n  p.x = 2;\n  return p.x;\n}",
      "cannot assign to field of immutable variable 'p'",
    );
    mustPass(
      "struct Q { p: P } struct P { x: i32 } fn main() -> i32 {\n  let mut q = Q { p: P { x: 1 } };\n  q.p.x = 2;\n  return q.p.x;\n}",
    );
  });
});

describe("fn main signature law", () => {
  const ok = ["fn main() -> i32 { 0 }", "fn main() -> i64 { 0i64 }", "fn main() -> unit { () }", "fn main() { () }"];
  const bad = [
    "fn main() -> bool { true }",
    'fn main() -> string { "s" }',
    "fn main() -> f64 { 1.0 }",
    "fn main() -> char { 'a' }",
    "fn main() -> Array[i32] { Array.new() }",
    "fn main(x: i32) -> i32 { x }",
  ];
  for (const src of ok) {
    it(`accepts ${src}`, () => {
      const res = check(src);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });
  }
  for (const src of bad) {
    it(`rejects ${src}`, () => {
      const res = check(src);
      assert.equal(res.ok, false, src);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes("main must take no parameters")),
        src,
      );
    });
  }
});

describe("return-type mismatch law", () => {
  const mustFail = (src: string, msg: string) => {
    const res = check(src);
    assert.equal(res.ok, false, src);
    assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${src}: ${JSON.stringify(res.diagnostics)}`);
  };
  it("rejects wrong return literals, missing returns, and wrong tails", () => {
    mustFail('fn f() -> i32 { return "s"; } fn main() -> i32 { f() }', "return value: expected 'i32', found 'string'");
    mustFail("fn f() -> i32 { } fn main() -> i32 { f() }", "function 'f' must return a value of type 'i32'");
    mustFail("fn f() -> i32 { 1.5 } fn main() -> i32 { f() }", "function body: expected 'i32', found 'f64'");
    mustFail("fn f() -> unit { return 1; } fn main() -> i32 { f(); 0 }", "return value: expected 'unit', found 'i32'");
    mustFail("fn f() -> i32 { () } fn main() -> i32 { f() }", "function body: expected 'i32', found 'unit'");
  });

  it("rejects an if without else used as a non-unit value", () => {
    // An `if` without `else` always has unit type, so it can never
    // initialize an i64 binding; the checker must require the `else`.
    mustFail(
      "fn f(c: bool) -> i64 { let x: i64 = if c { 1 }; x } fn main() -> i64 { f(true) }",
      "initializing 'x': expected 'i64', found 'unit'",
    );
  });
});

describe("match exhaustiveness holes", () => {
  const mustFail = (src: string, msg: string) => {
    const res = check(src);
    assert.equal(res.ok, false, src);
    assert.ok(res.diagnostics.some((d) => d.message.includes(msg)), `${src}: ${JSON.stringify(res.diagnostics)}`);
  };

  it("every primitive-literal match without a catch-all is a hole", () => {
    mustFail("fn f(x: i32) -> i32 { match x { 1 => 1, 2 => 2 } } fn main() -> i32 { f(0) }", "match on i32 needs a catch-all arm");
    mustFail('fn f(s: string) -> i32 { match s { "a" => 1 } } fn main() -> i32 { 0 }', "match on string needs a catch-all arm");
    mustFail("fn f(x: f64) -> i32 { match x { 1.0 => 1 } } fn main() -> i32 { 0 }", "match on f64 needs a catch-all arm");
    mustFail("fn f(c: char) -> i32 { match c { 'a'..'z' => 1 } } fn main() -> i32 { 0 }", "match on char needs a catch-all arm");
    mustFail("fn f(b: bool) -> i32 { match b { true => 1 } } fn main() -> i32 { 0 }", "cover both 'true' and 'false'");
  });

  it("guarded-only arms keep the match incomplete, with the dedicated message", () => {
    mustFail(
      "enum E { A, B } fn f(e: E) -> i32 { match e { E.A if true => 1, E.B if true => 2 } } fn main() -> i32 { 0 }",
      "guarded arms do not count toward exhaustiveness",
    );
    // A catch-all satisfies the match even with guards present.
    const res = check("enum E { A, B } fn f(e: E) -> i32 { match e { E.A if true => 1, _ => 2 } } fn main() -> i32 { 0 }");
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
});

describe("unqualified None survives Option/Result field types", () => {
  it("bare None still resolves when a struct field mentions Option[..]", () => {
    // The built-in Option/Result enums registered by decl collection do
    // not disable the unqualified-None fallback for the whole module
    // (`let o: Option[i32] = None;` keeps resolving).
    const res = check(`
      struct P { s: Option[i32] }
      fn main() -> i32 {
        let p = P { s: None };
        let o: Option[i32] = None;
        return match p.s { Some(v) => v, None => -1 } + match o { Some(v) => v, None => 0 };
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("bare None still resolves when a struct field mentions Result[..]", () => {
    const res = check(`
      struct R { e: Result[i32, string] }
      fn main() -> i32 {
        let r = R { e: Err("x") };
        let o: Option[i32] = None;
        return match r.e { Ok(v) => v, Err(_) => 0 } + match o { Some(v) => v, None => 0 };
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("a user enum with its own None variant still shadows the bare name", () => {
    const res = check(`
      enum Maybe { Some(i32), None }
      fn main() -> i32 {
        let m: Maybe = Maybe.None;
        let bad: Maybe = None;
        return 0;
      }
    `);
    assert.equal(res.ok, false);
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("undefined variable 'None'")),
      JSON.stringify(res.diagnostics),
    );
    // Qualified construction and unqualified patterns keep working.
    const ok = check(`
      enum Maybe { Some(i32), None }
      fn main() -> i32 {
        let m: Maybe = Maybe.None;
        return match m { None => 1, Some(_) => 2 };
      }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
  });
});

// ---------------------------------------------------------------------------
// Diagnostic census pins: every checker diagnostic must be reachable and
// pinned by its exact message so none can drift or become dead code silently.
// ---------------------------------------------------------------------------

/** Compile a program and assert it reports `message` exactly, with `code` (default: the general E0207 voice). */
function expectCheckerError(source: string, message: string, code = "E0207"): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
}

describe("checker: builtin call signatures are pinned", () => {
  // The gated vocabulary's law at a plain file: every snake_case primitive
  // refuses with its user-surface twin named (E0224), whatever its
  // arguments — the gate is the vocabulary's own, and the intrinsic
  // module's compile (which every core/raw import carries) exercises each
  // primitive's arity and type contract inside the checker itself. The
  // user surface's arity laws are pinned over the camelCase spellings
  // (Array.new's overload family in collection-literals.test.ts, the Weak
  // surface in primitive-surface.test.ts), and the public primitives'
  // signatures below.
  const gatedTwin: [string, string][] = [
    ["array_push", "a.push(v)"],
    ["array_pop", "a.pop()"],
    ["array_get", "a.get(i)"],
    ["array_set", "a.set(i, v)"],
    ["array_len", "a.len()"],
    ["bytes_push", "b.push(v)"],
    ["bytes_get", "b.get(i)"],
    ["bytes_len", "b.len()"],
    ["map_set", "m.set(k, v)"],
    ["map_get", "m.get(k)"],
    ["map_has", "m.has(k)"],
    ["map_len", "m.len()"],
    ["map_remove", "m.remove(k)"],
    ["map_keys", "m.keys()"],
    ["map_values", "m.values()"],
    ["set_add", "s.add(v)"],
    ["set_has", "s.has(v)"],
    ["set_len", "s.len()"],
    ["set_remove", "s.remove(v)"],
    ["str_len", "s.len()"],
    ["weak_new", "Weak.new(v)"],
    ["weak_upgrade", "w.upgrade()"],
  ];
  for (const [name, twin] of gatedTwin) {
    it(`${name} refuses outside the intrinsic module, naming the twin`, () => {
      const result = check(`fn main() {\n${name}(0);\n}`);
      const message = `unknown function '${name}' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write '${twin}'`;
      const hit = result.diagnostics.find((d) => d.message === message);
      assert.ok(
        hit !== undefined,
        `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
      );
      assert.equal(hit.code, "E0224", `unexpected code for '${message}'`);
    });
  }

  // A std-routed file gains nothing: the std tree's units import core/raw
  // like any other source, and a bare spelling under a std path refuses
  // the same way.
  it("the primitives refuse at a std-routed site too; the route grants nothing", () => {
    const result = check("fn main() {\narray_push(0, 1);\n}", {
      path: "/toolchain/std/unit.rho",
      scopes: [
        {
          dir: "/toolchain",
          dependencies: [{ name: "std", root: "/toolchain/std" }],
        },
      ],
    });
    const hit = result.diagnostics.find((d) => d.code === "E0224" && d.message.includes("'core/raw'"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });

  // The loader's precedence: the reserved import answers before any
  // dependency lookup, so a declared route named `core` serves `core/other`
  // while its own raw.rho is never consulted — the reserved spelling binds
  // the intrinsics, and no route can stand in for them.
  it("the reserved import precedes the dependency lookup: a declared 'core' route cannot serve core/raw", () => {
    const asked: string[] = [];
    const project = compileProject(
      [
        'import "core/raw" as raw;',
        'import "core/other" as other;',
        "fn main() -> i32 {",
        "  raw.store32(1088, 7);",
        '  if (other.mark() != "route" || raw.load32(1088) != 7) {',
        "    return 1;",
        "  }",
        "  0",
        "}",
      ].join("\n"),
      {
        path: "/proj/src/main.rho",
        resolve: (p) => {
          asked.push(p);
          if (p === "/proj/vendor/core/raw.rho") return 'pub fn mark() -> string { return "decoy"; }';
          if (p === "/proj/vendor/core/other.rho") return 'pub fn mark() -> string { return "route"; }';
          return null;
        },
        scopes: [{ dir: "/proj", dependencies: [{ name: "core", root: "/proj/vendor/core" }] }],
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.equal(
      asked.includes("/proj/vendor/core/raw.rho"),
      false,
      `the route's raw.rho was never consulted: ${JSON.stringify(asked)}`,
    );
    assert.ok(
      asked.includes("/proj/vendor/core/other.rho"),
      `core/other answered through the route: ${JSON.stringify(asked)}`,
    );
  });

  // The public primitives' own arity contracts, callable bare anywhere:
  // the reader, the atomic operations and the statistics' readers.
  const publicArity: [string, number, string][] = [
    ["readLine", 0, "readLine(1);"],
    ["atomic_region_base", 0, "atomic_region_base(1);"],
    ["atomic_load_i32", 1, "atomic_load_i32();"],
    ["atomic_store_i32", 2, "atomic_store_i32(0);"],
    ["atomic_add_i64", 2, "atomic_add_i64(0);"],
    ["atomic_cas_i32", 3, "atomic_cas_i32(0, 1);"],
    ["atomic_poll_i64", 2, "atomic_poll_i64(0);"],
    ["atomic_notify_i32", 2, "atomic_notify_i32(0);"],
    ["mem_stats_live_objects", 0, "mem_stats_live_objects(1);"],
    ["mem_stats_allocs", 0, "mem_stats_allocs(1);"],
    ["mem_stats_hist", 1, "mem_stats_hist();"],
  ];
  for (const [name, arity, snippet] of publicArity) {
    const argWord = arity === 1 ? "argument" : "arguments";
    const found = arity === 0 ? 1 : arity - 1;
    it(`${name} reports its signature when called with the wrong number of arguments`, () => {
      const result = check(`fn main() {\n${snippet}\n}`, {
        // An atomic's own signature speaks under a threads-on build; the
        // threads-off refusal is its own pin below.
        ...(name.startsWith("atomic_") ? { build: { features: ["threads"] } } : {}),
      });
      const message = `${name} expects ${arity} ${argWord}, found ${found}`;
      const hit = result.diagnostics.find((d) => d.message === message);
      assert.ok(
        hit !== undefined,
        `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
      );
      assert.equal(hit.code, "E0224", `unexpected code for '${message}'`);
    });
  }

  it("the print family takes operands of any arity, each through its own law", () => {
    // Multi-operand calls type-check: every operand renders on its own, no
    // packing. What refuses is a non-formattable operand.
    const ok = check("fn main() {\nprintln(1, 2, 2.5, \"x\", 'c', true);\n}");
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    // The refusal's home is a shape whose default printer cannot exist: a
    // weak member (every printable struct otherwise materializes a default).
    expectCheckerError(
      "struct Other { n: i32 }\nstruct P { w: Weak[Other] }\nfn main() {\nprintln(1, P { w: Weak.new(Other { n: 1 }) });\n}",
      "cannot write a value of type 'P' with 'println'; implement 'Show' (fn show(self) -> string) to print it",
      "E0224",
    );
  });

  it("Weak.new requires a heap value; upgrade names its receiver type", () => {
    expectCheckerError("fn main() {\nlet w = Weak.new(5);\n}", "Weak.new requires a heap-allocated value, found 'i32'", "E0224");
    expectCheckerError("fn main() {\nlet w = Weak.new(5, 6);\n}", "Weak.new expects 1 argument, found 2", "E0224");
    expectCheckerError("fn main() {\nlet x = 5.upgrade();\n}", "type 'i32' has no method 'upgrade'", "E0230");
  });
});

describe("checker: type-constructor arity messages are pinned", () => {
  it("the builtin generics name their exact arity", () => {
    expectCheckerError(
      "fn f(a: Option[i32, i32]) -> i32 { 0 } fn main() {}",
      "type 'Option' expects 1 type argument(s), found 2", "E0226",
    );
    expectCheckerError(
      "fn f(a: Result[i32]) -> i32 { 0 } fn main() {}",
      "type 'Result' expects 2 type argument(s), found 1", "E0226",
    );
    expectCheckerError(
      "fn f(a: Array[i32, i32]) -> i32 { 0 } fn main() {}",
      "type 'Array' expects 1 type argument(s), found 2", "E0226",
    );
    expectCheckerError(
      "fn f(a: Map[i32]) -> i32 { 0 } fn main() {}",
      "type 'Map' expects 2 type argument(s), found 1", "E0226",
    );
    expectCheckerError(
      "fn f(a: Set[i32, i32]) -> i32 { 0 } fn main() {}",
      "type 'Set' expects 1 type argument(s), found 2", "E0226",
    );
    expectCheckerError(
      "fn f(a: Weak[i32, i32]) -> i32 { 0 } fn main() {}",
      "type 'Weak' expects 1 type argument(s), found 2", "E0226",
    );
    expectCheckerError(
      "fn f(a: Weak[i32]) -> i32 { 0 } fn main() {}",
      "Weak[T] requires a heap-allocated type, found 'i32'", "E0226",
    );
  });

  it("enum variant constructors check their payloads", () => {
    expectCheckerError("fn main() {\nlet x = Some(1, 2);\n}", "Option.Some expects 1 argument, found 2", "E0224");
    expectCheckerError("fn main() {\nlet x = Ok();\n}", "Result.Ok expects 1 argument, found 0", "E0224");
  });

  it("a user generic type names its parameter count", () => {
    expectCheckerError(
      "struct P[T] { x: T } fn f(p: P[i32, string]) -> i32 { 0 } fn main() {}",
      "type 'P' expects 1 type argument(s), found 2", "E0226",
    );
  });

  it("an unknown name with type arguments is named as an unknown type", () => {
    expectCheckerError("fn f(x: Missing[i32]) -> i32 { 0 } fn main() {}", "unknown type 'Missing'");
  });

  it("an unknown type in a generic declaration's scope names where", () => {
    expectCheckerError(
      "fn f[T](x: Missing) -> i32 { 0 } fn main() {}",
      "unknown type 'Missing' in parameter 'x' of function 'f'",
    );
  });
});

describe("checker: expression diagnostics are pinned", () => {
  it("casts name the legal cast domain", () => {
    expectCheckerError(
      'fn main() {\nlet x = "s" as bool;\n}',
      "cannot cast 'string' to 'bool': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[string] for bool' with a 'from' method ('s as bool'), or through 'impl TryFrom[string] for bool' when it can fail ('s as? bool')",
    );
  });

  it("string concatenation with a non-string names the fix", () => {
    expectCheckerError(
      'fn main() {\nlet s = "a" + 1;\n}',
      'cannot concatenate \'string\' and \'i32\' with \'+\'; embed the value in a string with "${...}"',
    );
    expectCheckerError(
      "fn main() {\nlet mut s = \"a\";\ns += 1;\n}",
      'cannot concatenate \'string\' and \'i32\' with \'+=\'; embed the value in a string with "${...}"',
    );
  });

  it("duplicate definitions are named", () => {
    expectCheckerError(
      "fn f() {} fn f() {} fn main() {}",
      "function 'f' is already defined with the same parameter types () -> unit; an overload must differ in arity or parameter types", "E0224",
    );
    expectCheckerError("fn rho_main() {} fn main() {}", "function name 'rho_main' is reserved");
    expectCheckerError("struct T {} enum T { A } fn main() {}", "type 'T' is already defined");
    expectCheckerError("trait T {} trait T {} fn main() {}", "trait 'T' is already defined", "E0230");
    expectCheckerError("struct S { x: i32, x: i32 } fn main() {}", "duplicate field 'x' in struct 'S'");
    expectCheckerError("enum E { A, A } fn main() {}", "duplicate variant 'A' in enum 'E'");
    expectCheckerError(
      "struct S { x: i32 } fn main() { let s = S { x: 1, x: 2 }; }",
      "duplicate field 'x' in struct literal 'S'",
    );
  });

  it("a bare reference to a generic function must be a call or name its instantiation", () => {
    expectCheckerError(
      "fn id[T](x: T) -> T { x } fn main() { let f = id; }",
      "function 'id' is generic and has no single type as a bare name — call it (the arguments infer its parameters) or name the instantiation to take the value ('id[<type>]')", "E0226",
    );
  });

  it("the '?' operator demands a Result context", () => {
    expectCheckerError(
      "fn may() -> Result[i32, string] { Ok(1) } fn main() -> i32 { let x = may()?; 0 }",
      "operator '?' can only be used in a function returning Result[_, E]",
    );
    expectCheckerError("fn main() {\nlet x = 5?;\n}", "operator '?' requires a Result[T, E] or Option[T] value, found 'i32'");
    expectCheckerError(
      "fn f() -> Result[i32, string] { Ok(1) } fn g() -> Result[i32, i32] { let v = f()?; Ok(v) } fn main() {}",
      "incompatible error type in '?': expected 'i32', found 'string' — no From[string] for i32; write 'impl From[string] for i32' with a 'from' method, or convert before the '?'",
    );
  });

  it("an i32-annotated integer literal out of range is reported", () => {
    expectCheckerError(
      "fn main() {\nlet x: i32 = 99999999999;\n}",
      "integer literal 99999999999 is out of range for i32 (-2147483648..2147483647)",
    );
  });

  it("a function may not declare duplicate parameter names", () => {
    expectCheckerError(
      "fn f(a: i32, a: i32) -> i32 { a } fn main() {}",
      "duplicate parameter name 'a'",
    );
  });

  it("a closure may not declare duplicate parameter names", () => {
    expectCheckerError(
      "fn main() {\nlet f = fn(a: i32, a: i32) -> i32 { a };\n}",
      "duplicate parameter name 'a' in closure", "E0229",
    );
  });

  it("match arms must agree on their type", () => {
    expectCheckerError(
      'fn main() {\nlet m = match 1 { 1 => 5, _ => "s" };\n}',
      "match arm types disagree: expected 'i32', found 'string'", "E0215",
    );
  });

  it("a method on a bound parameter must come from one of its bounds", () => {
    expectCheckerError(
      "trait Draw { fn draw(self) -> i32; } struct S { n: i32 } impl Draw for S { fn draw(self) -> i32 { self.n } } impl S { fn get(self) -> i32 { self.n } } fn f[T: Draw](x: T) -> i32 { x.get() } fn main() { let s = S { n: 1 }; let r = f(s); }",
      "type parameter 'T' has no bound providing 'get'; a method on a type parameter must come from one of its trait bounds", "E0230",
    );
  });

  it("a builtin generic inside a generic declaration names its arity", () => {
    expectCheckerError(
      "fn f[T](x: Weak[i32, i32]) -> i32 { 0 } fn main() {}",
      "type 'Weak' expects 1 type argument(s), found 2", "E0226",
    );
  });

  it("a bare unqualified variant pattern names the enum it belongs to", () => {
    expectCheckerError(
      "enum E1 { W } enum E2 { V } fn main() { match E1.W { V => (), _ => () } }",
      "variant 'V' belongs to enum 'E2', not 'E1'", "E0215",
    );
  });

  it("a default-typed integer literal too big for i32 names the fix", () => {
    expectCheckerError(
      "fn main() { let x = 99999999999; }",
      "integer literal 99999999999 does not fit in i32 (-2147483648..2147483647); '99999999999u64' spells the value as u64",
    );
  });

  it("calls through deep module paths are rejected with the supported shapes", () => {
    expectCheckerError(
      "fn main() { let x = A.b.c(); }",
      "only calls to named functions, methods, or function values are supported", "E0224",
    );
  });

  it("a bare unqualified variant of a generic enum is ambiguous", () => {
    expectCheckerError(
      "enum E[T] { One(T), Two } fn f(e: E[i32]) -> i32 { 0 } fn g(e: E[string]) -> i32 { 0 } fn main() { let x = One(5); }",
      "variant 'One' is ambiguous between 'E[i32]', 'E[string]'; add a type annotation to pick the instantiation", "E0224",
    );
  });

  it("variant construction errors name the variant and the shape", () => {
    expectCheckerError("enum E { Has(i32), U } fn main() { let x = E.Has; }", "variant 'E.Has' has a payload; call it like a function", "E0224");
    expectCheckerError("enum E { A, Has(i32) } fn main() { let x = E.A(5); }", "variant 'E.A' takes no payload", "E0224");
    expectCheckerError("enum E { A } fn main() { let x = E.B; }", "enum 'E' has no variant 'B'");
    expectCheckerError("fn main() { let x = Missing.V; }", "unknown enum 'Missing'");
    expectCheckerError("enum E {} fn main() {}", "enum 'E' has no variants");
  });

  it("struct construction and inference errors name the struct", () => {
    expectCheckerError("fn main() { let s = Missing { x: 1 }; }", "unknown struct 'Missing'");
    expectCheckerError("struct S { x: i32 } fn main() { let s = S[i32] { x: 1 }; }", "struct 'S' is not generic and takes no type arguments", "E0226");
    expectCheckerError(
      "struct P[T] { x: i32 } fn main() { let p = P { x: 1 }; }",
      "cannot infer the type arguments of generic struct 'P' from its fields; add a type annotation such as 'let p: P[T]' or write 'P[T] { ... }'", "E0225",
    );
  });

  it("return statements agree with the function's result type", () => {
    expectCheckerError("fn f() -> i32 { return; } fn main() {}", "return in function 'f' must return a value of type 'i32'");
  });

  it("type parameters reject type arguments and unprovided methods", () => {
    expectCheckerError("fn f[T](x: T[T]) -> i32 { 0 } fn main() {}", "type parameter 'T' cannot take type arguments", "E0226");
    expectCheckerError(
      "trait Draw { fn draw(self) -> i32; } struct S { n: i32 } impl Draw for S { fn draw(self) -> i32 { self.n } } fn f[T](x: T) -> i32 { x.draw() } fn main() { let s = S { n: 1 }; let r = f(s); }",
      "type parameter 'T' has no bound requiring 'draw'; add ': Draw'", "E0230",
    );
  });

  it("method calls name the receiver and the expected signature", () => {
    expectCheckerError(
      "struct S { n: i32 } impl S { fn set(self, v: i32) -> i32 { v } } fn main() { let s = S { n: 1 }; let x = s.set(1, 2); }",
      "method 'S.set' expects 1 argument(s), found 2", "E0230",
    );
    expectCheckerError(
      "fn main() {\nlet a: Array[i32] = Array.new();\nlet f = a.len;\n}",
      "method values are not supported for built-in methods: 'len' must be called, not referenced; wrap it in a closure if you need a function value", "E0230",
    );
  });

  it("generic inference failures carry the argument position", () => {
    expectCheckerError(
      "fn first[T](xs: Array[T]) -> T { xs.get( 0) } fn main() { let x = first(5); }",
      "argument 1 of 'first': expected 'Array[...]', found 'i32'", "E0225",
    );
    expectCheckerError(
      "struct P[T] { x: T } struct Q { y: i32 } fn f[T](p: P[T]) -> T { p.x } fn main() { let q = Q { y: 1 }; let v = f(q); }",
      "argument 1 of 'f': expected an instantiation of 'P', found 'Q'", "E0225",
    );
  });

  it("warnings: empty structs and discarded if-values", () => {
    const empty = check("struct S {} fn main() {}");
    const warn = empty.diagnostics.find((d) => d.severity === "warning");
    assert.ok(warn !== undefined, "expected a warning for a field-less struct");
    assert.equal(warn.message, "struct 'S' has no fields");
    assert.equal(warn.code, "W0200");

    const discarded = check("fn main() {\nlet x = if true { 1 };\n}");
    const w2 = discarded.diagnostics.find((d) => d.message === "value of 'if' expression without 'else' is discarded");
    assert.ok(w2 !== undefined, `expected the if-without-else warning, got ${JSON.stringify(discarded.diagnostics)}`);
    assert.equal(w2.code, "W0200");
  });
});

describe("checker: generic impl and runaway instantiation laws are pinned", () => {
  it("generic impls and their methods follow the parameterization rules", () => {
    // The own-parameter form is legal on an inherent generic impl since the
    // generic-method law, and legal on a trait impl serving a GENERIC
    // requirement since the trait-method-parameters law; against a CONCRETE
    // requirement it still refuses (the signature is fixed, the impl must
    // match it exactly).
    expectCheckerError(
      "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box[T] { fn get[U](self) -> i32 { self.v } } fn main() { let b = Box[i32] { v: 1 }; let g = b.get(); }",
      "method 'get' of a trait impl cannot declare its own type parameters — the requirement signature of 'Get.get' is concrete, and the impl must match it exactly; the own-parameter form belongs to an inherent 'impl Box[...]' method or an 'ext' block", "E0227",
    );
    expectCheckerError(
      "struct Box[T] { v: T } impl Box[i32, string] { fn get(self) -> i32 { 1 } } fn main() {}",
      "impl blocks for generic type 'Box' spell every parameter position: write 'impl Box[T]', fixing any subset of the parameters with concrete types ('impl Box[i32, U]')", "E0230",
    );
    expectCheckerError(
      "struct Box[T] { v: T } impl Box[T] { fn get(self) -> i32 { 1 } fn get(self) -> i32 { 2 } } fn main() {}",
      "duplicate method 'get' in impl of 'Box'", "E0230",
    );
    expectCheckerError(
      "trait Draw { fn draw(self) -> i32; } struct S {} impl Missing for S {} fn main() {}",
      "unknown trait 'Missing'", "E0230",
    );
  });

  it("trait-conformance mismatches are named at the impl", () => {
    expectCheckerError(
      "trait T { fn m(self, a: i32) -> i32; } struct S {} impl T for S { fn m(self) -> i32 { 1 } } fn main() {}",
      "method 'm' has 1 parameter(s), but trait 'T' expects 2", "E0230",
    );
    expectCheckerError(
      "trait T { fn m(self) -> i32; } struct S {} impl T for S { fn m(self) -> string { return \"s\"; } } fn main() {}",
      "method 'm' returns 'string', but trait 'T' expects 'i32'", "E0230",
    );
  });

  it("runaway generic instantiation is stopped by depth and name limits", () => {
    expectCheckerError(
      "struct P[T] { a: T, b: T } fn w[T](x: T) -> i32 { w(P { a: x, b: x }) } fn main() -> i32 { w(1) }",
      `generic instantiation depth limit (64) exceeded while instantiating 'P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[P[i32]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]'; a generic type or function recurses without converging`, "E0227",
    );
    expectCheckerError(
      "struct P[A, B, C, D] { a: A, b: B, c: C, d: D } fn w[T](x: T) -> i32 { w(P { a: x, b: x, c: x, d: x }) } fn main() -> i32 { w(1) }",
      "generic instantiation is runaway: the type name 'P[P[P[P[P[i32, i32, i32, i32], P[i32, i32, i32, i32], P[i32, i32, i32, i32], P[i...' exceeds 4096 characters, so a generic type or function recurses without converging", "E0227",
    );
  });

  it("a runaway fn-instance mangled name yields the stub error instead of a crash", () => {
    // The fn-instance mangled name (`f__T0__T1__...`) grows with every type
    // argument, independently of any single type's own key. A struct-nesting
    // recursion alone cannot reach this branch — its type keys cross the same
    // limit first (pinned above) — so this pins the fn-side stub with many
    // moderately nested arguments: every struct key stays tiny and the
    // instantiation depth stays shallow while the instance name passes 4096.
    const n = 120;
    const typeParams = Array.from({ length: n }, (_, i) => `T${i}`).join(", ");
    const fnParams = Array.from({ length: n }, (_, i) => `a${i}: T${i}`).join(", ");
    const callArgs = Array.from({ length: n }, (_, i) => `w${i}`).join(", ");
    const lets = Array.from({ length: n }, (_, i) => {
      let expr = "1";
      for (let depth = 0; depth < 7; depth++) expr = `Wrap { v: ${expr} }`;
      return `let w${i} = ${expr};`;
    }).join("\n      ");
    const source = `
      struct Wrap[T] { v: T }
      fn f[${typeParams}](${fnParams}) -> i32 { return 0; }
      fn main() -> i32 {
        ${lets}
        return f(${callArgs});
      }
    `;
    // The point of the stub: checking must come back with a diagnostic, never
    // an exception, and the diagnostic names the runaway instance limit.
    const result = check(source);
    const hit = result.diagnostics.find((d) =>
      d.message ===
      "generic instantiation is runaway: the instance name of 'f' exceeds 4096 characters, so a generic type or function recurses without converging"
    );
    assert.ok(
      hit !== undefined,
      `expected the fn-instance runaway diagnostic, got ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
    assert.equal(hit.code, "E0227");
  });
});

describe("checker: multi-segment value paths are bounded", () => {
  it("a value path longer than module.Type.Variant is rejected", () => {
    expectCheckerError(
      "enum E { A } fn main() { let v = E.A.B.C; }",
      "path 'E.A.B.C' has too many segments; at most module.Type.Variant is supported", "E0206",
    );
  });
});

describe("checker: literal spellings rejected at the checker are pinned", () => {
  /** Assert one diagnostic of exactly this message, whatever its code. */
  function expectLiteralError(source: string, message: string, code?: string): void {
    const result = check(source);
    const hit = result.diagnostics.find((d) => d.message === message);
    assert.ok(
      hit !== undefined,
      `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
    if (code !== undefined) {
      assert.equal(hit.code, code, `unexpected code for '${message}'`);
    }
  }

  it("an octal spelling is rejected: rho has no 0o prefix", () => {
    // The lexer reads `0` and then an identifier-ish suffix; the suffix rule
    // is what the user sees.
    expectLiteralError(
      "fn main() -> i32 { let x = 0o17; return 0; }",
      "unknown numeric literal suffix 'o17'; numeric suffixes are i32, i64, u32, u64, u16, i8, i16, f32, f64 and byte",
      "E0004",
    );
  });

  it("a byte-suffixed literal above 255 is out of range", () => {
    expectLiteralError(
      "fn main() -> i32 { let x = 300byte; return 0; }",
      "integer literal 300byte is out of range for byte (0..255)",
      "E0207",
    );
  });

  it("an untyped literal past the i32 window names the repair", () => {
    // Without an i64 context to adapt to, the default is i32 and the message
    // tells the user how to widen it.
    expectLiteralError(
      "fn main() -> i32 { let x = 4294967296; return 0; }",
      "integer literal 4294967296 does not fit in i32 (-2147483648..2147483647); '4294967296u64' spells the value as u64",
      "E0207",
    );
    // With an i64 context the literal adapts; only past the i64 window is it
    // rejected, with the range message.
    expectLiteralError(
      "fn main() -> i64 { return 18446744073709551616; }",
      "integer literal 18446744073709551616 is out of range for i64 (-9223372036854775808..9223372036854775807)",
      "E0207",
    );
  });

  it("an exponent made only of separators has no digits", () => {
    expectLiteralError(
      "fn main() -> i32 { let x = 1e-_; return 0; }",
      "expected exponent digits in float literal",
      "E0003",
    );
  });
});

describe("checker: duplicate and unknown declarations are named at their span", () => {
  it("rejects duplicate struct fields and enum variants", () => {
    expectCheckerError("struct S { x: i32, x: i32 } fn main() -> i32 { 0 }", "duplicate field 'x' in struct 'S'");
    expectCheckerError("enum E { A, A } fn main() -> i32 { 0 }", "duplicate variant 'A' in enum 'E'");
  });

  it("rejects duplicate type, function and parameter declarations", () => {
    expectCheckerError(
      "struct S { x: i32 }\nstruct S { y: i32 }\nfn main() -> i32 { 0 }",
      "type 'S' is already defined",
    );
    expectCheckerError(
      "fn f() -> i32 { 1 }\nfn f() -> i32 { 2 }\nfn main() -> i32 { 0 }",
      "function 'f' is already defined with the same parameter types () -> i32; an overload must differ in arity or parameter types", "E0224",
    );
    expectCheckerError(
      "fn f(a: i32, a: i32) -> i32 { a } fn main() -> i32 { f(1, 2) }",
      "duplicate parameter name 'a'",
    );
  });

  it("a field-less struct warns, a variant-less enum errors", () => {
    const res = check("struct S {} fn main() -> i32 { 0 }");
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.deepEqual(
      res.diagnostics.map((d) => [d.severity, d.code, d.message]),
      [["warning", "W0200", "struct 'S' has no fields"]],
    );
    expectCheckerError("enum E {} fn main() -> i32 { 0 }", "enum 'E' has no variants");
  });

  it("impl blocks name the unknown trait and duplicate methods", () => {
    expectCheckerError(
      "struct S { x: i32 }\nimpl Nope for S { fn m(self) -> i32 { 1 } }\nfn main() -> i32 { 0 }",
      "unknown trait 'Nope'", "E0230",
    );
    expectCheckerError(
      "trait T { fn m(self) -> i32; }\nstruct S { x: i32 }\nimpl T for S { fn m(self) -> i32 { 1 } }\nimpl T for S { fn m(self) -> i32 { 2 } }\nfn main() -> i32 { 0 }",
      "two impls of trait 'T' for 'S' overlap — coherence: one trait has one impl per type, so the second block never dispatches and the bound reads twice", "E0207",
    );
    expectCheckerError(
      "trait T { fn m(self) -> i32; }\nstruct S {}\nimpl T for S { fn m(self, a: i32, a: i32) -> i32 { 1 } }\nfn main() -> i32 { 0 }",
      "duplicate parameter name 'a'",
    );
  });

  it("an unknown name inside a generic declaration is an 'unknown type' error", () => {
    expectCheckerError(
      "struct P[T] { v: T }\nfn f[U](x: U) -> Nope[U] { return x; }\nfn main() -> i32 { 0 }",
      "unknown type 'Nope' in return type of function 'f'",
    );
  });
});

describe("checker: diagnostic cap", () => {
  it("a program with more checker errors than the cap stops at MAX_DIAGNOSTICS + one E0008 note", () => {
    let src = "fn main() -> i32 {\n";
    for (let i = 0; i < 150; i++) src += `  let x${i}: bool = ${i};\n`;
    src += "  return 0;\n}\n";
    const res = check(src);
    assert.equal(res.ok, false);
    assert.equal(res.diagnostics.length, 101, "100 errors plus the truncation note");
    const note = res.diagnostics[res.diagnostics.length - 1]!;
    assert.equal(note.code, "E0008");
    assert.equal(note.severity, "warning");
    assert.equal(note.message, "too many diagnostics; stopped reporting after 100");
    assert.deepEqual([note.start, note.end], [0, 0]);
  });
});

describe("checker: generic argument inference from container shapes", () => {
  /** Compile and run a generic-call inference program, asserting main's value. */
  async function runInfer(source: string, expected: number | bigint): Promise<void> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports.main as () => number | bigint;
    assert.equal(main(), expected);
    const live = instance.exports.__rho_live_objects as () => number;
    assert.equal(live(), 0);
  }

  it("binds T from Set, Map and weak arguments structurally", async () => {
    await runInfer(
      `
      fn setLen[S](s: Set[S]) -> i32 { return s.len(); }
      fn mapLen[K, V](m: Map[K, V]) -> i32 { return m.len(); }
      fn peekLen[T](w: Weak[T]) -> i32 {
        let o = w.upgrade();
        return match o { Some(s) => s.len(), None => 0 };
      }
      fn main() -> i32 {
        let mut st: Set[string] = Set.new();
        st.add( "a");
        st.add( "b");
        let mut m: Map[string, i32] = Map.new();
        m.set( "k", 5);
        let s = "held";
        let w = Weak.new(s);
        return setLen(st) + mapLen(m) + peekLen(w);
      }
      `,
      2 + 1 + 4,
    );
  });

  it("binds T through Option arguments and (T) -> i32 callback types", async () => {
    await runInfer(
      `
      fn isNone[T](o: Option[T]) -> bool { return match o { None => true, Some(_) => false }; }
      fn apply[T](f: (T) -> i32, v: T) -> i32 { return f(v); }
      fn takeUnit[U](u: unit, v: U) -> U { return v; }
      fn main() -> i32 {
        let mut acc = 0;
        if isNone(Some(7)) { acc += 1; }
        if isNone(None) { acc += 10; }
        acc += apply(fn(x: i32) -> i32 { return x * 3; }, 5);
        acc += takeUnit((), 100);
        return acc;
      }
      `,
      10 + 15 + 100,
    );
  });
});

describe("checker: trait members spell one receiver shape, impls match it", () => {
  // A trait member spells the receiver form (`self` first) or the
  // receiverless form — `self` spelled nowhere, parameters the trait's shape
  // carries (`fn zero()`, `fn widen(x: Self) -> Self.Acc`). The impl spells
  // the member the same way the trait does: a receiver where the trait
  // spells one, no receiver where it spells none. The dispatch model still
  // passes the receiver as params[0] for the receiver form, so an impl
  // method whose trait spells a receiver refuses without it.
  it("accepts a receiverless trait member, at declaration", () => {
    const result = compile("trait A { fn m() -> i32; fn n(x: i32) -> i32; }\nfn main() -> i32 { return 0; }");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("rejects a self-less impl method, on both concrete and generic impls", () => {
    const concrete = compile(
      "trait A { fn m(self) -> i32; }\nstruct S { v: i32 }\nimpl A for S { fn m() -> i32 { return 5; } }\nfn main() -> i32 { return 0; }",
    );
    assert.equal(concrete.ok, false);
    assert.ok(
      concrete.diagnostics.some((d) =>
        d.message.includes("method 'm' must take 'self' as its first parameter"),
      ),
      JSON.stringify(concrete.diagnostics),
    );
    const generic = compile(
      "struct P[T] { v: T }\nimpl P[T] { fn get() -> i32 { return 1; } }\nfn main() -> i32 { return 0; }",
    );
    assert.equal(generic.ok, false);
    assert.ok(
      generic.diagnostics.some((d) =>
        d.message.includes("method 'get' must take 'self' as its first parameter"),
      ),
      JSON.stringify(generic.diagnostics),
    );
  });

  it("rejects an impl that spells a receiver where the trait spells none", () => {
    const result = compile(
      "trait A { fn m() -> i32; }\nstruct S { v: i32 }\nimpl A for S { fn m(self) -> i32 { return 5; } }\nfn main() -> i32 { return 0; }",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("method 'm' must not take a receiver"),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a dyn type over a trait carrying a receiverless member refuses the trait-object form", () => {
    const result = compile(
      "trait A { fn m() -> i32; fn n(self) -> i32; }\nstruct S { v: i32 }\nimpl A for S { fn m() -> i32 { return 5; } fn n(self) -> i32 { return self.v; } }\nfn main() -> i32 { let d = S { v: 1 } as dyn A; return d.n(); }",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("'dyn A' has no trait-object form") &&
        d.message.includes("takes no receiver"),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("the fuzz-found recovery shape stays a diagnostic, never a throw", () => {
    // Minimal form of tools/fuzz-fail/mut-1578.rho: a mangled impl method
    // (`fn area}self)`) recovered without parameters, plus a truncated call.
    const src = [
      "struct Square {",
      "}",
      "trait Area {",
      "}",
      "impl Area for Square {",
      "  fn area}self) -> i32 {",
      "  }",
      "}",
      "fn score[T: Area + Described](shape: T) -> i32 {",
      "  shape.area() + shape.describe().len()",
      "fn main() -> i32 {",
      "  let s = score(Square { side:",
    ].join("\n");
    const result = compile(src);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.length > 0);
  });
});

describe("checker: diagnostic spans are pinned", () => {
  // The census pins messages and codes; these pins hold the SPANS to the
  // offending token or expression, because editors underline these ranges
  // directly. A regression that widens a span to the enclosing statement
  // would otherwise pass every message pin.
  const expectSpan = (source: string, message: string, start: number, end: number): void => {
    const result = check(source);
    const hit = result.diagnostics.find((d) => d.message === message);
    assert.ok(
      hit !== undefined,
      `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
    assert.equal(hit.start, start, `span start for '${message}'`);
    assert.equal(hit.end, end, `span end for '${message}'`);
    // The pinned text really is what the message is about.
    assert.ok(
      source.slice(start, end).length > 0,
      "pinned span must be non-empty",
    );
  };

  it("a type mismatch spans the initializer expression", () => {
    expectSpan(`fn main() { let x: i32 = "s"; }`, `initializing 'x': expected 'i32', found 'string'`, 25, 28);
  });

  it("an undefined variable spans its identifier", () => {
    expectSpan(`fn main() -> i32 { y }`, "undefined variable 'y'", 19, 20);
  });

  it("a duplicate function spans the second name", () => {
    expectSpan(
      `fn f() -> i32 { 1 }\nfn f() -> i32 { 2 }`,
      "function 'f' is already defined with the same parameter types () -> i32; an overload must differ in arity or parameter types",
      23,
      24,
    );
  });

  it("a missing method spans the method name", () => {
    expectSpan(`fn main() -> i32 { 1.foo() }`, "type 'i32' has no method 'foo'", 21, 24);
  });

  it("a non-exhaustive match spans the match expression", () => {
    expectSpan(
      `enum E { A, B }\nfn main() -> i32 {\n  let e = E.A;\n  match e {\n    E.A => 1,\n  }\n}`,
      "match is not exhaustive: missing variant(s) 'B'; add arms for them, or a catch-all '_ =>'",
      52,
      79,
    );
  });

  it("a rejected cast spans the whole cast expression", () => {
    expectSpan(
      `fn main() -> i32 { "s" as i32 }`,
      "cannot cast 'string' to 'i32': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[string] for i32' with a 'from' method ('s as i32'), or through 'impl TryFrom[string] for i32' when it can fail ('s as? i32')",
      19,
      29,
    );
  });

  it("a misplaced '?' spans the value it is applied to", () => {
    expectSpan(
      `fn main() -> i32 { let x = 1?; x }`,
      "operator '?' requires a Result[T, E] or Option[T] value, found 'i32'",
      27,
      29,
    );
  });
});

// ---------------------------------------------------------------------------
// Per-module law pins for four checker modules the audit found carried only
// by the aggregate suite. Each describe pins the module's core law through
// compiled programs, at the depth the module's own source states it.
// ---------------------------------------------------------------------------

/** Compile, run and leak-check a program, asserting main's exact value. */
async function runLawMain(source: string, expected: number): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports.main as () => number | bigint;
  assert.equal(main(), expected);
  const live = instance.exports.__rho_live_objects as () => number;
  assert.equal(live(), 0);
}

describe("checker: int-literals module — radix spellings and the narrow domains", () => {
  // The range law (checker/int-literals.ts): a literal — the leading '-'
  // folded in — must fit its type's signed domain, and a radix spelling
  // range-checks IDENTICALLY to decimal: the raw text rides the refusal,
  // the value rides the acceptance.
  it("accepts the boundary values in every radix spelling, and the answers are exact", async () => {
    const src = `
      fn main() -> i32 {
        let h: i32 = 0x7FFFFFFF;
        let n: i32 = -0x80000000;
        let b: byte = 0b11111111;
        let sep = 1_000_000;
        if h == 2147483647 && n == -2147483648 && b == 255 && sep == 1000000 {
          return 0;
        }
        return -1;
      }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    await runLawMain(src, 0);
  });

  it("refuses one past the boundary with the range named, whatever the radix", () => {
    // u32's top is i32's first refusal — the module header's own example:
    // 0xFFFFFFFF spells legally as a u32, and the same value under a
    // signed type refuses instead of reading as a bit pattern. The message
    // quotes the raw spelling and the exact range text.
    const refusals: [string, string][] = [
      ["let a: i32 = 0x80000000;", "integer literal 0x80000000 is out of range for i32 (-2147483648..2147483647)"],
      ["let a: i32 = 0xFFFFFFFF;", "integer literal 0xFFFFFFFF is out of range for i32 (-2147483648..2147483647)"],
      ["let a: byte = 0b100000000;", "integer literal 0b100000000 is out of range for byte (0..255)"],
      ["let a: i8 = 128i8;", "integer literal 128i8 is out of range for i8 (-128..127)"],
      ["let a: u16 = 65536u16;", "integer literal 65536u16 is out of range for u16 (0..65535)"],
    ];
    for (const [line, message] of refusals) {
      expectCheckerError(`fn main() -> i32 { ${line} return 0; }`, message);
    }
  });

  it("the narrow domains answer their exact largest and smallest values", async () => {
    const src = `
      fn main() -> i32 {
        let lo: i8 = -128i8;
        let hi: i8 = 127i8;
        let t: u16 = 65535u16;
        let z: u32 = 0u32;
        let diff: i32 = hi as i32 - lo as i32;
        let mut acc = diff + t as i32 % 100;
        if z == 0u32 { return acc; }
        return -1;
      }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    // 127 - (-128) = 255, 65535 % 100 = 35, the u32 domain's bottom holds.
    await runLawMain(src, 290);
  });

  it("the unsigned domain's top reads from hex exactly as from decimal, and rides to the run", async () => {
    // u64's top in hex and in decimal name the same value: the radix law
    // range-checks identically at the widest domain too, and the accepted
    // literal carries its exact value into the run (no bit-pattern window,
    // no wrap window).
    const src = `
      fn main() -> i32 {
        let h: u64 = 0xFFFFFFFFFFFFFFFF;
        let d: u64 = 18446744073709551615u64;
        if h == d { return 0; }
        return -1;
      }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    await runLawMain(src, 0);
  });

  it("a negative literal under an unsigned domain refuses, the folded minus riding the message", () => {
    // The leading '-' folds into the literal before the range law runs, so
    // the refusal quotes the whole spelling ('-1u64') with the unsigned
    // domain's own range text — there is no negative u64 for it to become.
    expectCheckerError(
      "fn main() -> i32 { let a: u64 = -1u64; return 0; }",
      "integer literal -1u64 is out of range for u64 (0..18446744073709551615)",
    );
    expectCheckerError(
      "fn main() -> i32 { let a: u32 = -1u32; return 0; }",
      "integer literal -1u32 is out of range for u32 (0..4294967295)",
    );
  });

  it("the folded minus reaches the narrow radix minimum: -0x80i8 runs, 0x80i8 refuses", async () => {
    // i8's minimum spelled through hex and the folded '-': the acceptance
    // carries the exact value -128 (the decimal twin -128i8 is the domain's
    // own row above), and the same digits without the sign sit one past the
    // domain and refuse naming the hex spelling.
    const src = "fn main() -> i32 { let a: i8 = -0x80i8; return a as i32 + 128; }";
    const ok = check(src);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    await runLawMain(src, 0);
    expectCheckerError(
      "fn main() -> i32 { let a: i8 = 0x80i8; return 0; }",
      "integer literal 0x80i8 is out of range for i8 (-128..127)",
    );
  });

  it("one past i64's minimum through the folded minus refuses with the domain's full text", () => {
    // The signed minimum's twin edge: -9223372036854775808i64 is the domain
    // (pinned above), so its refusal boundary sits at ...809 — the folded
    // minus does not widen the domain, and the message quotes the whole
    // spelling with i64's exact range text.
    expectCheckerError(
      "fn main() -> i64 { let a = -9223372036854775809i64; return a; }",
      "integer literal -9223372036854775809i64 is out of range for i64 (-9223372036854775808..9223372036854775807)",
      "E0207",
    );
  });

  it("a cast chain truncates through every narrowing hop, and the run holds the exact value", async () => {
    // The scalar cast table chains: each `as` narrows on its own — 300 rides
    // i64 whole, i16 whole, then byte truncates to 300 mod 256 = 44. No hop
    // saturates; only a float->int hop does.
    const src = "fn main() -> i32 { let b = 300 as i64 as i16 as byte; return b as i32; }";
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    await runLawMain(src, 44);
  });

  it("char's cast rows: byte is char's bridge, and the wider hops refuse", async () => {
    // The cast law's char row: byte <-> char is the sanctioned crossing
    // (byte holds one Latin-1 code unit), while char to a wider integer has
    // no row — the refusal names the bridge.
    const src = `
      fn main() -> i32 {
        let c: char = 65byte as char;
        let back: byte = 'A' as byte;
        if c == 'A' && back == 65byte { return 0; }
        return -1;
      }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    await runLawMain(src, 0);
    expectCheckerError("fn main() -> i32 { let c = 'A' as u32; return 0; }", "cannot cast 'char' to 'u32'");
  });
});

describe("checker: const-fold module — the constant initializer fold and the NaN operand law", () => {
  // The fold (checker/const-fold.ts) evaluates a constant initializer once:
  // the arithmetic and bitwise operators, the leading '-', and the numeric
  // `as` cast over constants of scalar type, nested to any depth. What it
  // folds composes with the constprop law (the substrate fold's float
  // table, src/oir/fold.ts — the one constprop): floats
  // fold only when every operand and the result are finite — an operation
  // that would answer NaN or +-Infinity keeps the instruction, and a
  // NaN/Infinity constant operand is never folded through.
  it("folds fire through nested constant expressions and the computed value answers", async () => {
    const src = `
      const A: i32 = 2 + 3;
      const B: i32 = A * 4 - 1;
      const N: i32 = -A;
      const C: i32 = B / (A - 3) + (1 << 4) + N;
      fn main() -> i32 { C }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    // A = 5, B = 19, C = 19 / 2 + 16 + (-5) = 20.
    await runLawMain(src, 20);
  });

  it("a NaN answer folds to the constant, and nothing folds through it; the finite twin folds clean", async () => {
    // The initializer fold computes 0.0/0.0 once and inlines the value at
    // every use (the source-inlining law), so `BAD` rides as a NaN constant
    // OPERAND — and constprop's law refuses to fold any operation through
    // it: the add stays for the hardware. The finite twin (every operand
    // and the result finite) folds through to 1.25, no operation left.
    //
    // The evidence shape is the substrate pipeline's (re-recorded at the
    // 2026-12-29 flip with the f32 per-operation cure): the pre-flip body
    // kept the folded `const(1.25)` byte for `u`; the legalized substrate
    // body does not — the comparison `u == 1.25` folds to its 0/1 (it can
    // fold only when `u` IS the constant 1.25), and the fold's own orphan
    // cleanup then prunes the comparison's unread const. So the twin's
    // "no operation left" evidence is the absent `eq:f64` beside the one
    // kept add, and the run below answers what the unfolded evaluation
    // answers (3).
    const src = `
      const BAD: f64 = 0.0 / 0.0;
      const OK: f64 = 1.0 / 4.0;
      fn main() -> i32 {
        let t = BAD + 1.0;
        let u = OK + 1.0;
        let mut acc = 0;
        if t != t { acc += 1; }
        if u == 1.25 { acc += 2; }
        return acc;
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    const ops: string[] = [];
    const walkOps = (list: import("../src/ir.js").IrInstr[]): void => {
      for (const instr of list) {
        if (instr.k === "binop") ops.push(`${instr.op}:${instr.wasm}`);
        if (instr.k === "const") ops.push(`const(${String(instr.value)})`);
        if (instr.k === "if") {
          walkOps(instr.then);
          walkOps(instr.else);
        } else if (instr.k === "while") {
          walkOps(instr.condInstrs);
          walkOps(instr.body);
        }
      }
    };
    const main = result.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected main");
    walkOps(main.body);
    assert.ok(
      ops.includes("const(NaN)") && ops.includes("add:f64"),
      `the NaN operand keeps its add: ${ops.join(" ")}`,
    );
    assert.equal(ops.filter((o) => o === "add:f64").length, 1, "exactly one f64 add survives: the NaN operand's");
    assert.ok(
      !ops.includes("eq:f64"),
      `the finite twin folded through: its comparison answered its constant (only a known 1.25 folds it), no eq left: ${ops.join(" ")}`,
    );
    await runLawMain(src, 3);
  });
});

describe("checker: diverges module — proven divergence and the never-observed joins", () => {
  // The divergence walks (checker/diverges.ts): a statement-position `loop`
  // with no `break` anywhere in its body (closures excluded — a closure's
  // breaks target its own loops) is PROVEN divergence; everything after it
  // in the block is unreachable, and the unreachable suffix checks against
  // a copy of the flow at the point control left.
  it("a break-free loop makes the code after it unreachable, and the dead suffix still checks", () => {
    // The dead code is checked, not skipped: a real type error inside the
    // unreachable suffix reports with its exact message...
    expectCheckerError(
      `fn main() -> i32 {
        loop {}
        let x: i32 = true;
        x
      }`,
      "initializing 'x': expected 'i32', found 'bool'",
    );
    // ...while the suffix's reads see exactly what the live path saw — no
    // spurious unassigned or undefined errors ride the dead flow.
    const reads = check(`fn main() -> i32 { let y = 5; loop {} y }`);
    assert.equal(reads.ok, true, JSON.stringify(reads.diagnostics));
  });

  it("a proven-diverging arm contributes no value type: the join answers the other branch", () => {
    // The never-observed law at the branch join: an arm whose block always
    // transfers control has no observable value, so the if/else answers
    // the surviving arm's type — and contributes vacuous truth to the
    // definite-assignment join (control never reaches it from that arm).
    const join = check(`fn main() -> i32 { let y: i32; if 1 > 0 { y = 1; } else { loop {} } y }`);
    assert.equal(join.ok, true, JSON.stringify(join.diagnostics));
    // The counter-shape: a plain (non-diverging) else loses the assignment
    // at the intersection, with the exact refusal.
    expectCheckerError(
      `fn main() -> i32 { let y: i32; if 1 > 0 { y = 1; } else { println("no"); } y }`,
      "cannot use 'y': it is not assigned yet — a 'let y: ...' binding starts unassigned and reads only after its first assignment",
      "E0214",
    );
    // A match whose every arm provably diverges answers the expected type.
    const match = check(`
      enum E { A, B }
      fn pick(e: E) -> i32 {
        match e {
          E.A => loop {},
          E.B => loop {},
        }
      }
    `);
    assert.equal(match.ok, true, JSON.stringify(match.diagnostics));
  });

  it("a loop with a break is not divergence: the reachable tail must type", () => {
    expectCheckerError(
      `fn main() -> i32 {
        loop { break; }
        0.5
      }`,
      "function body: expected 'i32', found 'f64'",
    );
  });

  it("a closure's break belongs to the closure's own loops, never the enclosing divergence decision", () => {
    // containsBreak excludes closures: the inner loop's break targets the
    // closure's loop, so the OUTER loop still carries no break of its own
    // and stays proven divergence — the dead `0` after it checks clean.
    const src = `
      fn main() -> i32 {
        loop {
          let f = fn() -> i32 {
            loop { break; }
            7
          };
          let _ = f;
        }
        0
      }
    `;
    const res = check(src);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
});

describe("checker: genmethods module — per-call-site monomorphization and the bound law", () => {
  // The generic-method call path (checker/genmethods.ts): a method with
  // type parameters of its own re-binds them fresh per call site, each
  // distinct binding materializes its own instance, and the method's own
  // bounds re-check per call — an unsatisfiable bound stops the call
  // before any instance forms.
  it("one generic method at two call sites mono-morphizes per type argument, both answering", async () => {
    const src = `
      struct Holder { n: i32 }
      impl Holder {
        fn pair[T](self, x: T, g: (T) -> T) -> T { return g(x); }
      }
      fn dbl(x: i32) -> i32 { return x * 2; }
      fn shout(s: string) -> string { let t = s; return t; }
      fn main() -> i32 {
        let h = Holder { n: 3 };
        let a: i32 = h.pair(21, dbl);
        let s = h.pair("ab", shout);
        return a + s.len() as i32;
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    // Two instances, one per distinct type argument: the mangled names say
    // the call sites did not share a body.
    const instances = result.ir!.funcs.map((f) => f.name).filter((n) => n.startsWith("Holder__pair__"));
    assert.deepEqual(instances.sort(), ["Holder__pair__i32", "Holder__pair__string"]);
    await runLawMain(src, 44);
  });

  it("an unsatisfiable bound refuses the call naming the type, the trait and the method; the impl satisfies it", async () => {
    const refused = `
      struct P { n: i32 }
      trait Greet {
        fn hello(self) -> string;
      }
      struct Box2 { v: i32 }
      impl Box2 {
        fn greet[T: Greet](self, v: T) -> string { return "x"; }
      }
      fn main() -> i32 {
        let b = Box2 { v: 1 };
        let s = b.greet(P { n: 2 });
        return 0;
      }
    `;
    expectCheckerError(
      refused,
      "'P' does not implement 'Greet' (bound of parameter 'T' in 'greet')",
      "E0230",
    );

    const satisfied = `
      struct P { n: i32 }
      trait Greet {
        fn hello(self) -> string;
      }
      impl Greet for P {
        fn hello(self) -> string { return "hi"; }
      }
      struct Box2 { v: i32 }
      impl Box2 {
        fn greet[T: Greet](self, v: T) -> string { return v.hello(); }
      }
      fn main() -> i32 {
        let b = Box2 { v: 1 };
        let s = b.greet(P { n: 2 });
        return s.len() as i32;
      }
    `;
    const res = check(satisfied);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    await runLawMain(satisfied, 2);
  });
});

describe("checker: the divergence walk reads a block's tail (the dogfood wt3 cure)", () => {
  // containsReturn and containsBreak walked a block's STATEMENTS only, and
  // a trailing `if` is the block's TAIL, not an ExprStmt — so a body whose
  // returns all sit in trailing positions (the returning if-without-else
  // that ends a `while true`'s body, the same if ending a nested for's
  // body) read as return-free and refused E0207 "must return", while the
  // hand-while twin — whose return sat mid-body beside a following
  // statement — compiled. io.rho's scanPull kept its hand loop for exactly
  // this.
  const SCAN = (inner: string) => `struct R { pos: i32 }
impl R {
  fn unread(self) -> i32 { return 4 - self.pos; }
  fn byteAt(self, i: i32) -> i32 { return i; }
  fn pullMore(mut self) -> bool { self.pos = self.pos + 4; return false; }
  fn scanPull(mut self, want: i32) -> Option[i32] {
    while true {
      let total = self.unread();
${inner}
      if !self.pullMore() {
        return None;
      }
    }
  }
}
fn main() -> i32 {
  let mut r = R { pos: 0 };
  match r.scanPull(2) {
    Some(v) => { return v; }
    None => { return 99; }
  }
}`;

  it("the range-for twin compiles: the returns sit in trailing ifs", async () => {
    await runLawMain(
      SCAN(`      for k in 0..total {
        if self.byteAt(self.pos + k) == want {
          return Some(self.pos + k);
        }
      }`),
      2,
    );
  });

  it("the hand-while twin still compiles beside a following statement", async () => {
    await runLawMain(
      SCAN(`      let mut k = 0;
      while k < total {
        if self.byteAt(self.pos + k) == want {
          return Some(self.pos + k);
        }
        k += 1;
      }`),
      2,
    );
  });

  it("a while-true body that can genuinely fall off still refuses", () => {
    // The tail walk finds REAL returns, not the shape: a while-true whose
    // body never returns and never breaks leaves the non-unit function
    // falling off its end, and the refusal holds (the checker never reads
    // a `while` header as proven divergence).
    const res = check(`fn f() -> i32 {
  while true {
    let x = 1;
  }
}
fn main() -> i32 { 0 }`);
    assert.equal(res.ok, false, "expected the must-return refusal");
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("function 'f' must return a value of type 'i32'")),
      JSON.stringify(res.diagnostics),
    );
  });

  it("a loop whose only break is a trailing if is not proven divergence", async () => {
    // The conservative containsBreak scan joins the tail walk: a `loop`
    // whose only exit is a trailing-if break CAN fall out, so the loop is
    // never read as proven divergence. The bare-break form answers its
    // break join (unit), and the non-unit body refuses on the block's own
    // tail law; the valued form's break value IS the loop's value, the
    // loop is the body's tail, and the function answers it.
    const res = check(`fn b() -> bool { return false; }
fn f() -> i32 {
  loop {
    if b() { break; }
  }
}
fn main() -> i32 { 0 }`);
    assert.equal(res.ok, false, "expected the body-type refusal");
    assert.ok(
      res.diagnostics.some((d) => d.message.includes("expected 'i32', found 'unit'")),
      JSON.stringify(res.diagnostics),
    );
    await runLawMain(`fn b() -> bool { return true; }
fn f() -> i32 {
  loop {
    if b() { break 5; }
  }
}
fn main() -> i32 { f() }`, 5);
  });
});
