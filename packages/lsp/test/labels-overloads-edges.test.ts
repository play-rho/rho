import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LspServer,
  positionToOffset,
  type LspDiagnostic,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * Editor-side edges for the diagnostics the newest surfaces diagnose: loop
 * labels (an unresolved `break`/`continue` name, a duplicate nested label,
 * a label not followed by a loop), overload resolution failures (an
 * ambiguous call underlines the call, an argument mismatch underlines the
 * argument, the set boundaries underline the second declaration), and the
 * deferred-init compound-assignment read. Every case pins the published
 * range's exact source text, and one label case proves the span re-resolves
 * after an incremental didChange edit moves the loop.
 */

const URI = "file:///workspace/labels-overloads.rho";

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => { result: unknown };
  notify: (method: string, params?: unknown) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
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

function open(h: Harness, source: string): void {
  h.notify("textDocument/didOpen", {
    textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
  });
}

function change(h: Harness, source: string, version: number): void {
  h.notify("textDocument/didChange", {
    textDocument: { uri: URI, version },
    contentChanges: [{ text: source }],
  });
}

function diagnostics(h: Harness): LspDiagnostic[] {
  return h.lastDiagnostics(URI)!.diagnostics;
}

/** The source text a published diagnostic's range covers. */
function rangeText(source: string, diag: LspDiagnostic): string {
  return source.slice(
    positionToOffset(source, diag.range.start),
    positionToOffset(source, diag.range.end),
  );
}

/** Opens `source` and finds the one diagnostic whose message includes `needle`. */
function publishOne(h: Harness, source: string, needle: string): LspDiagnostic {
  open(h, source);
  const diag = diagnostics(h).find((d) => d.message.includes(needle));
  assert.ok(
    diag !== undefined,
    `the '${needle}' error publishes: ${diagnostics(h).map((d) => d.message).join(" | ")}`,
  );
  return diag;
}

describe("LSP label diagnostics: spans across didOpen", () => {
  const h = createHarness();

  it("an unresolved break label underlines the label name and teaches the spelling", () => {
    const source = "fn main() -> i32 {\n  for i in 0..2 {\n    break nowhere;\n  }\n  0\n}";
    const diag = publishOne(h, source, "names no enclosing loop");
    assert.equal(rangeText(source, diag), "nowhere");
    assert.match(diag.message, /'break' label 'nowhere'/);
    assert.match(diag.message, /label: while/);
  });

  it("an unresolved continue label underlines its name the same way", () => {
    const source = "fn main() -> i32 {\n  for i in 0..2 {\n    continue ghost;\n  }\n  0\n}";
    const diag = publishOne(h, source, "names no enclosing loop");
    assert.equal(rangeText(source, diag), "ghost");
    assert.match(diag.message, /'continue' label 'ghost'/);
  });

  it("a duplicate nested label underlines the inner label, not the outer one", () => {
    const source = "fn main() -> i32 {\n  a: for i in 0..2 {\n    a: for j in 0..2 {\n      break a;\n    }\n  }\n  0\n}";
    const diag = publishOne(h, source, "already used by an enclosing loop");
    assert.equal(rangeText(source, diag), "a", "the second declaration is the offender");
    assert.equal(diag.range.start.line, 2, "the error sits on the inner loop's label");
    assert.match(diag.message, /label 'a' is already used/);
  });

  it("a label not followed by a loop underlines the colon where the loop should be", () => {
    const source = "fn main() -> i32 {\n  x: i32;\n  0\n}";
    const diag = publishOne(h, source, "must be followed by 'while', 'loop' or 'for'");
    // The parser's span sits on the ':' — the position where `while` or
    // `for` was expected after the label.
    assert.equal(rangeText(source, diag), ":");
  });

  it("label spans re-resolve after an incremental edit moves the loop", () => {
    const before = "fn main() -> i32 {\n  for i in 0..2 {\n    break nowhere;\n  }\n  0\n}";
    open(h, before);
    const first = diagnostics(h).find((d) => d.message.includes("names no enclosing loop"));
    assert.ok(first !== undefined);
    assert.equal(rangeText(before, first), "nowhere");

    // A prepended line moves the loop down; the span follows it.
    const after = `// header comment\n${before}`;
    change(h, after, 2);
    const second = diagnostics(h).find((d) => d.message.includes("names no enclosing loop"));
    assert.ok(second !== undefined, "the error republishes after the edit");
    assert.equal(second.range.start.line, first.range.start.line + 1, "the span tracks the moved line");
    assert.equal(rangeText(after, second), "nowhere");
  });
});

