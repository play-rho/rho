/**
 * Browser E2E for @play-rho/vite-plugin — the build output in a real page.
 *
 * The Node suite (plugin.test.mjs) executes every build in Node, where the
 * generated module's bytes loader takes its fs branch; the browser branch —
 * `fetch` of the emitted wasm asset by the chunk's own URL, the path every
 * real vite app takes — had no coverage. These tests close that gap:
 *
 * 1. A real `vite build` of the fixture app (and of the std-importing
 *    fixture), served over local HTTP on an ephemeral port, loaded in
 *    headless Chrome through the DevTools protocol (test/browser.mjs).
 * 2. Asserted in the page: the glue instantiates under top-level await,
 *    each pub fn answers with its documented boundary type (i32, i64 as a
 *    bigint, f64, a string through the rich-extern wrapper), setWrite
 *    captures the program output, the heap drains after main
 *    (liveObjects() === 0), and exactly one .wasm asset was fetched over
 *    HTTP by its build-mode URL.
 *
 * Like the site suite: without a Chrome or Chromium on the machine
 * (RHO_BROWSER selects one) these tests skip, visibly in the summary.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, createReadStream, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { rhoPlugin } from "../dist/index.js";
import { findBrowser, launchBrowser } from "./browser.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

const FIXTURE = fileURLToPath(new URL("./fixture", import.meta.url));
const STD_FIXTURE = fileURLToPath(new URL("./fixture-std", import.meta.url));
const THREADS_FIXTURE = fileURLToPath(new URL("./fixture-threads", import.meta.url));
const SHAPE_FIXTURE = fileURLToPath(new URL("./fixture-shape", import.meta.url));
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

/**
 * Build an app into a fresh temp dir, its entry and plugin options given —
 * the same shape plugin.test.mjs builds with, and the same signature a web
 * app's vite.config would produce.
 */
async function buildApp(root, input, pluginOptions) {
  const outDir = mkdtempSync(join(tmpdir(), "rho-vite-browser-"));
  await build({
    root,
    logLevel: "silent",
    plugins: [rhoPlugin(pluginOptions)],
    build: {
      outDir,
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: {
        input,
        output: { entryFileNames: "[name].js" },
        preserveEntrySignatures: "strict",
      },
    },
  });
  return outDir;
}

/**
 * The loader page the harness serves at `/`: it imports the built entry
 * (the chunk a real app would load) and parks the module object on window
 * for the in-page assertions. Not part of the vite build output — written
 * beside it after the build.
 */
