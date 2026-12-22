/**
 * The dev URL-asset probe: a child process (the parent test cannot host a
 * vite dev server — upstream vite keeps its own event-loop reference alive
 * past close once a served module's imports have been analyzed, and the
 * suite must exit on its own). Serves the plugin's middleware over a
 * test-owned HTTP server, transforms the fixture's .rho module for both
 * environments, fetches the named asset, and prints one JSON report.
 */

import { createServer as createViteServer } from "vite";
import { createServer as createHttpServer } from "node:http";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = join(PACKAGE, "test", "fixture");
const { rhoPlugin } = await import(join(PACKAGE, "dist", "index.js"));

const server = await createViteServer({
  root: FIXTURE,
  logLevel: "silent",
  plugins: [rhoPlugin({ externs: "./rho-env.ts" })],
  server: { middlewareMode: true },
});

const httpServer = createHttpServer((req, res) => server.middlewares.handle(req, res));
await new Promise((resolve) => {
  httpServer.once("error", (err) => {
    console.error(String(err));
    process.exit(1);
  });
  httpServer.listen(0, "127.0.0.1", resolve);
});
const port = httpServer.address().port;

try {
  const client = await server.transformRequest("/app.rho");
  const assetMatch = /"(\/@rho\/asset\/app-[0-9a-f]+\.wasm)"/.exec(client.code);
  let status = 0;
  let contentType = "";
  let wasmMagic = false;
  if (assetMatch !== null) {
    const response = await fetch(`http://127.0.0.1:${port}${assetMatch[1]}`);
    status = response.status;
    contentType = response.headers.get("content-type") ?? "";
    const bytes = Buffer.from(await response.arrayBuffer());
    wasmMagic = bytes.length > 4 && bytes.readUInt32LE(0) === 0x6d736100;
  }
  const ssr = await server.transformRequest("/app.rho", { ssr: true });
  // The map beside the wasm: the section's relative URL resolves against
  // the wasm's own URL — the middleware answers it as JSON.
  const mapResponse = await fetch(`http://127.0.0.1:${port}/@rho/asset/app.wasm.map`);
  const mapText = await mapResponse.text();
  let mapVersion = 0;
  let mapSourceNamed = false;
  let mapContentEmbedded = false;
  try {
    const map = JSON.parse(mapText);
    mapVersion = map.version;
    mapSourceNamed = Array.isArray(map.sources) && map.sources.some((s) => s.endsWith("app.rho"));
    mapContentEmbedded = Array.isArray(map.sourcesContent) && map.sourcesContent.some((c) => c.includes("pub fn twice"));
  } catch {
    // A non-JSON body reports as version 0.
  }
  process.stdout.write(
    `${JSON.stringify({
      atob: client.code.includes("atob"),
      fromBase64: client.code.includes("fromBase64"),
      assetUrl: assetMatch === null ? null : assetMatch[1],
      hotAccept: /import\.meta\.hot\.accept/.test(client.code),
      announcesHot: client.code.includes("rho:hot"),
      status,
      contentType,
      wasmMagic,
      ssrAtob: ssr.code.includes("atob"),
      mapStatus: mapResponse.status,
      mapContentType: mapResponse.headers.get("content-type") ?? "",
      mapVersion,
      mapSourceNamed,
      mapContentEmbedded,
    })}\n`,
  );
} finally {
  await new Promise((resolve) => httpServer.close(resolve));
  httpServer.closeAllConnections();
  await server.close().catch(() => undefined);
}
process.exit(0);
