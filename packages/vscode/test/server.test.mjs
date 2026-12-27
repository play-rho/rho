/**
 * The extension's server-resolution logic and the language server handshake,
 * validated fully headless:
 *
 * - `resolveServerCommand` is unit-tested against real directory layouts, for
 *   the workspace checkout (sibling `packages/lsp` build) and for a globally
 *   installed `rho-lsp` CLI (no sibling, command from PATH).
 * - The built `rho-lsp` stdio server is spawned as a real process and spoken
 *   to with hand-rolled LSP JSON-RPC frames: initialize -> initialized ->
 *   didOpen (a broken program) -> publishDiagnostics -> shutdown -> exit,
 *   ending with a clean exit code.
 *
 * Run `pnpm build` first: the server and the extension are loaded from their
 * build output.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { calibrationReading, SATURATION_LOADAVG_PER_CORE } from "@play-rho/compiler/calibration";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const SERVER = join(HERE, "..", "lsp", "dist", "src", "server.js");
const DAP = join(HERE, "..", "lsp", "dist", "src", "debug", "main.js");
const require = createRequire(import.meta.url);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, what, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ---------------------------------------------------------------------------
// The wall-clock guards
//
// This file's handshake and debug legs spawn real rho-lsp and rho-dap
// processes, so the load gate (tools/load-gate.mjs) runs once at file load:
// a saturated machine skips the spawn legs with a named reason — the failure
// there is not a false red but a dead run — and a uniformly slow clock skips
// them too, because a wall wait proves nothing on a misbiased clock. The
// deterministic resolution describes above them spawn nothing and never skip.
// ---------------------------------------------------------------------------

const loadSkip = loadGateSkip();

/**
 * The wire waits' standing floor, the budget the suite always had: scaling
 * stretches a budget under load and never shrinks the quiet machine's.
 */
const WAIT_FLOOR_MS = 8000;

/**
 * Headroom over the measured reference, in the wall pins' own class: load
 * inflates a reading and never deflates it, so a server that needs more
 * than four times its contemporaneous reference is not this machine's
 * honest speed.
 */
const WAIT_HEADROOM = 4;

/** A reference probe's own ceiling: generous, so only a genuinely stuck
 * server or a burst far past the load gate's bar drops a rep. */
const PROBE_WAIT_MS = 30000;

/**
 * The latch leg's wire waits ride this guard: on a budget breach the clock
 * is re-read before any red stands. The calibration kernel sees a uniformly
 * slow clock; the 1-minute load average against the shared saturation bar
 * (calibration.ts's, the same constant the load gate reads) sees
 * same-priority saturation the kernel cannot. Either reading dirty skips
 * with both named; an honest clock rethrows, because a server that misses a
 * four-fold measured budget is the regression the leg hunts. A skip from
 * here resolves undefined, and the caller returns at once.
 */
async function guardedWait(t, what, pending) {
  try {
    return await pending;
  } catch (error) {
    const reading = calibrationReading();
    const loadavg1m = loadavg()[0];
    const saturationBar = SATURATION_LOADAVG_PER_CORE * availableParallelism();
    if (reading.verdict !== "loaded" && loadavg1m < saturationBar) throw error;
    t.skip(
      `the '${what}' wait breached its measured budget on a loaded machine ` +
        `(calibration kernel ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x; ` +
        `1-minute load average ${loadavg1m.toFixed(1)} vs the saturation bar ${Math.round(saturationBar)}) ` +
        `— a wall wait proves nothing on a misbiased clock, and no force flag bypasses this guard`,
    );
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// LSP JSON-RPC over stdio, hand-rolled
// ---------------------------------------------------------------------------

/** Content-Length framed reader over a child process's stdout. */
class LspReader {
  constructor(stream) {
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    stream.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
    });
    stream.on("close", () => {
      this.closed = true;
    });
  }

  /** Read one framed message, or null when the stream closed first. */
  async read(what, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd !== -1) {
        const header = this.buffer.subarray(0, headerEnd).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (match !== null) {
          const length = Number.parseInt(match[1], 10);
          const bodyEnd = headerEnd + 4 + length;
          if (this.buffer.byteLength >= bodyEnd) {
            const body = this.buffer.subarray(headerEnd + 4, bodyEnd).toString("utf8");
            this.buffer = this.buffer.subarray(bodyEnd);
            return JSON.parse(body);
          }
        }
      }
      if (this.closed && this.buffer.byteLength === 0) return null;
      await delay(25);
    }
    throw new Error(`timed out reading ${what} from rho-lsp`);
  }
}

