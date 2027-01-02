/**
 * The package-README law: every public package's README carries install
 * lines, quick-start snippets and command tables that were verified by
 * hand once — this harness re-verifies them on every merge, so the files
 * get the same teeth tools/readme.test.mjs gives the root README. Per
 * package, what is machine-checked without a network:
 *
 * - fenced code blocks: the compiler README's quick-start js block RUNS
 *   against the built dist and its stated output is pinned; the std
 *   README's `import "std/json";` fragment compiles through the real std
 *   dependency; the vite-plugin README's vite.config block is
 *   syntax-checked; install blocks are npm-registry invocations — the one
 *   thing this file deliberately does not run — so only their documented
 *   spelling is pinned;
 * - command sessions: the CLI README's single-file commands and its
 *   init/build/run/test/package project session run against the real CLI
 *   in a scratch dir, with the documented exit codes, file paths and
 *   printed results pinned; the maintainer tarball recipes (the packaged
 *   toolchain, the std release check) live in CONTRIBUTING.md and run end
 *   to end there, `rho` served by a shim over the repo's own CLI — no
 *   registry step involved;
 * - manifest/JSON shapes: the vite-plugin README's installed-package
 *   marker is parsed and its `abi` field must equal the compiler's ABI
 *   version pair (read from the compiler source, never hardcoded); the CLI README's rho.toml
 *   blocks must form a manifest the real CLI builds; the vite-plugin's
 *   own generateModuleDeclarations pins the documented `.d.ts` export
 *   shape; the vscode README's tasks.jsonc block parses and its settings
 *   and command tables match the extension's contributes;
 * - links: every relative link resolves from its package dir. Deep links
 *   into GitHub trees cannot be verified offline (tests fetch nothing)
 *   and are skipped by name in GITHUB_TREE_SKIPS below, so the gap stays
 *   visible and the skip list cannot rot silently.
 * - the npm-first catalog law: every package in
 *   `tools/public-packages.mjs`'s PUBLIC list has a README whose install
 *   block installs that package from the registry by name — `npm install`
 *   for the tool packages, `rho add` for the rho source packages (the
 *   rho-project dependency command; the npm two-step is the prose-level
 *   fallback) — carries no parent-relative path (the `../` spellings
 *   presume a checkout tree; the maintainer tarball recipes live in
 *   CONTRIBUTING.md, pinned here) and no source-build workaround, and
 *   every relative link resolves. The
 *   `@rho-libs/*` READMEs' rho examples compile and run clean through the
 *   real compiler over the real package sources, and each example prints
 *   exactly the lines its prose states.
 *
 * Deliberately out of scope here, because the suites that own them check
 * it for real: the vite-plugin's actual vite-build behavior
 * (packages/vite-plugin/test), the installed-library publish path
 * (tools/libpack.test.mjs), cross-package version equality
 * (tools/versions.test.mjs) and the tarball audits (tools/publish.test.mjs).
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { repoDependencyTable, unitNames } from "./package-catalog.mjs";
import { diskResolver, resolveCandidate } from "./import-resolver.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PUBLIC, npmName } from "./public-packages.mjs";
import * as compiler from "../packages/compiler/dist/src/index.js";
const { compile, compileProject, instantiateRho, rhoCanvasGroupFor, VERSION } = compiler;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const STD_DIR = join(ROOT, "packages", "std", "src");

/** packages/<pkg>/README.md as text, for the public packages + vscode. */
function readme(pkg) {
  return readFileSync(join(ROOT, "packages", pkg, "README.md"), "utf8");
}

/** CONTRIBUTING.md as text — the maintainer docs the recipes moved into. */
function contributing() {
  return readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8");
}

/**
 * Every fenced block with its info string and code. Unlike the root
 * README's scanner, fences may be indented (the vscode README nests its
 * install fence in a bullet list), so both fence lines allow leading
 * whitespace.
 */
function fencedBlocks(markdown) {
  const blocks = [];
  for (const match of markdown.matchAll(/^[ \t]*```([a-z]*)\n([\s\S]*?)\n[ \t]*```/gm)) {
    blocks.push({ language: match[1], code: match[2] });
  }
  return blocks;
}

/** The fenced install block's first line — the documented install command. */
function installLine(markdown) {
  const block = fencedBlocks(markdown).find((b) => b.code.startsWith("npm install"));
  assert.ok(block, "no fenced npm install block found");
  return block.code.split("\n")[0];
}

/** The compiler's VERSION, read from its leaf module's source (publish.test.mjs's law). */
function sourceVersion() {
  const source = readFileSync(`${ROOT}packages/compiler/src/version.ts`, "utf8");
  const match = /^export const VERSION = "(.+?)";$/m.exec(source);
  assert.ok(match, "packages/compiler/src/version.ts must export VERSION");
  return match[1];
}

/** The ABI version pair, read from the compiler source — never hardcoded here. */
function sourceAbiVersion() {
  const source = readFileSync(`${ROOT}packages/compiler/src/abi.ts`, "utf8");
  const major = /^export const RHO_ABI_MAJOR = (\d+);$/m.exec(source);
  const minor = /^export const RHO_ABI_MINOR = (\d+);$/m.exec(source);
  assert.ok(major && minor, "packages/compiler/src/abi.ts must export RHO_ABI_MAJOR/RHO_ABI_MINOR");
  return `${major[1]}.${minor[1]}`;
}

/**
 * Deep links into GitHub trees cannot be verified offline — tests fetch
 * nothing — and they are forward-looking until push. Each skip names the
 * README that carries the link; the link test asserts every entry still
 * appears in its README, so this list fails loudly when the link moves
 * instead of rotting into a dead skip.
 */
const GITHUB_TREE_SKIPS = {
  "packages/lsp/README.md": ["https://github.com/play-rho/rho/tree/master/packages/vscode"],
  "packages/cli/README.md": ["https://github.com/play-rho/rho/tree/master/packages/vite-plugin"],
  "packages/playground/README.md": ["https://github.com/play-rho/rho/tree/master/packages/site"],
  "packages/register/README.md": ["https://github.com/play-rho/rho/tree/master/packages/vite-plugin"],
};

