/**
 * Black-box tests of `rho run --extern`: the flag that gives a program's
 * `extern` declarations their host functions. Each run starts the built CLI
 * as a new process, the way a user does, with the shim ES modules written to
 * a scratch directory.
 *
 * Pinned here: the mapping law (a shim's default-export object is the
 * namespace's function table, otherwise its named exports are; only callable
 * entries count), the raw value law (i64 crosses as BigInt in both
 * directions), the default `env` namespace, the reserved host namespaces,
 * the one-shim-per-namespace law, and the shortfall message that names
 * exactly the `namespace.name` pairs a run could not supply — with and
 * without the flag.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI from inside `dir` (project mode walks up from there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-extern-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The program every happy-path test runs: two env externs, both called. */
const PROGRAM = [
  'extern "env" fn mul(a: i32, b: i32) -> i32;',
  'extern "env" fn widen(n: i32) -> i64;',
  "fn main() -> i32 {",
  "  let p = mul(6, 7);",
  "  let w = widen(p);",
  "  println(p);",
  "  println(w);",
  "  0",
  "}",
].join("\n");

describe("rho run --extern", () => {
  it("a shim's named exports provide the namespace's functions; i64 crosses as BigInt", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// i32 arguments arrive as numbers; an i64 result must be a BigInt.",
          "export function mul(a, b) { return a * b; }",
          "export function widen(n) { return BigInt(n) * 10n; }",
          "",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "42\n420\n");
    }));

  it("a default-exporting object is the namespace's table, named exports aside", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(
        join(dir, "obj.mjs"),
        [
          "// No named exports: the default object is the whole table.",
          "const table = { mul: (a, b) => a * b, widen: (n) => BigInt(n) * 10n };",
          "export default table;",
          "",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "obj.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "42\n420\n");
    }));

  it("a spec without a namespace defaults to 'env'", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "shim.mjs"), "export const mul = (a, b) => a * b;\nexport const widen = (n) => BigInt(n) * 10n;\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", join(dir, "shim.mjs"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "42\n420\n");
    }));

  it("two namespaces compose: each --extern names one shim module", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        [
          'extern "env" fn mul(a: i32, b: i32) -> i32;',
          'extern "host" fn offset(n: i32) -> i32;',
          "fn main() -> i32 {",
          "  println(offset(mul(2, 3)));",
          "  0",
          "}",
        ].join("\n"),
      );
      writeFileSync(join(dir, "env.mjs"), "export const mul = (a, b) => a * b;\n");
      writeFileSync(join(dir, "host.mjs"), "export const offset = (n) => n + 100;\n");
      const result = rho(
        "run",
        join(dir, "prog.rho"),
        "--extern", `env=${join(dir, "env.mjs")}`,
        "--extern", `host=${join(dir, "host.mjs")}`,
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "106\n");
    }));

  it("an extern used from an imported file resolves through the same flag", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        'import "lib";\n\nfn main() -> i32 {\n  println(lib.scaled(21));\n  0\n}\n',
      );
      writeFileSync(join(dir, "lib.rho"), 'extern "env" fn scale(n: i32) -> i32;\n\npub fn scaled(n: i32) -> i32 {\n  scale(n)\n}\n');
      writeFileSync(join(dir, "shim.mjs"), "export const scale = (n) => n * 2;\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "42\n");
    }));

  it("an export spelled with the exact wasm field wins over the plain name", () =>
    inScratch((dir) => {
      // The wasm import field a lib.rho extern carries is `lib.scale`; the
      // shim provides both spellings, and the exact one must win.
      writeFileSync(
        join(dir, "prog.rho"),
        'import "lib";\n\nfn main() -> i32 {\n  println(lib.scaled(21));\n  0\n}\n',
      );
      writeFileSync(join(dir, "lib.rho"), 'extern "env" fn scale(n: i32) -> i32;\n\npub fn scaled(n: i32) -> i32 {\n  scale(n)\n}\n');
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "export const scale = () => { throw new Error('plain name must not bind'); };",
          "const field = (n) => n * 2;",
          'export { field as "lib.scale" };',
          "",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "42\n");
    }));

  it("a shim missing a wanted export errors naming the pair and the flag", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "partial.mjs"), "export const mul = (a, b) => a * b;\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "partial.mjs")}`);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /needs host imports \(env\.widen\) — the --extern modules do not provide them/,
      );
      assert.equal(result.stdout, "");
    }));

  it("a non-function export does not provide the name", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "shim.mjs"), "export const mul = (a, b) => a * b;\nexport const widen = 42;\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /needs host imports \(env\.widen\)/);
    }));

  it("a shim whose i64 answer is a Number fails the run as one clean line, not an engine stack", () =>
    inScratch((dir) => {
      // `widen` declares `-> i64`; a Number is not a BigInt, and the wasm
      // boundary refuses it as the call crosses back. The refusal is the
      // run's own failure shape — one `error:` line naming the host
      // function — never the raw TypeError with its wasm frames.
      const program = [
        'extern "env" fn widen(n: i32) -> i64;',
        "fn main() -> i32 {",
        "  println(widen(7));",
        "  0",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "prog.rho"), program);
      writeFileSync(join(dir, "shim.mjs"), "export const widen = (n) => n + 1;\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(
        result.stderr,
        `error: module '${join(dir, "prog.rho")}' a host function failed: Cannot convert 8 to a BigInt\n`,
      );
    }));

  it("a shim that throws fails the run as one clean line carrying the shim's own error", () =>
    inScratch((dir) => {
      const program = [
        'extern "env" fn widen(n: i32) -> i64;',
        "fn main() -> i32 {",
        "  println(widen(7));",
        "  0",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "prog.rho"), program);
      writeFileSync(join(dir, "shim.mjs"), "export const widen = () => { throw new Error('shim exploded'); };\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(
        result.stderr,
        `error: module '${join(dir, "prog.rho")}' a host function failed: shim exploded\n`,
      );
    }));

  it("without the flag the message names the built-in host surfaces", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /needs host imports \(env\.mul, env\.widen\) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface \(exit, the cancellation poll\) and the instrumented build's no-op rho_debug step hook; supply these with --extern/,
      );
    }));

  it("a spec with an empty namespace or an empty path is a usage error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "shim.mjs"), "export const mul = (a, b) => a * b;\nexport const widen = (n) => n;\n");
      let result = rho("run", join(dir, "prog.rho"), "--extern", `=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /expected \[<namespace>=\]<module\.mjs>/);
      result = rho("run", join(dir, "prog.rho"), "--extern", "env=");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /expected \[<namespace>=\]<module\.mjs>/);
    }));

  it("the host's own namespaces refuse the flag", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "shim.mjs"), "export const fd_write = () => 0;\n");
      let result = rho("run", join(dir, "prog.rho"), "--extern", `wasi_snapshot_preview1=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /'wasi_snapshot_preview1' is provided by rho run itself/);
      result = rho("run", join(dir, "prog.rho"), "--extern", `rho=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /'rho' is provided by rho run itself/);
    }));

  it("one namespace cannot be provided twice", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "a.mjs"), "export const mul = (a, b) => a * b;\n");
      writeFileSync(join(dir, "b.mjs"), "export const widen = (n) => BigInt(n);\n");
      const result = rho(
        "run",
        join(dir, "prog.rho"),
        "--extern", `env=${join(dir, "a.mjs")}`,
        "--extern", `env=${join(dir, "b.mjs")}`,
      );
      assert.equal(result.status, 2);
      assert.match(result.stderr, /namespace 'env' is provided twice/);
    }));

  it("a shim that cannot load is a clean error naming the path", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const missing = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "missing.mjs")}`);
      assert.equal(missing.status, 2);
      // The not-found shape names where the resolver looked and the path
      // law, never the loader's raw text (which reads like a bug here).
      assert.equal(
        missing.stderr,
        `error: --extern: failed to load '${join(dir, "missing.mjs")}': no module file there (looked for '${join(dir, "missing.mjs")}') — the path resolves against the working directory\n`,
      );

      // Any other failure keeps the loader's own message: it says what broke.
      writeFileSync(join(dir, "broken.mjs"), "this is ( not valid js ;;;\n");
      const broken = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "broken.mjs")}`);
      assert.equal(broken.status, 2);
      assert.match(broken.stderr, /^error: --extern: failed to load '.*broken\.mjs': /);
      assert.doesNotMatch(broken.stderr, /no module file there/);
    }));

  it("--extern refuses --wasmtime, which cannot link host functions", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "shim.mjs"), "export const mul = (a, b) => a * b;\nexport const widen = (n) => BigInt(n);\n");
      const result = rho("run", join(dir, "prog.rho"), "--extern", `env=${join(dir, "shim.mjs")}`, "--wasmtime");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /--extern applies to the in-process engine only/);
    }));

  it("the flag composes with the build flags and with project mode", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      writeFileSync(join(dir, "shim.mjs"), "export const mul = (a, b) => a * b;\nexport const widen = (n) => BigInt(n) * 10n;\n");
      const single = rho(
        "run",
        join(dir, "prog.rho"),
        "--extern", `env=${join(dir, "shim.mjs")}`,
        "--initial-pages", "1",
        "--oom-hook",
      );
      assert.equal(single.status, 0, single.stderr);
      assert.equal(single.stdout, "42\n420\n");

      // Project mode: the manifest is found by walking up, the entry builds,
      // and the same extern groups ride on the run. The project imports the
      // single-function shim by the default namespace spelling to prove that
      // law rides along too.
      writeFileSync(join(dir, "only-mul.mjs"), "export const mul = (a, b) => a * b;\n");
      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "externed"\n');
      writeFileSync(
        join(dir, "proj", "src", "main.rho"),
        'extern "env" fn mul(a: i32, b: i32) -> i32;\nfn main() -> i32 {\n  println(mul(5, 5));\n  0\n}\n',
      );
      const project = rhoIn(
        join(dir, "proj"),
        "run",
        "--extern", join(dir, "only-mul.mjs"),
      );
      assert.equal(project.status, 0, project.stderr);
      assert.equal(project.stdout, "25\n");
    }));
});
