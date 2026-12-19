import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, formatResult, instantiateRho } from "../src/index.js";

/** Compile with a display path and run main, collecting stdout and the leak count. */
async function run(source: string, path = "test-bytes-literals.rho"): Promise<{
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

describe("bytes literals b\"...\": a Bytes value spelled byte by byte", () => {
  it("b\"\\xFF\".get(0) is 255 — the acceptance law", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let b = b"\\xFF";
        b.get(0)
      }
    `);
    assert.equal(ret, 255);
  });

  it("every escape decodes to its content byte, \\x00 included", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let b = b"a\\n\\r\\t\\\\\\"\\0\\xFF\\x00z";
        if b.len() != 10 { return -1; }
        let want: Array[i32] = [97, 10, 13, 9, 92, 34, 0, 255, 0, 122];
        let mut i = 0;
        while i < want.len() {
          if b.get(i) != want.get(i) { return -(i + 10); }
          i += 1;
        }
        0
      }
    `);
    assert.equal(ret, 0);
  });

  it("an empty literal is an empty Bytes", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let b = b"";
        b.len()
      }
    `);
    assert.equal(ret, 0);
  });

  it("two content-equal literals compare equal; different content does not", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let a = b"\\x01\\x02\\x03";
        let b = b"\\x01\\x02\\x03";
        let c = b"\\x01\\x02\\x04";
        if a != b { return -1; }
        if a == c { return -2; }
        if a.len() != 3 { return -3; }
        7
      }
    `);
    assert.equal(ret, 7);
  });

  it("a literal is a fresh object: pushes and sets mutate only the mention", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let mut a = b"\\xFF";
        let b = b"\\xFF";
        a.push(1);
        a.set(0, 0);
        if a.len() != 2 { return -1; }
        if a.get(0) != 0 { return -2; }
        if b.len() != 1 { return -3; }
        if b.get(0) != 255 { return -4; }
        9
      }
    `);
    assert.equal(ret, 9);
  });

  it("iterates like any Bytes: for yields every content byte", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let b = b"\\x01\\x14\\xc8";
        let mut sum = 0;
        for v in b {
          sum += v as i32;
        }
        sum
      }
    `);
    assert.equal(ret, 0x01 + 0x14 + 0xc8);
  });

  it("content-keys a Map like any Bytes", async () => {
    const { ret } = await run(`
      fn main() -> i32 {
        let mut m: Map[Bytes, i32] = Map.new();
        m.set(b"\\xde\\xad\\xbe\\xef", 42);
        let hit = m.getOr(b"\\xde\\xad\\xbe\\xef", -1);
        let miss = m.getOr(b"\\xde\\xad\\xbe\\xee", -2);
        hit * 100 + miss
      }
    `);
    assert.equal(ret, 4198);
  });

  it("rides the ordinary RC discipline: loop churn retires every literal", async () => {
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 500 {
          let b = b"\\xAA\\x55\\xAA\\x55\\xAA\\x55";
          acc += b.get(i % 6);
          i += 1;
        }
        acc
      }
    `);
    assert.equal(ret, (0xaa + 0x55) * 250, "every iteration read a real literal byte");
    assert.equal(liveObjects, 0, "every literal retired");
  });

  it("the literal types as Bytes: a Bytes annotation accepts it and a string slot refuses it", async () => {
    const { ret } = await run(`
      fn take(b: Bytes) -> i32 {
        b.get(0)
      }
      fn main() -> i32 {
        let b: Bytes = b"\\x2a";
        take(b)
      }
    `);
    assert.equal(ret, 42);
    const refused = compile(`
      fn main() -> i32 {
        let s: string = b"\\x2a";
        s.len()
      }
    `);
    assert.equal(refused.ok, false, "a Bytes literal never initializes a string");
  });

  it("formats back verbatim: b\"\\xFF\\x00\" prints as written", () => {
    const source = 'fn main() -> i32 {\n  let b = b"\\xFF\\x00ab\\n";\n  b.len()\n}\n';
    const first = formatResult(source);
    assert.equal(first.text, source, "the canonical spelling is already the formatted form");
    assert.equal(first.changed, false);
    const second = formatResult(first.text);
    assert.equal(second.text, first.text, "format is a fixed point");
  });
});
