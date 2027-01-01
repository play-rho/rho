/**
 * Black-box tests of the `rho` command line's refusal paths that no other
 * CLI test reaches: the build-flag value validations, the manifest
 * `stack-budget` bounds and the retired `depth-limit` key, a source that escapes the project directory on
 * `rho package`, a non-ASCII archive entry name, and `rho test` on a file
 * that does not compile. Each run starts the built CLI as a new process.
 * The round-four block adds the program-entry refusals (`rho run` on a
 * source without main, a wrong-signature main), the test runner's
 * exit-status-only verdict, and the diagnostic flags on a trapping run.
 * The round-five block adds the flag-combination and spelling refusals the
 * earlier rounds missed: the `--workers` range, its `--wasmtime` conflict
 * and its plain-module failure, the `--midi-transcripts` `--wasmtime`
 * conflict (the last transcript family without a pin), the `--features`
 * list's own spelling law, the `--lcov -` channel conflict, and the
 * RHO_DEBUG_LOAD scope trace.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareStdDependency } from "./std-fixture.mjs";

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
  const dir = mkdtempSync(join(tmpdir(), "rho-cli-neg-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OK_MAIN = "fn main() -> i32 {\n  0\n}\n";

/**
 * The frame-budget twin: `[f64; 100000]` lowers 3 declared locals per
 * element — 300,003 in main, far past the engines' 50,000-local function
 * limit — and it used to compile green (no rho diagnostic named a size),
 * dying at the engine's own validation. The width law (E0220: a fixed
 * array holds at most 8192 laid-out elements — one declared wasm local per
 * element per copy) now refuses it at the spelling, with the span and the
 * heap cures; the frame-budget backstop (E0400) refuses what several
 * lawful arrays sum to in one function. The same shape and width the
 * compiler suite pins its refusal home at (frame-budget.test.ts, and the
 * moved audit pin in feature-edges-audit.test.ts); the width-30,000
 * scalar literal this file's over-ceiling pins once held refuses nowhere
 * since the hoisted-pair cure made its locals width-independent, and its
 * green run is pinned in run-wasm.test.mjs.
 */
function engineBudgetTwin() {
  return "fn main() -> i32 {\n  let a: [f64; 100000] = [1.0; 100000];\n  return a[99999] as i32;\n}\n";
}

