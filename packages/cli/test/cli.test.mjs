/**
 * Black-box tests of the `rho` command line: each run starts the built CLI as
 * a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { declareStdDependency } from "./std-fixture.mjs";
import { VERSION, instantiateRho } from "@play-rho/compiler";
import { calibrationReading, SATURATION_LOADAVG_PER_CORE } from "@play-rho/compiler/calibration";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const BENCH_KERNELS = fileURLToPath(new URL("../../../lab/kernels/bench/", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI with an environment override (e.g. a private TMPDIR). */
function rhoWithEnv(env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI with bytes piped to its stdin. */
function rhoWithStdin(input, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI from inside `dir`, so `rho test` discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-cli-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

describe("rho CLI", () => {
  it("prints its version and usage", () => {
    assert.equal(rho("--version").stdout, `rho ${VERSION}\n`);
    const help = rho("--help");
    assert.equal(help.status, 0);
    for (const command of ["rho build", "rho check", "rho run", "rho test", "rho fmt"]) {
      assert.ok(help.stdout.includes(command), `usage should list '${command}'`);
    }
    // The pages carry the behavior laws, one command per page.
    assert.match(rho("help", "run").stdout, /stdin streams to the program as readLine\(\) pulls it/);
    assert.match(rho("help", "build").stdout, /--diagnostics json.*on failure print the diagnostics as a JSON array on stdout/);
    assert.match(
      rho("help", "test").stdout,
      /default: every \*\.test\.rho under the working directory \(the enclosing project when inside one\)/,
    );
    assert.match(rho("help", "fmt").stdout, /default: every \*\.rho under the working directory/);
    assert.match(rho("help", "fmt").stdout, /A file whose comments the formatter cannot place is left unchanged/);
    assert.match(rho("help", "fmt").stdout, /1 a file would change \(--check, --diff\) or its comments cannot be placed/);
    for (const c of ["build", "check", "run", "test", "fmt"]) {
      assert.match(rho("help", c).stdout, /^Exit status: /m, `rho help ${c} states its exit status`);
    }
  });

  it("rejects an unknown command, a missing file argument and a missing file", () => {
    const unknown = rho("frobnicate");
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown command 'frobnicate'/);

    // No manifest in the scratch directory: the project does not resolve —
    // a usage refusal under the exit-code law.
    assert.equal(rho("check").status, 2);
    assert.equal(rho("build").status, 2);
    assert.equal(rho("run").status, 2);

    const missing = rho("check", join(tmpdir(), "rho-does-not-exist.rho"));
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /does not exist/);
  });

  it("rejects unknown flags on every command, naming what it accepts", () =>
    inScratch((dir) => {
      const file = join(dir, "small.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }\n");

      // The shape of the old defect: `rho build x.rho --out y.wasm` once
      // wrote out.wasm as if no flag had been given.
      const out = join(dir, "out.wasm");
      const build = rho("build", file, "--out", out);
      assert.equal(build.status, 2);
      assert.match(build.stderr, /error: unknown flag '--out' for 'rho build'/);
      assert.match(build.stderr, /accepted flags: -o <out\.wasm>/);
      assert.equal(existsSync(out), false, "nothing should be written");

      const check = rho("check", file, "--strict");
      assert.equal(check.status, 2);
      assert.match(check.stderr, /error: unknown flag '--strict' for 'rho check'/);

      const run = rho("run", file, "--jit");
      assert.equal(run.status, 2);
      assert.match(run.stderr, /error: unknown flag '--jit' for 'rho run'/);
      assert.match(run.stderr, /accepted flags: --wasmtime/);

      const fmt = rho("fmt", file, "--in-place");
      assert.equal(fmt.status, 2);
      assert.match(fmt.stderr, /error: unknown flag '--in-place' for 'rho fmt'/);
      assert.match(fmt.stderr, /accepted flags: --check/);

      const test = rho("test", file, "--parallel");
      assert.equal(test.status, 2);
      assert.match(test.stderr, /error: unknown flag '--parallel' for 'rho test'/);
      assert.match(test.stderr, /accepted flags: --wasmtime, --list/);
    }));

  it("rejects '-o' without a value and more than one input file", () =>
    inScratch((dir) => {
      const file = join(dir, "small.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }\n");
      const other = join(dir, "other.rho");
      writeFileSync(other, "fn main() -> i32 { 1 }\n");

      const noValue = rho("build", file, "-o");
      assert.equal(noValue.status, 2);
      assert.match(noValue.stderr, /error: flag '-o' needs a value/);

      const twoChecked = rho("check", file, other);
      assert.equal(twoChecked.status, 2);
      assert.ok(
        twoChecked.stderr.includes(`error: unexpected argument '${other}'`),
        twoChecked.stderr,
      );

      const twoBuilt = rho("build", file, other);
      assert.equal(twoBuilt.status, 2);
      assert.match(twoBuilt.stderr, /error: unexpected argument/);
    }));

  it("check: accepts the examples and prints '<file>: ok'", () => {
    // The command the website's "Get started" section shows: the file
    // spells the way the caller wrote it, and the label answers in kind.
    // The relative spelling is the point — the run happens at the
    // repository root, where the examples live.
    const proc = spawnSync(process.execPath, [CLI, "check", join("examples", "result.rho")], {
      encoding: "utf8",
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    });
    assert.equal(proc.status, 0);
    assert.equal(proc.stdout, "examples/result.rho: ok\n");
  });

  it("check: reports every type error once, with line, source and caret", () =>
    inScratch((dir) => {
      const file = join(dir, "broken.rho");
      writeFileSync(
        file,
        'fn main() -> i32 {\n  let x: i32 = "text";\n  let y: bool = 1;\n  x\n}\n',
      );
      const result = rho("check", file);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /(?:^|\/)broken\.rho:2:16: error\[E0208\]: initializing 'x': expected 'i32', found 'string'$/m);
      assert.match(result.stderr, /(?:^|\/)broken\.rho:3:17: error\[E0208\]: initializing 'y': expected 'bool', found 'i32'$/m);
      assert.match(result.stderr, /\n2 \| {3}let x: i32 = "text";\n  \| {16}\^{6}\n/);
    }));

  it("check: prints naming warnings but still exits 0", () =>
    inScratch((dir) => {
      const file = join(dir, "snake.rho");
      writeFileSync(
        file,
        'fn text_sub(s: string) -> i32 {\n  return s.len();\n}\nfn main() -> i32 {\n  return text_sub("ab");\n}\n',
      );
      const result = rho("check", file);
      assert.equal(result.status, 0, "a naming warning is a warning, never an error");
      assert.equal(result.stdout, `${file}: ok\n`);
      assert.match(result.stderr, /warning\[W0002\]: 'text_sub' carries an underscore/);
      assert.match(result.stderr, /spec\/style\.md's naming laws/);
    }));

  it("build: writes a module that runs, to the requested path", () =>
    inScratch(async (dir) => {
      const out = join(dir, "nested", "fib.wasm");
      const result = rho("build", join(EXAMPLES, "fibonacci.rho"), "-o", out);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /wrote .*fib\.wasm \(\d+ bytes\)\n$/);

      const instance = await instantiateRho(readFileSync(out));
      assert.equal(instance.exports.main(), undefined, "the unit main answers nothing");
      assert.equal(instance.exports.__rho_live_objects(), 0);
    }));

  it("build: fails without writing when the program does not compile", () =>
    inScratch((dir) => {
      const file = join(dir, "bad.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  "no"\n}\n');
      const out = join(dir, "out.wasm");
      const result = rho("build", file, "-o", out);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error\[E0208\]: function body: expected 'i32', found 'string'/);
      assert.equal(existsSync(out), false, "no module should be written");
    }));

  it("build: reports an unwritable output path as one clean error", () =>
    inScratch((dir) => {
      const out = join(dir, "already-a-directory");
      mkdirSync(out);
      const result = rho("build", join(EXAMPLES, "fibonacci.rho"), "-o", out);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^error: failed to write '.*already-a-directory': /);
      assert.equal(result.stderr.split("\n").length, 2, "one message, no stack trace");
    }));

  it("run: prints what the program writes and relays main's return as the status", () => {
    // The other command the website shows. The showcase's fibonacci is the
    // modern unit main: it prints its line and exits 0. A status main's
    // return rides out as the exit status like process.exit semantics
    // (0..255), matching an i32 result.
    const result = rho("run", join(EXAMPLES, "fibonacci.rho"));
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "fib(10) = 55\n");
    assert.equal(rho("run", join(BENCH_KERNELS, "sum-loop.rho")).stdout, "500000500000\n");
  });

  it("run: prints what the program writes, stdout and stderr apart", () =>
    inScratch((dir) => {
      const file = join(dir, "hello.rho");
      writeFileSync(
        file,
        'fn main() -> i32 {\n  println("hello");\n  println(3.5);\n  println(-0.0);\n  eprintln("to stderr");\n  0\n}\n',
      );
      const result = rho("run", file);
      assert.equal(result.status, 0);
      // The program has printed; its return value stays quiet.
      assert.equal(result.stdout, "hello\n3.5\n-0.0\n");
      assert.equal(result.stderr, "to stderr\n");
    }));

  it("run: prints a main() return value when the program writes nothing", () =>
    inScratch((dir) => {
      const file = join(dir, "quiet.rho");
      writeFileSync(file, "fn main() -> i32 {\n  7\n}\n");
      const result = rho("run", file);
      assert.equal(result.status, 7);
      assert.equal(result.stdout, "7\n");
    }));

  it("run: a unit main exits 0, a negative or large i32 wraps to 0..255", () =>
    inScratch((dir) => {
      const unit = join(dir, "unit.rho");
      writeFileSync(unit, "fn main() {\n  println(\"side effect\");\n}\n");
      assert.equal(rho("run", unit).status, 0);

      const negative = join(dir, "negative.rho");
      writeFileSync(negative, "fn main() -> i32 {\n  -1\n}\n");
      assert.equal(rho("run", negative).status, 255);

      const large = join(dir, "large.rho");
      writeFileSync(large, "fn main() -> i32 {\n  300\n}\n");
      assert.equal(rho("run", large).status, 44);
    }));

  it("run: an i64 main's return is the exit status too, wrapped to 0..255", () =>
    inScratch((dir) => {
      const wide = join(dir, "wide.rho");
      writeFileSync(wide, "fn main() -> i64 {\n  300\n}\n");
      const result = rho("run", wide);
      assert.equal(result.status, 44);
      assert.equal(result.stdout, "300\n");

      const huge = join(dir, "huge.rho");
      writeFileSync(huge, "fn main() -> i64 {\n  4294967340\n}\n"); // 2^32 + 44
      assert.equal(rho("run", huge).status, 44);
    }));

  it("run: pipes stdin to readLine(), which the program echoes and measures", () =>
    inScratch((dir) => {
      const file = join(dir, "echo.rho");
      writeFileSync(
        file,
        'fn main() -> i32 {\n  let line = match readLine() { Some(l) => l, None => "" };\n  print(line);\n  print("\\n");\n  line.len()\n}\n',
      );
      const result = rhoWithStdin("hello rho\n", "run", file);
      assert.equal(result.status, 9, `stdout: ${JSON.stringify(result.stdout)} stderr: ${result.stderr}`);
      assert.equal(result.stdout, "hello rho\n");

      // A second call sees only the first line of the same pipe.
      const firstOnly = rhoWithStdin("first line\nsecond line\n", "run", file);
      assert.equal(firstOnly.status, 10);
      assert.equal(firstOnly.stdout, "first line\n");

      // CRLF endings are stripped, and empty stdin reads as an empty string.
      const crlf = rhoWithStdin("crlf line\r\n", "run", file);
      assert.equal(crlf.status, 9);
      assert.equal(crlf.stdout, "crlf line\n");

      const empty = rhoWithStdin("", "run", file);
      assert.equal(empty.status, 0);
      assert.equal(empty.stdout, "\n");
    }));

  it("run: stdin laws — one 200KB line, binary garbage, and empty stdin", () =>
    inScratch((dir) => {
      const file = join(dir, "echolen.rho");
      writeFileSync(file, "fn main() -> i32 {\n  let line = match readLine() { Some(l) => l, None => \"\" };\n  println(line.len());\n  0\n}\n");

      // A single 200,000-byte line is served across four 64 KiB stdin chunk
      // refills before the newline; readLine must hand back the whole line.
      const big = spawnSync(process.execPath, [CLI, "run", file], {
        encoding: "utf8",
        input: Buffer.concat([Buffer.alloc(200000, 0x78), Buffer.from("\n")]),
      });
      assert.equal(big.status, 0, `stderr: ${big.stderr}`);
      assert.equal(big.stdout, "200000\n");

      // NUL and invalid UTF-8 bytes reach the program unchanged (no crash, no
      // replacement characters): a 9-byte garbage line measures as length 9.
      const garbage = spawnSync(process.execPath, [CLI, "run", file], {
        encoding: "utf8",
        input: Buffer.from([0x00, 0xc0, 0xc1, 0xf5, 0xff, 0x80, 0xed, 0xa0, 0x80, 0x0a]),
      });
      assert.equal(garbage.status, 0, `stderr: ${garbage.stderr}`);
      assert.equal(garbage.stdout, "9\n");

      // Empty stdin gives readLine() the empty string, length 0.
      const empty = spawnSync(process.execPath, [CLI, "run", file], { encoding: "utf8", input: "" });
      assert.equal(empty.status, 0, `stderr: ${empty.stderr}`);
      assert.equal(empty.stdout, "0\n");
    }));

  it("run: stdin whose final line carries no trailing newline still delivers that line, then None", () =>
    inScratch((dir) => {
      // Each read names what it got: a Some's own line or the None sentinel
      // — the sentinel is what lets this pin tell None apart from Some(""),
      // which the `None => ""` echo spelling above cannot.
      const file = join(dir, "partial.rho");
      writeFileSync(
        file,
        [
          "fn main() -> i32 {",
          "  let a = match readLine() { Some(l) => l, None => \"<none>\" };",
          "  let b = match readLine() { Some(l) => l, None => \"<none>\" };",
          "  let c = match readLine() { Some(l) => l, None => \"<none>\" };",
          "  println(\"1 len=${a.len()} [${a}]\");",
          "  println(\"2 len=${b.len()} [${b}]\");",
          "  println(\"3 len=${c.len()} [${c}]\");",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      // The law: "alpha\nbeta" without the trailing newline serves the
      // complete line, then the partial one (no newline to strip), then
      // None exactly at end-of-file — the partial line is never lost and
      // never confused with the end.
      const partial = rhoWithStdin("alpha\nbeta", "run", file);
      assert.equal(partial.status, 0, `stderr: ${partial.stderr}`);
      assert.equal(partial.stdout, "1 len=5 [alpha]\n2 len=4 [beta]\n3 len=6 [<none>]\n");

      // Truly empty input is the end from the first read: None every time,
      // never Some("") — an empty line arrives as Some("") only when a
      // lone newline was actually read.
      const none = rhoWithStdin("", "run", file);
      assert.equal(none.status, 0, `stderr: ${none.stderr}`);
      assert.equal(none.stdout, "1 len=6 [<none>]\n2 len=6 [<none>]\n3 len=6 [<none>]\n");

      // A lone newline is an empty Some line, distinct from the end.
      const blank = rhoWithStdin("\n", "run", file);
      assert.equal(blank.status, 0, `stderr: ${blank.stderr}`);
      assert.equal(blank.stdout, "1 len=0 []\n2 len=6 [<none>]\n3 len=6 [<none>]\n");
    }));

  it("run --wasmtime: reads piped stdin the same way", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      const file = join(dir, "echo.rho");
      writeFileSync(
        file,
        'fn main() -> i32 {\n  let line = match readLine() { Some(l) => l, None => "" };\n  print(line);\n  print("\\n");\n  0\n}\n',
      );
      const result = rhoWithStdin("wasmtime was fed this line\n", "run", file, "--wasmtime");
      assert.equal(result.status, 0);
      assert.match(result.stdout, /wasmtime was fed this line\n/);
    }));

  it("run --wasmtime: a final line without its newline is served, then None (the parity twin)", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      const file = join(dir, "partial.rho");
      writeFileSync(
        file,
        [
          "fn main() -> i32 {",
          "  let a = match readLine() { Some(l) => l, None => \"<none>\" };",
          "  let b = match readLine() { Some(l) => l, None => \"<none>\" };",
          "  let c = match readLine() { Some(l) => l, None => \"<none>\" };",
          "  println(\"1 len=${a.len()} [${a}]\");",
          "  println(\"2 len=${b.len()} [${b}]\");",
          "  println(\"3 len=${c.len()} [${c}]\");",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      // The same no-trailing-newline law under the external engine: the
      // partial line rides real WASI fd_read refills there, and the answers
      // must match the bundled runtime's byte for byte.
      const result = rhoWithStdin("alpha\nbeta", "run", file, "--wasmtime");
      assert.equal(result.status, 0, `stderr: ${result.stderr}`);
      assert.equal(result.stdout, "1 len=5 [alpha]\n2 len=4 [beta]\n3 len=6 [<none>]\n");
    }));

  it("run --wasmtime: prints what the program writes", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      const file = join(dir, "hello.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  println("hello");\n  println(3.5);\n  0\n}\n');
      const result = rho("run", file, "--wasmtime");
      assert.equal(result.status, 0);
      assert.match(result.stdout, /hello\n/);
      assert.match(result.stdout, /3\.5\n/);
    }));

  it("run: reports a trap and exits non-zero", () =>
    inScratch((dir) => {
      const file = join(dir, "zero.rho");
      writeFileSync(file, "fn main() -> i32 {\n  let zero = 0;\n  7 / zero\n}\n");
      const result = rho("run", file);
      assert.notEqual(result.status, 0);
      // The division check fills the record before the engine's own
      // "divide by zero" trap can fire, so the message names the divisor and
      // the failing division's file:line:col.
      assert.equal(result.stderr, `error: integer division fault (divisor 0) at ${file}:3:3\n`);
    }));

  it("run: a MIN / -1 overflow reports the divisor -1 at the division site", () =>
    inScratch((dir) => {
      const file = join(dir, "min1.rho");
      writeFileSync(file, "fn main() -> i32 {\n  let m = -2147483647 - 1;\n  let d = 0 - 1;\n  m / d\n}\n");
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, `error: integer division fault (divisor -1) at ${file}:4:3\n`);
    }));

  it("run: a failed assertion reports the message from the string pool", () =>
    inScratch((dir) => {
      const file = join(dir, "assert.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  let x = 5;\n  assert(x > 10, "x must be greater than 10");\n  0\n}\n');
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        `error: assertion failed: x must be greater than 10 at ${file}:3:3\n`,
      );
    }));

  it("run: unreachable reports its message like an assertion", () =>
    inScratch((dir) => {
      const file = join(dir, "una.rho");
      writeFileSync(file, 'fn must(n: i32) -> i32 {\n  if n == 1 { 10 } else { unreachable("n is always 1") }\n}\nfn main() -> i32 {\n  must(2)\n}\n');
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, `error: assertion failed: n is always 1 at ${file}:2:27\n`);
    }));

  it("run: runaway recursion traps at the stack budget with the function's location", () =>
    inScratch((dir) => {
      const file = join(dir, "deep.rho");
      writeFileSync(file, "fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n");
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        new RegExp(`^error: stack budget exceeded \\(used \\d+ of 524288 bytes\\) at ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:1:4\\n$`),
      );
    }));

  it("run: --stack-budget is honored, 0 disables the check, and a bad value is a clean error", () =>
    inScratch((dir) => {
      // A based recursion 101 frames deep: a 16 KiB budget cannot hold it,
      // a 1 MiB one fits it with room to spare.
      const file = join(dir, "deep.rho");
      writeFileSync(file, "fn spin(n: i32) -> i32 {\n  if n <= 0 { 0 } else { 1 + spin(n - 1) }\n}\nfn main() -> i32 {\n  spin(100);\n  0\n}\n");
      const limited = rho("run", file, "--stack-budget", "16384");
      assert.equal(limited.status, 1);
      assert.match(limited.stderr, /^error: stack budget exceeded \(used \d+ of 16384 bytes\) at .*deep\.rho:1:4\n$/);
      const fits = rho("run", file, "--stack-budget", "1048576");
      assert.equal(fits.status, 0, `spin(100) fits a 1 MiB budget: ${fits.stderr}`);
      // 0 disables the check entirely: the runaway form runs until the
      // engine's own stack gives out, with no rho record.
      const wild = join(dir, "wild.rho");
      writeFileSync(wild, "fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n");
      const off = rho("run", wild, "--stack-budget", "0");
      assert.equal(off.status, 1);
      assert.match(off.stderr, /Maximum call stack size exceeded/);
      assert.doesNotMatch(off.stderr, /stack budget exceeded/);
      // A bad value is a clean error.
      const bad = rho("run", file, "--stack-budget", "x");
      assert.equal(bad.status, 2);
      assert.match(bad.stderr, /--stack-budget must be an integer/);
    }));

  it("test: a trapping division is a failed test carrying the record's message", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "div.test.rho"),
        "fn main() -> i32 {\n  let zero = 0;\n  7 / zero\n}\n",
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ div\.test\.rho — integer division fault \(divisor 0\) at div\.test\.rho:3:3\n/);
      assert.match(result.stdout, /0 passed, 1 failed\n$/);
    }));

  it("run: an out-of-bounds access reports index, length and file:line:col", () =>
    inScratch((dir) => {
      const file = join(dir, "oob.rho");
      writeFileSync(file, "fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  a.push(3);\n  return a.get(12);\n}\n");
      const result = rho("run", file);
      assert.equal(result.status, 1);
      // The record's offset resolves against the compiled source: line 6,
      // column 10, the failing `a.get(12)` expression itself.
      assert.equal(result.stderr, `error: index 12 out of bounds (length 3) at ${file}:6:10\n`);
      // A negative index reports the negative value the program computed.
      const neg = join(dir, "neg.rho");
      writeFileSync(neg, "fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  let i = 0 - 1;\n  return a.get(i);\n}\n");
      const negResult = rho("run", neg);
      assert.equal(negResult.status, 1);
      assert.equal(negResult.stderr, `error: index -1 out of bounds (length 1) at ${neg}:5:10\n`);
    }));

  it("run: an out-of-bounds access inside an imported file is reported against that file", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "lib.rho"), "pub fn boom() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.get(9)\n}\n");
      const main = join(dir, "main.rho");
      writeFileSync(main, 'import "lib";\n\nfn main() -> i32 {\n  lib.boom()\n}\n');
      const result = rho("run", main);
      assert.equal(result.status, 1);
      // The imported file's label is its resolved path, the same way compile
      // diagnostics in imports are addressed.
      assert.equal(result.stderr, `error: index 9 out of bounds (length 1) at ${join(dir, "lib.rho")}:4:3\n`);
    }));

  it("test: a trapping access is a failed test carrying the record's message", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "oob.test.rho"),
        'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.get(2)\n}\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ oob\.test\.rho — index 2 out of bounds \(length 1\) at oob\.test\.rho:4:3\n/);
      assert.match(result.stdout, /0 passed, 1 failed\n$/);
    }));

  it("run --wasmtime: exits with main()'s status like the Node.js path, with no experimental warning", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      const large = join(dir, "large.rho");
      writeFileSync(large, "fn main() -> i32 {\n  300\n}\n");
      const result = rho("run", large, "--wasmtime");
      assert.equal(result.status, 44, `stderr: ${result.stderr}`);
      assert.doesNotMatch(result.stderr, /experimental/i);

      const unit = join(dir, "unit.rho");
      writeFileSync(unit, "fn main() {\n  println(\"side effect\");\n}\n");
      assert.equal(rho("run", unit, "--wasmtime").status, 0);
    }));

  it("run: a Result main's Ok relays the payload exactly like the value main", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, "fn main() -> Result[i64, string] {\n  if 2 > 1 { Ok(7) } else { Err(\"bad\") }\n}\n");
      const result = rho("run", file);
      // The spec's Ok arm: "exactly what a `v`-typed main would have done —
      // a quiet run echoes `v` on stdout and an integer `v` is the exit
      // status truncated to the low byte". The i64 value echoes; the status
      // is its low byte.
      assert.equal(result.status, 7, `stderr: ${result.stderr}`);
      assert.equal(result.stdout, "7\n");
      assert.equal(result.stderr, "");
    }));

  it("run: a Result main's Err prints the module's one line and exits 1", () =>
    inScratch((dir) => {
      const file = join(dir, "err.rho");
      writeFileSync(
        file,
        'fn work(n: i64) -> Result[i64, string] {\n  if n > 0 { Ok(n) } else { Err("n must be positive") }\n}\nfn main() -> Result[i64, string] {\n  work(-5)?;\n  Ok(0)\n}\n',
      );
      const result = rho("run", file);
      // The host adds nothing: the module printed the pointed line itself
      // (stderr, stdout untouched), and the host exits 1.
      assert.equal(result.status, 1, `stdout: ${result.stdout}`);
      assert.equal(result.stderr, `error: n must be positive at ${file}:5:3\n`);
      assert.equal(result.stdout, "");
    }));

  it("run: a Result main's Err renders the enum payload the way print renders it", () =>
    inScratch((dir) => {
      // One law, one shape per file: the Err line shows the payload's VALUE,
      // not just the variant — each rendering exactly what `print` gives the
      // same value (the Show source shape for an enum), each exit 1.
      const cases = [
        // A string payload renders raw, like println: the error message reads
        // as text, not as a quoted literal.
        ['str.rho', 'enum IoErr { Lost(string) }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.Lost("gone"))\n}\n', 'error: Lost("gone") at ', "3:3"],
        // A scalar payload renders through its formatter.
        ["scalar.rho", "enum IoErr { Code(i32) }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.Code(3))\n}\n", "error: Code(3) at ", "3:3"],
        // A multi-payload variant renders in the Show source shape.
        ["multi.rho", 'enum IoErr { Bad(i32, string) }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.Bad(3, "x"))\n}\n', 'error: Bad(3, "x") at ', "3:3"],
        // A payloadless variant keeps the bare variant name.
        ["none.rho", "enum IoErr { Lost }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.Lost)\n}\n", "error: Lost at ", "3:3"],
        // A struct payload rides the default printer recursively.
        ["struct.rho", "struct P { x: i32 }\nenum IoErr { Wrap(P) }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.Wrap(P { x: 1 }))\n}\n", "error: Wrap(P { x: 1 }) at ", "4:3"],
        // A user impl Show for the error enum replaces the default, exactly
        // as it would at a print site.
        ["userimpl.rho", 'enum IoErr { Lost }\nimpl Show for IoErr {\n  fn show(self) -> string {\n    "io refused"\n  }\n}\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr.Lost)\n}\n', "error: io refused at ", "8:3"],
        // A printable-scalar error type keeps its plain print rendering.
        ["i32err.rho", "fn main() -> Result[i32, i32] {\n  Err(42)\n}\n", "error: 42 at ", "2:3"],
      ];
      for (const [name, source, line, site] of cases) {
        const file = join(dir, name);
        writeFileSync(file, source);
        const result = rho("run", file);
        assert.equal(result.status, 1, `${name}: stdout ${result.stdout}`);
        assert.equal(result.stdout, "", `${name}: the run stays quiet on stdout`);
        assert.match(result.stderr, new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*${name}:${site}\\n$`), `${name}: ${result.stderr}`);
      }
    }));

  it("run --wasmtime: a Result Ok relays the status, a Result Err fails nonzero", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      const ok = join(dir, "ok.rho");
      writeFileSync(ok, "fn main() -> Result[i64, string] {\n  Ok(7)\n}\n");
      const okResult = rho("run", ok, "--wasmtime");
      // wasmtime runs the module as a WASI command through `_start`: the
      // Ok value rides proc_exit, nothing prints.
      assert.equal(okResult.status, 7, `stderr: ${okResult.stderr}`);
      assert.equal(okResult.stdout, "");

      const err = join(dir, "err.rho");
      writeFileSync(err, "fn main() -> Result[unit, string] {\n  Err(\"no input\")\n}\n");
      const errResult = rho("run", err, "--wasmtime");
      // The spec's Err arm under wasmtime: "through wasmtime the trap
      // reports nonzero as well". The module's own stderr line survives
      // wasmtime's fd_write wiring (the file names the path rho compiled);
      // the crash report is wasmtime's.
      assert.notEqual(errResult.status, 0, "the Err must end the run with a failure status");
      assert.match(errResult.stderr, /^error: no input at .*err\.rho:2:3$/m);
      assert.match(errResult.stderr, /wasm trap/, "wasmtime's own crash report follows");
    }));

  it("run --wasmtime: runs the same module through wasmtime and leaves no temporary file", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () => {
    // The leftover check runs in a PRIVATE tmpdir handed to the child through
    // TMPDIR (os.tmpdir() honors it): the shared system tmpdir is raced by
    // every concurrent `rho run --wasmtime` user — this file's neighbors and
    // engine-shims.test.mjs's fake wasmtime shims run in parallel under
    // node --test; their transient `rho-run-*` modules must not land in
    // this snapshot (it would fail spuriously). A per-test directory sees only
    // this run.
    const basket = mkdtempSync(join(tmpdir(), "rho-cli-basket-"));
    try {
      const scratchDirs = () =>
        readdirSync(basket).filter((name) => name.startsWith("rho-run-")).sort();
      const before = scratchDirs();
      const result = rhoWithEnv({ TMPDIR: basket }, "run", join(EXAMPLES, "fibonacci.rho"), "--wasmtime");
      // The status is main()'s return — the showcase's fibonacci is the
      // modern unit main, so the run exits 0; wasmtime executes the module
      // as a WASI command through its generated `_start`, so the printed
      // line rides stdout and the exit status stays 0.
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "fib(10) = 55\n");
      assert.deepEqual(scratchDirs(), before, "the temporary module must be removed on every exit path");
    } finally {
      rmSync(basket, { recursive: true, force: true });
    }
  });

  it("run --wasmtime: a trap shows the engine's own report, with no located rho error line", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch((dir) => {
      // The deliberate limitation, pinned so a change is a decision: the
      // trap record sits in the module's linear memory, which `wasmtime
      // run` does not expose after a trap, so rho cannot print its
      // file:line:column `error:` here — the crash report is the engine's,
      // naming the wasm functions through the name section.
      const file = join(dir, "trap.rho");
      writeFileSync(file, "fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  a.get(5)\n}\n");
      const result = rho("run", file, "--wasmtime");
      assert.notEqual(result.status, 0, "the trap must end the run with a failure status");
      assert.match(result.stderr, /wasm trap/, "wasmtime's own crash report reaches the user");
      assert.match(result.stderr, /__rho_trap/, "the name section names the trapping runtime function");
      assert.doesNotMatch(result.stderr, /error: .*at .*:\d+:\d+/, "no located rho error line under wasmtime");
    }));

  it("fmt: reformats in place and keeps every comment", () =>
    inScratch((dir) => {
      const file = join(dir, "messy.rho");
      writeFileSync(
        file,
        "// file comment\nfn   twice(n:i32)->i32{ // doc\n  // body\n  let y=n*2; // double\n  y\n}\n",
      );
      const result = rho("fmt", file);
      assert.equal(result.status, 0);
      assert.match(result.stdout, /formatted .*messy\.rho\n$/);
      // A comment after `{` moves to its own line, inside the body it describes.
      assert.equal(
        readFileSync(file, "utf8"),
        "// file comment\nfn twice(n: i32) -> i32 {\n  // doc\n  // body\n  let y = n * 2; // double\n  y\n}\n",
      );
    }));

  it("fmt: a BOM'd CRLF file compiles and is normalized to BOM-less LF", () =>
    inScratch((dir) => {
      // Editors write the BOM and CRLF silently; `rho fmt` accepts the file
      // (the lexer strips a leading BOM) and rewrites it in canonical form.
      const file = join(dir, "bom.rho");
      writeFileSync(file, Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from("fn main() -> i32 {\r\n  0\r\n}\r\n", "utf8"),
      ]));
      const check = rho("fmt", file, "--check");
      assert.equal(check.status, 1, `stderr: ${check.stderr}`);
      assert.match(check.stderr, /not formatted/);

      const formatted = rho("fmt", file);
      assert.equal(formatted.status, 0, `stderr: ${formatted.stderr}`);
      const after = readFileSync(file, "utf8");
      assert.equal(after, "fn main() -> i32 {\n  0\n}\n", "BOM gone, LF endings, formatted");
      assert.equal(rho("fmt", file, "--check").status, 0);
      // And the rewritten file still runs.
      assert.equal(rho("run", file).status, 0);
    }));

  it("fmt --check: exits 1 for unformatted source, 0 for formatted source", () =>
    inScratch((dir) => {
      const file = join(dir, "check.rho");
      writeFileSync(file, "fn main()->i32{1}\n");
      const dirty = rho("fmt", file, "--check");
      assert.equal(dirty.status, 1);
      assert.match(dirty.stderr, /not formatted/);
      assert.equal(readFileSync(file, "utf8"), "fn main()->i32{1}\n", "--check must not write");

      assert.equal(rho("fmt", file).status, 0);
      assert.equal(rho("fmt", file, "--check").status, 0);
    }));

  it("fmt: leaves a file untouched, comment included, when a comment cannot be placed", () =>
    inScratch((dir) => {
      const file = join(dir, "interior.rho");
      const source = "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n";
      writeFileSync(file, source);
      // The file is never touched, and the run now fails with the naming
      // summary — a chained command must see that formatting did not happen.
      const result = rho("fmt", file);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /left unchanged, 1 comment\(s\)/);
      assert.equal(result.stdout, `could not format 1 file: ${file}\n`);
      assert.equal(readFileSync(file, "utf8"), source);
    }));

  it("fmt: accepts the examples as they are, so they stay canonical", () => {
    for (const example of ["fibonacci.rho", "collections.rho", "numbers.rho"]) {
      assert.equal(rho("fmt", join(EXAMPLES, example), "--check").status, 0, example);
    }
  });

  // A file nested far past the parser's nesting limit: the compiler reports
  // it as a normal compile error, never as a raw JS stack overflow.
  it("check: reports a too-deep file through the normal diagnostics path", () =>
    inScratch((dir) => {
      const file = join(dir, "deep.rho");
      const source = `fn main() -> i32 { ${"(".repeat(5000)}1${")".repeat(5000)} }\n`;
      writeFileSync(file, source);
      const result = rho("check", file);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /deep\.rho:1:\d+: error\[E0100\]: expression is nested too deeply/,
      );
      assert.ok(!result.stderr.includes("Maximum call stack"), result.stderr);
      assert.ok(result.stderr.split("\n").length < 10, "one clean diagnostic, no cascade");
    }));

  it("fmt --check: rejects a too-deep file through the normal diagnostics path", () =>
    inScratch((dir) => {
      const file = join(dir, "deep.rho");
      const source = `fn main() -> i32 { 0${"+1".repeat(5000)} }\n`;
      writeFileSync(file, source);
      const result = rho("fmt", file, "--check");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error\[E0100\]: expression is nested too deeply/);
      assert.ok(!result.stderr.includes("Maximum call stack"), result.stderr);
      // The file is left untouched.
      assert.equal(readFileSync(file, "utf8"), source);
    }));

  // ------------------------------------------------------------------
  // rho fmt over many files: discovery, --check, per-file failures.
  // ------------------------------------------------------------------

  /**
   * A *.rho tree exercising every discovery rule `rho fmt` shares with
   * `rho test`: three found files at three depths, and everything the search
   * must skip (each holding text that would fail the run if picked up).
   */
  function writeFormatTree(root) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "a.rho"), "fn a()->i32{1}\n");
    mkdirSync(join(root, "nested", "deep"), { recursive: true });
    writeFileSync(join(root, "nested", "b.rho"), "fn b()->i32{2}\n");
    writeFileSync(join(root, "nested", "deep", "c.rho"), "fn c()->i32{3}\n");
    for (const skipped of [
      join(root, "node_modules", "x.rho"),
      join(root, "build", "y.rho"),
      join(root, "dist", "y.rho"),
      join(root, ".hidden", "z.rho"),
      join(root, "nested", "notes.txt"),
    ]) {
      mkdirSync(dirname(skipped), { recursive: true });
      writeFileSync(skipped, "this is not rho source\n");
    }
  }

  it("fmt: formats several files in one run, with a summary line", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a.rho"), "fn a()->i32{1}\n");
      writeFileSync(join(dir, "b.rho"), "fn b() -> i32 {\n  2\n}\n");
      writeFileSync(join(dir, "c.rho"), "fn c()->i32{3}\n");
      const result = rhoIn(dir, "fmt", "a.rho", "b.rho", "c.rho");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        result.stdout,
        ["formatted a.rho", "formatted c.rho", "2 formatted, 1 already formatted", ""].join("\n"),
      );
      assert.equal(readFileSync(join(dir, "a.rho"), "utf8"), "fn a() -> i32 {\n  1\n}\n");
      assert.equal(readFileSync(join(dir, "b.rho"), "utf8"), "fn b() -> i32 {\n  2\n}\n");
    }));

  it("fmt: a directory argument is searched for *.rho like rho test searches it", () =>
    inScratch((dir) => {
      writeFormatTree(join(dir, "code"));
      const result = rhoIn(dir, "fmt", "code");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        result.stdout,
        [
          "formatted code/a.rho",
          "formatted code/nested/b.rho",
          "formatted code/nested/deep/c.rho",
          "3 formatted",
          "",
        ].join("\n"),
      );
      // What the search must skip stays untouched.
      assert.equal(
        readFileSync(join(dir, "code", "node_modules", "x.rho"), "utf8"),
        "this is not rho source\n",
      );
    }));

  it("fmt: with no paths the current directory is searched", () =>
    inScratch((dir) => {
      writeFormatTree(dir);
      const result = rhoIn(dir, "fmt");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        result.stdout,
        [
          "formatted a.rho",
          "formatted nested/b.rho",
          "formatted nested/deep/c.rho",
          "3 formatted",
          "",
        ].join("\n"),
      );
    }));

  it("fmt --check: verifies every file, names each offender, exits 1", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "ok.rho"), "fn ok() -> i32 {\n  1\n}\n");
      writeFileSync(join(dir, "dirty.rho"), "fn dirty()->i32{2}\n");
      writeFileSync(
        join(dir, "interior.rho"),
        "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n",
      );
      const result = rhoIn(dir, "fmt", "--check", ".");
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout,
        [
          "unformatted: dirty.rho",
          "unplaced comments: interior.rho",
          "1 formatted, 1 unformatted, 1 warning",
          "",
        ].join("\n"),
      );
      // --check never writes: the dirty file is still dirty.
      assert.equal(readFileSync(join(dir, "dirty.rho"), "utf8"), "fn dirty()->i32{2}\n");
    }));

  it("fmt --check: exits 0 when every file found is already formatted", () => {
    // The check CI would run over the showcased examples.
    const result = rho("fmt", "--check", EXAMPLES);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^\d+ formatted\n$/);
  });

  it("fmt: finding nothing says so and exits 1, a missing path is a clean error", () =>
    inScratch((dir) => {
      const empty = rhoIn(dir, "fmt");
      assert.equal(empty.status, 2);
      assert.match(empty.stderr, /error: no '\*\.rho' files found under the current directory/);

      mkdirSync(join(dir, "only-notes"));
      writeFileSync(join(dir, "only-notes", "notes.txt"), "not rho\n");
      const noRho = rhoIn(dir, "fmt", "only-notes");
      assert.equal(noRho.status, 2);
      assert.match(noRho.stderr, /error: no '\*\.rho' files found under/);

      const missing = rhoIn(dir, "fmt", "no-such.rho");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /error: 'no-such\.rho' does not exist/);
    }));

  it("fmt: a file that fails to parse is one failed file, not a dead run", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "good.rho"), "fn good()->i32{1}\n");
      writeFileSync(join(dir, "broken.rho"), "fn broken( {\n");
      const result = rhoIn(dir, "fmt", ".");
      assert.equal(result.status, 1);
      // The good file was still formatted, the broken one left and reported.
      assert.equal(result.stdout, ["formatted good.rho", "1 formatted, 1 failed", ""].join("\n"));
      assert.match(result.stderr, /broken\.rho:1:\d+: error\[E0100\]/);
      assert.equal(readFileSync(join(dir, "broken.rho"), "utf8"), "fn broken( {\n");
      assert.equal(readFileSync(join(dir, "good.rho"), "utf8"), "fn good() -> i32 {\n  1\n}\n");
    }));

  it("fmt: a file with an unplaced comment is skipped with a warning, never rewritten, and fails the run", () =>
    inScratch((dir) => {
      const interior = "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n";
      writeFileSync(join(dir, "interior.rho"), interior);
      writeFileSync(join(dir, "ok.rho"), "fn ok() -> i32 {\n  1\n}\n");
      const result = rhoIn(dir, "fmt", ".");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /interior\.rho: left unchanged, 1 comment\(s\)/);
      // The failure is the signal a chained `rho fmt && rho test` reads: the
      // summary names the count and the first file left unformatted.
      assert.equal(
        result.stdout,
        ["1 already formatted, could not format 1 file: interior.rho", ""].join("\n"),
      );
      assert.equal(readFileSync(join(dir, "interior.rho"), "utf8"), interior);

      // Under --check such a file fails the check, named with its reason, and
      // the summary keeps the warning count the check modes have always had.
      const checked = rhoIn(dir, "fmt", "--check", ".");
      assert.equal(checked.status, 1);
      assert.match(checked.stdout, /unplaced comments: interior\.rho/);
      assert.match(checked.stdout, /1 formatted, 1 warning\n$/);
    }));

  it("fmt: in place, an unplaced-comment file fails a single explicit file run too", () =>
    inScratch((dir) => {
      const interior = "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n";
      writeFileSync(join(dir, "interior.rho"), interior);
      const result = rho("fmt", join(dir, "interior.rho"));
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /left unchanged, 1 comment\(s\) sit where the formatter would have to move them/);
      assert.equal(result.stdout, `could not format 1 file: ${join(dir, "interior.rho")}\n`);
      // The never-lose-a-comment law is untouched: the bytes stay exactly as
      // they were — only the signal changed.
      assert.equal(readFileSync(join(dir, "interior.rho"), "utf8"), interior);
    }));

  it("fmt: several unplaced-comment files fail the run, the summary naming the count and the first", () =>
    inScratch((dir) => {
      const interior = "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n";
      // Sorted order decides who the summary names: a-early sits before z-late.
      writeFileSync(join(dir, "z-late.rho"), interior);
      writeFileSync(join(dir, "a-early.rho"), interior);
      writeFileSync(join(dir, "clean.rho"), "fn ok() -> i32 {\n  1\n}\n");
      const result = rhoIn(dir, "fmt", ".");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /a-early\.rho: left unchanged, 1 comment\(s\)/);
      assert.match(result.stderr, /z-late\.rho: left unchanged, 1 comment\(s\)/);
      assert.equal(
        result.stdout,
        ["1 already formatted, could not format 2 files: a-early.rho", ""].join("\n"),
      );
      assert.equal(readFileSync(join(dir, "a-early.rho"), "utf8"), interior);
      assert.equal(readFileSync(join(dir, "z-late.rho"), "utf8"), interior);
    }));

  it("fmt --check: an unplaced comment fails a single explicit file too", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "interior.rho"),
        "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n",
      );
      const result = rho("fmt", join(dir, "interior.rho"), "--check");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /left unchanged, 1 comment\(s\)/);
      assert.equal(
        readFileSync(join(dir, "interior.rho"), "utf8"),
        "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n",
      );
    }));

  // ------------------------------------------------------------------
  // rho test: discovery, the example-header contract, the summary.
  // ------------------------------------------------------------------

  it("test: discovers *.test.rho under nested directories, skipping everything else", () =>
    inScratch((dir) => {
      // A file the search must find at each depth; the titled one shows its
      // title, the others their paths relative to the working directory.
      writeFileSync(join(dir, "a.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      mkdirSync(join(dir, "nested", "deep"), { recursive: true });
      writeFileSync(
        join(dir, "nested", "b.test.rho"),
        "// title: Nested\nfn main() -> i32 {\n  0\n}\n",
      );
      writeFileSync(join(dir, "nested", "deep", "c.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      // Everything the search must skip: build output, dependencies, hidden
      // directories, and files that are not *.test.rho. Each would fail the
      // run (or add a line) if a buggy search picked it up.
      for (const skipped of [
        join(dir, "node_modules", "x.test.rho"),
        join(dir, "build", "y.test.rho"),
        join(dir, "dist", "y.test.rho"),
        join(dir, ".hidden", "z.test.rho"),
        join(dir, "nested", "plain.rho"),
      ]) {
        mkdirSync(dirname(skipped), { recursive: true });
        writeFileSync(skipped, 'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n');
      }

      const result = rhoIn(dir, "test");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        result.stdout,
        [
          "✔ a.test.rho",
          "✔ Nested",
          "✔ nested/deep/c.test.rho",
          "3 passed, 0 failed",
          "",
        ].join("\n"),
      );
    }));

  it("test --list: prints the files it found, one per line, and runs none", () =>
    inScratch((dir) => {
      // A file that would fail if --list ran anything.
      writeFileSync(
        join(dir, "broken.test.rho"),
        'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n',
      );
      mkdirSync(join(dir, "sub"));
      writeFileSync(join(dir, "sub", "ok.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      const listed = rhoIn(dir, "test", "--list");
      assert.equal(listed.status, 0);
      assert.equal(listed.stderr, "");
      assert.equal(listed.stdout, "broken.test.rho\nsub/ok.test.rho\n");
    }));

  it("test: a file with CRLF line endings runs like the same file with LF", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "crlf.test.rho"),
        "// title: CRLF\r\nfn main() -> i32 {\r\n  2 - 2\r\n}\r\n",
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "✔ CRLF\n1 passed, 0 failed\n");
    }));

  it("test: a main that returns non-zero fails with the reason, and the run exits 1", () =>
    inScratch((dir) => {
      // The verdict is the exit status: 0 passes, anything else fails —
      // the title only names the test.
      writeFileSync(join(dir, "ok.test.rho"), "fn main() -> i32 {\n  2 + 4 - 6\n}\n");
      writeFileSync(
        join(dir, "sums.test.rho"),
        "// title: Sums\nfn main() -> i32 {\n  2 + 2\n}\n",
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout,
        ["✔ ok.test.rho", "✘ Sums — main() returned 4", "1 passed, 1 failed", ""].join(
          "\n",
        ),
      );
    }));

  it("test: a failing suite exits 1 and its report prints under the result line", () =>
    inScratch((dir) => {
      // Expectations live in code: the suite's eq check records the
      // failure, main returns the suite's exit code, and the report line —
      // naming the broken check and both sides — prints indented under the
      // result line, on stderr so the result lines stay one per test. The
      // suite imports std/test: the scratch declares the standard library
      // the way a consumer does.
      declareStdDependency(dir);
      writeFileSync(
        join(dir, "suite.test.rho"),
        'import "std/test";\n\nfn main() -> i32 {\n  let mut s = test.suite();\n  s.eq( "greet", "world", "whirled");\n  if s.failed() {\n    println(s.report());\n  }\n  s.exitCode()\n}\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ suite.test.rho — main() returned 1\n0 passed, 1 failed\n");
      // std/test's eq renders both sides in their Show spellings, and a
      // string's Show is its own text (unquoted — std/src/test.rho's module
      // docs spell the law), so the report line carries the bare words.
      assert.equal(result.stderr, "  greet: want world, got whirled\n");
    }));

  it("test: a file that does not compile is a failed test with its first diagnostic", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "broken.test.rho"),
        'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ broken.test.rho — failed to compile\n0 passed, 1 failed\n");
      // The diagnostic is reported against the file's path from the working
      // directory, like `rho check` reports it.
      assert.match(
        result.stderr,
        /(?:^|\n)broken\.test\.rho:2:16: error\[E0208\]: initializing 'x': expected 'i32', found 'string'/,
      );
    }));

  it("test: a trapped run and a file without main are failed tests", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "zero.test.rho"),
        "fn main() -> i32 {\n  let zero = 0;\n  7 / zero\n}\n",
      );
      writeFileSync(join(dir, "library.test.rho"), "fn helper() -> i32 {\n  3\n}\n");
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      // The division check's record message replaces the engine's raw
      // "divide by zero" trap text.
      assert.match(result.stdout, /✘ zero\.test\.rho — integer division fault \(divisor 0\) at zero\.test\.rho:3:3\n/);
      assert.match(result.stdout, /✘ library\.test\.rho — does not define a 'main' function\n/);
      assert.match(result.stdout, /0 passed, 2 failed\n$/);
    }));

  it("test: a missing path is a clean error", () => {
    const result = rho("test", join(tmpdir(), "rho-no-such-path"));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /error: '.*' does not exist/);
    assert.equal(result.stdout, "");
  });

  it("test: a compiled module as a path is refused — 'rho test' stays a source command", () =>
    inScratch((dir) => {
      const source = join(dir, "hello.rho");
      writeFileSync(source, 'fn main() -> i32 {\n  println("hello");\n  0\n}\n');
      const module = join(dir, "hello.wasm");
      const built = rho("build", source, "-o", module);
      assert.equal(built.status, 0, built.stderr || built.stdout);

      // The refusal is the whole story on stderr: the module's bytes never
      // reach the parser, so no binary noise comes back out. The same gate
      // stands in front of --list — listing is not reading, either.
      for (const extra of [[], ["--list"]]) {
        const result = rhoIn(dir, "test", "hello.wasm", ...extra);
        assert.equal(result.status, 2, result.stderr);
        assert.equal(
          result.stderr,
          "error: 'hello.wasm' is a compiled module — compiled modules are not test sources: " +
            "'rho test' compiles *.test.rho files every run; run a module with 'rho run'\n",
        );
        assert.equal(result.stdout, "");
        assert.equal(existsSync(module), true, "the refusal leaves the module alone");
      }

      // The gate is the extension alone, spoken before existence: a .wasm
      // path that is not even there refuses the same way, not as a read error.
      const missing = rhoIn(dir, "test", "no-such.wasm");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /compiled modules are not test sources/);
      assert.doesNotMatch(missing.stderr, /does not exist/);
    }));

  it("test: the gate is the extension — a .test.rho file with .wasm content fails as a source parse", () =>
    inScratch((dir) => {
      // A file NAMED a source is parsed as one, whatever its bytes are: the
      // binary garbage fails like any bad source, never through the module
      // gate.
      writeFileSync(join(dir, "fake.test.rho"), Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x02, 0x03]));
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ fake.test.rho — failed to compile\n0 passed, 1 failed\n");
      assert.match(result.stderr, /fake\.test\.rho:1:1: error\[E0009\]: unexpected character/);
      assert.doesNotMatch(result.stderr + result.stdout, /compiled modules are not test sources/);
    }));

  it("test: finding nothing says so and exits 1", () =>
    inScratch((dir) => {
      const empty = rhoIn(dir, "test");
      assert.equal(empty.status, 2);
      assert.match(empty.stderr, /error: no '\*\.test\.rho' test files found under the current directory/);

      const emptyDir = rhoIn(dir, "test", join(dir, "also-nothing"));
      assert.equal(emptyDir.status, 2);
      assert.equal(existsSync(join(dir, "also-nothing")), false);

      mkdirSync(join(dir, "only-plain"));
      writeFileSync(join(dir, "only-plain", "plain.rho"), "fn main() -> i32 {\n  0\n}\n");
      const noTestsInside = rhoIn(dir, "test", join(dir, "only-plain"));
      assert.equal(noTestsInside.status, 2);
      assert.match(noTestsInside.stderr, /error: no '\*\.test\.rho' test files found under/);
    }));

  it("test: an explicit file runs as given, an explicit directory is searched", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "one.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      writeFileSync(join(dir, "two.test.rho"), "fn main() -> i32 {\n  2 - 2\n}\n");
      // An explicitly named file needs no *.test.rho name to be believed.
      writeFileSync(join(dir, "plain.rho"), "fn main() -> i32 {\n  4 - 4\n}\n");
      mkdirSync(join(dir, "sub"));
      writeFileSync(join(dir, "sub", "three.test.rho"), "fn main() -> i32 {\n  0\n}\n");

      const result = rhoIn(dir, "test", join(dir, "one.test.rho"), join(dir, "plain.rho"), join(dir, "sub"));
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        result.stdout,
        ["✔ one.test.rho", "✔ plain.rho", "✔ sub/three.test.rho", "3 passed, 0 failed", ""].join(
          "\n",
        ),
      );
    }));

  it("test: the title names the test, and the verdict stays the exit status", () =>
    inScratch((dir) => {
      // The leading `// title:` comment only names the test; it carries no
      // expectation, so a titled file whose main returns non-zero still
      // fails under its title.
      writeFileSync(join(dir, "tallies.test.rho"), "// title: Tallies\nfn main() -> i32 {\n  3\n}\n");
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ Tallies — main() returned 3\n0 passed, 1 failed\n");
    }));

  it(
    "test --wasmtime: the verdict is the exit status through wasmtime too",
    { skip: hasWasmtime ? false : "wasmtime is not on PATH" },
    () =>
      inScratch((dir) => {
        writeFileSync(
          join(dir, "add.test.rho"),
          "// title: Wasmtime addition\nfn main() -> i32 {\n  2 + 3 - 5\n}\n",
        );
        writeFileSync(
          join(dir, "wrong.test.rho"),
          "fn main() -> i32 {\n  5\n}\n",
        );
        // wasmtime cannot observe a missing main, so the export list is
        // checked the way the in-process engine would.
        writeFileSync(join(dir, "library.test.rho"), "fn helper() -> i32 {\n  3\n}\n");
        const result = rhoIn(dir, "test", "--wasmtime");
        assert.equal(result.status, 1);
        assert.match(result.stdout, /✔ Wasmtime addition\n/);
        assert.match(result.stdout, /✘ wrong\.test\.rho — wasmtime exited with 5\n/);
        assert.match(result.stdout, /✘ library\.test\.rho — does not define a 'main' function\n/);
        assert.match(result.stdout, /1 passed, 2 failed\n$/);
      }),
  );

  // ------------------------------------------------------------------
  // Multi-file programs: imports resolve from disk next to the input file.
  // ------------------------------------------------------------------

  it("build+run: two files, the import resolves next to the input file", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "vector.rho"),
        [
          "pub struct Point { x: i32, y: i32 }",
          "",
          "pub fn make(x: i32, y: i32) -> Point {",
          "  return Point { x: x, y: y };",
          "}",
          "",
          "pub fn sum(p: Point) -> i32 {",
          "  return p.x + p.y;",
          "}",
          "",
        ].join("\n"),
      );
      const main = join(dir, "main.rho");
      writeFileSync(
        main,
        [
          'import "vector";',
          "",
          "fn main() -> i32 {",
          "  let p = vector.make(20, 22);",
          '  println("${vector.sum(p)}");',
          "  return vector.sum(p);",
          "}",
          "",
        ].join("\n"),
      );

      const out = join(dir, "out.wasm");
      const built = rho("build", main, "-o", out);
      assert.equal(built.status, 0, built.stderr);
      assert.ok(existsSync(out));

      const nodeRun = rho("run", main);
      assert.equal(nodeRun.status, 42, nodeRun.stderr);
      assert.equal(nodeRun.stdout, "42\n");

      if (hasWasmtime) {
        const wasmtimeRun = rho("run", main, "--wasmtime");
        assert.equal(wasmtimeRun.status, 42, wasmtimeRun.stderr);
        assert.equal(wasmtimeRun.stdout, "42\n");
      }
    }));

  it("check: passes a three-file chain and a library without main", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "c.rho"), "pub fn deepest() -> i32 { return 100; }\n");
      writeFileSync(
        join(dir, "b.rho"),
        'import "c";\npub fn deeper() -> i32 { return c.deepest() + 10; }\n',
      );
      writeFileSync(
        join(dir, "a.rho"),
        'import "b";\npub fn deep() -> i32 { return b.deeper() + 1; }\n',
      );
      writeFileSync(
        join(dir, "main.rho"),
        'import "a";\nfn main() -> i32 { return a.deep(); }\n',
      );
      const result = rho("check", join(dir, "main.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /main\.rho: ok/);
    }));

  it("errors name the file they came from", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "bad.rho"), "pub fn f() -> i32 { return x; }\n");
      writeFileSync(
        join(dir, "main.rho"),
        'import "bad";\nfn main() -> i32 { return bad.f(); }\n',
      );
      const result = rho("check", join(dir, "main.rho"));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /bad\.rho:1:28: error/);
      assert.match(result.stderr, /undefined variable 'x'/);
    }));

  it("a missing import file is a clean error naming the path", () =>
    inScratch((dir) => {
      const main = join(dir, "main.rho");
      writeFileSync(main, 'import "nope";\nfn main() -> i32 { return 0; }\n');
      const result = rho("check", main);
      assert.equal(result.status, 1);
      // The miss names the module and the module shapes it tried — an
      // import names a module, never a file.
      assert.match(result.stderr, /cannot resolve import 'nope'; tried 'nope\.rho', 'nope\/mod\.rho'/);
      assert.match(result.stderr, /1:1: error/);
    }));

  it("a circular import names the chain and a module's main is rejected", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a.rho"), 'import "b";\nfn af() -> i32 { return 1; }\n');
      writeFileSync(join(dir, "b.rho"), 'import "a";\nfn bf() -> i32 { return 2; }\n');
      writeFileSync(
        join(dir, "main.rho"),
        'import "a";\nfn main() -> i32 { return 0; }\n',
      );
      const cycle = rho("check", join(dir, "main.rho"));
      assert.equal(cycle.status, 1);
      assert.match(cycle.stderr, /circular import: a -> b -> a/);

      writeFileSync(
        join(dir, "lib.rho"),
        "fn f() -> i32 { return 1; }\nfn main() -> i32 { return 2; }\n",
      );
      writeFileSync(
        join(dir, "main.rho"),
        'import "lib";\nfn main() -> i32 { return lib.f(); }\n',
      );
      const modMain = rho("check", join(dir, "main.rho"));
      assert.equal(modMain.status, 1);
      assert.match(modMain.stderr, /main is only valid in the program's root file/);
    }));

  // ------------------------------------------------------------------
  // Streaming stdin and byte-exact stdio: `rho run` serves input lazily
  // and writes the module's fd_write bytes out without decoding them.
  // ------------------------------------------------------------------

  /**
   * Build a minimal wasm module that imports WASI `fd_write` and, when its
   * exported `main` runs, writes `payload` (one iovec) to fd 1 — bytes no rho
   * source string can carry. This is exactly the call a future raw-output
   * builtin would make, so it pins the CLI's byte plumbing end to end.
   */
  function lebu(n) {
    const out = [];
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n > 0) b |= 0x80;
      out.push(b);
    } while (n > 0);
    return out;
  }

  function buildFdWriteModule(payload) {
    const section = (id, contents) => [id, ...lebu(contents.length), ...contents];
    const vec = (items) => [...lebu(items.length), ...items.flat()];
    const name = (s) => {
      const bytes = [...Buffer.from(s, "utf8")];
      return [...lebu(bytes.length), ...bytes];
    };
    const types = vec([
      [0x60, ...lebu(4), 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f], // (i32 x4) -> i32
      [0x60, 0x00, 0x00], // () -> ()
    ]);
    const imports = vec([[...name("wasi_snapshot_preview1"), ...name("fd_write"), 0x00, 0x00]]);
    const funcs = vec([[0x01]]); // one function of type 1
    const memories = vec([[0x00, 0x01]]); // one memory, min 1 page
    const exports = vec([
      [...name("memory"), 0x02, 0x00],
      // Defined functions come after the imports: main is function index 1.
      [...name("main"), 0x00, 0x01],
    ]);
    // main: fd_write(1, iovs=0, iovs_len=1, nwritten=16); drop
    const body = [0x00, 0x41, 0x01, 0x41, 0x00, 0x41, 0x01, 0x41, 0x10, 0x10, 0x00, 0x1a, 0x0b];
    const code = vec([[...lebu(body.length), ...body]]);
    // Data at 0: iovec {ptr=8, len}, the payload, and the nwritten scratch cell.
    const data = vec([
      [
        0x00, 0x41, 0x00, 0x0b, // active segment, offset i32.const 0
        ...lebu(8 + payload.length + 4),
        ...lebu(8), 0x00, 0x00, 0x00,
        ...lebu(payload.length), 0x00, 0x00, 0x00,
        ...payload,
        0x00, 0x00, 0x00, 0x00,
      ],
    ]);
    return new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ...section(1, types),
      ...section(2, imports),
      ...section(3, funcs),
      ...section(5, memories),
      ...section(7, exports),
      ...section(10, code),
      ...section(11, data),
    ]);
  }

  /** Wait for `child` to exit, also when it already has (a run that read one
   * line can finish before the test gets around to closing its stdin). */
  function onceExit(child) {
    return new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.on("exit", resolve);
    });
  }

  /**
   * The lazy-serve deadline's standing floor, the bound the suite always
   * had: scaling stretches it under load and never shrinks the quiet
   * machine's.
   */
  const LAZY_FLOOR_MS = 3000;

  /**
   * Headroom over the measured reference, in the wall pins' own class: load
   * inflates a reading and never deflates it, so a run that needs more than
   * four times its contemporaneous reference is not this machine's honest
   * speed.
   */
  const LAZY_HEADROOM = 4;

  /** A reference rep's own ceiling: generous, so only a genuinely stuck CLI
   * or a burst far past the load gate's bar drops a rep. */
  const REFERENCE_WAIT_MS = 30000;

  /**
   * One spawn of `rho run` on the echo program, one line written to stdin.
   * With `holdOpen` the pipe stays open after the line — the lazy-serve
   * shape, judged against the measured deadline; without it the pipe ends
   * right after the line — the EOF shape, the reference the deadline scales
   * off (the same spawn, compile, read, and print pipeline, answered
   * without the laziness requirement, so it completes even on the
   * pre-buffered regression this pin hunts). Resolves `got: null` when the
   * wait ran out; the child is always reaped before the return.
   */
  async function runStdinShape(file, holdOpen, waitMs) {
    const child = spawn(process.execPath, [CLI, "run", file], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const received = [];
    child.stdout.on("data", (chunk) => received.push(chunk));
    let reaped = false;
    const reap = async () => {
      if (reaped) return;
      reaped = true;
      child.stdin.end();
      await onceExit(child);
    };
    try {
      // The program writes the line and then its newline as two separate
      // fd_write calls, so the poll waits for both.
      child.stdin.write("lazy line\n");
      if (!holdOpen) child.stdin.end();
      const t0 = performance.now();
      const got = await new Promise((resolve) => {
        const check = setInterval(() => {
          const text = Buffer.concat(received).toString("utf8");
          if (text.includes("lazy line\n")) {
            clearInterval(check);
            resolve(text);
          } else if (performance.now() - t0 > waitMs) {
            clearInterval(check);
            resolve(null);
          }
        }, 20);
      });
      await reap();
      return { got, exitCode: child.exitCode, stderr };
    } finally {
      await reap();
    }
  }

  /**
   * The pre-assert clock re-read: a deadline is a wall clock, so before a
   * breach may red, the calibration kernel and the 1-minute load average
   * are read again — the kernel sees a uniformly slow clock, the load bar
   * sees same-priority saturation the kernel cannot. A dirty clock skips
   * with both readings named and returns true (always pair with an
   * immediate return); an honest clock returns false and the assert
   * answers for the bound.
   */
  function skipOnDirtyClock(t, what) {
    const reading = calibrationReading();
    const loadavg1m = loadavg()[0];
    const saturationBar = SATURATION_LOADAVG_PER_CORE * availableParallelism();
    if (reading.verdict !== "loaded" && loadavg1m < saturationBar) return false;
    t.skip(
      `the ${what} breached its measured deadline on a loaded machine ` +
        `(calibration kernel ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x; ` +
        `1-minute load average ${loadavg1m.toFixed(1)} vs the saturation bar ${Math.round(saturationBar)}) ` +
        `— a wall wait proves nothing on a misbiased clock, and no force flag bypasses this guard`,
    );
    return true;
  }

  it("run: serves stdin lazily — output arrives while the producer still holds the pipe open", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "rho-cli-"));
    try {
      const file = join(dir, "echo.rho");
      writeFileSync(
        file,
        'fn main() -> i32 {\n  let line = match readLine() { Some(l) => l, None => "" };\n  print(line);\n  print("\\n");\n  line.len()\n}\n',
      );

      // The deadline is a wall clock, so the repo's wall-clock law applies:
      // the load gate (tools/load-gate.mjs, the same two signals and shared
      // constants every other spawn-heavy leg reads) runs first — a
      // uniformly slow clock or a saturated machine skips with the named
      // reason, and RHO_LOADGATE=1 forces past the load bar, never past the
      // calibration band. A merely busy machine keeps the leg, because the
      // deadline is not a constant: it is this machine's own measured
      // spawn-to-output time — the fastest of three EOF runs of the exact
      // pipeline below — with wall-pin headroom over it and the standing
      // floor beneath, so a quiet machine keeps today's bound exactly. The
      // regression the pin hunts (stdin pre-buffered, the answer withheld
      // until EOF) breaches any multiple of a healthy reference.
      const gateSkip = loadGateSkip();
      if (gateSkip) {
        t.skip(gateSkip);
        return;
      }
      const eofMs = [];
      for (let rep = 0; rep < 3; rep++) {
        const t0 = performance.now();
        const ref = await runStdinShape(file, false, REFERENCE_WAIT_MS);
        // A rep counts only when its run actually answered and exited
        // cleanly, so a failed or stalled run cannot pose as a fast
        // reference.
        if (ref.got !== null && ref.exitCode === 9) eofMs.push(performance.now() - t0);
      }
      if (eofMs.length === 0) {
        t.skip(
          "no reference run completed under the current load — the lazy-serve deadline has no contemporaneous reference to scale off",
        );
        return;
      }
      const deadlineMs = Math.max(LAZY_FLOOR_MS, Math.ceil(Math.min(...eofMs) * LAZY_HEADROOM));

      // One line, and stdin stays open: a program that reads a line must be
      // answered now, not after the whole stream ends.
      let run = await runStdinShape(file, true, deadlineMs);
      if (run.got === null) {
        // A breach is re-validated against the clock before it may red: a
        // dirty machine skips with both readings named, an honest clock
        // takes one re-measure round, and only a breach that survives that
        // re-measure throws.
        if (skipOnDirtyClock(t, "lazy-serve wait")) return;
        run = await runStdinShape(file, true, deadlineMs);
        if (run.got === null) {
          if (skipOnDirtyClock(t, "lazy-serve wait's re-measure")) return;
          assert.ok(
            false,
            `no output within ${deadlineMs}ms (the ${LAZY_FLOOR_MS}ms floor, or ${LAZY_HEADROOM}x a ${Math.round(Math.min(...eofMs))}ms reference run) while stdin was still open — stdin was pre-buffered`,
          );
        }
      }
      assert.equal(run.got, "lazy line\n");
      // The line "lazy line" has 9 bytes; the program returns it as its status.
      assert.equal(run.exitCode, 9);
      assert.equal(run.stderr, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("run: the fd_write shim hands raw bytes over undecoded, invalid UTF-8 included", async () => {
    // The CLI's own byte-mode shim, driven by a module that writes bytes no
    // rho string can carry (0xFF 0xFE 0x00 'A'). This is the plumbing a
    // raw-output builtin would build on; `print` emits only valid UTF-8.
    const { wasiByteImports } = await import("../dist/wasi.js");
    const chunks = [];
    const host = wasiByteImports(
      (bytes, fd) => chunks.push({ fd, bytes: Buffer.from(bytes) }),
      () => null,
    );
    const { instance } = await WebAssembly.instantiate(buildFdWriteModule([0xff, 0xfe, 0x00, 0x41]), host.imports);
    host.attach(instance);
    instance.exports.main();
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].fd, 1);
    assert.ok(
      chunks[0].bytes.equals(Buffer.from([0xff, 0xfe, 0x00, 0x41])),
      `bytes were mangled: ${chunks[0].bytes.toString("hex")}`,
    );
  });

  it("run: a program's output crosses a pipe as exact UTF-8 bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-cli-"));
    try {
      const file = join(dir, "unicode.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  println("héllo 🎉");\n  0\n}\n');
      const child = spawn(process.execPath, [CLI, "run", file], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const chunks = [];
      let stderr = "";
      child.stdout.on("data", (chunk) => chunks.push(chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      await onceExit(child);
      assert.equal(child.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.ok(
        Buffer.concat(chunks).equals(Buffer.from("héllo 🎉\n", "utf8")),
        `stdout was not byte-exact: ${Buffer.concat(chunks).toString("hex")}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("run: a closed stdout pipe is dropped quietly and the program still finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-cli-"));
    try {
      // Far more output than fits a pipe buffer, so the destroy below lands
      // while the program is still writing.
      const file = join(dir, "spout.rho");
      writeFileSync(file, "fn main() -> i32 {\n  for i in 0..20000 {\n    println(\"line ${i}\");\n  }\n  0\n}\n");
      const child = spawn(process.execPath, [CLI, "run", file], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      const firstChunk = new Promise((resolve) => child.stdout.once("data", resolve));
      await firstChunk;
      child.stdout.destroy();
      await onceExit(child);
      // The run ends with the program's own status, no EPIPE crash on stderr.
      assert.equal(child.exitCode, 0, `stderr: ${stderr}`);
      assert.equal(stderr, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // ------------------------------------------------------------------
  // --diagnostics json: machine-readable diagnostics for build and check.
  // ------------------------------------------------------------------

  it("check --diagnostics json: two known errors come out as one stable JSON array", () =>
    inScratch((dir) => {
      const file = join(dir, "broken.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  let x: i32 = "text";\n  let y: bool = 1;\n  x\n}\n');
      const result = rho("check", file, "--diagnostics", "json");
      assert.equal(result.status, 1);
      const list = JSON.parse(result.stdout);
      assert.deepEqual(list, [
        {
          file,
          line: 2,
          col: 16,
          severity: "error",
          code: "E0208",
          message: "initializing 'x': expected 'i32', found 'string'",
          // The structured fields travel verbatim: this mismatch carries the
          // annotation it came from as a note, at its own file coordinates.
          notes: [
            {
              line: 2,
              col: 10,
              message: "expected 'i32' because of this annotation",
            },
          ],
        },
        {
          file,
          line: 3,
          col: 17,
          severity: "error",
          code: "E0208",
          message: "initializing 'y': expected 'bool', found 'i32'",
          notes: [
            {
              line: 3,
              col: 10,
              message: "expected 'bool' because of this annotation",
            },
          ],
        },
      ]);
      // The human diagnostics stay on stderr for the person running the command.
      assert.match(result.stderr, /broken\.rho:2:16: error\[E0208\]/);

      // On success the command's output is unchanged: no JSON, the usual line.
      const good = join(dir, "good.rho");
      writeFileSync(good, "fn main() -> i32 {\n  0\n}\n");
      const ok = rho("check", good, "--diagnostics", "json");
      assert.equal(ok.status, 0);
      assert.equal(ok.stdout, `${good}: ok\n`);
      assert.equal(ok.stderr, "");

      // Only 'json' is accepted.
      const bad = rho("check", good, "--diagnostics", "yaml");
      assert.equal(bad.status, 2);
      assert.match(bad.stderr, /error: unknown diagnostics format 'yaml' for 'rho check' \(accepted: json\)/);
    }));

  it("build --diagnostics json: the same array on failure, and no module is written", () =>
    inScratch((dir) => {
      const file = join(dir, "bad.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  let x: i32 = "text";\n  let y: bool = 1;\n  x\n}\n');
      const out = join(dir, "out.wasm");
      const result = rho("build", file, "-o", out, "--diagnostics", "json");
      assert.equal(result.status, 1);
      const list = JSON.parse(result.stdout);
      assert.equal(list.length, 2);
      assert.equal(list[0].file, file);
      assert.equal(list[0].line, 2);
      assert.equal(list[0].col, 16);
      assert.equal(list[0].severity, "error");
      assert.equal(list[0].code, "E0208");
      assert.equal(existsSync(out), false, "no module should be written");
    }));

  it("check --diagnostics json: a cascade keeps every diagnostic and adds downstream only on the derivative one", () =>
    inScratch((dir) => {
      // One root (the module's bad return type) poisons the call the match
      // scrutinees, so the arm's pattern binding is never declared. The JSON
      // stays the full, unfiltered list — both diagnostics — and the
      // derivative entry alone gains `downstream: true`; the root entry keeps
      // the exact six-field shape the stable schema pins above.
      writeFileSync(
        join(dir, "main.rho"),
        'import "events";\n\nfn main() -> i32 {\n  match events.load() {\n    events.Loaded(evs) => evs,\n    events.Empty => 0,\n  }\n}\n',
      );
      writeFileSync(
        join(dir, "events.rho"),
        "pub enum Event {\n  Loaded(i32),\n  Empty,\n}\n\npub fn load() -> Evnt {\n  return Event.Empty;\n}\n",
      );
      const result = rho("check", join(dir, "main.rho"), "--diagnostics", "json");
      assert.equal(result.status, 1);
      const list = JSON.parse(result.stdout);
      assert.deepEqual(list, [
        {
          file: join(dir, "events.rho"),
          line: 6,
          col: 18,
          severity: "error",
          code: "E0208",
          message: "unknown type 'Evnt'",
          // The unknown type's rename family travels as data.
          data: { fix: "rename", name: "Evnt" },
        },
        {
          file: join(dir, "main.rho"),
          line: 5,
          col: 27,
          severity: "error",
          code: "E0208",
          message:
            "undefined variable 'evs'; the match scrutinee failed to check, so this arm's pattern did not bind 'evs' — fix that error first",
          downstream: true,
          // The root cause's second place: the pattern whose resolution died.
          notes: [
            {
              line: 5,
              col: 5,
              message: "this is where 'evs' should have been bound",
            },
          ],
        },
      ]);
    }));

  it("check --diagnostics json: a failed destructuring let's cascade keeps the six-field roots and marks only the lost uses", () =>
    inScratch((dir) => {
      // The other shape in the family: the initializer's type never resolves,
      // so the destructuring `let` declares nothing and every later use is
      // attributed to that root. The root entry keeps the exact six-field
      // shape; each lost use gains only `downstream: true`.
      writeFileSync(
        join(dir, "main.rho"),
        'enum E { Loaded(i32), Empty }\nfn load() -> Bogus {\n  return E.Empty;\n}\nfn main() -> i32 {\n  let (a, b) = load();\n  a + b\n}\n',
      );
      const result = rho("check", join(dir, "main.rho"), "--diagnostics", "json");
      assert.equal(result.status, 1);
      assert.deepEqual(JSON.parse(result.stdout), [
        {
          file: join(dir, "main.rho"),
          line: 2,
          col: 14,
          severity: "error",
          code: "E0208",
          message: "unknown type 'Bogus'",
          data: { fix: "rename", name: "Bogus" },
        },
        {
          file: join(dir, "main.rho"),
          line: 7,
          col: 3,
          severity: "error",
          code: "E0208",
          message:
            "undefined variable 'a'; the destructuring 'let' initializer failed to check, so the pattern did not bind 'a' — fix that error first",
          downstream: true,
          notes: [
            {
              line: 6,
              col: 7,
              message: "this is where 'a' should have been bound",
            },
          ],
        },
        {
          file: join(dir, "main.rho"),
          line: 7,
          col: 7,
          severity: "error",
          code: "E0208",
          message:
            "undefined variable 'b'; the destructuring 'let' initializer failed to check, so the pattern did not bind 'b' — fix that error first",
          downstream: true,
          notes: [
            {
              line: 6,
              col: 7,
              message: "this is where 'b' should have been bound",
            },
          ],
        },
      ]);
    }));
});

describe("rho run: extern declarations", () => {
  it("fails cleanly naming the host imports a program declares and rho run cannot supply", () =>
    inScratch((dir) => {
      const file = join(dir, "extern.rho");
      writeFileSync(file, 'extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { add(1, 2) }\n');
      const result = rho("run", file);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /needs host imports \(env\.add\) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface \(exit, the cancellation poll\) and the instrumented build's no-op rho_debug step hook; supply these with --extern/,
      );
      assert.equal(result.stdout, "");
    }));

  it("an uncalled extern compiles and runs: no import entry, no host needed", () =>
    inScratch((dir) => {
      const file = join(dir, "quiet.rho");
      writeFileSync(file, 'extern "env" fn ghost() -> i32;\nfn main() {\n  7;\n}\n');
      const result = rho("run", file);
      assert.equal(result.status, 0, result.stderr);
    }));
});
