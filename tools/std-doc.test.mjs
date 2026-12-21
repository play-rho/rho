/**
 * The std library's documentation completeness pin: every pub item of every
 * shipped std unit carries a `///` doc-comment run, checked through the real
 * generator (`generateApiDoc` from @play-rho/cli — the same function the
 * site's /api page and `rho doc` render from). The 2026-12 survey found 65
 * empty doc cells across 25 units; this test is the law that keeps them
 * filled: a new pub item without a doc comment fails here, with the full
 * list of offenders (not just the first), so docs cannot rot silently.
 *
 * Scope: the top-level pub surface — `pub fn`, `pub struct`, `pub enum`,
 * `pub trait` and every `impl` block of each unit. Method-level `doc`
 * fields (trait and impl methods, carried additively by the JSON) are
 * optional metadata today and are not pinned here. The whole shipped
 * library is pinned — the std tree and every @rho-libs package's modules
 * (item 55): the files under std/tests/ are internal test drivers, not
 * part of the documented API surface.
 *
 * The allowlist below is for cells that legitimately carry no doc comment.
 * It is empty; when an entry becomes truly necessary, keep it with a
 * one-line reason — never delete the check.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { generateApiDoc } from "../packages/cli/dist/doc.js";
import { LIBRARIES, STD_ROOT, libRoot, libUnits, stdUnits, unitComposite } from "./package-catalog.mjs";

/**
 * Doc cells that are allowed to stay empty: `"<unit>/<Kind>/<name>"`.
 * Every entry must carry the reason it cannot be documented.
 */
const DOC_CELL_ALLOWLIST = [];

describe("the library sources are fully documented", () => {
  it("every pub item of every unit carries a /// doc-comment run", () => {
    // One unit list over one library: the std tree and every @rho-libs
    // package's modules, each documented at its package path — the module
    // law's both shapes (a file module's own source, a directory module's
    // composite), exactly what the site documents.
    const units = [];
    for (const name of stdUnits()) {
      units.push({ dir: STD_ROOT, name, path: `std/${name}` });
    }
    for (const lib of LIBRARIES) {
      for (const name of libUnits(lib.pkg)) {
        units.push({ dir: libRoot(lib.pkg), name, path: `${lib.pkg}/${name}` });
      }
    }
    assert.ok(units.length >= 50, `expected the full unit list, found ${units.length}`);
    const empty = [];
    for (const unit of units) {
      const source = unitComposite(unit.dir, unit.name);
      const doc = generateApiDoc(source, { name: unit.name, path: unit.path });
      // A parse error silently shrinks the documented surface, so a unit
      // that does not parse fails the pin outright (rho doc refuses it too).
      assert.deepEqual(
        doc.diagnostics.map((d) => d.message),
        [],
        `${unit.path} does not parse, so its doc surface is not trustworthy`,
      );
      const cells = [
        ...doc.functions.map((i) => ["fn", i]),
        ...doc.structs.map((i) => ["struct", i]),
        ...doc.enums.map((i) => ["enum", i]),
        ...doc.traits.map((i) => ["trait", i]),
        ...doc.impls.map((i) => ["impl", i]),
      ];
      for (const [kind, item] of cells) {
        if (item.doc === undefined || item.doc.trim() === "") {
          empty.push(`${unit.path.replace(/\.rho$/, "")}/${kind}/${item.name}`);
        }
      }
    }
    const unlisted = empty.filter((cell) => !DOC_CELL_ALLOWLIST.includes(cell));
    const stale = DOC_CELL_ALLOWLIST.filter((cell) => !empty.includes(cell));
    assert.deepEqual(
      unlisted,
      [],
      `empty doc cells in the library's pub surface (document them, or allowlist with a reason):\n  ${unlisted.join("\n  ")}`,
    );
    assert.deepEqual(
      stale,
      [],
      `allowlist entries that no longer match any empty cell (remove them):\n  ${stale.join("\n  ")}`,
    );
  });
});

