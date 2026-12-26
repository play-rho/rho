/**
 * Black-box tests of `rho run` on a COMPILED module: the command takes a
 * `.wasm` beside a `.rho` source, skips compilation, and runs the bytes
 * through the same host law — WASI shims, the built-in clock, `--extern`
 * shims, and the `rho.oom` hook bound when the module's own imports declare
 * it. Each run starts the built CLI as a new process, exactly the way a user
 * does; the prebuilt path's outputs and statuses are asserted EQUAL to the
 * same program run from source, so the two engines of `rho run` cannot drift.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RHO_ABI_MAJOR, RHO_ABI_MINOR, compile, readRhoAbi } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI with bytes piped to its stdin. */
function rhoWithStdin(input, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-run-wasm-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Compile `source` to `out.wasm` in `dir`; asserts the build succeeded. */
function build(dir, name, source, ...flags) {
  const file = join(dir, `${name}.rho`);
  writeFileSync(file, source);
  const out = join(dir, `${name}.wasm`);
  const proc = rho("build", file, "-o", out, ...flags);
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  return out;
}

const HELLO = 'fn main() -> i32 {\n  println("hello from wasm");\n  0\n}\n';

const ECHO_LINES =
  'fn main() -> i32 {\n  let mut lines = 0;\n  while true {\n    let line = match readLine() {\n      Some(l) => l,\n      None => "",\n    };\n    if line == "" {\n      break;\n    }\n    lines += 1;\n    println(line);\n  }\n  println("echoed ${lines}");\n  0\n}\n';

const EXTERN_PROG =
  'extern "env" fn scale(x: i32) -> i32;\nfn main() -> i32 {\n  println(scale(21));\n  0\n}\n';

/**
 * A program that keeps allocating until a capped module runs out of memory
 * (the same shape build.test.mjs pins): two million pushes far exceed a
 * single 64 KiB page's heap. Never run it without a maximum.
 */
const OOM_PROGRAM =
  "fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  for i in 0..2000000 {\n    a.push(i);\n  }\n  0\n}\n";

/**
 * The byte offset of the `rho_abi` section's version field in a compiled
 * module — the LEB128 byte that follows the section's name — so a test can
 * rewrite it and hand `rho run` a module "another compiler generation"
 * built. The offset is the rho_abi payload's first byte — the prologue's
 * abiMajor low half. Returns -1 when the module carries no such section
 * (then the test using it fails loudly, as it should).
 */
function abiMajorByteOffset(wasm) {
  const name = Buffer.from("rho_abi");
  const at = wasm.indexOf(name);
  return at < 0 ? -1 : at + name.length;
}

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

describe("rho run on a compiled module", () => {
  it("prints the same stdout with the same exit status as running the source", async () => {
    await inScratch((dir) => {
      const out = build(dir, "hello", HELLO);
      const fromSource = rho("run", join(dir, "hello.rho"));
      const fromWasm = rho("run", out);
      assert.equal(fromWasm.status, fromSource.status);
      assert.equal(fromWasm.status, 0);
      assert.equal(fromWasm.stdout, fromSource.stdout);
      assert.equal(fromWasm.stdout, "hello from wasm\n");
      assert.equal(fromWasm.stderr, "");
    });
  });

  it("streams stdin through the prebuilt module exactly as through the source", async () => {
    await inScratch((dir) => {
      const out = build(dir, "echo", ECHO_LINES);
      const input = "first\nsecond\n";
      const fromSource = rhoWithStdin(input, "run", join(dir, "echo.rho"));
      const fromWasm = rhoWithStdin(input, "run", out);
      assert.equal(fromWasm.status, 0, fromWasm.stderr);
      assert.equal(fromWasm.stdout, fromSource.stdout);
      assert.equal(fromWasm.stdout, "first\nsecond\nechoed 2\n");
    });
  });

  it("binds --extern shims for the prebuilt module like for the source", async () => {
    await inScratch((dir) => {
      const out = build(dir, "ext", EXTERN_PROG);
      const shim = join(dir, "shim.mjs");
      writeFileSync(shim, "export function scale(x) { return x * 2; }\n");
      const flag = `--extern=env=${shim}`;
      const fromSource = rho("run", join(dir, "ext.rho"), flag);
      const fromWasm = rho("run", out, flag);
      assert.equal(fromWasm.status, 0, fromWasm.stderr);
      assert.equal(fromWasm.stdout, fromSource.stdout);
      assert.equal(fromWasm.stdout, "42\n");
    });
  });

  it("binds the rho.oom hook when the module's own imports declare it — no flag", async () => {
    await inScratch((dir) => {
      const out = build(dir, "oom", OOM_PROGRAM, "--oom-hook", "--max-pages", "1");
      const fromWasm = rho("run", out);
      assert.equal(fromWasm.status, 1);
      // The hook path: the module's allocator called rho.oom(bytes, site)
      // and the shim threw RhoOOM — the same line a flag-run source prints,
      // the refused size and the pages against the maximum (this program's
      // wall is a helper-side buffer growth, so no site names).
      assert.match(fromWasm.stderr, /^error: out of memory \(\d+ bytes\) \(pages 1\/1\)\n$/);
    });
  });

  it("runs under --wasmtime like the freshly compiled module does", { skip: !hasWasmtime }, async () => {
    await inScratch((dir) => {
      const out = build(dir, "hello", HELLO);
      const fromSource = rho("run", join(dir, "hello.rho"), "--wasmtime");
      const fromWasm = rho("run", out, "--wasmtime");
      assert.equal(fromWasm.status, 0, fromWasm.stderr);
      assert.equal(fromWasm.status, fromSource.status);
    });
  });

  it("refuses --wasmtime for a hook module, naming the hook", { skip: !hasWasmtime }, async () => {
    await inScratch((dir) => {
      const out = build(dir, "oom", OOM_PROGRAM, "--oom-hook", "--max-pages", "1");
      const fromWasm = rho("run", out, "--wasmtime");
      assert.equal(fromWasm.status, 2);
      assert.match(fromWasm.stderr, /needs the in-process engine/);
    });
  });

  it("refuses a module another compiler generation built, with the host's mismatch message", async () => {
    await inScratch((dir) => {
      const out = build(dir, "hello", HELLO);
      const bytes = readFileSync(out);
      const at = abiMajorByteOffset(bytes);
      assert.ok(at >= 0, "the compiled module carries a rho_abi section");
      assert.equal(bytes[at], RHO_ABI_MAJOR, "the prologue's abiMajor sits where the walker says");
      // One past the host's major: a different generation, refused.
      bytes[at] = RHO_ABI_MAJOR + 1;
      const other = join(dir, "other.wasm");
      writeFileSync(other, bytes);
      const patched = readRhoAbi(readFileSync(other), { refuse: () => {} });
      assert.equal(patched, undefined, "the patched module refuses");
      const proc = rho("run", other);
      assert.equal(proc.status, 1);
      assert.equal(
        proc.stderr,
        "error: module needs rho ABI " +
          `${RHO_ABI_MAJOR + 1}.${RHO_ABI_MINOR}, this host implements ${RHO_ABI_MAJOR}.${RHO_ABI_MINOR} — recompile the module\n`,
      );
    });
  });

  it("refuses bytes that are not a rho module, naming the file and the cure", async () => {
    await inScratch((dir) => {
      const bare = join(dir, "bare.wasm");
      // A valid wasm module with no rho_abi section: an empty module.
      writeFileSync(bare, new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      const proc = rho("run", bare);
      assert.equal(proc.status, 1);
      assert.match(proc.stderr, /^error: '.*bare\.wasm' is not a rho module/);
      assert.match(proc.stderr, /no rho_abi section/);
    });
  });

  it("refuses a module the engine's own validation rejects, in the CLI's voice — no raw stack", async () => {
    await inScratch((dir) => {
      // A wasm-valid, rho_abi-valid module whose functions pass the
      // compiler (which imposes no size budget) and fail the engine's own
      // local budget at instantiate — the class every other refusal family
      // answers with a named `error:` line, so the engine's death speaks
      // in the CLI's voice too, exit 1.
      const elems = Array.from({ length: 30000 }, (_, i) => i % 97);
      const compiled = compile(
        `fn main() -> i32 {\n  let a = [${elems.join(", ")}];\n  let mut s = 0;\n  for v in a { s += v; }\n  return s;\n}\n`,
        { path: join(dir, "wide.rho") },
      );
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      const out = join(dir, "wide.wasm");
      writeFileSync(out, compiled.wasm);
      const proc = rho("run", out);
      assert.equal(proc.status, 1);
      assert.match(proc.stderr, /^error: /);
      assert.match(proc.stderr, /fails the WebAssembly engine's own validation/);
      assert.match(proc.stderr, /local count too large/);
      assert.doesNotMatch(proc.stderr, /node:internal/);
    });
  });

  it("refuses the build flags beside a prebuilt module — they shape compilation", async () => {
    await inScratch((dir) => {
      const out = build(dir, "hello", HELLO);
      for (const [flag, value] of [
        ["--initial-pages", "2"],
        ["--max-pages", "3"],
        ["--stack-budget", "10"],
        ["--fixed-memory", undefined],
        ["--oom-hook", undefined],
        ["--profile", "small"],
      ]) {
        const args = value === undefined ? [flag] : [flag, value];
        const proc = rho("run", out, ...args);
        assert.equal(proc.status, 2, `${flag} must refuse beside a module`);
        assert.match(proc.stderr, new RegExp(`^error: ${flag} shapes compilation`), `${flag} names itself`);
        assert.match(proc.stderr, /is already compiled/);
      }
    });
  });

  it("reads the module raw: a missing file and a directory keep the named errors", async () => {
    await inScratch((dir) => {
      const missing = rho("run", join(dir, "nope.wasm"));
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /^error: '.*nope\.wasm' does not exist/);
      const module = join(dir, "folder.wasm");
      mkdirSync(module);
      const proc = rho("run", module);
      assert.equal(proc.status, 2);
      assert.match(proc.stderr, /is a directory, not a WebAssembly module/);
    });
  });

  it("refuses a dynamic library module, naming the shape and the loader cure", async () => {
    await inScratch((dir) => {
      // A library artifact set: the --shared build's module is the DYNAMIC
      // shape — its import section names rho.core, and no engine of this
      // CLI provides a core instance. The gate refuses it before any main
      // question arises; the cure is the package loader the artifact set
      // shipped.
      const file = join(dir, "libmod.rho");
      writeFileSync(file, "pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n");
      const out = join(dir, "dist");
      const proc = rho("build", file, "--lib", "--shared", "--out", out);
      assert.equal(proc.status, 0, proc.stderr || proc.stdout);
      const run = rho("run", join(out, "libmod.wasm"));
      assert.equal(run.status, 1);
      assert.match(run.stderr, /is a dynamic rho library/);
      assert.match(run.stderr, /rho\.core/);
      assert.match(run.stderr, /<name>\.js/);
    });
  });

  it("names the module acceptance in the manual", async () => {
    const help = rho("help", "run");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /\[<file\.rho>\|<dir>\|<module\.wasm>\]/);
    assert.match(help.stdout, /rho run app\.wasm/);
    assert.match(help.stdout, /rho_abi/);
    assert.match(help.stdout, /\[<file\.rho>\|<dir>\|<module\.wasm>\]/);
  });
});
