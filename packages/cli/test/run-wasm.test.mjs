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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

/** The repo root (the test walks up until the tools directory answers) —
 * the bounded-child pin caps its child with the repo's own watchdog, the
 * way wide-literal.test.ts does. */
function repoRoot() {
  let dir = fileURLToPath(new URL(".", import.meta.url));
  for (;;) {
    if (existsSync(dir + "tools/memwatch.py")) return dir;
    const parent = fileURLToPath(new URL("..", pathToFileURL(dir.endsWith("/") ? dir : dir + "/")));
    if (parent === dir) throw new Error("repo root with tools/memwatch.py not found");
    dir = parent;
  }
}

const hasMemwatch = (() => {
  if (spawnSync("python3", ["--version"], { encoding: "utf8" }).status !== 0) return false;
  try {
    return existsSync(repoRoot() + "tools/memwatch.py");
  } catch {
    return false;
  }
})();

/** Run `args` under the repo's watchdog runner — the child and its whole
 * process tree die at the named budgets, so a heavy or regressed leg lands
 * as a failed assert here instead of a dead test host. */
function memwatch(args, env = {}) {
  return spawnSync(
    "python3",
    [repoRoot() + "tools/memwatch.py", "run", ...args],
    { encoding: "utf8", timeout: 180000, env: { ...process.env, ...env } },
  );
}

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

  it("runs the width the engine's local budget once refused — the hoisted-pair cure made the 30000-wide literal legal", { skip: hasMemwatch ? false : "python3 is not on PATH: the bounded-child pin caps with the repo's tools/memwatch.py" }, async () => {
    await inScratch((dir) => {
      // The width this file once pinned as an engine refusal: the
      // 30,000-element scalar literal used to lower two IR temporaries per
      // element (~60k declared locals in main) and the engine's own local
      // budget refused the module at instantiate. The hoisted
      // receiver/element pair (the wide-literal cure; wide-literal.test.ts
      // holds the shape pin) makes main's declared local count
      // width-independent — 56 measured at any width — so the same width
      // now builds through the gate and runs to its own semantics: the
      // silent program's stdout is the CLI's echo of main's return
      // (1,439,055, the sum of i % 97 over 30,000 elements) and the exit
      // status is that i32 truncated to a byte, 79. The child is
      // watchdog-capped like the wide-literal suite's, so the suite's
      // process never feels the leg: a regression to the per-element
      // temporary shape reds this pin at the old law (the ~60k-local module
      // meets the engine's refusal — the gate's assert fails) or, at the
      // memory-breaching widths between the two laws, under the cap inside
      // the child.
      const child = `
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const cli = process.env.RHO_RUNWASM_CLI;
const dir = process.env.RHO_RUNWASM_DIR;
const elems = Array.from({ length: 30000 }, (_, i) => i % 97);
const file = dir + "/wide.rho";
const src = ["fn main() -> i32 {", "  let a = [" + elems.join(", ") + "];", "  let mut s = 0;", "  for v in a { s += v; }", "  return s;", "}", ""].join("\\n");
writeFileSync(file, src);
const build = spawnSync(process.execPath, [cli, "build", file, "-o", dir + "/wide.wasm"], { encoding: "utf8" });
process.stdout.write("BUILD:" + JSON.stringify({ status: build.status, stderr: build.stderr }) + "\\n");
if (build.status !== 0) process.exit(0);
const run = spawnSync(process.execPath, [cli, "run", dir + "/wide.wasm"], { encoding: "utf8" });
process.stdout.write("RUN:" + JSON.stringify({ status: run.status, stdout: run.stdout, stderr: run.stderr }) + "\\n");
process.exit(0);
`;
      const wrapped = memwatch(
        ["--process-mib", "1024", "--tree-mib", "2048", "--timeout", "120", "--quiet", "--",
          process.execPath, "--input-type=module", "-e", child],
        { RHO_RUNWASM_CLI: CLI, RHO_RUNWASM_DIR: dir },
      );
      assert.equal(
        wrapped.status, 0,
        `the watchdog-capped child did not survive the formerly-refusing width ` +
          `(exit ${wrapped.status}; a first-call memory breach means the per-element ` +
          `temporary shape is back)\nstdout: ${wrapped.stdout}\nstderr: ${wrapped.stderr}`,
      );
      const buildLine = wrapped.stdout.split("\n").find((l) => l.startsWith("BUILD:"));
      const runLine = wrapped.stdout.split("\n").find((l) => l.startsWith("RUN:"));
      assert.ok(buildLine, `child printed no build line\nstdout: ${wrapped.stdout}\nstderr: ${wrapped.stderr}`);
      assert.ok(runLine, `child printed no run line\nstdout: ${wrapped.stdout}\nstderr: ${wrapped.stderr}`);
      const built = JSON.parse(buildLine.slice("BUILD:".length));
      assert.equal(built.status, 0, `the gate must accept the cured width: ${built.stderr}`);
      const run = JSON.parse(runLine.slice("RUN:".length));
      assert.equal(run.status, 79, `main's own truncated return: ${run.stderr}`);
      assert.equal(run.stdout, "1439055\n");
      assert.equal(run.stderr, "");
    });
  });

  it("refuses a module past an engine limit the named budgets do not cover — in the CLI's voice — no raw stack", async () => {
    await inScratch((dir) => {
      // The frame-budget class — the local-count cliff a source spelling
      // used to die of (the `[T; N]` repeat twin's frame lowers 3 locals
      // per element, crossing the engines' 50,000-local function limit at
      // N = 16,666) — refuses at COMPILE time now under the named
      // diagnostics (E0220 the fixed array's width law, E0400 the lowering's
      // function frame budget; the compiler suite pins both faces' exact
      // messages and spans in frame-budget.test.ts), so a source spelling no
      // longer reaches the gate this test pins. What still does: a heap
      // spelling whose EMITTED FUNCTION BYTES pass an engine wall the
      // compiler imposes no budget on — the function-size limit
      // (7,654,321 bytes), which answers a 140,000-element heap literal
      // (width-independent locals, so E0220 and E0400 hold their silence
      // exactly as the heap-literal law intends) with the same
      // CompileError class and the same CLI voice: exit 1, the engine's own
      // complaint named under the artifact's path — never the raw Node
      // stack an uncaught CompileError printed.
      const elems = Array.from({ length: 140000 }, (_, i) => i % 97);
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
      assert.match(proc.stderr, /maximum function size/);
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
        ["--opt", "none"],
        ["--features", "simd"],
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
