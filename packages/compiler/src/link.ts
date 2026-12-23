/**
 * The link law (item 125's slice 3, spec/abi.md's link chapters): the
 * `$name` door surface a library build records, the structural content
 * hashes that key it, and the consumer's link-time pruning.
 *
 * A library's module carries TWO doors per link surface item: the plain
 * `name` export the host calls through the boundary protocol, and the
 * `$name` door another rho module calls — the raw wasm function, the same
 * index the plain export points at, under a name no rho identifier can
 * spell (the `$` prefix). The door's row lives in the section's link
 * record (kind 9, library builds only): the door name, the absolute wasm
 * function index, and the SIGNATURE CONTENT HASH — FNV-1a over the
 * signature's structural spelling, every composite resolved to its shape
 * with the module-local runtime tag EXCLUDED, so two separately compiled
 * modules that spell the same boundary signature compute the same hash and
 * a consumer verifies the door it imports against the signature it
 * type-checked. The same tag-free spelling is the REGISTRY key: the link
 * record carries the module's named types as (tag, structural hash) rows,
 * and a core instance's type registry deduplicates equal keys to one id.
 *
 * The record also carries the module's PER-FUNCTION callee and segment
 * lists: for every internal function, the internal functions its body can
 * call (direct calls; a closure or vtable call contributes the table
 * entries it can reach — the conservative edge) and the data segments its
 * code references (the string-literal pool, the constant pool's runs, the
 * static-closures pool). The consumer's link prunes the linked module FROM
 * these lists alone: every function the program does not reach has its
 * body replaced with `unreachable` (no index remap, no instruction
 * decoded), every data segment no reached function references is dropped
 * whole, and the module and its section are rewritten together (the link
 * record's segment indices remap onto the pruned data section).
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { readRhoAbi, type RhoAbi, type RhoAbiLink, type RhoAbiValueType } from "./abi.js";
import { CORE_REGISTRY_EXPORT, CORE_REGISTRY_MAX_ENTRIES } from "./wasm/emit/dynamiccore.js";
import { ByteWriter } from "./wasm/encoder.js";

/** The door name of a link key: `$` + the key (no rho identifier can collide). */
export function doorNameOf(key: string): string {
  return `$${key}`;
}

/** The import module key a consumer's calls to one dependency's doors ride. */
export function linkImportModule(depName: string): string {
  return `rho.link.${depName}`;
}

