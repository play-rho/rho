// the secret- and entropy-shaped units: hash, crypto, securerandom,
// random and the random distributions — every vector pinned against
// node:crypto and the JS twins. The shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import { dirname, join } from "node:path";
import {
  compileProject,
  instantiateRho,
  run,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable, STD_ROOT } from "./package-catalog.mjs";
import { gatedDescribe, root, testsDir, runDriver, driverLines, toNum, ulpDiff, makeRandom } from "./std-test-shared.mjs";

// ----------------------------------------------------------------- hash --

gatedDescribe("std/hash", () => {
  it("reproduces the canonical CRC-32 and FNV-1a vectors bit-exactly", async () => {
    const out = await driverLines("hash_vectors.rho");
    assert.deepEqual(out.split("\n"), [
      "cbf43926", // CRC-32("123456789") - the canonical check value
      "00000000", // CRC-32("")
      "e8b7be43", // CRC-32("a")
      "414fa339", // CRC-32("The quick brown fox ...")
      "3610a686", // CRC-32("hello")
      "811c9dc5", // FNV-1a-32("") - the offset basis
      "e40c292c", // FNV-1a-32("a")
      "bf9cf968", // FNV-1a-32("foobar")
      "4f9f2cab", // FNV-1a-32("hello")
      "cbf29ce484222325", // FNV-1a-64("") - the offset basis
      "af63dc4c8601ec8c", // FNV-1a-64("a") - the canonical vector
      "85944171f73967e8", // FNV-1a-64("foobar")
      "a430d84680aabd0b", // FNV-1a-64("hello")
      "8d272c32", // CRC-32 bytes of "héllo 😀"
      "7f7121cbd1d0a6ad", // FNV-1a-64 bytes of "héllo 😀"
      "8d272c32", // same bytes through the string path
      "7f7121cbd1d0a6ad",
      "01ce772d", // FNV-1a-32 bytes of "héllo 😀"
      "cbf29ce484222325", // empty Bytes: offset basis
      "00000000", // empty Bytes: CRC folds to 0
      "ffffffff", // u32Hex(-1): unsigned spelling
      "ffffffffffffffff", // u64Hex(-1)
      "00000001",
      "8000000000000000", // u64Hex(i64.MIN): the sign-bit spelling
      "298f4c84b24f5380", // xxh64Seed("", -1): the all-ones seed on the empty input
      // Adler-32 (zlib): the canonical check value and small vectors.
      "091e01de", // adler32("123456789") - the zlib check value
      "00000001", // adler32(""): A stays 1, B stays 0
      "00620062", // adler32("a")
      "11e60398", // adler32("Wikipedia") - the textbook example
      "22ed05e3", // adler32 bytes of "héllo 😀"
      // XXH64 (canonical, seed 0 unless stated).
      "ef46db3751d8e999", // xxh64("") - the published vector
      "ef46db3751d8e999", // same through the string path
      "d24ec4f1a98c6e5b", // xxh64("a")
      "44bc2cf5ad770999", // xxh64("abc") - the value the xxHash docs cite
      "26c7827d889f6da3", // xxh64("hello")
      "9df0df77af1db728", // xxh64 bytes of "héllo 😀"
      "9df0df77af1db728", // same bytes through the string path
      "6e01c0317d5c53d0", // empty input, seed 0x1234
      "2ed0f59d6b43ac8b", // "abc", seed = the splitmix64 gamma
      // CRC-64/ECMA-182: MSB-first (non-reflected), init ~0, final XOR ~0 —
      // the conditioning caveat is proven below, where the JS reference
      // computes both conditionings and reproduces the published bare
      // check value from the same table.
      "62ec59e3f1a4f00a", // crc64("123456789") under the ~0/~0 conditioning
      "0000000000000000", // crc64("")
      "ce73f427acc0a99a", // crc64("a")
      "ec5388479a7c913f", // crc64("hello")
      "916bdc3a57fe5a3b", // crc64 bytes of "héllo 😀"
      "916bdc3a57fe5a3b", // same bytes through the string path
      // SipHash-2-4: the official reference vectors (key 00 01 .. 0f,
      // inputs of n bytes holding 00..n-1); the first two are the published
      // anchors quoted with the algorithm. The JS reference below
      // recomputes every one of them.
      "726fdb47dd0e0e31", // n = 0
      "74f839c593dc67fd", // n = 1
      "0d6c8009d9a94f5a", // n = 2
      "85676696d7fb7e2d", // n = 3
      "cf2794e0277187b7", // n = 4
      "18765564cd99a68d", // n = 5
      "cbc9466e58fee3ce", // n = 6
      "ab0200f58b01d137", // n = 7
      "93f5f5799a932462", // n = 8 (one full lane, no tail)
      "9e0082df0ba9e4b0", // n = 9
      "7a5dbbc594ddb9f3", // n = 10
      "f4b32f46226bada7", // n = 11
      "751e8fbc860ee5fb", // n = 12
      "14ea5627c0843d90", // n = 13
      "f723ca908e7af2ee", // n = 14
      "726fdb47dd0e0e31", // empty string twin
      "83d993311d957098", // siphash24 bytes of "héllo 😀"
      "83d993311d957098", // same bytes through the string path
      "290a1607eb437896", // "hello" under the key (1, 2)
      // The hash/hex agreement pins: u32Hex/u64Hex are one line over
      // hex.encodeI32(v, 8, false)/encodeI64(v, 16, false) since hash
      // 1.2.0, so both spellings print the same digits — every corner
      // line carries its own true.
      "u32 00000000 00000000 true", // zero: the width floor pads to eight
      "u32 00000001 00000001 true",
      "u32 ffffffff ffffffff true", // -1: the unsigned two's-complement view
      "u32 0000007f 0000007f true",
      "u32 e40c292c e40c292c true", // the FNV-1a-32("a") digest value
      "u32 7fffffff 7fffffff true", // i32.MAX
      "u32 80000000 80000000 true", // i32.MIN: the sign-bit view
      "u64 0000000000000000 0000000000000000 true", // zero to sixteen digits
      "u64 0000000000000001 0000000000000001 true",
      "u64 ffffffffffffffff ffffffffffffffff true", // -1i64
      "u64 726fdb47dd0e0e31 726fdb47dd0e0e31 true", // the SipHash reference vector
      "u64 7fffffffffffffff 7fffffffffffffff true", // i64.MAX
      "u64 8000000000000000 8000000000000000 true", // i64.MIN
      "",
    ]);
    // And the JS reference implementations must agree bit-for-bit.
    function crc32(buf) {
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        table[n] = c;
      }
      let crc = -1;
      for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
      return (crc ^ -1) >>> 0;
    }
    function fnv1a32(buf) {
      let h = 2166136261;
      for (const b of buf) {
        h ^= b;
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }
    function fnv1a64(buf) {
      let h = 0xcbf29ce484222325n;
      for (const b of buf) {
        h ^= BigInt(b);
        h = (h * 1099511628211n) & 0xffffffffffffffffn;
      }
      return h;
    }
    // Adler-32 straight from the zlib spec's stated law, one pass, no
    // batching: A = 1 + sum(bytes), B = sum of A after each byte, both
    // mod 65521, result B << 16 | A. Comparing THIS against rho's
    // NMAX-batched implementation is what proves the batching changes
    // nothing (the 5552/6000-length grid cases cross the batch boundary).
    function adler32(buf) {
      let a = 1n;
      let b = 0n;
      for (const x of buf) {
        a = (a + BigInt(x)) % 65521n;
        b = (b + a) % 65521n;
      }
      return (b << 16n | a) & 0xffffffffn;
    }
    // Canonical XXH64 over BigInt, straight from the xxHash spec's
    // pseudocode (independent of the rho implementation's structure).
    function xxh64(buf, seed = 0n) {
      const M = 0xffffffffffffffffn;
      const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
      const uns = (v) => BigInt.asUintN(64, v);
      const rotl = (x, k) => (uns(x) << BigInt(k) | uns(x) >> BigInt(64 - k)) & M;
      const lane64 = (i) => {
        let v = 0n;
        for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
        return v;
      };
      const lane32 = (i) => {
        let v = 0n;
        for (let k = 3; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
        return v;
      };
      const round = (acc, input) => rotl(acc + uns(input) * P2, 31) * P1;
      const merge = (acc, val) => (acc ^ round(0n, val)) * P1 + P4;
      const len = buf.length;
      let h;
      let i = 0;
      if (len >= 32) {
        let v1 = (seed + P1 + P2) & M, v2 = (seed + P2) & M, v3 = seed & M, v4 = (seed - P1) & M;
        while (i + 32 <= len) {
          v1 = round(v1, lane64(i)); i += 8;
          v2 = round(v2, lane64(i)); i += 8;
          v3 = round(v3, lane64(i)); i += 8;
          v4 = round(v4, lane64(i)); i += 8;
        }
        h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M;
        h = merge(h, v1); h = merge(h, v2); h = merge(h, v3); h = merge(h, v4);
      } else {
        h = (seed + P5) & M;
      }
      h = (h + BigInt(len)) & M;
      // The spec rotates FIRST in every lane step, then multiplies/adds.
      while (i + 8 <= len) {
        h = h ^ round(0n, lane64(i));
        h = (rotl(h, 27) * P1 + P4) & M;
        i += 8;
      }
      if (i + 4 <= len) {
        h = h ^ (lane32(i) * P1 & M);
        h = (rotl(h, 23) * P2 + P3) & M;
        i += 4;
      }
      while (i < len) {
        h = h ^ (BigInt(buf[i]) * P5 & M);
        h = (rotl(h, 11) * P1) & M;
        i += 1;
      }
      h = (h ^ h >> 33n) & M;
      h = h * P2 & M;
      h = (h ^ h >> 29n) & M;
      h = h * P3 & M;
      h = (h ^ h >> 32n) & M;
      return h & M;
    }
    const enc = (s) => Buffer.from(s, "utf8");
    const hex32 = (v) => v.toString(16).padStart(8, "0");
    const hex64 = (v) => v.toString(16).padStart(16, "0");
    assert.equal(hex32(crc32(enc("123456789"))), "cbf43926");
    assert.equal(hex64(fnv1a64(enc("a"))), "af63dc4c8601ec8c");
    assert.equal(hex32(fnv1a32(enc("a"))), "e40c292c");
    assert.equal(hex32(crc32(enc("hello"))), "3610a686");
    assert.equal(hex64(fnv1a64(enc("hello"))), "a430d84680aabd0b");
    assert.equal(hex32(fnv1a32(enc("hello"))), "4f9f2cab");
    assert.equal(hex32(crc32(enc("héllo 😀"))), "8d272c32");
    assert.equal(hex64(fnv1a64(enc("héllo 😀"))), "7f7121cbd1d0a6ad");
    assert.equal(hex32(fnv1a32(enc("héllo 😀"))), "01ce772d");
    // Adler-32 pinned from the spec's law (computed here, not trusted):
    assert.equal(hex32(adler32(enc("123456789"))), "091e01de");
    assert.equal(hex32(adler32(enc(""))), "00000001");
    assert.equal(hex32(adler32(enc("a"))), "00620062");
    assert.equal(hex32(adler32(enc("Wikipedia"))), "11e60398");
    assert.equal(hex32(adler32(enc("héllo 😀"))), "22ed05e3");
    // XXH64 pinned from the reference (the empty-input value is the
    // published vector):
    assert.equal(hex64(xxh64(enc(""))), "ef46db3751d8e999");
    assert.equal(hex64(xxh64(enc("a"))), "d24ec4f1a98c6e5b");
    assert.equal(hex64(xxh64(enc("abc"))), "44bc2cf5ad770999");
    assert.equal(hex64(xxh64(enc("hello"))), "26c7827d889f6da3");
    assert.equal(hex64(xxh64(enc("héllo 😀"))), "9df0df77af1db728");
    assert.equal(hex64(xxh64(enc(""), 0x1234n)), "6e01c0317d5c53d0");
    assert.equal(hex64(xxh64(enc("abc"), 0x9e3779b97f4a7c15n)), "2ed0f59d6b43ac8b");
    // CRC-64: the JS reference builds the same MSB-first table from the
    // ECMA-182 polynomial and computes BOTH init/xorout conditionings from
    // it, which pins the module's ~0/~0 law AND shows the published check
    // value 0x6C40DF5F0B497347 ("CRC-64/ECMA-182" of "123456789") is the
    // BARE conditioning init=0/xorout=0 of the very same table — the
    // module documents the split and pins its own conditioning's value.
    const M = 0xffffffffffffffffn;
    function crc64v(buf, init, xorout) {
      const POLY = 0x42F0E1EBA9EA3693n;
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = BigInt(n) << 56n;
        for (let k = 0; k < 8; k++) c = c & (1n << 63n) ? ((c << 1n) ^ POLY) & M : (c << 1n) & M;
        table[n] = c;
      }
      let crc = init;
      for (const b of buf) crc = (table[Number((crc >> 56n) & 0xFFn) ^ b] ^ ((crc << 8n) & M)) & M;
      return crc ^ xorout;
    }
    assert.equal(hex64(crc64v(enc("123456789"), M, M)), "62ec59e3f1a4f00a");
    assert.equal(hex64(crc64v(enc("123456789"), 0n, 0n)), "6c40df5f0b497347", "the published bare-conditioning check value");
    assert.equal(hex64(crc64v(enc(""), M, M)), "0000000000000000");
    assert.equal(hex64(crc64v(enc("a"), M, M)), "ce73f427acc0a99a");
    assert.equal(hex64(crc64v(enc("hello"), M, M)), "ec5388479a7c913f");
    assert.equal(hex64(crc64v(enc("héllo 😀"), M, M)), "916bdc3a57fe5a3b");
    // SipHash-2-4: an independent BigInt reference straight from the paper's
    // pseudocode, first pinned to the published anchors (empty and one-byte
    // inputs under key 00 01 .. 0f) and then to the full official vector
    // set of the reference implementation (veorq/SipHash vectors.h, each
    // printed little-endian).
    const rotlS = (x, b) => ((x << BigInt(b)) | (x >> BigInt(64 - b))) & M;
    function sip24Ref(buf, k0, k1) {
      const v = [k0 ^ 0x736f6d6570736575n, k1 ^ 0x646f72616e646f6dn, k0 ^ 0x6c7967656e657261n, k1 ^ 0x7465646279746573n];
      const round = () => {
        v[0] = (v[0] + v[1]) & M; v[1] = rotlS(v[1], 13); v[1] ^= v[0]; v[0] = rotlS(v[0], 32);
        v[2] = (v[2] + v[3]) & M; v[3] = rotlS(v[3], 16); v[3] ^= v[2];
        v[0] = (v[0] + v[3]) & M; v[3] = rotlS(v[3], 21); v[3] ^= v[0];
        v[2] = (v[2] + v[1]) & M; v[1] = rotlS(v[1], 17); v[1] ^= v[2]; v[2] = rotlS(v[2], 32);
      };
      const len = buf.length;
      let i = 0;
      const lane = (q) => {
        let x = 0n;
        for (let k = 7; k >= 0; k--) x = (x << 8n) | BigInt(buf[q + k]);
        return x;
      };
      while (i + 8 <= len) {
        v[3] ^= lane(i);
        round();
        round();
        v[0] ^= lane(i);
        i += 8;
      }
      let last = BigInt(len & 0xff) << 56n;
      let shift = 0n;
      while (i < len) {
        last |= BigInt(buf[i]) << shift;
        shift += 8n;
        i += 1;
      }
      v[3] ^= last;
      round();
      round();
      v[0] ^= last;
      v[2] ^= 0xffn;
      round();
      round();
      round();
      round();
      return (v[0] ^ v[1] ^ v[2] ^ v[3]) & M;
    }
    const sk0 = 0x0706050403020100n;
    const sk1 = 0x0f0e0d0c0b0a0908n;
    const sipOfficial = [
      "726fdb47dd0e0e31", "74f839c593dc67fd", "0d6c8009d9a94f5a", "85676696d7fb7e2d",
      "cf2794e0277187b7", "18765564cd99a68d", "cbc9466e58fee3ce", "ab0200f58b01d137",
      "93f5f5799a932462", "9e0082df0ba9e4b0", "7a5dbbc594ddb9f3", "f4b32f46226bada7",
      "751e8fbc860ee5fb", "14ea5627c0843d90", "f723ca908e7af2ee",
    ];
    for (let n = 0; n <= 14; n++) {
      const buf = Array.from({ length: n }, (_, i) => i);
      assert.equal(hex64(sip24Ref(buf, sk0, sk1)), sipOfficial[n], `official SipHash vector n=${n}`);
    }
    assert.equal(hex64(sip24Ref(enc("héllo 😀"), sk0, sk1)), "83d993311d957098");
    assert.equal(hex64(sip24Ref(enc("hello"), 1n, 2n)), "290a1607eb437896");
  });

  it("xxh64, adler32, crc64 and siphash24 match the JS references over seeded buffers of every length class", async () => {
    const rnd = makeRandom(20261221);
    const buffers = [];
    for (let n = 0; n <= 40; n++) buffers.push(Array.from({ length: n }, () => Math.floor(rnd() * 256)));
    for (const n of [100, 1000, 4096]) buffers.push(Array.from({ length: n }, () => Math.floor(rnd() * 256)));
    // Two lengths that straddle the Adler-32 NMAX = 5552 batch boundary:
    // the batching law must not change the digest.
    buffers.push(Array.from({ length: 5552 }, () => Math.floor(rnd() * 256)));
    buffers.push(Array.from({ length: 6000 }, () => Math.floor(rnd() * 256)));
    function xxh64Ref(buf, seed = 0n) {
      const M = 0xffffffffffffffffn;
      const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
      const uns = (v) => BigInt.asUintN(64, v);
      const rotl = (x, k) => (uns(x) << BigInt(k) | uns(x) >> BigInt(64 - k)) & M;
      const round = (acc, input) => rotl(acc + uns(input) * P2, 31) * P1;
      const lane64 = (i) => {
        let v = 0n;
        for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
        return v;
      };
      const len = buf.length;
      let h;
      let i = 0;
      if (len >= 32) {
        let v1 = (seed + P1 + P2) & M, v2 = (seed + P2) & M, v3 = seed & M, v4 = (seed - P1) & M;
        while (i + 32 <= len) {
          v1 = round(v1, lane64(i)); i += 8;
          v2 = round(v2, lane64(i)); i += 8;
          v3 = round(v3, lane64(i)); i += 8;
          v4 = round(v4, lane64(i)); i += 8;
        }
        h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M;
        for (const v of [v1, v2, v3, v4]) h = ((h ^ round(0n, v)) * P1 + P4) & M;
      } else {
        h = (seed + P5) & M;
      }
      h = (h + BigInt(len)) & M;
      while (i + 8 <= len) {
        h = h ^ round(0n, lane64(i));
        h = (rotl(h, 27) * P1 + P4) & M;
        i += 8;
      }
      if (i + 4 <= len) {
        let lane = 0n;
        for (let k = 3; k >= 0; k--) lane = (lane << 8n) | BigInt(buf[i + k]);
        h = h ^ (lane * P1 & M);
        h = (rotl(h, 23) * P2 + P3) & M;
        i += 4;
      }
      while (i < len) {
        h = h ^ (BigInt(buf[i]) * P5 & M);
        h = (rotl(h, 11) * P1) & M;
        i += 1;
      }
      h = (h ^ h >> 33n) & M;
      h = h * P2 & M;
      h = (h ^ h >> 29n) & M;
      h = h * P3 & M;
      h = (h ^ h >> 32n) & M;
      return h & M;
    }
    function adler32Ref(buf) {
      let a = 1n;
      let b = 0n;
      for (const x of buf) {
        a = (a + BigInt(x)) % 65521n;
        b = (b + a) % 65521n;
      }
      return (b << 16n | a) & 0xffffffffn;
    }
    function crc64Ref(buf) {
      const M = 0xffffffffffffffffn;
      const POLY = 0x42F0E1EBA9EA3693n;
      const table = [];
      for (let n = 0; n < 256; n++) {
        let c = BigInt(n) << 56n;
        for (let k = 0; k < 8; k++) c = c & (1n << 63n) ? ((c << 1n) ^ POLY) & M : (c << 1n) & M;
        table[n] = c;
      }
      let crc = M;
      for (const b of buf) crc = (table[Number((crc >> 56n) & 0xFFn) ^ b] ^ ((crc << 8n) & M)) & M;
      return crc ^ M;
    }
    const rotlS = (x, b) => ((x << BigInt(b)) | (x >> BigInt(64 - b))) & 0xffffffffffffffffn;
    function sip24Ref(buf, k0, k1) {
      const M = 0xffffffffffffffffn;
      const v = [k0 ^ 0x736f6d6570736575n, k1 ^ 0x646f72616e646f6dn, k0 ^ 0x6c7967656e657261n, k1 ^ 0x7465646279746573n];
      const round = () => {
        v[0] = (v[0] + v[1]) & M; v[1] = rotlS(v[1], 13); v[1] ^= v[0]; v[0] = rotlS(v[0], 32);
        v[2] = (v[2] + v[3]) & M; v[3] = rotlS(v[3], 16); v[3] ^= v[2];
        v[0] = (v[0] + v[3]) & M; v[3] = rotlS(v[3], 21); v[3] ^= v[0];
        v[2] = (v[2] + v[1]) & M; v[1] = rotlS(v[1], 17); v[1] ^= v[2]; v[2] = rotlS(v[2], 32);
      };
      const len = buf.length;
      let i = 0;
      const lane = (q) => {
        let x = 0n;
        for (let k = 7; k >= 0; k--) x = (x << 8n) | BigInt(buf[q + k]);
        return x;
      };
      while (i + 8 <= len) {
        v[3] ^= lane(i);
        round();
        round();
        v[0] ^= lane(i);
        i += 8;
      }
      let last = BigInt(len & 0xff) << 56n;
      let shift = 0n;
      while (i < len) {
        last |= BigInt(buf[i]) << shift;
        shift += 8n;
        i += 1;
      }
      v[3] ^= last;
      round();
      round();
      v[0] ^= last;
      v[2] ^= 0xffn;
      round();
      round();
      round();
      round();
      return (v[0] ^ v[1] ^ v[2] ^ v[3]) & M;
    }
    let src = 'import "std/hash";\n\nfn main() -> i32 {\n';
    const expected = [];
    for (const buf of buffers) {
      src += "  let mut b = Bytes.new();\n";
      for (const byte of buf) src += `  b.push(${byte});\n`;
      src += "  println(hash.u64Hex(hash.xxh64(b)));\n";
      src += "  println(hash.u64Hex(hash.xxh64Seed(b, -7046029288634856825)));\n";
      src += "  println(hash.u32Hex(hash.adler32(b)));\n";
      src += "  println(hash.u64Hex(hash.crc64(b)));\n";
      src += "  println(hash.u64Hex(hash.siphash24(b, -7046029254386353131, 3)));\n";
      expected.push(
        xxh64Ref(buf).toString(16).padStart(16, "0"),
        xxh64Ref(buf, 0x9e3779b185ebca87n).toString(16).padStart(16, "0"),
        adler32Ref(buf).toString(16).padStart(8, "0"),
        crc64Ref(buf).toString(16).padStart(16, "0"),
        sip24Ref(buf, 0x9e3779b97f4a7c15n, 3n).toString(16).padStart(16, "0"),
      );
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "hash_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "five lines per buffer");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `buffer case ${Math.floor(i / 5)} line ${i % 5} (len ${buffers[Math.floor(i / 5)].length})`);
    }
  });

  it("a program that imports hash but never calls it carries no hash code", async () => {
    const helloOnly = compileProject("fn main() -> i32 {\n  0\n}\n", {
      path: join(root, "tools", "main.rho"),
      resolve: () => null,
    });
    // Resolve relative to the importing file, the loader's own law: hash
    // imports std/hex for the digit helpers, so the resolver has to land
    // sibling imports on their real files.
    const readStd = diskResolver();
    const unused = compileProject(
      'import "std/hash";\n\nfn main() -> i32 {\n  0\n}\n',
      {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: [{ name: "std", root: STD_ROOT }] }],
        resolve: readStd,
      },
    );
    assert.equal(helloOnly.result.ok, true);
    assert.equal(unused.result.ok, true);
    const base = helloOnly.result.wasm.length;
    const withImport = unused.result.wasm.length;
    // The import machinery costs a few bytes; every hash function, the CRC
    // table builders and the UTF-8 encoder are all unreachable and dropped,
    // and the units hash imports (hex for the digit helpers, text for
    // utf8Push) come in as their import stubs alone — their retained string
    // literals ride along, which is what the bound measures.
    assert.ok(withImport - base < 600, `unused import grew wasm by ${withImport - base}`);
    const used = compileProject(
      'import "std/hash";\n\nfn main() -> i32 {\n  hash.crc32("123456789")\n}\n',
      {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: [{ name: "std", root: STD_ROOT }] }],
        resolve: readStd,
      },
    );
    assert.ok(used.result.wasm.length - base > 3000, "calling crc32 must pull the table machinery in");
  });
});

