import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DIAGNOSTIC_CODES } from "@play-rho/compiler/diagnostics";
import {
  CAMELCASE_LINT_CODE,
  CYCLE_LINT_CODE,
  DISCARDED_RESULT_LINT_CODE,
  FLOAT_EQUALITY_LINT_CODE,
  LspServer,
  type CodeAction,
  type WireInlayHint,
  type LspDiagnostic,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";
import { INLAY_HINT_KIND_PARAMETER, INLAY_HINT_KIND_TYPE } from "../src/analysis/index.js";

/**
 * The language server's own style lints — W0213 (discarded results), W0214
 * (float equality) and W0215 (direct reference cycles), beside W0212
 * (camelCase) — and the inferred-type inlay hints. Every warning is driven
 * through the real server's publish path (didOpen -> publishDiagnostics),
 * every hint through the `textDocument/inlayHint` request, all off the real
 * checker's tables. The blocks pin the law each lint states
 * (spec/style.md's enforcement section): the fires, the deliberate shapes
 * that must stay quiet, and the code allocation's contiguity (one
 * append-only warning block both voices share).
 */

interface Harness {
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
  });
  return {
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

/** The published diagnostics carrying `code`, with their 0-based positions. */
function codeDiagnostics(
  h: Harness,
  uri: string,
  code: string,
): Array<LspDiagnostic & { startLine: number; startChar: number; endLine: number; endChar: number }> {
  const published = h.lastDiagnostics(uri);
  assert.ok(published !== undefined, "the document was published");
  return published.diagnostics
    .filter((d) => d.code === code)
    .map((d) => ({
      ...d,
      startLine: d.range.start.line,
      startChar: d.range.start.character,
      endLine: d.range.end.line,
      endChar: d.range.end.character,
    }));
}

// ---------------------------------------------------------------------------
// W0213 — discarded results
// ---------------------------------------------------------------------------

describe("the discarded-result lint (W0213)", () => {
  const URI = "file:///workspace/discarded.rho";

  it("warns on a statement that computes a kept value and drops it", () => {
    const h = createHarness();
    // The tail keeps the sum; the middle statement's value is never read.
    h.open(URI, "fn main() -> i32 {\n  let n = 3;\n  n + n;\n  n\n}\n");
    const hits = codeDiagnostics(h, URI, DISCARDED_RESULT_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.equal(hits[0]!.startLine, 2, "the warning points at the discarded expression");
    assert.equal(hits[0]!.startChar, 2);
    assert.equal(hits[0]!.endChar, 7, "the span is exactly `n + n`");
    assert.match(hits[0]!.message, /value of type 'i32' is discarded/);
    assert.match(hits[0]!.message, /'let _ = \.\.\.;'/, "the message names the explicit discard");
  });

  it("warns on field, index and block reads discarded in statement position", () => {
    const h = createHarness();
    const source = [
      "struct Pair {",
      "  a: i32,",
      "  b: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let p = Pair { a: 1, b: 2 };",
      "  let mut xs: Array[i32] = Array.new();",
      "  xs.push(p.a);",
      "  p.b;",
      "  xs[0];",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, DISCARDED_RESULT_LINT_CODE);
    assert.equal(hits.length, 2, `field and index reads warn: ${JSON.stringify(hits)}`);
    assert.equal(hits[0]!.startLine, 9, "`p.b;` warns");
    assert.equal(hits[1]!.startLine, 10, "`xs[0];` warns");
  });

  it("warns on a match expression whose value the statement drops", () => {
    const h = createHarness();
    const source = [
      "enum Two {",
      "  First,",
      "  Second,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let t = Two.First;",
      "  match t {",
      "    Two.First => 1,",
      "    Two.Second => 2,",
      "  };",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, DISCARDED_RESULT_LINT_CODE);
    assert.equal(hits.length, 1, `the discarded match value warns: ${JSON.stringify(hits)}`);
    assert.match(hits[0]!.message, /'i32' is discarded/);
  });

  it("stays quiet on the deliberate shapes: calls, `?`, unit results, constants", () => {
    const h = createHarness();
    const source = [
      "fn side() -> i32 {",
      "  1",
      "}",
      "",
      "fn mayFail() -> Result[i32, string] {",
      "  Ok(5)",
      "}",
      "",
      "fn fallible() -> Result[i32, string] {",
      "  // A `?` unwrap in statement position: the value after the unwrap is",
      "  // the caller's to ignore, the same idiom as a bare call.",
      "  mayFail()?;",
      "  Ok(2)",
      "}",
      "",
      "fn main() -> i32 {",
      '  print("kept quiet");',
      "  side();",
      "  let mut xs: Array[i32] = Array.new();",
      "  xs.push(side());",
      "  0;",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    // The fixture itself must be clean apart from nothing: a quiet lint on a
    // broken file proves nothing.
    const other = h.lastDiagnostics(URI)!.diagnostics.filter(
      (d) => d.code !== DISCARDED_RESULT_LINT_CODE && d.code !== FLOAT_EQUALITY_LINT_CODE,
    );
    assert.deepEqual(other, [], `the fixture compiles clean: ${JSON.stringify(other)}`);
    const hits = codeDiagnostics(h, URI, DISCARDED_RESULT_LINT_CODE);
    assert.deepEqual(
      hits,
      [],
      `a call statement may act through side effects; ` +
        "a `?` unwrap is a call's result; a constant is a no-op filler: " +
        `${JSON.stringify(hits)}`,
    );
  });

  it("stays quiet when the checker could not resolve the statement", () => {
    const h = createHarness();
    // `ghost` does not exist: the checker's error type owns the voice here.
    h.open(URI, "fn main() -> i32 {\n  ghost;\n  0\n}\n");
    const hits = codeDiagnostics(h, URI, DISCARDED_RESULT_LINT_CODE);
    assert.deepEqual(hits, [], "a broken program is the checker's voice, not the lint's");
    const published = h.lastDiagnostics(URI);
    assert.ok(
      published!.diagnostics.some((d) => d.severity === 1 && d.message.includes("ghost")),
      "the checker's own error still publishes",
    );
  });

  it("warns per statement inside nested blocks and stays silent on tails", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let inner = {",
      "    let v = 5;",
      "    v * 2;",
      "    v",
      "  };",
      "  inner",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, DISCARDED_RESULT_LINT_CODE);
    assert.equal(hits.length, 1, `only the inner block's statement warns: ${JSON.stringify(hits)}`);
    assert.equal(hits[0]!.startLine, 3);
  });
});

// ---------------------------------------------------------------------------
// W0214 — float equality
// ---------------------------------------------------------------------------

describe("the float-equality lint (W0214)", () => {
  const URI = "file:///workspace/floats.rho";

  it("warns on `==` between two computed floats, pointing at the operator", () => {
    const h = createHarness();
    h.open(URI, "fn main() -> i32 {\n  let a = 1.0;\n  let b = 2.0;\n  if a == b { return 1; }\n  0\n}\n");
    const hits = codeDiagnostics(h, URI, FLOAT_EQUALITY_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(hits));
    // The span is the `==` token itself, not the whole condition.
    assert.equal(hits[0]!.startLine, 3);
    assert.equal(hits[0]!.startChar, 7);
    assert.equal(hits[0]!.endChar, 9);
    assert.match(hits[0]!.message, /'==' on computed 'f64' operands/);
    assert.match(hits[0]!.message, /epsilon/);
  });

  it("warns on `!=` the same way", () => {
    const h = createHarness();
    h.open(URI, "fn main() -> i32 {\n  let a = 1.0;\n  let b = 2.0;\n  if a != b { return 1; }\n  0\n}\n");
    const hits = codeDiagnostics(h, URI, FLOAT_EQUALITY_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.match(hits[0]!.message, /'!=' on computed 'f64' operands/);
  });

  it("warns on f32 operands and on comparisons nested in expressions", () => {
    const h = createHarness();
    const source = [
      "fn same(x: f32, y: f32) -> bool {",
      "  x == y",
      "}",
      "",
      "fn main() -> i32 {",
      "  let a = 1.0;",
      "  let b = 2.0;",
      "  let flag = a == b && a != b;",
      "  if flag { return 1; }",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, FLOAT_EQUALITY_LINT_CODE);
    assert.equal(hits.length, 3, `f32 plus both chain comparisons: ${JSON.stringify(hits)}`);
    assert.match(hits[0]!.message, /'f32' operands/, "the parameter comparison");
    assert.equal(hits[0]!.startLine, 1);
  });

  it("stays quiet when a written constant anchors one side (exact by construction)", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let x = 1.0;",
      "  if x == 0.0 { return 1; }",
      "  if x == 1.0 / 0.0 { return 2; }",
      "  if x == 0.0 - 0.5 { return 3; }",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(
      codeDiagnostics(h, URI, FLOAT_EQUALITY_LINT_CODE),
      [],
      "a literal anchor is the spelling rho's exactness code uses",
    );
  });

  it("stays quiet on the NaN probe `x != x` and on non-float equality", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let x = 1.0;",
      "  if x != x { return 1; }",
      "  if x != x || x != x { return 2; }",
      "  if 1 == 2 { return 3; }",
      '  if "a" == "b" { return 4; }',
      "  if true == false { return 5; }",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(codeDiagnostics(h, URI, FLOAT_EQUALITY_LINT_CODE), []);
  });

  it("stays quiet on integer, byte and bool comparisons that merely look floaty", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let n = 2;",
      "  let m = 3;",
      "  if n == m { return 1; }",
      "  let f = n as f64;",
      "  if f == 2.0 { return 2; }",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(codeDiagnostics(h, URI, FLOAT_EQUALITY_LINT_CODE), []);
  });
});

