/**
 * The feature gates through a real webpack build: the browserslist auto
 * mapping (the same one @play-rho/cli/browserslist exports and the vite
 * plugin applies), the explicit `features` override over the browserslist
 * AND the manifest, the deprecated `simd` spelling, and the law that with
 * no opinion anywhere the manifest's own `[build] features` stands (a
 * webpack build has a manifest channel; an absent opinion must not clobber
 * it). The decision table's edges are pinned in the vite plugin's suite;
 * these tests pin the webpack wiring — the diagnostics and INFO lines are
 * the ones a user would see.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import webpack from "webpack";
import { rhoWebpackPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

/** The SIMD-using module the gate questions: on, it answers 0; off, its calls refuse with E0213. */
const SIMD_RHO = [
  "fn main() -> i32 {",
  "  let v = 1.0f32.f32x4Splat();",
  "  let w = v.f32x4Add(v);",
  "  if w.f32x4ExtractLane(0) == 2.0 { 0 } else { 1 }",
  "}",
  "",
].join("\n");
const SIMD_APP = 'import { main } from "./vec.rho";\nif (main() !== 0) process.exit(2);\nconsole.log("simd ok");\n';

function outDir(name) {
  return mkdtempSync(join(SCRATCH_ROOT, `rho-webpack-feat-${name}-`));
}

/** Same build shape as plugin.test.mjs; the context is the app dir — the root the browserslist walk starts from. */
function webpackBuild(entry, out, pluginOptions = {}) {
  return new Promise((resolve, reject) => {
    const compiler = webpack({
      mode: "none",
      context: dirname(entry),
      entry: { main: entry },
      output: { path: out, filename: "app.mjs", module: true, library: { type: "module" } },
      experiments: { outputModule: true, topLevelAwait: true },
      plugins: [rhoWebpackPlugin(pluginOptions)],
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

/** The plugin's own INFO lines from one build's logging groups. */
function rhoLogLines(json) {
  const group = json.logging?.["@play-rho/webpack-plugin"];
  return (group?.entries ?? []).map((entry) => entry.message ?? "");
}

/** A scratch app: vec.rho (SIMD) + app.mjs, with an optional browserslist and manifest. */
function simdApp(dir, { browserslist = undefined, manifest = undefined } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "vec.rho"), SIMD_RHO);
  writeFileSync(join(dir, "app.mjs"), SIMD_APP);
  if (browserslist !== undefined) writeFileSync(join(dir, ".browserslistrc"), `${browserslist}\n`);
  if (manifest !== undefined) writeFileSync(join(dir, "rho.toml"), manifest);
  return join(dir, "app.mjs");
}

describe("@play-rho/webpack-plugin, the feature gates", () => {
  it("a browserslist that can select engines without wasm SIMD turns the tier off: E0213, with the INFO line naming the query", async () => {
    const out = outDir("auto-off");
    try {
      const entry = simdApp(join(out, "src"), { browserslist: "safari < 16" });
      const json = await webpackBuild(entry, out);
      assert.ok(json.errors.length > 0, "the build carries the gate refusal");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.match(text, /E0213/);
      const lines = rhoLogLines(json).join("\n");
      assert.match(lines, /selected engines without the wasm 'simd' tier/);
      assert.match(lines, /safari < 16/);
      assert.match(lines, /rhoWebpackPlugin\(\{ features: \[\.\.\.\] \}\) overrides/);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an explicit features list overrides the browserslist: the build runs, and the override is an INFO line", async () => {
    const out = outDir("explicit");
    try {
      const entry = simdApp(join(out, "src"), { browserslist: "safari < 16" });
      const json = await webpackBuild(entry, out, { features: ["simd"] });
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const run = spawnSync(process.execPath, [join(out, "app.mjs")], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "simd ok\n");
      const lines = rhoLogLines(json).join("\n");
      assert.match(lines, /the explicit feature list overrides the project's browserslist/);
      assert.match(lines, /it would disable the 'simd' tier/);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the deprecated simd: false feeds the same gate and logs the deprecation", async () => {
    const out = outDir("deprecated");
    try {
      const entry = simdApp(join(out, "src"));
      const json = await webpackBuild(entry, out, { simd: false });
      assert.ok(json.errors.length > 0, "the build carries the gate refusal");
      assert.match(json.errors.map((e) => e.message).join("\n"), /E0213/);
      const lines = rhoLogLines(json).join("\n");
      assert.match(lines, /rhoWebpackPlugin\(\{ simd \}\) is deprecated/);
      assert.match(lines, /spell rhoWebpackPlugin\(\{ features \}\)/);
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an unknown feature name is a configuration error naming the known set", () => {
    assert.throws(
      () => rhoWebpackPlugin({ features: ["nope"] }),
      /unknown feature 'nope' — known features: simd/,
    );
  });

  it("with no opinion anywhere, the manifest's own [build] features stand", async () => {
    const out = outDir("manifest-gate");
    try {
      // No browserslist above the app, no plugin option spelled: the
      // manifest's gate (SIMD off) is the only voice, and it decides.
      const manifest = [
        "[package]",
        'name = "app"',
        'version = "0.1.0"',
        "",
        "[build]",
        'features = []',
        "",
      ].join("\n");
      const entry = simdApp(join(out, "src"), { manifest });
      const json = await webpackBuild(entry, out);
      assert.ok(json.errors.length > 0, "the manifest's gate refused the SIMD calls");
      assert.match(json.errors.map((e) => e.message).join("\n"), /E0213/);
      // No FEATURE opinion to log — but the automatic mode decision always
      // speaks (item 53): its mode, its signal, its profile.
      assert.deepEqual(rhoLogLines(json), [
        'rho: webpack: mode release (compiler.options.mode "none"); profile none ([build])',
      ]);

      // The same layout with an explicit list: the override beats the
      // manifest's, like a CLI flag does.
      const jsonOverride = await webpackBuild(entry, out, { features: ["simd"] });
      assert.deepEqual(jsonOverride.errors, [], `the build failed:\n${jsonOverride.errors.map((e) => e.message).join("\n")}`);
      const run = spawnSync(process.execPath, [join(out, "app.mjs")], { encoding: "utf8" });
      assert.equal(run.status, 0, `the bundle failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "simd ok\n");
    } finally {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
