import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * Compile, run `main`, and assert its return value AND zero live objects at
 * exit — string decoding builds fresh arrays and Options on every path, so
 * leak safety is part of each assertion, not a separate test.
 */
async function runMain(
  source: string,
  expected: number | bigint,
  wantOutput?: string,
): Promise<string> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);

  let out = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    out += t;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  if (wantOutput !== undefined) {
    assert.equal(out, wantOutput);
  }
  return out;
}

/** Compile, run `main` over the given stdin bytes, assert value + no leaks. */
async function runWithStdin(
  input: Uint8Array,
  source: string,
  expected: number | bigint,
): Promise<number> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.wasm, "expected wasm output");
  let pos = 0;
  const instance = await instantiateRho(
    result.wasm.slice(),
    () => {},
    () => {
      if (pos >= input.length) return null;
      const chunk = input.subarray(pos, Math.min(pos + 64, input.length));
      pos += chunk.length;
      return chunk;
    },
  );
  const main = instance.exports["main"] as () => number;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(value, expected);
  assert.equal(live(), 0);
  return value;
}

/** The std-rooted compile the bare primitive contracts run through. */
function rejectInStd(source: string, messagePart: string): void {
  const result = check(source, {
    path: "/toolchain/std/unit.rho",
    scopes: [
      {
        dir: "/toolchain",
        dependencies: [{ name: "std", root: "/toolchain/std" }],
      },
    ],
  });
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

describe("strings: for over a string", () => {
  it("iterates ASCII, one char per element", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut n = 0;
        let mut sum = 0;
        for c in "hello" {
          n += 1;
          sum += c as i32;
        }
        return n * 1000 + sum;
      }
    `,
      5 * 1000 + 532,
    );
  });

  it("iterates 'héllo' as 5 chars over 6 bytes, é intact", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut n = 0;
        let mut accent = 0;
        for c in "héllo" {
          n += 1;
          if c as i32 == 233 {
            accent = 1;
          }
        }
        return n * 10 + accent;
      }
    `,
      51,
    );
  });

  it("iterates a 4-byte emoji as one char", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut n = 0;
        for c in "a😀b" {
          n += 1;
          if c as i32 == 128512 {
            return n;
          }
        }
        return 0;
      }
    `,
      2,
    );
  });

  it("iterates the empty string zero times without leaking", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut n = 0;
        for c in "" {
          n += 1;
        }
        return n;
      }
    `,
      0,
    );
  });

  it("the loop variable interpolates like any char", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut acc = "";
        for c in "ab" {
          acc = acc + "[\${c}]";
        }
        if acc == "[a][b]" {
          return 1;
        }
        return 0;
      }
    `,
      1,
      "",
    );
  });

  it("each invalid stdin byte yields one U+FFFD scalar", async () => {
    // 0xFF alone: not a lead of anything -> one replacement scalar.
    await runWithStdin(
      Uint8Array.from([0xff]),
      `
      fn main() -> i32 {
        let s = match readLine() { Some(t) => t, None => "" };
        let mut n = 0;
        let mut cp = 0;
        for c in s {
          n += 1;
          cp = c as i32;
        }
        return n * 100000 + cp;
      }
    `,
      1 * 100000 + 65533,
    );
  });

  it("a truncated two-byte sequence at end of line yields the lead's U+FFFD", async () => {
    // 'a' decodes; the lone 0xC3 lead has no continuation behind it -> one
    // U+FFFD, and the walk ends at the string's end.
    await runWithStdin(
      Uint8Array.from([0x61, 0xc3]),
      `
      fn main() -> i32 {
        let s = match readLine() { Some(t) => t, None => "" };
        return s.charsCount();
      }
    `,
      2,
    );
  });

  it("a stray continuation byte decodes to U+FFFD next to real chars", async () => {
    await runWithStdin(
      Uint8Array.from([0x78, 0x80, 0x0a]),
      `
      fn main() -> i32 {
        let s = match readLine() { Some(t) => t, None => "" };
        let a = s.charAt(0);
        let b = s.charAt(1);
        match a {
          Some(ca) => {
            match b {
              Some(cb) => {
                if ca == 'x' && cb as i32 == 65533 {
                  return 1;
                }
                return 2;
              }
              None => {
                return 3;
              }
            }
          }
          None => {
            return 4;
          }
        }
      }
    `,
      1,
    );
  });
});

describe("strings: chars()", () => {
  it("materializes a snapshot array of the scalars", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let cs = "aé😀".chars();
        let c0 = cs.get(0) as i32;
        let c1 = cs.get(1) as i32;
        let c2 = cs.get(2) as i32;
        if c0 == 97 && c1 == 233 {
          return c2;
        }
        return 0;
      }
    `,
      128512,
    );
  });

  it("the empty string yields an empty array", async () => {
    await runMain(
      `
      fn main() -> i32 {
        return "".chars().len();
      }
    `,
      0,
    );
  });

  it("the snapshot stays valid while a longer string is built alongside", async () => {
    // Strings are immutable values, so the snapshot cannot go stale; the point
    // of the run is the RC discipline across the two arrays.
    await runMain(
      `
      fn main() -> i32 {
        let s = "abc";
        let cs = s.chars();
        let t = s + "d";
        let mut sum = 0;
        for c in cs {
          sum += c as i32;
        }
        return sum + t.charsCount();
      }
    `,
      97 + 98 + 99 + 4,
    );
  });

  it("the free-function form shares the builtin", async () => {
    await runMain(
      `
      fn main() -> i32 {
        return "hé".chars().len();
      }
    `,
      2,
    );
  });
});

