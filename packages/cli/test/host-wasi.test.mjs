/**
 * Black-box tests of the manifest's `[host]` table: the host surface a
 * project's builds name. `[host] wasi = "none" | "streams" | "fs" | "full"`
 * spells the WASI preview1 tiers the module's host offers (absent: `full`,
 * byte-identical to the shape before the key existed), and the compile
 * enforces the named surface at every need — the refusal is E0236 at the
 * site that needs the withheld tier, naming the setting:
 *
 * - `wasi = "none"` makes `print` a compile error naming the setting (the
 *   acceptance law) — and `readLine` with it, and a status-returning
 *   `main` (its `_start` wrapper imports `proc_exit`);
 * - a `none` project with no WASI need builds and runs;
 * - `wasi = "streams"` keeps print working and refuses the std/fs import
 *   (the fs tier's declarations live in exactly std/fs);
 * - `wasi = "fs"` admits the fs tier: a project that calls std/fs checks;
 * - the manifest's spellings are exact: a bad value and an unknown key
 *   refuse with the loader's positioned errors;
 * - the recording follows the imports, not the setting: a print-only
 *   build's module carries the `wasi-streams` capability, a `none` build's
 *   carries none.
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { declareWorkspace } from "./std-fixture.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRhoAbi } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch project directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-host-wasi-"));
  try {
        mkdirSync(join(dir, "src"), { recursive: true });
    declareWorkspace(dir);
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Scaffold a project whose manifest spells the given `[host]` table text.
 * The std route rides the manifest like any consumer spells it (the
 * install is the scratch's node_modules link, laid by `inScratch`). */
function scaffold(dir, hostTable, mainSource) {
  const lines = [
    "[package]",
    'name = "hosted"',
    'version = "0.1.0"',
    "",
    ...(hostTable !== undefined ? [hostTable, ""] : []),
    "[dependencies]",
    'std = { package = "@play-rho/std", version = "^0.1.0" }',
    "",
  ];
  writeFileSync(join(dir, "rho.toml"), `${lines.join("\n")}\n`);
  writeFileSync(join(dir, "src", "main.rho"), mainSource);
}

const PRINT_MAIN = 'fn main() {\n  print("hello host");\n}\n';

const QUIET_MAIN =
  "fn main() {\n  let mut xs: Array[i32] = Array.new();\n  for i in 0..10 { xs.push(i); }\n  let mut total = 0;\n  for x in xs { total += x; }\n  let sums = total == 45;\n  let _ = sums;\n}\n";

