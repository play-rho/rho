/**
 * Black-box tests of the build options: the rho.toml `[build]` section and
 * the `--initial-pages` / `--max-pages` / `--fixed-memory` / `--oom-hook`
 * flags that override it. They shape the compiled module's linear memory
 * (initial pages, maximum, fixed mode, module name) and how an allocation
 * past the limit reports (trap record vs the imported rho.oom hook). Each
 * run starts the built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { instantiateRho } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-build-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

const SMALL = "fn main() -> i32 {\n  0\n}\n";

/**
 * A program that keeps allocating until any capped build runs out of memory:
 * two million pushes into one array far exceed a single 64 KiB page's heap.
 * Never run it without a maximum.
 */
const OOM_PROGRAM =
  "fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  for i in 0..2000000 {\n    a.push(i);\n  }\n  0\n}\n";

/** A project scaffolded by hand: `[package]` with `name`, plus `extra` appended. */
function makeProject(dir, name, extra = "") {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\n${extra}`);
  writeFileSync(join(project, "src", "main.rho"), SMALL);
  return project;
}

/**
 * The memory section of a compiled module, decoded from the wasm bytes:
 * `{ min, max }` in 64 KiB pages, `max` undefined when the section carries
 * no cap. Fails the test when the module does not hold exactly one memory.
 */
function memoryLimits(wasm) {
  const bytes = new Uint8Array(wasm);
  let i = 8; // past the magic header and version
  const leb = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = bytes[i++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
  };
  while (i < bytes.length) {
    const id = bytes[i++];
    const size = leb();
    if (id === 5) {
      const start = i;
      const count = leb();
      assert.equal(count, 1, "the module should hold exactly one memory");
      const flag = bytes[i++];
      const min = leb();
      const max = flag === 0x01 ? leb() : undefined;
      assert.equal(i - start, size, "the memory section should be fully consumed");
      return { min, max };
    }
    i += size;
  }
  return assert.fail("no memory section found");
}

/**
 * The module's name from the standard `name` custom section's module-name
 * subsection, or undefined when there is none. Node hands the section's
 * payload over as a raw ArrayBuffer (older shapes wrapped it as
 * `{ name, bytes }`); both are accepted.
 */
function moduleNameOf(wasm) {
  const mod = new WebAssembly.Module(wasm);
  const sections = WebAssembly.Module.customSections(mod, "name");
  if (sections.length === 0) return undefined;
  const bytes = new Uint8Array(sections[0].bytes ?? sections[0]);
  let i = 0;
  const leb = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = bytes[i++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
  };
  while (i < bytes.length) {
    const id = bytes[i++];
    const size = leb();
    if (id === 0) {
      const len = leb();
      return new TextDecoder().decode(bytes.subarray(i, i + len));
    }
    i += size;
  }
  return undefined;
}

describe("rho build options", () => {
  it("help documents the flags and the [build] section", () => {
    const help = rho("--help");
    for (const line of [
      "--initial-pages N",
      "--max-pages N",
      "--fixed-memory",
      "--oom-hook",
      "--depth-limit N",
      "[build]",
      'oom = "hook"',
    ]) {
      assert.ok(help.stdout.includes(line), `help should mention '${line}'`);
    }
  });

  it("init scaffolds a commented-out [build] block documenting every key", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "hello").status, 0);
      const manifest = readFileSync(join(dir, "hello", "rho.toml"), "utf8");
      for (const line of [
        "# [build]",
        '# oom = "trap"',
        "# initial-pages = 1",
        "# max-pages = 16",
        "# fixed-memory = false",
        "# depth-limit = 5000",
        '# module-name = "hello"',
      ]) {
        assert.ok(manifest.includes(`${line}\n`), `scaffold should document '${line}'`);
      }
      // The commented block is not an active table: the scaffolded project
      // still builds with the defaults (one initial page, no cap).
      const built = rhoIn(join(dir, "hello"), "build");
      assert.equal(built.status, 0, built.stderr);
      assert.deepEqual(memoryLimits(readFileSync(join(dir, "hello", "target", "hello", "hello.wasm"))), {
        min: 1,
        max: undefined,
      });
    }));

  it("the default build stays at one initial page, no maximum, no module name", () =>
    inScratch(async (dir) => {
      const file = join(dir, "small.rho");
      writeFileSync(file, SMALL);
      const out = join(dir, "out.wasm");
      assert.equal(rho("build", file, "-o", out).status, 0);
      assert.deepEqual(memoryLimits(readFileSync(out)), { min: 1, max: undefined });
      assert.equal(moduleNameOf(readFileSync(out)), undefined);

      const instance = await instantiateRho(readFileSync(out));
      assert.equal(instance.exports.memory.buffer.byteLength, 65536);
    }));

  it("--initial-pages shapes the module's memory, single-file and in a project", () =>
    inScratch(async (dir) => {
      const file = join(dir, "small.rho");
      writeFileSync(file, SMALL);
      const out = join(dir, "four.wasm");
      const result = rho("build", file, "-o", out, "--initial-pages", "4");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(memoryLimits(readFileSync(out)), { min: 4, max: undefined });

      const instance = await instantiateRho(readFileSync(out));
      assert.equal(instance.exports.memory.buffer.byteLength, 4 * 65536);

      // The same flag on a manifest-driven build.
      const project = makeProject(dir, "paged");
      const flags = rhoIn(project, "build", "--initial-pages", "2");
      assert.equal(flags.status, 0, flags.stderr);
      assert.deepEqual(memoryLimits(readFileSync(join(project, "target", "paged", "paged.wasm"))), {
        min: 2,
        max: undefined,
      });
    }));

  it("max-pages and fixed-memory land in the memory section as the cap", () =>
    inScratch((dir) => {
      const file = join(dir, "small.rho");
      writeFileSync(file, SMALL);
      const capped = join(dir, "capped.wasm");
      assert.equal(rho("build", file, "-o", capped, "--max-pages", "3").status, 0);
      assert.deepEqual(memoryLimits(readFileSync(capped)), { min: 1, max: 3 });

      const fixed = join(dir, "fixed.wasm");
      assert.equal(rho("build", file, "-o", fixed, "--fixed-memory").status, 0);
      assert.deepEqual(memoryLimits(readFileSync(fixed)), { min: 1, max: 1 });

      const fixedTwo = join(dir, "fixed-two.wasm");
      assert.equal(rho("build", file, "-o", fixedTwo, "--fixed-memory", "--initial-pages", "2").status, 0);
      assert.deepEqual(memoryLimits(readFileSync(fixedTwo)), { min: 2, max: 2 });
    }));

  it("the manifest's [build] section drives project builds, flags override key by key", () =>
    inScratch((dir) => {
      const project = makeProject(
        dir,
        "wired",
        '[build]\ninitial-pages = 2\nmax-pages = 8\nmodule-name = "gadget"\n',
      );
      const out = join(project, "target", "wired", "wired.wasm");

      assert.equal(rhoIn(project, "build").status, 0);
      const plain = readFileSync(out);
      assert.deepEqual(memoryLimits(plain), { min: 2, max: 8 });
      assert.equal(moduleNameOf(plain), "gadget");

      // Each flag replaces its manifest key; the untouched keys stay.
      assert.equal(rhoIn(project, "build", "--initial-pages", "4").status, 0);
      assert.deepEqual(memoryLimits(readFileSync(out)), { min: 4, max: 8 });

      assert.equal(rhoIn(project, "build", "--max-pages", "3").status, 0);
      assert.deepEqual(memoryLimits(readFileSync(out)), { min: 2, max: 3 });

      // --fixed-memory overrides any maximum, manifest's included.
      assert.equal(rhoIn(project, "build", "--fixed-memory").status, 0);
      assert.deepEqual(memoryLimits(readFileSync(out)), { min: 2, max: 2 });
    }));

  it("flag values are validated and a maximum below the initial size is refused", () =>
    inScratch((dir) => {
      const file = join(dir, "small.rho");
      writeFileSync(file, SMALL);

      const notANumber = rho("build", file, "--initial-pages", "abc");
      assert.equal(notANumber.status, 1);
      assert.equal(notANumber.stderr, "error: --initial-pages must be an integer, found 'abc'\n");

      const zero = rho("build", file, "--initial-pages", "0");
      assert.equal(zero.status, 1);
      assert.equal(zero.stderr, "error: --initial-pages must be between 1 and 65536, found 0\n");

      const huge = rho("build", file, "--max-pages", "65537");
      assert.equal(huge.status, 1);
      assert.equal(huge.stderr, "error: --max-pages must be between 1 and 65536, found 65537\n");

      const noValue = rho("build", file, "--max-pages");
      assert.equal(noValue.status, 1);
      assert.match(noValue.stderr, /error: flag '--max-pages' needs a value/);

      const inverted = rho("build", file, "--initial-pages", "8", "--max-pages", "4");
      assert.equal(inverted.status, 1);
      assert.equal(inverted.stderr, "error: --max-pages (4) must be at least --initial-pages (8)\n");

      // A flag-named initial size above the manifest's maximum is refused too.
      const project = makeProject(dir, "invert", "[build]\nmax-pages = 4\n");
      const over = rhoIn(project, "build", "--initial-pages", "8");
      assert.equal(over.status, 1);
      assert.equal(over.stderr, "error: --max-pages (4) must be at least --initial-pages (8)\n");

      // And an unknown near-miss flag is still an unknown flag.
      const unknown = rho("build", file, "--pages", "4");
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, /error: unknown flag '--pages' for 'rho build'/);
    }));

  it("malformed [build] keys are hard errors naming the key and the constraint", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "sick");
      // The error names the manifest through its resolved path (macOS tmpdirs
      // sit behind a symlink), so the expectation resolves it the same way.
      const manifestPath = realpathSync(join(project, "rho.toml"));
      const cases = [
        ['[build]\noom = "sleep"\n', `invalid oom 'sleep' — use "trap" or "hook"`],
        ["[build]\noom = 1\n", `'oom' must be a quoted string, found integer`],
        ["[build]\ninitial-pages = 0\n", `invalid initial-pages '0' — must be an integer from 1 to 65536`],
        ["[build]\ninitial-pages = 70000\n", `invalid initial-pages '70000' — must be an integer from 1 to 65536`],
        ['[build]\ninitial-pages = "4"\n', `'initial-pages' must be an integer, found string`],
        ["[build]\nmax-pages = 0\n", `invalid max-pages '0' — must be an integer from 1 to 65536`],
        ['[build]\nmax-pages = "9"\n', `'max-pages' must be an integer, found string`],
        [
          "[build]\ninitial-pages = 8\nmax-pages = 4\n",
          `invalid max-pages '4' — must be at least initial-pages (8)`,
        ],
        ["[build]\nfixed-memory = 1\n", `'fixed-memory' must be true or false, found integer`],
        ['[build]\nfixed-memory = "yes"\n', `'fixed-memory' must be true or false, found string`],
        ["[build]\ndepth-limit = \"many\"\n", `'depth-limit' must be an integer, found string`],
        ["[build]\ndepth-limit = -1\n", `invalid depth-limit '-1' — must be an integer from 0 to 2147483647 (0 disables the check)`],
        // TOML itself rejects floats before the manifest sees them; the range
        // check is exercised with an integer past the i32 cap instead.
        ["[build]\ndepth-limit = 99999999999\n", `invalid depth-limit '99999999999' — must be an integer from 0 to 2147483647 (0 disables the check)`],
        [
          "[build]\ninitial-pages = 4\nmax-pages = 8\nfixed-memory = true\n",
          `invalid fixed-memory — it pins the memory maximum at initial-pages (4), but 'max-pages' is 8 — drop 'max-pages' or set it to 4`,
        ],
        [
          "[build]\nbogus = 1\n",
          `unknown '[build]' key 'bogus' — known keys: oom, initial-pages, max-pages, fixed-memory, depth-limit, module-name`,
        ],
        [
          "[builds]\n",
          `unknown table '[builds]' — rho.toml only has '[package]' and '[build]' tables`,
        ],
      ];
      for (const [extra, message] of cases) {
        writeFileSync(manifestPath, `[package]\nname = "sick"\n${extra}`);
        for (const command of ["build", "run", "package"]) {
          const result = rhoIn(project, command);
          assert.equal(result.status, 1, `${command} should fail on: ${extra}`);
          assert.equal(result.stderr, `error: ${manifestPath}: ${message}\n`, `${command} on: ${extra}`);
        }
      }

      // A root-level `build` key that is not a table (it cannot sit inside
      // [package]: after a header every key belongs to that table).
      writeFileSync(manifestPath, 'build = 3\n[package]\nname = "sick"\n');
      const notTable = rhoIn(project, "build");
      assert.equal(notTable.status, 1);
      assert.equal(notTable.stderr, `error: ${manifestPath}: '[build]' must be a table\n`);
    }));

  it("a valid [build] section using every key builds with the requested shape", () =>
    inScratch((dir) => {
      const project = makeProject(
        dir,
        "full",
        '[build]\noom = "trap"\ninitial-pages = 1\nmax-pages = 2\nfixed-memory = false\nmodule-name = "gadget"\n',
      );
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const wasm = readFileSync(join(project, "target", "full", "full.wasm"));
      assert.deepEqual(memoryLimits(wasm), { min: 1, max: 2 });
      assert.equal(moduleNameOf(wasm), "gadget");
    }));

  it("fixed-memory = true tolerates an equal max-pages and still pins", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "pinned", "[build]\ninitial-pages = 1\nmax-pages = 1\nfixed-memory = true\n");
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      assert.deepEqual(memoryLimits(readFileSync(join(project, "target", "pinned", "pinned.wasm"))), {
        min: 1,
        max: 1,
      });
    }));

  // ------------------------------------------------------------------
  // Out of memory: the trap-record path and the rho.oom hook path.
  // ------------------------------------------------------------------

  it("trap mode: an allocation past max-pages reports the record's size, in a project and single-file", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "tight", '[build]\nmax-pages = 1\n');
      writeFileSync(join(project, "src", "main.rho"), OOM_PROGRAM);
      const result = rhoIn(project, "run");
      assert.equal(result.status, 1, result.stderr);
      const match = /^error: out of memory \((\d+) bytes\)\n$/.exec(result.stderr);
      assert.ok(match !== null, `stderr should be the OOM message: ${JSON.stringify(result.stderr)}`);
      assert.ok(Number(match[1]) > 0, "the record should carry the failed allocation's size");

      // The same path single-file, the cap coming from the flag.
      const file = join(dir, "oom.rho");
      writeFileSync(file, OOM_PROGRAM);
      const flagged = rho("run", file, "--max-pages", "1");
      assert.equal(flagged.status, 1);
      assert.match(flagged.stderr, /^error: out of memory \(\d+ bytes\)\n$/);
    }));

  it("hook mode: oom = \"hook\" (or --oom-hook) hits the rho.oom hook and reports a clean RhoOOM", () =>
    inScratch((dir) => {
      // From the manifest, without any flag.
      const project = makeProject(dir, "hooked", '[build]\noom = "hook"\nmax-pages = 1\n');
      writeFileSync(join(project, "src", "main.rho"), OOM_PROGRAM);
      const result = rhoIn(project, "run");
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr, "error: out of memory\n");

      // From the flag, overriding a trap-mode manifest.
      const trapManifest = makeProject(dir, "overridden", '[build]\noom = "trap"\nmax-pages = 1\n');
      writeFileSync(join(trapManifest, "src", "main.rho"), OOM_PROGRAM);
      const flagged = rhoIn(trapManifest, "run", "--oom-hook");
      assert.equal(flagged.status, 1, flagged.stderr);
      assert.equal(flagged.stderr, "error: out of memory\n");
    }));

  it("rho test applies the build options: hook-mode and trap-mode OOMs are failed tests", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "boom.test.rho"), OOM_PROGRAM);

      const hooked = rhoIn(dir, "test", "--oom-hook", "--max-pages", "1");
      assert.equal(hooked.status, 1, hooked.stdout + hooked.stderr);
      assert.equal(hooked.stdout, "✘ boom.test.rho — out of memory\n0 passed, 1 failed\n");

      const trapped = rhoIn(dir, "test", "--max-pages", "1");
      assert.equal(trapped.status, 1);
      assert.match(trapped.stdout, /^✘ boom\.test\.rho — out of memory \(\d+ bytes\)\n0 passed, 1 failed\n$/);

      // The flags are accepted on a passing test too.
      writeFileSync(join(dir, "fine.test.rho"), "// expect: 3\nfn main() -> i32 {\n  3\n}\n");
      const passing = rhoIn(dir, "test", "fine.test.rho", "--initial-pages", "2");
      assert.equal(passing.status, 0, passing.stdout + passing.stderr);
      assert.match(passing.stdout, /1 passed, 0 failed\n$/);
    }));

  it("--wasmtime refuses an oom-hook module before spawning wasmtime", () =>
    inScratch((dir) => {
      const refusal = 'error: module built with oom = "hook" needs the in-process engine; wasmtime cannot provide the hook\n';
      const project = makeProject(dir, "hooked", '[build]\noom = "hook"\n');
      // No wasmtime on PATH is fine: the refusal happens before any spawn.
      const fromManifest = rhoIn(project, "run", "--wasmtime");
      assert.equal(fromManifest.status, 1, fromManifest.stderr);
      assert.equal(fromManifest.stderr, refusal);

      // The same refusal single-file, the mode coming from the flag.
      const file = join(dir, "small.rho");
      writeFileSync(file, SMALL);
      const fromFlag = rho("run", file, "--wasmtime", "--oom-hook");
      assert.equal(fromFlag.status, 1);
      assert.equal(fromFlag.stderr, refusal);

      // `rho test` refuses the same way, from the manifest and from the flag.
      const testRefusal = rhoIn(project, "test", "--wasmtime");
      assert.equal(testRefusal.status, 1);
      assert.equal(testRefusal.stderr, refusal);
      const testFlagRefusal = rhoIn(project, "test", join(dir, "small.rho"), "--wasmtime", "--oom-hook");
      assert.equal(testFlagRefusal.status, 1);
      assert.equal(testFlagRefusal.stderr, refusal);

      // Without --wasmtime the hook module runs in-process, as usual.
      const inProcess = rhoIn(project, "run");
      assert.equal(inProcess.status, 0, inProcess.stderr);
    }));

  it("a trap-mode capped module still runs under --wasmtime", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      const file = join(dir, "oom.rho");
      writeFileSync(file, OOM_PROGRAM);
      // No hook to provide, so wasmtime runs it — and traps on the cap.
      const result = rho("run", file, "--wasmtime", "--max-pages", "1");
      assert.notEqual(result.status, 0);
    }));

  it("rho package builds with the [build] section and the flags", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "boxed", '[build]\ninitial-pages = 2\n');
      const fromManifest = rhoIn(project, "package");
      assert.equal(fromManifest.status, 0, fromManifest.stderr);
      assert.match(fromManifest.stdout, /wrote target\/package\/boxed-0\.1\.0\.zip/);

      const fromFlag = rhoIn(project, "package", "--initial-pages", "3");
      assert.equal(fromFlag.status, 0, fromFlag.stderr);
      assert.match(fromFlag.stdout, /wrote target\/package\/boxed-0\.1\.0\.zip/);
    }));
});