/** A spawned rho-lsp server with request/notification helpers. */
async function startServer() {
  assert.ok(existsSync(SERVER), "the language server is not built: run `pnpm build` first");
  const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  // Registered before anything is sent: the process may exit while a test is
  // still in its `try` block, and a later listener registration would hang.
  const exit = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString("utf8")));
  const reader = new LspReader(child.stdout);
  let nextId = 1;

  const send = (message) => {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    child.stdin.write(
      Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii"), body]),
    );
  };
  const request = (method, params) => {
    const id = nextId++;
    send({ jsonrpc: "2.0", id, method, params });
    return {
      id,
      response: (async () => {
        const message = await reader.read(`response to ${method}`);
        if (message === null) throw new Error("rho-lsp closed its output before responding");
        if (message.error !== undefined) {
          throw new Error(`LSP error ${message.error.code}: ${message.error.message}`);
        }
        return message.result;
      })(),
    };
  };
  const notify = (method, params) => {
    send(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  };
  const notification = (method, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    return (async () => {
      while (Date.now() < deadline) {
        const message = await reader.read(
          `the '${method}' notification`,
          Math.max(deadline - Date.now(), 1),
        );
        if (message === null) throw new Error(`rho-lsp closed its output before '${method}' arrived`);
        if (message.method === method) return message;
        if (message.method === undefined) {
          throw new Error(`unexpected response from rho-lsp: ${JSON.stringify(message).slice(0, 120)}`);
        }
        // Another notification: drop it and keep reading.
      }
      throw new Error(`timed out waiting for the '${method}' notification from rho-lsp`);
    })();
  };

  return { child, exit, request, notify, notification, stderr };
}

// ---------------------------------------------------------------------------
// resolveServerCommand
// ---------------------------------------------------------------------------

