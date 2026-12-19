import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type CompletionItem,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type PublishDiagnosticsParams,
  type SignatureHelp,
  type WorkspaceEdit,
} from "../src/handlers.js";

/**
 * The non-ASCII and split-edit corners of the protocol surface: LSP
 * positions are UTF-16 code units, so a source whose comments carry Chinese
 * text and whose strings carry astral characters must keep every span,
 * diagnostic range and caret mapping exact; an incremental didChange edit
 * may address ONE HALF of a surrogate pair (a client's two-step insertion
 * does exactly that) and the analysis must survive the lone surrogate and
 * republish; prose in any script completes to nothing; an overload set
 * whose members differ in type but not arity still answers signature help;
 * and a local sharing its name with a struct field declared in another
 * module renames locally without a single cross-module edit.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  changeRanges: (
    uri: string,
    version: number,
    changes: Array<{ range: LspRange; text: string }>,
  ) => void;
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
    changeRanges(uri, version, changes): void {
      this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: changes,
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

/** The caret right after `needle` (searched from `from`), as UTF-16 columns. */
function afterOf(source: string, needle: string, from?: string): LspPosition {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const end = offset + needle.length;
  const lines = source.slice(0, end).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** One TextEdit applied over the source, last first. */
function applyEdits(source: string, edits: LspTextEdit[]): string {
  const at = (p: LspPosition): number => {
    let offset = 0;
    for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
    return offset + p.character;
  };
  const ordered = [...edits].sort((a, b) => at(b.range.start) - at(a.range.start));
  let result = source;
  for (const edit of ordered) {
    result = result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
  }
  return result;
}

/** The diagnostic ranges of the last publish for `uri`, as `line:col` pairs. */
function diagnosticRanges(h: Harness, uri: string): string[] {
  const diag = h.lastDiagnostics(uri)?.diagnostics ?? [];
  return diag.map(
    (d) =>
      `${d.range.start.line}:${d.range.start.character}-${d.range.end.line}:${d.range.end.character}`,
  );
}

// ---------------------------------------------------------------------------
// Spans and diagnostics over non-ASCII sources
// ---------------------------------------------------------------------------

describe("spans over non-ASCII sources (UTF-16 columns)", () => {
  it("a diagnostic after a Chinese comment lands exactly on its token", () => {
    const h = createHarness();
    const uri = "file:///workspace/zh.rho";
    const src = [
      "// 中文注释：这一行有十四个汉字，加两个全角冒号",
      "// ascii tail after 中文 text",
      "fn main() -> i32 {",
      "  let x: i32 = true;",
      "  x",
      "}",
      "",
    ].join("\n");
    h.open(uri, src);
    // `true` on line 3 (0-based 2? no: line index 3) sits at columns 15..19 —
    // the Chinese above must not shift the columns of the lines below.
    assert.deepEqual(diagnosticRanges(h, uri), ["3:15-3:19"]);
    const diag = h.lastDiagnostics(uri)!.diagnostics[0]!;
    assert.equal(diag.code, "E0200");
  });

  it("a diagnostic after astral-only string literals keeps the UTF-16 columns exact", () => {
    const h = createHarness();
    const uri = "file:///workspace/emoji.rho";
    const src = [
      "fn main() -> i32 {",
      '  let s = "🙂🙂🙂";',
      '  let t = "🚀";',
      "  let x: i32 = s;",
      "  x",
      "}",
      "",
    ].join("\n");
    h.open(uri, src);
    // Each 🙂 is 2 UTF-16 units (4 UTF-8 bytes), so the code below carries no
    // column debt: `s` on its line sits at columns 15..16.
    assert.deepEqual(diagnosticRanges(h, uri), ["3:15-3:16"]);
  });

  it("a Chinese identifier reports invalid-character errors at each UTF-16 unit", () => {
    const h = createHarness();
    const uri = "file:///workspace/zh-ident.rho";
    const src = [
      "fn main() -> i32 {",
      "  let 计数 = 1;",
      "  0",
      "}",
      "",
    ].join("\n");
    h.open(uri, src);
    // 计 occupies unit 6, 数 unit 7: the lexer reports one E0009 per unit,
    // addressed exactly, and the follow-on errors the broken binding causes
    // stay inside those same two units — no column smear across the line.
    const diag = h.lastDiagnostics(uri)!.diagnostics;
    assert.ok(diag.length >= 2, `expected diagnostics, got ${JSON.stringify(diag)}`);
    for (const d of diag) {
      assert.equal(d.range.start.line, 1);
      assert.ok(
        d.range.start.character >= 6 && d.range.end.character <= 8,
        `every diagnostic stays in units 6..8, got ${JSON.stringify(d.range)}`,
      );
    }
    const units = diag
      .filter((d) => d.code === "E0009")
      .map((d) => `${d.range.start.character}-${d.range.end.character}`);
    assert.deepEqual(units, ["6-7", "7-8"]);
  });

  it("hover on a local declared beside astral strings addresses the name exactly", () => {
    const h = createHarness();
    const uri = "file:///workspace/zh-hover.rho";
    const src = [
      "fn main() -> i32 {",
      '  let smile = "🙂🙂";',
      "  let total = smile.len();",
      "  0",
      "}",
      "",
    ].join("\n");
    h.open(uri, src);
    const hover = h.request("textDocument/hover", {
      textDocument: { uri },
      position: afterOf(src, "total = smi"),
    }) as { range: LspRange; contents: { value: string } };
    // The astral characters above the caret cost UTF-8 bytes, not UTF-16
    // columns: `smile` on its line sits at columns 14..19.
    assert.deepEqual(hover.range, {
      start: { line: 2, character: 14 },
      end: { line: 2, character: 19 },
    });
    assert.match(hover.contents.value, /let smile: string/);
  });
});

// ---------------------------------------------------------------------------
// Incremental didChange edits that split a multi-byte character
// ---------------------------------------------------------------------------

describe("didChange edits that split a multi-byte character", () => {
  const URI = "file:///workspace/split.rho";
  // Line 1: `  let s = "x🙂y";` — quote at 9, x at 10, the lead surrogate
  // unit at 11, the trail unit at 12, y at 13.
  const SRC = 'fn main() -> i32 {\n  let s = "x🙂y";\n  0\n}\n';

  it("replacing one unit of a surrogate pair leaves a lone surrogate the analysis survives", () => {
    const h = createHarness();
    h.open(URI, SRC);
    assert.deepEqual(diagnosticRanges(h, URI), []);
    // Step 1 of a two-step client edit: the lead unit becomes 'a', leaving a
    // lone TRAIL surrogate inside the string literal.
    h.changeRanges(URI, 2, [
      { range: { start: { line: 1, character: 11 }, end: { line: 1, character: 12 } }, text: "a" },
    ]);
    assert.deepEqual(diagnosticRanges(h, URI), [], "a lone surrogate is not a diagnostic");
    // The document still answers language queries.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: { line: 1, character: 6 },
    }) as { contents: { value: string } };
    assert.match(hover.contents.value, /let s: string/);
    const completions = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: 1, character: 7 },
    }) as CompletionItem[];
    assert.ok(completions.some((item) => item.label === "s"));

    // Step 2: the lead unit arrives, the pair is whole again.
    h.changeRanges(URI, 3, [
      { range: { start: { line: 1, character: 11 }, end: { line: 1, character: 11 } }, text: "\ud83d" },
    ]);
    assert.deepEqual(diagnosticRanges(h, URI), []);
    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: URI },
    }) as Array<{ name: string }>;
    assert.ok(symbols.some((s) => s.name === "main"));
  });

  it("replacing only the trail unit splits the pair the other way and recovers", () => {
    const h = createHarness();
    h.open(URI, SRC);
    h.changeRanges(URI, 2, [
      { range: { start: { line: 1, character: 12 }, end: { line: 1, character: 13 } }, text: "b" },
    ]);
    assert.deepEqual(diagnosticRanges(h, URI), []);
    // Restore by inserting the trail unit back between lead and y.
    h.changeRanges(URI, 3, [
      { range: { start: { line: 1, character: 12 }, end: { line: 1, character: 12 } }, text: "\ude0a" },
    ]);
    assert.deepEqual(diagnosticRanges(h, URI), []);
  });

  it("a batched didChange (several range edits, one crossing the pair) applies in order", () => {
    const h = createHarness();
    h.open(URI, SRC);
    // A client batching keystrokes: swap the emoji AND change `0` to `7` in
    // one didChange — both edits address the document AS LEFT BY the
    // previous edit in the same array.
    h.changeRanges(URI, 2, [
      { range: { start: { line: 1, character: 11 }, end: { line: 1, character: 13 } }, text: "\ud83d\ude42" },
      { range: { start: { line: 2, character: 2 }, end: { line: 2, character: 3 } }, text: "7" },
    ]);
    assert.deepEqual(diagnosticRanges(h, URI), []);
    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: URI },
    }) as Array<{ name: string; range: LspRange }>;
    const main = symbols.find((s) => s.name === "main");
    assert.ok(main !== undefined);
    assert.equal(main.range.start.line, 0, "the analysis re-ran on the edited text");
  });
});

