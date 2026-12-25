/**
 * The published JS surface's consumer law (139f): a facade `rho build
 * --lib` generates is a complete package — its tarball installs in an
 * isolated consumer, Node resolves the import through `exports` with no rho
 * compiler at runtime, and the shipped `.d.ts` type-checks a strict TS
 * consumer under NodeNext, Node16 and Bundler module resolution alike.
 * Source-side `.rho.d.ts` sidecars never ship: the tarball carries none,
 * and the published types are the facade's own `.d.ts`. The maps stay
 * independent: the rho map is the wasm's own `<name>.wasm.map` sibling (the
 * exact name the module's `sourceMappingURL` section spells), the facade's
 * JS and `.d.ts` carry no `sourceMappingURL` of their own, and a TS host
 * compiled beside the facade maps only itself — nothing composes a rho map
 * with a TS map. The mixed package packs the same surface end to end: the
 * authored package.json merges with the projection, the staging carries the
 * rho sources and the TS host beside the generated facade, and the
 * installed package answers its exports to Node and tsc alike.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TSC = join(ROOT, "node_modules", ".bin", "tsc");

const NPM_AVAILABLE = spawnSync("npm", ["--version"], { encoding: "utf8" }).status === 0;
const npmSkip = NPM_AVAILABLE ? false : "npm is not on PATH — the pack-and-install legs need it";
const tscSkip = exists(TSC) ? false : "tsc is not installed — the module-resolution legs need it";

function exists(file) {
  try {
    readFileSync(file);
    return true;
  } catch {
    return false;
  }
}

function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

function run(bin, args, cwd, env) {
  const proc = spawnSync(bin, args, { encoding: "utf8", cwd, env: env ?? process.env });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-facade-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function put(dir, relPath, text) {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

/** npm's environment for a run under the test's scratch dir (hermetic cache). */
function npmEnv(scratch) {
  return { ...process.env, npm_config_cache: join(scratch, "npm-cache") };
}

/** The module prefix the facade's `.d.ts` carries, read off the file itself. */
function modulePrefixOf(dtsText) {
  const match = /export interface (\w+)RhoModule/.exec(dtsText);
  assert.ok(match, "the facade declares its module interface");
  return match[1];
}

/** The consumer app sources a facade consumer writes, typed by the shipped `.d.ts`. */
function consumerAppTs(prefix) {
  return [
    `import geomlib, { twice, type ${prefix}RhoModule } from "geomlib";`,
    "",
    "const n: number = twice(21);",
    "if (n !== 42) throw new Error(`bad twice: ${String(n)}`);",
    `const mod: ${prefix}RhoModule = geomlib;`,
    "console.log(`twice=${String(mod.twice(21))} live=${String(mod.liveObjects())}`);",
    "",
  ].join("\n");
}

/** The three module resolutions a published facade is held to. */
const RESOLUTIONS = [
  { name: "NodeNext", module: "NodeNext" },
  { name: "Node16", module: "Node16" },
  { name: "Bundler", module: "ESNext" },
];

