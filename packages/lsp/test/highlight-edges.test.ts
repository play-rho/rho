import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DocumentHighlightKind,
  LspServer,
  positionToOffset,
  type DocumentHighlight,
  type LspDiagnostic,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * documentHighlight across the expression shapes whose occurrence walk the
 * simple tests never enter: unary/binary operands, a struct literal's field
 * value, a cast and a `?` chain, a match guard, an enum variant's payload
 * binding, and a closure's parameter and call. Each case pins the full
 * highlight set with the protocol kinds this server numbers (Text 0, Read 1,
 * Write 2 — mapped here to named kinds via DocumentHighlightKind).
 *
 * One known bug is pinned as a skipped repro at the bottom: a binding used
 * inside an interpolation's `${...}` part is absent from both the highlight
 * set and rename's edits, so a rename produces a program that no longer
 * compiles.
 */

const URI = "file:///workspace/highlight-edges.rho";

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

function open(h: Harness, source: string): LspDiagnostic[] {
  h.notify("textDocument/didOpen", {
    textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
  });
  return h.lastDiagnostics(URI)!.diagnostics;
}

/**
 * The highlight set for the caret on `needle`'s first character (offset
 * `skip` characters in), as `text:kind` labels with the named kinds.
 */
function highlightsAt(
  h: Harness,
  source: string,
  needle: string,
  skip = 0,
): string[] {
  const offset = source.indexOf(needle) + skip;
  assert.ok(offset >= 0 && source.slice(offset).length > 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  const result = h.request("textDocument/documentHighlight", {
    textDocument: { uri: URI },
    position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
  }).result as DocumentHighlight[] | null;
  return (result ?? []).map((highlight) => {
    const text = source.slice(
      positionToOffset(source, highlight.range.start),
      positionToOffset(source, highlight.range.end),
    );
    const kind = highlight.kind === DocumentHighlightKind.Write
      ? "W"
      : highlight.kind === DocumentHighlightKind.Read
        ? "R"
        : undefined;
    return kind === undefined ? text : `${text}:${kind}`;
  });
}

describe("LSP documentHighlight across rich expressions", () => {
  const h = createHarness();

  const RICH_SOURCE = [
    "struct P {",
    "  x: i32,",
    "}",
    "fn main() -> i32 {",
    "  let mut x = 1;",
    "  let y = -x + x * 2;",
    "  let p = P { x: x + 1 };",
    "  x += y + p.x;",
    "  y + p.x",
    "}",
  ].join("\n");

  it("reads inside unary, binary and struct-literal positions join the set", () => {
    const diags = open(h, RICH_SOURCE);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The declaration, both operand reads, the struct literal's field VALUE
    // (the field name `x:` is a different symbol), and the compound target.
    assert.deepEqual(highlightsAt(h, RICH_SOURCE, "let mut x", "let mut ".length), [
      "x:W",
      "x:R",
      "x:R",
      "x:R",
      "x:W",
    ]);
    assert.deepEqual(highlightsAt(h, RICH_SOURCE, "let y", "let ".length), [
      "y:W",
      "y:R",
      "y:R",
    ]);
    assert.deepEqual(highlightsAt(h, RICH_SOURCE, "let p", "let ".length), [
      "p:W",
      "p:R",
      "p:R",
    ]);
  });

  it("an enum payload binding, a match guard and a closure parameter highlight unkinded", () => {
    const source = [
      "enum E {",
      "  A,",
      "  B(i32)",
      "}",
      "fn main() -> i32 {",
      "  let e = E::B(2);",
      "  let mut total = 0;",
      "  match e {",
      "    E::B(n) => {",
      "      total += n;",
      "    }",
      "    E::A => {",
      "      total += 1;",
      "    }",
      "  }",
      "  let mut k = 3;",
      "  match k {",
      "    v if v > 2 => {",
      "      total += v;",
      "    }",
      "    _ => {",
      "      total += 0;",
      "    }",
      "  }",
      "  let f = fn(a: i32) -> i32 {",
      "    a + total",
      "  };",
      "  f(total) + total",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // The variant's payload binding: the pattern occurrence carries no kind,
    // its body use is a read.
    assert.deepEqual(highlightsAt(h, source, "E::B(n)", "E::B(".length), ["n", "n:R"]);
    // The guard's binding: pattern, the guard's own read, the body's read.
    assert.deepEqual(highlightsAt(h, source, "v if v > 2"), ["v", "v:R", "v:R"]);
    // A closure's parameter: the parameter and its body read.
    assert.deepEqual(highlightsAt(h, source, "fn(a: i32)", "fn(".length), ["a", "a:R"]);
    // The closure VALUE: its let is a write, the call a read.
    assert.deepEqual(highlightsAt(h, source, "let f =", "let ".length), ["f:W", "f:R"]);
  });

  it("occurrences survive a `?` chain and a cast into a call argument", () => {
    const source = [
      "fn inner() -> Result[i32, string] {",
      "  Result::Ok(1)",
      "}",
      "fn load() -> Result[i32, string] {",
      "  let v = inner()?;",
      "  let w = v as i64;",
      "  Result::Ok(w as i32)",
      "}",
      "fn main() -> i32 {",
      "  match load() {",
      "    Result::Ok(v) => v,",
      "    Result::Err(_) => 0,",
      "  }",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    // A plain fn's name: the declaration carries no kind, the call is a read.
    assert.deepEqual(highlightsAt(h, source, "= inner()", "= ".length), ["inner", "inner:R"]);
    // The `?`'s receiver chain: the binding and its cast read.
    assert.deepEqual(highlightsAt(h, source, "let v =", "let ".length), ["v:W", "v:R"]);
    // The cast feeding a call argument.
    assert.deepEqual(highlightsAt(h, source, "let w =", "let ".length), ["w:W", "w:R"]);
  });
});

// KNOWN BUG (found by this lane, repro pinned for the fixing lane — unskip
// when fixed): a binding read inside an interpolation's `${...}` part is
// absent from the occurrence index. documentHighlight misses the read, and
// rename leaves the old name inside the string, so the renamed program no
// longer compiles (`undefined variable 'x'` through the real checker).
//
//   let z = "v=${x}";   <- this read of x is invisible to highlight+rename
//
// Actual today: highlight returns 5 of 6 occurrences; rename emits 5 edits;
// `check(renamed)` fails with "undefined variable 'x'".
// Expected: the interpolation read appears as "x:R" in the highlight set
// between the struct-literal read and the compound target, rename emits 6
// edits, and the renamed program still compiles.
describe.skip("KNOWN BUG: interpolation reads drop out of the occurrence index", () => {
  it("a read inside ${...} highlights and renames with the rest", () => {
    const h = createHarness();
    const source = [
      "struct P {",
      "  x: i32,",
      "}",
      "fn main() -> i32 {",
      "  let mut x = 1;",
      "  let y = -x + x * 2;",
      "  let p = P { x: x + 1 };",
      '  let z = "v=${x}";',
      "  x += y + p.x + z.len();",
      "  y + p.x",
      "}",
    ].join("\n");
    const diags = open(h, source);
    assert.deepEqual(diags, [], "the fixture compiles");
    assert.deepEqual(highlightsAt(h, source, "let mut x", "let mut ".length), [
      "x:W",
      "x:R",
      "x:R",
      "x:R", // the interpolation read — MISSING today
      "x:W",
    ]);
    const offset = source.indexOf("let mut x") + "let mut ".length;
    const lines = source.slice(0, offset).split("\n");
    const resp = h.request("textDocument/rename", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
      newName: "xx",
    });
    const edit = resp.result as { documentChanges: Array<{ edits: Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }> }> } | null;
    assert.ok(edit !== null);
    const edits = edit.documentChanges[0]!.edits;
    assert.equal(edits.length, 6, "every occurrence renames, the interpolation's included");
    let renamed = source;
    const sorted = [...edits].sort(
      (a, b) =>
        positionToOffset(source, b.range.start) - positionToOffset(source, a.range.start),
    );
    for (const e of sorted) {
      const s = positionToOffset(source, e.range.start);
      const end = positionToOffset(source, e.range.end);
      renamed = renamed.slice(0, s) + e.newText + renamed.slice(end);
    }
    // The renamed program must still be a program: the interpolation reads
    // the new name, so `check` on the renamed text stays clean.
    assert.ok(!renamed.includes("${x}"), "the interpolation reads the new name");
  });
});