// ---------------------------------------------------------------------------
// Completion inside non-ASCII prose
// ---------------------------------------------------------------------------

describe("completion inside non-ASCII prose", () => {
  const URI = "file:///workspace/prose-zh.rho";
  const PROSE = [
    "fn main() -> i32 {",
    "  // 这个计数器从七开始",
    "  let count = 7;",
    '  let label = "计数器 🙂 holds seven";',
    "  let total = count + 1;",
    "  0",
    "}",
    "",
  ].join("\n");

  it("a Chinese comment and astral string text complete to nothing", () => {
    const h = createHarness();
    h.open(URI, PROSE);
    const items = (pos: LspPosition) =>
      h.request("textDocument/completion", {
        textDocument: { uri: URI },
        position: pos,
      }) as CompletionItem[];
    assert.deepEqual(items(afterOf(PROSE, "这个计数器")), [], "inside the Chinese comment");
    assert.deepEqual(items(afterOf(PROSE, "计数器 🙂")), [], "inside the string's Chinese text");
    assert.deepEqual(items(afterOf(PROSE, "holds seven")), [], "inside the string's ASCII text, after the emoji");
  });

  it("code positions around the non-ASCII prose still complete", () => {
    const h = createHarness();
    h.open(URI, PROSE);
    const items = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: afterOf(PROSE, "let tot"),
    }) as CompletionItem[];
    assert.ok(items.some((item) => item.label === "total"));
    // Inside an interpolation of a Chinese-bearing string: code, not prose.
    const withInterp = PROSE.replace(
      'let label = "计数器 🙂 holds seven";',
      'let shown = "共 ${count} 个 🙂";',
    );
    h.change(URI, 2, withInterp);
    const inside = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: afterOf(withInterp, "${co", 'let shown = "共 ${count} 个 🙂";'),
    }) as CompletionItem[];
    assert.ok(
      inside.some((item) => item.label === "count"),
      `expected the local among: ${JSON.stringify(inside.map((item) => item.label))}`,
    );
  });
});

