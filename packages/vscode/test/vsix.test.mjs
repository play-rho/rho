/**
 * The VSIX self-containment audit: the extension publishes with
 * `vsce package --no-dependencies` — no node_modules rides in the payload —
 * so the runtime module the client code imports (`vscode-languageclient`)
 * must be INSIDE the shipped bundle, not a dependency the editor is expected
 * to find. This test packs a real VSIX with the pinned `@vscode/vsce` and
 * holds the archive to that law:
 *
 * - the payload is exactly the shipping set: the entry bundle, the static
 *   contributions (snippets, grammar, language configuration) and the
 *   metadata files — no sources, no tests, no build intermediates, and no
 *   node_modules anywhere in the archive;
 * - the packed manifest carries no runtime `dependencies` (there is no npm
 *   runtime in a VSIX; everything the extension imports at activation must
 *   have ridden inside the bundle);
 * - `dist/extension.js` inside the archive IS the esbuild bundle: the
 *   language client's code is inlined (its `LanguageClient` surface is
 *   present) and nothing requires the bare `vscode-languageclient` module —
 *   the exact failure shape this audit exists to catch, since an extension
 *   missing its client runtime only breaks when a real editor activates it.
 *
 * The activation half — installing this VSIX into a clean profile and
 * activating it in a real editor — is the opt-in smoke
 * (`pnpm --filter rho smoke:vsix`, test/vsix-install.test.mjs), which runs
 * in the release workflow; this leg is the fast gate that keeps the payload
 * honest on every build.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));

/** The marker string the bundled language client carries: the class the
 * extension builds its client from, plus its exported surface. */
const BUNDLE_MARKERS = ["BaseLanguageClient", "LanguageClient", "SemanticTokensRequest"];

/** The bare specifier that must never survive into the bundle's runtime
 * requires: the module is inlined, not referenced. */
const BARE_REQUIRE = /require\((["'])vscode-languageclient\1\)/;

function unzipList(vsix) {
  const run = spawnSync("unzip", ["-l", vsix], { encoding: "utf8" });
  assert.equal(run.status, 0, `unzip -l failed on the packaged VSIX:\n${run.stderr}`);
  return run.stdout;
}

function unzipEntry(vsix, entry) {
  const run = spawnSync("unzip", ["-p", vsix, entry], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(run.status, 0, `unzip -p ${entry} failed:\n${run.stderr}`);
  return run.stdout;
}

describe("the packaged VSIX is self-contained", () => {
  it("packs with the pinned vsce into an archive with no undeclared runtime", () => {
    const vsceBin = join(HERE, "node_modules", ".bin", "vsce");
    const bundle = join(HERE, "dist", "extension.js");
    if (!existsSync(bundle)) {
      assert.fail("dist/extension.js is missing: run `pnpm build` first (the audit packs the built bundle)");
    }
    if (!existsSync(vsceBin)) {
      assert.fail("the pinned @vscode/vsce is not installed: run `pnpm install` in packages/vscode");
    }

    const work = mkdtempSync(join(tmpdir(), "rho-vsix-audit-"));
    try {
      const vsix = join(work, "rho.vsix");
      const packed = spawnSync(vsceBin, ["package", "--no-dependencies", "--out", vsix], {
        cwd: HERE,
        encoding: "utf8",
      });
      assert.equal(
        packed.status,
        0,
        `vsce package failed:\n${packed.stdout}\n${packed.stderr}`,
      );
      assert.ok(existsSync(vsix), "the .vsix was not written");

      const listing = unzipList(vsix);
      const entries = listing
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /^\d/.test(line))
        .map((line) => line.split(/\s+/).slice(3).join(" "));

      // No dependency tree in the payload: --no-dependencies ships none, and
      // the bundle needs none.
      const offenders = entries.filter(
        (entry) =>
          entry.includes("node_modules/") ||
          entry.startsWith("extension/src/") ||
          entry.startsWith("extension/test/") ||
          entry.startsWith("extension/scripts/") ||
          entry.endsWith(".ts") ||
          entry === "extension/dist/extension.js.map",
      );
      assert.deepEqual(offenders, [], "the VSIX carries files outside the shipping set");

      // The payload is exactly the shipping set: the entry bundle, the
      // static contributions, and the metadata files.
      for (const required of [
        "extension/dist/extension.js",
        "extension/package.json",
        "extension/language-configuration.json",
        "extension/snippets/rho.json",
        "extension/syntaxes/rho.tmLanguage.json",
        "extension/readme.md",
        "extension/LICENSE.txt",
      ]) {
        assert.ok(entries.includes(required), `the VSIX must carry ${required}`);
      }

      // The packed manifest has no npm runtime: a VSIX has no node_modules
      // to resolve one against, so a declared dependency is a promise the
      // archive cannot keep.
      const packedManifest = JSON.parse(unzipEntry(vsix, "extension/package.json"));
      assert.equal(
        packedManifest.dependencies,
        undefined,
        "the packed manifest must declare no runtime dependencies — the client module rides in the bundle",
      );

      // The entry IS the bundle: the language client's code is inlined and
      // no bare specifier require survives.
      const entrySource = unzipEntry(vsix, "extension/dist/extension.js");
      for (const marker of BUNDLE_MARKERS) {
        assert.ok(
          entrySource.includes(marker),
          `the bundle must inline vscode-languageclient (missing marker '${marker}')`,
        );
      }
      assert.doesNotMatch(
        entrySource,
        BARE_REQUIRE,
        "the bundle must not require the bare vscode-languageclient module at runtime",
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
