import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer } from "../src/handlers.js";
import { dependenciesFromToml } from "../src/manifest.js";
import type { Hover, LspPosition, PublishDiagnosticsParams, SignatureHelp } from "../src/handlers.js";

/**
 * Coverage gaps closed (each case names its hole and class):
 * - signature help over collection receivers (Array/Map/Set/Bytes) and over
 *   impl-block methods (positive: the feature exists; the suite only ever
 *   asked for a primitive receiver's `charAt`) — class (a);
 * - hover's deferred-initialization states: the flow-proven "assigned here"
 *   and the closure-capture "not assigned here" branch (positive; only the
 *   unassigned declaration and its plain use were pinned) — class (a);
 * - go-to-definition from an enum variant inside a match pattern and from a
 *   constructor call (positive) — class (a);
 * - documentHighlight across tuple/map/set/array literals and if/match/for
 *   bodies — the occurrence walkers' richest arms (positive) — class (a);
 * - the rho.toml dependency string parser's escape forms: `\uXXXX`, `\t`,
 *   single-quoted literals, and their refusals (unknown escape,
 *   unterminated, trailing junk) — class (a) positives with (b) refusals.
 */

const URI = "file:///workspace/gaps.rho";

interface Harness {
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  server.handleMessage({ jsonrpc: "2.0", method: "initialize", params: { capabilities: {} } });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  return {
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      if (resp.error !== undefined) throw new Error(`${method} failed: ${resp.error.message}`);
      return resp.result;
    },
    notify(method: string, params?: unknown): void {
      server.handleMessage({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
    },
    open(uri: string, text: string): void {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text },
      });
    },
    lastDiagnostics(uri: string): PublishDiagnosticsParams | undefined {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics" && (n.params as PublishDiagnosticsParams).uri === uri) {
          return n.params as PublishDiagnosticsParams;
        }
      }
      return undefined;
    },
  };
}

/** The caret position `offset` maps to (LSP line/character). */
function at(source: string, offset: number): LspPosition {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** The caret just after `needle`'s first occurrence. */
function caretAfter(source: string, needle: string, from = 0): LspPosition {
  const offset = source.indexOf(needle, from);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  return at(source, offset + needle.length);
}

/** The caret on `needle`'s first character. */
function caretOn(source: string, needle: string, from = 0): LspPosition {
  const offset = source.indexOf(needle, from);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  return at(source, offset);
}

describe("signature help over collection receivers (hole: only prim receivers were asked; class a)", () => {
  const h = createHarness();
  const SOURCE = [
    "fn main() -> i32 {",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    '  let mut m: Map[string, i32] = Map.new();',
    '  m.set("k", 1);',
    "  let mut s: Set[i32] = Set.new();",
    "  s.add(2);",
    "  let mut b: Bytes = Bytes.new();",
    "  b.push(9);",
    "  return a.len() + m.len() as i32 + s.len() as i32 + b.len() as i32;",
    "}",
  ].join("\n");
  h.open(URI, SOURCE);

  const labelsAt = (needle: string): string[] => {
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri: URI },
      position: caretAfter(SOURCE, needle),
    }) as SignatureHelp;
    return (help?.signatures ?? []).map((s) => s.label);
  };

  it("an Array receiver resolves push off the builtin method table", () => {
    assert.deepEqual(labelsAt("a.push(1"), ["fn push(value: T) -> unit"]);
  });

  it("a Map receiver resolves both set parameters", () => {
    assert.deepEqual(labelsAt('m.set("k"'), ["fn set(key: K, value: V) -> unit"]);
  });

  it("a Set receiver resolves add", () => {
    assert.deepEqual(labelsAt("s.add(2"), ["fn add(value: T) -> unit"]);
  });

  it("a Bytes receiver resolves push with the concrete element type", () => {
    assert.deepEqual(labelsAt("b.push(9"), ["fn push(value: i32) -> unit"]);
  });
});

