import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LspServer,
  type LspPosition,
  type PublishDiagnosticsParams,
  type SignatureHelp,
} from "../src/handlers.js";
import { formatFnSignature } from "../src/analysis/index.js";

/**
 * Default parameter values on the editor surfaces: signature help names the
 * defaulted parameter AND shows the value it fills (`width: i32 = 0`) on
 * plain and method callees alike, the active parameter tracks the written
 * arguments (the omitted slot stays reachable through its parameter span),
 * hover mirrors the written declaration, and the unresolved-AST branch
 * spells the same text the formatter would.
 */

function createHarness() {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  return {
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
      server.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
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

function offsetPosition(source: string, offset: number): LspPosition {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const SOURCE = [
  "fn pad(s: string, width: i32 = 8, punct: string = \"!\") -> string {",
  "  s",
  "}",
  "",
  "struct Counter {",
  "  n: i32,",
  "}",
  "",
  "impl Counter {",
  "  fn bump(self, step: i32 = 2) -> Counter {",
  "    Counter { n: self.n + step }",
  "  }",
  "}",
  "",
  "fn main() -> i32 {",
  "  let a = pad(\"x\");",
  "  let mut c = Counter { n: 1 };",
  "  let b = c.bump();",
  "  a.len() + b.n",
  "}",
  "",
].join("\n");

describe("signature help names defaulted parameters and their values", () => {
  it("the plain call's help spells `width: i32 = 8` with a span per parameter", () => {
    const h = createHarness();
    const uri = "file:///workspace/defaults.rho";
    h.open(uri, SOURCE);
    const caret = offsetPosition(SOURCE, SOURCE.indexOf("pad(\"x\")") + "pad(\"x\"".length);
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: caret,
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 1, "one resolved signature");
    const sig = help.signatures[0]!;
    assert.equal(
      sig.label,
      "fn pad(s: string, width: i32 = 8, punct: string = \"!\") -> string",
      "the defaulted parameters show the values omission fills",
    );
    assert.ok(sig.parameters !== undefined && sig.parameters.length === 3);
    const width = sig.parameters[1]!.label;
    assert.deepEqual(sig.label.slice(width[0], width[1]), "width: i32 = 8");
    const punct = sig.parameters[2]!.label;
    assert.deepEqual(sig.label.slice(punct[0], punct[1]), "punct: string = \"!\"");
    // The call wrote one argument; the caret sits in its slot (the omitted
    // defaults are reachable through their parameter spans).
    assert.equal(help.activeSignature, 0);
    assert.equal(help.activeParameter, 0);
  });

  it("the method call's help spells `step: i32 = 2`, self left out", () => {
    const h = createHarness();
    const uri = "file:///workspace/defaults-method.rho";
    h.open(uri, SOURCE);
    const caret = offsetPosition(SOURCE, SOURCE.indexOf("c.bump()") + "c.bump(".length);
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: caret,
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 1);
    const sig = help.signatures[0]!;
    assert.equal(sig.label, "fn bump(step: i32 = 2) -> Counter");
    assert.ok(sig.parameters !== undefined && sig.parameters.length === 1);
    const step = sig.parameters[0]!.label;
    assert.deepEqual(sig.label.slice(step[0], step[1]), "step: i32 = 2");
    assert.equal(help.activeParameter, 0);
  });

  it("hover mirrors the written declaration with its defaults", () => {
    const h = createHarness();
    const uri = "file:///workspace/defaults-hover.rho";
    h.open(uri, SOURCE);
    const caret = offsetPosition(SOURCE, SOURCE.indexOf("fn pad") + "fn pa".length);
    const hover = h.request("textDocument/hover", {
      textDocument: { uri },
      position: caret,
    });
    const text = JSON.stringify(hover);
    assert.ok(
      text.includes("width: i32 = 8"),
      `hover must show the default: ${text.slice(0, 400)}`,
    );
  });

  it("the unresolved-AST branch spells the same text the formatter would", () => {
    // The two printers the twin-drift harness synchronizes: a declaration
    // with defaults reads identically from both.
    const decl = {
      kind: "FnDecl",
      isPub: false,
      name: "pad",
      nameSpan: { start: 3, end: 6 },
      params: [
        { name: "s", nameSpan: { start: 8, end: 9 }, type: { kind: "NamedType", name: "string", typeArgs: [], span: { start: 11, end: 17 } }, span: { start: 8, end: 17 } },
        {
          name: "width",
          nameSpan: { start: 19, end: 24 },
          type: { kind: "NamedType", name: "i32", typeArgs: [], span: { start: 26, end: 29 } },
          defaultValue: { kind: "IntLitExpr", raw: "8", value: 8n, span: { start: 32, end: 33 } },
          span: { start: 19, end: 33 },
        },
      ],
      returnType: undefined,
      body: { kind: "BlockExpr", statements: [], tail: undefined, span: { start: 0, end: 0 } },
      span: { start: 0, end: 0 },
    } as never;
    assert.equal(formatFnSignature(decl), "fn pad(s: string, width: i32 = 8)");
  });
});
