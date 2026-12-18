// The plain Node consumer of the rho-demo-b32 package — no rho toolchain
// in sight, just npm. `npm install` linked the artifact set from
// ../b32-pkg (a file: dependency; an npm install rho-demo-b32-1.0.0.tgz
// from the registry would read the same four files); the import below is
// a bare package specifier, and the glue's default export reads the
// sibling .wasm itself.
//
// Every line of output this run prints is pinned: the values are the RFC
// 4648 test vectors and the Crockford spellings they imply, the
// rejections are the strict decoder's documented laws, and the final
// `liveObjects()` is the module's leak counter — the boundary's RC law
// holding after every copy in, copy out, and thrown Err payload. Any
// mismatch throws (node:assert), so the run CHECKS what it prints.
//
// @ts-check
import { strictEqual, deepStrictEqual } from "node:assert";
import loadB32, { B32RhoError } from "rho-demo-b32";

const bytes = (s) => new TextEncoder().encode(s);

console.log("== rho-demo-b32: a rho library called from a plain Node project ==");

const b32 = await loadB32();

// 1. Bytes in, string out: the RFC 4648 test vectors, end to end.
const enc = b32.encode(bytes("foobar"));
console.log(`encode("foobar")            = ${enc}`);
strictEqual(enc, "MZXW6YTBOI======");

// 2. A rho string crossed in as a JS string, UTF-8 encoded inside.
const encStr = b32.encodeStr("Hello, rho!");
console.log(`encodeStr("Hello, rho!")    = ${encStr}`);
strictEqual(encStr, "JBSWY3DPFQQHE2DPEE======");

// 3. Ok arm of a Result[Bytes, DecodeErr]: a fresh Uint8Array copied out.
const dec = b32.decode("MZXW6YTBOI======");
console.log(`decode("MZXW6YTBOI======")  = ${dec.length} bytes "${Buffer.from(dec).toString("latin1")}"`);
deepStrictEqual([...dec], [0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72]);

// 4. Err arm: the glue THROWS, carrying the DecodeErr struct as `payload`
//    — msg and pos are the struct's fields, crossing as a JS object.
let rejected;
try {
  b32.decode("MZ1=====");
} catch (err) {
  rejected = err;
}
console.log(
  `decode("MZ1=====")          -> ${rejected.name}: ${rejected.payload.msg} @${rejected.payload.pos}`,
);
strictEqual(rejected instanceof B32RhoError, true);
strictEqual(rejected.payload.msg, "invalid character");
strictEqual(rejected.payload.pos, 2);

// 5. The canonical-form law: a legal-shaped spelling that `encode` never
//    produces is refused too — only one spelling per byte sequence.
let nonCanonical;
try {
  b32.decode("MZ======");
} catch (err) {
  nonCanonical = err;
}
console.log(`decode("MZ======")          -> ${nonCanonical.payload.msg} @${nonCanonical.payload.pos}`);
strictEqual(nonCanonical.payload.msg, "non-canonical trailing bits");

// 6. Result[string]: decoded bytes read back as ASCII text.
const text = b32.decodeToStr("MZXW6YTB");
console.log(`decodeToStr("MZXW6YTB")     = "${text}"`);
strictEqual(text, "fooba");

// 7. The Crockford variant: no padding, hyphens and case folded on the
//    way in — the same 5-bit groups, the transcription alphabet.
const crock = b32.encodeCrockford(bytes("foobar"));
console.log(`encodeCrockford("foobar")   = ${crock}`);
strictEqual(crock, "CSQPYRK1E8");
const crockBack = b32.decodeCrockford("csqpy-rk1e8");
console.log(`decodeCrockford("csqpy-rk1e8") = ${Buffer.from(crockBack).toString("latin1")} (case + hyphen folded)`);
deepStrictEqual([...crockBack], [...bytes("foobar")]);

// 8. The leak counter: every parameter copied in and every result copied
//    out (thrown payloads included) is released by the module's own RC.
console.log(`liveObjects()               = ${b32.liveObjects()}`);
strictEqual(b32.liveObjects(), 0);
