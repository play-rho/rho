import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LspServer,
  type CompletionItem,
  type Hover,
  type WireInlayHint,
} from "../src/handlers.js";

/**
 * The async value's editor surface: the future's designed type name. The
 * checker mints every async fn a frame struct internally (`Future$<fn>`,
 * the state machine's words), and the docs promise clean async types — so
 * every user-facing answer prints the designed `Future[T]` name (T the
 * fn's return type, the value `await` delivers): the binding's hover, its
 * type inlay, and a member completion that offers nothing (the frame's
 * fields are the machine's own — the checker refuses field access, the
 * async vocabulary is the await and `cancelled(f)`). The same fixture pins
 * the ordinary neighbors (an await's Result inlay) so the async display is
 * read against the spellings around it.
 */

const SOURCE = [
  'extern "host" async fn work(n: i32) -> i32;',
  "",
  "async fn compute(n: i32) -> i32 {",
  "  let r = await work(n);",
  "  return match r { Ok(x) => x, Err(_) => 0 };",
  "}",
  "",
  "fn main() -> i32 {",
  "  let f = compute(3);",
  "  return 0;",
  "}",
].join("\n");

const RESULT_SOURCE = [
  "enum Fail { Bad }",
  "",
  "async fn make() -> Result[i32, Fail] {",
  "  Ok(7)",
  "}",
  "",
  "fn main() -> i32 {",
  "  let f = make();",
  "  return 0;",
  "}",
].join("\n");

interface Harness {
  open(uri: string, text: string): void;
  hover(uri: string, line: number, character: number): Hover | null;
  inlays(uri: string): WireInlayHint[];
  completionsAt(uri: string, source: string, marker: string): CompletionItem[];
}

function createHarness(): Harness {
  const server = new LspServer({ sendNotification: () => {} });
  let nextId = 1;
  const call = (method: string, params?: unknown): any =>
    server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    )?.result;
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  const uriOf = (name: string): string => `file:///fut/${name}`;
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    hover(uri, line, character) {
      return call("textDocument/hover", {
        textDocument: { uri },
        position: { line, character },
      });
    },
    inlays(uri) {
      return (
        call("textDocument/inlayHint", {
          textDocument: { uri },
          ranges: [{ start: { line: 0, character: 0 }, end: { line: 40, character: 0 } }],
        }) ?? []
      );
    },
    completionsAt(uri, source, marker) {
      const at = source.indexOf(marker) + marker.length;
      assert.ok(at > marker.length, `fixture must contain '${marker}'`);
      const lines = source.slice(0, at).split("\n");
      const items = call("textDocument/completion", {
        textDocument: { uri },
        position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
      });
      return Array.isArray(items) ? items : items?.items ?? [];
    },
  };
}

describe("the future's editor surface: the designed async type name", () => {
  const h = createHarness();
  const uri = "file:///fut/fut.rho";
  const resultUri = "file:///fut/fut-result.rho";
  h.open(uri, SOURCE);
  h.open(resultUri, RESULT_SOURCE);

  it("the binding's hover spells Future[T], never the internal frame name", () => {
    // `let f = compute(3);` — the binding's own name.
    const hover = h.hover(uri, 8, 6);
    assert.ok(hover !== null, "the binding hovers");
    const text = typeof hover.contents === "string" ? hover.contents : hover.contents.value;
    assert.ok(text.includes("let f: Future[i32]"), text);
    assert.equal(text.includes("Future$"), false, text);
  });

  it("the binding's type inlay spells the same name", () => {
    const inlays = h.inlays(uri);
    const hit = inlays.find((hint) => hint.position.line === 8);
    assert.ok(hit !== undefined, JSON.stringify(inlays));
    assert.equal(hit.label, ": Future[i32]", hit.label);
    assert.equal(hit.label.includes("Future$"), false);
  });

  it("a Result-answer future spells the delivered Result under the name", () => {
    const inlays = h.inlays(resultUri);
    const hit = inlays.find((hint) => hint.position.line === 7);
    assert.ok(hit !== undefined, JSON.stringify(inlays));
    assert.equal(hit.label, ": Future[Result[i32, Fail]]", hit.label);
  });

  it("the await's delivered value inlays the ordinary Result beside it", () => {
    // The neighbor leg: the await sugar's own binding keeps the plain
    // delivered spelling, so the Future name reads against it.
    const inlays = h.inlays(uri);
    const hit = inlays.find((hint) => hint.position.line === 3);
    assert.ok(hit !== undefined, JSON.stringify(inlays));
    assert.equal(hit.label, ": Result[i32, JsError]", hit.label);
  });

  it("member completion on a future offers nothing: the frame fields are not surface", () => {
    const dotSource = SOURCE.replace("return 0;", "let x = f.\n  return 0;");
    const dotUri = "file:///fut/fut-dot.rho";
    h.open(dotUri, dotSource);
    const items = h.completionsAt(dotUri, dotSource, "let x = f.");
    assert.deepEqual(
      items.map((item) => item.label),
      [],
      JSON.stringify(items.map((item) => item.label)),
    );
  });
});
