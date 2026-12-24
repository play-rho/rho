/**
 * The packaged-library proofs — the publish path a TypeScript app sees,
 * with no workspace path anywhere in the consumer story. The two shapes
 * ride the two suites by the law each proves:
 *
 * A. The SHARED shape (`rho build --lib --shared`): two rho libraries
 *    (`geomlib`, `strlib`), each packed with `npm pack`, and installed
 *    together with the packed `@play-rho/runtime` tarball the skeletons
 *    declare: one strict TypeScript program imports BOTH by bare
 *    specifier, `tsc --strict` accepts it (every generated name carries
 *    its module's prefix, so the two modules' types never collide), Node
 *    runs it, and values cross from one wasm module into the other; a
 *    deliberately mis-typed call is refused. The mis-typed twin is the
 *    proof the acceptance is the type system's, not Node's tolerance.
 *    Each loader takes a core instance (a core provider build's exports
 *    object — the override law), and each library instantiates against
 *    its own — two loads, two shared heaps, one per library.
 *
 * B. The STANDALONE default (`rho build --lib`, no flag): one packed
 *    tarball — the self-contained package, no runtime declared — installs
 *    into a bare prefix with npm and the glue instantiates the module
 *    from that install; the tarball alone is the package. No repo, no
 *    checkout, no NODE_PATH, no second tarball. (The deeper isolation —
 *    an OS-temp consumer with nothing above it — is
 *    tools/libstandalone.test.mjs's proof.)
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";


const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const TSC = join(ROOT, "node_modules", ".bin", "tsc");

/**
 * npm's environment for one scratch dir: the cache lives under it, so a
 * hermetic run never needs a writable ~/.npm — a sandboxed or locked-down
 * machine refuses that, and npm misreports the refusal as root-owned files.
 */
const npmEnv = (dir) => ({ ...process.env, npm_config_cache: join(dir, "npm-cache") });

const GEOMLIB = [
  "// The geometry library of the pair: no main, three pub exports over a",
  "// pub boundary type (the export closure's privacy law).",
  "pub struct Vec2 {",
  "  x: f64,",
  "  y: f64,",
  "}",
  "",
  "pub fn dot(a: Vec2, b: Vec2) -> f64 {",
  "  a.x * b.x + a.y * b.y",
  "}",
  "",
  "pub fn scale(v: Vec2, k: f64) -> Vec2 {",
  "  Vec2 { x: v.x * k, y: v.y * k }",
  "}",
  "",
  "pub fn len2(v: Vec2) -> i64 {",
  "  let s = v.x * v.x + v.y * v.y;",
  "  s as i64",
  "}",
  "",
].join("\n");

const STRLIB = [
  "// The text library of the pair: no main, two pub exports.",
  "pub fn pad(s: string, w: i32) -> string {",
  '  let n = w - s.len() as i32;',
  "  if n <= 0 {",
  "    return s;",
  "  }",
  '  let mut out = "";',
  "  let mut i = 0;",
  "  while i < n {",
  '    out += " ";',
  "    i += 1;",
  "  }",
  "  out + s",
  "}",
  "",
  "pub fn shout(s: string) -> string {",
  '  s + "!"',
  "}",
  "",
].join("\n");

/** The packed `@play-rho/runtime` tarball, packed once per process. */
let RUNTIME_TGZ;

/** Pack the runtime package the shared skeletons declare. */
function packRuntime(dir) {
  if (RUNTIME_TGZ !== undefined) return RUNTIME_TGZ;
  mkdirSync(join(dir, "tarballs"), { recursive: true });
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(dir, "tarballs")], {
    cwd: join(ROOT, "packages", "runtime"),
    encoding: "utf8",
    env: npmEnv(dir),
  });
  assert.equal(packed.status, 0, `npm pack of @play-rho/runtime failed:\n${packed.stderr}`);
  const manifest = JSON.parse(readFileSync(join(ROOT, "packages", "runtime", "package.json"), "utf8"));
  RUNTIME_TGZ = join(dir, "tarballs", `play-rho-runtime-${manifest.version}.tgz`);
  return RUNTIME_TGZ;
}