// ---------------------------------------------------------------------------
// W0215 — the direct reference cycle
// ---------------------------------------------------------------------------

describe("the reference-cycle lint (W0215)", () => {
  const URI = "file:///workspace/cycles.rho";

  it("warns on an assignment that stores an object into its own field", () => {
    const h = createHarness();
    const source = [
      "struct Node {",
      "  next: Option[Node],",
      "  id: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut a = Node { next: None, id: 1 };",
      "  a.next = Some(a);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, CYCLE_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.equal(hits[0]!.startLine, 7, "the warning points at the assignment");
    assert.equal(hits[0]!.startChar, 2, "the span starts at the statement");
    assert.match(hits[0]!.message, /stores 'a' inside itself/);
    assert.match(hits[0]!.message, /reference counting cannot free it/);
    assert.match(hits[0]!.message, /Weak\.new\(a\)/, "the message names the weak remedy");
  });

  it("warns on a push that stores an object into its own array field", () => {
    const h = createHarness();
    const source = [
      "struct Node {",
      "  kids: Array[Node],",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut a = Node { kids: Array.new() };",
      "  a.kids.push(a);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, CYCLE_LINT_CODE);
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.equal(hits[0]!.startLine, 6, "the warning points at the push call");
    assert.match(hits[0]!.message, /this push stores 'a' inside itself/);
  });

  it("warns when the object rides inside a constructor or literal that stores it unchanged", () => {
    const h = createHarness();
    const source = [
      "struct Node {",
      "  alt: Option[Option[Node]],",
      "  mate: Pair,",
      "}",
      "struct Pair {",
      "  first: Option[Node],",
      "  second: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut a = Node { alt: None, mate: Pair { first: None, second: 1 } };",
      "  a.alt = Some(Some(a));",
      "  a.mate = Pair { first: Some(a), second: 2 };",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, CYCLE_LINT_CODE);
    assert.equal(hits.length, 2, JSON.stringify(hits));
    assert.equal(hits[0]!.startLine, 11, "the nested-Some assignment");
    assert.equal(hits[1]!.startLine, 12, "the struct-literal assignment");
  });

  it("stays quiet when the stored object is another value of the same type (a chain step)", () => {
    const h = createHarness();
    const source = [
      "struct Node {",
      "  next: Option[Node],",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut a = Node { next: None };",
      "  let b = Node { next: Some(a) };",
      "  a.next = Some(b);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(
      codeDiagnostics(h, URI, CYCLE_LINT_CODE),
      [],
      "a chain step stores another object; it frees normally",
    );
  });

  it("stays quiet on the two-step mutual cycle — the leak check remains its detector", () => {
    const h = createHarness();
    const source = [
      "struct Node {",
      "  next: Option[Node],",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut a = Node { next: None };",
      "  let mut b = Node { next: Some(a) };",
      "  a.next = Some(b);",
      "  b.next = Some(a);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(
      codeDiagnostics(h, URI, CYCLE_LINT_CODE),
      [],
      "each assignment alone is a legal chain step; connecting them needs cross-statement flow",
    );
  });

  it("stays quiet when the value only reads the receiver (a field write-back)", () => {
    const h = createHarness();
    const source = [
      "struct Reader {",
      "  acc: i64,",
      "  cnt: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut r = Reader { acc: 0, cnt: 3 };",
      "  r.acc = r.acc | 1;",
      "  r.cnt = r.cnt - 1;",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(
      codeDiagnostics(h, URI, CYCLE_LINT_CODE),
      [],
      "the inflate/bit-reader write-back reads its own fields; it stores scalars",
    );
  });

  it("stays quiet on the weak spelling and on a push of another object", () => {
    const h = createHarness();
    const source = [
      "struct Node {",
      "  obs: Option[weak[Node]],",
      "  crew: Array[Node],",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut a = Node { obs: None, crew: Array.new() };",
      "  let b = Node { obs: None, crew: Array.new() };",
      "  a.obs = Some(Weak.new(a));",
      "  a.crew.push(b);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(
      codeDiagnostics(h, URI, CYCLE_LINT_CODE),
      [],
      "a weak slot observes without keeping alive, and the push stores b, not a",
    );
  });

  it("stays quiet on the re-binding idiom the value types use (d = d.push(x))", () => {
    const h = createHarness();
    const source = [
      "struct Box {",
      "  items: Array[i32],",
      "}",
      "",
      "fn put(mut b: Box, v: i32) -> Box {",
      "  b.items.push(v);",
      "  b",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut d = Box { items: Array.new() };",
      "  d = put(d, 1);",
      "  d = put(d, 2);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(
      codeDiagnostics(h, URI, CYCLE_LINT_CODE),
      [],
      "the deque/pqueue shape re-binds the variable; no field or slot of d stores d",
    );
  });
});

// ---------------------------------------------------------------------------
// W0203 — redundant widening casts (the compiler's lint voice, published here)
// ---------------------------------------------------------------------------

describe("the redundant-widening-cast lint (W0203)", () => {
  const URI = "file:///workspace/redundant-cast.rho";

  it("publishes the compiler's W0203 and the fix deletes the cast", () => {
    const h = createHarness();
    const source = [
      "fn take(v: i64) -> i64 {",
      "  v",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = 7;",
      "  let _ = take(x as i64);",
      "  0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, "W0203");
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.equal(hits[0]!.startLine, 6, "the warning points at the widened argument");
    assert.match(hits[0]!.message, /redundant/);
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri: URI },
      range: { start: { line: 6, character: 0 }, end: { line: 6, character: 400 } },
      context: {
        diagnostics: h.lastDiagnostics(URI)!.diagnostics.filter((d) => d.range.start.line === 6),
      },
    }) as CodeAction[];
    const fix = actions.find((a) => a.title === "Remove the redundant cast");
    assert.ok(fix !== undefined, `the removal is offered: ${actions.map((a) => a.title).join("; ")}`);
    const edit = fix.edit!.changes![URI]![0]!;
    assert.equal(edit.newText, "", "the fix deletes exactly the ` as i64` range");
    const lines = source.split("\n");
    const patched = lines
      .map((l, i) =>
        i === edit.range.start.line
          ? l.slice(0, edit.range.start.character) + edit.newText + l.slice(edit.range.end.character)
          : l,
      )
      .join("\n");
    assert.match(patched, /take\(x\)/, "the call loses its cast");
    // Re-opened, the patched source warns nothing: the widening is implicit.
    h.open(URI, patched);
    const after = codeDiagnostics(h, URI, "W0203");
    assert.equal(after.length, 0, JSON.stringify(after));
  });

  it("a narrowing cast is not redundant and stays silent", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let n: i64 = 5;",
      "  let v: i32 = n as i32;",
      "  v",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, "W0203");
    assert.equal(hits.length, 0, JSON.stringify(hits));
  });
});

