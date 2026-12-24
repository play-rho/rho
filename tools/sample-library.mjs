/**
 * The sample third-party rho library and its consumer — the shared fixture
 * of the release surfaces that prove the publish story:
 *
 * - `tools/isolated-consumer.test.mjs` packs and installs it into isolated
 *   consumers (the tarball alone, and with the runtime tarball alongside);
 * - `tools/library-publish.test.mjs` publishes it to a local registry
 *   fixture and installs it back out of the registry.
 *
 * One construction, one set of author-fill-in rules (the runbook's rules
 * in docs/release-gates.md, "Runbook 4"): the library's own version, a
 * real description, and `@play-rho/runtime` declared as a real dependency
 * at `^` of the generating toolchain's version — the generated glue
 * imports it, and an undeclared import is the exact hole the isolated
 * consumer gate exists to catch. The consumer side mirrors the dynamic
 * shape's documented contract: the app provisions its own core instance;
 * when a future `--lib` drops the core option, the same code spells the
 * core-less call, because everything follows the built package's own
 * interface.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");

export const LIB_NAME = "arealib";
export const LIB_VERSION = "1.0.0";

/** What the consumer program must print, in both gates. */
export const PINNED_OUTPUT = "area=42\nisolated!\nlive=0\n";

/** The compiler's VERSION — the runtime dependency's range anchor. */
export function compilerVersion() {
  const source = readFileSync(join(ROOT, "packages", "compiler", "src", "version.ts"), "utf8");
  const match = /^export const VERSION = "(.+?)";$/m.exec(source);
  assert.ok(match, "packages/compiler/src/version.ts must export VERSION");
  return match[1];
}

/**
 * A clean environment for one spawn: `NODE_PATH` is the empty channel the
 * isolation law closes, the npm cache is fresh under the run's scratch
 * (a hermetic run never needs a writable ~/.npm), and nothing else leaks
 * in — no repo shell state, no inherited npm_config_* settings.
 */
export function cleanEnv(cacheDir) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME ?? "",
    NODE_PATH: "",
    npm_config_cache: cacheDir,
  };
}

/** The env a consumer program runs under: even leaner — no npm machinery at all. */
export function runEnv() {
  return { PATH: process.env.PATH, HOME: process.env.HOME ?? "", NODE_PATH: "" };
}

/** npm's error tail, for the failure report. */
export function tail(run) {
  return `${run.stderr || run.stdout}`.trim().split("\n").slice(-8).join("\n");
}

/**
 * Pack `dir` with npm into `dest` and answer the one new tarball. npm, not
 * pnpm: a third-party artifact set carries no `workspace:` ranges to
 * substitute — plain npm pack is the author's command, and the gates run
 * exactly what the runbook says.
 */
export function npmPack(dir, dest, env) {
  const before = new Set(readdirSync(dest));
  const packed = spawnSync("npm", ["pack", "--pack-destination", dest], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  assert.equal(packed.status, 0, `npm pack of ${dir} failed:\n${tail(packed)}`);
  const created = readdirSync(dest).filter((f) => !before.has(f) && f.endsWith(".tgz"));
  assert.equal(created.length, 1, `expected one new tarball from ${dir}, got ${created.join(", ")}`);
  return join(dest, created[0]);
}

/**
 * Zero-undeclared-imports scan: every bare (non-relative, non-absolute,
 * non-builtin) specifier a module imports, re-exports or dynamic-imports.
 */
export function bareImports(source) {
  const specs = new Set();
  for (const m of source.matchAll(/\bfrom\s*["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of source.matchAll(/\bimport\s*["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) specs.add(m[1]);
  return [...specs].filter(
    (s) => !s.startsWith(".") && !s.startsWith("/") && !s.startsWith("node:") && !builtinModules.includes(s),
  );
}

/** The bare imports of every .js/.mjs file under `dir` (recursive): file -> [specifiers]. */
export function bareImportsUnder(dir) {
  const found = new Map();
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
        found.set(full, bareImports(readFileSync(full, "utf8")));
      }
    }
  };
  walk(dir);
  return found;
}

/**
 * A bare specifier resolves inside this consumer iff a package of that
 * name sits in the consumer's own node_modules (scoped names split into
 * the @scope directory and the package name).
 */
