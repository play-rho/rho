/**
 * The module law's spelling pin, scanned in Node without a page: an import
 * names a module, never a file, so no user-visible site copy may spell the
 * retired `import "x.rho";` form — the copy layers' dictionaries, the
 * hand-written pages' fallbacks, or the syntax inventory whose spellings
 * the cheat sheet and the generated reference render.
 *
 * This is the fast witness for the drift class the browser leg caught after
 * the module law landed: the shipped HTML moved to the extension-less
 * spelling while the copy layer's dictionary (guide-copy's `guide.modules.body`,
 * std-copy's `std.try.lede`) still carried `import "geometry.rho"` /
 * `import "json.rho"` — invisible to every fast gate, red only in Chrome.
 * The scan reads the SOURCES the shipped pages are generated from, so the
 * drift fails before the build, not after it.
 *
 * Deliberately out of scope: the generated changelog data (the history
 * entries quote the retired forms on purpose — the module law's codemod
 * names them skips), and the refusal specimens' own sites (the compiler,
 * LSP and negative-test fixtures, where the E0224 family quotes the
 * retired spellings to name them).
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const SITE = fileURLToPath(new URL("../", import.meta.url));
const REPO = join(SITE, "..", "..");

/** Every file the site's user-visible import spellings are generated from. */
function sources() {
  const files = [];
  const assets = join(SITE, "src", "assets");
  for (const name of readdirSync(assets)) {
    if (name.endsWith(".ts")) files.push(join(assets, name));
  }
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      if (name.isDirectory()) walk(join(dir, name.name));
      else if (name.name.endsWith(".html")) files.push(join(dir, name.name));
    }
  };
  walk(join(SITE, "src"));
  files.push(join(REPO, "tools", "syntax-inventory.mjs"));
  return files;
}

describe("the module law's import spellings in the site's copy", () => {
  it("no user-visible copy source spells an import with the retired .rho extension", () => {
    // The copy layers carry the literals inside TypeScript string literals
    // (`import \"json.rho\";`), the pages and the inventory spell them
    // plainly — normalizing the escape reads both shapes with one pattern.
    const importLiterals = (text) =>
      [...text.replaceAll('\\"', '"').matchAll(/import "([^"]*)"/g)].map((m) => m[1]);
    for (const file of sources()) {
      const retired = importLiterals(readFileSync(file, "utf8")).filter((path) =>
        path.endsWith(".rho"),
      );
      assert.deepEqual(
        retired,
        [],
        `${file}: the module law refuses the .rho import spelling — write ${retired
          .map((path) => `import "${path.slice(0, -".rho".length)}"`)
          .join(", ")}`,
      );
    }
  });
});
