import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, format, formatResult, instantiateRho, parse, scanComments } from "../src/index.js";
import { FORMAT_WIDTH } from "../src/format.js";

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

/** The AST with every span stripped, so two parses can be compared structurally. */
function astShape(source: string): unknown {
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, [], "expected the source to parse cleanly");
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (node === null || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      // `segmentSpans` is the path chain's per-segment span list — layout,
      // not shape, exactly like the single-span keys.
      if (key === "span" || key.endsWith("Span") || key === "segmentSpans") continue;
      out[key] = strip(value);
    }
    return out;
  };
  return strip(parsed.module);
}

function commentsOf(source: string): string[] {
  return scanComments(source).map((c) => c.text.trimEnd());
}

/** The properties every formatted source must satisfy. */
function assertWellFormatted(source: string, expected: string): void {
  const result = formatResult(source);
  assert.deepEqual(
    result.diagnostics,
    [],
    `unexpected parse diagnostics: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.equal(result.unplacedComments, 0, "every comment should be placeable");
  assert.equal(result.text, expected);
  assert.deepEqual(commentsOf(result.text), commentsOf(source), "comments must be kept, in order");
  assert.deepEqual(astShape(result.text), astShape(source), "formatting must not change the AST");
  assert.equal(format(result.text), result.text, "formatting must be idempotent");
}

/** Sources where a comment sits where the printer must not move it. */
function assertLeftUntouched(source: string): void {
  const result = formatResult(source);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.unplacedComments > 0, "the unplaceable comment should be reported");
  assert.equal(result.changed, false);
  assert.equal(result.text, source);
}

describe("formatter: comments", () => {
  it("keeps file-leading, item, statement and trailing-line comments", () => {
    const messy = `// A program.
// three, computed below

/// Adds one.
fn inc(x: i32) -> i32 {
  // the body
  let y = x + 1; // trailing
  y
}

fn main() -> i32 {
  inc(2)
}
// end of file`;
    assertWellFormatted(
      messy,
      `// A program.
// three, computed below

/// Adds one.
fn inc(x: i32) -> i32 {
  // the body
  let y = x + 1; // trailing
  y
}

fn main() -> i32 {
  inc(2)
}
// end of file
`,
    );
  });

  it("keeps the author's empty lines between statements, items and comment groups", () => {
    const src = `fn main() -> i32 {
  let a = 1;

  // second group

  let b = 2;
  a + b
}
`;
    assertWellFormatted(src, src);
  });

  it("keeps comments in struct bodies, including before the closing brace", () => {
    assertWellFormatted(
      `struct   P{ // brace line
  /* horizontal */ x:i32,   // trailing x

  // vertical
  y:i32,
  // done for now
}`,
      `struct P {
  // brace line
  /* horizontal */
  x: i32, // trailing x

  // vertical
  y: i32,
  // done for now
}
`,
    );
  });

  it("keeps comments in enum variants, trait methods and impl methods", () => {
    const src = `enum Shape {
  // a circle
  Circle(i32), // radius
  Square(i32),
}

trait Named {
  // every shape has one
  fn name(self) -> string;
}

impl Named for Shape {
  // by case
  fn name(self) -> string {
    "shape"
  }
}
`;
    assertWellFormatted(src, src);
  });

  it("keeps comments on match arms", () => {
    const src = `fn pick(n: i32) -> i32 {
  match n {
    // the empty case
    0 => 1, // one
    _ => 0,
  }
}
`;
    // `n` is an i32: the checker rejects that, but the formatter only needs a parse.
    assertWellFormatted(src, src);
  });

  it("expands an empty body that only holds a comment", () => {
    assertWellFormatted(
      `struct Empty { /* nothing yet */ }\nfn nothing() { // deliberate\n}\n`,
      `struct Empty {
  /* nothing yet */
}

fn nothing() {
  // deliberate
}
`,
    );
  });

  it("keeps a comment-only file", () => {
    const src = `// nothing to format\n/* block\n   comment */\n`;
    assertWellFormatted(src, src);
  });

  it("does not treat comment-looking text inside literals as comments", () => {
    const src = `fn main() -> i32 {
  let s = "// not a comment";
  let c = '/';
  1
}
`;
    assertWellFormatted(src, src);
  });

  it("leaves the source untouched when a comment sits inside an expression", () => {
    assertLeftUntouched(
      `fn main() -> i32 {
  let x = 1 + /* interior */ 2;
  x
}
`,
    );
  });

  it("leaves the source untouched when a comment sits in a declaration header", () => {
    assertLeftUntouched(
      `fn f(
  // speed
  n: i32,
) -> i32 {
  n
}

fn main() -> i32 {
  f(1)
}
`,
    );
  });

  it("leaves the source untouched when a comment sits between branches", () => {
    assertLeftUntouched(
      `fn main() -> i32 {
  if true {
    1
  } /* between */ else {
    2
  }
}
`,
    );
  });

  it("leaves syntactically invalid source untouched and reports why", () => {
    const broken = `fn main( {\n`;
    const result = formatResult(broken);
    assert.equal(result.text, broken);
    assert.equal(result.changed, false);
    assert.ok(result.diagnostics.length > 0);
    assert.equal(format(broken), broken);
  });

  it("reports changed=false for input that is already formatted", () => {
    const src = `fn main() -> i32 {\n  1 // fine\n}\n`;
    assert.equal(formatResult(src).changed, false);
    assert.equal(formatResult(`fn main()->i32{1}`).changed, true);
  });

  it("keeps comment-free formatting identical to the documented style", () => {
    const messy = `
struct   Point{x:i32,y:i32,}
trait Measurable{fn norm2(self)->i32;}
impl Measurable for Point{fn norm2(self)->i32{self.x*self.x+self.y*self.y}}
impl Point{fn x(self)->i32{self.x}}
fn main()->i32{let p=Point{x:3,y:4};p.norm2()}
`;
    assertWellFormatted(
      messy,
      `struct Point {
  x: i32,
  y: i32,
}

trait Measurable {
  fn norm2(self) -> i32;
}

impl Measurable for Point {
  fn norm2(self) -> i32 {
    self.x * self.x + self.y * self.y
  }
}

impl Point {
  fn x(self) -> i32 {
    self.x
  }
}

fn main() -> i32 {
  let p = Point { x: 3, y: 4 };
  p.norm2()
}
`,
    );
  });

  it("formats for loops into the canonical header form", () => {
    assertWellFormatted(
      `fn main()->i32{let mut s=0;for   i in 0..10{s+=i;}for j in 1..=10{s+=j;}for w in words{break;}for v in make() { continue; } s}`,
      `fn main() -> i32 {
  let mut s = 0;
  for i in 0..10 {
    s += i;
  }
  for j in 1..=10 {
    s += j;
  }
  for w in words {
    break;
  }
  for v in make() {
    continue;
  }
  s
}
`,
    );
  });

  it("keeps comments inside for bodies in place", () => {
    const src = `fn main() -> i32 {
  let mut sum = 0;
  // sum the odds below ten
  for i in 0..10 {
    // skip the evens
    if i % 2 == 0 {
      continue; // even
    }
    sum += i; // add it
    // done with this one
  }
  // the words
  for w in words {
    // nothing yet
  }
  sum
}
`;
    assertWellFormatted(src, src);
  });

  it("leaves the source untouched when a comment sits in a for header", () => {
    assertLeftUntouched(
      `fn main() -> i32 {
  for i in 0..10 /* header */ {
    0;
  }
  0
}
`,
    );
  });

  it("formats a for-loop program that still compiles and runs to the same value", async () => {
    const src = `// nested sums\nfn main() -> i32 {\n  let mut acc = 0;\n  // outer\n  for i in 0..5 {\n    for j in 0..=i {\n      acc += j; // add\n    }\n  }\n  acc\n}\n`;
    const out = format(src);
    assert.equal(formatResult(src).unplacedComments, 0);
    const run = async (text: string) => {
      const compiled = compile(text);
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      const { instance } = await WebAssembly.instantiate(compiled.wasm!.slice(), IMPORTS);
      const main = instance.exports["main"] as () => number;
      const live = instance.exports["__rho_live_objects"] as () => number;
      return { value: main(), live: live() };
    };
    const fromSrc = await run(src);
    const fromOut = await run(out);
    assert.equal(fromOut.value, fromSrc.value);
    assert.equal(fromOut.live, fromSrc.live);
    assert.equal(fromOut.value, 20);
    assert.equal(fromOut.live, 0);
  });

  it("formats a program that still compiles and runs to the same value", async () => {
    const src = `// doubled\nfn twice(n: i32) -> i32 {\n  // times two\n  n * 2 // easy\n}\nfn main() -> i32 {\n  twice(21)\n}\n`;
    const out = format(src);
    const run = async (text: string) => {
      const compiled = compile(text);
      assert.equal(compiled.ok, true);
      const { instance } = await WebAssembly.instantiate(compiled.wasm!.slice(), IMPORTS);
      return instance.exports["main"] as () => number;
    };
    assert.equal((await run(out))(), (await run(src))());
    assert.equal((await run(out))(), 42);
  });
});

