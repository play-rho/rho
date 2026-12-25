import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  SEMANTIC_TOKEN_TYPES,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
  type LspPosition,
} from "../src/handlers.js";

// `loop` and top-level constants in the language server:
// - the keyword list carries `loop` and `const`, `loop` with its whole-form
//   snippet and `const` with the annotation-bearing template;
// - a constant hovers (declaration and use) with the initializer as written
//   and the inlining note, completes at RANK_DECL as a Constant, and appears
//   in the outline as a Constant symbol;
// - a constant navigates like any module-level declaration: go-to-definition
//   from the declaration and from every use, references, rename (root-file
//   and cross-module through the project tables), document highlights,
//   workspace symbols, and the same `variable` semantic-token voice a `let`
//   rides;
// - an imported module's constant hovers, completes qualified (`lib.SCALE`,
//   the initializer sliced from the MODULE's own source) and renames across
//   both files through the project tables.

interface LspLocation {
  uri: string;
  range: { start: LspPosition; end: LspPosition };
}

interface WorkspaceEdit {
  documentChanges: Array<{
    textDocument: { uri: string };
    edits: Array<{ range: { start: LspPosition; end: LspPosition }; newText: string }>;
  }>;
}

interface Harness {
  open(uri: string, text: string): void;
  hover(uri: string, position: LspPosition): Hover | null;
  complete(uri: string, position: LspPosition): CompletionItem[];
  symbols(uri: string): DocumentSymbol[];
  define(uri: string, position: LspPosition): LspLocation | null;
  rename(uri: string, position: LspPosition, newName: string): WorkspaceEdit | null;
  references(uri: string, position: LspPosition, includeDeclaration: boolean): Array<{ uri: string; range: { start: LspPosition; end: LspPosition } }>;
  highlight(uri: string, position: LspPosition): Array<{ range: { start: LspPosition; end: LspPosition } }>;
  workspaceSymbols(query: string): Array<{ name: string; kind: number; location: LspLocation }>;
  semanticTokenTypesAt(uri: string, position: LspPosition): string[] | null;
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
  const uris = new Map<string, string>();
  return {
    open(uri, text) {
      uris.set(uri, text);
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    hover(uri, position) {
      return call("textDocument/hover", {
        textDocument: { uri },
        position,
      }) as Hover | null;
    },
    complete(uri, position) {
      return (call("textDocument/completion", {
        textDocument: { uri },
        position,
      }) as CompletionItem[]) ?? [];
    },
    symbols(uri) {
      return (call("textDocument/documentSymbol", {
        textDocument: { uri },
      }) as DocumentSymbol[]) ?? [];
    },
    define(uri, position) {
      return call("textDocument/definition", {
        textDocument: { uri },
        position,
      }) as LspLocation | null;
    },
    rename(uri, position, newName) {
      return call("textDocument/rename", {
        textDocument: { uri },
        position,
        newName,
      }) as WorkspaceEdit | null;
    },
    references(uri, position, includeDeclaration) {
      return (call("textDocument/references", {
        textDocument: { uri },
        position,
        context: { includeDeclaration },
      }) as Array<{ uri: string; range: { start: LspPosition; end: LspPosition } }>) ?? [];
    },
    highlight(uri, position) {
      return (call("textDocument/documentHighlight", {
        textDocument: { uri },
        position,
      }) as Array<{ range: { start: LspPosition; end: LspPosition } }>) ?? [];
    },
    workspaceSymbols(query) {
      return (call("workspace/symbol", { query }) as Array<{
        name: string;
        kind: number;
        location: LspLocation;
      }>) ?? [];
    },
    // The semantic-token types on one line, source order: the full-token
    // response's deltas decoded back to absolute lines.
    semanticTokenTypesAt(uri, position) {
      const data = call("textDocument/semanticTokens/full", {
        textDocument: { uri },
      })?.data as number[] | undefined;
      if (data === undefined) return null;
      const out: string[] = [];
      let line = 0;
      for (let i = 0; i + 4 < data.length; i += 5) {
        line += data[i]!;
        if (line === position.line) {
          out.push(SEMANTIC_TOKEN_TYPES[data[i + 3]!]!);
        }
      }
      return out;
    },
  };
}

const uriOf = (name: string, dir: string): string => pathToFileURL(join(dir, name)).href;

describe("loop and const: keywords and snippets", () => {
  const h = createHarness();
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-loop-"));
  const uri = uriOf("main.rho", dir);
  h.open(uri, "fn main() -> i32 {\n  0\n}\n");

  it("loop and const ride the keyword list", () => {
    const items = h.complete(uri, { line: 1, character: 2 });
    const labels = new Set(items.map((i) => i.label));
    assert.ok(labels.has("loop"), "loop is a keyword completion");
    assert.ok(labels.has("const"), "const is a keyword completion");
  });

  it("loop expands into the whole form; const carries the annotation slots", () => {
    const items = h.complete(uri, { line: 1, character: 2 });
    const byLabel = new Map(items.map((i) => [i.label, i]));
    assert.equal(byLabel.get("loop")?.insertText, "loop {\n  $0\n}");
    assert.equal(byLabel.get("const")?.insertText, "const $1: $2 = $3;$0");
  });

  rmSync(dir, { recursive: true, force: true });
});

describe("const: hover, completion and outline in the root file", () => {
  const h = createHarness();
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-const-"));
  const uri = uriOf("main.rho", dir);
  const text = "/// The knob.\npub const LIMIT: i32 = 42;\n\nfn main() -> i32 {\n  LIMIT\n}\n";
  h.open(uri, text);

  it("hovering the declaration shows the initializer as written", () => {
    const hov = h.hover(uri, { line: 1, character: 12 });
    assert.ok(hov !== null);
    const value = (hov!.contents as any).value as string;
    assert.ok(value.includes("pub const LIMIT: i32 = 42"), value);
    assert.ok(value.includes("inlined at every use site"), value);
  });

  it("hovering a use site shows the same declaration", () => {
    const hov = h.hover(uri, { line: 4, character: 4 });
    assert.ok(hov !== null);
    const value = (hov!.contents as any).value as string;
    assert.ok(value.includes("pub const LIMIT: i32 = 42"), value);
  });

  it("the use site completes as a Constant with the declaration detail", () => {
    const items = h.complete(uri, { line: 4, character: 5 });
    const limit = items.find((i) => i.label === "LIMIT");
    assert.ok(limit !== undefined, JSON.stringify(items.map((i) => i.label)));
    assert.equal(limit!.kind, 21, "CompletionItemKind.Constant");
    assert.equal(limit!.detail, "pub const LIMIT: i32 = 42");
  });

  it("the outline carries the constant", () => {
    const symbols = h.symbols(uri);
    const limit = symbols.find((s) => s.name === "LIMIT");
    assert.ok(limit !== undefined, JSON.stringify(symbols.map((s) => s.name)));
    assert.equal(limit!.kind, 14, "SymbolKind.Constant");
    assert.ok((limit!.detail ?? "").includes("= 42"));
  });

  rmSync(dir, { recursive: true, force: true });
});

describe("const: qualified hover and completion through a project", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-const-mod-"));
  const lib = "/// The scaling factor.\npub const SCALE: i32 = 3;\n\npub fn scale(n: i32) -> i32 {\n  n * SCALE\n}\n";
  const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.SCALE\n}\n';
  // The server resolves imports from disk, like the editor does.
  writeFileSync(join(dir, "main.rho"), main);
  writeFileSync(join(dir, "lib.rho"), lib);
  const h = createHarness();
  const uri = uriOf("main.rho", dir);
  h.open(uri, main);

