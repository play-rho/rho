/**
 * Browser E2E for the source maps — the DevTools layer's Chrome-leg
 * acceptance, driven against a real headless Chrome over the DevTools
 * protocol:
 *
 * 1. A release-mode vite build of the trapping fixture (mode "release",
 *    so no debug carry rides the glue — the source-map translation is the
 *    trap path's only renderer), served over local HTTP.
 * 2. The DevTools frontend's own algorithm, over real HTTP: read the
 *    module's `sourceMappingURL` custom section off the fetched bytes,
 *    resolve the map at the URL the section names beside the module, and
 *    decode it.
 * 3. The breakpoint: a breakpoint asked for at a `.rho` line — the map's
 *    first mapping on that line, set through `Debugger.setBreakpointByUrl`
 *    on the module's script URL before the page loads it — hits when the
 *    export runs: the engine reports the parsed module as a
 *    `wasm://wasm/<hash>` script (its own URL for the bytes), the pending
 *    breakpoint resolves to the instruction boundary at or past the mapped
 *    offset, and the pause reports that offset — which resolves back
 *    through the map to the same `.rho` line.
 * 4. The release glue's trap path: the resumed run throws `RhoError`, and
 *    its stack carries the `.rho` frames — the trapping frame and the
 *    entry frame, each with its line:column — exactly the rendering the
 *    unit pins in Node, read out of the page the glue runs in.
 *
 * Like the rest of the browser legs: without a Chrome or Chromium on the
 * machine (RHO_BROWSER selects one) the test skips, visibly in the summary.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { rhoPlugin } from "../dist/index.js";
import { parseWasmSourceMap } from "@play-rho/runtime";
import { findBrowser, launchBrowser } from "../../site/test/browser.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE_TRAP = fileURLToPath(new URL("./fixture-trap", import.meta.url));

/** The trapping line the breakpoint pins: `boom(xs, 2)` in go, 0-based. */
const CALL_LINE = 10;

/**
 * Build the trapping fixture into a fresh temp dir, release mode (the
 * glue's trap path is the source map's alone).
 */
async function buildTrapApp() {
  const outDir = mkdtempSync(join(tmpdir(), "rho-vite-sm-browser-"));
  await build({
    root: FIXTURE_TRAP,
    logLevel: "silent",
    plugins: [rhoPlugin({ mode: "release" })],
    build: {
      outDir,
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: { input: join(FIXTURE_TRAP, "index.ts"), output: { entryFileNames: "[name].js" } },
    },
  });
  return outDir;
}

/** The emitted `app` wasm asset's file name in a build output. */
function wasmAssetName(outDir) {
  const assets = readdirSync(join(outDir, "assets"));
  const name = assets.find((file) => file.startsWith("app") && file.endsWith(".wasm"));
  assert.ok(name, `no app wasm asset in ${assets.join(", ")}`);
  return name;
}

