/**
 * Black-box tests of `rho deps`: the dependency table's window, and
 * `--check` — the drift law that keeps the three surfaces (rho.toml's
 * `[dependencies]`, package.json's `dependencies`, the lockfile the
 * install writes) agreeing. The fake package manager from the `rho add`
 * tests provides the install side; a hand edit on either surface is what
 * the check exists to catch.
 */

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function rhoIn(dir, env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...env },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

function put(dir, relPath, text) {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const TEMPLATE_MANIFEST = ['[package]', 'name = "@rho-libs/testpkg"', 'version = "0.3.0"', "", ""].join("\n");
const TEMPLATE_MATH = ["pub fn double(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n");

/** The fake package manager the add tests drive (see add.test.mjs for the full shape). */
function makeFakePm() {
  const binDir = mkdtempSync(join(tmpdir(), "rho-deps-bin-"));
  const shim = [
    "#!/usr/bin/env node",
    'import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
    'import { basename, join } from "node:path";',
    "const args = process.argv.slice(2);",
    "const command = args[0] ?? '';",
    "const spec = args[1] ?? '';",
    "const cwd = process.cwd();",
    "const pm = basename(process.argv[1]);",
    "const log = process.env.FAKE_PM_LOG;",
    "if (log !== undefined) appendFileSync(log, JSON.stringify({ pm, argv: args }) + String.fromCharCode(10));",
    "const at = spec.lastIndexOf('@');",
    "const name = at > 0 ? spec.slice(0, at) : spec;",
    "const range = at > 0 ? spec.slice(at + 1) : 'latest';",
    "function readDeps(file) {",
    "  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }",
    "}",
    "function writeDeps(file, doc) {",
    "  writeFileSync(file, JSON.stringify(doc, null, 2) + String.fromCharCode(10));",
    "}",
    "if (command === 'view') {",
    "  console.log(args.includes('--json') ? JSON.stringify('0.3.0') : '0.3.0');",
    "  process.exit(0);",
    "}",
    "if (command === 'install' || command === 'add') {",
    "  const pkg = readDeps(join(cwd, 'package.json'));",
    "  pkg.dependencies = pkg.dependencies ?? {};",
    "  pkg.dependencies[name] = range;",
    "  writeDeps(join(cwd, 'package.json'), pkg);",
    "  const lock = readDeps(join(cwd, 'package-lock.json'));",
    "  lock.name = lock.name ?? basename(cwd);",
    "  lock.version = lock.version ?? '0.0.0';",
    "  lock.lockfileVersion = 3;",
    "  lock.dependencies = lock.dependencies ?? {};",
    "  lock.dependencies[name] = range;",
    "  writeDeps(join(cwd, 'package-lock.json'), lock);",
    "  const root = join(cwd, 'node_modules', ...name.split('/'));",
    "  rmSync(root, { recursive: true, force: true });",
    "  mkdirSync(root, { recursive: true });",
    "  cpSync(process.env.FAKE_PM_TEMPLATE, root, { recursive: true });",
    "  process.exit(0);",
    "}",
    "if (command === 'uninstall' || command === 'remove') {",
    "  const target = args[1] ?? '';",
    "  rmSync(join(cwd, 'node_modules', ...target.split('/')), { recursive: true, force: true });",
    "  const pkg = readDeps(join(cwd, 'package.json'));",
    "  if (pkg.dependencies !== undefined) { delete pkg.dependencies[target]; writeDeps(join(cwd, 'package.json'), pkg); }",
    "  const lock = readDeps(join(cwd, 'package-lock.json'));",
    "  if (lock.dependencies !== undefined) { delete lock.dependencies[target]; writeDeps(join(cwd, 'package-lock.json'), lock); }",
    "  process.exit(0);",
    "}",
    "console.error('fake pm: unknown command ' + command);",
    "process.exit(2);",
    "",
  ].join("\n");
  for (const name of ["npm", "pnpm"]) {
    const full = join(binDir, name);
    writeFileSync(full, shim);
    chmodSync(full, 0o755);
  }
  return { binDir };
}

describe("rho deps — the table's window and the drift check", () => {
  let pm;
  let env;

  before(() => {
    pm = makeFakePm();
    pm.templateDir = join(pm.binDir, "template");
    mkdirSync(join(pm.templateDir, "src"), { recursive: true });
    put(pm.templateDir, "rho.toml", TEMPLATE_MANIFEST);
    put(pm.templateDir, "src/math.rho", TEMPLATE_MATH);
    env = (dir) => ({
      PATH: `${pm.binDir}:${process.env.PATH ?? ""}`,
      FAKE_PM_LOG: join(dir, "pm-log.jsonl"),
      FAKE_PM_TEMPLATE: pm.templateDir,
    });
  });

  /** A project with one path dependency and one added registry dependency. */
  function writeProject(dir) {
    put(
      dir,
      "rho.toml",
      ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', "", ""].join("\n"),
    );
    put(dir, "vendor/geom/rho.toml", ['[package]', 'name = "geom"', 'version = "0.1.0"', 'source = "."', "", ""].join("\n"));
    put(dir, "vendor/geom/vec.rho", "pub fn three() -> i32 { 3 }\n");
  }

  it("rho deps lists every entry: the route, the package, the range, the tree", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      writeProject(dir);
      const added = rhoIn(dir, env(dir), "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);

      const listed = rhoIn(dir, env(dir), "deps");
      assert.equal(listed.status, 0, listed.stdout + listed.stderr);
      const lines = listed.stdout.split("\n").filter((l) => l.trim() !== "");
      assert.equal(lines.length, 2, `one line per entry:\n${listed.stdout}`);
      assert.match(lines[0], /^geom\s+"vendor\/geom"\s+path\s+.*vendor\/geom/);
      assert.match(lines[1], /^testpkg\s+@rho-libs\/testpkg\s+\^0\.3\.0\s+.*node_modules/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("--check agrees when rho add's own install kept the books", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      writeProject(dir);
      assert.equal(rhoIn(dir, env(dir), "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      const checked = rhoIn(dir, env(dir), "deps", "--check");
      assert.equal(checked.status, 0, checked.stdout + checked.stderr);
      assert.match(checked.stdout, /\[dependencies\] and package\.json agree/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("--check catches a hand rho.toml edit that skips the install", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      writeProject(dir);
      assert.equal(rhoIn(dir, env(dir), "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      // The hand edit: the table gains a route the npm books never saw.
      put(
        dir,
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'geom = "vendor/geom"',
          'testpkg = { package = "@rho-libs/testpkg", version = "^0.3.0" }',
          'words = { version = "^4.0.0" }',
          "",
        ].join("\n"),
      );
      const checked = rhoIn(dir, env(dir), "deps", "--check");
      assert.equal(checked.status, 1);
      assert.match(checked.stderr, /dependency route 'words' \(words = \^4\.0\.0\) has no package\.json entry/);
      assert.match(checked.stderr, /run 'rho add words' to install it/);
      // The path dependency and the installed one are nobody's drift.
      assert.ok(!checked.stderr.includes("geom"), "a path dependency is not drift");
      assert.ok(!checked.stderr.includes("testpkg ="), "the installed entry is not drift");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("--check catches a package.json hand edit that moved the range", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      writeProject(dir);
      assert.equal(rhoIn(dir, env(dir), "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      const pkg = readJson(join(dir, "package.json"));
      pkg.dependencies["@rho-libs/testpkg"] = "^0.2.0";
      put(dir, "package.json", JSON.stringify(pkg, null, 2) + "\n");
      const checked = rhoIn(dir, env(dir), "deps", "--check");
      assert.equal(checked.status, 1);
      assert.match(checked.stderr, /declares \^0\.3\.0 but package\.json carries '\^0\.2\.0'/);
      assert.match(checked.stderr, /one dependency has one range/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("--check catches a declared-but-uninstalled package", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      writeProject(dir);
      assert.equal(rhoIn(dir, env(dir), "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      // The uninstall behind rho's back: the npm books keep the entry, the
      // tree is gone.
      rmSync(join(dir, "node_modules/@rho-libs/testpkg"), { recursive: true, force: true });
      const checked = rhoIn(dir, env(dir), "deps", "--check");
      assert.equal(checked.status, 1);
      assert.match(checked.stderr, /dependency route 'testpkg' \(@rho-libs\/testpkg = \^0\.3\.0\) is not installed/);
      assert.match(checked.stderr, /run 'rho add @rho-libs\/testpkg' to install it/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("--check ignores the mixed app's JS dependencies", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      writeProject(dir);
      assert.equal(rhoIn(dir, env(dir), "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      const pkg = readJson(join(dir, "package.json"));
      pkg.dependencies["left-pad"] = "^1.0.0";
      pkg.devDependencies = { typescript: "^5.0.0" };
      put(dir, "package.json", JSON.stringify(pkg, null, 2) + "\n");
      const checked = rhoIn(dir, env(dir), "deps", "--check");
      assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("rho deps outside a rho project refuses with the rho init cure", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-deps-cmd-"));
    try {
      const listed = rhoIn(dir, env(dir), "deps");
      assert.equal(listed.status, 2);
      assert.match(listed.stderr, /no rho\.toml found in this directory or above/);
      assert.match(listed.stderr, /'rho init' scaffolds one/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
