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
        let s = read_line();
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
        let s = read_line();
        return s.chars_count();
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
        let s = read_line();
        let a = s.char_at(0);
        let b = s.char_at(1);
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
        return sum + t.chars_count();
      }
    `,
      97 + 98 + 99 + 4,
    );
  });

  it("the free-function form shares the builtin", async () => {
    await runMain(
      `
      fn main() -> i32 {
        return str_chars("hé").len();
      }
    `,
      2,
    );
  });
});

describe("strings: char_at()", () => {
  it("indexes by characters, not bytes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "héllo";
        match s.char_at(1) {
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
        match s.char_at(2) {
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
        match s.char_at(i) {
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
        match str_char_at("é", 0) {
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

describe("strings: chars_count()", () => {
  it("counts scalars where len() counts bytes", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = "héllo";
        return s.chars_count() * 100 + s.len();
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
        return s.chars_count() * 100 + s.len();
      }
    `,
      2 * 100 + 8,
    );
  });

  it("counts zero for the empty string", async () => {
    await runMain(`fn main() -> i32 { return "".chars_count(); }`, 0);
  });

  it("agrees with chars().len() on invalid input too", async () => {
    // 0xFF -> one U+FFFD, 0x80 -> one U+FFFD, 'a' -> 'a': three characters.
    await runWithStdin(
      Uint8Array.from([0xff, 0x80, 0x61, 0x0a]),
      `
      fn main() -> i32 {
        let s = read_line();
        let cs = s.chars();
        return s.chars_count() * 10 + cs.len();
      }
    `,
      3 * 10 + 3,
    );
  });

  it("has a free-function form", async () => {
    await runMain(`fn main() -> i32 { return str_chars_count("😀a"); }`, 2);
  });
});

describe("strings: type checking", () => {
  it("rejects char_at with a non-i32 index", () => {
    reject(
      `fn main() -> i32 {
        let s = "ab";
        match s.char_at("x") {
          Some(_) => {
            return 1;
          }
          None => {
            return 0;
          }
        }
      }`,
      "String.char_at index",
    );
  });

  it("rejects str_chars on a non-string", () => {
    reject(
      `fn main() -> i32 {
        let a: Array[i32] = array_new();
        return str_chars(a).len();
      }`,
      "str_chars argument",
    );
  });

  it("still rejects iterating a Map directly", () => {
    reject(
      `fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        for k in m {
          return 0;
        }
        return 1;
      }`,
      "cannot iterate",
    );
  });
});

describe("collections: Bytes as map keys and set elements", () => {
  it("dedups a Map[Bytes, i32] by content, not by pointer", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = map_new();
        let mut k1 = bytes_new();
        k1.push(104);
        k1.push(105);
        let mut k2 = bytes_new();
        k2.push(104);
        k2.push(105);
        m.set(k1, 1);
        m.set(k2, 2);
        let mut probe = bytes_new();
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
        let mut m: Map[Bytes, i32] = map_new();
        let mut k = bytes_new();
        k.push(1);
        m.set(k, 7);
        let mut other = bytes_new();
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
        let mut s: Set[Bytes] = set_new();
        let mut a = bytes_new();
        a.push(9);
        let mut b = bytes_new();
        b.push(9);
        let mut c = bytes_new();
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
        let mut m: Map[Bytes, i32] = map_new();
        let mut k = bytes_new();
        k.push(5);
        k.push(6);
        m.set(k, 3);
        let mut probe = bytes_new();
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
        let mut m: Map[Bytes, i32] = map_new();
        let mut k = bytes_new();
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
