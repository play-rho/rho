/**
 * Black-box tests of the optional offline `wasm-opt` pass: the `rho build
 * --wasm-opt[=1|2|3]` flag and the `[build] wasm-opt = true` manifest key
 * (the selected profile layers it, `rho package` honors it; run and test
 * are dev loops and build plain). Each run starts the built CLI as a new
 * process, exactly the way a user does.
 *
 * The semantics guard is the suite's spine: a wasm-opt-processed module
 * must behave identically to the plain one. The end-to-end legs build a
 * kernel program twice — plain, and through the pass — and hold the runs
 * against each other: stdout byte-equal, `main()`'s value equal, the leak
 * counter at zero on both (the cycle leaker reports the same live count),
 * and instantiation under BOTH engines (Node's WebAssembly here, wasmtime
 * when it is on PATH). The failure legs prove a refused or corrupted
 * optimize is a build ERROR — a nonzero exit carries wasm-opt's own report,
 * an exit-0 run whose output fails `WebAssembly.validate` is refused, and
 * in every failure shape nothing is written, so a broken module can never
 * pass through silently as the artifact. The fakes are real executables
 * driven through `RHO_WASM_OPT`, so the refusal paths run on any machine.
 * The fakes also pin the invocation's version-aware flag law (the
 * compact-import-section emission pinned off on binaryen >= 131 — the CI
 * find the release gate's wasm-opt leg caught on binaryen 134): one fake
 * records the argv it was handed, so the law holds on any machine against
 * any version string, real binaryen or not.
 *
 * The resolution probe below mirrors the CLI's (RHO_WASM_OPT, $PATH, the
 * Homebrew locations): when no binary resolves, the end-to-end legs skip
 * cleanly with the message naming the variable, and the absence-only legs
 * (refuse on the flag, skip on the manifest) run — the two suites trade
 * places exactly once, on the machine that has neither PATH nor Homebrew
 * binaryen. On a machine with one, the real pass runs and the absence-only
 * legs skip, honestly named.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { instantiateRho, trapState, TRAP_KIND_INDEX_OOB } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";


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

/** Run the CLI with an explicit environment, for the resolution probes. */
function rhoEnv(env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-wasmopt-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

/**
 * The resolution probe, mirroring packages/cli/src/wasmopt.ts's order: the
 * tests' own view of "is a binary resolvable on this machine".
 */
function binaryResolvable() {
  const probes = ["wasm-opt", "/opt/homebrew/bin/wasm-opt", "/usr/local/bin/wasm-opt"];
  return probes.some((p) => spawnSync(p, ["--version"], { encoding: "utf8" }).status === 0);
}

const WASMOPT_AVAILABLE = binaryResolvable();

/** A kernel with real work: allocation, a fold, string building — deterministic output. */
const KERNEL = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  for i in 0..20000 {
    a.push(i * 3 - (i % 7));
  }
  let mut acc: i64 = 0;
  for x in a {
    acc += x as i64;
  }
  let mut s = "";
  for i in 0..200 {
    s = s + "k";
  }
  println("acc \${acc}");
  println("len \${s.len()}");
  0
}
`;

/** A deliberate leaker: a two-node Drop cycle whose hooks never run. */
const LEAKER = `struct Node { peer: Option[Node], name: string }
impl Drop for Node {
  fn drop(mut self) {
    println("dropped \${self.name}");
  }
}
fn main() -> i32 {
  let mut a = Node { peer: None, name: "a" };
  let mut b = Node { peer: None, name: "b" };
  a.peer = Some(b);
  b.peer = Some(a);
  0
}
`;

/** A library export for the --lib leg. */
const LIBRARY = `pub fn answer(n: i32) -> i32 {
  n * 2 + 1
}
`;

/** An unwind-build program: a trap below two defer-guarded scopes, so the
 * pads' audit is the run's whole stdout. */
const UNWINDER = `struct Box { v: i32 }
impl Drop for Box {
  fn drop(mut self) { println("drop \${self.v}"); }
}
fn middle() {
  let b = Box { v: 2 };
  defer println("defer middle");
  let mut a: Array[i32] = Array.new();
  a.push(1);
  let x = a[9];
}
fn main() -> i32 {
  let c = Box { v: 3 };
  defer println("defer main");
  middle();
  0
}
`;

/** A project scaffolded by hand: `[package]` plus the appended manifest text. */
function makeProject(dir, name, extra = "") {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\n${extra}`);
  writeFileSync(join(project, "src", "main.rho"), KERNEL);
  return project;
}

