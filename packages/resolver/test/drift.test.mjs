/**
 * Unit tests of the drift check (`@play-rho/resolver`'s dependencyDrift):
 * the one-direction agreement law between rho.toml's `[dependencies]` table
 * and package.json's npm books — every registry entry the table declares
 * must be recorded under the same npm name and range, and nothing npm
 * carries on its own is drift.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dependencyDrift, lockfileStateOf } from "../dist/index.js";

const registry = (route, packageName, version) => ({
  key: route,
  route,
  kind: "registry",
  spelling: "package",
  packageName,
  version,
});
const pathDep = (route, path) => ({
  key: route,
  route,
  kind: "path",
  spelling: "path",
  path,
  root: `/proj/${path}`,
});

describe("the drift check", () => {
  it("an agreeing table answers nothing", () => {
    const deps = [
      pathDep("geom", "vendor/geom"),
      registry("ndarray", "@rho-libs/ndarray", "^0.3.0"),
      registry("words", "words", "^4.0.0"),
    ];
    const books = {
      "@rho-libs/ndarray": "^0.3.0",
      words: "^4.0.0",
    };
    assert.deepEqual(dependencyDrift(deps, books), []);
  });

  it("an absent books table declares everything missing", () => {
    const findings = dependencyDrift([registry("std", "@play-rho/std", "^0.1.0")], undefined);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].kind, "missing");
    assert.equal(findings[0].packageName, "@play-rho/std");
    assert.equal(findings[0].declared, "^0.1.0");
  });

  it("a range disagreement names both spellings", () => {
    const findings = dependencyDrift([registry("ndarray", "@rho-libs/ndarray", "^0.3.0")], {
      "@rho-libs/ndarray": "^0.2.0",
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].kind, "range");
    assert.equal(findings[0].declared, "^0.3.0");
    assert.equal(findings[0].carried, "^0.2.0");
  });

  it("a link spelling where a range is declared reports as linked", () => {
    const findings = dependencyDrift([registry("std", "@play-rho/std", "^0.1.0")], {
      "@play-rho/std": "file:../std",
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].kind, "linked");
    assert.equal(findings[0].carried, "file:../std");
  });

  it("the workspace protocol's own spelling is not drift", () => {
    const findings = dependencyDrift(
      [registry("std", "@play-rho/std", "^0.1.0"), registry("ndarray", "@rho-libs/ndarray", "^0.3.0")],
      { "@play-rho/std": "workspace:^", "@rho-libs/ndarray": "workspace:*" },
    );
    assert.deepEqual(findings, []);
  });

  it("npm's own entries the table does not declare are nobody's drift", () => {
    const findings = dependencyDrift([registry("words", "words", "^4.0.0")], {
      words: "^4.0.0",
      "left-pad": "^1.0.0",
      typescript: "^5.0.0",
    });
    assert.deepEqual(findings, []);
  });

  it("path dependencies never drift and findings keep the table's order", () => {
    const deps = [
      pathDep("geom", "vendor/geom"),
      registry("a", "a", "^1.0.0"),
      registry("b", "b", "^1.0.0"),
      registry("c", "c", "^1.0.0"),
    ];
    const findings = dependencyDrift(deps, { a: "^1.0.0" });
    assert.deepEqual(
      findings.map((f) => f.route),
      ["b", "c"],
      "the missing entries in manifest order, the path dependency skipped",
    );
  });

  it("the lockfile state reads the markers", () => {
    assert.equal(lockfileStateOf({ pnpmLock: true, packageLock: true, yarnLock: false }), "pnpm");
    assert.equal(lockfileStateOf({ pnpmLock: false, packageLock: true, yarnLock: false }), "npm");
    assert.equal(lockfileStateOf({ pnpmLock: false, packageLock: false, yarnLock: true }), "yarn");
    assert.equal(lockfileStateOf({ pnpmLock: false, packageLock: false, yarnLock: false }), "none");
  });
});