describe("formatter: bitwise operators and compound assignments", () => {
  it("normalizes spacing and keeps comments on bitwise expressions", () => {
    assertWellFormatted(
      `fn bits(x:i32)->i32{
  // mask off the low nibble
  let lo=x&0xF;// keep it
  let mut y=lo;
  y<<=2;// shift into place
  y|=1;
  y
}
`,
      `fn bits(x: i32) -> i32 {
  // mask off the low nibble
  let lo = x & 0xF; // keep it
  let mut y = lo;
  y <<= 2; // shift into place
  y |= 1;
  y
}
`,
    );
  });

  it("formats every bitwise operator and compound assignment with single spaces", () => {
    assertWellFormatted(
      `fn main()->i32{
  let mut a=12&10|6^3<<2>>1;
  a+=1;a-=1;a*=2;a/=2;a%=2;a&=3;a|=1;a^=5;a<<=2;a>>=1;
  a
}
`,
      `fn main() -> i32 {
  let mut a = 12 & 10 | 6 ^ 3 << 2 >> 1;
  a += 1;
  a -= 1;
  a *= 2;
  a /= 2;
  a %= 2;
  a &= 3;
  a |= 1;
  a ^= 5;
  a <<= 2;
  a >>= 1;
  a
}
`,
    );
  });

  it("drops redundant parentheses the precedence rules make unnecessary", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let a = 1;
  let b = 2;
  a | b ^ (3 & 4) & (a << 2)
}
`,
      `fn main() -> i32 {
  let a = 1;
  let b = 2;
  a | b ^ 3 & 4 & a << 2
}
`,
    );
  });

  it("keeps parentheses that carry meaning", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let a = 1;
  let b = 2;
  (a | b) ^ 3 & 1
}
`,
      `fn main() -> i32 {
  let a = 1;
  let b = 2;
  (a | b) ^ 3 & 1
}
`,
    );
  });

  it("leaves a comment inside a bitwise expression in place, untouched", () => {
    assertLeftUntouched(
      `fn main() -> i32 {
  let x = 1 & /* mid */ 2;
  x
}
`,
    );
  });

  it("formats a bitwise program that still compiles and runs to the same value", async () => {
    const src = `// bits
fn main() -> i32 {
  // combine
  let x = 12 & 10 | 1; // 9
  x << 1
}
`;
    const out = format(src);
    assert.deepEqual(astShape(out), astShape(src));
    const run = async (text: string) => {
      const compiled = compile(text);
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      const { instance } = await WebAssembly.instantiate(compiled.wasm!.slice(), IMPORTS);
      return instance.exports["main"] as () => number;
    };
    assert.equal((await run(out))(), (await run(src))());
    assert.equal((await run(out))(), 18);
  });
});

describe("formatter: `as` casts", () => {
  it("prints casts canonically with spaces around `as`, keeping nearby comments", () => {
    const messy = `// a program with casts
fn main() -> i32 {
  // width as 64-bit
  let w = 7    as   i64 ;
  let n = (1+2) as byte; // truncated
  let big = 9 as i64  as f64;
  let neg = -w as i64;
  let explicit = (-n) as i64;
  let ch = 'A' as i32;
  ch + n as i32
}`;
    assertWellFormatted(
      messy,
      `// a program with casts
fn main() -> i32 {
  // width as 64-bit
  let w = 7 as i64;
  let n = (1 + 2) as byte; // truncated
  let big = 9 as i64 as f64;
  let neg = -w as i64;
  let explicit = (-n) as i64;
  let ch = 'A' as i32;
  ch + n as i32
}
`,
    );
  });

  it("formats a cast program that still compiles and runs to the same value", async () => {
    const src = `fn main() -> i32 {
  // masks to the low 8 bits
  let masked = 300 as byte; // 44
  masked as i32
}
`;
    const out = format(src);
    const run = async (text: string) => {
      const compiled = compile(text);
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      const { instance } = await WebAssembly.instantiate(compiled.wasm!.slice(), IMPORTS);
      return instance.exports["main"] as () => number;
    };
    assert.equal((await run(out))(), (await run(src))());
    assert.equal((await run(out))(), 44);
  });
});

describe("formatter: closures and function types", () => {
  it("formats a closure literal like a fn body", () => {
    const messy = `fn main() -> i32 {
let f=fn( x : i32 )->i32{return x*2;};
f(1)
}
`;
    const expected = `fn main() -> i32 {
  let f = fn(x: i32) -> i32 {
    return x * 2;
  };
  f(1)
}
`;
    assertWellFormatted(messy, expected);
  });

  it("formats multi-param function types with ', ' and ' -> '", () => {
    const source = `fn apply(f: (i32, string) -> bool, v: i32, s: string) -> bool {
  f(v, s)
}
`;
    assertWellFormatted(source, source);
  });

  it("formats zero-parameter function types as () -> R", () => {
    const source = `fn make() -> () -> i32 {
  fn() -> i32 { return 1; }
}
fn main() -> i32 {
  make()()
}
`;
    const result = formatResult(source);
    assert.equal(result.unplacedComments, 0);
    assert.equal(format(result.text), result.text, "formatting must be idempotent");
    assert.deepEqual(astShape(result.text), astShape(source), "formatting must not change the AST");
  });

  it("keeps comments inside closure bodies", () => {
    const source = `fn main() -> i32 {
  let f = fn(x: i32) -> i32 {
    // double it
    return x * 2; // times two
  };
  f(1)
}
`;
    assertWellFormatted(source, source);
  });

  it("leaves the source untouched when a comment cannot stay in place", () => {
    assertLeftUntouched(`fn main() -> i32 {
  let f = fn(x: i32) -> i32 { return // header
    x; };
  f(1)
}
`);
  });
});

describe("formatter: CRLF input", () => {
  it("rewrites CRLF to LF, keeps every comment, and a second pass is idempotent", () => {
    // `rho fmt --check` treats any CRLF file as unformatted, so the formatter
    // must convert the line endings in one pass without losing a comment.
    const crlf =
      "// top of file\r\nfn main() -> i32 {\r\n  // leading comment\r\n  let x = 1;\r\n  return x; // trailing\r\n}\r\n";
    const result = formatResult(crlf);
    assert.equal(result.changed, true, "CRLF input must count as unformatted");
    assert.equal(result.unplacedComments, 0, "every comment should be placeable");
    assert.ok(result.text.includes("// top of file"), "file comment kept");
    assert.ok(result.text.includes("// leading comment"), "body comment kept");
    assert.ok(result.text.includes("// trailing"), "trailing comment kept");
    assert.equal(result.text.includes("\r"), false, "output must use LF only");
    assert.deepEqual(result.diagnostics, [], "the converted source must parse cleanly");

    const second = formatResult(result.text);
    assert.equal(second.changed, false, "the converted source is already formatted");
    assert.equal(second.text, result.text);
  });

  it("sorts a CRLF import run to LF, and an unattributable comment leaves the CRLF file alone", () => {
    // The canonical import block sorts like any other; the line endings go
    // to LF in the same pass. A comment the reordering cannot attribute is
    // one the printer cannot place, so the file comes back exactly as
    // written, CRLF included.
    const sorted = formatResult('import "b";\r\nimport "a";\r\n\r\nfn main() -> i32 {\r\n  0\r\n}\r\n');
    assert.deepEqual(sorted.diagnostics, []);
    assert.equal(sorted.unplacedComments, 0);
    assert.equal(
      sorted.text,
      'import "a";\nimport "b";\n\nfn main() -> i32 {\n  0\n}\n',
    );
    const untouchedSrc = 'import "b";\r\n// floats below\r\n\r\nimport "a";\r\nfn main() -> i32 {\r\n  0\r\n}\r\n';
    const untouched = formatResult(untouchedSrc);
    assert.deepEqual(untouched.diagnostics, []);
    assert.ok(untouched.unplacedComments > 0);
    assert.equal(untouched.changed, false);
    assert.equal(untouched.text, untouchedSrc, "the file comes back exactly as written");
  });
});

