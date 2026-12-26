/**
 * Black-box tests of the library scaffold (`rho init --lib` / `rho new
 * --lib`): the emitted files byte-pinned, the fresh project green under
 * `rho test` and formatter-clean, the artifact set built, the npm dev
 * scripts working as they stand, and the full author acceptance — the
 * packed tarball installed into a fresh consumer and called from strict
 * TypeScript and Node with no hand edits.
 *
 * The consumer legs run against the shape the build emits, detected from
 * the installed glue: `rho build --lib` writes the dynamic shape,
 * whose loader requires a core instance (provided here the way a consumer
 * provides one — the provider's bytes embedded beside the app; the
 * runtime machinery import resolves through the scratch root's upward
 * walk, the same way any consumer's project resolves an installed
 * package). The no-options call is the standalone shape's acceptance:
 * while the built glue still demands a core the leg skips, named, and
 * the current shape's bare-call refusal is pinned instead.
 *
 * docs/libraries.md is pinned to the scaffold: its rho fences are the
 * scaffold's own emitted sources, byte for byte, so the guide can never
 * drift from what `rho init --lib` writes.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TSC = join(ROOT, "node_modules", ".bin", "tsc");
const GUIDE = fileURLToPath(new URL("../../../docs/libraries.md", import.meta.url));

/** Run the CLI from inside `dir`, the way a user does. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-libscaf-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Every fenced block of one language in a markdown document. */
function fencedBlocks(markdown, language) {
  return [...markdown.matchAll(new RegExp("```" + language + "\\n([\\s\\S]*?)\\n```", "g"))].map((m) => m[1]);
}

/** The manifest's non-comment lines: the structural form of a rho.toml. */
function manifestKeys(text) {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
    .join("\n");
}

// The scaffold's emitted bytes for the sample project: the pin the tests
// assert against the files on disk, and docs/libraries.md's rho fences
// are held to the same strings.
const RHO_TOML = [
  "[package]",
  'name = "sample"',
  'version = "0.1.0"',
  "",
  "# The library's entry module: its pub fns are the wasm exports the",
  "# 'rho build --lib' artifact set ships. There is no main — a library",
  "# exports functions, it does not run; 'rho test' runs the *.test.rho",
  "# files beside the module. The manifest's full key reference ([build],",
  "# [profiles], [dependencies]) is documented in the program scaffold",
  "# ('rho init') and in docs/libraries.md.",
  'entry = "src/sample.rho"',
  "",
].join("\n");

const LIB_SOURCE = [
  "// sample — the library scaffold's public module. The `pub fn`s below are",
  "// the whole host surface: `rho build --lib` roots the wasm's exports on",
  "// them, and everything without `pub` stays private (unused private code",
  "// is tree-shaken out of the build). There is no `main`: a library",
  "// exports functions, it does not run — `rho test` runs the *.test.rho",
  "// files beside this module.",
  "",
  "/// Double an integer — the boundary carries it out as a JS number.",
  "pub fn twice(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
  "/// Greet one name; the boundary carries the string out as a JS string.",
  "pub fn greet(name: string) -> string {",
  '  "hello, ${name}!"',
  "}",
  "",
].join("\n");

const LIB_TEST = [
  "// title: sample — the scaffold's test suite",
  "",
  'import "sample";',
  "",
  "// The suite's verdict is its run's exit code — 0 only when every",
  "// check passed, 1 with the failures printed when one did not.",
  "// Expectations live in code, never in comments. This scaffold declares",
  "// no dependency, so the checks are plain code; the std/test suite is",
  "// the shape once the project declares the standard library.",
  "fn main() -> i32 {",
  "  if sample.twice(21) != 42 {",
  '    println("twice: want 42");',
  "    return 1;",
  "  }",
  '  if sample.greet("world") != "hello, world!" {',
  '    println("greet: want the greeting");',
  "    return 1;",
  "  }",
  "  0",
  "}",
  "",
].join("\n");

