import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-char-string.rho"): Promise<{
  stdout: string;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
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
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stdout, ret, liveObjects: live() };
}

describe("`c as string`: the char's UTF-8 as a fresh one-character string", () => {
  it("types like any string value and renders the scalar", async () => {
    const src = `
      fn main() -> i32 {
        let t = 'x' as string;
        let acc = '\u{e9}' as string;
        let emoji = '\u{1f600}' as string;
        if t.charsCount() != 1 || acc.charsCount() != 1 || emoji.charsCount() != 1 { return -1; }
        // byte lengths: 1, 2 and 4 UTF-8 bytes for the three scalars
        if t.len() + acc.len() * 10 + emoji.len() * 100 != 421 { return -2; }
        println(t + acc + emoji);
        0
      }
    `;
    const { stdout, ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(stdout, "x\u{e9}\u{1f600}\n");
    assert.equal(liveObjects, 0);
  });

  it("rides the ordinary string RC discipline (concat, append, drop)", async () => {
    const src = `
      fn main() -> i32 {
        let mut acc = "";
        let mut i = 0;
        while i < 26 {
          acc += (i as i32 + 'a' as i32) as byte as char as string;
          i += 1;
        }
        acc.charsCount()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 26);
    assert.equal(liveObjects, 0);
  });

  it("the other string casts stay rejected", () => {
    assert.match(errorsOf("fn main() -> i32 { let s = \"x\"; let _ = s as i32; 0 }")[0]!, /cannot cast 'string' to 'i32'/);
    assert.match(errorsOf("fn main() -> i32 { let x = 7; let _ = x as string; 0 }")[0]!, /cannot cast 'i32' to 'string'/);
    assert.match(errorsOf("fn main() -> i32 { let b = true; let _ = b as string; 0 }")[0]!, /cannot cast 'bool' to 'string'/);
  });
});

describe("`s += c`: the bare char append", () => {
  it("appends the code point to the string in place", async () => {
    const src = `
      fn main() -> i32 {
        let mut s = "ab";
        s += 'c';
        let d = 'd';
        s += d;
        if s != "abcd" { return -1; }
        s.charsCount()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 4);
    assert.equal(liveObjects, 0);
  });

  it("appends multi-byte scalars and works on a struct-field place", async () => {
    const src = `
      struct Builder { acc: string, n: i32 }
      fn main() -> i32 {
        let mut b = Builder { acc: "", n: 0 };
        let mut i = 0;
        while i < 3 {
          b.acc += '\u{e9}';
          b.n += 1;
          i += 1;
        }
        if b.acc.charsCount() != 3 || b.acc.len() != 6 { return -1; }
        println(b.acc);
        b.n
      }
    `;
    const { stdout, ret, liveObjects } = await run(src);
    assert.equal(ret, 3);
    assert.equal(stdout, "\u{e9}\u{e9}\u{e9}\n");
    assert.equal(liveObjects, 0);
  });

  it("`s + c` stays rejected, with the spellings that work named", () => {
    assert.match(
      errorsOf("fn main() -> i32 { let s = \"a\"; let c = 'b'; let t = s + c; t.charsCount() }")[0]!,
      /cannot concatenate 'string' and 'char' with '\+'; append with 's \+= c' or embed/,
    );
    assert.match(
      errorsOf("fn main() -> i32 { let mut s = \"a\"; s += 1; 0 }")[0]!,
      /cannot concatenate 'string' and 'i32' with '\+='; embed/,
    );
  });
});

describe("`s += c`: the boxed-cell append site", () => {
  it("a `let mut` captured by a closure appends through its heap cell, leak-free", async () => {
    // The append sites were pinned on a local and a struct field; the third
    // spelling — a `let mut` string boxed into a cell because a closure
    // captures it — routes the read-modify-write through the cell, and the
    // ASCII fact, the byte length and the leak law must all hold over it.
    const src = `
      fn main() -> i32 {
        let mut s = "ab";
        let app = fn() -> i32 {
          s += 'c';
          s += '\u{e9}';
          0
        };
        app();
        app();
        app();
        if s.charsCount() != 8 || s.len() != 11 { return -1; }
        s.charsCount() + s.len()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 19);
    assert.equal(liveObjects, 0);
  });
});
