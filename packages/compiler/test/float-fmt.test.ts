/**
 * End-to-end tests of float printing: the compiled `rho_fmt_f64` and
 * `rho_fmt_f32` are checked against two independent references, over the
 * classic values and a seeded sweep across the whole double space.
 *
 * The oracle follows the definition, not the algorithm: find the shortest
 * `toPrecision` digits that read back as the same number, then lay them out
 * the way the runtime's law spells — a whole number keeps `.0`, magnitudes
 * whose exponent sits below -4 or at 16 and up go scientific
 * (`d[.ddd]e[-]exp`, no `+`, no zero padding), everything between is the
 * plain decimal. `shortest-digits.ts` is the Dragon4 reference the runtime
 * implements; the tests check the two against each other and against the
 * oracle, and the compiled module against all three.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import { referenceFormat } from "./shortest-digits.js";

/** Split a decimal string into its significant digits and decimal exponent. */
function digitsAndExp(s: string): { digits: string; exp: number } {
  const e = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (e !== null) {
    const digits = (e[1]! + (e[2] ?? "")).replace(/0+$/, "") || "0";
    return { digits, exp: Number(e[3]) };
  }
  const decimal = s.includes(".") ? s.indexOf(".") : s.length;
  const first = /[1-9]/.exec(s)!.index;
  const digits = s.slice(first).replace(/[^0-9]/g, "").replace(/0+$/, "") || "0";
  const exp = decimal - first - (first < decimal ? 1 : 0);
  return { digits, exp };
}

/** Lay the shortest digits out the way the runtime's law spells. */
function layoutNewLaw(digits: string, exp: number, negative: boolean): string {
  const n = digits.length;
  let text: string;
  if (exp < -4 || exp >= 16) {
    text = digits[0] + (n > 1 ? "." + digits.slice(1) : "") + "e" + (exp < 0 ? "-" : "") + String(Math.abs(exp));
  } else if (exp >= n - 1) {
    text = digits + "0".repeat(exp - (n - 1)) + ".0";
  } else if (exp >= 0) {
    text = digits.slice(0, exp + 1) + "." + digits.slice(exp + 1);
  } else {
    text = "0." + "0".repeat(-exp - 1) + digits;
  }
  return (negative ? "-" : "") + text;
}

/** The oracle: shortest `toPrecision` digits that read back as `x`. */
function oracleFormat(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return 1 / x < 0 ? "-0.0" : "0.0";
  const abs = Math.abs(x);
  for (let p = 1; p <= 17; p++) {
    const s = abs.toPrecision(p);
    if (Number(s) === abs) {
      const shortest = digitsAndExp(s);
      return layoutNewLaw(shortest.digits, shortest.exp, x < 0);
    }
  }
  throw new Error(`no precision round-trips ${x}`);
}

/** The oracle for a float: shortest `toPrecision` digits that fround back. */
function oracleFormat32(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return 1 / x < 0 ? "-0.0" : "0.0";
  const abs = Math.abs(x);
  for (let p = 1; p <= 9; p++) {
    const s = abs.toPrecision(p);
    if (Math.fround(Number(s)) === abs) {
      const shortest = digitsAndExp(s);
      return layoutNewLaw(shortest.digits, shortest.exp, x < 0);
    }
  }
  throw new Error(`no precision round-trips ${x}`);
}

