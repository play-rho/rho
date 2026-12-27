/**
 * The exit-code law: 2 for a usage refusal — the invocation is wrong (an
 * unknown flag or command, a bad flag value, a flag pair that refuses each
 * other, an input or project that does not resolve, an unknown reporter or
 * format name) — against 1 for a compile failure and every run verdict, so
 * a CI can tell "the invocation is wrong" from "the program failed". Bench's
 * quiet gate keeps its own 2: a gate refusal is the measurement's verdict,
 * not the invocation's. Each run starts the built CLI as a new process,
 * exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

// The load gate (tools/load-gate.mjs): the compile legs here spawn the CLI,
// so a saturated machine skips the file with a named line instead of
// piling compiles onto a dying runner.
const loadSkip = loadGateSkip();

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

describe("the exit-code law: 2 a usage refusal, 1 a compile failure", { skip: loadSkip }, () => {
  it("an unknown flag is a usage refusal, with the message and the manual pointer", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const result = rhoIn(dir, "check", "--frobnicate");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: unknown flag '--frobnicate' for 'rho check'/);
      assert.match(result.stderr, /run 'rho help check' for this command's manual/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unknown command, a bad help topic and an unknown diagnostic code are usage refusals", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      assert.equal(rhoIn(dir, "buld").status, 2);
      assert.equal(rhoIn(dir, "help", "bogus").status, 2);
      assert.equal(rhoIn(dir, "--explain", "E9999").status, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a bad flag value, a conflicting flag pair and an unknown reporter or format name are usage refusals naming the valid values", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const timeout = rhoIn(dir, "test", "--timeout", "soon");
      assert.equal(timeout.status, 2);
      assert.match(timeout.stderr, /error: --timeout must be a non-negative number of seconds/);

      const lcov = rhoIn(dir, "test", "--lcov", "out.lcov");
      assert.equal(lcov.status, 2);
      assert.match(lcov.stderr, /error: --lcov writes the coverage counters' LCOV tracefile — pass --coverage beside it/);

      const reporter = rhoIn(dir, "test", "--reporter", "xml");
      assert.equal(reporter.status, 2);
      assert.match(reporter.stderr, /\(accepted: human, junit, json\)/);

      const lintFormat = rhoIn(dir, "lint", "--format", "xml");
      assert.equal(lintFormat.status, 2);
      assert.match(lintFormat.stderr, /\(accepted: human, sarif, json\)/);

      const fmtFormat = rhoIn(dir, "fmt", "--format", "sarif");
      assert.equal(fmtFormat.status, 2);
      assert.match(fmtFormat.stderr, /\(accepted: human, json\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an input or project that does not resolve is a usage refusal", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      assert.equal(rhoIn(dir, "check", "missing.rho").status, 2);
      assert.equal(rhoIn(dir, "test", "--filter", "zzz-no-such-test").status, 2);
      assert.equal(rhoIn(dir, "fmt", "missing.rho").status, 2);
      assert.equal(rhoIn(dir, "package", "missing-dir").status, 2);
      // The empty test run: no '*.test.rho' files under the root is the
      // invocation's own problem — 2, with the constraint named.
      const empty = mkdtempSync(join(tmpdir(), "rho-exitlaw-empty-"));
      try {
        const run = rhoIn(empty, "test");
        assert.equal(run.status, 2);
        assert.match(run.stderr, /no '\*\.test\.rho' test files found/);
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a compile failure exits 1 — a failed check, a test file that does not compile, a refused lint file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      writeFileSync(join(dir, "bad.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n');
      writeFileSync(join(dir, "bad.test.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n');
      const check = rhoIn(dir, "check", "bad.rho");
      assert.equal(check.status, 1);
      assert.match(check.stderr, /error\[E\d{4}\]/);

      const test = rhoIn(dir, "test", "bad.test.rho");
      assert.equal(test.status, 1);
      assert.match(test.stdout, /✘ bad\.test\.rho/);

      const lint = rhoIn(dir, "lint", "bad.rho");
      assert.equal(lint.status, 1);
      assert.match(lint.stderr, /error\[E\d{4}\]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bench's quiet gate keeps its own 2, and the manual says so", () => {
    // The gate's code is pinned where it can run (the bench suite's own
    // legs); the manual row is the law's statement here: the gate's verdict
    // is the measurement's, not the invocation's.
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const page = rhoIn(dir, "help", "bench");
      assert.match(
        page.stdout,
        /2 a usage refusal \(an input or project that does not resolve among them\), or the quiet gate's own refusal/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("every manual's Exit row states the law", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const commands = ["build", "abi", "check", "dts", "run", "watch", "test", "bench", "fmt", "lint", "doc", "init", "new", "package", "help"];
      for (const command of commands) {
        const page = rhoIn(dir, "help", command).stdout;
        const exitRow = page.split("\n").find((line) => line.startsWith("Exit status: "));
        assert.ok(exitRow !== undefined, `rho help ${command} carries an Exit row`);
        assert.match(
          exitRow,
          /\b2\b/,
          `rho help ${command}'s Exit row states the usage refusal's 2: ${exitRow}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the four commands the cross-check above predates — api, pack, sync, externs — state the law too", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      for (const command of ["api", "pack", "sync", "externs"]) {
        const page = rhoIn(dir, "help", command).stdout;
        const exitRow = page.split("\n").find((line) => line.startsWith("Exit status: "));
        assert.ok(exitRow !== undefined, `rho help ${command} carries an Exit row`);
        assert.match(
          exitRow,
          /\b2\b/,
          `rho help ${command}'s Exit row states the usage refusal's 2: ${exitRow}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// The per-command failure-mode matrix: every registered command gets at least
// one usage-refusal cell (exit 2) and, where its manual states a failure
// class, one failure cell (exit 1), each asserting the exit status and a
// stable fragment of the CLI's own refusal or failure text. The tables drive
// generated tests, one scratch directory per row.
// ---------------------------------------------------------------------------

/** Run the CLI from inside `dir` with `env` overrides added. */
function rhoEnvIn(dir, env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, ...env },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-exitmatrix-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** chmod 000 does not stop root: the unreadable-file cells skip there. */
const runningAsRoot = typeof process.getuid === "function" && process.getuid() === 0;

