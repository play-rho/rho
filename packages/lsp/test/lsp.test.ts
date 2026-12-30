import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VERSION, check, checkProject, formatResult } from "@play-rho/compiler";
import {
  CompletionItemKind,
  DiagnosticSeverity,
  DocumentHighlightKind,
  LspServer,
  MessageType,
  RHO_BUILTIN_CONSTRUCTORS,
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_TYPES,
  RHO_KEYWORDS,
  SymbolKind,
  positionToOffset,
  spanToRange,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
  type InitializeResult,
  type LspDiagnostic,
  type LspLocation,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type LogMessageParams,
  type PrepareRenameResult,
  type PublishDiagnosticsParams,
  type WorkspaceEdit,
  type WorkspaceSymbolInfo,
} from "../src/handlers.js";
import {
  ContentLengthParser,
  JSON_RPC_ERROR_CODES,
  encodeMessage,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "../src/transport.js";
import { serverInfo, startStdioServer } from "../src/server.js";

interface TestHarness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  exitCodes: number[];
  request: (method: string, params?: unknown) => JsonRpcResponse;
  notify: (method: string, params?: unknown) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(): TestHarness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  const exitCodes: number[] = [];
  let nextId = 1;

  const server = new LspServer({
    sendNotification: (method, params) => {
      notifications.push({ method, params });
    },
    onExit: (code) => {
      exitCodes.push(code);
    },
  });

  return {
    server,
    notifications,
    exitCodes,
    request(method: string, params?: unknown): JsonRpcResponse {
      const msg: JsonRpcMessage =
        params !== undefined
          ? { jsonrpc: "2.0", id: nextId++, method, params }
          : { jsonrpc: "2.0", id: nextId++, method };
      const resp = server.handleMessage(msg);
      assert.ok(resp !== undefined, `Expected response for request ${method}`);
      return resp;
    },
    notify(method: string, params?: unknown): void {
      const msg: JsonRpcNotification =
        params !== undefined
          ? { jsonrpc: "2.0", method, params }
          : { jsonrpc: "2.0", method };
      const resp = server.handleMessage(msg);
      assert.equal(resp, undefined);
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

/** The 0-based position of `needle`'s first occurrence at or after `from`. */
function positionOf(source: string, needle: string, from?: string): LspPosition {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const SAMPLE_URI = "file:///workspace/sample.rho";
const SAMPLE_SOURCE = [
  "struct Point {",
  "  x: i32,",
  "  y: i32,",
  "}",
  "",
  "enum Color {",
  "  Red,",
  "  Green,",
  "  Rgb(i32),",
  "}",
  "",
  "fn add(a: i32, b: i32) -> i32 {",
  "  let sum = a + b;",
  "  sum",
  "}",
  "",
  "fn main() -> i32 {",
  "  let p = Point { x: 10, y: 20 };",
  "  let c = Color.Red;",
  "  let total = add(p.x, p.y);",
  "  let res = match c {",
  "    Color.Red => total,",
  "    Color.Green => 0,",
  "    Color.Rgb(v) => v,",
  "  };",
  "  res",
  "}",
].join("\n");

describe("JSON-RPC 2.0 Content-Length transport", () => {
  it("encodes and parses a single JSON-RPC message", () => {
    const parser = new ContentLengthParser();
    const request: JsonRpcMessage = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { processId: null },
    };

    const frame = encodeMessage(request);
    assert.ok(frame.toString("ascii").startsWith("Content-Length: "));

    const events = parser.push(frame);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.kind, "message");
    if (events[0]?.kind === "message") {
      assert.deepEqual(events[0].message, request);
    }
    assert.equal(parser.pendingBytes(), 0);
  });

  it("handles chunked headers, split bodies, and multiple messages in one chunk", () => {
    const parser = new ContentLengthParser();
    const m1: JsonRpcMessage = { jsonrpc: "2.0", id: 1, method: "shutdown" };
    const m2: JsonRpcMessage = { jsonrpc: "2.0", method: "exit" };
    const combined = Buffer.concat([encodeMessage(m1), encodeMessage(m2)]);

    // Feed 3 bytes at a time to test arbitrary framing boundaries.
    const received: JsonRpcMessage[] = [];
    for (let i = 0; i < combined.byteLength; i += 3) {
      const slice = combined.subarray(i, Math.min(i + 3, combined.byteLength));
      for (const ev of parser.push(slice)) {
        assert.equal(ev.kind, "message");
        if (ev.kind === "message") received.push(ev.message);
      }
    }

    assert.deepEqual(received, [m1, m2]);
    assert.equal(parser.pendingBytes(), 0);
  });

  it("uses UTF-8 byte lengths for multi-byte characters and parses extra headers", () => {
    const parser = new ContentLengthParser();
    const msg: JsonRpcMessage = {
      jsonrpc: "2.0",
      id: "utf8-1",
      method: "textDocument/didOpen",
      params: { text: "// rho \u03c1 \u4e2d\u6587 \ud83d\ude80" },
    };
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    // Verify byte length differs from string character length.
    assert.ok(body.byteLength > JSON.stringify(msg).length);

    const raw = Buffer.concat([
      Buffer.from(
        `content-type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: ${body.byteLength}\r\n\r\n`,
        "ascii",
      ),
      body,
    ]);

    // Split right in the middle of a multi-byte UTF-8 sequence.
    const mid = raw.byteLength - 5;
    assert.equal(parser.push(raw.subarray(0, mid)).length, 0);
    const events = parser.push(raw.subarray(mid));
    assert.equal(events.length, 1);
    assert.equal(events[0]?.kind, "message");
    if (events[0]?.kind === "message") {
      assert.deepEqual(events[0].message, msg);
    }
  });

  it("recovers from malformed headers and invalid JSON", () => {
    const parser = new ContentLengthParser();
    const badHeader = Buffer.from("X-Unknown: 123\r\n\r\n", "ascii");
    const badJsonBody = Buffer.from("{not-json", "utf8");
    const badJsonFrame = Buffer.concat([
      Buffer.from(`Content-Length: ${badJsonBody.byteLength}\r\n\r\n`, "ascii"),
      badJsonBody,
    ]);
    const goodMsg: JsonRpcMessage = { jsonrpc: "2.0", id: 9, method: "shutdown" };
    const goodFrame = encodeMessage(goodMsg);

    const events = parser.push(Buffer.concat([badHeader, badJsonFrame, goodFrame]));
    assert.equal(events.length, 3);
    assert.equal(events[0]?.kind, "error");
    assert.equal(events[1]?.kind, "error");
    if (events[1]?.kind === "error") {
      assert.equal(events[1].code, JSON_RPC_ERROR_CODES.PARSE_ERROR);
    }
    assert.equal(events[2]?.kind, "message");
    if (events[2]?.kind === "message") {
      assert.deepEqual(events[2].message, goodMsg);
    }
  });
});

describe("LSP lifecycle and stdio wiring", () => {
  it("reports server info and required capabilities on initialize", () => {
    assert.deepEqual(serverInfo(), { name: "@play-rho/lsp", version: VERSION });

    const h = createHarness();
    const resp = h.request("initialize", { processId: null, rootUri: null, capabilities: {} });
    assert.equal(resp.error, undefined);

    const result = resp.result as InitializeResult;
    assert.equal(result.capabilities.textDocumentSync, 1);
    assert.equal(result.capabilities.hoverProvider, true);
    assert.equal(result.capabilities.definitionProvider, true);
    assert.deepEqual(result.capabilities.completionProvider, {
      triggerCharacters: [".", ":"],
    });
    assert.equal(result.capabilities.documentSymbolProvider, true);
    assert.equal(result.capabilities.documentHighlightProvider, true);
    assert.deepEqual(result.capabilities.renameProvider, { prepareProvider: true });
    assert.equal(result.capabilities.referencesProvider, true);
    assert.equal(result.capabilities.documentFormattingProvider, true);
    assert.deepEqual(result.serverInfo, { name: "@play-rho/lsp", version: VERSION });

    h.notify("initialized", {});

    const shutdownResp = h.request("shutdown", null);
    assert.equal(shutdownResp.result, null);
    h.notify("exit");
    assert.deepEqual(h.exitCodes, [0]);
  });

  it("exits with code 1 if exit is received before shutdown and returns METHOD_NOT_FOUND for unknown requests", () => {
    const h = createHarness();
    const unknown = h.request("workspace/doesNotExist", {});
    assert.ok(unknown.error !== undefined);
    assert.equal(unknown.error.code, JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND);

    h.notify("exit");
    assert.deepEqual(h.exitCodes, [1]);
  });

  it("processes framed requests end-to-end through startStdioServer streams", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const outParser = new ContentLengthParser();
    const received: JsonRpcMessage[] = [];
    let exitCode: number | undefined;

    output.on("data", (chunk: Buffer) => {
      for (const ev of outParser.push(chunk)) {
        if (ev.kind === "message") received.push(ev.message);
      }
    });

    // Framing and crash survival are the subject here, and both are pinned
    // in the inline mode's exact output ordering; the worker mode's
    // asynchrony has its own end-to-end suite.
    const running = startStdioServer(input, output, (code) => {
      exitCode = code;
    }, { workerAnalysis: false });

    input.write(
      encodeMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { processId: null, rootUri: null, capabilities: {} },
      }),
    );
    input.write(encodeMessage({ jsonrpc: "2.0", method: "initialized", params: {} }));
    input.write(
      encodeMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: {
            uri: SAMPLE_URI,
            languageId: "rho",
            version: 1,
            text: SAMPLE_SOURCE,
          },
        },
      }),
    );
    input.write(encodeMessage({ jsonrpc: "2.0", id: 2, method: "shutdown" }));
    input.write(encodeMessage({ jsonrpc: "2.0", method: "exit" }));

    await new Promise((resolve) => setTimeout(resolve, 20));
    running.stop();

    assert.equal(exitCode, 0);
    // The stdio host wires the server-to-client request channel, so the
    // configuration pull goes out once `initialized` confirms the handshake
    // — a request, not a notification, followed by the inline hatch's own
    // announcement (this server pinned workerAnalysis: false, so the
    // session names its synchronous mode) and the degrade laws' two
    // initialized announcements (the startup self-check's identity log and
    // the degraded latch's healthy state) ahead of the diagnostics publish.
    assert.equal(received.length, 7);
    const initResp = received[0] as JsonRpcResponse;
    assert.equal(initResp.id, 1);
    assert.equal((initResp.result as InitializeResult).capabilities.hoverProvider, true);

    const configPull = received[1] as JsonRpcRequest;
    assert.equal(configPull.method, "workspace/configuration");
    assert.deepEqual(
      (configPull.params as { items: Array<{ section: string }> }).items,
      [{ section: "rho" }],
    );

    const inlineAnnouncement = received[2] as JsonRpcNotification;
    assert.equal(inlineAnnouncement.method, "window/logMessage");
    assert.match((inlineAnnouncement.params as LogMessageParams).message, /runs INLINE on the server thread/);
    assert.match((inlineAnnouncement.params as LogMessageParams).message, /RHO_LSP_INLINE|workerAnalysis/);

    const identityLog = received[3] as JsonRpcNotification;
    assert.equal(identityLog.method, "window/logMessage");
    assert.match((identityLog.params as LogMessageParams).message, /compiler identity/);

    const degradedAnnouncement = received[4] as JsonRpcNotification;
    assert.equal(degradedAnnouncement.method, "rho/degradedState");
    assert.deepEqual(degradedAnnouncement.params, { degraded: false, failures: 0 });

    const diagNotif = received[5] as JsonRpcNotification;
    assert.equal(diagNotif.method, "textDocument/publishDiagnostics");
    assert.deepEqual((diagNotif.params as PublishDiagnosticsParams).diagnostics, []);

    const shutdownResp = received[6] as JsonRpcResponse;
    assert.equal(shutdownResp.id, 2);
    assert.equal(shutdownResp.result, null);
  });

  it("runs as a standalone stdio process and exits cleanly with code 0", async () => {
    const serverPath = fileURLToPath(new URL("../src/server.js", import.meta.url));
    const child = spawn(process.execPath, [serverPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const parser = new ContentLengthParser();
    const responses: JsonRpcMessage[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      for (const ev of parser.push(chunk)) {
        if (ev.kind === "message") responses.push(ev.message);
      }
    });

    child.stdin.write(
      encodeMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { processId: process.pid, rootUri: null, capabilities: {} },
      }),
    );
    child.stdin.write(encodeMessage({ jsonrpc: "2.0", id: 2, method: "shutdown" }));
    child.stdin.write(encodeMessage({ jsonrpc: "2.0", method: "exit" }));
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code));
    });

    assert.equal(exitCode, 0);
    assert.equal(responses.length, 2);
    assert.equal((responses[0] as JsonRpcResponse).id, 1);
    assert.equal((responses[1] as JsonRpcResponse).id, 2);
    assert.equal((responses[1] as JsonRpcResponse).result, null);
  });

  it("reassembles a Content-Length header delivered in fragmented writes and answers", async () => {
    // The wire owes the session nothing about write boundaries: a client
    // may split a frame anywhere — mid-header text included — and the
    // stdio host must buffer until the frame completes. The initialize
    // frame below goes out in pieces that cut inside the header's own
    // spelling, and the server must still answer it.
    const input = new PassThrough();
    const output = new PassThrough();
    const outParser = new ContentLengthParser();
    const received: JsonRpcMessage[] = [];
    let exitCode: number | undefined;

    output.on("data", (chunk: Buffer) => {
      for (const ev of outParser.push(chunk)) {
        if (ev.kind === "message") received.push(ev.message);
      }
    });

    const running = startStdioServer(input, output, (code) => {
      exitCode = code;
    }, { workerAnalysis: false });

    const frame = encodeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { processId: null, rootUri: null, capabilities: {} },
    });
    // Fragment inside the header text itself: `Content-L` | `ength:` |
    // ` N\r` | `\n\r` | `\n` | the body's halves.
    const headerEnd = frame.indexOf("\r\n\r\n") + 4;
    const body = frame.subarray(headerEnd);
    const colon = frame.indexOf(":");
    input.write(frame.subarray(0, colon - 5));
    input.write(frame.subarray(colon - 5, colon + 1));
    input.write(frame.subarray(colon + 1, headerEnd - 3));
    input.write(frame.subarray(headerEnd - 3, headerEnd - 1));
    input.write(frame.subarray(headerEnd - 1, headerEnd));
    input.write(body.subarray(0, body.byteLength >> 1));
    input.write(body.subarray(body.byteLength >> 1));

    input.write(encodeMessage({ jsonrpc: "2.0", id: 2, method: "shutdown" }));
    input.write(encodeMessage({ jsonrpc: "2.0", method: "exit" }));
    input.end();

    await new Promise((resolve) => setTimeout(resolve, 20));
    running.stop();

    assert.equal(exitCode, 0);
    assert.equal(received.length, 2, "the fragmented frame produced exactly its one response");
    const initResp = received[0] as JsonRpcResponse;
    assert.equal(initResp.id, 1);
    assert.equal(initResp.error, undefined);
    assert.equal((initResp.result as InitializeResult).capabilities.hoverProvider, true);
    const shutdownResp = received[1] as JsonRpcResponse;
    assert.equal(shutdownResp.id, 2);
    assert.equal(shutdownResp.result, null);
  });
});

describe("LSP diagnostics (didOpen / didChange / didClose)", () => {
  it("publishes empty diagnostics for valid rho source", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });

    const published = h.lastDiagnostics(SAMPLE_URI);
    assert.ok(published !== undefined);
    assert.equal(published.uri, SAMPLE_URI);
    assert.deepEqual(published.diagnostics, []);
  });

  it("publishes the naming lint as a warning with its code", () => {
    const h = createHarness();
    const uri = "file:///workspace/snake.rho";
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "rho",
        version: 1,
        text: "fn text_sub(s: string) -> i32 {\n  return s.len();\n}\n\nfn main() -> i32 {\n  text_sub(\"ab\");\n  0\n}\n",
      },
    });

    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);
    const diag = published.diagnostics.find((d) => d.code === "W0201");
    assert.ok(diag !== undefined, `expected a W0201 in: ${JSON.stringify(published.diagnostics)}`);
    assert.equal(diag.severity, DiagnosticSeverity.Warning);
    assert.equal(diag.source, "rho");
    assert.match(diag.message, /'text_sub' carries an underscore/);
    assert.match(diag.message, /spec\/style\.md's naming laws/);
    assert.equal(diag.range.start.line, 0);
    assert.equal(diag.range.start.character, 3);
  });

  it("publishes accurate 0-based diagnostics for type errors and clears on fix/close", () => {
    const h = createHarness();
    const brokenUri = "file:///workspace/broken.rho";
    const brokenSource = [
      "fn bad() -> i32 {",
      "  let x: i32 = true;",
      "  x",
      "}",
    ].join("\n");

    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: brokenUri,
        languageId: "rho",
        version: 1,
        text: brokenSource,
      },
    });

    const published = h.lastDiagnostics(brokenUri);
    assert.ok(published !== undefined);
    assert.ok(published.diagnostics.length > 0);

    const first = published.diagnostics[0]!;
    assert.equal(first.severity, DiagnosticSeverity.Error);
    assert.equal(first.source, "rho");
    // Line 1 (0-based) is `  let x: i32 = true;`, where `true` starts at col 15 and ends at col 19.
    assert.equal(first.range.start.line, 1);
    assert.equal(first.range.start.character, 15);
    assert.equal(first.range.end.line, 1);
    assert.equal(first.range.end.character, 19);

    // Fix the error via didChange -> diagnostics clear.
    const fixedSource = [
      "fn bad() -> i32 {",
      "  let x: i32 = 42;",
      "  x",
      "}",
    ].join("\n");

    h.notify("textDocument/didChange", {
      textDocument: { uri: brokenUri, version: 2 },
      contentChanges: [{ text: fixedSource }],
    });

    const afterFix = h.lastDiagnostics(brokenUri);
    assert.ok(afterFix !== undefined);
    assert.deepEqual(afterFix.diagnostics, []);

    // Re-introduce error then close -> didClose clears diagnostics.
    h.notify("textDocument/didChange", {
      textDocument: { uri: brokenUri, version: 3 },
      contentChanges: [{ text: brokenSource }],
    });
    assert.ok((h.lastDiagnostics(brokenUri)?.diagnostics.length ?? 0) > 0);

    h.notify("textDocument/didClose", {
      textDocument: { uri: brokenUri },
    });
    assert.deepEqual(h.lastDiagnostics(brokenUri)?.diagnostics, []);
  });

  it("publishes each diagnostic's family code end-to-end", () => {
    // The checker's codes ride through analysis -> diagnosticToLsp untouched:
    // a non-exhaustive match is E0215 (the match & patterns family) and a
    // bad call arity is E0224 (calls & overloads), so editors can filter or
    // theme by family without re-parsing messages.
    const h = createHarness();
    const uri = "file:///workspace/coded.rho";
    const source = [
      "enum E { A, B }",
      "fn pick(e: E) -> i32 {",
      "  match e {",
      "    E.A => 1,",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  pick()",
      "}",
    ].join("\n");

    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);
    const codes = published.diagnostics.map((d) => d.code).sort();
    assert.ok(codes.includes("E0215"), `expected an E0215 (non-exhaustive match), got ${JSON.stringify(published.diagnostics.map((d) => [d.code, d.message]))}`);
    assert.ok(codes.includes("E0224"), `expected an E0224 (call arity), got ${JSON.stringify(published.diagnostics.map((d) => [d.code, d.message]))}`);
    for (const d of published.diagnostics) {
      assert.equal(d.source, "rho");
      assert.match(String(d.code ?? ""), /^[EW]\d{4}$/);
    }
  });

  it("maps the checker's notes to relatedInformation and help to the message footer", () => {
    // The root-cause note (the annotation a mismatch came from) rides the
    // publish as relatedInformation over the diagnostic's own file, and a
    // parser refusal's help joins the message as a `help:` footer — both
    // structured fields the compiler attaches, mapped by diagnosticToLsp.
    const h = createHarness();
    const uri = "file:///workspace/noted.rho";
    // The reserved word's pin carries a help field: 'derive' still refuses
    // with the named fix ('await' is a keyword).
    const source = 'fn main() -> i32 { let derive = 1; let x: i32 = "s"; 0 }';
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });
    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);

    const mismatch = published.diagnostics.find((d) => d.message.includes("initializing 'x'"));
    assert.ok(mismatch !== undefined, JSON.stringify(published.diagnostics.map((d) => d.message)));
    assert.equal(mismatch.relatedInformation?.length, 1, JSON.stringify(mismatch));
    const note = mismatch.relatedInformation![0]!;
    assert.equal(note.message, "expected 'i32' because of this annotation");
    assert.equal(note.location.uri, uri);
    assert.deepEqual(note.location.range, { start: { line: 0, character: 42 }, end: { line: 0, character: 45 } });

    const reserved = published.diagnostics.find((d) => d.message.startsWith("'derive' is a reserved word"));
    assert.ok(reserved !== undefined, JSON.stringify(published.diagnostics.map((d) => d.message)));
    assert.match(reserved.message, /\n\nhelp: /);
  });

  it("publishes the structured quick-fix payload as the diagnostic's data", () => {
    // The rename family travels as data beside the human did-you-mean
    // clause: a code action matches on `data`, never on parsed message text.
    const h = createHarness();
    const uri = "file:///workspace/typo-data.rho";
    const source = ["fn main() -> i32 {", "  let count = 0;", "  coutn", "}", ""].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });
    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);
    const typo = published.diagnostics.find((d) => d.message.includes("undefined variable 'coutn'"));
    assert.ok(typo !== undefined, JSON.stringify(published.diagnostics.map((d) => d.message)));
    assert.equal(typo.data?.fix, "rename");
    assert.equal(typo.data?.name, "coutn");
    assert.equal(typo.data?.suggested, "count");
  });

  it("converts spans and positions accurately across lines", () => {
    const src = "fn f() -> i32 {\n  let abc = 1;\n  abc\n}";
    const abcOffset = src.indexOf("abc");
    const range = spanToRange(src, { start: abcOffset, end: abcOffset + 3 });
    assert.deepEqual(range, {
      start: { line: 1, character: 6 },
      end: { line: 1, character: 9 },
    });
    assert.equal(positionToOffset(src, { line: 1, character: 6 }), abcOffset);
  });

  it("counts positions in UTF-16 code units across an astral character", () => {
    // LSP positions are UTF-16 code-unit offsets: an astral character (a
    // surrogate pair, two JS string indices) must advance `character` by 2
    // and round-trip through positionToOffset. A code-point-counting
    // regression would shift every position after the emoji by one.
    const src = 'fn f() -> i32 {\n  let s = "\u{1F642}";\n  let abc = 1;\n  abc\n}';
    const abcOffset = src.indexOf("abc");
    const range = spanToRange(src, { start: abcOffset, end: abcOffset + 3 });
    assert.deepEqual(range, {
      start: { line: 2, character: 6 },
      end: { line: 2, character: 9 },
    });
    assert.equal(positionToOffset(src, { line: 2, character: 6 }), abcOffset);
    // The emoji line itself: the closing quote after the emoji sits at
    // code-unit column 13, which a code-point count would call 12.
    const quoteOffset = src.indexOf('"', src.indexOf("\u{1F642}"));
    assert.deepEqual(spanToRange(src, { start: quoteOffset, end: quoteOffset + 1 }), {
      start: { line: 1, character: 13 },
      end: { line: 1, character: 14 },
    });
  });

  it("reports a diagnostic at the right range after an astral character", () => {
    const h = createHarness();
    const uri = "file:///workspace/astral.rho";
    const source = 'fn f() -> i32 {\n  let s = "\u{1F642}";\n  let x: i32 = true;\n  x\n}';
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });
    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);
    const hit = published.diagnostics.find((d) => d.message.includes("expected 'i32', found 'bool'"));
    assert.ok(hit !== undefined, JSON.stringify(published.diagnostics.map((d) => d.message)));
    // Line 2 is `  let x: i32 = true;` — the value `true` spans UTF-16
    // columns 15..19, unaffected by the earlier line's surrogate pair.
    assert.equal(hit.range.start.line, 2);
    assert.equal(hit.range.start.character, 15);
    assert.equal(hit.range.end.character, 19);
  });

  it("publishes no diagnostics for a BOM'd or CRLF file", () => {
    // Editors hand the server the bytes they read: a UTF-8 BOM and CRLF line
    // endings must behave exactly like a plain LF file.
    const h = createHarness();
    const bomUri = "file:///workspace/bom.rho";
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: bomUri,
        languageId: "rho",
        version: 1,
        text: "﻿fn main() -> i32 {\r\n  0\r\n}\r\n",
      },
    });
    const published = h.lastDiagnostics(bomUri);
    assert.ok(published !== undefined);
    assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));
  });
});

describe("LSP fixed arrays", () => {
  const FIXARR_SOURCE = [
    "fn sum(a: [i32; 3]) -> i32 {",
    "  a[0] + a[1] + a[2]",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a: [i32; 3] = [1, 2, 3];",
    "  let g: [[i32; 2]; 2] = [[1, 2], [3, 4]];",
    "  let mut t = sum(a);",
    "  for v in a {",
    "    t += v;",
    "  }",
    "  let s = g;",
    "  let h = a.",
  ].join("\n");

  it("hover shows the written '[T; N]' spelling on uses", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: FIXARR_SOURCE },
    });
    // Hover on the use of `a` as the call argument at line 7
    // (`  let mut t = sum(a);`), char 15.
    const localHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 7, character: 15 },
    }).result as Hover | null;
    assert.ok(localHover !== null);
    assert.match(localHover.contents.value, /\[i32; 3\]/);
    // Hover on the loop variable `v` at line 9 (`    t += v;`), char 9: the
    // element type prints.
    const vHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 9, character: 9 },
    }).result as Hover | null;
    assert.ok(vHover !== null);
    assert.match(vHover.contents.value, /i32/);
    // Hover on the use of `g` at line 11 (`  let s = g;`), char 10: the
    // nested array prints `[[i32; 2]; 2]`.
    const nestedHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 11, character: 10 },
    }).result as Hover | null;
    assert.ok(nestedHover !== null);
    assert.match(nestedHover.contents.value, /\[\[i32; 2\]; 2\]/);
    // Hover on the parameter `a` at line 0, char 7: the signature prints the
    // type as written.
    const paramHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 0, character: 7 },
    }).result as Hover | null;
    assert.ok(paramHover !== null);
    assert.match(paramHover.contents.value, /\[i32; 3\]/);
  });

  it("the method completion on a fixed array offers exactly toArray", () => {
    // The mid-edit document ends on `let h = a.` — the token-slot scan
    // answers while the program does not parse.
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: FIXARR_SOURCE },
    });
    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 12, character: 12 },
    }).result as CompletionItem[];
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("toArray"), JSON.stringify(labels));
    assert.ok(!labels.includes("push"), `push must not be offered: ${JSON.stringify(labels)}`);
    const toArray = items.find((item) => item.label === "toArray")!;
    assert.match(toArray.detail ?? "", /fn toArray\(\) -> Array\[i32\]/);
  });

  it("the type completion offers the '[T; N]' spelling with its documentation", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: FIXARR_SOURCE },
    });
    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 11, character: 2 },
    }).result as CompletionItem[];
    const item = items.find((entry) => entry.label === "[T; N]");
    assert.ok(item !== undefined, "the fixed-array type completion is missing");
    const doc = typeof item.documentation === "string" ? item.documentation : item.documentation?.value ?? "";
    assert.match(doc, /Fixed-size inline array/);
  });
});

