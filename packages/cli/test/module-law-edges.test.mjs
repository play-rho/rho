/**
 * Black-box tests of the module law's resolution edges where the CLI is the
 * implementing host:
 *
 * - a `[dependencies]` entry whose package root has NEITHER `.rho` sources
 *   NOR a binary module is a missing package: the import refuses E0201
 *   naming the shapes tried and the dependency route it searched;
 * - a package root that carries BOTH the built module and rho sources
 *   compiles FROM THE SOURCES (source stays the default — the stale wasm
 *   beside them never answers a call);
 * - the run cache's unit records: a unit moved (and replaced) between runs
 *   re-hashes to a miss — the next run compiles the moved tree, never
 *   serves the stale bytes;
 * - a unit reached through a SYMLINK warms and serves the cache: the
 *   recorded unit path is the display the host read (the link's spelling),
 *   and the re-read follows it.
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadGateSkip } from "../../../tools/load-gate.mjs";

const loadSkip = loadGateSkip();
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-modlaw-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** A manifest project whose main imports one sibling unit. */
function makeProject(dir, main, lib) {
  const project = join(dir, "app");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
  writeFileSync(join(project, "src", "main.rho"), main);
  writeFileSync(join(project, "src", "lib.rho"), lib);
  return project;
}

/** The one .wasm file a warm cache directory holds (a single compiled unit). */
function cacheWasm(project) {
  return join(project, ".rho-cache", readdirSync(join(project, ".rho-cache")).find((f) => f.endsWith(".wasm")));
}

/**
 * Swap the entry's wasm bytes and re-attest them in its record: the record
 * is the bytes' authority, so a swap the record carries is a hit.
 */
function attestEntry(project, bytes) {
  const cache = join(project, ".rho-cache");
  const jsonPath = join(cache, readdirSync(cache).find((f) => f.endsWith(".json")));
  writeFileSync(cacheWasm(project), bytes);
  const entry = JSON.parse(readFileSync(jsonPath, "utf8"));
  entry.wasmSha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(jsonPath, JSON.stringify(entry));
}

