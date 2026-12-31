import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * Negative and edge sweep for the collection literals, the `Type.new()` sugar
 * and the statement-vs-literal brace law. The positive suite
 * (collection-literals.test.ts) pins the happy paths; this file pins the
 * boundaries: the empty spellings, the pointed heterogeneity diagnostics
 * (with their exact spans), the map key law, the one-element forms, the
 * statement-`{` block law at the 256-token scan boundary, and the literal
 * shapes the grammar refuses (match patterns and header scrutinees).
 */

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
}

interface Rejection {
  code: string;
  message: string;
  start: number;
  end: number;
}

/** Rejects the program and returns the diagnostic containing `messagePart`. */
function reject(source: string, messagePart: string): Rejection {
  const result = check(source);
  assert.equal(result.ok, false, `expected the program to be rejected: ${source}`);
  const diag = result.diagnostics.find((d) => d.message.includes(messagePart));
  assert.ok(
    diag !== undefined,
    `wanted a diagnostic containing '${messagePart}': ${JSON.stringify(result.diagnostics)}`,
  );
  return diag as Rejection;
}

/** The exact source text a diagnostic's span covers. */
function spanText(source: string, diag: Rejection): string {
  return source.slice(diag.start, diag.end);
}

describe("literals: the empty spellings", () => {
  it("[] under an annotation is the empty array of the annotated type", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = [];
        a.push(41);
        return a.len() * 10 + a[0];
      }`,
      51,
    );
  });

  it("[] rides a string element annotation", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[string] = [];
        a.push("x");
        return a.len() * 10 + a[0].len();
      }`,
      11,
    );
  });

  it("[] under no annotation refuses with the type-information error (E0224)", async () => {
    // Nothing defaults silently to i32: the empty literal needs the
    // annotation (or the constructor spellings' type arguments) to build.
    const diag = reject(
      `fn main() -> i32 { let mut a = []; return 0; }`,
      "an empty array literal has no element type",
    );
    assert.equal(diag.code, "E0224", JSON.stringify(diag));
    // The annotation names it, and the push then takes an i32 and refuses a
    // string — the spelled type is the law, not a fallback.
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = [];
        a.push(7);
        return a.len() * 10 + a[0];
      }`,
      17,
    );
    reject(
      `fn main() -> i32 { let mut a: Array[i32] = []; a.push("x"); return 0; }`,
      "expected 'i32', found 'string'",
    );
  });

  it("[] rides a return type and a parameter type", async () => {
    await runMain(
      `fn make() -> Array[i64] {
        return [];
      }
      fn take(xs: Array[i64]) -> i32 {
        xs.len()
      }
      fn main() -> i32 {
        let mut a = make();
        a.push(3i64);
        return take([]) * 10 + a.len() + a[0] as i32;
      }`,
      4,
    );
  });

  it("[] under a Set annotation is a pointed type error (the empty set is Set.new())", () => {
    const diag = reject(
      `fn main() -> i32 { let s: Set[i32] = []; return 0; }`,
      "expected 'Set[i32]', found 'Array[i32]'",
    );
    // The span covers the literal itself.
    assert.equal(spanText(`fn main() -> i32 { let s: Set[i32] = []; return 0; }`, diag), "[]");
  });

  it("[] under a Map annotation is the same pointed type error", () => {
    reject(
      `fn main() -> i32 { let m: Map[string, i32] = []; return 0; }`,
      "expected 'Map[string, i32]', found 'Array[i32]'",
    );
  });

  it("{} under no annotation refuses with the type-information error (E0224)", async () => {
    // The empty braces are the empty map once an annotation types it — and
    // nothing is chosen for the author without one.
    const diag = reject(
      `fn main() -> i32 { let mut m = {}; return 0; }`,
      "an empty map literal has no key or value type",
    );
    assert.equal(diag.code, "E0224", JSON.stringify(diag));
    await runMain(
      `fn main() -> i32 {
        let mut m: Map[i32, i32] = {};
        m.set(1, 2);
        return m.len() * 10 + match m.get(1) { Some(v) => v, None => 0 };
      }`,
      12,
    );
    reject(
      `fn main() -> i32 { let mut m: Map[i32, i32] = {}; m.set("k", 1); return 0; }`,
      "Map.set key: expected 'i32', found 'string'",
    );
  });

  it("{} under a Set annotation is a pointed type error", () => {
    reject(
      `fn main() -> i32 { let s: Set[i32] = {}; return 0; }`,
      "expected 'Set[i32]', found 'Map[i32, i32]'",
    );
  });
});

describe("literals: pointed heterogeneity diagnostics", () => {
  const ARRAY_SRC = `fn main() -> i32 { let a = [1, 2, "s"]; return 0; }`;
  const SET_SRC = `fn main() -> i32 { let s: Set[i32] = {1, "x"}; return 0; }`;
  const MAP_KEY_SRC = `fn main() -> i32 { let m: Map[string, i32] = {"a": 1, 2: "b"}; return 0; }`;
  const MAP_VALUE_SRC = `fn main() -> i32 { let m: Map[string, i32] = {"a": 1, "b": true}; return 0; }`;

  it("the array element error underlines the offending element", () => {
    const diag = reject(ARRAY_SRC, "array literal element: expected 'i32', found 'string'");
    assert.equal(spanText(ARRAY_SRC, diag), '"s"');
    assert.equal(diag.code, "E0208");
  });

  it("the set element error underlines the offending element", () => {
    const diag = reject(SET_SRC, "set literal element: expected 'i32', found 'string'");
    assert.equal(spanText(SET_SRC, diag), '"x"');
  });

  it("the map key error underlines the key and the value error the value", () => {
    const key = reject(MAP_KEY_SRC, "map literal key: expected 'string', found 'i32'");
    assert.equal(spanText(MAP_KEY_SRC, key), "2");
    const value = reject(MAP_VALUE_SRC, "map literal value: expected 'i32', found 'bool'");
    assert.equal(spanText(MAP_VALUE_SRC, value), "true");
  });

  it("a heterogeneous literal inside a call argument keeps the pointed span", () => {
    const src = `fn f(a: Array[i32]) -> i32 { a.len() } fn main() -> i32 { return f([1, "x"]); }`;
    const diag = reject(src, "array literal element: expected 'i32', found 'string'");
    assert.equal(spanText(src, diag), '"x"');
  });

  it("a heterogeneous literal through a deferred binding's assignment keeps the span", () => {
    const src = `fn main() -> i32 { let a: Array[i32]; a = [1, "x"]; return 0; }`;
    const diag = reject(src, "array literal element: expected 'i32', found 'string'");
    assert.equal(spanText(src, diag), '"x"');
  });
});

describe("literals: the map key law", () => {
  it("the primitive types and Bytes are legal keys", async () => {
    await runMain(
      `fn main() -> i32 {
        let m: Map[string, i32] = {"s": 1};
        let mi: Map[i32, i32] = {1: 2};
        let ml: Map[i64, i32] = {3i64: 4};
        let mb: Map[bool, i32] = {true: 5};
        let my: Map[byte, i32] = {6byte: 7};
        let mc: Map[char, i32] = {'z': 8};
        let mut b: Bytes = Bytes.new();
        b.push(1);
        let mm: Map[Bytes, i32] = {b: 9};
        return m.len() + mi.len() + ml.len() + mb.len() + my.len() + mc.len() + mm.len();
      }`,
      7,
    );
  });

  it("two Bytes with the same content are one key: the entry updates in place", async () => {
    // The key law hashes Bytes by content, so a fresh twin object with the
    // same bytes reads as the same entry (the replaced value is released —
    // the leak check below proves the slot keeps exactly one value).
    await runMain(
      `fn main() -> i32 {
        let mut k: Bytes = Bytes.new();
        k.push(1);
        k.push(2);
        let mut m: Map[Bytes, i32] = {};
        m.set(k, 1);
        let mut twin: Bytes = Bytes.new();
        twin.push(1);
        twin.push(2);
        m.set(twin, 2);
        return m.len() * 10 + match m.get(twin) { Some(v) => v, None => 0 };
      }`,
      12,
    );
  });

  it("an unhashable key type is rejected with the reason named", () => {
    // The annotation must spell the unhashable key type: with a key-typed
    // annotation the law accepts it (tuples, structs and enums of key types
    // key tables now — see structural-keys.test.ts).
    for (const keyType of ["f64", "Array[i32]", "Set[i32]", "Map[i32, i32]"]) {
      const diag = reject(
        `fn main() -> i32 { let m: Map[${keyType}, i32] = Map.new(); return 0; }`,
        "Map keys:",
      );
      assert.ok(
        diag.message.includes(`'${keyType}' cannot be hashed`),
        `key type ${keyType}: ${diag.message}`,
      );
    }
  });

  it("an unhashable key in Map.new()'s annotation is rejected the same way", () => {
    reject(
      `fn main() -> i32 { let m: Map[f64, i32] = Map.new(); return 0; }`,
      "cannot be hashed",
    );
  });
});

describe("literals: one-element forms and the block law", () => {
  it("{ 5, } is a set, { 5 } a block with a tail — both work", async () => {
    await runMain(
      `fn main() -> i32 {
        let s: Set[i32] = { 5, };
        let v = { 5 };
        return s.len() * 10 + v;
      }`,
      15,
    );
  });

  it("a one-element map needs no comma; a trailing comma is tolerated", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Map[string, i32] = { "k": 1 };
        let b: Map[string, i32] = { "k": 1, };
        return a.len() + b.len();
      }`,
      2,
    );
  });

  it("a statement-leading brace with a comma chain stays a block and is a parse error", () => {
    // The statement law: a `{` that leads a statement is NEVER a literal, no
    // matter how literal-shaped the contents are. `{ 1, 2 };` therefore dies
    // as an expression statement followed by a comma.
    reject(
      `fn main() -> i32 { { 1, 2 }; return 0; }`,
      "expected ';' or '}' after expression, found ','",
    );
  });

  it("an arm body with a comma chain stays a block, not a set", () => {
    // `None => {}` is unchanged: arm bodies are blocks too.
    reject(
      `fn main() -> i32 { match 1 { 1 => { 1, 2 } _ => { return 0; } } }`,
      "expected ';' or '}' after expression, found ','",
    );
  });

  it("a label inside braces keeps the block reading (no flip on the label's colon)", () => {
    // The scan's colon rule must not read `outer:` as a map key: the
    // Ident-followed-by-While/For guard keeps this a block.
    const src = `fn main() -> i32 {
      let v = {
        outer: while true {
          break outer;
        }
        7
      };
      return v;
    }`;
    const result = check(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("literals: the bounded statement scan in expression position", () => {
  // The scan (parser.ts looksLikeCollectionLiteral, COLLECTION_LIT_SCAN_LIMIT
  // = 256) reads at most 255 tokens after the brace. A comma reached inside
  // the window decides LITERAL; a brace whose first deciding token sits past
  // the window reads as a BLOCK. The padding below is a parenthesized plus
  // chain (2n+1 tokens), so the comma after it lands at token offset 2n+2.
  const chain = (n: number): string =>
    Array.from({ length: n }, (_, k) => k + 1).join(" + ");

  it("a comma inside the window: set literal, however long the padding", async () => {
    // comma at offset 202 <= 255: literal.
    await runMain(
      `fn main() -> i32 {
        let s: Set[i32] = {(${chain(100)}), 3};
        return s.len();
      }`,
      2,
    );
  });

  it("a comma just inside the boundary still reads as a literal", async () => {
    // comma at offset 254 (2*126+2): still inside the 255-token window.
    await runMain(
      `fn main() -> i32 {
        let s: Set[i32] = {(${chain(126)}), 3};
        return s.len();
      }`,
      2,
    );
  });

  it("a comma past the boundary flips the reading to a block: parse error", () => {
    // comma at offset 256 (2*127+2): outside the window, so the brace reads
    // as a block expression and the comma is the error — the meaning FLIPPED
    // with nothing but padding length changed.
    reject(
      `fn main() -> i32 { let s: Set[i32] = {(${chain(127)}), 3}; return s.len(); }`,
      "expected ';' or '}' after expression, found ','",
    );
  });

  it("a colon past the boundary flips a map literal into a block too", () => {
    reject(
      `fn main() -> i32 { let m: Map[i32, i32] = {(${chain(140)}): 5}; return m.len(); }`,
      "expected ';' or '}' after expression, found ':'",
    );
  });

  it("past the boundary, a brace whose body is one expression is still a legal block", async () => {
    // The flip is not a trap: block-with-a-tail stays valid, so the same
    // padding without a comma compiles as a block whose value is the sum.
    await runMain(
      `fn main() -> i32 {
        let v = {(${chain(140)})};
        return v;
      }`,
      (140 * 141) / 2,
    );
  });
});

describe("literals: positions that refuse them", () => {
  it("a collection literal is not a match pattern", () => {
    // The bracketed form joined the pattern language as the slice pattern;
    // over a non-array scrutinee it refuses with the slice wording now.
    reject(
      `fn main() -> i32 { match 1 { [1] => { return 1; } _ => { return 0; } } }`,
      "slice patterns match Array[T], Slice[T] and fixed arrays, found 'i32'",
    );
    reject(
      `fn main() -> i32 { match 1 { {"k": 1} => { return 1; } _ => { return 0; } } }`,
      "expected pattern, found '{'",
    );
  });

  it("an array literal is a matchable scrutinee (the slice patterns joined)", () => {
    const result = check(`fn main() -> i32 { match [1, 2] { _ => { return 0; } } }`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a brace chain in a match scrutinee reads as a block and dies at the separator", () => {
    // Header contexts keep brace literals off: the scrutinee `{1, 2}` parses
    // as a block expression, and the comma is the parse error.
    reject(
      `fn main() -> i32 { match {1, 2} { _ => { return 0; } } }`,
      "expected ';' or '}' after expression, found ','",
    );
  });

  it("literals ride the non-header positions: while condition via parens, for iterable, returns", async () => {
    // A `[` literal is fine in a while condition (leading `[` is
    // unambiguous); braces need the parenthesized form in header contexts.
    await runMain(
      `fn main() -> i32 {
        let mut t = 0;
        while [1].len() > 0 {
          t += 1;
          break;
        }
        for x in [10, 20] {
          t += x;
        }
        let a = returnLit();
        t += a.len();
        return t;
      }
      fn returnLit() -> Array[i32] {
        [7, 8]
      }`,
      1 + 30 + 2,
    );
  });

  it("literals nest through every aggregate shape and stay leak-free", async () => {
    await runMain(
      `fn main() -> i32 {
        let grid: Array[Array[Map[string, i32]]] = [[{"a": 1}, {"b": 2}], [{"c": 3}]];
        let mut t = 0;
        for row in grid {
          for m in row {
            t += m.len();
          }
        }
        let pairs: Map[string, Array[i32]] = {"xs": [1, 2, 3]};
        t += pairs.len() * 10;
        return t;
      }`,
      3 + 10,
    );
  });
});

describe("literals: malformed shapes", () => {
  it("a set literal missing its closing brace before a statement", () => {
    reject(
      `fn main() -> i32 { let s: Set[i32] = {1, 2; return 0; }`,
      "'}' after the set literal",
    );
  });

  it("a map literal entry missing its colon is pointed at the entry", () => {
    reject(
      `fn main() -> i32 { let m = {"k": 1, "x" 2}; return 0; }`,
      "':' after the key in a map literal",
    );
  });

  it("an array literal unterminated", () => {
    reject(
      `fn main() -> i32 { let a = [1, 2; return 0; }`,
      "']' after the array literal",
    );
  });

  it("a parenthesized set literal in a header position rides the parens", async () => {
    // Parens re-enable brace literals, so a match scrutinee can carry a set
    // value through them (the scrutinee type error is then the pointed one).
    reject(
      `fn main() -> i32 { match ({1, 2}) { _ => { return 0; } } }`,
      "match scrutinee must be an enum, a struct or a matchable primitive type",
    );
  });
});

describe("literals: the fixed-array literal type laws, pinned exactly", () => {
  // The repeat spelling's count is part of the type: under a `[T; N]`
  // expectation the wrong count refuses on the literal, the zero and the
  // heap-typed fill refuse with the E0220 law, and every pin here holds the
  // exact message, code and span so a reword or a widened range fails.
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
    assert.equal(
      spanText(source, hit as Rejection),
      source.slice(expected.start, expected.end),
      "the pinned range is the span the checker reported",
    );
  }

  it("a repeat literal for the wrong count names the count to write", () => {
    const src = `fn main() -> i32 { let fa: [i32; 3] = [7; 4]; return fa.0; }`;
    expectDiag(src, {
      message:
        "a '[v; 4]' literal for '[i32; 3]' repeats the wrong count: the element count is part of the type — write '[v; 3]'",
      code: "E0208",
      start: 38,
      end: 44,
    });
  });

  it("a fixed-array expectation on a plain literal needs exactly N elements", () => {
    const src = `fn main() -> i32 { let fa: [i32; 3] = [1, 2, 3, 4]; return fa.0; }`;
    expectDiag(src, {
      message:
        "a fixed-array literal for '[i32; 3]' needs exactly 3 element(s), found 4 — the element count is part of the type",
      code: "E0208",
      start: 38,
      end: 50,
    });
  });

  it("'[v; 0]' refuses with the zero-length law (E0220)", () => {
    const src = `fn main() -> i32 { let fa: [i32; 3] = [7; 0]; return 0; }`;
    expectDiag(src, {
      message:
        "'[v; 0]' is refused: a fixed array holds at least one element — a zero-length inline group has no layout and no element to copy; use 'Array[T]' (which starts empty) or repeat at least once",
      code: "E0220",
      start: 38,
      end: 44,
    });
  });

  it("a heap-typed fill refuses with the element-type law (E0220)", () => {
    const src = `fn main() -> i32 { let fa = ["a"; 2]; return 0; }`;
    expectDiag(src, {
      message:
        "'[string; 2]' is refused: a fixed array's element type must be non-heap — i32, i64, f32, f64, bool, byte, char, a value struct, or another fixed array — because the whole array is stored inline without a heap object; use 'Array.new(2, v)' for heap-typed fills",
      code: "E0220",
      start: 29,
      end: 32,
    });
  });
});
