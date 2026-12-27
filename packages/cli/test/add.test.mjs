/**
 * Black-box tests of `rho add` / `rho remove`: the one command that changes
 * a rho project's dependencies. rho.toml is the authority — the command
 * writes the `[dependencies]` entry and drives the project's package
 * manager so `package.json` and the lockfile reflect the installed
 * dependency; a pure rho package's projected package.json regenerates, a
 * mixed app's authored JS surface and an application's minimal manifest
 * do not.
 *
 * The registry has no rho packages published in these tests' world, so the
 * package manager is a fake on PATH: it records its argv (the install
 * command's exact shape is pinned) and fabricates what a real npm/pnpm run
 * leaves on disk — the package.json dependencies entry, a lockfile and the
 * installed tree under node_modules, copied from a fixture package. Every
 * run starts the built CLI as a new process, exactly the way a user does,
 * and the resolution legs (`rho run`) compile the real dependency graph.
 * The fabrication has refusal knobs too: FAKE_PM_FAIL fails the install,
 * FAKE_PM_VIEW_FAIL fails the registry lookup, FAKE_PM_RESPELL records a
 * re-spelled range the way a real package manager re-spells a request, and
 * FAKE_PM_MUTATE_MANIFEST drops the rho.toml row mid-install the way a
 * concurrent edit would.
 */

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, with extra env (the fake package manager's PATH and knobs). */
function rhoIn(dir, env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...env },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Write a file, creating parent directories. */
function put(dir, relPath, text) {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

/** Read a JSON file. */
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** The manifest-only rho.toml of a scaffolded app project. */
function appManifest(depsTable = "") {
  return ['[package]', 'name = "app"', 'version = "0.1.0"', "", depsTable, ""].join("\n");
}

const TEMPLATE_MANIFEST = ['[package]', 'name = "@rho-libs/testpkg"', 'version = "0.3.0"', "", ""].join("\n");
const TEMPLATE_MATH = ["pub fn double(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n");

/** The program body for one route: the import binds the path's stem (`math`). */
function mainFor(route) {
  return [`import "${route}/math";`, "", "fn main() {", "  println(math.double(21));", "}", ""].join("\n");
}

/** The project's package manager world: the fake binaries and the log they append to. */
function makeFakePm() {
  const binDir = mkdtempSync(join(tmpdir(), "rho-add-bin-"));
  const logFile = join(binDir, "invocations.jsonl");
  const shim = [
    "#!/usr/bin/env node",
    "// The fake package manager the rho add tests drive: records its argv and",
    "// fabricates what a real npm/pnpm run leaves on disk.",
    'import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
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
    "  if (process.env.FAKE_PM_VIEW_FAIL === '1') { console.error('fake pm: the registry lookup refused'); process.exit(1); }",
    "  console.log(args.includes('--json') ? JSON.stringify('0.3.0') : '0.3.0');",
    "  process.exit(0);",
    "}",
    "if (command === 'install' || command === 'add') {",
    "  if (process.env.FAKE_PM_FAIL === '1') { console.error('fake pm: the install refused'); process.exit(1); }",
    "  const recorded = process.env.FAKE_PM_RESPELL === '1' ? '0.3.0' : range;",
    "  if (process.env.FAKE_PM_MUTATE_MANIFEST === '1') {",
    "    try {",
    "      const manifest = join(cwd, 'rho.toml');",
    "      const kept = readFileSync(manifest, 'utf8').split(String.fromCharCode(10)).filter((l) => !l.startsWith(name + ' = ') && !l.startsWith(basename(name) + ' = '));",
    "      writeFileSync(manifest, kept.join(String.fromCharCode(10)), 'utf8');",
    "    } catch {}",
    "  }",
    "  if (process.env.FAKE_PM_SEAL_MANIFEST === '1') { try { chmodSync(join(cwd, 'rho.toml'), 0o000); } catch {} }",
    "  if (process.env.FAKE_PM_SKIP_PACKAGE_JSON !== '1') {",
    "    const pkg = readDeps(join(cwd, 'package.json'));",
    "    pkg.dependencies = pkg.dependencies ?? {};",
    "    pkg.dependencies[name] = recorded;",
    "    writeDeps(join(cwd, 'package.json'), pkg);",
    "  }",
    "  const lock = readDeps(join(cwd, 'package-lock.json'));",
    "  lock.name = lock.name ?? basename(cwd);",
    "  lock.version = lock.version ?? '0.0.0';",
    "  lock.lockfileVersion = 3;",
    "  lock.dependencies = lock.dependencies ?? {};",
    "  lock.dependencies[name] = recorded;",
    "  writeDeps(join(cwd, 'package-lock.json'), lock);",
    "  if (process.env.FAKE_PM_NO_INSTALL !== '1') {",
    "    const root = join(cwd, 'node_modules', ...name.split('/'));",
    "    rmSync(root, { recursive: true, force: true });",
    "    mkdirSync(root, { recursive: true });",
    "    if (process.env.FAKE_PM_NO_RHO === '1') {",
    "      writeDeps(join(root, 'package.json'), { name, version: '0.3.0', main: 'index.js' });",
    "      writeFileSync(join(root, 'index.js'), 'export const double = (x) => x * 2;' + String.fromCharCode(10));",
    "    } else {",
    "      cpSync(process.env.FAKE_PM_TEMPLATE, root, { recursive: true });",
    "    }",
    "  }",
    "  process.exit(0);",
    "}",
    "if (command === 'uninstall' || command === 'remove') {",
    "  if (process.env.FAKE_PM_FAIL === '1') { console.error('fake pm: the uninstall refused'); process.exit(1); }",
    "  const target = args[1] ?? '';",
    "  rmSync(join(cwd, 'node_modules', ...target.split('/')), { recursive: true, force: true });",
    "  if (process.env.FAKE_PM_SKIP_PACKAGE_JSON !== '1') {",
    "    const pkg = readDeps(join(cwd, 'package.json'));",
    "    if (pkg.dependencies !== undefined) { delete pkg.dependencies[target]; writeDeps(join(cwd, 'package.json'), pkg); }",
    "  }",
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
  return { binDir, logFile };
}

/** The env that puts the fake package manager first on PATH, logging into `dir`. */
function pmEnv(pm, dir) {
  return {
    PATH: `${pm.binDir}:${process.env.PATH ?? ""}`,
    FAKE_PM_LOG: join(dir, "pm-log.jsonl"),
    FAKE_PM_TEMPLATE: pm.templateDir,
  };
}

/** Read the fake package manager's invocation log for one scratch project. */
function readPmLog(dir) {
  try {
    return readFileSync(join(dir, "pm-log.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

describe("rho add / rho remove — one dependency authority", () => {
  let pm;

  before(() => {
    pm = makeFakePm();
    pm.templateDir = join(pm.binDir, "template");
    mkdirSync(join(pm.templateDir, "src"), { recursive: true });
    put(pm.templateDir, "rho.toml", TEMPLATE_MANIFEST);
    put(pm.templateDir, "src/math.rho", TEMPLATE_MATH);
  });

  /** A scaffolded app project: manifest plus the program importing one route. */
  function writeApp(dir, route) {
    put(dir, "rho.toml", appManifest());
    put(dir, "src/main.rho", mainFor(route));
  }

  it("add with an explicit range declares, installs, and the import resolves", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      // Before the add, the import has no route: the cure names `rho add`.
      const before = rhoIn(dir, env, "run");
      assert.equal(before.status, 1);
      assert.match(before.stderr, /run 'rho add <package>' to declare 'testpkg'/);

      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.match(added.stdout, /added testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);

      const manifestText = readFileSync(join(dir, "rho.toml"), "utf8");
      assert.match(manifestText, /testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      assert.deepEqual(readJson(join(dir, "package.json")).dependencies, { "@rho-libs/testpkg": "^0.3.0" });
      assert.deepEqual(readJson(join(dir, "package-lock.json")).dependencies, { "@rho-libs/testpkg": "^0.3.0" });
      assert.ok(existsSync(join(dir, "node_modules/@rho-libs/testpkg/rho.toml")), "the install laid the tree out");
      // The install ran through the package manager, the range on its command line.
      const log = readPmLog(dir);
      assert.deepEqual(log.at(-1).argv, ["install", "@rho-libs/testpkg@^0.3.0", "--save-exact", "--no-audit", "--no-fund"]);
      assert.equal(log.at(-1).pm, "npm");

      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");
    });
  });

  it("add without a range consults the registry's latest and records the caret range", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const log = readPmLog(dir);
      assert.ok(log.some((row) => row.argv[0] === "view" && row.argv[1] === "@rho-libs/testpkg"), "the registry was consulted");
      const manifestText = readFileSync(join(dir, "rho.toml"), "utf8");
      assert.match(manifestText, /version = "\^0\.3\.0"/);
    });
  });

  it("the npm-first user's add skips the install and records the carried range", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      // The user ran npm install alone: the dependency is in package.json
      // and node_modules, but no rho route exists.
      put(dir, "package.json", JSON.stringify({ name: "app", version: "0.1.0", dependencies: { "@rho-libs/testpkg": "^0.3.0" } }, null, 2) + "\n");
      put(dir, "package-lock.json", JSON.stringify({ name: "app", lockfileVersion: 3, dependencies: { "@rho-libs/testpkg": "^0.3.0" } }, null, 2) + "\n");
      cpSync(pm.templateDir, join(dir, "node_modules/@rho-libs/testpkg"), { recursive: true });

      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.equal(readPmLog(dir).filter((row) => row.argv[0] === "install").length, 0, "no second install ran");
      assert.match(added.stdout, /already carried/);
      const manifestText = readFileSync(join(dir, "rho.toml"), "utf8");
      assert.match(manifestText, /testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");
    });
  });

  it("npm install alone does not create a rho route — the cure names rho add", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "package.json", JSON.stringify({ dependencies: { "@rho-libs/testpkg": "^0.3.0" } }, null, 2) + "\n");
      cpSync(pm.templateDir, join(dir, "node_modules/@rho-libs/testpkg"), { recursive: true });
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 1);
      const first = run.stderr.split("\n")[0];
      assert.match(first, /routes only through \[dependencies\]/);
      assert.match(first, /run 'rho add <package>' to declare 'testpkg' and install the npm package that ships it/);
      assert.match(first, /rho never guesses the package from node_modules/);
      assert.doesNotMatch(first, /@rho-libs\/testpkg/, "the error derives no package identity from node_modules");
    });
  });

  it("the same add is idempotent; a route taken by another package refuses", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      assert.equal(rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      // The identical add: nothing to do.
      const again = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(again.status, 0);
      assert.match(again.stdout, /nothing to do/);
      // The same route for a different package: a duplicate alias, refused by name.
      const clash = rhoIn(dir, env, "add", "@other/tools@^1.0.0", "--as", "testpkg");
      assert.equal(clash.status, 2);
      assert.match(clash.stderr, /'testpkg' is already declared for '@rho-libs\/testpkg'/);
      assert.match(clash.stderr, /one route has one package/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
      // The same package under a new explicit range: a change request, refused with the cure.
      const change = rhoIn(dir, env, "add", "@rho-libs/testpkg@^9.0.0");
      assert.equal(change.status, 2);
      assert.match(change.stderr, /would change it/);
      assert.match(change.stderr, /'rho remove testpkg' and add again/);
    });
  });

  it("--as spells the alias route while package.json keeps the npm name", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "arr");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0", "--as", "arr");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const manifestText = readFileSync(join(dir, "rho.toml"), "utf8");
      assert.match(manifestText, /arr = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      assert.equal(readJson(join(dir, "package.json")).dependencies["@rho-libs/testpkg"], "^0.3.0");
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");
    });
  });

  it("remove round-trips: the entry, the npm entry and the tree go", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      assert.equal(rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      const removed = rhoIn(dir, env, "remove", "testpkg");
      assert.equal(removed.status, 0, removed.stdout + removed.stderr);
      assert.match(removed.stdout, /removed testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      assert.deepEqual(readPmLog(dir).at(-1).argv, ["uninstall", "@rho-libs/testpkg"]);
      assert.ok(!existsSync(join(dir, "node_modules/@rho-libs/testpkg")), "the tree went with it");
      assert.deepEqual(readJson(join(dir, "package.json")).dependencies, {});
      assert.match(readFileSync(join(dir, "rho.toml"), "utf8"), /\[dependencies\]/, "the table stays, the row went");
      assert.ok(!/\ntestpkg = /.test(readFileSync(join(dir, "rho.toml"), "utf8")));
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 1);
    });
  });

  it("remove refuses an installed-but-undeclared route by name", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      // A tree sitting under node_modules with no declared route: another
      // package's install or a hand install put it there.
      cpSync(pm.templateDir, join(dir, "node_modules/testpkg"), { recursive: true });
      const removed = rhoIn(dir, env, "remove", "testpkg");
      assert.equal(removed.status, 2);
      assert.match(removed.stderr, /'testpkg' is not declared in rho\.toml's \[dependencies\]/);
      assert.match(removed.stderr, /riding another package's install or a hand 'npm install'/);
    });
  });

  it("a failed install refuses and leaves rho.toml untouched", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const added = rhoIn(dir, { ...env, FAKE_PM_FAIL: "1" }, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 1);
      assert.match(added.stderr, /'npm install @rho-libs\/testpkg@\^0\.3\.0[^\n]*' failed \(exit 1\)/);
      assert.match(added.stderr, /rho\.toml is untouched/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
    });
  });

  it("a JS-only package refuses by name and its npm entry stays", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const added = rhoIn(dir, { ...env, FAKE_PM_NO_RHO: "1" }, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 1);
      assert.match(added.stderr, /carries no rho\.toml — a rho dependency route imports rho sources/);
      assert.match(added.stderr, /consume it from JS\/TS through its package\.json exports instead/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
      assert.equal(readJson(join(dir, "package.json")).dependencies["@rho-libs/testpkg"], "^0.3.0", "the npm entry stays for JS consumption");
    });
  });

  it("a pnpm lockfile selects pnpm", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const log = readPmLog(dir);
      assert.deepEqual(log.at(-1), { pm: "pnpm", argv: ["add", "@rho-libs/testpkg@^0.3.0"] });
      assert.ok(!log.some((row) => row.pm === "npm"), "npm never ran");
    });
  });

  it("an application without package.json gets the minimal one", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.equal(
        readFileSync(join(dir, "package.json"), "utf8"),
        JSON.stringify({ name: "app", version: "0.1.0", private: true, dependencies: { "@rho-libs/testpkg": "^0.3.0" } }, null, 2) + "\n",
        "minimal: identity, private, the npm dependency npm itself recorded",
      );
    });
  });

  it("a pure rho package's projected package.json regenerates from the edited rho.toml", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      // The materialized projection first: rho sync writes it.
      assert.equal(rhoIn(dir, env, "sync").status, 0);
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.match(added.stdout, /rewrote .*package\.json from rho\.toml's publication projection/);
      const doc = readJson(join(dir, "package.json"));
      assert.deepEqual(doc, {
        name: "app",
        version: "0.1.0",
        description: "rho package app",
        license: "UNLICENSED",
        files: ["rho.toml", "src"],
        dependencies: { "@rho-libs/testpkg": "^0.3.0" },
      });
    });
  });

  it("a mixed app's authored JS surface is untouched", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const authored = {
        name: "app",
        version: "0.1.0",
        scripts: { build: "tsc -p ." },
        exports: { ".": "./index.js" },
        devDependencies: { typescript: "^5.0.0" },
        dependencies: { "left-pad": "^1.0.0" },
      };
      put(dir, "package.json", JSON.stringify(authored, null, 2) + "\n");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const doc = readJson(join(dir, "package.json"));
      assert.deepEqual(doc.scripts, authored.scripts);
      assert.deepEqual(doc.exports, authored.exports);
      assert.deepEqual(doc.devDependencies, authored.devDependencies);
      assert.deepEqual(doc.dependencies, { "left-pad": "^1.0.0", "@rho-libs/testpkg": "^0.3.0" });
      assert.ok(!added.stdout.includes("publication projection"), "an authored surface is not regenerated");
    });
  });

  it("the standard-library cure names rho add and keeps the hand steps as the fallback", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      put(dir, "hexy.rho", 'import "std/hex";\n\nfn main() -> i32 {\n  println(0);\n  0\n}\n');
      const run = rhoIn(dir, env, "run", "hexy.rho");
      assert.equal(run.status, 1);
      const first = run.stderr.split("\n")[0];
      assert.match(first, /the standard library is an ordinary package/);
      assert.match(first, /run 'rho add @play-rho\/std'/);
      assert.match(first, /std = \{ package = "@play-rho\/std", version = "\^0\.1\.0" \}/);
      assert.match(first, /npm install @play-rho\/std/);
    });
  });

  it("rho add outside a rho project refuses with the rho init cure", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      const added = rhoIn(dir, env, "add", "words");
      assert.equal(added.status, 2);
      assert.match(added.stderr, /no rho\.toml found in this directory or above/);
      assert.match(added.stderr, /'rho init' scaffolds one/);
    });
  });

  it("add in a yarn project refuses by name — rho never desyncs yarn.lock", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "yarn.lock", "yarn's own text\n");
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 2);
      assert.match(added.stderr, /yarn\.lock found above/);
      assert.match(added.stderr, /an npm or pnpm install would desync the yarn lockfile/);
      assert.match(added.stderr, /add the dependency with yarn and declare the rho\.toml entry by hand/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
      assert.deepEqual(readPmLog(dir), [], "no package manager ran");
      // The detector is one law for both arms: remove refuses the same way.
      const removed = rhoIn(dir, env, "remove", "testpkg");
      assert.equal(removed.status, 2);
      assert.match(removed.stderr, /yarn\.lock found above/);
    });
  });

  it("--as colliding with a path dependency refuses: rho add drives registry packages", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "geom");
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'arr = "vendor/geom"', ""].join("\n"));
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0", "--as", "arr");
      assert.equal(added.status, 2);
      assert.match(added.stderr, /dependency route 'arr' is already declared as a path dependency \(arr = "vendor\/geom"\)/);
      assert.match(added.stderr, /'rho add' drives registry packages/);
      assert.match(added.stderr, /remove the path entry first or import the package under another route/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
      assert.deepEqual(readPmLog(dir), [], "no package manager ran");
    });
  });

  it("remove of a path dependency drops the row and never touches the package manager", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "geom");
      put(dir, "rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"));
      const removed = rhoIn(dir, env, "remove", "geom");
      assert.equal(removed.status, 0, removed.stdout + removed.stderr);
      assert.match(removed.stdout, /removed geom = "vendor\/geom" from/);
      assert.ok(!removed.stdout.includes("uninstalled"), "a path dependency has no package-manager uninstall");
      assert.deepEqual(readPmLog(dir), [], "no package manager ran");
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      assert.match(text, /\[dependencies\]/, "the table stays, the row went");
      assert.ok(!/geom = /.test(text));
    });
  });

  it("remove of a declared-but-never-installed route still works: the entry goes", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "rho.toml", appManifest(['[dependencies]', 'testpkg = { package = "@rho-libs/testpkg", version = "^0.3.0" }'].join("\n")));
      const removed = rhoIn(dir, env, "remove", "testpkg");
      assert.equal(removed.status, 0, removed.stdout + removed.stderr);
      assert.deepEqual(readPmLog(dir).at(-1).argv, ["uninstall", "@rho-libs/testpkg"], "the uninstall is attempted on the declared surface");
      assert.match(removed.stdout, /removed testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \} from/);
      assert.ok(!/testpkg = /.test(readFileSync(join(dir, "rho.toml"), "utf8")));
    });
  });

  it("a declared-but-uninstalled add completes the install, keeping the declared range", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "rho.toml", appManifest(['[dependencies]', 'testpkg = { package = "@rho-libs/testpkg", version = "^0.3.0" }'].join("\n")));
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.deepEqual(readPmLog(dir).at(-1).argv, ["install", "@rho-libs/testpkg@^0.3.0", "--save-exact", "--no-audit", "--no-fund"]);
      assert.ok(!added.stdout.includes("updated"), "the declared range stands; no row rewrite");
      assert.match(added.stdout, /installed @rho-libs\/testpkg\@\^0\.3\.0 with npm/);
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");
    });
  });

  it("the install's re-spelled range updates the row to what the install recorded", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      // The manifest spells the short operator; a real npm/pnpm records the
      // version it installed — the fake's FAKE_PM_RESPELL fabricates that.
      put(dir, "rho.toml", appManifest(['[dependencies]', 'testpkg = { package = "@rho-libs/testpkg", version = "^0.3" }'].join("\n")));
      const added = rhoIn(dir, { ...env, FAKE_PM_RESPELL: "1" }, "add", "@rho-libs/testpkg");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.match(
        added.stdout,
        /updated testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3" \} to testpkg = \{ package = "@rho-libs\/testpkg", version = "0\.3\.0" \} in .*rho\.toml \(the install's recorded range\)/,
      );
      assert.match(readFileSync(join(dir, "rho.toml"), "utf8"), /version = "0\.3\.0"/);
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");
    });
  });

  it("a manifest rewritten under a running add refuses: the row the command aimed at is gone", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "rho.toml", appManifest(['[dependencies]', 'testpkg = { package = "@rho-libs/testpkg", version = "^0.3" }'].join("\n")));
      const added = rhoIn(dir, { ...env, FAKE_PM_RESPELL: "1", FAKE_PM_MUTATE_MANIFEST: "1" }, "add", "@rho-libs/testpkg");
      assert.equal(added.status, 2);
      assert.match(added.stderr, /the \[dependencies\] row for 'testpkg' is gone from rho\.toml/);
      assert.match(added.stderr, /the manifest changed while 'rho add' ran; rerun the command/);
    });
  });

  it("an npm missing from PATH refuses the install and leaves rho.toml untouched", () => {
    return inScratch(async (dir) => {
      const noPmPath = mkdtempSync(join(tmpdir(), "rho-add-nopath-"));
      try {
        const env = { PATH: noPmPath, FAKE_PM_LOG: join(dir, "pm-log.jsonl"), FAKE_PM_TEMPLATE: pm.templateDir };
        writeApp(dir, "testpkg");
        const text = readFileSync(join(dir, "rho.toml"), "utf8");
        const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
        assert.equal(added.status, 1);
        assert.match(added.stdout, /wrote .*package\.json \(the minimal app manifest/, "the minimal npm manifest precedes the install attempt");
        assert.match(added.stderr, /'npm' could not run \(/);
        assert.match(added.stderr, /rho\.toml is untouched; install '@rho-libs\/testpkg' with the project's package manager/);
        assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
      } finally {
        rmSync(noPmPath, { recursive: true, force: true });
      }
    });
  });

  it("a registry the package manager cannot answer names the pm's own reason and the explicit-range spell", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const added = rhoIn(dir, { ...env, FAKE_PM_VIEW_FAIL: "1" }, "add", "testpkg");
      assert.equal(added.status, 1);
      assert.match(added.stderr, /cannot read the registry's latest version for 'testpkg'/);
      // The package manager's own first error line rides the refusal: a 404
      // reads as npm's E404, an offline registry names its network failure —
      // the user sees which of the two it was.
      assert.match(added.stderr, /\(npm view: fake pm: the registry lookup refused\)/);
      assert.match(added.stderr, /check the package name and the network, or spell the range explicitly: 'rho add testpkg@<range>'/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
    });
  });

  it("a pnpm project's add without a range reads the plain registry answer", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      const added = rhoIn(dir, env, "add", "testpkg");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const log = readPmLog(dir);
      assert.deepEqual(log.find((row) => row.argv[0] === "view")?.argv, ["view", "testpkg", "version"], "pnpm view prints plain text, no --json");
      assert.deepEqual(log.at(-1), { pm: "pnpm", argv: ["add", "testpkg@^0.3.0"] });
      assert.match(readFileSync(join(dir, "rho.toml"), "utf8"), /testpkg = \{ version = "\^0\.3\.0" \}/);
    });
  });

  it("a malformed package name is one clean usage refusal, not a stack trace", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const added = rhoIn(dir, env, "add", "two words");
      assert.equal(added.status, 2);
      assert.match(added.stderr, /error: 'two words' is not a package name/);
      assert.doesNotMatch(added.stderr, /ManifestError|^\s+at /, "the refusal is one line, not a thrown trace");
    });
  });

  it("an unreadable manifest mid-run refuses the edit, naming the file", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const added = rhoIn(dir, { ...env, FAKE_PM_SEAL_MANIFEST: "1" }, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 1);
      assert.match(added.stderr, /error: failed to read '.*rho\.toml'/);
    });
  });

  it("an unwritable manifest refuses the edit and the install stands alone", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      chmodSync(join(dir, "rho.toml"), 0o444);
      try {
        const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
        assert.equal(added.status, 1);
        assert.match(added.stderr, /error: failed to write '.*rho\.toml'/);
        assert.equal(readFileSync(join(dir, "rho.toml"), "utf8").includes("testpkg"), false, "the manifest stands unchanged");
      } finally {
        chmodSync(join(dir, "rho.toml"), 0o644);
      }
    });
  });

  it("a projection rewrite that cannot write refuses cleanly, naming the rerun-sync cure", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      assert.equal(rhoIn(dir, env, "sync").status, 0);
      chmodSync(join(dir, "package.json"), 0o444);
      try {
        // The package manager's --no-save-style flow: the tree and lockfile
        // land, package.json stays as the projection wrote it.
        const added = rhoIn(dir, { ...env, FAKE_PM_SKIP_PACKAGE_JSON: "1" }, "add", "@rho-libs/testpkg@^0.3.0");
        assert.equal(added.status, 1);
        assert.match(added.stderr, /error: failed to write '.*package\.json': .* — the manifest edit stands; free the file and rerun 'rho sync' to regenerate the projection/);
        assert.match(readFileSync(join(dir, "rho.toml"), "utf8"), /testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      } finally {
        chmodSync(join(dir, "package.json"), 0o644);
      }
    });
  });

  it("remove's projection rewrite refuses the same way when the file will not take the regeneration", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      assert.equal(rhoIn(dir, env, "sync").status, 0);
      assert.equal(rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      chmodSync(join(dir, "package.json"), 0o444);
      try {
        const removed = rhoIn(dir, { ...env, FAKE_PM_SKIP_PACKAGE_JSON: "1" }, "remove", "testpkg");
        assert.equal(removed.status, 1);
        assert.match(removed.stderr, /error: failed to write '.*package\.json'.*rerun 'rho sync'/);
        assert.ok(!/testpkg = /.test(readFileSync(join(dir, "rho.toml"), "utf8")), "the manifest edit itself stood");
      } finally {
        chmodSync(join(dir, "package.json"), 0o644);
      }
    });
  });

  it("an install that reports success but lays no tree refuses before any manifest edit", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const added = rhoIn(dir, { ...env, FAKE_PM_NO_INSTALL: "1" }, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 1);
      assert.match(added.stderr, /'@rho-libs\/testpkg' did not land under node_modules/);
      assert.match(added.stderr, /the install reported success but no package root resolves; rho\.toml is untouched/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
    });
  });

  it("remove takes a dependency route, not a package path or file", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const removed = rhoIn(dir, env, "remove", "@rho-libs/testpkg");
      assert.equal(removed.status, 2);
      assert.match(removed.stderr, /'@rho-libs\/testpkg' is not a dependency route/);
      assert.match(removed.stderr, /'rho remove <route>' names the \[dependencies\] entry's key/);
    });
  });

  it("remove of an undeclared route with no hoisted tree names the declared-routes cure", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const removed = rhoIn(dir, env, "remove", "ghost");
      assert.equal(removed.status, 2);
      assert.match(removed.stderr, /'ghost' is not declared in rho\.toml's \[dependencies\] — nothing to remove/);
      assert.match(removed.stderr, /'rho remove' takes a declared route \(the \[dependencies\] keys in rho\.toml\)/);
    });
  });

  it("a failed uninstall refuses and the rho.toml entry stands", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      assert.equal(rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0").status, 0);
      const text = readFileSync(join(dir, "rho.toml"), "utf8");
      const removed = rhoIn(dir, { ...env, FAKE_PM_FAIL: "1" }, "remove", "testpkg");
      assert.equal(removed.status, 1);
      assert.match(removed.stderr, /'npm uninstall @rho-libs\/testpkg' failed \(exit 1\)/);
      assert.match(removed.stderr, /the rho\.toml entry stands/);
      assert.equal(readFileSync(join(dir, "rho.toml"), "utf8"), text);
    });
  });

  it("--as spelling a scoped npm identity refuses: a route is a path segment", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0", "--as", "@scope/pkg");
      assert.equal(added.status, 2);
      assert.match(added.stderr, /invalid route '@scope\/pkg' for 'rho add'/);
      assert.match(added.stderr, /a scoped npm identity is not a route/);
    });
  });

  it("an unparseable package.json is an absent dependencies table, and the add still lands", () => {
    return inScratch(async (dir) => {
      const env = pmEnv(pm, dir);
      writeApp(dir, "testpkg");
      put(dir, "package.json", "{ not json at all");
      const added = rhoIn(dir, env, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      assert.match(readFileSync(join(dir, "rho.toml"), "utf8"), /testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      assert.equal(readJson(join(dir, "package.json")).dependencies["@rho-libs/testpkg"], "^0.3.0", "the install rewrote the broken file into shape");
      const run = rhoIn(dir, env, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");
    });
  });

  it("the acceptance chain: rho init, rho add, the import runs, the books agree", () => {
    return inScratch(async (dir) => {
      const e = pmEnv(pm, dir);
      // The scaffold: a fresh project, no [dependencies] table anywhere.
      const init = rhoIn(dir, e, "init", "hello");
      assert.equal(init.status, 0, init.stdout + init.stderr);
      const project = join(dir, "hello");
      const manifestPath = join(project, "rho.toml");
      assert.ok(!/^\[dependencies\]/m.test(readFileSync(manifestPath, "utf8")), "the scaffold declares no dependency (the reference block is commented)");

      // The add, from inside the scaffolded project: the entry the
      // command writes is the only declaration, the install is the
      // command's, no hand edit anywhere.
      const added = rhoIn(project, e, "add", "@rho-libs/testpkg@^0.3.0");
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const manifestText = readFileSync(manifestPath, "utf8");
      assert.match(manifestText, /testpkg = \{ package = "@rho-libs\/testpkg", version = "\^0\.3\.0" \}/);
      assert.deepEqual(readJson(join(project, "package.json")).dependencies, { "@rho-libs/testpkg": "^0.3.0" });
      assert.deepEqual(readJson(join(project, "package-lock.json")).dependencies, { "@rho-libs/testpkg": "^0.3.0" });

      // The import runs with no further wiring.
      put(project, join("src", "main.rho"), mainFor("testpkg"));
      const run = rhoIn(project, e, "run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "42");

      // The three surfaces agree — the check reads them back.
      const checked = rhoIn(project, e, "deps", "--check");
      assert.equal(checked.status, 0, checked.stdout + checked.stderr);
      assert.match(checked.stdout, /\[dependencies\] and package\.json agree/);
    });
  });
});

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-add-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
