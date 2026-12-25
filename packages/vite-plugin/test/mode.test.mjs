/**
 * Tests of the host's MODE law at the vite plugin:
 *
 * - a vite project with `[profiles.dev] debug = true` and no plugin options
 *   compiles its .rho files with overflow traps under the dev server (an
 *   overflow raises `integer overflow at <file>:<line>:<col>` — the glue's
 *   debug carry rendering the trap record and the shadow stack), and
 *   byte-identical release output under `vite build`;
 * - `NODE_ENV=development vite build` turns debug on with an INFO line
 *   naming the source;
 * - `NODE_ENV=production` over a manifest with `[build] debug = true` prints
 *   the WARNING naming the cost and the fix, and `strict: true` fails the
 *   build;
 * - an undeclared std import refuses with the declaration-and-install
 *   cure, and the removed `stdRoot` spelling is refused as an unknown
 *   option;
 * - an explicit `mode`/`debug` option beats every manifest layer;
 * - the manifest's `[web.views]` applies under vite (the manifest read
 *   includes it).
 *
 * The Chrome leg (browser.test.mjs) pins the in-page console shape of the
 * dev trap and the page-unload leak report; everything here runs in Node.
 *
 * A final block pins the release overflow opt-in: the manifest's
 * `[build] overflow = "trap"` reaches the vite compiles in every mode —
 * the wasm bytes carry the checks and the rho_abi record — while the glue
 * keeps the release shape (no debug carry), and a `[profiles.release]`
 * override restores the wrap law byte for byte.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, createServer } from "vite";
import { readRhoAbi } from "@play-rho/compiler";
import { rhoPlugin } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";
import { installPackage, STD_PKG_ROOT } from "../../cli/test/std-fixture.mjs";

const FIXTURE = new URL("./fixture", import.meta.url).pathname;

/**
 * An app project written into a fresh dir: rho.toml's extra sections, the
 * .rho sources (an exporting surface plus a padded overflow chain), and a
 * JS entry calling the overflow. `overflowing` names the export the entry
 * calls (it traps under a debug build and wraps under release).
 */
function makeApp(dir, { manifest = "", debugOption, modeOption, stdOption, strict } = {}) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "rho.toml"), `[package]\nname = "app"\n${manifest}`);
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
      "pub fn twice(x: i32) -> i32 {",
      "  x * 2",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  const options = [
    ...(debugOption !== undefined ? [`debug: ${JSON.stringify(debugOption)}`] : []),
    ...(modeOption !== undefined ? [`mode: ${JSON.stringify(modeOption)}`] : []),
    ...(stdOption !== undefined ? [`std: ${JSON.stringify(stdOption)}`] : []),
    ...(strict ? ["strict: true"] : []),
  ].join(", ");
  writeFileSync(
    join(dir, "index.mjs"),
    [
      `import { overflow, twice } from "./src/app.rho";`,
      ``,
      `export const doubled = await twice(21);`,
      ``,
      `export function boom() {`,
      `  return overflow(1);`,
      `}`,
      ``,
      `export const pluginOptions = { ${options} };`,
      ``,
    ].join("\n"),
  );
  return join(dir, "index.mjs");
}

/**
 * Run `body` with NODE_ENV controlled: vite's own calls mutate the shared
 * process env (a dev server permanently sets NODE_ENV=development), and the
 * mode law keys on it — every scenario here states its env explicitly.
 */