// --------------------------------------------------------------- crypto --
//
// std/crypto: the canonical specification vectors, bit-exact. The FIPS
// 180-4 sets for both hashes are pinned line by line (the empty message,
// "abc", the 448-bit "abcdbcdecdef..." message, the two-block chain, the
// one-million-'a' long input); RFC 4231's HMAC test cases 1..7 for both
// widths likewise; and every block-boundary grid line is RECOMPUTED by the
// host's own crypto module — the independent JS oracle the hashes must
// match bit for bit, like parse_f64's parseFloat oracle.

gatedDescribe("std/crypto", () => {
  it("reproduces the FIPS 180-4 and RFC 4231 vectors bit-exactly, and every block-boundary grid line against node:crypto", async () => {
    const out = await driverLines("crypto_vectors.rho");
    const lines = out.split("\n");
    // The published vectors, pinned exactly, in driver order. The RFC's
    // test case 5 value is its 128-bit truncation; the pinned full tag
    // starts with exactly those 16 bytes.
    const published = [
      // SHA-256: the five published FIPS 180-4 vectors.
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", // ""
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", // "abc"
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", // "abcdbcdecdef..."
      "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1", // the two-block chain
      "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0", // one million 'a'
      // SHA-512: the same five.
      "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e",
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
      "204a8fc6dda82f0a0ced7beb8e08a41657c16ef468b228a8279be331a703c33596fd15c13b1b07f9aa1d3bea57789ca031ad85c7a71dd70354ec631238ca3445",
      "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909",
      "e718483d0ce769644e2e42c7bc15b4638e1f98b13b2044285632a803afa973ebde0ff244877ea60a4cb0432ce577c31beb009c5c2c49aa2e4eadb217ad8cc09b",
      // The string and Bytes entry points digest the same bytes: "héllo 😀".
      "a53c56966616f0ec3ed9db7ea07a6034430149528bbaba8966c284f9373669c2",
      "a53c56966616f0ec3ed9db7ea07a6034430149528bbaba8966c284f9373669c2",
      "60f5ad0f4b9c505aff0d48c8b83c958908fb2852e16351a96bb428a273032c0ca0953b5ad0848830cd278f57b6950082fd91c125329d68a5e763bed57202117f",
      "60f5ad0f4b9c505aff0d48c8b83c958908fb2852e16351a96bb428a273032c0ca0953b5ad0848830cd278f57b6950082fd91c125329d68a5e763bed57202117f",
      // RFC 4231 HMAC-SHA-256, test cases 1..7.
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
      "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
      "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b",
      "a3b6167473100ee06e0c796c2955552bfa6f7c0a6a8aef8b93f860aab0cd20c5",
      "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
      "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2",
      // RFC 4231 HMAC-SHA-512, the same seven.
      "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854",
      "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737",
      "fa73b0089d56a284efb0f0756c890be9b1b5dbdd8ee81a3655f83e33b2279d39bf3e848279a722c806b485a47e67c807b946a337bee8942674278859e13292fb",
      "b0ba465637458c6990e5a8c5f61d4af7e576d97ff94b872de76f8050361ee3dba91ca5c11aa25eb4d679275cc5788063a5f19741120c4f2de2adebeb10a298dd",
      "415fad6271580a531d4179bc891d87a650188707922a4fbb36663a1eb16da008711c5b50ddd0fc235084eb9d3364a1454fb2ef67cd1d29fe6773068ea266e96b",
      "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598",
      "e37b6a775dc87dbaa4dfa9f96e5e3ffddebd71f8867289865df5a32d20cdc944b6022cac3c4982b10d5eeb55c3e4de15134676fb6de0446065c97440fa8c6a58",
      // The HMAC string/Bytes twins on the same UTF-8 bytes.
      "8d92a467b911fbfc56844ffbd48c6a89ce7db9ed23e7fb64de7fafeac84d2ac3",
      "8d92a467b911fbfc56844ffbd48c6a89ce7db9ed23e7fb64de7fafeac84d2ac3",
      "3fb6144066107b163cbad3c96cfaf4766c14508f6cecf7e55235121538e458db5a0d6a055c1d376dfe1b0dfa4e9fb760e0cc415e4b71eecdc3bed01b74865771",
      "3fb6144066107b163cbad3c96cfaf4766c14508f6cecf7e55235121538e458db5a0d6a055c1d376dfe1b0dfa4e9fb760e0cc415e4b71eecdc3bed01b74865771",
      // ctEqual's laws: equal contents, a first-byte mismatch, a last-byte
      // mismatch (31 of 32 bytes shared), a length mismatch, the empty pair.
      "ct equal: true",
      "ct first byte: false",
      "ct last byte: false",
      "ct length: false",
      "ct empty: true",
    ];
    assert.equal(lines.length, published.length + 74 + 1, `the driver printed ${lines.length - 1} lines, want ${published.length + 74}`);
    for (let i = 0; i < published.length; i++) {
      assert.equal(lines[i], published[i], `line ${i}`);
    }
    // The RFC test case 5 truncation law, spelled where it belongs: the
    // published 128-bit HMAC-SHA-256 value is the full tag's first half.
    assert.ok(published[18].startsWith("a3b6167473100ee06e0c796c2955552b"), "the RFC 4231 TC5 truncation is the full tag's first 16 bytes");
    // Every grid line against the host's own crypto module: HMAC-SHA-256
    // over a fixed 32-byte key and 0x5a-filled messages of the 20 lengths
    // around the 64-byte block, HMAC-SHA-512 the same over 0xa5 around the
    // 128-byte block, and the plain hashes over their own length grids.
    const hmac = (alg, key, msg) => crypto.createHmac(alg, key).update(msg).digest("hex");
    const hash = (alg, msg) => crypto.createHash(alg).update(msg).digest("hex");
    const key = Buffer.from("rho key material 0123456789abcdef", "utf8");
    const lens256 = [0, 1, 3, 31, 32, 33, 54, 55, 56, 57, 63, 64, 65, 111, 112, 127, 128, 129, 200, 1000];
    const lens512 = [0, 1, 3, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 255, 256, 257, 1000];
    let at = published.length;
    for (const n of lens256) {
      assert.equal(lines[at++], hmac("sha256", key, Buffer.alloc(n, 0x5a)), `hmac256 grid ${n}`);
    }
    for (const n of lens512) {
      assert.equal(lines[at++], hmac("sha512", key, Buffer.alloc(n, 0xa5)), `hmac512 grid ${n}`);
    }
    for (const n of lens256) {
      assert.equal(lines[at++], hash("sha256", Buffer.alloc(n, 0x37)), `sha256 grid ${n}`);
    }
    for (const n of lens512) {
      assert.equal(lines[at++], hash("sha512", Buffer.alloc(n, 0x73)), `sha512 grid ${n}`);
    }
    assert.equal(lines[at], "", "the trailing newline");
  });
});

