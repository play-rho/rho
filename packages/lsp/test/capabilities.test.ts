import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  type CodeAction,
  type LspDiagnostic,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type PublishDiagnosticsParams,
  type SemanticTokens,
  type WorkspaceSymbolInfo,
} from "../src/handlers.js";
import { symbolQueryMatches } from "../src/analysis/index.js";
import { check } from "@play-rho/compiler";

/**
 * The editing capabilities: semantic tokens, code actions, selection ranges,
 * range formatting, workspace symbols and the watched-file invalidation that
 * republishes an open importer's diagnostics. Every capability the server
 * advertises is driven through the real compiler here, and every quick fix
 * proves its edit by being applied to the source.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
  publishCount: (uri: string) => number;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  return {
    server,
    notifications,
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      if (resp.error !== undefined) {
        throw new Error(`${method} failed: ${resp.error.message}`);
      }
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
        if (n.method === "textDocument/publishDiagnostics") {
          const p = n.params as PublishDiagnosticsParams;
          if (p.uri === uri) return p;
        }
      }
      return undefined;
    },
    publishCount(uri: string): number {
      return notifications.filter(
        (n) =>
          n.method === "textDocument/publishDiagnostics" &&
          (n.params as PublishDiagnosticsParams).uri === uri,
      ).length;
    },
  };
}

/** The 0-based position of `needle`'s first occurrence. */
function positionOf(source: string, needle: string): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** One TextEdit applied over the source, last first. */
function applyEdits(source: string, edits: LspTextEdit[]): string {
  const ordered = [...edits].sort((a, b) => {
    const at = (p: LspPosition): number => {
      let offset = 0;
      for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
      return offset + p.character;
    };
    return at(b.range.start) - at(a.range.start);
  });
  let result = source;
  for (const edit of ordered) {
    const at = (p: LspPosition): number => {
      let offset = 0;
      for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
      return offset + p.character;
    };
    result = result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Semantic tokens
// ---------------------------------------------------------------------------

const TOKEN_FIXTURE = [
  "// ledger",
  "struct Point {",
  "  x: i32,",
  "}",
  "",
  "enum Color {",
  "  Red,",
  "  Rgb(i32),",
  "}",
  "",
  "fn add(a: i32, b: i32) -> i32 {",
  "  let mut total = a + b;",
  "  let s = \"hello\";",
  "  /* note */",
  "  total += 1;",
  "  s",
  "}",
  "",
].join("\n");

interface DecodedToken {
  line: number;
  character: number;
  length: number;
  type: string;
  modifiers: string[];
}

function decode(data: number[]): DecodedToken[] {
  const tokens: DecodedToken[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    if (data[i] !== 0) character = 0;
    line += data[i]!;
    character += data[i + 1]!;
    tokens.push({
      line,
      character,
      length: data[i + 2]!,
      type: SEMANTIC_TOKEN_TYPES[data[i + 3]!]!,
      modifiers: SEMANTIC_TOKEN_MODIFIERS.filter(
        (_, bit) => ((data[i + 4] ?? 0) & (1 << bit)) !== 0,
      ),
    });
  }
  return tokens;
}

describe("semantic tokens", () => {
  it("advertises the legend, full mode, incremental delta and range on initialize", () => {
    const h = createHarness();
    const result = h.request("initialize", { capabilities: {} });
    assert.deepEqual(result.capabilities.semanticTokensProvider, {
      legend: {
        tokenTypes: SEMANTIC_TOKEN_TYPES,
        tokenModifiers: SEMANTIC_TOKEN_MODIFIERS,
      },
      full: { delta: true },
      range: true,
    });
    assert.deepEqual(result.capabilities.selectionRangeProvider, true);
    assert.deepEqual(result.capabilities.documentRangeFormattingProvider, true);
    assert.deepEqual(result.capabilities.workspaceSymbolProvider, true);
    assert.deepEqual(result.capabilities.codeActionProvider, {
      codeActionKinds: ["quickfix", "refactor.inline", "refactor.extract", "source.organizeImports"],
    });
    assert.deepEqual(result.capabilities.implementationProvider, true);
    assert.deepEqual(result.capabilities.callHierarchyProvider, true);
    assert.deepEqual(result.capabilities.signatureHelpProvider, {
      triggerCharacters: ["(", ","],
    });
    assert.deepEqual(result.capabilities.documentLinkProvider, true);
    assert.deepEqual(result.capabilities.foldingRangeProvider, true);
  });

  it("classifies keywords, literals, operators and comments from the lexer spans", () => {
    const h = createHarness();
    const uri = "file:///workspace/tokens.rho";
    h.open(uri, TOKEN_FIXTURE);

    const result = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    }) as SemanticTokens;
    const tokens = decode(result.data);

    const at = (line: number, character: number): DecodedToken =>
      tokens.find((t) => t.line === line && t.character === character)!;
    const textLine = (line: number): string => TOKEN_FIXTURE.split("\n")[line]!;
    const expect = (token: DecodedToken | undefined, type: string, text: string): void => {
      assert.ok(token !== undefined, `no token at the expected spot for '${text}'`);
      assert.equal(token.type, type, `'${text}' should be a ${type}`);
      assert.equal(token.length, text.length, `'${text}' length`);
    };

    expect(at(0, 0), "comment", "// ledger");
    expect(at(1, 0), "keyword", "struct");
    expect(at(1, 7), "struct", "Point");
    assert.deepEqual(at(1, 7)!.modifiers, ["declaration"]);
    expect(at(2, 2), "property", "x");
    expect(at(2, 5), "type", "i32");
    expect(at(5, 0), "keyword", "enum");
    expect(at(5, 5), "enum", "Color");
    expect(at(6, 2), "enumMember", "Red");
    expect(at(7, 2), "enumMember", "Rgb");
    expect(at(7, 6), "type", "i32");
    expect(at(10, 0), "keyword", "fn");
    expect(at(10, 3), "function", "add");
    expect(at(10, 7), "parameter", "a");
    expect(at(10, 10), "type", "i32", );
    expect(at(10, 15), "parameter", "b");
    expect(at(11, 2), "keyword", "let");
    expect(at(11, 6), "keyword", "mut");
    const total = at(11, 10);
    expect(total, "variable", "total");
    assert.deepEqual(
      [...total.modifiers].sort(),
      ["declaration", "modification"],
      "a `let mut` binding declares and is mutable",
    );
    expect(at(11, 18), "parameter", "a");
    expect(at(11, 22), "parameter", "b");
    expect(at(12, 10), "string", '"hello"');
    expect(at(13, 2), "comment", "/* note */");
    expect(at(14, 2), "variable", "total");
    assert.deepEqual(
      at(14, 2)!.modifiers,
      ["modification"],
      "every occurrence of a mutable binding reads as mutable",
    );
    expect(at(14, 8), "operator", "+=");
    expect(at(14, 11), "number", "1");
    expect(at(15, 2), "variable", "s");

    // Nothing overlaps and everything is in order.
    for (let i = 1; i < tokens.length; i++) {
      const previous = tokens[i - 1]!;
      const current = tokens[i]!;
      const ordered =
        previous.line < current.line ||
        previous.character + previous.length <= current.character;
      assert.ok(ordered, `token ${i} (${current.type}) overlaps its predecessor`);
      assert.equal(
        textLine(current.line).slice(current.character, current.character + current.length).length,
        current.length,
        "a token must stay inside its line",
      );
    }
  });

  it("classifies uses: calls, methods, fields, qualified paths and namespaces", () => {
    const h = createHarness();
    const uri = "file:///workspace/uses.rho";
    const clean = [
      "struct Vec3 { a: i32, b: i32 }",
      "",
      "enum Tone { High, Low }",
      "",
      "fn make() -> Vec3 {",
      "  Vec3 { a: 1, b: 2 }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let v = make();",
      "  let t = Tone.High;",
      "  v.a + 0",
      "}",
      "",
      "fn pick[T](flag: bool, a: T, b: T) -> T {",
      "  let mut xs: Array[T] = Array.new();",
      "  xs.push(a)",
      "}",
      "",
    ].join("\n");
    h.open(uri, clean);

    const result = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    }) as SemanticTokens;
    const tokens = decode(result.data);
    const at = (line: number, character: number): DecodedToken =>
      tokens.find((t) => t.line === line && t.character === character)!;

    // The struct literal's name is a type, its fields properties.
    assert.equal(at(5, 2)?.type, "struct", "Vec3 literal name");
    assert.equal(at(5, 9)?.type, "property", "literal field `a`");
    assert.deepEqual(at(5, 9)?.modifiers, [], "a literal field is a use, not a declaration");
    // The call site resolves to the declaration.
    assert.equal(at(9, 10)?.type, "function", "`make()` callee");
    // The qualified variant: enum, member.
    assert.equal(at(10, 10)?.type, "enum", "`Tone.High` enum segment");
    assert.equal(at(10, 15)?.type, "enumMember", "`Tone.High` variant segment");
    // Field access reads as a property, the receiver as a variable.
    assert.equal(at(11, 2)?.type, "variable", "`v.a` receiver");
    assert.equal(at(11, 4)?.type, "property", "`v.a` field");
    // Type parameters: in their list and in every type position they fill.
    assert.equal(at(14, 8)?.type, "typeParameter", "`pick[T]`'s parameter");
    assert.equal(at(14, 23)?.type, "parameter", "`a` is a parameter");
    assert.equal(at(14, 26)?.type, "typeParameter", "`a: T`'s type");
    assert.equal(at(14, 32)?.type, "typeParameter", "`b: T`'s type");
    assert.equal(at(15, 20)?.type, "typeParameter", "`Array[T]`'s argument");
    // A call after a dot is a method.
    assert.equal(at(16, 5)?.type, "method", "`xs.push(a)`");
  });

  it("highlights only the requested document of a multi-file project", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-tokens-"));
    try {
      const vecPath = join(dir, "vec.rho");
      writeFileSync(vecPath, "pub struct Cell { value: i32 }\n");
      const mainPath = join(dir, "main.rho");
      const mainSource = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let c = vec.Cell { value: 3 };",
        "  c.value",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, `${mainSource}`);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, mainSource);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

      const result = h.request("textDocument/semanticTokens/full", {
        textDocument: { uri },
      }) as SemanticTokens;
      const tokens = decode(result.data);
      // The qualified module segment namespaces, the imported struct types,
      // and everything stays inside this document's own coordinates.
      const at = (line: number, character: number): DecodedToken =>
        tokens.find((t) => t.line === line && t.character === character)!;
      assert.equal(at(3, 10)?.type, "namespace", "`vec` is a namespace");
      assert.equal(at(3, 14)?.type, "struct", "the imported struct");
      assert.equal(at(3, 21)?.type, "property", "the literal field");
      const maximumLine = Math.max(...tokens.map((t) => t.line));
      assert.ok(maximumLine <= 5, "the requested document only: nothing past its own last line");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers an unknown document with null and survives a broken one", () => {
    const h = createHarness();
    assert.equal(
      h.request("textDocument/semanticTokens/full", { textDocument: { uri: "file:///none.rho" } }),
      null,
    );
    const uri = "file:///workspace/broken-tokens.rho";
    h.open(uri, "fn f() -> i32 { return x; }\n");
    const result = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    }) as SemanticTokens;
    const tokens = decode(result.data);
    assert.ok(tokens.some((t) => t.type === "keyword"), "the broken file still highlights");
    // The unknown name stays uncolored rather than misclassified.
    assert.ok(!tokens.some((t) => t.type === "variable" && t.line === 0 && t.character === 21));
  });

  const RANGE_URI = "file:///workspace/range-tokens.rho";
  const RANGE_SOURCE = [
    "struct Point {",
    "  x: f64,",
    "}",
    "",
    "fn scale(p: Point, k: f64) -> f64 {",
    "  let t = p;",
    "  t.x * k",
    "}",
    "",
  ].join("\n");

  function decodeAbsolute(data: number[]): Array<{ line: number; character: number; length: number; type: string }> {
    const tokens = [];
    let line = 0;
    let character = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
      if (data[i]! !== 0) character = 0;
      line += data[i]!;
      character += data[i + 1]!;
      tokens.push({ line, character, length: data[i + 2]!, type: SEMANTIC_TOKEN_TYPES[data[i + 3]!]! });
    }
    return tokens;
  }

  it("answers range requests with only the tokens inside the requested window", () => {
    const h = createHarness();
    h.open(RANGE_URI, RANGE_SOURCE);
    assert.deepEqual(h.lastDiagnostics(RANGE_URI)?.diagnostics.map((d) => d.message), []);
    const full = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri: RANGE_URI },
    }) as SemanticTokens;
    const absolute = decodeAbsolute(full.data);
    // One line's window: exactly the tokens that start on that line.
    const ranged = h.request("textDocument/semanticTokens/range", {
      textDocument: { uri: RANGE_URI },
      range: { start: { line: 5, character: 0 }, end: { line: 5, character: 12 } },
    }) as SemanticTokens;
    const rangedAbsolute = decodeAbsolute(ranged.data);
    const expected = absolute.filter((t) => t.line === 5 && t.character <= 12);
    assert.ok(expected.length > 0, JSON.stringify(absolute));
    assert.deepEqual(rangedAbsolute, expected, JSON.stringify(rangedAbsolute));
    // The whole-document range answers everything.
    const all = h.request("textDocument/semanticTokens/range", {
      textDocument: { uri: RANGE_URI },
      range: { start: { line: 0, character: 0 }, end: { line: 8, character: 0 } },
    }) as SemanticTokens;
    assert.deepEqual(decodeAbsolute(all.data), absolute);
    // An unknown document answers null like the full request does.
    assert.equal(
      h.request("textDocument/semanticTokens/range", { textDocument: { uri: "file:///none.rho" } }),
      null,
    );
  });

  it("answers delta requests with one splice over the changed tokens", () => {
    const h = createHarness();
    h.open(RANGE_URI, RANGE_SOURCE);
    assert.deepEqual(h.lastDiagnostics(RANGE_URI)?.diagnostics.map((d) => d.message), []);
    const first = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri: RANGE_URI },
    }) as SemanticTokens;
    assert.ok(first.resultId !== undefined, "the full answer carries the incremental sync's resultId");
    const second = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri: RANGE_URI },
    }) as SemanticTokens;
    assert.notEqual(second.resultId, first.resultId, "every full answer mints a fresh id");

    // A changed document's delta names exactly the changed tokens: apply the
    // edit onto the cached stream and the result must equal the fresh full
    // answer. The delta is requested BEFORE the comparison full, so its
    // base is still the client's named result.
    h.notify("textDocument/didChange", {
      textDocument: { uri: RANGE_URI, version: 2 },
      contentChanges: [{ text: RANGE_SOURCE.replace("t.x * k", "t.x + k") }],
    });
    assert.deepEqual(h.lastDiagnostics(RANGE_URI)?.diagnostics.map((d) => d.message), []);
    const delta = h.request("textDocument/semanticTokens/full/delta", {
      textDocument: { uri: RANGE_URI },
      previousResultId: second.resultId,
    }) as { resultId: string; edits: Array<{ start: number; deleteCount: number; data?: number[] }> };
    assert.ok(delta.resultId !== undefined, "the delta carries the id the next delta builds on");
    assert.notEqual(delta.resultId, second.resultId, "a new result mints a new id");
    const third = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri: RANGE_URI },
    }) as SemanticTokens;
    const applied = [
      ...second.data!.slice(0, delta.edits[0]!.start),
      ...(delta.edits[0]!.data ?? []),
      ...second.data!.slice(delta.edits[0]!.start + delta.edits[0]!.deleteCount),
    ];
    assert.deepEqual(applied, third.data, "the splice reconstructs the fresh stream exactly");

    // An unchanged document's delta is the empty edit (the base is the
    // answer the comparison full just minted).
    const unchanged = h.request("textDocument/semanticTokens/full/delta", {
      textDocument: { uri: RANGE_URI },
      previousResultId: third.resultId,
    }) as { resultId: string; edits: Array<{ start: number; deleteCount: number; data?: number[] }> };
    assert.deepEqual(unchanged.edits, [{ start: third.data!.length, deleteCount: 0 }], JSON.stringify(unchanged.edits));

    // An id the cache does not hold answers the FULL result — the protocol's
    // "compute from scratch" spelling for a delta request.
    const fullAgain = h.request("textDocument/semanticTokens/full/delta", {
      textDocument: { uri: RANGE_URI },
      previousResultId: "stale",
    }) as SemanticTokens;
    assert.deepEqual(fullAgain.data, third.data, "the full answer the stale id falls back to");
    assert.ok(fullAgain.resultId !== undefined && fullAgain.resultId !== third.resultId,
      "the fallback still mints its own id for the next delta");
    // An unknown document answers null like the other token requests do.
    assert.equal(
      h.request("textDocument/semanticTokens/full/delta", { textDocument: { uri: "file:///none.rho" } }),
      null,
    );
  });
});

