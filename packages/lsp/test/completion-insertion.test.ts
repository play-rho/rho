import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { declareStdDependency } from "./std-fixture.js";
import {
  CAMELCASE_LINT_CODE,
  CompletionItemKind,
  DiagnosticSeverity,
  LspServer,
  type CompletionItem,
  type LspDiagnostic,
  type LspPosition,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * The insertion-quality pins: what a picked completion actually puts in the
 * buffer, character for character. A type completed in a type position must
 * arrive as its whole bracket form (`Array[${1:T}]$0`) — a bare `Array` in a
 * type annotation is not a type yet, and rho has no call-site type arguments
 * to mend it with — while a value position keeps its own sugars
 * (`Array.new()$0`). The camelCase lint (W0014) pins cover the warning's
 * exact message shape, the allowlist and the W0002 boundary, the rename
 * quick fix applying into a compiling program, and the publish path carrying
 * the code. The server's own lint codes stay the contiguous W0014-W0017
 * run its voice allocated (W0014 after the checker's first W0001-W0014
 * run) — the contiguity law the style guide's allocation states; the
 * checker's later struct-reference-cycle lint continues the shared block
 * at W0003.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  change: (uri: string, version: number, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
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
    change(uri: string, version: number, text: string): void {
      this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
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

/** The caret at the end of the first `marker` occurrence's line. */
function positionAfter(source: string, marker: string): LspPosition {
  const offset = source.indexOf(marker) + marker.length;
  assert.ok(offset >= marker.length, `fixture must contain '${marker}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** The completions with the caret right after `marker`. */
function completionsAfter(h: Harness, uri: string, source: string, marker: string): CompletionItem[] {
  return h.request("textDocument/completion", {
    textDocument: { uri },
    position: positionAfter(source, marker),
  }) as CompletionItem[];
}

function itemOf(items: CompletionItem[], label: string): CompletionItem {
  const item = items.find((candidate) => candidate.label === label);
  assert.ok(item !== undefined, `expected a '${label}' completion, got: ${items.map((i) => i.label).join(", ")}`);
  return item;
}

describe("type-position completion inserts the whole bracket form", () => {
  const SOURCE = [
    "struct Pair[T, U] {",
    "  first: T,",
    "  second: U,",
    "}",
    "",
    "struct Spot {",
    "  x: i32,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let xs: Array[i32] = Array.new();",
    "  let p: Pair[i32, string] = Pair { first: 1, second: \"a\" };",
    "  let m: Map[string, i32] = Map.new();",
    "  let s: Set[bool] = Set.new();",
    "  let o: Option[i32] = None;",
    "  let r: Result[i32, string] = Ok(1);",
    "  let b: Bytes = Bytes.new();",
    "  let sp: Spot = Spot { x: 1 };",
    "  let n: i32 = xs.len();",
    "  n",
    "}",
  ].join("\n");
  const URI = "file:///workspace/insert-types.rho";

  const h = createHarness();
  h.open(URI, SOURCE);

  it("a generic builtin type completes as Array[T] with the cursor on the parameter", () => {
    const items = completionsAfter(h, URI, SOURCE, "let xs: Array");
    const array = itemOf(items, "Array");
    assert.equal(array.kind, CompletionItemKind.Class);
    assert.equal(array.insertTextFormat, 2);
    // Exact template: the whole bracket group, one pre-filled tab stop per
    // type parameter, the final cursor after it. Picking `Array` never
    // leaves a bare `Array` for the brackets to be typed after.
    assert.equal(array.insertText, "Array[${1:T}]$0");
  });

  it("each generic builtin spells its own parameter names", () => {
    for (const [marker, label, template] of [
      ["let m: Map", "Map", "Map[${1:K}, ${2:V}]$0"],
      ["let s: Set", "Set", "Set[${1:T}]$0"],
      ["let o: Option", "Option", "Option[${1:T}]$0"],
      ["let r: Result", "Result", "Result[${1:T}, ${2:E}]$0"],
    ] as const) {
      const item = itemOf(completionsAfter(h, URI, SOURCE, marker), label);
      assert.equal(item.insertTextFormat, 2, label);
      assert.equal(item.insertText, template, label);
    }
  });

  it("a generic user struct completes with its own parameter names", () => {
    const pair = itemOf(completionsAfter(h, URI, SOURCE, "let p: Pair"), "Pair");
    assert.equal(pair.kind, CompletionItemKind.Struct);
    assert.equal(pair.insertTextFormat, 2);
    assert.equal(pair.insertText, "Pair[${1:T}, ${2:U}]$0");
  });

  it("parameter-less types stay bare — there are no brackets to forget", () => {
    for (const [marker, label] of [
      ["let n: i32", "i32"],
      ["let b: Bytes", "Bytes"],
      ["let sp: Spot", "Spot"],
    ] as const) {
      const item = itemOf(completionsAfter(h, URI, SOURCE, marker), label);
      assert.equal(item.insertText, undefined, label);
      assert.equal(item.insertTextFormat, undefined, label);
    }
  });

  it("a value position keeps the constructor sugar, not the bracket form", () => {
    const array = itemOf(completionsAfter(h, URI, SOURCE, "= Array"), "Array");
    assert.equal(array.insertTextFormat, 2);
    assert.equal(array.insertText, "Array.new()$0");
  });

  it("a cast position stays bare — cast targets take no type arguments", () => {
    const source = 'fn pick(b: bool) -> i32 {\n  if b { 1 as byte as i32 } else { 0 }\n}\n';
    const uri = "file:///workspace/insert-cast.rho";
    h.open(uri, source);
    const items = completionsAfter(h, uri, source, "as ");
    const byte = itemOf(items, "byte");
    assert.equal(byte.insertText, undefined);
    assert.equal(byte.insertTextFormat, undefined);
  });

  it("an impl target completes with the bracket form a generic impl header needs", () => {
    const source = [
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "struct Wrap[T] {",
      "  v: T,",
      "}",
      "",
      "impl Draw for W",
    ].join("\n");
    const uri = "file:///workspace/insert-impl-target.rho";
    h.open(uri, source);
    const wrap = itemOf(completionsAfter(h, uri, source, "impl Draw for W"), "Wrap");
    assert.equal(wrap.insertTextFormat, 2);
    assert.equal(wrap.insertText, "Wrap[${1:T}]$0");
  });

  it("a struct-field type position completes the bracket form too", () => {
    const source = ["struct Holder {", "  items: Arr", "}"].join("\n");
    const uri = "file:///workspace/insert-field-type.rho";
    h.open(uri, source);
    const array = itemOf(completionsAfter(h, uri, source, "items: Arr"), "Array");
    assert.equal(array.insertText, "Array[${1:T}]$0");
  });

  it("std unit members after `json.` insert bare usable names", () => {
    // The dot tier reads the declared table, and a declared table needs a
    // real project: the probe compiles in a fresh temp directory whose
    // manifest declares the std package the way a consumer spells it (the
    // install is a symlink to this repo's own checkout), and the document
    // opens at its real file path so the manifest walk finds the table.
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-insert-json-"));
    try {
      declareStdDependency(dir);
      const source = 'import "std/json";\n\nfn main() -> i32 {\n  let v = json.parse(\"[]\");\n  0\n}\n';
      const mainPath = join(dir, "main.rho");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      h.open(uri, source);
      const items = completionsAfter(h, uri, source, "json.pa");
      const parse = itemOf(items, "parse");
      // A bare function name is the usable form; no template mangles it.
      assert.equal(parse.insertText, undefined);
      assert.equal(parse.insertTextFormat, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("block keyword templates insert whole forms with the cursor placed", () => {
  const SOURCE = ["fn main() -> i32 {", "  0", "}"].join("\n");
  const URI = "file:///workspace/insert-keywords.rho";
  const h = createHarness();
  h.open(URI, SOURCE);
  const items = completionsAfter(h, URI, SOURCE, "fn main() -> i32 {\n  ");
  const byLabel = new Map(items.map((item) => [item.label, item]));

  it("every brace-bearing keyword carries its body on the next line", () => {
    for (const [label, template] of [
      ["fn", "fn $1() {\n  $0\n}"],
      ["struct", "struct $1 {\n  $0\n}"],
      ["enum", "enum $1 {\n  $0\n}"],
      ["trait", "trait $1 {\n  $0\n}"],
      ["impl", "impl $1 for $2 {\n  $0\n}"],
      ["match", "match $1 {\n  $0\n}"],
      ["if", "if $1 {\n  $0\n}"],
      ["else", "else {\n  $0\n}"],
      ["while", "while $1 {\n  $0\n}"],
      ["loop", "loop {\n  $0\n}"],
      ["const", "const $1: $2 = $3;$0"],
      ["for", "for $1 in $2 {\n  $0\n}"],
      ["import", 'import "$1";$0'],
    ] as const) {
      const item = byLabel.get(label);
      assert.ok(item !== undefined, label);
      assert.equal(item.insertTextFormat, 2, label);
      assert.equal(item.insertText, template, label);
    }
  });

  it("the cursor starts in the hole the author fills first, ends outside the form", () => {
    const fn = byLabel.get("fn")!;
    // $1 opens at the name hole, $0 (the final cursor) sits on the body line
    // between the braces — never mid-line after the keyword.
    assert.ok(fn.insertText!.startsWith("fn $1() {"));
    assert.ok(fn.insertText!.endsWith("{\n  $0\n}"));
    const match = byLabel.get("match")!;
    assert.equal(match.insertText, "match $1 {\n  $0\n}");
  });
});

describe("the camelCase lint (W0014)", () => {
  const URI = "file:///workspace/camelcase.rho";

  /** A compiling program whose declarations break only the camelCase law. */
  const VIOLATIONS = [
    "trait Draw {",
    "  fn Area(self) -> i32;",
    "}",
    "",
    "fn Double(Count: i32) -> i32 {",
    "  let Total = Count * 2;",
    "  for Idx in 0..Total {",
    "    let Scale = fn(Val: i32) -> i32 {",
    "      Val * 2",
    "    };",
    "    let _ = Scale(Idx);",
    "  }",
    "  Total",
    "}",
    "",
    "fn main() -> i32 {",
    "  Double(3)",
    "}",
  ].join("\n");

  it("a uppercase-initial function, parameter, local, loop variable and closure parameter each warn once", () => {
    const h = createHarness();
    h.open(URI, VIOLATIONS);
    const published = h.lastDiagnostics(URI);
    assert.ok(published !== undefined);
    const lint = published.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    const messages = lint.map((d) => d.message);
    // `Idx` and `Val` are multi-letter on purpose: single letters are the
    // allowlist's business (pinned below).
    for (const name of ["Double", "Area", "Count", "Total", "Idx", "Scale", "Val"]) {
      assert.ok(
        messages.some((message) => message.startsWith(`'${name}' is not camelCase`)),
        `expected a warning for '${name}', got: ${JSON.stringify(messages)}`,
      );
    }
    // Every warning carries the style-guide spelling and cites the law.
    for (const d of lint) {
      assert.match(d.message, /\(write '[a-z]/);
      assert.match(d.message, /spec\/style\.md's naming laws/);
    }
    // One warning per declaration, in source order.
    const starts = lint.map((d) => d.range.start.line * 1000 + d.range.start.character);
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
    assert.equal(new Set(lint.map((d) => d.message)).size, lint.length);
  });

  it("a trait method's warning names the law but carries no rename fix", () => {
    // Trait methods resolve through the receiver's type — the same reach the
    // interactive rename declares, so the fix refuses where rename refuses.
    const source = "trait Draw {\n  fn Area(self) -> i32;\n}\n\nfn main() -> i32 {\n  0\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const lint = published!.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    assert.equal(lint.length, 1);
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri: URI },
      range: lint[0]!.range,
      context: { diagnostics: [lint[0]!] },
    }) as Array<{ title: string }>;
    assert.deepEqual(
      actions.filter((action) => action.title.startsWith("Rename to '")),
      [],
      `a trait method is not mechanically renamable: ${JSON.stringify(actions)}`,
    );
  });

  it("the warning is WARNING-severity and names functions for the fn law", () => {
    const source = "fn Double(n: i32) -> i32 {\n  n * 2\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const lint = published!.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    assert.equal(lint.length, 1);
    assert.equal(lint[0]!.severity, DiagnosticSeverity.Warning);
    assert.equal(
      lint[0]!.message,
      "'Double' is not camelCase — functions and methods are camelCase per spec/style.md's naming laws (write 'double')",
    );
  });

  it("locals read 'locals' in the law, with the mirrored spelling", () => {
    const source = "fn main() -> i32 {\n  let CSVTotal = 3;\n  CSVTotal\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const lint = published!.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    assert.equal(lint.length, 1);
    // The shouting acronym folds: CSVTotal -> csvTotal.
    assert.equal(
      lint[0]!.message,
      "'CSVTotal' is not camelCase — locals are camelCase per spec/style.md's naming laws (write 'csvTotal')",
    );
  });

  it("camelCase declarations, single letters, self and the wildcard stay silent", () => {
    const source = [
      "fn sampleRate(T: i32) -> i32 {",
      "  let x = T;",
      "  let _ = 0;",
      "  x",
      "}",
      "",
      "fn main() -> i32 {",
      "  sampleRate(1)",
      "}",
    ].join("\n");
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const lint = published!.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    assert.deepEqual(lint, []);
  });

  it("an underscore name is W0002's declaration — the camelCase lint does not double-report it", () => {
    const source = "fn text_sub(n: i32) -> i32 {\n  n\n}\n\nfn main() -> i32 {\n  text_sub(1)\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const codes = published!.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("W0002"), `expected the W0002, got: ${JSON.stringify(published!.diagnostics)}`);
    assert.ok(!codes.includes(CAMELCASE_LINT_CODE), `no W0014 on an underscore name: ${JSON.stringify(published!.diagnostics)}`);
  });

  it("a non-PascalCase type stays W0002's too — the lint covers values, not types", () => {
    const source = "struct csvPlan {\n  n: i32,\n}\n\nfn main() -> i32 {\n  0\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const codes = published!.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("W0002"));
    assert.ok(!codes.includes(CAMELCASE_LINT_CODE));
  });

  it("a keyword-shaped suggestion carries no write clause and no rename fix", () => {
    // `If` suggests `if` — a keyword — so the message omits the clause.
    const source = "fn If(n: i32) -> i32 {\n  n\n}\n\nfn main() -> i32 {\n  If(1)\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const lint = published!.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    assert.equal(lint.length, 1);
    assert.ok(!lint[0]!.message.includes("(write "), "no clause for a keyword suggestion");
  });

  it("the publish carries the server's lint code at its allocated run head", () => {
    // The contiguity law: the server's lint voice starts at W0014, the first
    // code its allocation saw after the checker's first run — no gap, no
    // re-use.
    assert.equal(CAMELCASE_LINT_CODE, "W0014");
    const h = createHarness();
    h.open(URI, "fn Double(n: i32) -> i32 {\n  n\n}\n");
    const published = h.lastDiagnostics(URI);
    const lint = published!.diagnostics.filter((d) => d.code === CAMELCASE_LINT_CODE);
    assert.equal(lint.length, 1);
    assert.equal(lint[0]!.code, "W0014");
  });

  it("the rename quick fix applies into a compiling program", () => {
    // No trait methods here: the rename machinery's reach is file-local
    // values and declarations, and the trait-method refusal is pinned above.
    const source = [
      "fn Double(Count: i32) -> i32 {",
      "  let Total = Count * 2;",
      "  Total",
      "}",
      "",
      "fn main() -> i32 {",
      "  Double(3)",
      "}",
    ].join("\n");
    const h = createHarness();
    h.open(URI, source);
    let text = source;
    let version = 1;

    // The lightbulb's walk: ask over the newest diagnostics, apply the first
    // rename fix into the document, re-analyze, repeat — each round's ranges
    // are the fresh publish's, never the stale ones.
    let rounds = 0;
    while (true) {
      const published = h.lastDiagnostics(URI);
      const lint = (published!.diagnostics as LspDiagnostic[]).filter((d) => d.code === CAMELCASE_LINT_CODE);
      if (lint.length === 0) break;
      rounds += 1;
      assert.ok(rounds <= 8, `the rename walk should converge, round ${rounds}`);
      const diagnostic = lint[0]!;
      const actions = h.request("textDocument/codeAction", {
        textDocument: { uri: URI },
        range: diagnostic.range,
        context: { diagnostics: [diagnostic] },
      }) as Array<{ title: string; edit?: { changes: Record<string, Array<{ range: unknown; newText: string }>> } }>;
      const rename = actions.find((action) => action.title.startsWith("Rename to '"));
      assert.ok(rename !== undefined, `expected a rename fix for: ${diagnostic.message}`);
      const edits = rename.edit!.changes[URI]!;
      assert.ok(edits.length > 0, "the fix carries at least the declaration edit");
      // Apply the edits into the text (descending order keeps ranges valid).
      const offsets = edits.map((edit) => {
        const range = edit.range as { start: { line: number; character: number }; end: { line: number; character: number } };
        const start = offsetOf(text, range.start);
        const end = offsetOf(text, range.end);
        return { start, end, newText: edit.newText };
      });
      offsets.sort((a, b) => b.start - a.start);
      for (const edit of offsets) {
        text = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
      }
      version += 1;
      h.change(URI, version, text);
    }

    assert.ok(rounds > 0, "the walk should have applied at least one rename");
    // Every rename landed: the program compiles with no diagnostics left.
    const after = h.lastDiagnostics(URI);
    assert.deepEqual(after!.diagnostics, [], `renames should leave a clean program: ${JSON.stringify(after!.diagnostics)}`);
    assert.match(text, /fn double\(count: i32\) -> i32/, "the function and its parameter carry the suggested spellings");
    assert.match(text, /let total = count \* 2;/, "the local and its use carry the suggested spelling");
  });

  it("a W0002 warning still gets its rename fix beside the new one", () => {
    const source = "fn text_sub(n: i32) -> i32 {\n  n\n}\n\nfn main() -> i32 {\n  text_sub(1)\n}\n";
    const h = createHarness();
    h.open(URI, source);
    const published = h.lastDiagnostics(URI);
    const w0201 = published!.diagnostics.find((d) => d.code === "W0002")!;
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri: URI },
      range: w0201.range,
      context: { diagnostics: [w0201] },
    }) as Array<{ title: string }>;
    assert.ok(
      actions.some((action) => action.title === "Rename to 'textSub'"),
      `expected the W0002 rename fix, got: ${JSON.stringify(actions.map((a) => a.title))}`,
    );
  });
});

describe("hover on a type is full", () => {
  const SOURCE = [
    "struct Plan {",
    "  days: i32,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let xs: Array[i32] = Array.new();",
    "  let p: Plan = Plan { days: 2 };",
    "  xs.len() + p.days",
    "}",
  ].join("\n");
  const URI = "file:///workspace/hover-types.rho";
  const h = createHarness();
  h.open(URI, SOURCE);

  /** The hover markdown one line down from `marker`, on `word`. */
  const hoverOn = (marker: string, word: string): string => {
    const lineStart = SOURCE.indexOf(marker);
    assert.ok(lineStart >= 0, `fixture must contain '${marker}'`);
    const nameStart = SOURCE.indexOf(word, lineStart);
    const before = SOURCE.slice(0, nameStart).split("\n");
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: {
        line: before.length - 1,
        character: before[before.length - 1]!.length + 1,
      },
    }) as { contents: { kind: string; value: string } } | null;
    assert.ok(hover !== null, `hover answered nothing for '${word}' after '${marker}'`);
    return hover.contents.value;
  };

  it("a builtin generic type hovers with its shape and its documentation", () => {
    const value = hoverOn("let xs: Array[i32]", "Array");
    assert.match(value, /\(builtin type\) Array/);
    assert.match(value, /Array\[T\]/, "the hover spells the generic shape");
    assert.match(value, /Growable contiguous/, "the documentation rides along");
  });

  it("a declared struct type hovers with its declaration", () => {
    const value = hoverOn("let p: Plan =", "Plan");
    assert.match(value, /struct Plan/);
    assert.match(value, /days: i32/);
  });

  it("a primitive type hovers too", () => {
    const value = hoverOn("days: i32,", "i32");
    assert.match(value, /\(primitive type\) i32/);
  });
});

/** The text offset of an LSP position. */
function offsetOf(text: string, position: { line: number; character: number }): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < position.line; i++) offset += lines[i]!.length + 1;
  return offset + position.character;
}

describe("a bounded type parameter's after-dot lists the bounds' receiverless members", () => {
  // The receiverless members resolve only through the type parameter the
  // bound hangs on (`T.zero()`), so the after-dot list IS that member set —
  // the bound traits', their supertraits' included — with the receiver
  // members left out (they resolve on a value, never through the parameter).
  const SOURCE = `trait Numeric {
  fn zero() -> Self;
  fn splat(x: Self) -> Self;
  fn bump(self, x: i32) -> Self;
}
trait Real: Numeric {
  fn absolute(x: Self) -> Self;
}
struct V { n: i32 }
impl Numeric for V {
  fn zero() -> V { return V { n: 0 }; }
  fn splat(x: V) -> V { return x; }
  fn bump(self, x: i32) -> V { return V { n: self.n + x }; }
}
impl Real for V {
  fn absolute(x: V) -> V { return x; }
}
fn drive[T: Real](x: T) -> i32 {
  let z = T.
  return x.n;
}
fn main() -> i32 { return drive(V { n: 1 }); }
`;

  it("the bound trait's receiverless members list, the receiver member left out", () => {
    const h = createHarness();
    const uri = "file:///receiverless-completions.rho";
    h.open(uri, SOURCE);
    const items = completionsAfter(h, uri, SOURCE, "let z = T.");
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes("zero"), `zero listed: ${labels.join(", ")}`);
    assert.ok(labels.includes("splat"), `splat listed: ${labels.join(", ")}`);
    assert.ok(labels.includes("absolute"), `the supertrait's member listed: ${labels.join(", ")}`);
    assert.ok(!labels.includes("bump"), `the receiver member stays out: ${labels.join(", ")}`);
    const zero = itemOf(items, "zero");
    assert.match(zero.detail ?? "", /fn zero\(\) -> Self/, `the signature spells whole: ${zero.detail}`);
  });

  it("an unbounded parameter lists nothing (there is no member set)", () => {
    const source = SOURCE.replace("[T: Real]", "[T]");
    const h = createHarness();
    const uri = "file:///receiverless-unbounded.rho";
    h.open(uri, source);
    const items = completionsAfter(h, uri, source, "let z = T.");
    const labels = items.map((i) => i.label);
    assert.ok(!labels.includes("zero"), `no bound, no members: ${labels.join(", ")}`);
  });

  it("a value receiver keeps its ordinary member surface, not the parameter's list", () => {
    const source = SOURCE.replace("let z = T.", "let z = x.");
    const h = createHarness();
    const uri = "file:///receiverless-value.rho";
    h.open(uri, source);
    const items = completionsAfter(h, uri, source, "let z = x.");
    const labels = items.map((i) => i.label);
    assert.ok(!labels.includes("zero"), `a value call never resolves the member: ${labels.join(", ")}`);
  });
});