describe("formatter: a UTF-8 BOM", () => {
  it("formats a BOM'd CRLF file to BOM-less LF and stays idempotent", () => {
    // The lexer strips a leading BOM as an encoding mark, so a BOM'd file
    // parses and formats; the BOM does not survive into the output, exactly
    // like the CR of CRLF.
    const source = "﻿fn main() -> i32 {\r\n  print( 1 );\r\n  return 0;\r\n}\r\n";
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
    assert.equal(result.changed, true, "a BOM'd file is not in formatted form");
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text.charCodeAt(0), 0x66, "the output starts with 'f', not the BOM");
    assert.equal(result.text.includes("\r"), false, "output must use LF only");
    assert.deepEqual(parse(result.text).diagnostics, []);

    const second = formatResult(result.text);
    assert.equal(second.changed, false, "the output is already formatted");
    assert.equal(second.text, result.text);
  });

  it("a BOM only at the start is skipped; one mid-file is an error", () => {
    // Only a leading BOM is an encoding mark.
    const clean = formatResult("fn main() -> i32 {\n  return 0;\n}\n");
    assert.equal(clean.changed, false);
    const midFile = "fn main() -> i32 {\n  return 0;\n}\n ﻿";
    const result = formatResult(midFile);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("unexpected character '\\u{feff}'")),
      JSON.stringify(result.diagnostics),
    );
  });
});

describe("formatter: adversarial comment positions", () => {
  /** Sources where a comment sits where the printer cannot keep it: the whole
   *  file must come back untouched with the count reported. */
  const unplaceable: [string, string][] = [
    [
      "between a match arm's => and its expression",
      "fn f(x: i32) -> i32 {\n  match x {\n    1 => /* mid */ 1,\n    _ => 2,\n  }\n}\nfn main() -> i32 { 0 }",
    ],
    [
      "on the line a fat arrow ends, before the arm body",
      "fn f(x: i32) -> i32 {\n  match x {\n    1 => // why\n      1,\n    _ => 2,\n  }\n}\nfn main() -> i32 { 0 }",
    ],
    [
      "trailing on nested block closers",
      "fn main() -> i32 {\n  if true {\n    if true {\n      1\n    } // inner\n  } // outer\n  else { 2 }\n}",
    ],
    [
      "after a struct pattern's `..` rest",
      "struct P { x: i32, y: i32 }\nfn f(p: P) -> i32 {\n  match p {\n    P { x, .. } /* after */ => x,\n  }\n}\nfn main() -> i32 { 0 }",
    ],
    [
      "between an if condition and its opening brace",
      "fn main() -> i32 {\n  if true /* c */ {\n    1\n  } else {\n    2\n  }\n}",
    ],
    [
      "inside a for header",
      "fn main() -> i32 {\n  for x in 0../* c */3 {\n    ignore(x);\n  }\n  return 0;\n}\nfn ignore(x: i32) -> i32 { 0 }",
    ],
    [
      "inside a type annotation",
      "fn f(x: Map/* c */[i32, i32]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
    ],
    [
      "inside closure parameter list",
      "fn main() -> i32 {\n  let f = fn(/* c */ x: i32) -> i32 { x };\n  f(1)\n}",
    ],
    [
      "before a call's closing paren",
      "fn main() -> i32 {\n  f(1 /* c */)\n}\nfn f(x: i32) -> i32 { x }",
    ],
  ];
  for (const [name, source] of unplaceable) {
    it(`leaves the source untouched: comment ${name}`, () => {
      assertLeftUntouched(source);
    });
  }

  // The big three "own comment lines inside a wrapped list" classes — an
  // array literal's element list, a struct literal's field list and a fn
  // declaration's parameter list — have no printer slots, so the whole file
  // comes back untouched with the count reported (the same escape hatch the
  // token-adjacent cases above take). Pinned as the current law: a file with
  // such comments is left alone entirely, never formatted with them lost.
  it("leaves the source untouched: comment lines inside an array literal's element list", () => {
    assertLeftUntouched(
      "fn main() -> i32 {\n  let a: Array[i32] = [\n    // lead\n    1,\n    // mid\n    2,\n  ];\n  return a.len() as i32 - 2;\n}\n",
    );
  });

  it("leaves the source untouched: comment lines between a struct literal's fields", () => {
    assertLeftUntouched(
      "struct P { x: i32, y: i32 }\nfn main() -> i32 {\n  let p = P {\n    // the x\n    x: 1,\n    // the y\n    y: 2,\n  };\n  return p.x;\n}\n",
    );
  });

  it("leaves the source untouched: comment lines inside a fn declaration's parameter list", () => {
    assertLeftUntouched(
      "fn f(\n  // the x\n  x: i32,\n  // the y\n  y: i32,\n) -> i32 {\n  x + y\n}\nfn main() -> i32 { f(1, 2) }\n",
    );
  });

  // The placeable EOF classes: a final comment without a trailing newline
  // gains the newline (and stays there on the next pass); a comment after
  // the last closing brace keeps its trailing-line placement and gains the
  // newline; a comment line before a block's tail expression stays put
  // unchanged.
  it("gives an EOF comment its newline, idempotently", () => {
    const source = "fn main() -> i32 {\n  return 0;\n}\n// trailing at eof";
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.changed, true);
    assert.equal(result.text, "fn main() -> i32 {\n  return 0;\n}\n// trailing at eof\n");
    assert.equal(format(result.text), result.text, "the second pass is a no-op");
  });

  it("keeps a comment trailing the last closing brace and adds the final newline", () => {
    const source = "fn main() -> i32 {\n  0\n} // after everything";
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, "fn main() -> i32 {\n  0\n} // after everything\n");
    assert.equal(format(result.text), result.text, "the second pass is a no-op");
  });

  it("keeps a comment line before a block's tail expression, unchanged", () => {
    const source = "fn main() -> i32 {\n  let x = 1;\n  // before the tail\n  x\n}\n";
    const result = formatResult(source);
    assert.equal(result.changed, false);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, source);
  });

  it("a comment splits the `..=` token, so a range pattern reports a real parse error", () => {
    // `0../* c */=5` lexes as `0`, `..`, `=`, `5` — comments are token
    // separators — so the formatter reports the parse error and leaves the
    // file alone. The same source without the comment formats fine.
    const broken = "fn f(x: i32) -> i32 {\n  match x {\n    0../* c */=5 => 1,\n    _ => 2,\n  }\n}\nfn main() -> i32 { 0 }";
    const result = formatResult(broken);
    assert.equal(result.changed, false);
    assert.equal(result.text, broken);
    assert.ok(
      result.diagnostics.some((d) => d.message.includes("range pattern")),
      JSON.stringify(result.diagnostics),
    );
  });

  it("keeps a comment inside an interpolation body, reflowing the rest", () => {
    const source = 'fn main() -> i32 {\n  let s = "v=${ /* c */ 1 }";\n  return 0;\n}';
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0, "the interpolation body keeps its comment");
    assert.ok(result.text.includes("/* c */"), "the comment must survive verbatim");
    assert.equal(format(result.text), result.text, "formatting must be idempotent");
  });

  it("formats an already-formatted file to itself, comments included", () => {
    const source = "// lead\nfn main() -> i32 {\n  // alone\n  let x = 1; // trailing\n  return x;\n}\n";
    const result = formatResult(source);
    assert.equal(result.changed, false);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, source);
  });
});

