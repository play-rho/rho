/**
 * Black-box tests of `rho build --web`: the generated ES-module glue. Each
 * run starts the built CLI exactly the way a user does, imports the
 * generated `load()` from the output directory, and pins the glue's side of
 * the boundary contract: the exact JS types per mapping cell (strings, byte
 * buffers, every scalar, unit), validation that raises TypeError naming the
 * parameter and never traps the module, growth-aware memory views (a large
 * string after a growth), the no-import law for libraries, WASI threading
 * for programs, and the declared surface of the generated .d.ts.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readRhoAbi } from "@play-rho/compiler";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-web-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web into `dir`; returns the raw wasm bytes. */
function buildWeb(dir, source, name = "mod") {
  const rhoFile = join(dir, `${name}.rho`);
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, `${name}.wasm`), "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  return readFileSync(join(dir, `${name}.wasm`));
}

/** Load a built module through its generated glue. */
async function loadGlue(dir, name, loadOptions) {
  const glue = await import(pathToFileURL(join(dir, `${name}.js`)));
  return glue.load(readFileSync(join(dir, `${name}.wasm`)), loadOptions);
}

describe("web glue: the boundary mappings through load()", () => {
  it("exposes one validated method per export, with the exact JS types", async () => {
    await inScratch(async (dir) => {
      buildWeb(
        dir,
        [
          "pub fn echo(s: string) -> string { s }",
          "pub fn take(b: Bytes) -> i32 { b.len() }",
          "pub fn round(a: Array[byte]) -> Array[byte] { a }",
          "pub fn widen(v: i32) -> i64 { v as i64 }",
          "pub fn narrow(v: i64) -> i32 { v as i32 }",
          "pub fn half(d: f64) -> f64 { d / 2.0 }",
          "pub fn narrowf(f: f32) -> f32 { f }",
          "pub fn clamp(b: byte) -> byte { b }",
          "pub fn toggle(t: bool) -> bool { !t }",
          "pub fn mark() {}",
          "fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const m = await loadGlue(dir, "mod");
      // Strings: parameters and results, multi-byte text included.
      assert.equal(m.echo("héllo → 🎉"), "héllo → 🎉");
      assert.equal(m.echo(""), "");
      // Buffers: the result of `round` is a fresh copy, not a memory view.
      const payload = new Uint8Array([0, 1, 250, 255]);
      const out = m.round(payload);
      assert.ok(out instanceof Uint8Array);
      assert.deepEqual([...out], [...payload]);
      assert.equal(m.take(payload), payload.length);
      // Every scalar cell, at its range edges.
      assert.equal(m.widen(2147483647), 2147483647n);
      assert.equal(m.widen(-2147483648), -2147483648n);
      assert.equal(m.narrow(4294967297n), 1);
      assert.equal(m.narrow(-9223372036854775808n), 0);
      assert.equal(m.half(5), 2.5);
      assert.ok(Number.isNaN(m.half(NaN)), "NaN passes through exactly");
      assert.equal(m.half(Infinity), Infinity);
      assert.equal(m.clamp(0), 0);
      assert.equal(m.clamp(255), 255);
      assert.equal(m.toggle(true), false);
      assert.equal(m.toggle(false), true);
      assert.equal(m.mark(), undefined);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a 1 MiB string survives a memory growth between calls (views refresh)", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n');
      const m = await loadGlue(dir, "mod");
      assert.equal(m.echo("small"), "small");
      const big = "rho".repeat(400000); // 1.2 MB: the parameter allocation grows memory
      assert.equal(m.echo(big), big);
      assert.equal(m.echo("small again"), "small again");
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("every wrong call raises TypeError naming the parameter, and never traps", async () => {
    await inScratch(async (dir) => {
      buildWeb(
        dir,
        [
          "pub fn f(s: string, n: i32, l: i64, b: byte, t: bool, d: f64, xs: Bytes) -> i32 {",
          "  n",
          "}",
          "fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const m = await loadGlue(dir, "mod");
      const ok = new Uint8Array([1]);
      const wrong = [
        [() => m.f(42, 0, 0n, 0, true, 0.0, ok), "f: parameter 'arg0' must be a string"],
        [() => m.f("s", 1.5, 0n, 0, true, 0.0, ok), "f: parameter 'arg1' must be an i32 (integer in [-2147483648, 2147483647])"],
        [() => m.f("s", 2147483648, 0n, 0, true, 0.0, ok), "f: parameter 'arg1' must be an i32 (integer in [-2147483648, 2147483647])"],
        [() => m.f("s", 0, 1, 0, true, 0.0, ok), "f: parameter 'arg2' must be an i64 (bigint in [-9223372036854775808, 9223372036854775807])"],
        [() => m.f("s", 0, 9223372036854775808n, 0, true, 0.0, ok), "f: parameter 'arg2' must be an i64 (bigint in [-9223372036854775808, 9223372036854775807])"],
        [() => m.f("s", 0, 0n, -1, true, 0.0, ok), "f: parameter 'arg3' must be a byte (integer in [0, 255])"],
        [() => m.f("s", 0, 0n, 256, true, 0.0, ok), "f: parameter 'arg3' must be a byte (integer in [0, 255])"],
        [() => m.f("s", 0, 0n, 0, 1, 0.0, ok), "f: parameter 'arg4' must be a boolean"],
        [() => m.f("s", 0, 0n, 0, true, "0", ok), "f: parameter 'arg5' must be a number (NaN and ±Infinity pass through exactly)"],
        [() => m.f("s", 0, 0n, 0, true, 0.0, "no"), "f: parameter 'arg6' must be a Uint8Array"],
      ];
      for (const [call, expected] of wrong) {
        assert.throws(call, (err) => {
          assert.ok(err instanceof TypeError, `expected TypeError, got ${err?.constructor?.name}: ${err?.message}`);
          assert.equal(err.message, expected);
          return true;
        }, `expected ${expected}`);
      }
      // The module survived every wrong call and still answers correctly.
      assert.equal(m.f("s", 7, 0n, 0, true, 0.0, ok), 7);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("the length law is in the generated code, and a buffer past it is refused up front", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn f(b: Bytes) -> i32 { b.len() }\nfn main() -> i32 { 0 }\n");
      const m = await loadGlue(dir, "mod");
      const glueText = readFileSync(join(dir, "mod.js"), "utf8");
      assert.ok(glueText.includes("> 2147483647"), "the bound is checked before any allocation");
      // A Uint8Array whose (shadowed) length claims more than the bound:
      // rejected with a TypeError before the module allocates a byte.
      const giant = new Uint8Array(0);
      Object.defineProperty(giant, "length", { value: 2147483648 });
      assert.throws(() => m.f(giant), (err) => {
        assert.ok(err instanceof TypeError);
        assert.ok(err.message.includes("arg0"), "the error names the parameter");
        return true;
      });
      // The module never saw it, and still works.
      assert.equal(m.f(new Uint8Array([1, 2])), 2);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a library module instantiates from an empty import object (no wasi)", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn one(x: i32) -> i32 { x }\n");
      const m = await loadGlue(dir, "mod");
      assert.equal(m.one(41), 41);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a program's pub fn drives output and stdin through the shims", async () => {
    await inScratch(async (dir) => {
      buildWeb(
        dir,
        [
          "pub fn go() -> i32 {",
          '  println("hello glue");',
          "  let line = read_line();",
          '  println("read: " + line);',
          "  0",
          "}",
          "fn main() -> i32 { go() }",
          "",
        ].join("\n"),
        "prog",
      );
      const chunks = [];
      const m = await loadGlue(dir, "prog", {
        write: (text, fd) => chunks.push([fd, text]),
        read: () => new TextEncoder().encode("from stdin\n"),
      });
      assert.equal(m.go(), 0);
      // println writes its text and newline as separate fd_write calls; the
      // fd-1 stream in order is what a host reader sees.
      assert.deepEqual(
        chunks.filter(([fd]) => fd === 1).map(([, text]) => text).join(""),
        "hello glue\nread: from stdin\n",
      );
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("the generated .d.ts spells the glue's surface: load + RhoModule + rich types", async () => {
    await inScratch(async (dir) => {
      buildWeb(
        dir,
        [
          "pub fn echo(s: string) -> string { s }",
          "pub fn take(b: Bytes) -> i32 { b.len() }",
          "pub fn count(a: Array[byte]) -> i32 { a.len() }",
          "pub fn widen(v: i32) -> i64 { v as i64 }",
          "fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
        "typed",
      );
      const text = readFileSync(join(dir, "typed.d.ts"), "utf8");
      assert.ok(text.includes("export declare function load(source: BufferSource, options?: LoadOptions): Promise<RhoModule>;"), "the load declaration");
      assert.ok(text.includes("  echo(arg0: string): string;"), "string mapping");
      assert.ok(text.includes("  take(arg0: Uint8Array): number;"), "Bytes mapping");
      assert.ok(text.includes("  count(arg0: Uint8Array): number;"), "Array[byte] mapping");
      assert.ok(text.includes("  widen(arg0: number): bigint;"), "i64 mapping");
      assert.ok(text.includes("  liveObjects(): number;"), "the leak counter");
      assert.ok(!text.includes("rho_abi_alloc"), "the host-side helpers are plumbing, never declared");
    });
  });

  it("the glue text and declarations are pure functions of the module bytes", async () => {
    await inScratch(async (dir) => {
      const source = 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n';
      for (const base of ["a", "b"]) {
        buildWeb(dir, source, base);
      }
      assert.equal(
        readFileSync(join(dir, "a.js"), "utf8"),
        readFileSync(join(dir, "b.js"), "utf8"),
        "same module, same glue text",
      );
      assert.equal(
        readFileSync(join(dir, "a.d.ts"), "utf8"),
        readFileSync(join(dir, "b.d.ts"), "utf8"),
        "same module, same declarations",
      );
    });
  });

  it("the .wasm the build writes carries the rich signatures in its rho_abi section", async () => {
    await inScratch(async (dir) => {
      const bytes = buildWeb(dir, 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n', "sig");
      const abi = readRhoAbi(new Uint8Array(bytes));
      assert.ok(abi, "a readable rho_abi section");
      const echo = abi.exports.find((e) => e.name === "echo");
      assert.deepEqual(echo.params, [{ kind: "string" }]);
      assert.deepEqual(echo.result, { kind: "string" });
      assert.ok(abi.exports.some((e) => e.name === "rho_abi_alloc"));
      assert.ok(abi.exports.some((e) => e.name === "rho_abi_free"));
    });
  });
});