// ---------------------------------------------------------------------------
// Code actions
// ---------------------------------------------------------------------------

describe("code actions", () => {
  const MISSING_DOC_URI = "file:///workspace/undocumented.rho";
  const MISSING_DOC_SOURCE = [
    "pub fn area(w: i32, h: i32) -> i32 {",
    "  w * h",
    "}",
    "",
    "fn main() -> i32 {",
    "  0",
    "}",
    "",
  ].join("\n");

  it("the missing-doc lint publishes W0010 for the open buffer and its quick fix yields compiling code", () => {
    const h = createHarness();
    h.open(MISSING_DOC_URI, MISSING_DOC_SOURCE);
    const published = h.lastDiagnostics(MISSING_DOC_URI)?.diagnostics ?? [];
    const hit = published.find((d) => d.code === "W0010");
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => d.code)));
    assert.match(hit.message, /'area' carries no doc paragraph/);

    const actions = actionsIn(h, MISSING_DOC_URI, hit);
    const fix = actions.find((action) => action.title === "Add the /// doc paragraph for 'area'");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(fix.kind, "quickfix");
    const edits = fix.edit.changes[MISSING_DOC_URI]!;
    assert.equal(edits.length, 1);
    const fixed = applyEdits(MISSING_DOC_SOURCE, edits);
    assert.ok(fixed.includes("/// Describe fn `area`."), fixed);
    // The inserted skeleton is a comment: the fixed buffer still compiles,
    // and the lint goes quiet on it.
    const rechecked = check(fixed, { lints: { all: true } });
    assert.equal(
      rechecked.diagnostics.some((d) => d.code === "W0010"),
      false,
      JSON.stringify(rechecked.diagnostics.map((d) => [d.code, d.message])),
    );
  });

  const TURBOFISH_URI = "file:///workspace/turbofish.rho";
  const TURBOFISH_SOURCE = [
    "fn fib(n: i32) -> i32 {",
    "  n",
    "}",
    "",
    "fn main() -> i32 {",
    "  fib[i32](5)",
    "}",
    "",
  ].join("\n");

  /** The code actions the client would ask for over one diagnostic. */
  function actionsIn(h: Harness, uri: string, diagnostic: LspDiagnostic): CodeAction[] {
    const line = diagnostic.range.start.line;
    return h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line, character: 0 }, end: { line, character: 400 } },
      context: { diagnostics: [diagnostic] },
    }) as CodeAction[];
  }

  /** The code actions the client would ask for over `needle`'s line. */
  function actionsOver(h: Harness, uri: string, source: string, needle: string): CodeAction[] {
    const line = source.split("\n").findIndex((text) => text.includes(needle));
    assert.ok(line >= 0, `fixture must contain '${needle}'`);
    const published = h.lastDiagnostics(uri)!;
    const lineDiagnostics = published.diagnostics.filter(
      (d) => d.range.start.line === line,
    );
    return h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line, character: 0 }, end: { line, character: 200 } },
      context: { diagnostics: lineDiagnostics },
    }) as CodeAction[];
  }

  it("a list a non-generic callee cannot take gets a fix deleting the bracket group", () => {
    const h = createHarness();
    h.open(TURBOFISH_URI, TURBOFISH_SOURCE);
    assert.ok((h.lastDiagnostics(TURBOFISH_URI)?.diagnostics.length ?? 0) >= 1);

    const actions = actionsOver(h, TURBOFISH_URI, TURBOFISH_SOURCE, "fib[i32]");
    const fix = actions.find((action) => action.title.includes("Remove explicit type arguments"));
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(fix.kind, "quickfix");
    assert.equal(fix.diagnostics?.length, 1);
    const edits = fix.edit.changes[TURBOFISH_URI]!;
    assert.equal(edits.length, 1);
    const fixed = applyEdits(TURBOFISH_SOURCE, edits);
    assert.ok(fixed.includes("fib(5)"), `the call stays: ${JSON.stringify(fixed)}`);
    assert.ok(!fixed.includes("[i32]"), "the type arguments are gone");
  });

  it("refuses the bracket-group fix when the tokens do not spell a typed call", () => {
    const h = createHarness();
    const uri = "file:///workspace/stale-turbofish.rho";
    const source = ["fn main() -> i32 {", "  let arr: Array[i32] = Array.new();", "  arr[0]", "}", ""].join("\n");
    h.open(uri, source);
    assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

    // A fabricated diagnostic whose message smells like the typed-call
    // refusal but whose range sits on an ordinary index: the token shape refuses.
    const stale: LspDiagnostic = {
      range: { start: { line: 2, character: 7 }, end: { line: 2, character: 8 } },
      severity: 1,
      message:
        "if 'i32' is meant as an explicit type argument: it belongs on a generic call — 'x[i32](...)' — not on this index",
    };
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: stale.range,
      context: { diagnostics: [stale] },
    }) as CodeAction[];
    assert.deepEqual(
      actions.filter((action) => action.title.includes("Remove explicit type arguments")),
      [],
      "no bracket-group deletion without name[...]( after it",
    );
  });

  it("the rename fix matches on the diagnostic's data, never on the message text", () => {
    // A clean document (its own analysis produces no diagnostics), so every
    // fix below comes from the fabricated context diagnostic alone.
    const h = createHarness();
    const uri = "file:///workspace/data-match.rho";
    const source = [
      "fn main() -> i32 {",
      "  let valu = 1;",
      "  let used = 2;",
      "  let total = valu + used;",
      "  return total;",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

    // A fabricated diagnostic that CARRIES the data the compiler attaches:
    // the fix fires, matched through `data` alone.
    const withData: LspDiagnostic = {
      range: { start: { line: 3, character: 14 }, end: { line: 3, character: 18 } },
      severity: 1,
      message: "some other voice entirely",
      data: { fix: "rename", name: "valu", suggested: "used" },
    };
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: withData.range,
      context: { diagnostics: [withData] },
    }) as CodeAction[];
    const fix = actions.find((action) => action.title === "Did you mean 'used'?");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));

    // The did-you-mean message text WITHOUT the data: no fix. The shape
    // lives in the structured field, so a message that merely smells like
    // the refusal (an older echo, another producer) never earns a
    // mechanical edit.
    const messageOnly: LspDiagnostic = {
      range: { start: { line: 3, character: 14 }, end: { line: 3, character: 18 } },
      severity: 1,
      message: "undefined variable 'valu' — did you mean 'used'?",
    };
    const bare = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: messageOnly.range,
      context: { diagnostics: [messageOnly] },
    }) as CodeAction[];
    assert.deepEqual(
      bare.filter((action) => action.title.startsWith("Did you mean")),
      [],
      "no rename fix without the structured data",
    );
  });

  it("an unknown name with exactly one close candidate renames to it", () => {
    const h = createHarness();
    const uri = "file:///workspace/typo.rho";
    const source = ["fn main() -> i32 {", "  let valu = 1;", "  value", "}", ""].join("\n");
    h.open(uri, source);
    const actions = actionsOver(h, uri, source, "value");
    const fix = actions.find((action) => action.title === "Did you mean 'valu'?");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix!.edit.changes[uri]!;
    const fixed = applyEdits(source, edits);
    assert.ok(fixed.includes("  valu\n}"), `the use renames: ${JSON.stringify(fixed)}`);
    assert.ok(fixed.includes("let valu = 1;"), "the declaration stays");
  });

  it("renames a misspelled declaration name to the builtin it meant", () => {
    const h = createHarness();
    const uri = "file:///workspace/typo-builtin.rho";
    const source = ["fn main() -> i32 {", "  printlnx(\"hi\")", "  0", "}", ""].join("\n");
    h.open(uri, source);
    const actions = actionsOver(h, uri, source, "printlnx");
    const fix = actions.find((action) => action.title === "Did you mean 'println'?");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix!.edit.changes[uri]!;
    assert.ok(applyEdits(source, edits).includes("println("));
  });

  it("two equally close candidates and no candidate refuse the rename fix", () => {
    const h = createHarness();
    const tieUri = "file:///workspace/tie.rho";
    const tieSource = [
      "fn abcd() -> i32 { 1 }",
      "fn abce() -> i32 { 2 }",
      "fn main() -> i32 {",
      "  abcf()",
      "}",
      "",
    ].join("\n");
    h.open(tieUri, tieSource);
    const tieActions = actionsOver(h, tieUri, tieSource, "abcf");
    assert.deepEqual(
      tieActions.filter((action) => action.title.startsWith("Did you mean")),
      [],
      "a tie is a guess, not a mechanical fix",
    );

    const farUri = "file:///workspace/far.rho";
    const farSource = ["fn main() -> i32 {", "  qqqqqqqq()", "}", ""].join("\n");
    h.open(farUri, farSource);
    const farActions = actionsOver(h, farUri, farSource, "qqqqqqqq");
    assert.deepEqual(
      farActions.filter((action) => action.title.startsWith("Did you mean")),
      [],
      "no candidate within the similarity bar, no fix",
    );
  });

  it("a snake_case fn gets a rename fix whose application clears the warning", () => {
    const h = createHarness();
    const uri = "file:///workspace/naming-fn.rho";
    const source = [
      "fn bad_name(n: i32) -> i32 {",
      "  n",
      "}",
      "",
      "fn main() -> i32 {",
      "  bad_name(1)",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    assert.ok(
      h.lastDiagnostics(uri)!.diagnostics.some((d) => d.code === "W0002"),
      "the naming warning publishes",
    );
    const actions = actionsOver(h, uri, source, "bad_name");
    const fix = actions.find((action) => action.title === "Rename to 'badName'");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(fix.kind, "quickfix");
    assert.equal(fix.diagnostics?.length, 1);
    const edits = fix!.edit.changes[uri]!;
    assert.equal(edits.length, 2, "the declaration and the call site");
    const fixed = applyEdits(source, edits);
    assert.ok(fixed.includes("fn badName(n: i32) -> i32 {"), `the declaration renames: ${JSON.stringify(fixed)}`);
    assert.ok(fixed.includes("badName(1)"), "the call renames");
    // The applied edit is the program the server re-analyzes: the warning is
    // gone and nothing took its place.
    h.notify("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: fixed }],
    });
    assert.deepEqual(
      h.lastDiagnostics(uri)!.diagnostics,
      [],
      "the renamed program re-checks clean",
    );
  });

  it("a rename target that already names a declaration in scope refuses the fix", () => {
    const h = createHarness();
    const uri = "file:///workspace/naming-clash.rho";
    const source = [
      "fn bad_name() -> i32 { 1 }",
      "fn badName() -> i32 { 2 }",
      "fn main() -> i32 {",
      "  bad_name() + badName()",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    const actions = actionsOver(h, uri, source, "bad_name");
    assert.deepEqual(
      actions.filter((action) => action.title.startsWith("Rename to")),
      [],
      "a duplicate definition is not a mechanical fix",
    );
  });

  it("a lower-case type name renames to the PascalCase spelling the warning suggests", () => {
    const h = createHarness();
    const uri = "file:///workspace/naming-type.rho";
    const source = [
      "struct csv_data { x: i32 }",
      "fn main() -> i32 {",
      "  let p = csv_data { x: 1 };",
      "  return p.x;",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    const actions = actionsOver(h, uri, source, "csv_data");
    const fix = actions.find((action) => action.title === "Rename to 'CsvData'");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const fixed = applyEdits(source, fix!.edit.changes[uri]!);
    assert.ok(fixed.includes("struct CsvData { x: i32 }"), `the declaration renames: ${JSON.stringify(fixed)}`);
    assert.ok(fixed.includes("CsvData { x: 1 }"), "the literal renames");
    h.notify("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: fixed }],
    });
    assert.deepEqual(h.lastDiagnostics(uri)!.diagnostics, [], "the renamed program re-checks clean");
  });

  it("an enum member renames to its PascalCase spelling, qualified uses included", () => {
    const h = createHarness();
    const uri = "file:///workspace/naming-member.rho";
    const source = [
      "enum Json { good_value, Int(i64) }",
      "fn main() -> i32 {",
      "  let j = Json.good_value;",
      "  match j { Json.good_value => 1, Json.Int(_) => 2 }",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    const actions = actionsOver(h, uri, source, "good_value");
    const fix = actions.find((action) => action.title === "Rename to 'GoodValue'");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix!.edit.changes[uri]!;
    assert.equal(edits.length, 3, "the declaration and both qualified uses");
    const fixed = applyEdits(source, edits);
    assert.ok(fixed.includes("enum Json { GoodValue, Int(i64) }"), `the member renames: ${JSON.stringify(fixed)}`);
    assert.ok(fixed.includes("Json.GoodValue"), "the qualified uses rename, the enum stays");
    h.notify("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: fixed }],
    });
    assert.deepEqual(h.lastDiagnostics(uri)!.diagnostics, [], "the renamed program re-checks clean");
  });

  it("a suggestion that could not name a declaration refuses the fix", () => {
    const h = createHarness();
    // `_if` would suggest the keyword `if`; `__` suggests nothing at all. Both
    // warn without the `(write '...')` clause, so there is no rename to offer.
    const kwUri = "file:///workspace/naming-kw.rho";
    const kwSource = ["fn main() -> i32 {", "  let _if = 1;", "  return _if;", "}", ""].join("\n");
    h.open(kwUri, kwSource);
    assert.ok(
      h.lastDiagnostics(kwUri)!.diagnostics.some((d) => d.code === "W0002"),
      "the warning still publishes",
    );
    const kwActions = actionsOver(h, kwUri, kwSource, "_if");
    assert.deepEqual(
      kwActions.filter((action) => action.title.startsWith("Rename to")),
      [],
      "a keyword is not a rename target",
    );

    const underUri = "file:///workspace/naming-under.rho";
    const underSource = ["fn main() -> i32 {", "  let __ = 1;", "  0", "}", ""].join("\n");
    h.open(underUri, underSource);
    const underActions = actionsOver(h, underUri, underSource, "__");
    assert.deepEqual(
      underActions.filter((action) => action.title.startsWith("Rename to")),
      [],
      "a name of nothing but underscores has no suggestion",
    );
  });

  it("a stale W0002 diagnostic whose tokens do not spell the warned name refuses the fix", () => {
    const h = createHarness();
    const uri = "file:///workspace/naming-stale.rho";
    const source = ["fn main() -> i32 {", "  let other = 1;", "  other", "}", ""].join("\n");
    h.open(uri, source);
    // The client echoes a warning computed over an older buffer: the range
    // now sits on `other`, which spells something else entirely.
    const stale: LspDiagnostic = {
      range: { start: { line: 1, character: 6 }, end: { line: 1, character: 11 } },
      severity: 2,
      code: "W0002",
      source: "rho",
      message:
        "'stale_name' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'staleName')",
    };
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: stale.range,
      context: { diagnostics: [stale] },
    }) as CodeAction[];
    assert.deepEqual(
      actions.filter((action) => action.title.startsWith("Rename to")),
      [],
      "no rename over a token that moved",
    );
  });

  it("a name exactly one sibling exports gets an import insertion after the existing imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-import-"));
    try {
      writeFileSync(join(dir, "vec.rho"), "pub fn make(x: i32, y: i32) -> i32 {\n  x + y\n}\n");
      const mainPath = join(dir, "main.rho");
      const withoutImport = ["fn main() -> i32 {", "  make(1, 2)", "}", ""].join("\n");
      writeFileSync(mainPath, withoutImport);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, withoutImport);
      let actions = actionsOver(h, uri, withoutImport, "make");
      let fix = actions.find((action) => action.title === 'Import "vec"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      let edits = fix!.edit.changes[uri]!;
      // Two edits: the import line, and the use qualified through the
      // imported module — the import alone leaves the name unreachable.
      assert.equal(edits.length, 2);
      assert.deepEqual(applyEdits(withoutImport, edits), [
        'import "vec";',
        "fn main() -> i32 {",
        "  vec.make(1, 2)",
        "}",
        "",
      ].join("\n"));

      // With an import already present, the new one lands after it.
      const withImport = ['import "side";', "", "fn main() -> i32 {", "  make(1, 2)", "}", ""].join("\n");
      writeFileSync(join(dir, "side.rho"), "fn side() -> i32 { 0 }\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: withImport }],
      });
      actions = actionsOver(h, uri, withImport, "make");
      fix = actions.find((action) => action.title === 'Import "vec"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      edits = fix!.edit.changes[uri]!;
      const spliced = applyEdits(withImport, edits);
      assert.match(spliced, /^import "side";\nimport "vec";\n\nfn main/, "inserted after the last import");
      assert.match(spliced, /vec.make\(1, 2\)/, "the use is qualified through the imported module");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("two sibling exporters, an already-imported exporter, and no disk file refuse the import", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-import-neg-"));
    try {
      writeFileSync(join(dir, "a.rho"), "pub fn helper() -> i32 { 1 }\n");
      writeFileSync(join(dir, "b.rho"), "pub fn helper() -> i32 { 2 }\n");
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  helper()", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      let actions = actionsOver(h, uri, source, "helper");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "two exporters: the offer would be a guess",
      );

      // Exactly one exporter left, but the document already imports it: the
      // name resolves qualified, so a bare use must not grow a second import.
      rmSync(join(dir, "b.rho"));
      const imported = ['import "a";', "", "fn main() -> i32 {", "  helper()", "}", ""].join("\n");
      writeFileSync(mainPath, imported);
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: imported }],
      });
      actions = actionsOver(h, uri, imported, "helper");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "an already-imported file is never offered again",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a diagnostic the requested range does not cover and unknown documents produce no quick fixes", () => {
    const h = createHarness();
    const uri = "file:///workspace/typo2.rho";
    const source = ["fn main() -> i32 {", "  let valu = 1;", "  value", "  0", "}", ""].join("\n");
    h.open(uri, source);
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line: 3, character: 0 }, end: { line: 3, character: 4 } },
      context: {},
    }) as CodeAction[];
    // The diagnostics-driven fixes answer nothing here (the unknown name is
    // on another line). The selection refactorings are not diagnostic-driven
    // and may still offer themselves; nothing diagnostic-based may appear.
    assert.deepEqual(
      actions.filter((a) => a.kind === "quickfix"),
      [],
      "the unknown name is on another line",
    );
    assert.deepEqual(
      h.request("textDocument/codeAction", { textDocument: { uri: "file:///none.rho" }, range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      }, context: {} }),
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// Watched files
// ---------------------------------------------------------------------------

