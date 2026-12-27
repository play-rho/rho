/**
 * Tests for @play-rho/esbuild-plugin — the dev loop's rebuild law (the
 * pins `plugin.test.mjs`'s build-once cases do not cover):
 *
 * 1. A real `esbuild.context` + `ctx.watch()` session over the fixture
 *    copy: an edited `.rho` lands a watch rebuild whose bundle reflects
 *    the edit — the moved values are read back from the rebuilt module.
 *    (esbuild 0.17+'s context API resolves `watch()` before the first
 *    build flushes and carries no rebuild callback, so the session is
 *    observed the way a dev loop's browser is: the bundle on disk is
 *    polled until it moves.)
 * 2. The rebuild API over the same shape (`ctx.rebuild()`): the second
 *    incremental build of an edited `.rho` reflects the edit — the
 *    deterministic half of the same law, with the plugin's per-file
 *    incremental-lowering cache held across the rebuilds (the same cache
 *    a watch session holds).
 *
 * Both legs stay near a second on the fixture; each waits on its own
 * deadline and names what it was waiting for when it fails. A bundler
 * without the context API (< 0.17) skips the file with that line.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { rhoEsbuildPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = join(PACKAGE, "test", "fixture");

/** The API this file pins: the context API (0.17+) carries watch and rebuild. */
const hasContextApi = typeof esbuild.context === "function";
const skipLine = hasContextApi ? false : `esbuild ${esbuild.version} lacks the context API (needs >= 0.17)`;

/** A fixture copy per test: the plugin writes `.d.ts` files and a `.rho-cache/` beside the sources. */
function copyFixture(name) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, `rho-esbuild-watch-${name}-`));
  for (const file of readdirSync(FIXTURE)) {
    const from = join(FIXTURE, file);
    if (statSync(from).isFile() && !file.endsWith(".d.ts")) cpSync(from, join(dir, file));
  }
  return dir;
}

/** The context every leg builds with: the fixture copy's app, bundled to its own out/. */
function contextFor(dir) {
  return esbuild.context({
    absWorkingDir: dir,
    entryPoints: [join(dir, "app.mjs")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: join(dir, "out", "app.js"),
    logLevel: "silent",
    plugins: [rhoEsbuildPlugin()],
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The settled bundle text — two identical reads a beat apart — or a named
 * timeout. A torn read of a write in flight must never be the gate: a
 * short first read would answer the rebuild poll with the completed FIRST
 * bundle, not a rebuild's. `changedFrom` accepts the first text to exclude
 * (undefined accepts any non-empty text).
 */
async function settledText(read, changedFrom, deadlineMs, what) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const text = read();
    if (text.length > 0 && text !== changedFrom) {
      await sleep(100);
      if (text === read()) return text;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${deadlineMs}ms waiting for ${what}`);
    }
    await sleep(25);
  }
}

/** Edit the fixture's `twice` multiplier: `n * from` becomes `n * to`. */
function editTwice(dir, from, to) {
  const file = join(dir, "math.rho");
  const source = readFileSync(file, "utf8");
  assert.ok(source.includes(`n * ${from}`), `the fixture carries the 'n * ${from}' spelling`);
  writeFileSync(file, source.replace(`n * ${from}`, `n * ${to}`));
}

/** The rebuilt module's contract: doubled is twice(21), status is main() = twice(lib.answer()). */
async function importResults(outfile, tag) {
  const mod = await import(`${pathToFileURL(outfile).href}?v=${tag}`);
  return mod.results;
}

describe("@play-rho/esbuild-plugin: the dev loop", { skip: skipLine }, () => {
  it("a watch session's rebuild reflects a .rho edit", async () => {
    const dir = copyFixture("session");
    try {
      const outfile = join(dir, "out", "app.js");
      const readOut = () => (existsSync(outfile) ? readFileSync(outfile, "utf8") : "");
      const ctx = await contextFor(dir);
      try {
        await ctx.watch();
        // The first build flushes asynchronously after watch() resolves —
        // the session start is not the build. Wait for the settled bundle.
        const firstText = await settledText(readOut, undefined, 8000, "the first watched build's bundle");
        const before = await importResults(outfile, "before");
        assert.equal(before.doubled, 42, "the first build carries the fixture's twice(21)");

        // The dev loop's event: the .rho edit. The watcher must land a
        // rebuild — the bundle text on disk moves — and the moved values
        // read back from the rebuilt module.
        editTwice(dir, 2, 3);
        await settledText(readOut, firstText, 6000, "the watch rebuild's bundle (the .rho edit did not land a rebuild)");
        const after = await importResults(outfile, "after");
        assert.equal(after.doubled, 63, "twice(21) moves 42 -> 63 under the edited multiplier");
        assert.equal(after.status, 36, "main()'s twice(lib.answer()) moves 24 -> 36");
        assert.equal(after.hello, "rho:esbuild", "the untouched functions keep their values");
      } finally {
        await ctx.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the rebuild API's second build reflects the edit", async () => {
    const dir = copyFixture("rebuild");
    try {
      const outfile = join(dir, "out", "app.js");
      const ctx = await contextFor(dir);
      try {
        await ctx.rebuild();
        const before = await importResults(outfile, "r1");
        assert.equal(before.doubled, 42);
        assert.equal(before.status, 24);

        editTwice(dir, 2, 3);
        await ctx.rebuild();
        const after = await importResults(outfile, "r2");
        assert.equal(after.doubled, 63, "twice(21) moves 42 -> 63 under the edited multiplier");
        assert.equal(after.status, 36, "main()'s twice(lib.answer()) moves 24 -> 36");
        assert.equal(after.hello, "rho:esbuild", "the untouched functions keep their values");
      } finally {
        await ctx.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a rho.toml edit lands a watch rebuild — the manifest joins the watch graph", async () => {
    // `rho add`/`rho remove` edit rho.toml under a running bundler; the
    // manifest rides the plugin's watchFiles (rho.toml is not on esbuild's
    // module graph — the compile reads it beside the sources), so the edit
    // invalidates the module and the rebuild compiles through the edited
    // [build]. The observable is debug = true: the debug carry's
    // `__LOC(site)` shape is greppable in the bundle, a release build's is
    // not.
    const dir = copyFixture("manifest");
    try {
      // The project manifest sits there before the first build, so the
      // served module records it as a watched file.
      writeFileSync(join(dir, "rho.toml"), ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      const outfile = join(dir, "out", "app.js");
      const readOut = () => (existsSync(outfile) ? readFileSync(outfile, "utf8") : "");
      const ctx = await contextFor(dir);
      try {
        await ctx.watch();
        const firstText = await settledText(readOut, undefined, 8000, "the first watched build's bundle");
        assert.ok(!firstText.includes("__LOC(site)"), "the first build is a release build (no debug carry)");

        writeFileSync(
          join(dir, "rho.toml"),
          ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[build]", "  debug = true", "", ""].join("\n"),
        );
        const rebuilt = await settledText(readOut, firstText, 8000, "the watch rebuild's bundle (the rho.toml edit did not land a rebuild)");
        assert.ok(rebuilt.includes("__LOC(site)"), "the rebuild compiles through the edited [build] (the debug carry rides)");
        const after = await importResults(outfile, "manifest");
        assert.equal(after.doubled, 42, "the untouched functions keep their values");
      } finally {
        await ctx.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
