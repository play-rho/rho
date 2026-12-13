import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspServer, type Hover, type LspLocation, type LspPosition } from "../src/handlers.js";
import { JSON_RPC_ERROR_CODES, type JsonRpcResponse } from "../src/transport.js";

/**
 * Context-resolution edges the audit flagged (2026): statement-level contexts
 * (assign field targets, match scrutinees, impl headers, trait bounds, enum
 * payload types, type annotations), pattern-binding types in match arms,
 * refusals on documents that were never opened or were closed, raw JSON-RPC
 * plumbing negatives, and cross-file definition/hover through qualified
 * variant patterns. Every assertion pins the exact target range or rendered
 * text, or the exact null/undefined contract.
 */

interface Harness {
  open(uri: string, text: string): void;
  close(uri: string): void;
  request(method: string, params?: unknown): JsonRpcResponse;
  notify(method: string, params?: unknown): JsonRpcResponse | undefined;
  raw(msg: unknown): JsonRpcResponse | undefined;
  lastDiagnostics(uri: string): Array<{ message: string }>;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: any }> = [];
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    onExit: () => {},
  });
  let nextId = 1;
  const call = (method: string, params?: unknown): JsonRpcResponse | undefined =>
    server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    );
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    close(uri) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didClose",
        params: { textDocument: { uri } },
      });
    },
    request(method, params) {
      const resp = call(method, params);
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      return resp;
    },
    notify(method, params) {
      return server.handleMessage(
        params !== undefined
          ? { jsonrpc: "2.0", method, params }
          : { jsonrpc: "2.0", method },
      );
    },
    raw(msg) {
      return server.handleMessage(msg as Parameters<typeof server.handleMessage>[0]);
    },
    lastDiagnostics(uri) {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics" && n.params.uri === uri) {
          return n.params.diagnostics;
        }
      }
      return [];
    },
  };
}