/** The markdown with fenced blocks and inline code removed (readme.test.mjs). */
function proseOnly(markdown) {
  return markdown.replace(/```[a-z]*\n[\s\S]*?\n```/g, "").replace(/`[^`\n]*`/g, "");
}

/**
 * Every relative markdown link in the README resolves from the package
 * dir; https and # targets are skipped (no network), and the package's
 * named GitHub-tree skips must still be carried by the README.
 */
function assertLinksResolve(pkg, markdown) {
  const prose = proseOnly(markdown);
  for (const [, target] of prose.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|#)/.test(target)) continue;
    assert.ok(
      existsSync(resolve(join(ROOT, "packages", pkg), target)),
      `packages/${pkg}/README.md links to '${target}', which does not exist beside it`,
    );
  }
  for (const skipped of GITHUB_TREE_SKIPS[`packages/${pkg}/README.md`] ?? []) {
    assert.ok(
      markdown.includes(skipped),
      `the GitHub-tree skip list names '${skipped}', which the README does not carry — prune the entry`,
    );
  }
}

/** Run the repo's CLI (`rho`) through node, capturing status and streams. */
function rho(args, cwd) {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
}

/** One OS-temp scratch dir for a describe block, removed after. */
function scratch(name) {
  const dir = mkdtempSync(join(tmpdir(), `rho-pkgreadme-${name}-`));
  return {
    dir,
    clean() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("@play-rho/compiler README", () => {
  const markdown = readme("compiler");

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install @play-rho/compiler");
  });

  it("the quick-start js block runs against the built dist and prints the stated 5", async () => {
    const block = fencedBlocks(markdown).find((b) => b.language === "js");
    assert.ok(block, "no js block");
    assert.ok(
      block.code.includes('from "@play-rho/compiler"'),
      "the snippet does not import the package by name — rewrite the check",
    );
    const scratchDir = scratch("compiler");
    try {
      const specifier = pathToFileURL(join(ROOT, "packages/compiler/dist/src/index.js")).href;
      const file = join(scratchDir.dir, "snippet.mjs");
      writeFileSync(file, block.code.replaceAll('"@play-rho/compiler"', JSON.stringify(specifier)));
      const run = spawnSync(process.execPath, [file], { encoding: "utf8" });
      assert.equal(
        run.status, 0,
        `the README quick start failed:\n${run.stderr || run.stdout}`,
      );
      assert.equal(run.stdout, "5\n", "the snippet's stated output drifted");
    } finally {
      scratchDir.clean();
    }
  });

  it("every public-surface function the prose names is exported from the package root", () => {
    for (const name of [
      "run",
      "compile",
      "check",
      "compileProject",
      "checkProject",
      "formatResult",
      "emitWasm",
      "instantiateRho",
    ]) {
      assert.equal(typeof compiler[name], "function", `${name} is exported`);
    }
  });

  it("VERSION is exported and is the source's value — the single source of truth", () => {
    assert.equal(VERSION, sourceVersion());
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("compiler", markdown);
  });
});

describe("CONTRIBUTING.md, the maintainer tarball recipe (the package READMEs carry the npm install alone)", () => {
  const markdown = contributing();
  const s = scratch("tarballs");
  after(() => s.clean());

  /** The public packages the recipe documents, as their tarball stems. */
  const DOCUMENTED = ["compiler", "runtime", "resolver", "cli", "vite-plugin", "register", "esbuild-plugin", "lsp", "playground", "std"];
  /**
   * The registry-free core the hermetic run consumes: vite-plugin and
   * playground pull their third-party dependencies (vite, the CodeMirror
   * packages) from the registry, which this file never touches — the
   * reduced install still carries the load-bearing law, that one npm
   * command resolves the inter-package `^0.1.0` ranges against the sibling
   * tarballs.
   */
  const HERMETIC = ["compiler", "runtime", "resolver", "cli", "lsp", "std"];

  it("spells the whole recipe: ten pnpm packs, ten tarballs, one npm install", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("/tmp/rho-packs"));
    assert.ok(block, "no tarball recipe block");
    assert.ok(block.code.includes("pnpm --filter"), "the pack command is a pnpm --filter pack");
    for (const stem of DOCUMENTED) {
      assert.ok(
        block.code.includes(`play-rho-${stem}-<version>.tgz`),
        `the recipe's npm install names the ${stem} tarball`,
      );
    }
    assert.ok(
      markdown.includes("workspace:^"),
      "the recipe's prose says why pnpm packs (the workspace:^ rewrite npm pack leaves in place)",
    );
    // The user surfaces keep the npm install alone: the recipe is
    // maintainer workflow and belongs here, beside the release workflow it
    // precedes.
    for (const pkg of ["compiler", "cli"]) {
      const user = readme(pkg);
      assert.ok(!user.includes("pack-destination"), `packages/${pkg}/README.md still teaches the maintainer pack recipe`);
      assert.ok(!user.includes("Before the packages are on a registry"), `packages/${pkg}/README.md still carries the pre-registry narration`);
    }
  });

  it("carries the library-tarball consumer recipe the user README no longer does", () => {
    // The `mkdir ../consumer` spellings presume a checkout tree, so they
    // are maintainer workflow: the recipe lives here and the user README
    // teaches the registry path instead (pinned by tools/readme.test.mjs).
    const block = fencedBlocks(markdown).find((b) => b.code.includes("npm install ../sample/dist/sample-0.1.0.tgz"));
    assert.ok(block, "the local library-tarball consumer recipe is missing from CONTRIBUTING.md");
    assert.ok(block.code.includes("npm run pack"), "the recipe packs the --lib artifact set first");
    assert.ok(
      fencedBlocks(readme("rho-libs/decimal")).every((b) => !b.code.includes("../")),
      "a @rho-libs README teaches the parent-relative consumer install",
    );
  });

  it("the reduced recipe runs: one npm command installs the registry-free tarballs, the inter-package ^0.1.0 ranges resolve against them, and the installed compiler answers", () => {
    const version = sourceVersion();
    const packDir = join(s.dir, "packs");
    const consumer = join(s.dir, "consumer");
    const pack = ["pnpm", ...HERMETIC.map((p) => `--filter @play-rho/${p}`), "pack", "--pack-destination", packDir].join(" ");
    const install = ["npm install", ...HERMETIC.map((p) => `${packDir}/play-rho-${p}-${version}.tgz`)].join(" ");
    const run = spawnSync("sh", ["-c", `${pack} && mkdir -p ${consumer} && cd ${consumer} && npm init -y >/dev/null && ${install}`], {
      cwd: ROOT,
      encoding: "utf8",
      // Hermetic like the std recipe's run: npm keeps its cache under the
      // test's scratch dir. One third-party name rides beside the tarballs:
      // the cli's externs-from generator reads .d.ts files through
      // typescript, a registry dependency npm resolves on its own.
      env: { ...process.env, npm_config_cache: join(s.dir, "npm-cache") },
    });
    assert.equal(run.status, 0, `the tarball recipe failed:\n${run.stderr || run.stdout}`);
    for (const stem of HERMETIC) {
      assert.ok(
        existsSync(join(consumer, "node_modules/@play-rho", stem)),
        `@play-rho/${stem} landed in the consumer's node_modules`,
      );
    }
    assert.ok(
      // The relocation's layout law: the units ship under src/ — the source
      // root the shipped rho.toml names — and that is where the `std/<unit>`
      // imports resolve.
      existsSync(join(consumer, "node_modules/@play-rho/std/src/hex.rho")),
      "the std tarball's units are where imports resolve",
    );
    // pnpm pack rewrote the workspace:^ ranges: the installed cli's
    // dependencies on the compiler, the runtime (the generated glue imports
    // the runtime, so the CLI carries it for its consumers) and the
    // resolver (the manifest-based project paths read it) are the plain
    // ^0.1.0 the sibling tarballs satisfy (a workspace:^ range is
    // EUNSUPPORTEDPROTOCOL to npm).
    const cli = JSON.parse(
      readFileSync(join(consumer, "node_modules/@play-rho/cli/package.json"), "utf8"),
    );
    assert.deepEqual(cli.dependencies, {
      "@play-rho/compiler": "^0.1.0",
      "@play-rho/resolver": "^0.1.0",
      "@play-rho/runtime": "^0.1.0",
      typescript: "^5.8.0",
    });
    // ESM-only, driven against the installed tree: require() is refused by
    // the exports map (import conditions only), the import answers.
    const requireRun = spawnSync(
      process.execPath,
      ["-e", 'try { require("@play-rho/compiler"); } catch (e) { console.log(e.code); process.exit(0); } process.exit(1);'],
      { cwd: consumer, encoding: "utf8" },
    );
    assert.equal(requireRun.status, 0, requireRun.stderr);
    assert.equal(requireRun.stdout.trim(), "ERR_PACKAGE_PATH_NOT_EXPORTED");
    const importRun = spawnSync(
      process.execPath,
      [
        "-e",
        'import("@play-rho/compiler").then(async (c) => { const r = await c.run(\'fn main() -> i32 { println("hi"); 2 + 3 }\'); console.log(r.exit, JSON.stringify(r.stdout)); });',
      ],
      { cwd: consumer, encoding: "utf8" },
    );
    assert.equal(importRun.status, 0, importRun.stderr);
    assert.equal(importRun.stdout, '5 "hi\\n"\n', "the installed compiler ran the quick-start program");
  });
});