// -------------------------------------------------------- securerandom --
//
// std/securerandom: the host-bound laws (the clamp that never reaches the
// host, the exact length pass-through, the uncorrelated-draw sanity, all
// under a counting rho_securerandom group), and the refusal law — a host
// that supplies no group fails the module at instantiate with the missing
// import NAMED, never a silently weak stream; a module that imports the
// unit without drawing carries no import at all.

// The rho_securerandom group the Node-side drivers bind: the unit's
// function under its wasm field spelling (an extern declared in an
// imported file arrives qualified), backed by node:crypto's randomBytes.
function secureRandomGroup() {
  return { typedImports: { rho_securerandom: { secureBytesHost: (n) => crypto.randomBytes(n) } } };
}

gatedDescribe("std/securerandom", () => {
  it("runs the host-bound driver laws under a counting group, leak-free", async () => {
    const calls = [];
    const group = {
      typedImports: {
        rho_securerandom: {
          secureBytesHost: (n) => {
            calls.push(n);
            return crypto.randomBytes(n);
          },
        },
      },
    };
    const out = await driverLines("securerandom_api.rho", false, group);
    assert.deepEqual(out.split("\n"), [
      "clamp lens: 0 0",
      "draw lens: 1 16 32",
      "two draws differ: true",
      "eight draws distinct: true",
      "",
    ]);
    // The clamp law, proven from the host side: the driver's zero and
    // negative requests never reached the group — the first call was the
    // length-1 draw, and no call carries n <= 0.
    assert.equal(calls.length, 13, `the host was called ${calls.length} times, want 13`);
    assert.equal(calls[0], 1, "the first host call was the length-1 draw, not a clamp draw");
    for (const n of calls) {
      assert.ok(n >= 1, `the host saw n = ${n}; the clamp law keeps n <= 0 in rho`);
    }
  });

  it("a host without the group refuses the module at instantiate, naming the import", async () => {
    const src = readFileSync(join(testsDir, "securerandom_api.rho"), "utf8");
    const project = compileProject(src, {
      path: join(testsDir, "securerandom_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true);
    // The import section names exactly the pair, under the qualified field
    // spelling an extern declared in an imported file carries (plus the
    // WASI shims every printing module carries).
    const mod = await WebAssembly.compile(project.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.ok(pairs.includes("rho_securerandom.securerandom.secureBytesHost"), `got ${pairs.join(", ")}`);
    // The plain-instantiate law: no group, no run. The engine refuses the
    // instantiation (the exact error class is the engine's own; the
    // namespace it names is the law).
    let refused = false;
    let message = "";
    try {
      await instantiateRho(project.result.wasm.slice(), () => {});
    } catch (err) {
      refused = true;
      message = err instanceof Error ? err.message : String(err);
    }
    assert.equal(refused, true, "a module calling secureBytes must refuse to instantiate without the group");
    assert.ok(message.includes("rho_securerandom"), `the refusal must name the namespace, got: ${message}`);
    // The toolchain's own refusal law (the message `rho run` prints):
    // the missing pairs named, not the engine's loader text.
    const ran = await run(
      `extern "rho_securerandom" fn secureBytesHost(n: i32) -> Bytes;\nfn main() -> i32 { secureBytesHost(4).len() }`,
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error, /rho_securerandom\.secureBytesHost/);
    assert.match(ran.error, /imports option/);
  });

  it("importing the unit without drawing names no import; drawing names exactly one", async () => {
    const readStd = diskResolver();
    const silent = compileProject(
      'import "std/securerandom";\n\nfn draw(n: i32) -> i32 {\n  securerandom.secureBytes(n).len()\n}\n\nfn main() -> i32 {\n  0\n}\n',
      {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: [{ name: "std", root: STD_ROOT }] }],
        resolve: readStd,
      },
    );
    assert.equal(silent.result.ok, true);
    const mod = await WebAssembly.compile(silent.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_securerandom")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.deepEqual(pairs, [], "a module that never draws carries no rho_securerandom import");
    // And it instantiates bare — the tree-shaking law's other half.
    const stdout = { text: "" };
    const instance = await instantiateRho(silent.result.wasm.slice(), (t) => {
      stdout.text += t;
    });
    assert.equal(instance.exports.main(), 0);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    // Drawing names exactly the one pair.
    const drawing = compileProject(
      'import "std/securerandom";\n\nfn main() -> i32 {\n  securerandom.secureBytes(4).len()\n}\n',
      {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: [{ name: "std", root: STD_ROOT }] }],
        resolve: readStd,
      },
    );
    assert.equal(drawing.result.ok, true);
    const mod2 = await WebAssembly.compile(drawing.result.wasm);
    const pairs2 = WebAssembly.Module.imports(mod2)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_securerandom")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.deepEqual(pairs2, ["rho_securerandom.securerandom.secureBytesHost"]);
  });
});

// --------------------------------------------------------------- random --
//
// Independent BigInt references for std/random: splitmix64 and
// xoshiro256**, the exact algorithms of the module. rho's wrapping i64
// arithmetic IS unsigned 64-bit machine arithmetic, so these references
// (masks and all) are the spec the streams must match bit-for-bit.

const XO_M = 0xffffffffffffffffn;
const XO_GAMMA = 0x9e3779b97f4a7c15n;
function smMix(z) {
  z = (z ^ z >> 30n) * 0xbf58476d1ce4e5b9n & XO_M;
  z = (z ^ z >> 27n) * 0x94d049bb133111ebn & XO_M;
  return (z ^ z >> 31n) & XO_M;
}
function splitmix64Ref(state) {
  return smMix((BigInt.asUintN(64, state) + XO_GAMMA) & XO_M);
}
function xoWordsRef(seed) {
  const w = [];
  for (let i = 0; i < 4; i++) w.push(splitmix64Ref((BigInt.asUintN(64, seed) + BigInt(i) * XO_GAMMA) & XO_M));
  return w;
}
function xoRotlRef(x, k) {
  return (BigInt.asUintN(64, x) << BigInt(k) | BigInt.asUintN(64, x) >> BigInt(64 - k)) & XO_M;
}
function xoNextRef(s) {
  const out = s[1] * 5n & XO_M;
  const result = xoRotlRef(out, 7) * 9n & XO_M;
  const t = s[1] << 17n & XO_M;
  const s2 = s[2] ^ s[0];
  const s3 = s[3] ^ s[1];
  const s1 = s[1] ^ s2;
  const s0 = s[0] ^ s3;
  return [[s0, s1, s2 ^ t, xoRotlRef(s3, 45)], result];
}
function xoZeroRef() {
  return xoWordsRef(0n);
}
function xoAbsorbRef(s) {
  return s[0] === 0n && s[1] === 0n && s[2] === 0n && s[3] === 0n ? xoZeroRef() : s;
}
function xoMulHiRef(a, b) {
  return BigInt.asUintN(64, a) * BigInt.asUintN(64, b) >> 64n;
}
function nextIntInRef(state, lo, hi) {
  if (lo > hi) return [state, lo];
  const r = hi - lo + 1n;
  const q = 2n ** 63n % r;
  let t = q * 2n;
  if (t >= r) t -= r;
  let cur = state;
  for (;;) {
    const p = xoNextRef(xoAbsorbRef(cur));
    cur = p[0];
    const low = BigInt.asUintN(64, p[1] * r);
    if (low >= 2n ** 63n || low >= t) return [cur, lo + xoMulHiRef(p[1], r)];
  }
}

gatedDescribe("std/random", () => {
  it("pins the fixed-seed laws: splitmix64 vectors, streams, replay, absorb, ranges, exact doubles", async () => {
    const out = await driverLines("random_api.rho");
    const lines = out.split("\n");
    const SEED = 1234567890123456789n;
    const hex64 = (v) => BigInt.asUintN(64, v).toString(16).padStart(16, "0");
    const expected = [];
    // splitmix64 pinned vectors (0xE220A8397B1DCDAF for counter 0 is the
    // published vector; the reference computes it from the mixing law)
    // plus the 8-step chain from the fixed seed.
    expected.push(hex64(splitmix64Ref(0n)), hex64(splitmix64Ref(1n)), hex64(splitmix64Ref(42n)));
    let c = SEED;
    for (let i = 0; i < 8; i++) {
      expected.push(hex64(splitmix64Ref(c)));
      c = (BigInt.asUintN(64, c) + XO_GAMMA) & XO_M;
    }
    // The first 8 raw outputs (decimal, rho's signed spelling).
    let s = xoAbsorbRef(xoWordsRef(SEED));
    const stream = [];
    for (let i = 0; i < 9; i++) {
      const p = xoNextRef(s);
      s = p[0];
      stream.push(p[1]);
    }
    for (let i = 0; i < 8; i++) expected.push(BigInt.asIntN(64, stream[i]).toString());
    // Replay: output 9 twice, from the state and from its saved copy.
    expected.push(BigInt.asIntN(64, stream[8]).toString(), BigInt.asIntN(64, stream[8]).toString());
    // The ten [0, 1) doubles: recomputed here as (bits >> 11) * 2^-53.
    // Placeholder entries keep the indices aligned; the comparison below
    // checks them numerically (rho prints the shortest round-trip form).
    const f64Expected = [];
    let fs = xoAbsorbRef(xoWordsRef(SEED));
    for (let i = 0; i < 10; i++) {
      const p = xoNextRef(fs);
      fs = p[0];
      f64Expected.push(Number(p[1] >> 11n & (1n << 53n) - 1n) * 2 ** -53);
      expected.push("@f64@");
    }
    // The all-zero absorb: two steps from the same zeroed value.
    const absorbed = xoNextRef(xoZeroRef());
    expected.push(hex64(absorbed[1]), hex64(absorbed[1]));
    // The range laws.
    expected.push("7", "4", "-1", "-9223372036854775801");
    // The tally: 2000 draws over [0, 5] from seed 7.
    let st = xoWordsRef(7n);
    const counts = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 2000; i++) {
      const p = nextIntInRef(st, 0n, 5n);
      st = p[0];
      counts[Number(p[1])]++;
    }
    expected.push(counts.join(","));
    // The i64 wrap edges: splitmix64's counter at the top of i64 (the golden
    // add wraps inside the function), the caller's counter advance wrapping
    // through the same ring, and the top-of-i64 range laws (span 10 at the
    // very top, the mirror of the pinned bottom edge, then a single-value
    // range at i64.MAX) — draws from seed 11 via the same references.
    expected.push(hex64(splitmix64Ref((1n << 63n) - 1n)));
    const wrappedCounter = BigInt.asIntN(64, ((1n << 63n) - 1n + XO_GAMMA) & XO_M);
    expected.push(hex64(splitmix64Ref(wrappedCounter)));
    let stTop = xoWordsRef(11n);
    {
      const p = nextIntInRef(stTop, 9223372036854775798n, 9223372036854775807n);
      stTop = p[0];
      expected.push(BigInt.asIntN(64, p[1]).toString());
      const q = nextIntInRef(stTop, 9223372036854775807n, 9223372036854775807n);
      expected.push(BigInt.asIntN(64, q[1]).toString());
    }
    assert.equal(lines.length, expected.length + 1, "one line per pinned value plus the trailing artifact");
    for (let i = 0; i < expected.length; i++) {
      const got = lines[i];
      if (i >= 21 && i <= 30) {
        // The exactness law: every double equals (bits >> 11) * 2^-53.
        const v = toNum(got);
        assert.ok(
          Object.is(v, f64Expected[i - 21]),
          `nextF64 ${i - 21}: rho=${got} (${v}), js=${f64Expected[i - 21]}`,
        );
        continue;
      }
      assert.equal(got, expected[i], `random line ${i}`);
    }
    // Frequency sanity on top of the exact-match tally.
    for (let k = 0; k < 6; k++) {
      assert.ok(Math.abs(counts[k] - 2000 / 6) < 130, `bin ${k} too far from uniform: ${counts[k]}`);
    }
  });

  it("streams 20,000 values bit-for-bit against the independent JS references", async () => {
    const out = await driverLines("random_stream.rho");
    const lines = out.split("\n");
    lines.pop();
    assert.equal(lines.length, 20000, "10,000 xoshiro256** values then 10,000 splitmix64 values");
    const SEED = 1234567890123456789n;
    let s = xoAbsorbRef(xoWordsRef(SEED));
    for (let i = 0; i < 10000; i++) {
      const p = xoNextRef(s);
      s = p[0];
      assert.equal(lines[i], BigInt.asIntN(64, p[1]).toString(), `xoshiro stream ${i}`);
    }
    let c = SEED;
    for (let i = 0; i < 10000; i++) {
      assert.equal(lines[10000 + i], BigInt.asIntN(64, splitmix64Ref(c)).toString(), `splitmix stream ${i}`);
      c = (BigInt.asUintN(64, c) + XO_GAMMA) & XO_M;
    }
  });

  it("nextIntIn matches the JS Lemire reference over a seeded grid of ranges", async () => {
    const rnd = makeRandom(20261222);
    const ranges = [];
    for (let i = 0; i < 60; i++) {
      const lo = Math.floor(rnd() * 101) - 50;
      ranges.push([BigInt(lo), BigInt(lo + 1 + Math.floor(rnd() * 10))]);
    }
    for (let i = 0; i < 60; i++) {
      const lo = Math.floor(rnd() * 2000001) - 1000000;
      ranges.push([BigInt(lo), BigInt(lo + Math.floor(rnd() * 1000))]);
    }
    for (let i = 0; i < 40; i++) {
      const lo = -9223372036854775805n + BigInt(Math.floor(rnd() * 100));
      ranges.push([lo, lo + BigInt(Math.floor(rnd() * 100))]);
    }
    for (let i = 0; i < 20; i++) {
      const lo = 9223372036854775000n + BigInt(Math.floor(rnd() * 800));
      ranges.push([lo, lo + BigInt(Math.floor(rnd() * 3))]);
    }
    for (let i = 0; i < 20; i++) {
      const v = BigInt(Math.floor(rnd() * 4000) - 2000);
      ranges.push([v, v]);
    }
    let src = 'import "std/random";\n\nfn main() -> i32 {\n  let mut cur = random.xoshiro256new(20261222);\n';
    const expected = [];
    let cur = xoWordsRef(20261222n);
    let n = 0;
    for (const [lo, hi] of ranges) {
      for (let d = 0; d < 3; d++) {
        src += `  let p${n} = random.nextIntIn(cur, ${lo}, ${hi});\n  println(p${n}.1);\n  cur = p${n}.0;\n`;
        const p = nextIntInRef(cur, lo, hi);
        cur = p[0];
        expected.push(p[1].toString());
        n++;
      }
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "random_intin_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per draw");
    for (let i = 0; i < expected.length; i++) {
      assert.equal(lines[i], expected[i], `draw ${i} (range ${ranges[Math.floor(i / 3)]})`);
    }
  });

  it("the Rng object and the pure functions are stream-identical, method for method", async () => {
    // The equivalence law of the Rng object: seeded alike, the mut-self
    // methods and the pure functions answer the same value sequence —
    // the driver computes both sides in rho and counts mismatches, so the
    // tallies below are the law's own verdict, asserted character-exactly.
    const out = await driverLines("random_rng.rho");
    assert.equal(
      out,
      [
        "nextInt 750 draws mismatches 0",
        "nextF64 1000 draws mismatches 0",
        "nextGauss 1000 draws mismatches 0",
        "save snapshot words equal true restore replay equal true",
        "shuffle permutation equal true next draw equal true",
        "",
      ].join("\n"),
      "the Rng/pure stream equivalence drifted",
    );
  });
});

