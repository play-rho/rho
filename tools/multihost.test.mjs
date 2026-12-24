/**
 * The multi-host acceptance: one sample source, every artifact path the
 * toolchain ships, driven by the host each path exists for.
 *
 * The sample is `examples/projects/multihost` — one `rho.toml` project
 * whose single entry module exports every boundary kind the component ABI
 * carries (scalars, bool, string, a record, a variant, an option, a
 * result, a tuple) plus the allocator's live count. The harness builds it
 * ONCE into the three artifact sets the CLI writes today and asserts each
 * on its own host:
 *
 * 1. The npm library package (`rho build --lib`): packed, installed by
 *    bare specifier into a consumer app, `tsc --strict` accepts the app
 *    and refuses a mis-typed call, and Node runs the exact program tsc
 *    accepted with every value pinned and `liveObjects() === 0`. The
 *    shape the lib build ships TODAY is the dynamic-core one — the
 *    loader's options carry a core instance (the core provider the app
 *    instantiates); the legs tighten onto the standalone shape (direct
 *    named exports, no options.core, the sibling wasm through each
 *    bundler's asset pipeline) when that landing merges.
 * 2. The bundlers: vite (through its installed-package path — the
 *    `rho` marker law, the package's prebuilt wasm emitted as the build's
 *    own asset), esbuild and webpack (the package consumed as a plain ESM
 *    dependency). Each bundle runs in Node with the same pinned values,
 *    and each bundle runs in headless Chrome off a static server — the
 *    bundled browser run. The skip names its reason when no Chrome
 *    answers (`RHO_BROWSER`).
 * 3. The component artifact (`rho build --component`): the WIT world
 *    beside the binary spells every export, and wasmtime drives the api
 *    face with scalars, strings, records, variants, the option, the
 *    result, the tuple and the leak probe — every call round-trips
 *    bit-exactly through the WAVE text, and the command door's own run
 *    (which calls the exports and reads the live count before it answers)
 *    exits 0. The skips name their reason when no wasmtime answers
 *    (`RHO_WASMTIME`, the repo's discovery helper) or when wasm-tools is
 *    absent (the embed step refuses, and the component legs cannot build).
 * 4. The WASI command (`rho build`): the built artifact instantiates in
 *    Node (the shim: the module's own `main` returns its documented exit
 *    status, the live counter reads zero after) and under wasmtime the
 *    process exit status is the same documented 0.
 *
 * Every leg rides the load gate (tools/load-gate.mjs): this file spawns
 * the CLI, npm and the bundlers, so a saturated machine skips with a
 * named line instead of piling the runner's process storm higher.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:http";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const TSC = join(ROOT, "node_modules", ".bin", "tsc");
const SAMPLE = join(ROOT, "examples", "projects", "multihost");
const { SCRATCH_ROOT } = await import(
  pathToFileURL(join(ROOT, "packages", "cli", "test", "scratch-root.mjs")).href
);

// The load gate: this file's legs spawn the CLI, npm and the bundlers.
const { loadGateSkip } = await import(
  pathToFileURL(join(ROOT, "tools", "load-gate.mjs")).href
);
const loadSkip = loadGateSkip();

// The wasmtime discovery the repo's engine legs share (`RHO_WASMTIME`
// names one explicitly).
const { findWasmtime } = await import(
  pathToFileURL(join(ROOT, "tools", "wasmparity.mjs")).href
);
const wasmtime = findWasmtime();
const wasmtimeSkip = wasmtime
  ? false
  : "no wasmtime binary found (the component and command engines these legs drive; set RHO_WASMTIME)";

// The wasm-tools resolution the component embed carries (the same probes
// the build itself runs; an absent binary refuses the component build).
const { resolveWasmToolsBinary } = await import(
  pathToFileURL(join(ROOT, "packages", "cli", "dist", "component.js")).href
);
const wasmTools = resolveWasmToolsBinary();
const componentSkip =
  wasmTools.kind === "resolved"
    ? false
    : wasmTools.kind === "broken"
      ? `RHO_WASM_TOOLS is set but unusable: ${wasmTools.why}`
      : "no wasm-tools binary found (the component embed needs it to wrap the world; install it or set RHO_WASM_TOOLS)";

// The compiler, for the core provider the consumer apps instantiate (the
// provider-mode build `rho run` itself makes transiently).
const compiler = await import(
  pathToFileURL(join(ROOT, "packages", "compiler", "dist", "src", "index.js")).href
);

// The bundlers resolve inside the packages that own them (their peer and
// dev dependency trees), not at the repo root.
const esbuild = createRequire(join(ROOT, "package.json"))("esbuild");
const viteRequire = createRequire(join(ROOT, "packages", "vite-plugin", "package.json"));
const { build: viteBuild } = viteRequire("vite");
const { rhoPlugin } = await import(
  pathToFileURL(join(ROOT, "packages", "vite-plugin", "dist", "index.js")).href
);
const webpack = createRequire(join(ROOT, "packages", "webpack-plugin", "package.json"))("webpack");

// The browser discovery the site tests share (`RHO_BROWSER`).
const { findBrowser, launchBrowser } = await import(
  pathToFileURL(join(ROOT, "packages", "site", "test", "browser.mjs")).href
);
const browserExecutable = findBrowser();
const browserSkip = browserExecutable
  ? false
  : "no Chrome or Chromium found (set RHO_BROWSER)";

/** npm's environment for one scratch dir: the cache lives under it. */
const npmEnv = (dir) => ({ ...process.env, npm_config_cache: join(dir, "npm-cache") });

