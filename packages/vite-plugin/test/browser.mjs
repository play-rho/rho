/**
 * Drive a headless Chrome or Chromium through the DevTools protocol.
 *
 * Node's built-in WebSocket client is all this needs: no browser automation
 * dependency. The vite-plugin browser tests use it to load a real `vite
 * build` of the fixtures served over local HTTP and call the generated
 * module's exports in the page. The pattern (launch flags, endpoint
 * discovery, session addressing, RHO_BROWSER) is the site suite's
 * packages/site/test/browser.mjs, trimmed to what these tests use.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CANDIDATES = [
  process.env["RHO_BROWSER"],
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome",
];

/** The first Chrome or Chromium on this machine, or undefined. */
export function findBrowser() {
  for (const candidate of CANDIDATES) {
    if (candidate === undefined) continue;
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 10000 });
    if (probe.status === 0) return candidate;
  }
  return undefined;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Every CDP request here awaits a reply the browser owes. A wedged or
 * half-dead browser never answers, and an unbounded await hangs the leg
 * until the runner's own wall kills it — the same wedge class the realhw
 * harness cured at Engine matrix run 52118493214 and the site suite's
 * harness at run 52427377433 (a silent hour inside the `after` hook's
 * `browser.close()`). The deadline bounds every request, and a socket
 * that dies rejects everything in flight: the longest legitimate call is
 * a fixture build's in-page evaluate (seconds), so the bound sits far
 * above it and far below the leg's 3600s wall — a wedge becomes a named
 * failure under the test that asked, never a silent burn.
 */
const SEND_DEADLINE_MS = 300_000;

/** One WebSocket to the browser; sessions address individual pages. */
class Connection {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.open = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`the DevTools socket never opened within ${SEND_DEADLINE_MS / 1000}s`)),
        SEND_DEADLINE_MS,
      );
      this.socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      this.socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          this.discardPending("the DevTools connection failed");
          reject(new Error("the DevTools connection failed"));
        },
        { once: true },
      );
    });
    this.socket.addEventListener("close", () => {
      this.discardPending("the DevTools socket closed");
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error !== undefined) waiter?.reject(new Error(message.error.message));
        else waiter?.resolve(message.result);
        return;
      }
      for (const listener of this.listeners) listener(message);
    });
  }

  /** Every request in flight is owed a reply the browser will never send
   * now — reject them so their awaits name the death instead of hanging. */
  discardPending(reason) {
    for (const waiter of this.pending.values()) waiter.reject(new Error(reason));
    this.pending.clear();
  }

  static async connect(url) {
    const connection = new Connection(url);
    await connection.open;
    return connection;
  }

  on(listener) {
    this.listeners.add(listener);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `the DevTools request ${method} never answered within ${SEND_DEADLINE_MS / 1000}s — the browser is wedged`,
          ),
        );
      }, SEND_DEADLINE_MS);
      // The deadline must never be the handle that holds the process open:
      // once every await has settled the file's process should exit even
      // if a timer is still counting down to a reply nobody will send.
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (error) {
        // A socket that died between the last reply and this frame throws
        // here; the close handler's rejection may still be in flight, so
        // settle this request now and drop its waiter either way.
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`the DevTools request ${method} could not be sent: ${error.message}`));
      }
    });
  }
}

/** Start a browser with a throwaway profile; nothing of the user's Chrome is touched. */
export async function launchBrowser(executable = findBrowser()) {
  if (executable === undefined) {
    throw new Error("no Chrome or Chromium found (set RHO_BROWSER to its executable)");
  }
  const profile = mkdtempSync(join(tmpdir(), "rho-vite-browser-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--mute-audio",
      "--hide-scrollbars",
      "--lang=en-US",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      // Chromium refuses to start as root without this, and CI runners often
      // cannot provide a sandbox. These tests only load this repository's
      // locally served build output.
      ...(process.getuid?.() === 0 || process.env["CI"] === "true" ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const endpoint = await new Promise((resolve, reject) => {
    let seen = "";
    const timer = setTimeout(
      () => reject(new Error("the browser did not announce a DevTools endpoint")),
      30000,
    );
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      seen += chunk;
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(seen);
      if (match !== null) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the browser exited before it was ready (code ${code})`));
    });
  });

  const connection = await Connection.connect(endpoint);
  return {
    /** Open a page at `url`. */
    open: (options) => openPage(connection, options),
    async close() {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      // The races guard a hung browser; when the child exits promptly the
      // losing timers must not keep the process alive for another 5s.
      const raceExit = async (ms) => {
        let timer;
        try {
          await Promise.race([
            exited,
            new Promise((resolve) => {
              timer = setTimeout(resolve, ms);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      // The close command races the same 5s the exit checks use: the
      // deadline above is the requests' backstop, but a close against a
      // wedged browser must not spend it — the SIGKILL below is close's
      // own answer, and the profile cleanup must never ride a hung send.
      await Promise.race([
        connection.send("Browser.close").catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      await raceExit(5000);
      if (child.exitCode === null) child.kill("SIGKILL");
      await raceExit(5000);
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

async function openPage(connection, { url }) {
  const { targetId } = await connection.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params = {}) => connection.send(method, params, sessionId);
  const problems = [];

  connection.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params.exceptionDetails;
      problems.push(details.exception?.description ?? details.text);
    } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      // The browser probes /favicon.ico on its own; the harness's loader
      // page ships none, and that request is not the app's to answer.
      if ((message.params.entry.url ?? "").endsWith("favicon.ico")) return;
      problems.push(`${message.params.entry.text} ${message.params.entry.url ?? ""}`.trim());
    } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      problems.push(message.params.args.map((argument) => argument.value ?? argument.description).join(" "));
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");

  const loaded = new Promise((resolve) => {
    connection.on((message) => {
      if (message.sessionId === sessionId && message.method === "Page.loadEventFired") resolve();
    });
  });
  await send("Page.navigate", { url });
  // The 20s guard is only for a hung navigation: when the page loads (or
  // fails fast) its losing timer must not keep the process alive for
  // another 20 seconds.
  let loadGuard;
  try {
    await Promise.race([
      loaded,
      new Promise((_, reject) => {
        loadGuard = setTimeout(() => reject(new Error(`timed out loading ${url}`)), 20000);
      }),
    ]);
  } finally {
    clearTimeout(loadGuard);
  }

  return {
    /** Uncaught exceptions, console errors and failed resource loads, in order. */
    problems,
    async evaluate(expression) {
      const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (reply.exceptionDetails !== undefined) {
        throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      }
      return reply.result.value;
    },
    async waitFor(expression, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      let lastError;
      while (Date.now() < deadline) {
        try {
          if ((await this.evaluate(`Boolean(${expression})`)) === true) return;
        } catch (error) {
          // An expression that throws before its subject exists (a torn
          // evaluation during module evaluation) retries until the deadline.
          lastError = error;
        }
        await delay(100);
      }
      throw new Error(`timed out waiting for ${expression}${lastError === undefined ? "" : ` (last error: ${lastError.message})`}`);
    },
    // Best-effort, like the site and realhw harnesses' page closes: a
    // browser dying under this close must not fail the test that already
    // ran — the browser-level close below is the enforced boundary.
    close: () => connection.send("Target.closeTarget", { targetId }).catch(() => {}),
  };
}
