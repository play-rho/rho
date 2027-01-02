/**
 * Tests of the host's MODE law at the webpack plugin:
 * compiler.options.mode decides the mode ("production" → release,
 * "development" → dev), a raw mode string naming a `[profiles.<mode>]`
 * table selects it, the mode maps the manifest's table over `[build]`, an
 * explicit `debug` option beats every layer, the warning law rides the
 * compilation's logger, `strict` throws before any compile, an undeclared
 * std import refuses with the cure
 * refuses a std import naming the setting, and the removed spellings
 * (`stdRoot`, the renamed `manifest`) refuse with their cure named.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installPackage, STD_PKG_ROOT } from "../../cli/test/std-fixture.mjs";
import webpack from "webpack";
import { rhoWebpackPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

/** A fresh output dir per build, removed by the caller. */
function outDir(name) {
  return mkdtempSync(join(SCRATCH_ROOT, `rho-webpack-mode-${name}-`));
}

/** The overflowing app the debug pins use (a padded chain keeps the frame real). */
function makeApp(dir, manifestExtra = "") {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "rho.toml"), `[package]\nname = "app"\n${manifestExtra}`);
  writeFileSync(
    join(dir, "src", "app.rho"),
    [
      "fn inner(x: i32) -> i32 {",
      "  let mut s = x;",
      ...Array.from({ length: 40 }, (_, k) => `  s += ${k + 1};`),
      "  let big = 2147483647;",
      "  s + big",
      "}",
      "",
      "pub fn overflow(x: i32) -> i32 {",
      "  inner(x)",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "app.mjs"),
    ["import { overflow } from \"./src/app.rho\";", "", "export function boom() {", "  return overflow(1);", "}", ""].join("\n"),
  );
  return join(dir, "app.mjs");
}