/** A fake wasm-opt executable: answers `--version`, then runs `body` on a real pass. */
function fakeBinary(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\n" + body);
  chmodSync(path, 0o755);
  return path;
}

const FAKE_VERSION = 'if [ "$1" = "--version" ]; then echo "wasm-opt version fake"; exit 0; fi\n';

/** A `--version` responder naming an arbitrary version line. */
function fakeVersionLine(version) {
  return `if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\n`;
}

/**
 * The pass body for the invocation-law legs: record the full argv into
 * `$FAKE_ARGS_LOG` (the caller sets the variable), copy the input module
 * to the output (so the validate-after-opt guard sees a real module), and
 * exit 0. The input is the argument before `-o`, the output the one after.
 */
const FAKE_ARGS_COPY =
  'out=""\ninw=""\nprev=""\nfor a in "$@"; do\n' +
  '  if [ "$prev" = "-o" ]; then out="$a"; fi\n' +
  '  if [ "$a" = "-o" ]; then inw="$prev"; fi\n' +
  '  prev="$a"\ndone\n' +
  "printf '%s\\n' \"$@\" > \"$FAKE_ARGS_LOG\"\n" +
  'cp "$inw" "$out"\nexit 0\n';

const FAKE_OUT = 'out=""\nprev=""\nfor a in "$@"; do\n  if [ "$prev" = "-o" ]; then out="$a"; fi\n  prev="$a"\ndone\n';

describe("rho build --wasm-opt: the refusal shapes (any machine)", () => {
  it("the level validator refuses a size spelling before compiling anything", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const out = join(dir, "out.wasm");
      for (const level of ["z", "os", "s", "4", "o2"]) {
        const result = rho("build", file, "-o", out, `--wasm-opt=${level}`);
        assert.equal(result.status, 1, `level '${level}' must refuse`);
        assert.match(
          result.stderr,
          new RegExp(`error: --wasm-opt takes an optional level 1, 2 or 3 .* found '${level}'`),
          `level '${level}': ${result.stderr}`,
        );
        assert.match(result.stderr, /run-performance lever, never a byte-size lever/);
        assert.equal(existsSync(out), false, `level '${level}' wrote nothing`);
      }
    }));

  it("a broken RHO_WASM_OPT refuses through the flag, and refuses a manifest build too", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const out = join(dir, "out.wasm");
      const env = { ...process.env, RHO_WASM_OPT: join(dir, "no-such-binary") };
      const flagged = rhoEnv(env, "build", file, "-o", out, "--wasm-opt");
      assert.equal(flagged.status, 1);
      assert.match(flagged.stderr, /error: RHO_WASM_OPT names '.*no-such-binary', but that path holds no file/);
      assert.equal(existsSync(out), false, "the flagged refusal wrote nothing");
      // The manifest spelling refuses too: an operator who pointed the
      // variable somewhere is owed the error, not a silent unoptimized build.
      const project = makeProject(dir, "proj", "\n\n[build]\nwasm-opt = true\n");
      const projOut = join(dir, "proj.wasm");
      const manifest = rhoEnv(env, "build", project, "-o", projOut);
      assert.equal(manifest.status, 1);
      assert.match(manifest.stderr, /error: RHO_WASM_OPT names '.*no-such-binary'/);
      assert.equal(existsSync(projOut), false, "the manifest refusal wrote nothing");
    }));

  it("a binary that exits nonzero is a build error carrying its own report, nothing written", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const out = join(dir, "out.wasm");
      const fake = fakeBinary(
        dir,
        "fake-fail.sh",
        FAKE_VERSION + 'echo "Fatal: in.wasm:1:0: error: simulated optimizer crash" >&2\nexit 7\n',
      );
      const result = rhoEnv({ ...process.env, RHO_WASM_OPT: fake }, "build", file, "-o", out, "--wasm-opt");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: wasm-opt failed with exit status 7 — nothing written/);
      assert.match(result.stderr, /simulated optimizer crash/, "the report names the cause");
      assert.equal(existsSync(out), false, "a failed pass writes nothing");
    }));

  it("a binary that exits 0 writing garbage is refused — never a silent pass-through", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const out = join(dir, "out.wasm");
      const fake = fakeBinary(dir, "fake-garbage.sh", FAKE_VERSION + FAKE_OUT + 'printf "garbage not wasm at all" > "$out"\nexit 0\n');
      const result = rhoEnv({ ...process.env, RHO_WASM_OPT: fake }, "build", file, "-o", out, "--wasm-opt");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: wasm-opt exited cleanly but wrote a module that fails WebAssembly\.validate — treating the pass as failed, nothing written/,
      );
      assert.equal(existsSync(out), false, "the invalid output never reaches the artifact path");
    }));

  it("a binary that exits 0 writing nothing is refused", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const out = join(dir, "out.wasm");
      const fake = fakeBinary(dir, "fake-nothing.sh", FAKE_VERSION + "exit 0\n");
      const result = rhoEnv({ ...process.env, RHO_WASM_OPT: fake }, "build", file, "-o", out, "--wasm-opt");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: wasm-opt exited cleanly but wrote no module — treating the pass as failed, nothing written/);
      assert.equal(existsSync(out), false);
    }));

  it("the build refuses --wasm-opt given twice, one level only", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const result = rho("build", file, "-o", join(dir, "out.wasm"), "--wasm-opt=1", "--wasm-opt=3");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: flag '--wasm-opt' is given twice/);
    }));
});

