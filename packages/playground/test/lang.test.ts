import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { RHO_BUILTIN_FUNCTIONS, RHO_KEYWORDS } from "@play-rho/lsp/analysis";
import { createLanguageService } from "../src/lang.js";

const SAMPLE = [
  "struct Point {",
  "  x: i32,",
  "  y: i32,",
  "}",
  "",
  "enum Color {",
  "  Red,",
  "  Green,",
  "}",
  "",
  "trait Draw {",
  "  fn area(self) -> i32;",
  "}",
  "",
  "fn add(a: i32, b: i32) -> i32 {",
  "  let sum = a + b;",
  "  sum",
  "}",
  "",
  "fn main() -> i32 {",
  "  let p = Point { x: 1, y: 2 };",
  "  let total = add(p.x, p.y);",
  "  total",
  "}",
  "",
].join("\n");

describe("createLanguageService completions", () => {
  const service = createLanguageService(api);

  it("offers the language keywords with kind keyword", () => {
    const items = service.completions("fn main() -> i32 {\n  0\n}\n", 2, 3);
    for (const keyword of RHO_KEYWORDS) {
      const item = items.find((candidate) => candidate.label === keyword);
      assert.ok(item !== undefined, `missing keyword completion: ${keyword}`);
      assert.equal(item.kind, "keyword");
    }
  });

  it("offers every builtin function with its exact signature as detail", () => {
    const items = service.completions("", 1, 1);
    for (const builtin of RHO_BUILTIN_FUNCTIONS) {
      const item = items.find((candidate) => candidate.label === builtin.name);
      assert.ok(item !== undefined, `missing builtin completion: ${builtin.name}`);
      assert.equal(item.detail, builtin.detail);
      assert.equal(item.kind, "function");
    }
  });

  it("offers builtin types, and in-file declarations with their kinds", () => {
    const items = service.completions(SAMPLE, 21, 2); // inside `fn main()`'s body, nothing typed yet
    const i32 = items.find((item) => item.label === "i32");
    assert.equal(i32?.kind, "type");
    const add = items.find((item) => item.label === "add");
    assert.equal(add?.kind, "function");
    assert.equal(add?.detail, "fn add(a: i32, b: i32) -> i32");
    const point = items.find((item) => item.label === "Point");
    assert.equal(point?.kind, "struct");
    const color = items.find((item) => item.label === "Color");
    assert.equal(color?.kind, "enum");
  });

  it("completions carry the context rank the popup orders by, types last", () => {
    // The complaint this pins: a local typed prefix must never be answered
    // with `Array` and the builtin calls above it. The rank rides each item
    // so the popup's sections keep the law whatever its matcher scores.
    const source = "fn main() -> i32 {\n  let arr = Array.new();\n  let n = ar\n}\n";
    const items = service.completions(source, 3, 13); // caret right after `ar`
    const local = items.find((item) => item.label === "arr");
    assert.ok(local !== undefined, JSON.stringify(items.map((item) => item.label)));
    assert.equal(local.rank, 1, "an in-scope local is the locals tier");
    const anyType = items.find((item) => item.label === "Array");
    assert.ok(anyType !== undefined, "the prefix matches the type too");
    assert.equal(anyType.rank, 5, "the builtin type is the last tier");
    assert.ok(
      items.every((item) => item.rank === undefined || item.rank >= local.rank!),
      "nothing ranks above the in-scope local",
    );
    // The whole list is tier-monotone: the popup's section sort reproduces
    // the list's own order.
    const ranks = items.map((item) => item.rank ?? -1);
    for (let i = 1; i < ranks.length; i++) {
      assert.ok(ranks[i]! >= ranks[i - 1]!, `rank dips at ${i}: ${ranks.join(",")}`);
    }
    // The member list a `.` answers for has one receiver and no tiers.
    const dotItems = service.completions("fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.\n}\n", 3, 5);
    assert.ok(dotItems.length > 0);
    assert.ok(dotItems.every((item) => item.rank === undefined), "member lists carry no rank");
  });

  it("a local shadows a sibling's auto-import: one suggestion, not two", () => {
    // The auto-import offer is "not in scope" by definition — the seen-set
    // drops it when a local of the same name is visible at the caret.
    const source = "fn main() -> i32 {\n  let make = 1;\n  let n = ma\n}\n";
    const items = service.completions(source, 3, 13, [
      { path: "vec.rho", source: "pub fn make(x: i32) -> i32 {\n  x\n}\n" },
    ]);
    const makes = items.filter((item) => item.label === "make");
    assert.equal(makes.length, 1, JSON.stringify(items.map((item) => item.label)));
    assert.equal(makes[0]!.kind, "variable", "the local is the one that answers");
    assert.equal(makes[0]!.additionalEdits, undefined, "no import line rides on a local");
    assert.equal(makes[0]!.rank, 1);
  });

  it("a builtin call shadows a sibling's auto-import of the same name", () => {
    const source = "fn main() -> i32 {\n  let n = prin\n}\n";
    const items = service.completions(source, 2, 15, [
      { path: "m.rho", source: "pub fn println(m: Map[i32, i32], k: i32) -> i32 {\n  0\n}\n" },
    ]);
    const gets = items.filter((item) => item.label === "println");
    assert.equal(gets.length, 1);
    assert.equal(gets[0]!.apply, undefined, "the builtin's own name inserts — no qualified spelling");
    assert.equal(gets[0]!.additionalEdits, undefined);
    assert.equal(gets[0]!.rank, 3, "the std tier");
  });

  it("offers a trait where a type is written as a dyn Trait item that inserts both words", () => {
    const source = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "struct Point {",
      "  x: i32,",
      "  y: i32,",
      "}",
      "impl Draw for Point {",
      "  fn area(self) -> i32 {",
      "    0",
      "  }",
      "}",
      "fn paint(shape: Draw) -> i32 {",
      "  0",
      "}",
      "fn main() -> i32 {",
      "  let d: dyn Draw = Point { x: 1, y: 2 };",
      "  paint(d)",
      "}",
    ].join("\n");

    // After `Draw` in the parameter's type: matched by the name, spelled with `dyn`.
    const typed = service.completions(source, 13, 21);
    const item = typed.find((candidate) => candidate.label === "dyn Draw");
    assert.equal(item?.kind, "trait");
    assert.equal(item?.apply, "dyn Draw");
    assert.equal(item?.filterText, "Draw");
    assert.match(item?.detail ?? "", /trait Draw/);
    assert.equal(typed.find((candidate) => candidate.label === "Draw"), undefined);
    assert.equal(typed.find((candidate) => candidate.label === "paint"), undefined);

    // After `dyn`, the trait goes by its bare name and nothing else is offered.
    assert.deepEqual(
      service.completions(source, 17, 15).map((candidate) => candidate.label),
      ["Draw"],
    );

    // Where a value is written, no trait is offered at all.
    const statement = service.completions(source, 18, 3);
    assert.ok(statement.some((candidate) => candidate.label === "paint"));
    assert.equal(statement.some((candidate) => candidate.label === "Draw"), false);
    assert.equal(statement.some((candidate) => candidate.label === "dyn Draw"), false);
  });

  it("offers the identifiers in scope: parameters, lets and the loop variable", () => {
    const inFn = service.completions(SAMPLE, 16, 7); // caret at the name of `let sum`
    const sum = inFn.find((item) => item.label === "sum");
    assert.equal(sum?.kind, "variable");
    assert.equal(sum?.detail, "i32");
    const a = inFn.find((item) => item.label === "a");
    assert.equal(a?.detail, "i32");
    // `total` belongs to `main`, not to `add`.
    assert.equal(inFn.find((item) => item.label === "total"), undefined);

    const loop = [
      "fn main() -> i32 {",
      "  let mut total = 0;",
      "  for i in 0..10 {",
      "    total += i;",
      "  }",
      "  total",
      "}",
      "",
    ].join("\n");
    const inLoop = service.completions(loop, 4, 14); // caret right before the `i` of `+= i`
    const i = inLoop.find((item) => item.label === "i");
    assert.equal(i?.kind, "variable");
    assert.equal(i?.detail, "i32");
  });

  it("offers struct fields after a dot", () => {
    const items = service.completions(SAMPLE, 22, 21); // caret after the `p.` of `p.x`
    assert.deepEqual(
      items.map((item) => item.label),
      ["x", "y"],
    );
    assert.equal(items[0]?.kind, "field");
    assert.equal(items[0]?.detail, "i32");
  });

  it("offers generic impl methods after a dot on a generic receiver", () => {
    // The receiver resolves to the monomorphized `Pair[i32]` while the impl
    // block is authored as `impl Pair[T]`: the method is still offered, with
    // `T` substituted by `i32` in the shown signature.
    const source = [
      "struct Pair[T] {",
      "  a: T,",
      "  b: T,",
      "}",
      "",
      "impl Pair[T] {",
      "  fn swap(self) -> Pair[T] {",
      "    self",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let p: Pair[i32] = Pair { a: 1, b: 2 };",
      "  let x = p.swap();",
      "  0",
      "}",
      "",
    ].join("\n");
    const items = service.completions(source, 14, 13); // caret at the `s` of `p.swap`
    assert.deepEqual(
      items.map((item) => item.label),
      ["a", "b", "swap"],
    );
    assert.equal(items[2]?.kind, "method");
    assert.equal(items[2]?.detail, "fn swap() -> Pair[i32]");
  });

  it("method completions after a dot carry the call as a snippet", () => {
    // Picking a method writes the whole call shape, tab stops named after
    // the signature's own parameters, the final cursor after the paren —
    // picking `push` no longer leaves the parens to type.
    const source = [
      "struct Counter {",
      "  n: i32,",
      "}",
      "",
      "impl Counter {",
      "  fn bump(self) -> i32 {",
      "    self.n + 1",
      "  }",
      "  fn add(self, by: i32) -> i32 {",
      "    self.n + by",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let c = Counter { n: 1 };",
      "  let d = c.bump();",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(1);",
      "  0",
      "}",
      "",
    ].join("\n");
    const counterItems = service.completions(source, 16, 13); // caret after `c.`
    const bump = counterItems.find((item) => item.label === "bump")!;
    assert.equal(bump.kind, "method");
    assert.equal(bump.snippet, "bump()$0", "the zero-argument call is whole");
    const add = counterItems.find((item) => item.label === "add")!;
    assert.equal(add.snippet, "add(${1:by})$0", "the parameter name names the tab stop");

    const arrayItems = service.completions(source, 18, 5); // caret after `a.`
    const push = arrayItems.find((item) => item.label === "push")!;
    assert.equal(push.snippet, "push(${1:value})$0");
    const len = arrayItems.find((item) => item.label === "len")!;
    assert.equal(len.snippet, "len()$0");
    // The fields are not calls: they keep the plain label.
    const field = counterItems.find((item) => item.label === "n")!;
    assert.equal(field.snippet, undefined);
    assert.equal(field.kind, "field");
  });

  it("offers the f32/f64 math methods after a dot on a float receiver", () => {
    // The f64 receiver shows the f64 signatures, the f32 receiver the f32
    // ones — including each width's toBits target (i64 vs i32).
    const source = [
      "fn main() -> i32 {",
      "  let x: f64 = 2.0;",
      "  let r = x.sqrt();",
      "  let y: f32 = 1.5;",
      "  let s = y.abs();",
      "  0",
      "}",
    ].join("\n");
    const f64Items = service.completions(source, 3, 13); // caret after the `x.` of `x.sqrt`
    assert.deepEqual(
      f64Items.map((item) => item.label),
      [
        "sqrt",
        "abs",
        "floor",
        "ceil",
        "trunc",
        "nearest",
        "min",
        "max",
        "copysign",
        "isNaN",
        "isInfinite",
        "isFinite",
        "isNormal",
        "toBits",
      ],
    );
    assert.ok(f64Items.every((item) => item.kind === "method"));
    assert.equal(f64Items[0]?.detail, "fn sqrt() -> f64");
    assert.equal(f64Items[6]?.detail, "fn min(y: f64) -> f64");
    assert.equal(f64Items[8]?.detail, "fn copysign(y: f64) -> f64");
    assert.equal(f64Items[9]?.detail, "fn isNaN() -> bool");
    assert.equal(f64Items[13]?.detail, "fn toBits() -> i64");

    const f32Items = service.completions(source, 5, 13); // caret after the `y.` of `y.abs`
    assert.equal(f32Items[1]?.detail, "fn abs() -> f32");
    assert.equal(f32Items[6]?.detail, "fn min(y: f32) -> f32");
    assert.equal(f32Items[9]?.detail, "fn isNaN() -> bool");
    assert.equal(f32Items[13]?.detail, "fn toBits() -> i32");
  });

  it("completes on an empty source and past the end of a line", () => {
    const empty = service.completions("", 1, 1);
    assert.ok(empty.length > RHO_KEYWORDS.length);
    assert.ok(empty.some((item) => item.label === "println"));

    const source = "fn main() -> i32 {\n  0\n}\n";
    // A column past the line clamps to the line's end: the caret lands right
    // after the typed `0`, whose prefix matches nothing.
    const pastEnd = service.completions(source, 2, 500);
    assert.deepEqual(pastEnd, []);
    const pastSource = service.completions(source, 99, 3); // line past the file
    assert.ok(pastSource.some((item) => item.label === "fn"));
  });

  it("does not throw on broken or hostile input", () => {
    for (const source of [
      "fn ( {",
      "\u0000\u0001\ud800 garbage \"unterminated",
      "let let let",
      "fn main() -> i32 { (((((((((((((( 1 ))))))))))))))",
    ]) {
      // Nothing typed yet at the caret: the general completions answer for
      // every broken source, keywords included.
      const items = service.completions(source, 1, 1);
      assert.ok(Array.isArray(items));
      assert.ok(items.some((item) => item.label === "match"));
    }
  });
});

