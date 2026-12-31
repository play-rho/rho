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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { instantiateRho, readRhoAbi } from "@play-rho/compiler";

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
  "fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  for i in 0..2000000 {\n    a.push(i);\n  }\n  0\n}\n";

/**
 * A program whose every allocation comes from ONE source site: `make` builds
 * its value only at the recursion's base (line 4's construction) and moves it
 * up unchanged, so the wall always lands at `4:12` — and every element goes
 * through the same `make(2)` → `make(1)` → `make(0)` recursion, so a debug
 * run always has the same frames in flight when it dies. The builder-form
 * `Array.new` preallocates its buffer once at the start (far from the cap),
 * so no growth allocation can take the wall instead. Line math: the
 * construction is at 4:12, the recursive call at 6:15, the closure's call at
 * 10:41. The objects stay alive in `keep`, or the free list would absorb the
 * blocks and the program would run forever. Never run it without a maximum.
 */
const BIG_OOM_PROGRAM = [
  "struct Big { f0: i64, f1: i64, f2: i64, f3: i64, f4: i64, f5: i64, f6: i64, f7: i64, f8: i64, f9: i64, f10: i64, f11: i64 }",
  "fn make(n: i32) -> Big {",
  "  if n <= 0 {",
  "    return Big { f0: 0, f1: 0, f2: 0, f3: 0, f4: 0, f5: 0, f6: 0, f7: 0, f8: 0, f9: 0, f10: 0, f11: 0 };",
  "  }",
  "  let inner = make(n - 1);",
  "  return inner;",
  "}",
  "fn main() -> i32 {",
  "  let keep = Array.new(300000, fn(i) => make(2));",
  "  return keep.len();",
  "}",
  "",
].join("\n");

