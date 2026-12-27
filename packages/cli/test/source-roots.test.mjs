/**
 * The source-root and route-mapping laws, end to end through the real CLI:
 * `[package].source` relocates a project's sources and every route import's
 * resolution; `[package].entry` defaults under the source root; a route
 * mapped to a differently-named package (`std = { package = "@alice/rho-std",
 * version = "..." }`) resolves through the declaring project's Node tree —
 * hoisted above the project or nested inside it, nested winning — while a
 * manifest-less single file keeps its builtin-only graph; an undeclared
 * route import is the missing-dependency diagnostic whose cure names the
 * rho.toml entry and the install step; a source root that names a file, or
 * nothing, refuses at the manifest load every command reads.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const dir = mkdtempSync(join(tmpdir(), "rho-roots-"));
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

describe("[package].source — the configurable source root", () => {
  it("relocates the entry default and every route import under the configured root", () =>
    inScratch((dir) => {
      // The app keeps sources under rho/, not src/: the entry defaults to
      // rho/main.rho, and the path dependency's imports answer under the
      // dependency's own configured root.
      put(
        dir,
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          'source = "rho"',
          "",
          "[dependencies]",
          'geom = "vendor/geom"',
          "",
          "",
        ].join("\n"),
      );
      put(
        dir,
        "rho/main.rho",
        ['import "geom/vec";', "", "fn main() -> i32 {", "  println(vec.sum());", "  0", "}", ""].join("\n"),
      );
      put(
        dir,
        "vendor/geom/rho.toml",
        ['[package]', 'name = "geom"', 'version = "0.1.0"', 'source = "geometry"', "", ""].join("\n"),
      );
      put(dir, "vendor/geom/geometry/vec.rho", "pub fn sum() -> i32 { return 42; }\n");

      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "42\n");

      // A test file beside the entry compiles with the project the same way.
      put(
        dir,
        "rho/main.test.rho",
        ['import "geom/vec";', "", "fn main() -> i32 {", "  assert(vec.sum() == 42, \"sum\");", "  0", "}", ""].join("\n"),
      );
      const test = rhoIn(dir, "test");
      assert.equal(test.status, 0, test.stderr);
      assert.match(test.stdout, /1 passed, 0 failed/);
    }));

  it("an entry outside the default still names itself, manifest-relative", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "lib"', 'entry = "lib/entry.rho"', "", ""].join("\n"),
      );
      put(dir, "lib/entry.rho", "fn main() -> i32 { println(7); 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "7\n");
    }));

  it("absolute and climbing source roots refuse with the pointed law", () =>
    inScratch((dir) => {
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "/abs"', "", ""].join("\n"));
      const abs = rhoIn(dir, "build");
      assert.equal(abs.status, 1);
      assert.match(abs.stderr, /invalid source '\/abs' — the source root is a directory inside the package, relative to rho\.toml/);

      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "../out"', "", ""].join("\n"));
      const climb = rhoIn(dir, "build");
      assert.equal(climb.status, 1);
      assert.match(climb.stderr, /invalid source '\.\.\/out' — the source root must not climb out of the package with '\.\.'/);

      // The empty spelling: the refusal carries the default in its cure.
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = ""', "", ""].join("\n"));
      const empty = rhoIn(dir, "build");
      assert.equal(empty.status, 1);
      assert.equal(
        empty.stderr,
        'error: rho.toml: invalid source \'\' — the source root is a directory inside the package, relative to rho.toml (the default is "src")\n',
      );
    }));

  it("a source root that names a file, or nothing, refuses at the load every command reads", () =>
    inScratch((dir) => {
      // The root names a FILE: the manifest's key is a directory naming, and
      // the load refuses before any command can compile or project the tree.
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "main.rho"', "", ""].join("\n"));
      put(dir, "main.rho", "fn main() -> i32 { println(1); 0 }\n");
      const fileRoot = rhoIn(dir, "check");
      assert.equal(fileRoot.status, 1);
      assert.equal(
        fileRoot.stderr,
        "error: rho.toml: invalid source 'main.rho' — the source root names a file; '[package] source' names the directory the sources live in, relative to rho.toml\n",
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.equal(run.stderr, fileRoot.stderr, "every command reads the same load");

      // The root names NOTHING: the same refusal, before the derived entry's
      // own missing-file complaint could stand in for it.
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', 'source = "nosuch"', "", ""].join("\n"));
      const missing = rhoIn(dir, "check");
      assert.equal(missing.status, 1);
      assert.equal(
        missing.stderr,
        "error: rho.toml: invalid source 'nosuch' — the source root does not exist inside the package; '[package] source' names the directory the sources live in, relative to rho.toml\n",
      );
    }));

  it("the DEFAULT root is not a claim: a manifest without one still loads", () =>
    inScratch((dir) => {
      // No `source` key spelled: the default `src` stands unvalidated — the
      // filesystem law is the AUTHOR's claim, checked where the author made
      // it (the spelled key above). The manifest-only project is a real,
      // supported shape: a rho.toml that carries build features (or
      // dependencies) for bare files sitting beside it, the layout
      // tests/threads' proof programs use. The package-shaped commands
      // still refuse — pointedly, through the derived entry's own law.
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      const check = rhoIn(dir, "check");
      assert.equal(check.status, 1);
      assert.equal(
        check.stderr,
        "error: rho.toml: entry 'src/main.rho' does not exist\n",
      );
      // The bare-file shape works: `rho run` on a file beside the manifest
      // reads the manifest's [build] table and compiles the file in place.
      put(dir, "prog.rho", "fn main() -> i32 { println(9); 0 }\n");
      const run = rhoIn(dir, "run", "prog.rho");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "9\n");
    }));
});

describe("a route mapped to a differently-named package", () => {
  /** The custom std tree: `@alice/rho-std`, its units under its configured source root. */
  function writeCustomStd(dir, layout) {
    put(dir, join(layout, "@alice/rho-std/rho.toml"), '[package]\nname = "rho-std"\nversion = "1.0.0"\nsource = "src"\n');
    put(
      dir,
      join(layout, "@alice/rho-std/src/token.rho"),
      ["pub fn mark() -> string {", "  return \"alice\";", "}", ""].join("\n"),
    );
  }

  function writeConsumer(dir, depLine) {
    put(
      dir,
      "app/rho.toml",
      ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", depLine, "", ""].join("\n"),
    );
    put(
      dir,
      "app/src/main.rho",
      ['import "std/token";', "", "fn main() -> i32 {", '  println(token.mark());', "  0", "}", ""].join("\n"),
    );
  }

  it("the hoisted install answers: std routes to @alice/rho-std, not the builtin", () =>
    inScratch((dir) => {
      writeCustomStd(dir, "node_modules");
      writeConsumer(dir, 'std = { package = "@alice/rho-std", version = "^1.0.0" }');
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "alice\n");
    }));

  it("the nested install wins over a hoisted decoy", () =>
    inScratch((dir) => {
      // The hoisted copy answers differently: the nested one must win.
      put(dir, "node_modules/@alice/rho-std/rho.toml", '[package]\nname = "rho-std"\nversion = "0.0.1"\nsource = "src"\n');
      put(
        dir,
        "node_modules/@alice/rho-std/src/token.rho",
        ["pub fn mark() -> string {", "  return \"hoisted\";", "}", ""].join("\n"),
      );
      writeCustomStd(dir, join("app", "node_modules"));
      writeConsumer(dir, 'std = { package = "@alice/rho-std", version = "^1.0.0" }');
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "alice\n");
    }));

  it("a declared-but-uninstalled custom std is the error, naming the install step", () =>
    inScratch((dir) => {
      writeConsumer(dir, 'std = { package = "@alice/rho-std", version = "^1.0.0" }');
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 1);
      assert.equal(
        run.stderr,
        `error: rho.toml: dependency 'std' ({ package = "@alice/rho-std", version = "^1.0.0" }) is not installed — run 'rho add @alice/rho-std' to install it, or 'npm install @alice/rho-std' by hand (rho never fetches; installing is the package manager's job)\n`,
      );
    }));

  it("the npm spelling maps the same route through the same tree", () =>
    inScratch((dir) => {
      writeCustomStd(dir, "node_modules");
      writeConsumer(dir, '"@alice/rho-std" = { npm = "^1.0.0" }');
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 1, "the scoped npm key routes under its unscoped suffix — the std route is not declared, so a std/... import names the declaration cure");
      assert.match(run.stderr, /imports 'std\/token' — the standard library is an ordinary package/);
    }));

  it("a plain npm package under the new spelling resolves by its actual name", () =>
    inScratch((dir) => {
      put(dir, "node_modules/words/rho.toml", '[package]\nname = "words"\nversion = "4.0.0"\nsource = "."\n');
      put(dir, "node_modules/words/case.rho", "pub fn shout(s: string) -> string { return s + \"!\"; }\n");
      put(
        dir,
        "app/rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'words = { version = "^4.0.0" }', "", ""].join("\n"),
      );
      put(
        dir,
        "app/src/main.rho",
        ['import "words/case";', "", "fn main() -> i32 {", '  println(case.shout("rho"));', "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(join(dir, "app"), "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "rho!\n");
    }));
});

