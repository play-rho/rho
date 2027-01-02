/**
 * Tests for @play-rho/webpack-plugin — the production path, no mocks:
 *
 * 1. A real `webpack()` build over the fixture app (app.mjs imports
 *    math.rho, math.rho imports lib.rho through rho's own import law),
 *    then the built bundle executes in Node and every documented value is
 *    asserted from the module's own exports — named, default, `main`, i64
 *    and f64 crossings, program output on stdout, zero live objects. The
 *    generated `.d.ts` files are pinned beside the sources (the root's and
 *    the imported unit's own).
 * 2. A .rho compile error surfaces as a webpack module build failure
 *    carrying the file, the line:col and the compiler's own words — not a
 *    raw crash.
 * 3. Externs: the host module configured through `{ externs }` answers the
 *    compiled module's calls; without it the build refuses naming the pair.
 * 4. The builtin std dependency answers a plain `import "std/hex";` with no
 *    manifest in play.
 * 5. A rho.toml above the source shapes the build ([dependencies]), and the
 *    `config` option pins one for sources the walk cannot reach.
 * 6. The `define` option rides the loader into the compile: constants land
 *    in the module, the overlay over `[build.define]` is per key, and a
 *    value that does not fit the declared type fails the build naming both
 *    sides.
 * 7. The source map: off is the plain shape, the default emits the
 *    `<module>.wasm.map` side file the module's own section names.
 * 8. A trapping module's release glue names the .rho frames through the
 *    emitted map's offset table.
 * 9. A mode-mapped profile that conflicts with `[build]` is a module build
 *    failure carrying the profiles law's own words.
 * 10. The `link` option is accepted and carried: a real build answers the
 *     documented spelling with no refusal, one letter off is refused by
 *     name with the known set.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installPackage, STD_PKG_ROOT } from "../../cli/test/std-fixture.mjs";
import webpack from "webpack";
import { rhoWebpackPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = join(PACKAGE, "test", "fixture");
const EXTERNS_FIXTURE = join(PACKAGE, "test", "fixture-externs");
const BROKEN_FIXTURE = join(PACKAGE, "test", "fixture-broken");
const TSC = join(PACKAGE, "node_modules", "typescript", "bin", "tsc");

/** A fresh output dir per build, removed by the caller. */
function outDir(name) {
  return mkdtempSync(join(SCRATCH_ROOT, `rho-webpack-${name}-`));
}

/**
 * A real webpack build: ESM output (the glue's top-level await needs it),
 * the plugin wiring the `.rho` rule itself. Resolves with the build's own
 * stats JSON (errors and the logging groups included) after the compiler
 * closed.
 */
function webpackBuild(entry, out, pluginOptions = {}, extraConfig = {}, usePlugin = true) {
  return new Promise((resolve, reject) => {
    const compiler = webpack({
      mode: "none",
      context: PACKAGE,
      entry: { main: entry },
      output: { path: out, filename: "app.mjs", module: true, library: { type: "module" } },
      experiments: { outputModule: true, topLevelAwait: true },
      ...(usePlugin ? { plugins: [rhoWebpackPlugin(pluginOptions)] } : {}),
      ...extraConfig,
    });
    compiler.run((err, stats) => {
      if (err !== null) {
        reject(err);
        return;
      }
      compiler.close(() => {
        resolve(stats.toJson({ errors: true, logging: "verbose" }));
      });
    });
  });
}

/** Run one built bundle in Node; the caller reads the streams. */
function runBundle(outfile) {
  return spawnSync(process.execPath, [outfile], { encoding: "utf8" });
}

/** The plugin's own INFO lines from one build's logging groups. */
function rhoLogLines(json) {
  const group = json.logging?.["@play-rho/webpack-plugin"];
  return (group?.entries ?? []).map((entry) => entry.message ?? "");
}

