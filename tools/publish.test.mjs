/**
 * Release gate: the public packages must pack into tarballs an end user can
 * install and use. Each public package is packed for real (`pnpm pack`, local
 * and fast — it substitutes the `workspace:^` internal ranges with published
 * semver, the thing `pnpm publish` ships) and the tarball is audited:
 *
 * - only shipping files ride along: dist output, the manifest, README,
 *   LICENSE — no TypeScript sources, no test files, no build junk;
 * - the packed manifest is valid npm metadata with no `workspace:` left in
 *   any dependency range;
 * - every `exports` condition and every `bin` entry exists inside the
 *   tarball, and each bin starts with a node shebang;
 * - README.md and LICENSE ride along.
 *
 * The private list is pinned too: the website stays out of the registry, and
 * the VS Code extension is a VSIX, not an npm package — neither may drift
 * onto the public list by accident.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRIVATE, PUBLIC, npmName } from "./public-packages.mjs";
import { LIBRARIES } from "./package-catalog.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");

/**
 * The isolated-prefix install's program: one import, `std/json`, through the
 * dependency the program's rho.toml declares and the prefix's install
 * carries — 3 + 14 + 159 as the sum.
 */
const STD_SMOKE_PROGRAM = `import "std/json";

fn sumArr(v: json.Json) -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < v.arrLen() {
    let item = match v.at( i) {
      Some(x) => x,
      None => json.Json.Null,
    };
    let n = match item.asInt() {
      Some(n) => n,
      None => 0i64,
    };
    total += n as i32;
    i += 1;
  }
  return total;
}

fn main() -> i32 {
  let parsed = json.parse("[3, 14, 159]".intoBytes());
  match parsed {
    Ok(v) => {
      println(sumArr(v));
      return 0;
    }
    Err(_) => {
      return -1;
    }
  }
}
`;

/**
 * The library smoke's program: the ndarray README's Example block verbatim,
 * importing a @rho-libs package by name — the install-by-package-name leg's
 * assertion is that the run prints exactly the answers the README's prose
 * states.
 */
const LIB_SMOKE_PROGRAM = `import "ndarray/array";

fn main() -> i32 {
  let mut a = match array.fromElements([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("\${a}");
  a[1, 2] = 9.0;
  println("\${a[1, 2]} \${array.len(a)}");
  let flat = match array.flatten(a) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("\${flat} \${array.rank(flat)}");
  0
}
`;

/** compiler version from its leaf module's source — every package's version must match. */
function compilerVersion() {
  const source = readFileSync(`${ROOT}packages/compiler/src/version.ts`, "utf8");
  const match = /^export const VERSION = "(.+?)";$/m.exec(source);
  assert.ok(match, "packages/compiler/src/version.ts must export VERSION");
  return match[1];
}

function manifestOf(pkg) {
  return JSON.parse(readFileSync(`${ROOT}packages/${pkg}/package.json`, "utf8"));
}