/** FNV-1a (64-bit) over a text's UTF-8 bytes — the structural hash. */
export function fnv1a64(text: string): bigint {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

/** The structural hash as the section's fixed-width hex spelling (16 hex digits). */
export function fnv1a64Hex(text: string): string {
  return fnv1a64(text).toString(16).padStart(16, "0");
}

/**
 * The STRUCTURAL spelling of one boundary value: the shape with every
 * composite resolved (a pool reference spells its referent whole) and the
 * module-local runtime type tag EXCLUDED — the encoding two separately
 * compiled modules that name the same type agree on byte for byte. The
 * registry keys a type by the hash of this text; a link door keys its
 * signature by the hash of the spellings its rows join.
 */
export function structuralSpelling(value: RhoAbiValueType): string {
  switch (value.kind) {
    case "scalar":
      return `s(${value.name ?? ""})`;
    case "fn":
      return (
        "f([" +
        value.slots.map((s) => `${s.offset}=${structuralSpelling(s.value)}`).join(",") +
        (value.result !== undefined
          ? ` r@${value.resultOffset}=${structuralSpelling(value.result)}`
          : "") +
        "])"
      );
    case "string":
      return "string";
    case "bytes":
      return "bytes";
    case "array-byte":
    case "array-i32":
    case "array-i64":
    case "array-f32":
    case "array-f64":
    case "array-bool":
    case "array-char":
      return value.kind;
    case "struct":
      return (
        `struct ${JSON.stringify(value.name)} ${value.size} [` +
        value.fields.map((f) => `${JSON.stringify(f.name)}@${f.offset}=${structuralSpelling(f.value)}`).join(",") +
        "]"
      );
    case "enum":
      return (
        `enum ${JSON.stringify(value.name)} ${value.size} [` +
        value.variants
          .map((v) => `${JSON.stringify(v.name)}(${v.payloads.map((p) => `${p.offset}=${structuralSpelling(p.value)}`).join(",")})`)
          .join(",") +
        "]"
      );
    case "option":
      return `option ${value.size} ${value.offset}=${structuralSpelling(value.inner)}`;
    case "result":
      return (
        `result ${value.size} ok@${value.okOffset}=${structuralSpelling(value.ok)}` +
        ` err@${value.errOffset}=${structuralSpelling(value.err)}`
      );
    case "array-string":
      return "array-string";
    case "array-packed":
      // The packed-element array's shape IS its stride: two modules agree
      // on the element byte size alone (the tag-free encoding, like the
      // other element kinds).
      return `array-packed ${value.size}`;
    case "handle":
      // The handle position spells its REFERENT (the struct shape whole) —
      // the wire word is the same pointer either face spells, and two
      // modules that name one struct must agree on the signature hash
      // whichever face they cross it by.
      return `handle(${structuralSpelling(value.type)})`;
    case "extern-handle":
      // The namespace and the declared name spell the identity (the module-
      // local tag excluded, like every composite's): two modules that name
      // one extern handle type agree byte for byte.
      return `extern-handle ${JSON.stringify(value.ns)}:${JSON.stringify(value.name)}`;
    case "dynamic":
      // The builtin dynamic's identity is its namespace alone — the type is
      // the language's (one def per module, item 132), so `js` is the whole
      // agreement (the module-local tag excluded, like every composite's).
      return `dynamic ${JSON.stringify(value.ns)}`;
    case "array-ref":
      return `array-ref(${structuralSpelling(value.elem)})`;
    case "map":
      return `map(${structuralSpelling(value.key)}=${structuralSpelling(value.value)})`;
    case "set":
      return `set(${structuralSpelling(value.elem)})`;
    case "tuple":
      return (
        `tuple ${JSON.stringify(value.name)} ${value.size} [` +
        value.elems.map((e) => `${e.offset}=${structuralSpelling(e.value)}`).join(",") +
        "]"
      );
    case "handle":
      // The handle position spells its REFERENT (the struct shape whole) —
      // the wire word is the same pointer either face spells, and two
      // modules that name one struct must agree on the signature hash
      // whichever face they cross it by.
      return `handle(${structuralSpelling(value.type)})`;
    case "type-ref":
      // A decoded surface materializes references whole; a hand-built tree
      // that still carries a leaf spells its node id — stable within one
      // section, never a cross-module key.
      return `ref(${value.node})`;
  }
}

/** The structural hash of one boundary signature (the door's content key). */
export function signatureContentHash(params: RhoAbiValueType[], result?: RhoAbiValueType): string {
  const text =
    params.map((p) => structuralSpelling(p)).join(" ") + " -> " + (result !== undefined ? structuralSpelling(result) : "()");
  return fnv1a64Hex(text);
}

/** A name writer: u32 byte length, then the UTF-8 bytes. */
function writeName(out: ByteWriter, text: string): void {
  const bytes = new TextEncoder().encode(text);
  out.u32(bytes.length);
  out.raw(bytes);
}

/**
 * Prune a linked module to the doors the program reaches, from the link
 * record's lists alone: every function the program does not reach gets its
 * body replaced with `unreachable` (no index remap, no instruction
 * decoded), every data segment no reached function references is dropped
 * whole, and the module and its section are rewritten together (the link
 * record's segment indices remap onto the pruned data section). The doors,
 * the callee lists and the registry rows ride unchanged — the function
 * indices never move.
 *
 * `reachedDoors` names the doors the consumer's program reaches (the
 * `$name`s its imports bind). A door that is a callee of a reached function
 * stays reachable without being named. Everything else — the dependency's
 * forty unreached exports among them — keeps its export entry and its
 * section row, but its body is three bytes: `unreachable`.
 *
 * Returns the pruned module bytes and the two counts the consumer's build
 * reports. Refuses (throws) a module whose link record is missing or whose
 * code/data sections disagree with it — the pruning never guesses.
 */
export function pruneLinkedModule(
  wasm: Uint8Array,
  reachedDoors: string[],
): { wasm: Uint8Array; prunedFuncs: number; droppedSegments: number } {
  const abi = readRhoAbi(wasm);
  if (abi === undefined || abi.link === undefined) {
    throw new Error("the module carries no rho_abi link record — a linkable library always does");
  }
  const link = abi.link;
  const readByte = (p: number): number => wasm[p]!;
  const readU32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let bytes = 0;
    let at = p;
    for (;;) {
      const byte = readByte(at++);
      bytes += 1;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return [result, at - p];
    }
  };
  const readS32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = readByte(at++);
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        return [result, at - p];
      }
    }
  };
  const readName = (p: number): [string, number] => {
    const [len, n] = readU32(p);
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(readByte(p + n + i));
    return [text, n + len];
  };

  // -- walk the module's sections (structure only; no instruction decoded) --

  let p = 8;
  let importFuncCount = 0;
  let codeCount = -1;
  const codeBodies: { start: number; len: number }[] = [];
  const dataSegments: { headerStart: number; start: number; len: number }[] = [];
  let abiStart = -1;
  let abiLen = -1;
  while (p < wasm.length) {
    const id = readByte(p++);
    const [size, n] = readU32(p);
    p += n;
    const bodyEnd = p + size;
    if (bodyEnd > wasm.length) throw new Error("a section runs past the module's end");
    if (id === 0) {
      const [name, nn] = readName(p);
      if (name === "rho_abi") {
        abiStart = p + nn;
        abiLen = size - nn;
      }
    } else if (id === 2) {
      // The import section: count the function imports (each entry's kind
      // byte: 0 function, 1 table, 2 memory, 3 global).
      let q = p;
      const [count, cn] = readU32(q);
      q += cn;
      for (let i = 0; i < count; i++) {
        const [, mn] = readName(q);
        q += mn;
        const [, fn2] = readName(q);
        q += fn2;
        const kind = readByte(q++);
        if (kind === 0) {
          q += readU32(q)[1];
          importFuncCount += 1;
        } else if (kind === 1) {
          q += 1; // elemtype
          const [, flags] = readU32(q);
          q += flags;
          const [hasMax, hn] = readU32(q);
          q += hn;
          if (hasMax === 1) q += readU32(q)[1];
          q += readU32(q)[1]; // initial
        } else if (kind === 2) {
          const [flags] = readU32(q);
          const fl = readU32(q)[1];
          q += fl;
          q += readU32(q)[1]; // initial
          if ((flags & 0x1) !== 0) q += readU32(q)[1]; // maximum
        } else if (kind === 3) {
          q += 2; // valtype + mutability
        } else {
          throw new Error(`an import entry carries unknown kind byte ${kind}`);
        }
      }
      if (importFuncCount !== link.importFuncCount) {
        throw new Error("the module's function imports disagree with its link record");
      }
    } else if (id === 10) {
      // The code section: u32 count, then per function a u32 body size and
      // the body bytes (locals + instructions) — kept as opaque ranges.
      let q = p;
      const [count, cn] = readU32(q);
      q += cn;
      codeCount = count;
      for (let i = 0; i < count; i++) {
        const [len, ln] = readU32(q);
        q += ln;
        codeBodies.push({ start: q, len });
        q += len;
      }
    } else if (id === 11) {
      // The data section: u32 count, then per segment the flag byte (0
      // active, memory 0), the offset expression (i32.const + end), the u32
      // byte length and the bytes.
      let q = p;
      const [count, cn] = readU32(q);
      q += cn;
      for (let i = 0; i < count; i++) {
        const headerStart = q;
        const flags = readByte(q++);
        if ((flags & 0x01) !== 0) {
          // The flags byte's bit 0 carries an explicit memory index; this
          // module's single memory is index 0 either way.
          const memIdx = readByte(q++);
          if (memIdx !== 0) throw new Error("the data section names a memory other than 0");
        }
        const op = readByte(q++);
        if (op !== 0x41) throw new Error("a segment's offset expression is not an i32.const");
        const [, sn] = readS32(q);
        q += sn;
        if (readByte(q++) !== 0x0b) throw new Error("a segment's offset expression does not end");
        const [len, ln] = readU32(q);
        q += ln;
        dataSegments.push({ headerStart, start: q, len });
        q += len;
      }
    }
    p = bodyEnd;
  }
  if (codeCount < 0 || codeCount !== codeBodies.length) throw new Error("the module carries no code section");
  if (codeCount !== link.funcs.length) {
    throw new Error("the code section's function count disagrees with the link record");
  }
  if (abiStart < 0) throw new Error("the module carries no rho_abi section");

  // -- reachability over the link record's lists -----------------------------

  const reached = new Set<number>(); // internal indices
  const doorByFunc = new Map<number, string>();
  for (const door of link.doors) doorByFunc.set(door.funcIndex, door.name);
  const work: number[] = [];
  // The door index: one lookup per imported door instead of a record scan
  // per import (a consumer importing a whole surface paid doors-times-doors).
  // First-wins, the array .find() semantics the scan answered with.
  const doorByName = new Map<string, RhoAbiLink["doors"][number]>();
  for (const door of link.doors) if (!doorByName.has(door.name)) doorByName.set(door.name, door);
  const reachDoor = (name: string): void => {
    const door = doorByName.get(name);
    if (door === undefined) throw new Error(`the program imports door '${name}', which the module's link record does not carry`);
    const internal = door.funcIndex - link.importFuncCount;
    if (internal < 0 || internal >= link.funcs.length) {
      throw new Error(`door '${name}' names function ${door.funcIndex}, outside the module's code`);
    }
    if (!reached.has(internal)) {
      reached.add(internal);
      work.push(internal);
    }
  };
  for (const name of reachedDoors) reachDoor(name);
  while (work.length > 0) {
    const at = work.pop()!;
    for (const callee of link.funcs[at]!.callees) {
      const internal = callee - link.importFuncCount;
      if (internal < 0 || internal >= link.funcs.length) continue; // an import: nothing to keep
      if (!reached.has(internal)) {
        reached.add(internal);
        work.push(internal);
      }
    }
  }
  const prunedFuncs = link.funcs.length - reached.size;

  // -- the kept segments ------------------------------------------------------

  const keptSegs = new Set<number>(link.keptSegments);
  for (const at of reached) {
    for (const seg of link.funcs[at]!.segments) keptSegs.add(seg);
  }
  for (const seg of keptSegs) {
    if (seg >= dataSegments.length) throw new Error("the link record names a data segment past the section's end");
  }
  const droppedSegments = dataSegments.length - keptSegs.size;

  // -- rewrite the module -----------------------------------------------------

  // The builders are growable Uint8Array views (the compiler's ByteWriter —
  // the same one the emitter assembles with), never JS number arrays: every
  // verbatim span copies in one bulk `set`, and the link's heap transient is
  // the writer capacity (~2x the section bytes) instead of a tagged slot per
  // byte across several full-size arrays. The bytes written are IDENTICAL to
  // the number[] builders' — the LEB and fixed-width encodings are the
  // writer's, and the pin is byte identity across the corpus (link.test +
  // lab/perfopts2-linkbuf.mjs).

  // The code section: reached bodies verbatim, unreached bodies the three
  // bytes `00 00 0b` (no locals, unreachable, end) — the index space and the
  // type table never move, so nothing else in the module does either.
  const UNREACHED_BODY: number[] = [0x00, 0x00, 0x0b];
  const codeOut = new ByteWriter();
  codeOut.u32(codeCount);
  for (let i = 0; i < codeCount; i++) {
    const body = codeBodies[i]!;
    if (reached.has(i)) {
      codeOut.u32(body.len);
      codeOut.raw(wasm.subarray(body.start, body.start + body.len));
    } else {
      codeOut.u32(UNREACHED_BODY.length);
      codeOut.raw(UNREACHED_BODY);
    }
  }

  // The data section: the kept segments, in their original relative order,
  // header and bytes verbatim (a dropped segment's span simply leaves).
  const dataOut = new ByteWriter();
  dataOut.u32(keptSegs.size);
  for (let i = 0; i < dataSegments.length; i++) {
    if (!keptSegs.has(i)) continue;
    const seg = dataSegments[i]!;
    dataOut.raw(wasm.subarray(seg.headerStart, seg.start + seg.len));
  }

  // The section: the link record's segment indices remap onto the pruned
  // data section; every other record rides verbatim.
  const segRemap = new Map<number, number>();
  let nextSeg = 0;
  for (let i = 0; i < dataSegments.length; i++) {
    if (keptSegs.has(i)) segRemap.set(i, nextSeg++);
  }
  const remapSegs = (ids: number[]): number[] => ids.map((id) => segRemap.get(id)!).filter((id) => id !== undefined);
  const newLink: RhoAbiLink = {
    importFuncCount: link.importFuncCount,
    doors: link.doors,
    funcs: link.funcs.map((f) => ({ callees: f.callees, segments: remapSegs(f.segments) })),
    keptSegments: remapSegs(link.keptSegments),
    registry: link.registry,
  };
  const abiOut = rewriteAbiSection(wasm, abiStart, abiLen, newLink);

  // -- assemble ----------------------------------------------------------------

  // Every section is smaller or equal to its original (bodies prune to
  // three-byte stubs, dropped segments leave whole, the record's remapped
  // segment ids never widen), so the module's own length is a floor the
  // writer grows from — usually with no reallocation at all.
  const out = new ByteWriter(wasm.length + 64);
  out.raw(wasm.subarray(0, 8)); // the magic + version header
  let q = 8;
  while (q < wasm.length) {
    const id = readByte(q++);
    const [size, n] = readU32(q);
    q += n;
    const bodyStart = q;
    const bodyEnd = q + size;
    if (id === 10) {
      out.byte(id);
      out.u32(codeOut.length);
      out.raw(codeOut.bytes);
    } else if (id === 11) {
      if (keptSegs.size > 0) {
        out.byte(id);
        out.u32(dataOut.length);
        out.raw(dataOut.bytes);
      }
    } else if (id === 0 && abiStart === bodyStart + readName(bodyStart)[1]) {
      // The rho_abi section: the rewritten payload.
      out.byte(id);
      out.u32(abiOut.length);
      out.raw(abiOut.bytes);
    } else {
      out.byte(id);
      out.u32(size);
      out.raw(wasm.subarray(bodyStart, bodyEnd));
    }
    q = bodyEnd;
  }
  void abiLen;
  // `.slice()` detaches the exact result length from the writer's doubling
  // buffer — the same fresh-copy contract `new Uint8Array(number[])` kept.
  return { wasm: out.bytes.slice(), prunedFuncs, droppedSegments };
}

