/**
 * Tests of the host's MODE law at the CLI: the precedence
 * chain — an explicit option (--profile, --debug) > the profile the command's
 * mode maps to ([profiles.dev] for run/test, [profiles.release] for
 * build/package, layered over [build]) > [build] > the compiler defaults —
 * the file-mode law (a manifest above a named file is honored, or the run
 * says nothing because none applies), the warning law (release with debug on
 * warns; strict — RHO_STRICT=1 — errors; dev with debug = false is an INFO
 * line; "full" warns without a debugger's request), and the decision line
 * every automatic decision logs (mode, signal, profile).
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does; the overflow trap and the shadow stack are the observables for the
 * debug keys.
 *
 * A second block pins the release overflow opt-in:
 * `[build] overflow = "trap"` turns the i32/i64 `+`/`-`/`*` traps on in a
 * build that carries no other debug instrument, the default stays "wrap",
 * and the key rides the same profile layering as debug — [profiles.release]
 * overriding [build] for the release mode while the dev build keeps the
 * trap; the opt-in itself warns nothing.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPackage, STD_PKG_ROOT } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** The same, with one environment variable set. */
function rhoEnv(dir, env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir, env: { ...process.env, ...env } });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-mode-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A project scaffolded by hand: `[package]` with `name`, plus `extra`
 * appended, and the entry file's text given (SMALL when omitted).
 */