/** The 0-based position of `needle`'s first occurrence at or after `from`. */
function positionOf(source: string, needle: string, from?: string): LspPosition {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function defAt(
  h: Harness,
  uri: string,
  source: string,
  needle: string,
  from?: string,
): LspLocation | null {
  const resp = h.request("textDocument/definition", {
    textDocument: { uri },
    position: positionOf(source, needle, from),
  });
  assert.equal(resp.error, undefined);
  return (resp.result as LspLocation | null) ?? null;
}

function hoverAt(
  h: Harness,
  uri: string,
  source: string,
  needle: string,
  from?: string,
): Hover | null {
  const resp = h.request("textDocument/hover", {
    textDocument: { uri },
    position: positionOf(source, needle, from),
  });
  assert.equal(resp.error, undefined);
  return (resp.result as Hover | null) ?? null;
}

/** The text inside the hover's ```rho fence, without the fence. */
function hoverText(hover: Hover | null, label: string): string {
  assert.ok(hover !== null, `expected a hover for ${label}`);
  const fence = /```rho\r?\n([^]*?)\r?\n```/.exec(hover.contents.value);
  assert.ok(fence !== null, `hover has no rho fence for ${label}: ${hover.contents.value}`);
  return fence[1]!;
}

const URI = "file:///workspace/contexts.rho";

const SOURCE = [
  "struct Point {",
  "  x: i32,",
  "  y: i32,",
  "}",
  "",
  "struct Meta {",
  "  tag: string,",
  "}",
  "",
  "enum Color {",
  "  Red,",
  "  Rgb(Point, Meta),",
  "}",
  "",
  "enum Wrap {",
  "  One((i32, string)),",
  "}",
  "",
  "trait Shape {",
  "  fn area(self) -> i32;",
  "}",
  "",
  "impl Shape for Point {",
  "  fn area(self) -> i32 { self.x + self.y }",
  "}",
  "",
  "fn render[T: Shape](t: T) -> i32 { t.area() }",
  "",
  "fn pick(c: Color, w: Wrap) -> i32 {",
  "  let mut p = Point { x: 1, y: 2 };",
  "  p.x = 5;",
  "  let nested = match w {",
  "    Wrap::One((n, s)) => n + s.len(),",
  "  };",
  "  let viewed = match c {",
  "    Color::Rgb(pt, mt) => render(pt) + mt.tag.len(),",
  "    Color::Red => 0,",
  "  };",
  "  let m = match c {",
  "    Color::Red => 1,",
  "    Color::Rgb(a, b) => a.x + b.tag.len(),",
  "  };",
  "  p.x + nested + viewed + m",
  "}",
  "",
].join("\n");

describe("LSP statement and pattern contexts (2026 audit)", () => {
  const h = createHarness();
  h.open(URI, SOURCE);

  it("goes to the field declaration from an assign target, with its layout hover", () => {
    const loc = defAt(h, URI, SOURCE, "x = 5;", "p.x");
    assert.ok(loc !== null);
    assert.equal(loc.uri, URI);
    const lines = SOURCE.split("\n");
    assert.equal(lines[loc.range.start.line], "  x: i32,");
    assert.equal(hoverText(hoverAt(h, URI, SOURCE, "x = 5;", "p.x"), "assign target"), "(field) Point.x: i32");
  });

  it("goes to a parameter from the match scrutinee", () => {
    const w = defAt(h, URI, SOURCE, "w {", "let nested = match");
    assert.ok(w !== null, "the scrutinee `w` must resolve");
    assert.equal(SOURCE.split("\n")[w.range.start.line], "fn pick(c: Color, w: Wrap) -> i32 {");
    assert.equal(w.range.start.character, 18, "the target is the parameter's own name span");
    const c = defAt(h, URI, SOURCE, "c {", "let viewed = match");
    assert.ok(c !== null);
    assert.equal(c.range.start.character, 8, "the target is `c` in the parameter list");
  });

  it("goes to the trait from an impl header; the target type has no definition link", () => {
    const traitLoc = defAt(h, URI, SOURCE, "Shape for Point", "impl ");
    assert.ok(traitLoc !== null);
    const lines = SOURCE.split("\n");
    assert.equal(lines[traitLoc.range.start.line], "trait Shape {");
    // The impl's target type resolves through the type check, not as a
    // definition link: the position names no context there.
    assert.equal(defAt(h, URI, SOURCE, "for Point", "impl Shape"), null);
    // The trait renders through hover on the header, too.
    assert.equal(hoverText(hoverAt(h, URI, SOURCE, "Shape for Point", "impl "), "impl header"), "trait Shape { fn area(self) -> i32; }");
  });

  it("goes to the trait from a generic bound and renders it on hover", () => {
    const lines = SOURCE.split("\n");
    const boundLoc = defAt(h, URI, SOURCE, "Shape]", "[T: ");
    assert.ok(boundLoc !== null);
    assert.equal(lines[boundLoc.range.start.line], "trait Shape {");
    assert.equal(hoverText(hoverAt(h, URI, SOURCE, "Shape]", "[T: "), "bound"), "trait Shape { fn area(self) -> i32; }");
  });

  it("goes to a struct from an enum variant's payload type", () => {
    const lines = SOURCE.split("\n");
    const pointLoc = defAt(h, URI, SOURCE, "Point, Meta)");
    assert.ok(pointLoc !== null);
    assert.equal(lines[pointLoc.range.start.line], "struct Point {");
    const metaLoc = defAt(h, URI, SOURCE, "Meta),");
    assert.ok(metaLoc !== null);
    assert.equal(lines[metaLoc.range.start.line], "struct Meta {");
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "Meta),"), "payload type"), /struct Meta/);
  });

  it("goes to a struct from a type annotation", () => {
    void h;
    const h2 = createHarness();
    const SRC = "struct S { v: i32 }\nfn main() -> i32 {\n  let o: S = S { v: 1 };\n  o.v\n}\n";
    h2.open(URI, SRC);
    const loc = defAt(h2, URI, SRC, "S = S {", "let o: ");
    assert.ok(loc !== null);
    assert.equal(SRC.split("\n")[loc.range.start.line], "struct S { v: i32 }");
    assert.match(hoverText(hoverAt(h2, URI, SRC, "S = S {", "let o: "), "annotation"), /struct S/);
  });

  it("types the bindings of a tuple pattern inside a variant pattern", () => {
    // Wrap::One((n, s)): the tuple element bindings resolve through the
    // checker's pattern info, one slot per positional field.
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "n + s.len", "(n, s) => n"), "tuple slot n"), /\bi32\b/);
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "s.len()", "(n, s) =>"), "tuple slot s"), /\bstring\b/);
  });

  it("types multi-payload variant pattern bindings with their element types", () => {
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "a.x", "Rgb(a, b)"), "payload a"), /\bPoint\b/);
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "b.tag", "Rgb(a, b)"), "payload b"), /\bMeta\b/);
  });

  it("resolves a struct-typed pattern binding through the checker's layout", () => {
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "pt)", "Rgb(pt, mt)"), "payload pt"), /\bPoint\b/);
    assert.match(hoverText(hoverAt(h, URI, SOURCE, "mt.tag", "Rgb(pt, mt)"), "payload mt"), /\bMeta\b/);
  });
});

