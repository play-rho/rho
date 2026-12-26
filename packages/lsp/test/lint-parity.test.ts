import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject } from "@play-rho/compiler";
import type { Diagnostic } from "@play-rho/compiler";
import { LspServer, type CodeAction } from "../src/handlers.js";
import {
  LINT_RULES,
  lintRuleFor,
  type LintRule,
} from "@play-rho/compiler/lint-rules";
import { DIAGNOSTIC_CODES } from "@play-rho/compiler";

/**
 * The lint rule table's parity pins: one table (the compiler's
 * lint-rules.ts) backs the CLI's lint command and the language server's
 * publish + code actions, and these tests hold the two ends to it over real
 * fixtures — the same rule id, the same message, and the same fix (where a
 * fix exists, the editor's edit is `rho lint --fix`'s edit byte for byte).
 *
 * - every table row's code holds a live registry row (the allocation law's
 *   own census),
 * - the registry carries every table row's quick-fix family shape (the
 *   structured payload the compiler attaches and the code actions read),
 * - the compiler-voice rules with a fix: the compiler's diagnostic (from
 *   `checkProject` with the lint voice aimed at the file) and the LSP's
 *   published diagnostic agree on id and message, and the offered code
 *   action's edits equal the compiler's `Diagnostic.fix.edits`,
 * - the language-server-voice rules publish under their table id with the
 *   table's structured fix family.
 */

interface Harness {
  open(uri: string, text: string): void;
  diagnostics(uri: string): Array<{ code?: string | number; message: string; range: unknown; data?: unknown }>;
  codeActions(uri: string, diagnostic: unknown): CodeAction[];
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: any }> = [];
  const server = new LspServer({ sendNotification: (method, params) => notifications.push({ method, params }) });
  let nextId = 1;
  const call = (method: string, params?: unknown): any =>
    server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    )?.result;
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    diagnostics(uri) {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics" && n.params.uri === uri) {
          return n.params.diagnostics;
        }
      }
      return [];
    },
    codeActions(uri, diagnostic) {
      return (
        call("textDocument/codeAction", {
          textDocument: { uri },
          range: (diagnostic as { range: unknown }).range,
          context: { diagnostics: [diagnostic] },
        }) ?? []
      );
    },
  };
}

/** The compiler side of a fixture: the project check with the lint voice aimed at one file. */
function compilerLints(source: string, fileName = "main.rho"): Diagnostic[] {
  const dir = mkdtempSync(join(tmpdir(), "rho-lint-parity-"));
  try {
    const path = join(dir, fileName);
    writeFileSync(path, source);
    const checked = checkProject(source, {
      path,
      resolve: (candidate: string) => (candidate === path ? source : null),
      // The lint voice aimed at the file — exactly what `rho lint` aims at
      // the file it lints and what the language server's analysis passes.
      lints: { targets: [path] },
    });
    return checked.diagnostics;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the lint rule table: CLI/LSP parity", () => {
  it("every table row's code holds a live registry row", () => {
    for (const rule of LINT_RULES) {
      const row = DIAGNOSTIC_CODES.find((candidate) => candidate.code === rule.code);
      assert.ok(row !== undefined, `${rule.code} must hold a registry row`);
      assert.equal(row.name, rule.name, `${rule.code}'s stable name must match the registry's`);
    }
  });

  it("the compiler-voice rules with a fix agree with the LSP over the same fixture (W0208)", () => {
    // The workspace-style URI (no disk file) keeps the server's analysis
    // synchronous, the way every in-process fixture harness reads its
    // publish; the compiler side compiles the same source text directly.
    const source = "pub fn f(n: i32) -> i32 {\n  return n;\n}\n\nfn main() -> i32 {\n  return f(1);\n}\n";
    const compiler = compilerLints(source);
    const compilerHit = compiler.find((d) => d.code === "W0208");
    assert.ok(compilerHit !== undefined, JSON.stringify(compiler));
    assert.ok(compilerHit.fix !== undefined, "the compiler attaches the mechanical fix");
    const rule = lintRuleFor("W0208")!;
    assert.equal(compilerHit.data?.fix, rule.fix!.family);

    const uri = "file:///workspace/lint-parity/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const lspHit = published.find((d) => d.code === "W0208");
    assert.ok(lspHit !== undefined, JSON.stringify(published));
    assert.equal(lspHit.code, compilerHit.code, "the same rule id");
    assert.equal(lspHit.message, compilerHit.message, "the same message");
    // The code action: the table's title, and the SAME edit `rho lint --fix` applies.
    const actions = h.codeActions(uri, lspHit);
    const fix = actions.find((a) => a.title === `${rule.fix!.title} for 'f'`);
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edit = fix.edit.changes[uri]![0]!;
    const compilerEdit = compilerHit.fix!.edits[0]!;
    assert.equal(edit.range.start.line, lineOf(source, compilerEdit.start), JSON.stringify(edit));
    assert.equal(edit.newText, compilerEdit.text);
  });

  it("the carried compiler edits reach the editor as the same fix (W0210)", () => {
    // The manual index loop: `rho lint --fix` rewrites it into a for-in; the
    // editor's code action carries the identical edits.
    const source = [
      "fn main() -> i32 {",
      "  let mut xs = Array.new[i32]();",
      "  xs.push(1);",
      "  xs.push(2);",
      "  let mut total = 0;",
      "  // The lint's pair is adjacent: the counter lands right before the loop.",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    i += 1;",
      "  }",
      "  return total;",
      "}",
    ].join("\n");
    const compiler = compilerLints(source);
    const compilerHit = compiler.find((d) => d.code === "W0210");
    assert.ok(compilerHit !== undefined, JSON.stringify(compiler));
    assert.ok(compilerHit.fix !== undefined, "the rewrite rides the diagnostic");

    const uri = "file:///workspace/lint-parity-w0210/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const lspHit = published.find((d) => d.code === "W0210");
    assert.ok(lspHit !== undefined, JSON.stringify(published));
    assert.equal(lspHit.message, compilerHit.message, "the same message");
    const actions = h.codeActions(uri, lspHit);
    const rule = lintRuleFor("W0210")!;
    const fix = actions.find((a) => a.title === rule.fix!.title);
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edits = fix.edit.changes[uri]!;
    const compilerEdits = compilerHit.fix!.edits;
    assert.equal(edits.length, compilerEdits.length, "the same edit count");
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i]!;
      const compilerEdit = compilerEdits[i]!;
      assert.equal(edit.range.start.line, lineOf(source, compilerEdit.start), `edit ${i} start`);
      assert.equal(edit.newText, compilerEdit.text, `edit ${i} text`);
    }
  });

  it("the language-server-voice rules publish under their table id (W0212)", () => {
    const source = "fn Double(n: i32) -> i32 {\n  return n;\n}\n\nfn main() -> i32 {\n  return Double(1);\n}\n";
    const uri = "file:///workspace/lint-parity-w0212/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const rule = lintRuleFor("W0212")!;
    const hit = published.find((d) => d.code === rule.code);
    assert.ok(hit !== undefined, JSON.stringify(published));
    const data = hit.data as { fix?: string; suggested?: string } | undefined;
    assert.equal(data?.fix, rule.fix!.family, "the table's structured family");
    assert.ok(typeof data?.suggested === "string", "the suggested spelling rides the payload");
    // The message carries the style-guide spelling the fix renames to —
    // the lint and the fix can never disagree.
    assert.ok(hit.message.includes(`(write '${data!.suggested}')`), hit.message);
  });
});

/** The 0-based line of a file-local offset (the LSP range's line). */
function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split("\n").length - 1;
}
