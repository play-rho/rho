import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { readDebugSection } from "../src/debug/section.js";

/**
 * The `rho_debug` section reader's decode law, over hand-spelled payloads:
 * the binary v2 shape (LEB128 integers over one shared string table — the
 * emitter's format comment in packages/compiler/src/wasm/emit.ts is the
 * law) decodes to the exact tables the spill wrote, and EVERY inconsistency
 * — an unknown version, a truncated or inconsistent table, a string or
 * live-range index past its list, an unknown width, trailing bytes —
 * answers undefined, never a throw and never a partial section (the shape
 * the DAP adapter and the session already treat as "no debug tables"). A
 * seeded mutation lane rides a real instrumented compile's own payload and
 * holds the same law over arbitrary corrupt bytes: the decoder never
 * throws.
 *
 * Expectations live in the code; every compared value is the reader's own
 * answer to a payload this test spelled by the format law.
 */

// ---------- LEB128 + wasm byte helpers ----------

function u32Bytes(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  for (;;) {
    const byte = v & 0x7f;
    v >>>= 7;
    if (v === 0) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

function s32Bytes(value: number): number[] {
  const out: number[] = [];
  let v = value | 0;
  for (;;) {
    const byte = v & 0x7f;
    v >>= 7;
    const done = (v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0);
    out.push(done ? byte : byte | 0x80);
    if (done) return out;
  }
}

const bytesOf = (parts: number[]): Uint8Array => new Uint8Array(parts);

/** A minimal wasm module: header plus one custom section named `name`
 * carrying `payload` — the only shape the reader's scan needs. */
function moduleWithCustomSection(name: string, payload: Uint8Array): Uint8Array {
  const nameBytes = Array.from(new TextEncoder().encode(name));
  const body = [...u32Bytes(nameBytes.length), ...nameBytes, ...Array.from(payload)];
  return bytesOf([
    0x00, 0x61, 0x73, 0x6d, // magic
    0x01, 0x00, 0x00, 0x00, // version
    0x00, // custom section id
    ...u32Bytes(body.length),
    ...body,
  ]);
}

// ---------- the hand-encoded valid payload ----------

// strings: ["main", "total", "i", "i32"]
const strings = ["main", "total", "i", "i32"];
const stringTable: number[] = [
  ...u32Bytes(strings.length),
  ...strings.flatMap((s) => {
    const b = Array.from(new TextEncoder().encode(s));
    return [...u32Bytes(b.length), ...b];
  }),
];

// One frame (id 3, "main", block at +8) with two locals recorded once and
// three steps; total lives at steps 0-1, i at step 1.
const frameBytes: number[] = [
  ...u32Bytes(3), // id
  ...u32Bytes(0), // nameIdx "main"
  ...u32Bytes(8), // blockBase
  ...u32Bytes(2), // localCount
  ...u32Bytes(1), ...u32Bytes(0), 0x00, ...u32Bytes(3), 0x00, ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(3), // total: i32, ranges [0,3)
  ...u32Bytes(2), ...u32Bytes(8), 0x00, ...u32Bytes(3), 0x00, ...u32Bytes(1), ...u32Bytes(1), ...u32Bytes(1), // i: i32, ranges [1,1)
  ...u32Bytes(3), // stepCount
  ...u32Bytes(0), ...u32Bytes(10), ...u32Bytes(20),
  ...u32Bytes(1), ...u32Bytes(30), ...u32Bytes(40),
  ...u32Bytes(2), ...u32Bytes(50), ...u32Bytes(60),
];

const validPayload: Uint8Array = bytesOf([
  ...u32Bytes(2), // version
  ...stringTable,
  ...s32Bytes(1024), // regionBase
  0x00, // hasCov = false
  ...u32Bytes(1), // frameCount
  ...frameBytes,
]);

const validModule = moduleWithCustomSection("rho_debug", validPayload);

describe("readDebugSection: the v2 decode law", () => {
  it("a hand-spelled v2 payload decodes to the exact tables the spill wrote", () => {
    const section = readDebugSection(validModule);
    assert.ok(section !== undefined, "the valid payload decodes");
    assert.equal(section.v, 2);
    assert.equal(section.base, 1024);
    assert.equal(section.cov, undefined);
    assert.equal(section.frames.length, 1);
    const frame = section.frames[0]!;
    assert.equal(frame.id, 3);
    assert.equal(frame.name, "main");
    assert.equal(frame.base, 1024 + 8);
    assert.deepEqual(
      frame.locals.map((l) => [l.name, l.slot, l.wasm, l.type]),
      [
        ["total", 0, "i32", "i32"],
        ["i", 8, "i32", "i32"],
      ],
    );
    // The live ranges expand back into the per-step locals lists, in the
    // frame's local order: total covers steps 0-1, i covers step 1.
    assert.deepEqual(
      frame.steps.map((s) => [s.stmt, s.start, s.end, s.locals.map((l) => l.name)]),
      [
        [0, 10, 20, ["total"]],
        [1, 30, 40, ["total", "i"]],
        [2, 50, 60, ["total"]],
      ],
    );
  });

  it("the cov payload rides the same integers and decodes beside frames", () => {
    const covPayload = bytesOf([
      ...u32Bytes(2),
      ...stringTable,
      ...s32Bytes(-1), // a coverage-only build spells -1: counters, no region
      0x01,
      ...u32Bytes(2048), // covBase
      ...u32Bytes(2), // stmtCount
      ...u32Bytes(0), ...u32Bytes(10),
      ...u32Bytes(20), ...u32Bytes(30),
      ...u32Bytes(0), // frameCount
    ]);
    const section = readDebugSection(moduleWithCustomSection("rho_debug", covPayload));
    assert.ok(section !== undefined);
    assert.equal(section.base, -1);
    assert.deepEqual(section.cov, { base: 2048, stmts: [[0, 10], [20, 30]] });
    assert.equal(section.frames.length, 0);
  });

  it("a boxed cell's offset rides the hasCell byte", () => {
    const cellFrame: number[] = [
      ...u32Bytes(1), // id
      ...u32Bytes(0), // nameIdx
      ...u32Bytes(0), // blockBase
      ...u32Bytes(1), // localCount
      ...u32Bytes(1), ...u32Bytes(16), 0x00, ...u32Bytes(3), 0x01, ...u32Bytes(24), ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(1), // total, cell 24, one step live
      ...u32Bytes(1),
      ...u32Bytes(0), ...u32Bytes(0), ...u32Bytes(4),
    ];
    const section = readDebugSection(
      moduleWithCustomSection("rho_debug", bytesOf([...u32Bytes(2), ...stringTable, ...s32Bytes(64), 0x00, ...u32Bytes(1), ...cellFrame])),
    );
    assert.ok(section !== undefined);
    assert.deepEqual(section.frames[0]!.locals[0], { name: "total", slot: 16, wasm: "i32", type: "i32", cell: 24 });
  });

  it("the scan skips other custom sections and answers undefined without rho_debug", () => {
    const decoy = moduleWithCustomSection("rho_debugx", validPayload);
    assert.equal(readDebugSection(decoy), undefined);
    const bare = bytesOf([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    assert.equal(readDebugSection(bare), undefined);
    // A decoy section BEFORE the real one: the scan walks past it.
    const decoyBody = [...u32Bytes(9), ...Array.from(new TextEncoder().encode("producers")), 1, 2, 3];
    const realBody = [...u32Bytes(9), ...Array.from(new TextEncoder().encode("rho_debug")), ...Array.from(validPayload)];
    const combined = bytesOf([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x00, ...u32Bytes(decoyBody.length), ...decoyBody,
      0x00, ...u32Bytes(realBody.length), ...realBody,
    ]);
    const section = readDebugSection(combined);
    assert.ok(section !== undefined, "the scan reaches the second custom section");
    assert.equal(section.frames[0]!.name, "main");
  });
});

describe("readDebugSection: every inconsistency answers undefined", () => {
  const refuses = (label: string, payload: Uint8Array): void => {
    const section = readDebugSection(moduleWithCustomSection("rho_debug", payload));
    assert.equal(section, undefined, label);
  };

  it("an unknown version refuses", () => {
    const v1 = bytesOf([0x01, ...stringTable, ...s32Bytes(1024), 0x00, ...u32Bytes(1), ...frameBytes]);
    const v3 = bytesOf([0x03, ...stringTable, ...s32Bytes(1024), 0x00, ...u32Bytes(1), ...frameBytes]);
    refuses("version 1", v1);
    refuses("version 3", v3);
  });

  it("a truncated LEB run refuses", () => {
    refuses("empty payload", new Uint8Array(0));
    refuses("lone continuation byte", bytesOf([0x80]));
    refuses("version byte alone", bytesOf([0x02]));
  });

  it("a string past the payload, and a string index past the table, refuse", () => {
    // The table declares one string of 16 bytes; the payload ends first.
    refuses(
      "string length past the payload",
      bytesOf([...u32Bytes(2), ...u32Bytes(1), ...u32Bytes(16), 0x61, ...s32Bytes(0), 0x00, ...u32Bytes(0)]),
    );
    // A frame's nameIdx names no string the table holds.
    const badName = bytesOf([
      ...u32Bytes(2), ...stringTable, ...s32Bytes(0), 0x00,
      ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(9), ...u32Bytes(0), ...u32Bytes(0),
      ...u32Bytes(0),
    ]);
    refuses("nameIdx past the table", badName);
    // A local's type index past the table.
    const badType = bytesOf([
      ...u32Bytes(2), ...stringTable, ...s32Bytes(0), 0x00,
      ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(0),
      ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), 0x00, ...u32Bytes(9), 0x00, ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(1),
      ...u32Bytes(1),
      ...u32Bytes(0), ...u32Bytes(0), ...u32Bytes(4),
    ]);
    refuses("typeIdx past the table", badType);
  });

  it("an unknown wasm width refuses", () => {
    const badWidth = bytesOf([
      ...u32Bytes(2), ...stringTable, ...s32Bytes(0), 0x00,
      ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(0),
      ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), 0x04, ...u32Bytes(3), 0x00, ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(1),
      ...u32Bytes(1),
      ...u32Bytes(0), ...u32Bytes(0), ...u32Bytes(4),
    ]);
    refuses("width byte 4", badWidth);
  });

  it("a live range past the step list refuses", () => {
    const frameTail: number[] = [
      ...u32Bytes(1), // localCount
      ...u32Bytes(1), ...u32Bytes(0), 0x00, ...u32Bytes(3), 0x00, ...u32Bytes(1), ...u32Bytes(3), ...u32Bytes(1), // range [3,4) past the 3 steps
      ...u32Bytes(3),
      ...u32Bytes(0), ...u32Bytes(0), ...u32Bytes(4),
      ...u32Bytes(1), ...u32Bytes(4), ...u32Bytes(8),
      ...u32Bytes(2), ...u32Bytes(8), ...u32Bytes(12),
    ];
    const pastEnd = bytesOf([
      ...u32Bytes(2), ...stringTable, ...s32Bytes(0), 0x00, ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(0), ...frameTail,
    ]);
    refuses("first past the step list", pastEnd);
    // A range that STARTS inside but runs past the list refuses too.
    const frameTailOver: number[] = [
      ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), 0x00, ...u32Bytes(3), 0x00, ...u32Bytes(1), ...u32Bytes(2), ...u32Bytes(2),
      ...u32Bytes(3),
      ...u32Bytes(0), ...u32Bytes(0), ...u32Bytes(4),
      ...u32Bytes(1), ...u32Bytes(4), ...u32Bytes(8),
      ...u32Bytes(2), ...u32Bytes(8), ...u32Bytes(12),
    ];
    const runsOver = bytesOf([
      ...u32Bytes(2), ...stringTable, ...s32Bytes(0), 0x00, ...u32Bytes(1),
      ...u32Bytes(1), ...u32Bytes(0), ...u32Bytes(0), ...frameTailOver,
    ]);
    refuses("count past the step list", runsOver);
  });

  it("trailing bytes refuse", () => {
    refuses("one stray byte", bytesOf([...Array.from(validPayload), 0x00]));
  });

  it("every proper prefix of a valid payload refuses, and the whole decodes", () => {
    for (let cut = 0; cut < validPayload.length; cut++) {
      const section = readDebugSection(moduleWithCustomSection("rho_debug", validPayload.subarray(0, cut)));
      assert.equal(section, undefined, `prefix of length ${cut} must refuse`);
    }
    assert.ok(readDebugSection(validModule) !== undefined, "the whole payload decodes");
  });
});

describe("readDebugSection: the seeded mutation lane", () => {
  // mulberry32 — the same seeded PRNG shape tools/fuzz.mjs rides.
  function mulberry32(seed: number): () => number {
    let a = seed | 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** The byte span of the rho_debug payload inside `wasm` — the same scan
   * the reader runs, minus the decode. */
  function payloadSpan(wasm: Uint8Array): { start: number; end: number } {
    const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
    let i = 8;
    const readU32 = (): number => {
      let result = 0;
      let shift = 0;
      for (;;) {
        const byte = dv.getUint8(i++);
        result |= (byte & 0x7f) << shift;
        shift += 7;
        if (!(byte & 0x80)) return result;
      }
    };
    while (i < wasm.length) {
      const id = dv.getUint8(i++);
      const size = readU32();
      const end = i + size;
      if (id === 0) {
        const nameLen = readU32();
        const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
        if (name === "rho_debug") return { start: i + nameLen, end };
      }
      i = end;
    }
    throw new Error("the instrumented compile carries no rho_debug section");
  }

  it("arbitrary corrupt bytes in a real section's payload never throw", () => {
    const compiled = compile(
      "fn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 3 {\n    total += i * 10;\n    i += 1;\n  }\n  total\n}\n",
      { path: "mutate.rho", build: { debug: "full" } },
    );
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    assert.ok(compiled.wasm);
    const original = compiled.wasm;
    assert.ok(readDebugSection(original) !== undefined, "the fixture carries the section");
    const { start, end } = payloadSpan(original);
    assert.ok(end - start > 16, "the payload has bytes to corrupt");

    let defined = 0;
    let undefined_ = 0;
    for (const seed of [1, 2, 3, 4]) {
      const rng = mulberry32(seed);
      for (let n = 0; n < 400; n++) {
        const bytes = Array.from(original);
        const pos = start + Math.floor(rng() * (end - start));
        const op = rng();
        if (op < 0.4) bytes[pos]! ^= 1 << Math.floor(rng() * 8);
        else if (op < 0.7) bytes[pos] = Math.floor(rng() * 256);
        else if (op < 0.85) bytes[pos] = 0xff;
        else bytes[pos] = 0x00;
        const answer = readDebugSection(new Uint8Array(bytes));
        assert.ok(answer === undefined || answer.v === 2, `seed ${seed} iteration ${n} must decode or refuse`);
        if (answer === undefined) undefined_ += 1;
        else defined += 1;
      }
    }
    // The lane must land on BOTH sides of the law: mostly refusals, with
    // enough benign flips surviving to prove the walker really decodes.
    assert.ok(undefined_ > 0, "corruption mostly refuses");
    assert.ok(defined > 0, "benign flips still decode");
  });
});