export function resolvableInConsumer(spec, consumer) {
  const segments = spec.split("/");
  const path = spec.startsWith("@")
    ? join(consumer, "node_modules", segments[0], segments[1])
    : join(consumer, "node_modules", spec);
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The one undeclared-imports assertion, shared by both gates. */
export function assertNoUndeclaredImports(graph, consumer) {
  const problems = [];
  for (const [file, specs] of graph) {
    for (const spec of specs) {
      if (!resolvableInConsumer(spec, consumer)) {
        problems.push(`${file}: '${spec}' resolves nowhere in this consumer`);
      }
    }
  }
  assert.deepEqual(problems, [], "undeclared or unresolvable imports in the consumer's module graph");
}

/** A fresh scratch directory under the OS temp dir — never under the repository. */
export function makeScratch(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** The sample library's source: two pub exports over a scalar and a string, no main. */
const SAMPLE_SOURCE = [
  "// The sample third-party library the release surfaces publish in",
  "// miniature: two pub exports over a scalar and a string, no main —",
  "// the artifact set is the product.",
  "pub fn area(w: f64, h: f64) -> f64 {",
  "  w * h",
  "}",
  "",
  "pub fn shout(s: string) -> string {",
  '  s + "!"',
  "}",
  "",
].join("\n");

/** The strict consumer program; `needsCore` follows the built package's own LoadOptions. */
function consumerApp(needsCore) {
  const load = needsCore
    ? [
        `import loadArealib, { type ArealibRhoModule } from "${LIB_NAME}";`,
        'import { loadCore } from "./core.mjs";',
        "",
        "const lib: ArealibRhoModule = await loadArealib({ core: await loadCore() });",
      ]
    : [
        // The standalone default's default export is the MODULE OBJECT (one
        // validated method per export, initialized once at import); the
        // named `load<Name>` stays the loader a host that holds the bytes
        // or options aims at.
        `import { loadArealib, type ArealibRhoModule } from "${LIB_NAME}";`,
        "",
        "const lib: ArealibRhoModule = await loadArealib();",
      ];
  return [
    ...load,
    "",
    "const area: number = lib.area(6, 7);",
    "console.log(`area=${area}`);",
    'console.log(lib.shout("isolated"));',
    "console.log(`live=${lib.liveObjects()}`);",
    "",
  ].join("\n");
}

/** The mis-typed twin: a string result assigned to a number. */
function mistypedTs(needsCore) {
  return [
    ...(needsCore
      ? [`import loadArealib from "${LIB_NAME}";`, 'import { loadCore } from "./core.mjs";', "const lib = await loadArealib({ core: await loadCore() });"]
      : [`import { loadArealib } from "${LIB_NAME}";`, "const lib = await loadArealib();"]),
    "// The probe spells a call the declarations refuse: a string result",
    "// assigned to a number. tsc must refuse it — the acceptance is the",
    "// type system's, not Node's tolerance.",
    'const misTyped: number = lib.shout("x");',
    "void misTyped;",
    "",
  ].join("\n");
}

const TSCONFIG =
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
      },
      include: ["*.ts"],
    },
    null,
    2,
  ) + "\n";

/**
 * Lay down one consumer project: package.json, the strict app, the
 * declarations for the consumer-provided core module, and the tsconfig.
 * The core files exist only when the shape needs them — the app's own
 * files, never the library's.
 */
export function writeConsumer(consumer, needsCore, coreProviderWasm) {
  mkdirSync(consumer, { recursive: true });
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "isolated-consumer", private: true, type: "module" }, null, 2) + "\n",
  );
  writeFileSync(join(consumer, "app.ts"), consumerApp(needsCore));
  writeFileSync(join(consumer, "tsconfig.json"), TSCONFIG);
  if (needsCore) {
    writeFileSync(
      join(consumer, "core.mjs"),
      [
        'import { readFileSync } from "node:fs";',
        "// The consumer's own core instance: the dynamic library shape's",
        "// documented contract — the app provisions the core, the library",
        "// loads against it.",
        'const BYTES = readFileSync(new URL("./core-provider.wasm", import.meta.url));',
        "const wasi = { wasi_snapshot_preview1: { fd_write() {}, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };",
        "export async function loadCore() {",
        "  const { instance } = await WebAssembly.instantiate(BYTES, wasi);",
        "  return instance.exports;",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(consumer, "core.d.mts"),
      [
        `import type { ArealibCoreExports } from "${LIB_NAME}";`,
        "export function loadCore(): Promise<ArealibCoreExports>;",
        "",
      ].join("\n"),
    );
    copyFileSync(coreProviderWasm, join(consumer, "core-provider.wasm"));
  }
}