describe("LSP hover", () => {
  it("returns signature/type info for functions, structs, enums, fields, locals, and primitives", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });

    // Hover on function call `add` at line 19: `  let total = add(p.x, p.y);`
    const fnHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 19, character: 15 },
    }).result as Hover | null;
    assert.ok(fnHover !== null);
    assert.equal(fnHover.contents.kind, "markdown");
    assert.match(fnHover.contents.value, /fn add\(a: i32, b: i32\) -> i32/);

    // Hover on struct name `Point` in struct literal at line 17: `  let p = Point { x: 10, y: 20 };`
    const structHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 17, character: 11 },
    }).result as Hover | null;
    assert.ok(structHover !== null);
    assert.match(structHover.contents.value, /struct Point/);
    assert.match(structHover.contents.value, /x: i32/);
    assert.match(structHover.contents.value, /y: i32/);

    // Hover on enum name `Color` in `Color.Red` at line 18: `  let c = Color.Red;`
    const enumHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 18, character: 12 },
    }).result as Hover | null;
    assert.ok(enumHover !== null);
    assert.match(enumHover.contents.value, /enum Color/);
    assert.match(enumHover.contents.value, /Red/);
    assert.match(enumHover.contents.value, /Rgb\(i32\)/);

    // Hover on primitive type `i32` in `fn add(a: i32, b: i32) -> i32 {` at line 11
    const primHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 11, character: 11 },
    }).result as Hover | null;
    assert.ok(primHover !== null);
    assert.match(primHover.contents.value, /i32/);
    assert.match(primHover.contents.value, /primitive/i);

    // Hover on local variable `total` at line 21: `    Color.Red => total,`
    const localHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 21, character: 20 },
    }).result as Hover | null;
    assert.ok(localHover !== null);
    assert.match(localHover.contents.value, /let total: i32/);

    // Hover on field access `p.x` (`x` is at col 20 on line 19)
    const fieldHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 19, character: 20 },
    }).result as Hover | null;
    assert.ok(fieldHover !== null);
    assert.match(fieldHover.contents.value, /Point\.x: i32/);
  });
});

describe("LSP go-to-definition", () => {
  it("resolves functions, structs, enums, and local let bindings", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });

    // Definition of `add` from call site at line 19, col 15 -> `fn add` at line 11, col 3..6
    const fnDef = h.request("textDocument/definition", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 19, character: 15 },
    }).result as LspLocation | null;
    assert.ok(fnDef !== null);
    assert.equal(fnDef.uri, SAMPLE_URI);
    assert.deepEqual(fnDef.range, {
      start: { line: 11, character: 3 },
      end: { line: 11, character: 6 },
    });

    // Definition of `Point` from struct literal at line 17, col 11 -> `struct Point` at line 0, col 7..12
    const structDef = h.request("textDocument/definition", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 17, character: 11 },
    }).result as LspLocation | null;
    assert.ok(structDef !== null);
    assert.equal(structDef.uri, SAMPLE_URI);
    assert.deepEqual(structDef.range, {
      start: { line: 0, character: 7 },
      end: { line: 0, character: 12 },
    });

    // Definition of `Color` from `Color.Red` at line 18, col 12 -> `enum Color` at line 5, col 5..10
    const enumDef = h.request("textDocument/definition", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 18, character: 12 },
    }).result as LspLocation | null;
    assert.ok(enumDef !== null);
    assert.equal(enumDef.uri, SAMPLE_URI);
    assert.deepEqual(enumDef.range, {
      start: { line: 5, character: 5 },
      end: { line: 5, character: 10 },
    });

    // Definition of local `let sum` from tail expr `  sum` at line 13, col 3 -> `  let sum = a + b;` at line 12, col 6..9
    const letDef = h.request("textDocument/definition", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 13, character: 3 },
    }).result as LspLocation | null;
    assert.ok(letDef !== null);
    assert.equal(letDef.uri, SAMPLE_URI);
    assert.deepEqual(letDef.range, {
      start: { line: 12, character: 6 },
      end: { line: 12, character: 9 },
    });

    // Definition of local `let total` from match arm at line 21, col 20 -> `  let total = ...` at line 19, col 6..11
    const totalDef = h.request("textDocument/definition", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 21, character: 20 },
    }).result as LspLocation | null;
    assert.ok(totalDef !== null);
    assert.equal(totalDef.uri, SAMPLE_URI);
    assert.deepEqual(totalDef.range, {
      start: { line: 19, character: 6 },
      end: { line: 19, character: 11 },
    });
  });
});

describe("LSP completion", () => {
  it("returns keywords, primitive/builtin types, and in-file declared symbols", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });

    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 25, character: 2 },
    }).result as CompletionItem[];

    const byLabel = new Map(items.map((item) => [item.label, item]));

    // Every rho keyword is present.
    for (const kw of RHO_KEYWORDS) {
      const item = byLabel.get(kw);
      assert.ok(item !== undefined, `Missing keyword completion: ${kw}`);
      assert.equal(item.kind, CompletionItemKind.Keyword);
    }

    // Every primitive and builtin type is present.
    const requiredBuiltins = [
      "i32",
      "i64",
      "f32",
      "f64",
      "bool",
      "byte",
      "char",
      "string",
      "unit",
      "F32x4",
      "I32x4",
      "F64x2",
      "I64x2",
      "I16x8",
      "I8x16",
      "Option",
      "Result",
      "Range",
      "Array",
      "[T; N]",
      "Map",
      "Set",
      "Bytes",
      "Weak",
      "Slice",
      "TrapInfo",
    ];
    for (const builtin of requiredBuiltins) {
      assert.ok(
        byLabel.has(builtin),
        `Missing primitive/builtin type completion: ${builtin}`,
      );
    }
    assert.equal(RHO_BUILTIN_TYPES.length, requiredBuiltins.length);

    // In-file declared symbols (fns, structs, enums) and locals in scope are present.
    assert.equal(byLabel.get("add")?.kind, CompletionItemKind.Function);
    assert.equal(byLabel.get("main")?.kind, CompletionItemKind.Function);
    assert.equal(byLabel.get("Point")?.kind, CompletionItemKind.Struct);
    assert.equal(byLabel.get("Color")?.kind, CompletionItemKind.Enum);
    assert.equal(byLabel.get("total")?.kind, CompletionItemKind.Variable);
  });

  it("completes struct fields on '.' and enum variants on '.'", () => {
    const h = createHarness();
    const dotUri = "file:///workspace/trigger.rho";
    const triggerSource = [
      "struct Point { x: i32, y: i32 }",
      "enum Color { Red, Green, Rgb(i32) }",
      "fn test(p: Point) -> i32 {",
      "  let a = p.",
      "  let b = Color.",
      "  0",
      "}",
    ].join("\n");

    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: dotUri,
        languageId: "rho",
        version: 1,
        text: triggerSource,
      },
    });

    const dotItems = h.request("textDocument/completion", {
      textDocument: { uri: dotUri },
      position: { line: 3, character: 12 },
    }).result as CompletionItem[];
    assert.deepEqual(
      dotItems.map((i) => i.label),
      ["x", "y"],
    );
    assert.equal(dotItems[0]?.kind, CompletionItemKind.Field);

    const enumItems = h.request("textDocument/completion", {
      textDocument: { uri: dotUri },
      position: { line: 4, character: 17 },
    }).result as CompletionItem[];
    assert.deepEqual(
      enumItems.map((i) => i.label),
      ["Red", "Green", "Rgb"],
    );
    assert.equal(enumItems[0]?.kind, CompletionItemKind.EnumMember);
  });
});

describe("LSP documentSymbol", () => {
  it("returns DocumentSymbol entries for all top-level functions, structs, and enums with accurate ranges", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });

    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: SAMPLE_URI },
    }).result as DocumentSymbol[];

    assert.equal(symbols.length, 4);

    const [pointSym, colorSym, addSym, mainSym] = symbols;
    assert.ok(pointSym && colorSym && addSym && mainSym);

    assert.equal(pointSym.name, "Point");
    assert.equal(pointSym.kind, SymbolKind.Struct);
    assert.deepEqual(pointSym.selectionRange, {
      start: { line: 0, character: 7 },
      end: { line: 0, character: 12 },
    });
    assert.equal(pointSym.range.start.line, 0);
    assert.equal(pointSym.range.end.line, 3);
    assert.deepEqual(
      pointSym.children?.map((c) => c.name),
      ["x", "y"],
    );

    assert.equal(colorSym.name, "Color");
    assert.equal(colorSym.kind, SymbolKind.Enum);
    assert.deepEqual(colorSym.selectionRange, {
      start: { line: 5, character: 5 },
      end: { line: 5, character: 10 },
    });
    assert.equal(colorSym.range.start.line, 5);
    assert.equal(colorSym.range.end.line, 9);
    assert.deepEqual(
      colorSym.children?.map((c) => c.name),
      ["Red", "Green", "Rgb"],
    );

    assert.equal(addSym.name, "add");
    assert.equal(addSym.kind, SymbolKind.Function);
    assert.deepEqual(addSym.selectionRange, {
      start: { line: 11, character: 3 },
      end: { line: 11, character: 6 },
    });
    assert.equal(addSym.range.start.line, 11);
    assert.equal(addSym.range.end.line, 14);

    assert.equal(mainSym.name, "main");
    assert.equal(mainSym.kind, SymbolKind.Function);
    assert.deepEqual(mainSym.selectionRange, {
      start: { line: 16, character: 3 },
      end: { line: 16, character: 7 },
    });
    assert.equal(mainSym.range.start.line, 16);
    assert.equal(mainSym.range.end.line, 26);
  });

  it("reports impl blocks with their methods, selecting the trait name when there is one", () => {
    const h = createHarness();
    const source = [
      "struct Counter {",
      "  n: i32,",
      "}",
      "",
      "impl Counter {",
      "  fn bump(self) -> i32 {",
      "    self.n + 1",
      "  }",
      "}",
      "",
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "impl Draw for Counter {",
      "  fn area(self) -> i32 {",
      "    0",
      "  }",
      "}",
      "",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: "file:///workspace/impls.rho", languageId: "rho", version: 1, text: source },
    });

    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: "file:///workspace/impls.rho" },
    }).result as DocumentSymbol[];

    assert.deepEqual(
      symbols.map((symbol) => [symbol.name, symbol.kind]),
      [
        ["Counter", SymbolKind.Struct],
        ["Counter", SymbolKind.Class],
        ["Draw", SymbolKind.Interface],
        ["Draw for Counter", SymbolKind.Class],
      ],
    );

    const inherent = symbols[1]!;
    assert.equal(inherent.detail, "impl");
    assert.deepEqual(inherent.selectionRange, {
      start: { line: 4, character: 5 },
      end: { line: 4, character: 12 },
    });
    assert.deepEqual(
      inherent.children?.map((child) => [child.name, child.kind]),
      [["bump", SymbolKind.Method]],
    );
    // The written-declaration mirror spells the receiver as written — the
    // bare `self` (a `mut self` method mirrors `mut self`); the parser's
    // synthetic `Self` type is a parsing artifact, not something the author
    // wrote.
    assert.equal(inherent.children![0]!.detail, "(self) -> i32");

    const traitImpl = symbols[3]!;
    assert.deepEqual(traitImpl.selectionRange, {
      start: { line: 14, character: 5 },
      end: { line: 14, character: 9 },
    });
    assert.deepEqual(
      traitImpl.children?.map((child) => child.name),
      ["area"],
    );
  });

  it("carries the outline entries no other symbol test asserts: the extern fn, the const and the trait's member signatures", () => {
    const h = createHarness();
    const source = [
      'extern "env" fn host(n: i32) -> i32;',
      'extern "env" class Dom {',
      "  new();",
      "  fn size(self) -> i32;",
      "}",
      "",
      "const CAP: i32 = 8;",
      "",
      "trait Draw {",
      "  fn area(self) -> Item;",
      "}",
      "",
      "struct B { v: i32 }",
      "",
      "impl Draw for B {",
      "  fn area(self) -> i32 { 0 }",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: "file:///workspace/outline-extras.rho",
        languageId: "rho",
        version: 1,
        text: source,
      },
    });

    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: "file:///workspace/outline-extras.rho" },
    }).result as DocumentSymbol[];

    // The extern fn is an outline entry like any fn, its detail carrying
    // the namespace; the const carries its initializer.
    const host = symbols.find((s) => s.name === "host");
    assert.ok(
      host !== undefined,
      `the extern fn is outlined: ${symbols.map((s) => s.name).join(", ")}`,
    );
    assert.equal(host.kind, SymbolKind.Function);
    assert.equal(host.detail, 'extern "env" fn host(n: i32) -> i32');

    const cap = symbols.find((s) => s.name === "CAP");
    assert.ok(cap !== undefined);
    assert.equal(cap.kind, SymbolKind.Constant);
    assert.equal(cap.detail, "const CAP: i32 = 8");

    // The trait's outline entry spells its member signatures: the method
    // detail is the declaration's own parameter and return spellings, the
    // receiver rendered with its Self type.
    const draw = symbols.find((s) => s.name === "Draw" && s.kind === SymbolKind.Interface);
    assert.ok(draw !== undefined);
    assert.equal(draw.detail, "trait");
    assert.deepEqual(
      draw.children?.map((child) => [child.name, child.kind, child.detail]),
      [["area", SymbolKind.Method, "(self: Self) -> Item"]],
    );
  });

  it("outlines the opaque host surfaces: an extern-class-only document answers its entry, an extern type rides the item order", () => {
    const h = createHarness();
    // The gap's own shape: a document holding ONLY an extern class. The
    // outline used to answer [] here — the entry now carries the namespace
    // in its detail (the extern fn's convention) and its member doors as
    // children spelled as written.
    const onlyClass = [
      'extern "env" class Dom {',
      "  new(w: i32);",
      "  static fn make() -> Dom;",
      "  fn size(self) -> i32;",
      "  get len() -> i32;",
      "  set len(v: i32);",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: "file:///workspace/extern-class-only.rho",
        languageId: "rho",
        version: 1,
        text: onlyClass,
      },
    });
    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: "file:///workspace/extern-class-only.rho" },
    }).result as DocumentSymbol[];

    assert.equal(
      symbols.length,
      1,
      `the class-only document outlines its entry: ${JSON.stringify(symbols)}`,
    );
    const dom = symbols[0]!;
    assert.equal(dom.name, "Dom");
    assert.equal(dom.kind, SymbolKind.Class);
    assert.equal(dom.detail, 'extern "env" class Dom');
    assert.deepEqual(
      dom.children?.map((child) => [child.name, child.kind, child.detail]),
      [
        ["new", SymbolKind.Constructor, "(w: i32)"],
        ["make", SymbolKind.Method, "() -> Dom"],
        ["size", SymbolKind.Method, "(self: Self) -> i32"],
        ["len", SymbolKind.Property, "() -> i32"],
        ["len", SymbolKind.Property, "(v: i32)"],
      ],
    );

    // The bare `type` form is an outline entry too, ordered by source
    // beside the regular declarations around it.
    const withType = [
      'extern "ns" type W;',
      "",
      "fn f() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: "file:///workspace/extern-type-order.rho",
        languageId: "rho",
        version: 1,
        text: withType,
      },
    });
    const ordered = h.request("textDocument/documentSymbol", {
      textDocument: { uri: "file:///workspace/extern-type-order.rho" },
    }).result as DocumentSymbol[];
    assert.deepEqual(
      ordered.map((s) => [s.name, s.kind, s.detail]),
      [
        ["W", SymbolKind.Interface, 'extern "ns" type W'],
        ["f", SymbolKind.Function, "() -> i32"],
      ],
      "the outline follows source order across the extern type and the fn",
    );
  });
});

describe("LSP workspace symbol over the opaque host surfaces", () => {
  it("answers an open document's extern class and type, and an imported module's extern class through the project tables", () => {
    const h = createHarness();
    const source = [
      'extern "env" fn host(n: i32) -> i32;',
      'extern "env" class Dom {',
      "  new(w: i32);",
      "  fn size(self) -> i32;",
      "}",
      'extern "ns" type W;',
      "",
      "fn f() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/ws-extras.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    // The gap this cures: the workspace answer listed the extern fn and
    // the fn while the class and the bare type stayed out of it.
    const doms = h.request("workspace/symbol", { query: "Dom" })
      .result as WorkspaceSymbolInfo[];
    const dom = doms.find((s) => s.name === "Dom");
    assert.ok(dom !== undefined, JSON.stringify(doms.map((s) => s.name)));
    assert.equal(dom.kind, SymbolKind.Class);
    assert.equal(dom.location.uri, uri);
    assert.equal(dom.location.range.start.line, 1, "the range sits on the class's name line");
    assert.equal(dom.location.range.start.character, 19, "the range sits on the class's name");

    const wis = h.request("workspace/symbol", { query: "W" })
      .result as WorkspaceSymbolInfo[];
    const w = wis.find((s) => s.name === "W");
    assert.ok(w !== undefined, JSON.stringify(wis.map((s) => s.name)));
    assert.equal(w.kind, SymbolKind.Interface);
    assert.equal(w.location.uri, uri);

    // The extern fn keeps its Function entry beside them.
    const hosts = h.request("workspace/symbol", { query: "host" })
      .result as WorkspaceSymbolInfo[];
    assert.ok(
      hosts.some((s) => s.name === "host" && s.kind === SymbolKind.Function),
      JSON.stringify(hosts.map((s) => [s.name, s.kind])),
    );

    // An imported module's extern class answers through the project walk,
    // located in the declaring file like every imported symbol.
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-ws-extern-"));
    try {
      writeFileSync(
        join(dir, "vec.rho"),
        'extern "env" class Card {\n  new(id: i32);\n  fn size(self) -> i32;\n}\n',
      );
      const main = 'import "vec";\n\nfn main() -> i32 {\n  0\n}\n';
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      writeFileSync(join(dir, "main.rho"), main);
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const cards = h.request("workspace/symbol", { query: "Card" })
        .result as WorkspaceSymbolInfo[];
      const card = cards.find((s) => s.name === "Card");
      assert.ok(card !== undefined, JSON.stringify(cards.map((s) => s.name)));
      assert.equal(card.kind, SymbolKind.Class);
      assert.equal(card.location.uri, pathToFileURL(join(dir, "vec.rho")).href);
      assert.equal(card.location.range.start.line, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A document exercising the whole current language: generic declarations with
// an instantiation, a for loop over an inclusive range, an `as` cast, a
// closure value, multi-payload enum variants with a nested match, literal
// patterns, and the stdin/map/set builtins (function and method forms).
const NEW_SYNTAX_URI = "file:///workspace/new-syntax.rho";
const NEW_SYNTAX_SOURCE = [
  "struct Pair[T] {",
  "  a: T,",
  "  b: T,",
  "}",
  "",
  "enum Shape {",
  "  Pt(i32, string),",
  "  Unit,",
  "}",
  "",
  "fn main() -> i32 {",
  "  let mut total = 0;",
  "  for i in 0..10 {",
  "    total += i;",
  "  }",
  "  let shrink = fn(x: i32) -> i32 {",
  "    return x;",
  "  };",
  "  let half = shrink(4);",
  "  let p = Pair[i32] { a: 1, b: 2 };",
  "  let s = Shape.Pt(3, \"three\");",
  "  let area = match s {",
  "    Shape.Pt(n, label) => n + p.a,",
  "    Shape.Unit => 0,",
  "  };",
  "  let line = readLine().unwrapOr(\"\");",
  "  let mut m: Map[string, i32] = Map.new();",
  "  m.set(\"k\", 1);",
  "  let gone = m.remove(\"k\");",
  "  let lit = match total {",
  "    0 => 1,",
  "    _ => 2,",
  "  };",
  "  total + half + p.a + p.b + area + lit + line.len() + (if gone { 1 } else { 0 })",
  "}",
].join("\n");

function openNewSyntax(h: TestHarness): void {
  h.notify("textDocument/didOpen", {
    textDocument: {
      uri: NEW_SYNTAX_URI,
      languageId: "rho",
      version: 1,
      text: NEW_SYNTAX_SOURCE,
    },
  });
}

describe("LSP diagnostics on the current language", () => {
  it("publishes no diagnostics for for/range, casts, closures, generics and multi-payload matches", () => {
    const h = createHarness();
    openNewSyntax(h);

    const published = h.lastDiagnostics(NEW_SYNTAX_URI);
    assert.ok(published !== undefined);
    assert.deepEqual(published.diagnostics, []);
  });

  it("positions a type error inside a closure body and clears on fix", () => {
    const h = createHarness();
    const closureUri = "file:///workspace/closure-error.rho";
    const broken = [
      "fn main() -> i32 {",
      "  let f = fn(x: i32) -> i32 {",
      "    let bad: i32 = \"nope\";",
      "    x",
      "  };",
      "  f(1)",
      "}",
    ].join("\n");

    h.notify("textDocument/didOpen", {
      textDocument: { uri: closureUri, languageId: "rho", version: 1, text: broken },
    });

    const published = h.lastDiagnostics(closureUri);
    assert.ok(published !== undefined);
    assert.equal(published.diagnostics.length, 1);
    const diag = published.diagnostics[0]!;
    assert.equal(diag.severity, DiagnosticSeverity.Error);
    assert.equal(diag.message, "initializing 'bad': expected 'i32', found 'string'");
    // The error is the `"nope"` literal on the closure body's first line.
    assert.deepEqual(diag.range, {
      start: { line: 2, character: 19 },
      end: { line: 2, character: 25 },
    });

    const fixed = broken.replace('"nope"', "0");
    h.notify("textDocument/didChange", {
      textDocument: { uri: closureUri, version: 2 },
      contentChanges: [{ text: fixed }],
    });
    assert.deepEqual(h.lastDiagnostics(closureUri)?.diagnostics, []);
  });

  it("positions a type error inside a for loop body", () => {
    const h = createHarness();
    const forUri = "file:///workspace/for-error.rho";
    const broken = [
      "fn main() -> i32 {",
      "  for i in 0..=10 {",
      "    let bad: i32 = true;",
      "  }",
      "  0",
      "}",
    ].join("\n");

    h.notify("textDocument/didOpen", {
      textDocument: { uri: forUri, languageId: "rho", version: 1, text: broken },
    });

    const published = h.lastDiagnostics(forUri);
    assert.ok(published !== undefined);
    assert.equal(published.diagnostics.length, 1);
    const diag = published.diagnostics[0]!;
    assert.equal(diag.message, "initializing 'bad': expected 'i32', found 'bool'");
    assert.equal(diag.range.start.line, 2);
    assert.equal(diag.range.start.character, 19);
    assert.equal(diag.range.end.character, 23);
  });
});

describe("LSP hover on the current language", () => {
  it("hovering a for loop variable shows its checker-resolved type", () => {
    const h = createHarness();
    openNewSyntax(h);

    // `total += i;` — the `i` use inside the loop body.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 13, character: 13 },
    }).result as Hover | null;
    assert.ok(hover !== null);
    assert.match(hover.contents.value, /\(loop variable\) i: i32/);
  });

  it("hovering an iterator for's loop variable shows the impl's Item type", () => {
    const h = createHarness();
    const uri = "file:///workspace/for-iterator.rho";
    const source = [
      "trait Iterator {",
      "  type Item;",
      "  fn next(mut self) -> Option[Self.Item];",
      "}",
      "value struct CountUp { n: i32, limit: i32 }",
      "impl Iterator for CountUp {",
      "  type Item = i32;",
      "  fn next(mut self) -> Option[i32] {",
      "    if self.n >= self.limit { return None; }",
      "    let v = self.n;",
      "    self.n = self.n + 1;",
      "    return Some(v);",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let c = CountUp { n: 2, limit: 6 };",
      "  let mut order = 0;",
      "  for v in c {",
      "    order = order * 10 + v;",
      "  }",
      "  return order;",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });
    // The `v` use inside the loop body (`order = order * 10 + v;`) — the
    // binding rides the checker's forVarTypes, whose answer is the impl's
    // Item binding.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri },
      position: { line: 18, character: 25 },
    }).result as Hover | null;
    assert.ok(hover !== null, "expected a hover for the iterator for's loop variable");
    assert.match(hover.contents.value, /\(loop variable\) v: i32/);
  });

  it("hovering inside a closure shows its parameter and its value's fn type", () => {
    const h = createHarness();
    openNewSyntax(h);

    // `return x;` inside the closure body.
    const paramHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 16, character: 11 },
    }).result as Hover | null;
    assert.ok(paramHover !== null);
    assert.match(paramHover.contents.value, /\(parameter\) x: i32/);

    // `shrink(4)` — the closure-valued let binding.
    const valueHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 18, character: 14 },
    }).result as Hover | null;
    assert.ok(valueHover !== null);
    assert.match(valueHover.contents.value, /let shrink: \(i32\) -> i32/);
  });

  it("hovers built-in functions and multi-payload variants", () => {
    const h = createHarness();
    openNewSyntax(h);

    // `readLine()` — a builtin function call (io90's Option law: the
    // clean-end unwrap rides `unwrapOr`).
    const builtinHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 25, character: 15 },
    }).result as Hover | null;
    assert.ok(builtinHover !== null);
    assert.match(builtinHover.contents.value, /fn readLine\(\) -> string/);
    assert.match(builtinHover.contents.value, /standard input/);

    // `Shape` in `Shape.Pt(3, "three")` — the enum lists the multi-payload variant.
    const enumHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 20, character: 12 },
    }).result as Hover | null;
    assert.ok(enumHover !== null);
    assert.match(enumHover.contents.value, /enum Shape/);
    assert.match(enumHover.contents.value, /Pt\(i32, string\)/);

    // `Pt` in the same path — the variant signature shows both payload types.
    const variantHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 20, character: 16 },
    }).result as Hover | null;
    assert.ok(variantHover !== null);
    assert.match(variantHover.contents.value, /Shape.Pt\(i32, string\)/);
  });

  it("types match pattern bindings of multi-payload variants", () => {
    const h = createHarness();
    openNewSyntax(h);

    // `Shape.Pt(n, label) => ...` — the first payload binds an i32.
    const nHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 22, character: 13 },
    }).result as Hover | null;
    assert.ok(nHover !== null);
    assert.match(nHover.contents.value, /let n: i32/);

    // The second payload slot binds a string.
    const labelHover = h.request("textDocument/hover", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 22, character: 16 },
    }).result as Hover | null;
    assert.ok(labelHover !== null);
    assert.match(labelHover.contents.value, /let label: string/);
  });
});

