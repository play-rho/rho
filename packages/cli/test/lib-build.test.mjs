/**
 * Black-box tests of `rho build --lib` — the library-packaging build that
 * writes the publishable artifact set (module + glue loader + declarations
 * + package.json skeleton) into one directory, and of the ABI version the
 * set carries (v2: the current ABI — the constant a consumer pins
 * against, so a stale pin cannot hide behind the symbol).
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does, and consumes the artifact set the way a user's Node app does: an
 * import of the generated glue's default loader and real calls across the
 * boundary. The example project `examples/projects/library` builds here too — its
 * vendored library is the documented miniature of the whole story.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** A library project: no `main` in the library source, a dead helper, a dead main,
 * plus pub type/const surface marks that must never become exports. */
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
      "pub struct Rect {",
      "  w: i32,",
      "  h: i32,",
      "}",
      "",
      "pub const LABEL: string = \"geom\";",
      "",
      "pub fn twice(x: i32) -> i32 {",
      "  x * 2",
      "}",
      "",
      "pub fn describe(name: string) -> string {",
      "  \"lib:${name}\"",
      "}",
      "",
      "pub fn area(r: Rect) -> i32 {",
      "  r.w * r.h",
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
      // was built against.
      assert.deepEqual(manifest.rho, { abi: RHO_ABI_VERSION, module: "./geomlib.wasm" });
      assert.equal(RHO_ABI_VERSION, 7, "ABI v7 is the current ABI (v2 added the parameter names, v3 the Option/Result slot offsets, v4 the export parameters' trailing defaults, v5 the module's wasm feature set, v6 the capability set, v7 the exported-type table)");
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
      assert.ok(exportNames.includes("area"), "the pub export over the pub struct ships");
      assert.ok(!exportNames.includes("main"), "main is not a library export");
      assert.ok(!exportNames.includes("_start"), "no WASI command wrapper on a library");
      assert.ok(!exportNames.includes("deadHelper"), "unreachable code is tree-shaken");
      // `pub` on a struct or a const marks the module's surface for importers
      // and rho doc, never the host ABI: the root file's Rect and LABEL ride
      // no export slot of their own — Rect reaches the host only inside the
      // `area` export's rho_abi signature.
      assert.ok(!exportNames.includes("Rect"), "a pub struct is not a wasm export");
      assert.ok(!exportNames.includes("LABEL"), "a pub const is not a wasm export");
      const imports = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`);
      assert.deepEqual(imports, [], "a non-printing library imports nothing");
      // The section the glue and declarations derive from: version 2.
      const abi = readRhoAbi(wasm);
      assert.equal(abi.version, RHO_ABI_VERSION, "rho_abi format version");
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
      assert.match(dts, new RegExp(`rho ABI version ${RHO_ABI_VERSION}\\.`), "the declarations pin the compiler's ABI version");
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
      // The root file's pub struct crosses inside the pub fn export's
      // rho_abi signature: a plain object in, a plain i32 back.
      assert.equal(lib.area({ w: 5, h: 6 }), 30);
      assert.equal(lib.liveObjects(), 0, "clean calls leave the heap empty");
    });
  });

  it("a manifest [web.views] section rides the package path: typed views through the npm loader", async () => {
    await inScratch(async (dir) => {
      // The [web] section is a project setting, so a library project can
      // opt its exports into view mode; the packaged glue is the same glue
      // `rho build --web` writes, views and all.
      const project = join(dir, "kernellib");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "rho.toml"),
        ['[package]', 'name = "kernellib"', 'version = "0.1.0"', "", "[web.views]", "ramp = true", "", ""].join("\n"),
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "pub fn ramp(n: i32) -> Array[i32] {",
          "  let mut a: Array[i32] = Array.new();",
          "  let mut i = 0;",
          "  while i < n {",
          "    a.push(i);",
          "    i += 1;",
          "  }",
          "  a",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "build", "--lib", "--out", "dist");
      assert.equal(run.status, 0, run.stderr);
      const dts = readFileSync(join(project, "dist", "kernellib.d.ts"), "utf8");
      assert.match(dts, /ramp\(n: number\): Int32Array;/, "the exact class, view or copy");
      assert.match(dts, /release\(view: Int32Array\): void;/, "the release union spells this module's one view class");
      const mod = await import(pathToFileURL(join(project, "dist", "kernellib.js")).href);
      const lib = await mod.default();
      const v = lib.ramp(4);
      assert.ok(v instanceof Int32Array);
      assert.deepEqual([...v], [0, 1, 2, 3]);
      assert.equal(lib.liveObjects(), 1, "the view's object stays host-owned");
      lib.release(v);
      assert.equal(lib.liveObjects(), 0, "release(view) is the same law through the package loader");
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

  it("builds the examples/projects/library vendored library — the documented miniature", async () => {
    await inScratch(async (dir) => {
      // A copy, so the example tree stays clean (dist/ is gitignored, but a
      // test should not write into the source tree at all).
      const vendor = join(ROOT, "examples", "projects", "library", "vendor", "geomlib");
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

  it("two libraries' artifact sets coexist in one strict TypeScript app — the multi-module law, proven", async () => {
    await inScratch(async (dir) => {
      // Library one: a single-file lib (named by the file's stem). Library
      // two: a manifest project (named by the package name). Each carries a
      // pub fn with NAMED parameters, so the ABI v2 names ride the
      // declarations the app calls through.
      writeFileSync(
        join(dir, "gpio.rho"),
        [
          "pub fn setPin(pin: i32, high: bool) -> i32 {",
          "  if high { pin } else { 0 - pin }",
          "}",
          "",
          "pub fn pulse(width: i64) -> i64 {",
          "  width * 2",
          "}",
          "",
          "pub fn scale(ys: Array[i32], k: i32) -> Array[i32] {",
          "  let mut out: Array[i32] = Array.new();",
          "  let mut i = 0;",
          "  while i < ys.len() {",
          "    out.push(ys.get(i) * k);",
          "    i += 1;",
          "  }",
          "  out",
          "}",
          "",
        ].join("\n"),
      );
      const project = join(dir, "sensorpack");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "sensorpack"\nversion = "0.1.0"\n');
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "pub fn readChannel(ch: i32) -> i32 {",
          "  ch + 1",
          "}",
          "",
          "pub fn smooth(xs: Array[f32]) -> Array[f32] {",
          "  let mut out: Array[f32] = Array.new();",
          "  let mut i = 0;",
          "  while i < xs.len() {",
          "    out.push(xs.get(i) * 0.5);",
          "    i += 1;",
          "  }",
          "  out",
          "}",
          "",
        ].join("\n"),
      );
      const gpioBuild = rhoIn(dir, "build", "--lib", "gpio.rho", "--out", "gpio-dist");
      assert.equal(gpioBuild.status, 0, gpioBuild.stderr);
      // `--out` is relative to the command's working directory, so the
      // artifact sets land side by side, exactly two installed packages'
      // shape.
      const packBuild = rhoIn(project, "build", "--lib", "--out", "../sensorpack-dist");
      assert.equal(packBuild.status, 0, packBuild.stderr);
      // The naming law visible in the artifacts: each set names ITS module —
      // the stem for the single file, the package name for the project —
      // never a generic shared name two libraries could collide on.
      const gpioDts = readFileSync(join(dir, "gpio-dist", "gpio.d.ts"), "utf8");
      const packDts = readFileSync(join(dir, "sensorpack-dist", "sensorpack.d.ts"), "utf8");
      assert.match(gpioDts, /export interface GpioRhoModule \{/);
      assert.match(gpioDts, /setPin\(pin: number, high: boolean\): number;/, "the ABI v2 source names in the glue d.ts");
      assert.match(gpioDts, /pulse\(width: bigint \| number\): bigint;/);
      assert.match(gpioDts, /scale\(ys: number\[\] \| Int32Array, k: number\): Int32Array;/, "the typed-array union on a collection parameter, the exact class on its result");
      assert.match(packDts, /export interface SensorpackRhoModule \{/);
      assert.match(packDts, /readChannel\(ch: number\): number;/);
      assert.match(packDts, /smooth\(xs: number\[\] \| Float32Array\): Float32Array;/);
      // The generated package.json resolves each set's own named files: two
      // such packages installed side by side resolve independently, never to
      // a shared generic artifact.
      for (const [manifestPath, stem] of [
        [join(dir, "gpio-dist", "package.json"), "gpio"],
        [join(dir, "sensorpack-dist", "package.json"), "sensorpack"],
      ]) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        assert.deepEqual(manifest.exports, {
          ".": { types: `./${stem}.d.ts`, default: `./${stem}.js` },
        });
        assert.equal(manifest.types, `./${stem}.d.ts`);
        assert.ok(!manifest.exports["."].default.includes("index"), "no generic entry point");
      }

      // The consumer: ONE strict TypeScript source importing BOTH artifact
      // sets, typed by their module-prefixed surfaces, calling through the
      // named parameters, asserting the results.
      writeFileSync(
        join(dir, "app.mts"),
        [
          "// Consumes TWO rho library artifact sets in one strict TS app.",
          'import loadGpio, { type GpioRhoModule } from "./gpio-dist/gpio.js";',
          'import loadPack, { type SensorpackRhoModule } from "./sensorpack-dist/sensorpack.js";',
          "",
          "const gpio: GpioRhoModule = await loadGpio();",
          "const pack: SensorpackRhoModule = await loadPack();",
          "const pin: number = gpio.setPin(5, true);",
          "const echo: bigint = gpio.pulse(21n);",
          "const ch: number = pack.readChannel(41);",
          "// The collection cells, typed: a plain array in, a typed array in,",
          "// and each result is the exact typed-array class the d.ts spells.",
          "const scaled: Int32Array = gpio.scale([1, 2, 3], 10);",
          "const smoothed: Float32Array = pack.smooth(new Float32Array([2.0, 4.0]));",
          "if (pin !== 5 || echo !== 42n || ch !== 42) {",
          '  throw new Error(`cross-module calls wrong: ${pin} ${echo} ${ch}`);',
          "}",
          "if (scaled[2] !== 30 || smoothed[1] !== 2.0) {",
          '  throw new Error(`collection calls wrong: ${scaled[2]} ${smoothed[1]}`);',
          "}",
          "console.log(`setPin=${pin} pulse=${echo} readChannel=${ch} scale=${scaled[2]} smooth=${smoothed[1]} live=${gpio.liveObjects()} ${pack.liveObjects()}`);",
          "",
        ].join("\n"),
      );
      const typesRoots = join(ROOT, "node_modules", "@types");
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [typesRoots],
            },
            include: ["app.mts"],
          },
          null,
          2,
        ),
      );
      const tscBin = join(ROOT, "node_modules", ".bin", "tsc");
      if (!existsSync(tscBin)) {
        // typescript is a workspace dev dependency; without it the artifact
        // assertions above still pin the naming law.
        return;
      }
      const checked = spawnSync(tscBin, ["-p", "."], { encoding: "utf8", cwd: dir });
      assert.equal(
        checked.status,
        0,
        `tsc --strict rejected the two-library app:\n${checked.stdout}\n${checked.stderr}`,
      );
      // And the app runs: both modules answer, both heaps stay clean.
      const run = spawnSync(process.execPath, [join(dir, "app.mts")], { encoding: "utf8", cwd: dir });
      assert.equal(run.status, 0, `the two-library app failed:\n${run.stderr}`);
      assert.match(run.stdout, /setPin=5 pulse=42 readChannel=42 scale=30 smooth=2 live=0 0/);
    });
  });

  it("i64 types end-to-end: the parameter takes bigint or a safe integer number, results stay bigint, an Array[i64] crosses as BigInt64Array, and the extern direction hands the host bigints", async () => {
    await inScratch(async (dir) => {
      // One library carrying every i64 surface the boundary maps: a scalar
      // parameter and result, the identity for the exact-extremes round
      // trip, an Array[i64] parameter and result, and an extern whose i64s
      // cross back through the host.
      writeFileSync(
        join(dir, "wide.rho"),
        [
          "pub fn pulse(width: i64) -> i64 {",
          "  width * 2",
          "}",
          "",
          "pub fn echo64(v: i64) -> i64 {",
          "  v",
          "}",
          "",
          "pub fn evens(xs: Array[i64]) -> Array[i64] {",
          "  let mut out: Array[i64] = Array.new();",
          "  let mut i = 0;",
          "  while i < xs.len() {",
          "    let v = xs.get(i);",
          "    if v % 2 == 0 {",
          "      out.push(v);",
          "    }",
          "    i += 1;",
          "  }",
          "  out",
          "}",
          "",
          'extern "host" fn tick(t: i64) -> i64;',
          "",
          "pub fn tickTwice(t: i64) -> i64 {",
          "  tick(tick(t))",
          "}",
          "",
        ].join("\n"),
      );
      const build = rhoIn(dir, "build", "--lib", "wide.rho", "--out", "wide-dist");
      assert.equal(build.status, 0, build.stderr);
      // The declarations spell bigint for every i64 cell — scalar, array
      // element, and the extern both directions — never number.
      const dts = readFileSync(join(dir, "wide-dist", "wide.d.ts"), "utf8");
      // The glue's i64 law in the artifact: the safe-integer union on every
      // parameter (scalar and plain-array element), the exact bigint on every
      // result, and the extern side unchanged (the module is the caller
      // there — the engine hands the host a bigint and takes one back).
      assert.match(dts, /pulse\(width: bigint \| number\): bigint;/);
      assert.match(dts, /echo64\(v: bigint \| number\): bigint;/);
      assert.match(dts, /evens\(xs: \(bigint \| number\)\[\] \| BigInt64Array\): BigInt64Array;/, "the Array[i64] union on the parameter, the exact class on the result");
      assert.match(dts, /"tick"\(t: bigint\): bigint;/, "the extern's i64s spell bigint on the import side too");

      // The positive consumer: ONE strict TypeScript source passing BigInt
      // in, reading bigints back, typing the extern host object from the
      // generated interface.
      writeFileSync(
        join(dir, "app.mts"),
        [
          "// Consumes one rho library: i64 parameters take bigint or a safe",
          "// integer number; every i64 result types as bigint.",
          'import loadWide, { type WideRhoModule, type WideRhoImports } from "./wide-dist/wide.js";',
          "",
          "const imports: WideRhoImports = {",
          "  host: {",
          "    // The extern's i64s are bigints: the host receives one and returns one.",
          "    tick: (t) => t + 1n,",
          "  },",
          "};",
          "// The default export reads the sibling wasm; options carry the host imports.",
          "const m: WideRhoModule = await loadWide({ imports });",
          "",
          "// Scalars: a bigint goes in, a bigint comes back — at the extremes",
          "// too. A plain safe integer number crosses the same way (the glue",
          "// converts with BigInt(v)); the result type is bigint either way.",
          "const doubled: bigint = m.pulse(21n);",
          "const doubledNumber: bigint = m.pulse(21);",
          "const lo: bigint = m.echo64(-(2n ** 63n));",
          "const hi: bigint = m.echo64(2n ** 63n - 1n);",
          "",
          "// Array[i64]: the parameter takes the plain array (bigint or safe",
          "// integer elements) or the exact class; the result is the",
          "// BigInt64Array the d.ts spells.",
          "const picked: BigInt64Array = m.evens(new BigInt64Array([1n, 2n, 3n, 4n]));",
          "const pickedPlain: BigInt64Array = m.evens([10n, 15n, 20n]);",
          "const pickedNumbers: BigInt64Array = m.evens([3, 8, 7]);",
          "",
          "// The extern direction at runtime: the host saw a BigInt, answered a BigInt.",
          "const ticked: bigint = m.tickTwice(40n);",
          "",
          "if (doubled !== 42n || doubledNumber !== 42n || lo !== -(2n ** 63n) || hi !== 2n ** 63n - 1n) {",
          "  throw new Error(`scalar round-trip wrong: ${doubled} ${doubledNumber} ${lo} ${hi}`);",
          "}",
          "if (!(picked instanceof BigInt64Array) || picked[0] !== 2n || picked[1] !== 4n) {",
          '  throw new Error("the Array[i64] result is not the BigInt64Array the d.ts spells");',
          "}",
          "if (pickedPlain[0] !== 10n || pickedPlain[1] !== 20n) {",
          '  throw new Error("the plain bigint[] parameter path is wrong");',
          "}",
          "if (pickedNumbers.length !== 1 || pickedNumbers[0] !== 8n) {",
          '  throw new Error("the plain number[] parameter path is wrong");',
          "}",
          "if (ticked !== 42n) {",
          "  throw new Error(`extern round-trip wrong: ${ticked}`);",
          "}",
          "console.log(`wide ok: pulse=${doubled} num=${doubledNumber} lo=${lo} hi=${hi} evens=${picked[0]},${picked[1]} plain=${pickedPlain[0]} tick=${ticked} live=${m.liveObjects()}`);",
          "",
        ].join("\n"),
      );
      const typesRoots = join(ROOT, "node_modules", "@types");
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [typesRoots],
            },
            include: ["app.mts"],
          },
          null,
          2,
        ),
      );
      const tscBin = join(ROOT, "node_modules", ".bin", "tsc");
      if (!existsSync(tscBin)) {
        // typescript is a workspace dev dependency; without it the artifact
        // assertions above still pin the declaration law.
        return;
      }
      const checked = spawnSync(tscBin, ["-p", "."], { encoding: "utf8", cwd: dir });
      assert.equal(
        checked.status,
        0,
        `tsc --strict rejected the bigint app:\n${checked.stdout}\n${checked.stderr}`,
      );
      // And the app runs: every cell round-trips, the heap stays clean.
      const run = spawnSync(process.execPath, [join(dir, "app.mts")], { encoding: "utf8", cwd: dir });
      assert.equal(run.status, 0, `the bigint app failed:\n${run.stderr}`);
      assert.match(run.stdout, /wide ok: pulse=42 num=42 lo=-9223372036854775808 hi=9223372036854775807 evens=2,4 plain=10 tick=42 live=0/);


      // The negative: the type-level union is exactly bigint | number — a
      // numeric string cannot compile (a fractional or unsafe number passes
      // the TYPE check and is the runtime TypeError's business, pinned in
      // web.test.mjs's i64 law test), while the plain safe integer
      // `m.pulse(21)` compiles (it crossed above). The extern direction is
      // untouched: results stay bigint, so a host answering a number is an
      // error the same way it always was.
      writeFileSync(
        join(dir, "bad.mts"),
        [
          "// Every call below must be a tsc error: the i64 parameter union is",
          "// exactly bigint | number, and the i64 result row stays bigint.",
          'import loadWide, { type WideRhoImports } from "./wide-dist/wide.js";',
          "",
          "const m = await loadWide();",
          'm.pulse("21");',
          "",
          "const badImports: WideRhoImports = {",
          "  host: { tick: () => 7 },",
          "};",
          "export { badImports };",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "tsconfig.bad.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [typesRoots],
            },
            include: ["bad.mts"],
          },
          null,
          2,
        ),
      );
      const rejected = spawnSync(tscBin, ["-p", "tsconfig.bad.json"], { encoding: "utf8", cwd: dir });
      assert.notEqual(rejected.status, 0, "tsc must reject a numeric string on an i64 parameter");
      const tscOut = `${rejected.stdout}\n${rejected.stderr}`;
      // tsc prints the union in its own member order (number | bigint).
      const pulseErrors = [...tscOut.matchAll(/error TS2345: Argument of type '([^']+)' is not assignable to parameter of type '(?:bigint \| number|number \| bigint)'/g)];
      assert.deepEqual(
        pulseErrors.map((m) => m[1]),
        ["string"],
        "the numeric string is refused by the union:\n" + tscOut,
      );
      assert.match(tscOut, /TS2322.*number.*not assignable.*bigint/, "the extern host object is checked the same way");
    });
  });
});
