// The kernels/shared unit's embedder legs: the host door (spanView) at
// the raw exports boundary — the probe's host-view shape through the
// published surface. The harness plays the embedder in-process: it
// creates the ONE shared WebAssembly.Memory from the module's import
// limits, instantiates tests/threads/shared/hostview.rho against it, runs
// main (the LCG fill, the y = x*2 kernel, the printed checksum), then
//
// 1. calls the spanView export with the printed span's flat words and
//    holds the answer to the span's base (the live door),
// 2. cuts a Float32Array over the SharedArrayBuffer AT the answered
//    address and verifies EVERY cell of x (the fill's exact values) and
//    y (the kernel's) against a JavaScript replica of the same
//    association — no wasm-side copy, no host-side copy: the view's
//    bytes ARE the bytes the program wrote — and holds the printed
//    checksum to the replica's,
// 3. writes y[7] through its typed array and calls the hostCell export,
//    which answers the cell from the wasm side: the host write landed in
//    the bytes the program reads (the host-write rule at the boundary),
// 4. calls the restage export, which resets the arena, hands the first
//    bytes out again, and answers the OLD span's spanView: 0 — the stale
//    refusal at the raw word boundary,
// 5. re-checks the fresh arena's own state through a second spanView
//    call built from the NEW occupant's generation: the live door again,
//    on the same bytes, under the new hand-out.
//
// Two further laws ride the same file as plain compile pins: the
// threads-off build compiles a shared.rho import to nothing (the dropped
// unit costs zero bytes of module), and the run leaks nothing (the CLI's
// own leak check holds the CLI legs; this one reads __rho_live_objects
// after main).
//
// The flat wire (`[abi] canonical = "flat"` in the proofs' manifest) is
// what lets the span cross as its four scalar words — the raw exports
// call's own spelling, and the generated glue's plain-object argument.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { compileProject, instantiateRho, readSharedMemoryImport } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";

ensureStdInstall(["std", "kernels"]);

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const proof = join(rootDir, "tests", "threads", "shared", "hostview.rho");

const N = 256;
const REGION_BYTES = 16384;
const ARENA_BASE = 64;

/** The fill's exact association: LCG i32 wrap, the u*scale-half chain
 * rounded f32 at each step (Math.fround), the same stream the program's
 * fill runs. */
