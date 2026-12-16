import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The scalar-append lever: `s += "${expr}"` whose interpolation carries
 * exactly one scalar piece (char/i32/byte/i64) lowers to one
 * `rho_str_concat_<scalar>` call — the helper formats the scalar into the
 * accumulator's buffer directly (in place when the accumulator is the only
 * strong reference, the rho_str_concat doubling law on the fresh path), where
 * the generic append first formatted the scalar into a fresh one-value string
 * (one allocation and one drop per appended character or digit). The tests
 * pin WHICH side of that law a shape lands on — the helper call appearing (or
 * not) in the produced IR — and, where it fires, the run's exact value with
 * zero leaks, the ASCII-flag law on mixed-content accumulators, and the
 * double-main re-entry shape (the in-place append rewrites a live buffer).
 */

const APPEND_HELPERS = [
  "rho_str_concat_char",
  "rho_str_concat_i32",
  "rho_str_concat_byte",
  "rho_str_concat_i64",
];

/** Every runtime call name in the module, through nesting. */
function callsOf(ir: { funcs: Array<{ body: unknown[] }> }): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

function compileOk(source: string) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(result.ir, "expected the lowered IR on the result");
  return result;
}

function appendCalls(source: string): string[] {
  return callsOf(compileOk(source).ir!).filter((name) => APPEND_HELPERS.includes(name));
}

/** Compile, run main() `times` times on one instance, return the last value,
 * the live-object count and the memory size in bytes. */
async function runMain(source: string, times = 1): Promise<{ value: number; live: number; bytes: number }> {
  const result = compileOk(source);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  let value = NaN;
  for (let i = 0; i < times; i++) {
    value = (instance.exports["main"] as () => number)();
  }
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  const bytes = (instance.exports["memory"] as WebAssembly.Memory).buffer.byteLength;
  return { value, live, bytes };
}

describe("scalar-append: fires", () => {
  it("char piece lowers to rho_str_concat_char and keeps the value", async () => {
    const src = `fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 26 {
    let c: char = (97 + i) as byte as char;
    s += "\${c}";
    i += 1;
  }
  let mut h = 0;
  for ch in s { h = h * 131 + ch as i32; }
  h * 100 + s.charsCount()
}`;
    const calls = appendCalls(src);
    assert.ok(calls.includes("rho_str_concat_char"), `expected the char helper, got ${calls}`);
    // The generic path formatted the piece first; the lever removes the format.
    const { value, live } = await runMain(src);
    // "abcdefghijklmnopqrstuvwxyz": rolling 131-hash, 26 chars.
    let h = 0;
    for (const ch of "abcdefghijklmnopqrstuvwxyz") h = (h * 131 + ch.charCodeAt(0)) | 0;
    assert.equal(value, (h * 100 + 26) | 0);
    assert.equal(live, 0);
  });

  it("i32 piece lowers to rho_str_concat_i32", () => {
    const calls = appendCalls(`fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 10 {
    s += "\${i % 10}";
    i += 1;
  }
  s.len()
}`);
    assert.ok(calls.includes("rho_str_concat_i32"), `expected the i32 helper, got ${calls}`);
  });

  it("byte piece lowers to rho_str_concat_byte", () => {
    const calls = appendCalls(`fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 8 {
    let b: byte = (i % 251) as i32 as byte;
    s += "\${b}";
    i += 1;
  }
  s.len()
}`);
    assert.ok(calls.includes("rho_str_concat_byte"), `expected the byte helper, got ${calls}`);
  });

  it("i64 piece lowers to rho_str_concat_i64", () => {
    const calls = appendCalls(`fn main() -> i32 {
  let mut s = "";
  let big: i64 = -9223372036854775807i64;
  s += "\${big}";
  s.len()
}`);
    assert.ok(calls.includes("rho_str_concat_i64"), `expected the i64 helper, got ${calls}`);
  });

  it("field, cell and array-element append sites fire the same helpers", () => {
    const field = appendCalls(`struct Box { label: string }
fn main() -> i32 {
  let mut bx = Box { label: "n=" };
  bx.label += "\${8}";
  bx.label.len()
}`);
    assert.ok(field.includes("rho_str_concat_i32"), `field site: ${field}`);
    const element = appendCalls(`fn main() -> i32 {
  let mut parts: Array[string] = ["row="];
  parts[0] += "\${9}";
  parts[0].len()
}`);
    assert.ok(element.includes("rho_str_concat_i32"), `element site: ${element}`);
  });
});

