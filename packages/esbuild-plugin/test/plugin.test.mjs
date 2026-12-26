/**
 * Tests for @play-rho/esbuild-plugin — the production path, no mocks:
 *
 * 1. A real `esbuild.build` over the fixture app (app.mjs imports math.rho,
 *    math.rho imports lib.rho through rho's own import law), then the built
 *    output executes in Node and every documented value is asserted from the
 *    module's own exports — named, default, `main`, i64 and f64 crossings,
 *    program output on stdout, zero live objects.
 * 2. A .rho compile error surfaces as an esbuild build failure carrying the
 *    file, the line:col and the compiler's own words — not a plugin crash.
 * 3. Externs: the host module configured through `{ externs }` answers the
 *    compiled module's calls; without it the build refuses naming the pair.
 * 4. The builtin std dependency answers a plain `import "std/hex";` with no
 *    manifest in play.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installPackage, STD_PKG_ROOT } from "../../cli/test/std-fixture.mjs";
import esbuild from "esbuild";
import { check } from "@play-rho/compiler";
import { rhoDiagnosticsMessage } from "@play-rho/cli/embed";
import { rhoEsbuildPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = join(PACKAGE, "test", "fixture");
const EXTERNS_FIXTURE = join(PACKAGE, "test", "fixture-externs");
const BROKEN_FIXTURE = join(PACKAGE, "test", "fixture-broken");

/** A fresh output dir per build, removed by the caller. */
function outDir(name) {
  return mkdtempSync(join(SCRATCH_ROOT, `rho-esbuild-${name}-`));
}

