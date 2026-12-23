/**
 * Black-box tests of `rho build --web`: the generated ES-module glue. Each
 * run starts the built CLI exactly the way a user does, imports the
 * generated `load<P>()` entry (the module's output basename names the
 * prefix, see `rhoTsNames`) from the output directory, and pins the glue's
 * side of the boundary contract: the exact JS types per mapping cell
 * (strings, byte buffers, every scalar, unit), validation that raises
 * TypeError naming the parameter and never traps the module, growth-aware
 * memory views (a large string after a growth), the no-import law for
 * libraries, WASI threading for programs, and the declared surface of the
 * generated .d.ts.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RHO_ABI_MAJOR, RHO_ABI_MINOR, readRhoAbi, rhoTsPrefix } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";
import { RhoError } from "@play-rho/runtime";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from a working directory (project mode finds rho.toml from there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-"));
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

/**
 * Build a project (rho.toml + src/main.rho) with --web in `dir`; project
 * mode is where the manifest's per-export `[web]` configuration lives.
 * Returns the build's stdout, so config-refusal tests can pin the message.
 */
function buildWebProject(dir, toml, source) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  return { status: build.status, stdout: build.stdout, stderr: build.stderr };
}

/** Load a built module through its generated glue (`load<P>` names the entry). */
async function loadGlue(dir, name, loadOptions) {
  const glue = await import(pathToFileURL(join(dir, `${name}.js`)));
  return glue[`load${rhoTsPrefix(name)}`](readFileSync(join(dir, `${name}.wasm`)), loadOptions);
}

/** Load a project build's glue and module (out.js / out.wasm beside rho.toml). */
async function loadProjectGlue(dir, loadOptions) {
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  return glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")), loadOptions);
}

/** Load arbitrary (hand-built) wasm bytes through a built glue's load entry. */
async function loadRawGlue(dir, name, bytes, loadOptions) {
  const glue = await import(pathToFileURL(join(dir, `${name}.js`)));
  return glue[`load${rhoTsPrefix(name)}`](bytes, loadOptions);
}

// --- Hand-built hostile modules, the way tools/reliability.test.mjs builds
// --- them — extended with the `rho_abi` custom section the generated glue's
// --- module-glue pair law demands (a glue refuses a module whose section
// --- names another version, or carries none at all; the glue's own walk
// --- reads only that version, so the payload here is exactly it).