/** Deterministic 64-bit pseudo-random source (xorshift64*). */
function makeRandom(seed: bigint): () => bigint {
  let state = seed;
  return () => {
    state ^= state << 13n;
    state &= 0xffffffffffffffffn;
    state ^= state >> 7n;
    state ^= state << 17n;
    state &= 0xffffffffffffffffn;
    return (state * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
  };
}

function randomDoubles(count: number): number[] {
  const random = makeRandom(0x2545f491n);
  const out: number[] = [];
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  while (out.length < count) {
    view.setBigUint64(0, random() & 0x7fffffffffffffffn, true);
    const x = view.getFloat64(0, true);
    if (Number.isNaN(x) || !Number.isFinite(x)) continue;
    out.push(x);
  }
  return out;
}

/** Values around hard boundaries: binade edges, one-ulp steps, midpoints. */
function boundaryDoubles(): number[] {
  const out: number[] = [];
  const push = (x: number) => out.push(x, -x);
  push(Number.MIN_VALUE); // 5e-324, the subnormal floor
  push(Number.MIN_VALUE * 2);
  push(Number.MIN_VALUE * 3);
  push(Number.MIN_VALUE); // then walk up one subnormal at a time
  for (let i = 0; i < 20; i++) out.push(Number.MIN_VALUE * (i + 1));
  push(2 ** -1022); // 2.2250738585072014e-308, the smallest normal
  push(Number.MAX_VALUE); // 1.7976931348623157e308
  push(Number.MAX_VALUE - Number.MAX_VALUE / 2 ** 52);
  for (const e of [0, 1, 16, 52, 53, 64, 971]) {
    const base = 2 ** e;
    push(base);
    push(base + 1);
    push(base - 1);
    push(base + Math.max(1, base / 2 ** 52));
    push(base * 1.5);
  }
  push(2 ** 53 - 1);
  push(2 ** 53 + 2);
  push(9007199254740993); // reads back as 9007199254740992
  for (const e of [-324, -308, -107, -45, -16, -1, 0, 1, 22, 308]) {
    push(Number(`1e${e}`));
    push(Number(`9.999999999999999e${e}`));
    push(Number(`1.0000000000000001e${e}`));
  }
  push(0.1);
  push(0.2);
  push(0.3);
  push(0.30000000000000004);
  push(123456.789);
  push(1 / 3);
  push(2 / 3);
  return out;
}

/** The double `x` as a rho float literal that evaluates to exactly `x`. */
function floatLiteral(x: number): string {
  if (Number.isNaN(x)) return "(0.0 / 0.0)";
  if (x === Infinity) return "(1.0 / 0.0)";
  if (x === -Infinity) return "(-1.0 / 0.0)";
  if (Object.is(x, -0)) return "-0.0";
  const s = x.toString();
  return /[.eE]/.test(s) ? s : s + ".0";
}

/** Compile one `println` per value and read the printed lines back. */
async function printAll(values: string[]): Promise<string[]> {
  const source = `fn main() -> i32 {\n${values.map((v) => `  println(${v});`).join("\n")}\n  0\n}`;
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  let out = "";
  const instance = await instantiateRho(result.wasm.slice(), (text) => {
    out += text;
  });
  const main = instance.exports["main"] as () => number;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const ret = main();
  assert.equal(ret, 0);
  assert.equal(live(), 0, "printed strings must all be freed");
  return out.split("\n").filter((line, i, lines) => line !== "" || i < lines.length - 1);
}

describe("float formatting against the oracle", () => {
  it("the BigInt reference and the oracle agree on the classic values", () => {
    for (const x of boundaryDoubles()) {
      assert.equal(referenceFormat(x), oracleFormat(x), `mismatch for ${x}`);
    }
  });

  it("the BigInt reference and the oracle agree on a seeded sweep", () => {
    for (const x of randomDoubles(1500)) {
      assert.equal(referenceFormat(x), oracleFormat(x), `mismatch for ${x}`);
    }
  });

  it("the compiled formatter prints the classic values exactly", async () => {
    const values = boundaryDoubles();
    const printed = await printAll(values.map(floatLiteral));
    assert.equal(printed.length, values.length);
    values.forEach((x, i) => assert.equal(printed[i], oracleFormat(x), `mismatch for ${x}`));
  });

  it("the compiled formatter prints a seeded sweep exactly", async () => {
    const values = randomDoubles(1200);
    const printed = await printAll(values.map(floatLiteral));
    assert.equal(printed.length, values.length);
    values.forEach((x, i) => assert.equal(printed[i], oracleFormat(x), `mismatch for ${x}`));
  });

  it("specials print as nan, inf, -inf, 0.0 and -0.0", async () => {
    const printed = await printAll([
      "(0.0 / 0.0)",
      "(1.0 / 0.0)",
      "(-1.0 / 0.0)",
      "0.0",
      "-0.0",
    ]);
    assert.deepEqual(printed, ["nan", "inf", "-inf", "0.0", "-0.0"]);
  });

  it("floats keep their own shortest digits, not the f64 expansion", async () => {
    // 0.1f32 is 0.10000000149011612 as an f64; its f32 text is 0.1.
    const values = [0.1, 0.2, 0.5, 1 / 3, 1234.567, 16777216, 3.5, 1e-40, 3e38, 1.17549435e-38];
    const rounded = values.map((x) => Math.fround(x));
    const printed = await printAll(rounded.map((x) => `${floatLiteral(Math.fround(x))}f32`));
    assert.equal(printed.length, rounded.length);
    rounded.forEach((x, i) => assert.equal(printed[i], oracleFormat32(x), `mismatch for ${x}`));
    const indexOf01 = values.findIndex((x) => x === 0.1);
    assert.equal(printed[indexOf01], "0.1");
  });

  it("floats match the f32 oracle over a seeded sweep", async () => {
    const values = randomDoubles(800)
      .map((x) => Math.fround(x))
      .filter((x) => Number.isFinite(x));
    const printed = await printAll(values.map((x) => `${floatLiteral(x)}f32`));
    assert.equal(printed.length, values.length);
    values.forEach((x, i) => assert.equal(printed[i], oracleFormat32(x), `mismatch for ${x}`));
  });
});

/** Compile `body` into a main, run it, and return its value with a leak check. */
async function runValue(body: string): Promise<number> {
  const result = compile(`fn main() -> i32 {\n${body}\n}\n`);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => number)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  return value;
}

