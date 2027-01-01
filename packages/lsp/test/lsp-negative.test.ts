import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import {
  CompletionItemKind,
  DiagnosticSeverity,
  LspServer,
  applyContentChanges,
  defaultStaticCompletions,
  positionToOffset,
  spanToRange,
  type CompletionItem,
  type Hover,
  type LspLocation,
  type LspPosition,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";
import {
  ContentLengthParser,
  JSON_RPC_ERROR_CODES,
  MAX_MESSAGE_BYTES,
  StdioTransport,
  encodeMessage,
  type JsonRpcMessage,
  type JsonRpcResponse,
} from "../src/transport.js";

/**
 * LSP edge positions and refusal paths the main suite never exercises:
 * offsets at the end of a CRLF line and in empty documents, incremental
 * range edits (UTF-16 semantics pinned at every boundary), didSave, missing
 * params, the never-hovered declaration kinds, transport error events, and
 * the writer's error framing. Positions are UTF-16 code units, pinned at
 * multi-byte characters. The closing block pins the negative paths over
 * whole documents: an empty file, a mid-typing syntax error (every request
 * still answers), an unresolvable qualified member beside its resolving
 * qualifier, and the ambiguous import's E0202 published on the import line.
 * The final block pins the session lifecycle's edges: the exit
 * notification's 0/1 law around `shutdown`, and the cancelled-id set's
 * bound — a client that cancels ids that never existed cannot grow the
 * set without end, so ancient cancels fall out and answer their request
 * normally while recent ones still cancel it.
 */

function createServer(): LspServer {
  return new LspServer({
    sendNotification: () => {},
    onExit: () => {},
  });
}

function request(server: LspServer, method: string, params?: unknown): JsonRpcResponse | undefined {
  const msg: JsonRpcMessage =
    params !== undefined
      ? { jsonrpc: "2.0" as const, id: 7, method, params }
      : { jsonrpc: "2.0" as const, id: 7, method };
  return server.handleMessage(msg);
}

function notify(server: LspServer, method: string, params: unknown): void {
  server.handleMessage({ jsonrpc: "2.0" as const, method, params });
}

const FIXTURE_URI = "file:///workspace/edge.rho";
const FIXTURE = [
  "struct Point {",
  "  x: i32,",
  "  y: i32,",
  "}",
  "",
  "enum Color {",
  "  Red,",
  "  Green(i32),",
  "}",
  "",
  "trait Shape {",
  "  fn area(self) -> i32",
  "}",
  "",
  "fn areaAt(p: Point) -> i32 {",
  "  p.x + p.y",
  "}",
].join("\n");

interface HarnessLike {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function harness(): HarnessLike {
  const notifications: Array<{ method: string; params: unknown }> = [];
  const server = new LspServer({
    sendNotification: (method, params) => {
      notifications.push({ method, params });
    },
    onExit: () => {},
  });
  notify(server, "initialize", { capabilities: {} });
  return {
    server,
    notifications,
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

function open(server: LspServer, uri: string, text: string): void {
  notify(server, "textDocument/didOpen", {
    textDocument: { uri, languageId: "rho", version: 1, text },
  });
}

/** The 0-based position of `needle`'s first occurrence at or after `from`. */
function posOf(source: string, needle: string, from = 0): LspPosition {
  const offset = source.indexOf(needle, from);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

describe("position mapping edge cases (UTF-16 semantics)", () => {
  it("clamps a position past the end of a CRLF line, ignoring the \\r", () => {
    const src = "fn f() -> i32 {\r\n  42\r\n}\r\n";
    // Line 1 is "  42" followed by \r\n: the \r must not count as line
    // content, so a huge character clamps to the offset of the \r.
    const offset = positionToOffset(src, { line: 1, character: 500 });
    // The clamp lands on the \r: line content is "  42" and the CR is not
    // addressable content, so the offset is exactly where "42" ends.
    assert.equal(src.slice(offset - 2, offset), "42");
    assert.equal(src[offset], "\r");
    // Exactly at the line end (character 4 = after "42") also lands before \r.
    assert.equal(positionToOffset(src, { line: 1, character: 4 }), src.indexOf("42") + 2);
  });

  it("maps positions in an empty document", () => {
    assert.equal(positionToOffset("", { line: 0, character: 0 }), 0);
    // Any position past the end clamps to 0.
    assert.equal(positionToOffset("", { line: 0, character: 9 }), 0);
    assert.equal(positionToOffset("", { line: 12, character: 0 }), 0);
  });

  it("clamps positions past the last line and past the document end", () => {
    const src = "fn f() -> i32 {\n  0\n}";
    assert.equal(positionToOffset(src, { line: 99, character: 0 }), src.length);
    assert.equal(positionToOffset(src, { line: 2, character: 99 }), src.length);
  });

  it("round-trips a position at each boundary around an astral character", () => {
    // "🙂" is 4 UTF-8 bytes / 2 UTF-16 code units. Both halves of the
    // surrogate pair must resolve to the same source offset: LSP clients
    // address either the lead or the trail unit when clicking the glyph.
    const src = 'fn f() -> i32 {\n  let s = "a🙂b";\n  0\n}';
    const aOffset = src.indexOf("a");
    // JS string indices ARE UTF-16 code units: the emoji occupies two of
    // them (12 and 13), 'b' sits at unit 14.
    const smileOffset = aOffset + 1;
    const bOffset = smileOffset + 2;
    // UTF-16 columns: '"' is 10, 'a' is 11, the emoji occupies 11..12
    // end-exclusive, 'b' is 13.
    assert.equal(positionToOffset(src, { line: 1, character: 11 }), aOffset);
    assert.equal(positionToOffset(src, { line: 1, character: 12 }), smileOffset);
    assert.equal(positionToOffset(src, { line: 1, character: 13 }), smileOffset + 1, "the trail surrogate unit addresses its own string index");
    assert.equal(positionToOffset(src, { line: 1, character: 14 }), bOffset);
    assert.equal(src[bOffset], "b");
    assert.deepEqual(spanToRange(src, { start: smileOffset, end: bOffset }), {
      start: { line: 1, character: 12 },
      end: { line: 1, character: 14 },
    });
  });
});

describe("incremental didChange (range edits)", () => {
  it("applies a range edit at the document start", () => {
    const src = "fn f() -> i32 {\n  0\n}";
    const updated = applyContentChanges(src, [
      { range: { start: { line: 0, character: 3 }, end: { line: 0, character: 4 } }, text: "g" },
    ]);
    assert.equal(updated, "fn g() -> i32 {\n  0\n}");
    const atZero = applyContentChanges("abc", [
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, text: "!" },
    ]);
    assert.equal(atZero, "!bc");
  });

  it("applies a range edit at the document end and a full-line delete", () => {
    const src = "fn f() -> i32 {\n  0\n}";
    const endEdit = applyContentChanges(src, [
      { range: { start: { line: 2, character: 1 }, end: { line: 2, character: 1 } }, text: "// tail" },
    ]);
    assert.equal(endEdit, "fn f() -> i32 {\n  0\n}// tail");
    const lineDelete = applyContentChanges(src, [
      { range: { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }, text: "" },
    ]);
    assert.equal(lineDelete, "fn f() -> i32 {\n}");
  });

  it("keeps UTF-16 semantics when an edit range crosses an astral character", () => {
    const src = 'fn f() -> i32 {\n  let s = "🙂";\n  0\n}';
    // Delete the emoji by addressing its two UTF-16 units (columns 10..12).
    const updated = applyContentChanges(src, [
      { range: { start: { line: 1, character: 11 }, end: { line: 1, character: 13 } }, text: "" },
    ]);
    assert.equal(updated, 'fn f() -> i32 {\n  let s = "";\n  0\n}');
    // Replace it with plain ASCII: the byte count changes, the columns do not.
    const replaced = applyContentChanges(src, [
      { range: { start: { line: 1, character: 11 }, end: { line: 1, character: 13 } }, text: "XY" },
    ]);
    assert.equal(replaced, 'fn f() -> i32 {\n  let s = "XY";\n  0\n}');
  });

  it("republishes diagnostics after an incremental range edit fixes a type error", () => {
    const h = harness();
    const uri = FIXTURE_URI;
    open(h.server, uri, "fn f() -> i32 {\n  let x: i32 = true;\n  x\n}");
    assert.ok((h.lastDiagnostics(uri)?.diagnostics.length ?? 0) > 0);
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [
        { range: { start: { line: 1, character: 15 }, end: { line: 1, character: 19 } }, text: "false" },
      ],
    });
    const after = h.lastDiagnostics(uri)?.diagnostics ?? [];
    assert.equal(after.length, 1, "still a type error, now against bool");
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri, version: 3 },
      contentChanges: [
        { range: { start: { line: 1, character: 15 }, end: { line: 1, character: 20 } }, text: "42" },
      ],
    });
    assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);
  });

  it("didSave with text re-analyzes the saved contents", () => {
    const h = harness();
    const uri = FIXTURE_URI;
    open(h.server, uri, "fn f() -> i32 {\n  0\n}");
    notify(h.server, "textDocument/didSave", {
      textDocument: { uri, version: 2 },
      text: "fn f() -> i32 {\n  let x: i32 = true;\n  x\n}",
    });
    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);
    assert.equal(published.diagnostics.length, 1);
    assert.match(published.diagnostics[0]!.message, /expected 'i32', found 'bool'/);
    // didSave without params or without text is a no-op, not a crash.
    notify(h.server, "textDocument/didSave", {});
    notify(h.server, "textDocument/didSave", { textDocument: { uri } });
  });
});

