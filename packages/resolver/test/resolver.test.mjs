/**
 * The shared resolver's contract, as unit tests over its own API: the
 * authoring grammar's spellings and refusals, the route resolution (hoisted
 * and nested installs, physical origin, configured source roots, readonly
 * status) against fabricated trees, and the publication projection's shape,
 * conflicts and drift law.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadAuthoringManifest,
  ManifestError,
  mergeAuthoredSurface,
  normalizePackageSource,
  parseDependenciesGrammar,
  publicationProjection,
  resolveDependency,
  syncState,
} from "../dist/index.js";

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-resolver-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Write a file, creating parent directories. */
function put(dir, relPath, text) {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

function dirname(p) {
  return p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) || p.length);
}

describe("the authoring grammar", () => {
  it("parses the three dependency spellings", () => {
    const dependencies = parseDependenciesGrammar("rho.toml", "/proj", {
      std: { package: "@play-rho/std", version: "^0.1.0" },
      words: { version: "^4.0.0" },
      geom: "vendor/geom",
    });
    assert.deepEqual(
      dependencies.map((d) => [d.route, d.kind, d.packageName, d.version, d.path]),
      [
        ["std", "registry", "@play-rho/std", "^0.1.0", undefined],
        ["words", "registry", "words", "^4.0.0", undefined],
        ["geom", "path", undefined, undefined, "vendor/geom"],
      ],
    );
  });

  it("keeps the package defaulting to the route, and the npm spelling naming both", () => {
    const dependencies = parseDependenciesGrammar("rho.toml", "/proj", {
      words: { version: "^4.0.0" },
      "@rho-libs/graphics": { npm: "^0.1.0" },
    });
    assert.equal(dependencies[0].packageName, "words");
    assert.equal(dependencies[0].route, "words");
    assert.equal(dependencies[1].packageName, "@rho-libs/graphics");
    assert.equal(dependencies[1].route, "graphics");
  });

  it("refuses a boolean dependency value: an entry names a dependency root or it drops", () => {
    for (const value of [false, true]) {
      assert.throws(
        () => parseDependenciesGrammar("rho.toml", "/proj", { std: value, geom: "vendor/geom" }),
        (err) =>
          err instanceof ManifestError &&
          /names no dependency root/.test(err.message) &&
          /spell the path or package the route resolves under, or drop the entry/.test(err.message),
      );
    }
  });

  it("refuses a scoped key in the route grammar with the package fix", () => {
    assert.throws(
      () => parseDependenciesGrammar("rho.toml", "/proj", { "@scope/pkg": { version: "^1.0.0" } }),
      (err) => err instanceof ManifestError && /spell 'pkg = \{ package = "@scope\/pkg", version = "..." \}'/.test(err.message),
    );
  });

  it("refuses a table spelling its keys without a range, or with a bad package name", () => {
    assert.throws(
      () => parseDependenciesGrammar("rho.toml", "/proj", { words: { package: "words" } }),
      (err) => err instanceof ManifestError && /must spell a version range/.test(err.message),
    );
    assert.throws(
      () => parseDependenciesGrammar("rho.toml", "/proj", { words: { package: "words", version: "" } }),
      (err) => err instanceof ManifestError && /'version' must be a non-empty quoted version range/.test(err.message),
    );
    assert.throws(
      () => parseDependenciesGrammar("rho.toml", "/proj", { words: { version: "^1.0.0", extra: "x" } }),
      (err) => err instanceof ManifestError && /accepts only the 'package' and 'version' keys/.test(err.message),
    );
    assert.throws(
      () => parseDependenciesGrammar("rho.toml", "/proj", { words: { package: "@incomplete", version: "^1.0.0" } }),
      (err) => err instanceof ManifestError && /invalid npm package name '@incomplete'/.test(err.message),
    );
    assert.throws(
      () => parseDependenciesGrammar("rho.toml", "/proj", { words: { npm: "^1.0.0", version: "^2.0.0" } }),
      (err) => err instanceof ManifestError && /mixes the two table spellings/.test(err.message),
    );
  });

  it("keeps the path spelling's lexical laws", () => {
    for (const value of ["", "path:x", "file:x", "/abs", "../up"]) {
      assert.throws(
        () => parseDependenciesGrammar("rho.toml", "/proj", { geom: value }),
        (err) => err instanceof ManifestError,
        `the value '${value}' must refuse`,
      );
    }
  });

  it("normalizes the source root and refuses absolute or climbing spellings", () => {
    assert.equal(normalizePackageSource("rho.toml", "rho"), "rho");
    assert.equal(normalizePackageSource("rho.toml", "./src/"), "src");
    assert.equal(normalizePackageSource("rho.toml", "."), ".");
    assert.throws(
      () => normalizePackageSource("rho.toml", "/abs"),
      (err) => err instanceof ManifestError && /the source root is a directory inside the package/.test(err.message),
    );
    assert.throws(
      () => normalizePackageSource("rho.toml", "../out"),
      (err) => err instanceof ManifestError && /must not climb out of the package/.test(err.message),
    );
    // The empty spelling: the refusal's cure names the default.
    assert.throws(
      () => normalizePackageSource("rho.toml", ""),
      (err) =>
        err instanceof ManifestError &&
        err.message ===
          'rho.toml: invalid source \'\' — the source root is a directory inside the package, relative to rho.toml (the default is "src")',
    );
    assert.throws(
      () => normalizePackageSource("rho.toml", 5),
      (err) => err instanceof ManifestError && /must be a quoted relative directory/.test(err.message),
    );
  });

  it("reads the authoring entries off a manifest, leaving other tables unjudged", () =>
    inScratch((dir) => {
      put(
        dir,
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.2.0"',
          'source = "rho"',
          'entry = "rho/main.rho"',
          "",
          "[dependencies]",
          'geom = "vendor/geom"',
          "",
          "[build]",
          'oom = "hook"',
          "",
        ].join("\n"),
      );
      // The manifest is well-formed: the configured source root exists as
      // the directory the entry names.
      put(dir, "rho/main.rho", "fn main() -> i32 { 0 }\n");
      const manifest = loadAuthoringManifest(join(dir, "rho.toml"));
      assert.equal(manifest.pkg.name, "app");
      assert.equal(manifest.pkg.version, "0.2.0");
      assert.equal(manifest.pkg.source, "rho");
      assert.equal(manifest.pkg.entry, "rho/main.rho");
      assert.deepEqual(manifest.dependencies.map((d) => d.route), ["geom"]);
    }));

  it("the DEFAULT source root is not a claim: the reader accepts its absence", () =>
    inScratch((dir) => {
      // No `source` key spelled: the default `src` stands unvalidated — the
      // filesystem law is the AUTHOR's claim, checked where the author made
      // it (the spelled key's own load). The manifest-only project (build
      // features or dependencies around bare files beside rho.toml) is a
      // real shape the reader must keep serving; a consumer that needs the
      // sources answers through the projection's sourceRoot when it reads.
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      const manifest = loadAuthoringManifest(join(dir, "rho.toml"));
      assert.equal(manifest.pkg.source, "src");
      assert.equal(manifest.pkg.name, "app");
    }));
});

