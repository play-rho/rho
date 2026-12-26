/**
 * The publication projection, end to end: `rho pack` regenerates package.json
 * from rho.toml into staging — identity, dependencies keyed by the actual npm
 * package names with the author's ranges, files carrying rho.toml, the
 * source tree, the vendored path target, README and LICENSE — and never
 * reads a package.json beside rho.toml. `rho sync` materializes the same
 * projection as the generated cache a local package manager needs; --check
 * reports drift — a materialized copy edited by hand is drift, not
 * authority — and one projection makes two artifacts: the materialized copy
 * and the staging projection are byte-identical. The drift check reads the
 * projection-owned fields only — identity (name, version, description,
 * license), files, dependencies — so authored npm-surface fields (scripts,
 * engines, keywords, repository, exports and anything else the projection
 * does not own) riding on top of a matching projection are not drift: they
 * are the workspace's own. A package.json whose owned fields disagree with
 * rho.toml refuses without --force. A path dependency that climbs out of the
 * package refuses at the pack flow, and the staged projection installs from
 * its tarball: a vendored target ships inside the package and resolves in an
 * isolated consumer. One package, one identity: several routes mapping to
 * one package agree on their ranges or the projection refuses. A source
 * root that is not a directory under the package refuses where the
 * manifest loads — nothing is staged or materialized for it — and the
 * staging's own source-root check stays as the backstop for the default's
 * absence.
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

  it("a named source root stages its whole tree, and the tarball carries rho.toml beside it (never src)", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      mkdirSync(join(project, "rho"), { recursive: true });
      put(project, "rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\nsource = "rho"\n');
      put(project, "rho/main.rho", "pub fn one() -> i32 { 1 }\n");
      put(project, "rho/util.rho", "pub fn twice(n: i32) -> i32 { return n * 2; }\n");
      // A tree the manifest does not name: it must stay out of the
      // projection entirely — a named root copies its own directory, and
      // nothing beside it is swept in.
      put(project, "src/decoy.rho", "pub fn decoy() -> i32 { 0 }\n");

      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const staging = join(project, "target", "pack");
      const doc = JSON.parse(readFileSync(join(staging, "package.json"), "utf8"));
      assert.deepEqual(doc.files, ["rho.toml", "rho"]);
      assert.deepEqual(readdirSync(staging).sort(), ["package.json", "rho", "rho.toml"], "the named root crossed whole, the sibling src stayed behind");
      assert.equal(readFileSync(join(staging, "rho", "main.rho"), "utf8"), "pub fn one() -> i32 { 1 }\n");
      assert.equal(readFileSync(join(staging, "rho", "util.rho"), "utf8"), "pub fn twice(n: i32) -> i32 { return n * 2; }\n");

      // The published artifact: npm packs exactly the projected file list —
      // the manifest and the named root's tree, no src anywhere in it.
      const packed = spawnSync("npm", ["pack", "--pack-destination", dir], {
        cwd: staging,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: join(dir, "npm-cache") },
      });
      assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
      const listing = spawnSync("tar", ["-tzf", join(dir, "app-0.1.0.tgz")], { encoding: "utf8" });
      assert.equal(listing.status, 0, listing.stderr);
      const entries = listing.stdout.split("\n").filter((line) => line !== "").sort();
      assert.deepEqual(entries, ["package/package.json", "package/rho.toml", "package/rho/main.rho", "package/rho/util.rho"]);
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

  it("a path dependency climbing out of the package refuses at the pack flow", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project, [], ['geom = "../outside"']);
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      // The escaping-paths law fires where the manifest parses, before any
      // staging exists: nothing was written.
      assert.equal(pack.stderr, "error: rho.toml: dependency 'geom' '../outside' must not climb out of the project with '..'\n");
      assert.equal(existsSync(join(project, "target", "pack")), false, "no staging for a refused projection");
    }));

  it("a source root that is not a directory under the package refuses before any staging", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      mkdirSync(project, { recursive: true });
      put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "nosuch"', "", ""].join("\n"));
      put(project, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      // The root's filesystem law fires where the manifest loads, before
      // staging exists: the projection never carries a tree that is not
      // there.
      assert.equal(
        pack.stderr,
        "error: rho.toml: invalid source 'nosuch' — the source root does not exist inside the package; '[package] source' names the directory the sources live in, relative to rho.toml\n",
      );
      assert.equal(existsSync(join(project, "target", "pack")), false, "no staging for a refused projection");

      // Nor does the projection stage a FILE as the source tree.
      put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "src/main.rho"', "", ""].join("\n"));
      const fileRoot = rhoIn(project, "pack");
      assert.equal(fileRoot.status, 1);
      assert.equal(
        fileRoot.stderr,
        "error: rho.toml: invalid source 'src/main.rho' — the source root names a file; '[package] source' names the directory the sources live in, relative to rho.toml\n",
      );
      assert.equal(existsSync(join(project, "target", "pack")), false, "no staging for a refused projection");
    }));

  it("the default source root with no src tree refuses at the pack staging", () =>
    inScratch((dir) => {
      // No `source` key: the default governs, and the staging's own law
      // refuses a default whose tree is not there (the load judges a root
      // the author spelled; the default's absence stays the derived entry's
      // law, and the staging is the backstop that names it).
      const project = join(dir, "app");
      mkdirSync(project, { recursive: true });
      put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      put(project, "lib/main.rho", "fn main() -> i32 { 0 }\n");
      const pack = rhoIn(dir, "pack", "app");
      assert.equal(pack.status, 1);
      assert.equal(
        pack.stderr,
        "error: source root 'src' does not exist under app — '[package] source' names the directory the sources live in\n",
      );
      // The staging's own check stands after the projection documents are
      // written: what must not exist is the source tree it would have
      // copied.
      assert.equal(existsSync(join(project, "target", "pack", "src")), false, "no source tree staged for a refused root");
    }));
});

/**
 * The mixed package: a rho project that authors its JS surface in
 * package.json (the exports JS consumers resolve through, the TS host, the
 * generated facade's dist entries) and receives the rho-owned identity and
 * dependency entries from the same projection. The merge direction is the
 * law: the authored JS-surface fields survive verbatim, the rho-owned
 * identity fields and the dependency table come from rho.toml, and the
 * files lists join — the authored entries first, the projection's entries
 * appended. The staged tree carries both surfaces: the source tree (rho
 * sources and the authored TS host together), the generated facade's
 * dist entries the authored files list names, and the vendored target.
 */
