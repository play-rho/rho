import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer } from "../src/handlers.js";

/**
 * The language server's face for the Option/Result builtin methods and the
 * struct update: a clean diagnostic pass over programs using them, method
 * completions on an Option receiver, signature help inside an `unwrapOr(`
 * call, and highlight/rename crossing a `..base` expression.
 */

const URI = "file:///workspace/optres-methods.rho";

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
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
    server,
    notifications,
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

function positionOf(source: string, marker: string, into: "start" | "end" = "start"): { line: number; character: number } {
  const at = source.indexOf(marker);
  assert.ok(at >= 0, `fixture must contain '${marker}'`);
  const offset = into === "start" ? at : at + marker.length;
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const SOURCE = `struct P { x: i32, y: i32 }
fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  m.set("k", 1);
  let hit = m.get("k");
  let base = P { x: 1, y: 2 };
  let updated = P { y: 40, ..base };
  let a = hit.unwrapOr(0);
  let b = hit.map(fn(v: i32) -> i32 { v + 1 }).unwrapOr(0);
  let r = Result::Ok(20);
  let re = r.mapErr(fn(e: i32) -> i32 { e + 1 });
  let _ = updated;
  a + b + re.unwrapOr(0)
}
`;

describe("Option/Result methods and struct update in the editor", () => {
  it("diagnoses clean: methods and ..base produce no phantom errors", () => {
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

  it("completes the Option method surface on an Option receiver", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    // The caret right after `hit.` — the Option receiver's member position.
    const src = SOURCE.replace("let a = hit.unwrapOr(0);", "let a = hit.unwrapOr(0);");
    const pos = positionOf(src, "let a = hit.");
    const at = src.indexOf("let a = hit.") + "let a = hit.".length;
    const lines = src.slice(0, at).split("\n");
    const caret = { line: lines.length - 1, character: lines[lines.length - 1]!.length };
    assert.deepEqual(caret.line, pos.line);
    const completions = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: caret,
    }).result as unknown as Array<{ label: string; detail?: string }>;
    const labels = completions.map((c) => c.label);
    for (const want of ["isSome", "isNone", "unwrapOr", "map", "andThen"]) {
      assert.ok(labels.includes(want), `expected '${want}' in the Option completions, got: ${labels.join(", ")}`);
    }
    const unwrap = completions.find((c) => c.label === "unwrapOr");
    assert.match(unwrap!.detail ?? "", /unwrapOr\(fallback: i32\) -> i32/);
  });

  it("signature help names the payload type inside unwrapOr's parens", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    const src = SOURCE.replace("let a = hit.unwrapOr(0);", "let a = hit.unwrapOr();");
    const at = src.indexOf("hit.unwrapOr(") + "hit.unwrapOr(".length;
    const lines = src.slice(0, at).split("\n");
    const sigs = h.request("textDocument/signatureHelp", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as unknown as {
      signatures?: Array<{ label: string; parameters?: unknown[] }>;
      activeSignature?: number;
    };
    assert.ok(sigs.signatures !== undefined && sigs.signatures.length > 0, "signature help answered");
    assert.match(sigs.signatures[0]!.label, /unwrapOr\(fallback: (?:T|i32)\) -> (?:T|i32)/);
  });

  it("highlights across a ..base expression and renames the base binding", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    const baseAt = positionOf(SOURCE, "base = P {");
    const highlights = h.request("textDocument/documentHighlight", {
      textDocument: { uri: URI },
      position: baseAt,
    }).result as unknown as Array<{ range: { start: { line: number; character: number } } }> | undefined;
    // The declaration and the `..base` read.
    assert.ok(highlights !== undefined, "documentHighlight answered");
    assert.ok(highlights.length >= 2, `expected the base's uses highlighted, got ${highlights.length}`);
    const rename = h.request("textDocument/rename", {
      textDocument: { uri: URI },
      position: baseAt,
      newName: "seed",
    }).result as unknown as {
      documentChanges?: Array<{ textDocument: { uri: string }; edits: Array<{ newText: string }> }>;
    } | null;
    assert.ok(rename !== null && rename.documentChanges !== undefined, "rename answered");
    const edits = rename.documentChanges!.find((group) => group.textDocument.uri === URI)?.edits ?? [];
    assert.equal(edits.length, highlights.length, "rename covers exactly the highlighted uses");
  });

  it("signature help names the function shapes inside map( and mapErr(", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    // The caret inside `hit.map(` — the Option receiver's map, whose
    // parameter is the one-parameter function the checker will demand.
    const at = SOURCE.indexOf("hit.map(") + "hit.map(".length;
    const lines = SOURCE.slice(0, at).split("\n");
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as {
      signatures?: Array<{ label: string }>;
      activeSignature?: number;
    } | null;
    assert.ok(help !== null && help.signatures !== undefined && help.signatures.length > 0, "map( answered");
    assert.match(help.signatures![0]!.label, /fn map\(f: fn\(T\) -> R\) -> Option\[R\]/);

    // The caret inside `r.mapErr(` — Result's word, naming fn(E) -> F.
    const atErr = SOURCE.indexOf("r.mapErr(") + "r.mapErr(".length;
    const linesErr = SOURCE.slice(0, atErr).split("\n");
    const helpErr = h.request("textDocument/signatureHelp", {
      textDocument: { uri: URI },
      position: { line: linesErr.length - 1, character: linesErr[linesErr.length - 1]!.length },
    }).result as {
      signatures?: Array<{ label: string }>;
      activeSignature?: number;
    } | null;
    assert.ok(helpErr !== null && helpErr.signatures !== undefined && helpErr.signatures.length > 0, "mapErr( answered");
    assert.match(helpErr.signatures![0]!.label, /fn mapErr\(f: fn\(E\) -> F\) -> Result\[T, F\]/);
  });

  it("completes the Result method surface on a Result receiver", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
    });
    // The caret right after `r.` — the Result receiver's member position.
    const at = SOURCE.indexOf("let re = r.") + "let re = r.".length;
    const lines = SOURCE.slice(0, at).split("\n");
    const completions = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as unknown as Array<{ label: string; detail?: string }>;
    const labels = completions.map((c) => c.label);
    for (const want of ["isOk", "isErr", "unwrapOr", "map", "mapErr", "andThen"]) {
      assert.ok(labels.includes(want), `expected '${want}' in the Result completions, got: ${labels.join(", ")}`);
    }
    // mapErr is Result's word only: it must not appear on the Option
    // receiver's completion list (the checker refuses it there too).
    const optionAt = SOURCE.indexOf("let a = hit.") + "let a = hit.".length;
    const optionLines = SOURCE.slice(0, optionAt).split("\n");
    const optionCompletions = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: optionLines.length - 1, character: optionLines[optionLines.length - 1]!.length },
    }).result as unknown as Array<{ label: string }>;
    assert.ok(
      !optionCompletions.map((c) => c.label).includes("mapErr"),
      "mapErr must not complete on an Option receiver",
    );
  });
});