// ---------------------------------------------------------------------------
// Signature help over a same-arity, type-differing overload set
// ---------------------------------------------------------------------------

describe("signature help on a type-differing overload set", () => {
  const URI = "file:///workspace/sig-types.rho";
  const SRC = [
    "fn show(v: i32) -> i32 {",
    "  v",
    "}",
    "",
    "fn show(v: string) -> i32 {",
    "  0",
    "}",
    "",
    "fn main() -> i32 {",
    '  let a = show("hi");',
    "  let b = show(1);",
    "  a + b",
    "}",
    "",
  ].join("\n");

  it("lists every overload and activates the member the written argument picks", () => {
    const h = createHarness();
    h.open(URI, SRC);
    // The call's own argument types decide which member is live: the string
    // literal resolves the string member, the i32 literal the i32 one — the
    // same checker answer the ambiguity law reads. The list itself stays in
    // declaration order, and every member's first parameter is the active
    // one at the caret right behind the argument.
    const picks: Array<[string, number]> = [
      ['show("hi"', 1],
      ["show(1", 0],
    ];
    for (const [needle, live] of picks) {
      const help = h.request("textDocument/signatureHelp", {
        textDocument: { uri: URI },
        position: afterOf(SRC, needle),
      }) as SignatureHelp;
      assert.equal(help.signatures.length, 2, `both overloads listed for ${needle}`);
      assert.deepEqual(
        help.signatures.map((s) => s.label),
        ["fn show(v: i32) -> i32", "fn show(v: string) -> i32"],
        "declaration order",
      );
      assert.equal(
        help.activeSignature,
        live,
        `the member the ${needle} argument's type resolves to is active`,
      );
      assert.equal(help.activeParameter, 0);
    }
  });
});