describe("watched files", () => {
  function withProject(): { dir: string; uri: string; vecPath: string; vecUri: string; cPath: string; cUri: string; main: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-watch-"));
    const cPath = join(dir, "c.rho");
    writeFileSync(cPath, "pub fn deep() -> i32 { 7 }\n");
    const vecPath = join(dir, "vec.rho");
    writeFileSync(vecPath, 'import "c";\n\npub fn make(x: i32, y: i32) -> i32 {\n  x + y + c.deep()\n}\n');
    const mainPath = join(dir, "main.rho");
    const main = ['import "vec";', "", "fn main() -> i32 {", "  vec.make(1, 2)", "}", ""].join("\n");
    writeFileSync(mainPath, main);
    return {
      dir,
      uri: pathToFileURL(mainPath).href,
      vecPath,
      vecUri: pathToFileURL(vecPath).href,
      cPath,
      cUri: pathToFileURL(cPath).href,
      main,
    };
  }

  it("an edited dependency republishes the open importer, transitively", () => {
    const { dir, uri, vecPath, vecUri, cPath, cUri, main } = withProject();
    try {
      const h = createHarness();
      h.open(uri, main);
      assert.equal(h.publishCount(uri), 1);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

      // The direct dependency breaks on disk (it stays closed in the editor).
      writeFileSync(vecPath, 'import "c";\n\npub fn make(x: i32, y: i32) -> i32 {\n  x + y + ghost\n}\n');
      h.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: vecUri, type: 2 }] });
      assert.equal(h.publishCount(uri), 2, "the importer republished once");
      const published = h.lastDiagnostics(uri)?.diagnostics ?? [];
      assert.ok(
        published.some((d) => d.message.includes("ghost") && d.range.start.line === 0),
        `the error surfaces on the import line: ${JSON.stringify(published)}`,
      );

      // A transitive dependency (c.rho, pulled in by vec.rho) changes: the
      // importer republishes — still the ghost error, vec.rho stays broken.
      writeFileSync(cPath, "pub fn deep() -> i32 { 9 }\n");
      h.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: cUri, type: 2 }] });
      assert.equal(h.publishCount(uri), 3);
      assert.ok(
        (h.lastDiagnostics(uri)?.diagnostics ?? []).some((d) => d.message.includes("ghost")),
        "the direct dependency's error survives a transitive republish",
      );

      // The direct dependency heals: the importer clears.
      const healthyVec = 'import "c";\n\npub fn make(x: i32, y: i32) -> i32 {\n  x + y + c.deep()\n}\n';
      writeFileSync(vecPath, healthyVec);
      h.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: vecUri, type: 2 }] });
      assert.equal(h.publishCount(uri), 4);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a deleted dependency reports the unresolved import; unrelated changes do nothing", () => {
    const { dir, uri, vecPath, vecUri, main } = withProject();
    try {
      const h = createHarness();
      h.open(uri, main);
      const before = h.publishCount(uri);

      rmSync(vecPath);
      h.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: vecUri, type: 3 }] });
      assert.equal(h.publishCount(uri), before + 1);
      const published = h.lastDiagnostics(uri)?.diagnostics ?? [];
      assert.ok(
        published.some((d) => d.message.includes("cannot resolve import 'vec'")),
        `the deletion is a diagnostic on the import line: ${JSON.stringify(published)}`,
      );

      // An unrelated .rho file in the same directory changes: no republish.
      writeFileSync(join(dir, "stray.rho"), "fn stray() -> i32 { return nope; }\n");
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: pathToFileURL(join(dir, "stray.rho")).href, type: 1 }],
      });
      assert.equal(h.publishCount(uri), before + 1, "unrelated files never touch the importer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a change to the open document itself does not double-publish through the watcher", () => {
    const { dir, uri, vecPath, vecUri, main } = withProject();
    try {
      const h = createHarness();
      h.open(uri, main);
      const before = h.publishCount(uri);
      // vec.rho is imported; main.rho is the open document — a watcher event
      // for main.rho is skipped, its editor buffer owns the diagnostics.
      h.notify("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 2 }] });
      assert.equal(h.publishCount(uri), before);
      // Sanity: the dependency still republishes.
      writeFileSync(vecPath, 'import "c";\n\npub fn make(x: i32, y: i32) -> i32 {\n  x + y + ghost\n}\n');
      h.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: vecUri, type: 2 }] });
      assert.equal(h.publishCount(uri), before + 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("documents outside any project and malformed payloads are ignored", () => {
    const h = createHarness();
    h.open("file:///workspace/lonely.rho", "fn main() -> i32 {\n  0\n}\n");
    const before = h.publishCount("file:///workspace/lonely.rho");
    h.notify("workspace/didChangeWatchedFiles", {
      changes: [{ uri: "file:///workspace/other.rho", type: 2 }],
    });
    h.notify("workspace/didChangeWatchedFiles", {});
    h.notify("workspace/didChangeWatchedFiles", undefined);
    assert.equal(h.publishCount("file:///workspace/lonely.rho"), before);
  });
});