describe("LSP go-to-definition on the current language", () => {
  it("jumps from a loop body to the for header and from a closure body to its parameter", () => {
    const h = createHarness();
    openNewSyntax(h);

    // `i` used in the loop body resolves to the header at line 12.
    const loopDef = h.request("textDocument/definition", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 13, character: 13 },
    }).result as LspLocation | null;
    assert.ok(loopDef !== null);
    assert.deepEqual(loopDef.range, {
      start: { line: 12, character: 6 },
      end: { line: 12, character: 7 },
    });

    // `x` returned inside the closure resolves to its parameter at line 15.
    const paramDef = h.request("textDocument/definition", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 16, character: 11 },
    }).result as LspLocation | null;
    assert.ok(paramDef !== null);
    assert.deepEqual(paramDef.range, {
      start: { line: 15, character: 18 },
      end: { line: 15, character: 19 },
    });
  });
});

describe("LSP completion on the current language", () => {
  it("offers the as keyword and every built-in function", () => {
    const h = createHarness();
    const uri = "file:///workspace/builtins.rho";
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "rho",
        version: 1,
        text: "fn main() -> i32 {\n  0\n}\n",
      },
    });

    const items = h.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: 1, character: 2 },
    }).result as CompletionItem[];
    const byLabel = new Map(items.map((item) => [item.label, item]));

    // `as` is reserved by the lexer and completed like any other keyword.
    assert.equal(byLabel.get("as")?.kind, CompletionItemKind.Keyword);

    for (const builtin of RHO_BUILTIN_FUNCTIONS) {
      const item = byLabel.get(builtin.name);
      assert.ok(item !== undefined, `Missing built-in function completion: ${builtin.name}`);
      assert.equal(item.kind, CompletionItemKind.Function);
      assert.equal(item.detail, builtin.detail);
    }
    assert.match(byLabel.get("readLine")?.detail ?? "", /-> string/);
    // The std-only law: the runtime primitives are not user surface, so the
    // completion list never offers one.
    assert.equal(byLabel.get("map_remove"), undefined);
    assert.equal(byLabel.get("set_remove"), undefined);
  });

  it("completes the loop variable and closure parameters in their scopes", () => {
    const h = createHarness();
    openNewSyntax(h);

    // Inside the loop body: the loop variable is a visible local.
    const inLoop = h.request("textDocument/completion", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 13, character: 13 },
    }).result as CompletionItem[];
    const loopItem = inLoop.find((item) => item.label === "i");
    assert.ok(loopItem !== undefined, "the loop variable should be completed");
    assert.equal(loopItem.kind, CompletionItemKind.Variable);

    // Inside the closure body: the closure parameter is a visible local.
    const inClosure = h.request("textDocument/completion", {
      textDocument: { uri: NEW_SYNTAX_URI },
      position: { line: 16, character: 11 },
    }).result as CompletionItem[];
    const paramItem = inClosure.find((item) => item.label === "x");
    assert.ok(paramItem !== undefined, "the closure parameter should be completed");
    assert.equal(paramItem.kind, CompletionItemKind.Variable);
  });

  it("completes multi-payload enum variants on '.'", () => {
    const h = createHarness();
    const variantUri = "file:///workspace/variant-completion.rho";
    const variantSource = [
      "enum Shape {",
      "  Pt(i32, string),",
      "  Unit,",
      "}",
      "fn probe(s: Shape) -> i32 {",
      "  let a = Shape.",
      "  0",
      "}",
    ].join("\n");

    h.notify("textDocument/didOpen", {
      textDocument: { uri: variantUri, languageId: "rho", version: 1, text: variantSource },
    });

    const items = h.request("textDocument/completion", {
      textDocument: { uri: variantUri },
      position: { line: 5, character: 17 },
    }).result as CompletionItem[];
    assert.deepEqual(items.map((item) => item.label), ["Pt", "Unit"]);
    assert.equal(items[0]?.kind, CompletionItemKind.EnumMember);
    assert.match(items[0]?.detail ?? "", /Shape.Pt\(i32, string\)/);
    assert.match(items[1]?.detail ?? "", /Shape.Unit/);
  });
});

describe("LSP documentSymbol on the current language", () => {
  it("reports generic declarations and multi-payload variants with payload details", () => {
    const h = createHarness();
    openNewSyntax(h);

    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: NEW_SYNTAX_URI },
    }).result as DocumentSymbol[];
    assert.equal(symbols.length, 3);

    const [pairSym, shapeSym, mainSym] = symbols;
    assert.ok(pairSym && shapeSym && mainSym);

    assert.equal(pairSym.name, "Pair");
    assert.equal(pairSym.kind, SymbolKind.Struct);
    assert.deepEqual(pairSym.children?.map((child) => child.name), ["a", "b"]);

    assert.equal(shapeSym.name, "Shape");
    assert.equal(shapeSym.kind, SymbolKind.Enum);
    assert.equal(shapeSym.children?.length, 2);
    const ptSym = shapeSym.children![0]!;
    const unitSym = shapeSym.children![1]!;
    assert.equal(ptSym.name, "Pt");
    assert.equal(ptSym.detail, "(i32, string)");
    assert.equal(unitSym.name, "Unit");
    assert.equal(unitSym.detail, "Shape");

    assert.equal(mainSym.name, "main");
    assert.equal(mainSym.kind, SymbolKind.Function);
    assert.equal(mainSym.range.start.line, 10);
    assert.equal(mainSym.range.end.line, 34);
  });
});

describe("LSP tuples, destructuring and for-over-Map", () => {
  const TUPLE_URI = "file:///workspace/tuples.rho";
  const TUPLE_SOURCE = [
    "fn main() -> i32 {",
    "  let t = (10, \"abc\");",
    "  let (n, s) = t;",
    "  let mut m: Map[string, i32] = Map.new();",
    "  m.set(\"a\", 3);",
    "  for (k, v) in m {",
    "    print(n + k.len() + v);",
    "  }",
    "  return t.0 + t.1.len();",
    "}",
  ].join("\n");

  function openTuple(h: ReturnType<typeof createHarness>): void {
    h.notify("textDocument/didOpen", {
      textDocument: { uri: TUPLE_URI, languageId: "rho", version: 1, text: TUPLE_SOURCE },
    });
  }

  it("publishes no diagnostics for valid tuple syntax", () => {
    const h = createHarness();
    openTuple(h);
    const diags = h.lastDiagnostics(TUPLE_URI);
    assert.ok(diags !== undefined);
    assert.deepEqual(
      diags.diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error),
      [],
      JSON.stringify(diags.diagnostics),
    );
  });

  it("hovers a tuple element access with its element type", () => {
    const h = createHarness();
    openTuple(h);
    // `t.0` on the last return line: the caret sits on the digit after the dot.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: TUPLE_URI },
      position: positionOf(TUPLE_SOURCE, "0 + t.1", "return"),
    }).result as Hover | null;
    assert.ok(hover !== null, "expected a hover on t.0");
    assert.match(hover.contents.value, /\(i32, string\)\.0: i32/);
  });

  it("completes the positional fields of a tuple receiver", () => {
    const h = createHarness();
    const src = [
      "fn probe() -> i32 {",
      "  let t = (10, \"abc\");",
      "  return t.;",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: TUPLE_URI, languageId: "rho", version: 1, text: src },
    });
    // The caret sits right after the dot of `t.` (the dot is one character
    // past the `t` that positionOf finds).
    const tPos = positionOf(src, "t.;");
    const items = h.request("textDocument/completion", {
      textDocument: { uri: TUPLE_URI },
      position: { line: tPos.line, character: tPos.character + 2 },
    }).result as CompletionItem[];
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("0"), `expected field '0' in ${JSON.stringify(labels)}`);
    assert.ok(labels.includes("1"), `expected field '1' in ${JSON.stringify(labels)}`);
    const zero = items.find((item) => item.label === "0");
    assert.equal(zero?.kind, CompletionItemKind.Field);
    assert.match(zero?.detail ?? "", /i32/);
  });

  it("completes the bindings of a destructuring let with their element types", () => {
    const h = createHarness();
    openTuple(h);
    // Inside the for body, the destructured let names are visible locals.
    const items = h.request("textDocument/completion", {
      textDocument: { uri: TUPLE_URI },
      position: positionOf(TUPLE_SOURCE, "print(n"),
    }).result as CompletionItem[];
    const n = items.find((item) => item.label === "n");
    assert.ok(n !== undefined, "destructured 'n' should be completed");
    assert.equal(n.kind, CompletionItemKind.Variable);
    assert.match(n.detail ?? "", /i32/);
    const s = items.find((item) => item.label === "s");
    assert.ok(s !== undefined, "destructured 's' should be completed");
    assert.match(s.detail ?? "", /string/);
  });

  it("completes the destructured loop variables of a Map loop", () => {
    const h = createHarness();
    openTuple(h);
    // Inside the `for (k, v) in m` body: k is a string, v an i32.
    const items = h.request("textDocument/completion", {
      textDocument: { uri: TUPLE_URI },
      position: positionOf(TUPLE_SOURCE, "k.len()"),
    }).result as CompletionItem[];
    const k = items.find((item) => item.label === "k");
    assert.ok(k !== undefined, "loop key 'k' should be completed");
    assert.match(k.detail ?? "", /string/);
    const v = items.find((item) => item.label === "v");
    assert.ok(v !== undefined, "loop value 'v' should be completed");
    assert.match(v.detail ?? "", /i32/);
  });
});

// A file nested far past the parser's nesting limit. The parser reports the
// nesting as a normal diagnostic instead of overflowing its stack.
const DEEP_URI = "file:///workspace/too-deep.rho";
function deepSource(n: number): string {
  return `fn main() -> i32 { ${"(".repeat(n)}1${")".repeat(n)} }`;
}

describe("LSP robustness against pathological messages", () => {
  it("survives a didOpen of a file nested past the parser limit and publishes the nesting diagnostic", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: DEEP_URI,
        languageId: "rho",
        version: 1,
        text: deepSource(5000),
      },
    });

    const published = h.lastDiagnostics(DEEP_URI);
    assert.ok(published !== undefined);
    assert.ok(published.diagnostics.length > 0);
    assert.match(published.diagnostics[0]!.message, /nested too deeply/);

    // The server is still alive and answers follow-up requests.
    const symbols = h.request("textDocument/documentSymbol", {
      textDocument: { uri: DEEP_URI },
    });
    assert.equal(symbols.error, undefined);
    assert.equal((symbols.result as DocumentSymbol[]).length, 1);

    // And a fix through didChange clears the diagnostics.
    h.notify("textDocument/didChange", {
      textDocument: { uri: DEEP_URI, version: 2 },
      contentChanges: [{ text: "fn main() -> i32 { 7 }\n" }],
    });
    assert.deepEqual(h.lastDiagnostics(DEEP_URI)?.diagnostics, []);
  });

  it("a notification that throws an internal error is reported via window/logMessage and the server keeps serving", () => {
    const h = createHarness();
    // A legal JSON-RPC envelope around a hostile payload: the document is
    // null, so handling the notification throws a TypeError.
    h.notify("textDocument/didOpen", {
      textDocument: null as unknown as {
        uri: string;
        languageId: string;
        version: number;
        text: string;
      },
    });

    const log = h.notifications.find((n) => n.method === "window/logMessage");
    assert.ok(log !== undefined, "expected a window/logMessage report");
    const params = log.params as LogMessageParams;
    assert.equal(params.type, MessageType.Error);
    assert.match(params.message, /Internal error handling textDocument\/didOpen/);

    // The server keeps serving: a normal didOpen still publishes diagnostics.
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });
    const published = h.lastDiagnostics(SAMPLE_URI);
    assert.ok(published !== undefined);
    assert.deepEqual(published.diagnostics, []);
  });

  it("a request that throws internally answers INTERNAL_ERROR and the server keeps serving", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SAMPLE_URI,
        languageId: "rho",
        version: 1,
        text: SAMPLE_SOURCE,
      },
    });

    // `position: null` passes the defined-params check, so onHover throws
    // while reading it; the response must be an internal error, not a crash.
    const resp = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: null,
    } as unknown as { textDocument: { uri: string }; position: { line: number; character: number } });
    assert.equal(resp.error?.code, JSON_RPC_ERROR_CODES.INTERNAL_ERROR);
    assert.ok(
      h.notifications.some((n) => n.method === "window/logMessage"),
      "request errors should be logged like notification errors",
    );

    // Still serving: a well-formed hover on the same document answers.
    const hover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 19, character: 15 },
    }).result as Hover | null;
    assert.ok(hover !== null);
    assert.match(hover.contents.value, /fn add/);
  });

  it("survives a pathological didOpen end-to-end through the stdio server process", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const outParser = new ContentLengthParser();
    const received: JsonRpcMessage[] = [];
    let exitCode: number | undefined;

    output.on("data", (chunk: Buffer) => {
      for (const ev of outParser.push(chunk)) {
        if (ev.kind === "message") received.push(ev.message);
      }
    });

    // Framing and crash survival are the subject here, and both are pinned
    // in the inline mode's exact output ordering; the worker mode's
    // asynchrony has its own end-to-end suite.
    const running = startStdioServer(input, output, (code) => {
      exitCode = code;
    }, { workerAnalysis: false });

    input.write(
      encodeMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { processId: null, rootUri: null, capabilities: {} },
      }),
    );
    input.write(
      encodeMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: {
            uri: DEEP_URI,
            languageId: "rho",
            version: 1,
            text: deepSource(5000),
          },
        },
      }),
    );
    input.write(
      encodeMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "textDocument/documentSymbol",
        params: { textDocument: { uri: DEEP_URI } },
      }),
    );
    input.write(encodeMessage({ jsonrpc: "2.0", id: 3, method: "shutdown" }));
    input.write(encodeMessage({ jsonrpc: "2.0", method: "exit" }));

    await new Promise((resolve) => setTimeout(resolve, 50));
    running.stop();

    assert.equal(exitCode, 0, "the server must exit cleanly, not crash");
    const diag = received.find(
      (m) => "method" in m && m.method === "textDocument/publishDiagnostics",
    ) as JsonRpcNotification | undefined;
    assert.ok(diag !== undefined, "the nesting diagnostic must be published");
    const published = diag.params as PublishDiagnosticsParams;
    assert.ok(published.diagnostics.length > 0);
    assert.match(published.diagnostics[0]!.message, /nested too deeply/);

    const symbols = received.find((m) => "id" in m && m.id === 2) as JsonRpcResponse | undefined;
    assert.ok(symbols !== undefined, "the follow-up request must be answered");
    assert.equal(symbols.error, undefined);
  });
});

// ---------------------------------------------------------------------------
// Multi-file projects: imports resolve best-effort from disk.
// ---------------------------------------------------------------------------

const VEC_SOURCE = [
  "pub struct Vec3 { a: i32, b: i32, c: i32 }",
  "",
  "pub enum Color {",
  "  Red,",
  "  Green,",
  "}",
  "",
  "pub fn make(x: i32, y: i32) -> i32 {",
  "  return x + y;",
  "}",
  "",
  "pub fn pick[T](flag: bool, a: T, b: T) -> T {",
  "  let chosen = if flag { a } else { b };",
  "  chosen",
  "}",
].join("\n");

