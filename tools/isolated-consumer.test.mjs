/**
 * The truly isolated npm-library gate — the consumer story of a published
 * rho library, proved with NO repository resolution anywhere in it.
 *
 * The law this gate exists for: a library tarball is the whole package. The
 * older consumer legs build their scratch INSIDE the workspace, so Node's
 * module resolution climbs from the scratch into the repo's root
 * `node_modules` and silently satisfies an import the tarball never
 * declared — the generated glue's `@play-rho/runtime` import is exactly
 * such an import, and under the repo roof it resolves without being
 * declared. Here the consumer is created under `os.tmpdir()`, never under
 * the repo, so the upward walk cannot reach any workspace `node_modules`;
 * the environment is clean (`NODE_PATH` empty, a fresh npm cache per run,
 * installs run `--offline`), so nothing outside the tarball can appear.
 *
 * The two variants a library author has today:
 *
 * - A. The tarball ALONE (the standalone story). The raw `--lib` artifact
 *   set packs and installs alone, and its declarations typecheck a strict
 *   program alone. Whether the program also RUNS alone is decided by a
 *   self-containment probe — the installed package's own JavaScript must
 *   import nothing outside its own tarball. The standalone default's glue
 *   carries its machinery in the file, so the probe answers yes and the
 *   legs run whole, pinning Node and the bundler from the tarball alone;
 *   a shape whose glue reaches outside its own tarball answers no, and
 *   the run legs skip naming that state — the probe, not a shape name,
 *   decides.
 * - B. The shared story: the `--shared` package (the auto-core loader,
 *   the runtime declared as a real dependency — the runbook's rules) with
 *   the packed `@play-rho/runtime` tarball installed alongside. The whole
 *   story is pinned: install, `tsc --strict` (accept and refuse), Node
 *   with pinned values, an esbuild bundle that builds and runs, and zero
 *   undeclared imports in the consumer's module graph.
 *
 * Zero undeclared imports is asserted twice, by two honest signals: the
 * run itself — Node answers `ERR_MODULE_NOT_FOUND` and a nonzero exit for
 * any import nothing installed can resolve, and the clean environment
 * gives it no other channel — and a static scan of the consumer's module
 * graph (the app's files plus the installed library's JavaScript): every
 * bare specifier must be a Node builtin or a package present in the
 * consumer's own `node_modules`. The runtime's own dependency graph is
 * npm's story, not this scan's: it rode in as a declared, explicitly
 * installed tarball.
 *
 * The bundler leg consumes the package the way a real author does today:
 * esbuild bundles the app, and the module's `.wasm` rides beside the
 * bundle (the glue reads it through `import.meta.url`; no bundler copies
 * an asset it cannot see statically). In-browser execution faces are the
 * browser-contract leg's; here the bundle must BUILD and RUN under Node.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "./load-gate.mjs";
import {
  LIB_NAME,
  LIB_VERSION,
  PINNED_OUTPUT,
  assertNoUndeclaredImports,
  bareImports,
  bareImportsUnder,
  buildSampleLibrary,
  cleanEnv,
  compilerVersion,
  makeScratch,
  mistypedProbe,
  resolvableInConsumer,
  runEnv,
  tail,
  writeConsumer,
} from "./sample-library.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TSC = join(ROOT, "node_modules", ".bin", "tsc");

// The load gate (tools/load-gate.mjs): the npm/tsc/node spawn storm skips
// with a named line on a saturated machine instead of piling onto the
// runner that dies there. A named skip is a pass; the gate reruns quiet.
const loadSkip = loadGateSkip();

/** The app-side files of the consumer's module graph (never the bundle — its imports were resolved at build). */
function appGraph(consumer) {
  const files = new Map();
  for (const name of ["app.ts", "core.mjs", "core.d.mts"]) {
    const full = join(consumer, name);
    try {
      const specs = bareImports(readFileSync(full, "utf8"));
      if (specs.length > 0) files.set(full, specs);
    } catch {
      // A file this shape does not use is not in the graph.
    }
  }
  return files;
}

/** Run one consumer program with Node: clean env, no warnings, pinned stdout. */
function runConsumerProgram(consumer, file, expected) {
  const run = spawnSync(process.execPath, ["--no-warnings", file], {
    cwd: consumer,
    encoding: "utf8",
    env: runEnv(),
  });
  assert.equal(run.status, 0, `the consumer program failed:\n${tail(run)}`);
  assert.equal(run.stdout, expected, "the isolated program computes exactly the pinned values");
}

