// std library tests: every public function of std/sort, std/text,
// std/hash, std/parse and std/math is called through the REAL compiler
// (multi-file projects importing the std sources), run in wasm, and
// checked from the Node side:
//  - fixed drivers print one line per case; this file asserts the exact
//    stdout lines (sort/text/hash/parse_int), recomputes the expected
//    values in JS (parse_f64: bit-for-bit vs parseFloat), or pins the
//    IEEE printed forms (math_edge: nan/inf/signed-zero spellings).
//  - seeded grids for parseF64 (bit-exact vs parseFloat) and the math
//    functions (ulp bounds vs the host libm) are generated here, compiled,
//    run and compared.
//  - every std source must already be formatter-clean; every run must
//    leave zero live heap objects.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  format,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(root, "std");
const testsDir = join(stdDir, "tests");

/** Compile + run one driver (or generated source) through the real pipeline. */
async function runDriver(source, entryPath) {
  const project = compileProject(source, {
    path: entryPath,
    resolve: (p, importingFile) => {
      try {
        return readFileSync(join(dirname(importingFile), p), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text;
}

function driverLines(name) {
  return runDriver(readFileSync(join(testsDir, name), "utf8"), join(testsDir, name));
}

/** rho's float printing is the shortest round-trip form; parse it back. */
function toNum(line) {
  if (line === "inf") return Infinity;
  if (line === "-inf") return -Infinity;
  if (line === "nan") return NaN;
  return Number(line);
}

const f64 = new Float64Array(2);
const u32 = new Uint32Array(f64.buffer);
function toBits(v) {
  f64[0] = v;
  return (BigInt(u32[1] >>> 0) << 32n) | BigInt(u32[0] >>> 0);
}
/** ulp distance between two doubles (0 when identical incl. signed zeros). */
function ulpDiff(a, b) {
  if (Object.is(a, b)) return 0;
  if (a !== a && b !== b) return 0;
  if (a === 0 && b === 0) return 0;
  let ba = toBits(a);
  let bb = toBits(b);
  if (ba < 0n) ba = -ba;
  if (bb < 0n) bb = -bb;
  return Number(ba > bb ? ba - bb : bb - ba);
}

// Deterministic LCG so the seeded grids never flake.
function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

// ----------------------------------------------------------- std sources --

describe("std sources are formatter-clean", () => {
  it("every .rho file under std/ (drivers included) is in canonical format", () => {
    const files = [];
    for (const f of readdirSync(stdDir)) {
      if (f.endsWith(".rho")) files.push(join(stdDir, f));
    }
    for (const f of readdirSync(testsDir)) {
      if (f.endsWith(".rho")) files.push(join(testsDir, f));
    }
    assert.ok(files.length >= 5, "expected the five std modules plus drivers");
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      assert.equal(format(src), src, `${f} is not formatter-clean`);
    }
  });
});

// ----------------------------------------------------------------- sort --

describe("std/sort", () => {
  it("sorts exactly, proves stability, and covers every helper's edges", async () => {
    const out = await driverLines("sort_api.rho");
    assert.deepEqual(out.split("\n"), [
      "stable=1302", // equal keys keep input tag order: 1,3 then 0,2
      "empty=",
      "single=9",
      "sorted-len=4",
      "desc=321",
      "desc-empty=0",
      "desc-single=7",
      "lb20=1 ub20=3", // 10 20 20 30: range [1, 3)
      "lb25=3 ub20miss=3", // missing value: both bounds at 3
      "lb5=0 ub35=4", // below all / above all
      "lb-empty=0 ub-empty=0",
      "ones=0..3", // all equal: full range
      "dedup=123 len=3",
      "dedup-empty=0",
      "dedup-single=7",
      "dedup-all=5 len=1",
      "rev=213", // sortBy never mutates its input (3,1,2 -> 2,1,3)
      "rev-single=7",
      "rev-empty=0",
      "fill-all=3 v=999",
      "fill-part=1 v=959",
      "fill-clamp=3 v=777",
      "fill-inverted=0 v=777",
      "copy=777 copylen=3", // the copy is independent; filling it left f alone
      "",
    ]);
  });

  it("sortBy is exact on a seeded random grid vs Array.prototype.sort", async () => {
    const rnd = makeRandom(4711);
    const cases = [];
    let src = 'import "../sort.rho";\n\nfn less(a: i32, b: i32) -> bool {\n  a < b\n}\n\nfn main() -> i32 {\n';
    for (let c = 0; c < 8; c++) {
      const n = 1 + Math.floor(rnd() * 40);
      const vals = [];
      let lit = `  let mut a${c}: Array[i32] = array_new();\n`;
      for (let i = 0; i < n; i++) {
        const v = Math.floor(rnd() * 20) - 10; // heavy duplication on purpose
        vals.push(v);
        lit += `  a${c}.push(${v});\n`;
      }
      src += lit + `  let s${c} = sort::sortBy(a${c}, less);\n`;
      for (let i = 0; i < n; i++) src += `  println(s${c}.get(${i}));\n`;
      cases.push([...vals].sort((a, b) => a - b));
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "sort_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    let k = 0;
    for (const sorted of cases) {
      for (const v of sorted) {
        assert.equal(Number(lines[k]), v, `grid row ${k}`);
        k++;
      }
    }
    assert.equal(k, lines.length, "one line per element");
  });
});

// ----------------------------------------------------------------- text --

describe("std/text", () => {
  it("covers every function's documented behavior and edge cases", async () => {
    const out = await driverLines("text_api.rho");
    assert.deepEqual(out.split("\n"), [
      "[a,,b]", // interior empty piece
      "[a,]", // trailing separator keeps a trailing empty piece
      "[,a]", // leading empty piece
      "[]", // empty string splits to one empty piece
      "[abc]", // empty separator: the whole string, one piece
      "[x,yy,z]",
      "[a,b,b]", // multibyte separator removed, content passes through
      "a-b|", // join; empty array -> ""; no trailing separator
      "solo",
      "[x y]", // all six ASCII whitespace kinds, interior kept
      "[]", // only whitespace -> empty
      "[hi][hi]",
      "[x\ty][]", // interior control chars are content; trim("") = ""
      "[\u00A0héllo]", // U+00A0 is NOT ASCII whitespace: untouched
      "ababab", // replaceAll("aaa", "a", "ab")
      "ba", // "aaa" -> "aa" -> "b": left-to-right, no re-examination
      "hello", // empty needle -> unchanged
      "bye", // whole-string needle
      "", // empty input
      "héLLo", // multibyte chars untouched by the byte-level replace
      "truetruefalsetrue", // startsWith: self / prefix / too long / empty
      "truetruefalsetrue", // endsWith: suffix / empty / too long / empty input
      "6", // indexOf "world" in "hello world"
      "0", // empty needle occurs at 0
      "none",
      "6", // char index of the emoji in "héllo 😀"
      "0", // "aaa" indexOf "aa" - first match wins
      "none",
      "truefalsetrue", // contains: hit / miss / empty needle
      "[ababab][][]", // repeat 3 / 0 / negative
      "[007][x..]",
      "[1234][··]", // already wide content / pad with a multibyte char
      "[é··]",
      "233", // codePointAt é = U+00E9
      "128512", // the emoji scalar
      "none",
      "[éllo 😀]", // substring by char index through multibyte content
      "[ab][bc]",
      "[][]", // start past end / empty string
      "HéLLO 123 XYZ", // ASCII a-z raised; é untouched
      "hÉllo 123 xyz", // ASCII A-Z lowered; É untouched
      "ä ö ü ß", // non-ASCII: untouched by the ASCII rule
      "",
      "",
    ]);
  });
});

// ----------------------------------------------------------------- hash --

describe("std/hash", () => {
  it("reproduces the canonical CRC-32 and FNV-1a vectors bit-exactly", async () => {
    const out = await driverLines("hash_vectors.rho");
    assert.deepEqual(out.split("\n"), [
      "cbf43926", // CRC-32("123456789") - the canonical check value
      "00000000", // CRC-32("")
      "e8b7be43", // CRC-32("a")
      "414fa339", // CRC-32("The quick brown fox ...")
      "3610a686", // CRC-32("hello")
      "811c9dc5", // FNV-1a-32("") - the offset basis
      "e40c292c", // FNV-1a-32("a")
      "bf9cf968", // FNV-1a-32("foobar")
      "4f9f2cab", // FNV-1a-32("hello")
      "cbf29ce484222325", // FNV-1a-64("") - the offset basis
      "af63dc4c8601ec8c", // FNV-1a-64("a") - the canonical vector
      "85944171f73967e8", // FNV-1a-64("foobar")
      "a430d84680aabd0b", // FNV-1a-64("hello")
      "8d272c32", // CRC-32 bytes of "héllo 😀"
      "7f7121cbd1d0a6ad", // FNV-1a-64 bytes of "héllo 😀"
      "8d272c32", // same bytes through the string path
      "7f7121cbd1d0a6ad",
      "01ce772d", // FNV-1a-32 bytes of "héllo 😀"
      "cbf29ce484222325", // empty Bytes: offset basis
      "00000000", // empty Bytes: CRC folds to 0
      "ffffffff", // u32Hex(-1): unsigned spelling
      "ffffffffffffffff", // u64Hex(-1)
      "00000001",
      "",
    ]);
    // And the JS reference implementations must agree bit-for-bit.
    function crc32(buf) {
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        table[n] = c;
      }
      let crc = -1;
      for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
      return (crc ^ -1) >>> 0;
    }
    function fnv1a32(buf) {
      let h = 2166136261;
      for (const b of buf) {
        h ^= b;
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }
    function fnv1a64(buf) {
      let h = 0xcbf29ce484222325n;
      for (const b of buf) {
        h ^= BigInt(b);
        h = (h * 1099511628211n) & 0xffffffffffffffffn;
      }
      return h;
    }
    const enc = (s) => Buffer.from(s, "utf8");
    const hex32 = (v) => v.toString(16).padStart(8, "0");
    const hex64 = (v) => v.toString(16).padStart(16, "0");
    assert.equal(hex32(crc32(enc("123456789"))), "cbf43926");
    assert.equal(hex64(fnv1a64(enc("a"))), "af63dc4c8601ec8c");
    assert.equal(hex32(fnv1a32(enc("a"))), "e40c292c");
    assert.equal(hex32(crc32(enc("hello"))), "3610a686");
    assert.equal(hex64(fnv1a64(enc("hello"))), "a430d84680aabd0b");
    assert.equal(hex32(fnv1a32(enc("hello"))), "4f9f2cab");
    assert.equal(hex32(crc32(enc("héllo 😀"))), "8d272c32");
    assert.equal(hex64(fnv1a64(enc("héllo 😀"))), "7f7121cbd1d0a6ad");
    assert.equal(hex32(fnv1a32(enc("héllo 😀"))), "01ce772d");
  });

  it("a program that imports hash but never calls it carries no hash code", async () => {
    const helloOnly = compileProject("fn main() -> i32 {\n  0\n}\n", {
      path: join(root, "main.rho"),
      resolve: () => null,
    });
    const unused = compileProject(
      'import "std/hash.rho";\n\nfn main() -> i32 {\n  0\n}\n',
      {
        path: join(root, "main.rho"),
        resolve: () => readFileSync(join(root, "std", "hash.rho"), "utf8"),
      },
    );
    assert.equal(helloOnly.result.ok, true);
    assert.equal(unused.result.ok, true);
    const base = helloOnly.result.wasm.length;
    const withImport = unused.result.wasm.length;
    // The import machinery costs a few bytes; every hash function, the CRC
    // table builder and the UTF-8 encoder are all unreachable and dropped.
    assert.ok(withImport - base < 200, `unused import grew wasm by ${withImport - base}`);
    const used = compileProject(
      'import "std/hash.rho";\n\nfn main() -> i32 {\n  hash::crc32("123456789")\n}\n',
      {
        path: join(root, "main.rho"),
        resolve: () => readFileSync(join(root, "std", "hash.rho"), "utf8"),
      },
    );
    assert.ok(used.result.wasm.length - base > 3000, "calling crc32 must pull the table machinery in");
  });
});

// ---------------------------------------------------------- parse: ints --

describe("std/parse integers", () => {
  it("covers signs, bounds, overflow, radix, prefixes and error positions", async () => {
    const out = await driverLines("parse_int.rho");
    assert.deepEqual(out.split("\n"), [
      "ok 0",
      "ok -2147483648", // exactly i32::MIN
      "ok 2147483647",
      "err integer out of range@0", // i32::MAX + 1
      "err integer out of range@0", // i32::MIN - 1
      "ok 42",
      "ok 7", // leading zeros accepted
      "err invalid digit@0", // leading whitespace rejected
      "err invalid digit@2", // trailing whitespace
      "err empty string@0",
      "err no digits@1", // bare "+"
      "err no digits@1", // bare "-"
      "err invalid digit@2", // junk after digits
      "err invalid digit@1", // '_' is not a digit
      "err invalid digit@2", // '.' is not a digit
      "ok 2147483647", // hex i32::MAX
      "ok -2147483648", // hex i32::MIN via the sign
      "err integer out of range@0", // unsigned wrap must NOT pass
      "ok 16", // 0x prefix
      "ok 255", // 0X prefix, case mixing
      "ok 255",
      "ok 16", // "10" in radix 16
      "err unsupported radix (use 10 or 16)@0", // radix 8 refused
      "err no digits@2", // bare "0x"
      "err invalid digit@2", // 'g' past 'f'
      "ok 9223372036854775807", // i64::MAX
      "ok -9223372036854775808", // exactly i64::MIN
      "err integer out of range@0", // i64::MAX + 1
      "err integer out of range@19", // i64::MIN - 1: caught at the last digit
      "ok -9223372036854775807",
      "ok 9223372036854775807", // hex i64::MAX
      "ok -9223372036854775808", // hex i64::MIN
      "ok 0",
      "",
    ]);
  });
});

// -------------------------------------------------------- parse: float --

const PARSE_F64_CASES = [
  "0", "-0", "0.0", "-0.0", "0.1", "1e-3", "0.5", "0.49999999999999994",
  "123.456", "-3.141592653589793", "9007199254740992", "9007199254740993",
  "1e23", "9.999999999999999e22", "1e22", "1e-22", "1e-23", "1e308",
  "1.7976931348623157e308", "1.7976931348623159e308", "1e309", "-1e309",
  "1e999", "1e-308", "2.2250738585072014e-308", "2.2250738585072011e-308",
  "5e-324", "4.9406564584124654e-324", "1e-325", "2.4703282292062327e-324",
  "-5e-324", "1.0000000000000002", "0.30000000000000004", "6.7e-308",
  "6.6e-308", ".25", "5.", "+3.5", "-.5", "e3", "1e", "1e+", "1.2.3",
  " 1", "1 ", "abc", "1x", "", "-", "123456789012345678901234567890.1234567890123456789e-50",
  "3.141592653589793238462643383279502884197169399375105820974944592307816406286",
  "100000e5",
];
// Cases where JS parseFloat would parse a PREFIX but std/parse is strict
// (the whole string must be the literal): the driver must report an error.
const PARSE_F64_STRICT_ERRORS = new Set([
  "1e", "1e+", "1.2.3", " 1", "1 ", "1x",
]);

describe("std/parse float", () => {
  it("matches parseFloat bit-for-bit on the hand-picked hard cases", async () => {
    const out = await driverLines("parse_f64.rho");
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, PARSE_F64_CASES.length, "one line per case");
    let checked = 0;
    for (let i = 0; i < PARSE_F64_CASES.length; i++) {
      const c = PARSE_F64_CASES[i];
      if (PARSE_F64_STRICT_ERRORS.has(c)) {
        assert.ok(lines[i].startsWith("err"), `case ${JSON.stringify(c)}: ${lines[i]}`);
        continue;
      }
      const expected = parseFloat(c);
      const got = toNum(lines[i]);
      const ok = Object.is(got, expected);
      assert.ok(ok, `case ${JSON.stringify(c)}: rho=${lines[i]} (${got}), js=${expected}`);
      if (ok) checked += 1;
    }
    assert.equal(checked, PARSE_F64_CASES.length - PARSE_F64_STRICT_ERRORS.size);
  });

  it("matches parseFloat bit-for-bit on a seeded 300-case grid", async () => {
    const rnd = makeRandom(20261212);
    const digitChar = (r) => "0123456789"[Math.floor(r * 10)];
    const cases = [];
    // Fast-path region: 1..17 mantissa digits, exponent -22..22.
    for (let i = 0; i < 80; i++) {
      const len = 1 + Math.floor(rnd() * 17);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 45) - 22;
      cases.push(rnd() < 0.5 ? `${d}.${d}e${e}` : `${d}e${e}`);
    }
    // Wide exponents: the exact bignum path.
    for (let i = 0; i < 80; i++) {
      const len = 1 + Math.floor(rnd() * 17);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 630) - 325;
      cases.push(`${d}.${d}e${e}`);
    }
    // Subnormal cluster.
    for (let i = 0; i < 50; i++) {
      let d = "";
      const len = 1 + Math.floor(rnd() * 8);
      for (let k = 0; k < len; k++) d += digitChar(rnd());
      cases.push(`0.${d}e-${323 + Math.floor(rnd() * 4)}`);
    }
    // Long mantissas with a sticky tail.
    for (let i = 0; i < 30; i++) {
      const len = 60 + Math.floor(rnd() * 20);
      let d = digitChar(0.1 + rnd() * 0.9);
      for (let k = 1; k < len; k++) d += digitChar(rnd());
      const e = Math.floor(rnd() * 640) - 320;
      cases.push(`${d}e${e}`);
    }
    // Signed spread.
    const signed = [];
    for (const c of cases) if (rnd() < 0.3) signed.push("-" + c);
    cases.push(...signed);
    cases.push("-0", "+0.5", ".25", "5.", "0.0");

    let src =
      'import "../parse.rho";\n\nfn showF(r: Result[f64, parse::ParseErr]) -> string {\n  match r {\n    Result::Ok(v) => {\n      let out = "${v}";\n      out\n    },\n    Result::Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
    for (const c of cases) src += `  println(showF(parse::parseF64("${c}")));\n`;
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "parse_f64_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, cases.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < cases.length; i++) {
      const expected = parseFloat(cases[i]);
      const got = toNum(lines[i]);
      if (!Object.is(got, expected)) {
        if (bad < 8) {
          console.log(`  parse grid: ${JSON.stringify(cases[i])} rho=${lines[i].slice(0, 40)} js=${expected}`);
        }
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${cases.length} grid cases off from parseFloat`);
  });
});

// ----------------------------------------------------------------- math --

const MATH_ULP_BOUNDS = {
  sqrt: 1, exp: 0, ln: 0, log10: 1, log2: 0, asin: 0, acos: 0, atan: 0,
  atan2: 0, sin: 1, cos: 1, tan: 1, pow: 3,
};

describe("std/math", () => {
  it("prints the IEEE specials exactly as the host would spell them", async () => {
    const out = await driverLines("math_edge.rho");
    const expected = [
      "nan", "nan", "nan", "nan", // sqrt/ln/log10/log2 of negatives
      "nan", "nan", "nan", "nan", // asin/acos past 1, atan2 NaN, NaN*s
      "-inf", "-inf", // ln(±0)
      "inf", "0", // exp overflow / underflow
      "-inf", "-inf", "inf", "0", "-0", "0", // pow signed-zero laws incl. ±0 bases
      "inf", "-inf", // 2^1024, (-2)^1025
      "-1546132562196034000000000000000000000000000000000", // pow(-3, 101)
      "1", "1", "-1", // pow(±1, huge) / (-1)^odd
      "nan", "0", "0", // pow(-2, 0.5), pow(5, -huge), pow(0.5, huge)
      "1.5707963267948966", "-1.5707963267948966", // atan2(±1, ±0)
      "1.5707963267948966", "3.141592653589793", "-3.141592653589793", // atan2(1,-0), atan2(±0,-1)
      "0", "-0", // atan2(±0, +0)
      "1.5707963267948966", "-1.5707963267948966", // 1e308 vs tiny / -tiny: folded quadrant
      "2.356194490192345", "-0.7853981633974483", // quadrant II and IV
      "-0", "-0", "-0", "-0", // signed zeros from sin/tan/atan/asin
      "2", "1", "1", "-7.5", // identity anchors
      "0", "0", "0", "0", "1", // ln/log10/log2(1), sin(0), cos(0)
      "",
    ];
    assert.deepEqual(out.split("\n"), expected);
  });

  it("stays within the documented ulp bounds on a seeded grid vs the host libm", async () => {
    const rnd = makeRandom(20261213);
    // A rho float literal: 17 significant digits always round-trips; the
    // "e+" spelling is normalized and a decimal point is always present.
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    const grid1 = [];
    for (let i = 0; i < 60; i++) grid1.push(lit(rnd() * 16 - 8));
    const grid2 = [];
    for (let i = 0; i < 60; i++) grid2.push(lit(rnd() * 202 - 101));
    for (const k of [0.5, 1, 1.5, Math.PI, 2 * Math.PI, 4 * Math.PI, 8 * Math.PI, 16 * Math.PI, 32 * Math.PI]) {
      grid2.push(lit(k), lit(-k));
    }
    const grid3 = [];
    for (let i = 0; i < 60; i++) grid3.push(lit(rnd() * 1454 - 745));
    const grid4 = [];
    for (let i = 0; i < 60; i++) {
      grid4.push(lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 600) - 300)));
    }
    const grid5 = [];
    for (let i = 0; i < 60; i++) {
      grid5.push(lit((0.1 + rnd() * 9.9) * Math.pow(10, Math.floor(rnd() * 620) - 320)));
    }
    grid5.push("5.0e-324", "2.2250738585072014e-308", "1.0e308", "1.7976931348623157e308");
    const grid6 = [];
    for (let i = 0; i < 40; i++) {
      const x = rnd() * 10 - 5;
      const y = Math.floor(rnd() * 30) - 15; // integer exponents: exactness law
      grid6.push([lit(x), `${y}.0`]);
    }
    for (let i = 0; i < 40; i++) {
      grid6.push([lit(0.1 + rnd() * 9.9), lit(rnd() * 4 - 2)]);
    }
    const grid7 = [];
    for (let i = 0; i < 40; i++) grid7.push(lit(rnd() * 2 - 1));
    const grid8 = [];
    for (let i = 0; i < 40; i++) grid8.push(lit(rnd() * 20 - 10));
    grid8.push("0.0", "-0.0", "1.0e18", "-1.0e18", "1.0e300");
    const grid9 = [];
    for (let i = 0; i < 30; i++) grid9.push([lit(rnd() * 10 - 5), lit(rnd() * 10 - 5)]);
    grid9.push(
      ["0.0", "0.0"], ["0.0", "-1.0"], ["-1.0", "0.0"], ["1.0", "1.0"],
      ["-1.0", "-1.0"], ["0.0", "1.0"], ["1.0", "0.0"], ["1.0e300", "1.0e300"],
      ["0.5", "0.5"],
    );

    let src = 'import "../math.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const v of grid1) {
      src += `  println(math::sin(${v}));\n  println(math::cos(${v}));\n`;
      expected.push(["sin", +v, Math.sin(+v)], ["cos", +v, Math.cos(+v)]);
    }
    for (const v of grid2) {
      src += `  println(math::sin(${v}));\n  println(math::tan(${v}));\n`;
      expected.push(["sin", +v, Math.sin(+v)], ["tan", +v, Math.tan(+v)]);
    }
    for (const v of grid3) {
      src += `  println(math::exp(${v}));\n`;
      expected.push(["exp", +v, Math.exp(+v)]);
    }
    for (const v of grid4) {
      src += `  println(math::ln(${v}));\n  println(math::log10(${v}));\n  println(math::log2(${v}));\n`;
      expected.push(["ln", +v, Math.log(+v)], ["log10", +v, Math.log10(+v)], ["log2", +v, Math.log2(+v)]);
    }
    for (const v of grid5) {
      src += `  println(math::sqrt(${v}));\n`;
      expected.push(["sqrt", +v, Math.sqrt(+v)]);
    }
    for (const [x, y] of grid6) {
      src += `  println(math::pow(${x}, ${y}));\n`;
      expected.push(["pow", `${x} ${y}`, Math.pow(+x, +y)]);
    }
    for (const v of grid7) {
      src += `  println(math::asin(${v}));\n  println(math::acos(${v}));\n`;
      expected.push(["asin", +v, Math.asin(+v)], ["acos", +v, Math.acos(+v)]);
    }
    for (const v of grid8) {
      src += `  println(math::atan(${v}));\n`;
      expected.push(["atan", +v, Math.atan(+v)]);
    }
    for (const [x, y] of grid9) {
      src += `  println(math::atan2(${x}, ${y}));\n`;
      expected.push(["atan2", `${x} ${y}`, Math.atan2(+x, +y)]);
    }
    src += "  0\n}";

    const out = await runDriver(src, join(testsDir, "math_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per grid point");
    const stats = {};
    let oi = 0;
    for (const [fn, input, exp] of expected) {
      const got = toNum(lines[oi]);
      oi++;
      const ulp = ulpDiff(got, exp);
      if (!stats[fn]) stats[fn] = { n: 0, exact: 0, max: 0, worst: "" };
      stats[fn].n += 1;
      if (ulp === 0) stats[fn].exact += 1;
      if (ulp > stats[fn].max) {
        stats[fn].max = ulp;
        stats[fn].worst = `${input}: rho=${got}, js=${exp}`;
      }
    }
    let report = "";
    for (const [fn, s] of Object.entries(stats)) {
      const bound = MATH_ULP_BOUNDS[fn];
      report += `  ${fn}: n=${s.n} bit-exact=${s.exact} maxUlp=${s.max} (bound ${bound})\n`;
      assert.ok(
        s.max <= bound,
        `${fn} exceeded its documented ulp bound (${s.max} > ${bound}) at ${s.worst}`,
      );
    }
    console.log("---- std/math grid vs host libm ----\n" + report);
  });
});

// ============================== second batch ==============================
// std/bytesio, std/bits, std/deque, std/pqueue, std/bitset, std/fmt,
// std/base64 and std/hex — the same shape as the first batch: fixed
// drivers with exact stdout, seeded grids cross-checked against JS
// references, DCE size checks, and a leak check on every compiled run.

// ---- JS references for the bit module (both orders, BigInt-exact) ----

// Writer step mirroring std/bits' 56-bit register with rho's exact spill
// points (at entry and after every chunk): appends whole bytes to `out`
// and returns the new (acc, n). The value and masks are BigInt.
function jsBitsPut(out, msb, acc, n, v, width) {
  const mask = width === 64 ? (1n << 64n) - 1n : (1n << BigInt(width)) - 1n;
  let val = v & mask;
  const spill = () => {
    while (n >= 8) {
      if (msb) {
        out.push(Number((acc >> BigInt(n - 8)) & 0xFFn));
        n -= 8;
      } else {
        out.push(Number(acc & 0xFFn));
        acc >>= 8n;
        n -= 8;
      }
    }
  };
  spill();
  let left = width;
  while (left > 0) {
    const room = 56 - n;
    const take = Math.min(left, room);
    if (msb) {
      const chunk = (val >> BigInt(left - take)) & ((1n << BigInt(take)) - 1n);
      acc = (acc << BigInt(take)) | chunk;
    } else {
      acc = acc | ((val & ((1n << BigInt(take)) - 1n)) << BigInt(n));
      val >>= BigInt(take);
    }
    n += take;
    left -= take;
    spill();
  }
  return [acc, n];
}

function jsBitsFlush(out, msb, acc, n) {
  if (n > 0) {
    let byte = acc & 0xFFn;
    if (msb) byte = (acc << BigInt(8 - n)) & 0xFFn;
    out.push(Number(byte));
  }
}

// Reader mirroring readBits64*: returns the unsigned field value.
function jsBitsRead(bytes, msb, bitPos, n) {
  if (n === 0) return 0n;
  if (n > 39) {
    if (msb) {
      const hi = jsBitsRead(bytes, true, bitPos, n - 32);
      const lo = jsBitsRead(bytes, true, bitPos + n - 32, 32);
      return (hi << 32n) | lo;
    }
    const lo = jsBitsRead(bytes, false, bitPos, 32);
    const hi = jsBitsRead(bytes, false, bitPos + 32, n - 32);
    return lo | (hi << 32n);
  }
  const off = bitPos & 7;
  const first = bitPos >>> 3;
  const need = Math.ceil((off + n) / 8);
  let v = 0n;
  if (msb) {
    for (let i = 0; i < need; i++) v = (v << 8n) | BigInt(bytes[first + i]);
    v = (v >> BigInt(need * 8 - off - n)) & ((1n << BigInt(n)) - 1n);
  } else {
    for (let i = need - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[first + i]);
    v = (v >> BigInt(off)) & ((1n << BigInt(n)) - 1n);
  }
  return v;
}

// rho prints i32/i64 signed; the grids expect the same spelling.
function signedBits(v, n) {
  return BigInt.asIntN(n, v).toString();
}

// ------------------------------------------------------------ bytesio --

describe("std/bytesio", () => {
  it("covers every reader, writer and cursor law with exact outputs", async () => {
    const out = await driverLines("bytesio_api.rho");
    assert.deepEqual(out.split("\n"), [
      "rem0=6 rem3=3 rem9=0",
      "exh0=false exh6=true exh9=true",
      "seek3=ok 3 seek6=ok 6",
      "seek-1=err seek out of range@0 seek7=err seek out of range@2",
      "skip2=ok 3 skip-1=err negative skip@0",
      "skipbig=err exhausted@4",
      "u8a=ok 0@1 u8b=ok 255@4",
      "u8end=err exhausted@4 u8neg=err exhausted@-1",
      "i8a=ok 127@2 i8b=ok -128@3 i8c=ok -1@4",
      "u16le=ok 4660@2 u16le8=ok 32768@4",
      "u16be4=ok 48879@6 u16be1=ok 4608@3",
      "u16short=err exhausted@5",
      "i16le=ok -32768@4 i16be=ok -16657@6",
      "u32le=ok -2147483648@4 u32be=ok 2147483647@8",
      "u32le8=ok -559038737@12",
      "u32short=err exhausted@9",
      "i32le=ok -2147483648@4 i32be=ok 2147483647@8",
      "u64le=ok -9223372036854775808@8 u64be=ok 9223372036854775807@16",
      "u64le16=ok 81985529216486895@24",
      "u64short=err exhausted@17",
      "i64le=ok -9223372036854775808@8 i64be=ok 9223372036854775807@16",
      "rb0=ok@2",
      "rb1=ok 1@1",
      "rb3=ok 52 18 171@6",
      "rbneg=err negative length@0",
      "rbexh=err exhausted@4",
      "wbytes=44 254 254 255 255 254 254 255 255 255 255 255 255 254 254 255 255 255 255 255 255 255 255 255 255 255 255 255 255 254 ",
      "wback=ok -2@22 ok -2@30",
      "wbdst=198 src=987",
      "chain=3:ABC:300",
      "",
    ]);
  });

  it("round-trips a seeded mixed-endian write/read stream vs JS", async () => {
    const rnd = makeRandom(8123);
    const stream = [];
    for (let i = 0; i < 60; i++) {
      const kind = Math.floor(rnd() * 6);
      if (kind === 0) stream.push(["u8", Math.floor(rnd() * 256), true]);
      else if (kind === 1) stream.push(["i16", Math.floor(rnd() * 65536) - 32768, rnd() < 0.5]);
      else if (kind === 2) stream.push(["u16", Math.floor(rnd() * 65536), rnd() < 0.5]);
      else if (kind === 3) stream.push(["i32", (rnd() * 2 ** 32) | 0, rnd() < 0.5]);
      else if (kind === 4) {
        stream.push(["i64", (BigInt(Math.floor(rnd() * 2 ** 31)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0), rnd() < 0.5]);
      } else {
        stream.push(["i64", (BigInt(Math.floor(rnd() * 2 ** 31)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0), rnd() < 0.5]);
      }
    }
    let src = 'import "../bytesio.rho";\n\nfn main() -> i32 {\n  let mut b = bytes_new();\n';
    for (const [kind, v, le] of stream) {
      const fnName = { u8: "writeU8", i16: le ? "writeI16LE" : "writeI16BE", u16: le ? "writeU16LE" : "writeU16BE", i32: le ? "writeI32LE" : "writeI32BE", i64: le ? "writeI64LE" : "writeI64BE" }[kind];
      src += `  bytesio::${fnName}(b, ${v});\n`;
    }
    src += "  let mut pos = 0;\n";
    for (const [kind, , le] of stream) {
      const fnName = { u8: "readU8", i16: le ? "readI16LE" : "readI16BE", u16: le ? "readU16LE" : "readU16BE", i32: le ? "readI32LE" : "readI32BE", i64: le ? "readI64LE" : "readI64BE" }[kind];
      src += `  match bytesio::${fnName}(b, pos) {\n    Result::Ok((v, next)) => {\n      println(v);\n      pos = next;\n    },\n    Result::Err(e) => {\n      println("err \${e.msg}");\n    },\n  }\n`;
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "bytesio_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, stream.length, "one line per stream item");
    for (let i = 0; i < stream.length; i++) {
      const [kind, v] = stream[i];
      assert.equal(lines[i], v.toString(), `stream item ${i} (${kind})`);
    }
  });
});

// ---------------------------------------------------------------- bits --

describe("std/bits", () => {
  it("pins the boundary reads, flush padding and error shapes", async () => {
    const out = await driverLines("bits_api.rho");
    assert.deepEqual(out.split("\n"), [
      "rem=64 rem13=51 rem65=0 rem99=0",
      "align0=0 align5=8 align8=8 alignneg=0",
      "m1_0=ok 0@1",
      "m4_0=ok 0@4",
      "m8_0=ok 15@8",
      "m8_4=ok 251@12",
      "m32_0=ok 263950354@32",
      "m32_7=ok -574093030@39",
      "m31_9=ok 999297588@40",
      "m0=ok 0@12",
      "l1_0=ok 1@1",
      "l4_0=ok 15@4",
      "l8_0=ok 15@8",
      "l8_4=ok 176@12",
      "l32_0=ok 311474959@32",
      "l32_7=ok 1747263862@39",
      "m39_0=ok 33785645338@39",
      "m40_0=ok 67571290676@40",
      "m64_0=ok 1133658139075704986@64",
      "m64_3=ok 1133658139075704986@64",
      "m64_end=ok 566829069537852493@63",
      "l39_0=ok 223649774351@39",
      "l40_0=ok 223649774351@40",
      "l64_0=ok -7316002813013607665@64",
      "l64_3=ok 1391342657586992993@64",
      "mexh=err exhausted@57",
      "mexh64=err exhausted@1",
      "lexh=err exhausted@64",
      "mneg=err exhausted@-1",
      "mwide=err bit width out of range@0",
      "mwide64=err bit width out of range@0",
      "mwide0=err bit width out of range@0",
      "tell0=0 spill0=0",
      "tell4=4 spill4=4",
      "tell8=8 spill8=0",
      "bytes8=6a",
      "msbpad=b0",
      "lsbpad=16",
      "zeroput=",
      "rt64m=ok -9223372036854775807@64",
      "rt64m33=ok 4294967296@33",
      "rt64l=ok -9223372036854775807@64",
      "rt64lhex=0100000000000080",
      "mask5=08",
      "maskneg=07",
      "al=5@8 byte=ok 96@16",
      "",
    ]);
  });

  // 520+ seeded cases per order: JS builds the fixtures, rho reads them
  // back, and every line is checked against the JS BitReader.
  for (const msb of [true, false]) {
    const order = msb ? "MSB" : "LSB";
    it(`reads ${order}-first widths 0..64 against the JS BitReader on a seeded grid`, async () => {
      const rnd = makeRandom(msb ? 41001 : 41002);
      const bytes = [];
      for (let i = 0; i < 48; i++) bytes.push(Math.floor(rnd() * 256));
      const total = 8 * bytes.length;
      const cases = [];
      for (let i = 0; i < 260; i++) {
        let n;
        const roll = rnd();
        if (roll < 0.05) n = 0;
        else if (roll < 0.55) n = 1 + Math.floor(rnd() * 32);
        else if (roll < 0.8) n = 33 + Math.floor(rnd() * 32);
        else n = [1, 31, 32, 39, 40, 63, 64][Math.floor(rnd() * 7)];
        const bitPos = Math.floor(rnd() * (total - n));
        cases.push([bitPos, n]);
      }
      let src = 'import "../bits.rho";\nimport "../bytesio.rho";\n\nfn show64(r: Result[(i64, i32), bytesio::BIOErr]) -> string {\n  match r {\n    Result::Ok((v, next)) => {\n      let out = "ok ${v}@${next}";\n      out\n    },\n    Result::Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn show32(r: Result[(i32, i32), bytesio::BIOErr]) -> string {\n  match r {\n    Result::Ok((v, next)) => {\n      let out = "ok ${v}@${next}";\n      out\n    },\n    Result::Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n  let mut b = bytes_new();\n';
      for (const byte of bytes) src += `  b.push(${byte});\n`;
      const expected = [];
      for (const [bitPos, n] of cases) {
        if (n <= 32) {
          src += `  println(show32(bits::readBits${order}(b, ${bitPos}, ${n})));\n`;
          expected.push(`ok ${signedBits(jsBitsRead(bytes, msb, bitPos, n), 32)}@${bitPos + n}`);
        } else {
          src += `  println(show64(bits::readBits64${order}(b, ${bitPos}, ${n})));\n`;
          expected.push(`ok ${signedBits(jsBitsRead(bytes, msb, bitPos, n), 64)}@${bitPos + n}`);
        }
      }
      src += "  0\n}\n";
      const out = await runDriver(src, join(testsDir, `bits_read_${order}_gen.rho`));
      const lines = out.split("\n").filter((s) => s !== "");
      assert.equal(lines.length, expected.length, "one line per read");
      for (let i = 0; i < expected.length; i++) {
        assert.equal(lines[i], expected[i], `read ${i} (${order} @${cases[i][0]} n=${cases[i][1]})`);
      }
    });

    it(`write/read round-trips ${order}-first on a seeded grid vs the JS BitWriter`, async () => {
      const rnd = makeRandom(msb ? 42001 : 42002);
      const cases = [];
      for (let i = 0; i < 260; i++) {
        const roll = rnd();
        let n;
        if (roll < 0.08) n = 0;
        else if (roll < 0.6) n = 1 + Math.floor(rnd() * 31);
        else if (roll < 0.75) n = 32;
        else if (roll < 0.9) n = 33 + Math.floor(rnd() * 31);
        else n = 64;
        let v;
        if (n === 0) v = 0n;
        else if (n <= 32) v = BigInt((rnd() * 2 ** 32) | 0);
        else v = (BigInt((rnd() * 2 ** 31) | 0) << 32n) | BigInt((rnd() * 2 ** 32) >>> 0);
        cases.push([n, v]);
      }
      let src = `import "../bits.rho";\nimport "../hex.rho";\n\nfn main() -> i32 {\n  let mut w = bits::writer${order}();\n`;
      // Emit puts in the same order the JS mirror consumes the cases: the
      // stream is order-sensitive, so no narrow/wide regrouping.
      for (const [n, v] of cases) {
        if (n <= 32) {
          src += `  w = bits::putBits${order}(w, ${BigInt.asIntN(32, v)}, ${n});\n`;
        } else {
          src += `  w = bits::putBits64${order}(w, ${BigInt.asIntN(64, v)}, ${n});\n`;
        }
      }
      src += "  let b = bits::flushBits(w);\n  println(hex::encode(b, false));\n  let mut pos = 0;\n";
      const jsBytes = [];
      let acc = 0n;
      let nb = 0;
      for (const [n, v] of cases) {
        [acc, nb] = jsBitsPut(jsBytes, msb, acc, nb, v, n);
      }
      jsBitsFlush(jsBytes, msb, acc, nb);
      const jsHex = Buffer.from(jsBytes).toString("hex");
      const expected = [jsHex];
      let rpos = 0;
      for (const [n, v] of cases) {
        src += `  match bits::readBits64${order}(b, pos, ${n}) {\n    Result::Ok((v, next)) => {\n      println(v);\n      pos = next;\n    },\n    Result::Err(_) => {\n      println("err");\n    },\n  }\n`;
        expected.push(signedBits(jsBitsRead(jsBytes, msb, rpos, n), 64));
        rpos += n;
      }
      src += "  0\n}\n";
      const out = await runDriver(src, join(testsDir, `bits_rt_${order}_gen.rho`));
      const lines = out.split("\n").filter((s) => s !== "");
      assert.equal(lines.length, expected.length, "one line per value plus the hex line");
      for (let i = 0; i < expected.length; i++) {
        assert.equal(lines[i], expected[i], `round-trip line ${i} (${order})`);
      }
    });
  }
});

// ---------------------------------------------------------------- deque --

describe("std/deque", () => {
  it("covers the empty laws, wraparound at cap 4/8, growth and aliasing", async () => {
    const out = await driverLines("deque_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty len=0 cap=4 isEmpty=true",
      "popEmpty front=None len=0",
      "popEmptyBack=None",
      "frontEmpty=None backEmpty=None",
      "single len=1 isEmpty=false front=Some(1) back=Some(1)",
      "singleF front=Some(2) back=Some(2)",
      "popSingle=0 isEmpty=true",
      "popBackSingle isEmpty=false",
      "cap4 len=4 cap=4 front=Some(1) back=Some(4)",
      "after2 len=2 front=Some(3)",
      "wrapBack len=4 front=Some(3) back=Some(6) cap=4",
      "seq=3456",
      "wrapFront len=4 front=Some(8) back=Some(4)",
      "seq2=8734",
      "grown cap=8 len=5 front=Some(10) back=Some(50)",
      "grown seq=10,20,30,40,50",
      "from front=Some(7) len=2",
      "from drained isEmpty=true len=0",
      "drained pop=None",
      "alias viewLen=1 a2Len=2 viewBack=Some(1)",
      "",
    ]);
  });

  it("mirrors a seeded operation grid against JS shift/unshift/push/pop", async () => {
    const rnd = makeRandom(20261214);
    const mirror = [];
    const expected = [];
    let src = 'import "../deque.rho";\n\nfn showOpt(v: Option[i32]) -> string {\n  match v {\n    Option::Some(n) => {\n      let out = "Some(${n})";\n      out\n    },\n    Option::None => {\n      let out = "None";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n  let d = deque::new(0);\n';
    for (let op = 0; op < 340; op++) {
      const roll = rnd();
      if (roll < 0.3) {
        const v = Math.floor(rnd() * 101) - 50;
        src += `  let d = deque::pushFront(d, ${v});\n`;
        mirror.unshift(v);
      } else if (roll < 0.6) {
        const v = Math.floor(rnd() * 101) - 50;
        src += `  let d = deque::pushBack(d, ${v});\n`;
        mirror.push(v);
      } else if (roll < 0.8) {
        src += '  let p = deque::popFront(d);\n  match p.v {\n    Option::Some(v) => {\n      println(v);\n    },\n    Option::None => {\n      println("N");\n    },\n  }\n  let d = p.d;\n';
        expected.push(mirror.length > 0 ? String(mirror.shift()) : "N");
      } else {
        src += '  let p = deque::popBack(d);\n  match p.v {\n    Option::Some(v) => {\n      println(v);\n    },\n    Option::None => {\n      println("N");\n    },\n  }\n  let d = p.d;\n';
        expected.push(mirror.length > 0 ? String(mirror.pop()) : "N");
      }
      src += "  println(deque::len(d));\n";
      expected.push(String(mirror.length));
      // Front/back snapshots land in the grid every 16 ops; the values are
      // computed on the JS side, so rho must agree exactly.
      if (op % 16 === 15) {
        const f = mirror.length > 0 ? `Some(${mirror[0]})` : "None";
        const b = mirror.length > 0 ? `Some(${mirror[mirror.length - 1]})` : "None";
        src += '  println("fb=${showOpt(deque::front(d))}/${showOpt(deque::back(d))}");\n';
        expected.push(`fb=${f}/${b}`);
      }
    }
    src += '  let arr = deque::toFrontArray(d);\n  let mut acc = "";\n  for x in arr {\n    acc += "${x}";\n  }\n  println(acc);\n  0\n}\n';
    expected.push(mirror.join(""));
    const out = await runDriver(src, join(testsDir, "deque_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per mirrored line");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `op ${i}`);
    }
  });
});

// --------------------------------------------------------------- pqueue --

describe("std/pqueue", () => {
  it("covers the empty laws, both comparator directions and duplicate keys", async () => {
    const out = await driverLines("pqueue_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty len=0 isEmpty=true peek=None",
      "popEmpty v=None len=0",
      "single len=1 peek=Some(42)",
      "popSingle v=Some(42) isEmpty=true",
      "filled len=6 peek=Some(1)",
      "asc=Some(1),Some(3),Some(3),Some(5),Some(8),Some(9)",
      "drained isEmpty=true len=0 peek=None",
      "desc=Some(8),Some(5),Some(3),Some(1)",
      "inter len=4 peek=Some(0)",
      "inter pops=0267 guard=4",
      "recKeys=1122",
      "recPoppedAll=true",
      "",
    ]);
  });

  it("pops a seeded duplicate-heavy grid in sorted multiset order", async () => {
    const rnd = makeRandom(20261215);
    const pushed = [];
    const lens = [];
    let src = 'import "../pqueue.rho";\n\nfn less(a: i32, b: i32) -> bool {\n  a < b\n}\n\nfn main() -> i32 {\n  let h = pqueue::new(less);\n';
    for (let i = 0; i < 220; i++) {
      const v = Math.floor(rnd() * 30) - 10; // heavy duplication on purpose
      src += `  let h = pqueue::push(h, ${v});\n`;
      pushed.push(v);
      if (i % 11 === 10) {
        lens.push(String(pushed.length));
        src += "  println(pqueue::len(h));\n";
      }
    }
    lens.push(String(pushed.length));
    src += "  println(pqueue::len(h));\n";
    src += '  let mut guard = 0;\n  let mut cur = h;\n  let mut acc = "";\n  while !pqueue::isEmpty(cur) && guard < 1000 {\n    guard += 1;\n    let r = pqueue::pop(cur);\n    match r.v {\n      Option::Some(v) => {\n        acc += "${v} ";\n      },\n      Option::None => {},\n    }\n    cur = r.h;\n  }\n  println(acc);\n  println(guard);\n  0\n}\n';
    const out = await runDriver(src, join(testsDir, "pqueue_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, lens.length + 2, "len snapshots + pops + guard");
    for (let i = 0; i < lens.length; i++) {
      assert.equal(lines[i], lens[i], `len snapshot ${i}`);
    }
    const pops = lines[lens.length].trim().split(/\s+/).filter((s) => s !== "").map(Number);
    const want = [...pushed].sort((a, b) => a - b);
    assert.equal(pops.length, want.length, "all elements popped");
    pops.sort((a, b) => a - b);
    assert.deepEqual(pops, want, "pop multiset equals the pushed multiset (equal keys in any order: the documented law)");
    assert.equal(lines[lens.length + 1], "220", "guard counts the pops");
  });
});

// --------------------------------------------------------------- bitset --

describe("std/bitset", () => {
  it("covers the boundary, negative, sparse, range, complement and Eq laws", async () => {
    const out = await driverLines("bitset_api.rho");
    assert.deepEqual(out.split("\n"), [
      "empty count=0 isEmpty=true words=0 t0=false",
      "boundary words=2 count=4",
      "t0=true t61=false t62=true t63=true t64=true t65=false",
      "flip63=false flip64=false count=2",
      "cleared isEmpty=true words=0",
      "negSetEq=true negTest=false negClearEq=true negFlipEq=true",
      "sparse words=46876 count=3 t2000000=true t2000001=false",
      "range words=2 count=10 t59=false t60=true t69=true",
      "clearRange count=5 t60=false t65=true",
      "clearBig isEmpty=true words=0",
      "invCount=0",
      "negRange count=3 t0=true t2=true t3=false",
      "union count=3",
      "inter count=1 t63=true t0=false",
      "diff count=2 t63=false t0=true",
      "diffBSame=true",
      "comp words=1 count=63 t0=true t62=true t63=false",
      "compEmptyEq=true",
      "eq=true ne=false ne3=true eqEmpty=true",
      "iterLen=3 first=1000000 last=3000001",
      "iterA=0,63,64 len=3",
      "iterEmpty=0",
      "",
    ]);
  });

  it("mirrors a seeded set/clear/flip/test grid and the set ops against JS", async () => {
    const rnd = makeRandom(20261216);
    const mirror = new Set();
    const expected = [];
    let src = 'import "../bitset.rho";\n\nfn main() -> i32 {\n  let s = bitset::new();\n';
    const pick = () => {
      const roll = rnd();
      if (roll < 0.75) return Math.floor(rnd() * 512);
      return 100000 + Math.floor(rnd() * 60) * 7919;
    };
    for (let op = 0; op < 300; op++) {
      const roll = rnd();
      const i = pick();
      if (roll < 0.4) {
        src += `  let s = bitset::set(s, ${i});\n`;
        mirror.add(i);
      } else if (roll < 0.6) {
        src += `  let s = bitset::clear(s, ${i});\n`;
        mirror.delete(i);
      } else if (roll < 0.8) {
        src += `  let s = bitset::flip(s, ${i});\n`;
        if (mirror.has(i)) mirror.delete(i);
        else mirror.add(i);
      } else {
        src += `  println(bitset::test(s, ${i}));\n`;
        expected.push(mirror.has(i) ? "true" : "false");
      }
      if (op % 10 === 9) {
        src += "  println(bitset::count(s));\n";
        expected.push(String(mirror.size));
      }
    }
    // A second set for the binary ops, built from a different stream.
    const mirrorT = new Set();
    for (let op = 0; op < 50; op++) {
      mirrorT.add(Math.floor(rnd() * 512));
    }
    src += "  let t = bitset::new();\n";
    for (const v of mirrorT) {
      src += `  let t = bitset::set(t, ${v});\n`;
    }
    const u = new Set([...mirror, ...mirrorT]);
    const inter = [...mirror].filter((v) => mirrorT.has(v));
    const diff = [...mirror].filter((v) => !mirrorT.has(v));
    const sorted = [...mirror].sort((a, b) => a - b);
    src += "  println(bitset::count(bitset::union(s, t)));\n";
    src += "  println(bitset::count(bitset::intersection(s, t)));\n";
    src += "  println(bitset::count(bitset::difference(s, t)));\n";
    src += "  println(bitset::union(s, t) == bitset::union(t, s));\n";
    src += "  let arr = bitset::bits(s);\n  println(arr.len());\n";
    expected.push(String(u.size), String(inter.length), String(diff.length), "true", String(mirror.size));
    // Keep every get provably in range: only ask for the last bit when the
    // mirror says the set is non-empty.
    if (mirror.size > 0) {
      src += "  println(arr.get(arr.len() - 1));\n";
      expected.push(String(sorted[sorted.length - 1]));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "bitset_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per mirrored line");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `line ${i}`);
    }
  });
});

// ------------------------------------------------------------------ fmt --

// The integer mirror of fmt's documented law: signed digits in the radix
// (BigInt exact), sign by negativity or plus, zero padding after the
// sign, width padding on the chosen side.
function jsFmtInt(v, radix, width, zero, plus, upper, left) {
  const neg = v < 0n;
  const mag = neg ? -v : v;
  let digits = mag.toString(radix);
  if (upper) digits = digits.toUpperCase();
  let body = (neg ? "-" : plus ? "+" : "") + digits;
  const need = width - body.length;
  if (need <= 0) return body;
  if (left) return body + " ".repeat(need);
  if (zero) return body.slice(0, neg || plus ? 1 : 0) + "0".repeat(need) + body.slice(neg || plus ? 1 : 0);
  return " ".repeat(need) + body;
}

describe("std/fmt", () => {
  it("pins the integer laws, the toFixed tie/sign laws, and the specials", async () => {
    const out = await driverLines("fmt_api.rho");
    assert.deepEqual(out.split("\n"), [
      "42",
      "0",
      "-42",
      "9223372036854775807",
      "-9223372036854775808",
      "-ff",
      "-21524111",
      "BEEF",
      "101",
      "-101",
      "10",
      "8",
      "+7",
      "-7",
      "[    42]",
      "[   -42]",
      "[1234567]",
      "[000042]",
      "[-00042]",
      "[42    ]",
      "[-42   ]",
      "3.141593",
      "3.14",
      "2.50",
      "-2.50",
      "0.50",
      "0.13",
      "-0.13",
      "0.19",
      "-0.19",
      "2.67",
      "1.00",
      "-1.00",
      "1000000000000000000000.00",
      "1000000000000000000000.000000",
      "0.00",
      "-0.00",
      "0.00",
      "9",
      "-9",
      "123456789",
      "123456789.122999995946884155273437500",
      "0.100000000000000005551115123",
      "0.500000000000000000000000000",
      "3",
      "[        3.50]",
      "[000000003.50]",
      "[-00000003.50]",
      "[+00000003.50]",
      "[+3.50       ]",
      "         nan",
      "         inf",
      "        -inf",
      "[     inf]",
      "[     inf]",
      "inf",
      "[abc]",
      "[   abc]",
      "[abc   ]",
      "[    ab]",
      "[    hé]",
      "[    hé]",
      "[    hi]",
      "[    ab]",
      "",
    ]);
  });

  it("matches BigInt.toString(radix) plus the padding law on a seeded integer grid", async () => {
    const rnd = makeRandom(20261217);
    const cases = [];
    for (let i = 0; i < 150; i++) {
      const which = Math.floor(rnd() * 4);
      let v;
      if (which === 0) v = BigInt(Math.floor(rnd() * 4294967296) - 2147483648) | 0n;
      else if (which === 1) v = BigInt(Math.floor(rnd() * 10 ** 18) - 10 ** 17);
      else if (which === 2) v = BigInt(Math.floor(rnd() * 2 ** 31) - 2 ** 30);
      else v = [0n, 1n, -1n, 9223372036854775807n, -9223372036854775807n, 255n, -255n][Math.floor(rnd() * 7)];
      const radix = [2, 8, 10, 16, 16, 10, 10][Math.floor(rnd() * 7)];
      const width = [0, 0, 1, 5, 8, 12][Math.floor(rnd() * 6)];
      const spec = {
        radix,
        width,
        zero: rnd() < 0.4 && width > 0,
        plus: rnd() < 0.3,
        upper: rnd() < 0.4,
        left: rnd() < 0.3,
      };
      cases.push([v, spec]);
    }
    let src = 'import "../fmt.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [v, s] of cases) {
      const lines = [
        `  let mut s = fmt::spec();`,
        `  s.radix = ${s.radix};`,
        `  s.width = ${s.width};`,
        `  s.zero = ${s.zero};`,
        `  s.plus = ${s.plus};`,
        `  s.upper = ${s.upper};`,
        `  s.left = ${s.left};`,
      ];
      const isI64 = v > 2147483647n || v < -2147483648n;
      if (isI64) lines.push(`  println(fmt::i64(${v}, s));`);
      else lines.push(`  println(fmt::i32(${v}, s));`);
      src += lines.join("\n") + "\n";
      expected.push(jsFmtInt(v, s.radix, s.width, s.zero, s.plus, s.upper, s.left));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_int_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `int case ${i} (${cases[i][0]} radix ${cases[i][1].radix})`);
    }
  });

  it("matches Node toFixed bit-for-bit on a seeded grid including exact dyadic ties", async () => {
    const rnd = makeRandom(20261218);
    const cases = [];
    const lit = (x) => x.toPrecision(17).replace("e+", "e");
    // Spread over decades below 1e21 (toFixed's exponential cutoff).
    for (let i = 0; i < 110; i++) {
      const mag = 10 ** (Math.floor(rnd() * 42) - 20); // 1e-20 .. 1e21
      const x = (0.1 + rnd() * 0.9) * mag * (rnd() < 0.5 ? -1 : 1);
      cases.push([x, Math.floor(rnd() * 28)]);
    }
    // Small-magnitude cluster (the interesting rounding lives here).
    for (let i = 0; i < 60; i++) {
      const x = (rnd() * 2 - 1) / (1 + Math.floor(rnd() * 1000));
      cases.push([x, Math.floor(rnd() * 10)]);
    }
    // Exact dyadic ties: x = j / 2^K with x * 10^p landing exactly on a
    // half — the case where the away-from-zero law is visible at all.
    let ties = 0;
    for (let attempt = 0; attempt < 4000 && ties < 40; attempt++) {
      const K = 1 + Math.floor(rnd() * 30);
      const j = 1 + Math.floor(rnd() * 4096);
      const p = Math.floor(rnd() * 8);
      const num = BigInt(j) * 10n ** BigInt(p) * 2n;
      const den = 1n << BigInt(K);
      if (num % den === 0n && ((num / den) & 1n) === 1n) {
        const x = j / 2 ** K;
        if (Math.abs(x * 10 ** p) < 1e21 && Number.isFinite(x)) {
          cases.push([x, p]);
          if (rnd() < 0.5) cases.push([-x, p]);
          ties++;
        }
      }
    }
    assert.ok(ties >= 25, `expected plenty of exact ties, got ${ties}`);
    // Known hard boundaries.
    for (const [x, p] of [[2.675, 2], [1.005, 2], [0.5, 0], [2.5, 0], [-2.5, 0], [8.5, 0], [-8.5, 0], [0.3, 2], [1e20, 2], [999999999999999999999, 1]]) {
      cases.push([x, p]);
    }
    // toFixed switches to exponential spelling at |x| >= 1e21 (the one
    // documented divergence); keep them out of the grid.
    const grid = cases.filter(([x]) => Math.abs(x) < 1e21);
    assert.ok(grid.length >= 180, `grid too small: ${grid.length}`);

    let src = 'import "../fmt.rho";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [x, p] of grid) {
      src += `  let mut s = fmt::spec();\n  s.prec = ${p};\n  println(fmt::f64(${lit(x)}, s));\n`;
      expected.push(x.toFixed(p));
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "fmt_f64_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 8) console.log(`  fmt grid: case ${i} (${grid[i][0]}, prec ${grid[i][1]}) rho=${lines[i]} js=${expected[i]}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${grid.length} fixed-format cases disagree with toFixed`);
  });
});

// ------------------------------------------------------ base64 and hex --

describe("std/base64 and std/hex", () => {
  it("pins the RFC vectors, every strict rejection and the string laws", async () => {
    const out = await driverLines("codec_api.rho");
    assert.deepEqual(out.split("\n"), [
      "e0=[]",
      "e1=Zg==",
      "e2=Zm8=",
      "e3=Zm9v",
      "e4=Zm9vYg==",
      "e5=Zm9vYmE=",
      "e6=Zm9vYmFy",
      "rt=ok 666f6f626172",
      "rt0=ok ",
      "b1=err invalid base64 length@1",
      "b2=err invalid base64 length@2",
      "b3=err invalid base64 length@3",
      "b4=err invalid character@1", // "Z===": the first = sits at group position 1
      "b5=err invalid base64 length@3",
      "b6=ok 666f61",
      "b7=err invalid base64 length@6",
      "b8=err invalid character@2",
      "b9=err invalid character@3",
      "b10=err invalid character@1",
      "b11=err invalid character@3",
      "b12=err invalid character@3",
      "b13=err invalid character@3",
      "b14=err invalid base64 length@5",
      "b15=ok 00",
      "b16=ok 001f",
      "b17=ok 0010",
      "s1=ok 68656c6c6f",
      "s2=hello",
      "s3=aMOpbGxv",
      "s4=err non-ascii content@1",
      "h1=666f6f626172",
      "h2=666F6F626172",
      "h3=4142",
      "h4=68c3a96c6c6f",
      "h5=",
      "d1=ok 00ff10",
      "d2=ok 00ff10",
      "d3=ok 00ff10",
      "d4=err odd length@1",
      "d5=err invalid hex digit@1",
      "d6=err invalid hex digit@3",
      "d7=err invalid hex digit@1",
      "d8=ok ",
      "d9=err odd length@3",
      "drt=ok 666f6f626172",
      "",
    ]);
  });

  it("encodes a seeded buffer grid exactly like Buffer.toString", async () => {
    const rnd = makeRandom(20261219);
    const buffers = [];
    for (let i = 0; i < 170; i++) {
      const n = i < 12 ? i : Math.floor(rnd() * 90);
      const buf = [];
      for (let k = 0; k < n; k++) buf.push(Math.floor(rnd() * 256));
      buffers.push(buf);
    }
    buffers.push(Array.from({ length: 300 }, (_, k) => (k * 7 + 3) % 256));
    buffers.push(Array.from({ length: 297 }, () => Math.floor(Math.random() * 256)));
    let src = 'import "../base64.rho";\nimport "../hex.rho";\n\nfn main() -> i32 {\n';
    for (const buf of buffers) {
      src += "  let mut b = bytes_new();\n";
      for (const byte of buf) src += `  b.push(${byte});\n`;
      src += '  println(base64::encode(b));\n';
      src += '  println(hex::encode(b, false));\n';
      src += '  println(hex::encode(b, true));\n';
      src += '  match base64::decode(base64::encode(b)) {\n    Result::Ok(back) => {\n      println(hex::encode(back, false));\n    },\n    Result::Err(e) => {\n      println("err \${e.msg}");\n    },\n  }\n';
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "codec_grid_gen.rho"));
    // Empty buffers legitimately print empty lines; drop only the trailing
    // newline artifact, never interior lines.
    const splitAll = out.split("\n");
    splitAll.pop();
    const lines = splitAll;
    const expected = [];
    for (const buf of buffers) {
      const b64 = Buffer.from(buf).toString("base64");
      const hexLower = Buffer.from(buf).toString("hex");
      expected.push(b64, hexLower, hexLower.toUpperCase(), hexLower);
    }
    assert.equal(lines.length, expected.length, "four lines per buffer");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `buffer case ${i}`);
    }
  });

  it("decodes strict hex on a seeded grid, rejects at the documented positions", async () => {
    const rnd = makeRandom(20261220);
    const cases = [];
    for (let i = 0; i < 60; i++) {
      const n = Math.floor(rnd() * 40) * 2;
      let s = "";
      for (let k = 0; k < n; k++) s += "0123456789abcdefABCDEF"[Math.floor(rnd() * 22)];
      cases.push([s, true]);
      if (rnd() < 0.4) {
        const bad = [...s];
        if (bad.length > 0) {
          const at = Math.floor(rnd() * bad.length);
          bad[at] = "gZ-_ !"[Math.floor(rnd() * 6)];
          cases.push([bad.join(""), false]);
        }
      }
    }
    cases.push(["0", false], ["0g", false], ["", true], [" 0", false], ["fF", true]);
    let src = 'import "../hex.rho";\n\nfn showH(r: Result[Bytes, hex::HexErr]) -> string {\n  match r {\n    Result::Ok(b) => {\n      let out = "ok " + hex::encode(b, false);\n      out\n    },\n    Result::Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [s, ok] of cases) {
      src += `  println(showH(hex::decode("${s}")));\n`;
      if (ok) {
        const buf = Buffer.from(s, "utf8");
        // Re-derive the bytes from the hex text itself.
        const pairs = s.match(/../g) ?? [];
        const bytes = pairs.map((p) => parseInt(p, 16));
        expected.push("ok " + Buffer.from(bytes).toString("hex"));
      } else if (s.length % 2 === 1) {
        expected.push(`err odd length@${[...s].length}`);
      } else {
        const chars = [...s];
        const at = [...chars].findIndex((c) => !/[0-9a-fA-F]/.test(c));
        expected.push(`err invalid hex digit@${at}`);
      }
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "hex_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `hex case ${i} (${cases[i][0]})`);
    }
  });

  it("round-trips 1 MiB of seeded bytes through base64 within one driver", async () => {
    // The same LCG on both sides; the driver encodes and decodes 1 MiB and
    // reports length and checksum, JS recomputes both from its own buffer.
    const lcgSeed = 123456789;
    const buf = Buffer.alloc(1048576);
    let seed = lcgSeed;
    for (let i = 0; i < buf.length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) | 0;
      buf[i] = (seed >>> 24) & 0xFF;
    }
    let src = 'import "../base64.rho";\n\nfn main() -> i32 {\n  let mut b = bytes_new();\n  let mut seed = 123456789;\n  let mut i = 0;\n  while i < 1048576 {\n    seed = seed * 1103515245 + 12345;\n    b.push(seed >> 24 & 0xFF);\n    i += 1;\n  }\n  let enc = base64::encode(b);\n  println("encLen=${enc.len()}");\n  match base64::decode(enc) {\n    Result::Ok(back) => {\n      let mut sum = 0;\n      let mut j = 0;\n      while j < back.len() {\n        sum += back.get(j);\n        j += 1;\n      }\n      println("backLen=${back.len()} sum=${sum}");\n    },\n    Result::Err(e) => {\n      println("err ${e.msg}");\n    },\n  }\n  0\n}\n';
    const out = await runDriver(src, join(testsDir, "codec_1mib_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    let sum = 0;
    for (const byte of buf) sum += byte;
    assert.deepEqual(lines, [
      `encLen=${Math.ceil(buf.length / 3) * 4}`,
      `backLen=${buf.length} sum=${sum}`,
    ]);
  });
});

// ----------------------------------------------------------------- DCE --
//
// The first suite's law, extended to every new unit: importing a module
// without calling anything must not move its code into the wasm (only the
// import machinery itself may cost a few bytes), and actually calling one
// function must pull the unit in.

describe("std second batch: unused imports stay out of the binary", () => {
  // One row per unit: a type-correct i32 call that forces the unit into
  // the binary, the measured bound for importing without calling (the
  // residual cost is the import machinery plus any string literals the
  // emitter retains from dropped functions — the same baseline the
  // std/hash observation documents), and the minimum growth a real call
  // must produce.
  const CASES = [
    ["bytesio", "bytesio::remaining(bytes_new(), 0)", 400, 1000],
    ["bits", "let w = bits::putBits64MSB(bits::writerMSB(), 7, 3);\n  if bits::bitTell(w) == 3 {\n    1\n  } else {\n    0\n  }", 400, 400],
    ["deque", "deque::capacity(deque::new(0))", 400, 1000],
    ["pqueue", "if pqueue::isEmpty(pqueue::new(fn(a: i32, b: i32) -> bool {\n  a < b\n})) {\n  1\n} else {\n  0\n}", 400, 1000],
    ["bitset", "if bitset::isEmpty(bitset::new()) {\n  1\n} else {\n  0\n}", 400, 1000],
    ["fmt", "fmt::i32(7, fmt::spec()).len()", 400, 1000],
    ["base64", "base64::encodeStr(\"\").len()", 400, 1000],
    ["hex", "hex::encodeStr(\"\", false).len()", 400, 1000],
  ];
  const helloOnly = compileProject("fn main() -> i32 {\n  0\n}\n", {
    path: join(root, "main.rho"),
    resolve: () => null,
  });
  assert.equal(helloOnly.result.ok, true);
  const base = helloOnly.result.wasm.length;
  // Resolve every import relative to the importing file (the loader's own
  // law): the root's "std/<name>.rho" and a unit's sibling imports both
  // land on the real files.
  const readStd = (p, from) => readFileSync(join(dirname(from), p), "utf8");

  for (const [name, call, maxUnused, minUsed] of CASES) {
    it(`${name}: import-without-call adds nothing, calling pulls it in`, () => {
      const unused = compileProject(`import "std/${name}.rho";\n\nfn main() -> i32 {\n  0\n}\n`, {
        path: join(root, "main.rho"),
        resolve: readStd,
      });
      assert.equal(unused.result.ok, true, "unused-import program compiles");
      const unusedDelta = unused.result.wasm.length - base;
      assert.ok(
        unusedDelta < maxUnused,
        `${name}: unused import grew wasm by ${unusedDelta} (documented bound ${maxUnused})`,
      );
      const used = compileProject(`import "std/${name}.rho";\n\nfn main() -> i32 {\n  ${call}\n}\n`, {
        path: join(root, "main.rho"),
        resolve: readStd,
      });
      assert.equal(used.result.ok, true, "calling program compiles");
      const usedDelta = used.result.wasm.length - base;
      assert.ok(
        usedDelta > minUsed,
        `${name}: calling grew wasm by only ${usedDelta} (expected > ${minUsed})`,
      );
      console.log(`  dce ${name}: unused +${unusedDelta}B (bound ${maxUnused}), calling +${usedDelta}B`);
    });
  }
});