describe("LSP multi-file projects", () => {
  /** A scratch directory holding vec.rho and main.rho, plus its file URI. */
  function withProject(mainLines: string[]): { dir: string; uri: string; vecUri: string; main: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-"));
    writeFileSync(join(dir, "vec.rho"), VEC_SOURCE);
    const main = mainLines.join("\n");
    writeFileSync(join(dir, "main.rho"), `${main}\n`);
    return {
      dir,
      main,
      uri: pathToFileURL(join(dir, "main.rho")).href,
      vecUri: pathToFileURL(join(dir, "vec.rho")).href,
    };
  }

  it("diagnoses a missing import on the import line", () => {
    const h = createHarness();
    const uri = "file:///workspace/lonely.rho";
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "rho",
        version: 1,
        text: 'import "ghost";\n\nfn main() -> i32 {\n  0\n}\n',
      },
    });

    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined);
    assert.equal(published.diagnostics.length, 1);
    const diag = published.diagnostics[0]!;
    assert.equal(diag.severity, DiagnosticSeverity.Error);
    assert.match(diag.message, /cannot resolve import 'ghost'/);
    // The import is the first line; the diagnostic sits on it.
    assert.equal(diag.range.start.line, 0);
    assert.equal(diag.range.start.character, 0);
  });

  it("surfaces a broken imported module on the import line, naming the module", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-"));
    try {
      writeFileSync(join(dir, "bad.rho"), "pub fn f() -> i32 { return x; }\n");
      const main = 'import "bad";\n\nfn main() -> i32 {\n  bad.f()\n}\n';
      writeFileSync(join(dir, "main.rho"), main);
      const uri = pathToFileURL(join(dir, "main.rho")).href;

      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: main },
      });

      const published = h.lastDiagnostics(uri);
      assert.ok(published !== undefined);
      assert.ok(published.diagnostics.length >= 1);
      const diag = published.diagnostics[0]!;
      assert.equal(diag.range.start.line, 0, "the import line carries the module's error");
      assert.match(diag.message, /bad\.rho/);
      assert.match(diag.message, /undefined variable 'x'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a valid two-module pair over disk produces no false diagnostics", () => {
    const h = createHarness();
    const { dir, uri, main } = withProject([
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let n = vec.make(20, 22);",
      "  let v = vec.Vec3 { a: 1, b: 2, c: 3 };",
      "  n + v.a",
      "}",
    ]);
    try {
      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });
      const published = h.lastDiagnostics(uri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hover resolves module-qualified modules, functions, types, and variants", () => {
    const h = createHarness();
    const { dir, uri, main } = withProject([
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let p = vec.make(1, 2);",
      "  let v = vec.Vec3 { a: 1, b: 2, c: 3 };",
      "  let e = vec.Color.Red;",
      "  let m = match e {",
      "    vec.Color.Red => 1,",
      "    vec.Color.Green => 2,",
      "  };",
      "  p + v.a + m",
      "}",
    ]);
    try {
      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });

      const hoverAt = (line: number, character: number): Hover | null =>
        h.request("textDocument/hover", {
          textDocument: { uri },
          position: { line, character },
        }).result as Hover | null;

      // `vec.make` — the module segment and the function.
      const moduleHover = hoverAt(3, 11);
      assert.ok(moduleHover !== null);
      assert.match(moduleHover.contents.value, /\(module\) vec/);

      const fnHover = hoverAt(3, 16);
      assert.ok(fnHover !== null);
      assert.match(fnHover.contents.value, /fn vec.make\(x: i32, y: i32\) -> i32/);

      // `vec.Vec3` struct literal type.
      const structHover = hoverAt(4, 16);
      assert.ok(structHover !== null);
      assert.match(structHover.contents.value, /\(struct\) vec.Vec3/);
      assert.match(structHover.contents.value, /a: i32/);

      // `vec.Color.Red` as a value.
      const variantHover = hoverAt(5, 23);
      assert.ok(variantHover !== null);
      assert.match(variantHover.contents.value, /vec.Color.Red/);

      // In a pattern: the module segment and the variant.
      const patternModuleHover = hoverAt(7, 5);
      assert.ok(patternModuleHover !== null);
      assert.match(patternModuleHover.contents.value, /\(module\) vec/);

      const patternVariantHover = hoverAt(7, 17);
      assert.ok(patternVariantHover !== null);
      assert.match(patternVariantHover.contents.value, /vec.Color.Red/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("definition on a qualified function, type, enum, and variant lands in the imported file", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withProject([
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let n = vec.make(20, 22);",
      "  let v: vec.Vec3 = vec.Vec3 { a: 1, b: 2, c: 3 };",
      "  let e = vec.Color.Red;",
      "  let m = match e {",
      "    vec.Color.Red => 1,",
      "    vec.Color.Green => 2,",
      "  };",
      "  n + v.a + m",
      "}",
    ]);
    try {
      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

      const defAt = (line: number, character: number): LspLocation | null =>
        h.request("textDocument/definition", {
          textDocument: { uri },
          position: { line, character },
        }).result as LspLocation | null;

      // `make` in `vec.make(20, 22)` -> `pub fn make` at vec.rho line 7.
      const fnDef = defAt(3, 16);
      assert.ok(fnDef !== null);
      assert.equal(fnDef.uri, vecUri);
      assert.deepEqual(fnDef.range, {
        start: { line: 7, character: 7 },
        end: { line: 7, character: 11 },
      });

      // `Vec3` in the type annotation `let v: vec.Vec3` -> the struct decl.
      const typeDef = defAt(4, 15);
      assert.ok(typeDef !== null);
      assert.equal(typeDef.uri, vecUri);
      assert.deepEqual(typeDef.range, {
        start: { line: 0, character: 11 },
        end: { line: 0, character: 15 },
      });

      // `Vec3` in the struct literal `vec.Vec3 { ... }` -> the same decl.
      const litDef = defAt(4, 27);
      assert.ok(litDef !== null);
      assert.equal(litDef.uri, vecUri);
      assert.deepEqual(litDef.range, {
        start: { line: 0, character: 11 },
        end: { line: 0, character: 15 },
      });

      // `Color` in the value `vec.Color.Red` -> the enum decl.
      const enumDef = defAt(5, 16);
      assert.ok(enumDef !== null);
      assert.equal(enumDef.uri, vecUri);
      assert.deepEqual(enumDef.range, {
        start: { line: 2, character: 9 },
        end: { line: 2, character: 14 },
      });

      // `Red` in the same path -> the variant decl.
      const variantDef = defAt(5, 21);
      assert.ok(variantDef !== null);
      assert.equal(variantDef.uri, vecUri);
      assert.deepEqual(variantDef.range, {
        start: { line: 3, character: 2 },
        end: { line: 3, character: 5 },
      });

      // In a match pattern: `Color` (the pre-joined `vec.Color` name) and `Red`.
      const patternEnumDef = defAt(7, 11);
      assert.ok(patternEnumDef !== null);
      assert.equal(patternEnumDef.uri, vecUri);
      assert.deepEqual(patternEnumDef.range, {
        start: { line: 2, character: 9 },
        end: { line: 2, character: 14 },
      });

      const patternVariantDef = defAt(7, 15);
      assert.ok(patternVariantDef !== null);
      assert.equal(patternVariantDef.uri, vecUri);
      assert.deepEqual(patternVariantDef.range, {
        start: { line: 3, character: 2 },
        end: { line: 3, character: 5 },
      });

      // Same-file definitions in the importing file are untouched.
      const localDef = defAt(10, 2);
      assert.ok(localDef !== null);
      assert.equal(localDef.uri, uri);
      assert.deepEqual(localDef.range, {
        start: { line: 3, character: 6 },
        end: { line: 3, character: 7 },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("definition on the module segment and on the import line opens the imported file", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withProject([
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let n = vec.make(20, 22);",
      "  let v: vec.Vec3 = vec.Vec3 { a: 1, b: 2, c: 3 };",
      "  n + v.a",
      "}",
    ]);
    try {
      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });

      const defAt = (line: number, character: number): LspLocation | null =>
        h.request("textDocument/definition", {
          textDocument: { uri },
          position: { line, character },
        }).result as LspLocation | null;

      const fileTop = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

      // The module segment of a qualified reference, in every position kind:
      // call callee, type annotation, struct literal.
      for (const [line, character] of [
        [3, 11],
        [4, 10],
        [4, 22],
      ] as const) {
        const loc = defAt(line, character);
        assert.ok(loc !== null, `expected a location at ${line}:${character}`);
        assert.equal(loc.uri, vecUri);
        assert.deepEqual(loc.range, fileTop);
      }

      // The `import` keyword and the path string both open the imported file.
      const keywordDef = defAt(0, 2);
      assert.ok(keywordDef !== null);
      assert.equal(keywordDef.uri, vecUri);
      assert.deepEqual(keywordDef.range, fileTop);

      const pathDef = defAt(0, 10);
      assert.ok(pathDef !== null);
      assert.equal(pathDef.uri, vecUri);
      assert.deepEqual(pathDef.range, fileTop);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("definition on a generic function instantiated across modules lands on the generic", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withProject([
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let n = vec.pick(true, 1, 2);",
      '  let s = vec.pick(false, "ab", "cd");',
      "  n + s.len()",
      "}",
    ]);
    try {
      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });
      // Both instantiations (i32 and string) type-check across the boundary.
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

      const defAt = (line: number, character: number): LspLocation | null =>
        h.request("textDocument/definition", {
          textDocument: { uri },
          position: { line, character },
        }).result as LspLocation | null;

      // Each use site jumps to the one generic declaration, not an instance.
      for (const line of [3, 4]) {
        const loc = defAt(line, 16);
        assert.ok(loc !== null, `expected a location on line ${line}`);
        assert.equal(loc.uri, vecUri);
        assert.deepEqual(loc.range, {
          start: { line: 11, character: 7 },
          end: { line: 11, character: 11 },
        });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("definition with a missing import file returns no location and keeps serving", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-"));
    try {
      const main = [
        'import "ghost";',
        "",
        "fn main() -> i32 {",
        "  let x = ghost.probe(1);",
        "  x",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), `${main}\n`);
      const uri = pathToFileURL(join(dir, "main.rho")).href;

      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });

      const defAt = (line: number, character: number): LspLocation | null =>
        h.request("textDocument/definition", {
          textDocument: { uri },
          position: { line, character },
        }).result as LspLocation | null;

      // The import path string and the unresolvable qualified reference have
      // no target; the server answers null instead of crashing.
      assert.equal(defAt(0, 10), null);
      assert.equal(defAt(3, 11), null);
      assert.equal(defAt(3, 17), null);

      // Same-file definition still works next to the broken import.
      const localDef = defAt(4, 2);
      assert.ok(localDef !== null);
      assert.equal(localDef.uri, uri);
      assert.deepEqual(localDef.range, {
        start: { line: 3, character: 6 },
        end: { line: 3, character: 7 },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("definition on a module the file does not import returns no location", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-"));
    try {
      // vec.rho pulls in util.rho, so util is loaded in the project — but
      // main.rho imports only vec, and imports are not re-exported.
      writeFileSync(join(dir, "util.rho"), "fn answer() -> i32 {\n  return 42;\n}\n");
      writeFileSync(
        join(dir, "vec.rho"),
        'import "util";\n\nfn make(x: i32, y: i32) -> i32 {\n  return x + y;\n}\n',
      );
      const main = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let n = vec.make(1, 2);",
        "  let u = util.answer();",
        "  n + u",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), `${main}\n`);
      const uri = pathToFileURL(join(dir, "main.rho")).href;
      const vecUri = pathToFileURL(join(dir, "vec.rho")).href;

      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });

      const defAt = (line: number, character: number): LspLocation | null =>
        h.request("textDocument/definition", {
          textDocument: { uri },
          position: { line, character },
        }).result as LspLocation | null;

      // `util.answer` is the not-imported diagnostic case: null, no crash.
      assert.equal(defAt(4, 11), null);
      assert.equal(defAt(4, 18), null);

      // The imported module keeps resolving right next to it.
      assert.equal(defAt(0, 10)?.uri, vecUri);
      const fnDef = defAt(3, 16);
      assert.ok(fnDef !== null);
      assert.equal(fnDef.uri, vecUri);
      assert.deepEqual(fnDef.range, {
        start: { line: 2, character: 3 },
        end: { line: 2, character: 7 },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Rename, references & formatting
// ---------------------------------------------------------------------------

const SHADOW_URI = "file:///workspace/shadow.rho";
const SHADOW_SOURCE = [
  "struct Point {",                  //  0
  "  x: i32,",                       //  1
  "  y: i32,",                       //  2
  "}",                               //  3
  "",                                //  4
  "enum Color {",                    //  5
  "  Red,",                          //  6
  "  Green,",                        //  7
  "  Rgb(i32, i32),",                //  8
  "}",                               //  9
  "",                                // 10
  "fn add(a: i32, b: i32) -> i32 {", // 11
  "  a + b",                         // 12
  "}",                               // 13
  "",                                // 14
  "fn main() -> i32 {",              // 15
  "  let total = 1;",                // 16
  "  for i in 0..3 {",               // 17
  "    let total = i;",              // 18
  "    total + 0;",                  // 19
  "  }",                             // 20
  "  let f = fn(x: i32) -> i32 { total + x };", // 21
  "  let p = Point { x: 1, y: 2 };", // 22
  "  let c = Color.Red;",           // 23
  "  let m = match c {",             // 24
  "    Color.Red => 1,",            // 25
  "    Color.Rgb(r, g) => r + g,",  // 26
  "    _ => 0,",                     // 27
  "  };",                            // 28
  "  add(p.x, total);",              // 29
  "  println(m);",                   // 30
  "  m",                             // 31
  "}",                               // 32
  "",                                // 33
].join("\n");

function openShadow(h: TestHarness): void {
  h.notify("textDocument/didOpen", {
    textDocument: { uri: SHADOW_URI, languageId: "rho", version: 3, text: SHADOW_SOURCE },
  });
}

function prepareRename(h: TestHarness, line: number, character: number): PrepareRenameResult | null {
  return h.request("textDocument/prepareRename", {
    textDocument: { uri: SHADOW_URI },
    position: { line, character },
  }).result as PrepareRenameResult | null;
}

function rename(
  h: TestHarness,
  line: number,
  character: number,
  newName: string,
): JsonRpcResponse {
  return h.request("textDocument/rename", {
    textDocument: { uri: SHADOW_URI },
    position: { line, character },
    newName,
  });
}

/** Apply a WorkspaceEdit's edits to the source, the way an editor would. */
function applyEdits(source: string, edits: LspTextEdit[]): string {
  let out = source;
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i]!;
    const start = positionToOffset(source, edit.range.start);
    const end = positionToOffset(source, edit.range.end);
    out = out.slice(0, start) + edit.newText + out.slice(end);
  }
  return out;
}

describe("LSP prepareRename", () => {
  it("reports the range and placeholder of locals, declarations and variants", () => {
    const h = createHarness();
    openShadow(h);

    // The outer `let total` (line 16, columns 6..11).
    const local = prepareRename(h, 16, 7);
    assert.ok(local !== null);
    assert.equal(local.placeholder, "total");
    assert.deepEqual(local.range, {
      start: { line: 16, character: 6 },
      end: { line: 16, character: 11 },
    });

    // The declaration of `add`, from its own name and from the call site.
    for (const [line, character] of [[11, 4], [29, 3]] as const) {
      const fn = prepareRename(h, line, character);
      assert.ok(fn !== null, `expected prepareRename at ${line}:${character}`);
      assert.equal(fn.placeholder, "add");
      assert.deepEqual(fn.range, {
        start: { line: 11, character: 3 },
        end: { line: 11, character: 6 },
      });
    }

    // The enum variant, from the value `Color.Red` and from the match arm.
    for (const [line, character] of [[23, 17], [25, 12]] as const) {
      const variant = prepareRename(h, line, character);
      assert.ok(variant !== null, `expected prepareRename at ${line}:${character}`);
      assert.equal(variant.placeholder, "Red");
      assert.deepEqual(variant.range, {
        start: { line: 6, character: 2 },
        end: { line: 6, character: 5 },
      });
    }
  });

  it("refuses keywords, strings, fields, builtins and blank positions with null", () => {
    const h = createHarness();
    const source = [
      "struct Point {",
      "  x: i32,",
      "}",
      "",
      "fn main() -> i32 {",
      '  let s = "text";',
      "  let p = Point { x: 1 };",
      "  println(p.x);",
      "  p",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SHADOW_URI, languageId: "rho", version: 1, text: source },
    });

    assert.equal(prepareRename(h, 5, 2), null, "the `let` keyword is not renamable");
    assert.equal(prepareRename(h, 5, 12), null, "the string literal is not renamable");
    assert.equal(prepareRename(h, 1, 2), null, "a struct field declaration is not renamable");
    assert.equal(prepareRename(h, 6, 18), null, "a struct literal field is not renamable");
    assert.equal(prepareRename(h, 7, 4), null, "a builtin function is not renamable");
    assert.equal(prepareRename(h, 7, 12), null, "a field access is not renamable");
    assert.equal(prepareRename(h, 3, 0), null, "a blank line has nothing to rename");
    assert.equal(prepareRename(h, 99, 0), null, "a position past the file has nothing to rename");
  });
});

describe("LSP rename", () => {
  it("renames a shadowed local to exactly its own occurrences, edits sorted", () => {
    const h = createHarness();
    openShadow(h);

    const resp = rename(h, 16, 7, "sum");
    assert.equal(resp.error, undefined);
    const edit = resp.result as WorkspaceEdit | null;
    assert.ok(edit !== null);
    assert.equal(edit.documentChanges.length, 1);
    const change = edit.documentChanges[0]!;
    assert.equal(change.textDocument.uri, SHADOW_URI);
    assert.equal(change.textDocument.version, 3);

    // Declaration, the closure capture, and the argument — not the shadow.
    assert.deepEqual(
      change.edits.map((e) => e.range),
      [
        { start: { line: 16, character: 6 }, end: { line: 16, character: 11 } },
        { start: { line: 21, character: 30 }, end: { line: 21, character: 35 } },
        { start: { line: 29, character: 11 }, end: { line: 29, character: 16 } },
      ],
    );
    assert.ok(change.edits.every((e) => e.newText === "sum"));

    const renamed = applyEdits(SHADOW_SOURCE, change.edits);
    assert.match(renamed, /let sum = 1;/);
    assert.match(renamed, /\{ sum \+ x \}/);
    assert.match(renamed, /add\(p\.x, sum\);/);
    // The inner binding and its use keep their name.
    assert.match(renamed, /let total = i;/);
    assert.match(renamed, /    total \+ 0;/);
  });

  it("renaming from inside the shadow covers only the shadow", () => {
    const h = createHarness();
    openShadow(h);

    const resp = rename(h, 18, 9, "inner");
    const edit = resp.result as WorkspaceEdit | null;
    assert.ok(edit !== null);
    const edits = edit.documentChanges[0]!.edits;
    assert.deepEqual(
      edits.map((e) => e.range),
      [
        { start: { line: 18, character: 8 }, end: { line: 18, character: 13 } },
        { start: { line: 19, character: 4 }, end: { line: 19, character: 9 } },
      ],
    );
    const renamed = applyEdits(SHADOW_SOURCE, edits);
    assert.match(renamed, /let inner = i;/);
    assert.match(renamed, /    inner \+ 0;/);
    assert.match(renamed, /let total = 1;/, "the outer binding is untouched");
  });

  it("renaming from a closure capture resolves to the captured outer binding", () => {
    const h = createHarness();
    openShadow(h);

    const resp = rename(h, 21, 31, "kept");
    const edit = resp.result as WorkspaceEdit | null;
    assert.ok(edit !== null);
    const edits = edit.documentChanges[0]!.edits;
    assert.equal(edits.length, 3, "declaration, the capture, and the argument");
    const renamed = applyEdits(SHADOW_SOURCE, edits);
    assert.match(renamed, /\{ kept \+ x \}/);
    assert.match(renamed, /let total = i;/, "the shadow is untouched");
  });

  it("renames loop variables, pattern bindings, functions, types and variants", () => {
    const h = createHarness();
    openShadow(h);

    const editsOf = (line: number, character: number, newName: string): LspTextEdit[] => {
      const resp = rename(h, line, character, newName);
      assert.equal(resp.error, undefined);
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null, `expected a rename at ${line}:${character}`);
      return edit.documentChanges[0]!.edits;
    };

    // The loop variable: its header and its use in the body.
    const loop = editsOf(17, 6, "k");
    assert.deepEqual(loop.map((e) => e.range), [
      { start: { line: 17, character: 6 }, end: { line: 17, character: 7 } },
      { start: { line: 18, character: 16 }, end: { line: 18, character: 17 } },
    ]);

    // A match-arm pattern binding covers its own uses in the arm.
    const bound = editsOf(26, 14, "rr");
    assert.deepEqual(bound.map((e) => e.range), [
      { start: { line: 26, character: 14 }, end: { line: 26, character: 15 } },
      { start: { line: 26, character: 23 }, end: { line: 26, character: 24 } },
    ]);

    // The function: declaration and call site.
    const fn = editsOf(11, 4, "plus");
    assert.deepEqual(fn.map((e) => e.range), [
      { start: { line: 11, character: 3 }, end: { line: 11, character: 6 } },
      { start: { line: 29, character: 2 }, end: { line: 29, character: 5 } },
    ]);
    assert.match(applyEdits(SHADOW_SOURCE, fn), /plus\(p\.x, total\);/);

    // The struct, from its literal.
    const struct = editsOf(22, 11, "Pt");
    assert.deepEqual(struct.map((e) => e.range), [
      { start: { line: 0, character: 7 }, end: { line: 0, character: 12 } },
      { start: { line: 22, character: 10 }, end: { line: 22, character: 15 } },
    ]);

    // The enum, from a pattern's qualifier segment.
    const en = editsOf(25, 5, "Hue");
    assert.deepEqual(en.map((e) => e.range), [
      { start: { line: 5, character: 5 }, end: { line: 5, character: 10 } },
      { start: { line: 23, character: 10 }, end: { line: 23, character: 15 } },
      { start: { line: 25, character: 4 }, end: { line: 25, character: 9 } },
      { start: { line: 26, character: 4 }, end: { line: 26, character: 9 } },
    ]);

    // The variant: declaration, value use, pattern use.
    const variant = editsOf(6, 2, "Crimson");
    assert.deepEqual(variant.map((e) => e.range), [
      { start: { line: 6, character: 2 }, end: { line: 6, character: 5 } },
      { start: { line: 23, character: 16 }, end: { line: 23, character: 19 } },
      { start: { line: 25, character: 10 }, end: { line: 25, character: 13 } },
    ]);
    const recolored = applyEdits(SHADOW_SOURCE, variant);
    assert.match(recolored, /let c = Color.Crimson;/);
    assert.match(recolored, /    Color.Crimson => 1,/);
  });

  it("answers INVALID_PARAMS with the reason for an unusable new name", () => {
    const h = createHarness();
    openShadow(h);

    for (const newName of ["", "9x", "a-b", "with space", "fn", "let"]) {
      const resp = rename(h, 16, 7, newName);
      assert.ok(resp.error !== undefined, `expected an error for ${JSON.stringify(newName)}`);
      assert.equal(resp.error.code, JSON_RPC_ERROR_CODES.INVALID_PARAMS);
      assert.ok(resp.error.message.length > 0);
    }
    // The keyword case names the keyword; the identifier case names the input.
    const keyword = rename(h, 16, 7, "fn").error!;
    assert.match(keyword.message, /reserved keyword/);
    const ident = rename(h, 16, 7, "9x").error!;
    assert.match(ident.message, /not a valid identifier/);

    // The document keeps working after the refusals, unchanged.
    const after = rename(h, 16, 7, "sum");
    assert.equal(after.error, undefined);
  });

  it("answers null when the position is not renamable and keeps serving", () => {
    const h = createHarness();
    openShadow(h);

    const resp = rename(h, 5, 2, "anything"); // the `enum` keyword of line 5
    assert.equal(resp.error, undefined);
    assert.equal(resp.result, null);

    // On the string literal of another document state: equally null.
    h.notify("textDocument/didChange", {
      textDocument: { uri: SHADOW_URI, version: 4 },
      contentChanges: [{ text: 'fn main() -> i32 {\n  let s = "text";\n  0\n}\n' }],
    });
    const onString = h.request("textDocument/rename", {
      textDocument: { uri: SHADOW_URI },
      position: { line: 1, character: 12 },
      newName: "anything",
    });
    assert.equal(onString.result, null);
  });

  it("answers null for an unknown document and for a module segment", () => {
    const h = createHarness();

    // No didOpen yet.
    const unknown = h.request("textDocument/rename", {
      textDocument: { uri: "file:///workspace/never-opened.rho" },
      position: { line: 0, character: 0 },
      newName: "x",
    });
    assert.equal(unknown.result, null);
    assert.deepEqual(
      h.request("textDocument/references", {
        textDocument: { uri: "file:///workspace/never-opened.rho" },
        position: { line: 0, character: 0 },
        context: { includeDeclaration: true },
      }).result,
      [],
    );

    // The module segment of a qualified use names a file stem, not a symbol:
    // null, not a file rename pretending to be one. The item segment next to
    // it renames across the project (covered in the cross-file suite below).
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-rename-"));
    try {
      writeFileSync(
        join(dir, "vec.rho"),
        "fn make(x: i32, y: i32) -> i32 {\n  return x + y;\n}\n",
      );
      const main = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let n = vec.make(20, 22);",
        "  n",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), `${main}\n`);
      const uri = pathToFileURL(join(dir, "main.rho")).href;

      h.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
      });
      const moduleSegment = h.request("textDocument/rename", {
        textDocument: { uri },
        position: { line: 3, character: 11 },
        newName: "build",
      });
      assert.equal(moduleSegment.result, null);

      // Same-file rename still works next to the import: the local `n` of
      // `let n = ...` with its use in the tail.
      const local = h.request("textDocument/rename", {
        textDocument: { uri },
        position: { line: 4, character: 2 },
        newName: "seen",
      });
      const edit = local.result as WorkspaceEdit | null;
      assert.ok(edit !== null);
      assert.deepEqual(
        edit.documentChanges[0]!.edits.map((e) => e.range.start),
        [
          { line: 3, character: 6 },
          { line: 4, character: 2 },
        ],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("LSP references", () => {
  it("lists every reference in source order, honoring includeDeclaration", () => {
    const h = createHarness();
    openShadow(h);

    const references = (includeDeclaration: boolean): LspLocation[] =>
      h.request("textDocument/references", {
        textDocument: { uri: SHADOW_URI },
        position: { line: 16, character: 7 },
        context: { includeDeclaration },
      }).result as LspLocation[];

    const withDecl = references(true);
    assert.deepEqual(
      withDecl.map((loc) => loc.range.start),
      [
        { line: 16, character: 6 },
        { line: 21, character: 30 },
        { line: 29, character: 11 },
      ],
    );
    assert.ok(withDecl.every((loc) => loc.uri === SHADOW_URI));

    const withoutDecl = references(false);
    assert.deepEqual(withoutDecl.map((loc) => loc.range.start), [
      { line: 21, character: 30 },
      { line: 29, character: 11 },
    ]);
  });

  it("is shadowing-aware and defaults to including the declaration", () => {
    const h = createHarness();
    openShadow(h);

    // From the shadowed binding: two occurrences, declaration included even
    // without an explicit context.
    const refs = h.request("textDocument/references", {
      textDocument: { uri: SHADOW_URI },
      position: { line: 18, character: 9 },
    }).result as LspLocation[];
    assert.deepEqual(refs.map((loc) => loc.range.start), [
      { line: 18, character: 8 },
      { line: 19, character: 4 },
    ]);

    // A function: the declaration and the call site.
    const fnRefs = h.request("textDocument/references", {
      textDocument: { uri: SHADOW_URI },
      position: { line: 29, character: 3 },
      context: { includeDeclaration: true },
    }).result as LspLocation[];
    assert.deepEqual(fnRefs.map((loc) => loc.range.start), [
      { line: 11, character: 3 },
      { line: 29, character: 2 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Cross-file rename & references over the merged project tables
// ---------------------------------------------------------------------------

// vec.rho declares every renamable top-level kind, uses them inside its own
// file (the area impl calls `make` unqualified), and carries a local that
// shadows `make` — rename and references must leave that local alone.
const CROSS_VEC = [
  "pub struct Vec3 {",                                  //  0
  "  a: i32,",                                      //  1
  "  b: i32,",                                      //  2
  "}",                                              //  3
  "",                                               //  4
  "pub enum Color {",                                   //  5
  "  Red,",                                         //  6
  "  Green(i32),",                                  //  7
  "}",                                              //  8
  "",                                               //  9
  "pub trait Shape {",                                  // 10
  "  fn area(self) -> i32;",                        // 11
  "}",                                              // 12
  "",                                               // 13
  "pub fn make(x: i32, y: i32) -> i32 {",               // 14
  "  return x + y;",                                // 15
  "}",                                              // 16
  "",                                               // 17
  "pub fn pick[T](flag: bool, a: T, b: T) -> T {",      // 18
  "  let chosen = if flag { a } else { b };",       // 19
  "  chosen",                                       // 20
  "}",                                              // 21
  "",                                               // 22
  "impl Shape for Vec3 {",                          // 23
  "  fn area(self) -> i32 {",                       // 24
  "    self.a + make(self.a, self.b)",              // 25
  "  }",                                            // 26
  "}",                                              // 27
  "",                                               // 28
  "pub fn confuse() -> i32 {",                          // 29
  "  let make = 7;",                                // 30
  "  make + pick(true, 1, 2)",                      // 31
  "}",                                              // 32
].join("\n");

const CROSS_MAIN_LINES = [
  'import "vec";',                                              //  0
  "",                                                               //  1
  "fn main() -> i32 {",                                             //  2
  "  let n = vec.make(20, 22);",                                   //  3
  "  let v: vec.Vec3 = vec.Vec3 { a: 1, b: 2 };",                 //  4
  "  let s: dyn vec.Shape = vec.Vec3 { a: 3, b: 4 };",            //  5
  "  let e = vec.Color.Red;",                                     //  6
  "  let m = match e {",                                            //  7
  "    vec.Color.Red => 1,",                                      //  8
  "    vec.Color.Green(k) => k,",                                 //  9
  "  };",                                                           // 10
  "  let bigger = vec.pick(true, n, m);",                          // 11
  "  n + v.a + s.area() + m + bigger",                              // 12
  "}",                                                              // 13
];

describe("LSP cross-file rename and references", () => {
  /** A scratch project with vec.rho and the given main.rho, plus both URIs. */
  function withCrossProject(
    options?: { extraFiles?: Record<string, string>; mainLines?: string[] },
  ): {
    dir: string;
    main: string;
    vecUri: string;
    uri: string;
  } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-cross-"));
    writeFileSync(join(dir, "vec.rho"), CROSS_VEC);
    for (const [name, text] of Object.entries(options?.extraFiles ?? {})) {
      writeFileSync(join(dir, name), text);
    }
    const main = (options?.mainLines ?? CROSS_MAIN_LINES).join("\n");
    writeFileSync(join(dir, "main.rho"), `${main}\n`);
    return {
      dir,
      main,
      vecUri: pathToFileURL(join(dir, "vec.rho")).href,
      uri: pathToFileURL(join(dir, "main.rho")).href,
    };
  }

  function openMain(h: TestHarness, uri: string, main: string): void {
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: `${main}\n` },
    });
  }

  /** The single documentChanges entry for `uri`, with its file's edits. */
  function entryFor(
    edit: WorkspaceEdit,
    uri: string,
  ): { textDocument: { uri: string; version?: number }; edits: LspTextEdit[] } {
    const hit = edit.documentChanges.find((c) => c.textDocument.uri === uri);
    assert.ok(hit !== undefined, `expected a documentChanges entry for ${uri}`);
    return hit;
  }

  it("opens the fixture clean", () => {
    const h = createHarness();
    const { dir, uri, main } = withCrossProject();
    try {
      openMain(h, uri, main);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renames a function from its qualified use site across both files, and the renamed project compiles", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      const resp = h.request("textDocument/rename", {
        textDocument: { uri },
        position: positionOf(main, "make(20, 22)", "let n = "),
        newName: "build",
      });
      assert.equal(resp.error, undefined);
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null);
      assert.equal(edit.documentChanges.length, 2);

      // The open document: the one qualified use site, with its version.
      const mainEntry = entryFor(edit, uri);
      assert.equal(mainEntry.textDocument.version, 1);
      assert.equal(mainEntry.edits.length, 1);
      assert.equal(mainEntry.edits[0]!.newText, "build");

      // The declaring file: the declaration, the impl's unqualified call,
      // and no version (the file is not open).
      const vecEntry = entryFor(edit, vecUri);
      assert.equal(vecEntry.textDocument.version, undefined);
      assert.equal(vecEntry.edits.length, 2);

      const renamedMain = applyEdits(main, mainEntry.edits);
      const renamedVec = applyEdits(CROSS_VEC, vecEntry.edits);
      assert.match(renamedMain, /vec.build\(20, 22\)/);
      assert.match(renamedVec, /fn build\(x: i32, y: i32\) -> i32/);
      assert.match(renamedVec, /self\.a \+ build\(self\.a, self\.b\)/);
      // The shadowing local of the same name keeps its name.
      assert.match(renamedVec, /let make = 7;/);
      assert.match(renamedVec, /make \+ pick\(true, 1, 2\)/);

      // The renamed project is a legal project: it type-checks clean.
      const recheck = checkProject(renamedMain, {
        path: "main.rho",
        resolve: (path) => (path === "vec.rho" ? renamedVec : null),
      });
      assert.deepEqual(
        recheck.diagnostics.filter((d) => d.severity === "error"),
        [],
        JSON.stringify(recheck.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renames a struct from its type annotation and its literal together", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      const resp = h.request("textDocument/rename", {
        textDocument: { uri },
        position: positionOf(main, "Vec3 =", "let v: vec."),
        newName: "Point",
      });
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null);

      const renamedMain = applyEdits(main, entryFor(edit, uri).edits);
      assert.match(renamedMain, /let v: vec.Point = vec.Point \{ a: 1, b: 2 \};/);
      assert.match(renamedMain, /let s: dyn vec.Shape = vec.Point \{ a: 3, b: 4 \};/, "the other literal follows");

      const renamedVec = applyEdits(CROSS_VEC, entryFor(edit, vecUri).edits);
      assert.match(renamedVec, /struct Point \{/);
      assert.match(renamedVec, /impl Shape for Point \{/);

      const recheck = checkProject(renamedMain, {
        path: "main.rho",
        resolve: (path) => (path === "vec.rho" ? renamedVec : null),
      });
      assert.deepEqual(
        recheck.diagnostics.filter((d) => d.severity === "error"),
        [],
        JSON.stringify(recheck.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renames an associated type through the projection, its bindings and the bound constraint", () => {
    const h = createHarness();
    const src = [
      "trait Buf { const CAP: i32; type Page; }",
      "struct Ring { n: i32 }",
      "struct Chip { m: i32 }",
      "impl Buf for Ring { const CAP: i32 = 4; type Page = i64; }",
      "impl Buf for Chip { const CAP: i32 = 8; type Page = i64; }",
      "fn zeros[T: Buf[Page = i64]]() -> f64 {",
      "  let mut a: [f32; T.CAP] = [1.0; T.CAP];",
      "  let mut p: T.Page = 7;",
      "  a[0] += p as f32;",
      "  a[0] as f64",
      "}",
      "fn main() -> i32 { println(\"${zeros[Ring]()}${zeros[Chip]()}\"); 0 }",
    ].join("\n");
    const uri = "file:///workspace/assoc.rho";
    const open = (harness: ReturnType<typeof createHarness>): void => {
      harness.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: src },
      });
    };
    open(h);

    // From the trait's own requirement (`type Page;`): the requirement, both
    // impls' bindings, the bound's constraint and the body's projection all
    // rename together — the checker's use records, not a name match.
    const resp = h.request("textDocument/rename", {
      textDocument: { uri },
      position: positionOf(src, "Page;", "trait Buf { const CAP: i32; type "),
      newName: "Leaf",
    });
    const edit = resp.result as WorkspaceEdit | null;
    assert.ok(edit !== null);
    const edits = entryFor(edit, uri).edits;
    assert.equal(edits.length, 5, JSON.stringify(edit));
    assert.ok(edits.every((e) => e.newText === "Leaf"));

    const renamed = applyEdits(src, edits);
    assert.match(renamed, /trait Buf \{ const CAP: i32; type Leaf; \}/);
    assert.match(renamed, /impl Buf for Ring \{ const CAP: i32 = 4; type Leaf = i64; \}/);
    assert.match(renamed, /impl Buf for Chip \{ const CAP: i32 = 8; type Leaf = i64; \}/);
    assert.match(renamed, /fn zeros\[T: Buf\[Leaf = i64\]\]/);
    assert.match(renamed, /let mut p: T.Leaf = 7;/);
    assert.match(renamed, /T\.CAP/, "the const member keeps its name");

    // The renamed program compiles clean.
    const recheck = check(renamed);
    assert.deepEqual(
      recheck.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(recheck.diagnostics),
    );

    // The same rename from the projection site answers identically.
    const h2 = createHarness();
    open(h2);
    const resp2 = h2.request("textDocument/rename", {
      textDocument: { uri },
      position: positionOf(src, "Page = 7;", "let mut p: T."),
      newName: "Leaf",
    });
    const edit2 = resp2.result as WorkspaceEdit | null;
    assert.ok(edit2 !== null);
    assert.equal(entryFor(edit2, uri).edits.length, 5);

    // A document highlight at the projection covers the same five sites.
    const hl = h.request("textDocument/documentHighlight", {
      textDocument: { uri },
      position: positionOf(src, "Page = 7;", "let mut p: T."),
    });
    const highlights = hl.result as Array<{ range: { start: { line: number; character: number } } }> | null;
    assert.ok(highlights !== null);
    assert.equal(highlights.length, 5);
  });

  it("renames an enum from a pattern qualifier and every variant use follows", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      // From the `Color` segment of the match arm's `vec.Color.Red`.
      const resp = h.request("textDocument/rename", {
        textDocument: { uri },
        position: positionOf(main, "Color.Red => 1,", "    "),
        newName: "Hue",
      });
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null);

      const renamedMain = applyEdits(main, entryFor(edit, uri).edits);
      assert.match(renamedMain, /let e = vec.Hue.Red;/);
      assert.match(renamedMain, /    vec.Hue.Red => 1,/);
      assert.match(renamedMain, /    vec.Hue.Green\(k\) => k,/);
      assert.match(renamedMain, /let v: vec.Vec3 =/, "the struct keeps its name");

      const renamedVec = applyEdits(CROSS_VEC, entryFor(edit, vecUri).edits);
      assert.match(renamedVec, /enum Hue \{/);
      assert.match(renamedVec, /  Red,/, "the variants keep their names");

      const recheck = checkProject(renamedMain, {
        path: "main.rho",
        resolve: (path) => (path === "vec.rho" ? renamedVec : null),
      });
      assert.deepEqual(
        recheck.diagnostics.filter((d) => d.severity === "error"),
        [],
        JSON.stringify(recheck.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renames a variant from its qualified value, in values and patterns alike", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      const resp = h.request("textDocument/rename", {
        textDocument: { uri },
        position: positionOf(main, "Red;", "let e = vec.Color."),
        newName: "Crimson",
      });
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null);

      const renamedMain = applyEdits(main, entryFor(edit, uri).edits);
      assert.match(renamedMain, /let e = vec.Color.Crimson;/);
      assert.match(renamedMain, /    vec.Color.Crimson => 1,/);
      assert.match(renamedMain, /    vec.Color.Green\(k\) => k,/, "the sibling variant stays");

      const renamedVec = applyEdits(CROSS_VEC, entryFor(edit, vecUri).edits);
      assert.match(renamedVec, /  Crimson,/);
      assert.match(renamedVec, /  Green\(i32\),/, "the sibling variant stays");

      const recheck = checkProject(renamedMain, {
        path: "main.rho",
        resolve: (path) => (path === "vec.rho" ? renamedVec : null),
      });
      assert.deepEqual(
        recheck.diagnostics.filter((d) => d.severity === "error"),
        [],
        JSON.stringify(recheck.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renames a trait from a dyn use, and the impl header follows", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      const resp = h.request("textDocument/rename", {
        textDocument: { uri },
        position: positionOf(main, "Shape =", "let s: dyn vec."),
        newName: "Figured",
      });
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null);

      const renamedMain = applyEdits(main, entryFor(edit, uri).edits);
      assert.match(renamedMain, /let s: dyn vec.Figured = /);
      assert.match(renamedMain, /s\.area\(\)/, "the method call keeps its name");

      const renamedVec = applyEdits(CROSS_VEC, entryFor(edit, vecUri).edits);
      assert.match(renamedVec, /trait Figured \{/);
      assert.match(renamedVec, /impl Figured for Vec3 \{/);
      assert.match(renamedVec, /fn area\(self\) -> i32 {/, "the method keeps its name");

      const recheck = checkProject(renamedMain, {
        path: "main.rho",
        resolve: (path) => (path === "vec.rho" ? renamedVec : null),
      });
      assert.deepEqual(
        recheck.diagnostics.filter((d) => d.severity === "error"),
        [],
        JSON.stringify(recheck.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("references list every site in both files, honoring includeDeclaration", () => {
    const h = createHarness();
    const { dir, uri, vecUri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      const refsAt = (includeDeclaration: boolean): LspLocation[] =>
        h.request("textDocument/references", {
          textDocument: { uri },
          position: positionOf(main, "make(20, 22)", "let n = "),
          context: { includeDeclaration },
        }).result as LspLocation[];

      // File order (the open document first), then source order: the use in
      // main, then vec's declaration and the impl's unqualified call. The
      // shadowing local is not a reference.
      const all = refsAt(true);
      assert.equal(all.length, 3);
      assert.equal(all[0]!.uri, uri);
      assert.equal(all[1]!.uri, vecUri);
      assert.equal(all[2]!.uri, vecUri);
      const vecRefs = all.slice(1);
      assert.deepEqual(
        vecRefs.map((loc) => [loc.range.start.line, loc.range.start.character]),
        [
          [14, positionOf(CROSS_VEC, "make", "fn ").character],
          [25, positionOf(CROSS_VEC, "make(", "self.a + ").character],
        ],
      );

      // Without the declaration: the two uses only.
      const uses = refsAt(false);
      assert.equal(uses.length, 2);
      assert.equal(uses[0]!.uri, uri);
      assert.equal(uses[1]!.uri, vecUri);

      // References resolve the same way for a generic: its declaration, the
      // internal call inside vec's `confuse`, and the qualified use here.
      const pickRefs = h.request("textDocument/references", {
        textDocument: { uri },
        position: positionOf(main, "pick(true, n, m)", "let bigger = "),
        context: { includeDeclaration: true },
      }).result as LspLocation[];
      assert.equal(pickRefs.length, 3);
      assert.deepEqual(
        pickRefs.map((loc) => [loc.uri === uri, loc.range.start.line]),
        [
          [true, 11],
          [false, 18],
          [false, 31],
        ],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prepareRename on a qualified use offers the occurrence with the declaration's name", () => {
    const h = createHarness();
    const { dir, uri, main } = withCrossProject();
    try {
      openMain(h, uri, main);

      const resp = h.request("textDocument/prepareRename", {
        textDocument: { uri },
        position: positionOf(main, "make(20, 22)", "let n = "),
      }).result as PrepareRenameResult | null;
      assert.ok(resp !== null);
      assert.equal(resp.placeholder, "make");
      // The occurrence in the open document, not the declaration in vec.rho:
      // only these coordinates are visible to the client.
      const makeStart = positionOf(main, "make(20, 22)", "let n = ");
      assert.deepEqual(resp.range, {
        start: { line: makeStart.line, character: makeStart.character },
        end: { line: makeStart.line, character: makeStart.character + "make".length },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("another module's same-named function never joins the rename", () => {
    const h = createHarness();
    const UTIL = [
      "pub fn make(x: i32) -> i32 {",
      "  return x;",
      "}",
    ].join("\n");
    // This vec.rho imports util and uses both `make`s side by side: its own
    // unqualified and util's qualified.
    const VEC_WITH_UTIL = [
      'import "util";',
      "",
      "pub fn make(x: i32, y: i32) -> i32 {",
      "  return x + y;",
      "}",
      "",
      "fn useBoth() -> i32 {",
      "  make(1, 2) + util.make(3)",
      "}",
    ].join("\n");
    // A main that only exercises `make`, so the slim vec.rho serves it.
    const SMALL_MAIN = [
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let n = vec.make(20, 22);",
      "  n",
      "}",
    ];
    const { dir, uri, vecUri, main } = withCrossProject({
      extraFiles: { "util.rho": UTIL, "vec.rho": VEC_WITH_UTIL },
      mainLines: SMALL_MAIN,
    });
    const utilUri = pathToFileURL(join(dir, "util.rho")).href;
    try {
      openMain(h, uri, main);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, []);

      const resp = h.request("textDocument/rename", {
        textDocument: { uri },
        position: positionOf(main, "make(20, 22)", "let n = "),
        newName: "build",
      });
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null);
      // Exactly two files: the open document and vec.rho — never util.rho.
      assert.deepEqual(
        edit.documentChanges.map((c) => c.textDocument.uri),
        [uri, vecUri],
      );
      // vec.rho: its declaration plus the unqualified own call in useBoth —
      // the `make` segment of `util.make(3)` keeps its name.
      const vecEdits = applyEdits(VEC_WITH_UTIL, entryFor(edit, vecUri).edits);
      assert.equal(entryFor(edit, vecUri).edits.length, 2);
      assert.match(vecEdits, /fn build\(x: i32, y: i32\) -> i32/);
      assert.match(vecEdits, /build\(1, 2\) \+ util.make\(3\)/);
      assert.equal(
        edit.documentChanges.some((c) => c.textDocument.uri === utilUri),
        false,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("LSP formatting", () => {
  it("returns one whole-document edit with the formatter's output", () => {
    const h = createHarness();
    const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SHADOW_URI, languageId: "rho", version: 1, text: messy },
    });

    const resp = h.request("textDocument/formatting", {
      textDocument: { uri: SHADOW_URI },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.equal(resp.error, undefined);
    const edits = resp.result as LspTextEdit[] | null;
    assert.ok(edits !== null);
    assert.equal(edits.length, 1);
    const edit = edits[0]!;
    assert.deepEqual(edit.range.start, { line: 0, character: 0 });
    assert.deepEqual(edit.range.end, { line: 4, character: 0 });
    assert.equal(edit.newText, formatResult(messy).text);

    // Formatting the result again changes nothing.
    h.notify("textDocument/didChange", {
      textDocument: { uri: SHADOW_URI, version: 2 },
      contentChanges: [{ text: edit.newText }],
    });
    const again = h.request("textDocument/formatting", {
      textDocument: { uri: SHADOW_URI },
      options: { tabSize: 2, insertSpaces: true },
    }).result as LspTextEdit[] | null;
    assert.deepEqual(again, []);
  });

  it("keeps comments and never drops an unplaceable one", () => {
    const h = createHarness();
    const commented = [
      "fn main() -> i32 {",
      "  // own line",
      "  let x = 1; // trailing",
      "  x",
      "}",
      "",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SHADOW_URI, languageId: "rho", version: 1, text: commented },
    });

    const edits = h.request("textDocument/formatting", {
      textDocument: { uri: SHADOW_URI },
      options: { tabSize: 2, insertSpaces: true },
    }).result as LspTextEdit[] | null;
    assert.ok(edits !== null, "a comment-ful but placeable program formats");
    const formatted = edits.length === 1 ? edits[0]!.newText : commented;
    assert.match(formatted, /\/\/ own line/);
    assert.match(formatted, /\/\/ trailing/);

    // A comment the printer cannot place: the source comes back untouched.
    const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
    h.notify("textDocument/didChange", {
      textDocument: { uri: SHADOW_URI, version: 2 },
      contentChanges: [{ text: unplaceable }],
    });
    const refused = h.request("textDocument/formatting", {
      textDocument: { uri: SHADOW_URI },
      options: { tabSize: 2, insertSpaces: true },
    }).result as LspTextEdit[] | null;
    assert.equal(refused, null, "the formatter must refuse rather than move or drop the comment");
  });

  it("refuses a program that does not parse and answers null for unknown documents", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: SHADOW_URI,
        languageId: "rho",
        version: 1,
        text: "fn f( { return 1; }\n",
      },
    });
    assert.equal(
      h.request("textDocument/formatting", {
        textDocument: { uri: SHADOW_URI },
        options: { tabSize: 2, insertSpaces: true },
      }).result,
      null,
    );

    assert.equal(
      h.request("textDocument/formatting", {
        textDocument: { uri: "file:///workspace/never-opened.rho" },
        options: { tabSize: 2, insertSpaces: true },
      }).result,
      null,
    );
  });
});

describe("LSP documentHighlight", () => {
  const HIGHLIGHT_URI = "file:///workspace/highlight.rho";
  const HIGHLIGHT_SOURCE = [
    "fn main() -> i32 {",
    "  let mut total = 0;",
    "  total += 1;",
    "  let other = 2;",
    "  other = other + total;",
    "  total",
    "}",
  ].join("\n");

  const openHighlight = (h: TestHarness): void => {
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: HIGHLIGHT_URI,
        languageId: "rho",
        version: 1,
        text: HIGHLIGHT_SOURCE,
      },
    });
  };

  /** The highlights at `position`, mapped back to their source text. */
  const highlightsAt = (
    h: TestHarness,
    uri: string,
    source: string,
    position: LspPosition,
  ): Array<{ text: string; kind?: number }> => {
    const result = h.request("textDocument/documentHighlight", {
      textDocument: { uri },
      position,
    }).result as Array<{ range: LspRange; kind?: number }>;
    return result.map((highlight) => {
      const found = {
        text: source.slice(
          positionToOffset(source, highlight.range.start),
          positionToOffset(source, highlight.range.end),
        ),
      };
      return highlight.kind !== undefined ? { ...found, kind: highlight.kind } : found;
    });
  };

  it("classifies let bindings and assignment targets as writes and uses as reads", () => {
    const h = createHarness();
    openHighlight(h);

    // Caret on the `let mut total` name: the binding is a write, the `+=`
    // target is a write, and the two plain uses are reads.
    const decl = highlightsAt(h, HIGHLIGHT_URI, HIGHLIGHT_SOURCE, positionOf(HIGHLIGHT_SOURCE, "total"));
    assert.deepEqual(decl, [
      { text: "total", kind: DocumentHighlightKind.Write },
      { text: "total", kind: DocumentHighlightKind.Write },
      { text: "total", kind: DocumentHighlightKind.Read },
      { text: "total", kind: DocumentHighlightKind.Read },
    ]);

    // Caret on the assignment target of `other = other + total;`: the left
    // name is a write, the occurrence inside the value is a read.
    const target = highlightsAt(
      h,
      HIGHLIGHT_URI,
      HIGHLIGHT_SOURCE,
      positionOf(HIGHLIGHT_SOURCE, "other = other"),
    );
    assert.deepEqual(target, [
      { text: "other", kind: DocumentHighlightKind.Write },
      { text: "other", kind: DocumentHighlightKind.Write },
      { text: "other", kind: DocumentHighlightKind.Read },
    ]);

    // A declaration name with no value uses carries no kind at all.
    assert.deepEqual(
      highlightsAt(h, HIGHLIGHT_URI, HIGHLIGHT_SOURCE, positionOf(HIGHLIGHT_SOURCE, "main")),
      [{ text: "main" }],
    );
  });

  it("is shadowing-aware: a shadowed binding and its shadow highlight separately", () => {
    const shadowUri = "file:///workspace/highlight-shadow.rho";
    const SHADOW_SOURCE = [
      "fn main() -> i32 {",
      "  let n = 1;",
      "  let n = 2;",
      "  n",
      "}",
    ].join("\n");
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: shadowUri, languageId: "rho", version: 1, text: SHADOW_SOURCE },
    });

    // The outer binding: the uses below are the inner shadow's.
    assert.deepEqual(
      highlightsAt(h, shadowUri, SHADOW_SOURCE, positionOf(SHADOW_SOURCE, "n = 1")),
      [{ text: "n", kind: DocumentHighlightKind.Write }],
    );
    // The shadow: its own declaration and its use.
    assert.deepEqual(
      highlightsAt(h, shadowUri, SHADOW_SOURCE, positionOf(SHADOW_SOURCE, "n = 2")),
      [
        { text: "n", kind: DocumentHighlightKind.Write },
        { text: "n", kind: DocumentHighlightKind.Read },
      ],
    );
  });

  it("answers nothing for keywords, literals, fields, and unknown documents", () => {
    const h = createHarness();
    openHighlight(h);
    assert.deepEqual(
      highlightsAt(h, HIGHLIGHT_URI, HIGHLIGHT_SOURCE, positionOf(HIGHLIGHT_SOURCE, "let mut")),
      [],
      "a keyword is not a symbol",
    );
    assert.deepEqual(
      highlightsAt(h, HIGHLIGHT_URI, HIGHLIGHT_SOURCE, positionOf(HIGHLIGHT_SOURCE, "= 2;")),
      [],
      "a literal is not a symbol",
    );

    const fieldsUri = "file:///workspace/highlight-fields.rho";
    const FIELDS_SOURCE = [
      "struct Point { x: i32 }",
      "fn main() -> i32 {",
      "  let p = Point { x: 1 };",
      "  p.x",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: fieldsUri, languageId: "rho", version: 1, text: FIELDS_SOURCE },
    });
    assert.deepEqual(
      highlightsAt(h, fieldsUri, FIELDS_SOURCE, positionOf(FIELDS_SOURCE, "x", "  p.")),
      [],
      "a field access resolves to no highlightable declaration",
    );

    assert.deepEqual(
      highlightsAt(h, "file:///workspace/never-opened.rho", "", { line: 0, character: 0 }),
      [],
    );
  });
});

describe("LSP completion: receiver methods", () => {
  const METHODS_URI = "file:///workspace/methods.rho";
  const METHODS_SOURCE = [
    "struct Counter {",
    "  n: i32,",
    "}",
    "",
    "impl Counter {",
    "  fn bump(self) -> i32 {",
    "    self.n + 1",
    "  }",
    "  fn add(self, by: i32) -> i32 {",
    "    self.n + by",
    "  }",
    "}",
    "",
    "enum Color {",
    "  Red,",
    "}",
    "",
    "impl Color {",
    "  fn mix(self, other: Color) -> Color {",
    "    other",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let c = Counter { n: 1 };",
    "  let d = c.bump();",
    "  let col: Color = Color.Red;",
    "  let m = col.mix(col);",
    "  let s = \"abc\";",
    "  let sl = s.len();",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    "  let mut map: Map[string, i32] = Map.new();",
    "  map.set(\"k\", 1);",
    "  let mut set: Set[bool] = Set.new();",
    "  set.add(true);",
    "  let mut b = Bytes.new();",
    "  b.push(65);",
    "  0",
    "}",
  ].join("\n");

  const openMethods = (h: TestHarness): void => {
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: METHODS_URI,
        languageId: "rho",
        version: 1,
        text: METHODS_SOURCE,
      },
    });
  };

  const completionsAt = (h: TestHarness, position: LspPosition): CompletionItem[] =>
    h.request("textDocument/completion", {
      textDocument: { uri: METHODS_URI },
      position,
    }).result as CompletionItem[];

  it("completes struct fields and impl methods on a struct receiver, self omitted", () => {
    const h = createHarness();
    openMethods(h);

    // Caret at the start of the member name after `c.`: the fields come
    // first, then the impl methods of every impl block.
    const items = completionsAt(h, positionOf(METHODS_SOURCE, "bump", "let d = c."));
    assert.deepEqual(items.map((item) => item.label), ["n", "bump", "add"]);
    assert.equal(items[0]!.kind, CompletionItemKind.Field);
    assert.equal(items[0]!.detail, "i32");
    assert.equal(items[1]!.kind, CompletionItemKind.Method);
    assert.equal(items[1]!.detail, "fn bump() -> i32");
    assert.equal(items[2]!.detail, "fn add(by: i32) -> i32");

    // Caret at the end of a partially typed member: filtered to the prefix.
    const filtered = completionsAt(h, positionOf(METHODS_SOURCE, "(", "let d = c.bump"));
    assert.deepEqual(filtered.map((item) => item.label), ["bump"]);
  });

  it("completes builtin methods with the receiver's concrete type arguments", () => {
    const h = createHarness();
    openMethods(h);

    const stringItems = completionsAt(h, positionOf(METHODS_SOURCE, "len", "let sl = s."));
    // The byte surface (byteLen/byteAt/sliceBytes/charIndexAt — the
    // constant-time character access landing's method-table rows) rides the
    // original five in the registry's own order, the playground pin's twin.
    assert.deepEqual(stringItems.map((item) => item.label), [
      "len",
      "byteLen",
      "chars",
      "charAt",
      "charsCount",
      "byteAt",
      "sliceBytes",
      "charIndexAt",
      "intoBytes",
    ]);
    assert.equal(stringItems[0]!.kind, CompletionItemKind.Method);
    assert.equal(stringItems[0]!.detail, "fn len() -> i32");
    assert.equal(stringItems[2]!.detail, "fn chars() -> Array[char]");
    assert.equal(stringItems[4]!.detail, "fn charsCount() -> i32");
    assert.equal(stringItems[5]!.detail, "fn byteAt(index: i32) -> byte");
    assert.equal(stringItems[8]!.detail, "fn intoBytes() -> Bytes");

    const arrayItems = completionsAt(h, positionOf(METHODS_SOURCE, "push", "a."));
    assert.deepEqual(arrayItems.map((item) => item.label), [
      "push",
      "pop",
      "get",
      "getUnchecked",
      "set",
      "setUnchecked",
      "insert",
      "removeAt",
      "contains",
      "indexOf",
      "first",
      "last",
      "clear",
      "truncate",
      "len",
    ]);
    assert.equal(arrayItems[0]!.detail, "fn push(value: i32) -> unit");
    assert.equal(arrayItems[1]!.detail, "fn pop() -> i32");
    assert.equal(arrayItems[3]!.detail, "fn getUnchecked(index: i32) -> i32");
    assert.equal(arrayItems[5]!.detail, "fn setUnchecked(index: i32, value: i32) -> unit");
    // The 1.4 method additions, with the receiver's element type
    // substituted for T in every signature position.
    assert.equal(arrayItems[6]!.detail, "fn insert(at: i32, value: i32) -> unit");
    assert.equal(arrayItems[7]!.detail, "fn removeAt(at: i32) -> i32");
    assert.equal(arrayItems[8]!.detail, "fn contains(value: i32) -> bool");
    assert.equal(arrayItems[9]!.detail, "fn indexOf(value: i32) -> i32");
    assert.equal(arrayItems[10]!.detail, "fn first() -> Option[i32]");
    assert.equal(arrayItems[11]!.detail, "fn last() -> Option[i32]");
    assert.equal(arrayItems[12]!.detail, "fn clear() -> unit");
    assert.equal(arrayItems[13]!.detail, "fn truncate(n: i32) -> unit");
    assert.equal(arrayItems[14]!.detail, "fn len() -> i32");

    const mapItems = completionsAt(h, positionOf(METHODS_SOURCE, "set", "map."));
    assert.deepEqual(mapItems.map((item) => item.label), [
      "set",
      "get",
      "getOr",
      "getOrInit",
      "has",
      "remove",
      "len",
      "keys",
      "values",
    ]);
    assert.equal(mapItems[0]!.detail, "fn set(key: string, value: i32) -> unit");
    assert.equal(mapItems[1]!.detail, "fn get(key: string) -> Option[i32]");
    assert.equal(mapItems[2]!.detail, "fn getOr(key: string, fallback: i32) -> i32");
    assert.equal(mapItems[3]!.detail, "fn getOrInit(key: string, build: fn() -> i32) -> i32");
    assert.equal(mapItems[7]!.detail, "fn keys() -> Array[string]");

    const setItems = completionsAt(h, positionOf(METHODS_SOURCE, "add", "set."));
    assert.deepEqual(setItems.map((item) => item.label), ["add", "has", "remove", "len"]);
    assert.equal(setItems[0]!.detail, "fn add(value: bool) -> unit");

    const bytesItems = completionsAt(h, positionOf(METHODS_SOURCE, "push", "b."));
    assert.deepEqual(bytesItems.map((item) => item.label), [
      "push",
      "get",
      "getUnchecked",
      "set",
      "setUnchecked",
      "len",
      // The byte-storage scalar loads/stores: the Bytes surface's own rows
      // ride the registry's table order (the loads first, then the stores,
      // then the Unchecked twins in the same two blocks).
      "loadI8",
      "loadU8",
      "loadI16",
      "loadU16",
      "loadI32",
      "loadU32",
      "loadI64",
      "loadF32",
      "loadF64",
      "storeI8",
      "storeU8",
      "storeI16",
      "storeU16",
      "storeI32",
      "storeU32",
      "storeI64",
      "storeF32",
      "storeF64",
      "loadI8Unchecked",
      "loadU8Unchecked",
      "loadI16Unchecked",
      "loadU16Unchecked",
      "loadI32Unchecked",
      "loadU32Unchecked",
      "loadI64Unchecked",
      "loadF32Unchecked",
      "loadF64Unchecked",
      "storeI8Unchecked",
      "storeU8Unchecked",
      "storeI16Unchecked",
      "storeU16Unchecked",
      "storeI32Unchecked",
      "storeU32Unchecked",
      "storeI64Unchecked",
      "storeF32Unchecked",
      "storeF64Unchecked",
    ]);
    assert.equal(bytesItems[0]!.detail, "fn push(value: i32) -> unit");
    assert.equal(bytesItems[3]!.detail, "fn set(index: i32, value: i32) -> unit");
    assert.equal(bytesItems[4]!.detail, "fn setUnchecked(index: i32, value: i32) -> unit");
    assert.equal(bytesItems[6]!.detail, "fn loadI8(offset: i32) -> i8");
    assert.equal(bytesItems[15]!.detail, "fn storeI8(offset: i32, value: i8) -> unit");
    assert.equal(bytesItems[31]!.detail, "fn loadF32Unchecked(offset: i32) -> f32");
    assert.equal(bytesItems[36]!.detail, "fn storeU16Unchecked(offset: i32, value: u16) -> unit");
  });

  it("completes the slice view's three-method surface with the element type substituted", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let mut xs: Array[string] = Array.new();",
      "  xs.push(\"ab\");",
      "  let s = xs[0..1];",
      "  let mut b = Bytes.new();",
      "  let v = b[0..1];",
      "  return s.len() + v.len();",
      "}",
    ].join("\n");
    const uri = "file:///workspace/slice-methods.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const sliceItems = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "len", "return s."),
    }).result as CompletionItem[];
    assert.deepEqual(sliceItems.map((item) => item.label), ["len", "getUnchecked", "setUnchecked"]);
    assert.equal(sliceItems[0]!.detail, "fn len() -> i32");
    assert.equal(sliceItems[1]!.detail, "fn getUnchecked(index: i32) -> string");
    assert.equal(sliceItems[2]!.detail, "fn setUnchecked(index: i32, value: string) -> unit");

    // A Slice[byte] view (over Bytes) substitutes its own element.
    const byteItems = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "len", "v.len()"),
    }).result as CompletionItem[];
    assert.deepEqual(byteItems.map((item) => item.label), ["len", "getUnchecked", "setUnchecked"]);
    assert.equal(byteItems[1]!.detail, "fn getUnchecked(index: i32) -> byte");
  });

  it("hovering a slice binding shows its Slice[T] type and the view's completion carries Slice", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let mut xs: Array[i32] = Array.new();",
      "  xs.push(1);",
      "  let s = xs[0..1];",
      "  let t: Slice[i32] = s;",
      "  return t.len();",
      "}",
    ].join("\n");
    const uri = "file:///workspace/slice-hover.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const hover = h.request("textDocument/hover", {
      textDocument: { uri },
      position: { line: 5, character: 13 },
    }).result as Hover | null;
    assert.ok(hover !== null);
    assert.match(hover.contents.value, /Slice\[i32\]/);

    // The type-position completion list carries Slice, expanding into its
    // bracket form like the other builtin generics.
    const offset = source.indexOf("let t: Slice[i32]") + "let t: Slic".length;
    const lines = source.slice(0, offset).split("\n");
    const items = h.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
    const slice = items.find((item) => item.label === "Slice");
    assert.ok(slice !== undefined, "Slice must complete in a type position");
    assert.equal(slice.insertText, "Slice[${1:T}]$0");
  });

  it("method completions carry call snippets: one named tab stop per parameter", () => {
    const h = createHarness();
    openMethods(h);

    // A builtin Array method with one parameter; the tab stop carries the
    // signature's own parameter name, the final cursor sits after the paren.
    const arrayItems = completionsAt(h, positionOf(METHODS_SOURCE, "push", "a."));
    const push = arrayItems.find((item) => item.label === "push")!;
    assert.equal(push.insertTextFormat, 2);
    assert.equal(push.insertText, "push(${1:value})$0");

    // The two-parameter form splits the tab stops at the comma; the split
    // ignores commas inside a parameter's own brackets, so a Map-typed
    // parameter stays one tab stop.
    const mapItems = completionsAt(h, positionOf(METHODS_SOURCE, "set", "map."));
    const mapSet = mapItems.find((item) => item.label === "set")!;
    assert.equal(mapSet.insertText, "set(${1:key}, ${2:value})$0");
    const mapGet = mapItems.find((item) => item.label === "get")!;
    assert.equal(mapGet.insertText, "get(${1:key})$0");

    // The zero-parameter form inserts the whole call and leaves no tab stops.
    const stringItems = completionsAt(h, positionOf(METHODS_SOURCE, "len", "let sl = s."));
    const strLen = stringItems.find((item) => item.label === "len")!;
    assert.equal(strLen.insertText, "len()$0");

    // The impl blocks' methods snippet the same way, `self` left out.
    const counterItems = completionsAt(h, positionOf(METHODS_SOURCE, "bump", "let d = c."));
    const bump = counterItems.find((item) => item.label === "bump")!;
    assert.equal(bump.insertText, "bump()$0");
    const add = counterItems.find((item) => item.label === "add")!;
    assert.equal(add.insertText, "add(${1:by})$0");

    // The fields are not calls: they keep the plain label insert.
    const field = counterItems.find((item) => item.label === "n")!;
    assert.equal(field.insertText, undefined);
    assert.equal(field.insertTextFormat, undefined);
  });

  it("completes enum variants after '.' and impl methods on an enum receiver", () => {
    const h = createHarness();
    openMethods(h);

    const variants = completionsAt(h, positionOf(METHODS_SOURCE, "Red;", "Color."));
    assert.deepEqual(variants.map((item) => item.label), ["Red"]);
    assert.equal(variants[0]!.kind, CompletionItemKind.EnumMember);

    const methods = completionsAt(h, positionOf(METHODS_SOURCE, "mix(", "let m = col."));
    assert.deepEqual(methods.map((item) => item.label), ["mix"]);
    assert.equal(methods[0]!.kind, CompletionItemKind.Method);
    assert.equal(methods[0]!.detail, "fn mix(other: Color) -> Color");
  });

  it("offers no method completions when the receiver's type is unknown", () => {
    const h = createHarness();
    // `nope.` does not parse, so no receiver resolves: the general
    // completions, none of them fields or methods.
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: METHODS_URI,
        languageId: "rho",
        version: 1,
        text: "fn main() -> i32 {\n  let x = nope.\n  0\n}\n",
      },
    });
    const items = completionsAt(h, { line: 1, character: 15 });
    assert.ok(items.some((item) => item.kind === CompletionItemKind.Keyword));
    assert.ok(!items.some((item) => item.kind === CompletionItemKind.Method));
    assert.ok(!items.some((item) => item.kind === CompletionItemKind.Field));
  });

  it("reads the receiver's declared type text when the checker has not run", () => {
    const h = createHarness();
    // `let k = m.` does not parse, so the checker never runs; the declared
    // `Map[string, i32]` type still names the receiver and its methods.
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: "file:///workspace/broken-receiver.rho",
        languageId: "rho",
        version: 1,
        text: "fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  let k = m.\n  0\n}\n",
      },
    });
    const items = h.request("textDocument/completion", {
      textDocument: { uri: "file:///workspace/broken-receiver.rho" },
      position: { line: 2, character: 12 },
    }).result as CompletionItem[];
    assert.deepEqual(items.map((item) => item.label), [
      "set",
      "get",
      "getOr",
      "getOrInit",
      "has",
      "remove",
      "len",
      "keys",
      "values",
    ]);
    assert.ok(items.every((item) => item.kind === CompletionItemKind.Method));
    assert.equal(items[1]!.detail, "fn get(key: string) -> Option[i32]");
  });

  it("completes generic impl methods on a generic struct receiver with concrete details", () => {
    const h = createHarness();
    // The receiver resolves to the checker's monomorphized `Pair[i32]` while
    // the impl block is authored as `impl Pair[T]`: methods must still be
    // offered, with `T` substituted by the receiver's `i32` in the details.
    const source = [
      "struct Pair[T] {",
      "  a: T,",
      "  b: T,",
      "}",
      "",
      "impl Pair[T] {",
      "  fn swap(self) -> Pair[T] {",
      "    self",
      "  }",
      "  fn first(self) -> T {",
      "    self.a",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let p: Pair[i32] = Pair { a: 1, b: 2 };",
      "  let x = p.swap();",
      "  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/generic-methods.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const items = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "swap()", "let x = p."),
    }).result as CompletionItem[];

    assert.deepEqual(items.map((item) => item.label), ["a", "b", "swap", "first"]);
    assert.equal(items[0]!.kind, CompletionItemKind.Field);
    assert.equal(items[2]!.kind, CompletionItemKind.Method);
    assert.equal(items[2]!.detail, "fn swap() -> Pair[i32]");
    assert.equal(items[3]!.detail, "fn first() -> i32");
  });

  it("completes generic impl methods on a generic enum receiver", () => {
    const h = createHarness();
    const source = [
      "enum Opt[T] {",
      "  Some(T),",
      "  None,",
      "}",
      "",
      "impl Opt[T] {",
      "  fn get(self) -> T {",
      "    0",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let o: Opt[i32] = Opt.Some(3);",
      "  let y = o.get();",
      "  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/generic-enum-methods.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const items = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "get()", "let y = o."),
    }).result as CompletionItem[];

    assert.deepEqual(items.map((item) => item.label), ["get"]);
    assert.equal(items[0]!.kind, CompletionItemKind.Method);
    assert.equal(items[0]!.detail, "fn get() -> i32");
  });

  it("substitutes multi-argument and nested generic receivers in impl details", () => {
    const h = createHarness();
    const source = [
      "struct Wrap[T] {",
      "  v: T,",
      "}",
      "",
      "impl Wrap[T] {",
      "  fn rep(self) -> Array[T] {",
      "    Array.new()",
      "  }",
      "}",
      "",
      "struct M2[K, V] {",
      "  k: K,",
      "  v: V,",
      "}",
      "",
      "impl M2[K, V] {",
      "  fn flip(self) -> M2[V, K] {",
      "    self",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let w: Wrap[Array[i32]] = Wrap { v: Array.new() };",
      "  let r = w.rep();",
      "  let m: M2[i32, string] = M2 { k: 1, v: \"s\" };",
      "  let f = m.flip();",
      "  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/generic-multi-methods.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const nested = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "rep()", "let r = w."),
    }).result as CompletionItem[];
    assert.deepEqual(nested.map((item) => item.label), ["v", "rep"]);
    // The argument itself is generic: `Array[i32]` substitutes for `T`.
    assert.equal(nested[1]!.detail, "fn rep() -> Array[Array[i32]]");

    const multi = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "flip()", "let f = m."),
    }).result as CompletionItem[];
    assert.deepEqual(multi.map((item) => item.label), ["k", "v", "flip"]);
    assert.equal(multi[0]!.detail, "i32");
    assert.equal(multi[1]!.detail, "string");
    assert.equal(multi[2]!.detail, "fn flip() -> M2[string, i32]");
  });

  it("offers only fields for a generic receiver whose impl does not exist", () => {
    const h = createHarness();
    const source = [
      "struct Bare[T] {",
      "  b: T,",
      "}",
      "",
      "struct Other[T] {",
      "  o: T,",
      "}",
      "",
      "impl Other[T] {",
      "  fn draw(self) -> T {",
      "    self.o",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let q: Bare[i32] = Bare { b: 1 };",
      "  let n = q.b;",
      "  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/generic-no-impl.rho";
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text: source },
    });

    const items = h.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "b", "let n = "),
    }).result as CompletionItem[];

    // `Bare` has no impl block: no methods from `Other`'s may leak in.
    assert.deepEqual(items.map((item) => item.label), ["b"]);
    assert.equal(items[0]!.kind, CompletionItemKind.Field);
  });
});

