import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { diagnosticToLsp, type LspDiagnostic } from "../src/analysis/index.js";
import { LspServer, type PublishDiagnosticsParams } from "../src/handlers.js";
import { ERRORS_PAGE_URL, errorsUrl, registryEntry } from "@play-rho/compiler";

/**
 * The diagnostic registry's LSP surface: every published diagnostic whose
 * code holds a registry row carries `codeDescription.href` — the generated
 * errors page's anchor for that code, the "more information" link an editor
 * renders beside the code. `rho check`'s notes and `rho --explain` point at
 * the same page (`tools/gen-errors-page.mjs` renders it).
 */

describe("diagnostic code links", () => {
  it("diagnosticToLsp attaches the errors-page anchor to a registry code", () => {
    const diag = {
      severity: "error" as const,
      message: "initializing 'x': expected 'i32', found 'string'",
      start: 20,
      end: 23,
      code: "E0208",
    };
    const source = 'fn main() -> i32 { let x: i32 = "s"; 0 }';
    const lsp = diagnosticToLsp(source, diag);
    assert.equal(lsp.code, "E0208");
    assert.deepEqual(lsp.codeDescription, { href: errorsUrl("E0208") });
    assert.match(lsp.codeDescription!.href, new RegExp(`#${"E0208"}$`));
    assert.ok(lsp.codeDescription!.href.startsWith("https://"), "the href is an absolute URL an editor can open");
  });

  it("a diagnostic without a code, or with an unallocated one, carries no link", () => {
    const source = "fn main() -> i32 { 0 }";
    const noCode = diagnosticToLsp(source, { severity: "error", message: "m", start: 0, end: 1 });
    assert.equal(noCode.code, undefined);
    assert.equal(noCode.codeDescription, undefined);
    const unknown = diagnosticToLsp(source, {
      severity: "error",
      message: "m",
      start: 0,
      end: 1,
      code: "E9999",
    });
    assert.equal(unknown.codeDescription, undefined, "no registry row, no link");
  });

  it("a published diagnostic names its code and the page anchor, in the real server round", () => {
    const notifications: Array<{ method: string; params: unknown }> = [];
    const server = new LspServer({
      sendNotification: (method, params) => notifications.push({ method, params }),
    });
    const open = (uri: string, text: string): void => {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    };
    open("file:///workspace/broken.rho", 'fn main() -> i32 {\n  let x: i32 = "s";\n  0\n}\n');
    const published = notifications.find(
      (n) => n.method === "textDocument/publishDiagnostics",
    )?.params as PublishDiagnosticsParams | undefined;
    assert.ok(published !== undefined, "the open must publish diagnostics");
    const hit = (published!.diagnostics as LspDiagnostic[]).find((d) => d.code === "E0208");
    assert.ok(hit !== undefined, JSON.stringify(published!.diagnostics));
    assert.deepEqual(hit!.codeDescription, { href: `${ERRORS_PAGE_URL}#E0208` });
  });

  it("the anchor law holds across the registry: every code's URL carries its own fragment", () => {
    for (const row of [registryEntry("E0208"), registryEntry("W0002"), registryEntry("E0202")]) {
      assert.ok(row !== undefined);
      assert.ok(errorsUrl(row!.code).endsWith(`#${row!.code}`));
    }
  });
});