describe("didChange guards", () => {
  it("a didChange for a never-opened document is ignored, not invented", () => {
    const h = harness();
    const uri = "file:///workspace/ghost.rho";
    // Either shape would have built a document out of nothing: the full-text
    // change by storing itself, the ranged change by applying its edit
    // against a baseText of "".
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri, version: 5 },
      contentChanges: [{ text: "fn main() -> i32 { 0 }" }],
    });
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri, version: 6 },
      contentChanges: [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
          text: "x",
        },
      ],
    });
    assert.equal(
      h.lastDiagnostics(uri),
      undefined,
      "nothing is published for a never-opened document",
    );
    const resp = request(h.server, "textDocument/hover", {
      textDocument: { uri },
      position: { line: 0, character: 0 },
    });
    assert.ok(resp !== undefined && resp.result === null, "the document store never grew an entry");
    // didOpen stays the only door: it still works after the ignored changes.
    open(h.server, uri, "fn f() -> i32 {\n  let x: i32 = true;\n  x\n}");
    assert.equal(h.lastDiagnostics(uri)?.diagnostics.length, 1);
  });

  it("a stale (lower) version is ignored; an equal version is analyzed", () => {
    const h = harness();
    const uri = "file:///workspace/ordering.rho";
    const good = "fn f() -> i32 {\n  0\n}";
    const broken = "fn f() -> i32 {\n  let x: i32 = true;\n  x\n}";
    open(h.server, uri, good);
    const publishCount = () =>
      h.notifications.filter((n) => n.method === "textDocument/publishDiagnostics").length;
    const afterOpen = publishCount();

    // A replayed or out-of-order notification: its version lost to one the
    // server already analyzed, so its edits must not land.
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri, version: 0 },
      contentChanges: [{ text: broken }],
    });
    assert.equal(publishCount(), afterOpen, "the stale change publishes nothing");
    assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, [], "the stored text is still the good one");

    // The same version again is the document moving forward: analyzed.
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri, version: 1 },
      contentChanges: [{ text: broken }],
    });
    assert.equal(publishCount(), afterOpen + 1, "the equal version is analyzed");
    assert.equal(h.lastDiagnostics(uri)?.diagnostics.length, 1, "the broken text now shows its error");
  });

  it("a client that omits the version keeps the old analyze-always behavior", () => {
    const h = harness();
    const uri = "file:///workspace/noversion.rho";
    open(h.server, uri, "fn f() -> i32 {\n  0\n}");
    notify(h.server, "textDocument/didChange", {
      textDocument: { uri },
      contentChanges: [{ text: "fn f() -> i32 {\n  let x: i32 = true;\n  x\n}" }],
    });
    assert.equal(
      h.lastDiagnostics(uri)?.diagnostics.length,
      1,
      "the change is analyzed without a version",
    );
  });
});