describe("LSP completion recovery on an untyped receiver", () => {
  const RECOVERY_URI = "file:///workspace/recovery.rho";

  /** Open `text` and complete right after the `.` of `needle`. */
  const completeAfterDot = (h: TestHarness, text: string, needle: string): CompletionItem[] => {
    h.notify("textDocument/didOpen", {
      textDocument: { uri: RECOVERY_URI, languageId: "rho", version: 1, text },
    });
    const idx = text.indexOf(needle);
    assert.ok(idx >= 0, `fixture must contain '${needle}'`);
    const after = idx + needle.length;
    const lines = text.slice(0, after).split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: RECOVERY_URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  it("a receiver matching one declared type's name case-insensitively completes its members", () => {
    const h = createHarness();
    // `config.` does not parse a receiver the checker can type: the
    // document declares exactly one type the receiver names (Config), so
    // its member surface is the one guess worth making.
    const text = [
      "struct Config {",
      "  width: i32,",
      "}",
      "",
      "impl Config {",
      "  fn reset(self) -> i32 { 0 }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = config.",
      "  0",
      "}",
    ].join("\n");
    const items = completeAfterDot(h, text, "let x = config.");
    assert.deepEqual(items.map((item) => item.label), ["width", "reset"]);
    assert.equal(items[0]!.kind, CompletionItemKind.Field);
    assert.equal(items[1]!.kind, CompletionItemKind.Method);
  });

  it("an enum receiver matching one declared type completes its impl methods", () => {
    const h = createHarness();
    const text = [
      "enum Shade {",
      "  Dark,",
      "}",
      "",
      "impl Shade {",
      "  fn invert(self) -> Shade { self }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let x = shade.",
      "  0",
      "}",
    ].join("\n");
    const items = completeAfterDot(h, text, "let x = shade.");
    assert.deepEqual(items.map((item) => item.label), ["invert"]);
    assert.equal(items[0]!.kind, CompletionItemKind.Method);
  });

  it("two case-insensitive name matches make no guess: the general list answers", () => {
    const h = createHarness();
    // `Config` and `config` are distinct declared types; a receiver spelled
    // `config.` could mean either, so the recovery stays silent about
    // members and the pinned general-list law answers instead.
    const text = [
      "struct Config { width: i32 }",
      "struct config { height: i32 }",
      "",
      "fn main() -> i32 {",
      "  let x = config.",
      "  0",
      "}",
    ].join("\n");
    const items = completeAfterDot(h, text, "let x = config.");
    assert.ok(items.length > 0, "the general completions still answer");
    assert.ok(!items.some((item) => item.kind === CompletionItemKind.Field));
    assert.ok(!items.some((item) => item.kind === CompletionItemKind.Method));
  });

  it("a receiver naming nothing declared keeps the general list (no members)", () => {
    const h = createHarness();
    const text = [
      "struct Config { width: i32 }",
      "",
      "fn main() -> i32 {",
      "  let x = nope.",
      "  0",
      "}",
    ].join("\n");
    const items = completeAfterDot(h, text, "let x = nope.");
    assert.ok(items.some((item) => item.kind === CompletionItemKind.Keyword));
    assert.ok(!items.some((item) => item.kind === CompletionItemKind.Field));
    assert.ok(!items.some((item) => item.kind === CompletionItemKind.Method));
  });
});

describe("LSP float surface: completions and hover", () => {
  const FLOAT_URI = "file:///workspace/floats.rho";
  const FLOAT_SOURCE = [
    "fn main() -> i32 {",
    "  let x: f64 = 2.0;",
    "  let r = x.sqrt();",
    "  let m = x.min(1.0);",
    "  let bits = x.toBits();",
    "  let back = f64.fromBits(bits);",
    "  let y: f32 = 1.5;",
    "  let s = y.abs();",
    "  let b32 = y.toBits();",
    "  let back32 = f32.fromBits(b32);",
    "  0",
    "}",
  ].join("\n");

  const openFloats = (h: TestHarness): void => {
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: FLOAT_URI,
        languageId: "rho",
        version: 1,
        text: FLOAT_SOURCE,
      },
    });
    // The discipline the other completion tests use: the checker has run and
    // published clean `rho` diagnostics before any query asks its question.
    const published = h.lastDiagnostics(FLOAT_URI);
    assert.ok(published !== undefined);
    assert.deepEqual(published.diagnostics, []);
  };

  const completionsAt = (h: TestHarness, position: LspPosition): CompletionItem[] =>
    h.request("textDocument/completion", {
      textDocument: { uri: FLOAT_URI },
      position,
    }).result as CompletionItem[];

  /** The documentation text of a completion item, whatever shape it arrived in. */
  const docText = (item: CompletionItem): string => {
    const doc = item.documentation;
    if (doc === undefined) return "";
    return typeof doc === "string" ? doc : doc.value;
  };

  /** The signature line inside a hover's ```rho fence, without the fence. */
  const hoverSignature = (hover: Hover): string => {
    const fence = /```rho\r?\n([^]*?)\r?\n```/.exec(hover.contents.value);
    assert.ok(fence !== null, `hover has no rho fence: ${hover.contents.value}`);
    return fence[1]!;
  };

  it("publishes no diagnostics for the float method and from_bits surface", () => {
    const h = createHarness();
    openFloats(h);
  });

  it("lists every float method on an f64 receiver with f64 signatures", () => {
    const h = createHarness();
    openFloats(h);

    // Caret right after the dot of `x.sqrt()`: the checker's FloatMathOp set
    // plus toBits, in the checker's own order.
    const items = completionsAt(h, positionOf(FLOAT_SOURCE, "sqrt()", "let r = x."));
    assert.deepEqual(items.map((item) => item.label), [
      "sqrt",
      "abs",
      "floor",
      "ceil",
      "trunc",
      "nearest",
      "min",
      "max",
      "copysign",
      "isNaN",
      "isInfinite",
      "isFinite",
      "isNormal",
      "toBits",
    ]);
    assert.ok(items.every((item) => item.kind === CompletionItemKind.Method));
    assert.equal(items[0]!.detail, "fn sqrt() -> f64");
    assert.equal(items[6]!.detail, "fn min(y: f64) -> f64");
    assert.equal(items[8]!.detail, "fn copysign(y: f64) -> f64");
    assert.equal(items[9]!.detail, "fn isNaN() -> bool");
    assert.equal(items[13]!.detail, "fn toBits() -> i64");

    // The documentation states the wasm laws the checker's comment pins.
    assert.match(docText(items[0]!), /correctly rounded/);
    assert.match(docText(items[6]!), /NaN/);
    assert.match(docText(items[5]!), /ties-to-even/);
    assert.match(docText(items[13]!), /bit-for-bit/);
    assert.match(docText(items[12]!), /infinities are excluded/);

    // A partially typed member filters by prefix.
    const filtered = completionsAt(h, positionOf(FLOAT_SOURCE, "(1.0)", "let m = x.min"));
    assert.deepEqual(filtered.map((item) => item.label), ["min"]);
  });

  it("lists the f32 signatures on an f32 receiver", () => {
    const h = createHarness();
    openFloats(h);

    const items = completionsAt(h, positionOf(FLOAT_SOURCE, "abs()", "let s = y."));
    assert.deepEqual(items.map((item) => item.label), [
      "sqrt",
      "abs",
      "floor",
      "ceil",
      "trunc",
      "nearest",
      "min",
      "max",
      "copysign",
      "isNaN",
      "isInfinite",
      "isFinite",
      "isNormal",
      "toBits",
    ]);
    assert.ok(items.every((item) => item.kind === CompletionItemKind.Method));
    assert.equal(items[1]!.detail, "fn abs() -> f32");
    assert.equal(items[6]!.detail, "fn min(y: f32) -> f32");
    assert.equal(items[8]!.detail, "fn copysign(y: f32) -> f32");
    assert.equal(items[9]!.detail, "fn isNaN() -> bool");
    // The f32 toBits reinterprets into an i32, not an i64.
    assert.equal(items[13]!.detail, "fn toBits() -> i32");
  });

  /** Open the float source and complete right after the `.` of `needle`. */
  const completeFloatAfterDot = (h: TestHarness, needle: string): CompletionItem[] => {
    openFloats(h);
    const idx = FLOAT_SOURCE.indexOf(needle);
    assert.ok(idx >= 0, `fixture must contain '${needle}'`);
    const after = idx + needle.length;
    const lines = FLOAT_SOURCE.slice(0, after).split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: FLOAT_URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  it("completes both fromBits statics on their type heads with signatures and documentation", () => {
    const h = createHarness();

    const f64Items = completeFloatAfterDot(h, "let back = f64.");
    const f64bits = f64Items.find((item) => item.label === "fromBits(b)");
    assert.ok(f64bits !== undefined, "missing f64.fromBits completion");
    assert.equal(f64bits.detail, "f64.fromBits(b: i64) -> f64 — reinterpret an i64's bits as an f64, no conversion");
    assert.match(docText(f64bits), /without any numeric conversion/);

    const h2 = createHarness();
    const f32Items = completeFloatAfterDot(h2, "let back32 = f32.");
    const f32bits = f32Items.find((item) => item.label === "fromBits(b)");
    assert.ok(f32bits !== undefined, "missing f32.fromBits completion");
    assert.match(docText(f32bits), /bit-for-bit/);
  });

  it("reads a float receiver's declared type text when the checker has not run", () => {
    const h = createHarness();
    // `let r = x.` does not parse, so the checker never runs; the declared
    // `f64` / `f32` type text still names the receiver and its methods.
    const brokenUri = "file:///workspace/broken-float-receiver.rho";
    const brokenSource = [
      "fn main() -> i32 {",
      "  let x: f64 = 0.0;",
      "  let r = x.",
      "  let y: f32 = 0.0;",
      "  let s = y.",
      "  0",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: {
        uri: brokenUri,
        languageId: "rho",
        version: 1,
        text: brokenSource,
      },
    });

    // The caret sits right after the dot of the unfinished member access.
    const dotOf = (lineText: string): LspPosition => {
      const idx = brokenSource.split("\n").indexOf(lineText);
      assert.ok(idx >= 0, `fixture must contain line '${lineText}'`);
      return { line: idx, character: lineText.length };
    };

    const f64Items = h.request("textDocument/completion", {
      textDocument: { uri: brokenUri },
      position: dotOf("  let r = x."),
    }).result as CompletionItem[];
    assert.deepEqual(f64Items.map((item) => item.label), [
      "sqrt",
      "abs",
      "floor",
      "ceil",
      "trunc",
      "nearest",
      "min",
      "max",
      "copysign",
      "isNaN",
      "isInfinite",
      "isFinite",
      "isNormal",
      "toBits",
    ]);
    assert.ok(f64Items.every((item) => item.kind === CompletionItemKind.Method));
    assert.equal(f64Items[0]!.detail, "fn sqrt() -> f64");
    assert.equal(f64Items[9]!.detail, "fn isNaN() -> bool");
    assert.equal(f64Items[13]!.detail, "fn toBits() -> i64");

    const f32Items = h.request("textDocument/completion", {
      textDocument: { uri: brokenUri },
      position: dotOf("  let s = y."),
    }).result as CompletionItem[];
    assert.equal(f32Items[1]!.detail, "fn abs() -> f32");
    assert.equal(f32Items[9]!.detail, "fn isNaN() -> bool");
    assert.equal(f32Items[13]!.detail, "fn toBits() -> i32");
  });

  it("hovers a float method with its receiver-typed signature", () => {
    const h = createHarness();
    openFloats(h);

    // `sqrt` of `x.sqrt()` — the fence pins the f64 spelling exactly.
    const sqrtHover = h.request("textDocument/hover", {
      textDocument: { uri: FLOAT_URI },
      position: positionOf(FLOAT_SOURCE, "sqrt()", "let r = x."),
    }).result as Hover | null;
    assert.ok(sqrtHover !== null, "expected a hover on x.sqrt");
    assert.equal(hoverSignature(sqrtHover), "fn sqrt() -> f64");
    assert.match(sqrtHover.contents.value, /correctly rounded/);

    // `min` of `x.min(1.0)` — the argument keeps the receiver's type.
    const minHover = h.request("textDocument/hover", {
      textDocument: { uri: FLOAT_URI },
      position: positionOf(FLOAT_SOURCE, "min(1.0)", "let m = x."),
    }).result as Hover | null;
    assert.ok(minHover !== null, "expected a hover on x.min");
    assert.equal(hoverSignature(minHover), "fn min(y: f64) -> f64");

    // An f32 receiver shows the f32 signature.
    const absHover = h.request("textDocument/hover", {
      textDocument: { uri: FLOAT_URI },
      position: positionOf(FLOAT_SOURCE, "abs()", "let s = y."),
    }).result as Hover | null;
    assert.ok(absHover !== null, "expected a hover on y.abs");
    assert.equal(hoverSignature(absHover), "fn abs() -> f32");
  });

  it("hovers the from_bits builtins like every builtin function", () => {
    const h = createHarness();
    openFloats(h);

    const f64Hover = h.request("textDocument/hover", {
      textDocument: { uri: FLOAT_URI },
      position: positionOf(FLOAT_SOURCE, "fromBits", "f64.fromBits"),
    }).result as Hover | null;
    assert.ok(f64Hover !== null, "expected a hover on f64.fromBits");
    assert.equal(hoverSignature(f64Hover), "fn f64.fromBits(b: i64) -> f64");
    assert.match(f64Hover.contents.value, /bit-for-bit/);

    const f32Hover = h.request("textDocument/hover", {
      textDocument: { uri: FLOAT_URI },
      position: positionOf(FLOAT_SOURCE, "fromBits", "f32.fromBits"),
    }).result as Hover | null;
    assert.ok(f32Hover !== null, "expected a hover on f32.fromBits");
    assert.equal(hoverSignature(f32Hover), "fn f32.fromBits(b: i32) -> f32");
  });
});

