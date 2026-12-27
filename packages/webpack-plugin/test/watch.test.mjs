/**
 * Tests for @play-rho/webpack-plugin — the dev loop's watch law (the pins
 * `plugin.test.mjs`'s build-once cases do not cover):
 *
 * A real `compiler.watch()` session over the fixture copy: the first
 * compilation carries the fixture's values, then an edited `.rho` lands a
 * rebuild whose bundle reflects the edit — the loader's module is rebuilt
 * from the changed source, never served stale from the watch session's
 * module cache. The .rho file and the imported unit sit in webpack's
 * watch graph (`this.addDependency` — the loader's own registrations), so
 * the edit invalidates the module and the next compilation recompiles
 * through the loader with the compile cache's identity inputs changed.
 * (The first build can also invalidate itself once — its own `.d.ts`
 * writes land after webpack's snapshot — so the edit's values are waited
 * on in the bundle itself, not on a build count.)
 *
 * The leg stays near two seconds on the fixture (webpack's
 * aggregateTimeout debounce is 200ms); it waits on its own deadline and
 * names what it was waiting for when it fails. A webpack without
 * `compiler.watch` (pre-5) skips the file with that line.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import webpack from "webpack";
import { rhoWebpackPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = join(PACKAGE, "test", "fixture");

/** The API this file pins: webpack 5's watching compiler. */
const hasWatchApi = typeof webpack === "function";
const skipLine = hasWatchApi ? false : `webpack ${webpack.version ?? "(unknown)"} lacks the watch API (needs >= 5)`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("@play-rho/webpack-plugin: the dev loop", { skip: skipLine }, () => {
  it("a watch session's rebuild reflects a .rho edit", async () => {
    // A fixture copy per run: the loader writes `.d.ts` files and a
    // `.rho-cache/` beside the sources.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-watch-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        const file = join(FIXTURE, name);
        if (statSync(file).isFile() && !name.endsWith(".d.ts")) cpSync(file, join(dir, name));
      }
      const out = join(dir, "dist");
      const outfile = join(out, "app.mjs");

      const compiler = webpack({
        mode: "none",
        context: PACKAGE,
        entry: { main: join(dir, "app.mjs") },
        output: { path: out, filename: "app.mjs", module: true, library: { type: "module" } },
        experiments: { outputModule: true, topLevelAwait: true },
        plugins: [rhoWebpackPlugin()],
      });

      // Every compilation reports here; a failure rides `errors` and the
      // assertions read it per build.
      const builds = [];
      const watch = compiler.watch({}, (err, stats) => {
        const errors = err !== null ? [{ message: String(err) }] : (stats?.toJson({ errors: true }).errors ?? []);
        builds.push({ errors });
      });

      const readOut = () => {
        try {
          return readFileSync(outfile, "utf8");
        } catch {
          return "";
        }
      };

      /**
       * The settled bundle text — two identical reads a beat apart — or
       * a named timeout. A torn read of a write in flight must never be
       * the gate: a short first read would answer the rebuild poll with
       * the completed FIRST bundle, not a rebuild's.
       */
      const settledText = async (first, deadlineMs, what) => {
        const deadline = Date.now() + deadlineMs;
        for (;;) {
          const text = readOut();
          if (text.length > 0 && text !== first) {
            await sleep(100);
            if (text === readOut()) return text;
          }
          if (Date.now() > deadline) {
            throw new Error(`timed out after ${deadlineMs}ms waiting for ${what}`);
          }
          await sleep(25);
        }
      };

      const waitBuilds = async (n, what) => {
        const deadline = Date.now() + 8000;
        while (builds.length < n) {
          if (Date.now() > deadline) {
            throw new Error(`timed out after 8000ms waiting for ${what}`);
          }
          await sleep(25);
        }
      };

      try {
        // The first compilation: webpack fires the callback when it is
        // done, but the output file's flush is only known for sure on
        // disk — the settled bundle text is the gate.
        const firstText = await settledText(undefined, 8000, "the first watched compilation's bundle");
        await waitBuilds(1, "the first watched compilation's callback");
        assert.deepEqual(builds[0].errors, [], `the first compilation failed:\n${JSON.stringify(builds[0].errors)}`);
        const before = await import(`${pathToFileURL(outfile).href}?v=before`);
        assert.equal(before.results.doubled, 42, "the first compilation carries the fixture's twice(21)");
        assert.equal(before.results.status, 24);

        // The dev loop's event: the .rho edit. The watch graph holds the
        // file, so the module invalidates and a rebuild lands — the
        // bundle text moves (the compiled wasm rides the source as
        // base64, so the edit changes the artifact's bytes).
        const mathFile = join(dir, "math.rho");
        const source = readFileSync(mathFile, "utf8");
        assert.ok(source.includes("n * 2"), "the fixture carries the 'n * 2' spelling");
        writeFileSync(mathFile, source.replace("n * 2", "n * 3"));

        await settledText(firstText, 8000, "the watch rebuild's bundle (the .rho edit did not land a rebuild)");
        assert.ok(builds.length >= 2, `the session ran more than one compilation (ran ${builds.length})`);
        for (const [index, build] of builds.entries()) {
          assert.deepEqual(build.errors, [], `compilation ${index + 1} failed:\n${JSON.stringify(build.errors)}`);
        }
        const after = await import(`${pathToFileURL(outfile).href}?v=after`);
        assert.equal(after.results.doubled, 63, "twice(21) moves 42 -> 63 under the edited multiplier");
        assert.equal(after.results.status, 36, "main()'s twice(lib.answer()) moves 24 -> 36");
        assert.equal(after.results.hello, "rho:webpack", "the untouched functions keep their values");
      } finally {
        await new Promise((resolve) => watch.close(resolve));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a watch session's rebuild reflects a rho.toml edit", async () => {
    // `rho add`/`rho remove` edit rho.toml under a running bundler; the
    // manifest joins the watch graph (`this.addDependency` — the loader's
    // own registration), so the edit invalidates the module and the
    // rebuild compiles through the edited [build]. The observable is
    // debug = true: the debug carry's `__LOC(site)` shape is greppable in
    // the bundle, a release build's is not.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-watch-manifest-"));
    try {
      for (const name of readdirSync(FIXTURE)) {
        const file = join(FIXTURE, name);
        if (statSync(file).isFile() && !name.endsWith(".d.ts")) cpSync(file, join(dir, name));
      }
      // The project manifest sits there before the first build, so the
      // served module registers it as a dependency.
      writeFileSync(join(dir, "rho.toml"), ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      const out = join(dir, "dist");
      const outfile = join(out, "app.mjs");

      const compiler = webpack({
        mode: "none",
        context: PACKAGE,
        entry: { main: join(dir, "app.mjs") },
        output: { path: out, filename: "app.mjs", module: true, library: { type: "module" } },
        experiments: { outputModule: true, topLevelAwait: true },
        plugins: [rhoWebpackPlugin()],
      });

      const readOut = () => {
        try {
          return readFileSync(outfile, "utf8");
        } catch {
          return "";
        }
      };
      const settledText = async (first, deadlineMs, what) => {
        const deadline = Date.now() + deadlineMs;
        for (;;) {
          const text = readOut();
          if (text.length > 0 && text !== first) {
            await sleep(100);
            if (text === readOut()) return text;
          }
          if (Date.now() > deadline) {
            throw new Error(`timed out after ${deadlineMs}ms waiting for ${what}`);
          }
          await sleep(25);
        }
      };

      const watch = compiler.watch({}, () => {});
      try {
        const firstText = await settledText(undefined, 10000, "the first watched compilation's bundle");
        assert.ok(!firstText.includes("__LOC(site)"), "the first compilation is a release build (no debug carry)");

        writeFileSync(
          join(dir, "rho.toml"),
          ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build]", "  debug = true", "", ""].join("\n"),
        );
        const rebuilt = await settledText(firstText, 10000, "the rebuild's bundle (the rho.toml edit did not land a rebuild)");
        assert.ok(rebuilt.includes("__LOC(site)"), "the rebuild compiles through the edited [build] (the debug carry rides)");
        const after = await import(`${pathToFileURL(outfile).href}?v=manifest`);
        assert.equal(after.results.doubled, 42, "the untouched functions keep their values");
      } finally {
        await new Promise((resolve) => watch.close(resolve));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
