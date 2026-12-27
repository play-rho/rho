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

describe("struct update: the written-order law", () => {
  // The spec (EN and zh twins) states: "the listed inits evaluate first in
  // written order". The order is observable only through side-carrying
  // inits, which every earlier test avoided — the lowering walked the
  // struct's FIELD LAYOUT and pulled each init by name, so a literal
  // written `P { y: f(), x: g(), ..base }` ran g() (x) first. These tests
  // pin the spelling's own order, and the plain literal with it (one
  // lowering).
  it("runs the listed inits in written order, the base after them", async () => {
    const src = `
      struct P { x: i32, y: i32, tag: string }
      fn main() -> i32 {
        let mut log = "";
        let mark = fn(s: string, n: i32) -> i32 { log += s; n };
        let a = P { x: 1, y: 2, tag: "t" };
        let b = P { y: mark("y", 40), x: mark("x", 7), ..a };
        if log != "yx" { return -1; }
        if b.x != 7 || b.y != 40 || b.tag != "t" { return -2; }
        if a.x != 1 || a.y != 2 || a.tag != "t" { return -3; }
        0
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
  });

  it("the plain literal shares the order: written order, not field layout", async () => {
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut log = "";
        let mark = fn(s: string, n: i32) -> i32 { log += s; n };
        let b = P { y: mark("y", 40), x: mark("x", 7) };
        if log != "yx" { return -1; }
        b.x + b.y
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 47);
    assert.equal(liveObjects, 0);
  });

  it("a base that is a call expression evaluates once, after the inits", async () => {
    // The base is an arbitrary expression, not a binding: the same
    // written-order law puts its side effects after every listed init, and
    // the evalToTemp means a call base runs exactly once.
    const src = `
      struct P { x: i32, y: i32 }
      fn main() -> i32 {
        let mut log = "";
        let mark = fn(s: string) -> i32 { log += s; 0 };
        let mk = fn() -> P { log += "B"; P { x: 1, y: 2 } };
        let b = P { y: mark("y") + 9, x: mark("x") + 7, ..mk() };
        if log != "yxB" { return -1; }
        b.x + b.y
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 16);
    assert.equal(liveObjects, 0);
  });

  it("a mutable-capture counter sees the same order from inside a closure", async () => {
    // The side-effect channel is a boxed `let mut` read through a cell —
    // the reads and writes route through the heap cell, so the order the
    // closures record is the order the literal evaluated them in.
    const src = `
      struct P { first: i32, second: i32 }
      fn main() -> i32 {
        let mut ticks = 0;
        let tick = fn() -> i32 { ticks += 1; ticks };
        let a = P { first: 0, second: 0 };
        let b = P { second: tick(), first: tick(), ..a };
        // second's init ran first: it ticked 1, first's init ticked 2.
        if b.second != 1 || b.first != 2 { return -1; }
        if ticks != 2 { return -2; }
        b.first + b.second
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 3);
    assert.equal(liveObjects, 0);
  });
});

describe("struct update: generic and heap-field edges", () => {
  it("the same-nominal law holds per instantiation, refusal names both spellings", () => {
    const ok = check(`
      struct Pair[T] { x: T, y: T }
      fn main() -> i32 {
        let a = Pair[i32] { x: 1, y: 2 };
        let b = Pair[i32] { y: 9, ..a };
        b.x + b.y
      }
    `);
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    const errs = errorsOf(`
      struct Pair[T] { x: T, y: T }
      fn main() -> i32 {
        let a = Pair[i64] { x: 1i64, y: 2i64 };
        let b = Pair[i32] { y: 9, ..a };
        b.x as i32
      }
    `);
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /struct update '\.\.' needs a base of type 'Pair\[i32\]', found 'Pair\[i64\]'/);
  });

  it("a heap Array field aliases the base's object — the way base.field reads do", async () => {
    // The spec's own words: a heap field "copies the way `base.field` reads
    // do" — a reference dup, not a deep copy. With immutable string fields
    // that sharing is unobservable; an Array field makes it visible, and the
    // pushes through one side show through the other.
    const src = `
      struct Bag { xs: Array[i32], tag: string }
      fn main() -> i32 {
        let mut a = Bag { xs: [1, 2], tag: "t" };
        let mut b = Bag { tag: "u", ..a };
        a.xs.push(3);
        if b.xs.len() != 3 { return -1; }
        b.xs.push(4);
        if a.xs.len() != 4 { return -2; }
        a.xs.get(0) + b.xs.get(0) + a.tag.charsCount() + b.tag.charsCount()
      }
    `;
    const { ret, liveObjects } = await run(src);
    assert.equal(ret, 4);
    assert.equal(liveObjects, 0);
  });
});

describe("struct update: the base-type law, pinned exactly", () => {
  // The laws above hold the refusal by regex; these pins hold the exact
  // message, code and span — the '..' law's diagnostic names both types and
  // points at the base expression alone, and a span that widens to the
  // whole literal (or a code that drifts off E0207) must fail here.
  interface Expected {
    message: string;
    code: string;
    start: number;
    end: number;
  }

  function expectDiag(source: string, expected: Expected): void {
    const result = check(source);
    const hit = result.diagnostics.find((d) => d.message === expected.message);
    assert.ok(
      hit !== undefined,
      `expected diagnostic '${expected.message}' in: ${JSON.stringify(
        result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
      )}`,
    );
    assert.equal(hit.code, expected.code, `wrong code for '${expected.message}'`);
    assert.equal(hit.start, expected.start, `wrong span start for '${expected.message}'`);
    assert.equal(hit.end, expected.end, `wrong span end for '${expected.message}'`);
  }

  it("a base of a different nominal struct refuses on the base expression", () => {
    const src =
      "struct P { x: i32, y: i32 }\nstruct Q { x: i32, y: i32 }\nfn main() -> i32 { let p = P { x: 1, y: 2 }; let q = Q { x: 9, ..p }; return q.x; }";
    expectDiag(src, {
      message: "struct update '..' needs a base of type 'Q', found 'P'",
      code: "E0207",
      start: 121,
      end: 122,
    });
  });

  it("a base that is not a struct at all refuses the same way, naming the type", () => {
    const src = "struct P { x: i32, y: i32 }\nfn main() -> i32 { let p = P { x: 1, y: 2 }; let r = P { x: 9, ..5 }; return r.x; }";
    expectDiag(src, {
      message: "struct update '..' needs a base of type 'P', found 'i32'",
      code: "E0207",
      start: 93,
      end: 94,
    });
  });
});