describe("the published facade's consumer law", { skip: npmSkip || tscSkip || loadGateSkip() }, () => {
  /** Build the facade project and pack its dist artifact set into a tarball. */
  function buildFacadeTarball(dir, buildArgs = []) {
    const project = join(dir, "geomlib");
    put(
      project,
      "rho.toml",
      ['[package]', 'name = "geomlib"', 'version = "1.0.0"', 'description = "the geometry miniature"', 'license = "MIT"', "", ""].join("\n"),
    );
    put(project, "src/main.rho", "pub fn twice(n: i32) -> i32 {\n  return n * 2;\n}\n");
    const build = rhoIn(project, "build", "--lib", "--out", "dist", ...buildArgs);
    assert.equal(build.status, 0, build.stderr);
    const packed = run("npm", ["pack", "--pack-destination", dir], join(project, "dist"), npmEnv(dir));
    assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
    return { project, tarball: join(dir, "geomlib-1.0.0.tgz") };
  }

  /** An isolated consumer with the tarball installed. */
  function installConsumer(dir, tarball) {
    const consumer = join(dir, "consumer");
    mkdirSync(consumer, { recursive: true });
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }, null, 2) + "\n");
    const installed = run(
      "npm",
      ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", tarball],
      consumer,
      npmEnv(dir),
    );
    assert.equal(installed.status, 0, `npm install failed: ${installed.stderr}`);
    return consumer;
  }

  it("the tarball installs, Node resolves the import through exports, and no compiler runs", () =>
    inScratch((dir) => {
      const { tarball } = buildFacadeTarball(dir);
      const consumer = installConsumer(dir, tarball);
      // The runtime surface: a plain Node import of the package — the
      // shipped glue instantiates the shipped wasm, no rho toolchain
      // anywhere in the consumer's tree.
      writeFileSync(
        join(consumer, "app.mjs"),
        [
          'import geomlib, { twice } from "geomlib";',
          "const n = twice(21);",
          "if (n !== 42) throw new Error(`bad twice: ${String(n)}`);",
          "console.log(`twice=${String(n)} live=${String(geomlib.liveObjects())}`);",
          "",
        ].join("\n"),
      );
      const ran = run(process.execPath, ["app.mjs"], consumer);
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(ran.stdout, "twice=42 live=0\n");
    }));

  for (const resolution of RESOLUTIONS) {
    it(`a strict TS consumer type-checks under ${resolution.name} module resolution`, () =>
      inScratch((dir) => {
        const { tarball } = buildFacadeTarball(dir);
        const consumer = installConsumer(dir, tarball);
        const dts = readFileSync(join(consumer, "node_modules", "geomlib", "geomlib.d.ts"), "utf8");
        writeFileSync(join(consumer, "app.ts"), consumerAppTs(modulePrefixOf(dts)));
        writeFileSync(
          join(consumer, `tsconfig.${resolution.name}.json`),
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: resolution.module,
                moduleResolution: resolution.name,
                strict: true,
                noEmit: true,
                skipLibCheck: false,
              },
              include: ["app.ts"],
            },
            null,
            2,
          ) + "\n",
        );
        const checked = run(TSC, ["-p", `tsconfig.${resolution.name}.json`], consumer);
        assert.equal(checked.status, 0, `tsc (${resolution.name}) rejected the consumer:\n${checked.stdout}\n${checked.stderr}`);
      }));
  }

  it("the tarball ships no source-side .rho.d.ts, and the facade's types are its own .d.ts", () =>
    inScratch((dir) => {
      const { tarball } = buildFacadeTarball(dir);
      const listing = run("tar", ["-tzf", tarball], dir);
      assert.equal(listing.status, 0, listing.stderr);
      const entries = listing.stdout.split("\n").filter((line) => line !== "");
      assert.equal(
        entries.some((entry) => entry.endsWith(".rho.d.ts")),
        false,
        "the ephemeral sidecars never ship: " + entries.join(", "),
      );
      assert.equal(
        entries.some((entry) => entry.endsWith(".rho")),
        false,
        "a compiled-only facade carries no rho sources either",
      );
      assert.ok(entries.includes("package/geomlib.d.ts"), "the published types are the facade's own .d.ts");
    }));

  it("map independence: the facade JS and .d.ts carry no map reference, and a plain build ships no map", () =>
    inScratch((dir) => {
      const { project, tarball } = buildFacadeTarball(dir);
      // The plain (map-less) build: no map artifact, no section, and the
      // JS/TS text the package ships carries no sourceMappingURL of its
      // own — a rho map is the wasm's concern, never the glue's or the
      // declarations'.
      const js = readFileSync(join(project, "dist", "geomlib.js"), "utf8");
      const dts = readFileSync(join(project, "dist", "geomlib.d.ts"), "utf8");
      assert.equal(js.includes("sourceMappingURL"), false, "the glue carries no map reference");
      assert.equal(dts.includes("sourceMappingURL"), false, "the declarations carry no map reference");
      assert.equal(run("tar", ["-tzf", tarball], dir).stdout.includes(".wasm.map"), false, "a plain build ships no map");

      // A TS host compiled beside the facade maps ONLY itself: its source
      // map's sources name the host source, and nothing in either artifact
      // references the other's map — no tool composes a rho map with a TS
      // map.
      const consumer = installConsumer(dir, tarball);
      writeFileSync(
        join(consumer, "host.ts"),
        ['import { twice } from "geomlib";', "export function answer(): number {", "  return twice(21);", "}", ""].join("\n"),
      );
      writeFileSync(
        join(consumer, "tsconfig.host.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              strict: true,
              declaration: true,
              sourceMap: true,
              outDir: "out",
            },
            include: ["host.ts"],
          },
          null,
          2,
        ) + "\n",
      );
      const compiled = run(TSC, ["-p", "tsconfig.host.json"], consumer);
      assert.equal(compiled.status, 0, `tsc failed:\n${compiled.stdout}\n${compiled.stderr}`);
      const hostMap = JSON.parse(readFileSync(join(consumer, "out", "host.js.map"), "utf8"));
      assert.deepEqual(hostMap.sources, ["../host.ts"], "the TS map names the TS source alone");
      assert.equal(
        JSON.stringify(hostMap).includes("geomlib"),
        false,
        "the TS map names no facade artifact — the TS map is the TS artifact's alone",
      );
      const hostJs = readFileSync(join(consumer, "out", "host.js"), "utf8");
      assert.match(hostJs, /sourceMappingURL=host\.js\.map/, "the TS artifact points at its own map");
      assert.equal(hostJs.includes(".wasm.map"), false, "the TS artifact never references the rho map");
    }));

  it("the sourcemap build ships the map under the exact name the section spells, sources package-relative", () =>
    inScratch((dir) => {
      const project = join(dir, "geomlib");
      put(
        project,
        "rho.toml",
        ['[package]', 'name = "geomlib"', 'version = "1.0.0"', "", "[build]", 'sourcemap-sources = "paths"', "", ""].join("\n"),
      );
      put(project, "src/main.rho", "pub fn twice(n: i32) -> i32 {\n  return n * 2;\n}\n");
      const build = rhoIn(project, "build", "--lib", "--sourcemap", "--out", "dist");
      assert.equal(build.status, 0, build.stderr);
      // The asset-name law: the shipped map is `<name>.wasm.map` beside
      // `<name>.wasm` — the exact string the module's sourceMappingURL
      // section spells — and the package document names it in `files`.
      const sectionUrl = sourceMappingURLOf(readFileSync(join(project, "dist", "geomlib.wasm")));
      assert.equal(sectionUrl, "geomlib.wasm.map");
      const map = JSON.parse(readFileSync(join(project, "dist", "geomlib.wasm.map"), "utf8"));
      assert.deepEqual(map.sources, ["src/main.rho"], "the published map names package-relative sources");
      assert.ok(!("sourcesContent" in map), "the published map embeds no source text");
      const doc = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
      assert.deepEqual(doc.files, ["geomlib.wasm", "geomlib.wasm.map", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json"]);

      // The installed package: the map rides the tarball beside the wasm.
      const { tarball } = { tarball: join(dir, "geomlib-1.0.0.tgz") };
      const packed = run("npm", ["pack", "--pack-destination", dir], join(project, "dist"), npmEnv(dir));
      assert.equal(packed.status, 0, packed.stderr);
      const consumer = installConsumer(dir, tarball);
      assert.equal(exists(join(consumer, "node_modules", "geomlib", "geomlib.wasm.map")), true, "the map installs beside the wasm");
    }));
});