describe("@play-rho/esbuild-plugin", () => {
  it("an esbuild build compiles the fixture, and the bundle runs in Node with the module bound", async () => {
    const out = outDir("run");
    try {
      const outfile = join(out, "app.js");
      const result = await esbuild.build({
        absWorkingDir: FIXTURE,
        entryPoints: [join(FIXTURE, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "silent",
        plugins: [rhoEsbuildPlugin()],
      });
      assert.deepEqual(result.errors, []);
      // The .rho sources are compiled into the bundle: no .rho import
      // survives to runtime, and the wasm rides the source as base64.
      const bundle = readFileSync(outfile, "utf8");
      assert.ok(!bundle.includes('from "./math.rho"'), "the .rho import did not resolve to generated code");

      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      // The program body printed through the glue's write shim.
      assert.ok(run.stdout.startsWith("rho ready\n"), run.stdout);
      const mod = await import(pathToFileURL(outfile).href);
      assert.deepEqual(mod.results, {
        doubled: 42,
        hello: "rho:esbuild",
        summed: 55n,
        status: 24,
        viaDefault: 2.5,
        leaks: 0,
      });
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a broken .rho file is a build failure with the compiler's diagnostic, never a crash", async () => {
    const out = outDir("broken");
    try {
      await assert.rejects(
        esbuild.build({
          absWorkingDir: BROKEN_FIXTURE,
          entryPoints: [join(BROKEN_FIXTURE, "app.mjs")],
          bundle: true,
          format: "esm",
          platform: "node",
          outfile: join(out, "app.js"),
          logLevel: "silent",
          plugins: [rhoEsbuildPlugin()],
        }),
        (err) => {
          assert.ok(Array.isArray(err.errors), "an esbuild failure carrying its errors");
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /bad\.rho does not compile:/);
          // The diagnostic names the file, the line:col and the caret line.
          assert.match(text, /bad\.rho:6:3: error\[E0200\]: undefined variable 'nope'/);
          assert.match(text, /6 \|   nope\n/);
          // And it is the compiler's diagnostic VERBATIM: byte-for-byte the
          // shared formatter's answer (the same string `rho check` and the
          // other bundler plugins print) — no plugin-added prefix, no
          // rewriting, no lost caret line.
          const badPath = join(BROKEN_FIXTURE, "bad.rho");
          const badSource = readFileSync(badPath, "utf8");
          const checked = check(badSource, { path: badPath });
          assert.deepEqual(
            err.errors.map((e) => e.text),
            [rhoDiagnosticsMessage(badPath, checked.diagnostics, [{ path: badPath, name: "bad", base: 0, source: badSource }])],
            `the refusal text is the formatter's own, verbatim:\n${text}`,
          );
          // The structured location rides the error: the .rho file, the
          // 1-based line and the 0-based column, the line's own text — an
          // editor's problem list points at the rho source.
          const location = err.errors[0].location;
          assert.ok(location, "the refusal carries esbuild's location");
          // esbuild normalizes location.file against absWorkingDir, which
          // this build pins to the broken fixture: the offending .rho is
          // the working directory's own bad.rho.
          assert.equal(
            location.file,
            "bad.rho",
            `the location names the .rho file: ${JSON.stringify(location)}`,
          );
          assert.equal(location.line, 6, "the location points at the offending line");
          assert.equal(location.column, 2, "the column is 0-based within the line");
          assert.match(location.lineText, /nope/, "the line text rides the location");
          return true;
        },
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("externs configured through the option answer the module; the specifier resolves against the .rho", async () => {
    const out = outDir("externs");
    try {
      const outfile = join(out, "app.js");
      await esbuild.build({
        absWorkingDir: EXTERNS_FIXTURE,
        entryPoints: [join(EXTERNS_FIXTURE, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "silent",
        plugins: [rhoEsbuildPlugin({ externs: "./rho-env.mjs" })],
      });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "twice: 420\n");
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
      await assert.rejects(
        esbuild.build({
          absWorkingDir: dir,
          entryPoints: [join(dir, "app.mjs")],
          bundle: true,
          format: "esm",
          platform: "node",
          outfile: join(out, "app.js"),
          logLevel: "silent",
          plugins: [rhoEsbuildPlugin()],
        }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /host\.rho imports "env\.scale" from the host/);
          assert.match(text, /rhoEsbuildPlugin\(\{ externs: \.\.\. \}\)/);
          return true;
        },
      );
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
      const outfile = join(out, "app.js");
      await esbuild.build({
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "silent",
        plugins: [rhoEsbuildPlugin()],
      });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "000000ff\n");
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
      const outfile = join(out, "app.js");
      await esbuild.build({
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "silent",
        plugins: [rhoEsbuildPlugin()],
      });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "hypot: 5n\n");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a bare .rho specifier is refused, naming the file-path law", async () => {
    const out = outDir("bare");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.mjs"), 'import { twice } from "pkg/math.rho";\ntwice(1);\n');
      await assert.rejects(
        esbuild.build({
          absWorkingDir: dir,
          entryPoints: [join(dir, "app.mjs")],
          bundle: true,
          format: "esm",
          platform: "node",
          outfile: join(out, "app.js"),
          logLevel: "silent",
          plugins: [rhoEsbuildPlugin()],
        }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /'pkg\/math\.rho' is a bare specifier/);
          return true;
        },
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the removed simd option is refused with the cure named", () => {
    assert.throws(
      () => rhoEsbuildPlugin({ simd: false }),
      /unknown rhoEsbuildPlugin option 'simd' — removed: it was the deprecated spelling of 'features'/,
    );
    assert.throws(
      () => rhoEsbuildPlugin({ simd: true }),
      /simd: false is features: \[\], simd: true is features: \["simd"\]/,
      "the refusal spells both mappings of the old value",
    );
  });

  it("features: [] rejects every SIMD call at its site with E0213; the listed tier compiles", async () => {
    const out = outDir("simd");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "vec.rho"),
        "fn main() -> i32 {\n  let v = 1.0f32.f32x4Splat();\n  let w = v.f32x4Add(v);\n  if w.f32x4ExtractLane(0) == 2.0 { 0 } else { 1 }\n}\n",
      );
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./vec.rho";\nif (main() !== 0) process.exit(2);\nconsole.log("simd ok");\n');
      const common = {
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: join(out, "app.js"),
        logLevel: "silent",
      };
      // Off: the surface's calls are compile-time refusals.
      await assert.rejects(
        esbuild.build({ ...common, plugins: [rhoEsbuildPlugin({ features: [] })] }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /E0213/);
          return true;
        },
      );
      // On (explicit): the same module compiles and runs.
      const outfile = join(out, "on.js");
      await esbuild.build({ ...common, outfile, plugins: [rhoEsbuildPlugin({ features: ["simd"] })] });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "simd ok\n");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