/** The module's `sourceMappingURL` custom section, or undefined. */
function sourceMappingURLSection(wasm) {
  const readU32 = () => {
    let r = 0, s = 0;
    for (;;) {
      const b = wasm[i++];
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8; // past the magic and version
  while (i < wasm.length) {
    const id = wasm[i++];
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
    }
    i = end;
  }
  return undefined;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** Serve a build output on 127.0.0.1 with an ephemeral port; `{ origin, close }`. */
async function startStaticServer(root) {
  const { createServer } = await import("node:http");
  const { createReadStream, existsSync, statSync } = await import("node:fs");
  const { extname, normalize, sep } = await import("node:path");
  const resolveFile = (urlPath) => {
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
  };
  const server = createServer((request, response) => {
    const file = resolveFile(request.url ?? "/");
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

describe("@play-rho/vite-plugin: source maps in a browser (the DevTools layer)", () => {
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

  it(
    "a breakpoint set at a .rho line through the module's map pauses at the mapped offset, and the release glue's RhoError stack names the .rho frames",
    { skip, timeout: 120000 },
    async () => {
      const outDir = await buildTrapApp();
      const server = await startStaticServer(outDir);
      // The page stays a blank document: the Debugger attaches (and the
      // breakpoint goes pending) before the module loads, and the import
      // below is the evaluate that loads it.
      writeFileSync(join(outDir, "blank.html"), "<!doctype html><html><body></body></html>");
      const asset = wasmAssetName(outDir);
      try {
        // The DevTools frontend's first two steps, over real HTTP: fetch
        // the module, read its `sourceMappingURL` section, resolve the map
        // at the URL the section names (relative to the module's URL).
        const wasmBytes = readFileSync(join(outDir, "assets", asset));
        const sectionUrl = sourceMappingURLSection(new Uint8Array(wasmBytes));
        assert.ok(sectionUrl !== undefined, "the module carries the sourceMappingURL section");
        assert.equal(sectionUrl, "app.wasm.map", "the section names the map beside the module");
        const mapResponse = await fetch(`${server.origin}/assets/${sectionUrl}`);
        assert.equal(mapResponse.status, 200, "the map is served beside the module");
        const map = parseWasmSourceMap(await mapResponse.text());
        assert.ok(map.frames.length > 0, "the map decodes into the offset table");
        // The breakpoint a developer sets on the call line: the map's FIRST
        // mapping on that line — the site DevTools resolves the line to.
        const onCallLine = map.frames.filter((f) => f.line === CALL_LINE);
        assert.ok(onCallLine.length > 0, `the map carries mappings on source line ${CALL_LINE}`);
        const breakpointOffset = onCallLine[0].offset;

        // The page: the Debugger attaches before the module loads, and the
        // breakpoint is set by URL — pending until the wasm script parses.
        // The engine reports the parsed module as a `wasm://wasm/<hash>`
        // script (its own URL for the bytes; the http URL stays the
        // fetch's, never the script's), so the regex matches the protocol
        // spelling; the location is generated line 0 — the module is one
        // "line" — and the column the mapped offset.
        const page = await browser.open({ url: `${server.origin}/blank.html` });
        const paused = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("the breakpoint never paused the run")), 60000);
          page.on((message) => {
            if (message.method === "Debugger.paused") {
              clearTimeout(timer);
              resolve(message.params.callFrames);
            }
          });
        });
        await page.send("Debugger.enable");
        await page.send("Debugger.setBreakpointByUrl", {
          urlRegex: "^wasm://",
          lineNumber: 0,
          columnNumber: breakpointOffset,
        });
        // The import's promise settles without instantiating anything (the
        // lazy glue loads the wasm on the first wrapper used):
        // the runner is parked on window by the time this evaluate answers,
        // and the wasm compiles inside the trapping run's awaited wrapper.
        await page.evaluate("import('/index.js')");
        assert.equal(await page.evaluate("typeof window.__rhoRunTrap"), "function", "the runner parked at import");

        // The trapping run: the evaluate sits while the pause holds the
        // main thread, the pause reports the engine-resolved offset (the
        // instruction boundary at or past the mapped byte), and that
        // offset resolves back through the map to the line the breakpoint
        // asked for — the same translation the DevTools UI renders.
        const runPromise = page.send("Runtime.evaluate", {
          expression: "window.__rhoRunTrap()",
          returnByValue: true,
          // The helper is async (it has been since the trap fixture's
          // cutover): without this the reply carries the serialized
          // Promise ({}) instead of the settled "trapped", and the reply
          // would not order behind the resume.
          awaitPromise: true,
        });
        const frames = await paused;
        const top = frames[0];
        assert.ok(top, "the pause carries call frames");
        assert.match(top.functionName, /\$?go$/, "the pause is inside the exported function");
        assert.equal(top.location.lineNumber, 0, "the wasm script's one generated line");
        assert.ok(
          top.location.columnNumber >= breakpointOffset,
          `the pause sits at or past the offset the map resolved line ${CALL_LINE} to`,
        );
        const mappedBack = map.frames.filter((f) => f.offset <= top.location.columnNumber).at(-1);
        assert.ok(mappedBack !== undefined, "the pause's offset is covered by the map");
        assert.equal(mappedBack.line, CALL_LINE, "the pause's offset maps back to the breakpoint's own line");

        // Resume: the bounds trap fires, the release glue's rethrow carries
        // the translated stack, and the page records the caught error.
        await page.send("Debugger.resume");
        const ran = await runPromise;
        assert.equal(ran.result?.value, "trapped", "the export threw after the resume");
        const trap = JSON.parse(await page.evaluate("document.documentElement.dataset.trap"));
        assert.equal(trap.name, "RhoError", "the release glue rethrows the source map's error class");
        assert.match(trap.message, /index 3 out of bounds/, "the trap record's kind words");
        assert.match(trap.stack, /app\.rho:3:12/, "the trapping frame names the .rho line:col");
        assert.match(trap.stack, /app\.rho:11:3/, "the entry frame names the call's line:col");
        await page.close().catch(() => undefined);
      } finally {
        await server.close();
        rmSync(outDir, { recursive: true, force: true });
      }
    },
  );
});
