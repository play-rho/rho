/**
 * Black-box tests of `rho build --lib` — the library-packaging build that
 * writes the publishable artifact set (module + glue loader + declarations
 * + package.json skeleton) into one directory, and of the ABI version the
 * set carries (v1: the first published ABI — the constant a consumer pins
 * against, so a stale pin cannot hide behind the symbol).
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does, and consumes the artifact set the way a user's Node app does: an
 * import of the generated glue's default loader and real calls across the
 * boundary. The example project `examples/library` builds here too — its
 * vendored library is the documented miniature of the whole story.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readRhoAbi, RHO_ABI_VERSION } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-lib-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A library project: no `main` in the library source, a dead helper, a dead main. */
function makeLibProject(dir, name = "geomlib") {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(
    join(project, "rho.toml"),
    `[package]\nname = "${name}"\nversion = "0.1.0"\n`,
  );
  writeFileSync(
    join(project, "src", "main.rho"),
    [
      "pub fn twice(x: i32) -> i32 {",
      "  x * 2",
      "}",
      "",
      "pub fn describe(name: string) -> string {",
      '  "lib:${name}"',
      "}",
      "",
      "fn deadHelper() -> i32 {",
      "  12345",
      "}",
      "",
      "fn main() -> i32 {",
      "  deadHelper()",
      "}",
      "",
    ].join("\n"),
  );
  return project;
}