describe("strings: charAt()", () => {
  it("indexes by characters, not bytes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "héllo";
        match s.charAt(1) {
          Some(c) => {
            if c == 'é' {
              return 1;
            }
            return 2;
          }
          None => {
            return 3;
          }
        }
      }
    `,
      1,
    );
  });

  it("reaches the last char of a mixed-width string", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "a😀b";
        match s.charAt(2) {
          Some(c) => {
            if c == 'b' {
              return 1;
            }
            return 2;
          }
          None => {
            return 3;
          }
        }
      }
    `,
      1,
    );
  });

  it("returns None past the end, on the empty string, and for a negative index", async () => {
    await runMain(
      `
      fn probe(s: string, i: i32) -> i32 {
        match s.charAt(i) {
          Some(_) => {
            return 1;
          }
          None => {
            return 0;
          }
        }
      }
      fn main() -> i32 {
        let past = probe("hé", 2);
        let empty = probe("", 0);
        let negative = probe("ab", -1);
        return past * 100 + empty * 10 + negative;
      }
    `,
      0,
    );
  });

  it("has a free-function form returning Option[char]", async () => {
    await runMain(
      `
      fn main() -> i32 {
        match "é".charAt( 0) {
          Some(c) => {
            return c as i32;
          }
          None => {
            return 0;
          }
        }
      }
    `,
      233,
    );
  });
});

describe("strings: charsCount()", () => {
  it("counts scalars where len() counts bytes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "héllo";
        return s.charsCount() * 100 + s.len();
      }
    `,
      5 * 100 + 6,
    );
  });

  it("counts 4-byte scalars as one", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "😀😀";
        return s.charsCount() * 100 + s.len();
      }
    `,
      2 * 100 + 8,
    );
  });

  it("counts zero for the empty string", async () => {
    await runMain(`fn main() -> i32 { return "".charsCount(); }`, 0);
  });

  it("agrees with chars().len() on invalid input too", async () => {
    // 0xFF -> one U+FFFD, 0x80 -> one U+FFFD, 'a' -> 'a': three characters.
    await runWithStdin(
      Uint8Array.from([0xff, 0x80, 0x61, 0x0a]),
      `
      fn main() -> i32 {
        let s = match readLine() { Some(t) => t, None => "" };
        let cs = s.chars();
        return s.charsCount() * 10 + cs.len();
      }
    `,
      3 * 10 + 3,
    );
  });

  it("has a free-function form", async () => {
    await runMain(`fn main() -> i32 { return "😀a".charsCount(); }`, 2);
  });
});

