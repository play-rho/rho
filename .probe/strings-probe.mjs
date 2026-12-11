// String-builtin probes: chars() / char_at() / chars_count() / for-over-string,
// plus Bytes as map keys and set elements. Every run compiles through the real
// pipeline, executes, and asserts zero live objects at exit.
// Usage: node .probe/strings-probe.mjs [filter]
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const results = { GREEN: 0, RED: 0, failures: [] };

async function run(src, expected, { stdin } = {}) {
  const result = compile(src);
  if (!result.ok) {
    throw new Error(`compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  }
  let out = "";
  // stdin rides as RAW bytes: a JS string would be UTF-8 encoded, which would
  // turn invalid-byte probes into valid sequences.
  let input =
    stdin instanceof Uint8Array ? stdin : stdin !== undefined ? new TextEncoder().encode(stdin) : null;
  let pos = 0;
  const instance = await instantiateRho(
    result.wasm.slice(),
    (t) => {
      out += t;
    },
    () => {
      if (input === null || pos >= input.length) return null;
      const chunk = input.subarray(pos, pos + 64);
      pos += chunk.length;
      return chunk;
    },
  );
  const main = instance.exports["main"];
  const live = instance.exports["__rho_live_objects"];
  const value = main();
  const liveCount = live();
  if (liveCount !== 0) {
    throw new Error(`leak: ${liveCount} live objects at exit`);
  }
  const got = typeof expected === "bigint" ? BigInt(value) : value;
  if (got !== expected) {
    throw new Error(`expected ${expected}, got ${got} (stdout: ${JSON.stringify(out)})`);
  }
  return out;
}

const P = [
  // ---- for over a string ----
  [
    "for/str-ascii",
    `fn main() -> i32 {
  let mut n = 0;
  let mut sum = 0;
  for c in "hello" {
    n += 1;
    sum += c as i32;
  }
  return n * 1000 + sum;
}
`,
    5 * 1000 + (104 + 101 + 108 + 108 + 111),
  ],
  [
    // héllo: 5 chars over 6 bytes; é = U+00E9 = 233.
    "for/str-accents",
    `fn main() -> i32 {
  let mut n = 0;
  let mut sum = 0;
  for c in "héllo" {
    n += 1;
    sum += c as i32;
  }
  return n * 10000 + sum;
}
`,
    5 * 10000 + (104 + 233 + 108 + 108 + 111),
  ],
  [
    // 😀 is a 4-byte scalar U+1F600 = 128512.
    "for/str-emoji",
    `fn main() -> i32 {
  let mut n = 0;
  let mut cp = 0;
  for c in "a😀b" {
    n += 1;
    cp = c as i32;
  }
  return n * 1000000 + cp;
}
`,
    3 * 1000000 + 98,
  ],
  [
    "for/str-empty",
    `fn main() -> i32 {
  let mut n = 0;
  for c in "" {
    n += 1;
  }
  return n;
}
`,
    0,
  ],
  [
    // A 1-char string iterates exactly once.
    "for/str-one-char",
    `fn main() -> i32 {
  let mut n = 0;
  for c in "é" {
    n += 1;
  }
  return n;
}
`,
    1,
  ],
  [
    // The loop variable is a real char: interpolating it matches the print law.
    "for/str-interp-char",
    'fn main() -> i32 {\n  let mut acc = "";\n  for c in "ab" {\n    acc = acc + "[${c}]";\n  }\n  if acc == "[a][b]" {\n    return 1;\n  }\n  return 0;\n}\n',
    1,
  ],
  [
    // break and continue inside a for-over-string: the snapshot array must
    // survive the early exits (leak-checked).
    "for/str-break-continue",
    `fn main() -> i32 {
  let mut n = 0;
  let mut last = 0;
  for c in "héllo" {
    n += 1;
    if n == 2 {
      continue;
    }
    if n == 4 {
      break;
    }
    last = c as i32;
  }
  return n * 100000 + last;
}
`,
    4 * 100000 + 108,
  ],
  [
    // A for-over-string nested inside another for: two live snapshots at once.
    "for/str-nested",
    `fn main() -> i32 {
  let mut total = 0;
  for c in "ab" {
    for d in "cd" {
      total += 1;
    }
  }
  return total;
}
`,
    4,
  ],

  [
    // Invalid UTF-8 from stdin (a bare 0xFF byte): one U+FFFD per bad byte.
    "for/str-invalid-ff",
    `fn main() -> i32 {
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
    { stdin: Uint8Array.from([0xff]) },
  ],
  [
    // Truncated 2-byte lead at end of line: 'a' decodes, the lead byte with no
    // continuation behind it yields one U+FFFD.
    "for/str-invalid-truncated",
    `fn main() -> i32 {
  let s = read_line();
  return s.chars_count();
}
`,
    2,
    { stdin: Uint8Array.from([0x61, 0xc3]) },
  ],
  [
    // Continuation byte without a lead, mid-string.
    "for/str-invalid-bare-continuation",
    `fn main() -> i32 {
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
    { stdin: Uint8Array.from([0x78, 0x80, 0x0a]) },
  ],

  // ---- chars() ----
  [
    "chars/array-eq",
    `fn main() -> i32 {
  let cs = "héllo".chars();
  return cs.len();
}
`,
    5,
  ],
  [
    "chars/elements",
    `fn main() -> i32 {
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
  ],
  [
    "chars/empty",
    `fn main() -> i32 {
  let cs = "".chars();
  return cs.len();
}
`,
    0,
  ],
  [
    // chars() is a snapshot: strings are immutable, so iterating the array and
    // re-deriving from the same string stays consistent; the array itself owns
    // its chars (leak-checked).
    "chars/snapshot-law",
    `fn main() -> i32 {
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
  ],
  [
    // Free-function form shares the builtin.
    "chars/free-fn",
    `fn main() -> i32 {
  return str_chars("hé").len();
}
`,
    2,
  ],

  // ---- char_at ----
  [
    "char_at/in-range",
    `fn main() -> i32 {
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
  ],
  [
    "char_at/first-last",
    `fn main() -> i32 {
  let s = "a😀b";
  let first = s.char_at(0);
  let last = s.char_at(2);
  match first {
    Some(f) => {
      match last {
        Some(l) => {
          if f == 'a' && l == 'b' {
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
  ],
  [
    "char_at/out-of-range-none",
    `fn main() -> i32 {
  let s = "hé";
  let past = s.char_at(2);
  match past {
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
  ],
  [
    "char_at/empty-none",
    `fn main() -> i32 {
  let s = "";
  match s.char_at(0) {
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
  ],
  [
    "char_at/negative-none",
    `fn main() -> i32 {
  let s = "ab";
  match s.char_at(-1) {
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
  ],
  [
    "char_at/free-fn",
    `fn main() -> i32 {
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
  ],

  // ---- chars_count ----
  [
    "chars_count/ascii",
    `fn main() -> i32 {
  return "hello".chars_count();
}
`,
    5,
  ],
  [
    "chars_count/multibyte",
    // "héllo" is 6 bytes but 5 chars; len() stays the byte count.
    `fn main() -> i32 {
  let s = "héllo";
  return s.chars_count() * 100 + s.len();
}
`,
    5 * 100 + 6,
  ],
  [
    "chars_count/emoji",
    // "😀😀" is 8 bytes, 2 chars.
    `fn main() -> i32 {
  let s = "😀😀";
  return s.chars_count() * 100 + s.len();
}
`,
    2 * 100 + 8,
  ],
  [
    "chars_count/empty",
    `fn main() -> i32 {
  return "".chars_count();
}
`,
    0,
  ],
  [
    // chars_count() == chars().len() on invalid input too.
    "chars_count/invalid-law",
    `fn main() -> i32 {
  let s = read_line();
  let cs = s.chars();
  return s.chars_count() * 10 + cs.len();
}
`,
    3 * 10 + 3,
    { stdin: Uint8Array.from([0xff, 0x80, 0x61, 0x0a]) },
  ],
  [
    "chars_count/free-fn",
    `fn main() -> i32 {
  return str_chars_count("😀a");
}
`,
    2,
  ],

  [
    // Statement-position calls: the dropped Option/array must be released.
    "chars/stmt-position-drop",
    `fn main() -> i32 {
  let s = "héllo";
  s.chars();
  s.char_at(1);
  s.chars_count();
  return s.len();
}
`,
    6,
  ],

  // ---- Bytes as map keys / set elements ----
  [
    "bytes/map-key",
    `fn main() -> i32 {
  let mut m: Map[Bytes, i32] = map_new();
  let mut k1 = bytes_new();
  k1.push(104);
  k1.push(105);
  let mut k2 = bytes_new();
  k2.push(104);
  k2.push(105);
  // Equal contents, different objects: one entry.
  m.set(k1, 1);
  m.set(k2, 2);
  let mut probe = bytes_new();
  probe.push(104);
  probe.push(105);
  let hit = m.get(probe);
  match hit {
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
  ],
  [
    "bytes/map-key-miss",
    `fn main() -> i32 {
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
  ],
  [
    "bytes/set-elem",
    `fn main() -> i32 {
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
  ],
  [
    // Removing by an equal-content Bytes drops the stored key (leak-checked
    // by the shared harness: a lost key would show up as a live object).
    "bytes/map-remove-drops-key",
    `fn main() -> i32 {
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
  ],
];

const filter = process.argv[2];
for (const [name, src, expected, opts] of P) {
  if (filter && !name.includes(filter)) continue;
  try {
    await run(src, expected, opts);
    results.GREEN += 1;
    console.log(`OK  ${name}`);
  } catch (err) {
    results.RED += 1;
    results.failures.push(name);
    console.log(`FAIL ${name}: ${err.message?.split("\n")[0]}`);
  }
}

console.log(`\nGREEN=${results.GREEN} RED=${results.RED}`);
if (results.RED > 0) process.exit(1);
