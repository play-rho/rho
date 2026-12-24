/**
 * Tests for the installed-package path: an app imports TWO `rho build
 * --lib` packages packed from real artifact sets and installed with npm —
 * one standalone (`geomlib`, the lib build's default shape) and one shared
 * (`strlib --shared`) — both by bare specifier, and the served surface
 * computes identically in a real `vite build` and through the dev server.
 * No compile step touches the packages: the wasm they ship is the wasm the
 * app runs.
 *
 * The TypeScript side is covered by tools/libpack.test.mjs (the packages'
 * own .d.ts under `tsc --strict`); this file proves the bundler story.
 *
 * The shape law, per flavor: a STANDALONE package is served as the module
 * object its shipped entry answers — the object at the default export, one
 * direct named export per module member, the named `load<Name>` beside
 * them — and a SHARED package is served as its callable loader. Dev
 * answers the shipped entry itself (the dependency optimizer in the
 * client, SSR externalization in Node), so the pins hold the build's
 * served shape to exactly what dev already answered: the same shapes
 * table asserted through a dev session and through a build.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
 * by bare specifier, and the dynamic shape's core provider inlined as
 * bytes (the suite's before embeds them). The STANDALONE package's
 * consumed surface is its shipped shape — the module object at the
 * default export, `scale` a direct named export, the named
 * `loadGeomlib` re-loading a fresh instance — and the SHARED package's is
 * its callable loader with the explicit core override.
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

/** Suite 1's entry: both packages by bare specifier, each consumed the way
 * its shipped shape is consumed — the standalone one as the module object
 * (its members direct named exports, its named loader re-loading), the
 * shared one through its callable loader with the explicit core. */
const SUITE1_ENTRY = [
  'import geomlib, { scale, loadGeomlib } from "geomlib";',
  'import loadStrlib from "strlib";',
  'import { loadCore } from "./core.mjs";',
  "",
  "const strlib = await loadStrlib({ core: await loadCore() });",
  "const v = { x: 5, y: 12 };",
  "const scaled = geomlib.scale(v, 2);",
  'console.log(strlib.pad(`dot=${geomlib.dot(scaled, v)}`, 20).trim());',
  'console.log(strlib.shout("vite two modules"));',
  "console.log(`live=${geomlib.liveObjects() + strlib.liveObjects()}`);",
  "console.log(`geom=${typeof geomlib}:${typeof scale}:${typeof geomlib.len2}`);",
  "const fresh = await loadGeomlib();",
  "console.log(`reload=${fresh.len2({ x: 3, y: 4 })}`);",
  "",
].join("\n");