describe("signature help over the constructor sugar (the capacity/count parameter names)", () => {
  const h = createHarness();
  const SOURCE = [
    "fn main() -> i32 {",
    "  let mut a: Array[i32] = Array.new(4, 0);",
    "  let mut b: Bytes = Bytes.new(8);",
    "  return a.len() + b.len();",
    "}",
  ].join("\n");
  h.open(URI, SOURCE);

  /** The full help at the caret just after `needle`. */
  const helpAt = (needle: string): SignatureHelp => {
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri: URI },
      position: caretAfter(SOURCE, needle),
    }) as SignatureHelp;
    return help;
  };

  it("Array.new's forms list with capacity on the one-arg form and count on the two-arg form", () => {
    // The caret after the FIRST argument: the one-argument form's arity fits,
    // and its parameter is named `capacity`.
    const first = helpAt("Array.new(4");
    assert.ok(first !== null && first !== undefined, "the sugar answers signature help");
    assert.deepEqual(
      first.signatures.map((s) => s.label),
      [
        "Array.new() -> Array[T]",
        "Array.new(capacity: i32) -> Array[T]",
        "Array.new(count: i32, fill: T or fn(i32) -> T) -> Array[T]",
      ],
    );
    assert.equal(first.activeSignature, 1);
    assert.equal(first.activeParameter, 0);
    // The caret after the second argument: the two-argument form's arity
    // fits, `count` is its first parameter and `fill` highlights second.
    const help = helpAt("Array.new(4, 0");
    assert.equal(help.activeSignature, 2);
    assert.equal(help.activeParameter, 1);
    const fill = help.signatures[2]!;
    assert.ok(Array.isArray(fill.parameters) && fill.parameters.length === 2, "both parameters highlight");
  });

  it("the one-argument Bytes form highlights its capacity parameter", () => {
    const help = helpAt("Bytes.new(8");
    assert.deepEqual(
      help?.signatures.map((s) => s.label),
      ["Bytes.new() -> Bytes", "Bytes.new(capacity: i32) -> Bytes", "Bytes.new(count: i32, fill: byte) -> Bytes"],
    );
    assert.equal(help?.activeSignature, 1);
    assert.equal(help?.activeParameter, 0);
  });

  it("a local binding shadowing the type name keeps its meaning — no sugar help", () => {
    const src = "fn main() -> i32 {\n  let Array = 7;\n  let mut x = Array.new();\n  return x;\n}";
    const uri2 = "file:///workspace/gaps-shadowed-sugar.rho";
    h.open(uri2, src);
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri: uri2 },
      position: caretAfter(src, "Array.new("),
    }) as SignatureHelp | null;
    assert.ok(
      help === null || help === undefined || !help.signatures.some((s) => s.label.startsWith("Array.new")),
      "the shadowed receiver gets no constructor-sugar help",
    );
  });
});

describe("signature help over impl methods (hole: impl-block methods never asked; class a)", () => {
  const h = createHarness();
  const uri = "file:///workspace/gaps-impl.rho";
  const SOURCE = [
    "struct P { x: i32, y: i32 }",
    "impl P {",
    "  fn area(self) -> i32 { return self.x * self.y; }",
    "  fn moved(self, dx: i32, dy: i32) -> P { return P { x: self.x + dx, y: self.y + dy }; }",
    "}",
    "fn main() -> i32 {",
    "  let p = P { x: 2, y: 3 };",
    "  let a = p.area();",
    "  let q = p.moved(1, 1);",
    "  return a + q.x;",
    "}",
  ].join("\n");
  h.open(uri, SOURCE);

  it("a zero-argument method shows an empty parameter list with self hidden", () => {
    // The caret sits just after the '(' — the empty argument position.
    const paren = SOURCE.indexOf("p.area(") + "p.area(".length;
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: at(SOURCE, paren),
    }) as SignatureHelp;
    assert.deepEqual(help?.signatures.map((s) => s.label), ["fn area() -> i32"]);
  });

  it("a two-argument method shows self hidden and both real parameters", () => {
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: caretAfter(SOURCE, "p.moved(1"),
    }) as SignatureHelp;
    assert.deepEqual(help?.signatures.map((s) => s.label), ["fn moved(dx: i32, dy: i32) -> P"]);
  });
});

describe("hover's deferred-initialization states (hole: only the unassigned pair was pinned; class a)", () => {
  const h = createHarness();
  const uri = "file:///workspace/gaps-deferred.rho";
  const SOURCE = [
    "fn cond() -> bool { return true; }",
    "fn main() -> i32 {",
    "  let mut x: i32;",
    "  if cond() { x = 1; } else { x = 2; }",
    "  let r = x + 1;",
    "  return r;",
    "}",
  ].join("\n");
  h.open(uri, SOURCE);

  const hoverValue = (needle: string, from = 0): string => {
    const hover = h.request("textDocument/hover", {
      textDocument: { uri },
      position: caretOn(SOURCE, needle, from),
    }) as Hover | null;
    return hover?.contents?.value ?? "";
  };

  it("the declaration hovers 'starts unassigned'", () => {
    assert.match(hoverValue("x: i32"), /starts unassigned/);
  });

  it("a read after both branches assigned hovers the flow-proven state (hole: 'assigned here' never fired; class a)", () => {
    assert.match(hoverValue("x + 1"), /assigned here: the checker's flow proves the initializing assignment ran on every path/);
  });

  it("a closure capture before the assignment hovers the not-assigned state (hole: capture branch; class a)", () => {
    const capture = [
      "fn cond() -> bool { return true; }",
      "fn main() -> i32 {",
      "  let mut x: i32;",
      "  let read = || x;",
      "  if cond() { x = 1; }",
      "  return read() + x;",
      "}",
    ].join("\n");
    const uri2 = "file:///workspace/gaps-deferred-capture.rho";
    h.open(uri2, capture);
    // The caret sits on the captured read inside the closure body.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: uri2 },
      position: caretOn(capture, "x;") as LspPosition,
    }) as Hover | null;
    assert.match(hover?.contents?.value ?? "", /not assigned here/);
  });
});

