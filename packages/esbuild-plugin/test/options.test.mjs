/**
 * Black-box tests of the option surface `rhoEsbuildPlugin` refuses and
 * applies. The constructor validates before any build runs: the options must
 * be an object, every key must be a known one (a misspelling names the known
 * set, never silently falls back to defaults), and the typed options carry
 * their shape laws (mode, debug, define). The option faces a build applies
 * ride real `esbuild.build` runs: `define` layers over the manifest's
 * `[build.define]` per key (the host's explicit table wins, the manifest's
 * own keys ride), a `define` value that does not fit the constant's declared
 * type fails the build with E0211 naming both sides, `config` pins one
 * manifest for sources the walk-up cannot reach (`null` removes the walk, a
 * pin that names no file is the manifest loader's own build failure), and
 * `sourcemap` decides whether the compile carries its Source Map v3 — the
 * side file `<module>.wasm.map` lands beside the bundle's output by default
 * and `sourcemap: false` compiles exactly the plain shape.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { rhoEsbuildPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

/** A fresh output dir per build, removed by the caller. */
function outDir(name) {
  return mkdtempSync(join(SCRATCH_ROOT, `rho-esbuild-options-${name}-`));
}

/** A project whose manifest carries `[build.define]` rows and a consuming program. */
function defineProject(out, manifestRows, programBody) {
  const dir = join(out, "proj");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "rho.toml"),
    ['[package]', 'name = "defines"', 'version = "0.1.0"', "", "[build.define]", ...manifestRows, ""].join("\n"),
  );
  writeFileSync(
    join(dir, "app.rho"),
    ["const APP_ID: i32 = 0;", "const HOUSE: i32 = 0;", `fn main() -> i32 { ${programBody} }`, ""].join("\n"),
  );
  writeFileSync(join(dir, "app.mjs"), 'import { main } from "./app.rho";\nif (main() !== 0) process.exit(2);\nconsole.log("defines ok");\n');
  return dir;
}