/** A minimal main for a *.rho file. */
const HELLO_MAIN = "fn main() -> i32 {\n  0\n}\n";
/** A type error the checker refuses with E0207. */
const TYPE_ERROR = 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n';
/** A runtime trap: integer division by zero. */
const DIVISION_TRAP = "fn main() -> i32 {\n  let a: i32 = 1;\n  let b: i32 = 0;\n  a / b\n}\n";
/** A parse error the front end refuses with E0100. */
const PARSE_ERROR = "fn main( -> i32 {\n  0\n}\n";
/** Canonical formatting apart from the indentation — `rho fmt --check` fails it. */
const UNFORMATTED = "fn main() -> i32 {\n    0\n}\n";
/** A pub fn with no doc paragraph — the W0208 missing-doc finding. */
const DOCLESS_PUB = "pub fn greet() -> i32 {\n  0\n}\n\nfn main() -> i32 {\n  0\n}\n";

/** The manifest-only project skeleton, without sources. */
function writeBareManifest(dir) {
  writeFileSync(join(dir, "rho.toml"), '[package]\nname = "p"\nversion = "0.1.0"\n');
}

/** The smallest working project: manifest, src/, src/main.rho. */
function writeProject(dir, main = HELLO_MAIN) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeBareManifest(dir);
  writeFileSync(join(dir, "src", "main.rho"), main);
}

