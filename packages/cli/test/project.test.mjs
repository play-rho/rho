/**
 * Black-box tests of the manifest-based project flow: `rho init`/`rho new`,
 * and the manifest-aware `rho build`, `rho run`, `rho test` and
 * `rho package`. Each run starts the built CLI as a new process, exactly the
 * way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { declareStdDependency, installPackage, STD_PKG_ROOT } from "./std-fixture.mjs";
import { instantiateRho, readRhoAbi } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so manifest discovery and search see that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-proj-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

/**
 * A minimal STORE-zip reader for the `rho package` assertions: walks the
 * central directory and hands back { name, data, dosTime, dosDate, method }
 * per entry. `rho package` writes stored (uncompressed) entries only.
 */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate the end-of-central-directory record (signature 0x06054b50).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "zip: end of central directory found");
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count; n++) {
    assert.equal(view.getUint32(at, true), 0x02014b50, "zip: central record signature");
    const method = view.getUint16(at + 10, true);
    const dosTime = view.getUint16(at + 12, true);
    const dosDate = view.getUint16(at + 14, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    // The local header carries the same name length; data follows it.
    const localNameLen = view.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLen;
    entries.push({
      name,
      method,
      dosTime,
      dosDate,
      data: new TextDecoder().decode(bytes.subarray(dataStart, dataStart + size)),
      bytes: bytes.subarray(dataStart, dataStart + size),
    });
    at += 46 + nameLen;
  }
  return entries;
}