/**
 * Rewrite the `rho_abi` custom section's payload: every record rides its
 * original bytes verbatim except the link record (kind 9), re-encoded from
 * `link` with the pruned data section's segment indices. The prologue and
 * the fixed record order are the grammar's, so the walk is structural.
 */
function rewriteAbiSection(wasm: Uint8Array, start: number, len: number, link: RhoAbiLink): ByteWriter {
  const out = new ByteWriter();
  // The custom section's own name field, before the payload (the grammar's
  // section = name payload; the reader steps over it to the records).
  writeName(out, "rho_abi");
  const readByte = (p: number): number => wasm[p]!;
  // The prologue: 8 fixed bytes.
  out.raw(wasm.subarray(start, start + 8));
  let p = start + 8;
  const end = start + len;
  while (p < end) {
    const kindByte = readByte(p++);
    // The record header's length is fixed-width little-endian u32 (the byte
    // identity law), not LEB.
    const size = (readByte(p) | (readByte(p + 1) << 8) | (readByte(p + 2) << 16) | (readByte(p + 3) << 24)) >>> 0;
    p += 4;
    const payloadStart = p;
    p += size;
    if ((kindByte & 0x7f) === 9) {
      const payload = encodeLinkRecord(link);
      out.byte(kindByte);
      out.rawU32(payload.length);
      out.raw(payload);
    } else {
      out.byte(kindByte);
      out.rawU32(size);
      out.raw(wasm.subarray(payloadStart, payloadStart + size));
    }
  }
  return out;
}