describe("go-to-definition from a variant pattern and constructor (hole: variant pattern def never asked; class a)", () => {
  const h = createHarness();
  const uri = "file:///workspace/gaps-goto.rho";
  const SOURCE = [
    "enum Shape { Circle(i32), Square(i32) }",
    "fn area(s: Shape) -> i32 {",
    "  match s {",
    "    Shape.Circle(r) => 3 * r * r,",
    "    Shape.Square(side) => side * side,",
    "  }",
    "}",
    "fn main() -> i32 { return area(Shape.Square(2)); }",
  ].join("\n");
  h.open(uri, SOURCE);

  const defTarget = (needle: string, from = 0): string => {
    const def = h.request("textDocument/definition", {
      textDocument: { uri },
      position: caretOn(SOURCE, needle, from),
    });
    const range = Array.isArray(def) ? def[0]?.range : def?.range;
    assert.ok(range !== undefined, `definition resolves from '${needle}'`);
    const start = range.start;
    let offset = 0;
    for (let line = 0; line < start.line; line++) offset = SOURCE.indexOf("\n", offset) + 1;
    const width = range.end.line === start.line ? range.end.character - start.character : 0;
    return SOURCE.slice(offset + start.character, offset + start.character + width);
  };

  it("a variant in a match pattern defines to its declaration name", () => {
    assert.equal(defTarget("Circle(r)"), "Circle");
  });

  it("a constructor call defines to its variant name", () => {
    // The caret sits on the variant segment of the qualified constructor.
    assert.equal(defTarget("Square(2)"), "Square");
  });
});

describe("documentHighlight across collection literals and control flow (hole: tuple/map/set arms; class a)", () => {
  const h = createHarness();
  const uri = "file:///workspace/gaps-highlight.rho";
  const SOURCE = [
    "fn main() -> i32 {",
    "  let mut n = 0;",
    "  let t = (n, n + 1);",
    "  let mut m: Map[i32, i32] = Map.new();",
    "  m.set(n, n);",
    "  let mut s: Set[i32] = Set.new();",
    "  s.add(n);",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(n);",
    "  if n > 0 { n = n + 1; }",
    "  let r = match n { 0 => n, _ => 0 - n };",
    "  for k in 0..3 { n = n + k; }",
    "  return t[0] + n + r;",
    "}",
  ].join("\n");
  h.open(uri, SOURCE);

  it("every use across tuple/map/set/array/if/match/for joins the highlight set", () => {
    const highlights = h.request("textDocument/documentHighlight", {
      textDocument: { uri },
      position: caretOn(SOURCE, "n = 0"),
    });
    assert.equal(highlights?.length, 16, `the full occurrence set: ${JSON.stringify(highlights)}`);
  });
});

describe("a document whose checker throws (hole: parser-fallback analysis; class b)", () => {
  const h = createHarness();
  const uri = "file:///workspace/gaps-deep.rho";
  // 700 nested parentheses overflow the checker's own recursion guard, so
  // `check` throws and the analysis falls back to the parser's diagnostics.
  const DEEP = `fn main() -> i32 {\n  return ${"(".repeat(700)}1${")".repeat(700)};\n}\n`;
  h.open(uri, DEEP);

  it("the published diagnostics come from the parser's depth refusal", () => {
    const diagnostics = h.lastDiagnostics(uri)?.diagnostics ?? [];
    assert.ok(
      diagnostics.some((d) => d.message.includes("nested too deeply")),
      `depth diagnostic published: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  });

  it("the outline still answers over the parser-only document", () => {
    const symbols = h.request("textDocument/documentSymbol", { textDocument: { uri } }) as Array<{ name: string }>;
    assert.deepEqual(symbols.map((s) => s.name), ["main"]);
  });
});

describe("rho.toml dependency strings: escapes (hole: the escape parser never ran; class a+b)", () => {
  const toml = (value: string): string =>
    `[package]\nname = "x"\nversion = "0.1.0"\n\n[dependencies]\nvec = ${value}\n`;

  it("accepts \\uXXXX, \\t and single-quoted literals (class a)", () => {
    assert.deepEqual(dependenciesFromToml(toml('"..\\u00e9\\u0041"')), { vec: "..éA" });
    assert.deepEqual(dependenciesFromToml(toml('"a\\tb"')), { vec: "a\tb" });
    assert.deepEqual(dependenciesFromToml(toml("'lit'")), { vec: "lit" });
    // A trailing comment after the string is part of the grammar.
    assert.deepEqual(dependenciesFromToml(toml('"dep" # the local copy')), { vec: "dep" });
  });

  it("refuses unknown escapes, unterminated strings and trailing junk (class b)", () => {
    assert.equal(dependenciesFromToml(toml('"a\\qb"')), null, "unknown escape");
    assert.equal(dependenciesFromToml(toml('"abc')), null, "unterminated string");
    assert.equal(dependenciesFromToml(toml("'lit' junk")), null, "trailing junk");
    assert.equal(dependenciesFromToml(toml('"a\\u00zz"')), null, "malformed \\uXXXX");
  });
});
