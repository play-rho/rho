/**
 * Tests for the installed-package path: an app imports TWO `rho build
 * --lib` packages by bare specifier (`geomlib`, `strlib`), both packed from
 * real artifact sets and installed with npm, and the plugin serves each
 * package's prebuilt wasm through the same glue machinery — in a real
 * `vite build` and through the dev server — with the package-flavored
 * import shape (`import loadGeomlib from "geomlib"`: the default export is
 * the loader, matching the .d.ts the lib build shipped). No compile step
 * touches the packages: the wasm they ship is the wasm the app runs.
 *
 * The TypeScript side is covered by tools/libpack.test.mjs (the packages'
 * own .d.ts under `tsc --strict`); this file proves the bundler story.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer } from "vite";
import { rhoPlugin } from "../dist/index.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");

/**
 * npm's environment for one scratch dir: the cache lives under it, so a
 * hermetic run never needs a writable ~/.npm — a sandboxed or locked-down
 * machine refuses that, and npm misreports the refusal as root-owned files.
 */
const npmEnv = (dir) => ({ ...process.env, npm_config_cache: join(dir, "npm-cache") });

/** One `rho build --lib` library project, written and built into `dir`. */
function makeLib(dir, name, source) {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
  writeFileSync(join(project, "src", "main.rho"), source);
  const run = spawnSync(process.execPath, [CLI, "build", "--lib", "--out", "dist"], {
    cwd: project,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `--lib build of ${name} failed:\n${run.stderr}`);
  mkdirSync(join(dir, "tarballs"), { recursive: true });
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(dir, "tarballs")], {
    cwd: join(project, "dist"),
    encoding: "utf8",
    env: npmEnv(dir),
  });
  assert.equal(packed.status, 0, `npm pack of ${name} failed:\n${packed.stderr}`);
  return join(dir, "tarballs", `${name}-0.0.0.tgz`);
}

/**
 * The scratch app: both tarballs installed, an entry importing both
 * packages by bare specifier, the plugin wired. Returns the app dir.
 */
function makeApp(dir, tarballs) {
  const app = join(dir, "app");
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(
    join(app, "src", "index.ts"),
    [
      'import loadGeomlib from "geomlib";',
      'import loadStrlib from "strlib";',
      "",
      "const geom = await loadGeomlib();",
      "const strlib = await loadStrlib();",
      "const v = { x: 5, y: 12 };",
      "const scaled = geom.scale(v, 2);",
      'console.log(strlib.pad(`dot=${geom.dot(scaled, v)}`, 20).trim());',
      'console.log(strlib.shout("vite two modules"));',
      "console.log(`live=${geom.liveObjects() + strlib.liveObjects()}`);",
      "",
    ].join("\n"),
  );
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

describe("@play-rho/vite-plugin: installed rho packages", () => {
  const EXPECTED = "dot=338\nvite two modules!\nlive=0\n";
  let fixtureDir;
  let app;

  before(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), "rho-vite-pkg-"));
    const geomTgz = makeLib(fixtureDir, "geomlib", GEOMLIB);
    const strTgz = makeLib(fixtureDir, "strlib", STRLIB);
    app = makeApp(fixtureDir, [geomTgz, strTgz]);
  });

  after(() => {
    if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("a vite build serves both packages' prebuilt wasm and the output runs", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "rho-vite-pkg-out-"));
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