describe("createLanguageService hover", () => {
  const service = createLanguageService(api);

  it("shows the signature of a declared function", () => {
    const hover = service.hover(SAMPLE, 22, 15); // `add` inside the call
    assert.ok(hover !== undefined);
    assert.equal(hover.contents, "fn add(a: i32, b: i32) -> i32");
    assert.ok(hover.range !== undefined);
    assert.equal(SAMPLE.slice(hover.range.start, hover.range.end), "add");
  });

  it("shows the checker-resolved type of a local and a field access", () => {
    const total = service.hover(SAMPLE, 23, 3); // `total` in its own line
    assert.ok(total !== undefined);
    assert.equal(total.contents, "let total: i32");

    const field = service.hover(SAMPLE, 22, 21); // the `x` of `p.x`
    assert.ok(field !== undefined);
    assert.equal(field.contents, "(field) Point.x: i32");
  });

  it("shows builtin functions with their documentation", () => {
    const hover = service.hover("fn main() -> i32 {\n  println(1);\n  0\n}\n", 2, 4);
    assert.ok(hover !== undefined);
    assert.equal(hover.contents.split("\n")[0], "fn println(...values) -> unit");
    assert.match(hover.contents, /followed by a newline/);
    assert.match(hover.contents, /Of any arity and heterogeneous/);
  });

  it("shows every overload of a name, one signature per line", () => {
    const source = [
      "fn scale(v: i32) -> i32 {",
      "  v",
      "}",
      "fn scale(v: i32, k: i32) -> i32 {",
      "  v * k",
      "}",
      "fn main() -> i32 {",
      "  scale(3) + scale(3, 4)",
      "}",
    ].join("\n");
    const hover = service.hover(source, 8, 3); // the first call of `scale`
    assert.ok(hover !== undefined);
    const lines = hover.contents.split("\n");
    assert.deepEqual(
      lines,
      ["fn scale(v: i32) -> i32", "fn scale(v: i32, k: i32) -> i32"],
      "one line per member, declaration order, the plain name on both",
    );
  });

  it("shows a float method and a from_bits builtin with their signatures", () => {
    const source = [
      "fn main() -> i32 {",
      "  let x: f64 = 2.0;",
      "  let r = x.sqrt();",
      "  let b = f64.fromBits(x.toBits());",
      "  0",
      "}",
    ].join("\n");
    // The `sqrt` of `x.sqrt()` — the tooltip leads with the receiver-typed
    // signature, the same text the after-dot completions show.
    const method = service.hover(source, 3, 13);
    assert.ok(method !== undefined);
    assert.equal(method.contents.split("\n")[0], "fn sqrt() -> f64");
    assert.match(method.contents, /correctly rounded/);
    assert.equal(source.slice(method.range!.start, method.range!.end), "sqrt");

    // The static hovers like every builtin function: the member carries
    // the signature the runtime registry spells.
    const builtin = service.hover(source, 4, 16);
    assert.ok(builtin !== undefined);
    assert.equal(builtin.contents.split("\n")[0], "fn f64.fromBits(b: i64) -> f64");
    assert.match(builtin.contents, /bit-for-bit/);
  });

  it("shows primitive and builtin types", () => {
    const primitive = service.hover(SAMPLE, 2, 8); // `i32` of the Point field
    assert.ok(primitive !== undefined);
    assert.match(primitive.contents, /\(primitive type\) i32/);
    const builtin = service.hover(
      "fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  0\n}\n",
      2,
      10,
    );
    assert.ok(builtin !== undefined);
    assert.match(builtin.contents, /\(builtin type\) Map/);
  });

  it("returns nothing for blank lines, keywords and unknown names", () => {
    assert.equal(service.hover(SAMPLE, 5, 1), undefined); // blank line
    assert.equal(service.hover(SAMPLE, 22, 5), undefined); // the `let` keyword
    assert.equal(service.hover("fn main() -> i32 {\n  mystery(1)\n}\n", 2, 4), undefined);
    assert.equal(service.hover("", 1, 1), undefined);
  });

  it("does not throw on broken or hostile input", () => {
    for (const source of ["fn ( {", "\u0000\ud800 \"unterminated", "let let let"]) {
      const hover = service.hover(source, 1, Math.max(1, source.length));
      assert.ok(hover === undefined || typeof hover.contents === "string");
    }
  });
});

