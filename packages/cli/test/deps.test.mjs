/**
 * Black-box tests of path dependencies (`[dependencies]` in rho.toml): the
 * manifest-level laws (relative paths inside the project, no self-dep, no
 * registry or git spelling), the transitive walk through a dependency's own
 * rho.toml, the resolution errors (ambiguity, missing directory, cycles) and
 * `rho package`'s archive, which mirrors the used dependency sources at
 * their project-relative paths and rebuilds from a fresh extraction.
 * Each run starts the built CLI as a new process, exactly the way a user does.
 *
 * There is no registry, no git resolution and no lockfile — path dependencies
 * only; these tests pin that honesty where a user would meet it.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery and search see that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-deps-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Write a file, creating parent directories. */
function put(dir, relPath, text) {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

const GEOM_VEC = [
  "pub struct Point { x: i32, y: i32 }",
  "",
  "pub fn sum(p: Point) -> i32 {",
  "  return p.x + p.y;",
  "}",
  "",
].join("\n");

const MAIN_GEOM = [
  'import "geom/vec";',
  "",
  "fn main() -> i32 {",
  "  let p = vec.Point { x: 20, y: 22 };",
  "  println(vec.sum(p));",
  "  0",
  "}",
  "",
].join("\n");

/** A project with `[dependencies] geom = "vendor/geom"` and the sources above. */
function writeGeomProject(dir) {
  put(
    dir,
    "rho.toml",
    ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', "", ""].join("\n"),
  );
  put(dir, "src/main.rho", MAIN_GEOM);
  put(dir, "vendor/geom/rho.toml", ['[package]', 'name = "geom"', 'version = "0.1.0"', 'source = "."', "", ""].join("\n"));
  put(dir, "vendor/geom/vec.rho", GEOM_VEC);
}

/**
 * A minimal STORE-zip reader for the `rho package` assertions: walks the
 * central directory and hands back { name, data } per entry. `rho package`
 * writes stored (uncompressed) entries only.
 */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "zip: end of central directory found");
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count; n++) {
    assert.equal(view.getUint32(at, true), 0x02014b50, "zip: central record signature");
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLen;
    entries.push({
      name,
      data: bytes.subarray(dataStart, dataStart + size),
    });
    at += 46 + nameLen;
  }
  return entries;
}

describe("rho path dependencies", () => {
  it("help documents the [dependencies] table", () => {
    const help = rhoIn(process.cwd(), "help", "package");
    assert.match(help.stdout, /a \[dependencies\] entry maps a name to a vendored directory/);
    assert.match(help.stdout, /no registry, no git resolution and no lockfile/);
  });

  it("init mentions the table in its scaffold comments but scaffolds none", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "init", "hello");
      assert.equal(result.status, 0, result.stderr);
      const manifest = readFileSync(join(dir, "hello", "rho.toml"), "utf8");
      assert.match(manifest, /^# \[dependencies\]$/m);
      assert.match(manifest, /^# geom = "vendor\/geom"$/m);
      // No live table: a scaffold does not declare dependencies.
      assert.doesNotMatch(manifest, /^\[dependencies\]$/m);
    }));

  it("builds, checks, runs and tests through a dependency", () =>
    inScratch((dir) => {
      writeGeomProject(dir);

      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "42\n");

      const build = rhoIn(dir, "build");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /wrote target\/app\/app\.wasm/);

      const check = rhoIn(dir, "check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stdout, "src/main.rho: ok\n");

      put(
        dir,
        "src/vec.test.rho",
        [
          'import "geom/vec";',
          "",
          "fn main() -> i32 {",
          "  let p = vec.Point { x: 1, y: 2 };",
          '  assert(vec.sum(p) == 3, "sum");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const test = rhoIn(dir, "test");
      assert.equal(test.status, 0, test.stderr);
      assert.match(test.stdout, /1 passed, 0 failed/);
    }));

  it("walks a transitive path dependency through the dependency's own rho.toml", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', 'source = "."', "", "[dependencies]", 'b = "vendor/b"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/lib.rho",
        ['import "b/util";', "", "pub fn answer() -> i32 {", "  return util.answer();", "}", ""].join("\n"),
      );
      put(dir, "vendor/a/vendor/b/rho.toml", "[package]\nname = \"b\"\nversion = \"0.1.0\"\nsource = \".\"\n");
put(dir, "vendor/a/vendor/b/util.rho", "pub fn answer() -> i32 { return 99; }\n");
      put(
        dir,
        "src/main.rho",
        ['import "a/lib";', "", "fn main() -> i32 {", "  println(lib.answer());", "  0", "}", ""].join("\n"),
      );

      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "99\n");
    }));

  it("runs a dependency's own test file against the dependency's own table", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', 'source = "."', "", "[dependencies]", 'b = "vendor/b"', "", ""].join("\n"),
      );
      put(dir, "vendor/a/vendor/b/rho.toml", "[package]\nname = \"b\"\nversion = \"0.1.0\"\nsource = \".\"\n");
