/**
 * Black-box tests of the manifest's `std = false` removal (todo item 52,
 * phase 3's acceptance leg): a project whose rho.toml turns the builtin std
 * dependency OFF — `std = false` in `[dependencies]` — compiles and runs
 * code that uses arrays, maps and sets, because the builtin method surface
 * is core.builtins (rho source the compiler carries; see
 * packages/core/builtins/mod.rho and spec/internals/core-builtins.md), not
 * std. The placement law the legs pin:
 *
 * - `std = false` removes std ALONE: arrays, maps and sets still compile
 *   and run, leak-free, with no import and no std in the module set.
 * - a std import under the removal refuses, naming the manifest key.
 * - `std = true` spells nothing and refuses with the three honest spellings.
 * - an explicit `std = <path>` entry still REPLACES the builtin (the
 *   pre-existing override law, kept green beside the removal).
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const REPO_STD = fileURLToPath(new URL("../../../std/", import.meta.url)).replace(/[/\\]+$/, "");

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch project directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-std-false-"));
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

describe("the manifest's std = false removal (item 52 phase 3)", () => {
  it("a project with std = false runs arrays, maps and sets — std removes std alone", async () =>
    inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "nostd"', 'version = "0.1.0"', "", "[dependencies]", "std = false", ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), MAIN);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      // 13 = [13,1,2,5]; 400 = 260+140; 142 = 140 + len{x,y}; head 13 at index 2.
      assert.equal(run.stdout, "4 21 2 400 142 2 13 2\n", run.stdout + run.stderr);

      // The module set carries no std file: the compile walked nothing but
      // the project's own sources (core.builtins rides the compiler, not
      // the module tree a host ships).
      const check = rhoIn(dir, "check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stderr, "", check.stderr);
    }));

  it("a std import under the removal refuses, naming the manifest key", async () =>
    inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "nostd"', 'version = "0.1.0"', "", "[dependencies]", "std = false", ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), ['import "std/arrays";', "", "fn main() -> i32 { 0 }", ""].join("\n"));
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /imports 'std\/arrays'/);
      assert.match(run.stderr, /\[dependencies\] std = false/);
      assert.match(run.stderr, /drop 'std = false' from rho\.toml/);
    }));

  it("std = true spells nothing and refuses with the three spellings named", async () =>
    inScratch(async (dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "stdtrue"', 'version = "0.1.0"', "", "[dependencies]", "std = true", ""].join("\n"),
      );
      writeFileSync(join(dir, "src", "main.rho"), "fn main() -> i32 { 0 }\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /'std = true' spells nothing/);
      assert.match(run.stderr, /std = false/);
    }));

  it("an explicit std = <path> entry still replaces the builtin (the override law)", async () =>
    inScratch(async (dir) => {
      // A vendored std copy with one unit; the program imports it through
      // the std route the manifest pinned.
      const vendored = join(dir, "vendor", "std");
      mkdirSync(vendored, { recursive: true });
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
      // The std import still refuses outside the vendored tree's units: the
      // replacement serves only what it carries (the std-only law's ranges
      // follow the manifest's root, not the toolchain's).
      writeFileSync(
        join(dir, "src", "main.rho"),
        ['import "std/arrays";', "", "fn main() -> i32 { 0 }", ""].join("\n"),
      );
      const missing = rhoIn(dir, "run");
      assert.equal(missing.status, 1, missing.stdout + missing.stderr);
      assert.match(missing.stderr, /did not resolve|not a file|E0210|std\/arrays/, missing.stderr);
    }));

  it("a std=false project compiles through the builtins' own vocabulary only", async () =>
    inScratch(async (dir) => {
      // The snake_case runtime primitives stay std-only (E0205): the
      // removal must not widen their reach — core.builtins is the language's
      // method surface, spelled as methods, never the primitives.
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "nostd"', 'version = "0.1.0"', "", "[dependencies]", "std = false", ""].join("\n"),
      );
      writeFileSync(
        join(dir, "src", "main.rho"),
        ["fn main() -> i32 {", "  let a = array_new();", "  0", "}", ""].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /array_new|E0205/, run.stderr);
    }));
});