/** The module's `sourceMappingURL` custom section, or undefined. */
function sourceMappingURLSection(wasm) {
  let i = 0;
  const readU32 = () => {
    let r = 0, s = 0;
    for (;;) {
      const b = wasm[i++];
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  i = 8; // past the magic and version
  while (i < wasm.length) {
    const id = wasm[i++];
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
    }
    i = end;
  }
  return undefined;
}

describe("@play-rho/webpack-plugin", () => {
  it("a webpack build compiles the fixture, and the bundle runs in Node with the module bound", async () => {
    const out = outDir("run");
    try {
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(FIXTURE, "app.mjs"), out);
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      // The .rho sources are compiled into the bundle: no rho source text
      // survives, and no .rho import remains for the runtime to resolve.
      const bundle = readFileSync(outfile, "utf8");
      assert.ok(!bundle.includes("pub fn twice"), "the .rho source text leaked into the bundle");
      assert.ok(!/from\s+"\.\.?\/.*\.rho"/.test(bundle), "the .rho import did not resolve to generated code");

      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      // The program body printed through the glue's write shim.
      assert.ok(run.stdout.startsWith("rho ready\n"), run.stdout);
      const mod = await import(pathToFileURL(outfile).href);
      assert.deepEqual(mod.results, {
        doubled: 42,
        hello: "rho:webpack",
        summed: 55n,
        status: 24,
        viaDefault: 2.5,
        leaks: 0,
      });

      // The same artifacts the vite plugin produces: a `.d.ts` beside the
      // root source and beside each imported unit, typed from the module's
      // own rho_abi section.
      const mathDts = readFileSync(join(FIXTURE, "math.rho.d.ts"), "utf8");
      assert.match(mathDts, /^\/\/ Generated by @play-rho\/webpack-plugin from the module's rho_abi section/);
      assert.match(mathDts, /export declare const twice: \(n: number\) => number;/);
      assert.match(mathDts, /export declare const greet: \(name: string\) => string;/);
      assert.match(mathDts, /export declare const total: \(n: bigint \| number\) => bigint;/);
      assert.match(mathDts, /export declare const half: \(n: number\) => number;/);
      assert.match(mathDts, /export declare const main: \(\) => number;/);
      assert.match(mathDts, /export declare const liveObjects: \(\) => number;/);
      assert.match(mathDts, /export declare function setWrite\(write: \(text: string, fd: number\) => void\): void;/);
      const libDts = readFileSync(join(FIXTURE, "lib.rho.d.ts"), "utf8");
      assert.match(libDts, /export declare const answer: \(\) => number;/);
      assert.match(libDts, /export declare const decorate: \(name: string\) => string;/);
      // And TypeScript agrees: the typed consumer type-checks under strict
      // against the generated declarations.
      const typecheck = spawnSync(process.execPath, [TSC, "-p", FIXTURE], { encoding: "utf8" });
      assert.equal(typecheck.status, 0, `tsc rejected the app:\n${typecheck.stdout}\n${typecheck.stderr}`);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a broken .rho file is a build failure with the compiler's diagnostic, never a crash", async () => {
    const out = outDir("broken");
    try {
      const json = await webpackBuild(join(BROKEN_FIXTURE, "app.mjs"), out);
      assert.ok(json.errors.length > 0, "the build carries the compile refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /bad\.rho does not compile:/);
      // The diagnostic names the file, the line:col and the caret line.
      assert.match(text, /bad\.rho:6:3: error\[E0208\]: undefined variable 'nope'/);
      assert.match(text, /6 \|   nope\n/);
      // And it is the loader's refusal family, surfaced as webpack's own
      // module build failure — not a thrown plugin crash.
      assert.match(text, /Module build failed/);
      // The structured location rides the reported error: webpack's stats
      // JSON carries `loc` — the .rho line and 0-based column — so an
      // editor's problem matcher points at the rho source.
      const located = json.errors.find((e) => typeof e.loc === "string");
      assert.ok(located, `one reported error carries the location: ${JSON.stringify(json.errors.map((e) => e.loc))}`);
      // formatLocation spells a same-line span as start-end ("6:2-6" — the
      // 'nope' span): the line and the 0-based columns both point.
      assert.equal(located.loc, "6:2-6", "the loc is the offending span, 0-based columns");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("externs configured through the option answer the module; the specifier resolves against the .rho", async () => {
    const out = outDir("externs");
    try {
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(EXTERNS_FIXTURE, "app.mjs"), out, { externs: "./rho-env.mjs" });
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "twice: 420\n");
      // The generated imports interface types the host module: the externs
      // consumer type-checks under strict against math.rho.d.ts.
      const typecheck = spawnSync(process.execPath, [TSC, "-p", EXTERNS_FIXTURE], { encoding: "utf8" });
      assert.equal(typecheck.status, 0, `tsc rejected the externs host:\n${typecheck.stdout}\n${typecheck.stderr}`);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("externs without the configured host module are a build error naming the pair and the remedy", async () => {
    const out = outDir("externs-missing");
    try {
      // The broken fixture carries no externs, so write a one-file module
      // that declares one.
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "host.rho"),
        'extern "env" fn scale(n: i32) -> i32;\n\npub fn twice(n: i32) -> i32 { scale(n) * 2 }\n\nfn main() -> i32 { 0 }\n',
      );
      writeFileSync(join(dir, "app.mjs"), 'import { twice } from "./host.rho";\ntwice(1);\n');
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.ok(json.errors.length > 0, "the build carries the externs refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /host\.rho imports "env\.scale" from the host/);
      assert.match(text, /rhoWebpackPlugin\(\{ externs: \.\.\. \}\)/);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a declared std dependency answers import \"std/hex\"", async () => {
    const out = outDir("std");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(out, "rho.toml"),
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      installPackage(out, "@play-rho/std", STD_PKG_ROOT);
      writeFileSync(
        join(dir, "hexy.rho"),
        'import "std/hex" as hex;\n\npub fn byteHex(v: i32) -> string { hex.encodeI32(v, 8, false) }\n\nfn main() -> i32 { 0 }\n',
      );
      writeFileSync(join(dir, "app.mjs"), 'import { byteHex } from "./hexy.rho";\nconsole.log(byteHex(255));\n');
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "000000ff\n");
      // A std unit gets no declarations beside it: the dependency's source
      // tree is the package's own surface, and a stray generated file would
      // ride it everywhere.
      const stdUnit = new URL("../../std/src/hex.rho", pathToFileURL(join(PACKAGE, "x"))).pathname;
      assert.ok(!existsSync(`${stdUnit}.d.ts`), "a std unit grew a generated .d.ts beside it");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a rho.toml above the source shapes the build: a [dependencies] path entry resolves", async () => {
    const out = outDir("manifest");
    try {
      const dir = join(out, "proj");
      mkdirSync(join(dir, "src"), { recursive: true });
      mkdirSync(join(dir, "vendor", "geom"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "proj"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"),
      );
      // The vendored package carries its own manifest: only a package whose
      // root has one enters the rho source graph.
      writeFileSync(
        join(dir, "vendor", "geom", "rho.toml"),
        ['[package]', 'name = "geom"', 'version = "0.1.0"', "# The module ships at the package root.", 'source = "."', ""].join("\n"),
      );
      writeFileSync(join(dir, "vendor", "geom", "len.rho"), "pub fn len(x: i32, y: i32) -> i64 { ((x * x) + (y * y)) as f64.sqrt().ceil() as i64 }\n");
      writeFileSync(join(dir, "src", "lib.rho"), 'import "geom/len" as len;\n\npub fn hypotInt(x: i32, y: i32) -> i64 { len.len(x, y) }\n\nfn main() -> i32 { 0 }\n');
      writeFileSync(join(dir, "app.mjs"), 'import { hypotInt } from "./src/lib.rho";\nif (hypotInt(3, 4) !== 5n) process.exit(2);\nconsole.log("hypot:", hypotInt(3, 4));\n');
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "hypot: 5n\n");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the config option pins one rho.toml for sources the walk-up cannot reach", async () => {
    const out = outDir("manifest-pin");
    try {
      // The .rho source sits OUTSIDE the project directory (a shared or
      // generated unit): the per-file walk from it finds no manifest, so
      // "geom/len" has no scope table — the pin supplies the manifest's
      // dependency graph instead.
      const dir = join(out, "proj");
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(dir, "vendor", "geom"), { recursive: true });
      mkdirSync(join(out, "elsewhere"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "proj"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"),
      );
      // The vendored package carries its own manifest, here too: the pin's
      // dependency graph needs the manifest the route resolves through.
      writeFileSync(
        join(dir, "vendor", "geom", "rho.toml"),
        ['[package]', 'name = "geom"', 'version = "0.1.0"', "# The module ships at the package root.", 'source = "."', ""].join("\n"),
      );
      writeFileSync(join(dir, "vendor", "geom", "len.rho"), "pub fn len(x: i32, y: i32) -> i64 { ((x * x) + (y * y)) as f64.sqrt().ceil() as i64 }\n");
      writeFileSync(join(out, "elsewhere", "lib.rho"), 'import "geom/len" as len;\n\npub fn hypotInt(x: i32, y: i32) -> i64 { len.len(x, y) }\n\nfn main() -> i32 { 0 }\n');
      writeFileSync(join(out, "elsewhere", "app.mjs"), 'import { hypotInt } from "./lib.rho";\nif (hypotInt(6, 8) !== 10n) process.exit(2);\nconsole.log("pinned:", hypotInt(6, 8));\n');

      // Without the pin, "geom/len" has no scope table and the build fails —
      // with the manifest cure, since the source sits under no rho.toml at
      // all (the compile cannot know a manifest lives next door).
      const unpinned = await webpackBuild(join(out, "elsewhere", "app.mjs"), out);
      assert.ok(unpinned.errors.length > 0, "the unpinned build refuses");
      assert.match(
        unpinned.errors.map((e) => e.message).join("\n"),
        /this directory has no rho\.toml, so imports resolve inside the directory alone and a package import has no route: 'rho init' scaffolds the project manifest, then 'rho add <package>'/,
        "the failure is the manifest cure for the unresolvable dependency import",
      );

      // With the pin, the manifest's dependency graph answers.
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(out, "elsewhere", "app.mjs"), out, { config: join(dir, "rho.toml") });
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "pinned: 10n\n");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a bare .rho specifier is webpack's own clean refusal (it never reaches the loader)", async () => {
    // A bare specifier is not a file path, so webpack's resolver refuses
    // it before any loader runs — a build error naming the specifier,
    // never a crash. The file-path law the plugin keeps is rho's own import
    // law inside the compiled sources, where `import "pkg/math";` routes
    // through the manifest's [dependencies] table or refuses.
    const out = outDir("bare");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { twice } from "pkg/math.rho";\ntwice(1);\n');
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.ok(json.errors.length > 0, "the build carries the bare-specifier refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /Module not found/);
      assert.match(text, /pkg\/math\.rho/);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("unknown options are refused by name, in the plugin and in the loader", async () => {
    assert.throws(
      () => rhoWebpackPlugin({ featurz: ["simd"] }),
      /unknown rhoWebpackPlugin option 'featurz' — known keys: externs, dts, config, mode, debug, features, link, define, strict/,
    );
    const out = outDir("loader-unknown");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");
      const json = await webpackBuild(join(dir, "app.mjs"), out, {}, {
        module: {
          rules: [{ test: /\.rho$/, enforce: "pre", use: [{ loader: join(PACKAGE, "dist", "loader.js"), options: { exterms: "./x" } }] }],
        },
      }, false);
      assert.ok(json.errors.length > 0, "the build carries the option refusal");
      assert.match(json.errors.map((e) => e.message).join("\n"), /unknown rho loader option 'exterms'/);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the link option is accepted and carried: a real build answers the documented spelling with no refusal, one letter off is refused by name", async () => {
    // The `[link]` override spelling is accepted today and consumed by
    // nothing — the option rides the known-key law's own list, carried for
    // the separate-wasm linking the manifest's `[link]` table grows into
    // (the same carried face the esbuild plugin pins). Acceptance is not
    // absence: one letter off is the unknown-key refusal, the known set
    // naming the carried spelling.
    rhoWebpackPlugin({ link: { separate: ["wasm-legacy"] } });
    assert.throws(
      () => rhoWebpackPlugin({ linke: { separate: ["wasm-legacy"] } }),
      /unknown rhoWebpackPlugin option 'linke' — known keys: externs, dts, config, mode, debug, features, link, define, strict, sourcemap/,
      "the misspelling is refused by name, the known set spelled in full",
    );
    const out = outDir("link-carried");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(dir, "app.mjs"), out, { link: { separate: ["wasm-legacy"] } });
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "", "the carried option changed nothing the program prints");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the define option carries build-time constants into the module", async () => {
    // The loader's own pass-through: the plugin's `define` table rides the
    // loader options through getOptions into the shared host context and
    // the compile, the same seam the vite and esbuild plugins spell. Each
    // value is the raw text the compiler parses against the constant's
    // declared type — a string const takes the bare word, an i32 the
    // integer literal — and the module carries the build's values at every
    // use site.
    const out = outDir("define");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "app.rho"),
        [
          'const APP_ID: i32 = 0;',
          'const WHO: string = "unset";',
          "fn main() -> i32 {",
          '  println("id=${APP_ID} who=${WHO}");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./app.rho";\nmain();\n');
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(dir, "app.mjs"), out, { define: { APP_ID: "7", WHO: "rho:webpack" } });
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "id=7 who=rho:webpack\n", "the module carries the build's own constants");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("define layers over the manifest's [build.define] per key: the option's spelling wins, the manifest's own keys stand", async () => {
    const out = outDir("define-layered");
    try {
      const dir = join(out, "proj", "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(out, "proj", "rho.toml"),
        ['[package]', 'name = "proj"', 'version = "0.1.0"', "", "[build.define]", 'LIMIT = "3"', 'FROM_MANIFEST = "30"', "", ""].join("\n"),
      );
      writeFileSync(
        join(dir, "app.rho"),
        [
          "const LIMIT: i32 = 0;",
          "const FROM_MANIFEST: i32 = 0;",
          "const FROM_OPTION: i32 = 0;",
          "fn main() -> i32 {",
          '  println("limit=${LIMIT} manifest=${FROM_MANIFEST} option=${FROM_OPTION}");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./app.rho";\nmain();\n');
      const outfile = join(out, "app.mjs");

      // Without the option, the manifest's table alone decides.
      const plain = await webpackBuild(join(dir, "app.mjs"), out);
      assert.deepEqual(plain.errors, [], `the plain build failed:\n${plain.errors.map((e) => e.message).join("\n")}`);
      const plainRun = runBundle(outfile);
      assert.equal(plainRun.status, 0, `the plain bundle failed:\n${plainRun.stderr || plainRun.stdout}`);
      assert.equal(plainRun.stdout, "limit=3 manifest=30 option=0\n", "the manifest's [build.define] decides alone");

      // With the option, the overlay is per key: LIMIT takes the option's
      // spelling, FROM_MANIFEST keeps the manifest's, FROM_OPTION lands new.
      const json = await webpackBuild(join(dir, "app.mjs"), out, { define: { LIMIT: "9", FROM_OPTION: "40" } });
      assert.deepEqual(json.errors, [], `the layered build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the layered bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "limit=9 manifest=30 option=40\n", "the option layers over the manifest per key");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a define value that does not fit the declared type fails the build naming both sides", async () => {
    const out = outDir("define-mismatch");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.rho"), "const APP_ID: i32 = 0;\nfn main() -> i32 {\n  0\n}\n");
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./app.rho";\nvoid main;\n');
      const json = await webpackBuild(join(dir, "app.mjs"), out, { define: { APP_ID: "not-a-number" } });
      assert.ok(json.errors.length > 0, "the build carries the define's type refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /E0211/, "the refusal names the define's type law");
      assert.match(
        text,
        /build-time override 'APP_ID' = 'not-a-number' does not fit the declared type 'i32'/,
        "the refusal names both sides — the constant and the raw text",
      );
      assert.match(text, /Module build failed/, "the refusal is the loader's own module build failure");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("sourcemap: false builds clean and emits no map asset; the default emits <module>.wasm.map into the bundle's output", async () => {
    const out = outDir("sourcemap");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");

      // Off: the loader accepts the option (it rides the known-key law's
      // own list — the same option the plugin validated and forwarded) and
      // the compilation emits no map asset — the plain shape.
      const off = await webpackBuild(join(dir, "app.mjs"), out, { sourcemap: false });
      assert.deepEqual(off.errors, [], `the sourcemap-off build failed:\n${off.errors.map((e) => e.message).join("\n")}`);
      assert.ok(!existsSync(join(out, "ok.wasm.map")), "sourcemap: false emitted a map asset anyway");

      // On (the default): every .rho compile carries its Source Map v3 and
      // the plugin's processAssets pass emits the side file the modules'
      // sourceMappingURL sections name.
      const on = await webpackBuild(join(dir, "app.mjs"), out);
      assert.deepEqual(on.errors, [], `the default build failed:\n${on.errors.map((e) => e.message).join("\n")}`);
      const mapPath = join(out, "ok.wasm.map");
      assert.ok(existsSync(mapPath), "the default build emitted no map asset");
      const map = JSON.parse(readFileSync(mapPath, "utf8"));
      assert.equal(map.version, 3, "the emitted asset is a Source Map v3 document");
      assert.ok(
        Array.isArray(map.sources) && map.sources.some((s) => String(s).includes("ok.rho")),
        `the map names its .rho source: ${JSON.stringify(map.sources)}`,
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a trapping module's release glue names the .rho frames through the emitted map's offset table", async () => {
    // The release shape is where the offset table is the trap path's only
    // renderer (webpack "none" keys release — no debug carry rides the
    // glue): the compile embeds the table into the generated module, the
    // module's sourceMappingURL section names the side file, and the
    // plugin's processAssets pass emits that file into the bundle's output.
    const out = outDir("trap");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "trap.rho"),
        [
          "fn boom(xs: Array[i32], n: i32) -> i32 {",
          "  if n == 0 {",
          "    return xs[3];",
          "  }",
          "  let v = boom(xs, n - 1);",
          "  return v + 1;",
          "}",
          "",
          "pub fn go() -> i32 {",
          "  let xs = Array.new[i32]();",
          "  boom(xs, 2)",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "app.mjs"),
        [
          'import { go } from "./trap.rho";',
          "try {",
          "  go();",
          '  console.log("no-trap");',
          "} catch (err) {",
          '  console.log("name=" + err.name);',
          '  console.log("message=" + err.message);',
          '  for (const line of String(err.stack ?? "").split("\\n")) {',
          '    if (line.includes("trap.rho")) console.log("frame " + line.trim());',
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      const outfile = join(out, "app.mjs");
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);

      // The module itself carries the section; the emitted asset is the
      // exact file it names.
      const bundle = readFileSync(outfile, "utf8");
      const base64 = bundle.match(/__fromBase64\("([A-Za-z0-9+/=]+)"\)/);
      assert.ok(base64, "the glue embeds the compiled module as base64");
      const wasmBytes = Buffer.from(base64[1], "base64");
      assert.equal(wasmBytes.readUInt32LE(0), 0x6d736100, "the embedded bytes are the wasm module");
      assert.equal(sourceMappingURLSection(wasmBytes), "trap.wasm.map", "the section names the emitted map");
      const mapPath = join(out, "trap.wasm.map");
      assert.ok(existsSync(mapPath), "the plugin emitted the map asset the section names");

      // The emitted map reads through the runtime's independent decoder:
      // the frame table is sorted and every row's source index is in range.
      const { parseWasmSourceMap } = await import("../../runtime/dist/index.js");
      const table = parseWasmSourceMap(readFileSync(mapPath, "utf8"));
      assert.ok(table.frames.length > 0, `the map decodes to a frame table (${table.frames.length} rows)`);
      let prevOffset = -1;
      for (const row of table.frames) {
        const offset = Array.isArray(row) ? row[0] : row.offset;
        const source = Array.isArray(row) ? row[1] : row.source;
        assert.ok(offset > prevOffset, "the rows are in offset order");
        assert.ok(source >= 0 && source < table.sources.length, "every source index is in range");
        prevOffset = offset;
      }

      // The release glue's trap path: the embedded table translates the
      // engine's offsets into the .rho frames the stack names — the same
      // rendering the vite browser leg reads out of a real DevTools pause.
      const run = runBundle(outfile);
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.match(run.stdout, /name=RhoError/, "the release glue rethrows the source map's error class");
      assert.match(run.stdout, /message=index 3 out of bounds \(length 0\)/, "the trap record's kind words");
      assert.match(run.stdout, /frame at boom .*trap\.rho:3:12/, "the trapping frame names the .rho line:col");
      assert.match(run.stdout, /frame at go .*trap\.rho:11:3/, "the entry frame names the call's line:col");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a mode-mapped profile that conflicts with [build] is a module build failure carrying the profiles law's words", async () => {
    // The per-file resolution can trip a line the root's did not: the
    // manifest above the source layers [profiles.release] over a [build]
    // whose keys collide across layers, and the loader surfaces the profiles
    // module's own refusal words — a RhoCompileError, never a raw crash.
    // (The harness's webpack mode "none" lands on release, so the release
    // profile is the mode-mapped one.)
    const out = outDir("profile-conflict");
    try {
      const dir = join(out, "proj", "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(out, "proj", "rho.toml"),
        ["[package]", 'name = "proj"', 'version = "0.1.0"', "", "[build]", "max-pages = 4", "", "[profiles.release]", "fixed-memory = true", ""].join("\n"),
      );
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.ok(json.errors.length > 0, "the build carries the profile refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /RhoCompileError/, "the refusal rides the loader's own error family");
      assert.match(
        text,
        /profile 'release' sets fixed-memory, but \[build\] sets max-pages = 4 — fixed-memory pins the memory maximum at initial-pages; drop 'max-pages' from \[build\] or set it to the profile's initial-pages/,
        "the profiles law's words, verbatim",
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("dts: false skips the declarations beside the sources", async () => {
    const out = outDir("dts-off");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");
      const json = await webpackBuild(join(dir, "app.mjs"), out, { dts: false });
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      assert.ok(!existsSync(join(dir, "ok.rho.d.ts")), "the declarations were written anyway");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a broken rho.toml above the source is a module build failure with the manifest loader's positioned message", async () => {
    const out = outDir("broken-manifest");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      // The manifest above the file exists but does not parse: the loader's
      // context arm surfaces the manifest loader's own user-facing error —
      // the positioned parse message — as the module's build failure, never
      // a raw crash.
      writeFileSync(join(out, "rho.toml"), '[package]\nname "x"\n');
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");
      const json = await webpackBuild(join(dir, "app.mjs"), out);
      assert.ok(json.errors.length > 0, "the build carries the manifest refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /RhoCompileError/, "the refusal rides the loader's own error family");
      assert.match(
        text,
        /rho\.toml:2:6: expected '=' after key 'name'/,
        "the manifest loader's positioned parse message, verbatim",
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the typed options refuse their out-of-shape values before any compile runs", () => {
    assert.throws(
      () => rhoWebpackPlugin({ mode: "prod" }),
      /rhoWebpackPlugin option 'mode' must be "dev", "release" or "auto", found "prod"/,
    );
    assert.throws(
      () => rhoWebpackPlugin({ debug: "yes" }),
      /rhoWebpackPlugin option 'debug' must be true, false or "full", found "yes"/,
    );
    assert.throws(
      () => rhoWebpackPlugin({ define: 3 }),
      /rhoWebpackPlugin option 'define' must be an object of NAME: value-string pairs, found number/,
    );
    assert.throws(
      () => rhoWebpackPlugin({ define: ["APP_ID"] }),
      /rhoWebpackPlugin option 'define' must be an object of NAME: value-string pairs/,
    );
    assert.throws(
      () => rhoWebpackPlugin({ define: { APP_ID: 7 } }),
      /rhoWebpackPlugin option 'define' values must be strings — the raw text the compiler parses against the constant's declared type \('APP_ID' carries number\)/,
    );
  });

  it("sourcemap: false builds clean and emits no map asset; the default emits <module>.wasm.map into the bundle's output", async () => {
    const out = outDir("sourcemap");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./ok.rho";\nmain();\n');
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");

      // Off: the loader accepts the option (it rides the known-key law's
      // own list) and the compilation emits no map asset — the plain shape.
      const off = await webpackBuild(join(dir, "app.mjs"), out, { sourcemap: false });
      assert.deepEqual(off.errors, [], `the sourcemap-off build failed:\n${off.errors.map((e) => e.message).join("\n")}`);
      assert.ok(!existsSync(join(out, "ok.wasm.map")), "sourcemap: false emitted a map asset anyway");

      // On (the default): every .rho compile carries its Source Map v3 and
      // the plugin's processAssets pass emits the side file the modules'
      // sourceMappingURL sections name.
      const on = await webpackBuild(join(dir, "app.mjs"), out);
      assert.deepEqual(on.errors, [], `the default build failed:\n${on.errors.map((e) => e.message).join("\n")}`);
      const mapPath = join(out, "ok.wasm.map");
      assert.ok(existsSync(mapPath), "the default build emitted no map asset");
      const map = JSON.parse(readFileSync(mapPath, "utf8"));
      assert.equal(map.version, 3, "the emitted asset is a Source Map v3 document");
      assert.ok(
        Array.isArray(map.sources) && map.sources.some((s) => String(s).includes("ok.rho")),
        `the map names its .rho source: ${JSON.stringify(map.sources)}`,
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

