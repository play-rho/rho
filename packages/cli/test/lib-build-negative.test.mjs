/**
 * Black-box negative and edge legs of `rho build --lib` — the shapes the
 * happy-path tests around lib-build.test.mjs do not walk: the flag
 * context's own edges (`--names` exists only beside `--lib`), the manifest
 * refusals the library path reads (a bad package name, an unknown `[lib]`
 * key, a non-true `[lib.instantiate]` value), the export-surface
 * collision (a pub fn cannot take a name the compiled module already
 * exports), and the empty export set — a library with no pub items at all,
 * which still builds the full artifact set and loads against a core
 * instance answering nothing but its own package face.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compile } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-lib-neg-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A library project: `[package]` plus one source file the caller spells. */
function makeLibProject(dir, name, source) {
  const project = join(dir, "proj");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
  writeFileSync(join(project, "src", "main.rho"), source);
  return project;
}

/** A core instance for the dynamic shape: the provider's exports object. */
async function makeCore() {
  const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
  assert.equal(provider.ok, true, "the core provider compile failed");
  const wasi = { fd_write: () => {}, fd_read: () => new Uint8Array(0), proc_exit: () => {} };
  const { instance } = await WebAssembly.instantiate(provider.wasm, { wasi_snapshot_preview1: wasi });
  return instance.exports;
}

describe("rho build --lib: the negative and edge shapes", () => {
  it("refuses --names without --lib: the flag exists only in the library context", () =>
    inScratch((dir) => {
      // The flag-context law: `--names` keeps a --lib build's name section,
      // so a plain build naming it is an unknown flag — the same refusal
      // --out has always answered outside --lib.
      const file = join(dir, "small.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "build", file, "--names", "-o", "out.wasm");
      assert.equal(run.status, 2);
      assert.match(run.stderr, /error: unknown flag '--names' for 'rho build'/);
      assert.match(run.stderr, /accepted flags:/);
      assert.equal(existsSync(join(dir, "out.wasm")), false, "nothing should be written");
    }));

  it("refuses a --lib build whose package name the manifest law rejects", () =>
    inScratch((dir) => {
      const project = makeLibProject(dir, "bad name!", "pub fn one() -> i32 { 1 }\n");
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /invalid package name 'bad name!'/);
      assert.match(run.stderr, /use letters, digits, '\.', '_' or '-', starting with a letter or digit/);
      assert.equal(existsSync(join(project, "dist")), false, "no artifact set is written");
    }));

  it("refuses an unknown [lib] key, naming the one key the table carries", () =>
    inScratch((dir) => {
      const project = makeLibProject(dir, "libkey", "pub fn one() -> i32 { 1 }\n");
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "libkey"\nversion = "0.1.0"\n\n[lib]\nbogus = true\n');
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /unknown '\[lib\]' key 'bogus' — known keys: instantiate/);
      assert.equal(existsSync(join(project, "dist")), false, "no artifact set is written");
    }));

  it("refuses a [lib.instantiate] value that is not the true include flag", () =>
    inScratch((dir) => {
      const project = makeLibProject(dir, "libinst", "pub fn one() -> i32 { 1 }\n");
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "libinst"\nversion = "0.1.0"\n\n[lib.instantiate]\ndup = false\n');
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /'\[lib\.instantiate\] dup' must be true \(the include flag\), found boolean/);
      assert.equal(existsSync(join(project, "dist")), false, "no artifact set is written");
    }));

  it("refuses a pub export that collides with a name the compiled module exports", () =>
    inScratch((dir) => {
      const project = makeLibProject(
        dir,
        "collidelib",
        "pub fn __rho_live_objects() -> i64 { 0 }\n",
      );
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /exported function '__rho_live_objects' collides with a name the compiled module exports/);
      assert.match(run.stderr, /pick another/);
      assert.equal(existsSync(join(project, "dist")), false, "no artifact set is written");
    }));

  it("the empty export set builds the full artifact set and loads answering only its package face", async () =>
    inScratch(async (dir) => {
      // A library with no pub items: no export surface to root the module
      // on, yet the package shape still ships — the module, the glue, the
      // declarations, the ABI identity and the package skeleton — and the
      // loader instantiates against a core instance with nothing but the
      // package face (buildId, liveObjects, memory, trapState).
      const project = makeLibProject(dir, "emptylib", "fn helper() -> i32 { 1 }\n");
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const dist = join(project, "dist");
      assert.deepEqual(
        readdirSync(dist).sort(),
        ["emptylib.abi.json", "emptylib.d.ts", "emptylib.js", "emptylib.wasm", "package.json"],
        "the five-file artifact set ships even with zero exports",
      );
      const manifest = JSON.parse(readFileSync(join(dist, "package.json"), "utf8"));
      assert.equal(manifest.name, "emptylib", "the skeleton names the package");
      const mod = await import(pathToFileURL(join(dist, "emptylib.js")).href);
      const lib = await mod.default({ core: await makeCore() });
      assert.deepEqual(
        Object.keys(lib).sort(),
        ["buildId", "liveObjects", "memory", "trapState"],
        "the loader answers only the package face — zero user exports",
      );
      assert.equal(lib.liveObjects(), 0, "the empty module runs leak-free");
    }));
});
