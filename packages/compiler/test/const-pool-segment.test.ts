import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, ALLOC_LOG_STATE_ADDR, EmitReport, IrModule, STRING_POOL_BASE } from "../src/index.js";
import { IMMORTAL_RC, i32LeBytes } from "../src/lower/shared.js";
import { ARRAY_TYPE_TAG } from "../src/types.js";
import { createHash } from "node:crypto";

/**
 * The aggregate-constant pool's byte record: a heap-shaped `const` (an
 * `Array`, a heap struct or tuple, a boxed enum) is one static object below
 * the heap start — the string pool's immortal shape (strong-rc word
 * IMMORTAL_RC, the allocator never hands the bytes out, dup/drop range-check
 * out) — and every mention reads its address. The pins here decode the
 * emitted data section independently and hold it to the layout the lowering
 * assigns: the segment's base (8-aligned above the string pool), each
 * object's header words, the array's inline data area, and the whole
 * payload byte for byte. The reading path is held to zero allocations with
 * the alloc-log build — the census's per-call rebuild witness rides the
 * same pin: the zero-arg-function shape the const replaces allocates, the
 * const shape does not.
 */

interface DataSegment {
  addr: number;
  bytes: number[];
}

/** Decode the data section's segments: memory index, passive flag, address, payload. */
function decodeDataSegments(wasm: Uint8Array): DataSegment[] {
  const readU32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return [result >>> 0, at];
  };
  const readS32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        break;
      }
      shift += 7;
    }
    return [result, at];
  };
  let p = 8; // magic + version
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(p);
    if (id === 11) {
      // Data section: count, then per segment — flags u32, expr, byte count.
      // `after` is the payload start (the size prefix ended there).
      let q = after;
      const end = after + size;
      const [count, q1] = readU32(q);
      q = q1;
      const segments: DataSegment[] = [];
      for (let i = 0; i < count; i++) {
        const flags = wasm[q++]!;
        assert.equal(flags, 0x00, "active segment");
        assert.equal(wasm[q++]!, 0x41, "offset expr opens with i32.const");
        const [addr, q2] = readS32(q);
        q = q2;
        assert.equal(wasm[q++]!, 0x0b, "offset expr ends");
        const [len, q3] = readU32(q);
        q = q3;
        const bytes: number[] = [];
        for (let b = 0; b < len; b++) bytes.push(wasm[q++]!);
        segments.push({ addr, bytes });
      }
      assert.equal(q, end, "the data section's payload is fully consumed");
      return segments;
    }
    p = after + size;
  }
  return [];
}

function compileOk(source: string): { wasm: Uint8Array; ir: IrModule | undefined } {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return { wasm: result.wasm!, ir: result.ir };
}

