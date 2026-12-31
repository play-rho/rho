/**
 * Black-box tests of the CLI developer-experience verbs and flags:
 * `rho test --filter` / `-q`, `rho fmt --diff`, the `rho check` error tally,
 * and the scaffold's smoke test and README. Each run starts the built CLI as
 * a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareStdDependency } from "./std-fixture.mjs";
import { VERSION } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so search and discovery see that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-dx-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A directory of three test files: two titled, one plain — the filter corpus. */
function writeFilterCorpus(dir) {
  declareStdDependency(dir);
  writeFileSync(
    join(dir, "alpha.test.rho"),
    '// title: Alpha sums\nimport "std/test";\n\nfn main() -> i32 {\n  let mut s = test.suite();\n  s.eq( "alpha", 4, 2 + 2);\n  if s.failed() {\n    println(s.report());\n  }\n  s.exitCode()\n}\n',
  );
  // The failing one: the check records into the suite, main returns the
  // suite's exit code, and the run exits nonzero.
  writeFileSync(
    join(dir, "beta.test.rho"),
    '// title: Beta fails\nimport "std/test";\n\nfn main() -> i32 {\n  let mut s = test.suite();\n  s.eq( "beta", 5, 2 + 2);\n  if s.failed() {\n    println(s.report());\n  }\n  s.exitCode()\n}\n',
  );
  writeFileSync(join(dir, "plain.test.rho"), "fn main() -> i32 {\n  0\n}\n");
}

describe("rho test --filter", () => {
  it("runs only the tests whose name or path contains the filter, counting the rest as filtered out", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);

      // By title, case-sensitively spelled but matched case-insensitively.
      const byTitle = rhoIn(dir, "test", "--filter", "alpha");
      assert.equal(byTitle.status, 0, byTitle.stdout + byTitle.stderr);
      assert.equal(byTitle.stdout, "✔ Alpha sums\n1 passed, 0 failed, 2 filtered out\n");

      // By path when the file carries no title.
      const byPath = rhoIn(dir, "test", "--filter", "plain.test");
      assert.equal(byPath.status, 0, byPath.stdout + byPath.stderr);
      assert.equal(byPath.stdout, "✔ plain.test.rho\n1 passed, 0 failed, 2 filtered out\n");
    }));

  it("matches the title case-insensitively", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const result = rhoIn(dir, "test", "--filter", "ALPHA SUMS");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "✔ Alpha sums\n1 passed, 0 failed, 2 filtered out\n");
    }));

  it("ORs repeated filters", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const result = rhoIn(dir, "test", "--filter", "alpha", "--filter", "plain");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        result.stdout,
        "✔ Alpha sums\n✔ plain.test.rho\n2 passed, 0 failed, 1 filtered out\n",
      );
    }));

  it("a filtered failing test still fails the run", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const result = rhoIn(dir, "test", "--filter", "beta");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ Beta fails — main() returned 1\n0 passed, 1 failed, 2 filtered out\n");
    }));

  it("a filter matching nothing is an error naming every filter and the search size", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const one = rhoIn(dir, "test", "--filter", "zzz");
      assert.equal(one.status, 2);
      assert.equal(one.stderr, "error: no test name or path matches --filter 'zzz' (3 test files searched)\n");
      assert.equal(one.stdout, "");

      const many = rhoIn(dir, "test", "--filter", "zzz", "--filter", "yyy");
      assert.equal(many.status, 2);
      assert.equal(
        many.stderr,
        "error: no test name or path matches --filter 'zzz', --filter 'yyy' (3 test files searched)\n",
      );
    }));

  it("--list lists only the matching files, and no match fails there too", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const listed = rhoIn(dir, "test", "--list", "--filter", "alpha");
      assert.equal(listed.status, 0);
      assert.equal(listed.stdout, "alpha.test.rho\n");

      const none = rhoIn(dir, "test", "--list", "--filter", "zzz");
      assert.equal(none.status, 2);
      assert.equal(none.stderr, "error: no test name or path matches --filter 'zzz' (3 test files searched)\n");
    }));

  it("filters apply to explicit paths too", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const result = rhoIn(dir, "test", ".", "--filter", "beta");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ Beta fails — main() returned 1\n0 passed, 1 failed, 2 filtered out\n");
    }));
});

