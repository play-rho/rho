import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedStdRoot, nodeModulesPackageRoot } from "../src/node/resolution.js";

/**
 * The `real` legs of the node_modules walks that no suite walked:
 * `installedStdRoot(dir, true)` resolves the std root through the filesystem
 * (realpathSync) — the spelling hosts whose prefix matching needs the
 * resolved path consume — while the default answers with the walked spelling.
 * Over a SYMLINKED units directory the two answers differ, and that
 * difference is the law; over a real directory both spell the same location
 * (each through its own route). The walk itself refuses to answer for a
 * subtree that merely SITS beside an install: only a node_modules at or
 * above the starting directory counts.
 */

async function inScratch(body: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "rho-nmreal-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function put(dir: string, relPath: string, text: string): string {
  const full = join(dir, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  return full;
}

describe("installedStdRoot: the real=true spelling law", () => {
  it("over a symlinked units dir, real=true answers with the target, real=false with the link", () =>
    inScratch(async (dir) => {
      // The units directory lives OUTSIDE the app's node_modules; the
      // install is a symlink to it (the layout a linked workspace leaves).
      const target = join(dir, "real-std");
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const app = join(dir, "app");
      const pkgDir = join(app, "node_modules", "@play-rho", "std");
      mkdirSync(pkgDir, { recursive: true });
      symlinkSync(target, join(pkgDir, "std"), "dir");

      const walked = installedStdRoot(app);
      assert.ok(walked !== null, "the symlinked install answers");
      assert.equal(walked, `${app.split("\\").join("/")}/node_modules/@play-rho/std/std`);
      assert.ok(walked.includes("app/node_modules"), "the default spelling names the link");

      const real = installedStdRoot(app, true);
      assert.ok(real !== null, "the real spelling answers too");
      assert.equal(
        real,
        realpathSync(target).split("\\").join("/"),
        "real=true names the symlink's target, fully resolved",
      );
      assert.ok(!real.includes("node_modules"), "the resolved spelling never names the link");
    }));

  it("over a real directory both spellings name the same resolved path", () =>
    inScratch(async (dir) => {
      put(dir, join("node_modules", "@play-rho", "std", "std", "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const walked = installedStdRoot(dir);
      const real = installedStdRoot(dir, true);
      assert.ok(walked !== null && real !== null);
      // Each spelling is its own route to the one directory: the walked
      // spelling is the input path, the real spelling is realpathSync of it
      // (which on some hosts prefixes the input's own symlinked parents).
      assert.equal(real, realpathSync(walked).split("\\").join("/"));
    }));

  it("real=true is null when the package is not installed", () =>
    inScratch(async (dir) => {
      assert.equal(installedStdRoot(dir, true), null);
    }));
});

describe("nodeModulesPackageRoot: the walk's boundary", () => {
  it("walks UP through directories without their own node_modules", () =>
    inScratch(async (dir) => {
      put(dir, join("node_modules", "@play-rho", "std", "std", "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const deep = join(dir, "deep", "a", "b");
      mkdirSync(deep, { recursive: true });
      assert.equal(
        nodeModulesPackageRoot(deep, "@play-rho/std"),
        `${dir.split("\\").join("/")}/node_modules/@play-rho/std`,
        "the nearest install at or above the start answers",
      );
    }));

  it("a subtree beside the install does not answer for it", () =>
    inScratch(async (dir) => {
      // The install lives under ns1; ns2 is a SIBLING subtree — walking up
      // from it never crosses into ns1, so the walk is null all the way.
      put(dir, join("ns1", "node_modules", "@play-rho", "std", "std", "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const ns2 = join(dir, "ns2", "leaf");
      mkdirSync(ns2, { recursive: true });
      assert.equal(nodeModulesPackageRoot(ns2, "@play-rho/std"), null);
      assert.equal(installedStdRoot(ns2), null);
      // From inside ns1 the same walk answers.
      const inside = join(dir, "ns1", "app");
      mkdirSync(inside, { recursive: true });
      assert.ok(nodeModulesPackageRoot(inside, "@play-rho/std") !== null);
    }));
});