/** One CLI invocation; a nonzero exit fails the fixture with the stderr. */
function rho(cwd, args) {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  assert.equal(run.status, 0, `rho ${args.join(" ")} failed:\n${run.stderr}\n${run.stdout}`);
  return run;
}

// ---------------------------------------------------------------- fixture

/** The sample's sources, copied into a scratch project the builds run in. */
function makeSampleProject(work) {
  const project = join(work, "project");
  mkdirSync(project, { recursive: true });
  copyFileSync(join(SAMPLE, "rho.toml"), join(project, "rho.toml"));
  cpSync(join(SAMPLE, "src"), join(project, "src"), { recursive: true });
  return project;
}

/** The core provider's bytes: the compiler's provider-mode build, once. */
let CORE_PROVIDER_BYTES;
function coreProviderBytes() {
  if (CORE_PROVIDER_BYTES === undefined) {
    const provider = compiler.compile("pub fn anchor() -> i32 {\n  7\n}\n", {
      build: { coreProvider: true, library: true },
    });
    assert.equal(provider.ok, true, "the core provider compile failed");
    CORE_PROVIDER_BYTES = Buffer.from(provider.wasm);
  }
  return CORE_PROVIDER_BYTES;
}

/**
 * The consumer's core module: the provider's bytes embedded, `loadCore()`
 * answering a fresh core instance per call. The base64 decode spells both
 * hosts (Buffer on Node, atob in the browser), so the same module rides
 * every bundle.
 */
function writeCoreModule(app) {
  writeFileSync(
    join(app, "core.mjs"),
    [
      `const B64 = "${coreProviderBytes().toString("base64")}";`,
      "function bytes() {",
      '  if (typeof Buffer !== "undefined") return Buffer.from(B64, "base64");',
      "  const bin = atob(B64);",
      "  const out = new Uint8Array(bin.length);",
      "  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);",
      "  return out;",
      "}",
      "const wasi = { wasi_snapshot_preview1: { fd_write() {}, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };",
      "export function loadCore() {",
      "  return WebAssembly.instantiate(bytes(), wasi).then(({ instance }) => instance.exports);",
      "}",
      "",
    ].join("\n"),
  );
  // The declaration the strict app imports the loader's core option
  // through: the package's own core-exports interface (the same spell the
  // generated .d.ts ships for hosts that manage the core themselves).
  writeFileSync(
    join(app, "core.d.mts"),
    [
      'import type { MultihostCoreExports } from "multihost";',
      "export function loadCore(): Promise<MultihostCoreExports>;",
      "",
    ].join("\n"),
  );
}