describe("rho test -q/--quiet", () => {
  it("an all-passing quiet run prints only the summary", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      rmSync(join(dir, "beta.test.rho"));
      const result = rhoIn(dir, "test", "-q");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "2 passed, 0 failed\n");
    }));

  it("a quiet run keeps the failing lines and the summary, and exits 1", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const result = rhoIn(dir, "test", "-q");
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout,
        "✘ Beta fails — main() returned 1\n2 passed, 1 failed\n",
      );
    }));

  it("--quiet is the same flag", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      rmSync(join(dir, "beta.test.rho"));
      const result = rhoIn(dir, "test", "--quiet");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "2 passed, 0 failed\n");
    }));

  it("-Q is refused, naming the accepted flags", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "test", "-Q");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: unknown flag '-Q' for 'rho test'/);
      assert.match(result.stderr, /accepted flags: --wasmtime, --list, --filter <S>, --timeout <seconds>, --coverage, --lcov <file>(, --reporter <human\|junit\|json>)?, -q\/--quiet/);
    }));

  it("an empty filter value is a clean error", () =>
    inScratch((dir) => {
      writeFilterCorpus(dir);
      const result = rhoIn(dir, "test", "--filter", "");
      assert.equal(result.status, 2);
      assert.equal(result.stderr, "error: --filter needs a non-empty substring\n");
    }));
});

describe("rho fmt --diff", () => {
  const DIRTY = "fn main() -> i32 {\n    let x=1;\n  x\n}\n";
  const CLEAN = "fn main() -> i32 {\n  let x = 1;\n  x\n}\n";

  it("prints the unified diff of what would change, writes nothing, exits 1", () =>
    inScratch((dir) => {
      const file = join(dir, "ugly.rho");
      writeFileSync(file, DIRTY);
      const result = rho("fmt", "--diff", file);
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout,
        ["--- " + file, "+++ " + file, "@@ -1,4 +1,4 @@", " fn main() -> i32 {", "-    let x=1;", "+  let x = 1;", "   x", " }", ""].join("\n"),
      );
      assert.equal(readFileSync(file, "utf8"), DIRTY, "--diff must not write");
    }));

  it("a hunk below the top of the file prints its own lines, not the file's first ones", () =>
    inScratch((dir) => {
      // The change sits on line 8: the hunk header counts the four leading
      // unchanged lines, and the body must walk from there too (the seed law).
      const file = join(dir, "deep.rho");
      const deep =
        "fn main() -> i32 {\n" +
        "  let a = 1;\n" +
        "  let b = 2;\n" +
        "  let d = 4;\n" +
        "  let e = 5;\n" +
        "  let f = 6;\n" +
        "  let g = 7;\n" +
        "  let c = [1, 2, 3, ];\n" +
        "  a + b + c[0]\n" +
        "}\n";
      writeFileSync(file, deep);
      const result = rho("fmt", "--diff", file);
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout,
        [
          "--- " + file,
          "+++ " + file,
          "@@ -5,6 +5,6 @@",
          "   let e = 5;",
          "   let f = 6;",
          "   let g = 7;",
          "-  let c = [1, 2, 3, ];",
          "+  let c = [1, 2, 3];",
          "   a + b + c[0]",
          " }",
          "",
        ].join("\n"),
      );
    }));

  it("prints nothing and exits 0 for a formatted file", () =>
    inScratch((dir) => {
      const file = join(dir, "clean.rho");
      writeFileSync(file, CLEAN);
      const result = rho("fmt", "--diff", file);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }));

  it("--check --diff is check mode with the diff on stderr", () =>
    inScratch((dir) => {
      const file = join(dir, "ugly.rho");
      writeFileSync(file, DIRTY);
      const result = rho("fmt", "--check", "--diff", file);
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        [
          "--- " + file,
          "+++ " + file,
          "@@ -1,4 +1,4 @@",
          " fn main() -> i32 {",
          "-    let x=1;",
          "+  let x = 1;",
          "   x",
          " }",
          `${file}: not formatted`,
          "",
        ].join("\n"),
      );
      assert.equal(result.stdout, "", "--check --diff keeps stdout to itself");
      assert.equal(readFileSync(file, "utf8"), DIRTY, "--check --diff must not write");
    }));

  it("--check --diff on a formatted file is quiet and green", () =>
    inScratch((dir) => {
      const file = join(dir, "clean.rho");
      writeFileSync(file, CLEAN);
      const result = rho("fmt", "--check", "--diff", file);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }));

  it("a batch run prints one diff per file and the --check summary, writing nothing", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a.rho"), CLEAN);
      writeFileSync(join(dir, "b.rho"), DIRTY);
      const result = rhoIn(dir, "fmt", "--diff", ".");
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout,
        [
          "--- b.rho",
          "+++ b.rho",
          "@@ -1,4 +1,4 @@",
          " fn main() -> i32 {",
          "-    let x=1;",
          "+  let x = 1;",
          "   x",
          " }",
          "1 formatted, 1 unformatted",
          "",
        ].join("\n"),
      );
      assert.equal(readFileSync(join(dir, "b.rho"), "utf8"), DIRTY, "--diff must not write");
    }));

  it("a batch --check --diff puts the diffs on stderr and the check lines on stdout", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "a.rho"), CLEAN);
      writeFileSync(join(dir, "b.rho"), DIRTY);
      const result = rhoIn(dir, "fmt", "--check", "--diff", ".");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "unformatted: b.rho\n1 formatted, 1 unformatted\n");
      assert.equal(
        result.stderr,
        [
          "--- b.rho",
          "+++ b.rho",
          "@@ -1,4 +1,4 @@",
          " fn main() -> i32 {",
          "-    let x=1;",
          "+  let x = 1;",
          "   x",
          " }",
          "",
        ].join("\n"),
      );
      assert.equal(readFileSync(join(dir, "b.rho"), "utf8"), DIRTY, "--check --diff must not write");
    }));

  it("an unplaced comment fails a single-file --diff the way it fails --check", () =>
    inScratch((dir) => {
      // An interior block comment the formatter would have to move: the file
      // stays alone, no diff is offered, and the run fails like --check's.
      const file = join(dir, "interior.rho");
      const interior = "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  x\n}\n";
      writeFileSync(file, interior);
      const result = rho("fmt", "--diff", file);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /left unchanged, 1 comment\(s\) sit where the formatter would have to move them/);
      assert.equal(readFileSync(file, "utf8"), interior);
    }));
});