/** The mis-typed probe file's text, for the gates' refusal legs. */
export const mistypedProbe = mistypedTs;

/**
 * Build the sample library with the real CLI inside `scratch` in both
 * shapes, compile the core provider, and pack three tarballs beside them:
 *
 * - `rawTgz` — the artifact set exactly as bare `rho build --lib` wrote
 *   it: the standalone, self-contained package (the complete manifest
 *   from the `[package]` table, the machinery carried in the glue);
 * - `filledTgz` — the `--shared` shape with the author fields filled in
 *   (the runbook's rules: the library's own version, the runtime
 *   dependency declared at `^` of the generating toolchain — the shared
 *   skeleton's own declaration, spelled by the author's hand);
 * - `runtimeTgz` — the packed `@play-rho/runtime` from the repository.
 *
 * Also answers the two probes the gates need: `needsCore` (the raw
 * package's LoadOptions carries a required core — a dynamic shape whose
 * consumer must provision one; the standalone default and the shared
 * auto-core shape both leave it false) and `selfContained` (the raw
 * package's JavaScript imports only what its own manifest declares —
 * true for the standalone default; the probe stays the honest check a
 * future shape answers itself).
 */
export async function buildSampleLibrary(scratch) {
  const env = cleanEnv(join(scratch, "npm-cache"));

  const project = join(scratch, LIB_NAME);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${LIB_NAME}"\nversion = "${LIB_VERSION}"\n`);
  writeFileSync(join(project, "src", "main.rho"), SAMPLE_SOURCE);
  const built = spawnSync(process.execPath, [CLI, "build", "--lib", "--out", "dist"], {
    cwd: project,
    encoding: "utf8",
    env,
  });
  assert.equal(built.status, 0, `the sample library build failed:\n${tail(built)}`);
  const dist = join(project, "dist");

  // The shared shape beside it: `--shared` keeps the dynamic-core shape —
  // the auto-core loader whose load without options.core creates the
  // default core through the runtime package the skeleton declares.
  const sharedBuilt = spawnSync(process.execPath, [CLI, "build", "--lib", "--shared", "--out", "dist-shared"], {
    cwd: project,
    encoding: "utf8",
    env,
  });
  assert.equal(sharedBuilt.status, 0, `the sample library --shared build failed:\n${tail(sharedBuilt)}`);
  const sharedDist = join(project, "dist-shared");

  // The core provider build, compiled with the same compiler the CLI uses.
  const compiler = await import(fileURLToPath(new URL("../packages/compiler/dist/src/index.js", import.meta.url)));
  const provider = compiler.compile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  assert.equal(provider.ok, true, "the core provider compile failed");
  const coreProviderWasm = join(scratch, "core-provider.wasm");
  writeFileSync(coreProviderWasm, Buffer.from(provider.wasm));

  const dts = readFileSync(join(dist, `${LIB_NAME}.d.ts`), "utf8");
  const needsCore = /^\s+core\s*:/m.test(dts);
  const skeleton = JSON.parse(readFileSync(join(dist, "package.json"), "utf8"));
  const declared = new Set(Object.keys(skeleton.dependencies ?? {}));
  const bare = [...bareImportsUnder(dist).values()].flat();
  const selfContained = bare.every((spec) => declared.has(spec));

  const rawTgz = npmPack(dist, scratch, env);
  const filled = join(scratch, "filled");
  rmSync(filled, { recursive: true, force: true });
  cpSync(sharedDist, filled, { recursive: true });
  const manifestPath = join(filled, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.version = LIB_VERSION;
  manifest.description = "the sample rho library of the release gates";
  manifest.dependencies = { "@play-rho/runtime": `^${compilerVersion()}` };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  // Both tarballs carry the same name and version, so the filled one packs
  // into its own destination — npm pack names by the manifest, and a same-
  // named pack would overwrite the raw one the `one new tarball` probe
  // counts.
  const filledDest = join(scratch, "filled-tarballs");
  mkdirSync(filledDest, { recursive: true });
  const filledTgz = npmPack(filled, filledDest, env);
  const runtimeTgz = npmPack(join(ROOT, "packages", "runtime"), scratch, env);

  return { dist, rawTgz, filledTgz, runtimeTgz, coreProviderWasm, needsCore, selfContained };
}
