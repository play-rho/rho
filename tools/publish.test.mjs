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
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRIVATE, PUBLIC } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * The isolated-prefix install's program: one import, `std/json`, through the
 * builtin dependency the installed CLI registers — 3 + 14 + 159 as the sum.
 */
const STD_SMOKE_PROGRAM = `import "std/json";

fn sumArr(v: json.Json) -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < json.arrLen(v) {
    let item = match json.at(v, i) {
      Some(x) => x,
      None => json.Json.Null,
    };
    let n = match json.asInt(item) {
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
      ["cli", "compiler", "esbuild-plugin", "lsp", "playground", "prettier-plugin-rho", "register", "runtime", "std", "vite-plugin", "webpack-plugin"],
    );
    for (const pkg of PUBLIC) {
      const m = manifestOf(pkg);
      assert.ok(!m.private, `packages/${pkg}: must not be private`);
      assert.ok(m.name.startsWith("@play-rho/"), `packages/${pkg}: scoped name`);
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
    describe(`tarball: @play-rho/${pkg}`, () => {
      /** The OS-temp scratch dir this package packs into; removed after. */
      let work;
      /** Tarball path, member list, and the parsed packed package.json. */
      let tarball;
      let files;
      let packageJson;

      before(() => {
        work = mkdtempSync(join(tmpdir(), `rho-pack-${pkg}-`));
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
        // they ship dist/src; the CLI and the vite plugin build src only; std
        // ships its .rho sources itself — that is the package's payload.
        // The bundler/loader integrations build src only, like the CLI.
        // The payload law: the tool packages ship their build output; the
        // std package ships its units at the package root (the npm layout
        // law); the CLI ships the units AND the @rho-libs packages its
        // builtin dependencies resolve to; a library package ships its
        // modules at its root.
        const distRoot =
          pkg === "cli" || pkg === "runtime" || pkg === "vite-plugin" || pkg === "register" || pkg === "esbuild-plugin" || pkg === "webpack-plugin" || pkg === "prettier-plugin-rho"
            ? "package/dist/"
            : pkg === "std" || pkg.startsWith("rho-libs/")
              ? "package/"
              : "package/dist/src/";
        for (const file of files) {
          if (["package/package.json", "package/README.md", "package/LICENSE"].includes(file)) continue;
          // The CLI ships the std units and the @rho-libs packages the
          // builtin dependencies resolve to — the non-dist directories
          // allowed in its tarball.
          // The module law's both shapes ride the tarballs: a unit is the
          // flat `x.rho` file or the `x/` directory holding its entry
          // `mod.rho` (its sibling files beside it).
          const unitRho = /(^|\/)[a-z0-9][a-z0-9/]*\.rho$/;
          if (pkg === "cli" && file.startsWith("package/std/")) {
            assert.match(file, /^package\/std\/[a-z0-9/]+\.rho$/, `unexpected std file: ${file}`);
            continue;
          }
          if (pkg === "cli" && file.startsWith("package/rho-libs/")) {
            assert.match(
              file,
              /^package\/rho-libs\/[a-z-]+\/[a-z0-9/]+\.rho$/,
              `unexpected package file: ${file}`,
            );
            continue;
          }
          assert.ok(file.startsWith(distRoot), `unexpected file outside ${distRoot}: ${file}`);
          if (pkg === "std") {
            assert.match(file, /^package\/[a-z0-9/]+\.rho$/, `unexpected std file: ${file}`);
            continue;
          }
          if (pkg.startsWith("rho-libs/")) {
            assert.match(file, /^package\/[a-z0-9/]+\.rho$/, `unexpected module file: ${file}`);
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
        // payload.
        if (pkg !== "std" && !pkg.startsWith("rho-libs/")) {
          assert.ok(
            files.some((f) => f.endsWith(".js")),
            "no compiled JS in the tarball — was the package built?",
          );
        } else {
          assert.ok(files.some((f) => f.endsWith(".rho")), "no std sources in the tarball");
        }
        if (pkg === "cli") {
          // Both module shapes ride: the flat fmt unit and the json
          // directory module's entry.
          assert.ok(files.includes("package/std/fmt.rho"), "the std units ride along");
          assert.ok(files.includes("package/std/json/mod.rho"), "the std units ride along");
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
        assert.ok(packageJson.exports || packageJson.bin, "exports or bin");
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
        it("installs into an isolated prefix and serves the shipped std", () => {
          // The compiler tarball joins the install: the CLI's dependency must
          // resolve locally, since nothing is published yet.
          // The compiler and runtime tarballs join the install: the CLI's
          // dependencies must resolve locally, since nothing is published
          // yet — and the generated glue imports @play-rho/runtime, so a
          // consumer install has to carry it too.
          for (const dep of ["compiler", "runtime"]) {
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
          assert.equal(tarballs.length, 3, "expected the compiler, runtime and cli tarballs");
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

          // A program whose only import is the builtin std dependency: the
          // installed CLI must resolve `std/json` from the std directory that
          // shipped inside the tarball — no repo, no checkout, no NODE_PATH.
          const progDir = join(work, "prog");
          mkdirSync(progDir, { recursive: true });
          writeFileSync(join(progDir, "smoke.rho"), STD_SMOKE_PROGRAM);
          const run = spawnSync(
            process.execPath,
            [join(prefix, "node_modules", "@play-rho", "cli", "dist", "cli.js"), "run", "smoke.rho"],
            { cwd: progDir, encoding: "utf8" },
          );
          assert.equal(
            run.status, 0,
            `the installed rho failed the std import:\n${run.stderr || run.stdout}`,
          );
          assert.equal(run.stdout, "176\n", "the std import computed the wrong sum");
        });
      }
    });
  }
});