describe("strings: type checking", () => {
  it("rejects charAt with a non-i32 index", () => {
    reject(
      `fn main() -> i32 {
        let s = "ab";
        match s.charAt("x") {
          Some(_) => {
            return 1;
          }
          None => {
            return 0;
          }
        }
      }`,
      "String.charAt index",
    );
  });

  it("rejects str_chars on a non-string", () => {
    // The gated vocabulary's free-call law: the bare primitive refuses with
    // the twin named (the surface voice for `a.chars()` on an Array is the
    // no-method error).
    rejectInStd(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new();
        return str_chars(a).len();
      }`,
      "unknown function 'str_chars' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write 's.chars()'",
    );
  });
});

describe("strings: \\u unicode escapes end to end", () => {
  it("\\uXXXX and \\u{...} both decode to the same scalars as the written characters", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let four = "\\u00e9\\u00C9";
        let brace = "\\u{e9}\\u{C9}";
        if four != brace {
          return 1;
        }
        if four != "éÉ" {
          return 2;
        }
        return four.len() * 10 + four.charsCount();
      }`,
      42,
    );
  });

  it("an astral \\u{...} escape is one character and four UTF-8 bytes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "\\u{1F600}";
        if s.len() != 4 || s.charsCount() != 1 {
          return 1;
        }
        if s != "\u{1F600}" {
          return 2;
        }
        let c = '\\u{1F600}';
        if c as i32 != 128512 {
          return 3;
        }
        return 7;
      }`,
      7,
    );
  });

  it("escapes compose with interpolation and the plain escapes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "A\\u{41}\\u0042${"${1 + 1}"}C\\n";
        if s != "AAB2C\\n" {
          return 1;
        }
        return s.len();
      }`,
      6,
    );
  });
});

