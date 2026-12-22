/**
 * The load-time gates over the `rho_abi` custom section: the format version
 * the module carries, read the bounded way (a section header is untrusted
 * input — a walk that trusted a claimed name length or section size could be
 * driven past the module's end), and the refusal that keeps a mismatched
 * pair from loading instead of reading a future module's memory wrong.
 */

import { RhoAbiMismatch } from "./errors.js";

/**
 * The `rho_abi` format version this runtime implements — the wire protocol
 * the generated wrappers bake in (lengths at +12, data at +20, the section's
 * own recorded offsets, v9's build id and v10's import-row optional cells
 * among them). The runtime package's major tracks this number.
 */
export const RHO_ABI_VERSION = 10;

/**
 * The `rho_abi` format version a compiled module carries, or undefined when
 * the bytes hold no such section (a module from another producer, or a
 * hand-trimmed one), or when a section header does not fit the module (a
 * truncated or hostile walk: the checks are the same discipline the full
 * reader in the compiler applies, because a section header is untrusted
 * input — a walk that trusted a claimed name length or section size could be
 * driven past the module's end to build an arbitrary-length string, a host
 * crash from a few bytes of module). The version check applies only when the
 * section is present. Walks the section headers (id 0 custom sections,
 * LEB128 sizes) without any dependency on the emitter.
 */
export function readRhoAbiVersion(wasm: Uint8Array): number | undefined {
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
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(wasm[p++]!);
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
        const version = u32();
        // A section too short to hold the version is malformed metadata, not
        // a readable version: report no section (the engine's own view of
        // such a module is a validation error either way).
        return Number.isNaN(version) ? undefined : version;
      }
      p = nameStart + nameLen;
    }
    p = bodyEnd;
  }
  return undefined;
}

/**
 * The `rho_abi` version a COMPILED module carries, read off its own custom
 * section — the form the gate applies when the bytes are not at hand (a
 * `WebAssembly.Module` a caller compiled once, or a module the streaming
 * path compiled while its bytes were still downloading). The custom
 * section's payload the engine reports starts after the section's name, and
 * the payload's first field is the version (LEB128 u32); a payload too
 * short to hold it is malformed metadata and answers undefined.
 */
export function moduleAbiVersion(module: WebAssembly.Module): number | undefined {
  const sections = WebAssembly.Module.customSections(module, "rho_abi");
  if (sections.length === 0) return undefined;
  // The engine's section descriptor shape moved across lib versions (the
  // payload either IS the ArrayBuffer or rides a `data` field) — accept both.
  const section: unknown = sections[0];
  const payload = section instanceof ArrayBuffer ? section : (section as { data: ArrayBuffer }).data;
  const data = new Uint8Array(payload);
  let result = 0;
  let shift = 0;
  for (let p = 0; p < data.length; ) {
    const byte = data[p++]!;
    result += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if ((byte & 0x80) === 0) return result;
  }
  return undefined; // truncated LEB: malformed metadata
}

/**
 * The load gate one source kind at a time: raw bytes walk directly (the
 * cheap refusal, before the engine sees the module at all), a compiled
 * module reads its own custom section, and a source that is neither — the
 * engine's to answer — passes. `required` pins the refusal's law: a module
 * whose section names another version is refused, and when `requireSection`
 * holds, a module with NO section is refused too (`"none"` named as the
 * module's side) — the glue's law, because its wrappers bake the section's
 * layout in. Without it, a section-less module loads (the compiler's own
 * host law: the check applies when the section is present).
 */
export function checkAbiVersion(
  source: Uint8Array | WebAssembly.Module,
  expected: number,
  requireSection = false,
): void {
  const found = source instanceof WebAssembly.Module ? moduleAbiVersion(source) : readRhoAbiVersion(source);
  if (found !== undefined) {
    if (found !== expected) throw new RhoAbiMismatch(found, expected);
    return;
  }
  if (requireSection) throw new RhoAbiMismatch("none", expected);
}
