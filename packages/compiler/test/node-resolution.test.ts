/**
 * The node_modules legs of the import law, over a real disk and real npm.
 *
 * The project driver routes `name/…` imports through the dependency tables
 * its host hands in; for npm-packaged rho the hosts build those tables with
 * `@play-rho/compiler/node`'s walks. These tests pin the walks and the
 * routing they feed, on a temp project laid out exactly as an install
 * leaves it:
 *
 * - the installed `@play-rho/std` answers `import "std/x";` — a project
 *   that installed the package (a pinned older version, say) compiles
 *   against it, not against a std the toolchain would bundle (which this
 *   suite registers nowhere: the only std in play is the installed one);
 * - the precedence law around it: an explicit manifest std entry still
 *   outranks the installed package, and the nearest node_modules wins;
 * - `installedStdRoot` answers the installed package root (the units ship
 *   at the package root, the npm layout law; the pre-package-law layout —
 *   units under `std/` — still answers), and is null without the package
 *   or its units;
 * - a third-party rho npm package — packed with `npm pack`, installed with
 *   `npm install` from the tarball — resolves `pkg/module` and
 *   `pkg/sub/module` under the installed package root and compiles;
 * - the shared laws hold unchanged: a local file that answers beside a
 *   dependency route is the ambiguity error, and an undeclared
 *   `name/module` import is the cannot-resolve error, its message now
 *   naming the declaration law.
 *
 * npm runs for real (pack + install from the tarball, offline) — installing
 * is npm's job, and the proof should be npm's own.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileProject,
  instantiateRho,
  type ProjectOptions,
  type ProjectScope,
} from "../src/index.js";
import { installedStdRoot, nodeModulesPackageRoot } from "../src/node/resolution.js";

/** A temp directory removed when the body returns. */
async function inScratch(body: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "rho-nmres-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Write `relPath` under `dir`, creating parents. */
function put(dir: string, relPath: string, text: string): string {
  const full = join(dir, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  return full;
}

/** The disk law: an import as written against its file's directory, rooted candidates as-is. */
function diskResolve(path: string, importingFile: string): string | null {
  const joined = path.startsWith("/") ? path : joinSlash(dirOf(importingFile), path);
  try {
    return readFileSync(joined, "utf8");
  } catch {
    return null;
  }
}

function dirOf(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut === -1 ? "" : path.slice(0, cut);
}

function joinSlash(dir: string, path: string): string {
  return `${dir.length > 0 ? `${dir}/` : ""}${path}`;
}

/** Compile+run one temp project the way a host would: disk resolver, host-built scopes. */
async function run(entryPath: string, scopes: ProjectScope[]): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(readFileSync(entryPath, "utf8"), {
    path: entryPath,
    resolve: diskResolve,
    scopes,
  });
  assert.ok(
    project.result.ok,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.ok(project.result.wasm, "expected wasm output");
  const instance = await instantiateRho(project.result.wasm.slice());
  const mainFn = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = mainFn();
  return { value, live: live() };
}

/** The std dependency a host registers for `fromDir` when the package is installed. */
function stdScope(dir: string): ProjectScope {
  const root = installedStdRoot(dir);
  assert.ok(root !== null, "expected @play-rho/std installed above " + dir);
  return { dir, dependencies: [{ name: "std", root }] };
}

describe("node_modules resolution: the installed std", () => {
  it("import \"std/x\" compiles against the installed @play-rho/std and runs", async () => {
    await inScratch(async (dir) => {
      // The package the install left behind: units at the package root
      // (the npm layout law), one tiny unit.
      put(dir, join("node_modules", "@play-rho", "std", "tiny.rho"), [
        "pub fn five() -> i32 {",
        "  6",
        "}",
        "",
      ].join("\n"));
      const entry = put(dir, "main.rho", [
        'import "std/tiny";',
        "",
        "fn main() -> i32 {",
        "  tiny.five()",
        "}",
        "",
      ].join("\n"));
      const { value, live } = await run(entry, [stdScope(dir)]);
      assert.equal(value, 6, "the installed unit answered, not any bundled one");
      assert.equal(live, 0);
    });
  });

  it("an explicit manifest std entry outranks the installed package", async () => {
    await inScratch(async (dir) => {
      put(dir, join("node_modules", "@play-rho", "std", "tiny.rho"), "pub fn five() -> i32 { 6 }\n");
      put(dir, "vendor/std/tiny.rho", "pub fn five() -> i32 { 7 }\n");
      const entry = put(dir, "main.rho", 'import "std/tiny";\nfn main() -> i32 { tiny.five() }\n');
      // The scope table the host builds when rho.toml declares
      // [dependencies] std = "vendor/std.rho": the explicit entry only — the
      // builtin (installed or bundled) steps aside.
      const scopes: ProjectScope[] = [
        { dir, dependencies: [{ name: "std", root: `${dir}/vendor/std` }] },
      ];
      const { value } = await run(entry, scopes);
      assert.equal(value, 7, "the manifest's own std won");
    });
  });

  it("the nearest node_modules wins", async () => {
    await inScratch(async (dir) => {
      put(dir, join("node_modules", "@play-rho", "std", "tiny.rho"), "pub fn five() -> i32 { 60 }\n");
      const project = join(dir, "project");
      put(project, join("node_modules", "@play-rho", "std", "tiny.rho"), "pub fn five() -> i32 { 61 }\n");
      const entry = put(project, "main.rho", 'import "std/tiny";\nfn main() -> i32 { tiny.five() }\n');
      const root = installedStdRoot(project);
      assert.ok(root !== null && root.endsWith("project/node_modules/@play-rho/std"), root ?? "null");
      const { value } = await run(entry, [stdScope(project)]);
      assert.equal(value, 61);
    });
  });

  it("installedStdRoot is null without the package, and without its units", () => {
    return inScratch((dir) => {
      assert.equal(installedStdRoot(dir), null);
      // The package present but without any units — neither at the root
      // nor under the legacy std/ directory: the layout law is not met,
      // the leg does not answer.
      put(dir, join("node_modules", "@play-rho", "std", "package.json"), '{"name":"@play-rho/std"}');
      assert.equal(installedStdRoot(dir), null);
    });
  });

  it("the pre-package-law layout (units under std/) still answers", async () => {
    await inScratch(async (dir) => {
      put(dir, join("node_modules", "@play-rho", "std", "std", "tiny.rho"), "pub fn five() -> i32 { 6 }\n");
      const entry = put(dir, "main.rho", 'import "std/tiny";\nfn main() -> i32 { tiny.five() }\n');
      const root = installedStdRoot(dir);
      assert.ok(root !== null && root.endsWith("node_modules/@play-rho/std/std"), root ?? "null");
      const { value } = await run(entry, [stdScope(dir)]);
      assert.equal(value, 6, "the legacy layout's unit answered");
    });
  });
});

describe("node_modules resolution: the walks", () => {
  it("nodeModulesPackageRoot resolves scoped names and the nearest install", () => {
    return inScratch((dir) => {
      assert.equal(nodeModulesPackageRoot(dir, "words"), null);
      put(dir, join("node_modules", "words", "package.json"), "{}");
      const inner = join(dir, "app");
      put(inner, join("node_modules", "words", "package.json"), "{}");
      put(dir, join("node_modules", "@play-rho", "cli", "package.json"), "{}");
      assert.equal(nodeModulesPackageRoot(dir, "words"), `${dir}/node_modules/words`);
      assert.equal(nodeModulesPackageRoot(inner, "words"), `${inner}/node_modules/words`);
      assert.equal(nodeModulesPackageRoot(dir, "@play-rho/cli"), `${dir}/node_modules/@play-rho/cli`);
      assert.equal(nodeModulesPackageRoot(dir, "absent"), null);
    });
  });
});

describe("node_modules resolution: a third-party rho npm package", () => {
  /** The package sources: one root module, one subdirectory module. */
  const PKG_JSON = {
    name: "rho-nmres-pkg",
    version: "1.0.0",
    description: "a rho source package for the resolution test",
    license: "MIT",
    files: ["math.rho", "extra/"],
  };

  function writePackage(pkgDir: string): void {
    put(pkgDir, "package.json", JSON.stringify(PKG_JSON, null, 2) + "\n");
    put(pkgDir, "math.rho", [
      "// title: arithmetic the package ships",
      "",
      "pub fn triple(n: i32) -> i32 {",
      "  n * 3",
      "}",
      "",
    ].join("\n"));
    put(pkgDir, join("extra", "shift.rho"), [
      "pub fn left(n: i32, k: i32) -> i32 {",
      "  n << k",
      "}",
      "",
    ].join("\n"));
  }

  /** npm pack the package dir, npm install the tarball into `consumer`. */
  function install(pkgDir: string, consumer: string): void {
    // Both npm calls keep their cache beside the consumer, under the test's
    // own scratch dir: a hermetic run never needs a writable ~/.npm (a
    // sandboxed or locked-down machine refuses it, and npm misreports the
    // refusal as root-owned cache files).
    const env = { ...process.env, npm_config_cache: join(consumer, "..", "npm-cache") };
    const packed = spawnSync("npm", ["pack", "--pack-destination", consumer], {
      cwd: pkgDir,
      encoding: "utf8",
      env,
    });
    assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
    const tarball = join(consumer, `rho-nmres-pkg-1.0.0.tgz`);
    const installed = spawnSync(
      "npm",
      ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", tarball],
      { cwd: consumer, encoding: "utf8", env },
    );
    assert.equal(installed.status, 0, `npm install failed: ${installed.stderr}`);
  }

  it("a packed tarball, npm-installed, resolves pkg/module and pkg/sub/module", async () => {
    await inScratch(async (dir) => {
      const pkgDir = join(dir, "the-pkg");
      const consumer = join(dir, "consumer");
      mkdirSync(consumer, { recursive: true });
      writePackage(pkgDir);
      writeFileSync(join(consumer, "package.json"), JSON.stringify({
        name: "the-consumer",
        private: true,
      }, null, 2) + "\n");
      // The manifest, as the consumer writes it — the declaration lives
      // here while npm does the installing; the test builds the scope the
      // way the CLI's walk does (the CLI-side laws are pinned in its own
      // suite, through the real command).
      put(consumer, "rho.toml", [
        "[package]",
        'name = "the-consumer"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'rho-nmres-pkg = { npm = "^1.0.0" }',
        "",
      ].join("\n"));
      install(pkgDir, consumer);

      const entry = put(consumer, "src/main.rho", [
        'import "rho-nmres-pkg/math";',
        'import "rho-nmres-pkg/extra/shift";',
        "",
        "fn main() -> i32 {",
        "  math.triple(shift.left(1, 1))",
        "}",
        "",
      ].join("\n"));
      const pkgRoot = nodeModulesPackageRoot(consumer, "rho-nmres-pkg");
      assert.ok(pkgRoot !== null, "the install landed under node_modules");
      const scopes: ProjectScope[] = [
        { dir: consumer, dependencies: [{ name: "rho-nmres-pkg", root: pkgRoot! }] },
      ];
      const { value, live } = await run(entry, scopes);
      assert.equal(value, 6, "math.triple(shift.left(1, 1))");
      assert.equal(live, 0);
    });
  });

  it("a local file that answers beside the package route stays an ambiguity error", () => {
    return inScratch((dir) => {
      const consumer = dir;
      put(consumer, join("node_modules", "rho-nmres-pkg", "math.rho"), "pub fn triple(n: i32) -> i32 { 3 }\n");
      // The same path answers locally: the candidate law makes no
      // exception for installed packages.
      put(consumer, join("rho-nmres-pkg", "math.rho"), "pub fn triple(n: i32) -> i32 { 9 }\n");
      const entry = put(consumer, "main.rho", 'import "rho-nmres-pkg/math";\nfn main() -> i32 { 0 }\n');
      const project = compileProject(readFileSync(entry, "utf8"), {
        path: entry,
        resolve: diskResolve,
        scopes: [{ dir: consumer, dependencies: [{ name: "rho-nmres-pkg", root: `${consumer}/node_modules/rho-nmres-pkg` }] }],
      });
      assert.equal(project.result.ok, false);
      assert.ok(
        project.result.diagnostics.some(
          (d) => d.severity === "error" && d.message.includes("is ambiguous"),
        ),
        `expected the ambiguity error: ${JSON.stringify(project.result.diagnostics.map((d) => d.message))}`,
      );
    });
  });

  it("an undeclared name/module import names the declaration law", () => {
    return inScratch((dir) => {
      const entry = put(dir, "main.rho", 'import "ghost/mod";\nfn main() -> i32 { 0 }\n');
      const project = compileProject(readFileSync(entry, "utf8"), {
        path: entry,
        resolve: diskResolve,
        scopes: [{ dir, dependencies: [] }],
      });
      assert.equal(project.result.ok, false);
      const diag = project.result.diagnostics.find((d) => d.message.startsWith("cannot resolve import 'ghost/mod'"));
      assert.ok(diag, `expected the cannot-resolve error: ${JSON.stringify(project.result.diagnostics.map((d) => d.message))}`);
      assert.ok(
        diag!.message.includes(
        "add 'ghost = { version = \"...\" }' (an npm package, then run 'npm install ghost') or 'ghost = \"vendor/ghost\"' (a local path) to rho.toml's [dependencies]",
      ),
        diag!.message,
      );
    });
  });
});
