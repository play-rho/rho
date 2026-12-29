/**
 * Drive a headless Chrome or Chromium through the DevTools protocol — the
 * real-hardware legs' harness. The pattern (endpoint discovery, session
 * addressing, RHO_BROWSER, clean skips) is the site suite's
 * packages/site/test/browser.mjs, kept in step with it, and it differs in
 * exactly the flags the real hardware needs: no `--disable-gpu` (it would
 * answer no WebGL context at all), `--use-angle=swiftshader` (the software
 * GL backend — the same ANGLE answer on GPU-rich desks and CI containers,
 * so the pins hold on both), and `--enable-unsafe-webgpu` (the software
 * adapter the WebGPU surface probes by name). The legs load their page
 * from a loopback HTTP server, never about:blank: WebCodecs and Web Serial
 * are secure-context APIs, and 127.0.0.1 is one.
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

/**
 * Every CDP request here awaits a reply the browser owes. A wedged
 * renderer never answers, and an unbounded await hangs the leg until the
 * runner's own wall kills it — Engine matrix run 52118493214 rode the
 * realhw scenarios leg into a full silent hour that way (a headless
 * Chrome audio-service wedge on the deviceless runner; the same leg
 * passed at runs 52076514904 and 52087455405, so the wedge is a transient
 * of the runner's Chrome, not of the code). The deadline bounds every
 * request: the longest legitimate call is a frame scenario's evaluate
 * (minutes under SwiftShader on a 4-vcpu runner), so the bound sits well
 * above it and far below the leg's 3600s wall — a wedge becomes a named
 * failure the suite's relaunch-once law can answer, never a silent burn.
 */
const SEND_DEADLINE_MS = 300_000;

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
    // A socket that dies rejects everything in flight: the replies are
    // never coming, and the site suite's harness (the pattern this copy
    // is kept in step with) names the death the same way.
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
   * now — reject them so their awaits name the death instead of hanging
   * until their deadline. */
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
    void this.open.then(() => {
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `the DevTools request ${method} never answered within ${SEND_DEADLINE_MS / 1000}s — the renderer is wedged`,
          ),
        );
      }, SEND_DEADLINE_MS);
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
    });
  }
}

export async function launchBrowser(executable = findBrowser()) {
  if (executable === undefined) {
    throw new Error("no Chrome or Chromium found (set RHO_BROWSER to its executable)");
  }
  const profile = mkdtempSync(join(tmpdir(), "rho-realhw-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      // The real-hardware flags: software GL and the software WebGPU
      // adapter, so the platform's answers are the same on a GPU-rich desk
      // and a deviceless CI container. No --disable-gpu here — it answers
      // no WebGL context at all.
      "--use-angle=swiftshader",
      "--enable-unsafe-webgpu",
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
    open: async ({ url }) => openPage(connection, { url }),
    async close() {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      try {
        await connection.send("Browser.close");
      } catch {
        child.kill("SIGKILL");
      }
      await exited;
      rmSync(profile, { recursive: true, force: true });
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
      problems.push(`${message.params.entry.text} ${message.params.entry.url ?? ""}`.trim());
    } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      problems.push(message.params.args.map((argument) => argument.value ?? argument.description).join(" "));
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");

  await send("Page.navigate", { url });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out loading ${url}`)), 20000);
    const listener = (message) => {
      if (message.sessionId === sessionId && message.method === "Page.loadEventFired") {
        clearTimeout(timer);
        connection.listeners.delete(listener);
        resolve();
      }
    };
    connection.on(listener);
  });

  return {
    /** Evaluate an expression (awaited if a promise) and return its JSON value. */
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails !== undefined) {
        throw new Error(
          `the page threw: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
        );
      }
      return result.result.value;
    },
    /** Poll until `predicate` (an expression) answers truthy. */
    async waitFor(expression, timeoutMs = 10000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (await this.evaluate(expression)) return;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${expression}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    problems,
    async close() {
      await send("Target.closeTarget", { targetId }).catch(() => {});
    },
  };
}