describe("rho pack — the mixed package's authored JS surface", () => {
  /** A mixed project: rho sources, an authored TS host beside them, a dist facade, an authored package.json. */
  function writeMixedProject(dir, packageExtra = {}, dependencies = ['geom = "vendor/geom"']) {
    const project = join(dir, "app");
    put(
      project,
      "rho.toml",
      [
        "[package]",
        'name = "app"',
        'version = "0.2.0"',
        'description = "an ordinary rho package"',
        'license = "MIT"',
        "",
        "[dependencies]",
        ...dependencies,
        "",
        "",
      ].join("\n"),
    );
    put(project, "src/lib.rho", 'import "geom/vec";\n\npub fn answer() -> i32 { return vec.three(); }\n');
    put(project, "src/host.ts", 'export function greet(who: string): string { return `hi ${who}`; }\n');
    put(project, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\nsource = "."\n');
    put(project, "vendor/geom/vec.rho", "pub fn three() -> i32 { return 3; }\n");
    // The generated facade's shape, as `rho build --lib --out dist` leaves
    // it (the byte content is the facade tests' own subject; the pack law
    // stages the tree the authored files list names).
    put(project, "dist/app.wasm", "fake wasm\n");
    put(project, "dist/app.js", "fake facade\n");
    put(project, "dist/app.d.ts", "fake declarations\n");
    put(
      project,
      "package.json",
      JSON.stringify(
        {
          // The identity rows are the author's stale convenience copy: the
          // projection's are the law, and the merged document carries
          // rho.toml's words.
          name: "app",
          version: "0.1.0",
          description: "the authored copy's words",
          type: "module",
          exports: {
            ".": { types: "./dist/app.d.ts", default: "./dist/app.js" },
            "./package.json": "./package.json",
          },
          types: "./dist/app.d.ts",
          files: ["dist", "src"],
          scripts: { prepublishOnly: "rho build --lib --out dist" },
          // The JS surface's own runtime dependency, authored in the
          // package.json the way a mixed package's JS side is.
          dependencies: { "tiny-facade-dep": "^1.0.0" },
          ...packageExtra,
        },
        null,
        2,
      ) + "\n",
    );
    return project;
  }

  it("merges the authored JS surface with the projection: authored fields survive, rho-owned fields come from rho.toml", () =>
    inScratch((dir) => {
      const project = writeMixedProject(dir, { keywords: ["rho", "webassembly"] });
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      assert.match(pack.stdout, /the authored JS surface merged with the projection of rho\.toml/);
      const doc = JSON.parse(readFileSync(join(project, "target", "pack", "package.json"), "utf8"));
      // The authored JS surface, verbatim.
      assert.deepEqual(doc.exports, {
        ".": { types: "./dist/app.d.ts", default: "./dist/app.js" },
        "./package.json": "./package.json",
      });
      assert.equal(doc.types, "./dist/app.d.ts");
      assert.equal(doc.type, "module");
      assert.deepEqual(doc.scripts, { prepublishOnly: "rho build --lib --out dist" });
      assert.deepEqual(doc.keywords, ["rho", "webassembly"]);
      // The rho-owned identity: rho.toml's words replace the authored
      // copy's stale rows.
      assert.equal(doc.name, "app");
      assert.equal(doc.version, "0.2.0");
      assert.equal(doc.description, "an ordinary rho package");
      assert.equal(doc.license, "MIT");
      // The dependencies table: the authored JS dependency preserved, the
      // projected rho dependency added.
      assert.deepEqual(doc.dependencies, { "tiny-facade-dep": "^1.0.0", geom: "file:vendor/geom" });
      // The files list: the authored entries first, the projection's
      // entries appended when the authored list does not name them.
      assert.deepEqual(doc.files, ["dist", "src", "rho.toml", "vendor/geom"]);
    }));

  it("stages both surfaces: the source tree with the TS host, the dist facade, the vendored target", () =>
    inScratch((dir) => {
      const project = writeMixedProject(dir);
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const staging = join(project, "target", "pack");
      assert.deepEqual(readdirSync(staging).sort(), ["dist", "package.json", "rho.toml", "src", "vendor"]);
      // The authored TS host rides the source tree (the languages share the
      // root; rho loads only the .rho files, and the authored files list
      // names the tree the package ships).
      assert.equal(readFileSync(join(staging, "src", "host.ts"), "utf8").includes("greet"), true);
      assert.equal(readFileSync(join(staging, "src", "lib.rho"), "utf8").includes("answer"), true);
      // The generated facade's entries, at the paths the authored files
      // list names.
      assert.equal(readFileSync(join(staging, "dist", "app.js"), "utf8"), "fake facade\n");
      assert.equal(readFileSync(join(staging, "dist", "app.d.ts"), "utf8"), "fake declarations\n");
      assert.equal(readFileSync(join(staging, "vendor", "geom", "vec.rho"), "utf8").includes("three"), true);
    }));

  it("refuses a dependency both surfaces spell with different ranges", () =>
    inScratch((dir) => {
      const project = writeMixedProject(dir, {}, ['geom = "vendor/geom"']);
      put(
        project,
        "package.json",
        JSON.stringify(
          {
            name: "app",
            version: "0.1.0",
            exports: { ".": "./dist/app.js" },
            files: ["dist"],
            dependencies: { geom: "^9.9.9" },
          },
          null,
          2,
        ) + "\n",
      );
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      assert.equal(
        pack.stderr,
        "error: cannot publish: the authored package.json and rho.toml disagree on the dependency 'geom' ('^9.9.9' and 'file:vendor/geom') — one package has one identity; give both surfaces the same range, or drop the duplicate from package.json\n",
      );
    }));

  it("a package.json spelling no JS surface stays unread: the pure package's pack, note included", () =>
    inScratch((dir) => {
      const project = writeMixedProject(dir);
      // The materialized cache's shape (or a stale copy): no exports, no
      // main, no types, no bin — nothing a consumer resolves through.
      put(project, "package.json", JSON.stringify({ name: "stale", version: "9.9.9" }, null, 2) + "\n");
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      assert.match(pack.stdout, /the npm publication projection of rho\.toml/, "the pure spelling");
      assert.match(pack.stdout, /was not read/, "the stale copy's note");
      const doc = JSON.parse(readFileSync(join(project, "target", "pack", "package.json"), "utf8"));
      assert.deepEqual(doc.files, ["rho.toml", "src", "vendor/geom"], "the plain projection's file list");
      assert.equal(doc.exports, undefined, "no authored surface crossed");
      assert.deepEqual(readdirSync(join(project, "target", "pack")).sort(), ["package.json", "rho.toml", "src", "vendor"], "the dist tree stayed behind");
    }));

  it("a source root at the package root stages the authored surface entries beside them", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      mkdirSync(project, { recursive: true });
      put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.3.0"', 'source = "."', "", ""].join("\n"));
      put(project, "lib.rho", "pub fn one() -> i32 { 1 }\n");
      put(project, "dist/facade.js", "fake facade\n");
      put(
        project,
        "package.json",
        JSON.stringify({ name: "app", version: "0.1.0", exports: { ".": "./dist/facade.js" }, files: ["dist", "!**/secret"] }, null, 2) + "\n",
      );
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const doc = JSON.parse(readFileSync(join(project, "target", "pack", "package.json"), "utf8"));
      // The authored negation rides the merged document (npm's own
      // reading); the staged tree carries the authored entry beside the
      // root's own source entries.
      assert.deepEqual(doc.files, ["dist", "!**/secret", "rho.toml", "lib.rho"]);
      assert.equal(existsSync(join(project, "target", "pack", "lib.rho")), true);
      assert.equal(existsSync(join(project, "target", "pack", "dist", "facade.js")), true);
    }));
});

