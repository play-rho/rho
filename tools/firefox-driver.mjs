/**
 * Drive Firefox through `geckodriver`, Mozilla's official WebDriver server.
 *
 * Plain HTTP against a localhost WebDriver endpoint: no dependency, no
 * DevTools. This is the transport behind the Firefox leg of the engine
 * matrix (tools/browser-contract-firefox.test.mjs) — the twin of
 * tools/safari-driver.mjs, which speaks the same protocol to safaridriver.
 *
 *   import { launchFirefox, findFirefox, findGeckodriver } from "../tools/firefox-driver.mjs";
 *   const firefox = await launchFirefox();
 *   await firefox.navigate(url);
 *   const answer = await firefox.executeScript("return 6 * 7", []);
 *   await firefox.close();
 *
 * Discovery follows the browser legs' RHO_* law: RHO_FIREFOX names a Firefox
 * binary (the site harness's RHO_BROWSER pattern), RHO_GECKODRIVER names the
 * geckodriver executable. When nothing is found the finders return undefined
 * and the caller skips with the reason named — a missing browser or driver
 * is a named skip, never a red exit.
 *
 * Headless: Firefox has a real headless mode (`-headless`), so this leg —
 * unlike the Safari one — never opens windows and needs no machine-level
 * permission step. geckodriver is launched on an ephemeral port (its own
 * stdout names the port it took).
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** How long geckodriver may take to start serving /status. */
const READY_TIMEOUT_MS = 10000;
/** Poll interval while waiting for /status. */
const READY_POLL_INTERVAL_MS = 150;
/** Per-command HTTP timeout (session creation launches Firefox and can take a while). */
const COMMAND_TIMEOUT_MS = 120000;
/** The execute/async script budget, set once per session (the glue legs import modules in-page).
 * It must sit UNDER the client's command timeout, so a script that never
 * calls back surfaces as geckodriver's script-timeout error — the named
 * reason — instead of the client's own abort. */
const SCRIPT_TIMEOUT_MS = 90000;
/** How long `close` waits for the geckodriver child before forcing it. */
const SHUTDOWN_TIMEOUT_MS = 3000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Firefox candidates, in probe order: RHO_FIREFOX names one explicitly. */
const FIREFOX_CANDIDATES = [
  process.env["RHO_FIREFOX"],
  "/Applications/Firefox.app/Contents/MacOS/firefox",
  "/opt/firefox/firefox",
  "/usr/lib/firefox/firefox",
  "/usr/lib/firefox-esr/firefox-esr",
  "firefox",
  "firefox-esr",
];

