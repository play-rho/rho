/**
 * The standalone library package's isolated consumer gate — the default
 * `rho build --lib` shape, installed ALONE and OFFLINE into a bare prefix
 * under the system temp dir. The prefix sits outside the repository on
 * purpose: no repo node_modules above it, no NODE_PATH, nothing for a bare
 * specifier to resolve against but the tarball's own files — the gate dies
 * the moment the package carries one undeclared import.
 *
 * 1. `npm pack` the artifact set, `npm install` the tarball into an empty
 *    consumer prefix; the installed package.json is the complete standalone
 *    document (no toolchain marker, no runtime dependency) and the glue
 *    carries its machinery (no bare-specifier import anywhere in it).
 * 2. `tsc --strict` accepts a bare-specifier import with direct named calls
 *    — every named export types off the module interface — and refuses a
 *    mis-typed call.
 * 3. Node runs the same program: values round-trip across the boundary and
 *    the heap drains (liveObjects() === 0).
 * 4. An esbuild bundle of the installed package (format esm, so the glue's
 *    once-per-import top-level await survives) runs in headless Chrome —
 *    in a page and in a module worker — the sibling wasm fetched beside the
 *    bundle, exactly the fetch path a browser consumer takes.
 *
 * Named skips, never silent: `npm` missing skips the pack/install legs (and
 * with them the whole isolated story — there is no stand-in for npm's
 * install); no Chrome or Chromium (`RHO_BROWSER` names one) skips the
 * browser legs alone. `tsc` and `esbuild` are workspace devDependencies —
 * their absence is a red, not a skip.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuildBuild } from "esbuild";
import { findBrowser, launchBrowser } from "../packages/site/test/browser.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const TSC = join(ROOT, "node_modules", ".bin", "tsc");

/** The child environment for one scratch dir: npm's cache lives under it, and nothing of the repo leaks in. */
const childEnv = (dir) => {
  const env = { ...process.env, npm_config_cache: join(dir, "npm-cache") };
  delete env.NODE_PATH;
  return env;
};

/** npm's own name for its absence, or undefined when npm runs. */
function npmMissingReason() {
  const probe = spawnSync("npm", ["--version"], { encoding: "utf8", timeout: 30000 });
  if (probe.error?.code === "ENOENT") return "npm not found on PATH";
  if (probe.status !== 0) return `npm does not run here (exit ${probe.status}: ${probe.stderr.trim()})`;
  return undefined;
}

const GEOMLIB = [
  "// The geometry library of the gate: no main, four pub exports over every",
  "// argument/return kind the packaged-library proofs carry — a pub struct",
  "// crossing both directions, a string boundary, an i32 width, an i64",
  "// length.",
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
  "pub fn pad(s: string, w: i32) -> string {",
  "  let n = w - s.len() as i32;",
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
  "pub fn len2(v: Vec2) -> i64 {",
  "  let s = v.x * v.x + v.y * v.y;",
  "  s as i64",
  "}",
  "",
].join("\n");

const MANIFEST = [
  "[package]",
  'name = "geomlib"',
  'version = "1.2.3"',
  'description = "The geometry library of the standalone gate"',
  'license = "MIT"',
  "",
].join("\n");

/** The strict TypeScript program: bare specifier, direct named calls, the module object default. */
const APP_TS = [
  "// A TypeScript app importing the standalone package by bare specifier:",
  "// the direct named exports answer exactly like the same calls through",
  "// the module object, because they ARE the same bindings.",
  "import geomlib, { dot, pad, scale, len2, liveObjects, buildId } from \"geomlib\";",
  "",
  "const v = { x: 3, y: 4 };",
  "const scaled = scale(v, 2);",
  "// The geomlib result feeds the string boundary: a number crosses out of",
  "// the wasm module and back in as a string width.",
  "const report = pad(`dot=${dot(scaled, v)}`, 16);",
  "const width: bigint = len2(v);",
  "",
  "console.log(report.trim());",
  "console.log(`scaled=${scaled.x},${scaled.y}`);",
  "console.log(`mod=${geomlib.dot(v, v)}`);",
  "console.log(`width=${width}`);",
  "console.log(`buildId=${JSON.stringify(buildId)}`);",
  "console.log(`live=${liveObjects()}`);",
  "",
].join("\n");

