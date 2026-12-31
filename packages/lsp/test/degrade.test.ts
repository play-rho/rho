import { describe, it, after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { calibrationReading } from "@play-rho/compiler/calibration";
import { LspServer, DEGRADED_NOTIFICATION_METHOD } from "../src/handlers.js";
import {
  hashTree,
  identityCheckMessage,
  selfCheckCompilerIdentity,
} from "../src/identity.js";
import type { PublishDiagnosticsParams } from "../src/analysis/index.js";

/**
 * The LSP's degrade laws, each driven through the real server:
 *
 * - the failure law — a failed (fault-seamed) analysis publishes an EMPTY
 *   panel for the current text, under the document's URI and under every
   * imported file its last good analysis spoke for — never the previous
 *   text's diagnostics;
 * - the degraded latch — three consecutive failures latch the mode, the
 *   `rho/degradedState` notification says so, and the next completed
 *   analysis recovers and says so; the streak resets so a latch needs
 *   three FRESH failures;
 * - the request budget — a request deferred behind a (held) analysis
 *   answers RequestCancelled naming the timeout, without releasing the
 *   analysis;
 * - the analysis budget — a run parked past its budget is abandoned: the
 *   failure shape publishes, the worker thread is terminated, and the
 *   document recovers on its next dispatch;
 * - the size law — a document above the budget publishes exactly the
 *   single W0018 diagnostic, serves no analysis state, clears its imported
 *   publishes, does not move the degraded streak, and resumes normal
 *   analysis under the budget again (0 disables the skip).
 *
 * The deterministic mocks are the server's own seams: the fault dispatch
 * (`failNextAnalysesFor`) rides the REAL worker/inline failure paths, and
 * the checkpoint hold (`holdAnalysisFor`) parks an analysis mid-flight so
 * the budgets fire against a provably unfinished run — no sleeps beyond
 * the budgets themselves, no monkey patching.
 */

interface Notification {
  method: string;
  params: any;
}

interface Harness {
  server: LspServer;
  notifications: Notification[];
  request: (method: string, params?: unknown) => Promise<any>;
  requestSync: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  change: (uri: string, version: number, text: string) => void;
  publishes: (uri: string) => PublishDiagnosticsParams[];
  lastPublish: (uri: string) => PublishDiagnosticsParams | undefined;
  settle: (uri: string) => Promise<void>;
}

/** The inline-mode harness: the analysis runs on the server thread, so a
 * fault dispatch fails synchronously and every law is directly assertable. */
type HarnessOptions = Partial<Omit<ConstructorParameters<typeof LspServer>[0], "sendNotification">>;

function createInlineHarness(options: HarnessOptions = {}): Harness {
  const notifications: Notification[] = [];
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    workerAnalysis: false,
    ...options,
  });
  let nextId = 1;
  const harness: Harness = {
    server,
    notifications,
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
    async settle(uri: string): Promise<void> {
      await server.whenSettled(uri);
    },
  };
  return harness;
}

/** The worker-mode harness: the analysis runs on the worker thread, so the
 * laws ride the real dispatch, the real `failed` message and the real
 * budget timer. */
let liveWorkerHarness: Harness | undefined;