/** LEB128 unsigned, for section sizes and vector lengths. */
function hostileLebu(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

/** LEB128 signed, for i32.const operands. */
function hostileLebs(n) {
  const out = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    const done = (n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
  return out;
}

/**
 * A minimal hand-built module importing the named WASI field and exporting
 * what the span-law probe glue wraps: `memory` (1 page), `probe` of type
 * () -> i32 whose body makes the call(s) and RETURNS THE SHIM'S ANSWER (so
 * a test reads the errno straight off `probe()`), and `peek` of type
 * (i32) -> i32 returning the i32 cell at any address (so a test reads
 * memory bytes without a raw instance handle). `data` is a list of
 * [offset, bytes] active segments; each offset is the operand of an
 * `i32.const` (0x41), which the spec decodes as a SIGNED LEB128 — the same
 * law tools/reliability.test.mjs's builder pins — so the offset spells
 * `hostileLebs` (the unsigned form sign-flips at 64). The `rho_abi` custom
 * section carries the glue's own ABI version — the one thing the glue's
 * load walk reads.
 */
function buildHostileWasiModule(field, probeBody, data = []) {
  const section = (id, contents) => [id, ...hostileLebu(contents.length), ...contents];
  const vec = (items) => [...hostileLebu(items.length), ...items.flat()];
  const name = (s) => [...hostileLebu(s.length), ...[...s].map((c) => c.charCodeAt(0))];
  const types = vec([
    [0x60, ...hostileLebu(4), 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f], // (i32 x4) -> i32
    [0x60, 0x00, 0x01, 0x7f], // () -> i32 — probe
    [0x60, 0x01, 0x7f, 0x01, 0x7f], // (i32) -> i32 — peek
  ]);
  const imports = vec([[...name("wasi_snapshot_preview1"), ...name(field), 0x00, 0x00]]);
  const funcs = vec([[0x01], [0x02]]);
  const memories = vec([[0x00, 0x01]]); // one memory, min 1 page, no maximum
  const exports = vec([
    [...name("memory"), 0x02, 0x00],
    [...name("probe"), 0x00, 0x01],
    [...name("peek"), 0x00, 0x02],
  ]);
  // peek: local.get 0; i32.load (align 0, offset 0); end.
  const peekBody = [0x00, 0x20, 0x00, 0x28, 0x00, 0x00, 0x0b];
  const probeWrap = [0x00, ...probeBody, 0x0b]; // no local groups, the body, end
  const code = vec([
    [...hostileLebu(probeWrap.length), ...probeWrap],
    [...hostileLebu(peekBody.length), ...peekBody],
  ]);
  const dataSec = vec(data.map(([offset, payload]) => [
    0x00, 0x41, ...hostileLebs(offset), 0x0b, ...hostileLebu(payload.length), ...payload,
  ]));
  const parts = [
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, types),
    ...section(2, imports),
    ...section(3, funcs),
    ...section(5, memories),
    ...section(7, exports),
    ...section(10, code),
  ];
  if (data.length > 0) parts.push(...section(11, dataSec));
  // The rho_abi payload under the record grammar: the 8-byte prologue
  // (abi 1.0 / core 1.0), then the identity record alone — enough for the
  // glue's prologue check to see a legal pair.
  const prologue = [1, 0, 0, 0, 1, 0, 0, 0];
  const identity = [0x81, 4, 0, 0, 0, 0, 0]; // kind byte, fixed u32 length 2, two empty names
  parts.push(...section(0, [...name("rho_abi"), ...prologue, ...identity]));
  return new Uint8Array(parts);
}

/** One iovec {ptr, len} as the 8 bytes the table entry holds. */
function hostileIovec(ptr, len) {
  return [ptr & 0xff, (ptr >>> 8) & 0xff, (ptr >>> 16) & 0xff, (ptr >>> 24) & 0xff,
    len & 0xff, (len >>> 8) & 0xff, (len >>> 16) & 0xff, (len >>> 24) & 0xff];
}

/** A probe body chunk: WASI(field)(fd, iovs, iovsLen, nwritten/nread). */
function hostileCall(fd, iovs, iovsLen, nr) {
  return [0x41, ...hostileLebs(fd), 0x41, ...hostileLebs(iovs), 0x41, ...hostileLebs(iovsLen),
    0x41, ...hostileLebs(nr), 0x10, 0x00];
}

/** WASI errno: bad file descriptor — the shims' one refusal value. */
const HOSTILE_EBADF = 8;
/** The stack discard, so a probe body can chain two calls and return the last answer. */
const HOSTILE_DROP = 0x1a;
/** `i32.const 52; i32.load` — reads the count cell the probes write at 52. */
const HOSTILE_LOAD_COUNT = [0x41, 52, 0x28, 0x00, 0x00];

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

  it("load() called without the bytes reads the sibling module itself", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() -> i32 { 0 }\n");
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      // No wasm bytes handed over: the glue reads mod.wasm from beside mod.js.
      const m = await glue.loadMod();
      assert.equal(m.add(6, 7), 13);
      assert.equal(m.liveObjects(), 0);
      // The options may ride the first slot too — no positional null.
      const seen = [];
      const m2 = await glue.loadMod({ write: (text) => seen.push(text) });
      assert.equal(m2.add(1, 2), 3);
      assert.deepEqual(seen, []);
      // The declarations spell the same optionality, with the cure's doc.
      const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
      assert.ok(
        dts.includes(
          "export declare function loadMod(source?: BufferSource | WebAssembly.Module | ModLoadOptions | null, options?: ModLoadOptions): Promise<ModRhoModule>;",
        ),
        "the optional-source load declaration",
      );
      assert.ok(dts.includes("or the load options themselves"));
    });
  });

  it("a bare load() whose sibling module is missing names the cure", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() -> i32 { 0 }\n");
      rmSync(join(dir, "mod.wasm"));
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      await assert.rejects(
        () => glue.loadMod(),
        /pass the module bytes as loadMod\(\)'s first argument/,
      );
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
        [() => m.f(42, 0, 0n, 0, true, 0.0, ok), "f: parameter 's' must be a string"],
        [() => m.f("s", 1.5, 0n, 0, true, 0.0, ok), "f: parameter 'n' must be an i32 (integer in [-2147483648, 2147483647])"],
        [() => m.f("s", 2147483648, 0n, 0, true, 0.0, ok), "f: parameter 'n' must be an i32 (integer in [-2147483648, 2147483647])"],
        [() => m.f("s", 0, 2.5, 0, true, 0.0, ok), "f: parameter 'l' must be an i64 (bigint, or a safe integer number)"],
        [() => m.f("s", 0, 9223372036854775808n, 0, true, 0.0, ok), "f: parameter 'l' must be an i64 (bigint, or a safe integer number)"],
        [() => m.f("s", 0, 0n, -1, true, 0.0, ok), "f: parameter 'b' must be a byte (integer in [0, 255])"],
        [() => m.f("s", 0, 0n, 256, true, 0.0, ok), "f: parameter 'b' must be a byte (integer in [0, 255])"],
        [() => m.f("s", 0, 0n, 0, 1, 0.0, ok), "f: parameter 't' must be a boolean"],
        [() => m.f("s", 0, 0n, 0, true, "0", ok), "f: parameter 'd' must be a number (NaN and ±Infinity pass through exactly)"],
        [() => m.f("s", 0, 0n, 0, true, 0.0, "no"), "f: parameter 'xs' must be a byte view (a Uint8Array, a Uint8ClampedArray or a DataView)"],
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

  it("an i64 parameter takes a bigint or a safe integer number; the rest is refused by name", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn echo(v: i64) -> i64 { v }\nfn main() -> i32 { 0 }\n");
      const m = await loadGlue(dir, "mod");
      // A safe integer crosses exactly — the glue converts with BigInt(v) —
      // and a bigint crosses as before; the result answers bigint either way,
      // exact past 2^53 where number would round.
      assert.equal(m.echo(0), 0n);
      assert.equal(m.echo(5), 5n);
      assert.equal(m.echo(-5), -5n);
      assert.equal(m.echo(2 ** 53 - 1), 9007199254740991n);
      assert.equal(m.echo(-(2 ** 53) + 1), -9007199254740991n);
      assert.equal(m.echo(30n), 30n);
      assert.equal(m.echo(-9223372036854775808n), -9223372036854775808n);
      assert.equal(m.echo(9223372036854775807n), 9223372036854775807n);
      // The refusals, by name: a fractional number, a number past the safe
      // range, a numeric string, NaN and the infinities — and a bigint past
      // the i64 range keeps its refusal. One wording for every wrong shape.
      const expected = "echo: parameter 'v' must be an i64 (bigint, or a safe integer number)";
      const wrong = [
        () => m.echo(2.5),
        () => m.echo(1e20),
        () => m.echo(2 ** 53),
        () => m.echo("5"),
        () => m.echo(NaN),
        () => m.echo(Infinity),
        () => m.echo(-Infinity),
        () => m.echo(9223372036854775808n),
        () => m.echo(),
      ];
      for (const call of wrong) {
        assert.throws(call, (err) => {
          assert.ok(err instanceof TypeError, `expected TypeError, got ${err?.constructor?.name}: ${err?.message}`);
          assert.equal(err.message, expected);
          return true;
        }, `expected ${expected}`);
      }
      // The module survived every wrong call and still answers correctly.
      assert.equal(m.echo(7), 7n);
      assert.equal(m.liveObjects(), 0);
      // The declarations carry the law: the parameter spells the union, the
      // result stays the exact bigint.
      const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
      assert.ok(dts.includes("  echo(v: bigint | number): bigint;"), `the i64 row:\n${dts}`);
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
        assert.ok(err.message.includes("b"), "the error names the parameter");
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
          '  let line = match readLine() { Option.Some(l) => l, Option.None => "" };',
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

  it("the generated .d.ts spells the glue's surface: loadTyped + TypedRhoModule + rich types", async () => {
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
      assert.ok(text.includes("export declare function loadTyped(source?: BufferSource | WebAssembly.Module | TypedLoadOptions | null, options?: TypedLoadOptions): Promise<TypedRhoModule>;"), "the load declaration");
      assert.ok(text.includes("export interface TypedRhoModule {"), "the module interface's name carries the module's prefix");
      assert.ok(text.includes("  echo(s: string): string;"), "string mapping");
      assert.ok(text.includes("  take(b: Uint8Array): number;"), "Bytes mapping");
      assert.ok(text.includes("  count(a: Uint8Array): number;"), "Array[byte] mapping");
      assert.ok(text.includes("  widen(v: number): bigint;"), "i64 mapping");
      assert.ok(text.includes("  liveObjects(): number;"), "the leak counter");
      assert.ok(!text.includes("rho_abi_alloc"), "the host-side helpers are plumbing, never declared");
    });
  });

  it("the glue text and declarations are pure functions of the module bytes and the module's name", async () => {
    await inScratch(async (dir) => {
      // Two builds of the same source under the SAME output basename, in
      // different directories: byte-identical text. (The names differ with
      // the basename by design — the prefix law.)
      const source = 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n';
      const second = join(dir, "second");
      mkdirSync(second, { recursive: true });
      buildWeb(dir, source, "a");
      buildWeb(second, source, "a");
      assert.equal(
        readFileSync(join(dir, "a.js"), "utf8"),
        readFileSync(join(second, "a.js"), "utf8"),
        "same module, same name, same glue text",
      );
      assert.equal(
        readFileSync(join(dir, "a.d.ts"), "utf8"),
        readFileSync(join(second, "a.d.ts"), "utf8"),
        "same module, same name, same declarations",
      );
      // A different basename namespaces the surface: same body, prefixed
      // names — the two glues would import into one source side by side.
      buildWeb(dir, source, "b");
      const aDts = readFileSync(join(dir, "a.d.ts"), "utf8");
      const bDts = readFileSync(join(dir, "b.d.ts"), "utf8");
      assert.ok(aDts.includes("export declare function loadA(source?: BufferSource | WebAssembly.Module | ALoadOptions | null, options?: ALoadOptions): Promise<ARhoModule>;"), "the a-prefixed load");
      assert.ok(bDts.includes("export declare function loadB(source?: BufferSource | WebAssembly.Module | BLoadOptions | null, options?: BLoadOptions): Promise<BRhoModule>;"), "the b-prefixed load");
      assert.notEqual(aDts, bDts, "the prefix law namespaces the declarations");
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

describe("web glue: char at the boundary", () => {
  const CHAR_SOURCE = [
    "pub fn code(c: char) -> i32 { c as i32 }",
    "pub fn glyph(c: char) -> char { c }",
    "pub fn first(s: string) -> char { let cs = s.chars(); cs.get(0) }",
    "pub fn smile() -> char { '😀' }",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");

  it("maps a char to its code point number by default, astral included", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, CHAR_SOURCE);
      const m = await loadGlue(dir, "mod");
      // The scalar row: a char is its Unicode scalar value, both directions.
      assert.equal(m.code(0x61), 0x61);
      assert.equal(m.code(0), 0);
      assert.equal(m.code(0x10ffff), 0x10ffff);
      assert.equal(m.code(0x1f600), 0x1f600, "the astral code point rides the i32");
      assert.equal(m.glyph(0x1f600), 0x1f600, "an astral char result reads back by number");
      assert.equal(m.glyph(0x7f), 0x7f);
      assert.equal(m.first("😀"), 0x1f600, "a char drawn from a string keeps its scalar value");
      assert.equal(m.smile(), 0x1f600, "an astral char literal crosses");
      assert.equal(m.liveObjects(), 0);
      // The .d.ts spells the default row: number in, number out.
      const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
      assert.ok(dts.includes("code(c: number): number;"), "char default mapping is number");
    });
  });

  it("maps a char to a one-character string under the per-export configuration", async () => {
    await inScratch(async (dir) => {
      buildWebProject(
        dir,
        [
          '[package]',
          'name = "chars"',
          'version = "0.1.0"',
          "",
          "[web.chars]",
          'code = "string"',
          'glyph = "string"',
          'first = "string"',
          'smile = "string"',
          "",
        ].join("\n"),
        CHAR_SOURCE,
      );
      const m = await loadProjectGlue(dir);
      // A parameter takes exactly one code point — astral included, where
      // UTF-16 spells it as a surrogate pair (one code point, two units).
      assert.equal(m.code("a"), 0x61);
      assert.equal(m.code("😀"), 0x1f600, "one astral code point crosses as its number");
      assert.equal(m.glyph("a"), "a");
      assert.equal(m.glyph("😀"), "😀", "the astral result is the one-character string");
      assert.equal(m.first("😀x"), "😀", "the first code point, astral first");
      assert.equal(m.smile(), "😀");
      assert.equal(m.liveObjects(), 0);
      // The .d.ts spells the configured row and carries the mapping's law.
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      assert.ok(dts.includes("code(c: string): number;"), "string-mode char parameter");
      assert.ok(dts.includes("glyph(c: string): string;"), "string-mode char result");
      assert.ok(dts.includes("one-character string ([web.chars])"), "the mapping's doc comment");
      // The glue carries the non-fatal result law: a value outside the
      // scalar range (only a hand-built module can produce one) reads as
      // U+FFFD instead of throwing.
      const text = readFileSync(join(dir, "out.js"), "utf8");
      assert.ok(text.includes("String.fromCodePoint(cp)"), "the string-mode result converts");
      assert.ok(text.includes('0xd800 && cp <= 0xdfff'), "the scalar-range guard");
    });
  });

  it("rejects invalid char arguments with a TypeError naming the parameter", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, CHAR_SOURCE);
      const numberMode = await loadGlue(dir, "mod");
      buildWebProject(
        dir,
        ['[package]\nname = "c2"\nversion = "0.1.0"\n\n[web.chars]\ncode = "string"\n\n'].join("\n"),
        CHAR_SOURCE,
      );
      const stringMode = await loadProjectGlue(dir);
      const numberWrong = [
        [(m) => m.code(-1), "code: parameter 'c' must be a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)"],
        [(m) => m.code(0x110000), "code: parameter 'c' must be a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)"],
        [(m) => m.code(0xd800), "code: parameter 'c' must be a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)"],
        [(m) => m.code(0xdfff), "code: parameter 'c' must be a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)"],
        [(m) => m.code(1.5), "code: parameter 'c' must be a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)"],
        [(m) => m.code("a"), "code: parameter 'c' must be a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)"],
      ];
      const stringWrong = [
        [(m) => m.code(""), 'code: parameter \'c\' must be a string holding exactly one code point (a char, astral included, e.g. "a" or "🎉")'],
        [(m) => m.code("ab"), 'code: parameter \'c\' must be a string holding exactly one code point (a char, astral included, e.g. "a" or "🎉")'],
        [(m) => m.code("\uD800"), 'code: parameter \'c\' must be a string holding exactly one code point (a char, astral included, e.g. "a" or "🎉")'],
        [(m) => m.code(0x61), 'code: parameter \'c\' must be a string holding exactly one code point (a char, astral included, e.g. "a" or "🎉")'],
      ];
      for (const [call, expected] of numberWrong) {
        assert.throws(() => call(numberMode), (err) => {
          assert.ok(err instanceof TypeError);
          assert.equal(err.message, expected);
          return true;
        }, `expected ${expected}`);
      }
      for (const [call, expected] of stringWrong) {
        assert.throws(() => call(stringMode), (err) => {
          assert.ok(err instanceof TypeError);
          assert.equal(err.message, expected);
          return true;
        }, `expected ${expected}`);
      }
      // The modules survived every wrong call and still answer.
      assert.equal(numberMode.code(0x41), 0x41);
      assert.equal(stringMode.code("b"), 0x62);
      assert.equal(numberMode.liveObjects(), 0);
    });
  });
});