// ---------------------------------------------------------------------------
// Selection ranges
// ---------------------------------------------------------------------------

describe("selection ranges", () => {
  it("grows from the token through every enclosing node out to the file", () => {
    const h = createHarness();
    const uri = "file:///workspace/selection.rho";
    const source = "fn main() -> i32 {\n  let a = 1 + 2;\n  a\n}\n";
    h.open(uri, source);

    const entryAt = h.request("textDocument/selectionRange", {
      textDocument: { uri },
      positions: [{ line: 1, character: 10 }],
    }) as Array<{ range: LspRange; parent?: any }>;
    assert.equal(entryAt.length, 1);

    // Walk outward: strictly growing ranges, each containing its child.
    const chain: LspRange[] = [];
    for (let entry = entryAt[0]; entry !== undefined; entry = entry.parent) {
      chain.push(entry.range);
    }
    assert.ok(chain.length >= 4, `the spine has the token, exprs and the file: ${chain.length}`);
    for (let i = 1; i < chain.length; i++) {
      const inner = chain[i - 1]!;
      const outer = chain[i]!;
      assert.ok(
        outer.start.line < inner.start.line ||
          (outer.start.line === inner.start.line &&
            outer.start.character <= inner.start.character),
        "each parent starts at or before its child",
      );
      assert.ok(
        outer.end.line > inner.end.line ||
          (outer.end.line === inner.end.line &&
            outer.end.character >= inner.end.character),
        "each parent ends at or after its child",
      );
    }
    const innermost = chain[0]!;
    assert.deepEqual(innermost, {
      start: { line: 1, character: 10 },
      end: { line: 1, character: 11 },
    }, "the innermost range is the token under the caret");
    const outermost = chain[chain.length - 1]!;
    assert.deepEqual(outermost.start, { line: 0, character: 0 }, "the spine reaches the file top");
    assert.deepEqual(outermost.end, { line: 4, character: 0 }, "and its bottom (the file's end)");

    // A position between tokens still answers with a well-formed chain.
    const onSpace = h.request("textDocument/selectionRange", {
      textDocument: { uri },
      positions: [{ line: 1, character: 11 }],
    }) as Array<{ range: LspRange; parent?: any }>;
    const spaceChain: LspRange[] = [];
    for (let entry = onSpace[0]; entry !== undefined; entry = entry.parent) spaceChain.push(entry.range);
    assert.ok(spaceChain.length >= 2, "a space still sits inside the AST spine");
  });

  it("answers several positions in order and nothing for unknown documents", () => {
    const h = createHarness();
    const uri = "file:///workspace/selection2.rho";
    h.open(uri, "fn main() -> i32 {\n  0\n}\n");
    const result = h.request("textDocument/selectionRange", {
      textDocument: { uri },
      positions: [
        { line: 1, character: 2 },
        { line: 0, character: 4 },
      ],
    }) as Array<{ range: LspRange }>;
    assert.equal(result.length, 2);
    assert.deepEqual(result[0]!.range, {
      start: { line: 1, character: 2 },
      end: { line: 1, character: 3 },
    });
    assert.deepEqual(
      h.request("textDocument/selectionRange", {
        textDocument: { uri: "file:///none.rho" },
        positions: [{ line: 0, character: 0 }],
      }),
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// Range formatting
// ---------------------------------------------------------------------------

describe("range formatting", () => {
  it("formats exactly the enclosing declaration's lines and proves the splice", () => {
    const h = createHarness();
    const uri = "file:///workspace/range-format.rho";
    const source = [
      "fn ok() -> i32 {",
      "  1",
      "}",
      "",
      "fn messy() -> i32 {",
      "  let total=1;",
      "    total+0",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);

    const messyLine = source.split("\n").findIndex((text) => text.includes("total=1"));
    const edits = h.request("textDocument/rangeFormatting", {
      textDocument: { uri },
      range: {
        start: { line: messyLine, character: 0 },
        end: { line: messyLine, character: 20 },
      },
    }) as LspTextEdit[] | null;
    assert.ok(edits !== null && edits.length === 1);
    const edit = edits[0]!;
    assert.equal(edit.range.start.line, 4, "the edit covers the messy declaration's first line");
    assert.equal(edit.range.end.line, 7, "and its closing brace");
    const spliced = applyEdits(source, [edit]);
    assert.equal(
      spliced,
      [
        "fn ok() -> i32 {",
        "  1",
        "}",
        "",
        "fn messy() -> i32 {",
        "  let total = 1;",
        "  total + 0",
        "}",
        "",
      ].join("\n"),
      "the spliced result is byte-identical to a whole-document format of the same file",
    );
    assert.ok(spliced.includes("fn ok() -> i32 {\n  1\n}"), "the formatted neighbor is untouched");
  });

  it("a range spanning two declarations formats both lines exactly", () => {
    const h = createHarness();
    const uri = "file:///workspace/range-format2.rho";
    const source = [
      "fn a() -> i32 {",
      "  1+1",
      "}",
      "",
      "fn b() -> i32 {",
      "  2+2",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    const edits = h.request("textDocument/rangeFormatting", {
      textDocument: { uri },
      range: { start: { line: 1, character: 0 }, end: { line: 5, character: 8 } },
    }) as LspTextEdit[] | null;
    assert.ok(edits !== null && edits.length === 1);
    const spliced = applyEdits(source, [edits[0]!]);
    assert.equal(
      spliced,
      ["fn a() -> i32 {", "  1 + 1", "}", "", "fn b() -> i32 {", "  2 + 2", "}", ""].join("\n"),
      "both declarations formatted, the gap preserved",
    );
  });

  it("refuses outside any declaration, on an already-clean range, and when a comment would move", () => {
    const h = createHarness();
    const uri = "file:///workspace/range-format-refuse.rho";
    const source = ["fn ok() -> i32 {", "  1", "}", "", "// stray note", "", "fn main() -> i32 {", "  0", "}", ""].join("\n");
    h.open(uri, source);
    // Top-level whitespace between declarations: no declaration, no format.
    assert.equal(
      h.request("textDocument/rangeFormatting", {
        textDocument: { uri },
        range: { start: { line: 3, character: 0 }, end: { line: 3, character: 1 } },
      }),
      null,
    );
    // Already formatted: an empty edit list, not null.
    assert.deepEqual(
      h.request("textDocument/rangeFormatting", {
        textDocument: { uri },
        range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } },
      }),
      [],
    );

    // A comment the formatter cannot place inside the declaration: refuse.
    const commentUri = "file:///workspace/range-format-comment.rho";
    const withComment = ["fn main() -> i32 {", "  let x /* mid */ = 1;", "  x", "}", ""].join("\n");
    h.open(commentUri, withComment);
    assert.equal(
      h.request("textDocument/rangeFormatting", {
        textDocument: { uri: commentUri },
        range: { start: { line: 1, character: 0 }, end: { line: 1, character: 22 } },
      }),
      null,
      "a comment that would have to move refuses the range too",
    );
  });
});

// ---------------------------------------------------------------------------
// Workspace symbols
// ---------------------------------------------------------------------------

describe("workspace symbols", () => {
  function openProject(h: Harness): { uri: string; vecUri: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-symbols-"));
    const vecPath = join(dir, "vec.rho");
    writeFileSync(
      vecPath,
      [
        "pub struct Cell {",
        "  value: i32,",
        "}",
        "",
        "pub enum Shade {",
        "  Dark,",
        "}",
        "",
        "pub fn make(x: i32) -> i32 {",
        "  x",
        "}",
        "",
      ].join("\n"),
    );
    const mainPath = join(dir, "main.rho");
    const main = [
      'import "vec";',
      "",
      "struct Order {",
      "  id: i32,",
      "}",
      "",
      "trait Bill {",
      "  fn total(self) -> i32;",
      "}",
      "",
      "impl Bill for Order {",
      "  fn total(self) -> i32 {",
      "    self.id",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let c = vec.Cell { value: vec.make(2) };",
      "  c.value",
      "}",
      "",
    ].join("\n");
    writeFileSync(mainPath, main);
    const uri = pathToFileURL(mainPath).href;
    const vecUri = pathToFileURL(vecPath).href;
    h.open(uri, main);
    return { uri, vecUri, dir };
  }

  it("lists every declaration of the open project with containers and per-file locations", () => {
    const h = createHarness();
    const { uri, vecUri, dir } = openProject(h);
    try {
      const symbols = h.request("workspace/symbol", { query: "" }) as WorkspaceSymbolInfo[];

      const key = (s: WorkspaceSymbolInfo): string => `${s.name} in ${s.containerName ?? "<top>"}`;
      const byKey = new Map(symbols.map((s) => [key(s), s]));

      // Root document symbols.
      assert.equal(byKey.get("main in <top>")?.location.uri, uri);
      assert.equal(byKey.get("Order in <top>")?.kind, 23 /* Struct */);
      assert.equal(byKey.get("id in Order")?.kind, 8 /* Field */);
      assert.equal(byKey.get("Bill in <top>")?.kind, 11 /* Interface */);
      assert.equal(byKey.get("total in Bill")?.kind, 6 /* Method */);
      assert.equal(byKey.get("total in Bill for Order")?.kind, 6, "the impl method carries its container");

      // Imported module symbols land in their own file, unqualified.
      assert.equal(byKey.get("make in vec")?.location.uri, vecUri);
      assert.equal(byKey.get("Cell in vec")?.location.uri, vecUri);
      assert.equal(byKey.get("value in Cell")?.containerName, "Cell");
      assert.equal(byKey.get("Dark in Shade")?.kind, 22 /* EnumMember */);

      // Every range sits on the name it describes.
      const mainSymbol = byKey.get("main in <top>")!;
      assert.deepEqual(mainSymbol.location.range.start, { line: 16, character: 3 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("queries by fuzzy subsequence and deduplicates a module two documents share", () => {
    const h = createHarness();
    const { uri, vecUri, dir } = openProject(h);
    try {
      // A second open document importing the same module: the module's
      // symbols must not appear twice.
      const secondPath = join(dir, "second.rho");
      const second = ['import "vec";', "", "fn second() -> i32 {", "  vec.make(1)", "}", ""].join("\n");
      writeFileSync(secondPath, second);
      h.open(pathToFileURL(secondPath).href, second);

      const all = h.request("workspace/symbol", { query: "" }) as WorkspaceSymbolInfo[];
      const makes = all.filter((s) => s.name === "make");
      assert.equal(makes.length, 1, `deduplicated across open documents: ${JSON.stringify(makes)}`);
      assert.equal(makes[0]!.location.uri, vecUri);

      // The project's own match leads, and the dependency half's std surface
      // joins the answer: every name answers the query by fuzzy subsequence.
      const mk = h.request("workspace/symbol", { query: "mk" }) as WorkspaceSymbolInfo[];
      assert.equal(mk[0]!.name, "make", "the project's own match leads the answer");
      assert.equal(mk[0]!.location.uri, vecUri);
      for (const symbol of mk) {
        assert.ok(
          symbolQueryMatches("mk", symbol.name),
          `fuzzy subsequence matches: ${symbol.name}`,
        );
      }
      const total = h.request("workspace/symbol", { query: "tot" }) as WorkspaceSymbolInfo[];
      assert.deepEqual(
        total.filter((s) => s.location.uri === uri).map((s) => s.containerName).sort(),
        ["Bill", "Bill for Order"],
      );
      assert.deepEqual((h.request("workspace/symbol", { query: "zzzz" }) as WorkspaceSymbolInfo[]), []);
      assert.equal(
        (h.request("workspace/symbol", {}) as WorkspaceSymbolInfo[]).length,
        all.length,
        "a missing query matches everything",
      );

      // The query is free text from the editor's symbol picker: the matcher
      // lowercases both sides, so a mixed-case spelling answers the same
      // names the lowercase query does, and the exported matcher's own law
      // holds on both faces — case-blind subsequence, order kept.
      const upper = h.request("workspace/symbol", { query: "MK" }) as WorkspaceSymbolInfo[];
      assert.deepEqual(
        upper.map((s) => s.name),
        mk.map((s) => s.name),
        "the query's case never changes the answer",
      );
      assert.ok(symbolQueryMatches("TO", "total"), "case-blind subsequence matches");
      assert.ok(symbolQueryMatches("", "whatever"), "the empty query matches on the matcher itself");
      assert.ok(!symbolQueryMatches("AT", "total"), "the subsequence order is kept (a must precede t)");
      assert.ok(!symbolQueryMatches("LT", "total"), "an order the name cannot spell is no match");
      void uri;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("code actions: implement the missing trait methods", () => {
  const applyEditAt = (source: string, edit: LspTextEdit): string => {
    const at = (p: LspPosition): number => {
      let offset = 0;
      for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
      return offset + p.character;
    };
    const start = at(edit.range.start);
    return source.slice(0, start) + edit.newText + source.slice(at(edit.range.end));
  };

  const IMPL_SOURCE = [
    "trait Draw {",
    "  fn area(self) -> i32;",
    "  fn name(self) -> string;",
    "  fn draw(self) -> i32;",
    "}",
    "",
    "struct Point {",
    "  x: i32,",
    "}",
    "",
    "impl Draw for Point {",
    "  fn draw(self) -> i32 {",
    "    self.x",
    "  }",
    "}",
    "",
  ].join("\n");
  const IMPL_URI = "file:///workspace/impl-missing.rho";

  it("a range inside the impl offers to implement exactly the missing methods", () => {
    const h = createHarness();
    h.open(IMPL_URI, IMPL_SOURCE);
    // The caret on the impl's own line: the action answers without any
    // diagnostic to attach to — the impl body is the reason it is offered.
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri: IMPL_URI },
      range: { start: { line: 10, character: 4 }, end: { line: 10, character: 4 } },
      context: { diagnostics: [] },
    }) as CodeAction[];
    const implement = actions.find((action) => action.title.includes("Implement the 2 missing Draw methods"));
    assert.ok(implement !== undefined, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(implement.kind, "quickfix");
    const edits = implement.edit.changes[IMPL_URI]!;
    assert.equal(edits.length, 1);

    const fixed = applyEditAt(IMPL_SOURCE, edits[0]!);
    assert.ok(fixed.includes("fn area(self) -> i32 {"), "the area stub");
    assert.ok(fixed.includes('fn name(self) -> string {'), "the name stub");
    // The stubs go to the TOP of the body, in trait order, ahead of `draw`.
    const areaAt = fixed.indexOf("fn area");
    const nameAt = fixed.indexOf("fn name");
    const drawAt = fixed.indexOf("fn draw");
    assert.ok(areaAt < nameAt && nameAt < drawAt, "trait order, ahead of the existing method");
  });

  it("the implement fix sorts first when the range also covers other fixable diagnostics", async () => {
    const h = createHarness();
    // One impl missing `area`, and a typed call a non-generic fn cannot take
    // inside a body the range spans too: two independent quick fixes answer
    // one request, and the client shows them in the order the server lists
    // them. The typed call lives in an inherent impl method — a trait impl
    // carries only its trait's requirements (the checker refuses an extra
    // member, E0234), so the second diagnostic's body checks there.
    const source = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "struct Point {",
      "  x: i32,",
      "}",
      "",
      "impl Draw for Point {",
      "}",
      "",
      "impl Point {",
      "  fn draw(self) -> i32 {",
      "    fib[i32](self.x)",
      "  }",
      "}",
      "",
      "fn fib(n: i32) -> i32 {",
      "  n",
      "}",
      "",
    ].join("\n");
    const uri = "file:///workspace/impl-mixed.rho";
    h.open(uri, source);
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line: 8, character: 0 }, end: { line: 15, character: 2 } },
      context: { diagnostics: [] },
    }) as CodeAction[];
    assert.ok(actions.length >= 2, JSON.stringify(actions.map((a) => a.title)));
    assert.ok(
      actions[0]!.title.startsWith("Implement the 1 missing Draw method"),
      `the implement fix is first: ${JSON.stringify(actions.map((a) => a.title))}`,
    );
    assert.equal(actions[0]!.kind, "quickfix");
    // The other fixable diagnostic is still answered, behind the impl fix.
    assert.ok(
      actions.slice(1).some((action) => action.title.startsWith("Remove explicit type arguments")),
      JSON.stringify(actions.map((a) => a.title)),
    );
    // The listed order is applied-safe: every edit applies to the source, and
    // the actions applied together repair the whole file — the fixture's two
    // errors are independent, so only the union compiles clean (either fix
    // alone leaves the other diagnostic standing).
    for (const action of actions) {
      for (const edit of action.edit.changes[uri] ?? []) {
        applyEditAt(source, edit);
      }
    }
    const { check } = await import("@play-rho/compiler");
    const unionEdits = actions.flatMap((action) => action.edit?.changes[uri] ?? []);
    const repaired = applyEdits(source, unionEdits);
    assert.deepEqual(
      check(repaired).diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
      [],
      `the mixed-range actions applied together compile: ${JSON.stringify(repaired)}`,
    );
  });

  it("the inserted stubs are already in the formatter's shape and compile", async () => {
    const { formatResult, check } = await import("@play-rho/compiler");
    const h = createHarness();
    h.open(IMPL_URI, IMPL_SOURCE);
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri: IMPL_URI },
      range: { start: { line: 10, character: 4 }, end: { line: 10, character: 4 } },
      context: { diagnostics: [] },
    }) as CodeAction[];
    const implement = actions.find((action) => action.title.startsWith("Implement the 2 missing"))!;
    const fixed = applyEditAt(IMPL_SOURCE, implement.edit.changes[IMPL_URI]![0]!);
    const formatted = formatResult(fixed);
    assert.equal(
      formatted.text,
      fixed,
      `the stubs are formatter-clean (formatter would change to:\n${formatted.text})`,
    );
    const checked = check(fixed);
    assert.deepEqual(
      checked.diagnostics.map((d) => d.message),
      [],
      "the stub bodies compile: `0` for i32, an empty string for string",
    );
  });

  it("an impl that misses nothing, a plain impl and an unknown trait offer nothing", () => {
    const h = createHarness();
    const complete = IMPL_SOURCE.replace(
      "impl Draw for Point {\n  fn draw",
      "impl Draw for Point {\n  fn area(self) -> i32 {\n    self.x\n  }\n  fn name(self) -> string {\n    \"\"\n  }\n  fn draw",
    );
    for (const [name, source] of [
      ["complete", complete],
      ["plain", "struct P {\n  x: i32,\n}\n\nimpl P {\n  fn get(self) -> i32 {\n    self.x\n  }\n}\n"],
      ["operator", "struct P {\n  x: i32,\n}\n\nimpl Add for P {\n}\n"],
    ] as const) {
      const uri = `file:///workspace/impl-${name}.rho`;
      h.open(uri, source);
      const actions = h.request("textDocument/codeAction", {
        textDocument: { uri },
        range: { start: { line: 0, character: 0 }, end: { line: source.split("\n").length, character: 0 } },
        context: { diagnostics: [] },
      }) as CodeAction[];
      assert.deepEqual(
        actions.filter((action) => action.title.includes("Implement the")),
        [],
        `${name} has no missing-methods action`,
      );
    }
  });

  it("a unit-returning method stubs an empty body", async () => {
    const { formatResult, check } = await import("@play-rho/compiler");
    const h = createHarness();
    const source = [
      "trait Log {",
      "  fn note(self, message: string);",
      "}",
      "",
      "struct S {",
      "  n: i32,",
      "}",
      "",
      "impl Log for S {",
      "}",
      "",
    ].join("\n");
    const uri = "file:///workspace/impl-unit.rho";
    h.open(uri, source);
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line: 8, character: 4 }, end: { line: 8, character: 4 } },
      context: { diagnostics: [] },
    }) as CodeAction[];
    const implement = actions.find((action) => action.title.startsWith("Implement the 1 missing"))!;
    assert.ok(implement !== undefined);
    const fixed = applyEditAt(source, implement.edit.changes[uri]![0]!);
    assert.ok(fixed.includes("fn note(self, message: string) {}"), `the unit stub: ${fixed}`);
    assert.equal(formatResult(fixed).text, fixed, "the unit stub is formatter-clean");
    assert.deepEqual(check(fixed).diagnostics.map((d) => d.message), [], "the stub compiles");
  });
});

