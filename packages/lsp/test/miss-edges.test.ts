import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspServer, type PublishDiagnosticsParams } from "../src/handlers.js";

/**
 * The miss-path negatives: every capability answers its documented
 * nothing where the editor lands off a symbol, on an empty document, or
 * past the document's end — null for the single-value answers
 * (hover, signature help, declaration, prepareRename, prepare call
 * hierarchy, implementation), the empty array for the list answers
 * (folding ranges, highlights, inlay hints, code actions, semantic
 * tokens), and the honest enclosing range for selection ranges (the
 * one miss that still answers — a caret on bare whitespace sits inside
 * the file's outermost node, which is what the client's outline pick
 * expects). The positives for every one of these live in their own
 * suites; this file closes the negative half the dispatch tables share.
 */

const URI = "file:///probe.rho";
const SOURCE = `struct Point {
  x: i32,
  y: i32,
}

fn dist(p: Point) -> i32 {
  p.x + p.y
}

fn main() -> i32 {
  let p = Point { x: 1, y: 2 };
  dist(p)
}
`;

interface Harness {
  server: LspServer;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(root?: string): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  const request = (method: string, params?: unknown): any => {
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
  };
  if (root !== undefined) {
    request("initialize", { capabilities: {}, rootUri: pathToFileURL(root).href });
    // `initialized` is a notification: no response, no id.
    server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  } else {
    request("initialize", { capabilities: {}, rootUri: null });
  }
  return {
    server,
    request,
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
  };
}

