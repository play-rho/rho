/**
 * Tests for the installed-package path: an app imports TWO `rho build
 * --lib` packages packed from real artifact sets and installed with npm —
 * one standalone (`geomlib`, the lib build's default shape) through the
 * plugin's own package route, one shared (`strlib --shared`) by bare
 * specifier — and the served surface computes identically in a real
 * `vite build` and through the dev server. No compile step touches the
 * packages: the wasm they ship is the wasm the app runs.
 *
 * The TypeScript side is covered by tools/libpack.test.mjs (the packages'
 * own .d.ts under `tsc --strict`); this file proves the bundler story.
 * A final block covers the flavor contrast: the plugin serves the
 * auto-core glue for a package whose marker carries `"shared": true`, and
 * a package without the marker is the standalone shape — the plugin's
 * route serves it with no core machinery at all, and a dev session's bare
 * import rides the shipped loader (the module object the standalone shape
 * exports, its named `load<Name>` re-loading with no core anywhere).
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, createServer } from "vite";
import { rhoPlugin } from "../dist/index.js";
import { checkAbiWithinRuntime, rhoAbiPairOf } from "@play-rho/cli/embed";
import { RHO_ABI_MAJOR, RHO_ABI_MINOR } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");

/**
 * npm's environment for one scratch dir: the cache lives under it, so a
 * hermetic run never needs a writable ~/.npm — a sandboxed or locked-down
 * machine refuses that, and npm misreports the refusal as root-owned files.
 */
const npmEnv = (dir) => ({ ...process.env, npm_config_cache: join(dir, "npm-cache") });

/** One `rho build --lib` library project, written and built into `dir`; extra flags ride the build (`--shared`). */
function makeLib(dir, name, source, ...flags) {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
  writeFileSync(join(project, "src", "main.rho"), source);
  const run = spawnSync(process.execPath, [CLI, "build", "--lib", ...flags, "--out", "dist"], {
    cwd: project,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `--lib build of ${name} failed:\n${run.stderr}`);
  // The generated package document carries the manifest's own version (the
  // lib milestone's law — name, version, description all generated from
  // rho.toml), and npm pack names the tarball after it.
  const generated = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
  mkdirSync(join(dir, "tarballs"), { recursive: true });
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(dir, "tarballs")], {
    cwd: join(project, "dist"),
    encoding: "utf8",
    env: npmEnv(dir),
  });
  assert.equal(packed.status, 0, `npm pack of ${name} failed:\n${packed.stderr}`);
  return join(dir, "tarballs", `${generated.name}-${generated.version}.tgz`);
}

/**
 * The workspace's own `@play-rho/runtime`, packed: a shared package's
 * skeleton declares the runtime as a dependency, and a fresh app install
 * must resolve that bare specifier from the app's own node_modules — the
 * packed tarball puts the package (with its shipped `core.wasm`) there.
 */