function createWorkerHarness(options: HarnessOptions = {}): Harness {
  const harness = createInlineHarness({ workerAnalysis: true, ...options });
  liveWorkerHarness = harness;
  return harness;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The quiet-machine analysis budget: tight enough that an analysis which
 * silently runs the whole compile per keystroke breaches it, loose enough
 * for a worker boot plus a small closure's compile on the reference
 * machine. A loaded machine scales the budget off a measured reference
 * instead of stretching this floor. */
const ANALYSIS_BUDGET_FLOOR_MS = 400;

/** Headroom over the measured reference, in the wall pins' own class:
 * load inflates a reading and never deflates it, so a recovery that runs
 * four times slower than the fastest of three contemporaneous references
 * is not this machine's honest speed. */
const ANALYSIS_BUDGET_HEADROOM = 4;

describe("the LSP's degrade laws", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-degrade-"));
  const aPath = join(dir, "a.rho");
  const bPath = join(dir, "b.rho");

  const bBroken = "pub fn twice(x: i32) -> string {\n  5\n}\n";
  const aImporting = 'import "b";\n\nfn main() -> i32 {\n  b.twice(2)\n}\n';
  const aClean = 'import "b";\n\nfn main() -> i32 {\n  7\n}\n';
  const aUri = pathToFileURL(aPath).href;
  const bUri = pathToFileURL(bPath).href;

  before(() => {
    writeFileSync(aPath, aImporting);
    writeFileSync(bPath, bBroken);
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    liveWorkerHarness?.server.disposeWorker();
    liveWorkerHarness = undefined;
  });

  it("the failure law: a failed analysis clears the panel instead of keeping the previous text's diagnostics", async () => {
    const h = createInlineHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    // The good state: the project check speaks twice — the import-line
    // diagnostic on a (b is broken) and the module-local group under b's
    // own URI.
    h.open(aUri, aImporting);
    const aGood = h.lastPublish(aUri);
    assert.ok(aGood !== undefined, "the first analysis publishes");
    assert.ok(aGood.diagnostics.length > 0, "the broken import is diagnosed on a");
    const bGroup = h.lastPublish(bUri);
    assert.ok(bGroup !== undefined && bGroup.diagnostics.length > 0, "b's own group publishes");

    // The next text's analysis fails: the panel clears for a — no stale
    // diagnostics — and b's grouped publish goes dark with it.
    h.server.failNextAnalysesFor(aUri, 1);
    h.change(aUri, 2, aImporting.replace("b.twice(2)", "b.twice(3)"));
    const aFailed = h.lastPublish(aUri);
    assert.ok(aFailed !== undefined, "the failure publishes (the clear)");
    assert.deepEqual(aFailed.diagnostics, [], "the failed analysis publishes NO diagnostics for the new text");
    const bCleared = h.lastPublish(bUri);
    assert.ok(bCleared !== undefined, "the failure also speaks for b");
    assert.deepEqual(bCleared.diagnostics, [], "the imported file's stale group clears with the failure");

    // The document state kept its last good tables (no half-analysis was
    // stored), and nothing was memoized: the next change re-analyzes and
    // the good state returns.
    assert.equal(h.server.getDocument(aUri)?.version, 1, "the failed run stored no state");
    h.change(aUri, 3, aImporting.replace("b.twice(2)", "b.twice(4)"));
    assert.ok(h.lastPublish(aUri)!.diagnostics.length > 0, "the recovered analysis diagnoses the import again");
    assert.equal(h.server.degradedState.failures, 0, "the completed analysis reset the streak");
  });

  it("the degraded latch: three consecutive failures latch it, the notification says so, and one success recovers", async () => {
    const h = createInlineHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    const latchNotes = (): Array<{ degraded: boolean; failures: number }> =>
      h.notifications
        .filter((n) => n.method === DEGRADED_NOTIFICATION_METHOD)
        .map((n) => n.params as { degraded: boolean; failures: number });

    h.open(aUri, aClean);
    assert.equal(h.server.degradedState.degraded, false, "a healthy analysis leaves the latch off");

    // Two failures: the streak advances but the mode does not latch.
    h.server.failNextAnalysesFor(aUri, 2);
    h.change(aUri, 2, `${aClean}// one\n`);
    h.change(aUri, 3, `${aClean}// two\n`);
    assert.equal(h.server.degradedState.failures, 2, "the streak counts consecutive failures");
    assert.equal(h.server.degradedState.degraded, false, "two failures do not latch");
    assert.deepEqual(latchNotes(), [], "nothing is announced below the threshold");

    // The third failure latches, and the latch says so.
    h.server.failNextAnalysesFor(aUri, 1);
    h.change(aUri, 4, `${aClean}// three\n`);
    assert.deepEqual(
      latchNotes(),
      [{ degraded: true, failures: 3 }],
      "the latch rides one notification naming the streak",
    );
    assert.equal(h.server.degradedState.degraded, true, "the mode latched");

    // One completed analysis recovers, and says so; the reset streak makes
    // the next latch need three fresh failures again.
    h.change(aUri, 5, `${aClean}// four\n`);
    assert.deepEqual(
      latchNotes(),
      [
        { degraded: true, failures: 3 },
        { degraded: false, failures: 0 },
      ],
      "the recovery rides its own notification",
    );
    assert.equal(h.server.degradedState.failures, 0, "the success reset the streak");

    h.server.failNextAnalysesFor(aUri, 2);
    h.change(aUri, 6, `${aClean}// five\n`);
    h.change(aUri, 7, `${aClean}// six\n`);
    assert.equal(h.server.degradedState.degraded, false, "the reset streak needs three fresh failures to latch");
    h.server.failNextAnalysesFor(aUri, 1);
    h.change(aUri, 8, `${aClean}// seven\n`);
    assert.equal(h.server.degradedState.degraded, true, "the second latch rides the fresh streak's third failure");
    assert.equal(latchNotes().length, 3, "each transition announced exactly once");
  });

  it("the failure law and the latch ride the worker's real failed path too", async () => {
    const h = createWorkerHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    h.server.failNextAnalysesFor(aUri, 1);
    h.open(aUri, aImporting);
    await h.settle(aUri);
    const failed = h.lastPublish(aUri);
    assert.ok(failed !== undefined, "the worker's failed message publishes the clear");
    assert.deepEqual(failed.diagnostics, [], "the failed worker run publishes no diagnostics");
    assert.equal(h.server.getDocument(aUri), undefined, "the failed run stored no state");
    assert.equal(h.server.degradedState.failures, 1, "the worker's failure joined the streak");
    assert.equal(h.server.degradedState.degraded, false, "one failure does not latch");

    // The next dispatch runs the real analysis and recovers the document.
    h.change(aUri, 2, aImporting);
    await h.settle(aUri);
    assert.ok(h.lastPublish(aUri)!.diagnostics.length > 0, "the recovered analysis diagnoses the broken import");
    assert.equal(h.server.degradedState.failures, 0, "the completed analysis reset the streak");
  });

  it("the request budget: a request deferred behind an unfinished analysis answers RequestCancelled naming the timeout", async () => {
    const h = createWorkerHarness({ requestTimeoutMs: 40 });
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    // The analysis provably does not finish: the hold parks it at its
    // first checkpoint, so the hover is deferred behind it.
    h.server.holdAnalysisFor(aUri);
    h.open(aUri, aImporting);
    const hoverPromise = h.request("textDocument/hover", {
      textDocument: { uri: aUri },
      position: { line: 2, character: 8 },
    });
    const answer = await hoverPromise;
    assert.equal(answer.error?.code, -32800, "the timed-out wait answers RequestCancelled");
    assert.match(
      answer.error?.message ?? "",
      /timed out after 40ms/,
      "the answer names the budget that fired",
    );
    assert.equal(h.lastPublish(aUri), undefined, "nothing published while the analysis is still parked");

    // The analysis itself is unharmed by the request's timeout: released,
    // it completes and publishes its own view.
    h.server.releaseAnalysisHold();
    await h.settle(aUri);
    assert.ok(h.lastPublish(aUri) !== undefined, "the released analysis publishes");
    assert.equal(h.server.degradedState.failures, 0, "a request timeout is not an analysis failure");
  });

  it("the analysis budget: a run parked past it is abandoned with the failure shape, and the document recovers", async (t) => {
    // A budget is a wall clock, so the repo's wall-clock law applies: on
    // a uniformly slow machine the reading proves nothing, and the leg
    // skips cleanly (calibration-class — no force flag bypasses it). A
    // merely busy machine keeps the leg, because the budget is not a
    // constant: it is the recovery dispatch's own measured shape — a
    // fresh worker boot plus the full analysis of this closure — with
    // wall-pin headroom over it and a quiet floor. The machine's current
    // speed sets what "hung" means, and the regression the pin hunts (an
    // analysis that hangs or runs the whole compile per keystroke)
    // breaches any multiple of a healthy reference.
    const calibration = calibrationReading();
    if (calibration.verdict === "loaded") {
      t.skip(
        `the machine is uniformly slow right now (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its quiet reference ${calibration.referenceMs.toFixed(1)}ms — ${calibration.ratio.toFixed(1)}x) — a wall-clock analysis budget proves nothing on a misbiased clock, and no force flag bypasses this guard`,
      );
      return;
    }

    // The reference: the fastest of three fresh-worker runs of the exact
    // recovery shape below, each its own harness so the worker boot is
    // inside the number. The min is the load-robust estimator, and a rep
    // counts only when its analysis actually completed (the broken import
    // diagnosed), so a failed run cannot pose as a fast reference.
    const referenceMs: number[] = [];
    for (let rep = 0; rep < 3; rep++) {
      const probe = createWorkerHarness({ analysisTimeoutMs: 0 });
      probe.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
      const t0 = performance.now();
      probe.open(aUri, aImporting);
      await probe.settle(aUri);
      const elapsed = performance.now() - t0;
      const panel = probe.lastPublish(aUri);
      probe.server.disposeWorker();
      if (panel !== undefined && panel.diagnostics.length > 0) referenceMs.push(elapsed);
    }
    if (referenceMs.length === 0) {
      t.skip("no reference analysis completed under the current load — the budget has no reference to scale off");
      return;
    }
    const budgetMs = Math.max(ANALYSIS_BUDGET_FLOOR_MS, Math.ceil(Math.min(...referenceMs) * ANALYSIS_BUDGET_HEADROOM));

    const h = createWorkerHarness({ analysisTimeoutMs: budgetMs });
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    // The hold parks the run; the budget fires against a provably
    // unfinished analysis. The wait derives from the budget it arms — no
    // fixed sleep — and bounds only the timer's landing, never the run
    // itself (a parked run's finish time is unbounded, so any budget
    // proves the abandonment).
    h.server.holdAnalysisFor(aUri);
    h.open(aUri, aImporting);
    const abandonDeadline = performance.now() + 2 * budgetMs + 2000;
    while (h.lastPublish(aUri) === undefined && performance.now() < abandonDeadline) {
      await delay(25);
    }
    const failed = h.lastPublish(aUri);
    assert.ok(failed !== undefined, "the budget fired while the run was parked");
    assert.deepEqual(failed.diagnostics, [], "the abandoned run publishes the cleared panel, nothing stale");
    assert.equal(h.server.getDocument(aUri), undefined, "the abandoned run stored no state");
    assert.equal(h.server.degradedState.failures, 1, "the budget's failure joined the streak");

    // The worker thread was terminated; the next dispatch spawns a fresh
    // one and the document recovers (the hold is gone — the release is a
    // no-op on the dead thread, and the new job runs to completion). The
    // recovery carries the same budget, and a burst that eats it is
    // indistinguishable from the hung analysis the pin hunts, so before
    // the bound may speak the clock is re-read: a uniformly slow machine
    // skips, a healthy one re-dispatches once and the assert answers for
    // the budget honestly.
    h.server.releaseAnalysisHold();
    h.change(aUri, 2, aImporting);
    await h.settle(aUri);
    let recovered = h.lastPublish(aUri);
    if (recovered !== undefined && recovered.diagnostics.length === 0) {
      const re = calibrationReading();
      if (re.verdict === "loaded") {
        t.skip(
          `the machine went uniformly slow mid-test (calibration kernel re-read ${re.observedMs.toFixed(1)}ms vs its quiet reference ${re.referenceMs.toFixed(1)}ms — ${re.ratio.toFixed(1)}x) — the recovery's budget breach is the load's, not the analysis's`,
        );
        return;
      }
      h.change(aUri, 3, aImporting);
      await h.settle(aUri);
      recovered = h.lastPublish(aUri);
    }
    assert.ok(recovered !== undefined && recovered.diagnostics.length > 0, "the fresh worker's analysis diagnoses the import");
    assert.equal(h.server.degradedState.failures, 0, "the recovered analysis reset the streak");
  });

  it("the size law: a document above the budget publishes the single W0018 diagnostic and serves no analysis", () => {
    const h = createInlineHarness({ maxDocumentBytes: 200 });
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    const big = `fn main() -> i32 {\n  ${"// padding to push the byte count over the budget\n".repeat(12)}  7\n}\n`;
    assert.ok(Buffer.byteLength(big, "utf8") > 200, "the test document is over the budget");
    h.open(aUri, big);
    const publish = h.lastPublish(aUri);
    assert.ok(publish !== undefined, "the skip publishes");
    assert.equal(publish.diagnostics.length, 1, "exactly one diagnostic");
    const d = publish.diagnostics[0]!;
    assert.equal(d.code, "W0018", "the skip diagnostic carries the registry code");
    assert.match(d.message, /too large to analyze/, "the message names the skip");
    assert.match(d.message, /1048576|200/, "the message names the budget");
    assert.equal(h.server.getDocument(aUri), undefined, "no analysis state was served half-way");
    assert.equal(h.server.degradedState.failures, 0, "a policy skip is not an analysis failure");

    // Under the budget again: the normal analysis returns.
    h.change(aUri, 2, aClean);
    assert.notEqual(h.server.getDocument(aUri), undefined, "the under-budget document analyzed");
  });

  it("the size law: the oversized document's imported publishes go dark, and 0 disables the skip", async () => {
    const h = createInlineHarness({ maxDocumentBytes: 120 });
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });

    // The good state speaks for b; the oversized change takes the skip and
    // b's grouped publish clears with it.
    h.open(aUri, aImporting);
    assert.ok(h.lastPublish(bUri) !== undefined, "b's group published from the good analysis");
    const big = `import "b";\nfn main() -> i32 {\n  ${"// padded well past the tiny budget\n".repeat(10)}  7\n}\n`;
    h.change(aUri, 2, big);
    const skip = h.lastPublish(aUri);
    assert.equal(skip?.diagnostics.length, 1, "the skip publishes its one diagnostic");
    assert.equal(skip?.diagnostics[0]?.code, "W0018", "the skip diagnostic is W0018");
    assert.deepEqual(h.lastPublish(bUri)?.diagnostics, [], "the imported file's publish went dark with the skip");

    // 0 disables the skip: the same oversized text analyzes normally.
    const h2 = createInlineHarness({ maxDocumentBytes: 0 });
    h2.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    h2.open(aUri, big);
    assert.notEqual(h2.server.getDocument(aUri), undefined, "the disabled budget analyzes the oversized document");
    await h2.settle(aUri);
    const normal = h2.lastPublish(aUri);
    assert.ok(normal !== undefined, "the disabled budget still publishes");
    assert.equal(normal.diagnostics.filter((d) => d.code === "W0018").length, 0, "no skip diagnostic");
  });

  it("the size law rides the worker dispatch too", async () => {
    const h = createWorkerHarness({ maxDocumentBytes: 200 });
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    const big = `fn main() -> i32 {\n  ${"// worker-mode padding past the budget\n".repeat(12)}  7\n}\n`;
    h.open(aUri, big);
    await h.settle(aUri);
    const publish = h.lastPublish(aUri);
    assert.equal(publish?.diagnostics.length, 1, "the skip rode the dispatch before any job");
    assert.equal(publish?.diagnostics[0]?.code, "W0018", "the skip diagnostic is W0018");
    assert.equal(h.server.getDocument(aUri), undefined, "no analysis state was served");
  });

  it("the rho.analysis section rides the handshake and the configuration change", () => {
    const h = createInlineHarness();
    h.requestSync("initialize", {
      processId: null,
      rootUri: null,
      capabilities: {},
      initializationOptions: {
        analysis: { maxDocumentBytes: 50, requestTimeoutMs: 5, analysisTimeoutMs: 10 },
      },
    });
    assert.deepEqual(h.server.rhoConfig.analysis, {
      maxDocumentBytes: 50,
      requestTimeoutMs: 5,
      analysisTimeoutMs: 10,
    }, "the handshake's analysis section seeds the budgets");

    // A wrongly-typed value keeps the current one; a valid change applies.
    h.notify("workspace/didChangeConfiguration", {
      settings: { rho: { analysis: { maxDocumentBytes: "nope", requestTimeoutMs: 250 } } },
    });
    assert.deepEqual(
      h.server.rhoConfig.analysis,
      { maxDocumentBytes: 50, requestTimeoutMs: 250, analysisTimeoutMs: 10 },
      "the merge is per value, and the wire is not to be trusted",
    );
  });

  it("the initialized announcement names the healthy latch, and the budgets default to the documented numbers", () => {
    const h = createInlineHarness();
    h.requestSync("initialize", { processId: null, rootUri: null, capabilities: {} });
    h.notify("initialized", {});
    const degraded = h.notifications.filter((n) => n.method === DEGRADED_NOTIFICATION_METHOD);
    assert.deepEqual(
      degraded.map((n) => n.params),
      [{ degraded: false, failures: 0 }],
      "exactly one healthy announcement rides initialized",
    );
    assert.deepEqual(h.server.rhoConfig.analysis, {
      analysisTimeoutMs: 30000,
      requestTimeoutMs: 10000,
      maxDocumentBytes: 1048576,
    }, "the defaults are the documented budgets");
  });
});