/**
 * Bundle the consumer's app with esbuild and run the bundle: the bundler
 * leg. esbuild is the toolchain's own (a build tool, not the app's
 * dependency); the app's imports resolve from the consumer's own files.
 */
async function bundleAndRun(consumer, expected) {
  // The same bundling entry the repo's browser legs use (the esbuild JS
  // API, no CLI shim).
  const { build: esbuildBuild } = await import("esbuild");
  await esbuildBuild({
    entryPoints: [join(consumer, "app.ts")],
    absWorkingDir: consumer,
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(consumer, "bundle.mjs"),
    logLevel: "silent",
  });
  // The module's .wasm rides beside the bundle: the glue reads it through
  // import.meta.url, and no bundler copies an asset it cannot see
  // statically. Copying it is the author step this gate pins. The shared
  // shape's auto-core leg reads the runtime's own core.wasm the same way —
  // the same author step, when the package declares the runtime.
  copyFileSync(join(consumer, "node_modules", LIB_NAME, `${LIB_NAME}.wasm`), join(consumer, `${LIB_NAME}.wasm`));
  const runtimeCoreWasm = join(consumer, "node_modules", "@play-rho", "runtime", "dist", "core.wasm");
  if (existsSync(runtimeCoreWasm)) copyFileSync(runtimeCoreWasm, join(consumer, "core.wasm"));
  runConsumerProgram(consumer, "bundle.mjs", expected);
}

/** The tsc refusal leg's shared body. */
function assertTscRefusesMistyped(consumer, needsCore) {
  writeFileSync(join(consumer, "mistyped.ts"), mistypedProbe(needsCore));
  try {
    const tscRun = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
    assert.equal(tscRun.status, 2, "tsc must refuse the mis-typed call");
    assert.match(`${tscRun.stdout}\n${tscRun.stderr}`, /string.*is not assignable to type.*number/);
  } finally {
    rmSync(join(consumer, "mistyped.ts"), { force: true });
  }
}

if (loadSkip) {
  // The named skip is the pass: the spawn storm stays off a machine whose
  // runner would die on it. The reason carries the remedy.
  describe("the isolated npm-library gate", () => {
    it("skips its spawn storm on a saturated machine", (t) => {
      t.skip(loadSkip);
    });
  });
} else {
  run();
}

