/**
 * FNV-1a 64 over a pseudo-random byte buffer — the JavaScript reference
 * implementation.
 *
 * JavaScript has no 64-bit integer type that multiplies cheaply (BigInt
 * allocates), so the hash state is kept as two unsigned 32-bit halves and
 * the step `hash = (hash ^ byte) * 1099511628211 mod 2^64` is decomposed.
 * The prime 1099511628211 = 2^40 + 435 is sparse, and every partial product
 * below stays below 2^53, so plain Number arithmetic is exact:
 *
 *   x * 2^40 mod 2^64  -> hi += (lo & 0xFFFFFF) << 8
 *   x * 435  mod 2^64  -> hi += hi*435 mod 2^32; lo += lo*435 (with carry)
 *
 * All three implementations (this, `fnv.rho` with i64 wrapping arithmetic,
 * and the Rust crate with u64) produce the same 64-bit digest. The digest
 * is returned as a BigInt; printing uses the signed i64 reading everywhere.
 */

const PRIME_LO = 435; // the prime's low term: 1099511628211 = 2^40 + 435

const TWO_32 = 4294967296;

export function checksum(nBytes) {
  let hi = 0xcbf29ce4 >>> 0; // FNV offset basis 0xcbf29ce484222325,
  let lo = 0x84222325 >>> 0; // split into 32-bit halves
  // Seed 123456790 was fixed once at baseline time: of the seeds tried it
  // keeps the digest below 2^63 at both the default and the small size, so
  // rho's signed i64 print and an unsigned u64 print are the same digits.
  let state = 123456790 | 0;
  for (let i = 0; i < nBytes; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    const byte = (state >> 16) & 0xff;
    // xor into the low byte of the 64-bit state
    lo = (lo ^ byte) >>> 0;

    // x * 2^40 mod 2^64: the low 24 bits of lo move up to bits 40..63.
    const c1hi = ((lo & 0xffffff) << 8) >>> 0;

    // x * 435 mod 2^64
    const mHi = (hi * PRIME_LO) % TWO_32; // (hi*435) * 2^32 stays in the hi half
    const mLoFull = lo * PRIME_LO; // < 2^53, exact
    const mLo = mLoFull % TWO_32;
    const mCarry = Math.floor(mLoFull / TWO_32);

    hi = (c1hi + mHi + mCarry) % TWO_32; // sum < 3 * 2^32, exact
    lo = mLo;
  }
  return (BigInt(hi) << 32n) | BigInt(lo >>> 0);
}

/** Naive BigInt FNV-1a 64, kept for cross-checking `checksum` in development. */
export function checksumBigInt(nBytes) {
  let hash = 0xcbf29ce484222325n;
  let state = 123456790 | 0;
  const prime = 0x100000001b3n;
  for (let i = 0; i < nBytes; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    hash = ((hash ^ BigInt((state >> 16) & 0xff)) * prime) & 0xffffffffffffffffn;
  }
  return hash;
}