/** A project scaffolded by hand: `[package]` with `name`, plus `extra` appended. */
function makeProject(dir, name, extra = "") {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\n${extra}`);
  writeFileSync(join(project, "src", "main.rho"), SMALL);
  return project;
}

/**
 * The entries of one of `rho package`'s STORE zips, from the central
 * directory: `{ name, data }` with the file data decoded as UTF-8 text.
 */
function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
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
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLen;
    entries.push({ name, data: new TextDecoder().decode(bytes.subarray(dataStart, dataStart + size)) });
    at += 46 + nameLen;
  }
  return entries;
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
    const help = rho("help", "build");
    assert.equal(help.status, 0, help.stderr);
    for (const line of [
      "--initial-pages <N>",
      "--max-pages <N>",
      "--fixed-memory",
      "--oom-hook",
      "--stack-budget <N>",
      "--dts",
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
        "# stack-budget = 524288",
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

  it("init scaffolds a commented-out dts key in the [build] block", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "hello").status, 0);
      const manifest = readFileSync(join(dir, "hello", "rho.toml"), "utf8");
      assert.ok(manifest.includes("# dts = false\n"), "scaffold should document 'dts = false'");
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
      assert.equal(notANumber.status, 2);
      assert.equal(notANumber.stderr, "error: --initial-pages must be an integer, found 'abc'\n");

      const zero = rho("build", file, "--initial-pages", "0");
      assert.equal(zero.status, 2);
      assert.equal(zero.stderr, "error: --initial-pages must be between 1 and 65536, found 0\n");

      const huge = rho("build", file, "--max-pages", "65537");
      assert.equal(huge.status, 2);
      assert.equal(huge.stderr, "error: --max-pages must be between 1 and 65536, found 65537\n");

      const noValue = rho("build", file, "--max-pages");
      assert.equal(noValue.status, 2);
      assert.match(noValue.stderr, /error: flag '--max-pages' needs a value/);

      const inverted = rho("build", file, "--initial-pages", "8", "--max-pages", "4");
      assert.equal(inverted.status, 2);
      assert.equal(inverted.stderr, "error: --max-pages (4) must be at least --initial-pages (8)\n");

      // A flag-named initial size above the manifest's maximum is refused too.
      const project = makeProject(dir, "invert", "[build]\nmax-pages = 4\n");
      const over = rhoIn(project, "build", "--initial-pages", "8");
      assert.equal(over.status, 2);
      assert.equal(over.stderr, "error: --max-pages (4) must be at least --initial-pages (8)\n");

      // And an unknown near-miss flag is still an unknown flag.
      const unknown = rho("build", file, "--pages", "4");
      assert.equal(unknown.status, 2);
      assert.match(unknown.stderr, /error: unknown flag '--pages' for 'rho build'/);
    }));

  it("malformed [build] keys are hard errors naming the key and the constraint", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "sick");
      // The error names the manifest at its display path — relative to the
      // run's working directory, which sits in the project here.
      const manifestPath = join(project, "rho.toml");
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
        ["[build]\nstack-budget = \"many\"\n", `'stack-budget' must be an integer, found string`],
        ["[build]\nstack-budget = -1\n", `invalid stack-budget '-1' — must be an integer from 0 to 2147483647 (0 disables the check)`],
        // TOML itself rejects floats before the manifest sees them; the range
        // check is exercised with an integer past the i32 cap instead.
        ["[build]\nstack-budget = 99999999999\n", `invalid stack-budget '99999999999' — must be an integer from 0 to 2147483647 (0 disables the check)`],
        // The retired call-count key is refused with its replacement named.
        ["[build]\ndepth-limit = 5000\n", `'depth-limit' was renamed to 'stack-budget' — spell the stack-byte budget instead (stack-budget = 524288 is the default; 0 disables the check)`],
        ["[build]\ndts = 1\n", `'dts' must be true or false, found integer`],
        ['[build]\ndts = "yes"\n', `'dts' must be true or false, found string`],
        [
          "[build]\ninitial-pages = 4\nmax-pages = 8\nfixed-memory = true\n",
          `invalid fixed-memory — it pins the memory maximum at initial-pages (4), but 'max-pages' is 8 — drop 'max-pages' or set it to 4`,
        ],
        [
          "[build]\nbogus = 1\n",
          `unknown '[build]' key 'bogus' — known keys: oom, initial-pages, max-pages, shared-region-bytes, fixed-memory, stack-budget, module-name, dts, features, debug, overflow, sourcemap, sourcemap-sources, alloc-log, cycle-collector, heap-reset, static-closures, coverage, wasm-opt, allow-leaks, define, comptime`,
        ],
        ["[build]\ncoverage = 1\n", `'coverage' must be true or false, found integer`],
        [
          '[build]\nfeatures = "simd"\n',
          `'features' must be an array of quoted feature names, found string`,
        ],
        // The two TOML-level refusals carry the parser's own line:column.
        ["[build]\nfeatures = [1]\n", `4:13: only arrays of quoted strings are supported in rho.toml`],
        ['[build]\nfeatures = ["warp-drive"]\n', `unknown feature 'warp-drive' — known features: simd, relaxed-simd, threads, tail-call, exception-handling, memory64, js-promise-integration`],
        ['[build]\nfeatures = ["simd", "simd"]\n', `'features' names 'simd' twice`],
        ['[build]\noverflow = true\n', `'overflow' must be "wrap" or "trap", found boolean`],
        ['[build]\noverflow = "saturate"\n', `'overflow' must be "wrap" or "trap", found string`],
        ["[build]\nfeatures = [\"simd\",\n]\n", `4:20: an array stays on one line`],
        [
          "[builds]\n",
          `unknown table '[builds]' — rho.toml only has '[package]', '[build]', '[abi]', '[host]', '[lib]', '[link]', '[web]', '[dependencies]', '[features]' and '[profiles.<name>]' tables`,
        ],
      ];
      // Manifest-level refusals render after "error: rho.toml: "; the
      // parser's own positioned refusals carry their line:column straight
      // after the path ("error: rho.toml:4:13: …").
      const renderError = (message) =>
        /^\d+:\d+: /.test(message)
          ? `error: rho.toml:${message}\n`
          : `error: rho.toml: ${message}\n`;
      for (const [extra, message] of cases) {
        writeFileSync(manifestPath, `[package]\nname = "sick"\n${extra}`);
        for (const command of ["build", "run", "package"]) {
          const result = rhoIn(project, command);
          assert.equal(result.status, 1, `${command} should fail on: ${extra}`);
          assert.equal(result.stderr, renderError(message), `${command} on: ${extra}`);
        }
      }

      // A root-level `build` key that is not a table (it cannot sit inside
      // [package]: after a header every key belongs to that table).
      writeFileSync(manifestPath, 'build = 3\n[package]\nname = "sick"\n');
      const notTable = rhoIn(project, "build");
      assert.equal(notTable.status, 1);
      assert.equal(notTable.stderr, `error: rho.toml: '[build]' must be a table\n`);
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

  it("[build] overflow = \"trap\" builds a release module whose arithmetic traps; the default build wraps", () =>
    inScratch(async (dir) => {
      const SOURCE = "fn main() -> i32 {\n  let big = 2147483647;\n  big + 1\n}\n";
      const project = makeProject(dir, "ovt", '[build]\noverflow = "trap"\n');
      writeFileSync(join(project, "src", "main.rho"), SOURCE);
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const wasm = new Uint8Array(readFileSync(join(project, "target", "ovt", "ovt.wasm")));
      // The wrapper's tier rides the record too (the fixed imports record
      // their tier beside the policies): the status main's `_start`
      // wrapper imports proc_exit.
      assert.deepEqual(readRhoAbi(wasm)?.capabilities, ["wasi-streams", "overflow-trap"], "the opt-in rides the rho_abi record");
      const trapped = await instantiateRho(wasm, () => {});
      assert.throws(() => trapped.exports["main"](), "the release build's arithmetic traps");

      // The same source without the key: the wrap law, and no policy name.
      const plain = makeProject(dir, "ovw", "");
      writeFileSync(join(plain, "src", "main.rho"), SOURCE);
      const plainBuilt = rhoIn(plain, "build");
      assert.equal(plainBuilt.status, 0, plainBuilt.stderr);
      const plainWasm = new Uint8Array(readFileSync(join(plain, "target", "ovw", "ovw.wasm")));
      assert.deepEqual(readRhoAbi(plainWasm)?.capabilities, ["wasi-streams"]);
      const wrapped = await instantiateRho(plainWasm, () => {});
      assert.equal(wrapped.exports["main"](), -2147483648, "the default build wraps silently");
    }));

  // ------------------------------------------------------------------
  // Out of memory: the trap-record path and the rho.oom hook path.
  // ------------------------------------------------------------------

  it("trap mode: an allocation past max-pages reports the size and the pages it died at, in a project and single-file", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "tight", '[build]\nmax-pages = 1\n');
      writeFileSync(join(project, "src", "main.rho"), OOM_PROGRAM);
      const result = rhoIn(project, "run");
      assert.equal(result.status, 1, result.stderr);
      const match = /^error: out of memory \((\d+) bytes\) \(pages 1\/1\)\n$/.exec(result.stderr);
      assert.ok(match !== null, `stderr should be the OOM message: ${JSON.stringify(result.stderr)}`);
      assert.ok(Number(match[1]) > 0, "the record should carry the failed allocation's size");
      // This program's wall is the array's buffer growth — an allocation a
      // shared runtime helper makes, which carries no source site — so the
      // line names no position.
      assert.ok(!result.stderr.includes(" at "), `a helper allocation names no site: ${JSON.stringify(result.stderr)}`);

      // The same path single-file, the cap coming from the flag.
      const file = join(dir, "oom.rho");
      writeFileSync(file, OOM_PROGRAM);
      const flagged = rho("run", file, "--max-pages", "1");
      assert.equal(flagged.status, 1);
      assert.match(flagged.stderr, /^error: out of memory \(\d+ bytes\) \(pages 1\/1\)\n$/);
    }));

  it("a sited allocation past max-pages names the allocating line; the debug run adds the frames", () =>
    inScratch((dir) => {
      // Every rho_alloc call carries the allocating expression's source
      // offset, and the grow refusal files it into the record, so the run
      // names the line like every other checked failure. BIG_OOM_PROGRAM
      // allocates only at one construction (the recursion's base) and always
      // at the same depth, so both the site and the frames in flight are
      // deterministic — the wall cannot land on a helper-side buffer growth
      // or a different frame without the program itself changing.
      writeFileSync(join(dir, "big.rho"), BIG_OOM_PROGRAM);
      const release = rho("run", join(dir, "big.rho"), "--max-pages", "64");
      assert.equal(release.status, 1, release.stderr);
      assert.match(
        release.stderr,
        // A single-file run's label is the path given, a project run's the
        // module path — either way it ends in big.rho.
        /^error: out of memory \(\d+ bytes\) at .*big\.rho:4:12 \(pages \d+\/64\)\n$/,
        `release stderr: ${JSON.stringify(release.stderr)}`,
      );
      // A release build pushes no shadow entries: no trace line.
      assert.ok(!release.stderr.includes("\nat "), `release prints no frames: ${JSON.stringify(release.stderr)}`);

      // The debug build's shadow call stack under the same line: the frames
      // in flight when the allocation refused, innermost first — make's
      // recursion (two callers in flight at this program's wall) under the
      // builder closure, under main. The debug run's mode line rides first
      // (the --debug selection logs itself), so the error line is found, not
      // split off positionally.
      const debug = rho("run", join(dir, "big.rho"), "--max-pages", "64", "--debug");
      assert.equal(debug.status, 1, debug.stderr);
      const errorLine = debug.stderr.split("\n").find((line) => line.startsWith("error: ")) ?? "";
      assert.match(
        errorLine,
        /^error: out of memory \(\d+ bytes\) at .*big\.rho:4:12 \(pages \d+\/64\)$/,
        `debug stderr: ${JSON.stringify(debug.stderr)}`,
      );
      // The frames are the runtime's true stack: the tabulate closure's
      // dispatch is provable, so the interprocedural devirtualization
      // rewrites it direct and the second inline round splices the
      // closure's body into main — the closure's frame rides main's, and
      // the stack shows the two make callers under main (the call sites'
      // lines name the closure's own position either way).
      assert.match(
        debug.stderr,
        /\nat make \(.*big\.rho:6:15\) ← make \(.*big\.rho:6:15\) ← main \(.*big\.rho:10:41\)\n$/,
        `debug frames: ${JSON.stringify(debug.stderr)}`,
      );
    }));

  it("the memory maximum's edges: a heap that fits it runs clean, one class past it refuses", () =>
    inScratch((dir) => {
      // A single 2 MiB buffer sits comfortably inside 64 pages (4 MiB): the
      // growth reaches the declared maximum's neighborhood and the program
      // completes.
      const fits = join(dir, "fits.rho");
      writeFileSync(fits, "fn main() -> i32 {\n  let a = Bytes.new(2000000);\n  return a.len() % 7;\n}\n");
      const ok = rho("run", fits, "--max-pages", "64");
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.stdout, "0\n");

      // The same shape one class up: the 4 MiB class plus the static data
      // cannot sit inside 64 pages, and the very first bump refuses — the
      // record still names the size and the run reports 1 of the 64 pages.
      const over = join(dir, "over.rho");
      writeFileSync(over, "fn main() -> i32 {\n  let a = Bytes.new(4194304);\n  return a.len() % 7;\n}\n");
      const refused = rho("run", over, "--max-pages", "64");
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /^error: out of memory \(4194304 bytes\) \(pages 1\/64\)\n$/);
    }));

  it("hook mode: oom = \"hook\" (or --oom-hook) hits the rho.oom hook and reports a clean RhoOOM", () =>
    inScratch((dir) => {
      // From the manifest, without any flag.
      const project = makeProject(dir, "hooked", '[build]\noom = "hook"\nmax-pages = 1\n');
      writeFileSync(join(project, "src", "main.rho"), OOM_PROGRAM);
      const result = rhoIn(project, "run");
      assert.equal(result.status, 1, result.stderr);
      // The hook call passes the refused size and the allocation site — the
      // same facts the trap-mode record carries — so the report reads the
      // same shape. This program's wall is a helper-side buffer growth: no
      // site to name.
      assert.match(result.stderr, /^error: out of memory \(\d+ bytes\) \(pages 1\/1\)\n$/);

      // From the flag, overriding a trap-mode manifest.
      const trapManifest = makeProject(dir, "overridden", '[build]\noom = "trap"\nmax-pages = 1\n');
      writeFileSync(join(trapManifest, "src", "main.rho"), OOM_PROGRAM);
      const flagged = rhoIn(trapManifest, "run", "--oom-hook");
      assert.equal(flagged.status, 1, flagged.stderr);
      assert.match(flagged.stderr, /^error: out of memory \(\d+ bytes\) \(pages 1\/1\)\n$/);
    }));

  it("rho test applies the build options: hook-mode and trap-mode OOMs are failed tests", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "boom.test.rho"), OOM_PROGRAM);

      const hooked = rhoIn(dir, "test", "--oom-hook", "--max-pages", "1");
      assert.equal(hooked.status, 1, hooked.stdout + hooked.stderr);
      assert.match(hooked.stdout, /^✘ boom\.test\.rho — out of memory \(\d+ bytes\)\n0 passed, 1 failed\n$/);

      const trapped = rhoIn(dir, "test", "--max-pages", "1");
      assert.equal(trapped.status, 1);
      assert.match(trapped.stdout, /^✘ boom\.test\.rho — out of memory \(\d+ bytes\)\n0 passed, 1 failed\n$/);

      // The flags are accepted on a passing test too.
      writeFileSync(join(dir, "fine.test.rho"), "fn main() -> i32 {\n  3 - 3\n}\n");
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
      assert.equal(fromManifest.status, 2, fromManifest.stderr);
      assert.equal(fromManifest.stderr, refusal);

      // The same refusal single-file, the mode coming from the flag.
      const file = join(dir, "small.rho");
      writeFileSync(file, SMALL);
      const fromFlag = rho("run", file, "--wasmtime", "--oom-hook");
      assert.equal(fromFlag.status, 2);
      assert.equal(fromFlag.stderr, refusal);

      // `rho test` refuses the same way, from the manifest and from the flag.
      const testRefusal = rhoIn(project, "test", "--wasmtime");
      assert.equal(testRefusal.status, 2);
      assert.equal(testRefusal.stderr, refusal);
      const testFlagRefusal = rhoIn(project, "test", join(dir, "small.rho"), "--wasmtime", "--oom-hook");
      assert.equal(testFlagRefusal.status, 2);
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

  // ------------------------------------------------------------------
  // --dts: TypeScript declarations beside the module.
  // ------------------------------------------------------------------

  it("--dts writes <output>.d.ts with one declaration per pub fn, single-file and -o paths", () =>
    inScratch((dir) => {
      const file = join(dir, "lib.rho");
      writeFileSync(file, "pub fn scale(x: i32, by: i32) -> i32 {\n  x * by\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const out = join(dir, "out.wasm");
      const result = rho("build", file, "-o", out, "--dts");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      // The path rule: the output's extension replaced by .d.ts.
      assert.match(result.stdout, /wrote .*out\.wasm \(.* bytes\)\nwrote .*out\.d\.ts \(1 declaration\)\n$/);
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      assert.ok(
        dts.includes("export declare function scale(x: number, by: number): number;"),
        `declarations should name scale: ${dts}`,
      );
      assert.ok(!dts.includes("main"), "the module's own main is never declared");

      // Without the flag nothing is written and the build is quiet about it.
      const plain = join(dir, "plain.wasm");
      const quiet = rho("build", file, "-o", plain);
      assert.equal(quiet.status, 0, quiet.stderr);
      assert.ok(!quiet.stdout.includes(".d.ts"), "no declaration line without --dts");
      assert.ok(!existsSync(join(dir, "plain.d.ts")), "no declarations without --dts");

      // A path with no extension gains one.
      const bare = join(dir, "bare");
      const gained = rho("build", file, "-o", bare, "--dts");
      assert.equal(gained.status, 0, gained.stderr);
      assert.ok(existsSync(join(dir, "bare.d.ts")), "a path with no extension gains .d.ts");
    }));

  it("[build] dts = true drives project builds; the flag forces it on against dts = false", () =>
    inScratch((dir) => {
      const project = makeProject(
        dir,
        "typed",
        '[build]\ndts = true\nmodule-name = "typed"\n',
      );
      writeFileSync(join(project, "src", "main.rho"), "pub fn half(d: f64) -> f64 {\n  d / 2.0\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const dts = readFileSync(join(project, "target", "typed", "typed.d.ts"), "utf8");
      assert.ok(dts.includes("export declare function half(d: number): number;"), dts);
      assert.ok(dts.includes("// Module: typed."), "the manifest's module-name names the header");

      // The flag alone does it too, against dts = false.
      const off = makeProject(dir, "offered", '[build]\ndts = false\n');
      writeFileSync(join(off, "src", "main.rho"), "pub fn id(x: i32) -> i32 {\n  x\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const plain = rhoIn(off, "build");
      assert.equal(plain.status, 0, plain.stderr);
      assert.ok(!existsSync(join(off, "target", "offered", "offered.d.ts")), "dts = false writes none");
      const forced = rhoIn(off, "build", "--dts");
      assert.equal(forced.status, 0, forced.stderr);
      assert.ok(
        readFileSync(join(off, "target", "offered", "offered.d.ts"), "utf8")
          .includes("export declare function id(x: number): number;"),
        "the flag overrides dts = false",
      );
    }));

  it("explicit mode: --dts reads back only the #[export]-annotated surface, the rename included", () =>
    inScratch((dir) => {
      const file = join(dir, "expl.rho");
      writeFileSync(
        file,
        [
          '#[export("zoom")]',
          "pub fn scale(x: i32) -> i32 {",
          "  x * 2",
          "}",
          "",
          "#[export]",
          "pub fn keep() -> i32 {",
          "  1",
          "}",
          "",
          "pub fn hidden() -> i32 {",
          "  7",
          "}",
          "",
          "fn main() -> i32 {",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const out = join(dir, "expl.wasm");
      const result = rho("build", file, "-o", out, "--dts");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const dts = readFileSync(join(dir, "expl.d.ts"), "utf8");
      assert.ok(
        dts.includes("export declare function zoom(x: number): number;"),
        `the rename spells the declaration: ${dts}`,
      );
      assert.ok(dts.includes("export declare function keep(): number;"), dts);
      assert.ok(!dts.includes("hidden"), "explicit mode keeps the unannotated pub fn off the boundary");
      assert.ok(!dts.includes("scale"), "the rho name does not surface under the rename");
    }));

  it("a module with nothing to declare says so, writes nothing, and package ships the d.ts when dts = true", () =>
    inScratch((dir) => {
      // main-only: every export the ABI records is the module's own surface.
      const file = join(dir, "quiet.rho");
      writeFileSync(file, SMALL);
      const out = join(dir, "quiet.wasm");
      const result = rho("build", file, "-o", out, "--dts");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /note: .*quiet\.d\.ts not written — the module exports no functions to declare\n$/);
      assert.ok(!existsSync(join(dir, "quiet.d.ts")), "nothing written");

      // rho package: dts = true ships <name>.d.ts in the archive, generated
      // fresh from the compiled module.
      const project = makeProject(dir, "shipped", '[build]\ndts = true\n');
      writeFileSync(join(project, "src", "main.rho"), "pub fn answer() -> i32 {\n  42\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const packaged = rhoIn(project, "package");
      assert.equal(packaged.status, 0, packaged.stderr);
      const archive = readFileSync(join(project, "target", "package", "shipped-0.1.0.zip"));
      const entries = zipEntries(archive);
      const shipped = entries.find((e) => e.name === "shipped.d.ts");
      assert.ok(shipped !== undefined, `the archive should carry shipped.d.ts: ${entries.map((e) => e.name).join(", ")}`);
      assert.ok(
        shipped.data.includes("export declare function answer(): number;"),
        "the shipped declarations name answer",
      );

      // And without dts = true the archive has none.
      const plain = makeProject(dir, "unshipped");
      writeFileSync(join(plain, "src", "main.rho"), "pub fn answer() -> i32 {\n  42\n}\n\nfn main() -> i32 {\n  0\n}\n");
      assert.equal(rhoIn(plain, "package").status, 0);
      const bare = zipEntries(readFileSync(join(plain, "target", "package", "unshipped-0.1.0.zip")));
      assert.ok(!bare.some((e) => e.name.endsWith(".d.ts")), "no declarations without dts = true");
    }));

  it("--opt none|size|speed compiles the same program three ways, the report states the bytes", () =>
    inScratch((dir) => {
      // A loop-bearing program the growth passes move: the unroll doubles a
      // counting loop's body and the vectorizer rewrites a float sum, so the
      // levels land on different bytes; the program's result stays one.
      const file = join(dir, "levels.rho");
      writeFileSync(
        file,
        [
          "fn main() -> i32 {",
          "  let mut acc = 0.0;",
          "  for i in 0..1000 {",
          "    acc = acc + (i as f64) * 0.5;",
          "  }",
          "  println(acc);",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const bytes = {};
      const outs = {};
      for (const level of ["none", "size", "speed"]) {
        const out = join(dir, `levels-${level}.wasm`);
        const result = rho("build", file, "-o", out, `--opt=${level}`);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, new RegExp(`wrote .*levels-${level}\\.wasm \\(\\d+ bytes\\)`),
          `the size report states the bytes: ${result.stdout}`);
        bytes[level] = readFileSync(out).length;
        const ran = rho("run", file, `--opt=${level}`);
        assert.equal(ran.status, 0, ran.stderr);
        outs[level] = ran.stdout;
      }
      assert.equal(outs.none, outs.speed, "none's result must equal speed's");
      assert.equal(outs.size, outs.speed, "size's result must equal speed's");
      assert.ok(bytes.size <= bytes.speed, `size (${bytes.size}) must not exceed speed (${bytes.speed})`);

      // The flag's bad spelling refuses cleanly, before any compile.
      const bad = rho("build", file, "--opt=faster");
      assert.equal(bad.status, 2);
      assert.match(bad.stderr, /--opt expects none, size, or speed/);
      assert.ok(!existsSync(join(dir, "levels-faster.wasm")), "nothing built for a refused spelling");

      // The bare flag is a usage error (a value flag with no value).
      const bare = rho("build", file, "--opt");
      assert.equal(bare.status, 2);
    }));
});

describe("rho build on a failing program", () => {
  // The compile cache's failure contract: a failing compile exits with the
  // compiler's own positioned words, never the cache's bare ok:false
  // spelling ("answered no module"). The single-file path once answered no
  // module instead of the diagnostic (the cache's compile callback returned
  // the failed result as data and nothing printed it); the exit lives in
  // the callback now, and these pins hold both cache hosts — the
  // single-file build and the manifest project's entry build — to the
  // contract, so the regression cannot return silently.
  const BAD = 'fn main() {\n  let x: i32 = "nope";\n}\n';

  it("a single-file build prints the positioned diagnostic, exit 1", () =>
    inScratch((dir) => {
      const file = join(dir, "bad.rho");
      writeFileSync(file, BAD);
      const result = rho("build", file, "-o", join(dir, "out.wasm"));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /bad\.rho:2:16: error\[E0208\]: initializing 'x': expected 'i32', found 'string'/);
      assert.ok(!result.stderr.includes("answered no module"), "the cache's ok:false spelling must stay unreachable");
      assert.ok(!existsSync(join(dir, "out.wasm")), "a failed build writes no module");
    }));

  it("a project build prints the positioned diagnostic, exit 1", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\n');
      writeFileSync(join(project, "src", "main.rho"), BAD);
      const result = rhoIn(project, "build");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /main\.rho:2:16: error\[E0208\]/);
      assert.ok(!result.stderr.includes("answered no module"), "the cache's ok:false spelling must stay unreachable");
    }));

  it("--diagnostics=json answers the compile's diagnostics through the cache path", () =>
    inScratch((dir) => {
      const file = join(dir, "bad.rho");
      writeFileSync(file, BAD);
      const result = rho("build", file, "-o", join(dir, "out.wasm"), "--diagnostics=json");
      assert.equal(result.status, 1);
      const list = JSON.parse(result.stdout);
      assert.equal(list.length, 1);
      assert.equal(list[0].code, "E0208");
      assert.equal(list[0].line, 2);
      assert.equal(list[0].col, 16);
    }));
});

describe("--inline-max-bytes: the small module's self-contained glue", () => {
  const WEB_SMALL =
    'fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n\n#[export]\npub fn plus(a: i32, b: i32) -> i32 {\n  add(a, b)\n}\n\nfn main() -> i32 {\n  0\n}\n';

  it("a module at or below the threshold embeds: the glue instantiates the embedded bytes, no sibling read", () =>
    inScratch((dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, WEB_SMALL);
      const build = rho("build", file, "--web", "--inline-max-bytes", "100000", "-o", join(dir, "app.wasm"));
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /the glue embeds the module/);
      const glue = readFileSync(join(dir, "app.js"), "utf8");
      assert.ok(glue.includes("__rhoInlineBytes"), "the embedded constant is in the glue");
      assert.ok(!glue.includes("__rhoReadSibling"), "the sibling reader is gone — no fetch, no fs");
      assert.ok(glue.includes("atob("), "the decode rides the one spelling every host answers");
      // The module artifact still lands beside the glue.
      assert.ok(existsSync(join(dir, "app.wasm")));
      // The glue instantiates END TO END from the embedded bytes — run it
      // with the sibling wasm REMOVED, inside the package tree the glue's
      // @play-rho/runtime import resolves from.
      rmSync(join(dir, "app.wasm"));
      const packageDir = fileURLToPath(new URL("../", import.meta.url));
      const runDir = join(packageDir, ".inline-smoke");
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, "app.js"), glue);
      try {
        const run = spawnSync(
          process.execPath,
          ["--input-type=module", "--eval", 'import { loadApp } from "./app.js"; const m = await loadApp(); console.log("plus:", await m.plus(20, 22));'],
          { encoding: "utf8", cwd: runDir },
        );
        assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
        assert.match(run.stdout, /plus: 42/);
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    }));

  it("a module above the threshold keeps the sibling read; the .wasm bytes are identical either way", () =>
    inScratch((dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, WEB_SMALL);
      const plain = rho("build", file, "--web", "-o", join(dir, "plain.wasm"));
      assert.equal(plain.status, 0, plain.stderr);
      const plainGlue = readFileSync(join(dir, "plain.js"), "utf8");
      assert.ok(plainGlue.includes("__rhoReadSibling"), "the default shape reads the sibling");
      assert.ok(!plainGlue.includes("__rhoInlineBytes"), "nothing embeds without the threshold");

      const over = rho("build", file, "--web", "--inline-max-bytes", "10", "-o", join(dir, "over.wasm"));
      assert.equal(over.status, 0, over.stderr);
      assert.ok(!readFileSync(join(dir, "over.js"), "utf8").includes("__rhoInlineBytes"), "a module over the threshold does not embed");
      assert.deepEqual(
        readFileSync(join(dir, "plain.wasm")),
        readFileSync(join(dir, "over.wasm")),
        "the threshold names only what the GLUE reads — the module bytes are identical",
      );
    }));

  it("the manifest's [web] inline-max-bytes spells the default; the flag overrides it", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\n\n[web]\ninline-max-bytes = 1000000\n');
      writeFileSync(join(project, "src", "main.rho"), WEB_SMALL);
      const byKey = rhoIn(project, "build", "--web");
      assert.equal(byKey.status, 0, byKey.stderr);
      const gluePath = join(project, "target", "proj", "proj.js");
      assert.ok(readFileSync(gluePath, "utf8").includes("__rhoInlineBytes"), "the key's threshold applies");

      const byFlag = rhoIn(project, "build", "--web", "--inline-max-bytes", "1");
      assert.equal(byFlag.status, 0, byFlag.stderr);
      assert.ok(!readFileSync(gluePath, "utf8").includes("__rhoInlineBytes"), "the flag overrides the key");
    }));

  it("the manifest's [web] inline-max-bytes wrong type or sign refuses naming the key; the flag's refusal stays its own", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "main.rho"), WEB_SMALL);
      const manifest = join(project, "rho.toml");
      const refusal = (typeName) =>
        `error: rho.toml: 'web.inline-max-bytes' must be a non-negative integer (the byte threshold a --web glue embeds the module at), found ${typeName}\n`;
      const cases = [
        ['[web]\ninline-max-bytes = "big"\n', refusal("string")],
        ["[web]\ninline-max-bytes = -5\n", refusal("integer")],
      ];
      for (const [extra, stderr] of cases) {
        writeFileSync(manifest, `[package]\nname = "proj"\nversion = "0.1.0"\n\n${extra}`);
        // The refusal is the manifest parse's, `--web` or not.
        for (const args of [["build"], ["build", "--web"]]) {
          const result = rhoIn(project, ...args);
          assert.equal(result.status, 1, `${args.join(" ")} should fail on: ${extra}`);
          assert.equal(result.stderr, stderr, `${args.join(" ")} on: ${extra}`);
        }
      }
      // With a clean manifest the flag path is untouched: a bad flag value is
      // the usage refusal, never the manifest's wording.
      writeFileSync(manifest, '[package]\nname = "proj"\nversion = "0.1.0"\n\n[web]\ninline-max-bytes = 1000000\n');
      const byFlag = rhoIn(project, "build", "--web", "--inline-max-bytes", "big");
      assert.equal(byFlag.status, 2);
      assert.equal(byFlag.stderr, "error: --inline-max-bytes expects a non-negative integer (bytes), found 'big'\n");
    }));

  it("a bad threshold is a usage refusal", () =>
    inScratch((dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, WEB_SMALL);
      for (const bad of ["-1", "1.5", "abc"]) {
        const result = rho("build", file, "--web", "--inline-max-bytes", bad, "-o", join(dir, "x.wasm"));
        assert.equal(result.status, 2, `${bad}: ${result.stderr}`);
        assert.match(result.stderr, /--inline-max-bytes expects a non-negative integer/);
      }
    }));
});

/**
 * The loop vectorizer's per-loop remarks (`rho build --vectorize-report`,
 * or the `[build] vectorize-report` manifest key). The rendered lines are a
 * machine-stable surface — "a script can parse it" — one `vec ` line per
 * candidate loop with fixed fields, and the one `vectorization report: no
 * candidate loops` line for a module with nothing to scan. The pins below
 * hold the exact spellings from real `rho build` runs; the compiler-side
 * refusal vocabulary they render is pinned string for string in the
 * compiler's vec-reasons suite.
 */
describe("rho build --vectorize-report", () => {
  /**
   * A guarded f32 reduction: the checked-wrapper shape. Under the
   * structured-SSA vectorizer (the pipeline's one vectorizer step since
   * the flip) the early-return length guard is no longer scanned for a
   * discharge — the range law hoists its per-receiver `i + step <= len(w)`
   * conjunct instead, so the remark carries three fields (width, family,
   * shape) and no `guards=N` suffix; the guard itself still runs whole
   * before the loop (trap parity, pinned compiler-side in vec-guard.test.ts,
   * which pins the discharge field's retirement the same way). The span
   * offset is a byte offset into THIS source text; the pin holds it
   * against the text below, byte for byte.
   *
   * The inliner's pass-entry body budget (30 -> 40) admits `dot` itself
   * into `main`, so the module the vectorizer scans carries this loop
   * twice: the standalone `dot`, whose remark below still vectorizes, and
   * the splice inside `main` — a body the splice reshaped, so the bound's
   * length read and the loop no longer sit in the call-free region the
   * vectorizer's bound law requires, and the live copy stays scalar for
   * `bounds`. Emit's tree-shaking afterwards drops the unreferenced
   * original. Both lines are pinned exactly; an inliner move that
   * re-materializes `dot` as a call (or admits the loop some other way)
   * trips the line-count assertion first.
   */
  const DOT = `fn dot(a: Array[f32], w: Array[f32]) -> f32 {
  let n = a.len();
  if w.len() != n {
    return 0.0;
  }
  let mut total: f32 = 0.0;
  let mut i = 0;
  while i < n {
    total += a[i] * w[i];
    i += 1;
  }
  total
}
fn main() -> i32 {
  let a: Array[f32] = Array.new(16, 2.0);
  let w: Array[f32] = Array.new(16, 0.5);
  println(dot(a, w));
  0
}
`;

  /** An integer-division map: the body op with no per-lane trap twin. */
  const DIVLOOP = `fn divHalf(mut out: Array[i32], a: Array[i32], b: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    out[i] = a[i] / b[i];
    i += 1;
  }
  0
}
fn main() -> i32 { 0 }
`;

  const LOOPLESS = "fn main() -> i32 {\n  0\n}\n";

  /** The default tier's demand-included runtime machinery carries a `while`
   * loop of its own — the panic hook's fire path — so every default-tier
   * report names it as a candidate that stayed scalar. Its span rides the
   * prelude's composite offset (the user source's length shifts it), so the
   * pin holds that line's shape and reason, not the prelude-relative number.
   */
  const PANIC_HOOK_LINE = /^vec builtins\.panicHookFire @\d+ scalar reason="not a counting loop"$/;

  it("the vectorized loop's exact line names width, family, shape and guards", () =>
    inScratch((dir) => {
      const file = join(dir, "dot.rho");
      writeFileSync(file, DOT);
      const result = rho("build", file, "-o", join(dir, "dot.wasm"), "--vectorize-report");
      assert.equal(result.status, 0, result.stderr);
      const lines = result.stdout.split("\n");
      assert.equal(lines.length, 5, `stdout is the wrote line, three vec lines, the trailing newline: ${JSON.stringify(result.stdout)}`);
      assert.match(lines[0], /^wrote .*dot\.wasm \(\d+ bytes\)$/);
      assert.equal(
        lines[1],
        `vec dot @179 vectorized width=4 family="f32x4 f32x4_mul" shape=reduce`,
        `the vectorized line is exact: ${JSON.stringify(lines[1])}`,
      );
      // The splice's copy of the same loop rides main's remark: the same
      // span, the bound law's refusal, spelled exactly.
      assert.equal(
        lines[2],
        `vec main @179 scalar reason="bounds"`,
        `the spliced copy's scalar line is exact: ${JSON.stringify(lines[2])}`,
      );
      assert.match(lines[3], PANIC_HOOK_LINE);
    }));

  it("the refused loop's exact scalar line names its reason and span", () =>
    inScratch((dir) => {
      const file = join(dir, "divloop.rho");
      writeFileSync(file, DIVLOOP);
      const result = rho("build", file, "-o", join(dir, "div.wasm"), "--vectorize-report");
      assert.equal(result.status, 0, result.stderr);
      const lines = result.stdout.split("\n");
      assert.equal(lines.length, 4, `stdout is the wrote line, two vec lines, the trailing newline: ${JSON.stringify(result.stdout)}`);
      assert.match(lines[0], /^wrote .*div\.wasm \(\d+ bytes\)$/);
      assert.equal(
        lines[1],
        `vec divHalf @136 scalar reason="integer division"`,
        `the scalar line is exact: ${JSON.stringify(lines[1])}`,
      );
      assert.match(lines[2], PANIC_HOOK_LINE);
    }));

  it("a loop-free program spells the one no-candidate line", () =>
    inScratch((dir) => {
      // The default tier always carries the panic hook's fire loop (a
      // candidate of every build), so the no-candidate line is the
      // loop-free program on the off-tier build: with the SIMD feature off,
      // the pass scans a module with no while loops at all.
      const project = join(dir, "quiet");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "quiet"\n\n[build]\nfeatures = []\n');
      writeFileSync(join(project, "src", "main.rho"), LOOPLESS);
      const result = rhoIn(project, "build", "--vectorize-report");
      assert.equal(result.status, 0, result.stderr);
      const lines = result.stdout.split("\n");
      assert.equal(lines.length, 3, `stdout is the wrote line, the one line, the trailing newline: ${JSON.stringify(result.stdout)}`);
      assert.match(lines[0], /^wrote target\/quiet\/quiet\.wasm \(\d+ bytes\)$/);
      assert.equal(lines[1], "vectorization report: no candidate loops");
    }));

  it("the [build] vectorize-report key drives the report and prints the flag's exact stdout", () =>
    inScratch((dir) => {
      const project = join(dir, "keyed");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "keyed"\n\n[build]\nvectorize-report = true\n');
      writeFileSync(join(project, "src", "main.rho"), DOT);
      const byKey = rhoIn(project, "build");
      assert.equal(byKey.status, 0, byKey.stderr);
      assert.ok(
        byKey.stdout.includes(`vec dot @179 vectorized width=4 family="f32x4 f32x4_mul" shape=reduce`),
        `the key's build prints the report: ${JSON.stringify(byKey.stdout)}`,
      );
      const byFlag = rhoIn(project, "build", "--vectorize-report");
      assert.equal(byFlag.status, 0, byFlag.stderr);
      assert.equal(byFlag.stdout, byKey.stdout, "the key and the flag print the same stdout");

      // A non-boolean value refuses naming the key.
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "keyed"\n\n[build]\nvectorize-report = 1\n');
      const bad = rhoIn(project, "build");
      assert.equal(bad.status, 1);
      assert.equal(bad.stderr, "error: rho.toml: 'vectorize-report' must be true or false, found integer\n");
    }));

  it("a plain build prints no report", () =>
    inScratch((dir) => {
      const file = join(dir, "dot.rho");
      writeFileSync(file, DOT);
      const result = rho("build", file, "-o", join(dir, "dot.wasm"));
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^wrote .*dot\.wasm \(\d+ bytes\)\n$/);
      assert.ok(!result.stdout.includes("vec "), "no vec line without the flag");
      assert.ok(!result.stdout.includes("vectorization report"), "no report header without the flag");
    }));
});