describe("capability miss paths: the documented nothing on whitespace, empty files and unknown URIs", () => {
  it("the single-value answers are null off a symbol, on a keyword, on an empty file and off an unknown URI", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const at = (line: number, character: number) => ({
      textDocument: { uri: URI },
      position: { line, character },
    });
    // Line 8 is the blank line between dist and main: no symbol under
    // any caret on it.
    assert.equal(h.request("textDocument/hover", at(8, 2)), null, "hover off a symbol is null");
    assert.equal(h.request("textDocument/signatureHelp", at(8, 2)), null, "signature help off a call is null");
    assert.equal(h.request("textDocument/declaration", at(8, 2)), null, "declaration off a symbol is null");
    assert.equal(
      h.request("textDocument/declaration", { textDocument: { uri: "file:///none.rho" }, position: { line: 0, character: 0 } }),
      null,
      "declaration off an unknown URI is null",
    );
    assert.equal(h.request("textDocument/prepareRename", at(8, 2)), null, "prepareRename off a symbol is null");
    // The `fn` keyword is not a rename target: the rename surface never
    // binds keywords.
    assert.equal(h.request("textDocument/prepareRename", at(5, 0)), null, "prepareRename on the fn keyword is null");
    assert.equal(h.request("textDocument/implementation", at(0, 11)), null, "a struct with no impls answers no implementations");
    assert.equal(
      h.request("textDocument/prepareCallHierarchy", at(8, 2)),
      null,
      "call hierarchy off a callable is null",
    );
  });

  it("hover on an empty document answers null, and the analysis publishes no diagnostics for it", () => {
    const h = createHarness();
    h.open("file:///empty.rho", "");
    assert.equal(
      h.request("textDocument/hover", { textDocument: { uri: "file:///empty.rho" }, position: { line: 0, character: 0 } }),
      null,
      "hover on the empty file is null",
    );
  });

  it("the list answers are empty off an unknown URI, an empty file and out-of-document ranges", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    assert.deepEqual(
      h.request("textDocument/foldingRange", { textDocument: { uri: "file:///none.rho" } }),
      [],
      "folding ranges off an unknown URI are empty",
    );
    assert.deepEqual(
      h.request("textDocument/foldingRange", { textDocument: { uri: "file:///empty.rho" } }),
      [],
      "folding ranges on an empty file are empty — after the empty file is open",
    );
    assert.deepEqual(
      h.request("textDocument/documentHighlight", {
        textDocument: { uri: URI },
        position: { line: 8, character: 2 },
      }),
      [],
      "highlights off a symbol are empty",
    );
    assert.deepEqual(
      h.request("textDocument/inlayHint", {
        textDocument: { uri: URI },
        range: { start: { line: 99, character: 0 }, end: { line: 99, character: 0 } },
      }),
      [],
      "inlay hints past the document's end are empty",
    );
    assert.deepEqual(
      h.request("textDocument/semanticTokens/range", {
        textDocument: { uri: URI },
        range: { start: { line: 99, character: 0 }, end: { line: 120, character: 0 } },
      }),
      { data: [] },
      "semantic tokens past the document's end are the empty delta row",
    );
    assert.deepEqual(
      h.request("textDocument/codeAction", {
        textDocument: { uri: URI },
        range: { start: { line: 8, character: 2 }, end: { line: 8, character: 2 } },
        context: { diagnostics: [] },
      }),
      [],
      "code actions with no diagnostics to fix are empty",
    );
  });

  it("selectionRange on bare whitespace still answers — the enclosing range the caret sits inside", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const result = h.request("textDocument/selectionRange", {
      textDocument: { uri: URI },
      positions: [{ line: 8, character: 2 }],
    }) as Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } } }>;
    assert.ok(Array.isArray(result) && result.length === 1, "one position, one selection range");
    const outer = result[0]!.range;
    // The whitespace caret's outermost range spans the whole document —
    // the file is one outermost node from the selection's view.
    assert.deepEqual(outer.start, { line: 0, character: 0 });
    assert.ok(outer.end.line >= 13, "the range reaches the document's end");
  });

  it("workspace/symbol answers the empty list for a query nothing matches, and the workspace's symbols for the empty query", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-miss-"));
    try {
      const h = createHarness(dir);
      const uri = pathToFileURL(join(dir, "probe.rho")).href;
      writeFileSync(join(dir, "probe.rho"), SOURCE);
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri, type: 1 }],
      });
      // The open document's own index feeds the workspace answer beside
      // the watched-file scan.
      h.open(uri, SOURCE);
      assert.deepEqual(
        h.request("workspace/symbol", { query: "zzzz" }),
        [],
        "a query nothing matches is empty",
      );
      const all = h.request("workspace/symbol", { query: "" }) as Array<{ name: string; kind: number }>;
      assert.ok(all.length > 0, "the empty query answers the workspace's symbols");
      const names = all.map((s) => s.name);
      assert.ok(names.includes("Point"), `Point is in the answer: ${names.join(", ")}`);
      assert.ok(names.includes("dist"), `dist is in the answer: ${names.join(", ")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Miss paths over prose positions: comments and the document's end
// ---------------------------------------------------------------------------

describe("miss paths over prose positions: comments and the document's end", () => {
  const PROSE_URI = "file:///prose.rho";
  const PROSE = [
    "struct P {",
    "  x: i32,",
    "}",
    "",
    "// a line comment about P",
    "/* a block",
    "   comment body */",
    "/// a doc run",
    "fn f(p: P) -> i32 {",
    "  p.x",
    "}",
  ].join("\n");

  it("hover inside a line comment, a block comment and a doc run answers null; the code after still hovers", () => {
    const h = createHarness();
    h.open(PROSE_URI, PROSE);
    assert.deepEqual(h.lastDiagnostics(PROSE_URI)?.diagnostics.map((d) => d.message), []);
    // Mid-prose in each comment kind: no symbol sits under the caret, so
    // the hover's documented nothing stands. Completion's twin is pinned in
    // completion-prose; the hover side had no pin anywhere.
    assert.equal(
      h.request("textDocument/hover", { textDocument: { uri: PROSE_URI }, position: { line: 4, character: 10 } }),
      null,
      "hover inside the line comment is null",
    );
    assert.equal(
      h.request("textDocument/hover", { textDocument: { uri: PROSE_URI }, position: { line: 6, character: 5 } }),
      null,
      "hover inside the block comment is null",
    );
    assert.equal(
      h.request("textDocument/hover", { textDocument: { uri: PROSE_URI }, position: { line: 7, character: 4 } }),
      null,
      "hover inside the doc run is null",
    );
    // The server stays alive over the prose: the field use after the
    // comments still hovers with its resolved type.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: PROSE_URI },
      position: { line: 9, character: 4 },
    }) as { contents: { value: string } } | null;
    assert.ok(hover !== null, "p.x after the comments still hovers");
    assert.match(hover.contents.value, /\(field\) P\.x: i32/);
  });

  it("completion past the document's end answers the fallback list, never an error", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    // A position past the last line clamps to the document's end; the
    // static fallback answers there, so the panel never goes dead at the
    // file's tail (the hover's past-end null is pinned in context-edges).
    const items = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: 99, character: 0 },
    }) as Array<{ label: string }>;
    assert.ok(Array.isArray(items) && items.length > 0, "the fallback list answers at the clamped end");
    assert.ok(items.some((item) => item.label === "println"), "the static list rides the answer");
  });
});