describe("formatter: import runs", () => {
  /**
   * The AST shape with each maximal run of import items folded to its
   * sorted-by-path form: the canonical import layout is an item-order
   * change, so the comparison normalizes every run before comparing.
   */
  function astShapeSortedRuns(source: string): unknown {
    const mod = astShape(source) as { items: Array<Record<string, unknown>> };
    const items: Array<Record<string, unknown>> = [];
    let run: string[] = [];
    const flush = () => {
      if (run.length > 0) {
        items.push({ kind: "ImportDecl", paths: run.sort() });
        run = [];
      }
    };
    for (const item of mod.items) {
      // An aliased import shapes as `path as alias`, so the comparison holds
      // the alias to the same no-loss law as the path.
      const path = item.kind === "ImportDecl" ? (item.path as string) : undefined;
      if (path !== undefined) {
        const alias = item.alias as string | undefined;
        run.push(alias !== undefined ? `${path} as ${alias}` : path);
      } else {
        flush();
        items.push(item);
      }
    }
    flush();
    return { ...mod, items };
  }

  /** The import-run contract: comments kept as a multiset (the run may
   * permute them), AST equal up to the canonical run order, idempotent. */
  function assertRunFormatted(source: string, expected: string): void {
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0, "every comment should be placeable");
    assert.equal(result.text, expected);
    assert.deepEqual(
      commentsOf(result.text).sort(),
      commentsOf(source).sort(),
      "comments must be kept, in whatever order the canonical run places them",
    );
    assert.deepEqual(
      astShapeSortedRuns(result.text),
      astShapeSortedRuns(source),
      "formatting must not change the AST beyond the canonical import order",
    );
    assert.equal(format(result.text), result.text, "formatting must be idempotent");
  }

  /** A comment the reordering cannot attribute is a comment the printer
   * cannot place: the untouched-source law answers for the whole file. */
  function assertRunUntouched(source: string): void {
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.unplacedComments > 0, "the unattributable comment should be reported");
    assert.equal(result.changed, false);
    assert.equal(result.text, source, "an unattributable comment keeps the file as written");
    assert.equal(format(source), source, "formatting must be idempotent");
  }

  it("sorts a run by path and drops the empty lines between its imports", () => {
    assertRunFormatted(
      'import "audio/wav";\n\nimport "audio/dsp";\n\nimport "std/math";\n\nfn main() -> i32 {\n  0\n}\n',
      'import "audio/dsp";\nimport "audio/wav";\nimport "std/math";\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("sorts a mixed std and relative run by the path as written", () => {
    assertRunFormatted(
      'import "std/fmt";\n\nimport "geom";\n\nimport "format";\n',
      'import "format";\nimport "geom";\nimport "std/fmt";\n',
    );
  });

  it("leaves an already canonical run and a single import untouched", () => {
    assertRunFormatted(
      'import "a";\nimport "b";\n\nfn main() -> i32 {\n  0\n}\n',
      'import "a";\nimport "b";\n\nfn main() -> i32 {\n  0\n}\n',
    );
    assertRunFormatted(
      'import "a";\n\nfn main() -> i32 {\n  0\n}\n',
      'import "a";\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("keeps equal paths in their written order", () => {
    assertRunFormatted(
      'import "a";\nimport "a";\nfn main() -> i32 {\n  0\n}\n',
      'import "a";\nimport "a";\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("prints an alias back unchanged and sorts an aliased run by path", () => {
    assertRunFormatted(
      'import "b/util" as ub;\n\nimport "a/util" as ua;\nfn main() -> i32 {\n  0\n}\n',
      'import "a/util" as ua;\nimport "b/util" as ub;\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("keeps equal paths with different aliases in their written order", () => {
    assertRunFormatted(
      'import "a/util" as second;\nimport "a/util" as first;\nfn main() -> i32 {\n  0\n}\n',
      'import "a/util" as second;\nimport "a/util" as first;\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("moves a comment attached to an aliased import with it", () => {
    assertRunFormatted(
      'import "audio/wav";\n// the aliased unit owns this note\nimport "audio/dsp" as dsp;\nimport "std/math";\n',
      '// the aliased unit owns this note\nimport "audio/dsp" as dsp;\nimport "audio/wav";\nimport "std/math";\n',
    );
  });

  it("moves a comment block attached to an import with it", () => {
    assertRunFormatted(
      'import "audio/wav";\n// dsp owns the window math\nimport "audio/dsp";\nimport "std/math";\n',
      '// dsp owns the window math\nimport "audio/dsp";\nimport "audio/wav";\nimport "std/math";\n',
    );
  });

  it("keeps a same-line comment on its import's line", () => {
    assertRunFormatted(
      'import "audio/wav"; // heavy codec\nimport "audio/dsp";\n',
      'import "audio/dsp";\nimport "audio/wav"; // heavy codec\n',
    );
  });

  it("permutes same-line comments with their imports, losing none", () => {
    assertRunFormatted(
      'import "audio/wav"; // wav line\nimport "audio/dsp"; // dsp line\n',
      'import "audio/dsp"; // dsp line\nimport "audio/wav"; // wav line\n',
    );
  });

  it("keeps the comments above the run above it", () => {
    assertRunFormatted(
      '// title: demo\n// the shown program\n\nimport "audio/wav";\nimport "audio/dsp";\n',
      '// title: demo\n// the shown program\n\nimport "audio/dsp";\nimport "audio/wav";\n',
    );
  });

  it("keeps a comment after the run with the item that follows it", () => {
    assertRunFormatted(
      'import "std/b";\nimport "std/a";\n\n// section\nfn main() -> i32 {\n  0\n}\n',
      'import "std/a";\nimport "std/b";\n\n// section\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("leaves the file untouched when a comment floats between the imports", () => {
    assertRunUntouched('import "audio/wav";\n\n// floating between both\n\nimport "audio/dsp";\n');
  });

  it("leaves the file untouched when a comment block floats below its import", () => {
    assertRunUntouched('import "audio/wav";\n// wav footnote\n\nimport "audio/dsp";\n');
  });

  it("leaves the file untouched when a comment sits inside an import statement", () => {
    assertLeftUntouched('import /* x */ "a.rho";\nimport "b";\n');
  });

  it("sorts two runs independently and keeps each where it stands", () => {
    assertRunFormatted(
      'import "std/b";\nimport "std/a";\n\nfn mid() -> i32 {\n  1\n}\n\nimport "std/d";\nimport "std/c";\n',
      'import "std/a";\nimport "std/b";\n\nfn mid() -> i32 {\n  1\n}\n\nimport "std/c";\nimport "std/d";\n',
    );
  });

  it("keeps a run below an item in place, header comments above it", () => {
    assertRunFormatted(
      'fn helper() -> i32 {\n  1\n}\n\n// the run below\nimport "std/b";\n\nimport "std/a";\n',
      'fn helper() -> i32 {\n  1\n}\n\n// the run below\nimport "std/a";\nimport "std/b";\n',
    );
  });

  it("keeps an example's metadata and module paragraph above the sorted run", () => {
    assertRunFormatted(
      '// title: t\n\n// paragraph about the module\n// more paragraph\nimport "audio/wav";\n\nimport "audio/dsp";\n\nimport "std/math";\n\nfn main() -> i32 {\n  0\n}\n',
      '// title: t\n\n// paragraph about the module\n// more paragraph\nimport "audio/dsp";\nimport "audio/wav";\nimport "std/math";\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("keeps a long import line it cannot break while sorting the rest", () => {
    const long = 'import "a/very/long/path/to/some/module_________________________________________________________________________________________";';
    assertRunFormatted(
      `${long}\nimport "a";\n\nfn main() -> i32 {\n  0\n}\n`,
      `import "a";\n${long}\n\nfn main() -> i32 {\n  0\n}\n`,
    );
  });
});

describe("format: declarations and expression shapes not exercised elsewhere", () => {
  it("formats an import declaration as its own item", () => {
    assertWellFormatted(
      'import "a";\nfn main() -> i32 {\n  0\n}\n',
      'import "a";\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("keeps else-if chains, field accesses, casts and the try operator one-line where due", () => {
    // The if chain was written on one line and fits, so the single-line
    // preservation law keeps it on one line (the fn body block keeps its
    // own multi-line law).
    assertWellFormatted(
      "fn main() -> i32 { if true { 1 } else if false { 2 } else { 3 } }\n",
      "fn main() -> i32 {\n  if true { 1 } else if false { 2 } else { 3 }\n}\n",
    );
    assertWellFormatted(
      "struct S { x: i32 }\nfn main() -> i64 { let s = S { x: 1 }; return s.x as i64; }\n",
      "struct S {\n  x: i32,\n}\n\nfn main() -> i64 {\n  let s = S { x: 1 };\n  return s.x as i64;\n}\n",
    );
    const trySrc = "fn f(r: Result[i32, string]) -> i32 { return r?; }\n";
    assertWellFormatted(trySrc, "fn f(r: Result[i32, string]) -> i32 {\n  return r?;\n}\n");
  });
});

describe("formatter: a numeral field access keeps its two tokens distinct", () => {
  // `1 . 0` (IntLit, Dot, IntLit — tuple-element access on the literal) must
  // not print joined: `1.0` re-lexes as one float token and re-parses as a
  // different program, so parse(format(src)) != parse(src) — the exact law
  // violation the fuzz campaign flagged. The printer answers with the one
  // spelling that keeps IntLit, Dot, IntLit on re-lex: `1. 0`, the same
  // canonical form no matter which side of the dot the source spaced.
  it("prints `1 . 0` as `1. 0` in the fuzz seeds, in every container", () => {
    assertWellFormatted(
      "const a: Array[f64] = [1. 0];\n",
      "const a: Array[f64] = [1. 0];\n",
    );
    assertWellFormatted(
      "const a: Array[Array[f64]] = [[1. 0]];\n",
      "const a: Array[Array[f64]] = [[1. 0]];\n",
    );
    assertWellFormatted(
      "const a: Map[i32, i32] = {1. 0: 5};\n",
      "const a: Map[i32, i32] = { 1. 0: 5 };\n",
    );
    assertWellFormatted(
      "const a: Array[f64] = [1 . 0];\n",
      "const a: Array[f64] = [1. 0];\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = 1. 0. 5;\n  0\n}\n",
      // The inner access carries the space; the chain re-lexes as Dot +
      // FloatLit("0.5"), which the parser's dotted-field splitter turns back
      // into the same two-step chain.
      "fn main() -> i32 {\n  let a = 1. 0.5;\n  0\n}\n",
    );
  });

  it("separates every bare decimal numeral object, and only those", () => {
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = 1_000 . 0;\n  0\n}\n",
      "fn main() -> i32 {\n  let a = 1_000. 0;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = (1) . 0;\n  0\n}\n",
      // The printer drops the redundant parens; the object stays the numeral.
      "fn main() -> i32 {\n  let a = 1. 0;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = -1 . 0;\n  0\n}\n",
      // Postfix binds tighter than unary minus: this is -(1.0-access), so the
      // separator sits inside the operand, not next to the minus.
      "fn main() -> i32 {\n  let a = -1. 0;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  1 . 0 = 5;\n  0\n}\n",
      // The target spelling fuses just the same; before the fix the mangled
      // output failed to re-parse and the whole file came back untouched.
      "fn main() -> i32 {\n  1. 0 = 5;\n  0\n}\n",
    );
  });

  it("leaves the endings that stop their scan at the dot joined", () => {
    // Hex, binary, suffixed and float literals end their digit run before a
    // trailing dot, a named field can never fuse (`1.x` keeps IntLit, Dot,
    // Ident), and a chain after an identifier re-lexes as Dot + FloatLit,
    // which the parser's field splitter restores. None of them need — or
    // get — the separator; their canonical spellings stay as pinned.
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = t.0.1;\n  0\n}\n",
      "fn main() -> i32 {\n  let a = t.0.1;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = 1.5.0;\n  0\n}\n",
      "fn main() -> i32 {\n  let a = 1.5.0;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = 0x1f.0;\n  0\n}\n",
      "fn main() -> i32 {\n  let a = 0x1f.0;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = 1i64.0;\n  0\n}\n",
      "fn main() -> i32 {\n  let a = 1i64.0;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = 1.x;\n  0\n}\n",
      "fn main() -> i32 {\n  let a = 1.x;\n  0\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = --1;\n  let b = !!x;\n  let s = xs[1..5];\n  for i in 2..6 {\n    let q = s;\n  }\n  0\n}\n",
      // No `--`, `!!` or digit-swallowing `..` token exists, so nested unary
      // chains, slices and for-header ranges print joined and re-parse
      // identically (`1..5` lexes IntLit, DotDot, IntLit — never a float).
      "fn main() -> i32 {\n  let a = --1;\n  let b = !!x;\n  let s = xs[1..5];\n  for i in 2..6 {\n    let q = s;\n  }\n  0\n}\n",
    );
  });
});

describe("formatter: print width", () => {
  it("breaks a call's argument list when the line runs past 100 columns", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let total = computeGrandTotal_____________(firstOperandValue_____________, secondOperandValue____________, 7);
  total
}
`,
      `fn main() -> i32 {
  let total = computeGrandTotal_____________(
    firstOperandValue_____________,
    secondOperandValue____________,
    7,
  );
  total
}
`,
    );
  });

  it("breaks nested argument lists one indent level deeper", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let q = outerWrapper____________(middleWrapper___________(innerCall_______________(valueOne________________, valueTwo________________), anotherArg_____), 3);
  q
}
`,
      `fn main() -> i32 {
  let q = outerWrapper____________(
    middleWrapper___________(
      innerCall_______________(valueOne________________, valueTwo________________),
      anotherArg_____,
    ),
    3,
  );
  q
}
`,
    );
  });

  it("breaks collection literals one element per line, trailing commas included", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let a = [firstElementHere______________, secondElementHere_____________, thirdElementHere_________, 4];
  let m = { alphaKeyName__________________: someValueHere____________, betaKeyName______________: 2 };
  let t = (firstTupleElementHere________________________, secondTupleElementHere_______________________, 3);
  a
}
`,
      `fn main() -> i32 {
  let a = [
    firstElementHere______________,
    secondElementHere_____________,
    thirdElementHere_________,
    4,
  ];
  let m = {
    alphaKeyName__________________: someValueHere____________,
    betaKeyName______________: 2,
  };
  let t = (
    firstTupleElementHere________________________,
    secondTupleElementHere_______________________,
    3,
  );
  a
}
`,
    );
  });

  it("keeps a wrapped set a set: one element per line, trailing comma kept", () => {
    // The trailing comma is what keeps the braces re-parsing as a set
    // literal rather than a block with a tail, including the one-element
    // form the flat printer spells `{ x, }`.
    assertWellFormatted(
      `fn main() -> i32 {
  let s = { oneElementWithARatherLongNameHere______________________, secondElementX_________________ };
  s
}
`,
      `fn main() -> i32 {
  let s = {
    oneElementWithARatherLongNameHere______________________,
    secondElementX_________________,
  };
  s
}
`,
    );
    assertWellFormatted(
      `fn main() -> i32 {
  let s = { oneElementWithARatherLongNameThatPushesTheLinePastTheWidth___________________________, };
  s
}
`,
      `fn main() -> i32 {
  let s = {
    oneElementWithARatherLongNameThatPushesTheLinePastTheWidth___________________________,
  };
  s
}
`,
    );
  });

  it("breaks a struct literal's fields like a struct declaration's", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let p = PointX______________ { xCoordinateValue_________: oneValueHere_____________, yCoordinateValue_________: 2 };
  p
}
`,
      `fn main() -> i32 {
  let p = PointX______________ {
    xCoordinateValue_________: oneValueHere_____________,
    yCoordinateValue_________: 2,
  };
  p
}
`,
    );
  });

  it("breaks a binary chain at its top-level operators, operators at line end", () => {
    // The left spine stays on the first line while it fits; every break
    // happens at the chain's own precedence, operator at line end.
    assertWellFormatted(
      `fn main() -> i32 {
  let ok = theFirstConditionHere_________ && theSecondConditionHere________ && theThirdCondition________ && 1 == 1;
  ok
}
`,
      `fn main() -> i32 {
  let ok = theFirstConditionHere_________ && theSecondConditionHere________ &&
    theThirdCondition________ &&
    1 == 1;
  ok
}
`,
    );
    // Mixed precedences break only at the root: the tighter `*` chain stays
    // on the line it started.
    assertWellFormatted(
      `fn main() -> i32 {
  let v = someValueA_____ * someValueB_____ + someLongValueC___________ + anotherLongValueD________ + lastValueE_____;
  v
}
`,
      `fn main() -> i32 {
  let v = someValueA_____ * someValueB_____ + someLongValueC___________ +
    anotherLongValueD________ +
    lastValueE_____;
  v
}
`,
    );
    // An operand that needs its parens keeps them across the break.
    assertWellFormatted(
      `fn main() -> i32 {
  let ok = aLongConditionX__________ && (anotherLongConditionY_________ && yetAnotherLongCondZ___________);
  ok
}
`,
      `fn main() -> i32 {
  let ok = aLongConditionX__________ &&
    (anotherLongConditionY_________ && yetAnotherLongCondZ___________);
  ok
}
`,
    );
  });

  it("keeps a line whose overflow is only a huge string literal", () => {
    // No break point shortens a giant encoded payload, so the line keeps
    // the author's one-line form instead of re-staircasing around it.
    const src = `fn main() -> i32 {
  let p = show(dec64("eAEBIE7fsQ3D6DLhqlO98c____________________________________________________________________________________________________________"));
  p
}
`;
    const result = formatResult(src);
    assert.equal(result.changed, false, "the huge-literal line stays as it is");
    assert.equal(result.unplacedComments, 0);
    assert.equal(format(result.text), result.text, "formatting must be idempotent");
    assert.deepEqual(astShape(result.text), astShape(src), "formatting must not change the AST");
  });

  it("keeps a long import line it cannot break", () => {
    assertWellFormatted(
      `import "a/very/long/path/to/some/module_________________________________________________________________________________________";

fn main() -> i32 {
  0
}
`,
      `import "a/very/long/path/to/some/module_________________________________________________________________________________________";

fn main() -> i32 {
  0
}
`,
    );
  });

  it("wraps a fn declaration's parameter list with the closer back at the header", () => {
    assertWellFormatted(
      `pub fn genPair_____[A, B](drawA_______: (random.Xo, i32) -> (random.Xo, A), shrinkA_____: (A) -> Array[A]) -> (random.Xo, (A, B)) {
  0
}
`,
      `pub fn genPair_____[A, B](
  drawA_______: (random.Xo, i32) -> (random.Xo, A),
  shrinkA_____: (A) -> Array[A],
) -> (random.Xo, (A, B)) {
  0
}
`,
    );
  });

  it("wraps an impl method's parameter list at its own indentation", () => {
    assertWellFormatted(
      `struct Large {
  a: i32,
}

impl Large {
  fn combine(self, one_argument_with_a_long_name_x: Large, two_argument_long_y: Large, three: Large) -> Large {
    one
  }
}
`,
      `struct Large {
  a: i32,
}

impl Large {
  fn combine(
    self,
    one_argument_with_a_long_name_x: Large,
    two_argument_long_y: Large,
    three: Large,
  ) -> Large {
    one
  }
}
`,
    );
  });

  it("wraps while and else-if conditions, operators at line end", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  while someLongConditionExpressionX____________ && anotherLongConditionY___________________ && 1 == 1 {
    break;
  }
  0
}
`,
      `fn main() -> i32 {
  while someLongConditionExpressionX____________ && anotherLongConditionY___________________ &&
    1 == 1 {
    break;
  }
  0
}
`,
    );
    // The `} else if ` line's overflow is measured on its own, wherever the
    // first condition sat.
    assertWellFormatted(
      `fn main() -> i32 {
  if a {
    1
  } else if someLongConditionExpressionX_________________ && anotherLongCondY________________________ {
    2
  }
  0
}
`,
      `fn main() -> i32 {
  if a {
    1
  } else if someLongConditionExpressionX_________________ &&
    anotherLongCondY________________________ {
    2
  }
  0
}
`,
    );
  });

  it("wraps a try operator's call and keeps the ? on the closer", () => {
    assertWellFormatted(
      `fn f(r: Result[i32, string]) -> i32 {
  let v = unwrapOrComplainLoudly________(withArgumentsHere_____________, andMoreArguments_________)?;
  v
}
`,
      `fn f(r: Result[i32, string]) -> i32 {
  let v = unwrapOrComplainLoudly________(
    withArgumentsHere_____________,
    andMoreArguments_________,
  )?;
  v
}
`,
    );
  });

  it("wraps a match scrutinee", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  match someLongScrutineeExpressionX______________________(argumentHereX___________________________) {
    0 => 1,
    _ => 0,
  }
}
`,
      `fn main() -> i32 {
  match someLongScrutineeExpressionX______________________(
    argumentHereX___________________________,
  ) {
    0 => 1,
    _ => 0,
  }
}
`,
    );
  });

  it("wraps inside a closure-literal argument before breaking the call's argument list", () => {
    // The printer's preference order on an overlong call holding a closure:
    // the closure's own body breaks first (the head line stays at 96
    // columns), and the argument list itself stays on the head line.
    assertWellFormatted(
      `fn main() -> i32 {
  let r = someOuterCall______________________(firstArg_____________________, fn(x: i32) -> i32 { return x * someMultiplierValue______________________ + someOffsetValue______________________; }, 3);
  r
}
`,
      `fn main() -> i32 {
  let r = someOuterCall______________________(firstArg_____________________, fn(x: i32) -> i32 {
    return x * someMultiplierValue______________________ + someOffsetValue______________________;
  }, 3);
  r
}
`,
    );
  });

  it("wraps a struct-literal argument inside an already-broken call", () => {
    // Wrap inside wrap: the outer argument list breaks one level, and the
    // struct literal breaks its fields one level deeper.
    assertWellFormatted(
      `fn main() -> i32 {
  let p = registerPoint______________________(someTag_______________________, PointX____________ { xCoordinateValue____________: oneValue_________________, yCoordinateValue_________: 2 }, 9);
  p
}
`,
      `fn main() -> i32 {
  let p = registerPoint______________________(
    someTag_______________________,
    PointX____________ {
      xCoordinateValue____________: oneValue_________________,
      yCoordinateValue_________: 2,
    },
    9,
  );
  p
}
`,
    );
  });

  it("keeps an overlong match arm body on one line (no break point in an arm)", () => {
    // A match arm body is an expression with no comma/operator break the
    // printer may take, so a 132-column arm stays exactly as written and IS
    // the formatted form — the same law as the huge-string-literal fallback.
    const src = `fn main() -> i32 {
  match value {
    0 => someLongArmBodyExpression______________________________(argumentOne_____________________, argumentTwo____________________),
    _ => 0,
  }
}
`;
    const result = formatResult(src);
    assert.equal(result.changed, false, "the overlong arm is in formatted form");
    assertWellFormatted(src, src);
  });

  it("keeps an unbreakable field-access chain exactly as written", () => {
    // A `.field.field.field` chain offers no group to break: a 190-column
    // line formats unchanged and idempotently, losing nothing.
    const src = `fn main() -> i32 {
  let w = alphaService______________________.betaField_________________________.gammaField_________________________.deltaField_________________________.epsilonField_________________________;
  w
}
`;
    const result = formatResult(src);
    assert.equal(result.changed, false, "the unbreakable chain is in formatted form");
    assertWellFormatted(src, src);
  });

  it("an overlong call chain's only group is its final call's argument list", () => {
    // PINNED WART, not a law: a `.m().m().m()` chain has no chain break, so
    // the printer's only group left to split is the final call's — here an
    // EMPTY argument list. The split gains nothing (the first line stays at
    // 184 columns) but the output is stable and idempotent. A printer fix
    // that leaves an empty call's parens intact must update this pin.
    assertWellFormatted(
      `fn main() -> i32 {
  let w = alphaService______________________.betaStep________________________().gammaStep________________________().deltaStep________________________().epsilon________________________();
  w
}
`,
      `fn main() -> i32 {
  let w = alphaService______________________.betaStep________________________().gammaStep________________________().deltaStep________________________().epsilon________________________(
  );
  w
}
`,
    );
  });

  it("keeps a line of exactly 100 columns and breaks one of 101", () => {
    const atWidth = `fn main() -> i32 {
  let ok = a____________________________________ && b____________________________________ && c_____;
  ok
}
`;
    const result = formatResult(atWidth);
    assert.equal(result.changed, false, "a line of exactly 100 columns is in formatted form");
    const pastWidth = `fn main() -> i32 {
  let ok = a____________________________________ && b____________________________________ && c______;
  ok
}
`;
    assertWellFormatted(
      pastWidth,
      `fn main() -> i32 {
  let ok = a____________________________________ && b____________________________________ &&
    c______;
  ok
}
`,
    );
  });

  it("keeps comments around a wrapped statement", () => {
    // A comment above the statement stays above it; a trailing comment
    // rides the wrapped form's last line.
    assertWellFormatted(
      `fn main() -> i32 {
  // the sum of the parts, computed with care
  let total = firstPartOfTheSumX____________ + secondPartOfTheSum____________ + thirdPartX____________________ + 1;
  total
}
`,
      `fn main() -> i32 {
  // the sum of the parts, computed with care
  let total = firstPartOfTheSumX____________ + secondPartOfTheSum____________ +
    thirdPartX____________________ +
    1;
  total
}
`,
    );
    assertWellFormatted(
      `fn main() -> i32 {
  let total = firstPartOfTheSumX____________ + secondPartOfTheSum____________ + thirdPartX____________________ + 1; // the sum
  total
}
`,
      `fn main() -> i32 {
  let total = firstPartOfTheSumX____________ + secondPartOfTheSum____________ +
    thirdPartX____________________ +
    1; // the sum
  total
}
`,
    );
  });

  it("leaves the source untouched when a comment sits inside a wrapped argument list", () => {
    assertLeftUntouched(
      `fn main() -> i32 {
  let total = computeGrandTotal_____________(firstArgumentX________________ /* mid */, secondArgumentX_______________, 3);
  total
}
`,
    );
  });

  it("wraps one statement without touching its neighbours", () => {
    assertWellFormatted(
      `fn main() -> i32 {
  let small = 1 + 2;
  let total = computeGrandTotal_____________(firstOperandValue_____________, secondOperandValue____________, 7);
  let also = 3 + 4;
  total
}
`,
      `fn main() -> i32 {
  let small = 1 + 2;
  let total = computeGrandTotal_____________(
    firstOperandValue_____________,
    secondOperandValue____________,
    7,
  );
  let also = 3 + 4;
  total
}
`,
    );
  });

  it("formats a wrapped kernel-shaped program that still compiles and runs to the same value", async () => {
    // The lab kernels' shapes: Horner chains over long polynomial
    // coefficients and call argument lists past the width.
    const src = `// horner
fn mixChannels(red: i32, green: i32, blue: i32, weight: i32) -> i32 {
  (red * weight + green * 2 + blue) / (weight + 3)
}
fn kernel(x: i32) -> i32 {
  let c0_coef_of_the_polynomial = 137;
  let c1_coef_of_the_polynomial = 206;
  let c2_coef_of_the_polynomial = 499;
  let red_component_here__________ = 211;
  let green_component_here________ = 43;
  let acc = c0_coef_of_the_polynomial + x * (c1_coef_of_the_polynomial + x * (c2_coef_of_the_polynomial + x * 3));
  let mixed = mixTheChannelsCarefully____________(red_component_here__________, green_component_here________, 5);
  acc + mixed
}
fn mixTheChannelsCarefully____________(red_component_here__________: i32, green_component_here________: i32, weight: i32) -> i32 {
  mixChannels(red_component_here__________, green_component_here________, 9, weight)
}
fn main() -> i32 {
  kernel(3)
}
`;
    const out = format(src);
    const run = async (text: string) => {
      const compiled = compile(text);
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      const { instance } = await WebAssembly.instantiate(compiled.wasm!.slice(), IMPORTS);
      const main = instance.exports["main"] as () => number;
      const live = instance.exports["__rho_live_objects"] as () => number;
      return { value: main(), live: live() };
    };
    const fromSrc = await run(src);
    const fromOut = await run(out);
    assert.equal(fromOut.value, fromSrc.value);
    assert.equal(fromOut.live, fromSrc.live);
    assert.equal(fromOut.value, 5470);
    assert.equal(fromOut.live, 0);
  });
});