describe("the wasm-opt invocation's version-aware flag law (any machine)", () => {
  it("pins the compact-import emission off on binaryen >= 131, leaves the command line untouched before", () =>
    inScratch((dir) => {
      const file = join(dir, "k.rho");
      writeFileSync(file, KERNEL);
      const out = join(dir, "out.wasm");
      // The CI find on the release gate's wasm-opt leg: binaryen 134's
      // `--all-features` turns on the compact-import-section proposal and
      // the writer re-encodes the import section into it (opportunistic
      // emission since v132, WebAssembly/binaryen#8926) — a format neither
      // engine on the matrix implements, so the module fails
      // WebAssembly.validate and the guard refused it. The CLI's cure is a
      // version-aware flag law: `--disable-compact-imports` on the
      // versions that know the feature (v131+), the untouched command line
      // before that and on any version line that parses to nothing.
      const cases = [
        ["wasm-opt version 125", false],
        ["wasm-opt version 130", false],
        ["wasm-opt version 131", true],
        ["wasm-opt version 132", true],
        ["wasm-opt version 134 (version_134.a)", true],
        ["wasm-opt version fake", false],
      ];
      for (const [version, pinnedOff] of cases) {
        const slug = version.replace(/\W+/g, "-");
        const log = join(dir, `args-${slug}.txt`);
        const fake = fakeBinary(dir, `fake-${slug}.sh`, fakeVersionLine(version) + FAKE_ARGS_COPY);
        const result = rhoEnv(
          { ...process.env, RHO_WASM_OPT: fake, FAKE_ARGS_LOG: log },
          "build",
          file,
          "-o",
          out,
          "--wasm-opt",
        );
        assert.equal(result.status, 0, `${version}: ${result.stderr}`);
        assert.ok(
          result.stderr.includes(`wasm-opt: -O2 pass applied via RHO_WASM_OPT (${version})`),
          `${version}: ${result.stderr}`,
        );
        const argv = readFileSync(log, "utf8").split("\n").filter((line) => line.length > 0);
        const fixed = pinnedOff
          ? ["--all-features", "--disable-compact-imports", "--debuginfo", "-O2"]
          : ["--all-features", "--debuginfo", "-O2"];
        assert.deepEqual(argv.slice(0, fixed.length), fixed, `${version}: got [${argv.join(" ")}]`);
        assert.equal(argv.includes("--disable-compact-imports"), pinnedOff, version);
        assert.equal(WebAssembly.validate(readFileSync(out)), true, `${version}: the pass-through module validates`);
      }
    }));
});