describe("rho check error tally", () => {
  it("a failed check closes with a per-file tally", () =>
    inScratch((dir) => {
      const file = join(dir, "errs.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  let x: i32 = "s";\n  let y: bool = 3;\n  0\n}\n');
      const result = rho("check", file);
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes("2 errors in 1 file:\n  " + file + ": 2\n"), result.stderr);
    }));

  it("the tally lists every erroring file in first-appearance order", () =>
    inScratch((dir) => {
      // The root carries one error, its import two: the diagnostics — and so
      // the tally — run root first, import second.
      writeFileSync(
        join(dir, "main.rho"),
        'import "helper";\n\nfn main() -> i32 {\n  let bad: bool = 5;\n  helper.f(1)\n}\n',
      );
      writeFileSync(join(dir, "helper.rho"), 'pub fn f(x: i32) -> i32 {\n  let s: string = 3;\n  x + "no"\n}\n');
      const result = rho("check", join(dir, "main.rho"));
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.endsWith(
          `3 errors in 2 files:\n  ${join(dir, "main.rho")}: 1\n  ${join(dir, "helper.rho")}: 2\n`,
        ),
        result.stderr,
      );
    }));

  it("a cascade's tally splits roots from downstream errors", () =>
    inScratch((dir) => {
      // One root — the imported module's bad return type — poisons the call
      // the match scrutinees, and the arm's binding use is marked downstream.
      // The header says so; the per-file lines still count every error where
      // it sits.
      writeFileSync(
        join(dir, "main.rho"),
        'import "events";\n\nfn main() -> i32 {\n  match events.load() {\n    events.Loaded(evs) => evs,\n    events.Empty => 0,\n  }\n}\n',
      );
      writeFileSync(
        join(dir, "events.rho"),
        "pub enum Event {\n  Loaded(i32),\n  Empty,\n}\n\npub fn load() -> Evnt {\n  return Event.Empty;\n}\n",
      );
      const result = rho("check", join(dir, "main.rho"));
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(
          `2 errors in 2 files (1 root, 1 downstream):\n  ${join(dir, "events.rho")}: 1\n  ${join(dir, "main.rho")}: 1\n`,
        ),
        result.stderr,
      );
    }));

  it("a failed destructuring let's cascade splits the tally the same way", () =>
    inScratch((dir) => {
      // The other shape in the family: one root (the bad return type) starves
      // a destructuring `let` of its tuple, and the two lost uses are marked
      // downstream. The header counts them as followers; the per-file lines
      // still count every error where it sits.
      writeFileSync(
        join(dir, "main.rho"),
        'enum E { Loaded(i32), Empty }\nfn load() -> Bogus {\n  return E.Empty;\n}\nfn main() -> i32 {\n  let (a, b) = load();\n  a + b\n}\n',
      );
      const result = rho("check", join(dir, "main.rho"));
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(`3 errors in 1 file (1 root, 2 downstream):\n  ${join(dir, "main.rho")}: 3\n`),
        result.stderr,
      );
    }));

  it("--diagnostics json leaves the tally out", () =>
    inScratch((dir) => {
      const file = join(dir, "errs.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  let x: i32 = "s";\n  0\n}\n');
      const result = rho("check", "--diagnostics", "json", file);
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stderr, /errors? in \d+ files?/);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.length, 1);
      assert.equal(parsed[0].code, "E0208");
    }));

  it("a passing check prints no tally", () =>
    inScratch((dir) => {
      const file = join(dir, "fine.rho");
      writeFileSync(file, "fn main() -> i32 {\n  0\n}\n");
      const result = rho("check", file);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, file + ": ok\n");
    }));
});