describe("web glue: zero-copy view mode", () => {
  const VIEW_SOURCE = [
    "pub fn invert(mut a: Array[byte]) -> Array[byte] {",
    "  let n = a.len();",
    "  let mut i = 0;",
    "  while i < n {",
    "    a.set(i, 255 - a.get(i));",
    "    i += 1;",
    "  }",
    "  a",
    "}",
    "pub fn ramp(n: i32) -> Bytes {",
    "  let mut b = Bytes.new();",
    "  let mut i = 0;",
    "  while i < n {",
    "    b.push(i as byte);",
    "    i += 1;",
    "  }",
    "  b",
    "}",
    "pub fn take(b: Bytes) -> i32 { b.len() }",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");

  const VIEW_TOML = [
    "[package]",
    'name = "views"',
    'version = "0.1.0"',
    "",
    "[web.views]",
    "invert = true",
    "ramp = true",
    "",
  ].join("\n");

  it("copies by default: every result is a fresh Uint8Array over host memory", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, VIEW_SOURCE);
      const m = await loadGlue(dir, "mod");
      const one = m.ramp(4);
      const two = m.ramp(4);
      assert.ok(one instanceof Uint8Array);
      assert.deepEqual([...one], [0, 1, 2, 3]);
      assert.deepEqual([...two], [0, 1, 2, 3]);
      assert.notEqual(one.buffer, two.buffer, "copies answer with distinct buffers");
      assert.equal(one.buffer.byteLength, 4, "a copy's buffer is exactly the payload");
      assert.equal(m.liveObjects(), 0, "copy mode releases every result");
      // An Array[byte] result copies out through the element slots: the
      // module writes one 4-byte slot per element, the glue gathers the
      // bytes back.
      assert.deepEqual([...m.invert(new Uint8Array([0, 1, 250, 255, 127]))], [255, 254, 5, 0, 128]);
    });
  });

  it("hands out zero-copy views in both directions: an in-place kernel and a built result", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      // In-parameter view: the data is copied into module memory once (the
      // only copy the wasm model permits), the kernel transforms it in
      // place and returns the buffer, and the result view wraps the very
      // region the parameter filled — no second copy.
      const inverted = m.invert(new Uint8Array([0, 1, 250, 255, 127]));
      assert.ok(inverted instanceof Uint8Array, "an Array[byte] payload is byte-packed, one byte per element");
      assert.deepEqual([...inverted], [255, 254, 5, 0, 128], "the transformed bytes, read where they landed");
      // Result view: a Bytes payload is byte-packed, so the view is a
      // Uint8Array over the module's memory — and two views share the one
      // ArrayBuffer, which a copy could never do.
      const one = m.ramp(4);
      const two = m.ramp(4);
      assert.ok(one instanceof Uint8Array);
      assert.deepEqual([...one], [0, 1, 2, 3]);
      assert.equal(one.buffer, two.buffer, "views are backed by the module's one linear memory");
      assert.ok(one.buffer.byteLength >= 65536, "the backing is the module memory, not a copy");
      // The module sees the view's writes: an Array[byte] element slot read
      // through the view is the byte the module would read.
      inverted[0] = 42;
      const echoed = m.invert(new Uint8Array([42]));
      assert.deepEqual([...echoed], [213], "255 - 42 = 213");
      m.release(inverted);
      m.release(one);
      m.release(two);
      m.release(echoed);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a view is valid until a call that may grow memory, and views are re-created over the grown memory", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      const held = m.ramp(4);
      assert.deepEqual([...held], [0, 1, 2, 3]);
      // A growth-causing call: a 1.2 MB parameter allocation grows memory.
      // The raw law: the growth detaches every ArrayBuffer the old memory
      // backed, so the held view reads byteLength 0.
      const big = new Uint8Array(1200000).fill(7);
      assert.equal(m.take(big), 1200000);
      assert.equal(held.byteLength, 0, "the growth detached the held view");
      // The glue's own caches re-wrapped (the check runs on the buffer's
      // identity AND byte length), and a view handed out now is created
      // over the memory current at this call's end — never detached.
      const fresh = m.ramp(4);
      assert.deepEqual([...fresh], [0, 1, 2, 3], "a fresh view over the grown memory");
      assert.ok(fresh.byteLength > 0);
      // Release works on detached and live views alike: the registry keeps
      // the object pointer, and offsets survive growth.
      m.release(held);
      m.release(fresh);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("release(view) is the view law's rho_abi_free: leaks show, doubles and copies are refused", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      const v = m.ramp(4);
      assert.equal(m.liveObjects(), 1, "an unreleased view result is live");
      m.release(v);
      assert.equal(m.liveObjects(), 0, "release frees the object");
      assert.throws(() => m.release(v), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out — a copy, or one already released, is refused",
        );
        return true;
      }, "a double release is refused, the way a double drop corrupts");
      const sliceSource = m.ramp(3);
      assert.throws(() => m.release(sliceSource.slice()), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out — a copy, or one already released, is refused",
        );
        return true;
      }, "a copy (slice) is not a view");
      assert.throws(() => m.release(42), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out (a typed array over module memory)",
        );
        return true;
      }, "not a typed array at all");
      assert.equal(m.liveObjects(), 1, "the refused release left the object live");
      m.release(sliceSource);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("view configuration is per value, and the machinery exists only when a view result crosses", async () => {
    await inScratch(async (dir) => {
      // `take`'s only buffer value is a PARAMETER (scalar result): view mode
      // on it changes nothing observable — the copy-in pathway is the same
      // — so the glue builds no release machinery for it. The second build
      // lives in its own directory: the same URL would come back from the
      // ES-module cache, and the point is two different glues.
      buildWebProject(
        dir,
        // `take = true` alone: a per-value sub-table under the same path
        // would conflict with the boolean (the TOML parser refuses that
        // redefinition), and the parameter-only view mode has nothing
        // further to spell.
        ['[package]\nname = "partial"\nversion = "0.1.0"\n\n[web.views]\ntake = true\n\n'].join("\n"),
        VIEW_SOURCE,
      );
      const m = await loadProjectGlue(dir);
      assert.equal(m.take(new Uint8Array([1, 2, 3])), 3);
      assert.equal(m.liveObjects(), 0, "the module released the parameter from the call on");
      assert.equal(m.ramp(2).constructor, Uint8Array, "ramp keeps the copy default");
      assert.equal(m.liveObjects(), 0, "copy mode released it");
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      assert.ok(!dts.includes("release("), "no view results, no release machinery");
      // A view result brings the machinery back.
      const second = join(dir, "second");
      mkdirSync(second, { recursive: true });
      buildWebProject(
        second,
        ['[package]\nname = "partial2"\nversion = "0.1.0"\n\n[web.views]\nramp = true\n\n'].join("\n"),
        VIEW_SOURCE,
      );
      const m2 = await loadProjectGlue(second);
      assert.ok(typeof m2.release === "function", "release exists when a view result crosses");
      m2.release(m2.ramp(1));
      assert.equal(m2.liveObjects(), 0);
      const dts2 = readFileSync(join(second, "out.d.ts"), "utf8");
      assert.ok(dts2.includes("release(view: Uint8Array): void;"));
      assert.ok(dts2.includes("invert(a: Uint8Array): Uint8Array;"), "invert keeps the copy default");
    });
  });

  it("the generated .d.ts spells the view shapes and the lifetime law", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      assert.ok(dts.includes("invert(a: Uint8Array): Uint8Array;"), "Array[byte] views are byte-packed Uint8Arrays");
      assert.ok(dts.includes("ramp(n: number): Uint8Array;"), "Bytes views as Uint8Array");
      assert.ok(dts.includes("valid until a call that may grow memory"), "the lifetime law in the docs");
      const text = readFileSync(join(dir, "out.js"), "utf8");
      assert.ok(text.includes("const out = new Uint8Array(MEM.buffer, data, len);"), "the Array[byte] view shape");
      assert.ok(text.includes("new Uint8Array(MEM.buffer, data, len)"), "the Bytes view shape");
      // The view cache is the runtime's (item 78): the growth law
      // (identity AND byte length) is pinned in the runtime package's own
      // suite, and the glue binds it once per instance.
      assert.ok(text.includes("const V = makeViews(MEM);"), "the glue binds the runtime's view cache");
      assert.ok(text.includes(`> ${2147483647}`), "the Array[byte] element bound rides the byte-packed law");
    });
  });

  it("a configuration that names something the module does not carry is a build error", async () => {
    await inScratch(async (dir) => {
      const COMBINED_SOURCE = [VIEW_SOURCE, "pub fn glyph(c: char) -> char { c }", ""].join("\n");
      const head = ['[package]', 'name = "cfg"', 'version = "0.1.0"', ""];
      const cases = [
        [
          ["[web.views]", "ghost = true", ""].join("\n"),
          "error: web.views.ghost: no exported function 'ghost' in this module",
        ],
        [
          ["[web.views]", "[web.views.glyph]", "arg0 = true", ""].join("\n"),
          "error: web.views.glyph.arg0: parameter 0 is not a value that crosses as a view (Bytes/Array[byte] and the typed scalar arrays except bool)",
        ],
        [
          ["[web.views]", "[web.views.invert]", "arg5 = true", ""].join("\n"),
          "error: web.views.invert.arg5: the export has 1 parameter",
        ],
        [
          ["[web.views]", "[web.views.invert]", "middle = true", ""].join("\n"),
          "invalid 'web.views.invert.middle' — name a parameter as arg0, arg1, ... or the result",
        ],
        [
          ["[web.views]", "[web.views.invert]", "result = false", ""].join("\n"),
          "must be true — list only the values that cross as views",
        ],
        [
          ["[web.views]", "glyph = true", ""].join("\n"),
          "error: web.views.glyph: the export has no value that can cross as a view (Bytes/Array[byte] and the typed scalar arrays except bool)",
        ],
        [
          ["[web.chars]", 'invert = "string"', ""].join("\n"),
          "error: web.chars.invert: the export has no char parameter or result to map",
        ],
        [
          ["[web.chars]", 'glyph = "number"', ""].join("\n"),
          "invalid 'web.chars.glyph' 'number' — use \"string\"",
        ],
        [
          ["[web.chars]", 'ghost = "string"', ""].join("\n"),
          "error: web.chars.ghost: no exported function 'ghost' in this module",
        ],
      ];
      for (const [tail, expected] of cases) {
        const toml = [...head, tail, ""].join("\n");
        const build = buildWebProject(dir, toml, COMBINED_SOURCE);
        assert.equal(build.status, 1, `expected the build to refuse: ${toml}`);
        const lines = (build.stderr + build.stdout).split("\n");
        assert.ok(
          lines.some((line) => line.includes(expected)),
          `expected '${expected}' in:\n${build.stderr}${build.stdout}`,
        );
      }
    });
  });

  it("a host typed array over a detached buffer crosses as empty — the length law, never a trap", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn take(b: Bytes) -> i32 { b.len() }\nfn main() -> i32 { 0 }\n");
      const m = await loadGlue(dir, "mod");
      const owned = new Uint8Array([1, 2, 3, 4]);
      const copy = structuredClone(owned, { transfer: [owned.buffer] });
      // The transfer moved the buffer into the clone: the ORIGINAL reads
      // detached now (byteLength 0), and nothing can un-detach it.
      assert.equal(owned.byteLength, 0, "the transfer detached the original");
      assert.equal(copy.byteLength, 4);
      // A detached view reads as length 0 — exactly an empty buffer to
      // every read — so the boundary probes its zero-length arguments and
      // refuses the detached ones by name: writing through one throws
      // inside `set`, and reading a byte out of one hands the fill
      // `undefined`. A live empty buffer still crosses.
      assert.throws(() => m.take(owned), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(err.message, "take: parameter 'b' must be a live byte view (one over a detached ArrayBuffer is refused)");
        return true;
      }, "a detached buffer is refused by name");
      assert.equal(m.take(new Uint8Array(0)), 0, "a live empty buffer crosses");
      assert.equal(m.liveObjects(), 0);
    });
  });
});

