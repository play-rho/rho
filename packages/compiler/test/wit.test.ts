/**
 * The component face's WIT world generator: the exact world text a real
 * compiled module renders (scalars, strings, bytes, the typed arrays,
 * records, enums, variants with payloads, options, results with unit arms,
 * tuples, maps, sets, the exported types' own records, docs, the defaults'
 * `option` spellings), the naming laws (kebab boundaries, keyword and
 * spelling refusals, collisions between functions and types, suffixed
 * dedup), the omissions with the kind named, and the byte law (two reads
 * of one module, one text).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  generateWit,
  toWitName,
  isWitName,
  WIT_KEYWORDS,
} from "../src/index.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source: string): Uint8Array {
  const result = compile(source, {});
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/** Compile `source` for the component face, failing loudly on anything else. */
function compileComponent(source: string): Uint8Array {
  const result = compile(source, { build: { component: true } });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/** Generate with the fixed ids the tests read, failing on a missing section. */
function witOf(
  source: string,
  opts?: { docs?: ReadonlyMap<string, string>; component?: boolean },
) {
  const wasm =
    opts?.component === true ? compileComponent(source) : compileOk(source);
  const generated = generateWit(wasm, {
    packageId: "test:mod@1.2.0",
    worldName: "mod",
    interfaceName: "api",
    ...(opts?.docs !== undefined ? { docs: opts.docs } : {}),
  });
  assert.ok(generated, "expected a generated world");
  return generated;
}

describe("toWitName", () => {
  it("spells camelCase boundaries, underscores and acronym runs", () => {
    assert.equal(toWitName("readLine"), "read-line");
    assert.equal(toWitName("ImageSlice"), "image-slice");
    assert.equal(toWitName("HTTPServer"), "http-server");
    assert.equal(toWitName("image_slice"), "image-slice");
    assert.equal(toWitName("foo__bar"), "foo-bar");
    assert.equal(toWitName("a1B"), "a1-b");
    assert.equal(toWitName("FOO"), "foo");
    assert.equal(toWitName("x"), "x");
  });

  it("rides a `-` through as the kebab fixed point the component face re-spells", () => {
    // The component face's world walk feeds this function the ALREADY-kebab
    // name its own core exports carry (`pkg/api#live-count` unwraps to
    // `live-count`), so an existing kebab spelling must survive whole —
    // collapsing runs and trimming the edges, exactly as the contract
    // spells. A rho identifier never carries `-`, so no source-named item
    // spells differently for the pass-through.
    assert.equal(toWitName("live-count"), "live-count");
    assert.equal(toWitName("a--b"), "a-b");
    assert.equal(toWitName("-x-"), "x");
    assert.equal(toWitName("-"), "");
  });

  it("spells nothing for names that cannot spell", () => {
    assert.equal(toWitName(""), "");
    assert.equal(toWitName("___"), "");
  });

  it("answers isWitName for non-empty non-keyword spellings", () => {
    assert.equal(isWitName("read-line"), true);
    assert.equal(isWitName(""), false);
    assert.equal(isWitName("list"), false);
  });

  it("carries the exact keyword set the WIT parser refuses", () => {
    for (const word of [
      "use",
      "world",
      "interface",
      "record",
      "func",
      "variant",
      "enum",
      "tuple",
      "list",
      "option",
      "result",
      "string",
      "char",
      "bool",
      "s32",
      "u8",
      "f64",
      "future",
      "stream",
      "async",
      "borrow",
      "constructor",
      "export",
      "as",
    ]) {
      assert.equal(WIT_KEYWORDS.has(word), true, `${word} must be a keyword`);
    }
    assert.equal(WIT_KEYWORDS.has("self"), false);
    assert.equal(WIT_KEYWORDS.has("unit"), false);
  });
});

describe("generateWit — the world text", () => {
  it("renders scalars, a string round trip and the fixed frame", () => {
    const generated = witOf(
      "/// Adds one.\npub fn add(a: i32, b: i32) -> i32 { a + b }\n/// Greets.\npub fn greet(name: string) -> string { name }\n",
      {
        docs: new Map([
          ["add", "Adds one."],
          ["greet", "Greets."],
        ]),
      },
    );
    assert.equal(
      generated.text,
      [
        "package test:mod@1.2.0;",
        "",
        "interface api {",
        "",
        "  /// Adds one.",
        "  add: func(a: s32, b: s32) -> s32;",
        "",
        "  /// Greets.",
        "  greet: func(name: string) -> string;",
        "}",
        "",
        "world mod {",
        "  export api;",
        "}",
        "",
      ].join("\n"),
    );
    assert.deepEqual(generated.functions, ["add", "greet"]);
    assert.deepEqual(generated.omitted, []);
  });

  it("maps every scalar onto its WIT spelling", () => {
    const generated = witOf(
      "pub fn wide(a: i64, b: u64, c: f32, d: f64, e: byte, f: bool, g: char, h: u16, i: i8, j: i16, k: u32) -> i64 { a }\n",
    );
    assert.match(
      generated.text,
      /wide: func\(a: s64, b: u64, c: f32, d: f64, e: u8, f: bool, g: char, h: u16, i: s8, j: s16, k: u32\) -> s64;/,
    );
  });

  it("spells bytes and the typed arrays as lists", () => {
    const generated = witOf(
      [
        "pub fn b(bs: Bytes) -> Bytes { bs }",
        "pub fn i(xs: Array[i32]) -> Array[i32] { xs }",
        "pub fn c(cs: Array[char], ss: Array[string]) -> Array[bool] { let out: Array[bool] = [true, false]; out }",
      ].join("\n"),
    );
    assert.match(generated.text, /b: func\(bs: list<u8>\) -> list<u8>;/);
    assert.match(generated.text, /i: func\(xs: list<s32>\) -> list<s32>;/);
    assert.match(
      generated.text,
      /c: func\(cs: list<char>, ss: list<string>\) -> list<bool>;/,
    );
  });

  it("renders a struct as a record and a boxed enum as a variant", () => {
    const generated = witOf(
      [
        "/// A point.",
        "pub struct Point {",
        "  x: f64,",
        "  y: f64,",
        "}",
        "/// A shape.",
        "pub enum Kind {",
        "  Dot,",
        "  Ring(f64),",
        "  Named(string),",
        "}",
        "pub fn take(p: Point) -> Kind { Kind.Dot }",
      ].join("\n"),
      {
        docs: new Map([
          ["Point", "A point."],
          ["Kind", "A shape."],
        ]),
      },
    );
    assert.match(
      generated.text,
      /  \/\/\/ A point\.\n  record point \{\n    x: f64,\n    y: f64,\n  \}/,
    );
    assert.match(
      generated.text,
      /  \/\/\/ A shape\.\n  variant kind \{\n    dot,\n    ring\(f64\),\n    named\(string\),\n  \}/,
    );
    assert.match(generated.text, /take: func\(p: point\) -> kind;/);
    assert.deepEqual(generated.omitted, []);
  });

  it("renders a payload enum as a variant, several payloads spelling their tuple", () => {
    const generated = witOf(
      [
        "pub enum Shape {",
        "  Dot,",
        "  Circle(f64),",
        "  Labeled(string, i32),",
        "  Tagged(string),",
        "}",
        "pub fn make() -> Shape { Shape.Dot }",
      ].join("\n"),
    );
    assert.match(
      generated.text,
      /  variant shape \{\n    dot,\n    circle\(f64\),\n    labeled\(tuple<string, s32>\),\n    tagged\(string\),\n  \}/,
    );
  });

  it("spells options, results with unit arms and tuples, refuses maps and sets by kind", () => {
    const generated = witOf(
      [
        "pub fn o(x: Option[string]) -> Option[string] { x }",
        "pub fn r(x: i32) -> Result[i32, string] { Result.Ok(x) }",
        'pub fn u(x: i32) -> Result[unit, string] { Result.Err("e") }',
        "pub fn t(v: (i32, string)) -> (string, f64) { (v.1, 1.0) }",
        "pub fn m(mm: Map[string, i32]) -> i32 { 0 }",
        "pub fn s(ss: Set[i32]) -> i32 { 0 }",
      ].join("\n"),
      { component: true },
    );
    assert.match(
      generated.text,
      /o: func\(x: option<string>\) -> option<string>;/,
    );
    assert.match(generated.text, /r: func\(x: s32\) -> result<s32, string>;/);
    assert.match(generated.text, /u: func\(x: s32\) -> result<_, string>;/);
    assert.match(
      generated.text,
      /t: func\(v: tuple<s32, string>\) -> tuple<string, f64>;/,
    );
    // The 0.1.0 adapter set refuses maps and sets with the kind named (the
    // pair-list mapping is the documented lift wave's spelling — pinned
    // below through the reached struct's own field).
    assert.deepEqual(
      generated.omitted.filter((o) => o.name === "m" || o.name === "s"),
      [
        { name: "m", kind: "map" },
        { name: "s", kind: "set" },
      ],
    );
  });

  it("refuses an export whose struct carries a map field, naming the kind", () => {
    const generated = witOf(
      [
        "pub struct Bag { counts: Map[string, i32] }",
        "pub fn b(bg: Bag) -> i32 { 0 }",
      ].join("\n"),
      { component: true },
    );
    // The 0.1.0 face refuses the export with the kind named; the world
    // carries no function for it (a refused export's orphan record would
    // serve nothing).
    assert.deepEqual(
      generated.omitted.filter((o) => o.name === "b"),
      [{ name: "b", kind: "map" }],
    );
    assert.equal(generated.functions.length, 0);
  });

  it("spells a defaulted parameter as an option", () => {
    const generated = witOf(
      "pub fn scale(v: i32, times: i32 = 2) -> i32 { v * times }\n",
    );
    assert.match(
      generated.text,
      /scale: func\(v: s32, times: option<s32>\) -> s32;/,
    );
  });

  it("registers a reached composite once and reuses its item", () => {
    const generated = witOf(
      [
        "pub struct P { x: i32 }",
        "pub fn a(p: P) -> P { p }",
        "pub fn b(ps: Array[P]) -> i32 { let mut n = 0; for q in ps { n += q.x; } n }",
      ].join("\n"),
    );
    assert.equal(generated.text.match(/record p \{/g)?.length, 1);
    assert.match(generated.text, /a: func\(p: p\) -> p;/);
    assert.match(generated.text, /b: func\(ps: list<p>\) -> s32;/);
  });

  it("keeps the module's plumbing out of the world", () => {
    const generated = witOf("pub fn f() -> i32 { 7 }\n");
    assert.deepEqual(generated.functions, ["f"]);
    assert.equal(generated.text.includes("rho_abi"), false);
    assert.equal(generated.text.includes("main"), false);
    assert.equal(generated.text.includes("_start"), false);
  });

  it("returns undefined for a module without a section", () => {
    const empty = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    assert.equal(
      generateWit(empty, {
        packageId: "t:m@1.0.0",
        worldName: "m",
        interfaceName: "api",
      }),
      undefined,
    );
  });
});

describe("generateWit — the naming laws", () => {
  it("keeps a camelCase export on the component face's world: the core export's kebab unwraps to itself", () => {
    // The CLI's component build spells every lifted export as the full
    // component core name (`pkg/api#kebab`); the world walk unwraps the row
    // and re-spells it. A camelCase name's kebab spelling must survive that
    // re-spelling — the world keeps the function, the embed lifts it, and a
    // host calls it by the same name the interface spells.
    const result = compile("pub fn liveCount() -> i32 {\n  7\n}\n", {
      build: {
        component: true,
        componentPackageId: "acme:demo@1.0.0",
        componentInterface: "api",
      },
    });
    assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
    const generated = generateWit(result.wasm!, {
      packageId: "acme:demo@1.0.0",
      worldName: "demo",
      interfaceName: "api",
    });
    assert.ok(generated);
    assert.deepEqual(generated.omitted, [], `nothing omitted: ${JSON.stringify(generated.omitted)}`);
    assert.deepEqual(generated.functions, ["live-count"]);
    assert.match(generated.text, /live-count: func\(\) -> s32;/);
  });

  it("refuses a function name that lands on a WIT keyword", () => {
    const generated = witOf(
      "pub fn list() -> i32 { 1 }\npub fn ok() -> i32 { 2 }\n",
    );
    assert.deepEqual(generated.omitted, [
      { name: "list", kind: "name is a WIT keyword" },
    ]);
    assert.deepEqual(generated.functions, ["ok"]);
    assert.equal(generated.text.includes("list:"), false);
  });

  it("refuses a type name that lands on a WIT keyword, with the export omitted beside it", () => {
    const generated = witOf(
      "pub struct List { n: i32 }\npub fn take(l: List) -> i32 { l.n }\n",
    );
    assert.ok(
      generated.omitted.some(
        (o) => o.name === "List" && o.kind === "name is a WIT keyword",
      ),
    );
    assert.deepEqual(generated.functions, []);
  });

  it("refuses two functions landing on one kebab spelling", () => {
    const generated = witOf(
      "pub fn readLine() -> i32 { 1 }\npub fn read_line() -> i32 { 2 }\n",
    );
    assert.equal(
      generated.functions.filter((f) => f === "read-line").length,
      1,
    );
    assert.ok(
      generated.omitted.some(
        (o) => o.name === "read-line" && o.kind === "names collide",
      ),
    );
  });

  it("refuses a function and a type landing on one spelling", () => {
    const generated = witOf(
      "#[export]\npub struct widget { n: i32 }\n#[export]\npub fn widget() -> i32 { 1 }\n",
    );
    assert.ok(
      generated.omitted.some(
        (o) => o.name === "widget" && o.kind === "names collide",
      ),
    );
    assert.equal(generated.functions.length, 0);
    assert.match(generated.text, /record widget \{/);
  });

  it("refuses a field name that lands on a keyword, naming the path", () => {
    const generated = witOf(
      "pub struct P { list: i32 }\npub fn take(p: P) -> i32 { p.list }\n",
    );
    assert.ok(
      generated.omitted.some(
        (o) => o.name === "p.list" && o.kind === "field name",
      ),
    );
    assert.deepEqual(generated.functions, []);
  });

  it("refuses two fields landing on one spelling", () => {
    const generated = witOf(
      "pub struct P { aB: i32, a_b: i32 }\npub fn take(p: P) -> i32 { p.aB }\n",
    );
    assert.ok(generated.omitted.some((o) => o.kind === "field names collide"));
  });

  it("spells a unit-ok result with the bare ok arm on the component face", () => {
    const generated = witOf(
      'pub fn u(x: i32) -> Result[unit, string] { Result.Err("e") }\n',
      {
        component: true,
      },
    );
    assert.match(generated.text, /u: func\(x: s32\) -> result<_, string>;/);
  });

  it("keeps the throw-face law on the plain build: a unit-ok Result records no row", () => {
    const generated = witOf(
      'pub fn u(x: i32) -> Result[unit, string] { Result.Err("e") }\n',
    );
    assert.match(generated.text, /u: func\(x: s32\);/);
  });
});

describe("generateWit — the byte law and the whole surface", () => {
  it("answers the same text twice on one module", () => {
    const wasm = compileOk(
      [
        "pub struct P { x: i32, y: string }",
        "pub enum E { A, B(i32), C(string) }",
        "/// Docs ride.",
        'pub fn a(p: P, e: E) -> Result[P, string] { Result.Err("x") }',
        "pub fn b(x: Option[string]) -> Array[P] { let out: Array[P] = []; out }",
      ].join("\n"),
    );
    const opts = {
      packageId: "test:mod@1.2.0",
      worldName: "mod",
      interfaceName: "api",
    };
    const first = generateWit(wasm, opts);
    const second = generateWit(wasm, opts);
    assert.ok(first && second);
    assert.equal(first.text, second.text);
    assert.deepEqual(first.omitted, second.omitted);
  });

  it("renders a whole-surface world that the section's export order shapes", () => {
    const generated = witOf(
      [
        "pub struct Value {",
        "  name: string,",
        "  amount: i64,",
        "  tags: Array[string],",
        "}",
        "pub enum Status {",
        "  Idle,",
        "  Busy(u32),",
        "  Failed(string),",
        "}",
        "pub fn put(v: Value) -> Status { Status.Idle }",
        "pub fn get(name: string) -> Option[Value] { Option.None }",
        "pub fn scan(prefix: string, limit: u32 = 10) -> Array[Value] { let out: Array[Value] = []; out }",
      ].join("\n"),
    );
    // The order: the types in the section's own order, then the functions.
    const valueAt = generated.text.indexOf("record value {");
    const statusAt = generated.text.indexOf("variant status {");
    const putAt = generated.text.indexOf("put: func(");
    assert.ok(valueAt >= 0 && statusAt > valueAt && putAt > statusAt);
    assert.match(generated.text, /put: func\(v: value\) -> status;/);
    assert.match(generated.text, /get: func\(name: string\) -> option<value>;/);
    assert.match(
      generated.text,
      /scan: func\(prefix: string, limit: option<u32>\) -> list<value>;/,
    );
    assert.match(
      generated.text,
      /  record value \{\n    name: string,\n    amount: s64,\n    tags: list<string>,\n  \}/,
    );
  });
});