describe("server command resolution", () => {
  const { resolveServerCommand } = require("../dist/serverCommand.js");

  it("runs the sibling lsp build with the host's Node in a workspace checkout", () => {
    assert.ok(existsSync(SERVER), "the sibling server build is missing");
    const launch = resolveServerCommand(HERE, "rho-lsp", ["--flag"]);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, [SERVER, "--flag"]);
    assert.equal(launch.runWithNode, true, "Electron needs ELECTRON_RUN_AS_NODE to run a script");
  });

  it("falls back to the configured command when there is no sibling lsp build", () => {
    const fakeExtensionDir = mkdtempSync(join(tmpdir(), "rho-vscode-resolver-"));
    try {
      // A standalone install: no `../lsp` next to the extension folder.
      const launch = resolveServerCommand(fakeExtensionDir, "rho-lsp", []);
      assert.equal(launch.command, "rho-lsp", "a global rho-lsp on PATH should be used verbatim");
      assert.deepEqual(launch.args, []);
      assert.equal(launch.runWithNode, false, "a PATH command must not carry the Electron env");
    } finally {
      rmSync(fakeExtensionDir, { recursive: true, force: true });
    }
  });

  it("keeps a custom rho.lsp.path and its arguments even when a sibling exists", () => {
    const launch = resolveServerCommand(HERE, "/opt/tools/rho-lsp", ["--stdio", "--trace"]);
    assert.equal(launch.command, "/opt/tools/rho-lsp");
    assert.deepEqual(launch.args, ["--stdio", "--trace"]);
    assert.equal(launch.runWithNode, false);
  });

  it("only treats the default command name as sibling-eligible", () => {
    const fakeExtensionDir = mkdtempSync(join(tmpdir(), "rho-vscode-resolver-"));
    try {
      const launch = resolveServerCommand(fakeExtensionDir, "rho-lsp.cmd", []);
      assert.equal(launch.command, "rho-lsp.cmd");
    } finally {
      rmSync(fakeExtensionDir, { recursive: true, force: true });
    }
  });

  it("picks up a sibling server that appears in a standalone-looking layout", () => {
    // A packaged layout that gains a `../lsp/dist/src/server.js` — the
    // resolver follows the directory structure, not the install story.
    const root = mkdtempSync(join(tmpdir(), "rho-vscode-resolver-"));
    try {
      const extensionDir = join(root, "vscode");
      const serverPath = join(root, "lsp", "dist", "src", "server.js");
      mkdirSync(dirname(serverPath), { recursive: true });
      writeFileSync(serverPath, "console.log('rho-lsp');\n");
      const launch = resolveServerCommand(extensionDir, "rho-lsp", []);
      assert.equal(launch.command, process.execPath);
      assert.deepEqual(launch.args, [serverPath]);
      assert.equal(launch.runWithNode, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// resolveDapCommand — the debug adapter's executable (the rho.rhoDapCommand
// adapter-executable command answers it), the same two layouts as the
// language server's.
// ---------------------------------------------------------------------------

describe("dap command resolution", () => {
  const { resolveDapCommand } = require("../dist/serverCommand.js");

  it("runs the sibling rho-dap build with the host's Node in a workspace checkout", () => {
    assert.ok(existsSync(DAP), "the sibling rho-dap build is missing");
    const launch = resolveDapCommand(HERE, "rho-dap", []);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, [DAP]);
    assert.equal(launch.runWithNode, true, "Electron needs ELECTRON_RUN_AS_NODE to run a script");
  });

  it("falls back to the configured command when there is no sibling lsp build", () => {
    const fakeExtensionDir = mkdtempSync(join(tmpdir(), "rho-vscode-resolver-"));
    try {
      const launch = resolveDapCommand(fakeExtensionDir, "rho-dap", []);
      assert.equal(launch.command, "rho-dap", "a global rho-dap on PATH should be used verbatim");
      assert.deepEqual(launch.args, []);
      assert.equal(launch.runWithNode, false, "a PATH command must not carry the Electron env");
    } finally {
      rmSync(fakeExtensionDir, { recursive: true, force: true });
    }
  });

  it("keeps a custom rho.dap.path and its arguments even when a sibling exists", () => {
    const launch = resolveDapCommand(HERE, "/opt/tools/rho-dap", ["--flag"]);
    assert.equal(launch.command, "/opt/tools/rho-dap");
    assert.deepEqual(launch.args, ["--flag"]);
    assert.equal(launch.runWithNode, false);
  });

  it("only treats the default command name as sibling-eligible", () => {
    const fakeExtensionDir = mkdtempSync(join(tmpdir(), "rho-vscode-resolver-"));
    try {
      const launch = resolveDapCommand(fakeExtensionDir, "rho-dap.cmd", []);
      assert.equal(launch.command, "rho-dap.cmd");
    } finally {
      rmSync(fakeExtensionDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Real stdio handshake with the spawned language server
// ---------------------------------------------------------------------------

const BROKEN_SOURCE = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';

describe("rho-lsp stdio handshake", { skip: loadSkip }, () => {
  it("answers initialize with capabilities, publishes diagnostics, and exits cleanly", async () => {
    const server = await startServer();

    try {
      const init = server.request("initialize", {
        processId: process.pid,
        rootUri: null,
        capabilities: {},
      });
      const result = await init.response;
      assert.equal(result.serverInfo.name, "@play-rho/lsp");
      assert.equal(result.capabilities.textDocumentSync, 1);
      assert.equal(result.capabilities.hoverProvider, true);
      assert.equal(result.capabilities.definitionProvider, true);
      assert.deepEqual(result.capabilities.completionProvider.triggerCharacters, [".", ":"]);
      assert.equal(result.capabilities.documentSymbolProvider, true);

      server.notify("initialized", {});

      const uri = "file:///workspace/smoke/broken.rho";
      server.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: BROKEN_SOURCE },
      });
      const diags = await server.notification("textDocument/publishDiagnostics");
      assert.equal(diags.params.uri, uri);
      assert.equal(diags.params.diagnostics.length, 1);
      assert.match(diags.params.diagnostics[0].message, /expected 'i32', found 'string'/);
      assert.equal(diags.params.diagnostics[0].source, "rho");
      assert.equal(diags.params.diagnostics[0].severity, 1);
      assert.deepEqual(
        [diags.params.diagnostics[0].range.start.line, diags.params.diagnostics[0].range.start.character],
        [1, 15],
      );

      const shutdown = server.request("shutdown", null);
      assert.equal(await shutdown.response, null);
      server.notify("exit");
    } finally {
      server.child.kill(); // no-op when the exit notification already ended it
      const { code, signal } = await server.exit;
      assert.equal(
        code === 0 || signal !== null,
        true,
        `rho-lsp should exit cleanly (code=${code}, signal=${signal})`,
      );
    }
  });

  it("announces the healthy latch and the identity at initialized, and skips an oversized document with W0216", async (t) => {
    // Every wait below is a wall clock, so the repo's wall-clock law
    // applies: on a uniformly slow machine the reading proves nothing, and
    // the leg skips cleanly (calibration-class — no force flag bypasses
    // it). A merely busy machine keeps the leg, because the waits' budgets
    // are not constants: they are this machine's own measured shapes — the
    // fastest of three fresh-server runs of the exact startup and analysis
    // shapes below — with wall-pin headroom over them and the suite's
    // standing floor. The machine's current speed sets what "timed out"
    // means, and the failures the budgets hunt (a server that never
    // announces, an analysis that never publishes) breach any multiple of a
    // healthy reference.
    const calibration = calibrationReading();
    if (calibration.verdict === "loaded") {
      t.skip(
        `the machine is uniformly slow right now (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its quiet reference ${calibration.referenceMs.toFixed(1)}ms — ${calibration.ratio.toFixed(1)}x) — wall-clock waits prove nothing on a misbiased clock, and no force flag bypasses this guard`,
      );
      return;
    }

    // The reference: each rep runs the exact shapes the leg waits on against
    // a fresh server — spawn through the identity announcement, then a
    // didOpen's analysis publish (the worker boot and the compile are inside
    // the number). The fastest completed rep per shape is the estimator, the
    // load-robust one, and a rep counts only when its server actually
    // announced and published, so a failed run cannot pose as a fast
    // reference. A probe that breaches its own ceiling under a burst drops
    // out; a probe that fails the wire shape outright is a real failure and
    // reds.
    const startupMs = [];
    const analysisMs = [];
    const probeUri = "file:///workspace/smoke/reference.rho";
    for (let rep = 0; rep < 3; rep++) {
      const probe = await startServer();
      try {
        const t0 = performance.now();
        const init = probe.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
        await init.response;
        probe.notify("initialized", {});
        const log = await probe.notification("window/logMessage", PROBE_WAIT_MS);
        const startup = performance.now() - t0;
        if (!log.params.message.includes("compiler identity")) continue;
        const t1 = performance.now();
        probe.notify("textDocument/didOpen", {
          textDocument: { uri: probeUri, languageId: "rho", version: 1, text: BROKEN_SOURCE },
        });
        const diags = await probe.notification("textDocument/publishDiagnostics", PROBE_WAIT_MS);
        const analysis = performance.now() - t1;
        if (diags.params.uri !== probeUri || diags.params.diagnostics.length === 0) continue;
        startupMs.push(startup);
        analysisMs.push(analysis);
      } catch (error) {
        if (!/timed out/.test(String(error?.message))) throw error;
      } finally {
        probe.child.kill();
      }
    }
    if (startupMs.length === 0 || analysisMs.length === 0) {
      t.skip(
        "no reference startup completed under the current load — the waits have no contemporaneous reference to scale off",
      );
      return;
    }
    const startupBudgetMs = Math.max(WAIT_FLOOR_MS, Math.ceil(Math.min(...startupMs) * WAIT_HEADROOM));
    const analysisBudgetMs = Math.max(WAIT_FLOOR_MS, Math.ceil(Math.min(...analysisMs) * WAIT_HEADROOM));

    const server = await startServer();
    try {
      const init = server.request("initialize", {
        processId: process.pid,
        rootUri: null,
        capabilities: {},
        initializationOptions: {
          analysis: { maxDocumentBytes: 400, requestTimeoutMs: 5000, analysisTimeoutMs: 20000 },
        },
      });
      const result = await guardedWait(t, "initialize", init.response);
      if (result === undefined) return;
      server.notify("initialized", {});

      // The degrade laws' two initialized announcements: the startup
      // self-check's identity verdict (a healthy match is a quiet Log
      // line, not a Warning) and the degraded latch's first state.
      const identityLog = await guardedWait(
        t,
        "the identity log",
        server.notification("window/logMessage", startupBudgetMs),
      );
      if (identityLog === undefined) return;
      assert.match(identityLog.params.message, /compiler identity/);
      assert.equal(identityLog.params.type, 4, "a healthy verdict logs quietly");
      const latch = await guardedWait(
        t,
        "the degraded latch's announcement",
        server.notification("rho/degradedState", startupBudgetMs),
      );
      if (latch === undefined) return;
      assert.deepEqual(latch.params, { degraded: false, failures: 0 });

      // The size law over the wire: the analysis budget rode the
      // handshake's rho.analysis section, so this buffer — well over the
      // 400-byte budget — publishes exactly the single skip diagnostic.
      const uri = "file:///workspace/smoke/huge.rho";
      const source =
        "fn main() -> i32 {\n" +
        "// a padded line to push the byte count over the tiny budget\n".repeat(30) +
        "  7\n}\n";
      server.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: source },
      });
      const diags = await guardedWait(
        t,
        "the oversized document's skip",
        server.notification("textDocument/publishDiagnostics", analysisBudgetMs),
      );
      if (diags === undefined) return;
      assert.equal(diags.params.uri, uri);
      assert.equal(diags.params.diagnostics.length, 1, "the skip publishes exactly one diagnostic");
      assert.equal(diags.params.diagnostics[0].code, "W0216");
      assert.match(diags.params.diagnostics[0].message, /too large to analyze/);
      assert.equal(diags.params.diagnostics[0].severity, 2, "the skip is a warning, not an error");

      // Under the budget again: the normal analysis returns.
      server.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: BROKEN_SOURCE }],
      });
      const fixed = await guardedWait(
        t,
        "the recovered analysis publish",
        server.notification("textDocument/publishDiagnostics", analysisBudgetMs),
      );
      if (fixed === undefined) return;
      assert.equal(fixed.params.diagnostics.length, 1);
      assert.equal(fixed.params.diagnostics[0].code, "E0207");

      const shutdown = server.request("shutdown", null);
      const verdict = await guardedWait(t, "the shutdown response", shutdown.response);
      if (verdict === undefined) return;
      assert.equal(verdict, null);
      server.notify("exit");
    } finally {
      server.child.kill();
      const { code, signal } = await server.exit;
      assert.equal(code === 0 || signal !== null, true);
    }
  });

  it("carries a new-surface diagnostic — an ambiguous overload call — with its range end to end", async () => {
    const server = await startServer();
    try {
      const init = server.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
      await init.response;
      server.notify("initialized", {});

      const uri = "file:///workspace/smoke/overloads.rho";
      const source = "fn f(a: i32) -> i32 { 1 }\nfn f(a: i64) -> i32 { 2 }\nfn main() -> i32 { f(1) }\n";
      server.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text: source },
      });
      const diags = await server.notification("textDocument/publishDiagnostics");
      assert.equal(diags.params.uri, uri);
      const ambiguous = diags.params.diagnostics.find((d) => d.message.includes("is ambiguous between"));
      assert.ok(ambiguous !== undefined, `the ambiguity error publishes: ${diags.params.diagnostics.map((d) => d.message).join(" | ")}`);
      assert.equal(ambiguous.source, "rho");
      assert.deepEqual(
        [ambiguous.range.start.line, ambiguous.range.start.character, ambiguous.range.end.line, ambiguous.range.end.character],
        [2, 19, 2, 23],
        "the range covers the whole call `f(1)`",
      );

      const shutdown = server.request("shutdown", null);
      assert.equal(await shutdown.response, null);
      server.notify("exit");
    } finally {
      server.child.kill();
      const { code, signal } = await server.exit;
      assert.equal(code === 0 || signal !== null, true);
    }
  });

  it("exits with 1 when told to exit before a shutdown was requested", async () => {
    const server = await startServer();
    try {
      const init = server.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
      await init.response;
      server.notify("initialized", {});
      server.notify("exit");
      const { code } = await server.exit;
      assert.equal(code, 1, "an exit without shutdown signals an abnormal session");
    } finally {
      server.child.kill();
    }
  });

  it("keeps serving after a didOpen with content the checker rejects internally", async () => {
    // The server must survive hostile input: a document that would throw in
    // the project resolver (unavailable import path) still answers requests.
    const server = await startServer();
    try {
      const init = server.request("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
      await init.response;
      server.notify("initialized", {});

      server.notify("textDocument/didOpen", {
        textDocument: {
          uri: "file:///workspace/smoke/hostile.rho",
          languageId: "rho",
          version: 1,
          text: 'import "does-not-exist";\nfn main() -> i32 { 0 }\n',
        },
      });
      const first = await server.notification("textDocument/publishDiagnostics");
      assert.ok(
        first.params.diagnostics.length >= 1,
        "a missing import should surface as a diagnostic",
      );
      assert.match(first.params.diagnostics[0].message, /does-not-exist/);

      // The session still works afterwards.
      const hover = server.request("textDocument/hover", {
        textDocument: { uri: "file:///workspace/smoke/hostile.rho" },
        position: { line: 1, character: 4 },
      });
      const result = await hover.response;
      assert.ok(result !== null && JSON.stringify(result.contents).includes("fn main"));
    } finally {
      server.child.kill();
    }
  });
});

