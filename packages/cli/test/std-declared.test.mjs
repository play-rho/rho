/**
 * Black-box tests of the declared-standard-library law: std is an ordinary
 * package — a project that imports `std/<unit>` declares it in rho.toml and
 * installs it with npm; no host injects anything. The placement law the
 * legs pin:
 *
 * - a declared std (`{ package = "@play-rho/std", version = … }`, installed
 *   under the project's node_modules) resolves `import "std/arrays";` and
 *   runs, leak-free;
 * - the language's own method surface is core.builtins, not std: code with
 *   no import at all compiles and runs with an empty dependency table;
 * - a boolean dependency value (`std = true`, `std = false`) names no
 *   dependency root and refuses with the honest spellings;
 * - an undeclared std import refuses naming the declaration and install
 *   steps — the cure, not a bare unresolved import;
 * - an explicit path entry (`std = "vendor/std"`) replaces the package:
 *   the route serves only what the vendored tree carries.
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does. The npm install in these fixtures is a symlink to this repo's own
 * `packages/std` checkout — the layout a workspace install leaves, so the
 * resolution law under test stays npm's own.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareStdDependency } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch project directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-std-declared-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The acceptance program: arrays, maps and sets, no import anywhere. */
const MAIN = [
  "fn main() -> i32 {",
  "  let mut a: Array[i32] = [3, 1, 2];",
  "  a.push(5);",
  "  a.set(0, a.get(0) + 10);",
  "  let mut total = 0;",
  "  for x in a { total += x; }",
  "  let mut prices: Map[string, i32] = Map.new();",
  '  prices.set("sku-1", 250);',
  '  prices.set("sku-2", 140);',
  '  prices.set("sku-1", 260);',
  "  let mut kv = 0;",
  "  for (k, v) in prices {",
  "    if prices.has(k) { kv += v; }",
  "  }",
  "  let mut seen: Set[string] = Set.new();",
  '  seen.add("x");',
  '  seen.add("x");',
  '  seen.add("y");',
  "  let got = prices.getOr(\"sku-2\", 0) + (if seen.has(\"y\") { seen.len() } else { 0 });",
  '  let head = match a.first() { Some(v) => v, None => -1 };',
  "  println(\"${a.len()} ${total} ${prices.len()} ${kv} ${got} ${seen.len()} ${head} ${a.indexOf(2)}\");",
  "  0",
  "}",
  "",
].join("\n");

describe("the declared standard library", () => {
  it("a project declaring @play-rho/std resolves std imports and runs them", async () =>
    inScratch(async (dir) => {
      declareStdDependency(dir);
      writeFileSync(
        join(dir, "src", "main.rho"),
        ['import "std/hex";', "", "fn main() -> i32 {", '  println(hex.digitVal(65));', "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "10\n", run.stdout);
      // The checker answers through the same route, quietly.
      const check = rhoIn(dir, "check");
      assert.equal(check.status, 0, check.stderr);
    }));

  it("a project with an empty dependency table runs arrays, maps and sets — the method surface is core, not std", async () =>
    inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "nodeps"', 'version = "0.1.0"', ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), MAIN);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      // 13 = [13,1,2,5]; 400 = 260+140; 142 = 140 + len{x,y}; head 13 at index 2.
      assert.equal(run.stdout, "4 21 2 400 142 2 13 2\n", run.stdout + run.stderr);

      // The module set carries no std file: the compile walked nothing but
      // the project's own sources (core.builtins rides the compiler, not
      // any tree a host ships).
      const check = rhoIn(dir, "check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stderr, "", check.stderr);
    }));

  it("a boolean dependency value names no dependency root and refuses with the honest spellings", async () =>
    inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "stdbool"', 'version = "0.1.0"', "", "[dependencies]", "std = true", ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /'std = true' names no dependency root/);
      assert.match(run.stderr, /spell the path or package the route resolves under, or drop the entry/);
    }));

  it("an undeclared std import refuses naming the declaration and install steps", async () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "rho.toml"), ['[package]', 'name = "quiet"', 'version = "0.1.0"', ""].join("\n"));
      writeFileSync(join(dir, "src", "main.rho"), ['import "std/arrays";', "", "fn main() -> i32 { 0 }", ""].join("\n"));
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /imports 'std\/arrays'/);
      assert.match(run.stderr, /the standard library is an ordinary package/);
      assert.match(run.stderr, /std = \{ package = "@play-rho\/std", version = "\^0\.1\.0" \}/);
      assert.match(run.stderr, /npm install @play-rho\/std/);
    }));

  it("an explicit path entry replaces the package: the route serves only what the vendored tree carries", async () =>
    inScratch(async (dir) => {
      // A vendored std copy with one unit; the program imports it through
      // the std route the manifest pinned.
      const vendored = join(dir, "vendor", "std");
      mkdirSync(vendored, { recursive: true });
      // The vendored route is a rho source package: its rho.toml opts it
      // into rho source consumption (the manifest-less shape refuses).
      writeFileSync(join(vendored, "rho.toml"), '[package]\nname = "std"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(
        join(vendored, "one.rho"),
        ["/// one — a vendored stand-in unit.", "pub fn answer() -> i32 {", "  41 + 1", "}", ""].join("\n"),
      );
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "vendored"', 'version = "0.1.0"', "", "[dependencies]", `std = "vendor/std"`, ""].join("\n"),
      );
      writeFileSync(
        join(dir, "src", "main.rho"),
        ['import "std/one";', "", "fn main() -> i32 {", "  println(\"${one.answer()}\");", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "42\n", run.stdout + run.stderr);
      // The std route serves only the vendored tree's units: a missing one
      // is the cannot-resolve diagnostic over the declared root.
      writeFileSync(
        join(dir, "src", "main.rho"),
        ['import "std/arrays";', "", "fn main() -> i32 { 0 }", ""].join("\n"),
      );
      const missing = rhoIn(dir, "run");
      assert.equal(missing.status, 1, missing.stdout + missing.stderr);
      assert.match(missing.stderr, /cannot resolve import 'std\/arrays'/, missing.stderr);
      assert.match(missing.stderr, /vendor\/std/, missing.stderr);
    }));

  it("a declared-but-uninstalled std names the install step the resolver spells", async () =>
    inScratch(async (dir) => {
      // The manifest declares the package; nothing sits under node_modules.
      writeFileSync(
        join(dir, "rho.toml"),
        [
          "[package]",
          'name = "uninstalled"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /dependency 'std'/);
      assert.match(run.stderr, /is not installed/);
      assert.match(run.stderr, /npm install @play-rho\/std/);
    }));

  it("a declared std's missing unit is the cannot-resolve diagnostic under the declared root", async () =>
    inScratch(async (dir) => {
      declareStdDependency(dir);
      writeFileSync(join(dir, "src", "main.rho"), ['import "std/ghost";', "", "fn main() -> i32 { 0 }", ""].join("\n"));
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /cannot resolve import 'std\/ghost'/);
      assert.match(run.stderr, /under dependency 'std'/);
    }));

  it("the snake_case runtime primitives refuse in user code: the method surface never widens", async () =>
    inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "nodeps"', 'version = "0.1.0"', ""].join("\n"),
      );
      writeFileSync(
        join(dir, "src", "main.rho"),
        [
          "fn main() -> i32 {",
          "  let a: Array[i32] = Array.new();",
          "  array_push(a, 1);",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /array_push/, run.stderr);
      assert.match(run.stderr, /'core\/raw' intrinsic module/, run.stderr);
    }));
});
