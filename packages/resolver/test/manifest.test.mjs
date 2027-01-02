/**
 * Unit tests of the authoring manifest's small exported doors
 * (`@play-rho/resolver`'s manifest helpers beside the grammar the resolver
 * suite drives through `loadAuthoringManifest`): the route a dependency key
 * spells, the package-name shapes, the type names the errors print, the
 * entry's default and the source root's projection, and the two validators'
 * refusal laws — each pinned at its own function, positive and negative
 * faces together.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ManifestError,
  defaultEntry,
  isValidNpmPackageName,
  projectSourceRoot,
  routeName,
  typeName,
  validateEntryPath,
  validatePackageSourceRoot,
} from "../dist/index.js";

/** The manifest error `body` names, or a thrown failure. */
function manifestError(body) {
  try {
    body();
  } catch (err) {
    assert.ok(
      err instanceof ManifestError,
      `a ManifestError, found ${err.constructor.name}`,
    );
    return err;
  }
  throw new Error("expected a ManifestError, the call passed");
}

describe("the dependency key's route", () => {
  it("a scoped npm key routes under its unscoped suffix; a plain key routes as itself", () => {
    assert.equal(routeName("graphics"), "graphics");
    assert.equal(
      routeName("@rho-libs/graphics"),
      "graphics",
      "the scope is the registry identity, not the route",
    );
    assert.equal(routeName("@alone"), "@alone", "no slash, no suffix to take");
    assert.equal(
      routeName("@a/b/c"),
      "c",
      "the route is the last path segment the key spells",
    );
  });
});

describe("the npm package name shapes", () => {
  it("the plain and scoped patterns answer, everything else refuses", () => {
    for (const ok of [
      "words",
      "std",
      "0abc",
      "a-b_c.d",
      "@play-rho/std",
      "@rho-libs/graphics",
      "@a/b",
    ]) {
      assert.equal(isValidNpmPackageName(ok), true, `'${ok}' is a name`);
    }
    for (const bad of [
      "",
      "-x",
      ".x",
      "a/b",
      "stück",
      "@scope",
      "@scope/",
      "@/name",
      "@scope/name/x",
    ]) {
      assert.equal(isValidNpmPackageName(bad), false, `'${bad}' is not a name`);
    }
  });
});

describe("the manifest's type names", () => {
  it("every parsed TOML value prints the type its errors name", () => {
    assert.equal(typeName(true), "boolean");
    assert.equal(typeName(false), "boolean");
    assert.equal(
      typeName(0),
      "integer",
      "TOML carries integers only — a float is not a supported value",
    );
    assert.equal(typeName(3.5), "integer");
    assert.equal(typeName("s"), "string");
    assert.equal(typeName({}), "table");
    assert.equal(
      typeName([]),
      "table",
      "an array is table-shaped to the grammar",
    );
    assert.equal(typeName(null), "table");
    assert.equal(typeName(undefined), "undefined");
  });
});

describe("the entry default and the source root's projection", () => {
  it("the default entry rides the source root, and the root projects onto the manifest's directory", () => {
    assert.equal(
      defaultEntry("."),
      "main.rho",
      "the package root keeps its main at the root",
    );
    assert.equal(defaultEntry("src"), "src/main.rho");
    assert.equal(
      projectSourceRoot("/proj", "."),
      "/proj",
      "the package root is the manifest's own directory",
    );
    assert.equal(projectSourceRoot("/proj", "src"), join("/proj", "src"));
  });
});

describe("the entry's lexical laws", () => {
  it("a .rho path inside the project passes; absolute, climbing and non-.rho spellings refuse, naming the entry", () => {
    assert.doesNotThrow(
      () => validateEntryPath("m.rho", "src/main.rho"),
      "the passing spelling",
    );
    const abs = manifestError(() =>
      validateEntryPath("m.rho", "/out/main.rho"),
    );
    assert.match(abs.message, /invalid entry '\/out\/main\.rho'/);
    assert.match(
      abs.message,
      /the entry is a \.rho path inside the project, relative to rho\.toml/,
    );
    const climb = manifestError(() => validateEntryPath("m.rho", "../out.rho"));
    assert.match(climb.message, /invalid entry '\.\.\/out\.rho'/);
    const ext = manifestError(() => validateEntryPath("m.rho", "src/main.txt"));
    assert.match(ext.message, /invalid entry 'src\/main\.txt'/);
  });
});

describe("the source root's filesystem law", () => {
  it("the package root needs no probe; a real directory passes; missing and file roots refuse, naming the source", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-manifest-"));
    try {
      mkdirSync(join(dir, "sub"));
      writeFileSync(join(dir, "f.txt"), "x");
      assert.doesNotThrow(
        () => validatePackageSourceRoot("m.rho", join(dir, "nowhere"), "."),
        "the package root's own directory exists by construction — no probe",
      );
      assert.doesNotThrow(
        () => validatePackageSourceRoot("m.rho", dir, "sub"),
        "a real directory passes",
      );
      const missing = manifestError(() =>
        validatePackageSourceRoot("m.rho", dir, "nope"),
      );
      assert.match(
        missing.message,
        /invalid source 'nope' — the source root does not exist inside the package/,
      );
      const file = manifestError(() =>
        validatePackageSourceRoot("m.rho", dir, "f.txt"),
      );
      assert.match(
        file.message,
        /invalid source 'f\.txt' — the source root names a file/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