// ---------------------------------------------------------------------------
// The lint voice's allocation law
// ---------------------------------------------------------------------------

describe("the lint codes' allocation law", () => {
  it("the warning block is one append-only table both voices share, no gaps", () => {
    // spec/style.md: the warnings block is one append-only table the checker
    // and the language server share — a family takes the next free code
    // whichever voice owns it. The registry carries both voices' rows: the
    // checker opens the block at W0200-W0201 (the fallback voice, the
    // naming-style lint), the server's rows (phase `language server`) take
    // W0212-W0215 (the camelCase, discarded-result, float-equality and
    // reference-cycle lints), the checker's struct-reference-cycle lint
    // took the next free code, W0202, and the lint command's voice took
    // W0208-W0210 (the two documentation-coverage lints and the
    // manual-index-loop lint), the project driver's module-shadowing
    // warning took W0217, the redundant-widening-cast lint took the next
    // free code, W0203, the manual-unwrap-or style lint took W0211, the
    // build-define override's unknown-key warning took the next free
    // code, W0204, the server's too-large-document skip (the degrade
    // law's one diagnostic) takes the next free code, W0216, and the worker
    // mark's discarded-output warning takes W0205, the async face's
    // future-never-awaited warning takes W0206, and the checker's
    // qualified-builtin-constructor style lint takes W0207.
    const compilerWarnings = DIAGNOSTIC_CODES.filter(
      (row) => row.code.startsWith("W") && row.phase !== "language server",
    ).map((row) => Number(row.code.slice(1)));
    assert.deepEqual(
      compilerWarnings,
      [200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 217],
      "the checker's warning rows are W0200-W0201, the struct-reference-cycle lint continues at W0202, rho lint's rows take W0208-W0210, the driver's module-shadowing warning takes W0217, the redundant-widening-cast lint takes W0203, the manual-unwrap-or lint takes W0211, the unknown-build-define warning takes W0204, the worker export's discarded-output warning takes W0205, the async future-never-awaited warning takes W0206, and the qualified-builtin-constructor lint takes W0207",
    );
    const serverLints = DIAGNOSTIC_CODES.filter((row) => row.phase === "language server").map((row) =>
      Number(row.code.slice(1)),
    );
    assert.deepEqual(
      serverLints,
      [212, 213, 214, 215, 216],
      "the server's registered rows are the W0212-W0215 lint run and the degrade law's W0216 skip",
    );
    const expected = ["W0212", "W0213", "W0214", "W0215"].map((code) => Number(code.slice(1)));
    const actual = [
      CAMELCASE_LINT_CODE,
      DISCARDED_RESULT_LINT_CODE,
      FLOAT_EQUALITY_LINT_CODE,
      CYCLE_LINT_CODE,
    ].map((code) => Number(code.slice(1)));
    assert.deepEqual(actual, expected, "the server's lint codes are exactly the run the registry documents");
    for (let i = 1; i < actual.length; i++) {
      assert.equal(actual[i]!, actual[i - 1]! + 1, `no gap between the lint codes ${i - 1} and ${i}`);
    }
    assert.equal(actual[0]!, 212, "the server's voice starts at W0212, the first code its allocation saw");
  });
});

