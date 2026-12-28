/**
 * The file-walking commands' shared search (`rho test`, `rho bench`, `rho
 * fmt`, `rho lint` all walk through discover.ts) pinned at the unit level:
 * the skip set, the sort, the suffix conventions, the symlink refusal, the
 * permission-refused directory that is RECORDED rather than silently empty,
 * the note clause that names the blocked directories, and the std tree's
 * expansion over the sibling @rho-libs workspace.
 *
 * The walks' user-visible faces (`rho test`'s discovery, `rho fmt`'s tree
 * search) ride the command suites; the blocked-directory clause has its one
 * end-to-end pin in testrun.test.mjs. These pins hold on every machine and
 * cover the branches a command run cannot reach without a hostile tree.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { blockedNote, discoverBenchFiles, discoverRhoFiles, discoverTests, expandLibraryRoots } = await import(
  "../dist/commands/discover.js",
);

/** A scratch directory with the standard tree, removed after `body`. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-discover-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("discoverRhoFiles", () => {
  it("finds suffix files at every depth, sorted, and nothing else", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "a", "deep"), { recursive: true });
      writeFileSync(join(dir, "z.rho"), "");
      writeFileSync(join(dir, "a", "m.rho"), "");
      writeFileSync(join(dir, "a", "deep", "b.rho"), "");
      writeFileSync(join(dir, "a", "notes.txt"), "");
      const walk = discoverRhoFiles(dir, ".rho");
      assert.deepEqual(walk.files, [join(dir, "a", "deep", "b.rho"), join(dir, "a", "m.rho"), join(dir, "z.rho")]);
      assert.deepEqual(walk.blocked, []);
    }));

  it("skips the build trees and hidden entries entirely", () =>
    inScratch((dir) => {
      for (const skip of ["node_modules", "build", "dist", "target", ".hidden"]) {
        mkdirSync(join(dir, skip, "inner"), { recursive: true });
        writeFileSync(join(dir, skip, "inner", "x.rho"), "");
      }
      writeFileSync(join(dir, "real.rho"), "");
      const walk = discoverRhoFiles(dir, ".rho");
      assert.deepEqual(walk.files, [join(dir, "real.rho")]);
      assert.deepEqual(walk.blocked, []);
    }));

  it("never follows symlinks: a linked directory is neither entered nor reported", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "real.rho"), "");
      // The link's target sits OUTSIDE the walked root, so the only road to
      // it is the link itself.
      mkdirSync(join(dir, "..", "rho-discover-outside"), { recursive: true });
      const outside = join(dir, "..", "rho-discover-outside");
      writeFileSync(join(outside, "linked.rho"), "");
      symlinkSync(outside, join(dir, "door"));
      try {
        const walk = discoverRhoFiles(dir, ".rho");
        assert.deepEqual(walk.files, [join(dir, "real.rho")], "the linked tree stays out");
        assert.deepEqual(walk.blocked, []);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }));

  it("a permission-refused directory is recorded with its errno, and the walk goes on", (t) =>
    inScratch((dir) => {
      mkdirSync(join(dir, "locked", "inside"), { recursive: true });
      writeFileSync(join(dir, "locked", "inside", "x.rho"), "");
      writeFileSync(join(dir, "kept.rho"), "");
      chmodSync(join(dir, "locked"), 0o000);
      try {
        let refused = false;
        try {
          readdirSync(join(dir, "locked"));
        } catch {
          refused = true;
        }
        if (!refused) {
          // Root reads through anything; the refusal law is pinned where the
          // host refuses. A skip is a named line, never a silent pass.
          t.skip("this host reads chmod-000 directories (root); the EACCES law needs a refusing host");
          return;
        }
        const walk = discoverRhoFiles(dir, ".rho");
        assert.deepEqual(walk.files, [join(dir, "kept.rho")], "the walk continues past the refused tree");
        assert.equal(walk.blocked.length, 1);
        assert.equal(walk.blocked[0].dir, join(dir, "locked"));
        assert.equal(walk.blocked[0].code, "EACCES");
      } finally {
        chmodSync(join(dir, "locked"), 0o755);
      }
    }));

  it("a root that cannot be read at all answers empty with nothing blocked (ENOENT)", () => {
    const walk = discoverRhoFiles(join(tmpdir(), "rho-discover-missing-root"), ".rho");
    assert.deepEqual(walk.files, []);
    assert.deepEqual(walk.blocked, [], "ENOENT is a race the walk cannot speak about: empty, not blocked");
  });

  it("the suffix conventions: tests take *.test.rho, benches take *.bench.rho", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a.test.rho"), "");
      writeFileSync(join(dir, "a.bench.rho"), "");
      writeFileSync(join(dir, "a.rho"), "");
      writeFileSync(join(dir, "a.test.rho.bak"), "");
      assert.deepEqual(discoverTests(dir).files, [join(dir, "a.test.rho")]);
      assert.deepEqual(discoverBenchFiles(dir).files, [join(dir, "a.bench.rho")]);
    }));
});

describe("blockedNote", () => {
  it("is empty when nothing was blocked", () => {
    assert.equal(blockedNote([]), "");
  });

  it("names each blocked directory with its errno, deduplicated and sorted", () => {
    const note = blockedNote([
      { dir: "/proj/gen", code: "EACCES" },
      { dir: "/proj/other", code: "EPERM" },
      { dir: "/proj/gen", code: "EACCES" },
    ]);
    assert.equal(
      note,
      "; unreadable directories skipped: /proj/gen (EACCES), /proj/other (EPERM)",
    );
  });
});

describe("expandLibraryRoots", () => {
  it("a directory not named std stands for itself", () =>
    inScratch((dir) => {
      assert.deepEqual(expandLibraryRoots(dir), [dir]);
    }));

  it("a std tree with no rho units anywhere stands for itself", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "std"), { recursive: true });
      assert.deepEqual(expandLibraryRoots(join(dir, "std")), [join(dir, "std")]);
    }));

  it("a vendored std tree's units sit directly under it: that dir is the root", () =>
    inScratch((dir) => {
      const std = join(dir, "std");
      mkdirSync(std, { recursive: true });
      writeFileSync(join(std, "list.rho"), "");
      assert.deepEqual(expandLibraryRoots(std), [std]);
    }));

  it("a std tree carrying its own rho.toml keeps units under src/: the source root answers", () =>
    inScratch((dir) => {
      const std = join(dir, "std");
      mkdirSync(join(std, "src"), { recursive: true });
      writeFileSync(join(std, "src", "list.rho"), "");
      writeFileSync(join(std, "rho.toml"), "");
      assert.deepEqual(expandLibraryRoots(std), [join(std, "src")]);
    }));

  it("the std tree expands over the sibling packages/rho-libs workspace, sorted, units-rooted", () =>
    inScratch((dir) => {
      const std = join(dir, "std");
      mkdirSync(join(std, "src"), { recursive: true });
      writeFileSync(join(std, "src", "list.rho"), "");
      // Two libraries out of alphabetical order on disk; one carries its
      // units under src/, one directly; one hidden and one unitless entry
      // the expansion must skip.
      for (const [name, under] of [["zeta-libs", true], ["alpha-libs", false]]) {
        const root = join(dir, "packages", "rho-libs", name, under ? "src" : "");
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, "unit.rho"), "");
      }
      mkdirSync(join(dir, "packages", "rho-libs", ".dotted"), { recursive: true });
      writeFileSync(join(dir, "packages", "rho-libs", ".dotted", "x.rho"), "");
      mkdirSync(join(dir, "packages", "rho-libs", "empty-lib"), { recursive: true });
      writeFileSync(join(dir, "packages", "rho-libs", "notes.txt"), "");
      assert.deepEqual(expandLibraryRoots(std), [
        join(std, "src"),
        join(dir, "packages", "rho-libs", "alpha-libs"),
        join(dir, "packages", "rho-libs", "zeta-libs", "src"),
      ]);
    }));

  it("a std tree with units but no sibling workspace answers alone", () =>
    inScratch((dir) => {
      const std = join(dir, "std");
      mkdirSync(join(std, "src"), { recursive: true });
      writeFileSync(join(std, "src", "list.rho"), "");
      assert.deepEqual(expandLibraryRoots(std), [join(std, "src")]);
    }));
});