describe("the failure-mode matrix — every command's usage refusal is a 2 naming its refusal", { skip: loadSkip }, () => {
  // [command, setup (optional), argv, the stable fragment on stderr]. One
  // refusal per command, chosen to avoid duplicating the law tests' exact
  // cells where one exists.
  const refusals = [
    { command: "build", args: ["missing.rho"], pattern: /error: 'missing\.rho' does not exist/ },
    {
      command: "check",
      args: ["app.wasm"],
      setup: (dir) => writeFileSync(join(dir, "app.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d])),
      pattern: /is a compiled module, not a rho source/,
    },
    { command: "run", args: ["missing.rho"], pattern: /error: 'missing\.rho' does not exist/ },
    {
      command: "test",
      args: ["app.wasm"],
      setup: (dir) => writeFileSync(join(dir, "app.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d])),
      pattern: /compiled modules are not test sources/,
    },
    {
      // The same wrong-kind input `rho test` refuses above — bench keeps
      // the identical refusal at the identical class.
      command: "bench",
      args: ["app.wasm"],
      setup: (dir) => writeFileSync(join(dir, "app.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d])),
      pattern: /compiled modules are not bench sources/,
    },
    { command: "bench", args: ["--frobnicate"], pattern: /error: unknown flag '--frobnicate' for 'rho bench'/ },
    { command: "fmt", args: ["--format", "json", "--diff"], pattern: /one channel, one document/ },
    { command: "lint", args: ["missing.rho"], pattern: /error: 'missing\.rho' does not exist/ },
    { command: "doc", args: ["--builtins", "--capabilities"], pattern: /name different documents/ },
    {
      command: "init",
      setup: (dir) => writeFileSync(join(dir, "occupied.txt"), "x"),
      args: [],
      pattern: /refusing to scaffold into non-empty .* — pass --force/,
    },
    {
      command: "new",
      setup: (dir) => writeFileSync(join(dir, "occupied.txt"), "x"),
      args: [],
      pattern: /refusing to scaffold into non-empty .* — pass --force/,
    },
    {
      // The dependency surface's three commands refuse at the same class:
      // add/remove take a package or route argument (none here), deps
      // reads a project's table (none above the scratch directory).
      command: "add",
      args: [],
      pattern: /error: missing input file/,
    },
    { command: "remove", args: [], pattern: /error: missing input file/ },
    { command: "deps", args: [], pattern: /error: no rho\.toml found in this directory or above/ },
    { command: "package", args: ["loose.rho"], pattern: /'loose\.rho' is not a project directory or a rho\.toml/ },
    { command: "pack", args: ["missing-dir"], pattern: /'missing-dir' is not a project directory or a rho\.toml/ },
    { command: "sync", args: ["missing-dir"], pattern: /'missing-dir' is not a project directory or a rho\.toml/ },
    { command: "api", args: ["show"], pattern: /'rho api' spells one subcommand/ },
    {
      // The sister shape the two module readers must class alike: a module
      // file that does not resolve is the usage refusal's 2 on both.
      command: "abi",
      args: ["missing.wasm"],
      pattern: /error: 'missing\.wasm' does not exist/,
    },
    { command: "api", args: ["diff", "missing.wasm", "other.wasm"], pattern: /error: 'missing\.wasm' does not exist/ },
    { command: "abi", args: [], pattern: /'rho abi' needs a module file/ },
    {
      command: "dts",
      args: ["--project", "plain"],
      setup: (dir) => mkdirSync(join(dir, "plain")),
      pattern: /--project 'plain' names no rho\.toml/,
    },
    { command: "externs", args: [], pattern: /error: the form is 'rho externs from <pkg>/ },
    {
      // A member selection naming nothing is the "selection that names
      // nothing" refusal — the second of externs' two refusal shapes.
      command: "externs",
      args: ["from", "./demo.d.ts", "--", "NoSuch"],
      setup: (dir) =>
        writeFileSync(join(dir, "demo.d.ts"), "export declare class Canvas {\n  width: number;\n  draw(): void;\n}\n"),
      pattern: /'NoSuch' names no exported class, interface, function, var or namespace/,
    },
    {
      // A from-argument that names no file on disk is an input that does
      // not resolve — the law's 2 class.
      command: "externs",
      args: ["from", "./missing.d.ts"],
      pattern: /no such file: \.\/missing\.d\.ts/,
    },
    {
      // So is a directory that names no declarations — the resolver's
      // refusal names the three spellings the command takes.
      command: "externs",
      args: ["from", "./decl-less"],
      setup: (dir) => mkdirSync(join(dir, "decl-less")),
      pattern: /'\.\/decl-less' names no declarations — a \.d\.ts path, a package directory, or a package name under node_modules/,
    },
    {
      // A --ns value that is not a rho identifier is a bad flag value —
      // the law's 2 class again.
      command: "externs",
      args: ["from", "demo.d.ts", "--ns", "2x"],
      setup: (dir) => writeFileSync(join(dir, "demo.d.ts"), "export declare class Canvas {\n  draw(): void;\n}\n"),
      pattern: /the namespace '2x' is not a rho identifier/,
    },
    { command: "watch", args: ["missing.rho"], pattern: /error: 'missing\.rho' does not exist/ },
    { command: "help", args: ["zzz-also-bogus"], pattern: /error: unknown command 'zzz-also-bogus'/ },
  ];

  for (const { command, args, setup, pattern } of refusals) {
    const label = `rho ${command}${args.length > 0 ? ` ${args.join(" ")}` : ""} — exit 2 naming the refusal`;
    it(label, () =>
      inScratch((dir) => {
        setup?.(dir);
        const result = rhoIn(dir, command, ...args);
        assert.equal(result.status, 2, `stderr: ${result.stderr}`);
        assert.match(result.stderr, pattern);
      }),
    );
  }

  it("the matrix's commands are exactly the CLI's registered command list", () =>
    inScratch((dir) => {
      const page = rhoIn(dir, "help").stdout;
      // The command list's rows sit between "Commands:" and the blank line
      // before "Also:"; each reads "  rho <name><padding><summary>".
      const names = [];
      let inCommands = false;
      for (const line of page.split("\n")) {
        if (line === "Commands:") {
          inCommands = true;
          continue;
        }
        if (!inCommands) continue;
        if (line.trim() === "") break;
        const name = line.match(/^  rho (\S+)/)?.[1];
        if (name === undefined) break;
        names.push(name);
      }
      const tableCommands = [...new Set(refusals.map((row) => row.command))].sort();
      assert.deepEqual(tableCommands, names.sort(), "the matrix must cover every registered command");
    }));
});

describe("the failure-mode matrix — every command's stated failure class is a 1", { skip: loadSkip }, () => {
  // watch, dts, init, new and help state no 1 class their manual lets a test
  // reproduce deterministically: watch's 1 is "the watch cannot observe"
  // (no reproducible setup), dts's manual holds "the pass never fails the
  // build" (0 or 2 only), init/new/help carry 0 and 2 alone. The rows below
  // cover the commands whose manuals state a failure class.
  const failures = [
    {
      command: "build",
      args: ["bad.rho"],
      setup: (dir) => writeFileSync(join(dir, "bad.rho"), TYPE_ERROR),
      pattern: /error\[E\d{4}\]/,
    },
    {
      command: "run",
      args: ["trap.rho"],
      setup: (dir) => writeFileSync(join(dir, "trap.rho"), DIVISION_TRAP),
      pattern: /integer division fault/,
    },
    {
      // The run verdict class: the file compiles, the run itself fails.
      command: "test",
      args: ["fail.test.rho"],
      setup: (dir) => writeFileSync(join(dir, "fail.test.rho"), "fn main() -> i32 {\n  1\n}\n"),
      pattern: /main\(\) returned 1/,
      out: true,
    },
    {
      // --force takes the measurement past the quiet gate (whatever the
      // machine's load), so the protocol failure's 1 is deterministic here;
      // the gate's own 2 is pinned separately below, through its mock seam.
      command: "bench",
      args: ["--force", "silent.bench.rho"],
      setup: (dir) => writeFileSync(join(dir, "silent.bench.rho"), HELLO_MAIN),
      pattern: /speaks no bench lines/,
    },
    {
      command: "fmt",
      args: ["--check"],
      setup: (dir) => writeFileSync(join(dir, "u.rho"), UNFORMATTED),
      pattern: /unformatted/,
      out: true,
    },
    {
      command: "lint",
      args: ["m.rho"],
      setup: (dir) => writeFileSync(join(dir, "m.rho"), DOCLESS_PUB),
      pattern: /warning\[W0208\]/,
    },
    {
      command: "doc",
      args: ["bad.rho"],
      setup: (dir) => writeFileSync(join(dir, "bad.rho"), PARSE_ERROR),
      pattern: /error\[E\d{4}\]/,
    },
    {
      command: "package",
      args: [],
      setup: (dir) => writeProject(dir, TYPE_ERROR),
      pattern: /error\[E\d{4}\]/,
    },
    {
      command: "pack",
      args: [],
      setup: writeBareManifest,
      pattern: /error: source root 'src' does not exist/,
    },
    {
      command: "sync",
      args: ["--check"],
      setup: (dir) => writeProject(dir),
      pattern: /error: no package\.json beside rho\.toml/,
    },
    {
      command: "api",
      args: ["diff", "a.wasm", "b.wasm"],
      setup: (dir) => {
        const garbage = Buffer.from([0, 1, 2, 3]);
        writeFileSync(join(dir, "a.wasm"), garbage);
        writeFileSync(join(dir, "b.wasm"), garbage);
      },
      pattern: /'a\.wasm' carries no readable rho_abi section/,
    },
    {
      // The read split's other edge, on the module readers too: an
      // unreadable module is the compile lane's 1, not the usage
      // refusal's 2.
      command: "api",
      args: ["diff", "./locked.wasm", "./locked.wasm"],
      setup: (dir) => {
        writeFileSync(join(dir, "locked.wasm"), Buffer.from([0, 1, 2, 3]));
        chmodSync(join(dir, "locked.wasm"), 0o000);
      },
      pattern: /error: failed to read '\.\/locked\.wasm'/,
      skipRoot: true,
    },
    {
      command: "abi",
      args: ["g.wasm"],
      setup: (dir) => writeFileSync(join(dir, "g.wasm"), Buffer.from([0, 1, 2, 3])),
      pattern: /'g\.wasm' carries no readable rho_abi section/,
    },
    {
      command: "externs",
      args: ["from", "./locked.d.ts"],
      setup: (dir) => {
        writeFileSync(join(dir, "locked.d.ts"), "export declare class Canvas {\n  draw(): void;\n}\n");
        chmodSync(join(dir, "locked.d.ts"), 0o000);
      },
      pattern: /error: cannot read .*locked\.d\.ts/,
      skipRoot: true,
    },
  ];

  for (const { command, args, setup, pattern, out, skipRoot } of failures) {
    const label = `rho ${command}${args.length > 0 ? ` ${args.join(" ")}` : ""} — exit 1 naming the failure`;
    it(label, { skip: skipRoot && runningAsRoot }, () =>
      inScratch((dir) => {
        setup?.(dir);
        const result = rhoIn(dir, command, ...args);
        assert.equal(result.status, 1, `stderr: ${result.stderr}`);
        assert.match(out ? result.stdout : result.stderr, pattern);
      }),
    );
  }
});

describe("the exit-code edges: help pages, malformed manifests, missing vs unreadable, stdin, the bench gate", { skip: loadSkip }, () => {
  it("--help prints the manual and exits 0 — on a source command, a group command and the generator", () =>
    inScratch((dir) => {
      for (const args of [["check", "--help"], ["run", "--help"], ["api", "--help"], ["externs", "--help"], ["help"]]) {
        assert.equal(rhoIn(dir, ...args).status, 0, `rho ${args.join(" ")} — the manual is a 0`);
      }
    }));

  it("a malformed rho.toml is an operational failure — 1 naming the manifest's location, on every command that reads it", () => {
    const broken = "[package\nname = ";
    for (const [command, args] of [
      ["check", []],
      ["build", []],
      ["run", []],
      ["package", []],
      ["pack", []],
      ["sync", []],
    ]) {
      inScratch((dir) => {
        writeFileSync(join(dir, "rho.toml"), broken);
        const result = rhoIn(dir, command, ...args);
        assert.equal(result.status, 1, `rho ${command} against a malformed manifest — stderr: ${result.stderr}`);
        assert.match(result.stderr, /error: rho\.toml:\d+:\d+:/);
      });
    }
  });

  it("a missing input is the invocation's 2; an unreadable one is the compile lane's 1", { skip: runningAsRoot }, () =>
    inScratch((dir) => {
      const missing = rhoIn(dir, "check", "missing.rho");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /error: 'missing\.rho' does not exist/);

      writeFileSync(join(dir, "u.rho"), HELLO_MAIN);
      chmodSync(join(dir, "u.rho"), 0o000);
      const unreadable = rhoIn(dir, "check", "u.rho");
      assert.equal(unreadable.status, 1);
      assert.match(unreadable.stderr, /error: failed to read 'u\.rho': EACCES/);
    }));

  it("stdin names no source: the '-' input is refused as a flag, a 2 — stdin streams to a running program only", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "check", "-");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: unknown flag '-' for 'rho check'/);
    }));

  it("the bench quiet gate's 2 is the measurement's verdict — a loaded mocked gate refuses with the recipe's numbers", () =>
    inScratch((dir) => {
      // The gate's documented test seam (RHO_BENCH_GATE_MOCK, the same one
      // bench.test.mjs's gate legs drive): a mocked gate is never a
      // measurement, but its verdict — exit 2, nothing reported — is the
      // law's bench cell.
      writeFileSync(join(dir, "k.bench.rho"), HELLO_MAIN);
      const result = rhoEnvIn(dir, { RHO_BENCH_GATE_MOCK: "40/0.8" }, "bench");
      assert.equal(result.status, 2, `stderr: ${result.stderr}`);
      assert.match(result.stderr, /machine not quiet \(calibration 5\.00x, load 0\.80\)/);
      assert.match(result.stderr, /quiet bar is load < 1\.50/);
    }));
});