/** The link record's payload encoder — the writer's grammar, spelled for the pruning's rewrite. */
export function encodeLinkRecord(link: RhoAbiLink): Uint8Array {
  const out = new ByteWriter();
  out.u32(link.importFuncCount);
  out.u32(link.doors.length);
  for (const door of link.doors) {
    const bytes = new TextEncoder().encode(door.name);
    out.u32(bytes.length);
    out.raw(bytes);
    out.u32(door.funcIndex);
    // Fixed-width little-endian u64 (the byte identity law — the same
    // spelling the type pool's structural hashes ride).
    out.u64(BigInt("0x" + door.signatureHash));
  }
  out.u32(link.funcs.length);
  for (const row of link.funcs) {
    out.u32(row.callees.length);
    for (const c of row.callees) out.u32(c);
    out.u32(row.segments.length);
    for (const s of row.segments) out.u32(s);
  }
  out.u32(link.keptSegments.length);
  for (const s of link.keptSegments) out.u32(s);
  out.u32(link.registry.length);
  for (const row of link.registry) {
    out.u32(row.tag);
    out.u64(BigInt("0x" + row.hash));
  }
  return out.bytes.slice();
}

/**
 * The consumer's link check: verify every door the program imports against
 * the signature the consumer type-checked. `expected` maps a door name to
 * the signature content hash the consumer computed over the boundary
 * signature it resolved; a door whose hash differs refuses — the module
 * shipped under a different surface than the one the program was checked
 * against, and the fix is rebuilding against the dependency's current
 * artifact.
 */