describe("rho projects", () => {
  it("help lists the project commands", () => {
    const help = rho("--help");
    for (const row of ["rho init", "rho new", "rho package"]) {
      assert.ok(help.stdout.includes(row), `the command list should mention '${row}'`);
    }
    for (const [cmd, usage] of [["init", "init [<dir>] [--force]"], ["new", "new [<dir>] [--force]"], ["package", "package [<dir>]"]]) {
      const page = rho("help", cmd);
      assert.ok(page.stdout.includes(`Usage: rho ${usage}`), `rho help ${cmd} should spell its usage`);
    }
    assert.match(rho("help", "package").stdout, /rho\.toml/);
  });

  it("init scaffolds a hello-world project that builds and runs", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "init", "hello");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        result.stdout,
        [
          `created ${join("hello", "rho.toml")}`,
          `created ${join("hello", "README.md")}`,
          `created ${join("hello", "src", "main.rho")}`,
          `created ${join("hello", "src", "main.test.rho")}`,
          `created ${join("hello", ".gitignore")}`,
          `scaffolded 'hello' — run 'rho run' inside ${join("hello")} to build and run it`,
          "",
        ].join("\n"),
      );

      const manifest = readFileSync(join(dir, "hello", "rho.toml"), "utf8");
      assert.match(manifest, /^\[package\]\nname = "hello"\nversion = "0\.1\.0"\n/);
      assert.match(readFileSync(join(dir, "hello", ".gitignore"), "utf8"), /\/target/);

      const main = readFileSync(join(dir, "hello", "src", "main.rho"), "utf8");
      assert.equal(
        main,
        [
          '// `println` writes a line; "${expr}" interpolates any value with Show.',
          "// The [dependencies] table in rho.toml names the packages an import",
          "// resolves through — the standard library (@play-rho/std) is no",
          "// exception.",
          "",
          // The unit main — a status main is the test suite's verdict, not
          // a hello-world's.
          "fn main() {",
          '  println("hello, world");',
          "}",
          "",
        ].join("\n"),
      );

      const projectDir = join(dir, "hello");
      const run = rhoIn(projectDir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello, world\n");

      // The scaffolded program is formatted and checks clean.
      assert.equal(rhoIn(projectDir, "fmt", "--check", "src").status, 0);
      assert.equal(rhoIn(projectDir, "check", join("src", "main.rho")).status, 0);
    }));

  it("the fresh scaffold compiles with zero warnings and runs its pinned output", () =>
    inScratch((dir) => {
      // The clean-first-run law: a brand-new project compiles with no
      // diagnostic of any severity. Warnings surface on stderr even when a
      // command succeeds, so every command's stderr must stay empty — and
      // `rho run` prints exactly the line the template pins.
      assert.equal(rhoIn(dir, "init", "clean").status, 0);
      const project = join(dir, "clean");

      const check = rhoIn(project, "check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stdout, "src/main.rho: ok\n");
      assert.equal(check.stderr, "");

      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /^wrote target\/clean\/clean\.wasm \(\d+ bytes\)\n$/);
      assert.equal(build.stderr, "");

      const run = rhoIn(project, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello, world\n");
      assert.equal(run.stderr, "");

      const test = rhoIn(project, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.equal(test.stdout, "✔ smoke — the scaffold compiles and runs\n1 passed, 0 failed\n");
      assert.equal(test.stderr, "");

      assert.equal(rhoIn(project, "fmt", "--check", "src").status, 0);
    }));

  it("init with no directory scaffolds the working directory", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "init");
      assert.equal(result.status, 0, result.stderr);
      assert.ok(existsSync(join(dir, "rho.toml")));
      assert.match(readFileSync(join(dir, "rho.toml"), "utf8"), /name = "[^"]+"/);
      assert.equal(rhoIn(dir, "run").stdout, "hello, world\n");
    }));

  it("new is an alias of init", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "new", "aliased");
      assert.equal(result.status, 0, result.stderr);
      assert.ok(existsSync(join(dir, "aliased", "src", "main.rho")));
    }));

  it("init refuses a non-empty directory without --force, never clobbers with it", () =>
    inScratch((dir) => {
      const project = join(dir, "occupied");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "notes.txt"), "someone was here\n");
      writeFileSync(join(project, "src", "main.rho"), "fn main() -> i32 {\n  7\n}\n");

      const refused = rhoIn(dir, "init", "occupied");
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /refusing to scaffold into non-empty/);
      assert.match(refused.stderr, /--force/);
      assert.equal(readFileSync(join(project, "notes.txt"), "utf8"), "someone was here\n");
      assert.equal(readFileSync(join(project, "src", "main.rho"), "utf8"), "fn main() -> i32 {\n  7\n}\n");

      // --force proceeds but only adds what is missing; nothing is rewritten.
      const forced = rhoIn(dir, "init", "occupied", "--force");
      assert.equal(forced.status, 0, forced.stderr);
      assert.match(forced.stdout, /kept occupied\/src\/main\.rho/);
      assert.match(forced.stdout, /created occupied\/rho\.toml/);
      assert.equal(readFileSync(join(project, "src", "main.rho"), "utf8"), "fn main() -> i32 {\n  7\n}\n");
      assert.ok(!forced.stdout.includes("created occupied/src/main.rho"), "existing source must not be recreated");

      // A second run with --force finds nothing left to create.
      const again = rhoIn(dir, "init", "occupied", "--force");
      assert.equal(again.status, 0, again.stderr);
      assert.match(again.stdout, /nothing to scaffold/);
    }));

  it("init refuses a target that exists and is not a directory", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a-file"), "x\n");
      const result = rhoIn(dir, "init", "a-file");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /exists and is not a directory/);
    }));

  it("init derives a usable package name from an awkward directory name", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "init", "my app!");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /scaffolded 'my-app'/);
      assert.match(readFileSync(join(dir, "my app!", "rho.toml"), "utf8"), /name = "my-app"/);
    }));

  it("build writes target/<name>/<name>.wasm, which instantiates and runs", () =>
    inScratch(async (dir) => {
      assert.equal(rhoIn(dir, "init", "gadget").status, 0);
      const project = join(dir, "gadget");
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      assert.match(built.stdout, /wrote target\/gadget\/gadget\.wasm \(\d+ bytes\)\n$/);

      const instance = await instantiateRho(readFileSync(join(project, "target", "gadget", "gadget.wasm")));
      assert.equal(typeof instance.exports.main, "function");
      assert.equal(instance.exports.__rho_live_objects(), 0);

      // An explicit -o overrides the project's default location.
      const custom = rhoIn(project, "build", "-o", "custom.wasm");
      assert.equal(custom.status, 0, custom.stderr);
      assert.match(custom.stdout, /wrote custom\.wasm/);
      assert.ok(existsSync(join(project, "custom.wasm")));
    }));

  it("build with no file and no manifest is the old missing-input error", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "build");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /no rho\.toml found in this directory or above/);
      assert.match(result.stderr, /rho init/);
      assert.equal(rhoIn(dir, "package").status, 2);
      assert.match(rhoIn(dir, "package").stderr, /no rho\.toml found/);
    }));

  it("run in a project builds the entry and runs it, from any subdirectory", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "answer").status, 0);
      const project = join(dir, "answer");
      writeFileSync(
        join(project, "src", "main.rho"),
        'fn main() -> i32 {\n  println("the answer");\n  42\n}\n',
      );

      const fromRoot = rhoIn(project, "run");
      assert.equal(fromRoot.status, 42, fromRoot.stderr);
      // The program printed, so its return value stays quiet — the same law
      // as the single-file `rho run`.
      assert.equal(fromRoot.stdout, "the answer\n");

      // The manifest is found by walking up, so a subdirectory works too.
      mkdirSync(join(project, "src", "nested"), { recursive: true });
      const fromDeep = rhoIn(join(project, "src", "nested"), "run");
      assert.equal(fromDeep.status, 42, fromDeep.stderr);
      assert.equal(fromDeep.stdout, "the answer\n");

      // The built module sits at the project's target path afterwards.
      assert.ok(existsSync(join(project, "target", "answer", "answer.wasm")));
    }));

  it("run --wasmtime works on the project's entry", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "wt").status, 0);
      const project = join(dir, "wt");
      const result = rhoIn(project, "run", "--wasmtime");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /hello, world\n/);
    }));

  it("a std-importing project builds a plain WASI command — std flattens at compile time", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      // The scaffold's hello world prints through the builtin println alone;
      // the std law gets its own entry: a std-importing main written into a
      // scaffolded project. If std resolved anywhere but compile time, this
      // artifact could not be a plain WASI command.
      assert.equal(rhoIn(dir, "init", "stdwt").status, 0);
      const project = join(dir, "stdwt");
      declareStdDependency(project);
      writeFileSync(
        join(project, "src", "main.rho"),
        'import "std/fmt";\n\nfn main() -> i32 {\n  println(fmt.i32(7, fmt.spec()));\n  0\n}\n',
      );
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const wasmPath = join(project, "target", "stdwt", "stdwt.wasm");
      const imports = WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(wasmPath)))
        .map((imp) => `${imp.module}.${imp.name}`)
        .sort();
      assert.deepEqual(
        imports,
        ["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"],
        "the std-importing artifact imports only standard WASI",
      );
      const plain = spawnSync("wasmtime", ["run", wasmPath], { encoding: "utf8" });
      assert.equal(plain.error, undefined);
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "7\n");
    }));

  it("run --wasmtime compiles a std-importing file the same way", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      // The file's scratch declares the standard library (the manifest and
      // the install), and the external engine runs what the compile built.
      declareStdDependency(dir);
      writeFileSync(
        join(dir, "one.rho"),
        'import "std/fmt";\n\nfn main() -> i32 {\n  let mut spec = fmt.spec();\n  spec.prec = 0;\n  println(fmt.str("one with std", spec));\n  9\n}\n',
      );
      const result = rhoIn(dir, "run", "one.rho", "--wasmtime");
      assert.equal(result.status, 9, result.stderr);
      assert.match(result.stdout, /one with std\n/);
    }));

  it("test --wasmtime runs a std-importing test through the external engine", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      declareStdDependency(dir);
      writeFileSync(
        join(dir, "std.test.rho"),
        '// title: std under wasmtime\nimport "std/fmt";\nfn main() -> i32 {\n  assert(fmt.i32(3, fmt.spec()).len() == 1, "len");\n  0\n}\n',
      );
      const result = rhoIn(dir, "test", "--wasmtime");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /✔ std under wasmtime\n/);
      assert.match(result.stdout, /1 passed, 0 failed\n$/);
    }));

  it("a project's compile error is reported with the entry's relative path", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "broken").status, 0);
      const project = join(dir, "broken");
      writeFileSync(
        join(project, "src", "main.rho"),
        'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n',
      );
      for (const command of ["build", "run"]) {
        const result = rhoIn(project, command);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /(?:^|\/)src\/main\.rho:2:16: error\[E0208\]/, command);
      }
    }));

  it("test searches the whole project, rooted at the manifest, from any subdirectory", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "tested").status, 0);
      const project = join(dir, "tested");
      mkdirSync(join(project, "tests"), { recursive: true });
      writeFileSync(
        join(project, "tests", "sums.test.rho"),
        '// title: Sums\nfn main() -> i32 {\n  assert(2 + 2 == 4, "sums");\n  0\n}\n',
      );
      writeFileSync(join(project, "src", "helper.test.rho"), "fn main() -> i32 {\n  0\n}\n");

      const fromRoot = rhoIn(project, "test");
      assert.equal(fromRoot.status, 0, fromRoot.stdout + fromRoot.stderr);
      assert.match(fromRoot.stdout, /✔ Sums\n/);
      assert.match(fromRoot.stdout, /✔ src\/helper\.test\.rho\n/);
      // The scaffold's own smoke test (src/main.test.rho) runs with them.
      assert.match(fromRoot.stdout, /3 passed, 0 failed\n$/);

      const fromSub = rhoIn(join(project, "tests"), "test");
      assert.equal(fromSub.status, 0, fromSub.stdout + fromSub.stderr);
      assert.match(fromSub.stdout, /3 passed, 0 failed\n$/);

      // An explicit path keeps the old single-root behavior.
      const explicit = rhoIn(project, "test", "tests");
      assert.match(explicit.stdout, /1 passed, 0 failed\n$/);

      // --list names files relative to the working directory.
      const listed = rhoIn(join(project, "tests"), "test", "--list");
      assert.equal(listed.stdout, `../src/helper.test.rho\n../src/main.test.rho\nsums.test.rho\n`);
    }));

  it("test in a project without test files names the project as the search root", () =>
    inScratch((dir) => {
      // Hand-made, not `rho init`: the scaffold ships a passing smoke test,
      // so a fresh project never lands in this no-tests case.
      const project = join(dir, "bare");
      mkdirSync(join(project, "nested"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "bare"\nversion = "0.1.0"\n');
      const result = rhoIn(join(project, "nested"), "test");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /no '\*\.test\.rho' test files found under the project at/);
    }));

  it("malformed manifests are clean positioned errors, never silent fallbacks", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "sick").status, 0);
      const project = join(dir, "sick");
      const manifestPath = join(project, "rho.toml");

      // Manifest-level faults: every project command refuses to work.
      const cases = [
        ['[package]\nname "x"\n', /rho\.toml:2:6: expected '=' after key 'name'/],
        ["[package]\nnmae = \"typo\"\n", /unknown '\[package\]' key 'nmae' — known keys: name, version, source, entry/],
        ["[packages]\n", /unknown table '\[packages\]' — rho\.toml only has '\[package\]', '\[build\]', '\[abi\]', '\[host\]', '\[lib\]', '\[link\]', '\[web\]', '\[dependencies\]', '\[features\]' and '\[profiles\.<name>\]' tables/],
        ["[package]\nname = \"x\"\nversion = 1\n", /'version' must be a quoted string, found integer/],
        ["[package]\nname = \"x\"\nentry = 5\n", /'entry' must be a quoted string, found integer/],
        ["[package]\nname = \"x\"\nnamespace = true\n", /'namespace' must be a quoted string, found boolean/],
        // `source` is its own arm — the source root's normalization — not the
        // shared quoted-string throw the other [package] keys ride.
        ["[package]\nname = \"x\"\nsource = 3\n", /'\[package\] source' must be a quoted relative directory, found integer/],
        ["[package]\nname = \"x\"\nversion = \"1\"\n", /invalid version '1' — use three numbers like '0\.1\.0'/],
        ["[package]\nname = \"bad name!\"\n", /invalid package name 'bad name!'/],
        ['[package]\nname = "x"\nentry = "../outside.rho"\n', /invalid entry '\.\.\/outside\.rho'/],
      ];
      for (const [text, pattern] of cases) {
        writeFileSync(manifestPath, text);
        for (const command of ["run", "test", "package", "build", "pack"]) {
          const result = rhoIn(project, command);
          assert.equal(result.status, 1, `${command} should fail on: ${text}`);
          assert.match(result.stderr, pattern, `${command} on: ${text}`);
        }
      }
      // The [host] table's value law: the spelled target is exact, the key
      // set is known, the value is a string.
      const hostCases = [
        ['[host]\ntarget = "wasmtime"\n', /unknown '\[host\] target' 'wasmtime' — the build targets are: wasm, browser, node/],
        ["[host]\ntarget = 3\n", /'\[host\] target' must be a quoted string, found integer/],
        ["[host]\ntiers = \"x\"\n", /unknown '\[host\]' key 'tiers' — known keys: wasi, target/],
      ];
      for (const [text, pattern] of hostCases) {
        writeFileSync(manifestPath, '[package]\nname = "x"\nversion = "0.1.0"\n' + text);
        const result = rhoIn(project, "build");
        assert.equal(result.status, 1, `build should fail on: ${text}`);
        assert.match(result.stderr, pattern, `build on: ${text}`);
      }

      // A missing entry file is refused by the commands that compile it;
      // `rho test` only roots its search at the manifest, so it still works.
      writeFileSync(manifestPath, '[package]\nname = "x"\nentry = "src/gone.rho"\n');
      for (const command of ["run", "build", "package"]) {
        const result = rhoIn(project, command);
        assert.equal(result.status, 1, command);
        assert.match(result.stderr, /entry 'src\/gone\.rho' does not exist/, command);
      }
    }));

  it("a manifest saved with a UTF-8 BOM builds: the mark is encoding, not content", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "bommed").status, 0);
      const project = join(dir, "bommed");
      const manifestPath = join(project, "rho.toml");
      writeFileSync(manifestPath, "\uFEFF" + readFileSync(manifestPath, "utf8"));
      const run = rhoIn(project, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello, world\n");
      assert.equal(rhoIn(project, "pack").status, 0);
    }));

  it("[host].target selects the cfg target arms and records the built policy", async () =>
    inScratch(async (dir) => {
      const project = join(dir, "hosted");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "rho.toml"),
        '[package]\nname = "hosted"\nversion = "0.1.0"\n\n[host]\ntarget = "node"\n',
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        '#[cfg(target(node))]\nfn arm() -> i32 { 7 }\n\n#[cfg(not(target(node)))]\nfn arm() -> i32 { 3 }\n\nfn main() -> i32 { arm() }\n',
      );
      const out = join(project, "hosted.wasm");
      const result = rhoIn(project, "build", "-o", out);
      assert.equal(result.status, 0, result.stderr);
      const instance = await instantiateRho(readFileSync(out));
      assert.equal(Number(instance.exports.main()), 7, "the node arm builds under [host] target = node");
      // The section records the decision: the target-node build policy.
      const caps = readRhoAbi(readFileSync(out)).capabilities;
      assert.ok(caps.includes("target-node"), `capabilities: ${caps.join(", ")}`);
    }));

  it("build --diagnostics json works in project mode too, naming files from the project", () =>
    inScratch((dir) => {
      const project = join(dir, "sick");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "sick"\nversion = "0.1.0"\n');
      writeFileSync(
        join(project, "src", "main.rho"),
        'fn main() -> i32 {\n  let x: i32 = "text";\n  let y: bool = 1;\n  x\n}\n',
      );
      const result = rhoIn(project, "build", "--diagnostics", "json");
      assert.equal(result.status, 1);
      const list = JSON.parse(result.stdout);
      assert.equal(list.length, 2);
      // The label is the file's path relative to the working directory — the
      // same label the pretty-printed diagnostics use.
      assert.equal(list[0].file, join("src", "main.rho"));
      assert.equal(list[0].line, 2);
      assert.equal(list[0].col, 16);
      assert.equal(list[0].severity, "error");
      assert.equal(list[0].code, "E0208");
      assert.equal(list[1].line, 3);
      assert.equal(existsSync(join(project, "target")), false, "nothing is built on failure");
    }));

  it("the manifest may rely on the defaults: name, version and entry are optional", () =>
    inScratch((dir) => {
      const project = join(dir, "defaults");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), "[package]\n");
      writeFileSync(join(project, "src", "main.rho"), "fn main() -> i32 {\n  5\n}\n");
      const run = rhoIn(project, "run");
      assert.equal(run.status, 5, run.stderr);
      const built = rhoIn(project, "build");
      assert.match(built.stdout, /wrote target\/defaults\/defaults\.wasm/);
    }));

  it("test ignores the entry file: a project without src/main.rho still tests", () =>
    inScratch((dir) => {
      const project = join(dir, "entryless");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "entryless"\nversion = "0.1.0"\n');
      writeFileSync(join(project, "only.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      assert.equal(rhoIn(project, "test").status, 0);
      // But building the (missing) entry is a clean error.
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /entry 'src\/main\.rho' does not exist/);
    }));

  // ------------------------------------------------------------------
  // rho package: the distributable zip and its determinism.
  // ------------------------------------------------------------------

  it("package writes target/package/<name>-<version>.zip with the module, manifest and sources", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "boxed").status, 0);
      const project = join(dir, "boxed");
      const result = rhoIn(project, "package");
      assert.equal(result.status, 0, result.stderr);
      assert.match(
        result.stdout,
        /wrote target\/package\/boxed-0\.1\.0\.zip \(3 entries, \d+ bytes\)\n/,
      );
      assert.match(
        result.stdout,
        /unpack it anywhere and 'rho run' the project it becomes — or the shipped module as it stands: 'rho run boxed\.wasm'\n$/,
      );

      const archive = readZip(readFileSync(join(project, "target", "package", "boxed-0.1.0.zip")));
      assert.deepEqual(
        archive.map((entry) => entry.name),
        ["boxed.wasm", "rho.toml", join("src", "main.rho")],
      );
      assert.equal(archive[0].data.length > 0, true, "the wasm entry is not empty");
      assert.equal(archive[1].data, readFileSync(join(project, "rho.toml"), "utf8"), "the manifest ships as-is");
      assert.equal(
        archive[2].data,
        readFileSync(join(project, "src", "main.rho"), "utf8"),
        "the source ships as-is",
      );

      // Determinism: every entry is stored uncompressed with the fixed DOS
      // epoch 1980-01-01 00:00 — and two runs produce identical bytes.
      for (const entry of archive) {
        assert.equal(entry.method, 0, `${entry.name}: stored, not deflated`);
        assert.equal(entry.dosTime, 0x0000, `${entry.name}: fixed time`);
        assert.equal(entry.dosDate, 0x0021, `${entry.name}: fixed date`);
      }
      const first = readFileSync(join(project, "target", "package", "boxed-0.1.0.zip"));
      assert.equal(rhoIn(project, "package").status, 0);
      const second = readFileSync(join(project, "target", "package", "boxed-0.1.0.zip"));
      assert.deepEqual([...first], [...second], "two package runs must be byte-identical");
    }));

  it("package is deterministic across a rebuild and from another working directory", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "stable").status, 0);
      const project = join(dir, "stable");
      assert.equal(rhoIn(project, "package").status, 0);
      const first = readFileSync(join(project, "target", "package", "stable-0.1.0.zip"));

      // A second run — every source mtime has changed by now — is identical.
      assert.equal(rhoIn(project, "package").status, 0);
      const second = readFileSync(join(project, "target", "package", "stable-0.1.0.zip"));
      assert.deepEqual([...first], [...second]);

      // The same package command from a subdirectory of the project.
      mkdirSync(join(project, "deeper"), { recursive: true });
      assert.equal(rhoIn(join(project, "deeper"), "package").status, 0);
      const third = readFileSync(join(project, "target", "package", "stable-0.1.0.zip"));
      assert.deepEqual([...first], [...third]);
    }));

  it("package ships every imported source, at its project-relative path", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "multi").status, 0);
      const project = join(dir, "multi");
      writeFileSync(
        join(project, "src", "vector.rho"),
        "pub struct Point {\n  x: i32,\n  y: i32,\n}\n\npub fn sum(p: Point) -> i32 {\n  return p.x + p.y;\n}\n",
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        'import "vector";\n\nfn main() -> i32 {\n  let p = vector.Point { x: 20, y: 22 };\n  println("${vector.sum(p)}");\n  return vector.sum(p);\n}\n',
      );
      assert.equal(rhoIn(project, "run").status, 42);

      const result = rhoIn(project, "package");
      assert.equal(result.status, 0, result.stderr);
      const archive = readZip(readFileSync(join(project, "target", "package", "multi-0.1.0.zip")));
      assert.deepEqual(
        archive.map((entry) => entry.name).sort(),
        ["multi.wasm", "rho.toml", join("src", "main.rho"), join("src", "vector.rho")],
      );
      const vector = archive.find((entry) => entry.name === join("src", "vector.rho"));
      assert.equal(vector.data, readFileSync(join(project, "src", "vector.rho"), "utf8"));

      // The zipped tree is a complete project: unpack and the module runs.
      const unpacked = join(dir, "unpacked");
      mkdirSync(join(unpacked, "src"), { recursive: true });
      for (const entry of archive) {
        if (entry.name === "rho.toml" || entry.name.endsWith(".rho")) {
          writeFileSync(join(unpacked, entry.name), entry.data);
        }
      }
      const rerun = rhoIn(unpacked, "run");
      assert.equal(rerun.status, 42, rerun.stderr);
      assert.equal(rerun.stdout, "42\n");
    }));

  it("the zip entry names use '/' separators regardless of platform", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "slashes").status, 0);
      const project = join(dir, "slashes");
      assert.equal(rhoIn(project, "package").status, 0);
      const names = readZip(readFileSync(join(project, "target", "package", "slashes-0.1.0.zip"))).map(
        (entry) => entry.name,
      );
      for (const name of names) {
        assert.ok(!name.includes("\\"), `entry name must not carry a backslash: ${name}`);
      }
      assert.ok(names.includes("src/main.rho"), names.join(", "));
    }));

  it("project commands ignore target/ and node_modules/ when searching tests", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "hygiene").status, 0);
      const project = join(dir, "hygiene");
      // A stale copy of the program inside the build output must never run.
      mkdirSync(join(project, "target", "hygiene"), { recursive: true });
      writeFileSync(join(project, "target", "hygiene", "junk.test.rho"), "fn main() -> i32 {\n  99\n}\n");
      writeFileSync(join(project, "real.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      const result = rhoIn(project, "test");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      // The smoke test carries a title, so its result line names the title.
      assert.equal(
        result.stdout,
        "✔ real.test.rho\n✔ smoke — the scaffold compiles and runs\n2 passed, 0 failed\n",
      );
    }));
});