/**
 * `rho doc`'s module tree, against the real CLI: a directory module's page
 * groups its items by file and lists its sub-modules with a one-line
 * summary each; a sub-module renders as its own page; a package-like
 * directory lists the modules it holds. The split units (todo 51) are the
 * witnesses — graphics/image holds the png, resample, yuv and histogram
 * sub-modules, graphics/linalg the vec, mat, quat and transform ones.
 */
describe("the rho doc module tree", () => {
  const cli = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));
  const graphics = join(fileURLToPath(new URL("../", import.meta.url)), "packages", "rho-libs", "graphics");
  const doc = (cwd, ...args) => {
    const proc = spawnSync(process.execPath, [cli, "doc", ...args], { cwd, encoding: "utf8" });
    if (proc.error) throw proc.error;
    return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
  };

  it("a module page groups its items by file and lists its sub-modules", () => {
    const page = doc(graphics, "image");
    assert.equal(page.status, 0, `rho doc image failed: ${page.stderr}`);
    // The items grouped by file: the entry first, then the siblings.
    assert.match(page.stdout, /^## mod\.rho$/m, "the module page lost the entry file's group");
    assert.match(page.stdout, /^## mask\.rho$/m, "the module page lost mask.rho's group");
    assert.match(page.stdout, /^## rgba\.rho$/m, "the module page lost rgba.rho's group");
    // The sub-modules with a one-line summary each.
    assert.match(page.stdout, /^## Sub-modules$/m, "the module page lost the Sub-modules section");
    for (const sub of ["histogram", "png", "resample", "yuv"]) {
      assert.match(
        page.stdout,
        new RegExp(`^- \\*\\*${sub}\\*\\* — \\S`, "m"),
        `the Sub-modules section lost ${sub}'s one-line summary`,
      );
    }
  });

  it("a sub-module renders as its own page", () => {
    for (const [dir, title, fileGroup] of [
      ["image/png", "# png", "## ppm.rho"],
      ["linalg/vec", "# vec", "# vec"],
    ]) {
      const page = doc(graphics, dir);
      assert.equal(page.status, 0, `rho doc ${dir} failed: ${page.stderr}`);
      assert.match(page.stdout, new RegExp(`^${title}$`, "m"), `${dir}'s page lost its module title`);
      assert.ok(
        !page.stdout.includes("## Sub-modules"),
        `${dir} holds no sub-modules but the page lists some`,
      );
      if (fileGroup !== title) {
        assert.match(page.stdout, new RegExp(`^${fileGroup}$`, "m"), `${dir}'s page lost its file group`);
      }
    }
  });

  it("a package page lists the modules it holds, directory modules included", () => {
    const page = doc(graphics, ".");
    assert.equal(page.status, 0, `rho doc . failed: ${page.stderr}`);
    for (const mod of ["geom", "image", "linalg", "svg", "color", "font"]) {
      assert.match(
        page.stdout,
        new RegExp(`^- \\*\\*${mod}\\*\\* — \\S`, "m"),
        `the package page lost ${mod}'s bullet`,
      );
    }
  });

  it("the capability page answers per module, the tree union the docs page states", () => {
    const page = doc(graphics, "--capabilities", "image");
    assert.equal(page.status, 0, `rho doc --capabilities image failed: ${page.stderr}`);
    // One row per module — image, not its files — and the maximal source
    // reading: png's simd arm rides the tree union, so the module reads
    // `simd`, not pure.
    const rows = page.stdout.split("\n").filter((line) => line.startsWith("| "));
    assert.deepEqual(
      rows.map((row) => row.split("|")[1]?.trim()).filter((name) => name !== undefined && name !== "---"),
      ["Unit", "image"],
      "the capability page must answer one row for the module",
    );
    assert.match(page.stdout, /^\| image \| `simd` \|$/m, "image's capability row lost png's simd tier");
  });
});
