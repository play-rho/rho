import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, EnumDef, instantiateRho } from "../src/index.js";

/**
 * The enum tag-packing audit's probe net. The packing law:
 * an enum's variant rides the type-tag word's high half — the +8 word reads
 * `typeId | (variant << 16)` — and payload slots pack from +12 (an 8-byte
 * payload keeps its 8-alignment at +16; see ENUM_VARIANT_SHIFT, types.ts).
 * Every probe here drives a consumer the landing's own tests did not pin:
 * the wide map-get bodies (rho_map_get8/8f), a heap-value map over enum
 * wrappers, weak handles over payload-carrying enums (the weak retire walks
 * the masked tag for its size class), `?`-chains over wide payloads,
 * variant tags past the byte boundary, and the now-real 16-bit type-id
 * budget (at-edge mint plus the loud throw past it).
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number | bigint>(source: string): Promise<{
  value: T;
  liveObjects: number;
}> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => T;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

describe("enum tag packing: the audit's consumer probes", () => {
  it("mixed-order payload slots follow the packed alignment law and read back exactly", async () => {
    // (byte, i64, byte) packs the wide slot between two narrow ones; (i64,
    // byte) pushes the byte past the wide slot. Both orders must lay out by
    // the shared rule and match back the exact values — a consumer that
    // still assumed the old +16-payload-after-tag layout reads garbage here.
    const res = compile(`
      enum Lo { A(byte, i64, byte), B(i64, byte) }
      fn main() -> i64 { 0 }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const lo = res.ir!.enums.find((e: EnumDef) => e.name === "Lo")!;
    assert.deepEqual(
      lo.variants[0]!.slots.map((s) => [s.offset, s.size]),
      [[12, 4], [16, 8], [24, 4]],
      "A(byte, i64, byte): narrow, wide, narrow",
    );
    assert.deepEqual(
      lo.variants[1]!.slots.map((s) => [s.offset, s.size]),
      [[16, 8], [24, 4]],
      "B(i64, byte): the wide slot pushes the byte to +24",
    );
    assert.equal(lo.size, 32);
    const { value, liveObjects } = await runMain(`
      enum Lo { A(byte, i64, byte), B(i64, byte) }
      fn main() -> i64 {
        let a = Lo.A(7, 1_000_000_003i64, 9);
        let b = Lo.B(-2_000_000_005i64, 4);
        let mut acc = 0i64;
        match a { Lo.A(x, y, z) => { acc += (x as i64) * 1000000 + y * 10 + (z as i64); } _ => { acc += 1; } }
        match b { Lo.B(y, x) => { acc += y * 100 + (x as i64); } _ => { acc += 1; } }
        acc
      }
    `);
    // A: 7*1e6 + 1000000030 + 9 = 1007000039; B: -200000000500 + 4.
    assert.equal(value, -189993000457n);
    assert.equal(liveObjects, 0);
  });

  it("the wide map-get bodies build Option[i64]/Option[f64] at +16: Some exact, None packed", async () => {
    // rho_map_get8/8f store a found wide value through the Option's 8-aligned
    // slot at +16 and leave the None packing in the tag word otherwise. A
    // body that still stored at +12 (or read the tag unpacked) hands back a
    // mangled Some or a Some where None belongs.
    const { value, liveObjects } = await runMain(`
      fn main() -> i64 {
        let mut m: Map[string, i64] = Map.new();
        m.set("a", 5_000_000_000i64);
        m.set("b", -7i64);
        let mut acc = match m.get("a") { Some(v) => v, None => -1i64 };
        acc += match m.get("b") { Some(v) => v, None => -1i64 } * 10;
        acc += match m.get("zzz") { Some(v) => v, None => -1i64 } * 100;
        acc
      }
    `);
    assert.equal(value, 4999999830n);
    assert.equal(liveObjects, 0);
    const { value: f, liveObjects: flive } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, f64] = Map.new();
        m.set("x", 2.5);
        m.set("y", -0.125);
        let mut acc = match m.get("x") { Some(v) => v, None => -1.0 };
        acc += match m.get("y") { Some(v) => v, None => -1.0 } * 10.0;
        acc += match m.get("q") { Some(v) => v, None => -1.0 } * 100.0;
        (acc * 1000.0) as i32
      }
    `);
    // 2.5 + (-1.25) + (-100.0) = -98.75.
    assert.equal(f, -98750);
    assert.equal(flive, 0);
  });

  it("an Option in a Map's value slot: the heap-value drop walk releases every wrapper", async () => {
    // Map[string, Option[string]] is a heap-value map (the string payload
    // keeps the inner Option boxed, so the slot's wrapper is a heap object):
    // the disposal walk drops each slot's enum wrapper, whose own drop
    // dispatches on the masked tag for its size. Every answer shape
    // (Some(Some), Some(None), None for an absent key) must land in its arm
    // and exit leak-free. (The scalar Option[i32] flavor is INLINE now — its
    // collection slots refuse with E0222.)
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, Option[string]] = Map.new();
        m.set("hit", Some("41"));
        m.set("miss", None);
        let mut acc = 0;
        match m.get("hit") {
          Some(inner) => match inner { Some(v) => { acc += v.len(); } None => { acc += 1000; } },
          None => { acc += 2000; }
        }
        match m.get("miss") {
          Some(inner) => match inner { Some(v) => { acc += 5000 + v.len(); } None => { acc += 2; } },
          None => { acc += 4000; }
        }
        match m.get("absent") {
          Some(inner) => match inner { Some(v) => { acc += 90000 + v.len(); } None => { acc += 3; } },
          None => { acc += 7; }
        }
        acc + m.len()
      }
    `);
    // 2 (str_len("41")) + 2 + 7 + 2 = 13.
    assert.equal(value, 13);
    assert.equal(liveObjects, 0);
  });

  it("weak handles over a payload-carrying enum: the alive read, the None retire, the class churn", async () => {
    // The alive path upgrades to Some and reads the WIDE slot; the dead path
    // (the strong died inside weak_new) answers None and rho_weak_drop must
    // recover the block's size class THROUGH THE MASKED TAG — a 24-byte
    // enum block, not a builtin shape — and recycle it. The churn after the
    // retire pops the same class again: a misclassified push (the bug shape
    // this pins) hands an undersized block to a later alloc and clobbers the
    // heap; a correct one reuses it with a fresh packed tag word.
    const { value, liveObjects } = await runMain(`
      // Bar carries its heap payload in the SECOND slot: a heap payload
      // beyond the first slot refuses the guarded inline layout, so the
      // enum stays boxed — the weak machinery's shape (the weak[T] law
      // points at heap objects, and a guarded inline enum lives in
      // locals). The audit pins the masked-tag class recovery, not the
      // field order.
      enum Shape { Dot, Bar(i32, string), Wide(i64) }
      fn makeBig() -> Shape { return Shape.Wide(9_000_000_000i64); }
      fn makeDead() -> Shape { return Shape.Bar(5, "abc"); }
      fn main() -> i32 {
        // Alive: the strong stays owned, upgrade sees Some, the wide slot reads.
        let s = Shape.Wide(8_500_000_000i64);
        let w = Weak.new(s);
        let mut acc = match w.upgrade() {
          Some(shape) => match shape {
            Shape.Dot => 1,
            Shape.Bar(n, t) => n + t.len() * 10,
            Shape.Wide(v) => if v > 8_000_000_000i64 { 3 + 10 } else { 3 + 20 },
          },
          None => 99,
        };
        // Dead: the strong dies inside weak_new; upgrade answers None on
        // both shapes (the upgrade law: Some needs strong_rc > 0) and each
        // rho_weak_drop retires a 24-byte block recovered THROUGH THE MASKED
        // TAG — Big's wide slot and Bar's string slot dispose lawfully.
        acc += match Weak.new(makeBig()).upgrade() {
          Some(_) => 9000,
          None => 2,
        };
        acc += match Weak.new(makeDead()).upgrade() {
          Some(_) => 9000,
          None => 2,
        };
        // Churn the retired classes: fresh packed tags land in reused blocks.
        let mut i = 0;
        while i < 40 {
          let again = Shape.Wide(1_000_000i64 + i as i64);
          match again {
            Shape.Wide(v) => { acc += if v == 1_000_000i64 + i as i64 { 1 } else { 5000 + (v as i32) }; }
            _ => { acc += 6000; }
          }
          i += 1;
        }
        acc
      }
    `);
    // Alive Some/Wide: 13; both dead retires: 2 each; churn: 40.
    assert.equal(value, 13 + 2 + 2 + 40);
    assert.equal(liveObjects, 0);
  });

  it("?-chains carry wide payloads through the same-kind ride", async () => {
    // The ? lowering reads the operand's payload slot (wide: the +16 slot)
    // and builds the early-return wrapper. Both Option[i64] and
    // Result[i64, string] must unwrap exact values and early-return on the
    // empty arm.
    const { value, liveObjects } = await runMain(`
      fn half(v: i64) -> Option[i64] {
        if v % 2 == 0 { Some(v / 2) } else { None }
      }
      fn chain(v: i64) -> Option[i64] {
        let a = half(v)?;
        let b = half(a)?;
        Some(b)
      }
      fn div(a: i64, b: i64) -> Result[i64, string] {
        if b == 0 { Err("zero") } else { Ok(a / b) }
      }
      fn rchain(a: i64, b: i64) -> Result[i64, string] {
        let q = div(a, b)?;
        let q2 = div(q, 2i64)?;
        Ok(q2)
      }
      fn main() -> i32 {
        let mut acc = 0;
        acc += chain(80).unwrapOr(-1i64) as i32;         // 20
        acc += chain(81).unwrapOr(-1i64) as i32;         // -1 (None ride)
        match rchain(100, 4) {
          Ok(v) => { acc += v as i32; }           // 12
          Err(e) => { acc += e.len(); }
        }
        match rchain(100, 0) {
          Ok(v) => { acc += v as i32; }
          Err(e) => { acc += e.len() * 100; }  // 400
        }
        acc
      }
    `);
    assert.equal(value, 20 - 1 + 12 + 400);
    assert.equal(liveObjects, 0);
  });

  it("variant tags past the byte boundary: a 301-variant enum matches tags 0, 256 and 257", async () => {
    // The variant rides the tag word's high half, so ids are 16-bit — a
    // 300+-variant enum is legal and tags 256/257 must survive the
    // `variant << 16` pack and the `>> 16` peel. A byte-wide assumption
    // anywhere in the chain misroutes these arms.
    const variants = ["M0(i32)"];
    for (let n = 1; n <= 300; n++) variants.push(`M${n}${n % 2 === 0 ? "(i64)" : "(f64, string)"}`);
    const source = `
      enum Mixed {
        ${variants.join(",\n  ")},
      }
      fn describe(m: Mixed) -> i64 {
        match m {
          Mixed.M0(n) => n as i64,
          Mixed.M256(v) => v,
          Mixed.M257(x, s) => x as i64 * 1000 + s.len() as i64,
          _ => -1,
        }
      }
      fn main() -> i64 {
        let mut acc = 0i64;
        acc += describe(Mixed.M0(7));
        acc += describe(Mixed.M256(123456789i64)) * 10;
        acc += describe(Mixed.M257(2.5, "abcd")) * 100;
        acc
      }
    `;
    const res = compile(source);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const def = res.ir!.enums.find((e: EnumDef) => e.name === "Mixed")!;
    assert.equal(def.variants.length, 301);
    const { value, liveObjects } = await runMain(source);
    // M0: 7; M256 (tag 256): 1234567890; M257 (tag 257, (f64, string)
    // slots): 2 as i64 * 1000 + 4 = 2004, times 100.
    assert.equal(value, 7n + 1234567890n + 200400n);
    assert.equal(liveObjects, 0);
  });

  it("the 16-bit type-id budget: ids 16..65535 mint, the 65536th throws the loud packing-law error", () => {
    // mintTypeId enforces the budget the packed tag created: a program at
    // the edge compiles (last id exactly 65535) and one registration past it
    // is a compile crash, not a silent tag-word corruption.
    const sourceOf = (n: number): string =>
      Array.from({ length: n }, (_, i) => `enum E${i} { V }`).join("\n") + "\nfn main() -> i32 { 0 }";
    const atEdge = compile(sourceOf(65520)); // ids 16..65535
    assert.equal(atEdge.ok, true);
    const lastId = atEdge.ir!.enums[atEdge.ir!.enums.length - 1]!.typeId;
    assert.equal(lastId, 65535, "the last minted id is exactly the 16-bit ceiling");
    assert.throws(() => compile(sourceOf(65521)), /type id budget exhausted \(65536 > 65535\)/);
  });
});
