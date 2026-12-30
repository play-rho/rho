/**
 * Black-box tests of `rho build --web` over the typed scalar-array boundary
 * cells (collections by copy): `Array[i32]`, `Array[i64]`,
 * `Array[f32]`, `Array[f64]`, `Array[bool]` and `Array[char]` as parameters
 * and results. A parameter takes the plain JS array or the exact typed-array
 * class (its elements validated before anything allocates — a wrong element
 * is a `TypeError` naming the parameter AND the element index); a result
 * comes back as a fresh JS-owned typed array (`boolean[]` for bool — JS has
 * no boolean typed array) by default, or — per export, per value, under the
 * manifest's `[web.views]` table, the same opt-in surface the byte kinds
 * use — as a zero-copy view: the exact typed class over the result object's
 * payload region in module memory, host-owned until `release(view)`, valid
 * until a call that may grow memory. `Array[bool]` cannot view: JS has no
 * boolean typed array, and a plain `boolean[]` cannot alias module memory —
 * the configuration refuses it by name. The same cells cross nested inside
 * composites (a struct field), and the leak law holds: the module owns a
 * parameter object from the call on, a result object is the host's until
 * the glue's one `rho_abi_free` — the copy's release or the view's
 * `release(view)` alike.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";


const CLI = new URL("../dist/cli.js", import.meta.url).pathname;
const rootDir = new URL("../../../", import.meta.url).pathname;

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
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-arrays-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Build a project (rho.toml + src/main.rho) with --web in `dir`; project
 * mode is where the manifest's per-export `[web.views]` configuration lives.
 */
function buildWebProject(dir, toml, source) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
}

/** Load a project build's glue and module (out.js / out.wasm beside rho.toml). */
async function loadProjectGlue(dir, loadOptions) {
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  return glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")), loadOptions);
}

/** Build `source` with --web into `dir`, then import the generated glue. */
async function buildAndLoad(dir, source) {
  const rhoFile = join(dir, "mod.rho");
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "mod.js")).href);
  const wasm = readFileSync(join(dir, "mod.wasm"));
  return {
    app: await glue.loadMod(wasm),
    dts: readFileSync(join(dir, "mod.d.ts"), "utf8"),
    mod: glue,
  };
}

