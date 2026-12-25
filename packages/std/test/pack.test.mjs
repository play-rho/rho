/**
 * The @play-rho/std package's own proofs, run by `pnpm --filter @play-rho/std
 * test` (and by the workspace's `pnpm test` after a build, through `test:fast`):
 *
 * The source root is the one canonical std tree (`packages/std/src`, the root
 * `rho.toml` declares): there is no second copy to drift from, so the proof
 * here is the payload law — `npm pack --dry-run` carries exactly what the
 * files list declares: the authored rho.toml, the source tree, the README,
 * the license — nothing else, no dev leftovers.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = fileURLToPath(new URL("..", import.meta.url));
const PKG_SRC = join(PKG, "src"); // the source root rho.toml declares (the default)

/**
 * Every `.rho` file under `root`, root-relative and sorted: the flat units
 * plus each unit directory's tree — the `*.test.rho` drivers excluded (they
 * are roots `rho test` runs, never units an import merges).
 */
function shippedUnits(root) {
  const out = [];
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const key = `${prefix}${name}`;
      if (name.endsWith(".rho") && !name.endsWith(".test.rho")) {
        out.push(key);
      } else if (statSync(full).isDirectory()) {
        walk(full, `${key}/`);
      }
    }
  };
  walk(root, "");
  return out.sort();
}

describe("npm pack --dry-run", () => {
  it("ships exactly the manifest, the source root, the README and the license", () => {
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
      // The payload: the fixed four files, then the source root's whole
      // tree (the negation keeps a dev compile's .rho-cache out).
      const expectedPaths = [
        "package.json",
        "README.md",
        "LICENSE",
        "rho.toml",
        ...shippedUnits(PKG_SRC).map((unit) => `src/${unit}`),
      ].sort();
      assert.deepEqual(paths, expectedPaths);
      assert.ok(existsSync(join(PKG, "rho.toml")), "the authored manifest exists beside the sources");
      assert.equal(tarball.name, "@play-rho/std");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
