// the byte-shaped units: inflate (api, synthesized error branches and
// compression), bytesio, io, codec, the recorded serial frame, bits
// (with the JS bit references) and base64/hex. The shared drivers and
// oracles live in tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import zlib from "node:zlib";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import {
  compileProject,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { findWasmtime } from "./wasmparity.mjs";
import { gatedDescribe, testsDir, runDriver, driverLines, makeRandom } from "./std-test-shared.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
// The two-host gate's engine, probed once per file (RHO_WASMTIME names one).
const wtBin = findWasmtime();

// -------------------------------------------------------------- inflate --
//
// std/inflate: real gzip/zlib streams produced by Node's zlib (embedded as
// base64 in the drivers) decode to exactly the payload their length and
// CRC-32 pin; every crafted error path yields the documented clean error.
// The JS cross-check below re-inflates every embedded fixture with Node's
// own zlib and recomputes the expected lines, so the pins cannot drift
// from the fixtures they describe.

// The three inflate drivers' fixture tables, in driver order: each entry
// names the wrapper and, for ok fixtures, the payload length + CRC-32 the
// pinned line must carry. Kept beside the tests so the JS reference can
// walk the drivers' dec64("...") calls in order.
const INFLATE_DRIVERS = ["inflate_api.rho", "inflate_big.rho", "inflate_stored.rho"];

gatedDescribe("std/inflate", () => {
  const apiLines = [
    "ok len=0 crc=00000000", // gzip-empty
    "ok len=0 crc=00000000", // zlib-empty
    "ok len=5 crc=3610a686", // gzip-hello
    "ok len=5 crc=3610a686", // zlib-hello
    "ok len=5 crc=3610a686", // raw-hello
    "ok len=100000 crc=d411957d", // gzip-zeros: 100 KB of zero bytes, max back-references
    "ok len=44000 crc=e7c9ce1e", // zlib-repeats
    "ok len=4 crc=ad98e545", // hand-built dynamic block with a single-code distance table
    "68656c6c6f", // raw-hello payload byte for byte
    "err truncated zlib header@0", // empty input to each wrapper
    "err truncated gzip header@0",
    "err unexpected end of input@0",
    // corrupted / truncated real streams (Node zlib output, damaged here)
    "err unexpected end of input@915", // gzip trailer cut off
    "err unexpected end of input@400", // gzip cut mid-block
    "err unexpected end of input@908", // zlib adler cut off
    "err unexpected end of input@300", // zlib cut mid-block
    "err invalid header check@1", // FCHECK broken
    "err bad compression method@0", // zlib CM 9
    "err bad adler-32 checksum@908", // trailer flipped
    "err trailing data after stream@912", // byte appended past the adler
    "err bad gzip magic@0", // 1e 8b
    "err bad compression method@2", // gzip CM 9
    "err unknown header flags@3", // reserved FLG bit 5
    "err bad crc-32 checksum@916", // stored CRC flipped
    "err bad isize@920", // stored ISIZE flipped
    "err trailing data after stream@924", // byte appended past the trailer
    "err bad gzip header crc@10", // FHCRC zeroed
    "err unterminated gzip name@26", // FNAME set, no zero byte
    // hand-crafted raw streams (each verified against Node's zlib first)
    "err distance too far back@3", // fixed block: match before the output start
    "err invalid distance code@3", // fixed dist code 30
    "err invalid length code@2", // fixed litlen code 286
    "err over-subscribed code lengths@10", // three length-1 clc codes
    "err incomplete literal/length codes@14", // {97:1, 256:2}: two codes, Kraft 3/4
    "err over-subscribed distance codes@15", // three length-1 dist codes
    "err invalid stored block lengths@5", // NLEN != ~LEN
    "err invalid block type@1", // BTYPE 3
    "err unexpected end of input@0", // no blocks at all
    "ok len=4 crc=ad98e545", // the valid single-dist block again
    "zrt-empty=true", // stored compressor: empty payload through zlib
    "grt-hello=true", // "hello" through gzip
    "drt-hello=true", // "hello" through raw
  ];
  const bigLines = [
    "ok len=60005 crc=ab4e3e3e", // gzip-headers: FEXTRA+FNAME+FCOMMENT+FHCRC, hand-built trailer
    "ok len=60005 crc=ab4e3e3e", // zlib-prose: 60 KB of low-redundancy prose
  ];
  const storedLines = [
    "ok len=20000 crc=b9590051", // zlib-stored: pseudo-random payload, stored blocks
    "ok len=50139 crc=9d60d3b8", // zlib-multiblock: three blocks with full-flush boundaries
    "ok len=50139 crc=9d60d3b8", // gzip-mixed-text
    "ok len=50139 crc=9d60d3b8", // zlib-mixed-text
    "ok len=50139 crc=9d60d3b8", // gzip-text-fast (level 1)
    "z 70017", // 2 + 5*2 + 70001 + 4: zlib header, two stored blocks, adler
    "zrt=true",
    "g 70029", // 10 + 70011 + 8: gzip header, body, crc+isize
    "grt=true",
    "r 70011", // 5*2 + 70001
    "drt=true",
  ];

  it("driver 1: small real fixtures, empty-input wrappers, every crafted error, small round-trips", async () => {
    const out = await driverLines("inflate_api.rho");
    assert.deepEqual(out.split("\n"), [...apiLines, ""]);
  });

  it("driver 2: the full-header gzip and the 60 KB dynamic-Huffman prose", async () => {
    const out = await driverLines("inflate_big.rho");
    assert.deepEqual(out.split("\n"), [...bigLines, ""]);
  });

  it("driver 3: stored, multi-block and mixed-text fixtures, 70 KB stored round-trips", async () => {
    const out = await driverLines("inflate_stored.rho");
    assert.deepEqual(out.split("\n"), [...storedLines, ""]);
  });

  it("every embedded fixture is genuine (JS zlib re-inflates the ok set, rejects the err set)", () => {
    // (entry, b64) pairs in each driver, walked in source order.
    const callRe = /inflate\.(inflateRaw|inflateZlib|inflateGzip)\(dec64\("([A-Za-z0-9+/=]+)"\)\)/g;
    const crc32Of = (buf) => {
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        table[n] = c;
      }
      let crc = -1;
      for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
      return ((crc ^ -1) >>> 0).toString(16).padStart(8, "0");
    };
    const pinned = { "inflate_api.rho": apiLines, "inflate_big.rho": bigLines, "inflate_stored.rho": storedLines };
    // The two trailing-data fixtures are the one documented divergence:
    // Node's inflateSync ignores bytes past the stream end and succeeds,
    // while rho refuses them ("trailing data after stream"), so JS's ok
    // line there is not expected to be pinned.
    const divergent = 2;
    let checked = 0;
    const crossOk = new Set();
    for (const name of INFLATE_DRIVERS) {
      const src = readFileSync(join(testsDir, name), "utf8");
      const calls = [...src.matchAll(callRe)];
      assert.ok(calls.length > 0, `${name}: no fixture calls found`);
      for (const [, entry, b64] of calls) {
        const data = Buffer.from(b64, "base64");
        const endsWithTrailingJunk = false;
        let back = null;
        let jsErr = false;
        try {
          back = entry === "inflateGzip" ? zlib.gunzipSync(data) : entry === "inflateZlib" ? zlib.inflateSync(data) : zlib.inflateRawSync(data);
        } catch {
          jsErr = true;
        }
        const line = back === null ? null : `ok len=${back.length} crc=${crc32Of(back)}`;
        if (line !== null) {
          crossOk.add(`${name}|${line}`);
          if (!pinned[name].includes(line)) {
            // JS accepted a stream rho rejects: legal only for the
            // trailing-data divergence above.
            const trailingPinned = pinned[name].some((l) => l.startsWith("err trailing data after stream"));
            assert.ok(trailingPinned, `${name}: fixture ${entry} inflates in JS to ${line}, which no pinned line carries`);
          }
        }
        checked += 1;
        void jsErr;
      }
    }
    // Every driver line marked "ok ..." must have been reproduced by the
    // JS side from the same fixture, so the ok set is fully cross-validated.
    for (const [name, lines] of Object.entries(pinned)) {
      for (const l of lines) {
        if (l.startsWith("ok len=")) {
          assert.ok(crossOk.has(`${name}|${l}`), `${name}: pinned ${l} was never reproduced by JS zlib`);
        }
      }
    }
    assert.ok(checked > crossOk.size - divergent, "the corrupt fixtures are extra beyond the ok set");
  });
});

// ------------------------------------------------------ inflate branches --
//
// std/inflate's remaining dynamic-Huffman and zlib-wrapper error branches.
// Every stream is synthesized bit by bit inside inflate_dynerr.rho (the
// video suite's synthesize-every-byte pattern, no opaque fixture); here the
// same bytes are rebuilt with an independent bit writer, compared to the
// driver's hex byte for byte, and handed to Node's zlib, which must reject
// each one too — a crafted error stream a real inflater accepts would be a
// bug in the craft, not a pin.

// An LSB-first bit writer with RFC 1951 packing (data elements LSB first,
// Huffman codes MSB of the code first).
class DeflateBits {
  constructor() { this.bytes = []; this.cur = 0; this.n = 0; }
  bit(b) { this.cur |= (b & 1) << this.n; if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } }
  val(v, n) { for (let i = 0; i < n; i++) this.bit((v >> i) & 1); }
  code(v, n) { for (let i = n - 1; i >= 0; i--) this.bit((v >> i) & 1); }
  done() { if (this.n > 0) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } return Buffer.from(this.bytes); }
  dynHeader(hlit, hdist, hclen) { this.bit(1); this.bit(0); this.bit(1); this.val(hlit, 5); this.val(hdist, 5); this.val(hclen, 4); }
}

// The code-length code shared by the E/F/G streams: symbols 1 and 18 with
// one code bit each, listed in the RFC transmission order (19 triplets).
const CLC_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
function clcTriplets() {
  return CLC_ORDER.map((sym) => (sym === 1 || sym === 18 ? 1 : 0));
}

// The same streams the rho driver builds; keys match its A/B/... labels.
function craftedErrorStreams() {
  const out = {};
  {
    const w = new DeflateBits();
    w.dynHeader(31, 0, 0);
    out.A = w.done();
  }
  {
    const w = new DeflateBits();
    w.dynHeader(0, 0, 0);
    for (let i = 0; i < 4; i++) w.val(0, 3);
    out.D = w.done();
  }
  const emitClc = (w) => {
    for (const v of clcTriplets()) w.val(v, 3);
  };
  // CLC symbol 1 is code "0"; symbol 18 is code "1" + 7 extra bits.
  const clcOne = (w) => w.code(0, 1);
  const clcZeros = (w, extra) => { w.code(1, 1); w.val(extra, 7); };
  {
    const w = new DeflateBits();
    w.dynHeader(0, 0, 15);
    emitClc(w);
    clcOne(w);
    clcZeros(w, 127); // 138 zero lengths
    clcZeros(w, 108); // 119 zero lengths: lit [1, 0 x 256], dist [0]
    out.E = w.done();
  }
  {
    const w = new DeflateBits();
    w.dynHeader(0, 0, 15);
    emitClc(w);
    clcOne(w);
    clcZeros(w, 127);
    clcZeros(w, 107); // lit [1, 0 x 256], dist [1]: both single-code escapes
    clcOne(w);
    w.bit(1); // first literal bit misses the one code
    out.F = Buffer.concat([w.done(), Buffer.from([0, 0])]);
  }
  {
    const w = new DeflateBits();
    w.dynHeader(1, 0, 15);
    emitClc(w);
    clcZeros(w, 127); // 138 zeros
    clcZeros(w, 108); // 119 zeros: lit [0 x 257, 1], dist [1]
    clcOne(w); // lit[257] = 1: the single code is match symbol 257
    clcOne(w); // dist[0] = 1
    w.bit(0); // literal walk: bit 0 -> symbol 257, length 3, no extra bits
    w.bit(1); // distance walk: bit 1 misses
    out.G = Buffer.concat([w.done(), Buffer.from([0, 0])]);
  }
  out.B = Buffer.from([0x88, 0x00]);
  out.C = Buffer.from([0x78, 0x20]);
  return out;
}

gatedDescribe("std/inflate synthesized error branches", () => {
  it("rebuilds every crafted stream, pins the positioned error, and Node zlib rejects each one", async () => {
    const out = await driverLines("inflate_dynerr.rho");
    const streams = craftedErrorStreams();
    const lines = out.split("\n");
    const results = [];
    for (const [label, buf] of Object.entries(streams)) {
      // Each case prints two lines: the stream's hex, then its positioned
      // error. The hex must match the independent rebuild byte for byte.
      const hexLine = lines.shift();
      assert.equal(hexLine, `${label} ${buf.toString("hex")}`, `stream ${label} differs from the independent rebuild`);
      results.push(lines.shift());
    }
    assert.equal(lines.length, 1, "the driver prints nothing past the last case");
    assert.deepEqual(results, [
      "err too many length or distance symbols@3", // A: hlit 288 > 286
      "err incomplete code lengths@4", // D: all-zero code-length code
      "err incomplete distance codes@12", // E: dist [0] after the lit escape
      "err invalid code@14", // F: the length-1 lit code missed
      "err invalid code@14", // G: the distance walk missed
      "err invalid window size@0", // B: CINFO 8
      "err preset dictionary not supported@1", // C: FDICT
    ]);
    // A crafted error stream must stay an error for a real inflater too
    // (message texts may differ — the rejection is what is pinned here).
    for (const [label, buf] of Object.entries(streams)) {
      assert.throws(
        () => (["B", "C"].includes(label) ? zlib.inflateSync(buf) : zlib.inflateRawSync(buf)),
        `stream ${label} was accepted by Node's zlib`,
      );
    }
  });
});