describe("scalar-append: refuses to the generic path", () => {
  it("a non-empty text piece keeps the generic concat path", () => {
    const calls = appendCalls(`fn main() -> i32 {
  let mut s = "";
  s += "x\${5}";
  s.len()
}`);
    assert.equal(calls.length, 0, `no scalar-append helper should fire, got ${calls}`);
  });

  it("two scalar pieces keep the concatN path", () => {
    const calls = appendCalls(`fn main() -> i32 {
  let mut s = "";
  s += "\${1}\${2}";
  s.len()
}`);
    assert.equal(calls.length, 0, `no scalar-append helper should fire, got ${calls}`);
  });

  it("a float piece (the evalAsText path) keeps the generic concat", () => {
    const calls = appendCalls(`fn main() -> i32 {
  let mut s = "";
  s += "\${1.5}";
  s.len()
}`);
    assert.equal(calls.length, 0, `no scalar-append helper should fire, got ${calls}`);
  });

  it("a plain string append keeps rho_str_concat", () => {
    const src = `fn main() -> i32 {
  let mut s = "a";
  s += "b";
  s.len()
}`;
    const calls = callsOf(compileOk(src).ir!).filter((n) => n.startsWith("rho_str_concat"));
    assert.ok(calls.includes("rho_str_concat"), `expected the generic concat, got ${calls}`);
    assert.equal(calls.filter((n) => APPEND_HELPERS.includes(n)).length, 0);
  });
});

describe("scalar-append: laws at runtime", () => {
  it("digits and negatives are byte-identical to the formatter family", async () => {
    const src = `fn main() -> i32 {
  let mut s = "";
  s += "\${0}";
  s += "\${-12345}";
  s += "\${2147483647}";
  s += "\${-2147483648}";
  let big: i64 = -9223372036854775807i64;
  s += "\${big}";
  let bb: byte = 0i32 as byte;
  s += "\${bb}";
  let mut h = 0;
  for ch in s { h = h * 131 + ch as i32; }
  h
}`;
    const { value, live } = await runMain(src);
    const want = "0-123452147483647-2147483648-92233720368547758070";
    let h = 0;
    for (const ch of want) h = (h * 131 + ch.charCodeAt(0)) | 0;
    assert.equal(value, h);
    assert.equal(live, 0);
  });

  it("a multi-byte append clears the ASCII fact; charsCount and charAt walk", async () => {
    const src = `fn main() -> i32 {
  let mut s = "abc";
  let c: char = 0xe9i32 as byte as char;
  s += "\${c}";
  s += "\${9}";
  let n = s.charsCount();
  let at = match s.charAt(3) { Option::Some(ch) => ch as i32, Option::None => -1 };
  n * 1000 + at
}`;
    // "abcé9": 5 chars; position 3 is é = U+00E9 = 233.
    const { value, live } = await runMain(src);
    assert.equal(value, 5 * 1000 + 233);
    assert.equal(live, 0);
  });

  it("the fresh path (a shared accumulator) stays value-identical", async () => {
    const src = `fn main() -> i32 {
  let mut s = "";
  s += "\${41}";
  let t = s;
  s += "\${1}";
  let mut h = 0;
  for ch in s { h = h * 131 + ch as i32; }
  h * 10 + t.len()
}`;
    // s grew in place to "41", t shares the buffer, then s must copy fresh: "411".
    const { value, live } = await runMain(src);
    let h = 0;
    for (const ch of "411") h = (h * 131 + ch.charCodeAt(0)) | 0;
    assert.equal(value, h * 10 + 2);
    assert.equal(live, 0);
  });

  it("double main() on one instance: same value, no leaks, no growth", async () => {
    const src = `fn main() -> i32 {
  let mut s = "";
  let mut i = 0;
  while i < 1000 {
    s += "\${i % 7}";
    i += 1;
  }
  s.len()
}`;
    const first = await runMain(src, 1);
    const twice = await runMain(src, 2);
    assert.equal(first.value, 1000);
    assert.equal(twice.value, 1000);
    assert.equal(first.live, 0);
    assert.equal(twice.live, 0);
    assert.equal(first.bytes, twice.bytes, "re-entry must not grow linear memory");
  });
});
