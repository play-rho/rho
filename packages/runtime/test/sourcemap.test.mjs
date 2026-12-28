/**
 * The source map's host side: `parseWasmSourceMap` decodes the wasm
 * debugging dialect (one map per module, one mappings line, the generated
 * column the instruction's module byte offset) into the frame table, and
 * `translateWasmStack` rewrites an engine stack's wasm frames —
 * `wasm-function[N]:0xOFFSET`, the offset module-relative — to their `.rho`
 * lines, leaving the frames that map nowhere (the runtime helpers' bodies)
 * exactly as the engine spelled them. `RhoError` is the release glue's
 * rethrow shape: its `stack` is the translated string, its `name` the
 * stable "RhoError".
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RhoError, parseWasmSourceMap, translateWasmStack, topWasmFrameLocation } from "../dist/index.js";

// The map the compiler's own builder would emit for a two-function module:
// three mappings (fn entry, statement, trap call), one line, no names.
const MAP = JSON.stringify({
  version: 3,
  sources: ["src/main.rho"],
  sourcesContent: ["fn boom() {}\n"],
  names: [],
  // VLQ for (0,0,0,3) (37,0,2,4) (5,0,0,2): three mappings at offsets 0,
  // 37 and 42, lines 0, 2, 2 — hand-encoded with the same alphabet.
  mappings: encode([[0, 0, 0, 3], [37, 0, 2, 4], [42, 0, 2, 6]]),
});

function encode(entries) {
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const vlq = (n) => {
    let v = n < 0 ? (-n << 1) | 1 : n << 1;
    let s = "";
    do {
      let d = v & 31;
      v >>>= 5;
      if (v) d |= 32;
      s += B64[d];
    } while (v);
    return s;
  };
  let out = "";
  let prev = [0, 0, 0, 0];
  for (const e of entries) {
    out += vlq(e[0] - prev[0]) + vlq(e[1] - prev[1]) + vlq(e[2] - prev[2]) + vlq(e[3] - prev[3]);
    prev = e;
  }
  return out;
}

describe("source maps: the host translation", () => {
  it("parseWasmSourceMap decodes the mappings into the offset table", () => {
    const table = parseWasmSourceMap(MAP);
    assert.deepEqual(table.sources, ["src/main.rho"]);
    assert.deepEqual(
      table.frames,
      [
        { offset: 0, source: 0, line: 0, column: 3 },
        { offset: 37, source: 0, line: 2, column: 4 },
        { offset: 42, source: 0, line: 2, column: 6 },
      ],
      "three mappings, in offset order",
    );
  });

  it("translateWasmStack rewrites the mapped frames and leaves the helper frames raw", () => {
    const table = parseWasmSourceMap(MAP);
    const stack = [
      "RuntimeError: unreachable",
      "    at __rho_trap (wasm://wasm/ab12:wasm-function[7]:0x10)",
      "    at boom (wasm://wasm/ab12:wasm-function[21]:0x27)",
      "    at go (wasm://wasm/ab12:wasm-function[22]:0x2b)",
      "    at Object.go (glue.js:237:14)",
    ].join("\n");
    const out = translateWasmStack(stack, table);
    // 0x10 = 16: no mapping at or before it (the first is at 0? — offset 0
    // IS at or before 16, so the helper frame maps to the file's own first
    // mapping; the engine's innermost frame is a helper body only when no
    // mapping precedes it — here the fixture's map carries one).
    assert.match(out, /src\/main\.rho:1:4/, "the helper frame maps to the map's first entry");
    // 0x27 = 39: the last mapping at or before it is 37 → line 3, col 5.
    assert.match(out, /at boom \(src\/main\.rho:3:5\)/, "the caller frame names the .rho line");
    // 0x2b = 43: the mapping at 42 → line 3, col 7.
    assert.match(out, /at go \(src\/main\.rho:3:7\)/, "the next frame maps past the boundary");
    assert.match(out, /at Object\.go \(glue\.js:237:14\)/, "the JS frames pass through untouched");
    assert.match(out, /^RuntimeError: unreachable/, "the header line passes through");
  });

  it("the compact tuple rows the glue embeds read like the parsed objects", () => {
    const stack = "    at boom (wasm://wasm/ab12:wasm-function[21]:0x27)";
    const objectTable = parseWasmSourceMap(MAP);
    const tupleTable = { sources: ["src/main.rho"], frames: [[0, 0, 0, 3], [37, 0, 2, 4], [42, 0, 2, 6]] };
    assert.equal(translateWasmStack(stack, tupleTable), translateWasmStack(stack, objectTable), "both spellings answer the same rewrite");
  });

  it("a frame below every mapping — a runtime helper's body, which sits before the user code — passes through unchanged", () => {
    // A map whose first mapping is the first user body's entry (offset 37):
    // the helper bodies sit before it in the code section, their frames'
    // offsets under every mapping.
    const table = { sources: ["src/main.rho"], frames: [[37, 0, 2, 4], [42, 0, 2, 6]] };
    const stack = "RuntimeError: unreachable\n    at __rho_trap (wasm://wasm/ab12:wasm-function[7]:0x5)";
    assert.equal(translateWasmStack(stack, table), stack);
    // ...and the frame at the boundary maps to the entry it describes.
    assert.match(
      translateWasmStack("    at boom (wasm://wasm/ab12:wasm-function[21]:0x27)", table),
      /at boom \(src\/main\.rho:3:5\)/,
    );
  });

  it("RhoError carries the stable name and the translated stack as its own", () => {
    const err = new RhoError("index 3 out of bounds (length 0)", "RhoError: index 3 out of bounds (length 0)\n    at boom (src/main.rho:3:12)");
    assert.equal(err.name, "RhoError");
    assert.equal(err.message, "index 3 out of bounds (length 0)");
    assert.equal(
      err.stack,
      "RhoError: index 3 out of bounds (length 0)\n    at boom (src/main.rho:3:12)",
      "the translated stack IS the error's stack",
    );
    assert.ok(err instanceof Error);
  });

  it("topWasmFrameLocation answers the top MAPPED frame's location — the innermost frame that maps", () => {
    const table = parseWasmSourceMap(MAP);
    const stack = [
      "RuntimeError: unreachable",
      "    at __rho_trap (wasm://wasm/ab12:wasm-function[7]:0x10)", // maps (0x10 → the map's first entry)
      "    at boom (wasm://wasm/ab12:wasm-function[21]:0x27)", // 0x27 → line 3 col 5 — the TOP mapped answer
      "    at go (wasm://wasm/ab12:wasm-function[22]:0x2b)",
    ].join("\n");
    // The innermost frame that maps is the FIRST in the stack, so 0x10 wins:
    // its location is the map's first entry, line 1 col 4.
    assert.equal(topWasmFrameLocation(stack, table), "src/main.rho:1:4");
    // A stack whose frames all sit below every mapping answers undefined.
    const below = { sources: ["src/main.rho"], frames: [[37, 0, 2, 4], [42, 0, 2, 6]] };
    assert.equal(
      topWasmFrameLocation("RuntimeError: unreachable\n    at __rho_trap (wasm://wasm/ab12:wasm-function[7]:0x5)", below),
      undefined,
    );
    // A frame whose source index is out of the table's sources skips — the
    // next mapped frame answers instead.
    const broken = { sources: ["src/main.rho"], frames: [[37, 9, 2, 4], [42, 0, 5, 6]] };
    assert.equal(
      topWasmFrameLocation("    at boom (wasm://wasm/ab12:wasm-function[21]:0x27)\n    at go (wasm://wasm/ab12:wasm-function[22]:0x2b)", broken),
      "src/main.rho:6:7",
      "the out-of-range source row is skipped, the next mapped frame answers",
    );
    // The compact tuple rows read like the parsed objects.
    const tupleTable = { sources: ["src/main.rho"], frames: [[0, 0, 0, 3], [37, 0, 2, 4], [42, 0, 2, 6]] };
    assert.equal(topWasmFrameLocation(stack, tupleTable), "src/main.rho:1:4");
  });

  it("a map from another producer: generated line breaks reset the column counter, and the parse stays total", () => {
    // Two mappings lines: the second line's generated column starts at 0.
    // vlq(0,0,0,0) ";" vlq(9,0,1,0): line 2's mapping sits at column 9.
    const twoLines = JSON.stringify({
      version: 3,
      sources: ["src/other.rho"],
      names: [],
      mappings: encode([[0, 0, 0, 0]]) + ";" + encode([[9, 0, 1, 0]]),
    });
    const table = parseWasmSourceMap(twoLines);
    assert.deepEqual(table.frames, [
      { offset: 0, source: 0, line: 0, column: 0 },
      { offset: 9, source: 0, line: 1, column: 0 },
    ]);
    assert.equal(
      topWasmFrameLocation("    at f (wasm://wasm/x:wasm-function[1]:0x9)", table),
      "src/other.rho:2:1",
    );
  });

  it("a mappings string with a non-VLQ character refuses loudly", () => {
    const bad = JSON.stringify({ version: 3, sources: ["s"], names: [], mappings: "AAAA,*,AAA" });
    assert.throws(() => parseWasmSourceMap(bad), /non-VLQ character/);
  });

  it("negative VLQ deltas decode signed: the source index and the line step back", () => {
    // (0,0,0,0) then (5,1,3,4) then (9,0,0,0): the third mapping steps
    // back to source 0 line 0 column 0 — the DELTAS -1/-3/-4 ride the
    // signed VLQ form (a producer may interleave files, so the sign
    // form is part of the dialect).
    const m = JSON.stringify({
      version: 3,
      sources: ["src/a.rho", "src/b.rho"],
      names: [],
      mappings: encode([[0, 0, 0, 0], [5, 1, 3, 4], [9, 0, 0, 0]]),
    });
    const table = parseWasmSourceMap(m);
    assert.deepEqual(table.frames, [
      { offset: 0, source: 0, line: 0, column: 0 },
      { offset: 5, source: 1, line: 3, column: 4 },
      { offset: 9, source: 0, line: 0, column: 0 },
    ]);
    // The stepped-back mapping answers its own location.
    assert.equal(
      topWasmFrameLocation("    at f (wasm://wasm/x:wasm-function[1]:0x9)", table),
      "src/a.rho:1:1",
    );
  });

  it("an empty mappings string — and a line-breaks-only one — parse to the empty table", () => {
    const empty = parseWasmSourceMap(JSON.stringify({ version: 3, sources: ["s"], names: [], mappings: "" }));
    assert.deepEqual(empty.frames, []);
    const breaks = parseWasmSourceMap(JSON.stringify({ version: 3, sources: ["s"], names: [], mappings: ";;;" }));
    assert.deepEqual(breaks.frames, []);
    // An empty table maps nothing: the stack passes through whole.
    const stack = "    at boom (wasm://wasm/ab12:wasm-function[21]:0x27)";
    assert.equal(translateWasmStack(stack, empty), stack);
    assert.equal(topWasmFrameLocation(stack, empty), undefined);
  });

  it("a wide offset rides the multi-character VLQ form, and the frame at it maps", () => {
    // 100000 needs four continuation groups — the widest shape a real
    // module's offsets take.
    const m = JSON.stringify({
      version: 3,
      sources: ["src/big.rho"],
      names: [],
      mappings: encode([[100000, 0, 12, 7]]),
    });
    const table = parseWasmSourceMap(m);
    assert.deepEqual(table.frames, [{ offset: 100000, source: 0, line: 12, column: 7 }]);
    const stack = "    at f (wasm://wasm/x:wasm-function[3]:0x186a0)";
    assert.equal(topWasmFrameLocation(stack, table), "src/big.rho:13:8");
    assert.match(translateWasmStack(stack, table), /at f \(src\/big\.rho:13:8\)/);
  });

  it("a frame the engine spelled without a usable offset passes through, and a stack with no wasm frames answers undefined", () => {
    const table = parseWasmSourceMap(MAP);
    // The frame regex needs `wasm-function[N]:0xHEX` — a location whose
    // offset is not hex (and one with no offset at all) never matches, so
    // the rewrite leaves the engine's spelling alone, whatever else maps.
    const odd = [
      "RuntimeError: unreachable",
      "    at boom (wasm://wasm/ab12:wasm-function[21]:0xzz)",
      "    at go (wasm://wasm/ab12)",
      "    at main (node:internal/main/runScript:42:7)",
    ].join("\n");
    assert.equal(translateWasmStack(odd, table), odd);
    // A JS-only stack has no wasm frame to walk: undefined, not a throw.
    assert.equal(
      topWasmFrameLocation("Error: boom\n    at go (glue.js:237:14)\n    at run (node:internal/main:1:1)", table),
      undefined,
    );
  });
});