describe("the dependency graph a manifest-less file resolves", () => {
  it("a single file resolves no dependency: std included, every route names its cure", () =>
    inScratch((dir) => {
      // The table is the whole route law, a manifest-less file included:
      // `std` is no exception. A manifest-less import that needs a route
      // names the manifest cure first ('rho init', then 'rho add'), and
      // the std reading names its exact package beside it.
      put(
        dir,
        "main.rho",
        ['import "std/case";', "", "fn main() -> i32 {", "  println(case.upper(\"rho\"));", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run", "main.rho");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /this directory has no rho\.toml/);
      assert.match(run.stderr, /'rho init' scaffolds the project manifest, then 'rho add <package>'/);
      assert.match(run.stderr, /the standard library is an ordinary package/);
      assert.match(run.stderr, /run 'rho add @play-rho\/std'/);
      assert.match(run.stderr, /npm install @play-rho\/std/);

      put(
        dir,
        "wants.rho",
        ['import "geom/vec";', "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
      );
      const missing = rhoIn(dir, "run", "wants.rho");
      assert.equal(missing.status, 1);
      assert.match(
        missing.stderr,
        /imports 'geom\/vec' and nothing answers — this directory has no rho\.toml, so imports resolve inside the directory alone and a package import has no route: 'rho init' scaffolds the project manifest, then 'rho add <package>' declares the route and installs the package \('geom = \{ version = "\.\.\." \}' plus its npm install by hand works too\); if 'geom' is a module of your own, its file is simply missing/,
      );
    }));

  it("a manifest project's undeclared route import carries the same cure", () =>
    inScratch((dir) => {
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      put(
        dir,
        "src/main.rho",
        ['import "geom/vec";', "", "fn main() -> i32 {", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        /run 'rho add <package>' to declare 'geom' and install the npm package that ships it \(rho never guesses the package from node_modules\), or add the entry by hand: 'geom = \{ version = "\.\.\." \}' \(an npm package, then run 'npm install geom'\) or 'geom = "vendor\/geom"' \(a local path\)/,
      );
      // The manifest's own package.json — materialized or authored — is not
      // read for the dependency graph: adding one changes nothing.
      put(dir, "package.json", JSON.stringify({ name: "app", version: "0.1.0", dependencies: { geom: "^1.0.0" } }, null, 2) + "\n");
      const still = rhoIn(dir, "run");
      assert.equal(still.status, 1);
      assert.match(still.stderr, /routes only through \[dependencies\]/);
    }));

  it("an installed tree does not answer a manifest-less file: the graph resolves no dependency", () =>
    inScratch((dir) => {
      // The install a manifest project would route through sits right there
      // — and the single-file compile walks none of it. A manifest-less
      // file's scope carries no dependency table, so the import refuses
      // with the manifest cure: 'rho init' creates the project the install
      // wants to join, 'rho add' declares the route — the tree under
      // node_modules never answers by itself.
      put(dir, "node_modules/geom/vec.rho", "pub fn three() -> i32 { return 3; }\n");
      put(
        dir,
        "main.rho",
        ['import "geom/vec";', "", "fn main() -> i32 {", "  println(vec.three());", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run", "main.rho");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr.split("\n")[0],
        /imports 'geom\/vec' and nothing answers — this directory has no rho\.toml, so imports resolve inside the directory alone and a package import has no route: 'rho init' scaffolds the project manifest, then 'rho add <package>' declares the route and installs the package/,
      );
      assert.ok(!run.stderr.includes("node_modules"), "the refusal derives nothing from the installed tree");
    }));
});