describe("formatter: control characters print as escapes", () => {
  // The printer law: a character or string literal holding a C0 control
  // prints the escape spelling the lexer accepts, never the raw byte. A
  // raw byte would turn the formatted file into binary data for every tool
  // downstream (`grep` calls it binary, diffs show `^@`).

  it("keeps the documented `\\0`, `\\n`, `\\r`, `\\t` spellings spelled", () => {
    assertWellFormatted(
      "fn f() -> char {\n  '\\0'\n}\nfn g() -> char {\n  '\\n'\n}\n",
      "fn f() -> char {\n  '\\0'\n}\n\nfn g() -> char {\n  '\\n'\n}\n",
    );
    assertWellFormatted(
      "fn main() -> i32 {\n  let s = \"a\\0b\\t\\r\\n\";\n  s.len()\n}\n",
      "fn main() -> i32 {\n  let s = \"a\\0b\\t\\r\\n\";\n  s.len()\n}\n",
    );
  });

  it("spells every raw C0 byte in a character literal, class by class", () => {
    // NUL, BEL, VT, FF, ESC and the rest of the C0 range: each raw byte
    // rewrites to the general `\u{...}` escape (lowercase hex, minimal
    // digits), so the output holds no raw control byte at all.
    const classes: Array<[number, string]> = [
      [0x00, "'\\0'"],
      [0x07, "'\\u{7}'"],
      [0x0b, "'\\u{b}'"],
      [0x0c, "'\\u{c}'"],
      [0x01, "'\\u{1}'"],
      [0x08, "'\\u{8}'"],
      [0x0e, "'\\u{e}'"],
      [0x1f, "'\\u{1f}'"],
    ];
    for (const [cp, spelling] of classes) {
      const src = `fn f() -> char {\n  '${String.fromCodePoint(cp)}'\n}\n`;
      assertWellFormatted(src, `fn f() -> char {\n  ${spelling}\n}\n`);
    }
  });

  it("spells raw C0 bytes in string literals too", () => {
    const src = `fn main() -> i32 {\n  let s = "a${String.fromCodePoint(0x07)}b${String.fromCodePoint(0x0b)}${String.fromCodePoint(0x0c)}";\n  s.len()\n}\n`;
    assertWellFormatted(
      src,
      "fn main() -> i32 {\n  let s = \"a\\u{7}b\\u{b}\\u{c}\";\n  s.len()\n}\n",
    );
  });

  it("a formatted file is text to grep: no raw C0 byte survives the printer", () => {
    let chars = "";
    for (let cp = 0; cp < 0x20; cp++) {
      if (cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) chars += String.fromCodePoint(cp);
    }
    const src = `fn main() -> i32 {\n  let s = "${chars}";\n  let c = '${String.fromCodePoint(0x1b)}';\n  s.len() + c as i32\n}\n`;
    const out = format(src);
    assert.ok(
      !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(out),
      "the formatted text must hold no raw C0 byte",
    );
    assertWellFormatted(
      src,
      'fn main() -> i32 {\n  let s = "\\0\\u{1}\\u{2}\\u{3}\\u{4}\\u{5}\\u{6}\\u{7}\\u{8}\\u{b}\\u{c}\\u{e}\\u{f}\\u{10}\\u{11}\\u{12}\\u{13}\\u{14}\\u{15}\\u{16}\\u{17}\\u{18}\\u{19}\\u{1a}\\u{1b}\\u{1c}\\u{1d}\\u{1e}\\u{1f}";\n  let c = \'\\u{1b}\';\n  s.len() + c as i32\n}\n',
    );
  });

  it("round-trips: parse, print, parse gives the same AST for control literals", () => {
    const src = `fn main() -> i32 {
  let cs: Array[char] = ['${String.fromCodePoint(0x00)}', '${String.fromCodePoint(0x07)}', '\\n', '${String.fromCodePoint(0x1f)}'];
  match cs[0] {
    '${String.fromCodePoint(0x00)}' => 1,
    _ => 0,
  }
}
`;
    // assertWellFormatted checks AST equality (modulo spans), idempotence
    // and comment keeping; the literal spellings change, the values do not.
    assertWellFormatted(
      src,
      "fn main() -> i32 {\n  let cs: Array[char] = ['\\0', '\\u{7}', '\\n', '\\u{1f}'];\n  match cs[0] {\n    '\\0' => 1,\n    _ => 0,\n  }\n}\n",
    );
  });

  it("keeps printable non-controls raw: DEL, the space, and astral scalars", () => {
    // The law is about C0 bytes that make a file binary to grep; DEL (U+007F)
    // and every printable code point print as themselves, as before.
    assertWellFormatted(
      "fn f() -> char {\n  '\u{7f}'\n}\n",
      "fn f() -> char {\n  '\u{7f}'\n}\n",
    );
    assertWellFormatted(
      "fn f() -> char {\n  '\u{1d54f}'\n}\n",
      "fn f() -> char {\n  '\u{1d54f}'\n}\n",
    );
  });
});