/**
 * The map privacy gate: a published map carries no source text by default.
 * `rho pack` reads every staged `.wasm.map` and holds it to the law the
 * manifest's `[build] sourcemap-sources` spells: `paths` — the publishable
 * spelling — refuses content and absolute source paths alike, so a stale
 * map from an embedded build refuses naming the file and the cure; the
 * absent spelling is the embed default, and an embedded map refuses with
 * both cures named; an explicit `"embed"` is the acknowledgment that the
 * source text rides, and the same map packs. The checks run across
 * multi-file maps — every source entry and every content entry is judged.
 */
describe("rho pack — the map privacy gate", () => {
  /** A two-source project whose [build] spells the given rows, with a staged dist map. */
  function writeMapProject(dir, buildRows, mapDoc) {
    const project = join(dir, "app");
    const build = buildRows.length > 0 ? ["", "[build]", ...buildRows] : [];
    put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', ...build, "", ""].join("\n"));
    put(project, "src/main.rho", "fn main() -> i32 { 0 }\n");
    put(project, "src/util.rho", "pub fn twice(n: i32) -> i32 { return n * 2; }\n");
    put(project, "dist/app.wasm", "fake wasm\n");
    put(project, "dist/app.wasm.map", typeof mapDoc === "string" ? mapDoc : JSON.stringify(mapDoc));
    put(
      project,
      "package.json",
      JSON.stringify({ name: "app", version: "0.1.0", exports: { ".": "./dist/app.js" }, files: ["dist"] }, null, 2) + "\n",
    );
    put(project, "dist/app.js", "fake facade\n");
    return project;
  }

  const MULTI_MAP_CONTENT = ["fn main() -> i32 { 0 }\n", "pub fn twice(n: i32) -> i32 { return n * 2; }\n"];

  it("a paths package's stale embedded map refuses the pack, naming the file and the cure", () =>
    inScratch((dir) => {
      const project = writeMapProject(dir, ['sourcemap-sources = "paths"'], {
        version: 3,
        sources: ["src/main.rho", "src/util.rho"],
        sourcesContent: MULTI_MAP_CONTENT,
        names: [],
        mappings: "",
      });
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      assert.match(
        pack.stderr,
        /error: cannot publish: .*dist[/\\]app\.wasm\.map embeds the sources \('sourcesContent'\) — \[build\] sourcemap-sources = "paths" publishes package-relative source paths only; rebuild the map with the key set and pack again/,
      );
    }));

  it("an absolute source path refuses a paths package under the same gate", () =>
    inScratch((dir) => {
      const project = writeMapProject(dir, ['sourcemap-sources = "paths"'], {
        version: 3,
        sources: ["src/main.rho", "/leftover/machine/path.rho"],
        names: [],
        mappings: "",
      });
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      assert.match(
        pack.stderr,
        /error: cannot publish: .*dist[/\\]app\.wasm\.map names an absolute source path \('\/leftover\/machine\/path\.rho'\)/,
      );
    }));

  it("a paths-mode multi-file map passes the gate and rides the staging", () =>
    inScratch((dir) => {
      const project = writeMapProject(dir, ['sourcemap-sources = "paths"'], {
        version: 3,
        sources: ["src/main.rho", "src/util.rho"],
        names: [],
        mappings: "",
      });
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      assert.equal(
        readFileSync(join(project, "target", "pack", "dist", "app.wasm.map"), "utf8").includes("sourcesContent"),
        false,
        "the shipped map carries no source text",
      );
    }));

  it("an absent sources spelling refuses an embedded map with both cures named", () =>
    inScratch((dir) => {
      const project = writeMapProject(dir, [], {
        version: 3,
        sources: ["src/main.rho", "src/util.rho"],
        sourcesContent: MULTI_MAP_CONTENT,
        names: [],
        mappings: "",
      });
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      assert.match(
        pack.stderr,
        /error: cannot publish: .*dist[/\\]app\.wasm\.map embeds the sources \('sourcesContent'\) — a published map carries no source text by default; rebuild the map with \[build\] sourcemap-sources = "paths", or spell sourcemap-sources = "embed" to acknowledge the source rides, and pack again/,
      );
    }));

  it("an explicit embed spelling acknowledges the source text: the same multi-file map packs", () =>
    inScratch((dir) => {
      const mapDoc = {
        version: 3,
        sources: ["src/main.rho", "src/util.rho"],
        sourcesContent: MULTI_MAP_CONTENT,
        names: [],
        mappings: "",
      };
      const project = writeMapProject(dir, ['sourcemap-sources = "embed"'], mapDoc);
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const shipped = JSON.parse(readFileSync(join(project, "target", "pack", "dist", "app.wasm.map"), "utf8"));
      assert.deepEqual(shipped.sourcesContent, MULTI_MAP_CONTENT, "the acknowledged source text rides");
    }));

  it("an unreadable map refuses the pack whatever the spelling", () =>
    inScratch((dir) => {
      const project = writeMapProject(dir, [], "this is not json");
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 1);
      assert.match(pack.stderr, /error: cannot publish: .*dist[/\\]app\.wasm\.map is not a readable source map/);
    }));
});