describe("hover and definition on never-covered declaration kinds", () => {
  it("hovers a struct field declaration with its resolved layout type", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    const resp = request(h.server, "textDocument/hover", {
      textDocument: { uri: FIXTURE_URI },
      position: posOf(FIXTURE, "x: i32"),
    });
    assert.ok(resp !== undefined && resp.result !== null, "hover on 'x' must resolve");
    const hover = resp.result as Hover;
    assert.match(hover.contents.value, /\(field\) Point\.x: i32/);
  });

  it("hovers a second field declaration and an enum variant declaration", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    assert.deepEqual(h.lastDiagnostics(FIXTURE_URI)?.diagnostics, [], "fixture must parse clean");
    const mutField = request(h.server, "textDocument/hover", {
      textDocument: { uri: FIXTURE_URI },
      position: posOf(FIXTURE, "y: i32"),
    })!.result as Hover;
    assert.match(mutField.contents.value, /\(field\) Point\.y: i32/);

    const variant = request(h.server, "textDocument/hover", {
      textDocument: { uri: FIXTURE_URI },
      position: posOf(FIXTURE, "Red"),
    })!.result as Hover;
    assert.match(variant.contents.value, /Color.Red/);
  });

  it("hovers a fn declaration's own name", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    const resp = request(h.server, "textDocument/hover", {
      textDocument: { uri: FIXTURE_URI },
      position: posOf(FIXTURE, "areaAt"),
    });
    assert.ok(resp !== undefined && resp.result !== null);
    const hover = resp.result as Hover;
    assert.match(hover.contents.value, /fn areaAt\(p: Point\) -> i32/);
  });

  it("returns null for requests with missing params or an unknown document", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    const noParams = request(h.server, "textDocument/hover", undefined);
    assert.ok(noParams !== undefined && noParams.result === null);
    const noPosition = request(h.server, "textDocument/definition", {
      textDocument: { uri: FIXTURE_URI },
    });
    assert.ok(noPosition !== undefined && noPosition.result === null);
    const unknownDoc = request(h.server, "textDocument/hover", {
      textDocument: { uri: "file:///workspace/gone.rho" },
      position: { line: 0, character: 0 },
    });
    assert.ok(unknownDoc !== undefined && unknownDoc.result === null);
  });

  it("goes to definition for a struct name, an enum variant, and a struct-literal field", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    const useStruct =
      FIXTURE + "\n" + "fn use_it() -> i32 {\n  let p = Point { x: 1, y: 2 };\n  let c = Color.Green(3);\n  p.x + p.y + match c { Green(v) => v, Red => 0 }\n}\n";
    const uri2 = "file:///workspace/uses.rho";
    open(h.server, uri2, useStruct);
    // "Point" in the struct literal (its first use after the declaration).
    const defStruct = request(h.server, "textDocument/definition", {
      textDocument: { uri: uri2 },
      position: posOf(useStruct, "Point {", FIXTURE.length),
    });
    assert.ok(defStruct !== undefined && defStruct.result !== null);
    const loc = defStruct.result as LspLocation;
    assert.equal(loc.uri, uri2);
    assert.deepEqual(loc.range.start, { line: 0, character: 7 });

    // "Green" in Color.Green(...) usage.
    const defVariant = request(h.server, "textDocument/definition", {
      textDocument: { uri: uri2 },
      position: posOf(useStruct, "Green(3)"),
    });
    assert.ok(defVariant !== undefined && defVariant.result !== null);
    assert.deepEqual((defVariant.result as LspLocation).range.start, { line: 7, character: 2 });

    // The literal's field name "y".
    const defField = request(h.server, "textDocument/definition", {
      textDocument: { uri: uri2 },
      position: posOf(useStruct, "y: 2"),
    });
    assert.ok(defField !== undefined && defField.result !== null);
    assert.deepEqual((defField.result as LspLocation).range.start, { line: 2, character: 2 });
  });

  it("exposes a stored document via getDocument", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    const doc = (h.server as unknown as { getDocument: (uri: string) => { text: string } | undefined }).getDocument(
      FIXTURE_URI,
    );
    assert.ok(doc !== undefined);
    assert.equal(doc.text, FIXTURE);
    assert.equal(
      (h.server as unknown as { getDocument: (uri: string) => unknown }).getDocument("file:///gone.rho"),
      undefined,
    );
  });
});