/** Build one shared-shape library with the real CLI and pack its artifact set. */
function buildAndPack(dir, name, source) {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
  writeFileSync(join(project, "src", "main.rho"), source);
  const run = spawnSync(process.execPath, [CLI, "build", "--lib", "--shared", "--out", "dist"], {
    cwd: project,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `--lib build of ${name} failed:\n${run.stderr}`);
  mkdirSync(join(dir, "tarballs"), { recursive: true });
  const packed = spawnSync("npm", ["pack", "--pack-destination", join(dir, "tarballs")], {
    cwd: join(project, "dist"),
    encoding: "utf8",
    env: npmEnv(dir),
  });
  assert.equal(packed.status, 0, `npm pack of ${name} failed:\n${packed.stderr}`);
  return join(dir, "tarballs", `${name}-0.0.0.tgz`);
}

/** The provider wasm's bytes, compiled once per process (test scoped). */
let CORE_PROVIDER_BYTES;

/** Compile the core provider once; the consumers embed its bytes. */
async function compileCoreProvider() {
  if (CORE_PROVIDER_BYTES !== undefined) return CORE_PROVIDER_BYTES;
  const compiler = await import(pathToFileURL(join(ROOT, "packages", "compiler", "dist", "src", "index.js")).href);
  const provider = compiler.compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
  assert.equal(provider.ok, true, "the core provider compile failed");
  CORE_PROVIDER_BYTES = Buffer.from(provider.wasm);
  return CORE_PROVIDER_BYTES;
}

/**
 * The consumer's core module: the provider's bytes embedded, one
 * `loadCore()` per call answering a FRESH core instance — two loads, two
 * shared heaps, one per library. The declaration spells the loader's
 * `core` option shape for the strict app, typed from the package's own
 * shipped interface.
 */
async function writeCoreModule(dir) {
  const bytes = await compileCoreProvider();
  writeFileSync(
    join(dir, "core.mjs"),
    [
      `const BYTES = Buffer.from(${JSON.stringify(bytes.toString("base64"))}, "base64");`,
      "const wasi = { wasi_snapshot_preview1: { fd_write() {}, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };",
      "export async function loadCore() {",
      "  const { instance } = await WebAssembly.instantiate(BYTES, wasi);",
      "  return instance.exports;",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "core.d.mts"),
    [
      'import type { GeomlibCoreExports } from "geomlib";',
      "export function loadCore(): Promise<GeomlibCoreExports>;",
      "",
    ].join("\n"),
  );
}

/** The strict TypeScript app both libraries feed. */
const APP_TS = [
  "// A TypeScript app importing TWO rho libraries side by side: every",
  "// generated name carries its module's prefix (`GeomlibVec2`,",
  "// `StrlibRhoModule`, `loadGeomlib`, ...), so nothing collides, and values",
  "// flow across both boundaries. Each library is the DYNAMIC shape: its",
  "// loader takes a core instance, and each library instantiates against",
  "// its own (two loads, two shared heaps).",
  'import loadGeomlib, { type GeomlibRhoModule, type GeomlibVec2 } from "geomlib";',
  'import loadStrlib, { type StrlibRhoModule } from "strlib";',
  'import { loadCore } from "./core.mjs";',
  "",
  "const geom: GeomlibRhoModule = await loadGeomlib({ core: await loadCore() });",
  "const strlib: StrlibRhoModule = await loadStrlib({ core: await loadCore() });",
  "",
  "const v: GeomlibVec2 = { x: 3, y: 4 };",
  "const scaled = geom.scale(v, 2);",
  "// The geomlib result feeds the strlib boundary: a number crosses out of",
  "// one wasm module and back into another as a string width.",
  "const report = strlib.pad(`dot=${geom.dot(scaled, v)}`, 16);",
  "const width: bigint = geom.len2(scaled);",
  "",
  "console.log(report.trim());",
  'console.log(strlib.shout("two modules"));',
  "console.log(`len2=${width}`);",
  "console.log(`live=${geom.liveObjects() + strlib.liveObjects()}`);",
  "",
].join("\n");

const APP_TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    noEmit: true,
  },
  include: ["*.ts"],
}, null, 2);

describe("packaged rho libraries: the TypeScript proof", () => {
  let work;
  let geomTgz;
  let strTgz;
  let app;

  before(async () => {
    work = mkdtempSync(join(SCRATCH_ROOT, "rho-libpack-"));
    geomTgz = buildAndPack(work, "geomlib", GEOMLIB);
    strTgz = buildAndPack(work, "strlib", STRLIB);
    // The app installs both tarballs the way a user installs two packages.
    app = join(work, "app");
    mkdirSync(app, { recursive: true });
    // ESM: the app's top-level awaits need it, the same way a real
    // consuming project spells itself.
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ name: "libpack-app", private: true, type: "module" }, null, 2) + "\n",
    );
    await writeCoreModule(app);
    writeFileSync(join(app, "app.ts"), APP_TS);
    writeFileSync(join(app, "tsconfig.json"), APP_TSCONFIG);
    // The shared skeletons declare `@play-rho/runtime` — the packed
    // runtime tarball rides the install the way a real consumer's
    // registry install resolves the declaration.
    const installed = spawnSync(
      "npm",
      ["install", "--prefix", app, "--no-audit", "--no-fund", "--loglevel=error", geomTgz, strTgz, packRuntime(work)],
      { encoding: "utf8", env: npmEnv(work) },
    );
    assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
  });

  after(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("tsc --strict accepts one program importing both libraries", () => {
    const run = spawnSync(TSC, ["-p", "."], { cwd: app, encoding: "utf8" });
    assert.equal(
      run.status, 0,
      `tsc rejected the two-module app:\n${run.stdout}\n${run.stderr}`,
    );
  });

  it("tsc --strict refuses a mis-typed call against either module's surface", () => {
    // A string result assigned to a number, through the strlib module:
    // the same surface the accepted program imports, one wrong call.
    writeFileSync(
      join(app, "mistyped.ts"),
      [
        'import loadStrlib from "strlib";',
        "const strlib = await loadStrlib();",
        "// The probe file spells a call the declarations refuse: a string",
        "// result assigned to a number.",
        "const misTyped: number = strlib.shout(\"x\");",
        "void misTyped;",
        "",
      ].join("\n"),
    );
    try {
      const run = spawnSync(TSC, ["-p", ".", "--strict"], { cwd: app, encoding: "utf8" });
      assert.equal(run.status, 2, "tsc must refuse the mis-typed call");
      assert.match(
        `${run.stdout}\n${run.stderr}`,
        /string.*is not assignable to type.*number/,
        "the error names both types",
      );
    } finally {
      rmSync(join(app, "mistyped.ts"));
    }
  });

  it("Node runs the two-module app and pins the values crossing both boundaries", () => {
    // Node 24+ runs .ts directly (erasable syntax only — what the app uses),
    // so the exact program tsc accepted is the program that runs.
    const run = spawnSync(process.execPath, ["app.ts"], { cwd: app, encoding: "utf8" });
    assert.equal(run.status, 0, `the app failed:\n${run.stderr}`);
    assert.equal(
      run.stdout,
      [
        "dot=50",
        "two modules!",
        "len2=100",
        "live=0",
        "",
      ].join("\n"),
      "the values cross both packages exactly, and nothing leaks",
    );
  });
});