// ===========================================================================
// The import side of the boundary (extern declarations): a rich parameter
// arrives DECODED (a JS string, or a live Uint8Array view over module memory
// the host borrows for the call only), a rich result may be a plain JS
// string / Uint8Array that the glue allocates through the module's own
// rho_abi_alloc — or null, which crosses as 0 and traps the call with the
// kind-6 record. Anything else a host returns raises TypeError naming the
// import. See wasm/abiwrappers.ts for the ownership law.
// ===========================================================================

const EXTERN_SOURCE = [
  'extern "env" fn shout(s: string) -> i32;',
  'extern "env" fn fetch(b: Bytes) -> Bytes;',
  'extern "env" fn flip(t: bool) -> bool;',
  "pub fn drive(s: string) -> string {",
  "  let n = shout(s);",
  "  let got = fetch(Bytes.new());",
  "  if !flip(n == s.len()) { return \"\"; }",
  "  // Copy the fetched payload into a fresh Bytes so the result view the",
  "  // host sees is this module's own object, then hand it back as a string",
  "  // result shape the glue decodes.",
  "  let mut out = \"\";",
  "  let mut i = 0;",
  "  while i < got.len() {",
  "    out = out + \"${(got.get(i) as byte) as char}\";",
  "    i += 1;",
  "  }",
  "  out",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("web glue: extern imports under the borrow/alloc law", () => {
  it("decodes rich parameters for the host and allocates rich results through the module", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, EXTERN_SOURCE, "ext");
      const seen = { text: null, bytes: null, flag: null };
      const m = await loadGlue(dir, "ext", {
        imports: {
          env: {
            shout: (s) => {
              seen.text = s;
              return new TextEncoder().encode(s).length; // rho's s.len() is the byte length
            },
            fetch: (b) => {
              seen.bytes = b;
              return new Uint8Array([114, 104, 111]); // "rho"
            },
            flip: (t) => {
              seen.flag = t;
              return t;
            },
          },
        },
      });
      const out = m.drive("héllo");
      // The string parameter arrives decoded; multi-byte text intact.
      assert.equal(seen.text, "héllo");
      // The buffer parameter arrives as a live Uint8Array view (empty here —
      // Bytes.new() — but a real view over module memory, not a copy).
      assert.ok(seen.bytes instanceof Uint8Array, "the host sees a byte view");
      assert.equal(seen.bytes.byteLength, 0);
      // The bool cell crosses as a boolean, not the wasm i32.
      assert.equal(seen.flag, true);
      // The fetched result crossed as an allocated object; the module read
      // its bytes and returned them as a string result the glue decoded.
      assert.equal(out, "rho");
      assert.equal(m.liveObjects(), 0, "clean calls leave nothing live");
    });
  });

  it("a host returning a wrong shape raises TypeError naming the import, never trapping", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, EXTERN_SOURCE, "ext2");
      const m = await loadGlue(dir, "ext2", {
        imports: {
          env: {
            shout: (s) => s.length,
            fetch: () => 42, // neither a Uint8Array nor null
            flip: (t) => t,
          },
        },
      });
      assert.throws(() => m.drive("x"), (err) => {
        assert.ok(err instanceof TypeError, `expected TypeError, got ${err?.constructor?.name}: ${err?.message}`);
        assert.equal(err.message, "env.fetch: the result must be a byte view (a Uint8Array, a Uint8ClampedArray or a DataView) (or null to report allocation failure)");
        return true;
      });
      // The module survived; a clean call still answers.
      const m2 = await loadGlue(dir, "ext2", {
        imports: {
          env: {
            shout: (s) => s.length,
            fetch: () => new Uint8Array([1, 2]),
            flip: (t) => t,
          },
        },
      });
      assert.equal(m2.drive("hi").length >= 0, true);
      assert.equal(m2.liveObjects(), 0);
    });
  });

  it("a host returning null reports allocation failure: the call traps with the kind-6 record", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, 'extern "env" fn boom() -> Bytes;\nfn main() { boom(); }\n', "fail");
      // Drive the raw instance: the glue load() would hide the trap behind a
      // rejected promise only if main ran; instead call the export directly.
      const glue = await import(pathToFileURL(join(dir, "fail.js")));
      const { instance } = await WebAssembly.instantiate(
        readFileSync(join(dir, "fail.wasm")),
        { env: { boom: () => null } },
      );
      assert.throws(() => instance.exports.main(), WebAssembly.RuntimeError);
      const view = new DataView(instance.exports.memory.buffer);
      assert.equal(view.getUint32(3840, true), 6, "trap kind 6: extern result allocation failed");
      assert.equal(instance.exports.__rho_live_objects(), 0, "nothing was allocated, nothing stranded");
      void glue;
    });
  });

  it("the generated .d.ts spells Typed2RhoImports with the null failure union and quoted keys", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, EXTERN_SOURCE, "typed2");
      const text = readFileSync(join(dir, "typed2.d.ts"), "utf8");
      assert.ok(text.includes("export interface Typed2RhoImports {"), "the import interface exists, named after the module");
      assert.ok(text.includes('  "env": {'), "keyed by the module name");
      assert.ok(text.includes('    "shout"(s: string): number;'), "string param, scalar result");
      assert.ok(text.includes('    "fetch"(b: Uint8Array): Uint8Array | null;'), "buffer both ways, null = failure");
      assert.ok(text.includes('    "flip"(t: boolean): boolean;'), "bool cells are JS booleans");
      assert.ok(text.includes("  imports?: Typed2RhoImports;"), "LoadOptions typing");
      assert.ok(!text.includes("imports?: WebAssembly.Imports;"), "the raw escape hatch is gone when externs exist");
      // The borrow and alloc laws ride the interface's doc comment.
      assert.ok(text.includes("BORROWED for the call only"), "the borrow law");
      assert.ok(text.includes("rho_abi_alloc"), "the alloc law");
    });
  });

  it("an Array[byte] result allocates with the array law; glue copy-out reads it", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        'extern "env" fn rows() -> Array[byte];',
        "pub fn total() -> i32 {",
        "  let mut a = rows();",
        "  a.push(40);",
        "  let mut t = 0;",
        "  let mut i = 0;",
        "  while i < a.len() {",
        "    t += a.get(i) as i32;",
        "    i += 1;",
        "  }",
        "  t",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "arr");
      const m = await loadGlue(dir, "arr", {
        imports: { env: { rows: () => new Uint8Array([1, 2, 3]) } },
      });
      // rows() is byte-packed [1,2,3]; the module appends 40 and sums: 46.
      assert.equal(m.total(), 46);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("an extern-only module still carries rho_abi_alloc and the glue binds ALLOC", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, 'extern "env" fn boom() -> Bytes;\npub fn kick() -> i32 { boom().len() }\nfn main() -> i32 { 0 }\n', "alloc");
      const glueText = readFileSync(join(dir, "alloc.js"), "utf8");
      assert.ok(glueText.includes("const ALLOC = M.rho_abi_alloc;"), "the allocator binding exists for import wrappers");
      // An all-scalar extern module carries neither the wrappers nor ALLOC.
      buildWeb(dir, 'extern "env" fn f(x: i32) -> i32;\nfn main() -> i32 { f(1) }\n', "scalar");
      const scalarText = readFileSync(join(dir, "scalar.js"), "utf8");
      assert.ok(!scalarText.includes("const ALLOC"), "scalar externs pass through unwrapped");
      assert.ok(scalarText.includes("imports[module][field] = wrap !== undefined ? wrap(provided) : provided;"));
    });
  });

  it("undefined from a rich-result host crosses as 0 too: the same kind-6 allocation failure", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, 'extern "env" fn boom() -> Bytes;\npub fn kick() -> i32 { boom().len() }\nfn main() -> i32 { 0 }\n', "undef");
      const m = await loadGlue(dir, "undef", { imports: { env: { boom: () => undefined } } });
      // The WRAP wrapper maps null AND undefined to 0, so the module sees the
      // allocation-failure report and traps with the kind-6 record; the glue
      // method rethrows that trap as the runtime's RhoError — the one named
      // carrier a consumer catches, every build flavor.
      assert.throws(() => m.kick(), RhoError);
      assert.equal(m.liveObjects(), 0, "nothing was allocated, nothing stranded");
    });
  });

  it("a rich extern under a dotted module name wraps and allocates through the same path", async () => {
    await inScratch(async (dir) => {
      // Regression guard for the dotted-name split: the wrapper is keyed by
      // the full "module.field" pair, with the dots in the module kept intact.
      buildWeb(dir, [
        'extern "my.host" fn fetch(s: string) -> Bytes;',
        "pub fn drive() -> i32 {",
        "  let b = fetch(\"ab\");",
        "  b.get(1) as i32",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "dotted");
      const m = await loadGlue(dir, "dotted", {
        imports: {
          "my.host": {
            fetch: (s) => {
              assert.equal(s, "ab", "the string parameter decoded across the dotted module name");
              return new Uint8Array([9, 8, 7]);
            },
          },
        },
      });
      assert.equal(m.drive(), 8, "the allocated result's bytes read back in order");
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a host string result allocates through the module: multi-byte and growth-sized both arrive whole", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        'extern "env" fn greet() -> string;',
        "pub fn hello() -> string { greet() }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "greet");
      const m = await loadGlue(dir, "greet", {
        imports: { env: { greet: () => "你好, 🌍 — héllo" } },
      });
      // The JS string crosses through rho_abi_alloc as UTF-8 and reads back
      // through the rich-result path: multi-byte text intact both ways.
      assert.equal(m.hello(), "你好, 🌍 — héllo");
      assert.equal(m.liveObjects(), 0, "the allocated import object was released");
    });
  });

  it("a user extern beside the WASI namespace keeps both: shim for the program, wrapper for the import", async () => {
    await inScratch(async (dir) => {
      // A printing program (its fd_write shim installs) that also imports a
      // user extern declared under wasi_snapshot_preview1 itself: the shim
      // covers exactly the declared program fields, the user extern wraps.
      buildWeb(dir, [
        'extern "wasi_snapshot_preview1" fn tick() -> i64;',
        "pub fn two() -> i64 {",
        "  println(\"on stdout\");",
        "  tick() * 2",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "wasi");
      let out = "";
      const m = await loadGlue(dir, "wasi", {
        write: (text) => {
          out += text;
        },
        imports: { wasi_snapshot_preview1: { tick: () => 21n } },
      });
      assert.equal(m.two(), 42n);
      assert.equal(out, "on stdout\n", "the fd_write shim still serves the program's printing");
      assert.equal(m.liveObjects(), 0);
    });
  });
});