describe("the manifest's [host] table", () => {
  it('wasi = "none" makes print a compile error naming the setting', async () =>
    inScratch(async (dir) => {
      scaffold(dir, '[host]\nwasi = "none"', PRINT_MAIN);
      const build = rhoIn(dir, "build");
      assert.equal(build.status, 1, build.stderr);
      const output = build.stdout + build.stderr;
      assert.match(output, /E0238/);
      assert.match(
        output,
        /'print' needs the WASI streams tier \('fd_write'\) and this build's \[host\] wasi = "none" setting does not offer it/,
        "the refusal names the setting verbatim",
      );
      assert.match(output, /raise the key to 'streams', 'fs' or 'full', or drop the call/);
    }));

  it('a wasi = "none" project with no WASI need builds and runs', async () =>
    inScratch(async (dir) => {
      scaffold(dir, '[host]\nwasi = "none"', QUIET_MAIN);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "", run.stdout);
      const check = rhoIn(dir, "check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stderr, "", check.stderr);
    }));

  it('a status-returning main refuses under wasi = "none" — its _start wrapper imports proc_exit', async () =>
    inScratch(async (dir) => {
      scaffold(dir, '[host]\nwasi = "none"', "fn main() -> i32 { 0 }\n");
      const build = rhoIn(dir, "build");
      assert.equal(build.status, 1, build.stderr);
      assert.match(
        build.stdout + build.stderr,
        /main needs the WASI streams tier \('proc_exit'\)/,
      );
      assert.match(build.stdout + build.stderr, /\[host\] wasi = "none"/);
    }));

  it('wasi = "streams" keeps print working and refuses the std/fs import', async () =>
    inScratch(async (dir) => {
      scaffold(dir, '[host]\nwasi = "streams"', PRINT_MAIN);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello host", run.stdout);

      scaffold(dir, '[host]\nwasi = "streams"', 'import "std/fs";\nfn main() {\n  if fs.exists("x") { return 1; }\n}\n');
      const fsBuild = rhoIn(dir, "build");
      assert.equal(fsBuild.status, 1, fsBuild.stderr);
      const output = fsBuild.stdout + fsBuild.stderr;
      assert.match(output, /E0238/);
      assert.match(output, /needs the WASI fs tier \('path_open'\)/);
      assert.match(output, /\[host\] wasi = "streams"/);
      assert.match(output, /raise the key to 'fs' or 'full', or drop the declaration/);
    }));

  it('wasi = "fs" admits the fs tier: a std/fs call checks clean', async () =>
    inScratch(async (dir) => {
      scaffold(
        dir,
        '[host]\nwasi = "fs"',
        'import "std/fs";\nfn main() -> i32 {\n  if fs.exists("rho-host-wasi-scratch") { return 1; }\n  0\n}\n',
      );
      const check = rhoIn(dir, "check");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stderr, "", check.stderr);
    }));

  it('the default (no [host] table) behaves exactly as "full"', async () =>
    inScratch(async (dir) => {
      scaffold(dir, undefined, PRINT_MAIN);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "hello host", run.stdout);
    }));

  it("the setting's spellings are exact, and so is the table's key set", async () =>
    inScratch(async (dir) => {
      scaffold(dir, '[host]\nwasi = "partial"', PRINT_MAIN);
      const bad = rhoIn(dir, "build");
      assert.equal(bad.status, 1, bad.stderr);
      assert.match(
        bad.stderr,
        /rho\.toml: '\[host\] wasi' must be "none", "streams", "fs" or "full", found string/,
      );

      scaffold(dir, '[host]\nwasi = "none"\nstdin = false', QUIET_MAIN);
      const unknown = rhoIn(dir, "build");
      assert.equal(unknown.status, 1, unknown.stderr);
      assert.match(unknown.stderr, /unknown '\[host\]' key 'stdin' — known keys: wasi/);

      scaffold(dir, '[host.wasi]\nfull = true', QUIET_MAIN);
      const notValue = rhoIn(dir, "build");
      assert.equal(notValue.status, 1, notValue.stderr);
      assert.match(notValue.stderr, /'\[host\] wasi' must be "none", "streams", "fs" or "full", found table/);
    }));

  it("the recording follows the imports: a print-only build records wasi-streams, a none build records none", async () =>
    inScratch(async (dir) => {
      scaffold(dir, undefined, PRINT_MAIN);
      const out = join(dir, "out", "hosted.wasm");
      assert.equal(rhoIn(dir, "build", "-o", out).status, 0);
      const abi = readRhoAbi(readFileSync(out));
      assert.ok(abi?.capabilities.includes("wasi-streams"), String(abi?.capabilities));

      scaffold(dir, '[host]\nwasi = "none"', QUIET_MAIN);
      const noneOut = join(dir, "out", "hosted.wasm");
      assert.equal(rhoIn(dir, "build", "-o", noneOut).status, 0);
      const noneAbi = readRhoAbi(readFileSync(noneOut));
      assert.ok(!noneAbi?.capabilities.includes("wasi-streams"), String(noneAbi?.capabilities));
      assert.ok(!noneAbi?.capabilities.includes("wasi-fs"), String(noneAbi?.capabilities));
    }));
});

describe("the poll tier (the blocking wait)", () => {
  const SLEEP_MAIN = [
    'import "std/clock";',
    "",
    "fn main() -> i32 {",
    "  let start = clock.now();",
    "  match clock.sleep(15) {",
    "    Result.Ok(_) => {},",
    "    Result.Err(_) => return 1,",
    "  }",
    "  let ran = start.sinceMs();",
    '  println("floor: ${ran >= 15.0}");',
    "  0",
    "}",
  ].join("\n");

  it("a sleep program runs: the process host binds the wait unconditionally and the floor holds", async () =>
    inScratch(async (dir) => {
      scaffold(dir, undefined, SLEEP_MAIN);
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "floor: true\n", run.stdout);
      // The same build under a second run answers the same floor: the wait
      // is the shim's own, not a warm-cache accident.
      const again = rhoIn(dir, "run");
      assert.equal(again.status, 0, again.stderr);
      assert.equal(again.stdout, "floor: true\n", again.stdout);
    }));

  it('wasi = "fs" refuses the wait\'s declaration at build, naming the poll tier and the full raise', async () =>
    inScratch(async (dir) => {
      scaffold(dir, '[host]\nwasi = "fs"', 'import "std/clock";\nfn main() { }\n');
      const build = rhoIn(dir, "build");
      assert.equal(build.status, 1, build.stderr);
      const output = build.stdout + build.stderr;
      assert.match(output, /E0238/);
      assert.match(output, /needs the WASI poll tier \('poll_oneoff'\)/);
      assert.match(output, /\[host\] wasi = "fs"/);
      assert.match(output, /raise the key to 'full', or drop the declaration/);
    }));
});
