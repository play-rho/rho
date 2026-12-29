/**
 * The workspace-links law: every npm identity the repo's own projects
 * declare resolves — from that project's own directory, through the same
 * nearest-`node_modules/<name>` walk the CLI's manifest resolution takes
 * (packages/resolver/src/resolve.ts, Node's own law) — to THIS checkout's
 * own sources, and the links under this checkout's node_modules answer to
 * this checkout's packages, never to a sibling checkout's install.
 *
 * The class this pins closed was met live: a worktree installed before
 * @rho-libs/ndarray landed ran `rho test tests/ndarray`, and the walk
 * stepped over the worktree's own node_modules — the root package.json
 * names only eleven of the libraries (kernels, ndarray and tensors ride
 * the legs' ensureStdInstall calls, so `pnpm install` hoists none of the
 * three) — answered the parent checkout's install, and compiled the
 * parent's ndarray sources under this checkout's name. The parent's tree
 * was a different commit, so the suite reported failures naming a function
 * whose source this checkout never carried: a phantom red against a
 * foreign tree, the worst kind to chase. The cure has two halves, both
 * pinned here: ensureStdInstall's health law (tools/std-install.mjs)
 * refreshes any link that answers anywhere but this checkout, and the
 * walk invariant below holds every project's every declared identity to
 * this checkout's own package, with the failure naming the foreign answer
 * and the refresh instead of a compile error against sources this tree
 * does not carry.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeModulesPackageRoot } from "../packages/resolver/dist/index.js";
import { ensureStdInstall } from "./std-install.mjs";

// fileURLToPath keeps the URL's trailing slash for a directory URL; the
// inside-this-checkout comparisons below want the bare checkout path.
const ROOT = fileURLToPath(new URL("../", import.meta.url)).replace(/[/\\]+$/, "");

/** The repo trees a project can live in. */
const PROJECT_TREES = ["tests", "examples", "showcase", "demo"];

/**
 * Every project manifest under the repo's own trees, sorted. The walk
 * skips installs, build output and dot dirs; the npm-interop fixture's
 * projects stay in the walk and contribute nothing — their dependencies
 * are deliberately unscoped names (a third party's package), which the
 * identity scan below does not collect.
 */
function repoProjects() {
  const found = [];
  const walk = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.name.startsWith(".") || item.name === "node_modules" || item.name === "dist" || item.name === "target") continue;
      const full = join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.name === "rho.toml") found.push(full);
    }
  };
  for (const tree of PROJECT_TREES) walk(join(ROOT, tree));
  return found.sort();
}

/**
 * The npm identities a manifest declares: the `package = "@scope/name"`
 * rows (the repo's own spelling) and the npm spelling whose dependency
 * key IS a scoped package name. Comment lines never count.
 */
function declaredIdentities(manifestPath) {
  const text = readFileSync(manifestPath, "utf8")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const found = new Set();
  for (const m of text.matchAll(/package\s*=\s*"([^"]+)"/g)) {
    if (m[1].startsWith("@")) found.add(m[1]);
  }
  for (const m of text.matchAll(/(^|\n)\s*(@[A-Za-z0-9-]+\/[A-Za-z0-9-]+)\s*=\s*\{/g)) {
    found.add(m[2]);
  }
  return [...found];
}

/** The checkout directory an npm identity must answer to. */
function checkoutDirOf(identity) {
  if (identity === "@play-rho/std") return join(ROOT, "packages", "std");
  if (identity.startsWith("@rho-libs/")) {
    return join(ROOT, "packages", "rho-libs", identity.slice("@rho-libs/".length));
  }
  return null;
}

describe("the workspace-links law: every declared npm dependency resolves to this checkout", () => {
  it("every repo project's declared identities name a checkout package", () => {
    const projects = repoProjects();
    assert.ok(
      projects.length > 20,
      `the project walk found only ${projects.length} manifests — the walk over ${PROJECT_TREES.join(", ")} is broken`,
    );
    for (const manifest of projects) {
      for (const identity of declaredIdentities(manifest)) {
        const own = checkoutDirOf(identity);
        assert.ok(
          own !== null,
          `${manifest}: dependency '${identity}' names no checkout package — expected @play-rho/std or @rho-libs/<route> over packages/rho-libs/<route>`,
        );
        assert.ok(
          existsSync(join(own, "rho.toml")),
          `the checkout carries no rho package for '${identity}' (expected rho.toml at ${own})`,
        );
      }
    }
  });

  it("the nearest node_modules answer for every declared identity is this checkout's own package", () => {
    const projects = repoProjects();
    const declared = projects.map((manifest) => ({ manifest, identities: declaredIdentities(manifest) }));
    const routes = new Set();
    for (const { identities } of declared) {
      for (const identity of identities) {
        if (identity.startsWith("@rho-libs/")) routes.add(identity.slice("@rho-libs/".length));
      }
    }
    // The install the walk must answer: every declared route linked under
    // this checkout's own node_modules (the legs' setup — and, when a
    // fresh worktree rides this pin first, the lazy install itself).
    ensureStdInstall([...routes]);
    for (const { manifest, identities } of declared) {
      const dir = dirname(manifest);
      for (const identity of identities) {
        const own = checkoutDirOf(identity);
        const answered = nodeModulesPackageRoot(dir, identity);
        assert.ok(
          answered !== null,
          `${manifest}: dependency '${identity}' is not installed — no node_modules answer on the way up from ${dir}`,
        );
        assert.ok(
          answered.startsWith(ROOT + sep),
          `${manifest}: dependency '${identity}' resolves OUTSIDE this checkout — the nearest node_modules answer is ${answered}, a sibling checkout's install the walk silently reached; refresh the links (any CLI-driving leg's ensureStdInstall call does it) so the walk answers ${own}`,
        );
        assert.equal(
          realpathSync(answered),
          realpathSync(own),
          `${manifest}: dependency '${identity}' resolves to ${answered}, which is not this checkout's own package (${own}) — a foreign or extracted install shadows the workspace link, and a compile through it reads sources this checkout does not carry`,
        );
      }
    }
  });

  it("a link answering a foreign checkout is refreshed, not trusted", () => {
    // tensors rides no other leg's ensureStdInstall call, so the swap's
    // window belongs to this test alone.
    const route = "tensors";
    const own = join(ROOT, "packages", "rho-libs", route);
    ensureStdInstall([route]);
    const link = join(ROOT, "node_modules", "@rho-libs", route);
    assert.equal(
      realpathSync(link),
      realpathSync(own),
      "setup: the checkout's own tensors link should stand before the foreign plant",
    );
    const foreign = mkdtempSync(join(tmpdir(), "rho-foreign-install-"));
    try {
      writeFileSync(
        join(foreign, "rho.toml"),
        '[package]\nname = "foreign-tensors"\nversion = "0.0.0"\n',
      );
      rmSync(link, { force: true, recursive: true });
      symlinkSync(foreign, link, "dir");
      assert.equal(
        realpathSync(link),
        realpathSync(foreign),
        "setup: the planted link should answer the foreign checkout",
      );
      ensureStdInstall([route]);
      assert.equal(
        realpathSync(link),
        realpathSync(own),
        "ensureStdInstall trusted a link that answers a foreign checkout — a manifest resolution through it compiles the foreign tree's sources under this checkout's name; the link must be refreshed to this checkout's own package",
      );
    } finally {
      rmSync(foreign, { force: true, recursive: true });
      ensureStdInstall([route]);
    }
  });
});