// ===========================================================================
// The generated glue's WASI shims enforce the iovec span law: the iovec
// table, the result pointer and every span are checked inside linear memory
// before anything moves, a lie anywhere answers EBADF 8 through the same
// escape a bad descriptor takes (never a host-side RangeError into the
// caller's app), and the count cell is written only on success. fd_read's
// pre-pass walks every span before the first pull, so a refused call
// consumes nothing from the source and leaves the memory exactly as it
// found it. Every probe here loads a HAND-BUILT hostile module through the
// real generated glue (built by `rho build --web`), never the compiler's
// instantiateRho — the glue's shims are the surface a browser consumer's
// app runs behind. The builder lives with the helpers above.
// ===========================================================================

describe("web glue: the WASI shims' iovec span law against hostile modules", () => {
  // One program serves every probe: printing and reading both declare WASI
  // fields, so the glue installs both shims (and proc_exit), and the two
  // pub fns give the glue wrappers the hostile module's exports answer —
  // probe() returns the shim's errno, peek(a) reads any memory cell. The
  // hostile module never runs main; only its import surface must match.
  async function loadHostileProbe(dir, field, probeBody, data, hooks) {
    buildWeb(dir, [
      "pub fn probe() -> i32 { 0 }",
      "pub fn peek(a: i32) -> i32 { 0 }",
      "fn main() -> i32 {",
      '  let l = match readLine() { Option.Some(x) => x, Option.None => "" };',
      '  println("${l.len()} bytes");',
      "  0",
      "}",
      "",
    ].join("\n"));
    return loadRawGlue(dir, "mod", buildHostileWasiModule(field, probeBody, data), hooks);
  }

  /** The 8 bytes the probes' count cell sentinel holds at address 52. */
  const SENTINEL = [0x78, 0x56, 0x34, 0x12];
  /** The sentinel read back as the signed i32 peek returns (0x12345678). */
  const SENTINEL_I32 = 0x12345678;
  /** Bytes [1, 2, 3, 4] read back little-endian as an i32. */
  const FIRST4_I32 = 0x04030201;

  it("an honest iovec writes its span and counts its bytes through the glue's fd_write (the law's control)", async () => {
    await inScratch(async (dir) => {
      // iovs at 16: {ptr 100, len 3}; payload "rho" at 100 — deliberately
      // past 64, where an unsigned offset LEB would sign-flip, so the
      // signed spelling the builder must use is exercised for real; the
      // count cell at 52 starts as the sentinel and must read back 3 after
      // the call.
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 16, 1, 52),
        [[16, hostileIovec(100, 3)], [100, [..."rho"].map((c) => c.charCodeAt(0))], [52, SENTINEL]],
        { write: (text, fd) => seen.push(text, fd) });
      assert.equal(m.probe(), 0, "an honest call answers SUCCESS (0)");
      assert.deepEqual(seen, ["rho", 1], "the span's bytes arrive decoded on fd 1");
      assert.equal(m.peek(52), 3, "the count cell carries the span's length");
    });
  });

  it("the glue's fd_write refuses a span claimed past the memory's end with EBADF, writing nothing", async () => {
    // The iovec claims len 0xfffffff0 from ptr 40 — far past the 1-page memory.
    await inScratch(async (dir) => {
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 16, 1, 52),
        [[16, hostileIovec(40, 0xfffffff0)], [52, SENTINEL]],
        { write: (text) => seen.push(text) });
      let err = null;
      try {
        assert.equal(m.probe(), HOSTILE_EBADF, "the lie is refused with EBADF");
      } catch (e) {
        err = e;
      }
      assert.equal(err, null, `no host exception may escape the shim: ${err?.constructor?.name}`);
      assert.deepEqual(seen, [], "nothing is written");
      assert.equal(m.peek(52), SENTINEL_I32, "the count cell is untouched on refusal");
    });
  });

  it("the glue's fd_write refuses an iovec table that runs past the memory's end", async () => {
    await inScratch(async (dir) => {
      // iovs = 1,000,000 with a 64 KiB memory: the claimed table leaves the
      // module — and the same refusal when the LENGTH claims the room
      // (iovsLen 2^30 entries would need 8 GiB of table): no loop over
      // entries that do not exist.
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 1_000_000, 1, 52), [], { write: (text) => seen.push(text) });
      assert.equal(m.probe(), HOSTILE_EBADF);
      const m2 = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 16, 2 ** 30, 52), [], { write: (text) => seen.push(text) });
      assert.equal(m2.probe(), HOSTILE_EBADF);
      assert.deepEqual(seen, []);
    });
  });

  it("the glue's fd_write refuses a result pointer outside the memory", async () => {
    await inScratch(async (dir) => {
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 16, 1, 1_000_000),
        [[16, hostileIovec(40, 3)], [40, [..."rho"].map((c) => c.charCodeAt(0))]],
        { write: (text) => seen.push(text) });
      assert.equal(m.probe(), HOSTILE_EBADF);
      assert.deepEqual(seen, [], "the honest span's bytes never reach the sink either");
    });
  });

  it("the glue's fd_write refuses a table whose second span lies, writing nothing", async () => {
    // One honest span and then a lie: the refusal answers EBADF through the
    // shim's errno escape, the honest first span's decoded text is
    // discarded (never handed to the sink), and the count cell stays
    // untouched — nothing moves on a refused call.
    await inScratch(async (dir) => {
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 16, 2, 52),
        [[16, [...hostileIovec(40, 3), ...hostileIovec(40, 0xfffffff0)]],
          [40, [..."rho"].map((c) => c.charCodeAt(0))], [52, SENTINEL]],
        { write: (text) => seen.push(text) });
      assert.equal(m.probe(), HOSTILE_EBADF);
      assert.deepEqual(seen, [], "the honest first span's bytes never reach the sink");
      assert.equal(m.peek(52), SENTINEL_I32, "the count cell is untouched on refusal");
    });
  });

  it("the glue's fd_write finishes a multi-byte char cut in two by an iovec boundary", async () => {
    // The glue's shims mirror the compiler host's streaming decode: the two
    // bytes of 'é' (C3 A9) arrive as two one-byte spans and the sink sees
    // the one character — never two replacement marks. One write call
    // reaches the sink (the spans are joined before the decode hands off).
    await inScratch(async (dir) => {
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 16, 2, 52),
        [[16, [...hostileIovec(40, 1), ...hostileIovec(41, 1)]], [40, [0xc3, 0xa9]], [52, SENTINEL]],
        { write: (text, fd) => seen.push(text, fd) });
      assert.equal(m.probe(), 0, "an honest split call answers SUCCESS (0)");
      assert.deepEqual(seen, ["\u00e9", 1], "the two half-spans decode to the one character");
      assert.equal(m.peek(52), 2, "the count cell carries both spans' bytes");
    });
  });

  it("the glue's fd_write serves aliased honest iovecs and counts every byte", async () => {
    // The compiler host's pinned residual, mirrored: 64 iovecs pointing at
    // the same 3 bytes do 64 spans of honest work in ONE sink call, and the
    // count cell is exact — the table the module itself built bounds it.
    await inScratch(async (dir) => {
      const seen = [];
      const entries = [];
      for (let i = 0; i < 64; i += 1) entries.push(hostileIovec(528, 3));
      // The count cell sits at 520 — past the 512-byte table, disjoint like
      // the compiler host's aliased pin requires (a cell inside the table
      // would clobber an entry and the law would rightly refuse the lie).
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 0, 64, 520),
        [[0, entries.flat()], [528, [..."rho"].map((c) => c.charCodeAt(0))], [520, SENTINEL]],
        { write: (text) => seen.push(text) });
      assert.equal(m.probe(), 0);
      assert.deepEqual(seen, ["rho".repeat(64)], "one write call carrying all 64 spans");
      assert.equal(m.peek(520), 64 * 3, "the count is exact");
    });
  });

  it("the glue's fd_write refuses the 8000-iovec amplification shape in bounded time", async () => {
    // The security review's F4 probe through the glue: 8000 iovecs (a
    // 64,000-byte table, still inside the 64 KiB memory) each claiming an
    // over-long span. The first span check refuses, so the whole call must
    // cost no decode work at all — pinned with a time bound.
    await inScratch(async (dir) => {
      const entries = [];
      for (let i = 0; i < 8000; i += 1) entries.push(hostileIovec(0, 0xfffffff0));
      // The 64,000-byte table sits at 0..64000; the result cell at 64500 is
      // past it (inside the 1-page memory) so the table and the cell cannot
      // overlap.
      const seen = [];
      const m = await loadHostileProbe(dir, "fd_write",
        hostileCall(1, 0, 8000, 64500), [[0, entries.flat()]],
        { write: (text) => seen.push(text) });
      const t0 = Date.now();
      assert.equal(m.probe(), HOSTILE_EBADF);
      assert.ok(Date.now() - t0 < 1000, "the 8000-span refusal must be bounded");
      assert.deepEqual(seen, [], "zero characters decoded");
    });
  });

  it("an honest iovec fills its span from the source through the glue's fd_read (the law's control)", async () => {
    await inScratch(async (dir) => {
      const chunks = [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])];
      let consulted = 0;
      const m = await loadHostileProbe(dir, "fd_read",
        [...hostileCall(0, 16, 1, 52), HOSTILE_DROP, ...HOSTILE_LOAD_COUNT],
        [[16, hostileIovec(40, 8)], [52, SENTINEL]],
        { read: () => {
          consulted += 1;
          return chunks.shift() ?? null;
        } });
      assert.equal(m.probe(), 8, "nread counts the filled span");
      assert.equal(consulted, 1, "one pull filled the whole span");
      assert.equal(m.peek(40), FIRST4_I32, "the bytes landed in the span");
    });
  });

  it("the glue's fd_read refuses a lying span with EBADF and never consults the input source", async () => {
    await inScratch(async (dir) => {
      let consulted = 0;
      const m = await loadHostileProbe(dir, "fd_read",
        hostileCall(0, 16, 1, 52),
        [[16, hostileIovec(40, 0xfffffff0)], [52, SENTINEL]],
        { read: () => {
          consulted += 1;
          return new Uint8Array(8);
        } });
      let err = null;
      try {
        assert.equal(m.probe(), HOSTILE_EBADF, "the lie is refused with EBADF");
      } catch (e) {
        err = e;
      }
      assert.equal(err, null, `no host exception may escape the shim: ${err?.constructor?.name}`);
      assert.equal(consulted, 0, "no byte moves before the refusal");
      assert.equal(m.peek(52), SENTINEL_I32, "the count cell is untouched on refusal");
    });
  });

  it("the glue's fd_read refuses a table or result pointer outside the memory without consulting the source", async () => {
    await inScratch(async (dir) => {
      let consulted = 0;
      const hooks = { read: () => {
        consulted += 1;
        return new Uint8Array(8);
      } };
      const m = await loadHostileProbe(dir, "fd_read",
        hostileCall(0, 1_000_000, 1, 52), [], hooks);
      assert.equal(m.probe(), HOSTILE_EBADF, "the table claim past the memory is refused");
      const m2 = await loadHostileProbe(dir, "fd_read",
        hostileCall(0, 16, 2 ** 30, 52), [], hooks);
      assert.equal(m2.probe(), HOSTILE_EBADF, "the entry-count claim past the memory is refused");
      const m3 = await loadHostileProbe(dir, "fd_read",
        hostileCall(0, 16, 1, 1_000_000), [[16, hostileIovec(40, 8)]], hooks);
      assert.equal(m3.probe(), HOSTILE_EBADF, "the result pointer past the memory is refused");
      assert.equal(consulted, 0, "no call ever reached the source");
    });
  });

  it("the glue's fd_read's pre-pass: a later lie costs the earlier spans nothing", async () => {
    // Every span is validated before the first pull, so a lie in a later
    // entry must not cost the honest earlier spans their input: the refused
    // call consumes nothing and leaves the memory exactly as it found it.
    // The probe chains the lying two-span call and then an honest
    // single-span call, returning the second errno; the honest call must
    // receive the stream's FIRST chunk.
    await inScratch(async (dir) => {
      const chunks = [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16])];
      let consulted = 0;
      const m = await loadHostileProbe(dir, "fd_read",
        [...hostileCall(0, 16, 2, 32), HOSTILE_DROP, ...hostileCall(0, 16, 1, 52)], [
          [16, [...hostileIovec(40, 8), ...hostileIovec(40, 0xfffffff0)]],
          [32, SENTINEL], // call 1's nread cell, never overwritten
          [40, new Array(8).fill(0)], // the span both calls fill
          [52, SENTINEL], // call 2's nread cell
        ],
        { read: () => {
          consulted += 1;
          return chunks.shift() ?? null;
        } });
      assert.equal(m.probe(), 0, "the honest follow-up call succeeds");
      assert.equal(consulted, 1, "the refused call consulted the source zero times");
      assert.equal(chunks.length, 1, "the stream's second chunk was never needed");
      assert.equal(m.peek(40), FIRST4_I32, "the stream's first chunk was still there for the next call");
      assert.equal(m.peek(32), SENTINEL_I32, "the refused call left its nread cell untouched");
      assert.equal(m.peek(52), 8, "the honest call's nread counts its span");
    });
  });
});