describe("const pool: the segment's byte record", () => {
  const SOURCE = [
    "const T: Array[i32] = [7, 8, 9];",
    "struct Range { lo: i32, hi: i32 }",
    "const SPAN: Range = Range { lo: 1, hi: 2 };",
    "fn main() -> i32 {",
    "  let s = T[0] + T[1] + T[2];",
    "  s + SPAN.lo + SPAN.hi",
    "}",
    "",
  ].join("\n");

  it("the const pool rides runs at the string pool's end, byte for byte", () => {
    const { wasm, ir } = compileOk(SOURCE);
    const segments = decodeDataSegments(wasm);
    // The program carries no string literal; the pool base is the aligned
    // empty string pool's end. First mention order: T, then SPAN. The two
    // objects do not touch (T's span ends at 36, the struct places at the
    // next 8-boundary, 40), and the pruning emitter lifts each maximal run
    // as its own segment AT THE ORIGINAL OFFSET — the builder's baked
    // pointers never move, so the run's bytes pin byte for byte.
    const base = STRING_POOL_BASE; // 8-aligned, string pool empty
    const pool = segments.filter((seg) => seg.addr >= base);
    assert.equal(pool.length, 2, `two runs, at ${JSON.stringify(segments.map((s) => s.addr))}`);
    assert.equal(pool[0]!.addr, base);
    assert.equal(pool[1]!.addr, base + 40);

    // The array object: immortal header, tag 1 (Array[i32] elements are
    // non-heap), len = cap = 3, data pointing into the same segment, then
    // the three elements inline. The object ends 8-aligned.
    const tupleDef = ir!.structs.find((s) => s.name === "Range")!;
    const expectedT: number[] = [];
    const addrT = base;
    const dataAt = addrT + 24;
    expectedT.push(...i32LeBytes(IMMORTAL_RC | 0));
    expectedT.push(0, 0, 0, 0);
    expectedT.push(...i32LeBytes(ARRAY_TYPE_TAG));
    expectedT.push(...i32LeBytes(3)); // len
    expectedT.push(...i32LeBytes(3)); // cap
    expectedT.push(...i32LeBytes(dataAt));
    expectedT.push(...i32LeBytes(7), ...i32LeBytes(8), ...i32LeBytes(9));
    assert.deepEqual(pool[0]!.bytes, expectedT);

    // The struct object: immortal header, the def's type id, the two
    // fields. The run ends where the object's written bytes end (the heap
    // start rounds up independently).
    const expectedS: number[] = [];
    expectedS.push(...i32LeBytes(IMMORTAL_RC | 0));
    expectedS.push(0, 0, 0, 0);
    expectedS.push(...i32LeBytes(tupleDef.typeId));
    expectedS.push(...i32LeBytes(1)); // lo
    expectedS.push(...i32LeBytes(2)); // hi
    assert.deepEqual(pool[1]!.bytes, expectedS);

    // The program's answer reads the objects: 7+8+9 + 1+2.
    return instantiateRho(wasm.slice(), () => {}).then((instance) => {
      assert.equal((instance.exports["main"] as () => number)(), 27);
      assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    });
  });

  it("the report's const-pool weight equals the runs' payload", () => {
    let report: EmitReport | undefined;
    const result = compile(SOURCE, { build: { onReport: (r) => (report = r) } });
    assert.equal(result.ok, true);
    assert.ok(report !== undefined);
    const segments = decodeDataSegments(result.wasm!);
    const pool = segments.filter((seg) => seg.addr >= STRING_POOL_BASE);
    assert.ok(pool.length > 0);
    const payload = pool.reduce((sum, seg) => sum + seg.bytes.length, 0);
    assert.equal(report.constPoolBytes, payload);
    // The runs' bytes sit inside the data section's recorded total.
    assert.ok(report.dataSectionBytes > payload);
  });

  it("a module with no heap-shaped constant builds no const segment", () => {
    const segments = decodeDataSegments(compileOk("fn main() -> i32 { 40 + 2 }\n").wasm);
    // The data section is absent entirely (no string literal, no const).
    assert.equal(segments.length, 0);
  });

  it("string elements of an array const address the string pool's objects", async () => {
    const { wasm } = compileOk(
      'const NAMES: Array[string] = ["orb", "iota"];\nfn main() -> i32 { if NAMES[0] == "orb" && NAMES[1] == "iota" { 0 } else { 1 } }\n',
    );
    const segments = decodeDataSegments(wasm);
    // Two segments: the string pool (the two literals as immortal objects)
    // and the const pool (one array object whose slots hold the pointers).
    assert.equal(segments.length, 2);
    const strings = segments.find((s) => s.addr === STRING_POOL_BASE)!;
    const pool = segments.find((s) => s.addr !== STRING_POOL_BASE)!;
    assert.ok(strings.bytes.length > 0);
    // The array object: 24 header words + 2 pointer slots, immortally headed.
    assert.equal(pool.bytes.length, 24 + 8 + ((-(24 + 8)) & 7));
    for (let i = 0; i < 4; i++) {
      assert.equal(pool.bytes[i], [0xff, 0xff, 0xff, 0x7f][i], "the immortal strong word");
    }
    // The slots ride the object's data area at +24 (byte 20..23 is the data
    // pointer itself).
    const slot0 = pool.bytes[24]! | (pool.bytes[25]! << 8) | (pool.bytes[26]! << 16) | (pool.bytes[27]! << 24);
    const slot1 = pool.bytes[28]! | (pool.bytes[29]! << 8) | (pool.bytes[30]! << 16) | (pool.bytes[31]! << 24);
    // Both slots point into the string pool, inside its bytes.
    assert.ok(slot0 >= strings.addr && slot0 < strings.addr + strings.bytes.length);
    assert.ok(slot1 >= strings.addr && slot1 < strings.addr + strings.bytes.length);
    assert.ok(slot1 !== slot0);
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a constant's string leaf named by nothing else interns inside the pool's own span", async () => {
    // The leaf "zpoolq" rides the initializer alone: no written literal
    // interns it early, so the pool must intern it BEFORE sizing its base.
    // The first cut sized the base off the string pool's end and let the
    // emission append below it — the string object and the tuple claimed
    // the same addresses, and every slot read answered the tuple's own
    // header words.
    const { wasm } = compileOk(
      'const PAIR: (i32, string) = (65, "zpoolq");\n' +
        "fn main() -> i32 {\n" +
        "  let mut acc = PAIR.0 * 100 + PAIR.1.len();\n" +
        '  let mut built = "zpool";\n' +
        '  built += "q";\n' +
        "  if PAIR.1 == built {\n    acc += 7;\n  }\n" +
        "  acc\n}\n",
    );
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 6513);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("leaf-only string slots point inside the string pool, never into the const pool", async () => {
    const { wasm, ir } = compileOk(
      "struct Tagged {\n  name: string,\n  n: i32,\n}\n" +
        'const TAG: Tagged = Tagged { name: "tagleafx", n: 9 };\n' +
        "fn main() -> i32 { TAG.name.len() * 100 + TAG.n }\n",
    );
    const segments = decodeDataSegments(wasm);
    const strings = segments.find((s) => s.addr === STRING_POOL_BASE)!;
    const pool = segments.filter((s) => s.addr !== STRING_POOL_BASE);
    assert.ok(pool.length >= 1);
    // The regions are disjoint: every const segment starts at or above the
    // string pool's end — the leaf interned before the base was sized.
    const stringsEnd = strings.addr + strings.bytes.length;
    for (const seg of pool) {
      assert.ok(seg.addr >= stringsEnd, `const segment at ${seg.addr} overlaps the string pool's [${strings.addr}, ${stringsEnd})`);
    }
    // The name slot points inside the string pool's bytes.
    const def = ir!.structs.find((s) => s.name === "Tagged")!;
    const nameOffset = def.fields.find((f) => f.name === "name")!.offset;
    const obj = pool[0]!;
    const slot =
      obj.bytes[nameOffset]! | (obj.bytes[nameOffset + 1]! << 8) | (obj.bytes[nameOffset + 2]! << 16) | (obj.bytes[nameOffset + 3]! << 24);
    assert.ok(slot >= strings.addr && slot < stringsEnd, `name slot ${slot} outside the string pool`);
    const instance = await instantiateRho(wasm.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 809);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("the reading path allocates nothing; the per-call rebuild it replaces allocates", async () => {
    // The const shape: the table builds once at compile time; every read is
    // a load off the static object. The alloc-log build records every
    // `rho_alloc`: after main, the used count is zero.
    const constShape =
      "const LO: Array[i32] = [1, 4, 9, 16, 25];\nfn main() -> i32 {\n  let mut s = 0;\n  let mut i = 0;\n  while i < 200 {\n    s += LO[i % 5] + LO[0];\n    i += 1;\n  }\n  if s != 2400 { return 1; }\n  0\n}\n";
    // The rebuild shape's table escapes into a sink array (a shape escape
    // promotion cannot dissolve), so every call pays its allocation — the
    // per-call cost the constant deletes.
    const rebuildShape =
      "fn lo() -> Array[i32] { [1, 4, 9, 16, 25] }\nfn main() -> i32 {\n  let mut sink: Array[Array[i32]] = Array.new();\n  let mut i = 0;\n  while i < 200 {\n    sink.push(lo());\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < sink.len() {\n    let t = sink[j];\n    s += t[0] + t[4];\n    j += 1;\n  }\n  if s != 5200 { return 1; }\n  0\n}\n";
    // The allocation count is the log's live entries plus its tombstones:
    // every `rho_alloc` files an entry, the disposal walk tombstones it, so
    // the sum answers the run's total allocation count.
    const allocCount = async (source: string): Promise<number> => {
      const result = compile(source, { build: { allocLog: true } });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      const instance = await instantiateRho(result.wasm!.slice(), () => {});
      assert.equal((instance.exports["main"] as () => number)(), 0, "both shapes answer 0");
      const memory = instance.exports["memory"] as WebAssembly.Memory;
      const view = new DataView(memory.buffer);
      const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
      const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
      return used + tombs;
    };
    const constAllocs = await allocCount(constShape);
    const rebuildAllocs = await allocCount(rebuildShape);
    assert.equal(constAllocs, 0, "the const reading path allocates nothing");
    assert.ok(rebuildAllocs >= 200, `the rebuild shape allocates per call (${rebuildAllocs})`);
  });

  it("the pool's bytes are deterministic across compiles", () => {
    const a = compileOk(SOURCE);
    const b = compileOk(SOURCE);
    const ha = createHash("sha256").update(Buffer.from(a.wasm)).digest("hex");
    const hb = createHash("sha256").update(Buffer.from(b.wasm)).digest("hex");
    assert.equal(ha, hb);
  });
});
