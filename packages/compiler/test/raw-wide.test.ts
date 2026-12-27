import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The widened raw memory group's emit shapes, end to end: the plain
 * load/store family the shared-memory surface lowers to (the half word,
 * the float widths, the 16-byte lane window over a raw address), pinned
 * BOTH by bytes (the code-section census below counts each site's one
 * memarg shape inside a non-exported body, where no entry prologue store
 * can masquerade as a site) and by RUNS (each width round-trips through
 * the real pipeline and answers an exact value — the bits moved, no
 * conversion step beside the memory instruction).
 *
 * The scalar law under the pins: `raw.storeF32` is ONE `f32.store` at the
 * address — the bytes `f32.fromBits(raw.store32(...))` would have spelled
 * as two instructions land as one — and the same holds for every width of
 * the family. The lane window's memarg takes the natural 16-byte
 * alignment hint (log2 = 4), which a plain load never traps on: the hint
 * is the arena's aligned-hand-out law riding the instruction, not a check.
 */

function compileOk(source: string, features?: string[]): Uint8Array {
  const result = compile(source, features === undefined ? {} : { build: { features } });
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

async function runMain(source: string, features?: string[]): Promise<number> {
  const instance = await instantiateRho(compileOk(source, features).slice(), () => {});
  return Number((instance.exports["main"] as () => unknown)());
}

// ---- the census helpers (the same immediate discipline as wasm/scan.ts) --

function readU32(b: Uint8Array, at: number): [number, number] {
  let r = 0, s = 0, q = at;
  for (;;) {
    const x = b[q++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, q];
}

function codeBodies(wasm: Uint8Array): Uint8Array[] {
  const b = wasm;
  let p = 8; // past magic + version
  const bodies: Uint8Array[] = [];
  while (p < b.length) {
    const id = b[p++]!;
    const [size, after] = readU32(b, p);
    p = after;
    if (id === 10) {
      const [count, q0] = readU32(b, p);
      let q = q0;
      for (let i = 0; i < count; i++) {
        const [bsize, q1] = readU32(b, q);
        bodies.push(b.subarray(q1, q1 + bsize));
        q = q1 + bsize;
      }
    }
    p += size;
  }
  return bodies;
}

/**
 * The census body: the one body carrying a marker pattern no other body
 * has (the probe's own load16 / v128.load site — the export entries'
 * prologue stores live elsewhere and every other body is std glue), so
 * the counts below can never read another function's bytes.
 */
function bodyWith(wasm: Uint8Array, marker: number[]): Uint8Array {
  const bodies = codeBodies(wasm);
  const hits = bodies.filter((body) => countPattern(body, marker) > 0);
  assert.equal(hits.length, 1, `expected exactly one body carrying the marker, found ${hits.length}`);
  return hits[0]!;
}

function countPattern(body: Uint8Array, pattern: number[]): number {
  let count = 0;
  for (let i = 0; i + pattern.length <= body.length; i++) {
    let hit = true;
    for (let j = 0; j < pattern.length; j++) {
      if (body[i + j] !== pattern[j]!) {
        hit = false;
        break;
      }
    }
    if (hit) count += 1;
  }
  return count;
}

// ---------------------------------------------------------------- pins --

describe("the widened raw memory group (plain loads/stores, lane windows)", () => {
  const driver = [
    'import "core/raw";',
    "",
    // A NON-exported body: no entry prologue's trap-record store can
    // masquerade as one of the census's sites.
    "fn probe() -> i32 {",
    "  let base = raw.memSize() * 65536 - 4096;",
    "  raw.store8(base, 200);",
    "  raw.store16(base + 2, 4660);",
    "  raw.store32(base + 4, 123456789);",
    "  raw.store64(base + 8, 1234567890123456789);",
    "  raw.storeF32(base + 16, 2.5);",
    "  raw.storeF64(base + 24, 7.125);",
    "  let mut acc = 0;",
    "  if raw.load8(base) != 200 { acc += 1; }",
    "  if raw.load16(base + 2) != 4660 { acc += 1; }",
    "  if raw.load32(base + 4) != 123456789 { acc += 1; }",
    "  if raw.load64(base + 8) != 1234567890123456789 { acc += 1; }",
    "  if raw.loadF32(base + 16) != 2.5 { acc += 1; }",
    "  if raw.loadF64(base + 24) != 7.125 { acc += 1; }",
    "  acc",
    "}",
    "",
    "fn main() -> i32 {",
    "  probe()",
    "}",
    "",
  ].join("\n");

  it("every scalar width lowers to exactly one plain memory instruction at the site", () => {
    // The probe body is the one carrying the half-word load (nothing
    // else in the module loads a raw i16).
    const body = bodyWith(compileOk(driver), [0x2f, 0x01, 0x00]);
    // One site each, each memarg the width's own natural alignment:
    // (op, align, offset 0) — i32.load8_u/0, i32.load16_u/1, i32.load/2,
    // i64.load/3, f32.load/2, f64.load/3, and the store twins.
    const shapes: [string, number[]][] = [
      ["i32.load8_u", [0x2d, 0x00, 0x00]],
      ["i32.load16_u", [0x2f, 0x01, 0x00]],
      ["i32.load", [0x28, 0x02, 0x00]],
      ["i64.load", [0x29, 0x03, 0x00]],
      ["f32.load", [0x2a, 0x02, 0x00]],
      ["f64.load", [0x2b, 0x03, 0x00]],
      ["i32.store8", [0x3a, 0x00, 0x00]],
      ["i32.store16", [0x3b, 0x01, 0x00]],
      ["i32.store", [0x36, 0x02, 0x00]],
      ["i64.store", [0x37, 0x03, 0x00]],
      ["f32.store", [0x38, 0x02, 0x00]],
      ["f64.store", [0x39, 0x03, 0x00]],
    ];
    for (const [name, pattern] of shapes) {
      assert.equal(countPattern(body, pattern), 1, `${name}: exactly one site, one instruction`);
    }
  });

  it("every scalar width round-trips its bits through a run", async () => {
    assert.equal(await runMain(driver), 0, "every width's load answers the stored value");
  });

  const laneDriver = [
    'import "core/raw";',
    "",
    "fn probe() -> i32 {",
    "  let base = raw.memSize() * 65536 - 4096;",
    "  let v = F32x4.splat(1.5);",
    "  raw.storeLane16(base, v.bits());",
    "  let back = raw.loadLane16(base).asF32x4();",
    "  let s = back.lane(0) + back.lane(3);",
    "  (s * 10.0) as i32",
    "}",
    "",
    "fn main() -> i32 {",
    "  probe() - 30",
    "}",
    "",
  ].join("\n");

  it("the lane window is one v128 load and one v128 store, the 16-byte alignment hint taken", () => {
    const body = bodyWith(compileOk(laneDriver, ["simd"]), [0xfd, 0x00, 0x04, 0x00]);
    assert.equal(countPattern(body, [0xfd, 0x00, 0x04, 0x00]), 1, "v128.load align=4 offset=0, once");
    assert.equal(countPattern(body, [0xfd, 0x0b, 0x04, 0x00]), 1, "v128.store align=4 offset=0, once");
  });

  it("the lane window round-trips its lanes through a run", async () => {
    assert.equal(await runMain(laneDriver, ["simd"]), 0, "the loaded lanes answer the stored ones");
  });

  it("the lane window names are cfg(simd) surface: the off build refuses the spelling", () => {
    // The DEFAULT build carries simd (DEFAULT_FEATURES) — the off build
    // spells its features list empty, the gate's own contract.
    const off = compile(laneDriver, { build: { features: [] } });
    assert.equal(off.ok, false, "the simd-off build refuses the window spelling");
    assert.ok(
      off.diagnostics.some((d) => d.code === "E0300"),
      `the refusal names the feature gate, got: ${JSON.stringify(off.diagnostics.map((d) => d.code))}`,
    );
  });

  it("an f32 site is ONE instruction where the bits-bridge pair would be two", () => {
    // The whole point of the float widths: `raw.storeF32(addr, v)` is one
    // f32.store; the pre-family spelling `raw.store32(addr, v.toBits())`
    // is the reinterpret plus the word store. The census above pins the
    // one-instruction shape; this pin keeps the ECONOMY named in the
    // record's own terms — the float driver's body carries NO
    // reinterpret instruction beside its f32 sites.
    const body = bodyWith(compileOk(driver), [0x2f, 0x01, 0x00]);
    assert.equal(countPattern(body, [0xa7]), 0, "no i32.reinterpret.f32 beside the raw f32 sites");
    assert.equal(countPattern(body, [0xaf]), 0, "no i64.reinterpret.f64 beside the raw f64 sites");
  });
});
