import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format, formatResult, instantiateRho, parse, type Expr } from "../src/index.js";
import type { FormatResult } from "../src/format.js";

/**
 * The collection literals `[a, b]` (array), `{k: v, ...}` (map) and
 * `{a, b, ...}` (set), plus the `Type.new()` constructor sugar on the four
 * builtin collection names and the `Bytes.new(n)` preallocating form. Every
 * runtime case ends at zero live objects: literals lower to the ordinary
 * `*_new` + insert sequences, so the RC discipline must treat them exactly
 * like the builtin calls they stand for.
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

function assertWellFormatted(source: string, expected: string): void {
  const result = formatResult(source);
  assert.deepEqual(result.diagnostics, [], result.diagnostics.map((d) => d.message).join("; "));
  assert.equal(result.unplacedComments, 0);
  assert.equal(result.text, expected);
  assert.equal(format(result.text), result.text, "formatting must be idempotent");
}

describe("array literals", () => {
  it("builds an Array[i32] under an annotation and leaks nothing", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a: Array[i32] = [10, 20, 30];
        return a[0] + a[1] + a[2];
      }
    `,
      60,
    );
  });

  it("infers the element type from the first element", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let a = [3, 1, 2];
        return a.len() * 10 + a[0];
      }
    `,
      33,
    );
  });

  it("adapts unsuffixed integer elements to an i64 expectation", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let a: Array[i64] = [1, 2];
        return a[0] + a[1];
      }
    `,
      3n,
    );
  });

  it("nests and chains indexing through the literal", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let grid: Array[Array[i32]] = [[1, 2], [3, 4]];
        return grid[1][0] * 10 + grid[0][1];
      }
    `,
      32,
    );
  });

  it("takes the element type from a parameter position", async () => {
    await runMain(
      `
      fn sum(xs: Array[i32]) -> i32 {
        let mut total = 0;
        for x in xs {
          total += x;
        }
        return total;
      }
      fn main() -> i32 {
        return sum([1, 2, 3, 4]);
      }
    `,
      10,
    );
  });

  it("allows a leading '[' in an if condition (unambiguous form)", async () => {
    await runMain(
      `
      fn main() -> i32 {
        if [1, 2].len() == 2 {
          return 1;
        }
        return 0;
      }
    `,
      1,
    );
  });

  it("keeps heap elements leak-free over a push-heavy loop", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let table: Array[Array[string]] = [["a", "bb"], ["ccc"]];
        let mut total = 0;
        for row in table {
          for s in row {
            total += s.len();
          }
        }
        return total;
      }
    `,
      6,
    );
  });

  it("rejects heterogeneous elements without inventing a fallback", () => {
    reject(
      `fn main() -> i32 { let a = [1, "s"]; return 0; }`,
      "array literal element",
    );
  });
});

describe("map literals", () => {
  it("builds a Map[string, i32] and reads through get", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = {"a": 1, "b": 2};
        let mut t = 0;
        match m.get("a") {
          Some(v) => { t += v; }
          None => { t += 100; }
        }
        match m.get("b") {
          Some(v) => { t += v; }
          None => { t += 100; }
        }
        return t;
      }
    `,
      3,
    );
  });

  it("infers key and value types from the first entry", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m = {"x": 5, "y": 6};
        return m.len() * 10 + m.keys().len();
      }
    `,
      22,
    );
  });

  it("writes a repeated key last-wins, exactly like an explicit set", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = {"k": 1, "k": 2};
        match m.get("k") {
          Some(v) => { return v; }
          None => { return 0; }
        }
      }
    `,
      2,
    );
  });

  it("treats {} under an annotation as the empty map", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = {};
        return m.len();
      }
    `,
      0,
    );
  });

  it("iterates a map literal", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = {"a": 1, "b": 2};
        let mut t = 0;
        for (k, v) in m {
          t += v + k.len();
        }
        return t;
      }
    `,
      5,
    );
  });

  it("rejects a heterogeneous value row", () => {
    reject(
      `fn main() -> i32 { let m = {"a": 1, "b": "s"}; return 0; }`,
      "map literal value",
    );
  });
});

describe("set literals", () => {
  it("builds a Set[i32] with dedup, exactly like repeated add", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s: Set[i32] = {1, 2, 2, 1};
        return s.len();
      }
    `,
      2,
    );
  });

  it("keeps the one-element spelling { x, } a set", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s: Set[string] = {"x",};
        return s.len();
      }
    `,
      1,
    );
  });

  it("infers the element type and checks membership", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s = {"red", "green"};
        if s.has("red") {
          return s.len();
        }
        return 99;
      }
    `,
      2,
    );
  });

  it("keeps a heap-element set leak-free over mutation", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[string] = {"a", "bb"};
        s.remove("a");
        s.add("ccc");
        let mut n = 0;
        for e in s {
          n += e.len();
        }
        return n;
      }
    `,
      5,
    );
  });
});

describe("brace literals vs blocks: the statement law", () => {
  it("statement-leading braces stay a block", async () => {
    // A scoped block with a binding and a tail, exactly as before the
    // literals existed: the statement loop never enters literal mode.
    await runMain(
      `
      fn main() -> i32 {
        let a = 5;
        {
          let a = 1;
          a
        }
        a + 1
      }
    `,
      6,
    );
  });

  it("an arm body {} stays an empty block, not the empty map", async () => {
    await runMain(
      `
      fn main() -> i32 {
        match 1 {
          1 => {}
          _ => { return 2; }
        }
        return 0;
      }
    `,
      0,
    );
  });

  it("a loop label inside braces keeps the block reading", async () => {
    await runMain(
      `
      fn main() -> i32 {
        {
          outer: while true {
            break outer;
          }
        }
        return 7;
      }
    `,
      7,
    );
  });

  it("a block with a tail still parses as a block", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let v = { 41 };
        return v + 1;
      }
    `,
      42,
    );
  });

  it("map and set literals ride nested positions", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m = {"in": [1, 2]};
        match m.get("in") {
          Some(xs) => { return xs.len(); }
          None => { return 0; }
        }
      }
    `,
      2,
    );
  });
});

describe("constructor sugar: Type.new()", () => {
  it("Array.new() under an annotation behaves like array_new()", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = Array.new();
        a.push(7);
        return a.len() * 10 + a[0];
      }
    `,
      17,
    );
  });

  it("Map.new() takes key and value types from the annotation", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("k", 41);
        match m.get("k") {
          Some(v) => { return v; }
          None => { return 0; }
        }
      }
    `,
      41,
    );
  });

  it("Set.new() and Bytes.new() round-trip", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("q");
        let mut b: Bytes = Bytes.new();
        b.push(66);
        return s.len() * 10 + b.len();
      }
    `,
      11,
    );
  });

  it("the bare builtin spellings remain valid", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut a: Array[i32] = array_new();
        let mut m: Map[string, i32] = map_new();
        let mut s: Set[i32] = set_new();
        a.push(1);
        m.set("x", 1);
        s.add(1);
        return a.len() + m.len() + s.len();
      }
    `,
      3,
    );
  });

  it("takes element types from the context without an annotation", async () => {
    await runMain(
      `
      fn fill(a: Array[i32]) -> i32 {
        return a.len();
      }
      fn main() -> i32 {
        return fill(Array.new());
      }
    `,
      0,
    );
  });

  it("rejects extra arguments past each type's surface", () => {
    // The one-arg form is the preallocating constructor (the Bytes.new(n)
    // law); Array's two-argument form is the fill/tabulate constructor, so
    // the surface ends at two there — three refuse. Map and Set keep the
    // capacity-hint-only surface: two arguments refuse.
    reject(`fn main() -> i32 { let a: Array[i32] = Array.new(1, 2, 3); return 0; }`, "Array.new expects 0, 1 or 2 argument(s)");
    reject(`fn main() -> i32 { let m: Map[i32, i32] = Map.new(1, 2); return 0; }`, "Map.new expects 0 or 1 argument");
    reject(`fn main() -> i32 { let s: Set[i32] = Set.new(1, 2); return 0; }`, "Set.new expects 0 or 1 argument");
  });

  it("a shadowing variable named Array keeps its meaning", () => {
    // The sugar applies only when the receiver names no local; a variable
    // named `Array` reaches the ordinary path (and its own errors).
    const result = check(`fn main() -> i32 { let Array = 3; return Array; }`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("Bytes.new(n): the preallocating constructor", () => {
  it("grows into the reserved capacity without changing the len law", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut b: Bytes = Bytes.new(1024);
        let mut i = 0;
        while i < 1024 {
          b.push(65);
          i += 1;
        }
        return b.len() * 10 + b.get(0);
      }
    `,
      10240 + 65,
    );
  });

  it("clamps n below the starter buffer to the plain form's object", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut b: Bytes = Bytes.new(0);
        b.push(1);
        return b.len();
      }
    `,
      1,
    );
  });

  it("stays leak-free over a fresh-buffer loop", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut n = 0;
        while n < 100 {
          let mut b: Bytes = Bytes.new(2048);
          b.push(7);
          n += b.len();
        }
        return n;
      }
    `,
      100,
    );
  });

  it("rejects a non-i32 capacity", () => {
    reject(
      `fn main() -> i32 { let b: Bytes = Bytes.new("x"); return 0; }`,
      "Bytes.new capacity",
    );
  });
});

describe("literals: formatter", () => {
  it("prints literals on one line and stays idempotent", () => {
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = [ 1 ,2 ];\n  let m = { \"k\" : 1 };\n  let s = { 1, 2 };\n  0\n}\n",
      "fn main() -> i32 {\n  let a = [1, 2];\n  let m = { \"k\": 1 };\n  let s = { 1, 2 };\n  0\n}\n",
    );
  });

  it("keeps the one-element set's trailing comma", () => {
    // `{ x }` is a block with a tail; only the comma spelling re-parses as a
    // set, so the printer must not drop it.
    assertWellFormatted(
      "fn main() -> i32 {\n  let s: Set[i32] = { 5 , };\n  0\n}\n",
      "fn main() -> i32 {\n  let s: Set[i32] = { 5, };\n  0\n}\n",
    );
  });

  it("prints the empty map as {} and keeps it a map on re-parse", () => {
    assertWellFormatted(
      "fn main() -> i32 {\n  let m: Map[string, i32] = { };\n  0\n}\n",
      "fn main() -> i32 {\n  let m: Map[string, i32] = {};\n  0\n}\n",
    );
  });

  it("returns the source untouched for a comment inside a literal", () => {
    const src = "fn main() -> i32 {\n  let a = [1, /* why */ 2];\n  0\n}\n";
    const result: FormatResult = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 1);
    assert.equal(result.changed, false);
    assert.equal(result.text, src);
    assert.equal(format(result.text), result.text, "idempotent");
  });

  it("places own-line comments around a literal-bearing statement", () => {
    assertWellFormatted(
      "fn main() -> i32 {\n  // the table\n  let a = [1, 2];\n  0\n}\n",
      "fn main() -> i32 {\n  // the table\n  let a = [1, 2];\n  0\n}\n",
    );
  });
});