/**
 * The ephemeral sidecar law: the bundler plugins' `.rho.d.ts` files are a
 * gitignored dev convenience written beside the sources during a dev
 * build. `rho pack` stages the source tree and every authored directory
 * without them — the tarball's types are the facade's own `.d.ts`, the
 * sidecar promised under no module resolution and shipped by no package.
 */
describe("rho pack — the ephemeral .rho.d.ts sidecars never stage", () => {
  it("a stale sidecar beside the sources and one inside a staged directory both stay behind", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      put(project, "src/main.rho", "fn main() -> i32 { 0 }\n");
      // The shape a bundler dev build leaves beside the sources.
      put(project, "src/main.rho.d.ts", "export declare function main(): number;\n");
      put(project, "dist/app.js", "fake facade\n");
      put(project, "dist/app.rho.d.ts", "a sidecar inside a staged directory\n");
      put(
        project,
        "package.json",
        JSON.stringify({ name: "app", version: "0.1.0", exports: { ".": "./dist/app.js" }, files: ["dist"] }, null, 2) + "\n",
      );
      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);
      const staging = join(project, "target", "pack");
      assert.deepEqual(readdirSync(join(staging, "src")).sort(), ["main.rho"], "the sidecar beside the sources stayed behind");
      assert.deepEqual(readdirSync(join(staging, "dist")).sort(), ["app.js"], "the sidecar inside the staged directory stayed behind");
    }));
});

