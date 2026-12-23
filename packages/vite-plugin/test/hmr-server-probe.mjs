/**
 * The HMR dev-server probe: a child process hosting a REAL vite dev
 * server (HMR needs its websocket, and a listening vite server keeps its
 * own event-loop reference alive past close — upstream behavior — so it
 * cannot live inside the test process). Prints `URL <origin>` on stdout
 * and stays alive until the parent kills it.
 *
 * Environment:
 *   HMR_PROBE_LOGLEVEL — vite's logLevel (default silent).
 *   HMR_PROBE_DUMP     — a file every served module's first 2000 bytes are
 *                        appended to (a transform hook), so a failing page
 *                        can be read against what the plugin answered.
 *
 * Usage: node hmr-server-probe.mjs <app-dir>
 */

import { appendFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { rhoPlugin } from "../dist/index.js";

// Two levels up from this file's directory: test/ -> @play-rho/vite-plugin
// -> packages/, where the runtime's dist lives beside it. The alias must
// land on the real file — a wrong depth resolves to nothing and vite
// answers "Failed to resolve import \"@play-rho/runtime\"" on every
// served .rho module, the page's import dying with it (URL resolution
// drops the file name first, so the one-dot-too-many spelling climbed
// past packages/ to a path no runtime ever occupied).
const RUNTIME_DIST = fileURLToPath(new URL("../../runtime/dist/index.js", import.meta.url));

const root = process.argv[2];
if (root === undefined) {
  console.error("usage: node hmr-server-probe.mjs <app-dir>");
  process.exit(1);
}

const dumpPath = process.env.HMR_PROBE_DUMP;
const dumpHook = dumpPath === undefined
  ? []
  : [{
      name: "hmr-probe-dump",
      enforce: "post",
      transform(code, id) {
        appendFileSync(dumpPath, `=== ${id} ===\n${code.slice(0, 400000)}\n`);
        return null;
      },
    }];

const server = await createServer({
  root,
  logLevel: process.env.HMR_PROBE_LOGLEVEL ?? "silent",
  plugins: [rhoPlugin({ externs: "./rho-env.ts" }), ...dumpHook],
  optimizeDeps: { noDiscovery: true },
  // The runtime resolves directly from its workspace dist: a bare import
  // discovered while transforming makes vite prebundle it and RELOAD the
  // page — exactly what an HMR test must not race.
  resolve: {
    alias: [{ find: "@play-rho/runtime", replacement: RUNTIME_DIST }],
  },
  // A free port found by the OS: 5173 is every vite process's default,
  // and another suite's dev server must not decide this one's success
  // (vite spells port 0 as its own default, so the OS answers here).
  server: { host: "127.0.0.1", port: await freePort() },
});

await server.listen();
const url = server.resolvedUrls?.local?.[0];
if (url === undefined) {
  console.error("the dev server announced no URL");
  process.exit(1);
}
process.stdout.write(`URL ${url}\n`);

const shutdown = () => {
  server.close().catch(() => undefined);
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
// Stay alive for the parent.
setInterval(() => undefined, 30000);

/** A port the OS answers free right now. */
async function freePort() {
  const probe = createHttpServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
