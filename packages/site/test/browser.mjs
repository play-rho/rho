/**
 * Drive a headless Chrome or Chromium through the DevTools protocol.
 *
 * Node's built-in WebSocket client is all this needs: no browser automation
 * dependency. The site tests use it to load the built pages for real, and
 *
 *   node packages/site/test/browser.mjs [--out <dir>]
 *
 * takes pictures of the site's pages (light, dark, phone) for a visual check.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
 * until the runner's own wall kills it — Engine matrix run 52427377433
 * rode the site leg into a silent hour that way: the last browser test
 * printed, the suite's `after` hook called `browser.close()`, and the
 * `Browser.close` reply never came (the same wedge class the realhw
 * harness cured at run 52118493214; both the wedged-alive process and
 * the dead socket leave the pending request unanswered — reproduced
 * locally against both). The deadline bounds every request, and a socket
 * that dies rejects everything in flight: the longest legitimate call is
 * a full-page screenshot or an in-page compile's evaluate (seconds), so
 * the bound sits far above it and far below the leg's 3600s wall — a
 * wedge becomes a named failure under the test that asked, never a
 * silent burn.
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
  const profile = mkdtempSync(join(tmpdir(), "rho-browser-"));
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
      // The tests read the pages' English strings; pin the browser language so
      // the playground's own language sniffing starts from a known state.
      "--lang=en-US",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      // Chromium refuses to start as root without this, and CI runners often
      // cannot provide a sandbox. These tests only load this repository's pages.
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
    /** Open a page of the given size and color scheme. Each page gets its
     * own browser context, so localStorage never leaks between the
     * concurrently-running tests; a test that deliberately needs two pages
     * sharing storage (the saved-language carry-over) creates one context
     * and passes it to both opens. */
    newContext: async () => {
      const { browserContextId } = await connection.send("Target.createBrowserContext");
      return browserContextId;
    },
    open: (options) => openPage(connection, options),
    async close() {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      // The races guard a hung browser; when the child exits promptly the
      // losing timers must not keep the process alive for another 10s.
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

async function openPage(
  connection,
  { url, width = 1280, height = 900, colorScheme = "light", browserContextId },
) {
  let ownContext = null;
  let contextId = browserContextId;
  if (contextId === undefined) {
    ownContext = await connection.send("Target.createBrowserContext");
    contextId = ownContext.browserContextId;
  }
  const { targetId } = await connection.send("Target.createTarget", {
    url: "about:blank",
    browserContextId: contextId,
  });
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

  const viewport = { width, height, deviceScaleFactor: 1, mobile: false };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", viewport);
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: colorScheme }],
  });
  await send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (HeadlessChrome) rho-site-test",
    acceptLanguage: "en-US,en;q=0.9",
  });

  const loaded = new Promise((resolve) => {
    connection.on((message) => {
      if (message.sessionId === sessionId && message.method === "Page.loadEventFired") resolve();
    });
  });
  // The 20s guard is only for a hung navigation: when the page loads (or
  // fails fast) its losing timer must not keep the process alive for
  // another 20 seconds.
  let loadGuard;
  const waitForLoad = (target) => Promise.race([
    loaded,
    new Promise((_, reject) => {
      loadGuard = setTimeout(() => reject(new Error(`timed out loading ${target}`)), 20000);
    }),
  ]).finally(() => clearTimeout(loadGuard));
  await send("Page.navigate", { url });
  await waitForLoad(url);

  return {
    /** Uncaught exceptions, console errors and failed resource loads, in order. */
    problems,
    /** A raw CDP send on this page's session — for the domains the page
     * helpers don't wrap (the DevTools-layer tests drive Debugger directly). */
    send,
    /** Subscribe to this page's raw CDP events (filtered to the session):
     * Debugger.paused, scriptParsed and friends. */
    on(listener) {
      connection.on((message) => {
        if (message.sessionId === sessionId) listener(message);
      });
    },
    async evaluate(expression) {
      const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (reply.exceptionDetails !== undefined) {
        throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      }
      return reply.result.value;
    },
    /** The report that a `?selftest` page writes when it has finished, or undefined until then. */
    async selftest(timeoutMs = 60000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const report = await this.evaluate("document.documentElement.dataset.selftest ?? null");
        if (report !== null) return JSON.parse(report);
        await delay(100);
      }
      throw new Error(`the selftest of ${url} did not finish within ${timeoutMs} ms`);
    },
    async click(selector) {
      await this.evaluate(
        `(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (node === null) throw new Error("no element for ${selector}"); node.click(); return true; })()`,
      );
    },
    /** Replace the text of a field the way typing would (an `input` event follows). */
    async type(selector, text) {
      await this.evaluate(
        `(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (node === null) throw new Error("no element for ${selector}"); node.focus(); node.value = ${JSON.stringify(text)}; node.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`,
      );
    },
    /**
     * A real key press through the browser's input pipeline (CDP's own
     * event stream, not a synthetic DOM event): focus actually moves, so
     * Tab walks the page's stops and :focus-visible applies, and a
     * modifier chord reaches the page's document-level listeners exactly
     * as a visitor's keystroke does.
     */
    async pressKey(key, { modifiers = 0, code = key, windowsVirtualKeyCode = 0, text = undefined } = {}) {
      const event = { modifiers, code, windowsVirtualKeyCode, key };
      // Enter's button-activation click (and any printable key's input)
      // needs the text field on the keyDown; without it the renderer
      // delivers the key but suppresses the default action.
      await send("Input.dispatchKeyEvent", { type: "keyDown", ...(text !== undefined ? { text } : {}), ...event });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    },
    async waitFor(expression, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if ((await this.evaluate(`Boolean(${expression})`)) === true) return;
        await delay(100);
      }
      throw new Error(`timed out waiting for ${expression}`);
    },
    /** Save a picture of the whole page (up to a 16000 px cap), or of a
     * region of it. Every capture here is viewport-bounded: the page is
     * laid out at a viewport tall enough to hold the wanted region, and
     * captureBeyondViewport stays off — with it on, Chrome materializes a
     * surface the whole document's height and answers "Page is too large"
     * once a page crosses the surface cap (the changelog is ~55k px, the
     * api page at phone width ~140k). Pages taller than the cap get a
     * picture of their first 16000 px — a shorter picture beats none. */
    async screenshot(file, clip) {
      let data;
      const { cssContentSize } = await send("Page.getLayoutMetrics");
      const top = clip?.y ?? 0;
      const height = Math.min(
        Math.ceil(clip === undefined ? cssContentSize.height : top + clip.height),
        16000,
      );
      await send("Emulation.setDeviceMetricsOverride", { ...viewport, height });
      await delay(150);
      try {
        ({ data } = await send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
          clip:
            clip === undefined
              ? { x: 0, y: 0, width: viewport.width, height, scale: 1 }
              : { ...clip, scale: 1 },
        }));
      } finally {
        await send("Emulation.setDeviceMetricsOverride", viewport);
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(data, "base64"));
    },
    close: async () => {
      await connection.send("Target.closeTarget", { targetId }).catch(() => undefined);
      if (ownContext !== null) {
        await connection
          .send("Target.disposeBrowserContext", { browserContextId: ownContext.browserContextId })
          .catch(() => undefined);
      }
    },
  };
}