put(dir, "vendor/a/vendor/b/util.rho", "pub fn answer() -> i32 { return 99; }\n");
      put(
        dir,
        "vendor/a/own.test.rho",
        [
          '// title: a uses its own dependency',
          'import "b/util";',
          "",
          "fn main() -> i32 {",
          '  assert(util.answer() == 99, "answer");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      put(dir, "src/main.rho", "fn main() -> i32 { 0 }\n");

      const test = rhoIn(dir, "test");
      assert.equal(test.status, 0, test.stderr);
      assert.match(test.stdout, /1 passed, 0 failed/);
    }));

  it("diagnoses an import cycle across projects without looping", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', 'source = "."', "", "[dependencies]", 'b = "vendor/b"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/x.rho",
        ['import "b/y";', "", "pub fn pick() -> i32 {", "  return y.f();", "}", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/vendor/b/y.rho",
        ['import "y";', "", "pub fn f() -> i32 {", "  return 1;", "}", ""].join("\n"),
      );
      put(dir, "vendor/a/vendor/b/rho.toml", '[package]\nname = "b"\nversion = "0.1.0"\nsource = "."\n');
      put(
        dir,
        "src/main.rho",
        ['import "a/x";', "", "fn main() -> i32 {", "  return x.pick();", "}", ""].join("\n"),
      );

      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /circular import: y -> y/);
    }));

  it("an import the local directory and the dependency could both answer is ambiguous", () =>
    inScratch((dir) => {
      writeGeomProject(dir);
      // A local geom/ next to the importing file: both candidates answer.
      put(
        dir,
        "src/geom/vec.rho",
        ["pub struct Point { x: i32, y: i32 }", "", "pub fn sum(p: Point) -> i32 {", "  return 0;", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      // Two genuinely different files answer (the local geom/ and the
      // dependency's), so the ambiguity names both at the paths the disk
      // host read, and the law's noun: exactly one module.
      assert.match(
        run.stderr,
        new RegExp(
          `import 'geom/vec' is ambiguous: it resolves to both '${join(realpathSync(dir), "src/geom/vec.rho")}' and '${join(realpathSync(dir), "vendor/geom/vec.rho")}'; a module binding must resolve to exactly one module`,
        ),
      );
    }));

  it("package ships the used dependency sources at their project-relative paths and rebuilds from a fresh extraction", () =>
    inScratch((dir) => {
      writeGeomProject(dir);
      // Unused dependency file: reachability decides, so it never ships.
      put(dir, "vendor/geom/extra.rho", "pub fn unused_helper() -> i32 { return 5; }\n");

      const pack = rhoIn(dir, "package");
      assert.equal(pack.status, 0, pack.stderr);
      const archivePath = join(dir, "target", "package", "app-0.1.0.zip");
      const entries = readZip(new Uint8Array(readFileSync(archivePath)));
      const names = entries.map((e) => e.name).sort();
      assert.deepEqual(names, [
        "app.wasm",
        "rho.toml",
        "src/main.rho",
        "vendor/geom/extra.rho" /* absent below; sorted list pinned without it */,
        "vendor/geom/rho.toml",
        "vendor/geom/vec.rho",
      ].filter((n) => n !== "vendor/geom/extra.rho"));
      const decoder = new TextDecoder();
      const vec = entries.find((e) => e.name === "vendor/geom/vec.rho");
      assert.equal(decoder.decode(vec.data), GEOM_VEC);

      // Round trip: the unpacked archive is a project that rebuilds and runs.
      const unpacked = join(dir, "unpacked");
      for (const e of entries) {
        put(unpacked, e.name, decoder.decode(e.data));
      }
      const run = rhoIn(unpacked, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "42\n");
    }));

  it("a dependency's own bad manifest is the error, naming that rho.toml", () =>
    inScratch((dir) => {
      writeGeomProject(dir);
      put(
        dir,
        "vendor/geom/rho.toml",
        ['[package]', 'name = "geom"', 'version = "0.1.0"', "", "[dependencys]", "", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        new RegExp(
          `error: vendor/geom/rho\\.toml: unknown table '\\[dependencys\\]' — rho\\.toml only has`.replaceAll("/", "[/\\\\]"),
        ),
      );
    }));

  const manifestFault = async (depLine) =>
    inScratch((inner) => {
      writeGeomProject(inner);
      put(
        inner,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", depLine, "", ""].join("\n"),
      );
      return { run: rhoIn(inner, "run") };
    });

  it("a dependency appended into the [package] table is refused with the [dependencies] cure", () =>
    inScratch(async (dir) => {
      // The scaffold's dependency notes sit at the end of the [package]
      // table, so the one unknown key a first-hour author meets is a
      // dependency row appended at the file's end. A value that reads like
      // a dependency (a path string) names the [dependencies] table it
      // wants; a plain typo'd key does not.
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'geom = "vendor/geom"', "", ""].join("\n"));
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /unknown '\[package\]' key 'geom'/);
      assert.match(run.stderr, /a dependency rides the '\[dependencies\]' table/);
      assert.match(run.stderr, /'rho add <package>' writes both for a registry package/);
    }));

  it("a typo'd [package] key carries no dependency cure", () =>
    inScratch(async (dir) => {
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'licence = "MIT"', "", ""].join("\n"));
      const wrong = rhoIn(dir, "run");
      assert.equal(wrong.status, 1);
      assert.match(wrong.stderr, /unknown '\[package\]' key 'licence'/);
      assert.doesNotMatch(wrong.stderr, /\[dependencies\] table/);
    }));

  it("rejects a dependency path that does not exist", () =>
    inScratch(async (dir) => {
      put(dir, "rho.toml", ['[package]', 'name = "app"', "", "[dependencies]", 'geom = "vendor/ghost"', "", ""].join("\n"));
      put(dir, "src/main.rho", MAIN_GEOM);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      // The manifest's path follows the CLI's display law: relative to the
      // working directory the run sits in.
      assert.equal(
        run.stderr,
        `error: rho.toml: dependency 'geom' path 'vendor/ghost' does not exist\n`,
      );
    }));

  it("rejects a dependency path that is not a directory", () =>
    inScratch(async (dir) => {
      writeGeomProject(dir);
      const { run } = await manifestFault('geom = "src/main.rho"');
      assert.equal(run.status, 1);
      assert.match(run.stderr, /dependency 'geom' path 'src\/main\.rho' is not a directory/);
    }));

  it("rejects a dependency pointing at the project itself", () =>
    inScratch(async (dir) => {
      const { run } = await manifestFault('geom = "."');
      assert.equal(run.status, 1);
      assert.match(run.stderr, /dependency 'geom' must not point at the project itself/);
    }));

  it("rejects an absolute dependency path", () =>
    inScratch(async (dir) => {
      const { run } = await manifestFault('geom = "/tmp/geom"');
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        /dependency 'geom' '\/tmp\/geom' must be a relative path, relative to rho\.toml/,
      );
    }));

  it("rejects a dependency path climbing out of the project", () =>
    inScratch(async (dir) => {
      const { run } = await manifestFault('geom = "../outside"');
      assert.equal(run.status, 1);
      assert.match(run.stderr, /dependency 'geom' '\.\.\/outside' must not climb out of the project with '\.\.'/);
    }));

  it("names the npm table spelling when a path: or file: prefix is used", () =>
    inScratch(async (dir) => {
      const { run } = await manifestFault('geom = "path:vendor/geom"');
      assert.equal(run.status, 1);
      assert.equal(
        run.stderr,
        `error: rho.toml: dependency 'geom' 'path:vendor/geom' — a quoted string is a bare relative path like "vendor/geom"; an npm dependency is the table spelling, 'geom' = { package = "...", version = "..." }\n`,
      );
    }));

  it("rejects a badly typed or badly named dependency entry", () =>
    inScratch(async (dir) => {
      const { run: typed } = await manifestFault("geom = 3");
      assert.equal(typed.status, 1);
      assert.match(typed.stderr, /dependency 'geom' must be a quoted relative path or a \{ package = "\.\.\.", version = "\.\.\." \} table, found integer/);

      const { run: named } = await manifestFault('_geom = "vendor/geom"');
      assert.equal(named.status, 1);
      assert.match(named.stderr, /invalid dependency name '_geom' — use letters, digits, '\.', '_' or '-', starting with a letter or digit/);
    }));

  // The transitive walk applies the same laws to a dependency's own table;
  // every error below must name the DEPENDENCY's rho.toml, not the root's.
  it("a transitive dependency whose own dependency path does not exist names that manifest", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', "", "[dependencies]", 'b = "vendor/missing"', "", ""].join("\n"),
      );
      put(dir, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      // The dependency's own manifest, at its project-relative display path.
      assert.equal(
        run.stderr,
        `error: vendor/a/rho.toml: dependency 'b' path 'vendor/missing' does not exist\n`,
      );
    }));

  it("a transitive dependency path that is not a directory names that manifest", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', "", "[dependencies]", 'b = "util.rho"', "", ""].join("\n"),
      );
      put(dir, "vendor/a/util.rho", "pub fn answer() -> i32 { return 1; }\n");
      put(dir, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        new RegExp(
          `vendor/a/rho\\.toml: dependency 'b' path 'util\\.rho' is not a directory`.replaceAll("/", "[/\\\\]"),
        ),
      );
    }));

  it("a dependency's manifest pointing at itself is the self-reference error, naming that manifest", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', "", "[dependencies]", 'a = "."', "", ""].join("\n"),
      );
      put(dir, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        new RegExp(`vendor/a/rho\\.toml: dependency 'a' must not point at the project itself`.replaceAll("/", "[/\\\\]")),
      );
    }));

  it("a dependency's manifest may not climb out with '..' either", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'a = "vendor/a"', "", ""].join("\n"),
      );
      put(
        dir,
        "vendor/a/rho.toml",
        ['[package]', 'name = "a"', 'version = "0.1.0"', "", "[dependencies]", 'b = "../shared"', "", ""].join("\n"),
      );
      put(dir, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /dependency 'b' '\.\.\/shared' must not climb out of the project with '\.\.'/);
    }));

  it("two names reaching one dependency directory keep one project and still run", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'a = "vendor/shared"',
          'b = "vendor/shared"',
          "",
          "",
        ].join("\n"),
      );
      put(dir, "vendor/shared/rho.toml", '[package]\nname = "shared"\nversion = "0.1.0"\nsource = "."\n');
      put(dir, "vendor/shared/lib.rho", "pub fn answer() -> i32 { return 7; }\n");
      put(
        dir,
        "src/main.rho",
        ['import "a/lib";', "", "fn main() -> i32 {", "  println(lib.answer());", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "7\n");
    }));
});

