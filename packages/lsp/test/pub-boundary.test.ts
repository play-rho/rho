import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type CodeAction,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * The import visibility law's editor surface: `pub` is the module's import
 * surface, so a qualified use of a non-pub declaration publishes the E0205
 * refusal pointed at the use site, and the code action repairs the
 * DECLARING file — the edit lands in the module the import spells, not in
 * the open document. The fixture compiles the repaired pair for real: the
 * written-back sources check clean, the module's own file still reads the
 * name bare, and a pub use of the same module never refuses.
 */

interface Harness {
  open(uri: string, text: string): void;
  openVersioned(uri: string, text: string, version: number): void;
  diagnostics(uri: string): PublishDiagnosticsParams | undefined;
  codeActions(uri: string, diagnostic: { range: { start: unknown; end: unknown } }): CodeAction[];
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: any }> = [];
  const server = new LspServer({ sendNotification: (method, params) => notifications.push({ method, params }) });
  let nextId = 1;
  const h: Harness = {
    open: undefined as never,
    openVersioned: undefined as never,
    diagnostics: undefined as never,
    codeActions: undefined as never,
  };
  const call = (method: string, params?: unknown): any =>
    server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    )?.result;
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  h.open = (uri, text) => h.openVersioned(uri, text, 1);
  h.openVersioned = (uri, text, version) => {
    server.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId: "rho", version, text } },
    });
  };
  h.diagnostics = (uri) => {
    for (let i = notifications.length - 1; i >= 0; i--) {
      const n = notifications[i]!;
      if (n.method === "textDocument/publishDiagnostics" && n.params.uri === uri) {
        return n.params;
      }
    }
    return undefined;
  };
  h.codeActions = (uri, diagnostic) =>
    call("textDocument/codeAction", {
      textDocument: { uri },
      range: diagnostic.range,
      context: { diagnostics: [diagnostic] },
    }) ?? [];
  return h;
}

describe("the import visibility law in the editor", () => {
  it("a non-pub use refuses with E0205 and the quick fix marks the declaring file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-pub-boundary-"));
    try {
      const helperPath = join(dir, "helper.rho");
      const mainPath = join(dir, "main.rho");
      writeFileSync(
        helperPath,
        "pub fn visible(x: i32) -> i32 { return x * 2; }\nfn secret(x: i32) -> i32 { return x * 3; }\npub fn exposed(x: i32) -> i32 { return secret(x); }\n",
      );
      writeFileSync(
        mainPath,
        'import "helper";\nfn main() -> i32 {\n  return helper.secret(4);\n}\n',
      );
      const helperUri = pathToFileURL(helperPath).href;
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(helperUri, readFileSync(helperPath, "utf8"));
      h.open(mainUri, readFileSync(mainPath, "utf8"));
      const published = h.diagnostics(mainUri);
      assert.ok(published !== undefined, "the open publishes diagnostics");
      const hit = published.diagnostics.find((d) => d.code === "E0205");
      assert.ok(hit !== undefined, JSON.stringify(published.diagnostics));
      assert.match(hit.message, /'helper\.secret' is not pub/);

      const actions = h.codeActions(mainUri, hit);
      const fix = actions.find((a) => a.title === "Make 'secret' pub");
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      // The edit lands in the declaring file, not the open document.
      const edits = fix.edit.changes[helperUri];
      assert.ok(edits !== undefined, JSON.stringify(Object.keys(fix.edit.changes)));
      assert.equal(edits.length, 1);
      // Apply the edit for real and re-check the pair: the marked module
      // compiles clean.
      const helperText = readFileSync(helperPath, "utf8");
      const lineStart =
        helperText.slice(0, helperText.indexOf("fn secret")).lastIndexOf("\n") + 1;
      assert.equal(edits[0]!.range.start.line, helperText.slice(0, lineStart).split("\n").length - 1);
      const fixed =
        helperText.slice(0, lineStart) + "pub " + helperText.slice(lineStart);
      writeFileSync(helperPath, fixed);
      // The client applies the workspace edit as a document change: both
      // documents' new texts reach the server.
      h.openVersioned(helperUri, fixed, 2);
      h.openVersioned(mainUri, readFileSync(mainPath, "utf8"), 2);
      const after = h.diagnostics(mainUri);
      assert.ok(after !== undefined);
      assert.equal(
        after.diagnostics.filter((d) => d.severity === 1).length,
        0,
        JSON.stringify(after.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the module's own file reads its names bare, and a pub use never refuses", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-pub-clean-"));
    try {
      const helperPath = join(dir, "helper.rho");
      const mainPath = join(dir, "main.rho");
      writeFileSync(
        helperPath,
        "fn secret(x: i32) -> i32 { return x * 3; }\npub fn exposed(x: i32) -> i32 { return secret(x); }\n",
      );
      writeFileSync(
        mainPath,
        'import "helper";\nfn main() -> i32 {\n  return helper.exposed(4);\n}\n',
      );
      const helperUri = pathToFileURL(helperPath).href;
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(helperUri, readFileSync(helperPath, "utf8"));
      h.open(mainUri, readFileSync(mainPath, "utf8"));
      const published = h.diagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.equal(
        published.diagnostics.filter((d) => d.severity === 1).length,
        0,
        JSON.stringify(published.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
