/**
 * The demo's Electron main process. It does exactly three things:
 *
 *   1. Serves the app's own files (renderer, the compiler bundle, the demo
 *      programs) over a privileged `rho-demo://` scheme — the same-origin
 *      trick that lets the page spawn a module Worker importing the compiler
 *      bundle, which `file://` forbids. No HTTP server runs. One synthetic
 *      route, `std-layer.json`, serves the canonical library sources read
 *      live from the repository's own trees (see canonicalStdLayer).
 *   2. Opens one window that loads the renderer. The renderer owns the
 *      compiler and the run worker (see src/renderer/app.ts); the main
 *      process touches none of that.
 *   3. In `--smoke` mode, drives the whole thing headless-ish: loads the
 *      window hidden, calls the page's `__rhoSmoke()` harness (which runs
 *      every built-in demo through the same path the Run button uses), prints
 *      the captured stdout and pin verdicts to this terminal, screenshots the
 *      window into `screenshot.png`, and exits 0 only when every demo pinned.
 *
 * `npx electron .`        the window, interactive
 * `npx electron . --smoke`  the pinned run, then exit
 */

import { app, BrowserWindow, Menu, protocol } from "electron";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const REPO = resolve(ROOT, "..", "..");
const STD_ROOT = join(REPO, "packages", "std", "src");
const LIBS_ROOT = join(REPO, "packages", "rho-libs");
const SMOKED = process.argv.includes("--smoke");

// Registered before app ready, as Electron requires: `standard` makes
// rho-demo://app/<path> parse like a http(s) URL (relative URLs, module
// workers), `secure` treats it as trustworthy, `supportFetchAPI` lets the
// page fetch its demo and library files.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "rho-demo",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".rho": "text/plain; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/**
 * The canonical library layer: every unit of the repository's own std/ tree
 * plus every @rho-libs package source, read LIVE from the checkout at first
 * request and served as one JSON document (`{ files: [{ path, source }] }`).
 * The demo carries no copy — the repo law is one canonical copy of every
 * package — so a window always compiles against the tree as it stands on
 * disk right now. Each source is keyed by the display path the compiler's
 * candidate law spells (`std/<stem>.rho`, a directory unit's
 * `std/<dir>/mod.rho`, an @rho-libs unit's `<pkg>/<module>/...`).
 *
 * Three things stay out, none of them units: the std tree's tests/
 * directory (the `rho test` drivers), the packages' node_modules links
 * (install artifacts), and every `*.test.rho` driver (a root a test run
 * compiles, never a unit an import merges).
 */
let stdLayerPromise;

/** Every .rho file under rootDir, as `{ path, source }` in walk order. */
async function collectRho(rootDir, keyOf, skipDir) {
  const files = [];
  const walk = async (rel) => {
    const entries = await readdir(join(rootDir, rel), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!skipDir(childRel)) await walk(childRel);
      } else if (entry.name.endsWith(".rho") && !entry.name.endsWith(".test.rho")) {
        files.push({ path: keyOf(childRel), source: await readFile(join(rootDir, childRel), "utf8") });
      }
    }
  };
  await walk("");
  return files;
}