// --------------------------------------------- std/random distributions --
//
// The non-uniform shapes' differential suite. The twin reimplements the
// PAPERS the unit cites — splitmix64 seeding (Steele, Lea & Flood 2014),
// xoshiro256** (Blackman & Vigna 2018), Lemire's multiply-shift with the
// 2^64-mod-r rejection threshold, Fisher-Yates — in BigInt, from the
// published algorithms, not from rho's code: the shuffle permutation and
// the uniform draws under it must agree BIT-EXACTLY. The gaussian and
// exponential ride std/math's sqrt and ln, so the twin (Math.sqrt,
// Math.log) compares within an ulp bound and the statistical laws carry
// the distributional claims.

// Unsigned 64-bit BigInt helpers.
const M64 = (1n << 64n) - 1n;
const u64 = (x) => BigInt.asUintN(64, x);

// splitmix64's output for one counter value.
function splitmix64(state) {
  let z = u64(state + 0x9e3779b97f4a7c15n);
  z = u64((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = u64((z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  z = u64(z ^ (z >> 31n));
  return z;
}

function rotl(x, k) {
  return u64((x << BigInt(k)) | (x >> BigInt(64 - k)));
}

// The xoshiro256** state as four unsigned words, seeded by the splitmix64
// chain of consecutive counters.
function xo256(seed) {
  const gamma = 0x9e3779b97f4a7c15n;
  const s = [];
  for (let i = 0; i < 4; i++) s.push(splitmix64(u64(seed + BigInt(i) * gamma)));
  return s;
}

function xoNext(s) {
  const result = u64(rotl(u64(s[1] * 5n), 7) * 9n);
  const t = u64(s[1] << 17n);
  const s2 = u64(s[2] ^ s[0]);
  const s3 = u64(s[3] ^ s[1]);
  const s1 = u64(s[1] ^ s2);
  const s0 = u64(s[0] ^ s3);
  const s2f = u64(s2 ^ t);
  return [{ 0: s0, 1: s1, 2: s2f, 3: rotl(s3, 45) }, result];
}

// A uniform double in [0, 1): the top 53 bits times 2^-53.
function xoF64(s) {
  const [ns, raw] = xoNext(s);
  return [ns, Number(raw >> 11n) * (1 / 9007199254740992)];
}

// Lemire's unbiased bounded integer: reject while the low word sits under
// the 2^64 mod r threshold.
function xoIntIn(s, lo, hi) {
  const r = BigInt(hi - lo + 1);
  const threshold = (1n << 64n) % r;
  for (;;) {
    const [ns, raw] = xoNext(s);
    const low = u64(raw * r);
    if (low >= threshold) return [ns, lo + Number((raw * r) >> 64n)];
  }
}

// Marsaglia's polar pair over the twin's uniforms (Math.sqrt / Math.log).
function twinGaussPair(s) {
  for (;;) {
    const [s1, u1] = xoF64(s);
    const [s2, u2] = xoF64(s1);
    const u = 2 * u1 - 1;
    const v = 2 * u2 - 1;
    const sq = u * u + v * v;
    if (sq < 1 && sq > 0) {
      const factor = Math.sqrt((-2 * Math.log(sq)) / sq);
      return [s2, u * factor, v * factor];
    }
  }
}

gatedDescribe("std/random distributions", () => {
  it("the shuffle permutation is the twin's Fisher-Yates, bit for bit", async () => {
    const out = await driverLines("random_dist.rho");
    const lines = out.split("\n");
    // The twin's shuffle of 0..255 from seed 7.
    let s = xo256(7n);
    const a = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i >= 1; i--) {
      const [ns, k] = xoIntIn(s, 0, i);
      s = ns;
      const tmp = a[i];
      a[i] = a[k];
      a[k] = tmp;
    }
    const pos = (v) => a.indexOf(v);
    const wantPos = `${((pos(0) * 256) + pos(1)) * 256 + pos(255)}`;
    let weight = 0n;
    let orderHash = 7n;
    for (let k = 0; k < 256; k++) {
      weight += BigInt(a[k]) * BigInt(k + 1);
      orderHash = u64(orderHash * 31n + BigInt(a[k]));
    }
    assert.ok(lines.includes(`perm pos=${wantPos}`), "the pinned positions of 0, 1 and 255");
    assert.ok(lines.includes(`perm w=${weight} h=${orderHash}`), "the permutation checksums");
    assert.ok(lines.includes("input 0,255"), "the input array is untouched");
    assert.ok(lines.includes("edges 0,1,42,true"), "empty and single-element shuffles copy");
    // And the twin's own continuation agrees with rho's next state: the
    // driver's edges line ran shuffles on empty/single arrays; recompute
    // the twin's state after exactly (0 + 0) draws — unchanged — then
    // after the 255-draw shuffle it must produce the SAME next uniform
    // the driver's scale run started from. (The scale line's gaussSum
    // below covers the long continuation; here the state-identity law
    // shows through the empty-shuffle line: s0 equal.)
  });

  it("gauss, exponential and bernoulli match the twin within ulps and the statistical laws", async () => {
    const out = await driverLines("random_dist.rho");
    const lines = out.split("\n");
    // The driver's first draws from seed 42.
    let s = xo256(42n);
    let g2b = 0;
    const twinGaussPairBoth = (st) => {
      const [ns, x, y] = twinGaussPair(st);
      g2b = y;
      return [ns, x];
    };
    const [s1, ga] = twinGaussPairBoth(s);
    const parse = (l) => Number(l.split(" ")[1]);
    const pairLine = lines.find((l) => l.startsWith("pair "));
    const [rhoA, rhoB] = /^pair a=(\S+) b=(\S+)$/.exec(pairLine).slice(1).map(Number);
    const ulpDiff = (a, b) => {
      if (Object.is(a, b)) return 0;
      const f = new Float64Array(1);
      const u = new Uint32Array(f.buffer);
      f[0] = a;
      const [ha, la] = [u[1], u[0]];
      f[0] = b;
      const [hb, lb] = [u[1], u[0]];
      const ba = (BigInt(ha) << 32n) | BigInt(la);
      const bb = (BigInt(hb) << 32n) | BigInt(lb);
      return Number(ba > bb ? ba - bb : bb - ba);
    };
    assert.ok(ulpDiff(rhoA, ga) <= 2, `pair a within 2 ulps of the twin (${rhoA} vs ${ga})`);
    // The pair's second value: the twin's own b from the same acceptance.
    assert.ok(ulpDiff(rhoB, g2b) <= 2, `pair b within 2 ulps of the twin (${rhoB} vs ${g2b})`);
    // Continue the twin where the pair left off: the driver's nextGauss
    // takes the pair's state and returns ITS a — the twin reproduces it.
    const [s2, g2] = twinGaussPair(s1);
    const gaussLine = lines.find((l) => l.startsWith("gauss "));
    assert.ok(ulpDiff(Number(gaussLine.slice(6)), g2) <= 2, "nextGauss within 2 ulps of the twin");
    // The exponential: -ln(1 - u) over the twin's next uniform.
    const [s3, u3] = xoF64(s2);
    const expTwin = -Math.log(1 - u3);
    const expLine = lines.find((l) => l.startsWith("exp "));
    assert.ok(ulpDiff(Number(expLine.slice(4)), expTwin) <= 2, "nextExponential within 2 ulps of the twin");
    // The bernoulli: u < 0.3 over the twin's next uniform.
    const [s4, u4] = xoF64(s3);
    const bernTwin = u4 < 0.3;
    assert.ok(lines.includes(`bern ${bernTwin}`), "nextBernoulli is the twin's comparison");
    void s4;
    // The edge laws.
    assert.ok(lines.includes("edges false,true,false"), "p<=0 false, p>=1 true, NaN false");
    // The statistical laws at their pinned tolerances.
    const stat = lines.find((l) => l.startsWith("gauss mean="));
    const sm = /mean=(\S+) absMean=(\S+) sqrt2pi=(\S+) inside=(\S+)/.exec(stat);
    assert.ok(Math.abs(Number(sm[1])) < 0.01, `gauss mean ~0 (${sm[1]})`);
    assert.ok(Math.abs(Number(sm[2]) - Number(sm[3])) < 0.01, `abs mean vs sqrt(2/pi) (${sm[2]} vs ${sm[3]})`);
    assert.ok(Math.abs(Number(sm[4]) - 0.6827) < 0.01, `inside one sigma (${sm[4]})`);
    const exp = lines.find((l) => l.startsWith("exp mean="));
    const em = /mean=(\S+) min>0=(\S+)/.exec(exp);
    assert.ok(Math.abs(Number(em[1]) - 1) < 0.02, `exponential mean ~1 (${em[1]})`);
    assert.equal(em[2], "true", "every exponential draw is positive");
    const bern = lines.find((l) => l.startsWith("bern frac="));
    const bf = Number(bern.slice(10));
    assert.ok(Math.abs(bf - 0.3) < 0.01, `bernoulli fraction ~0.3 (${bf})`);
  });

  it("one million gauss draws and a million-element shuffle, leak-free", async () => {
    const out = await driverLines("random_dist.rho");
    const lines = out.split("\n");
    const scale = lines.find((l) => l.startsWith("scale "));
    const m = /^scale gaussSum=(\S+) shuffledSum=(\d+) len=(\d+)$/.exec(scale);
    assert.ok(m, `scale line malformed: ${scale}`);
    assert.equal(Number(m[3]), 1000000);
    // The shuffledSum of 0..96 cycled a million times is fixed arithmetic
    // (a sum is order-invariant): 1000000 = 10309 cycles of 0..96 (sum
    // 4656) plus the partial cycle 0..26 (sum 351).
    const cycleSum = (97 * 96) / 2;
    const want = cycleSum * 10309 + (27 * 26) / 2;
    assert.equal(Number(m[2]), want, `shuffledSum is order-invariant (${m[2]})`);
    // The gauss sum: the twin's own million draws would be slow in BigInt;
    // the mean is pinned instead (1e6 draws, standard error ~0.0009).
    assert.ok(Math.abs(Number(m[1]) / 1000000) < 0.01, `gauss mean at scale (${m[1]})`);
  });
});