describe("the scaffold's smoke test and README", () => {
  it("a fresh scaffold's rho test passes out of the box and the README names the project", () =>
    inScratch((dir) => {
      const init = rhoIn(dir, "init", "boxed");
      assert.equal(init.status, 0, init.stderr);
      const project = join(dir, "boxed");

      // The smoke test: green the moment the project exists.
      const test = rhoIn(project, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.equal(test.stdout, "✔ smoke — the scaffold compiles and runs\n1 passed, 0 failed\n");

      // The smoke test is formatter-clean and byte-pinned.
      assert.equal(rhoIn(project, "fmt", "--check", "src").status, 0);
      assert.equal(
        readFileSync(join(project, "src", "main.test.rho"), "utf8"),
        [
          "// title: smoke — the scaffold compiles and runs",
          "",
          "// A test's verdict is its run's exit status: main returns 0 when the",
          "// checks passed, 1 with the failure printed when one did not.",
          "// Expectations live in code, never in comment headers. This scaffold",
          "// declares no dependency, so the checks are plain code; the std/test",
          "// suite is the shape once a project declares the standard library.",
          "fn main() -> i32 {",
          "  if 2 + 2 != 4 {",
          '    println("smoke: want 4, got a different sum");',
          "    return 1;",
          "  }",
          "  0",
          "}",
          "",
        ].join("\n"),
      );

      // The README names the project and the commands.
      const readme = readFileSync(join(project, "README.md"), "utf8");
      assert.ok(readme.startsWith("# boxed\n"), readme);
      for (const verb of ["rho run", "rho test", "rho check", "rho fmt", "rho build", "rho package"]) {
        assert.ok(readme.includes(`\`${verb}\``), `README should name '${verb}'`);
      }

      // The smoke test rides in no archive: packaging ships reachable sources only.
      const packed = rhoIn(project, "package");
      assert.equal(packed.status, 0, packed.stderr);
      assert.match(packed.stdout, /\(3 entries, \d+ bytes\)\n/);
      // The run law rides the artifact's own announcement: the unpacked
      // archive is a project, and the shipped module runs as it stands.
      assert.match(
        packed.stdout,
        /unpack it anywhere and 'rho run' the project it becomes — or the shipped module as it stands: 'rho run boxed\.wasm'\n$/,
      );
    }));

  it("--force adds the missing scaffold files and keeps the visitor's", () =>
    inScratch((dir) => {
      const project = join(dir, "keeper");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "README.md"), "mine.\n");
      const forced = rhoIn(dir, "init", "keeper", "--force");
      assert.equal(forced.status, 0, forced.stderr);
      assert.match(forced.stdout, /kept .*README\.md/);
      assert.match(forced.stdout, /created .*src[/\\]main\.test\.rho/);
      assert.equal(readFileSync(join(project, "README.md"), "utf8"), "mine.\n");
    }));
});