describe("CLI refusal paths", () => {
  it("rejects a --stack-budget beyond 2^31-1, naming the flag and the bound", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const result = rho("run", "--stack-budget", "99999999999", file);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: --stack-budget must be at most 2147483647, found 99999999999/);
      assert.equal(rho("run", "--stack-budget", "abc", file).stderr, "error: --stack-budget must be an integer, found 'abc'\n");
      // The boundary values themselves are legal.
      assert.equal(rho("run", "--stack-budget", "0", file).status, 0);
      assert.equal(rho("run", "--stack-budget", "2147483647", file).status, 0);
    }));

  it("rejects bad --initial-pages / --max-pages values, naming the constraint", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      assert.equal(
        rho("run", "--initial-pages", "abc", file).stderr,
        "error: --initial-pages must be an integer, found 'abc'\n",
      );
      assert.equal(
        rho("run", "--initial-pages", "0", file).stderr,
        "error: --initial-pages must be between 1 and 65536, found 0\n",
      );
      assert.equal(
        rho("run", "--max-pages", "65537", file).stderr,
        "error: --max-pages must be between 1 and 65536, found 65537\n",
      );
    }));

  it("refuses a manifest stack-budget outside 0..2^31-1 and a non-integer one", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "main.rho"), OK_MAIN);
      const manifest = join(project, "rho.toml");
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\nstack-budget = 99999999999\n');
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        /invalid stack-budget '99999999999' — must be an integer from 0 to 2147483647 \(0 disables the check\)/,
      );
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\nstack-budget = "fast"\n');
      assert.match(rhoIn(project, "run").stderr, /'stack-budget' must be an integer, found string/);
      // The boundary value is legal, and 0 disables the check.
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\nstack-budget = 2147483647\n');
      assert.equal(rhoIn(project, "run").status, 0);
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\nstack-budget = 0\n');
      assert.equal(rhoIn(project, "run").status, 0);
    }));

  it("refuses the retired depth-limit key with the replacement named", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "main.rho"), OK_MAIN);
      const manifest = join(project, "rho.toml");
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\ndepth-limit = 5000\n');
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /'depth-limit' was renamed to 'stack-budget'/);
      assert.match(run.stderr, /spell the stack-byte budget instead/);
    }));

  it("package refuses a source imported from outside the project directory", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nentry = "main.rho"\n');
      writeFileSync(join(project, "main.rho"), 'import "../lib";\nfn main() -> i32 { lib.lib() }\n');
      writeFileSync(join(dir, "lib.rho"), "pub fn lib() -> i32 { 1 }\n");
      const result = rhoIn(project, "package");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /lies outside the project — sources must live under /,
      );
      assert.match(result.stderr, /lib\.rho/);
    }));

  it("package refuses a non-ASCII archive entry name", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nentry = "main.rho"\n');
      // The module stem stays a valid identifier; only the directory makes
      // the archive entry name non-ASCII, which is what the zip writer pins.
      mkdirSync(join(project, "dép"), { recursive: true });
      writeFileSync(join(project, "main.rho"), 'import "dép/ok";\nfn main() -> i32 { ok.lib() }\n');
      writeFileSync(join(project, "dép", "ok.rho"), "pub fn lib() -> i32 { 1 }\n");
      const result = rhoIn(project, "package");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /zip entry name must be plain ASCII with '\/' separators/);
    }));

  it("rho test reports a file that does not compile as failed, with the diagnostic", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "sick.test.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n');
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout.split("\n")[0], "✘ sick.test.rho — failed to compile");
      // The failing file's first diagnostic prints under the result line,
      // addressed exactly the way `rho check` addresses it.
      assert.match(result.stderr, /expected 'i32', found 'string'/);
      assert.match(result.stderr, /sick\.test\.rho:2:16: error\[E0208\]/);
      assert.match(result.stdout, /0 passed, 1 failed/);
    }));

  it("rho test fails cleanly when wasmtime is asked for but missing", () =>
    inScratch((dir) => {
      // An external wasmtime run is requested with --wasmtime; without the
      // binary on PATH every test must fail with a reason, not crash.
      writeFileSync(join(dir, "a.test.rho"), OK_MAIN);
      const result = rhoIn(dir, "test", "--wasmtime");
      if (spawnSync("wasmtime", ["--version"]).status === 0) {
        assert.equal(result.status, 0); // wasmtime exists: nothing to pin here
        return;
      }
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ a\.test\.rho/);
      assert.match(result.stdout, /failed to run wasmtime|wasmtime/);
    }));

  it("a nonexistent input path refuses with exit 2 (a usage refusal) and the exact wording", () =>
    inScratch((dir) => {
      // A missing input does not resolve: the invocation is wrong, so the
      // exit-code law gives it 2 — the same refusal a path-searching
      // command names, the file and the reason on stderr.
      const ghost = join(dir, "ghost.rho");
      for (const cmd of ["build", "check", "run", "doc"]) {
        const result = rho(cmd, ghost);
        assert.equal(result.status, 2, `${cmd} must exit 2 on a missing file`);
        assert.equal(
          result.stderr,
          `error: '${ghost}' does not exist\n`,
          `${cmd} names the file and the reason on stderr`,
        );
      }
      // A directory argument names a project: a manifest-less one is refused
      // with the pointed cure, naming the directory — the source-first law,
      // not the kernel's EISDIR text.
      assert.equal(
        rho("run", dir).stderr,
        `error: no rho.toml found in '${dir}' or above — 'rho run' works on a rho project directory, and a project needs a rho.toml manifest; 'rho init' scaffolds one\n`,
      );
      // A directory named with a .wasm extension reads as a module path, and
      // the kernel's directory verdict comes out worded for the file kind.
      const wasmDir = join(dir, "mod.wasm");
      mkdirSync(wasmDir);
      assert.equal(rho("run", wasmDir).stderr, `error: '${wasmDir}' is a directory, not a WebAssembly module\n`);
    }));

  it("build -o an existing directory refuses with the write error, exit 1", () =>
    inScratch((dir) => {
      // The output-side twin of the read refusals above: the compile
      // succeeds and the WRITE fails — '-o' names an existing directory, the
      // kernel's EISDIR verdict comes out worded for the write the same way
      // the read refusals word EISDIR for reads, exit 1, and no module lands
      // inside the directory.
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const outDir = join(dir, "out");
      mkdirSync(outDir);
      const result = rho("build", file, "-o", outDir);
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        `error: failed to write '${outDir}': EISDIR: illegal operation on a directory, open '${outDir}'\n`,
      );
      assert.equal(readdirSync(outDir).length, 0, "nothing was written into the directory");
    }));

  it("build -o into an unwritable parent refuses with the write error, exit 1", () =>
    inScratch((dir) => {
      // The EISDIR case's other errno: an unwritable PARENT under '-o', so
      // the compile succeeds and the WRITE fails — the EACCES verdict comes
      // out in the same 'failed to write' voice, exit 1, and no module lands
      // anywhere. Skipped for root, which writes through 000 directories
      // (the chmod convention the unreadable-source case below keeps).
      if (typeof process.getuid === "function" && process.getuid() === 0) return;
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const outDir = join(dir, "locked");
      mkdirSync(outDir);
      const out = join(outDir, "out.wasm");
      chmodSync(outDir, 0o000);
      try {
        const result = rho("build", file, "-o", out);
        assert.equal(result.status, 1);
        assert.equal(
          result.stderr,
          `error: failed to write '${out}': EACCES: permission denied, open '${out}'\n`,
        );
        assert.equal(existsSync(out), false, "nothing was written");
      } finally {
        chmodSync(outDir, 0o755);
      }
    }));

  it("'--' ends the flags, so a path starting with '-' can be named", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "ok.rho"), OK_MAIN);
      // Without `--`, a leading-dash path is refused as a flag; with it, the
      // same path is one input file.
      const dash = join(dir, "-weird.rho");
      writeFileSync(dash, OK_MAIN);
      // Spelled relatively the leading dash reads as a flag and is refused;
      // spelled absolutely it is just a path and runs.
      assert.match(rhoIn(dir, "run", "-weird.rho").stderr, /unknown flag '-weird\.rho' for 'rho run'/);
      const run = rho("run", "--", dash);
      assert.equal(run.status, 0, run.stderr);
      // `rho test -- <path>` runs the file as it stands, like without `--`.
      const test = rhoIn(dir, "test", "--", "-weird.rho");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.match(test.stdout, /1 passed, 0 failed/);
      // A `--help` past `--` is a path, not a request.
      assert.equal(rho("run", "--", "--help").stderr, "error: '--help' does not exist\n");
    }));

  it("'--flag=value' is the attached spelling of '--flag value'", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      // The machine mode runs through the attached spelling.
      const ok = rho("build", file, "--diagnostics=json", "-o", join(dir, "out.wasm"));
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /wrote .*out\.wasm/);
      // An attached --extern value keeps its own '=': namespace=path.
      const extern = rho("run", file, "--extern=env=missing-shim.mjs");
      assert.equal(extern.status, 2);
      assert.match(extern.stderr, /failed to load 'missing-shim\.mjs'/);
      // A no-value flag refuses an attached value, naming the flag.
      const dts = rho("build", file, "--dts=1");
      assert.equal(dts.status, 2);
      assert.match(dts.stderr, /error: flag '--dts' takes no value/);
      // An unknown flag still names the token as typed.
      const unknown = rho("build", file, "--out=x.wasm");
      assert.equal(unknown.status, 2);
      assert.match(unknown.stderr, /error: unknown flag '--out=x\.wasm' for 'rho build'/);
    }));

  it("a value flag given twice is an error naming both values, never a silent last-wins", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const twice = rho("build", file, "-o", join(dir, "a.wasm"), "-o", join(dir, "b.wasm"));
      assert.equal(twice.status, 2);
      assert.match(twice.stderr, /error: flag '-o' is given twice \('.*a\.wasm', then '.*b\.wasm'\) — one value only/);
      assert.equal(existsSync(join(dir, "a.wasm")), false);
      assert.equal(existsSync(join(dir, "b.wasm")), false);
      // A flag that may be repeated stays legal (the multi-value law is
      // pinned by the --filter tests); one occurrence keeps working.
      const once = rho("build", file, "-o", join(dir, "out.wasm"));
      assert.equal(once.status, 0, once.stderr);
    }));

  it("an extra positional names the command; run's own extras are the program's argv", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      // run passes the operands to the program (std/env's argv), so its
      // own extra positional is not an error — `check` takes one input and
      // still refuses the second path by name.
      const run = rho("run", file, "extra");
      assert.equal(run.status, 0, run.stderr);
      const check = rho("check", file, "other.rho");
      assert.equal(check.status, 2);
      assert.match(check.stderr, /error: unexpected argument 'other\.rho' for 'rho check' — it takes one input file/);
      // The accepted-flags hint closes the refusal, like the unknown-flag errors do.
      assert.match(check.stderr, /accepted flags: --diagnostics json/);
    }));

  it("a missing wasmtime binary refuses with the way out, naming the PATH cure", () =>
    inScratch((dir) => {
      if (spawnSync("wasmtime", ["--version"]).status === 0) {
        return; // wasmtime exists here: the hint path is unreachable, nothing to pin
      }
      writeFileSync(join(dir, "ok.rho"), OK_MAIN);
      const result = rho("run", "--wasmtime", join(dir, "ok.rho"));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: failed to run wasmtime: /);
      assert.match(result.stderr, /is a wasmtime binary installed and on PATH\?/);
    }));
});