const ARRAYS_SOURCE = [
  "pub fn sum(xs: Array[i32]) -> i32 {",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "pub fn ramp(n: i32) -> Array[i32] {",
  "  let mut a: Array[i32] = Array.new();",
  "  let mut i = 0;",
  "  while i < n {",
  "    a.push(i);",
  "    i += 1;",
  "  }",
  "  a",
  "}",
  "pub fn total(xs: Array[i64]) -> i64 {",
  "  let mut t: i64 = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    t += xs.get(i);",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "pub fn twain(first: i64, second: i64) -> Array[i64] {",
  "  let mut out: Array[i64] = Array.new();",
  "  out.push(first);",
  "  out.push(second);",
  "  out",
  "}",
  "pub fn halve(xs: Array[f32]) -> Array[f32] {",
  "  let mut a: Array[f32] = Array.new();",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    a.push(xs.get(i) / 2.0);",
  "    i += 1;",
  "  }",
  "  a",
  "}",
  "pub fn square(xs: Array[f64]) -> Array[f64] {",
  "  let mut a: Array[f64] = Array.new();",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    a.push(xs.get(i) * xs.get(i));",
  "    i += 1;",
  "  }",
  "  a",
  "}",
  "pub fn flags(xs: Array[bool]) -> i32 {",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    if xs.get(i) { t += 1; }",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "pub fn echo(xs: Array[bool]) -> Array[bool] { xs }",
  "pub fn codePoints(cs: Array[char]) -> i32 {",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < cs.len() {",
  "    t += cs.get(i) as i32;",
  "    i += 1;",
  "  }",
  "  t",
  "}",
  "pub fn smiley() -> Array[char] {",
  '  let mut a: Array[char] = Array.new();',
  "  a.push('r');",
  "  a.push('\\u{1F600}');",
  "  a",
  "}",
  "",
].join("\n");

describe("web glue: the typed scalar-array mappings through load()", () => {
  it("Array[i32] round-trips: plain or typed in, a fresh Int32Array out", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      assert.equal(app.sum([1, 2, 3, -4]), 2);
      assert.equal(app.sum(new Int32Array([10, 20, 30])), 60);
      const ramped = app.ramp(5);
      assert.ok(ramped instanceof Int32Array, "the result is an Int32Array");
      assert.deepEqual([...ramped], [0, 1, 2, 3, 4]);
      // A result is a fresh JS-owned copy: mutating it must not touch the
      // module (a second call answers identically), and the heap is clean.
      ramped[0] = 999;
      assert.deepEqual([...app.ramp(2)], [0, 1]);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("Array[i64] crosses bigint-exact both ways, including past 2^53; a plain array may carry safe integers", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      const big = 2n ** 62n;
      assert.equal(app.total([1n, -2n, big]), big - 1n);
      const out = app.total(new BigInt64Array([5n, 6n, 7n]));
      assert.equal(out, 18n);
      // The plain array's elements carry the i64 parameter law too: a safe
      // integer number converts with BigInt(v) on the way in, mixed with
      // bigints or not, and stays exact.
      assert.equal(app.total([5, 6, 7]), 18n);
      assert.equal(app.total([-5, 2 ** 53 - 1, 0n]), 9007199254740986n);
      assert.equal(app.total([2 ** 53 - 1]), 9007199254740991n);
      const twain = app.twain(5, big);
      assert.ok(twain instanceof BigInt64Array, "an Array[i64] result is a BigInt64Array");
      assert.deepEqual([...twain], [5n, big]);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("Array[f32] and Array[f64] round-trip, NaN and Infinity passing", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      const halved = app.halve(new Float32Array([1.0, 2.0, 4.0]));
      assert.ok(halved instanceof Float32Array, "an Array[f32] result is a Float32Array");
      assert.deepEqual([...halved], [0.5, 1.0, 2.0]);
      assert.equal(app.halve([2.0, 8.0])[1], 4.0);
      const squared = app.square([1.5, NaN, Infinity]);
      assert.ok(squared instanceof Float64Array, "an Array[f64] result is a Float64Array");
      assert.equal(squared[0], 2.25);
      assert.ok(Number.isNaN(squared[1]));
      assert.equal(squared[2], Infinity);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("Array[bool] takes boolean[] both ways, word slots 0/1", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      assert.equal(app.flags([true, false, true, true, false]), 3);
      const echoed = app.echo([true, false, true]);
      assert.ok(Array.isArray(echoed), "an Array[bool] result is a plain boolean[]");
      assert.deepEqual(echoed, [true, false, true]);
      assert.deepEqual(app.echo([]), []);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("Array[char] crosses code points, astral included", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      assert.equal(app.codePoints([65, 0x1f600, 0x10ffff]), 65 + 0x1f600 + 0x10ffff);
      const out = app.smiley();
      assert.ok(out instanceof Uint32Array, "an Array[char] result is a Uint32Array");
      assert.deepEqual([...out], [0x72, 0x1f600]);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("empty arrays cross both ways and big arrays grow memory cleanly", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      const none = app.ramp(0);
      assert.ok(none instanceof Int32Array, "an empty result is still the exact class");
      assert.equal(none.length, 0);
      assert.equal(app.sum([]), 0);
      assert.equal(app.sum(new Int32Array(0)), 0);
      // 2M elements: the copy-in allocation grows linear memory mid-call;
      // the glue's views must re-wrap and the answer must survive it.
      const big = new Int32Array(2_000_000);
      big[1_999_999] = 7;
      assert.equal(app.sum(big), 7);
      const bigOut = app.ramp(2_000_000);
      assert.equal(bigOut.length, 2_000_000);
      assert.equal(bigOut[1_999_999], 1_999_999);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("payloads landing exactly on the 64 KiB page bound cross element-exact (hole: the copy/length arithmetic at the page boundary, where an off-by-one in the payload span would misread the last element; class c)", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      // 16384 i32 elements = 65536 bytes = exactly one wasm page: the copy-in
      // allocation sits right at the growth boundary, and 16385 puts the
      // payload's last element one word past it.
      const onePage = new Int32Array(16_384);
      onePage[0] = 5;
      onePage[8_191] = -7;
      onePage[16_383] = 9;
      assert.equal(app.sum(onePage), 7, "the boundary elements survive the page-exact copy");
      const past = new Int32Array(16_385);
      past[16_384] = 11;
      assert.equal(app.sum(past), 11, "one element past the page bound reads exactly");
      const out = app.ramp(16_384);
      assert.equal(out.length, 16_384);
      assert.equal(out[0], 0);
      assert.equal(out[16_383], 16_383, "the page-exact result's last element");
      const out2 = app.ramp(16_385);
      assert.equal(out2.length, 16_385);
      assert.equal(out2[16_384], 16_384, "the result one word past the page bound");
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("every wrong array argument fails with a TypeError naming the parameter and the element", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      // A bad plain-array element is named with its index.
      assert.throws(() => app.sum([1, 2.5, 3]), (e) =>
        e instanceof TypeError && /sum: parameter 'xs\[1\]' must be an i32/.test(e.message));
      assert.throws(() => app.sum([1, 2 ** 31]), (e) =>
        e instanceof TypeError && /xs\[1\]/.test(e.message));
      assert.throws(() => app.total([1n, 2n ** 63n]), (e) =>
        e instanceof TypeError && /total: parameter 'xs\[1\]' must be an i64/.test(e.message));
      // A plain array's element law is the i64 parameter law: a fractional
      // or unsafe number is refused by name at its index.
      assert.throws(() => app.total([1, 2.5]), (e) =>
        e instanceof TypeError && /total: parameter 'xs\[1\]' must be an i64 \(bigint, or a safe integer number\)/.test(e.message));
      assert.throws(() => app.total([1, 2 ** 53]), (e) =>
        e instanceof TypeError && /total: parameter 'xs\[1\]' must be an i64 \(bigint, or a safe integer number\)/.test(e.message));
      assert.throws(() => app.flags([true, 1]), (e) =>
        e instanceof TypeError && /flags: parameter 'xs\[1\]' must be a boolean/.test(e.message));
      assert.throws(() => app.codePoints([65, 0xd800]), (e) =>
        e instanceof TypeError && /codePoints: parameter 'cs\[1\]' must be a char/.test(e.message));
      assert.throws(() => app.halve([1.0, "x"]), (e) =>
        e instanceof TypeError && /halve: parameter 'xs\[1\]' must be a number/.test(e.message));
      // A wrong class (or any non-array) is refused naming the parameter.
      assert.throws(() => app.sum(new Float64Array([1, 2])), (e) =>
        e instanceof TypeError && /sum: parameter 'xs' must be an Int32Array or a number\[\]/.test(e.message));
      assert.throws(() => app.sum("nope"), (e) =>
        e instanceof TypeError && /sum: parameter 'xs'/.test(e.message));
      assert.throws(() => app.flags(new Uint8Array([1, 0])), (e) =>
        e instanceof TypeError && /flags: parameter 'xs'/.test(e.message));
      // A hole in a plain array reads undefined and is refused, not wrapped.
      const holey = [1, , 3];
      assert.throws(() => app.sum(holey), (e) =>
        e instanceof TypeError && /xs\[1\]/.test(e.message));
      // A detached zero-length typed array is refused by name.
      const detach = new Int32Array(4);
      detach.buffer.transfer(0);
      assert.throws(() => app.sum(detach), (e) =>
        e instanceof TypeError && /sum: parameter 'xs'/.test(e.message));
      // Nothing crossed: the heap stays empty after every refusal.
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("the generated .d.ts spells the unions on parameters and the exact classes on results", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, ARRAYS_SOURCE);
      // The plain-array arm of every parameter row spells readonly (the
      // declaration polish law: the wrapper only reads a parameter), the
      // typed class and the results keeping their exact mutable rows.
      assert.match(dts, /sum\(xs: readonly number\[\] \| Int32Array\): number;/);
      assert.match(dts, /ramp\(n: number\): Int32Array;/);
      assert.match(dts, /total\(xs: readonly \(bigint \| number\)\[\] \| BigInt64Array\): bigint;/);
      assert.match(dts, /twain\(first: bigint \| number, second: bigint \| number\): BigInt64Array;/);
      assert.match(dts, /halve\(xs: readonly number\[\] \| Float32Array\): Float32Array;/);
      assert.match(dts, /square\(xs: readonly number\[\] \| Float64Array\): Float64Array;/);
      assert.match(dts, /flags\(xs: readonly boolean\[\]\): number;/);
      assert.match(dts, /echo\(xs: readonly boolean\[\]\): boolean\[\];/);
      assert.match(dts, /codePoints\(cs: readonly number\[\] \| Uint32Array\): number;/);
      assert.match(dts, /smiley\(\): Uint32Array;/);
    });
  });

  it("the readonly parameter rows are strict-tsc clean: a mutable call site passes, a write is refused", async () => {
    const tsc = join(rootDir, "node_modules", ".bin", "tsc");
    await inScratch(async (dir) => {
      await buildAndLoad(dir, ARRAYS_SOURCE);
      writeFileSync(
        join(dir, "consumer.ts"),
        [
          'import { loadMod } from "./mod.js";',
          "import { readFileSync } from 'node:fs';",
          "export async function main(): Promise<number> {",
          "  const app = await loadMod(readFileSync(new URL('./mod.wasm', import.meta.url)));",
          "  // A mutable array assigns to the readonly plain arm; the typed",
          "  // class arm keeps its own row.",
          "  const words: number[] = [1, 2, 3];",
          "  const exact = new Int32Array([4, 5]);",
          "  const n: number = app.sum(words) + app.sum(exact);",
          "  return n;",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [join(rootDir, "node_modules", "@types")],
            },
            include: ["consumer.ts"],
          },
          null,
          2,
        ),
      );
      const proc = spawnSync(tsc, ["-p", join(dir, "tsconfig.json")], { encoding: "utf8" });
      assert.equal(
        proc.status,
        0,
        `strict tsc refused the readonly rows:\n${proc.stdout}${proc.stderr}`,
      );
      // A WRITE through the readonly arm is the refused shape: strict tsc
      // refuses a store into a `readonly number[]` binding, the row's whole
      // point — the wrapper only reads a parameter.
      writeFileSync(
        join(dir, "mutator.ts"),
        [
          "export function mutate(xs: readonly number[]): void {",
          "  xs[0] = 9;",
          "}",
          "",
        ].join("\n"),
      );
      const refused = spawnSync(tsc, ["--noEmit", "--strict", "--target", "ES2022", join(dir, "mutator.ts")], { encoding: "utf8" });
      assert.notEqual(refused.status, 0, "a write through a readonly array binding is the refused shape");
    });
  });

  it("the module records the array signatures in its rho_abi section", async () => {
    await inScratch(async (dir) => {
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, ARRAYS_SOURCE);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 0, build.stderr);
      const { readRhoAbi } = await import("@play-rho/compiler");
      const abi = readRhoAbi(readFileSync(join(dir, "mod.wasm")));
      const sum = abi.exports.find((e) => e.name === "sum");
      assert.deepEqual(sum.params, [{ kind: "array-i32" }]);
      const total = abi.exports.find((e) => e.name === "total");
      assert.deepEqual(total.params, [{ kind: "array-i64" }]);
      const halve = abi.exports.find((e) => e.name === "halve");
      assert.deepEqual(halve.params, [{ kind: "array-f32" }]);
      assert.deepEqual(halve.result, { kind: "array-f32" });
      const echo = abi.exports.find((e) => e.name === "echo");
      assert.deepEqual(echo.params, [{ kind: "array-bool" }]);
      const twain = abi.exports.find((e) => e.name === "twain");
      assert.deepEqual(twain.result, { kind: "array-i64" });
      const smiley = abi.exports.find((e) => e.name === "smiley");
      assert.deepEqual(smiley.result, { kind: "array-char" });
    });
  });

  it("every array cell crosses nested inside a composite, with pointed element paths", async () => {
    await inScratch(async (dir) => {
      // One struct per array kind: mkStore reads them OUT (a struct result
      // whose fields are the exact classes), weigh feeds them back IN (the
      // typed arrays ride the composite parameter's build path), and the
      // refusals name the field path AND the element index.
      const source = [
        "pub struct Store {",
        "  words: Array[i32],",
        "  bigs: Array[i64],",
        "  shorts: Array[f32],",
        "  doubles: Array[f64],",
        "  bits: Array[bool],",
        "  points: Array[char]",
        "}",
        "fn main() -> i32 { 0 }",
        "pub fn mkStore() -> Store {",
        "  let mut s = Store {",
        "    words: Array.new(),",
        "    bigs: Array.new(),",
        "    shorts: Array.new(),",
        "    doubles: Array.new(),",
        "    bits: Array.new(),",
        "    points: Array.new(),",
        "  };",
        "  s.words.push(7);",
        "  s.bigs.push(4611686018427387904);",
        "  let h: f32 = 1.5;",
        "  s.shorts.push(h);",
        "  let d2: f64 = 2.25;",
        "  s.doubles.push(d2);",
        "  s.bits.push(true);",
        "  s.points.push('r');",
        "  s",
        "}",
        "pub fn weigh(s: Store) -> i64 {",
        "  let n = s.words.len() + s.bigs.len() + s.shorts.len() + s.doubles.len() + s.bits.len() + s.points.len();",
        "  n as i64",
        "}",
        "",
      ].join("\n");
      const { app, dts } = await buildAndLoad(dir, source);
      const big = 4611686018427387904n;
      const s = app.mkStore();
      assert.ok(s.words instanceof Int32Array, "an Array[i32] field comes back as an Int32Array");
      assert.deepEqual([...s.words], [7]);
      assert.ok(s.bigs instanceof BigInt64Array, "an Array[i64] field comes back as a BigInt64Array");
      assert.deepEqual([...s.bigs], [big]);
      assert.ok(s.shorts instanceof Float32Array, "an Array[f32] field comes back as a Float32Array");
      assert.equal(s.shorts[0], 1.5);
      assert.ok(s.doubles instanceof Float64Array, "an Array[f64] field comes back as a Float64Array");
      assert.equal(s.doubles[0], 2.25);
      assert.deepEqual(s.bits, [true], "an Array[bool] field comes back as a plain boolean[]");
      assert.ok(s.points instanceof Uint32Array, "an Array[char] field comes back as a Uint32Array");
      assert.deepEqual([...s.points], [0x72]);
      // The whole object feeds back in as a parameter, typed arrays and all.
      assert.equal(app.weigh(s), 6n);
      // A plain array field carries the i64 element law inside the composite
      // too: a safe integer number converts on the way in, a bigint rides as
      // before (weigh counts lengths only, so the wrongness of a refusal
      // would show as a TypeError, not a count).
      assert.equal(
        app.weigh({ words: [7], bigs: [5, big, 2 ** 53 - 1], shorts: [1.5], doubles: [2.25], bits: [true], points: [0x72] }),
        8n,
      );
      // A nested wrong element is named with its path into the object, per
      // kind law: the element scalar each plain array walks, the exact class
      // the typed arrays ride.
      assert.throws(() => app.weigh({ words: [1.5], bigs: [], shorts: [], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.words\[0\]' must be an i32/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [1n, 2n ** 63n], shorts: [], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.bigs\[1\]' must be an i64/.test(e.message));
      // The composite element walk spells the i64 parameter law's phrase.
      assert.throws(() => app.weigh({ words: [], bigs: [2.5], shorts: [], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.bigs\[0\]' must be an i64 \(bigint, or a safe integer number\)/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [], shorts: ["x"], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.shorts\[0\]' must be a number/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [], shorts: [], doubles: [], bits: [1], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.bits\[0\]' must be a boolean/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [], shorts: [], doubles: [], bits: [], points: [new Float64Array([1])] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.points\[0\]' must be a char/.test(e.message));
      // The d.ts spells every field through the same union.
      assert.match(dts, /words: number\[\] \| Int32Array;/);
      assert.match(dts, /bigs: \(bigint \| number\)\[\] \| BigInt64Array;/);
      assert.match(dts, /shorts: number\[\] \| Float32Array;/);
      assert.match(dts, /doubles: number\[\] \| Float64Array;/);
      assert.match(dts, /bits: boolean\[\];/);
      assert.match(dts, /points: number\[\] \| Uint32Array;/);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("typed arrays ride a struct-in-struct composite: exact classes at depth two, pointed refusals, the d.ts nests (hole: the boundary's depth-2 walk, one level deeper than the one-struct pins; class a)", async () => {
    await inScratch(async (dir) => {
      const source = [
        "pub struct Inner {",
        "  words: Array[i32],",
        "  points: Array[char]",
        "}",
        "pub struct Outer {",
        "  inner: Inner,",
        "  bigs: Array[i64],",
        "  bits: Array[bool]",
        "}",
        "fn main() -> i32 { 0 }",
        "pub fn mkOuter() -> Outer {",
        "  let mut o = Outer {",
        "    inner: Inner { words: Array.new(), points: Array.new() },",
        "    bigs: Array.new(),",
        "    bits: Array.new(),",
        "  };",
        "  o.inner.words.push(7);",
        "  o.inner.points.push('r');",
        "  o.bigs.push(4611686018427387904);",
        "  o",
        "}",
        "pub fn weigh(o: Outer) -> i64 {",
        "  let n = o.inner.words.len() + o.inner.points.len() + o.bigs.len() + o.bits.len();",
        "  n as i64",
        "}",
        "",
      ].join("\n");
      const { app, dts } = await buildAndLoad(dir, source);
      const o = app.mkOuter();
      assert.ok(o.inner.words instanceof Int32Array, "a depth-2 Array[i32] field is an Int32Array");
      assert.deepEqual([...o.inner.words], [7]);
      assert.ok(o.inner.points instanceof Uint32Array, "a depth-2 Array[char] field is a Uint32Array");
      assert.deepEqual([...o.inner.points], [0x72]);
      assert.ok(o.bigs instanceof BigInt64Array);
      assert.deepEqual([...o.bigs], [4611686018427387904n]);
      assert.deepEqual(o.bits, [], "an empty nested Array[bool] comes back as an empty boolean[]");
      // The whole depth-2 object feeds back in; the empty nested arrays cross
      // (zero-length composite members are legal boundary values).
      assert.equal(app.weigh(o), 3n);
      // A wrong element at depth two is named with the full field path.
      assert.throws(() => app.weigh({ inner: { words: [1.5], points: [] }, bigs: [], bits: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 'o\.inner\.words\[0\]' must be an i32/.test(e.message));
      assert.throws(() => app.weigh({ inner: { words: [], points: [new Float64Array([1])] }, bigs: [], bits: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 'o\.inner\.points\[0\]' must be a char/.test(e.message));
      assert.throws(() => app.weigh({ inner: { words: [], points: [] }, bigs: [], bits: [0] }), (e) =>
        e instanceof TypeError && /weigh: parameter 'o\.bits\[0\]' must be a boolean/.test(e.message));
      // The d.ts nests: the inner struct gets its own interface and the
      // outer one references it by the module-prefixed name.
      assert.match(dts, /export interface \w+Inner \{[\s\S]*?words: number\[\] \| Int32Array;[\s\S]*?points: number\[\] \| Uint32Array;/);
      assert.match(dts, /inner: \w+Inner;/);
      assert.match(dts, /bigs: \(bigint \| number\)\[\] \| BigInt64Array;/);
      assert.match(dts, /bits: boolean\[\];/);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("an array over enum elements stays outside the boundary set", async () => {
    // Array[string] and Array over an exported struct cross element by
    // element now (the element-walking kinds); an enum element has no
    // element kind and keeps the boundary set's refusal.
    await inScratch(async (dir) => {
      const source = [
        "pub enum Tag {",
        "  A(string),",
        "}",
        "fn main() -> i32 { 0 }",
        "pub fn joinAll(parts: Array[Tag]) -> i32 { parts.len() }",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 1, "Array[Tag] is refused");
      assert.match(
        `${build.stdout}${build.stderr}`,
        /takes a 'Array\[Tag\]' parameter.*exported parameters support/,
        "the refusal names the type and the supported set",
      );
    });
  });

  it("the extern parameter side takes the typed arrays: an Array[i32] parameter compiles", async () => {
    // The parameter side joined the export set (the result side stays
    // flat): a typed scalar array compiles as an extern parameter — the
    // wrapper hands the host the exact class view, pinned end to end in
    // web-externs.test.mjs.
    await inScratch(async (dir) => {
      const source = [
        'extern "host" fn blend(a: Array[i32]) -> i32;',
        "pub fn useIt(v: i32) -> i32 { v }",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web");
      assert.equal(build.status, 0, `the extern parameter compiles: ${build.stderr}`);
    });
  });

  it("externs keep the flat set on the result side too: a typed-array result is refused by name (hole: the extern-RESULT leg of the export-side law — the parameter leg was pinned, the wording was not; class b)", async () => {
    await inScratch(async (dir) => {
      const source = [
        'extern "host" fn grab() -> Array[i32];',
        "pub fn useIt(v: i32) -> i32 { v }",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 1, "the extern result is refused");
      assert.match(
        `${build.stdout}${build.stderr}`,
        /extern 'grab' returns 'Array\[i32\]' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array\[byte\] so far \(the composite kinds, the typed scalar arrays and the element-walking collections are parameter-side only, and Array over a '#\[repr\(packed\)\]' struct crosses OUT of a module only — this side has no builder door for the packed-element array shape\)/,
        "the refusal names the result and the parameter-side-only law (the clause names the packed array's OUT-only crossing)",
      );
    });
  });

  it("the per-export view configuration takes the typed arrays and refuses bool, and the char mapping stays scalar-only", async () => {
    await inScratch(async (dir) => {
      const { generateGlue } = await import("@play-rho/cli/glue");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, ARRAYS_SOURCE);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 0, build.stderr);
      const wasm = readFileSync(join(dir, "mod.wasm"));
      // A typed scalar-array value is viewable: the same opt-in surface the
      // byte kinds use names it, and the resolution carries the result kind.
      assert.doesNotThrow(() => generateGlue(wasm, [], { moduleName: "mod", views: { sum: { arg0: true }, ramp: { result: true } } }));
      // Array[bool] cannot cross as a view: the refusal names the law.
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", views: { echo: { result: true } } }),
        (e) =>
          /web\.views\.echo\.result: Array\[bool\] has no JavaScript typed array — a boolean\[\] cannot alias module memory, so a bool result cannot cross as a view/.test(
            e.message,
          ),
        "a bool result view is refused, naming why",
      );
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", views: { flags: { arg0: true } } }),
        (e) =>
          /web\.views\.flags\.arg0: parameter 0 is Array\[bool\] — bool has no JavaScript typed array, so it cannot cross as a view/.test(
            e.message,
          ),
        "a bool parameter view is refused, naming why",
      );
      // Bare `true` on an export whose ONLY values are bool arrays: refused,
      // the export-level message carrying the same law.
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", views: { echo: true } }),
        (e) =>
          /web\.views\.echo: the export has no value that can cross as a view .*Array\[bool\] has no JavaScript typed array/.test(
            e.message,
          ),
        "bare true over a bool-only export is refused, naming why",
      );
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", chars: { codePoints: "string" } }),
        (e) => /web\.chars\.codePoints: the export has no char parameter or result to map/.test(e.message),
        "the char mapping is a top-level scalar configuration",
      );
    });
  });

  it("the strict table spellings are refused with their exact wording (hole: the two resolver messages no suite pins — a non-bool non-table spec and the empty table; class b)", async () => {
    await inScratch(async (dir) => {
      const { generateGlue } = await import("@play-rho/cli/glue");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, ARRAYS_SOURCE);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 0, build.stderr);
      const wasm = readFileSync(join(dir, "mod.wasm"));
      // A spec that is neither `true` nor a table names its own type.
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", views: { sum: "yes" } }),
        (e) =>
          /web\.views\.sum: must be true or a table keyed arg0\.\.\.\/result, found string/.test(e.message),
        "a string spec is refused, naming the found type",
      );
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", views: { ramp: 7 } }),
        (e) =>
          /web\.views\.ramp: must be true or a table keyed arg0\.\.\.\/result, found number/.test(e.message),
        "a numeric spec is refused the same way",
      );
      // An empty table names no value.
      assert.throws(
        () => generateGlue(wasm, [], { moduleName: "mod", views: { sum: {} } }),
        (e) =>
          /web\.views\.sum: names no value — set true, or list arg0\.\.\.\/result keys/.test(e.message),
        "the empty table is refused by name",
      );
    });
  });
});

describe("web glue: typed scalar arrays as zero-copy views ([web.views])", () => {
  const VIEW_SOURCE = [
    "pub fn ramp(n: i32) -> Array[i32] {",
    "  let mut a: Array[i32] = Array.new();",
    "  let mut i = 0;",
    "  while i < n {",
    "    a.push(i);",
    "    i += 1;",
    "  }",
    "  a",
    "}",
    "pub fn sum(xs: Array[i32]) -> i32 {",
    "  let mut t = 0;",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    t += xs.get(i);",
    "    i += 1;",
    "  }",
    "  t",
    "}",
    "pub fn dbl(mut xs: Array[i32]) -> Array[i32] {",
    "  let n = xs.len();",
    "  let mut i = 0;",
    "  while i < n {",
    "    xs.set(i, xs.get(i) * 2);",
    "    i += 1;",
    "  }",
    "  xs",
    "}",
    "pub fn twain(first: i64, second: i64) -> Array[i64] {",
    "  let mut out: Array[i64] = Array.new();",
    "  out.push(first);",
    "  out.push(second);",
    "  out",
    "}",
    "pub fn halve(xs: Array[f32]) -> Array[f32] {",
    "  let mut a: Array[f32] = Array.new();",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    a.push(xs.get(i) / 2.0);",
    "    i += 1;",
    "  }",
    "  a",
    "}",
    "pub fn square(xs: Array[f64]) -> Array[f64] {",
    "  let mut a: Array[f64] = Array.new();",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    a.push(xs.get(i) * xs.get(i));",
    "    i += 1;",
    "  }",
    "  a",
    "}",
    "pub fn smiley() -> Array[char] {",
    "  let mut a: Array[char] = Array.new();",
    "  a.push('r');",
    "  a.push('\\u{1F600}');",
    "  a",
    "}",
    "pub fn echo(xs: Array[bool]) -> Array[bool] { xs }",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");

  // One grammar with the byte kinds: `true` takes every viewable value of
  // the export; a table lists arg0.../result. echo stays unconfigured — the
  // copy row is its only mapping.
  const VIEW_TOML = [
    "[package]",
    'name = "views"',
    'version = "0.1.0"',
    "",
    "[web.views]",
    "ramp = true",
    "sum = true",
    "dbl = true",
    "twain = true",
    "halve = true",
    "square = true",
    "smiley = true",
    "",
  ].join("\n");

  it("copy stays the default: without [web.views] every result is a fresh JS-owned copy", async () => {
    await inScratch(async (dir) => {
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, VIEW_SOURCE);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
      assert.equal(build.status, 0, `build failed: ${build.stderr}`);
      const glue = await import(pathToFileURL(join(dir, "mod.js")).href);
      const app = await glue.loadMod(readFileSync(join(dir, "mod.wasm")));
      const a = app.ramp(4);
      assert.ok(a instanceof Int32Array);
      a[0] = 999;
      assert.deepEqual([...app.ramp(4)], [0, 1, 2, 3], "the mutation never touched the module");
      assert.equal(app.liveObjects(), 0, "the glue released every copy");
      const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
      assert.ok(!dts.includes("release("), "no view config, no release machinery");
    });
  });

  it("view results are the exact classes over module memory, host-owned until released", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      const one = m.ramp(4);
      const two = m.ramp(4);
      assert.ok(one instanceof Int32Array, "an Array[i32] view is an Int32Array");
      assert.deepEqual([...one], [0, 1, 2, 3]);
      assert.equal(one.buffer, two.buffer, "views share the module's one linear memory — a copy never could");
      assert.ok(one.buffer.byteLength >= 65536, "the backing is the module memory, not a payload-sized copy");
      const big = 2n ** 62n;
      const wide = m.twain(5n, big);
      assert.ok(wide instanceof BigInt64Array, "an Array[i64] view is a BigInt64Array (8-byte slots, 8-byte-aligned data)");
      assert.deepEqual([...wide], [5n, big]);
      const f32 = m.halve(new Float32Array([1.0, 2.0, 4.0]));
      assert.ok(f32 instanceof Float32Array, "an Array[f32] view is a Float32Array");
      assert.deepEqual([...f32], [0.5, 1.0, 2.0]);
      const f64 = m.square([1.5, 2.0]);
      assert.ok(f64 instanceof Float64Array, "an Array[f64] view is a Float64Array");
      assert.equal(f64[0], 2.25);
      const cps = m.smiley();
      assert.ok(cps instanceof Uint32Array, "an Array[char] view is a Uint32Array over the code points");
      assert.deepEqual([...cps], [0x72, 0x1f600]);
      const none = m.ramp(0);
      assert.ok(none instanceof Int32Array && none.length === 0, "an empty view is still the exact class");
      // Unconfigured export keeps the copy row: echo is not in [web.views].
      const echoed = m.echo([true, false, true]);
      assert.ok(Array.isArray(echoed), "Array[bool] takes boolean[] both ways — and never a view");
      assert.deepEqual(echoed, [true, false, true]);
      // The held views are host-owned objects: the leak counter sees every
      // one of them until its release — while the echo copy and every
      // unconfigured result are already gone (released by the glue).
      assert.equal(m.liveObjects(), 7, "seven held views, seven live host-owned objects");
      for (const v of [one, two, wide, f32, f64, cps, none]) m.release(v);
      assert.equal(m.liveObjects(), 0, "one release per view, exactly once each");
    });
  });

  it("an in-place kernel hands the same region back, and the module reads the view's writes", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      // The parameter copied in exactly once (the host's array untouched),
      // the kernel transformed the region in place, and the result view
      // wraps the very bytes the parameter filled.
      const orig = new Int32Array([1, 2, 3]);
      const v = m.dbl(orig);
      assert.deepEqual([...orig], [1, 2, 3], "the parameter is a copy — the host's array is untouched");
      assert.ok(v instanceof Int32Array);
      assert.deepEqual([...v], [2, 4, 6], "the transformed elements, read where they landed");
      const rampView = m.ramp(2);
      assert.ok(v.buffer === rampView.buffer, "the result view lives in module memory");
      // The module sees the view's writes: sum copies the view's CURRENT
      // elements in, so a mutation through the view is what the module reads.
      assert.equal(m.sum(v), 12, "2 + 4 + 6 read back through a fresh copy-in");
      v[0] = 100;
      assert.equal(m.sum(v), 110, "the module read the mutated element — the view's write landed in module memory");
      m.release(v);
      m.release(rampView);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("every kind's zero-length view is the exact class, registered and releasable (hole: the empty-view law beyond Int32Array — the i32 pin rode the seven-view test, the other five families never crossed empty; class c)", async () => {
    await inScratch(async (dir) => {
      const source = [
        "pub fn e64() -> Array[i64] { Array.new() }",
        "pub fn ef32() -> Array[f32] { Array.new() }",
        "pub fn ef64() -> Array[f64] { Array.new() }",
        "pub fn echar() -> Array[char] { Array.new() }",
        "pub fn ebytes() -> Bytes { Bytes.new() }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const toml = [
        "[package]",
        'name = "empties"',
        'version = "0.1.0"',
        "",
        "[web.views]",
        "e64 = true",
        "ef32 = true",
        "ef64 = true",
        "echar = true",
        "ebytes = true",
        "",
      ].join("\n");
      buildWebProject(dir, toml, source);
      const m = await loadProjectGlue(dir);
      const e64 = m.e64();
      const ef32 = m.ef32();
      const ef64 = m.ef64();
      const echar = m.echar();
      const ebytes = m.ebytes();
      assert.ok(e64 instanceof BigInt64Array && e64.length === 0, "the empty i64 view");
      assert.ok(ef32 instanceof Float32Array && ef32.length === 0, "the empty f32 view");
      assert.ok(ef64 instanceof Float64Array && ef64.length === 0, "the empty f64 view");
      assert.ok(echar instanceof Uint32Array && echar.length === 0, "the empty char view");
      assert.ok(ebytes instanceof Uint8Array && ebytes.length === 0, "the empty Bytes view");
      // An empty view is still a host-owned module object: the registry holds
      // every one until its release.
      assert.equal(m.liveObjects(), 5, "five empty views, five live objects");
      for (const v of [e64, ef32, ef64, echar, ebytes]) m.release(v);
      assert.equal(m.liveObjects(), 0, "one release each, exactly once");
    });
  });

  it("release ordering interleaves across kinds: reverse order, create-after-release, and a recreated view is a fresh registry entry (hole: the registry's ordering law — every pinned flow released in creation order at the end; class c)", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      const a = m.ramp(2);
      const b = m.twain(1n, 2n);
      const c = m.smiley();
      assert.equal(m.liveObjects(), 3);
      // Out-of-creation-order release: the middle one first.
      m.release(b);
      assert.equal(m.liveObjects(), 2);
      // A view created after a release — the allocator may reuse the freed
      // block, so the new object must be its own registry entry, never a
      // resurrection of the released one.
      const d = m.ramp(3);
      assert.deepEqual([...d], [0, 1, 2]);
      assert.equal(m.liveObjects(), 3);
      m.release(a);
      m.release(d);
      m.release(c);
      assert.equal(m.liveObjects(), 0);
      // The freed views stay refused (the exact refusal text is pinned by the
      // release-law test below) and a fresh view still releases cleanly.
      assert.throws(() => m.release(a), TypeError);
      const e = m.ramp(1);
      assert.equal(m.liveObjects(), 1);
      m.release(e);
      assert.throws(() => m.release(e), TypeError, "a double release after recreation is still refused");
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("release() reads its nearest non-view neighbors by the registry, not the class (hole: the ArrayBuffer.isView widening's boundary — a DataView passes isView, a sibling instance's view carries the same class, null passes neither; class b)", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      // A DataView IS an ArrayBufferView but not a typed array: it passes the
      // isView gate and lands on the registry-miss refusal.
      assert.throws(() => m.release(new DataView(new ArrayBuffer(8))), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out — a copy, or one already released, is refused",
        );
        return true;
      }, "a DataView rides the registry-miss message");
      // A view of the same class from a SECOND instance of the same module is
      // not this module's view: the registry is per-instance.
      const m2 = await loadProjectGlue(dir);
      const foreign = m2.ramp(2);
      assert.throws(() => m.release(foreign), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out — a copy, or one already released, is refused",
        );
        return true;
      }, "another instance's view is refused by the registry");
      m2.release(foreign);
      // null/undefined pass neither gate: the not-a-view message.
      assert.throws(() => m.release(null), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out (a typed array over module memory)",
        );
        return true;
      }, "null is not a view at all");
      // The refusals left both registries untouched.
      const v = m.ramp(1);
      assert.equal(m.liveObjects(), 1);
      m.release(v);
      assert.equal(m.liveObjects(), 0);
      assert.equal(m2.liveObjects(), 0);
    });
  });

  it("a view dies with a memory growth, views re-create over the grown memory, release works across it", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const m = await loadProjectGlue(dir);
      const held = m.ramp(4);
      assert.deepEqual([...held], [0, 1, 2, 3]);
      // A growth-causing call: a 2M-element parameter allocation grows
      // linear memory. The raw law: the growth detaches every ArrayBuffer
      // the old memory backed, so the held typed view reads byteLength 0.
      const big = new Int32Array(2_000_000);
      big[1_999_999] = 7;
      assert.equal(m.sum(big), 7);
      assert.equal(held.byteLength, 0, "the growth detached the held Int32Array view");
      // The glue's own caches re-wrapped (buffer identity AND byte length),
      // and a view handed out now is created over the memory current at
      // this call's end — never detached.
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

  it("release(view) is the same law the byte views ride: doubles, copies and non-views refused", async () => {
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
      assert.throws(() => m.release(new Uint32Array(4)), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out — a copy, or one already released, is refused",
        );
        return true;
      }, "a typed array this module never handed out is refused");
      assert.throws(() => m.release(42), (err) => {
        assert.ok(err instanceof TypeError);
        assert.equal(
          err.message,
          "release: parameter 'view' must be a live view this module handed out (a typed array over module memory)",
        );
        return true;
      }, "not a typed array at all");
      assert.equal(m.liveObjects(), 1, "the refused releases left the object live");
      m.release(sliceSource);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("the generated .d.ts spells the exact classes, the lifetime law and the module's release union", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, VIEW_TOML, VIEW_SOURCE);
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      // The type keeps the copy mode's identity (the exact class over the
      // payload region); the doc carries the lifetime law.
      assert.ok(dts.includes("ramp(n: number): Int32Array;"), "an Array[i32] view spells its exact class");
      assert.ok(dts.includes("twain(first: bigint | number, second: bigint | number): BigInt64Array;"));
      assert.ok(dts.includes("halve(xs: readonly number[] | Float32Array): Float32Array;"), "the parameter keeps the copy union, the plain arm readonly");
      assert.ok(dts.includes("square(xs: readonly number[] | Float64Array): Float64Array;"));
      assert.ok(dts.includes("smiley(): Uint32Array;"));
      assert.ok(dts.includes("echo(xs: readonly boolean[]): boolean[];"), "the unconfigured kind keeps the copy row, the plain arm readonly");
      assert.ok(dts.includes("sum(xs: readonly number[] | Int32Array): number;"), "a view-mode parameter spells the copy union, the plain arm readonly (the wrapper only reads it) — one copy in, nothing observable changes");
      assert.ok(dts.includes("valid until a call that may grow memory"), "the lifetime law in the docs");
      assert.ok(
        dts.includes("release(view: Int32Array | BigInt64Array | Float32Array | Float64Array | Uint32Array): void;"),
        "the release signature spells exactly the classes this module's views use",
      );
      const js = readFileSync(join(dir, "out.js"), "utf8");
      assert.ok(js.includes("new Int32Array(MEM.buffer, data, len)"), "the Array[i32] view shape");
      assert.ok(js.includes("new BigInt64Array(MEM.buffer, data, len)"), "the wide-slot view shape");
      assert.ok(js.includes("new Uint32Array(MEM.buffer, data, len)"), "the code-point view shape");
      // The view cache is the runtime's: the glue binds it once
      // per instance, and the growth law (identity AND byte length) is
      // pinned in the runtime package's own suite.
      assert.ok(js.includes("const V = makeViews(MEM);"), "the glue binds the runtime's view cache");
    });
  });

  it("byte and typed views in one module: one registry, the release union spells both", async () => {
    await inScratch(async (dir) => {
      const mixed = VIEW_SOURCE + "pub fn bytesRamp(n: i32) -> Bytes {\n  let mut b = Bytes.new();\n  let mut i = 0;\n  while i < n {\n    b.push(i as byte);\n    i += 1;\n  }\n  b\n}\n";
      const toml = VIEW_TOML + "bytesRamp = true\n";
      buildWebProject(dir, toml, mixed);
      const m = await loadProjectGlue(dir);
      const bytes = m.bytesRamp(3);
      const words = m.ramp(3);
      assert.ok(bytes instanceof Uint8Array && words instanceof Int32Array);
      assert.equal(bytes.buffer, words.buffer, "every view rides the module's one memory");
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      assert.ok(
        dts.includes("release(view: Uint8Array | Int32Array | BigInt64Array | Float32Array | Float64Array | Uint32Array): void;"),
        "the union covers both families in the canonical order",
      );
      m.release(bytes);
      m.release(words);
      assert.equal(m.liveObjects(), 0, "one registry frees both kinds");
    });
  });

  it("one export carrying BOTH a view-configured param and a copy param of the same kind keeps the copy union on both (hole: the arg-view configuration's d.ts law — arg views are validated, parameters always copy, and no suite pinned the two-same-kind signature; class a)", async () => {
    await inScratch(async (dir) => {
      const source = [
        "fn main() -> i32 { 0 }",
        "pub fn pair(xs: Array[i32], ys: Array[i32]) -> i32 { xs.len() + ys.len() }",
        "",
      ].join("\n");
      const toml = [
        "[package]",
        'name = "unions"',
        'version = "0.1.0"',
        "",
        "[web.views]",
        "[web.views.pair]",
        "arg0 = true",
        "",
      ].join("\n");
      buildWebProject(dir, toml, source);
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      // A view-mode parameter spells the copy union like its copy sibling:
      // one copy in, nothing observable changes — so both same-kind
      // parameters keep the copy union with the plain arm readonly.
      assert.ok(
        dts.includes("pair(xs: readonly number[] | Int32Array, ys: readonly number[] | Int32Array): number;"),
        "both same-kind parameters keep the copy union",
      );
      // No view RESULT: no release machinery, even with an arg view configured.
      assert.ok(!dts.includes("release("), "no view result, no release machinery");
      // And the runtime is the plain copy path for both parameters.
      const m = await loadProjectGlue(dir);
      assert.equal(m.pair(new Int32Array([1, 2]), [3]), 3);
      assert.equal(m.liveObjects(), 0);
    });
  });
});

