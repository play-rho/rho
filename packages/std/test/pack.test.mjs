/**
 * The @play-rho/std package's own proofs, run by `pnpm --filter @play-rho/std
 * test` (and by the workspace's `pnpm test` after a build, through `test:fast`):
 *
 * 1. The copy is fresh: the package root carries exactly the repo's
 *    `std/*.rho` set — same names, byte-identical contents. The repo's std/
 *    directory is the source of truth; the package is what npm ships, and a
 *    stale copy would publish yesterday's library under a new version.
 * 2. `npm pack --dry-run` carries exactly the payload the files list
 *    declares: the units, the manifest, the README, the license — nothing
 *    else, no dev leftovers.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = fileURLToPath(new URL("..", import.meta.url));
const REPO_STD = fileURLToPath(new URL("../../../std/", import.meta.url));
const PKG_STD = PKG; // the units ship at the package root (the npm layout law)

const repoUnits = readdirSync(REPO_STD).filter((n) => n.endsWith(".rho")).sort();

describe("the std package copy", () => {
  it("carries exactly the repo's std units, byte-identical", () => {
    let packaged;
    try {
      packaged = readdirSync(PKG_STD).filter((n) => n.endsWith(".rho")).sort();
    } catch {
      throw new Error(
        `packages/std carries no unit files — run \`pnpm build\` first (scripts/copy-std.mjs copies the units)`,
      );
    }
    assert.deepEqual(packaged, repoUnits, "the packaged unit set must equal the repo's");
    for (const unit of repoUnits) {
      assert.equal(
        readFileSync(join(PKG_STD, unit), "utf8"),
        readFileSync(join(REPO_STD, unit), "utf8"),
        `std/${unit} drifted from the repo's copy`,
      );
    }
  });
});

describe("npm pack --dry-run", () => {
  it("ships exactly the units, the manifest, the README and the license", () => {
    // npm touches its cache even for a dry run, so the cache lives under a
    // scratch dir of this test's own: a hermetic run never needs a writable
    // ~/.npm, which a sandboxed or locked-down machine refuses.
    const scratch = mkdtempSync(join(tmpdir(), "rho-stdpack-"));
    try {
      const packed = spawnSync("npm", ["pack", "--dry-run", "--json"], {
        cwd: PKG,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: join(scratch, "npm-cache") },
      });
      assert.equal(packed.status, 0, `npm pack --dry-run failed: ${packed.stderr}`);
      const [tarball] = JSON.parse(packed.stdout);
      const paths = tarball.files.map((f) => f.path).sort();
      const expected = [
        "package.json",
        "README.md",
        "LICENSE",
        ...repoUnits,
      ].sort();
      assert.deepEqual(paths, expected);
      assert.equal(tarball.name, "@play-rho/std");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