describe("CLI runtime trap reports and remaining read/render edges (round three)", () => {
  // trapWhat's arms the earlier suites never reached: Option.unwrap on None
  // (the fixed-pool message, no operand), and a Result main's Err on both
  // `rho run` (the module prints the pointed line itself; the host adds
  // nothing) and `rho test` (the generic trapWhat voice names the family).
  it("run: unwrap on None reports the fixed-pool message at the call site", () =>
    inScratch((dir) => {
      const file = join(dir, "none.rho");
      writeFileSync(
        file,
        "fn main() -> i32 {\n  let o: Option[i32] = None;\n  let v = o.unwrap();\n  return v;\n}\n",
      );
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, `error: unwrap on None at ${file}:3:11\n`);
    }));

  // The library trap entry's rendering (the std trap unit's kinds): the
  // failure line names the kind and the rendered operands, and the site
  // resolves to file:line:col — the LIBRARY kinds' site rides the record's
  // message-pointer word, the same resolution every other kind's offset
  // gets.
  it("run: a library trap entry reports the rendered operands at the raising line", () =>
    inScratch((dir) => {
      declareStdDependency(dir);
      const file = join(dir, "raise.rho");
      writeFileSync(
        file,
        [
          'import "std/trap" as trap;',
          "",
          "fn main() -> i32 {",
          "  let packed = 1 | (3 << 16);",
          "  trap.raise(TrapKind.DenseIndexOob, 12, 10, packed);",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rho("run", file);
      assert.equal(result.status, 1);
      // The manifest's mode banner rides stderr above the failure line.
      assert.match(
        result.stderr,
        new RegExp(`error: dense index 12 out of range \\(length 10, axis 1, rank 3\\) at ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:5:3`),
      );
    }));

  it("run: a library trap entry's invariant kind names the pair at the raising line", () =>
    inScratch((dir) => {
      declareStdDependency(dir);
      const file = join(dir, "invariant.rho");
      writeFileSync(
        file,
        [
          'import "std/trap" as trap;',
          "",
          "fn main() -> i32 {",
          "  trap.raise(TrapKind.InvariantFailed, 7, 8, 0);",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        new RegExp(`error: library invariant failed \\(7, 8\\) at ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:4:3`),
      );
    }));

  it("run: a Result main's Err prints the module's own pointed line, exit 1", () =>
    inScratch((dir) => {
      const file = join(dir, "reserr.rho");
      writeFileSync(
        file,
        'fn main() -> Result[i32, string] {\n  print("about to fail");\n  return Err("boom");\n}\n',
      );
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "about to fail");
      assert.equal(result.stderr, `error: boom at ${file}:3:3\n`);
    }));

  it("test: a Result main's Err fails with the generic 'main returned Err' voice", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "reserr.test.rho"),
        '// title: reserr boom\nfn main() -> Result[i32, string] {\n  return Err("boom");\n}\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ reserr boom — main returned Err\('boom'\) at .*reserr\.test\.rho:3:3/);
      assert.match(result.stdout, /0 passed, 1 failed/);
    }));

  // readSource's non-ENOENT/EISDIR arm: a permission-denied read names the
  // OS error (skipped for root, which reads through 000 files).
  it("run: an unreadable (permission-denied) source names the OS read error", () =>
    inScratch((dir) => {
      if (typeof process.getuid === "function" && process.getuid() === 0) return;
      const file = join(dir, "locked.rho");
      writeFileSync(file, OK_MAIN);
      chmodSync(file, 0o000);
      try {
        const result = rho("run", file);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /^error: failed to read .*locked\.rho': EACCES: permission denied/);
      } finally {
        chmodSync(file, 0o644);
      }
    }));

  // The diff builder's deletion arm: formatting removed lines only (trailing
  // blank lines), so the hunk carries `-` rows with no `+` twin.
  it("fmt --diff shows a pure deletion hunk for trailing blank lines, exit 1", () =>
    inScratch((dir) => {
      const file = join(dir, "trail.rho");
      writeFileSync(file, "fn main() -> i32 {\n  0\n}\n\n\n\n");
      const result = rho("fmt", "--diff", file);
      assert.equal(result.status, 1);
      assert.match(result.stdout, /--- .*trail\.rho/);
      assert.match(result.stdout, /\+\+\+ .*trail\.rho/);
      assert.match(result.stdout, /@@ -1,6 \+1,3 @@/);
      assert.match(result.stdout, /^-\n-\n-\n$/m);
    }));

  // doc.ts's type-expression arms no other doc test reaches: dyn, tuple and
  // fixed-array type expressions in a pub signature's rendered text.
  it("doc renders dyn, tuple and fixed-array parameter types exactly", () =>
    inScratch((dir) => {
      const file = join(dir, "docfn.rho");
      writeFileSync(
        file,
        [
          "pub trait Area {",
          "  fn area(self) -> i32;",
          "}",
          "pub fn shape(v: dyn Area, xs: (i32, string), a: [i32; 4]) -> string {",
          '  return "";',
          "}",
          "fn main() -> i32 {",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rho("doc", file);
      assert.equal(result.status, 0);
      assert.match(result.stdout, /pub fn shape\(v: dyn Area, xs: \(i32, string\), a: \[i32; 4\]\) -> string/);
      assert.match(result.stdout, /`fn area\(self\) -> i32`/);
    }));
});

