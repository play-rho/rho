import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

/**
 * Compile, statically verify RC balance, run `main`, and assert its return
 * value AND that the program ends with zero live objects. Tuples are heap
 * aggregates (anonymous structs), so leak safety is part of every assertion.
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

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

function accept(source: string): void {
  const result = check(source);
  assert.equal(result.ok, true, `expected the program to compile: ${JSON.stringify(result.diagnostics, null, 2)}`);
}

describe("tuples: literals, field access, types", () => {
  it("builds a tuple, reads t.0 / t.1, and leaks nothing", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let t = (10, "abc");
        return t.0 + t.1.len();
      }
    `,
      13,
    );
  });

  it("types tuples in params, returns and annotations", async () => {
    await runMain(
      `
      fn swap(t: (i32, string)) -> (string, i32) {
        return (t.1, t.0);
      }
      fn main() -> i32 {
        let s: (string, i32) = swap((7, "hey"));
        return s.1 * 10 + s.0.len();
      }
    `,
      73,
    );
  });

  it("adapts unsuffixed literals to an annotated tuple's element types", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let p: (i64, i64) = (1, 2);
        return p.0 * 100 + p.1;
      }
    `,
      102n,
    );
  });

  it("nests tuples; a dotted numeric chain reads through levels", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let t = (1, (2, 3));
        return t.0 + t.1.0 + t.1.1;
      }
    `,
      6,
    );
  });

  it("keeps tuples in struct fields, enum payloads, arrays and generic args", async () => {
    await runMain(
      `
      struct Holder {
        pair: (i32, string)
      }
      enum Shape {
        Point((i32, i32)),
        Origin
      }
      struct Pair[T] {
        a: T,
        b: T
      }
      fn main() -> i32 {
        let h = Holder { pair: (4, "xy") };
        let mut s: Array[(i32, i32)] = Array.new();
        s.push((1, 2));
        s.push((3, 4));
        let p: Pair[(i32, string)] = Pair { a: (1, "a"), b: (2, "bb") };
        let mut sum = 0;
        for t in s {
          sum += t.0 + t.1;
        }
        match Shape.Point((8, 9)) {
          Shape.Point(pt) => { sum += pt.0 * pt.1; }
          Shape.Origin => {}
        }
        return h.pair.0 + h.pair.1.len() + sum + p.a.0 + p.b.1.len();
      }
    `,
      // h: 4 + 2; array: 3 + 7; shape: 72; pair: 1 + 2 => 4 + 2 + 10 + 72 + 3
      91,
    );
  });

  it("supports Option/Result payloads holding tuples, leak-free", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, (i32, i32)] = Map.new();
        m.set(1, (10, 2));
        match m.get(1) {
          Some((a, b)) => { return a * b; }
          None => { return 0; }
        }
      }
    `,
      20,
    );
  });

  it("reassigns a `let mut` tuple whole (no field-by-field writes)", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut t = (1, "one");
        t = (2, "three");
        return t.0 * 10 + t.1.len();
      }
    `,
      25,
    );
  });

  it("moves a tuple into a closure and stays leak-free", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let t = (3, "abcd");
        let f = fn() -> i32 {
          return t.0 * t.1.len();
        };
        return f();
      }
    `,
      12,
    );
  });
});

describe("tuples: destructuring", () => {
  it("destructures a let binding, with wildcards, leak-free", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let t = (5, "abcdef");
        let (n, _) = t;
        let (x, s) = (2, "hey");
        return n + x + s.len();
      }
    `,
      10,
    );
  });

  it("destructures a nested tuple", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let (a, (b, c)) = (1, (2, 3));
        return a * 100 + b * 10 + c;
      }
    `,
      123,
    );
  });

  it("destructures with an annotation and element-literal adaptation", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let (a, b): (i64, f64) = (3, 4);
        return a * 10 + (b as i64);
      }
    `,
      34n,
    );
  });

  it("the destructured tuple itself stays owned and drops at scope end", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let (a, b) = ("xx", (7, 8));
        let inner = b.0 + b.1;
        return a.len() * 100 + inner;
      }
    `,
      215,
    );
  });
});

describe("tuples: equality", () => {
  it("compares tuples element-wise with == and !=", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a = (1, "x", 3.0);
        let b = (1, "x", 3.0);
        let c = (1, "y", 3.0);
        if a == b && a != c && !(a == c) {
          return 42;
        }
        return 0;
      }
    `,
      42,
    );
  });

  it("compares nested tuples recursively", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a = (1, (2, "z"));
        let b = (1, (2, "z"));
        let c = (1, (2, "q"));
        if a == b && a != c {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("matches tuple patterns, exhaustively, leak-free", async () => {
    await runMain(
      `
      fn classify(t: (i32, string)) -> i32 {
        match t {
          (0, s) => { return s.len(); }
          (n, _) if n < 0 => { return -1; }
          (n, _) => { return n; }
        }
      }
      fn main() -> i32 {
        return classify((0, "abcd")) * 100 + classify((-5, "x")) * 10 + classify((7, "y")) + 1;
      }
    `,
      // 0 -> 4, -5 -> -1, 7 -> 7: 400 - 10 + 7 + 1
      398,
    );
  });

  it("matches nested tuple patterns inside enum payloads", async () => {
    await runMain(
      `
      fn main() -> i32 {
        match Some((2, 3)) {
          Some((a, b)) => { return a * b; }
          None => { return 0; }
        }
      }
    `,
      6,
    );
  });
});

describe("tuples: formatter", () => {
  it("round-trips tuple literals, types, destructure and patterns", () => {
    const src = `fn main() -> i32 {
  let t = (1, (2, "three"));
  let (a, (b, c)) = t;
  let ann: (i32, (i32, string)) = t;
  let mut n = a + b + c.len();
  let mut pairs: Array[(i32, (i32, i32))] = Array.new();
  pairs.push((1, (2, 0)));
  pairs.push((3, (4, 0)));
  for (k, v) in pairs {
    n += k * v.0;
  }
  match t {
    (x, (y, _)) => {
      n += x + y;
    }
  }
  return n;
}
`;
    const first = formatResult(src);
    assert.equal(first.diagnostics.length, 0, JSON.stringify(first.diagnostics));
    assert.equal(first.unplacedComments, 0);
    assert.ok(first.text.includes("(1, (2, \"three\"))"), first.text);
    assert.ok(first.text.includes("let (a, (b, c)) = t;"), first.text);
    assert.ok(first.text.includes(": (i32, (i32, string))"), first.text);
    assert.ok(first.text.includes("for (k, v) in pairs"), first.text);
    const second = formatResult(first.text);
    assert.equal(second.changed, false, "format must be idempotent");
    // And the formatted form must still compile.
    const compiled = check(first.text);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  });

  it("keeps a comment attached above a destructuring let", () => {
    const src = `fn main() -> i32 {
  // the pair
  let (a, b) = (1, 2);
  return a + b;
}
`;
    const res = formatResult(src);
    assert.equal(res.changed, false, JSON.stringify(res));
    assert.ok(res.text.includes("// the pair"));
  });
});

describe("tuples: rejections", () => {
  it("rejects an out-of-bounds integer field access", () => {
    reject(
      `
      fn main() -> i32 {
        let t = (1, 2);
        return t.9;
      }
    `,
      "index 9 is out of bounds",
    );
  });

  it("rejects a named field on a tuple", () => {
    reject(
      `
      fn main() -> i32 {
        let t = (1, 2);
        return t.x;
      }
    `,
      "has no field 'x'",
    );
  });

  it("rejects field-by-field assignment to a tuple", () => {
    reject(
      `
      fn main() -> i32 {
        let mut t = (1, 2);
        t.0 = 5;
        return t.0;
      }
    `,
      "tuple fields are immutable",
    );
  });

  it("rejects destructuring a non-tuple value", () => {
    reject(
      `
      fn main() -> i32 {
        let (a, b) = 42;
        return a;
      }
    `,
      "destructuring requires a tuple value",
    );
  });

  it("rejects a destructuring arity mismatch", () => {
    reject(
      `
      fn main() -> i32 {
        let (a, b, c) = (1, 2);
        return a;
      }
    `,
      "binds 3 name(s)",
    );
  });

  it("rejects a mismatched tuple literal against an annotated type", () => {
    reject(
      `
      fn main() -> i32 {
        let t: (i32, string) = (1, 2);
        return 0;
      }
    `,
      "expected '(i32, string)', found '(i32, i32)'",
    );
  });

  it("compares tuples holding a struct element through the element's impl", () => {
    accept(
      `
      struct P { x: i32 }
      fn main() -> i32 {
        let a = (1, P { x: 1 });
        let b = (1, P { x: 1 });
        if a == b {
          return 1;
        }
        return 0;
      }
    `,
    );
  });

  it("rejects == on tuples holding an incomparable element type", () => {
    reject(
      `
      fn main() -> i32 {
        let a = (1, Map.new[i32, i32]());
        let b = (1, Map.new[i32, i32]());
        if a == b {
          return 1;
        }
        return 0;
      }
    `,
      "does not support equality",
    );
  });

  it("rejects == on tuples holding a unit element", () => {
    reject(
      `
      fn main() -> i32 {
        let a = (1, ());
        let b = (1, ());
        if a == b {
          return 1;
        }
        return 0;
      }
    `,
      "does not support equality",
    );
  });

  it("rejects a tuple pattern against a non-tuple scrutinee", () => {
    reject(
      `
      fn main() -> i32 {
        match 5 {
          (a, b) => { return a; }
        }
      }
    `,
      "tuple pattern requires a tuple scrutinee",
    );
  });

  it("rejects a tuple pattern with the wrong arity", () => {
    reject(
      `
      fn main() -> i32 {
        match (1, 2) {
          (a, b, c) => { return a; }
        }
      }
    `,
      "has 3 element(s)",
    );
  });

  it("rejects (x,) — there are no single-element tuples", () => {
    reject(
      `
      fn main() -> i32 {
        let x = (1,);
        return x;
      }
    `,
      "single-element tuples are not supported",
    );
  });

  it("`let mut (a, b) = ...` declares writable names; the tuple itself stays immutable", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut (a, b) = (1, 2);
        a = a + 10;
        b += 20;
        return a * 100 + b;
      }
    `,
      1122,
    );
  });

  it("a plain `let` destructure still refuses the element write", () => {
    reject(
      `
      fn main() -> i32 {
        let (a, b) = (1, 2);
        a = 10;
        return a + b;
      }
    `,
      "cannot assign to immutable variable 'a'",
    );
  });

  it("a mutable capture of a `let mut` destructured element is refused, not silently copied", () => {
    const result = check(
      `
      fn main() -> i32 {
        let mut (a, b) = (1, 2);
        let g = fn() -> i32 {
          a = a + 1;
          return a;
        };
        return g() + a;
      }
    `,
    );
    assert.equal(result.ok, false, "the capture must refuse");
    assert.ok(
      result.diagnostics.some(
        (d) => d.code === "E0216" && d.message.includes("no single cell can carry the mutation"),
      ),
      JSON.stringify(result.diagnostics),
    );
  });

  it("a `let mut` destructure of a heap element rebinding leaks nothing", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut (s, n) = ("abc", 3);
        s = s + "de";
        n = s.len();
        return n;
      }
    `,
      5,
    );
  });
});

describe("tuples: exact refusal pins", () => {
  // The rejections above hold the messages by substring; these pins hold
  // each structural-law refusal by its exact message, code and span — the
  // tuple family's diagnostics name the count on both sides, and editors
  // underline the span directly, so a widened span or a reworded count
  // must fail here, not drift through.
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
    // The pinned range really is the text the message is about.
    assert.ok(source.slice(expected.start, expected.end).length > 0, "span must be non-empty");
  }

  it("a tuple literal with the wrong arity names both counts, on the literal", () => {
    const src = `fn main() -> i32 { let t: (i32, string) = (1, 2, 3); return 0; }`;
    expectDiag(src, {
      message: "tuple literal has 3 element(s), but the expected type '(i32, string)' has 2",
      code: "E0207",
      start: 42,
      end: 51,
    });
  });

  it("a match tuple pattern with the wrong arity names both counts, on the pattern", () => {
    const src = `fn main() -> i32 { let t = (1, 2); match t { (a, b, c) => { return a; } } }`;
    expectDiag(src, {
      message: "tuple pattern has 3 element(s), but tuple '(i32, i32)' has 2",
      code: "E0215",
      start: 45,
      end: 54,
    });
  });

  it("an if-let tuple pattern answers the same arity law as match", () => {
    const src = `fn main() -> i32 { let o = Some((1, 2)); if let Some((a, b, c)) = o { return a; } return 0; }`;
    expectDiag(src, {
      message: "tuple pattern has 3 element(s), but tuple '(i32, i32)' has 2",
      code: "E0215",
      start: 53,
      end: 62,
    });
  });

  it("a destructuring let with the wrong arity names the bindings and the fields", () => {
    const src = `fn main() -> i32 { let (a, b, c) = (1, 2); return 0; }`;
    expectDiag(src, {
      message: "pattern binds 3 name(s), but '(i32, i32)' has 2 field(s)",
      code: "E0215",
      start: 23,
      end: 32,
    });
  });

  it("destructuring a non-tuple refuses on the initializer, naming the type", () => {
    const src = `fn main() -> i32 { let (a, b) = 42; return a; }`;
    expectDiag(src, {
      message: "destructuring requires a tuple value, found 'i32'",
      code: "E0215",
      start: 32,
      end: 34,
    });
  });

  it("a nested pattern element that is not a tuple refuses on the element", () => {
    const src = `struct S { v: i32 }\nfn main() -> i32 { let (a, (b, c)) = (1, S { v: 2 }); return a; }`;
    expectDiag(src, {
      message: "cannot destructure 'S'; only tuples nest in a destructuring pattern",
      code: "E0215",
      start: 47,
      end: 53,
    });
  });

  it("a tuple field write refuses on the field name", () => {
    const src = `fn main() -> i32 { let mut t = (1, 2); t.0 = 5; return t.0; }`;
    expectDiag(src, {
      message: "tuple fields are immutable; bind a new tuple instead",
      code: "E0207",
      start: 41,
      end: 42,
    });
  });
});

describe("tuples: compile to balanced RC in hard spots", () => {
  it("a tuple-typed parameter consumed by a helper verifies statically", () => {
    const src = `
      fn sum(t: (i32, i32)) -> i32 {
        return t.0 + t.1;
      }
      fn main() -> i32 {
        return sum((20, 22));
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  });

  it("a 10k-iteration tuple loop ends at zero live objects", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let mut acc: i64 = 0;
        for i in 0..10000 {
          let (a, b) = (i, i as i64);
          acc += a as i64 + b;
        }
        return acc;
      }
    `,
      99990000n,
    );
  });
});