/** The layer document, built once and memoized per launch. */
function canonicalStdLayer() {
  stdLayerPromise ??= (async () => {
    const stdFiles = await collectRho(STD_ROOT, (rel) => `std/${rel}`, (rel) => {
      const parts = rel.split("/");
      return parts.includes("node_modules") || (parts[0] === "tests" && parts.length === 1);
    });
    // Each @rho-libs package keeps its units under its own source root
    // (`src/`, the tree its rho.toml declares — the 139c package layout),
    // and the layer keys them by the display route an import spells,
    // `<pkg>/<module>/...`, joined past that source root — exactly the keys
    // the std side carries and the ones the compiler's candidate law probes
    // (`graphics/image` → `graphics/image/mod.rho`). Keying the raw walk of
    // rho-libs would spell every unit `graphics/src/image/...` and leave
    // every @rho-libs import unresolved.
    const libsFiles = [];
    for (const entry of await readdir(LIBS_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgSrc = join(LIBS_ROOT, entry.name, "src");
      if (!existsSync(pkgSrc)) continue;
      const pkg = entry.name;
      libsFiles.push(
        ...(await collectRho(pkgSrc, (rel) => `${pkg}/${rel}`, (rel) =>
          rel.split("/").includes("node_modules"),
        )),
      );
    }
    return { files: [...stdFiles, ...libsFiles] };
  })();
  return stdLayerPromise;
}

/** Map rho-demo://app/<path> onto files under this package's directory. */
function installProtocol() {
  protocol.handle("rho-demo", async (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") {
      return new Response(`no rho-demo host '${url.host}'`, { status: 404 });
    }
    // The one synthetic route: the canonical library layer, read live from
    // the repo's own trees. Everything below maps onto this package's
    // directory, under the same containment law as before.
    if (url.pathname === "/std-layer.json") {
      try {
        const layer = await canonicalStdLayer();
        return new Response(JSON.stringify(layer), {
          headers: { "content-type": MIME[".json"] },
        });
      } catch (error) {
        return new Response(
          `the canonical library trees under ${REPO} are unreadable: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { status: 500 },
        );
      }
    }
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const file = normalize(join(ROOT, rel));
    // The path must stay inside the package: a `..` walk-out is refused.
    if (!file.startsWith(ROOT + sep)) {
      return new Response("path escapes the demo package", { status: 403 });
    }
    try {
      const data = await readFile(file);
      return new Response(data, {
        headers: { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream" },
      });
    } catch {
      return new Response(`no file for ${url.pathname}`, { status: 404 });
    }
  });
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: "rho",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      // The Edit roles are what give the textarea its keyboard shortcuts
      // (copy/paste/undo) on macOS — a menu without them silences the keys.
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }],
    },
  ]);
}

function createWindow() {
  // `show: false` in smoke mode keeps the run invisible; the window still
  // paints (paintWhenInitiallyHidden is the default), so capturePage sees the
  // real UI. `backgroundThrottling: false` keeps the page's timers — the run
  // limit, the picture draw — honest while the window is hidden or unfocused.
  return new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 860,
    minHeight: 540,
    title: "rho — desktop demo",
    show: !SMOKED,
    backgroundColor: "#0f141a",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  installProtocol();
  Menu.setApplicationMenu(buildMenu());

  const win = createWindow();
  win.on("closed", () => {
    if (!SMOKED) win.destroy();
  });
  await win.loadURL(`rho-demo://app/renderer/index.html${SMOKED ? "?smoke=1" : ""}`);
  if (!SMOKED) {
    return;
  }

  // ---- the smoke run ----
  // The page's module scripts evaluate around the load event, so the harness
  // may not be registered the instant loadURL resolves. Poll briefly instead
  // of racing it; give up after ten seconds with a clear message.
  const readySignal = await win.webContents.executeJavaScript(
    `(async () => {
       for (let i = 0; i < 200; i++) {
         if (typeof window.__rhoSmoke === "function") return "ready";
         await new Promise((resolve) => setTimeout(resolve, 50));
       }
       return "timeout";
     })()`,
    true,
  );
  if (readySignal !== "ready") {
    console.error("smoke: the renderer never registered its __rhoSmoke harness");
    app.exit(1);
    return;
  }
  let outcome;
  try {
    outcome = await win.webContents.executeJavaScript("window.__rhoSmoke()", true);
  } catch (error) {
    console.error(`smoke: the renderer's harness failed: ${error instanceof Error ? error.message : String(error)}`);
    app.exit(1);
    return;
  }

  for (const line of outcome.lines) {
    console.log(line);
  }

  // Screenshot the (still rendered, still hidden) window. An empty capture
  // means the compositor never painted — show the window briefly and retry.
  let image = await win.webContents.capturePage();
  if (image.isEmpty()) {
    win.show();
    await delay(500);
    image = await win.webContents.capturePage();
  }
  const png = image.toPNG();
  const shotPath = join(ROOT, "screenshot.png");
  await writeFile(shotPath, png);
  const size = image.getSize();
  console.log(
    `smoke: screenshot written to demo/electron/screenshot.png (${size.width}x${size.height}, ${png.length} bytes)`,
  );
  console.log(outcome.allOk ? "smoke: ALL PINS OK — exit 0" : "smoke: PIN FAILURES — exit 1");
  app.exit(outcome.allOk ? 0 : 1);
});

// Standard Electron lifecycle: quit when the window closes (except on macOS,
// where the app stays under the dock menu and reopening recreates the window).
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow().show();
});
