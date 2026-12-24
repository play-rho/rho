/**
 * Coverage gaps closed (each case names its hole and class):
 * - `rho test --wasmtime` on a test module without a `main`: the export-list
 *   check that keeps both engines' verdicts identical (positive path of the
 *   wasmtime branch) — class (a);
 * - `rho run --wasmtime` on a clock-reading module: the clean refusal naming
 *   the `rho_clock` pair wasmtime cannot link (negative path) — class (b);
 * - `rho build --lib` on a clean project: the artifact set with its
 *   package.json skeleton (positive) — class (a);
 * - `rho build --lib` with a `[web.views]` key naming no export: the glue
 *   config refusal (negative) — class (b);
 * - `rho doc --out` into an unwritable path: the write-failure refusal
 *   (negative) — class (b);
 * - `rho doc` over a generic declaration with trait bounds: the bounds ride
 *   the printed signature (positive) — class (a).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-cli-gaps-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("wasmtime engine gaps", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () => {
  it("rho test --wasmtime on a module without main reports the missing export (hole: export-list check; class a)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "lib.test.rho"), "pub fn two() -> i32 { return 2; }\n");
      const result = rhoIn(dir, "test", "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ lib\.test\.rho/);
      assert.match(result.stdout, /does not define a 'main' function/);
    }));

  it("rho run --wasmtime on a clock module refuses with the pair named (hole: refusal; class b)", () =>
    inScratch((dir) => {
      const file = join(dir, "clock.rho");
      writeFileSync(
        file,
        'extern "rho_clock" fn monotonicMs() -> f64;\nfn main() -> i32 { let t = monotonicMs(); return 0; }\n',
      );
      const result = rhoIn(dir, "run", file, "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /rho_clock\.monotonicMs/);
      assert.match(result.stderr, /cannot link host functions/);
      assert.match(result.stderr, /drop --wasmtime/);
    }));
});

describe("rho build --lib: the artifact set and its config refusal", () => {
  it("a clean project writes the wasm, glue, declarations and package document (hole: package write; class a)", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "probe"\nversion = "0.1.0"\n');
      writeFileSync(join(dir, "src", "main.rho"), "pub fn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 { return 0; }\n");
      const result = rhoIn(dir, "build", "--lib", "--out", "out");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /wrote out[/\\]probe\.wasm/);
      assert.match(result.stdout, /standalone glue, 1 export/);
      assert.ok(existsSync(join(dir, "out", "package.json")), "the publishable package document exists");
      const manifest = JSON.parse(readFileSync(join(dir, "out", "package.json"), "utf8"));
      assert.equal(manifest.name, "probe");
      assert.ok(manifest.exports !== undefined, "the package document carries the exports map");
    }));

  it("a [web.views] key naming no export refuses before anything is written (hole: GlueConfigError; class b)", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "src"));
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "probe"\nversion = "0.1.0"\n\n[web.views]\nnope = true\n',
      );
      writeFileSync(join(dir, "src", "main.rho"), "pub fn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 { return 0; }\n");
      const result = rhoIn(dir, "build", "--lib", "--out", "out");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /web\.views\.nope: no exported function 'nope' in this module/);
      assert.equal(existsSync(join(dir, "out")), false, "nothing was written");
    }));
});

describe("rho doc refusals and bounds", () => {
  it("an unwritable --out target refuses with the write error (hole: write failure; class b)", () =>
    inScratch((dir) => {
      const file = join(dir, "doc.rho");
      writeFileSync(file, "fn main() -> i32 { return 0; }\n");
      // The parent of the target is a regular file, so mkdir/write must fail.
      const blocker = join(dir, "blocker");
      writeFileSync(blocker, "not a directory\n");
      const result = rho("doc", file, "--out", join(blocker, "child.md"));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /failed to write/);
    }));

  it("trait bounds ride the printed signature (hole: bounds printing; class a)", () =>
    inScratch((dir) => {
      const file = join(dir, "bounded.rho");
      writeFileSync(
        file,
        [
          "trait Show {",
          "  fn show(self) -> string;",
          "}",
          "",
          "struct Num { n: i32 }",
          "",
          "impl Show for Num {",
          '  fn show(self) -> string { return "n"; }',
          "}",
          "",
          "pub fn describe[T: Show](x: T) -> string { return x.show(); }",
          "",
          "fn main() -> i32 { return 0; }",
          "",
        ].join("\n"),
      );
      const result = rho("doc", file);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /pub fn describe\[T: Show\]\(x: T\) -> string/);
    }));
});
