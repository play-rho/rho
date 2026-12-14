/**
 * Release metadata: every package's declared version and license file must
 * agree with the compiler's VERSION — the single source of truth for the
 * release version — and the internal dependency ranges must be the
 * `workspace:^` protocol, which `pnpm publish` replaces with published
 * `^x.y.z` ranges.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The compiler's VERSION constant, read from its source. */
function compilerVersion() {
  const source = readFileSync(`${ROOT}packages/compiler/src/index.ts`, "utf8");
  const match = /^export const VERSION = "(.+?)";$/m.exec(source);
  assert.ok(match, "packages/compiler/src/index.ts must export VERSION");
  return match[1];
}

const PACKAGES = ["compiler", "cli", "lsp", "playground", "vite-plugin", "vscode", "site"];

function manifest(pkg) {
  return JSON.parse(readFileSync(`${ROOT}packages/${pkg}/package.json`, "utf8"));
}

describe("release metadata", () => {
  const version = compilerVersion();

  it("every package declares the compiler's VERSION", () => {
    for (const pkg of PACKAGES) {
      assert.equal(manifest(pkg).version, version, `packages/${pkg}`);
    }
  });

  it("publishable packages carry the metadata npm needs", () => {
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin"]) {
      const manifest_ = manifest(pkg);
      assert.ok(manifest_.description, `packages/${pkg}: description`);
      assert.equal(manifest_.license, "MIT", `packages/${pkg}: license`);
      assert.ok(manifest_.repository?.url?.includes("github.com/play-rho/rho"), `packages/${pkg}: repository`);
      assert.ok(manifest_.bugs, `packages/${pkg}: bugs`);
      assert.ok(manifest_.homepage, `packages/${pkg}: homepage`);
      assert.deepEqual(manifest_.engines, { node: ">=24" }, `packages/${pkg}: engines`);
      assert.equal(manifest_.sideEffects, false, `packages/${pkg}: sideEffects`);
      assert.ok(manifest_.exports || manifest_.bin, `packages/${pkg}: exports or bin`);
      // The library packages build their tests into dist/test as well; only
      // dist/src ships. The CLI and the vite plugin build src only, so their
      // whole dist ships — and the CLI carries the std units its builtin
      // `std` dependency resolves to.
      const expectedDist = ["cli", "vite-plugin"].includes(pkg)
        ? pkg === "cli"
          ? ["dist", "std", "README.md", "LICENSE"]
          : ["dist", "README.md", "LICENSE"]
        : ["dist/src", "README.md", "LICENSE"];
      assert.deepEqual(manifest_.files, expectedDist, `packages/${pkg}: files whitelist`);
      assert.ok(manifest_.scripts.prepublishOnly, `packages/${pkg}: prepublishOnly`);
    }
  });

  it("internal dependencies use the workspace:^ protocol", () => {
    for (const pkg of ["cli", "lsp", "playground", "vite-plugin"]) {
      const deps = manifest(pkg).dependencies ?? {};
      for (const [name, range] of Object.entries(deps)) {
        if (name.startsWith("@play-rho/")) {
          assert.equal(range, "workspace:^", `packages/${pkg}: ${name}`);
        }
      }
    }
  });

  it("non-publishable packages are marked private", () => {
    assert.equal(manifest("vscode").private, true, "packages/vscode: private");
    assert.equal(manifest("site").private, true, "packages/site: private");
    assert.equal(manifest("vscode").name, "rho", "packages/vscode: the extension is a VSIX, not an npm package");
  });

  it("each publishable package's LICENSE is a copy of the root LICENSE", () => {
    const root = readFileSync(`${ROOT}LICENSE`, "utf8");
    // packages/site is owned by the website lane and carries no LICENSE copy.
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "vscode"]) {
      assert.equal(readFileSync(`${ROOT}packages/${pkg}/LICENSE`, "utf8"), root, `packages/${pkg}`);
    }
  });

  it("each publishable package has a README", () => {
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin"]) {
      const readme = readFileSync(`${ROOT}packages/${pkg}/README.md`, "utf8");
      assert.ok(readme.startsWith(`# @play-rho/${pkg === "cli" ? "cli" : pkg}`), `packages/${pkg}`);
    }
  });
});