describe("rho check's file-argument shapes", () => {
  /**
   * One manifest project with a library module and an entry that imports
   * it, plus a lone file OUTSIDE the project for the no-manifest law.
   * `lib.rho` is deliberately shaped so the root rules would refuse it (a
   * `pub struct` crossing a `pub fn`'s boundary is fine for a module and
   * refuses as an export shape) — the same shape a real library module
   * carries.
   */
  function scaffoldProject(dir) {
    const project = join(dir, "proj");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\n');
    writeFileSync(
      join(project, "src", "lib.rho"),
      "pub struct Item {\n  n: i32,\n}\n\npub fn mk(n: i32) -> Item {\n  Item { n: n }\n}\n",
    );
    writeFileSync(
      join(project, "src", "main.rho"),
      'import "lib";\n\nfn main() -> i32 {\n  let i = lib.mk(3);\n  i.n\n}\n',
    );
    return project;
  }

  it("a project module named directly checks as a module: pub types are fine, the export rules don't apply", () =>
    inScratch((dir) => {
      const project = scaffoldProject(dir);
      // From inside the project, relative spelling.
      const inside = rhoIn(project, "check", join("src", "lib.rho"));
      assert.equal(inside.status, 0, inside.stderr);
      assert.equal(inside.stdout, `${join("src", "lib.rho")}: ok\n`);
      // From outside the project, absolute spelling: the manifest is found
      // by walking up from the FILE's directory, not the working directory.
      const outside = rho("check", join(project, "src", "lib.rho"));
      assert.equal(outside.status, 0, outside.stderr);
      assert.equal(outside.stdout, `${join(project, "src", "lib.rho")}: ok\n`);
    }));

  it("the entry named directly checks as the entry, a *.test.rho as the program it is", () =>
    inScratch((dir) => {
      const project = scaffoldProject(dir);
      writeFileSync(
        join(project, "src", "probe.test.rho"),
        'import "lib";\n\nfn main() -> i32 {\n  let i = lib.mk(2);\n  i.n\n}\n',
      );
      const entry = rhoIn(project, "check", join("src", "main.rho"));
      assert.equal(entry.status, 0, entry.stderr);
      assert.equal(entry.stdout, `${join("src", "main.rho")}: ok\n`);
      // A test file is a program (`rho test` runs its main): the root rules
      // apply — its `main` is legal — and the manifest's dependencies route
      // its imports, so the module it uses resolves.
      const test = rhoIn(project, "check", join("src", "probe.test.rho"));
      assert.equal(test.status, 0, test.stderr);
      assert.equal(test.stdout, `${join("src", "probe.test.rho")}: ok\n`);
    }));

  it("a module nobody imports yet is checked, and a real type error is its own positioned failure", () =>
    inScratch((dir) => {
      const project = scaffoldProject(dir);
      // `lonemod.rho` is in no import closure — `rho check .` would not see
      // it. Naming it checks it, as the module it is.
      writeFileSync(
        join(project, "src", "lonemod.rho"),
        "pub struct Gadget {\n  id: i32,\n}\n\npub fn make(id: i32) -> Gadget {\n  Gadget { id: id, extra: 1 }\n}\n",
      );
      const broken = rhoIn(project, "check", join("src", "lonemod.rho"));
      assert.equal(broken.status, 1);
      assert.match(
        broken.stderr,
        new RegExp(`${join("src", "lonemod\\.rho")}:6:\\d+: error\\[E0208\\]: struct 'lonemod.Gadget' has no field 'extra'`),
      );
      assert.match(broken.stderr, new RegExp(`1 error in 1 file:\\n  ${join("src", "lonemod.rho")}: 1\\n`));
      // --diagnostics json reports the same shape, addressed to the module.
      const json = rhoIn(project, "check", join("src", "lonemod.rho"), "--diagnostics", "json");
      assert.equal(json.status, 1);
      const reported = JSON.parse(json.stdout);
      assert.equal(reported.length, 1);
      assert.equal(reported[0].file, join("src", "lonemod.rho"));
      assert.equal(reported[0].line, 6);
      assert.equal(reported[0].code, "E0208");
      // Fixed, it checks clean — still with nothing importing it.
      writeFileSync(
        join(project, "src", "lonemod.rho"),
        "pub struct Gadget {\n  id: i32,\n}\n\npub fn make(id: i32) -> Gadget {\n  Gadget { id: id }\n}\n",
      );
      const fixed = rhoIn(project, "check", join("src", "lonemod.rho"));
      assert.equal(fixed.status, 0, fixed.stderr);
      assert.equal(fixed.stdout, `${join("src", "lonemod.rho")}: ok\n`);
    }));

  it("a file outside any project keeps the root law: pub types pass, export shapes refuse", () =>
    inScratch((dir) => {
      scaffoldProject(dir);
      const lone = join(dir, "lone.rho");
      writeFileSync(
        lone,
        "pub struct Item {\n  n: i32,\n}\n\npub fn index(m: Map[Item, i32]) -> i32 {\n  0\n}\n\nfn main() -> i32 {\n  0\n}\n",
      );
      // `pub` on a type is the module-surface notation everywhere now; the
      // root law's other half — the export ABI shapes on `pub fn` — holds.
      // The refusing shape is a Map keyed by a composite (Array[string]
      // itself crosses into the export set), so the closure walk still
      // refuses the signature.
      const result = rho("check", lone);
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stderr, /'pub' on a/);
      assert.match(result.stderr, /error\[E0305\]: exported function 'index' takes a 'Map\[Item, i32\]'/);
    }));

  it("a compiled module refuses as before — in a project too, before any manifest is read", () =>
    inScratch((dir) => {
      const project = scaffoldProject(dir);
      const built = join(project, "out", "proj.wasm");
      assert.equal(rhoIn(project, "build", "-o", built).status, 0);
      // The refusal names the file through the CLI's display law — relative
      // to the command's working directory when that is shorter, absolute
      // otherwise — the same form every project command prints. The expected
      // form is computed here by that law, not by the argument as given,
      // against the cwd the spawned CLI actually sees (chdir resolves
      // symlinks: on macOS tmpdir()'s /var/... becomes /private/var, so the
      // absolute argument stays absolute in the message, while on Linux the
      // same invocation legitimately displays relative — the form this
      // test's second case produced on every CI runner, where the suite
      // reached it only once the job cap stopped killing the tail first).
      const displayOf = (cwd, arg) => {
        const cliCwd = realpathSync(cwd);
        const abs = resolve(cliCwd, arg);
        const rel = relative(cliCwd, abs);
        return rel.length > 0 && !rel.startsWith("..") ? rel : abs;
      };
      for (const [cwd, arg] of [
        [project, join("out", "proj.wasm")],
        [dir, built],
      ]) {
        const shown = displayOf(cwd, arg);
        const result = rhoIn(cwd, "check", arg);
        assert.equal(result.status, 2);
        assert.match(result.stderr, new RegExp(`'${shown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}' is a compiled module, not a rho source`));
        assert.match(result.stderr, new RegExp(`run the module with 'rho run ${shown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
      }
    }));
});

describe("[features]: the project's own selection vocabulary", () => {
  /** A project whose png surface is optional: off by default, `--features png` compiles it in. */
  function scaffoldFeatureProject(dir, withStd = false) {
    const project = join(dir, "feat");
    mkdirSync(join(project, "src"), { recursive: true });
    const deps = withStd ? '\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n' : "";
    if (withStd) installPackage(project, "@play-rho/std", STD_PKG_ROOT);
    writeFileSync(
      join(project, "rho.toml"),
      `[package]\nname = "feat"\nversion = "0.1.0"\n\n[features]\npng = false\ntext = true\n${deps}`,
    );
    writeFileSync(
      join(project, "src", "png.rho"),
      '#[cfg(png)]\npub fn decode() -> string {\n  "png-decoded-bytes"\n}\n\npub fn version() -> i32 {\n  1\n}\n',
    );
    writeFileSync(
      join(project, "src", "main.rho"),
      'import "png";\n\n#[cfg(png)]\nfn showPng() -> i32 {\n  println(png.decode());\n  0\n}\n\n#[cfg(not(png))]\nfn showPng() -> i32 {\n  println("png support is off");\n  0\n}\n\nfn main() -> i32 {\n  showPng()\n}\n',
    );
    return project;
  }

  it("the default build compiles the off surface out; --features png turns it on", () =>
    inScratch((dir) => {
      const project = scaffoldFeatureProject(dir);
      const off = rhoIn(project, "run");
      assert.equal(off.status, 0, off.stderr);
      assert.match(off.stdout, /png support is off/);

      const on = rhoIn(project, "run", "--features", "png");
      assert.equal(on.status, 0, on.stderr);
      assert.match(on.stdout, /png-decoded-bytes/);
    }));

  it("a compiled-out surface keeps its literal out of the built module", () =>
    inScratch((dir) => {
      const project = scaffoldFeatureProject(dir);
      const out = join(project, "out", "feat.wasm");
      assert.equal(rhoIn(project, "build", "-o", out).status, 0, rhoIn(project, "build").stderr);
      const offBytes = readFileSync(out);
      assert.ok(!offBytes.includes(Buffer.from("png-decoded-bytes")), "the off build carries no optional literal");
      assert.ok(offBytes.includes(Buffer.from("png support is off")), "the off build carries its own arm's literal");

      assert.equal(rhoIn(project, "build", "--features", "png", "-o", out).status, 0);
      const onBytes = readFileSync(out);
      assert.ok(onBytes.includes(Buffer.from("png-decoded-bytes")), "the on build carries it");
    }));

  it("the same selection rides rho test and rho run's file mode", () =>
    inScratch((dir) => {
      const project = scaffoldFeatureProject(dir, true);
      writeFileSync(
        join(project, "src", "main.test.rho"),
        'import "std/test";\nimport "png";\n\nfn main() -> i32 {\n  let mut s = test.suite();\n  s.eq("version", png.version(), 1);\n  s.exitCode()\n}\n',
      );
      const run = rhoIn(project, "test");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /1 passed/);
      // rho run's file mode honors the manifest found above the file.
      const fileRun = rhoIn(join(project, "src"), "run", "main.rho", "--features", "png");
      assert.equal(fileRun.status, 0, fileRun.stderr);
      assert.match(fileRun.stdout, /png-decoded-bytes/);
    }));

  it("--features names an undeclared name is refused naming the table", () =>
    inScratch((dir) => {
      const project = scaffoldFeatureProject(dir);
      const result = rhoIn(project, "build", "--features", "jpeg");
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /--features names 'jpeg'/);
      assert.match(result.stderr, /declares: png, text/);
    }));

  it("the manifest's [features] table validates its keys and values", () =>
    inScratch((dir) => {
      const project = join(dir, "bad");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "main.rho"), "fn main() -> i32 { 0 }\n");

      writeFileSync(join(project, "rho.toml"), '[package]\nname = "bad"\nversion = "0.1.0"\n\n[features]\nsimd = true\n');
      const tier = rhoIn(project, "build");
      assert.equal(tier.status, 1, tier.stderr);
      assert.match(tier.stderr, /is the wasm feature tier's name/);

      writeFileSync(join(project, "rho.toml"), '[package]\nname = "bad"\nversion = "0.1.0"\n\n[features]\ntarget = true\n');
      const target = rhoIn(project, "build");
      assert.equal(target.status, 1, target.stderr);
      assert.match(target.stderr, /target' is reserved — 'target' is the #\[cfg\(target/);

      writeFileSync(join(project, "rho.toml"), '[package]\nname = "bad"\nversion = "0.1.0"\n\n[features]\nfixed-memory = true\n');
      const memoryFlag = rhoIn(project, "build");
      assert.equal(memoryFlag.status, 1, memoryFlag.stderr);
      assert.match(memoryFlag.stderr, /is the build's memory flag name/);

      writeFileSync(join(project, "rho.toml"), '[package]\nname = "bad"\nversion = "0.1.0"\n\n[features]\npng = "yes"\n');
      const nonBool = rhoIn(project, "build");
      assert.equal(nonBool.status, 1, nonBool.stderr);
      assert.match(nonBool.stderr, /must be true or false/);

      writeFileSync(join(project, "rho.toml"), '[package]\nname = "bad"\nversion = "0.1.0"\n\n[features]\n2fast = true\n');
      const shape = rhoIn(project, "build");
      assert.equal(shape.status, 1, shape.stderr);
      assert.match(shape.stderr, /invalid \[features\] name '2fast'/);
    }));
});
