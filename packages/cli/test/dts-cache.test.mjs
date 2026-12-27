/**
 * Black-box tests of the shared compile cache and the declarations pass:
 * `rho build` answers the same bytes from `.rho-cache/` on the second run
 * (the cache file IS the build's source of bytes once warm), and
 * `rho dts --project` writes a `.d.ts` beside every `.rho` under the
 * project root — the CI spelling of the bundler plugins' build-start pass,
 * so a fresh checkout type-checks before any build runs. Each run starts
 * the built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-dtscache-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

const PROGRAM = [
  'import "lib" as l;',
  "",
  "fn main() -> i32 {",
  "  println(l.twice(21));",
  "  0",
  "}",
  "",
].join("\n");

const LIB = [
  "pub fn twice(n: i32) -> i32 {",
  "  n * 2",
  "}",
  "",
].join("\n");

/** A two-file project: src/main.rho imports lib.rho. */
function makeProject(dir) {
  const project = join(dir, "app");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n');
  writeFileSync(join(project, "src", "main.rho"), PROGRAM);
  writeFileSync(join(project, "src", "lib.rho"), LIB);
  return project;
}


/**
 * Attest the entry record to the bytes already sitting in the cache's .wasm
 * file: the record is the bytes' authority, so a swap the record carries is
 * a hit the build serves.
 */
function attestEntry(project, bytes) {
  const cache = join(project, ".rho-cache");
  const jsonPath = join(cache, readdirSync(cache).find((f) => f.endsWith(".json")));
  const entry = JSON.parse(readFileSync(jsonPath, "utf8"));
  entry.wasmSha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(jsonPath, JSON.stringify(entry));
}

describe("the shared compile cache under rho build", () => {
  it("a warm rebuild serves the cache's bytes, byte-identically", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir);
      const first = rhoIn(project, "build");
      assert.equal(first.status, 0, `the cold build failed:\n${first.stderr}`);
      const coldWasm = readFileSync(join(project, "target", "app", "app.wasm"));
      assert.ok(existsSync(join(project, ".rho-cache")), "the cache lives beside the manifest");
      const cacheFiles = readdirSync(join(project, ".rho-cache")).filter((f) => f.endsWith(".wasm"));
      assert.equal(cacheFiles.length, 1, `one compiled project in the cache: ${cacheFiles.join(", ")}`);
      // The cache's bytes are the build's output (no wasm-opt in the plain
      // build, so the stored module IS the artifact).
      assert.deepEqual(readFileSync(join(project, ".rho-cache", cacheFiles[0])), coldWasm);
      // The warm build: point the cache at a sentinel — if the second
      // build answers from the cache, the artifact carries the sentinel.
      // The record is the bytes' authority, so the swap attests itself in
      // the record; a swap the record does not carry is the integrity
      // law's miss, pinned in run-cache.test.mjs.
      const sentinel = Buffer.from(coldWasm);
      sentinel[64] = (sentinel[64] + 1) % 256;
      writeFileSync(join(project, ".rho-cache", cacheFiles[0]), sentinel);
      attestEntry(project, sentinel);
      const second = rhoIn(project, "build");
      assert.equal(second.status, 0, `the warm build failed:\n${second.stderr}`);
      assert.deepEqual(readFileSync(join(project, "target", "app", "app.wasm")), sentinel, "the warm build answers the cache's bytes");
      // An edit misses: the sentinel must not survive a source change.
      writeFileSync(join(project, "src", "main.rho"), PROGRAM.replace("twice(21)", "twice(20)"));
      const third = rhoIn(project, "build");
      assert.equal(third.status, 0, `the edited build failed:\n${third.stderr}`);
      const edited = readFileSync(join(project, "target", "app", "app.wasm"));
      assert.notDeepEqual(edited, sentinel, "an edited project recompiles");
      assert.equal(edited.length, coldWasm.length, "the rebuilt module carries the same shape");
      const run = rhoIn(project, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "40\n", "the edited build serves the edited source");
    });
  });

  it("a cache answer is byte-identical to the compile it stands for", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir);
      const first = rhoIn(project, "build");
      assert.equal(first.status, 0, `the cold build failed:\n${first.stderr}`);
      // Wipe the cache: the next build recompiles. Its output must equal
      // the cached answer, byte for byte — the cache never changes what a
      // build means, only where the bytes come from.
      rmSync(join(project, ".rho-cache"), { recursive: true, force: true });
      const second = rhoIn(project, "build");
      assert.equal(second.status, 0, `the rebuilt build failed:\n${second.stderr}`);
      assert.deepEqual(
        readFileSync(join(project, "target", "app", "app.wasm")),
        readFileSync(join(project, ".rho-cache", readdirSync(join(project, ".rho-cache")).find((f) => f.endsWith(".wasm")))),
      );
    });
  });
});