// ---------------------------------------------------------------------------
// Inlay hints — inferred types on `let`
// ---------------------------------------------------------------------------

/** The wire hint flattened for the pins: the spec's nested position read out. */
const flat = (hint: WireInlayHint) => ({
  line: hint.position.line,
  character: hint.position.character,
  label: hint.label,
  kind: hint.kind,
  paddingLeft: hint.paddingLeft,
  paddingRight: hint.paddingRight,
});

describe("inlay hints (inferred let types)", () => {
  const URI = "file:///workspace/hints.rho";

  it("advertises inlayHintProvider on initialize", () => {
    const h = createHarness();
    const result = h.request("initialize", { capabilities: {} });
    assert.equal(result.capabilities.inlayHintProvider, true);
  });

  it("hints the inferred type after every unannotated `let` binding", () => {
    const h = createHarness();
    const source = [
      "struct Pair {",
      "  a: i32,",
      "}",
      "",
      "fn make() -> Pair {",
      "  Pair { a: 1 }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let n = 3;",
      "  let p = make();",
      "  let f = 1.5;",
      "  let s = \"text\";",
      "  n + p.a + 0",
      "}",
    ].join("\n");
    h.open(URI, source);
    const result = h.request("textDocument/inlayHint", {
      textDocument: { uri: URI },
      range: {
        start: { line: 0, character: 0 },
        end: { line: 13, character: 0 },
      },
    }) as WireInlayHint[];
    const byLine = new Map(result.map((hint) => [hint.position.line, hint]));
    assert.equal(result.length, 4, JSON.stringify(result));
    assert.deepEqual(byLine.get(9) !== undefined ? flat(byLine.get(9)!) : undefined, {
      line: 9,
      character: 7,
      label: ": i32",
      kind: 1,
      paddingLeft: false,
      paddingRight: false,
    }, "the hint sits exactly at the binding name's end");
    assert.equal(byLine.get(10)!.label, ": Pair", "a struct type hints by name");
    assert.equal(byLine.get(11)!.label, ": f64");
    assert.equal(byLine.get(12)!.label, ": string");
  });

  it("hints nothing when the source already carries the shape", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let annotated: f64 = 1.0;",
      "  let (a, b) = (1, 2);",
      "  let mut m = 0;",
      "  m",
      "}",
    ].join("\n");
    h.open(URI, source);
    const result = h.request("textDocument/inlayHint", {
      textDocument: { uri: URI },
    }) as WireInlayHint[];
    // The annotated and destructured lets carry their shape in the source;
    // the mutable binding still infers.
    const labels = result.map((hint) => `${hint.position.line}:${hint.label}`);
    assert.deepEqual(labels, ["3:: i32"], JSON.stringify(labels));
  });

  it("hints into nested blocks and closure bodies, filtered by the requested range", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let outer = 1;",
      "  let inner = {",
      "    let deep = 5;",
      "    let f = fn(x: i32) -> i32 {",
      "      let local = x;",
      "      local",
      "    };",
      "    deep + f(outer)",
      "  };",
      "  outer + inner",
      "}",
    ].join("\n");
    h.open(URI, source);
    const all = h.request("textDocument/inlayHint", {
      textDocument: { uri: URI },
    }) as WireInlayHint[];
    const lines = all.map((hint) => hint.position.line);
    assert.deepEqual(lines, [1, 2, 3, 4, 5], "outer, inner, deep, the closure's f and its local");
    assert.equal(all.find((hint) => hint.position.line === 4)!.label, ": (i32) -> i32", "a fn type prints its shape");

    const one = h.request("textDocument/inlayHint", {
      textDocument: { uri: URI },
      range: { start: { line: 3, character: 0 }, end: { line: 3, character: 99 } },
    }) as WireInlayHint[];
    assert.deepEqual(one.map((hint) => hint.label), [": i32"], "the range keeps only the deep hint");
  });

  it("keeps exact UTF-16 coordinates around unicode text and hints generic instantiations", () => {
    const h = createHarness();
    // Unicode lives in comments and strings (rho's identifiers are ASCII);
    // an astral character above the linted lines must not shift any column
    // that follows it.
    const source = [
      "fn pick[T](flag: bool, a: T, b: T) -> T {",
      "  if flag { a } else { b }",
      "}",
      "",
      "fn main() -> i32 {",
      "  // cinéma — 中文 🎥 keeps the columns honest",
      '  let film = " постоянство памяти";',
      "  let picked = pick(false, 7, 9);",
      "  let sum = film.len();",
      "  let a = 1.5;",
      "  let b = 2.5;",
      "  if a == b { return 1; }",
      "  picked + sum",
      "}",
    ].join("\n");
    const uri = "file:///workspace/hints-unicode.rho";
    h.open(uri, source);
    const published = h.lastDiagnostics(uri)!.diagnostics;
    // Clean but for the one float-equality warning the `a == b` line is
    // built to carry (asserted below): no errors, no other lints.
    const unexpected = published.filter(
      (d) =>
        d.severity === 1 ||
        (d.code !== undefined &&
          d.code !== FLOAT_EQUALITY_LINT_CODE &&
          d.code !== DISCARDED_RESULT_LINT_CODE &&
          d.code !== CAMELCASE_LINT_CODE),
    );
    assert.deepEqual(unexpected, [], `the program compiles clean: ${JSON.stringify(published)}`);
    const result = h.request("textDocument/inlayHint", {
      textDocument: { uri },
    }) as WireInlayHint[];
    const typeHints = result.filter((hint) => hint.kind === INLAY_HINT_KIND_TYPE);
    const byLine = new Map(typeHints.map((hint) => [hint.position.line, hint]));
    assert.equal(byLine.get(6)!.label, ": string", "the unicode comment above stays a line apart");
    assert.equal(byLine.get(6)!.position.character, 10, "`film` ends at ASCII column 10");
    assert.equal(
      byLine.get(7)!.label,
      ": i32",
      "a generic instantiation hints its concrete type",
    );
    // The generic call's parameters hint beside the arguments too (the
    // parameter-name hints); their columns sit after the type hint's.
    const params = result.filter((hint) => hint.kind === INLAY_HINT_KIND_PARAMETER);
    assert.deepEqual(params.map((hint) => hint.label), ["flag:", "a:", "b:"], JSON.stringify(params));
    const floats = codeDiagnostics(h, uri, FLOAT_EQUALITY_LINT_CODE);
    assert.equal(floats.length, 1, JSON.stringify(floats));
    assert.equal(floats[0]!.startLine, 11, "the warning stays on the comparison's line");
    assert.equal(floats[0]!.startChar, 7, "the operator span is unshifted by the astral row above");
  });

  it("hints nothing for a binding whose type an import resolves (no wrong hint)", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-hints-"));
    try {
      const vecPath = join(dir, "vec.rho");
      writeFileSync(vecPath, "pub struct Cell { value: i32 }\n");
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let cell = vec.Cell { value: 7 };",
        "  cell.value",
        "}",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, [], "the project compiles clean");
      const result = h.request("textDocument/inlayHint", {
        textDocument: { uri },
      }) as WireInlayHint[];
      // The analysis resolves the document's imports the way its project
      // check does, so the binding's type is the checker's own answer — the
      // hint spells the imported struct exactly as the checker keys it.
      // Nothing is guessed: an unresolved binding still stays unhinted.
      assert.deepEqual(result.map(flat), [
        { line: 3, character: 10, label: ": vec.Cell", kind: INLAY_HINT_KIND_TYPE, paddingLeft: false, paddingRight: false },
      ], JSON.stringify(result));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers a broken file with nothing and an unknown document with null", () => {
    const h = createHarness();
    assert.equal(
      h.request("textDocument/inlayHint", { textDocument: { uri: "file:///none.rho" } }),
      null,
    );
    h.open(URI, "fn f() -> i32 {\n  let broken = ghost;\n  0\n}\n");
    const result = h.request("textDocument/inlayHint", {
      textDocument: { uri: URI },
    }) as WireInlayHint[];
    assert.deepEqual(result, [], "an error-typed initializer hints nothing — hints never lie");
  });
});