describe("help names the new verbs", () => {
  it("the pages carry --filter, --timeout, -q and --diff with their laws", () => {
    const testPage = rho("help", "test");
    assert.ok(
      testPage.stdout.includes("test [paths...] [--list] [--filter S] [--timeout S] [--coverage] [--lcov f] [--reporter human|junit|json] [-q] [--serial-transcripts dir] [--webcodecs-transcripts dir] [--webgl-transcripts dir] [--webgpu-transcripts dir] [--midi-transcripts dir] [--wasmtime]"),
      testPage.stdout,
    );
    assert.match(testPage.stdout, /--reporter <human\|junit\|json>.*JUnit XML/);
    assert.ok(testPage.stdout.includes("Usage: rho test [paths...]"), testPage.stdout);
    assert.match(testPage.stdout, /--filter S.*keep tests whose title \(the \/\/ title:\) or path contains S/);
    assert.match(testPage.stdout, /repeatable; matching nothing is an error/);
    assert.match(testPage.stdout, /--timeout S.*default 60; 0 disables/);
    assert.match(testPage.stdout, /--coverage.*per-statement counters/);
    assert.match(testPage.stdout, /--lcov <file>.*LCOV tracefile/);
    assert.match(testPage.stdout, /-q, --quiet.*drop the passing lines/);

    const fmtPage = rho("help", "fmt");
    assert.match(fmtPage.stdout, /--diff.*print the unified diff of what would change/);
    assert.match(fmtPage.stdout, /--check --diff together is the CI shape: the check summary stays on stdout, the diff rides stderr/);

    const checkPage = rho("help", "check");
    assert.match(checkPage.stdout, /--diagnostics json.*JSON array on stdout/);
    assert.match(checkPage.stdout, /the usual per-file error tally on stderr is left out/);
  });

  it("the command list names `rho help` and the pages name the project modes of check and doc", () => {
    const help = rho("--help");
    assert.ok(help.stdout.includes("rho help"), help.stdout);
    // The pages name every command that has a project mode — check and doc
    assert.match(rho("help", "check").stdout, /checks the entry's import closure/);
    assert.match(rho("help", "doc").stdout, /the enclosing \(or named\) project/);
  });
});

describe("the per-command manuals (`rho help <cmd>`, `rho <cmd> --help`)", () => {
  /** Every command the command list names. */
  function listCommands() {
    const help = rho("--help");
    const names = [];
    for (const line of help.stdout.split("\n")) {
      const match = /^  rho ([a-z]+)( {2}| —)/.exec(line);
      if (match && match[1] !== "version") names.push(match[1]);
    }
    return [...new Set(names)];
  }

  it("every command in the command list has a manual, and --help is its alias", () => {
    for (const name of listCommands()) {
      const viaHelp = rho("help", name);
      assert.equal(viaHelp.status, 0, `rho help ${name} must exit 0: ${viaHelp.stderr}`);
      assert.ok(viaHelp.stdout.includes(`Usage: rho ${name}`), viaHelp.stdout);
      // The same manual behind `rho <cmd> --help`, in any flag position.
      const viaFlag = rho(name, "--help");
      assert.equal(viaFlag.status, 0, `rho ${name} --help must exit 0: ${viaFlag.stderr}`);
      assert.equal(viaFlag.stdout, viaHelp.stdout, `rho ${name} --help must print the same manual`);
      const viaFlagLast = rho(name, "-h");
      assert.equal(viaFlagLast.stdout, viaHelp.stdout, `rho ${name} -h must print the same manual`);
    }
  });

  it("a command's page carries only that command's material and the pointer back", () => {
    const run = rho("help", "run");
    assert.match(run.stdout, /stdin streams to the program as readLine\(\) pulls it/);
    assert.match(run.stdout, /--extern/);
    assert.doesNotMatch(run.stdout, /Format \*\.rho files in place/);
    assert.doesNotMatch(run.stdout, /the publishable library set/);
    assert.match(run.stdout, /See 'rho --help' for the command list\./);

    const build = rho("help", "build");
    assert.match(build.stdout, /--diagnostics json/);
    assert.match(build.stdout, /the publishable library set/);
    assert.doesNotMatch(build.stdout, /Run \*\.test\.rho files/);
  });

  it("a page names the flags the usage line spells", () => {
    // The drift guard: `rho help test` says --filter; `rho help fmt` says
    // --diff; `rho help doc` says --out (spelled like the README does).
    assert.match(rho("help", "test").stdout, /--filter S/);
    assert.match(rho("help", "fmt").stdout, /--diff/);
    assert.match(rho("help", "doc").stdout, /--out <file>/);
    assert.match(rho("help", "init").stdout, /A non-empty directory refuses without --force/);
  });

  it("`rho help` with no topic is the command list; an unknown topic names the known ones", () => {
    const bare = rho("help");
    assert.equal(bare.status, 0);
    assert.equal(bare.stdout, rho("--help").stdout);

    const unknown = rho("help", "frobnicate");
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stdout, "");
    // The list is the CLI's own registry order; the dependency-surface
    // landing registered add, remove and deps, and the pin carries them
    // exactly where `rho help` prints them (between new and package).
    assert.match(unknown.stderr, /error: unknown command 'frobnicate' — 'rho help' knows: build, api, abi, check, dts, run, watch, test, bench, fmt, lint, doc, externs, init, new, add, remove, deps, package, pack, sync, help/);
  });

  it("an unknown command points at help on stderr and keeps stdout clean", () => {
    const unknown = rho("frobnicate");
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stdout, "", "the usage dump rides stderr, so stdout-parsing scripts stay clean");
    assert.match(unknown.stderr, /error: unknown command 'frobnicate'/);
    assert.match(unknown.stderr, /run 'rho help <command>' for a command's manual/);
    assert.match(unknown.stderr, /Usage:/);
    assert.match(unknown.stderr, /  rho build/);
  });

  it("`rho version` and `rho -v` are the version, like --version and -V", () => {
    for (const flag of ["version", "-v", "-V", "--version"]) {
      const result = rho(flag);
      assert.equal(result.status, 0, flag);
      assert.equal(result.stdout, `rho ${VERSION}\n`);
    }
  });
});

