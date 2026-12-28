import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer, type WireInlayHint } from "../src/handlers.js";
import { INLAY_HINT_KIND_PARAMETER } from "../src/analysis/index.js";

/**
 * The parameter-name inlay hints' callee shapes, off the real server's
 * `textDocument/inlayHint` answer. The inferred-`let` type hints and the
 * parameterHints configuration knob have their own pins (lints-inlays.test.ts,
 * configuration.test.ts); the shapes below answer which DECLARATION a call's
 * argument rows read — the variadic call's fixed prefix (the gathered tail
 * aligns with no declared row), the extern's declared parameters, and the
 * overload call whose member the checker recorded per call — plus the walk's
 * reach through the secondary statement and expression shapes (a while
 * condition, an assignment value, unary and cast operands, collection
 * literals, a loop body) and the quiet laws (a call with fewer than two
 * arguments hints nothing).
 */

interface Harness {
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
}

function createHarness(): Harness {
  const server = new LspServer({ sendNotification: () => {} });
  let nextId = 1;
  return {
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      if (resp.error !== undefined) throw new Error(`${method} failed: ${resp.error.message}`);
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

/** The parameter hints flattened to where they sit and what they name. */
function paramHints(hints: WireInlayHint[]): Array<{ line: number; character: number; label: string }> {
  assert.equal(INLAY_HINT_KIND_PARAMETER, 2, "the parameter kind is the LSP's number 2 on this wire");
  return hints
    .filter((hint) => hint.kind === INLAY_HINT_KIND_PARAMETER)
    .map((hint) => ({
      line: hint.position.line,
      character: hint.position.character,
      label: String(hint.label),
    }))
    .sort((a, b) => a.line - b.line || a.character - b.character);
}

describe("parameter-name inlay hints: the callee shapes", () => {
  const URI = "file:///workspace/param-shapes.rho";

  it("a variadic call hints only its fixed prefix: the gathered tail aligns with no row", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    const source = [
      "fn tag(a: i32, rest: i32...) -> i32 {",
      "  a + rest.len() as i32",
      "}",
      "",
      "fn main() -> i32 {",
      "  tag(1, 2, 3)",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hints = paramHints(
      h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[],
    );
    // One argument row declared before the rest parameter; the two gathered
    // tail arguments carry no hint, and the rest parameter itself never does.
    assert.deepEqual(hints, [{ line: 5, character: 6, label: "a:" }], JSON.stringify(hints));
  });

  it("an extern call's arguments read the extern declaration's rows", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    const source = [
      'extern "host" fn write(fd: i32, label: string) -> i32;',
      "",
      "fn main() -> i32 {",
      '  write(2, "out")',
      "}",
    ].join("\n");
    h.open(URI, source);
    const hints = paramHints(
      h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[],
    );
    assert.deepEqual(
      hints,
      [
        { line: 3, character: 8, label: "fd:" },
        { line: 3, character: 11, label: "label:" },
      ],
      JSON.stringify(hints),
    );
  });

  it("an overload call the checker recorded per call reads the winning member's rows", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    const source = [
      "fn draw(x: i32, y: i32) -> i32 {",
      "  x + y",
      "}",
      "",
      "fn draw(s: string, t: string) -> i32 {",
      "  s.len() + t.len()",
      "}",
      "",
      "fn main() -> i32 {",
      "  draw(1, 2) + draw(\"a\", \"b\")",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hints = paramHints(
      h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[],
    );
    // The checker's per-call records name the member each call picked, so
    // both call sites hint under their own member's parameter names.
    assert.deepEqual(
      hints,
      [
        { line: 9, character: 7, label: "x:" },
        { line: 9, character: 10, label: "y:" },
        { line: 9, character: 20, label: "s:" },
        { line: 9, character: 25, label: "t:" },
      ],
      JSON.stringify(hints),
    );
  });

  it("calls with fewer than two arguments stay quiet, everywhere the walk reaches", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    const source = [
      "fn one(x: i32) -> i32 {",
      "  x",
      "}",
      "",
      "fn main() -> i32 {",
      "  one(1) + one(2)",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hints = paramHints(
      h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[],
    );
    assert.deepEqual(hints, [], JSON.stringify(hints));
  });

  it("the walk reaches a while condition, an assignment value, unary and cast operands, collection literals and a loop body", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    const source = [
      "fn pair(a: i32, b: i32) -> i32 {",
      "  a + b",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut i = 0;",
      "  while i < pair(1, 2) {",
      "    i += pair(3, 4);",
      "    i += 1;",
      "  }",
      "  let neg = -pair(5, 6);",
      "  let arr = [pair(7, 8), pair(9, 10)];",
      "  let wide = pair(11, 12) as f64;",
      "  let m = map { 1: pair(13, 14) };",
      "  for k in arr {",
      "    let q = pair(k, 0);",
      "    if q == 0 { break; }",
      "  }",
      "  i + neg",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hints = paramHints(
      h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[],
    );
    const byLine = new Map(hints.map((hint) => [hint.line, hints.filter((x) => x.line === hint.line).map((x) => x.label)]));
    assert.deepEqual(byLine.get(6), ["a:", "b:"], "the while condition");
    assert.deepEqual(byLine.get(7), ["a:", "b:"], "the assignment's value");
    assert.deepEqual(byLine.get(10), ["a:", "b:"], "a unary operand");
    assert.deepEqual(byLine.get(11), ["a:", "b:", "a:", "b:"], "array literal elements");
    assert.deepEqual(byLine.get(12), ["a:", "b:"], "a cast operand");
    assert.deepEqual(byLine.get(13), ["a:", "b:"], "a map literal's value");
    assert.deepEqual(byLine.get(15), ["a:", "b:"], "the loop body");
    assert.equal(hints.length, 16, JSON.stringify(hints));
  });
});