describe("LSP dyn trait objects", () => {
  it("hovers the trait inside dyn types and shows dyn types in signatures", () => {
    const h = createHarness();
    const source = [
      "struct Circle { r: i32 }",
      "trait Shape {",
      "  fn area(self) -> i32;",
      "}",
      "impl Shape for Circle {",
      "  fn area(self) -> i32 { return 3 * self.r; }",
      "}",
      "fn describe(s: dyn Shape) -> i32 {",
      "  return s.area();",
      "}",
      "fn main() -> i32 {",
      "  let d: dyn Shape = Circle { r: 2 };",
      "  return describe(d);",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: source },
    });

    const findChar = (needle: string, occurrence: number): { line: number; character: number } => {
      let idx = -1;
      for (let i = 0; i < occurrence; i++) {
        idx = source.indexOf(needle, idx + 1);
      }
      const before = source.slice(0, idx);
      const line = before.split("\n").length - 1;
      const character = idx - (before.lastIndexOf("\n") + 1);
      return { line, character };
    };
    // N characters to the right of a found position (same line).
    const offsetOf = (pos: { line: number; character: number }, n: number): { line: number; character: number } => {
      return { line: pos.line, character: pos.character + n };
    };

    // Hover on the trait name inside the parameter type `dyn Shape`.
    const paramHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: offsetOf(findChar("dyn Shape", 1), 4),
    }).result as Hover | null;
    assert.ok(paramHover !== null);
    assert.match(paramHover.contents.value, /trait Shape/);
    assert.match(paramHover.contents.value, /fn area\(self\) -> i32/);

    // Hover on the trait name inside the let annotation `dyn Shape`.
    const letHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: offsetOf(findChar("dyn Shape", 2), 4),
    }).result as Hover | null;
    assert.ok(letHover !== null);
    assert.match(letHover.contents.value, /trait Shape/);

    // Hover on the parameter itself shows the dyn type spelling.
    const sHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: findChar("s: dyn", 1),
    }).result as Hover | null;
    assert.ok(sHover !== null);
    assert.match(sHover.contents.value, /parameter\) s: dyn Shape/);

    // Hover on the local shows the dyn type spelling too.
    const dHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: offsetOf(findChar("let d:", 1), 4),
    }).result as Hover | null;
    assert.ok(dHover !== null);
    assert.match(dHover.contents.value, /let d: dyn Shape/);
  });

  it("offers trait declarations after dyn and the dyn keyword where a type starts", () => {
    const h = createHarness();
    const source = [
      "trait Shape {",
      "  fn area(self) -> i32;",
      "}",
      "struct Circle { r: i32 }",
      "impl Shape for Circle {",
      "  fn area(self) -> i32 { return self.r; }",
      "}",
      "fn main() -> i32 {",
      "  let d: dyn = Circle { r: 1 };",
      "  return 0;",
      "}",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: source },
    });

    // After `dyn ` only a trait name can follow.
    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 8, character: 13 },
    }).result as CompletionItem[];
    assert.deepEqual(
      items.map((item) => item.label),
      ["Shape"],
    );
    assert.equal(items[0]?.kind, CompletionItemKind.Interface);
    assert.match(items[0]?.detail ?? "", /trait Shape/);

    // Where the type starts, the `dyn` keyword is among the offers.
    const start = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 8, character: 9 },
    }).result as CompletionItem[];
    assert.ok(
      start.some((item) => item.label === "dyn" && item.kind === CompletionItemKind.Keyword),
      "the dyn keyword should be completable",
    );
  });
});