describe("formatter: single-line if preservation", () => {
  // The law, both directions: an if-expression chain written on one line
  // stays on one line when it fits the width budget; a chain written across
  // lines is never merged into one. fmt∘fmt is idempotent both ways.

  it("keeps a written one-line if in a binding on one line", () => {
    // The showcase survey's repro: a 44-char binding reflowed to five
    // lines at every width, forcing helpers into formatter-clean code.
    assertWellFormatted(
      "fn f(seg: i32) -> i32 {\n  let i0 = if seg == 0 { 0 } else { seg - 1 };\n  i0\n}\n",
      "fn f(seg: i32) -> i32 {\n  let i0 = if seg == 0 { 0 } else { seg - 1 };\n  i0\n}\n",
    );
  });

  it("keeps written one-line else-if chains and guard shapes on one line", () => {
    assertWellFormatted(
      "fn f(c: bool, d: bool) -> i32 {\n  let x = if c { 1 } else if d { 2 } else { 3 };\n  let y = if let Some(v) = opt() { v } else { 0 };\n  x + y\n}\n",
      "fn f(c: bool, d: bool) -> i32 {\n  let x = if c { 1 } else if d { 2 } else { 3 };\n  let y = if let Some(v) = opt() { v } else { 0 };\n  x + y\n}\n",
    );
  });

  it("never merges a multi-line if into one line", () => {
    assertWellFormatted(
      "fn f(seg: i32) -> i32 {\n  let i0 = if seg == 0 {\n    0\n  } else {\n    seg - 1\n  };\n  i0\n}\n",
      "fn f(seg: i32) -> i32 {\n  let i0 = if seg == 0 {\n    0\n  } else {\n    seg - 1\n  };\n  i0\n}\n",
    );
    // A chain written multi-line only in part stays multi-line as a whole.
    assertWellFormatted(
      "fn f(c: bool, d: bool) -> i32 {\n  let x = if c { 1 } else if d {\n    2\n  } else { 3 };\n  x\n}\n",
      "fn f(c: bool, d: bool) -> i32 {\n  let x = if c {\n    1\n  } else if d {\n    2\n  } else {\n    3\n  };\n  x\n}\n",
    );
  });

  it("breaks a written one-line if at the branches when it misses the width", () => {
    const head = "fn f(seg: i32, someLongParameterName____________: i32) -> i32 {\n";
    const oneLine =
      "  let i0 = if seg == 0 { someLongParameterName____________ + anotherOperandName_____________ * 100000 } else { seg - 1 };\n";
    // The whole logical line misses the print width, so the preservation
    // law hands the chain to the branches law.
    assert.ok(oneLine.trimEnd().length > FORMAT_WIDTH, "the test line must miss the width");
    const src = `${head}${oneLine}  i0\n}\n`;
    const expected = `${head}  let i0 = if seg == 0 {\n    someLongParameterName____________ + anotherOperandName_____________ * 100000\n  } else {\n    seg - 1\n  };\n  i0\n}\n`;
    assertWellFormatted(src, expected);
  });

  it("keeps a comment inside a written one-line if by placing it in the broken form", () => {
    // The single-line law never costs a comment: a comment inside the
    // braces cannot ride a one-line block, so the branches law applies and
    // the comment places on its own line.
    const src = "fn f(c: bool) -> i32 {\n  let x = if c { 1 /* why */ } else { 2 };\n  x\n}\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.ok(result.text.includes("/* why */"), "the comment must survive");
    assert.ok(!result.text.includes("{ 1 /* why */ }"), "the one-line form must not swallow it");
    assert.equal(format(result.text), result.text, "fmt∘fmt idempotent");
  });

  it("keeps single-line ifs flat inside call arguments and struct literals", () => {
    assertWellFormatted(
      "fn f(c: bool) -> i32 {\n  let s = Point { x: if c { 1 } else { 2 }, y: 0 };\n  apply(s)\n}\n",
      "fn f(c: bool) -> i32 {\n  let s = Point { x: if c { 1 } else { 2 }, y: 0 };\n  apply(s)\n}\n",
    );
    assertWellFormatted(
      "fn f(c: bool) -> i32 {\n  let v = pick(if c { 1 } else { 2 }, 3);\n  v\n}\n",
      "fn f(c: bool) -> i32 {\n  let v = pick(if c { 1 } else { 2 }, 3);\n  v\n}\n",
    );
  });
});

