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
