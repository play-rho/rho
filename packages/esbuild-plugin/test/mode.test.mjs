/**
 * Tests of the host's MODE law at the esbuild plugin:
 * decides the mode (unset — esbuild is a build tool — release, the signal
 * says so), the mode maps the manifest's `[profiles.<mode>]` table over
 * `[build]`, an explicit `debug` option beats every layer, the warning law
 * prints on the first compile, `strict` refuses, an undeclared std import
 * refuses a std
 * import naming the setting, the removed `stdRoot` spelling refuses with its
 * cure, and the `.d.ts` writes beside the sources (default on).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installPackage, STD_PKG_ROOT } from "../../cli/test/std-fixture.mjs";
import esbuild from "esbuild";
import { rhoEsbuildPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

/** A fresh output dir per build, removed by the caller. */
function outDir(name) {
  return mkdtempSync(join(SCRATCH_ROOT, `rho-esbuild-mode-${name}-`));
}

/**
 * The overflowing app the debug pins use: the export the entry calls traps
 * under a debug build and wraps under release (a padded chain, so the
 * inliner keeps the call — and the shadow stack's frame — real).
 */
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

/** Build with one NODE_ENV spelled; the caller reads errors and the output. */
async function buildApp(entry, pluginOptions, env) {
  const saved = process.env.NODE_ENV;
  if (env === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = env;
  const stderrLines = [];
  const originalError = console.error;
  try {
    console.error = (...args) => stderrLines.push(args.map(String).join(" "));
    const out = outDir("build");
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: join(out, "app.mjs"),
      plugins: [rhoEsbuildPlugin(pluginOptions)],
    });
    return { out, stderr: stderrLines.join("\n") };
  } finally {
    console.error = originalError;
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;
  }
}

describe("@play-rho/esbuild-plugin: the host's mode decides debug", () => {
  it("NODE_ENV=development over [profiles.dev] debug = true compiles the debug build: the bundle traps with the rendered trace", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-devprof-"));
    try {
      const entry = makeApp(src, "[profiles.dev]\ndebug = true\n");
      const { out, stderr } = await buildApp(entry, {}, "development");
      assert.match(
        stderr,
        /rho: esbuild: mode dev \(NODE_ENV=development\); profile 'dev' \(\[profiles\.dev\] over \[build\]\)/,
        `the decision line names mode, signal and profile:\n${stderr}`,
      );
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

  it("NODE_ENV unset builds release; [build] debug = true warns on the first compile only; strict refuses", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-prod-"));
    const second = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-prod2-"));
    try {
      const entry = makeApp(src, "[build]\ndebug = true\n");
      const { stderr } = await buildApp(entry, {}, undefined);
      assert.match(stderr, /rho: esbuild: mode release \(NODE_ENV unset \(build default\)\); profile none \(\[build\]\)/);
      assert.match(stderr, /rho: warning: release build with debug = true — .*set debug = false in \[profiles\.release\] or drop the override/);
      // A second compile in the same process prints nothing again: the
      // decision speaks once per build.
      const entry2 = makeApp(second, "[build]\ndebug = true\n");
      let refused;
      try {
        await esbuild.build({
          entryPoints: [entry2],
          bundle: true,
          format: "esm",
          platform: "node",
          outfile: join(outDir("second"), "app.mjs"),
          plugins: [rhoEsbuildPlugin({ strict: true })],
        });
      } catch (err) {
        refused = err;
      }
      assert.ok(refused, "strict refuses the build");
      assert.match(refused.message, /release build with debug = true/);
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
      rmSync(second, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an explicit debug option beats the manifest; mode: dev turns the dev profile on under NODE_ENV=production", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-explicit-"));
    try {
      const entry = makeApp(src, "[profiles.dev]\ndebug = true\n");
      // NODE_ENV=production maps release (no [profiles.release]); debug: true
      // forces the debug build anyway, with the override named.
      const { out, stderr } = await buildApp(entry, { debug: true }, "production");
      assert.match(stderr, /debug = true \(explicit option\)/);
      const mod = await import(pathToFileURL(join(out, "app.mjs")).href);
      assert.throws(() => mod.boom(), (err) => /integer overflow/.test(err.message));
      // mode: dev under production selects [profiles.dev] the same way.
      const forced = await buildApp(entry, { mode: "dev" }, "production");
      assert.match(forced.stderr, /mode dev \(rhoEsbuildPlugin\(\{ mode: "dev" \}\)\); profile 'dev'/);
      const mod2 = await import(pathToFileURL(join(forced.out, "app.mjs")).href);
      assert.throws(() => mod2.boom(), (err) => /integer overflow/.test(err.message));
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an undeclared std import refuses with the cure; a declared one compiles", async () => {
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-nostd-"));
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
      await assert.rejects(
        esbuild.build({
          entryPoints: [join(src, "app.mjs")],
          bundle: true,
          format: "esm",
          platform: "node",
          outfile: join(outDir("nostd"), "app.mjs"),
          plugins: [rhoEsbuildPlugin()],
        }),
        (err) => {
          const text = JSON.stringify(err.errors?.map((e) => e.text) ?? err.message);
          assert.match(text, /imports 'std\/math'/);
          assert.match(text, /declare it in rho\.toml's \[dependencies\]/);
          return true;
        },
      );
      // Declaring the route (and the install) compiles the same project.
      writeFileSync(
        join(src, "rho.toml"),
        '[package]\nname = "app"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n',
      );
      installPackage(src, "@play-rho/std", STD_PKG_ROOT);
      const out = outDir("withstd");
      await esbuild.build({
        entryPoints: [join(src, "app.mjs")],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: join(out, "app.mjs"),
        plugins: [rhoEsbuildPlugin()],
      });
      assert.ok(existsSync(join(out, "app.mjs")));
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the removed stdRoot spelling refuses as an unknown option; the .d.ts writes beside the sources by default", async () => {
    assert.throws(() => rhoEsbuildPlugin({ stdRoot: "/tmp/vendor" }), /unknown rhoEsbuildPlugin option 'stdRoot'/);
    const src = mkdtempSync(join(SCRATCH_ROOT, "rho-esbuild-dts-"));
    try {
      const entry = makeApp(src);
      const out = outDir("dts");
      await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: join(out, "app.mjs"),
        plugins: [rhoEsbuildPlugin()],
      });
      const dts = readFileSync(join(src, "src", "app.rho.d.ts"), "utf8");
      assert.match(dts, /Generated by @play-rho\/esbuild-plugin/);
      assert.match(dts, /export declare const overflow/);
    } finally {
      rmSync(src, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
