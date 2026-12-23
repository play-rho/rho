/**
 * Black-box tests of `rho doc --capabilities`: the capability list the CLI
 * emits as markdown. Each run starts the built CLI as a new process,
 * exactly the way a user does. The laws pinned here: one row per unit (a
 * file names one, a directory names every `.rho` stem directly under it in
 * sorted order), `pure` spelled for the empty set, the stated
 * `#[requires]`/`#![requires]` tiers and the built-in `rho_*` host groups
 * named in the canonical vocabulary, the `simd` tier inferred from the
 * body's own SIMD calls and `V128` types, a cfg'd-out shape not
 * subtracting from the maximal reading, parse errors refusing like the API
 * doc mode's, and `--builtins` + `--capabilities` refusing together.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-caps-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("rho doc --capabilities", () => {
  it("a pure file reads pure; an extern names its host group; a SIMD body infers the tier", async () => {
    await inScratch((dir) => {
      const basics = join(dir, "basics.rho");
      writeFileSync(basics, "pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n");
      const r = rho("doc", basics, "--capabilities");
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^\| basics \| pure \|$/m);

      const clock = join(dir, "clocky.rho");
      writeFileSync(
        clock,
        'extern "rho_clock" fn monotonicMs() -> f64;\n\npub fn now() -> f64 {\n  monotonicMs()\n}\n',
      );
      const r2 = rho("doc", clock, "--capabilities");
      assert.equal(r2.status, 0, r2.stderr);
      assert.match(r2.stdout, /^\| clocky \| `rho_clock` \|$/m);

      const simd = join(dir, "simdy.rho");
      writeFileSync(
        simd,
        "pub fn lane(v: f32) -> f32 {\n  let x = v.f32x4Splat();\n  x.f32x4ExtractLane(0)\n}\n",
      );
      const r3 = rho("doc", simd, "--capabilities");
      assert.equal(r3.status, 0, r3.stderr);
      assert.match(r3.stdout, /^\| simdy \| `simd` \|$/m);
    });
  });

  it("a stated #[requires] names its tier; a cfg'd-out shape does not subtract", async () => {
    await inScratch((dir) => {
      const stated = join(dir, "stated.rho");
      writeFileSync(
        stated,
        "#![requires(threads)]\n\n#[requires(memory64)]\npub fn wide() -> i32 {\n  1\n}\n",
      );
      const r = rho("doc", stated, "--capabilities");
      assert.equal(r.status, 0, r.stderr);
      // The stated tiers ride the row, in the canonical tier order.
      const row = r.stdout.split("\n").find((line) => line.startsWith("| stated |"));
      assert.ok(row, r.stdout);
      assert.match(row, /`threads`, `memory64`/);
      // The maximal source reading: a cfg'd-out baseline arm does not make
      // the unit read pure while the accelerated arm is spelled.
      const both = join(dir, "both.rho");
      writeFileSync(
        both,
        "#[cfg(simd)]\npub fn fast() -> i32 {\n  1f32.f32x4Splat().f32x4ExtractLane(0)\n}\n\n#[cfg(not(simd))]\npub fn fast() -> i32 {\n  1\n}\n",
      );
      const r2 = rho("doc", both, "--capabilities");
      assert.equal(r2.status, 0, r2.stderr);
      assert.match(r2.stdout, /^\| both \| `simd` \|$/m);
    });
  });

  it("a directory lists every stem under it, sorted; a project lists its src", async () => {
    await inScratch((dir) => {
      const tree = join(dir, "units");
      mkdirSync(tree);
      writeFileSync(join(tree, "beta.rho"), "pub fn b() -> i32 {\n  2\n}\n");
      writeFileSync(join(tree, "alpha.rho"), 'extern "rho_log" fn logWriteHost(level: i32, msg: string);\n\npub fn a() -> i32 {\n  1\n}\n');
      const r = rho("doc", tree, "--capabilities");
      assert.equal(r.status, 0, r.stderr);
      const rows = r.stdout.split("\n").filter((line) => /^\| [a-z]/.test(line));
      assert.deepEqual(
        rows.map((row) => row.slice(2, row.indexOf(" |", 2))),
        ["alpha", "beta"],
        "sorted stems, one row each",
      );
      assert.match(rows[0], /`rho_log`/);

      // A manifest project lists its src/ directory's units.
      const project = join(dir, "proj");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\n');
      writeFileSync(join(project, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      writeFileSync(join(project, "src", "lib.rho"), "pub fn f() -> i32 {\n  7\n}\n");
      const r2 = rho("doc", project, "--capabilities");
      assert.equal(r2.status, 0, r2.stderr);
      const rows2 = r2.stdout.split("\n").filter((line) => /^\| [a-z]/.test(line));
      assert.deepEqual(
        rows2.map((row) => row.slice(2, row.indexOf(" |", 2))),
        ["lib", "main"],
      );
    });
  });

  it("a parse error refuses like the API doc mode; --builtins and --capabilities refuse together", async () => {
    await inScratch((dir) => {
      const broken = join(dir, "broken.rho");
      writeFileSync(broken, "pub fn f( -> i32 {\n  1\n}\n");
      const r = rho("doc", broken, "--capabilities");
      assert.equal(r.status, 1);
      assert.match(r.stderr, /E0100/);

      const both = rho("doc", "--builtins", "--capabilities");
      assert.equal(both.status, 2);
      assert.match(both.stderr, /name different documents/);

      // --builtins alone still works beside the new flag.
      const builtins = rho("doc", "--builtins");
      assert.equal(builtins.status, 0, builtins.stderr);
    });
  });

  it("two runs over the same input are byte-identical", async () => {
    await inScratch((dir) => {
      const unit = join(dir, "u.rho");
      writeFileSync(unit, "#[requires(simd)]\npub fn f() -> i32 {\n  1\n}\n");
      const first = rho("doc", unit, "--capabilities").stdout;
      const second = rho("doc", unit, "--capabilities").stdout;
      assert.equal(first, second);
      assert.ok(first.length > 0);
    });
  });
});
