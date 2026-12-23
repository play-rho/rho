/**
 * The rho_abi load gate's own negative and edge matrix, driven DIRECTLY at
 * the runtime package's surface (the conformance battery in
 * tools/abi-conformance.test.mjs pins the section's grammar through the
 * compiler's reader; this suite pins what the runtime's one reader answers
 * when the bytes lie). The reader's law: a section header is untrusted
 * input, so a walk that cannot answer honestly answers `undefined` — a
 * truncated LEB, a claimed length past the module's end, a section body
 * that does not fit, a prologue too short to hold the 8 identity bytes —
 * and NEVER throws. The gate's law: only a differing abiMajor refuses,
 * naming both numbers; any minor (newer OR older) loads; a section-less
 * module loads unless requireSection holds, and then the refusal names
 * "none" as the module's side.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import {
  RhoAbiMismatch,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  readRhoAbiVersion,
  moduleAbiVersion,
  checkAbiVersion,
  compileRhoModule,
  instantiateModule,
} from "../dist/index.js";

const MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/** Unsigned LEB128 bytes for one number. */
function leb(n) {
  const out = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

/** One section: id, LEB size, payload. */
function section(id, payload) {
  return [id, ...leb(payload.length), ...payload];
}

/** One custom section carrying `name` and `payload`. */
function customSection(name, payload) {
  const nameBytes = [...Buffer.from(name, "latin1")];
  return section(0, [...leb(nameBytes.length), ...nameBytes, ...payload]);
}

/** The 8-byte rho_abi prologue: [u16 abiMajor][u16 abiMinor][u16 coreMajor][u16 coreMinor], little-endian, no LEB. */
function prologue(major, minor, coreMajor = 1, coreMinor = 1) {
  return [major & 0xff, major >> 8, minor & 0xff, minor >> 8, coreMajor & 0xff, coreMajor >> 8, coreMinor & 0xff, coreMinor >> 8];
}

/** Assemble raw module bytes: magic + the given sections. */
function moduleBytes(...sections) {
  return new Uint8Array([...MAGIC, ...sections.flat()]);
}

/** Compile rho source and return its bytes (a real artifact for the cross-checks). */
function compiledWasm(source) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  return out.wasm;
}