describe("formatter: the \\${ escape in string literals", () => {
  // Plain double-quoted strings on purpose: inside a template literal the
  // `\\${...}` spelling itself interpolates.
  const canonical =
    "fn main() -> i32 {\n" +
    "  // a literal dollar-brace\n" +
    "  let s = \"a\\${b}\"; // stays text\n" +
    "  println(s);\n" +
    "  s.len()\n" +
    "}\n";

  it("formats a \\${ string with placeable comments without losing the escape or a comment", () => {
    // Regression: the printer used to spell the literal's `${` unescaped, so
    // the output re-lexed as an interpolation (a different program); when the
    // re-spelled body then failed to re-parse, formatResult answered with the
    // untouched-source refusal and blamed placeable comments.
    assertWellFormatted(canonical, canonical);
    const messy =
      "fn main() -> i32 {\n" +
      "  // a literal dollar-brace\n" +
      "  let s=\"a\\${b}\"; // stays text\n" +
      "  println(s);\n" +
      "  s.len()\n" +
      "}\n";
    assertWellFormatted(messy, canonical);
  });

  it("does not report placeable comments as unplaced for an empty literal ${}", () => {
    // The refusal shape the demo audit hit: a perfectly placeable comment
    // above a string whose value holds `${}`. The unescaped re-spelling
    // `${}` fails to re-parse (an interpolation body must be an
    // expression), and the safety net used to answer with the whole
    // comment count.
    const src =
      "fn main() -> i32 {\n" +
      "  // placeable\n" +
      "  let s = \"a\\${}\";\n" +
      "  s.len()\n" +
      "}\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, src);
    assert.equal(result.changed, false);
  });

  it("compiles the formatted source and runs it to the original's output", async () => {
    const out = format(canonical);
    assert.equal(formatResult(canonical).unplacedComments, 0);
    const run = async (text: string) => {
      const compiled = compile(text);
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      assert.ok(compiled.rcVerify?.ok, JSON.stringify(compiled.rcVerify?.diagnostics));
      let stdout = "";
      const instance = await instantiateRho(compiled.wasm!.slice(), (chunk, fd) => {
        if (fd === 1) stdout += chunk;
      });
      const ret = (instance.exports.main as () => number)();
      const live = (instance.exports["__rho_live_objects"] as () => number)();
      return { stdout, ret, live };
    };
    const fromSrc = await run(canonical);
    const fromOut = await run(out);
    assert.equal(fromOut.stdout, fromSrc.stdout);
    assert.equal(fromOut.ret, fromSrc.ret);
    assert.equal(fromOut.stdout, "a${b}\n", "the literal text must keep its dollar-brace");
    assert.equal(fromOut.ret, 5);
    assert.equal(fromOut.live, 0);
  });
});


