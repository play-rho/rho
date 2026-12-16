/**
 * Black-box tests of `rho build --web` over the typed scalar-array boundary
 * cells (todo.md 2.1, collections by copy): `Array[i32]`, `Array[i64]`,
 * `Array[f32]`, `Array[f64]`, `Array[bool]` and `Array[char]` as parameters
 * and results. A parameter takes the plain JS array or the exact typed-array
 * class (its elements validated before anything allocates — a wrong element
 * is a `TypeError` naming the parameter AND the element index); a result
 * comes back as a fresh JS-owned typed array (`boolean[]` for bool — JS has
 * no boolean typed array), never a view over module memory. The same cells
 * cross nested inside composites (a struct field), and the leak law holds:
 * the module owns a parameter object from the call on, a result object is
 * the host's until the glue's one `rho_abi_free`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-web-arrays-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
  "  let a: Array[i32] = Array.new();",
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
  "  let out: Array[i64] = Array.new();",
  "  out.push(first);",
  "  out.push(second);",
  "  out",
  "}",
  "pub fn halve(xs: Array[f32]) -> Array[f32] {",
  "  let a: Array[f32] = Array.new();",
  "  let mut i = 0;",
  "  while i < xs.len() {",
  "    a.push(xs.get(i) / 2.0);",
  "    i += 1;",
  "  }",
  "  a",
  "}",
  "pub fn square(xs: Array[f64]) -> Array[f64] {",
  "  let a: Array[f64] = Array.new();",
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
  '  let a: Array[char] = Array.new();',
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

  it("Array[i64] crosses bigint-exact both ways, including past 2^53", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, ARRAYS_SOURCE);
      const big = 2n ** 62n;
      assert.equal(app.total([1n, -2n, big]), big - 1n);
      const out = app.total(new BigInt64Array([5n, 6n, 7n]));
      assert.equal(out, 18n);
      const twain = app.twain(5n, big);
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
      assert.match(dts, /sum\(xs: number\[\] \| Int32Array\): number;/);
      assert.match(dts, /ramp\(n: number\): Int32Array;/);
      assert.match(dts, /total\(xs: bigint\[\] \| BigInt64Array\): bigint;/);
      assert.match(dts, /twain\(first: bigint, second: bigint\): BigInt64Array;/);
      assert.match(dts, /halve\(xs: number\[\] \| Float32Array\): Float32Array;/);
      assert.match(dts, /square\(xs: number\[\] \| Float64Array\): Float64Array;/);
      assert.match(dts, /flags\(xs: boolean\[\]\): number;/);
      assert.match(dts, /echo\(xs: boolean\[\]\): boolean\[\];/);
      assert.match(dts, /codePoints\(cs: number\[\] \| Uint32Array\): number;/);
      assert.match(dts, /smiley\(\): Uint32Array;/);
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
        "struct Store {",
        "  words: Array[i32],",
        "  bigs: Array[i64],",
        "  shorts: Array[f32],",
        "  doubles: Array[f64],",
        "  bits: Array[bool],",
        "  points: Array[char]",
        "}",
        "fn main() -> i32 { 0 }",
        "pub fn mkStore() -> Store {",
        "  let s = Store {",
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
      // A nested wrong element is named with its path into the object, per
      // kind law: the element scalar each plain array walks, the exact class
      // the typed arrays ride.
      assert.throws(() => app.weigh({ words: [1.5], bigs: [], shorts: [], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.words\[0\]' must be an i32/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [1n, 2n ** 63n], shorts: [], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.bigs\[1\]' must be an i64/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [], shorts: ["x"], doubles: [], bits: [], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.shorts\[0\]' must be a number/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [], shorts: [], doubles: [], bits: [1], points: [] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.bits\[0\]' must be a boolean/.test(e.message));
      assert.throws(() => app.weigh({ words: [], bigs: [], shorts: [], doubles: [], bits: [], points: [new Float64Array([1])] }), (e) =>
        e instanceof TypeError && /weigh: parameter 's\.points\[0\]' must be a char/.test(e.message));
      // The d.ts spells every field through the same union.
      assert.match(dts, /words: number\[\] \| Int32Array;/);
      assert.match(dts, /bigs: bigint\[\] \| BigInt64Array;/);
      assert.match(dts, /shorts: number\[\] \| Float32Array;/);
      assert.match(dts, /doubles: number\[\] \| Float64Array;/);
      assert.match(dts, /bits: boolean\[\];/);
      assert.match(dts, /points: number\[\] \| Uint32Array;/);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("a heap-element array stays outside the boundary set", async () => {
    await inScratch(async (dir) => {
      const source = "fn main() -> i32 { 0 }\npub fn joinAll(parts: Array[string]) -> i32 { parts.len() }\n";
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 1, "Array[string] is refused");
      assert.match(
        `${build.stdout}${build.stderr}`,
        /takes a 'Array\[string\]' parameter.*exported parameters support/,
        "the refusal names the type and the supported set",
      );
    });
  });

  it("externs keep the flat set: a typed-array extern is refused by name", async () => {
    await inScratch(async (dir) => {
      const source = [
        'extern "host" fn blend(a: Array[i32]) -> i32;',
        "pub fn useIt(v: i32) -> i32 { v }",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 1, "the extern is refused");
      assert.match(
        `${build.stdout}${build.stderr}`,
        /extern 'blend' takes a 'Array\[i32\]' parameter.*typed scalar arrays are export-side only/,
        "the refusal names the parameter and the export-side law",
      );
    });
  });

  it("the per-export view and char configurations refuse array values", async () => {
    await inScratch(async (dir) => {
      const { generateGlue } = await import("@play-rho/cli/glue");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, ARRAYS_SOURCE);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 0, build.stderr);
      const wasm = readFileSync(join(dir, "mod.wasm"));
      assert.throws(
        () => generateGlue(wasm, [], { views: { sum: { arg0: true } } }),
        (e) => /web\.views\.sum\.arg0: parameter 0 is not a Bytes\/Array\[byte\] value/.test(e.message),
        "view mode names the byte kinds only",
      );
      assert.throws(
        () => generateGlue(wasm, [], { chars: { codePoints: "string" } }),
        (e) => /web\.chars\.codePoints: the export has no char parameter or result to map/.test(e.message),
        "the char mapping is a top-level scalar configuration",
      );
    });
  });
});

describe("web glue: a JS callback driving a rho sort (the extern direction)", () => {
  // The callback direction that crosses TODAY, end to end: rho's exported
  // sort calls a host-supplied JS comparator N times mid-call through a
  // scalar extern (scalars pass through the glue's import machinery
  // unwrapped, so the JS function is the comparator verbatim). The
  // opposite direction — a rho CLOSURE crossing out as something JS can
  // call — needs the fn-value handle row and is registered in todo.md,
  // not faked here.
  it("a JS comparator sorts a rho Array[i32], called once per comparison", async () => {
    await inScratch(async (dir) => {
      const source = [
        'extern "host" fn compare(a: i32, b: i32) -> i32;',
        "",
        "pub fn sortWith(xs: Array[i32]) -> Array[i32] {",
        "  let a: Array[i32] = Array.new();",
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
