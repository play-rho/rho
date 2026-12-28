import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type CodeAction,
  type CompletionItem,
  type Hover,
  type LspPosition,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * The bracket index list's editor surface: `a[i, j]` reads and writes
 * through an `impl Index`'s overload members, the refusals (the list no
 * overload takes naming the candidate signatures, and the impl member
 * answering `Option`) publish through the server's diagnostics, the hover
 * and the dot completion read the receiver the same way they read any
 * method surface, and a mechanical fix-it answers beside them. Everything
 * runs through the real server over a real file.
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
    onExit: () => {},
  });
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

/** The caret position at `needle`'s first character. */
function at(source: string, needle: string): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1]!.length,
  };
}

/** The caret position just after `needle`'s first occurrence. */
function after(source: string, needle: string): LspPosition {
  const offset = source.indexOf(needle) + needle.length;
  assert.ok(offset >= needle.length, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1]!.length,
  };
}

/** The hover's ```rho fence text, without the fence. */
function hoverText(hover: Hover | null, label: string): string {
  assert.ok(hover !== null, `expected a hover for ${label}`);
  const fence = /```rho\r?\n([^]*?)\r?\n```/.exec(hover.contents.value);
  assert.ok(fence !== null, `hover has no rho fence for ${label}: ${hover.contents.value}`);
  return fence[1]!;
}

function openFixture(
  h: Harness,
  name: string,
  source: string,
): { uri: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-index-lists-"));
  const filePath = join(dir, name);
  writeFileSync(filePath, source);
  const uri = pathToFileURL(filePath).href;
  h.open(uri, source);
  return { uri, dir };
}

describe("LSP: the bracket index list surface", () => {
  const SOURCE = [
    "struct Grid {",
    "  cells: Array[i32],",
    "}",
    "",
    "impl Index for Grid {",
    "  type Item = i32;",
    "  fn get(self, i: i32) -> i32 {",
    "    return self.cells[i];",
    "  }",
    "  fn set(mut self, i: i32, v: i32) {",
    "    self.cells[i] = v;",
    "  }",
    "  fn get(self, i: i32, j: i32) -> i32 {",
    "    return self.cells[i] * 10 + self.cells[j];",
    "  }",
    "  fn set(mut self, i: i32, j: i32, v: i32) {",
    "    self.cells[i] = v;",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut g = Grid { cells: [1, 2, 3, 4] };",
    "  let y = g[1, 2];",
    "  g[0, 3] = 9;",
    "  return y;",
    "}",
  ].join("\n");

  it("the working list surface publishes no diagnostics", () => {
    const h = createHarness();
    const { uri, dir } = openFixture(h, "lists.rho", SOURCE);
    try {
      const published = h.lastDiagnostics(uri)!;
      assert.deepEqual(
        published.diagnostics.map((d) => d.message),
        [],
        `expected a clean sheet, got: ${JSON.stringify(published.diagnostics)}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the receiver of a list read and a list write hovers as the struct", () => {
    const h = createHarness();
    const { uri, dir } = openFixture(h, "lists.rho", SOURCE);
    try {
      const readHover = h.request("textDocument/hover", {
        textDocument: { uri },
        position: at(SOURCE, "g[1, 2]"),
      }) as Hover | null;
      assert.equal(
        hoverText(readHover, "the list read's receiver"),
        "let mut g: Grid",
        "the list read's receiver hovers as its binding",
      );
      const writeHover = h.request("textDocument/hover", {
        textDocument: { uri },
        position: at(SOURCE, "g[0, 3] = 9"),
      }) as Hover | null;
      assert.equal(
        hoverText(writeHover, "the list write's receiver"),
        "let mut g: Grid",
        "the list write's receiver hovers as its binding",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dot completion on the list receiver lists the impl's members", () => {
    const h = createHarness();
    // The incomplete member access: the caret sits right after the dot, so
    // the dot-completion context reads the receiver.
    const source = SOURCE.replace("  return y;", "  let members = g.\n  return y;");
    const { uri, dir } = openFixture(h, "lists.rho", source);
    try {
      const completion = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "let members = g."),
      }) as Array<CompletionItem> | { items: Array<CompletionItem> };
      const items = Array.isArray(completion) ? completion : completion.items;
      const names = items.map((item) => item.label);
      for (const member of ["get", "set"]) {
        assert.ok(
          names.includes(member),
          `the receiver's members must include '${member}'; got: ${names.join(", ")}`,
        );
      }
      for (const item of items) {
        assert.ok(
          !item.label.includes("$"),
          `no mangled overload spelling leaks into completion: ${item.label}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the list no overload takes publishes E0224 naming the candidate signatures", () => {
    const h = createHarness();
    const refused = [
      "struct Cell {",
      "  n: i32,",
      "}",
      "",
      "impl Index for Cell {",
      "  type Item = i32;",
      "  fn get(self, i: i32) -> i32 {",
      "    return self.n;",
      "  }",
      "  fn set(mut self, i: i32, v: i32) {",
      "    self.n = v;",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let c = Cell { n: 1 };",
      "  return c[0, 1];",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "refused.rho", refused);
    try {
      const published = h.lastDiagnostics(uri)!;
      const hit = published.diagnostics.find((d) => d.code === "E0224");
      assert.ok(hit !== undefined, `expected E0224, got: ${JSON.stringify(published.diagnostics)}`);
      assert.ok(
        hit.message.includes("no overload of 'Cell.get' takes 2 argument(s)"),
        `the refusal names the call: ${hit.message}`,
      );
      assert.ok(
        hit.message.includes("'Cell.get(i32) -> i32'"),
        `the refusal names the candidate signatures: ${hit.message}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an impl member answering Option publishes E0255 naming the trap law", () => {
    const h = createHarness();
    const refused = [
      "struct Grid {",
      "  cells: Array[i32],",
      "}",
      "",
      "impl Index for Grid {",
      "  type Item = i32;",
      "  fn get(self, i: i32) -> i32 {",
      "    return self.cells[i];",
      "  }",
      "  fn set(mut self, i: i32, v: i32) {",
      "    self.cells[i] = v;",
      "  }",
      "  fn get(self, i: i32, j: i32) -> Option[i32] {",
      "    return None;",
      "  }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const { uri, dir } = openFixture(h, "option-answer.rho", refused);
    try {
      const published = h.lastDiagnostics(uri)!;
      const hit = published.diagnostics.find((d) => d.code === "E0255");
      assert.ok(hit !== undefined, `expected E0255, got: ${JSON.stringify(published.diagnostics)}`);
      assert.ok(
        hit.message.includes("no overload of an index form answers Option"),
        `the refusal names the trap law: ${hit.message}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a mechanical fix-it answers beside the list surface", () => {
    const h = createHarness();
    // An unknown name with exactly one close candidate carries the rename
    // fix — the same quick-fix surface any document has, answered on a
    // document whose program is a bracket index list's own.
    const source = SOURCE.replace("return y;", "return y2;");
    const { uri, dir } = openFixture(h, "fixme.rho", source);
    try {
      const published = h.lastDiagnostics(uri)!;
      const line = source.split("\n").findIndex((text) => text.includes("y2"));
      const actions = h.request("textDocument/codeAction", {
        textDocument: { uri },
        range: { start: { line, character: 0 }, end: { line, character: 400 } },
        context: { diagnostics: published.diagnostics.filter((d) => d.range.start.line === line) },
      }) as Array<CodeAction>;
      const rename = actions.find((action) => action.title.includes("'y'"));
      assert.ok(
        rename !== undefined,
        `expected the rename fix for the close candidate, got: ${JSON.stringify(actions.map((a) => a.title))}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
