/**
 * End-to-end tests of float printing: the compiled `rho_fmt_f64` and
 * `rho_fmt_f32` are checked against two independent references, over the
 * classic values and a seeded sweep across the whole double space.
 *
 * The oracle follows the definition, not the algorithm: find the shortest
 * `toPrecision` digits that read back as the same number, then expand them to
 * a plain decimal string with BigInt arithmetic (no exponent, the way Rust's
 * Display prints). `shortest-digits.ts` is the Dragon4 reference the runtime
 * implements; the tests check the two against each other and against the
 * oracle, and the compiled module against all three.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import { referenceFormat } from "./shortest-digits.js";
/** Expand a `toPrecision` result to a plain decimal string, no exponent. */
function expandPlain(s) {
    const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
    if (m === null)
        return s;
    const digits = (m[1] + (m[2] ?? "")).replace(/0+$/, "") || "0";
    const exp = Number(m[3]) + m[1].length - 1;
    if (exp >= digits.length - 1) {
        return digits + "0".repeat(exp - (digits.length - 1));
    }
    if (exp >= 0) {
        return digits.slice(0, exp + 1) + "." + digits.slice(exp + 1);
    }
    return "0." + "0".repeat(-exp - 1) + digits;
}
/** The oracle: shortest `toPrecision` digits that read back as `x`, plain form. */
function oracleFormat(x) {
    if (Number.isNaN(x))
        return "nan";
    if (x === Infinity)
        return "inf";
    if (x === -Infinity)
        return "-inf";
    if (x === 0)
        return 1 / x < 0 ? "-0" : "0";
    const sign = x < 0 ? "-" : "";
    const abs = Math.abs(x);
    for (let p = 1; p <= 17; p++) {
        const s = abs.toPrecision(p);
        if (Number(s) === abs)
            return sign + expandPlain(s);
    }
    throw new Error(`no precision round-trips ${x}`);
}
/** The oracle for a float: shortest `toPrecision` digits that fround back. */
function oracleFormat32(x) {
    if (Number.isNaN(x))
        return "nan";
    if (x === Infinity)
        return "inf";
    if (x === -Infinity)
        return "-inf";
    if (x === 0)
        return 1 / x < 0 ? "-0" : "0";
    const sign = x < 0 ? "-" : "";
    const abs = Math.abs(x);
    for (let p = 1; p <= 9; p++) {
        const s = abs.toPrecision(p);
        if (Math.fround(Number(s)) === abs)
            return sign + expandPlain(s);
    }
    throw new Error(`no precision round-trips ${x}`);
}
/** Deterministic 64-bit pseudo-random source (xorshift64*). */
function makeRandom(seed) {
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
function randomDoubles(count) {
    const random = makeRandom(0x2545f491n);
    const out = [];
    const buffer = new ArrayBuffer(8);
    const view = new DataView(buffer);
    while (out.length < count) {
        view.setBigUint64(0, random() & 0x7fffffffffffffffn, true);
        const x = view.getFloat64(0, true);
        if (Number.isNaN(x) || !Number.isFinite(x))
            continue;
        out.push(x);
    }
    return out;
}
/** Values around hard boundaries: binade edges, one-ulp steps, midpoints. */
function boundaryDoubles() {
    const out = [];
    const push = (x) => out.push(x, -x);
    push(Number.MIN_VALUE); // 5e-324, the subnormal floor
    push(Number.MIN_VALUE * 2);
    push(Number.MIN_VALUE * 3);
    push(Number.MIN_VALUE); // then walk up one subnormal at a time
    for (let i = 0; i < 20; i++)
        out.push(Number.MIN_VALUE * (i + 1));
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
function floatLiteral(x) {
    if (Number.isNaN(x))
        return "(0.0 / 0.0)";
    if (x === Infinity)
        return "(1.0 / 0.0)";
    if (x === -Infinity)
        return "(-1.0 / 0.0)";
    if (Object.is(x, -0))
        return "-0.0";
    const s = x.toString();
    return /[.eE]/.test(s) ? s : s + ".0";
}
/** Compile one `println` per value and read the printed lines back. */
async function printAll(values) {
    const source = `fn main() -> i32 {\n${values.map((v) => `  println(${v});`).join("\n")}\n  0\n}`;
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.wasm, "expected wasm output");
    let out = "";
    const instance = await instantiateRho(result.wasm.slice(), (text) => {
        out += text;
    });
    const main = instance.exports["main"];
    const live = instance.exports["__rho_live_objects"];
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
    it("specials print as nan, inf, -inf, 0 and -0", async () => {
        const printed = await printAll([
            "(0.0 / 0.0)",
            "(1.0 / 0.0)",
            "(-1.0 / 0.0)",
            "0.0",
            "-0.0",
        ]);
        assert.deepEqual(printed, ["nan", "inf", "-inf", "0", "-0"]);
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
async function runValue(body) {
    const result = compile(`fn main() -> i32 {\n${body}\n}\n`);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics)}`);
    const instance = await instantiateRho(result.wasm.slice(), () => { });
    const value = instance.exports["main"]();
    assert.equal(instance.exports["__rho_live_objects"](), 0);
    return value;
}
describe("float specials and literal pins", () => {
    it("prints -0.0 as -0 and 0.0 as 0", async () => {
        assert.deepEqual(await printAll(["-0.0", "0.0"]), ["-0", "0"]);
    });
    it("prints the division specials: 0.0/0.0 as nan, 1.0/0.0 as inf, -1.0/0.0 as -inf", async () => {
        assert.deepEqual(await printAll(["(0.0 / 0.0)", "(1.0 / 0.0)", "(-1.0 / 0.0)"]), [
            "nan",
            "inf",
            "-inf",
        ]);
    });
    it("overflows the literal 1e309 to inf", async () => {
        assert.deepEqual(await printAll(["1e309"]), ["inf"]);
    });
    it("prints the decimal exponent battery exactly, never in exponent notation", async () => {
        // The spec law: a magnitude is spelled out in full, so the -5..5 exponent
        // boundary and the 1e21 switch (17 significant digits) read positionally.
        const values = [1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e20, 1e21, 1e22];
        const printed = await printAll(values.map(floatLiteral));
        values.forEach((x, i) => assert.equal(printed[i], oracleFormat(x), `mismatch for ${x}`));
        assert.equal(printed[values.indexOf(1e21)], "1000000000000000000000");
        assert.equal(printed[values.indexOf(1e-5)], "0.00001");
        assert.equal(printed[values.indexOf(1e5)], "100000");
    });
    it("spells subnormals out in full, down to 5e-324", async () => {
        // The smallest double is 4.94e-324, whose shortest digits are `5e-324`;
        // printed positionally that is `0.` + 323 zeros + `5`.
        const printed = await printAll(["5e-324", "1e-323"]);
        assert.equal(printed[0], "0." + "0".repeat(323) + "5");
        assert.equal(printed[1], "0." + "0".repeat(322) + "1");
    });
    it("prints exact halves and other ties with no binary noise", async () => {
        const values = [0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.25, 0.125, 0.375, 65504];
        const printed = await printAll(values.map(floatLiteral));
        values.forEach((x, i) => assert.equal(printed[i], oracleFormat(x), `mismatch for ${x}`));
    });
    it("compares NaN false against everything, including itself", async () => {
        const value = await runValue(`  let n = 0.0 / 0.0;
  if n == n {
    return 1;
  }
  return 0;`);
        assert.equal(value, 0);
    });
    it("adds 0.1 + 0.2 to the exact double one ulp above 0.3", async () => {
        const value = await runValue(`  let x = 0.1 + 0.2;
  if x == 0.30000000000000004 {
    return 1;
  }
  return 0;`);
        assert.equal(value, 1);
    });
    it("does not spell inf or nan as literals: they are undefined variables", () => {
        for (const spelling of ["inf", "nan"]) {
            const res = check(`fn main() -> i32 {\n  let f: f64 = ${spelling};\n  return 0;\n}\n`);
            assert.equal(res.ok, false, `'${spelling}' must not resolve`);
            assert.ok(res.diagnostics.some((d) => d.message.includes(`undefined variable '${spelling}'`)), JSON.stringify(res.diagnostics));
        }
    });
});
//# sourceMappingURL=float-fmt.test.js.map