function writeLoaderPage(outDir) {
  writeFileSync(
    join(outDir, "index.html"),
    [
      "<!doctype html>",
      "<!-- The test harness's loader page, not a build artifact: it imports",
      "     the built entry so the page holds the module the tests drive. -->",
      '<html><head><meta charset="utf-8"></head><body>',
      '<script type="module">',
      '  import("./index.js").then(',
      '    (mod) => { window.__mod = mod; document.documentElement.dataset.ready = "true"; },',
      '    (error) => { window.__error = String(error?.stack ?? error); document.documentElement.dataset.ready = "true"; },',
      "  );",
      "</script>",
      "</body></html>",
      "",
    ].join("\n"),
  );
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** Resolve a request path inside `root`, or null when it escapes or is missing. */
function resolveFile(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const base = root.endsWith(sep) ? root : root + sep;
  let file = join(root, normalize(decoded).replace(/^[/\\]+/, ""));
  if (file === root) file = join(root, "index.html");
  return file.startsWith(base) && existsSync(file) && statSync(file).isFile() ? file : null;
}

/** Serve a build output on 127.0.0.1 with an ephemeral port; `{ origin, close }`. */
async function startStaticServer(root) {
  const server = createServer((request, response) => {
    const file = resolveFile(root, request.url ?? "/");
    if (file === null) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

/**
 * Serve a build output and load it in a fresh page; resolves with the
 * page already holding the built module at `window.__mod` (the loader
 * page's import is the top-level-await instantiation itself).
 */
async function loadBuild(browser, outDir) {
  writeLoaderPage(outDir);
  const server = await startStaticServer(outDir);
  let page;
  try {
    page = await browser.open({ url: `${server.origin}/` });
    await page.waitFor("document.documentElement.dataset.ready === 'true'", 30000);
    const failure = await page.evaluate("window.__error ?? null");
    assert.equal(failure, null, `the built module failed to instantiate in the page:\n${failure}`);
    return { server, page };
  } catch (error) {
    await page?.close().catch(() => undefined);
    await server.close();
    throw error;
  }
}

/** Close what loadBuild opened. */
async function closeBuild({ server, page }) {
  await page.close().catch(() => undefined);
  await server.close();
}

/**
 * The workers leg's static server: the same file server with the
 * cross-origin-isolation headers on every response — `SharedArrayBuffer`
 * exists only in an isolated page, and the pool's memory is one. Same-origin
 * subresources only, so `require-corp` costs the page nothing.
 */
async function startIsolatedServer(root) {
  const server = createServer((request, response) => {
    const file = resolveFile(root, request.url ?? "/");
    if (file === null) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    });
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

/** loadBuild over the isolated server: the workers leg's page holds a
 * SharedArrayBuffer-backed memory, the pool's whole mechanism. */
async function loadBuildIsolated(browser, outDir) {
  writeLoaderPage(outDir);
  const server = await startIsolatedServer(outDir);
  let page;
  try {
    page = await browser.open({ url: `${server.origin}/` });
    await page.waitFor("document.documentElement.dataset.ready === 'true'", 30000);
    await page.waitFor("window.crossOriginIsolated === true", 30000);
    const failure = await page.evaluate("window.__error ?? null");
    assert.equal(failure, null, `the built module failed to instantiate in the page:\n${failure}`);
    return { server, page };
  } catch (error) {
    await page?.close().catch(() => undefined);
    await server.close();
    throw error;
  }
}

/** The emitted `app` wasm asset's file name in a build output. */
function wasmAssetName(outDir) {
  const assets = readdirSync(join(outDir, "assets"));
  const name = assets.find((file) => file.startsWith("app") && file.endsWith(".wasm"));
  assert.ok(name, `no app wasm asset in ${assets.join(", ")}`);
  return name;
}

describe("@play-rho/vite-plugin in a browser", () => {
  const executable = findBrowser();
  const skip = executable === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it("a real vite build instantiates in the page: every boundary type answers, output is captured, and the wasm asset loads by its build URL", { skip }, async () => {
    const outDir = await buildApp(FIXTURE, join(FIXTURE, "index.ts"), { externs: "./rho-env.ts" });
    try {
      const loaded = await loadBuild(browser, outDir);
      try {
        const { page } = loaded;
        // Calling the exports inside the page: the scalars cross in both
        // directions, the string comes back through the rich-extern glue,
        // a fresh writer captures a second main() run, and the resource
        // timing records the wasm asset's HTTP fetch.
        const report = await page.evaluate(`(async () => {
          const mod = window.__mod;
          const captured = [];
          mod.setWrite((text) => { captured.push(text); });
          const status = await mod.main();
          const wasmUrls = performance.getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter((name) => name.endsWith(".wasm"));
          return {
            surface: ["twice", "greet", "total", "half", "main", "liveObjects", "setWrite"].every(
              (name) => typeof mod[name] === "function",
            ),
            i32: [await mod.twice(21), await mod.twice(-5)],
            i64: (await mod.total(20n)).toString(),
            i64Type: typeof await mod.total(1n),
            f64: await mod.half(2.5),
            string: await mod.greet("browser"),
            status,
            printed: captured.join(""),
            leaks: await mod.liveObjects(),
            wasmUrl: wasmUrls.length === 1 ? wasmUrls[0] : null,
          };
        })()`);

        // The module instantiated (the loader page's dynamic import runs the
        // glue's top-level await) and exposes the documented surface.
        assert.equal(report.surface, true, "every documented export is a function in the page");

        // The boundary types, called in the page: i32 round trips (the
        // extern env.scale doubles before the *2), i64 crosses as a bigint
        // exactly, f64 keeps its fraction, and the string return arrives
        // decoded through the glue's rich-value wrappers.
        assert.deepEqual(report.i32, [84, -20], "i32 round trips");
        assert.equal(report.i64, "210", "i64 round trips");
        assert.equal(report.i64Type, "bigint", "i64 answers as a bigint");
        assert.equal(report.f64, 1.25, "f64 round trips");
        assert.equal(report.string, "<<rho:browser>>", "the string return crosses as a rich value");

        // setWrite captured the second main() run's output; the heap is
        // empty again after main.
        assert.equal(report.status, 24, "main() answers its status");
        assert.equal(report.printed, "rho ready\n", "setWrite captured the program output");
        assert.equal(report.leaks, 0, "liveObjects() === 0 after main");

        // The build-mode bytes loader: exactly one .wasm was fetched over
        // HTTP, by the emitted asset's URL relative to the chunk.
        assert.ok(report.wasmUrl !== null, `the wasm asset must be fetched by URL, got: ${report.wasmUrl}`);
        assert.equal(
          report.wasmUrl.endsWith(wasmAssetName(outDir)),
          true,
          `the fetched URL is the emitted asset: ${report.wasmUrl}`,
        );

        // The results object the entry computed during instantiation agrees
        // with what the Node suite pinned for the same build.
        const results = await page.evaluate(
          "(() => { const r = window.__mod.results; return { ...r, summed: r.summed.toString() }; })()",
        );
        assert.deepEqual(results, {
          doubled: 84,
          hello: "<<rho:vite>>",
          summed: "55",
          status: 24,
          printed: "rho ready\n",
          leaks: 0,
        });

        // Nothing errored or failed to load in the page.
        assert.deepEqual(page.problems, []);
      } finally {
        await closeBuild(loaded);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an app importing only a type from a .rho module ships no wasm fetch", { skip }, async () => {
    // The pin: the type-only import erases at
    // the bundler, the glue chunk shakes out with it, and the lazy glue —
    // no top-level side effects — leaves nothing to keep it alive. The
    // build carries no wasm asset and the page fetches none.
    const outDir = await buildApp(SHAPE_FIXTURE, join(SHAPE_FIXTURE, "index.ts"), {});
    try {
      const assetsDir = join(outDir, "assets");
      const assets = existsSync(assetsDir) ? readdirSync(assetsDir).filter((f) => f.endsWith(".wasm")) : [];
      assert.deepEqual(assets, [], `no wasm asset ships for a type-only import, got: ${assets}`);
      const loaded = await loadBuild(browser, outDir);
      try {
        const { page } = loaded;
        const report = await page.evaluate(`(() => {
          const wasmUrls = performance
            .getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter((name) => name.endsWith(".wasm"));
          return { wasmUrls, answer: window.__mod.answer };
        })()`);
        assert.deepEqual(report.wasmUrls, [], "the page fetched no wasm");
        assert.equal(report.answer, 42, "the app's own code ran");
        assert.deepEqual(page.problems, []);
      } finally {
        await closeBuild(loaded);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the std-importing fixture runs in the browser through its declared std dependency, its wasm fetched by the build URL", { skip }, async () => {
    // Default options: the std route resolves through the fixture's own
    // rho.toml table, exactly as for a Node build — proof the dependency
    // path holds in a browser bundle too.
    const outDir = await buildApp(STD_FIXTURE, join(STD_FIXTURE, "index.ts"), {});
    try {
      const loaded = await loadBuild(browser, outDir);
      try {
        const { page } = loaded;
        const report = await page.evaluate(`(async () => {
          const mod = window.__mod;
          const captured = [];
          mod.setWrite((text) => { captured.push(text); });
          const status = await mod.main();
          const wasmUrls = performance.getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter((name) => name.endsWith(".wasm"));
          return {
            printed: captured.join(""),
            status,
            leaks: await mod.liveObjects(),
            wasmUrl: wasmUrls.length === 1 ? wasmUrls[0] : null,
          };
        })()`);
        assert.equal(report.printed, "3\n176\n[72686f]\n", "the std import produced the documented output");
        assert.equal(report.status, 0, "main() answers its status");
        assert.equal(report.leaks, 0, "liveObjects() === 0 after main");
        assert.ok(report.wasmUrl !== null, "the wasm asset was fetched by its build URL");
        assert.equal(report.wasmUrl.endsWith(wasmAssetName(outDir)), true, report.wasmUrl);
        assert.deepEqual(page.problems, []);
      } finally {
        await closeBuild(loaded);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the workers option spawns the pool in the page and main joins after exactly 2N", { skip }, async () => {
    // The `--workers` law's browser leg, end to end: the threads fixture
    // builds with rhoPlugin({ workers: 2 }), the page's module spawns the
    // runtime package's pool over its own shared memory at import (before
    // any export runs), and the fixture's top-level main() joins it — the
    // printed total reads EXACTLY 2000, the two workers' thousand atomic
    // adds each, whatever the interleaving. The page is cross-origin
    // isolated (the server sends COOP/COEP): the SharedArrayBuffer the
    // pool shares is a response-header law, the same one GitHub Pages
    // cannot satisfy.
    const outDir = await buildApp(THREADS_FIXTURE, join(THREADS_FIXTURE, "index.ts"), { workers: 2 });
    try {
      const loaded = await loadBuildIsolated(browser, outDir);
      try {
        const { page } = loaded;
        // The fixture's index.ts awaited main() at import: the pool's
        // verdicts are in, the totals exact, before this read.
        const report = await page.evaluate("window.__mod.results");
        assert.equal(report.printed, "counter=2000\n", `printed: ${JSON.stringify(report.printed)}`);
        assert.equal(report.status, 0, "main() answered 0");
        assert.equal(report.leaks, 0, "liveObjects() === 0 after the joined run");
        assert.deepEqual(page.problems, []);
      } finally {
        await closeBuild(loaded);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("@play-rho/vite-plugin in a browser: what debug carries — the Chrome-leg acceptance", () => {
  const executable = findBrowser();
  const skip = executable === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  const DEV_FIXTURE = fileURLToPath(new URL("./fixture-dev", import.meta.url));

  it("a dev build traps in the page with the rendered trap text and the shadow stack, and the leak report prints on page unload", { skip }, async () => {
    // NODE_ENV=development builds the dev flavor: [profiles.dev] debug =
    // true arms the overflow traps, and the leak report rides the glue.
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    let outDir;
    try {
      outDir = await buildApp(DEV_FIXTURE, join(DEV_FIXTURE, "index.mjs"), {});
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = saved;
    }
    try {
      const loaded = await loadBuild(browser, outDir);
      try {
        const { page } = loaded;
        const report = await page.evaluate(`(async () => {
          const mod = window.__mod;
          let trap = "";
          try { await mod.boom(); } catch (err) { trap = String(err.message); }
          const stranded = await mod.strand();
          // The dev build's page-unload leak report listens on pagehide;
          // dispatching it here runs the same handler the browser fires.
          window.dispatchEvent(new Event("pagehide"));
          return { trap, stranded };
        })()`);
        assert.equal(report.stranded, 3, "the leak export ran");
        assert.match(
          report.trap,
          /integer overflow at src\/app\.rho:\d+:\d+/,
          `the overflow prints 'integer overflow at …' in the page:\n${report.trap}`,
        );
        assert.match(report.trap, /at overflow \(src\/app\.rho:\d+:\d+\)/, "the shadow stack renders under the trap line");
        // The leak report's console lines, captured by the harness's
        // console-error listener (a clean heap prints nothing). The count
        // is the two-node cycle's leak face under the guarded inline enum
        // layout: exactly the two Node records hold each other past the
        // drops (the Some peers ride inline in the peer words, no heap
        // record of their own — the boxed repr's two boxes left the count).
        const leakLines = page.problems.filter((line) => line.includes("rho leak report"));
        assert.ok(
          leakLines.some((line) => /rho leak report: 2 live objects at page unload/.test(line)),
          `the leak report prints to the console on page unload:\n${leakLines.join("\n")}`,
        );
        assert.ok(
          leakLines.some((line) => /\d+ × type \d+ \(allocated at src\/app\.rho:\d+/.test(line)),
          `the rows locate the allocations against the source:\n${leakLines.join("\n")}`,
        );
      } finally {
        await closeBuild(loaded);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a debug build's trap inside main renders with its rho location — main rides the glue wrapper", { skip }, async () => {
    // The module's main entry is the glue's own method (validated, wrapped
    // in the debug carry's try/catch) — a trap in the program body renders
    // the located record, exactly like any other export's.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-maintrap-"));
    try {
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "app"\n\n[profiles.dev]\ndebug = true\n',
      );
      writeFileSync(
        join(dir, "app.rho"),
        [
          "fn main() -> i32 {",
          "  let big = 2147483647;",
          "  let mut s: i32 = 0;",
          "  s += big;",
          "  s += 1;",
          "  s",
          "}",
          "",
        ].join("\n"),
      );
      // The entry exposes main without running it: the trap is the test's
      // to call for, not the import's accident.
      writeFileSync(
        join(dir, "index.mjs"),
        [
          'import { main } from "./app.rho";',
          "export function runMain() {",
          "  return main();",
          "}",
          "",
        ].join("\n"),
      );
      const saved = process.env.NODE_ENV;
      process.env.NODE_ENV = "development";
      let outDir;
      try {
        outDir = await buildApp(dir, join(dir, "index.mjs"), {});
      } finally {
        if (saved === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = saved;
      }
      const loaded = await loadBuild(browser, outDir);
      try {
        const { page } = loaded;
        const report = await page.evaluate(`(async () => {
          let trap = "";
          try { await window.__mod.runMain(); } catch (err) { trap = String(err.message); }
          return { trap };
        })()`);
        assert.match(
          report.trap,
          /integer overflow at app\.rho:\d+:\d+/,
          `the trap in main renders with its rho location:\n${report.trap}`,
        );
      } finally {
        await closeBuild(loaded);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("@play-rho/vite-plugin in a browser: hot reload", () => {
  const executable = findBrowser();
  const skip = executable === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  /**
   * A dev-server app the test may edit: a fresh copy of the fixture with a
   * loader page, and a REAL vite dev server in a child process (HMR rides
   * the dev server's websocket, and a listening vite server keeps its own
   * event-loop reference alive past close — upstream behavior — so the
   * test process must never host one).
   */
  function devApp() {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-hmr-"));
    for (const name of readdirSync(FIXTURE)) {
      const file = join(FIXTURE, name);
      if (statSync(file).isFile() && (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json"))) {
        copyFileSync(file, join(dir, name));
      }
    }
    writeFileSync(
      join(dir, "index.html"),
      [
        "<!doctype html>",
        '<html><head><meta charset="utf-8"></head><body>',
        '<script type="module">',
        "  window.__hotEvents = [];",
        '  window.addEventListener("rho:hot", (event) => { window.__hotEvents.push(event.detail); });',
        '  fetch("/index.ts").then((r) => { window.__entryStatus = r.status; return import("/index.ts"); }).then(',
        '    (mod) => { window.__mod = mod; document.documentElement.dataset.ready = "true"; },',
        '    (error) => { window.__error = String(error?.stack ?? error); document.documentElement.dataset.ready = "true"; },',
        "  );",
        "</script>",
        "</body></html>",
        "",
      ].join("\n"),
    );
    const childLog = openSync(join(dir, "dev-server.log"), "w");
    const child = spawn(process.execPath, [join(PACKAGE, "test", "hmr-server-probe.mjs"), dir], {
      stdio: ["ignore", "pipe", childLog],
    });
    const url = new Promise((resolve, reject) => {
      let seen = "";
      const timer = setTimeout(() => reject(new Error(`the dev-server child announced no URL:\n${seen}`)), 60000);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        seen += chunk;
        const match = /^URL (\S+)$/m.exec(seen);
        if (match !== null) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`the dev-server child exited early (code ${code}):\n${seen}`));
      });
    });
    return { dir, child, url };
  }

  it("a .rho edit re-instantiates in place (the page never reloads) and announces the swap; a broken edit shows the overlay and declines", { skip }, async () => {
    const { dir, child, url: urlPromise } = devApp();
    const url = await urlPromise;
    let page;
    try {
      page = await browser.open({ url });
      try {
        await page.waitFor("window.__mod !== undefined || window.__error !== undefined", 30000);
      } catch (error) {
        const state = await page.evaluate(
          "fetch('/app.rho').then((r) => r.text()).then((t) => ({ app: t.slice(0, 400), coreImport: t.includes('core/builtins'), lines: t.split('\\n').filter((l) => l.startsWith('import ')).join(' | ') }))",
        ).catch((e) => `page gone: ${e}`);
        throw new Error(`the page never instantiated:\n${JSON.stringify(state).slice(0, 900)}`, { cause: error });
      }
      const failure = await page.evaluate(
        "(() => ({ error: window.__error ?? null, entryStatus: window.__entryStatus ?? null }))()",
      );
      assert.equal(
        failure.error,
        null,
        `the dev module failed to instantiate:\n${JSON.stringify(failure)}\n--- dev server log ---\n${readFileSync(join(dir, "dev-server.log"), "utf8")}`,
      );
      await page.waitFor("window.__mod !== undefined", 30000);

      // The page state a reload would lose: the sentinel must survive the
      // edit for the update to count as in-place.
      await page.evaluate('(() => { window.__sentinel = "alive"; return window.__mod.half(2.5); })()');

      // The edit: half's divisor moves. The held binding must answer the
      // FRESH instance without any reload, and the swap announces itself.
      const source = readFileSync(join(dir, "app.rho"), "utf8");
      writeFileSync(join(dir, "app.rho"), source.replace("n / 2.0", "n / 4.0"));
      await page.waitFor("window.__hotEvents.length >= 1", 30000);
      // The wrappers answer promises: the page read awaits the call, or the
      // object serializes the pending promise as {}.
      const after = await page.evaluate(
        '(async () => ({ half: await window.__mod.half(2.5), sentinel: window.__sentinel, hot: window.__hotEvents }))()',
      );
      assert.equal(after.half, 0.625, "the held binding dispatches to the fresh instance");
      assert.equal(after.sentinel, "alive", "the page never reloaded — the state survived the edit");
      assert.ok(
        after.hot[0].file.endsWith("app.rho"),
        `the swap announcement names the edited file: ${JSON.stringify(after.hot[0])}`,
      );

      // The broken edit: the compile refusal lands in vite's error overlay
      // (file and the compiler's words), and the update is declined — the
      // page keeps running the last good module.
      writeFileSync(join(dir, "app.rho"), source.replace("pub fn half(n: f64) -> f64 {", 'pub fn half(n: f64) -> f64 {\n  let x: i32 = "three";'));
      await page.waitFor('Boolean(document.querySelector("vite-error-overlay"))', 30000);
      const overlay = await page.evaluate(
        '(() => { const el = document.querySelector("vite-error-overlay"); return el ? el.shadowRoot.textContent : null; })()',
      );
      assert.ok(overlay.includes("does not compile"), `the overlay carries the refusal:\n${overlay}`);
      assert.ok(overlay.includes("app.rho"), "the overlay names the .rho file");
      await page.evaluate('(async () => ({ s: window.__sentinel, h: await window.__mod.half(2.5) }))()').then((still) => {
        assert.equal(still.s, "alive", "the declined update leaves the page running");
        assert.equal(still.h, 0.625, "the declined update leaves the last good module serving");
      });

      // The fix: the overlay clears and the update lands.
      writeFileSync(join(dir, "app.rho"), source);
      await page.waitFor('!document.querySelector("vite-error-overlay")', 30000);
      await page.waitFor("window.__hotEvents.length >= 2", 30000);
      const restored = await page.evaluate(
        '(async () => ({ half: await window.__mod.half(2.5), sentinel: window.__sentinel }))()',
      );
      assert.equal(restored.half, 1.25, "the restored source serves the original module");
      assert.equal(restored.sentinel, "alive", "the fix lands in place, still no reload");
    } finally {
      await page?.close().catch(() => undefined);
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const exited = new Promise((resolve2) => child.once("exit", resolve2));
        const guard = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5000);
        exited.then(() => {
          clearTimeout(guard);
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