// ===========================================================================
// Scalar precision at the boundary: f32 values arrive at f32 precision (the
// wasm f32 cell rounds, and the JS number that crosses carries exactly the
// f32 value), f64 values arrive bit-exact, i64 -> f64 conversions round the
// way IEEE round-to-nearest-even rounds, and the specials (NaN, the
// infinities, signed zero) pass through identifiably.
// ===========================================================================

describe("web glue: float precision at the boundary", () => {
  it("an f32 parameter rounds to f32 before the call and the result carries the f32 value", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        "pub fn third32(x: f32) -> f32 { x / 3.0f32 }",
        "pub fn id32(x: f32) -> f32 { x }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"));
      const m = await loadGlue(dir, "mod");
      // 0.1 cannot be an f32: the wasm cell holds Math.fround(0.1), and the
      // f32 division rounds again. The glue's number carries exactly that
      // value — different from the f64 quotient the same source line would
      // give with f64 literals.
      assert.equal(m.third32(0.1), Math.fround(Math.fround(0.1) / 3));
      assert.notEqual(m.third32(0.1), 0.1 / 3, "the f32 cell's rounding is visible");
      // The specials ride the cell identifiably.
      assert.ok(Number.isNaN(m.id32(NaN)), "NaN stays NaN");
      assert.equal(m.id32(Infinity), Infinity);
      assert.equal(m.id32(-Infinity), -Infinity);
      assert.ok(Object.is(m.id32(-0), -0), "signed zero keeps its sign");
      assert.equal(m.id32(0), 0);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("an f64 parameter and result cross bit-exact, integers up to 2^53 included", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        "pub fn third64(x: f64) -> f64 { x / 3.0 }",
        "pub fn widen64(v: i64) -> f64 { v as f64 }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"));
      const m = await loadGlue(dir, "mod");
      // f64 arithmetic is the same IEEE arithmetic JS runs: bit-exact.
      assert.equal(m.third64(0.1), 0.1 / 3);
      assert.equal(m.third64(0.1 + 0.2), (0.1 + 0.2) / 3);
      // i64 -> f64 rounds to nearest even: 2^53 is exact, 2^53 + 1 lands on
      // its even neighbor.
      assert.equal(m.widen64(2n ** 53n), 2 ** 53);
      assert.equal(m.widen64(2n ** 53n + 1n), 2 ** 53);
      assert.equal(m.widen64(-(2n ** 53n)), -(2 ** 53));
      assert.equal(m.liveObjects(), 0);
    });
  });
});

