/**
 * Black-box tests of the leak exit check: `rho run` and `rho test` read the
 * module's live-object counter after a main that returned, and a non-zero
 * count fails the run — the report the leak histogram renders (the type and
 * the allocation site per object) printed under the failing line, the fix
 * note naming the weak reference that breaks a cycle. `[build] allow-leaks
 * = true` turns the check off for the builds that mean it (a daemon that
 * never drops, a fixture that leaks on purpose) and the setting rides the
 * module's `rho_abi` record, so a prebuilt module keeps its opt-out. The
 * external wasmtime engine exposes no counter, so its runs skip the check.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const compiler = await import("../../compiler/dist/src/index.js");

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI inside `dir` (project mode resolves the manifest from cwd). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-leak-fail-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The recorded capability names of a built module (its rho_abi section). */
function capabilitiesOf(wasmPath) {
  return compiler.readRhoAbi(readFileSync(wasmPath))?.capabilities ?? [];
}

const OPTION_CYCLE = `// title: cycle — two nodes linked through an Option payload
struct Node { peer: Option[Node] }
fn main() -> i32 {
  let mut a = Node { peer: None };
  let mut b = Node { peer: None };
  a.peer = Some(b);
  b.peer = Some(a);
  0
}
`;

const BODY_ONLY = `struct Node { peer: Option[Node] }
fn main() -> i32 {
  let mut a = Node { peer: None };
  let mut b = Node { peer: None };
  a.peer = Some(b);
  b.peer = Some(a);
  0
}
`;

const ARRAY_CYCLE = `// title: cycle — two nodes holding each other in an Array
struct N { kids: Array[N] }
fn main() -> i32 {
  let mut a = N { kids: Array.new() };
  let mut b = N { kids: Array.new() };
  a.kids.push(b);
  b.kids.push(a);
  0
}
`;

const DAEMON_RING = `// title: daemon — a ring the program never drops
struct Block { prev: Option[Block], next: Option[Block] }
fn main() -> i32 {
  let mut anchor = Block { prev: None, next: None };
  let mut i = 0;
  while i < 3 {
    let mut blk = Block { prev: None, next: None };
    blk.next = Some(anchor);
    blk.prev = Some(anchor);
    anchor.next = Some(blk);
    anchor.prev = Some(blk);
    i += 1;
  }
  0
}
`;

const WEAK_BROKEN = `// title: weak — the strong cycle broken by one weak direction
struct Node { peer: Option[Node], back: Option[Weak[Node]] }
fn main() -> i32 {
  let mut a = Node { peer: None, back: None };
  let mut b = Node { peer: None, back: None };
  a.peer = Some(b);
  b.back = Some(Weak.new(a));
  0
}
`;

const EMPTY = `// title: empty — nothing allocated
fn main() -> i32 {
  0
}
`;

/** A scratch project: rho.toml with the given [build] tail, src/main.rho, a test. */
function writeProject(dir, buildTail, body = BODY_ONLY) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), body);
  writeFileSync(
    join(dir, "rho.toml"),
    `[package]\nname = "leakproj"\n\n[build]\n${buildTail}`,
  );
  writeFileSync(join(dir, "src", "main.test.rho"), body);
}