describe("CLI entry-point refusals and the test verdict's exact law (round four)", () => {
  // `rho run` on a source file that is not a program surface: the wasm-module
  // no-main case is pinned by the run-wasm suite; these are the source-path
  // twins — a module without main, and a main whose signature the entry law
  // refuses (the compiler's own pins live in the compiler suite; this is the
  // CLI surfacing: one clean error, exit 1, no trace of a run).
  it("run: a source without main and a wrong-signature main refuse with the entry law", () =>
    inScratch((dir) => {
      const lib = join(dir, "libmod.rho");
      writeFileSync(lib, "pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n");
      const run = rho("run", lib);
      assert.equal(run.status, 1);
      assert.equal(run.stderr, `error: module '${lib}' does not define a 'main' function\n`);

      const wrong = join(dir, "wrong.rho");
      writeFileSync(wrong, "fn main(x: i32) -> i32 {\n  x\n}\n");
      const sig = rho("run", wrong);
      assert.equal(sig.status, 1);
      assert.match(
        sig.stderr,
        /wrong\.rho:1:4: error\[E0208\]: main must take no parameters and return i32, i64, unit or a Result over one of those, found \(i32\) -> i32/,
      );
      assert.match(sig.stderr, /fn main\(x: i32\)/, "the diagnostic quotes the offending line");
    }));

  // The runner's verdict is the exit status alone — the documented law that
  // makes `rho test` honest about what it can and cannot judge. A suite
  // whose checks fail but whose main never consults them (returns 0) passes;
  // the twin that returns the suite's exit code fails with that number.
  // Nothing reads the suite's internals: the code is the whole verdict.
  it("test: the verdict is the exit status alone — a main that ignores its failing checks passes", () =>
    inScratch((dir) => {
      // The suites import std/test: the scratch declares the standard
      // library the way a consumer does (`rho test` roots its search at the
      // manifest, which is why the manifest fits this leg alone).
      declareStdDependency(dir);
      writeFileSync(
        join(dir, "liar.test.rho"),
        [
          'import "std/test";',
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.eq("fails, but nobody consults the suite", 2, 1 + 2);',
          "  return 0;",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "honest.test.rho"),
        [
          'import "std/test";',
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.eq("fails and says so", 2, 1 + 2);',
          "  return s.exitCode();",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      // The parallel pool's verdict lines land in completion order; the law
      // is which verdict each file gets, not the ordering.
      assert.match(result.stdout, /^✔ liar\.test\.rho$/m);
      assert.match(result.stdout, /^✘ honest\.test\.rho — main\(\) returned 1$/m);
      assert.match(result.stdout, /1 passed, 1 failed/);
    }));

  // The diagnostic flags on a program that traps: the alloc log lives in
  // linear memory and survives the trap, so --leak-report renders the
  // histogram UNDER the trap line; --report's per-function counters are a
  // completed-main artifact (their sink runs after main returns) and print
  // nothing on a trap; the exit status is the trap's 1, distinct from any
  // program-relayed status.
  it("a trapping run: --leak-report renders under the trap line, --report prints nothing", () =>
    inScratch((dir) => {
      const file = join(dir, "trapleak.rho");
      writeFileSync(
        file,
        [
          "struct Node { next: Option[Node] }",
          "fn main() -> i32 {",
          "  let mut a = Node { next: None };",
          "  let mut b = Node { next: None };",
          "  a.next = Some(b);",
          "  b.next = Some(a);",
          "  return 1 / 0;",
          "}",
          "",
        ].join("\n"),
      );
      const leaky = rho("run", "--leak-report", file);
      assert.equal(leaky.status, 1);
      const errLines = leaky.stderr.split("\n");
      assert.equal(errLines[0], `error: integer division fault (divisor 0) at ${file}:7:10`);
      assert.equal(errLines[1], "leak report: 2 live objects at exit");
      assert.equal(
        errLines[2],
        `  2 × Node (allocated at ${file}:3, ${file}:4)`,
        "the histogram's first row, sites in source order",
      );
      // Option[Node] rides the nullable-pointer repr — the Some link stores
      // the payload pointer itself, so the cycle allocates no wrapper
      // objects and the histogram is exactly the two Nodes' row.
      assert.ok(!/Option\[Node\] \(allocated at/.test(leaky.stderr));

      const report = rho("run", "--report", file);
      assert.equal(report.status, 1);
      assert.equal(
        report.stderr,
        `error: integer division fault (divisor 0) at ${file}:7:10\n`,
        "--report's counters are a completed-main artifact: on a trap the trap line is the whole stderr",
      );

      const plain = rho("run", file);
      assert.equal(plain.status, 1);
      assert.equal(plain.stderr, `error: integer division fault (divisor 0) at ${file}:7:10\n`);
    }));

  // A source whose functions used to pass the compiler and fail the
  // engine's own local budget at instantiate — 50,000 declared locals
  // instantiate, the 50,001st refuses — now refuses at COMPILE time under
  // the named frame-budget diagnostics: the width law E0220 fires at the
  // offending literal, with the span and the heap cures (E0400, the
  // lowering's function frame budget, refuses what several lawful arrays
  // sum to). The shape is the engineBudgetTwin above; see its note for why
  // the boundary sits there now.
  it("run: a source past the frame budget is a named compile-time refusal (E0220), not an engine death", () =>
    inScratch((dir) => {
      const file = join(dir, "over.rho");
      writeFileSync(file, engineBudgetTwin());
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error\[E0220\]/);
      assert.match(result.stderr, /at most 8192 laid-out elements/);
      assert.doesNotMatch(result.stderr, /node:internal/);
    }));

  // `rho build` refuses the same shape before anything lands — the named
  // compile-time refusal, exit 1, nothing written. A program inside the
  // budgets builds exactly as before.
  it("build: a program past the frame budget refuses at compile time with nothing written; a normal build is unchanged", () =>
    inScratch((dir) => {
      const file = join(dir, "over.rho");
      writeFileSync(file, engineBudgetTwin());
      const out = join(dir, "over.wasm");
      const refused = rho("build", file, "-o", out);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /error\[E0220\]/);
      assert.match(refused.stderr, /at most 8192 laid-out elements/);
      assert.equal(existsSync(out), false, "no artifact lands from a refused compile");

      const okFile = join(dir, "ok.rho");
      writeFileSync(okFile, OK_MAIN);
      const okOut = join(dir, "ok.wasm");
      const built = rho("build", okFile, "-o", okOut);
      assert.equal(built.status, 0, built.stderr);
      assert.match(built.stdout, /^wrote /);
      assert.equal(existsSync(okOut), true);
    }));
});


describe("the flip's removed surface (the optimizer's engine configuration)", () => {
  it("no CLI flag names the pipeline: --opt-pipeline refuses as unknown, and --help never mentions it", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "main.rho"), OK_MAIN);
      const refused = rho("build", join(dir, "main.rho"), "-o", join(dir, "out.wasm"), "--opt-pipeline", "oir");
      assert.equal(refused.status, 2, refused.stderr);
      assert.match(refused.stderr, /unknown flag '--opt-pipeline'/);
      // The error must quote the offending flag (it does) but offer no
      // pipeline switch among the accepted ones.
      const accepted = refused.stderr.split("\n").find((line) => line.includes("accepted flags:")) ?? "";
      assert.doesNotMatch(accepted, /pipeline/i, "the accepted flags never name an engine switch");
      const help = rho("--help");
      assert.equal(help.status, 0);
      assert.doesNotMatch(help.stdout, /pipeline/i, "the help text never names an engine switch");
    }));

  it("a rho.toml spelling the removed key refuses naming it (the manifest's own key law)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "main.rho"), OK_MAIN);
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "probe"\nentry = "main.rho"\n\n[build]\noptPipeline = "oir"\n',
      );
      const refused = rhoIn(dir, "build");
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /unknown '\[build\]' key 'optPipeline'/);
      assert.doesNotMatch(refused.stderr, /pipeline engine|oir/);
    }));
});