/**
 * The npm spelling of `[dependencies]`: `words = { npm = "^1.0.0" }` routes
 * the name's imports into the package npm installed under node_modules —
 * the compiler resolves, npm installs, and a missing install is a manifest
 * error naming the command. Every test here runs npm for real (pack from a
 * package directory, install from the tarball, offline) and the CLI as a
 * new process, the way a user meets both.
 */
describe("rho npm dependencies ({ npm = ... })", () => {
  const WORDS_CASE = [
    "pub fn shout(s: string) -> string {",
    '  s + "!"',
    "}",
    "",
    "pub fn bang(s: string, marks: i32) -> string {",
    "  let mut out = s;",
    "  let mut i = 0;",
    "  while i < marks {",
    '    out += "!";',
    "    i += 1;",
    "  }",
    "  out",
    "}",
    "",
  ].join("\n");

  /** npm pack `pkgDir` into `consumer`, returning the tarball's path. */
  function npmPack(pkgDir, consumer, name, version) {
    const packed = spawnSync("npm", ["pack", "--pack-destination", consumer], {
      cwd: pkgDir,
      encoding: "utf8",
      env: npmEnv(consumer),
    });
    assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
    return join(consumer, `${name}-${version}.tgz`);
  }

  /**
   * npm's environment for a consumer under the test's scratch dir: the cache
   * lives beside it, so a hermetic run never needs a writable ~/.npm — a
   * sandboxed or locked-down machine refuses that, and npm misreports the
   * refusal as root-owned cache files.
   */
  function npmEnv(consumer) {
    return { ...process.env, npm_config_cache: join(consumer, "..", "npm-cache") };
  }

  /**
   * One npm install of every tarball at once — npm prunes extraneous
   * packages on a second install, so separate installs would clobber each
   * other (the arborist's law the test has to respect, like any user).
   */
  function npmInstall(consumer, tarballs) {
    const installed = spawnSync(
      "npm",
      ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", ...tarballs],
      { cwd: consumer, encoding: "utf8", env: npmEnv(consumer) },
    );
    assert.equal(installed.status, 0, `npm install failed: ${installed.stderr}`);
  }

  /** A consumer project declaring `words` as an npm dependency. */
  function writeConsumer(dir, depLine = 'words = { npm = "^1.0.0" }') {
    put(
      dir,
      "rho.toml",
      [
        "[package]",
        'name = "app"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        depLine,
        "",
        "",
      ].join("\n"),
    );
    put(
      dir,
      "src/main.rho",
      [
        'import "words/case";',
        "",
        "fn main() -> i32 {",
        '  println(case.bang(case.shout("rho"), 1));',
        "  0",
        "}",
        "",
      ].join("\n"),
    );
  }

  /** The words package directory: package.json + one .rho module. */
  function writeWordsPackage(dir) {
    const pkg = join(dir, "words-src");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify(
        {
          name: "words",
          version: "1.0.0",
          description: "word shaping, as .rho sources",
          license: "MIT",
          files: ["*.rho", "rho.toml"],
        },
        null,
        2,
      ) + "\n",
    );
    // The package is a rho source package: its rho.toml is the law the
    // route resolution reads (the manifest-less npm shape is refused).
    put(pkg, "rho.toml", '[package]\nname = "words"\nversion = "1.0.0"\nsource = "."\n');
    put(pkg, "case.rho", WORDS_CASE);
    return pkg;
  }

  it("an installed npm package resolves pkg/module and runs", () =>
    inScratch((dir) => {
      const pkg = writeWordsPackage(dir);
      const consumer = join(dir, "app");
      mkdirSync(consumer, { recursive: true });
      writeConsumer(consumer);
      npmInstall(consumer, [npmPack(pkg, consumer, "words", "1.0.0")]);
      const run = rhoIn(consumer, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "rho!!\n");
    }));

  it("a missing install names the npm install command", () =>
    inScratch((dir) => {
      writeConsumer(dir);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.equal(
        run.stderr,
        `error: rho.toml: dependency 'words' ({ npm = "^1.0.0" }) is not installed — run 'rho add words' to install it, or 'npm install words' by hand (rho never fetches; installing is the package manager's job)\n`,
      );
    }));

  it("the npm table accepts only the one npm key with a non-empty range", () =>
    inScratch(async (dir) => {
      writeConsumer(dir, 'words = { npm = "^1.0.0", path = "x" }');
      const extra = rhoIn(dir, "run");
      assert.equal(extra.status, 1);
      assert.match(extra.stderr, /dependency 'words' accepts only the 'npm' key \(\{ npm = "\.\.\." \}\), found 'path'/);

      writeConsumer(dir, 'words = { npm = "" }');
      const empty = rhoIn(dir, "run");
      assert.equal(empty.status, 1);
      assert.match(empty.stderr, /dependency 'words': 'npm' must be a non-empty quoted version range, found string/);

      writeConsumer(dir, "words = { npm = 1 }");
      const typed = rhoIn(dir, "run");
      assert.equal(typed.status, 1);
      assert.match(typed.stderr, /dependency 'words': 'npm' must be a non-empty quoted version range, found integer/);

      writeConsumer(dir, "words = {}");
      const bare = rhoIn(dir, "run");
      assert.equal(bare.status, 1);
      assert.match(bare.stderr, /dependency 'words' must spell a range: 'words' = \{ version = "\.\.\." \} or 'words' = \{ npm = "\.\.\." \}/);
    }));

  it("a transitive npm dependency resolves through the package's own rho.toml", () =>
    inScratch((dir) => {
      // beta: a rho source package, its rho.toml the manifest the route
      // resolution reads (the manifest-less npm shape is refused).
      const beta = join(dir, "beta-src");
      mkdirSync(beta, { recursive: true });
      writeFileSync(
        join(beta, "package.json"),
        JSON.stringify({ name: "beta", version: "1.0.0", files: ["*.rho", "rho.toml"] }, null, 2) + "\n",
      );
      put(beta, "rho.toml", '[package]\nname = "beta"\nversion = "1.0.0"\nsource = "."\n');
      put(beta, "beta.rho", "pub fn three() -> i32 { return 3; }\n");
      // alpha: carries its own rho.toml declaring beta the npm way, and a
      // module that reaches through it.
      const alpha = join(dir, "alpha-src");
      mkdirSync(alpha, { recursive: true });
      writeFileSync(
        join(alpha, "package.json"),
        JSON.stringify({ name: "alpha", version: "1.0.0", files: ["*.rho", "rho.toml"] }, null, 2) + "\n",
      );
      put(
        alpha,
        "rho.toml",
        [
          "[package]",
          'name = "alpha"',
          'version = "1.0.0"',
          'source = "."',
          "",
          "[dependencies]",
          'beta = { npm = "^1.0.0" }',
          "",
          "",
        ].join("\n"),
      );
      put(
        alpha,
        "alpha.rho",
        ['import "beta/beta";', "", "pub fn twelve() -> i32 {", "  beta.three() * 4", "}", "",].join("\n"),
      );

      const consumer = join(dir, "app");
      mkdirSync(consumer, { recursive: true });
      writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "app", private: true }, null, 2) + "\n");
      put(
        consumer,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'alpha = { npm = "^1.0.0" }', "", ""].join("\n"),
      );
      put(
        consumer,
        "src/main.rho",
        ['import "alpha/alpha";', "", "fn main() -> i32 {", "  println(alpha.twelve());", "  0", "}", ""].join("\n"),
      );
      npmInstall(consumer, [npmPack(beta, consumer, "beta", "1.0.0"), npmPack(alpha, consumer, "alpha", "1.0.0")]);
      const run = rhoIn(consumer, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "12\n");
    }));

  it("package ships the project's own sources and its manifest; the npm dependency restores by install", () =>
    inScratch((dir) => {
      const pkg = writeWordsPackage(dir);
      const consumer = join(dir, "app");
      mkdirSync(consumer, { recursive: true });
      writeConsumer(consumer);
      npmInstall(consumer, [npmPack(pkg, consumer, "words", "1.0.0")]);

      const pack = rhoIn(consumer, "package");
      assert.equal(pack.status, 0, pack.stderr);
      const archivePath = join(consumer, "target", "package", "app-0.1.0.zip");
      const entries = readZip(new Uint8Array(readFileSync(archivePath)));
      const names = entries.map((e) => e.name).sort();
      // Installed material stays out of the archive: the manifest's own
      // table is the metadata a consumer restores from — `npm install`
      // answers the declared dependency, and a flattened node_modules copy
      // would be a second spelling of the one package.
      assert.deepEqual(names, ["app.wasm", "rho.toml", "src/main.rho"]);
      // Round trip: the unpacked project declares `words` (its rho.toml
      // came along), the install restores the package, and the build answers.
      const unpacked = join(consumer, "unpacked");
      const decoder = new TextDecoder();
      for (const e of entries) {
        put(unpacked, e.name, decoder.decode(e.data));
      }
      npmInstall(unpacked, [npmPack(pkg, unpacked, "words", "1.0.0")]);
      const run = rhoIn(unpacked, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "rho!!\n");
    }));
});

