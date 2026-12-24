/**
 * The dev server's hot-update law, at the server level: a `.rho` edit (the
 * served root itself, or an imported unit through the reverse map) hands
 * vite the served roots' glue modules, a compile refusal rides vite's
 * overlay event — the .rho file, the 1-based line, the offending line's
 * text and the compiler's own words — and declines the update, and a fixed
 * source clears the overlay and lands. The browser leg (the in-place swap
 * the page's held bindings dispatch through, the writer that carries over,
 * the page that never reloads) is browser.test.mjs's; this file proves the
 * server half without one.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { rhoPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const FIXTURE = fileURLToPath(new URL("./fixture", import.meta.url));

describe("@play-rho/vite-plugin: handleHotUpdate", () => {
  it("a .rho edit returns its served roots, a refusal rides the overlay event and declines, a fix clears and lands", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-hmr-server-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        const file = join(FIXTURE, name);
        if (statSync(file).isFile() && (name.endsWith(".rho") || name.endsWith(".ts") || name.endsWith(".json"))) {
          cpSync(file, join(dir, name));
        }
      }
      const plugin = rhoPlugin({ externs: "./rho-env.ts" });
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [plugin],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        // Serving the fixture (the SSR runner, the in-process shape every
        // dev test here uses) registers the served root and the reverse
        // map (lib.rho -> the roots that pulled it in). The module graph
        // now holds the glue module a hot update would hand back.
        await server.ssrLoadModule("/index.ts");
        const appId = join(dir, "app.rho");
        assert.ok(server.moduleGraph.getModuleById(appId), "the served module sits in the graph");

        // The dev-server event channel, spied: the hook's overlay and
        // announcement payloads land here, in order.
        const sent = [];
        const originalSend = server.ws.send.bind(server.ws);
        server.ws.send = (payload) => {
          sent.push(payload);
          return originalSend(payload);
        };
        const hot = (file) =>
          plugin.handleHotUpdate({ file, server, timestamp: Date.now(), modules: [] });

        // Not ours: a .rho nothing served keeps vite's default law.
        assert.equal(hot(join(dir, "never-served.rho")), undefined);

        // The good edit: half's divisor moves — the hook hands back the
        // served root's glue module, clears any overlay, and announces the
        // swap on the event channel.
        const source = readFileSync(appId, "utf8");
        writeFileSync(appId, source.replace("n / 2.0", "n / 4.0"));
        sent.length = 0;
        const update = hot(appId);
        assert.ok(
          Array.isArray(update) && update.some((node) => node.id === appId),
          `the served root's module is handed back: ${JSON.stringify(update?.map((n) => n.id))}`,
        );
        assert.deepEqual(
          sent.map((m) => m.type),
          ["custom"],
          `rho:hot announces the swap (vite's own update message clears the refusal overlay): ${JSON.stringify(sent)}`,
        );
        assert.equal(sent[0].event, "rho:hot");

        // An imported unit's edit lands on its roots' glue modules, not on
        // the unit (which no served module is).
        sent.length = 0;
        const libUpdate = hot(join(dir, "lib.rho"));
        assert.ok(
          Array.isArray(libUpdate) && libUpdate.some((node) => node.id === appId),
          `the unit's edit returns its root: ${JSON.stringify(libUpdate?.map((n) => n.id))}`,
        );

        // The broken edit: the compile refusal rides the overlay event with
        // the .rho file, the 1-based line and the offending line's text,
        // and the update is declined — an empty answer, the graph
        // untouched, no reload and no announcement.
        writeFileSync(appId, source.replace("pub fn half(n: f64) -> f64 {", 'pub fn half(n: f64) -> f64 {\n  let x: i32 = "three";'));
        sent.length = 0;
        const declined = hot(appId);
        assert.deepEqual(declined, [], "the refused update is declined");
        const overlay = sent.find((m) => m.type === "error" && m.err !== null)?.err;
        assert.ok(overlay, `the refusal is on the overlay channel: ${JSON.stringify(sent)}`);
        assert.match(overlay.message, /does not compile/, "the compiler's own words ride the overlay");
        assert.match(overlay.message, /app\.rho:32:/, "the formatted message names the file and line:col");
        assert.equal(overlay.loc.file, appId, "the overlay's loc names the .rho file");
        assert.equal(overlay.loc.line, 32, "the overlay's loc points at the offending line");
        assert.match(overlay.frame, /let x: i32 = "three";/, "the overlay carries the offending line's text");
        assert.equal(sent.some((m) => m.type === "custom"), false, "no swap is announced for a declined update");
        assert.ok(server.moduleGraph.getModuleById(appId), "the declined update leaves the graph untouched");

        // The fix: the overlay clears and the update lands again.
        writeFileSync(appId, source);
        sent.length = 0;
        const restored = hot(appId);
        assert.ok(Array.isArray(restored) && restored.some((node) => node.id === appId), "the fix hands the module back");
        assert.deepEqual(
          sent.map((m) => m.type),
          ["custom"],
          "the fix announces the swap (the update clears the overlay)",
        );
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