// `node browser.mjs --out <dir>`: pictures of the built pages for a visual check.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outFlag = process.argv.indexOf("--out");
  const out = outFlag === -1 ? join(tmpdir(), "rho-site-pictures") : process.argv[outFlag + 1];
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const { startStaticServer } = await import("../serve.mjs");
  const server = await startStaticServer(dist);
  // A fresh browser per page. Chrome's capture surfaces draw on a
  // per-process budget: one browser running 30+ full-page captures of
  // tall pages exhausts it mid-run ("Page is too large") even where
  // each capture alone would pass. A visual-check run spawns ~12
  // browsers and stays a minute; the reliability is worth the spawn.
  // name, path, viewport, color scheme, and an optional closer picture of one region
  const top = { suffix: "top", x: 0, y: 0, width: 1280, height: 900 };
  const phoneTop = { suffix: "top", x: 0, y: 0, width: 390, height: 844 };
  const shots = [
    ["landing-light", "/", 1280, 900, "light", top],
    ["landing-dark", "/", 1280, 900, "dark", top],
    ["landing-phone", "/", 390, 844, "light", phoneTop],
    ["playground-light", "/playground/", 1280, 900, "light", undefined],
    ["playground-dark", "/playground/", 1280, 900, "dark", undefined],
    ["playground-phone", "/playground/", 390, 844, "light", undefined],
    ["docs-light", "/docs/", 1280, 900, "light", top],
    ["docs-dark", "/docs/", 1280, 900, "dark", top],
    ["docs-phone", "/docs/", 390, 844, "light", phoneTop],
    ["guide-light", "/docs/guide/", 1280, 900, "light", top],
    ["guide-dark", "/docs/guide/", 1280, 900, "dark", top],
    ["guide-phone", "/docs/guide/", 390, 844, "light", phoneTop],
    ["migration-light", "/docs/migration/", 1280, 900, "light", top],
    ["migration-dark", "/docs/migration/", 1280, 900, "dark", top],
    ["migration-phone", "/docs/migration/", 390, 844, "light", phoneTop],
    ["cookbook-light", "/docs/cookbook/", 1280, 900, "light", top],
    ["cookbook-dark", "/docs/cookbook/", 1280, 900, "dark", top],
    ["cookbook-phone", "/docs/cookbook/", 390, 844, "light", phoneTop],
    ["faq-light", "/docs/faq/", 1280, 900, "light", top],
    ["faq-dark", "/docs/faq/", 1280, 900, "dark", top],
    ["faq-phone", "/docs/faq/", 390, 844, "light", phoneTop],
    ["cheatsheet-light", "/docs/cheatsheet/", 1280, 900, "light", top],
    ["cheatsheet-dark", "/docs/cheatsheet/", 1280, 900, "dark", top],
    ["cheatsheet-phone", "/docs/cheatsheet/", 390, 844, "light", phoneTop],
    ["spec-light", "/spec/", 1280, 900, "light", top],
    ["spec-dark", "/spec/", 1280, 900, "dark", top],
    ["spec-phone", "/spec/", 390, 844, "light", phoneTop],
    ["spec-style-light", "/docs/spec/style/", 1280, 900, "light", top],
    ["spec-style-dark", "/docs/spec/style/", 1280, 900, "dark", top],
    ["spec-style-phone", "/docs/spec/style/", 390, 844, "light", phoneTop],
    ["interop-light", "/docs/interop/", 1280, 900, "light", undefined],
    ["interop-dark", "/docs/interop/", 1280, 900, "dark", undefined],
    ["interop-phone", "/docs/interop/", 390, 844, "light", phoneTop],
    ["examples-light", "/docs/examples/", 1280, 900, "light", top],
    ["examples-dark", "/docs/examples/", 1280, 900, "dark", top],
    ["examples-phone", "/docs/examples/", 390, 844, "light", phoneTop],
    ["std-light", "/std/", 1280, 900, "light", undefined],
    ["std-dark", "/std/", 1280, 900, "dark", undefined],
    ["std-phone", "/std/", 390, 844, "light", phoneTop],
    // The generated unit page: json, the heaviest reference plus its
    // source panel, light and phone.
    ["std-json-light", "/std/json/", 1280, 900, "light", undefined],
    ["std-json-dark", "/std/json/", 1280, 900, "dark", undefined],
    ["std-json-phone", "/std/json/", 390, 844, "light", phoneTop],
    ["std-json-source", "/std/json/", 1280, 900, "light", undefined],
    // The nn package page (nn moved from /std/ to /libs/ with the library
    // split): the neural-network kit's package index over its module.
    ["libs-nn-light", "/libs/nn/", 1280, 900, "light", undefined],
    // The libraries' pages: the index, the web package (the host bindings'
    // home since siteplace55), a generated module reference (webgl, with
    // its source panel) and a sub-module reference (vec — the namespace
    // slice that imports only through its parent), light, dark and phone.
    ["libs-light", "/libs/", 1280, 900, "light", undefined],
    ["libs-dark", "/libs/", 1280, 900, "dark", undefined],
    ["libs-phone", "/libs/", 390, 844, "light", phoneTop],
    ["libs-web-light", "/libs/web/", 1280, 900, "light", undefined],
    ["libs-web-phone", "/libs/web/", 390, 844, "light", phoneTop],
    ["libs-webgl-light", "/libs/web/webgl/", 1280, 900, "light", undefined],
    ["libs-webgl-dark", "/libs/web/webgl/", 1280, 900, "dark", undefined],
    ["libs-vec-light", "/libs/graphics/linalg/vec/", 1280, 900, "light", undefined],
    ["libs-vec-phone", "/libs/graphics/linalg/vec/", 390, 844, "light", phoneTop],
    ["api-light", "/api/", 1280, 900, "light", undefined],
    ["api-dark", "/api/", 1280, 900, "dark", undefined],
    ["api-phone", "/api/", 390, 844, "light", phoneTop],
    ["bench-light", "/bench/?selftest=1", 1280, 900, "light", top],
    ["bench-dark", "/bench/?selftest=1", 1280, 900, "dark", top],
    ["bench-phone", "/bench/?selftest=1", 390, 844, "light", phoneTop],
    ["changelog-light", "/changelog/", 1280, 900, "light", top],
    ["changelog-dark", "/changelog/", 1280, 900, "dark", top],
    ["changelog-phone", "/changelog/", 390, 844, "light", phoneTop],
  ];
  try {
    for (const [name, path, width, height, colorScheme, region] of shots) {
      const browser = await launchBrowser();
      const page = await browser.open({ url: `${server.origin}${path}`, width, height, colorScheme });
      try {
        // The pages' engines mount when the React chrome hydrates; wait for
        // the i18n provider's ready mark before driving anything.
        await page.waitFor("document.documentElement.dataset.i18nReady === 'true'", 30000);
        if (path === "/playground/") {
          // The editor mounts asynchronously after hydration: both playground
          // states drive window.rhoPlayground, so wait for the mount itself.
          await page.waitFor("window.rhoPlayground?.editor !== undefined", 60000);
        }
        if (path === "/") {
          await page.evaluate(
            "document.querySelectorAll('.btn-run, #run-benchmarks').forEach((button) => button.click())",
          );
          // Five cards (the hero and the four tour stops; the NAV2 trim moved
          // the interop teaser back to its page) and three benchmarks on a
          // cold compiler fetch: the default 20s wait can be short on the
          // first load, so give it a minute.
          await page.waitFor(
            "document.querySelectorAll('.run-output[data-state=\"done\"]').length === 5 && document.querySelector('td.pending') === null",
            60000,
          );
        } else if (["/docs/guide/", "/docs/cookbook/", "/docs/faq/", "/docs/spec/style/", "/docs/examples/", "/spec/", "/std/", "/docs/"].includes(path)) {
          // Run the first few cards so the pictures show working code, not idle strips.
          await page.evaluate(
            "[...document.querySelectorAll('.btn-run')].slice(0, 4).forEach((button) => button.click())",
          );
          await page.waitFor(
            "document.querySelectorAll('.run-output[data-state=\"done\"]').length >= Math.min(4, document.querySelectorAll('.btn-run').length)",
            120000,
          );
        } else if (path === "/changelog/" || path === "/api/" || (path.startsWith("/std/") && path !== "/std/")) {
          // Static documents: no cards to run, no panels to set up. (A
          // generated unit page's source panel opens for its own shot below.)
        } else if (path.startsWith("/bench/")) {
          // The live bench's selftest: the run happens in the worker and the
          // report lands on <html> when the last row is measured — the
          // pictures then show the section with its numbers, not idle dashes.
          await page.waitFor("document.documentElement.dataset.selftest !== undefined", 90000);
        } else if (path === "/interop/") {
          // Compile the demo and make one call, so the exports panel shows its working.
          await page.click("#demo-run");
          await page.waitFor("document.querySelectorAll('#demo-exports .export-row').length === 4");
          await page.evaluate(
            "(() => { const inputs = document.querySelectorAll('#demo-exports .export-row')[0].querySelectorAll('.export-args input'); inputs[0].value = '6'; inputs[1].value = '7'; return true; })()",
          );
          await page.evaluate(
            "(() => { document.querySelectorAll('#demo-exports .export-row button.export-run')[0].click(); return true; })()",
          );
          await page.waitFor("document.querySelector('#demo-exports .export-value') !== null");
        } else if (path === "/playground/") {
          // Put the editor into a state that shows the language services: a
          // program with a type error (squiggly underline) and the member
          // completion popup open at the caret, as the Ctrl+Space flow opens it.
          const program =
            "struct Point {\n  x: i32,\n  y: i32,\n}\n\nfn main() -> i32 {\n  let p = Point { x: 1, y: 2 };\n  p.x + p\n}\n";
          const caret = program.indexOf("  p.x + p") + 4; // right after the `p.`, before the field
          await page.evaluate(
            `(() => { window.rhoPlayground.editor.setText(${JSON.stringify(program)}); window.rhoPlayground.editor.setCaret(${caret}); return true; })()`,
          );
          await page.click("#run");
          await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length >= 1");
          await page.evaluate(
            `(() => { window.rhoPlayground.editor.setCaret(${caret}); window.rhoPlayground.editor.openCompletions(); return true; })()`,
          );
          await page.waitFor("document.querySelector('.cm-tooltip-autocomplete') !== null");
          // The IDE's reading order as pixels — title bar, sidebar (its
          // Explorer section), tab strip, editor, panel, status bar —
          // recorded beside the pictures for the visual check.
          const geometry = await page.evaluate(
            `(() => {
              const row = (sel) => {
                const node = document.querySelector(sel);
                if (node === null) return sel + " -";
                const r = node.getBoundingClientRect();
                return sel + " " + Math.round(r.top + window.scrollY) + "+" + Math.round(r.height);
              };
              return [".pg-titlebar", ".pg-sidebar", ".pg-sec[data-sec='explorer']", "#file-tabs", "#editor", ".pg-panel", "#output", ".pg-statusbar"]
                .map(row).join("  ");
            })()`,
          );
          console.log(`${name}: layout ${geometry}`);
        }
        await page.screenshot(join(out, `${name}.png`));
        if (name === "std-json-source") {
          // Open the source panel, then a closer picture of it: the full
          // page above it is the reference, the panel is the new proof.
          const panel = await page.evaluate(
            "(() => { const panel = document.querySelector('.std-src'); panel.setAttribute('open', ''); const r = panel.getBoundingClientRect(); return { top: r.top + window.scrollY, height: r.height }; })()",
          );
          await page.screenshot(join(out, `${name}-panel.png`), {
            x: 0,
            y: panel.top,
            width: 1280,
            height: Math.ceil(Math.min(panel.height + 16, 1600)),
          });
        }
        if (region !== undefined) {
          const { suffix, ...clip } = region;
          await page.screenshot(join(out, `${name}-${suffix}.png`), clip);
        }
        if (path === "/" && width === 390) {
          // The lab table at phone width: it must fit and scroll inside its
          // own container, so a closer picture of the block is worth keeping.
          const lab = await page.evaluate(
            "(() => { const r = document.querySelector('#lab').getBoundingClientRect(); return { top: r.top + window.scrollY, height: r.height }; })()",
          );
          await page.screenshot(join(out, `${name}-lab.png`), {
            x: 0,
            y: lab.top,
            width: 390,
            height: Math.ceil(Math.min(lab.height + 16, 1600)),
          });
        }
        if (path === "/playground/") {
          // A second state of the same page: the caret on a name, so the
          // occurrence highlight shows next to the diagnostics squiggles.
          await page.evaluate(
            "(() => { document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()",
          );
          await page.evaluate(
            `(() => { const at = window.rhoPlayground.editor.getText().indexOf("  p.x + p") + 8; window.rhoPlayground.editor.setCaret(at); return true; })()`,
          );
          await page.waitFor("document.querySelectorAll('.rho-occ').length === 3");
          await page.screenshot(join(out, `${name}-caret.png`));

          // A third state: a compiling program with pub fn exports, so the
          // exports panel and the module size readout show their working — one
          // row per export with its inputs, and one result already called.
          const exportsProgram = [
            "pub fn add(a: i32, b: i32) -> i32 {",
            "  a + b",
            "}",
            "",
            "pub fn greet(n: i32) {",
            '  println("hello ${n}");',
            "}",
            "",
            "fn main() -> i32 {",
            "  0",
            "}",
            "",
          ].join("\n");
          await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(exportsProgram)})`);
          await page.click("#run");
          await page.waitFor("document.querySelectorAll('#exports .export-row').length === 2");
          // The Exports view is a panel tab now; bring it forward so the
          // picture shows the rows it is proving.
          await page.evaluate("window.rhoPlayground.ui.openPanel('exports')");
          await page.waitFor("document.querySelector('#exports .export-row')?.offsetParent !== null");
          await page.evaluate(
            "(() => { const inputs = document.querySelectorAll('#exports .export-row')[0].querySelectorAll('.export-args input'); inputs[0].value = '6'; inputs[1].value = '7'; return true; })()",
          );
          await page.evaluate(
            "(() => { document.querySelectorAll('#exports .export-row button.export-run')[0].click(); return true; })()",
          );
          await page.waitFor("document.querySelector('#exports .export-value') !== null");
          await page.waitFor("document.querySelector('#module .module-total') !== null");
          // A full-page picture in this state, light or phone alike: at phone
          // width the panel sits below the editor, so a viewport clip would miss it.
          await page.screenshot(join(out, `${name}-exports.png`));

          // A fourth state: a project of two tabs — main imports the second
          // file — compiled and run together, with the result and the tab
          // strip showing their working.
          const helperTab = "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n";
          const importerTab =
            'import "vec";\n\nfn main() -> i32 {\n  let n = vec.triple(14);\n  println("from the helper tab: ${n}");\n  n\n}\n';
          await page.evaluate(
            `(() => {
              const project = window.rhoPlayground.project;
              project.addFile("vec.rho");
              project.write("vec.rho", ${JSON.stringify(helperTab)});
              project.switchTo("main.rho");
              window.rhoPlayground.editor.setText(${JSON.stringify(importerTab)});
              return true;
            })()`,
          );
          await page.click("#run");
          await page.waitFor("document.querySelectorAll('.pg-tab-switch').length === 2");
          await page.waitFor("document.querySelector('#output .value') !== null");
          await page.screenshot(join(out, `${name}-multifile.png`));
        }
        if (page.problems.length > 0) {
          console.log(`${name}: page problems:\n  ${page.problems.join("\n  ")}`);
        }
        await page.close();
          await browser.close();
          console.log(`${name}: ${join(out, `${name}.png`)}`);
        } catch (error) {
          // One page's failure (a capture Chrome refuses, a dead engine)
          // costs its page's pictures only; the run continues.
          console.error(`${name}: ${error.message}`);
          await browser.close().catch(() => undefined);
        }
    }

    // The shared chrome's own states, for the visual check: the theme
    // toggle's light (pinned, not the OS's), the phone nav drawer, and the
    // site search dialog with results.
    const chromeShots = [
      ["chrome-theme-light", "/", 1280, 900, "dark", async (page) => {
        await page.click("#theme-toggle");
        await page.waitFor("document.documentElement.dataset.theme === 'light'");
      }],
      ["chrome-nav-drawer", "/guide/", 390, 844, "light", async (page) => {
        // The toggle's listener arrives with hydration; clicking before it
        // loses the click (the drawer stays closed and the wait times out).
        await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
        await page.click("#nav-toggle");
        await page.waitFor("document.querySelector('#nav-toggle').getAttribute('aria-expanded') === 'true'");
      }],
      ["chrome-search", "/", 1280, 900, "dark", async (page) => {
        await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
        await page.evaluate(
          "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); return true; })()",
        );
        await page.waitFor("document.querySelector('.search-dialog')?.open === true");
      }],
      ["chrome-search-results", "/guide/", 1280, 900, "dark", async (page) => {
        await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");
        await page.evaluate(
          "(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); return true; })()",
        );
        await page.waitFor("document.querySelector('.search-dialog')?.open === true");
        await page.type(".search-input", "tuples");
        await page.waitFor("document.querySelectorAll('.search-result').length > 0");
      }],
    ];
    for (const [name, path, width, height, colorScheme, prepare] of chromeShots) {
      const browser = await launchBrowser();
      const page = await browser.open({ url: `${server.origin}${path}`, width, height, colorScheme });
      try {
        await page.waitFor("document.readyState === 'complete'");
        await prepare(page);
        await page.screenshot(join(out, `${name}.png`), {
          x: 0,
          y: 0,
          width,
          height,
        });
        if (page.problems.length > 0) {
          console.log(`${name}: page problems:\n  ${page.problems.join("\n  ")}`);
        }
        console.log(`${name}: ${join(out, `${name}.png`)}`);
      } catch (error) {
        // One shot's failure (a wait that raced a redirect page's
        // navigation swap, a wedged engine) costs its picture only; the
        // run continues — the same law the pages' loop above applies.
        console.error(`${name}: ${error.message}`);
      } finally {
        await page.close();
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
}
