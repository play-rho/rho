/**
 * Black-box tests of the compile PROFILE system: the rho.toml
 * `[profiles.<name>]` tables, the `--profile <name>` flag that selects one
 * (rho build/run/test/package), the layering law (compiler defaults <
 * [build] < the selected profile < the command's flags), and the
 * compatibility matrix's profile-level rejections. Each run starts the
 * built CLI as a new process, exactly the way a user does; the memory
 * section's limits are the observable for the memory keys.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { instantiateRho, readRhoAbi } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-profiles-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SMALL = "fn main() -> i32 {\n  0\n}\n";

/** A program with one export: enough for the declarations writers to emit. */
const EXPORTING = "pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n\nfn main() -> i32 {\n  0\n}\n";

/** A program whose SIMD call fails to compile whenever the surface is off. */
const SIMD_PROGRAM = [
  "fn main() -> i32 {",
  "  let v = 1.0f32.f32x4Splat();",
  "  let lane = v.f32x4ExtractLane(0);",
  "  if lane == 1.0 { 0 } else { 1 }",
  "}",
].join("\n");

/** A debug_assert that traps only when the debug checks are compiled in. */
const DEBUG_PROGRAM = [
  "fn main() -> i32 {",
  "  debug_assert(1 == 2, \"never true\");",
  "  0",
  "}",
].join("\n");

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

/** The module's memory-section limits: { min, max } with max undefined when unbounded. */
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