describe("completion corners", () => {
  it("defaultStaticCompletions offers the types, the built-in functions and the keywords — never a std-only primitive", () => {
    const items: CompletionItem[] = defaultStaticCompletions();
    assert.ok(items.length >= 20);
    const labels = new Set(items.map((i) => i.label));
    for (const expected of ["Array", "Map", "Set", "print", "println", "readLine", "assert"]) {
      assert.ok(labels.has(expected), `default completions should offer '${expected}'`);
    }
    // The runtime primitives' law: the snake_case primitives resolve only
    // inside the compiler's reserved intrinsic module, so the user-facing
    // completion surface never offers one.
    for (const hidden of ["str_chars", "weak_new"]) {
      assert.ok(!labels.has(hidden), `default completions must not offer the primitive '${hidden}'`);
    }
    for (const item of items) {
      assert.ok(
        item.kind === CompletionItemKind.Class ||
          item.kind === CompletionItemKind.Function ||
          item.kind === CompletionItemKind.Keyword,
        `unexpected completion kind ${item.kind} for '${item.label}'`,
      );
    }
  });

  it("completes a tuple receiver's positional fields mid-edit, types unknown", () => {
    const h = harness();
    // Mid-edit: the binding was just written as a tuple literal, so the
    // labels exist and the element types are not resolved yet.
    const uri = "file:///workspace/tuple.rho";
    open(h.server, uri, "fn f() -> i32 {\n  let t = (1, \"a\", true);\n  t.\n}");
    const resp = request(h.server, "textDocument/completion", {
      textDocument: { uri },
      position: { line: 2, character: 4 },
    });
    assert.ok(resp !== undefined && resp.result !== null);
    const items = (Array.isArray(resp.result) ? resp.result : (resp.result as { items: CompletionItem[] }).items) as CompletionItem[];
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes("0") && labels.includes("1") && labels.includes("2"), JSON.stringify(labels));
    const one = items.find((i) => i.label === "1")!;
    assert.match(one.detail ?? "", /\.1/);
  });
});

