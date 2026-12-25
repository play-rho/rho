/**
 * Black-box tests of `rho build --lib --shared` (and `--both`) — the
 * auto-core shared library shape: the artifact set whose loader makes
 * `options.core` optional and creates the default core through the runtime
 * package's `createCore` when the call omits it. The pins:
 *
 * - the artifact set: the loader text carries the auto-core leg, the
 *   declarations make `core` optional, the package skeleton declares the
 *   `@play-rho/runtime` dependency and names the shared marker;
 * - the zero-configuration load: no options, no runtime import, real calls
 *   across the boundary, zero live objects — in a workspace scratch AND in
 *   a fresh os.tmpdir() consumer whose only inputs are two packed tarballs
 *   (the library and the runtime package it declares);
 * - the explicit override stays the same law: an `options.core` from the
 *   runtime's `createCore` works, a foreign core with the wrong
 *   major/minor is refused naming both sides;
 * - write/read/imports pass through: a print a CORE helper formats lands
 *   on the caller's write (the auto-created core binds the loader's
 *   sinks), a host extern reaches the module;
 * - two shared libraries in one app both call correctly, each defaulting
 *   to its own core instance, and both compose over ONE host-managed core
 *   with the shared bump heap raised, never rewound;
 * - a Node worker thread loads the shared library the same zero-config
 *   way (the browser bundled + worker legs ride tools/browser-contract);
 * - `--both` ships both flavors in one package: the auto-core loader at
 *   exports ".", the explicit-core loader at "./core", one wasm and one
 *   abi.json under both.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readRhoAbi, RHO_ABI_MAJOR, RHO_ABI_MINOR, RHO_CORE_MAJOR, RHO_CORE_MINOR } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-libshared-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * npm's environment for one scratch dir: the cache lives under it, so a
 * hermetic run never needs a writable ~/.npm.
 */
const npmEnv = (dir) => ({ ...process.env, npm_config_cache: join(dir, "npm-cache") });

/** A printing, computing library: the print rides the core's rho_print helper. */
const GREETER = [
  "pub fn greet(name: string) -> string {",
  "  \"hello \" + name",
  "}",
  "",
  "pub fn shout(text: string) {",
  "  print(text + \"!\");",
  "}",
  "",
  "pub fn twice(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
].join("\n");

/** The second library of the two-libs legs: no prints, its own surface. */
const COUNTER = [
  "pub fn bump(x: i32) -> i32 {",
  "  x + 1",
  "}",
  "",
].join("\n");

/** Build one library with the real CLI; returns the package directory. */
function buildLib(dir, name, source, ...flags) {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
  writeFileSync(join(project, "src", "main.rho"), source);
  const run = rhoIn(project, "build", "--lib", ...flags, "--out", "dist");
  assert.equal(run.status, 0, `--lib build of ${name} failed:\n${run.stderr}`);
  return join(project, "dist");
}