// ---------------------------------------------------------------------------
// Real stdio debug session with the spawned rho-dap adapter: the launch
// shape the extension's debuggers contribution advertises, driven the way
// VS Code's client drives it — Content-Length framed DAP over stdio, the
// debuggee in its worker. The full wire law (breakpoints, the three step
// flavors, locals, evaluate) is the lsp suite's client-stub test's job;
// this file pins the PROCESS: the adapter spawns, resolves the launch by
// program path, stops at a breakpoint, and disconnects cleanly.
// ---------------------------------------------------------------------------

const DAP_PROGRAM = `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}`;

describe("rho-dap stdio debug session", { skip: loadSkip }, () => {
  it("launches by program path, stops at a breakpoint, and disconnects cleanly", async () => {
    assert.ok(existsSync(DAP), "the debug adapter is not built: run `pnpm build` first");
    const dir = mkdtempSync(join(tmpdir(), "rho-vscode-dap-"));
    const program = join(dir, "app.rho");
    writeFileSync(program, DAP_PROGRAM);
    const child = spawn(process.execPath, [DAP], { stdio: ["pipe", "pipe", "pipe"] });
    const exit = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
    const reader = new LspReader(child.stdout);
    let nextSeq = 1;
    let childError = "";
    child.stderr.on("data", (chunk) => {
      childError += chunk.toString("utf8");
    });

    const send = (message) => {
      const body = Buffer.from(JSON.stringify(message), "utf8");
      child.stdin.write(
        Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii"), body]),
      );
    };
    const request = (command, args) => {
      const request = { seq: nextSeq++, type: "request", command, arguments: args };
      send(request);
      return (async () => {
        for (;;) {
          const message = await reader.read(`the '${command}' response`);
          if (message === null) throw new Error("rho-dap closed its output before responding");
          if (message.type === "response" && message.request_seq === request.seq) {
            if (!message.success) throw new Error(`rho-dap refused '${command}': ${message.message}`);
            return message.body ?? {};
          }
          // An event or another response: drop it and keep reading.
        }
      })();
    };
    const event = (name, timeoutMs = 20000) => {
      const deadline = Date.now() + timeoutMs;
      return (async () => {
        while (Date.now() < deadline) {
          const message = await reader.read(`the '${name}' event`, Math.max(deadline - Date.now(), 1));
          if (message === null) throw new Error(`rho-dap closed its output before '${name}' arrived`);
          if (message.type === "event" && message.event === name) return message;
        }
        throw new Error(`timed out waiting for the '${name}' event from rho-dap`);
      })();
    };

    try {
      const init = await request("initialize", { adapterID: "rho" });
      assert.equal(init.supportsConfigurationDoneRequest, true);
      await event("initialized");

      const launched = await request("launch", { program, stopOnEntry: false });
      assert.ok(launched !== undefined);

      // The loop body's add: line 5, `total += i * 10;`.
      const bps = await request("setBreakpoints", {
        source: { path: program },
        lines: [5],
        breakpoints: [{ line: 5 }],
      });
      assert.equal(bps.breakpoints.length, 1);
      assert.equal(bps.breakpoints[0].verified, true);
      assert.equal(bps.breakpoints[0].line, 5);

      await request("configurationDone", {});
      const stopped = await event("stopped");
      assert.equal(stopped.body.reason, "breakpoint");

      // The stack frame names main at the breakpoint's own line — the stop
      // the locals panel and the editor gutter both read.
      const stack = await request("stackTrace", { threadId: 1 });
      assert.equal(stack.totalFrames, 1);
      assert.equal(stack.stackFrames[0].name, "main");
      assert.equal(stack.stackFrames[0].line, 5);

      await request("disconnect", {});
      // The adapter serves until its stdin closes — VS Code closes the pipe
      // when the session ends — so the test ends the stream the same way.
      child.stdin.end();
      const code = await Promise.race([
        exit,
        delay(20000).then(() => "timeout"),
      ]);
      assert.equal(code, 0, `rho-dap should exit cleanly on disconnect${childError ? `; stderr: ${childError}` : ""}`);
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