/** The first runnable Firefox on this machine, or undefined. */
export function findFirefox() {
  for (const candidate of FIREFOX_CANDIDATES) {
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

/** The geckodriver executable: RHO_GECKODRIVER names one, else PATH. */
export function findGeckodriver() {
  const named = process.env["RHO_GECKODRIVER"];
  if (named !== undefined) {
    const probe = spawnSync(named, ["--version"], { encoding: "utf8", timeout: 10000 });
    return probe.status === 0 ? named : undefined;
  }
  const probe = spawnSync("geckodriver", ["--version"], { encoding: "utf8", timeout: 10000 });
  return probe.status === 0 ? "geckodriver" : undefined;
}

/**
 * Speak one WebDriver HTTP command. WebDriver answers every request as
 * `{ "value": ... }`; non-2xx answers carry `{ error, message }` inside the
 * value, which becomes a thrown Error with `.error` set to the WebDriver
 * error string ("session not created", "javascript error", ...).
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
    throw new Error(`geckodriver did not answer ${method} ${path}: ${String(cause)}`);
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
 * Start geckodriver on an ephemeral port, wait (bounded poll) for /status to
 * report ready, create a headless-Firefox session, and return the calls the
 * contract legs need plus `close`. Throws — after killing the child — if
 * geckodriver never comes up or Firefox cannot be launched, carrying
 * geckodriver's own message (a missing binary, a bad profile) so the skip
 * or failure says why.
 */
export async function launchFirefox({
  firefox = findFirefox(),
  geckodriver = findGeckodriver(),
  port = 0,
} = {}) {
  if (geckodriver === undefined) {
    throw new Error("geckodriver is not runnable (set RHO_GECKODRIVER to its executable)");
  }
  if (firefox === undefined) {
    throw new Error("no Firefox found (set RHO_FIREFOX to its executable)");
  }

  // The ephemeral port request: geckodriver reports the port it took in its
  // own startup line ("Listening on 127.0.0.1:NNNNN"), which the stdout
  // watcher below parses — no fixed-port collisions between suites or lanes.
  const child = spawn(geckodriver, ["--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  let stdoutTail = "";
  let stderrTail = "";
  let announced = null;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutTail = (stdoutTail + chunk).slice(-2000);
    const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(stdoutTail);
    if (match !== null && announced === null) announced = Number(match[1]);
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const detail = () => {
    const tail = [stdoutTail.trim(), stderrTail.trim()].filter((s) => s !== "").join(" / ");
    return tail === "" ? "" : `: ${tail.slice(-400)}`;
  };

  try {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let readySeen = false;
    while (!readySeen) {
      if (child.exitCode !== null) {
        throw new Error(`geckodriver exited (code ${child.exitCode}) before serving${detail()}`);
      }
      if (announced !== null) {
        try {
          const status = await command(announced, "GET", "/status");
          if (status?.ready === true) readySeen = true;
        } catch {
          // announced but not serving yet — keep polling until the deadline
        }
      }
      if (!readySeen) {
        if (Date.now() >= deadline) {
          throw new Error(`geckodriver did not report ready within ${READY_TIMEOUT_MS} ms${detail()}`);
        }
        await delay(READY_POLL_INTERVAL_MS);
      }
    }
    const driverPort = announced;

    // The W3C capability block: headless, dedicated profile (geckodriver
    // makes one), the binary named explicitly so a PATH geckodriver and a
    // non-PATH Firefox still meet.
    const session = await command(driverPort, "POST", "/session", {
      capabilities: {
        alwaysMatch: {
          browserName: "firefox",
          "moz:firefoxOptions": { binary: firefox, args: ["-headless"] },
        },
        firstMatch: [{}],
      },
    });
    const id = session.sessionId;
    if (typeof id !== "string" || id === "") {
      throw new Error(`POST /session answered without a session id${detail()}`);
    }
    const prefix = `/session/${id}`;
    // The execute/async budget (the glue legs import ES modules in-page);
    // pageLoad and implicit keep the WebDriver defaults.
    await command(driverPort, "POST", `${prefix}/timeouts`, { script: SCRIPT_TIMEOUT_MS });

    return {
      /** The session's browser version string, when geckodriver reported one. */
      version: session.capabilities?.browserVersion ?? null,
      /** Navigate the session's window; returns once the load settles. */
      async navigate(url) {
        await command(driverPort, "POST", `${prefix}/url`, { url });
      },
      /**
       * Run a script (a function body, `arguments` carrying `args`) in the
       * page and return its JSON-serializable result. The W3C execute/sync
       * algorithm does not await a returned Promise, so anything
       * promise-returning goes through executeAsyncScript — the contract
       * leg's module-surface runner stays synchronous on purpose, exactly
       * like its Safari twin.
       */
      async executeScript(script, args = []) {
        return command(driverPort, "POST", `${prefix}/execute/sync`, { script, args });
      },
      /**
       * Run a script that finishes by calling its last argument
       * (`arguments[arguments.length - 1]`) with the result — the W3C
       * execute/async shape, bounded by the script timeout set above. A
       * rejected step calls the callback with `{ error: message }`; this
       * wrapper turns that shape back into a thrown Error so callers see
       * one failure path.
       */
      async executeAsyncScript(script, args = []) {
        const value = await command(driverPort, "POST", `${prefix}/execute/async`, { script, args });
        if (value !== null && typeof value === "object" && typeof value.error === "string") {
          throw new Error(value.error);
        }
        return value;
      },
      /** Delete the session and stop geckodriver. Safe to call once. */
      async close() {
        try {
          await command(driverPort, "DELETE", prefix);
        } catch {
          // The session may already be gone (Firefox quit by hand, say);
          // the child kill below is what must happen regardless.
        }
        child.kill("SIGTERM");
        // The races guard a hung geckodriver; when the child exits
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