export function verifyLinkDoors(
  abi: RhoAbi,
  expected: Map<string, string>,
): void {
  if (abi.link === undefined) {
    if (expected.size > 0) {
      throw new Error("the dependency module carries no link record — rebuild it with a rho that knows the link grammar");
    }
    return;
  }
  // One name index over the record's doors: the check below looks each
  // expected door up once instead of scanning the record per import
  // (doors-times-expected on a whole-surface consumer).
  const doorByName = new Map<string, RhoAbiLink["doors"][number]>();
  for (const door of abi.link.doors) if (!doorByName.has(door.name)) doorByName.set(door.name, door);
  for (const [name, hash] of expected) {
    const door = doorByName.get(name);
    if (door === undefined) {
      throw new Error(`door '${name}' is missing from the dependency's link record — the shipped module does not offer the surface the program was checked against; rebuild against the dependency's current artifact`);
    }
    if (door.signatureHash !== hash) {
      throw new Error(
        `door '${name}' carries signature hash ${door.signatureHash}, the program was checked against ${hash} — the dependency's surface moved; rebuild against the dependency's current artifact`,
      );
    }
  }
}

/** What the registration walk answered: the chain's canonical type identities. */
export interface LinkTypeRegistration {
  /**
   * The distinct shapes the registry now holds, in first-registration order:
   * the structural content hash and the canonical id the core's registry
   * minted for it (ids start at the type-id base, 16).
   */
  types: { hash: string; id: number }[];
  /**
   * One row set per module walked, in the order the modules were given:
   * the module's own registry rows, each with the canonical id its hash
   * resolved to. Two modules that describe one shape carry two rows with
   * the SAME id — the resolution the acceptance names.
   */
  modules: { rows: { tag: number; hash: string; id: number }[] }[];
}