describe("@play-rho/vite-plugin: installed rho packages", () => {
  const EXPECTED = "dot=338\nvite two modules!\nlive=0\ngeom=object:function:function\nreload=25\n";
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
 * The served-shape law, both flavors on every route a bare import
 * actually answers. The pin installs one app carrying a standalone
 * package (`plainlib`, the lib build's default) and a shared one
 * (`sharedlib`, the `--shared` marker) side by side (plus the runtime the
 * shared skeleton declares), and drives the same shapes table through
 * three routes:
 *
 * 1. The dev server's bare imports — SSR externalization answers the
 *    packages' SHIPPED entries: the standalone one as the module object
 *    with direct named exports, the shared one as the callable loader.
 *    (The client environment rides the same shipped entries through the
 *    dependency optimizer — pinned by the rewritten import URL — and the
 *    shipped entries' own surface is pinned by the CLI's suite and by the
 *    plain-Node leg below.)
 * 2. A `vite build` — the plugin's own package route: the served module
 *    must answer, per flavor, exactly what dev answered.
 * 3. The plugin's dev glue over the package wasm files — the route where
 *    the plugin's served TEXT is inspectable in dev — carrying the
 *    per-flavor headers and the per-flavor exports the suite pins.
 *
 * An auto-core leg (a bare shared load with no core anywhere in the app)
 * rides the dev route, where the shipped loader acquires the default core
 * through the installed runtime; the Node-run build legs pass explicit
 * cores (the acquisition's core.wasm is a sibling read the runtime
 * answers beside its own installed package — a disk-run bundle cannot).
 */
describe("@play-rho/vite-plugin: the installed packages' served shapes, per flavor and per route", () => {
  let fixtureDir;
  let app;
  /** The shapes table both routes must answer: per flavor, what the shipped entry answers. */
  const EXPECTED_SHAPES = {
    plainDefault: "object",
    plainDot: "function",
    plainScale: "function",
    plainLoad: "function",
    plainComputed: 50,
    freshComputed: 25,
    sharedDefault: "function",
    sharedComputed: 338,
    live: 0,
  };

  before(async () => {
    const { compile } = await import(pathToFileURL(join(ROOT, "packages", "compiler", "dist", "src", "index.js")).href);
    const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
    assert.equal(provider.ok, true, "the core provider compile failed");
    CORE_PROVIDER_WASM = Buffer.from(provider.wasm);
    fixtureDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-shared-"));
    const sharedTgz = makeLib(fixtureDir, "sharedlib", GEOMLIB, "--shared");
    const plainTgz = makeLib(fixtureDir, "plainlib", GEOMLIB);
    const runtimeTgz = packRuntime(fixtureDir);
    app = join(fixtureDir, "app");
    mkdirSync(join(app, "src"), { recursive: true });
    // The core provider, inlined as bytes: the explicit-core override the
    // Node-run legs load through.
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
    // The bare-specifier entry: the routes a real app writes. The shared
    // load passes the explicit core so the Node-run build leg exercises
    // the loader's own path end to end.
    writeFileSync(
      join(app, "src", "index.ts"),
      [
        'import plainlib, { scale, loadPlainlib } from "plainlib";',
        'import loadSharedlib from "sharedlib";',
        'import { loadCore } from "./core.mjs";',
        "",
        "export async function shapes() {",
        "  const fresh = await loadPlainlib();",
        "  const shared = await loadSharedlib({ core: await loadCore() });",
        "  const v = { x: 3, y: 4 };",
        "  return {",
        '    plainDefault: typeof plainlib,',
        '    plainDot: typeof plainlib.dot,',
        '    plainScale: typeof scale,',
        '    plainLoad: typeof loadPlainlib,',
        '    plainComputed: plainlib.dot(scale(v, 2), v),',
        '    freshComputed: fresh.dot(v, v),',
        '    sharedDefault: typeof loadSharedlib,',
        '    sharedComputed: shared.dot(shared.scale({ x: 5, y: 12 }, 2), { x: 5, y: 12 }),',
        '    live: (await plainlib.liveObjects()) + (await shared.liveObjects()),',
        "  };",
        "}",
        "",
      ].join("\n"),
    );
    // The auto-core leg: a bare shared load with NO core anywhere in this
    // module's imports — the acquisition is the shipped loader's own.
    writeFileSync(
      join(app, "src", "auto-core.ts"),
      [
        'import loadSharedlib from "sharedlib";',
        "",
        "export async function autoCoreShapes() {",
        "  const shared = await loadSharedlib();",
        "  return {",
        '    sharedDefault: typeof loadSharedlib,',
        '    sharedComputed: shared.dot(shared.scale({ x: 5, y: 12 }, 2), { x: 5, y: 12 }),',
        "  };",
        "}",
        "",
      ].join("\n"),
    );
    // The second entry imports the package wasm FILES: the route where the
    // plugin's own dev glue serves and its served TEXT is inspectable.
    writeFileSync(
      join(app, "src", "glue-check.ts"),
      [
        'import plainlib, { loadPlainlib } from "../node_modules/plainlib/plainlib.wasm";',
        'import loadSharedlib from "../node_modules/sharedlib/sharedlib.wasm";',
        'import { loadCore } from "./core.mjs";',
        "",
        "export async function glueShapes() {",
        "  const fresh = await loadPlainlib();",
        "  const shared = await loadSharedlib({ core: await loadCore() });",
        "  return {",
        '    plainDefault: typeof plainlib,',
        '    plainLoad: typeof loadPlainlib,',
        '    freshComputed: fresh.dot({ x: 3, y: 4 }, { x: 1, y: 1 }),',
        '    sharedDefault: typeof loadSharedlib,',
        '    sharedComputed: shared.dot(shared.scale({ x: 5, y: 12 }, 2), { x: 5, y: 12 }),',
        "  };",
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

  /** Wait until the dep optimizer wrote the named deps (the client route's answer). */
  async function waitForOptimizedDeps(server, names, timeoutMs = 20000) {
    const depsDir = join(server.config.root, "node_modules", ".vite", "deps");
    const start = Date.now();
    for (;;) {
      if (names.every((n) => existsSync(join(depsDir, `${n}.js`)))) return;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`the dep optimizer never wrote ${names.join(", ")} under ${depsDir}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  it("the dev server's bare imports answer the shipped shapes: the standalone module object, the shared callable loader", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    let shapes;
    try {
      const { mod } = await loadAndCapture(server, "/src/index.ts");
      shapes = await mod.shapes();
      // The externalized spelling: the ssr-transformed entry's deps are the
      // bare specifiers themselves — the dev environment loads the
      // packages' shipped entries (the plugin's virtual module would spell
      // a `\0rho-pkg:` id here) — so dev answers what a plain Node import
      // answers.
      const entry = server.moduleGraph.getModuleById(join(app, "src", "index.ts"));
      const deps = entry?.ssrTransformResult?.deps ?? [];
      assert.ok(
        deps.includes("plainlib") && deps.includes("sharedlib"),
        `the bare specifiers ride externalized, got ${JSON.stringify(deps)}`,
      );
      assert.equal(deps.some((d) => d.startsWith("\0rho-pkg:")), false, "the plugin's virtual module does not serve the bare import in dev");
    } finally {
      await server.close();
    }
    assert.deepEqual(shapes, EXPECTED_SHAPES, "dev's bare imports answer the shipped shapes exactly");
  });

  it("the auto-core leg: a bare shared load with no core anywhere acquires the default core in dev", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    let shapes;
    try {
      const { mod } = await loadAndCapture(server, "/src/auto-core.ts");
      shapes = await mod.autoCoreShapes();
    } finally {
      await server.close();
    }
    assert.deepEqual(
      shapes,
      { sharedDefault: "function", sharedComputed: 338 },
      "the bare load computed through the auto-core leg: the callable loader answered",
    );
  });

  it("outside vite, plain node consumes the standalone package as it ships: the module object at import, the members and the named loader as direct named exports", () => {
    // The standalone shape's own consumption story (the lib build's default
    // flavor): import the package main — the default export is the module
    // object, its members ready at import, every exported member and the
    // named `load<Name>` also direct named exports — and no core anywhere
    // in the consumer. This is the surface the plugin's route must answer.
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

  it("the client environment rides the dependency optimizer: the bare import rewrites to the shipped entry's optimized dep", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    try {
      const client = await server.transformRequest("/src/index.ts");
      const importLines = client.code.split("\n").filter((line) => line.startsWith("import "));
      assert.match(
        importLines.join("\n"),
        /\/node_modules\/\.vite\/deps\/plainlib\.js\?v=[0-9a-f]+/,
        `the standalone bare import rides the optimized dep, got:\n${importLines.join("\n")}`,
      );
      assert.match(
        importLines.join("\n"),
        /\/node_modules\/\.vite\/deps\/sharedlib\.js\?v=[0-9a-f]+/,
        `the shared bare import rides the optimized dep, got:\n${importLines.join("\n")}`,
      );
      await waitForOptimizedDeps(server, ["plainlib", "sharedlib"]);
    } finally {
      await server.close();
    }
  });

  it("the plugin's dev glue serves the module-object shape for the standalone wasm and the callable loader for the shared one", async () => {
    const server = await createServer({
      root: app,
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [rhoPlugin()],
    });
    try {
      const glueEntryId = (await server.pluginContainer.resolveId("/src/glue-check.ts", undefined)).id;
      for (const [wasmImport, flavor] of [
        ["../node_modules/plainlib/plainlib.wasm", "standalone"],
        ["../node_modules/sharedlib/sharedlib.wasm", "shared"],
      ]) {
        const resolvedId = (await server.pluginContainer.resolveId(wasmImport, glueEntryId))?.id;
        assert.ok(
          typeof resolvedId === "string" && resolvedId.startsWith("\0rho-pkg:"),
          `the wasm import resolves to the plugin's package module, got ${JSON.stringify(resolvedId)}`,
        );
        const loaded = await server.pluginContainer.load(resolvedId, { ssr: true });
        const served = typeof loaded === "string" ? loaded : loaded?.code;
        assert.ok(typeof served === "string" && served.length > 0, "the plugin's glue is the served source");
        if (flavor === "standalone") {
          // The module-object flavor: the header states the promise, the
          // members ride as direct named exports off the once-per-import
          // object, the named loader and compile ride beside them, and no
          // core machinery exists anywhere in the text.
          assert.match(served, /the package's module object, instantiated once at/, "the header states the module-object promise");
          assert.match(served, /the standalone shape the/, "the header names the standalone flavor");
          assert.match(served, /^export const dot = __rhoPackageObject\.dot;$/m, "dot rides as a direct named export");
          assert.match(served, /^export const scale = __rhoPackageObject\.scale;$/m, "scale rides as a direct named export");
          assert.match(served, /^export \{ compilePlainlib \};$/m, "the named compile rides");
          assert.match(served, /^export async function loadPlainlib\(source, options = \{\}\) \{$/m, "the named re-loader rides");
          assert.match(served, /^export default __rhoPackageObject;$/m, "the module object is the default export");
          assert.doesNotMatch(served, /export default async function/, "no callable-loader default rides");
          assert.doesNotMatch(served, /createCore/, "the standalone glue acquires no core");
          assert.doesNotMatch(served, /options\.core is required/, "the standalone glue carries no required-core refusal");
        } else {
          // The callable-loader flavor: the auto-core surface — the runtime
          // import (with createCore — the acquisition leg), no required-core
          // refusal, and the loader as the default export.
          assert.match(served, /the package's callable loader/, "the header states the callable-loader promise");
          assert.match(
            served,
            /import\s*\{[^}]*createCore[^}]*\}\s*from\s*"@play-rho\/runtime"/,
            "the shared glue imports createCore from the runtime package",
          );
          assert.doesNotMatch(served, /options\.core is required/, "the shared glue's core option is not required");
          assert.match(served, /await createCore\(/, "the shared glue acquires the default core on an omitted one");
          assert.match(served, /^export default async function loadSharedlibFromUrl\(options\) \{$/m, "the loader is the default export");
          assert.doesNotMatch(served, /__rhoPackageObject/, "the loader flavor carries no module-object shape");
        }
      }
      const { mod } = await loadAndCapture(server, "/src/glue-check.ts");
      assert.deepEqual(
        await mod.glueShapes(),
        {
          plainDefault: "object",
          plainLoad: "function",
          freshComputed: 7,
          sharedDefault: "function",
          sharedComputed: 338,
        },
        "the plugin's dev glue answers the per-flavor shapes and computes",
      );
    } finally {
      await server.close();
    }
  });

  it("a vite build answers the same shapes table: the standalone module object, the shared callable loader", async () => {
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
          rollupOptions: {
            input: join(app, "src", "index.ts"),
            output: { entryFileNames: "[name].js" },
            preserveEntrySignatures: "strict",
          },
        },
      });
      // The namespace-level pin: the built entry answers the SAME shapes
      // table the dev route answered — per flavor, one surface everywhere.
      const built = await import(pathToFileURL(join(outDir, "index.js")).href);
      assert.deepEqual(await built.shapes(), EXPECTED_SHAPES, "the build's bare imports answer the shipped shapes exactly");
      // The auto-core machinery rides the build (the shared flavor's
      // acquisition leg): the override-guard phrase and the createCore
      // call, bundled — and no required-core refusal anywhere.
      const bundled = readFileSync(join(outDir, "index.js"), "utf8");
      assert.match(
        bundled,
        /options\.core, when given, must be the core instance/,
        "the shared package's auto-core shape rides the build",
      );
      assert.match(bundled, /createCore\(/, "the auto-core acquisition rides the build");
      assert.doesNotMatch(bundled, /options\.core is required/, "no package here ships the required-core refusal");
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