describe("the leak exit check (leaks fail by default)", () => {
  it("a cycle through an Option payload fails rho test, two allocation sites named", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "cycle.test.rho"), OPTION_CYCLE);
      const result = rhoIn(dir, "test", "cycle.test.rho");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.deepEqual(result.stdout.split("\n"), [
        "✘ cycle — two nodes linked through an Option payload — 2 live objects at exit at cycle.test.rho:4:15",
        "0 passed, 1 failed",
        "",
      ]);
      // The report prints under the failing verdict, indented: the Node
      // row's sites are the two struct literals — the pair the fix note's
      // weak-reference remedy addresses. The Option payload rides the
      // niche repr (the reference stores in the field, no wrapper box), so
      // the cycle is the two nodes and nothing else.
      assert.deepEqual(result.stderr.split("\n"), [
        "  leak report: 2 live objects at exit",
        "    2 × Node (allocated at cycle.test.rho:4, cycle.test.rho:5)",
        "  leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off",
        "",
      ]);
    }));

  it("rho run fails the same program, the report under the failing line", () =>
    inScratch((dir) => {
      const file = join(dir, "cycle.rho");
      writeFileSync(file, BODY_ONLY);
      const run = rho("run", file);
      assert.equal(run.status, 1, run.stderr);
      assert.equal(run.stdout, "", "a failed run prints no return value");
      assert.deepEqual(run.stderr.split("\n"), [
        `error: '${file}' leaked — 2 live objects alive at exit (a run that leaks fails by default)`,
        "leak report: 2 live objects at exit",
        `  2 × Node (allocated at ${file}:3, ${file}:4)`,
        "leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off",
        "",
      ]);
    }));

  it("the same program with allow-leaks = true passes and the rho_abi record says so", () =>
    inScratch((dir) => {
      writeProject(dir, "allow-leaks = true\n");
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stderr, "", "an opted-out run stays quiet");
      const test = rhoIn(dir, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.equal(test.stdout, "✔ src/main.test.rho\n1 passed, 0 failed\n");
      const build = rhoIn(dir, "build");
      assert.equal(build.status, 0, build.stderr);
      // The fixture's status main compiles `_start` importing wasi's
      // proc_exit, so the capability list records the wasi-streams seam
      // tier beside the policy name (the host-surface recording law: the
      // list follows the import section; the pin is the policy name's
      // presence, the tier its position after the groups).
      // The streams tier rides the status-main wrapper's proc_exit import
      // beside the policy name (the [host] wasi recording law).
      assert.deepEqual(capabilitiesOf(join(dir, "target", "leakproj", "leakproj.wasm")), [
        "wasi-streams",
        "allow-leaks",
      ]);
    }));

  it("the default build records the fixed imports' tier and no policy name", () =>
    inScratch((dir) => {
      writeProject(dir, "");
      const build = rhoIn(dir, "build");
      assert.equal(build.status, 0, build.stderr);
      // No policy name rides the default build; the fixture's status main
      // still records the wasi-streams seam tier (the import section's own
      // proc_exit — the host-surface recording law).
      // The recording follows the whole import section (the [host] wasi
      // landing's law): a status-returning main's _start wrapper imports
      // proc_exit, so the module records the streams tier — no policy
      // name either way.
      assert.deepEqual(capabilitiesOf(join(dir, "target", "leakproj", "leakproj.wasm")), [
        "wasi-streams",
      ]);
    }));

  it("a cycle through an Array fails without the key and passes with it", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "arr.test.rho"), ARRAY_CYCLE);
      assert.equal(rhoIn(dir, "test", "arr.test.rho").status, 1);
      assert.match(rhoIn(dir, "test", "arr.test.rho").stdout, /4 live objects at exit/);

      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), ARRAY_CYCLE.replace(/^\/\/ title:.*\n/m, ""));
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nallow-leaks = true\n',
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, run.stderr);
      const test = rhoIn(dir, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
    }));

  it("a daemon-shaped ring fails without the key and passes with it", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "ring.test.rho"), DAEMON_RING);
      const on = rhoIn(dir, "test", "ring.test.rho");
      assert.equal(on.status, 1, on.stdout + on.stderr);
      // The niche repr's face: the ring's middle blocks drop when the
      // anchor's fields re-point, so the leak is the last ring pair — two
      // Block objects — and the verdict rides the first row's site (the
      // anchor's literal).
      assert.match(on.stdout, /2 live objects at exit at ring\.test\.rho:4:\d+/);

      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), DAEMON_RING.replace(/^\/\/ title:.*\n/m, ""));
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nallow-leaks = true\n',
      );
      assert.equal(rhoIn(dir, "run").status, 0);
    }));

  it("a profile can carry the opt-out: [profiles.dev] allow-leaks passes a leaking test", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), BODY_ONLY);
      writeFileSync(join(dir, "src", "main.test.rho"), BODY_ONLY);
      writeFileSync(
        join(dir, "rho.toml"),
        [
          "[package]",
          'name = "leakproj"',
          "",
          "[build]",
          "",
          "[profiles.dev]",
          "allow-leaks = true",
          "",
        ].join("\n"),
      );
      // The selected dev profile layers the opt-out over [build]; the run
      // says so and the profile-selected build's record carries it.
      const test = rhoIn(dir, "test");
      assert.equal(test.status, 0, test.stdout + test.stderr);
      assert.ok(test.stderr.includes("profile 'dev'"), test.stderr);
      const build = rhoIn(dir, "build", "--profile", "dev");
      assert.equal(build.status, 0, build.stderr);
      const caps = capabilitiesOf(join(dir, "target", "leakproj", "leakproj.wasm"));
      assert.ok(caps.includes("allow-leaks"), JSON.stringify(caps));
    }));

  it("a weak-broken cycle passes with and without the key", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "weak.test.rho"), WEAK_BROKEN);
      const off = rhoIn(dir, "test", "weak.test.rho");
      assert.equal(off.status, 0, off.stdout + off.stderr);
      assert.equal(off.stderr, "", "a clean run prints no report");

      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), WEAK_BROKEN.replace(/^\/\/ title:.*\n/m, ""));
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nallow-leaks = true\n',
      );
      assert.equal(rhoIn(dir, "run").status, 0);
    }));

  it("an empty program passes both ways of the key", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "empty.test.rho"), EMPTY);
      const off = rhoIn(dir, "test", "empty.test.rho");
      assert.equal(off.status, 0, off.stdout + off.stderr);
      assert.equal(off.stderr, "");

      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), EMPTY.replace(/^\/\/ title:.*\n/m, ""));
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nallow-leaks = true\n',
      );
      assert.equal(rhoIn(dir, "run").status, 0);
      assert.equal(rhoIn(dir, "run").stderr, "");
    }));

  it("a prebuilt module's own record decides: opted-out passes, plain fails degraded", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), BODY_ONLY);
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nallow-leaks = true\n',
      );
      const allowed = rhoIn(dir, "build", "-o", "allowed.wasm");
      assert.equal(allowed.status, 0, allowed.stderr);
      const pass = rhoIn(dir, "run", "allowed.wasm");
      assert.equal(pass.status, 0, pass.stderr);

      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\n',
      );
      const plain = rhoIn(dir, "build", "-o", "plain.wasm");
      assert.equal(plain.status, 0, plain.stderr);
      const fail = rhoIn(dir, "run", "plain.wasm");
      assert.equal(fail.status, 1, fail.stderr);
      // A prebuilt module carries no alloc log here, so the report degrades
      // to the bare count and names the build flags.
      assert.match(fail.stderr, /error: 'plain\.wasm' leaked — 2 live objects alive at exit/);
      assert.match(fail.stderr, /leak report: 2 live objects at exit — the module carries no allocation log/);
      assert.ok(!fail.stderr.includes("main.rho"), fail.stderr);
    }));

  it("--wasmtime runs skip the check: a leaking test passes under the external engine", {
    skip: spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0
      ? false
      : "wasmtime is not on PATH",
  }, () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "cycle.test.rho"), OPTION_CYCLE);
      const result = rhoIn(dir, "test", "cycle.test.rho", "--wasmtime");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "✔ cycle — two nodes linked through an Option payload\n1 passed, 0 failed\n");
    }));

  it("a bad allow-leaks value is a hard error naming the key", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "rho.toml"),
        '[package]\nname = "leakproj"\n\n[build]\nallow-leaks = "yes"\n',
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /'allow-leaks' must be true or false, found string/);
    }));
});