describe("module law edges: the CLI host's resolution", { skip: loadSkip }, () => {
  it("a dependency root with neither sources nor a module refuses the import naming the route", async () =>
    inScratch(async (dir) => {
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      mkdirSync(join(app, "packages", "geom"), { recursive: true }); // exists, carries nothing
      // The route law's entry gate needs the manifest: rho.toml with no
      // sources under its root is the empty-package shape this leg pins.
      writeFileSync(join(app, "packages", "geom", "rho.toml"), '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(
        join(app, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\ngeom = "packages/geom"\n',
      );
      writeFileSync(join(app, "src", "main.rho"), 'import "geom/vec";\n\nfn main() -> i32 {\n  return vec.f();\n}\n');
      const build = rhoIn(app, "build");
      assert.equal(build.status, 1, `expected the missing package to refuse:\n${build.stdout}${build.stderr}`);
      assert.match(build.stderr, /cannot resolve import 'geom\/vec'/);
      assert.match(build.stderr, /tried 'geom\/vec\.rho', 'geom\/vec\/mod\.rho'/);
      assert.match(build.stderr, /under dependency 'geom' at/);
    }));

  it("a package root carrying both the built module and sources compiles from the sources", async () =>
    inScratch(async (dir) => {
      // The dependency's SOURCE answers 2; a stale built module beside it
      // (built while the source said 1) must never answer the call.
      const dep = join(dir, "dep");
      mkdirSync(join(dep, "src"), { recursive: true });
      writeFileSync(join(dep, "rho.toml"), '[package]\nname = "geom"\nversion = "0.1.0"\nentry = "src/lib.rho"\n');
      writeFileSync(join(dep, "src", "lib.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 3\n}\n");
      // Build the stale module from the OLD source (n * 2), then rewrite the
      // source — the built wasm and the abi.json stay beside the sources.
      writeFileSync(join(dep, "src", "lib.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n");
      const libBuild = rhoIn(dep, "build", "--lib");
      assert.equal(libBuild.status, 0, libBuild.stderr);
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      mkdirSync(join(app, "packages", "geom"), { recursive: true });
      for (const file of ["geom.wasm", "geom.abi.json", "package.json"]) {
        if (existsSync(join(dep, "dist", file))) copyFileSync(join(dep, "dist", file), join(app, "packages", "geom", file));
      }
      // Sources ship too, at the package root the convention reads (the
      // package is BOTH, and source stays the default) -- and the rho.toml
      // that opts the package into rho source consumption names that root.
      writeFileSync(join(app, "packages", "geom", "rho.toml"), '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(join(app, "packages", "geom", "lib.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 3\n}\n");
      writeFileSync(
        join(app, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\ngeom = "packages/geom"\n',
      );
      writeFileSync(join(app, "src", "main.rho"), 'import "geom/lib" as g;\n\nfn main() -> i32 {\n  println(g.twice(21));\n  0\n}\n');
      const run = rhoIn(app, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout, "63\n", `the sources answer, not the stale module: ${run.stdout}`);
    }));

  it("a unit moved between runs re-hashes to a miss: the next run compiles the moved tree", async () =>
    inScratch(async (dir) => {
      // The ROOT source and the manifest hold still, so the cache KEY is
      // the same; what moves is the imported unit. The moved-away path is
      // replaced by a different unit under the same import name — the
      // recorded unit record's re-hash must catch it and recompile.
      const project = makeProject(
        dir,
        'import "lib" as l;\n\nfn main() -> i32 {\n  println(l.twice(21));\n  0\n}\n',
        "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n",
      );
      const first = rhoIn(project, "run");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "42\n");
      assert.ok(existsSync(join(project, ".rho-cache")), "the cache warmed");
      // Move the unit away, put a DIFFERENT unit at the import's name.
      mkdirSync(join(project, "src", "retired"), { recursive: true });
      renameSync(join(project, "src", "lib.rho"), join(project, "src", "retired", "old.rho"));
      writeFileSync(join(project, "src", "lib.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 3\n}\n");
      const second = rhoIn(project, "run");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "63\n", "the moved unit's record must miss, never serve the stale bytes");
    }));

  it("a unit reached through a symlink warms the cache and the warm run serves it", async () =>
    inScratch(async (dir) => {
      // The unit lives outside the project; the project sees it through a
      // symlink. The cache records the display the host read — the link's
      // spelling — and the warm run's re-read follows it, so the second run
      // answers from the cache's bytes (the artifact assertion below).
      const shared = join(dir, "shared");
      mkdirSync(shared, { recursive: true });
      writeFileSync(join(shared, "lib.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n");
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
      symlinkSync(join(shared, "lib.rho"), join(project, "src", "lib.rho"), "file");
      if (!existsSync(join(project, "src", "lib.rho"))) return; // skipped: no symlink support
      writeFileSync(join(project, "src", "main.rho"), 'import "lib" as l;\n\nfn main() -> i32 {\n  println(l.twice(21));\n  0\n}\n');
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "42\n");
      const entry = cacheWasm(project);
      const stored = readFileSync(entry);
      const sentinel = Buffer.from(stored);
      sentinel[64] = (sentinel[64] + 1) % 256;
      // The warm run serves the cache: the artifact beside the manifest
      // carries the sentinel (the mutated module cannot itself execute).
      // The record is the bytes' authority, so the swap attests itself in
      // the record; a swap the record does not carry is the integrity law's
      // miss, pinned in run-cache.test.mjs.
      attestEntry(project, sentinel);
      const warm = rhoIn(project, "run");
      assert.deepEqual(
        readFileSync(join(project, "target", "app", "app.wasm")),
        sentinel,
        "the warm run answered from the cache recorded through the symlink",
      );
      // The entry restored, the run is the program again.
      attestEntry(project, stored);
      const restored = rhoIn(project, "run");
      assert.equal(restored.status, 0, restored.stderr);
      assert.equal(restored.stdout, "42\n");
    }));
});