describe("literals: malformed shapes are parse errors", () => {
  it("rejects an unterminated array literal", () => {
    reject(`fn main() -> i32 { let a = [1, 2; return 0; }`, "']' after the array literal");
  });

  it("rejects a later map entry missing its colon", () => {
    reject(
      `fn main() -> i32 { let m = {"k": 1, "x" 2}; return 0; }`,
      "':' after the key in a map literal",
    );
  });

  it("rejects an unterminated set literal", () => {
    reject(`fn main() -> i32 { let s: Set[i32] = {1, 2; return 0; }`, "'}' after the set literal");
  });
});

describe("literals: collection-literal routing (no defensive RBrace arm in the set branch — this battery is the guard)", () => {
  // parseCollectionLiteral's set branch keeps no defensive arm for
  // "first element parsed, next token is `}`": looksLikeCollectionLiteral
  // only promises a literal when a `,` or `:` sat at depth 0, and no
  // expression consumes a depth-0 comma, so a bare `{a}` is refused by the
  // scan and parsed as a block. Such an arm's firing would have been
  // observable: it rewound and returned the EMPTY map, silently turning a
  // one-element set into an empty one — so none exists, and a scan that
  // ever lied lands in the rewind-block path, whose diagnostics are loud.
  // The battery drives every shape the scan promises
  // (comma/colon at depth 0, including the corners where the depth
  // accounting and the parser's consumption could diverge) plus the
  // block-refusal shapes, and pins the parsed AST kinds — any divergence
  // from the scan's promise goes red here. The proof: the only
  // empty-entries map is the literal `{}`.
  const probe = (shape: string): { kind: string; count: number | undefined; diags: number } => {
    const src = `struct Point { x: i32 }\nfn main() -> i32 { let probe = ${shape}; return 0; }`;
    const { module, diagnostics } = parse(src);
    const fn = module.items.find((i) => i.kind === "FnDecl")!;
    const letStmt = fn.body.stmts[0]! as { init?: Expr | undefined };
    const init = letStmt.init!;
    const shaped = init as { entries?: unknown[]; elems?: unknown[] };
    return {
      kind: init.kind,
      count: shaped.entries !== undefined ? shaped.entries.length : shaped.elems !== undefined ? shaped.elems.length : undefined,
      diags: diagnostics.length,
    };
  };

  it("every shape the scan promises parses to a map or set with its exact contents", () => {
    for (const [shape, kind, count] of [
      ["{}", "MapLitExpr", 0],
      ["{a,}", "SetLitExpr", 1],
      ["{a, b}", "SetLitExpr", 2],
      ["{a, b,}", "SetLitExpr", 2],
      ["{k: v}", "MapLitExpr", 1],
      ["{ x : y }", "MapLitExpr", 1],
      ["{f(1, 2), x}", "SetLitExpr", 2],
      ["{a[0], b}", "SetLitExpr", 2],
      ["{ {1: 2}, 3 }", "SetLitExpr", 2],
      ["{ {1}, 2 }", "SetLitExpr", 2],
      ["{ a(1), }", "SetLitExpr", 1],
      ["{ Point { x: 1 }, 2 }", "SetLitExpr", 2],
    ] as const) {
      const got = probe(shape);
      assert.equal(got.kind, kind, shape);
      assert.equal(got.count, count, shape);
      assert.equal(got.diags, 0, shape);
    }
  });

  it("the shapes the scan refuses stay blocks — a bare {a} never reaches the collection parser", () => {
    assert.deepEqual(probe("{a}"), { kind: "BlockExpr", count: undefined, diags: 0 });
    // `{a b}` has no separator either: block, with the block parser's usual
    // diagnostic for the statement shape.
    const got = probe("{a b}");
    assert.equal(got.kind, "BlockExpr", "{a b}");
    assert.equal(got.diags, 1, "{a b}");
  });

  it("the empty map is spelled by `{}` alone — the removed defensive arm has no shape that could have fired it (class c)", () => {
    for (const shape of ["{}", "{a,}", "{a, b}", "{k: v}", "{a}", "{f(1, 2), x}", "{a[0], b}", "{ {1: 2}, 3 }", "{ {1}, 2 }", "{ a(1), }", "{ Point { x: 1 }, 2 }", "{a b}"]) {
      const got = probe(shape);
      if (got.kind === "MapLitExpr") {
        assert.equal(got.count, shape === "{}" ? 0 : 1, shape);
      }
      assert.ok(!(got.kind === "MapLitExpr" && got.count === 0) || shape === "{}", shape);
    }
  });
});