describe("publish gate", () => {
  const version = compilerVersion();

  it("the public list is exactly the shipping packages", () => {
    assert.deepEqual(
      PUBLIC.slice().sort(),
      [
        "cli",
        "compiler",
        "esbuild-plugin",
        "lsp",
        "playground",
        "prettier-plugin-rho",
        "register",
        "resolver",
        "rho-libs/audio",
        "rho-libs/binary",
        "rho-libs/collections",
        "rho-libs/crypto",
        "rho-libs/csv",
        "rho-libs/decimal",
        "rho-libs/graphics",
        "rho-libs/ini",
        "rho-libs/kernels",
        "rho-libs/ndarray",
        "rho-libs/nn",
        "rho-libs/tensors",
        "rho-libs/web",
        "rho-libs/xml",
        "runtime",
        "std",
        "vite-plugin",
        "webpack-plugin",
      ],
    );
    for (const pkg of PUBLIC) {
      const m = manifestOf(pkg);
      assert.ok(!m.private, `packages/${pkg}: must not be private`);
      assert.equal(m.name, npmName(pkg), `packages/${pkg}: registry identity`);
      assert.equal(m.version, version, `packages/${pkg}: version`);
    }
  });

  it("the website and the VS Code extension stay out of the registry", () => {
    for (const pkg of PRIVATE) {
      assert.equal(manifestOf(pkg).private, true, `packages/${pkg}: private`);
      assert.ok(!PUBLIC.includes(pkg), `packages/${pkg}: not on the public list`);
    }
    // The workspace root is a dev harness, never a registry package.
    assert.equal(
      JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")).private,
      true,
      "root package.json: private",
    );
    // The extension ships as a VSIX under the plain name "rho"; packing it as
    // an npm package is nobody's intention, so it stays off the list.
    assert.equal(manifestOf("vscode").name, "rho", "packages/vscode: name");
  });

  for (const pkg of PUBLIC) {
    describe(`tarball: ${npmName(pkg)}`, () => {
      /** The OS-temp scratch dir this package packs into; removed after. */
      let work;
      /** Tarball path, member list, and the parsed packed package.json. */
      let tarball;
      let files;
      let packageJson;

      before(() => {
        work = mkdtempSync(join(tmpdir(), `rho-pack-${pkg.replaceAll("/", "-")}-`));
        const cwd = join(ROOT, "packages", pkg);
        const beforeFiles = new Set(readdirSync(work));
        const packed = spawnSync("pnpm", ["pack", "--pack-destination", work], {
          cwd,
          encoding: "utf8",
        });
        assert.equal(
          packed.status, 0,
          `pnpm pack failed for packages/${pkg}:\n${packed.stderr || packed.stdout}`,
        );
        const created = readdirSync(work).filter((f) => !beforeFiles.has(f));
        assert.equal(
          created.length, 1,
          `packages/${pkg}: expected one new tarball, got ${created.join(", ")}`,
        );
        tarball = join(work, created[0]);
        const list = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });
        assert.equal(list.status, 0, `tar -tzf failed for ${created[0]}`);
        files = list.stdout.trim().split("\n").filter((f) => f.length > 0);
        packageJson = JSON.parse(extractMember("package/package.json"));
      });

      after(() => {
        if (work) rmSync(work, { recursive: true, force: true });
      });

      /** Extract one member into the scratch dir and return its text. */
      function extractMember(member) {
        const run = spawnSync("tar", ["-xzf", tarball, "-C", work, member], {
          encoding: "utf8",
        });
        assert.equal(run.status, 0, `tar -xzf ${member} failed: ${run.stderr}`);
        return readFileSync(join(work, member), "utf8");
      }

      it("packs cleanly with only shipping files inside", () => {
        assert.ok(files.includes("package/package.json"), "package.json rides along");
        assert.ok(files.includes("package/README.md"), "README.md rides along");
        assert.ok(files.includes("package/LICENSE"), "LICENSE rides along");
        // The library packages build their tests into dist/test as well, so
        // they ship dist/src; the CLI and the vite plugin build src only; the
        // rho source packages ship their authored manifest and their source
        // root — that is the package's payload.
        // The bundler/loader integrations build src only, like the CLI.
        // The payload law: the tool packages ship their build output — the
        // CLI included, no library trees beside it (a consumer declares and
        // installs the packages its imports route to); a rho source package
        // (@play-rho/std, every @rho-libs/*) ships rho.toml and its src/
        // tree — the sources an install resolves through the package's own
        // manifest.
        const isSourcePkg = pkg === "std" || pkg.startsWith("rho-libs/");
        const distRoot =
          pkg === "cli" || pkg === "runtime" || pkg === "resolver" || pkg === "vite-plugin" || pkg === "register" || pkg === "esbuild-plugin" || pkg === "webpack-plugin" || pkg === "prettier-plugin-rho"
            ? "package/dist/"
            : isSourcePkg
              ? "package/src/"
              : "package/dist/src/";
        for (const file of files) {
          if (["package/package.json", "package/README.md", "package/LICENSE"].includes(file)) continue;
          // A source package's authored manifest rides beside its sources.
          if (isSourcePkg && file === "package/rho.toml") continue;
          // The CLI tarball carries no library trees: a std or @rho-libs
          // path inside it is a second spelling of a package the consumer
          // declares and installs.
          if (pkg === "cli") {
            assert.ok(!file.startsWith("package/std/"), `the CLI ships no std copy: ${file}`);
            assert.ok(!file.startsWith("package/rho-libs/"), `the CLI ships no @rho-libs copy: ${file}`);
          }
          assert.ok(file.startsWith(distRoot), `unexpected file outside ${distRoot}: ${file}`);
          if (isSourcePkg) {
            assert.match(file, /^package\/src\/[A-Za-z0-9/]+\.rho$/, `unexpected source file: ${file}`);
            continue;
          }
          // The lsp artifact's recorded compiler identity (the startup
          // self-check's record, written into dist/src by
          // packages/lsp/tools/record-compiler-identity.mjs after tsc —
          // the LSP degrade laws' landing): deliberate payload, a non-.js
          // file a tarball carries.
          if (pkg === "lsp" && file === "package/dist/src/compiler-identity.json") continue;
          // The runtime's core.wasm is the same deliberate payload: the
          // shared library shape's auto-core leg reads it from the
          // installed runtime package (`new URL("./core.wasm",
          // import.meta.url)`), so the module ships in the tarball.
          if (pkg === "runtime" && file === "package/dist/core.wasm") continue;
          assert.match(
            file,
            /(\.js|\.d\.ts|\.js\.map|\.d\.ts\.map)$/,
            `unexpected file kind in the tarball: ${file}`,
          );
          assert.ok(
            !/(^|\/)(test|tests)(\/|$)/.test(file),
            `test file shipped in the tarball: ${file}`,
          );
          assert.ok(
            !file.includes("node_modules") && !file.includes("/target/"),
            `build junk shipped in the tarball: ${file}`,
          );
        }
        // Real code ships, not just the manifest's three fixed files. The
        // source packages ship sources by design — their units are the
        // payload, under the manifest and the source root.
        if (!isSourcePkg) {
          assert.ok(
            files.some((f) => f.endsWith(".js")),
            "no compiled JS in the tarball — was the package built?",
          );
        } else {
          assert.ok(files.includes("package/rho.toml"), "the authored manifest rides along");
          assert.ok(files.some((f) => f.endsWith(".rho")), "no rho sources in the tarball");
        }
        if (pkg === "cli") {
          // No library trees ride: the std units and the @rho-libs packages
          // are the consumer's declared dependencies, never the CLI's
          // payload.
          assert.ok(!files.some((f) => f.startsWith("package/std/")), "the CLI ships no std copy");
          assert.ok(!files.some((f) => f.startsWith("package/rho-libs/")), "the CLI ships no @rho-libs copy");
        }
      });

      it("packs published semver: no workspace: protocol survives", () => {
        const raw = extractMember("package/package.json");
        assert.ok(!raw.includes("workspace:"), "a workspace: range survived packing");
        for (const table of ["dependencies", "peerDependencies", "optionalDependencies"]) {
          for (const [name, range] of Object.entries(packageJson[table] ?? {})) {
            assert.match(range, /^[\^~]?\d+\.\d+\.\d+/, `${name}: ${range}`);
          }
        }
        assert.equal(packageJson.version, version, "version");
        assert.equal(packageJson.license, "MIT", "license");
        assert.ok(packageJson.description, "description");
        assert.ok(packageJson.repository?.url?.includes("github.com/play-rho/rho"), "repository");
        assert.deepEqual(packageJson.engines, { node: ">=24" }, "engines");
        assert.equal(packageJson.sideEffects, false, "sideEffects");
        if (SOURCE_PACKAGES.includes(pkg)) {
          // A pure rho source package's publication surface is rho source
          // through rho.toml: no JavaScript surface is authored, so no
          // exports table (and nothing for bin to point at) rides the
          // tarball — the staged-projection legs below hold the same law.
          assert.equal(packageJson.exports, undefined, "a pure rho package authors no JS surface");
        } else {
          assert.ok(packageJson.exports || packageJson.bin, "exports or bin");
        }
      });

      it("every exports condition and bin entry exists in the tarball", () => {
        const present = new Set(files);
        for (const [entry, conditions] of Object.entries(packageJson.exports ?? {})) {
          // A condition maps to a plain string target or to a table of
          // targets — both spellings are legal package.json exports.
          const table = typeof conditions === "string" ? { default: conditions } : conditions;
          assert.ok(Object.keys(table).length > 0, `exports["${entry}"]: no conditions`);
          for (const [condition, target] of Object.entries(table)) {
            const path = `package/${target.replace(/^\.\//, "")}`;
            if (path.includes("*")) {
              // A pattern exports a family: the tarball must hold files that
              // match the pattern's shape, and the family must be non-empty.
              const re = new RegExp(`^${path.replaceAll("*", "[^/]+")}$`);
              const matches = [...present].filter((f) => re.test(f));
              assert.ok(
                matches.length > 0,
                `exports["${entry}"].${condition} -> ${target}: nothing in the tarball matches`,
              );
              continue;
            }
            assert.ok(
              present.has(path),
              `exports["${entry}"].${condition} -> ${target} is missing from the tarball`,
            );
          }
        }
        for (const [bin, target] of Object.entries(packageJson.bin ?? {})) {
          const path = `package/${target.replace(/^\.\//, "")}`;
          assert.ok(present.has(path), `bin["${bin}"] -> ${target} is missing from the tarball`);
          const script = extractMember(path);
          assert.ok(
            script.startsWith("#!/usr/bin/env node"),
            `bin["${bin}"] must start with a node shebang`,
          );
        }
      });

      if (pkg === "cli") {
        it("installs into an isolated prefix and serves declared std and library dependencies", () => {
          // The dependency tarballs join the install: the CLI's dependencies
          // must resolve locally, since nothing is published yet — the
          // generated glue imports @play-rho/runtime, so a consumer install
          // has to carry it too, and the program's std import routes through
          // the @play-rho/std package its rho.toml declares. A @rho-libs
          // library joins the same install: its packed manifest names its own
          // siblings (@play-rho/std, @rho-libs/kernels) at published ranges,
          // npm resolves them against the tarballs already in the prefix — no
          // registry fetch, no checkout — and the declared `ndarray` route
          // resolves `import "ndarray/array";` through the install's
          // node_modules, the way the std route resolves `std/json`.
          for (const dep of ["compiler", "runtime", "resolver", "std", "rho-libs/kernels", "rho-libs/ndarray"]) {
            const packed = spawnSync("pnpm", ["pack", "--pack-destination", work], {
              cwd: join(ROOT, "packages", dep),
              encoding: "utf8",
            });
            assert.equal(
              packed.status, 0,
              `pnpm pack failed for packages/${dep}:\n${packed.stderr || packed.stdout}`,
            );
          }
          const prefix = join(work, "prefix");
          const tarballs = readdirSync(work)
            .filter((f) => f.endsWith(".tgz"))
            .map((f) => join(work, f));
          assert.equal(
            tarballs.length, 7,
            "expected the compiler, runtime, resolver, std, cli, kernels and ndarray tarballs",
          );
          const installed = spawnSync(
            "npm",
            [
              "install",
              "--prefix", prefix,
              "--no-audit", "--no-fund", "--loglevel=error",
              ...tarballs,
            ],
            {
              encoding: "utf8",
              // The install keeps its own npm cache under this test's scratch
              // dir: a hermetic run never needs a writable ~/.npm, which a
              // sandboxed or locked-down machine refuses (npm misreports that
              // refusal as root-owned cache files).
              env: { ...process.env, npm_config_cache: join(work, "npm-cache") },
            },
          );
          assert.equal(
            installed.status, 0,
            `npm install failed:\n${installed.stderr || installed.stdout}`,
          );

          // A program whose only import is the standard library: the
          // consumer declares the route in rho.toml (the install the prefix
          // carries) and the installed CLI resolves `std/json` through it —
          // no repo, no checkout, no NODE_PATH, and no toolchain copy.
          // The program lives INSIDE the prefix, the layout npm gives a
          // consumer package: the declared dependency resolves through the
          // install's own node_modules, the nearest one walking up.
          const progDir = join(prefix, "prog");
          mkdirSync(progDir, { recursive: true });
          writeFileSync(join(progDir, "smoke.rho"), STD_SMOKE_PROGRAM);
          writeFileSync(
            join(progDir, "rho.toml"),
            [
              "[package]",
              'name = "std-smoke"',
              'version = "0.1.0"',
              "",
              "[dependencies]",
              'std = { package = "@play-rho/std", version = "^0.1.0" }',
              "",
            ].join("\n"),
          );
          const run = spawnSync(
            process.execPath,
            [join(prefix, "node_modules", "@play-rho", "cli", "dist", "cli.js"), "run", "smoke.rho"],
            { cwd: progDir, encoding: "utf8" },
          );
          assert.equal(
            run.status, 0,
            `the installed rho failed the declared std import:\n${run.stderr || run.stdout}`,
          );
          assert.equal(run.stdout, "176\n", "the std import computed the wrong sum");
          // The undeclared twin: without the entry the same program is the
          // declaration-and-install cure, spelling the route it missed.
          const bare = join(prefix, "bare");
          mkdirSync(bare, { recursive: true });
          writeFileSync(join(bare, "smoke.rho"), STD_SMOKE_PROGRAM);
          const refused = spawnSync(
            process.execPath,
            [join(prefix, "node_modules", "@play-rho", "cli", "dist", "cli.js"), "run", "smoke.rho"],
            { cwd: bare, encoding: "utf8" },
          );
          assert.equal(refused.status, 1, "an undeclared std import must refuse");
          // The cure names the dependency command first, the by-hand
          // manifest spelling second.
          assert.match(refused.stderr, /'rho add <package>' declares the route and installs the package/);
          assert.match(refused.stderr, /'std = \{ version = "\.\.\." \}' plus its npm install by hand/);

          // The library leg: a consumer adds a @rho-libs package beside the
          // toolchain, declares the route the library README documents, and
          // imports by name — no rho source tree anywhere, and the run prints
          // exactly the answers the README's prose states.
          const libDir = join(prefix, "lib-prog");
          mkdirSync(libDir, { recursive: true });
          writeFileSync(
            join(libDir, "rho.toml"),
            [
              "[package]",
              'name = "lib-smoke"',
              'version = "0.1.0"',
              "",
              "[dependencies]",
              'ndarray = { package = "@rho-libs/ndarray", version = "^0.1.0" }',
              "",
            ].join("\n"),
          );
          writeFileSync(join(libDir, "lib.rho"), LIB_SMOKE_PROGRAM);
          assert.ok(
            existsSync(join(prefix, "node_modules/@rho-libs/ndarray/src/array.rho")),
            "the library landed where imports resolve",
          );
          const libRun = spawnSync(
            process.execPath,
            [join(prefix, "node_modules", "@play-rho", "cli", "dist", "cli.js"), "run", "lib.rho"],
            { cwd: libDir, encoding: "utf8" },
          );
          assert.equal(
            libRun.status, 0,
            `the installed rho failed the declared library import:\n${libRun.stderr || libRun.stdout}`,
          );
          assert.equal(
            libRun.stdout,
            "[[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]\n9.0 6\n[1.0, 2.0, 3.0, 4.0, 5.0, 9.0] 1\n",
            "the library import computed the README's answers",
          );
        });
      }
    });
  }
});