describe("rhoEsbuildPlugin's option surface", () => {
  it("the constructor refuses a non-object and an unknown key by name, and holds the typed options to their shapes", () => {
    assert.throws(
      () => rhoEsbuildPlugin(42),
      /rhoEsbuildPlugin options must be an object, found number/,
      "a non-object is refused before any build runs",
    );
    assert.throws(
      () => rhoEsbuildPlugin(null),
      /rhoEsbuildPlugin options must be an object/,
      "null is refused by the same law",
    );
    assert.throws(
      () => rhoEsbuildPlugin({ featurz: ["simd"] }),
      /unknown rhoEsbuildPlugin option 'featurz' — known keys: externs, dts, config, mode, debug, features, link, define, strict, sourcemap/,
      "an unknown key is refused by name, spelling the known set",
    );
    assert.throws(
      () => rhoEsbuildPlugin({ mode: "prod" }),
      /rhoEsbuildPlugin option 'mode' must be "dev", "release" or "auto", found "prod"/,
      "an out-of-vocabulary mode is refused",
    );
    assert.throws(
      () => rhoEsbuildPlugin({ debug: "yes" }),
      /rhoEsbuildPlugin option 'debug' must be true, false or "full", found "yes"/,
      "an out-of-vocabulary debug is refused",
    );
    assert.throws(
      () => rhoEsbuildPlugin({ define: 3 }),
      /rhoEsbuildPlugin option 'define' must be an object of NAME: value-string pairs, found number/,
      "a non-object define is refused",
    );
    assert.throws(
      () => rhoEsbuildPlugin({ define: ["APP_ID"] }),
      /rhoEsbuildPlugin option 'define' must be an object of NAME: value-string pairs/,
      "an array is not a define table",
    );
    assert.throws(
      () => rhoEsbuildPlugin({ define: { APP_ID: 7 } }),
      /rhoEsbuildPlugin option 'define' values must be strings — the raw text the compiler parses against the constant's declared type \('APP_ID' carries number\)/,
      "a non-string value is refused, naming the key",
    );
    // The link spelling is accepted: it is carried for the linking the
    // manifest's `[link]` table grows, and today nothing consumes it.
    rhoEsbuildPlugin({ link: { separate: ["wasm-legacy"] } });
  });

  it("define layers over the manifest's [build.define] per key, and a value off the declared type fails naming both sides", async () => {
    const out = outDir("define");
    try {
      // The manifest's own rows: APP_ID the plugin overrides, HOUSE only the
      // manifest names. The override wins per key; the manifest's other key
      // rides untouched.
      const dir = defineProject(out, ['APP_ID = "1"', 'HOUSE = "2"'], "if APP_ID == 7 && HOUSE == 2 { 0 } else { 1 }");
      const outfile = join(out, "app.js");
      await esbuild.build({
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "silent",
        plugins: [rhoEsbuildPlugin({ define: { APP_ID: "7" } })],
      });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "defines ok\n", "the override reached the compile, the manifest's own key too");

      // A value the constant's declared type refuses: E0211 names the
      // constant and the raw text — a compile failure, not a silent
      // misread.
      const mismatch = defineProject(out, ['HOUSE = "2"'], "0");
      await assert.rejects(
        esbuild.build({
          absWorkingDir: mismatch,
          entryPoints: [join(mismatch, "app.mjs")],
          bundle: true,
          format: "esm",
          platform: "node",
          outfile: join(out, "bad.js"),
          logLevel: "silent",
          plugins: [rhoEsbuildPlugin({ define: { APP_ID: "not-a-number" } })],
        }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /E0211/, "the type mismatch is the compiler's own diagnostic");
          assert.match(text, /'APP_ID'/, "the refusal names the constant");
          assert.match(text, /'not-a-number'/, "the refusal names the raw text");
          return true;
        },
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("config pins one manifest for sources the walk-up cannot reach; the unpinned default refuses with the manifest cure", async () => {
    const out = outDir("config");
    try {
      // The .rho source sits OUTSIDE the project directory (a shared or
      // generated unit): the per-file walk from it finds no manifest, so
      // "geom/len" has no scope table — the pin supplies the manifest's
      // dependency graph instead.
      const dir = join(out, "proj");
      mkdirSync(join(dir, "vendor", "geom"), { recursive: true });
      mkdirSync(join(out, "elsewhere"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "proj"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"),
      );
      writeFileSync(
        join(dir, "vendor", "geom", "rho.toml"),
        ['[package]', 'name = "geom"', 'version = "0.1.0"', "# The module ships at the package root.", 'source = "."', ""].join("\n"),
      );
      writeFileSync(join(dir, "vendor", "geom", "len.rho"), "pub fn len(x: i32, y: i32) -> i64 { ((x * x) + (y * y)) as f64.sqrt().ceil() as i64 }\n");
      writeFileSync(join(out, "elsewhere", "lib.rho"), 'import "geom/len" as len;\n\npub fn hypotInt(x: i32, y: i32) -> i64 { len.len(x, y) }\n\nfn main() -> i32 { 0 }\n');
      writeFileSync(join(out, "elsewhere", "app.mjs"), 'import { hypotInt } from "./lib.rho";\nif (hypotInt(6, 8) !== 10n) process.exit(2);\nconsole.log("pinned:", hypotInt(6, 8));\n');
      const common = {
        absWorkingDir: out,
        entryPoints: [join(out, "elsewhere", "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: join(out, "app.js"),
        logLevel: "silent",
      };

      // Without the pin, the walk answers nothing at the source and the
      // build refuses with the manifest cure.
      await assert.rejects(
        esbuild.build({ ...common, plugins: [rhoEsbuildPlugin()] }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /this directory has no rho\.toml/);
          return true;
        },
        "the unpinned build refuses",
      );

      // With the pin, the manifest's dependency graph answers.
      const outfile = join(out, "app.js");
      await esbuild.build({ ...common, plugins: [rhoEsbuildPlugin({ config: join(dir, "rho.toml") })] });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "pinned: 10n\n");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("config: null removes the manifest walk, and a pin that names no file is the manifest loader's own build failure", async () => {
    const out = outDir("config-null");
    try {
      // The source sits UNDER the project this time: the default walk finds
      // proj/rho.toml and its dependency graph answers. `config: null`
      // removes the walk — the same source compiles standalone and the same
      // import refuses with the cure.
      const dir = join(out, "proj");
      mkdirSync(join(dir, "vendor", "geom"), { recursive: true });
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "proj"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"),
      );
      writeFileSync(
        join(dir, "vendor", "geom", "rho.toml"),
        ['[package]', 'name = "geom"', 'version = "0.1.0"', "# The module ships at the package root.", 'source = "."', ""].join("\n"),
      );
      writeFileSync(join(dir, "vendor", "geom", "len.rho"), "pub fn len(x: i32, y: i32) -> i64 { ((x * x) + (y * y)) as f64.sqrt().ceil() as i64 }\n");
      writeFileSync(join(dir, "src", "lib.rho"), 'import "geom/len" as len;\n\npub fn hypotInt(x: i32, y: i32) -> i64 { len.len(x, y) }\n\nfn main() -> i32 { 0 }\n');
      writeFileSync(join(dir, "app.mjs"), 'import { hypotInt } from "./src/lib.rho";\nif (hypotInt(3, 4) !== 5n) process.exit(2);\nconsole.log("walked:", hypotInt(3, 4));\n');
      const common = {
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: join(out, "app.js"),
        logLevel: "silent",
      };

      const outfile = join(out, "app.js");
      await esbuild.build({ ...common, plugins: [rhoEsbuildPlugin()] });
      const run = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
      assert.equal(run.status, 0, `the default-walk bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "walked: 5n\n", "the walk answers under the manifest");

      await assert.rejects(
        esbuild.build({ ...common, plugins: [rhoEsbuildPlugin({ config: null })] }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(
            text,
            /this directory has no rho\.toml/,
            "with the walk removed, the dependency import refuses with the manifest cure",
          );
          return true;
        },
        "config: null compiles standalone",
      );

      // A pin that names no file: the manifest loader's own user-facing
      // refusal, as a clean build failure.
      await assert.rejects(
        esbuild.build({ ...common, plugins: [rhoEsbuildPlugin({ config: join(out, "absent.toml") })] }),
        (err) => {
          const text = err.errors.map((e) => e.text).join("\n");
          assert.match(text, /failed to read '.*absent\.toml'/, "the loader's read refusal, verbatim");
          return true;
        },
        "a missing pinned manifest fails the build",
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("sourcemap: false compiles the plain shape; the default writes <module>.wasm.map beside the bundle's output", async () => {
    const out = outDir("sourcemap");
    try {
      const dir = join(out, "src");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "math.rho"), "pub fn twice(n: i32) -> i32 { n * 2 }\n\nfn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "app.mjs"), 'import { main } from "./math.rho";\nif (main() !== 0) process.exit(2);\nconsole.log("map ok");\n');
      const common = {
        absWorkingDir: dir,
        entryPoints: [join(dir, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: join(out, "app.js"),
        logLevel: "silent",
      };

      // Off: the option is accepted (it rides the known-key law's own list)
      // and the compile answers the plain shape — no side file lands beside
      // the bundle's output.
      const plain = join(out, "plain.js");
      await esbuild.build({ ...common, outfile: plain, plugins: [rhoEsbuildPlugin({ sourcemap: false })] });
      const plainRun = spawnSync(process.execPath, [plain], { encoding: "utf8" });
      assert.equal(plainRun.status, 0, `the plain bundle failed:\n${plainRun.stderr || plainRun.stdout}`);
      assert.ok(!existsSync(join(out, "math.wasm.map")), "sourcemap: false wrote no side file");

      // On (the default): the compile carries its Source Map v3 and the
      // build writes the side file the module's sourceMappingURL section
      // names.
      const outfile = join(out, "app.js");
      await esbuild.build({ ...common, plugins: [rhoEsbuildPlugin()] });
      const mapPath = join(out, "math.wasm.map");
      assert.ok(existsSync(mapPath), "the default build wrote the side file beside the outfile");
      const map = JSON.parse(readFileSync(mapPath, "utf8"));
      assert.equal(map.version, 3, "the side file is a Source Map v3 document");
      assert.ok(
        Array.isArray(map.sources) && map.sources.some((s) => String(s).includes("math.rho")),
        `the map names its .rho source: ${JSON.stringify(map.sources)}`,
      );
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