describe("transport error events and writer framing", () => {
  it("reports a valid-JSON but non-JSON-RPC message object as INVALID_REQUEST", () => {
    const parser = new ContentLengthParser();
    const body = Buffer.from("[1,2,3]", "utf8");
    const events = parser.push(
      Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii"), body]),
    );
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, "error");
    if (events[0]!.kind === "error") {
      assert.equal(events[0]!.code, JSON_RPC_ERROR_CODES.INVALID_REQUEST);
      assert.match(events[0]!.message, /Invalid JSON-RPC 2.0 message object/);
    }
    // A bare string body is the same refusal.
    const strBody = Buffer.from('"hello"', "utf8");
    const events2 = parser.push(
      Buffer.concat([Buffer.from(`Content-Length: ${strBody.byteLength}\r\n\r\n`, "ascii"), strBody]),
    );
    assert.equal(events2[0]!.kind, "error");
  });

  it("parser.reset() drops a half-buffered message", () => {
    const parser = new ContentLengthParser();
    const msg: JsonRpcMessage = { jsonrpc: "2.0", id: 1, method: "shutdown" };
    const frame = encodeMessage(msg);
    assert.equal(parser.push(frame.subarray(0, 5)).length, 0);
    assert.ok(parser.pendingBytes() > 0);
    parser.reset();
    assert.equal(parser.pendingBytes(), 0);
    // After the reset the earlier bytes are gone; the same frame parses whole.
    const events = parser.push(frame);
    assert.equal(events.length, 1, "the reset dropped the partial header");
  });

  it("a parse error without a callback goes out as an error response with null id; with one, the callback wins", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (c: Buffer) => chunks.push(c));
    const transport = new StdioTransport(input, output);
    const parseErrors: Array<{ code: number; message: string }> = [];
    transport.listen({
      onMessage: () => {},
      onParseError: (code, message) => {
        parseErrors.push({ code, message });
      },
    });
    const bad = Buffer.from("{not-json", "utf8");
    input.write(Buffer.concat([Buffer.from(`Content-Length: ${bad.byteLength}\r\n\r\n`, "ascii"), bad]));
    input.end();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(parseErrors.length, 1);
    assert.equal(parseErrors[0]!.code, JSON_RPC_ERROR_CODES.PARSE_ERROR);
    assert.equal(chunks.length, 0, "the callback suppresses the default error frame");
    transport.close();
  });
});