/** Pack one package directory (built lib, or the runtime itself); returns the tarball path. */
function packLib(dir, work) {
  mkdirSync(join(work, "tarballs"), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const tarballName = `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(work, "tarballs")], {
    cwd: dir,
    encoding: "utf8",
    env: npmEnv(work),
  });
  assert.equal(packed.status, 0, `npm pack of ${manifest.name} failed:\n${packed.stderr}`);
  return join(work, "tarballs", tarballName);
}

describe("rho build --lib --shared", () => {
  it("writes the artifact set whose loader makes the core optional and the package declares the runtime", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--shared");
      for (const file of ["greeter.wasm", "greeter.js", "greeter.d.ts", "greeter.abi.json", "package.json"]) {
        assert.ok(readFileSync(join(dist, file)).length > 0, `dist/${file} must exist and be non-empty`);
      }
      const manifest = JSON.parse(readFileSync(join(dist, "package.json"), "utf8"));
      // The dependency declaration: the loader's bare "@play-rho/runtime"
      // import resolves in a fresh consumer's install because the skeleton
      // names the package and the range — the version this build's runtime
      // carries, caret-pinned.
      const runtimeManifest = JSON.parse(
        readFileSync(fileURLToPath(new URL("../node_modules/@play-rho/runtime/package.json", import.meta.url)), "utf8"),
      );
      assert.deepEqual(manifest.dependencies, { "@play-rho/runtime": `^${runtimeManifest.version}` });
      // No toolchain marker: the shipped entry IS the flavor, and the
      // wasm's own rho_abi section is the ABI record — the pair and the
      // core requirement the build answered, readable from the artifact.
      const abi = readRhoAbi(readFileSync(join(dist, "greeter.wasm")));
      assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
      assert.equal(manifest.rho, undefined, "the generated package document carries no marker");
      // The loader's auto-core leg: the import list carries createCore, and
      // the load body acquires a default core when the call omits one.
      const loader = readFileSync(join(dist, "greeter.js"), "utf8");
      assert.match(loader, /import \{[^}]*createCore[^}]*\} from "@play-rho\/runtime";/);
      assert.match(loader, /CORE = await createCore\(\{ write, read \}\);/);
      // The declarations: core optional, the same CoreExports interface.
      const dts = readFileSync(join(dist, "greeter.d.ts"), "utf8");
      assert.match(dts, /export interface GreeterLoadOptions \{/);
      assert.match(dts, /  core\?: GreeterCoreExports;/);
      assert.match(dts, /export interface GreeterCoreExports \{/);
      // The abi.json is the same fourth artifact the dynamic shape writes.
      const abiJson = JSON.parse(readFileSync(join(dist, "greeter.abi.json"), "utf8"));
      assert.equal(abiJson.link, "dynamic");
      assert.deepEqual(abiJson.core, { major: RHO_CORE_MAJOR, minor: RHO_CORE_MINOR, importKey: "rho.core" });
    });
  });

  it("loads with no options and no runtime import, calls correctly, and reports zero live objects", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--shared");
      const mod = await import(pathToFileURL(join(dist, "greeter.js")).href);
      const lib = await mod.default();
      assert.equal(typeof lib.twice(21), "number");
      assert.equal(lib.twice(21), 42);
      assert.equal(lib.greet("shared"), "hello shared");
      assert.equal(lib.liveObjects(), 0, "clean calls leave the heap empty");
      // A second zero-config load: one core instance per library load (the
      // independently-published law), both served by the same compiled
      // module the runtime caches.
      const second = await mod.default();
      assert.equal(second.twice(3), 6);
      assert.equal(second.liveObjects(), 0);
    });
  });

  it("the loader's write rides the auto-created core: a print a core helper formats lands on the caller's sink", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--shared");
      const mod = await import(pathToFileURL(join(dist, "greeter.js")).href);
      const sink = [];
      const lib = await mod.default({ write: (text, fd) => sink.push([fd, text]) });
      // shout prints through the module's rho_print import — the core's
      // helper body — which formats and calls the CORE's fd_write, the
      // shim the auto-acquired core bound from this call's write.
      lib.shout("through the core");
      assert.deepEqual(sink, [[1, "through the core!"]]);
      // The default sink discards: a write-less load stays quiet and clean.
      const quiet = await mod.default();
      quiet.shout("quiet");
      assert.equal(quiet.liveObjects(), 0);
    });
  });

  it("an explicit options.core stays the override: a createCore core works, a foreign core is refused by name", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--shared");
      const mod = await import(pathToFileURL(join(dist, "greeter.js")).href);
      const runtime = await import("@play-rho/runtime");
      const core = await runtime.createCore();
      const lib = await mod.default({ core });
      assert.equal(lib.twice(5), 10);
      assert.equal(lib.liveObjects(), 0);
      // A foreign core: the real functions, another identity — the same
      // named refusal the explicit flavor keeps.
      const { major, minor } = readRhoAbi(readFileSync(join(dist, "greeter.wasm"))).coreVersion;
      const foreign = { ...core, __rho_core_version: () => (BigInt(major + 1) << 32n) | BigInt(minor) };
      await assert.rejects(
        () => mod.default({ core: foreign }),
        (err) => {
          assert.ok(err instanceof TypeError, "the refusal is a TypeError");
          assert.match(err.message, /core major mismatch/);
          assert.match(err.message, new RegExp(`major ${major}\\b`), "the module's required major is named");
          assert.match(err.message, new RegExp(`major ${major + 1}\\b`), "the offered core's major is named");
          return true;
        },
      );
      // A minor the module does not meet: the same named refusal.
      const raised = readFileSync(join(dist, "greeter.js"), "utf8")
        .replace(new RegExp(`__coreMinor < ${minor}`), `__coreMinor < ${minor + 1}`);
      writeFileSync(join(dist, "greeter.js"), raised);
      const raisedMod = await import(pathToFileURL(join(dist, "greeter.js")).href + `?raised=${Date.now()}`);
      await assert.rejects(
        () => raisedMod.default({ core }),
        (err) => {
          assert.match(err.message, /core minor not met/);
          return true;
        },
      );
    });
  });

  it("custom imports reach the module across the shared loader", async () => {
    await inScratch(async (dir) => {
      const project = join(dir, "externlib");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), `[package]\nname = "externlib"\nversion = "0.1.0"\n`);
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          'extern "host" fn scale(x: i32) -> i32;',
          "",
          "pub fn scaled(x: i32) -> i32 {",
          "  scale(x)",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "build", "--lib", "--shared", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const mod = await import(pathToFileURL(join(project, "dist", "externlib.js")).href);
      let calls = 0;
      const lib = await mod.default({ imports: { host: { scale: (x) => { calls += 1; return x * 10; } } } });
      assert.equal(lib.scaled(4), 40);
      assert.equal(calls, 1);
      assert.equal(lib.liveObjects(), 0);
    });
  });
});

describe("two shared libraries, one app", () => {
  it("both load with no options and call correctly — each its own core; one host-managed core serves both with the heap raised, never rewound", async () => {
    await inScratch(async (dir) => {
      const greeterDist = buildLib(dir, "greeter", GREETER, "--shared");
      const counterDist = buildLib(dir, "counter", COUNTER, "--shared");
      const greeter = await import(pathToFileURL(join(greeterDist, "greeter.js")).href);
      const counter = await import(pathToFileURL(join(counterDist, "counter.js")).href);
      // The zero-config default: two libraries, two auto-acquired cores,
      // both computing.
      const g = await greeter.default();
      const c = await counter.default();
      assert.equal(g.greet("a"), "hello a");
      assert.equal(c.bump(41), 42);
      assert.equal(g.liveObjects(), 0);
      assert.equal(c.liveObjects(), 0);
      // The composition law through the runtime API: ONE host-managed core
      // serves both loaders; the shared bump heap rises with the first
      // load's allocations and the second load never rewinds it.
      const runtime = await import("@play-rho/runtime");
      const core = await runtime.createCore();
      const g1 = await greeter.default({ core });
      assert.equal(g1.greet("keep"), "hello keep");
      const raised = core.g_heap_ptr.value;
      const c1 = await counter.default({ core });
      assert.equal(c1.bump(1), 2);
      assert.ok(core.g_heap_ptr.value >= raised, "the second load never lowers the shared pointer");
      assert.equal(g1.greet("a"), "hello a");
      assert.equal(c1.bump(2), 3);
      assert.equal(g1.liveObjects(), 0);
      assert.equal(c1.liveObjects(), 0);
    });
  });

  it("loads in a Node worker thread the same zero-config way", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--shared");
      const workerSource = [
        `import { parentPort } from "node:worker_threads";`,
        `const mod = await import(${JSON.stringify(pathToFileURL(join(dist, "greeter.js")).href)});`,
        `const lib = await mod.default();`,
        `parentPort.postMessage({ twice: lib.twice(20), greet: lib.greet("worker"), live: lib.liveObjects() });`,
        "",
      ].join("\n");
      const workerPath = join(dir, "worker.mjs");
      writeFileSync(workerPath, workerSource);
      const { Worker } = await import("node:worker_threads");
      const answer = await new Promise((resolve, reject) => {
        const worker = new Worker(workerPath);
        worker.on("message", resolve);
        worker.on("error", reject);
      });
      assert.deepEqual(answer, { twice: 40, greet: "hello worker", live: 0 });
    });
  });
});

describe("rho build --lib --both", () => {
  it("ships both flavors in one package: the auto-core loader at '.', the explicit-core loader at './core'", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--both");
      for (const file of ["greeter.wasm", "greeter.js", "greeter.d.ts", "greeter.core.js", "greeter.core.d.ts", "greeter.abi.json", "package.json"]) {
        assert.ok(readFileSync(join(dist, file)).length > 0, `dist/${file} must exist and be non-empty`);
      }
      const manifest = JSON.parse(readFileSync(join(dist, "package.json"), "utf8"));
      assert.deepEqual(manifest.exports, {
        ".": { types: "./greeter.d.ts", default: "./greeter.js" },
        "./core": { types: "./greeter.core.d.ts", default: "./greeter.core.js" },
      });
      assert.deepEqual(manifest.files, [
        "greeter.wasm",
        "greeter.js",
        "greeter.d.ts",
        "greeter.core.js",
        "greeter.core.d.ts",
        "greeter.abi.json",
      ]);
      assert.ok(manifest.dependencies["@play-rho/runtime"].startsWith("^"), "the runtime dependency rides the both flavor too");
      // The flavor is the loaders' shape, not a marker: the auto-core entry
      // acquires, the explicit one demands (pinned below).
      // One wasm, one abi.json: the two loaders describe the same module.
      assert.ok(existsSync(join(dist, "greeter.wasm")));
      // Each file holds one law: the auto-core flavor acquires, the
      // explicit flavor demands.
      const shared = readFileSync(join(dist, "greeter.js"), "utf8");
      const explicit = readFileSync(join(dist, "greeter.core.js"), "utf8");
      assert.match(shared, /CORE = await createCore\(\{ write, read \}\);/);
      assert.match(explicit, /const CORE = options\.core;/);
      assert.match(explicit, /options\.core is required/);
      assert.ok(!explicit.includes("createCore"), "the explicit loader acquires no core");
      const sharedDts = readFileSync(join(dist, "greeter.d.ts"), "utf8");
      const explicitDts = readFileSync(join(dist, "greeter.core.d.ts"), "utf8");
      assert.match(sharedDts, /  core\?: GreeterCoreExports;/);
      assert.match(explicitDts, /  core: GreeterCoreExports;/);
      // Both flavors load: the explicit one against a runtime core, the
      // auto-core one with no options at all.
      const runtime = await import("@play-rho/runtime");
      const core = await runtime.createCore();
      const explicitMod = await import(pathToFileURL(join(dist, "greeter.core.js")).href);
      const viaCore = await explicitMod.default({ core });
      assert.equal(viaCore.twice(11), 22);
      const sharedMod = await import(pathToFileURL(join(dist, "greeter.js")).href);
      const auto = await sharedMod.default();
      assert.equal(auto.twice(6), 12);
      assert.equal(viaCore.liveObjects(), 0);
      assert.equal(auto.liveObjects(), 0);
    });
  });

  it("tsc --strict accepts a consumer importing both flavors' declarations through the exports map", async () => {
    await inScratch(async (dir) => {
      const dist = buildLib(dir, "greeter", GREETER, "--both");
      const app = join(dir, "app");
      mkdirSync(app, { recursive: true });
      writeFileSync(
        join(app, "package.json"),
        JSON.stringify(
          {
            name: "both-consumer",
            private: true,
            type: "module",
            dependencies: {
              greeter: `file:${dist}`,
              "@play-rho/runtime": `file:${fileURLToPath(new URL("../node_modules/@play-rho/runtime", import.meta.url))}`,
            },
          },
          null,
          2,
        ) + "\n",
      );
      const installed = spawnSync(
        "npm",
        ["install", "--prefix", app, "--no-audit", "--no-fund", "--loglevel=error"],
        { encoding: "utf8", env: npmEnv(dir) },
      );
      assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
      // The zero-configuration reading: both entry points type their own
      // law — "." core optional, "./core" core required — and one strict
      // source imports both spellings side by side.
      writeFileSync(
        join(app, "app.ts"),
        [
          `import loadGreeter, { type GreeterRhoModule } from "greeter";`,
          `import loadGreeterCore from "greeter/core";`,
          ``,
          `const auto: GreeterRhoModule = await loadGreeter();`,
          `const core = await (await import("@play-rho/runtime")).createCore();`,
          `const managed: GreeterRhoModule = await loadGreeter({ core });`,
          `const explicit: GreeterRhoModule = await loadGreeterCore({ core });`,
          ``,
          `console.log(auto.twice(3), managed.twice(4), explicit.twice(5));`,
          ``,
        ].join("\n"),
      );
      writeFileSync(
        join(app, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              strict: true,
              noEmit: true,
              types: ["node"],
            },
            include: ["*.ts"],
          },
          null,
          2,
        ) + "\n",
      );
      const tsc = spawnSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "."], {
        cwd: app,
        encoding: "utf8",
      });
      assert.equal(
        tsc.status,
        0,
        `tsc rejected the both-flavors app:\n${tsc.stdout}\n${tsc.stderr}`,
      );
      // And the mis-typed twin: an options object without the REQUIRED core
      // is a type error on the explicit flavor (the optional-core flavor is
      // the one that loads bare).
      writeFileSync(
        join(app, "mistyped.ts"),
        [
          `import loadGreeterCore from "greeter/core";`,
          `const bare = await loadGreeterCore({});`,
          `void bare;`,
          ``,
        ].join("\n"),
      );
      try {
        const refused = spawnSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "."], {
          cwd: app,
          encoding: "utf8",
        });
        assert.equal(refused.status, 2, "tsc must refuse the core-less call on the explicit flavor");
        assert.match(`${refused.stdout}\n${refused.stderr}`, /'core' is missing/, "the refusal names the missing core");
      } finally {
        rmSync(join(app, "mistyped.ts"));
      }
    });
  });
});

describe("the packed shared library in a fresh os.tmpdir() consumer", () => {
  let work;
  let app;
  let greeterTgz;
  let counterTgz;

  const install = async () => {
    work = mkdtempSync(join(tmpdir(), "rho-shared-consumer-"));
    // Outside the repo: the scratch root here is the system temp dir, so no
    // upward node_modules walk can resolve the workspace's runtime link —
    // the tarballs alone are the packages.
    greeterTgz = packLib(buildLib(work, "greeter", GREETER, "--shared"), work);
    counterTgz = packLib(buildLib(work, "counter", COUNTER, "--shared"), work);
    const runtimeTgz = packLib(
      fileURLToPath(new URL("../node_modules/@play-rho/runtime", import.meta.url)),
      work,
    );
    app = join(work, "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ name: "shared-consumer", private: true, type: "module" }, null, 2) + "\n",
    );
    const installed = spawnSync(
      "npm",
      ["install", "--prefix", app, "--no-audit", "--no-fund", "--loglevel=error", greeterTgz, counterTgz, runtimeTgz],
      { encoding: "utf8", env: npmEnv(work) },
    );
    assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
    // The runtime dependency resolved through the install: the loader's
    // import and the core.wasm asset both sit in the consumer's tree.
    assert.ok(existsSync(join(app, "node_modules", "@play-rho", "runtime", "dist", "core.wasm")));
  };

  const cleanup = () => {
    if (work) rmSync(work, { recursive: true, force: true });
  };

  it("installs and runs with no options.core and no direct runtime import", async () => {
    await install();
    try {
      const program = join(app, "prog.mjs");
      writeFileSync(
        program,
        [
          `// The consumer imports the libraries by bare specifier and never`,
          `// touches the runtime package: the loaders acquire their cores.`,
          `import loadGreeter from "greeter";`,
          `import loadCounter from "counter";`,
          ``,
          `const g = await loadGreeter();`,
          `const c = await loadCounter();`,
          `console.log(g.greet("fresh"));`,
          `console.log(\`twice=\${g.twice(21)} bump=\${c.bump(41)}\`);`,
          ``,
          `let sink = "";`,
          `const loud = await loadGreeter({ write: (text) => { sink += text; } });`,
          `loud.shout("sinks too");`,
          `console.log(\`sink=\${sink.trim()}\`);`,
          `console.log(\`live=\${g.liveObjects() + c.liveObjects() + loud.liveObjects()}\`);`,
          ``,
        ].join("\n"),
      );
      const run = spawnSync(process.execPath, [program], { cwd: app, encoding: "utf8" });
      assert.equal(run.status, 0, `the consumer app failed:\n${run.stderr}`);
      assert.equal(
        run.stdout,
        [
          "hello fresh",
          "twice=42 bump=42",
          // The sink joins the prints it received (print writes no newline of
          // its own — the consumer's trim rides the sink, not the program).
          "sink=sinks too!",
          "live=0",
          "",
        ].join("\n"),
        "the values compute and the write sink receives the core-formatted print",
      );
    } finally {
      cleanup();
    }
  });

  it("both libraries answer from the same install with zero live objects", async () => {
    await install();
    try {
      const program = join(app, "probe.mjs");
      writeFileSync(
        program,
        [
          `import loadGreeter from "greeter";`,
          `import loadCounter from "counter";`,
          `const g = await loadGreeter();`,
          `const c = await loadCounter();`,
          `const parts = [];`,
          `for (let i = 0; i < 5; i++) parts.push(c.bump(g.twice(i)));`,
          `console.log(parts.join(","));`,
          `console.log(\`live=\${g.liveObjects() + c.liveObjects()}\`);`,
          ``,
        ].join("\n"),
      );
      const run = spawnSync(process.execPath, [program], { cwd: app, encoding: "utf8" });
      assert.equal(run.status, 0, `the probe failed:\n${run.stderr}`);
      assert.equal(run.stdout, "1,3,5,7,9\nlive=0\n");
    } finally {
      cleanup();
    }
  });
});