describe("createLanguageService documentSymbols", () => {
  const service = createLanguageService(api);

  it("outlines functions, structs, enums and traits with their members", () => {
    const symbols = service.documentSymbols(SAMPLE);
    assert.deepEqual(
      symbols.map((symbol) => `${symbol.name}:${symbol.kind}`),
      ["Point:struct", "Color:enum", "Draw:trait", "add:function", "main:function"],
    );

    const point = symbols[0]!;
    assert.deepEqual(
      point.children?.map((child) => `${child.name}:${child.kind}`),
      ["x:field", "y:field"],
    );
    assert.equal(SAMPLE.slice(point.nameStart, point.nameEnd), "Point");

    const draw = symbols[2]!;
    assert.deepEqual(
      draw.children?.map((child) => `${child.name}:${child.kind}`),
      ["area:method"],
    );
    // The parser types a bare `self` as `Self`.
    assert.equal(draw.children![0]!.detail, "(self: Self) -> i32");
  });

  it("maps symbol ranges back to the source", () => {
    const symbols = service.documentSymbols(SAMPLE);
    const main = symbols[4]!;
    assert.ok(main.detail !== undefined && main.detail.includes("-> i32"));
    assert.equal(SAMPLE.slice(main.nameStart, main.nameEnd), "main");
    assert.match(SAMPLE.slice(main.start, main.end), /^fn main\(\) -> i32 \{/);
  });

  it("returns an empty outline for an empty source and survives broken input", () => {
    assert.deepEqual(service.documentSymbols(""), []);
    for (const source of ["fn ( {", "\u0000\ud800 garbage"]) {
      assert.ok(Array.isArray(service.documentSymbols(source)));
    }
  });

  it("outlines impl blocks with their methods, inherent and trait", () => {
    const source = [
      "struct Counter {",
      "  n: i32,",
      "}",
      "",
      "impl Counter {",
      "  fn bump(self) -> i32 {",
      "    self.n + 1",
      "  }",
      "}",
      "",
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "impl Draw for Counter {",
      "  fn area(self) -> i32 {",
      "    0",
      "  }",
      "}",
      "",
    ].join("\n");
    const symbols = service.documentSymbols(source);
    assert.deepEqual(
      symbols.map((symbol) => `${symbol.name}:${symbol.kind}`),
      ["Counter:struct", "Counter:impl", "Draw:trait", "Draw for Counter:impl"],
    );

    const inherent = symbols[1]!;
    assert.deepEqual(
      inherent.children?.map((child) => `${child.name}:${child.kind}`),
      ["bump:method"],
    );
    assert.equal(source.slice(inherent.nameStart, inherent.nameEnd), "Counter");
    assert.ok(inherent.children![0]!.detail !== undefined);
    assert.match(source.slice(inherent.children![0]!.start, inherent.children![0]!.end), /^fn bump/);

    const traitImpl = symbols[3]!;
    assert.deepEqual(
      traitImpl.children?.map((child) => `${child.name}:${child.kind}`),
      ["area:method"],
    );
    // The selection goes to the trait name of `impl Draw for Counter`.
    assert.equal(source.slice(traitImpl.nameStart, traitImpl.nameEnd), "Draw");
  });

  it("outlines an impl block whose target failed to parse as nothing", () => {
    assert.deepEqual(service.documentSymbols("impl for {\n}\n"), []);
  });
});

describe("createLanguageService diagnostics", () => {
  it("locates type errors with 1-based positions and offsets", () => {
    const service = createLanguageService(api);
    const source = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
    const diagnostics = service.diagnostics(source);
    assert.equal(diagnostics.length, 1);
    const diagnostic = diagnostics[0]!;
    assert.equal(diagnostic.line, 2);
    assert.ok(source.slice(diagnostic.start, diagnostic.end).includes('"text"'));
    assert.match(diagnostic.message, /expected 'i32', found 'string'/);
  });

  it("shares one analysis pass with the other queries and reports none for clean code", () => {
    const service = createLanguageService(api);
    assert.deepEqual(service.diagnostics(SAMPLE), []);
    // The same service instance caches by source: a second query answers off
    // the tables the first pass produced, and the results stay consistent.
    assert.ok(service.completions(SAMPLE, 22, 15).length > 0);
    assert.deepEqual(service.diagnostics(SAMPLE), []);
  });
});

const SHADOW_PROGRAM = [
  "fn main() -> i32 {",
  "  let total = 1;",
  "  for i in 0..3 {",
  "    let total = i; // shadows the outer one",
  "    total + 0;",
  "  }",
  "  let f = fn(x: i32) -> i32 { total + x };",
  "  total",
  "}",
  "",
].join("\n");

describe("createLanguageService rename", () => {
  const service = createLanguageService(api);

  it("prepares the symbol under the position: name and declaration offsets", () => {
    const target = service.prepareRename(SHADOW_PROGRAM, 2, 7); // the outer `let total`
    assert.ok(target !== undefined);
    assert.equal(target.name, "total");
    assert.equal(SHADOW_PROGRAM.slice(target.start, target.end), "total");

    const keyword = service.prepareRename(SHADOW_PROGRAM, 2, 3); // the `let` keyword
    assert.equal(keyword, undefined);
    const blank = service.prepareRename(SHADOW_PROGRAM, 1, 1);
    assert.equal(blank, undefined);
  });

  it("renames a shadowed local to exactly its own occurrences", () => {
    const result = service.rename(SHADOW_PROGRAM, 2, 7, "sum");
    assert.ok(result !== undefined && "edits" in result);
    assert.deepEqual(
      result.edits.map((edit) => SHADOW_PROGRAM.slice(edit.start, edit.end)),
      ["total", "total", "total"],
    );
    let renamed = SHADOW_PROGRAM;
    for (const edit of [...result.edits].reverse()) {
      renamed = renamed.slice(0, edit.start) + edit.text + renamed.slice(edit.end);
    }
    assert.match(renamed, /let sum = 1;/);
    assert.match(renamed, /\{ sum \+ x \}/);
    assert.match(renamed, /  sum\n\}/);
    // The shadowing inner binding and its use keep their name.
    assert.match(renamed, /let total = i;/);
    assert.match(renamed, /    total \+ 0;/);
  });

  it("renaming from the shadow or from a closure capture lands on the right symbol", () => {
    const fromShadow = service.rename(SHADOW_PROGRAM, 5, 5, "inner"); // the use inside the loop
    assert.ok(fromShadow !== undefined && "edits" in fromShadow);
    assert.equal(fromShadow.edits.length, 2);
    let renamed = SHADOW_PROGRAM;
    for (const edit of [...fromShadow.edits].reverse()) {
      renamed = renamed.slice(0, edit.start) + edit.text + renamed.slice(edit.end);
    }
    assert.match(renamed, /let inner = i;/);
    assert.match(renamed, /    inner \+ 0;/);
    assert.match(renamed, /let total = 1;/);

    const fromCapture = service.rename(SHADOW_PROGRAM, 7, 34, "kept"); // inside the closure body
    assert.ok(fromCapture !== undefined && "edits" in fromCapture);
    assert.equal(fromCapture.edits.length, 3, "declaration, capture, and tail use");
  });

  it("renames functions, loop variables and match-arm pattern bindings", () => {
    const variantProgram = [
      "enum Color {",
      "  Red,",
      "  Rgb(i32, i32),",
      "}",
      "",
      "fn shade(c: Color) -> i32 {",
      "  match c {",
      "    Color.Red => 0,",
      "    Color.Rgb(r, g) => r + g,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  shade(Color.Red)",
      "}",
      "",
    ].join("\n");

    const red = service.rename(variantProgram, 2, 3, "Crimson");
    assert.ok(red !== undefined && "edits" in red);
    assert.equal(red.edits.length, 3, "declaration, value use, pattern use");
    let recolored = variantProgram;
    for (const edit of [...red.edits].reverse()) {
      recolored = recolored.slice(0, edit.start) + edit.text + recolored.slice(edit.end);
    }
    assert.match(recolored, /  Crimson,/);
    assert.match(recolored, /Color.Crimson => 0,/);
    assert.match(recolored, /shade\(Color.Crimson\)/);

    const bound = service.rename(variantProgram, 9, 15, "rr"); // `r` in the pattern
    assert.ok(bound !== undefined && "edits" in bound);
    assert.deepEqual(
      bound.edits.map((edit) => variantProgram.slice(edit.start, edit.end)),
      ["r", "r"],
    );

    const loop = [
      "fn main() -> i32 {",
      "  let mut total = 0;",
      "  for i in 0..3 {",
      "    total += i;",
      "  }",
      "  total",
      "}",
      "",
    ].join("\n");
    const loopRename = service.rename(loop, 3, 7, "k");
    assert.ok(loopRename !== undefined && "edits" in loopRename);
    assert.deepEqual(loopRename.edits.map((edit) => loop.slice(edit.start, edit.end)), ["i", "i"]);
  });

  it("moves an interpolation's use with the rest, and the renamed program stays clean", () => {
    // A whole interpolated string lexes as one token, so the string's `${...}`
    // use only joins the rename through the part's AST (shared with the LSP).
    const program = [
      "fn main() -> i32 {",
      "  let mut x = 1;",
      '  let s = "x is ${x}!";',
      "  x += s.len();",
      "  x",
      "}",
      "",
    ].join("\n");
    const result = service.rename(program, 2, 11, "count"); // the `x` of `let mut x`
    assert.ok(result !== undefined && "edits" in result);
    assert.deepEqual(
      result.edits.map((edit) => program.slice(edit.start, edit.end)),
      ["x", "x", "x", "x"],
      "declaration, the string's read, the compound write and the tail",
    );
    let renamed = program;
    for (const edit of [...result.edits].reverse()) {
      renamed = renamed.slice(0, edit.start) + edit.text + renamed.slice(edit.end);
    }
    assert.match(renamed, /"x is \$\{count\}!"/, "the interpolation reads the new name");
    assert.deepEqual(service.diagnostics(renamed), [], "the renamed program type-checks");
    // The caret on the interpolation's own read sees the same set.
    const lineStart = program.split("\n").slice(0, 2).join("\n").length + 1;
    const readCol = program.indexOf("${x}") + 2 - lineStart + 1;
    const highlights = service.documentHighlights(program, 3, readCol);
    assert.equal(highlights.length, 4, "the string's read highlights the whole set");
  });

  it("rejects an unusable new name with the reason, keeping the document alone", () => {
    for (const newName of ["", "9x", "a-b", "fn", "match"]) {
      const result = service.rename(SHADOW_PROGRAM, 2, 7, newName);
      assert.ok(result !== undefined && "error" in result, `expected an error for ${JSON.stringify(newName)}`);
      assert.ok(result.error.length > 0);
      assert.match(result.error, /keyword|identifier|empty/);
    }
    // A legal name keeps working after the refusals.
    const ok = service.rename(SHADOW_PROGRAM, 2, 7, "sum");
    assert.ok(ok !== undefined && "edits" in ok);
  });

  it("answers undefined for positions rename does not cover and survives broken input", () => {
    assert.equal(service.rename("fn main() -> i32 {\n  print(1)\n}\n", 2, 4, "x"), undefined,
      "a builtin function is not renamable");
    const fields = "struct P { x: i32 }\nfn main() -> i32 {\n  let p = P { x: 1 };\n  p.x\n}\n";
    assert.equal(service.rename(fields, 4, 4, "y"), undefined, "a field access is not renamable");
    assert.equal(service.rename(fields, 1, 12, "y"), undefined, "a field declaration is not renamable");

    for (const source of ["fn ( {", "\u0000\ud800 garbage"]) {
      assert.equal(service.rename(source, 1, 1, "x"), undefined);
      assert.ok(Array.isArray(service.references(source, 1, 1)));
    }
  });
});