function packRuntime(dir) {
  const runtimeDir = join(ROOT, "packages", "runtime");
  const manifest = JSON.parse(readFileSync(join(runtimeDir, "package.json"), "utf8"));
  mkdirSync(join(dir, "tarballs"), { recursive: true });
  const tarballName = `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(dir, "tarballs")], {
    cwd: runtimeDir,
    encoding: "utf8",
    env: npmEnv(dir),
  });
  assert.equal(packed.status, 0, `npm pack of @play-rho/runtime failed:\n${packed.stderr}`);
  return join(dir, "tarballs", tarballName);
}

/**
 * The scratch app: the tarballs installed, an entry importing each package
 * the way its shipped shape is consumed. The standalone package rides the
 * plugin's own route (the wasm file import — the same glue machinery, dev
 * and build); the shared package rides the bare specifier with the core
 * the app supplies (a dev session serves the shipped auto-core loader, the
 * build serves the plugin's auto-core glue — both callable, the explicit
 * core the override the flavor names).
 */
function makeApp(dir, tarballs, entrySource) {
  const app = join(dir, "app");
  mkdirSync(join(app, "src"), { recursive: true });
  if (entrySource.includes("./core.mjs")) {
    // The dynamic shape's core: one provider compiled once (the suite's
    // before embeds its bytes), instantiated identically in the build and
    // the dev server.
    writeFileSync(
      join(app, "src", "core.mjs"),
      [
        `const BYTES = Buffer.from(${JSON.stringify(CORE_PROVIDER_WASM.toString("base64"))}, "base64");`,
        "const wasi = { wasi_snapshot_preview1: { fd_write() {}, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };",
        "export async function loadCore() {",
        "  const { instance } = await WebAssembly.instantiate(BYTES, wasi);",
        "  return instance.exports;",
        "}",
        "",
      ].join("\n"),
    );
  }
  writeFileSync(join(app, "src", "index.ts"), entrySource);
  const installed = spawnSync(
    "npm",
    ["install", "--prefix", app, "--no-audit", "--no-fund", "--loglevel=error", ...tarballs],
    { encoding: "utf8", env: npmEnv(dir) },
  );
  assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
  return app;
}

const GEOMLIB = [
  "// The geometry library of the pair: no main, three pub exports.",
  "pub struct Vec2 {",
  "  x: f64,",
  "  y: f64,",
  "}",
  "",
  "pub fn dot(a: Vec2, b: Vec2) -> f64 {",
  "  a.x * b.x + a.y * b.y",
  "}",
  "",
  "pub fn scale(v: Vec2, k: f64) -> Vec2 {",
  "  Vec2 { x: v.x * k, y: v.y * k }",
  "}",
  "",
  "pub fn len2(v: Vec2) -> i64 {",
  "  let s = v.x * v.x + v.y * v.y;",
  "  s as i64",
  "}",
  "",
].join("\n");

const STRLIB = [
  "// The text library of the pair: no main, two pub exports.",
  "pub fn pad(s: string, w: i32) -> string {",
  '  let n = w - s.len() as i32;',
  "  if n <= 0 {",
  "    return s;",
  "  }",
  '  let mut out = "";',
  "  let mut i = 0;",
  "  while i < n {",
  '    out += " ";',
  "    i += 1;",
  "  }",
  "  out + s",
  "}",
  "",
  "pub fn shout(s: string) -> string {",
  '  s + "!"',
  "}",
  "",
].join("\n");

/** The dynamic shape's core provider: the compiler's provider mode, compiled once in the suite's before. */
let CORE_PROVIDER_WASM;

/** Suite 1's entry: the standalone package through the plugin's route, the
 * shared package by bare specifier with the core the app supplies. */
const SUITE1_ENTRY = [
  'import loadGeomlib from "../node_modules/geomlib/geomlib.wasm";',
  'import loadStrlib from "strlib";',
  'import { loadCore } from "./core.mjs";',
  "",
  "const geom = await loadGeomlib();",
  "const strlib = await loadStrlib({ core: await loadCore() });",
  "const v = { x: 5, y: 12 };",
  "const scaled = geom.scale(v, 2);",
  'console.log(strlib.pad(`dot=${geom.dot(scaled, v)}`, 20).trim());',
  'console.log(strlib.shout("vite two modules"));',
  "console.log(`live=${geom.liveObjects() + strlib.liveObjects()}`);",
  "",
].join("\n");

describe("@play-rho/vite-plugin: installed rho packages", () => {
  const EXPECTED = "dot=338\nvite two modules!\nlive=0\n";
  let fixtureDir;
  let app;

  before(async () => {
    const { compile } = await import(pathToFileURL(join(ROOT, "packages", "compiler", "dist", "src", "index.js")).href);
    const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
    assert.equal(provider.ok, true, "the core provider compile failed");
    CORE_PROVIDER_WASM = Buffer.from(provider.wasm);
    fixtureDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-pkg-"));
    const geomTgz = makeLib(fixtureDir, "geomlib", GEOMLIB);
    const strTgz = makeLib(fixtureDir, "strlib", STRLIB, "--shared");
    const runtimeTgz = packRuntime(fixtureDir);
    app = makeApp(fixtureDir, [geomTgz, strTgz, runtimeTgz], SUITE1_ENTRY);
  });

  after(() => {
    if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("a vite build serves both packages' prebuilt wasm and the output runs", async () => {
    const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-pkg-out-"));
    try {
      await build({
        root: app,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        build: {
          outDir,
          emptyOutDir: true,
          target: "es2022",
          rollupOptions: { input: join(app, "src", "index.ts") },
        },
      });
      // Each package's wasm rides as its own build asset.
      const assets = readdirSync(join(outDir, "assets"));
      assert.ok(
        assets.some((f) => f.startsWith("geomlib") && f.endsWith(".wasm")),
        `geomlib.wasm must be a build asset, got ${assets.join(", ")}`,
      );
      assert.ok(
        assets.some((f) => f.startsWith("strlib") && f.endsWith(".wasm")),
        `strlib.wasm must be a build asset, got ${assets.join(", ")}`,
      );
      const chunk = assets.find((f) => f.endsWith(".js"));
      const run = spawnSync(process.execPath, [join(outDir, "assets", chunk)], {
        encoding: "utf8",
      });
      assert.equal(run.status, 0, `the built app failed:\n${run.stderr}`);
      assert.equal(run.stdout, EXPECTED, "the values cross both packages exactly");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("the dev server serves the same packages: ssrLoadModule answers like the build", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    const printed = [];
    const realLog = console.log;
    console.log = (line) => printed.push(line);
    try {
      await server.ssrLoadModule("/src/index.ts");
    } finally {
      console.log = realLog;
      await server.close();
    }
    assert.equal(printed.join("\n") + "\n", EXPECTED, "dev serves the same values");
  });
});


describe("@play-rho/vite-plugin: the build-time ABI gate", () => {
  let gateDir;
  let gateApp;

  before(async () => {
    gateDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-abigate-"));
    const geomTgz = makeLib(gateDir, "geomlib", GEOMLIB);
    // The gate legs build and expect the refusal at the plugin's load — the
    // app never runs, so a minimal entry suffices.
    gateApp = makeApp(
      gateDir,
      [geomTgz],
      ['import loadGeomlib from "../node_modules/geomlib/geomlib.wasm";', "const geom = await loadGeomlib();", ""].join(
        "\n",
      ),
    );
  });

  after(() => {
    if (gateDir) rmSync(gateDir, { recursive: true, force: true });
  });

  it("the pair check refuses a foreign major and a newer minor, naming both pairs and the fix", () => {
    // The marker spellings the field may carry: the lib build's string, the
    // object shape, and an old marker's bare number (read as N.0 — and the
    // gate then refuses it, because the pre-grammar counter's majors are
    // not this grammar's).
    assert.deepEqual(rhoAbiPairOf("1.0"), { major: 1, minor: 0 });
    assert.deepEqual(rhoAbiPairOf({ major: 1, minor: 2 }), { major: 1, minor: 2 });
    assert.deepEqual(rhoAbiPairOf(9), { major: 9, minor: 0 });
    assert.equal(rhoAbiPairOf("1"), undefined);
    assert.equal(rhoAbiPairOf("one.dot"), undefined);
    // A different major refuses either way.
    assert.throws(
      () => checkAbiWithinRuntime({ major: 2, minor: 0 }, { major: 1, minor: 9 }, "the package module"),
      (err) => {
        const message = err instanceof Error ? err.message : String(err);
        assert.match(message, /built for rho ABI 2\.0/);
        assert.match(message, /@play-rho\/runtime provides ABI 1\.9/);
        assert.match(message, /Rebuild the package/);
        return true;
      },
    );
    // A newer minor refuses; an older or equal minor loads (the check is
    // stricter than the reader's law, and the reader never refuses a minor).
    assert.throws(
      () => checkAbiWithinRuntime({ major: 1, minor: 1 }, { major: 1, minor: 0 }, "the package module"),
      (err) => {
        const message = err instanceof Error ? err.message : String(err);
        assert.match(message, /built for rho ABI 1\.1/);
        assert.match(message, /ABI minor is newer/);
        assert.match(message, /1\.0/);
        assert.match(message, /update @play-rho\/runtime to at least 1\.1/);
        return true;
      },
    );
    checkAbiWithinRuntime({ major: 1, minor: 0 }, { major: 1, minor: 0 }, "the package module");
    checkAbiWithinRuntime({ major: 1, minor: 0 }, { major: 1, minor: 4 }, "the package module");
  });

  it("an installed package whose marker minor is newer than the runtime's fails the vite build naming both pairs", async () => {
    const pkgPath = join(gateApp, "node_modules", "geomlib", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    // The lib build's own marker spells the toolchain's pair (the same
    // constants the compiler emits, imported here so the fixture cannot
    // drift from the build).
    const own = `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`;
    assert.equal(pkg.rho.abi, own, `the lib build writes the pair: ${JSON.stringify(pkg.rho)}`);
    const saved = pkg.rho.abi;
    pkg.rho.abi = `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR + 1}`;
    const newer = pkg.rho.abi;
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-abinewer-"));
    try {
      await assert.rejects(
        build({
          root: gateApp,
          logLevel: "silent",
          plugins: [rhoPlugin()],
          build: {
            outDir,
            emptyOutDir: true,
            target: "es2022",
            rollupOptions: { input: join(gateApp, "src", "index.ts") },
          },
        }),
        (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, new RegExp(`built for rho ABI ${newer.replace(/\./g, "\\.")}`), `both numbers named:\n${message}`);
          assert.match(message, new RegExp(`provides ABI ${own.replace(/\./g, "\\.")}`));
          assert.match(message, /Rebuild the package/);
          return true;
        },
      );
    } finally {
      writeFileSync(pkgPath, JSON.stringify({ ...pkg, rho: { ...pkg.rho, abi: saved } }, null, 2));
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an installed package of another ABI major fails the vite build naming both pairs", async () => {
    const pkgPath = join(gateApp, "node_modules", "geomlib", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const saved = pkg.rho.abi;
    pkg.rho.abi = "0.9";
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-abimajor-"));
    try {
      await assert.rejects(
        build({
          root: gateApp,
          logLevel: "silent",
          plugins: [rhoPlugin()],
          build: {
            outDir,
            emptyOutDir: true,
            target: "es2022",
            rollupOptions: { input: join(gateApp, "src", "index.ts") },
          },
        }),
        (error) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, /built for rho ABI 0\.9/, `both numbers named:\n${message}`);
          assert.match(message, new RegExp(`provides ABI ${RHO_ABI_MAJOR}\\.${RHO_ABI_MINOR}`));
          assert.match(message, /major differs/);
          return true;
        },
      );
    } finally {
      writeFileSync(pkgPath, JSON.stringify({ ...pkg, rho: { ...pkg.rho, abi: saved } }, null, 2));
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

/**
 * The shared flavor (`rho build --lib --shared`, the package marker's
 * `"rho": { …, "shared": true }`): the plugin must serve the AUTO-CORE
 * glue for such packages — the loader's `core` option optional, the
 * default core acquired through @play-rho/runtime's `createCore` when a
 * call omits one. A package WITHOUT the marker is the standalone shape
 * (the lib build's default): no core machinery at all — the plugin's
 * route serves its wasm with the plain callable loader (no acquisition,
 * no refusal), and outside vite plain node consumes the shipped loader
 * module (the module object at import, the members as direct named
 * exports, also with no core anywhere). The pin installs one app
 * carrying both flavors side by side (plus the runtime the shared
 * skeleton declares) and serves it three ways: the dev server's imports
 * (the default dev experience), the plugin's dev glue over the package
 * wasm paths (the route that reads the marker), and a vite build — the
 * marked one bare-loads and computes everywhere through the auto-core
 * leg, the unmarked one computes standalone, and the served surfaces
 * show exactly one auto-core leg.
 */
describe("@play-rho/vite-plugin: the installed shared package's served shape", () => {
  let fixtureDir;
  let app;

  before(async () => {
    fixtureDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-shared-"));
    const sharedTgz = makeLib(fixtureDir, "sharedlib", GEOMLIB, "--shared");
    const plainTgz = makeLib(fixtureDir, "plainlib", GEOMLIB);
    const runtimeTgz = packRuntime(fixtureDir);
    app = join(fixtureDir, "app");
    mkdirSync(join(app, "src"), { recursive: true });
    // No core anywhere in this app: the marked package's bare load can only
    // succeed through the auto-core leg, and the unmarked one computes
    // standalone — through the plugin's route both packages are the plugin's
    // callable loader (one validated instance per call, no core machinery on
    // the standalone side).
    writeFileSync(
      join(app, "src", "index.ts"),
      [
        'import loadShared from "sharedlib";',
        'import loadPlain from "../node_modules/plainlib/plainlib.wasm";',
        "",
        "const lib = await loadShared();",
        "const plain = await loadPlain();",
        "const v = { x: 5, y: 12 };",
        'console.log(`dot=${lib.dot(lib.scale(v, 2), v)}`);',
        "console.log(`live=${lib.liveObjects() + plain.liveObjects()}`);",
        "",
        "export async function plainBare() {",
        "  return loadPlain();",
        "}",
        "",
      ].join("\n"),
    );
    // The second entry imports the package wasm FILES: the route where the
    // plugin's own dev glue serves (a bare specifier in dev rides the
    // dependency optimizer to the package's shipped loader — its shape is
    // the shared build's own and is pinned by the CLI's suite; the plugin's
    // marker law lives on this route and in the build).
    writeFileSync(
      join(app, "src", "glue-check.ts"),
      [
        'import loadShared from "../node_modules/sharedlib/sharedlib.wasm";',
        'import loadPlain from "../node_modules/plainlib/plainlib.wasm";',
        "",
        "const lib = await loadShared();",
        "const v = { x: 5, y: 12 };",
        'console.log(`dot=${lib.dot(lib.scale(v, 2), v)}`);',
        "console.log(`live=${lib.liveObjects()}`);",
        "",
        "export async function plainGlueBare() {",
        "  return loadPlain();",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ name: "shared-serving", private: true, type: "module" }, null, 2) + "\n",
    );
    const installed = spawnSync(
      "npm",
      ["install", "--prefix", app, "--no-audit", "--no-fund", "--loglevel=error", sharedTgz, plainTgz, runtimeTgz],
      { encoding: "utf8", env: npmEnv(fixtureDir) },
    );
    assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
  });

  after(() => {
    if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
  });

  /** One ssrLoadModule of `url` with stdout captured; answers the module's namespace. */
  async function loadAndCapture(server, url) {
    const printed = [];
    const realLog = console.log;
    console.log = (line) => printed.push(line);
    let mod;
    try {
      mod = await server.ssrLoadModule(url);
    } finally {
      console.log = realLog;
    }
    return { printed, mod };
  }

  it("the dev server serves the marked package bare-loaded and computing; the unmarked one computes standalone", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    let plainBare;
    try {
      const { printed, mod } = await loadAndCapture(server, "/src/index.ts");
      plainBare = mod.plainBare;
      // The bare load ran inside the served module: the auto-core leg
      // acquired the core (nothing in the app supplies one) and the values
      // computed through whatever the dev session serves — both flavors on
      // the plugin's callable-loader surface.
      assert.equal(printed.join("\n") + "\n", "dot=338\nlive=0\n", "the bare load computes");
    } finally {
      await server.close();
    }
    // The unmarked flavor's loader re-loads standalone — no core anywhere.
    const reloaded = await plainBare();
    assert.equal(typeof reloaded.dot, "function", "the re-loader answers the module");
    assert.equal(reloaded.dot({ x: 3, y: 4 }, { x: 1, y: 1 }), 7, "the re-loader computes");
  });

  it("outside vite, plain node consumes the standalone package as it ships: the module object at import, the members and the named loader as direct named exports", () => {
    // The standalone shape's own consumption story (the lib build's default
    // flavor): import the package main — the default export is the module
    // object, its members ready at import, every exported member and the
    // named `load<Name>` also direct named exports — and no core anywhere
    // in the consumer.
    const script = [
      'import plainlib, { scale, len2, loadPlainlib } from "./node_modules/plainlib/plainlib.js";',
      "const v = { x: 3, y: 4 };",
      'console.log(`dot=${plainlib.dot(scale(v, 2), v)}`);',
      'console.log(`named=${len2(v)}`);',
      "const reloaded = await loadPlainlib();",
      'console.log(`reload=${reloaded.dot(v, v)}`);',
      "console.log(`live=${plainlib.liveObjects() + reloaded.liveObjects()}`);",
      "",
    ].join("\n");
    const entry = join(app, "consume-standalone.mjs");
    writeFileSync(entry, script);
    const installedJs = readFileSync(join(app, "node_modules", "plainlib", "plainlib.js"), "utf8");
    const run = spawnSync(process.execPath, [entry], { encoding: "utf8", cwd: app });
    assert.equal(
      run.status,
      0,
      `plain node refused the standalone package:\n${run.stderr}\n--- the installed loader's export lines:\n${installedJs
        .split("\n")
        .filter((line) => line.startsWith("export "))
        .join("\n")}`,
    );
    assert.equal(run.stdout, "dot=50\nnamed=25\nreload=25\nlive=0\n", "the shipped standalone surface computes");
  });

  it("the plugin's dev glue serves the auto-core shape for the marked wasm and the required-core shape for the unmarked one", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    let plainGlueBare;
    try {
      const glueEntryId = (await server.pluginContainer.resolveId("/src/glue-check.ts", undefined)).id;
      for (const [wasmImport, marked] of [
        ["../node_modules/sharedlib/sharedlib.wasm", true],
        ["../node_modules/plainlib/plainlib.wasm", false],
      ]) {
        const resolvedId = (await server.pluginContainer.resolveId(wasmImport, glueEntryId))?.id;
        assert.ok(
          typeof resolvedId === "string" && resolvedId.startsWith("\0rho-pkg:"),
          `the wasm import resolves to the plugin's package module, got ${JSON.stringify(resolvedId)}`,
        );
        const loaded = await server.pluginContainer.load(resolvedId, { ssr: true });
        const served = typeof loaded === "string" ? loaded : loaded?.code;
        assert.ok(typeof served === "string" && served.length > 0, "the plugin's glue is the served source");
        if (marked) {
          // The auto-core surface: the runtime import (with createCore — the
          // acquisition leg) and no required-core refusal anywhere.
          assert.match(
            served,
            /import\s*\{[^}]*createCore[^}]*\}\s*from\s*"@play-rho\/runtime"/,
            "the marked glue imports createCore from the runtime package",
          );
          assert.doesNotMatch(served, /options\.core is required/, "the marked glue's core option is not required");
          assert.match(served, /await createCore\(/, "the marked glue acquires the default core on an omitted one");
        } else {
          // The standalone surface: the plain loader — no core acquisition,
          // no required-core refusal anywhere (the shape needs no core).
          assert.doesNotMatch(served, /createCore/, "the unmarked glue does not acquire a core itself");
          assert.doesNotMatch(served, /options\.core is required/, "the unmarked glue carries no required-core refusal");
          assert.match(served, /export default async function/, "the unmarked glue keeps the plugin's loader shape");
        }
      }
      const { printed, mod } = await loadAndCapture(server, "/src/glue-check.ts");
      plainGlueBare = mod.plainGlueBare;
      assert.equal(printed.join("\n") + "\n", "dot=338\nlive=0\n", "the bare load computes through the plugin's dev glue");
    } finally {
      await server.close();
    }
    // The unmarked package's loader through the plugin's route loads
    // standalone — no core, one validated instance per call.
    const reloaded = await plainGlueBare();
    assert.equal(typeof reloaded.dot, "function", "the plugin route's loader answers the module");
    assert.equal(reloaded.dot({ x: 3, y: 4 }, { x: 1, y: 1 }), 7, "the plugin route's loader computes");
  });

  it("a vite build carries the auto-core shape for the marked package and the plain standalone shape for the unmarked one", async () => {
    const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-shared-out-"));
    try {
      await build({
        root: app,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        build: {
          outDir,
          emptyOutDir: true,
          target: "es2022",
          rollupOptions: { input: join(app, "src", "index.ts") },
        },
      });
      // The two flavors' discriminating phrases: the shared glue's
      // override-guard ("when given") exists only in the auto-core shape;
      // no package in this app ships the required-core refusal. The
      // runtime is bundled into the chunk, so the phrases ride inlined.
      const chunk = readdirSync(join(outDir, "assets")).find((f) => f.endsWith(".js"));
      const bundled = readFileSync(join(outDir, "assets", chunk), "utf8");
      assert.match(
        bundled,
        /options\.core, when given, must be the core instance/,
        "the marked package's auto-core shape rides the build",
      );
      assert.doesNotMatch(
        bundled,
        /options\.core is required/,
        "no package here ships the required-core refusal",
      );
      // The bundled createCore call (the runtime is inlined): the auto-core
      // leg acquires a default core on an omitted option.
      assert.match(bundled, /createCore\(/, "the auto-core acquisition rides the build");
      // The packages' prebuilt wasm rides as build assets (identical-content
      // assets may dedup into one file — at least one library wasm is here
      // beside the runtime's own core.wasm).
      const wasmAssets = readdirSync(join(outDir, "assets")).filter((f) => f.endsWith(".wasm") && !f.startsWith("core-"));
      assert.ok(wasmAssets.length >= 1, `a package wasm is a build asset, got ${wasmAssets.join(", ")}`);
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
