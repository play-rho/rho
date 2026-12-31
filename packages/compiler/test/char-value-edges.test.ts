import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The char value law's run pins — the primitive's own edges, which the
 * suites that use chars as a vehicle never pin for the char itself. The
 * spec's cast table (spec/reference/statements.md) holds every face here:
 *
 * - ordering: chars compare by scalar value across the whole range —
 *   ASCII, the Latin-1 accented block, the astral plane, U+10FFFF at the
 *   top — and equal chars answer the non-strict pair only;
 * - the exact scalar codes behind the escape spellings: the plain escapes
 *   (\n, \t, \\, \') and the \\u{...} forms name the same scalar as the
 *   written character;
 * - the numeric casts by their table rows: `char -> i32` is the scalar
 *   value; `char -> byte` is the low 8 bits — the modulo-256 edge an
 *   astral scalar shows plainly (U+1D11E lands on 30); `byte -> char` is
 *   the Latin-1 code point, so the round trip is exact;
 * - `char -> string` is the one heap-answer cast: a fresh one-character
 *   string with the scalar's UTF-8 encoding, byte-equal to the written
 *   literal (four bytes for an astral scalar);
 * - the composite faces: match arms pick the astral arm, Map[char, T]
 *   hashes by scalar content, Set[char] dedups by content — beside the
 *   checker's cast-refusal rows (checker.test.ts holds the rejected
 *   cells: char -> i64/u32/f32/f64, with the two-step spelling as the
 *   named fix, whose run face is pinned here).
 *
 * Every run ends leak-free — the string cast, the map and the set own
 * heap blocks whose loss the counter would show.
 */

async function runMain(source: string): Promise<number | bigint> {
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
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
  const ret = (instance.exports["main"] as () => unknown)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the program must end with zero live objects");
  return ret as number | bigint;
}

describe("char ordering: the scalar ladder", () => {
  it("ASCII, Latin-1, astral and the top scalar order strictly upward", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let a = 'A';
        let z = 'z';
        let em = '\\u{00E9}';
        let ast = '𝄞';
        let top = '\\u{10FFFF}';
        let mut h = 0;
        if a < z { h += 1; }
        if z < em { h += 10; }
        if em < ast { h += 100; }
        if ast < top { h += 1000; }
        if 'A' < 'a' { h += 10000; }
        return h;
      }
    `);
    assert.equal(ran, 11111);
  });

  it("equal chars answer the non-strict pair only", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let a = 'q';
        let b = 'q';
        let mut h = 0;
        if a == b { h += 1; }
        if !(a < b) { h += 10; }
        if a <= b { h += 100; }
        if a >= b { h += 1000; }
        if !(a > b) { h += 10000; }
        return h;
      }
    `);
    assert.equal(ran, 11111);
  });
});

describe("char escapes name the same scalar as the written character", () => {
  it("the plain escapes carry their control and punctuation codes", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let nl = '\\n';
        let tab = '\\t';
        let bs = '\\\\';
        let sq = '\\'';
        return (nl as i32) * 1000 + (tab as i32) * 100 + (bs as i32) * 10 + (sq as i32);
      }
    `);
    assert.equal(ran, 11859);
  });

  it("the \\u spelling and the written character are one value, at every width", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let mut h = 0;
        if '\\n' == '\\u{000A}' { h += 1; }
        if 'é' == '\\u{00E9}' { h += 10; }
        if '𝄞' == '\\u{1D11E}' { h += 100; }
        if '\\u{10FFFF}' == '\\u{10FFFF}' { h += 1000; }
        return h;
      }
    `);
    assert.equal(ran, 1111);
  });

  it("the exact scalar codes ride the i32 cast", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let mut h = 0;
        if ('A' as i32) == 65 { h += 1; }
        if ('é' as i32) == 233 { h += 10; }
        if ('𝄞' as i32) == 119070 { h += 100; }
        if ('\\u{10FFFF}' as i32) == 1114111 { h += 1000; }
        return h;
      }
    `);
    assert.equal(ran, 1111);
  });
});

describe("the numeric casts by their table rows", () => {
  it("char -> i32 is the scalar value; the two-step spelling reaches f64", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let c = 'A';
        let f = c as i32 as f64;
        let mut h = 0;
        if (c as i32) == 65 { h += 1; }
        if f == 65.0 { h += 10; }
        if (c as i32 as i64) == 65i64 { h += 100; }
        return h;
      }
    `);
    assert.equal(ran, 111);
  });

  it("char -> byte is the low 8 bits: the Latin-1 code point, and the astral edge lands on its residue", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let em = '\\u{00E9}';
        let ast = '𝄞';
        let mut h = 0;
        if (em as byte) as i32 == 233 { h += 1; }
        if (ast as byte) as i32 == 30 { h += 10; }
        return h;
      }
    `);
    assert.equal(ran, 11);
  });

  it("byte -> char is the Latin-1 code point and the round trip is exact", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let c = (200 as byte) as char;
        let mut h = 0;
        if c == '\\u{00C8}' { h += 1; }
        if (c as byte) == 200 as byte { h += 10; }
        if ((97 as byte) as char) == 'a' { h += 100; }
        return h;
      }
    `);
    assert.equal(ran, 111);
  });

  it("char -> string is the UTF-8 encoding: one scalar, four bytes for the astral", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let x = 'x' as string;
        let em = 'é' as string;
        let ast = '𝄞' as string;
        let mut h = 0;
        if x == "x" { h += 1; }
        if em == "é" { h += 10; }
        if ast == "𝄞" { h += 100; }
        if x.len() == 1 { h += 1000; }
        if ast.len() == 4 { h += 10000; }
        if em.charsCount() == 1 { h += 100000; }
        return h;
      }
    `);
    assert.equal(ran, 111111);
  });
});

describe("the composite faces", () => {
  it("match arms pick the exact scalar, the astral arm included", async () => {
    const ran = await runMain(`
      fn pick(c: char) -> i32 {
        match c {
          'a' => { return 1; }
          '𝄞' => { return 2; }
          _ => { return 3; }
        }
      }
      fn main() -> i32 {
        return pick('𝄞') * 100 + pick('a') * 10 + pick('z');
      }
    `);
    assert.equal(ran, 213);
  });

  it("Map[char, T] hashes by scalar content and Set[char] dedups by it", async () => {
    const ran = await runMain(`
      fn main() -> i32 {
        let mut m: Map[char, i32] = Map.new();
        m.set('é', 1);
        m.set('\\u{00E9}', 9);
        m.set('a', 2);
        let mut s: Set[char] = Set.new();
        s.add('é');
        s.add('\\u{00E9}');
        let mut h = 0;
        match m.get('é') { Some(v) => { if v == 9 { h += 1; } } None => {} }
        match m.get('a') { Some(v) => { if v == 2 { h += 10; } } None => {} }
        if m.len() == 2 { h += 100; }
        if s.len() == 1 { h += 1000; }
        return h;
      }
    `);
    assert.equal(ran, 1111);
  });
});