describe("createLanguageService references", () => {
  const service = createLanguageService(api);

  it("lists references in source order, the declaration included by default", () => {
    const refs = service.references(SHADOW_PROGRAM, 2, 7);
    assert.deepEqual(
      refs.map((ref) => SHADOW_PROGRAM.slice(ref.start, ref.end)),
      ["total", "total", "total"],
    );
    const withoutDecl = service.references(SHADOW_PROGRAM, 2, 7, false);
    assert.equal(withoutDecl.length, 2);
    // Every reference is the same symbol as a rename would cover.
    const rename = service.rename(SHADOW_PROGRAM, 2, 7, "z");
    assert.ok(rename !== undefined && "edits" in rename);
    assert.deepEqual(refs, rename.edits.map((edit) => ({ start: edit.start, end: edit.end })));
  });

  it("never counts a shadowing inner binding", () => {
    const refs = service.references(SHADOW_PROGRAM, 5, 5); // the shadow
    assert.equal(refs.length, 2);
    const outer = service.references(SHADOW_PROGRAM, 2, 7);
    for (const ref of refs) {
      assert.ok(!outer.some((o) => o.start === ref.start), "the shadow is not a reference of the outer binding");
    }
  });
});

describe("createLanguageService format", () => {
  const service = createLanguageService(api);

  it("formats a messy program exactly like the compiler's formatter", () => {
    const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
    const formatted = service.format(messy);
    assert.ok(formatted !== undefined);
    assert.equal(formatted, api.format(messy));
    assert.equal(formatted, "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n");
    // Already-formatted input comes back unchanged.
    assert.equal(service.format(formatted), formatted);
  });

  it("keeps comments where they belong", () => {
    const commented = [
      "fn main() -> i32 {",
      "  // own line",
      "  let x = 1; // trailing",
      "  x",
      "}",
      "",
    ].join("\n");
    const formatted = service.format(commented);
    assert.ok(formatted !== undefined);
    assert.match(formatted, /\/\/ own line/);
    assert.match(formatted, /\/\/ trailing/);
  });

  it("refuses a program an unplaceable comment would break, and unparseable input", () => {
    assert.equal(service.format("fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n"), undefined);
    assert.equal(service.format("fn f( { return 1; }\n"), undefined);
    assert.equal(service.format(""), "");
  });
});

