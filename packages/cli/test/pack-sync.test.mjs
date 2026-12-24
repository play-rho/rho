/**
 * The publication projection, end to end: `rho pack` regenerates package.json
 * from rho.toml into staging — identity, dependencies keyed by the actual npm
 * package names with the author's ranges, files carrying rho.toml, the
 * source tree, the vendored path target, README and LICENSE — and never
 * reads a package.json beside rho.toml. `rho sync` materializes the same
 * projection as the generated cache a local package manager needs; --check
 * reports drift; an authored package.json refuses without --force. One
 * package, one identity: several routes mapping to one package agree on
 * their ranges or the projection refuses.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-pack-"));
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

/** A project with an npm dependency, a vendored path dependency, sources and metadata. */
function writeProject(dir, manifestExtra = [], dependencies = ['words = { version = "^4.0.0" }', 'geom = "vendor/geom"']) {
  put(
    dir,
    "rho.toml",
    [
      "[package]",
      'name = "app"',
      'version = "0.2.0"',
      'description = "an ordinary rho package"',
      'license = "MIT"',
      ...manifestExtra,
      "",
      "[dependencies]",
      ...dependencies,
      "",
      "",
    ].join("\n"),
  );
  put(dir, "src/main.rho", 'import "geom/vec";\n\nfn main() -> i32 {\n  println(vec.three());\n  0\n}\n');
  put(dir, "src/util.rho", "pub fn twice(n: i32) -> i32 { return n * 2; }\n");
  put(dir, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\nsource = "."\n');
  put(dir, "vendor/geom/vec.rho", "pub fn three() -> i32 { return 3; }\n");
  put(dir, "README.md", "# app\n");
  put(dir, "LICENSE", "MIT\n");
}

describe("rho pack — the publication projection", () => {
  it("stages package.json regenerated from rho.toml, the sources and the vendored target", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      // A package.json beside rho.toml: the materialized cache (or an
      // authored file) — packing regenerates from rho.toml and must not
      // read it.
      put(project, "package.json", JSON.stringify({ name: "stale", version: "9.9.9" }, null, 2) + "\n");

      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const staging = join(project, "target", "pack");
      const doc = JSON.parse(readFileSync(join(staging, "package.json"), "utf8"));
      assert.equal(doc.name, "app");
      assert.equal(doc.version, "0.2.0");
      assert.equal(doc.description, "an ordinary rho package");
      assert.equal(doc.license, "MIT");
      assert.deepEqual(doc.dependencies, { words: "^4.0.0", geom: "file:vendor/geom" });
      assert.deepEqual(doc.files, ["rho.toml", "src", "vendor/geom", "README.md", "LICENSE"]);
      assert.ok(!("exports" in doc), "no export wildcard");
      assert.ok(!("rho" in doc), "no toolchain marker");
      // The staged tree: the manifest, the projection, the source tree and
      // the vendored target with its own rho.toml. The stale package.json
      // beside rho.toml never crossed.
      assert.deepEqual(readdirSync(staging).sort(), ["LICENSE", "README.md", "package.json", "rho.toml", "src", "vendor"]);
      assert.equal(readFileSync(join(staging, "rho.toml"), "utf8"), readFileSync(join(project, "rho.toml"), "utf8"));
      assert.equal(existsSync(join(staging, "package.json.bak")), false);
      assert.match(pack.stdout, /the npm publication projection of rho\.toml/);
      assert.match(pack.stdout, /was not read/);
    }));

  it("a source root at the package root stages the source entries, and --out relocates staging", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      mkdirSync(project, { recursive: true });
      put(project, "rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\nsource = "."\n');
      put(project, "unit.rho", "pub fn one() -> i32 { 1 }\n");
      put(project, "sub/inner.rho", "pub fn two() -> i32 { 2 }\n");
      put(project, "target/junk.bin", "not a source\n");

      const pack = rhoIn(project, "pack", "--out", join(dir, "elsewhere"));
      assert.equal(pack.status, 0, pack.stderr);
      const doc = JSON.parse(readFileSync(join(dir, "elsewhere", "package.json"), "utf8"));
      assert.deepEqual(doc.files, ["rho.toml", "sub", "unit.rho"]);
      assert.equal(readFileSync(join(dir, "elsewhere", "unit.rho"), "utf8"), "pub fn one() -> i32 { 1 }\n");
      assert.equal(readFileSync(join(dir, "elsewhere", "sub", "inner.rho"), "utf8"), "pub fn two() -> i32 { 2 }\n");
      assert.equal(existsSync(join(dir, "elsewhere", "target")), false, "the build tree never rides the projection");
    }));

  it("refuses ranges that disagree for one package mapped by several routes", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project, [], ['std = { package = "@play-rho/std", version = "^0.1.0" }', 'core = { package = "@play-rho/std", version = "^0.2.0" }']);
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      assert.match(
        pack.stderr,
        /routes 'std' and 'core' all map to the package '@play-rho\/std' with different ranges \('\^0\.1\.0' and '\^0\.2\.0'\)/,
      );
      assert.match(pack.stderr, /one package has one identity/);
    }));

  it("agrees several routes onto one package when their ranges match", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project, [], ['std = { package = "@play-rho/std", version = "^0.1.0" }', 'core = { package = "@play-rho/std", version = "^0.1.0" }']);
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const doc = JSON.parse(readFileSync(join(project, "target", "pack", "package.json"), "utf8"));
      assert.deepEqual(doc.dependencies, { "@play-rho/std": "^0.1.0" });
    }));
});

