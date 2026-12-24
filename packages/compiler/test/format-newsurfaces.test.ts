import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, formatResult, instantiateRho } from "../src/index.js";

/**
 * Formatter pins for the deepened new-surface AST shapes the fuzzer
 * generates, that no other format test
 * reaches: labeled `while let`, the statement-position no-else `if let`,
 * the deep if-let nest and wide else-if-let chain the width-memo stress
 * shapes walk, the Option/Result builtin method chains, a `Result` main's
 * `?` chain, and the `char as string` / `s += c` spellings. Every block
 * checks: the formatted text parses, fmt∘fmt is idempotent, no comment is
 * lost, and (where a comment sits inside) it stays placed.
 */

/** The structural contract shared by every block here. */
function assertFmtContract(source: string, mustKeep: string[] = []): void {
  const one = formatResult(source);
  assert.equal(one.diagnostics.length, 0, `source must parse: ${one.diagnostics[0]?.message}`);
  const two = formatResult(one.text);
  assert.equal(two.text, one.text, "fmt∘fmt must be idempotent");
  const count = (s: string) => (s.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) || []).length;
  assert.equal(count(one.text), count(source), "no comment may be lost");
  for (const keep of mustKeep) {
    assert.ok(one.text.includes(keep), `formatted text must keep ${JSON.stringify(keep)}:\n${one.text}`);
  }
}

describe("formatter: deepened new-surface shapes", () => {
  it("prints a labeled while let back with its labeled break and continue", () => {
    const src = `fn main() -> i32 {
  let mut i = 0;
  let mut n = 0;
  outer: while let Some(c) = "abXc".charAt(i) {
    i += 1;
    // skip the a's
    if c == 'a' {
      continue outer;
    }
    if c == 'X' {
      break outer;
    }
    n += 1;
  }
  n * 10 + i
}
`;
    assertFmtContract(src, ["outer: while let Some(c)", "continue outer;", "break outer;", "// skip the a's"]);
  });

  it("keeps a statement-position no-else if let followed by a statement", () => {
    const src = `fn main() -> i32 {
  let o: Option[i32] = Some(3);
  let mut x0 = 0;
  if let Some(x) = o {
    x0 += x;
  }
  x0 += 1;
  x0
}
`;
    const one = formatResult(src);
    assert.equal(one.diagnostics.length, 0);
    assert.equal(formatResult(one.text).text, one.text, "fmt∘fmt idempotent");
    assert.ok(!one.text.includes("};"), "no stray semicolon after the block");
  });

  it("survives a deep if-let nest and a wide else-if-let chain (the width-memo shapes)", () => {
    const depth = 30;
    let src = "fn main() -> i32 {\n";
    src += "  let mut o: Option[i32] = Some(7);\n";
    for (let i = 0; i < depth; i++) {
      src += "  ".repeat(i + 1) + `if let Some(x${i}) = o {\n`;
      src += "  ".repeat(i + 2) + `o = if x${i} > 1 { Some(x${i} - 1) } else { None };\n`;
    }
    src += "  ".repeat(depth + 1) + "return 0;\n";
    for (let i = depth - 1; i >= 0; i--) {
      src += "  ".repeat(i + 1) + "} else {\n" + "  ".repeat(i + 2) + `return ${(i % 7) + 1};\n` + "  ".repeat(i + 1) + "}\n";
    }
    src += "}\n";
    assertFmtContract(src);
    const arms = 40;
    let chain = "fn main() -> i32 {\n";
    chain += '  let r: Result[i32, string] = Result.Err("miss");\n  let mut acc = 0;\n';
    chain += "  if let Ok(v0) = r {\n    acc += v0;\n";
    for (let i = 1; i < arms; i++) chain += `  } else if let Ok(v${i}) = r {\n    acc += v${i};\n`;
    chain += "  } else {\n    acc += 7;\n  }\n  return acc;\n}\n";
    assertFmtContract(chain);
  });

  it("prints Option/Result method chains back, first-class fn argument included", () => {
    const src = `fn dbl(x: i32) -> i32 {
  x * 2
}
fn main() -> i32 {
  let o: Option[i32] = Some(5);
  let r: Result[i32, string] = Result.Err("bad");
  let mut acc = o.unwrapOr(0);
  acc += Some(4).map(fn(x: i32) -> i32 { x * 2 + 1 }).unwrapOr(0);
  acc += o.map(dbl).unwrapOr(0);
  acc += o.andThen(fn(x: i32) -> Option[i32] {
    if x > 3 {
      Some(x * 10)
    } else {
      None
    }
  }).unwrapOr(0);
  acc += r.mapErr(fn(e: string) -> i32 { e.len() }).unwrapOr(0);
  // the chains decide
  if r.isErr() {
    acc += 1;
  }
  acc
}
`;
    assertFmtContract(src, [".map(dbl)", ".andThen(", ".mapErr(fn(e: string) -> i32 {", "// the chains decide"]);
  });

  it("prints a Result main's ? chain back unchanged", () => {
    const src = `fn step(n: i32) -> Result[i32, string] {
  if n > 400 {
    return Result.Err("too big");
  }
  Result.Ok(n * 2 + 1)
}
fn main() -> Result[i32, string] {
  let a = step(3)?;
  let mut t = a;
  for i in 0..2 {
    t += step(t)?;
  }
  if let Ok(v) = step(t) {
    t += v % 1000;
  }
  Result.Ok(t)
}
`;
    assertFmtContract(src, ["fn main() -> Result[i32, string]", "step(3)?", "step(t)?;"]);
  });

  it("prints the char-as-string and char-append spellings back", () => {
    // The printer drops the redundant parens around a cast's receiver —
    // `c2 as string.len()` — because the cast's type grammar ends at the
    // type name, so the method still applies to the cast result; the drop
    // is layout, not semantics (both spellings compile identically).
    const src = `fn main() -> i32 {
  let c1 = 'x';
  let c2 = 'é';
  let t = c1 as string;
  let mut s = "a";
  s += c1;
  s += c2;
  for i in 0..2 {
    s += c1;
  }
  // bytes decide the lens
  t.len() * 100 + s.len() * 10 + (c2 as string).len()
}
`;
    assertFmtContract(src, ["c1 as string", "s += c1;", "s += c2;", "c2 as string.len()", "// bytes decide the lens"]);
  });
});