describe("round five: the pool, transcripts, features and reporter-channel refusals", () => {
  // The threads pool's size flag validates before anything compiles: the
  // value law names the range, and the boundary spellings the parser
  // refuses are the ones no integer parse accepts.
  it("--workers refuses a non-integer and a value outside 1..64, naming the range", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      assert.equal(
        rho("run", "--workers", "abc", file).stderr,
        "error: --workers expects an integer in 1..64, found 'abc'\n",
      );
      assert.equal(
        rho("run", "--workers", "0", file).stderr,
        "error: --workers expects an integer in 1..64, found '0'\n",
      );
      assert.equal(
        rho("run", "--workers", "65", file).stderr,
        "error: --workers expects an integer in 1..64, found '65'\n",
      );
      assert.equal(
        rho("run", "--workers", "1.5", file).stderr,
        "error: --workers expects an integer in 1..64, found '1.5'\n",
      );
    }));

  it("--workers beside --wasmtime refuses: the pool runs on this process's worker threads", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const refused = rho("run", "--wasmtime", "--workers", "2", file);
      assert.equal(refused.status, 2);
      assert.equal(
        refused.stderr,
        "error: --workers runs the pool on this process's worker threads — --wasmtime runs the module externally and cannot provide them (a plain wasmtime refuses a shared memory besides; see docs/engine-matrix.md's threads row)\n",
      );
    }));

  it("--workers on a module built without the threads tier is the named run failure, exit 1", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const run = rho("run", "--workers", "1", file);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /^error: module '.*ok\.rho' was built without the threads feature/);
      assert.match(run.stderr, /\[build\]\.features list includes "threads"/);
      // The value check above keeps its 2: a bad spelling is the
      // invocation's fault, this one the build shape's.
      assert.equal(rho("run", "--workers", "abc", file).status, 2);
    }));

  it("--midi-transcripts beside --wasmtime refuses like every other transcript family", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const refused = rho("run", "--wasmtime", "--midi-transcripts", join(dir, "t"), file);
      assert.equal(refused.status, 2);
      assert.equal(
        refused.stderr,
        "error: --midi-transcripts applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions\n",
      );
    }));

  it("--features refuses an empty name and a repeated name in the flag's own list", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      // The spelling law fires before the manifest's table is read: the
      // list's shape is the invocation's fault even above a manifest with
      // no [features] at all.
      assert.equal(
        rho("run", "--features", "a,,b", file).stderr,
        "error: --features expects a comma-separated name list, found an empty name in 'a,,b'\n",
      );
      assert.equal(
        rho("run", "--features", "a,a", file).stderr,
        "error: --features names 'a' twice — one spelling per feature\n",
      );
      assert.equal(rho("run", "--features", "a,,b", file).status, 2);
      assert.equal(rho("run", "--features", "a,a", file).status, 2);
    }));

  it("rho test --lcov - beside a machine reporter refuses: one channel, one document", () =>
    inScratch((dir) => {
      // The trace needs the coverage build, so --coverage rides beside it;
      // without it the pairing refusal names that first.
      const paired = rhoIn(dir, "test", "--lcov", "-", "--reporter", "json");
      assert.equal(paired.status, 2);
      assert.equal(
        paired.stderr,
        "error: --lcov writes the coverage counters' LCOV tracefile — pass --coverage beside it\n",
      );
      const refused = rhoIn(dir, "test", "--lcov", "-", "--reporter", "json", "--coverage");
      assert.equal(refused.status, 2);
      assert.equal(
        refused.stderr,
        "error: --lcov - writes the LCOV tracefile on stdout — a --reporter document owns the same channel; name an --lcov <file> instead\n",
      );
    }));

  it("RHO_DEBUG_LOAD=1 traces the resolved scopes on stderr without changing the verdict", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.test.rho");
      writeFileSync(file, OK_MAIN);
      const quiet = rhoIn(dir, "test", "ok.test.rho");
      assert.equal(quiet.status, 0, quiet.stderr);
      assert.equal(quiet.stderr, "", "the default run prints nothing on stderr");
      const traced = spawnSync(process.execPath, [CLI, "test", "ok.test.rho"], {
        encoding: "utf8",
        cwd: dir,
        env: { ...process.env, RHO_DEBUG_LOAD: "1" },
      });
      assert.equal(traced.status, 0, traced.stderr);
      const line = (traced.stderr ?? "").split("\n").find((l) => l.startsWith("[scopes] "));
      assert.ok(line !== undefined, `the [scopes] line prints, got: ${traced.stderr}`);
      const scopes = JSON.parse(line.slice("[scopes] ".length));
      assert.ok(Array.isArray(scopes) && scopes.length === 1, "the single file resolves one scope");
      // The scope dir is the file directory's real absolute path (on macOS
      // the tmp prefix resolves through /var's /private/var symlink).
      assert.equal(scopes[0].dir, realpathSync(dir), "the scope names the file's directory");
      assert.deepEqual(scopes[0].dependencies, [], "a plain file carries no dependencies");
    }));
});