describe("web glue: a JS callback driving a rho sort (the extern direction)", () => {
  // The callback direction that crosses the boundary, end to end: rho's exported
  // sort calls a host-supplied JS comparator N times mid-call through a
  // scalar extern (scalars pass through the glue's import machinery
  // unwrapped, so the JS function is the comparator verbatim). The
  // opposite direction — a rho CLOSURE crossing out as something JS can
  // call — needs the fn-value boundary kind (spec/roadmap.md, stage 2)
  // and is not faked here.
  it("a JS comparator sorts a rho Array[i32], called once per comparison", async () => {
    await inScratch(async (dir) => {
      const source = [
        'extern "host" fn compare(a: i32, b: i32) -> i32;',
        "",
        "pub fn sortWith(xs: Array[i32]) -> Array[i32] {",
        "  let mut a: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < xs.len() {",
        "    a.push(xs.get(i));",
        "    i += 1;",
        "  }",
        "  let mut j = 1;",
        "  while j < a.len() {",
        "    let key = a.get(j);",
        "    let mut k = j;",
        "    while k > 0 && compare(a.get(k - 1), key) > 0 {",
        "      a.set(k, a.get(k - 1));",
        "      k -= 1;",
        "    }",
        "    a.set(k, key);",
        "    j += 1;",
        "  }",
        "  a",
        "}",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
      assert.equal(build.status, 0, `build failed: ${build.stderr}`);
      const glue = await import(pathToFileURL(join(dir, "mod.js")).href);
      let calls = 0;
      const app = await glue.loadMod(readFileSync(join(dir, "mod.wasm")), {
        imports: {
          host: {
            compare: (a, b) => {
              calls += 1;
              return a - b;
            },
          },
        },
      });
      const sorted = app.sortWith([5, 3, 8, 1, 9, 2, 7]);
      assert.ok(sorted instanceof Int32Array);
      assert.deepEqual([...sorted], [1, 2, 3, 5, 7, 8, 9]);
      // A descending comparator flips the order: the same module, a
      // different JS behavior, the comparator in charge of the sort.
      const appDesc = await glue.loadMod(readFileSync(join(dir, "mod.wasm")), {
        imports: { host: { compare: (a, b) => b - a } },
      });
      assert.deepEqual([...appDesc.sortWith([5, 3, 8])], [8, 5, 3]);
      // The comparator really was called once per comparison, mid-call.
      assert.ok(calls > 3, `the JS comparator ran ${calls} times`);
      // The d.ts declares the extern surface the module imports.
      assert.match(readFileSync(join(dir, "mod.d.ts"), "utf8"), /"compare"\(a: number, b: number\): number;/);
      assert.equal(app.liveObjects(), 0);
      assert.equal(appDesc.liveObjects(), 0);
    });
  });
});

describe("web glue: the window path ([web.views] table keys transfer live views)", () => {
  // The kernels the window law needs: an in-place kernel that RETURNS its
  // parameter (the region survives the call and comes back as the result
  // view — the steady-state loop), a consuming kernel (the parameter's
  // region dies with the call), and a two-parameter kernel (the same view
  // at two configured positions).
  const SOURCE = [
    "pub fn make(n: i32) -> Array[i32] {",
    "  let mut a: Array[i32] = Array.new();",
    "  let mut i = 0;",
    "  while i < n {",
    "    a.push(i + 1);",
    "    i += 1;",
    "  }",
    "  a",
    "}",
    "pub fn dblInPlace(mut xs: Array[i32]) -> Array[i32] {",
    "  let n = xs.len();",
    "  let mut i = 0;",
    "  while i < n {",
    "    xs.set(i, xs.get(i) * 2);",
    "    i += 1;",
    "  }",
    "  xs",
    "}",
    "pub fn consume(xs: Array[i32]) -> i32 {",
    "  let mut t = 0;",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    t += xs.get(i);",
    "    i += 1;",
    "  }",
    "  t",
    "}",
    "pub fn pairSum(a: Array[i32], b: Array[i32]) -> Array[i32] {",
    "  let n = a.len();",
    "  let mut out: Array[i32] = Array.new();",
    "  let mut i = 0;",
    "  while i < n {",
    "    out.push(a.get(i) + b.get(i));",
    "    i += 1;",
    "  }",
    "  out",
    "}",
    "pub fn takeBytes(bs: Bytes) -> i32 { bs.len() }",
    "pub fn byteSum(xs: Array[byte]) -> i32 {",
    "  let mut t = 0;",
    "  let mut i = 0;",
    "  while i < xs.len() {",
    "    t += xs.get(i) as i32;",
    "    i += 1;",
    "  }",
    "  t",
    "}",
    "pub fn makeBytes() -> Bytes {",
    "  let mut b = Bytes.new();",
    "  b.push(1 as byte);",
    "  b.push(2 as byte);",
    "  b.push(3 as byte);",
    "  b",
    "}",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");

  // The table form names the window positions explicitly; `ramp`'s blanket
  // `true` is the contrast row (its parameters keep the copy law).
  const TOML = [
    "[package]",
    'name = "windows"',
    'version = "0.1.0"',
    "",
    "[web.views]",
    "make = true",
    "dblInPlace = { arg0 = true, result = true }",
    "consume = { arg0 = true }",
    "pairSum = { arg0 = true, arg1 = true, result = true }",
    "takeBytes = { arg0 = true }",
    "byteSum = { arg0 = true }",
    "makeBytes = true",
    "",
  ].join("\n");

  it("a window transfers: the in-place kernel reads the module-side region with no copy, and the region comes back as the result view", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      // The window is born a view: make's result view over module memory.
      const v0 = m.make(3); // [1, 2, 3]
      assert.ok(v0 instanceof Int32Array);
      // The steady-state round: the view passes as the window (no copy in),
      // the kernel doubles it in place, and the same region comes back as
      // the answer's view. Live objects hold at one across rounds — no
      // allocation rides the loop, which is the zero-copy proof.
      let v = v0;
      for (let round = 0; round < 3; round++) {
        const next = m.dblInPlace(v);
        assert.ok(next instanceof Int32Array, "the answer is a view again");
        assert.equal(m.liveObjects(), 1, "one region alive across the loop");
        v = next;
      }
      assert.deepEqual([...v], [8, 16, 24], "1,2,3 doubled three times");
      m.release(v);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("the transferred wrapper dies as a view: release on it refuses by name, the values ride the new wrapper", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      const v0 = m.make(2); // [1, 2]
      const v1 = m.dblInPlace(v0); // [2, 4] — v0 transferred here
      assert.deepEqual([...v1], [2, 4]);
      assert.throws(
        () => m.release(v0),
        /a live view this module handed out — a copy, or one already released, is refused/,
        "the transferred wrapper is out of the registry: the second release refuses",
      );
      assert.equal(m.release(v1), undefined);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a consuming kernel makes the window a one-call window: the region dies with the call, the registry answers the refusal", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      const v = m.make(3); // [1, 2, 3]
      assert.equal(m.consume(v), 6, "the kernel read the window's bytes");
      assert.equal(m.liveObjects(), 0, "the consumed parameter is gone — no leak");
      assert.throws(
        () => m.release(v),
        /a live view this module handed out — a copy, or one already released, is refused/,
        "the consumed window is out of the registry",
      );
    });
  });

  it("the same view at two configured positions transfers at the first and copies at the second", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      const v = m.make(2); // [1, 2]
      const out = m.pairSum(v, v); // elementwise a+b — [2, 4]
      assert.deepEqual([...out], [2, 4], "both positions read the same bytes");
      // arg0 transferred (the region died with the call — pairSum's result
      // is a fresh array), arg1 copied in before it: no leak, no double
      // release, and the old wrapper is out of the registry either way.
      assert.equal(m.liveObjects(), 1, "only the result's region stays alive");
      assert.throws(() => m.release(v), /a live view this module handed out/);
      m.release(out);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a kind-mismatched view copies: a Bytes view at an Array[byte] window parameter leaves the view alive", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      // A Bytes-kind view (byteSum's parameter is Array[byte]): the kinds
      // differ, so the argument takes the one-copy-in default and the view
      // SURVIVES the call — release still answers for it.
      const b = m.makeBytes(); // a Bytes-kind view over module memory
      assert.ok(b instanceof Uint8Array);
      assert.equal(m.byteSum(b), 6, "the copy carried the bytes");
      assert.equal(m.liveObjects(), 1, "the view survived; the copy died with the call");
      m.release(b);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a foreign instance's view and a plain host array keep the copy law at a window parameter", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const bytes = readFileSync(join(dir, "out.wasm"));
      const glue = await import(pathToFileURL(join(dir, "out.js")));
      const a = await glue.loadOut(bytes);
      const b = await glue.loadOut(bytes);
      // A plain host array at a window parameter: copied in, the host's
      // array untouched, nothing registered — the default law unchanged.
      const host = new Int32Array([5, 6, 7]);
      assert.equal(a.consume(host), 18);
      assert.deepEqual([...host], [5, 6, 7], "the host array is untouched");
      assert.equal(a.liveObjects(), 0);
      // Instance B's view passed to instance A: A's registry does not hold
      // it, so the argument copies — B's view survives A's call whole.
      const bv = b.make(3);
      assert.equal(a.consume(bv), 6);
      assert.equal(b.liveObjects(), 1, "B's view is untouched by A's call");
      b.release(bv);
      assert.equal(b.liveObjects(), 0);
    });
  });

  it("the blanket true form keeps the copy law at parameters: a live view passed to a true-configured export copies", async () => {
    await inScratch(async (dir) => {
      const toml = TOML.replace(
        "dblInPlace = { arg0 = true, result = true }",
        "dblInPlace = true",
      );
      buildWebProject(dir, toml, SOURCE);
      const m = await loadProjectGlue(dir);
      const v = m.make(2); // [1, 2]
      const out = m.dblInPlace(v);
      assert.deepEqual([...out], [2, 4], "the kernel doubled a COPY");
      assert.equal(m.liveObjects(), 2, "the copy's region AND the view's region both alive");
      assert.deepEqual([...v], [1, 2], "the view's own region untouched");
      m.release(v);
      m.release(out);
      assert.equal(m.liveObjects(), 0);
    });
  });
});