/**
 * The plain scaffold's full acceptance — the program scaffold's twin of the
 * library scaffold's treatise (lib-scaffold.test.mjs): the fresh project is
 * green out of the box under every command its own README names, run in the
 * order the README spells them, and the sources stand formatter-clean,
 * lint-clean and strict-build-clean with no hand edit. The README is pinned
 * byte for byte, and the commands the test executes are extracted FROM that
 * README — a doc edit that adds or renames a command changes the acceptance
 * with it, so the emitted docs and the emitted project cannot drift.
 */
describe("the plain scaffold's full acceptance — the lib-scaffold twin", () => {
  it("the fresh scaffold's README commands all run, and the sources stay green under fmt, lint and RHO_STRICT", () =>
    inScratch((dir) => {
      const init = rhoIn(dir, "init", "hello");
      assert.equal(init.status, 0, init.stderr);
      const project = join(dir, "hello");

      // The README's contract, byte for byte: the command bullets are the
      // acceptance below walks.
      const readme = readFileSync(join(project, "README.md"), "utf8");
      assert.equal(
        readme,
        [
          "# hello",
          "",
          "A rho project: `rho.toml` configures it, `src/main.rho` is the entry, and",
          "`src/main.test.rho` is a smoke test. Run the commands from this directory:",
          "",
          "- `rho run` — build and run the entry",
          "- `rho test` — run every `*.test.rho` under the project",
          "- `rho check` — type-check without emitting Wasm",
          "- `rho fmt` — format the sources in place",
          "- `rho build` — write `target/hello/hello.wasm`",
          "- `rho package` — zip the project for distribution",
          "",
        ].join("\n"),
      );

      // The acceptance: every command the README names, executed from the
      // fresh project in the README's own order.
      const commands = [...readme.matchAll(/`(rho [^`]+)`/g)].map((m) => m[1]);
      assert.deepEqual(commands, ["rho run", "rho test", "rho check", "rho fmt", "rho build", "rho package"]);
      for (const command of commands) {
        // The span spells `rho <sub>`; the CLI path is the invocation's own
        // first operand, so the subcommand rides without the leading name.
        const run = rhoIn(project, ...command.split(" ").slice(1));
        assert.equal(run.status, 0, `\`${command}\` must run on the fresh scaffold:\n${run.stdout}${run.stderr}`);
      }

      // The speaking commands answer their exact green lines; stderr stays
      // silent — the scaffold's first commands carry no diagnostic and no
      // INFO chatter.
      assert.equal(rhoIn(project, "run").stdout, "hello, world\n");
      const test = rhoIn(project, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.equal(test.stdout, "✔ smoke — the scaffold compiles and runs\n1 passed, 0 failed\n");
      assert.equal(test.stderr, "");

      // Formatter-clean (`rho fmt` ran above in write mode; the sources were
      // already canonical) and lint-clean under the scaffold's own shape — a
      // bare `rho lint` inside the project, the way its docs suggest.
      assert.equal(rhoIn(project, "fmt", "--check").status, 0);
      const lint = rhoIn(project, "lint");
      assert.equal(lint.status, 0, lint.stdout + lint.stderr);
      assert.equal(lint.stdout, "clean (2 files)\n");

      // The strict harness keeps the scaffold's build clean too: the
      // manifest's commented [build] block trips no warning.
      const strict = spawnSync(process.execPath, [CLI, "build"], {
        cwd: project,
        encoding: "utf8",
        env: { ...process.env, RHO_STRICT: "1" },
      });
      assert.equal(strict.status, 0, strict.stdout + strict.stderr);

      // The artifacts the README promises: the built module and the zip.
      assert.ok(readFileSync(join(project, "target", "hello", "hello.wasm")).length > 0, "the built module");
      assert.ok(readFileSync(join(project, "target", "package", "hello-0.1.0.zip")).length > 0, "the package zip");
    }));
});