describe("the message-size guard", () => {
  it("rejects a frame whose Content-Length exceeds the cap, naming both numbers", () => {
    const parser = new ContentLengthParser();
    // The hostile shape from the audit: a legal integer far past the cap.
    const header = Buffer.from("Content-Length: 2000000000\r\n\r\n", "ascii");
    const events = parser.push(header);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, "error");
    if (events[0]!.kind === "error") {
      assert.equal(events[0]!.code, JSON_RPC_ERROR_CODES.PARSE_ERROR);
      assert.equal(
        events[0]!.message,
        `Content-Length 2000000000 exceeds the ${MAX_MESSAGE_BYTES}-byte message limit; the frame is discarded`,
      );
    }
    // Nothing of the claimed body is buffered while it has not arrived.
    assert.equal(parser.pendingBytes(), 0);
  });

  it("buffers nothing while discarding the claimed body, a chunk at a time", () => {
    const parser = new ContentLengthParser();
    parser.push(Buffer.from("Content-Length: 2000000000\r\n\r\n", "ascii"));
    // Push megabytes against a two-gigabyte claim: the parser must stay flat,
    // never accumulate (this is the memory law the guard exists for).
    const junk = Buffer.alloc(1024 * 1024, 0x78);
    for (let i = 0; i < 8; i++) {
      parser.push(junk);
      assert.equal(parser.pendingBytes(), 0, `chunk ${i} must be dropped, not buffered`);
    }
  });

  it("resyncs after discarding an oversized body: the next frame parses", () => {
    const parser = new ContentLengthParser();
    const good: JsonRpcMessage = { jsonrpc: "2.0", id: 1, method: "shutdown" };
    const goodFrame = encodeMessage(good);
    // One cap-sized oversized body flows past whole, then the valid frame.
    const oversizedBody = Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x78);
    const events = parser.push(
      Buffer.concat([
        Buffer.from(`Content-Length: ${oversizedBody.byteLength}\r\n\r\n`, "ascii"),
        oversizedBody,
        goodFrame,
      ]),
    );
    assert.equal(events.length, 2, "one rejection, then the recovered frame");
    assert.equal(events[0]!.kind, "error");
    if (events[0]!.kind === "error") {
      assert.match(events[0]!.message, /exceeds the .*-byte message limit/);
    }
    assert.equal(events[1]!.kind, "message");
    if (events[1]?.kind === "message") {
      assert.deepEqual(events[1].message, good);
    }
    assert.equal(parser.pendingBytes(), 0);
  });

  it("an oversized frame through the transport fires onParseError and the stream keeps delivering", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new StdioTransport(input, output);
    const parseErrors: string[] = [];
    const messages: JsonRpcMessage[] = [];
    transport.listen({
      onMessage: (m) => messages.push(m),
      onParseError: (_code, message) => {
        parseErrors.push(message);
      },
    });
    const good: JsonRpcMessage = { jsonrpc: "2.0", id: 2, method: "shutdown" };
    const oversizedBody = Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x78);
    input.write(Buffer.from(`Content-Length: ${oversizedBody.byteLength}\r\n\r\n`, "ascii"));
    input.write(oversizedBody);
    input.write(encodeMessage(good));
    input.end();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(parseErrors.length, 1, "the oversized frame is rejected once");
    assert.deepEqual(messages, [good], "the connection survives and resyncs");
    transport.close();
  });

  it("a header with no Content-Length is one rejection and the stream continues", () => {
    const parser = new ContentLengthParser();
    const good: JsonRpcMessage = { jsonrpc: "2.0", id: 3, method: "shutdown" };
    const events = parser.push(
      Buffer.concat([
        Buffer.from("X-Greeting: hello\r\n\r\n", "ascii"),
        encodeMessage(good),
      ]),
    );
    assert.equal(events.length, 2);
    assert.equal(events[0]!.kind, "error");
    if (events[0]!.kind === "error") {
      assert.equal(events[0]!.code, JSON_RPC_ERROR_CODES.PARSE_ERROR);
      assert.equal(events[0]!.message, "Missing or invalid Content-Length header");
    }
    assert.equal(events[1]!.kind, "message", "the following frame parses untouched");
    if (events[1]?.kind === "message") {
      assert.deepEqual(events[1].message, good);
    }
  });
});

describe("server parse-error plumbing", () => {
  it("an unparseable frame through the whole server comes back as a JSON-RPC error with null id", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (c: Buffer) => chunks.push(c));
    const server = new LspServer({
      sendNotification: () => {},
      onExit: () => {},
    });
    const transport = new StdioTransport(input, output);
    transport.listen({ onMessage: (m) => server.handleMessage(m) });
    const bad = Buffer.from("{oops", "utf8");
    input.write(Buffer.concat([Buffer.from(`Content-Length: ${bad.byteLength}\r\n\r\n`, "ascii"), bad]));
    input.end();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const text = Buffer.concat(chunks).toString("utf8");
    assert.match(text, /"id":null/);
    assert.match(text, new RegExp(`"code":${JSON_RPC_ERROR_CODES.PARSE_ERROR}`));
    transport.close();
  });
});

// ---------------------------------------------------------------------------
// Negative paths over broken, empty and cross-module documents
// ---------------------------------------------------------------------------

