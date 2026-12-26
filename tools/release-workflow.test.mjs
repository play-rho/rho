/**
 * The release workflow's lockstep: `.github/workflows/release.yml` must
 * carry the same release law the tests pin — one package catalog, one
 * version-locked manifest set, one dist-tag rule — and must run the FULL
 * release gate on a tag, not a subset.
 *
 * The workflow is the publish path's mechanized form. It carries no copy of
 * the package list: the publish and pack steps run
 * `tools/publish-packages.mjs`, which reads `tools/public-packages.mjs`'s
 * PUBLIC — the same list `tools/publish.test.mjs` packs and audits — and
 * this file pins that delegation. If the workflow grew its own list (or
 * lost the script), a release could ship a subset of the public packages or
 * drift from the catalog; this file is the pin, before any tag.
 *
 * Pinned here:
 * - the publish and pack steps both go through the publish driver, whose
 *   only package source is the catalog (and which carries no list of its
 *   own beyond PUBLIC);
 * - the publish shards are bounded jobs with timeouts, and the driver's
 *   resumable skip (npm view per package) is what makes a re-run safe;
 * - the dist-tag law — a prerelease version publishes under `alpha`, never
 *   `latest` — is implemented in the driver and documented at the publish
 *   step that runs it;
 * - the version verification covers every version-locked manifest
 *   (`tools/versions.test.mjs`) against the tag, with the compiler's leaf
 *   VERSION module as the source of truth;
 * - a tag build runs `node tools/release-gate.mjs` — the full gate of
 *   docs/release-gates.md, not only the fast suite;
 * - the release is followed by the registry install/import smoke
 *   (`tools/registry-install-smoke.mjs`);
 * - the VSIX is packaged with the pinned `@vscode/vsce` (never a floating
 *   npx) and proven by the clean-profile install/activation smoke;
 * - the GitHub Release notes name every published package, and the
 *   workflow header's checklist does too.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRIVATE, PUBLIC, npmName } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOW = join(ROOT, ".github", "workflows", "release.yml");
const DRIVER = join(ROOT, "tools", "publish-packages.mjs");
const SMOKE = join(ROOT, "tools", "registry-install-smoke.mjs");
const VERSIONS_TEST = join(ROOT, "tools", "versions.test.mjs");

const workflowText = () => readFileSync(WORKFLOW, "utf8");
const driverText = () => readFileSync(DRIVER, "utf8");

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

describe("release workflow: the publish path matches the package catalogs", () => {
  it("the workflow file exists", () => {
    assert.ok(existsSync(WORKFLOW), ".github/workflows/release.yml must exist");
  });

  it("the publish driver exists and reads its packages from the catalog", () => {
    assert.ok(existsSync(DRIVER), "tools/publish-packages.mjs must exist");
    const driver = driverText();
    assert.match(
      driver,
      /import \{[^}]*PUBLIC[^}]*\} from "\.\/public-packages\.mjs";/,
      "the driver's only package list is tools/public-packages.mjs's PUBLIC",
    );
    assert.match(driver, /npmName/, "the driver resolves npm identities through the catalog");
    // The driver carries no copy of the catalog: its only package literals
    // are the catalog's import. A private package (never published) must
    // not sneak into a publish list anywhere in the driver.
    for (const name of PRIVATE.map(npmName)) {
      assert.ok(!driver.includes(`"${name}"`), `the driver must not carry the private package ${name}`);
    }
  });

  it("the publish steps delegate to the driver, not to an inline filter list", () => {
    const flat = workflowText().replaceAll("\\\n", " ");
    const publish = flat.match(/node tools\/publish-packages\.mjs[^\n]*/g) ?? [];
    assert.ok(
      publish.some((line) => /--shard \$\{\{ matrix\.shard \}\} --shards 3/.test(line)),
      "the publish step must run the driver sharded",
    );
    assert.ok(
      publish.some((line) => /--pack-only --pack-destination/.test(line)),
      "the pack step must run the driver's pack-only mode",
    );
    // No inline pnpm publish/pack filter list may come back: the catalog is
    // the one list, and a workflow-carried copy is the drift this file
    // exists to prevent.
    assert.doesNotMatch(flat, /pnpm --filter @[a-z0-9-]+\/[a-z0-9-]+ publish/, "no inline publish filter list");
    assert.doesNotMatch(flat, /pnpm --filter @[a-z0-9-]+\/[a-z0-9-]+ pack/, "no inline pack filter list");
  });

  it("the publish jobs are bounded, and the resumable skip is the driver's", () => {
    const text = workflowText();
    const publish = text.match(/  publish:\n(?:.*\n)*?  [a-z]/)?.[0] ?? "";
    assert.match(publish, /timeout-minutes: \d+/, "each publish shard must carry a timeout");
    assert.match(publish, /matrix:\n\s+shard: \[1, 2, 3\]/, "the publish runs as bounded shards");
    assert.match(driverText(), /already on the registry/, "the driver skips versions the registry already has");
    assert.match(driverText(), /npm/, "the driver's skip probe is npm view");
  });

  it("the dist-tag law is implemented in the driver and documented at the publish step", () => {
    const driver = driverText();
    // The implementation: a prerelease version (the hyphen) derives
    // --tag alpha; a plain version keeps npm's default latest.
    assert.match(driver, /includes\("-"\)/, "the driver derives the dist-tag from the version");
    assert.match(driver, /--tag/, "the driver passes the dist-tag to pnpm publish");
    assert.match(driver, /alpha/, "the prerelease dist-tag is alpha");
    // The law's wording — a prerelease never becomes latest — rides the
    // publish step that runs the driver (the comment's line breaks are
    // YAML noise).
    const step = workflowText();
    assert.match(step, /a\s+prerelease never becomes a consumer's/);
    assert.match(step, /default install/);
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
});

describe("release workflow: a tag runs the full gate and proves its artifacts", () => {
  it("a tag build runs the full release gate, not only the fast suite", () => {
    const text = workflowText();
    assert.match(text, /node tools\/release-gate\.mjs/, "the gate job must run tools/release-gate.mjs");
    assert.match(
      text,
      /fetch-depth: 0/,
      "the gate job needs full history — the freeze gate reads the changelog's git history",
    );
  });

  it("CI installs the pinned wasm toolchain so the engine legs execute", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    for (const workflow of [workflowText(), ci]) {
      for (const tool of ["wasmtime", "wasm-tools", "binaryen"]) {
        assert.match(
          workflow,
          new RegExp(`releases/download/[^\\s]*${tool.replace("-", ".")}[^\\s]*`),
          `${tool} must be a pinned release download`,
        );
      }
      assert.match(workflow, /sha256sum -c/, "the downloads verify against pinned digests");
      // No floating installation forms: no apt package, no latest tag, no
      // cargo/source build.
      assert.doesNotMatch(workflow, /apt-get install[^"]*wasm/, "the toolchain is not an apt float");
      assert.doesNotMatch(workflow, /releases\/latest\//, "no floating latest tag");
    }
  });

  it("the release is followed by the registry install/import smoke", () => {
    const text = workflowText();
    assert.match(text, /node tools\/registry-install-smoke\.mjs --all/, "the smoke runs for every public package");
    assert.ok(existsSync(SMOKE), "tools/registry-install-smoke.mjs must exist");
    const smoke = readFileSync(SMOKE, "utf8");
    assert.match(
      smoke,
      /import \{[^}]*PUBLIC[^}]*\} from "\.\/public-packages\.mjs";/,
      "the smoke reads the same catalog",
    );
    // The pre-publication shape is a named skip; an unreadable registry is
    // never one.
    assert.match(smoke, /not on the registry yet/, "the smoke's skip names its reason");
    assert.match(smoke, /code E404|E404/, "the smoke distinguishes a genuine miss from an unreadable registry");
  });

  it("the VSIX is packaged with the pinned vsce and proven by a clean-profile activation", () => {
    const text = workflowText();
    assert.match(text, /pnpm --filter rho package:vsix/, "the packaging runs the package's pinned-vsce script");
    assert.match(text, /pnpm --filter rho smoke:vsix/, "the clean-profile install/activation smoke runs on the artifact");
    assert.doesNotMatch(
      text,
      /npx --yes @vscode\/vsce/,
      "the floating npx vsce is gone — the version is pinned in packages/vscode/package.json",
    );
    const manifest = JSON.parse(readFileSync(join(ROOT, "packages", "vscode", "package.json"), "utf8"));
    const vsce = manifest.devDependencies["@vscode/vsce"];
    assert.ok(/^\d+\.\d+\.\d+$/.test(vsce), `the vsce devDependency must be an exact pin (got ${vsce})`);
    // The hole this closes: a VSIX that needs a module the archive does not
    // carry. The manifest must declare no runtime dependencies, and the
    // build must bundle (the esbuild step the fast suite audits).
    assert.equal(
      manifest.dependencies,
      undefined,
      "the extension declares no runtime dependencies — its client rides inside the bundle",
    );
    assert.match(manifest.scripts.build, /bundle-extension\.mjs/, "the build ends in the esbuild bundle");
  });

  it("the GitHub Release notes name every published package", () => {
    const notes = /--notes "([^"]+)"/.exec(workflowText())?.[1] ?? "";
    for (const pkg of PUBLIC) {
      const name = npmName(pkg);
      assert.ok(notes.includes(name), `the release notes must name ${name}`);
    }
  });

  it("the workflow header's checklist names the same twenty-five packages", () => {
    const text = workflowText();
    const header = text.slice(0, text.indexOf("name: Release"));
    for (const pkg of PUBLIC) {
      assert.ok(
        header.includes(npmName(pkg)) || header.includes(`packages/${pkg}/`),
        `the checklist header must name ${npmName(pkg)}`,
      );
    }
    assert.match(header, /twenty-five/, "the header states the twenty-five-package publish");
  });

  it("only this repository publishes", () => {
    const text = workflowText();
    const gated = text.match(/if: github\.repository == 'play-rho\/rho'/g) ?? [];
    assert.ok(gated.length >= 3, "every publish-side job (publish, install-smoke, release) is repository-gated");
  });
});