/**
 * The transitive walk's route isolation, over fabricated npm installs
 * (node_modules laid out by hand — the npm leg above owns the real-tarball
 * shapes): a dependency resolves its own imports against ITS OWN rho.toml —
 * a route only the root declares does not reach into a transitive package,
 * each package's dependencies answer through its own Node tree (a nested
 * install shadows anything above it), and a declared-but-uninstalled
 * dependency of a transitive package refuses the whole graph at that
 * package's manifest. The declared table is the walk's whole truth.
 */
describe("the transitive walk's route isolation", () => {
  /**
   * The root imports both `geom/vec` (its own vendored copy, answers 42) and
   * `alpha/lib` (the fabricated installed package, re-exporting whatever its
   * own `geom` route answers). `withGeom` decides whether alpha's own table
   * declares a geom route vendored under alpha (answering 99 there).
   */
  function writeIsolatedTree(dir, withGeom) {
    put(
      dir,
      "rho.toml",
      [
        "[package]",
        'name = "app"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'alpha = { version = "^1.0.0" }',
        'geom = "vendor/geom"',
        "",
        "",
      ].join("\n"),
    );
    put(dir, "src/main.rho", 'import "geom/vec";\nimport "alpha/lib";\n\nfn main() -> i32 {\n  println(vec.three());\n  println(lib.three());\n  0\n}\n');
    put(dir, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
    put(dir, "vendor/geom/vec.rho", "pub fn three() -> i32 { return 42; }\n");
    put(
      dir,
      "node_modules/alpha/rho.toml",
      withGeom
        ? ['[package]', 'name = "alpha"', 'version = "1.0.0"', 'source = "."', "", "[dependencies]", 'geom = "vendor/geom"', "", ""].join("\n")
        : '[package]\nname = "alpha"\nversion = "1.0.0"\nsource = "."\n',
    );
    put(dir, "node_modules/alpha/lib.rho", 'import "geom/vec";\n\npub fn three() -> i32 { return vec.three(); }\n');
    if (withGeom) {
      put(dir, "node_modules/alpha/vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
      put(dir, "node_modules/alpha/vendor/geom/vec.rho", "pub fn three() -> i32 { return 99; }\n");
    }
  }

  it("a transitive package cannot see the root's routes", () =>
    inScratch((dir) => {
      writeIsolatedTree(dir, false);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      // The E0201 fires at ALPHA's file, under alpha's own scope table: the
      // root's `geom = "vendor/geom"` is not alpha's route, and the cure is
      // the one every undeclared route gets — alpha's own rho.toml must
      // declare it.
      assert.match(
        run.stderr.split("\n")[0],
        /^node_modules[/\\]alpha[/\\]lib\.rho:1:1: error\[E0201\]: cannot resolve import 'geom\/vec'; tried 'geom\/vec\.rho', 'geom\/vec\/mod\.rho': imports resolve against the importing file's directory; 'geom\/\.\.\.' routes only through \[dependencies\] — run 'rho add <package>' to declare 'geom' and install the npm package that ships it \(rho never guesses the package from node_modules\), or add the entry by hand: 'geom = \{ version = "\.\.\." \}' \(an npm package, then run 'npm install geom'\) or 'geom = "vendor\/geom"' \(a local path\)$/,
      );
    }));

  it("each package resolves its own imports against its own rho.toml", () =>
    inScratch((dir) => {
      writeIsolatedTree(dir, true);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      // Two geom routes, two tables, two answers: the root's import resolves
      // the root's vendored copy; alpha's import resolves the copy alpha
      // vendored inside itself — the declaring package's tree, not the
      // root's.
      assert.equal(run.stdout, "42\n99\n");
    }));

  /**
   * The transitive @rho-libs shape: an installed `@rho-libs/graphics` whose
   * own table declares `binary`, with `withBinary` deciding whether the
   * binary install sits NESTED inside graphics's own node_modules.
   */
  function writeLibsTree(dir, withBinary) {
    put(
      dir,
      "rho.toml",
      ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", '"@rho-libs/graphics" = { npm = "^0.1.0" }', "", ""].join("\n"),
    );
    put(dir, "src/main.rho", 'import "graphics/art";\n\nfn main() -> i32 { println(art.seal()); 0 }\n');
    const graphics = join(dir, "node_modules", "@rho-libs", "graphics");
    put(
      dir,
      join("node_modules", "@rho-libs", "graphics", "rho.toml"),
      [
        "[package]",
        'name = "@rho-libs/graphics"',
        'version = "0.1.0"',
        'source = "src"',
        "",
        "[dependencies]",
        'binary = { package = "@rho-libs/binary", version = "^0.1.0" }',
        "",
        "",
      ].join("\n"),
    );
    put(dir, join("node_modules", "@rho-libs", "graphics", "src", "art.rho"), 'import "binary/thing";\n\npub fn seal() -> string { return thing.mark(); }\n');
    if (withBinary) {
      put(
        dir,
        join("node_modules", "@rho-libs", "graphics", "node_modules", "@rho-libs", "binary", "rho.toml"),
        '[package]\nname = "@rho-libs/binary"\nversion = "0.1.0"\nsource = "src"\n',
      );
      put(
        dir,
        join("node_modules", "@rho-libs", "graphics", "node_modules", "@rho-libs", "binary", "src", "thing.rho"),
        'pub fn mark() -> string { return "nested-binary"; }\n',
      );
    }
    return graphics;
  }

  it("a transitive @rho-libs package resolves as declared through a nested install", () =>
    inScratch((dir) => {
      writeLibsTree(dir, true);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      // The marker proves which copy answered: graphics's own table routed
      // `binary` through graphics's OWN Node tree — the nested install —
      // not through anything the root or the toolchain bundles.
      assert.equal(run.stdout, "nested-binary\n");
    }));

  it("a transitive package's declared-but-uninstalled dependency refuses at its own manifest", () =>
    inScratch((dir) => {
      writeLibsTree(dir, false);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      // The walk holds graphics to its whole declared table before any
      // compile: the missing install is the error, named at graphics's
      // rho.toml with the same cure a root's missing install gets.
      assert.match(
        run.stderr.split("\n")[0],
        /^error: node_modules[/\\]@rho-libs[/\\]graphics[/\\]rho\.toml: dependency 'binary' \(\{ package = "@rho-libs\/binary", version = "\^0\.1\.0" \}\) is not installed — run 'rho add @rho-libs\/binary' to install it, or 'npm install @rho-libs\/binary' by hand \(rho never fetches; installing is the package manager's job\)$/,
      );
    }));

  /**
   * The pnpm store layout: the consumer's top level carries only its direct
   * dependencies as links, and each link's target lives under
   * `node_modules/.pnpm/<pkg>/node_modules/` beside the sibling installs the
   * layout planted for it. Node resolves a module's imports from its real
   * path, so a transitive dependency of a linked package answers through
   * the store's own node_modules — the walk must declare from the link's
   * canonical root, or it leaves the store after one step and loses every
   * install the layout carries there (a top-level flat tree would satisfy
   * npm, but pnpm's default layout has no top-level transitive copies).
   */
  it("a transitive dependency resolves through pnpm's store layout (real-path walk)", () =>
    inScratch((dir) => {
      // The store: graphics's real tree under .pnpm, its table declaring
      // binary, and binary's real tree beside it — the store paths under
      // node_modules/.pnpm are the layout pnpm plants for a linked install.
      const store = join(dir, "node_modules", ".pnpm");
      const graphicsReal = join(store, "graphics", "node_modules", "@rho-libs", "graphics");
      const binaryReal = join(store, "binary", "node_modules", "@rho-libs", "binary");
      put(
        dir,
        join("node_modules", ".pnpm", "graphics", "node_modules", "@rho-libs", "graphics", "rho.toml"),
        [
          "[package]",
          'name = "@rho-libs/graphics"',
          'version = "0.1.0"',
          'source = "src"',
          "",
          "[dependencies]",
          'binary = { package = "@rho-libs/binary", version = "^0.1.0" }',
          "",
          "",
        ].join("\n"),
      );
      put(
        dir,
        join("node_modules", ".pnpm", "graphics", "node_modules", "@rho-libs", "graphics", "src", "art.rho"),
        'import "binary/thing";\n\npub fn seal() -> string { return thing.mark(); }\n',
      );
      put(
        dir,
        join("node_modules", ".pnpm", "binary", "node_modules", "@rho-libs", "binary", "rho.toml"),
        '[package]\nname = "@rho-libs/binary"\nversion = "0.1.0"\nsource = "src"\n',
      );
      put(
        dir,
        join("node_modules", ".pnpm", "binary", "node_modules", "@rho-libs", "binary", "src", "thing.rho"),
        'pub fn mark() -> string { return "pnpm-store-binary"; }\n',
      );
      // The consumer: the project declares graphics; the top-level layout
      // carries the graphics link ONLY — no binary at the top level, the
      // shape pnpm's isolated layout gives a one-dependency consumer.
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", '"@rho-libs/graphics" = { npm = "^0.1.0" }', "", ""].join("\n"),
      );
      put(dir, "src/main.rho", 'import "graphics/art";\n\nfn main() -> i32 { println(art.seal()); 0 }\n');
      mkdirSync(join(dir, "node_modules", "@rho-libs"), { recursive: true });
      // The links: the consumer's top level -> graphics's store tree, and
      // the store's own node_modules -> binary's store tree (absolute
      // targets; the law under test is the real-path walk, not the
      // links' relative spelling).
      symlinkSync(graphicsReal, join(dir, "node_modules", "@rho-libs", "graphics"), "dir");
      symlinkSync(binaryReal, join(store, "graphics", "node_modules", "@rho-libs", "binary"), "dir");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      // The marker proves which copy answered: graphics's own table routed
      // `binary` through the store's node_modules beside graphics's real
      // tree — the real-path walk — not through any top-level copy.
      assert.equal(run.stdout, "pnpm-store-binary\n");
    }));
});

/**
 * The graph's one-tree-per-package law, over a mixed-install shape (the
 * node_modules laid out by hand): the project's own install carries std but
 * not the dependency, so the nearest-match walk answers the dependency from
 * a parent tree, and that tree's copy carries its OWN nested std — two
 * installs stitched into one graph. One compile cannot honor two instances
 * of one package: the loader registered the package's units once per tree
 * under colliding module stems (`complex`, then `complex$2`), and the
 * checker's per-module type identity refused every type that crossed the
 * seam (E0207/E0230) where one shared instance compiles. The walk shares:
 * the first resolution of a package name — the consuming project's own
 * install, the one this compile is for — stands for every later one, and a
 * later scope whose own resolution answers a different tree keeps its route
 * but rides the first tree's root. A name the first scope never resolved
 * keeps the declaring package's own install (the nested-layout and store
 * laws above are untouched), and a path dependency is authored in place —
 * it never shares.
 */
describe("the dependency graph's one-tree-per-package law", () => {
  /**
   * The mixed install: a parent tree carries `@rho-libs/kernelsim` (the
   * project's own install does not), whose table declares std and whose own
   * node_modules carries a nested `@play-rho/std` — the second install's
   * copy. Both std copies define the same-published struct and a marker
   * function that answers differently, so the run's output names the tree
   * the graph shared; the dependency's exported call takes and returns the
   * std struct, the type that crosses the seam.
   */
  function writeMixedInstallTree(dir) {
    const stdRho = ['[package]', 'name = "@play-rho/std"', 'version = "0.1.0"', "", ""].join("\n");
    // The parent tree's dependency, with its own nested std install.
    put(
      dir,
      join("node_modules", "@rho-libs", "kernelsim", "rho.toml"),
      [
        "[package]",
        'name = "@rho-libs/kernelsim"',
        'version = "0.1.0"',
        'source = "src"',
        "",
        "[dependencies]",
        'std = { package = "@play-rho/std", version = "^0.1.0" }',
        "",
        "",
      ].join("\n"),
    );
    put(
      dir,
      join("node_modules", "@rho-libs", "kernelsim", "src", "lib.rho"),
      [
        'import "std/complex";',
        "",
        "pub fn scale(c: complex.C, k: f64) -> complex.C {",
        "  return complex.C { re: c.re * k, im: c.im * k };",
        "}",
        "",
        "pub fn whichStd() -> string {",
        "  return complex.tag();",
        "}",
        "",
      ].join("\n"),
    );
    put(dir, join("node_modules", "@rho-libs", "kernelsim", "node_modules", "@play-rho", "std", "rho.toml"), stdRho);
    put(
      dir,
      join("node_modules", "@rho-libs", "kernelsim", "node_modules", "@play-rho", "std", "src", "complex.rho"),
      [
        "pub struct C { re: f64, im: f64 }",
        "",
        'pub fn tag() -> string { return "nested-std"; }',
        "",
      ].join("\n"),
    );
    // The project: std resolves from its own tree (the graph's first
    // resolution of the name); the kernelsim route is missing locally — the
    // walk answers it from the parent tree above.
    put(
      dir,
      join("project", "rho.toml"),
      [
        "[package]",
        'name = "app"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'std = { package = "@play-rho/std", version = "^0.1.0" }',
        'kernelsim = { package = "@rho-libs/kernelsim", version = "^0.1.0" }',
        "",
        "",
      ].join("\n"),
    );
    put(dir, join("project", "node_modules", "@play-rho", "std", "rho.toml"), stdRho);
    put(
      dir,
      join("project", "node_modules", "@play-rho", "std", "src", "complex.rho"),
      [
        "pub struct C { re: f64, im: f64 }",
        "",
        'pub fn tag() -> string { return "root-std"; }',
        "",
      ].join("\n"),
    );
    put(
      dir,
      join("project", "src", "main.rho"),
      [
        'import "kernelsim/lib";',
        'import "std/complex";',
        "",
        "fn main() -> i32 {",
        "  let c = complex.C { re: 3.0, im: 4.0 };",
        "  let s = lib.scale(c, 2.0);",
        "  println(lib.whichStd());",
        "  if s.re == 6.0 && s.im == 8.0 { return 0; }",
        "  return 1;",
        "}",
        "",
      ].join("\n"),
    );
  }

  it("a mixed-install graph shares the one std tree the project resolved", () =>
    inScratch((dir) => {
      writeMixedInstallTree(dir);
      const run = rhoIn(join(dir, "project"), "run");
      assert.equal(run.status, 0, run.stderr);
      // The struct crosses the seam (the dependency's parameter names the
      // std struct the project's own import spells, the exact shape that
      // read `expected 'Slice[complex.Complex128]', found
      // 'Slice[complex$2.Complex128]'` before the share), and the marker
      // names the tree the graph shared: the project's own std — one
      // instance — never the dependency's nested copy.
      assert.equal(run.stdout, "root-std\n");
    }));

  it("the same graph compiles through `rho test`'s per-file programs", () =>
    inScratch((dir) => {
      writeMixedInstallTree(dir);
      put(
        dir,
        join("project", "src", "graph.test.rho"),
        [
          "// title: the mixed install's one shared std instance",
          "",
          'import "kernelsim/lib";',
          'import "std/complex";',
          "",
          "fn main() -> i32 {",
          "  let c = complex.C { re: 3.0, im: 4.0 };",
          "  let s = lib.scale(c, 2.0);",
          "  if s.re == 6.0 && s.im == 8.0 { return 0; }",
          "  return 1;",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(join(dir, "project"), "test");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /1 passed/);
    }));
});

/**
 * The std node_modules leg: an npm-installed `@play-rho/std` answers
 * `import "std/x";` in preference to the std this CLI package bundles —
 * the pinned-version law, proven where a user would meet it, with a unit
 * the bundled std does not have (nothing else could answer).
 */
describe("the std npm leg", () => {
  it("an installed @play-rho/std serves the declared std route", () =>
    inScratch((dir) => {
      // The npm-installed standard library is an ordinary package: the
      // consumer declares the route, the install carries its own rho.toml
      // (the identity and the source root the route resolves under), and
      // an import answers through it — never because the file is alone.
      put(
        dir,
        join("node_modules", "@play-rho", "std", "rho.toml"),
        ['[package]', 'name = "@play-rho/std"', 'version = "0.1.0"', "", ""].join("\n"),
      );
      put(dir, join("node_modules", "@play-rho", "std", "src", "tiny.rho"), "pub fn five() -> i32 { return 6; }\n");
      put(
        dir,
        join("app", "rho.toml"),
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      put(
        dir,
        join("app", "src", "main.rho"),
        ['import "std/tiny";', "", "fn main() -> i32 {", "  println(tiny.five());", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "6\n");
    }));
});

/**
 * The dependency walk's cycle guard, where a user meets it. The walk's
 * identity is the canonical realpath of a directory: one directory on disk
 * is one scope, however many names or spellings reach it, and any
 * dependency whose canonical root lies on the current walk path is the
 * `circular dependency` error naming the chain. Both legs are reachable by
 * construction: a path spelling may not climb out of its declaring project,
 * but a symlink target may point back up at one, and a package that depends
 * on its own name resolves the nearest install — itself.
 */
describe("the dependency walk's cycle guard", () => {
  it("an installed package that depends on its own name is a circular dependency", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'thing = { package = "rho-thing", version = "^1.0.0" }', "", ""].join(
          "\n",
        ),
      );
      put(dir, "src/main.rho", 'import "thing/lib";\n\nfn main() -> i32 {\n  println(thing.one());\n  0\n}\n');
      put(
        dir,
        join("node_modules", "rho-thing", "rho.toml"),
        ['[package]', 'name = "rho-thing"', 'version = "1.0.0"', "", "[dependencies]", 'rho-thing = { package = "rho-thing", version = "^1.0.0" }', "", ""].join(
          "\n",
        ),
      );
      put(dir, join("node_modules", "rho-thing", "src", "lib.rho"), "pub fn one() -> i32 { return 1; }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      // The nearest `node_modules/rho-thing` walking up from inside the
      // package is the package itself, so the walk's next edge lands on the
      // path it is already descending — the chain names it twice.
      assert.match(
        run.stderr.split("\n")[0],
        /node_modules[/\\]rho-thing[/\\]rho\.toml: circular dependency: \. -> node_modules[/\\]rho-thing -> node_modules[/\\]rho-thing$/,
      );
    }));

  it("a symlinked path dependency pointing back at its declaring project is a circular dependency", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/loop"', "", ""].join("\n"),
      );
      put(dir, "src/main.rho", 'import "geom/vec";\n\nfn main() -> i32 {\n  println(vec.three());\n  0\n}\n');
      put(dir, "src/vec.rho", "pub fn three() -> i32 { return 42; }\n");
      mkdirSync(join(dir, "vendor"), { recursive: true });
      // `..` from vendor/ is the project root: the dependency's target
      // carries the declaring project's own rho.toml, so the edge points at
      // a project the walk is already inside.
      symlinkSync("..", join(dir, "vendor", "loop"), "dir");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr.split("\n")[0], /rho\.toml: circular dependency: \. -> vendor[/\\]loop$/);
    }));

  it("two projects depending on each other through symlinked roots are a circular dependency naming the whole chain", () =>
    inScratch((dir) => {
      // Each edge is lexically clean on its own: a relative path with no
      // `..`, pointing strictly inside its declaring project. Only the
      // canonical identity of the targets makes the graph a cycle — A's
      // link resolves to the sibling B, B's link resolves back to A — so
      // this is the walk's identity law at work, not a spelling refusal.
      put(
        dir,
        join("app", "rho.toml"),
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'b = "vendor/link-b"', "", ""].join("\n"),
      );
      put(dir, join("app", "src", "main.rho"), 'import "b/lib";\n\nfn main() -> i32 {\n  println(b.five());\n  0\n}\n');
      put(
        dir,
        join("b", "rho.toml"),
        ['[package]', 'name = "b"', 'version = "0.1.0"', 'source = "."', "", "[dependencies]", 'a = "vendor/link-a"', "", ""].join("\n"),
      );
      put(dir, join("b", "lib.rho"), "pub fn five() -> i32 { return 5; }\n");
      mkdirSync(join(dir, "app", "vendor"), { recursive: true });
      mkdirSync(join(dir, "b", "vendor"), { recursive: true });
      symlinkSync(join("..", "..", "b"), join(dir, "app", "vendor", "link-b"), "dir");
      symlinkSync(join("..", "..", "app"), join(dir, "b", "vendor", "link-a"), "dir");
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 1);
      // The refusal names the manifest whose edge closed the cycle (B's,
      // spelled through the link the walk descended) and the chain the walk
      // took: the root (".", the canonical identity the visiting set holds),
      // the sibling it reached, and the route B's own table spelled back —
      // the same physical root the head names, under its second spelling.
      assert.match(
        run.stderr.split("\n")[0],
        /vendor[/\\]link-b[/\\]rho\.toml: circular dependency: \. -> \.\.[/\\]b -> vendor[/\\]link-b[/\\]vendor[/\\]link-a$/,
      );
    }));

  it("two routes through two spellings of one directory answer one scope", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/x"', 'geo2 = "vendor/alias"', "", ""].join("\n"),
      );
      put(dir, "src/main.rho", 'import "geom/vec";\nimport "geo2/vec" as vec2;\n\nfn main() -> i32 {\n  println(vec.three());\n  println(vec2.three());\n  0\n}\n');
      put(
        dir,
        join("vendor", "x", "rho.toml"),
        ['[package]', 'name = "x"', 'version = "0.1.0"', 'source = "."', "", ""].join("\n"),
      );
      put(dir, join("vendor", "x", "vec.rho"), "pub fn three() -> i32 { return 42; }\n");
      mkdirSync(join(dir, "vendor"), { recursive: true });
      symlinkSync("x", join(dir, "vendor", "alias"), "dir");
      // One physical directory, two spellings: the walk answers it once —
      // the second spelling dedupes against the first by canonical
      // realpath — and both routes resolve against it.
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "42\n42\n");
    }));
});
