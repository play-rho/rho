/**
 * The registry install/import smoke's own pins: the plan covers the catalog,
 * the tarball rehearsal installs and imports a packed public package for
 * real, the pre-publication skip is a NAME, and an unreadable registry
 * fails loudly instead of masquerading as pre-publication.
 *
 * `tools/registry-install-smoke.mjs` is the post-publish leg of the release
 * workflow; this file keeps its two behaviors honest without a real
 * registry:
 *
 * - `--list` names exactly tools/public-packages.mjs's PUBLIC;
 * - `--tarballs` (the dry-run publish output's shape) packs a dependency-free
 *   public package, installs the tarball into a fresh temp consumer and
 *   imports the installed copy — the full consumer path, offline;
 * - `--registry` against a loopback server that answers 404 skips BY NAME
 *   (the shape of every run before the first publication) and exits 0;
 * - `--registry` against a closed port — a registry that cannot answer —
 *   fails the package loudly: a broken registry is never read as "not
 *   published yet".
 *
 * The legs spawn npm/pnpm, so they ride the load gate like the other
 * spawn-heavy files: on a saturated machine they skip with a named line.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "./load-gate.mjs";
import { PUBLIC, npmName } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SMOKE = join(ROOT, "tools", "registry-install-smoke.mjs");

/**
 * Run the smoke to completion asynchronously. The loopback-registry leg
 * hosts its registry in THIS process — a synchronous spawn here would
 * freeze the event loop and deadlock the server against the very client it
 * serves — so every leg that waits on a live server spawns with `spawn`.
 */
function runSmoke(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SMOKE, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

// The load gate (tools/load-gate.mjs): the npm/pnpm spawn legs skip with a
// named line on a saturated machine instead of piling onto the runner that
// dies there. A named skip is a pass; the gate reruns quiet.
const loadSkip = loadGateSkip();

describe("the registry install/import smoke", () => {
  it("plans exactly the public catalog", () => {
    const run = spawnSync(process.execPath, [SMOKE, "--list"], { encoding: "utf8" });
    assert.equal(run.status, 0, `--list failed:\n${run.stderr}`);
    const names = run.stdout
      .split("\n")
      .filter((line) => line.startsWith("@"))
      .map((line) => line.trim());
    assert.deepEqual(names, PUBLIC.map(npmName), "the plan must be PUBLIC, in order");
  });

  it("the tarball rehearsal installs and imports a packed public package", { skip: loadSkip }, () => {
    const work = mkdtempSync(join(tmpdir(), "rho-registry-smoke-test-"));
    try {
      // Pack a dependency-free public package — the pack itself exercises
      // the per-package prepack hook the publish path relies on.
      const packed = spawnSync("pnpm", ["--filter", "@play-rho/compiler", "pack", "--pack-destination", work], {
        cwd: ROOT,
        encoding: "utf8",
      });
      assert.equal(packed.status, 0, `pnpm pack failed:\n${packed.stderr || packed.stdout}`);
      const tarballs = readdirSync(work).filter((name) => name.endsWith(".tgz"));
      assert.deepEqual(tarballs, ["play-rho-compiler-0.1.0.tgz"], "the pack must write the scoped tarball");

      const run = spawnSync(process.execPath, [SMOKE, "--tarballs", work, "--only", "@play-rho/compiler"], {
        encoding: "utf8",
      });
      assert.equal(run.status, 0, `the smoke failed against the packed tarball:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /OK\s+@play-rho\/compiler 0\.1\.0 — imported/, "the smoke must import the installed copy");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("a registry without the version skips by name, never fails", { skip: loadSkip }, async () => {
    // A verdaccio-shaped local registry that has nothing: every GET 404s.
    // This is the pre-publication world the workflow documents.
    const server = createServer((req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found", reason: "no such package available" }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const registry = `http://127.0.0.1:${server.address().port}`;
    try {
      const run = await runSmoke(["--registry", registry, "--only", "@play-rho/runtime"]);
      assert.equal(run.status, 0, `an absent version must skip, not fail:\n${run.stdout}\n${run.stderr}`);
      assert.match(
        run.stdout,
        /SKIP\s+@play-rho\/runtime 0\.1\.0 — not on the registry yet/,
        "the skip must name the package and its reason",
      );
    } finally {
      server.close();
    }
  });

  it("a registry that cannot answer fails loudly, never reads as pre-publication", { skip: loadSkip }, () => {
    // Port 1 on loopback is closed: npm view cannot get an answer at all.
    const run = spawnSync(process.execPath, [SMOKE, "--registry", "http://127.0.0.1:1", "--only", "@play-rho/runtime"], {
      encoding: "utf8",
    });
    assert.notEqual(run.status, 0, "an unreachable registry must fail the run");
    assert.match(
      run.stdout,
      /FAIL\s+@play-rho\/runtime 0\.1\.0 — the registry state could not be read/,
      "the failure must name the unreadable registry",
    );
    assert.doesNotMatch(run.stdout, /SKIP/, "an unreadable registry must never produce the pre-publication skip");
  });
});