/**
 * The call plan every leg runs: every export once, the Err arm caught and
 * named, the live count read last. The lines array spells the values; the
 * host legs assert them exactly. The result rides console.log (the host
 * legs read the stream) and, when the host answers it, the page globals
 * the browser leg reads.
 */
const APP_BODY = [
  'import loadMultihost, { MultihostRhoError } from "multihost";',
  'import { loadCore } from "./core.mjs";',
  "",
  "const m = await loadMultihost({ core: await loadCore() });",
  "const lines = [];",
  "lines.push(`add=${m.add(2, 3)}`);",
  "lines.push(`both=${m.both(true, false)}`);",
  "lines.push(`widen=${m.widen(1229782938247303441n)}`);",
  "lines.push(`shrink=${m.shrink(0.1)}`);",
  'lines.push(`greet=${m.greet("host")}`);',
  "lines.push(`dot=${m.dot({ x: 3.0, y: 4.0 }, { x: 1.0, y: 1.0 })}`);",
  'lines.push(`labelDot=${m.label("Dot")}`);',
  'lines.push(`label=${m.label({ tag: "Named", f0: "wing" })}`);',
  'lines.push(`maybe=${m.maybe(3) ?? "null"}`);',
  'lines.push(`maybeNone=${m.maybe(0) ?? "null"}`);',
  "lines.push(`divide=${m.divide(8, 2)}`);",
  "try {",
  "  m.divide(1, 0);",
  '  lines.push("divideErr=no throw");',
  "} catch (err) {",
  "  if (err instanceof MultihostRhoError) {",
  "    lines.push(`divideErr=${err.payload} ${err.name}`);",
  "  } else {",
  "    throw err;",
  "  }",
  "}",
  "const [lo, hi] = m.minmax(9, 2);",
  "lines.push(`minmax=${lo},${hi}`);",
  "lines.push(`live=${m.liveObjects()}`);",
  'const out = lines.join("\\n");',
  "console.log(out);",
  "// The page globals the browser leg reads; an ordinary Node run of the",
  "// same plan reads the stream above.",
  "globalThis.__RESULT = out;",
  "globalThis.__DONE = true;",
  "",
];

/** The values every host leg pins, exactly. */
const EXPECTED = [
  "add=5",
  "both=false",
  "widen=3689348814741910323",
  "shrink=0.30000000000000004",
  "greet=hello, host",
  "dot=7",
  "labelDot=dot",
  "label=wing",
  "maybe=positive",
  "maybeNone=null",
  "divide=4",
  "divideErr=division by zero RhoError",
  "minmax=2,9",
  "live=0",
].join("\n") + "\n";

/** The strict TypeScript app the tsc leg accepts (and runs): the same call
 * plan minus the page globals, which a plain Node run does not need. */
const APP_TS = [
  '// The strict consumer: the installed package by bare specifier, every',
  '// call against the .d.ts the lib build shipped.',
  ...APP_BODY.filter((line) => !line.startsWith("globalThis.__")),
].join("\n");

/** The same call plan, plain ESM, for the bundler apps. */
const APP_MJS = APP_BODY.join("\n");

/** The mis-typed probe the strict check refuses. */
const MISTYPED_TS = [
  'import loadMultihost from "multihost";',
  'import { loadCore } from "./core.mjs";',
  "const m = await loadMultihost({ core: await loadCore() });",
  '// The probe spells a call the declarations refuse: a string result',
  "// assigned to a number.",
  'const misTyped: number = m.greet("x");',
  "void misTyped;",
  "",
].join("\n");

const APP_PACKAGE_JSON = JSON.stringify(
  { name: "multihost-app", private: true, type: "module" },
  null,
  2,
) + "\n";

