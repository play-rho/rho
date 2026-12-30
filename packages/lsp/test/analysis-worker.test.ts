import { describe, it, after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspServer } from "../src/handlers.js";
import type { LogMessageParams } from "../src/handlers.js";
import type { PublishDiagnosticsParams } from "../src/analysis/index.js";

/**
 * The analysis floor in worker mode: the production path where every parse
 * and type check runs off the server thread. Each acceptance law of the
 * floor is driven end-to-end against real temp files — the re-check count
 * per keystroke (changed file plus its importers, wall-clock-free), the
 * cancel that produces no diagnostics for the stale text, the unsaved edit
 * in an imported file showing in the importer, the memo that keeps a
 * same-text publish from re-checking anything, and the code action answer
 * split by `context.only`.
 *
 * The deterministic mid-flight observations ride the server's checkpoint
 * hold seam (`holdAnalysisFor` / `releaseAnalysisHold`): a held run parks
 * at its checkpoints until the release, so a cancel provably lands on a
 * run that has not finished — no sleeps, no races.
 */

interface Notification {
  method: string;
  params: any;
}

interface Harness {
  server: LspServer;
  notifications: Notification[];
  rechecks: Map<string, number>;
  request: (method: string, params?: unknown) => Promise<any>;
  requestSync: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  change: (uri: string, version: number, text: string) => void;
  publishes: (uri: string) => PublishDiagnosticsParams[];
  lastPublish: (uri: string) => PublishDiagnosticsParams | undefined;
  rechecked: (path: string) => number;
  settle: (uri: string) => Promise<void>;
}

/** The harness under test, for the shared teardown: a server whose worker
 * thread is terminated after each test, so no idle worker outlives the
 * suite and the runner exits cleanly. */
let liveHarness: Harness | undefined;