describe("createLanguageService documentHighlights", () => {
  const service = createLanguageService(api);
  const PROGRAM = [
    "fn main() -> i32 {",
    "  let mut total = 0;",
    "  total += 1;",
    "  total",
    "}",
    "",
  ].join("\n");

  it("marks let bindings and assignment targets as writes and uses as reads", () => {
    const decl = PROGRAM.indexOf("total");
    const target = PROGRAM.indexOf("total += 1;"); // the `+=` target `total`
    const use = PROGRAM.lastIndexOf("total");
    // Caret on the target's name in the 1-based line 3.
    const highlights = service.documentHighlights(PROGRAM, 3, target - PROGRAM.lastIndexOf("\n", target));
    assert.deepEqual(highlights, [
      { start: decl, end: decl + "total".length, kind: "write" },
      { start: target, end: target + "total".length, kind: "write" },
      { start: use, end: use + "total".length, kind: "read" },
    ]);
  });

  it("marks a declaration name with no uses as text and answers nothing off-symbol", () => {
    // `main` is declared but never used: its name carries no access kind.
    const highlights = service.documentHighlights(PROGRAM, 1, 5); // the `main` name
    assert.deepEqual(highlights, [
      { start: PROGRAM.indexOf("main"), end: PROGRAM.indexOf("main") + "main".length, kind: "text" },
    ]);

    // A keyword, a blank line: nothing to highlight.
    assert.deepEqual(service.documentHighlights(PROGRAM, 2, 3), []);
    assert.deepEqual(service.documentHighlights(PROGRAM, 5, 1), []);
    assert.deepEqual(service.documentHighlights("", 1, 1), []);
  });
});