describe("LSP overload resolution failures: spans across didOpen", () => {
  const h = createHarness();

  it("an ambiguous literal call underlines the whole call expression", () => {
    const source = "fn f(a: i32) -> i32 { 1 }\nfn f(a: i64) -> i32 { 2 }\nfn main() -> i32 { f(1) }";
    const diag = publishOne(h, source, "is ambiguous between");
    assert.equal(rangeText(source, diag), "f(1)", "the ambiguity is the call's, so the call is underlined");
    assert.match(diag.message, /'f\(i32\) -> i32' and 'f\(i64\) -> i32'/);
    assert.match(diag.message, /explicit type/);
  });

  it("an empty collection literal between two array members stays ambiguous at the call", () => {
    const source =
      "fn f(a: Array[i32]) -> i32 { 1 }\nfn f(a: Array[i64]) -> i32 { 2 }\nfn main() -> i32 { f([]) }";
    const diag = publishOne(h, source, "is ambiguous between");
    assert.equal(rangeText(source, diag), "f([])");
  });

  it("an argument no member accepts underlines the argument, not the call", () => {
    const source = "fn f(a: string) -> i32 { 1 }\nfn main() -> i32 { f(3i64) }";
    const diag = publishOne(h, source, "expected 'string', found 'i64'");
    assert.equal(rangeText(source, diag), "3i64");
    assert.match(diag.message, /argument 1 of 'f'/);
  });

  it("a same-params second declaration underlines the redefinition's name", () => {
    const source = "fn f(a: i32) -> i32 { 1 }\nfn f(a: i32) -> i32 { 2 }\nfn main() -> i32 { f(1) }";
    const diag = publishOne(h, source, "already defined with the same parameter types");
    assert.equal(rangeText(source, diag), "f", "the second declaration is the offender");
    assert.equal(diag.range.start.line, 1);
    assert.match(diag.message, /an overload must differ in arity or parameter types/);
  });

  it("a generic fn cannot join a set: the second declaration underlines its name", () => {
    const source = "fn g[T](x: T) -> T { x }\nfn g(x: i32) -> i32 { 1 }\nfn main() -> i32 { g(2) }";
    const diag = publishOne(h, source, "cannot overload a generic function");
    assert.equal(rangeText(source, diag), "g");
    assert.equal(diag.range.start.line, 1);
  });

  it("a pub fn cannot join a set: the second declaration underlines its name", () => {
    const source = "pub fn f(a: i32) -> i32 { 1 }\nfn f(a: i64) -> i32 { 2 }\nfn main() -> i32 { f(1i32) }";
    const diag = publishOne(h, source, "cannot join an overload set");
    assert.equal(rangeText(source, diag), "f");
    assert.equal(diag.range.start.line, 1);
  });
});

describe("LSP deferred-init diagnostics: the compound-read span", () => {
  const h = createHarness();

  it("a compound assignment before initialization underlines the target and says why", () => {
    const source = "fn main() -> i32 {\n  let mut x: i32;\n  x += 1;\n  return x;\n}";
    const diag = publishOne(h, source, "cannot += 'x'");
    assert.equal(rangeText(source, diag), "x", "the read is the target name, where the error sits");
    assert.equal(diag.range.start.line, 2);
    assert.match(diag.message, /reads the binding/);
  });
});