describe("float specials and literal pins", () => {
  it("prints -0.0 as -0.0 and 0.0 as 0.0", async () => {
    assert.deepEqual(await printAll(["-0.0", "0.0"]), ["-0.0", "0.0"]);
  });

  it("prints the division specials: 0.0/0.0 as nan, 1.0/0.0 as inf, -1.0/0.0 as -inf", async () => {
    assert.deepEqual(await printAll(["(0.0 / 0.0)", "(1.0 / 0.0)", "(-1.0 / 0.0)"]), [
      "nan",
      "inf",
      "-inf",
    ]);
  });

  it("refuses the literal 1e309: the fit law names the neighbors (the run's inf comes from a division)", async () => {
    // The literal fit law (E0208): a literal that rounds to infinity refuses
    // instead of compiling to it — the printed `inf` values come from
    // runtime arithmetic (`1.0 / 0.0` above), where the engine's IEEE law
    // answers.
    const result = compile("fn main() -> i32 {\nprintln(1e309);\n}\n");
    assert.equal(result.ok, false, JSON.stringify(result.diagnostics));
    const hit = result.diagnostics.find((d) => d.code === "E0208");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(
      hit.message,
      "float literal '1e309' rounds to infinity in f64 — the nearest representable neighbors are '1.7976931348623157e308' and 'inf'",
    );
  });

  it("whole floats keep their .0 against the int/float erosion", async () => {
    assert.deepEqual(await printAll(["2.0", "-2.0", "1000000.0", "9007199254740992.0"]), [
      "2.0",
      "-2.0",
      "1000000.0",
      "9007199254740992.0",
    ]);
  });

  it("pins the four exponent switch points", async () => {
    // The law: exponents below -4 and from 16 up go scientific, everything
    // between stays a plain decimal (a whole one keeping its `.0`).
    const printed = await printAll(["1e-4", "1e-5", "1e15", "1e16"]);
    assert.equal(printed[0], "0.0001");
    assert.equal(printed[1], "1e-5");
    assert.equal(printed[2], "1000000000000000.0");
    assert.equal(printed[3], "1e16");
  });

  it("prints the decimal exponent battery exactly", async () => {
    const values = [1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e20, 1e21, 1e22];
    const printed = await printAll(values.map(floatLiteral));
    values.forEach((x, i) => assert.equal(printed[i], oracleFormat(x), `mismatch for ${x}`));
    assert.equal(printed[values.indexOf(1e21)], "1e21");
    assert.equal(printed[values.indexOf(1e-5)], "1e-5");
    assert.equal(printed[values.indexOf(1e5)], "100000.0");
    assert.equal(printed[values.indexOf(1e20)], "1e20");
  });

  it("spells subnormals in the scientific layout, down to 5e-324", async () => {
    // The smallest double is 4.94e-324, whose shortest digits are `5` at
    // exponent -324: below the -4 switch, so the scientific form.
    const printed = await printAll(["5e-324", "1e-323"]);
    assert.equal(printed[0], "5e-324");
    assert.equal(printed[1], "1e-323");
  });

  it("prints exact halves and other ties with no binary noise", async () => {
    const values = [0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.25, 0.125, 0.375, 65504];
    const printed = await printAll(values.map(floatLiteral));
    values.forEach((x, i) => assert.equal(printed[i], oracleFormat(x), `mismatch for ${x}`));
  });

  it("compares NaN false against everything, including itself", async () => {
    const value = await runValue(
      `  let n = 0.0 / 0.0;
  if n == n {
    return 1;
  }
  return 0;`,
    );
    assert.equal(value, 0);
  });

  it("adds 0.1 + 0.2 to the exact double one ulp above 0.3", async () => {
    const value = await runValue(
      `  let x = 0.1 + 0.2;
  if x == 0.30000000000000004 {
    return 1;
  }
  return 0;`,
    );
    assert.equal(value, 1);
  });

  it("does not spell inf or nan as literals: they are undefined variables", () => {
    for (const spelling of ["inf", "nan"]) {
      const res = check(`fn main() -> i32 {\n  let f: f64 = ${spelling};\n  return 0;\n}\n`);
      assert.equal(res.ok, false, `'${spelling}' must not resolve`);
      assert.ok(
        res.diagnostics.some((d) => d.message.includes(`undefined variable '${spelling}'`)),
        JSON.stringify(res.diagnostics),
      );
    }
  });
});