describe("rho build --lib", () => {
  it("writes the four-file artifact set with a wired package.json skeleton", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, `--lib build failed:\n${run.stderr}`);
      for (const file of ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "package.json"]) {
        assert.ok(
          readFileSync(join(project, "dist", file)).length > 0,
          `dist/${file} must exist and be non-empty`,
        );
      }
      const manifest = JSON.parse(readFileSync(join(project, "dist", "package.json"), "utf8"));
      assert.equal(manifest.name, "geomlib");
      assert.equal(manifest.version, "0.0.0", "the skeleton version awaits the author");
      assert.equal(manifest.type, "module");
      assert.deepEqual(manifest.exports, {
        ".": { types: "./geomlib.d.ts", default: "./geomlib.js" },
      });
      assert.equal(manifest.types, "./geomlib.d.ts");
      assert.deepEqual(manifest.files, ["geomlib.wasm", "geomlib.js", "geomlib.d.ts"]);
      assert.equal(manifest.sideEffects, false);
      // The tooling marker: the module the package ships, and the ABI it
      // was built against (v1).
      assert.deepEqual(manifest.rho, { abi: RHO_ABI_VERSION, module: "./geomlib.wasm" });
      assert.equal(RHO_ABI_VERSION, 1, "ABI v1 is the first published ABI");
    });
  });

  it("roots the module on the pub exports: main and dead code are gone, no WASI imports", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const wasm = readFileSync(join(project, "dist", "geomlib.wasm"));
      const mod = new WebAssembly.Module(wasm);
      const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
      // The library API is exactly the pub fns (plus the module plumbing).
      assert.ok(exportNames.includes("twice"), "the pub export ships");
      assert.ok(exportNames.includes("describe"), "the pub export ships");
      assert.ok(!exportNames.includes("main"), "main is not a library export");
      assert.ok(!exportNames.includes("_start"), "no WASI command wrapper on a library");
      assert.ok(!exportNames.includes("deadHelper"), "unreachable code is tree-shaken");
      const imports = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`);
      assert.deepEqual(imports, [], "a non-printing library imports nothing");
      // The section the glue and declarations derive from: version 1.
      const abi = readRhoAbi(wasm);
      assert.equal(abi.version, RHO_ABI_VERSION, "rho_abi format version 1");
    });
  });

  it("generates module-prefixed names: two libraries' sets cannot collide", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const dts = readFileSync(join(project, "dist", "geomlib.d.ts"), "utf8");
      assert.match(dts, /export interface GeomlibRhoModule \{/);
      assert.match(dts, /export interface GeomlibLoadOptions \{/);
      assert.match(dts, /export declare function loadGeomlib\(source: BufferSource/);
      assert.match(dts, /export default function loadGeomlibFromUrl\(/);
      assert.match(dts, /rho ABI version 1\./, "the declarations pin ABI v1");
      const js = readFileSync(join(project, "dist", "geomlib.js"), "utf8");
      assert.match(js, /export async function loadGeomlib\(/);
      assert.match(js, /export default async function loadGeomlibFromUrl\(/);
      assert.match(js, /new URL\("\.\/geomlib\.wasm", import\.meta\.url\)/, "the loader reads the sibling wasm");
    });
  });

  it("consumes from Node through the package shape: the default loader instantiates the sibling wasm", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const mod = await import(pathToFileURL(join(project, "dist", "geomlib.js")).href);
      assert.equal(typeof mod.default, "function", "the default export is the loader");
      const lib = await mod.default();
      assert.equal(lib.twice(21), 42);
      assert.equal(lib.describe("geom"), "lib:geom");
      assert.equal(lib.liveObjects(), 0, "clean calls leave the heap empty");
    });
  });

  it("works from a single file too, named by the file's stem", async () => {
    await inScratch(async (dir) => {
      const source = join(dir, "textlib.rho");
      writeFileSync(source, "pub fn shout(s: string) -> string {\n  s + \"!\"\n}\n");
      const run = rhoIn(dir, "build", "--lib", "textlib.rho", "--out", "out");
      assert.equal(run.status, 0, run.stderr);
      for (const file of ["textlib.wasm", "textlib.js", "textlib.d.ts", "package.json"]) {
        assert.ok(readFileSync(join(dir, "out", file)).length > 0, `out/${file} must exist`);
      }
      const manifest = JSON.parse(readFileSync(join(dir, "out", "package.json"), "utf8"));
      assert.equal(manifest.name, "textlib", "the file stem names the package");
    });
  });

  it("defaults the output directory to dist/", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "--lib");
      assert.equal(run.status, 0, run.stderr);
      assert.ok(readFileSync(join(project, "dist", "geomlib.wasm")).length > 0);
    });
  });

  it("refuses the single-file flags: the artifact set is the shape", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const withO = rhoIn(project, "build", "--lib", "-o", "x.wasm");
      assert.equal(withO.status, 1);
      assert.match(withO.stderr, /--lib.*-o.*cannot combine/);
      const withWeb = rhoIn(project, "build", "--lib", "--web");
      assert.equal(withWeb.status, 1);
      assert.match(withWeb.stderr, /--lib.*--web.*cannot combine/);
      const withDts = rhoIn(project, "build", "--lib", "--dts");
      assert.equal(withDts.status, 1);
      assert.match(withDts.stderr, /--lib.*--dts.*cannot combine/);
    });
  });

  it("builds the examples/library vendored library — the documented miniature", async () => {
    await inScratch(async (dir) => {
      // A copy, so the example tree stays clean (dist/ is gitignored, but a
      // test should not write into the source tree at all).
      const vendor = join(ROOT, "examples", "library", "vendor", "geomlib");
      const copy = join(dir, "geomlib");
      spawnSync("cp", ["-R", vendor, copy], { encoding: "utf8" });
      const run = rhoIn(copy, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const mod = await import(pathToFileURL(join(copy, "dist", "geomlib.js")).href);
      const lib = await mod.default();
      assert.equal(lib.area(5, 6), 30);
      assert.equal(lib.describe(5, 6), "rect 5x6 area 30");
      assert.equal(lib.liveObjects(), 0);
    });
  });

  it("a program build is unchanged: main still exports with its _start wrapper", async () => {
    await inScratch(async (dir) => {
      const project = makeLibProject(dir);
      const run = rhoIn(project, "build", "-o", "prog.wasm");
      assert.equal(run.status, 0, run.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(project, "prog.wasm")));
      const names = WebAssembly.Module.exports(mod).map((e) => e.name);
      assert.ok(names.includes("main"));
      assert.ok(names.includes("_start"));
      // The program law is unchanged: main and the pub exports ride together.
      assert.ok(names.includes("twice"), "a program build exports its pub fns beside main");
      assert.ok(!names.includes("deadHelper"), "unreachable code is tree-shaken here too");
    });
  });
});