// ===========================================================================
// The write stream's fd law: `write(text, fd)` receives the program's fd 1
// (stdout: print/println) and fd 2 (stderr: eprint/eprintln) as separate
// calls, each stream in write order, and nothing else.
// ===========================================================================

describe("web glue: the write stream's fd law", () => {
  it("println feeds fd 1 and eprintln feeds fd 2, each stream in order", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        "pub fn both() -> i32 {",
        '  println("out one");',
        '  eprintln("err one");',
        '  println("out two");',
        '  eprintln("err two");',
        "  0",
        "}",
        "fn main() -> i32 { both() }",
        "",
      ].join("\n"), "streams");
      const chunks = [];
      const m = await loadGlue(dir, "streams", {
        write: (text, fd) => chunks.push([fd, text]),
      });
      assert.equal(m.both(), 0);
      for (const [fd] of chunks) {
        assert.ok(fd === 1 || fd === 2, `every write carries fd 1 or 2, got ${fd}`);
      }
      assert.equal(
        chunks.filter(([fd]) => fd === 1).map(([, text]) => text).join(""),
        "out one\nout two\n",
        "the stdout stream, in write order",
      );
      assert.equal(
        chunks.filter(([fd]) => fd === 2).map(([, text]) => text).join(""),
        "err one\nerr two\n",
        "the stderr stream, in write order",
      );
      assert.equal(m.liveObjects(), 0);
    });
  });
});

// ===========================================================================
// Scalar externs pass through unwrapped: the host shim's numbers cross as
// the wasm scalars (numbers in, numbers out, the .d.ts's spelling), and a
// shim the host fails to supply is load()'s own clean TypeError naming the
// missing import — never an instantiate-time link error.
// ===========================================================================

describe("web glue: scalar externs and the missing-import error", () => {
  const SCALAR_EXTERN_SOURCE = [
    'extern "env" fn scale(x: i32, m: f64) -> f64;',
    'extern "env" fn tag(t: bool) -> bool;',
    "pub fn drive(x: i32) -> f64 { scale(x, 2.5) }",
    "pub fn ask() -> bool { tag(true) }",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");

  it("numbers in, numbers out: the shim's JS numbers ride the scalar cells", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, SCALAR_EXTERN_SOURCE, "scal");
      const seen = [];
      const m = await loadGlue(dir, "scal", {
        imports: {
          env: {
            scale: (x, m2) => {
              seen.push([typeof x, x, typeof m2, m2]);
              return x * m2;
            },
            tag: (t) => {
              seen.push([typeof t, t]);
              return !t;
            },
          },
        },
      });
      assert.equal(m.drive(2147483647), 2147483647 * 2.5, "the f64 result is the JS product, bit-exact");
      assert.equal(m.ask(), false, "the bool cell crosses as a boolean both ways");
      assert.deepEqual(seen[0], ["number", 2147483647, "number", 2.5], "numbers in");
      assert.deepEqual(seen[1], ["boolean", true], "the bool arrives a boolean");
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a missing shim is load()'s clean TypeError naming module.field, never a link error", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, SCALAR_EXTERN_SOURCE, "missing");
      await assert.rejects(
        () => loadGlue(dir, "missing"),
        (err) => {
          assert.ok(err instanceof TypeError, `expected TypeError, got ${err?.constructor?.name}: ${err?.message}`);
          assert.equal(
            err.message,
            'load: this module imports "env.scale" — supply it via options.imports',
          );
          return true;
        },
      );
      // One shim but not the other: the error names the one still missing.
      await assert.rejects(
        () => loadGlue(dir, "missing", { imports: { env: { scale: () => 0 } } }),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.equal(
            err.message,
            'load: this module imports "env.tag" — supply it via options.imports',
          );
          return true;
        },
      );
    });
  });
});

// ===========================================================================
// The borrow law's live bytes: a Bytes parameter the module hands to an
// extern arrives as a real view over the module's linear memory — the bytes
// the module wrote are readable through it, the backing is the module's one
// buffer (not a per-call copy), and a later growth detaches a retained view,
// exactly as the declarations promise ("BORROWED for the call only").
// ===========================================================================