describe("the gate's walk: a section header is untrusted input", () => {
  it("a hand-built module's rho_abi section reads back the identity it spells", () => {
    const wasm = moduleBytes(customSection("rho_abi", prologue(1, 9)));
    assert.deepEqual(readRhoAbiVersion(wasm), { major: 1, minor: 9 });
    // A module object built from the same bytes answers the same pair —
    // the two readers agree (the one-reader law's two shapes).
    assert.deepEqual(moduleAbiVersion(new WebAssembly.Module(wasm)), { major: 1, minor: 9 });
  });

  it("rho_abi behind other sections is found; the FIRST rho_abi section wins", () => {
    const first = moduleBytes(
      customSection("other-producer", [1, 2, 3]),
      section(1, []), // a type section (empty vec) — a non-custom section skipped by id
      customSection("rho_abi", prologue(1, 4)),
      customSection("trailer", [9]),
    );
    assert.deepEqual(readRhoAbiVersion(first), { major: 1, minor: 4 });
    // Two rho_abi sections: the walk answers the first and stops.
    const twice = moduleBytes(customSection("rho_abi", prologue(1, 4)), customSection("rho_abi", prologue(1, 99)));
    assert.deepEqual(readRhoAbiVersion(twice), { major: 1, minor: 4 });
    assert.equal(moduleAbiVersion(new WebAssembly.Module(twice)).minor, 4, "the engine reports both; the module reader takes the first");
  });

  it("a rho_abi payload too short for the 8-byte prologue answers undefined — malformed metadata, not a readable identity", () => {
    for (const len of [0, 1, 4, 7]) {
      const wasm = moduleBytes(customSection("rho_abi", prologue(1, 7).slice(0, len)));
      assert.equal(readRhoAbiVersion(wasm), undefined, `payload of ${len} bytes`);
      assert.equal(moduleAbiVersion(new WebAssembly.Module(wasm)), undefined, `module reader, payload of ${len} bytes`);
    }
    // Exactly 8 reads.
    const exact = moduleBytes(customSection("rho_abi", prologue(1, 7)));
    assert.deepEqual(readRhoAbiVersion(exact), { major: 1, minor: 7 });
  });

  it("a truncated size LEB or name LEB answers undefined, never throws", () => {
    // The section header's size LEB is a continuation byte and the module ends.
    const cutSize = new Uint8Array([...MAGIC, 0x00, 0x80]);
    assert.equal(readRhoAbiVersion(cutSize), undefined);
    // The custom section's name-length LEB is truncated: the section body
    // is there but the name never completes.
    const cutName = moduleBytes(section(0, [0x80]));
    assert.equal(readRhoAbiVersion(cutName), undefined);
    // A lone id byte with no size at all.
    assert.equal(readRhoAbiVersion(new Uint8Array([...MAGIC, 0x00])), undefined);
  });

  it("a claimed name length or section size past the module's end answers undefined", () => {
    // The name LEB claims 200 bytes; the module ends inside the claim.
    const longName = moduleBytes(section(0, [...leb(200), ...Buffer.from("rho_ab", "latin1")]));
    assert.equal(readRhoAbiVersion(longName), undefined);
    // The section size claims past the end: the body does not fit.
    const oversize = new Uint8Array([...MAGIC, 0x00, ...leb(64), ...Buffer.from("rho_ab", "latin1")]);
    assert.equal(readRhoAbiVersion(oversize), undefined);
    // A section size claiming far past the module's end: the walk refuses
    // (the body does not fit), never reading into whatever follows.
    const hostile = new Uint8Array(moduleBytes(customSection("rho_abi", prologue(1, 7))));
    hostile[MAGIC.length + 1] = 0xff; // the size LEB byte: a claimed body of 255 bytes
    assert.equal(readRhoAbiVersion(hostile), undefined);
  });

  it("a real module truncated at every point inside its section answers undefined — total, never throwing", () => {
    const wasm = compiledWasm("pub fn one() -> i32 { 1 }");
    assert.ok(readRhoAbiVersion(wasm) !== undefined, "the fixture carries the section");
    for (let cut = 9; cut < wasm.length; cut++) {
      const sliced = wasm.slice(0, cut);
      const answer = readRhoAbiVersion(sliced);
      assert.ok(
        answer === undefined || (typeof answer.major === "number" && typeof answer.minor === "number"),
        `sliced at ${cut} answered ${JSON.stringify(answer)}`,
      );
    }
    // The full bytes still read.
    assert.deepEqual(readRhoAbiVersion(wasm), { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
  });

  it("the walk is total over hostile garbage: no input shape throws", () => {
    // A seeded pseudo-random walk over section-header-shaped bytes: every
    // answer is `undefined` or an identity pair, never a throw.
    let seed = 0x2f5e;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed >> 23;
    };
    for (let i = 0; i < 300; i++) {
      const len = 8 + next() % 40;
      const bytes = new Uint8Array(len);
      bytes.set(MAGIC);
      for (let j = 8; j < len; j++) bytes[j] = next() % 256;
      const answer = readRhoAbiVersion(bytes);
      assert.ok(answer === undefined || (typeof answer.major === "number" && typeof answer.minor === "number"));
    }
  });
});

describe("the gate's law: only the major refuses", () => {
  const pair = { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR };

  it("a real module with its abiMajor patched to 2 refuses naming both numbers", () => {
    const wasm = compiledWasm("pub fn one() -> i32 { 1 }");
    // Find the prologue inside the section and raise the major's low byte.
    const patched = new Uint8Array(wasm);
    const found = readRhoAbiVersion(patched);
    assert.deepEqual(found, pair);
    let p = 8;
    while (p < patched.length) {
      const id = patched[p++];
      let size = 0;
      let shift = 0;
      for (;;) {
        const b = patched[p++];
        size += (b & 0x7f) * 2 ** shift;
        shift += 7;
        if ((b & 0x80) === 0) break;
      }
      const bodyEnd = p + size;
      if (id === 0) {
        const nameLen = patched[p++];
        const name = Buffer.from(patched.subarray(p, p + nameLen)).toString("latin1");
        if (name === "rho_abi") {
          patched[p + nameLen] = 2; // the payload's first byte: abiMajor's low byte
          break;
        }
        p = p + nameLen;
      }
      p = bodyEnd;
    }
    assert.deepEqual(readRhoAbiVersion(patched), { major: 2, minor: RHO_ABI_MINOR });
    assert.throws(() => checkAbiVersion(patched, pair, true), (err) => {
      assert.ok(err instanceof RhoAbiMismatch);
      assert.deepEqual(err.moduleVersion, { major: 2, minor: RHO_ABI_MINOR }, "the module's own pair, both numbers");
      assert.deepEqual(err.hostVersion, pair);
      const both = new RegExp(
        `module needs rho ABI ${RHO_ABI_MAJOR + 1}\\.${RHO_ABI_MINOR}, this host implements ${RHO_ABI_MAJOR}\\.${RHO_ABI_MINOR}`,
      );
      assert.match(err.message, both);
      assert.match(err.message, /recompile the module/);
      return true;
    });
    // The same refusal off the compiled Module object.
    assert.throws(() => checkAbiVersion(compileRhoModule(patched), pair, true), RhoAbiMismatch);
  });

  it("an OLDER minor loads too — the gate compares the major only", () => {
    const wasm = moduleBytes(customSection("rho_abi", prologue(1, 0)));
    checkAbiVersion(wasm, { major: 1, minor: RHO_ABI_MINOR }, true);
    // A real artifact at the current pair passes a host expecting its own pre-1.0 pair.
    const real = compiledWasm("pub fn one() -> i32 { 1 }");
    checkAbiVersion(real, { major: 1, minor: 0 }, true);
  });

  it("a newer minor is the addition law: accepted on bytes, on the Module, and through the instantiate gate", async () => {
    const newer = moduleBytes(customSection("rho_abi", prologue(1, RHO_ABI_MINOR + 5)));
    checkAbiVersion(newer, pair, true);
    checkAbiVersion(new WebAssembly.Module(newer), pair, true);
    const inst = await instantiateModule(newer, {}, { requiredAbi: pair });
    assert.ok(inst instanceof WebAssembly.Instance);
  });

  it("a section-less module: loads without requireSection, refuses naming 'none' with it", () => {
    const bare = new Uint8Array(MAGIC);
    assert.equal(readRhoAbiVersion(bare), undefined);
    checkAbiVersion(bare, pair);
    assert.throws(() => checkAbiVersion(bare, pair, true), (err) => {
      assert.ok(err instanceof RhoAbiMismatch);
      assert.equal(err.moduleVersion, "none");
      assert.deepEqual(err.hostVersion, pair);
      assert.match(
        err.message,
        new RegExp(`module needs rho ABI none, this host implements ${RHO_ABI_MAJOR}\\.${RHO_ABI_MINOR}`),
      );
      return true;
    });
    // The engine itself compiles the bare module, so the gate is the only
    // refusal a section-less module meets under requireSection.
    assert.ok(new WebAssembly.Module(bare) instanceof WebAssembly.Module);
  });

  it("a source outside the documented raw shapes skips the byte walk — the gate never speaks, the engine answers", async () => {
    const wasm = compiledWasm("pub fn one() -> i32 { 1 }");
    // Raw bytes of a real module: the cheap walk gates before the engine.
    const instBytes = await instantiateModule(wasm, {}, { requiredAbi: pair });
    assert.equal(instBytes.exports.one(), 1);
    // A DataView is outside the documented raw shapes (bytes or Module or
    // Response): instantiateModule skips the byte walk entirely, so even a
    // foreign abiMajor never meets the runtime's named refusal — the engine
    // answers on its own (this Node engine refuses the DataView spelling
    // outright; a browser engine that accepts it would load it ungated,
    // which is exactly the documented skip).
    const foreign = moduleBytes(customSection("rho_abi", prologue(9, 0)));
    const foreignView = new DataView(foreign.buffer);
    await assert.rejects(
      () => instantiateModule(foreignView, {}),
      (err) => {
        assert.ok(!(err instanceof RhoAbiMismatch), "the gate never speaks for a source it does not walk");
        return true;
      },
    );
  });
});