describe("negative paths: empty, broken and unresolved cross-module documents", () => {
  it("documentSymbol answers [] on an empty file, and hover/completion stay alive", () => {
    const h = harness();
    const uri = "file:///workspace/empty.rho";
    open(h.server, uri, "");
    const symbols = request(h.server, "textDocument/documentSymbol", { textDocument: { uri } });
    assert.deepEqual(symbols?.result, [], "an empty file has no symbols, and the request does not error");
    const hover = request(h.server, "textDocument/hover", {
      textDocument: { uri },
      position: { line: 0, character: 0 },
    });
    assert.equal(hover?.result ?? null, null, "hover answers null, not an error");
    const completions = request(h.server, "textDocument/completion", {
      textDocument: { uri },
      position: { line: 0, character: 0 },
    });
    assert.ok(Array.isArray(completions?.result) && (completions!.result as unknown[]).length > 0,
      "completion falls back to the static list on an empty file");
  });

  it("a mid-typing syntax-error document answers every request: diagnostics, completion, hover, symbols", () => {
    const h = harness();
    // The shape of a keystroke in flight: an unbalanced brace, a half-typed
    // receiver. The server must answer each request from the recovered
    // parse, never throw and never error-response.
    const source = ["fn main() -> i32 {", "  let x = {", "  x.toStr", "}"].join("\n");
    const uri = "file:///workspace/midtyping.rho";
    open(h.server, uri, source);
    const diags = h.lastDiagnostics(uri)?.diagnostics ?? [];
    assert.ok(diags.length >= 1, "the broken document publishes its diagnostics");
    const at = { line: 2, character: 8 };
    const completions = request(h.server, "textDocument/completion", { textDocument: { uri }, position: at });
    assert.ok(Array.isArray(completions?.result), "completion answers over the broken parse");
    assert.equal(completions?.error, undefined);
    const hover = request(h.server, "textDocument/hover", { textDocument: { uri }, position: at });
    assert.equal(hover?.error, undefined, "hover answers without an error response");
    const symbols = request(h.server, "textDocument/documentSymbol", { textDocument: { uri } });
    assert.deepEqual(
      (symbols?.result as Array<{ name: string }>).map((s) => s.name),
      ["main"],
      "the outline recovers the declaration the parser kept",
    );
  });

  it("definition on an unresolvable qualified member answers null; the qualifier still resolves", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-crossneg-"));
    try {
      writeFileSync(join(dir, "vec.rho"), "pub fn make() -> i32 { 1 }\n");
      const main = 'import "vec";\nfn main() -> i32 {\n  vec.mak() + vec.make()\n}\n';
      const uri = pathToFileURL(join(dir, "main.rho")).href;
      writeFileSync(join(dir, "main.rho"), main);
      const h = harness();
      open(h.server, uri, main);

      const line = main.split("\n")[2]!;
      const missing = request(h.server, "textDocument/definition", {
        textDocument: { uri },
        position: { line: 2, character: line.indexOf("mak") + 1 },
      });
      assert.equal(missing?.result ?? null, null, "the missing member resolves to nothing");
      assert.equal(missing?.error, undefined);

      const qualifier = request(h.server, "textDocument/definition", {
        textDocument: { uri },
        position: { line: 2, character: line.indexOf("vec") + 1 },
      });
      const loc = qualifier?.result as LspLocation | null;
      assert.ok(loc, "the qualifier itself still resolves across the module boundary");
      assert.equal(loc!.uri, pathToFileURL(join(dir, "vec.rho")).href);
      assert.equal(loc!.range.start.line, 0);

      // The typo publishes its own diagnostic, so the null definition is
      // never the editor's only signal.
      const diags = h.lastDiagnostics(uri)?.diagnostics ?? [];
      assert.ok(
        diags.some((d) => d.message.includes("undefined function 'vec.mak'")),
        `the typo is diagnosed: ${JSON.stringify(diags.map((d) => d.message))}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the ambiguous import publishes E0202 on the import line, naming both candidates", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-amb-"));
    try {
      // A sibling geom/vec.rho AND a dependency root that answers the same
      // path: the ambiguity the compiler refuses, surfaced in the editor.
      // The dependency spells `source = "."` so its package root is its
      // source root — the same graph the build walks (the default-src law
      // would route the dependency under vendor/geom/src, absent here, and
      // the import would not be ambiguous in the build either).
      mkdirSync(join(dir, "src", "geom"), { recursive: true });
      mkdirSync(join(dir, "vendor", "geom"), { recursive: true });
      writeFileSync(
        join(dir, "vendor", "geom", "rho.toml"),
        '[package]\nname = "geom"\nversion = "0.1.0"\nentry = "vec.rho"\nsource = "."\n',
      );
      const unit = "pub struct Point { x: i32, y: i32 }\npub fn sum(p: Point) -> i32 { 0 }\n";
      writeFileSync(join(dir, "vendor", "geom", "vec.rho"), unit);
      writeFileSync(join(dir, "src", "geom", "vec.rho"), unit);
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\ngeom = "vendor/geom"\n',
      );
      const main = 'import "geom/vec";\nfn main() -> i32 { 0 }\n';
      const uri = pathToFileURL(join(dir, "src", "main.rho")).href;
      writeFileSync(join(dir, "src", "main.rho"), main);
      const h = harness();
      open(h.server, uri, main);

      const published = h.lastDiagnostics(uri);
      assert.ok(published !== undefined);
      const hit = published!.diagnostics.find((d) => d.code === "E0202");
      assert.ok(hit, `an E0202 is published, got: ${JSON.stringify(published!.diagnostics.map((d) => d.code))}`);
      // The range sits exactly on the import's string literal, line 0.
      assert.equal(hit!.range.start.line, 0);
      assert.equal(hit!.range.start.character, 0);
      assert.equal(hit!.range.end.character, 'import "geom/vec";'.length);
      assert.match(hit!.message, /import 'geom\/vec' is ambiguous/);
      assert.match(hit!.message, /resolves to both/);
      assert.match(hit!.message, /a module binding must resolve to exactly one module/);
      assert.equal(hit!.severity, DiagnosticSeverity.Error);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an undeclared route import publishes E0201 with the manifest cure, and completion stays alive", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-undeclared-"));
    try {
      // A project whose manifest declares no dependencies: the routed
      // import has nothing to answer it, and the diagnostic is not the bare
      // unresolved-import shape — it names the [dependencies] entry and the
      // install step, the same text the build prints.
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
      const main = 'import "geom/vec";\n\nfn main() -> i32 { 0 }\n';
      const uri = pathToFileURL(join(dir, "src", "main.rho")).href;
      writeFileSync(join(dir, "src", "main.rho"), main);
      const h = harness();
      open(h.server, uri, main);

      const published = h.lastDiagnostics(uri);
      assert.ok(published !== undefined);
      const hit = published!.diagnostics.find((d) => d.code === "E0201");
      assert.ok(hit, `an E0201 is published, got: ${JSON.stringify(published!.diagnostics.map((d) => d.code))}`);
      assert.equal(
        hit!.message,
        "cannot resolve import 'geom/vec'; tried 'geom/vec.rho', 'geom/vec/mod.rho': imports resolve against the importing file's directory; 'geom/...' routes only through [dependencies] — run 'rho add <package>' to declare 'geom' and install the npm package that ships it (rho never guesses the package from node_modules), or add the entry by hand: 'geom = { version = \"...\" }' (an npm package, then run 'npm install geom') or 'geom = \"vendor/geom\"' (a local path)",
        "the refusal spells the candidate law and the routed cure",
      );
      assert.equal(hit!.severity, DiagnosticSeverity.Error);
      assert.equal(hit!.range.start.line, 0);

      // The editor stays alive over the broken import: completion answers
      // the fallback list, never an error response — the cure is the
      // manifest entry, not a completion.
      const completions = request(h.server, "textDocument/completion", {
        textDocument: { uri },
        position: { line: 2, character: 20 },
      });
      assert.equal(completions?.error, undefined, "completion answers without an error response");
      assert.ok(Array.isArray(completions?.result), "completion returns a list");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("session lifecycle edges", () => {
  it("exit answers 1 before a shutdown request and 0 after one", () => {
    // The exit code is the host's process status: a clean session says
    // goodbye with 0 only after the client asked for shutdown, and an
    // exit without one is the protocol's error door — the law every
    // editor host reads.
    const codes: number[] = [];
    const bare = new LspServer({
      sendNotification: () => {},
      onExit: (code) => {
        codes.push(code);
      },
    });
    notify(bare, "exit", undefined);
    assert.deepEqual(codes, [1], "exit without shutdown is the error exit");

    const polite = new LspServer({
      sendNotification: () => {},
      onExit: (code) => {
        codes.push(code);
      },
    });
    const shutdown = request(polite, "shutdown");
    assert.equal(shutdown?.result, null, "shutdown answers null");
    notify(polite, "exit", undefined);
    assert.deepEqual(codes, [1, 0], "the shutdown request flips the exit code to 0");
  });

  it("the cancelled-id set is bounded: ancient ids fall out, recent ones still cancel", () => {
    const h = harness();
    open(h.server, FIXTURE_URI, FIXTURE);
    // A client gone haywire: 300 cancels for ids that never existed. The
    // set's bound evicts the oldest, so id 1 is forgotten by the time its
    // request arrives while id 300 still cancels it.
    for (let id = 1; id <= 300; id++) notify(h.server, "$/cancelRequest", { id });
    const hoverFor = (id: number): JsonRpcResponse | undefined => {
      const msg: JsonRpcMessage = {
        jsonrpc: "2.0" as const,
        id,
        method: "textDocument/hover",
        params: { textDocument: { uri: FIXTURE_URI }, position: posOf(FIXTURE, "areaAt") },
      };
      return h.server.handleMessage(msg);
    };
    const evicted = hoverFor(1);
    assert.equal(evicted?.error, undefined, "an evicted cancel answers its request, not the cancellation");
    assert.ok(evicted?.result, "the request runs for real: hover answers Point's declaration");
    const held = hoverFor(300);
    assert.equal(
      held?.error?.code,
      JSON_RPC_ERROR_CODES.REQUEST_CANCELLED,
      "a cancel still held by the bound cancels the request",
    );
    // Malformed cancel notifications are swallowed: a notification has no
    // channel to error on and no id to remember.
    notify(h.server, "$/cancelRequest", undefined);
    notify(h.server, "$/cancelRequest", {});
    const next = hoverFor(300);
    assert.equal(next?.error, undefined, "the answered id left the set: the same id runs again");
  });
});
