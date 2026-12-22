import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer, positionToOffset, type LspPosition, type SignatureHelp } from "../src/handlers.js";
import { formatFnSignature } from "../src/analysis/index.js";

/**
 * The variadic surfaces on the editor side: signature help spells the rest
 * parameter the shape the source wrote (`rest: i32...`, the element it
 * gathers — never the gathered array or the refined slice view the checker
 * builds), the gathered tail names the rest slot, an overload set lists its
 * variadic member beside the fixed one with the same spelling, hover mirrors
 * the written declaration, and the unresolved-AST branch spells the same
 * text the formatter would.
 */

function createHarness() {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    onExit: () => {},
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
  };
}

function offsetPosition(source: string, offset: number): LspPosition {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const SOURCE = [
  "fn tag(a: i32) -> i32 {",
  "  a * 100",
  "}",
  "",
  "fn tag(a: i32, rest: i32...) -> i32 {",
  "  let mut acc = a;",
  "  for v in rest {",
  "    acc += v;",
  "  }",
  "  acc",
  "}",
  "",
  "fn sum(rest: T...) -> T {",
  "  let mut total = 0;",
  "  for v in rest {",
  "    total += v;",
  "  }",
  "  total",
  "}",
  "",
  "fn main() -> i32 {",
  "  let x = tag(7, 2, 4);",
  "  let s = sum(1, 2, 3);",
  "  x + s",
  "}",
].join("\n");

function helpAt(source: string, uri: string, needle: string, caretAfter: string): SignatureHelp {
  const h = createHarness();
  h.open(uri, source);
  const caret = offsetPosition(source, source.indexOf(needle) + caretAfter.length);
  return h.request("textDocument/signatureHelp", {
    textDocument: { uri },
    position: caret,
  }) as SignatureHelp;
}

describe("signature help spells a variadic rest the shape the source wrote", () => {
  it("the set lists both members, the variadic one active with the rest slot", () => {
    const help = helpAt(SOURCE, "file:///workspace/variadic-help.rho", "tag(7, 2, 4)", "tag(7, 2, 4");
    assert.equal(help.signatures.length, 2, `both members listed: ${JSON.stringify(help.signatures)}`);
    assert.equal(help.signatures[0]!.label, "fn tag(a: i32) -> i32");
    assert.equal(help.signatures[1]!.label, "fn tag(a: i32, rest: i32...) -> i32");
    // The arity window picks the variadic member at three arguments; the
    // gathered tail names the rest slot (the caret past the last gathered
    // argument stays in it).
    assert.equal(help.activeSignature, 1);
    assert.equal(help.activeParameter, 1);
    const sig = help.signatures[1]!;
    assert.ok(sig.parameters !== undefined && sig.parameters.length === 2);
    const rest = sig.parameters[1]!.label;
    assert.deepEqual(sig.label.slice(rest[0], rest[1]), "rest: i32...");
  });

  it("the inferred element's help spells the parameter the source wrote", () => {
    const help = helpAt(SOURCE, "file:///workspace/variadic-inferred.rho", "sum(1, 2, 3)", "sum(1, 2, 3");
    assert.equal(help.signatures.length, 1);
    assert.equal(help.signatures[0]!.label, "fn sum(rest: T...) -> T");
    const sig = help.signatures[0]!;
    assert.ok(sig.parameters !== undefined && sig.parameters.length === 1);
    const rest = sig.parameters[0]!.label;
    assert.deepEqual(sig.label.slice(rest[0], rest[1]), "rest: T...");
  });

  it("the fixed member keeps its plain label at its own arity", () => {
    const help = helpAt(SOURCE, "file:///workspace/variadic-fixed.rho", "tag(7, 2, 4)", "tag(7");
    assert.equal(help.signatures[0]!.label, "fn tag(a: i32) -> i32");
    assert.ok(help.signatures[0]!.parameters !== undefined && help.signatures[0]!.parameters!.length === 1);
  });

  it("hover mirrors the written declaration with the element spelling", () => {
    const h = createHarness();
    const uri = "file:///workspace/variadic-hover.rho";
    h.open(uri, SOURCE);
    const caret = offsetPosition(SOURCE, SOURCE.indexOf("fn tag(a: i32, rest") + "fn ta".length);
    const hover = h.request("textDocument/hover", { textDocument: { uri }, position: caret });
    const text = JSON.stringify(hover);
    assert.ok(text.includes("rest: i32..."), `hover must spell the rest: ${text.slice(0, 400)}`);
    assert.ok(!text.includes("Slice[i32]"), `hover must not spell the refined view: ${text.slice(0, 400)}`);
    assert.ok(!text.includes("rest: Array[i32]"), `hover must not spell the gathered array: ${text.slice(0, 400)}`);
  });

  it("the unresolved-AST branch spells the same text the formatter would", () => {
    const decl = {
      kind: "FnDecl",
      isPub: false,
      name: "tag",
      nameSpan: { start: 3, end: 6 },
      params: [
        { name: "a", nameSpan: { start: 7, end: 8 }, type: { kind: "NamedType", name: "i32", typeArgs: [], span: { start: 10, end: 13 } }, span: { start: 7, end: 13 } },
        {
          name: "rest",
          nameSpan: { start: 15, end: 19 },
          type: { kind: "NamedType", name: "i32", typeArgs: [], span: { start: 21, end: 24 } },
          variadic: true,
          span: { start: 15, end: 24 },
        },
      ],
      returnType: undefined,
      body: { kind: "BlockExpr", statements: [], tail: undefined, span: { start: 0, end: 0 } },
      span: { start: 0, end: 0 },
    } as never;
    assert.equal(formatFnSignature(decl), "fn tag(a: i32, rest: i32...)");
  });
});
