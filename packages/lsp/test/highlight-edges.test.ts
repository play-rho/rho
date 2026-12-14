import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DocumentHighlightKind,
  LspServer,
  positionToOffset,
  type DocumentHighlight,
  type LspDiagnostic,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * documentHighlight across the expression shapes whose occurrence walk the
 * simple tests never enter: unary/binary operands, a struct literal's field
 * value, a cast and a `?` chain, a match guard, an enum variant's payload
 * binding, and a closure's parameter and call. Each case pins the full
 * highlight set with the protocol kinds this server numbers (Text 0, Read 1,
 * Write 2 — mapped here to named kinds via DocumentHighlightKind).
 *
 * The bottom suite covers the occurrence shapes a whole interpolated string
 * hides from the token stream: a `${...}` part's identifier uses have no
 * tokens of their own (the literal lexes as one StringLit), so highlight,
 * rename, definition and hover must reach them through the part's AST. A
 * rename's result is re-checked by opening the renamed text as a new
 * document — the real checker must accept it. rho has no multi-line strings
 * (the lexer ends a literal at the first newline), so an interpolation can
 * never span lines and there is no such edge to pin.
 */

const URI = "file:///workspace/highlight-edges.rho";

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => { result: unknown };
  notify: (method: string, params?: unknown) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => {
      notifications.push({ method, params });
    },
    onExit: () => {},
  });
  return {
    server,
    notifications,
    request(method: string, params?: unknown): { result: unknown } {
      const msg = { jsonrpc: "2.0" as const, id: nextId++, method, params };
      const resp = server.handleMessage(msg);
      assert.ok(resp !== undefined, `Expected response for request ${method}`);
      return resp as { result: unknown };
    },
    notify(method: string, params?: unknown): void {
      server.handleMessage({ jsonrpc: "2.0", method, params: params ?? {} });
    },
    lastDiagnostics(uri: string): PublishDiagnosticsParams | undefined {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics") {
          const p = n.params as PublishDiagnosticsParams;
          if (p.uri === uri) return p;
        }
      }
      return undefined;
    },
  };
}

function open(h: Harness, source: string): LspDiagnostic[] {
  h.notify("textDocument/didOpen", {
    textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
  });
  return h.lastDiagnostics(URI)!.diagnostics;
}

/**
 * The highlight set for the caret on `needle`'s first character (offset
 * `skip` characters in), as `text:kind` labels with the named kinds.
 */
