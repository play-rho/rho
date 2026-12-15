#!/usr/bin/env node
/**
 * Static file server for the built website (`dist/`).
 *
 *   pnpm --filter @play-rho/site build
 *   pnpm --filter @play-rho/site preview [--port 4173]
 *
 * The site tests use the same server, so they exercise exactly what a
 * browser receives from GitHub Pages.
 */

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".rho": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/** Resolve a request path inside `root`, or `null` when it escapes or is missing. */
function resolveFile(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const base = root.endsWith(sep) ? root : root + sep;
  let file = join(root, normalize(decoded).replace(/^[/\\]+/, ""));
  if (existsSync(file) && statSync(file).isDirectory()) {
    file = join(file, "index.html");
  }
  const inside = file === root.slice(0, -1) || file.startsWith(base);
  return inside && existsSync(file) && statSync(file).isFile() ? file : null;
}

/**
 * Serve `root` on 127.0.0.1. `port` 0 picks a free port.
 * Resolves to `{ origin, close }`.
 */
export async function startStaticServer(root, port = 0) {
  const notFoundPage = join(root, "404.html");
  const server = createServer((request, response) => {
    const file = resolveFile(root, request.url ?? "/");
    if (file === null) {
      // GitHub Pages serves the site's own 404.html (with the 404 status)
      // for every address the tree does not have; the local preview and the
      // tests exercise exactly that behavior.
      if (existsSync(notFoundPage)) {
        response.writeHead(404, { "Content-Type": TYPES[".html"] });
        createReadStream(notFoundPage).pipe(response);
        return;
      }
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const portFlag = process.argv.indexOf("--port");
  const root = fileURLToPath(new URL("dist/", import.meta.url));
  if (!existsSync(join(root, "index.html"))) {
    console.error("dist/ is missing or incomplete: run `pnpm --filter @play-rho/site build` first.");
    process.exit(1);
  }
  const { origin } = await startStaticServer(
    root,
    portFlag === -1 ? 4173 : Number(process.argv[portFlag + 1]),
  );
  console.log(`rho website: ${origin}/  (Ctrl+C to stop)`);
}