describe("rho sync — the generated install projection", () => {
  it("a refused source root materializes nothing: no package.json for a broken projection", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      mkdirSync(project, { recursive: true });
      put(project, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "nosuch"', "", ""].join("\n"));
      put(project, "src/main.rho", "fn main() -> i32 { 0 }\n");
      // The projection of a root that is not there refuses where the
      // manifest loads: the check reports the same line the materialization
      // would, and no cache is written beside rho.toml.
      const check = rhoIn(project, "sync", "--check");
      assert.equal(check.status, 1);
      assert.equal(
        check.stderr,
        "error: rho.toml: invalid source 'nosuch' — the source root does not exist inside the package; '[package] source' names the directory the sources live in, relative to rho.toml\n",
      );
      const sync = rhoIn(project, "sync");
      assert.equal(sync.status, 1);
      assert.equal(sync.stderr, check.stderr);
      assert.equal(existsSync(join(project, "package.json")), false, "no materialized cache for a refused projection");
    }));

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

  it("authored npm-surface fields ride above the contract: extras on a matching projection are not drift", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      assert.equal(rhoIn(project, "sync").status, 0);
      // The workspace's own fields, hand-maintained beside the projection:
      // scripts, engines, keywords, repository, exports — anything the
      // projection does not own — belong to npm and the workspace, not to
      // rho's authority. A copy carrying them on top of the owned fields is
      // in sync, and the check stays clean and silent on stderr.
      const doc = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
      doc.keywords = ["rho", "webassembly"];
      doc.engines = { node: ">=24" };
      doc.repository = { type: "git", url: "git+https://github.com/play-rho/rho.git", directory: "app" };
      doc.exports = { "./*": "./*" };
      doc.scripts = { prepublishOnly: "pnpm test" };
      doc.type = "module";
      doc.files.push("!**/.rho-cache");
      doc.dependencies.words = "workspace:^4.0.0";
      writeFileSync(join(project, "package.json"), JSON.stringify(doc, null, 2) + "\n");
      const check = rhoIn(project, "sync", "--check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stderr, "", "a clean check is silent on stderr");
      assert.match(check.stdout, /in sync with rho\.toml/);
      // The write path agrees: an in-sync copy is left standing, authored
      // fields and all.
      const again = rhoIn(project, "sync");
      assert.equal(again.status, 0, again.stderr);
      assert.match(again.stdout, /already in sync/);
      assert.deepEqual(JSON.parse(readFileSync(join(project, "package.json"), "utf8")).keywords, ["rho", "webassembly"]);
    }));

  it("a package.json rho did not generate is an authored surface, refused without --force", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      // An authored JS surface: its own name and version, nothing the
      // projection owns answers rho.toml — refusal without --force.
      put(
        project,
        "package.json",
        JSON.stringify(
          { name: "app-js", version: "1.0.0", description: "the JavaScript surface", scripts: { test: "node --test" }, type: "module" },
          null,
          2,
        ) + "\n",
      );
      const sync = rhoIn(project, "sync");
      assert.equal(sync.status, 1);
      assert.match(sync.stderr, /a package\.json rho did not generate is an authored JS surface/);
      // The authored file stands untouched.
      const authored = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
      assert.deepEqual(authored.scripts, { test: "node --test" });
    }));

  it("a materialized copy edited by hand is drift: --check names it, --force rewrites it from rho.toml", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      assert.equal(rhoIn(project, "sync").status, 0);

      // The hand edit: one field changed under the materialized copy — not
      // rho.toml. The check must see the copy, not the manifest, as the
      // drifted side.
      put(
        project,
        "package.json",
        readFileSync(join(project, "package.json"), "utf8").replace(
          '"description": "an ordinary rho package"',
          '"description": "hand-edited, carries no authority"',
        ),
      );
      const check = rhoIn(project, "sync", "--check");
      assert.equal(check.status, 1);
      assert.equal(
        check.stderr,
        "error: package.json has drifted from rho.toml's publication projection — rerun 'rho sync' to rewrite it from rho.toml (the projection is generated, never authored)\n",
      );

      const forced = rhoIn(project, "sync", "--force");
      assert.equal(forced.status, 0, forced.stderr);
      // The rewrite came from rho.toml: the hand-edited line is gone and the
      // check is green again.
      assert.match(readFileSync(join(project, "package.json"), "utf8"), /an ordinary rho package/);
      assert.equal(rhoIn(project, "sync", "--check").status, 0);
    }));

  it("one projection, two artifacts: the materialized copy is byte-identical to the staging projection", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      assert.equal(rhoIn(project, "sync").status, 0);
      assert.equal(rhoIn(project, "pack").status, 0);
      // Both artifacts are the same document bytes: `rho sync`'s generated
      // cache and `rho pack`'s staging projection. Neither reads the other —
      // each is rho.toml's projection alone, which is why they agree.
      const materialized = readFileSync(join(project, "package.json"));
      const staged = readFileSync(join(project, "target", "pack", "package.json"));
      assert.equal(Buffer.compare(materialized, staged), 0, "the two artifacts are one projection");
    }));

  it("the drift matrix reads every projection-owned field: each one moved alone is drift", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      writeProject(project);
      assert.equal(rhoIn(project, "sync").status, 0);
      // One owned field per move, the copy's own bytes edited by hand each
      // time — the check must catch the field wherever the projection owns
      // it, and the authored extras beside it never mask the move.
      const moves = [
        [(doc) => { doc.name = "renamed"; }, "identity's name"],
        [(doc) => { doc.version = "0.3.0"; }, "identity's version"],
        [(doc) => { doc.description = "hand-edited"; }, "identity's description"],
        [(doc) => { doc.license = "Apache-2.0"; }, "identity's license"],
        [(doc) => { doc.files = doc.files.filter((f) => f !== "vendor/geom"); }, "the ship-set's vendored target"],
        [(doc) => { doc.dependencies.words = "^5.0.0"; }, "the author's range"],
        [(doc) => { doc.dependencies.geom = "file:elsewhere"; }, "the path dependency's published spelling"],
      ];
      for (const [move, label] of moves) {
        const doc = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
        move(doc);
        writeFileSync(join(project, "package.json"), JSON.stringify(doc, null, 2) + "\n");
        const check = rhoIn(project, "sync", "--check");
        assert.equal(check.status, 1, `${label} must be drift when it moves alone`);
        assert.match(check.stderr, /has drifted from rho\.toml's publication projection/);
        // --force restores the projection from rho.toml before the next move.
        assert.equal(rhoIn(project, "sync", "--force").status, 0, `the rewrite healed ${label}`);
      }
      assert.equal(rhoIn(project, "sync", "--check").status, 0, "the restored copy is in sync");
    }));

  it("a workspace range the substitution cannot satisfy is drift: the substituted answer must equal the author's range", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      // The package publishes at 0.2.0; the author's range is ^4.0.0 — no
      // bare-operator workspace link substitutes to it.
      writeProject(project);
      assert.equal(rhoIn(project, "sync").status, 0);
      const materialized = (range) => {
        const doc = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
        doc.dependencies.words = range;
        writeFileSync(join(project, "package.json"), JSON.stringify(doc, null, 2) + "\n");
        return rhoIn(project, "sync", "--check");
      };
      const drift = materialized("workspace:^");
      assert.equal(drift.status, 1, "workspace:^ publishes ^0.2.0, not the authored ^4.0.0");
      assert.match(drift.stderr, /has drifted/);
      assert.equal(materialized("workspace:*").status, 1, "workspace:* publishes 0.2.0, not ^4.0.0");
      assert.equal(materialized("workspace:^4.0.0").status, 0, "the spelled link keeps the author's text and is in sync");
    }));

  it("a rho.toml with no identity materializes the derived one; no [package] table refuses", () =>
    inScratch((dir) => {
      // The identity defaults are the manifest's law: the directory's name
      // and 0.1.0 — the projection spells them, the copy carries them, the
      // check holds the pair equal like any authored identity.
      const derived = join(dir, "derived");
      mkdirSync(join(derived, "src"), { recursive: true });
      put(derived, "rho.toml", ["[package]", "", "[dependencies]", 'words = { package = "words", version = "^4.0.0" }', "", ""].join("\n"));
      put(derived, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const firstCheck = rhoIn(derived, "sync", "--check");
      assert.equal(firstCheck.status, 1);
      assert.match(firstCheck.stderr, /no package\.json beside/);
      assert.equal(rhoIn(derived, "sync").status, 0);
      const doc = JSON.parse(readFileSync(join(derived, "package.json"), "utf8"));
      assert.equal(doc.name, "derived", "the directory's name is the derived identity");
      assert.equal(doc.version, "0.1.0");
      assert.equal(doc.description, "rho package derived");
      assert.equal(doc.license, "UNLICENSED", "no invented legal grant");
      assert.equal(rhoIn(derived, "sync", "--check").status, 0);
      // And a manifest with dependencies but no [package] table at all
      // refuses where the manifest loads, before any projection exists.
      const bare = join(dir, "bare");
      mkdirSync(join(bare, "src"), { recursive: true });
      put(bare, "rho.toml", ['[dependencies]', 'words = { package = "words", version = "^4.0.0" }', "", ""].join("\n"));
      put(bare, "src/main.rho", "fn main() -> i32 { 0 }\n");
      const refused = rhoIn(bare, "sync", "--check");
      assert.equal(refused.status, 1);
      assert.equal(refused.stderr, "error: rho.toml: missing '[package]' table\n");
      assert.equal(existsSync(join(bare, "package.json")), false, "nothing materialized for a refused manifest");
    }));
});