describe("the export closure's diagnostics and their quick fixes", () => {
  /** The published diagnostics whose code is `code`. */
  function diagnosticsOf(h: Harness, uri: string, code: string): LspDiagnostic[] {
    const published = h.lastDiagnostics(uri);
    return (published?.diagnostics ?? []).filter((d) => d.code === code);
  }

  it("E0304 (a reached type that is not pub) publishes with both fixes, each applied", () => {
    const h = createHarness();
    const uri = "file:///workspace/export-closure-pub.rho";
    const source = [
      "pub fn decode(i: Image) -> i32 {",
      "  i.w",
      "}",
      "",
      "struct Image {",
      "  w: i32,",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    h.open(uri, source);
    const hits = diagnosticsOf(h, uri, "E0304");
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.ok(
      hits[0]!.message.includes("whose export closure reaches 'Image', which is not pub"),
      hits[0]!.message,
    );

    const line = hits[0]!.range.start.line;
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line, character: 0 }, end: { line, character: 200 } },
      context: { diagnostics: hits },
    }) as CodeAction[];
    const makePub = actions.find((a) => a.title === "Make 'Image' pub");
    assert.ok(makePub !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const addExport = actions.find((a) => a.title === "Add #[export] to 'Image'");
    assert.ok(addExport !== undefined, JSON.stringify(actions.map((a) => a.title)));

    const pubFixed = applyEdits(source, makePub!.edit.changes[uri]!);
    assert.ok(pubFixed.includes("pub struct Image {"), `the type joins the surface: ${pubFixed}`);
    assert.deepEqual(check(pubFixed).diagnostics.map((d) => d.message), [], "the pub fix compiles");

    const exportFixed = applyEdits(source, addExport!.edit.changes[uri]!);
    assert.ok(
      exportFixed.includes("#[export] pub struct Image {"),
      `the attribute lands before the keyword run: ${exportFixed}`,
    );
    assert.deepEqual(check(exportFixed).diagnostics.map((d) => d.message), [], "the export fix compiles");
  });

  it("E0302's non-pub shape publishes with the make-pub fix", () => {
    const h = createHarness();
    const uri = "file:///workspace/export-nonpub.rho";
    const source = [
      "#[export]",
      "fn helper() -> i32 {",
      "  0",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    h.open(uri, source);
    const hits = diagnosticsOf(h, uri, "E0302");
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.ok(hits[0]!.message.includes("'helper' carries #[export] but is not pub"), hits[0]!.message);

    const line = hits[0]!.range.start.line;
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line, character: 0 }, end: { line, character: 200 } },
      context: { diagnostics: hits },
    }) as CodeAction[];
    const makePub = actions.find((a) => a.title === "Make 'helper' pub");
    assert.ok(makePub !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const fixed = applyEdits(source, makePub!.edit.changes[uri]!);
    assert.ok(fixed.includes("#[export]\npub fn helper()"), `pub lands before the keyword: ${fixed}`);
    assert.deepEqual(check(fixed).diagnostics.map((d) => d.message), [], "the fix compiles");
  });

  it("a type declared in another unit gets the E0304 diagnostic but no fix here", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-export-"));
    try {
      writeFileSync(join(dir, "lib.rho"), "struct Lib { n: i32 }\n");
      const uri = pathToFileURL(join(dir, "app.rho")).href;
      const source = [
        'import "lib";',
        "pub fn draw(i: lib.Lib) -> i32 {",
        "  i.n",
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      h.open(uri, source);
      const hits = diagnosticsOf(h, uri, "E0304");
      assert.equal(hits.length, 1, JSON.stringify(hits));
      const line = hits[0]!.range.start.line;
      const actions = h.request("textDocument/codeAction", {
        textDocument: { uri },
        range: { start: { line, character: 0 }, end: { line, character: 200 } },
        context: { diagnostics: hits },
      }) as CodeAction[];
      // The E0304 fix edits the open document alone — the declaration is
      // not here, so its insertion has no anchor. (The visibility law's own
      // E0205 refusal rides the same use site; its fix edits the declaring
      // lib.rho, a different action from a different diagnostic — see the
      // pub-boundary suite.)
      assert.deepEqual(
        actions.filter((a) => a.title.includes("'Lib'") && a.edit.changes[uri] !== undefined),
        [],
        "the declaration is not in this document — no edit here",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


describe("the type-less collection quick fix", () => {
  function actionsIn2(h: Harness, uri: string, diagnostic: LspDiagnostic): CodeAction[] {
    const line = diagnostic.range.start.line;
    return h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line, character: 0 }, end: { line, character: 400 } },
      context: { diagnostics: [diagnostic] },
    }) as CodeAction[];
  }

  function applyEdits2(source: string, edits: LspTextEdit[]): string {
    const ordered = [...edits].sort((a, b) => {
      const at2 = (p: LspPosition): number => {
        let offset = 0;
        for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
        return offset + p.character;
      };
      return at2(b.range.start) - at2(a.range.start);
    });
    let result = source;
    for (const edit of ordered) {
      const at2 = (p: LspPosition): number => {
        let offset = 0;
        for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
        return offset + p.character;
      };
      const start = at2(edit.range.start);
      const end = at2(edit.range.end);
      result = result.slice(0, start) + edit.newText + result.slice(end);
    }
    return result;
  }

  it("the E0224 refusal's fix annotates the binding, and the edited program compiles", () => {
    const uri = "file:///workspace/typeless.rho";
    const source = [
      "fn main() -> i32 {",
      "  let xs = Array.new();",
      "  return xs.len();",
      "}",
      "",
    ].join("\n");
    const h = createHarness();
    h.open(uri, source);
    const published = h.lastDiagnostics(uri)?.diagnostics ?? [];
    const hit = published.find((d) => d.code === "E0224");
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => [d.code, d.message])));
    assert.match(hit.message, /Array\.new\[C\]\(\)/);
    assert.match(hit.message, /let xs: Array\[i32\] = Array\.new\(\)/);

    const actions = actionsIn2(h, uri, hit);
    const fix = actions.find((a) => a.title === "Annotate the binding as 'Array[i32]'");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(fix.kind, "quickfix");
    const edits = fix.edit.changes[uri]!;
    assert.equal(edits.length, 1);
    const fixed = applyEdits2(source, edits);
    assert.equal(fixed, source.replace("let xs =", "let xs: Array[i32] ="), fixed);
    assertCompilesClean(fixed);
  });

  it("the empty map literal's fix annotates the Map, and the edited program compiles", () => {
    const uri = "file:///workspace/typeless-map.rho";
    const source = [
      "fn main() -> i32 {",
      "  let ages = {};",
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const h = createHarness();
    h.open(uri, source);
    const published = h.lastDiagnostics(uri)?.diagnostics ?? [];
    const hit = published.find((d) => d.code === "E0224");
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => [d.code, d.message])));
    const actions = actionsIn2(h, uri, hit);
    const fix = actions.find((a) => a.title === "Annotate the binding as 'Map[string, i32]'");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const fixed = applyEdits2(source, fix.edit.changes[uri]!);
    assert.ok(fixed.includes("let ages: Map[string, i32] = {};"), fixed);
    assertCompilesClean(fixed);
  });

  it("no fix when the type-less constructor is not a let's initializer", () => {
    const uri = "file:///workspace/typeless-arg.rho";
    const source = [
      "fn take[T](xs: Array[T]) -> i32 { xs.len() }",
      "fn main() -> i32 {",
      "  return take(Array.new());",
      "}",
      "",
    ].join("\n");
    const h = createHarness();
    h.open(uri, source);
    const published = h.lastDiagnostics(uri)?.diagnostics ?? [];
    const hit = published.find((d) => d.code === "E0224");
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => [d.code, d.message])));
    const actions = actionsIn2(h, uri, hit);
    assert.equal(
      actions.find((a) => a.title.startsWith("Annotate the binding")),
      undefined,
      JSON.stringify(actions.map((a) => a.title)),
    );
  });
});

/** The fixed text has no error diagnostics left. */
function assertCompilesClean(text: string): void {
  const rechecked = check(text);
  assert.deepEqual(
    rechecked.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    [],
    JSON.stringify(rechecked.diagnostics),
  );
}