describe("format: the async surface's marks print back", () => {
  it("an async extern keeps its async mark, in the canonical mark order", () => {
    assertFmtContract('extern "env" async fn fetch(url: string) -> string;\n', ["async fn fetch"]);
    assertFmtContract('extern "env" async throws optional fn fetch(url: string) -> string;\n', [
      "throws optional async fn fetch",
    ]);
  });

  it("an async fn keeps its async mark, after pub", () => {
    assertFmtContract("pub async fn one() -> i32 {\n  1\n}\n", ["pub async fn one"]);
    assertFmtContract("async fn two() -> i32 {\n  2\n}\n", ["async fn two"]);
  });
});

describe("format: the fallible cast's postfix spellings run identically", () => {
  it("the formatted cast-with-postfix chain compiles and answers the original's value", async () => {
    // The cast's target grammar swallows a dotted field chain, so the
    // printer keeps the parens around a cast before a field suffix; the
    // call suffix rides the parser's own valve and prints bare. Both
    // formatted spellings must compile and answer the original's value
    // (fuzz gen seed 500336: the field spelling printed bare refused to
    // compile with "unknown type 'Seed.n'").
    const src = `struct Seed {
  n: i32,
}

impl From[string] for Seed {
  fn from(s: string) -> Seed {
    return Seed { n: s.len() };
  }
}

impl TryFrom[string] for Seed {
  fn tryFrom(s: string) -> Result[Seed, string] {
    if s == "v42" {
      return Result.Ok(Seed { n: 42 });
    }
    return Result.Err("no");
  }
}

fn main() -> i32 {
  let field = ("v42" as Seed).n * 10;
  let call = ("v42" as? Seed).unwrapOr(Seed { n: 3 }).n;
  field + call
}
`;
    const first = compile(src);
    assert.equal(first.ok, true, first.diagnostics[0]?.message);
    const run = async (text: string): Promise<number> => {
      const c = compile(text);
      assert.equal(c.ok, true, c.diagnostics[0]?.message);
      const instance = await instantiateRho(c.wasm!.slice(), () => {});
      return (instance.exports["main"] as () => number)();
    };
    const before = await run(src);
    assert.equal(before, 72, "field = 3*10 from From, call = 42 from TryFrom");
    const res = formatResult(src);
    assert.equal(res.diagnostics.length, 0);
    // The field suffix keeps its parens (the chain would otherwise re-read
    // as the target's path); the call chain rides the parser's valve and
    // prints bare — the single-segment target re-reads identically.
    assert.ok(res.text.includes(`("v42" as Seed).n`), res.text);
    assert.ok(res.text.includes(`"v42" as? Seed.unwrapOr`), res.text);
    const after = await run(res.text);
    assert.equal(after, before, "the formatted program answers the same value");
  });
});