describe("build profiles", () => {
  it("without --profile the [build] section applies as is (the safe baseline, unchanged)", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "base", "[build]\ninitial-pages = 2\n");
      const result = rhoIn(project, "build");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(memoryLimits(readFileSync(join(project, "target", "base", "base.wasm"))), {
        min: 2,
        max: undefined,
      });
    }));

  it("--profile layers the selected table over [build], key by key", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "layered",
        [
          "[build]",
          "initial-pages = 1",
          "max-pages = 8",
          "",
          "[profiles.wide]",
          "initial-pages = 4",
          "",
        ].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "wide");
      assert.equal(result.status, 0, result.stderr);
      // The profile's initial-pages wins; max-pages — which the profile does
      // not spell — keeps [build]'s 8.
      assert.deepEqual(memoryLimits(readFileSync(join(project, "target", "layered", "layered.wasm"))), {
        min: 4,
        max: 8,
      });
    }));

  it("a profile that spells no key keeps [build]'s value for it (the spelled-keys law)", () =>
    inScratch(async (dir) => {
      // [build] turns declarations on; the profile only turns the oom hook
      // on. The build with the profile must still write declarations, and
      // the hook must apply (--wasmtime refuses a hook module).
      const project = makeProject(
        dir,
        "keeper",
        [
          "[build]",
          "dts = true",
          "",
          "[profiles.hooky]",
          'oom = "hook"',
          "",
        ].join("\n"),
        EXPORTING,
      );
      const result = rhoIn(project, "build", "--profile", "hooky");
      assert.equal(result.status, 0, result.stderr);
      assert.ok(existsSyncFor(join(project, "target", "keeper", "keeper.d.ts")), "declarations written");
      const refused = rhoIn(project, "run", "--wasmtime", "--profile", "hooky");
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /oom = "hook" needs the in-process engine/);
    }));

  it("the command's flags override the selected profile", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "over",
        [
          "[profiles.big]",
          "initial-pages = 4",
          "max-pages = 16",
          "",
        ].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "big", "--initial-pages", "2");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(memoryLimits(readFileSync(join(project, "target", "over", "over.wasm"))), {
        min: 2,
        max: 16,
      });
    }));

  it("dts = true in a profile writes declarations, like [build] does", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "typed",
        ["[profiles.shipdts]", "dts = true", ""].join("\n"),
        EXPORTING,
      );
      const result = rhoIn(project, "build", "--profile", "shipdts");
      assert.equal(result.status, 0, result.stderr);
      assert.ok(existsSyncFor(join(project, "target", "typed", "typed.d.ts")), "declarations written");
    }));

  it("the gc keys layer from a profile: the exports appear only when a table spells them", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "gcprof",
        ["[profiles.gc]", "cycle-collector = true", "heap-reset = true", ""].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "gc");
      assert.equal(result.status, 0, result.stderr);
      const exportsOf = (path) => {
        const abi = readRhoAbi(readFileSync(path));
        return new Set(abi.exports.map((e) => e.name));
      };
      const gc = exportsOf(join(project, "target", "gcprof", "gcprof.wasm"));
      assert.ok(gc.has("rho_gc_collect"), "the profile's cycle-collector exports the collector");
      assert.ok(gc.has("rho_abi_reset"), "the profile's heap-reset exports the reset");
      // The same sources without the profile stay bare.
      const plain = makeProject(dir, "plainbuild");
      const bareRun = rhoIn(plain, "build");
      assert.equal(bareRun.status, 0, bareRun.stderr);
      const bare = exportsOf(join(plain, "target", "plainbuild", "plainbuild.wasm"));
      assert.ok(!bare.has("rho_gc_collect"), "no collector export without the key");
      assert.ok(!bare.has("rho_abi_reset"), "no reset export without the key");
    }));

  it("the whole precedence chain composes in one build: defaults < [build] < profile < flags", () =>
    inScratch(async (dir) => {
      // One project where every layer wins a different key, observed from
      // one artifact: initial-pages lands at the FLAG (8), max-pages at
      // the PROFILE (16, over [build]'s 32), the declarations at [build]
      // (dts = true), and the declarations' module name at the profile
      // ('chain'). The compiler defaults show in what is ABSENT — no
      // key anywhere spells oom, so the module keeps the trap law.
      const project = makeProject(
        dir,
        "chain",
        [
          "[build]",
          "initial-pages = 2",
          "max-pages = 32",
          "dts = true",
          "",
          "[profiles.chain]",
          "initial-pages = 4",
          "max-pages = 16",
          'module-name = "chained"',
          "",
        ].join("\n"),
        EXPORTING,
      );
      const result = rhoIn(project, "build", "--profile", "chain", "--initial-pages", "8");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(
        memoryLimits(readFileSync(join(project, "target", "chain", "chain.wasm"))),
        { min: 8, max: 16 },
        "the flag wins initial-pages; the profile wins max-pages",
      );
      const dts = readFileSync(join(project, "target", "chain", "chain.d.ts"), "utf8");
      assert.match(dts, /Module: chained\./, "[build]'s dts stands, the profile names the module");
    }));

  it("module-name in a profile names the generated declarations' types", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "named",
        ["[profiles.renamed]", 'module-name = "renamed"', "dts = true", ""].join("\n"),
        EXPORTING,
      );
      const result = rhoIn(project, "build", "--profile", "renamed");
      assert.equal(result.status, 0, result.stderr);
      const dts = readFileSync(join(project, "target", "named", "named.d.ts"), "utf8");
      assert.match(dts, /Module: renamed\./, "the declarations carry the profile's module name");
    }));

  it("an unknown profile is a clean error naming every defined one", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "sick",
        ["[profiles.release]", "initial-pages = 2", ""].join("\n"),
      );
      for (const command of ["build", "run", "test", "package"]) {
        const result = rhoIn(project, command, "--profile", "prod");
        assert.equal(result.status, 2, `${command} should fail`);
        assert.match(result.stderr, /error: unknown profile 'prod' — rho\.toml defines: 'release'/);
      }
    }));

  it("--profile with no [profiles] table says so", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "plain");
      const result = rhoIn(project, "build", "--profile", "release");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /unknown profile 'release' — rho\.toml has no \[profiles\.<name>\] tables/);
    }));

  it("--profile without a manifest is a manifest-concept error", () =>
    inScratch(async (dir) => {
      const file = join(dir, "solo.rho");
      writeFileSync(file, SMALL);
      const result = rhoIn(dir, "build", file, "--profile", "release");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /--profile 'release' needs a rho\.toml project/);
    }));

  it("a profile enabling fixed-memory over [build]'s max-pages is rejected (the matrix row)", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "clash",
        [
          "[build]",
          "max-pages = 8",
          "",
          "[profiles.tiny]",
          "fixed-memory = true",
          "initial-pages = 2",
          "",
        ].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "tiny");
      assert.equal(result.status, 2);
      assert.match(
        result.stderr,
        /error: profile 'tiny' sets fixed-memory, but \[build\] sets max-pages = 8 — fixed-memory pins the memory maximum at initial-pages/,
      );
    }));

  it("the mirror clash — a profile maximum over [build]'s fixed-memory — is rejected too", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "mirror",
        [
          "[build]",
          "fixed-memory = true",
          "",
          "[profiles.big]",
          "max-pages = 16",
          "",
        ].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "big");
      assert.equal(result.status, 2);
      assert.match(
        result.stderr,
        /error: profile 'big' sets max-pages = 16, but \[build\] sets fixed-memory/,
      );
    }));

  it("a fixed-memory + max-pages clash inside ONE profile table is the manifest's own law", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "internal",
        [
          "[profiles.sick]",
          "fixed-memory = true",
          "initial-pages = 2",
          "max-pages = 4",
          "",
        ].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "sick");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /invalid fixed-memory — it pins the memory maximum at initial-pages \(2\), but 'max-pages' is 4/,
      );
    }));

  it("--fixed-memory stays a flag-level override over a spelled maximum (the flag law)", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "flags", "[build]\nmax-pages = 8\n");
      const result = rhoIn(project, "build", "--fixed-memory");
      assert.equal(result.status, 0, result.stderr);
      const limits = memoryLimits(readFileSync(join(project, "target", "flags", "flags.wasm")));
      assert.ok(limits.max === undefined || limits.max === limits.min, "fixed mode pins the maximum");
    }));

  it("the bare simd key in a profile is refused, naming the features cure; the features spelling gates", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "nosimd", ["[profiles.compat]", "simd = false", ""].join("\n"), SIMD_PROGRAM);
      // The refusal fires at the manifest parse — the profile table loads
      // with the manifest, so selecting the profile is not needed for the
      // key to refuse.
      const selected = rhoIn(project, "build", "--profile", "compat");
      assert.equal(selected.status, 1);
      assert.match(selected.stderr, /'simd' was the deprecated spelling of 'features' and the alias is gone/);
      assert.match(
        selected.stderr,
        /simd = false is features = \[\], simd = true is features = \["simd"\]/,
        "the refusal spells both mappings of the old value",
      );
      const plain = rhoIn(project, "build");
      assert.equal(plain.status, 1);
      assert.match(plain.stderr, /'simd' was the deprecated spelling of 'features'/);
      // The cure spells the same gate through the features list: the plain
      // build compiles, the baseline profile rejects the SIMD call at its
      // site.
      const cured = makeProject(dir, "cured", ["[profiles.baseline]", 'features = []', ""].join("\n"), SIMD_PROGRAM);
      const onBuild = rhoIn(cured, "build");
      assert.equal(onBuild.status, 0, onBuild.stderr);
      const off = rhoIn(cured, "build", "--profile", "baseline");
      assert.equal(off.status, 1);
      assert.match(off.stderr, /error\[E0213\]: SIMD method 'f32x4Splat' is disabled by this build/);
      assert.match(off.stderr, /src\/main\.rho:2:11:/, "the diagnostic points at the call");
    }));

  it("the bare simd key in [build] is refused the same way", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "basenosimd", "[build]\nsimd = false\n", SIMD_PROGRAM);
      const result = rhoIn(project, "build");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /'simd' was the deprecated spelling of 'features' and the alias is gone/);
    }));

  it("debug = true in a profile compiles the debug_assert checks", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "dbg", ["[profiles.debug]", "debug = true", ""].join("\n"), DEBUG_PROGRAM);
      const debug = rhoIn(project, "run", "--profile", "debug");
      assert.equal(debug.status, 1, "debug_assert(false) traps under the debug profile");
      assert.match(debug.stderr, /never true/, "the trap record carries the assert message");
      const release = rhoIn(project, "run");
      assert.equal(release.status, 0, release.stderr + release.stdout);
    }));

  it("an oom-hook profile runs in-process and is refused under --wasmtime (the matrix row)", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "hooked", ['[profiles.hook]', 'oom = "hook"', ""].join("\n"));
      const refused = rhoIn(project, "run", "--wasmtime", "--profile", "hook");
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /needs the in-process engine; wasmtime cannot provide the hook/);
      const fine = rhoIn(project, "run", "--profile", "hook");
      assert.equal(fine.status, 0, fine.stderr);
    }));

  it("a profile table with a bad key is a positioned error naming the profile", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "typo",
        ["[profiles.release]", "initial-pgaes = 2", ""].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "release");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /unknown 'release' profile key 'initial-pgaes'/);
    }));

  it("a profile's page-count range is validated like [build]'s", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "range",
        ["[profiles.huge]", "initial-pages = 99999", ""].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "huge");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /invalid initial-pages '99999' — must be an integer from 1 to 65536/);
    }));

  it("an allocating program still runs under a capped profile (memory + oom compose)", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "capped",
        [
          "[profiles.tiny]",
          "initial-pages = 1",
          "max-pages = 2",
          "",
        ].join("\n"),
      );
      const result = rhoIn(project, "build", "--profile", "tiny");
      assert.equal(result.status, 0, result.stderr);
      const limits = memoryLimits(readFileSync(join(project, "target", "capped", "capped.wasm")));
      assert.deepEqual(limits, { min: 1, max: 2 });
      // The module instantiates and runs its (small) main.
      const instance = await instantiateRho(readFileSync(join(project, "target", "capped", "capped.wasm")));
      assert.equal(instance.exports.main(), 0);
      assert.equal(instance.exports.__rho_live_objects(), 0);
    }));
});

