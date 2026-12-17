import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, formatResult } from "../src/index.js";

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-struct-update.rho"): Promise<{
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

describe("struct update: the checker's laws", () => {
  it("accepts the update when the base names the same struct", () => {
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let a = P { x: 1, y: 2 };
        let b = P { y: 40, ..a };
        b.x + b.y
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });

  it("pins the base to the same nominal struct", () => {
    assert.match(
      errorsOf(
        `
        struct P { x: i32, y: i32 }
        struct Q { x: i32, y: i32 }
        fn main() -> i32 {
          let q = Q { x: 1, y: 2 };
          let p = P { y: 3, ..q };
          p.x
        }
      `,
      )[0]!,
      /struct update '\.\.' needs a base of type 'P', found 'Q'/,
    );
    assert.match(
      errorsOf(
        `
        struct P { x: i32, y: i32 }
        fn main() -> i32 {
          let p = P { y: 3, ..7 };
          p.x
        }
      `,
      )[0]!,
      /needs a base of type 'P', found 'i32'/,
    );
  });

  it("stands the missing-field law down: the base provides every unlisted field", () => {
    const src = `
      struct P { x: i32, y: i32, tag: string }
      fn main() -> i32 {
        let a = P { x: 1, y: 2, tag: "t" };
        let b = P { x: 10, ..a };
        b.x + b.y + b.tag.charsCount()
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });

  it("keeps the missing-field law when no base is written", () => {
    assert.match(
      errorsOf(
        `
        struct P { x: i32, y: i32 }
        fn main() -> i32 {
          let p = P { x: 1 };
          p.y
        }
      `,
      )[0]!,
      /missing field 'y' in struct literal 'P'/,
    );
  });

  it("a base-only update lists no fields at all", () => {
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let a = P { x: 1, y: 2 };
        let b = P { ..a };
        b.x + b.y
      }
    `;
    assert.equal(check(src).ok, true, JSON.stringify(check(src).diagnostics));
  });
});

describe("struct update: the lowering's laws", () => {
  it("evaluates listed inits first, copies the rest field-wise, never consumes the base", async () => {
    const src = `
      struct P { x: i32, y: i32, tag: string }
      fn mk(x: i32, y: i32) -> P { P { x: x, y: y, tag: "orig" } }
      fn main() -> i32 {
        let a = mk(1, 2);
        let b = P { y: 40, ..a };
        let c = P { x: 100, ..b };
        // The base is read, not consumed: every earlier binding stays whole,
        // heap fields included.
        if a.tag != "orig" || b.tag != "orig" || c.tag != "orig" { return -1; }
        if a.x != 1 || a.y != 2 || b.x != 1 || b.y != 40 { return -2; }
        if c.x != 100 || c.y != 40 { return -3; }
        a.x + a.y + b.x + b.y + c.x + c.y
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 184);
    assert.equal(liveObjects, 0);
  });

  it("a base whose fields come from a call: the update rides the ordinary alloc path in a loop, leak-free", async () => {
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let base = P { x: 1, y: 1 };
        let mut acc = 0;
        let mut i = 0;
        while i < 20 {
          let stepped = P { x: base.x + i, ..base };
          acc += stepped.x * stepped.y;
          i += 1;
        }
        acc
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 210);
    assert.equal(liveObjects, 0);
  });

  it("a heap-payload base is copied, not moved: both structs stay independently usable", async () => {
    const src = `
      struct Held { name: string, n: i32 }
      fn main() -> i32 {
        let a = Held { name: "keep", n: 3 };
        let b = Held { n: 9, ..a };
        // Both names live: the base's string survived the copy, and so did
        // the update's own.
        let total = a.name.charsCount() + b.name.charsCount();
        if a.n != 3 || b.n != 9 { return -1; }
        total
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 8);
    assert.equal(liveObjects, 0);
  });
});

describe("struct update: the formatter's law", () => {
  it("prints `..base` back, idempotent, comments preserved", () => {
    const src = `struct P { x: i32, y: i32 }
fn main() -> i32 {
  let a = P { x: 1, y: 2 };
  // keep this comment
  let b = P { y: 40, ..a };
  let c = P {
    x: 7,
    ..a,
  };
  b.x + c.y
}
`;
    const r1 = formatResult(src);
    assert.equal(r1.unplacedComments, 0);
    assert.equal(r1.text.includes("..a"), true, r1.text);
    assert.equal(r1.text.includes("// keep this comment"), true);
    const r2 = formatResult(r1.text);
    assert.equal(r2.text, r1.text, "fmt-of-fmt must be idempotent");
    assert.equal(r2.unplacedComments, 0);
  });
});