/** A webpack build with the given mode; the caller reads stats and the logs. */
function webpackBuild(entry, out, mode, pluginOptions = {}, context = undefined) {
  return new Promise((resolve, reject) => {
    const compiler = webpack({
      ...(mode === undefined ? {} : { mode }),
      context: context ?? join(entry, ".."),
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

describe("@play-rho/webpack-plugin: the host's mode decides debug", () => {
  it("mode development selects [profiles.dev]: the bundle traps with the rendered trace; the decision line names mode, signal and profile", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-devprof-"));
    try {
      const entry = makeApp(src, "[profiles.dev]\ndebug = true\n");
      const out = outDir("dev");
      const json = await webpackBuild(entry, out, "development");
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      const lines = rhoLogLines(json).join("\n");
      assert.match(lines, /rho: webpack: mode dev \(compiler\.options\.mode "development"\); profile 'dev' \(\[profiles\.dev\] over \[build\]\)/);
      const mod = await import(pathToFileURL(join(out, "app.mjs")).href);
      assert.throws(
        () => mod.boom(),
        (err) =>
          /integer overflow at .*src\/app\.rho:44:3/.test(err.message) &&
          // The one-typed-error law's debug carrier (declaration polish
          // slice 4): the SHADOW STACK rides the error's stack, beside the
          // structured `at` — not folded into the message text.
          err instanceof Error && /at overflow \(/.test(err.stack ?? ""),
        "the bundle traps with the trap text on the message and the shadow stack on the error's stack",
      );
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("mode production over [build] debug = true warns; strict throws before any compile; mode none lands on release like webpack's default", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-prod-"));
    try {
      const entry = makeApp(src, "[build]\ndebug = true\n");
      const json = await webpackBuild(entry, outDir("prod"), "production");
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      assert.match(
        rhoLogLines(json).join("\n"),
        /rho: warning: release build with debug = true — .*set debug = false in \[profiles\.release\] or drop the override/,
      );
      // strict refuses at apply time, before any compile runs (a minimal
      // compiler stub: the plugin reads options.mode, walks the context for
      // the manifest, and taps thisCompilation).
      const stub = {
        options: { mode: "production", module: { rules: [] } },
        context: src,
        hooks: { thisCompilation: { tap: () => {} } },
      };
      assert.throws(() => rhoWebpackPlugin({ strict: true }).apply(stub), /release build with debug = true/);
      const noneJson = await webpackBuild(entry, outDir("none"), "none");
      assert.match(rhoLogLines(noneJson).join("\n"), /mode release \(compiler\.options\.mode "none"\)/);
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("strict escalation through a real build: the option and RHO_STRICT=1 both fail the build at apply time with the law's full line", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-strict-"));
    // The env spelling of the same demand: saved and restored around the
    // in-process build, the way the CLI's tests spell it for spawns.
    const savedStrict = process.env.RHO_STRICT;
    try {
      const entry = makeApp(src, "[build]\ndebug = true\n");

      // The option spelling: apply() throws before any compile runs, the
      // error carrying the warning law's full line under the `rho: ` voice
      // the plugin spells for its apply-time errors.
      await assert.rejects(
        webpackBuild(entry, outDir("strict-option"), "production", { strict: true }),
        (err) => {
          assert.ok(err instanceof Error, "the refusal is the plugin's own Error");
          assert.equal(
            err.message,
            "rho: release build with debug = true — the overflow checks and the shadow call stack run on every call, " +
              "and the output is not the release shape; set debug = false in [profiles.release] or drop the override",
            "the apply-time error is the warning law's full line under the rho: voice",
          );
          return true;
        },
        "strict: true fails the real build at apply time",
      );

      // The env spelling: RHO_STRICT=1 spells the same demand with no
      // option spelled — the same refusal, the same words.
      process.env.RHO_STRICT = "1";
      await assert.rejects(
        webpackBuild(entry, outDir("strict-env"), "production"),
        (err) => {
          assert.ok(err instanceof Error, "the refusal is the plugin's own Error");
          assert.equal(
            err.message,
            "rho: release build with debug = true — the overflow checks and the shadow call stack run on every call, " +
              "and the output is not the release shape; set debug = false in [profiles.release] or drop the override",
            "the env spelling refuses with the option spelling's own words",
          );
          return true;
        },
        "RHO_STRICT=1 fails the real build at apply time",
      );
      // Restored: the same build warns instead — the escalation rides the
      // env, never leaks past the test.
      if (savedStrict === undefined) delete process.env.RHO_STRICT;
      else process.env.RHO_STRICT = savedStrict;
      const warned = await webpackBuild(entry, outDir("strict-off"), "production");
      assert.deepEqual(warned.errors, [], `the restored build failed:\n${warned.errors.map((e) => e.message).join("\n")}`);
      assert.match(
        rhoLogLines(warned).join("\n"),
        /rho: warning: release build with debug = true — .*set debug = false in \[profiles\.release\] or drop the override/,
        "without the demand, the same shape warns and builds",
      );

      // Strict is an escalator, not a refusal hammer: a build whose shape
      // trips no warning builds clean under the option.
      const cleanSrc = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-strict-clean-"));
      const clean = makeApp(cleanSrc);
      const cleanJson = await webpackBuild(clean, outDir("strict-clean"), "production", { strict: true });
      assert.deepEqual(cleanJson.errors, [], `the clean strict build failed:\n${cleanJson.errors.map((e) => e.message).join("\n")}`);
      rmSync(cleanSrc, { recursive: true, force: true, maxRetries: 5 });
    } finally {
      if (savedStrict === undefined) delete process.env.RHO_STRICT;
      else process.env.RHO_STRICT = savedStrict;
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the raw mode string selects [profiles.<mode>] when the manifest defines it; an explicit debug option beats every layer", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-staging-"));
    try {
      // webpack validates its own mode strings (production/development/none),
      // so the raw-name lookup runs against those spellings — a manifest can
      // define [profiles.production] for the release leg.
      const entry = makeApp(src, "[profiles.production]\ndebug = true\n");
      const out = outDir("staging");
      const json = await webpackBuild(entry, out, "production");
      assert.deepEqual(json.errors, [], `the build failed:\n${json.errors.map((e) => e.message).join("\n")}`);
      assert.match(rhoLogLines(json).join("\n"), /profile 'production' \(\[profiles\.production\] over \[build\]\)/);
      const mod = await import(pathToFileURL(join(out, "app.mjs")).href);
      assert.throws(() => mod.boom(), (err) => /integer overflow/.test(err.message));
      assert.match(rhoLogLines(json).join("\n"), /rho: warning: release build with debug = true/);
      // mode production + debug: false: the explicit option wins, the
      // release shape wraps, and no warning prints.
      const out2 = outDir("explicit-off");
      const json2 = await webpackBuild(entry, out2, "production", { debug: false });
      assert.deepEqual(json2.errors, [], `the build failed:\n${json2.errors.map((e) => e.message).join("\n")}`);
      const mod2 = await import(pathToFileURL(join(out2, "app.mjs")).href);
      assert.doesNotThrow(() => mod2.boom(), "debug: false keeps the release shape under the production profile");
      assert.doesNotMatch(rhoLogLines(json2).join("\n"), /release build with debug = true/);
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an undeclared std import refuses with the cure; a declared one compiles; the removed spellings refuse", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-webpack-nostd-"));
    try {
      mkdirSync(join(src, "src"), { recursive: true });
      writeFileSync(join(src, "rho.toml"), '[package]\nname = "app"\n');
      writeFileSync(
        join(src, "src", "app.rho"),
        ['import "std/math";', "", "pub fn abs2(x: i32) -> i32 {", "  math.abs(x)", "}", ""].join("\n"),
      );
      writeFileSync(
        join(src, "app.mjs"),
        ['import { abs2 } from "./src/app.rho";', "", "export const a = abs2;", ""].join("\n"),
      );
      const json = await webpackBuild(join(src, "app.mjs"), outDir("nostd"), "production");
      const text = json.errors.map((e) => e.message).join("\n");
      assert.ok(text.length > 0, "the build refuses the undeclared std import");
      assert.match(text, /imports 'std\/math'/);
      assert.match(text, /run 'rho add @play-rho\/std'/);
      assert.throws(() => rhoWebpackPlugin({ stdRoot: "/tmp/vendor" }), /unknown rhoWebpackPlugin option 'stdRoot'/);
      assert.throws(() => rhoWebpackPlugin({ manifest: "./rho.toml" }), /manifest.*renamed to 'config'/);
      // Declaring the route (and the install) compiles the same project.
      writeFileSync(
        join(src, "rho.toml"),
        '[package]\nname = "app"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n',
      );
      installPackage(src, "@play-rho/std", STD_PKG_ROOT);
      const withStd = await webpackBuild(join(src, "app.mjs"), outDir("withstd"), "production");
      assert.deepEqual(withStd.errors, [], `the declared-std build failed:\n${withStd.errors.map((e) => e.message).join("\n")}`);
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