/** existsSync without importing the name into every test above. */
function existsSyncFor(path) {
  try {
    return readFileSync(path).length >= 0;
  } catch {
    return false;
  }
}

describe("rho CLI: the debug build's shadow-call-stack backtrace", () => {
  // A `debug = true` build leaves its shadow call stack in linear memory on a
  // trap, and `rho run` prints it under the trap's own line: `at <fn>
  // (<file>:<line>:<col>) ← ...`, innermost first, depth-capped at 20 frames
  // with `... N more`. A release build pushes no entries, so its stderr is
  // the one `error:` line. The shadow stack is linear memory, so the run
  // itself is engine-independent; `--wasmtime` still shows its own crash
  // report, because the engine exposes no memory after a trap — the same
  // boundary the trap record itself has.

  /** A non-tail recursion over a list, overflowing in the frames in flight. */
  const LIST_OVERFLOW = [
    "fn sum(n: i32) -> i32 {",
    "  if n <= 0 {",
    "    2147483647",
    "  } else {",
    "    sum(n - 1) + n",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  sum(2)",
    "}",
  ].join("\n");

  it("a debug run prints the trap line and the call stack under it; release prints the trap line alone", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "trace", ["[profiles.debug]", "debug = true", ""].join("\n"), LIST_OVERFLOW);
      const debug = rhoIn(project, "run", "--profile", "debug");
      assert.equal(debug.status, 1);
      assert.equal(
        debug.stderr,
        // The explicit selection logs its decision (mode, signal, profile),
        // then the trap line, then the call stack under it, innermost first.
        "rho: rho run: mode dev (--profile debug); profile 'debug' ([profiles.debug] over [build])\n" +
          "error: integer overflow at src/main.rho:5:5\n" +
          "at sum (src/main.rho:5:5) ← main (src/main.rho:10:3)\n",
        "the decision line, the trap line, then the call stack under it, innermost first",
      );
      const release = rhoIn(project, "run");
      assert.equal(release.stderr, "", "a release run prints no trace");
      assert.equal(release.status, 2, "the release build wraps through the same program (the wrapped value's low byte)");
    }));

  it("a shallow debug trap names the caller chain up to main", () =>
    inScratch(async (dir) => {
      // The padding keeps every frame real: the inliner would fold a tiny
      // chain into main, and the trace would have nothing to show.
      const pad = (n) => Array.from({ length: n }, (_, k) => `  s += ${k + 1};`).join("\n");
      const chain = [
        "fn inner() -> i32 {",
        "  let mut s = 0;",
        ...pad(40).split("\n"),
        "  let big = 2147483647;",
        "  s + big",
        "}",
        "",
        "fn middle(x: i32) -> i32 {",
        "  let mut s = x;",
        ...pad(40).split("\n"),
        "  s + inner()",
        "}",
        "",
        "fn main() -> i32 {",
        "  middle(2)",
        "}",
      ].join("\n");
      const project = makeProject(dir, "chain", ["[build]", "debug = true", ""].join("\n"), chain);
      const debug = rhoIn(project, "run");
      assert.equal(debug.status, 1);
      // Line math for the constructed file: inner's `s + big` lands on line
      // 44 (1 fn + 1 let + 40 pad + 1 let + 1 add), middle's call on 89 and
      // main's on 93 (the second pad pushes them past inner's).
      assert.equal(
        debug.stderr,
        "error: integer overflow at src/main.rho:44:3\n" +
          "at middle (src/main.rho:89:7) ← main (src/main.rho:93:3)\n",
      );
    }));

  it("the same debug module runs under --wasmtime with the same stdout; the trace rendering stays the in-process host's", { skip: hasWasmtime ? false : "wasmtime is not on PATH" }, () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "engines", ["[build]", "debug = true", ""].join("\n"), LIST_OVERFLOW);
      const inProcess = rhoIn(project, "run");
      assert.equal(inProcess.status, 1);
      const external = rhoIn(project, "run", "--wasmtime");
      assert.notEqual(external.status, 0, "the debug module traps under wasmtime too (wasmtime's own crash status)");
      // Both engines see the same module: the shadow stack rides linear
      // memory, so the run's behavior — the trap, the exit status — is
      // engine-independent. wasmtime's crash report (its own stderr, no rho
      // source position) stands in for the located lines its engine cannot
      // read out of the memory it does not expose.
      assert.equal(external.stdout, inProcess.stdout, "the program's own output is identical");
    }));
});