const DEV_PACKAGE_JSON = [
  "{",
  '  "name": "sample-dev",',
  '  "private": true,',
  '  "scripts": {',
  '    "test": "rho test",',
  '    "build": "rho build --lib --out dist",',
  '    "pack": "rho build --lib --out dist && npm pack ./dist --pack-destination dist"',
  "  }",
  "}",
  "",
].join("\n");

const GITIGNORE = "/target\n/dist\nnode_modules/\n*.tgz\n";

describe("the library scaffold's files", () => {
  it("init --lib scaffolds the library project, every file as pinned", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "init", "--lib", "sample");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        result.stdout,
        [
          `created ${join("sample", "rho.toml")}`,
          `created ${join("sample", "src", "sample.rho")}`,
          `created ${join("sample", "src", "sample.test.rho")}`,
          `created ${join("sample", "package.json")}`,
          `created ${join("sample", "README.md")}`,
          `created ${join("sample", ".gitignore")}`,
          `scaffolded 'sample' — run 'rho test' inside ${join("sample")}, and 'rho build --lib --out dist' for the npm package`,
          "",
        ].join("\n"),
      );

      const project = join(dir, "sample");
      assert.equal(readFileSync(join(project, "rho.toml"), "utf8"), RHO_TOML);
      assert.equal(readFileSync(join(project, "src", "sample.rho"), "utf8"), LIB_SOURCE);
      assert.equal(readFileSync(join(project, "src", "sample.test.rho"), "utf8"), LIB_TEST);
      assert.equal(readFileSync(join(project, "package.json"), "utf8"), DEV_PACKAGE_JSON);
      assert.equal(readFileSync(join(project, ".gitignore"), "utf8"), GITIGNORE);

      const readme = readFileSync(join(project, "README.md"), "utf8");
      // The README's commands are the harness's scripts, spelled as they stand.
      for (const line of [
        "# sample",
        "- `npm test` — run the suite (`rho test`)",
        "- `npm run build` — write the publishable artifact set into `dist/`",
        "- `npm run pack` — build it and pack the npm tarball into `dist/`",
        "Run it with `rho run src/try.rho`.",
        "npm install ../dist/sample-<version>.tgz",
        "`docs/libraries.md` in the toolchain checkout.",
      ]) {
        assert.ok(readme.includes(line), `the scaffold README should carry: ${line}`);
      }
      // The README's rho fence is the program the fence check runs beside
      // the module (the unit main — a status main is the test suite's
      // verdict, not a demo's); its js fence spells the generated loader's
      // name and the no-options call (the standalone shape's acceptance).
      const [rhoFence] = fencedBlocks(readme, "rho");
      assert.equal(
        rhoFence,
        ['import "sample";', "", "fn main() {", '  println(sample.greet("rho"));', "}"].join("\n"),
      );
      const [jsFence] = fencedBlocks(readme, "js");
      assert.match(jsFence, /import \{ loadSample \} from "sample";/);
      assert.match(jsFence, /await loadSample\(\)/);
    }));

  it("new --lib is the same scaffold, and a dashed name spells the as-import the compiler demands", () =>
    inScratch((dir) => {
      const aliased = rhoIn(dir, "new", "--lib", "geom");
      assert.equal(aliased.status, 0, aliased.stderr);
      assert.ok(existsSync(join(dir, "geom", "src", "geom.rho")));
      assert.match(readFileSync(join(dir, "geom", "rho.toml"), "utf8"), /name = "geom"/);
      assert.match(readFileSync(join(dir, "geom", "src", "geom.test.rho"), "utf8"), /import "geom";/);
      assert.match(readFileSync(join(dir, "geom", "src", "geom.test.rho"), "utf8"), /geom\.twice\(21\)/);

      // A package name the path's last segment cannot lend to a bare
      // import (E0201) scaffolds the `as` spelling, and the suite runs.
      const dashed = rhoIn(dir, "init", "--lib", "my-lib");
      assert.equal(dashed.status, 0, dashed.stderr);
      const testFile = readFileSync(join(dir, "my-lib", "src", "my-lib.test.rho"), "utf8");
      assert.match(testFile, /import "my-lib" as myLib;/);
      assert.match(testFile, /myLib\.twice\(21\)/);
      assert.equal(rhoIn(join(dir, "my-lib"), "test").status, 0);
    }));

  it("the fresh library scaffold tests clean, builds the artifact set, and stays formatter-clean", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "--lib", "sample").status, 0);
      const project = join(dir, "sample");

      // The clean-first-run law, the program scaffold's own: no diagnostic
      // of any severity on the scaffold's first commands.
      const test = rhoIn(project, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.equal(test.stdout, "✔ sample — the scaffold's test suite\n1 passed, 0 failed\n");
      assert.equal(test.stderr, "");

      assert.equal(rhoIn(project, "fmt", "--check", "src").status, 0);

      const build = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(build.status, 0, build.stderr);
      for (const file of ["sample.wasm", "sample.js", "sample.d.ts", "sample.abi.json", "package.json"]) {
        assert.ok(readFileSync(join(project, "dist", file)).length > 0, `dist/${file} must exist and be non-empty`);
      }
      // The package metadata the build generates: the standalone default is
      // the COMPLETE document — the scaffold's own manifest words (name,
      // version 0.1.0) ride verbatim, no hand edit awaits the author.
      const pkg = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
      assert.equal(pkg.name, "sample");
      assert.equal(pkg.version, "0.1.0", "the scaffold manifest's own version, not a placeholder");
      assert.equal(pkg.type, "module");
      assert.deepEqual(pkg.exports, {
        ".": { types: "./sample.d.ts", default: "./sample.js" },
        "./package.json": "./package.json",
      });
      assert.deepEqual(pkg.files, ["sample.wasm", "sample.js", "sample.d.ts", "sample.abi.json"]);
      assert.equal(pkg.sideEffects, false);
      // The package document carries no toolchain marker: the shape is what
      // the entry is, and the wasm's own rho_abi section is the ABI record.
      assert.equal(pkg.rho, undefined);
      const dts = readFileSync(join(project, "dist", "sample.d.ts"), "utf8");
      assert.match(dts, /export declare function loadSample\(/);
      assert.match(dts, /export interface SampleRhoModule \{/);
    }));

  it("the README's rho fence runs beside the module", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "--lib", "sample").status, 0);
      const project = join(dir, "sample");
      const readme = readFileSync(join(project, "README.md"), "utf8");
      const [rhoFence] = fencedBlocks(readme, "rho");
      // The fence's own instruction: a program beside the module imports it
      // by name — the test saves it where the README says and runs it.
      writeFileSync(join(project, "src", "try.rho"), `${rhoFence}\n`);
      const run = rhoIn(project, "run", join("src", "try.rho"));
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello, rho!\n");
      rmSync(join(project, "src", "try.rho"));
    }));

  it("docs/libraries.md is pinned to the scaffold: its fences are the emitted sources", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "--lib", "sample").status, 0);
      const project = join(dir, "sample");
      const guide = readFileSync(GUIDE, "utf8");

      const rhoFences = fencedBlocks(guide, "rho");
      assert.equal(rhoFences[0], readFileSync(join(project, "src", "sample.rho"), "utf8").replace(/\n$/, ""), "the guide's module fence is the scaffold's source");
      assert.equal(rhoFences[1], readFileSync(join(project, "src", "sample.test.rho"), "utf8").replace(/\n$/, ""), "the guide's suite fence is the scaffold's source");

      // The vendored-consumer fence runs as it stands (the unit main —
      // a status main is the test suite's verdict, not a demo's): the
      // library copied under vendor/, the dependency named, the fence
      // saved and run.
      assert.equal(
        rhoFences[2],
        ['import "sample/sample";', "", "fn main() {", '  println(sample.greet("rho"));', "}"].join("\n"),
      );
      const vendored = join(dir, "rhoconsumer");
      mkdirSync(join(vendored, "vendor", "sample"), { recursive: true });
      cpSync(join(project, "rho.toml"), join(vendored, "vendor", "sample", "rho.toml"));
      cpSync(join(project, "src"), join(vendored, "vendor", "sample", "src"), { recursive: true });
      writeFileSync(
        join(vendored, "rho.toml"),
        ['[package]', 'name = "rhoconsumer"', 'version = "0.1.0"', "", "[dependencies]", 'sample = "vendor/sample"', ""].join("\n"),
      );
      writeFileSync(join(vendored, "try.rho"), `${rhoFences[2]}\n`);
      const run = rhoIn(vendored, "run", "try.rho");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello, rho!\n");

      // The manifest fence carries the scaffold manifest's own keys.
      const [tomlFence] = fencedBlocks(guide, "toml");
      assert.equal(manifestKeys(tomlFence), manifestKeys(RHO_TOML));

      // The consumer fences spell the per-flavor story: the standalone
      // default import takes the direct named exports and the module
      // object, and the loader the generated declarations name answers
      // the no-options call for a fresh instance.
      assert.match(guide, /import sample, \{ twice \} from "sample";/);
      assert.match(guide, /import sample, \{ loadSample, type SampleRhoModule \} from "sample";/);
      assert.match(guide, /await loadSample\(\)/);
      assert.match(guide, /const n: number = sample\.twice\(21\);/);
    }));
});

