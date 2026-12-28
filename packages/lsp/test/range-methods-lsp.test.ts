import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer } from "../src/handlers.js";

/**
 * The language server's face for the compiler-provided Range value: a clean
 * diagnostic pass over a program using the walk methods, method and field
 * completions on a Range receiver, hover over a walk method showing the
 * table's signature, and signature help inside `r.step(`.
 */

const URI = "file:///workspace/range-methods.rho";

interface Harness {
  request: (method: string, params?: unknown) => { result: unknown };
  notify: (method: string, params?: unknown) => void;
  lastDiagnostics: (uri: string) => { diagnostics: Array<{ message: string; severity?: number }> } | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => {
      notifications.push({ method, params });
    },
    onExit: () => {},
  });
  return {
    request(method: string, params?: unknown): { result: unknown } {
      const msg = { jsonrpc: "2.0" as const, id: nextId++, method, params };
      const resp = server.handleMessage(msg);
      assert.ok(resp !== undefined, `Expected response for request ${method}`);
      return resp as { result: unknown };
    },
    notify(method: string, params?: unknown): void {
      server.handleMessage({ jsonrpc: "2.0", method, params: params ?? {} });
    },
    lastDiagnostics(uri) {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics") {
          const p = n.params as { uri: string; diagnostics: Array<{ message: string; severity?: number }> };
          if (p.uri === uri) return p;
        }
      }
      return undefined;
    },
  };
}

const SOURCE = `fn sum(r: Range) -> i32 {
  let mut n = 0;
  for v in r {
    n += v;
  }
  return n;
}

fn main() -> i32 {
  let r = 0..6;
  let stepped = r.step(2);
  let flipped = stepped.rev();
  let count = r.len();
  let total = sum(0..=5);
  let _ = flipped;
  count + total
}
`;

function caretAfter(source: string, marker: string): { line: number; character: number } {
  const at = source.indexOf(marker) + marker.length;
  const lines = source.slice(0, at).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

describe("the Range receiver in the editor", () => {
  it("diagnoses clean: the walk methods produce no phantom errors", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    const diags = h.lastDiagnostics(URI);
    assert.ok(diags !== undefined, "diagnostics were published");
    const errors = diags.diagnostics.filter((d) => d.severity === 1);
    assert.deepEqual(
      errors.map((d) => d.message),
      [],
      `expected no errors, got: ${errors.map((d) => d.message).join("; ")}`,
    );
  });

  it("completes the walk methods and the inline fields on a Range receiver", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    const src = SOURCE.replace("let count = r.len();", "let count = r.;");
    const completions = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: caretAfter(src, "let count = r."),
    }).result as unknown as Array<{ label: string; detail?: string; kind?: number }>;
    const labels = completions.map((c) => c.label);
    for (const want of ["step", "rev", "len", "next", "start", "end", "flags"]) {
      assert.ok(labels.includes(want), `expected '${want}' in the Range completions, got: ${labels.join(", ")}`);
    }
    const step = completions.find((c) => c.label === "step" && (c.detail ?? "").includes("-> Range"));
    assert.ok(step !== undefined, `expected a 'step' method item, got: ${JSON.stringify(completions)}`);
    assert.match(step.detail ?? "", /step\(n: i32\) -> Range/);
  });

  it("hovers a walk method with the table's signature", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: caretAfter(SOURCE, "stepped = r.step"),
    }).result as unknown as { contents: { value: string } } | null;
    assert.ok(hover !== null, "hover answered");
    assert.match(hover.contents.value, /fn step\(n: i32\) -> Range/);
  });

  it("signature help names the step parameter inside the parens", () => {
    const h = createHarness();
    const src = SOURCE.replace("let stepped = r.step(2);", "let stepped = r.step();");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: src },
    });
    const sigs = h.request("textDocument/signatureHelp", {
      textDocument: { uri: URI },
      position: caretAfter(src, "stepped = r.step("),
    }).result as unknown as { signatures: Array<{ label: string; parameters: Array<{ label: string }> }> | null };
    const raw = sigs === null ? undefined : sigs.signatures;
    const signatures: Array<{ label: string }> | undefined =
      raw === null || raw === undefined ? undefined : raw;
    assert.ok(signatures !== undefined && signatures.length > 0, "signature help answered");
    assert.match(signatures[0]!.label, /fn step\(n: i32\) -> Range/);
  });
});