describe("web glue: the borrow law's live bytes", () => {
  it("the module's buffer bytes read through the extern's view, over the module's memory", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        'extern "env" fn inspect(b: Bytes) -> i32;',
        "pub fn drive() -> i32 {",
        "  let mut b = Bytes.new();",
        "  b.push(7);",
        "  b.push(9);",
        "  b.push(250);",
        "  inspect(b)",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "borrow");
      const seen = [];
      const m = await loadGlue(dir, "borrow", {
        imports: { env: { inspect: (b) => { seen.push(b); return b.length; } } },
      });
      assert.equal(m.drive(), 3, "the module sees its own length through the call");
      const view = seen[0];
      assert.ok(view instanceof Uint8Array);
      assert.deepEqual([...view], [7, 9, 250], "the module's bytes read through the view");
      // The backing is the module's linear memory: at least one 64 KiB page,
      // its byte length a page multiple — never a tight host copy.
      assert.ok(view.buffer.byteLength >= 65536);
      assert.equal(view.buffer.byteLength % 65536, 0);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("two borrow views before any growth share the module's one ArrayBuffer", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        'extern "env" fn peek(b: Bytes) -> i32;',
        "pub fn twice() -> i32 {",
        "  let mut a = Bytes.new();",
        "  a.push(1);",
        "  let n = peek(a);",
        "  let mut b = Bytes.new();",
        "  b.push(2);",
        "  n + peek(b)",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "shared");
      const seen = [];
      const m = await loadGlue(dir, "shared", {
        imports: { env: { peek: (b) => { seen.push(b); return b.length; } } },
      });
      assert.equal(m.twice(), 2);
      assert.equal(seen.length, 2);
      assert.equal(seen[0].buffer, seen[1].buffer, "no growth between the calls: one memory");
      assert.deepEqual([...seen[0]], [1]);
      assert.deepEqual([...seen[1]], [2], "each view reads its own object's payload");
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a retained borrow view detaches at the next growth, the way the declarations warn", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        'extern "env" fn peek(b: Bytes) -> i32;',
        "pub fn borrow1k() -> i32 {",
        "  let mut b = Bytes.new();",
        "  let mut i = 0;",
        "  while i < 1000 {",
        "    b.push(i as byte);",
        "    i += 1;",
        "  }",
        "  peek(b)",
        "}",
        "pub fn grow() -> i32 {",
        "  let mut b = Bytes.new();",
        "  let mut i = 0;",
        "  while i < 1200000 {",
        "    b.push(1);",
        "    i += 1;",
        "  }",
        "  b.len()",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"), "detach");
      let retained = null;
      const m = await loadGlue(dir, "detach", {
        imports: { env: { peek: (b) => { retained = b; return b.length; } } },
      });
      assert.equal(m.borrow1k(), 1000);
      assert.equal(retained.byteLength, 1000, "live while its call is the latest thing that happened");
      assert.equal(m.grow(), 1200000, "the 1.2 MB allocation grows memory");
      assert.equal(retained.byteLength, 0, "the growth detached the retained view");
      assert.equal(m.liveObjects(), 0);
    });
  });
});

// ---------------------------------------------------------------------------
// The module-glue pair law: the glue's wrappers bake the generating module's
// rho_abi layout in (lengths at +12, data at +20, the section's own recorded
// offsets), so a module whose section names a different ABI version — or a
// module with no section at all — must be refused at load, the same refusal
// `instantiateRho` makes, and never loaded to be misread. The guard walks the
// section headers in bounded time and space: a hostile header (a name-length
// claim past the module's end) must not drive it off the bytes.
// ---------------------------------------------------------------------------

describe("web glue: the module-glue pair law (the ABI version guard)", () => {
  /** Byte-patch the rho_abi prologue's abiMajor (its first payload byte). */
  function patchAbiMajor(wasm, major) {
    const b = Buffer.from(wasm);
    let off = 8;
    while (off < b.length) {
      const id = b[off++];
      let size = 0;
      let shift = 0;
      for (;;) {
        const byte = b[off++];
        size |= (byte & 0x7f) << shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
      }
      const bodyEnd = off + size;
      if (id === 0) {
        const nameLen = b[off++];
        if (b.toString("ascii", off, off + nameLen) === "rho_abi") {
          assert.ok(major < 256, "test majors must fit one byte");
          b[off + nameLen] = major;
          return new Uint8Array(b);
        }
      }
      off = bodyEnd;
    }
    assert.fail("no rho_abi section found");
  }

  /** Strip the rho_abi custom section entirely. */
  function stripAbiSection(wasm) {
    const b = Buffer.from(wasm);
    let off = 8;
    while (off < b.length) {
      const sectionStart = off;
      const id = b[off++];
      let size = 0;
      let shift = 0;
      for (;;) {
        const byte = b[off++];
        size |= (byte & 0x7f) << shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
      }
      const bodyEnd = off + size;
      if (id === 0) {
        const nameLen = b[off++];
        if (b.toString("ascii", off, off + nameLen) === "rho_abi") {
          return new Uint8Array(
            Buffer.concat([b.subarray(0, sectionStart), b.subarray(bodyEnd)]),
          );
        }
      }
      off = bodyEnd;
    }
    assert.fail("no rho_abi section found");
  }

  it("loads its own module; refuses a foreign-version one with RhoAbiMismatch naming both", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const m = await loadGlue(dir, "mod");
      assert.equal(m.add(2, 3), 5, "the module's own pair loads and computes");
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      const patched = patchAbiMajor(readFileSync(join(dir, "mod.wasm")), RHO_ABI_MAJOR + 1);
      // The engine would happily instantiate these bytes (only the metadata
      // differs) — the guard, not the engine, is what refuses the pair.
      await assert.rejects(
        () => glue.loadMod(patched),
        (err) => {
          assert.equal(err.name, "RhoAbiMismatch");
          assert.deepEqual(err.moduleVersion, { major: RHO_ABI_MAJOR + 1, minor: RHO_ABI_MINOR });
          assert.deepEqual(err.hostVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
          assert.match(err.message, new RegExp(`rho ABI ${RHO_ABI_MAJOR + 1}\\.`));
          assert.match(err.message, new RegExp(`implements ${RHO_ABI_MAJOR}\\.${RHO_ABI_MINOR}`));
          return true;
        },
        "a module the glue was not generated from must be refused at load",
      );
    });
  });

  it("refuses a module with no rho_abi section at all (nothing to pair with)", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      const stripped = stripAbiSection(readFileSync(join(dir, "mod.wasm")));
      await assert.rejects(
        () => glue.loadMod(stripped),
        (err) => {
          assert.equal(err.name, "RhoAbiMismatch");
          assert.equal(err.moduleVersion, "none");
          assert.deepEqual(err.hostVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
          return true;
        },
        "a section-less module must be refused: the glue has no layout contract with it",
      );
    });
  });

  it("the version walk stays bounded on a hostile section header", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, "pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n\nfn main() -> i32 {\n  0\n}\n");
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      // A custom section whose name-length claim runs past the module's end:
      // a walk that trusted the claim would build an arbitrary-length string
      // from a ~20-byte module (the 2026-12 boundary review measured a 4 GiB
      // host-heap death). The guard reports "no section" instead — refusal
      // without doing the work the bytes describe.
      const claimed = 2 ** 27;
      const nameLeb = [0x80, 0x80, 0x80, 0x80, 0x08]; // 2^27 as LEB128
      const evil = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x00, ...lebu(nameLeb.length + 3), ...nameLeb, 0x61, 0x62, 0x63,
      ]);
      const t0 = Date.now();
      await assert.rejects(
        () => glue.loadMod(evil),
        (err) => {
          // "No section" is the walk's answer to bytes it cannot trust, and
          // the guard's refusal for it.
          assert.equal(err.name, "RhoAbiMismatch");
          assert.equal(err.moduleVersion, "none");
          return true;
        },
      );
      assert.ok(Date.now() - t0 < 1000, "the hostile walk must refuse in bounded time");
    });
  });
});

/** LEB128 unsigned, one number to bytes (the hostile header above). */
function lebu(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

describe("web glue: the byte views over the right element type", () => {
  it("a Bytes parameter takes Uint8ClampedArray, DataView and an offset view; Int8Array is refused by name", async () => {
    await inScratch(async (dir) => {
      buildWeb(dir, [
        "pub fn take(b: Bytes) -> i32 { b.len() }",
        "pub fn takeBytes(a: Array[byte]) -> i32 { a.len() }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"));
      const m = await loadGlue(dir, "mod");
      // The two unsigned 8-bit views cross byte for byte.
      assert.equal(m.take(new Uint8Array([1, 2, 3])), 3);
      assert.equal(m.take(new Uint8ClampedArray([250, 4, 5])), 3);
      // A DataView — including one over a larger buffer — crosses its
      // wrapped region's bytes.
      const big = new ArrayBuffer(64);
      new Uint8Array(big, 8, 3).set([6, 7, 8]);
      assert.equal(m.take(new DataView(big, 8, 3)), 3);
      // The same views on the Array[byte] parameter (the byte-packed kind).
      assert.equal(m.takeBytes(new Uint8ClampedArray([1, 2])), 2);
      assert.equal(m.takeBytes(new DataView(big, 8, 4)), 4);
      assert.equal(m.takeBytes(new Uint8Array(big, 8, 5)), 5, "an offset view over a larger buffer crosses");
      // The signed view is the WRONG element type: refused with the
      // byte-view phrase, never truncated into bytes.
      assert.throws(
        () => m.take(new Int8Array([1, 2, 3])),
        /parameter 'b' must be a byte view \(a Uint8Array, a Uint8ClampedArray or a DataView\)/,
      );
      // A detached DataView is refused by name too — the live-view law is
      // the byte views'.
      const detached = new ArrayBuffer(8);
      const view = new DataView(detached);
      structuredClone(detached, { transfer: [detached] });
      assert.throws(
        () => m.take(view),
        /parameter 'b' must be a live byte view/,
      );
      assert.equal(m.liveObjects(), 0, "every crossing released");
    });
  });
});