function highlightsAt(
  h: Harness,
  source: string,
  needle: string,
  skip = 0,
): string[] {
  const offset = source.indexOf(needle) + skip;
  assert.ok(offset >= 0 && source.slice(offset).length > 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  const result = h.request("textDocument/documentHighlight", {
    textDocument: { uri: URI },
    position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
  }).result as DocumentHighlight[] | null;
  return (result ?? []).map((highlight) => {
    const text = source.slice(
      positionToOffset(source, highlight.range.start),
      positionToOffset(source, highlight.range.end),
    );
    const kind = highlight.kind === DocumentHighlightKind.Write
      ? "W"
      : highlight.kind === DocumentHighlightKind.Read
        ? "R"
        : undefined;
    return kind === undefined ? text : `${text}:${kind}`;
  });
}

describe("LSP documentHighlight across rich expressions", () => {
  const h = createHarness();

  const RICH_SOURCE = [
    "struct P {",
    "  x: i32,",
    "}",
    "fn main() -> i32 {",
    "  let mut x = 1;",
    "  let y = -x + x * 2;",
    "  let p = P { x: x + 1 };",
    "  x += y + p.x;",
    "  y + p.x",
    "}",
  ].join("\n");

  it("reads inside unary, binary and struct-literal positions join the set", () => {
    const diags = open(h, RICH_SOURCE);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The declaration, both operand reads, the struct literal's field VALUE
    // (the field name `x:` is a different symbol), and the compound target.
    assert.deepEqual(highlightsAt(h, RICH_SOURCE, "let mut x", "let mut ".length), [
      "x:W",
      "x:R",
      "x:R",
      "x:R",
      "x:W",
    ]);
    assert.deepEqual(highlightsAt(h, RICH_SOURCE, "let y", "let ".length), [
      "y:W",
      "y:R",
      "y:R",
    ]);
    assert.deepEqual(highlightsAt(h, RICH_SOURCE, "let p", "let ".length), [
      "p:W",
      "p:R",
      "p:R",
    ]);
  });

  it("an enum payload binding, a match guard and a closure parameter highlight unkinded", () => {
    const source = [
      "enum E {",
      "  A,",
      "  B(i32)",
      "}",
      "fn main() -> i32 {",
      "  let e = E::B(2);",
      "  let mut total = 0;",
      "  match e {",
      "    E::B(n) => {",
      "      total += n;",
      "    }",
      "    E::A => {",
      "      total += 1;",
      "    }",
      "  }",
      "  let mut k = 3;",
      "  match k {",
      "    v if v > 2 => {",
      "      total += v;",
      "    }",
      "    _ => {",
      "      total += 0;",
      "    }",
      "  }",
      "  let f = fn(a: i32) -> i32 {",
      "    a + total",
      "  };",
      "  f(total) + total",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The variant's payload binding: the pattern occurrence carries no kind,
    // its body use is a read.
    assert.deepEqual(highlightsAt(h, source, "E::B(n)", "E::B(".length), ["n", "n:R"]);
    // The guard's binding: pattern, the guard's own read, the body's read.
    assert.deepEqual(highlightsAt(h, source, "v if v > 2"), ["v", "v:R", "v:R"]);
    // A closure's parameter: the parameter and its body read.
    assert.deepEqual(highlightsAt(h, source, "fn(a: i32)", "fn(".length), ["a", "a:R"]);
    // The closure VALUE: its let is a write, the call a read.
    assert.deepEqual(highlightsAt(h, source, "let f =", "let ".length), ["f:W", "f:R"]);
  });

  it("occurrences survive a `?` chain and a cast into a call argument", () => {
    const source = [
      "fn inner() -> Result[i32, string] {",
      "  Result::Ok(1)",
      "}",
      "fn load() -> Result[i32, string] {",
      "  let v = inner()?;",
      "  let w = v as i64;",
      "  Result::Ok(w as i32)",
      "}",
      "fn main() -> i32 {",
      "  match load() {",
      "    Result::Ok(v) => v,",
      "    Result::Err(_) => 0,",
      "  }",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // A plain fn's name: the declaration carries no kind, the call is a read.
    assert.deepEqual(highlightsAt(h, source, "= inner()", "= ".length), ["inner", "inner:R"]);
    // The `?`'s receiver chain: the binding and its cast read.
    assert.deepEqual(highlightsAt(h, source, "let v =", "let ".length), ["v:W", "v:R"]);
    // The cast feeding a call argument.
    assert.deepEqual(highlightsAt(h, source, "let w =", "let ".length), ["w:W", "w:R"]);
  });
});

// Interpolation occurrences were once invisible to the occurrence index
// (found by the coverage lane, pinned here as a skipped repro and since
// fixed): a whole interpolated string lexes as one StringLit token, so the
// token-driven walk never saw the identifier uses a `${...}` part carries —
// documentHighlight missed the read, rename left the old name inside the
// string, and the renamed program failed `rho check` with
// `undefined variable 'x'`. These tests pin the fixed behavior across
// highlight, rename (the renamed text re-checked by the real checker as a
// fresh document), definition and hover, from the declaration's caret and
// from the interpolation's own.
describe("occurrences across interpolation parts", () => {
  /** A rename response's single file's edits, in response order. */
  interface RenameEdit {
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    newText: string;
  }

  /** The edits of the rename at `needle`'s caret (`skip` characters in). */
  function renameAt(
    h: Harness,
    source: string,
    needle: string,
    skip: number,
    newName: string,
  ): RenameEdit[] {
    const offset = source.indexOf(needle) + skip;
    const lines = source.slice(0, offset).split("\n");
    const resp = h.request("textDocument/rename", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
      newName,
    });
    const edit = resp.result as { documentChanges: Array<{ edits: RenameEdit[] }> } | null;
    assert.ok(edit !== null, `rename must answer at '${needle}'`);
    return edit.documentChanges[0]!.edits;
  }

  /** Apply a rename's edits to `source`, the way an editor would. */
  function applyRename(source: string, edits: RenameEdit[]): string {
    let renamed = source;
    const sorted = [...edits].sort(
      (a, b) =>
        positionToOffset(source, b.range.start) - positionToOffset(source, a.range.start),
    );
    for (const e of sorted) {
      const s = positionToOffset(source, e.range.start);
      const end = positionToOffset(source, e.range.end);
      renamed = renamed.slice(0, s) + e.newText + renamed.slice(end);
    }
    return renamed;
  }

  let checkedFiles = 0;
  /**
   * The diagnostics of `source` through the real checker, as a fresh
   * document: a rename's result must compile on its own, so the renamed text
   * is opened under its own URI and its published diagnostics inspected.
   */
  function checkAsNewDocument(h: Harness, source: string): LspDiagnostic[] {
    checkedFiles++;
    const uri = `file:///workspace/highlight-edges-renamed-${checkedFiles}.rho`;
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });
    return h.lastDiagnostics(uri)!.diagnostics;
  }

  /** The caret position of `needle`'s first character (`skip` characters in). */
  function caretAt(source: string, needle: string, skip: number): { line: number; character: number } {
    const offset = source.indexOf(needle) + skip;
    const lines = source.slice(0, offset).split("\n");
    return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
  }

  it("a read inside ${...} highlights and renames with the rest, and the renamed program compiles", () => {
    const h = createHarness();
    const source = [
      "struct P {",
      "  x: i32,",
      "}",
      "fn main() -> i32 {",
      "  let mut x = 1;",
      "  let y = -x + x * 2;",
      "  let p = P { x: x + 1 };",
      '  let z = "v=${x}";',
      "  x += y + p.x + z.len();",
      "  y + p.x",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The declaration, both operand reads, the struct literal's field value,
    // the interpolation read (between the other reads and the compound
    // target, in source order) and the compound target.
    assert.deepEqual(highlightsAt(h, source, "let mut x", "let mut ".length), [
      "x:W",
      "x:R",
      "x:R",
      "x:R",
      "x:R", // the interpolation read
      "x:W",
    ]);
    const edits = renameAt(h, source, "let mut x", "let mut ".length, "xx");
    assert.equal(edits.length, 6, "every occurrence renames, the interpolation's included");
    const renamed = applyRename(source, edits);
    assert.ok(!renamed.includes("${x}"), "the interpolation reads the new name");
    assert.ok(renamed.includes('"v=${xx}"'), "the interpolation's edit lands inside the string");
    assert.deepEqual(
      checkAsNewDocument(h, renamed),
      [],
      "the renamed program still type-checks",
    );
  });

  it("both reads of a multi-part interpolation join the set, from the declaration and from inside the string", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let mut x = 1;",
      '  let s = "used ${x} twice ${x}!";',
      "  x += s.len();",
      "  x",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // Literal text before, between and after the two parts; each part's read
    // joins the set in source order, between the write and the compound
    // write, with the tail's read last.
    const expected = ["x:W", "x:R", "x:R", "x:W", "x:R"];
    assert.deepEqual(highlightsAt(h, source, "let mut x", "let mut ".length), expected);
    // The caret on either part's own read: the same set comes back.
    assert.deepEqual(highlightsAt(h, source, "used ${x}", "used ${".length), expected);
    assert.deepEqual(highlightsAt(h, source, "twice ${x}", "twice ${".length), expected);
  });

  it("renaming across a member access moves the interpolation's receiver, not the field, and the result compiles", () => {
    const h = createHarness();
    const source = [
      "struct P {",
      "  name: string,",
      "}",
      "fn main() -> i32 {",
      '  let p = P { name: "rho" };',
      '  let s = "hi ${p.name}!";',
      "  s.len() + p.name.len()",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The receiver `p` highlights from its declaration: the write, the
    // interpolation's read and the method call's read — never the field.
    assert.deepEqual(highlightsAt(h, source, "let p", "let ".length), [
      "p:W",
      "p:R",
      "p:R",
    ]);
    const edits = renameAt(h, source, "let p", "let ".length, "q");
    assert.equal(edits.length, 3, "declaration, interpolation receiver and call receiver");
    const renamed = applyRename(source, edits);
    assert.ok(renamed.includes('"hi ${q.name}!"'), "the receiver moved inside the string");
    assert.ok(renamed.includes("name:"), "the field name stays untouched");
    assert.deepEqual(checkAsNewDocument(h, renamed), [], "the renamed program type-checks");
    // The field name inside the interpolation is not renamable, exactly like
    // a field access outside a string; neither is the caret on the dot —
    // the separator owns it, not the receiver whose tail it touches.
    const resp = h.request("textDocument/prepareRename", {
      textDocument: { uri: URI },
      position: caretAt(source, "${p.name}", "${p.".length),
    });
    assert.equal(resp.result, null, "a field name inside an interpolation is not renamable");
    const dot = h.request("textDocument/prepareRename", {
      textDocument: { uri: URI },
      position: caretAt(source, "${p.name}", "${p".length),
    });
    assert.equal(dot.result, null, "the dot between receiver and field renames nothing");
  });

  it("definition and hover from an interpolation read reach the binding", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let mut x = 1;",
      '  let s = "x is ${x}";',
      "  s.len() + x",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    const read = caretAt(source, "${x}", "${".length);
    const readOffset = positionToOffset(source, read);
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: read,
    }).result as { contents: { value: string }; range: { start: { line: number; character: number } } } | null;
    assert.ok(hover !== null, "the interpolation read hovers");
    assert.ok(hover.contents.value.includes("let mut x: i32"), "hover shows the binding");
    // The hover range marks the string's `x`, not the whole literal.
    assert.deepEqual(
      positionToOffset(source, hover.range.start),
      readOffset,
      "the hover range marks the string's `x`",
    );
    const def = h.request("textDocument/definition", {
      textDocument: { uri: URI },
      position: read,
    }).result as { uri: string; range: { start: { line: number; character: number } } } | null;
    assert.ok(def !== null, "the interpolation read has a definition");
    assert.deepEqual(def.range, {
      start: { line: 1, character: 10 },
      end: { line: 1, character: 11 },
    }, "definition lands on the declaration's name");
  });

  it("a string interpolated inside a part keeps its own uses in the set", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let x = 1;",
      '  let s = "a${"inner ${x}"}b";',
      "  s.len() + x",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The nested string's read joins the declaration's set.
    assert.deepEqual(highlightsAt(h, source, "let x", "let ".length), ["x:W", "x:R", "x:R"]);
    const edits = renameAt(h, source, "let x", "let ".length, "y");
    assert.equal(edits.length, 3, "the nested interpolation's use renames too");
    const renamed = applyRename(source, edits);
    assert.ok(renamed.includes('"a${"inner ${y}"}b"'), "the innermost use moved");
    assert.deepEqual(checkAsNewDocument(h, renamed), [], "the renamed program type-checks");
  });
});