  it("hovering lib.SCALE resolves through the project tables", () => {
    const hov = h.hover(uri, { line: 3, character: 8 });
    assert.ok(hov !== null, "qualified const hover");
    const value = (hov!.contents as any).value as string;
    assert.ok(value.includes("pub const lib.SCALE: i32 = 3") || value.includes("pub const SCALE: i32 = 3"), value);
  });

  it("lib. completes the module's constant, the initializer sliced from the module's own source", () => {
    const items = h.complete(uri, { line: 3, character: 9 });
    const scale = items.find((i) => i.label === "SCALE");
    assert.ok(scale !== undefined, JSON.stringify(items.map((i) => i.label)));
    assert.equal(scale!.kind, 21, "CompletionItemKind.Constant");
    // The module AST's spans are composite offsets; the initializer's text
    // comes from the MODULE's source minus its base, not the root document.
    assert.equal(scale!.detail, "pub const lib.SCALE: i32 = 3", scale!.detail);
  });

  it("lib.SCALE goes to the declaration in the module's file", () => {
    const def = h.define(uri, { line: 3, character: 8 });
    assert.ok(def !== null, "qualified const definition");
    assert.equal(def!.uri, uriOf("lib.rho", dir), "the declaring file");
    assert.deepEqual(def!.range, {
      start: { line: 1, character: 10 },
      end: { line: 1, character: 15 },
    });
  });

