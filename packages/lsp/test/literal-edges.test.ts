import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CompletionItemKind,
  LspServer,
  positionToOffset,
  type CompletionItem,
  type LspDiagnostic,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * Editor-side edges for the collection literal surfaces: the diagnostic
 * spans the checker gives literal errors survive didOpen AND incremental
 * didChange edits (the ranges keep naming the offending key/element), the
 * empty-set law's diagnostic carries its span to the editor, a deferred
 * binding assigned by a literal keeps the literal's element error pointed,
 * and the constructor completion re-offers the sugar once a shadowing local
 * is edited away.
 */

const URI = "file:///workspace/literal-edges.rho";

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

function open(h: Harness, source: string): void {
  h.notify("textDocument/didOpen", {
    textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
  });
}

function change(h: Harness, source: string, version: number): void {
  h.notify("textDocument/didChange", {
    textDocument: { uri: URI, version },
    contentChanges: [{ text: source }],
  });
}

function diagnostics(h: Harness): LspDiagnostic[] {
  return h.lastDiagnostics(URI)!.diagnostics;
}

/** The source text a published diagnostic's range covers. */
function rangeText(source: string, diag: LspDiagnostic): string {
  return source.slice(
    positionToOffset(source, diag.range.start),
    positionToOffset(source, diag.range.end),
  );
}

describe("LSP literal diagnostics: spans across didOpen and didChange", () => {
  it("a set literal's element error underlines the offending element", () => {
    const h = createHarness();
    const source = 'fn main() -> i32 {\n  let s: Set[i32] = { 1, "x" };\n  0\n}';
    open(h, source);
    const diag = diagnostics(h).find((d) => d.message.includes("set literal element"));
    assert.ok(diag !== undefined, `the element error publishes: ${diagnostics(h).map((d) => d.message).join(" | ")}`);
    assert.equal(rangeText(source, diag), '"x"');
  });

  it("[] under a Set annotation underlines the literal and teaches the Set.new() spelling", () => {
    const h = createHarness();
    const source = "fn main() -> i32 {\n  let s: Set[i32] = [];\n  0\n}";
    open(h, source);
    const diag = diagnostics(h).find((d) => d.message.includes("expected 'Set[i32]'"));
    assert.ok(diag !== undefined, `the empty-set error publishes: ${diagnostics(h).map((d) => d.message).join(" | ")}`);
    assert.equal(rangeText(source, diag), "[]");
    assert.match(diag.message, /Set\.new\(\)|'Array\[i32\]'/);
  });

  it("{} under a Set annotation underlines the braces with the map answer", () => {
    const h = createHarness();
    const source = "fn main() -> i32 {\n  let s: Set[i32] = {};\n  0\n}";
    open(h, source);
    const diag = diagnostics(h).find((d) => d.message.includes("expected 'Set[i32]'"));
    assert.ok(diag !== undefined);
    assert.equal(rangeText(source, diag), "{}");
  });

  it("the unhashable-key error underlines the map type annotation", () => {
    const h = createHarness();
    const source = "fn main() -> i32 {\n  let m: Map[f64, i32] = Map.new();\n  0\n}";
    open(h, source);
    const diag = diagnostics(h).find((d) => d.message.includes("cannot be hashed"));
    assert.ok(diag !== undefined, `the hash error publishes: ${diagnostics(h).map((d) => d.message).join(" | ")}`);
    assert.equal(rangeText(source, diag), "Map[f64, i32]");
    assert.match(diag.message, /'f64' cannot be hashed/);
  });

  it("spans re-resolve after an incremental edit moves the literal", () => {
    const h = createHarness();
    const before = 'fn main() -> i32 {\n  let a: Array[i32] = [1, "x"];\n  0\n}';
    open(h, before);
    const first = diagnostics(h).find((d) => d.message.includes("array literal element"));
    assert.ok(first !== undefined);
    assert.equal(rangeText(before, first), '"x"');

    // A prepended line moves the literal down one line; the span follows.
    const after = `// header comment\n${before}`;
    change(h, after, 2);
    const second = diagnostics(h).find((d) => d.message.includes("array literal element"));
    assert.ok(second !== undefined, "the error republishes after the edit");
    assert.equal(second.range.start.line, first.range.start.line + 1, "the span tracks the moved line");
    assert.equal(rangeText(after, second), '"x"');
  });

  it("a literal-assigned deferred binding keeps the element error pointed, not the binding", () => {
    const h = createHarness();
    const source = 'fn main() -> i32 {\n  let a: Array[i32];\n  a = [1, "x"];\n  0\n}';
    open(h, source);
    const diag = diagnostics(h).find((d) => d.message.includes("array literal element"));
    assert.ok(diag !== undefined, `the element error publishes: ${diagnostics(h).map((d) => d.message).join(" | ")}`);
    assert.equal(rangeText(source, diag), '"x"', "the error sits on the element, not the assignment");
  });
});

describe("LSP constructor completions: the shadow law across edits", () => {
  const h = createHarness();

  /** Completions with the caret right after `marker`'s first occurrence. */
  const itemsAfter = (source: string, marker: string): CompletionItem[] => {
    const offset = source.indexOf(marker) + marker.length;
    assert.ok(offset > marker.length, `fixture must contain '${marker}'`);
    const lines = source.slice(0, offset).split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  it("the sugar returns once the shadowing local is renamed away", () => {
    const shadowed =
      "fn main() -> i32 {\n  let Map = 7;\n  Map.\n  0\n}";
    open(h, shadowed);
    let items = itemsAfter(shadowed, "  Map.");
    assert.ok(
      !items.some((i) => i.kind === CompletionItemKind.Constructor),
      "a shadowed receiver offers no constructor",
    );

    // Rename the local: the receiver no longer names a local, so the type's
    // constructor comes back.
    const renamed = "fn main() -> i32 {\n  let Box = 7;\n  Map.\n  0\n}";
    change(h, renamed, 2);
    items = itemsAfter(renamed, "  Map.");
    const constructor = items.find((i) => i.kind === CompletionItemKind.Constructor);
    assert.ok(constructor !== undefined, `the sugar returns: ${items.map((i) => i.label).join(", ")}`);
    assert.equal(constructor.label, "new()");
    assert.match(constructor.detail ?? "", /Map\.new\(\) -> Map\[K, V\]/);
  });

  it("Bytes shows both arity forms only on a typed receiver, never a shadow", () => {
    const source = "fn main() -> i32 {\n  let Bytes = 3;\n  Bytes.\n  0\n}";
    open(h, source);
    const items = itemsAfter(source, "  Bytes.");
    assert.ok(
      !items.some((i) => (i.detail ?? "").includes("preallocates")),
      "no capacity arity through a shadowed receiver",
    );
  });
});