describe(
  "rho build --wasm-opt: the end-to-end legs (a resolvable binary)",
  { skip: WASMOPT_AVAILABLE ? false : "no wasm-opt binary resolvable (probed $PATH and the Homebrew locations; set RHO_WASM_OPT)" },
  () => {
    it("the optimized module's run is byte-equal to the plain one, and leak-free on both", async () =>
      inScratch(async (dir) => {
        const file = join(dir, "k.rho");
        writeFileSync(file, KERNEL);
        const plain = join(dir, "plain.wasm");
        const opt = join(dir, "opt.wasm");
        const bare = join(dir, "bare.wasm");
        const a = rho("build", file, "-o", plain);
        assert.equal(a.status, 0, a.stderr);
        const b = rho("build", file, "-o", opt, "--wasm-opt");
        assert.equal(b.status, 0, b.stderr);
        // The applied line names the probe that resolved the binary — any
        // of the three documented probes — and the binary's version line
        // (which may carry a tag suffix, e.g. "134 (version_134.a)").
        assert.match(
          b.stderr,
          /wasm-opt: -O2 pass applied via (RHO_WASM_OPT|PATH|Homebrew) \(wasm-opt version \d+( \([^)]*\))?/,
        );
        // The bare spelling is the same request as =2: the same deterministic
        // pass, the same bytes.
        const c = rho("build", file, "-o", bare, "--wasm-opt=2");
        assert.equal(c.status, 0, c.stderr);
        assert.deepEqual(readFileSync(bare), readFileSync(opt), "bare --wasm-opt is the -O2 pass");
        // The pass ran on the module: the artifact is not the plain bytes.
        assert.notDeepEqual(readFileSync(plain), readFileSync(opt), "the pass changed the module");

        const plainRun = rho("run", plain);
        const optRun = rho("run", opt);
        assert.equal(plainRun.status, 0, plainRun.stderr);
        assert.equal(optRun.status, plainRun.status);
        assert.equal(optRun.stdout, plainRun.stdout, "stdout must be byte-equal");

        // The Node-engine legs: main()'s value and the leak counter.
        const plainInst = await instantiateRho(readFileSync(plain));
        const optInst = await instantiateRho(readFileSync(opt));
        assert.equal(optInst.exports.main(), plainInst.exports.main());
        assert.equal(optInst.exports.__rho_live_objects(), 0);
        assert.equal(plainInst.exports.__rho_live_objects(), 0);
      }));

    it("levels 1 and 3 run clean and agree with the plain run", () =>
      inScratch((dir) => {
        const file = join(dir, "k.rho");
        writeFileSync(file, KERNEL);
        const plain = join(dir, "plain.wasm");
        assert.equal(rho("build", file, "-o", plain).status, 0);
        const plainRun = rho("run", plain);
        for (const level of ["1", "3"]) {
          const opt = join(dir, `opt${level}.wasm`);
          const built = rho("build", file, "-o", opt, `--wasm-opt=${level}`);
          assert.equal(built.status, 0, built.stderr);
          assert.match(built.stderr, new RegExp(`wasm-opt: -O${level} pass applied`));
          const optRun = rho("run", opt);
          assert.equal(optRun.status, plainRun.status);
          assert.equal(optRun.stdout, plainRun.stdout, `level ${level}: stdout must be byte-equal`);
        }
      }));

    it("[build] wasm-opt = true runs the pass on the project build", () =>
      inScratch((dir) => {
        const project = makeProject(dir, "proja", "\n\n[build]\nwasm-opt = true\n");
        const out = join(dir, "a.wasm");
        const built = rho("build", project, "-o", out);
        assert.equal(built.status, 0, built.stderr);
        assert.match(built.stderr, /wasm-opt: -O2 pass applied/);
        const run = rho("run", out);
        assert.equal(run.status, 0, run.stderr);
        assert.ok(run.stdout.length > 0);
      }));

    it("an unwind build's landing pads survive the pass: the optimized trap run replays the same order", async () =>
      inScratch(async (dir) => {
        const project = join(dir, "unwindproj");
        mkdirSync(join(project, "src"), { recursive: true });
        writeFileSync(join(project, "rho.toml"), '[package]\nname = "unwindproj"\n\n[build]\npanic = "unwind"\n');
        writeFileSync(join(project, "src", "main.rho"), UNWINDER);
        const plain = join(dir, "plain.wasm");
        const opt = join(dir, "opt.wasm");
        const a = rho("build", project, "-o", plain);
        assert.equal(a.status, 0, a.stderr);
        const b = rho("build", project, "-o", opt, "--wasm-opt");
        assert.equal(b.status, 0, b.stderr);
        assert.notDeepEqual(readFileSync(plain), readFileSync(opt), "the pass changed the module");
        // The trap is the program's outcome: both runs fail with the record
        // report, and the pads' audit — the defers and drops in the reverse
        // order the unwinding law states — is byte-equal and exact.
        const ORDER = "defer middle\ndrop 2\ndefer main\ndrop 3\n";
        const plainRun = rho("run", plain);
        const optRun = rho("run", opt);
        assert.equal(plainRun.stdout, ORDER, plainRun.stdout);
        assert.equal(optRun.stdout, plainRun.stdout, "the pads' audit must be byte-equal under the pass");
        assert.notEqual(plainRun.status, 0, "the trap fails the run");
        assert.equal(optRun.status, plainRun.status);
        // In-process: the record names the out-of-bounds read, and the
        // unwinding released everything — the optimized module included.
        for (const bytes of [readFileSync(plain), readFileSync(opt)]) {
          const chunks = [];
          const inst = await instantiateRho(bytes, (s) => chunks.push(s), () => null);
          assert.throws(() => inst.exports.main(), WebAssembly.RuntimeError);
          assert.equal(chunks.join(""), ORDER);
          const state = trapState(inst);
          assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
          assert.equal(state.leaked, 0);
          assert.equal(inst.exports.__rho_live_objects(), 0);
        }
      }));

    it("a profile that spells wasm-opt layers over [build] that does not", () =>
      inScratch((dir) => {
        const project = makeProject(dir, "profb", "\n\n[profiles.turbo]\nwasm-opt = true\n");
        const out = join(dir, "b.wasm");
        const built = rho("build", project, "-o", out, "--profile", "turbo");
        assert.equal(built.status, 0, built.stderr);
        assert.match(built.stderr, /wasm-opt: -O2 pass applied/);
      }));

    it("the leak counter agrees plain vs optimized: the cycle leaker reports the same live count", () =>
      inScratch((dir) => {
        const file = join(dir, "leak.rho");
        writeFileSync(file, LEAKER);
        const plain = join(dir, "plain.wasm");
        const opt = join(dir, "opt.wasm");
        // The leak report needs the allocation log: --debug implies it. The
        // debug instruments are ordinary code to the pass, so the optimized
        // module keeps the log the host reads afterwards.
        const a = rho("build", file, "-o", plain, "--debug");
        assert.equal(a.status, 0, a.stderr);
        const b = rho("build", file, "-o", opt, "--debug", "--wasm-opt");
        assert.equal(b.status, 0, b.stderr);
        const plainRun = rho("run", plain, "--leak-report");
        const optRun = rho("run", opt, "--leak-report");
        assert.equal(optRun.status, plainRun.status);
        // Neither run prints the drop lines (the hooks never ran), and both
        // name the same live count: the allocator and its log survived the
        // pass identically.
        assert.ok(!plainRun.stdout.includes("dropped"));
        assert.equal(optRun.stdout, plainRun.stdout);
        const count = /leak report: (\d+) live objects? at exit/;
        assert.match(plainRun.stderr, count, plainRun.stderr);
        assert.match(optRun.stderr, count, optRun.stderr);
        const plainCount = plainRun.stderr.match(count)[1];
        const optCount = optRun.stderr.match(count)[1];
        assert.equal(optCount, plainCount);
        assert.notEqual(plainCount, "0", "the cycle must actually leak for this pin to mean anything");
      }));

    it("the optimized module instantiates under wasmtime with identical output", { skip: hasWasmtime ? false : "no wasmtime binary on PATH" }, () =>
      inScratch((dir) => {
        const file = join(dir, "k.rho");
        writeFileSync(file, KERNEL);
        const plain = join(dir, "plain.wasm");
        const opt = join(dir, "opt.wasm");
        assert.equal(rho("build", file, "-o", plain).status, 0);
        assert.equal(rho("build", file, "-o", opt, "--wasm-opt").status, 0);
        const plainRun = rho("run", plain, "--wasmtime");
        const optRun = rho("run", opt, "--wasmtime");
        assert.equal(plainRun.status, 0, plainRun.stderr);
        assert.equal(optRun.status, plainRun.status);
        assert.equal(optRun.stdout, plainRun.stdout, "wasmtime: stdout must be byte-equal");
        // And across engines: the optimized module answers the same under
        // wasmtime as under Node.
        const nodeRun = rho("run", opt);
        assert.equal(nodeRun.stdout, optRun.stdout, "the optimized module is engine-stable");
      }));

    it("rho package ships the optimized module when [build] asks for it", async () =>
      inScratch(async (dir) => {
        const project = makeProject(dir, "pkgproj", "\n\n[build]\nwasm-opt = true\n");
        const plainDir = join(dir, "plain-proj");
        cpSync(project, plainDir, { recursive: true });
        writeFileSync(join(plainDir, "rho.toml"), '[package]\nname = "pkgproj"\n');
        const packed = rho("package", project);
        assert.equal(packed.status, 0, packed.stderr);
        assert.match(packed.stderr, /wasm-opt: -O2 pass applied/);
        const plainPacked = rho("package", plainDir);
        assert.equal(plainPacked.status, 0, plainPacked.stderr);
        const moduleBytes = zipModule(readFileSync(join(project, "target", "package", "pkgproj-0.1.0.zip")));
        const plainBytes = zipModule(readFileSync(join(plainDir, "target", "package", "pkgproj-0.1.0.zip")));
        assert.notDeepEqual(moduleBytes, plainBytes, "the shipped module is the optimized one");
        const inst = await instantiateRho(moduleBytes);
        const plainInst = await instantiateRho(plainBytes);
        assert.equal(inst.exports.main(), plainInst.exports.main());
        assert.equal(inst.exports.__rho_live_objects(), 0);
      }));

    it("--lib carries the optimized module", async () =>
      inScratch(async (dir) => {
        const file = join(dir, "lib.rho");
        writeFileSync(file, LIBRARY);
        const plainOut = join(dir, "dist-plain");
        const optOut = join(dir, "dist-opt");
        const a = rho("build", file, "--lib", "--shared", "--out", plainOut);
        assert.equal(a.status, 0, a.stderr);
        const b = rho("build", file, "--lib", "--shared", "--out", optOut, "--wasm-opt");
        assert.equal(b.status, 0, b.stderr);
        assert.match(b.stderr, /wasm-opt: -O2 pass applied/);
        // A --lib module is the dynamic shape: both loads answer ONE core
        // instance (pure scalar calls, no heap traffic), supplied through
        // instantiateRho's plain imports escape hatch.
        const { compile } = await import(
          pathToFileURL(join(CLI, "..", "..", "..", "compiler", "dist", "src", "index.js")).href,
        );
        const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
        assert.equal(provider.ok, true, "the core provider compile failed");
        const core = (await WebAssembly.instantiate(provider.wasm, {
          wasi_snapshot_preview1: { fd_write: () => {}, fd_read: () => new Uint8Array(0), proc_exit: () => {} },
        })).instance.exports;
        // The shared-memory law any raw host of a dynamic module applies
        // before instantiating (spec/abi.md chapter 9; the generated loader
        // and the conformance host both spell it): grow the core instance's
        // memory over the module's relocated static data, then start the
        // shared bump heap above it. The module's own segments at the
        // dynamic pool base need the grown page to even instantiate.
        const libHeapStart = JSON.parse(readFileSync(join(plainOut, "lib.abi.json"), "utf8")).memory.heapStart;
        const needPages = Math.ceil(libHeapStart / 65536);
        const havePages = core.memory.buffer.byteLength / 65536;
        if (havePages < needPages) core.memory.grow(needPages - havePages);
        core.g_heap_ptr.value = libHeapStart;
        const coreImports = { imports: { rho: { oom: () => {} }, "rho.core": core } };
        const plainInst = await instantiateRho(readFileSync(join(plainOut, "lib.wasm")), () => {}, () => null, coreImports);
        const optInst = await instantiateRho(readFileSync(join(optOut, "lib.wasm")), () => {}, () => null, coreImports);
        assert.equal(optInst.exports.answer(20), plainInst.exports.answer(20));
        assert.equal(optInst.exports.answer(20), 41);
        assert.equal(optInst.exports.__rho_live_objects(), 0);
      }));
  },
);

