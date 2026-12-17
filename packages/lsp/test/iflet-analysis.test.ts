import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DocumentHighlightKind,
  LspServer,
  type DocumentHighlight,
  type Hover,
  type LspDiagnostic,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * The language server's face for `if let` / `while let`: a clean diagnostic
 * pass (no phantom parse errors), hover over a pattern binding, highlight of
 * a binding's uses inside a while-let body, and a rename that the real
 * checker accepts afterwards. The editor-facing promise of the sugar is that
 * it behaves like the match it sugars — these tests pin that.
 */

const URI = "file:///workspace/iflet-analysis.rho";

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

function messages(diagnostics: LspDiagnostic[]): string[] {
  return diagnostics.map((d) => d.message);
}

describe("if let / while let: the language server", () => {
  it("publishes no diagnostics for if-let, else-if-let chains and while-let", () => {
    const h = createHarness();
    h.notify("initialize", { capabilities: {} });
    const diags = (() => {
      h.notify("textDocument/didOpen", {
        textDocument: {
          uri: URI,
          languageId: "rho",
          version: 1,
          text: `fn main() -> i32 {
  let stock: Map[string, i32] = { "pin": 10, "nut": 3 };
  let mut n = 0;
  if let Some(v) = stock.get("pin") {
    n += v;
  } else if let Some(w) = stock.get("nut") {
    n += w;
  } else {
    n += 1;
  }
  let mut i = 0;
  while let Some(c) = "rho".charAt(i) {
    n += c as i32;
    i += 1;
  }
  n
}
`,
        },
      });
      return h.lastDiagnostics(URI)!.diagnostics;
    })();
    assert.deepEqual(messages(diags), [], messages(diags).join("; "));
  });

  it("publishes the checker's irrefutable-pattern error, not a parse error", () => {
    const h = createHarness();
    h.notify("initialize", { capabilities: {} });
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: URI,
        languageId: "rho",
        version: 1,
        text: `fn main() -> i32 {
  let x = 3;
  if let y = x {
    return y;
  }
  return 0;
}
`,
      },
    });
    const msgs = messages(h.lastDiagnostics(URI)!.diagnostics);
    assert.ok(msgs.some((m) => m.includes("irrefutable")), msgs.join("; "));
    assert.ok(!msgs.some((m) => m.toLowerCase().includes("expected ']'")), msgs.join("; "));
  });

  it("hovers a while-let pattern binding with its Option payload type", () => {
    const h = createHarness();
    h.notify("initialize", { capabilities: {} });
    const source = `fn main() -> i32 {
  let mut i = 0;
  let mut n = 0;
  while let Some(c) = "rho".charAt(i) {
    n += c as i32;
    i += 1;
  }
  n
}
`;
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
    // The caret on the pattern binding `c` (first occurrence).
    const offset = source.indexOf("Some(c)") + "Some(".length;
    let line = 0;
    let col = offset;
    const lines = source.split("\n");
    while (col > lines[line]!.length) {
      col -= lines[line]!.length + 1;
      line += 1;
    }
    const result = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: { line, character: col },
    });
    const hover = result.result as Hover | null;
    assert.ok(hover !== undefined && hover !== null, "the binding hovers");
    const text = JSON.stringify(hover);
    assert.ok(text.includes("char"), `hover names the payload type: ${text}`);
  });

  it("highlights a while-let binding across its body uses", () => {
    const h = createHarness();
    h.notify("initialize", { capabilities: {} });
    const source = `fn main() -> i32 {
  let mut i = 0;
  let mut n = 0;
  while let Some(c) = "rho".charAt(i) {
    n += c as i32;
    i += 1;
  }
  n
}
`;
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
    const offset = source.indexOf("Some(c)") + "Some(".length;
    let line = 0;
    let col = offset;
    const lines = source.split("\n");
    while (col > lines[line]!.length) {
      col -= lines[line]!.length + 1;
      line += 1;
    }
    const result = h.request("textDocument/documentHighlight", {
      textDocument: { uri: URI },
      position: { line, character: col },
    });
    const highlights = (result.result as DocumentHighlight[] | null) ?? [];
    assert.ok(highlights.length >= 2, `the binding and its body use highlight (${highlights.length})`);
    // The pattern's own span is the declaration (kind omitted = Text); the
    // body use is a Read.
    assert.ok(
      highlights.some((hl) => hl.kind === DocumentHighlightKind.Read),
      JSON.stringify(highlights),
    );
  });

  it("renames an if-let binding and the result re-type-checks", () => {
    const h = createHarness();
    h.notify("initialize", { capabilities: {} });
    const source = `fn main() -> i32 {
  let stock: Map[string, i32] = { "pin": 10 };
  let mut n = 0;
  if let Some(v) = stock.get("pin") {
    n += v;
  }
  n
}
`;
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
    const offset = source.indexOf("Some(v)") + "Some(".length;
    let line = 0;
    let col = offset;
    const lines = source.split("\n");
    while (col > lines[line]!.length) {
      col -= lines[line]!.length + 1;
      line += 1;
    }
    const result = h.request("textDocument/rename", {
      textDocument: { uri: URI },
      position: { line, character: col },
      newName: "found",
    });
    // The server answers in the documentChanges form (a versioned edit set
    // over the open document).
    const edit = result.result as {
      changes?: Record<string, Array<{ newText: string }>>;
      documentChanges?: Array<{
        textDocument: { uri: string };
        edits: Array<{ newText: string }>;
      }>;
    } | null;
    assert.ok(edit !== null, "rename produced an edit");
    const rawEdits =
      edit.documentChanges !== undefined
        ? edit.documentChanges.find((dc) => dc.textDocument.uri === URI)!.edits
        : edit.changes![URI]!;
    const edits = rawEdits as unknown as Array<{
      newText: string;
      range: { start: { line: number; character: number }; end: { line: number; character: number } };
    }>;
    const renamed = applyEdits(source, edits);
    assert.ok(renamed.includes("if let Some(found)"), renamed);
    assert.ok(renamed.includes("n += found;"), renamed);
    // The renamed text opens clean: the real checker accepts it.
    h.notify("textDocument/didChange", {
      textDocument: { uri: URI, version: 2 },
      contentChanges: [{ text: renamed }],
    });
    const diags = h.lastDiagnostics(URI)!.diagnostics;
    assert.deepEqual(messages(diags), [], messages(diags).join("; "));
  });
});

/** Apply the server's LSP edits to the text (they are disjoint, in order). */
function applyEdits(
  text: string,
  edits: Array<{ newText: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }>,
): string {
  const lines = text.split("\n");
  const offsetOf = (position: { line: number; character: number }): number => {
    let off = 0;
    for (let i = 0; i < position.line; i++) off += lines[i]!.length + 1;
    return off + position.character;
  };
  const sorted = [...edits].sort(
    (a, b) => offsetOf(a.range.start) - offsetOf(b.range.start),
  );
  let out = "";
  let cursor = 0;
  for (const edit of sorted) {
    const start = offsetOf(edit.range.start);
    const end = offsetOf(edit.range.end);
    out += text.slice(cursor, start) + edit.newText;
    cursor = end;
  }
  return out + text.slice(cursor);
}