/** The module's `sourceMappingURL` custom section payload, or undefined. */
function sourceMappingURLOf(wasm) {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const readU32 = () => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8;
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
    }
    i = end;
  }
  return undefined;
}

/**
 * The mixed package end to end: rho sources and an authored TS host in the
 * source root, the generated facade in dist/, and the JS surface authored
 * in package.json. `rho pack` merges the authored surface with the
 * projection, stages both surfaces, the tarball installs in an isolated
 * consumer, and the JS consumer resolves through exports — Node runs the
 * facade, and the same import type-checks under all three module
 * resolutions.
 */
describe("the mixed package packs and installs end to end", { skip: npmSkip || tscSkip || loadGateSkip() }, () => {
  it("packs both surfaces, installs in an isolated consumer, and its exports answer Node and tsc", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      put(
        project,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.2.0"', 'description = "a mixed rho package"', 'license = "MIT"', "", ""].join("\n"),
      );
      put(project, "src/main.rho", "pub fn answer() -> i32 {\n  return 42;\n}\n");
      put(
        project,
        "src/host.ts",
        ['import { answer } from "../dist/app.js";', "export function shout(): string {", '  return `the answer is ${String(answer())}`;', "}", ""].join("\n"),
      );
      // The facade the production flow generates before packing.
      const build = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(build.status, 0, build.stderr);
      // The authored JS surface: exports through the generated facade, the
      // identity rows a stale convenience copy (rho.toml is the authority).
      writeFileSync(
        join(project, "package.json"),
        JSON.stringify(
          {
            name: "app",
            version: "0.1.0",
            type: "module",
            exports: {
              ".": { types: "./dist/app.d.ts", default: "./dist/app.js" },
              "./package.json": "./package.json",
            },
            types: "./dist/app.d.ts",
            files: ["dist", "src"],
            sideEffects: false,
          },
          null,
          2,
        ) + "\n",
      );
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      assert.match(pack.stdout, /the authored JS surface merged with the projection/);
      const staging = join(project, "target", "pack");
      // Both surfaces staged: the generated facade, the rho source, the
      // authored TS host — and no .rho.d.ts anywhere.
      assert.deepEqual(readdirSync(staging).sort(), ["dist", "package.json", "rho.toml", "src"]);
      assert.deepEqual(readdirSync(join(staging, "src")).sort(), ["host.ts", "main.rho"]);
      const merged = JSON.parse(readFileSync(join(staging, "package.json"), "utf8"));
      assert.equal(merged.version, "0.2.0", "the rho-owned identity, from rho.toml");
      assert.deepEqual(merged.exports["."], { types: "./dist/app.d.ts", default: "./dist/app.js" }, "the authored exports, verbatim");

      const packed = run("npm", ["pack", "--pack-destination", dir], staging, npmEnv(dir));
      assert.equal(packed.status, 0, packed.stderr);
      const listing = run("tar", ["-tzf", join(dir, "app-0.2.0.tgz")], dir);
      assert.equal(listing.status, 0, listing.stderr);
      const entries = listing.stdout.split("\n").filter((line) => line !== "");
      assert.equal(entries.some((entry) => entry.endsWith(".rho.d.ts")), false, "no ephemeral sidecar ships");
      assert.ok(entries.includes("package/src/host.ts"), "the authored TS host ships");
      assert.ok(entries.includes("package/src/main.rho"), "the rho source ships");
      assert.ok(entries.includes("package/dist/app.js"), "the generated facade ships");

      // The isolated consumer: Node answers the exports, tsc type-checks
      // them under every resolution the law names.
      const consumer = join(dir, "consumer");
      mkdirSync(consumer, { recursive: true });
      writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }, null, 2) + "\n");
      const installed = run(
        "npm",
        ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", join(dir, "app-0.2.0.tgz")],
        consumer,
        npmEnv(dir),
      );
      assert.equal(installed.status, 0, installed.stderr);
      writeFileSync(
        join(consumer, "app.mjs"),
        ['import app, { answer } from "app";', "if (answer() !== 42) throw new Error(`bad answer: ${String(answer())}`);", "console.log(`answer=${String(answer())} live=${String(app.liveObjects())}`);", ""].join("\n"),
      );
      const ran = run(process.execPath, ["app.mjs"], consumer);
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(ran.stdout, "answer=42 live=0\n");

      const dts = readFileSync(join(consumer, "node_modules", "app", "dist", "app.d.ts"), "utf8");
      const prefix = modulePrefixOf(dts);
      writeFileSync(
        join(consumer, "app.ts"),
        [
          `import app, { answer, type ${prefix}RhoModule } from "app";`,
          "const n: number = answer();",
          "if (n !== 42) throw new Error(`bad answer: ${String(n)}`);",
          `const mod: ${prefix}RhoModule = app;`,
          "console.log(`typed=${String(mod.trapState().kind)}`);",
          "",
        ].join("\n"),
      );
      for (const resolution of RESOLUTIONS) {
        writeFileSync(
          join(consumer, `tsconfig.${resolution.name}.json`),
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: resolution.module,
                moduleResolution: resolution.name,
                strict: true,
                noEmit: true,
              },
              include: ["app.ts"],
            },
            null,
            2,
          ) + "\n",
        );
        const checked = run(TSC, ["-p", `tsconfig.${resolution.name}.json`], consumer);
        assert.equal(checked.status, 0, `tsc (${resolution.name}) rejected the mixed consumer:\n${checked.stdout}\n${checked.stderr}`);
      }
    }));
});