describe(
  "rho build --wasm-opt: the absence shapes (no resolvable binary)",
  { skip: WASMOPT_AVAILABLE ? "a wasm-opt binary IS resolvable here, so genuine absence cannot be staged" : false },
  () => {
    // These legs stage genuine absence with a PATH that resolves nothing;
    // they only run where the mirror probe already found nothing, so the
    // CLI's Homebrew fallback cannot reach past the staged PATH.
    it("the flag refuses with a named message, nothing written", () =>
      inScratch((dir) => {
        const file = join(dir, "k.rho");
        writeFileSync(file, KERNEL);
        const out = join(dir, "out.wasm");
        const result = rhoEnv({ ...process.env, PATH: "/nonexistent" }, "build", file, "-o", out, "--wasm-opt");
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          /error: --wasm-opt needs the wasm-opt binary: no wasm-opt binary resolved \(probed \$PATH and the Homebrew locations; RHO_WASM_OPT unset\)/,
        );
        assert.match(result.stderr, /set RHO_WASM_OPT to the binary's path/);
        assert.equal(existsSync(out), false, "the refusal writes nothing");
      }));

    it("[build] wasm-opt = true skips cleanly with a note and builds unoptimized", () =>
      inScratch((dir) => {
        const project = makeProject(dir, "projc", "\n\n[build]\nwasm-opt = true\n");
        const out = join(dir, "c.wasm");
        const result = rhoEnv({ ...process.env, PATH: "/nonexistent" }, "build", project, "-o", out);
        assert.equal(result.status, 0, result.stderr);
        assert.match(
          result.stderr,
          /note: \[build\] wasm-opt is on, but no wasm-opt binary resolved \(probed \$PATH and the Homebrew locations; RHO_WASM_OPT unset\) — building unoptimized/,
        );
        assert.equal(existsSync(out), true, "the unoptimized build still ships");
        const run = rho("run", out);
        assert.equal(run.status, 0, run.stderr);
      }));
  },
);

/**
 * The `<name>.wasm` entry of a `rho package` STORE zip, read out of the
 * central directory the way build.test.mjs reads its archive entries.
 */
function zipModule(bytes) {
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
  for (let n = 0; n < count; n++) {
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLen;
    if (name.endsWith(".wasm")) {
      return bytes.slice(dataStart, dataStart + size);
    }
    at += 46 + nameLen;
  }
  assert.fail("zip: no .wasm entry");
}