describe("LSP completion by position", () => {
  /** Declarations every case sits below; `|` in a case marks the cursor. */
  const FIXTURE = [
    "trait Payable {",
    "  fn total(self) -> i32;",
    "}",
    "trait Draw {",
    "  fn draw(self) -> i32;",
    "}",
    "struct Order {",
    "  id: i32,",
    "}",
    "struct Pair[T] {",
    "  first: T,",
    "}",
    "enum Color {",
    "  Red,",
    "  Rgb(i32, i32),",
    "}",
    "impl Payable for Order {",
    "  fn total(self) -> i32 {",
    "    self.id",
    "  }",
    "}",
    "",
  ].join("\n");
  const BUILTINS = RHO_BUILTIN_TYPES.map((builtin) => builtin.name);
  const TYPES = [...BUILTINS, "Order", "Pair", "Color"];
  const DYN_TRAITS = ["dyn Payable", "dyn Draw"];

  /** The completion items at the `|` of `source`, a whole program. */
  const itemsAt = (source: string): CompletionItem[] => {
    const h = createHarness();
    const cursor = source.indexOf("|");
    assert.ok(cursor >= 0, "the case must mark the cursor with '|'");
    const text = source.slice(0, cursor) + source.slice(cursor + 1);
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text },
    });
    const before = text.slice(0, cursor);
    const lines = before.split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  /** The completion labels at the `|` of `tail`, which follows the fixture. */
  const labelsAt = (tail: string): string[] => itemsAt(FIXTURE + tail).map((item) => item.label);

  it("offers only types where a type is written, a trait among them as dyn Trait", () => {
    assert.deepEqual(labelsAt("fn test(p: |) -> i32 {\n  0\n}"), [
      ...TYPES,
      "dyn",
      ...DYN_TRAITS,
    ]);
    // While the name is being typed the prefix filters the list: only what
    // starts with the typed word stays — the trait via its own name.
    assert.deepEqual(labelsAt("fn test(p: Pay|) -> i32 {\n  0\n}"), ["dyn Payable"]);
    assert.deepEqual(labelsAt("fn test(p: Or|) -> i32 {\n  0\n}"), ["Order"]);
  });

  it("matches a dyn Trait item by the trait's name and inserts both words", () => {
    const item = itemsAt(FIXTURE + "fn test(p: Pay|) -> i32 {\n  0\n}").find(
      (candidate) => candidate.label === "dyn Payable",
    );
    assert.ok(item !== undefined);
    assert.equal(item.kind, CompletionItemKind.Interface);
    assert.equal(item.insertText, "dyn Payable");
    assert.equal(item.filterText, "Payable");
    assert.match(item.detail ?? "", /trait Payable/);
  });

  it("reads annotations, return types, struct fields and type arguments as type positions", () => {
    const typePosition = (labels: string[]): void => {
      assert.ok(labels.includes("Order"), `a type position offers the types: ${labels.join(" ")}`);
      assert.ok(!labels.includes("fn"), `a type position offers no keyword but dyn: ${labels.join(" ")}`);
      assert.ok(!labels.includes("println"), `a type position offers no function: ${labels.join(" ")}`);
    };
    typePosition(labelsAt("fn main() -> i32 {\n  let order: | = Order { id: 1 };\n  0\n}"));
    typePosition(labelsAt("fn test() -> | {\n  0\n}"));
    typePosition(labelsAt("fn main() {\n  let p: Pair[i32, |] = Pair { first: 1 };\n  0\n}"));
    typePosition(labelsAt("fn main() {\n  let o: Option[|] = None;\n  0\n}"));
    // Inside type arguments `dyn` is still followed by a trait's bare name.
    assert.deepEqual(labelsAt("fn main() {\n  let o: Option[dyn |] = None;\n  0\n}"), [
      "Payable",
      "Draw",
    ]);
    // And a prefix typed there filters the traits like everywhere else.
    assert.deepEqual(labelsAt("fn main() {\n  let o: Option[dyn Pay|] = None;\n  0\n}"), [
      "Payable",
    ]);
    typePosition(labelsAt("struct Box {\n  inner: |,\n}\n"));
    // Brackets after a type are its arguments, also where a value follows them.
    typePosition(labelsAt("fn main() {\n  let p = Pair[|] { first: 1 };\n  0\n}"));
    // Brackets after anything else are an index.
    const index = labelsAt("fn main() {\n  let mut a = Array.new();\n  let x = a[|];\n  0\n}");
    assert.ok(index.includes("fn"), "an index is a value position");
    assert.ok(!index.includes("Payable") && !index.includes("dyn Payable"));
  });

  it("reads a function type's list, a closure's parameters, a tuple annotation and an enum payload as type positions", () => {
    const typePosition = (labels: string[]): void => {
      assert.ok(labels.includes("Order"), `a type position offers the types: ${labels.join(" ")}`);
      assert.ok(!labels.includes("fn"), `a type position offers no keyword but dyn: ${labels.join(" ")}`);
    };
    typePosition(labelsAt("fn main() {\n  let f: (i32, |) -> i32 = fn(x: i32, y: i32) -> i32 { x };\n  0\n}"));
    typePosition(labelsAt("fn main() {\n  let f = fn(x: |) -> i32 { x };\n  0\n}"));
    typePosition(labelsAt("fn main() {\n  let t: (i32, |) = (1, \"a\");\n  0\n}"));
    typePosition(labelsAt("fn main() {\n  let (a, b): | = (1, 2);\n  a\n}"));
    const payload = itemsAt("enum Color {\n  Red,\n  Rgb(i32, |),\n}\n").map((item) => item.label);
    assert.ok(payload.includes("Color"));
    assert.ok(!payload.includes("fn"));
  });

  it("offers a trait by its bare name after dyn, in a bound and after impl", () => {
    assert.deepEqual(labelsAt("fn main() {\n  let d: dyn | = Order { id: 1 };\n  0\n}"), ["Payable", "Draw"]);
    assert.deepEqual(labelsAt("fn test[T: |](x: T) -> i32 {\n  0\n}"), ["Payable", "Draw"]);
    assert.deepEqual(labelsAt("fn test[T: Payable + |](x: T) -> i32 {\n  0\n}"), ["Payable", "Draw"]);
    assert.deepEqual(labelsAt("impl | for Order {\n}"), ["Order", "Pair", "Color", "Payable", "Draw"]);
    // What comes after `for` is the type implemented for, a predefined
    // operator trait included.
    assert.deepEqual(labelsAt("impl Draw for | {\n}"), ["Order", "Pair", "Color"]);
    assert.deepEqual(labelsAt("impl Add for | {\n}"), ["Order", "Pair", "Color"]);
    // A loop's `for` is not an impl header.
    const loop = labelsAt("fn main() {\n  for | in xs {\n  }\n  0\n}");
    assert.ok(loop.includes("fn"), `a loop variable is a value position: ${loop.join(" ")}`);
  });

  it("offers no bare trait name where a value is written", () => {
    const valuePosition = (tail: string): void => {
      const labels = labelsAt(tail);
      assert.ok(labels.includes("fn"), `a value position offers the keywords: ${labels.join(" ")}`);
      assert.ok(!labels.includes("Payable"), `a value position offers no trait name: ${labels.join(" ")}`);
      assert.ok(!labels.includes("dyn Payable"), `a value position offers no type: ${labels.join(" ")}`);
    };
    valuePosition("fn main() -> i32 {\n  |\n  0\n}");
    valuePosition("fn main() -> i32 {\n  let x = |;\n  x\n}");
    valuePosition("fn test(a: i32, b: i32) -> i32 {\n  a\n}\nfn main() -> i32 {\n  test(1, |)\n}");
    valuePosition("fn test(a: i32, |) -> i32 {\n  a\n}");
    // A struct literal's field value and a struct pattern's binding, not its field's type.
    valuePosition("fn main() -> i32 {\n  let o = Order {\n    id: |,\n  };\n  o.id\n}");
    valuePosition("fn main() -> i32 {\n  let Order { id: | } = o;\n  0\n}");
    // A tuple expression is not a tuple type.
    valuePosition("fn main() {\n  let t = (1, |);\n  0\n}");
    valuePosition("fn main() -> i32 {\n  let a = 1 + |;\n  a\n}");
    valuePosition("fn main() -> i32 {\n  for x in | {\n  }\n  0\n}");
    // A prefix typed in a value position filters out everything it does not
    // match — the trait's name included, so a misspelled name offers nothing.
    assert.deepEqual(labelsAt("fn main() -> i32 {\n  let x = Pay|;\n  x\n}"), []);
    // `wh` matches the keyword AND a declared dependency unit's `white()`
    // (the declared units' tier ranks above the keywords — the relevance
    // law's own order). The probe compiles in a real project whose table
    // declares the graphics package: the declared table is the whole law,
    // and the dependency tier reads it.
    const whDir = mkdtempSync(join(tmpdir(), "rho-lsp-wh-"));
    try {
      // Three ups: the tests run compiled at dist/test, so the repo-root
      // climb counts from there (the same law std-fixture's four-ups
      // spelling states).
      const graphicsRoot = fileURLToPath(new URL("../../../rho-libs/graphics", import.meta.url));
      mkdirSync(join(whDir, "node_modules", "@rho-libs"), { recursive: true });
      symlinkSync(graphicsRoot, join(whDir, "node_modules", "@rho-libs", "graphics"), "dir");
      writeFileSync(
        join(whDir, "rho.toml"),
        '[package]\nname = "wh-probe"\nversion = "0.1.0"\n\n[dependencies]\ngraphics = { package = "@rho-libs/graphics", version = "^0.1.0" }\n',
      );
      const probe = "fn main() -> i32 {\n  let x = wh|\n  x\n}";
      const cursor = probe.indexOf("|");
      const text = probe.slice(0, cursor) + probe.slice(cursor + 1);
      const probePath = join(whDir, "main.rho");
      writeFileSync(probePath, text);
      const probeUri = pathToFileURL(probePath).href;
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: probeUri, languageId: "rho", version: 1, text },
      });
      const before = text.slice(0, cursor);
      const lines = before.split("\n");
      const items = h.request("textDocument/completion", {
        textDocument: { uri: probeUri },
        position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
      }).result as CompletionItem[];
      assert.deepEqual(
        items.map((item) => item.label).filter((label) => label === "white" || label === "while"),
        ["white", "while"],
        "the declared unit's fn ranks above the keyword: got " + JSON.stringify(items.map((item) => item.label).filter((label) => label.startsWith("wh"))),
      );
    } finally {
      rmSync(whDir, { recursive: true, force: true });
    }
  });

  it("offers a cast only the types a cast can name", () => {
    assert.deepEqual(labelsAt("fn main() -> i32 {\n  let x = 1 as |;\n  x\n}"), [
      "i32",
      "i64",
      "f32",
      "f64",
      "byte",
      "char",
      "dyn",
      ...DYN_TRAITS,
    ]);
  });

  it("offers the type parameters in scope, and Self only inside an impl block's body", () => {
    const generic = itemsAt(FIXTURE + "fn wrap[T](x: |) -> T {\n  x\n}").find((item) => item.label === "T");
    assert.ok(generic !== undefined, "the enclosing declaration's type parameter is a type");
    assert.equal(generic.kind, CompletionItemKind.TypeParameter);

    const body = labelsAt(
      "impl Draw for Order {\n  fn combine(self, other: |) -> i32 {\n    0\n  }\n}",
    );
    assert.ok(body.includes("Self"), "an impl method may write Self");

    // The header names the type Self would stand for, and a trait declaration has none.
    const header = labelsAt("impl Draw for Pair[|] {\n}");
    assert.ok(header.includes("Order"));
    assert.ok(!header.includes("Self"));
    const declaration = itemsAt("trait Join {\n  fn join(self, other: |) -> i32;\n}\n").map(
      (item) => item.label,
    );
    assert.ok(!declaration.includes("Self"));
  });

  it("is not moved by comments, strings or a module qualifier before the cursor", () => {
    const typePosition = (labels: string[]): void => {
      assert.ok(labels.includes("Order"), `a type position offers the types: ${labels.join(" ")}`);
      assert.ok(!labels.includes("fn"), `a type position offers no keyword but dyn: ${labels.join(" ")}`);
    };
    typePosition(labelsAt("fn test(p: /* } */ |) -> i32 {\n  0\n}"));
    typePosition(
      labelsAt("fn main() -> i32 {\n  let s = \"}{([\";\n  let c = '}';\n  // {\n  /* { /* */ */\n  let o: | = Order { id: 1 };\n  0\n}"),
    );
    typePosition(labelsAt("fn main() {\n  let v: vector.| = 0;\n  0\n}"));
  });
});

describe("LSP extern declarations", () => {
  const EXTERN_SOURCE = [
    'extern "env" fn now_ms() -> f64;',
    "",
    "fn main() -> f64 {",
    "  now_ms()",
    "}",
  ].join("\n");

  it("hover shows the extern signature on the declaration and at call sites", () => {
    const h = createHarness();
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: EXTERN_SOURCE },
    });

    // On the declaration's name.
    const declHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: positionOf(EXTERN_SOURCE, "now_ms"),
    }).result as Hover | null;
    assert.ok(declHover !== null, "the extern declaration must hover");
    assert.match(declHover.contents.value, /extern "env" fn now_ms\(\) -> f64/);
    // The host-provided marker: what the module imports and how a run binds it.
    assert.match(declHover.contents.value, /extern \(host-provided\)/);
    assert.match(declHover.contents.value, /imports `env\.now_ms`/);
    assert.match(declHover.contents.value, /--extern env=shim\.mjs/);

    // On the call.
    const callHover = h.request("textDocument/hover", {
      textDocument: { uri: SAMPLE_URI },
      position: positionOf(EXTERN_SOURCE, "now_ms", "now_ms"),
    }).result as Hover | null;
    assert.ok(callHover !== null, "an extern call site must hover");
    assert.match(callHover.contents.value, /extern "env" fn now_ms\(\) -> f64/);
    assert.match(callHover.contents.value, /extern \(host-provided\)/);
  });

  it("completion offers the extern like a function, with its import module", () => {
    const h = createHarness();
    const text = EXTERN_SOURCE + "\nfn other() -> f64 { now| }";
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text },
    });
    const before = text.slice(0, text.indexOf("|"));
    const lines = before.split("\n");
    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
    const hit = items.find((item) => item.label === "now_ms");
    assert.ok(hit !== undefined, "the extern must be offered");
    assert.equal(hit.kind, CompletionItemKind.Function);
    assert.match(hit.detail ?? "", /extern "env" fn now_ms\(\) -> f64/);
    // The declaration rank: an extern sorts with the file's own fns, not
    // with the standard library's builtins.
    assert.match(hit.sortText ?? "", /^2/);
  });

  it("completes the extern module string from the namespaces the document's externs use", () => {
    const h = createHarness();
    const text = [
      'extern "env" fn now_ms() -> f64;',
      "",
      'extern "" fn tick(i32);',
      "",
      "fn main() { 0; }",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text },
    });

    // The caret inside the second extern's empty module string: the first
    // extern's module is the candidate, as a module-kind item at the
    // declaration rank, naming the externs that bind it.
    const line = text.split("\n").findIndex((l) => l.startsWith('extern ""'));
    assert.ok(line >= 0, "fixture must contain the empty extern");
    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line, character: 8 }, // right after `extern "`
    }).result as CompletionItem[];
    const hit = items.find((item) => item.label === "env");
    assert.ok(hit !== undefined, `the used module must be offered: ${JSON.stringify(items)}`);
    assert.equal(hit.kind, CompletionItemKind.Module);
    assert.match(hit.detail ?? "", /used by now_ms/);
    assert.match(hit.sortText ?? "", /^2/);

    // A string literal that is not an extern's module completes to nothing
    // (the prose guard's law holds everywhere else).
    const proseText = 'fn main() { let s = "x"; 0; }';
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 2, text: proseText },
    });
    const prose = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line: 0, character: 22 }, // inside the `"x"` literal, before the closing quote
    }).result as CompletionItem[];
    assert.deepEqual(prose, [], "a plain string literal stays prose-silent");
  });

  it("a mid-typed extern module prefix filters the used namespaces", () => {
    const h = createHarness();
    // The first extern's module half-typed in the second declaration: the
    // candidate list answers with the full spelling the document uses.
    const text = [
      'extern "host" fn now_ms() -> f64;',
      "",
      'extern "h" fn tick(i32);',
      "",
      "fn main() { 0; }",
    ].join("\n");
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text },
    });
    const line = text.split("\n").findIndex((l) => l.startsWith('extern "h"'));
    assert.ok(line >= 0, "fixture must contain the half-typed extern");
    const items = h.request("textDocument/completion", {
      textDocument: { uri: SAMPLE_URI },
      position: { line, character: 9 }, // right after `extern "h`
    }).result as CompletionItem[];
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("host"), `the full spelling must be offered: ${JSON.stringify(labels)}`);
    assert.ok(!labels.includes("tick") && !labels.includes("now_ms"), "no function names leak into the module position");
  });

  it("publishes the checker's boundary diagnostics for a non-boundary extern parameter", () => {
    const h = createHarness();
    // The widened extern parameter side (the export
    // boundary's set, the collection boundary kinds in the shared
    // table): a Map parameter crosses clean now, so the refusal case here
    // is a Result parameter — it still has no receiving mapping on the
    // extern side, and the diagnostic keeps spanning the parameter name.
    const bad = 'extern "env" fn f(r: Result[i32, string]);\nfn main() { 0; }';
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 1, text: bad },
    });
    const published = h.lastDiagnostics(SAMPLE_URI);
    assert.ok(published !== undefined);
    const hit = published.diagnostics.find((d) =>
      d.message.startsWith("extern 'f' takes a 'Result[i32, string]' parameter ('r')"),
    );
    assert.ok(hit !== undefined, JSON.stringify(published.diagnostics.map((d) => d.message)));
    assert.equal(hit.severity, DiagnosticSeverity.Error);
    // The diagnostic spans the offending parameter name `r`.
    assert.equal(hit.range.start.line, 0);
    assert.equal(hit.range.start.character, 18);
    assert.equal(hit.range.end.character, 19);
    // The widened set: a scalar-keyed Map parameter compiles clean.
    const map = 'extern "env" fn f(m: Map[string, i32]);\nfn main() { 0; }';
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 2, text: map },
    });
    const mapPublished = h.lastDiagnostics(SAMPLE_URI);
    assert.ok(mapPublished !== undefined);
    assert.deepEqual(mapPublished.diagnostics, []);
    // A rich extern compiles clean, hover included.
    const rich = 'extern "env" fn g(s: string) -> Bytes;\nfn main() { 0; }';
    h.notify("textDocument/didOpen", {
      textDocument: { uri: SAMPLE_URI, languageId: "rho", version: 3, text: rich },
    });
    const clean = h.lastDiagnostics(SAMPLE_URI);
    assert.ok(clean !== undefined);
    assert.deepEqual(clean.diagnostics, []);
  });
});


describe("LSP completion relevance", () => {
  /** One local, one fn, one struct with fields, one enum, and a used enum variant. */
  const SOURCE = [
    "struct Order {",
    "  id: i32,",
    "}",
    "",
    "enum Color {",
    "  Red,",
    "}",
    "",
    "fn maintain(n: i32) -> i32 {",
    "  n",
    "}",
    "",
    "fn main() -> i32 {",
    "  let magnitude = 2;",
    "  let c = Color.Red;",
    "  magn",
    "}",
    "",
  ].join("\n");
  const URI = "file:///workspace/relevance.rho";

  const h = createHarness();
  h.notify("textDocument/didOpen", {
    textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
  });

  /** The completions with the caret right after the first `marker` occurrence. */
  const itemsAfter = (marker: string): CompletionItem[] => {
    const offset = SOURCE.indexOf(marker) + marker.length;
    assert.ok(offset > marker.length, `fixture must contain '${marker}'`);
    const lines = SOURCE.slice(0, offset).split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  it("typing `magn` offers the local and nothing that fails to match", () => {
    const items = itemsAfter("  magn");
    assert.deepEqual(
      items.map((item) => item.label),
      ["magnitude"],
    );
    assert.equal(items[0]!.kind, CompletionItemKind.Variable);
    assert.equal(items[0]!.detail, "i32");
    // The complaint this orders away: a builtin collection type must not
    // appear for a prefix it does not match.
    assert.ok(!items.some((item) => item.label === "Array"));
  });

  it("ranks locals above declarations above std above keywords above builtin types", () => {
    const items = itemsAfter("  let magnitude = 2;");
    const ranks = items.map((item) => Number((item.sortText ?? "?")[0]));
    assert.ok(ranks.length > 10, `the empty prefix keeps everything: ${ranks.length}`);
    assert.ok(ranks.includes(1) && ranks.includes(2) && ranks.includes(3) && ranks.includes(4) && ranks.includes(5));
    // The rank is monotone: the list never dips back into a lower rank.
    for (let i = 1; i < ranks.length; i++) {
      assert.ok(ranks[i]! >= ranks[i - 1]!, `rank dips at ${i}: ${ranks.join("")}`);
    }
    assert.equal(items[ranks.length - 1]!.label, "TrapInfo", "a builtin type sits at the very end (TrapInfo is the registry's last entry)");
  });

  it("matching is a case-insensitive prefix, and `ma` never offers Array", () => {
    const items = itemsAfter("  ma");
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("magnitude"), "the local matching `ma`");
    assert.ok(labels.includes("maintain"), "the fn matching `ma`");
    assert.ok(labels.indexOf("magnitude") < labels.indexOf("maintain"), "the local ranks above the fn");
    assert.ok(labels.includes("Map"), "Map matches `ma`");
    assert.ok(!labels.includes("Array"), "Array must not appear for `ma`");
    // The builtin type sorts last among the `ma` matches.
    assert.equal(labels[labels.length - 1]!, "Map");
  });

  it("a prefix that matches nothing offers nothing", () => {
    const ZZ = SOURCE.replace("  magn\n}", "  magn\n  zz\n}");
    const h2 = createHarness();
    h2.notify("textDocument/didOpen", {
      textDocument: { uri: "file:///workspace/relevance-zz.rho", languageId: "rho", version: 1, text: ZZ },
    });
    const items = h2.request("textDocument/completion", {
      textDocument: { uri: "file:///workspace/relevance-zz.rho" },
      position: positionOf(ZZ, "\n}", "  zz"),
    }).result as CompletionItem[];
    assert.deepEqual(items, []);
  });

  it("brace-bearing keywords complete as whole forms, the rest stay bare", () => {
    const items = itemsAfter("  let magnitude = 2;");
    const byLabel = new Map(items.map((item) => [item.label, item]));
    const fn = byLabel.get("fn")!;
    assert.equal(fn.kind, CompletionItemKind.Keyword);
    assert.equal(fn.insertTextFormat, 2);
    assert.equal(fn.insertText, "fn $1() {\n  $0\n}");
    assert.equal(byLabel.get("impl")!.insertText, "impl $1 for $2 {\n  $0\n}");
    assert.equal(byLabel.get("while")!.insertText, "while $1 {\n  $0\n}");
    assert.equal(byLabel.get("if")!.insertText, "if $1 {\n  $0\n}");
    assert.equal(byLabel.get("for")!.insertText, "for $1 in $2 {\n  $0\n}");
    assert.equal(byLabel.get("struct")!.insertText, "struct $1 {\n  $0\n}");
    // No braces to forget: these stay plain keywords.
    assert.equal(byLabel.get("let")!.insertTextFormat, undefined);
    assert.equal(byLabel.get("return")!.insertText, undefined);
    assert.equal(byLabel.get("true")!.insertText, undefined);
  });

  it("a struct or enum completed in a value position expands into its constructor", () => {
    const items = itemsAfter("  let magnitude = 2;");
    const order = items.find((item) => item.label === "Order")!;
    assert.equal(order.kind, CompletionItemKind.Struct);
    assert.equal(order.insertTextFormat, 2);
    assert.equal(order.insertText, "Order { id: $1 }$0");
    const color = items.find((item) => item.label === "Color")!;
    assert.equal(color.insertTextFormat, 2);
    assert.equal(color.insertText, "Color.$0");
  });

  it("variant completions after `.` filter to the typed prefix", () => {
    const offset = SOURCE.indexOf("Color.Red") + "Color.R".length;
    const lines = SOURCE.slice(0, offset).split("\n");
    const variants = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
    assert.deepEqual(variants.map((item) => item.label), ["Red"]);
  });
});

describe("LSP impl-body completions", () => {
  const SOURCE = [
    "trait Draw {",
    "  fn area(self) -> i32;",
    "  fn name(self) -> string;",
    "  fn draw(self) -> i32;",
    "}",
    "",
    "struct Point {",
    "  x: i32,",
    "}",
    "",
    "impl Draw for Point {",
    "  fn draw(self) -> i32 {",
    "    self.x",
    "  }",
    "}",
    "",
  ].join("\n");
  const URI = "file:///workspace/impl-body.rho";

  const h = createHarness();
  h.notify("textDocument/didOpen", {
    textDocument: { uri: URI, languageId: "rho", version: 1, text: SOURCE },
  });

  /** The completions with the caret right after the first `marker` occurrence. */
  const itemsAfter = (marker: string): CompletionItem[] => {
    const offset = SOURCE.indexOf(marker) + marker.length;
    const lines = SOURCE.slice(0, offset).split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  it("the trait's missing methods come first, as whole-stub snippets", () => {
    // The caret right after the impl body's `{`.
    const items = itemsAfter("impl Draw for Point {");
    assert.deepEqual(items.slice(0, 2).map((item) => item.label), ["area", "name"]);
    const area = items[0]!;
    assert.equal(area.kind, CompletionItemKind.Method);
    assert.equal(area.detail, "fn area(self) -> i32", "the signature is the trait's own");
    assert.equal(area.insertTextFormat, 2);
    // The template starts on its own line: the position that offers it is
    // most often right after the impl body's `{`.
    assert.equal(area.insertText, "\nfn area(self) -> i32 {\n  $0\n}");
    assert.equal(items[1]!.detail, "fn name(self) -> string");
    // Already-implemented trait methods are not re-offered as stubs.
    assert.ok(!items.slice(0, 2).some((item) => item.label === "draw"));
  });

  it("inside a method body the missing-method offers stand down", () => {
    // The caret right after the method body's `{`: a method's own interior,
    // not the impl body's top level.
    const items = itemsAfter("fn draw(self) -> i32 {");
    assert.ok(items[0]!.kind !== CompletionItemKind.Method, `no stub offers inside a method: ${items[0]!.label}`);
    assert.ok(!items.some((item) => item.insertTextFormat === 2 && item.insertText?.includes("fn area")));
  });

  it("a plain impl and a builtin operator trait offer no method stubs", () => {
    for (const header of ["impl P {", "impl Add for P {"]) {
      const plain = ["struct P {\n  x: i32,\n}\n\n" + header + "\n"];
      const source = plain.join("");
      const h2 = createHarness();
      const uri = `file:///workspace/impl-${header.includes("Add") ? "operator" : "plain"}.rho`;
      h2.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: source },
      });
      const items = h2.request("textDocument/completion", {
        textDocument: { uri },
        position: { line: 4, character: 0 },
      }).result as CompletionItem[];
      assert.ok(
        !items.some((item) => item.kind === CompletionItemKind.Method),
        `${header} offers no method stubs: ${items.filter((i) => i.kind === CompletionItemKind.Method).map((i) => i.label)}`,
      );
    }
  });
});

