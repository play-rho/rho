/**
 * The surface census pin: every module under the six libraries the
 * method-surface migration did not visit — collections, binary, crypto,
 * decimal, ini and xml — opens with a module doc block that carries THE
 * SURFACE CENSUS header. The header records what lives on each declared
 * type and what stays free, so the next surface change amends the census
 * instead of re-deriving it.
 *
 * The check reads the first contiguous `///` block of each source: a file
 * whose opening doc block is missing or carries no census marker fails,
 * and a later `///` paragraph cannot satisfy it. The gate's own fixture
 * leg proves a missing or buried marker reds.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url)).replace(/\/+$/, "");

/** The six libraries whose modules carry a surface census. */
const CENSUS_LIBRARIES = ["collections", "binary", "crypto", "decimal", "ini", "xml"];

/** Every `.rho` module under `dir`, sorted, as paths relative to the repo. */
function rhoModules(dir) {
  const out = [];
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".rho")) out.push(path.slice(ROOT.length + 1).replaceAll("\\", "/"));
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * The module doc block the source opens with: the contiguous `///` run at
 * the first non-blank line, if that line starts a doc comment. A plain
 * comment, an import or any code line ahead of it means the module does not
 * open with a doc block.
 */
function openingDocBlock(source) {
  const lines = source.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i >= lines.length || !lines[i].trimStart().startsWith("///")) return "";
  const block = [];
  while (i < lines.length && lines[i].trimStart().startsWith("///")) {
    block.push(lines[i]);
    i++;
  }
  return block.join("\n");
}

/** Whether the module opens with a doc block carrying the census marker. */
export function opensWithCensusHeader(source) {
  return /\bTHE SURFACE CENSUS\b/.test(openingDocBlock(source));
}

describe("the surface census headers", () => {
  it("every module in the six libraries opens with THE SURFACE CENSUS", () => {
    const checked = [];
    for (const lib of CENSUS_LIBRARIES) {
      const modules = rhoModules(join(ROOT, "packages", "rho-libs", lib, "src"));
      assert.ok(modules.length > 0, `no modules found under packages/rho-libs/${lib}/src`);
      for (const module of modules) {
        checked.push(module);
        const source = readFileSync(join(ROOT, module), "utf8");
        assert.ok(
          opensWithCensusHeader(source),
          `${module} does not open with a doc block carrying THE SURFACE CENSUS`,
        );
      }
    }
    assert.ok(checked.length >= 16, `the census scan saw only ${checked.length} modules — rewrite the check`);
  });

  it("a missing marker or a marker outside the opening doc block is refused", () => {
    assert.equal(opensWithCensusHeader("/// A module.\n///\n/// No census marker here.\n"), false);
    assert.equal(opensWithCensusHeader("// A plain comment.\n///\n/// THE SURFACE CENSUS.\n"), false);
    assert.equal(opensWithCensusHeader("import \"std/text\";\n\n/// THE SURFACE CENSUS.\n"), false);
    assert.equal(
      opensWithCensusHeader("/// A module.\n///\n/// THE SURFACE CENSUS. The type owns its operations.\n"),
      true,
    );
  });
});
