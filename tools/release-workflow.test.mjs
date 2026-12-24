/**
 * The release workflow's lockstep: `.github/workflows/release.yml` must
 * name exactly the package catalogs the tests pin — the publish and pack
 * lists equal the public package list (`tools/public-packages.mjs`, the
 * list `tools/publish.test.mjs` packs and audits), and the version
 * verification covers every version-locked manifest (`tools/versions.test.mjs`).
 *
 * The workflow is the publish path's mechanized form; if its lists drift
 * from the catalogs, a release ships a subset of the public packages (a
 * consumer of the missing one cannot install its declared dependencies) or
 * verifies a stale file as the version source. This file is the pin: a
 * package added to the catalog but not the workflow — or the other way
 * round — fails here, before any tag.
 *
 * The workflow's own release-checklist header (steps 3 and 5) names the
 * same sets; the dist-tag law — a prerelease version publishes under
 * `alpha`, never `latest` — is documented as a comment at the publish step
 * that implements it, and this test keeps that documentation beside the
 * code.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRIVATE, PUBLIC } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOW = join(ROOT, ".github", "workflows", "release.yml");
const VERSIONS_TEST = join(ROOT, "tools", "versions.test.mjs");

const workflowText = () => readFileSync(WORKFLOW, "utf8");

/** The version-locked manifest set, parsed from tools/versions.test.mjs. */
function versionLockedPackages() {
  const source = readFileSync(VERSIONS_TEST, "utf8");
  const match = /const PACKAGES = \[([^\]]+)\];/.exec(source);
  assert.ok(match, "tools/versions.test.mjs must define the PACKAGES list");
  return match[1]
    .split(",")
    .map((s) => s.trim().replaceAll('"', ""))
    .filter((s) => s.length > 0);
}

/** The `pnpm --filter ... <verb>` filter list for one step, line continuations flattened. */
function stepFilters(verb) {
  const flat = workflowText().replaceAll("\\\n", " ");
  const match = new RegExp(`pnpm((?:\\s+--filter\\s+[@a-z0-9/-]+)+)\\s+${verb} `).exec(flat);
  assert.ok(match, `the workflow must carry a 'pnpm --filter ... ${verb}' step`);
  return [...match[1].matchAll(/--filter (@play-rho\/[a-z0-9-]+)/g)].map((m) => m[1]);
}

describe("release workflow: the lists match the package catalogs", () => {
  it("the workflow file exists", () => {
    assert.ok(existsSync(WORKFLOW), ".github/workflows/release.yml must exist");
  });

  it("the publish list equals the public package list", () => {
    assert.deepEqual(
      stepFilters("publish"),
      PUBLIC.map((pkg) => `@play-rho/${pkg}`),
      "the workflow's publish --filter list must be exactly tools/public-packages.mjs's PUBLIC, in order",
    );
  });

  it("the pack list equals the public package list", () => {
    assert.deepEqual(
      stepFilters("pack"),
      PUBLIC.map((pkg) => `@play-rho/${pkg}`),
      "the workflow's pack --filter list must be exactly tools/public-packages.mjs's PUBLIC, in order",
    );
  });

  it("no private package appears in a publish or pack list", () => {
    const privateNames = PRIVATE.map((pkg) => `@play-rho/${pkg}`);
    for (const verb of ["publish", "pack"]) {
      for (const name of stepFilters(verb)) {
        assert.ok(!privateNames.includes(name), `${verb} list carries the private package ${name}`);
      }
    }
  });

  it("the version verification covers every version-locked manifest", () => {
    const step = workflowText();
    const match = /for \(const pkg of \[([^\]]+)\]\)/.exec(step);
    assert.ok(match, "the workflow's verify step must loop over a package list");
    const verified = match[1]
      .split(",")
      .map((s) => s.trim().replaceAll('"', ""))
      .filter((s) => s.length > 0);
    assert.deepEqual(
      verified,
      versionLockedPackages(),
      "the verify step's list must be exactly tools/versions.test.mjs's version-locked PACKAGES",
    );
    // Every public package is version-verified against the tag before
    // anything publishes — the list being a superset (the private
    // version-locked manifests) is the pinned shape, not an accident.
    for (const pkg of PUBLIC) {
      assert.ok(verified.includes(pkg), `the verify step must cover the public package ${pkg}`);
    }
  });

  it("the version source is the compiler's leaf version module", () => {
    const match = /readFileSync\("([^"]+)", "utf8"\)/.exec(workflowText());
    assert.ok(match, "the verify step must read the compiler's VERSION source");
    assert.equal(
      match[1],
      "packages/compiler/src/version.ts",
      "the VERSION source path moved — the leaf module is the single source of truth",
    );
    const source = readFileSync(join(ROOT, match[1]), "utf8");
    assert.match(source, /^export const VERSION = "\d+\.\d+\.\d+";$/m, "the file exports VERSION");
  });

  it("the dist-tag law is documented where the publish step implements it", () => {
    const step = workflowText();
    // The implementation: a prerelease version (the hyphen) derives
    // --tag alpha; a plain version keeps npm's default latest.
    assert.match(step, /case "\$TAG" in/, "the publish step derives the dist-tag from the version");
    assert.match(step, /--tag alpha/, "the prerelease dist-tag is alpha");
    // The law's wording — a prerelease never becomes latest — rides the
    // step that implements it (the comment's line breaks are YAML noise).
    assert.match(step, /a\s+prerelease never becomes a consumer's/);
    assert.match(step, /default install/);
  });

  it("the GitHub Release notes name every published package", () => {
    const notes = /--notes "([^"]+)"/.exec(workflowText())?.[1] ?? "";
    for (const pkg of PUBLIC) {
      assert.ok(notes.includes(`@play-rho/${pkg}`), `the release notes must name @play-rho/${pkg}`);
    }
  });

  it("the workflow header's checklist names the same eleven packages", () => {
    const header = workflowText().slice(0, workflowText().indexOf("name: Release"));
    for (const pkg of PUBLIC) {
      assert.ok(
        header.includes(`@play-rho/${pkg}`) || header.includes(`packages/${pkg}/`),
        `the checklist header must name @play-rho/${pkg}`,
      );
    }
    assert.match(header, /eleven public npm/, "the header states the eleven-package publish");
  });
});