describe("createLanguageService receiver methods", () => {
  const service = createLanguageService(api);
  const PROGRAM = [
    "struct Counter {",
    "  n: i32,",
    "}",
    "",
    "impl Counter {",
    "  fn bump(self) -> i32 {",
    "    self.n + 1",
    "  }",
    "}",
    "",
    "enum Color {",
    "  Red,",
    "}",
    "",
    "impl Color {",
    "  fn mix(self, other: Color) -> Color {",
    "    other",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let c = Counter { n: 1 };",
    "  let d = c.bump();",
    "  let col: Color = Color.Red;",
    "  let m = col.mix(col);",
    "  let s = \"abc\";",
    "  let sl = s.len();",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    "  0",
    "}",
    "",
  ].join("\n");

  /** The caret column (1-based) just past a member-access dot on `line`. */
  const afterDot = (line: number, receiver: string): number => {
    const text = PROGRAM.split("\n")[line - 1]!;
    return text.indexOf(receiver + ".") + receiver.length + 2;
  };

  it("offers struct fields and impl methods after a dot, self omitted", () => {
    const line = 23; // `  let d = c.bump();`
    const items = service.completions(PROGRAM, line, afterDot(line, "c"));
    assert.deepEqual(items.map((item) => item.label), ["n", "bump"]);
    assert.equal(items[0]!.kind, "field");
    assert.equal(items[1]!.kind, "method");
    assert.equal(items[1]!.detail, "fn bump() -> i32");
  });

  it("offers builtin methods with the receiver's concrete type arguments", () => {
    const stringLine = 27; // `  let sl = s.len();`
    const stringItems = service.completions(PROGRAM, stringLine, afterDot(stringLine, "s"));
    // The byte surface (byteLen/byteAt/sliceBytes/charIndexAt — the
    // constant-time character access landing's method-table rows) rides the
    // original five in the registry's own order.
    assert.deepEqual(stringItems.map((item) => item.label), [
      "len",
      "byteLen",
      "chars",
      "charAt",
      "charsCount",
      "byteAt",
      "sliceBytes",
      "charIndexAt",
      "intoBytes",
    ]);
    assert.equal(stringItems[0]!.kind, "method");
    assert.equal(stringItems[0]!.detail, "fn len() -> i32");
    assert.equal(stringItems[2]!.detail, "fn chars() -> Array[char]");
    assert.equal(stringItems[4]!.detail, "fn charsCount() -> i32");
    assert.equal(stringItems[5]!.detail, "fn byteAt(index: i32) -> byte");
    assert.equal(stringItems[8]!.detail, "fn intoBytes() -> Bytes");

    const arrayLine = 29; // `  a.push(1);`
    const arrayItems = service.completions(PROGRAM, arrayLine, afterDot(arrayLine, "a"));
    // The stditer lane's method surface (insert/removeAt/contains/indexOf/
    // first/last/clear/truncate) rides Array[T] beside the original six.
    assert.deepEqual(arrayItems.map((item) => item.label), [
      "push",
      "pop",
      "get",
      "getUnchecked",
      "set",
      "setUnchecked",
      "insert",
      "removeAt",
      "contains",
      "indexOf",
      "first",
      "last",
      "clear",
      "truncate",
      "len",
    ]);
    assert.equal(arrayItems[0]!.detail, "fn push(value: i32) -> unit");
    assert.equal(arrayItems[1]!.detail, "fn pop() -> i32");
    assert.equal(arrayItems[3]!.detail, "fn getUnchecked(index: i32) -> i32");
    assert.equal(arrayItems[5]!.detail, "fn setUnchecked(index: i32, value: i32) -> unit");
  });

  it("offers enum impl methods after a dot and the variants after '.'", () => {
    const mixLine = 25; // `  let m = col.mix(col);`
    const items = service.completions(PROGRAM, mixLine, afterDot(mixLine, "col"));
    assert.deepEqual(items.map((item) => item.label), ["mix"]);
    assert.equal(items[0]!.kind, "method");
    assert.equal(items[0]!.detail, "fn mix(other: Color) -> Color");

    const variantLine = 24; // `  let col: Color = Color.Red;`
    // The caret sits right after the `.`, as if the variant were mid-typing.
    const variants = service.completions(
      PROGRAM,
      variantLine,
      PROGRAM.split("\n")[23]!.indexOf("Color.") + 7,
    );
    assert.deepEqual(variants.map((item) => item.label), ["Red"]);
    assert.equal(variants[0]!.kind, "enumMember");
  });

  it("offers no method completions when the receiver's type is unknown", () => {
    // The caret right after the dot: `nope.` resolves to no receiver, so the
    // general completions answer — no fields, no methods.
    const items = service.completions("fn main() -> i32 {\n  let x = nope.\n  0\n}\n", 2, 16);
    assert.ok(items.some((item) => item.kind === "keyword"));
    assert.ok(!items.some((item) => item.kind === "method"));
    assert.ok(!items.some((item) => item.kind === "field"));
  });
});

