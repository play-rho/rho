import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RHO_CONFIG,
  LspServer,
  mergeRhoConfig,
  type WireInlayHint,
  type LspTextEdit,
  type PublishDiagnosticsParams,
  type RhoConfigPartial,
  type RhoServerConfig,
} from "../src/handlers.js";

/**
 * The configuration surface: the `rho` section the client holds, arriving
 * through all three LSP carriers — `initializationOptions` at initialize,
 * `workspace/didChangeConfiguration` on a settings change, and the server's
 * own `workspace/configuration` pull — and governing the `rho.inlay.*`,
 * `rho.lint.*` and `rho.format.*` knobs. The publish-shaped knob (the lint
 * filter) re-publishes every open document when it changes; the pull-shaped
 * ones (the hint kinds, the formatter) apply from the next request. Merges
 * are key-wise over what the server already holds, so one namespace's
 * change never resets the others and a wrongly-typed value is ignored
 * rather than guessed.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  outgoingRequests: Array<{ id: string | number; method: string; params: unknown }>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  respond: (id: string | number, result: unknown) => void;
  open: (uri: string, text: string) => void;
  diagnosticsFor: (uri: string) => PublishDiagnosticsParams[];
}

function createHarness(options?: { sendRequest?: boolean }): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  const outgoingRequests: Array<{ id: string | number; method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    ...(options?.sendRequest
      ? {
          sendRequest: (request) => {
            outgoingRequests.push({ id: request.id, method: request.method, params: request.params });
          },
        }
      : {}),
  });
  const h: Harness = {
    server,
    notifications,
    outgoingRequests,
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
    respond(id: string | number, result: unknown): void {
      server.handleMessage({ jsonrpc: "2.0", id, result });
    },
    open(uri: string, text: string): void {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text },
      });
    },
    diagnosticsFor(uri: string): PublishDiagnosticsParams[] {
      return notifications
        .filter((n) => n.method === "textDocument/publishDiagnostics")
        .map((n) => n.params as PublishDiagnosticsParams)
        .filter((p) => p.uri === uri);
    },
  };
  return h;
}

const URI = "file:///workspace/config.rho";

const LINT_SOURCE = [
  "fn main() -> i32 {",
  "  let a = 1.5;",
  "  let b = 2.5;",
  "  let n = a + b;",
  "  n + n;",
  "  if a == b { return 1; }",
  "  0",
  "}",
].join("\n");

const HINT_SOURCE = [
  "fn connect(host: string, port: i32) -> i32 {",
  "  port",
  "}",
  "",
  "fn main() -> i32 {",
  '  let code = connect("rho.dev", 7070);',
  "  let n = 3;",
  "  code + n",
  "}",
].join("\n");

const paramHints = (hints: WireInlayHint[]): WireInlayHint[] => hints.filter((hint) => hint.kind === 2);
const typeHints = (hints: WireInlayHint[]): WireInlayHint[] => hints.filter((hint) => hint.kind === 1);

describe("rho configuration: the carriers and the knobs", () => {
  it("starts at the defaults and merges a partial section key-wise", () => {
    assert.deepEqual(DEFAULT_RHO_CONFIG, {
      inlay: { typeHints: true, parameterHints: true },
      lint: { disabled: [] },
      format: { enabled: true },
      analysis: { analysisTimeoutMs: 30000, requestTimeoutMs: 10000, maxDocumentBytes: 1048576 },
    });
    const seeded: RhoServerConfig = mergeRhoConfig(DEFAULT_RHO_CONFIG, {
      lint: { disabled: ["W0016"] },
    });
    assert.deepEqual(seeded, {
      inlay: { typeHints: true, parameterHints: true },
      lint: { disabled: ["W0016"] },
      format: { enabled: true },
      analysis: { analysisTimeoutMs: 30000, requestTimeoutMs: 10000, maxDocumentBytes: 1048576 },
    }, "one namespace's value never resets the others");
    const narrowed = mergeRhoConfig(seeded, { lint: { disabled: [] } });
    assert.deepEqual(narrowed.lint.disabled, [], "a narrowed list is a replacement, not a union");
    const garbage = mergeRhoConfig(DEFAULT_RHO_CONFIG, {
      // Wrongly-typed values are ignored, not guessed; an unknown namespace
      // on the wire rides through the cast and changes nothing.
      inlay: { typeHints: "no" as unknown as boolean },
      whatever: {},
    } as RhoConfigPartial);
    assert.equal(garbage.inlay.typeHints, true);
    assert.equal(mergeRhoConfig(DEFAULT_RHO_CONFIG, undefined), DEFAULT_RHO_CONFIG);
  });

  it("merges the analysis namespace per value, refusing wrongly-typed budgets", () => {
    const changed = mergeRhoConfig(DEFAULT_RHO_CONFIG, {
      analysis: { maxDocumentBytes: 2048 },
    });
    assert.deepEqual(changed.analysis, {
      analysisTimeoutMs: 30000,
      requestTimeoutMs: 10000,
      maxDocumentBytes: 2048,
    }, "one budget's change keeps the other two");
    const refused = mergeRhoConfig(DEFAULT_RHO_CONFIG, {
      analysis: { analysisTimeoutMs: "forever", requestTimeoutMs: -5 } as unknown as Partial<RhoServerConfig["analysis"]>,
    });
    assert.deepEqual(refused.analysis, DEFAULT_RHO_CONFIG.analysis, "a non-number and a negative are both ignored");
    const zero = mergeRhoConfig(DEFAULT_RHO_CONFIG, { analysis: { analysisTimeoutMs: 0 } });
    assert.equal(zero.analysis.analysisTimeoutMs, 0, "0 is a valid budget (the disable value)");
  });

  it("seeds the knobs from initializationOptions at initialize", () => {
    const h = createHarness();
    const result = h.request("initialize", {
      capabilities: {},
      initializationOptions: {
        inlay: { parameterHints: false },
        lint: { disabled: ["W0015"] },
        format: { enabled: false },
      },
    });
    assert.ok(result.capabilities.inlayHintProvider, "the provider stays advertised: the knob is server-side");
    // The parameter hints are off; the let-type hints stay on.
    h.open(URI, HINT_SOURCE);
    assert.deepEqual(h.diagnosticsFor(URI).at(-1)?.diagnostics.map((d) => d.message), []);
    const hints = h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[];
    assert.deepEqual(paramHints(hints), [], "rho.inlay.parameterHints = false silences the call sites");
    assert.ok(typeHints(hints).some((hint) => hint.label === ": i32"), "the type hints stay on");
    // The formatter is off.
    const formatting = h.request("textDocument/formatting", {
      textDocument: { uri: URI },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.equal(formatting, null, "rho.format.enabled = false refuses to format");
  });

  it("re-publishes every open document's diagnostics when the lint filter changes", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    h.notify("initialized", {});
    h.open(URI, LINT_SOURCE);
    const withLints = h.diagnosticsFor(URI).at(-1)!;
    const codes = withLints.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("W0015"), JSON.stringify(codes));
    assert.ok(codes.includes("W0016"), JSON.stringify(codes));

    const publishesBefore = h.diagnosticsFor(URI).length;
    h.notify("workspace/didChangeConfiguration", {
      settings: { rho: { lint: { disabled: ["W0015"] } } },
    });
    const after = h.diagnosticsFor(URI);
    assert.equal(after.length, publishesBefore + 1, "the change re-publishes without a buffer edit");
    const republished = after.at(-1)!;
    const afterCodes = republished.diagnostics.map((d) => d.code);
    assert.ok(!afterCodes.includes("W0015"), "the disabled warning is gone");
    assert.ok(afterCodes.includes("W0016"), "the other lint survives the filter");

    // Re-enabling restores it: a narrowed list is a replacement.
    h.notify("workspace/didChangeConfiguration", {
      settings: { rho: { lint: { disabled: [] } } },
    });
    const restored = h.diagnosticsFor(URI).at(-1)!;
    assert.ok(restored.diagnostics.map((d) => d.code).includes("W0015"));
  });

  it("applies the whole settings tree and the bare section alike on didChangeConfiguration", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    h.notify("initialized", {});
    h.open(URI, HINT_SOURCE);
    // The full-tree shape (what a client with full configuration sync sends).
    h.notify("workspace/didChangeConfiguration", {
      settings: { rho: { inlay: { typeHints: false } } },
    });
    let hints = h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[];
    assert.deepEqual(typeHints(hints), [], "the full-tree shape seeds the section");
    assert.ok(paramHints(hints).length === 2, JSON.stringify(hints));
    // The bare-section shape (a client that pushes only what changed).
    h.notify("workspace/didChangeConfiguration", {
      settings: { inlay: { typeHints: true, parameterHints: false } },
    });
    hints = h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[];
    assert.ok(typeHints(hints).some((hint) => hint.label === ": i32"), "the type hints come back");
    assert.deepEqual(paramHints(hints), [], "the parameter hints stay off — merges are key-wise");
  });

  it("pulls the rho section over workspace/configuration after the handshake and applies the answer", () => {
    const h = createHarness({ sendRequest: true });
    h.request("initialize", { capabilities: {} });
    h.notify("initialized", {});
    assert.equal(h.outgoingRequests.length, 1, "one pull per session");
    const pull = h.outgoingRequests[0]!;
    assert.equal(pull.method, "workspace/configuration");
    assert.deepEqual((pull.params as { items: Array<{ section: string }> }).items, [{ section: "rho" }]);

    h.open(URI, HINT_SOURCE);
    assert.deepEqual(paramHints(h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[]).length, 2);
    // The client's answer turns the parameter hints off.
    h.respond(pull.id, [{ inlay: { parameterHints: false } }]);
    const hints = h.request("textDocument/inlayHint", { textDocument: { uri: URI } }) as WireInlayHint[];
    assert.deepEqual(paramHints(hints), [], "the pull's answer governs the next request");
    assert.ok(typeHints(hints).length > 0, "the untouched knob keeps its value");
  });

  it("never sends the pull without a request channel, and survives a stray response", () => {
    const h = createHarness();
    h.request("initialize", { capabilities: {} });
    h.notify("initialized", {});
    assert.equal(h.outgoingRequests.length, 0, "no channel, no pull — the push channels carry the config");
    // A response to an id nothing waits on is dropped, not an error.
    h.respond(9999, { lint: { disabled: ["W0016"] } });
    assert.deepEqual(h.server.rhoConfig.lint.disabled, [], "a stray answer configures nothing");
  });
});