describe("formatter: raw triple-quoted strings", () => {
  // A raw literal's own lines, indentation and `\"""` guard are the value's
  // own spelling: the printer keeps the token exactly as written, so the
  // value survives fmt byte for byte and fmt∘fmt is a fixed point.
  const document = [
    "fn payload() -> string {",
    '  """',
    "    {",
    '      "tool": "rho",',
    '      "note": "a \\""" inside, spelled with the guard"',
    "    }",
    '  """',
    "}",
  ].join("\n") + "\n";

  it("a raw literal prints as written, byte for byte (fmt∘fmt idempotence with a `\"\"\"` inside)", () => {
    assertWellFormatted(document, document);
  });

  it("the printed source still compiles and the raw value equals the escaped spelling", async () => {
    const program = [
      "fn payload() -> string {",
      '  """',
      "    {",
      '      "a": "b\\"c",',
      '      "re": "^\\d{3}$"',
      "    }",
      '  """',
      "}",
      "fn main() -> i32 {",
      "  let raw = payload();",
      '  let expect = "  {\\n    \\"a\\": \\"b\\\\\\"c\\",\\n    \\"re\\": \\"^\\\\d{3}$\\"\\n  }";',
      "  if raw != expect { return 1; }",
      "  0",
      "}",
    ].join("\n") + "\n";
    const formatted = format(program);
    const compiled = compile(formatted);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    let stdout = "";
    const instance = await instantiateRho(compiled.wasm!.slice(), (chunk) => {
      stdout += chunk;
    });
    assert.equal((instance.exports.main as () => number)(), 0, "the raw value must round-trip through the formatter");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    assert.equal(stdout, "");
  });

  it("a comment around a raw literal is kept, in order", () => {
    const source = [
      "// leading",
      "fn payload() -> string {",
      "  // inner",
      '  """',
      "    text",
      '  """',
      "}",
    ].join("\n") + "\n";
    assertWellFormatted(source, source);
  });

  it("a raw literal inside an interpolation prints as written", () => {
    const source = [
      "fn main() -> i32 {",
      '  println("doc: ${ """x}y""" } end");',
      "  0",
      "}",
    ].join("\n") + "\n";
    assertWellFormatted(source, source);
  });
});