describe("createLanguageService constructor sugar and literals", () => {
  const service = createLanguageService(api);

  it("offers the constructor sugar after a builtin collection type's dot", () => {
    const source = "fn main() -> i32 {\n  let m: Map[string, i32] = Map.\n  0\n}";
    const items = service.completions(source, 2, source.split("\n")[1]!.length + 1);
    assert.deepEqual(items.map((item) => item.label), ["new()", "new(capacity)"]);
    assert.equal(items[0]!.kind, "constructor");
    assert.equal(items[0]!.detail, "Map.new() -> Map[K, V]");
    assert.equal(items[0]!.snippet, "new()$0", "the receiver is typed; the snippet spells the rest");
    assert.equal(items[1]!.snippet, "new(${1:capacity})$0");
    assert.equal(
      items[1]!.detail,
      "Map.new(capacity: i32) -> Map[K, V] — pre-sizes the table for the entries to come (a hint, not a length)",
    );

    const bytes = service.completions(
      "fn main() -> i32 {\n  let b: Bytes = Bytes.\n  0\n}",
      2,
      "  let b: Bytes = Bytes.".length + 1,
    );
    // The two-argument fill constructor rides beside the zero- and
    // one-argument forms.
    assert.deepEqual(bytes.map((item) => item.label), ["new()", "new(capacity)", "new(count, fill)"]);
    assert.equal(bytes[1]!.snippet, "new(${1:capacity})$0");
    assert.equal(bytes[1]!.detail, "Bytes.new(capacity: i32) -> Bytes — preallocates room for capacity appends");
    assert.equal(bytes[2]!.snippet, "new(${1:count}, ${2:fill})$0");
  });

  it("a local binding shadowing the type name keeps its meaning", () => {
    const source = "fn main() -> i32 {\n  let Map = 7;\n  Map.\n  0\n}";
    const items = service.completions(source, 3, 7); // caret after the `Map.` of `Map.`
    assert.ok(!items.some((item) => item.kind === "constructor"), "no sugar for a shadowed receiver");
    assert.ok(items.some((item) => item.label === "checked_add"), "the i32 receiver's methods");
  });

  it("a collection type in a value position expands into its constructor, with the literal templates beside it", () => {
    const items = service.completions("fn main() -> i32 {\n  let m = \n  0\n}", 2, 11);
    const map = items.find((item) => item.label === "Map");
    assert.equal(map?.snippet, "Map.new()$0");
    const mapLiteral = items.find((item) => item.label === "map literal");
    assert.ok(mapLiteral !== undefined, "the map literal template is offered");
    assert.equal(mapLiteral.kind, "snippet");
    assert.equal(mapLiteral.snippet, "{ $1: $2 }$0");
    const setLiteral = items.find((item) => item.label === "set literal");
    assert.equal(setLiteral?.snippet, "{ $1, }$0", "the trailing comma keeps one element a set");
    // Templates sit below the keywords, at the type rank.
    const labels = items.map((item) => item.label);
    assert.ok(labels.indexOf("map literal") > labels.indexOf("match"));
  });
});

