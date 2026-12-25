import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "@play-rho/compiler";
import {
  LspServer,
  type CodeAction,
  type LspDiagnostic,
  type LspTextEdit,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * The trait-visibility diagnostic's editor face: the language server
 * publishes the parser's two pointed refusals for the open buffer (`pub`
 * inside a trait body, `pub` on a trait impl's method) and offers the one
 * quick fix of the family — deleting the `pub` modifier. The edit is
 * mechanical: the modifier's span plus one trailing space, never across a
 * comment, and the fixed buffer compiles — the member without the modifier
 * is the accepted spelling.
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
    open(uri: string, text: string): void {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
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

/** One TextEdit applied over the source, last first. */
function applyEdits(source: string, edits: LspTextEdit[]): string {
  const at = (p: { line: number; character: number }): number => {
    let offset = 0;
    for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
    return offset + p.character;
  };
  const ordered = [...edits].sort((a, b) => at(b.range.start) - at(a.range.start));
  let result = source;
  for (const edit of ordered) {
    result = result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
  }
  return result;
}

/** The code actions the client asks for over one published diagnostic. */
function actionsFor(h: ReturnType<typeof createHarness>, uri: string, diagnostic: LspDiagnostic): CodeAction[] {
  const line = diagnostic.range.start.line;
  const resp = h.request("textDocument/codeAction", {
    textDocument: { uri },
    range: { start: { line, character: 0 }, end: { line, character: 400 } },
    context: { diagnostics: [diagnostic] },
  });
  return resp as CodeAction[];
}

const TRAIT_BODY_URI = "file:///workspace/trait-pub.rho";
const TRAIT_BODY_SOURCE = [
  "trait Greet {",
  "  pub fn hi(self) -> i32;",
  "}",
  "",
  "struct Cat {",
  "  w: i32,",
  "}",
  "",
  "impl Greet for Cat {",
  "  fn hi(self) -> i32 { self.w }",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

const TRAIT_IMPL_URI = "file:///workspace/impl-pub.rho";
const TRAIT_IMPL_SOURCE = [
  "trait Greet {",
  "  fn hi(self) -> i32;",
  "}",
  "",
  "struct Cat {",
  "  w: i32,",
  "}",
  "",
  "impl Greet for Cat {",
  "  pub fn hi(self) -> i32 { self.w }",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("the trait-visibility diagnostic and its quick fix", () => {
  it("pub inside a trait body publishes the pointed refusal, and the fix deletes the modifier", () => {
    const h = createHarness();
    h.open(TRAIT_BODY_URI, TRAIT_BODY_SOURCE);
    const published = h.lastDiagnostics(TRAIT_BODY_URI)?.diagnostics ?? [];
    const hit = published.find((d) => d.message.includes("a trait method takes no 'pub'"));
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => d.message)));
    assert.equal(hit.code, "E0100");
    assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-body" });
    // The diagnostic spans exactly the modifier.
    const line = TRAIT_BODY_SOURCE.split("\n")[1]!;
    assert.equal(hit.range.start.line, 1);
    assert.equal(hit.range.start.character, line.indexOf("pub"));
    assert.equal(hit.range.end.character, line.indexOf("pub") + 3);

    const actions = actionsFor(h, TRAIT_BODY_URI, hit);
    const fix = actions.find((a) => a.title === "Remove 'pub' — trait methods inherit the trait's visibility");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    assert.equal(fix.kind, "quickfix");
    const edits = fix.edit.changes[TRAIT_BODY_URI]!;
    assert.equal(edits.length, 1);
    const fixed = applyEdits(TRAIT_BODY_SOURCE, edits);
    assert.ok(fixed.includes("  fn hi(self) -> i32;"), fixed);
    assert.ok(!fixed.includes("pub fn hi"), fixed);
    const rechecked = check(fixed);
    assert.deepEqual(
      rechecked.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(rechecked.diagnostics),
    );
  });

  it("pub on a trait impl's method publishes the impl-side refusal with its fix", () => {
    const h = createHarness();
    h.open(TRAIT_IMPL_URI, TRAIT_IMPL_SOURCE);
    const published = h.lastDiagnostics(TRAIT_IMPL_URI)?.diagnostics ?? [];
    const hit = published.find((d) => d.message.includes("a trait impl's methods take no 'pub'"));
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => d.message)));
    assert.equal(hit.code, "E0100");
    assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-impl" });

    const actions = actionsFor(h, TRAIT_IMPL_URI, hit);
    const fix = actions.find((a) => a.title === "Remove 'pub' — a trait impl's methods take no modifier");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix.edit.changes[TRAIT_IMPL_URI]!;
    const fixed = applyEdits(TRAIT_IMPL_SOURCE, edits);
    assert.ok(fixed.includes("  fn hi(self) -> i32 { self.w }"), fixed);
    const rechecked = check(fixed);
    assert.deepEqual(
      rechecked.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(rechecked.diagnostics),
    );
  });

  it("the accepted spellings publish no visibility refusal", () => {
    const h = createHarness();
    const accepted = [
      "pub trait Greet {",
      "  fn hi(self) -> i32;",
      "}",
      "",
      "struct Cat {",
      "  w: i32,",
      "}",
      "",
      "impl Cat {",
      "  pub fn hi(self) -> i32 { self.w }",
      "}",
      "",
      "ext Cat {",
      "  pub fn tail(self) -> i32 { 0 }",
      "}",
      "",
      "impl Greet for Cat {",
      "  fn hi(self) -> i32 { self.w }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    h.open("file:///workspace/accepted.rho", accepted);
    const published = h.lastDiagnostics("file:///workspace/accepted.rho")?.diagnostics ?? [];
    const hits = published.filter((d) => d.message.includes("takes no 'pub'"));
    assert.deepEqual(hits, [], JSON.stringify(published.map((d) => d.message)));
  });

  it("the fix survives a doc comment between the modifier and the member", () => {
    // The edit deletes the modifier and one trailing space, never crossing
    // the comment: the doc comment still documents the member in the fixed
    // buffer, which compiles.
    const source = [
      "trait Greet {",
      "  pub /// the trait's voice",
      "  fn hi(self) -> i32;",
      "}",
      "",
      "struct Cat {",
      "  w: i32,",
      "}",
      "",
      "impl Greet for Cat {",
      "  fn hi(self) -> i32 { self.w }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    const h = createHarness();
    h.open("file:///workspace/doc-pub.rho", source);
    const published = h.lastDiagnostics("file:///workspace/doc-pub.rho")?.diagnostics ?? [];
    const hit = published.find((d) => d.message.includes("a trait method takes no 'pub'"));
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => d.message)));
    const actions = actionsFor(h, "file:///workspace/doc-pub.rho", hit);
    const fix = actions.find((a) => a.title === "Remove 'pub' — trait methods inherit the trait's visibility");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix.edit.changes["file:///workspace/doc-pub.rho"]!;
    const fixed = applyEdits(source, edits);
    assert.ok(fixed.includes("/// the trait's voice"), `the doc comment survived the deletion: ${fixed}`);
    assert.ok(fixed.includes("  /// the trait's voice\n  fn hi(self) -> i32;"), fixed);
    const rechecked = check(fixed);
    assert.deepEqual(
      rechecked.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(rechecked.diagnostics),
    );
  });

  it("the quick fix applies when the diagnostic sits on the file's last line", () => {
    // The impl block closes the file and carries no trailing newline: the
    // diagnostic and its edit reach the end-of-file boundary, where the
    // position/offset conversions have no further line to lean on.
    const source = [
      "trait Greet {",
      "  fn hi(self) -> i32;",
      "}",
      "",
      "struct Cat {",
      "  w: i32,",
      "}",
      "",
      "impl Greet for Cat { pub fn hi(self) -> i32 { self.w } }",
    ].join("\n");
    const h = createHarness();
    h.open("file:///workspace/last-line-pub.rho", source);
    const published = h.lastDiagnostics("file:///workspace/last-line-pub.rho")?.diagnostics ?? [];
    const hit = published.find((d) => d.message.includes("a trait impl's methods take no 'pub'"));
    assert.ok(hit !== undefined, JSON.stringify(published.map((d) => d.message)));
    const lastLine = source.split("\n").length - 1;
    assert.equal(hit.range.start.line, lastLine, "the diagnostic sits on the last line");
    const actions = actionsFor(h, "file:///workspace/last-line-pub.rho", hit);
    const fix = actions.find((a) => a.title === "Remove 'pub' — a trait impl's methods take no modifier");
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix.edit.changes["file:///workspace/last-line-pub.rho"]!;
    const fixed = applyEdits(source, edits);
    assert.ok(fixed.includes("impl Greet for Cat { fn hi(self) -> i32 { self.w } }"), fixed);
    assert.ok(!fixed.includes("pub"), fixed);
    const rechecked = check(fixed);
    assert.deepEqual(
      rechecked.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(rechecked.diagnostics),
    );
  });
});
