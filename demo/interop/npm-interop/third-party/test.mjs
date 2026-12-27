/**
 * The third leg of the npm-interop demo, pinned: a rho project consuming
 * a rho SOURCE npm package (`rho-demo-cipher`, two .rho modules) whose
 * packed tarball sits beside the consumer.
 *
 * The run is the real pipeline, every step a user takes:
 *
 * 1. `npm install` in the consumer lays the tarball's sources under
 *    node_modules (fresh node_modules every run — npm unpacks the
 *    tarball, nothing is pre-wired).
 * 2. `rho fmt --check` keeps the package's and the consumer's sources in
 *    formatted form.
 * 3. `rho run` compiles and runs the consumer through the REAL CLI: the
 *    rho.toml declares `rho-demo-cipher = { npm = "^1.0.0" }`, the CLI
 *    resolves the imports under the installed package, and every output
 *    line is pinned below — a wrong cipher or numeral fails the run.
 * 4. The refusal law: with node_modules gone, `rho run` fails with the
 *    install hint (the compiler never fetches; installing is npm's job).
 *
 * `rho` resolves through the package graph — an installed @play-rho/cli
 * first, the workspace build as the fallback — the same substitution
 * b32/build.mjs documents.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CONSUMER = join(HERE, "consumer");
const PKG = join(HERE, "pkg");
const TARBALL = join(HERE, "tarballs", "rho-demo-cipher-1.0.0.tgz");

function rhoCliBin() {
  try {
    const packageJson = fileURLToPath(import.meta.resolve("@play-rho/cli/package.json"));
    const manifest = JSON.parse(readFileSync(packageJson, "utf8"));
    const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.rho;
    if (typeof bin !== "string") throw new Error("@play-rho/cli has no rho bin");
    const resolved = fileURLToPath(new URL(bin, `file://${packageJson}`));
    if (existsSync(resolved)) return resolved;
  } catch {
    // Not installed here; the workspace fallback below applies.
  }
  const workspaceCli = fileURLToPath(
    new URL("../../../../packages/cli/dist/cli.js", import.meta.url),
  );
  if (!existsSync(workspaceCli)) {
    throw new Error(
      "no @play-rho/cli installed and no workspace CLI build found — run `pnpm build` in the repository root (it writes packages/cli/dist/cli.js)",
    );
  }
  return workspaceCli;
}

const RHO = rhoCliBin();

/** The pinned stdout — the report, one line per pinned fact. */
const PINNED = [
  "== rho-demo-cipher: a rho project importing an npm rho source package ==",
  'caesar.encode("attack at dawn", 3) = dwwdfn dw gdzq',
  "caesar.decode(that, 3) = attack at dawn",
  "caesar round trip = rho to the rescue",
  "roman.toRoman(2026) = MMXXVI",
  'roman.fromRoman("XLII") = 42',
  "fromRoman(toRoman(41)) = 41",
  "",
].join("\n");

const withNodeModules = (body) => {
  rmSync(join(CONSUMER, "node_modules"), { recursive: true, force: true });
  try {
    body();
  } finally {
    rmSync(join(CONSUMER, "node_modules"), { recursive: true, force: true });
  }
};

describe("the third-party leg: a rho npm source package", () => {
  it("the packed tarball exists beside the consumer and carries the two modules", () => {
    assert.ok(existsSync(TARBALL), `missing ${TARBALL}`);
    const listed = spawnSync("tar", ["-tzf", TARBALL], { encoding: "utf8" });
    assert.equal(listed.status, 0, listed.stderr);
    assert.ok(listed.stdout.includes("package/caesar.rho"));
    assert.ok(listed.stdout.includes("package/roman.rho"));
    // The dependency law: only a package whose root carries rho.toml
    // enters the rho source graph, so the manifest rides the tarball.
    assert.ok(listed.stdout.includes("package/rho.toml"));
  });

  it("npm install unpacks the tarball into the consumer's node_modules", () => {
    withNodeModules(() => {
      const install = spawnSync(
        "npm",
        ["install", "--no-audit", "--no-fund", "--loglevel=error"],
        { cwd: CONSUMER, encoding: "utf8" },
      );
      assert.equal(install.status, 0, `npm install failed: ${install.stderr}`);
      assert.ok(existsSync(join(CONSUMER, "node_modules", "rho-demo-cipher", "caesar.rho")));
      assert.ok(existsSync(join(CONSUMER, "node_modules", "rho-demo-cipher", "roman.rho")));
    });
  });

  it("the package's and the consumer's sources stay formatted", () => {
    const check = spawnSync(process.execPath, [RHO, "fmt", "--check", join(PKG, "."), join(CONSUMER, "src")], {
      encoding: "utf8",
    });
    assert.equal(check.status, 0, `rho fmt --check failed:\n${check.stdout}${check.stderr}`);
  });

  it("rho run compiles the consumer against the installed package, output pinned", () => {
    withNodeModules(() => {
      const install = spawnSync(
        "npm",
        ["install", "--no-audit", "--no-fund", "--loglevel=error"],
        { cwd: CONSUMER, encoding: "utf8" },
      );
      assert.equal(install.status, 0, install.stderr);
      const run = spawnSync(process.execPath, [RHO, "run"], { cwd: CONSUMER, encoding: "utf8" });
      assert.equal(run.status, 0, `rho run failed:\n${run.stderr}`);
      assert.equal(run.stdout, PINNED);
    });
  });

  it("with node_modules gone, rho run refuses naming the cure commands", () => {
    withNodeModules(() => {
      const run = spawnSync(process.execPath, [RHO, "run"], { cwd: CONSUMER, encoding: "utf8" });
      assert.equal(run.status, 1, "the missing install must fail the build");
      assert.match(run.stderr, /dependency 'rho-demo-cipher' \(\{ npm = "\^1\.0\.0" \}\) is not installed/);
      // The cure names `rho add` first (the landing's own command — it
      // declares the route and installs); the npm by-hand spelling rides
      // as the alternative, and the never-fetches law closes the line.
      assert.match(run.stderr, /run 'rho add rho-demo-cipher' to install it, or 'npm install rho-demo-cipher' by hand/);
      assert.match(run.stderr, /rho never fetches; installing is the package manager's job/);
    });
  });
});