describe("packaged rho libraries: the isolated-prefix install", () => {
  let work;
  let tgz;

  before(async () => {
    work = mkdtempSync(join(SCRATCH_ROOT, "rho-libpack-prefix-"));
    // The standalone default: bare `--lib` writes the self-contained
    // package — nothing declared, nothing to resolve beside the tarball.
    const project = join(work, "geomlib");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "rho.toml"), `[package]\nname = "geomlib"\nversion = "0.1.0"\n`);
    writeFileSync(join(project, "src", "main.rho"), GEOMLIB);
    const built = spawnSync(process.execPath, [CLI, "build", "--lib", "--out", "dist"], {
      cwd: project,
      encoding: "utf8",
    });
    assert.equal(built.status, 0, `--lib build of geomlib failed:\n${built.stderr}`);
    mkdirSync(join(work, "tarballs"), { recursive: true });
    const packed = spawnSync("npm", ["pack", "--pack-destination", join(work, "tarballs")], {
      cwd: join(project, "dist"),
      encoding: "utf8",
      env: npmEnv(work),
    });
    assert.equal(packed.status, 0, `npm pack of geomlib failed:\n${packed.stderr}`);
    tgz = join(work, "tarballs", "geomlib-0.1.0.tgz");
    // A bare prefix: no package.json, no repo path — the tarball alone.
    const prefix = join(work, "prefix");
    const installed = spawnSync(
      "npm",
      ["install", "--prefix", prefix, "--no-audit", "--no-fund", "--loglevel=error", tgz],
      { encoding: "utf8", env: npmEnv(work) },
    );
    assert.equal(installed.status, 0, `npm install failed:\n${installed.stderr}`);
  });

  after(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("the packed artifact set alone instantiates and answers from the prefix", async () => {
    // The program lives INSIDE the prefix, so the bare specifier resolves
    // through the install the tarball produced — cwd plays no role.
    const prefix = join(work, "prefix");
    // The standalone package loads with no options: no core, no second
    // tarball — the machinery rides the glue.
    const prog = join(prefix, "prog.mjs");
    writeFileSync(
      prog,
      [
        'import { loadGeomlib } from "geomlib";',
        "const geom = await loadGeomlib();",
        "console.log(`dot=${geom.dot({ x: 2, y: 3 }, { x: 4, y: 5 })}`);",
        "console.log(`len2=${geom.len2({ x: 3, y: 4 })}`);",
        "console.log(`live=${geom.liveObjects()}`);",
        "",
      ].join("\n"),
    );
    const run = spawnSync(process.execPath, [prog], { cwd: work, encoding: "utf8" });
    assert.equal(run.status, 0, `the installed package failed:\n${run.stderr}`);
    assert.equal(run.stdout, "dot=23\nlen2=25\nlive=0\n", "the tarball's module computes from the prefix");
    // And the install is the publishable shape: the five-file artifact set rode along.
    const shipped = readdirRecursive(join(work, "prefix", "node_modules", "geomlib"));
    for (const name of ["geomlib.wasm", "geomlib.js", "geomlib.d.ts", "geomlib.abi.json", "package.json"]) {
      assert.ok(shipped.includes(name), `${name} must ship in the installed package`);
    }
  });
});

/** Every file under `root`, names only. */
function readdirRecursive(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
      else out.push(entry.name);
    }
  }
  return out;
}
