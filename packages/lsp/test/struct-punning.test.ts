import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LspServer,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  type CompletionItem,
  type Hover,
  type LspPosition,
  type PublishDiagnosticsParams,
  type SemanticTokens,
} from "../src/handlers.js";

/**
 * The editing surfaces over field punning (`P { x, y }` — a bare identifier
 * field meaning `field: field`), every answer read off the same machinery
 * the longhand spelling uses:
 *
 * - Semantic tokens: a punned field colors exactly like the longhand field
 *   name it abbreviates — `property`, a use, not a declaration — while the
 *   base expression after `..` keeps the use classification (a variable).
 * - Hover on a punned field is the field hover (`(field) P.x: i32`), never
 *   a variable hover of the desugared value: the context walk matches the
 *   field's name span first.
 * - Go-to-definition on a punned field lands on the field declaration,
 *   like the longhand's.
 * - Completions at a field-name slot count a punned field as provided
 *   (`P { x, ` stops offering `x`), a longhand value (`P { x: y, `) does
 *   not shadow the fields.
 * - The checker's extended pun diagnostic publishes through the server
 *   unchanged: one pointed error, no undefined-variable cascade.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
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
  const notify = (method: string, params?: unknown): void => {
    server.handleMessage({
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    });
  };
  notify("initialized", {});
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
    notify,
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

const URI = "file:///pun.rho";

const SOURCE = [
  "struct P {",
  "  x: i32,",
  "  y: i32,",
  "}",
  "",
  "fn main() -> i32 {",
  "  let x = 3;",
  "  let y = 4;",
  "  let a = P { x, y };",
  "  let b = P { y, x: 10, ..a };",
  "  a.x + b.x + b.y",
  "}",
].join("\n");

function positionOf(source: string, needle: string, back = 0): LspPosition {
  const at = source.indexOf(needle) + needle.length - back;
  assert.ok(at >= needle.length - back, `fixture must contain '${needle}'`);
  const lines = source.slice(0, at).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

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

function semanticTokens(h: Harness): DecodedToken[] {
  const result = h.request("textDocument/semanticTokens/full", {
    textDocument: { uri: URI },
  }) as SemanticTokens;
  return decode(result.data);
}

describe("punning: the LSP surfaces", () => {
  it("colors a punned field like the longhand field name: property, a use", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const all = semanticTokens(h);
    // Line 8 `  let a = P { x, y };` — the literal name and the two puns.
    const punLine = all.filter((t) => t.line === 8);
    const at = (character: number): DecodedToken | undefined =>
      punLine.find((t) => t.character === character);
    assert.equal(at(10)?.type, "struct", "the literal's name");
    assert.equal(at(14)?.type, "property", "punned field `x`");
    assert.deepEqual(at(14)?.modifiers, [], "a punned field is a use, not a declaration");
    assert.equal(at(17)?.type, "property", "punned field `y`");
    // Line 9 `  let b = P { y, x: 10, ..a };` — the pun, the longhand, the base.
    const mixed = all.filter((t) => t.line === 9);
    const mixAt = (character: number): DecodedToken | undefined =>
      mixed.find((t) => t.character === character);
    assert.equal(mixAt(14)?.type, "property", "punned field `y`");
    assert.equal(mixAt(17)?.type, "property", "longhand field `x`");
    assert.equal(mixAt(26)?.type, "variable", "the `..a` base keeps its use classification");
  });

  it("hovers a punned field with the field's type, not the binding's", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "P { x", 1),
    }) as Hover;
    assert.ok(hover !== null, "the punned field hovers");
    assert.equal(hover.contents.value, "```rho\n(field) P.x: i32\n```");
  });

  it("goes to definition from a punned field to the field declaration", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const loc = h.request("textDocument/definition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "P { y", 1),
    });
    assert.ok(loc !== null, "the punned field resolves");
    assert.deepEqual(loc.range.start, { line: 2, character: 2 }, "lands on `y: i32,`");
    assert.deepEqual(loc.range.end, { line: 2, character: 3 });
  });

  it("counts a punned field as provided at the completion slot, a longhand value does not", () => {
    const h = createHarness();
    const mixed = [
      "struct P {",
      "  x: i32,",
      "  y: i32,",
      "  z: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = 1;",
      "  let y = 2;",
      "  let a = P { x, y, };",
      "  let b = P { x: x, y: y, };",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, mixed);
    const labelsOf = (items: CompletionItem[]): string[] => items.map((item) => item.label);

    // After the punned pair: only `z` remains.
    const afterPuns = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: positionOf(mixed, "P { x, y, }", 1),
    }) as CompletionItem[];
    assert.deepEqual(labelsOf(afterPuns).sort(), ["z"], JSON.stringify(afterPuns));

    // After the longhand pair spelling the same bindings: same answer.
    const afterLonghand = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: positionOf(mixed, "P { x: x, y: y, }", 1),
    }) as CompletionItem[];
    assert.deepEqual(labelsOf(afterLonghand).sort(), ["z"], JSON.stringify(afterLonghand));
  });

  it("publishes the extended pun diagnostic with no undefined-variable cascade", () => {
    const h = createHarness();
    const bad = [
      "struct P {",
      "  x: i32,",
      "  y: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let a = P { x: 1, y: 2 };",
      "  let q = P { z };",
      "  q.y",
      "}",
    ].join("\n");
    h.open(URI, bad);
    const diag = h.lastDiagnostics(URI);
    assert.ok(diag !== undefined);
    const messages = diag.diagnostics.map((d) => d.message);
    assert.ok(
      messages.some((m) => m === "'z' is not a field of struct 'P' and there is no binding 'z' to pun"),
      messages.join("\n"),
    );
    assert.ok(
      !messages.some((m) => m.includes("undefined variable 'z'")),
      messages.join("\n"),
    );
  });
});