  it("renaming lib.SCALE edits the module's declaration and its own use too", () => {
    const edit = h.rename(uri, { line: 3, character: 8 }, "FACTOR");
    assert.ok(edit !== null, "cross-module const rename");
    const byUri = new Map<string, number>();
    for (const change of edit!.documentChanges) {
      byUri.set(change.textDocument.uri, change.edits.length);
    }
    assert.equal(byUri.get(uri), 1, "the qualified use in main.rho");
    assert.equal(byUri.get(uriOf("lib.rho", dir)), 2, "the declaration + the module's own bare use");
  });

  // The cleanup runs after the suite's tests, not at describe-body time: the
  // rename's project walk reads the declaring file from disk (the open
  // buffer's own graph carries this file's sites; the declaring unit's
  // internal sites come from the candidate checks over the files on disk),
  // so deleting the fixture during collection would make the request answer
  // from a project whose files are already gone — a shape no real session
  // has (a project file mid-session exists on disk; its deletion is a
  // watched event, not a silent one).
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("const: navigation like any module-level declaration", () => {
  const h = createHarness();
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-const-nav-"));
  const uri = uriOf("main.rho", dir);
  const text = "const LIMIT: i32 = 4;\n\nfn main() -> i32 {\n  LIMIT + LIMIT\n}\n";
  h.open(uri, text);

  it("the declaration goes to itself, each use goes to the declaration", () => {
    for (const position of [
      { line: 0, character: 7 },
      { line: 3, character: 3 },
      { line: 3, character: 11 },
    ]) {
      const def = h.define(uri, position);
      assert.ok(def !== null, `definition at ${JSON.stringify(position)}`);
      assert.equal(def!.uri, uri);
      assert.deepEqual(def!.range, {
        start: { line: 0, character: 6 },
        end: { line: 0, character: 11 },
      });
    }
  });

  it("references answer the declaration and every use", () => {
    const refs = h.references(uri, { line: 0, character: 7 }, true);
    assert.equal(refs.length, 3, JSON.stringify(refs));
    assert.deepEqual(refs[0]!.range, { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } });
    assert.deepEqual(refs[2]!.range, { start: { line: 3, character: 10 }, end: { line: 3, character: 15 } });
    const without = h.references(uri, { line: 0, character: 7 }, false);
    assert.equal(without.length, 2);
  });

  it("rename edits the declaration and every use", () => {
    const edit = h.rename(uri, { line: 3, character: 3 }, "CEILING");
    assert.ok(edit !== null);
    const edits = edit!.documentChanges[0]!.edits;
    assert.equal(edits.length, 3);
    for (const e of edits) assert.equal(e.newText, "CEILING");
  });

  it("highlights cover the declaration and the uses", () => {
    const marks = h.highlight(uri, { line: 0, character: 7 });
    assert.equal(marks.length, 3);
  });

  it("workspace symbols find the constant", () => {
    const hits = h.workspaceSymbols("LIMIT");
    // io90's std census grew the dependency-indexed surface: std/io's
    // `limitReader` fuzzy-matches the same query, so the constant is pinned
    // among the hits, not alone.
    const limit = hits.find((s) => s.name === "LIMIT");
    assert.ok(limit !== undefined, JSON.stringify(hits));
    assert.equal(limit!.kind, 14, "SymbolKind.Constant");
  });

  it("semantic tokens: the declaration and the uses ride `variable`, the keyword rides `keyword`", () => {
    const decl = h.semanticTokenTypesAt(uri, { line: 0, character: 0 });
    assert.deepEqual(decl, ["keyword", "variable", "type", "operator", "number"], JSON.stringify(decl));
    const use = h.semanticTokenTypesAt(uri, { line: 3, character: 0 });
    assert.deepEqual(use, ["variable", "operator", "variable"], JSON.stringify(use));
  });

  rmSync(dir, { recursive: true, force: true });
});