function replicaFill() {
  const fr = Math.fround;
  const scale = fr(fr(1.0) / 8388608.0);
  const half = fr(fr(1.0) / 2.0);
  const xs = new Float32Array(N);
  let state = 123456789 | 0;
  for (let i = 0; i < N; i++) {
    state = (state * 1664525 + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    xs[i] = fr(fr(fr(fr(u) * scale) - half));
  }
  return xs;
}

function replicaKernel() {
  const fr = Math.fround;
  const x = replicaFill();
  const y = new Float32Array(N);
  for (let i = 0; i < N; i++) y[i] = fr(fr(x[i] * 2.0));
  const bits = new Int32Array(y.buffer);
  let acc = 0n;
  for (let i = 0; i < N; i++) acc = BigInt.asIntN(64, acc + BigInt(bits[i] >>> 0));
  return { x, y, checksum: acc };
}

/** Compile the door's program and instantiate it against ONE shared
 * memory (the embedder's shape), running main and collecting stdout. */
async function bootDoor() {
  const source = readFileSync(proof, "utf8");
  const compiled = compileProject(source, {
    path: proof,
    resolve: diskResolver(),
    scopes: [{ dir: join(rootDir, "tests", "threads", "shared"), dependencies: repoDependencyTable() }],
    build: { features: ["threads"], canonical: "flat", sharedRegionBytes: REGION_BYTES },
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  const limits = readSharedMemoryImport(compiled.result.wasm);
  assert.ok(limits !== undefined, "the threads build imports its shared memory");
  const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
  const printed = [];
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => printed.push(t), null, { memory });
  const ret = instance.exports.main();
  assert.equal(ret, 0, "main answers 0");
  // The print collector concatenates the runs' text; the words are
  // parsed off the flat text by their own tags.
  const text = printed.join("");
  const tag = (name) => {
    const m = new RegExp(`${name} (-?\\d+) (-?\\d+) (-?\\d+) (-?\\d+)`).exec(text);
    return m === null ? undefined : { base: Number(m[1]), byteLen: Number(m[2]), generation: Number(m[3]), arena: Number(m[4]) };
  };
  const words = { xspan: tag("xspan"), yspan: tag("yspan") };
  const c = /hostview (-?\d+)/.exec(text);
  if (c !== null) words.checksum = BigInt(c[1]);
  assert.ok(words.xspan !== undefined && words.yspan !== undefined && words.checksum !== undefined, `stdout: ${text}`);
  return { instance, memory, words, printed };
}

describe("kernels/shared: the host door at the raw exports boundary", () => {
  it("spanView answers a live span's base and the typed array over it holds every cell", async () => {
    const { instance, memory, words } = await bootDoor();
    const spanView = instance.exports.spanView;
    assert.equal(spanView.length, 4, "the door's flat arity: base, byteLen, generation, arena");
    const xb = spanView(words.xspan.base, words.xspan.byteLen, words.xspan.generation, words.xspan.arena);
    const yb = spanView(words.yspan.base, words.yspan.byteLen, words.yspan.generation, words.yspan.arena);
    assert.equal(xb, words.xspan.base, "the live x span answers its base");
    assert.equal(yb, words.yspan.base, "the live y span answers its base");

    const xv = new Float32Array(memory.buffer, xb, N);
    const yv = new Float32Array(memory.buffer, yb, N);
    const want = replicaKernel();
    let xBad = -1;
    let yBad = -1;
    for (let i = 0; i < N; i++) {
      if (xv[i] !== want.x[i] && xBad < 0) xBad = i;
      if (yv[i] !== want.y[i] && yBad < 0) yBad = i;
    }
    assert.equal(xBad, -1, `the host view of x holds the fill's exact values (first mismatch ${xBad})`);
    assert.equal(yBad, -1, `the host view of y holds the kernel's exact answers (first mismatch ${yBad})`);

    const bits = new Int32Array(memory.buffer, yb, N);
    let acc = 0n;
    for (let i = 0; i < N; i++) acc = BigInt.asIntN(64, acc + BigInt(bits[i] >>> 0));
    assert.equal(acc, want.checksum, "the wasm checksum matches the replica's");
    assert.equal(acc, words.checksum, "and the printed line's");
  });

  it("a host write through the typed array is what the wasm side reads", async () => {
    const { instance, memory, words } = await bootDoor();
    const spanView = instance.exports.spanView;
    const yb = spanView(words.yspan.base, words.yspan.byteLen, words.yspan.generation, words.yspan.arena);
    const yv = new Float32Array(memory.buffer, yb, N);
    // THE HOST'S WRITE RULE at the boundary: the host writes the span
    // (no worker runs on it — this leg is single-instance), then the
    // wasm side reads exactly those bytes through its own span.
    yv[7] = 123.456;
    const got = instance.exports.hostCell(words.yspan.base, words.yspan.byteLen, words.yspan.generation, words.yspan.arena);
    assert.equal(got, Math.fround(123.456), "hostCell answers the cell the host wrote (the f32 view of the literal)");
  });

  it("a span the arena handed out again answers 0 through the door", async () => {
    const { instance, words, printed } = await bootDoor();
    // restage resets the arena, hands the first bytes out again, prints
    // the OLD span's door answer, and returns the fresh occupant's
    // generation — the counter only climbed (the region's lifetime
    // count, never reusing a value).
    const freshGen = instance.exports.restage(words.xspan.base, words.xspan.byteLen, words.xspan.generation, words.xspan.arena);
    assert.ok(typeof freshGen === "number" && freshGen > words.yspan.generation, `the counter climbed past ${words.yspan.generation}: ${freshGen}`);
    assert.ok(/stale 0/.test(printed.join("")), `the stale span's door answered 0: ${printed.join("")}`);
    // The fresh occupant's own words: the live door answers its base —
    // same bytes, new hand-out, the reuse law's both faces.
    const fresh = instance.exports.spanView(words.xspan.base, 16, freshGen, words.xspan.arena);
    assert.equal(fresh, words.xspan.base, "the new occupant's span is live under its new generation");
    // And the old words stay stale: the counter moved past them.
    const still = instance.exports.spanView(words.xspan.base, words.xspan.byteLen, words.xspan.generation, words.xspan.arena);
    assert.equal(still, 0, "the old span's words never read live again");
  });

  it("the shared span's scalar family and lane windows round-trip every width in-process", async () => {
    // The widths proof (tests/threads/shared/widths.rho) also runs through
    // tools/threads.test.mjs's CLI leg, which is load-gated and skips under
    // saturation; this leg compiles and runs the same proof in-process, so
    // the fast suite pins the full scalar family's values whether or not the
    // threads-tier legs execute. The proof is pool-free: one instance over
    // one shared memory, no worker pool.
    const widthsProof = join(rootDir, "tests", "threads", "shared", "widths.rho");
    const source = readFileSync(widthsProof, "utf8");
    const compiled = compileProject(source, {
      path: widthsProof,
      resolve: diskResolver(),
      scopes: [{ dir: join(rootDir, "tests", "threads", "shared"), dependencies: repoDependencyTable() }],
      build: { features: ["threads", "simd"], canonical: "flat", sharedRegionBytes: 16384 },
    });
    assert.equal(
      compiled.result.ok,
      true,
      `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    const limits = readSharedMemoryImport(compiled.result.wasm);
    assert.ok(limits !== undefined, "the widths proof's threads build imports its shared memory");
    const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
    let stdout = "";
    const instance = await instantiateRho(
      compiled.result.wasm.slice(),
      (text, fd) => {
        if (fd === 1) stdout += text;
      },
      null,
      { memory },
    );
    const ret = instance.exports.main();
    assert.equal(ret, 0, `widths proof failed: ${stdout}`);
    assert.ok(stdout.includes("widths=ok"), `widths proof stdout: ${stdout}`);
    assert.equal(instance.exports.__rho_live_objects(), 0, "__rho_live_objects() after the widths proof");
  });

  it("the run leaks nothing and the threads-off build imports the unit to nothing", async () => {
    // The leak law over the door's own run: main's span values drop at
    // return and __rho_live_objects answers 0.
    const { instance } = await bootDoor();
    assert.equal(instance.exports.__rho_live_objects(), 0, "__rho_live_objects() after main");
    // The dropped-unit law: a threads-off build that imports the unit
    // keeps the baseline's bytes (the only delta is main's staged source
    // offset — the composite-position law every import line carries).
    const { compileProject } = await import("../packages/compiler/dist/src/index.js");
    const scopes = [{ dir: join(rootDir, "tests", "threads", "shared"), dependencies: repoDependencyTable() }];
    const one = (source, build) =>
      compileProject(source, { path: proof, resolve: diskResolver(), scopes, build }).result;
    const plain = one("fn main() -> i32 { 0 }");
    const withImport = one(`import "kernels/shared";\nfn main() -> i32 { 0 }`);
    assert.equal(withImport.ok, true, `the threads-off build imports the unit cleanly: ${withImport.diagnostics?.map((d) => d.message).join("; ")}`);
    assert.equal(withImport.wasm.length, plain.wasm.length, "the dropped unit costs zero bytes of module");
  });
});

describe("the raw-address plain-access family: values without the threads feature", () => {
  it("every width round-trips its bits and narrowing law through a default build", async () => {
    // The kernels/shared scalar family wraps the compiler's core/raw
    // primitive family (raw.load8..raw.loadF64, raw.store8..raw.storeF64,
    // raw.loadLane16/storeLane16). The shared wrappers are threads-gated, but
    // the primitives they lower to carry no feature gate: this default build
    // (no features spelled) pins their value behavior — the narrow stores
    // truncate and the narrow loads zero-extend, the word layouts are
    // little-endian, the float widths move their bits with no conversion,
    // and the lane window moves sixteen bytes — pool-free and independent of
    // the threads tier's proof legs.
    const source = [
      'import "core/raw";',
      "",
      "fn main() -> i32 {",
      "  let base = raw.memSize() * 65536 - 4096;",
      "  let mut bad = 0;",
      "  raw.store8(base, 0x1FF);",
      "  if raw.load8(base) != 255 { bad += 1; }",
      "  raw.store16(base + 2, 0x1FFFF);",
      "  if raw.load16(base + 2) != 65535 { bad += 1; }",
      "  raw.store32(base + 4, -1985229329);",
      "  if raw.load32(base + 4) != -1985229329 { bad += 1; }",
      "  if raw.load8(base + 4) != 239 { bad += 1; }",
      "  if raw.load8(base + 5) != 205 { bad += 1; }",
      "  if raw.load8(base + 6) != 171 { bad += 1; }",
      "  if raw.load8(base + 7) != 137 { bad += 1; }",
      "  raw.store64(base + 8, 1234567890123456789i64);",
      "  if raw.load64(base + 8) != 1234567890123456789 { bad += 1; }",
      "  raw.storeF32(base + 16, 2.5);",
      "  if raw.loadF32(base + 16) != 2.5 { bad += 1; }",
      "  if raw.load32(base + 16) != 1075838976 { bad += 1; }",
      "  raw.storeF64(base + 24, 7.125);",
      "  if raw.loadF64(base + 24) != 7.125 { bad += 1; }",
      "  let v = F32x4.splat(1.5);",
      "  raw.storeLane16(base + 32, v.bits());",
      "  let back = raw.loadLane16(base + 32).asF32x4();",
      "  if back.lane(0) != 1.5 || back.lane(3) != 1.5 { bad += 1; }",
      "  return bad;",
      "}",
      "",
    ].join("\n");
    const compiled = compileProject(source, { path: join(rootDir, "tools", "raw-values.rho") });
    assert.equal(
      compiled.result.ok,
      true,
      `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(readSharedMemoryImport(compiled.result.wasm), undefined, "the default build carries no shared memory");
    const stdout = [];
    const instance = await instantiateRho(compiled.result.wasm.slice(), (text) => stdout.push(text));
    assert.equal(instance.exports.main(), 0, `a value check failed: ${stdout.join("")}`);
    assert.equal(instance.exports.__rho_live_objects(), 0, "__rho_live_objects() after the raw-value proof");
  });
});
