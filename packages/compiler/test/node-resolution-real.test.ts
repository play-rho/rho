import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeModulesPackageRoot } from "../src/node/resolution.js";

/**
 * The node_modules walk's boundary laws over a real disk. The walk answers
 * with the walked spelling — the path as the input spelled it, link
 * segments included; a host that needs the filesystem-resolved spelling
 * runs its own realpathSync over the answer (the CLI's scope shaping does).
 * The walk itself refuses to answer for a subtree that merely SITS beside
 * an install: only a node_modules at or above the starting directory
 * counts.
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

describe("nodeModulesPackageRoot: the walk's boundary", () => {
  it("walks UP through directories without their own node_modules", () =>
    inScratch(async (dir) => {
      put(dir, join("node_modules", "@play-rho", "std", "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const deep = join(dir, "deep", "a", "b");
      mkdirSync(deep, { recursive: true });
      assert.equal(
        nodeModulesPackageRoot(deep, "@play-rho/std"),
        `${dir.split("\\").join("/")}/node_modules/@play-rho/std`,
        "the nearest install at or above the start answers",
      );
    }));

  it("answers a symlinked package with the link's own spelling", () =>
    inScratch(async (dir) => {
      // The package directory lives OUTSIDE the app's node_modules; the
      // install is a symlink to it (the layout a linked workspace leaves).
      const target = join(dir, "real-std");
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const app = join(dir, "app");
      const pkgDir = join(app, "node_modules", "@play-rho", "std");
      mkdirSync(join(pkgDir, ".."), { recursive: true });
      // The install IS the link: the package directory answers through the
      // symlink, and the walk reports the link's own spelling.
      symlinkSync(target, pkgDir, "dir");

      const walked = nodeModulesPackageRoot(app, "@play-rho/std");
      assert.ok(walked !== null, "the symlinked install answers");
      assert.equal(walked, `${app.split("\\").join("/")}/node_modules/@play-rho/std`);
      assert.ok(walked.includes("app/node_modules"), "the answer names the link");
    }));

  it("a subtree beside the install does not answer for it", () =>
    inScratch(async (dir) => {
      // The install lives under ns1; ns2 is a SIBLING subtree — walking up
      // from it never crosses into ns1, so the walk is null all the way.
      put(dir, join("ns1", "node_modules", "@play-rho", "std", "tiny.rho"), "pub fn five() -> i32 { 5 }\n");
      const ns2 = join(dir, "ns2", "leaf");
      mkdirSync(ns2, { recursive: true });
      assert.equal(nodeModulesPackageRoot(ns2, "@play-rho/std"), null);
      // From inside ns1 the same walk answers.
      const inside = join(dir, "ns1", "app");
      mkdirSync(inside, { recursive: true });
      assert.ok(nodeModulesPackageRoot(inside, "@play-rho/std") !== null);
    }));
});