const OK_MAIN = "fn main() -> i32 {\n  0\n}\n";

describe("the missing input path's did-you-mean", () => {
  it("a typo'd source path names the real sibling, at exit 2", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.rho"), OK_MAIN);
      const result = rhoIn(dir, "check", "src/mainn.rho");
      assert.equal(result.status, 2);
      assert.equal(result.stderr, "error: 'src/mainn.rho' does not exist — did you mean 'src/main.rho'?\n");
      // The same cure at every source-reading arm: run names the project's
      // mode line on stdout and the same refusal on stderr.
      const run = rhoIn(dir, "run", "src/mainn.rho");
      assert.equal(run.status, 2);
      assert.match(run.stderr, /'src\/mainn\.rho' does not exist — did you mean 'src\/main\.rho'\?/);
      // The path-searching commands take the same words for a directory
      // root (a typo'd directory is the same failure class).
      const fmt = rhoIn(dir, "fmt", "srcx");
      assert.equal(fmt.status, 2);
      assert.equal(fmt.stderr, "error: 'srcx' does not exist — did you mean 'src'?\n");
    }));

  it("no near candidate keeps the plain refusal; a flag-like path never suggests", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.rho"), OK_MAIN);
      // Nothing in src sits within the suggestion distance of 'zzzzzz.rho'.
      const plain = rhoIn(dir, "check", "src/zzzzzz.rho");
      assert.equal(plain.status, 2);
      assert.equal(plain.stderr, "error: 'src/zzzzzz.rho' does not exist\n");
      // A token past `--` that starts with '-' is a misparsed flag's shape,
      // not a typo'd path: the exact refusal, never a file suggestion.
      writeFileSync(join(dir, "-main.rho"), OK_MAIN);
      const flagLike = rhoIn(dir, "run", "--", "-mainn.rho");
      assert.equal(flagLike.status, 2);
      assert.equal(flagLike.stderr, "error: '-mainn.rho' does not exist\n");
    }));
});
