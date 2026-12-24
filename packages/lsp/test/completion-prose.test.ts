import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LspServer,
  type CompletionItem,
  type LspPosition,
} from "../src/handlers.js";

/**
 * Completion in prose positions: a request whose offset sits inside a line
 * comment, a block comment or a string literal's text must complete to
 * NOTHING (the walk-back over identifier characters must not pick up the prose
 * and pop the whole keyword and identifier list). A `${...}` interpolation
 * part of a string is its own code context: requests inside one — including
 * right at its `${` and `}` edges — still complete like the same text outside
 * a string.
 */

interface Harness {
  open(uri: string, text: string): void;
  completions(uri: string, position: LspPosition): CompletionItem[];
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: any }> = [];
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  let nextId = 1;
  const call = (method: string, params?: unknown): any => {
    const resp = server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    );
    return resp?.result;
  };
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
    completions(uri, position) {
      return call("textDocument/completion", {
        textDocument: { uri },
        position,
      }) as CompletionItem[];
    },
  };
}

/** The position right after `needle` (searched from `from`), i.e. the caret mid-word. */
function afterOf(source: string, needle: string, from?: string): LspPosition {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const end = offset + needle.length;
  const lines = source.slice(0, end).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const URI = "file:///workspace/prose.rho";

const PROSE_SOURCE = [
  "fn main() -> i32 {",
  "  // the counter below starts at seven",
  "  let count = 7;",
  "  /* block prose: count again later */",
  '  let label = "the counter holds seven";',
  '  let shown = "n=${count}";',
  "  let total = count + 1;",
  "  0",
  "}",
].join("\n");

describe("completion inside comments and strings", () => {
  it("a position inside a line comment completes to nothing", () => {
    const h = createHarness();
    h.open(URI, PROSE_SOURCE);
    // Mid-prose and at the prose tail (the keystroke-by-keystroke case).
    for (const needle of ["counter below", "starts at seven"]) {
      const items = h.completions(URI, afterOf(PROSE_SOURCE, needle));
      assert.deepEqual(
        items,
        [],
        `expected no completions inside the line comment at '${needle}'`,
      );
    }
  });

  it("a position inside a block comment completes to nothing", () => {
    const h = createHarness();
    h.open(URI, PROSE_SOURCE);
    const items = h.completions(URI, afterOf(PROSE_SOURCE, "count again later"));
    assert.deepEqual(items, []);
  });

  it("a position in a string literal's text completes to nothing", () => {
    const h = createHarness();
    h.open(URI, PROSE_SOURCE);
    const items = h.completions(URI, afterOf(PROSE_SOURCE, "counter holds seven"));
    assert.deepEqual(items, []);
  });

  it("a position inside an interpolation part still completes", () => {
    const h = createHarness();
    h.open(URI, PROSE_SOURCE);
    // Mid-identifier inside `${...}`: the local in scope matches the prefix.
    const items = h.completions(URI, afterOf(PROSE_SOURCE, "${co", 'let shown = "n=${count}"'));
    assert.ok(
      items.some((item) => item.label === "count"),
      `expected the in-scope local among: ${JSON.stringify(items.map((item) => item.label))}`,
    );
  });

  it("the `${` edge and the closing `}` edge of a part complete", () => {
    const h = createHarness();
    h.open(URI, PROSE_SOURCE);
    // Caret right after `${`: the part is empty, the prefix is empty, and the
    // request must not be swallowed by the string guard.
    const atOpen = h.completions(URI, afterOf(PROSE_SOURCE, "${", 'let shown = "n=${count}"'));
    assert.ok(atOpen.length > 0, "completions right after `${` must come back");
    // Caret right before the closing `}` (after the full identifier).
    const atClose = h.completions(URI, afterOf(PROSE_SOURCE, "${count", 'let shown = "n=${count}"'));
    assert.ok(atClose.length > 0, "completions right before the part's `}` must come back");
  });

  it("code positions around the prose keep completing", () => {
    const h = createHarness();
    h.open(URI, PROSE_SOURCE);
    // A normal identifier position after the comment above it still works.
    const items = h.completions(URI, afterOf(PROSE_SOURCE, "let tot"));
    assert.ok(
      items.some((item) => item.label === "total"),
      `expected 'total' among: ${JSON.stringify(items.map((item) => item.label))}`,
    );
  });

  it("an extern declaration's module string completes its namespace, not prose-nothing", () => {
    const h = createHarness();
    const text = [
      'extern "env" fn now_ms() -> f64;',
      "",
      'extern "" fn tick(i32);',
      "",
      "fn main() { 0; }",
    ].join("\n");
    h.open(URI, text);
    // The caret inside the second extern's empty module string: the guard
    // lets the position through and the module completions answer.
    const items = h.completions(URI, afterOf(text, 'extern "'));
    assert.ok(
      items.some((item) => item.label === "env"),
      `the used module must be offered: ${JSON.stringify(items)}`,
    );
    // The same harness's string in a non-extern position stays silent.
    const withString = 'fn main() { let s = "x"; 0; }';
    h.open(URI, withString);
    assert.deepEqual(h.completions(URI, afterOf(withString, '"')), []);
  });
});