function createWorkerHarness(): Harness {
  const notifications: Notification[] = [];
  const rechecks = new Map<string, number>();
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    onProjectFileRead: () => {},
    onFileRechecked: (filePath) => rechecks.set(filePath, (rechecks.get(filePath) ?? 0) + 1),
    workerAnalysis: true,
  });
  let nextId = 1;
  const harness: Harness = {
    server,
    notifications,
    rechecks,
    async request(method: string, params?: unknown): Promise<any> {
      const resp = await server.handleMessageAsync({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      return resp;
    },
    requestSync(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined && !(resp instanceof Promise), `${method} must answer synchronously here`);
      return resp;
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
    publishes(uri: string): PublishDiagnosticsParams[] {
      return notifications
        .filter((n) => n.method === "textDocument/publishDiagnostics" && n.params.uri === uri)
        .map((n) => n.params as PublishDiagnosticsParams);
    },
    lastPublish(uri: string): PublishDiagnosticsParams | undefined {
      const all = this.publishes(uri);
      return all[all.length - 1];
    },
    rechecked(path: string): number {
      return rechecks.get(path) ?? 0;
    },
    async settle(uri: string): Promise<void> {
      await server.whenSettled(uri);
    },
  };
  liveHarness = harness;
  return harness;
}

/** Waits until `predicate` holds, probing on an interval — the bounded
 * wait for an ASYNC answer whose completion moment is the worker's. */
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("the analysis worker (the LSP's production floor)", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-worker-"));
  const aPath = join(dir, "a.rho");
  const bPath = join(dir, "b.rho");
  const cPath = join(dir, "c.rho");

  const bClean = ["pub fn twice(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n");
  const aClean = 'import "b";\n\nfn main() -> i32 {\n  b.twice(2)\n}\n';
  const cClean = ["fn unrelated() -> i32 {", "  7", "}", ""].join("\n");
  const bBroken = 'pub fn twice(x: i32) -> string {\n  5\n}\n';
  const aBroken = 'import "b";\n\nfn main() -> i32 {\n  let s: i32 = "text";\n  b.twice(2)\n}\n';

  before(() => {
    writeFileSync(aPath, aClean);
    writeFileSync(bPath, bClean);
    writeFileSync(cPath, cClean);
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    liveHarness?.server.disposeWorker();
    liveHarness = undefined;
  });

  const aUri = pathToFileURL(aPath).href;
  const bUri = pathToFileURL(bPath).href;
  const cUri = pathToFileURL(cPath).href;

  it("analyzes off the server thread and publishes the project check's diagnostics", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    h.open(aUri, aClean);
    await h.settle(aUri);
    assert.deepEqual(h.lastPublish(aUri)?.diagnostics, [], "the clean project publishes nothing");

    h.change(aUri, 2, aBroken);
    await h.settle(aUri);
    const diags = h.lastPublish(aUri)?.diagnostics ?? [];
    assert.ok(
      diags.some((d) => d.message.includes("expected 'i32'")),
      `the fresh analysis publishes the type error: ${JSON.stringify(diags)}`,
    );
    assert.equal(h.server.getDocument(aUri)?.version, 2, "the worker's state is the newest text");
    assert.ok(h.server.getDocument(aUri)?.project !== undefined, "the merged project tables ride the state");
  });

  it("the worker survives a completed job — the posted state stays structured-cloneable", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    const workerLost = (): boolean =>
      h.notifications.some(
        (n) =>
          n.method === "window/logMessage" &&
          String((n.params as { message?: string }).message).includes("analysis worker lost"),
      );
    h.open(aUri, aClean);
    await h.settle(aUri);
    assert.deepEqual(h.lastPublish(aUri)?.diagnostics, [], "the clean project publishes nothing");
    // A completed run posts its document state across the thread boundary:
    // a value the structured clone refuses (a function the compiler's check
    // result carries for the lowerer) throws a DataCloneError inside the
    // worker, the thread dies, the log names the loss, and every later
    // analysis quietly falls back to the server thread. The floor's law is
    // that none of that happens — the same worker keeps serving dispatches.
    assert.ok(!workerLost(), "the worker thread survived the job's completion post");
    h.change(aUri, 2, aBroken);
    await h.settle(aUri);
    assert.ok(!workerLost(), "the worker thread still served the second dispatch");
    const diags = h.lastPublish(aUri)?.diagnostics ?? [];
    assert.ok(
      diags.some((d) => d.message.includes("expected 'i32'")),
      `the fresh analysis publishes the type error: ${JSON.stringify(diags)}`,
    );
  });

  it("re-checks the changed file plus its importers per keystroke — nothing else", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    h.open(aUri, aClean);
    await h.settle(aUri);
    h.open(bUri, bClean);
    await h.settle(bUri);
    h.open(cUri, cClean);
    await h.settle(cUri);
    // The open round also ran the dependents' follow-up (a re-published from
    // its memo when b opened); the baseline starts here, after the dust.
    const baseA = h.rechecked(aPath);
    const baseB = h.rechecked(bPath);
    const baseC = h.rechecked(cPath);
    assert.equal(baseB, 1, "b analyzed once at open");
    assert.equal(baseC, 1, "c analyzed once at open");

    // One keystroke in b: b's own job, and a — whose last check served b —
    // re-analyzes. c never imports b and its served state holds: no job.
    h.change(bUri, 2, bBroken);
    await h.settle(bUri);
    await h.settle(aUri);
    assert.equal(h.rechecked(bPath), baseB + 1, "the changed file re-checked exactly once");
    assert.equal(h.rechecked(aPath), baseA + 1, "the importer re-checked exactly once");
    assert.equal(h.rechecked(cPath), baseC, "the unrelated open document is not re-checked");

    // A second keystroke: the same law, again from the new baseline.
    const baseA2 = h.rechecked(aPath);
    const baseB2 = h.rechecked(bPath);
    h.change(bUri, 3, bClean);
    await h.settle(bUri);
    await h.settle(aUri);
    assert.equal(h.rechecked(bPath), baseB2 + 1);
    assert.equal(h.rechecked(aPath), baseA2 + 1);
    assert.equal(h.rechecked(cPath), baseC);
  });

  it("serves a same-text publish from the memo without re-checking", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    h.open(aUri, aClean);
    await h.settle(aUri);
    const afterOpen = h.rechecked(aPath);
    assert.equal(afterOpen, 1, "the open analyzed once");

    // didSave after didChange — the same text, the same disk: the memo
    // answers and the instrument stays silent.
    h.change(aUri, 2, aClean);
    await h.settle(aUri);
    await waitFor(() => (h.lastPublish(aUri)?.diagnostics ?? []).length === 0, "the memo-served publish");
    assert.equal(h.rechecked(aPath), afterOpen, "the memo-served publish never re-checks");
  });

  it("shows an unsaved edit in an imported file inside the importer's diagnostics", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    // The importer opens alone: its check reads b from the disk (clean).
    h.open(aUri, aClean);
    await h.settle(aUri);
    assert.deepEqual(h.lastPublish(aUri)?.diagnostics, [], "clean while b is clean on disk");

    // b opens with an UNSAVED broken buffer — the disk stays clean. The
    // importer re-analyzes through the overlay and sees the buffer text.
    h.open(bUri, bBroken);
    await h.settle(bUri);
    await h.settle(aUri);
    const aDiags = h.lastPublish(aUri)?.diagnostics ?? [];
    assert.ok(
      aDiags.some((d) => d.message.includes("expected 'i32'")),
      `the importer shows the unsaved edit's consequence at its call site: ${JSON.stringify(aDiags)}`,
    );
    // The broken buffer publishes under itself, in its own coordinates.
    const bDiags = h.lastPublish(bUri)?.diagnostics ?? [];
    assert.ok(
      bDiags.some((d) => d.message.includes("expected 'string'")),
      `the broken buffer publishes under itself: ${JSON.stringify(bDiags)}`,
    );
  });

  it("a cancelled request produces no diagnostics for the stale text", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    h.open(aUri, aClean);
    await h.settle(aUri);
    const publishesBefore = h.publishes(aUri).length;

    // Park the next analysis at its checkpoints: the keystroke landed, the
    // run provably has not finished.
    h.server.holdAnalysisFor(aUri);
    h.change(aUri, 2, aBroken);

    // The hover rides the in-flight analysis (it is deferred, not answered
    // stale), and the client cancels it while it waits.
    const pending = h.server.handleMessageAsync({
      jsonrpc: "2.0",
      id: 77,
      method: "textDocument/hover",
      params: { textDocument: { uri: aUri }, position: { line: 3, character: 3 } },
    });
    assert.ok(pending instanceof Promise, "the racing request defers");
    h.notify("$/cancelRequest", { id: 77 });
    h.server.releaseAnalysisHold();

    const settled = (await pending) as any;
    assert.equal(settled.error?.code, -32800, "the cancelled request answers RequestCancelled");
    assert.equal(settled.error?.message, "Request cancelled");

    // No publish may carry the stale text's view: the cancelled run never
    // publishes, so the document's panel keeps the pre-change state.
    await h.settle(aUri);
    const since = h.publishes(aUri).slice(publishesBefore);
    for (const publish of since) {
      assert.equal(
        (publish.diagnostics ?? []).some((d) => d.message.includes("expected 'i32'")),
        false,
        `a cancelled run's diagnostics leaked: ${JSON.stringify(publish)}`,
      );
    }
  });

  it("a request that races an in-flight analysis answers from the freshest state", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    h.open(aUri, aClean);
    await h.settle(aUri);

    h.server.holdAnalysisFor(aUri);
    h.change(aUri, 2, aBroken);
    const pending = h.server.handleMessageAsync({
      jsonrpc: "2.0",
      id: 91,
      method: "textDocument/documentSymbol",
      params: { textDocument: { uri: aUri } },
    });
    assert.ok(pending instanceof Promise, "the request defers behind the analysis");
    h.server.releaseAnalysisHold();
    const settled = (await pending) as any;
    assert.equal(settled.error, undefined, "the answer arrives once the fresh analysis settles");
    assert.equal(h.server.getDocument(aUri)?.version, 2, "the state the answer rode is the newest text");
  });

  it("the checkpoint hold parks the run until the release (the worker's seam, pinned)", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    h.open(aUri, aClean);
    await h.settle(aUri);
    const rechecksAfterOpen = h.rechecked(aPath);

    h.server.holdAnalysisFor(aUri);
    h.change(aUri, 2, aBroken);
    let settled = false;
    const probe = h.settle(aUri).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(settled, false, "a held run does not settle");
    assert.equal(h.rechecked(aPath), rechecksAfterOpen, "the held run has not re-checked anything yet");
    h.server.releaseAnalysisHold();
    await probe;
    assert.equal(settled, true, "the release wakes the parked checkpoints");
    assert.equal(h.rechecked(aPath), rechecksAfterOpen + 1, "the released run completes");
  });

  it("context.only splits the code action answer by the menu that asked", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    const refactorUri = pathToFileURL(join(dir, "actions.rho")).href;
    const actionsSource = [
      'import "zeta";',
      'import "alpha";',
      "",
      "fn main() -> i32 {",
      "  let n = 5;",
      "  n + 1",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(dir, "actions.rho"), actionsSource);
    h.open(refactorUri, actionsSource);
    await h.settle(refactorUri);

    const ask = async (only?: string[]) => {
      const resp = await h.request("textDocument/codeAction", {
        textDocument: { uri: refactorUri },
        range: { start: { line: 4, character: 2 }, end: { line: 4, character: 11 } },
        context: { diagnostics: [], ...(only !== undefined ? { only } : {}) },
      });
      return (resp.result ?? []) as Array<{ kind: string; title: string }>;
    };

    const everything = await ask();
    assert.ok(everything.some((a) => a.kind === "refactor.inline"), "the inline action exists");
    assert.ok(everything.some((a) => a.kind === "source.organizeImports"), "organize imports exists");

    const refactors = await ask(["refactor"]);
    assert.ok(refactors.length > 0, "the Refactor menu gets actions");
    for (const action of refactors) {
      assert.ok(action.kind.startsWith("refactor"), `only refactors: ${action.kind}`);
    }
    const sources = await ask(["source"]);
    assert.ok(sources.length > 0, "the Source menu gets actions");
    for (const action of sources) {
      assert.ok(action.kind.startsWith("source"), `only source actions: ${action.kind}`);
    }
    const fixes = await ask(["quickfix"]);
    for (const action of fixes) {
      assert.ok(action.kind.startsWith("quickfix"), `only quick fixes: ${action.kind}`);
    }
  });

  it("the inline mode (workerAnalysis: false) keeps the synchronous surface", async () => {
    const notifications: Notification[] = [];
    const server = new LspServer({
      sendNotification: (method, params) => notifications.push({ method, params }),
      workerAnalysis: false,
    });
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    // The hatch announces itself: `initialized` logs one warning naming the
    // synchronous mode and the env var / host option that pinned it — the
    // inline session never runs silently (the explicit-fallback law's
    // logging leg, applied to the debugging hatch).
    server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
    const inlineLog = notifications.find(
      (n) => n.method === "window/logMessage" && String((n.params as LogMessageParams).message).includes("runs INLINE"),
    );
    assert.ok(inlineLog !== undefined, "the inline session announces its mode at initialized");
    assert.match((inlineLog.params as LogMessageParams).message, /RHO_LSP_INLINE/);
    assert.match((inlineLog.params as LogMessageParams).message, /workerAnalysis/);
    server.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri: aUri, languageId: "rho", version: 1, text: aBroken } },
    });
    const publish = notifications.find((n) => n.method === "textDocument/publishDiagnostics");
    assert.ok(publish !== undefined, "the inline analysis published synchronously");
    assert.equal(
      (publish.params as PublishDiagnosticsParams).diagnostics.some((d) => d.message.includes("expected 'i32'")),
      true,
      "the inline publish carries the same law the worker does",
    );
    server.disposeWorker();
  });

  it("the worker mode announces no inline hatch: `initialized` stays quiet about the mode", async () => {
    const notifications: Notification[] = [];
    const server = new LspServer({
      sendNotification: (method, params) => notifications.push({ method, params }),
      workerAnalysis: true,
    });
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
    const inlineLog = notifications.find(
      (n) => n.method === "window/logMessage" && String((n.params as LogMessageParams).message).includes("runs INLINE"),
    );
    assert.ok(inlineLog === undefined, "the production mode announces nothing about inline");
    server.disposeWorker();
  });

  it("a settled analysis leaves no run registered: the need round's superseded seq drops", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    const inFlight = () =>
      (h.server as unknown as { workerJobs: Map<number, unknown> }).workerJobs.size;

    // a.rho imports b.rho, an unopened disk file: the first dispatch reads
    // past its seeded universe, the worker asks for the file, and the run
    // continues under a NEW seq. The law the map's own name carries — it
    // holds the runs a worker message can still answer — means the old seq's
    // entry dies the moment the run moves on, and the ok deletes the new one:
    // a settled session holds zero entries. A session that analyzes in
    // hundreds-of-keystrokes days cannot accrue one entry per need round.
    h.open(aUri, aClean);
    await h.settle(aUri);
    assert.equal(inFlight(), 0, `the open's run left no entry (found ${inFlight()})`);

    h.change(aUri, 2, aBroken);
    await h.settle(aUri);
    assert.equal(inFlight(), 0, `the first keystroke left no entry (found ${inFlight()})`);

    h.change(aUri, 3, aClean);
    await h.settle(aUri);
    assert.equal(inFlight(), 0, `the second keystroke left no entry (found ${inFlight()})`);
    assert.deepEqual(h.lastPublish(aUri)?.diagnostics, [], "the freshness law is unchanged");
  });
});