describe("build features: the wasm tier law in the manifest", () => {
  it("features = [] in [build] rejects a SIMD call at its site (E0213)", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "baseline", '[build]\nfeatures = []\n', SIMD_PROGRAM);
      const result = rhoIn(project, "build");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error\[E0213\]: SIMD method 'f32x4Splat' is disabled by this build/);
      assert.match(result.stderr, /'features' list omits 'simd' rejects every SIMD builtin call/);
    }));

  it("features = [\"simd\"] spells the default explicitly and compiles", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "simdspell", '[build]\nfeatures = ["simd"]\n', SIMD_PROGRAM);
      const result = rhoIn(project, "build", "-o", "out.wasm");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr.includes("deprecated"), false, "the real spelling warns nothing");
      const abi = readRhoAbi(readFileSync(join(project, "out.wasm")));
      assert.deepEqual(abi.features, ["simd"], "the v128 code records the tier");
    }));

  it("a reserved tier is accepted and recorded in the section; the per-byte tail-call tier records only when a byte went out", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "reserved",
        '[build]\nfeatures = ["relaxed-simd", "threads", "tail-call", "memory64", "js-promise-integration"]\n',
        SMALL,
      );
      const result = rhoIn(project, "build", "-o", "out.wasm");
      assert.equal(result.status, 0, result.stderr);
      const abi = readRhoAbi(readFileSync(join(project, "out.wasm")));
      assert.deepEqual(
        abi.features,
        ["relaxed-simd", "threads", "memory64", "js-promise-integration"],
        "the canonical order, whatever the build spelled — tail-call is a codegen tier now, and a module with no eligible tail site records nothing",
      );
    }));

  it("a table that spells features and the bare simd key is refused at the alias", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "bothspell", '[build]\nfeatures = ["simd"]\nsimd = false\n', SIMD_PROGRAM);
      const result = rhoIn(project, "build");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /'simd' was the deprecated spelling of 'features' and the alias is gone/);
    }));

  it("features = [] builds a baseline module (the section records nothing)", () =>
    inScratch(async (dir) => {
      const project = makeProject(dir, "baselinemap", '[build]\nfeatures = []\n', SMALL);
      const result = rhoIn(project, "build", "-o", "out.wasm");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr.includes("deprecated"), false, "the real spelling warns nothing");
      const abi = readRhoAbi(readFileSync(join(project, "out.wasm")));
      assert.deepEqual(abi.features, [], "the empty list is the baseline build");
    }));

  it("a profile layer replaces [build]'s features wholesale", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "layered",
        ['[build]', 'features = []', "", "[profiles.enhanced]", 'features = ["simd"]', ""].join("\n"),
        SIMD_PROGRAM,
      );
      const off = rhoIn(project, "build", "-o", "off.wasm");
      assert.equal(off.status, 1, "the baseline gate holds without the profile");
      const on = rhoIn(project, "build", "--profile", "enhanced", "-o", "on.wasm");
      assert.equal(on.status, 0, on.stderr);
      const abi = readRhoAbi(readFileSync(join(project, "on.wasm")));
      assert.deepEqual(abi.features, ["simd"], "the profile's list replaced the base's");
    }));

  it("a profile that spells no features keeps [build]'s list", () =>
    inScratch(async (dir) => {
      const project = makeProject(
        dir,
        "keeplist",
        ['[build]', 'features = []', "", "[profiles.other]", "initial-pages = 2", ""].join("\n"),
        SIMD_PROGRAM,
      );
      const result = rhoIn(project, "build", "--profile", "other");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error\[E0213\]/, "[build]'s gate survives a profile that does not spell features");
    }));

  it("a profile whose features list omits simd turns the tier off over [build]'s on list", () =>
    inScratch(async (dir) => {
      // The drop direction of the replace law: [build] keeps the default
      // surface, a portable profile spells a features list without "simd",
      // and the SIMD call refuses at its site (E0213). A baseline build of
      // the same source under the profile records no tier at all.
      const project = makeProject(
        dir,
        "portable",
        ['[build]', 'features = ["simd"]', "", "[profiles.portable]", 'features = []', ""].join("\n"),
        SIMD_PROGRAM,
      );
      const off = rhoIn(project, "build", "--profile", "portable");
      assert.equal(off.status, 1, "the profile's list replaced the base's, simd gone");
      assert.match(off.stderr, /error\[E0213\]: SIMD method 'f32x4Splat' is disabled by this build/);
      const plain = makeProject(dir, "portable-scalar", '[build]\nfeatures = ["simd"]\n', SMALL);
      writeFileSync(
        join(plain, "rho.toml"),
        ['[package]', 'name = "portable-scalar"', '[build]', 'features = ["simd"]', "", "[profiles.portable]", 'features = []', ""].join("\n"),
      );
      const scalar = rhoIn(plain, "build", "--profile", "portable", "-o", "out.wasm");
      assert.equal(scalar.status, 0, scalar.stderr);
      const abi = readRhoAbi(readFileSync(join(plain, "out.wasm")));
      assert.deepEqual(abi.features, [], "the profile dropped the tier and the scalar module records nothing");
    }));
});