describe("strings: \\$ dollar escape end to end", () => {
  // The law: `\$` spells a literal `$`, so `\${` keeps the following braces
  // as text — the value holds the literal `${...}` characters and no
  // interpolation runs.
  it("\\${ keeps a literal dollar-brace as the runtime value", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "a\\${"$"}{b}";
        if s != "a\\u{24}{b}" {
          return 1;
        }
        if s != "a" + "$" + "{b}" {
          return 2;
        }
        if s.len() != 5 || s.charsCount() != 5 {
          return 3;
        }
        println(s);
        return 0;
      }`,
      0,
      "a${b}\n",
    );
  });

  it("a bare unescaped $ with no brace after it stays literal text", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "x$y and $ alone";
        if s != "x\\u{24}y and \\u{24} alone" {
          return 1;
        }
        return s.len();
      }`,
      15,
    );
  });

  it("the escape composes: \\${ text rides beside a real interpolation", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "x\\${"$"}{y}${"${1 + 1}"}z";
        if s != "x\\u{24}{y}2z" {
          return 1;
        }
        return s.len();
      }`,
      7,
    );
  });
});

describe("strings: string <-> bytes conversions", () => {
  // The strict law: None unless the buffer is well-formed RFC 3629 UTF-8 —
  // no overlong forms, no surrogate halves, nothing above U+10FFFF, no
  // truncated sequence at the end. The empty buffer is Some("").
  it("string.fromBytes accepts ASCII, all multibyte widths and the empty buffer", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a = Bytes.new();
        match string.fromBytes(a) {
          Some(s) => {
            if s != "" || s.len() != 0 {
              return 1;
            }
          }
          None => {
            return 2;
          }
        }
        let mut b = Bytes.new();
        b.push(72);
        b.push(105);
        match string.fromBytes(b) {
          Some(s) => {
            if s != "Hi" {
              return 3;
            }
          }
          None => {
            return 4;
          }
        }
        let mut c = Bytes.new();
        c.push(0xc3);
        c.push(0xa9);
        c.push(0xe2);
        c.push(0x82);
        c.push(0xac);
        c.push(0xf0);
        c.push(0x9f);
        c.push(0x98);
        c.push(0x80);
        match string.fromBytes(c) {
          Some(s) => {
            if s != "é€😀" {
              return 5;
            }
            return s.len() * 10 + s.charsCount();
          }
          None => {
            return 6;
          }
        }
      }`,
      93,
    );
  });

  it("string.fromBytes rejects overlong forms, surrogates, out-of-range and truncation", async () => {
    await runMain(
      `
      fn check(b: Bytes) -> i32 {
        match string.fromBytes(b) {
          Some(_) => {
            return 0;
          }
          None => {
            return 1;
          }
        }
      }
      fn one(v: i32) -> Bytes {
        let mut b = Bytes.new();
        b.push(v);
        return b;
      }
      fn main() -> i32 {
        let mut overlong2 = Bytes.new();
        overlong2.push(0xc0);
        overlong2.push(0xaf);
        let mut overlong3 = Bytes.new();
        overlong3.push(0xe0);
        overlong3.push(0x80);
        overlong3.push(0x80);
        let mut surrogate = Bytes.new();
        surrogate.push(0xed);
        surrogate.push(0xa0);
        surrogate.push(0x80);
        let mut above = Bytes.new();
        above.push(0xf4);
        above.push(0x90);
        above.push(0x80);
        above.push(0x80);
        let mut truncated = Bytes.new();
        truncated.push(0xe2);
        truncated.push(0x82);
        let mut bare = Bytes.new();
        bare.push(0x80);
        let n = check(one(0xc1)) + check(one(0xf5)) + check(one(0x80)) + check(one(0xff));
        return n * 10 + check(overlong2) * 1000 + check(overlong3) * 100 + check(surrogate) + check(above) * 10000 + check(truncated);
      }`,
      11142,
    );
  });

  // The lossy law (WHATWG / Unicode-recommended): one U+FFFD per MAXIMAL
  // ill-formed subsequence. A bare continuation byte is its own subsequence
  // (C0 80 -> two), a byte that breaks a pending sequence reprocesses as a
  // fresh lead (ED A0 80 -> three), and a truncated-but-well-formed prefix
  // at the end is one replacement for the whole pending sequence.
  it("string.fromBytesLossy replaces per the maximal-subsequence rule", async () => {
    await runMain(
      `
      fn lossyLen(b: Bytes) -> i32 {
        return string.fromBytesLossy(b).len();
      }
      fn main() -> i32 {
        let mut c080 = Bytes.new();
        c080.push(0xc0);
        c080.push(0x80);
        let mut eda080 = Bytes.new();
        eda080.push(0xed);
        eda080.push(0xa0);
        eda080.push(0x80);
        let mut truncated = Bytes.new();
        truncated.push(0xf0);
        truncated.push(0x9f);
        truncated.push(0x98);
        let mut mixed = Bytes.new();
        mixed.push(97);
        mixed.push(0xc0);
        mixed.push(0x80);
        mixed.push(98);
        let clean = lossyLen(mixed) * 100 + string.fromBytesLossy(Bytes.new()).len();
        return lossyLen(c080) * 1000 + lossyLen(eda080) * 100 + lossyLen(truncated) * 10 + clean;
      }`,
      7730,
    );
  });

  it("string.fromBytesLossy passes well-formed text through byte-for-byte", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "héllo 😀";
        let t = string.fromBytesLossy(s.intoBytes());
        if t != s {
          return 1;
        }
        return t.charsCount();
      }`,
      7,
    );
  });

  // intoBytes: the string's bytes move into a fresh Bytes of the exact
  // length, the string is consumed, and fromBytes accepts them back.
  it("intoBytes moves the bytes and from_bytes round-trips them", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "héllo 😀";
        let b = s.intoBytes();
        if b.len() != 11 {
          return 1;
        }
        if b.get(1) != 0xc3 {
          return 2;
        }
        match string.fromBytes(b) {
          Some(t) => {
            if t != "héllo 😀" {
              return 3;
            }
          }
          None => {
            return 4;
          }
        }
        let u = "plain";
        let c = u.intoBytes();
        if c.len() != 5 || c.get(0) != 112 {
          return 5;
        }
        return 7;
      }`,
      7,
    );
  });

  // The qualified spelling the builtins doc prints compiles and agrees with
  // the method form byte for byte (same str_into_bytes builtin underneath).
  it("string.intoBytes is the qualified spelling of the method form", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let qualified = string.intoBytes("hi");
        let s = "hi";
        let method = s.intoBytes();
        if qualified.len() != method.len() {
          return 1;
        }
        let mut i = 0;
        while i < qualified.len() {
          if qualified.get(i) != method.get(i) {
            return 2;
          }
          i += 1;
        }
        if string.intoBytes("").len() != 0 {
          return 3;
        }
        return qualified.len();
      }`,
      2,
    );
  });

  it("rejects string.intoBytes with wrong arity or a bytes argument", () => {
    reject(
      `fn main() -> i32 {
        match string.intoBytes() {
          Some(_) => {
            return 1;
          }
          None => {
            return 0;
          }
        }
      }`,
      "string.intoBytes expects 1 argument",
    );
    reject(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(65);
        return string.intoBytes(b).len();
      }`,
      "string.intoBytes string",
    );
  });

  it("rejects string.fromBytes on a string argument and fromBytes with wrong arity", () => {
    reject(
      `fn main() -> i32 {
        let s = "x";
        match string.fromBytes(s) {
          Some(_) => {
            return 1;
          }
          None => {
            return 0;
          }
        }
      }`,
      "string.fromBytes bytes",
    );
    reject(
      `fn main() -> i32 {
        match string.fromBytes() {
          Some(_) => {
            return 1;
          }
          None => {
            return 0;
          }
        }
      }`,
      "string.fromBytes expects 1 argument",
    );
    reject(
      `fn main() -> i32 {
        let s = "x";
        return s.intoBytes(1).len();
      }`,
      // `intoBytes` IS on the string surface; the miscounted call names
      // the count instead of claiming the method is missing.
      "method 'string.intoBytes' expects 0 argument(s), found 1",
    );
  });
});

