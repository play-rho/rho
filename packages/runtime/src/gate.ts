/**
 * The load-time gates over the `rho_abi` custom section: the ABI identity
 * pair the module's 8-byte prologue carries, read the bounded way (a
 * section header is untrusted input — a walk that trusted a claimed name
 * length or section size could be driven past the module's end), and the
 * refusal that keeps a mismatched pair from loading instead of reading a
 * future module's memory wrong.
 */

import { RhoAbiMismatch } from "./errors.js";

/** The section headers' name decoder: a custom section's name is UTF-8
 * (the wasm spec's rule), never byte-per-char latin1. */
const NAME_UTF8 = new TextDecoder("utf-8");

/** One side of the ABI identity: `abiMajor.abiMinor` (a module's) or `coreMajor.coreMinor`'s spelling shape. */
export interface AbiIdentity {
  major: number;
  minor: number;
}

/**
 * The ABI identity this runtime implements — the `abiMajor.abiMinor` pair
 * the section's fixed prologue carries (`[u16 abiMajor][u16 abiMinor]
 * [u16 coreMajor][u16 coreMinor]`, little-endian, no LEB). The wire
 * protocol the generated wrappers bake in (the type pool's node shapes,
 * the section's own recorded offsets) is this grammar's; `abiMinor` rises
 * for an addition and never refuses at load — a higher minor's unknown
 * clear-bit records skip — and `abiMajor` rises only for a break, refused
 * naming both numbers. Minor 1 is the panic-hook record (the grammar's
 * first addition): an annotation this reader's fast path never parses and
 * never needs to. Minor 2 is the tuple and element-walking collection
 * kinds (the reserved band's first allocations): edge codes this reader's
 * prologue-only fast path never parses either. Minor 3 is the link and
 * core records (the writers slice 3's landing, behind every
 * `rho build --lib` module): records this reader's load gate never
 * parses either; minor 4 is the fn value kind (code 20 — the
 * `rho_invoke`/`rho_js_release` specification exports and the
 * registration law), minor 5 the handle kind (code 21 — the handle
 * face's method exports, the exported-type rows' face bytes and the
 * `rho_release` specification export): records this reader's fast path
 * never parses, the generic-machinery layers they serve being exactly
 * what the kinds' crossings ride. Minor 6 is the `array-packed` kind
 * (edge 22), the packed-element array crossing OUT through — an edge
 * this reader's prologue-only fast path never parses. Minor 7
 * is the docs record and the worker-exports record (declaration
 * polish's additions, both written with clear must-understand bits):
 * records this reader's load gate skips by the same law — and the
 * `extern-handle` VALUE kind (code 23 — the `extern "ns" type/class`
 * declarations' opaque host-object references, the `rho.js_release`
 * import the drop walk fires): an edge the same fast path never
 * parses either.
 */
export const RHO_ABI_MAJOR = 1;
export const RHO_ABI_MINOR = 9;

/**
 * The ABI identity a compiled module carries, or undefined when the bytes
 * hold no such section (a module from another producer, or a hand-trimmed
 * one), or when a section header does not fit the module (a truncated or
 * hostile walk: the checks are the same discipline the full reader in the
 * compiler applies, because a section header is untrusted input). The
 * identity check applies only when the section is present. Walks the
 * section headers (id 0 custom sections, LEB128 sizes) and, on the
 * `rho_abi` one, reads the prologue's two leading u16s and nothing else —
 * no payload grammar, the one thing the fixed prologue exists for.
 */
export function readRhoAbiVersion(wasm: Uint8Array): AbiIdentity | undefined {
  let p = 8; // the fixed magic + version header
  const u32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (p >= wasm.length) return NaN; // truncated LEB: malformed walk
      const byte = wasm[p++]!;
      result += (byte & 0x7f) * 2 ** shift; // + keeps the walk off int32 wrap
      shift += 7;
      if ((byte & 0x80) === 0) return result;
    }
  };
  const name = (len: number): string => {
    if (p + len > wasm.length) return ""; // claimed length past the module: malformed
    const text = NAME_UTF8.decode(wasm.subarray(p, p + len));
    p += len;
    return text;
  };
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = u32();
    if (Number.isNaN(size)) return undefined;
    const bodyEnd = p + size;
    // A section body must fit inside the module and move the walk forward;
    // anything else is a malformed binary (this also rules out a hostile
    // negative size rewinding the cursor). The engine rejects the module on
    // the same grounds, so refusing here only saves it the work.
    if (bodyEnd < p || bodyEnd > wasm.length) return undefined;
    if (id === 0) {
      const nameLen = u32();
      if (Number.isNaN(nameLen)) return undefined;
      const nameStart = p;
      if (name(nameLen) === "rho_abi") {
        // A payload too short to hold the 8-byte prologue is malformed
        // metadata, not a readable identity: report no section (the
        // engine's own view of such a module is a validation error either
        // way).
        if (p + 8 > bodyEnd || bodyEnd > wasm.length) return undefined;
        const u16 = (o: number): number => wasm[p + o]! | (wasm[p + o + 1]! << 8);
        return { major: u16(0), minor: u16(2) };
      }
      p = nameStart + nameLen;
    }
    p = bodyEnd;
  }
  return undefined;
}

/**
 * The ABI identity a COMPILED module carries, read off its own custom
 * section — the form the gate applies when the bytes are not at hand (a
 * `WebAssembly.Module` a caller compiled once, or a module the streaming
 * path compiled while its bytes were still downloading). The custom
 * section's payload the engine reports starts after the section's name;
 * its first 8 bytes are the fixed prologue, and the identity is the two
 * leading u16s. A payload too short to hold the prologue is malformed
 * metadata and answers undefined.
 */
export function moduleAbiVersion(module: WebAssembly.Module): AbiIdentity | undefined {
  const sections = WebAssembly.Module.customSections(module, "rho_abi");
  if (sections.length === 0) return undefined;
  // The engine's section descriptor shape moved across lib versions (the
  // payload either IS the ArrayBuffer or rides a `data` field) — accept both.
  const section: unknown = sections[0];
  const payload = section instanceof ArrayBuffer ? section : (section as { data: ArrayBuffer }).data;
  const data = new Uint8Array(payload);
  if (data.length < 8) return undefined;
  const u16 = (o: number): number => data[o]! | (data[o + 1]! << 8);
  return { major: u16(0), minor: u16(2) };
}

/**
 * The load gate one source kind at a time: raw bytes walk directly (the
 * cheap refusal, before the engine sees the module at all), a compiled
 * module reads its own custom section, and a source that is neither — the
 * engine's to answer — passes. `expected` pins the refusal's law: a module
 * whose prologue names another `abiMajor` is refused, naming both numbers
 * (`abiMinor` never refuses — an addition's unknown clear-bit records
 * skip); when `requireSection` holds, a module with NO section is refused
 * too (`"none"` named as the module's side) — the glue's law, because its
 * wrappers bake the section's layout in. Without it, a section-less module
 * loads (the compiler's own host law: the check applies when the section
 * is present).
 */
export function checkAbiVersion(
  source: Uint8Array | WebAssembly.Module,
  expected: AbiIdentity,
  requireSection = false,
): void {
  const found = source instanceof WebAssembly.Module ? moduleAbiVersion(source) : readRhoAbiVersion(source);
  if (found !== undefined) {
    if (found.major !== expected.major) throw new RhoAbiMismatch(found, expected);
    return;
  }
  if (requireSection) throw new RhoAbiMismatch("none", expected);
}