describe("createLanguageService deferred initialization", () => {
  const service = createLanguageService(api);

  it("hover states the exact assigned-state: unassigned at the declaration and the erroring read, assigned after the initializing assignment", () => {
    const source = "fn main() -> i32 {\n  let x: Map[string, i32];\n  x\n}";
    const decl = service.hover(source, 2, 7); // on the `x` of `let x:`
    assert.equal(decl?.contents.split("\n")[0], "let x: Map[string, i32]");
    assert.match(decl!.contents, /starts unassigned/);
    const use = service.hover(source, 3, 3); // on the read of `x`
    assert.match(use!.contents, /not assigned here/, "the read is the checker's use-before-assignment error");

    const assigned = "fn main() -> i32 {\n  let x: Map[string, i32];\n  x = {};\n  x\n}";
    const afterAssign = service.hover(assigned, 4, 3);
    assert.equal(afterAssign?.contents.split("\n")[0], "let x: Map[string, i32]");
    assert.match(afterAssign!.contents, /assigned here/, "the flow query proves the assignment ran on every path");
    assert.doesNotMatch(afterAssign!.contents, /not assigned here/);
  });

  it("a deferred binding completes like any local, with its annotated type", () => {
    const source = "fn main() -> i32 {\n  let x: Map[string, i32];\n  x\n}";
    const items = service.completions(source, 3, 3);
    const x = items.find((item) => item.label === "x");
    assert.equal(x?.kind, "variable");
    assert.equal(x?.detail, "Map[string, i32]");
  });

  it("the literal diagnostics reach the service with the entry parts' positions", () => {
    const source = 'fn main() -> i32 {\n  let m: Map[string, i32] = { 1: "a", "b": 2 };\n  0\n}';
    const diagnostics = service.diagnostics(source);
    const keyError = diagnostics.find((d) => d.message.includes("map literal key"));
    assert.ok(keyError !== undefined, `the key error publishes: ${diagnostics.map((d) => d.message).join(" | ")}`);
    assert.equal(keyError.line, 2, "1-based: the literal's line");
    assert.equal(source.slice(keyError.start, keyError.end), "1", "the error underlines the offending key");
  });
});