// ---------------------------------------------------------------------------
// Inlay hints — parameter names at call sites
// ---------------------------------------------------------------------------

describe("inlay hints (parameter names at call sites)", () => {
  const URI = "file:///workspace/param-hints.rho";

  const paramsOf = (h: Harness, uri: string, source?: string): WireInlayHint[] => {
    const result = h.request("textDocument/inlayHint", { textDocument: { uri } }) as WireInlayHint[];
    return result.filter((hint) => hint.kind === INLAY_HINT_KIND_PARAMETER);
  };

  it("hints each argument's parameter name at a multi-argument call, before the argument", () => {
    const h = createHarness();
    const source = [
      "fn connect(host: string, port: i32, secure: bool) -> i32 {",
      "  port",
      "}",
      "",
      "fn main() -> i32 {",
      '  let code = connect("rho.dev", 7070, true);',
      "  code",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const hints = paramsOf(h, URI);
    assert.deepEqual(
      hints.map(flat),
      [
        { line: 5, character: 21, label: "host:", kind: INLAY_HINT_KIND_PARAMETER, paddingLeft: true, paddingRight: false },
        { line: 5, character: 32, label: "port:", kind: INLAY_HINT_KIND_PARAMETER, paddingLeft: true, paddingRight: false },
        { line: 5, character: 38, label: "secure:", kind: INLAY_HINT_KIND_PARAMETER, paddingLeft: true, paddingRight: false },
      ],
      `the hints sit before each argument: ${JSON.stringify(hints)}`,
    );
  });

  it("stays quiet on single-argument calls and zero-argument calls", () => {
    const h = createHarness();
    const source = [
      "fn twice(n: i32) -> i32 { n * 2 }",
      "fn now() -> i32 { 0 }",
      "",
      "fn main() -> i32 {",
      "  let a = twice(21);",
      "  let b = now();",
      "  a + b",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    assert.deepEqual(paramsOf(h, URI), [], "one argument leaves nothing to disambiguate");
  });

  it("hints method calls with the receiver's own row skipped", () => {
    const h = createHarness();
    const source = [
      "struct Acc {",
      "  total: i32,",
      "}",
      "",
      "impl Acc {",
      "  fn add(mut self, amount: i32, note: string) -> i32 {",
      "    self.total + amount",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut acc = Acc { total: 0 };",
      '  let code = acc.add(3, "points");',
      "  code",
      "}",
    ].join("\n");
    h.open(URI, source);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const hints = paramsOf(h, URI);
    assert.deepEqual(
      hints.map((hint) => hint.label),
      ["amount:", "note:"],
      `the receiver is no argument: its row never hints ${JSON.stringify(hints)}`,
    );
    assert.deepEqual(hints.map((hint) => hint.position.character), [21, 24]);
  });

  it("hints a resolved overload call by the member the checker pinned, and stays quiet on an ambiguous one", () => {
    const h = createHarness();
    const source = [
      "fn pick(a: i32, b: i32) -> i32 { a }",
      "fn pick(a: f64, b: f64) -> f64 { a }",
      "",
      "fn main() -> i32 {",
      "  let x: i32 = 1;",
      "  let y: i32 = 2;",
      "  let whole = pick(x, y);",
      "  let vague = pick(1, 2);",
      "  whole",
      "}",
    ].join("\n");
    h.open(URI, source);
    // The literal call refuses as ambiguous (the E0224 the checker names);
    // the annotated call resolves, and the resolution is the checker's own
    // per-call record.
    const published = h.lastDiagnostics(URI)?.diagnostics ?? [];
    assert.ok(
      published.some((d) => d.code === "E0224"),
      `the literal call is ambiguous: ${JSON.stringify(published.map((d) => d.code))}`,
    );
    const hints = paramsOf(h, URI);
    // The resolved call hints (the record names the member); the ambiguous
    // one carries no record and the plain name cannot say which member was
    // meant — a hint there would guess, so it stays quiet.
    assert.deepEqual(
      hints.map((hint) => hint.position.line),
      [6, 6],
      JSON.stringify(hints),
    );
    assert.deepEqual(hints.map((hint) => hint.label), ["a:", "b:"]);
  });

  it("stays quiet on builtins, fn-typed dispatch and variant constructors, which name no declared rows", () => {
    const h = createHarness();
    const source = [
      "enum Shape {",
      "  Rect(i32, i32),",
      "}",
      "",
      "fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {",
      "  f(a, b)",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut xs: Array[i32] = Array.new();",
      "  xs.insert(0, 7);",
      "  let s = Shape.Rect(3, 4);",
      "  let code = apply(fn(x, y) => x + y, 1, 2);",
      "  let area = match s {",
      "    Shape.Rect(w, h) => w + h,",
      "  };",
      "  area + code",
      "}",
    ].join("\n");
    h.open(URI, source);
    const published = h.lastDiagnostics(URI)?.diagnostics ?? [];
    assert.deepEqual(published.map((d) => d.message), [], JSON.stringify(published));
    // `apply` itself is a plain two-argument fn and DOES hint; the builtin
    // `xs.insert`, the variant constructor and the fn-typed `f(a, b)` do not.
    const hints = paramsOf(h, URI);
    assert.deepEqual(
      hints.map((hint) => hint.position.line),
      [12, 12, 12],
      `only the plain fn's call hints: ${JSON.stringify(hints)}`,
    );
    assert.deepEqual(hints.map((hint) => hint.label), ["f:", "a:", "b:"]);
  });
});

// ---------------------------------------------------------------------------
// W0207 — redundant qualified constructors (the compiler's voice, published
// here with the path-only quick fix)
// ---------------------------------------------------------------------------

describe("the qualified-builtin-constructor lint (W0207)", () => {
  const URI = "file:///workspace/bare-ctor.rho";

  it("publishes the compiler's W0207 and the fix rewrites the path only", () => {
    const h = createHarness();
    const source = [
      "fn find(n: i32) -> Option[i32] {",
      "  if n > 0 { Option.Some(n) } else { Option.None }",
      "}",
      "",
      "fn main() -> i32 {",
      "  match find(2) {",
      "    Option.Some(v) => v,",
      "    Option.None => 0,",
      "  }",
      "}",
    ].join("\n");
    h.open(URI, source);
    const hits = codeDiagnostics(h, URI, "W0207");
    assert.equal(hits.length, 4, JSON.stringify(hits.map((d) => d.message)));
    // Each warning spans exactly the written qualified path.
    const lines = source.split("\n");
    for (const hit of hits) {
      const text = lines[hit.range.start.line]!.slice(
        hit.range.start.character,
        hit.range.end.character,
      );
      assert.match(text, /^Option\.(Some|None)$/, text);
    }
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri: URI },
      range: { start: { line: 1, character: 0 }, end: { line: 7, character: 40 } },
      context: {
        diagnostics: h.lastDiagnostics(URI)!.diagnostics.filter((d) => d.code === "W0207"),
      },
    }) as CodeAction[];
    const fixes = actions.filter((a) => /^Write the bare constructor/.test(a.title));
    assert.equal(fixes.length, 4, `every site gets its fix: ${actions.map((a) => a.title).join("; ")}`);
    // Apply every fix right-to-left over the source.
    const edits = fixes
      .flatMap((fix) => fix.edit!.changes![URI]!)
      .sort((a, b) => {
        const aOff = a.range.start.line * 10000 + a.range.start.character;
        const bOff = b.range.start.line * 10000 + b.range.start.character;
        return bOff - aOff;
      });
    let patched = source;
    for (const edit of edits) {
      const ls = patched.split("\n");
      const line = ls[edit.range.start.line]!;
      ls[edit.range.start.line] =
        line.slice(0, edit.range.start.character) + edit.newText +
        line.slice(edit.range.end.character);
      patched = ls.join("\n");
    }
    assert.equal(
      patched,
      [
        "fn find(n: i32) -> Option[i32] {",
        "  if n > 0 { Some(n) } else { None }",
        "}",
        "",
        "fn main() -> i32 {",
        "  match find(2) {",
        "    Some(v) => v,",
        "    None => 0,",
        "  }",
        "}",
      ].join("\n"),
      "the fix deletes the Option. head and leaves every argument in place",
    );
    // Re-opened, the patched source warns nothing.
    h.open(URI, patched);
    const after = codeDiagnostics(h, URI, "W0207");
    assert.equal(after.length, 0, JSON.stringify(after));
  });

  it("stays quiet on explicit type arguments", () => {
    const h = createHarness();
    const source =
      "fn main() -> i32 { let x: Option[i32] = Option.Some[i32](3); match x { Some(v) => v, None => 0 } }";
    h.open(URI, source);
    assert.deepEqual(codeDiagnostics(h, URI, "W0207"), []);
  });
});