const APP_TSCONFIG = JSON.stringify(
  {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
    },
    include: ["*.ts"],
  },
  null,
  2,
);

/** Pack the built dist into a tarball, the npm law the fast suite rides. */
function packDist(work, dist) {
  mkdirSync(join(work, "tarballs"), { recursive: true });
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(work, "tarballs")], {
    cwd: dist,
    encoding: "utf8",
    env: npmEnv(work),
  });
  assert.equal(packed.status, 0, `npm pack failed:\n${packed.stderr}`);
  return join(work, "tarballs", "multihost-0.0.0.tgz");
}

/** Install the tarball into an app dir by bare-specifier consumption. */
function npmInstall(work, app, tgz) {
  const installed = spawnSync(
    "npm",
    ["install", "--prefix", app, "--no-audit", "--no-fund", "--loglevel=error", tgz],
    { encoding: "utf8", env: npmEnv(work) },
  );
  assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
}

// ------------------------------------------------------------------ tests

describe("multi-host acceptance: one sample, every artifact path", { skip: loadSkip }, () => {
  let work;
  let project;
  let dist;
  let componentPath;
  let commandPath;
  let tgz;

  before(() => {
    work = mkdtempSync(join(SCRATCH_ROOT, "rho-multihost-"));
    project = makeSampleProject(work);
    // The library package: the artifact set `rho build --lib` ships today.
    rho(project, ["build", "--lib", "--out", "dist"]);
    dist = join(project, "dist");
    // The WASI command: the plain project build, main's status the exit.
    commandPath = join(project, "artifacts", "multihost.wasm");
    rho(project, ["build", "-o", commandPath]);
    // The component: the face the non-JS hosts bind (needs the embed step).
    if (componentSkip === false) {
      componentPath = join(project, "artifacts", "multihost.component.wasm");
      rho(project, ["build", "--component", "-o", componentPath]);
    }
    tgz = packDist(work, dist);
  });

  after(() => {
    if (work) rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  });

  it("the sample builds the npm package, the command and (with the embed tool present) the component", () => {
    // The lib set: the four files plus the package skeleton.
    for (const f of ["multihost.wasm", "multihost.js", "multihost.d.ts", "multihost.abi.json", "package.json"]) {
      assert.ok(existsSync(join(dist, f)), `the lib set must carry ${f}`);
    }
    assert.ok(existsSync(commandPath), "the command artifact must exist");
    // The command is a static WASI module: main, _start, the pub fns and
    // the leak counter are exports; nothing imports but proc_exit.
    const bytes = readFileSync(commandPath);
    const compiled = new WebAssembly.Module(bytes.slice());
    const exports = WebAssembly.Module.exports(compiled).map((e) => e.name);
    for (const name of ["main", "_start", "add", "greet", "divide", "minmax", "__rho_live_objects"]) {
      assert.ok(exports.includes(name), `the command artifact must export ${name}`);
    }
    const imports = WebAssembly.Module.imports(compiled).map((i) => `${i.module}.${i.name}`);
    assert.deepEqual(imports, ["wasi_snapshot_preview1.proc_exit"]);
    if (componentSkip === false) {
      // The component binary: the component layer's header word, and its
      // world beside it spells every export.
      const bytes2 = readFileSync(componentPath);
      assert.deepEqual(
        [...bytes2.slice(0, 8)],
        [0x00, 0x61, 0x73, 0x6d, 0x0d, 0x00, 0x01, 0x00],
        "the component artifact must carry the component layer's header",
      );
      // The world beside the artifact: a file on a library build, the
      // resolver's directory layout (world.wit plus the wasi foreign
      // package) on the command face this sample carries. The listing is
      // the source of truth here — a stat of the fresh directory can read
      // a stale negative entry on a machine whose kernel caches it (the
      // same bytes an open through the listed name reads back exactly).
      const artifactsDir = dirname(componentPath);
      const witName = readdirSync(artifactsDir).find((n) => n === `${basename(componentPath).replace(/\.wasm$/, "")}.wit`);
      assert.ok(witName !== undefined, `the world must sit beside the component (listing: ${readdirSync(artifactsDir).join(", ")})`);
      const world = readFileSync(join(artifactsDir, witName, "world.wit"), "utf8");
      for (const fn of ["add", "both", "widen", "shrink", "greet", "dot", "label", "maybe", "divide", "minmax", "live-count"]) {
        assert.match(world, new RegExp(`\\b${fn}: func\\b`), `the world must spell ${fn}`);
      }
      assert.match(world, /record vec2/);
      assert.match(world, /variant shape/);
      assert.match(world, /tuple<s32, s32>/);
    }
  });

  describe("the npm library shape", () => {
    let app;

    before(() => {
      app = join(work, "ts-app");
      mkdirSync(app, { recursive: true });
      writeFileSync(join(app, "package.json"), APP_PACKAGE_JSON);
      writeCoreModule(app);
      writeFileSync(join(app, "app.ts"), APP_TS);
      writeFileSync(join(app, "tsconfig.json"), APP_TSCONFIG);
      npmInstall(work, app, tgz);
    });

    it("tsc --strict accepts the consumer app against the shipped declarations", () => {
      const run = spawnSync(TSC, ["-p", "."], { cwd: app, encoding: "utf8" });
      assert.equal(run.status, 0, `tsc rejected the app:\n${run.stdout}\n${run.stderr}`);
    });

    it("tsc --strict refuses a mis-typed call against the same surface", () => {
      writeFileSync(join(app, "mistyped.ts"), MISTYPED_TS);
      try {
        const run = spawnSync(TSC, ["-p", ".", "--strict"], { cwd: app, encoding: "utf8" });
        assert.equal(run.status, 2, "tsc must refuse the mis-typed call");
        assert.match(
          `${run.stdout}\n${run.stderr}`,
          /string.*is not assignable to type.*number/,
          "the error names both types",
        );
      } finally {
        rmSync(join(app, "mistyped.ts"));
      }
    });

    it("Node runs the exact program tsc accepted and every value crosses exactly", () => {
      // Node 24+ runs .ts directly (erasable syntax only — what the app
      // uses), so the strict-checked program is the program that runs.
      const run = spawnSync(process.execPath, ["app.ts"], { cwd: app, encoding: "utf8" });
      assert.equal(run.status, 0, `the app failed:\n${run.stderr}`);
      assert.equal(run.stdout, EXPECTED, "the values cross the boundary exactly");
    });
  });

  describe("the bundlers consume the installed package", () => {
    let bundlerDir;
    let app;

    before(() => {
      bundlerDir = mkdtempSync(join(work, "bundlers-"));
      app = join(bundlerDir, "app");
      mkdirSync(app, { recursive: true });
      writeFileSync(join(app, "package.json"), APP_PACKAGE_JSON);
      writeCoreModule(app);
      writeFileSync(join(app, "app.mjs"), APP_MJS);
      npmInstall(work, app, tgz);
    });

    /** Vite's build: the plugin's installed-package path serves the wasm. */
    async function buildVite(out) {
      await viteBuild({
        root: app,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        build: {
          outDir: out,
          emptyOutDir: true,
          target: "es2022",
          rollupOptions: { input: join(app, "app.mjs") },
        },
      });
    }

    /** esbuild's bundle: the package a plain ESM dependency. */
    async function buildEsbuild(out) {
      await esbuild.build({
        entryPoints: [join(app, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        outdir: out,
        absWorkingDir: app,
        logLevel: "silent",
      });
      // The dynamic shape's sibling wasm: the glue reads it beside the
      // bundle (today's law — the standalone shape's asset pipeline
      // tightens this), so the browser leg serves it next to the bundle.
      copyFileSync(join(app, "node_modules", "multihost", "multihost.wasm"), join(out, "multihost.wasm"));
    }

    /** webpack's bundle: the same plain dependency, module output. */
    function buildWebpack(out) {
      return new Promise((resolve, reject) => {
        const compiler = webpack({
          mode: "none",
          context: app,
          entry: join(app, "app.mjs"),
          output: { path: out, filename: "app.mjs", module: true, library: { type: "module" } },
          experiments: { outputModule: true, topLevelAwait: true },
          resolve: {
            extensionAlias: { ".js": [".ts", ".js"] },
          },
        });
        compiler.run((err, stats) => {
          if (err !== null) {
            reject(err);
            return;
          }
          compiler.close(() => {
            const json = stats.toJson({ errors: true });
            if (json.errors.length > 0) {
              reject(new Error(`the webpack build failed:\n${json.errors.map((e) => e.message).join("\n")}`));
              return;
            }
            resolve();
          });
        });
      });
    }

    it("vite serves the package's prebuilt wasm as its own build asset, and the bundle runs in Node", async () => {
      const out = join(bundlerDir, "vite-out");
      await buildVite(out);
      // The package's wasm rides the build's assets — the plugin's
      // installed-package path emitted it once, from the shipped bytes.
      const assets = readdirSync(join(out, "assets"));
      const wasmAssets = assets.filter((f) => f.startsWith("multihost") && f.endsWith(".wasm"));
      assert.equal(wasmAssets.length, 1, `the package's wasm must be one build asset, got ${assets.join(", ")}`);
      const chunk = assets.find((f) => f.endsWith(".js"));
      const run = spawnSync(process.execPath, [join(out, "assets", chunk)], { encoding: "utf8" });
      assert.equal(run.status, 0, `the vite bundle failed:\n${run.stderr}`);
      assert.equal(run.stdout, EXPECTED, "the vite bundle pins the same values");
    });

    it("esbuild bundles the package and the bundle runs in Node", async () => {
      const out = join(bundlerDir, "esbuild-out");
      await buildEsbuild(out);
      const run = spawnSync(process.execPath, [join(out, "app.js")], { encoding: "utf8" });
      assert.equal(run.status, 0, `the esbuild bundle failed:\n${run.stderr}`);
      assert.equal(run.stdout, EXPECTED, "the esbuild bundle pins the same values");
    });

    it("webpack bundles the package and the bundle runs in Node", async () => {
      const out = join(bundlerDir, "webpack-out");
      await buildWebpack(out);
      // The dynamic shape's sibling wasm beside the bundle (the same law
      // the esbuild leg names).
      copyFileSync(join(app, "node_modules", "multihost", "multihost.wasm"), join(out, "multihost.wasm"));
      const run = spawnSync(process.execPath, [join(out, "app.mjs")], { encoding: "utf8" });
      assert.equal(run.status, 0, `the webpack bundle failed:\n${run.stderr}`);
      assert.equal(run.stdout, EXPECTED, "the webpack bundle pins the same values");
    });

    describe("the bundled browser run (headless Chrome)", { skip: browserSkip }, () => {
      let browser;
      let server;
      let baseUrl;
      let viteChunk;

      /** The module script's URL one bundle's shell page loads. */
      function entryOf(route) {
        const mount = route.replaceAll("/", "");
        const file = mount === "vite" ? viteChunk : mount === "webpack" ? "app.mjs" : "app.js";
        return `/${mount}/${file}`;
      }

      before(async () => {
        const viteOut = join(bundlerDir, "vite-out");
        const esbuildOut = join(bundlerDir, "esbuild-out");
        const webpackOut = join(bundlerDir, "webpack-out");
        await buildVite(viteOut);
        await buildEsbuild(esbuildOut);
        await buildWebpack(webpackOut);
        copyFileSync(join(app, "node_modules", "multihost", "multihost.wasm"), join(webpackOut, "multihost.wasm"));
        viteChunk = readdirSync(join(viteOut, "assets")).find((f) => f.endsWith(".js"));
        assert.ok(viteChunk, "the vite build must emit a js chunk");
        // One static server over the three build outputs. Each mount's
        // directory URL answers the shell page whose module script loads
        // that bundle (a chunk URL navigated directly renders as text —
        // the module never runs). vite's asset URLs are root-absolute,
        // so /assets/* serves the vite assets beside the mount too.
        server = createServer((req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          const p = url.pathname;
          if (p.endsWith("favicon.ico")) {
            res.writeHead(204).end();
            return;
          }
          const shell = { "/vite/": true, "/esbuild/": true, "/webpack/": true }[p];
          if (shell === true) {
            res.writeHead(200, { "content-type": "text/html" }).end(
              `<!doctype html><script type="module" src="${entryOf(p)}"></script>`,
            );
            return;
          }
          const base = p.startsWith("/assets/")
            ? join(viteOut, "assets")
            : p.startsWith("/vite/")
              ? join(viteOut, "assets")
              : p.startsWith("/esbuild/")
                ? esbuildOut
                : p.startsWith("/webpack/")
                  ? webpackOut
                  : undefined;
          if (base === undefined) {
            res.writeHead(404).end();
            return;
          }
          const file = join(base, ...p.split("/").filter(Boolean).slice(1).map(decodeURIComponent));
          try {
            const body = readFileSync(file);
            const type = file.endsWith(".wasm") ? "application/wasm" : "text/javascript";
            res.writeHead(200, { "content-type": type }).end(body);
          } catch {
            res.writeHead(404).end();
          }
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        browser = await launchBrowser(browserExecutable);
      });

      after(async () => {
        await browser?.close();
        await new Promise((resolve) => server.close(resolve));
      });

      /** One bundle's shell page: wait for the app's result global, read it. */
      async function runInChrome(mount) {
        const page = await browser.open({ url: `${baseUrl}/${mount}/` });
        try {
          const result = await page.evaluate(
            `(async () => {
              const deadline = Date.now() + 20000;
              while (Date.now() < deadline) {
                if (globalThis.__DONE === true) return globalThis.__RESULT ?? null;
                await new Promise((r) => setTimeout(r, 100));
              }
              return "timed out";
            })()`,
          );
          assert.deepEqual(page.problems, [], `the page must run clean:\n${page.problems.join("\n")}`);
          return result;
        } finally {
          await page.close();
        }
      }

      it("the vite bundle runs the whole call plan in the page", async () => {
        assert.equal(await runInChrome("vite"), EXPECTED.trimEnd());
      });

      it("the esbuild bundle runs the whole call plan in the page", async () => {
        assert.equal(await runInChrome("esbuild"), EXPECTED.trimEnd());
      });

      it("the webpack bundle runs the whole call plan in the page", async () => {
        assert.equal(await runInChrome("webpack"), EXPECTED.trimEnd());
      });
    });
  });

  describe("the component artifact under wasmtime", { skip: wasmtimeSkip }, () => {
    before(function () {
      if (componentSkip !== false) this.skip(componentSkip);
    });

    /** One WAVE invoke; the caller reads stdout and the exit status. */
    function invoke(call) {
      const proc = spawnSync(wasmtime, ["run", "--invoke", call, componentPath], {
        encoding: "utf8",
      });
      assert.equal(proc.status, 0, `wasmtime --invoke ${call} failed:\n${proc.stderr}`);
      return proc.stdout;
    }

    it("the scalars, bool and i64 round-trip bit-exactly through the world", () => {
      assert.equal(invoke("add(2, 3)"), "5\n");
      assert.equal(invoke("add(-7, 7)"), "0\n");
      assert.equal(invoke("both(true, false)"), "false\n");
      assert.equal(invoke("both(true, true)"), "true\n");
      // Past 2^53: the i64 crossing answers bigint-exactly or not at all.
      assert.equal(invoke("widen(1229782938247303441)"), "3689348814741910323\n");
    });

    it("the floats round-trip bit-exactly: the WAVE text is the value's exact shortest form", () => {
      // 0.1 * 3.0 is not the decimal 0.3 — the printed form is the
      // shortest round-trip spelling of the exact f64 bits, and a wrong
      // rounding on either side of the boundary cannot spell it.
      assert.equal(invoke("shrink(0.1)"), "0.30000000000000004\n");
      assert.equal(Number(invoke("dot({x: 3.0, y: 4.0}, {x: 1.0, y: 1.0})")), 7);
    });

    it("the string round-trips through the canonical encoding", () => {
      assert.equal(invoke('greet("wasmtime")'), '"hello, wasmtime"\n');
    });

    it("the record crosses by value and the variant carries its payload", () => {
      assert.equal(Number(invoke("dot({x: 3.0, y: 4.0}, {x: 1.0, y: 1.0})")), 7);
      assert.equal(invoke('label(named("wing"))'), '"wing"\n');
      assert.equal(invoke("label(dot)"), '"dot"\n');
    });

    it("the option and the result spell the canonical arms", () => {
      assert.equal(invoke("maybe(3)"), 'some("positive")\n');
      assert.equal(invoke("maybe(0)"), "none\n");
      assert.equal(invoke("divide(8, 2)"), "ok(4)\n");
      assert.equal(invoke("divide(1, 0)"), 'err("division by zero")\n');
    });

    it("the tuple returns both members exactly", () => {
      assert.equal(invoke("minmax(9, 2)"), "(2, 9)\n");
      assert.equal(invoke("minmax(-5, -9)"), "(-9, -5)\n");
    });

    it("the leak probe reads zero after every call, and the command door's run answers Ok", () => {
      // The probe rides the api face itself: the live count after a call.
      // The command door (main) calls the allocating exports and reads the
      // same probe before it answers — its exit 0 is the multi-call law:
      // the whole call chain balances to zero in one host run.
      assert.equal(invoke("live-count()"), "0\n");
      const proc = spawnSync(wasmtime, ["run", componentPath], { encoding: "utf8" });
      assert.equal(proc.status, 0, `the component's command door failed:\n${proc.stderr}`);
      assert.equal(proc.stdout, "", "the command body writes nothing (no WASI import face)");
    });
  });

  describe("the WASI command's documented exit status", { skip: wasmtimeSkip }, () => {
    it("the built artifact exits 0 under wasmtime", () => {
      const proc = spawnSync(wasmtime, ["run", commandPath], { encoding: "utf8" });
      assert.equal(proc.status, 0, `the command failed under wasmtime:\n${proc.stderr}`);
      assert.equal(proc.stdout, "", "the command body writes nothing (no fd_write import)");
    });

    it("the built artifact exits 0 under the Node shim, with zero live objects", async () => {
      // The shim: instantiate the built bytes against the one import the
      // module declares (proc_exit), call main, read the status and the
      // leak counter — the same law the in-process engine applies.
      const bytes = readFileSync(commandPath);
      const { instance } = await WebAssembly.instantiate(bytes, {
        wasi_snapshot_preview1: {
          proc_exit: () => {
            throw new Error("proc_exit");
          },
        },
      });
      const status = instance.exports.main();
      assert.equal(status, 0, "the documented exit status");
      assert.equal(instance.exports.__rho_live_objects(), 0, "the command ends with zero live objects");
    });
  });

  it("the component legs are skipped by name when their tools are absent", () => {
    // The law this file keeps: a skip is a named line, never a silent one.
    // The verdicts above carry the skips; this test only pins that the
    // harness SAYS which tool drove which leg when everything is present.
    if (componentSkip === false && wasmtimeSkip === false) {
      assert.match(wasmTools.bin.via, /^(RHO_WASM_TOOLS|PATH|Homebrew)$/);
      assert.ok(wasmTools.bin.version.length > 0, "the resolution names the binary's version");
    } else {
      assert.ok(typeof componentSkip === "string" || typeof wasmtimeSkip === "string");
    }
  });
});