describe("rho dts --project", () => {
  it("writes declarations beside every .rho, so a fresh checkout type-checks", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir);
      // No declarations exist yet, and no build has run.
      assert.ok(!existsSync(join(project, "src", "main.rho.d.ts")));
      assert.ok(!existsSync(join(project, "src", "lib.rho.d.ts")));
      const run = rhoIn(project, "dts", "--project", ".");
      assert.equal(run.status, 0, `dts failed:\n${run.stderr}`);
      assert.ok(run.stdout.includes("2 declarations"), run.stdout);
      assert.match(run.stdout, /main\.rho\.d\.ts/);
      assert.match(run.stdout, /lib\.rho\.d\.ts/);
      // The declarations match the real surfaces.
      const main = readFileSync(join(project, "src", "main.rho.d.ts"), "utf8");
      assert.ok(main.includes("export declare const main: () => number;"), main);
      assert.ok(main.includes("export declare function setWrite"), main);
      const lib = readFileSync(join(project, "src", "lib.rho.d.ts"), "utf8");
      assert.ok(lib.includes("export declare const twice: (n: number) => number;"), lib);
      // A second pass stays quiet: no new writes, same summary.
      const again = rhoIn(project, "dts");
      assert.equal(again.status, 0, again.stderr);
      assert.ok(!again.stdout.includes("wrote "), "an unchanged pass writes nothing new");
      assert.ok(again.stdout.includes("2 declarations"), again.stdout);
      // The cache rode along: the compiles are recorded beside the manifest.
      assert.ok(existsSync(join(project, ".rho-cache")), "the declarations pass rides the shared cache");
    });
  });

  it("a file that compiles only inside its imports gets no declarations and the pass still succeeds", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir);
      // A unit the project's imports never reach, and which does not
      // compile alone (it names a binding nothing provides).
      writeFileSync(join(project, "src", "orphan.rho"), "fn gone() -> i32 {\n  neverDeclared\n}\n");
      const run = rhoIn(project, "dts", "--project", ".");
      assert.equal(run.status, 0, `dts must not fail on a standalone-broken unit:\n${run.stderr}`);
      assert.ok(run.stdout.includes("note: 1 file"), run.stdout);
      assert.ok(!existsSync(join(project, "src", "orphan.rho.d.ts")), "the broken unit gets no declarations");
    });
  });

  it("a project spelled with no rho.toml above it is refused naming the cure", async () => {
    await inScratch(async (dir) => {
      const bare = join(dir, "bare");
      mkdirSync(join(bare, "src"), { recursive: true });
      writeFileSync(join(bare, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      const run = rhoIn(bare, "dts", "--project", ".");
      assert.equal(run.status, 2, "a bare directory refuses");
      assert.match(run.stderr, /no rho\.toml/);
      assert.match(run.stderr, /rho\.toml itself/);
      // The default (no --project) is the same enclosing-project law the
      // help page spells: a manifest-less working directory refuses instead
      // of silently walking whatever tree the shell sits in.
      const bareDefault = rhoIn(bare, "dts");
      assert.equal(bareDefault.status, 2, "the bare default refuses");
      assert.equal(
        bareDefault.stderr,
        "error: no rho.toml found in this directory or above — 'rho dts' walks a rho project's tree; 'rho init' scaffolds one\n",
      );
    });
  });
});