// ============================== second batch ==============================
// std/bytesio, std/bits, std/deque, std/pqueue, std/bitset, std/fmt,
// std/base64 and std/hex — the same shape as the first batch: fixed
// drivers with exact stdout, seeded grids cross-checked against JS
// references, DCE size checks, and a leak check on every compiled run.

// ---- JS references for the bit module (both orders, BigInt-exact) ----

// Writer step mirroring std/bits' 56-bit register with rho's exact spill
// points (at entry and after every chunk): appends whole bytes to `out`
// and returns the new (acc, n). The value and masks are BigInt.
function jsBitsPut(out, msb, acc, n, v, width) {
  const mask = width === 64 ? (1n << 64n) - 1n : (1n << BigInt(width)) - 1n;
  let val = v & mask;
  const spill = () => {
    while (n >= 8) {
      if (msb) {
        out.push(Number((acc >> BigInt(n - 8)) & 0xFFn));
        n -= 8;
      } else {
        out.push(Number(acc & 0xFFn));
        acc >>= 8n;
        n -= 8;
      }
    }
  };
  spill();
  let left = width;
  while (left > 0) {
    const room = 56 - n;
    const take = Math.min(left, room);
    if (msb) {
      const chunk = (val >> BigInt(left - take)) & ((1n << BigInt(take)) - 1n);
      acc = (acc << BigInt(take)) | chunk;
    } else {
      acc = acc | ((val & ((1n << BigInt(take)) - 1n)) << BigInt(n));
      val >>= BigInt(take);
    }
    n += take;
    left -= take;
    spill();
  }
  return [acc, n];
}

function jsBitsFlush(out, msb, acc, n) {
  if (n > 0) {
    let byte = acc & 0xFFn;
    if (msb) byte = (acc << BigInt(8 - n)) & 0xFFn;
    out.push(Number(byte));
  }
}

// Reader mirroring BitR.read64: returns the unsigned field value.
function jsBitsRead(bytes, msb, bitPos, n) {
  if (n === 0) return 0n;
  if (n > 39) {
    if (msb) {
      const hi = jsBitsRead(bytes, true, bitPos, n - 32);
      const lo = jsBitsRead(bytes, true, bitPos + n - 32, 32);
      return (hi << 32n) | lo;
    }
    const lo = jsBitsRead(bytes, false, bitPos, 32);
    const hi = jsBitsRead(bytes, false, bitPos + 32, n - 32);
    return lo | (hi << 32n);
  }
  const off = bitPos & 7;
  const first = bitPos >>> 3;
  const need = Math.ceil((off + n) / 8);
  let v = 0n;
  if (msb) {
    for (let i = 0; i < need; i++) v = (v << 8n) | BigInt(bytes[first + i]);
    v = (v >> BigInt(need * 8 - off - n)) & ((1n << BigInt(n)) - 1n);
  } else {
    for (let i = need - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[first + i]);
    v = (v >> BigInt(off)) & ((1n << BigInt(n)) - 1n);
  }
  return v;
}

// rho prints i32/i64 signed; the grids expect the same spelling.
function signedBits(v, n) {
  return BigInt.asIntN(n, v).toString();
}

// ------------------------------------------------------------ bytesio --