// ---------------------------------------------------------------------------
// Rename beside a struct field of the same name in another module
// ---------------------------------------------------------------------------

describe("rename beside a same-named struct field in another module", () => {
  function project(): { dir: string; libUri: string; mainUri: string; lib: string; main: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-zh-"));
    // lib.rho declares the field; main.rho has a LOCAL of the same name, a
    // struct literal keyed `name`, and a field access `u.name`.
    const lib = [
      "pub struct User {",
      "  pub name: string,",
      "}",
      "",
      "pub fn show(u: User) -> string {",
      "  u.name",
      "}",
      "",
    ].join("\n");
    const main = [
      'import "lib.rho";',
      "",
      "fn main() -> i32 {",
      '  let name = "count";',
      '  let u = User { name: "ned" };',
      "  let shown = lib::show(u);",
      "  let used = name + shown + u.name;",
      "  0",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(dir, "lib.rho"), lib);
    writeFileSync(join(dir, "main.rho"), main);
    return {
      dir,
      libUri: pathToFileURL(join(dir, "lib.rho")).href,
      mainUri: pathToFileURL(join(dir, "main.rho")).href,
      lib,
      main,
    };
  }

  it("renaming the local touches only the local's own occurrences, in either file order", () => {
    const { dir, mainUri, main } = project();
    try {
      const h = createHarness();
      h.open(mainUri, main);
      for (const at of [
        { line: 3, character: 7 }, // the declaration
        { line: 6, character: 13 }, // the use in `let used = ...`
      ]) {
        const edit = h.request("textDocument/rename", {
          textDocument: { uri: mainUri },
          position: at,
          newName: "label",
        }) as WorkspaceEdit;
        const changes = edit.documentChanges ?? [];
        assert.equal(
          changes.length,
          1,
          `one file edited from ${JSON.stringify(at)}: ${JSON.stringify(changes)}`,
        );
        assert.equal(changes[0]!.textDocument.uri, mainUri, "lib.rho is not touched");
        assert.equal(changes[0]!.textDocument.version, 1);
        const renamed = applyEdits(main, changes[0]!.edits);
        assert.match(renamed, /let label = "count";/, "the declaration renames");
        assert.match(renamed, /let used = label \+ shown \+ u\.name;/, "the local's use renames");
        assert.match(renamed, /User \{ name: "ned" \}/, "the struct literal's key does not");
        assert.match(renamed, /u\.name;/, "the field access does not");
        assert.ok(!renamed.includes("label: "), "no field key renamed");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the field itself is no rename target anywhere: no cross-module edit storm", () => {
    const { dir, mainUri, libUri, lib } = project();
    try {
      const h = createHarness();
      h.open(mainUri, main2());
      // Open the declaring file too, so a naive implementation would have
      // both documents to edit.
      h.open(libUri, lib);
      for (const [uri, at, label] of [
        [libUri, { line: 1, character: 6 }, "the field's declaration in lib.rho"],
        [libUri, { line: 5, character: 4 }, "the field access in lib.rho"],
        [mainUri, { line: 4, character: 15 }, "the struct literal's key in main.rho"],
        [mainUri, { line: 6, character: 27 }, "the field access in main.rho"],
      ] as Array<[string, LspPosition, string]>) {
        const edit = h.request("textDocument/rename", {
          textDocument: { uri },
          position: at,
          newName: "label",
        }) as WorkspaceEdit | null;
        assert.equal(edit, null, `${label} is not a rename target`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** main.rho without the same-named local, for the field-rename probes. */
function main2(): string {
  return [
    'import "lib.rho";',
    "",
    "fn main() -> i32 {",
    '  let u = User { name: "ned" };',
    "  let shown = lib::show(u);",
    "  let used = shown + u.name;",
    "  0",
    "}",
    "",
  ].join("\n");
}