describe("@play-rho/cli README", () => {
  const markdown = readme("cli");
  const s = scratch("cli");
  after(() => s.clean());

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install -g @play-rho/cli");
  });

  it("the install section is the published install alone — no pre-registry tarball fallback", () => {
    // The user install path is `npm install -g @play-rho/cli`; the checkout
    // tarball fallback is maintainer workflow and lives in CONTRIBUTING.md.
    assert.ok(!markdown.includes("Before the packages are on a registry"), "the install section carries the pre-registry narration");
    assert.ok(!fencedBlocks(markdown).some((b) => b.code.includes("npm install -g /tmp")), "the install section teaches a tarball fallback install");
    assert.ok(!markdown.includes("pack-destination"), "the install section teaches the maintainer pack step");
    assert.ok(contributing().includes("pnpm install && pnpm build"), "the checkout build lives in CONTRIBUTING.md");
  });

  describe("the Single files command table, run for real", () => {
    before(() => {
      writeFileSync(join(s.dir, "math.rho"), "fn main() -> i32 { 2 + 3 }\n");
      writeFileSync(
        join(s.dir, "hello.rho"),
        'fn main() -> i32 {\n  println("hello, world");\n  0\n}\n',
      );
      writeFileSync(
        join(s.dir, "inc.rho"),
        "/// Adds one to a number.\npub fn inc(x: i32) -> i32 { x + 1 }\n\nfn main() -> i32 { 0 }\n",
      );
      writeFileSync(join(s.dir, "bad.rho"), "fn main() -> i32 { nope }\n");
    });

    it("rho build program.rho -o program.wasm writes the module", () => {
      const run = rho(["build", "math.rho", "-o", "program.wasm"], s.dir);
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.ok(run.stdout.startsWith("wrote program.wasm"), run.stdout);
      assert.ok(existsSync(join(s.dir, "program.wasm")), "the wasm is beside the source");
    });

    it("rho check prints '<file>: ok'", () => {
      const run = rho(["check", "math.rho"], s.dir);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "math.rho: ok\n");
    });

    it("rho run compiles and runs main() and exits with the status main() returned", () => {
      const run = rho(["run", "math.rho"], s.dir);
      assert.equal(run.status, 5, "the exit status must be main()'s return");
      const hello = rho(["run", "hello.rho"], s.dir);
      assert.equal(hello.status, 0);
      assert.equal(hello.stdout, "hello, world\n");
    });

    it("rho doc emits the pub API with the /// lines as the description", () => {
      const run = rho(["doc", "inc.rho"], s.dir);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /### `inc`/);
      assert.match(run.stdout, /pub fn inc\(x: i32\) -> i32/);
      assert.match(run.stdout, /Adds one to a number\./);
    });

    it("rho doc --builtins documents the builtin surface, taking no file", () => {
      const run = rho(["doc", "--builtins"], s.dir);
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.startsWith("# rho builtins"), run.stdout.slice(0, 80));
      assert.ok(run.stdout.length > 1000, "the builtin document is not empty");
    });

    it("rho check --diagnostics json answers tooling: JSON on stdout, nonzero exit", () => {
      const run = rho(["check", "bad.rho", "--diagnostics", "json"], s.dir);
      assert.notEqual(run.status, 0, "a broken program must not pass");
      const parsed = JSON.parse(run.stdout);
      assert.ok(Array.isArray(parsed) && parsed.length > 0, "a JSON diagnostic array");
      assert.ok(parsed[0].message && parsed[0].severity, "diagnostics carry message and severity");
    });

    it("rho fmt formats *.rho files in place; the manual spells --check", () => {
      assert.equal(rho(["init", "proj"], s.dir).status, 0);
      const run = rho(["fmt", "src/"], join(s.dir, "proj"));
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.match(run.stdout, /already formatted/);
    });

    it("every command's manual spells the flags the README documents", () => {
      const help = (args) => rho([...args, "--help"], s.dir);
      const build = help(["build"]);
      assert.equal(build.status, 0);
      for (const flag of [
        "--dts",
        "--web",
        "--lib",
        "--diagnostics json",
        "--initial-pages",
        "--max-pages",
        "--fixed-memory",
        "--oom-hook",
        "--profile",
      ]) {
        assert.ok(build.stdout.includes(flag), `rho build --help spells '${flag}'`);
      }
      const run = help(["run"]);
      assert.equal(run.status, 0);
      for (const flag of ["--wasmtime", "--extern"]) {
        assert.ok(run.stdout.includes(flag), `rho run --help spells '${flag}'`);
      }
      const fmt = help(["fmt"]);
      assert.equal(fmt.status, 0);
      assert.ok(fmt.stdout.includes("--check"), "rho fmt --help spells '--check'");
      const doc = help(["doc"]);
      assert.equal(doc.status, 0);
      assert.ok(doc.stdout.includes("--builtins"), "rho doc --help spells '--builtins'");
      // The README names both spellings of the manual.
      assert.equal(rho(["help", "build"], s.dir).status, 0, "rho help build works");
    });

    it("rho version prints the toolchain version — the compiler's VERSION", () => {
      const run = rho(["version"], s.dir);
      assert.equal(run.status, 0);
      assert.equal(run.stdout, `rho ${sourceVersion()}\n`);
    });
  });

  describe("the Projects session, run for real", () => {
    it("rho init scaffolds a hello-world project (and rho new is the same thing)", () => {
      const run = rho(["init", "my-project"], s.dir);
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.match(run.stdout, /scaffolded 'my-project'/);
      for (const file of ["rho.toml", "README.md", "src/main.rho", "src/main.test.rho", ".gitignore"]) {
        assert.ok(existsSync(join(s.dir, "my-project", file)), `the scaffold creates ${file}`);
      }
      assert.equal(rho(["new", "twin"], s.dir).status, 0, "rho new is an alias of rho init");
      assert.ok(existsSync(join(s.dir, "twin", "rho.toml")));
    });

    it("rho build writes target/<name>/<name>.wasm", () => {
      const run = rho(["build"], join(s.dir, "my-project"));
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.ok(
        run.stdout.startsWith("wrote target/my-project/my-project.wasm"),
        run.stdout,
      );
      assert.ok(existsSync(join(s.dir, "my-project", "target/my-project/my-project.wasm")));
    });

    it("rho run builds, then runs the built module: hello, world", () => {
      const run = rho(["run"], join(s.dir, "my-project"));
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.equal(run.stdout, "hello, world\n");
    });

    it("rho test runs the scaffold's *.test.rho smoke suite green out of the box", () => {
      const run = rho(["test"], join(s.dir, "my-project"));
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.match(run.stdout, /smoke/);
      assert.match(run.stdout, /1 passed, 0 failed/);
    });

    it("rho package writes target/package/<name>-<version>.zip", () => {
      const run = rho(["package"], join(s.dir, "my-project"));
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.ok(
        run.stdout.startsWith("wrote target/package/my-project-0.1.0.zip"),
        run.stdout,
      );
      assert.ok(existsSync(join(s.dir, "my-project", "target/package/my-project-0.1.0.zip")));
    });

    it("the README's rho.toml blocks ([package] + [build]) are a manifest the CLI builds", () => {
      const blocks = fencedBlocks(markdown).filter((b) => b.language === "toml");
      assert.equal(blocks.length, 2, "the README shows two rho.toml snippets");
      const proj = join(s.dir, "toml-proj");
      // The scaffold provides src/main.rho; the README's manifest shapes it.
      assert.equal(rho(["init", "toml-proj"], s.dir).status, 0);
      rmSync(join(proj, "rho.toml"));
      writeFileSync(join(proj, "rho.toml"), blocks.map((b) => b.code).join("\n") + "\n");
      const run = rho(["build"], proj);
      assert.equal(run.status, 0, `the documented manifest is not accepted:\n${run.stderr}`);
    });

    it("the Build profiles paragraph's key set is real: [build] and a profile accept the nine documented keys", () => {
      // The README's build-profiles prose says a profile "carries the same
      // keys as [build]" and names all nine. Both halves must hold against
      // the real CLI. Two manifests, because the compatibility matrix
      // refuses fixed-memory beside max-pages across tables: the first
      // manifest exercises the [build] keys (dts = true writes the
      // declarations the key promises), the second the profile keys.
      const proj = join(s.dir, "keys-proj");
      assert.equal(rho(["init", "keys-proj"], s.dir).status, 0);
      rmSync(join(proj, "rho.toml"));
      writeFileSync(
        join(proj, "rho.toml"),
        [
          "[package]",
          'name = "keys-proj"',
          'version = "0.1.0"',
          "",
          "[build]",
          "initial-pages = 1",
          "max-pages = 4",
          "stack-budget = 4000",
          "dts = true",
          "debug = true",
          "",
        ].join("\n"),
      );
      const run = rho(["build"], proj);
      assert.equal(run.status, 0, `the documented [build] keys were refused:\n${run.stderr}`);
      // The scaffold carries no pub fn, and dts declares exported surfaces —
      // give it one, then the dts = true build must write the declarations.
      writeFileSync(
        join(proj, "src/main.rho"),
        "pub fn twice(x: i32) -> i32 { x * 2 }\n\nfn main() -> i32 { twice(2) }\n",
      );
      const exported = rho(["build"], proj);
      assert.equal(exported.status, 0, exported.stderr || exported.stdout);
      assert.ok(
        existsSync(join(proj, "target/keys-proj/keys-proj.d.ts")),
        "dts = true in [build] writes the declarations",
      );
      rmSync(join(proj, "rho.toml"));
      writeFileSync(
        join(proj, "rho.toml"),
        [
          "[package]",
          'name = "keys-proj"',
          'version = "0.1.0"',
          "",
          "[build]",
          "initial-pages = 1",
          "",
          "[profiles.release]",
          'oom = "hook"',
          "fixed-memory = true",
          'module-name = "renamed"',
          'features = ["simd"]',
          "",
        ].join("\n"),
      );
      const profiled = rho(["build", "--profile", "release"], proj);
      assert.equal(profiled.status, 0, `the documented [profiles] keys were refused:\n${profiled.stderr}`);
    });
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("cli", markdown);
  });
});