const APP_TSCONFIG = JSON.stringify(
  {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
    },
    include: ["app.ts"],
  },
  null,
  2,
);

describe("the standalone library package: the isolated consumer gate", () => {
  const npmSkip = npmMissingReason();
  let work;
  let tgz;
  let consumer;

  before(async () => {
    if (npmSkip !== undefined) return;
    // Everything lives under the SYSTEM temp dir, never the repo's scratch:
    // a bare specifier must resolve through the install alone.
    work = mkdtempSync(join(tmpdir(), "rho-libstandalone-"));
    // The library project, built with the default (standalone) shape.
    const project = join(work, "geomlib");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "rho.toml"), MANIFEST);
    writeFileSync(join(project, "src", "main.rho"), GEOMLIB);
    const run = spawnSync(process.execPath, [CLI, "build", "--lib", "--out", "dist"], {
      cwd: project,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, `the --lib build failed:\n${run.stderr}`);
    // The tarball: npm pack of the artifact set alone.
    mkdirSync(join(work, "tarballs"), { recursive: true });
    const packed = spawnSync("npm", ["pack", "--pack-destination", join(work, "tarballs")], {
      cwd: join(project, "dist"),
      encoding: "utf8",
      env: childEnv(work),
    });
    assert.equal(packed.status, 0, `npm pack failed:\n${packed.stderr}`);
    tgz = join(work, "tarballs", "geomlib-1.2.3.tgz");
    // The consumer prefix: an empty dir, one private package.json, the
    // tarball installed offline — no registry, no network, nothing else.
    consumer = join(work, "consumer");
    mkdirSync(consumer, { recursive: true });
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({ name: "standalone-app", private: true, type: "module" }, null, 2) + "\n",
    );
    const installed = spawnSync(
      "npm",
      ["install", "--prefix", consumer, "--offline", "--no-audit", "--no-fund", "--loglevel=error", tgz],
      { encoding: "utf8", env: childEnv(work) },
    );
    assert.equal(installed.status, 0, `npm install of the standalone tarball failed:\n${installed.stderr}`);
  });

  after(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("the installed package is the complete standalone artifact set", { skip: npmSkip }, () => {
    const installed = join(consumer, "node_modules", "geomlib");
    const shipped = readdirRecursive(installed);
    for (const name of ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json", "package.json"]) {
      assert.ok(shipped.includes(name), `${name} must ship in the installed package`);
    }
    const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
    // The complete document: the [package] table's words verbatim, the
    // publishable ES-module structure, and no runtime dependency — the
    // glue carries its machinery.
    assert.equal(manifest.name, "geomlib");
    assert.equal(manifest.version, "1.2.3");
    assert.equal(manifest.description, "The geometry library of the standalone gate");
    assert.equal(manifest.type, "module");
    assert.deepEqual(manifest.exports, {
      ".": { types: "./geomlib.d.ts", default: "./geomlib.js" },
      "./package.json": "./package.json",
    });
    assert.equal(manifest.types, "./geomlib.d.ts");
    assert.equal(manifest.sideEffects, false);
    assert.equal(manifest.license, "MIT");
    assert.ok(typeof manifest.engines?.node === "string" && manifest.engines.node.length > 0);
    assert.equal(manifest.dependencies, undefined, "no undeclared runtime import rides the manifest");
    // The package document carries no toolchain marker: the shape is what
    // the entry is, and the wasm's own rho_abi section is the ABI record.
    assert.equal(manifest.rho, undefined, "no toolchain marker rides the manifest");
    // And the glue itself imports nothing: the machinery is frozen in.
    const js = readFileSync(join(installed, "geomlib.js"), "utf8");
    assert.ok(!js.includes("@play-rho/runtime"), "no bare-specifier runtime import in the shipped glue");
  });

  it("tsc --strict accepts a bare-specifier import with direct named calls", { skip: npmSkip }, () => {
    writeFileSync(join(consumer, "app.ts"), APP_TS);
    writeFileSync(join(consumer, "tsconfig.json"), APP_TSCONFIG);
    const run = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
    assert.equal(
      run.status, 0,
      `tsc rejected the standalone app:\n${run.stdout}\n${run.stderr}`,
    );
  });

  it("tsc --strict refuses a mis-typed call against the named surface", { skip: npmSkip }, () => {
    writeFileSync(
      join(consumer, "mistyped.ts"),
      [
        'import { pad } from "geomlib";',
        "// The probe file spells a call the declarations refuse: a string",
        "// result assigned to a number, through the named export.",
        "const misTyped: number = pad(\"x\", 2);",
        "void misTyped;",
        "",
      ].join("\n"),
    );
    try {
      // The probe file alone: the accepted program's tsconfig does not
      // include it, and the refusal must come from the surface itself.
      const run = spawnSync(
        TSC,
        ["--strict", "--noEmit", "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext", "mistyped.ts"],
        { cwd: consumer, encoding: "utf8" },
      );
      assert.equal(run.status, 2, "tsc must refuse the mis-typed call");
      assert.match(
        `${run.stdout}\n${run.stderr}`,
        /string.*is not assignable to type.*number/,
        "the error names both types",
      );
    } finally {
      rmSync(join(consumer, "mistyped.ts"));
    }
  });

  it("Node runs the same program: values round-trip and nothing leaks", { skip: npmSkip }, () => {
    // Node 24+ runs .ts directly (erasable syntax only — what the app
    // uses), so the exact program tsc accepted is the program that runs.
    const run = spawnSync(process.execPath, ["app.ts"], { cwd: consumer, encoding: "utf8", env: childEnv(work) });
    assert.equal(run.status, 0, `the app failed:\n${run.stderr}`);
    assert.equal(
      run.stdout,
      [
        "dot=50",
        "scaled=6,8",
        "mod=25",
        "width=25",
        'buildId=""',
        "live=0",
        "",
      ].join("\n"),
      "the values cross exactly, and nothing leaks",
    );
  });

  describe("the esbuild bundle in headless Chrome", () => {
    const executable = findBrowser();
    const browserSkip = executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : npmSkip;
    let browser;
    let serveDir;
    let server;
    let origin;

    before(async () => {
      if (browserSkip !== undefined) return;
      browser = await launchBrowser(executable);
      // The bundle + its served sibling: the glue reads ./geomlib.wasm by
      // its own import.meta.url, so the wasm ships beside the bundles —
      // exactly the shape a bundler-based consumer serves.
      serveDir = join(work, "serve");
      const outDir = join(serveDir, "out");
      mkdirSync(outDir, { recursive: true });
      const installedGlue = join(consumer, "node_modules", "geomlib", "geomlib.js");
      writeFileSync(join(serveDir, "app.js"), [
        'import geomlib, { dot, pad, scale, len2, liveObjects } from "geomlib";',
        "const v = { x: 3, y: 4 };",
        "const scaled = scale(v, 2);",
        "const lines = [",
        "  `dot=${dot(scaled, v)}`,",
        "  `scaled=${scaled.x},${scaled.y}`,",
        "  `pad=${JSON.stringify(pad(\"browser\", 8))}`,",
        "  `len2=${len2(v)}`,",
        "  `mod=${geomlib.dot(v, v)}`,",
        "  `live=${liveObjects()}`,",
        "];",
        "document.documentElement.dataset.result = lines.join(\"\\n\");",
        "document.documentElement.dataset.ready = \"true\";",
        "",
      ].join("\n"));
      writeFileSync(join(serveDir, "worker.js"), [
        'import { dot, pad, len2, liveObjects } from "geomlib";',
        "self.onmessage = (event) => {",
        "  if (event.data !== \"run\") return;",
        "  const v = { x: 3, y: 4 };",
        "  self.postMessage([",
        "    `dot=${dot(v, { x: 1, y: 1 })}`,",
        "    `pad=${JSON.stringify(pad(\"worker\", 8))}`,",
        "    `len2=${len2(v)}`,",
        "    `live=${liveObjects()}`,",
        "  ].join(\"\\n\"));",
        "};",
        "",
      ].join("\n"));
      await esbuildBuild({
        absWorkingDir: serveDir,
        entryPoints: ["app.js", "worker.js"],
        // The bare specifier resolves through the CONSUMER's install — the
        // same files the Node and tsc legs ran against (the serve dir is
        // the bundle workspace, not a second install).
        nodePaths: [join(consumer, "node_modules")],
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        outdir: "out",
        logLevel: "silent",
      });
      copyFileSync(join(consumer, "node_modules", "geomlib", "geomlib.wasm"), join(outDir, "geomlib.wasm"));
      writeFileSync(join(serveDir, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="/out/app.js"></script>');
      // The worker leg drives the bundle the way the runtime's own worker
      // machinery spawns its workers: a module worker over an INLINE BLOB
      // ("no bundler assumptions" — the runtime's spawn law), importing the
      // bundled entry by its origin-absolute URL (a blob module worker has
      // no base URL, so the specifier resolves before the blob exists). The
      // bundle runs unmodified: its once-per-import instantiation fetches
      // the sibling wasm by its own URL, and the named exports answer in
      // the worker.
      writeFileSync(join(serveDir, "worker.html"), [
        '<!doctype html>',
        '<meta charset="utf-8">',
        '<script type="module">',
        "  const bundle = new URL(\"/out/worker.js\", location.href).href;",
        "  const src = `import(${JSON.stringify(bundle)}).then(() => self.postMessage('ready'));`;",
        "  const worker = new Worker(URL.createObjectURL(new Blob([src], { type: \"text/javascript\" })), { type: \"module\" });",
        "  worker.onmessage = (event) => {",
        "    if (event.data === \"ready\") { worker.postMessage(\"run\"); return; }",
        "    document.documentElement.dataset.result = event.data;",
        "    document.documentElement.dataset.ready = \"true\";",
        "  };",
        "  worker.onerror = (event) => {",
        "    event.preventDefault();",
        "    document.documentElement.dataset.result = \"worker error: \" + (event.message ?? \"unknown\");",
        "    document.documentElement.dataset.ready = \"true\";",
        "  };",
        "<\/script>",
      ].join("\n"));
      // The local server: correct wasm MIME, so the streaming instantiate
      // path a real consumer's host serves is the path under proof. A
      // missing file answers 404 — a favicon probe or a bad URL is never an
      // unhandled stream error.
      const { createServer } = await import("node:http");
      const { createReadStream, existsSync, statSync } = await import("node:fs");
      const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm" };
      server = createServer((request, response) => {
        const url = (request.url ?? "/").split("?")[0];
        const file = join(serveDir, url === "/" ? "index.html" : url);
        if (!existsSync(file) || !statSync(file).isFile()) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Not found");
          return;
        }
        response.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
        createReadStream(file).pipe(response);
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      origin = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      await browser?.close();
      if (server !== undefined) {
        await new Promise((resolve) => {
          server.closeAllConnections();
          server.close(resolve);
        });
      }
    });

    /** Run one page to its ready flag, then return the result dataset. */
    async function runPage(url) {
      const page = await browser.open({ url });
      try {
        await page.waitFor("document.documentElement.dataset.ready === \"true\"", 30000);
        const result = await page.evaluate("document.documentElement.dataset.result ?? null");
        return { result, problems: page.problems.filter((p) => !p.includes("favicon")) };
      } finally {
        await page.close().catch(() => undefined);
      }
    }

    it("the page instantiates the bundle and the named exports answer", { skip: browserSkip }, async () => {
      const { result, problems } = await runPage(`${origin}/index.html`);
      assert.equal(problems.length, 0, `the page must run clean:\n${problems.join("\n")}`);
      assert.equal(
        result,
        [
          "dot=50",
          "scaled=6,8",
          'pad=" browser"',
          "len2=25",
          "mod=25",
          "live=0",
        ].join("\n"),
        "the bundled module computes from the fetched sibling wasm, and nothing leaks",
      );
    });

    it("a module worker runs the same bundle and posts the values back", { skip: browserSkip }, async () => {
      const { result, problems } = await runPage(`${origin}/worker.html`);
      assert.equal(problems.length, 0, `the worker page must run clean:\n${problems.join("\n")}`);
      assert.equal(
        result,
        [
          "dot=7",
          'pad="  worker"',
          "len2=25",
          "live=0",
        ].join("\n"),
        "the worker's import initializes the module once and answers clean",
      );
    });
  });
});

/** Every file under `root`, names only. */
function readdirRecursive(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
      else out.push(entry.name);
    }
  }
  return out;
}
