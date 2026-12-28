import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type Hover,
  type LspPosition,
} from "../src/handlers.js";

/**
 * Hover fixtures, one per context kind. Each fixture opens a document and
 * pins the hover's exact rendered text — the words the panel shows — so a
 * rewording of any hover branch fails loudly here. The multi-file block
 * drives the project tables (imported-module segments, qualified items and
 * variants); the single-file block drives every declaration-name, type
 * position, pattern, struct-literal and broken-document fallback branch.
 */

interface Harness {
  open(uri: string, text: string): void;
  diagnostics(uri: string): Array<{ message: string; range: { start: { line: number } } }>;
  hover(uri: string, position: LspPosition): Hover | null;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: any }> = [];
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  let nextId = 1;
  const call = (method: string, params?: unknown): any => {
    const resp = server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    );
    return resp?.result;
  };
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    diagnostics(uri) {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics" && n.params.uri === uri) {
          return n.params.diagnostics;
        }
      }
      return [];
    },
    hover(uri, position) {
      return call("textDocument/hover", { textDocument: { uri }, position }) ?? null;
    },
  };
}

/** The position of `needle`'s first occurrence at or after `from`. */
function positionOf(source: string, needle: string, from?: string): LspPosition {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** The text inside the hover's ```rho fence, without the fence. */
function hoverText(hover: Hover | null, label: string): string {
  assert.ok(hover !== null, `expected a hover for ${label}`);
  const fence = /```rho\r?\n([^]*?)\r?\n```/.exec(hover.contents.value);
  assert.ok(fence !== null, `hover has no rho fence for ${label}: ${hover.contents.value}`);
  return fence[1]!;
}

const URI = "file:///workspace/kinds.rho";

describe("LSP hover: one fixture per context kind", () => {
  const h = createHarness();
  const SOURCE = [
    "struct Point {",
    "  x: i32,",
    "  label: string,",
    "}",
    "",
    "enum Color {",
    "  Red,",
    "  Green(i32, string),",
    "}",
    "",
    "trait Shape {",
    "  fn area(self) -> i32;",
    "}",
    "",
    "fn describe(p: Point) -> Point {",
    "  return p;",
    "}",
    "",
    "fn main() -> i32 {",
    "  let v: Point = Point { x: 1, label: \"a\" };",
    "  let c: Color = Color.Red;",
    "  let e = Color.Green(7, \"b\");",
    "  let n = match e {",
    "    Red => 0,",
    "    Green(k, s) => k + s.len() as i32,",
    "  };",
    "  let f: f64 = 2.0;",
    "  let r = f.sqrt();",
    "  let q = match c {",
    "    Color.Red => 1,",
    "    Color.Green(k, s) => k + s.len() as i32,",
    "  };",
    "  return v.x + n + q + r as i32;",
    "}",
  ].join("\n");
  h.open(URI, SOURCE);

  const hoverAt = (needle: string, from?: string): string =>
    hoverText(h.hover(URI, positionOf(SOURCE, needle, from)), needle);

  it("a declaration name shows the struct with its checker-resolved fields", () => {
    assert.equal(hoverAt("Point {", "struct "), "struct Point {\n  x: i32,\n  label: string,\n}");
  });

  it("a field declaration names the field with its type", () => {
    assert.equal(hoverAt("label: string,", "  x: i32,"), "(field) Point.label: string");
  });

  it("an enum declaration lists every variant with its payloads", () => {
    assert.equal(hoverAt("Color {", "enum "), "enum Color {\n  Red,\n  Green(i32, string),\n}");
  });

  it("a variant declaration shows the enum-qualified constructor", () => {
    assert.equal(hoverAt("Green(i32, string),", "  Red,"), "Color.Green(i32, string)");
  });

  it("a trait declaration shows the one-line trait signature", () => {
    assert.equal(hoverAt("Shape {", "trait "), "trait Shape { fn area(self) -> i32; }");
  });

  it("a type position resolves the struct through the annotation", () => {
    assert.equal(hoverAt("Point = Point", "let v: "), "struct Point {\n  x: i32,\n  label: string,\n}");
    assert.equal(hoverAt("Point {", ") -> "), "struct Point {\n  x: i32,\n  label: string,\n}");
  });

  it("a type position resolves an enum the same way", () => {
    assert.equal(hoverAt("Color = Color", "let c: "), "enum Color {\n  Red,\n  Green(i32, string),\n}");
  });

  it("a struct literal's name and fields carry the same facts", () => {
    assert.equal(hoverAt("Point { x: 1", "= Point "), "struct Point {\n  x: i32,\n  label: string,\n}");
    assert.equal(hoverAt("label: \"a\"", "let v: "), "(field) Point.label: string");
  });

  it("a bare variant pattern names the constructor with its payload types", () => {
    assert.equal(hoverAt("Green(k, s)", "    Red => 0,"), "Color.Green(i32, string)");
  });

  it("the enum name of a qualified pattern shows the enum declaration", () => {
    assert.equal(hoverAt("Color.Green(k, s)", "    Color.Red => 1,"), "enum Color {\n  Red,\n  Green(i32, string),\n}");
  });

  it("a float method hover spells the receiver's own type", () => {
    assert.equal(hoverAt("sqrt()", "let r = f."), "fn sqrt() -> f64");
  });

  it("a float method on the other float width picks that width's surface", () => {
    // A second document: the f32 receiver's hover names f32, not f64.
    const uri32 = "file:///workspace/kinds-f32.rho";
    const src32 = [
      "fn main() -> i32 {",
      "  let y: f32 = 1.5;",
      "  let s = y.abs();",
      "  0",
      "}",
    ].join("\n");
    h.open(uri32, src32);
    assert.equal(hoverText(h.hover(uri32, positionOf(src32, "abs()", "let s = y.")), "abs()"), "fn abs() -> f32");
  });

  it("a name that resolves to nothing hovers null, both in a path and after a dot", () => {
    const uriNull = "file:///workspace/kinds-null.rho";
    const srcNull = [
      "fn main() -> i32 {",
      "  let n = 3;",
      "  let x = Vanilla;",
      "  let z = n.sqrt();",
      "  0",
      "}",
    ].join("\n");
    h.open(uriNull, srcNull);
    assert.equal(h.hover(uriNull, positionOf(srcNull, "Vanilla;", "let x = ")), null);
    assert.equal(h.hover(uriNull, positionOf(srcNull, "sqrt()", "let z = n.")), null);
  });
});

describe("LSP hover: a mut method's signature carries `mut self`", () => {
  const h = createHarness();
  const SOURCE = [
    "struct Counter {",
    "  n: i32,",
    "}",
    "",
    "impl Counter {",
    "  fn bump(mut self) {",
    "    self.n = self.n + 1;",
    "  }",
    "  fn peek(self) -> i32 {",
    "    return self.n;",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut c = Counter { n: 0 };",
    "  c.bump();",
    "  return c.peek();",
    "}",
  ].join("\n");
  const uri = "file:///workspace/mutself-hover.rho";
  h.open(uri, SOURCE);

  const hoverAt = (needle: string, from?: string): string =>
    hoverText(h.hover(uri, positionOf(SOURCE, needle, from)), needle);

  // The checker-resolved spelling carries the modifier on both the
  // declaration and its call sites; the immutable twin stays bare.
  it("hovering the declaration name prints the `mut self` receiver", () => {
    const text = hoverAt("bump(mut self)", "fn ");
    assert.ok(text.includes("mut self"), `the mut hover lost the modifier: ${text}`);
  });

  it("hovering the call site resolves the receiver as `mut self: <Type>`", () => {
    const text = hoverAt("bump();", "c.");
    assert.ok(
      text.includes("mut self: Counter"),
      `the resolved hover lost the mut twin: ${text}`,
    );
  });

  it("the immutable twin keeps the bare `self` spelling", () => {
    const decl = hoverAt("peek(self)", "fn ");
    assert.ok(decl.includes("(self") && !decl.includes("mut self"), `immutable twin drifted: ${decl}`);
    const call = hoverAt("peek();", "c.");
    assert.ok(call.includes("(self") && !call.includes("mut self"), `immutable call drifted: ${call}`);
  });
});

describe("LSP hover: broken documents fall back to the parsed declarations", () => {
  const h = createHarness();
  const BROKEN = [
    "struct Weird {",
    "  f: NotAType,",
    "}",
    "",
    "pub struct Open {",
    "  n: i32,",
    "}",
    "",
    "enum Hue {",
    "  Cold,",
    "  Toned(NotAType),",
    "}",
    "",
    "struct Mystery {",
    "  w: i32,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let f = Weird;",
    "  let o = Open;",
    "  let a = Mystery;",
    "  let b = Hue;",
    "  let c = Cold;",
    "  let d = Mystery { w: 1 };",
    "  let e = Missing { z: 9 };",
    "  0",
    "}",
  ].join("\n");
  const uri = "file:///workspace/broken.rho";
  h.open(uri, BROKEN);
  // The document really is broken: the checker published its errors.
  assert.ok(h.diagnostics(uri).length > 0);

  const hoverAt = (needle: string, from?: string): string =>
    hoverText(h.hover(uri, positionOf(BROKEN, needle, from)), needle);

  it("a struct whose field types never resolved hovers from the AST", () => {
    // `f: NotAType` never resolved, so Weird's checker def is absent and the
    // field shows the raw spelling.
    assert.equal(hoverAt("Weird;", "let f = "), "struct Weird {\n  f: <error>,\n}");
  });

  it("a struct the checker did resolve keeps its resolved field types", () => {
    assert.equal(hoverAt("Mystery { w: 1 }", "let d = "), "struct Mystery {\n  w: i32,\n}");
  });

  it("an enum referenced as a value hovers its declaration", () => {
    assert.equal(hoverAt("Hue;", "let b = "), "enum Hue {\n  Cold,\n  Toned(<error>),\n}");
  });

  it("a bare variant in a value position falls through to the variant table", () => {
    assert.equal(hoverAt("Cold;", "let c = "), "Hue.Cold");
  });

  it("a struct literal of an undeclared struct hovers nothing", () => {
    assert.equal(h.hover(uri, positionOf(BROKEN, "Missing {", "let e = ")), null);
    assert.equal(h.hover(uri, positionOf(BROKEN, "z: 9", "let e = ")), null);
  });

  it("a pub declaration carries the pub prefix", () => {
    assert.equal(hoverAt("Open;", "let o = "), "pub struct Open {\n  n: i32,\n}");
  });
});

describe("LSP hover: the merged project tables", () => {
  const VEC = [
    "pub struct Vec3 {",
    "  a: i32,",
    "  b: i32,",
    "}",
    "",
    "pub enum Color {",
    "  Red,",
    "  Green(i32),",
    "}",
    "",
    "pub fn make(x: i32, y: i32) -> i32 {",
    "  return x + y;",
    "}",
    "",
    "pub fn pick[T](flag: bool, a: T, b: T) -> T {",
    "  let chosen = if flag { a } else { b };",
    "  chosen",
    "}",
  ].join("\n");

  it("hover resolves the module segment, the qualified item and the variant", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-hover-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC);
      const MAIN = [
        "import \"vec\";",
        "",
        "fn main() -> i32 {",
        "  let v: vec.Vec3 = vec.Vec3 { a: 1, b: 2 };",
        "  let e = vec.Color.Red;",
  "  let e2: vec.Color = e;",
        "  let n = vec.make(1, 2);",
              "  let m = match e {",
        "    vec.Color.Red => 1,",
        "    vec.Color.Green(k) => k,",
        "  };",
        "  n + v.a + m",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), MAIN + "\n");
      const uri = pathToFileURL(join(dir, "main.rho")).href;
      h.open(uri, MAIN);
      assert.deepEqual(h.diagnostics(uri), [], "fixture must compile clean");

      const hoverAt = (needle: string, from?: string): string =>
        hoverText(h.hover(uri, positionOf(MAIN, needle, from)), needle);

      // The module segment of a qualified TYPE: names the imported file.
      const moduleHoverRaw = h.hover(uri, positionOf(MAIN, "vec.Vec3 =", "let v: "))!;
      assert.ok(moduleHoverRaw !== null);
      assert.match(moduleHoverRaw.contents.value, /\(module\) vec/);
      assert.match(moduleHoverRaw.contents.value, /imported from ".*vec\.rho"/);

      // The qualified struct: one line naming the item and its fields.
      assert.equal(hoverAt("Vec3 =", "let v: vec."), "(struct) vec.Vec3 { a: i32, b: i32 }");

      // The module segment of a qualified struct literal.
      assert.match(hoverAt("vec.Vec3 {", "= vec."), /\(module\) vec/);

      // A qualified enum in a TYPE position (no variant named): the whole
      // variant list, names only.
      assert.equal(hoverAt("Color = e;", "let e2: vec."), "(enum) vec.Color { Red, Green }");

      // The variant of a qualified value: the constructor text.
      assert.equal(hoverAt("Red;", "let e = vec.Color."), "(variant) vec.Color.Red");

      // The qualified generic function: its full signature.
      assert.equal(
        hoverAt("make(1, 2)", "let n = vec."),
        "(function) fn vec.make(x: i32, y: i32) -> i32",
      );

      // In a pattern: the module segment and the variant both resolve.
      assert.match(hoverAt("vec.Color.Red =>", "    "), /\(module\) vec/);
      assert.equal(hoverAt("Red =>", "    vec.Color."), "(variant) vec.Color.Red");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the import line hovers the module: the module doc above the binding", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-hover-"));
    try {
      // The entry's leading /// run, ended by the first blank line: the
      // module doc. The documented first item keeps its own doc.
      writeFileSync(
        join(dir, "vec.rho"),
        [
          "/// Vec3 and friends: the little geometry unit.",
          "///",
          "/// The second paragraph rides the same doc.",
          "",
          "/// Doubles as the module's first item.",
          "pub fn make(x: i32, y: i32) -> i32 {",
          "  return x + y;",
          "}",
          "",
        ].join("\n"),
      );
      const MAIN = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let n = vec.make(1, 2);",
        "  n",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), MAIN + "\n");
      const uri = pathToFileURL(join(dir, "main.rho")).href;
      h.open(uri, MAIN);
      assert.deepEqual(h.diagnostics(uri), [], "fixture must compile clean");

      // Hover the path string: the module, its doc above the binding.
      const pathHover = h.hover(uri, positionOf(MAIN, '"vec";'))!;
      assert.ok(pathHover !== null, "the import path hovers");
      assert.match(pathHover.contents.value, /\(module\) vec/);
      assert.match(pathHover.contents.value, /imported from "vec"/);
      assert.match(pathHover.contents.value, /Vec3 and friends/);
      assert.match(pathHover.contents.value, /The second paragraph rides the same doc\./);
      assert.ok(!pathHover.contents.value.includes("Doubles as the module's first item"), "the first item's doc is not the module's");

      // The aliased form: hovering the alias hovers the module under the
      // binding the document writes.
      const ALIAS = [
        'import "vec" as v;',
        "",
        "fn main() -> i32 {",
        "  let n = v.make(1, 2);",
        "  n",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "alias.rho"), ALIAS + "\n");
      const aliasUri = pathToFileURL(join(dir, "alias.rho")).href;
      h.open(aliasUri, ALIAS);
      assert.deepEqual(h.diagnostics(aliasUri), [], "alias fixture must compile clean");
      const aliasHover = h.hover(aliasUri, positionOf(ALIAS, "v;"))!;
      assert.ok(aliasHover !== null, "the alias hovers");
      assert.match(aliasHover.contents.value, /\(module\) v/);
      assert.match(aliasHover.contents.value, /Vec3 and friends/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a qualified name the project does not export hovers null", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-hover-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC);
      const MAIN = [
        "import \"vec\";",
        "",
        "fn main() -> i32 {",
        "  let n = vec.make(1, 2);",
        "  n",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), MAIN + "\n");
      const uri = pathToFileURL(join(dir, "main.rho")).href;
      h.open(uri, MAIN);

      // A second document whose project context knows `vec` but names an
      // item `vec` never declared: the qualified lookup misses, and the
      // hover answers null instead of guessing.
      const BROKEN = [
        "import \"vec\";",
        "",
        "fn main() -> i32 {",
        "  let n = vec.absent(1);",
        "  n",
        "}",
      ].join("\n");
      const brokenUri = pathToFileURL(join(dir, "broken.rho")).href;
      writeFileSync(join(dir, "broken.rho"), BROKEN + "\n");
      h.open(brokenUri, BROKEN);
      assert.equal(h.hover(brokenUri, positionOf(BROKEN, "absent(", "let n = vec.")), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("LSP hover: the value modifier prints back on a value struct", () => {
  const h = createHarness();
  const SOURCE = [
    "value struct P {",
    "  x: i32,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut p: P;",
    "  p = P { x: 1 };",
    "  p.x",
    "}",
  ].join("\n");
  const uri = "file:///workspace/value-struct.rho";
  h.open(uri, SOURCE);

  const hoverAt = (needle: string, from?: string): string =>
    hoverText(h.hover(uri, positionOf(SOURCE, needle, from)), needle);

  it("the declaration name carries the value prefix", () => {
    assert.equal(hoverAt("P {", "value "), "value struct P {\n  x: i32,\n}");
  });

  it("a struct literal of a value struct carries the value prefix", () => {
    assert.equal(hoverAt("P { x: 1 }"), "value struct P {\n  x: i32,\n}");
  });

  it("a type annotation through a deferred binding carries the value prefix", () => {
    assert.equal(hoverAt("P;", "let mut p: "), "value struct P {\n  x: i32,\n}");
  });
});

describe("hover: closures and the new fn-value shapes", () => {
  const h = createHarness();
  const SOURCE = [
    "enum E2 {",
    "  A(i32),",
    "}",
    "",
    "fn apply(f: (i32, i32) -> bool, a: i32, b: i32) -> bool {",
    "  return f(a, b);",
    "}",
    "",
    "fn take(f: (i32) -> E2) -> i32 {",
    "  return match f(1) {",
    "    E2.A(x) => x,",
    "  };",
    "}",
    "",
    "fn main() -> i32 {",
    "  let _a = apply(fn(p, q) => p < q, 1, 2);",
    "  let _b = take(E2.A);",
    "  return 0;",
    "}",
  ].join("\n");
  const uri = "file:///workspace/closure-hover.rho";
  h.open(uri, SOURCE);

  const hoverAt = (needle: string, from?: string): string =>
    hoverText(h.hover(uri, positionOf(SOURCE, needle, from)), needle);

  it("a light closure's fn keyword hovers the inference result", () => {
    assert.equal(hoverAt("fn(p, q)"), "(closure) (i32, i32) -> bool");
  });

  it("a variant used as a fn value hovers the constructor's fn type", () => {
    assert.equal(hoverAt("A);", "take("), "(constructor) (i32) -> E2");
  });

  it("a variant pattern and a ctor call keep their variant-signature hover", () => {
    assert.equal(hoverAt("A(x)", "match "), "E2.A(i32)");
  });
});

describe("LSP hover: a doc run renders the doc-text conventions", () => {
  const h = createHarness();
  const SOURCE = [
    "/// Parses a host. The summary stays the summary, whatever sections",
    "/// follow it.",
    "///",
    "/// # Example",
    "///",
    "/// ```rho",
    "/// parse(\"host\");",
    "/// ```",
    "///",
    "/// # Errors",
    "///",
    "/// Never traps: a malformed host is an Err value.",
    "pub fn parseHost(b: Bytes) -> i32 {",
    "  b.len() as i32",
    "}",
    "",
    "struct Cfg {",
    "  /// Retries before give-up. `# not a header` stays prose in a field",
    "  /// doc, and so does a bare ``` fence line outside a run.",
    "  retries: i32,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let c = parseHost(\"x\".intoBytes());",
    "  let cfg = Cfg { retries: c };",
    "  cfg.retries",
    "}",
  ].join("\n");
  const uri = "file:///workspace/doc-sections.rho";
  h.open(uri, SOURCE);

  // This suite pins the WHOLE markdown the panel shows (the fence-only
  // helper `hoverText` above answers the signature branches); the doc
  // conventions live after the signature fence.
  const hoverValue = (hover: Hover | null, label: string): string => {
    assert.ok(hover !== null, `expected a hover for ${label}`);
    return hover.contents.value;
  };

  const hoverAt = (needle: string, from?: string): string =>
    hoverValue(h.hover(uri, positionOf(SOURCE, needle, from)), needle);

  it("a fn hover renders summary, sections as bold headings, fences kept", () => {
    assert.equal(
      hoverAt("parseHost(", "let c = "),
      [
        "```rho",
        "pub fn parseHost(b: Bytes) -> i32",
        "```",
        "",
        "Parses a host. The summary stays the summary, whatever sections",
        "follow it.",
        "",
        "**Example**",
        "",
        "```rho",
        "parse(\"host\");",
        "```",
        "",
        "**Errors**",
        "",
        "Never traps: a malformed host is an Err value.",
      ].join("\n"),
    );
  });

  it("an impl-method-style hover path renders the same way (a plain fn in a broken doc too)", () => {
    // The broken-document fallback: the parser recovers the declaration even
    // when the file below it is broken, and the doc run still renders.
    const BROKEN = [
      "/// Doubles.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      "/// double(2);",
      "/// ```",
      "pub fn double(v: i32) -> i32 {",
      "  v * 2",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = ;",
      "  double(x)",
      "}",
    ].join("\n");
    const brokenUri = "file:///workspace/doc-sections-broken.rho";
    h.open(brokenUri, BROKEN);
    assert.equal(
      hoverValue(h.hover(brokenUri, positionOf(BROKEN, "double(x)", "  ")), "double(x)"),
      [
        "```rho",
        "pub fn double(v: i32) -> i32",
        "```",
        "",
        "Doubles.",
        "",
        "**Example**",
        "",
        "```rho",
        "double(2);",
        "```",
      ].join("\n"),
    );
  });
});

describe("LSP hover: the trait system", () => {
  const h = createHarness();
  const SOURCE = [
    "trait Described {",
    "  fn describe(self) -> string;",
    "}",
    "",
    "trait Shape: Described {",
    "  fn area(self) -> i32;",
    "",
    "  fn frame(self) -> i32 {",
    "    return self.area() + 1;",
    "  }",
    "}",
    "",
    "struct Circle {",
    "  r: i32,",
    "}",
    "",
    "impl Described for Circle {",
    "  fn describe(self) -> string { return \"circle\"; }",
    "}",
    "",
    "impl Shape for Circle {",
    "  fn area(self) -> i32 { return 3 * self.r; }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let d: dyn Shape = Circle { r: 2 };",
    "  let up = d as dyn Described;",
    "  let mut acc = 0;",
    "  match up {",
    "    c: Circle => {",
    "      acc = c.area();",
    "    }",
    "    _ => {",
    "      acc = -1;",
    "    }",
    "  }",
    "  return acc + d.frame();",
    "}",
  ].join("\n");
  const uri = "file:///workspace/trait-system.rho";
  h.open(uri, SOURCE);
  assert.deepEqual(
    h.diagnostics(uri).map((d) => d.message),
    [],
    "the fixture compiles clean",
  );

  it("a downcast arm's binding hovers with its concrete type", () => {
    assert.equal(
      hoverText(h.hover(uri, positionOf(SOURCE, "c: Circle", "match up")), "downcast binding"),
      "let c: Circle",
    );
    assert.equal(
      hoverText(h.hover(uri, positionOf(SOURCE, "c.area", "acc = ")), "downcast binding at use"),
      "let c: Circle",
    );
  });

  it("the supertrait name in the trait header hovers like any trait reference", () => {
    assert.equal(
      hoverText(h.hover(uri, positionOf(SOURCE, "Described", "trait Shape: ")), "supertrait name"),
      "trait Described { fn describe(self) -> string; }",
    );
  });

  it("a default method hovers with its resolved signature", () => {
    const text = hoverText(h.hover(uri, positionOf(SOURCE, "frame", "fn frame")), "default method");
    assert.match(text, /fn frame\(self: Circle\) -> i32/, text);
  });

  it("a dyn binding of a Self-boxing call site hovers as the trait object", () => {
    assert.equal(
      hoverText(h.hover(uri, positionOf(SOURCE, "up = d as dyn Described", "let ")), "upcast binding"),
      "let up: dyn Described",
    );
  });
});

describe("LSP hover: the operator's resolved impl", () => {
  const h = createHarness();
  const uri = "file:///workspace/operator-hover.rho";
  const SOURCE = `struct Row[T] {
  cells: Array[T],
}

impl[T] Mul[f64] for Row[T] {
  fn mul(self, other: f64) -> Row[T] {
    return Row[T] { cells: self.cells };
  }
}

impl[T] Mul for Row[T] {
  fn mul(self, other: Row[T]) -> Row[T] {
    return Row[T] { cells: self.cells };
  }
}

fn main() {
  let a = Row[f64] { cells: [1.0, 2.0] };
  let b = a * 2.0;
  let c = a * b;
  let mut d = a;
  d *= 3.0;
  println("\${c.cells.len()} \${d.cells.len()}");
}
`;
  h.open(uri, SOURCE);

  it("the scalar operator token names the scalar-Rhs impl, header and method", () => {
    const text = hoverText(h.hover(uri, positionOf(SOURCE, "* 2.0")), "scalar operator");
    assert.match(text, /\(impl Mul\[f64\] for Row\[T\]\)/, text);
    // The resolved signature: the receiver spells the concrete instance.
    assert.match(text, /fn mul\(self: Row\[f64\], other: f64\) -> Row\[f64\]/, text);
  });

  it("the array operator token names the Self-binding impl", () => {
    const text = hoverText(h.hover(uri, positionOf(SOURCE, "* b")), "array operator");
    assert.match(text, /\(impl Mul for Row\[T\]\)/, text);
    assert.match(text, /fn mul\(self: Row\[f64\], other: Row\[f64\]\) -> Row\[f64\]/, text);
  });

  it("a compound assignment's operator names the impl it resolved", () => {
    const text = hoverText(h.hover(uri, positionOf(SOURCE, "*= 3.0")), "compound operator");
    assert.match(text, /\(impl Mul\[f64\] for Row\[T\]\)/, text);
  });

  it("a bounded impl header's hover spells the trait's Rhs argument", () => {
    const text = hoverText(h.hover(uri, positionOf(SOURCE, "Mul[f64] for Row[T]")), "impl header");
    assert.equal(text, "impl[T] Mul[f64] for Row[T]");
  });
});
