/**
 * Black-box tests of the manifest key-refusal tables no other CLI test pins:
 * the `[package]` key law (plain, and with the dependency-cure tail a
 * dependency-looking row earns), the `[abi]` and `[host]` key tables, and
 * the `[dependencies]` inline-table grammar — an unknown key in the route
 * spelling, the two spellings mixed in one table, and a `package` value
 * that is not an npm package name. Each refusal is pinned as the exact
 * stderr line the toolchain voice prints, with the exit class, and each
 * bad key sits in an otherwise legal manifest so a positive control
 * attributes the refusal to the key. Each run starts the built CLI as a
 * new process.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-manifest-keys-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A minimal project: one compiling main, the manifest left for the caller. */
function makeProject(dir) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
}

const HEAD = '[package]\nname = "probe"\nversion = "0.1.0"\nsource = "src"\nentry = "src/main.rho"\n';

describe("manifest key-refusal tables", () => {
  it("an unknown [package] key refuses, naming the key and the known ones", () =>
    inScratch((dir) => {
      makeProject(dir);
      writeFileSync(join(dir, "rho.toml"), `${HEAD}fancy = true\n`);
      const result = rhoIn(dir, "check", "src/main.rho");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: rho.toml: unknown '[package]' key 'fancy' — known keys: name, version, source, entry, namespace, description, license\n",
      );
    }));

  it("an unknown [package] key whose value reads like a dependency row names the [dependencies] cure", () =>
    inScratch((dir) => {
      makeProject(dir);
      // A hand-written dependency appended into the wrong table is the one
      // unknown key a first-hour author meets: the value's shape (a version
      // table) is what earns the cure tail, and the tail names both the
      // header law and the command that writes both.
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\ngeom = { version = "^1" }\n`);
      const result = rhoIn(dir, "check", "src/main.rho");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: rho.toml: unknown '[package]' key 'geom' — known keys: name, version, source, entry, namespace, description, license; " +
          "this reads like a dependency entry, and a dependency rides the '[dependencies]' table — its header on its own line, " +
          "the entry under it ('rho add <package>' writes both for a registry package)\n",
      );
    }));

  it("an unknown [abi] key refuses, naming the one key the table carries", () =>
    inScratch((dir) => {
      makeProject(dir);
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[abi]\nweird = 1\n`);
      const result = rhoIn(dir, "check", "src/main.rho");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: rho.toml: unknown '[abi]' key 'weird' — known keys: canonical\n",
      );
    }));

  it("an unknown [host] key refuses, naming the two keys the table carries", () =>
    inScratch((dir) => {
      makeProject(dir);
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[host]\ntypokey = 1\n`);
      const result = rhoIn(dir, "check", "src/main.rho");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: rho.toml: unknown '[host]' key 'typokey' — known keys: wasi, target\n",
      );
    }));

  it("a route-spelled dependency with a foreign inline key refuses, naming the two-key grammar", () =>
    inScratch((dir) => {
      makeProject(dir);
      // The route spelling's keys are exactly 'package' and 'version'; a
      // path-shaped value inside the table is the mistake to name (the bare
      // string spelling is how a path dependency is written).
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[dependencies]\nleft = { path = "nope" }\n`);
      const result = rhoIn(dir, "check", "src/main.rho");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: rho.toml: dependency 'left' accepts only the 'package' and 'version' keys ({ package = \"...\", version = \"...\" }), found 'path'\n",
      );
    }));

  it("a dependency table mixing the npm and route spellings refuses, naming both", () =>
    inScratch((dir) => {
      makeProject(dir);
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[dependencies]\nleft = { npm = "^1", version = "^2" }\n`);
      const result = rhoIn(dir, "check", "src/main.rho");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: rho.toml: dependency 'left' mixes the two table spellings — an npm range spells 'left' = { npm = \"...\" }, " +
          "a route and its package spell 'left' = { package = \"...\", version = \"...\" }; spell one\n",
      );
    }));

  it("a dependency 'package' value that is not an npm package name refuses with the name grammar", () =>
    inScratch((dir) => {
      makeProject(dir);
      // An empty string has no name to quote; a spaced name is not an npm
      // identity — each refusal names the letters the name grammar allows
      // and the scoped spelling for an @scope/name package.
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[dependencies]\nleft = { package = "", version = "^1" }\n`);
      const empty = rhoIn(dir, "check", "src/main.rho");
      assert.equal(empty.status, 1);
      assert.equal(
        empty.stderr,
        "error: rho.toml: dependency 'left': 'package' must be a quoted npm package name, found string\n",
      );

      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[dependencies]\nleft = { package = "bad name!", version = "^1" }\n`,
      );
      const invalid = rhoIn(dir, "check", "src/main.rho");
      assert.equal(invalid.status, 1);
      assert.equal(
        invalid.stderr,
        "error: rho.toml: dependency 'left': invalid npm package name 'bad name!' — " +
          "use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped package spells '@scope/name'\n",
      );
    }));

  it("a manifest spelling every table's every key builds — the controls above refuse the key, not the shape", () =>
    inScratch((dir) => {
      makeProject(dir);
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}namespace = "probe"\ndescription = "the whole table"\nlicense = "MIT"\n\n[abi]\ncanonical = "flat"\n\n[host]\nwasi = "streams"\ntarget = "wasm"\n`,
      );
      const result = rhoIn(dir, "build");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^wrote /);
    }));
});