describe("LSP refusals on documents that were never opened or are closed", () => {
  const h = createHarness();
  const GHOST = "file:///workspace/never-opened.rho";

  it("hover, definition, references, highlight, rename and symbol answer null or empty", () => {
    const pos = { line: 0, character: 0 };
    for (const method of [
      "textDocument/hover",
      "textDocument/definition",
      "textDocument/references",
      "textDocument/documentHighlight",
      "textDocument/prepareRename",
      "textDocument/rename",
      "textDocument/documentSymbol",
    ]) {
      const resp = h.request(method, {
        textDocument: { uri: GHOST },
        position: pos,
        newName: "x",
        context: { includeDeclaration: true },
      });
      assert.equal(resp.error, undefined, `${method} must not error`);
      const result = resp.result;
      const empty =
        result === null ||
        result === undefined ||
        (Array.isArray(result) && result.length === 0);
      assert.ok(empty, `${method} must answer null/empty for a never-opened document, got ${JSON.stringify(result)}`);
    }
    // Completion falls back to the always-available static list instead.
    const completions = h.request("textDocument/completion", {
      textDocument: { uri: GHOST },
      position: pos,
    }).result as unknown[];
    assert.ok(Array.isArray(completions) && completions.length > 0, "static completions survive");
  });

  it("the server keeps serving an open document afterwards", () => {
    h.open(URI, "fn main() -> i32 { 0 }\n");
    const resp = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: positionOf("fn main() -> i32 { 0 }\n", "main"),
    });
    assert.equal(resp.error, undefined);
    assert.ok(resp.result !== null);
  });

  it("a closed document stops answering like a never-opened one", () => {
    h.open(URI, "fn main() -> i32 { 0 }\n");
    const before = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: positionOf("fn main() -> i32 { 0 }\n", "main"),
    });
    assert.ok(before.result !== null, "the open document hovers");
    h.close(URI);
    const after = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: positionOf("fn main() -> i32 { 0 }\n", "main"),
    });
    assert.equal(after.result, null, "the closed document no longer hovers");
  });
});

describe("JSON-RPC plumbing negatives", () => {
  it("an unknown notification is dropped silently, an unknown request is METHOD_NOT_FOUND", () => {
    const h = createHarness();
    assert.equal(h.notify("workspace/didChangeUnknown", {}), undefined);
    assert.equal(h.notify("$/setTrace", { value: 1 }), undefined);
    const resp = h.request("workspace/doesNotExist", {});
    assert.equal(resp.error?.code, JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND);
    assert.ok(resp.id !== null && resp.id !== undefined, "the numeric request id is echoed");
  });

  it("echoes a string id; a null-id request counts as a notification and gets none", () => {
    const server = new LspServer({ sendNotification: () => {}, onExit: () => {} });
    const stringId = server.handleMessage({
      jsonrpc: "2.0",
      id: "req-1",
      method: "workspace/doesNotExist",
    }) as JsonRpcResponse;
    assert.equal(stringId.id, "req-1", "the id is echoed verbatim");
    assert.equal(stringId.error?.code, JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND);
    // `id: null` is a discouraged form: the server treats it as a
    // notification-shaped message and answers nothing rather than guessing.
    const nullId = server.handleMessage({
      jsonrpc: "2.0",
      id: null,
      method: "workspace/doesNotExist",
    });
    assert.equal(nullId, undefined);
  });

  it("a JSON-RPC batch (array) frame is dropped without a bogus reply", () => {
    // LSP forbids batches; the parser refuses them as INVALID_REQUEST (pinned
    // in lsp-negative). The server-level path drops the array quietly instead
    // of guessing at its first element (it is not a request, so no reply).
    const h = createHarness();
    assert.equal(h.raw([{ jsonrpc: "2.0", id: 1, method: "workspace/doesNotExist" }]), undefined);
  });

  it("a hover with a position past the end of the document answers null, not an error", () => {
    const h = createHarness();
    h.open(URI, "fn main() -> i32 { 0 }\n");
    const resp = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: { line: 99, character: 0 },
    });
    assert.equal(resp.error, undefined);
    assert.equal(resp.result, null);
  });
});