/**
 * The staged projection under a real package manager: `npm pack` inside the
 * staging tree produces the tarball npm would publish, and an isolated
 * consumer installing it gets the package's rho.toml beside its sources —
 * which is what routes the vendored target: the dependency ships inside the
 * package (`file:vendor/geom`), extracts with the install, and the
 * consumer's run resolves it through the installed package's own table.
 */
describe("the staged projection installs from its tarball", () => {
  /** npm's environment for a run under the test's scratch dir (hermetic cache, as deps.test.mjs). */
  function npmEnv(scratch) {
    return { ...process.env, npm_config_cache: join(scratch, "npm-cache") };
  }

  it("npm pack in staging ships the vendored target, and the consumer's run resolves it transitively", () =>
    inScratch((dir) => {
      const project = join(dir, "app");
      mkdirSync(project, { recursive: true });
      put(
        project,
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.2.0"',
          'description = "an ordinary rho package"',
          'license = "MIT"',
          "",
          "[dependencies]",
          'geom = "vendor/geom"',
          "",
          "",
        ].join("\n"),
      );
      put(project, "src/lib.rho", 'import "geom/vec";\n\npub fn answer() -> i32 { return vec.three(); }\n');
      put(project, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\nsource = "."\n');
      put(project, "vendor/geom/vec.rho", "pub fn three() -> i32 { return 3; }\n");
      put(project, "README.md", "# app\n");

      const pack = rhoIn(project, "pack");
      assert.equal(pack.status, 0, pack.stderr);

      const consumer = join(dir, "consumer");
      mkdirSync(join(consumer, "src"), { recursive: true });
      put(consumer, "package.json", JSON.stringify({ name: "consumer", private: true }, null, 2) + "\n");
      put(
        consumer,
        "rho.toml",
        ['[package]', 'name = "consumer"', 'version = "0.1.0"', "", "[dependencies]", 'app = { npm = "^0.2.0" }', "", ""].join("\n"),
      );
      put(consumer, "src/main.rho", 'import "app/lib";\n\nfn main() -> i32 { println(lib.answer()); 0 }\n');

      const packed = spawnSync("npm", ["pack", "--pack-destination", dir], {
        cwd: join(project, "target", "pack"),
        encoding: "utf8",
        env: npmEnv(dir),
      });
      assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
      const tarball = join(dir, "app-0.2.0.tgz");
      assert.equal(existsSync(tarball), true, "npm packed the staged projection");

      const installed = spawnSync(
        "npm",
        ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", tarball],
        { cwd: consumer, encoding: "utf8", env: npmEnv(dir) },
      );
      assert.equal(installed.status, 0, `npm install failed: ${installed.stderr}`);
      // The manifest traveled with the sources — the piece that routes the
      // vendored target through the installed package's own table.
      assert.equal(existsSync(join(consumer, "node_modules", "app", "rho.toml")), true);

      const run = rhoIn(consumer, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "3\n");
    }));
});