describe("LSP constructor sugar completions", () => {
  const URI = "file:///workspace/constructors.rho";

  const h = createHarness();

  /** The completions with the caret right after the first `marker` occurrence. */
  const itemsAfter = (source: string, marker: string): CompletionItem[] => {
    const offset = source.indexOf(marker) + marker.length;
    assert.ok(offset > marker.length, `fixture must contain '${marker}'`);
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
    const lines = source.slice(0, offset).split("\n");
    return h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
  };

  it("offers Map.new() after a typed `Map.` with its signature as a snippet", () => {
    const items = itemsAfter(
      "fn main() -> i32 {\n  let m: Map[string, i32] = Map.\n  0\n}",
      "= Map.",
    );
    assert.deepEqual(items.map((item) => item.label), ["new()", "new(capacity)"]);
    const item = items[0]!;
    assert.equal(item.kind, CompletionItemKind.Constructor);
    assert.equal(item.insertTextFormat, 2);
    assert.equal(item.insertText, "new()$0", "the receiver is typed; the snippet spells the rest");
    assert.equal(item.detail, "Map.new() -> Map[K, V]");
    assert.match(item.documentation as string, /Create an empty map/, "the doc carries the constructor's own text");
    assert.equal(items[1]!.insertText, "new(${1:capacity})$0");
    assert.equal(
      items[1]!.detail,
      "Map.new(capacity: i32) -> Map[K, V] — pre-sizes the table for the entries to come (a hint, not a length)",
    );
  });

  it("ranks Bytes.new()'s arity forms as separate items, zero-arg first", () => {
    const items = itemsAfter(
      "fn main() -> i32 {\n  let b: Bytes = Bytes.\n  0\n}",
      "= Bytes.",
    );
    assert.deepEqual(items.map((item) => item.label), ["new()", "new(capacity)", "new(count, fill)"]);
    assert.equal(items[0]!.insertText, "new()$0");
    assert.equal(items[1]!.insertText, "new(${1:capacity})$0");
    assert.equal(items[1]!.detail, "Bytes.new(capacity: i32) -> Bytes — preallocates room for capacity appends");
    assert.equal(items[2]!.insertText, "new(${1:count}, ${2:fill})$0");
  });

  it("offers the constructor after Array. and Set. too, on the tokens alone mid-edit", () => {
    for (const [type, detail] of [
      ["Array", "Array.new() -> Array[T]"],
      ["Set", "Set.new() -> Set[T]"],
    ] as const) {
      const items = itemsAfter(
        `fn main() -> i32 {\n  let s: ${type}[i32] = ${type}.\n  0\n}`,
        `= ${type}.`,
      );
      // Array's two-argument fill/tabulate constructor rides beside the
      // zero- and one-argument forms; Set keeps the capacity-hint surface.
      const want = type === "Array" ? ["new()", "new(capacity)", "new(count, fill)"] : ["new()", "new(capacity)"];
      assert.deepEqual(items.map((item) => item.label), want, `${type}. offers the constructor`);
      assert.equal(items[0]!.detail, detail);
    }
  });

  it("the fill constructor's item carries its own law, not a bare builtin's", () => {
    const items = itemsAfter(
      "fn main() -> i32 {\n  let a: Array[i32] = Array.\n  0\n}",
      "= Array.",
    );
    const fill = items.find((item) => item.label === "new(count, fill)");
    assert.ok(fill !== undefined, "the two-argument form completes");
    assert.equal(fill.insertText, "new(${1:count}, ${2:fill})$0");
    assert.match(fill.detail as string, /count: i32, fill/);
    assert.match(fill.documentation as string, /fn\(i\) =>/);
    assert.match(fill.documentation as string, /every slot holds THAT value/);
    const bytes = itemsAfter(
      "fn main() -> i32 {\n  let b: Bytes = Bytes.\n  0\n}",
      "= Bytes.",
    );
    const bfill = bytes.find((item) => item.label === "new(count, fill)");
    assert.ok(bfill !== undefined, "Bytes' two-argument form completes");
    assert.equal(bfill.detail, "Bytes.new(count: i32, fill: byte) -> Bytes — a length-count buffer whose every byte is fill");
  });

  it("a local binding shadowing the type name keeps its meaning — no constructor offer", () => {
    const items = itemsAfter(
      "fn main() -> i32 {\n  let Map = 7;\n  Map.\n  0\n}",
      "  Map.",
    );
    assert.ok(
      !items.some((item) => item.kind === CompletionItemKind.Constructor),
      `the shadowed receiver offers its own methods, not the sugar: ${items.map((i) => i.label).join(", ")}`,
    );
    assert.ok(items.some((item) => item.label === "checked_add"), "an i32 receiver's methods");
  });

  it("completing a builtin collection type in a value position expands into its constructor", () => {
    const items = itemsAfter("fn main() -> i32 {\n  let m = \n  0\n}", "let m = ");
    const map = items.find((item) => item.label === "Map");
    assert.ok(map !== undefined);
    assert.equal(map.insertTextFormat, 2);
    assert.equal(map.insertText, "Map.new()$0");
    const bytes = items.find((item) => item.label === "Bytes");
    assert.equal(bytes!.insertText, "Bytes.new()$0");
    // Non-sugar types stay bare words.
    const i32 = items.find((item) => item.label === "i32");
    assert.equal(i32!.insertTextFormat, undefined);
    const option = items.find((item) => item.label === "Option");
    assert.equal(option!.insertTextFormat, undefined);
  });

  it("the map and set literal templates ride at the type rank and teach their laws", () => {
    const items = itemsAfter("fn main() -> i32 {\n  let m = \n  0\n}", "let m = ");
    const mapLit = items.find((item) => item.label === "map literal");
    assert.ok(mapLit !== undefined, "a map literal template is offered in a value position");
    assert.equal(mapLit.kind, CompletionItemKind.Snippet);
    assert.equal(mapLit.insertText, "{ $1: $2 }$0", "the key/value placeholders");
    assert.match(mapLit.detail ?? "", /\{\} is the empty map/);
    const setLit = items.find((item) => item.label === "set literal");
    assert.equal(setLit!.insertText, "{ $1, }$0", "the trailing comma keeps one element a set");
    // They match the type's prefix and stay at the type rank, below keywords.
    const typed = itemsAfter("fn main() -> i32 {\n  let m = m\n  0\n}", "let m = m");
    const labels = typed.map((item) => item.label);
    assert.ok(labels.includes("map literal"), "`m` reaches the template via its filterText");
    assert.ok(labels.indexOf("map literal") > labels.indexOf("match"), "templates rank below keywords");
    assert.equal(labels[labels.length - 1]!, "Map", "the last `m` match is the type at the type rank");
  });

  it("hovering the sugar's `new` shows the full spelling and the builtin it lowers to", () => {
    const source = "fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  0\n}";
    const offset = source.indexOf(".new") + 1;
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
    const lines = source.slice(0, offset).split("\n");
    const hovers = h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as Hover | null;
    assert.ok(hovers !== null, "the constructor's `new` hovers");
    assert.match(hovers.contents.value, /Map\.new\(\) -> Map\[K, V\]/);
    assert.match(hovers.contents.value, /Resolves to `fn Map\.new\[K, V\]\(\) -> Map\[K, V\]`/);
  });

  it("every form the builtins-doc table spells compiles through the real checker, arities included", () => {
    // The table lives in the compiler's builtins-doc module; this pin keeps
    // it in step with the checker's static-call rules from both sides:
    // every form the table spells compiles at exactly its arity, and one
    // argument past each head's last spelled arity is rejected — so a spec
    // added on either side without the other fails here. The `new` labels
    // ride the typed constructor annotations; the static labels
    // (`f64.fromBits(b)`, `string.fromBytes(b)`, ...) ride literals of the
    // parameter their label names.
    const annotations: Record<string, string> = {
      Array: "Array[i32]",
      Map: "Map[string, i32]",
      Set: "Set[i32]",
      Bytes: "Bytes",
      Weak: "Weak[string]",
    };
    const literalOf = (specType: string, param: string): string => {
      if (specType === "string") return param === "s" ? '"x"' : '"x".intoBytes()';
      if (specType === "Weak") return '"x"';
      if (specType === "f64") return "1i64";
      return "1";
    };
    const compiles = (lhs: string, call: string): boolean =>
      check(`fn main() -> i32 {\n  ${lhs} = ${call};\n  0\n}`).diagnostics.length === 0;
    const paramsOf = (label: string): string[] => {
      const m = /^\w+\((.*)\)$/.exec(label);
      assert.ok(m !== null, `label '${label}' must have the shape name(...)`);
      const inner = m[1] ?? "";
      return inner === "" ? [] : inner.split(",").map((p) => p.trim());
    };
    const maxArity = new Map<string, number>();
    for (const spec of RHO_BUILTIN_CONSTRUCTORS) {
      const params = paramsOf(spec.label);
      const args = params.map((param) => literalOf(spec.type, param)).join(", ");
      const call = `${spec.type}.${spec.label.replace(/\(.*\)$/, `(${args})`)}`;
      const isNew = spec.label.startsWith("new(");
      const lhs = isNew ? `  let v: ${annotations[spec.type]}` : "  let v";
      assert.ok(
        compiles(lhs, call),
        `${call} (the table's ${spec.label}) must compile`,
      );
      maxArity.set(spec.type, Math.max(maxArity.get(spec.type) ?? 0, params.length));
    }
    // One argument past the last spelled arity refuses — for the `new`
    // sugar heads (the statics have no arity family to overshoot; their
    // one spelled form is the whole surface).
    for (const [type, arity] of maxArity) {
      if (annotations[type] === undefined) continue;
      const args = Array.from({ length: arity + 1 }, (_, i) => String(i + 1)).join(", ");
      assert.ok(
        !compiles(`  let v: ${annotations[type]}`, `${type}.new(${args})`),
        `${type}.new(${args}) is past every arity the table spells and must not compile`,
      );
    }
  });
});

describe("LSP deferred initialization awareness", () => {
  const URI = "file:///workspace/deferred.rho";
  const h = createHarness();

  const open = (source: string): void => {
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
  };
  const hoverAtOffset = (source: string, needle: string): Hover | null => {
    // The cursor sits on the needle's last character (hovering whitespace
    // or a following punctuation answers null).
    const offset = source.indexOf(needle) + needle.length - 1;
    return hoverAtChar(source, offset);
  };
  const hoverAtChar = (source: string, charOffset: number): Hover | null => {
    const lines = source.slice(0, charOffset).split("\n");
    return h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as Hover | null;
  };

  it("hover on a deferred binding shows its type and, with no assignment before it, the unassigned state", () => {
    const source = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  print(\"\".len());",
      "  x",
      "}",
    ].join("\n");
    open(source);
    // The declaration's name: the flow records the declaration unassigned.
    const decl = hoverAtOffset(source, "let x");
    assert.ok(decl !== null);
    assert.match(decl.contents.value, /let x: Map\[string, i32\]/);
    assert.match(decl.contents.value, /starts unassigned/);
    // The later use is the checker's use-before-assignment error, and the
    // hover states that exactly.
    const use = hoverAtOffset(source, "\n  x");
    assert.ok(use !== null);
    assert.match(use.contents.value, /let x: Map\[string, i32\]/);
    assert.match(use.contents.value, /not assigned here/);
    assert.match(use.contents.value, /use-before-assignment error/);
  });

  it("after the initializing assignment the hover states the assigned fact exactly", () => {
    const source = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  x = {};",
      "  x",
      "}",
    ].join("\n");
    open(source);
    const hover = hoverAtOffset(source, "\n  x");
    assert.match(hover!.contents.value, /let x: Map\[string, i32\]/);
    assert.match(hover!.contents.value, /assigned here/, "the flow query proves the assignment ran on every path");
    assert.doesNotMatch(hover!.contents.value, /not assigned here/);
    // Hovering the assignment's own target says the same: this statement is
    // the initialization the later reads lean on. The cursor sits on the
    // target name itself.
    const target = hoverAtChar(source, source.indexOf("x = {}"));
    assert.ok(target !== null);
    assert.match(target!.contents.value, /assigned here/);
  });

  it("at a one-sided if-join the hover states the unassigned fact exactly — the error's own position", () => {
    const branched = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  if 1 < 2 {",
      "    x = {};",
      "  }",
      "  x",
      "}",
    ].join("\n");
    open(branched);
    const branchHover = hoverAtOffset(branched, "\n  x");
    assert.match(branchHover!.contents.value, /not assigned here/, "one branch assigning leaves the join unassigned");
    assert.match(branchHover!.contents.value, /use-before-assignment error/);
    // Inside the arm, after the assignment, the state flips to assigned.
    const insideSource = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  if 1 < 2 {",
      "    x = {};",
      "    x",
      "  }",
      "  0",
      "}",
    ].join("\n");
    open(insideSource);
    const insideHover = hoverAtOffset(insideSource, "\n    x");
    assert.match(insideHover!.contents.value, /assigned here/, "assigned on every path inside the arm after the assignment");
    // Both arms assigning is the checker's assigned-at-the-join case.
    const bothArms = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  if 1 < 2 {",
      "    x = {};",
      "  } else {",
      "    x = {};",
      "  }",
      "  x",
      "}",
    ].join("\n");
    open(bothArms);
    const joinHover = hoverAtOffset(bothArms, "\n  x");
    assert.match(joinHover!.contents.value, /assigned here/, "both arms assigning makes the join assigned");
  });

  it("a loop body's assignment never survives the loop — the hover says so at the exit read", () => {
    const source = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  while 1 < 2 {",
      "    x = {};",
      "  }",
      "  x",
      "}",
    ].join("\n");
    open(source);
    const exitHover = hoverAtOffset(source, "\n  x");
    assert.match(exitHover!.contents.value, /not assigned here/, "the loop exit stays unassigned");
    const bodySource = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  while 1 < 2 {",
      "    x = {};",
      "    x",
      "  }",
      "  0",
      "}",
    ].join("\n");
    open(bodySource);
    const bodyHover = hoverAtOffset(bodySource, "\n    x");
    assert.match(bodyHover!.contents.value, /assigned here/, "assigned inside the body, after the assignment");
  });

  it("a closure's capture of an unassigned deferred binding hovers unassigned at the error position", () => {
    const source = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  let f = fn() -> Map[string, i32] { x };",
      "  return 0;",
      "}",
    ].join("\n");
    open(source);
    // The cursor sits on the `x` inside the closure body.
    const captureHover = hoverAtChar(source, source.indexOf("{ x };") + 2);
    assert.ok(captureHover !== null);
    assert.match(captureHover.contents.value, /not assigned here/, "the capture is the checker's read, and it is unassigned");
    // And the assigned counterpart captures happily.
    const assigned = [
      "fn main() -> i32 {",
      "  let x: Map[string, i32];",
      "  x = {};",
      "  let f = fn() -> Map[string, i32] { x };",
      "  return 0;",
      "}",
    ].join("\n");
    open(assigned);
    const assignedHover = hoverAtChar(assigned, assigned.indexOf("{ x };") + 2);
    assert.ok(assignedHover !== null);
    assert.match(assignedHover.contents.value, /assigned here/);
  });

  it("a deferred binding completes like any local, with its annotated type", () => {
    const source = "fn main() -> i32 {\n  let x: Map[string, i32];\n  x\n}";
    open(source);
    const offset = source.indexOf("\n  x") + "\n  x".length;
    const lines = source.slice(0, offset).split("\n");
    const items = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }).result as CompletionItem[];
    const x = items.find((item) => item.label === "x");
    assert.ok(x !== undefined, "the deferred binding is offered");
    assert.equal(x.kind, CompletionItemKind.Variable);
    assert.equal(x.detail, "Map[string, i32]");
  });

  it("the checker's use-before-assignment error reaches the editor's diagnostics", () => {
    const source = "fn main() -> i32 {\n  let x: Map[string, i32];\n  print(\"\".len());\n  x\n}";
    open(source);
    const diagnostics = h.lastDiagnostics(URI)!.diagnostics;
    const unassigned = diagnostics.find((d) => d.message.includes("it is not assigned yet"));
    assert.ok(unassigned !== undefined, `the deferred-read error publishes: ${diagnostics.map((d) => d.message).join(" | ")}`);
    assert.equal(unassigned.range.start.line, 3, "the error sits on the read, not the declaration");
  });
});

describe("LSP overload awareness", () => {
  const URI = "file:///workspace/overloads.rho";
  const h = createHarness();

  const open = (source: string): void => {
    h.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
  };
  const hoverAt = (source: string, line: number, character: number): Hover | null =>
    h.request("textDocument/hover", {
      textDocument: { uri: URI },
      position: { line, character },
    }).result as Hover | null;

  // A two-arity set and a three-member set: the shapes the editor must
  // present whole — one signature per member, never just the first.
  const TWO_ARITY = [
    "fn scale(v: i32) -> i32 {",
    "  v",
    "}",
    "fn scale(v: i32, k: i32) -> i32 {",
    "  v * k",
    "}",
    "fn main() -> i32 {",
    "  scale(3) + scale(3, 4)",
    "}",
  ].join("\n");

  it("hover shows every overload of the name, one signature per line, in declaration order", () => {
    open(TWO_ARITY);
    // From a call site and from each member's own declaration alike.
    for (const [line, character] of [
      [7, 3], // the zero-arity call `scale(3)`
      [7, 13], // the two-arg call `scale(3, 4)`
      [0, 4], // the first member's declaration
      [3, 4], // the second member's declaration
    ] as const) {
      const hover = hoverAt(TWO_ARITY, line, character);
      assert.ok(hover !== null, `hover answers at ${line}:${character}`);
      const value = hover.contents.value;
      assert.match(value, /fn scale\(v: i32\) -> i32/, "the one-argument member's line");
      assert.match(value, /fn scale\(v: i32, k: i32\) -> i32/, "the two-argument member's line");
      assert.ok(
        value.indexOf("fn scale(v: i32) -> i32") < value.indexOf("fn scale(v: i32, k: i32) -> i32"),
        "declaration order",
      );
      assert.doesNotMatch(value, /\$/, "no mangled internal name leaks into a hover line");
    }
  });

  it("a three-overload fn hovers with all three signatures", () => {
    const source = [
      "fn show(x: i32) -> i32 {",
      "  x",
      "}",
      "fn show(x: i32, y: i32) -> i32 {",
      "  x + y",
      "}",
      "fn show(s: string) -> i32 {",
      "  s.len()",
      "}",
      "fn main() -> i32 {",
      "  show(1) + show(2, 3) + show(\"a\")",
      "}",
    ].join("\n");
    open(source);
    const hover = hoverAt(source, 10, 3);
    assert.ok(hover !== null);
    const value = hover.contents.value;
    assert.match(value, /fn show\(x: i32\) -> i32/);
    assert.match(value, /fn show\(x: i32, y: i32\) -> i32/);
    assert.match(value, /fn show\(s: string\) -> i32/);
  });

  it("rename from any member's declaration maps the whole set — every member and every call", () => {
    open(TWO_ARITY);
    for (const [line, character] of [
      [0, 4], // the first member's declaration
      [3, 4], // the second member's declaration — the set's later member
      [7, 3], // a call site
    ] as const) {
      const resp = h.request("textDocument/rename", {
        textDocument: { uri: URI },
        position: { line, character },
        newName: "resize",
      });
      assert.equal(resp.error, undefined);
      const edit = resp.result as WorkspaceEdit | null;
      assert.ok(edit !== null, `rename answers at ${line}:${character}`);
      assert.equal(edit.documentChanges.length, 1);
      const change = edit.documentChanges[0]!;
      const edits = change.edits;
      assert.equal(edits.length, 4, "two declarations and two calls rename together");
      const renamed = applyEdits(TWO_ARITY, edits);
      assert.equal(
        renamed,
        TWO_ARITY.replaceAll("scale", "resize"),
        "every occurrence renames, from any starting member",
      );
    }
  });

  it("completion offers the set once, with every arity in the detail", () => {
    open(TWO_ARITY);
    const items = h.request("textDocument/completion", {
      textDocument: { uri: URI },
      position: { line: 7, character: 2 },
    }).result as CompletionItem[];
    const scales = items.filter((item) => item.label === "scale");
    assert.equal(scales.length, 1, "one item per name, not one per member");
    assert.equal(scales[0]!.kind, CompletionItemKind.Function);
    const detail = scales[0]!.detail ?? "";
    assert.match(detail, /fn scale\(v: i32\) -> i32/);
    assert.match(detail, /fn scale\(v: i32, k: i32\) -> i32/);
    assert.doesNotMatch(detail, /\$/, "no mangled internal name leaks into the picker");
  });
});

describe("LSP collection literal diagnostics", () => {
  const URI = "file:///workspace/literals.rho";

  /** Open `source` and return its published rho diagnostics. */
  const publish = (source: string): LspDiagnostic[] => {
    const h2 = createHarness();
    h2.notify("textDocument/didOpen", {
      textDocument: { uri: URI, languageId: "rho", version: 1, text: source },
    });
    return h2.lastDiagnostics(URI)!.diagnostics;
  };

  it("a map literal's key and value errors underline the offending entry parts", () => {
    const source = 'fn main() -> i32 {\n  let m: Map[string, i32] = { 1: "a", "b": 2 };\n  0\n}';
    const diagnostics = publish(source);
    const keyError = diagnostics.find((d) => d.message.includes("map literal key"));
    assert.ok(keyError !== undefined, `the key error publishes: ${diagnostics.map((d) => d.message).join(" | ")}`);
    const keyText = source.slice(
      positionToOffset(source, keyError.range.start),
      positionToOffset(source, keyError.range.end),
    );
    assert.equal(keyText, "1", "the error underlines the key `1`, where the string was expected");
    const valueError = diagnostics.find((d) => d.message.includes("map literal value"));
    assert.ok(valueError !== undefined);
    const valueText = source.slice(
      positionToOffset(source, valueError.range.start),
      positionToOffset(source, valueError.range.end),
    );
    assert.equal(valueText, '"a"', "the value error underlines the value literal itself");
  });

  it("an array literal's mixed element is reported against its own position", () => {
    const source = 'fn main() -> i32 {\n  let a: Array[i32] = [1, "x", 3];\n  0\n}';
    const diagnostics = publish(source);
    const elementError = diagnostics.find((d) => d.message.includes("array literal element"));
    assert.ok(elementError !== undefined, `the element error publishes: ${diagnostics.map((d) => d.message).join(" | ")}`);
    const text = source.slice(
      positionToOffset(source, elementError.range.start),
      positionToOffset(source, elementError.range.end),
    );
    assert.equal(text, '"x"');
  });
});

describe("LSP loop-value and the zip form", () => {
  const ZIP_URI = "file:///workspace/ziploop.rho";
  const ZIP_SOURCE = [
    "fn find(xs: Array[i32], ys: Array[i32]) -> i32 {",
    "  let mut found = -1;",
    "  loop {",
    "    for a, b in xs, ys {",
    "      if a * b > 15 {",
    "        found = a * b;",
    "      }",
    "    }",
    "    break found;",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  find([1, 2, 3], [10, 20, 30])",
    "}",
  ].join("\n");

  function openZip(h: ReturnType<typeof createHarness>): void {
    h.notify("textDocument/didOpen", {
      textDocument: { uri: ZIP_URI, languageId: "rho", version: 1, text: ZIP_SOURCE },
    });
  }

  it("publishes no error diagnostics for the loop-value + zip program", () => {
    const h = createHarness();
    openZip(h);
    const diags = h.lastDiagnostics(ZIP_URI);
    assert.ok(diags !== undefined);
    assert.deepEqual(
      diags.diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error),
      [],
      JSON.stringify(diags.diagnostics),
    );
  });

  it("hovers the zip's second element binding with its element type", () => {
    const h = createHarness();
    openZip(h);
    // Hover on the second binding's use `b` in the guard's `a * b`.
    const bHover = h.request("textDocument/hover", {
      textDocument: { uri: ZIP_URI },
      position: positionOf(ZIP_SOURCE, "b > 15"),
    }).result as Hover | null;
    assert.ok(bHover !== null, "expected a hover on the zip's second binding");
    assert.match(bHover.contents.value, /i32/);
  });

  it("completes both zip element bindings inside the body", () => {
    const h = createHarness();
    openZip(h);
    const items = h.request("textDocument/completion", {
      textDocument: { uri: ZIP_URI },
      position: positionOf(ZIP_SOURCE, "found = a"),
    }).result as CompletionItem[];
    const a = items.find((item) => item.label === "a");
    assert.ok(a !== undefined, "the zip's first element should complete");
    assert.match(a.detail ?? "", /i32/);
    const b = items.find((item) => item.label === "b");
    assert.ok(b !== undefined, "the zip's second element should complete");
    assert.match(b.detail ?? "", /i32/);
  });

  it("hovers the loop's break-value binding through the join type", () => {
    const h = createHarness();
    openZip(h);
    // Hover the binding's use on the `break found;` line.
    const foundHover = h.request("textDocument/hover", {
      textDocument: { uri: ZIP_URI },
      position: positionOf(ZIP_SOURCE, "found;"),
    }).result as Hover | null;
    assert.ok(foundHover !== null, "expected a hover on the break's value binding");
    assert.match(foundHover.contents.value, /i32/);
  });
});