describe("collections: Bytes as map keys and set elements", () => {
  it("dedups a Map[Bytes, i32] by content, not by pointer", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = Map.new();
        let mut k1 = Bytes.new();
        k1.push(104);
        k1.push(105);
        let mut k2 = Bytes.new();
        k2.push(104);
        k2.push(105);
        m.set(k1, 1);
        m.set(k2, 2);
        let mut probe = Bytes.new();
        probe.push(104);
        probe.push(105);
        match m.get(probe) {
          Some(v) => {
            return m.len() * 10 + v;
          }
          None => {
            return 0;
          }
        }
      }
    `,
      12,
    );
  });

  it("misses a Map[Bytes, i32] probe for different content", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = Map.new();
        let mut k = Bytes.new();
        k.push(1);
        m.set(k, 7);
        let mut other = Bytes.new();
        other.push(2);
        match m.get(other) {
          Some(_) => {
            return 1;
          }
          None => {
            return 2;
          }
        }
      }
    `,
      2,
    );
  });

  it("dedups a Set[Bytes] by content", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[Bytes] = Set.new();
        let mut a = Bytes.new();
        a.push(9);
        let mut b = Bytes.new();
        b.push(9);
        let mut c = Bytes.new();
        c.push(10);
        s.add(a);
        s.add(b);
        s.add(c);
        return s.len();
      }
    `,
      2,
    );
  });

  it("removing through an equal-content key drops the stored key (no leak)", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = Map.new();
        let mut k = Bytes.new();
        k.push(5);
        k.push(6);
        m.set(k, 3);
        let mut probe = Bytes.new();
        probe.push(5);
        probe.push(6);
        let removed = m.remove(probe);
        let mut flag = 0;
        if removed {
          flag = 1;
        }
        return flag * 10 + m.len();
      }
    `,
      10,
    );
  });

  it("iterates m.keys() of a Map[Bytes, i32] without leaking", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = Map.new();
        let mut k = Bytes.new();
        k.push(1);
        m.set(k, 5);
        let mut n = 0;
        for key in m.keys() {
          n += key.len();
        }
        return n;
      }
    `,
      1,
    );
  });
});
