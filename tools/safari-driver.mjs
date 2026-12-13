/**
 * Drive Safari through `safaridriver`, macOS's built-in WebDriver server.
 *
 * Plain HTTP against a localhost WebDriver endpoint: no dependency, no
 * DevTools. This is the transport behind the opt-in Safari leg of
 * tools/browser-contract.test.mjs (set RHO_SAFARI=1 there; the port is
 * RHO_SAFARI_PORT, default 4445). Safari has no headless mode, so every
 * session here opens real (brief) Safari windows on the machine — callers
 * must opt in deliberately, and this module never launches anything on
 * its own.
 *
 *   import { launchSafari } from "../tools/safari-driver.mjs";
 *   const safari = await launchSafari({ port: 4445 });
 *   await safari.navigate(url);
 *   const answer = await safari.executeScript("return 6 * 7", []);
 *   await safari.close();
 *
 * Session-create recipe, pinned by live probing against Safari 26.2
 * safaridriver:
 * - The capability block is mandatory: a bare `{}` body is rejected with
 *   "Request body does not contain required parameter 'capabilities'".
 * - The full W3C body works, but `browserVersion` must NOT be sent: with
 *   `browserVersion: ""` safaridriver answers "A browser with name
 *   'safari' version '' could not be found" instead of launching Safari.
 * - The minimal `{"capabilities": {}}` body also works and is kept as the
 *   fallback for future safaridriver releases.
 * - When remote automation is off (the default on a fresh machine), every
 *   valid body fails with safaridriver's own message; launchSafari
 *   re-throws it with the one-line fix appended.
 */

import { spawn, spawnSync } from "node:child_process";

/** How long safaridriver may take to start serving /status. */
const READY_TIMEOUT_MS = 10000;
/** Poll interval while waiting for /status: short and bounded, no sleeps. */
const READY_POLL_INTERVAL_MS = 150;
/** Per-command HTTP timeout (session creation launches Safari and can take a while). */
const COMMAND_TIMEOUT_MS = 120000;
/** How long `close` waits for the safaridriver child before forcing it. */
const SHUTDOWN_TIMEOUT_MS = 3000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Speak one WebDriver HTTP command. WebDriver answers every request as
 * `{ "value": ... }`; non-2xx answers carry `{ error, message }` inside
 * the value, which becomes a thrown Error with `.error` set to the
 * WebDriver error string ("session not created", "javascript error", ...).
 */
async function command(port, method, path, body) {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json; charset=utf-8" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
    });
  } catch (cause) {
    throw new Error(`safaridriver did not answer ${method} ${path}: ${String(cause)}`);
  }
  const text = await response.text();
  let value;
  try {
    value = JSON.parse(text).value;
  } catch {
    value = { error: "invalid response", message: text.slice(0, 300) };
  }
  if (!response.ok) {
    const error = new Error(
      `${method} ${path} failed (${value.error ?? `HTTP ${response.status}`})${value.message === undefined ? "" : `: ${value.message}`}`,
    );
    error.error = value.error;
    throw error;
  }
  return value;
}

/**
 * POST /session until one body shape is accepted. Returns the session id
 * and a tag naming the recipe that worked, so callers can report it.
 */
async function createSession(port) {
  const bodies = [
    ["w3c-alwaysMatch", { capabilities: { alwaysMatch: { browserName: "safari" }, firstMatch: [{}] } }],
    ["empty-capabilities", { capabilities: {} }],
  ];
  let lastError = undefined;
  for (const [recipe, body] of bodies) {
    try {
      const value = await command(port, "POST", "/session", body);
      if (typeof value?.sessionId === "string" && value.sessionId !== "") {
        return { id: value.sessionId, recipe };
      }
      lastError = new Error(`POST /session (${recipe}) answered without a session id`);
    } catch (error) {
      lastError = error;
    }
  }
  // The most common failure on a fresh machine is the remote-automation
  // gate; make the one-line fix impossible to miss.
  if (lastError !== undefined && /remote automation/i.test(lastError.message)) {
    lastError.message +=
      " — fix: run `safaridriver --enable` once (it asks for your admin password), then retry";
  }
  throw lastError;
}

/**
 * Start safaridriver on the given port, wait (bounded poll) for /status to
 * report ready, create a session, and return the three calls the contract
 * leg needs plus `close`. Throws — after killing the child — if
 * safaridriver never comes up or the session cannot be created.
 */
export async function launchSafari({ port = 4445 } = {}) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`bad safaridriver port ${port}`);
  }
  // Cheap presence probe so a machine without safaridriver fails with a
  // clear message instead of an ENOENT from spawn.
  const probe = spawnSync("safaridriver", ["--version"], { encoding: "utf8", timeout: 10000 });
  if (probe.error !== undefined || probe.status !== 0) {
    throw new Error("safaridriver is not runnable on PATH (it ships with macOS and Safari)");
  }

  const child = spawn("safaridriver", ["-p", String(port)], { stdio: ["ignore", "ignore", "pipe"] });
  let stderrTail = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));

  try {
    // Bounded readiness poll: short intervals, hard deadline, fail fast if
    // the child dies (e.g. the port is taken).
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let readySeen = false;
    while (!readySeen) {
      if (child.exitCode !== null) {
        throw new Error(
          `safaridriver exited (code ${child.exitCode}) before serving port ${port}${stderrTail.trim() === "" ? "" : `: ${stderrTail.trim()}`}`,
        );
      }
      try {
        const status = await command(port, "GET", "/status");
        if (status?.ready === true) readySeen = true;
      } catch {
        // not serving yet — keep polling until the deadline
      }
      if (!readySeen) {
        if (Date.now() >= deadline) {
          throw new Error(
            `safaridriver did not report ready within ${READY_TIMEOUT_MS} ms on port ${port}${stderrTail.trim() === "" ? "" : `: ${stderrTail.trim()}`}`,
          );
        }
        await delay(READY_POLL_INTERVAL_MS);
      }
    }

    const session = await createSession(port);
    const prefix = `/session/${session.id}`;

    return {
      /** The WebDriver recipe that created the session (see the header). */
      recipe: session.recipe,
      /** Navigate the session's window; returns once the load settles. */
      async navigate(url) {
        await command(port, "POST", `${prefix}/url`, { url });
      },
      /**
       * Run a script (a function body, `arguments` carrying `args`) in the
       * page and return its JSON-serializable result. The W3C execute/sync
       * algorithm would also await a returned Promise, but the contract
       * leg keeps its in-page runner synchronous so this transport never
       * depends on how safaridriver settles promises.
       */
      async executeScript(script, args = []) {
        return command(port, "POST", `${prefix}/execute/sync`, { script, args });
      },
      /** Delete the session and stop safaridriver. Safe to call once. */
      async close() {
        try {
          await command(port, "DELETE", prefix);
        } catch {
          // The session may already be gone (Safari quit by hand, say);
          // the child kill below is what must happen regardless.
        }
        child.kill("SIGTERM");
        // The races guard a hung safaridriver; when the child exits
        // promptly the losing timers must not keep the process alive.
        await Promise.race([exited, delay(SHUTDOWN_TIMEOUT_MS)]);
        if (child.exitCode === null) child.kill("SIGKILL");
        await Promise.race([exited, delay(SHUTDOWN_TIMEOUT_MS)]);
      },
    };
  } catch (error) {
    child.kill("SIGTERM");
    await Promise.race([exited, delay(SHUTDOWN_TIMEOUT_MS)]);
    throw error;
  }
}