/**
 * The instantiation-time type resolution (the link's registry law, chapters
 * 4 and 6): walk every linked module's link-record registry rows against
 * the core instance's `__rho_core_register_type` — the STRUCTURAL CONTENT
 * HASH of each shape is the identity, never a compiler's mangled name and
 * never a module-local tag — so a type described by two separately compiled
 * modules resolves to ONE canonical id. The module's own code keeps its
 * local tags (its objects carry them in the shared heap); the registry's
 * ids are the cross-module identity the section's rows and a handle
 * consumer read.
 *
 * `coreExports` is the core instance's exports object (the same surface the
 * loader checks the identity export on); `modules` are the linked modules'
 * bytes, in load order. Refuses a core that does not carry the registry
 * export (a stale provider — rebuild with the current toolchain), a linked
 * module whose bytes carry no readable link record (the manifest does not
 * describe what is on disk), and a registry past its fixed capacity (the
 * intern answers 0, the failure report).
 */
export function registerLinkTypes(
  coreExports: Record<string, unknown>,
  modules: Uint8Array[],
): LinkTypeRegistration {
  const register = coreExports[CORE_REGISTRY_EXPORT];
  if (typeof register !== "function") {
    throw new Error(
      `the core instance does not carry ${CORE_REGISTRY_EXPORT} — a core provider built by this toolchain always does; rebuild the chain with the current rho`,
    );
  }
  const byHash = new Map<string, number>();
  const types: { hash: string; id: number }[] = [];
  const out: LinkTypeRegistration = { types, modules: [] };
  for (const wasm of modules) {
    const abi = readRhoAbi(wasm);
    if (abi === undefined || abi.link === undefined) {
      throw new Error(
        "a linked module's bytes carry no readable rho_abi link record — the link manifest does not describe what is on disk; rebuild the dependency with 'rho build --lib'",
      );
    }
    const rows: { tag: number; hash: string; id: number }[] = [];
    for (const row of abi.link.registry) {
      let id = byHash.get(row.hash);
      if (id === undefined) {
        // The wasm i64 takes the hash's bit pattern (the JS API wraps it to
        // unsigned 64); 0 is the registry's failure report — its fixed
        // capacity is full.
        const answered = (register as (hash: bigint) => number)(BigInt("0x" + row.hash));
        if (answered === 0) {
          throw new Error(
            `the core instance's type registry is full (${CORE_REGISTRY_MAX_ENTRIES} shapes) — this chain's linked modules carry more named types than the registry holds; split the link or trim the dependency's exported types`,
          );
        }
        id = answered;
        byHash.set(row.hash, id);
        types.push({ hash: row.hash, id });
      }
      rows.push({ tag: row.tag, hash: row.hash, id });
    }
    out.modules.push({ rows });
  }
  return out;
}