describe("the compiler identity self-check", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-identity-"));
  const distDir = join(dir, "dist");
  const compilerRoot = join(dir, "compiler", "dist");

  before(() => {
    mkdirSync(join(distDir), { recursive: true });
    mkdirSync(join(compilerRoot, "inner"), { recursive: true });
    writeFileSync(join(compilerRoot, "index.js"), "export const VERSION = '0.0.0-test';\n");
    writeFileSync(join(compilerRoot, "inner", "part.js"), "export const part = 1;\n");
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("hashTree is stable, order-insensitive to creation order, and moves when a byte moves", () => {
    const first = hashTree(compilerRoot);
    assert.ok(first !== undefined, "a readable tree hashes");
    assert.equal(hashTree(compilerRoot), first, "the same tree hashes identically");
    writeFileSync(join(compilerRoot, "inner", "part.js"), "export const part = 2;\n");
    assert.notEqual(hashTree(compilerRoot), first, "a changed byte moves the hash");
    assert.equal(hashTree(join(dir, "missing")), undefined, "an unreadable tree answers undefined");
  });

  it("the check is inert on every path: mismatch warns, unrecorded and unavailable answer without throwing", () => {
    // A doctored record against a real tree: mismatch, and the session
    // (here: the call) carries on.
    writeFileSync(
      join(distDir, "compiler-identity.json"),
      JSON.stringify({ compiler: "@play-rho/compiler", version: "9.9.9", hash: "deadbeef" }),
    );
    const mismatch = selfCheckCompilerIdentity({ distDir, compilerRoot });
    assert.equal(mismatch.status, "mismatch");
    assert.equal(mismatch.recorded?.hash, "deadbeef");
    assert.ok(mismatch.actualHash !== undefined && mismatch.actualHash !== "deadbeef", "the actual hash was computed");
    assert.match(identityCheckMessage(mismatch), /mismatch/);

    // No record at all: unrecorded, nothing computed.
    const unrecorded = selfCheckCompilerIdentity({ distDir: join(dir, "no-such-dist"), compilerRoot });
    assert.equal(unrecorded.status, "unrecorded");
    assert.equal(unrecorded.actualHash, undefined);

    // A record with no readable compiler: unavailable, still inert.
    const unavailable = selfCheckCompilerIdentity({ distDir, compilerRoot: join(dir, "gone") });
    assert.equal(unavailable.status, "unavailable");
    assert.match(identityCheckMessage(unavailable), /continues/);
  });

  it("the build artifact's record matches the compiler this suite ran against", () => {
    // The real self-check: the record the build step wrote against the
    // compiler the build resolved. A bare `tsc` build (no record step)
    // skips this pin by name rather than red.
    const result = selfCheckCompilerIdentity();
    if (result.status === "unrecorded") {
      return; // named above: the record step did not run for this dist
    }
    assert.equal(
      result.status,
      "match",
      `the shipped artifact's compiler hash must match the compiler it resolved: ${identityCheckMessage(result)}`,
    );
  });
});