async function withEnv(env, body) {
  const saved = process.env.NODE_ENV;
  if (env === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = env;
  try {
    return await body();
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;
  }
}

/** A vite build with one logger capturing every line, resolving the wasm bytes. */
async function buildApp(root, input, pluginOptions, env = undefined) {
  const lines = [];
  const logger = {
    info: (m) => lines.push("info: " + m),
    warn: (m) => lines.push("warn: " + m),
    error: (m) => lines.push("error: " + m),
    warnOnce: (m) => lines.push("warn: " + m),
    errorOnce: (m) => lines.push("error: " + m),
    clearScreen: () => {},
    hasWarned: () => false,
    hasErrorLogged: () => false,
  };
  const outDir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-mode-"));
  try {
    await withEnv(env, async () => {
      await build({
        root,
        logLevel: "silent",
        customLogger: logger,
        plugins: [rhoPlugin(pluginOptions)],
        build: {
          outDir,
          emptyOutDir: true,
          target: "es2022",
          rollupOptions: { input, output: { entryFileNames: "[name].js" }, preserveEntrySignatures: "strict" },
        },
      });
    });
  } catch (err) {
    return { failed: err, lines, outDir };
  }
  const assets = readdirSync(join(outDir, "assets"));
  const wasmName = assets.find((a) => a.endsWith(".wasm"));
  return {
    failed: undefined,
    lines,
    outDir,
    wasmBytes: wasmName === undefined ? undefined : readFileSync(join(outDir, "assets", wasmName)),
  };
}

/** The dev server's answer: what the served module's boom() throws. */
async function serveBoom(root, pluginOptions) {
  const server = await createServer({
    root,
    logLevel: "silent",
    plugins: [rhoPlugin(pluginOptions)],
    server: { middlewareMode: true, hmr: false },
  });
  try {
    const mod = await server.ssrLoadModule("/index.mjs");
    try {
      await mod.boom();
      return { trapped: false, message: "", stack: "" };
    } catch (err) {
      return {
        trapped: true,
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? (err.stack ?? "") : String(err),
      };
    }
  } finally {
    await server.close();
  }
}

describe("@play-rho/vite-plugin: the host's mode decides debug", () => {
  it("a [profiles.dev] debug = true project traps under vite serve with no plugin options — the glue renders the trap and the shadow stack", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-devprof-"));
    try {
      makeApp(dir, { manifest: "[profiles.dev]\ndebug = true\n" });
      const served = await serveBoom(dir, {});
      assert.ok(served.trapped, "the debug build's overflow check traps under the dev server");
      assert.match(served.message, /integer overflow at src\/app\.rho:44:3/, `the trap renders located:\n${served.message}`);
      // The one-typed-error law's debug carrier (declaration polish slice 4):
      // the message carries the record's located words, the SHADOW STACK
      // rides the error's stack (the frames' home beside the structured
      // `at`), not folded into the message text.
      assert.match(served.stack, /at overflow \(src\/app\.rho:48:3\)/, `the shadow stack renders on the error's stack:\n${served.stack}`);
      // The plain surface still answers: the dev compile is otherwise the
      // same module.
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        const mod = await server.ssrLoadModule("/index.mjs");
        assert.equal(await mod.doubled, 42);
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("release output is byte-identical: [profiles.dev] debug = true must not leak into vite build", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-rel-"));
    try {
      // One project, built twice in place (the compile embeds the source
      // path for the trap record's labels, so a byte-identity pin stays
      // within one directory): first without the dev profile, then with it.
      // The release bytes must not move.
      makeApp(dir, {});
      const plain = await buildApp(dir, join(dir, "index.mjs"), {});
      assert.equal(plain.failed, undefined, `${plain.failed?.message ?? ""}${plain.lines.join("\n")}`);
      makeApp(dir, { manifest: "[profiles.dev]\ndebug = true\n" });
      const withProfile = await buildApp(dir, join(dir, "index.mjs"), {});
      assert.equal(withProfile.failed, undefined, `${withProfile.failed?.message ?? ""}${withProfile.lines.join("\n")}`);
      assert.ok(plain.wasmBytes && withProfile.wasmBytes, "the wasm asset emitted");
      assert.deepEqual(withProfile.wasmBytes, plain.wasmBytes, "release output identical with and without the dev profile");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("NODE_ENV=development vite build turns debug on with an INFO line naming the source", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-devbuild-"));
    const plain = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-devbuild-b-"));
    try {
      makeApp(dir, { manifest: "[profiles.dev]\ndebug = true\n" });
      makeApp(plain, {});
      const dev = await buildApp(dir, join(dir, "index.mjs"), {}, "development");
      const rel = await buildApp(plain, join(plain, "index.mjs"), {}, undefined);
      assert.equal(dev.failed, undefined, `${dev.failed?.message ?? ""}`);
      assert.match(
        dev.lines.join("\n"),
        /rho: vite: mode dev \(NODE_ENV=development\); profile 'dev' \(\[profiles\.dev\] over \[build\]\)/,
        `the INFO line names the mode, the signal and the profile:\n${dev.lines.join("\n")}`,
      );
      assert.ok(dev.wasmBytes, "the wasm asset emitted");
      assert.notDeepEqual(dev.wasmBytes, rel.wasmBytes, "the dev build differs from the release build");
      // The built bundle's own overflow traps with the debug carry's
      // rendering: run the chunk in Node and call boom().
      const outfile = join(dev.outDir, "index.js");
      const mod = await import(`${outfile}?dev-build`);
      assert.ok(mod.boom, "the built module exports the entry's surface");
      await assert.rejects(
        () => mod.boom(),
        (err) => /integer overflow at src\/app\.rho:44:3/.test(err.message),
        "the built bundle traps with the debug carry",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      rmSync(plain, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("NODE_ENV=production over [build] debug = true prints the WARNING; strict: true fails the build", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-prod-"));
    try {
      makeApp(dir, { manifest: "[build]\ndebug = true\n" });
      const warned = await buildApp(dir, join(dir, "index.mjs"), {}, "production");
      assert.equal(warned.failed, undefined, `${warned.failed?.message ?? ""}`);
      assert.match(
        warned.lines.join("\n"),
        /rho: warning: release build with debug = true — .*set debug = false in \[profiles\.release\] or drop the override/,
        `the WARNING names the cost and the fix:\n${warned.lines.join("\n")}`,
      );
      const strict = await buildApp(dir, join(dir, "index.mjs"), { strict: true }, "production");
      assert.ok(strict.failed, "strict: true fails the build");
      assert.match(strict.failed.message, /release build with debug = true/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("an undeclared std import refuses with the declaration-and-install cure; a declared one compiles", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-nostd-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      // No [dependencies] table: the std route is not the project's.
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "app"\n');
      writeFileSync(
        join(dir, "src", "app.rho"),
        ['import "std/math";', "", "pub fn tagged(x: i32) -> i32 {", "  math.abs(x)", "}", ""].join("\n"),
      );
      writeFileSync(join(dir, "index.mjs"), 'import { tagged } from "./src/app.rho";\nexport const t = tagged;\n');
      const out = await buildApp(dir, join(dir, "index.mjs"), {});
      assert.ok(out.failed, "the build refuses the undeclared std import");
      assert.match(out.failed.message, /imports 'std\/math'/);
      assert.match(out.failed.message, /declare it in rho\.toml's \[dependencies\]/, "the cure names the entry");
      assert.match(out.failed.message, /npm install @play-rho\/std/, "the cure names the install");
      // Declaring the route (and the install) compiles the same project.
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "app"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n',
      );
      installPackage(dir, "@play-rho/std", STD_PKG_ROOT);
      const withStd = await buildApp(dir, join(dir, "index.mjs"), {});
      assert.equal(withStd.failed, undefined, `${withStd.failed?.message ?? ""}`);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the removed stdRoot spelling is refused as an unknown option; unknown keys refuse", () => {
    assert.throws(() => rhoPlugin({ stdRoot: "/tmp/vendor-std" }), /unknown rhoPlugin option 'stdRoot'/);
    assert.throws(() => rhoPlugin({ nope: true }), /unknown rhoPlugin option 'nope' — known keys:/);
  });

  it("an explicit debug option beats every manifest layer; mode: release over [profiles.dev] stays clean", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-explicit-"));
    try {
      makeApp(dir, { manifest: "[profiles.dev]\ndebug = true\n" });
      // debug: false in the dev server: the release shape, no traps, and
      // the decision line names the explicit override.
      const served = await serveBoom(dir, { debug: false });
      assert.ok(!served.trapped, "debug: false overrides [profiles.dev] debug = true (the release shape wraps)");
      // mode: release in the dev server: the mode-mapped profile is
      // [profiles.release] (absent), [build] stands, and the dev profile
      // stays out.
      const servedRelease = await serveBoom(dir, { mode: "release" });
      assert.ok(!servedRelease.trapped, "mode: release does not select [profiles.dev]");
      // mode: dev under NODE_ENV=production: the dev profile selects and
      // the traps arm.
      const servedForced = await serveBoom(dir, { mode: "dev" });
      assert.ok(servedForced.trapped, "mode: dev selects [profiles.dev]");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the manifest's [web.views] applies under vite — a viewable result crosses as a typed array over module memory", async () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-views-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        [
          "[package]",
          'name = "app"',
          "",
          "[web.views]",
          "kernel = true",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "src", "app.rho"),
        ["pub fn kernel(data: Bytes) -> Bytes {", "  data", "}", "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
      );
      writeFileSync(join(dir, "index.mjs"), 'import { kernel } from "./src/app.rho";\nexport const k = kernel;\n');
      const server = await createServer({
        root: dir,
        logLevel: "silent",
        plugins: [rhoPlugin()],
        server: { middlewareMode: true, hmr: false },
      });
      try {
        const mod = await server.ssrLoadModule("/index.mjs");
        const bytes = new Uint8Array([1, 2, 3, 4]);
        const out = await mod.k(bytes);
        assert.ok(out instanceof Uint8Array, `the viewable result crosses as a view (got ${out?.constructor?.name})`);
        assert.equal(out.length, 4);
        assert.deepEqual([...out], [1, 2, 3, 4]);
      } finally {
        await server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("@play-rho/vite-plugin: the release overflow opt-in rides the manifest", () => {
  it("[build] overflow = \"trap\" reaches the vite compiles in every mode; the wasm carries the checks and records the policy", async () => {
    // Under the repo's scratch root, not the OS temp dir: the served dev
    // module imports @play-rho/runtime (the glue's own imports), and a
    // bare specifier resolves from the project's node_modules chain —
    // which the OS temp dir has none of.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-vite-ovtrap-"));
    try {
      makeApp(dir, { manifest: '[build]\noverflow = "trap"\n' });
      // The dev server compiles with the check on: boom() throws. No debug
      // instrument rides along, so the glue carries no located rendering —
      // the bare engine trap, the same shape every release trap takes.
      const served = await serveBoom(dir, {});
      assert.ok(served.trapped, "the opt-in's overflow check traps under the dev server");
      assert.doesNotMatch(served.message, /integer overflow at/, "no debug carry: the glue stays the release shape");
      assert.doesNotMatch(served.message, /at overflow \(/, "no shadow stack under the trap line");
      // The release build carries the checks in the bytes and records the
      // policy; the plain release build wraps instead. The compile embeds
      // the source path, so the byte-identity pin builds in place: one
      // directory, three manifests.
      const opted = await buildApp(dir, join(dir, "index.mjs"), {}, "production");
      assert.equal(opted.failed, undefined, `${opted.failed?.message ?? ""}${opted.lines.join("\n")}`);
      assert.ok(opted.wasmBytes, "the wasm asset emitted");
      // The recording follows the whole import section (the host-surface
      // landing's mover): the status-returning main's _start wrapper
      // imports proc_exit, so both builds record wasi-streams, the policy
      // name appending after the host group.
      assert.deepEqual(readRhoAbi(new Uint8Array(opted.wasmBytes))?.capabilities, ["wasi-streams", "overflow-trap"]);
      makeApp(dir, {});
      const plainBuild = await buildApp(dir, join(dir, "index.mjs"), {}, "production");
      assert.equal(plainBuild.failed, undefined, `${plainBuild.failed?.message ?? ""}`);
      assert.deepEqual(readRhoAbi(new Uint8Array(plainBuild.wasmBytes))?.capabilities, ["wasi-streams"]);
      assert.notDeepEqual(opted.wasmBytes, plainBuild.wasmBytes, "the opt-in changes the release bytes");

      // A [profiles.release] override restores the wrap law byte for byte
      // — the profile layers over [build] exactly as debug's does.
      makeApp(dir, { manifest: '[build]\noverflow = "trap"\n\n[profiles.release]\noverflow = "wrap"\n' });
      const overridden = await buildApp(dir, join(dir, "index.mjs"), {}, "production");
      assert.equal(overridden.failed, undefined, `${overridden.failed?.message ?? ""}${overridden.lines.join("\n")}`);
      assert.deepEqual(overridden.wasmBytes, plainBuild.wasmBytes, "the override restores the release bytes");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