describe("route resolution", () => {
  it("resolves a registry dependency hoisted above the project, reading its source root", () =>
    inScratch((dir) => {
      put(dir, "node_modules/@alice/rho-std/rho.toml", '[package]\nname = "@alice/rho-std"\nversion = "1.0.0"\n');
      put(dir, "node_modules/@alice/rho-std/src/units.rho", "pub fn one() -> i32 { 1 }\n");
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      const resolved = resolveDependency(join(dir, "app"), {
        key: "std",
        route: "std",
        kind: "registry",
        spelling: "package",
        packageName: "@alice/rho-std",
        version: "^1.0.0",
      });
      assert.equal(resolved.packageName, "@alice/rho-std");
      assert.equal(resolved.origin, "registry");
      assert.equal(resolved.root, `${dir.split("\\").join("/")}/node_modules/@alice/rho-std`);
      assert.equal(resolved.source, "src");
      assert.equal(resolved.sourceRoot, `${dir.split("\\").join("/")}/node_modules/@alice/rho-std/src`);
      assert.equal(resolved.readonly, true);
    }));

  it("a nested install shadows a hoisted one, and a symlinked install is workspace material", () =>
    inScratch((dir) => {
      // The authored tree a workspace link points at.
      const authored = join(dir, "packages", "lib");
      put(authored, "rho.toml", '[package]\nname = "lib"\nversion = "1.0.0"\nsource = "lib-src"\n');
      put(authored, "lib-src/unit.rho", "pub fn two() -> i32 { 2 }\n");
      // A hoisted decoy: the nested install must win.
      put(dir, "node_modules/lib/rho.toml", '[package]\nname = "lib"\nversion = "0.0.1"\n');
      put(dir, "app/node_modules/lib/rho.toml", '[package]\nname = "lib"\nversion = "1.0.0"\nsource = "lib-src"\n');
      // The nested copy links into the authored tree: workspace origin.
      rmSync(join(dir, "app", "node_modules", "lib"), { recursive: true, force: true });
      symlinkSync(authored, join(dir, "app", "node_modules", "lib"), "dir");

      const resolved = resolveDependency(join(dir, "app"), {
        key: "lib",
        route: "lib",
        kind: "registry",
        spelling: "package",
        packageName: "lib",
        version: "^1.0.0",
      });
      // The canonical spelling goes through the filesystem, so the expected
      // authored path resolves the same way the resolver's does.
      const authoredReal = realpathSync(authored).split("\\").join("/");
      assert.equal(resolved.root, `${dir.split("\\").join("/")}/app/node_modules/lib`);
      assert.equal(resolved.canonicalRoot, authoredReal);
      assert.equal(resolved.origin, "workspace");
      assert.equal(resolved.source, "lib-src");
      // The source root hangs off `root` — the spelling the consuming host
      // passes to the compiler — while the canonical root is the identity.
      assert.equal(resolved.sourceRoot, `${dir.split("\\").join("/")}/app/node_modules/lib/lib-src`);
      assert.equal(resolved.readonly, true);
    }));

  it("a workspace link onto a manifest-less tree refuses: only rho.toml opts a package into rho source imports", () =>
    inScratch((dir) => {
      // The authored tree the link points at carries no rho.toml: however
      // the install spelled it (here a workspace-style link), the route
      // law's entry gate refuses — the files are never their own
      // declaration.
      const authored = join(dir, "packages", "plain");
      put(authored, "unit.rho", "pub fn two() -> i32 { 2 }\n");
      mkdirSync(join(dir, "app", "node_modules"), { recursive: true });
      symlinkSync(authored, join(dir, "app", "node_modules", "plain"), "dir");
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');

      assert.throws(
        () =>
          resolveDependency(join(dir, "app"), {
            key: "plain",
            route: "plain",
            kind: "registry",
            spelling: "package",
            packageName: "plain",
            version: "^1.0.0",
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'plain' ({ version = \"^1.0.0\" }) resolves to") &&
          err.message.includes("carries no rho.toml") &&
          err.message.includes("only a package whose root carries rho.toml enters the rho source graph") &&
          err.message.includes("consume it from JS/TS through its package.json exports"),
      );
    }));

  it("a store link inside the node_modules tree stays registry material, not workspace", () =>
    inScratch((dir) => {
      // A pnpm-style layout: the package's bits sit in a store that is still
      // under node_modules, and the visible name is a symlink to them. The
      // link escapes the NAME but not the TREE, so the bits are installed
      // material — registry origin, readonly — not an authored workspace
      // package.
      put(dir, "node_modules/.store/words/rho.toml", '[package]\nname = "words"\nversion = "1.0.0"\n');
      put(dir, "node_modules/.store/words/src/case.rho", "pub fn shout(s: string) -> string { s }\n");
      symlinkSync(join(dir, "node_modules", ".store", "words"), join(dir, "node_modules", "words"), "dir");
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      const resolved = resolveDependency(join(dir, "app"), {
        key: "words",
        route: "words",
        kind: "registry",
        spelling: "package",
        packageName: "words",
        version: "^1.0.0",
      });
      assert.equal(resolved.origin, "registry");
      assert.equal(resolved.readonly, true);
      // The root is the spelling the install laid out; the canonical root
      // stays inside node_modules — the fact the origin law reads. (The
      // scratch's own prefix may itself be a symlink; the expectation goes
      // through the filesystem the same way the resolver's does.)
      const storeReal = realpathSync(join(dir, "node_modules", ".store", "words")).split("\\").join("/");
      assert.equal(resolved.root, `${dir.split("\\").join("/")}/node_modules/words`);
      assert.equal(resolved.canonicalRoot, storeReal);
      assert.equal(resolved.source, "src");
    }));

  it("a path dependency resolves in place as file origin, authored and writable", () =>
    inScratch((dir) => {
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      put(dir, "app/vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\nsource = "."\n');
      put(dir, "app/vendor/geom/vec.rho", "pub fn three() -> i32 { 3 }\n");
      const resolved = resolveDependency(join(dir, "app"), {
        key: "geom",
        route: "geom",
        kind: "path",
        spelling: "path",
        path: "vendor/geom",
        root: join(dir, "app", "vendor", "geom"),
      });
      assert.equal(resolved.origin, "file");
      assert.equal(resolved.packageName, "");
      assert.equal(resolved.readonly, false);
      // The target's own rho.toml is the law: `source = "."` reads the
      // flat layout, and the root the target declares is its source root.
      assert.equal(resolved.source, ".");
      assert.equal(resolved.sourceRoot, `${dir.split("\\").join("/")}/app/vendor/geom`);
    }));

  it("a manifest-less path target refuses, naming the path and the cures", () =>
    inScratch((dir) => {
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      put(dir, "app/vendor/geom/vec.rho", "pub fn three() -> i32 { 3 }\n");
      assert.throws(
        () =>
          resolveDependency(join(dir, "app"), {
            key: "geom",
            route: "geom",
            kind: "path",
            spelling: "path",
            path: "vendor/geom",
            root: join(dir, "app", "vendor", "geom"),
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'geom' path 'vendor/geom' resolves to") &&
          err.message.includes("carries no rho.toml") &&
          err.message.includes("give the package a rho.toml"),
      );
    }));

  it("a compiled-only JS package named as a rho dependency route refuses with the cure; JS consumption is the other door", () =>
    inScratch((dir) => {
      // The `rho build --lib` artifact set, installed: wasm, glue, typed
      // declarations and a complete package.json whose exports aim at the
      // emitted artifacts — and no rho.toml anywhere. This is the JS-only
      // shape the acceptance names: it serves JavaScript consumers through
      // its exports (that side is pinned end to end by the consumer and
      // isolated-consumer gates, tools/libpack.test.mjs and
      // tools/isolated-consumer.test.mjs — the same tarball installs,
      // typechecks strict and runs under Node), and rho source imports
      // refuse it.
      put(
        dir,
        "node_modules/compiledlib/package.json",
        JSON.stringify({
          name: "compiledlib",
          version: "1.0.0",
          type: "module",
          exports: { ".": "./glue.js" },
          files: ["glue.js", "compiledlib.wasm", "compiledlib.d.ts"],
        }) + "\n",
      );
      put(dir, "node_modules/compiledlib/compiledlib.wasm", "\0asm\n");
      put(dir, "node_modules/compiledlib/glue.js", "export function answer() { return 42; }\n");
      put(dir, "node_modules/compiledlib/compiledlib.d.ts", "export function answer(): number;\n");
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');

      assert.throws(
        () =>
          resolveDependency(join(dir, "app"), {
            key: "compiledlib",
            route: "compiledlib",
            kind: "registry",
            spelling: "package",
            packageName: "compiledlib",
            version: "^1.0.0",
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'compiledlib' ({ version = \"^1.0.0\" }) resolves to") &&
          err.message.includes("/node_modules/compiledlib', which carries no rho.toml") &&
          err.message.includes("give the package a rho.toml (its identity and source root) to consume it from rho source") &&
          err.message.includes("consume it from JS/TS through its package.json exports instead of a rho dependency route"),
      );
    }));

  it("a compiled-only artifact set a path dependency links resolves opaque to sources", () =>
    inScratch((dir) => {
      // The linked shape: `rho build --lib`'s artifacts staged inside the
      // consumer's tree (wasm beside its abi.json and the consumer
      // skeleton), no rho.toml, no `.rho` source under the root. The route
      // is the link flow's transport — never a rho source import — so the
      // entry gate passes it with the package root as its (unused) source
      // root, and the consumer's build links the doors.
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      mkdirSync(join(dir, "app", "packages", "image"), { recursive: true });
      writeFileSync(join(dir, "app", "packages", "image", "image.wasm"), "\0asm\n");
      writeFileSync(join(dir, "app", "packages", "image", "image.abi.json"), JSON.stringify({ memory: { staticDataBase: 1048576, heapStart: 1048576 } }) + "\n");
      writeFileSync(join(dir, "app", "packages", "image", "package.json"), JSON.stringify({ name: "image", version: "1.0.0", type: "module" }) + "\n");
      const resolved = resolveDependency(join(dir, "app"), {
        key: "image",
        route: "image",
        kind: "path",
        spelling: "path",
        path: "packages/image",
        root: join(dir, "app", "packages", "image"),
      });
      assert.equal(resolved.origin, "file");
      assert.equal(resolved.readonly, false);
      assert.equal(resolved.source, ".");
      assert.equal(resolved.sourceRoot, `${dir.split("\\").join("/")}/app/packages/image`);
    }));

  it("a missing install is the error, naming the install step in the spelling declared", () =>
    inScratch((dir) => {
      put(dir, "app/rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\n');
      assert.throws(
        () =>
          resolveDependency(join(dir, "app"), {
            key: "words",
            route: "words",
            kind: "registry",
            spelling: "package",
            packageName: "words",
            version: "^4.0.0",
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'words' ({ version = \"^4.0.0\" }) is not installed") &&
          err.message.includes("npm install words"),
      );
      assert.throws(
        () =>
          resolveDependency(join(dir, "app"), {
            key: "std",
            route: "std",
            kind: "registry",
            spelling: "package",
            packageName: "@alice/rho-std",
            version: "^1.0.0",
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'std' ({ package = \"@alice/rho-std\", version = \"^1.0.0\" }) is not installed") &&
          err.message.includes("npm install @alice/rho-std"),
      );
      assert.throws(
        () =>
          resolveDependency(join(dir, "app"), {
            key: "words",
            route: "words",
            kind: "registry",
            spelling: "npm",
            packageName: "words",
            version: "^4.0.0",
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'words' ({ npm = \"^4.0.0\" }) is not installed"),
      );
    }));
});

describe("the publication projection", () => {
  const DEPS = [
    { key: "std", route: "std", kind: "registry", spelling: "package", packageName: "@play-rho/std", version: "^0.1.0" },
    { key: "words", route: "words", kind: "registry", spelling: "package", packageName: "words", version: "^4.0.0" },
    { key: "geom", route: "geom", kind: "path", spelling: "path", path: "vendor/geom", root: "/proj/vendor/geom" },
  ];

  it("projects identity, actual npm names with the author's ranges, and the files list", () => {
    const { json, fields } = publicationProjection({
      name: "app",
      version: "0.2.0",
      source: "src",
      manifestDir: "/proj",
      dependencies: DEPS,
    });
    const doc = JSON.parse(json);
    assert.equal(doc.name, "app");
    assert.equal(doc.version, "0.2.0");
    assert.equal(doc.description, "rho package app");
    assert.equal(doc.license, "UNLICENSED");
    assert.deepEqual(doc.dependencies, {
      "@play-rho/std": "^0.1.0",
      words: "^4.0.0",
      geom: "file:vendor/geom",
    });
    assert.ok(fields.files.includes("rho.toml"));
    assert.ok(fields.files.includes("src"));
    assert.ok(fields.files.includes("vendor/geom"));
    assert.ok(!("exports" in doc));
    assert.ok(!("rho" in doc));
    assert.ok(json.endsWith("\n"));
  });

  it("spells the authored description and license, and lists README and LICENSE when they exist", () =>
    inScratch((dir) => {
      put(dir, "README.md", "# app\n");
      put(dir, "LICENSE", "MIT\n");
      const { fields } = publicationProjection({
        name: "app",
        version: "0.2.0",
        description: "an ordinary rho package",
        license: "MIT",
        source: "src",
        manifestDir: dir,
        dependencies: [],
      });
      assert.equal(fields.description, "an ordinary rho package");
      assert.equal(fields.license, "MIT");
      assert.deepEqual(fields.files, ["rho.toml", "src", "README.md", "LICENSE"]);
    }));

  it("a source root at the package root lists the source entries, not the whole root", () =>
    inScratch((dir) => {
      put(dir, "unit.rho", "pub fn one() -> i32 { 1 }\n");
      put(dir, "sub/inner.rho", "pub fn two() -> i32 { 2 }\n");
      put(dir, "target/app.wasm", "not a source\n");
      put(dir, "notes.txt", "not a source\n");
      const { fields } = publicationProjection({
        name: "app",
        version: "0.1.0",
        source: ".",
        manifestDir: dir,
        dependencies: [],
      });
      assert.deepEqual(fields.files, ["rho.toml", "sub", "unit.rho"]);
    }));

  it("refuses conflicting ranges for one package mapped by several routes", () => {
    assert.throws(
      () =>
        publicationProjection({
          name: "app",
          version: "0.1.0",
          source: "src",
          manifestDir: "/proj",
          dependencies: [
            { key: "std", route: "std", kind: "registry", spelling: "package", packageName: "@play-rho/std", version: "^0.1.0" },
            { key: "core", route: "core", kind: "registry", spelling: "package", packageName: "@play-rho/std", version: "^0.2.0" },
          ],
        }),
      (err) =>
        err instanceof ManifestError &&
        err.message.includes("routes 'std' and 'core' all map to the package '@play-rho/std'") &&
        err.message.includes("'^0.1.0' and '^0.2.0'"),
    );
  });

  it("agrees several routes onto one package when the ranges match", () => {
    const { fields } = publicationProjection({
      name: "app",
      version: "0.1.0",
      source: "src",
      manifestDir: "/proj",
      dependencies: [
        { key: "std", route: "std", kind: "registry", spelling: "package", packageName: "@play-rho/std", version: "^0.1.0" },
        { key: "core", route: "core", kind: "registry", spelling: "package", packageName: "@play-rho/std", version: "^0.1.0" },
      ],
    });
    assert.deepEqual(fields.dependencies, { "@play-rho/std": "^0.1.0" });
  });

  it("refuses at the first disagreeing pair when three routes map to one package", () => {
    // The walk records each identity once; the third route is never seen —
    // the refusal names the first two routes and their two ranges.
    assert.throws(
      () =>
        publicationProjection({
          name: "app",
          version: "0.1.0",
          source: "src",
          manifestDir: "/proj",
          dependencies: [
            { key: "a", route: "a", kind: "registry", spelling: "package", packageName: "pkg", version: "^1.0.0" },
            { key: "b", route: "b", kind: "registry", spelling: "package", packageName: "pkg", version: "^1.1.0" },
            { key: "c", route: "c", kind: "registry", spelling: "package", packageName: "pkg", version: "^1.2.0" },
          ],
        }),
      (err) =>
        err instanceof ManifestError &&
        err.message.includes("routes 'a' and 'b' all map to the package 'pkg'") &&
        err.message.includes("'^1.0.0' and '^1.1.0'"),
    );
  });

  it("a vendored target's identity is its rho.toml name — one an installed package also claims refuses", () =>
    inScratch((dir) => {
      // The vendored directory publishes under the name its rho.toml
      // spells, and a registry dependency already maps that name: two
      // origins, one identity, ranges a semver and a file: — the conflict
      // law sees it exactly as it sees two disagreeing semver ranges.
      put(dir, "vendor/geom/rho.toml", '[package]\nname = "words"\nversion = "1.0.0"\n');
      assert.throws(
        () =>
          publicationProjection({
            name: "app",
            version: "0.1.0",
            source: "src",
            manifestDir: dir,
            dependencies: [
              { key: "words", route: "words", kind: "registry", spelling: "package", packageName: "words", version: "^4.0.0" },
              { key: "geom", route: "geom", kind: "path", spelling: "path", path: "vendor/geom", root: join(dir, "vendor", "geom") },
            ],
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("routes 'words' and 'geom' all map to the package 'words'") &&
          err.message.includes("'^4.0.0' and 'file:vendor/geom'"),
      );
    }));

  it("two vendored targets publishing under one rho.toml identity refuse, the conflict in file form", () =>
    inScratch((dir) => {
      put(dir, "vendor/one/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\n');
      put(dir, "vendor/two/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\n');
      assert.throws(
        () =>
          publicationProjection({
            name: "app",
            version: "0.1.0",
            source: "src",
            manifestDir: dir,
            dependencies: [
              { key: "one", route: "one", kind: "path", spelling: "path", path: "vendor/one", root: join(dir, "vendor", "one") },
              { key: "two", route: "two", kind: "path", spelling: "path", path: "vendor/two", root: join(dir, "vendor", "two") },
            ],
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("routes 'one' and 'two' all map to the package 'geom'") &&
          err.message.includes("'file:vendor/one' and 'file:vendor/two'"),
      );
    }));

  it("a vendored target publishes under its rho.toml name, or its route when it carries no manifest", () =>
    inScratch((dir) => {
      put(dir, "vendor/kit/rho.toml", '[package]\nname = "geometry-kit"\nversion = "1.0.0"\n');
      put(dir, "vendor/plain/unit.rho", "pub fn one() -> i32 { 1 }\n");
      const { fields } = publicationProjection({
        name: "app",
        version: "0.1.0",
        source: "src",
        manifestDir: dir,
        dependencies: [
          { key: "kit", route: "kit", kind: "path", spelling: "path", path: "vendor/kit", root: join(dir, "vendor", "kit") },
          { key: "plain", route: "plain", kind: "path", spelling: "path", path: "vendor/plain", root: join(dir, "vendor", "plain") },
        ],
      });
      // The npm identity a consumer installs is the vendored package's own
      // rho.toml name; without a manifest the files are their own
      // declaration and the route stands in.
      assert.deepEqual(fields.dependencies, { "geometry-kit": "file:vendor/kit", plain: "file:vendor/plain" });
    }));

  it("a vendored target's quoted [package] header publishes under the name it spells, as the parser reads it", () =>
    inScratch((dir) => {
      // TOML allows a quoted key wherever a bare key stands, and the full
      // manifest parser accepts this spelling — the narrow scan must read
      // the header the same way, or the same manifest would answer two
      // identities: the authored name where the build runs, the route where
      // the publication is staged.
      put(dir, "vendor/kit/rho.toml", '["package"]\nname = "geometry-kit"\nversion = "1.0.0"\n');
      const { fields } = publicationProjection({
        name: "app",
        version: "0.1.0",
        source: "src",
        manifestDir: dir,
        dependencies: [
          { key: "kit", route: "kit", kind: "path", spelling: "path", path: "vendor/kit", root: join(dir, "vendor", "kit") },
        ],
      });
      assert.deepEqual(fields.dependencies, { "geometry-kit": "file:vendor/kit" });
      // The literal-quoted header the parser refuses is broken TOML: the
      // scan answers null there too, and the route stands in — one grammar,
      // one acceptance boundary, no spelling that reads differently twice.
      put(dir, "vendor/lit/rho.toml", "['package']\nname = \"literal-kit\"\nversion = \"1.0.0\"\n");
      const refused = publicationProjection({
        name: "app",
        version: "0.1.0",
        source: "src",
        manifestDir: dir,
        dependencies: [
          { key: "lit", route: "lit", kind: "path", spelling: "path", path: "vendor/lit", root: join(dir, "vendor", "lit") },
        ],
      });
      assert.deepEqual(refused.fields.dependencies, { lit: "file:vendor/lit" });
    }));

  it("refuses a path target outside the package, and names a vendored package by its rho.toml name", () =>
    inScratch((dir) => {
      put(dir, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "1.0.0"\n');
      const inside = publicationProjection({
        name: "app",
        version: "0.1.0",
        source: "src",
        manifestDir: dir,
        dependencies: [
          { key: "geom", route: "geom", kind: "path", spelling: "path", path: "vendor/geom", root: join(dir, "vendor", "geom") },
        ],
      });
      assert.deepEqual(inside.fields.dependencies, { geom: "file:vendor/geom" });
      assert.throws(
        () =>
          publicationProjection({
            name: "app",
            version: "0.1.0",
            source: "src",
            manifestDir: dir,
            dependencies: [
              { key: "geom", route: "geom", kind: "path", spelling: "path", path: "../geom", root: join(dir, "..", "geom") },
            ],
          }),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("dependency 'geom' path '../geom' lies outside the package"),
      );
    }));

  it("the sync law: missing, synced, drifted", () => {
    const projected = "{}\n";
    assert.equal(syncState(projected, null), "missing");
    assert.equal(syncState(projected, "{}\n"), "synced");
    assert.equal(syncState(projected, "{}"), "synced", "whitespace is not rho's answer: an equal document is in sync");
    assert.equal(syncState(projected, '{"scripts":{"test":"rho test"}}\n'), "synced", "authored npm-surface fields ride above the contract");
    assert.equal(syncState(projected, '{"name":"other"}\n'), "drift", "identity is rho-owned");
    assert.equal(syncState(projected, '{"files":[]}\n'), "drift", "a files list the projection does not state is drift");
  });

  it("the sync law reads the projection-owned fields and nothing else", () =>
    inScratch((dir) => {
      put(dir, "README.md", "# app\n");
      put(dir, "LICENSE", "MIT\n");
      const projection = publicationProjection({
        name: "app",
        version: "0.2.0",
        description: "an ordinary rho package",
        license: "MIT",
        source: "src",
        manifestDir: dir,
        dependencies: [{ key: "words", route: "words", kind: "registry", spelling: "package", packageName: "words", version: "^4.0.0" }],
      });
      const authoredExtras = {
        name: "app",
        version: "0.2.0",
        description: "an ordinary rho package",
        license: "MIT",
        keywords: ["rho"],
        engines: { node: ">=24" },
        repository: { type: "git", url: "git+https://example.invalid/app.git" },
        exports: { "./*": "./*" },
        scripts: { prepublishOnly: "pnpm test" },
        files: ["rho.toml", "src", "README.md", "LICENSE", "!**/.rho-cache"],
        dependencies: { words: "workspace:^4.0.0" },
      };
      assert.equal(
        syncState(projection.json, JSON.stringify(authoredExtras, null, 2) + "\n"),
        "synced",
        "the authored workspace fields and the negation entry ride above the contract; the workspace range spells the author's range",
      );
      const drift = (patch) =>
        syncState(projection.json, JSON.stringify({ ...authoredExtras, ...patch }, null, 2) + "\n");
      assert.equal(drift({ version: "0.3.0" }), "drift", "identity");
      assert.equal(drift({ description: "hand-edited" }), "drift", "description");
      assert.equal(drift({ license: "Apache-2.0" }), "drift", "license");
      assert.equal(drift({ files: ["rho.toml", "src"] }), "drift", "the projected ship-set must stay listed");
      assert.equal(drift({ dependencies: { words: "^5.0.0" } }), "drift", "the author's range");
      assert.equal(drift({ dependencies: { words: "^4.0.0", extra: "^1.0.0" } }), "drift", "a dependency rho.toml does not declare");
      assert.equal(drift({ dependencies: {} }), "drift", "a dropped dependency");
      assert.equal(syncState(projection.json, "not json"), "drift", "an unparseable copy");
    }));

  it("the authored-surface merge refuses a .rho-reaching exports entry, naming the package and the cure", () =>
    inScratch((dir) => {
      put(dir, "README.md", "# app\n");
      const projection = publicationProjection({
        name: "pure-pkg",
        version: "0.1.0",
        source: "src",
        manifestDir: dir,
        dependencies: [],
      });
      // The wildcard passthrough: a pure package's would-be surface that
      // maps every staged file — the .rho sources npm must never resolve.
      assert.throws(
        () => mergeAuthoredSurface(projection, JSON.stringify({ exports: { "./*": "./*" } }) + "\n"),
        (err) =>
          err instanceof ManifestError &&
          err.message.includes("the authored package.json of 'pure-pkg' spells 'exports' entries reaching .rho sources ('./*')") &&
          err.message.includes("rho sources serve rho imports through rho.toml") &&
          err.message.includes("drop the .rho-reaching exports entries"),
      );
      // Conditional exports walk too: a .rho target nested under a
      // condition table reaches a source exactly as a plain string does.
      assert.throws(
        () =>
          mergeAuthoredSurface(
            projection,
            JSON.stringify({ exports: { "./unit": { types: "./dist/unit.d.ts", default: "./src/unit.rho" } } }) + "\n",
          ),
        (err) => err instanceof ManifestError && err.message.includes("reaching .rho sources ('./src/unit.rho')"),
      );
    }));

  it("the authored-surface merge keeps a compiled-artifact facade: mixed packages merge, non-rho wildcards ride", () =>
    inScratch((dir) => {
      put(dir, "README.md", "# app\n");
      const projection = publicationProjection({
        name: "mixed-pkg",
        version: "0.2.0",
        source: "src",
        manifestDir: dir,
        dependencies: [],
      });
      // The genuinely mixed package: an authored facade whose exports aim
      // at compiled artifacts — the merge path runs untouched.
      const facade =
        JSON.stringify({
          name: "mixed-pkg",
          exports: { "./index": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
          files: ["dist"],
        }) + "\n";
      const merged = mergeAuthoredSurface(projection, facade);
      assert.ok(merged !== null, "an authored facade merges");
      const doc = JSON.parse(merged.json);
      assert.deepEqual(doc.exports, { "./index": { types: "./dist/index.d.ts", default: "./dist/index.js" } });
      // A wildcard with a literal extension cannot name a .rho source, so
      // it rides the merge as the authored surface it is.
      const globbed = mergeAuthoredSurface(projection, JSON.stringify({ exports: { "./*.js": "./dist/*.js" } }) + "\n");
      assert.ok(globbed !== null, "an extension-constrained wildcard is not a .rho reach");
    }));
});

describe("the sync law's substitution and shape edges", () => {
  it("the workspace range's bare operators substitute the projection's own version, both directions", () =>
    inScratch((dir) => {
      put(dir, "README.md", "# app\n");
      // Each operator's substitution is pinned against the authored range it
      // must equal: the bare operators ride the package's OWN version (the
      // identity check already holds the versions equal), a spelled range
      // keeps its text, and any other spelling is the author's verbatim.
      const projectionFor = (authored) =>
        publicationProjection({
          name: "app",
          version: "0.2.0",
          description: "an ordinary rho package",
          license: "MIT",
          source: "src",
          manifestDir: dir,
          dependencies: [{ key: "words", route: "words", kind: "registry", spelling: "package", packageName: "words", version: authored }],
        });
      const materialized = (projection, range) =>
        syncState(
          projection.json,
          JSON.stringify({
            name: "app",
            version: "0.2.0",
            description: "an ordinary rho package",
            license: "MIT",
            files: projection.fields.files,
            dependencies: { words: range },
          }) + "\n",
        );
      const caret = projectionFor("^0.2.0");
      const tilde = projectionFor("~0.2.0");
      const exact = projectionFor("0.2.0");
      assert.equal(materialized(caret, "workspace:^"), "synced", "the bare caret substitutes ^0.2.0");
      assert.equal(materialized(tilde, "workspace:~"), "synced", "the bare tilde substitutes ~0.2.0");
      assert.equal(materialized(exact, "workspace:*"), "synced", "the bare star substitutes the version itself");
      assert.equal(materialized(caret, "workspace:^0.2.0"), "synced", "a spelled range keeps its text");
      // The unsatisfiable shapes: the substitution's answer must equal the
      // author's range, not merely be a workspace spelling.
      assert.equal(materialized(caret, "workspace:~"), "drift", "~0.2.0 is not the authored ^0.2.0");
      assert.equal(materialized(caret, "workspace:*"), "drift", "the bare version is not the authored ^0.2.0");
      assert.equal(materialized(caret, "workspace:^0.3.0"), "drift", "a spelled substitute the author never wrote");
      assert.equal(materialized(caret, "workspace:1.2.3"), "drift", "a pinned substitute the author never wrote");
      assert.equal(materialized(caret, "workspace:"), "drift", "the empty rest substitutes to nothing");
    }));

  it("a projected field of the wrong shape is drift, whichever side carries it", () =>
    inScratch((dir) => {
      put(dir, "README.md", "# app\n");
      const projection = publicationProjection({
        name: "app",
        version: "0.2.0",
        description: "an ordinary rho package",
        license: "MIT",
        source: "src",
        manifestDir: dir,
        dependencies: [{ key: "words", route: "words", kind: "registry", spelling: "package", packageName: "words", version: "^0.2.0" }],
      });
      const base = { name: "app", version: "0.2.0", description: "an ordinary rho package", license: "MIT" };
      assert.equal(
        syncState(projection.json, JSON.stringify({ ...base, files: "src" }) + "\n"),
        "drift",
        "the projection states a files list; a materialized string is not the ship-set",
      );
      assert.equal(
        syncState(projection.json, JSON.stringify({ ...base, files: ["rho.toml", "src", "README.md"], dependencies: ["words"] }) + "\n"),
        "drift",
        "the dependencies field must be a table, not an array",
      );
      assert.equal(
        syncState(projection.json, JSON.stringify({ ...base, files: ["rho.toml", "src", "README.md"], dependencies: null }) + "\n"),
        "drift",
        "a null dependencies field is not a table",
      );
      // And the identity's own shape: a non-string version compares unequal
      // to the projection's, whatever its type.
      assert.equal(
        syncState(projection.json, JSON.stringify({ ...base, version: 2 }) + "\n"),
        "drift",
        "an integer version is not the projection's version",
      );
    }));
});