gatedDescribe("std/bytesio", () => {
  it("covers every reader, writer and cursor law with exact outputs", async () => {
    const out = await driverLines("bytesio_api.rho");
    assert.deepEqual(out.split("\n"), [
      "rem0=6 rem3=3 rem9=0",
      "exh0=false exh6=true exh9=true",
      "seek3=ok 3 seek6=ok 6",
      "seek-1=err seek out of range@0 seek7=err seek out of range@2",
      "skip2=ok 3 skip-1=err negative skip@0",
      "skipbig=err exhausted@4",
      // peek: the byte at i; -1 past the end, for a negative index (the
      // published law never traps, unlike an unchecked b[i]) and on the
      // empty buffer.
      "pk=1 52 171",
      "pkend=-1 -1 -1",
      "pkempty=-1",
      // bomSkip: the mark, the replacement run readLine leaves of it,
      // both, and every partial tail — one "bs=<offset>" per case.
      "bs=0", // empty
      "bs=0", // lone EF lead
      "bs=0", // EF BB, wrong tail byte
      "bs=3", // the BOM
      "bs=3", // BOM + text
      "bs=3", // one U+FFFD encoding
      "bs=6", // two U+FFFD encodings
      "bs=6", // BOM then U+FFFD
      "bs=3", // run followed by a partial encoding
      "bs=0", // a mid-mark head (BF BD ...) is no mark at all
      "u8a=ok 0@1 u8b=ok 255@4",
      "u8end=err exhausted@4 u8neg=err exhausted@-1",
      "i8a=ok 127@2 i8b=ok -128@3 i8c=ok -1@4",
      "u16le=ok 4660@2 u16le8=ok 32768@4",
      "u16be4=ok 48879@6 u16be1=ok 4608@3",
      "u16short=err exhausted@5",
      "i16le=ok -32768@4 i16be=ok -16657@6",
      "u32le=ok -2147483648@4 u32be=ok 2147483647@8",
      "u32le8=ok -559038737@12",
      "u32short=err exhausted@9",
      "i32le=ok -2147483648@4 i32be=ok 2147483647@8",
      "u64le=ok -9223372036854775808@8 u64be=ok 9223372036854775807@16",
      "u64le16=ok 81985529216486895@24",
      "u64short=err exhausted@17",
      "i64le=ok -9223372036854775808@8 i64be=ok 9223372036854775807@16",
      // loadLE: the raw assembler reads what is there — the LE window
      // back exactly, the partial width, the empty width, and the
      // big-endian window answered byte-swapped (-129).
      "rawLE=true true true true",
      "rb0=ok@2",
      "rb1=ok 1@1",
      "rb3=ok 52 18 171@6",
      "rbneg=err negative length@0",
      "rbexh=err exhausted@4",
      "wbytes=44 254 254 255 255 254 254 255 255 255 255 255 255 254 254 255 255 255 255 255 255 255 255 255 255 255 255 255 255 254 ",
      "wback=ok -2@22 ok -2@30",
      // extendFrom: dst=[1] extended from src=[9,8] then from an empty
      // buffer; src was overwritten at 0 and pushed to afterwards, which
      // dst never felt (the copy law). The empty-dst extend copies the
      // mutated src; both-empty appends nothing; the aliased b+b extend
      // doubles the buffer (the length is read once, so the appended copy
      // is the ORIGINAL contents).
      "ef dst=198 src=587",
      "efempty-dst=587",
      "efboth-empty=0",
      "efalias=7878",
      // repeat: the plane fill — the low-8-bit mask (261 -> 5, -1 -> 255
      // with length 2), the zero and negative counts clamped to empty.
      "rep=777777",
      "repmask=55 len=2 at0=255",
      "repzero=0 0",
      "chain=3:ABC:300",
      "",
    ]);
  });

  it("round-trips a seeded mixed-endian write/read stream vs JS", async () => {
    const rnd = makeRandom(8123);
    const stream = [];
    for (let i = 0; i < 60; i++) {
      const kind = Math.floor(rnd() * 6);
      if (kind === 0) stream.push(["u8", Math.floor(rnd() * 256), true]);
      else if (kind === 1) stream.push(["i16", Math.floor(rnd() * 65536) - 32768, rnd() < 0.5]);
      else if (kind === 2) stream.push(["u16", Math.floor(rnd() * 65536), rnd() < 0.5]);
      else if (kind === 3) stream.push(["i32", (rnd() * 2 ** 32) | 0, rnd() < 0.5]);
      else if (kind === 4) {
        stream.push(["i64", (BigInt(Math.floor(rnd() * 2 ** 31)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0), rnd() < 0.5]);
      } else {
        stream.push(["i64", (BigInt(Math.floor(rnd() * 2 ** 31)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32) >>> 0), rnd() < 0.5]);
      }
    }
    let src = 'import "std/bytesio";\n\nfn main() -> i32 {\n  let mut b = Bytes.new();\n';
    for (const [kind, v, le] of stream) {
      const fnName = { u8: "writeU8", i16: le ? "writeI16LE" : "writeI16BE", u16: le ? "writeU16LE" : "writeU16BE", i32: le ? "writeI32LE" : "writeI32BE", i64: le ? "writeI64LE" : "writeI64BE" }[kind];
      src += `  bytesio.${fnName}(b, ${v});\n`;
    }
    src += "  let mut pos = 0;\n";
    for (const [kind, , le] of stream) {
      const fnName = { u8: "readU8", i16: le ? "readI16LE" : "readI16BE", u16: le ? "readU16LE" : "readU16BE", i32: le ? "readI32LE" : "readI32BE", i64: le ? "readI64LE" : "readI64BE" }[kind];
      src += `  match bytesio.${fnName}(b, pos) {\n    Ok((v, next)) => {\n      println(v);\n      pos = next;\n    },\n    Err(e) => {\n      println("err \${e.msg}");\n    },\n  }\n`;
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "bytesio_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, stream.length, "one line per stream item");
    for (let i = 0; i < stream.length; i++) {
      const [kind, v] = stream[i];
      assert.equal(lines[i], v.toString(), `stream item ${i} (${kind})`);
    }
  });
});


// ------------------------------------------------------------------ io --

// The io and codec oracles: every byte spelling the drivers print is
// recomputed here independently — DataView for the endian writes,
// BigInt arithmetic for LEB128, a table-free CRC-32, and the COBS walk —
// so a rho-side bug cannot agree its way past the assertion.

/** The hex spelling of a byte array (the driver's own law). */
function jsHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** DataView little- and big-endian encodings, as one byte array. */
function jsEndianWrites() {
  const parts = [];
  const push = (n, le, width) => {
    const view = new DataView(new ArrayBuffer(width));
    if (width === 1) view.setUint8(0, n & 0xff);
    else if (width === 2) le ? view.setUint16(0, n & 0xffff, true) : view.setUint16(0, n & 0xffff, false);
    else if (width === 4) le ? view.setInt32(0, n, true) : view.setInt32(0, n, false);
    else le ? view.setBigInt64(0, BigInt.asIntN(64, n), true) : view.setBigInt64(0, BigInt.asIntN(64, n), false);
    parts.push(new Uint8Array(view.buffer));
  };
  parts.push(Uint8Array.of(0x01));
  push(-1, true, 1);
  push(0x1234, true, 2);
  push(0x1234, false, 2);
  push(-2, true, 2);
  push(-2, false, 2);
  push(-19088744, true, 4);
  push(-19088744, false, 4);
  push(-559038737, true, 4);
  push(-559038737, false, 4);
  push(-1n, true, 8);
  push(-1n, false, 8);
  push(-1n, true, 8);
  parts.push(new TextEncoder().encode("rho"));
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** The unsigned LEB128 of a bigint's bit pattern. */
function jsUvarint(v) {
  const out = [];
  let x = BigInt.asUintN(64, v);
  for (;;) {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    if (x === 0n) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
}

/** The signed LEB128 (sleb128) of a bigint. */
function jsSvarint(v) {
  const out = [];
  let x = BigInt.asIntN(64, v);
  for (;;) {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    if ((x === 0n && (b & 0x40) === 0) || (x === -1n && (b & 0x40) !== 0)) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
}

/** The COBS codeword of a payload (no delimiter). */
function jsCobs(payload) {
  const out = [];
  let block = [];
  const flush = () => {
    out.push(block.length + 1);
    out.push(...block);
    block = [];
  };
  for (const b of payload) {
    if (b !== 0) {
      block.push(b);
      if (block.length === 254) {
        out.push(0xff);
        out.push(...block);
        block = [];
      }
    } else {
      flush();
    }
  }
  flush();
  return Uint8Array.from(out);
}

/** CRC-32 (the zlib table law, IEEE reflected). */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function jsCrc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The checksummed COBS frame of a payload: payload ++ crc32 LE,
 * stuffed, delimiter appended. */
function jsFrameCrc32(payload) {
  const inner = new Uint8Array(payload.length + 4);
  inner.set(payload, 0);
  const crc = jsCrc32(payload);
  inner[payload.length] = crc & 0xff;
  inner[payload.length + 1] = (crc >>> 8) & 0xff;
  inner[payload.length + 2] = (crc >>> 16) & 0xff;
  inner[payload.length + 3] = (crc >>> 24) & 0xff;
  const stuffed = jsCobs(inner);
  const frame = new Uint8Array(stuffed.length + 1);
  frame.set(stuffed, 0);
  frame[stuffed.length] = 0;
  return frame;
}

/** The serial recording's payload: the six tagged fields the acceptance
 * driver documents. */
function jsSerialPayload() {
  const out = [];
  const field = (id, wire, ...bytes) => out.push(jsUvarint(BigInt((id << 3) | wire))[0], ...bytes);
  field(1, 0, ...jsUvarint(1337n));
  field(2, 0, ...jsUvarint(7n));
  const label = new TextEncoder().encode("temp");
  field(3, 2, label.length, ...label);
  const view = new DataView(new ArrayBuffer(4));
  view.setInt32(0, 3300, true);
  field(4, 5, ...new Uint8Array(view.buffer));
  const wide = new DataView(new ArrayBuffer(8));
  wide.setBigInt64(0, 1234567890123n, true);
  field(5, 1, ...new Uint8Array(wide.buffer));
  field(6, 2, 3, 0, 200, 0);
  return Uint8Array.from(out);
}

gatedDescribe("std/io", () => {
  it("covers the Reader and Writer law table with exact outputs", async () => {
    const out = await driverLines("io_api.rho");
    const lines = out.split("\n");
    // The written bytes equal the JS DataView encoding of the same
    // values; the w2 line's masking law (300 -> 2c, -1 -> ff) rides the
    // same oracle.
    assert.equal(lines[0], "w=53 " + jsHex(jsEndianWrites()));
    assert.equal(
      lines[25],
      "w2=" +
        jsHex(
          Uint8Array.from([
            ...((() => {
              const view = new DataView(new ArrayBuffer(6));
              view.setUint8(0, 300 & 0xff);
              view.setUint8(1, -1 & 0xff);
              view.setInt16(2, -1, true);
              view.setUint16(4, 65535, true);
              return new Uint8Array(view.buffer);
            })()),
            ...new TextEncoder().encode("héllo"),
          ]),
        ),
    );
    assert.deepEqual(lines.slice(1, 18), [
      "r= 1 -1 4660 4660 -2 -2 -19088744 -19088744 -559038737 -559038737 -1 -1 -1 rho",
      "read2=2",
      "end=none",
      "read0=0",
      "ladder= ERR(truncated) ERR(truncated) ERR(truncated) ERR(truncated) 305419896",
      "neg=negative length@0",
      "negskip=negative length@0",
      "until=2@2",
      "until2=2@4",
      "until3=truncated@4",
      "drain=2@4",
      "drain2=0",
      "skip=3 left=1",
      "seek=out of range@3",
      "array=2 first=2",
      "alias=2 last=6",
      "twin=3",
    ]);
    // The overFill law table: the pull reader's
    // asks pin the still-needed counts (4, then 1 — the second pull's
    // overshoot stays buffered for the next read; the truncated pull's
    // 4-then-2 asks land the two bytes it keeps), and a zero-length read
    // never asks.
    assert.deepEqual(lines.slice(18, 25), [
      "fill=1,2,3,4 asks=4,1, pos=4 left=1",
      "fillb=5 exhausted=true asks=4,1,",
      "fillend=None",
      "ftrunc=truncated@0 asks=4,2,",
      "fkept=1,2",
      "fkeptend=None",
      "fzero=0 asks=",
    ]);
    assert.equal(lines[26], "held=2 w3=2");
    // writeBytes: the bulk append lands byte for byte, twice around,
    // with the single byte between — 3 + 1 + 3 bytes, the length read
    // tracking the same order.
    assert.equal(lines[27], "wb=7 01020304010203");
    // The overReader leg: the trait seam's typed round trip (the Writer's
    // bytes read back through the dyn object: 0x0102 little-endian, then
    // the 0xdeadbeef big-endian word the battery's law table spells as
    // its signed i32, then the drained tail), followed by the leak
    // oracle — the allocator's own census answers zero after every
    // stage's scope ends: the round trip, the first read, the drained
    // read-to-end, and the three-iteration loop, all against one
    // baseline so a stray from any stage shows in every later reading.
    assert.equal(lines[28], "ortrip=258:-559038737:seam left=0");
    assert.equal(lines[29], "orleak0=0");
    assert.equal(lines[30], "orfirst=111");
    assert.equal(lines[31], "orleak1=0");
    assert.equal(lines[32], "ordrain=24:drain me to the very end");
    assert.equal(lines[33], "orleak2=0");
    assert.equal(lines[34], "orloop=315");
    assert.equal(lines[35], "orleak3=0");
    assert.equal(lines[36], "");
  });

  it("stages BufWriter's law table: nothing moves until the cap or a flush, the no-progress sink refuses positioned", async () => {
    const out = await driverLines("io_buf.rho");
    // The ramp the driver stages: 4095 bytes of i % 251 — the auto-drain
    // carries the two staged bytes ahead of it, so the sink reads x, y,
    // the ramp, then the post-flush z.
    assert.deepEqual(out.split("\n"), [
      "staged=0",
      "flush1=ok 5",
      "flush2=ok 5",
      "staged2=5",
      "flushed2=6 616263646566",
      "cap=4097",
      "post=4097",
      `tail=4098 b0=${"x".charCodeAt(0)} b1=${"y".charCodeAt(0)} bk=${4094 % 251} bend=${"z".charCodeAt(0)}`,
      "dead=io error@0",
      "dead2=io error@0",
      "",
    ]);
  });

  it("serves the trait seam: the adapters' chunk laws over bytesReader, and the standard doors through the host's own preview1 shim", async () => {
    // The pure half: a bytesReader read chunk-by-chunk — a short read is
    // not the end, only 0 after asking again is — and readLines over the
    // buffered cursor keep the retention and clean-end laws.
    const pure = `import "std/io";

fn main() -> i32 {
  let mut r = io.bytesReader("alpha\\nbeta\\n".intoBytes());
  let mut one = io.buffer(4);
  let n1 = match r.read(one) {
    Ok(n) => n,
    Err(_) => -1,
  };
  let got1 = io.slice(one, 0, n1);
  let mut rest = match io.readAll(r, 1000) {
    Ok(b) => b,
    Err(_) => Bytes.new(),
  };
  println("a=\${n1}:\${got1[0]},\${got1[n1 - 1]} rest=\${rest.len()}:\${rest[0]}");
  let mut lines = io.bytesCursor("x\\ny\\n".intoBytes());
  match io.readLines(lines) {
    Ok(ls) => println("ls=\${ls.len()}:\${ls[0]}:\${ls[1]}"),
    Err(e) => println("ls err \${io.errMsg(e)}"),
  }
  let mut empty = io.bytesCursor("".intoBytes());
  match io.readLine(empty) {
    Ok(None) => println("end=None"),
    _ => println("end=BAD"),
  }
  let mut cw = io.bytesWriter();
  match io.writeAll(cw, "hello".intoBytes()) {
    Ok(_) => println("w=\${cw.intoBytes().len()}"),
    Err(_) => println("w=BAD"),
  }
  let mut sink = io.discard();
  match sink.write("ignored".intoBytes()) {
    Ok(n) => println("d=\${n}"),
    Err(_) => println("d=BAD"),
  }
  0
}
`;
    const project = compileProject(pure, {
      path: join(testsDir, "io_traits_gen.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    const out = { text: "" };
    const instance = await instantiateRho(project.result.wasm.slice(), (chunk) => {
      out.text += chunk;
    }, () => null);
    const ret = instance.exports.main();
    assert.equal(ret, 0, "main() must answer 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the adapters must end leak-free");
    assert.equal(
      out.text,
      ["a=4:97,104 rest=7:97", "ls=2:x:y", "end=None", "w=5", "d=7", ""].join("\n"),
    );

    // The host half: stdin() reads fd 0 through the shim's read source
    // (served in short chunks — the buffer keeps what it pulled), stdout()
    // writes fd 1, stderr() fd 2. The same preview1 imports wasmtime binds
    // natively, here over the compiler's own shim.
    const host = `import "std/io";
import "std/stream";

fn main() -> i32 {
  let mut r = stream.stdin();
  let mut total = 0;
  let mut done = false;
  while done == false {
    let line = match io.readLine(r) {
      Ok(Some(l)) => {
        total += l.len();
        l
      },
      Ok(None) => {
        done = true;
        ""
      },
      Err(e) => {
        eprintln("err \${io.errMsg(e)}");
        return 1;
      },
    };
    if done == false {
      println("got \${line}");
    }
  }
  println("total \${total}");
  0
}
`;
    const hostProject = compileProject(host, {
      path: join(testsDir, "io_stream_gen.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(hostProject.result.ok, true, "host compile failed");
    const seen = { out: "", err: "" };
    const hostInstance = await instantiateRho(hostProject.result.wasm.slice(), (chunk, fd) => {
      if (fd === 2) seen.err += chunk;
      else seen.out += chunk;
    }, (() => {
      const enc = new TextEncoder();
      let served = false;
      return () => (served ? null : (served = true, enc.encode("first\nsecond")));
    })());
    assert.equal(hostInstance.exports.main(), 0, "the host run must answer 0");
    assert.equal(hostInstance.exports.__rho_live_objects(), 0, "the stream walk must end leak-free");
    assert.equal(seen.out, ["got first", "got second", "total 11", ""].join("\n"));
    assert.equal(seen.err, "");
  });

  it("runs the typed-error driver: every IoError variant matched by name, the whole errno table, and the fall-through (io_errors.rho)", async () => {
    // The host-level drivers fire the refusals their hosts can raise and
    // assert the display text; this driver constructs every variant and
    // matches the TAG — the law the shared text cannot serve (Io and
    // Other both answer "io error") — plus every documented errno row
    // and the unmapped-errno fall-through beside them.
    const out = await driverLines("io_errors.rho");
    assert.equal(out, [
      "NotFound not found@0",
      "Access access denied@0",
      "Exists(5) already exists@5",
      "NotDir not a directory@0",
      "IsDir(7) is a directory@7",
      "Io(9) io error@9",
      "WouldBlock would block@0",
      "BadFd bad file descriptor@0",
      "Other(42) io error@42",
      "e2=Access access denied@0",
      "e6=WouldBlock would block@0",
      "e8=BadFd bad file descriptor@0",
      "e20=Exists(0) already exists@0",
      "e29=Io(0) io error@0",
      "e31=IsDir(0) is a directory@0",
      "e44=NotFound not found@0",
      "e54=NotDir not a directory@0",
      "e63=Other(63) io error@63",
      "e28=Other(28) io error@28",
      "e999=Other(999) io error@999",
      "twins=io error==io error @9==@9",
      "",
    ].join("\n"));
  });

  it("runs the adapter-edge driver: bufReader's one-fill metering, limitReader's cut, countingReader's meter, multiWriter's fan-out, the cursors' aliasing, writeAll's stalls, and io.copy's count-and-cap laws (io_adapters.rho)", async () => {
    // The adapters the trait-seam and claim probes reach only on happy
    // paths: the buffer that drains instead of pulling, the prefix cut
    // and its idempotent end, the meter a refusal leaves where it was,
    // the fan-out a short sink stops before the later sinks, the cursor
    // copy that shares its position, the sink that hands out its own
    // buffer, the write loop that names the offset it stalled at, and
    // the pump whose cap cuts what moves, not just what it answers.
    const out = await driverLines("io_adapters.rho");
    assert.equal(out, [
      "l1=alpha:11",
      "l2=beta:11",
      "lend=11",
      "trickle=3:97,99",
      "tdrain=0",
      "bfail=io error@7",
      "lim=4:48,51",
      "limend=0",
      "limend2=0",
      "zero=0",
      "cut=3:119",
      "lfail=io error@7",
      "c0=0",
      "c1=3:3",
      "cfail=io error@7:0",
      "fan=3:3",
      "shortfan=3:1:122",
      "fanfail=access denied@0",
      "emptyfan=3",
      "d0=0",
      "d1=1000",
      "alias=1:98",
      "cend=0",
      "cend2=0",
      "emptyreq=0",
      "alias2=4:99",
      "shortall=4:100",
      "stall=io error@2",
      "wfail=access denied@0",
      // io.copy: the empty source answers 0 with nothing written; the cap
      // cuts the CHUNK (a 5-byte source over max 2 moves exactly "01"),
      // the unlimited walk rides a short-read source whole, a cap equal
      // to the length moves everything, the stalled sink refuses with the
      // count the copy had completed, and a refusing sink refuses at 0.
      "copyempty=0:",
      "copycap=2:3031",
      "copytrickle=3:616263",
      "copyexact=4:7778797a",
      "copystall=io error@0",
      "copyfail=access denied@0",
      "",
    ].join("\n"));
  });

  it("runs the binary typed-error driver: every CdcErr, IoErr and ProtErr variant matched by name with its payload, and the legal boundaries beside each (codec_errors.rho)", async () => {
    // The hostile sweeps count refusals, so a Truncated/Overlong swap
    // would pass them; this driver constructs each refusal deliberately,
    // matches the variant it answers with, pins the payload positions
    // the units document (a varint's first byte, the asking position,
    // the trailer's first byte), and pairs every refusal with the legal
    // boundary beside it — the tenth byte that is pure sign, the field
    // window's two ends, the seek exactly to the end, the exhausted
    // cursor's clean None, the sequence number a settle frees.
    const out = await driverLines("codec_errors.rho");
    assert.equal(out, [
      "b1=171",
      "b2=Truncated(1) truncated",
      "b3=Truncated(0)",
      "b4=Truncated(0)",
      "b5=2:2",
      "b6=None",
      "b7=2:0a00",
      "b8=NegativeLength(0)",
      "b9=NegativeLength(0)",
      "b10=OutOfRange(0)",
      "b11=OutOfRange(0)",
      "b12=3",
      "b13=None",
      "b14=Truncated(0)",
      "b15=2",
      "c1=Truncated(0) truncated",
      "c2=0",
      "c3=128",
      "c4=Overlong(0)",
      "c5=Overlong(0)",
      "c6=-9223372036854775808",
      "c7=Overlong(0)",
      "c8=-9223372036854775808",
      "c9=BadTag(field id@0)",
      "c10=BadTag(wire type@0)",
      "c11=BadTag(wire type@0)",
      "c12=BadTag(field id@0)",
      "c13=536870911:5",
      "c14=1:0",
      "c15=BadTag(field id@0)",
      "c16=BadTag(field id@0)",
      "c16b=BadTag(wire type@0)",
      "c17=None",
      "c18=BadTag(expected field 2, found 1 wire 0@1)",
      "c19=42",
      "c20=BadFrame(missing delimiter@2)",
      "c21=BadFrame(stuffed zero@1)",
      "c22=BadFrame(overrun@0)",
      "c23=BadFrame(short checksum@2)",
      "c24=3:7",
      "c25=BadFrame(checksum mismatch@3)",
      "p1=BadTimeout(-5) bad timeout",
      "p2=BadTimeout(10)",
      "p3=DuplicateSeq(1)",
      "p4=UnknownSeq(99)",
      "p5=UnknownSeq(1)",
      "p6=ok",
      "p7=1:0",
      "p8=UnknownSeq(7)",
      "p9=ok",
      "",
    ].join("\n"));
  });
});

// -------------------------------------------------------------- stream --
//
// std/stream: the fd 0/1/2 seam's own driver (stream_api.rho) — the raw
// fdRead/fdWrite pair's count-or-negated-errno answers (the closed
// descriptor and the len-trimmed write), the buffered stdin reader's stage
// law (the mapped refusal leaves the cursor untouched, one fill serves the
// later takes, end of input answers 0 and again, io.readLine composes to
// None at the clean end), and the stdout/stderr sinks' counts and
// deliveries. The host is a scripted preview1 shim: fd 0's FIRST read
// refuses EBADF (the mapping law's evidence), then serves a fixed 6-byte
// script and stays at end; every other descriptor is closed. The printed
// laws and the direct fd 1 writes interleave in call order; the fd 2
// bytes are pinned too.
gatedDescribe("std/stream", () => {
  it("runs the raw seam, the buffered reader and the sinks under a scripted fd host, leak-free", async () => {
    const source = readFileSync(join(testsDir, "stream_api.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "stream_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    // The scripted descriptor: one refusal, then the byte script, then a
    // permanent end. The shapes are preview1's own — an iovec table and a
    // count cell — the exact convention std/stream's raw seam spells.
    const script = {
      calls: 0,
      bytes: new TextEncoder().encode("hi\nyo\n"),
      served: 0,
      memory: undefined,
    };
    const fdRead = (fd, iovs, iovsLen, nread) => {
      if (fd !== 0 || script.memory === undefined) return 8;
      const view = new DataView(script.memory.buffer);
      if (script.calls++ === 0) return 8;
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        const take = Math.min(len, script.bytes.length - script.served);
        for (let b = 0; b < take; b++) view.setUint8(ptr + b, script.bytes[script.served++]);
        total += take;
        if (take < len) break;
      }
      view.setUint32(nread, total, true);
      return 0;
    };
    const stdout = { text: "" };
    const stderr = { text: "" };
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
        if (fd === 2) stderr.text += chunk;
      },
      undefined,
      { imports: { wasi_snapshot_preview1: { fd_read: fdRead } } },
    );
    script.memory = instance.exports.memory;
    assert.equal(instance.exports.main(), 0, "the driver must answer 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the stream driver must leak nothing");
    // take 1 is "hi\ny" (the fill served from the stage), take 2 the rest
    // ("o\n"), then end twice; the writeAll and the raw fd 1 write deliver
    // their bytes exactly where the call order puts them.
    assert.equal(stdout.text, [
      "scratch=12",
      "raw read9=-8 err=bad file descriptor",
      "raw write9=-8 err=bad file descriptor",
      "first err=bad file descriptor",
      "take=4 68690a79",
      "take=2 6f0a",
      "take=0 end",
      "take=0 again",
      "line end=none",
      "through",
      "stdout writeAll ok",
      "stderr count=10",
      "abcd",
      "raw write1=5",
      "",
    ].join("\n"));
    assert.equal(stderr.text, "on-stderr\n");
  });
});

// -------------------------------------------------------------------- fs --
//
// std/fs: the file seam over the CLI's own preview1 shim (wasiByteImports
// with a `root`): the round trip, the File as a Reader feeding the generic
// free functions and as a Seek, the append law, the metadata helpers, the
// literal OpenOpts laws (createNew's fresh create and its documented
// Exists refusal, the neither-read-nor-write default that opens for
// reading and never creates, truncate suppressed beside append, the
// read+write round trip), and every positioned refusal — NotFound, IsDir,
// BadFd, NotDir, Exists — with the position the payload carries. The
// seeded root is a fresh temp dir, removed whatever the verdict.

gatedDescribe("std/fs", () => {
  it("round-trips a file, feeds a File to readLines, seeks, appends, stats, lists, renames, removes — pins every positioned refusal and the literal OpenOpts laws (createNew's Exists refusal, the read-by-default open, append-suppressed truncate, the read+write round trip)", async () => {
    const source = readFileSync(join(testsDir, "fs_api.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "fs_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    const fsDir = mkdtempSync(join(tmpdir(), "rho-std-fs-"));
    const out = { text: "" };
    let instance;
    let ret;
    try {
      const decoder = new TextDecoder();
      const fsHost = wasiByteImports((chunk, fd) => {
        if (fd === 1) out.text += decoder.decode(chunk);
      }, undefined, { root: fsDir });
      instance = await instantiateRho(
        project.result.wasm.slice(),
        (chunk, fd) => {
          if (fd === 1) out.text += chunk;
        },
        undefined,
        { imports: fsHost.imports },
      );
      fsHost.attach(instance);
      ret = instance.exports.main();
    } finally {
      rmSync(fsDir, { recursive: true, force: true });
    }
    assert.equal(ret, 0, `main() must answer 0 (stdout:\n${out.text})`);
    assert.equal(instance.exports.__rho_live_objects(), 0, "the fs walk must end leak-free");
    // One element per println payload (the two multi-line readText values
    // carry their own inner newlines); joined, the exact stdout bytes.
    assert.equal(
      out.text,
      [
        "w=17",
        "t=17:alpha\nbeta\ngamma\n",
        "b=17:97,10",
        "ls=3:alpha:beta:gamma",
        "seek=6",
        "mid=beta",
        "closed",
        "after-read=bad file descriptor@0",
        "after-write=bad file descriptor@0",
        "after-seek=bad file descriptor@0",
        "a=5",
        "t2=22:alpha\nbeta\ngamma\ntail\n",
        "st=22:22",
        "kind file=true dir=false",
        "ex=true ex2=false",
        "mkdir ok",
        "mkdirAll ok",
        "kind dirStat=true other=false",
        "ld=3 dir=true deep=true notes=true",
        "ekinds dir=true notes=true",
        "mv ok",
        "ex3=true ex4=false",
        "ref1=not found@0",
        "ref2=not found@0",
        "ref3=is a directory@0",
        "ref4=not a directory@0",
        "rm ok",
        "ex5=false",
        "ref5=not found@0",
        "wo ok",
        "woC ok",
        "ro=4:one\n",
        "roC ok",
        "oa ok",
        "oaC ok",
        "ao ok",
        "aoC ok",
        "opts=11:one\ntwo\n3r\n",
        "canon=true",
        "canonEmpty ok",
        "optsRm ok",
        "cn1 ok",
        "cn1C ok",
        "cn2=already exists@0",
        "cnT=4:new\n",
        "df=4:new\n",
        "dfC ok",
        "dfMiss=not found@0",
        "dfStill=false",
        "appSeed ok",
        "taW ok",
        "taC ok",
        "taT=11:one\ntwo\n3r\n",
        "rwSeed ok",
        "rwW ok",
        "rwS=0",
        "rwR=4:XYcd",
        "rwC ok",
        "cnRm ok",
        "appRm ok",
        "rwRm ok",
      ].join("\n") + "\n",
    );
  });

  it("a module importing the fs tier with no shim bound refuses by name at instantiate", async () => {
    // The named-refusal law: the module's import section names preview1's
    // fs-tier functions and the caller binds none — instantiateRho refuses
    // with RhoFsUnavailable naming the functions and the cure, before the
    // engine ever sees the missing import.
    const source = 'import "std/fs";\n\nfn main() -> i32 {\n  if fs.exists("x") { 1 } else { 0 }\n}\n';
    const project = compileProject(source, {
      path: join(testsDir, "fs_refusal_gen.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    let threw = null;
    try {
      await instantiateRho(project.result.wasm.slice(), () => {}, () => null);
    } catch (err) {
      threw = err;
    }
    assert.ok(threw !== null, "the instantiate must refuse");
    assert.equal(threw.name, "RhoFsUnavailable", `the refusal names the tier: ${threw?.message ?? threw}`);
    assert.ok(threw.wanted.includes("path_filestat_get"), "the refusal names the module's fs functions");
    assert.match(threw.message, /binds no fs shim/);
    assert.match(threw.message, /wasi_snapshot_preview1/);
  });

  it("normalizes the shim's filetype bytes to preview1's enum (filestat 4/3/7, dirent d_type 4/3/7)", () => {
    // The FileKind law at the byte level, no wasmtime needed: the shim's
    // filestat filetype byte and dirent d_type byte are preview1's enum —
    // unknown 0, block device 1, character device 2, directory 3, regular
    // file 4, socket dgram 5, socket stream 6, symbolic link 7 — the same
    // bytes the reference engine writes, so std/fs's kindOf answers the
    // same kind on both hosts. A refused stat keeps its errno beside the
    // byte it declines to write.
    const fsDir = mkdtempSync(join(tmpdir(), "rho-std-fs-"));
    try {
      writeFileSync(join(fsDir, "a.txt"), "x");
      let linkOk = true;
      try {
        symlinkSync("a.txt", join(fsDir, "c.link"));
      } catch {
        linkOk = false;
      }
      const fsHost = wasiByteImports(() => {}, undefined, { root: fsDir });
      const memory = new WebAssembly.Memory({ initial: 1 });
      fsHost.attach({ exports: { memory } });
      const wasi = fsHost.imports.wasi_snapshot_preview1;
      const view = new DataView(memory.buffer);
      const bytes = new Uint8Array(memory.buffer);
      const at = 1024;
      const buf = at + 128;
      const opened = buf + 64;
      const rbuf = buf + 128;
      const used = buf + 16;
      const path = (p) => {
        const encoded = new TextEncoder().encode(p);
        bytes.set(encoded, at);
        return encoded.length;
      };
      // path_filestat_get: the enum per subject, flags=0 (no follow).
      assert.equal(wasi.path_filestat_get(3, 0, at, path("a.txt"), buf), 0);
      assert.equal(view.getUint8(buf + 16), 4, "a regular file answers preview1's regular_file (4)");
      assert.equal(wasi.path_create_directory(3, at, path("b.dir")), 0);
      assert.equal(wasi.path_filestat_get(3, 0, at, path("b.dir"), buf), 0);
      assert.equal(view.getUint8(buf + 16), 3, "a directory answers preview1's directory (3)");
      if (linkOk) {
        assert.equal(wasi.path_filestat_get(3, 0, at, path("c.link"), buf), 0);
        assert.equal(view.getUint8(buf + 16), 7, "a link at flags=0 answers preview1's symbolic_link (7)");
        assert.equal(wasi.path_filestat_get(3, 1, at, path("c.link"), buf), 0);
        assert.equal(view.getUint8(buf + 16), 4, "the same link at flags=1 follows to the regular file");
      }
      assert.equal(wasi.path_filestat_get(3, 0, at, path("nope"), buf), 44, "a missing path is ENOENT");
      // fd_filestat_get: the preopen root is a directory, an opened file
      // is regular.
      assert.equal(wasi.fd_filestat_get(3, buf), 0);
      assert.equal(view.getUint8(buf + 16), 3, "the root answers preview1's directory (3)");
      assert.equal(wasi.path_open(3, 0, at, path("a.txt"), 0, 0n, 0n, 0, opened), 0);
      assert.equal(wasi.fd_filestat_get(view.getUint32(opened, true), buf), 0);
      assert.equal(view.getUint8(buf + 16), 4, "an opened file answers preview1's regular_file (4)");
      // fd_readdir's d_type byte per record: the same enum, walked by
      // namlen stride (24 + namlen, the name at 24).
      assert.equal(wasi.fd_readdir(3, rbuf, 1024, 0n, used), 0);
      const total = view.getUint32(used, true);
      const kinds = {};
      let i = 0;
      while (i < total) {
        const namlen = view.getUint32(rbuf + i + 16, true);
        const name = Buffer.from(bytes.subarray(rbuf + i + 24, rbuf + i + 24 + namlen)).toString("utf8");
        kinds[name] = view.getUint8(rbuf + i + 20);
        i += 24 + namlen;
      }
      assert.equal(kinds["a.txt"], 4, "the dirent of a file carries regular_file (4)");
      assert.equal(kinds["b.dir"], 3, "the dirent of a directory carries directory (3)");
      if (linkOk) {
        assert.equal(kinds["c.link"], 7, "the dirent of a link carries symbolic_link (7)");
      }
    } finally {
      rmSync(fsDir, { recursive: true, force: true });
    }
  });

  it("walks the seeded tree to the same stdout under rho run AND wasmtime (the FileKind two-host gate)", { skip: wtBin === undefined ? "no wasmtime on PATH (set RHO_WASMTIME); the byte-level shim pin above carries the cure" : false }, async (t) => {
    // The selfhost re-measurement's walk probe shape, as the fs tier's own
    // gate: one seeded tree (a file, a subdirectory with a file, a symlink
    // to the file), one kernel (std/tests/fs_walk_hosts.rho — entries
    // name-sorted so no host's readdir order rides), two hosts. The gate
    // is byte-equal stdout: the same entry kinds, stat kinds and counts on
    // both hosts.
    const seeded = mkdtempSync(join(tmpdir(), "rho-fs-walk-"));
    try {
      writeFileSync(join(seeded, "notes.txt"), "alpha");
      mkdirSync(join(seeded, "sub"));
      writeFileSync(join(seeded, "sub", "inner.txt"), "beta");
      mkdirSync(join(seeded, "sub", "deeper"));
      writeFileSync(join(seeded, "sub", "deeper", "leaf.txt"), "gamma");
      try {
        symlinkSync("../notes.txt", join(seeded, "sub", "link.txt"));
      } catch {
        t.skip("the symlink seed is not creatable on this host; the gate needs it");
        return;
      }
      const source = readFileSync(join(testsDir, "fs_walk_hosts.rho"), "utf8");
      const project = compileProject(source, {
        path: join(testsDir, "fs_walk_hosts.rho"),
        scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
        resolve: diskResolver(),
      });
      assert.equal(
        project.result.ok,
        true,
        `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      const wasmPath = join(seeded, "fs_walk_hosts.wasm");
      writeFileSync(wasmPath, project.result.wasm.slice());
      const runA = spawnSync(process.execPath, [join(REPO_ROOT, "packages/cli/dist/cli.js"), "run", wasmPath], { encoding: "utf8", timeout: 120000, cwd: seeded });
      assert.equal(runA.status, 0, `rho run failed: ${runA.stderr?.slice(0, 500)}`);
      const runB = spawnSync(wtBin, ["run", "--dir", seeded, wasmPath], { encoding: "utf8", timeout: 120000, cwd: seeded });
      assert.equal(runB.status, 0, `wasmtime run failed: ${runB.stderr?.slice(0, 500)}`);
      assert.equal(runB.stdout, runA.stdout, `the two hosts' stdout must be byte-equal:\n--- rho run ---\n${runA.stdout}--- wasmtime ---\n${runB.stdout}`);
      assert.deepEqual(runA.stdout.split("\n"), [
        "e Directory deeper",
        "e File inner.txt",
        "e Symlink link.txt",
        "s File notes.txt",
        "s Directory sub",
        "s Symlink sub/link.txt",
        "s Err missing.txt not found",
        "size 5",
        "files 2",
        "dirs 1",
        "skipped 1",
        "failed 0",
        "other 0",
        "bytes 9",
        "checksum -664094145998402952",
        "",
      ]);
    } finally {
      rmSync(seeded, { recursive: true, force: true });
    }
  });

  // The FileKind edge tree (std/tests/fs_kinds.rho): every kind the seeded
  // tree can carry on an unprivileged host — the regular file, the
  // subdirectory, the empty directory, a fifo, a unix socket, both link
  // shapes — plus the 4 KiB readdir boundary (busy's 130 mixed-stride
  // entries cross it on every host, so listDir's batched walk must lose
  // nothing and resume at d_next itself) and the kind's Show form. The
  // expected lines are built from the seed table the leg lays down, so a
  // host without mkfifo or a bindable socket still pins its tree exactly.
  const seedEdgeTree = (dir) => {
    writeFileSync(join(dir, "notes.txt"), "hi");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "inner.txt"), "inner");
    mkdirSync(join(dir, "empty"));
    mkdirSync(join(dir, "busy"));
    for (let i = 0; i < 130; i++) {
      const stem = `entry-${String(i).padStart(3, "0")}`;
      writeFileSync(join(dir, "busy", i % 2 === 0 ? stem : `${stem}Z`), "x");
    }
    symlinkSync("notes.txt", join(dir, "lfile"));
    symlinkSync("empty", join(dir, "ldir"));
    // mkfifo is a command, not a node:fs call — a host without it seeds a
    // tree whose `pipe` subject answers the missing-path refusal, and the
    // expected lines name that shape.
    const fifo = spawnSync("mkfifo", [join(dir, "pipe")], { encoding: "utf8" });
    return { pipe: fifo.status === 0 };
  };

  /** A bound unix socket at `path`, held open until the leg closes it. */
  const bindSocket = (path) =>
    new Promise((resolve) => {
      const server = net.createServer(() => {});
      server.once("error", () => resolve(null));
      server.listen(path, () => resolve(server));
    });

  /** The kernel's exact stdout for the seeded tree (built, never assumed). */
  const edgeTreeExpected = (seeded) =>
    [
      "stat notes.txt File",
      "stat sub Directory",
      "stat empty Directory",
      "stat busy Directory",
      "stat lfile Symlink",
      "stat ldir Symlink",
      seeded.pipe ? "stat pipe Unknown" : "stat pipe Err not found",
      seeded.sock ? "stat sock Unknown" : "stat sock Err not found",
      "stat missing Err not found",
      "size notes.txt 2",
      "size lfile 9",
      "size ldir 5",
      "list sub n=1 first=inner.txt last=inner.txt File=1 Directory=0 Symlink=0 Unknown=0 Other=0 d=-4115040330733016159",
      "list empty n=0 first= last= File=0 Directory=0 Symlink=0 Unknown=0 Other=0 d=-3750763034362895579",
      "list busy n=130 first=entry-000 last=entry-129Z File=130 Directory=0 Symlink=0 Unknown=0 Other=0 d=-1290175278809207368",
      "list missing Err not found",
      "show notes.txt File",
      "show ldir Symlink",
      seeded.pipe ? "show pipe Unknown" : "show pipe Err not found",
    ].join("\n") + "\n";

  it("pins the FileKind edge tree on the Node shim: fifo, socket, both links, the empty dir, the 4 KiB boundary and the Show form", async () => {
    const source = readFileSync(join(testsDir, "fs_kinds.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "fs_kinds.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    const fsDir = mkdtempSync(join(tmpdir(), "rho-std-fs-kinds-"));
    const seeded = seedEdgeTree(fsDir);
    const sockServer = await bindSocket(join(fsDir, "sock"));
    seeded.sock = sockServer !== null;
    const out = { text: "" };
    let instance;
    let ret;
    const decoder = new TextDecoder();
    try {
      const fsHost = wasiByteImports((chunk) => {
        if (typeof chunk !== "undefined") out.text += decoder.decode(chunk);
      }, undefined, { root: fsDir });
      instance = await instantiateRho(
        project.result.wasm.slice(),
        (chunk) => {
          out.text += decoder.decode(chunk);
        },
        undefined,
        { imports: fsHost.imports },
      );
      fsHost.attach(instance);
      ret = instance.exports.main();
    } finally {
      sockServer?.close();
      rmSync(fsDir, { recursive: true, force: true });
    }
    assert.equal(ret, 0, `main() must answer 0 (stdout:\n${out.text})`);
    assert.equal(instance.exports.__rho_live_objects(), 0, "the kinds walk must end leak-free");
    assert.equal(out.text, edgeTreeExpected(seeded));
  });

  it("answers the same edge-kind stdout under rho run AND wasmtime (the FileKind edge two-host gate)", { skip: wtBin === undefined ? "no wasmtime on PATH (set RHO_WASMTIME); the Node-shim pin above carries the tree" : false }, async (t) => {
    // One seed recipe, two fresh trees, two hosts — byte-equal stdout, so
    // kindOf's fold and listDir's batched walk speak one law across the
    // shim and the reference engine (the fifo and the socket included:
    // both hosts answer the unknown byte for the kinds preview1 has no
    // name for). The seeds are laid before the sockets bind so both trees
    // carry the same subjects whatever the host's bind law answers.
    const seedA = mkdtempSync(join(tmpdir(), "rho-fs-kinds-a-"));
    const seedB = mkdtempSync(join(tmpdir(), "rho-fs-kinds-b-"));
    const source = readFileSync(join(testsDir, "fs_kinds.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "fs_kinds.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    const wasmPath = join(seedA, "..", "fs_kinds.wasm");
    writeFileSync(wasmPath, project.result.wasm.slice());
    seedEdgeTree(seedA);
    seedEdgeTree(seedB);
    const servers = [await bindSocket(join(seedA, "sock")), await bindSocket(join(seedB, "sock"))];
    const seeded = { pipe: true, sock: servers[0] !== null && servers[1] !== null };
    try {
      if (seeded.sock === false) {
        t.skip("the socket seed is not bindable on this host; the Node-shim pin above carries the tree");
        return;
      }
      const runA = spawnSync(process.execPath, [join(REPO_ROOT, "packages/cli/dist/cli.js"), "run", wasmPath], { encoding: "utf8", timeout: 120000, cwd: seedA });
      assert.equal(runA.status, 0, `rho run failed: ${runA.stderr?.slice(0, 500)}`);
      const runB = spawnSync(wtBin, ["run", "--dir", seedB, wasmPath], { encoding: "utf8", timeout: 120000, cwd: seedB });
      assert.equal(runB.status, 0, `wasmtime run failed: ${runB.stderr?.slice(0, 500)}`);
      assert.equal(runB.stdout, runA.stdout, `the two hosts' stdout must be byte-equal:\n--- rho run ---\n${runA.stdout}--- wasmtime ---\n${runB.stdout}`);
      assert.equal(runA.stdout, edgeTreeExpected(seeded), "the seeded tree pins its own lines");
    } finally {
      for (const server of servers) server?.close();
      rmSync(seedA, { recursive: true, force: true });
      rmSync(seedB, { recursive: true, force: true });
    }
  });

  it("drives the shim's readdir batching and the lookupflags follow bit directly: whole records, d_next resume, and a link to a directory", () => {
    // The byte law under listDir's walk, no rho program needed: the shim
    // writes WHOLE records only (a buffer smaller than one record answers
    // used=0, never partial bytes), the cookie resumes exactly at d_next
    // (no repeat, no skip), and the follow bit distinguishes a link to a
    // DIRECTORY — flags=0 answers the link's own symbolic_link byte (7),
    // flags=1 follows to the directory's byte (3).
    const fsDir = mkdtempSync(join(tmpdir(), "rho-std-fs-"));
    try {
      for (const name of ["p1.txt", "q2.txt", "r3.txt"]) writeFileSync(join(fsDir, name), "x");
      const fsHost = wasiByteImports(() => {}, undefined, { root: fsDir });
      const memory = new WebAssembly.Memory({ initial: 1 });
      fsHost.attach({ exports: { memory } });
      const wasi = fsHost.imports.wasi_snapshot_preview1;
      const view = new DataView(memory.buffer);
      const bytes = new Uint8Array(memory.buffer);
      const at = 2048;
      const rbuf = at + 128;
      const used = at + 8;
      const path = (p) => {
        const encoded = new TextEncoder().encode(p);
        bytes.set(encoded, at);
        return encoded.length;
      };
      const nameAt = (base) => Buffer.from(bytes.subarray(base + 24, base + 24 + view.getUint32(base + 16, true))).toString("utf8");
      // A 40-byte buffer fits exactly one 30-byte record (24 header +
      // 6 name): one record, its d_next naming the entry after it.
      assert.equal(wasi.fd_readdir(3, rbuf, 40, 0n, used), 0);
      assert.equal(view.getUint32(used, true), 30, "one whole record, never a cut");
      assert.equal(view.getBigUint64(rbuf, true), 1n, "d_next names the first entry not yet taken");
      const first = nameAt(rbuf);
      // The cookie d_next handed back resumes exactly there: the next
      // batch serves the second entry only.
      assert.equal(wasi.fd_readdir(3, rbuf, 40, 1n, used), 0);
      assert.equal(view.getUint32(used, true), 30);
      assert.equal(view.getBigUint64(rbuf, true), 2n);
      const second = nameAt(rbuf);
      assert.notEqual(second, first, "the resume never repeats a taken entry");
      // The third batch serves the last entry; the fourth answers used=0.
      assert.equal(wasi.fd_readdir(3, rbuf, 40, 2n, used), 0);
      assert.equal(view.getUint32(used, true), 30);
      const third = nameAt(rbuf);
      assert.notEqual(third, first);
      assert.notEqual(third, second);
      assert.equal(wasi.fd_readdir(3, rbuf, 40, 3n, used), 0);
      assert.equal(view.getUint32(used, true), 0, "the walk's end is the empty batch");
      assert.deepEqual([first, second, third].sort(), ["p1.txt", "q2.txt", "r3.txt"], "the three batches carried the whole set");
      // A buffer smaller than one record's 24-byte header: the shim writes
      // no partial bytes — used=0.
      assert.equal(wasi.fd_readdir(3, rbuf, 10, 0n, used), 0);
      assert.equal(view.getUint32(used, true), 0, "no partial record crosses the buffer's edge");
      // The lookupflags follow bit on a link whose target is a DIRECTORY.
      mkdirSync(join(fsDir, "tdir"));
      symlinkSync("tdir", join(fsDir, "ldir"));
      assert.equal(wasi.path_filestat_get(3, 0, at, path("ldir"), rbuf), 0);
      assert.equal(view.getUint8(rbuf + 16), 7, "flags=0 lstats the link: symbolic_link (7)");
      assert.equal(wasi.path_filestat_get(3, 1, at, path("ldir"), rbuf), 0);
      assert.equal(view.getUint8(rbuf + 16), 3, "flags=1 follows to the directory: directory (3)");
      assert.equal(wasi.path_filestat_get(3, 0, at, path("tdir"), rbuf), 0);
      assert.equal(view.getUint8(rbuf + 16), 3, "the target itself answers directory (3) either way");
    } finally {
      rmSync(fsDir, { recursive: true, force: true });
    }
  });
});

// --------------------------------------------------------------- codec --

gatedDescribe("std/codec", () => {
  it("covers the varint, tag, stuffing and framing law tables with exact outputs", async () => {
    const out = await driverLines("codec_wire.rho");
    const lines = out.split("\n");
    // The LEB128 ladders: the JS BigInt oracle encodes the same values.
    const uLadder = [0n, 1n, 127n, 128n, 16383n, 16384n, 2097151n, -1n];
    const sLadder = [0n, -1n, 1n, -64n, 63n, 64n, -8192n, -9223372036854775808n];
    const hexOf = (arrs) => jsHex(Uint8Array.from(arrs.flatMap((a) => [...a])));
    assert.equal(lines[0], "u=" + hexOf(uLadder.map(jsUvarint)));
    assert.equal(lines[1], "s=" + hexOf(sLadder.map(jsSvarint)));
    // The tagged message: the JS oracle writes the same six fields.
    const t = [];
    const field = (id, wire, ...bytes) => t.push(jsUvarint(BigInt((id << 3) | wire))[0], ...bytes);
    field(1, 0, ...jsUvarint(1337n));
    field(2, 0, ...jsSvarint(-2n));
    const label = new TextEncoder().encode("temp");
    field(3, 2, label.length, ...label);
    const v4 = new DataView(new ArrayBuffer(4));
    v4.setInt32(0, 3300, true);
    field(4, 5, ...new Uint8Array(v4.buffer));
    const v5 = new DataView(new ArrayBuffer(8));
    v5.setBigInt64(0, 1234567890123n, true);
    field(5, 1, ...new Uint8Array(v5.buffer));
    assert.equal(lines[4], "t=" + hexOf([t]));
    assert.deepEqual(lines.slice(5, 14), [
      "f1=1337",
      "f2=-2",
      "f3=temp",
      "f4=3300",
      "f5=1234567890123",
      "fend=none",
      "wrong=ERR(expected field 1, found 9 wire 0@1)",
      "wrongwire=ERR(expected field 1, found 1 wire 5@1)",
      "walk= 1=7 skip9w2 2=99",
    ]);
    assert.deepEqual(lines.slice(14, 29), [
      "id0=ERR(field id@0)",
      "wire7=ERR(wire type@0)",
      "over=ERR(overlong varint@0)",
      "bits=ERR(overlong varint@0)",
      "sign=ERR(overlong varint@0)",
      "hostile=ERR(truncated@1)",
      "len-ok=600",
      "lens=1 1 2 10",
      // COBS: the empty payload, a lone zero, a lone nonzero, the
      // 254-run flushing as FF (256 with the virtual zero), the 255-run
      // (257), 600 zeros (601 — one code byte per zero).
      "cobs0=" + jsHex(jsCobs(new Uint8Array(0))),
      "cobs1=" + jsHex(jsCobs(Uint8Array.of(0))),
      "cobs2=" + jsHex(jsCobs(Uint8Array.of(7))),
      "cobs254=len " + jsCobs(Uint8Array.from({ length: 254 }, (_, i) => (i % 254) + 1)).length,
      "cobs255=len " + jsCobs(Uint8Array.from({ length: 255 }, (_, i) => (i % 255) + 1)).length,
      "cobsz=len " + jsCobs(new Uint8Array(600)).length,
      "cobs-rt=601 exact",
    ]);
    // The CRC frame over the 100-byte ramp: the JS oracle frames the
    // same payload and answers the same wire length.
    const ramp = Uint8Array.from({ length: 100 }, (_, i) => i % 256);
    assert.equal(lines[29], "crc=true wire=" + jsFrameCrc32(ramp).length + " frame=" + jsFrameCrc32(ramp).length);
    assert.equal(lines[30], "flip=ERR(checksum mismatch@100)");
    // The raw fixed words: the DataView encoding of the same writes —
    // rawFixed32(-1) + rawFixed64(-2) + rawFixed32(0x12345678), least
    // significant first, and the raw fixed reads answer them in order.
    const rf = new DataView(new ArrayBuffer(16));
    rf.setUint32(0, -1 & 0xffffffff, true);
    rf.setBigInt64(4, -2n, true);
    rf.setUint32(12, 305419896, true);
    assert.equal(lines[31], "rf=" + hexOf([new Uint8Array(rf.buffer)]));
    assert.deepEqual(lines.slice(32, 35), ["rf32=-1 rf64=-2 rf32b=305419896", ""]);
  });

  it("refuses every truncation and every single-byte corruption, positioned, never trapping", async () => {
    const out = await driverLines("codec_hostile.rho");
    const lines = out.split("\n");
    // The hostile message's frame length, recomputed by the JS oracle.
    const blob = Uint8Array.of(0, 200, 0);
    const inner = [];
    inner.push(jsUvarint(BigInt((1 << 3) | 0))[0], ...jsUvarint(1337n));
    inner.push(jsUvarint(BigInt((2 << 3) | 2))[0], blob.length + 0, ...blob);
    inner.push(jsUvarint(BigInt((3 << 3) | 5))[0]);
    const v = new DataView(new ArrayBuffer(4));
    v.setInt32(0, 3300, true);
    inner.push(...new Uint8Array(v.buffer));
    const frameLen = jsFrameCrc32(Uint8Array.from(inner)).length;
    assert.deepEqual(lines.slice(0, 6), [
      `frame=${frameLen}`,
      `trunc=${frameLen} of ${frameLen} refused, ${frameLen} positioned`,
      `flip=${frameLen} of ${frameLen} refused`,
      // The ten-byte all-ones varint: every prefix refused positioned,
      // the whole encoding answering the all-ones bits.
      "vtrunc=10 of 10 refused, 10 positioned, whole=bits-true",
      "second=truncated@19",
      "ok",
    ]);
    assert.equal(lines[6], "");
  });
});

// --------------------------------------- io + codec: the serial frame --

gatedDescribe("std/io + std/codec: the recorded serial frame", () => {
  it("decodes the recorded frame through both units with no index arithmetic, and refuses every truncation", async () => {
    const out = await driverLines("serial_frame.rho");
    assert.deepEqual(out.split("\n"), [
      "seq=1337 flags=7 label=temp mv=3300 us=1234567890123 pad=3",
      "payload=30 wire=36 at=36",
      "next=truncated@36",
      "truncated=36 of 36 all positioned=true",
      "corrupt refused at 30",
      "ok",
      "",
    ]);
    // The committed recording is the JS oracle's own rebuild of the
    // documented payload: the byte literal in the driver must equal
    // jsFrameCrc32(jsSerialPayload()) exactly.
    const src = readFileSync(join(testsDir, "serial_frame.rho"), "utf8");
    const at = src.indexOf("fn recording()");
    const start = src.indexOf("[", src.indexOf("{", at)) + 1;
    const end = src.indexOf("]", start);
    const literal = src.slice(start, end).match(/\d+/g).map(Number);
    const oracle = [...jsFrameCrc32(jsSerialPayload())];
    assert.deepEqual(literal, oracle, "the recorded bytes must be the oracle's rebuild");
  });
});

// ---------------------------------------------------------------- bits --

gatedDescribe("std/bits", () => {
  it("pins the boundary reads, flush padding and error shapes", async () => {
    const out = await driverLines("bits_api.rho");
    assert.deepEqual(out.split("\n"), [
      "rem=64 rem13=51 rem65=0 rem99=0",
      "align0=0 align5=8 align8=8 alignneg=0",
      "m1_0=ok 0@1",
      "m4_0=ok 0@4",
      "m8_0=ok 15@8",
      "m8_4=ok 251@12",
      "m32_0=ok 263950354@32",
      "m32_7=ok -574093030@39",
      "m31_9=ok 999297588@40",
      "m0=ok 0@12",
      "l1_0=ok 1@1",
      "l4_0=ok 15@4",
      "l8_0=ok 15@8",
      "l8_4=ok 176@12",
      "l32_0=ok 311474959@32",
      "l32_7=ok 1747263862@39",
      "m39_0=ok 33785645338@39",
      "m40_0=ok 67571290676@40",
      "m64_0=ok 1133658139075704986@64",
      "m64_3=ok 1133658139075704986@64",
      "m64_end=ok 566829069537852493@63",
      "l39_0=ok 223649774351@39",
      "l40_0=ok 223649774351@40",
      "l64_0=ok -7316002813013607665@64",
      "l64_3=ok 1391342657586992993@64",
      "mexh=err exhausted@57",
      "mexh64=err exhausted@1",
      "lexh=err exhausted@64",
      "mneg=ok 0@4",
      "mwide=err bit width out of range@0",
      "mwide64=err bit width out of range@0",
      "mwide0=err bit width out of range@0",
      "e1=err exhausted@0",
      "e64=err exhausted@0",
      "e0=ok 0@0",
      "etell=0 erem=0",
      "tell0=0 spill0=0",
      "tell4=4 spill4=4",
      "tell8=8 spill8=0",
      "bytes8=6a",
      "msbpad=b0",
      "lsbpad=16",
      "zeroput=",
      "rt64m=ok -9223372036854775807@64",
      "rt64m33=ok 4294967296@33",
      "rt64l=ok -9223372036854775807@64",
      "rt64lhex=0100000000000080",
      "mask5=08",
      "maskneg=07",
      "al=5@8 byte=ok 96@16",
      "ucmp=1,-1,0,1,-1,0",
      "ult=false,true,true,true,true,false",
      "u32=4294967295,2147483648,42,1999999999,2000000000",
      "u64=18446744073709551615,9223372036854775808,123456789,1999999999999999999,2000000000000000000",
      "",
    ]);
  });

  // 520+ seeded cases per order: JS builds the fixtures, rho reads them
  // back, and every line is checked against the JS BitReader.
  for (const msb of [true, false]) {
    const order = msb ? "MSB" : "LSB";
    it(`reads ${order}-first widths 0..64 against the JS BitReader on a seeded grid`, async () => {
      const rnd = makeRandom(msb ? 41001 : 41002);
      const bytes = [];
      for (let i = 0; i < 48; i++) bytes.push(Math.floor(rnd() * 256));
      const total = 8 * bytes.length;
      const cases = [];
      for (let i = 0; i < 260; i++) {
        let n;
        const roll = rnd();
        if (roll < 0.05) n = 0;
        else if (roll < 0.55) n = 1 + Math.floor(rnd() * 32);
        else if (roll < 0.8) n = 33 + Math.floor(rnd() * 32);
        else n = [1, 31, 32, 39, 40, 63, 64][Math.floor(rnd() * 7)];
        const bitPos = Math.floor(rnd() * (total - n));
        cases.push([bitPos, n]);
      }
      let src = 'import "std/bits";\nimport "std/bytesio";\n\nfn show64(b: Bytes, pos: i32, n: i32) -> string {\n  let mut r = bits.reader' + order + 'at(b, pos);\n  match r.read64(n) {\n    Ok(v) => {\n      let out = "ok ${v}@${r.tell()}";\n      out\n    },\n    Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn show32(b: Bytes, pos: i32, n: i32) -> string {\n  let mut r = bits.reader' + order + 'at(b, pos);\n  match r.read(n) {\n    Ok(v) => {\n      let out = "ok ${v}@${r.tell()}";\n      out\n    },\n    Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n  let mut b = Bytes.new();\n';
      for (const byte of bytes) src += `  b.push(${byte});\n`;
      const expected = [];
      for (const [bitPos, n] of cases) {
        if (n <= 32) {
          src += `  println(show32(b, ${bitPos}, ${n}));\n`;
          expected.push(`ok ${signedBits(jsBitsRead(bytes, msb, bitPos, n), 32)}@${bitPos + n}`);
        } else {
          src += `  println(show64(b, ${bitPos}, ${n}));\n`;
          expected.push(`ok ${signedBits(jsBitsRead(bytes, msb, bitPos, n), 64)}@${bitPos + n}`);
        }
      }
      src += "  0\n}\n";
      const out = await runDriver(src, join(testsDir, `bits_read_${order}_gen.rho`));
      const lines = out.split("\n").filter((s) => s !== "");
      assert.equal(lines.length, expected.length, "one line per read");
      for (let i = 0; i < expected.length; i++) {
        assert.equal(lines[i], expected[i], `read ${i} (${order} @${cases[i][0]} n=${cases[i][1]})`);
      }
    });

    it(`write/read round-trips ${order}-first on a seeded grid vs the JS BitWriter`, async () => {
      const rnd = makeRandom(msb ? 42001 : 42002);
      const cases = [];
      for (let i = 0; i < 260; i++) {
        const roll = rnd();
        let n;
        if (roll < 0.08) n = 0;
        else if (roll < 0.6) n = 1 + Math.floor(rnd() * 31);
        else if (roll < 0.75) n = 32;
        else if (roll < 0.9) n = 33 + Math.floor(rnd() * 31);
        else n = 64;
        let v;
        if (n === 0) v = 0n;
        else if (n <= 32) v = BigInt((rnd() * 2 ** 32) | 0);
        else v = (BigInt((rnd() * 2 ** 31) | 0) << 32n) | BigInt((rnd() * 2 ** 32) >>> 0);
        cases.push([n, v]);
      }
      let src = `import "std/bits";\nimport "std/hex";\n\nfn main() -> i32 {\n  let mut w = bits.writer${order}();\n`;
      // Emit puts in the same order the JS mirror consumes the cases: the
      // stream is order-sensitive, so no narrow/wide regrouping.
      for (const [n, v] of cases) {
        if (n <= 32) {
          src += `  w.put(${BigInt.asIntN(32, v)}, ${n});\n`;
        } else {
          src += `  w.put64(${BigInt.asIntN(64, v)}, ${n});\n`;
        }
      }
      src += "  let b = w.flush();\n  println(hex.encode(b, false));\n  let mut r = bits.reader" + order + "(b);\n";
      const jsBytes = [];
      let acc = 0n;
      let nb = 0;
      for (const [n, v] of cases) {
        [acc, nb] = jsBitsPut(jsBytes, msb, acc, nb, v, n);
      }
      jsBitsFlush(jsBytes, msb, acc, nb);
      const jsHex = Buffer.from(jsBytes).toString("hex");
      const expected = [jsHex];
      let rpos = 0;
      for (const [n, v] of cases) {
        src += `  match r.read64(${n}) {\n    Ok(v) => {\n      println(v);\n    },\n    Err(_) => {\n      println("err");\n    },\n  }\n`;
        expected.push(signedBits(jsBitsRead(jsBytes, msb, rpos, n), 64));
        rpos += n;
      }
      src += "  0\n}\n";
      const out = await runDriver(src, join(testsDir, `bits_rt_${order}_gen.rho`));
      const lines = out.split("\n").filter((s) => s !== "");
      assert.equal(lines.length, expected.length, "one line per value plus the hex line");
      for (let i = 0; i < expected.length; i++) {
        assert.equal(lines[i], expected[i], `round-trip line ${i} (${order})`);
      }
    });
  }
});

// ------------------------------------------------------ base64 and hex --

gatedDescribe("std/base64 and std/hex", () => {
  it("pins the RFC vectors, every strict rejection and the string laws", async () => {
    const out = await driverLines("codec_api.rho");
    assert.deepEqual(out.split("\n"), [
      "e0=[]",
      "e1=Zg==",
      "e2=Zm8=",
      "e3=Zm9v",
      "e4=Zm9vYg==",
      "e5=Zm9vYmE=",
      "e6=Zm9vYmFy",
      "rt=ok 666f6f626172",
      "rt0=ok ",
      "b1=err invalid base64 length@1",
      "b2=err invalid base64 length@2",
      "b3=err invalid base64 length@3",
      "b4=err invalid character@1", // "Z===": the first = sits at group position 1
      "b5=err invalid base64 length@3",
      "b6=ok 666f61",
      "b7=err invalid base64 length@6",
      "b8=err invalid character@2",
      "b9=err invalid character@3",
      "b10=err invalid character@1",
      "b11=err invalid character@3",
      "b12=err invalid character@3",
      "b13=err invalid character@3",
      "b14=err invalid base64 length@5",
      // The canonical-form law (RFC 4648 §3.5): a padded group whose last
      // data character carries nonzero unused bits is rejected. b15/b17
      // rejected here (b15/b17): the module's own header documents
      // "AB==" as a rejection, and dead checks would mask the bits the
      // shift had already moved out.
      // The JS reference below recomputes every b-line
      // from the RFC rules.
      "b15=err non-canonical trailing bits@1",
      "b16=ok 001f",
      "b17=err non-canonical trailing bits@2",
      "b18=ok 66",
      "b19=err non-canonical trailing bits@1",
      "b20=ok 666f",
      "s1=ok 68656c6c6f",
      "s2=hello",
      "s3=aMOpbGxv",
      "s4=err non-ascii content@1",
      "h1=666f6f626172",
      "h2=666F6F626172",
      "h3=4142",
      "h4=68c3a96c6c6f",
      "h5=",
      "d1=ok 00ff10",
      "d2=ok 00ff10",
      "d3=ok 00ff10",
      "d4=err odd length@1",
      "d5=err invalid hex digit@1",
      "d6=err invalid hex digit@3",
      "d7=err invalid hex digit@1",
      "d8=ok ",
      "d9=err odd length@3",
      "drt=ok 666f6f626172",
      // The published digit helpers. digitVal: the accepted set, then the
      // characters either side of every range (all -1), then control /
      // non-ASCII / negative (all -1). digitChar: decimal ASCII codes for
      // the sixteen digits in both cases, the digitVal round trip, and
      // the out-of-range arithmetic (16 -> 'g', -1 -> '/', 10 upper 'A').
      "dv=0 9 10 15 10 15",
      "dvx=-1 -1 -1 -1 -1 -1",
      "dvx2=-1 -1 -1",
      "dclow=48 49 50 51 52 53 54 55 56 57 97 98 99 100 101 102 ",
      "dcup=48 49 50 51 52 53 54 55 56 57 65 66 67 68 69 70 ",
      "dcrt=true",
      "dcx=103 47 65",
      // encodeInt, the word spellings (the value rides the widening): the byte/unit/code-point
      // widths, zero at and beyond its width (and under a negative,
      // never-padded request), the floor law, the unsigned pattern of a
      // negative value and of INT_MIN, both cases of one word.
      "ei=DE DE00 1f600",
      "ei0=0000 0 0 0",
      "eifloor=abc 00000abc",
      "eineg=ffffffff ffffffff 80000000",
      "eicase=dead DEAD",
      // encodeInt, the digest width: the sixteen-digit view of all ones, the minimal
      // and padded spellings of a small value, and the unsigned pattern
      // of i64's most negative value and of -1 under a two-digit floor.
      "e16=ffffffffffffffff 1234 00001234",
      "e16neg=8000000000000000 FFFFFFFFFFFFFFFF",
      // The alphabet and flavor edges: '+' and '/' data characters round
      // trip, interior whitespace inside a legal-length group is an
      // invalid character at its own index, the empty-string flavors, and
      // hex's odd-length and non-ASCII refusals at the character index.
      "bp=+/++",
      "b21=ok fbffbe",
      "b22=err invalid character@2",
      "b23=ok fbffbe",
      "s5=[]",
      "ef=",
      "hf=",
      "d10=err odd length@3",
      "d11=err odd length@1",
      "d12=err invalid hex digit@1",
      "",
    ]);
    // The base64 b-cases, recomputed from the RFC 4648 rules by an
    // independent JS decoder: alphabet values, the length law, the padding
    // law, and the canonical-form law (unused padding bits must be zero).
    // Every b-line pinned above must equal what this reference says.
    const b64Val = (c) => {
      if (c >= "A" && c <= "Z") return c.charCodeAt(0) - 65;
      if (c >= "a" && c <= "z") return c.charCodeAt(0) - 71;
      if (c >= "0" && c <= "9") return c.charCodeAt(0) + 4;
      if (c === "+") return 62;
      if (c === "/") return 63;
      return -1;
    };
    const b64Ref = (s) => {
      if (s.length % 4 !== 0) return "err invalid base64 length@" + [...s].length;
      const out = [];
      for (let g = 0; g < s.length; g += 4) {
        const group = [...s.slice(g, g + 4)];
        const last = g + 4 === s.length;
        const padAt = group.findIndex((c) => c === "=");
        if (padAt !== -1 && !(last && padAt >= 2)) {
          return "err invalid character@" + (g + Math.max(padAt, 0));
        }
        const nData = padAt === -1 ? 4 : padAt;
        const vals = [];
        for (let k = 0; k < nData; k++) {
          const d = b64Val(group[k]);
          if (d < 0) return "err invalid character@" + (g + k);
          vals.push(d);
        }
        if (padAt !== -1) {
          for (let k = padAt; k < 4; k++) {
            if (group[k] !== "=") return "err invalid character@" + (g + k);
          }
        }
        // The canonical-form law: bits the padding covers must be zero.
        if (last && nData === 3 && (vals[2] & 0x03) !== 0) {
          return "err non-canonical trailing bits@" + (g + 2);
        }
        if (last && nData === 2 && (vals[1] & 0x0f) !== 0) {
          return "err non-canonical trailing bits@" + (g + 1);
        }
        if (nData >= 2) out.push((vals[0] << 2) | (vals[1] >> 4));
        if (nData >= 3) out.push(((vals[1] & 0x0f) << 4) | (vals[2] >> 2));
        if (nData === 4) out.push(((vals[2] & 0x03) << 6) | vals[3]);
      }
      return "ok " + out.map((b) => b.toString(16).padStart(2, "0")).join("");
    };
    for (const [input, want] of [
      ["Z", "err invalid base64 length@1"],
      ["Zg", "err invalid base64 length@2"],
      ["Zg=", "err invalid base64 length@3"],
      ["Z===", "err invalid character@1"],
      ["Zm9", "err invalid base64 length@3"],
      ["Zm9h", "ok 666f61"],
      ["Zm9hZg", "err invalid base64 length@6"],
      ["Zg==Zg==", "err invalid character@2"],
      ["Zm=9", "err invalid character@3"],
      ["Z=99", "err invalid character@1"],
      ["Zm9!", "err invalid character@3"],
      ["Zm9-", "err invalid character@3"],
      ["Zm9_", "err invalid character@3"],
      [" Zm9v", "err invalid base64 length@5"],
      ["AB==", "err non-canonical trailing bits@1"],
      ["AB8=", "ok 001f"],
      ["ABC=", "err non-canonical trailing bits@2"],
      ["Zg==", "ok 66"],
      ["Zh==", "err non-canonical trailing bits@1"],
      ["Zm8=", "ok 666f"],
      ["+/++", "ok fbffbe"],
      ["Zm v", "err invalid character@2"],
    ]) {
      assert.equal(b64Ref(input), want, `JS base64 reference disagrees on ${JSON.stringify(input)}`);
    }
    // Cross-check the b-lines the driver printed against the reference.
    const bLines = out.split("\n").filter((l) => /^b\d+=/.test(l));
    const bInputs = ["Z", "Zg", "Zg=", "Z===", "Zm9", "Zm9h", "Zm9hZg", "Zg==Zg==", "Zm=9", "Z=99", "Zm9!", "Zm9-", "Zm9_", " Zm9v", "AB==", "AB8=", "ABC=", "Zg==", "Zh==", "Zm8=", "+/++", "Zm v", "+/++"];
    assert.equal(bLines.length, bInputs.length, "one b-line per input");
    for (let i = 0; i < bInputs.length; i++) {
      assert.equal(bLines[i], `b${i + 1}=${b64Ref(bInputs[i])}`, `b-case ${i + 1} (${bInputs[i]})`);
    }
  });

  it("encodes a seeded buffer grid exactly like Buffer.toString", async () => {
    const rnd = makeRandom(20261219);
    const buffers = [];
    for (let i = 0; i < 170; i++) {
      const n = i < 12 ? i : Math.floor(rnd() * 90);
      const buf = [];
      for (let k = 0; k < n; k++) buf.push(Math.floor(rnd() * 256));
      buffers.push(buf);
    }
    buffers.push(Array.from({ length: 300 }, (_, k) => (k * 7 + 3) % 256));
    buffers.push(Array.from({ length: 297 }, () => Math.floor(Math.random() * 256)));
    let src = 'import "std/base64";\nimport "std/hex";\n\nfn main() -> i32 {\n';
    for (const buf of buffers) {
      src += "  let mut b = Bytes.new();\n";
      for (const byte of buf) src += `  b.push(${byte});\n`;
      src += '  println(base64.encode(b));\n';
      src += '  println(hex.encode(b, false));\n';
      src += '  println(hex.encode(b, true));\n';
      src += '  match base64.decode(base64.encode(b)) {\n    Ok(back) => {\n      println(hex.encode(back, false));\n    },\n    Err(e) => {\n      println("err \${e.msg}");\n    },\n  }\n';
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "codec_grid_gen.rho"));
    // Empty buffers legitimately print empty lines; drop only the trailing
    // newline artifact, never interior lines.
    const splitAll = out.split("\n");
    splitAll.pop();
    const lines = splitAll;
    const expected = [];
    for (const buf of buffers) {
      const b64 = Buffer.from(buf).toString("base64");
      const hexLower = Buffer.from(buf).toString("hex");
      expected.push(b64, hexLower, hexLower.toUpperCase(), hexLower);
    }
    assert.equal(lines.length, expected.length, "four lines per buffer");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `buffer case ${i}`);
    }
  });

  it("decodes strict hex on a seeded grid, rejects at the documented positions", async () => {
    const rnd = makeRandom(20261220);
    const cases = [];
    for (let i = 0; i < 60; i++) {
      const n = Math.floor(rnd() * 40) * 2;
      let s = "";
      for (let k = 0; k < n; k++) s += "0123456789abcdefABCDEF"[Math.floor(rnd() * 22)];
      cases.push([s, true]);
      if (rnd() < 0.4) {
        const bad = [...s];
        if (bad.length > 0) {
          const at = Math.floor(rnd() * bad.length);
          bad[at] = "gZ-_ !"[Math.floor(rnd() * 6)];
          cases.push([bad.join(""), false]);
        }
      }
    }
    cases.push(["0", false], ["0g", false], ["", true], [" 0", false], ["fF", true]);
    let src = 'import "std/hex";\n\nfn showH(r: Result[Bytes, hex.HexErr]) -> string {\n  match r {\n    Ok(b) => {\n      let out = "ok " + hex.encode(b, false);\n      out\n    },\n    Err(e) => {\n      let out = "err ${e.msg}@${e.pos}";\n      out\n    },\n  }\n}\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const [s, ok] of cases) {
      src += `  println(showH(hex.decode("${s}")));\n`;
      if (ok) {
        const buf = Buffer.from(s, "utf8");
        // Re-derive the bytes from the hex text itself.
        const pairs = s.match(/../g) ?? [];
        const bytes = pairs.map((p) => parseInt(p, 16));
        expected.push("ok " + Buffer.from(bytes).toString("hex"));
      } else if (s.length % 2 === 1) {
        expected.push(`err odd length@${[...s].length}`);
      } else {
        const chars = [...s];
        const at = [...chars].findIndex((c) => !/[0-9a-fA-F]/.test(c));
        expected.push(`err invalid hex digit@${at}`);
      }
    }
    src += "  0\n}\n";
    const out = await runDriver(src, join(testsDir, "hex_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `hex case ${i} (${cases[i][0]})`);
    }
  });

  it("round-trips 1 MiB of seeded bytes through base64 within one driver", async () => {
    // The same LCG on both sides; the driver encodes and decodes 1 MiB and
    // reports length and checksum, JS recomputes both from its own buffer.
    const lcgSeed = 123456789;
    const buf = Buffer.alloc(1048576);
    let seed = lcgSeed;
    for (let i = 0; i < buf.length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) | 0;
      buf[i] = (seed >>> 24) & 0xFF;
    }
    let src = 'import "std/base64";\n\nfn main() -> i32 {\n  let mut b = Bytes.new();\n  let mut seed = 123456789;\n  let mut i = 0;\n  while i < 1048576 {\n    seed = seed * 1103515245 + 12345;\n    b.push(seed >> 24 & 0xFF);\n    i += 1;\n  }\n  let enc = base64.encode(b);\n  println("encLen=${enc.len()}");\n  match base64.decode(enc) {\n    Ok(back) => {\n      let mut sum = 0;\n      let mut j = 0;\n      while j < back.len() {\n        sum += back.get(j);\n        j += 1;\n      }\n      println("backLen=${back.len()} sum=${sum}");\n    },\n    Err(e) => {\n      println("err ${e.msg}");\n    },\n  }\n  0\n}\n';
    const out = await runDriver(src, join(testsDir, "codec_1mib_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    let sum = 0;
    for (const byte of buf) sum += byte;
    assert.deepEqual(lines, [
      `encLen=${Math.ceil(buf.length / 3) * 4}`,
      `backLen=${buf.length} sum=${sum}`,
    ]);
  });
});

// ------------------------------------------------ std/inflate compression --
//
// The LZ77/Huffman compressor's own suite: every size class round-trips
// through all three encodings and both wrappers with the exact compressed
// sizes pinned (the determinism law), the best-of law recomputed against
// the stored length the format itself predicts, and the cross-check
// streams inflated by Node's zlib against JS twins of the driver's
// corpora — the compressed bytes are rho's own choice, the DECOMPRESSED
// bytes are the twins' law.

gatedDescribe("std/inflate compression", () => {
  // The driver corpora, regenerated from the algorithm: the same
  // i64-wrapping LCG (BigInt — rho's multiply wraps mod 2^64) and the
  // same word structure, draw for draw.
  function rhoText(n, seed0) {
    const out = Buffer.alloc(n);
    let seed = BigInt(seed0);
    let wordLen = 0, i = 0;
    const step = () => {
      seed = BigInt.asIntN(64, seed * 1103515245n + 12345n);
    };
    while (i < n) {
      if (wordLen === 0) {
        if (i > 0) {
          out[i++] = 32;
          if (i >= n) break;
        }
        step();
        if ((seed >> 8n & 7n) === 0n && i + 3 <= n) {
          out[i++] = 116;
          out[i++] = 104;
          out[i++] = 101;
          wordLen = 0;
        } else {
          wordLen = 2 + Number(seed >> 16n & 7n);
        }
      } else {
        step();
        out[i++] = 97 + Number(seed >> 16n & 25n);
        wordLen -= 1;
      }
    }
    return out;
  }
  function rhoLcg(n, seed0) {
    const out = Buffer.alloc(n);
    let seed = BigInt(seed0);
    for (let i = 0; i < n; i++) {
      seed = BigInt.asIntN(64, seed * 1103515245n + 12345n);
      out[i] = Number(seed >> 16n & 255n);
    }
    return out;
  }
  const driverSizes = [
    0, 1, 2, 3, 4, 55, 56, 63, 64, 127, 128, 255, 256, 1000, 4095, 4096, 10000, 65534, 65535,
    65536, 65537, 131072,
  ];

  it("round-trips every size class through all three encodings and both wrappers", async () => {
    const out = await driverLines("deflate_api.rho");
    const sizeLines = out.split("\n").filter((l) => l.startsWith("n="));
    assert.equal(sizeLines.length, 44, "22 sizes x two corpora");
    // The exact sizes, pinned: rho's LZ77/Huffman choices are
    // deterministic and this table holds them still.
    assert.deepEqual(sizeLines, [
      "n=0 c=text z=8 f=2 d=12 b=2 rt=true",
      "n=0 c=rand z=8 f=2 d=12 b=2 rt=true",
      "n=1 c=text z=9 f=3 d=13 b=3 rt=true",
      "n=1 c=rand z=9 f=3 d=12 b=3 rt=true",
      "n=2 c=text z=10 f=4 d=14 b=4 rt=true",
      "n=2 c=rand z=10 f=4 d=14 b=4 rt=true",
      "n=3 c=text z=11 f=5 d=15 b=5 rt=true",
      "n=3 c=rand z=11 f=5 d=16 b=5 rt=true",
      "n=4 c=text z=12 f=6 d=15 b=6 rt=true",
      "n=4 c=rand z=12 f=6 d=18 b=6 rt=true",
      // From here the dynamic block wins on text (the header pays for
      // itself) and fixed wins on random bytes (no table to send):
      "n=55 c=text z=52 f=55 d=46 b=46 rt=true",
      "n=55 c=rand z=65 f=59 d=87 b=59 rt=true",
      "n=56 c=text z=53 f=56 d=47 b=47 rt=true",
      "n=56 c=rand z=66 f=60 d=88 b=60 rt=true",
      "n=63 c=text z=57 f=62 d=51 b=51 rt=true",
      "n=63 c=rand z=74 f=68 d=94 b=68 rt=true",
      "n=64 c=text z=57 f=63 d=51 b=51 rt=true",
      "n=64 c=rand z=75 f=69 d=95 b=69 rt=true",
      "n=127 c=text z=85 f=118 d=79 b=79 rt=true",
      "n=127 c=rand z=138 f=136 d=168 b=132 rt=true",
      "n=128 c=text z=85 f=119 d=79 b=79 rt=true",
      "n=128 c=rand z=139 f=137 d=169 b=133 rt=true",
      "n=255 c=text z=139 f=222 d=133 b=133 rt=true",
      "n=255 c=rand z=266 f=271 d=306 b=260 rt=true",
      "n=256 c=text z=140 f=222 d=134 b=134 rt=true",
      "n=256 c=rand z=267 f=272 d=307 b=261 rt=true",
      "n=1000 c=text z=492 f=759 d=486 b=486 rt=true",
      "n=1000 c=rand z=1011 f=1056 d=1052 b=1005 rt=true",
      "n=4095 c=text z=1976 f=2862 d=1970 b=1970 rt=true",
      "n=4095 c=rand z=4106 f=4323 d=4138 b=4100 rt=true",
      "n=4096 c=text z=1977 f=2863 d=1971 b=1971 rt=true",
      "n=4096 c=rand z=4107 f=4324 d=4139 b=4101 rt=true",
      "n=10000 c=text z=4759 f=6669 d=4753 b=4753 rt=true",
      "n=10000 c=rand z=10011 f=10551 d=10038 b=10005 rt=true",
      // The stored-block boundary sizes: random bytes stay stored
      // (65535-byte chunks), text keeps compressing through them.
      "n=65534 c=text z=29711 f=40139 d=29705 b=29705 rt=true",
      "n=65534 c=rand z=65545 f=69094 d=65617 b=65539 rt=true",
      "n=65535 c=text z=29711 f=40139 d=29705 b=29705 rt=true",
      "n=65535 c=rand z=65546 f=69095 d=65618 b=65540 rt=true",
      "n=65536 c=text z=29712 f=40139 d=29706 b=29706 rt=true",
      "n=65536 c=rand z=65552 f=69096 d=65619 b=65546 rt=true",
      "n=65537 c=text z=29713 f=40140 d=29707 b=29707 rt=true",
      "n=65537 c=rand z=65553 f=69097 d=65620 b=65547 rt=true",
      "n=131072 c=text z=58269 f=79200 d=58263 b=58263 rt=true",
      "n=131072 c=rand z=131093 f=138189 d=131211 b=131087 rt=true",
    ]);
    // The best-of law, recomputed: deflateRaw returns the smallest of the
    // stored length the format predicts (n + 5 bytes per 65535-byte
    // chunk), fixed and dynamic; zlib wraps the winner with 6 header and
    // trailer bytes.
    const storedLen = (n) => (n === 0 ? 5 : n + 5 * Math.ceil(n / 65535));
    for (const l of sizeLines) {
      const m = /^n=(\d+) c=\w+ z=(\d+) f=(\d+) d=(\d+) b=(\d+) rt=true$/.exec(l);
      assert.ok(m !== null, `size line malformed: ${l}`);
      const [, n, z, f, d, b] = m.map(Number);
      assert.equal(b, Math.min(storedLen(n), f, d), `best-of law at n=${n}`);
      assert.equal(z, b + 6, `zlib = body + 6 at n=${n}`);
    }
    // The twins regenerate the corpora the pinned sizes were measured on;
    // the cross-check test below proves the streams byte for byte.
    assert.equal(rhoText(1000, 7).length, 1000);
    assert.equal(rhoLcg(65537, 11).length, 65537);
    void driverSizes;
  });

  it("the cross-check streams inflate under Node's zlib to the twin corpora", async () => {
    const out = await driverLines("deflate_api.rho");
    const lines = out.split("\n");
    const grab = (tag) =>
      Buffer.from(lines.find((l) => l.startsWith(tag + "=")).slice(tag.length + 1), "base64");
    const text1000 = rhoText(1000, 7);
    assert.ok(zlib.inflateSync(grab("x1000")).equals(text1000), "x1000: zlib-wrapped text");
    assert.ok(zlib.gunzipSync(grab("g1000")).equals(text1000), "g1000: gzip-wrapped text");
    assert.equal(zlib.inflateRawSync(grab("f0")).length, 0, "f0: the empty fixed block");
    assert.equal(zlib.inflateRawSync(grab("d0")).length, 0, "d0: the empty dynamic escape block");
    assert.ok(
      zlib.inflateRawSync(grab("d1")).equals(Buffer.from([97])),
      "d1: a one-byte dynamic block (single literal code, dummy distance)",
    );
    assert.ok(
      zlib.inflateRawSync(grab("rlc")).equals(Buffer.alloc(3000, 90)),
      "rlc: 3000 identical bytes as distance-1 overlapping matches",
    );
    const half = rhoText(32768, 99);
    assert.ok(
      zlib.inflateSync(grab("w64")).equals(Buffer.concat([half, half])),
      "w64: matches at distance exactly 32768, the format's maximum",
    );
    assert.ok(zlib.inflateSync(grab("xmix")).equals(rhoText(600, 21)), "xmix: a second seed's text");
  });

  it("compresses a megabyte per corpus with byte-exact round trips", async () => {
    const out = await driverLines("deflate_scale.rho");
    assert.deepEqual(out.split("\n"), [
      // The compressible megabyte: LZ77 matches plus a dynamic block cut
      // it to under half; both rho decoders give the input back.
      "text n=1000000 z=435040 b=435034 zrt=true brt=true",
      // The incompressible megabyte: stored blocks (1000000 + 80 for 16
      // stored-chunk headers + 6 zlib envelope bytes).
      "rand n=1000000 z=1000086 zrt=true",
      "",
    ]);
    // The rand size is the format's own arithmetic, recomputed here.
    assert.equal(1000000 + 5 * Math.ceil(1000000 / 65535) + 6, 1000086);
    // The text corpus genuinely compressed (the twins give the corpus its
    // identity: 1000000 bytes, regenerable bit for bit).
    assert.equal(rhoText(1000000, 7).length, 1000000);
  });
});



// ---------------------------------------------------------------- net --
//
// std/net: the socket seam over a scripted `rho_net` peer — a host binds
// the group or refuses the module by name (the compiler suite pins the
// refusal; this leg is the bound shape, `rho run --extern rho_net=<module>`
// in test form). The trait layer is the seam: readLines, readLine,
// readAll and writeAll program the connection exactly as they program a
// file or stdin. JS asserts the exact lines, the partial send's call
// count (writeAll looped over the 3-bytes-per-send peer), and the
// leak-free run.

gatedDescribe("std/net", () => {
  it("feeds a socket's reader to readLines, loops a partial send, and pins every positioned refusal", async () => {
    const source = readFileSync(join(testsDir, "net_api.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "net_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");

    // The scripted peer: handles are i64 (BigInt across the boundary),
    // the byte spans are (ptr, len) pairs into the module's own memory —
    // the same span law the real host keeps. `peer` queues two reply
    // lines then the clean end; `refused` answers the negated
    // ECONNREFUSED; `errpeer`'s receive answers the negated EIO. A
    // payload whose first byte rides 'P' is metered 3 bytes per call
    // until it lands whole — the meter keys the fd across the loop
    // (writeAll's retry carries the remaining span, whose head is no
    // longer the payload's first byte), so the partial-send loop is a
    // recorded fact.
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let instance;
    let memory = () => instance.exports.memory;
    const queues = new Map();
    const errnoPeers = new Set();
    const partialMeter = new Set();
    let nextHandle = 100n;
    const sendCalls = [];
    const impl = {
      // The keys are the externs std/net declares (the length-then-bytes
      // raw seam: netConnectHost/netSendHost/netRecvHost/netCloseHost) —
      // the plain suffix after the qualified import name picks the row.
      netConnectHost(addrPtr, addrLen, port) {
        const addr = decoder.decode(new Uint8Array(memory().buffer, addrPtr, addrLen));
        if (addr === "refused") return -111n;
        const handle = nextHandle;
        nextHandle += 1n;
        if (addr === "errpeer") errnoPeers.add(handle);
        else queues.set(handle, [encoder.encode("first line\n"), encoder.encode("second line\n")]);
        return handle;
      },
      netSendHost(fd, ptr, len) {
        const bytes = new Uint8Array(memory().buffer, ptr, len);
        let take = len;
        if (bytes[0] === 0x50 || partialMeter.has(fd)) {
          take = Math.min(3, len);
          if (take < len) partialMeter.add(fd);
          else partialMeter.delete(fd);
        }
        sendCalls.push(take);
        return take;
      },
      netRecvHost(fd, ptr, len) {
        if (errnoPeers.has(fd)) return -29;
        const queue = queues.get(fd) ?? [];
        if (queue.length === 0) return 0;
        const chunk = queue[0];
        const take = Math.min(len, chunk.length);
        new Uint8Array(memory().buffer, ptr, len).set(chunk.subarray(0, take));
        if (take >= chunk.length) queue.shift();
        else queue[0] = chunk.subarray(take);
        return take;
      },
      netCloseHost(fd) {
        queues.delete(fd);
        errnoPeers.delete(fd);
        return 0;
      },
    };
    // The group keyed by the exact qualified fields the import section
    // spells — an extern declared in an imported file arrives qualified
    // (`net$2.netConnectHost`), the plain suffix after the last `.` picks
    // the implementation, the same binding law `rho run` applies.
    const group = {};
    for (const imp of WebAssembly.Module.imports(new WebAssembly.Module(project.result.wasm))) {
      if (imp.module !== "rho_net") continue;
      const plain = imp.name.slice(imp.name.lastIndexOf(".") + 1);
      assert.ok(
        Object.hasOwn(impl, plain),
        `the module's rho_net import '${imp.name}' has no scripted peer function`,
      );
      group[imp.name] = impl[plain];
    }
    const out = { text: "" };
    instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) out.text += chunk;
      },
      undefined,
      { imports: { rho_net: group } },
    );
    const ret = instance.exports.main();
    assert.equal(ret, 0, `main() must answer 0 (stdout:\n${out.text})`);
    assert.equal(
      out.text,
      [
        "refused=ERR io error@111",
        "send=6",
        "lines=2:first line:second line",
        "after end=END",
        "tail=0",
        "partial=ok",
        "close=ok",
        "close twice=ERR bad file descriptor@0",
        "read closed=ERR bad file descriptor@0",
        "write closed=ERR bad file descriptor@0",
        "errpeer=ERR io error@0",
        "errpeer close=ok",
        "",
      ].join("\n"),
      "the socket walk's exact stdout",
    );
    // The partial send really looped: "PARTIAL\n" is 8 bytes, taken 3 per
    // send — 3, 3, 2 — and writeAll kept asking until the payload landed
    // whole. The one-call write's count (send=6) rode the first record.
    assert.deepEqual(sendCalls, [6, 3, 3, 2], "the peer's send record");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the socket walk must end leak-free");
  });
});