describe("rho sync — the generated install projection", () => {
  it("materializes the projection beside rho.toml, and --check holds it to drift", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);

      const checkMissing = rhoIn(project, "sync", "--check");
      assert.equal(checkMissing.status, 1);
      assert.match(checkMissing.stderr, /no package\.json beside .*rho\.toml — run 'rho sync' to materialize/);

      const sync = rhoIn(project, "sync");
      assert.equal(sync.status, 0, sync.stderr);
      const written = readFileSync(join(project, "package.json"), "utf8");
      assert.match(written, /"name": "app"/);
      assert.match(sync.stdout, /generated cache/);

      const checkSynced = rhoIn(project, "sync", "--check");
      assert.equal(checkSynced.status, 0, checkMissing.stderr);
      assert.match(checkSynced.stdout, /in sync with rho\.toml/);

      // The drift law: bump rho.toml, the materialized copy goes stale, the
      // check names it, sync --force rewrites it from rho.toml.
      put(
        project,
        "rho.toml",
        readFileSync(join(project, "rho.toml"), "utf8").replace('version = "0.2.0"', 'version = "0.3.0"'),
      );
      const checkDrift = rhoIn(project, "sync", "--check");
      assert.equal(checkDrift.status, 1);
      assert.match(checkDrift.stderr, /has drifted from rho\.toml's publication projection/);

      const syncAgain = rhoIn(project, "sync");
      assert.equal(syncAgain.status, 1);
      assert.match(syncAgain.stderr, /never overwrites one|--force/);

      const forced = rhoIn(project, "sync", "--force");
      assert.equal(forced.status, 0, forced.stderr);
      assert.match(readFileSync(join(project, "package.json"), "utf8"), /"version": "0\.3\.0"/);
      assert.equal(rhoIn(project, "sync", "--check").status, 0);
    }));

  it("a package.json rho did not generate is an authored surface, refused without --force", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      put(
        project,
        "package.json",
        JSON.stringify({ name: "app", version: "0.2.0", scripts: { test: "rho test" }, type: "module" }, null, 2) + "\n",
      );
      const sync = rhoIn(project, "sync");
      assert.equal(sync.status, 1);
      assert.match(sync.stderr, /a package\.json rho did not generate is an authored JS surface/);
      // The authored file stands untouched.
      const authored = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
      assert.deepEqual(authored.scripts, { test: "rho test" });
    }));
});