/**
 * The format-spec surface: one pin per applicable flag and type, one refusal
 * per misapplied knob, and the dynamic width and precision lowered through
 * the runtime formatter.
 */
describe("format specs: flags, types, dynamic parts", () => {
  it("aligns: < pads right, > pads left, ^ centers", async () => {
    const printed = await printAll([
      '"${7:<4}|"',
      '"${7:>4}|"',
      '"${7:^5}|"',
      '"${7:^4}|"',
      '"${\"ab\":<4}|"',
      '"${\"ab\":>4}|"',
      '"${\"ab\":^5}|"',
      '"${\"ab\":^4}|"',
    ]);
    assert.deepEqual(printed, ["7   |", "   7|", "  7  |", " 7  |", "ab  |", "  ab|", " ab  |", " ab |"]);
  });

  it("aligns bool and char through the string law", async () => {
    const printed = await printAll(['"${true:<6}|"', '"${true:>6}|"', '"${\'x\':^5}|"']);
    assert.deepEqual(printed, ["true  |", "  true|", "  x  |"]);
  });

  it("pads every numeric type with 0 after the sign", async () => {
    const printed = await printAll([
      '"${42:08}|"',
      '"${-42:08}|"',
      '"${255i64:08}|"',
      '"${9byte:08}|"',
      '"${3.5:08.2}|"',
      '"${-3.5:08.2}|"',
    ]);
    assert.deepEqual(printed, ["00000042|", "-0000042|", "00000255|", "00000009|", "00003.50|", "-0003.50|"]);
  });

  it("prefixes + on nonnegative numbers in every radix and the fixed form", async () => {
    const printed = await printAll([
      '"${42:+}|"',
      '"${-42:+}|"',
      '"${42i64:+}|"',
      '"${9byte:+}|"',
      '"${255:+x}|"',
      '"${3.5:+.1}|"',
    ]);
    assert.deepEqual(printed, ["+42|", "-42|", "+42|", "+9|", "+ff|", "+3.5|"]);
  });

  it("refuses the number knobs on bool, char and string", () => {
    for (const spec of ["+", "0", ",", "#", "d", "e"]) {
      for (const value of ['true', "\'x\'", '"ab"']) {
        const src = `fn main() -> i32 {\n  let s = "\${${value}:${spec}}";\n  return 0;\n}\n`;
        const res = check(src);
        assert.equal(res.ok, false, `${value} with ${spec} must be refused`);
        assert.ok(res.diagnostics.some((d) => d.code === "E0207"), JSON.stringify(res.diagnostics));
      }
    }
    // A precision truncates a string but not a bool or char.
    for (const value of ['true', "\'x\'"]) {
      const src = `fn main() -> i32 {\n  let s = "\${${value}:.2}";\n  return 0;\n}\n`;
      const res = check(src);
      assert.equal(res.ok, false, `${value} with .2 must be refused`);
      assert.ok(res.diagnostics.some((d) => d.code === "E0207"), JSON.stringify(res.diagnostics));
    }
  });

  it("groups digits in threes on every integer and the float integer part", async () => {
    const printed = await printAll([
      '"${1234567:,}|"',
      '"${-1234567i64:,}|"',
      '"${200byte:,b}|"',
      '"${1234567.5:,.2}|"',
      '"${1234:<,8}|"',
    ]);
    assert.deepEqual(printed, ["1,234,567|", "-1,234,567|", "11,001,000|", "1,234,567.50|", "1,234   |"]);
  });

  it("refuses grouping on bool", () => {
    const res = check('fn main() -> i32 {\n  let t = true;\n  let s = "${t:,}";\n  return 0;\n}\n');
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.code === "E0207" && d.message.includes("grouping")));
  });

  it("prefixes the radix form with # on the integer types", async () => {
    const printed = await printAll([
      '"${255:#x}|"',
      '"${255:#X}|"',
      '"${255:#o}|"',
      '"${255:#b}|"',
      '"${-255:#x}|"',
      '"${255:0#8x}|"',
      '"${255byte:#x}|"',
      '"${255i64:#x}|"',
    ]);
    assert.deepEqual(printed, ["0xff|", "0XFF|", "0o377|", "0b11111111|", "-0xff|", "0x0000ff|", "0xff|", "0xff|"]);
  });

  it("refuses # without a radix type, on d, and on non-integers", () => {
    for (const spec of ["#", "#d", "#e"]) {
      const src = `fn main() -> i32 {\n  let x = 255;\n  let s = "\${x:${spec}}";\n  return 0;\n}\n`;
      const res = check(src);
      assert.equal(res.ok, false, `${spec} must be refused`);
      assert.ok(res.diagnostics.some((d) => d.code === "E0207"), JSON.stringify(res.diagnostics));
    }
    for (const value of ["255.0", 'true']) {
      const src = `fn main() -> i32 {\n  let v = ${value};\n  let s = "\${v:#x}";\n  return 0;\n}\n`;
      const res = check(src);
      assert.equal(res.ok, false, `#x on ${value} must be refused`);
      assert.ok(res.diagnostics.some((d) => d.code === "E0207"), JSON.stringify(res.diagnostics));
    }
  });

  it("spells the radix types on the integer types, signed like the digit law", async () => {
    const printed = await printAll([
      '"${255:x} ${255:X} ${255:o} ${255:b} ${255:d}"',
      '"${-255:x}"',
      '"${255byte:x} ${255i64:x}"',
      '"${255:x}"',
    ]);
    assert.deepEqual(printed, ["ff FF 377 11111111 255", "-ff", "ff ff", "ff"]);
  });

  it("spells the exponent types on the floats, shortest digits in science", async () => {
    const printed = await printAll([
      '"${1e21:e}|"',
      '"${1e21:E}|"',
      '"${0.0001:e}|"',
      '"${0.00001:e}|"',
      '"${5e-324:e}|"',
      '"${2.0:e}|"',
      '"${-2.0:E}|"',
      '"${3.14159:e}|"',
    ]);
    assert.deepEqual(printed, [
      "1e21|",
      "1E21|",
      "1e-4|",
      "1e-5|",
      "5e-324|",
      "2e0|",
      "-2E0|",
      "3.14159e0|",
    ]);
  });

  it("refuses the exponent types on integers and the radix types on floats", () => {
    const eOnInt = check('fn main() -> i32 {\n  let x = 1;\n  let s = "${x:e}";\n  return 0;\n}\n');
    assert.equal(eOnInt.ok, false);
    assert.ok(eOnInt.diagnostics.some((d) => d.code === "E0207"));
    const radixOnFloat = check('fn main() -> i32 {\n  let v = 1.0;\n  let s = "${v:x}";\n  return 0;\n}\n');
    assert.equal(radixOnFloat.ok, false);
    assert.ok(radixOnFloat.diagnostics.some((d) => d.code === "E0207"));
  });

  it("rounds the exact scientific digits with a precision", async () => {
    const printed = await printAll(['"${3.14159:.2e}|"', '"${9.95:.1e}|"', '"${1.0625:.3E}|"', '"${1e21:.2e}|"']);
    assert.deepEqual(printed, ["3.14e0|", "9.9e0|", "1.063E0|", "1.00e21|"]);
  });

  it("takes a dynamic width from an i32 expression", async () => {
    const src = [
      "fn main() -> i32 {",
      "  let w = 10;",
      "  let step = 2;",
      '  println("[${7:${w}}]");',
      '  println("[${"ab":${w - step * 2}}]");',
      '  println("[${3.5:${w - 4}.1}]");',
      "  0",
      "}",
    ].join("\n");
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => {
      out += text;
    });
    (instance.exports["main"] as () => number)();
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    assert.deepEqual(out.split("\n").slice(0, 3), ["[         7]", "[ab    ]", "[   3.5]"]);
  });

  it("takes a dynamic precision from an i32 expression", async () => {
    const src = [
      "fn main() -> i32 {",
      "  let p = 2;",
      '  println("${3.14159:.${p}}");',
      "  0",
      "}",
    ].join("\n");
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => {
      out += text;
    });
    (instance.exports["main"] as () => number)();
    assert.equal(out.trim(), "3.14");
  });

  it("refuses a dynamic width or precision that is not i32", () => {
    const wide = check(
      'fn main() -> i32 {\n  let w = 1.5;\n  let s = "${7:${w}}";\n  return 0;\n}\n',
    );
    assert.equal(wide.ok, false);
    assert.ok(wide.diagnostics.some((d) => d.code === "E0207" && d.message.includes("width")));
    const precise = check(
      'fn main() -> i32 {\n  let p = "x";\n  let s = "${1.0:.${p}}";\n  return 0;\n}\n',
    );
    assert.equal(precise.ok, false);
    assert.ok(precise.diagnostics.some((d) => d.code === "E0207" && d.message.includes("precision")));
  });
});