/**
 * npm's environment for one scratch dir: the cache lives under it, and
 * the `rho` shim on PATH is what the dev-harness scripts resolve — the
 * author's `rho` command, spelled the repo README's way.
 */
function npmEnvironment(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const shim = join(bin, "rho");
  writeFileSync(shim, `#!/bin/sh\nexec node "${CLI}" "$@"\n`);
  chmodSync(shim, 0o755);
  return {
    ...process.env,
    npm_config_cache: join(dir, "npm-cache"),
    PATH: `${bin}:${process.env.PATH ?? ""}`,
  };
}

function npm(args, cwd, env) {
  const proc = spawnSync("npm", args, { cwd, encoding: "utf8", env });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** The npm skip: the pack-and-install legs are npm's to run. */
const NPM_AVAILABLE = spawnSync("npm", ["--version"], { encoding: "utf8" }).status === 0;
const npmSkip = NPM_AVAILABLE ? false : "npm is not on PATH — the pack-and-install legs need it";

describe("the library scaffold's npm workflow and consumer", { skip: npmSkip || loadGateSkip() }, () => {
  let work;
  let project;
  let consumer;
  let tarball;
  let npmEnv;
  /** The shape the installed glue carries: "dynamic" (a core is required) or "standalone". */
  let shape;

  before(async () => {
    work = mkdtempSync(join(SCRATCH_ROOT, "rho-libscaf-npm-"));
    npmEnv = npmEnvironment(work);
    project = join(work, "sample");
    assert.equal(rhoIn(work, "init", "--lib", "sample").status, 0);
    assert.equal(npm(["run", "pack"], project, npmEnv).status, 0, "npm run pack must work on the fresh scaffold");

    const pkg = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
    tarball = join(project, "dist", `${pkg.name}-${pkg.version}.tgz`);
    assert.ok(existsSync(tarball), `the pack script must write ${pkg.name}-${pkg.version}.tgz`);

    consumer = join(work, "consumer");
    mkdirSync(consumer, { recursive: true });
    assert.equal(npm(["init", "-y"], consumer, npmEnv).status, 0);
    // ESM: the app's top-level awaits need it, the same way a real
    // consuming project spells itself (the README's .mjs story is ESM by
    // extension; the .ts app spells the package's type).
    const consumerPkg = JSON.parse(readFileSync(join(consumer, "package.json"), "utf8"));
    consumerPkg.type = "module";
    writeFileSync(join(consumer, "package.json"), JSON.stringify(consumerPkg, null, 2) + "\n");
    const installed = npm(["install", "--no-audit", "--no-fund", "--loglevel=error", tarball], consumer, npmEnv);
    assert.equal(installed.status, 0, `npm install of the tarball failed:\n${installed.stderr}`);

    // The shape the installed glue carries, read from the shipped bytes.
    const glue = readFileSync(join(consumer, "node_modules", "sample", "sample.js"), "utf8");
    shape = glue.includes("options.core is required") ? "dynamic" : "standalone";

    writeFileSync(
      join(consumer, "tsconfig.json"),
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
      ) + "\n",
    );

    if (shape === "dynamic") {
      // The dynamic shape's core, provisioned beside the app the way any
      // consumer would: the provider's bytes embedded in a one-function
      // module, typed from the package's own shipped interface.
      const compiler = await import(fileURLToPath(new URL("../../compiler/dist/src/index.js", import.meta.url)));
      const provider = compiler.compile("pub fn anchor() -> i32 {\n  7\n}\n", {
        build: { coreProvider: true, library: true },
      });
      assert.equal(provider.ok, true, "the core provider compile failed");
      writeFileSync(
        join(consumer, "core.mjs"),
        [
          `const BYTES = Buffer.from(${JSON.stringify(Buffer.from(provider.wasm).toString("base64"))}, "base64");`,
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
        ['import type { SampleCoreExports } from "sample";', "export function loadCore(): Promise<SampleCoreExports>;", ""].join("\n"),
      );
    }
  });

  after(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("npm test runs the suite through the dev harness", () => {
    const run = npm(["test"], project, npmEnv);
    assert.equal(run.status, 0, `npm test failed:\n${run.stdout}\n${run.stderr}`);
  });

  it("npm run build writes the artifact set", () => {
    const run = npm(["run", "build"], project, npmEnv);
    assert.equal(run.status, 0, `npm run build failed:\n${run.stdout}\n${run.stderr}`);
    assert.ok(existsSync(join(project, "dist", "sample.wasm")));
  });

  it("npm run pack writes the tarball into dist/", () => {
    const run = npm(["run", "pack"], project, npmEnv);
    assert.equal(run.status, 0, `npm run pack failed:\n${run.stdout}\n${run.stderr}`);
    assert.ok(existsSync(tarball));
  });

  it("a strict TypeScript consumer calls the library; Node runs the same program", () => {
    // The shape's loader call: the dynamic glue loads against a provided
    // core; the standalone glue loads with no options. The app is the
    // scaffold README's try.mjs story, spelled for the shape.
    const app =
      shape === "dynamic"
        ? [
            'import { loadSample, type SampleRhoModule } from "sample";',
            'import { loadCore } from "./core.mjs";',
            "",
            "const lib: SampleRhoModule = await loadSample({ core: await loadCore() });",
            "console.log(lib.twice(21));",
            'console.log(lib.greet("TS"));',
            "console.log(`live=${lib.liveObjects()}`);",
            "",
          ].join("\n")
        : [
            'import { loadSample, type SampleRhoModule } from "sample";',
            "",
            "const lib: SampleRhoModule = await loadSample();",
            "console.log(lib.twice(21));",
            'console.log(lib.greet("TS"));',
            "console.log(`live=${lib.liveObjects()}`);",
            "",
          ].join("\n");
    writeFileSync(join(consumer, "app.ts"), app);
    const checked = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
    assert.equal(checked.status, 0, `tsc rejected the consumer app:\n${checked.stdout}\n${checked.stderr}`);
    // Node 24+ runs the same erasable-TS program directly.
    const run = spawnSync(process.execPath, ["app.ts"], { cwd: consumer, encoding: "utf8" });
    assert.equal(run.status, 0, `the consumer app failed:\n${run.stderr}`);
    assert.equal(run.stdout, "42\nhello, TS!\nlive=0\n", "the boundary carries the scaffold's values exactly");
    rmSync(join(consumer, "app.ts"));

    if (shape === "dynamic") {
      // The current shape's refusal, pinned: a bare call names the core it
      // needs (the standalone landing turns this into the acceptance).
      writeFileSync(
        join(consumer, "bare.mjs"),
        [
          'import { loadSample } from "sample";',
          "try {",
          "  await loadSample();",
          '  console.log("loaded");',
          "} catch (err) {",
          "  console.log(String(err.message));",
          "}",
          "",
        ].join("\n"),
      );
      const bare = spawnSync(process.execPath, ["bare.mjs"], { cwd: consumer, encoding: "utf8" });
      assert.equal(bare.status, 0, bare.stderr);
      assert.ok(bare.stdout.includes("options.core is required"), `the bare call should name the core it needs: ${bare.stdout}`);
      rmSync(join(consumer, "bare.mjs"));
    }
  });

  it("tsc refuses a mis-typed call against the surface", () => {
    const load =
      shape === "dynamic"
        ? 'const lib: SampleRhoModule = await loadSample({ core: await loadCore() });'
        : "const lib: SampleRhoModule = await loadSample();";
    writeFileSync(
      join(consumer, "mistyped.ts"),
      [
        'import { loadSample, type SampleRhoModule } from "sample";',
        ...(shape === "dynamic" ? ['import { loadCore } from "./core.mjs";'] : []),
        "",
        load,
        '// The probe spells a call the declarations refuse: a string result held as a number.',
        'const misTyped: number = lib.greet("x");',
        "void misTyped;",
        "",
      ].join("\n"),
    );
    try {
      const run = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
      assert.equal(run.status, 2, "tsc must refuse the mis-typed call");
      assert.match(`${run.stdout}\n${run.stderr}`, /string.*is not assignable to type.*number/, "the error names both types");
    } finally {
      rmSync(join(consumer, "mistyped.ts"));
    }
  });

  it("the consumer loads with no options — the standalone acceptance", async (t) => {
    if (shape === "dynamic") {
      t.skip(
        "the standalone --lib shape is not this build's default yet — the current glue's loader requires a core instance; the acceptance runs when the standalone shape lands",
      );
      return;
    }
    // The standalone shape IS the no-options call: the same story the
    // scaffold README spells, run end to end through tsc --strict and Node.
    writeFileSync(
      join(consumer, "nocore.ts"),
      [
        'import { loadSample, type SampleRhoModule } from "sample";',
        "",
        "const lib: SampleRhoModule = await loadSample();",
        "console.log(lib.twice(21));",
        'console.log(lib.greet("TS"));',
        "console.log(`live=${lib.liveObjects()}`);",
        "",
      ].join("\n"),
    );
    try {
      const checked = spawnSync(TSC, ["-p", "."], { cwd: consumer, encoding: "utf8" });
      assert.equal(checked.status, 0, `tsc rejected the no-options app:\n${checked.stdout}\n${checked.stderr}`);
      const run = spawnSync(process.execPath, ["nocore.ts"], { cwd: consumer, encoding: "utf8" });
      assert.equal(run.status, 0, `the no-options app failed:\n${run.stderr}`);
      assert.equal(run.stdout, "42\nhello, TS!\nlive=0\n");
    } finally {
      rmSync(join(consumer, "nocore.ts"));
    }
  });
});

describe("the library scaffold's help surface", () => {
  it("init and new list the --lib arm on their pages", () => {
    for (const cmd of ["init", "new"]) {
      const page = rhoIn(process.cwd(), "help", cmd);
      assert.equal(page.status, 0, page.stderr);
      assert.match(page.stdout, new RegExp(`Usage: rho ${cmd} \\[<dir>\\] \\[--force\\] \\| ${cmd} --lib \\[<dir>\\]`));
      assert.match(page.stdout, /--lib/);
    }
    const init = rhoIn(process.cwd(), "help", "init");
    assert.match(init.stdout, /rho init --lib sample/);
    assert.match(init.stdout, /docs\/libraries\.md/);
  });
});