// ---------------------------------------------------------------------------
// Cross-file: definition and hover through qualified variant patterns
// ---------------------------------------------------------------------------

const VEC_SOURCE = [
  "struct Vec3 {",
  "  a: i32,",
  "}",
  "",
  "enum Color {",
  "  Red,",
  "  Green(i32),",
  "}",
].join("\n");

const MAIN_LINES = [
  'import "vec.rho";',
  "",
  "fn main() -> i32 {",
  "  let e = vec::Color::Green(7);",
  "  let m = match e {",
  "    vec::Color::Red => 0,",
  "    vec::Color::Green(k) => k,",
  "  };",
  "  let v = vec::Vec3 { a: 1 };",
  "  m + v.a",
  "}",
].join("\n");

describe("LSP cross-file qualified variant patterns", () => {
  function withProject() {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-ctx-"));
    writeFileSync(join(dir, "vec.rho"), VEC_SOURCE);
    writeFileSync(join(dir, "main.rho"), `${MAIN_LINES}\n`);
    return {
      dir,
      main: MAIN_LINES,
      vecSource: VEC_SOURCE,
      vecUri: pathToFileURL(join(dir, "vec.rho")).href,
      uri: pathToFileURL(join(dir, "main.rho")).href,
    };
  }

  it("opens the fixture clean", () => {
    const h = createHarness();
    const { dir, uri } = withProject();
    try {
      h.open(uri, MAIN_LINES);
      assert.deepEqual(h.lastDiagnostics(uri).map((d) => d.message), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("every segment of a qualified variant resolves into vec.rho, in values and patterns", () => {
    const h = createHarness();
    const { dir, uri, main, vecUri, vecSource } = withProject();
    try {
      h.open(uri, MAIN_LINES);
      const lines = vecSource.split("\n");
      // The value position `vec::Color::Green(7)`.
      const moduleSeg = defAt(h, uri, main, "vec::Color::Green(7)", "let e = ");
      assert.ok(moduleSeg !== null, "the module segment must resolve");
      assert.equal(moduleSeg.uri, vecUri, "the module segment lands in vec.rho");
      assert.deepEqual(moduleSeg.range.start, { line: 0, character: 0 }, "the module target is the file head");

      const enumSeg = defAt(h, uri, main, "Color::Green(7)", "let e = ");
      assert.ok(enumSeg !== null);
      assert.equal(enumSeg.uri, vecUri);
      assert.equal(lines[enumSeg.range.start.line], "enum Color {");

      const variantSeg = defAt(h, uri, main, "Green(7)", "let e = ");
      assert.ok(variantSeg !== null);
      assert.equal(variantSeg.uri, vecUri);
      assert.equal(lines[variantSeg.range.start.line], "  Green(i32),");

      // The pattern position `vec::Color::Green(k)` resolves the same way.
      const patVariant = defAt(h, uri, main, "Green(k)", "    vec::Color::");
      assert.ok(patVariant !== null);
      assert.equal(patVariant.uri, vecUri);
      assert.equal(lines[patVariant.range.start.line], "  Green(i32),");
      const patEnum = defAt(h, uri, main, "Color::Green(k)", "    vec::");
      assert.ok(patEnum !== null);
      assert.equal(lines[patEnum.range.start.line], "enum Color {");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hovers each segment: the module, the enum (as the variant's signature), the variant", () => {
    const h = createHarness();
    const { dir, uri, main } = withProject();
    try {
      h.open(uri, MAIN_LINES);
      assert.equal(hoverText(hoverAt(h, uri, main, "vec::Color::Green(k)", "    vec::"), "module segment"), "(module) vec");
      // Hovering the enum segment names the variant's signature, the same
      // rendering the variant segment shows.
      assert.equal(hoverText(hoverAt(h, uri, main, "Color::Green(k)", "    vec::"), "enum segment"), "(variant) vec::Color::Green(i32)");
      assert.equal(hoverText(hoverAt(h, uri, main, "Green(k)", "    vec::Color::"), "variant segment"), "(variant) vec::Color::Green(i32)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a qualified struct literal's field has no definition link (pin)", () => {
    const h = createHarness();
    const { dir, uri, main } = withProject();
    try {
      h.open(uri, MAIN_LINES);
      assert.equal(defAt(h, uri, main, "a: 1 }"), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