/**
 * The rho source packages the publication projection covers: @play-rho/std
 * and the thirteen @rho-libs libraries. Their tarballs may ride the npm-level
 * pack (the workflow's step today), and `rho pack` must stage the same
 * publication from rho.toml alone — the authored manifest and its source
 * root, with the npm manifest generated, never authored.
 */
const SOURCE_PACKAGES = PUBLIC.filter((pkg) => pkg === "std" || pkg.startsWith("rho-libs/"));

/**
 * The published dependency table a source package's projection carries:
 * std plus the catalog's own sibling dependencies (graphics adds binary,
 * ndarray adds kernels), the manifest's workspace ranges spelled
 * published. The std package itself declares nothing.
 */
function projectedDependencies(pkg) {
  if (pkg === "std") return undefined;
  const deps = { "@play-rho/std": "^0.1.0" };
  const lib = LIBRARIES.find((entry) => entry.pkg === pkg.slice("rho-libs/".length));
  for (const dep of lib?.depends ?? []) deps[`@rho-libs/${dep}`] = "^0.1.0";
  return deps;
}

describe("rho pack: the publication projection stages from rho.toml alone", () => {
  const version = compilerVersion();

  for (const pkg of SOURCE_PACKAGES) {
    describe(`${npmName(pkg)}`, () => {
      /** The OS-temp scratch dir `rho pack` stages into; removed after. */
      let staging;
      let staged;

      before(() => {
        staging = mkdtempSync(join(tmpdir(), `rho-pack-stage-${pkg.replaceAll("/", "-")}-`));
        const packed = spawnSync(
          process.execPath,
          [CLI, "pack", join(ROOT, "packages", pkg), "--out", staging],
          { cwd: ROOT, encoding: "utf8" },
        );
        assert.equal(
          packed.status, 0,
          `rho pack failed for packages/${pkg}:\n${packed.stderr || packed.stdout}`,
        );
        staged = readdirSync(staging).sort();
      });

      after(() => {
        if (staging) rmSync(staging, { recursive: true, force: true });
      });

      it("stages exactly the publication set", () => {
        assert.deepEqual(staged, ["LICENSE", "README.md", "package.json", "rho.toml", "src"]);
      });

      it("the staged package.json is the projection: identity, files, no .rho exports, no marker", () => {
        const meta = manifestOf(pkg);
        const projected = JSON.parse(readFileSync(join(staging, "package.json"), "utf8"));
        // Identity comes from rho.toml — the same strings the package's
        // current npm metadata carries (one identity per package).
        assert.equal(projected.name, npmName(pkg), "name");
        assert.equal(projected.version, version, "version");
        assert.equal(projected.description, meta.description, "description");
        assert.equal(projected.license, "MIT", "license");
        // The files list names the manifest, the source root and the two
        // documentation files — never a `.rho` glob, and there is no
        // `exports` table at all: a pure rho package serves rho imports
        // through its files and rho.toml, not through a JavaScript surface.
        assert.deepEqual(projected.files, ["rho.toml", "src", "README.md", "LICENSE"], "files");
        for (const entry of projected.files) {
          assert.ok(!entry.includes(".rho"), `a .rho path rode the files list: ${entry}`);
        }
        assert.equal(projected.exports, undefined, "no exports table");
        // The dependency table names the actual npm packages with the
        // author's ranges: the std package itself declares nothing; every
        // library declares std plus the catalog's own sibling dependencies
        // (graphics adds binary, ndarray adds kernels — the manifest's own
        // table).
        const expectedDeps = projectedDependencies(pkg);
        assert.deepEqual(projected.dependencies, expectedDeps, "dependencies");
        // Nothing else rides: no toolchain marker, no private flag, no
        // scripts.
        for (const key of Object.keys(projected)) {
          assert.ok(
            ["name", "version", "description", "license", "files", "dependencies"].includes(key),
            `unexpected projection key '${key}'`,
          );
        }
      });

      it("the staged sources and manifest are the package's own", () => {
        const pkgDir = join(ROOT, "packages", pkg);
        assert.equal(
          readFileSync(join(staging, "rho.toml"), "utf8"),
          readFileSync(join(pkgDir, "rho.toml"), "utf8"),
          "the authored manifest must ride unchanged",
        );
        // Every staged .rho file is byte-identical to its source-root
        // original — the projection stages the tree, never a rewrite.
        const stagedRho = [];
        const walk = (dir, prefix) => {
          for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (item.isDirectory()) walk(join(dir, item.name), `${prefix}${item.name}/`);
            else if (item.name.endsWith(".rho")) stagedRho.push(`${prefix}${item.name}`);
          }
        };
        walk(join(staging, "src"), "");
        assert.ok(stagedRho.length > 0, "no sources staged");
        for (const rel of stagedRho) {
          assert.equal(
            readFileSync(join(staging, "src", rel), "utf8"),
            readFileSync(join(pkgDir, "src", rel), "utf8"),
            `src/${rel} drifted between the package and the staging`,
          );
        }
      });
    });
  }
});
