/**
 * Black-box tests of the two module-inspection commands' edge paths that no
 * other CLI test reaches:
 *
 * - `rho abi`'s refusals — no input file, a missing file, a source file
 *   named where a module belongs (the build-first cure, the usage
 *   refusal's 2), a readable WebAssembly module that carries no rho_abi
 *   section (the producer cure) — and the happy path over a PROGRAM module
 *   (the link suite pins the library shape): the self-description lines,
 *   the artifacts beside the module, and `--out` moving them;
 * - `rho dts`'s never-fails-the-build law: a tree with one file that does
 *   not compile still exits 0, writes the declarations the good files
 *   earn, and counts the skipped file in the closing note; plus the two
 *   `--project` refusals the cache suite does not pin (a path that names
 *   nothing on disk, a file that is not a manifest).
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-abidts-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OK_MAIN = "fn main() -> i32 {\n  0\n}\n";

/** A WebAssembly module header and nothing else: readable, section-less. */
const WASM_HEADER = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

describe("rho abi — the module-file refusals", () => {
  it("no input file is a usage refusal naming the command's form", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "abi");
      assert.equal(result.status, 2);
      assert.equal(result.stderr, "error: 'rho abi' needs a module file — rho abi <file.wasm>\n");
      assert.equal(result.stdout, "");
    }));

  it("a missing module file does not resolve — the usage refusal's 2, the words every source command speaks", () =>
    inScratch((dir) => {
      const ghost = join(dir, "ghost.wasm");
      const result = rho("abi", ghost);
      assert.equal(result.status, 2);
      assert.equal(result.stderr, `error: '${ghost}' does not exist\n`);
    }));

  it("a source file named where a module belongs refuses with the build-first cure, exit 2", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), OK_MAIN);
      const result = rhoIn(dir, "abi", "plain.rho");
      assert.equal(result.status, 2);
      assert.equal(
        result.stderr,
        "error: 'plain.rho' is a source file, not a built module — 'rho abi' reads the rho_abi section a build writes; build first ('rho build'), then pass the module\n",
      );
      assert.equal(existsSync(join(dir, "plain.d.ts")), false, "no artifacts follow a refusal");
    }));

  it("a readable module without the section refuses with the producer cure", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "bare.wasm"), WASM_HEADER);
      const result = rhoIn(dir, "abi", "bare.wasm");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: 'bare.wasm' carries no readable rho_abi section — it is not a module the rho compiler built ('rho build' writes the section)\n",
      );
    }));
});

describe("rho abi — a program module's self-description", () => {
  it("a built program's module reads: the summary lines, the artifacts, --out moving them", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), OK_MAIN);
      const result = rho("build", join(dir, "prog.rho"), "-o", join(dir, "prog.wasm"));
      assert.equal(result.status, 0, result.stderr);

      const read = rhoIn(dir, "abi", "prog.wasm");
      assert.equal(read.status, 0, read.stderr);
      const lines = read.stdout.split("\n");
      assert.match(lines[0], /^module prog\.wasm — rho ABI 1\.\d+, core 1\.\d+$/);
      assert.equal(lines[1], "wrote prog.d.ts (declarations)");
      assert.equal(lines[2], "wrote prog.abi.json (ABI identity, memory layout and boundary signatures)");
      assert.equal(lines[3], "capabilities: wasi-streams", "a WASI command build declares its capability");
      assert.equal(lines[4], "", "nothing else rides stdout");

      // The artifacts landed beside the module, and they agree on the module.
      const dts = readFileSync(join(dir, "prog.d.ts"), "utf8");
      assert.match(dts, /^\/\/ Module: prog\.$/m);
      const abiJson = JSON.parse(readFileSync(join(dir, "prog.abi.json"), "utf8"));
      assert.equal(abiJson.module, "prog");

      // --out moves both artifacts into the named directory.
      const moved = rhoIn(dir, "abi", "prog.wasm", "--out", "abiout");
      assert.equal(moved.status, 0, moved.stderr);
      assert.equal(moved.stdout.split("\n")[1], "wrote abiout/prog.d.ts (declarations)");
      assert.ok(existsSync(join(dir, "abiout", "prog.d.ts")));
      assert.ok(existsSync(join(dir, "abiout", "prog.abi.json")));
    }));
});

describe("rho dts — the never-fails-the-build law", () => {
  it("a file that does not compile is skipped and counted; the pass still exits 0", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "good.rho"), "pub fn good() -> i32 {\n  1\n}\n");
      writeFileSync(join(dir, "broken.rho"), "fn broken( {\n");
      const result = rhoIn(dir, "dts");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      // The good file earned its declarations; the broken one earned none,
      // and the closing note counts exactly what was skipped. The law is
      // the manual's: the pass never fails the build — `rho check` is the
      // gate.
      const root = realpathSync(dir);
      assert.equal(
        result.stdout,
        `wrote good.rho.d.ts\n1 declaration under ${root}\nnote: 1 file compile only inside their project's imports — no declarations beside them\n`,
        JSON.stringify(result.stdout),
      );
      assert.ok(existsSync(join(dir, "good.rho.d.ts")));
      assert.equal(existsSync(join(dir, "broken.rho.d.ts")), false, "no declarations beside the broken file");
    }));

  it("--project naming nothing on disk is a usage refusal naming the path", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "dts", "--project", "nowhere");
      assert.equal(result.status, 2);
      assert.equal(result.stderr, "error: --project 'nowhere' names nothing on disk\n");
    }));

  it("--project naming a file that is not a manifest refuses with the cure", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "good.rho"), OK_MAIN);
      const result = rhoIn(dir, "dts", "--project", "good.rho");
      assert.equal(result.status, 2);
      assert.equal(
        result.stderr,
        "error: --project 'good.rho' names no rho.toml — a directory with a rho.toml at or above it, or the rho.toml itself\n",
      );
    }));
});