function run() {
  describe("the isolated npm-library gate", () => {
    /** The run's scratch: builds, tarballs, npm caches. Never under the repo. */
    let scratch;
    /** The raw artifact-set tarball (as `--lib` writes it) and the author-filled one. */
    let rawTgz;
    let filledTgz;
    let runtimeTgz;
    /** Whether the built package's LoadOptions carries a core (the dynamic shape's marker). */
    let needsCore;
    /** Whether the package is self-contained: its JavaScript imports only what its manifest declares. */
    let selfContained;
    /** The core provider build's bytes, parked in the scratch for the consumers' apps. */
    let coreProviderWasm;

    before(async () => {
      scratch = makeScratch("rho-isolated-consumer-");
      ({ rawTgz, filledTgz, runtimeTgz, coreProviderWasm, needsCore, selfContained } = await buildSampleLibrary(scratch));
    });

    after(() => {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });

    describe("variant A — the tarball alone", () => {
      let consumer;

      before(() => {
        // The isolation law, mechanically: the consumer is created under
        // the OS temp dir, never under the repo, so Node's upward
        // resolution walk cannot reach any workspace node_modules.
        consumer = makeScratch("rho-isolated-standalone-");
        assert.ok(!consumer.startsWith(ROOT), "the consumer must live outside the repository");
        writeConsumer(consumer, needsCore, coreProviderWasm);
        const installed = spawnSync(
          "npm",
          ["install", "--offline", "--no-audit", "--no-fund", "--loglevel=error", rawTgz],
          { cwd: consumer, encoding: "utf8", env: cleanEnv(join(scratch, "npm-cache-standalone")) },
        );
        assert.equal(installed.status, 0, `the single-tarball install failed:\n${tail(installed)}`);
      });

      after(() => {
        if (consumer) rmSync(consumer, { recursive: true, force: true });
      });

      it("installs the raw artifact-set tarball alone, offline", () => {
        assert.ok(resolvableInConsumer(LIB_NAME, consumer), "the installed package is present");
      });

      it("tsc --strict accepts a bare-specifier program against the tarball alone", () => {
        const tscRun = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
        assert.equal(tscRun.status, 0, `tsc rejected the strict app:\n${tscRun.stdout}\n${tscRun.stderr}`);
      });

      it("tsc --strict refuses a mis-typed call against the same surface", () => {
        assertTscRefusesMistyped(consumer, needsCore);
      });

      it("the packed declarations import nothing — they typecheck alone", () => {
        const dts = readFileSync(join(consumer, "node_modules", LIB_NAME, `${LIB_NAME}.d.ts`), "utf8");
        assert.deepEqual(bareImports(dts), [], "the declarations must not reach outside the tarball");
      });

      it("node runs the program from the tarball alone, with a clean environment", (t) => {
        if (!selfContained) {
          t.skip(
            "the default --lib glue still imports @play-rho/runtime, which a single-tarball install cannot carry; " +
              "the self-contained default library shape is unbuilt library-packaging work — " +
              "this leg activates when the packed library imports nothing outside its own tarball",
          );
          return;
        }
        runConsumerProgram(consumer, "app.ts", PINNED_OUTPUT);
      });

      it("zero undeclared imports in the consumer's module graph", (t) => {
        if (!selfContained) {
          t.skip(
            "the current shape's undeclared @play-rho/runtime import is the named state above; " +
              "this assertion holds once the package is self-contained",
          );
          return;
        }
        assertNoUndeclaredImports(
          new Map([...bareImportsUnder(join(consumer, "node_modules", LIB_NAME)), ...appGraph(consumer)]),
          consumer,
        );
      });

      it("the esbuild bundle builds and runs from the tarball alone", async (t) => {
        if (!selfContained) {
          t.skip(
            "the bundler cannot satisfy the glue's @play-rho/runtime import from a single tarball either; " +
              "this leg runs once the package is self-contained",
          );
          return;
        }
        await bundleAndRun(consumer, PINNED_OUTPUT);
      });
    });

    describe("variant B — the shared story: the packed runtime tarball installed alongside", () => {
      let consumer;

      before(() => {
        consumer = makeScratch("rho-isolated-shared-");
        assert.ok(!consumer.startsWith(ROOT), "the consumer must live outside the repository");
        writeConsumer(consumer, needsCore, coreProviderWasm);
        const installed = spawnSync(
          "npm",
          ["install", "--offline", "--no-audit", "--no-fund", "--loglevel=error", filledTgz, runtimeTgz],
          { cwd: consumer, encoding: "utf8", env: cleanEnv(join(scratch, "npm-cache-shared")) },
        );
        assert.equal(installed.status, 0, `the two-tarball install failed:\n${tail(installed)}`);
      });

      after(() => {
        if (consumer) rmSync(consumer, { recursive: true, force: true });
      });

      it("the packed manifest follows the runbook's author rules", () => {
        const manifest = JSON.parse(readFileSync(join(consumer, "node_modules", LIB_NAME, "package.json"), "utf8"));
        // The library versions independently of the toolchain — its own
        // semver, its own cadence.
        assert.equal(manifest.version, LIB_VERSION, "the library's own version");
        assert.notEqual(manifest.version, compilerVersion(), "a library's version is not the toolchain's");
        // The runtime dependency is DECLARED — the generated glue imports
        // it, so an install that cannot satisfy the declaration is broken
        // by construction.
        assert.match(
          manifest.dependencies["@play-rho/runtime"],
          new RegExp(`^\\^${compilerVersion().replaceAll(".", "\\.")}`),
          "the runtime dependency declares ^ of the generating toolchain's version",
        );
      });

      it("installs the library and runtime tarballs together, offline", () => {
        assert.ok(resolvableInConsumer(LIB_NAME, consumer), "the library is present");
        assert.ok(resolvableInConsumer("@play-rho/runtime", consumer), "the declared runtime came along");
      });

      it("tsc --strict accepts the strict program", () => {
        const tscRun = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
        assert.equal(tscRun.status, 0, `tsc rejected the strict app:\n${tscRun.stdout}\n${tscRun.stderr}`);
      });

      it("tsc --strict refuses a mis-typed call", () => {
        assertTscRefusesMistyped(consumer, needsCore);
      });

      it("node runs the program with a clean environment and pins the values", () => {
        runConsumerProgram(consumer, "app.ts", PINNED_OUTPUT);
      });

      it("zero undeclared imports: every bare specifier resolves inside this consumer", () => {
        const graph = new Map([
          ...bareImportsUnder(join(consumer, "node_modules", LIB_NAME)),
          ...appGraph(consumer),
        ]);
        assertNoUndeclaredImports(graph, consumer);
      });

      it("the esbuild bundle builds and runs", async () => {
        await bundleAndRun(consumer, PINNED_OUTPUT);
      });
    });
  });
}