function makeProject(dir, name, extra = "", source = SMALL) {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\n${extra}`);
  writeFileSync(join(project, "src", "main.rho"), source);
  return project;
}

/** The declared standard library in a made project: install only (the
 * manifest's table the leg spells itself). */
function installStd(project) {
  installPackage(project, "@play-rho/std", STD_PKG_ROOT);
}

const SMALL = "fn main() -> i32 {\n  0\n}\n";

/** An overflow inside a function main calls — a frame the shadow stack keeps. */
const OVERFLOW = [
  "fn inner(x: i32) -> i32 {",
  "  let mut s = x;",
  ...Array.from({ length: 40 }, (_, k) => `  s += ${k + 1};`),
  "  let big = 2147483647;",
  "  s + big",
  "}",
  "",
  "fn main() -> i32 {",
  "  inner(2)",
  "}",
].join("\n");

/**
 * The same overflow, wrapped in a main whose own return is 0: the release
 * shape's wrapped result never becomes the process exit status, so the
 * opt-in's exit codes are the trap's alone. inner(2) computes
 * 2147483647 + 822, which wraps to -2147482827 — the check the release run
 * satisfies silently.
 */
const OVERFLOW_DISCARD = [
  "fn inner(x: i32) -> i32 {",
  "  let mut s = x;",
  ...Array.from({ length: 40 }, (_, k) => `  s += ${k + 1};`),
  "  let big = 2147483647;",
  "  s + big",
  "}",
  "",
  "fn main() -> i32 {",
  "  let keep = inner(2);",
  "  if keep == -2147482827 {",
  "    0",
  "  } else {",
  "    1",
  "  }",
  "}",
].join("\n");

describe("the host's mode decides debug", () => {
  it("run and test default to the dev profile when the manifest defines one; the decision line names mode, signal and profile", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[profiles.dev]\ndebug = true\n", OVERFLOW);
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1, "the debug build's overflow check traps");
      assert.match(
        run.stderr,
        /rho: rho run: mode dev \(command default\); profile 'dev' \(\[profiles\.dev\] over \[build\]\)/,
        "the automatic decision logs its mode, its signal and its profile",
      );
      assert.match(run.stderr, /error: integer overflow at src\/main\.rho:44:3/, "the debug trap names its site");
      assert.match(run.stderr, /at main \(src\/main\.rho:48:3\)/, "the shadow stack prints under the trap line");

      // The same law for test: the profile rides the group's build.
      writeFileSync(join(project, "src", "main.test.rho"), SMALL.replace("fn main", "fn main"));
      const test = rhoIn(project, "test");
      assert.match(
        test.stderr,
        /rho: rho test: mode dev \(command default\); profile 'dev' \(\[profiles\.dev\] over \[build\]\)/,
      );
      assert.equal(test.status, 0, test.stderr);
    }));

  it("a test file named directly honors the manifest found walking up from the file", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[profiles.dev]\ndebug = true\n", OVERFLOW);
      const run = rhoIn(project, "run", "src/main.rho");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /manifest rho\.toml above src\/main\.rho/, "the honoring names the manifest");
      assert.match(run.stderr, /integer overflow at src\/main\.rho:44:3/);
      assert.match(run.stderr, /at main \(src\/main\.rho:48:3\)/, "the shadow stack prints for a trap in file mode");
    }));

  it("file mode without a manifest stays silent and standalone (nothing resolved, nothing logged)", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "solo.rho"), OVERFLOW);
      const run = rhoIn(dir, "run", "solo.rho");
      assert.equal(run.stderr, "", "no manifest above the file, nothing to resolve, nothing to say");
      assert.doesNotMatch(run.stdout + run.stderr, /integer overflow/, "the release shape wraps: no overflow trap");
    }));

  it("--debug is the one-off flag on run, test and build, over every manifest layer", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[build]\ndebug = false\n", OVERFLOW);
      const run = rhoIn(project, "run", "--debug");
      assert.equal(run.status, 1, "the flag turns the debug build on over [build] debug = false");
      assert.match(run.stderr, /debug = true \(explicit option\)/, "the decision line names the explicit override");
      assert.match(run.stderr, /integer overflow at src\/main\.rho:44:3/);
      const build = rhoIn(project, "build", "--debug");
      assert.equal(build.status, 0, build.stderr);
      // The built module keeps the checks: running it traps.
      const runBuilt = rhoIn(project, "run", "target/app/app.wasm");
      assert.equal(runBuilt.status, 1, "the built module carries the overflow check");
      // --debug shapes compilation, so it refuses on a prebuilt module.
      const refuse = rhoIn(project, "run", "target/app/app.wasm", "--debug");
      assert.equal(refuse.status, 2);
      assert.match(refuse.stderr, /error: --debug shapes compilation/);
    }));

  it("build defaults to release: [build] debug = true is a WARNING naming the cost and the fix; RHO_STRICT=1 makes it an error", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[build]\ndebug = true\n");
      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr);
      assert.match(
        build.stderr,
        /rho: warning: release build with debug = true — .*set debug = false in \[profiles\.release\] or drop the override/,
        "the release warning names the cost and the fix",
      );
      // The run of the same project is a dev command: no warning, the debug
      // build runs (its overflow checks armed).
      const run = rhoIn(project, "run");
      assert.doesNotMatch(run.stderr, /warning/, "a dev command over the same manifest warns nothing");
      // strict: the option's environment spelling fails the build.
      const strict = rhoEnv(project, { RHO_STRICT: "1" }, "build");
      assert.equal(strict.status, 1, "RHO_STRICT=1 fails the build");
      assert.match(strict.stderr, /error: rho: release build with debug = true/);
      assert.match(strict.stderr, /set debug = false in \[profiles\.release\] or drop the override/);
    }));

  it("release with alloc-log or coverage warns the same way; \"full\" warns without a debugger's request", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[build]\nalloc-log = true\ncoverage = true\ndebug = \"full\"\n");
      const build = rhoIn(project, "build");
      assert.match(build.stderr, /rho: warning: release build with debug = "full"/);
      assert.match(build.stderr, /rho: warning: release build with alloc-log = true/);
      assert.match(build.stderr, /rho: warning: release build with coverage = true/);
      assert.match(
        build.stderr,
        /debug = "full" is the instrumented debugger build — .*request it from a debugger \(the DAP adapter, the playground debugger\), never from a mode/,
        '"full" warns in any mode: a debugger requests it, never a mode',
      );
    }));

  it("dev with debug = false is an INFO line", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[profiles.dev]\ndebug = false\n");
      const run = rhoIn(project, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.match(
        run.stderr,
        /rho: dev build with debug = false — the overflow traps and the shadow call stack are off/,
        "the INFO line names the dev shape",
      );
    }));

  it("[profiles.release] layers over [build] for the release-defaulting commands, and leaves run/test alone", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[build]\ninitial-pages = 2\n\n[profiles.release]\ninitial-pages = 4\n");
      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stderr, /profile 'release' \(\[profiles\.release\] over \[build\]\)/);
      // 4 pages: the profile's initial, layered over [build] (the memory
      // section's minimum page count is the observable; the profiles suite
      // owns the memory-law details).
      const wasm = readFileSync(join(project, "target", "app", "app.wasm"));
      assert.ok(wasm.length > 0);
      const run = rhoIn(project, "run");
      assert.doesNotMatch(run.stderr, /profile 'release'/, "run maps to dev, not release");
    }));

  it("bench defaults to the release profile when the manifest defines one — the decision line names it before the gate speaks", () =>
    inScratch((dir) => {
      const project = makeProject(dir, "app", "[profiles.release]\ninitial-pages = 4\n");
      writeFileSync(
        join(project, "fib.bench.rho"),
        [
          'import "std/bench";',
          "",
          "fn main() -> i32 {",
          '  let r = bench.bench("fib", 10, fn() -> unit {',
          "    let x = 1;",
          "  });",
          "  println(bench.summarize(r));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      // A loaded machine (or any refusal past the decision line) does not
      // hide the mode: the INFO line prints while the build options resolve,
      // before the quiet gate and the search speak.
      const bench = rhoIn(project, "bench");
      assert.match(
        bench.stderr,
        /rho: rho bench: mode release \(command default\); profile 'release' \(\[profiles\.release\] over \[build\]\)/,
        bench.stderr + bench.stdout,
      );
    }));

  it("rho test runs under the dev profile when one exists — the profile's keys shape the tests' compiles", () =>
    inScratch(async (dir) => {
      // A distinguishing key: [profiles.dev] turns the SIMD surface off, so
      // a SIMD-calling test compiles under test (dev profile) and fails,
      // while the release-defaulting build keeps the surface and compiles.
      const project = makeProject(
        dir,
        "simi",
        "[profiles.dev]\nfeatures = []\n\n[dependencies]\nstd = { package = \"@play-rho/std\", version = \"^0.1.0\" }\n",
        [
          "fn main() -> i32 {",
          "  let v = 1.0f32.f32x4Splat();",
          "  let lane = v.f32x4ExtractLane(0);",
          "  if lane == 1.0 { 0 } else { 1 }",
          "}",
        ].join("\n"),
      );
      installStd(project);
      writeFileSync(
        join(project, "src", "simd.test.rho"),
        [
          "// title: simd needs the tier",
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let s = test.suiteNew();",
          "  let v = 1.0f32.f32x4Splat();",
          "  let lane = v.f32x4ExtractLane(0);",
          '  let s = test.eqF32(s, "splat", lane, 1.0);',
          "  if test.failed(s) { println(test.report(s)); }",
          "  test.exitCode(s)",
          "}",
          "",
        ].join("\n"),
      );
      const test = rhoIn(project, "test", "--list");
      assert.equal(test.status, 0, test.stderr);
      const run = rhoIn(project, "test");
      assert.equal(run.status, 1, "the dev profile's features = [] rejects the SIMD call at its site (E0213)");
      assert.match(run.stderr, /E0213/, "the refusal names the feature-disabled code");
      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr, "the release-defaulting build keeps the SIMD surface");
    }));

  it("an explicit --profile beats the mode mapping, and its unknown name is the clean error", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[profiles.staging]\ndebug = true\n", OVERFLOW);
      const run = rhoIn(project, "run", "--profile", "staging");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /mode dev \(--profile staging\); profile 'staging'/, "the explicit selection is named");
      assert.match(run.stderr, /integer overflow/);
      const bad = rhoIn(project, "run", "--profile", "nope");
      assert.equal(bad.status, 2);
      assert.match(bad.stderr, /error: unknown profile 'nope' — rho\.toml defines: 'staging'/);
    }));

  it("a raw vite-style profile name (staging) is selected by the plugins, not the CLI — the CLI maps only dev/release", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "[profiles.staging]\ndebug = true\n", OVERFLOW);
      // No [profiles.dev]: run maps to dev, finds nothing, [build] alone —
      // silent, no traps (the release shape wraps through the arithmetic).
      const run = rhoIn(project, "run");
      assert.equal(run.stderr, "", "no [profiles.dev] table, nothing selected, nothing said");
      assert.doesNotMatch(run.stderr, /integer overflow/, "the release shape wraps: no trap");
    }));
});

describe("the release overflow opt-in rides the same precedence", () => {
  it("[build] overflow = \"trap\" traps in every mode with the located record and no other instrument", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", '[build]\noverflow = "trap"\n', OVERFLOW_DISCARD);
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1, "the opt-in's overflow check traps");
      assert.match(run.stderr, /error: integer overflow at src\/main\.rho:44:3/, "the record is located");
      assert.doesNotMatch(
        run.stderr,
        /at main \(src\/main\.rho:48:3\)/,
        "no shadow stack prints: the debug carry stays off",
      );
      assert.doesNotMatch(run.stderr, /rho: warning:/, "the opt-in is the deliberate production setting, not a warned shape");

      // The release-mode build carries the check too: the built module
      // traps when run, still without the shadow stack.
      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr);
      const runBuilt = rhoIn(project, "run", "target/app/app.wasm");
      assert.equal(runBuilt.status, 1, "the built module carries the check");
      assert.match(runBuilt.stderr, /integer overflow/);
      assert.doesNotMatch(runBuilt.stderr, /at main \(/);
    }));

  it("the default stays the wasm wrap law: the same project without the key runs clean", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", "", OVERFLOW_DISCARD);
      const run = rhoIn(project, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.doesNotMatch(run.stdout + run.stderr, /integer overflow/, "the release shape wraps: no trap");
      // The explicit "wrap" spelling is the same law.
      const spelled = makeProject(dir, "app2", '[build]\noverflow = "wrap"\n', OVERFLOW_DISCARD);
      const runSpelled = rhoIn(spelled, "run");
      assert.equal(runSpelled.status, 0, runSpelled.stderr);
    }));

  it("[profiles.release] overflow = \"wrap\" overrides [build] for the release mode; the dev build keeps the trap", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", '[build]\noverflow = "trap"\n\n[profiles.release]\noverflow = "wrap"\n', OVERFLOW_DISCARD);
      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stderr, /profile 'release' \(\[profiles\.release\] over \[build\]\)/, "the decision names the profile");
      const runBuilt = rhoIn(project, "run", "target/app/app.wasm");
      assert.equal(runBuilt.status, 0, "the release build wraps: the profile overrode [build]");
      // Dev mode maps to [profiles.dev], absent here — [build] stands, traps.
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1, "the dev build carries [build]'s trap");
      assert.match(run.stderr, /integer overflow at src\/main\.rho:44:3/);
    }));

  it("a release build with debug = true still warns; the overflow opt-in does not join the warning law", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "app", '[build]\ndebug = true\noverflow = "trap"\n', OVERFLOW_DISCARD);
      const build = rhoIn(project, "build");
      assert.equal(build.status, 0, build.stderr);
      assert.match(
        build.stderr,
        /rho: warning: release build with debug = true — /,
        "the debug warning still fires",
      );
      const warnings = build.stderr.split("\n").filter((line) => line.startsWith("rho: warning:"));
      assert.equal(warnings.length, 1, `the opt-in itself warns nothing:\n${build.stderr}`);
    }));
});