describe("the root README's library session, run for real", () => {
  // The front door's walkthrough — scaffold, test, build, pack — is the
  // session a fresh user types, so it runs here exactly as documented,
  // `rho` served by a shim over the repo's own CLI. The publish step
  // itself is the owner's action and stays out of the gates; the session
  // is proven up to the tarball it would publish.
  const rootMarkdown = readFileSync(join(ROOT, "README.md"), "utf8");
  const s = scratch("root-lib-session");
  after(() => s.clean());

  it("the documented session block scaffolds, tests, builds and packs the tarball", () => {
    const block = fencedBlocks(rootMarkdown).find((b) => b.code.startsWith("rho init --lib sample"));
    assert.ok(block, "the README carries no library session block — rewrite the check");
    // The session's last line is `npm publish` — the author's own action
    // against the real registry, which a gate never performs. The run
    // here is everything up to it: the steps whose products this gate
    // can verify honestly.
    assert.ok(
      block.code.includes("npm publish"),
      "the session no longer ends in the publish step — rewrite the check",
    );
    const session = block.code
      .split("\n")
      .filter((line) => !line.startsWith("npm publish"))
      .join("\n");
    const bin = join(s.dir, "bin");
    mkdirSync(bin, { recursive: true });
    const shim = join(bin, "rho");
    writeFileSync(shim, `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
    chmodSync(shim, 0o755);
    const run = spawnSync("sh", ["-c", session], {
      cwd: s.dir,
      encoding: "utf8",
      // Hermetic like the std release check's run: npm keeps its cache
      // under this test's scratch dir, so the session never needs a
      // writable ~/.npm.
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        npm_config_cache: join(s.dir, "npm-cache"),
      },
    });
    assert.equal(run.status, 0, `the documented session failed:\n${run.stdout}\n${run.stderr}`);
    const version = sourceVersion();
    const tarball = join(s.dir, "sample", "dist", `sample-${version}.tgz`);
    assert.ok(
      existsSync(tarball),
      `the session's pack step did not land dist/sample-${version}.tgz — the README's tarball name drifted`,
    );
    assert.match(run.stdout, /1 passed/, "the scaffold's own test suite passes before a line is written");
  });
});

describe("@play-rho/std README", () => {
  const markdown = readme("std");
  const s = scratch("std");
  after(() => s.clean());

  it("carries a rho add block naming this package — the rho-project dependency command", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.startsWith("rho add"));
    assert.ok(block, "no fenced rho add block — a rho source package teaches the rho-project flow");
    assert.ok(block.code.includes("@play-rho/std"), "the rho add block does not name the package");
    assert.ok(
      markdown.includes("`npm install @play-rho/std`"),
      "the manual fallback (the same entry beside npm install) is spelled for the reader",
    );
  });

  it("the `import \"std/json\";` fragment compiles through the real std dependency", async () => {
    const block = fencedBlocks(markdown).find((b) => b.language === "rho");
    assert.ok(block, "no rho block");
    const project = compileProject(block.code, {
      // Only the std dependency's rooted candidates resolve; the module law
      // answers a file module with a located source and a directory module
      // with its whole tree. A unit's bare sibling imports ride the
      // package-root location's rooted spellings — answering a RELATIVE
      // spelling out of the std root would hand the compiler a different
      // file than the one it probed, and the import would read as two
      // modules.
      resolve: (path, importingFile) =>
        path.startsWith(STD_DIR) ? resolveCandidate(path, importingFile) : null,
      scopes: [{ dir: ROOT, dependencies: [{ name: "std", root: STD_DIR }] }],
    });
    const compiled = project.result;
    assert.equal(
      compiled.ok,
      true,
      compiled.ok ? "" : compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"),
    );
    const instance = await instantiateRho(compiled.wasm.slice());
    assert.equal(instance.exports.__rho_live_objects(), 0, "no objects left alive");
  });

  describe("the std release check, run end to end from CONTRIBUTING.md (pnpm pack + tarball install, no registry)", () => {
    /** The `rho` the recipe sees: a shim over the repo's own CLI. */
    let bin;
    before(() => {
      bin = join(s.dir, "bin");
      mkdirSync(bin, { recursive: true });
      const shim = join(bin, "rho");
      writeFileSync(shim, `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
      chmodSync(shim, 0o755);
    });

    it("the pinned recipe runs and the installed std answers the run", () => {
      const version = sourceVersion();
      const packDir = join(s.dir, "std-pack");
      const consumer = join(s.dir, "std-consumer");
      const recipeBlock = fencedBlocks(contributing())
        // The std release check (not the packaged-toolchain recipe above it).
        .find((b) => b.code.includes("/tmp/std-pack"))
        .code.replaceAll("/tmp/std-pack", packDir)
        .replaceAll("/tmp/std-consumer", consumer)
        .replaceAll("<version>", version);
      assert.ok(
        recipeBlock.includes("rho run"),
        "the recipe block does not end in the documented run — rewrite the check",
      );
      const run = spawnSync("sh", ["-c", recipeBlock], {
        cwd: join(ROOT, "packages", "std"),
        encoding: "utf8",
        // The recipe's npm keeps its cache under this test's scratch dir: a
        // hermetic run never needs a writable ~/.npm, which a sandboxed or
        // locked-down machine refuses.
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          npm_config_cache: join(s.dir, "npm-cache"),
        },
      });
      assert.equal(run.status, 0, `the documented recipe failed:\n${run.stderr || run.stdout}`);
      assert.match(run.stdout, /4e6f/, "the run must print the documented hex");
      assert.ok(
        existsSync(join(consumer, "node_modules/@play-rho/std/src/hex.rho")),
        "the tarball install landed in the consumer's node_modules",
      );
      // The tarball name the README's comment promises.
      assert.ok(
        existsSync(join(packDir, `play-rho-std-${version}.tgz`)),
        "the tarball is not named play-rho-std-<version>.tgz",
      );
    });

    it("the tarball's payload is the manifest, the src/ tree, the README and the license — nothing else", () => {
      const packDir = join(s.dir, "std-pack");
      const tarball = join(packDir, `play-rho-std-${sourceVersion()}.tgz`);
      const list = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });
      assert.equal(list.status, 0);
      const entries = list.stdout.trim().split("\n");
      // The relocation's payload law, as the README states it: the manifest,
      // the source tree under src/, the README and the license — nothing
      // else ships. The units ride src/ in either module shape (a flat
      // `src/<stem>.rho` or a `src/<name>/` directory whose entry `mod.rho`
      // the archive carries, its sibling files beside it); hex at src/'s
      // root is the tree the `std/<unit>` imports resolve against.
      const payload = new Set([
        "package/rho.toml",
        "package/package.json",
        "package/README.md",
        "package/LICENSE",
      ]);
      assert.ok(entries.includes("package/src/hex.rho"), "the hex unit ships under src/");
      assert.ok(
        entries.some((f) => /^package\/src\/.+\/mod\.rho$/.test(f)),
        "a directory module's entry rides src/",
      );
      assert.equal(
        entries.filter((f) => !payload.has(f) && !f.startsWith("package/src/")).sort().join(","),
        "",
        "the tarball's only other payload is the manifest, README and license",
      );
      // The packaged src/ tree serves every unit the package's own rho.toml
      // names: the canonical tree (packages/std/src, where the relocation
      // moved it) and the tarball agree, unit for unit.
      const shippedUnits = new Set();
      for (const f of entries.filter((f) => f.startsWith("package/src/"))) {
        const rel = f.slice("package/src/".length);
        if (rel.endsWith(".rho") && !rel.includes("/")) {
          shippedUnits.add(rel.slice(0, -".rho".length));
        } else if (rel.endsWith("/mod.rho")) {
          shippedUnits.add(rel.slice(0, rel.indexOf("/")));
        }
      }
      assert.deepEqual(
        [...shippedUnits].sort(),
        unitNames(join(ROOT, "packages", "std", "src")),
        "the tarball serves the canonical unit set",
      );
    });
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("std", markdown);
  });
});

describe("@play-rho/lsp README", () => {
  const markdown = readme("lsp");
  const manifest = JSON.parse(readFileSync(join(ROOT, "packages/lsp/package.json"), "utf8"));

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install -g @play-rho/lsp");
  });

  it("'this installs the rho-lsp executable': the bin entry exists in dist", () => {
    assert.equal(manifest.bin["rho-lsp"], "./dist/src/bin.js");
    assert.ok(existsSync(join(ROOT, "packages/lsp/dist/src/bin.js")), "the bin target is built");
    assert.equal(manifest.bin["rho-dap"], "./dist/src/debug/bin.js");
    assert.ok(existsSync(join(ROOT, "packages/lsp/dist/src/debug/bin.js")), "the dap bin target is built");
  });

  it("the runtime dependencies are exactly the compiler, the CLI and the shared resolver, as the prose claims", () => {
    assert.deepEqual(Object.keys(manifest.dependencies), [
      "@play-rho/cli",
      "@play-rho/compiler",
      "@play-rho/resolver",
    ]);
  });

  it("'imported from @play-rho/lsp/analysis': the export exists and loads Node-free", async () => {
    assert.equal(manifest.exports["./analysis"].import, "./dist/src/analysis/index.js");
    assert.ok(existsSync(join(ROOT, "packages/lsp/dist/src/analysis/index.js")));
    const analysis = await import(pathToFileURL(join(ROOT, "packages/lsp/dist/src/analysis/index.js")).href);
    assert.ok(Object.keys(analysis).length > 0, "the analysis module exports its surface");
  });

  it("links only to files that exist beside it (GitHub-tree deep links are skipped by name)", () => {
    assertLinksResolve("lsp", markdown);
  });
});

describe("@play-rho/playground README", () => {
  const markdown = readme("playground");

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install @play-rho/playground");
  });

  it("the named core runner functions are exported from the framework-free core entry", async () => {
    const core = await import(
      pathToFileURL(join(ROOT, "packages/playground/dist/src/core-index.js")).href
    );
    for (const name of ["compileProgram", "executeProgram", "runProgram"]) {
      assert.equal(typeof core[name], "function", `${name} is exported from the core`);
    }
  });

  it("the share-links claim: encode and decode are exported from the package root", async () => {
    const pkg = await import(
      pathToFileURL(join(ROOT, "packages/playground/dist/src/index.js")).href
    );
    for (const name of ["encodeProgram", "decodeProgram", "programFromUrl"]) {
      assert.equal(typeof pkg[name], "function", `${name} is exported`);
    }
  });

  it("links only to files that exist beside it (GitHub-tree deep links are skipped by name)", () => {
    assertLinksResolve("playground", markdown);
  });
});

describe("@play-rho/vite-plugin README", () => {
  const markdown = readme("vite-plugin");
  const abi = sourceAbiVersion();

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install -D @play-rho/vite-plugin");
  });

  it("the installed-package marker parses and its abi is the compiler's ABI version", () => {
    // The README states the marker abbreviated (the ellipsis stands for the
    // flavor's own tail: a standalone package's `shape`, a dynamic-core
    // package's `core` pair) — the abi pair and the package-relative module
    // path are the parts that must track the compiler.
    const match = /\{ "abi": "([^"]+)", "module": "(\.[^"]*\.wasm)", … \}/.exec(markdown);
    assert.ok(match, "the README does not show the marker shape — rewrite the check");
    assert.equal(match[1], abi, "the marker's abi field must track the ABI version pair");
    assert.ok(match[2].startsWith("./"), "the module path is package-relative");
  });

  it("rhoPlugin and the exported browserslist mapping are on the package root", async () => {
    const dist = await import(
      pathToFileURL(join(ROOT, "packages/vite-plugin/dist/index.js")).href
    );
    for (const name of ["rhoPlugin", "browserslistForRoot", "browserslistSimdDecision"]) {
      assert.equal(typeof dist[name], "function", `${name} is exported`);
    }
  });

  it("the vite.config.mjs block is valid JavaScript", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("rhoPlugin()"));
    assert.ok(block, "no vite.config block");
    const s = scratch("viteconfig");
    try {
      const file = join(s.dir, "vite.config.mjs");
      writeFileSync(file, block.code);
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `the config snippet does not parse:\n${checked.stderr}`);
    } finally {
      s.clean();
    }
  });

  it("the documented module surface (one fn per pub fn plus main, liveObjects, setWrite) is what generateModuleDeclarations writes", async () => {
    const project = compileProject(
      'pub fn twice(x: i32) -> i32 { x * 2 }\n\nfn main() -> i32 {\n  println(twice(21));\n  0\n}\n',
      { path: "app.rho" },
    );
    assert.equal(project.result.ok, true, "the sample app compiles");
    const dist = await import(pathToFileURL(join(ROOT, "packages/vite-plugin/dist/index.js")).href);
    const dts = dist.generateModuleDeclarations(project.result.wasm, { moduleName: "app" });
    assert.ok(dts, "the plugin generates declarations for the module");
    // The vite flavor's wrappers are lazy — the wasm loads when the first
    // wrapper runs — so every export answers a promise, exactly
    // what the plugin's own test pins beside the transform.
    assert.match(dts, /export declare const twice: \(x: number\) => Promise<number>/);
    assert.match(dts, /export declare const main: \(\) => Promise<number>/);
    assert.match(dts, /export declare const liveObjects: \(\) => Promise<number>/);
    assert.match(dts, /export declare function setWrite\(/);
    assert.ok(dts.includes(`rho ABI ${abi}`), "the generated file stamps the ABI");
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("vite-plugin", markdown);
  });
});

describe("@play-rho/register README", () => {
  const markdown = readme("register");

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install @play-rho/register");
  });

  it("the quick-start app snippet parses and names the module surface the hooks serve", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes('from "./math.rho"'));
    assert.ok(block, "no app.mjs quick-start block");
    const s = scratch("register-app");
    try {
      const file = join(s.dir, "app.mjs");
      writeFileSync(file, block.code);
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `the snippet does not parse:\n${checked.stderr}`);
      for (const name of ["double(21)", "main()"]) {
        assert.ok(block.code.includes(name), `the snippet does not show: ${name}`);
      }
    } finally {
      s.clean();
    }
  });

  it("the externs wrapper snippet parses and is the documented rhoRegister({ externs }) spelling", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("rhoRegister"));
    assert.ok(block, "no rho-register.mjs wrapper block");
    const s = scratch("register-wrapper");
    try {
      const file = join(s.dir, "rho-register.mjs");
      writeFileSync(file, block.code);
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `the snippet does not parse:\n${checked.stderr}`);
    } finally {
      s.clean();
    }
    assert.ok(block.code.includes('externs: "./rho-env.mjs"'), "the wrapper does not spell the externs option");
  });

  it("the documented surface is exported from the built package", async () => {
    const dist = await import(pathToFileURL(join(ROOT, "packages/register/dist/index.js")).href);
    assert.equal(typeof dist.rhoRegister, "function", "rhoRegister is exported");
    assert.equal(typeof dist.makeHooks, "function", "makeHooks is exported");
    const hooks = dist.makeHooks();
    assert.equal(typeof hooks.resolve, "function", "resolve hook");
    assert.equal(typeof hooks.load, "function", "load hook");
    assert.ok(new dist.RhoModuleError("x") instanceof Error, "RhoModuleError is exported");
    assert.throws(() => dist.makeHooks({ nope: true }), /unknown rhoRegister option 'nope'/, "unknown options refuse by name");
  });

  it("links only to files that exist beside it (GitHub-tree deep links are skipped by name)", () => {
    assertLinksResolve("register", markdown);
  });
});

describe("@play-rho/esbuild-plugin README", () => {
  const markdown = readme("esbuild-plugin");

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install -D @play-rho/esbuild-plugin");
  });

  it("the quick-start build snippet parses and is the documented rhoEsbuildPlugin spelling", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("rhoEsbuildPlugin()"));
    assert.ok(block, "no build.mjs quick-start block");
    const s = scratch("esbuild-quickstart");
    try {
      const file = join(s.dir, "build.mjs");
      writeFileSync(file, block.code);
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `the snippet does not parse:\n${checked.stderr}`);
    } finally {
      s.clean();
    }
    for (const name of ["bundle: true", 'format: "esm"']) {
      assert.ok(block.code.includes(name), `the snippet does not show: ${name}`);
    }
  });

  it("rhoEsbuildPlugin and the RhoCompileError family are on the package root", async () => {
    const dist = await import(pathToFileURL(join(ROOT, "packages/esbuild-plugin/dist/index.js")).href);
    assert.equal(typeof dist.rhoEsbuildPlugin, "function", "rhoEsbuildPlugin is exported");
    const plugin = dist.rhoEsbuildPlugin();
    assert.equal(plugin.name, "@play-rho/esbuild-plugin", "the plugin's rollup-style name");
    assert.equal(typeof plugin.setup, "function", "the plugin's setup hook");
    assert.ok(new dist.RhoCompileError("x") instanceof Error, "RhoCompileError is exported");
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("esbuild-plugin", markdown);
  });
});

describe("@play-rho/webpack-plugin README", () => {
  const markdown = readme("webpack-plugin");

  it("carries an install block naming this package (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install -D @play-rho/webpack-plugin");
  });

  it("the quick-start config snippet parses and is the documented rhoWebpackPlugin spelling", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("rhoWebpackPlugin()"));
    assert.ok(block, "no webpack.config.mjs quick-start block");
    const s = scratch("webpack-quickstart");
    try {
      const file = join(s.dir, "webpack.config.mjs");
      writeFileSync(file, block.code);
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `the snippet does not parse:\n${checked.stderr}`);
    } finally {
      s.clean();
    }
    for (const name of ['module: true', 'library: { type: "module" }', "topLevelAwait: true"]) {
      assert.ok(block.code.includes(name), `the snippet does not show: ${name}`);
    }
  });

  it("rhoWebpackPlugin, the RhoCompileError family and the browserslist mapping are on the package root", async () => {
    const dist = await import(pathToFileURL(join(ROOT, "packages/webpack-plugin/dist/index.js")).href);
    assert.equal(typeof dist.rhoWebpackPlugin, "function", "rhoWebpackPlugin is exported");
    const plugin = dist.rhoWebpackPlugin();
    assert.equal(plugin.name, "@play-rho/webpack-plugin", "the plugin's name");
    assert.equal(typeof plugin.apply, "function", "the plugin's apply hook");
    assert.ok(new dist.RhoCompileError("x") instanceof Error, "RhoCompileError is exported");
    assert.equal(typeof dist.browserslistForRoot, "function", "browserslistForRoot is exported");
    assert.equal(typeof dist.browserslistSimdDecision, "function", "browserslistSimdDecision is exported");
    assert.equal(typeof dist.browserslistFeatureDecision, "function", "browserslistFeatureDecision is exported");
  });

  it("unknown options are refused by name, as the README documents", async () => {
    const dist = await import(pathToFileURL(join(ROOT, "packages/webpack-plugin/dist/index.js")).href);
    assert.throws(() => dist.rhoWebpackPlugin({ featurz: [] }), /unknown rhoWebpackPlugin option 'featurz'/);
    assert.throws(() => dist.rhoWebpackPlugin({ features: ["nope"] }), /unknown feature 'nope'/);
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("webpack-plugin", markdown);
  });
});

describe("rho (vscode) README", () => {
  const markdown = readme("vscode");
  const dir = join(ROOT, "packages", "vscode");
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const contributes = manifest.contributes;

  it("carries the install block naming both global installs (the calls themselves stay manual)", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("npm install -g @play-rho/cli"));
    assert.ok(block, "no install block");
    assert.ok(block.code.includes("npm install -g @play-rho/lsp"), "the lsp install is documented too");
  });

  it("the tasks.jsonc block parses and every task is a rho task with a documented command", () => {
    const block = fencedBlocks(markdown).find((b) => b.language === "jsonc");
    assert.ok(block, "no jsonc block");
    // jsonc: full-line // comments are legal; a trailing one after a value
    // fails the parse loudly, which is fine for a documented snippet.
    const json = block.code
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n");
    const parsed = JSON.parse(json);
    assert.equal(parsed.version, "2.0.0");
    const documented = new Set(["build", "check", "test", "fmt", "run"]);
    for (const task of parsed.tasks) {
      assert.equal(task.type, "rho", `${task.label}: a rho task`);
      assert.ok(documented.has(task.command), `${task.label}: command '${task.command}' is documented`);
      assert.deepEqual(task.problemMatcher, ["$rho", "$rho-test"]);
    }
  });

  it("the settings table matches the extension's contributes, defaults included", () => {
    const properties = contributes.configuration.properties;
    for (const [, name, statedDefault] of markdown.matchAll(/\| `([^`]+)` \| `([^`]+)` \|/g)) {
      if (!name.startsWith("rho.")) continue;
      const property = properties[name];
      assert.ok(property, `the README documents '${name}', which contributes does not define`);
      assert.deepEqual(
        property.default,
        JSON.parse(statedDefault),
        `${name}: the documented default drifted from contributes`,
      );
    }
  });

  it("the commands table names exactly the commands contributes registers, in the palette's spelling", () => {
    // The palette renders `category: title` — the README documents that
    // spelling, so the pin composes it (a command without a category, or a
    // title that drifts from the docs, breaks loudly).
    const titles = contributes.commands.map((c) => `${c.category}: ${c.title}`).sort();
    const documented = [...markdown.matchAll(/\| `(rho: [^`]+)` \|/g)].map((m) => m[1]).sort();
    assert.deepEqual(documented, titles);
  });

  it("the $rho and $rho-test problem matchers exist in contributes", () => {
    assert.deepEqual(
      contributes.problemMatchers.map((m) => `$${m.name}`).sort(),
      ["$rho", "$rho-test"],
    );
  });

  it("every test file the Development section enumerates exists", () => {
    for (const [, file] of markdown.matchAll(/`(test\/[a-z-]+\.test\.mjs)`/g)) {
      assert.ok(existsSync(join(dir, file)), `${file} does not exist`);
    }
  });

  it("links only to files that exist beside it (GitHub-tree deep links are skipped by name)", () => {
    assertLinksResolve("vscode", markdown);
  });
});

describe("@play-rho/prettier-plugin-rho README", () => {
  const markdown = readme("prettier-plugin-rho");

  it("carries an install block naming this package beside prettier (the registry call itself stays manual)", () => {
    assert.equal(installLine(markdown), "npm install -D prettier @play-rho/prettier-plugin-rho");
  });

  it("the .prettierrc block parses and names the package as the plugin", () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("plugins"));
    assert.ok(block, "no prettier config block");
    const parsed = JSON.parse(block.code);
    assert.deepEqual(parsed.plugins, ["@play-rho/prettier-plugin-rho"]);
  });

  it("the programmatic quick-start parses and is the documented parser spelling", async () => {
    const block = fencedBlocks(markdown).find((b) => b.code.includes("prettier.format"));
    assert.ok(block, "no programmatic quick-start block");
    const s = scratch("prettier-quickstart");
    try {
      const file = join(s.dir, "snippet.mjs");
      writeFileSync(file, block.code);
      const checked = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(checked.status, 0, `the snippet does not parse:\n${checked.stderr}`);
    } finally {
      s.clean();
    }
    assert.ok(block.code.includes('parser: "rho"'), "the snippet must select the rho parser");
    assert.ok(block.code.includes("@play-rho/prettier-plugin-rho"), "the snippet must import this package");
  });

  it("the plugin is on the package root: default and named exports answer the same object", async () => {
    const dist = await import(pathToFileURL(join(ROOT, "packages/prettier-plugin-rho/dist/index.js")).href);
    assert.equal(typeof dist.rhoPrettierPlugin, "object", "rhoPrettierPlugin is exported");
    assert.equal(dist.default, dist.rhoPrettierPlugin, "the default export is the plugin");
    assert.deepEqual(dist.rhoPrettierPlugin.languages[0].extensions, [".rho"], "the .rho extension is declared");
  });

  it("links only to files that exist beside it", () => {
    assertLinksResolve("prettier-plugin-rho", markdown);
  });
});

describe("every package README, the user install path", () => {
  // The published npm install is the first instruction in every package's
  // README; the pre-registry tarball recipes and the checkout build are
  // maintainer workflow, kept in CONTRIBUTING.md and pinned there.
  const READMES = readdirSync(join(ROOT, "packages"))
    .filter((pkg) => existsSync(join(ROOT, "packages", pkg, "README.md")))
    .sort();

  it("no README carries the pre-registry narration or a checkout install", () => {
    assert.ok(READMES.length >= 12, "the package list itself drifted — rewrite the check");
    for (const pkg of READMES) {
      const markdown = readme(pkg);
      for (const banned of [
        "not on a registry yet",
        "Before the packages are on a registry",
        "The tarballs until the registry",
        "npm link",
        "pnpm install && pnpm build",
      ]) {
        assert.ok(!markdown.includes(banned), `packages/${pkg}/README.md carries '${banned}' — the maintainer recipe lives in CONTRIBUTING.md`);
      }
    }
  });

  it("each README's first npm install block names the published package", () => {
    for (const pkg of READMES) {
      const markdown = readme(pkg);
      const block = fencedBlocks(markdown).find((b) => b.code.startsWith("npm install"));
      if (!block) continue; // internal packages document no install; their hosts do
      assert.ok(
        block.code.includes("@play-rho/"),
        `packages/${pkg}/README.md's install block installs an unnamed package`,
      );
      assert.ok(
        !block.code.includes("tgz"),
        `packages/${pkg}/README.md's install block installs a tarball instead of the published package`,
      );
    }
  });
});

describe("every public package README (the release catalog), the npm-first law", () => {
  // tools/public-packages.mjs's PUBLIC list is the one catalog the release
  // surfaces read, so it is the one catalog this walk reads: a package a
  // user must be able to npm install teaches exactly that, with a README
  // whose instructions never presume the checkout tree.
  const SOURCE_BUILD_BANNED = [
    "pnpm install",
    "pnpm build",
    "pnpm pack",
    "pnpm --filter",
    "npm link",
    "not on a registry yet",
    "Before the packages are on a registry",
  ];

  for (const pkg of PUBLIC) {
    const name = npmName(pkg);
    const path = join(ROOT, "packages", pkg, "README.md");

    it(`${name}: the README exists beside the manifest`, () => {
      assert.ok(existsSync(path), `packages/${pkg}/README.md is missing — a public package teaches its own install`);
    });

    const markdown = existsSync(path) ? readFileSync(path, "utf8") : "";

    it(`${name}: the install block installs this package from the registry`, () => {
      // A rho source package (std, every @rho-libs/*) is consumed by a rho
      // project: its install instruction is `rho add <name>` — the command
      // that records the manifest route and installs through the project's
      // package manager. A tool package is installed by npm directly. Both
      // spellings name the registry package; neither installs a tarball.
      const isSource = pkg === "std" || pkg.startsWith("rho-libs/");
      const lead = isSource ? "rho add" : "npm install";
      const block = fencedBlocks(markdown).find((b) => b.code.startsWith(lead));
      assert.ok(
        block,
        isSource
          ? "no fenced rho add block — a rho source package teaches the rho-project dependency command"
          : "no fenced npm install block — the README must teach the registry install",
      );
      assert.ok(
        block.code.includes(name),
        `the install block does not name ${name}: ${block.code.split("\n")[0]}`,
      );
      assert.ok(
        !block.code.includes("tgz"),
        "the install block installs a tarball instead of the published package",
      );
      if (isSource) {
        // The two-step is the documented fallback, spelled once in prose —
        // never the fenced flow a reader copies.
        assert.ok(
          markdown.includes(`\`npm install ${name}\``),
          "the manual fallback (the same entry beside npm install) is spelled for the reader",
        );
        assert.ok(
          !fencedBlocks(markdown).some((b) => b.code.startsWith("npm install") && b.code.includes(name)),
          "a fenced npm install block rides beside the rho add flow — the two-step is prose-level fallback only",
        );
      }
    });

    it(`${name}: no parent-relative path and no source-build workaround`, () => {
      assert.ok(
        !markdown.includes("../"),
        "a `../` path is a checkout-tree instruction — spell the registry path (maintainer recipes live in CONTRIBUTING.md)",
      );
      for (const banned of SOURCE_BUILD_BANNED) {
        assert.ok(!markdown.includes(banned), `carries '${banned}' — the source-build recipe belongs in CONTRIBUTING.md`);
      }
    });

    it(`${name}: links only to files that exist beside it`, () => {
      assertLinksResolve(pkg, markdown);
    });
  }
});

describe("the @rho-libs package READMEs: the examples compile, run and print what the prose states", () => {
  // The libraries' README examples are user-facing usage: each block
  // compiles against the real package sources over the catalog's
  // dependency table, runs to a leak-free exit, and prints exactly the
  // lines its prose states — pinned here the way tools/readme.test.mjs
  // pins the root README's blocks. A new example states its result in the
  // prose and adds its pin below; a block with a main that matches no pin
  // fails the coverage law.
  const LIB_EXAMPLE_OUTPUTS = [
    { pkg: "rho-libs/collections", marker: "d.pushFront(0);", stdout: "0 2 1\n" },
    { pkg: "rho-libs/binary", marker: "e.varint(1, 1337);", stdout: "field 1 = 1337\nend of fields\n" },
    {
      pkg: "rho-libs/crypto",
      marker: 'crypto.sha256Str("abc")',
      stdout: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n",
    },
    { pkg: "rho-libs/csv", marker: "csv.parse(doc).mapErr", stdout: "2 records, first name: Ada\n" },
    { pkg: "rho-libs/ini", marker: "ini.valueBytes(doc, p, 0, 0)", stdout: "port = 8080\n" },
    { pkg: "rho-libs/xml", marker: 'xml.overStr("<p>hi</p>")', stdout: "0 open p\n3 text hi\n5 close p\nother\n" },
    { pkg: "rho-libs/graphics", marker: "image.combineAlpha(255, 190)", stdout: "128\n190\n" },
    { pkg: "rho-libs/audio", marker: "dsp.magnitude(re, im)", stdout: "2.0 0.0\n0.0 1.0 0.0 -1.0\n" },
    {
      pkg: "rho-libs/web",
      marker: "canvas.pixelsBuffer(4, 2);",
      stdout: "at 1,0: 255 0 0 255\nat 0,0: 0 0 0 0\n",
    },
    { pkg: "rho-libs/nn", marker: "a.matmul(b)", stdout: "17.0 39.0\n" },
    {
      pkg: "rho-libs/kernels",
      marker: "gemm.matmul(a, b, 2, 2, 2)",
      stdout: "120.0 300.0\n19.0 22.0 43.0 50.0\n",
    },
    { pkg: "rho-libs/decimal", marker: 'decimal.fromString("1.005")', stdout: "0.3\n1.01\n" },
    { pkg: "rho-libs/tensors", marker: "tensors.writeTensor[f64](a)", stdout: "4 cells, 144 bytes\n" },
    { pkg: "rho-libs/ndarray", marker: "array.fromElements([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3])", stdout: "[[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]\n9.0 6\n[1.0, 2.0, 3.0, 4.0, 5.0, 9.0] 1\n" },
    { pkg: "rho-libs/ndarray", marker: "numeric.matmul(a, b)", stdout: "[[70.0, 100.0], [150.0, 220.0]]\n[40.0, 60.0] 2\n10.0\n" },
    { pkg: "rho-libs/ndarray", marker: "anyarray.asArray[i32](e)", stdout: "i32[2, 2] tag 7\n3\nrefused\n" },
    { pkg: "rho-libs/ndarray", marker: "array.sameBuffer(a, t)", stdout: "[[1.0, 2.0], [7.0, 4.0]] [[1.0, 7.0], [2.0, 4.0]]\ntrue true\n" },
    { pkg: "rho-libs/ndarray", marker: "array.tryGet2(t, 3, 0)", stdout: "5.0 2.0\nrefused\n[4.0, 3.0]\n" },
    { pkg: "rho-libs/ndarray", marker: "numeric.mulAddInto(c, a, b, c)", stdout: "[[10.0, 40.0], [90.0, 160.0]]\n[[false, true], [false, true]]\n[[11.0, 22.0], [33.0, 44.0]]\n[[22.0, 44.0], [66.0, 88.0]] 4\n" },
    { pkg: "rho-libs/ndarray", marker: "numeric.normInf(a)", stdout: "35.0\n[[true, false, true], [false, false, true]] 3\n5.0 35.0 10.0\n" },
    { pkg: "rho-libs/ndarray", marker: "numeric.dot(x, x)", stdout: "[[56.0, 62.0], [139.0, 154.0]]\n14.0\n[[2.0, 4.0], [1.0, 5.0], [3.0, 6.0]]\n" },
    { pkg: "rho-libs/ndarray", marker: "array.window(a, [0, 1], [2, 2])", stdout: "[40.0, 50.0, 60.0]\n[10.0, 40.0]\n[[20.0, 30.0], [50.0, 60.0]]\nrefused ndarray: index 2 out of bounds on axis 1 of length 3\n" },
    { pkg: "rho-libs/ndarray", marker: "numeric.mulInto(out, col, row)", stdout: "[[11.0, 21.0, 31.0, 41.0], [12.0, 22.0, 32.0, 42.0], [13.0, 23.0, 33.0, 43.0]]\n[[10.0, 20.0, 30.0, 40.0], [20.0, 40.0, 60.0, 80.0], [30.0, 60.0, 90.0, 120.0]] 12\ntrue 12\n" },
    { pkg: "rho-libs/ndarray", marker: "linalggeneric.solve(a, b)", stdout: "[[1.0], [3.0]]\n5.0\n" },
  ];

  const resolveImport = diskResolver();
  const scopes = [{ dir: ROOT, dependencies: repoDependencyTable() }];

  const LIB_PKGS = PUBLIC.filter((p) => p.startsWith("rho-libs/"));
  for (const pkg of LIB_PKGS) {
    const markdown = readme(pkg);
    const blocks = fencedBlocks(markdown).filter((b) => b.language === "rho");

    it(`packages/${pkg}/README.md carries an example at all`, () => {
      assert.ok(blocks.length >= 1, "the README teaches no usage — a source library shows a program that runs");
    });

    for (const [at, block] of blocks.entries()) {
      const pin = LIB_EXAMPLE_OUTPUTS.find((entry) => entry.pkg === pkg && block.code.includes(entry.marker));
      it(`packages/${pkg}/README.md example ${at + 1}: compiles, runs clean, prints the prose's lines`, async () => {
        const project = compileProject(block.code, { path: `${pkg.replace("/", "-")}-${at}.rho`, resolve: resolveImport, scopes });
        const compiled = project.result;
        assert.equal(
          compiled.ok,
          true,
          `the README example does not compile:\n${compiled.ok ? "" : compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}\n---\n${block.code}`,
        );
        // The canvas group is the one host binding a README example
        // reaches today (web/canvas); a new host-bound example makes the
        // instantiate below refuse naming the missing group, and the
        // harness gains that binding beside the example that needs it.
        const canvas = rhoCanvasGroupFor(compiled.wasm);
        const stdout = { text: "" };
        const instance = await instantiateRho(
          compiled.wasm.slice(),
          (chunk, fd) => {
            if (fd === 1) stdout.text += chunk;
          },
          undefined,
          canvas ? { imports: canvas.imports } : undefined,
        );
        canvas?.attach(instance);
        let trapped = null;
        try {
          instance.exports.main();
        } catch (err) {
          trapped = err instanceof Error ? err.message : String(err);
        }
        assert.equal(trapped, null, `the README example traps: ${trapped}`);
        assert.equal(instance.exports.__rho_live_objects(), 0, "the example left heap objects alive");
        if (pin) {
          assert.equal(stdout.text, pin.stdout, "the example does not print the lines its prose states");
        }
      });
    }

    it(`packages/${pkg}/README.md pins a documented result for every example`, () => {
      for (const block of blocks) {
        if (!/\bfn main\(\)/.test(block.code)) continue;
        assert.ok(
          LIB_EXAMPLE_OUTPUTS.some((entry) => entry.pkg === pkg && block.code.includes(entry.marker)),
          `an example states no pinned result:\n${block.code}`,
        );
      }
      // Every pin matches a live block, so a moved or rewritten example
      // re-keys its pin instead of rotting into a dead entry.
      for (const pin of LIB_EXAMPLE_OUTPUTS.filter((entry) => entry.pkg === pkg)) {
        assert.ok(
          blocks.some((block) => block.code.includes(pin.marker)),
          `the result pin keyed on ${JSON.stringify(pin.marker)} matches no block — the example moved; re-key the pin`,
        );
      }
    });
  }
});
