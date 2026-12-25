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
 * The packages carry no toolchain marker: every route here resolves the
 * bare specifier through the package's ordinary `exports` — the shipped
 * entry is what dev and the build both serve.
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
        // The relative base: the packages' sibling-wasm URLs must resolve
        // against the chunk that carries them (the shipped loaders read
        // `new URL('./<name>.wasm', import.meta.url)`), so the built output
        // runs from disk exactly as it serves from a web root.
        base: "./",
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


/**
 * The served-shape law, both flavors on every route a bare import
 * actually answers. The pin installs one app carrying a standalone
 * package (`plainlib`, the lib build's default) and a shared one
 * (`sharedlib`, the `--shared` flavor) side by side (plus the runtime the
 * shared skeleton declares), and drives the same shapes table through
 * three routes:
 *
 * 1. The dev server's bare imports — SSR externalization answers the
 *    packages' SHIPPED entries: the standalone one as the module object
 *    with direct named exports, the shared one as the callable loader.
 *    (The client environment rides the same shipped entries through the
 *    dependency optimizer — pinned by the rewritten import URL — and the
 *    shipped entries' own surface is pinned by the CLI's suite and by the
 *    plain-Node leg below.) The plugin never serves a virtual package
 *    module: there is no marker and no redirect, so every route resolves
 *    through the ordinary `exports` map.
 * 2. A `vite build` — the bare imports bundled: the built module must
 *    answer, per flavor, exactly what dev answered.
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
      // packages' shipped entries, exactly what a plain Node import
      // answers.
      const entry = server.moduleGraph.getModuleById(join(app, "src", "index.ts"));
      const deps = entry?.ssrTransformResult?.deps ?? [];
      assert.ok(
        deps.includes("plainlib") && deps.includes("sharedlib"),
        `the bare specifiers ride externalized, got ${JSON.stringify(deps)}`,
      );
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

  it("a vite build answers the same shapes table: the standalone module object, the shared callable loader", async () => {
    const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-shared-out-"));
    try {
      await build({
        root: app,
        logLevel: "silent",
        // The relative base, as in the two-package suite above: the shipped
        // loaders' sibling-wasm URLs resolve against the built chunk.
        base: "./",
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
